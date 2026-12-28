// A new conversation in a workspace of a Rancher with no room waits in line (designs/capacity, "A new conversation"): it
// opens and is typed in at once, and what is typed goes when it starts, once, whatever is lost on the way and whatever is
// reloaded, closed or restarted meanwhile. The dev-api here is made up: the line, the queue in the agent pod that takes a
// message id once, and the start that hands the queue over as one turn.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  calls, kept, openChat, rig, settle,
} from './chat-whole-rig.mjs';
import { roomChatAction, roomChatWords } from '../room-words.mjs';

/** What it was is in the message, which is the line a run of many files shows. */
const is = (was, wanted, why = '') => assert.deepEqual(was, wanted, `${ why } ${ JSON.stringify(was) }`);

/** What sessions.sh's `queue` writes between two messages. */
const QUEUED_BETWEEN = `\n\n${ /^QUEUE_SEPARATOR='(.*)'$/m.exec(fs.readFileSync(new URL('../seed/agent/sessions.sh', import.meta.url), 'utf8'))[1] }\n\n`;

let n = 0;
let open = null;
let second = null;

afterEach(async() => {
  second?.leave();
  second = null;
  await open?.done();
});

/** A dev-api with one new conversation, in line unless `room`; `lose` is how many answers never arrive. */
function devApi({ room = false, state = 'none', reading = true, lose = 0, old = false } = {}) {
  n += 1;
  const ws = `fake${ n }`;
  const id = `p-${ ws }-1`;
  const line = { id: `q-${ n }`, kind: 'agent', what: 'New', workspace: ws, conversation: id, place: 2, for: 'room', level: 'busy', since: new Date().toISOString(), mine: true, mayStartNow: true, mayTakeOut: true };
  const api = {
    id, ws, line, ran: state !== 'none', waits: !room, ids: [], queue: [], turns: [], ended: [], asks: [], woken: [], workspace: 'running',
    list: () => ({ conversations: [{ id, workspace: ws, adapter: 'stream-json', state: api.ran ? 'idle' : 'none', alive: api.ran }] }),
    say() {
      rig.room?.(reading ? { level: 'busy', line: api.waits ? [line] : [], ended: [...api.ended], checkedAt: new Date().toISOString() } : null);
      rig.list = api.list();
      rig.listeners.forEach((hear) => hear(rig.list));
    },
    /** Its turn came, or a person pressed Start now: the agent runs, with everything queued as its first turn. */
    begin() {
      if (api.waits) {
        api.ended.push({ id: line.id, conversation: id, how: 'started', by: 'room' });
      }
      Object.assign(api, { waits: false, ran: true });
      if (api.queue.length) {
        api.turns.push(api.queue.splice(0).join('\n\n--- Another message ---\n\n'));
      }
    },
    start(_, { text = '', messageId = '' }) {
      api.asks.push(messageId);
      if (api.ran) {
        return { id, started: true, taken: api.ids.includes(messageId) };
      }
      if (text && !api.ids.includes(messageId)) {
        api.ids.push(messageId);
        api.queue.push(text);
      }
      if (api.waits) {
        return { id, started: false, line };
      }
      api.begin();

      return { id, started: true, taken: true, adapter: 'stream-json' };
    },
  };

  api.on = {
    readConversationPlace: async(_, what) => {
      assert.equal(what, 'queued');
      if (old) {
        throw Object.assign(new Error('"what" is one of screen.'), { status: 400 });
      }

      return { text: api.queue.join(QUEUED_BETWEEN) };
    },
    startInLine: async(...args) => {
      const answer = api.start(...args);

      if (lose > 0) {
        lose -= 1;
        throw new Error('The connection was lost.');
      }
      rig.line.noteChatStart(id, answer);

      return answer;
    },
    workspaceStart:         async() => ({ state: api.workspace }),
    setWorkspaceRunningVia: async(name, running, how) => {
      api.woken.push([name, running, how]);
      api.workspace = 'starting';

      return {};
    },
    command: ({ cmd, text }) => {
      if (cmd === 'send_turn') {
        api.turns.push(text);
      }

      return { ok: true };
    },
  };

  return api;
}

const view = (api, how = {}) => openChat({ id: api.id, source: { adapter: 'stream-json' }, list: api.list(), on: api.on, ...how });

/** The chat of a new conversation, and dev-api's first word on whether it waits. */
async function newChat(how) {
  const api = devApi(how);

  // As the page that made it was answered.
  if (api.waits && !api.ran) {
    rig.line?.noteChatStart(api.id, { line: api.line });
  }
  open = await view(api);
  await settle();

  return api;
}

async function type(chat, ...messages) {
  for (const words of messages) {
    chat.draft.value = words;
    await chat.send();
  }
  await settle();
}

/** The socket opened, and what the agent has heard so far. */
async function connect(api) {
  await settle();
  const socket = rig.sockets.at(-1);

  socket.open();
  socket.say({
    kind: 'adapter_state', adapter: 'stream-json', state: { phase: 'idle', activeRequests: [], turns: api.turns.map((text, i) => ({ turnId: `t${ i }`, role: 'user', text })) },
  });
  await settle();
}

const drawn = (chat) => chat.turns.value.filter((t) => t.role === 'user').map((t) => [t.text, t.lined ? 'queued' : '', !!t.failed]);

test('typed while it waits: no socket opens, and both messages go when it starts, once', async() => {
  const api = await newChat();

  api.say();
  await type(open.chat, 'first', 'second');
  is([rig.sockets.length, api.queue], [0, ['first', 'second']]);
  is(drawn(open.chat), [['first', 'queued', false], ['second', 'queued', false]]);
  assert.equal(roomChatWords(open.chat.chatLine.value), '2nd in line. Your message goes when there is room.');
  assert.equal(roomChatAction(open.chat.chatLine.value, {}).label, 'Start now');

  api.begin();
  api.say();
  await connect(api);
  is([api.turns.length, open.chat.chatLine.value, kept(api.id).pending], [1, null, []]);
  await type(open.chat, 'third');
  is([api.turns.length, api.turns[1], calls('startInLine').length], [2, 'third', 3], 'and the next goes on the socket');
});

test('an answer that is lost is asked for again, and the message is queued once', async() => {
  const api = await newChat({ lose: 2 });

  api.say();
  await type(open.chat, 'only once');
  await settle(200);
  is([api.asks.length, new Set(api.asks).size, api.queue], [3, 1, ['only once']]);
});

test('a reload, and a tab closed before its answer came: the message is still there, and goes once', async() => {
  const api = await newChat({ lose: 1 });

  api.say();
  open.chat.draft.value = 'half sent';
  open.chat.send();
  await settle(1);
  open.leave();
  await settle();
  second = await view(api, { again: true });
  await settle();
  is([drawn(second.chat).map(([text]) => text), api.queue, rig.sockets.length], [['half sent'], ['half sent'], 0]);
  api.begin();
  api.say();
  await connect(api);
  is([api.turns, kept(api.id).pending], [['half sent'], []]);
});

test('another browser shows what was typed in the first, once, and leaves it to be heard once (V30)', async() => {
  const api = await newChat();

  api.say();
  await type(open.chat, 'first', 'second');
  // Another browser: nothing of this one's is kept there.
  open.leave();
  localStorage.clear();
  second = await view(api);
  await settle();
  is(drawn(second.chat), [['first', 'queued', false], ['second', 'queued', false]]);
  await type(second.chat, 'third');
  await settle();
  is([drawn(second.chat).map(([text]) => text), api.queue], [['first', 'second', 'third'], ['first', 'second', 'third']], 'its own beside them, and none twice');
  api.begin();
  api.say();
  await connect(api);
  is([api.turns.length, kept(api.id).pending], [1, []], 'off the log once it has been heard');
});

test('what another browser typed, taken out of line there: Send again here starts it with what is kept, not with it twice', async() => {
  const api = await newChat();

  api.queue.push('first');
  api.say();
  await settle();
  Object.assign(api, { waits: false, ended: [{ id: api.line.id, conversation: api.id, how: 'taken-out' }] });
  api.say();
  await settle();
  is(drawn(open.chat), [['first', 'queued', true]]);
  await open.chat.resend(open.chat.pending.value[0]);
  await settle();
  is(api.turns, ['first']);
});

test('services from before the queue could be read change nothing', async() => {
  const api = await newChat({ old: true });

  api.queue.push('first');
  api.say();
  await type(open.chat, 'mine');
  is(drawn(open.chat), [['mine', 'queued', false]]);
});

test('it started between the typing and the send: the message goes on the socket, by the same id', async() => {
  const api = await newChat();

  api.say();
  api.begin();
  await type(open.chat, 'just late');
  api.say();
  await connect(api);
  await settle();
  is([api.queue, api.turns], [[], ['just late']]);
  assert.equal(rig.sockets.at(-1).sent.find((m) => m.cmd === 'send_turn').messageId, api.asks[0]);
});

test('taken out of line: it says so, starts nothing by itself, and Send again starts it with everything typed', async() => {
  const api = await newChat();

  api.say();
  await type(open.chat, 'first', 'second');
  Object.assign(api, { waits: false, ended: [{ id: api.line.id, conversation: api.id, how: 'taken-out' }] });
  api.say();
  await settle();
  is([open.chat.chatOut.value.how, rig.sockets.length, api.turns], ['taken-out', 0, []]);
  is(drawn(open.chat).map((t) => t[2]), [true, true], 'not sent');
  await open.chat.resend(open.chat.pending.value[0]);
  await settle();
  api.say();
  await connect(api);
  is([api.turns.length, open.chat.chatOut.value, kept(api.id).pending], [1, null, []]);
});

test('an older dev-api, or a reading that fails, changes nothing: the chat opens as it did', async() => {
  const api = await newChat({ room: true, reading: false });

  api.say();
  await connect(api);
  await type(open.chat, 'hello');
  is([api.turns, calls('startInLine')], [['hello'], []]);
});

test('a conversation that has run is never held, whatever else waits; its paused workspace is started first in line', async() => {
  const api = await newChat({ state: 'idle' });

  api.workspace = 'stopped';
  api.say();
  await connect(api);
  await type(open.chat, 'wake up');
  is([api.turns, open.chat.chatLine.value], [['wake up'], null]);
  is(api.woken, [[api.ws, true, { front: true }]]);
  assert.equal(open.chat.wakeWords.value, 'Starting its workspace…');
  api.workspace = 'running';
  await settle(120);
  assert.equal(open.chat.wakeWords.value, '');
});
