// A chat that is closed leaves nothing running: a socket opened after its view went was never closed, and opened itself
// again for as long as the page was up. A message on its way as the view went still goes, and is not back in the box.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  calls, kept, later, openChat, readAnswer, rig, settle,
} from './chat-whole-rig.mjs';

const STATE = { kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'idle', activeRequests: [], turns: [] } };
let open = null;
let next = null;

afterEach(() => {
  next?.leave();
  next = null;

  return open?.done();
});

const structuredChat = async() => {
  open = await openChat({ source: { adapter: 'stream-json' } });

  return open;
};
const sent = () => rig.sockets.flatMap((s) => s.sent.filter((m) => m.cmd === 'send_turn').map((m) => m.text));
const live = () => rig.sockets.filter((s) => s.readyState !== 3).length;

test('a chat opened and left at once opens no socket, though it was still looking for its kept copy', async() => {
  const { leave } = await structuredChat();

  leave();
  await settle();
  assert.equal(rig.sockets.length, 0);
});

test('a message waiting on its attachment as the chat is left goes once it is up, and then the socket goes', async() => {
  const { chat, leave } = await structuredChat();
  let uploaded = null;

  await settle();
  rig.sockets[0].open();
  rig.sockets[0].say(STATE);
  chat.uploads.value = [new Promise((resolve) => {
    uploaded = resolve;
  })];
  chat.draft.value = 'look at this picture';
  chat.send();
  await settle();
  leave();
  assert.deepEqual([sent(), kept().draft], [[], 'look at this picture'], 'on its way, and kept until it has gone');
  uploaded();
  await settle();
  assert.deepEqual(sent(), ['look at this picture']);
  assert.deepEqual(kept(), { pending: [], draft: '' }, 'and not back in the box');
  assert.equal(live(), 0);
});

test('one the socket could not take is kept for the next view of the conversation, and nothing goes on trying', async() => {
  const { chat, leave } = await structuredChat();
  let uploaded = null;

  await settle();
  chat.uploads.value = [new Promise((resolve) => {
    uploaded = resolve;
  })];
  chat.draft.value = 'look at this picture';
  chat.send();
  await settle();
  leave();
  uploaded();
  await settle();
  const socket = rig.sockets.at(-1);

  socket.readyState = 3;
  socket.onclose({ code: 1006 });
  const opened = rig.sockets.length;

  await settle(120);
  assert.deepEqual(kept(), { pending: ['look at this picture'], draft: '' });
  assert.deepEqual([rig.sockets.length, live()], [opened, 0]);
});

/** A message sent and its chat closed while its picture was still on its way up; `up()` finishes it. */
async function leftUploading() {
  const { chat, leave } = await structuredChat();
  let up = null;

  await settle();
  chat.uploads.value = [new Promise((resolve) => {
    up = resolve;
  })];
  chat.draft.value = 'look at this picture';
  chat.send();
  await settle();
  leave();

  return { up };
}

/** The conversation opened again, and its socket too. */
async function openedAgain() {
  next = await openChat({ source: { adapter: 'stream-json' }, again: true });
  await settle();

  return next.chat;
}

async function connect(socket = rig.sockets.at(-1)) {
  socket.open();
  socket.say(STATE);
  await settle();
}

test('one left waiting for its socket is waiting in the next view too, not in its box, and goes once', async() => {
  const { up } = await leftUploading();

  up();
  await settle();
  rig.sockets[0].open();
  assert.deepEqual(kept(), { pending: ['look at this picture'], draft: '' }, 'kept as it waits, for a reload too');
  const chat = await openedAgain();

  assert.deepEqual([chat.draft.value, chat.pending.value.map((p) => p.text)], ['', ['look at this picture']]);
  await connect();
  rig.sockets[0].say(STATE);
  await settle();
  assert.deepEqual(sent(), ['look at this picture']);
  assert.deepEqual([kept().pending, live()], [[], 1]);
});

test('one whose picture is still going up as the chat is opened again is in the box there, and sent by nobody else', async() => {
  const { up } = await leftUploading();

  await connect(rig.sockets[0]);
  const chat = await openedAgain();

  await connect();
  up();
  await settle();
  assert.deepEqual([chat.draft.value, chat.pending.value, sent()], ['look at this picture', [], []]);
});

test('a socket that says nothing, or that it cannot, is let go of: the message waits for the next view', async() => {
  for (const say of [() => settle(200), () => rig.sockets[0].say({ kind: 'error', error: 'no adapter' })]) {
    const { up } = await leftUploading();

    rig.sockets[0].open();
    up();
    await settle();
    assert.equal(live(), 1);
    await say();
    await settle();
    assert.deepEqual([live(), kept()], [0, { pending: ['look at this picture'], draft: '' }]);
    await open.done();
  }
});

for (const [how, reply, goes] of [['taken', { ok: true }, 1], ['lost', null, 2]]) {
  test(`one on the socket as its chat is closed and opened again is waited for there: ${ how }`, async() => {
    const { chat, leave } = await structuredChat();
    let first = null;

    rig.on.command = (msg) => (msg.cmd === 'send_turn' && !first ? (first = msg) && null : { ok: true });
    await settle();
    await connect();
    chat.draft.value = 'one more thing';
    await chat.send();
    await settle();
    leave();
    const again = await openedAgain();

    await connect();
    assert.deepEqual([sent().length, again.pending.value.length], [1, 1], 'still on its way');
    if (reply) {
      rig.sockets[0].say({ kind: 'adapter_ack', cmd: 'send_turn', cmdId: first.cmdId, ...reply });
    } else {
      rig.sockets[0].readyState = 3;
      rig.sockets[0].onclose({ code: 1006 });
    }
    await settle();
    assert.deepEqual([sent().length, again.pending.value.length, live()], [goes, 0, 1]);
  });
}

test('one a terminal could not take after its chat was closed is back in the box, and in no list of what is on its way', async() => {
  let go = null;

  open = await openChat({
    source: { adapter: 'tmux' },
    on:     {
      podStateText:         async(url) => (url.startsWith('/chat?') ? readAnswer(url, { screen: '> \n  ? for shortcuts', entries: [] }) : ''),
      typeIntoConversation: () => new Promise((resolve, reject) => {
        go = reject;
      }),
    },
  });
  await settle();
  await open.chat.poll();
  open.chat.draft.value = 'the first message';
  open.chat.send();
  await settle();
  open.leave();
  assert.deepEqual(kept(), { pending: ['the first message'], draft: '' });
  go(new Error('the pod went away'));
  await settle();
  assert.deepEqual(kept(), { pending: [], draft: 'the first message' });
});

test('a terminal chat closed as it types leaves the next view\'s box alone, and is not asked about until it is done', async() => {
  let go = null;
  const pane = { screen: '> \n  ? for shortcuts', entries: [] };

  open = await openChat({
    source: { adapter: 'tmux' },
    on:     {
      podStateText:          async(url) => (url.startsWith('/chat?') ? readAnswer(url, pane) : ''),
      readConversationPlace: async() => ({ text: pane.screen, ready: true }),
      typeIntoConversation:  () => new Promise((resolve, reject) => {
        go = reject;
      }),
    },
  });
  await settle();
  await open.chat.poll();
  open.chat.draft.value = 'the first message';
  open.chat.send();
  await settle();
  open.leave();
  next = await openChat({ source: { adapter: 'tmux' }, again: true });
  await settle();
  const { chat } = next;

  assert.equal(chat.draft.value, '');
  chat.draft.value = 'half of the second';
  await settle();
  later(60_000);
  await chat.poll();
  await settle();
  assert.deepEqual(chat.pending.value.map((p) => !!p.failed), [false], 'it may still arrive');
  go(new Error('the pod went away'));
  await settle();
  assert.deepEqual([calls('typeIntoConversation').length, kept().draft], [1, 'half of the second']);
  await chat.poll();
  await settle();
  assert.deepEqual(chat.pending.value.map((p) => [p.text, !!p.failed]), [['the first message', true]], 'and then it is said');
});
