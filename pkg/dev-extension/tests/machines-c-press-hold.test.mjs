// What a press lands on stays put until the press is over (chat-press-hold.mjs). On 10046 a first press on Continue in an
// unread conversation did nothing: the workspace page marks the conversation read on the press's pointerdown
// (WorkspaceRail's readShown), which took the transcript's "New" divider away at once, so Continue moved up a line under
// the pointer and the pointerup, and its click, landed beside it. The drawer (ChatPane) now draws the divider where it
// was when the press began, until a task after the pointerup. Also here: the conversations list over a phone's page
// closes when an app link moves the page under it (W1), its conversation kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parse, compileTemplate } from '@vue/compiler-sfc';

import {
  Vue, read, compile, mount, flush,
} from './sfc-mount-rig.mjs';
import { pressHold } from '../chat-press-hold.mjs';

const { h, ref } = Vue;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const fire = (target, type) => target.dispatchEvent(new window.Event(type, { bubbles: true }));

/* ── The hold ──────────────────────────────────────────────────────────────────────────────────────────────────── */

test('held from the pointerdown, before any element hears it; let go a task after the pointerup, after its click', async() => {
  const said = [];
  const stop = pressHold(window, () => said.push('hold'), () => said.push('release'));
  const button = document.createElement('button');

  document.body.appendChild(button);
  // The host's own capturing listener, on an element above the press: the hold is heard first.
  const host = () => said.push('host reads it');

  document.body.addEventListener('pointerdown', host, true);
  button.addEventListener('click', () => said.push('click'));

  fire(button, 'pointerdown');
  fire(button, 'pointerup');
  fire(button, 'click');
  assert.deepEqual(said, ['hold', 'host reads it', 'click'], 'still held while the click is dispatched');
  await tick();
  assert.deepEqual(said, ['hold', 'host reads it', 'click', 'release']);

  // A cancelled press lets go too, and one whose pointerup the element under it keeps to itself.
  fire(button, 'pointerdown');
  fire(button, 'pointercancel');
  await tick();
  const keep = (event) => event.stopPropagation();

  button.addEventListener('pointerup', keep);
  fire(button, 'pointerdown');
  fire(button, 'pointerup');
  await tick();
  button.removeEventListener('pointerup', keep);
  assert.deepEqual(said.slice(4), ['hold', 'host reads it', 'release', 'hold', 'host reads it', 'release']);

  // A press begun before the last one let go keeps holding.
  fire(button, 'pointerdown');
  fire(button, 'pointercancel');
  fire(button, 'pointerdown');
  await tick();
  assert.deepEqual(said.slice(10), ['hold', 'host reads it', 'hold', 'host reads it'], 'the second press holds on');
  fire(button, 'pointerup');
  stop();
  document.body.removeEventListener('pointerdown', host, true);
  await tick();
  fire(button, 'pointerdown');
  assert.deepEqual(said.slice(14), [], 'stopped: nothing pending fires, and no press is heard');
  button.remove();
});

/* ── The drawer's divider ──────────────────────────────────────────────────────────────────────────────────────── */

/** ChatPane's own options, its imports stood in for: what the divider is drawn from, and its mounted's hold. */
function chatPane() {
  const file = 'components/ChatPane.vue';
  const source = read(file).replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const { descriptor } = parse(source, { filename: path.basename(file) });
  const names = (descriptor.script.content.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const headName = /^import\s+(\w+)/.exec(line);

    return [...(headName ? [headName[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : [])];
  });
  const options = compile(file, { ...Object.fromEntries(names.map((n) => [n, Vue[n] || {}])), pressHold }, source);
  const template = descriptor.template.content;
  const start = template.indexOf('<Row\n              v-if="m.key === newKey"');
  const end = template.indexOf('</Row>', start) + '</Row>'.length;

  assert.ok(start >= 0 && template.slice(start, end).includes('data-testid="chat-new-divider"'), 'ChatPane draws the divider at newKey');
  const { code, errors } = compileTemplate({
    source: `<div><template v-for="m in rendered" :key="m.key">${ template.slice(start, end) }<button :data-key="m.key">Continue</button></template></div>`,
    filename: 'ChatPane.vue',
    id:       'new-divider',
    compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);

  return { options, render: new Function('Vue', code)(Vue) };
}

const { options: PANE, render: DIVIDER } = chatPane();
const stand = { render() { return h('div', this.$slots.default?.()); } };
// ChatPane's mounted does more than the hold (the box, the focus, the observers): only the hold's own line runs here.
const HOLD_LINE = /\n {4}(this\.stopPressHold = pressHold\([^\n]*\);)\n/.exec(read('components/ChatPane.vue'))[1];
const holdOnMount = new Function('pressHold', `return function() { ${ HOLD_LINE } };`)(pressHold);

/** The divider over two turns, the host's read time a ref the test changes as the rail's read would. */
function drawn(since) {
  const Pane = {
    inject:     PANE.inject,
    components: {
      Row: stand, UiText: stand, Box: stand, Divider: stand,
    },
    data:     () => ({ newHeld: null, rendered: [{ key: 'u1', role: 'user', at: '2026-12-23T20:00:00Z' }, { key: 'a1', role: 'assistant', at: '2026-12-23T20:01:00Z' }] }),
    computed: { firstNewKey: PANE.computed.firstNewKey, newKey: PANE.computed.newKey },
    methods:  { holdNewLine: PANE.methods.holdNewLine, releaseNewLine: PANE.methods.releaseNewLine },
    mounted:  holdOnMount,
    beforeUnmount() {
      this.stopPressHold?.();
    },
    render:   DIVIDER,
  };
  const Host = {
    provide: { devTurnsNewSince: since },
    render:  () => h(Pane),
  };

  return mount(() => h(Host));
}

test('ChatPane holds and lets go of the divider through its mounted and unmount, by the hold', () => {
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /\n {4}this\.stopPressHold = pressHold\(window, \(\) => this\.holdNewLine\(\), \(\) => this\.releaseNewLine\(\)\);\n {2}\},\n/);
  assert.match(pane, /\n {4}this\.stopPressHold\?\.\(\);\n {2}\},\n/);
  assert.match(pane, /\n {6}newHeld: +null,\n/, 'no press down when it is drawn');
});

test('the divider stays where it was while a press that marks the conversation read is down, and goes after its click', async() => {
  const since = ref('2026-12-23T20:00:30Z');
  const view = drawn(since);
  const divider = () => view.host.querySelector('[data-testid="chat-new-divider"]');
  const button = () => view.host.querySelector('button[data-key="a1"]');

  await flush();
  assert.ok(divider(), 'unread: the divider is above the agent\'s turn');
  assert.equal(divider().nextElementSibling, button());

  fire(button(), 'pointerdown');
  since.value = null;
  await flush();
  assert.ok(divider(), 'read under the press: the divider has not moved what the press is on');
  fire(button(), 'pointerup');
  await flush();
  assert.ok(divider(), 'nor before the click that goes with the pointerup');
  await tick();
  await flush();
  assert.equal(divider(), null, 'the press over: read, and the divider goes');

  // Read with no press down (another tab, a keystroke): it goes at once, as before.
  since.value = '2026-12-23T20:00:30Z';
  await flush();
  assert.ok(divider());
  since.value = null;
  await flush();
  assert.equal(divider(), null);
  view.unmount();
  fire(document.body, 'pointerdown');
});

/* ── The conversations list over a phone's page ────────────────────────────────────────────────────────────────── */

test('the conversations list closes when the page under it moves to another path, and not for a query alone', async() => {
  const file = 'components/GlobalConversations.vue';
  const { descriptor } = parse(read(file), { filename: path.basename(file) });
  const names = (descriptor.script.content.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const headName = /^import\s+(\w+)/.exec(line);

    return [...(headName ? [headName[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : [])];
  });
  const { watch } = compile(file, Object.fromEntries(names.map((n) => [n, Vue[n] || {}])));
  const route = Vue.reactive({ path: '/dev/c/_/workspaces/one', query: {} });
  const closed = [];
  const List = {
    emits:  ['close'],
    watch,
    render: () => h('div'),
  };
  const host = document.createElement('div');
  const app = Vue.createApp({ render: () => h(List, { onClose: () => closed.push(route.path) }) });

  app.config.globalProperties.$route = route;
  app.mount(host);
  route.query = { tab: 'files' };
  await flush();
  assert.deepEqual(closed, [], 'a query on the same page keeps it');
  route.path = '/dev/c/_/machine-workspaces/w1link';
  await flush();
  assert.deepEqual(closed, ['/dev/c/_/machine-workspaces/w1link']);
  app.unmount();
});
