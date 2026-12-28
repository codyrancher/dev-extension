// One wait has one name (the designer's R23): over a new chat's box, "4th in line. Your message goes when there is room.",
// and each message typed there wore "queued" for the same wait. While the chat has its place, a message has no word of
// its own: not that one, and not "sending", which is what both skins say of a message nothing else is known about. Out
// of line it says "not sent" as before, and started, waiting to be heard, "queued".
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { openChat, rig, settle } from './chat-whole-rig.mjs';
import { heldBadge } from '../chat-state.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const PANE = read('components/ChatPane.vue');
const TURN = read('components/chat/ChatTurn.vue');

/** The drawer's own conditions, from a structured message's badge to "sending", and the time's tone beside it. */
const says = PANE.slice(PANE.indexOf('v-if="look.times || m.failed || m.queued || m.inQueue"'), PANE.indexOf('v-if="m.role === \'summary\'"'));
const WORDS = ['badge', 'not recorded', 'not confirmed yet', 'in its queue', 'sending'];
const conditions = [...says.matchAll(/v-(?:else-)?if="([^"]+)"/g)].map((m) => m[1]).slice(1).filter((c) => !/^m\.failed &&/.test(c));
const run = (expression, m) => {
  // eslint-disable-next-line no-new-func
  return new Function('m', 'heldBadgeOf', `return ${ expression };`)(m, (x) => heldBadge(x, 'Claude'));
};

function inDrawer(m) {
  const at = conditions.findIndex((c) => run(c, m));

  return [at < 0 ? '' : (at === 0 ? heldBadge(m, 'Claude').word : WORDS[at]), run(/:tone="([^"]+)"/.exec(says)[1], m)];
}

/** A workspace page's: ChatTurn's own `badge`, else its own `state`. */
function onPage(turn) {
  const start = TURN.indexOf('const state = computed(');
  const code = TURN.slice(start, TURN.indexOf('\n\n', TURN.indexOf('const badge = computed(', start)));

  // eslint-disable-next-line no-new-func
  return new Function('computed', 'props', 'heldBadge', `${ code }; return badge ? badge.word : state;`)((of) => of(), { turn, agent: 'Claude' }, heldBadge);
}

let chat = null;

afterEach(() => chat?.done());

const ID = 'p-fake-1';
const LINE = { id: 'q-1', kind: 'agent', workspace: 'fake', conversation: ID, place: 4, for: 'room', level: 'full', since: new Date().toISOString(), mine: true };

/** A new chat with a message typed into it, and dev-api's reading of the line handed to it. */
async function typedInLine() {
  const list = (state) => ({ conversations: [{ id: ID, workspace: 'fake', adapter: 'stream-json', state, alive: state !== 'none' }] });
  const reading = (line, ended = []) => rig.room({ level: 'full', line, ended, checkedAt: new Date(Date.now() + 1000).toISOString() });

  chat = await openChat({
    id: ID, source: { adapter: 'stream-json' }, list: list('none'), on: { startInLine: async() => ({ id: ID, started: false, line: LINE }), workspaceStart: async() => ({ state: 'running' }) },
  });
  reading([LINE]);
  await settle();
  chat.chat.draft.value = 'hello';
  await chat.chat.send();
  await settle();

  return { reading, list };
}

const message = () => chat.chat.turns.value.find((t) => t.role === 'user');

test('the conditions read here are the drawer\'s five', () => {
  assert.equal(conditions.length, WORDS.length, conditions.join('\n'));
  assert.deepEqual(inDrawer({ queued: true }), ['sending', 'attention'], 'a terminal\'s message');
  assert.deepEqual(inDrawer({ structured: true, queued: true, held: true }), ['queued', 'muted']);
});

test('in line, a message says nothing of its own in either skin; taken out of line it says it was not sent', async() => {
  const { reading } = await typedInLine();

  assert.equal(chat.chat.chatLine.value.place, 4, 'the status row says where it is');
  assert.equal(message().text, 'hello');
  assert.deepEqual(inDrawer(message()), ['', 'muted']);
  assert.equal(onPage(message()), '');

  reading([], [{ id: LINE.id, conversation: ID, how: 'taken-out' }]);
  await settle();
  assert.equal(chat.chat.chatLine.value, null);
  assert.deepEqual(inDrawer(message()), ['not sent', 'error']);
  assert.equal(onPage(message()), 'not sent');
});

test('started, and not heard yet: the line is gone, so the message says it is queued', async() => {
  const { reading, list } = await typedInLine();

  reading([], [{ id: LINE.id, conversation: ID, how: 'started' }]);
  rig.list = list('working');
  rig.listeners.forEach((hear) => hear(rig.list));
  await settle();
  assert.equal(chat.chat.chatLine.value, null);
  assert.deepEqual(inDrawer(message()), ['queued', 'muted']);
  assert.equal(onPage(message()), 'queued');
});
