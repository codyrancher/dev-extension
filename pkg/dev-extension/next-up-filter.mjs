/**
 * Next up's filter: All, Review, Development and New work, by what the card's work is to the person.
 *
 *   - Review: a pull request whose review is theirs - a review requested from them, a re-look at one they
 *     reviewed, or a review workspace.
 *   - Development: an issue of theirs with a pull request they opened, or a pull request that is theirs: one
 *     they opened, one assigned to them, or a fix workspace that has its pull request.
 *   - New work: an issue assigned to them with no pull request yet - not started, in progress with no workspace,
 *     or a fix workspace whose pull request is not open yet.
 *
 * A card that is none of them (the drawer's agents, Dev's own work, Dependabot, the unassigned pool, interrupt
 * duty's Jira bugs) is under All only. Pure, for tests/next-up-filter.test.mjs; NextUpWidget filters what
 * next-up.mjs listed, so the order, Snooze and Done are as they were.
 *
 * Under it, a second row by repository: All repos, then each repository that has cards. The two rows filter
 * together, and each row counts within the other's choice, so a chip's number is what pressing it shows.
 */

/** The filters, in the order the chips are drawn. `all` is the default and filters nothing. */
export const NEXT_UP_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'review', label: 'Review' },
  { id: 'development', label: 'Development' },
  { id: 'new', label: 'New work' },
];

/** Where the person's choice is kept in their preferences, beside Snooze and Done. */
export const NEXT_UP_FILTER_PREF = 'focus.nextUpFilter';

const lower = (v) => String(v || '').toLowerCase();

/** A filter id the chips know, else `all`. */
export function nextUpFilterId(id) {
  return NEXT_UP_FILTERS.some((f) => f.id === id) ? id : 'all';
}

/**
 * The issue a pull request says it closes, as `owner/repo#n`: from its link, which names the issue's own
 * repository (a pull request can close an issue in another one), else the pull request's repository.
 */
export function closedIssueKey(pr) {
  const issue = pr?.issue;

  if (!issue?.number) {
    return '';
  }
  const at = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(String(issue.url || ''));

  return at ? `${ lower(at[1]) }#${ Number(at[2]) }` : `${ lower(pr.repo) }#${ Number(issue.number) }`;
}

/** The issues the person's own pull requests close, as `owner/repo#n`. */
export function issuesWithMyPr(mine = []) {
  return new Set((mine || []).map(closedIssueKey).filter(Boolean));
}

/**
 * Which filter a card is in: `review`, `development`, `new`, or '' for All only. `statuses` are the workspaces'
 * statuses by name (kind `review` or `fix`, and `pr` once a fix has one); `withPr` is issuesWithMyPr's set.
 */
export function nextUpKindOf(item, { statuses = {}, withPr = new Set() } = {}) {
  if (!item || item.cls === 'other') {
    return '';
  }
  if (item.origin === 'workspace' || item.origin === 'drawer') {
    const s = item.workspace ? statuses?.[item.workspace] : null;

    if (s?.kind === 'review') {
      return 'review';
    }
    if (s?.kind === 'fix') {
      return s.pr ? 'development' : 'new';
    }

    return '';
  }
  if (item.origin === 'pr') {
    if (String(item.task || '').startsWith('review-')) {
      const pr = item.data?.pr || {};

      // Assigned to them and not asked to review it: theirs to carry, not to review.
      return pr.assigned && !pr.reviewRequested ? 'development' : 'review';
    }

    // Every other pull request card is about a pull request of their own (next-up.mjs mineItems).
    return 'development';
  }
  if (item.origin === 'issue') {
    const key = String(item.subject || '').replace(/^issue:/, '');

    return withPr.has(key) ? 'development' : 'new';
  }

  return '';
}

/** Where the person's repository choice is kept, beside the filter's. '' (All repos) filters nothing. */
export const NEXT_UP_REPO_PREF = 'focus.nextUpRepo';

/** The repository chip that filters nothing. */
export const ALL_REPOS = { id: '', label: 'All repos' };

/** A repository choice as the chips key it: `owner/name` in lower case, or '' for All repos. */
export function nextUpRepoId(repo) {
  const id = lower(repo).trim();

  return /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(id) ? id : '';
}

/**
 * The repository a card is about, `owner/name` in lower case, or '' for none (the drawer's agents, Jira bugs, the
 * pool's line). An agent's card names its workspace, not a repository: `workspaceRepos` (name -> repository) gives
 * it, and a workspace that names none is rancher/dashboard's, as next-up.mjs workspaceItems takes it.
 */
export function nextUpRepoOf(item, { workspaceRepos = {} } = {}) {
  if (item?.repo) {
    return lower(item.repo);
  }
  if (item?.workspace && item.origin !== 'drawer') {
    return lower(workspaceRepos?.[item.workspace] || 'rancher/dashboard');
  }

  return '';
}

/** Whether a card passes both rows: the filter (`all` passes everything) and the repository ('' passes everything). */
export function nextUpKeeps(item, { filter = 'all', repo = '' } = {}, context = {}) {
  const id = nextUpFilterId(filter);
  const where = nextUpRepoId(repo);

  return (id === 'all' || nextUpKindOf(item, context) === id) && (!where || nextUpRepoOf(item, context) === where);
}

/** How many cards each filter holds, `{ all, review, development, new }`, within the chosen repository. */
export function nextUpFilterCounts(items = [], context = {}, repo = '') {
  const counts = Object.fromEntries(NEXT_UP_FILTERS.map((f) => [f.id, 0]));

  for (const item of (items || []).filter((i) => nextUpKeeps(i, { repo }, context))) {
    counts.all++;
    const kind = nextUpKindOf(item, context);

    if (kind) {
      counts[kind]++;
    }
  }

  return counts;
}

/**
 * The repository chips, within the chosen filter: All repos first, then each repository with cards, the most
 * first, then by name. A chip says the repository's name, or `owner/name` where two owners share a name. The
 * chosen repository keeps its chip at 0, so it can be let go of. `{ id, label, title, count }` each.
 */
export function nextUpRepoChips(items = [], context = {}, { filter = 'all', repo = '' } = {}) {
  const inFilter = (items || []).filter((i) => nextUpKeeps(i, { filter }, context));
  const counts = new Map();

  for (const item of inFilter) {
    const where = nextUpRepoOf(item, context);

    if (where) {
      counts.set(where, (counts.get(where) || 0) + 1);
    }
  }
  const chosen = nextUpRepoId(repo);

  if (chosen && !counts.has(chosen)) {
    counts.set(chosen, 0);
  }
  const names = [...counts.keys()];
  const nameOf = (full) => full.split('/')[1];
  const shared = (full) => names.filter((n) => nameOf(n) === nameOf(full)).length > 1;
  const chips = names
    .map((full) => ({
      id: full, label: shared(full) ? full : nameOf(full), title: full, count: counts.get(full),
    }))
    .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label));

  return [{ ...ALL_REPOS, title: 'Every repository', count: inFilter.length }, ...chips];
}

/**
 * next-up.mjs nextUp's groups with only the cards both rows keep, the snoozed ones too; with neither row chosen
 * (All and All repos) the groups are left as they are.
 */
export function filterNextUpGroups(groups = [], filter = 'all', context = {}, repo = '') {
  if (nextUpFilterId(filter) === 'all' && !nextUpRepoId(repo)) {
    return groups;
  }
  const keep = (item) => nextUpKeeps(item, { filter, repo }, context);

  return (groups || []).map((g) => ({ ...g, items: (g.items || []).filter(keep), snoozed: (g.snoozed || []).filter(keep) }));
}
