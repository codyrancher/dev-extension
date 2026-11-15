// Who the person behind a request is, when dev-api can believe it (step C3 of the data-model refactor).
//
// dev-api has never known who is calling: the page reaches it through the apiserver's service proxy,
// which authenticates the person and opens its own connection without them, and the agents call it
// over the pod network with nothing at all. Since C3 the page's reads come through ui-aggregator-api,
// which the apiserver's front proxy tells who the person is, and it passes that on in `x-dev-caller`
// (base64url JSON of `{ username, uid?, groups, extra }`).
//
// A header is a claim anyone could make: the service proxy carries a page's own headers through, and
// any pod can reach dev-api's port. So the claim is believed only beside a token that proves it came
// from the aggregator: a ServiceAccount token minted for this service's audience (`dev-api`), which the
// apiserver vouches for with a TokenReview naming that audience, of the aggregator's account and no
// other. The same pattern as external-services-api's callers (ext-api/caller-auth.mjs); a module of its
// own because dev-api's packer inlines only its own folder's and the package's modules.
//
//   - No `x-dev-caller`: nothing is claimed, so nothing is checked, and the request is served as every
//     request was before C3 - as nobody in particular. That keeps every other caller (the agents, a page
//     on an older release, the fallback route) exactly as it was; C6 is where those routes narrow.
//   - `x-dev-caller` with the aggregator's token: believed, and recorded on the request; since C4a the
//     write it asks for records it too (caller-writes.mjs). Nothing decides by it yet (step 13, C6).
//   - `x-dev-caller` without a token, with one the apiserver does not vouch for, one for another
//     audience, or one of another account: refused (401 or 403). A request that claims a person and
//     cannot prove where the claim came from is answered with why, never served as someone.
//   - The apiserver could not be asked: 503, nothing remembered, so the next request asks again (the
//     seconds of a rollout before dev-api's right to review tokens lands).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `callerIdentity`/`CALLER_ID`. The TokenReview (`review`) and the hash are handed in.

/** The header the person rides in. */
export const CALLER_ID_HEADER = 'x-dev-caller';
/** The audience the aggregator mints its token for, and the one the review names. */
export const CALLER_ID_AUDIENCE = 'dev-api';
/** The one account whose claim is believed: ui-aggregator-api's, as the apiserver names it. */
export const CALLER_ID_FROM = 'system:serviceaccount:dev-system:ui-aggregator-api';

/** How long a review the apiserver passed is trusted: the aggregator re-mints well before its token ends. */
const CALLER_ID_KEEP_MS = 60_000;
/** A refusal is remembered more briefly, so an account whose token was just minted is let in soon. */
const CALLER_ID_REFUSED_MS = 10_000;
/** Reviews held at once: the aggregator holds one token at a time, a few during a roll. */
const CALLER_ID_HELD_MAX = 64;

/** The person in the header, or null when it is not one: a username, groups and extras as lists of strings. */
export function callerIdentityDecode(value) {
  let claim;

  try {
    claim = JSON.parse(Buffer.from(String(value || ''), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const strings = (list) => Array.isArray(list) && list.every((item) => typeof item === 'string');

  if (!claim || typeof claim.username !== 'string' || !claim.username || !strings(claim.groups || []) || (claim.uid !== undefined && typeof claim.uid !== 'string')) {
    return null;
  }
  const extra = claim.extra && typeof claim.extra === 'object' ? claim.extra : {};

  if (!Object.values(extra).every(strings)) {
    return null;
  }

  return {
    username: claim.username, ...(claim.uid ? { uid: claim.uid } : {}), groups: claim.groups || [], extra,
  };
}

/**
 * The gate. `review(token, audience)` answers the apiserver's TokenReview `status`; `hash(token)` keys
 * what is held, so no token is kept or logged. `check(headers)` answers `{ ok: true, caller }` (caller
 * null when nothing was claimed, else the person and `via`), or `{ ok: false, status, reason }`; it
 * never throws.
 */
export function callerIdentityGate({
  review, hash, from = CALLER_ID_FROM, audience = CALLER_ID_AUDIENCE, now = () => Date.now(),
}) {
  const held = new Map();
  const counts = {
    believed: 0, refused: 0, reviews: 0, failed: 0,
  };
  let lastRefusal = null;

  function refuse(status, reason) {
    counts.refused += 1;
    lastRefusal = { status, reason, at: new Date(now()).toISOString() };

    return { ok: false, status, reason };
  }

  /** Whether the token is the aggregator's, for this audience: `''` when it is, else why not, with a status. */
  async function vouch(token) {
    const key = hash(token);
    const kept = held.get(key);

    if (kept && kept.until > now()) {
      return kept.answer;
    }
    let status;

    try {
      counts.reviews += 1;
      status = await review(token, audience);
    } catch (e) {
      counts.failed += 1;

      return { status: 503, reason: `The apiserver could not review the token beside ${ CALLER_ID_HEADER }: ${ String(e?.message || e).slice(0, 200) }` };
    }
    const user = String(status?.user?.username || '');
    const audiences = Array.isArray(status?.audiences) ? status.audiences : [];
    let answer = { status: 0, reason: '' };

    if (!status?.authenticated) {
      answer = { status: 401, reason: `The apiserver does not vouch for the token beside ${ CALLER_ID_HEADER } for ${ audience }.` };
    } else if (audiences.length && !audiences.includes(audience)) {
      answer = { status: 401, reason: `The token beside ${ CALLER_ID_HEADER } is for ${ audiences.join(', ') }, not ${ audience }.` };
    } else if (user !== from) {
      answer = { status: 403, reason: `${ CALLER_ID_HEADER } is believed only from ${ from }, not ${ user || 'that account' }.` };
    }
    if (held.size >= CALLER_ID_HELD_MAX) {
      held.delete(held.keys().next().value);
    }
    held.set(key, { answer, until: now() + (answer.status ? CALLER_ID_REFUSED_MS : CALLER_ID_KEEP_MS) });

    return answer;
  }

  async function check(headers = {}) {
    const claimed = headers[CALLER_ID_HEADER];

    if (claimed === undefined) {
      return { ok: true, caller: null };
    }
    const token = /^Bearer\s+(\S+)\s*$/i.exec(String(headers.authorization || ''))?.[1] || '';

    if (!token) {
      return refuse(401, `${ CALLER_ID_HEADER } is believed only with ${ from }'s token for ${ audience }, and this request has none.`);
    }
    const answer = await vouch(token);

    if (answer.status) {
      return refuse(answer.status, answer.reason);
    }
    const person = callerIdentityDecode(claimed);

    if (!person) {
      return refuse(400, `${ CALLER_ID_HEADER } is not a person: base64url JSON of { username, uid?, groups, extra }.`);
    }
    counts.believed += 1;

    return { ok: true, caller: { ...person, via: 'ui-aggregator-api' } };
  }

  /** What /system/calls says of it: whose claims are believed, how many were, and the last refusal. */
  function report() {
    return {
      header: CALLER_ID_HEADER, from, audience, held: held.size, ...counts, lastRefusal,
    };
  }

  return { check, report };
}
