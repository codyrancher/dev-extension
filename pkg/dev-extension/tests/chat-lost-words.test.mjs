// What is typed in the chat's box is the person's until they send it. Send again and a permission turned down with words
// each send words of their own, and both wrote them into the box first: a message half written there was gone. A send
// that failed after something new was typed dropped its own message instead, with nothing left of it on the page.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  calls, kept, later, openChat, readAnswer, rig, settle,
} from './chat-whole-rig.mjs';

const READY = '> \n  ? for shortcuts';
const PERMISSION = [
  ' Bash command', '', '   git push', '   Push the branch', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel',
].join('\n');
let open = null;

afterEach(() => open?.done());

/** A terminal's chat, its screen as the test has it now. */
async function terminalChat(on = {}) {
  const pane = { screen: READY, entries: [] };

  open = await openChat({
    source: { adapter: 'tmux' },
    on:     {
      podStateText:          async(url) => (url.startsWith('/chat?') ? readAnswer(url, pane) : ''),
      readConversationPlace: async() => ({ text: pane.screen, ready: true }),
      ...on,
    },
  });
  await settle();
  await open.chat.poll();

  return { ...open, pane };
}

const typed = () => calls('typeIntoConversation').map((c) => c[1]);
const copy = (text) => ({
  key: 'pending-1', role: 'user', text, tools: [], thinking: '', images: [], at: new Date(Date.now() - 60_000).toISOString(), queued: true, sentAt: Date.now() - 60_000, failed: true,
});

test('Send again sends the message that did not arrive, and leaves what is in the box as it is', async() => {
  const { chat } = await terminalChat();

  chat.pending.value = [copy('the message that was lost')];
  chat.draft.value = 'half a new mess';
  await chat.resend(chat.pending.value[0]);
  assert.deepEqual(typed(), ['the message that was lost']);
  assert.equal(chat.draft.value, 'half a new mess');
});

test('Send again waits for a send from the box that is on its way, and neither is lost', async() => {
  let go = null;
  const { chat } = await terminalChat({ typeIntoConversation: (id, text) => (text === 'from the box' ? new Promise((resolve) => {
    go = () => resolve('SENT');
  }) : Promise.resolve('SENT')) });

  chat.pending.value = [copy('the message that was lost')];
  const again = chat.resend(chat.pending.value[0]);

  chat.draft.value = 'from the box';
  const box = chat.send();

  await settle();
  go();
  await Promise.all([again, box]);
  assert.deepEqual(typed(), ['from the box', 'the message that was lost']);
});

test('a send that fails after something new was typed stays in the log as not sent, and the box is left alone', async() => {
  let fail = null;
  const { chat } = await terminalChat({ typeIntoConversation: () => new Promise((resolve, reject) => {
    fail = () => reject(new Error('the pod went away'));
  }) });

  chat.draft.value = 'the first message';
  const sent = chat.send();

  await settle();
  chat.draft.value = 'the second, half wr';
  fail();
  await sent;
  assert.equal(chat.draft.value, 'the second, half wr');
  assert.deepEqual(chat.pending.value.map((p) => [p.text, !!p.failed]), [['the first message', true]]);
  assert.equal(chat.error.value, 'the pod went away');

  // With nothing typed since, it goes back in the box as it always has.
  chat.pending.value = [];
  chat.draft.value = 'the third message';
  const third = chat.send();

  await settle();
  fail();
  await third;
  assert.deepEqual([chat.draft.value, chat.pending.value.length], ['the third message', 0]);
});

test('why a message did not go is there to read: a read that lands a moment later does not take it away', async() => {
  const { chat } = await terminalChat({ typeIntoConversation: async() => {
    throw new Error('the pod went away');
  } });

  chat.draft.value = 'a message';
  await chat.send();
  await chat.poll();
  assert.equal(chat.error.value, 'the pod went away');
  later(15_000);
  await chat.poll();
  assert.equal(chat.error.value, '', 'and it goes by itself');
});

test('a permission turned down with words sends them and leaves the box; words that did not go are said', async() => {
  const { chat, pane } = await terminalChat({ pressConversationKeys: async(id, keys) => {
    if (keys[0] === 'Escape') {
      pane.screen = READY;
    }
  } });
  const asked = async() => {
    pane.screen = PERMISSION;
    await chat.poll();
    assert.equal(chat.pane.value.dialog?.type, 'permission', 'the card is up');
  };

  await asked();
  chat.draft.value = 'a question for later';
  await chat.choose({ key: 'deny', label: 'No', action: 'deny', text: 'push to a branch instead' });
  assert.deepEqual(typed(), ['push to a branch instead']);
  assert.deepEqual([chat.draft.value, chat.error.value], ['a question for later', '']);

  rig.on.typeIntoConversation = async() => {
    throw new Error('the pod went away');
  };
  await asked();
  await chat.choose({ key: 'deny', label: 'No', action: 'deny', text: 'not that one' });
  assert.equal(chat.error.value, 'the pod went away');
  assert.equal(chat.draft.value, 'a question for later');
  assert.deepEqual(chat.pending.value.filter((p) => p.failed).map((p) => p.text), ['not that one'], 'kept, with Send again');
});

test('a choice that pressed nothing says so, and nothing hears that the question was answered', async() => {
  const { chat, pane } = await terminalChat();

  pane.screen = PERMISSION;
  await chat.poll();
  const dialog = chat.pane.value.dialog;

  assert.equal(dialog?.type, 'permission');
  // The prompt went between the read and the press.
  pane.screen = READY;
  await chat.choose(dialog.options[0]);
  assert.match(chat.error.value, /nothing was pressed/);
  assert.deepEqual([calls('pressConversationKeys').length, calls('taskDone').length], [0, 0]);

  await chat.choose({ key: 'other', label: '', action: 'other', text: '  ' });
  assert.equal(chat.error.value, 'Type the answer first.');
  assert.equal(calls('taskDone').length, 0);
});

test('the same failure said twice is up as long the second time', async() => {
  const { chat } = await terminalChat({ typeIntoConversation: async() => {
    throw new Error('the pod went away');
  } });

  chat.draft.value = 'a message';
  await chat.send();
  later(8_000);
  await chat.send();
  later(8_000);
  await chat.poll();
  assert.equal(chat.error.value, 'the pod went away');
});

test('a message still waiting as the view moves to another conversation is not sent there', async() => {
  let up = null;
  const { chat, move } = await terminalChat();

  chat.uploads.value = [new Promise((resolve) => {
    up = resolve;
  })];
  chat.draft.value = 'look at this picture';
  const send = chat.send();

  await settle();
  move('conv-fake-2');
  await settle();
  chat.draft.value = 'for the second one';
  up();
  await send;
  await settle();
  assert.deepEqual([typed(), chat.draft.value], [[], 'for the second one']);
  assert.equal(kept().draft, 'look at this picture', 'in its own conversation\'s box');
});

test('one that fails after the view has moved on is said in its own conversation, not in the one shown', async() => {
  let fail = null;
  const { chat, move } = await terminalChat({ typeIntoConversation: () => new Promise((resolve, reject) => {
    fail = () => reject(new Error('the pod went away'));
  }) });

  for (const text of ['the first message', '/compact']) {
    chat.draft.value = text;
    chat.send();
    await settle();
    move('conv-fake-2');
    await settle();
    fail();
    await settle();
    assert.deepEqual([chat.draft.value, chat.error.value, chat.pending.value], ['', '', []], text);
    move('conv-fake-1');
    await settle();
  }
  assert.deepEqual([kept().pending, chat.draft.value], [['the first message'], '/compact']);
});

test('Send again, and words for a refused permission, that waited out a send stop when the view has moved on', async() => {
  let go = null;
  const { chat, pane, move } = await terminalChat({
    typeIntoConversation: () => new Promise((resolve) => {
      go = () => resolve('SENT');
    }),
    pressConversationKeys: async(id, keys) => {
      if (keys[0] === 'Escape') {
        pane.screen = READY;
      }
    },
  });
  const boxed = async(text) => {
    chat.draft.value = text;
    chat.send();
    await settle();
  };

  chat.pending.value = [copy('the message that was lost')];
  chat.resend(chat.pending.value[0]);
  await boxed('from the box');
  move('conv-fake-2');
  await settle();
  go();
  await settle();
  assert.deepEqual(typed(), ['from the box']);
  assert.ok(kept().pending.includes('the message that was lost'));

  pane.screen = PERMISSION;
  await chat.poll();
  chat.choose({ key: 'deny', label: 'No', action: 'deny', text: 'push to a branch instead' });

  await boxed('from the second box');
  move('conv-fake-3');
  await settle();
  go();
  await settle();
  assert.ok(!typed().includes('push to a branch instead'));
  assert.match(kept('conv-fake-2').draft, /push to a branch instead/);
});
