// Multi-user phase 2, P2.13 part 2, the words (designs/multi-user/phase2-plan.md; design review B6, 2.5, 2.8, S5, S11):
// My Work's layout lines say whose layout has the mistake, a failed read is its own sentence, and nothing the page shows
// names where a layout is kept; the empty layout and Customize's words; Customize only for someone with an agent of
// their own; the header's login is the viewer's; the issue list's line for followed issues the token cannot read;
// Releases' no-GitHub-token line with its one-option Connect GitHub; the Skills row's built-in state; and the agent's
// hint and readme that name dev-api's API for the person's own layout. The plain modules run as they are, the page's
// computed properties run as written over stubs, and home/layout-source.ts runs with its imports replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as layoutModule from '../home-layout.mjs';
import {
  FIRST_RUN_CUSTOMIZE, followedUnreadableLine, followedUnreadablePreview,
} from '../first-run-copy.mjs';
import { meRecordAgentOwn } from '../me-record.mjs';
import { releasesPreview, releasesProblems, RELEASES_CONNECT } from '../releases-view.mjs';
import {
  skillsRowOf, skillsRowOnMyWork, skillsRowPreview, SKILLS_ROW_PREVIEWS,
} from '../skills-row.mjs';

const {
  layoutLines, layoutSourceOf, layoutEmptyDescription, layoutPreview, LAYOUT_PREVIEWS, LAYOUT_HINT, layoutReadme,
  layoutPrompt, layoutOf, LAYOUT_SHARED_REFUSAL,
} = layoutModule;

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAYOUT_FILE = path.join(PKG, 'home-layout.mjs');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const url = (file) => JSON.stringify(pathToFileURL(path.join(PKG, file)).href);
const page = read('pages/MyWork.vue');
const widget = read('components/home/widgets/IssueListWidget.vue');
const releasesPage = read('pages/Releases.vue');

/** Where a layout is kept, which nothing on the page may name. */
const STORAGE = /ConfigMap|dev-system|dev-my-work|layout\.yaml/;

/** A computed property's body as the component has it, at four spaces' indent. */
function computedBody(source, name) {
  const found = new RegExp(`\\n {4}${ name }\\(\\) \\{\\n([\\s\\S]*?)\\n {4}\\},`).exec(source);

  assert.ok(found, `the component has ${ name }()`);

  return found[1];
}

/** Run a computed property as written: `scope`'s names are its module-level names, `self` its `this`. */
function runComputed(source, name, scope = {}, self = {}) {
  return new Function(...Object.keys(scope), computedBody(source, name)).call(self, ...Object.values(scope));
}

const ONE = ['widgets[1].size must be one of full, half; using full'];
const THREE = [...ONE, 'widgets[2].config.rows must be one of 3, 5, 10, 25; using 5', 'unknown key "colour" at the top, ignored'];

/** design review B6's words, for each source, held against a module's layoutLines (the real one, or a mutant). */
function checkLayoutWords(mod) {
  assert.equal(mod.layoutLines({ source: 'own', problems: ONE }).problem,
    'Your layout has a mistake: widgets[1].size must be one of full, half; using full. Only that part shows its default.');
  assert.equal(mod.layoutLines({ source: 'own', problems: THREE }).problem,
    'Your layout has mistakes: widgets[1].size must be one of full, half; using full (and 2 more). Only those parts show their defaults.');
  for (const source of ['cluster', '']) {
    assert.equal(mod.layoutLines({ source, problems: ONE }).problem,
      'This Rancher\'s default layout has a mistake: widgets[1].size must be one of full, half; using full. Only that part shows its default.', source);
    assert.equal(mod.layoutLines({ source, problems: THREE }).problem,
      'This Rancher\'s default layout has mistakes: widgets[1].size must be one of full, half; using full (and 2 more). Only those parts show their defaults.', source);
  }
}

// ── My Work's layout lines ──────────────────────────────────────────────────────────────────────────────────

test('the layout line says whose layout has the mistake: the person\'s own, or this Rancher\'s default (also for a layout read the old way), singular and plural', () => {
  checkLayoutWords(layoutModule);
  // A mistake's own "showing the default ..." is cut: the line says what shows instead.
  assert.equal(layoutLines({ source: 'own', problems: ['`widgets` must be a list; showing the default widgets'] }).problem,
    'Your layout has a mistake: `widgets` must be a list. Only that part shows its default.');
  assert.equal(layoutLines({ source: 'cluster', error: 'the layout is not a YAML mapping; showing the default layout', problems: ONE }).problem,
    'This Rancher\'s default layout has mistakes: the layout is not a YAML mapping (and 1 more). Only those parts show their defaults.');
  assert.deepEqual(layoutLines({ source: 'own', problems: [] }), { problem: '', unread: '', all: [] }, 'nothing wrong, nothing said');
  assert.deepEqual(layoutLines({ source: 'own', problems: THREE }).all, THREE, 'every mistake, for the hover text');
});

test('a read that failed is not a mistake: it is its own sentence, capitalized and ending with a period, beside any mistakes', () => {
  const unread = layoutLines({ source: 'own', error: 'the layout could not be read (dev-api answered 503); trying again' });

  assert.equal(unread.unread, 'The layout could not be read (dev-api answered 503); trying again.');
  assert.equal(unread.problem, '', 'no "has a mistake" for a read');
  const kept = 'My Work\'s layout could not be read, so it shows as this browser last saw it.';
  const both = layoutLines({ source: 'cluster', error: kept, problems: ONE });

  assert.equal(both.unread, kept, 'as it is: capitalized and ending with its one period already');
  assert.equal(both.problem, 'This Rancher\'s default layout has a mistake: widgets[1].size must be one of full, half; using full. Only that part shows its default.');
  assert.deepEqual(both.all, ONE, 'the read is not counted among the mistakes');
  assert.equal(layoutLines({ error: 'the layout could not be read (no answer).' }).unread, 'The layout could not be read (no answer).', 'one period');
});

test('a kept layout\'s unread line is plain words: no reason, internal name or status code (design review phase 2, W1)', () => {
  const kept = 'My Work\'s layout could not be read, so it shows as this browser last saw it.';
  const source = read('home/layout-source.ts');
  const set = source.slice(source.indexOf('} else if (!layoutSource.read) {'), source.indexOf('} else if (layoutChanged('));

  assert.match(set, /layoutSource\.error = 'My Work\\'s layout could not be read, so it shows as this browser last saw it\.';/);
  assert.doesNotMatch(set, /next\.failed|\$\{/, 'nothing of why the read failed');
  // The preview draws what the page says.
  const preview = layoutPreview('?layout-preview=unread');

  assert.equal(preview.error, kept);
  assert.equal(layoutLines(preview).unread, kept);
  assert.doesNotMatch(layoutLines(preview).unread, /\(|\)|dev-api|ConfigMap|\b\d{3}\b|answered|timeout/);
});

test('whose layout it is: the topic\'s source, else the one kept from the last visit, else the ConfigMap\'s (\'\', this Rancher\'s)', () => {
  assert.equal(layoutSourceOf({ source: 'own', rv: 'cluster' }), 'own');
  assert.equal(layoutSourceOf({ source: '', rv: 'own' }), 'own', 'a kept topic read: its rv is its source');
  assert.equal(layoutSourceOf({ source: '', rv: '48213' }), '', 'a ConfigMap read: its rv is a resourceVersion');
  assert.equal(layoutSourceOf({}), '');
  // The page words its lines by it, with the preview first and layoutOf's problems (MyWork.vue's computed, as written).
  const run = (layoutSource, problems, preview = null) => runComputed(page, 'layoutLines', {
    LAYOUT_PREVIEW: preview, layoutSource, layoutSourceOf, layoutLines,
  }, { layout: { problems } });

  assert.equal(run({ source: '', rv: 'own', error: '' }, ONE).problem.slice(0, 26), 'Your layout has a mistake:', 'a kept own layout is not blamed on this Rancher');
  assert.equal(run({ source: 'cluster', rv: 'own', error: '' }, ONE).problem.slice(0, 33), 'This Rancher\'s default layout has');
  assert.equal(run({ source: 'own', rv: '', error: '' }, [], layoutPreview('?layout-preview=cluster-3')).problem.slice(0, 41), 'This Rancher\'s default layout has mistake', 'a preview draws its own');
  assert.match(page, /problemLine\(\) \{\n\s+return this\.layoutLines\.problem;/);
  assert.match(page, /unreadLine\(\) \{\n\s+return this\.layoutLines\.unread;/);
  assert.match(page, /v-if="unreadLine"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="my-work-layout-unread"/);
});

/** home/layout-source.ts with its imports replaced, for parseLayout's real messages. */
async function layoutSourceModule(failure = 'new Error(\'not here\')') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-lines-'));

  fs.writeFileSync(path.join(dir, 'stubs.mjs'), `
export const DEV_API = '/api';
export const clusterBase = (c) => '/k8s/clusters/' + c;
export const currentOwner = async() => '';
export const devFetch = () => Promise.reject(${ failure });
export const watch = () => () => {};
export const everyWhileShown = () => () => {};
export const readKept = () => '';
export const writeKept = () => {};
`);
  const source = read('home/layout-source.ts')
    .replace("import { reactive } from 'vue';", 'const reactive = <T>(o: T): T => o;')
    .replace("import jsyaml from 'js-yaml';", `import { createRequire } from 'node:module';\nconst jsyaml = createRequire(${ JSON.stringify(path.join(PKG, 'package.json')) })('js-yaml');`)
    .replace("from '../api';", "from './stubs.mjs';").replace("from '../events';", "from './stubs.mjs';")
    .replace("from '../read-pacing.mjs';", "from './stubs.mjs';").replace("from '../page-memory.mjs';", "from './stubs.mjs';")
    .replace("from '../home-layout.mjs';", `from ${ url('home-layout.mjs') };`).replace("from '../my-work-cache.mjs';", `from ${ url('my-work-cache.mjs') };`);

  fs.writeFileSync(path.join(dir, 'layout-source.ts'), source);
  try {
    return await import(pathToFileURL(path.join(dir, 'layout-source.ts')).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the first read failing with nothing kept says so in plain words, for any reason (design review R4-M2), and the loader stays', async() => {
  const line = 'My Work\'s layout could not be read. Trying again.';
  // B's page (r2-gate-b-*): Rancher's refusal at the aggregator; a service not answering; a timeout; a 503 with a body.
  const failures = [
    'new Error(\'devapis.ui.dev-extension.internal "prefs" is forbidden: User "u-g2f2f" cannot get resource "devapis/proxy" in API group \')',
    'Object.assign(new Error(\'HTTP 503\'), { status: 503 })',
    'new Error(\'The operation was aborted due to timeout\')',
    'Object.assign(new Error(\'dev-api answered 500: boom\'), { status: 500 })',
  ];

  for (const failure of failures) {
    const { layoutSource, readLayout } = await layoutSourceModule(failure);

    await readLayout();
    assert.equal(layoutSource.error, line, failure);
    assert.equal(layoutSource.known, false, 'nothing kept: the loader stays');
    assert.equal(layoutLines({ source: 'own', error: layoutSource.error }).unread, line, 'drawn as it is');
    assert.equal(layoutLines({ source: 'own', error: layoutSource.error }).problem, '');
  }
  // The other branch, a kept layout, is the test above; both are the only lines a failed read sets.
  const source = read('home/layout-source.ts');
  const branch = source.slice(source.indexOf('    if (!next.known) {'), source.indexOf('} else if (!layoutSource.read) {'));

  assert.doesNotMatch(branch, /next\.failed|\$\{/, 'nothing of why the read failed');
  // Its preview, for the capture: the same line, with the loader up.
  const preview = layoutPreview('?layout-preview=unread-first');

  assert.equal(preview.error, line);
  assert.equal(preview.unknown, true);
  assert.equal(layoutLines(preview).unread, line);
  assert.match(page, /drawable\(\) \{\n\s+return !LAYOUT_PREVIEW\?\.unknown && layoutSource\.known && !!this\.facts;/);
});

test('no line the page shows names a ConfigMap, a namespace or layout.yaml: YAML that does not parse, every kind of mistake, a failed read, every preview', async() => {
  const { parseLayout } = await layoutSourceModule();
  const yamlError = parseLayout('widgets:\n  - type: next-up\n   size: half\n').error;

  assert.match(yamlError, /^it is not valid YAML at line \d+, column \d+: .+; showing the default layout$/, 'it says where, and nothing of the key');
  assert.equal(parseLayout('v: 1\n').error, '');
  const docs = ['text', { widgets: 'x' }, { v: 1, extra: 1, landing: 'nowhere', editOption: 'yes', widgets: [{}, { type: 'mystery' }, { type: 'pr-list', size: 'huge', collapsed: 'no', title: 3, config: { rows: 7, columns: ['x'], repos: ['bad'] } }, { type: 'next-up' }, { type: 'next-up' }] }];
  const errors = [yamlError, 'the layout could not be read (Rancher answered 503); trying again', ''];
  let said = 0;

  for (const source of ['own', 'cluster', 'default', '']) {
    for (const doc of docs) {
      for (const error of errors) {
        const lines = layoutLines({ source, error, problems: layoutOf(doc, { setupReady: true }).problems });

        for (const line of [lines.problem, lines.unread].filter(Boolean)) {
          said++;
          assert.doesNotMatch(line, STORAGE, line);
        }
      }
    }
  }
  assert.ok(said > 20, 'the lines were made');
  for (const id of LAYOUT_PREVIEWS) {
    const lines = layoutLines(layoutPreview(`?layout-preview=${ id }`));

    assert.doesNotMatch(`${ lines.problem } ${ lines.unread }`, STORAGE, id);
  }
  assert.doesNotMatch(layoutEmptyDescription('On My Work, put back the default widgets'), STORAGE);
  assert.doesNotMatch(FIRST_RUN_CUSTOMIZE.text, STORAGE);
  assert.doesNotMatch(page, /ConfigMap|MY_WORK_LAYOUT|LAYOUT_HINT/, 'the page draws neither where the layout is nor the agents\' hint');
});

test('the previews draw each line\'s state, and change only the lines', () => {
  const lines = (id) => layoutLines(layoutPreview(`?layout-preview=${ id }`));

  assert.match(lines('own-1').problem, /^Your layout has a mistake: .+\. Only that part shows its default\.$/);
  assert.match(lines('own-3').problem, /^Your layout has mistakes: .+ \(and 2 more\)\. Only those parts show their defaults\.$/);
  assert.match(lines('cluster-1').problem, /^This Rancher's default layout has a mistake: /);
  assert.match(lines('cluster-3').problem, /^This Rancher's default layout has mistakes: .+ \(and 2 more\)\./);
  assert.equal(lines('unread').unread, 'My Work\'s layout could not be read, so it shows as this browser last saw it.');
  assert.equal(lines('unread').problem, '');
  assert.equal(layoutPreview('?layout-preview=empty').empty, true);
  assert.equal(layoutPreview('?layout-preview=nope'), null);
  assert.equal(layoutPreview(''), null);
  assert.match(page, /const LAYOUT_PREVIEW = layoutPreview\(typeof window === 'undefined' \? '' : window\.location\.search\);/);
  assert.match(page, /if \(LAYOUT_PREVIEW\?\.empty\) \{\n\s+return \[\];\n\s+\}/, 'empty draws no widgets');
});

test('the empty layout and Customize say design review B6\'s words, exactly', () => {
  assert.equal(layoutEmptyDescription('On My Work, put back the default widgets'),
    'Your layout has no widgets. Ask your agent to add some, for example: "On My Work, put back the default widgets".');
  assert.match(page, /emptyDescription\(\) \{\n\s+return layoutEmptyDescription\(EMPTY_PROMPT\);/);
  assert.equal(FIRST_RUN_CUSTOMIZE.text,
    'Change the order, the size, which lists are shown and which columns they have by asking your agent. The layout is yours. Until you change it, you get this Rancher\'s default.');
});

test('Customize is drawn only once GET /me says the person has an agent of their own: not for false, and not while unknown', () => {
  const gate = /<Card\n\s+v-if="([^"]+)"\n\s+data-testid="my-work-customize-card"/.exec(page);

  assert.ok(gate, 'the card has its gate');
  const shown = (record, known) => {
    const agentOwn = runComputed(page, 'agentOwn', { meRecordAgentOwn, meNow: { record, known } });

    return new Function('drawable', 'connected', 'widgets', 'agentOwn', `return ${ gate[1] };`)(true, true, [{ id: 'next' }], agentOwn);
  };
  const me = { owner: 'local---u-dana1', userId: 'u-dana1', agentPod: '' };

  assert.equal(shown(me, false), false, 'GET /me has not answered: nothing flashes');
  assert.equal(shown(null, false), false);
  assert.equal(shown(me, true), false, 'no agent of their own (design B3)');
  assert.equal(shown({ ...me, agentPod: 'agent' }, true), true);
  assert.equal(shown(null, true), true, 'a dev-api with no GET /me: everyone has the agent, as before');
  assert.match(page, /this\.stopLayout = watchLayout\(\);\n\s+readMe\(\)\.catch\(\(\) => undefined\);/, 'GET /me is asked on the page');
});

test('the header\'s login is the viewer\'s: their queue\'s, else their own setup\'s, never the shared queue\'s', () => {
  const login = (home) => runComputed(page, 'login', { home });

  assert.equal(login({ queue: { work: { login: 'dana' } }, setup: { viewerLogin: 'dana2', queueLogin: 'alex' } }), 'dana');
  assert.equal(login({ queue: { work: null }, setup: { viewerLogin: 'dana', queueLogin: 'alex' } }), 'dana');
  assert.equal(login({ queue: { work: null }, setup: { queueLogin: 'alex' } }), '', 'never someone else\'s');
  assert.equal(login({ queue: { work: null }, setup: null }), '');
});

// ── The issue list's unreadable line ─────────────────────────────────────────────────────────────────────────

test('the issue list says how many followed issues the token cannot read, in both plural forms, and nothing at 0 or with no count', () => {
  assert.equal(followedUnreadableLine(1), '1 followed issue can\'t be read with your GitHub token.');
  assert.equal(followedUnreadableLine(3), '3 followed issues can\'t be read with your GitHub token.');
  for (const none of [0, -2, undefined, null, '', 'x']) {
    assert.equal(followedUnreadableLine(none), '', String(none));
  }
  // The widget, as written: home-data's sum of GET /github/issues' `unreadable` (multiuser-p2-unreadable drives it from
  // dev-api's real answer), said only by a list that shows followed issues; a preview stands over it.
  const line = (source, followedUnreadable, preview = null) => runComputed(widget, 'unreadableLine', {
    followedUnreadableLine, UNREADABLE_PREVIEW: preview, home: { followedUnreadable },
  }, { config: { source } });

  assert.equal(line('assigned-followed', 3), '3 followed issues can\'t be read with your GitHub token.');
  assert.equal(line('followed', 1), '1 followed issue can\'t be read with your GitHub token.');
  assert.equal(line('followed', 0), '');
  assert.equal(line('assigned', 3), '', 'a list with no followed issues');
  assert.equal(line('unassigned', 3), '', 'Browse\'s pool');
  assert.equal(line('followed', 0, 3), '3 followed issues can\'t be read with your GitHub token.', 'a preview');
  assert.equal(followedUnreadablePreview('?issues-preview=unreadable-3'), 3);
  assert.equal(followedUnreadablePreview('?issues-preview=unreadable-1'), 1);
  assert.equal(followedUnreadablePreview('?issues-preview=other'), null);
  assert.equal(followedUnreadablePreview(''), null);
  // Where the board-status line sits, small and muted, with no action.
  assert.match(widget, /<\/UiText>\n\s+<UiText\n\s+v-if="unreadableLine"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="home-issue-list-unreadable"\n\s+>\n\s+\{\{ unreadableLine \}\}\n\s+<\/UiText>\n\s+<WorkList/);
});

// ── Releases with no GitHub token ────────────────────────────────────────────────────────────────────────────

test('Releases: no GitHub token is one line with a Connect GitHub face, as Confluence\'s, and the checks and images it costs are not said again', () => {
  const said = releasesProblems({
    github:     { errors: ['No GitHub token is set for you.'] },
    testErrors: ['No GitHub token is set for you.'],
    images:     { errors: ['No GitHub token is set.'] },
  });

  assert.deepEqual(said, [{
    key: 'github', text: 'No GitHub token is set, so tags, checks and images say Unknown.', connect: true, service: 'github', face: 'Connect GitHub', why: RELEASES_CONNECT.github.why,
  }]);
  const both = releasesProblems({ confluence: { error: 'No Confluence token. Connect Confluence when Workbench asks for it.' }, github: { errors: ['GitHub answered 502.', 'No GitHub token is set.'] } });

  assert.deepEqual(both.map((p) => [p.key, p.service, p.face]), [['confluence', 'confluence', 'Connect Confluence'], ['github', 'github', 'Connect GitHub']]);
  // Any other GitHub error is said as before, with nothing to press; and a check that failed otherwise is still said.
  const other = releasesProblems({ github: { errors: ['GitHub answered 502.'] }, testErrors: ['No GitHub token is set.'] });

  assert.deepEqual(other.map((p) => p.text), [
    'GitHub did not answer every question (GitHub answered 502). What depends on it says Unknown.',
    'Some pull requests\' checks could not be read (No GitHub token is set). Each shows its last finished run read before, or Unknown when there is none.',
  ]);
  assert.ok(other.every((p) => !p.connect));
  // The page: one single-option split button for either connection, never a UiButton, opening its sheet.
  assert.match(releasesPage, /<UiSplitButton\n\s+v-if="problem\.connect"\n\s+variant="secondary"\n\s+small\n\s+:options="\[\{ id: problem\.service, label: problem\.face \}\]"\n\s+:value="problem\.service"\n\s+:label="problem\.face"[\s\S]{0,80}@pick="connect\(problem\)"\n\s+>\n\s+\{\{ problem\.face \}\}/);
  assert.doesNotMatch(releasesPage, /connectConfluence|>\n\s+Connect Confluence\n/);
  // At the right edge, as every row's action is (design review phase 2, W2): a spacer between the words and the face,
  // in a Row that fills the banner (N=16: the banner's content is a flex row, so a Row as wide as its words left the
  // spacer 0 px wide).
  assert.match(releasesPage, /<UiBanner\n\s+v-for="problem in problems"\n\s+:key="problem\.key"\n\s+color="warning"\n\s+>\n\s+<Row\n\s+gap="4"\n\s+align="center"\n\s+wrap\n\s+fill\n\s+>/);
  assert.match(releasesPage, /<UiText>\{\{ problem\.text \}\}<\/UiText>\n\s+<Spacer v-if="problem\.connect" \/>\n\s+<UiSplitButton\n\s+v-if="problem\.connect"/);
  assert.match(releasesPage, /connect\(problem\) \{\n\s+ask\(problem\.service, \{ why: problem\.why \}\);/);
});

test('Releases\' preview adds a missing token\'s error to what was read, and nothing else', () => {
  const answer = { github: { errors: [] }, releases: [{ version: 'v2.16.0' }] };
  const one = releasesPreview(answer, '?releases-preview=no-github-token');

  assert.deepEqual(releasesProblems(one).map((p) => p.face), ['Connect GitHub']);
  assert.equal(one.releases, answer.releases, 'the releases as read');
  assert.deepEqual(answer.github.errors, [], 'the read is not changed');
  assert.deepEqual(releasesProblems(releasesPreview(answer, '?releases-preview=no-tokens')).map((p) => p.face), ['Connect Confluence', 'Connect GitHub']);
  assert.equal(releasesPreview(answer, '?other=1'), answer);
  assert.equal(releasesPreview(null, '?releases-preview=no-tokens'), null);
  assert.match(releasesPage, /this\.answer = releasesPreview\(await devApi\(/);
});

// ── Skills: the built-in skills ───────────────────────────────────────────────────────────────────────────────

test('Skills: a token that cannot read the repository is the row\'s built-in state, in attention, naming the repository', () => {
  const row = skillsRowOf({ answer: { repo: 'acme/skills', source: 'built-in', default: 'acme/skills', skills: [{ name: 'a' }, { name: 'b' }] } });

  assert.equal(row.statusText, 'Built-in skills');
  assert.equal(row.tone, 'attention');
  assert.equal(row.note, 'Your GitHub token can\'t read acme/skills, so your agents use Workbench\'s built-in skills.');
  assert.deepEqual(row.line, ['acme/skills', '2 built-in skills']);
  assert.equal(row.repo, 'acme/skills');
  assert.ok(row.face?.id && row.face.label);
  assert.equal(skillsRowOnMyWork(row), false, 'agents start: My Work\'s setup card says nothing');
  assert.equal(skillsRowOf({ answer: { source: 'built-in', skills: [] } }).note, 'Your GitHub token can\'t read the skills repository, so your agents use Workbench\'s built-in skills.');
  assert.equal(skillsRowOf({ answer: { repo: 'acme/skills', source: 'chosen', skills: [] } }).statusText, 'Ready', 'a token that reads it: as before');
  assert.ok(SKILLS_ROW_PREVIEWS.includes('built-in'));
  const preview = skillsRowPreview('?skills-preview=built-in');

  assert.equal(skillsRowOf(preview).statusText, 'Built-in skills');
});

// ── What an agent is told ──────────────────────────────────────────────────────────────────────────────────────

test('the agent\'s hint and readme name dev-api\'s API for the person\'s own layout, and kubectl only for this Rancher\'s default', () => {
  assert.match(LAYOUT_HINT, /GET \$API\/prefs\/<owner>\/layout/);
  assert.match(LAYOUT_HINT, /PUT/);
  assert.match(LAYOUT_HINT, /DELETE/);
  assert.match(LAYOUT_HINT, /curl -s \$API\/me\/owner/);
  assert.doesNotMatch(LAYOUT_HINT, /kubectl|ConfigMap|dev-system/);
  const readme = layoutReadme();
  const at = readme.indexOf('This Rancher\'s default is what everyone without a layout of their own sees');

  assert.ok(at > 0, 'this Rancher\'s default has its own part');
  const own = readme.slice(0, at);
  const cluster = readme.slice(at, readme.indexOf('Shape: '));

  for (const verb of ['', '-X PUT ', '-X DELETE ']) {
    assert.ok(own.includes(`curl -s ${ verb }"$API/prefs/$(curl -s $API/me/owner)/layout"`), `the person's own: ${ verb || 'GET' }`);
  }
  assert.match(own, /--data-binary @\/tmp\/layout\.yaml/);
  assert.doesNotMatch(own, /^\s*kubectl /m, 'no kubectl command for the person\'s own');
  assert.match(cluster, /change it only when asked to change it for everyone/);
  assert.ok(cluster.includes(`run \`kubectl auth can-i update configmap/dev-my-work -n dev-system\`; on \`no\`, write nothing and answer only "${ LAYOUT_SHARED_REFUSAL }"`));
  assert.equal(LAYOUT_SHARED_REFUSAL, 'You cannot change My Work\'s layout on this Rancher: it is shared, and only someone who can edit Workbench\'s settings can change it.');
  // The agent guide says the same commands (seed/agent/session-claude.md, "Changing My Work").
  const guide = read('seed/agent/session-claude.md').replace(/\s+/g, ' ');

  assert.ok(guide.includes(LAYOUT_SHARED_REFUSAL));
  assert.ok(guide.includes('curl -s -X PUT "$API/prefs/$(curl -s $API/me/owner)/layout" --data-binary @/tmp/layout.yaml'));
  assert.match(readme, /^ {2}pr-list: Pull requests\./m, 'the types are still there');
  assert.ok(layoutPrompt('On My Work, hide Dependabot', 'v: 1\n').startsWith(`On My Work, hide Dependabot (${ LAYOUT_HINT })\n\n${ readme }`));
});

// ── Mutations ──────────────────────────────────────────────────────────────────────────────────────────────────

/** home-layout.mjs with `from` replaced by `to`, imported as its own module (it imports nothing). */
async function layoutMutant(from, to) {
  const text = fs.readFileSync(LAYOUT_FILE, 'utf8');
  const mutated = text.replace(from, to);

  assert.notEqual(mutated, text, 'the mutant is made');

  return import(`data:text/javascript,${ encodeURIComponent(mutated) }`);
}

test('mutation: the cluster\'s words for the person\'s own layout, and the words test fails', async() => {
  const mutant = await layoutMutant("const whose = source === 'own' ? 'Your layout' : 'This Rancher\\'s default layout';", "const whose = 'This Rancher\\'s default layout';");

  assert.throws(() => checkLayoutWords(mutant), /Your layout has a mistake/);
});

test('mutation: drop the plural, and the words test fails', async() => {
  const mutant = await layoutMutant('const problem = more\n', 'const problem = false\n');

  assert.throws(() => checkLayoutWords(mutant), /mistakes/);
});

test('mutation: drop the issue line\'s plural, and its test fails', async() => {
  const text = read('first-run-copy.mjs').replace("'./workspace-identity.mjs'", `'${ new URL('../workspace-identity.mjs', import.meta.url) }'`);
  const mutated = text.replace("followed issue${ n === 1 ? '' : 's' }", 'followed issue');

  assert.notEqual(mutated, text, 'the mutant is made');
  const mutant = await import(`data:text/javascript,${ encodeURIComponent(mutated) }`);

  assert.notEqual(mutant.followedUnreadableLine(3), followedUnreadableLine(3));
  assert.throws(() => assert.equal(mutant.followedUnreadableLine(3), '3 followed issues can\'t be read with your GitHub token.'));
});

test('the Release timeline with no plan says what it is for, and names no place a plan is kept (R18)', () => {
  const unset = /this\.unset = \/no such path\/i\.test\(message\) \? '[^\n]*?' : '([^\n]*)';/.exec(releasesPage)[1];

  assert.match(releasesPage, /title="No release plan yet"\n\s+:description="unset"/);
  assert.equal(unset, 'It shows what ships when, once an administrator has added one.');
});
