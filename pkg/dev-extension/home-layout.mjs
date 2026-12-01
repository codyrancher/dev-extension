/**
 * My Work's layout: which widgets are drawn, in what order, and how each is set up. Pure, so `node --test`
 * reaches every rule (tests/home-layout.test.mjs).
 *
 * The layout is not edited on the page. It is YAML in a ConfigMap (MY_WORK_LAYOUT), which an agent edits
 * when asked; the page reads it and redraws within seconds. With no ConfigMap the shipped layout is drawn.
 * A layout with mistakes in it is drawn as far as it can be: each problem is said in one quiet line and
 * the part it is in falls back to its default, so the page is never blank. A widget type this build does
 * not know (a newer build's) is kept out of the drawing and said, never an error that drops the rest.
 */

/** Where the layout lives, and the schema version this build reads (a higher one is read as far as it can be). */
export const MY_WORK_LAYOUT = { namespace: 'dev-system', name: 'dev-my-work', key: 'layout.yaml' };
export const HOME_SCHEMA = 1;

/** At most this many widgets are drawn; more is a mistake in the layout, not a page. */
export const HOME_MAX_WIDGETS = 24;

/** Where pressing Dev opens: My Work, or the workspace the person was last in. */
export const LANDINGS = ['my-work', 'last-workspace'];

const ROW_CHOICES = [
  { value: 3, label: '3' }, { value: 5, label: '5' }, { value: 10, label: '10' }, { value: 25, label: '25' },
];

/** The chips a pull request row can show under its title, in the order they are drawn. */
export const PR_COLUMNS = [
  { value: 'repo', label: 'Repository' },
  { value: 'author', label: 'Author' },
  { value: 'ci', label: 'Checks' },
  { value: 'updated', label: 'Updated' },
  { value: 'issue', label: 'Issue it fixes' },
  { value: 'draft', label: 'Draft' },
  { value: 'approved', label: 'Approved' },
  { value: 'reviewed', label: 'My last review' },
  { value: 'commented', label: 'Last comment' },
  { value: 'size', label: 'Size' },
];

export const ISSUE_COLUMNS = [
  { value: 'repo', label: 'Repository' },
  { value: 'status', label: 'Board status' },
  { value: 'milestone', label: 'Milestone' },
  { value: 'age', label: 'Age' },
  { value: 'assigned', label: 'Assigned' },
  { value: 'labels', label: 'Labels' },
];

/**
 * The actions a list may offer, by row kind. The first of each list is the one that is always there
 * (a row must keep one button that works), so Configure cannot hide it.
 */
export const LIST_ACTIONS = {
  review: [
    { value: 'open-github', label: 'Open on GitHub' },
    { value: 'review', label: 'Review' },
    { value: 'open-workspace', label: 'Open the workspace' },
    { value: 'start-workspace', label: 'Start a workspace without an agent' },
    { value: 'rerun', label: 'Re-run failed checks' },
    { value: 'copy-link', label: 'Copy link' },
  ],
  mine: [
    { value: 'open-github', label: 'Open on GitHub' },
    { value: 'fix-ci', label: 'Fix checks' },
    { value: 'merge', label: 'Merge' },
    { value: 'open-workspace', label: 'Open the workspace' },
    { value: 'start-workspace', label: 'Start a workspace without an agent' },
    { value: 'rerun', label: 'Re-run failed checks' },
    { value: 'mark-ready', label: 'Mark ready for review' },
    { value: 'copy-link', label: 'Copy link' },
  ],
  issue: [
    { value: 'open-github', label: 'Open on GitHub' },
    { value: 'fix', label: 'Start fix' },
    { value: 'open-workspace', label: 'Open the workspace' },
    { value: 'start-workspace', label: 'Start a workspace without an agent' },
    { value: 'unfollow', label: 'Unfollow' },
    { value: 'copy-link', label: 'Copy link' },
  ],
};

const ALL = (list) => list.map((one) => one.value);

/**
 * Every widget type this build can draw: what the gallery says about it, what Configure offers, and
 * what a new one starts as. The components are in home/widgets.ts, loaded only when one is drawn.
 *
 * A field's `kind` decides its control and how `clampConfig` checks it: `choice` (one of `options`),
 * `choices` (a subset of `options`), `toggle`, `rows` (one of 3, 5, 10, 25), `repos` (`owner/name`
 * strings), `columns` and `actions` (an ordered subset of `options`). `optionsFrom` names options
 * that come from the data (the repositories in the queue, the board statuses), and `forSource` limits
 * a field to one source of a list.
 */
export const WIDGET_TYPES = {
  setup: {
    label:  'Setup and connections',
    blurb:  'What is left to connect before Workbench can start work for you, and the state of each connection.',
    icon:   'icon-checkmark',
    single: true,
    needs:  [],
    sizes:  ['full'],
    defaults: { title: 'Get set up', size: 'full', config: { hideWhenReady: false } },
    fields: [
      { key: 'hideWhenReady', label: 'Hide it once every required step is done', kind: 'toggle' },
    ],
  },
  'pr-list': {
    label: 'Pull requests',
    blurb: 'Pull requests waiting on you, or the ones you wrote, each with one button for the next step.',
    icon:  'icon-git',
    needs: ['github'],
    sizes: ['full', 'half'],
    defaults: {
      title: '',
      size:  'full',
      config: {
        source:       'review',
        include:      ['requested', 'assigned', 'reviewed'],
        hideDrafts:   false,
        hideApproved: true,
        repos:        [],
        without:      [],
        sort:         'desk',
        columns:      ['repo', 'author', 'ci', 'updated', 'issue'],
        rows:         5,
        actions:      ALL(LIST_ACTIONS.review),
      },
    },
    /**
     * What differs with `source`: a list of your own pull requests has no author column worth showing,
     * keeps the approved ones (they are the ones to merge), and offers Fix CI and Merge. A key the
     * layout leaves out takes its source's default, not the review list's.
     */
    sourceDefaults: {
      review: { hideApproved: true, columns: ['repo', 'author', 'ci', 'updated', 'issue'], actions: ALL(LIST_ACTIONS.review) },
      mine:   { hideApproved: false, columns: ['repo', 'ci', 'updated', 'issue', 'draft'], actions: ALL(LIST_ACTIONS.mine) },
    },
    fields: [
      {
        key: 'source', label: 'Show', kind: 'choice', options: [
          { value: 'review', label: 'Pull requests waiting on me' },
          { value: 'mine', label: 'Pull requests I wrote' },
        ],
      },
      {
        key: 'include', label: 'Waiting on me means', kind: 'choices', forSource: 'review', options: [
          { value: 'requested', label: 'My review is requested' },
          { value: 'assigned', label: 'Assigned to me' },
          { value: 'reviewed', label: 'I reviewed it and it is still open' },
        ],
      },
      { key: 'hideDrafts', label: 'Hide drafts', kind: 'toggle' },
      { key: 'hideApproved', label: 'Hide approved ones', kind: 'toggle' },
      { key: 'repos', label: 'Only these repositories', help: 'Empty shows every repository.', kind: 'repos', optionsFrom: 'repos' },
      { key: 'without', label: 'Leave out these repositories', kind: 'repos', optionsFrom: 'repos' },
      {
        key: 'sort', label: 'Order', kind: 'choice', options: [
          { value: 'desk', label: 'What needs me first' },
          { value: 'updated', label: 'Recently updated first' },
          { value: 'oldest', label: 'Oldest first' },
        ],
      },
      { key: 'columns', label: 'Details shown under each title', kind: 'columns', options: PR_COLUMNS },
      { key: 'rows', label: 'Rows shown', kind: 'rows', options: ROW_CHOICES },
      { key: 'actions', label: 'Actions offered', kind: 'actions', optionsBySource: { review: LIST_ACTIONS.review, mine: LIST_ACTIONS.mine } },
    ],
  },
  'next-up': {
    // The Workbench since 2026-12-01: everything the person is working on, ongoing work too, in the sidebar's order.
    label:        'Workbench',
    blurb:        'Everything you are working on and reviewing, with or without a workspace, what waits on you first.',
    icon:         'icon-history',
    single:       true,
    // No note: its order is one table the person chose (next-up.mjs NEXT_UP_ORDER), and the designer
    // took the heading's info icon away (2026-11-27).
    note:         '',
    needs:        [],
    sizes:        ['full', 'half'],
    defaults:     {
      title:  'Workbench',
      size:   'full',
      config: {
        rows: 5, repos: [], without: [], showWhy: true, hideRules: [],
      },
    },
    // Keys the Focus deck's options used to have: a layout written before it went still names them.
    retired: ['useFocusScope', 'respectFocus'],
    fields: [
      { key: 'rows', label: 'Rows shown', kind: 'rows', options: ROW_CHOICES },
      { key: 'repos', label: 'Only these repositories', kind: 'repos', optionsFrom: 'repos' },
      { key: 'without', label: 'Leave out these repositories', kind: 'repos', optionsFrom: 'repos' },
      { key: 'showWhy', label: 'Say why each one is here', kind: 'toggle' },
      { key: 'hideRules', label: 'Leave out these kinds of work', kind: 'choices', optionsFrom: 'rules' },
    ],
  },
  'issue-list': {
    label: 'Issues',
    blurb: 'Issues assigned to you and the ones you follow, with their stages, and Start fix.',
    icon:  'icon-file',
    needs: ['github'],
    sizes: ['full', 'half'],
    defaults: {
      title:  'Assigned to me',
      size:   'full',
      config: {
        source: 'assigned-followed', status: '', milestone: '', showStages: true, columns: ['repo', 'status', 'milestone', 'age'], rows: 5, actions: ALL(LIST_ACTIONS.issue),
      },
    },
    fields: [
      {
        key: 'source', label: 'Show', kind: 'choice', options: [
          { value: 'assigned-followed', label: 'Assigned to me, and the ones I follow' },
          { value: 'assigned', label: 'Assigned to me' },
          { value: 'followed', label: 'The ones I follow' },
          { value: 'unassigned', label: 'Unassigned issues nobody has taken' },
        ],
      },
      { key: 'status', label: 'Board status', kind: 'choice', optionsFrom: 'statuses', anyLabel: 'Any status' },
      { key: 'milestone', label: 'Milestone', kind: 'choice', optionsFrom: 'milestones', anyLabel: 'Any milestone' },
      { key: 'showStages', label: 'Show stages when a row is opened', kind: 'toggle' },
      { key: 'columns', label: 'Details shown under each title', kind: 'columns', options: ISSUE_COLUMNS },
      { key: 'rows', label: 'Rows shown', kind: 'rows', options: ROW_CHOICES },
      { key: 'actions', label: 'Actions offered', kind: 'actions', options: LIST_ACTIONS.issue },
    ],
  },
  workspaces: {
    label:  'Recent workspaces',
    blurb:  'The workspaces you were last in, one press away.',
    icon:   'icon-folder',
    single: true,
    needs:  [],
    sizes:  ['full', 'half'],
    defaults: { title: 'Recent workspaces', size: 'full', config: { rows: 5, showStage: true, includeStopped: false } },
    fields: [
      { key: 'rows', label: 'Rows shown', kind: 'rows', options: ROW_CHOICES },
      { key: 'showStage', label: 'Show each one\'s stage', kind: 'toggle' },
      { key: 'includeStopped', label: 'Include stopped workspaces', kind: 'toggle' },
    ],
  },
  dependabot: {
    label: 'Dependabot',
    blurb: 'A repository\'s security advisories to fix and Dependabot pull requests to review.',
    icon:  'icon-warning',
    needs: ['github'],
    sizes: ['full', 'half'],
    defaults: { title: 'Dependabot', size: 'full', config: { repo: '', show: ['alerts', 'prs'], minSeverity: 'low', rows: 5 } },
    fields: [
      { key: 'repo', label: 'Repository', kind: 'choice', optionsFrom: 'appRepos', anyLabel: 'The default app\'s repository' },
      {
        key: 'show', label: 'Show', kind: 'choices', options: [
          { value: 'alerts', label: 'Advisories' }, { value: 'prs', label: 'Dependabot pull requests' },
        ],
      },
      {
        key: 'minSeverity', label: 'Lowest severity shown', kind: 'choice', options: [
          { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'critical', label: 'Critical' },
        ],
      },
      { key: 'rows', label: 'Rows shown', kind: 'rows', options: ROW_CHOICES },
    ],
  },
  jira: {
    label: 'SURE bugs',
    blurb: 'Your team\'s SURE bugs from the cluster\'s Jira server, by the team\'s saved filters, with the triage step each one is waiting on.',
    icon:  'icon-warning',
    needs: ['jira'],
    sizes: ['full', 'half'],
    defaults: { title: 'SURE bugs', size: 'full', config: { queues: ['new', 'review', 'waiting', 'todo'], hideUntilConnected: false, rows: 5 } },
    fields: [
      {
        key: 'queues', label: 'Queues', kind: 'choices', options: [
          { value: 'new', label: 'New Bugs' }, { value: 'review', label: 'To Review' }, { value: 'waiting', label: 'Waiting for Reporter' },
          { value: 'todo', label: 'To Do' }, { value: 'all', label: 'All Team Bugs' },
        ],
      },
      { key: 'hideUntilConnected', label: 'Hide it until Jira is connected', kind: 'toggle' },
      { key: 'rows', label: 'Rows shown per queue', kind: 'rows', options: ROW_CHOICES },
    ],
  },
};

/**
 * The shipped layout, as the ConfigMap would hold it: Next up leads (the person's choice), then the pull
 * requests waiting on you, Get set up first only while a required step is open, Dependabot collapsed, and
 * SURE bugs only once Jira is connected.
 */
export function defaultLayout() {
  return {
    v:          HOME_SCHEMA,
    landing:    'my-work',
    editOption: true,
    widgets:    [
      { id: 'setup', type: 'setup', config: { hideWhenReady: true } },
      { id: 'next', type: 'next-up' },
      // Collapsed to their header and count (the person, 2026-11-27): Next up already ranks what they list.
      { id: 'review', type: 'pr-list', collapsed: true, config: { source: 'review' } },
      { id: 'mine', type: 'pr-list', collapsed: true, config: { source: 'mine' } },
      { id: 'issues', type: 'issue-list' },
      { id: 'workspaces', type: 'workspaces' },
      { id: 'dependabot', type: 'dependabot', collapsed: true },
      { id: 'jira', type: 'jira', config: { hideUntilConnected: true } },
    ],
  };
}

const plain = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
const REPO = /^[\w.-]+\/[\w.-]+$/;
const ID = /^[a-z][\w-]{0,40}$/i;
const ENTRY_KEYS = ['id', 'type', 'title', 'size', 'collapsed', 'config'];
const TOP_KEYS = ['v', 'landing', 'editOption', 'widgets'];
const show = (value) => JSON.stringify(value);

/** The title a widget shows: the layout's own, or its type's for what it shows. */
export function titleOf(type, entry) {
  if (typeof entry?.title === 'string' && entry.title.trim()) {
    return entry.title.trim().slice(0, 80);
  }
  if (type === 'pr-list') {
    return entry?.config?.source === 'mine' ? 'My pull requests' : 'PRs assigned to me';
  }

  return WIDGET_TYPES[type]?.defaults.title || WIDGET_TYPES[type]?.label || type;
}

/** The options a list field takes, for the source it is showing. */
export function fieldOptions(field, config) {
  if (field.optionsBySource) {
    return field.optionsBySource[config?.source] || Object.values(field.optionsBySource)[0];
  }

  return field.options || null;
}

/**
 * `config` checked against a type's fields: `{ config, problems }`. Every field is present and of its
 * kind; a missing one takes the type's default, a wrong one does too and is named in `problems`, as is a
 * key no field has (which is left out). A key in the type's `retired` is left out without a word. `at`
 * prefixes each problem, `widgets[2].config`.
 */
export function checkConfig(type, given, at = 'config') {
  const def = WIDGET_TYPES[type];
  const problems = [];

  if (!def) {
    return { config: {}, problems };
  }
  if (given !== undefined && given !== null && !plain(given)) {
    problems.push(`${ at } must be a mapping; using the defaults`);
  }
  const source = plain(given)?.source ?? def.defaults.config.source;
  const base = { ...def.defaults.config, ...(def.sourceDefaults?.[source] || {}) };
  const raw = { ...base, ...(plain(given) || {}) };
  const config = {};

  for (const key of Object.keys(plain(given) || {})) {
    if (!def.fields.some((field) => field.key === key) && !(def.retired || []).includes(key)) {
      problems.push(`${ at }: unknown key ${ show(key) }, ignored`);
    }
  }
  for (const field of def.fields) {
    const fallback = base[field.key];
    const value = raw[field.key];
    const options = fieldOptions(field, raw);
    const allowed = options ? new Set(options.map((one) => one.value)) : null;
    const wrong = (what) => {
      problems.push(`${ at }.${ field.key } ${ what }; using ${ show(fallback) }`);
      config[field.key] = Array.isArray(fallback) ? [...fallback] : fallback;
    };

    if (value === fallback) {
      config[field.key] = Array.isArray(fallback) ? [...fallback] : fallback;
      continue;
    }
    switch (field.kind) {
    case 'toggle':
      typeof value === 'boolean' ? (config[field.key] = value) : wrong('must be true or false');
      break;
    case 'rows':
      allowed.has(value) ? (config[field.key] = value) : wrong(`must be one of ${ [...allowed].join(', ') }`);
      break;
    case 'choice':
      // A choice whose options come from the data (a repository, a board status) is any text.
      typeof value === 'string' && (!allowed || allowed.has(value)) ? (config[field.key] = value) : wrong(allowed ? `must be one of ${ [...allowed].join(', ') }` : 'must be text');
      break;
    case 'repos':
      if (!Array.isArray(value)) {
        wrong('must be a list of owner/name');
        break;
      }
      config[field.key] = [...new Set(value.filter((one) => typeof one === 'string' && REPO.test(one.trim())).map((one) => one.trim()))].slice(0, 50);
      if (config[field.key].length !== value.length) {
        problems.push(`${ at }.${ field.key }: only owner/name entries are kept`);
      }
      break;
    default: {
      // choices, columns, actions: a subset of the options, in the layout's order.
      if (!Array.isArray(value)) {
        wrong(`must be a list of ${ [...(allowed || [])].join(', ') }`);
        break;
      }
      const kept = [...new Set(value.filter((one) => typeof one === 'string' && (!allowed || allowed.has(one))))];

      if (kept.length !== value.length) {
        problems.push(`${ at }.${ field.key }: ${ value.filter((one) => !kept.includes(one)).map(show).join(', ') } not one of ${ [...(allowed || [])].join(', ') }, left out`);
      }
      // The first action of a list is the one a row always keeps: a row must have a button that works.
      if (field.kind === 'actions' && options?.length && !kept.includes(options[0].value)) {
        kept.unshift(options[0].value);
      }
      config[field.key] = kept;
    }
    }
  }

  return { config, problems };
}

/** `checkConfig`'s config alone, for callers that do not report. */
export function clampConfig(type, config) {
  return checkConfig(type, config).config;
}

/**
 * What to draw, from the ConfigMap's document and what is true now.
 *
 * `doc` is the parsed `layout.yaml`, or undefined with no ConfigMap (the default is drawn). `ctx` is
 * `{ setupReady, setupJustDone, jiraConnected }`: whether every required setup step is done, whether it
 * became so during this visit, and whether Jira answers with a token.
 *
 * Answers `{ widgets, unknown, hidden, landing, problems, fromDefault }`:
 * - `widgets`, drawn, in order, each `{ id, type, title, size, collapsed, config }`;
 * - `unknown`, entries of a type this build does not have, kept out of the drawing;
 * - `hidden`, entries a rule leaves out now (Jira before it connects, a second single-instance widget);
 * - `problems`, each mistake in the document in a short sentence, for the page's one quiet line.
 */
export function layoutOf(doc, ctx = {}) {
  const problems = [];
  let source = doc;

  if (source === undefined || source === null) {
    source = defaultLayout();
  } else if (!plain(source)) {
    problems.push('the layout is not a YAML mapping; showing the default layout');
    source = defaultLayout();
  } else {
    for (const key of Object.keys(source)) {
      if (!TOP_KEYS.includes(key)) {
        problems.push(`unknown key ${ show(key) } at the top, ignored`);
      }
    }
    if (source.widgets === undefined) {
      source = { ...source, widgets: defaultLayout().widgets };
    } else if (!Array.isArray(source.widgets)) {
      problems.push('`widgets` must be a list; showing the default widgets');
      source = { ...source, widgets: defaultLayout().widgets };
    }
  }

  const landing = source.landing === undefined ? 'my-work' : source.landing;

  if (!LANDINGS.includes(landing)) {
    problems.push(`landing must be one of ${ LANDINGS.join(', ') }; using my-work`);
  }
  const editOption = source.editOption === undefined ? true : source.editOption !== false;
  if (source.editOption !== undefined && typeof source.editOption !== 'boolean') {
    problems.push('editOption must be true or false; using true');
  }

  const widgets = [];
  const unknown = [];
  const hidden = [];
  const singles = new Set();
  const ids = new Set();

  source.widgets.forEach((entry, index) => {
    const at = `widgets[${ index }]`;

    if (!plain(entry) || typeof entry.type !== 'string') {
      problems.push(`${ at } needs a type (one of ${ Object.keys(WIDGET_TYPES).join(', ') }); left out`);

      return;
    }
    const def = WIDGET_TYPES[entry.type];
    let id = typeof entry.id === 'string' && ID.test(entry.id) ? entry.id : `${ entry.type }-${ index + 1 }`;

    if (entry.id !== undefined && id !== entry.id) {
      problems.push(`${ at }.id must be letters, digits and dashes; using ${ show(id) }`);
    }
    if (ids.has(id)) {
      id = `${ id }-${ index + 1 }`;
    }
    ids.add(id);
    if (!def) {
      unknown.push({ id, type: entry.type });

      return;
    }
    for (const key of Object.keys(entry)) {
      if (!ENTRY_KEYS.includes(key)) {
        problems.push(`${ at }: unknown key ${ show(key) }, ignored`);
      }
    }
    if (entry.size !== undefined && !def.sizes.includes(entry.size)) {
      problems.push(`${ at }.size must be one of ${ def.sizes.join(', ') }; using ${ def.defaults.size }`);
    }
    if (entry.collapsed !== undefined && typeof entry.collapsed !== 'boolean') {
      problems.push(`${ at }.collapsed must be true or false`);
    }
    if (entry.title !== undefined && typeof entry.title !== 'string') {
      problems.push(`${ at }.title must be text`);
    }
    const checked = checkConfig(entry.type, entry.config, `${ at }.config`);

    problems.push(...checked.problems);
    const config = checked.config;

    if (def.single && singles.has(entry.type)) {
      problems.push(`${ at }: there can be one ${ entry.type } widget; this one is left out`);
      hidden.push({ id, why: 'duplicate' });

      return;
    }
    singles.add(entry.type);
    if (entry.type === 'jira' && config.hideUntilConnected && !ctx.jiraConnected) {
      hidden.push({ id, why: 'jira' });

      return;
    }
    if (entry.type === 'setup' && ctx.setupReady && config.hideWhenReady && !ctx.setupJustDone) {
      hidden.push({ id, why: 'ready' });

      return;
    }
    if (widgets.length >= HOME_MAX_WIDGETS) {
      problems.push(`${ at }: at most ${ HOME_MAX_WIDGETS } widgets are drawn`);
      hidden.push({ id, why: 'cap' });

      return;
    }
    widgets.push({
      id,
      type:      entry.type,
      title:     titleOf(entry.type, { ...entry, title: typeof entry.title === 'string' ? entry.title : '' }),
      size:      def.sizes.includes(entry.size) ? entry.size : def.defaults.size,
      collapsed: entry.collapsed === true,
      config,
    });
  });

  if (unknown.length) {
    problems.push(`${ unknown.map((one) => one.type).join(', ') }: not a widget type this version knows (a newer one may); left out`);
  }

  // Setup that is not done comes first whatever the layout says: nothing else on the page can start until it is.
  if (!ctx.setupReady) {
    const at = widgets.findIndex((w) => w.type === 'setup');
    const setup = at >= 0 ? widgets.splice(at, 1)[0] : {
      id: 'setup', type: 'setup', title: titleOf('setup', {}), size: 'full', collapsed: false, config: clampConfig('setup', { hideWhenReady: true }),
    };

    widgets.unshift({ ...setup, collapsed: false, pinned: true });
  }

  return {
    widgets, unknown, hidden, problems, landing: LANDINGS.includes(landing) ? landing : 'my-work', editOption: typeof source.editOption === 'boolean' ? editOption : true, fromDefault: doc === undefined || doc === null,
  };
}

/** Where the layout is, in one line: what the card says once under its prompts. */
export const LAYOUT_HINT = `My Work's layout is YAML in the ConfigMap ${ MY_WORK_LAYOUT.namespace }/${ MY_WORK_LAYOUT.name }, key ${ MY_WORK_LAYOUT.key }.`;

const valuesOf = (field) => {
  const options = field.options || (field.optionsBySource ? [...new Set(Object.values(field.optionsBySource).flat().map((o) => o.value))].map((value) => ({ value })) : null);

  if (options) {
    return options.map((o) => o.value).join(', ');
  }

  return {
    toggle: 'true, false', repos: 'owner/name entries', choice: 'text', choices: 'Next up rule names, such as bot-green or pick-up',
  }[field.kind] || field.kind;
};
const yamlOf = (value) => (Array.isArray(value) ? `[${ value.join(', ') }]` : (value === '' ? "''" : String(value)));

/**
 * Everything an agent needs to change the layout, from the registry itself, so it is right for this build
 * and needs no checkout: where it is and who can read or write it, the shape, every type with every key,
 * its values and its default (per source where that differs), and the default layout. A conversation
 * started from the page's card carries it, and asks for it to be kept as the ConfigMap's README key, so
 * the next change can be made from the ConfigMap alone.
 */
export function layoutReadme() {
  const ns = MY_WORK_LAYOUT.namespace;
  const name = MY_WORK_LAYOUT.name;
  const types = Object.entries(WIDGET_TYPES).map(([type, def]) => {
    const lines = def.fields.map((field) => {
      const many = ['choices', 'columns', 'actions', 'repos'].includes(field.kind);
      const perSource = def.sourceDefaults && field.key in Object.values(def.sourceDefaults)[0]
        ? Object.entries(def.sourceDefaults).map(([source, d]) => `${ yamlOf(d[field.key]) } when source is ${ source }`).join('; ')
        : yamlOf(def.defaults.config[field.key]);
      const extra = field.kind === 'actions' ? '; the first (open-github) is always offered' : '';

        const free = {
        statuses: 'a board status name, or empty for any', milestones: 'a milestone name, or empty for any', appRepos: 'owner/name, or empty for the default app\'s repository',
      }[field.optionsFrom];

      return `    ${ field.key }: ${ free || `${ many ? 'a list of ' : 'one of ' }${ valuesOf(field) }` }. Default ${ perSource }${ extra }.`;
    });

    return [`  ${ type }${ def.single ? ' (at most one)' : '' }: ${ def.label }. ${ def.blurb } Sizes: ${ def.sizes.join(', ') }.`, ...lines].join('\n');
  });

  return [
    `${ LAYOUT_HINT } It is read on the local cluster by each person's own Rancher access: someone who cannot read ConfigMaps in ${ ns } (a 403) gets the default layout, and writing it needs the right to create and update ConfigMaps there. With no ConfigMap everyone gets the default. An open page reads it again every few seconds, so a change shows without a reload. A mistake is shown on the page in one quiet line, and only the part it is in falls back to its default.`,
    '',
    'Read, write whole, or go back to the default:',
    `  kubectl -n ${ ns } get configmap ${ name } -o jsonpath='{.data.layout\\.yaml}'`,
    `  kubectl -n ${ ns } create configmap ${ name } --from-file=layout.yaml=layout.yaml --from-file=README=README --dry-run=client -o yaml | kubectl apply -f -`,
    `  kubectl -n ${ ns } delete configmap ${ name }`,
    'Keep this text as the ConfigMap\'s README key when you write it.',
    '',
    'Shape: v: 1. landing: my-work or last-workspace (where pressing Workbench opens; default my-work). editOption: true or false (shows the Edit My Work option in the Refresh menu; default true). widgets: a list, top to bottom; a layout that names widgets draws only those. Each widget: id (optional; letters, digits and dashes; /my-work#<id> scrolls to it), type, title (optional; the type\'s own otherwise), size (full or half: two halves share a row on a wide screen), collapsed (true or false: starts collapsed), config. Any config key left out takes its default.',
    '',
    'Types, and each config key:',
    ...types,
  ].join('\n');
}

/** The prompts My Work's card suggests; the card says where the layout is once, under them. */
export const LAYOUT_PROMPTS = [
  'On My Work, move Dependabot above Workbench',
  'On My Work, hide the Checks column in PRs assigned to me',
  'On My Work, add a half-width list of my pull requests in rancher/rancher',
];

/**
 * What a conversation started from the card begins with: the prompt and where the layout is, then the
 * whole reference and the layout drawn now, so the agent can write it with no checkout and no ConfigMap yet.
 */
export function layoutPrompt(prompt, currentYaml = '') {
  return `${ prompt } (${ LAYOUT_HINT })\n\n${ layoutReadme() }${ currentYaml ? `\n\nThe layout drawn now:\n\`\`\`yaml\n${ currentYaml.trim() }\n\`\`\`` : '' }`;
}

// ── Addresses ───────────────────────────────────────────────────────────────────────────────────────

/**
 * What each of the old tabs' hashes became. `daily` was the first three tabs together, and
 * `interrupt-duty` was Dependabot's name before that.
 */
export const HASH_WIDGETS = {
  reviewing:        { type: 'pr-list', source: 'review' },
  daily:            { type: 'pr-list', source: 'review' },
  mine:             { type: 'pr-list', source: 'mine' },
  issues:           { type: 'issue-list' },
  tracker:          { type: 'issue-list' },
  jira:             { type: 'jira' },
  dependabot:       { type: 'dependabot' },
  'interrupt-duty': { type: 'dependabot' },
  priority:         { type: 'next-up' },
};

/** The drawn widget an old tab's hash (or a widget's id) names, or ''. */
export function widgetForHash(layout, hash) {
  // Up to a `?` or `&`: a query pasted after the hash is not part of the widget's name.
  const asked = String(hash || '').replace(/^#/, '').split(/[?&]/)[0];

  if (!asked) {
    return '';
  }
  if (layout.widgets.some((w) => w.id === asked)) {
    return asked;
  }
  const want = HASH_WIDGETS[asked];

  if (!want) {
    return '';
  }
  const match = (w) => w.type === want.type && (!want.source || w.config.source === want.source);

  return (layout.widgets.find(match) || layout.widgets.find((w) => w.type === want.type))?.id || '';
}

/**
 * Where pressing Dev goes: the setup page for an admin whose cluster setup is not done, else where the
 * layout says. `last-workspace` is the workspace the person was last in, or the first there is, or My
 * Work when there are none.
 */
export function landingTarget({
  adminSetupNeeded = false, setupRoute = false, landing = 'my-work', last = '', workspaces = [],
} = {}) {
  if (adminSetupNeeded && setupRoute) {
    return { to: 'setup', workspace: '' };
  }
  if (landing === 'last-workspace') {
    const names = (workspaces || []).map((w) => (typeof w === 'string' ? w : w?.name)).filter(Boolean);
    const going = names.includes(last) ? last : names[0];

    if (going) {
      return { to: 'workspace', workspace: going };
    }
  }

  return { to: 'my-work', workspace: '' };
}
