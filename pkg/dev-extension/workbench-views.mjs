/**
 * The Workbench's views (the person, 2026-12-01: "filtering by project ... a search or something similar that we can
 * save, similar to what we have on GitHub"): a filter written in GitHub's project syntax, matched against what each card
 * shows, one lens over every tab and count (NextUpWidget's filterContext `viewKeeps`, next-up-filter.mjs nextUpKeeps).
 * A view is saved with a name, and may come from a GitHub project view (its link: dev-api GET /github/project-view),
 * whose project then says which board `status:` reads.
 *
 * The syntax is the part of GitHub's that the team's project views use:
 *   label: status: repo: milestone: assignee: title: is: has: no:, and plain words (in the title)
 *   -key:value    not
 *   key:a,b,"c d" any of them
 *   area/*        a wildcard, in any value
 * Space between terms is "and". `( ... ) or ( ... )` groups are not read: a filter with them is said back, not applied.
 * A project field the cards do not carry (priority:, a sprint, an iteration) is said back and left out; GitHub's
 * display words (sort:, group:, slice:, layout:) are left out quietly. Pure, for tests/workbench-views.test.mjs.
 */

const lower = (v) => String(v ?? '').trim().toLowerCase();

/** Where the person's views are kept (prefs-patch.mjs): the filter in use, the saved view it is, and the saved views by id. */
export const VIEW_SEARCH_PREF = 'focus.nextUpSearch';
export const VIEW_ID_PREF = 'focus.nextUpView';
export const VIEWS_PREF = 'focus.nextUpViews';

/** The qualifiers read, each against one of a card's facts (viewFacts). */
export const VIEW_KEYS = ['label', 'status', 'repo', 'milestone', 'assignee', 'title', 'is', 'has', 'no'];

/** GitHub's words about how a view is drawn, not what it holds. */
const DISPLAY_KEYS = ['sort', 'group', 'slice', 'layout', 'field', 'column'];

/** One term at a time: an optional `-`, an optional `key:`, then a value list (quoted parts may hold spaces and commas). */
const TERM = /\s*(-)?(?:([a-z][\w-]*):)?((?:"[^"]*"|[^\s",()]+)(?:,(?:"[^"]*"|[^\s",()]+))*)/iy;

/** A value list's parts, unquoted: `a,"b c"` is ['a', 'b c']. */
function valuesOf(text) {
  return (String(text).match(/"[^"]*"|[^,]+/g) || []).map((v) => v.replace(/^"|"$/g, '').trim()).filter(Boolean);
}

/**
 * A filter read: `{ terms, problems, ignored }`. Each term `{ not, key, values }` (`key` '' for plain words).
 * `problems` are sentences for the person (what is not applied, and why); `ignored` the keys left out.
 */
export function parseView(text = '') {
  const source = String(text || '');
  const terms = [];
  const ignored = [];
  const problems = [];

  if (/[()]/.test(source) || /(^|\s)or(\s|$)/i.test(source)) {
    return { terms: [], ignored: [], problems: ['Groups with "or" are not read yet, so this filter is not applied.'] };
  }
  TERM.lastIndex = 0;
  let at = 0;

  while (at < source.length) {
    TERM.lastIndex = at;
    const m = TERM.exec(source);

    if (!m || !m[0].trim()) {
      break;
    }
    at = TERM.lastIndex;
    const key = lower(m[2]);
    const values = valuesOf(m[3]);

    if (!values.length) {
      continue;
    }
    if (!key || VIEW_KEYS.includes(key)) {
      terms.push({ not: !!m[1], key, values });
    } else if (!DISPLAY_KEYS.includes(key) && !ignored.includes(key)) {
      ignored.push(key);
    }
  }
  if (ignored.length) {
    problems.push(`${ ignored.map((k) => `${ k }:`).join(', ') } ${ ignored.length === 1 ? 'is a field' : 'are fields' } the Workbench does not read yet: left out.`);
  }

  return { terms, ignored, problems };
}

// ── The pickers write into the filter (the person, 2026-12-02: "the 3 added filters all together there doesn't work
// quite well") ──────────────────────────────────────────────────────────────────────────────────────────────────────
//
// The filter is the one place a choice lives: the Repository and Milestone pickers read their checkmarks from its
// `repo:` and `milestone:` terms and write them back, as GitHub's own filter bar does with what is picked from its
// suggestions. So what the field says is everything applied, a saved view keeps all of it, and one × lets go of it.

/** A filter's terms where they are typed: `{ not, key, values, raw }`, and `tail` the text past what is read. */
function termsOf(text = '') {
  const source = String(text || '');
  const terms = [];
  let at = 0;

  while (at < source.length) {
    TERM.lastIndex = at;
    const m = TERM.exec(source);

    if (!m || !m[0].trim()) {
      break;
    }
    at = TERM.lastIndex;
    terms.push({
      not: !!m[1], key: lower(m[2]), values: valuesOf(m[3]), raw: m[0].trim(),
    });
  }

  return { terms, tail: source.slice(at).trim() };
}

/** A value as it is written in a filter: quoted when it holds a space, a comma or a quote's room. */
export function viewValue(value) {
  const v = String(value ?? '').trim();

  return /[\s,()]/.test(v) ? `"${ v.replace(/"/g, '') }"` : v;
}

/**
 * What a filter asks of one qualifier, its `-` terms aside: `repo:a,b repo:c` is ['a', 'b', 'c'], as typed. What a
 * picker shows checked.
 */
export function viewChoice(text, key) {
  const k = lower(key);

  return [...new Set(termsOf(text).terms.filter((t) => !t.not && t.key === k).flatMap((t) => t.values))];
}

/**
 * The filter with one qualifier's own terms said again: every `key:` term that is not a `-` one taken out, and
 * `key:values` added at the end when there are any. The rest stays as it was typed, and so do a `-key:` term and
 * anything past what is read (a group with "or").
 */
export function withViewChoice(text, key, values = [], { first = false } = {}) {
  const k = lower(key);
  const { terms, tail } = termsOf(text);
  const kept = terms.filter((t) => t.not || t.key !== k).map((t) => t.raw);
  const list = [...new Set((values || []).map((v) => String(v ?? '').trim()).filter(Boolean))];
  const term = list.length ? [`${ k }:${ list.map(viewValue).join(',') }`] : [];

  // `first`: a picker's term leads, so a long filter's end, past the field's edge, never hides what was just picked.
  return [...(first ? term : []), ...kept, ...(first ? [] : term), ...(tail ? [tail] : [])].join(' ');
}

/**
 * What a filter changed from another (a saved view's): `{ added, removed }`, each the terms as typed, in their order.
 * Terms are compared as written, spaces aside, so `repo:a` picked onto a view is one term added.
 */
export function viewDiff(from = '', to = '') {
  const norm = (t) => t.raw.replace(/\s+/g, ' ');
  const a = termsOf(from).terms.map(norm);
  const b = termsOf(to).terms.map(norm);
  const left = [...b];
  const removed = [];

  for (const t of a) {
    const at = left.indexOf(t);

    if (at >= 0) {
      left.splice(at, 1);
    } else {
      removed.push(t);
    }
  }

  return { added: left, removed };
}

/**
 * The filter with one value of a qualifier taken in (`on`) or out: `no:milestone` beside `no:label`. Only for the
 * qualifiers whose values all have to hold (`no:`, `has:`), where `no:a no:b` and `no:a,b` say the same.
 */
export function withViewValue(text, key, value, on, options = {}) {
  const v = lower(value);
  const rest = viewChoice(text, key).filter((x) => lower(x) !== v);

  return withViewChoice(text, key, on ? [...rest, v] : rest, options);
}

/** A value as a test: `*` is any text; without one, the whole value (or, for words and titles, any part of the text). */
function testOf(value, { part = false } = {}) {
  const v = lower(value);

  if (!v.includes('*')) {
    return part ? (text) => lower(text).includes(v) : (text) => lower(text) === v;
  }
  const re = new RegExp(`^${ v.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') }$`, 'i');

  return (text) => re.test(String(text ?? ''));
}

/** Whether a board is the view's project's: by its link, else by its title. */
function onProject(board, project) {
  if (!project) {
    return true;
  }
  const url = (u) => lower(u).replace(/\/+$/, '').replace(/\/views\/\d+$/, '');

  return (project.url && board.url && url(board.url) === url(project.url)) || (!!project.title && lower(board.project) === lower(project.title));
}

/**
 * A card's facts as a view reads them, from what the card shows: `{ title, repo, labels, boards, milestone, assignees,
 * kind, draft }` - its issue's labels and board columns for a pull request's card too, so a PR waiting on the person's
 * review is in the view its issue is. Its repository is its own alone, the one its label shows, as GitHub's `repo:`
 * matches (the person, 2026-12-04): a linked issue's repository let other repositories' cards into `repo:`.
 */
export function viewFacts({
  title = '', repo = '', labels = [], boards = [], milestone = '', assignees = [], kind = '', draft = false,
} = {}) {
  return {
    title:     String(title || ''),
    repo:      lower(repo),
    labels:    [...new Set((labels || []).map((l) => lower(l?.name ?? l)).filter(Boolean))],
    boards:    (boards || []).filter((b) => b?.name).map((b) => ({ project: String(b.project || ''), url: String(b.url || ''), name: lower(b.name) })),
    milestone: lower(milestone),
    assignees: [...new Set((assignees || []).map(lower).filter(Boolean))],
    kind:      lower(kind),
    draft:     !!draft,
  };
}

/** Whether one term holds for a card's facts, before its `-`. */
function holds(term, facts, { project = null, me = '' } = {}) {
  const any = (list, value, opts) => list.some(testOf(value, opts));
  const { key, values } = term;

  switch (key) {
  case '':
    return values.every((v) => testOf(v, { part: true })(facts.title));
  case 'title':
    return values.some((v) => testOf(v, { part: !v.includes('*') })(facts.title));
  case 'label':
    return values.some((v) => any(facts.labels, v));
  case 'status': {
    const boards = facts.boards.filter((b) => onProject(b, project));

    return values.some((v) => any(boards.map((b) => b.name), v));
  }
  case 'repo':
    return !!facts.repo && values.some((v) => testOf(v)(facts.repo));
  case 'milestone':
    return values.some((v) => testOf(v)(facts.milestone));
  case 'assignee':
    return values.some((v) => any(facts.assignees, v === '@me' ? me : v));
  case 'is':
    return values.some((v) => ({
      open: true, closed: false, issue: facts.kind === 'issue', pr: facts.kind === 'pr', draft: facts.draft,
    }[lower(v)] ?? false));
  case 'has':
  case 'no': {
    const has = (v) => ({
      label: facts.labels.length > 0, milestone: !!facts.milestone, assignee: facts.assignees.length > 0, status: facts.boards.some((b) => onProject(b, project)),
    }[lower(v)] ?? false);
    const all = values.every(has);

    return key === 'has' ? all : values.every((v) => !has(v));
  }
  default:
    return true;
  }
}

/** Whether a card is in a view: every term holds (a `-` term: does not). No terms: every card is. */
export function viewKeeps(view, facts, options = {}) {
  return (view?.terms || []).every((term) => holds(term, facts, options) !== term.not);
}

/** A view's id from its name: what it is kept by in the person's preferences (`focus.nextUpViews.<id>`). */
export function viewId(name) {
  return lower(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'view';
}

/**
 * A GitHub project view's link read: `{ owner, kind: 'organization'|'user', number, view }`, or null. `view` is 0 for a
 * project's own link (its first view).
 */
export function projectViewLink(url = '') {
  const m = /github\.com\/(orgs|users)\/([\w.-]+)\/projects\/(\d+)(?:\/views\/(\d+))?/i.exec(String(url || ''));

  return m ? {
    owner: lower(m[2]), kind: lower(m[1]) === 'orgs' ? 'organization' : 'user', number: Number(m[3]), view: Number(m[4]) || 0,
  } : null;
}
