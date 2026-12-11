// Giving the agent pod the identity of whoever opened the terminal.
//
// The pod has a ServiceAccount, as every pod does, and it is the wrong credential in both
// directions. Rancher does not accept a Kubernetes ServiceAccount token at all - it resolves to
// `system:cattle:error` and answers 401 - so the Studio's own service, which forwards whatever
// its caller presented and holds nothing of its own, tells the agent it sent no credential. And
// where the ServiceAccount does work, straight at the apiserver, it works as cluster-admin:
// more than the person watching is likely to have, the same for everybody, and attributable to
// nobody afterwards.
//
// So the browser mints a Rancher API token as the signed-in user and leaves it in a Secret the
// pod reads at pane start. One token is the whole answer, because everything the agent might
// want is behind the same Rancher:
//
//   Rancher's own API          $RANCHER_URL/v1/..., /v3/...
//   Kubernetes                 $RANCHER_URL/k8s/clusters/local, as a kubeconfig
//   a registered extension     $RANCHER_URL + the registry entry's url, which is a path on it
//
// (Extension Studio's service was a fourth, reached directly in-cluster; Studio was removed on
// 2026-11-12.)
//
// Two things to be clear about rather than quiet about. This puts a named person's Rancher
// credential in a pod that any admin can exec into, and all panes run as one user, so it is not
// separated per conversation; the chord is already admin-only, which is what makes that a
// bounded rather than a new exposure. And a conversation outlives the panel, so a detached
// agent loses its credential when the token expires - which is the intended end of it, not a
// bug to work around.
import { AGENT_NS, AGENT_BASE, AGENT_OBJECT } from './pod';
import { DEV_API, devFetch, meNow, readMe } from './api';
import { meRecordAgentOwn } from './me-record.mjs';
import { notePageWrite } from './page-calls';
import { uiAggKubePath, uiAggKubeWriteOr } from './ui-aggregator-write.mjs';
import { UI_AGG_AGENT_CREDENTIALS } from './ui-aggregator-api/names.mjs';
import { readKept, writeKept } from './page-memory.mjs';
import { pageVisit } from './visit-gate.mjs'; // ── workspace design ── no mint from an automated load

/** The Secret the pod reads, in `dev-agents` beside it. One object, replaced, rather than one per person or per pane. */
export const AGENT_CREDENTIAL_SECRET = 'agent-credential';

/**
 * How long a minted token lives.
 *
 * Long enough that a working session is not interrupted, short enough that a token forgotten in
 * a pod stops being useful the same day. It is refreshed every time the panel opens, so the
 * only thing this actually bounds is how long an agent keeps working after the last person
 * closed their browser.
 */
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

/** What the token is called in Rancher's own list, where somebody may go looking to revoke it. */
const TOKEN_DESCRIPTION = 'Extension Studio agent terminal';

interface MintedToken {
  /** The value, `token-xxxxx:secret`, which Rancher returns exactly once. */
  token: string;
  /** The object to delete to revoke it. */
  id: string;
  /** Who it acts as. */
  userId: string;
  /** When Rancher made it, in ms: what tells a newer token from an older one. */
  createdTS: number;
}

/**
 * How long a page load leaves the pod on this browser's last mint (2026-11-26).
 *
 * Every Dev page mounts the drawer's list, and its refresh minted a token and revoked every
 * other one each time. Two tabs loading together - a restored session, or a screenshot tab
 * beside the person's - each revoked the other's, and whichever wrote the Secret last could
 * be one the other had just revoked: the pod held a dead credential until somebody opened the
 * panel. A page load now mints only when this browser has not in the last half hour; opening
 * the panel still always does (`force`).
 */
const REMINT_AFTER_MS = 30 * 60 * 1000;
const MINTED_KEY = 'agent-credential-minted';

/** This browser's last mint (or the start of one in another tab), as `{ at, userId }`. */
function lastMint(): { at: number; userId: string } | null {
  try {
    const kept = JSON.parse(readKept(MINTED_KEY) || 'null');

    return kept && Number.isFinite(kept.at) ? { at: kept.at, userId: String(kept.userId || '') } : null;
  } catch {
    return null;
  }
}

function secretPath(): string {
  return `${ AGENT_BASE }/v1/secret/${ AGENT_NS }/${ AGENT_CREDENTIAL_SECRET }`;
}

/**
 * Mint a Rancher API token as the person whose session this is.
 *
 * Norman's `/v3/token` rather than Steve's token collection, because only this one answers with
 * the secret half. Rancher returns it once and never again, which is also why nothing here
 * tries to reuse a token it can see in the Secret: it can read that one back, but it cannot
 * check it, and a token somebody revoked from Rancher's own page would otherwise be handed to
 * the agent for ever.
 */
async function mintToken(): Promise<MintedToken> {
  const created = await devFetch('/v3/token', {
    method: 'POST',
    body:   JSON.stringify({
      type: 'token', description: TOKEN_DESCRIPTION, ttl: TOKEN_TTL_MS,
    }),
  });

  if (!created?.token) {
    throw new Error('Rancher created a token but did not return its value, so there is nothing to give the agent.');
  }

  return {
    token: created.token, id: created.id, userId: created.userId || '', createdTS: Number(created.createdTS) || Date.now(),
  };
}

/**
 * Revoke every token this feature has minted for this person except the one just made.
 *
 * A sweep rather than "delete the one the Secret used to hold", which is what this did first
 * and which leaks. Two panels opening at once, or a mint whose Secret write lost the race, both
 * leave a token nothing has a record of - and nothing would ever revoke it, so they accumulate
 * in the person's own API key list until somebody notices. Measured on this cluster after an
 * afternoon of reloading: three live where there should have been one.
 *
 * Scoped to this person's own tokens by `userId`, and that is not belt-and-braces. An admin
 * listing `/v3/tokens` sees everybody's, so a sweep on the description alone would revoke a
 * colleague's agent credential and end their conversation from across the cluster.
 *
 * It never fails loudly. A tidy-up that could not run is a token to clear next time, not a
 * reason to refuse somebody a terminal.
 */
async function revokeOthers(minted: MintedToken): Promise<string[]> {
  const listing = await devFetch('/v3/tokens').catch(() => null);
  // Only the ones made before this one: a newer token is another tab's, mid-way through the
  // same steps, and revoking it is how two tabs used to leave the pod with a dead credential.
  const stale = (listing?.data || []).filter((token: any) => (
    token?.description === TOKEN_DESCRIPTION &&
    token?.userId === minted.userId &&
    token?.id !== minted.id &&
    (Number(token?.createdTS) || 0) < minted.createdTS
  ));

  await Promise.all(stale.map((token: any) => (
    devFetch(`/v3/tokens/${ token.id }`, { method: 'DELETE' }).catch(() => null)
  )));

  return stale.map((token: any) => String(token.id));
}

function secretBody(minted: MintedToken): Record<string, unknown> {
  return {
    apiVersion: 'v1',
    kind:       'Secret',
    type:       'Opaque',
    metadata:   {
      namespace: AGENT_NS,
      name:      AGENT_CREDENTIAL_SECRET,
      labels:    { app: AGENT_OBJECT },
    },
    data: {
      token:   btoa(minted.token),
      user:    btoa(minted.userId),
      tokenId: btoa(minted.id),
    },
  };
}

/** What the panel says after "The agent has no Rancher identity:" when there is nowhere to put this person's (S23). */
export const AGENT_CREDENTIAL_NOWHERE = 'Workbench can\'t store it for your own agent yet, so it was not written anywhere.';

/**
 * Whether GET /me/agent says the caller's agent is the adopted one in `dev-agents`, the pod the Secret before
 * PUT /me/agent-credential belongs to. Read fresh, never a preview's; unread is no.
 */
async function agentAdoptedHere(): Promise<boolean> {
  const agent = await devFetch(`${ DEV_API }/me/agent`, { timeoutMs: 8_000 }).catch(() => null);

  return agent?.adopted === true && agent?.pod === `${ AGENT_NS }/${ AGENT_OBJECT }`;
}

/** A token that was written nowhere, revoked at once rather than left in the person's list until the next mint's sweep. */
function revokeMinted(minted: MintedToken): Promise<unknown> {
  return devFetch(`/v3/tokens/${ minted.id }`, { method: 'DELETE' }).catch(() => null);
}

/**
 * Put the credential where the pod will find it, replacing whatever was there.
 *
 * Since multi-user phase 3 (P3.5, S23) dev-api's PUT /me/agent-credential: it writes the place GET /me/agent names
 * for the proven caller only, refuses a `user` that is not theirs, and answers no token. Any failure but a 404 or 405
 * is shown. Those two are a dev-api without the route. Then the road before writes the one Secret in `dev-agents`,
 * which is the adopted pod's, so it is taken only for the person GET /me/agent says that pod is (D's N=41: another
 * person's panel wrote their token there, and the adopted person's agent acted as them). Anyone else's is an error
 * the panel shows, and the token is revoked. The road before is through ui-aggregator-api as the person
 * (`agentcredentials/agent-credential`, written whole into that Secret), or through Steve (writeSecretViaSteve) while
 * the aggregator is not there to ask; R2 deletes it.
 */
async function writeSecret(minted: MintedToken): Promise<void> {
  try {
    await devFetch(`${ DEV_API }/me/agent-credential`, {
      method: 'PUT', body: JSON.stringify({ spec: { token: minted.token, user: minted.userId, tokenId: minted.id } }),
    });

    return;
  } catch (e: any) {
    if (e?.status !== 404 && e?.status !== 405) {
      throw e;
    }
  }
  if (!await agentAdoptedHere()) {
    await revokeMinted(minted);
    throw new Error(AGENT_CREDENTIAL_NOWHERE);
  }
  await uiAggKubeWriteOr({
    action:        `update ${ UI_AGG_AGENT_CREDENTIALS }`,
    name:          AGENT_CREDENTIAL_SECRET,
    viaAggregator: () => devFetch(`${ AGENT_BASE }${ uiAggKubePath(UI_AGG_AGENT_CREDENTIALS, { namespace: AGENT_NS, name: AGENT_CREDENTIAL_SECRET }) }`, {
      method: 'PUT', body: JSON.stringify({ spec: { token: minted.token, user: minted.userId, tokenId: minted.id } }),
    }),
    viaSteve: () => writeSecretViaSteve(minted),
    note:     notePageWrite,
  });
}

/**
 * The same through Steve, as before C4b.
 *
 * Read first for the resourceVersion, because Steve refuses a replace without one. A create
 * that loses a race with another tab is retried as a replace rather than reported: both tabs
 * are the same person minting the same kind of token, and the later one winning is correct -
 * the one that lost is then swept by revokeOthers rather than stranded.
 */
async function writeSecretViaSteve(minted: MintedToken): Promise<void> {
  const existing = await devFetch(secretPath()).catch(() => null);

  if (!existing) {
    await devFetch(`${ AGENT_BASE }/v1/secret`, { method: 'POST', body: JSON.stringify(secretBody(minted)) })
      .catch(async() => {
        const now = await devFetch(secretPath());

        await replaceSecret(minted, now.metadata.resourceVersion);
      });

    return;
  }

  await replaceSecret(minted, existing.metadata.resourceVersion);
}

function replaceSecret(minted: MintedToken, resourceVersion: string): Promise<unknown> {
  const body = secretBody(minted);

  return devFetch(secretPath(), {
    method: 'PUT',
    body:   JSON.stringify({ ...body, metadata: { ...(body.metadata as object), resourceVersion } }),
  });
}

/**
 * Make sure the agent pod is holding a usable credential for this person, and return who it
 * now acts as.
 *
 * Called when the panel opens, before any pane is started, because the pane reads the Secret on
 * the way up and a pane that started first would be the one without an identity. Minting every
 * time rather than checking is deliberate: checking would cost a call that can only answer
 * "there is a token here", which is not the question - the question is whether it still works,
 * and the cheapest honest answer to that is a fresh one.
 */
/**
 * Whether this person mints the agent's credential: GET /me names the agent pod as theirs, or there is no record (a
 * dev-api older than phase 2). GET /me not answering (a 5xx, R2 before Finish) mints nothing: the agent is nobody's yet.
 */
export async function mintsForThisPerson(): Promise<boolean> {
  if (!meNow.known) {
    await readMe().catch(() => undefined);
  }

  return meRecordAgentOwn(meNow.record, meNow.known) === true;
}

/** The mint this page owes the person once they are here (see ensureAgentCredential), asked for once. */
let mintOnVisit: (() => void) | null = null;

/** Wait once before retrying a transient browser network failure (e.g. mobile wake or 5G handoff). */
const TRANSIENT_RETRY_DELAY_MS = 800;

function isTransientNetworkError(e: any): boolean {
  return !!e && !e.status && e.message !== AGENT_CREDENTIAL_NOWHERE;
}

function pauseRetry(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export async function ensureAgentCredential({ force = false, retryDelayMs = TRANSIENT_RETRY_DELAY_MS }: { force?: boolean; retryDelayMs?: number } = {}): Promise<string> {
  const last = lastMint();

  if (!force && last && Date.now() - last.at < REMINT_AFTER_MS) {
    return last.userId;
  }
  /*
   * ── workspace design ── A mint nobody asked for waits for a person's visit (visit-gate.mjs). Every
   * capture is an isolated context with empty storage, so the claim above never held there and each one
   * minted a token and rewrote the Secret, about once a minute while agents took screenshots. The page
   * goes on without it and mints the moment a person is here; a forced mint (the panel opened by hand,
   * the chip's Renew) is the person's and is not held.
   */
  if (!force && !pageVisit().visited()) {
    if (!mintOnVisit) {
      mintOnVisit = pageVisit().onVisit(() => {
        ensureAgentCredential().catch(() => {});
      });
    }

    return last?.userId || '';
  }
  // Only the person whose record names the agent pod gives it their identity (multi-user P2.7): anyone else would lend
  // the agent their own token by accident. A guard, not a boundary: every person with access is an administrator.
  if (!await mintsForThisPerson()) {
    return '';
  }
  // Said before the mint, so a second tab loading in the same moment sees it and leaves this one to it.
  writeKept(MINTED_KEY, JSON.stringify({ at: Date.now(), userId: last?.userId || '' }));
  let minted: MintedToken;

  try {
    try {
      minted = await mintToken();
    } catch (e: any) {
      if (!isTransientNetworkError(e)) {
        throw e;
      }
      await pauseRetry(retryDelayMs);
      minted = await mintToken();
    }

    try {
      await writeSecret(minted);
    } catch (e: any) {
      if (!isTransientNetworkError(e)) {
        throw e;
      }
      await pauseRetry(retryDelayMs);
      await writeSecret(minted);
    }
  } catch (e) {
    // Roll back the optimistic stamp so a failed mint does not suppress non-forced mints for REMINT_AFTER_MS.
    writeKept(MINTED_KEY, last ? JSON.stringify(last) : '');
    throw e;
  }

  // After the new one is in place, so a failure here leaves the agent working with a spare
  // token rather than leaves it with none.
  const revoked = await revokeOthers(minted);

  // An older tab may have written its token over ours after we wrote, and that token is one we
  // have just revoked: put ours back, so the pod is never left holding a dead one.
  const held = await devFetch(secretPath()).catch(() => null);
  const heldId = held?.data?.tokenId ? atob(held.data.tokenId) : '';

  if (heldId && heldId !== minted.id && revoked.includes(heldId)) {
    await writeSecret(minted);
  }
  writeKept(MINTED_KEY, JSON.stringify({ at: Date.now(), userId: minted.userId }));

  return minted.userId;
}

/**
 * Who the agents act as and until when, for an administrator's status chip (install-onboarding F25,
 * AC 23): the Secret's user and token id, and that token's expiry as Rancher has it. `missing` is a
 * Secret with no token, or a token Rancher no longer has (revoked); `expired` one past its time, which
 * `expiresAt` dates; null when the Secret cannot be read,
 * which for anybody but an administrator is always.
 */
export async function readAgentCredential(): Promise<{ user: string; userName: string; expiresAt: string; missing: boolean; expired: boolean } | null> {
  const held = await devFetch(secretPath()).catch(() => null);

  if (!held) {
    return null;
  }
  const tokenId = held.data?.tokenId ? atob(held.data.tokenId) : '';
  const user = held.data?.user ? atob(held.data.user) : '';

  if (!tokenId) {
    return {
      user, userName: user, expiresAt: '', missing: true, expired: false,
    };
  }
  const [token, who] = await Promise.all([
    devFetch(`/v3/tokens/${ tokenId }`).catch((e: any) => (Number(e?.status) === 404 ? null : undefined)),
    user ? devFetch(`/v3/users/${ user }`).catch(() => null) : Promise.resolve(null),
  ]);

  return {
    user,
    userName:  String(who?.username || who?.name || user),
    expiresAt: String(token?.expiresAt || ''),
    // Revoked (Rancher no longer has it) is told from expired (it has it, past its time), so the chip can say when.
    missing:   token === null,
    expired:   !!token?.expired,
  };
}

/**
 * Whether the drawer's agents have no token to act with (P3 sign-off F): its Secret is not there at all, or the
 * token in it was revoked or ran out. False when that cannot be told (the Secret could not be read for another
 * reason), since a read that failed is not evidence.
 */
export async function agentCredentialGone(): Promise<boolean> {
  const absent = await devFetch(secretPath()).then(() => false, (e: any) => Number(e?.status) === 404);

  if (absent) {
    return true;
  }
  const held = await readAgentCredential().catch(() => null);

  return !!held && (held.missing || held.expired);
}

/** Mint a new one now, whoever minted last: the chip's Renew. Panes read it when they next start. */
export function renewAgentCredential(): Promise<string> {
  return ensureAgentCredential({ force: true });
}
