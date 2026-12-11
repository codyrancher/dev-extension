// The command proof (multi-user phase 1, plan rev1 section 2a): how a command in a workspace shows that its person
// started it, so a token goes to that command and not to whoever else has a shell in the pod.
//
// dev-api mints a ticket for one workspace and one person (proofMint): for dev-shell in the agent pod, for the
// person's page, or for its own setup step. The ticket reaches /seed/dev-proof in the workspace pod, which trades it
// at external-services-api for a session (proofRedeem) as it starts, and keeps the session in its own memory, out of
// every environment. Each credential request the broker makes for the command carries the session as `x-dev-proof`,
// and external-services-api checks it (proofSessionCheck) before it gives a token.
//
// Both are `<kind>.<payload>.<signature>`: base64url JSON, and a base64url HMAC-SHA256 under the cluster's proof key
// (Secret dev-system/dev-proof-key, `current`, and `previous` for one rotation). A ticket is good once, for ten
// seconds; a session for its command's life, at most twelve hours. They are signed rather than held, so either
// survives a restart of dev-api or external-services-api. The one thing held is which tickets were used
// (proofReplayGuard): a ticket raced out of a process's environment is caught when the second use arrives, and the
// session made from it is revoked.
//
// Pure, with no I/O. node's crypto is handed in (`crypto`), because both services that inline this already import it
// and a second import would declare the same name twice. Inlined into dev-api and external-services-api, so every
// top-level name starts with `proof` or `PROOF_`.

/** A ticket's kind: what dev-api mints, good once. */
export const PROOF_TICKET = 't1';
/** A session's kind: what a redeemed ticket becomes, good for its command's life. */
export const PROOF_SESSION = 's1';
/** How long a ticket is good for: long enough for an exec to start, short enough that a copy is worth little. */
export const PROOF_TICKET_MS = 10_000;
/** The longest a session is good for, whatever its command does. */
export const PROOF_SESSION_MS = 12 * 60 * 60_000;
/** How long a used ticket's nonce is remembered: past the end of any ticket redeemed now. */
export const PROOF_NONCE_MS = 20_000;
/** Who may ask dev-api for a ticket, by the road it comes on. */
export const PROOF_ORIGINS = ['dev-shell', 'page', 'setup'];
/**
 * A release Job's proof's origin (R1; handoffs/r1-release-proof.md). Its own kind of session, which dev-api mints
 * with the Job (proofReleaseMint) and no ticket becomes. It is believed only where a check asks for it (`release`),
 * which ext-api's git and whoami do, and only from a pod of the Job it names (`job`).
 */
export const PROOF_RELEASE = 'release';
/** The header a session travels in. Reserved: never logged, never passed on to another service. */
export const PROOF_HEADER = 'x-dev-proof';
/** The variable a ticket reaches /seed/dev-proof in, which it takes out before the command starts. */
export const PROOF_TICKET_ENV = 'DEV_TICKET';
/** The variable that names the broker's socket to its command's helpers. A name, not a secret. */
export const PROOF_SOCKET_ENV = 'DEV_PROOF';
/** The broker, in every workspace pod's /seed (the dev-terminal ConfigMap). */
export const PROOF_BROKER = '/seed/dev-proof';
/** The proof key's Secret, in dev-system: dev-api makes it, external-services-api mounts it. */
export const PROOF_KEY_SECRET = 'dev-proof-key';
/** Where external-services-api mounts it, read-only. */
export const PROOF_KEY_MOUNT = '/var/run/dev-proof-key';
/** A key's length. */
export const PROOF_KEY_BYTES = 32;

const PROOF_SHAPE = /^(t1|s1)\.([A-Za-z0-9_-]{1,1600})\.([A-Za-z0-9_-]{43})$/;
const PROOF_WORKSPACE_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** An owner name, or '' for a workspace with no owner recorded: a proof names whoever the workspace's owner was. */
const PROOF_PERSON_RE = /^([a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?)?$/;
const PROOF_CONVERSATION_RE = /^[A-Za-z0-9._:-]{0,128}$/;
const PROOF_NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
/** Used nonces and revoked sessions held at once. Only signed tickets reach the guard, so this is never near. */
const PROOF_GUARD_MAX = 50_000;

function proofFail(status, message, more = {}) {
  return Object.assign(new Error(message), { status, ...more });
}

function proofSign(crypto, key, head) {
  return crypto.createHmac('sha256', key).update(head).digest('base64url');
}

function proofSeal(crypto, key, kind, claims) {
  const head = `${ kind }.${ Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url') }`;

  return `${ head }.${ proofSign(crypto, key, head) }`;
}

/** The claims of a proof one of `keys` signed, of the kind asked for. A refusal never repeats the proof. */
function proofOpen(crypto, keys, text, kind) {
  const m = PROOF_SHAPE.exec(String(text || ''));
  const what = kind === PROOF_TICKET ? 'ticket' : 'proof';

  if (!m || m[1] !== kind) {
    throw proofFail(403, `That is not a ${ what } Workbench made.`);
  }
  if (!keys?.current || !crypto) {
    throw proofFail(503, 'No proof key is here yet, so no proof can be checked; ask again in a minute.');
  }
  const head = `${ m[1] }.${ m[2] }`;
  const given = Buffer.from(m[3], 'base64url');
  const signed = [keys.current, keys.previous].filter(Boolean).some((key) => {
    const want = Buffer.from(proofSign(crypto, key, head), 'base64url');

    return want.length === given.length && crypto.timingSafeEqual(want, given);
  });

  if (!signed) {
    throw proofFail(403, `That ${ what } was not signed with this cluster's proof key, or the key has been rotated twice since.`);
  }
  let claims = null;

  try {
    claims = JSON.parse(Buffer.from(m[2], 'base64url').toString('utf8'));
  } catch { /* said below */ }
  if (!claims || typeof claims !== 'object' || !PROOF_WORKSPACE_RE.test(claims.w) || !PROOF_PERSON_RE.test(claims.p ?? '-') ||
      !(PROOF_ORIGINS.includes(claims.o) || claims.o === PROOF_RELEASE) || !PROOF_CONVERSATION_RE.test(claims.c ?? '') || !Number.isFinite(claims.x) || !PROOF_NONCE_RE.test(claims.n)) {
    throw proofFail(403, `That ${ what } does not say what a ${ what } says.`);
  }

  return claims;
}

/**
 * The checks a ticket and a session share: in time, for this workspace, for its owner now. `may(person)`, when given,
 * says instead who may run commands in the workspace now (multi-user phase 3, P3.8: its owner, or a member who may).
 */
function proofHolds(claims, {
  workspace, owner, may, at, what,
}) {
  if (claims.x <= at) {
    throw proofFail(403, what === 'ticket' ? 'That ticket has expired: a ticket is good for ten seconds, so run the command again.' : 'This command\'s proof has expired; run the command again.');
  }
  if (claims.w !== workspace) {
    throw proofFail(403, `That ${ what } is for another workspace.`);
  }
  if (may ? !may(claims.p) : claims.p !== String(owner || '')) {
    throw proofFail(403, may ? `That ${ what } names somebody who may not run commands in this workspace now.` : `That ${ what } names somebody who is not this workspace's owner now.`);
  }
}

/**
 * The keys in `source`, `{ current, previous }`: each a Buffer of the key's bytes (as the Secret is mounted) or a
 * base64 string (as the Secret's `data` holds it). Null when there is no usable `current`: then nothing is minted and
 * nothing is believed.
 */
export function proofKeyParse(source) {
  const one = (value) => {
    let bytes = null;

    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      bytes = Buffer.from(value);
    } else if (typeof value === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(value.trim())) {
      bytes = Buffer.from(value.trim(), 'base64');
    }

    return bytes && bytes.length === PROOF_KEY_BYTES ? bytes : null;
  };
  const current = one(source?.current);

  return current ? { current, previous: one(source?.previous) } : null;
}

/** A new key, as the Secret's `data` holds it (base64): for dev-api's proofKeyEnsure. */
export function proofKeyMake(crypto) {
  return crypto.randomBytes(PROOF_KEY_BYTES).toString('base64');
}

/**
 * The Secret's `data` after a rotation: a new `current`, and the old one as `previous`, so proofs signed a moment ago
 * still hold until they expire. Anything signed with the key before that is refused from now on.
 */
export function proofKeyRotate(crypto, data) {
  return { current: proofKeyMake(crypto), ...(data?.current ? { previous: data.current } : {}) };
}

/**
 * A ticket for `person`'s command in `workspace`, from `origin` (PROOF_ORIGINS), signed with the current key:
 * `{ ticket, expires }`. `person` is the workspace's owner name ('' for a workspace with none), as the Installation
 * says now; `conversation` is for phase 3, which proves the actor. Throws 400 for a field of the wrong shape and 503
 * when there is no key.
 */
export function proofMint({
  crypto, keys, workspace, person = '', origin, conversation = '', now = Date.now(),
}) {
  if (!PROOF_WORKSPACE_RE.test(String(workspace || ''))) {
    throw proofFail(400, 'A ticket is for a workspace, by its name.');
  }
  if (!PROOF_PERSON_RE.test(String(person ?? ''))) {
    throw proofFail(400, 'A ticket names its person by an owner name.');
  }
  if (!PROOF_ORIGINS.includes(origin)) {
    throw proofFail(400, `A ticket's origin is one of ${ PROOF_ORIGINS.join(', ') }.`);
  }
  if (!PROOF_CONVERSATION_RE.test(String(conversation || ''))) {
    throw proofFail(400, 'A ticket\'s conversation is a conversation id.');
  }
  if (!keys?.current || !crypto) {
    throw proofFail(503, 'No proof key is here yet, so no ticket can be minted; ask again in a minute.');
  }
  const x = now + PROOF_TICKET_MS;
  const claims = {
    w: workspace, p: String(person || ''), o: origin, ...(conversation ? { c: String(conversation) } : {}), x, n: crypto.randomBytes(16).toString('base64url'),
  };

  return { ticket: proofSeal(crypto, keys.current, PROOF_TICKET, claims), expires: new Date(x).toISOString() };
}

/**
 * A release Job's proof (PROOF_RELEASE): `{ proof, expires }`, a session for `person`'s `workspace` naming the Job
 * `job`, good for `seconds` from now (the Job's deadline, so never past the Job). Throws 400 for a field of the wrong
 * shape and 503 when there is no key.
 */
export function proofReleaseMint({
  crypto, keys, workspace, person = '', job, seconds, now = Date.now(),
}) {
  if (!PROOF_WORKSPACE_RE.test(String(workspace || ''))) {
    throw proofFail(400, 'A release proof is for a workspace, by its name.');
  }
  if (!PROOF_PERSON_RE.test(String(person ?? ''))) {
    throw proofFail(400, 'A release proof names its person by an owner name.');
  }
  if (!PROOF_WORKSPACE_RE.test(String(job || ''))) {
    throw proofFail(400, 'A release proof names its Job.');
  }
  if (!(Number(seconds) > 0) || Number(seconds) * 1000 > PROOF_SESSION_MS) {
    throw proofFail(400, 'A release proof lasts as long as its Job, and never longer than a session.');
  }
  if (!keys?.current || !crypto) {
    throw proofFail(503, 'No proof key is here yet, so no release proof can be minted.');
  }
  const x = now + Number(seconds) * 1000;
  const claims = {
    w: workspace, p: String(person || ''), o: PROOF_RELEASE, c: String(job), x, n: crypto.randomBytes(16).toString('base64url'),
  };

  return { proof: proofSeal(crypto, keys.current, PROOF_SESSION, claims), expires: new Date(x).toISOString() };
}

/**
 * Used tickets and revoked sessions, in this process's memory. `take(nonce)` is true the first time a nonce is seen
 * within PROOF_NONCE_MS; `revoke(nonce)` refuses the session made from that ticket for PROOF_SESSION_MS.
 */
export function proofReplayGuard({ now = () => Date.now() } = {}) {
  const seen = new Map();
  const revoked = new Map();
  const sweep = (map) => {
    const at = now();

    for (const [nonce, until] of map) {
      if (until <= at) {
        map.delete(nonce);
      }
    }
    while (map.size > PROOF_GUARD_MAX) {
      map.delete(map.keys().next().value);
    }
  };

  return {
    take(nonce) {
      sweep(seen);
      if (seen.has(nonce)) {
        return false;
      }
      seen.set(nonce, now() + PROOF_NONCE_MS);

      return true;
    },
    revoke(nonce) {
      revoked.set(nonce, now() + PROOF_SESSION_MS);
      sweep(revoked);
    },
    revoked(nonce) {
      const until = revoked.get(nonce);

      return !!until && until > now();
    },
    report() {
      sweep(seen);
      sweep(revoked);

      return { held: seen.size, revoked: revoked.size };
    },
  };
}

/**
 * Trade a ticket for a session (external-services-api, POST /credentials/proofs/redeem): signed with a key here, a
 * ticket, in time, for `workspace` (the one its caller's ServiceAccount places to) and its owner now, and never used
 * before. A second use is a 409 (`reused`), and the session made at the first is revoked: one of the two was a copy.
 * Answers `{ session, claims, expires }`.
 */
export function proofRedeem({
  crypto, keys, ticket, workspace, owner = '', may = null, guard, now = Date.now(),
}) {
  const claims = proofOpen(crypto, keys, ticket, PROOF_TICKET);

  proofHolds(claims, {
    workspace, owner, may, at: now, what: 'ticket',
  });
  if (!guard.take(claims.n)) {
    guard.revoke(claims.n);
    throw proofFail(409, 'That ticket was used already, so it is refused, and what the first use was given is revoked here. dev-api checks a session by its signature alone and still takes that one: rotate the proof key (dev-api\'s POST /system/proof-key/rotate) to end it there.', { reused: true });
  }
  const x = now + PROOF_SESSION_MS;
  const session = {
    w: claims.w, p: claims.p, o: claims.o, ...(claims.c ? { c: claims.c } : {}), x, n: claims.n,
  };

  return {
    session: proofSeal(crypto, keys.current, PROOF_SESSION, session), claims: session, expires: new Date(x).toISOString(),
  };
}

/**
 * Check a proof of `kind` (a session, unless said): signed with a key here, in time, not revoked, for `workspace`
 * and its owner now. A release Job's (PROOF_RELEASE) holds only where `release` is the pod asking, `{ pod }`, and that
 * pod is one of the Job's: `<job>-<suffix>`. Answers its claims, or throws 403 (503 with no key).
 */
export function proofVerify({
  crypto, keys, proof, kind = PROOF_SESSION, workspace, owner = '', may = null, guard = null, now = Date.now(), release = null,
}) {
  const claims = proofOpen(crypto, keys, proof, kind);

  if (claims.o === PROOF_RELEASE && !release) {
    throw proofFail(403, 'A release Job\'s proof is for its git alone.');
  }
  // A Job's pod is named `<job>-<five letters or digits>`; another Job, named longer, does not pass as this one's.
  if (claims.o === PROOF_RELEASE && !(String(release.pod || '').startsWith(`${ claims.c }-`) && /^[a-z0-9]{5}$/.test(String(release.pod).slice(claims.c.length + 1)))) {
    throw proofFail(403, 'A release Job\'s proof is for that Job\'s own pod.');
  }

  if (guard?.revoked(claims.n)) {
    throw proofFail(403, 'This command\'s proof was revoked: the ticket it came from was used twice.');
  }
  proofHolds(claims, {
    workspace, owner, may, at: now, what: kind === PROOF_TICKET ? 'ticket' : 'proof',
  });

  return claims;
}

/**
 * The check a credential route makes of its request (external-services-api, `proof` in credential-service.mjs):
 * the session in `headers[PROOF_HEADER]`, verified as proofVerify does. A request with none gets 403 marked `noProof`,
 * which says what to do.
 */
export function proofSessionCheck({
  crypto, keys, headers, workspace, owner = '', may = null, guard = null, now = Date.now(), release = null,
}) {
  const proof = String(headers?.[PROOF_HEADER] || '').trim();

  if (!proof) {
    throw proofFail(403, 'This command carries no proof; run it through dev-shell.', { noProof: true });
  }

  return proofVerify({
    crypto, keys, proof, workspace, owner, may, guard, now, release,
  });
}
