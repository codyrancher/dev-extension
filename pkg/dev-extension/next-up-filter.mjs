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

import { isDocsRepo, linksIssue } from './link-rules.mjs';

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
 * What an empty tab says above its list: why nothing waits there - the view's filter (with how many cards All keeps), or
 * the tab - and the snoozed cards it still holds, which stay listed under it (the person, 2026-12-04). `cards` is the
 * work on show in every tab, `filtered` whether a view's filter is on, `all` what that filter keeps under All, and
 * `firstRun` what is said when there is no work at all (first-run-copy.mjs).
 */
export function nextUpEmptySentence({
  filter = 'all', cards = 0, filtered = false, all = 0, snoozed = 0, firstRun = '',
} = {}) {
  const id = nextUpFilterId(filter);
  const type = id === 'all' ? '' : `${ NEXT_UP_FILTERS.find((f) => f.id === id).label } `;
  const one = snoozed === 1;
  const asleep = snoozed > 0 ? ` apart from the ${ one ? 'one' : snoozed } snoozed below` : '';

  if (cards > 0 && filtered) {
    const elsewhere = id !== 'all' && all > 0 ? ` ${ all === 1 ? 'One card under All does' : `${ all } cards under All do` }.` : '';

    return snoozed > 0 ? `Only the ${ one ? 'one' : snoozed } snoozed ${ type }${ one ? 'card' : 'cards' } below ${ one ? 'matches' : 'match' } this filter.${ elsewhere }` : `No ${ type }card matches this filter.${ elsewhere }`;
  }
  if (cards > 0 && id !== 'all') {
    return `No ${ type }cards right now${ asleep }. Everything else is under All.`;
  }

  return asleep ? `Nothing needs you here${ asleep }.` : firstRun;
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
 * their pull requests that does, open or merged (the queue's `prs`, read from the issue's side, kept by link-rules.mjs
 * linksIssue: a mention is not one). A merged one means nothing is left for them: it waits for whoever closes the issue
 * (Harvester's QA). A closed, unmerged one links nothing.
 */
export function issueHasMyPr(issue, withPr = new Set()) {
  const key = `${ lower(issue?.repo) }#${ Number(issue?.number) }`;

  // Only a PR of theirs (a timeline PR read before `mine` was kept is theirs) that is the issue's by the link rules
  // (link-rules.mjs linksIssue): a mention is not one, nor a teammate's PR.
  return withPr.has(key) || (issue?.prs || []).filter((p) => p?.mine !== false && linksIssue(p)).some((p) => p?.merged || String(p?.state || '').toUpperCase() === 'OPEN');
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

// ── Milestones (the person, 2026-12-01) ────────────────────────────────────────────────────────────
//
// A card's milestone is its plan's (next-up-refs.mjs nextUpMilestone: the issue's first), so a milestone is its
// owner's rather than a repository's: rancher's v2.17.0 is rancher/dashboard's and rancher/rancher's, harvester's
// v1.10.0 is on harvester-ui-extension's and docs' cards too. A milestone is chosen as `owner/title`; several can be
// (one release per product is a release cycle), and none chooses every card.

/** Where the person's milestone choice is kept: a list of `owner/title`, and NEXT_UP_NO_MILESTONE. */
export const NEXT_UP_MILESTONE_PREF = 'focus.nextUpMilestones';

/** The choice for the cards that are work with no milestone: planned work no release holds. */
export const NEXT_UP_NO_MILESTONE = '~none';

/** A milestone choice as it is kept: `owner/title` with the owner in lower case, NEXT_UP_NO_MILESTONE, or ''. */
export function nextUpMilestoneChoice(id) {
  const text = String(id ?? '').trim();

  if (text === NEXT_UP_NO_MILESTONE) {
    return text;
  }
  const at = text.indexOf('/');

  return at > 0 && at < text.length - 1 && /^[a-z0-9_.-]+$/i.test(text.slice(0, at)) ? `${ lower(text.slice(0, at)) }/${ text.slice(at + 1) }` : '';
}

/**
 * A card's milestone as the filter reads it, `{ id, owner, title, due }`, or null for a card that is not GitHub's or
 * Jira's work (an agent's, a workspace's without a pull request), which no milestone choice keeps. `context.milestoneOf`
 * is the card's milestone (NextUpWidget: next-up-refs.mjs nextUpMilestone): its owner is the one its GitHub link names,
 * and a Jira bug's fix version is Jira's.
 */
export function nextUpMilestoneOf(item, context = {}) {
  const m = typeof context.milestoneOf === 'function' ? context.milestoneOf(item) : null;

  if (!m) {
    return null;
  }
  if (!m.title) {
    return {
      id: NEXT_UP_NO_MILESTONE, owner: '', title: '', due: '',
    };
  }
  const owner = lower(/github\.com\/([^/]+)\//i.exec(String(m.url || ''))?.[1] || (item?.origin === 'bug' ? 'jira' : String(nextUpRepoOf(item, context)).split('/')[0]));

  return {
    id: `${ owner }/${ m.title }`, owner, title: String(m.title), due: String(m.due || ''),
  };
}

/** Whether a card is in a milestone choice: none chosen keeps every card. */
function milestoneIn(item, milestones, context) {
  const chosen = (milestones || []).map(nextUpMilestoneChoice).filter(Boolean);

  return !chosen.length || chosen.includes(nextUpMilestoneOf(item, context)?.id);
}

/**
 * Whether a card passes the type of work (`all` passes everything), the repository ('' passes everything), the
 * milestones (none passes everything) and the view (`context.viewKeeps`, the Workbench's saved filter: one lens over
 * every tab and count, workbench-views.mjs; none passes everything).
 */
export function nextUpKeeps(item, { filter = 'all', repo = '', milestones = [] } = {}, context = {}) {
  const id = nextUpFilterId(filter);
  const where = nextUpRepoId(repo);

  return (id === 'all' || nextUpKindOf(item, context) === id) && (!where || repoIn(nextUpRepoOf(item, context), where)) && milestoneIn(item, milestones, context)
    && (typeof context.viewKeeps !== 'function' || context.viewKeeps(item));
}

/** How many cards each filter holds, `{ all, review, development, new, documentation, newdoc }`, within the chosen repository and milestones. */
export function nextUpFilterCounts(items = [], context = {}, repo = '', milestones = []) {
  const counts = Object.fromEntries(NEXT_UP_FILTERS.map((f) => [f.id, 0]));

  for (const item of (items || []).filter((i) => nextUpKeeps(i, { repo, milestones }, context))) {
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
  filter = 'all', repo = '', search = '', hidden = [], milestones = [],
} = {}) {
  const inFilter = (items || []).filter((i) => nextUpKeeps(i, { filter, milestones }, context));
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
 * next-up.mjs nextUp's groups with only the cards every choice keeps, the snoozed ones too; with none chosen (All,
 * every repository, any milestone) the groups are left as they are.
 */
export function filterNextUpGroups(groups = [], filter = 'all', context = {}, repo = '', milestones = []) {
  if (nextUpFilterId(filter) === 'all' && !nextUpRepoId(repo) && !(milestones || []).length && typeof context.viewKeeps !== 'function') {
    return groups;
  }
  const keep = (item) => nextUpKeeps(item, { filter, repo, milestones }, context);

  return (groups || []).map((g) => ({ ...g, items: (g.items || []).filter(keep), snoozed: (g.snoozed || []).filter(keep) }));
}

/** A milestone title's version numbers, for its order: `v1.10.0` before `v1.11.0`, a title with none after. */
function versionOf(title) {
  const m = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(title || ''));

  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null;
}

/** Due first, the soonest first; then by version; then by title. */
function milestoneOrder(a, b) {
  const da = Date.parse(a.due || '');
  const db = Date.parse(b.due || '');

  if (!Number.isNaN(da) || !Number.isNaN(db)) {
    if (Number.isNaN(da) || Number.isNaN(db)) {
      return Number.isNaN(da) ? 1 : -1;
    }
    if (da !== db) {
      return da - db;
    }
  }
  const va = versionOf(a.title);
  const vb = versionOf(b.title);

  if (va || vb) {
    if (!va || !vb) {
      return va ? -1 : 1;
    }
    for (let i = 0; i < 3; i++) {
      if (va[i] !== vb[i]) {
        return va[i] - vb[i];
      }
    }
  }

  return a.title.localeCompare(b.title);
}

/**
 * The milestone picker's list, `{ any, total, owners, none }`: each owner `{ owner, count, milestones }` and each
 * milestone `{ id, title, due, count, chosen }`, and `none` the cards that are work with no milestone `{ id, count,
 * chosen }`. Its rows are every milestone of the cards in the chosen repository, in any type of work, and the chosen
 * ones even with none; its counts are within the type of work and the repository, as the cards are, without what the
 * person left out of Next up (`hidden`). Owners with the most cards first; each owner's milestones due first, then by
 * version (milestoneOrder). `search` keeps the milestones whose `owner title` holds it. `any` is the cards whatever
 * their milestone, `total` the ones the choice keeps.
 */
export function nextUpMilestoneGroups(items = [], context = {}, {
  filter = 'all', repo = '', milestones = [], search = '', hidden = [],
} = {}) {
  const chosen = (milestones || []).map(nextUpMilestoneChoice).filter(Boolean);
  const rows = new Map();
  let none = 0;
  let total = 0;
  let any = 0;
  const row = (m) => {
    if (!rows.has(m.id)) {
      rows.set(m.id, {
        id: m.id, owner: m.owner, title: m.title, due: m.due, count: 0, chosen: chosen.includes(m.id),
      });
    }

    return rows.get(m.id);
  };

  for (const item of (items || []).filter((i) => nextUpKeeps(i, { repo }, context) && !nextUpHidden(nextUpRepoOf(i, context), hidden))) {
    const m = nextUpMilestoneOf(item, context);
    const counted = nextUpKeeps(item, { filter }, context);

    any += counted ? 1 : 0;
    total += counted && milestoneIn(item, chosen, context) ? 1 : 0;
    if (!m) {
      continue;
    }
    if (m.id === NEXT_UP_NO_MILESTONE) {
      none += counted ? 1 : 0;
    } else {
      row(m).count += counted ? 1 : 0;
    }
  }
  for (const id of chosen.filter((c) => c !== NEXT_UP_NO_MILESTONE && !rows.has(c))) {
    const at = id.indexOf('/');

    row({
      id, owner: id.slice(0, at), title: id.slice(at + 1), due: '',
    });
  }
  const find = lower(search).trim();
  const byOwner = new Map();

  for (const r of rows.values()) {
    if (find && !lower(`${ r.owner } ${ r.title }`).includes(find)) {
      continue;
    }
    if (!byOwner.has(r.owner)) {
      byOwner.set(r.owner, []);
    }
    byOwner.get(r.owner).push(r);
  }
  const owners = [...byOwner].map(([owner, list]) => ({ owner, count: list.reduce((n, r) => n + r.count, 0), milestones: list.sort(milestoneOrder) }))
    .sort((a, b) => (b.count - a.count) || a.owner.localeCompare(b.owner));

  return {
    any,
    total,
    owners,
    none: {
      id: NEXT_UP_NO_MILESTONE, count: none, chosen: chosen.includes(NEXT_UP_NO_MILESTONE),
    },
  };
}

/** What the milestone button says: "Any milestone", the one chosen (`harvester v1.10.0`, "No milestone"), or how many. */
export function nextUpMilestoneLabel(milestones = []) {
  const chosen = (milestones || []).map(nextUpMilestoneChoice).filter(Boolean);

  if (!chosen.length) {
    return 'Any milestone';
  }
  if (chosen.length > 1) {
    return `${ chosen.length } milestones`;
  }

  return chosen[0] === NEXT_UP_NO_MILESTONE ? 'No milestone' : chosen[0].replace('/', ' ');
}
