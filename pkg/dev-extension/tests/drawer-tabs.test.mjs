// The drawer's tabs. A rename read the list again and took it whole, and the list just after one can be from before a
// conversation started a moment ago: its tab, and the chat in it, went. And what went wrong with a press on the Assistant's
// tab was said only when there were no conversations at all, so a prompt that could not start one did nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { compile, read, Vue } from './sfc-mount-rig.mjs';

const SOURCE = read('components/AgentPanel.vue');

/** A component's options, its imports stood in for by `deps` or by nothing. */
function optionsOf(file, deps) {
  const source = read(file).replace(/^import '[^']+';$/gm, '');
  const names = [...source.matchAll(/^import\s+([\s\S]*?)\s+from\s+'[^']+';$/gm)].flatMap(([, what]) => what.replace(/[{}]/g, ',').split(',').map((n) => n.trim().split(/\s+as\s+/).at(-1)).filter(Boolean));

  return compile(file, { ...Object.fromEntries(names.map((n) => [n, () => undefined])), ...deps }, source);
}

/** The open drawer, as far as its tabs need one. */
const drawer = (deps, state) => Vue.reactive({
  ...optionsOf('components/AgentPanel.vue', deps).methods, remember() {}, sessions: [], optimisticIds: [], seen: [], active: '', defaultCli: '', narrow: false, error: '', ...state,
});
const names = (panel) => panel.sessions.map((s) => `${ s.id }:${ s.title }`);

test('a rename keeps the tab of a conversation the list has not caught up with', async() => {
  const panel = drawer({
    renameAgentSession: async() => {}, panelSessions: async() => [{ id: 'one', title: 'One' }], conversationLabel: () => 'New',
  }, { sessions: [{ id: 'one', title: 'One' }] });

  panel.select('two');
  await panel.renameTo('one', 'The first');
  assert.deepEqual(names(panel), ['one:The first', 'two:New']);
});

test('a rename the pod refuses is put back, and said', async() => {
  const panel = drawer({
    renameAgentSession: async() => {
      throw new Error('not now');
    },
  }, { sessions: [{ id: 'one', title: 'One' }] });
  const going = panel.renameTo('one', 'The first');

  assert.deepEqual(names(panel), ['one:The first'], 'at once');
  await going;
  assert.deepEqual([names(panel), panel.error], [['one:One'], 'not now']);
});

test('a fork opens on a phone though the list has not caught up with it', async() => {
  const opened = [];
  const list = Vue.reactive({
    ...optionsOf('components/GlobalConversations.vue', { forkAgentSession: async() => 'two' }).methods,
    sessions: [{ id: 'one', title: 'One', cli: 'agy' }],
    forking:  '',
    async refresh() {},
    open:     (s) => opened.push([s.id, s.cli]),
  });

  await list.fork(list.sessions[0]);
  assert.deepEqual([opened, list.error, list.forking], [[['two', 'agy']], '', '']);
});

test('what went wrong is said on the Assistant\'s tab too, where a prompt or an ask is pressed', () => {
  for (const what of ['tokenEnded', 'error']) {
    assert.match(SOURCE, new RegExp(`v-if="${ what } && !byId\\(active\\)"`), what);
  }
});
