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

/** How many cards each filter holds, `{ all, review, development, new }`. */
export function nextUpFilterCounts(items = [], context = {}) {
  const counts = Object.fromEntries(NEXT_UP_FILTERS.map((f) => [f.id, 0]));

  for (const item of items || []) {
    counts.all++;
    const kind = nextUpKindOf(item, context);

    if (kind) {
      counts[kind]++;
    }
  }

  return counts;
}

/** next-up.mjs nextUp's groups with only the filter's cards, the snoozed ones too; `all` leaves them as they are. */
export function filterNextUpGroups(groups = [], filter = 'all', context = {}) {
  const id = nextUpFilterId(filter);

  if (id === 'all') {
    return groups;
  }
  const keep = (item) => nextUpKindOf(item, context) === id;

  return (groups || []).map((g) => ({ ...g, items: (g.items || []).filter(keep), snoozed: (g.snoozed || []).filter(keep) }));
}
