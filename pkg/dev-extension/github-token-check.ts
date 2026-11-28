// Asking GitHub about a token from the browser, before it is saved and for the one already saved
// (github-token.mjs has the verdict's rules). Two reads with the token the person holds: `GET /user`
// for who it is and its scopes, `GET /user/orgs` for organizations that need it authorized for SSO.
// Nothing is written to GitHub.
import { githubTokenVerdict } from './github-token.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface GithubTokenVerdict {
  state: 'ok' | 'refused' | 'missing-scope' | 'forbidden' | 'unreachable';
  fatal: boolean;
  login: string;
  scopes: string[];
  missing: string[];
  detail: string;
  ssoUrl: string;
}

/** How long GitHub gets to answer: a check that hangs would leave the GitHub step's button saying Checking. */
const ASK_TIMEOUT_MS = 10_000;

async function ask(token: string, path: string): Promise<{ status: number; scopes?: string | null; sso?: string | null; body?: Json }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ASK_TIMEOUT_MS);

  try {
    const answer = await fetch(`https://api.github.com${ path }`, {
      headers: { Authorization: `Bearer ${ token }`, Accept: 'application/vnd.github+json' },
      signal:  stop.signal,
    });

    return {
      status: answer.status, scopes: answer.headers.get('x-oauth-scopes'), sso: answer.headers.get('x-github-sso'), body: await answer.json().catch(() => ({})),
    };
  } catch {
    // No answer in time, or none at all: the `unreachable` verdict, which says the token was not checked.
    return { status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One read with a token the person is holding, for the connect sheet's check before it is saved (onboarding P3):
 * the status, the scopes, the SSO header, the expiry when GitHub lets a browser read it, and the body. Status 0 for
 * no answer. A read only, like the rest of this file.
 */
export async function githubTokenRead(token: string, path: string): Promise<{ status: number; scopes: string | null; sso: string; expires: string; body: Json }> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ASK_TIMEOUT_MS);

  try {
    const answer = await fetch(`https://api.github.com${ path }`, {
      headers: { Authorization: `Bearer ${ token }`, Accept: 'application/vnd.github+json' },
      signal:  stop.signal,
    });

    return {
      status:  answer.status,
      scopes:  answer.headers.get('x-oauth-scopes'),
      sso:     answer.headers.get('x-github-sso') || '',
      expires: answer.headers.get('github-authentication-token-expiration') || '',
      body:    await answer.json().catch(() => ({})),
    };
  } catch {
    return {
      status: 0, scopes: null, sso: '', expires: '', body: {},
    };
  } finally {
    clearTimeout(timer);
  }
}

/** What GitHub says about `token`. Never throws: a network failure is the `unreachable` verdict. */
export async function checkGithubToken(token: string): Promise<GithubTokenVerdict> {
  const user = await ask(token, '/user');
  const orgs = user.status === 200 ? await ask(token, '/user/orgs?per_page=1') : null;

  return githubTokenVerdict(user, orgs) as GithubTokenVerdict;
}

/**
 * How long the saved token's verdict is trusted: under the five minutes setup-status reads again after, so a
 * token revoked on GitHub shows in the status chip within about five minutes (AC 22).
 */
const KEEP_MS = 4 * 60_000;
let kept: { token: string; at: number; verdict: GithubTokenVerdict } | null = null;

/** The saved token's verdict, asked at most every four minutes for the same token. */
export async function checkSavedGithubToken(token: string, fresh = false): Promise<GithubTokenVerdict> {
  if (!fresh && kept && kept.token === token && Date.now() - kept.at < KEEP_MS) {
    return kept.verdict;
  }
  const verdict = await checkGithubToken(token);

  // A browser that could not reach GitHub says nothing about the token, so that is not kept.
  if (verdict.state !== 'unreachable') {
    kept = { token, at: Date.now(), verdict };
  }

  return verdict;
}
