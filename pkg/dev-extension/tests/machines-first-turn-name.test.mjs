// A machine chat's name after its first message (M=3's finding, the agents-api side A's): an open machine page kept the
// tab's ordinal ("2") until a reload or + New, because it read the names again only when the set of chats changed or
// after a make or a rename. agents-api names a chat from its first prompt, so the page reads them again when a chat it
// saw waiting for its first turn (dev-api's `none`) takes it, once per chat. The page mounted (machines-c-rig.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flush } from './sfc-mount-rig.mjs';
import {
  machine, terminal, chatRow, machinePage, page,
} from './machines-c-rig.mjs';

const chats = (...rows) => ({ conversations: rows });
const found = () => machine({ tools: { tmux: '3.3a', claude: '2.1.3', agy: false } });
const named = (pairs) => new Map(pairs.map(([n, title]) => [`m-home-server-${ n }`, { title, cli: 'claude' }]));

function opened(conversations) {
  const m = found();

  return machinePage({
    doc: page(m, [terminal('a1', 'Terminal 1', { made: '2026-12-21T09:00:00.000Z' })]), machines: [m], conversations, names: named([[1, 'deploy notes']]),
  });
}

const titles = (p) => p.$$('[data-stub="ConversationTab"]').map((n) => n.querySelector('[data-title]').textContent);

test('a chat\'s first turn reads the names again, once, and its tab takes the name', async(t) => {
  const p = opened(chats(chatRow(1), chatRow(2, { state: 'none' })));

  t.after(p.unmount);
  await flush();
  assert.equal(p.calls.namesRead.length, 1, 'the chats, read once');
  assert.deepEqual(titles(p), ['deploy notes', 'Conversation']);
  p.hear(chats(chatRow(1), chatRow(2, { state: 'none' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 1, 'still waiting: nothing read');

  p.state.names = named([[1, 'deploy notes'], [2, 'check the disk']]);
  p.hear(chats(chatRow(1), chatRow(2, { state: 'working' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'its first turn: read again');
  assert.deepEqual(titles(p), ['deploy notes', 'check the disk']);

  for (const state of ['idle', 'working', 'input', 'finished']) {
    p.hear(chats(chatRow(1, { state }), chatRow(2, { state })));
  }
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'once per chat, not on every update');
});

test('a chat first seen past its first turn is named by the read its id makes, and nothing more', async(t) => {
  const p = opened(chats(chatRow(1)));

  t.after(p.unmount);
  await flush();
  p.hear(chats(chatRow(1), chatRow(3, { state: 'working' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'a new id: read');
  p.hear(chats(chatRow(1), chatRow(3, { state: 'idle' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 2);
});

test('a chat made here: read when made, and again when its first message starts its first turn', async(t) => {
  const p = opened(chats(chatRow(1)));

  t.after(p.unmount);
  await flush();
  await p.vm().newChat('claude');
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'read on its making');
  p.hear(chats(chatRow(1), chatRow(2, { state: 'none' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 2, 'carried, still waiting');
  p.hear(chats(chatRow(1), chatRow(2, { state: 'working' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
  p.hear(chats(chatRow(1), chatRow(2, { state: 'idle' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
});

test('a chat made here whose first turn the document carries before it ever says `none` is read again all the same', async(t) => {
  const p = opened(chats(chatRow(1)));

  t.after(p.unmount);
  await flush();
  await p.vm().newChat('claude');
  await flush();
  assert.equal(p.calls.namesRead.length, 2);
  p.hear(chats(chatRow(1), chatRow(2, { state: 'working' })));
  await flush();
  assert.equal(p.calls.namesRead.length, 3);
});
