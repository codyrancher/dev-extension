/**
 * Whether something is issue or review work, or other (Next up's Order v2, 2026-11-27): "this extension's
 * primary purpose is to solve GitHub and Jira issues as well perform reviews for others", so work always
 * ranks above everything else, and Dev's own building (its repositories, the live workspace, the drawer)
 * is shown last. Pure, for tests/next-up.test.mjs.
 */
import { devSettingsOwnRepos } from './dev-settings.mjs';
import { identityOf, identityFromName, IDENTITY_DEFAULT_REPO } from './workspace-identity.mjs';

/**
 * Dev's own repositories, and the skills it runs on: Dev tooling, not issue work. Derived from the
 * cluster's settings (`extensionRepo`, `skillsRepo`), so with neither set there are none.
 */
export function devRepos() {
  return devSettingsOwnRepos();
}

/** The workspace the live build is made from. */
export const LIVE_WORKSPACE = 'lte-live';

const lower = (text) => String(text || '').trim().toLowerCase();

/** Whether a repository is Dev's own, compared without case. */
export function isDevRepo(repo) {
  return !!lower(repo) && devRepos().includes(lower(repo));
}

/** A workspace (a registrar row, or just a name when there is no row): work when it is an issue, a review or a bug outside Dev's repositories. */
export function workspaceClass(row, name = '') {
  const id = row ? identityOf(row) : identityFromName(name || '');
  const ws = row?.name || name;
  const repo = row?.repo || IDENTITY_DEFAULT_REPO;

  if (ws === LIVE_WORKSPACE || row?.app === 'extension-live' || row?.preview || isDevRepo(repo)) {
    return 'other';
  }
  if ((id.kind === 'review' && id.pr > 0) || (id.kind === 'fix' && id.issue > 0) || (id.kind === 'bug' && id.bug)) {
    return 'work';
  }

  return 'other';
}

/**
 * The class of any of Next up's subjects:
 * - `{ conversation, workspace, row }`: the drawer is other; a workspace's conversation takes its workspace's class;
 * - `{ workspace, row }`: the workspace's class;
 * - `{ repo }`: a pull request, an issue, a bump or an advisory, other in Dev's repositories;
 * - `{ bug }`, `{ task }`, `{ pool }`: work.
 */
export function workClassOf(subject = {}) {
  if (subject.conversation !== undefined || subject.kind === 'drawer') {
    if (subject.kind === 'drawer' || !subject.workspace) {
      return 'other';
    }

    return workspaceClass(subject.row || null, subject.workspace);
  }
  if (subject.workspace) {
    const own = workspaceClass(subject.row || null, subject.workspace);

    return own === 'other' || (subject.repo && isDevRepo(subject.repo)) ? 'other' : 'work';
  }
  if (subject.repo) {
    return isDevRepo(subject.repo) ? 'other' : 'work';
  }

  return 'work';
}
