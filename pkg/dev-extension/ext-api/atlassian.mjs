// What Jira's and Confluence's clients share (jira-service.mjs, confluence-service.mjs): how their
// tokens are read, and which paths they may be sent to.
//
// Both are Atlassian *Server* products - the cluster's `jiraBase` and `confluenceBase` - whose personal
// access token is a bearer token rather than Jira Cloud's `email:token`, and whose whole API is
// under `/rest/`. Step B2 of the data-model refactor (agents/docs/data-model/refactor-plan.md) moved both
// tokens here from dev-api, beside GitHub's.
//
// Inlined into server.mjs by scripts/gen-ext-api.mjs, so its top-level names are the server's:
// they start with `atlassian`/`ATLASSIAN`.
import { secretFromList } from '../secret-stores.mjs';
import { failure } from './github-service.mjs';

/** How long a token read from the stores is used before the stores are asked again: a Settings save is seen within it. */
const ATLASSIAN_TOKEN_HOLD_MS = 60_000;
/** The longest path and query passed on: a JQL search for five saved filters is a few hundred characters. */
const ATLASSIAN_PATH_MAX = 4_000;

/**
 * One store key (JIRA_TOKEN, CONFLUENCE_TOKEN), per caller, by the rule GitHub's token is read by
 * (github-service.mjs, githubToken) and that every reader of the stores shares (../secret-stores.mjs):
 * the store of the person dev-api placed its caller as (`x-dev-owner`), else the standing owner -
 * this process's own DEV_SECRET_OWNER, else dev-api's (`x-dev-secret-owner`) - else the only store.
 *
 * Held per caller and standing owner, because one holding for everybody would hand the first
 * caller's token to the second, which would act as the wrong person and look like it worked.
 * Unlike GitHub's there is no standing owner kept between requests: nothing here reads Jira or
 * Confluence on its own, so every read is a request's and carries the request's headers.
 *
 * @param {object} deps
 * @param {string} deps.key the store's data key
 * @param {() => Promise<{items: object[]}>} deps.secrets the secret stores, one held LIST
 * @param {string} [deps.envOwner] this process's own DEV_SECRET_OWNER, which outranks dev-api's
 * @param {() => {owner?: string, secretOwner?: string}} deps.asking whose request is being served
 */
export function atlassianToken({
  key, secrets, envOwner = '', asking = () => ({}), now = () => Date.now(),
}) {
  const held = new Map();

  async function token() {
    const caller = String(asking().owner || '');
    const standing = String(envOwner || asking().secretOwner || '').trim();
    const slot = `${ caller }\u0000${ standing }`;
    const kept = held.get(slot);

    if (kept && now() - kept.at < ATLASSIAN_TOKEN_HOLD_MS && kept.token) {
      return kept.token;
    }
    const value = secretFromList((await secrets()).items, key, caller, standing);

    held.set(slot, { at: now(), token: value });

    return value;
  }

  /** Every token held now: what the HTTP layer makes sure no answer carries. */
  function values() {
    return [...held.values()].map((kept) => kept.token).filter((value) => value && value.length >= 8);
  }

  return { key, token, values };
}

/**
 * A path on the product's own REST API, or a 400 saying `refusal`.
 *
 * It is appended to `base` - the one host this service sends that token to - so a path has to stay
 * there once it is resolved: `/rest/` first, nothing that is not a path, and nothing that a `..`
 * would carry out of `/rest/` once the URL is read the way fetch will read it.
 */
export function atlassianRestPath(asked, base, refusal) {
  const p = String(asked || '');

  if (!/^\/rest\//.test(p) || /\s/.test(p) || p.length > ATLASSIAN_PATH_MAX) {
    throw failure(400, refusal);
  }
  const root = new URL(base);
  const url = new URL(`${ base }${ p }`);

  if (url.origin !== root.origin || !url.pathname.startsWith(`${ root.pathname.replace(/\/$/, '') }/rest/`)) {
    throw failure(400, refusal);
  }

  return p;
}

/** A body as the product answered it: its JSON, null for none (Jira's 204), or its text when it is not JSON. */
export async function atlassianBody(response, max = 4_000) {
  const text = await response.text();

  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text.slice(0, max);
  }
}
