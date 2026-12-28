// P1-B3, the page's side (N=2 on c6c71bcd55): a conversation made before P1 and never started has no flag and no adapter
// in its row, so its first send took the pane's road: a start, which agents-api ran structured by the setting, then a
// wait for a tmux pane that never came, and the message never went. dev-api's start answers what it ran (`adapter`); a
// structured answer moves the message, and the chat, to the socket, and no pane is waited for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  read, fnOf, makeRig, flush, socketOf, stateFrame, turnsOf,
} from './chat-p1-page-rig.mjs';

const ID = 'conv-fake-1';
/** As the listing has it: made, never run, so no adapter (state `none`). */
const NEVER_RUN = { conversations: [{ id: ID, cli: 'claude', owner: 'fake-owner', state: 'none' }] };
const paneCalls = (mod) => mod.rig.requests.filter((r) => ['start', 'ready', 'type', 'keys'].includes(r[0])).map((r) => r[0]);

/** A tmux-looking claude chat, never run: nothing says what it runs until its start does. */
async function neverRun(t, started) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: '', cliName: 'claude', listing: NEVER_RUN });

  mod.rig.started = started;
  mod.attached.value = false;
  assert.equal(mod.structured.value, false, 'nothing says structured before the start');

  return mod;
}

test('P1-B3: a first send whose start ran structured goes on the socket, opened for what runs, and never waits on a pane', { timeout: 30_000 }, async(t) => {
  const mod = await neverRun(t, 'stream-json');
  const before = mod.rig.sockets.length;

  mod.draft.value = 'first words';
  await mod.send();
  await flush();
  assert.deepEqual(paneCalls(mod), ['start'], 'started once; no wait for a pane, nothing typed');
  assert.equal(mod.structured.value, true, 'the road of what runs');
  assert.deepEqual(mod.pending.value.map((p) => [p.text, p.structured, p.held]), [['first words', true, true]], 'held for the socket, drawn at once');
  assert.deepEqual([mod.error.value, mod.draft.value], ['', '']);
  assert.ok(mod.rig.sockets.length > before, 'a socket opened for it');
  assert.match(socketOf(mod).url, /[?&]adapter=stream-json\b/, 'asking for what runs');
  socketOf(mod).open();
  socketOf(mod).say({ ...stateFrame({ phase: 'idle' }), adapter: 'stream-json' });
  await flush();
  assert.deepEqual(turnsOf(mod), ['first words'], 'sent on the socket');
  // The next message goes straight there: no second start.
  mod.draft.value = 'second words';
  await mod.send();
  await flush();
  assert.deepEqual(turnsOf(mod), ['first words', 'second words']);
  assert.deepEqual(paneCalls(mod), ['start']);
});

test('P1-B3: a socket already open on the pane\'s read is closed, and the message goes on one opened for what runs', { timeout: 30_000 }, async(t) => {
  const mod = await neverRun(t, 'stream-json');

  mod.begin();
  const paneSocket = socketOf(mod);

  paneSocket.open();
  assert.doesNotMatch(paneSocket.url, /[?&]adapter=/, 'opened on the pane\'s read');
  mod.draft.value = 'first words';
  const going = mod.send();

  // The read before the send asks the open socket, which answers on the clock here.
  for (let i = 0; i < 20 && mod.rig.sockets.at(-1) === paneSocket; i++) {
    t.mock.timers.tick(1000);
    await flush();
  }
  await going;
  assert.notEqual(socketOf(mod), paneSocket, 'a new socket');
  assert.equal(paneSocket.readyState, 3, 'the pane\'s closed');
  assert.match(socketOf(mod).url, /[?&]adapter=stream-json\b/);
  socketOf(mod).open();
  socketOf(mod).say({ ...stateFrame({ phase: 'idle' }), adapter: 'stream-json' });
  await flush();
  assert.deepEqual(turnsOf(mod), ['first words']);
  assert.equal(mod.rig.frames.filter((f) => f.cmd === 'send_turn').length, 1, 'once');
});

test('P1-B3: an agy chat started as acp, and a slash command as the first send, take the socket too', { timeout: 30_000 }, async(t) => {
  const mod = await neverRun(t, 'acp');

  mod.cli.value = 'agy';
  mod.draft.value = '/compact';
  await mod.send();
  await flush();
  assert.deepEqual(paneCalls(mod), ['start']);
  assert.deepEqual(mod.pending.value.map((p) => [p.text, p.structured, p.held]), [['/compact', true, true]], 'a command is held as an entry, never dropped');
  assert.match(socketOf(mod).url, /[?&]adapter=acp\b/);
});

test('P1-B3: a start that ran tmux, or that does not say, keeps the pane\'s road: it is waited for, and typed into', { timeout: 30_000 }, async(t) => {
  for (const started of ['tmux', '']) {
    const mod = await neverRun(t, started);

    mod.draft.value = 'first words';
    const going = mod.send();

    // The pane's road waits on the clock (the start's settle, the ready), which the test moves.
    for (let i = 0; i < 20; i++) {
      t.mock.timers.tick(2000);
      await flush();
    }
    await going;
    assert.deepEqual(paneCalls(mod).slice(0, 3), ['start', 'ready', 'type'], `${ started || 'no answer' }: the pane's road`);
    assert.equal(mod.structured.value, false);
    t.mock.timers.reset();
  }
});

test('P1-B3: ownAdapter takes what a start ran only where the row names nothing, and the socket asks for it', { timeout: 30_000 }, () => {
  const chat = read('chat-conversation.ts');
  const own = chat.slice(chat.indexOf('  function ownAdapter('), chat.indexOf('\n  }\n', chat.indexOf('  function ownAdapter(')) + 4);
  // eslint-disable-next-line no-new-func
  const ownAdapter = (heard, started, launch = null) => new Function('heardList', 'startedAdapter', 'conversationLaunch', `${ own.replace(/: string/g, '').replace(/\(c: any\)/g, '(c)') }; return ownAdapter;`)(
    { value: heard }, () => started, () => launch,
  )(ID);

  assert.equal(ownAdapter(NEVER_RUN, 'stream-json'), 'stream-json', 'a row that names nothing');
  assert.equal(ownAdapter({ conversations: [{ id: ID, adapter: 'acp' }] }, 'stream-json'), 'acp', 'the row\'s flag first');
  assert.equal(ownAdapter(null, 'stream-json'), 'stream-json', 'no row');
  assert.equal(ownAdapter(null, 'stream-json', { adapter: 'acp' }), 'acp', 'the launch first');
  assert.equal(ownAdapter(NEVER_RUN, ''), '', 'nothing said');
});

test('P1-B3: conversations.ts keeps what dev-api\'s start answered it ran, for that conversation, and only a known runtime', { timeout: 30_000 }, async() => {
  const conv = read('conversations.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-b3-'));
  const answers = [];

  fs.writeFileSync(path.join(dir, 'start.ts'), [
    'const ADAPTERS = ["tmux", "acp", "stream-json"];',
    fnOf(conv, 'const adapterOf = '),
    'export const asked: any[] = [];',
    'export let answer: any = {};',
    'export function answerWith(a: any) { answer = a; }',
    'const conversationPath = (id: string, rest = "") => `/conversations/${ id }${ rest }`;',
    'const conversationApi = async(p: string, o: any) => { asked.push([p, o.method, JSON.parse(o.body)]); return answer; };',
    conv.slice(conv.indexOf('const startedAs = '), conv.indexOf('\n', conv.indexOf('const startedAs = ')) + 1),
    fnOf(conv, 'export function startedAdapter('),
    'export const noted: any[] = [];',
    'const noteChatStart = (id: string, a: any) => { noted.push([id, a]); };',
    fnOf(conv, 'export async function startInLine('),
    fnOf(conv, 'export async function startConversationPane('),
  ].join('\n'));
  try {
    const m = await import(pathToFileURL(path.join(dir, 'start.ts')).href);

    for (const [answer, ran] of [[{ id: ID, started: true, adapter: 'stream-json' }, 'stream-json'], [{ id: 'conv-fake-2', started: true }, ''], [{ adapter: 'something' }, '']]) {
      m.answerWith(answer);
      answers.push([await m.startConversationPane(answer.id || 'conv-fake-3', { cli: 'claude' }), ran]);
    }
    assert.deepEqual(answers.map(([got]) => got), answers.map(([, want]) => want));
    assert.deepEqual([m.startedAdapter(ID), m.startedAdapter('conv-fake-2'), m.startedAdapter('conv-fake-3')], ['stream-json', '', '']);
    assert.deepEqual(m.asked[0], [`/conversations/${ ID }/start`, 'POST', { cli: 'claude' }]);
    assert.deepEqual(m.noted[0], [ID, { id: ID, started: true, adapter: 'stream-json' }], 'and whether it waits in line is told to chat-line.ts');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
