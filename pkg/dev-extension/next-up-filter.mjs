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
 * Beside it, the repository: every one, a whole owner (`owner/*`), or one `owner/name`. The two filter together,
 * and each counts within the other's choice, so a number is what choosing it shows.
 */

import { isDocsRepo } from './link-rules.mjs';

/** The filters, in the order the chips are drawn. `all` is the default and filters nothing. */
export const NEXT_UP_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'review', label: 'Review' },
  { id: 'development', label: 'Development' },
  { id: 'new', label: 'New work' },
  // The docs track (link-rules.mjs, require/doc): a docs pull request open, and docs not started.
  { id: 'documentation', label: 'Documentation' },
  { id: 'newdoc', label: 'New doc' },
];

/** Where the person's choice is kept in their preferences, beside Snooze and Done. */
export const NEXT_UP_FILTER_PREF = 'focus.nextUpFilter';

const lower = (v) => String(v || '').toLowerCase();

/** A filter id the chips know, else `all`. */
export function nextUpFilterId(id) {
  return NEXT_UP_FILTERS.some((f) => f.id === id) ? id : 'all';
}

/**
 * A pull request's issue, as `owner/repo#n`: the one it closes ("Fixes #n"), else the one its "Related Issue" section
 * names (Harvester's template). From its link, which names the issue's own repository (a pull request can close an
 * issue in another one), else the pull request's repository.
 */
export function closedIssueKey(pr) {
  const issue = pr?.issue?.number ? pr.issue : pr?.relatedIssue;

  if (!issue?.number) {
    return '';
  }
  const at = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(String(issue.url || ''));

  return at ? `${ lower(at[1]) }#${ Number(at[2]) }` : `${ lower(pr.repo) }#${ Number(issue.number) }`;
}

/**
 * Whether an assigned issue is already a pull request of the person's, so its own card is left out: one of their open
 * pull requests closes it or names it as its related issue (`withPr`, issuesWithMyPr), or its timeline holds one of
 * their pull requests that references it, open or merged (the queue's `prs`, read from the issue's side, whatever the
 * repository's template calls the link). A merged one means nothing is left for them: it waits for whoever closes the
 * issue (Harvester's QA). A closed, unmerged one links nothing.
 */
export function issueHasMyPr(issue, withPr = new Set()) {
  const key = `${ lower(issue?.repo) }#${ Number(issue?.number) }`;

  return withPr.has(key) || (issue?.prs || []).some((p) => p?.merged || String(p?.state || '').toUpperCase() === 'OPEN');
}

/** The issues the person's own pull requests close, as `owner/repo#n`. */
export function issuesWithMyPr(mine = []) {
  return new Set((mine || []).map(closedIssueKey).filter(Boolean));
}

/**
 * Which filter a card is in: `review`, `development`, `new`, or '' for All only. `statuses` are the workspaces'
 * statuses by name (kind `review` or `fix`, and `pr` once a fix has one); `withPr` is issuesWithMyPr's set.
 */
export function nextUpKindOf(item, { statuses = {}, withPr = new Set(), workspaceRepos = {} } = {}) {
  if (!item || item.cls === 'other') {
    return '';
  }
  // An issue's docs track (link-rules.mjs): docs not started, or their pull request open.
  if (item.task === 'docs-not-started') {
    return 'newdoc';
  }
  if (item.origin === 'docs') {
    return 'documentation';
  }
  // The person's own work in a docs repository is documentation, not development; reviewing one is still a review.
  const kind = nextUpWorkKind(item, { statuses, withPr });

  if (isDocsRepo(nextUpRepoOf(item, { workspaceRepos }))) {
    return { development: 'documentation', new: 'newdoc' }[kind] || kind;
  }

  return kind;
}

/** The kind before the docs repositories are told apart: review, development, new, or ''. */
function nextUpWorkKind(item, { statuses = {}, withPr = new Set() } = {}) {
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

/** Where the repositories and owners the person left out of Next up are kept: `owner/name` and `owner/*` entries. */
export const NEXT_UP_HIDDEN_PREF = 'focus.nextUpHidden';

/** Where the person's repository choice is kept, beside the filter's. '' (every repository) filters nothing. */
export const NEXT_UP_REPO_PREF = 'focus.nextUpRepo';

/**
 * A repository choice as it is kept: `owner/name` or a whole owner as `owner/*`, in lower case, or '' for every
 * repository.
 */
export function nextUpRepoId(repo) {
  const id = lower(repo).trim();

  return /^[a-z0-9_.-]+\/([a-z0-9_.-]+|\*)$/.test(id) ? id : '';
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

/**
 * Whether a repository is one the person left out of Next up (`hidden`, their preferences' `focus.nextUpHidden`): by
 * name, or its whole owner as `owner/*`. A card with no repository is never left out.
 */
export function nextUpHidden(where, hidden = []) {
  const repo = lower(where);

  return !!repo && (hidden || []).some((h) => {
    const id = nextUpRepoId(h);

    return !!id && (id.endsWith('/*') ? repo.startsWith(id.slice(0, -1)) : repo === id);
  });
}

/** next-up.mjs nextUp's answer without the cards of the repositories the person left out: `{ items, groups }`. */
export function withoutHidden(listed, hidden = [], context = {}) {
  if (!(hidden || []).length) {
    return listed;
  }
  const keep = (item) => !nextUpHidden(nextUpRepoOf(item, context), hidden);

  return {
    ...listed,
    items:  (listed?.items || []).filter(keep),
    groups: (listed?.groups || []).map((g) => ({ ...g, items: (g.items || []).filter(keep), snoozed: (g.snoozed || []).filter(keep) })),
  };
}

/** Whether a repository is in a choice: '' takes every one, `owner/*` every one of that owner's. */
function repoIn(where, chosen) {
  if (!chosen) {
    return true;
  }

  return chosen.endsWith('/*') ? where.startsWith(chosen.slice(0, -1)) : where === chosen;
}

/** Whether a card passes the type of work (`all` passes everything) and the repository ('' passes everything). */
export function nextUpKeeps(item, { filter = 'all', repo = '' } = {}, context = {}) {
  const id = nextUpFilterId(filter);
  const where = nextUpRepoId(repo);

  return (id === 'all' || nextUpKindOf(item, context) === id) && (!where || repoIn(nextUpRepoOf(item, context), where));
}

/** How many cards each filter holds, `{ all, review, development, new, documentation, newdoc }`, within the chosen repository. */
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
 * The repository picker's list, counted within the chosen type of work: `{ total, owners }`, each owner
 * `{ id: 'owner/*', owner, count, hidden, repos }` and each repository `{ id, name, count, hidden }`, the most cards
 * first, then the most in every type, then by name. Every repository with cards in any type of work has its row, at 0
 * where the chosen type has none of it (the person, 2026-12-01: the list always shows everything Show in Next up has
 * ticked, not only what the tab has). `hidden` marks what the person left out (their whole owner, or the repository);
 * `total` counts only what is still in. The chosen repository (or owner) is kept at 0 even with no cards, so it can be let go of.
 * `search` keeps the repositories whose `owner/name` holds it, and the owners with any left.
 */
export function nextUpRepoGroups(items = [], context = {}, {
  filter = 'all', repo = '', search = '', hidden = [],
} = {}) {
  const inFilter = (items || []).filter((i) => nextUpKeeps(i, { filter }, context));
  const counts = new Map();
  const every = new Map();

  for (const item of items || []) {
    const where = nextUpRepoOf(item, context);

    if (where) {
      every.set(where, (every.get(where) || 0) + 1);
      counts.set(where, 0);
    }
  }
  for (const item of inFilter) {
    const where = nextUpRepoOf(item, context);

    if (where) {
      counts.set(where, (counts.get(where) || 0) + 1);
    }
  }
  const chosen = nextUpRepoId(repo);

  if (chosen && !chosen.endsWith('/*') && !counts.has(chosen)) {
    counts.set(chosen, 0);
  }
  // What is left out keeps its row at 0, so it can always be ticked back.
  const out = (hidden || []).map(nextUpRepoId).filter(Boolean);

  for (const id of out.filter((h) => !h.endsWith('/*') && !counts.has(h))) {
    counts.set(id, 0);
  }
  const byOwner = new Map();

  for (const [full, count] of counts) {
    const [owner, name] = full.split('/');

    if (!byOwner.has(owner)) {
      byOwner.set(owner, []);
    }
    byOwner.get(owner).push({
      id: full, name, count, all: every.get(full) || 0,
    });
  }
  for (const id of [chosen, ...out].filter((h) => h.endsWith('/*'))) {
    if (!byOwner.has(id.slice(0, -2))) {
      byOwner.set(id.slice(0, -2), []);
    }
  }
  const find = lower(search).trim();
  const order = (a, b) => (b.count - a.count) || (b.all - a.all) || (a.name || a.owner).localeCompare(b.name || b.owner);
  const owners = [...byOwner].map(([owner, repos]) => ({
    id:     `${ owner }/*`,
    owner,
    count:  repos.reduce((n, r) => n + r.count, 0),
    all:    repos.reduce((n, r) => n + r.all, 0),
    hidden: (hidden || []).map(nextUpRepoId).includes(`${ owner }/*`),
    repos:  repos.filter((r) => !find || r.id.includes(find)).map((r) => ({ ...r, hidden: nextUpHidden(r.id, hidden) })).sort(order),
  })).filter((o) => !find || o.repos.length || o.owner.includes(find)).sort(order);
  const shown = inFilter.filter((i) => !nextUpHidden(nextUpRepoOf(i, context), hidden));

  return { total: shown.length, owners };
}

/** What the picker's button says for a choice: every repository, a whole owner, or the repository's name. */
export function nextUpRepoLabel(repo) {
  const id = nextUpRepoId(repo);

  if (!id) {
    return 'All repositories';
  }

  return id.endsWith('/*') ? `All ${ id.slice(0, -2) }` : id;
}

/**
 * next-up.mjs nextUp's groups with only the cards both choices keep, the snoozed ones too; with neither chosen (All,
 * every repository) the groups are left as they are.
 */
export function filterNextUpGroups(groups = [], filter = 'all', context = {}, repo = '') {
  if (nextUpFilterId(filter) === 'all' && !nextUpRepoId(repo)) {
    return groups;
  }
  const keep = (item) => nextUpKeeps(item, { filter, repo }, context);

  return (groups || []).map((g) => ({ ...g, items: (g.items || []).filter(keep), snoozed: (g.snoozed || []).filter(keep) }));
}
