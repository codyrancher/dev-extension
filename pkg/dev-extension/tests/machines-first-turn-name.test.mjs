// A machine chat's name after its first message (M=3 and M=4's findings, the agents-api side A's): an open machine page
// kept the tab's ordinal ("2") until a reload or + New. agents-api names a chat from its first prompt, so the page reads
// the names again when a chat with no name of its own yet (none, or only its ordinal) moves in the document, once per
// move, and stops once it has one. A move, not a state: a machine chat's row says `idle` from its SessionStart, before
// any turn (`stops: 0`), so `idle` is no sign of a first turn (m4-live2). The rows here are that shape. The page mounted
// (machines-c-rig.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page,
} from './machines-c-rig.mjs';
import { machineChatUnnamed } from '../machine-workspace-page.mjs';

const chats = (...rows) => ({ conversations: rows });
const found = () => machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false } });
const named = (pairs) => new Map(pairs.map(([n, title]) => [`m-home-server-${ n }`, { title, cli: 'claude' }]));
/** A chat's row from its SessionStart until its first prompt, then through its first turn; `bornAt` is dev-api's. */
const NEW = '2026-12-21T23:30:41.000Z';
const started = (n) => chatRow(n, {
  state: 'idle', was: 'idle', event: 'SessionStart', stops: 0, bornAt: NEW,
});
const turning = (n) => chatRow(n, {
  state: 'working', was: 'idle', event: 'UserPromptSubmit', stops: 0, bornAt: NEW,
});
const turned = (n) => chatRow(n, {
  state: 'idle', was: 'working', event: 'Stop', stops: 1, bornAt: NEW,
});
/** The row an ended chat leaves for six hours. */
const ended = (n) => chatRow(n, {
  state: 'gone', was: 'idle', alive: false, stops: 3, bornAt: '2026-12-21T20:00:00.000Z',
});

function opened(conversations, names = named([[1, 'deploy notes']])) {
  const m = found();

  return machinePage({
    doc: page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]), machines: [m], conversations, names,
  });
}

const titles = (p) => p.$$('[data-stub="ConversationTab"]').map((n) => n.querySelector('[data-title]').textContent);

test('machineChatUnnamed: no title, or only the ordinal the pod\'s list gives an unnamed chat', () => {
  assert.equal(machineChatUnnamed({ id: 'm-home-server-4', title: '' }), true);
  assert.equal(machineChatUnnamed({ id: 'm-home-server-4', title: '4' }), true);
  assert.equal(machineChatUnnamed({ id: 'm-home-server_loc-12', title: '12' }), true);
  assert.equal(machineChatUnnamed({ id: 'm-home-server-4', title: '14' }), false);
  assert.equal(machineChatUnnamed({ id: 'm-home-server-4', title: 'check the disk' }), false);
});

test('a chat\'s first prompt reads the names again, and its tab takes the name; idle from its start is no turn', async(t) => {
  const p = opened(chats(chatRow(1), started(2)), named([[1, 'deploy notes'], [2, '2']]));

  t.after(p.unmount);
  await flush();
  assert.equal(p.calls.namesRead.length, 1, 'the chats, read once');
  assert.deepEqual(titles(p), ['deploy notes', '2']);
  p.hear(chats(chatRow(1), started(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 1, 'idle from its SessionStart, still: nothing read');

  p.state.names = named([[1, 'deploy notes'], [2, 'check the disk']]);
  p.hear(chats(chatRow(1), turning(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'its first prompt: read again');
  assert.deepEqual(titles(p), ['deploy notes', 'check the disk']);

  for (const row of [turned(2), turning(2), chatRow(2, { state: 'input', stops: 1 }), chatRow(2, { state: 'finished', stops: 2 })]) {
    p.hear(chats(chatRow(1, { state: 'working' }), row));
  }
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'named: never again, whatever it does');
});

test('a chat first seen idle with only its ordinal is read again at each move until it has a name (m4-live)', async(t) => {
  const p = opened(chats(chatRow(1), started(4)), named([[1, 'deploy notes'], [4, '4']]));

  t.after(p.unmount);
  await flush();
  assert.equal(p.calls.namesRead.length, 1);
  // Its first prompt, before agents-api has named it: read, and still the ordinal.
  p.hear(chats(chatRow(1), turning(4)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2);
  assert.deepEqual(titles(p), ['deploy notes', '4']);
  p.hear(chats(chatRow(1), turning(4)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'the same row: once per move');
  // Its turn's end: read again, still the ordinal; a second turn seen only by its end, idle again with a stop more.
  p.hear(chats(chatRow(1), turned(4)));
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
  p.state.names = named([[1, 'deploy notes'], [4, 'list the logs']]);
  p.hear(chats(chatRow(1), { ...turned(4), stops: 2 }));
  await flush();
  assert.equal(p.calls.namesRead.length, 4, 'idle to idle, a stop more: a move');
  assert.deepEqual(titles(p), ['deploy notes', 'list the logs']);
  p.hear(chats(chatRow(1), turning(4)));
  await flush();
  assert.equal(p.calls.namesRead.length, 4);
});

test('a chat that loses its name is followed from where it is then, not where it was before it had one', async(t) => {
  const p = opened(chats(chatRow(1), started(2)), named([[1, 'deploy notes'], [2, '2']]));

  t.after(p.unmount);
  await flush();
  p.state.names = named([[1, 'deploy notes'], [2, 'check the disk']]);
  p.hear(chats(chatRow(1), turning(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2);
  p.hear(chats(chatRow(1), turned(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'named');
  // A read asked for here (a rename's) finds it back on its ordinal; it has not moved since.
  p.state.names = named([[1, 'deploy notes'], [2, '2']]);
  await p.vm().nameChats(true);
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
  p.hear(chats(chatRow(1), turned(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 3, 'first seen unnamed again: where it is, no move');
  p.hear(chats(chatRow(1), { ...turning(2), stops: 1 }));
  await flush();
  assert.equal(p.calls.namesRead.length, 4, 'its next move');
});

test('a chat first seen past its first turn is named by the read its id makes, and nothing more', async(t) => {
  const p = opened(chats(chatRow(1)));

  t.after(p.unmount);
  await flush();
  p.state.names = named([[1, 'deploy notes'], [3, 'tidy up']]);
  p.hear(chats(chatRow(1), turning(3)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'a new id: read');
  p.hear(chats(chatRow(1), turned(3)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2);
});

test('a chat made here: read when made, when the document first carries it, and at its first prompt', async(t) => {
  const p = opened(chats(chatRow(1)));

  t.after(p.unmount);
  await flush();
  await p.vm().newChat('claude');
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'read on its making');
  p.state.names = named([[1, 'deploy notes'], [2, '2']]);
  p.hear(chats(chatRow(1), started(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 3, 'carried: its ordinal, for a read on making may have been too soon');
  assert.deepEqual(titles(p), ['deploy notes', '2']);
  p.hear(chats(chatRow(1), started(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
  p.state.names = named([[1, 'deploy notes'], [2, 'check the disk']]);
  p.hear(chats(chatRow(1), turning(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 4);
  assert.deepEqual(titles(p), ['deploy notes', 'check the disk']);
});

test('a chat made under an ended chat\'s id does not wear that chat\'s name', async(t) => {
  const p = opened(chats(chatRow(1), ended(2)), named([[1, 'deploy notes'], [2, 'the ended one']]));

  t.after(p.unmount);
  await flush();
  // The read on making not answered yet: the old name is dropped at once all the same.
  p.state.names = new Promise(() => {});
  await p.vm().newChat('claude');
  await flush();
  assert.equal(p.vm().names.has('m-home-server-2'), false);
  assert.deepEqual(titles(p), ['deploy notes', 'Conversation']);
});

test('a read on making answered from before the end: the tab is still the new chat, read again once the document carries it', async(t) => {
  const p = opened(chats(chatRow(1), ended(2)), named([[1, 'deploy notes'], [2, 'the ended one']]));

  t.after(p.unmount);
  await flush();
  await p.vm().newChat('claude');
  await flush();
  assert.deepEqual(titles(p), ['deploy notes', 'Conversation'], 'a stale answer names the ended row, which is not this tab');
  p.hear(chats(chatRow(1), ended(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'the ended row again is no move of the new chat\'s');
  p.state.names = named([[1, 'deploy notes'], [2, '2']]);
  p.hear(chats(chatRow(1), started(2)));
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
  assert.deepEqual(titles(p), ['deploy notes', '2']);
});
