// Every classic scope a person's GitHub token needs, asked for once (the person, 2026-11-30: one token with everything,
// never a second one later to add a scope). The Connect GitHub sheet (connections.mjs), the saved token's check
// (github-token.mjs) and the setup status (setup-status.mjs) all read this list, and the token page's link ticks it.
//
// Each is for a call the code makes with the person's token:
//   repo        pull requests, issues, reviews, checks, forks, contents, Actions reruns, Dependabot alerts (GitHub
//               counts security_events under repo) and the Notes backup repository; git clone and push.
//   workflow    a push whose commits change .github/workflows: GitHub refuses it from a token without this.
//   read:org    GET /user/orgs (organizations and their single sign-on), and gh's organization and team reads.
//   user:email  GET /user/emails, for the commit author's email (the noreply address when the person keeps theirs private).
//   project     Projects (v2) writes: Start fix moves the issue's card on the board (read:project only reads).
// GET /user (login, name, id) needs no scope, so read:user is not asked for.
//
// Pure, for node tests.

/** The scopes, in the order the token page and the sheet list them, with what each is for. */
export const GITHUB_SCOPES = [
  { name: 'repo', purpose: 'Read your pull requests and issues, and push your fixes. Required.', required: true },
  { name: 'workflow', purpose: 'Push a fix that changes a GitHub Actions workflow.', required: false },
  { name: 'read:org', purpose: 'Read your organizations and teams, for review requests and single sign-on.', required: false },
  { name: 'user:email', purpose: 'Read your email, for the author of your commits.', required: false },
  { name: 'project', purpose: 'Move the card on your board when a fix starts.', required: false },
];

/** The scope names, as the token page's `scopes=` takes them. */
export const GITHUB_SCOPE_NAMES = GITHUB_SCOPES.map((s) => s.name);

/** Scopes that include one of these (GitHub's documented hierarchy, for the ones asked for). */
const GITHUB_SCOPE_COVERS = {
  'admin:org': ['read:org'],
  'write:org': ['read:org'],
  user:        ['user:email'],
};

/** Whether a token with `scopes` (X-OAuth-Scopes, as a list) has `wanted`, directly or through a parent scope. */
export function githubScopeHas(scopes, wanted) {
  return (scopes || []).some((s) => s === wanted || (GITHUB_SCOPE_COVERS[s] || []).includes(wanted));
}

/** The scopes asked for that `scopes` lacks, in the list's order. */
export function githubScopesMissing(scopes) {
  return GITHUB_SCOPE_NAMES.filter((name) => !githubScopeHas(scopes, name));
}

/** "repo", "repo and project", "workflow, read:org and project". */
export function githubScopeList(names) {
  const list = [...(names || [])];

  return list.length > 1 ? `${ list.slice(0, -1).join(', ') } and ${ list[list.length - 1] }` : (list[0] || '');
}

/**
 * GitHub's new-token page with every scope ticked, and a description naming where it is used (`Rancher Dev on
 * <host>`), so the person can tell the token apart when they revoke it.
 */
export function githubTokenNewUrl(rancherHost = '') {
  const description = `Rancher Dev${ rancherHost ? ` on ${ rancherHost }` : '' }`;

  return `https://github.com/settings/tokens/new?description=${ encodeURIComponent(description).replace(/%20/g, '+') }&scopes=${ GITHUB_SCOPE_NAMES.join(',') }`;
}
