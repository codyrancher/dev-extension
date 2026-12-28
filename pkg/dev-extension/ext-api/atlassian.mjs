// What Jira's and Confluence's clients share (jira-service.mjs, confluence-service.mjs): which paths
// their tokens may be sent to, and how an answer's body is read.
//
// Both are Atlassian *Server* products - the cluster's `jiraBase` and `confluenceBase` - whose personal
// access token is a bearer token rather than Jira Cloud's `email:token`, and whose whole API is
// under `/rest/`. Step B2 of the data-model refactor (agents/docs/data-model/refactor-plan.md) moved both
// tokens here from dev-api, beside GitHub's.
//
// Inlined into server.mjs by scripts/gen-ext-api.mjs, so its top-level names are the server's:
// they start with `atlassian`/`ATLASSIAN`.
import { failure } from './github-service.mjs';

/** The longest path and query passed on: a JQL search for five saved filters is a few hundred characters. */
const ATLASSIAN_PATH_MAX = 4_000;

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
