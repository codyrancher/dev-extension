// A workspace's Rancher token, deleted with the workspace (step 21 of the data-model refactor).
//
// Since step 11 a setup that finds no Rancher token of the person's that works mints one through the
// one dashboard tab that wins the claim (`POST /v3/tokens`, described `dev workspace <name>`, with no
// expiry) and hands it to dev-api, which writes it into the workspace's `.env` as RANCHER_TOKEN, with
// the Rancher it answers on as RANCHER_URL. Nothing ever deleted one: a deleted workspace left its token
// in Rancher for good, and 210 of them had piled up by step 11's check.
//
// So when a workspace goes - its DELETE, its tree taken, or the sweep taking a tree whose workspace has
// gone - the token it holds is deleted too, by the token itself. Rancher allows that for a token minted
// through `POST /v3/tokens`: its DELETE handler (rancher/rancher pkg/auth/tokens/manager.go, removeToken,
// v2.15.1 here) refuses "the token for the current session" only when that token is not a derived one,
// and a token made by `POST /v3/tokens` is derived (createDerivedToken sets IsDerived). So dev-api needs
// no Rancher credential of its own and no RBAC on Rancher's Token objects, which would have let it delete
// anybody's. A token that no longer authenticates (deleted already, or expired) answers 401, and there
// is then nothing left to delete.
//
// Only the token this workspace holds is ever looked at; Rancher's list is never read. And it is deleted
// only when it is this workspace's to lose:
//   - no other workspace on this node holds the same token. A new workspace is given the newest working
//     token of another tree before anybody mints one (wsRancherToken), so one token is often in several
//     `.env` files, and deleting it would break every other one;
//   - Rancher describes it as minted for a workspace: for this one (`dev workspace <name>`), or for one
//     that is gone, whose token this workspace inherited and was the last to hold. A token described any
//     other way - one a person put in a `.env` by hand - is never deleted.
//
// Since multi-user P1.6 a person has one token for all their workspaces, kept in their private namespace
// (person-namespace.mjs) and minted as `dev workspaces <owner>`. That token is never deleted with a
// workspace: `kept(token)` says it is a person's, and it is answered `kept` before Rancher is asked; its
// description alone would keep it too. So only a token a tree held from before, minted for that workspace,
// is ever deleted.
//
// A failure is said and answered, never thrown: a workspace's delete goes on whatever Rancher says.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `tokenRevoke`
// or `TOKEN_REVOKE_`. The disk, the cluster and `fetch` are handed in.

/** How the page's mint described a workspace's token before multi-user P1.6 (workspace-service.ts, handRancherToken). */
export const TOKEN_REVOKE_PREFIX = 'dev workspace ';
/** How it describes a person's one workspace token since (`dev workspaces <owner>`): never deleted here. */
export const TOKEN_REVOKE_PERSON_PREFIX = 'dev workspaces ';

/** The longest one call to Rancher may take: a delete waits for this at most twice. */
export const TOKEN_REVOKE_CALL_MS = 10_000;

/** How many deleted tokens' names a process remembers, so a second removal of one tree asks nobody. */
const TOKEN_REVOKE_REMEMBERED = 200;

/** A Rancher token as a setup writes it, `<name>:<key>`: the name is no secret, the key is. */
const TOKEN_REVOKE_SHAPE = /^([A-Za-z0-9_-]+):[A-Za-z0-9]+$/;

/** A workspace's name, as the description carries it. */
const TOKEN_REVOKE_WORKSPACE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The token and the Rancher it answers on, from a workspace's `.env`; null when it holds none. */
export function tokenRevokeEnv(text) {
  const token = /^RANCHER_TOKEN=(\S+)$/m.exec(String(text || ''))?.[1] || '';
  const rancher = /^RANCHER_URL=(\S+)$/m.exec(String(text || ''))?.[1] || '';

  return TOKEN_REVOKE_SHAPE.test(token) ? { token, rancher } : null;
}

/** A token's name, which Rancher's API knows it by (`token-abcde`): never the key after the colon. */
export function tokenRevokeName(token) {
  return TOKEN_REVOKE_SHAPE.exec(String(token || ''))?.[1] || '';
}

/**
 * Whether a token Rancher describes as `description` goes with workspace `name`: minted for it, or
 * minted for a workspace `gone(other)` says is gone, whose token this one inherited. '' when it does,
 * else why not.
 */
export function tokenRevokeWhyKept(description, name, gone) {
  const said = String(description || '');

  if (said.startsWith(TOKEN_REVOKE_PERSON_PREFIX)) {
    return 'it is its person\'s workspace token, kept for all their workspaces';
  }
  if (!said.startsWith(TOKEN_REVOKE_PREFIX)) {
    return 'it was not minted for a workspace';
  }
  const minted = said.slice(TOKEN_REVOKE_PREFIX.length);

  if (minted === name) {
    return '';
  }
  if (TOKEN_REVOKE_WORKSPACE.test(minted) && gone(minted)) {
    return '';
  }

  return `it was minted for ${ minted }, which is still there`;
}

/**
 * The revoker.
 *
 * @param {object} deps
 * @param {(name: string) => {token: string, rancher: string}[]} deps.held What a workspace holds: its tree's
 *   `.env`, and a token a dashboard handed over for it that its setup has not used.
 * @param {(name: string, token: string) => string[]} deps.holders The other workspaces holding a token.
 * @param {(name: string) => boolean} deps.gone Whether a workspace is gone: no Installation, no tree. False
 *   when that cannot be said.
 * @param {(token: string) => boolean|Promise<boolean>} [deps.kept] Whether a token is a person's kept workspace
 *   token (multi-user P1.6): never deleted, and Rancher is not asked about it. A failure to say counts as kept.
 * @param {typeof fetch} deps.fetch
 * @param {(line: string) => void} [deps.log]
 * @param {number} [deps.callMs]
 * @returns {{ revoke: (name: string, held?: {token: string, rancher: string}[]) => Promise<object[]> }}
 *   Each held token's answer, `{ token: <its name>, result, why?, status? }`, `result` one of `deleted`,
 *   `gone` (it no longer authenticates), `shared`, `kept` or `failed`.
 */
export function tokenRevokeFor({
  held, holders, gone, fetch, kept = () => false, log = () => {}, callMs = TOKEN_REVOKE_CALL_MS,
}) {
  const deleted = new Set();
  const flights = new Map();

  function call(method, rancher, id, token) {
    return fetch(`${ rancher.replace(/\/+$/, '') }/v3/tokens/${ encodeURIComponent(id) }`, {
      method,
      headers: { authorization: `Bearer ${ token }`, accept: 'application/json' },
      signal:  AbortSignal.timeout(callMs),
    });
  }

  async function one(name, { token, rancher }) {
    const id = tokenRevokeName(token);

    // A tree taken after its DELETE asks again: what this process deleted is not asked of Rancher twice.
    if (deleted.has(id)) {
      return { token: id, result: 'gone', why: 'deleted already' };
    }
    if (await Promise.resolve().then(() => kept(token)).catch(() => true)) {
      return { token: id, result: 'kept', why: 'it is its person\'s workspace token, kept for all their workspaces' };
    }
    const others = holders(name, token);

    if (others.length) {
      return { token: id, result: 'shared', why: `also held by ${ others.slice(0, 3).join(', ') }${ others.length > 3 ? ` and ${ others.length - 3 } more` : '' }` };
    }
    if (!/^https?:\/\/[^\s'"]+$/.test(rancher || '')) {
      return { token: id, result: 'failed', why: 'no Rancher to ask was recorded with it' };
    }
    const read = await call('GET', rancher, id, token);

    if (read.status === 401) {
      return { token: id, result: 'gone', why: 'it no longer authenticates' };
    }
    if (!read.ok) {
      return { token: id, result: 'failed', status: read.status, why: 'Rancher would not say what it is' };
    }
    const why = tokenRevokeWhyKept((await read.json().catch(() => null))?.description, name, gone);

    if (why) {
      return { token: id, result: 'kept', why };
    }
    const answer = await call('DELETE', rancher, id, token);

    if (answer.status === 401) {
      return { token: id, result: 'gone', why: 'it no longer authenticates' };
    }
    if (!answer.ok) {
      return { token: id, result: 'failed', status: answer.status, why: 'Rancher refused the delete' };
    }
    deleted.add(id);
    if (deleted.size > TOKEN_REVOKE_REMEMBERED) {
      deleted.delete(deleted.values().next().value);
    }

    return { token: id, result: 'deleted' };
  }

  /** One token at a time however many removals ask: a delete and its tree's removal can overlap. */
  function once(name, entry) {
    const id = tokenRevokeName(entry.token);

    if (!flights.has(id)) {
      flights.set(id, one(name, entry)
        .catch((e) => ({ token: id, result: 'failed', why: String(e?.message || e).slice(0, 200) }))
        .finally(() => flights.delete(id)));
    }

    return flights.get(id);
  }

  async function revoke(name, given) {
    const tokens = (given || held(name) || []).filter((h) => tokenRevokeName(h?.token));
    const answers = [];

    for (const entry of tokens) {
      const answer = await once(name, entry);

      answers.push(answer);
      if (answer.result !== 'gone' || answer.why !== 'deleted already') {
        log(`workspace ${ name }: its Rancher token ${ answer.token } ${ answer.result === 'deleted' ? 'deleted' : `${ answer.result }${ answer.why ? ` (${ answer.why })` : '' }` }`);
      }
    }

    return answers;
  }

  return { revoke };
}
