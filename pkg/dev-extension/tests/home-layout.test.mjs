// My Work's layout (home-layout.mjs): the YAML document in the dev-system/dev-my-work ConfigMap that an
// agent edits, read as far as it can be: the shipped default with no ConfigMap, each mistake said in a
// short sentence while the rest is drawn, a newer build's widget types kept out of the drawing, and the
// prompts the page suggests carrying enough to work without the agent guide.
import test from 'node:test';
import assert from 'node:assert/strict';
import jsyaml from 'js-yaml';
import {
  HOME_MAX_WIDGETS, MY_WORK_LAYOUT, WIDGET_TYPES, defaultLayout, layoutOf, checkConfig, clampConfig, titleOf,
  widgetForHash, landingTarget, layoutReadme, LAYOUT_PROMPTS, LAYOUT_HINT, layoutPrompt,
} from '../home-layout.mjs';

const ready = { setupReady: true, jiraConnected: false };
const ids = (layout) => layout.widgets.map((w) => w.id);
const types = (layout) => layout.widgets.map((w) => `${ w.type }${ w.config.source ? `:${ w.config.source }` : '' }`);
const yaml = (text) => layoutOf(jsyaml.load(text), ready);

test('the layout is YAML under layout.yaml in the dev-system/dev-my-work ConfigMap', () => {
  assert.deepEqual(MY_WORK_LAYOUT, { namespace: 'dev-system', name: 'dev-my-work', key: 'layout.yaml' });
});

test('with no ConfigMap: Next up leads, PRs assigned to me second, Dependabot collapsed, Jira only when connected', () => {
  const fresh = layoutOf(undefined, ready);

  assert.equal(fresh.fromDefault, true);
  assert.deepEqual(layoutOf({ widgets: [] }, ready).widgets, [], 'an empty list is an empty page, which the page says');
  assert.deepEqual(fresh.problems, []);
  assert.deepEqual(types(fresh), ['next-up', 'pr-list:review', 'pr-list:mine', 'issue-list:assigned-followed', 'workspaces', 'dependabot']);
  assert.deepEqual(fresh.widgets.map((w) => w.title), ['Workbench', 'PRs assigned to me', 'My pull requests', 'Assigned to me', 'Recent workspaces', 'Dependabot']);
  assert.ok(!WIDGET_TYPES['next-up'].experimental, 'no "experimental" label: the person put it first');
  // Since Order v2 (2026-11-27) the order is the person's one table, so the heading carries no provisional note.
  assert.equal(WIDGET_TYPES['next-up'].note, '');
  assert.equal(fresh.widgets.find((w) => w.type === 'dependabot').collapsed, true);
  // PRs assigned to me and My pull requests start as their header and count (2026-11-27).
  assert.deepEqual(fresh.widgets.filter((w) => w.type === 'pr-list').map((w) => w.collapsed), [true, true]);
  assert.equal(fresh.landing, 'my-work');
  assert.deepEqual(fresh.hidden.map((h) => h.why).sort(), ['jira', 'ready']);
  assert.equal(types(layoutOf(undefined, { ...ready, jiraConnected: true })).at(-1), 'jira');
  // The default, written out, is a document the reader takes without a word.
  assert.deepEqual(layoutOf(jsyaml.load(jsyaml.dump(defaultLayout())), ready).problems, []);
});

test('an agent\'s layout is drawn in its order, with its titles, sizes and settings', () => {
  const layout = yaml(`
v: 1
landing: last-workspace
widgets:
  - type: dependabot
  - id: reviews
    type: pr-list
    title: Reviews for me
    size: half
    config:
      columns: [repo, updated]
      rows: 10
      without: [rancher/rancher]
  - type: next-up
    collapsed: true
`);

  assert.deepEqual(layout.problems, []);
  assert.deepEqual(ids(layout), ['dependabot-1', 'reviews', 'next-up-3']);
  assert.equal(layout.landing, 'last-workspace');
  const reviews = layout.widgets[1];

  assert.equal(reviews.title, 'Reviews for me');
  assert.equal(reviews.size, 'half');
  assert.deepEqual(reviews.config.columns, ['repo', 'updated']);
  assert.equal(reviews.config.rows, 10);
  assert.deepEqual(reviews.config.without, ['rancher/rancher']);
  assert.equal(reviews.config.source, 'review', 'a setting left out takes its default');
  assert.equal(layout.widgets[2].collapsed, true);
});

test('each mistake is said in a sentence and falls back where it is; the rest is drawn', () => {
  const layout = yaml(`
v: 1
colour: blue
landing: somewhere
widgets:
  - type: pr-list
    size: huge
    colour: red
    config: { rows: 7, columns: [ci, bogus], source: mine, flavour: x }
  - just text
  - type: next-up
  - type: next-up
`);

  assert.deepEqual(layout.problems, [
    'unknown key "colour" at the top, ignored',
    'landing must be one of my-work, last-workspace; using my-work',
    'widgets[0]: unknown key "colour", ignored',
    'widgets[0].size must be one of full, half; using full',
    'widgets[0].config: unknown key "flavour", ignored',
    'widgets[0].config.columns: "bogus" not one of repo, author, ci, updated, issue, draft, approved, reviewed, commented, size, left out',
    'widgets[0].config.rows must be one of 3, 5, 10, 25; using 5',
    'widgets[1] needs a type (one of setup, pr-list, next-up, issue-list, workspaces, dependabot, jira, hook-widget); left out',
    'widgets[3]: there can be one next-up widget; this one is left out',
  ]);
  assert.deepEqual(types(layout), ['pr-list:mine', 'next-up']);
  assert.equal(layout.widgets[0].title, 'My pull requests', 'the title follows the source');
  assert.equal(layout.widgets[0].config.rows, 5);
  assert.deepEqual(layout.widgets[0].config.columns, ['ci']);
  assert.equal(layout.landing, 'my-work');
});

test('a layout written for the Focus deck still draws, its two Next up keys left out without a word', () => {
  const layout = yaml(`
v: 1
widgets:
  - type: next-up
    config: { useFocusScope: false, respectFocus: true, repos: [o/r] }
`);

  assert.deepEqual(layout.problems, []);
  assert.deepEqual(layout.widgets[0].config.repos, ['o/r']);
  assert.ok(!('useFocusScope' in layout.widgets[0].config) && !('respectFocus' in layout.widgets[0].config));
});

test('a document that is not a layout draws the default, and says so', () => {
  assert.deepEqual(layoutOf('just words', ready).problems, ['the layout is not a YAML mapping; showing the default layout']);
  assert.equal(layoutOf('just words', ready).widgets[0].title, 'Workbench');
  assert.deepEqual(layoutOf({ widgets: 'all of them' }, ready).problems, ['`widgets` must be a list; showing the default widgets']);
  assert.deepEqual(types(layoutOf({ landing: 'last-workspace' }, ready)), types(layoutOf(undefined, ready)), 'a layout that only says where Dev opens keeps the default widgets');
});

test('a widget type a newer build writes is kept out of the drawing and said, never dropping the rest', () => {
  const layout = yaml(`
widgets:
  - type: galaxy
    config: { stars: 3 }
  - type: workspaces
`);

  assert.deepEqual(ids(layout), ['workspaces-2']);
  assert.deepEqual(layout.unknown, [{ id: 'galaxy-1', type: 'galaxy' }]);
  assert.deepEqual(layout.problems, ['galaxy: not a widget type this version knows (a newer one may); left out']);
});

test('Get set up comes first while a required step is open, wherever the layout put it or if it left it out', () => {
  const open = layoutOf({ widgets: [{ type: 'workspaces' }, { type: 'setup' }] }, { setupReady: false });

  assert.equal(open.widgets[0].type, 'setup');
  assert.equal(open.widgets[0].pinned, true);
  assert.equal(layoutOf({ widgets: [{ type: 'workspaces' }] }, { setupReady: false }).widgets[0].type, 'setup');
  // The default hides it once done; done during this visit, it stays to say so.
  assert.notEqual(layoutOf(undefined, ready).widgets[0].type, 'setup');
  assert.equal(layoutOf(undefined, { ...ready, setupJustDone: true }).widgets[0].type, 'setup');
  // A layout that lists it without hideWhenReady keeps it, showing the connections.
  assert.equal(layoutOf({ widgets: [{ type: 'setup' }] }, ready).widgets[0].type, 'setup');
});

test('ids: the layout\'s own when it gives one, the type and place otherwise, never twice', () => {
  const layout = layoutOf({ widgets: [{ id: 'mine', type: 'workspaces' }, { id: 'mine', type: 'pr-list' }, { id: 'bad id!', type: 'jira' }] }, { ...ready, jiraConnected: true });

  assert.deepEqual(ids(layout), ['mine', 'mine-2', 'jira-3']);
  assert.deepEqual(layout.problems, ['widgets[2].id must be letters, digits and dashes; using "jira-3"']);
});

test('the cap holds', () => {
  const widgets = Array.from({ length: HOME_MAX_WIDGETS + 2 }, () => ({ type: 'pr-list' }));

  assert.equal(layoutOf({ widgets }, ready).widgets.length, HOME_MAX_WIDGETS);
});

test('a list of my pull requests that leaves actions and columns out gets the mine defaults: Fix CI and Merge stay', () => {
  const layout = yaml(`
widgets:
  - type: pr-list
    title: My PRs in rancher/rancher
    config:
      source: mine
      repos: [rancher/rancher]
`);
  const mine = layout.widgets[0].config;

  assert.deepEqual(layout.problems, []);
  assert.ok(mine.actions.includes('fix-ci') && mine.actions.includes('merge') && mine.actions.includes('mark-ready'), mine.actions.join());
  assert.deepEqual(mine.columns, ['repo', 'ci', 'updated', 'issue', 'draft'], 'no author column: they are all yours');
  assert.equal(mine.hideApproved, false, 'the approved ones are the ones to merge');
  const review = layoutOf({ widgets: [{ type: 'pr-list' }] }, ready).widgets[0].config;

  assert.ok(review.actions.includes('review') && !review.actions.includes('merge'));
  assert.ok(review.columns.includes('author'));
  // An action of the other source is said and left out, rather than offered on rows it cannot run on.
  assert.deepEqual(checkConfig('pr-list', { source: 'review', actions: ['merge'] }, 'c').problems, ['c.actions: "merge" not one of open-github, review, open-workspace, start-workspace, rerun, copy-link, left out']);
});

test('config is checked against the type\'s fields; the first action is always kept, so a row keeps a working button', () => {
  const { config, problems } = checkConfig('pr-list', { actions: ['review'], repos: ['rancher/dashboard', 'not a repo'], hideDrafts: 'yes' }, 'c');

  assert.deepEqual(config.actions, ['open-github', 'review']);
  assert.deepEqual(config.repos, ['rancher/dashboard']);
  assert.equal(config.hideDrafts, false);
  assert.deepEqual(problems, ['c.hideDrafts must be true or false; using false', 'c.repos: only owner/name entries are kept']);
  assert.equal(clampConfig('pr-list', { source: 'mine' }).actions[0], 'open-github');
  assert.equal(titleOf('pr-list', { config: { source: 'mine' } }), 'My pull requests');
  assert.equal(titleOf('pr-list', { title: '  Mine, renamed ' }), 'Mine, renamed');
});

test('every registered type has what the schema and its widget need, and its defaults pass its own fields', () => {
  for (const [type, def] of Object.entries(WIDGET_TYPES)) {
    assert.ok(def.label && def.blurb && def.icon.startsWith('icon-'), type);
    assert.ok(def.sizes.includes(def.defaults.size), type);
    assert.deepEqual(checkConfig(type, def.defaults.config).problems, [], `${ type }'s defaults are what its fields allow`);
    for (const field of def.fields) {
      assert.ok(field.key in def.defaults.config, `${ type }.${ field.key } has a default`);
    }
  }
  for (const entry of defaultLayout().widgets) {
    assert.ok(WIDGET_TYPES[entry.type], `${ entry.id } is a registered type`);
  }
});

test('the card\'s prompts are short, the place is said once, and a conversation started from one carries everything', () => {
  assert.equal(LAYOUT_PROMPTS.length, 3);
  assert.equal(LAYOUT_PROMPTS[0], 'On My Work, move Dependabot above Workbench');
  assert.ok(LAYOUT_PROMPTS.every((prompt) => !prompt.includes('ConfigMap')), 'the place is said once, under them');
  // Multi-user phase 2 (P2.13 part 2): the person's own, through dev-api's API, never a ConfigMap.
  assert.equal(LAYOUT_HINT, 'My Work\'s layout is YAML, each person\'s own: read it with GET $API/prefs/<owner>/layout, write it whole with PUT, and go back to the default with DELETE (<owner> is `curl -s $API/me/owner`).');
  const readme = layoutReadme();

  for (const [type, def] of Object.entries(WIDGET_TYPES)) {
    assert.match(readme, new RegExp(`^  ${ type }\\b`, 'm'), `${ type } is in the reference`);
    for (const field of def.fields) {
      assert.match(readme, new RegExp(`^    ${ field.key }: .*Default `, 'm'), `${ type }.${ field.key } and its default`);
    }
  }
  assert.match(readme, /columns: .*Default \[repo, author, ci, updated, issue\] when source is review; \[repo, ci, updated, issue, draft\] when source is mine/);
  assert.match(readme, /curl -s -X PUT "\$API\/prefs\/\$\(curl -s \$API\/me\/owner\)\/layout" --data-binary @\/tmp\/layout\.yaml/);
  assert.match(readme, /Writing it needs the right to create and update ConfigMaps in dev-system\. Before writing, run `kubectl auth can-i update configmap\/dev-my-work -n dev-system`/);
  assert.match(readme, /kubectl -n dev-system create configmap dev-my-work --from-file=layout\.yaml=\/tmp\/layout\.yaml --from-file=README=\/tmp\/README/);
  assert.match(readme, /Keep this text as the ConfigMap's README key/);
  const full = layoutPrompt(LAYOUT_PROMPTS[1], 'v: 1\nwidgets: []\n');

  assert.ok(full.startsWith(`${ LAYOUT_PROMPTS[1] } (${ LAYOUT_HINT })\n\n${ readme }`));
  assert.match(full, /The layout drawn now:\n```yaml\nv: 1\nwidgets: \[\]\n```$/);
});

test('old tab hashes open the widget that replaced them', () => {
  const layout = layoutOf(undefined, { ...ready, jiraConnected: true });
  const of = (hash) => layout.widgets.find((w) => w.id === widgetForHash(layout, hash))?.type;

  assert.equal(widgetForHash(layout, '#reviewing'), 'review');
  assert.equal(widgetForHash(layout, '#next'), 'next');
  assert.equal(widgetForHash(layout, '#daily'), 'review');
  assert.equal(widgetForHash(layout, '#mine'), 'mine');
  assert.equal(of('#issues'), 'issue-list');
  assert.equal(of('#tracker'), 'issue-list');
  assert.equal(of('#jira'), 'jira');
  assert.equal(of('#dependabot'), 'dependabot');
  assert.equal(of('#interrupt-duty'), 'dependabot');
  assert.equal(of('#priority'), 'next-up');
  assert.equal(widgetForHash(layout, '#workspaces'), 'workspaces');
  assert.equal(widgetForHash(layout, '#nothing'), '');
  assert.equal(widgetForHash(layout, '#mine?dev-channel=live'), 'mine', 'a query pasted after the hash is not part of it');
});

test('the landing route: setup for an admin whose cluster setup is open, else the layout\'s `landing`', () => {
  assert.deepEqual(landingTarget({ adminSetupNeeded: true, setupRoute: true }), { to: 'setup', workspace: '' });
  assert.deepEqual(landingTarget({ adminSetupNeeded: true, setupRoute: false }), { to: 'my-work', workspace: '' }, 'no setup page in this build');
  assert.deepEqual(landingTarget({}), { to: 'my-work', workspace: '' });
  assert.deepEqual(landingTarget({ landing: 'last-workspace', last: 'b', workspaces: [{ name: 'a' }, { name: 'b' }] }), { to: 'workspace', workspace: 'b' });
  assert.deepEqual(landingTarget({ landing: 'last-workspace', last: 'gone', workspaces: [{ name: 'a' }] }), { to: 'workspace', workspace: 'a' });
  assert.deepEqual(landingTarget({ landing: 'last-workspace', workspaces: [] }), { to: 'my-work', workspace: '' });
});
