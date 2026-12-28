// A message goes to the agent once, whatever becomes of its ack. The socket can drop after agents-api has the message and
// before the page hears so: the page looks for it in the queue and the turns before it sends it again, and what it does
// send again has the same `messageId`, which agents-api takes once.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import { chatSocketMessage } from '../chat-socket.mjs';
import { openChat, rig, settle } from './chat-whole-rig.mjs';

const TEXT = 'run the tests again';
let open = null;

afterEach(() => open?.done());

const user = (key, text) => ({ key, role: 'user', text });
const reply = (key, text) => ({ key, role: 'assistant', text });
const frame = (state = {}) => ({ kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'working', activeRequests: [], turns: [], queuedFollowUps: [], ...state } });
const queue = (...texts) => ({ queuedFollowUps: texts.map((text, i) => ({ id: `q-${ i }`, text })) });
const sent = () => rig.sockets.flatMap((s) => s.sent.filter((m) => m.cmd === 'send_turn'));
const shown = (chat) => chat.turns.value.filter((m) => m.role === 'user').map((m) => [m.text, m.failed ? 'not sent' : m.queued ? 'waiting' : 'said']);

/** A structured chat on a working agent, whose `send_turn` acks are as `ack` says: none unless it does. */
async function chatWith(ack = () => null, state = {}) {
  open = await openChat({ source: { adapter: 'stream-json' }, on: { command: (msg) => (msg.cmd === 'send_turn' ? ack(msg) : { ok: true }) } });
  await settle();
  rig.sockets[0].open();
  rig.sockets[0].say(frame(state));

  return open.chat;
}

async function say(chat, text) {
  chat.draft.value = text;
  await chat.send();
  await settle();
}

/** The socket drops, and the next one opens on `state`. */
async function reopened(state) {
  const was = rig.sockets.at(-1);

  was.readyState = 3;
  was.onclose({ code: 1006 });
  await settle(120);
  assert.notEqual(rig.sockets.at(-1), was, 'opened again');
  rig.sockets.at(-1).open();
  rig.sockets.at(-1).say(frame(state));
  await settle();
}

test('its ack is lost while it waits in the queue: it is there, and is not sent again', async() => {
  const chat = await chatWith();

  await say(chat, TEXT);
  await reopened(queue(TEXT));
  assert.deepEqual([sent().length, chat.pending.value.length], [1, 0]);
  assert.deepEqual(shown(chat), [[TEXT, 'waiting']]);
});

test('its ack is lost and the conversation does not have it: it goes again, by the same name', async() => {
  const chat = await chatWith();

  await say(chat, TEXT);
  await reopened({});
  const names = sent().map((m) => m.messageId);

  assert.equal(names.length, 2);
  assert.ok(names[0]);
  assert.equal(names[0], names[1]);
});

test('the same words sent twice on purpose go twice, though the first are still in the queue', async() => {
  let acks = 1;
  const chat = await chatWith(() => (acks-- > 0 ? { ok: true, queued: true } : null));

  await say(chat, TEXT);
  await say(chat, TEXT);
  assert.equal(sent().length, 2);
  // The first alone is there: the second never arrived.
  await reopened(queue(TEXT));
  assert.equal(sent().length, 3);
  assert.equal(sent()[2].messageId, sent()[1].messageId);
  // Both are.
  await reopened(queue(TEXT, TEXT));
  assert.deepEqual([sent().length, chat.pending.value.length], [3, 0]);
});

test('an earlier message in the same words that left the queue for the agent is not taken for this one', async() => {
  let acks = 1;
  const chat = await chatWith(() => (acks-- > 0 ? { ok: true, queued: true } : null));

  await say(chat, TEXT);
  await say(chat, TEXT);
  await reopened({ turns: [user('t1', TEXT), reply('t2', 'Running them.')] });
  assert.equal(sent().length, 3, 'one turn is the first of the two');
});

test('one agents-api says it already has is done with, and is not drawn in the queue it has left', async() => {
  let acks = 0;
  const chat = await chatWith(() => (acks++ ? { ok: true, queued: true, already: true } : null));

  await say(chat, TEXT);
  await reopened({});
  assert.deepEqual([chat.pending.value.length, shown(chat)], [0, []]);
});

test('its ack is lost and the agent answered it: it is never offered as not sent, even once its turn is too old to be sent here', async() => {
  const chat = await chatWith();
  const later = [reply('t9', 'And that is all of it.')];

  await say(chat, TEXT);
  await reopened({ turns: [user('t1', TEXT)] });
  assert.equal(sent().length, 1);
  rig.sockets.at(-1).say(frame({ turns: [user('t1', TEXT), reply('t2', 'All green.')] }));
  await settle();
  rig.sockets.at(-1).say(frame({ turns: later }));
  await settle();
  assert.deepEqual(shown(chat), []);
  assert.equal(sent().length, 1);
});

test('a message\'s name reaches agents-api; a page that gives none, or no fit one, is heard as before', () => {
  const heard = (more) => chatSocketMessage(JSON.stringify({ cmd: 'send_turn', cmdId: 'c1', text: 'hello', ...more }));
  const plain = { cmd: 'send_turn', cmdId: 'c1', text: 'hello', attachments: [] };

  assert.deepEqual(heard({ messageId: 'pending-1' }), { ...plain, messageId: 'pending-1' });
  assert.deepEqual([heard({}), heard({ messageId: 7 }), heard({ messageId: 'x'.repeat(121) })], [plain, plain, plain]);
});
