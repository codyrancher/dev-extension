// The shared browser's GitHub sign-in, from the dashboard: whether it is signed in and who is waiting for
// it to be (dev-api's /github/signin, watched), and "not now". See dev-api's githubSigninStatus: an agent
// whose evidence upload met a signed-out browser, or that ran `tools github`, asks; every Dev page shows
// the prompt (DevShell), as the VPN's login is shown.
import { devApi } from './reviews';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export const GITHUB_SIGNIN_PATH = '/github/signin';

export interface GithubSigninAsk {
  /** The workspace that asked, or what said it was asking. */
  who: string;
  reason: string;
  at: string;
}

export interface GithubSigninStatus {
  signedIn: boolean;
  reachable: boolean;
  detail: string;
  /** Things waiting for the browser to be signed in, newest last. Empty once it is. */
  asks: GithubSigninAsk[];
}

export function githubSigninDismiss(): Promise<Json> {
  return devApi('/github/signin/dismiss', { method: 'POST', body: '{}' });
}
