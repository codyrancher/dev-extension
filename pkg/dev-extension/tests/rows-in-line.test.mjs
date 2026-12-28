// What a press on a list, on First steps, on a pasted link or on the Tools page put in line (designs/capacity): its place
// where it was pressed, the line's one button in place of another start, and nothing opened over the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

import {
  Vue, PKG, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import { roomModule, roomPieces } from './room-rig.mjs';
import * as words from '../room-words.mjs';
import { identityTitle } from '../workspace-identity.mjs';
import * as inLine from '../home/work-in-line.mjs';

const line = (over = {}) => ({
  id: 'q-1', kind: 'workspace', what: 'Fix #1', about: '', workspace: 'lte-issue-1', tool: '', place: 3, of: 3, for: 'room', level: 'full', reason: 'processor', since: new Date().toISOString(), mine: true, mayStartNow: false, mayTakeOut: true, ...over,
});
const doc = (lines) => ({ level: 'full', note: '', line: lines, ended: [], users: [], checkedAt: new Date().toISOString() });
const ui = Object.fromEntries(['Box', 'Divider', 'Page', 'Row', 'Section', 'Spacer', 'Stack', 'UiBadge', 'UiBanner', 'UiCombobox', 'UiDialog', 'UiFacts', 'UiField', 'UiInput', 'UiLink', 'UiModal', 'UiResultLine', 'UiSkeleton', 'UiSpinner', 'UiSplitButton', 'UiStatusLine', 'UiTab', 'UiTable', 'UiTabs', 'UiText'].map((name) => [name, stub(name, { slots: ['title', 'badges', 'actions', 'footer', 'meta', 'detail'] })]));
const UiButton = { props: ['disabled'], emits: ['click'], render() { return Vue.h('button', { disabled: this.disabled, onClick: () => this.$emit('click') }, this.$slots.default?.()); } };

test('a row whose press waits says its place and has the line\'s button; My Work opens nothing', async() => {
  const room = roomModule();
  const { RoomAction } = roomPieces(room);
  const home = Vue.reactive({ notice: { text: 'x', workspace: '' }, setup: null, workspaces: [] });
  const ActionButton = { props: ['button'], emits: ['run'], render() { return Vue.h('button', { 'data-start': '', onClick: () => this.$emit('run', 'fix') }, 'Start fix'); } };
  let answer = { ok: true, line: line() };
  const WorkRow = compile('components/home/WorkRow.vue', {
    ...ui, UiButton, ...room, ...words, ...inLine, RoomAction, ActionButton, home,
    UiItemCard:   stub('UiItemCard', { slots: ['title', 'detail', 'footer'] }),
    TitleWords:   stub('TitleWords'),
    defineAsyncComponent: () => stub('WorkspaceModal'),
    workspaceRoute: () => ({}), workspaceEmbeds: async() => true, runPromptAction: async() => answer, runAction: async() => answer,
    actionButton: () => ({ face: { id: 'fix', label: 'Start fix' }, items: [], extras: [] }), actionPrompt: () => null, placeActionId: () => '', actionsDoc: () => ({}), queueFacts: () => ({}),
    advisoryOf: () => null, alertWorkspaceName: () => '', jiraBase: () => '', requireSetup: async() => true, workspaceOf: () => '',
  });

  // Its button is ActionButton's; what it runs is the row's own press.
  WorkRow.methods.run = function() {
    return this.pick('fix');
  };
  const rowOf = (over = {}) => mount(() => Vue.h(WorkRow, {
    kind: 'issue', row: { number: 1, title: 'Menu stays open', repo: 'acme/app' }, actions: { primary: { id: 'fix', label: 'Start fix' }, menu: [] }, title: 'Menu stays open', context: {}, ...over,
  }));
  const row = rowOf();
  const said = () => row.host.querySelector('[data-testid="home-row-line"]')?.textContent.trim() || '';

  click(row.host.querySelector('[data-start]'));
  await flush();
  assert.equal(said(), '3rd in line. It starts by itself.');
  assert.deepEqual([...row.host.querySelectorAll('[data-action] button')].map((b) => b.textContent), ['Take it out']);
  assert.equal(row.host.querySelector('[data-start]'), null, 'not offered again');
  assert.equal(home.notice, null);
  room.push(doc([line({ place: 1 })]));
  await flush();
  assert.equal(said(), 'Next in line. It starts by itself.');
  room.push({ ...doc([]), ended: [{ id: 'q-1', kind: 'workspace', workspace: 'lte-issue-1', how: 'started' }] });
  await flush();
  assert.deepEqual([said(), !!row.host.querySelector('[data-start]')], ['', true]);

  // Asked for somewhere else: the same, by its workspace, but for a pull request of the person's own, which can be merged.
  const other = rowOf({ context: { workspace: 'lte-issue-1' } });
  const mine = rowOf({ kind: 'mine', context: { workspace: 'lte-issue-1' } });

  room.push(doc([line()]));
  await flush();
  assert.deepEqual([other, mine].map((r) => [!!r.host.querySelector('[data-testid="home-row-line"]'), !!r.host.querySelector('[data-start]')]), [[true, false], [true, true]]);
  room.room.state = 'failed';
  await flush();
  assert.ok(other.host.querySelector('[data-start]') && !other.host.querySelector('[data-testid="home-row-line"]'), 'a reading that failed: as it always was');
  answer = { ok: true };
  [row, other, mine].forEach((r) => r.unmount());
});

/** run-action.ts over `given`, by the path each import names. */
function runAction(given) {
  const code = ts.transpileModule(fs.readFileSync(`${ PKG }/home/run-action.ts`, 'utf8'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
  const exports = {};

  new Function('require', 'exports', code)((name) => given[name] || new Proxy({}, { get: (_t, key) => (key === '__esModule' ? true : () => undefined) }), exports);

  return exports;
}

test('every start of a row answers its line, and announces its place with no workspace to open', async() => {
  const home = { notice: null };
  const noted = [];
  const started = { workspace: 'lte-issue-1', line: line() };
  const starts = Object.fromEntries(['startPrReview', 'startIssueFix', 'startAlertFix', 'startDependabotReview', 'startJiraTriage', 'startCiTriage'].map((name) => [name, async() => started]));
  const file = read('home/run-action.ts');
  const from = (name) => [...file.matchAll(/^import (?!type)([\s\S]*?) from '([^']+)';$/gm)].find((m) => m[1].includes(name))[2];
  const { runAction: run } = runAction({
    [from('startPrReview')]: { ...starts, ensureWorkspace: async(...asked) => { asked.at(-1)({ line: line() }); return 'lte-issue-1'; } },
    [from('noteWorkspace')]: {
      homeStore: () => ({}), noteWorkspace: (made) => noted.push(made.state), prWork: () => ({ base: 'pr-1', context: { pr: 1 } }), announce: (text, workspace = '') => { home.notice = { text, workspace }; },
    },
    [from('roomToolNotice')]: words,
    [from('requireSetup')]:   { requireSetup: async() => true },
    [from('skillsGateCheck')]: { skillsGateCheck: async() => '' },
    [from('requireAuthor')]:  { requireAuthor: async() => true },
  });
  const row = { number: 1, title: 'Menu stays open', repo: 'acme/app', key: 'BUG-1' };

  for (const [kind, id] of [['issue', 'fix'], ['review', 'review'], ['issue', 'start-workspace'], ['mine', 'fix-ci'], ['advisory', 'alert-fix'], ['bot', 'bot-review']]) {
    home.notice = null;
    const result = await run(kind, id, row, {});

    if (result.ok) {
      assert.equal(result.line?.id, 'q-1', `${ kind } ${ id }`);
      assert.deepEqual([home.notice.text.startsWith('“Fix #1” is 3rd in line and starts by itself.'), home.notice.workspace], [true, ''], `${ kind } ${ id }`);
    } else {
      assert.fail(`${ kind } ${ id }: ${ JSON.stringify(result) }`);
    }
  }
  assert.deepEqual(noted, ['in-line'], 'the one made with no agent');
});

/** tools.ts with its real words, and a dev-api that notes in `bodies` what it is sent. */
function toolsModule(bodies = []) {
  const code = ts.transpileModule(read('tools.ts'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
  const exports = {};
  const given = {
    './http': { devApi: async(_path, init) => { bodies.push(JSON.parse(init.body)); return {}; }, devApiUrl: (p) => p }, './config/constants': { DEFAULT_LEASE_MINUTES: 90, TOOL_KINDS: [] }, './browser-session.mjs': { SHARED_BROWSER_USE: '' }, './room-words.mjs': words,
  };

  new Function('require', 'exports', code)((name) => given[name], exports);

  return exports;
}

test('the start sheet of a tool asks to wait, closes as it always does, and hands the answer to the one sheet; the row says its place', async() => {
  const room = roomModule();
  const { RoomAction } = roomPieces(room);
  const asked = [];
  const tool = { kind: 'u-notes', workspace: 'lte-x', running: true, ready: false, detail: 'Waiting for room', line: line({ kind: 'tool', what: 'Notes for lte-x', workspace: 'lte-x', place: 2 }) };
  const answered = [];
  const Modal = compile('components/hooks/ToolStartModal.vue', { ...ui, UiButton, startTool: async(...args) => { asked.push(args); return tool; }, startAnswered: (answer) => answered.push(answer.line.id) });
  const seen = [];
  const page = mount(() => Vue.h(Modal, { tool: { id: 'notes', title: 'Notes' }, workspaces: ['lte-x'], onClose: () => seen.push('close'), onStarted: () => seen.push('started') }));

  click([...page.host.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Start'));
  await flush();
  assert.deepEqual([asked, answered, seen], [[['lte-x', 'u-notes']], ['q-1'], ['started', 'close']]);
  page.unmount();

  const names = [...read('pages/Tools.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
  const { methods, computed } = compile('pages/Tools.vue', { ...Object.fromEntries(names.map((name) => [name, {}])), ...room, ...words, RoomAction, toolComing: toolsModule().toolComing,
    knownStatus: (name) => (name === 'lte-issue-1' ? { title: 'Menu stays open' } : null), workspaceTitle: identityTitle,
  });

  assert.deepEqual(['lte-issue-1', 'lte-issue-2'].map(methods.workspaceTitleOf), ['Menu stays open', 'issue-2'], 'never the name with its mark');
  assert.equal(words.roomInLine(methods.toolLine(tool)), '2nd in line');
  assert.equal(computed.lineOver.call({ running: [tool, { running: true }] }), 0);
  room.watchRoom();
  room.push({ ...doc([]), ended: [{ id: 'q-1', how: 'started' }] });
  assert.equal(methods.toolLine(tool), null);
  assert.equal(methods.instanceState(tool), 'Starting…', 'not its old place');
  assert.equal(computed.lineOver.call({ running: [tool, { running: true }] }), 1, 'the list is read again');
  assert.equal(methods.toolLine({ running: true, ready: true }), null);
});

test('startTool says a person\'s press may wait, and says nothing for a hook\'s; a waiting tool\'s state is its place', async() => {
  const bodies = [];
  const { startTool, toolState } = toolsModule(bodies);

  await startTool('lte-x', 'storybook');
  await startTool('lte-x', 'storybook', 30, { a: 1 }, '');
  assert.deepEqual(bodies, [{ minutes: 90, values: {}, room: 'wait' }, { minutes: 30, values: { a: 1 } }]);
  assert.equal(toolState({ running: true, ready: false, detail: 'text for a command line', line: line({ place: 2 }) }), '2nd in line');
});

test('one that is started and not up yet says so to a person: no room, that it is starting, or what is wrong', () => {
  const { toolState } = toolsModule();
  const said = (over) => toolState({ running: true, ready: false, ...over });

  assert.equal(said({ noRoom: true, detail: 'waiting for room on the node' }), words.ROOM_NONE);
  // `detail` has the cluster's words, and an older dev-api sends nothing beside it.
  assert.deepEqual([...new Set(['', 'no pod yet', 'Pending', 'ImagePullBackOff: no such image'].map((detail) => said({ detail })))], ['Starting…']);
  assert.equal(said({ detail: 'CrashLoopBackOff: back-off', problem: 'It keeps stopping as it starts.' }), 'It keeps stopping as it starts.');
  assert.deepEqual([said({ ready: true }), said({ running: false })], ['Running', 'Not running']);
  assert.match(read('pages/Tools.vue'), /v-else-if="row\.noRoom \|\| row\.problem"\n\s+tone="attention"\n\s+:title="row\.problem \? row\.detail : undefined"\n\s+>\n\s+\{\{ toolComing\(row\) \}\}/, 'and the Tools page says it as a sentence, not in a badge');
});

test('First steps and a pasted link: the step says its place with the line\'s button, and no modal opens', async() => {
  const room = roomModule();
  const { RoomAction } = roomPieces(room);
  const rowOf = (over = {}) => ({ id: 'fix', title: 'Fix an issue', state: 'todo', words: 'Not started', sentence: 'Pick one.', item: { repo: 'acme/app', number: 1 }, face: { id: 'fix', label: 'Start fix on #1', variant: 'primary' }, caret: [], done: null, workspace: '', ...over });
  const view = Vue.reactive({ rows: [rowOf()] });
  const opened = [];
  const FirstSteps = compile('components/home/widgets/FirstSteps.vue', {
    ...ui, ...room, ...words, ...inLine, RoomAction,
    UiList:       stub('UiList'),
    UiListRow:    stub('UiListRow', { slots: ['title', 'meta', 'actions', 'detail'] }),
    NarrowMixin:  { computed: { narrow: () => false } },
    PasteLink: stub('PasteLink'), TitleWords: stub('TitleWords'), defineAsyncComponent: () => stub('Async'),
    home: { notice: { workspace: 'lte-issue-1' }, workspaces: [] }, homeRepo: () => 'acme/app', runAction: async() => ({ ok: true, line: line() }), workspaceRoute: () => ({}), workspaceEmbeds: async() => { opened.push('modal'); return true; },
    firstStepsNow: () => view, firstStepsVisit: { seen: {} }, readFirstStepsStatuses: () => {}, noteFirstSteps: () => {}, markFirstSteps: () => {}, firstStepsPreviewing: () => false,
  });
  let vm;
  const page = mount(() => Vue.h(FirstSteps, { ref: (el) => { vm = el; } }));

  await vm.start('fix', { repo: 'acme/app', number: 1 });
  await flush();
  assert.match(page.host.textContent, /3rd in line\. It starts by itself\./);
  assert.deepEqual([[...page.host.querySelectorAll('[data-action] button')].map((b) => b.textContent), opened], [['Take it out'], []]);
  page.unmount();

  const paste = read('components/home/PasteLink.vue');

  assert.match(paste, /done\?\.said \? \{ tone: 'secondary', text: done\.said \}/);
  assert.match(read('components/home/widgets/PrListWidget.vue'), /if \(result\.ok && result\.line\) \{\n\s+home\.notice = null;\n\n\s+return \{ \.\.\.result, said: roomToolNotice\(result\.line\.what, result\.line\) \};/);
});
