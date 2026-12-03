// What GitHub said about a token, as one verdict the GitHub step and the status chip draw (install-
// onboarding F14, F15, F43, AC 15 and 16). The page asks GitHub itself, from the browser, with
// `GET /user` and `GET /user/orgs`: both reads, both with the token the person is holding, so a
// typo, a revoked token or one missing a scope is said before it is saved rather than discovered
// later as a vague My Work banner.
//
// Pure, for node tests; github-token-check.ts makes the two calls. The scopes are github-scopes.mjs's, the same list
// the Connect GitHub sheet checks and its link ticks.
import {
  GITHUB_SCOPES, githubScopeHas, githubScopeList, githubTokenNewUrl,
} from './github-scopes.mjs';

/** The token page with every scope ticked. */
export const GITHUB_TOKEN_NEW_URL = githubTokenNewUrl();

/** `X-OAuth-Scopes`, as a list. */
export function githubTokenScopes(header) {
  return String(header || '').split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * The verdict, from what `GET /user` answered (`user`: `{ status, scopes, body }`, where scopes is the
 * X-OAuth-Scopes header or null when GitHub sent none, which a fine-grained token never does) and
 * what `GET /user/orgs` answered (`orgs`: `{ status, sso }`, sso being its X-GitHub-SSO header).
 *
 * `{ state, fatal, login, scopes, missing, detail, ssoUrl }`:
 *   state   ok, refused (401: wrong, revoked or expired), missing-scope (works, but not for everything),
 *           forbidden (403 for another reason), unreachable (no answer, or GitHub not serving the read: down, in
 *           maintenance or rate limiting; a GitHub problem, not a token one, so the token was not checked);
 *   fatal   the token cannot be used for fixes and reviews: refused, forbidden, or without `repo`.
 *
 * Only GitHub turning the token down (401, or a 403 that is not its rate limit) is fatal. A 5xx or a rate limit is
 * GitHub's trouble, not the token's: made fatal, it marks the GitHub step failed and asks for a token that works.
 */
export function githubTokenVerdict(user, orgs) {
  const status = Number(user?.status) || 0;

  if (!status) {
    return {
      state: 'unreachable', fatal: false, login: '', scopes: [], missing: [], detail: 'GitHub could not be reached from this browser, so the token was not checked.',
    };
  }
  if (status === 401) {
    return {
      state: 'refused', fatal: true, login: '', scopes: [], missing: [], detail: `GitHub refused this token (401${ user?.body?.message ? `: ${ user.body.message }` : '' }). It is mistyped, revoked or expired.`,
    };
  }
  if (status === 403 && !/rate limit/i.test(String(user?.body?.message || ''))) {
    return {
      state: 'forbidden', fatal: true, login: '', scopes: [], missing: [], detail: `GitHub answered ${ status }${ user?.body?.message ? `: ${ user.body.message }` : '' }.`,
    };
  }
  if (status !== 200) {
    return {
      state: 'unreachable', fatal: false, login: '', scopes: [], missing: [], detail: `GitHub is not answering right now (${ status }), so the token was not checked.`,
    };
  }
  const login = String(user?.body?.login || '');
  const fineGrained = user?.scopes === null || user?.scopes === undefined;
  const scopes = fineGrained ? [] : githubTokenScopes(user.scopes);
  const lines = [];
  const missing = [];
  let fatal = false;

  if (fineGrained) {
    lines.push('A fine-grained token: GitHub does not list what it can do, so make sure it can read and write the repositories you work in, and their pull requests and issues.');
  } else {
    for (const scope of GITHUB_SCOPES) {
      if (!githubScopeHas(scopes, scope.name)) {
        missing.push(scope.name);
        fatal ||= scope.required;
      }
    }
    if (missing.length) {
      lines.push(`It is missing ${ githubScopeList(missing) }${ fatal ? ', and nothing can be read or pushed without repo' : '' }. Create a token with every scope ticked.`);
    }
  }
  // GET /user/orgs answers with the organizations this token may see, and says in X-GitHub-SSO which it
  // was not authorized for: SAML SSO is per token, granted on the token's own page.
  let ssoUrl = '';

  if (/partial-results|required/i.test(String(orgs?.sso || ''))) {
    const named = /url=(\S+)/.exec(String(orgs.sso));

    ssoUrl = named ? named[1] : 'https://github.com/settings/tokens';
    lines.push('Some organizations need this token authorized for single sign-on: open the token on GitHub and use Configure SSO.');
  }

  return {
    state: fatal ? 'missing-scope' : (missing.length || ssoUrl ? 'missing-scope' : 'ok'),
    fatal,
    login,
    scopes,
    missing,
    detail: lines.join(' '),
    ssoUrl,
  };
}
