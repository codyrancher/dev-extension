// A chat at rest that another chat, an automation or a hook wrote to while this Rancher was full (designs/capacity, G2;
// designs/maintenance/reviews/designer-p3.md, Q60): what waits is read in the chat before it is delivered, the status row
// says where it stands, and only the person's own message or Start now starts the agent. dev-api, the queue in the agent
// pod and the socket are made up here; the chat is the whole of chat-conversation.ts.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  calls, kept as stored, later, openChat, rig, settle,
} from './chat-whole-rig.mjs';
import {
  roomChatAction, roomChatTitle, roomEntryAction, roomAboutWords, roomKeptWords, roomLateWords,
} from '../room-words.mjs';

const is = (was, wanted, why = '') => assert.deepEqual(was, wanted, `${ why } ${ JSON.stringify(was) }`);
const BETWEEN = `\n\n${ /^QUEUE_SEPARATOR='(.*)'$/m.exec(fs.readFileSync(new URL('../seed/agent/sessions.sh', import.meta.url), 'utf8'))[1] }\n\n`;

let n = 0;
let open = null;

afterEach(async() => {
  await open?.done();
  open = null;
});

/** A chat at rest with `queue` kept for it, in line unless `out`; `listed` when the list says so before the reading does. */
async function resting({ queue = ['Look at this'], waits = true, level = 'full', said = true, own = true, listed = false, workspace = true } = {}) {
  n += 1;
  const id = workspace ? `p-fake${ n }-1` : `agent-${ n }`;
  const line = {
    id: `q-${ n }`, kind: 'agent', wake: true, what: 'Second look', workspace: workspace ? `fake${ n }` : '', conversation: id, place: 2, for: 'room', level, since: new Date(Date.now()).toISOString(), mine: true, mayStartNow: level === 'busy', mayTakeOut: true,
  };
  const api = {
    id, line, waits, queue: [...queue], ended: [], sent: [],
    turns:   [{ turnId: 't0', role: 'user', text: 'Before', at: '2026-12-28T10:00:00Z' }, { turnId: 't1', role: 'assistant', text: 'Done.', at: '2026-12-28T10:01:00Z' }],
    list:    () => ({ conversations: [{ id, workspace: line.workspace, adapter: 'stream-json', state: 'idle', alive: false, resting: true, readOnly: !own, ...(listed && api.waits ? { line } : {}) }] }),
    reading: () => ({ level, line: api.waits ? [line] : [], ended: api.ended, users: [{ workspace: 'other', mayPause: true }], checkedAt: new Date(Date.now()).toISOString() }),
    tell() {
      rig.room?.(api.reading());
      rig.list = api.list();
      rig.listeners.forEach((hear) => hear(rig.list));
    },
    state(more) {
      rig.sockets.at(-1).say({ kind: 'adapter_state', adapter: 'stream-json', features: ['adapter-at-birth', 'warm'], state: { activeRequests: [], sessionId: 's1', turns: api.turns, ...more } });
    },
    rest: () => api.state({ phase: 'gone', resting: true, closedReason: 'rest', ...(said ? { kept: true } : {}) }),
    /** The agent runs, and has what was kept as its next turn. */
    deliver({ slow = false } = {}) {
      const text = api.queue.join(BETWEEN);

      api.queue = slow ? api.queue : [];
      api.waits = false;
      api.state({ phase: 'gone', resting: false, waking: true });
      api.turns = [...api.turns, { turnId: `t${ api.turns.length }`, role: 'user', text, at: new Date(Date.now()).toISOString() }];
      api.state({ phase: 'working', turnId: 't2' });
    },
  };

  open = await openChat({
    id, source: { adapter: 'stream-json', ...(own ? {} : { typedBy: 'Dana' }) }, list: api.list(), on: {
      readConversationPlace: async(_, what) => {
        if (what !== 'queued') {
          return { text: '', ready: true };
        }
        api.reads = (api.reads || 0) + 1;

        return { text: api.queue.join(BETWEEN) };
      },
      command: ({ cmd, text }) => {
        if (cmd !== 'joins_turns') {
          api.sent.push(text ? `${ cmd } ${ text }` : cmd);
        }

        // Not answered while its agent wakes, which is most of a minute on a machine that is full.
        return cmd === 'send_turn' ? null : { ok: true };
      },
    },
  });
  if (!listed) {
    api.tell();
  }
  await settle();
  rig.sockets.at(-1).open();
  api.rest();
  await settle();

  return api;
}

const drawn = () => open.chat.turns.value.filter((t) => t.role === 'user').map((t) => [t.text, t.lined && t.queued ? 'queued' : '']);
const words = () => open.chat.keptWords.value;

test('it says where it stands and shows what was sent, one turn each, at the end of the log', async() => {
  const api = await resting({ queue: ['Look at this', 'And at that'] });

  is(words(), '2nd in line. What was sent here goes when there is room, or with your next message.');
  is(drawn(), [['Before', ''], ['Look at this', 'queued'], ['And at that', 'queued']]);
  is(roomChatAction(open.chat.keptLine.value, api.reading()).label, 'Make room');
  is([open.chat.chatLine.value, open.chat.chatOut.value, stored(api.id).pending], [null, null, []], 'not a new chat in line, and none of it this browser\'s own');
  is(roomChatAction((await (open.done(), resting({ level: 'busy' }))).line, {}).label, 'Start now');
});

test('known from the list before the reading has it, and in a chat of no workspace', async() => {
  await resting({ listed: true, said: false, workspace: false });
  is(words(), '2nd in line. What was sent here goes when there is room, or with your next message.');
  is(drawn(), [['Before', ''], ['Look at this', 'queued']]);
});

test('a tap into the box and a first letter start nothing; the message does, and what was kept is off the end once it is delivered', async() => {
  const api = await resting();

  open.chat.composerPress();
  open.chat.draft.value = 'No, do';
  await settle();
  is(api.sent, []);
  open.chat.draft.value = 'No, do not do that';
  await open.chat.send();
  await settle();
  is(api.sent, ['send_turn No, do not do that']);
  is(drawn().map(([text]) => text), ['Before', 'Look at this', 'No, do not do that'], 'what was kept goes first');
  api.deliver();
  await settle();
  is(drawn().filter(([text]) => text === 'Look at this'), [['Look at this', '']], 'once, and no longer queued');
  is(words(), '');
});

test('without anything kept a tap warms it, as ever; an agents-api that finds something says so, and the chat shows it', async() => {
  const api = await resting({ waits: false, said: false, queue: [] });

  open.chat.composerPress();
  await settle();
  is([api.sent, words(), api.reads || 0], [['warm'], '', 0], 'and nothing is read of a chat that has nothing');
  await open.done();
  const late = await resting({ waits: false, said: false });
  const { command } = rig.on;

  rig.on.command = (msg) => ({ ...command(msg), kept: msg.cmd === 'warm' });
  open.chat.composerPress();
  await settle();
  is([late.sent, drawn().at(-1), words()], [['warm'], ['Look at this', 'queued'], 'Claude is resting. What was sent here goes with your next message.']);
});

test('taken out of line, or its agent would not start: said, and what was sent stays to be read', async() => {
  const api = await resting();

  api.waits = false;
  api.ended = [{ id: api.line.id, wake: true, conversation: api.id, how: 'taken-out' }];
  api.tell();
  await settle();
  is(words(), 'Taken out of line. What was sent here goes with your next message.');
  is([open.chat.keptLine.value, drawn().at(-1)], [null, ['Look at this', 'queued']]);
  api.ended = [{ id: api.line.id, wake: true, conversation: api.id, how: 'failed', why: 'its workspace is gone' }];
  api.tell();
  await settle();
  is(words(), 'Its workspace is gone. What was sent here goes with your next message.');
});

test('at rest later with something still kept, and one that was delivered while nobody looked', async() => {
  const api = await resting({ waits: false });

  is(words(), 'Claude is resting. What was sent here goes with your next message.');
  // Delivered by another tab's message: this one hears the turn, and the same words said long ago are not it.
  api.deliver();
  await settle();
  is(drawn().map(([text, tag]) => `${ text } ${ tag }`.trim()), ['Before', 'Look at this']);
  await open.done();
  const same = await resting({ waits: false, queue: ['Before'] });

  is(drawn(), [['Before', ''], ['Before', 'queued']]);
  same.queue = [];
  same.state({ phase: 'idle' });
  later(6000);
  await settle(200);
  is(drawn(), [['Before', '']], 'gone from the queue, it is off the log whatever the turns say');
});

test('delivered on a machine so full that the queue still has it: drawn once from then on, and read until it is let go', async() => {
  const api = await resting();

  api.deliver({ slow: true });
  await settle(200);
  is(drawn(), [['Before', ''], ['Look at this', '']], 'however often the queue is read meanwhile');
  await open.done();

  // Let go of without a turn that has it, as when it was taken out by hand.
  const other = await resting();

  other.waits = false;
  other.state({ phase: 'idle' });
  await settle();
  is(drawn().at(-1), ['Look at this', 'queued']);
  const reads = other.reads;

  other.queue = [];
  await settle(200);
  is([drawn(), other.reads > reads], [[['Before', '']], true]);
});

test('the same words, said in the chat long before they were sent to it, do not take them off the log', async() => {
  await resting({ queue: ['Before'] });
  // Any turn that comes has the conversation looked at again.
  rig.sockets.at(-1).say({ kind: 'adapter_state', adapter: 'stream-json', features: ['adapter-at-birth', 'warm'], state: { activeRequests: [], sessionId: 's1', phase: 'gone', resting: true, closedReason: 'rest', kept: true, turns: [{ turnId: 't0', role: 'user', text: 'Before', at: '2026-12-28T10:00:00Z' }, { turnId: 't1', role: 'assistant', text: 'Done, and more.', at: '2026-12-28T10:01:00Z' }] } });
  await settle();
  is(drawn(), [['Before', ''], ['Before', 'queued']]);
});

test('somebody who only reads the chat is told of the place, offered no words of theirs, and nothing is read for them', async() => {
  const api = await resting({ own: false });

  is(words(), '2nd in line. What was sent here goes when there is room.');
  is([drawn(), api.reads || 0], [[['Before', '']], 0]);
  api.waits = false;
  api.tell();
  await settle();
  is(words(), '', 'the chat says that it rests, as ever');
});

test('what is kept is headed "Sent here" in either skin, as it is never the person\'s, and their own "You"', async() => {
  const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
  const pane = /\{\{ (m\.role === 'user' \? .*) \}\}/.exec(read('components/ChatPane.vue'))[1];
  const turn = /const who = computed\((\(\) => \{[\s\S]*?\n\})\);/.exec(read('components/chat/ChatTurn.vue'))[1];
  /* eslint-disable no-new-func */
  const inDrawer = new Function('m', 'isClaude', 'agentName', `return ${ pane };`);
  const onPage = new Function('props', `return (${ turn })();`);
  /* eslint-enable no-new-func */

  await resting({ queue: ['Look at this'] });
  const turns = open.chat.turns.value;

  is(turns.map((m) => inDrawer(m, true, 'Claude')).filter((who) => who !== 'Claude'), ['You', 'Sent here']);
  is(turns.map((m) => onPage({ turn: m, agent: 'Claude' })).filter((who) => who !== 'Claude'), ['You', 'Sent here']);
});

test('a dev-api or an agents-api from before says nothing of it, and the chat is as it was', async() => {
  await resting({ waits: false, said: false });
  is([words(), drawn()], ['', [['Before', '']]]);
  is(calls('readConversationPlace').filter(([, , what]) => what === 'queued').length, 0);
});

test('the words of the sheet, the bell and the tab', () => {
  const line = { kind: 'agent', wake: true, what: 'Second look', place: 2, for: 'room', level: 'busy', mayStartNow: true, mayTakeOut: true };

  is(roomAboutWords(line), 'A message to this chat');
  is(roomAboutWords({ ...line, wake: undefined }), '');
  is(roomEntryAction(line).menu, [{ id: 'take-out', label: 'Take it out of line', description: 'What was sent to it goes with your next message' }]);
  is(roomEntryAction({ ...line, wake: undefined }).menu, [{ id: 'take-out', label: 'Take it out of line' }]);
  is(roomLateWords([line]), 'A message to “Second look” has waited over 30 minutes for room on this Rancher.');
  is(roomLateWords([{ ...line, wake: undefined }]), '“Second look” has waited over 30 minutes for room on this Rancher.');
  is(roomChatTitle(line), 'Waiting for room, 2nd in line');
  is(roomChatTitle({ ...line, place: 1 }), 'Waiting for room, next in line');
  is(roomKeptWords({ line, mine: false }), '2nd in line. What was sent here goes when there is room.');
});
