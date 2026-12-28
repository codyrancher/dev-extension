// A structured chat has no Chat/Terminal switch, but for while its agent runs in its terminal: then the switch is the way
// to see what runs there, and neither side of it ends a turn. PodTerminal mounted, with a chat that says what the real
// one would.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, flush } from './sfc-mount-rig.mjs';
import { podTerminal } from './machines-c-rig.mjs';

const { h, ref, watch } = Vue;
const open = [];

globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => {};

afterEach(() => open.splice(0).forEach((end) => end()));

/** The pane on screen. `chats` has each chat it mounted, the last one last; `calls` has the hand-offs asked of them. */
async function pane({ handed = true } = {}) {
  const { Mounted, calls: rig } = podTerminal();
  const chats = [];
  const calls = [];

  rig.terminalPart = async() => ({});
  const ChatPane = {
    props: ['adapter'],
    emits: ['adapter'],
    setup(props, { emit, expose }) {
      const adapterMode = ref(props.adapter || 'tmux');
      // No `terminal` until a state has said whether its terminal has it.
      const state = ref({});
      const says = (mode, terminal = false) => {
        state.value = { terminal };
        adapterMode.value = mode;
      };
      const chat = {
        adapterMode, state, says, props,
        handoffToTmux:    async() => (calls.push('tmux'), handed && (says('tmux', true), true)),
        handoffToAdapter: async() => calls.push('adapter'),
      };

      // As ChatPane's own watch.
      watch([adapterMode, () => state.value.terminal], ([mode, inTerminal]) => emit('adapter', mode, inTerminal), { immediate: true });
      chats.push(chat);
      expose(chat);

      return () => h('p');
    },
  };
  const holder = ref(null);
  const host = document.createElement('div');
  const app = Vue.createApp({ render: () => h({ ...Mounted, components: { ...Mounted.components, ChatPane } }, { ref: holder, session: 'c-fake-1', mode: 'claude' }) });

  app.config.warnHandler = () => {};
  document.body.appendChild(host);
  app.mount(host);
  open.push(() => {
    app.unmount();
    host.remove();
    localStorage.clear();
  });
  await flush();

  return {
    vm: holder.value, chats, calls, rig,
  };
}

const drawn = ({ vm }) => [vm.view, vm.showViewSwitch, vm.prefAdapter];

test('the switch comes with a chat that is in its terminal, keeps the adapter it had, and goes when the chat is back', async() => {
  const p = await pane();

  assert.deepEqual(drawn(p), ['chat', true, ''], 'a terminal\'s own chat has it as ever');
  p.chats[0].says('stream-json');
  await flush();
  assert.deepEqual(drawn(p), ['chat', false, 'stream-json']);
  // Told that the terminal has it, by a state or by the tab that moved it.
  p.chats[0].says('tmux', true);
  await flush();
  assert.deepEqual(drawn(p), ['chat', true, 'stream-json']);
  assert.equal(p.rig.attached, 0, 'its terminal is not opened behind the chat');
  p.vm.onChatState('open');
  assert.equal(p.rig.attached, 0);
  // Brought back in the chat, or by another tab.
  p.chats[0].says('stream-json');
  await flush();
  assert.deepEqual(drawn(p), ['chat', false, 'stream-json']);
  assert.deepEqual(p.calls, []);
});

test('Terminal shows what runs there and Chat shows the chat: what runs goes on, and the switch stays while it does', async() => {
  const p = await pane();

  // The listing names the adapter after the chat mounted, whose first state then says its terminal has it.
  p.vm.prefAdapter = 'stream-json';
  p.chats[0].says('tmux', true);
  await flush();
  assert.deepEqual(drawn(p), ['chat', true, 'stream-json']);
  await p.vm.setView('terminal');
  await flush();
  assert.deepEqual([...drawn(p), p.rig.attached], ['terminal', true, 'stream-json', 1]);
  // Its connection drops, and the tab is come back to: another tab may have the chat by now, so it is not asked for again.
  p.vm.state = 'closed';
  p.vm.reconnectIfDropped();
  assert.equal(p.vm.state, 'closed');
  await p.vm.setView('chat');
  await flush();
  assert.deepEqual([...drawn(p), p.vm.socket, p.vm.attachAsked], ['chat', true, 'stream-json', null, false], 'the switch does not go and come while the chat connects');
  assert.equal(p.chats.length, 2);
  assert.equal(p.chats[1].props.adapter, 'stream-json', 'structured from its first frame');
  p.chats[1].says('tmux', true);
  await flush();
  assert.deepEqual(drawn(p), ['chat', true, 'stream-json']);
  assert.deepEqual(p.calls, ['tmux'], 'nothing is handed back by a view');
  // What ran there ended meanwhile.
  p.chats[1].says('stream-json');
  await flush();
  assert.deepEqual(drawn(p), ['chat', false, 'stream-json']);
});

test('a terminal that is not given the chat is not shown, and there is no switch for it', async() => {
  const p = await pane({ handed: false });

  p.chats[0].says('stream-json');
  await flush();
  await p.vm.setView('terminal');
  await flush();
  assert.deepEqual([...drawn(p), p.rig.attached, p.calls], ['chat', false, 'stream-json', 0, ['tmux']]);
});
