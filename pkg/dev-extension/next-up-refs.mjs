/**
 * A Next up card's GitHub references, for the column left of its title: the issue on top and the pull request under
 * it, each a link to GitHub. The issue is the problem and the pull request its fix, the way "Fixes #n" points.
 *
 *   - an assigned issue's card: the issue;
 *   - a pull request's card (the person's own, one they review, a bot's): the pull request, and the issue it closes
 *     ("Fixes #n", which names the issue's own repository);
 *   - a workspace's card, or an agent's in a workspace: the issue a fix is for and the pull request it has, or the
 *     pull request a review is of, from the workspace's identity and status;
 *   - anything else (an advisory, the pool, a Jira bug, the drawer): none.
 *
 * Pure, for tests/next-up-refs.test.mjs. `workspaceRows` are the workspaces by name, as home.workspaces lists them.
 */
import { identityOf } from './workspace-identity.mjs';

const lower = (v) => String(v || '').toLowerCase();

/** One reference: `{ kind, number, repo, ref, url }`, `kind` 'issue' or 'pr', or null without a number. */
export function githubRef(kind, repo, number, url = '') {
  const n = Number(number);

  if (!n || !repo) {
    return null;
  }

  return {
    kind, number: n, repo, ref: `${ repo }#${ n }`, url: url || `https://github.com/${ repo }/${ kind === 'pr' ? 'pull' : 'issues' }/${ n }`,
  };
}

/** The issue a pull request closes (its `issue`, from closingIssuesReferences), in the repository its link names. */
export function closedIssueRef(pr, repo) {
  const issue = pr?.issue;

  if (!issue?.number) {
    return null;
  }
  const at = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(String(issue.url || ''));

  return githubRef('issue', at ? lower(at[1]) : repo, issue.number, issue.url || '');
}

/** A card's references, `{ issue, pr }`, each one githubRef or null. */
export function nextUpRefs(item, { statuses = {}, workspaceRows = {} } = {}) {
  const none = { issue: null, pr: null };

  if (!item) {
    return none;
  }
  const row = item.workspace ? workspaceRows?.[item.workspace] : null;
  const repo = lower(item.repo || row?.repo || (item.workspace ? 'rancher/dashboard' : ''));

  switch (item.origin) {
  case 'issue':
    return { issue: githubRef('issue', repo, item.data?.issue?.number || item.number, item.data?.issue?.url || item.url), pr: null };
  case 'pr':
    return { issue: closedIssueRef(item.data?.pr, repo), pr: githubRef('pr', repo, item.number, item.url) };
  case 'bot':
    return { issue: null, pr: githubRef('pr', repo, item.number, item.url) };
  case 'workspace':
  case 'drawer': {
    if (!item.workspace) {
      return none;
    }
    const identity = identityOf(row || { name: item.workspace });
    const status = statuses?.[item.workspace] || {};

    return {
      issue: identity.issue ? githubRef('issue', repo, identity.issue) : null,
      pr:    githubRef('pr', repo, status.pr || identity.pr || 0),
    };
  }
  default:
    return none;
  }
}

/** The references in the column's order, the issue first: what the card draws, one link each. */
export function nextUpRefList(item, context = {}) {
  const { issue, pr } = nextUpRefs(item, context);

  return [issue, pr].filter(Boolean);
}
