// The shared browser's GitHub sign-in, from the dashboard: whether it is signed in and who is waiting for
// it to be (dev-api's /github/signin, watched), and "not now". See dev-api's githubSigninStatus: an agent
// whose evidence upload met a signed-out browser, or that ran `tools github`, asks; every Dev page shows
// the prompt (DevShell), as the VPN's login is shown.
import { devApi } from './reviews';
import {
  createGithubSigninWaiter, isGithubSignedOutError, retryAfterGithubSignin
} from './github-signin-wait.mjs';

export { isGithubSignedOutError, retryAfterGithubSignin };

const githubSigninWaiter = createGithubSigninWaiter();

export function waitForGithubSignin(): Promise<boolean> {
  return githubSigninWaiter.wait();
}

export function notifyGithubSigninDone(): void {
  githubSigninWaiter.done();
}

export function notifyGithubSigninCancelled(): void {
  githubSigninWaiter.cancel();
}

export function runWithGithubSigninRetry<T>(call: () => Promise<T>): Promise<T> {
  return retryAfterGithubSignin(call, githubSigninWaiter);
}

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

/**
 * Where a sign-in made from the prompt stands (dev-api's github-login.mjs): signed in, a code wanted (`app`
 * for an authenticator, `sms` for a text, `device` for the code GitHub emails a browser it does not know),
 * a GitHub Mobile approval to make (with the number to match), or why not, in GitHub's words where it gave any.
 */
export interface GithubLoginStep {
  state: 'done' | 'otp' | 'mobile' | 'error' | 'cancelled';
  kind?: 'app' | 'sms' | 'device' | 'mobile' | '';
  number?: string;
  id?: string;
  user?: string;
  error?: string;
}

/** The username and password, typed into GitHub's form by dev-api and not kept. */
export function githubSigninLogin(login: string, password: string): Promise<GithubLoginStep> {
  return devApi('/github/signin/login', { method: 'POST', body: JSON.stringify({ login, password }) });
}

/** The one-time code for the sign-in `id` started; no code asks how a GitHub Mobile approval stands. */
export function githubSigninOtp(id: string, code = ''): Promise<GithubLoginStep> {
  return devApi('/github/signin/otp', { method: 'POST', body: JSON.stringify({ id, code }) });
}

export function githubSigninCancel(): Promise<Json> {
  return devApi('/github/signin/cancel', { method: 'POST', body: '{}' });
}
