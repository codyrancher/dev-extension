// The working mark (reviews/working-motion-design.md, the person 2026-12-20: "Let's also add animation to working like
// the claude code extension has, it feels better when you see something moving"): UiWorking mounted on its own and in
// the run log's status line, what a screen reader is told and when, and the motion's own numbers, reduced motion and
// high contrast, which jsdom cannot draw and so are read from the stylesheet.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parse, compileScript } from '@vue/compiler-sfc';
import {
  PKG, read, Vue, compile, stub, mount, flush, key, click,
} from './sfc-mount-rig.mjs';
import * as subagents from '../subagents.mjs';
import * as subagentShow from '../subagent-show.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const UiWorking = compile('ui/base/UiWorking.vue', {});

/** A `<script setup lang="ts">` component as the build compiles it, each import handed in by the module it names. */
function setupComponent(file, deps) {
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: path.basename(file), inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => (what.startsWith('{') ? `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });` : `const ${ what } = __dep(${ JSON.stringify(from) }).default;`)).replace('export default _sfc_main;', 'return _sfc_main;');

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    assert.ok(from in deps, `${ file } imports ${ from }, which the test does not give it`);

    return deps[from];
  });
}

const NOW = Date.parse('2026-12-20T12:00:30Z');
const ui = (names, real = {}) => ({ ...Object.fromEntries(names.map((name) => [name, stub(name)])), ...real });

const SubagentStrip = setupComponent('components/chat/SubagentStrip.vue', {
  vue:                     Vue,
  '../../now':             { useNow: () => Vue.ref(NOW) },
  '../../ui':              ui(['Box', 'Row', 'Stack', 'UiButton', 'UiIcon', 'UiText'], { UiWorking }),
  '../../subagents.mjs':   subagents,
  '../../subagent-show.mjs': subagentShow,
});

const ChatToolRow = setupComponent('components/chat/ChatToolRow.vue', {
  vue:              Vue,
  './ToolTime.vue': { default: { render: () => null } },
  '../../ui':       ui(['Row', 'Stack', 'UiCode', 'UiIcon', 'UiImage', 'UiRichText', 'UiText'], {
    UiWorking,
    // The summary slot drawn whatever `open` is: the running mark is in the head.
    UiDisclosure: { name: 'UiDisclosure', render() { return Vue.h('div', { 'data-stub': 'UiDisclosure' }, [this.$slots.summary?.(), this.$slots.default?.()]); } },
  }),
});

/** The style block with comments blanked, so a rule is matched on what the browser reads. */
const style = (() => {
  const css = /<style[^>]*>([\s\S]*)<\/style>/.exec(read('ui/base/UiWorking.vue'))[1];

  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
})();

/** The text of the block that opens with `head` (an at-rule or a selector), up to its matching brace. */
function block(css, head) {
  const at = css.indexOf(head);

  assert.ok(at >= 0, `${ head } is in the stylesheet`);
  let depth = 0;

  for (let i = css.indexOf('{', at); i < css.length; i++) {
    depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
    if (depth === 0) {
      return css.slice(at, i + 1);
    }
  }
  throw new Error(`${ head } is not closed`);
}

test('the mark: three bars a screen reader never reads, the words beside it only when there are some', async() => {
  const bare = mount(() => Vue.h(UiWorking, { size: 'sm' }));
  const root = bare.host.firstElementChild;

  assert.ok(root.classList.contains('ui-working--sm'));
  const mark = root.querySelector('.ui-working__mark');

  assert.equal(mark.getAttribute('aria-hidden'), 'true');
  assert.equal(mark.querySelectorAll('.ui-working__bar').length, 3);
  assert.equal(root.querySelector('.ui-working__words'), null, 'no label: the mark alone');
  assert.equal(root.querySelector('[role]'), null, 'and nothing to announce');
  bare.unmount();

  const md = mount(() => Vue.h(UiWorking, { label: 'Working for 22s' }));

  assert.ok(md.host.firstElementChild.classList.contains('ui-working--md'), 'md by default');
  md.unmount();
});

test('the words are a timer, read when asked, not a status read out every second; aria-* without a press go nowhere', async() => {
  const view = mount(() => Vue.h(UiWorking, {
    label: 'Working for 22s', 'aria-label': 'Show the tasks', 'aria-expanded': 'false', 'data-testid': 'work',
  }));
  const root = view.host.firstElementChild;
  const words = root.querySelector('.ui-working__words');

  assert.equal(words.getAttribute('role'), 'timer');
  assert.equal(words.textContent, 'Working for 22s');
  assert.equal(root.querySelector('button'), null);
  assert.equal(root.getAttribute('data-testid'), 'work', 'other attributes on the root');
  assert.deepEqual([...view.host.querySelectorAll('*')].flatMap((n) => n.getAttributeNames().filter((a) => a.startsWith('aria-') && a !== 'aria-hidden')), []);
  view.unmount();
});

test('pressable: the words are a button carrying the press\'s name and state, and it emits press', async() => {
  const pressed = [];
  const view = mount(() => Vue.h(UiWorking, {
    label:           'Working for 22s',
    pressable:       true,
    'aria-label':    'Show the 2 tasks, 2 working',
    'aria-expanded': 'false',
    'aria-controls': 'list-1',
    'data-testid':   'work',
    onPress:         (event) => pressed.push(event.type),
  }));
  const root = view.host.firstElementChild;
  const button = root.querySelector('button');

  assert.equal(button.getAttribute('type'), 'button');
  assert.ok(button.hasAttribute('data-ui-working-press'));
  assert.equal(button.getAttribute('aria-label'), 'Show the 2 tasks, 2 working');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(button.getAttribute('aria-controls'), 'list-1');
  assert.equal(root.getAttribute('aria-label'), null, 'the name is the press\'s, not the row\'s');
  assert.equal(root.getAttribute('data-testid'), 'work');
  assert.equal(button.querySelector('.ui-working__words').textContent, 'Working for 22s');
  assert.equal(button.querySelector('[role="timer"]'), null, 'a button\'s words are its own');
  click(button);
  assert.deepEqual(pressed, ['click']);
  view.unmount();
});

test('told once: the status is drawn empty, then says its words, so a screen reader reads it', async(t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const words = Vue.ref('Claude is working.');
  const view = mount(() => Vue.h(UiWorking, { label: 'Working', announce: words.value }));
  const say = () => view.host.querySelector('[role="status"]');

  assert.ok(say().classList.contains('ui-working__say'), 'visually hidden');
  assert.equal(say().textContent, '', 'empty as it is drawn');
  mock.timers.tick(99);
  await flush();
  assert.equal(say().textContent, '');
  mock.timers.tick(1);
  await flush();
  assert.equal(say().textContent, 'Claude is working.');
  words.value = 'Antigravity is working.';
  await flush();
  assert.equal(say().textContent, 'Antigravity is working.', 'once said, a new name is said');
  view.unmount();

  const early = Vue.ref('Claude is working.');
  const again = mount(() => Vue.h(UiWorking, { label: 'Working', announce: early.value }));

  early.value = 'Antigravity is working.';
  await flush();
  assert.equal(again.host.querySelector('[role="status"]').textContent, '', 'not said before its time');
  mock.timers.tick(100);
  await flush();
  assert.equal(again.host.querySelector('[role="status"]').textContent, 'Antigravity is working.', 'the name it has then');
  again.unmount();

});

test('a timer cleared on unmount: nothing is set on a component that is gone', async(t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  let instance = null;
  const view = mount(() => Vue.h(UiWorking, { label: 'Working', announce: 'Claude is working.', ref: (r) => { instance = r || instance; } }));

  view.unmount();
  mock.timers.tick(100);
  assert.equal(instance.said, '', 'its timer cleared');
});

test('the run log\'s line: the moving mark and its timer words, told once with the agent\'s name, Stop beside it', async(t) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const view = mount(() => Vue.h(SubagentStrip, {
    rows: [], working: true, agent: 'Claude', turnAt: '2026-12-20T12:00:08Z',
  }));
  const line = view.host.querySelector('[data-testid="subagent-strip-summary"]');

  assert.ok(line.classList.contains('ui-working'));
  assert.equal(line.querySelector('[role="timer"]').textContent, 'Working for 22s');
  assert.equal(view.host.querySelector('[data-testid="subagent-strip-summary-row"] [role="status"]').textContent, '');
  mock.timers.tick(100);
  await flush();
  assert.equal(line.querySelector('[role="status"]').textContent, 'Claude is working.');
  assert.equal(view.host.querySelectorAll('[role="status"]').length, 1, 'the line itself is not a live region');
  assert.ok(view.host.querySelector('[data-testid="chat-stop"]'));
  view.unmount();

  const nameless = mount(() => Vue.h(SubagentStrip, { rows: [], working: true }));

  mock.timers.tick(100);
  await flush();
  assert.equal(nameless.host.querySelector('[role="status"]').textContent, 'The agent is working.');
  nameless.unmount();
});

test('subagents working: the words press to open the list and say so, and Escape in it gives the focus back to them', async() => {
  const rows = [
    {
      id: 'a1', kind: 'agent', name: 'Review', state: 'working', startedAt: '2026-12-20T12:00:00Z',
    },
  ];
  const view = mount(() => Vue.h(SubagentStrip, { rows, working: false, agent: 'Claude' }));
  const press = () => view.host.querySelector('[data-testid="subagent-strip-summary"] button');

  assert.equal(press().getAttribute('aria-expanded'), 'false');
  assert.equal(press().getAttribute('aria-label'), subagentShow.showLabel(rows, false));
  const listId = press().getAttribute('aria-controls');

  assert.ok(listId);
  assert.equal(view.host.querySelector('[data-testid="chat-stop"]'), null, 'no turn of its own running: no Stop');
  click(press());
  await flush();
  assert.equal(press().getAttribute('aria-expanded'), 'true');
  const list = view.host.querySelector('[data-testid="subagent-strip-list"]');

  assert.equal(list.getAttribute('id'), listId);
  key(list, 'Escape');
  await flush();
  assert.equal(view.host.querySelector('[data-testid="subagent-strip-list"]'), null);
  assert.equal(document.activeElement, press(), 'the focus back on the words that opened it');
  view.unmount();
});

test('a running tool in the run log: the mark, small, in its head where "…" was; finished or decided, none', () => {
  const call = (extra) => ({
    id: 'b', name: 'Bash', label: 'Bash', summaryHtml: 'ls', input: {}, ...extra,
  });
  const marks = (props) => {
    const view = mount(() => Vue.h(ChatToolRow, { call: call(props) }));
    const found = [...view.host.querySelectorAll('.ui-working')].map((n) => [...n.classList].join(' '));
    const dots = [...view.host.querySelectorAll('[data-stub="UiText"]')].some((n) => n.textContent.trim() === '…');

    view.unmount();

    return { found, dots };
  };

  assert.deepEqual(marks({ result: undefined }), { found: ['ui-working ui-working--sm'], dots: false });
  assert.deepEqual(marks({ result: 'ok' }), { found: [], dots: false });
  assert.deepEqual(marks({ result: undefined, decided: { word: 'Allowed', tone: 'done', lines: [] } }), { found: [], dots: false });
});

test('a running command group: the mark before the running tool\'s name, which stays, with no "…"', () => {
  const turn = read('components/chat/ChatTurn.vue');

  assert.match(turn, /<template v-if="b\.group\.running && !cmdsShown\(b\.key\)">\n\s*<UiWorking size="sm" data-testid="chat-group-running" \/>\n\s*<UiText size="xs" tone="accent" truncate>\{\{ b\.group\.running\.label \|\| b\.group\.running\.name \}\}<\/UiText>\n\s*<\/template>/);
  assert.doesNotMatch(turn, /group\.running\.name \}\} …/);
  assert.match(read('components/chat/ChatTurns.vue'), /<SubagentStrip [^>]*:agent="agent \|\| 'Claude'"/, 'the run log names its agent');
});

test('ChatPane, which the drawer, the Conversations page, the rail and the phone draw: the status row and every running item', () => {
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /<UiWorking\n\s*v-else-if="view === 'main' && anyWorking"\n\s*:label="workingWords"\n\s*:pressable="hasWorkingSubagents"\n\s*:announce="`\$\{ agentName \} is working\.`"\n\s*:aria-label="showName"\n\s*:aria-expanded="String\(stripOpen\)"\n\s*:aria-controls="stripListId"\n\s*data-testid="chat-status-work"\n\s*@press="toggleStrip"\n\s*\/>/);
  assert.match(pane, /stripToggleEl\(\) \{\n\s*return this\.\$el\?\.querySelector\?\.\('\[data-testid="chat-status-work"\] \[data-ui-working-press\]'\) \|\| null;/, 'Escape gives the focus back to the words');
  assert.match(pane, /<template v-if="isThinkingLive\(m\)">\n\s*<UiWorking size="sm" \/>/, 'a live thought');
  assert.match(pane, /<template v-if="g\.running && !groupOpen\(b\.key\)">\n\s*<UiWorking size="sm" data-testid="chat-group-running" \/>/, 'a running tool group, with the id ChatTurn\'s has');
  assert.equal(pane.match(/<UiWorking\n\s*v-if="t\.result === undefined && !t\.ended"\n\s*size="sm"\n\s*data-testid="chat-tool-running"\n\s*\/>/g)?.length, 2, 'a running tool row, in a group and alone, until its turn ends (C13), with the id ChatToolRow\'s has');
  assert.equal(pane.match(/<UiWorking\b/g).length, 5, 'the row and the four running items, nothing else');
  assert.doesNotMatch(pane, /<UiDot\n\s*tone="working"/, 'no still working disc left');
  assert.match(pane, /<UiDot\n\s*tone="asking"\n\s*:pulse="!askSeen"\n\s*\/>/, 'a question keeps its own disc: something unseen, not work');
  assert.match(pane, /UiTextarea, UiWorking,\n\} from '\.\.\/ui';/);
});

test('the first frame is already the wave: no bar waits at its lowest, and each lags the one before by 140ms', () => {
  // The designer's review (2026-12-20): with delays above zero every bar sat at rest until its turn, and the small mark
  // came up as three dots. Where each bar is in its 840ms cycle at 0ms, and how tall that is on the keyframes' line.
  const bar = block(style, '\n  &__bar {');
  const CYCLE = 840;
  const delays = [1, 2, 3].map((n) => {
    const rule = new RegExp(`&:nth-child\\(${ n }\\) \\{ animation-delay: (-?\\d+)ms; \\}`).exec(bar);

    assert.ok(rule, `bar ${ n } has a delay of its own`);

    return Number(rule[1]);
  });
  const phase = (delay) => (((-delay) % CYCLE) + CYCLE) % CYCLE / CYCLE;
  const scale = (at) => 0.33 + (1 - 0.33) * (1 - Math.abs(2 * at - 1));
  const first = delays.map((delay) => scale(phase(delay)));

  for (const [i, delay] of delays.entries()) {
    assert.ok(delay <= 0, `bar ${ i + 1 } starts at once rather than waiting at rest`);
    assert.ok(first[i] > 0.4, `bar ${ i + 1 } is part of the way up at 0ms, not at its lowest (${ first[i].toFixed(2) })`);
  }
  assert.equal(new Set(first.map((h) => h.toFixed(2))).size, 3, 'three heights, not one shape three times');
  assert.deepEqual([delays[0] - delays[1], delays[1] - delays[2]], [-140, -140], 'each bar a step behind the one before it');
});

test('the motion: bars rise and fall in turn on transform alone, the words shimmer toward the body text', () => {
  const bar = block(style, '\n  &__bar {');

  assert.match(bar, /transform: {8}scaleY\(0\.33\);/, 'at rest the shape of the cycle\'s 0%');
  assert.match(bar, /transform-origin: center;/);
  assert.match(bar, /animation: {8}ui-working-bar 840ms ease-in-out infinite;/);
  const keyframes = block(style, '@keyframes ui-working-bar');

  assert.match(keyframes, /0%,\n\s*100% \{ transform: scaleY\(0\.33\); \}\n\s*50% {2}\{ transform: scaleY\(1\); \}/);
  assert.doesNotMatch(keyframes, /height|width|top|margin/, 'nothing that lays the row out again');
  assert.match(block(style, '\n  &__mark {'), /width: {11}12px;\n\s*height: {10}12px;/, 'md: the disc and its gap\'s slot');
  assert.match(block(style, '\n  &--sm &__mark {'), /gap: {4}1px;\n\s*width: {2}10px;\n\s*height: 10px;/);
  assert.match(block(style, '.ui-working {'), /--ui-working-band: color-mix\(in srgb, var\(--status-working\), var\(--body-text\) 50%\);/);
  assert.match(block(style, '.ui-working {'), /color: {7}var\(--status-working\);/, 'the mark and its words share one token');

  const shimmer = block(style, '@supports (background-clip: text) or (-webkit-background-clip: text)');

  assert.match(shimmer, /background-image: {8}linear-gradient\(90deg, var\(--status-working\) 46\.67%, var\(--ui-working-band\) 50%, var\(--status-working\) 53\.33%\);/);
  assert.match(shimmer, /background-size: {9}300% 100%;/);
  assert.match(shimmer, /-webkit-background-clip: text;\n\s*background-clip: {9}text;\n\s*-webkit-text-fill-color: transparent;/);
  assert.match(shimmer, /animation: {15}ui-working-shimmer 2400ms linear infinite;/);
  assert.match(block(style, '@keyframes ui-working-shimmer'), /from \{ background-position: 100% 0; \}\n\s*to {3}\{ background-position: 0% 0; \}/, 'left to right');
  assert.doesNotMatch(block(style, '\n  &__words {'), /animation|background|text-fill/, 'the words\' plain color where text cannot clip a gradient');
});

test('reduced motion: the bars stand at 6, 12 and 8, the words plain; high contrast: the system\'s text color, no gradient', () => {
  const still = block(style, '@media (prefers-reduced-motion: reduce)');

  assert.match(block(still, '.ui-working__bar {'), /animation: none;\n\n\s*&:nth-child\(1\) \{ transform: scaleY\(0\.5\); \}\n\s*&:nth-child\(2\) \{ transform: scaleY\(1\); \}\n\s*&:nth-child\(3\) \{ transform: scaleY\(0\.67\); \}/);
  assert.match(block(still, '.ui-working__words {'), /background-image: {8}none;\n\s*-webkit-text-fill-color: currentColor;\n\s*animation: {15}none;/);
  assert.ok(style.indexOf('@media (prefers-reduced-motion: reduce)') > style.indexOf('@supports'), 'after the shimmer, so it wins');

  const contrast = block(style, '@media (forced-colors: active)');

  assert.match(block(contrast, '.ui-working {'), /color: CanvasText;/);
  assert.match(block(contrast, '.ui-working__bar {'), /background: CanvasText;/);
  assert.match(block(contrast, '.ui-working__words {'), /background-image: {8}none;\n\s*-webkit-text-fill-color: CanvasText;\n\s*animation: {15}none;/);
  assert.ok(style.indexOf('@media (forced-colors: active)') > style.indexOf('@supports'));
});

test('the press: a control row tall, no box of Rancher\'s button, the focus ring, underlined on hover and focus', () => {
  const press = block(style, '\n  &__press {');

  for (const rule of [/min-height: {4}24px;/, /padding: {7}0;/, /border: {8}0;/, /background: {4}transparent;/, /color: {9}inherit;/, /line-height: {3}inherit;/, /&:hover \{ color: inherit; \}/, /&:focus-visible \{\n\s*outline: {8}var\(--dev-focus-ring\);/]) {
    assert.match(press, rule);
  }
  assert.match(style, /&__press:hover &__words,\n\s*&__press:focus-visible &__words \{\n\s*text-decoration: {7}underline;/);
  assert.match(block(style, '\n  &__words {'), /white-space: {3}nowrap;\n\s*text-overflow: ellipsis;/, 'one line, cut before it wraps');
});

test('UiWorking is in the library: exported, catalogued, and the strip draws no dot of its own', () => {
  assert.match(read('ui/base/index.ts'), /export \{ default as UiWorking \} from '\.\/UiWorking\.vue';/);
  const entry = JSON.parse(read('ui/catalog.json')).base.UiWorking;

  assert.equal(entry.source, 'ui/base/UiWorking.vue');
  assert.deepEqual(entry.props, ['label', 'size', 'pressable', 'announce']);
  assert.doesNotMatch(read('components/chat/SubagentStrip.vue'), /UiDot/);
  assert.ok(PKG);
});
