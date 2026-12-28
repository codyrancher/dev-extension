// My Work's page: the widgets' registry, the layout read from its ConfigMap and followed live, nothing
// edited on the page, Customize as a card of prompts for an agent (the nav headings' kind), old tab
// links that land and stay in view, the setup gate in front of every action that starts work, and no
// widget that is ever blank.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { WIDGET_TYPES, defaultLayout } from '../home-layout.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const exists = (file) => fs.existsSync(new URL(`../${ file }`, import.meta.url));
const registry = read('home/widgets.ts');
const page = read('pages/MyWork.vue');
const frame = read('components/home/HomeFrame.vue');
const store = read('home/home-data.ts');
const source = read('home/layout-source.ts');

/** The types home/widgets.ts registers, and the component and sources of each. */
function registered() {
  const table = registry.slice(registry.indexOf('export const WIDGETS'));

  return Object.fromEntries([...table.matchAll(/^ {2}'?([\w-]+)'?: \{\n\s+component: lazy\(\(\) => import\(\/\* webpackChunkName: "[\w-]+" \*\/ '\.\.\/([^']+)'\)\),\n\s+sources:\s+\[([^\]]*)\]/gm)]
    .map(([, type, file, sources]) => [type, { file, sources: [...sources.matchAll(/'([\w-]+)'/g)].map((m) => m[1]) }]));
}

test('the registry\'s page half and its tested half name the same types, and each component exists, loaded lazily', () => {
  const found = registered();

  assert.deepEqual(Object.keys(found).sort(), Object.keys(WIDGET_TYPES).sort());
  for (const [type, { file, sources }] of Object.entries(found)) {
    assert.ok(exists(file), `${ type }: ${ file }`);
    for (const one of sources) {
      assert.match(store, new RegExp(`^\\s+${ one }:\\s+\\w+Source,$`, 'm'), `${ type } reads ${ one }, a source home-data.ts has`);
    }
  }
  assert.ok(!/import \w+Widget from/.test(page + frame + registry), 'no widget is in the page\'s own chunk');
  for (const entry of defaultLayout().widgets) {
    assert.ok(found[entry.type], `${ entry.id }'s type is registered`);
  }
});

test('the layout is read from its ConfigMap through Steve, followed every few seconds while seen, and never blank', () => {
  assert.match(source, /const PATH = `\$\{ clusterBase\('local'\) \}\/v1\/configmaps\/\$\{ MY_WORK_LAYOUT\.namespace \}\/\$\{ MY_WORK_LAYOUT\.name \}`;/);
  assert.match(source, /export const LAYOUT_READ_MS = 4000;/);
  // Since multi-user P2.13 only for a dev-api with no layout topic (a 404 or 405); the topic is pushed.
  assert.match(source, /stop = everyWhileShown\(\(\) => \{\n\s+readLayout\(\);\n\s+\}, LAYOUT_READ_MS\);/);
  assert.match(source, /stop = watch\(topic, take, \{ every: LAYOUT_TOPIC_MS \}\);/);
  assert.match(source, /if \(status === 404 \|\| status === 403\) \{\n\s+return \{ status \};/, 'no ConfigMap, or none this person may read, is the default');
  assert.match(source, /return \{ doc: jsyaml\.load\(text, \{ schema: jsyaml\.CORE_SCHEMA \}\), error: '' \};/, 'no tag turns into code');
  assert.match(source, /is not valid YAML\$\{ where \}/);
  assert.match(page, /this\.stopLayout = watchLayout\(\);/);
  assert.match(page, /this\.stopLayout\?\.\(\);/);
  assert.match(page, /return layoutOf\(layoutSource\.doc, \{/);
  // One quiet line for every problem: the first, and how many more, in whose layout (multi-user phase 2, design review
  // B6; the words are home-layout.mjs layoutLines', run in multiuser-p2-lines.test.mjs).
  assert.match(page, /return layoutLines\(said\);/);
  assert.match(page, /problemLine\(\) \{\n\s+return this\.layoutLines\.problem;/);
  assert.match(page, /size="sm"\n\s+tone="muted"\n\s+:title="problems\.join\('\\n'\)"\n\s+data-testid="my-work-layout-problem"/);
});

test('nothing on the page edits the layout: no edit mode, no prefs writes, no drag, reset or undo', () => {
  for (const gone of ['?edit', "query.edit", 'patchPrefs', 'writeHome', 'Reset to default', 'Undo', 'draggable', 'Add widget', 'When I open Dev', 'Dev now opens on My Work']) {
    assert.ok(!page.includes(gone) && !frame.includes(gone), `${ gone } is gone`);
  }
  for (const file of ['components/home/HomeEditBar.vue', 'components/home/WidgetGallery.vue', 'components/home/WidgetConfig.vue']) {
    assert.ok(!exists(file), `${ file } is gone`);
  }
  assert.doesNotMatch(store, /patchPrefs|localStorage|writeKept/, 'the store keeps no layout of its own');
  assert.doesNotMatch(read('pages/Home.vue'), /readPrefs|prefs\.home/, 'where Dev opens is the layout\'s, not prefs\'');
  assert.match(read('pages/Home.vue'), /const landing = layoutOf\(layoutSource\.doc, \{ setupReady: true \}\)\.landing;/);
});

test('Customize is one card at the end of the column, naming widgets on the page, opening the agent with it unsent (onboarding P4, R14)', () => {
  assert.ok(!exists('components/home/LayoutPrompts.vue'), 'the copy rows are gone');
  assert.doesNotMatch(page, /HoverCard|customizeOpen|@mouseenter="showCustomize"/, 'no hover card and no phone dialog');
  // Only for someone with an agent of their own (multi-user phase 2, design B3): null, not known yet, draws nothing.
  assert.match(page, /<Card\n\s+v-if="drawable && connected && widgets\.length && agentOwn === true"\n\s+data-testid="my-work-customize-card"/);
  assert.match(page, /:options="\[\{ id: 'face', label: customize\.face \}\]"\n\s+:menu="customizeCaret"/);
  assert.match(page, /await promptAgentWith\(prompt, 'my-work-layout', 'An agent changes My Work\\'s layout for you\.'\);/);
  assert.doesNotMatch(page, /label: 'Customize'/, 'not in the phone\'s page menu either');
});

test('the widgets wait for the first read of the layout, so the page never draws the default first and an anchor finds the layout\'s own ids', () => {
  assert.match(page, /<UiLoading\n\s+v-if="!drawable"[\s\S]{0,120}data-testid="my-work-layout-reading"/);
  assert.match(page, /drawable\(now\) \{\n\s+if \(now\) \{\n\s+this\.\$nextTick\(\(\) => this\.focusHash\(\)\);/);
  assert.match(page, /if \(this\.drawable\) \{\n\s+this\.focusHash\(\);/, 'on mount only when the layout is already known');
  assert.match(page, /v-else-if="!widgets\.length"[\s\S]{0,80}title="This layout has no widgets"/);
  // A connected person never sees "Connect GitHub" while their token is still being checked.
  assert.match(store, /if \(home\.setup && !home\.setup\.checked\) \{\n\s+return 'unknown';/);
  // And while GitHub, just connected, has not been read with it yet (the fresh-install test, W2).
  assert.match(store, /function queueLoading\(\): boolean \{\n\s+return \(!home\.queue\.work && \(!home\.queue\.heard \|\| \(!!home\.setup && !home\.setup\.checked\)\)\) \|\| queueSyncingNow\(\);/);
  for (const name of ['PrListWidget', 'IssueListWidget']) {
    assert.match(read(`components/home/widgets/${ name }.vue`), /loading\(\) \{\n\s+return queueLoading\(\);/, name);
  }
});

test('My Work draws no tabs, and an old tab\'s address scrolls to its widget, opens it and keeps it in view as the page fills', () => {
  assert.doesNotMatch(page, /UiTabs|UiTab\b|role="tab"/);
  assert.match(page, /'\$route\.hash'\(\) \{\n\s+this\.focusHash\(\);/);
  assert.match(page, /const id = widgetForHash\(this\.layout, this\.\$route\?\.hash\);/);
  assert.match(page, /this\.opened = \{ \.\.\.this\.opened, \[id\]: true \};/);
  assert.match(page, /const watcher = new ResizeObserver\(\(\) => align\(\)\);/);
  assert.match(page, /watcher\.observe\(this\.\$refs\.tiles\?\.\$el \|\| this\.\$el\);/, 'the widgets\' run, which grows; the page frame does not');
  assert.match(page, /const events = \['wheel', 'touchstart', 'keydown', 'pointerdown'\];/, 'until the person takes over');
  assert.match(frame, /:id="widget\.id"\n\s+ref="root"\n\s+tabindex="-1"/);
});

test('the page reads the queue once on open, through the push, and reads it directly only if nothing is heard', () => {
  const queue = store.slice(store.indexOf('function queueSource('), store.indexOf('function workspacesSource('));

  assert.equal((queue.match(/readMyWorkQueue\(/g) || []).length, 1);
  assert.match(queue, /if \(!heard\) \{\n\s+readMyWorkQueue\(\)\.then\(takeQueue\);/);
  assert.doesNotMatch(page, /readMyWorkQueue|refreshMyWorkQueue|watchMyWorkQueue/, 'the page itself reads nothing of the queue');
  // Dependabot and Jira: a collapsed widget reads once for its count, and is followed only while open.
  assert.match(frame, /if \(!open\) \{\n\s+this\.entry\?\.prime\?\.\(this\.widget\);/);
  assert.match(read('components/home/widgets/DependabotWidget.vue'), /this\.stop = repo \? liveDependabot\(repo\) : null;/);
  assert.match(read('components/home/widgets/JiraWidget.vue'), /this\.stop = liveJira\(\);/);
});

test('Next up reads the PRs of the rows on show only: at most 8, each at most once a minute, and no status from GitHub', () => {
  // Since Order v2 (2026-11-27): the statuses are the ones dev-api pushed; a row's PR is read for its drafts,
  // findings and CI verdict only while the row is on show (the spec's section 3).
  const next = read('components/home/widgets/NextUpWidget.vue');
  const data = read('home/next-up-data.ts');

  assert.match(data, /export const CONTEXT_MAX = 8;\nexport const CONTEXT_EVERY_MS = 60_000;/);
  // Throttled by the PR and what is needed of it, findings first, at most CONTEXT_MAX in any minute, every pass together
  // (assistant-cards review round 1, 6).
  assert.match(data, /const readKey = \(r: Json\) => `\$\{ r\.subject \}\|\$\{ \[\.\.\.\(r\.need as string\[\]\)\]\.sort\(\)\.join\(','\) \}`;/);
  assert.match(data, /\.filter\(\(r\) => r\.number && r\.repo && \(force \|\| now - \(contextAt\.get\(readKey\(r\)\) \|\| 0\) > CONTEXT_EVERY_MS\)\)\n[^\n]*\n[^\n]*\n\s+const due = wanted\.slice\(0, force \? CONTEXT_MAX : Math\.max\(0, CONTEXT_MAX - contextSent\.length\)\);/);
  // Since the one ordered list (2026-11-27), the cards on show are `visible`.
  assert.match(next, /const items = new Map\(\[\.\.\.\(this\.headless \? \[\] : this\.visible\), \.\.\.dock\]\.map\(\(item\) => \[item\.subject, item\]\)\);\n\n\s+return this\.contextReadsOf\(\[\.\.\.items\.values\(\)\]\);/);
  assert.match(next, /contextReadsOf\(items\) \{\n\s+return items\.filter\(\(item\) => item\.number && item\.repo\)/);
  assert.doesNotMatch(next + data, /readStatusNow\(/);
});

test('a refused Next up mark or start stays in its row', () => {
  // The notifications review (2026-11-27): a refused "Snooze" said nothing at all. Errors stay where they happened.
  const next = read('components/home/widgets/NextUpWidget.vue');
  const run = read('home/next-up-run.ts');
  const mark = next.slice(next.indexOf('async mark(item, mark) {'), next.indexOf('async unsnooze('));

  assert.match(mark, /this\.errors = \{ \.\.\.this\.errors, \[item\.key\]: done\.error \|\| 'That did not work\.' \};/);
  assert.match(next, /v-if="errors\[item\.key\]"\n\s+size="sm"\n\s+tone="error"\n\s+role="alert"/);
  // A refusal comes back as an error, never thrown past the row and never silent.
  assert.match(run.slice(run.indexOf('export async function markNextUp(')), /\} catch \(e\) \{\n\s+return \{ ok: false, error: \(e as Error\)\?\.message \|\| String\(e\) \};/);
});

test('every widget teaches when it is empty, and connects a credential in place with a text link', () => {
  for (const name of ['PrListWidget', 'IssueListWidget', 'NextUpWidget', 'WorkspacesWidget', 'DependabotWidget', 'JiraWidget']) {
    const text = read(`components/home/widgets/${ name }.vue`);

    assert.match(text, /<UiEmptyState|#empty|data-testid="next-up-nothing"/, `${ name } has an empty state`);
    assert.doesNotMatch(text, /Go to Settings|SETTINGS_ROUTE/, `${ name } sends nobody to Settings`);
  }
  for (const name of ['PrListWidget', 'IssueListWidget', 'DependabotWidget']) {
    const text = read(`components/home/widgets/${ name }.vue`);

    assert.match(text, /<ConnectGithub\n\s+v-if="[^"]*github === 'todo' \|\| github === 'failed'[^"]*"\n\s+:github="github"\n\s+why="[^"]+ with your token\."\n\s+\/>/, `${ name } connects GitHub in place`);
  }
  // Onboarding P3 (section 7, the design's 2.2): one quiet line in place of the list, no error tone; Get set up holds
  // the one button, and a token that stopped working offers Replace token as the line's action.
  const connect = read('components/home/ConnectGithub.vue');

  assert.match(connect, /requireSetup\(\['github'\], this\.why\);/);
  assert.match(connect, /return connectionWidgetLine\('github', this\.github\);/);
  assert.match(connect, /<UiNoticeRow\n[\s\S]*?quiet-message[\s\S]*?data-testid="home-connect-github"/);
  assert.match(read('components/home/widgets/JiraWidget.vue'), /requireSetup\(\['jira'\], /);
  const row = read('components/home/WorkRow.vue');

  assert.match(row, /v-if="failed\.credential"/);
  assert.match(row, /data-testid="home-row-error"/);
});

test('Get set up: each step is started by the setup work\'s own start(), and the first piece of work goes through the gate', () => {
  const setup = read('components/home/widgets/SetupWidget.vue');

  assert.match(setup, /await one\.start\(\);/);
  // Onboarding P4: the first piece of work is First steps, whose starts go through the same gate as every row.
  assert.match(setup, /<FirstSteps v-else-if="firstSteps" \/>/);
  const steps = read('components/home/widgets/FirstSteps.vue');

  assert.match(steps, /await runAction\(kind, action, \{ \.\.\.item \}, \{ router: this\.\$router \}\);/);
  assert.doesNotMatch(setup, /Start your first piece of work/, 'the old first-work box is gone');
});

test('the header never says whose GitHub work this is: since multi-user R2 the queue is the viewer\'s own (P2.15)', () => {
  assert.doesNotMatch(page, /Showing @|my-work-whose|reads one person's GitHub|sharedStoreConflict|queueLogin/);
  assert.doesNotMatch(page, /two people's tokens are saved/);
  assert.doesNotMatch(page, /<UiToast|<UiBanner/, 'no toast and no banner on My Work: results on their buttons, errors where they happened');
});

test('no template attribute holds a backslash-quote, which ends the attribute and blanks the page with no error', () => {
  const files = ['pages/MyWork.vue', 'pages/Home.vue', 'components/home/HomeFrame.vue', 'components/home/WorkRow.vue', 'components/home/WorkList.vue', 'components/home/PasteLink.vue',
    ...fs.readdirSync(new URL('../components/home/widgets/', import.meta.url)).map((f) => `components/home/widgets/${ f }`)];

  for (const file of files) {
    const text = read(file);
    const template = text.slice(text.indexOf('<template>'));

    assert.doesNotMatch(template, /="[^"\n]*\\"/, file);
  }
});

test('rows are blocked, not failed, while Dev is installing', () => {
  assert.match(read('components/home/WorkRow.vue'), /return home\.setup\?\.checked && home\.setup\.canAct === false \? 'Waiting for Workbench to finish installing' : '';/);
});
