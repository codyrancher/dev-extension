// P1, C6 (B-1, causes 1 and 2): a send never waits on a tmux pane. The trace's own case - a resting structured
// conversation opened from the listing and sent to before the socket's first frame - goes on the socket once it says
// where the conversation is; a send whose road nobody has said yet is held until somebody does; and the rail's send
// never starts a pane, or waits a minute for one, for a structured conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  PKG, chatSource, fnOf, makeRig, flush, socketOf, turnsOf, tmuxRequests, typed,
} from './chat-p1-page-rig.mjs';

const ID = 'conv-fake-1';
const conversationsSource = fs.readFileSync(path.join(PKG, 'conversations.ts'), 'utf8');
const restFrame = (adapter) => ({ kind: 'adapter_state', id: ID, features: ['adapter-at-birth', 'warm'], state: { id: ID, adapter, phase: 'gone', resting: true, closedReason: 'rest', turns: [] } });
/** What the pane's road asks of agents-api: a read for the pane being ready, a start, a type. */
const paneRoad = (mod) => mod.rig.requests.filter((r) => r[0] === 'start' || r[0] === 'ready' || r[0] === 'type' || (r[0] === 'read' && r[2] === 'ready'));

test('the trace replayed: a listed resting stream-json chat, Send at 0 ms, the first state at 227 ms: one send_turn after it, no pane', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const listing = { conversations: [{ id: ID, owner: 'fake-owner', adapter: 'stream-json', resting: true }] };
  const mod = await makeRig({ adapter: '', cliName: 'claude', listing });

  mod.begin();
  await typed(mod, 'the cold message');
  assert.deepEqual(turnsOf(mod), [], 'held: the socket has not said where the conversation is');
  assert.deepEqual(paneRoad(mod), []);
  assert.deepEqual(mod.rig.calls.filter((c) => c[0] === 'taskDone'), [], 'nothing is done yet');
  t.mock.timers.tick(227);
  socketOf(mod).open();
  socketOf(mod).say(restFrame('stream-json'));
  await flush();
  assert.deepEqual(turnsOf(mod), ['the cold message'], 'sent once, on the socket, after the first frame');
  assert.deepEqual(paneRoad(mod), [], 'no read for ready, no /start, no /type');
  assert.deepEqual(tmuxRequests(mod), []);
  assert.deepEqual(mod.rig.calls.filter((c) => c[0] === 'taskDone'), [['taskDone', 'replied']], 'replied once, on its ack, and by no step of the pane\'s road');
});

test('the same with the socket refused for 3 s: held, then sent once on the open', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const listing = { conversations: [{ id: ID, owner: 'fake-owner', adapter: 'stream-json', resting: true }] };
  const mod = await makeRig({ adapter: '', cliName: 'claude', listing });

  mod.begin();
  await typed(mod, 'through a refusal');
  socketOf(mod).drop(1006);
  await flush();
  t.mock.timers.tick(1_000);
  socketOf(mod).drop(1006);
  await flush();
  t.mock.timers.tick(2_000);
  assert.deepEqual(turnsOf(mod), []);
  assert.deepEqual(paneRoad(mod), [], 'a socket that will not open is no reason to take the pane\'s road');
  t.mock.timers.tick(5_000);
  socketOf(mod).open();
  socketOf(mod).say(restFrame('stream-json'));
  await flush();
  assert.deepEqual(turnsOf(mod), ['through a refusal'], 'once');
  assert.deepEqual(paneRoad(mod), []);
});

test('the road unknown (no host adapter, listing not heard, no launch): Send holds, and the first frame says which road', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const structured = await makeRig({ adapter: '', cliName: 'claude' });

  structured.begin();
  structured.draft.value = 'which road';
  const sent = structured.send();

  await flush();
  assert.equal(structured.roadWait.value, true, 'waiting to learn the road');
  assert.equal(structured.connecting.value, true, 'said as connecting (ST-1)');
  assert.deepEqual(paneRoad(structured), [], 'not the pane\'s road by default');
  socketOf(structured).open();
  socketOf(structured).say({ kind: 'adapter_state', id: ID, state: { id: ID, adapter: 'stream-json', phase: 'idle', activeRequests: [], turns: [] } });
  await sent;
  await flush();
  assert.deepEqual(turnsOf(structured), ['which road'], 'an adapter_state: on the socket');
  assert.deepEqual(paneRoad(structured), []);
  assert.equal(structured.roadWait.value, false);

  const tmux = await makeRig({ adapter: '', cliName: 'claude' });

  tmux.begin();
  tmux.draft.value = 'a pane after all';
  const typedIn = tmux.send();

  await flush();
  assert.deepEqual(tmux.rig.requests.filter((r) => r[0] === 'type'), [], 'nothing typed before the road is known');
  socketOf(tmux).open();
  socketOf(tmux).say({ kind: 'same', asked: 0 });
  await typedIn;
  await flush();
  assert.deepEqual(tmux.rig.requests.filter((r) => r[0] === 'type').map((r) => r[2]), ['a pane after all'], 'a read frame: typed into the pane, by /type');
  assert.deepEqual(turnsOf(tmux), []);
});

test('the road is known without waiting: the host\'s adapter, a launch from this tab, or the listing row', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const launched = await makeRig({ adapter: '', cliName: 'claude', launch: { cli: 'claude', adapter: 'stream-json' } });

  launched.begin();
  await typed(launched, 'made here');
  assert.equal(launched.roadWait.value, false);
  assert.deepEqual(launched.pending.value.map((p) => [p.structured, p.held]), [[true, true]], 'structured at birth, from the launch');

  const listedTmux = await makeRig({ adapter: '', cliName: 'claude', listing: { conversations: [{ id: ID, owner: 'fake-owner' }] } });

  listedTmux.begin();
  await typed(listedTmux, 'an old row');
  assert.equal(listedTmux.roadWait.value, false, 'a listed row with no adapter is a pane\'s');
  assert.deepEqual(listedTmux.rig.requests.filter((r) => r[0] === 'type').map((r) => r[2]), ['an old row']);

  const hostTmux = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  hostTmux.begin();
  await typed(hostTmux, 'the sign-in');
  assert.equal(hostTmux.roadWait.value, false);
  assert.deepEqual(hostTmux.rig.requests.filter((r) => r[0] === 'type').map((r) => r[2]), ['the sign-in']);
});

test('a socket that cannot be had takes the pane\'s road at once, as ever, and a 400 refusal releases a waiting send', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const away = await makeRig({ adapter: '', cliName: 'claude' });

  away.rig.hidden = true;
  await typed(away, 'no push here');
  assert.equal(away.roadWait.value, false);
  assert.deepEqual(away.rig.requests.filter((r) => r[0] === 'type').map((r) => r[2]), ['no push here']);

  const refused = await makeRig({ adapter: '', cliName: 'claude' });

  refused.begin();
  refused.draft.value = 'after a refusal';
  const going = refused.send();

  await flush();
  socketOf(refused).say({ kind: 'refused', status: 400 });
  socketOf(refused).drop(1008);
  await going;
  await flush();
  assert.equal(refused.roadWait.value, false);
  assert.deepEqual(refused.rig.requests.filter((r) => r[0] === 'type').map((r) => r[2]), ['after a refusal'], 'never released would hang the box');
});

test('askPush on a structured socket resolves on the adapter_state that carries its `asked`, at once', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.begin();
  socketOf(mod).open();
  let done = false;
  const asking = mod.askPush().then(() => {
    done = true;
  });
  const ask = mod.rig.frames.find((f) => f.ask);

  socketOf(mod).say({ kind: 'adapter_state', id: ID, asked: ask.ask, state: { id: ID, adapter: 'acp', phase: 'idle', activeRequests: [], turns: [] } });
  await flush();
  assert.equal(done, true, 'not the 10 s wait');
  await asking;
});

test('poll on a structured chat asks nothing over its socket: what it says it pushes', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig();

  mod.begin();
  socketOf(mod).open();
  socketOf(mod).say({ kind: 'adapter_state', id: ID, state: { id: ID, adapter: 'acp', phase: 'idle', activeRequests: [], turns: [] } });
  await flush();
  mod.rig.frames.length = 0;
  await mod.poll();
  assert.deepEqual(mod.rig.frames, [], 'no ask to wait out');

  const tmux = await makeRig({ adapter: 'tmux', cliName: 'claude' });

  tmux.begin();
  socketOf(tmux).open();
  const asking = tmux.poll();

  assert.equal(tmux.rig.frames.filter((f) => f.ask).length, 1, 'a pane\'s chat still asks');
  socketOf(tmux).say({ kind: 'same', asked: tmux.rig.frames.find((f) => f.ask).ask });
  await asking;
});

/** conversations.ts's sendToPane, sliced, with the listing given and every dev-api call recorded. */
async function sendRig(listing, said) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-b1-'));
  const file = path.join(dir, 'send.ts');
  const lineOf = (head) => {
    const start = conversationsSource.indexOf(head);

    assert.ok(start >= 0, head);

    return conversationsSource.slice(start, conversationsSource.indexOf(';\n', start) + 2);
  };

  fs.writeFileSync(file, [
    'export const calls: any[] = [];',
    `const conversationsHeard: any = { answer: ${ JSON.stringify(listing) } };`,
    lineOf('const ADAPTERS'),
    lineOf('const adapterOf'),
    `const typeIntoConversation = async(id: string, text: string) => { calls.push(['type', id, text]); return ${ JSON.stringify(said) }; };`,
    'const conversationProject = (id: string) => (id.startsWith("p-") ? "fake-ws" : "");',
    'const startConversationPane = async(id: string) => { calls.push(["start", id]); };',
    'const conversationReady = async(id: string) => { calls.push(["ready", id]); };',
    conversationsSource.slice(conversationsSource.indexOf('const SEND_FAILURE'), conversationsSource.indexOf('\n};\n', conversationsSource.indexOf('const SEND_FAILURE')) + 4),
    fnOf(conversationsSource, 'function structuredRow('),
    fnOf(conversationsSource, 'export async function sendToPane('),
  ].join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('sendToPane to a structured row answered NOPANE starts no pane, reads for no ready, and throws at once', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const structured = await sendRig({ conversations: [{ id: 'p-fake-1', adapter: 'acp' }] }, 'NOPANE');

  await assert.rejects(structured.sendToPane('p-fake-1', 'Go.'), /That conversation isn't running/);
  assert.deepEqual(structured.calls, [['type', 'p-fake-1', 'Go.']], 'no /start, no read?what=ready');

  const pane = await sendRig({ conversations: [{ id: 'p-fake-1', adapter: 'tmux' }] }, 'NOPANE');

  await assert.rejects(pane.sendToPane('p-fake-1', 'Go.'));
  assert.deepEqual(pane.calls.map((c) => c[0]), ['type', 'start', 'ready', 'type'], 'a pane\'s conversation is started and typed into again, as before');
});

test('the send\'s road is chosen by isStructuredConversation, after the road is known, never by adapterMode alone', () => {
  const send = chatSource.slice(chatSource.indexOf('  async function send('), chatSource.indexOf('\n  }\n', chatSource.indexOf('  async function send(')));

  assert.ok(send.indexOf('await roadKnown();') >= 0 && send.indexOf('await roadKnown();') < send.indexOf('const onSocket ='), 'the road is waited for before it is chosen');
  assert.match(send, /const onSocket = inLine \|\| \(typeof isStructuredConversation === 'function' && isStructuredConversation\(\)\);/);
});
