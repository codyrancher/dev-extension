// Shared dev-api HTTP client and browser-reachable URL builder.
//
// Kept separate from reviews.ts so unrelated feature modules do not depend on the PR/review domain
// module, and so github-signin.ts can call devFetch directly without a circular import.

import { devFetch, DEV_API, devApiLoadUrl } from './api';
import { runWithGithubSigninRetry } from './github-signin';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export type DevApiInit = RequestInit & { timeoutMs?: number; direct?: boolean };

/**
 * Call a route on dev-api, retrying once automatically after the GitHub sign-in modal completes if
 * dev-api answers that the shared browser needs sign-in. Sign-in routes themselves bypass the retry.
 */
export async function devApi(path: string, init?: DevApiInit): Promise<Json> {
  if (path.startsWith('/github/signin')) {
    return devFetch(`${ DEV_API }${ path }`, init);
  }

  return runWithGithubSigninRetry(() => devFetch(`${ DEV_API }${ path }`, init));
}

/**
 * A path on dev-api, as the browser can reach it.
 *
 * `DEV_API_IN_CLUSTER` is the address an agent uses and is no use in a page: dev-api is a
 * Service in `dev-system` with no route out of the cluster, and the browser gets at it through
 * the apiserver's service proxy, which is what `DEV_API` is. Every link the column makes to a
 * Jira attachment or a reproduction's evidence goes through here, so the one place that knows
 * the difference is this one.
 *
 * Since P1.3 it is the page's byte helper: gh-asset, artifact, Jira attachment and Strata image URLs
 * are all built here, in ui-aggregator-api's form once this page's reads have found it (devApiLoadUrl),
 * so dev-api knows who loads them. devFetch takes either form.
 */
export function devApiUrl(path: string): string {
  return devApiLoadUrl(`${ DEV_API }${ path.startsWith('/') ? path : `/${ path }` }`);
}
