// What GitHub said about a token, as one verdict the GitHub step and the status chip draw (install-
// onboarding F14, F15, F43, AC 15 and 16). The page asks GitHub itself, from the browser, with
// `GET /user` and `GET /user/orgs`: both reads, both with the token the person is holding, so a
// typo, a revoked token or one missing a scope is said before it is saved rather than discovered
// later as a vague My Work banner.
//
// Pure, for node tests; github-token-check.ts makes the two calls.

/** What the token needs for fixes and reviews to work at all. */
const GITHUB_TOKEN_REQUIRED = ['repo'];

/** What it should have, and what is lost without each. */
const GITHUB_TOKEN_WANTED = {
  'read:user': 'your profile is read with it',
  project:     'moving a card on a project board writes, so Start fix cannot set the board status',
};

/** Scopes that include another (GitHub's documented hierarchy, for the ones that matter here). */
const GITHUB_TOKEN_COVERS = {
  user:          ['read:user'],
  'read:user':   ['read:user'],
  project:       ['project'],
  repo:          ['repo'],
};

/** The token page with the scopes Dev asks for already ticked. */
export const GITHUB_TOKEN_NEW_URL = 'https://github.com/settings/tokens/new?description=Rancher+Dev&scopes=repo,read:user,project';

/** `X-OAuth-Scopes`, as a list. */
export function githubTokenScopes(header) {
  return String(header || '').split(',').map((s) => s.trim()).filter(Boolean);
}

function githubTokenHas(scopes, wanted) {
  return scopes.some((s) => s === wanted || (GITHUB_TOKEN_COVERS[s] || []).includes(wanted));
}

/**
 * The verdict, from what `GET /user` answered (`user`: `{ status, scopes, body }`, where scopes is the
 * X-OAuth-Scopes header or null when GitHub sent none, which a fine-grained token never does) and
 * what `GET /user/orgs` answered (`orgs`: `{ status, sso }`, sso being its X-GitHub-SSO header).
 *
 * `{ state, fatal, login, scopes, missing, detail, ssoUrl }`:
 *   state   ok, refused (401: wrong, revoked or expired), missing-scope (works, but not for everything),
 *           forbidden (403 for another reason), unreachable (no answer: a network, not a token, problem);
 *   fatal   the token cannot be used for fixes and reviews: refused, forbidden, or without `repo`.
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
  if (status !== 200) {
    return {
      state: 'forbidden', fatal: true, login: '', scopes: [], missing: [], detail: `GitHub answered ${ status }${ user?.body?.message ? `: ${ user.body.message }` : '' }.`,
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
    for (const scope of GITHUB_TOKEN_REQUIRED) {
      if (!githubTokenHas(scopes, scope)) {
        missing.push(scope);
        fatal = true;
        lines.push(`It has no \`${ scope }\` scope, which cloning, pushing and pull requests need.`);
      }
    }
    for (const [scope, why] of Object.entries(GITHUB_TOKEN_WANTED)) {
      if (!githubTokenHas(scopes, scope)) {
        missing.push(scope);
        lines.push(`No \`${ scope }\` scope: ${ why }.`);
      }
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
