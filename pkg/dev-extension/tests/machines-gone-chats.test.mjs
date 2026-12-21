// An ended machine chat draws no tab (M=2's finding on machines/p1, traced by A): dev-api keeps an ended chat in its
// conversations document as `gone` for six hours, and the pod's list has no title for it, so the proj-a page drew
// three tabs named "Conversation" after its chats were ended. Every other reader of the document skips a gone row
// (workspace-inventory.mjs, next-up.mjs); the machine page does too, and a chat made on the page goes with it rather
// than coming back from what the page made. The helper, and the page mounted (machines-c-rig.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page,
} from './machines-c-rig.mjs';
import { machineWorkspaceChats } from '../machine-workspace-page.mjs';

const found = () => machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false } });
const chats = (...rows) => ({ conversations: rows });
const gone = (n) => chatRow(n, { state: 'gone', alive: false });
const ids = (list) => list.map((c) => c.id);

test('machineWorkspaceChats: a gone row is no chat; the live ones stay, oldest first', () => {
  const names = new Map([['m-home-server-1', { title: 'deploy notes', cli: 'claude' }]]);

  assert.deepEqual(ids(machineWorkspaceChats(chats(chatRow(3), gone(2), chatRow(1), gone(4)), 'home-server', names)), ['m-home-server-1', 'm-home-server-3']);
  assert.deepEqual(machineWorkspaceChats(chats(gone(1), gone(2), gone(3)), 'home-server'), [], 'all three ended: none');
  // A rested chat is not an ended one: it keeps its tab, and wakes when opened.
  assert.deepEqual(ids(machineWorkspaceChats(chats(chatRow(1, { resting: true, alive: false })), 'home-server')), ['m-home-server-1']);
});

test('machineWorkspaceChats: one made here is drawn until the document carries it, and not once it carries it as gone', () => {
  const made = [{
    id: 'm-home-server-9', title: '', cli: 'claude', agent: '', alive: true, resting: false, born: 1,
  }];

  assert.deepEqual(ids(machineWorkspaceChats(chats(chatRow(1)), 'home-server', null, made)), ['m-home-server-1', 'm-home-server-9'], 'not carried yet: after the document\'s');
  assert.deepEqual(ids(machineWorkspaceChats(chats(chatRow(1), chatRow(9)), 'home-server', null, made)), ['m-home-server-1', 'm-home-server-9'], 'carried: once, as the document has it');
  assert.equal(machineWorkspaceChats(chats(chatRow(1), chatRow(9)), 'home-server', null, made)[1].agent, 'idle', 'the document\'s row, not the one made here');
  assert.deepEqual(ids(machineWorkspaceChats(chats(chatRow(1), gone(9)), 'home-server', null, made)), ['m-home-server-1'], 'ended: gone from here too');
  assert.deepEqual(ids(machineWorkspaceChats(null, 'home-server', null, made)), ['m-home-server-9'], 'no document yet');
});

test('the page: ending chats takes their tabs away, the live one stays, and none is drawn as "Conversation"', async(t) => {
  const m = found();
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]),
    machines:      [m],
    conversations: chats(chatRow(1), chatRow(2), chatRow(3), chatRow(4)),
    names:         new Map([1, 2, 3, 4].map((n) => [`m-home-server-${ n }`, { title: `chat ${ n }`, cli: 'claude' }])),
  });

  t.after(p.unmount);
  await flush();
  const titles = () => p.$$('[data-stub="ConversationTab"]').map((n) => n.querySelector('[data-title]').textContent);

  assert.deepEqual(titles(), ['chat 1', 'chat 2', 'chat 3', 'chat 4']);
  p.vm().show('m-home-server-3');
  await flush();
  // Three ended: dev-api keeps them as gone, and the pod's list no longer names them.
  p.state.names = new Map([['m-home-server-4', { title: 'chat 4', cli: 'claude' }]]);
  p.hear(chats(gone(1), gone(2), gone(3), chatRow(4)));
  await flush();
  assert.deepEqual(titles(), ['chat 4']);
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['a1', 'm-home-server-4']);
  assert.notEqual(p.vm().shown, 'm-home-server-3', 'the shown one ended: a tab that is still there is shown');
});

test('the page: a chat made here and then ended does not come back as a tab', async(t) => {
  const m = found();
  const p = machinePage({
    doc:           page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]),
    machines:      [m],
    conversations: chats(chatRow(1)),
  });

  t.after(p.unmount);
  await flush();
  await p.vm().newChat('claude');
  await flush();
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['a1', 'm-home-server-1', 'm-home-server-2'], 'made here, before the document has it');
  p.hear(chats(chatRow(1), gone(2)));
  await flush();
  assert.deepEqual(p.$$('[data-head]').map((n) => n.dataset.head), ['a1', 'm-home-server-1']);
});
