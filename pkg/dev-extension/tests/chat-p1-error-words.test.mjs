// P1, finding 7 of 10012: a CLI that exits at start showed its own stderr ("n2 forced exit") in the red line for half a
// second, then BD-4 with no line. A gone or exited state's `error` is the CLI's stderr or an exit's words, never drawn:
// the status row says ST-6 or ST-9, and the words go to the log. A live error turn's words are claude's own message to
// the person (M6, P1-R3), drawn unless raw (ER-4); a known code is the designer's words (ER-6 to ER-8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  PKG, chatSource, makeRig, read, flush, socketOf, stateFrame, connected,
} from './chat-p1-page-rig.mjs';

const ER4 = (agent) => `Something went wrong reaching ${ agent }. Try again in a moment.`;
// The designer's ER-6 to ER-8 (reviews/p1-plan-design.md), typed here so a change to them is seen.
const CODES = {
  'max-turns':      (agent) => `${ agent } stopped after the most steps one message allows. Send a message to have it go on.`,
  'max-budget':     (agent) => `${ agent } stopped because this conversation reached its spending limit. To go on, use Fork from here, or start a new conversation.`,
  'output-retries': (agent) => `${ agent } could not finish its reply and gave up after trying again. Send a message to try once more.`,
};
/** What can be in `error`: stderr, claude's own words, raw shapes (an id, JSON, a stack, a path), and the adapter's own. */
const WORDS = [
  { text: 'n2 forced exit', drawn: true },
  { text: 'FAKE quota exceeded, try again later.', drawn: true },
  { text: 'Prompt is too long', drawn: true },
  { text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', drawn: false },
  { text: 'Session not found: eb5e0553-1c2d-4e5f-8a9b-0c1d2e3f4a5b', drawn: false },
  { text: 'TypeError: fake.read is not a function\n    at readIt (index.js:1:2)', drawn: false },
  { text: 'Could not read /workspace/fake/session.jsonl', drawn: false },
  { text: 'Claude stream turn failed', drawn: false },
];

/** ChatPane's own computed, run over a state: what its warning box under the transcript says. */
function statusLine(state, agentName) {
  const pane = fs.readFileSync(path.join(PKG, 'components/ChatPane.vue'), 'utf8');
  const at = pane.indexOf('    statusLine() {');

  // eslint-disable-next-line no-new-func
  return new Function(`return function ${ pane.slice(at + 4, pane.indexOf('\n    },', at) + 6) }`)().call({ state, agentName });
}

test('finding 7: a CLI that exits at start never shows its stderr, on its first gone state or after', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [cliName, adapter, agent] of [['claude', 'stream-json', 'Claude'], ['agy', 'acp', 'Antigravity']]) {
    const mod = await makeRig({ adapter, cliName });

    await connected(mod);
    mod.cli.value = cliName;
    // The start's failure: claude's last words on stderr, on the state it leaves gone (_startFailed), before any resting.
    socketOf(mod).say({ ...stateFrame({ phase: 'gone', error: 'n2 forced exit' }), adapter });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error, statusLine(mod.state.value, agent)], ['', '', ''], `${ cliName }: the first gone state`);
    assert.ok(mod.rig.notes.some((n) => String(n[2] || '').includes('n2 forced exit')), `${ cliName }: logged`);
    socketOf(mod).say({ ...stateFrame({ phase: 'gone', resting: true, error: 'n2 forced exit' }), adapter });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], `${ cliName }: then resting`);
    // Its error event, on a gone snapshot.
    socketOf(mod).say({ ...stateFrame({ phase: 'gone' }), adapter });
    socketOf(mod).say({ kind: 'adapter_event', adapter, event: { type: 'error', error: 'n2 forced exit' } });
    await flush();
    assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], `${ cliName }: an error event while gone`);
  }
});

test('a gone state\'s error is never drawn, whatever it is; a live one\'s is a code\'s words, claude\'s own, or ER-4 when raw', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [cliName, adapter, agent] of [['claude', 'stream-json', 'Claude'], ['agy', 'acp', 'Antigravity']]) {
    const mod = await makeRig({ adapter, cliName });

    await connected(mod);
    mod.cli.value = cliName;
    for (const phase of ['idle', 'working', 'question', 'permission', 'login', 'gone']) {
      for (const { text, drawn } of WORDS) {
        for (const code of ['', 'max-turns', 'failed']) {
          const live = CODES[code] ? CODES[code](agent) : (drawn ? text : ER4(agent));
          const line = phase === 'gone' ? '' : live;
          const what = `${ cliName }, ${ phase }, ${ code || 'no code' }: "${ text }"`;

          socketOf(mod).say({ ...stateFrame(), adapter });
          socketOf(mod).say({ ...stateFrame({ phase, error: text, ...(code ? { errorCode: code } : {}) }), adapter });
          await flush();
          assert.equal(mod.error.value, line, `state, ${ what }`);
          assert.equal(mod.state.value.error, line, `state, status row, ${ what }`);
          // The state says the phase, and its event the words again.
          socketOf(mod).say({ ...stateFrame({ phase }), adapter });
          socketOf(mod).say({ kind: 'adapter_event', adapter, event: { type: 'error', error: text, ...(code ? { code } : {}) } });
          await flush();
          assert.equal(mod.error.value, line, `event, ${ what }`);
          assert.equal(mod.state.value.error, line, `event, status row, ${ what }`);
        }
      }
    }
    // Beside a status row that says why, whatever the phase: agy's failed reopen (ST-7), a chat at rest.
    for (const said of [{ phase: 'idle', closedReason: 'resume-failed' }, { phase: 'idle', resting: true }]) {
      socketOf(mod).say({ ...stateFrame({ ...said, error: 'FAKE quota exceeded, try again later.', errorCode: 'max-turns' }), adapter });
      await flush();
      assert.deepEqual([mod.error.value, mod.state.value.error], ['', ''], JSON.stringify(said));
    }
  }
});

test('ER-6 to ER-8: a known code is the designer\'s words; any other code is said as its words are; an event\'s code goes with them', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mod = await makeRig({ adapter: 'stream-json', cliName: 'claude' });

  await connected(mod);
  assert.deepEqual(Object.keys(mod.ADAPTER_CODE_WORDS).sort(), [...Object.keys(CODES), 'in-terminal', 'terminal-not-stopped'].sort(), 'claude\'s RESULT_CODES that end on a limit, and a chat its terminal has (chat-adapter-handoff)');
  for (const [code, words] of Object.entries(CODES)) {
    assert.equal(mod.adapterErrorLine('FAKE claude words', 'Claude', code), words('Claude'), code);
    assert.equal(mod.adapterErrorLine('Session not found: eb5e0553-1c2d-4e5f-8a9b-0c1d2e3f4a5b', 'Claude', code), words('Claude'), `${ code }, raw words`);
  }
  for (const code of ['', 'execution', 'failed', 'constructor', 'toString', 'not-a-code']) {
    assert.equal(mod.adapterErrorLine('FAKE claude words', 'Claude', code), 'FAKE claude words', code || 'none');
    assert.equal(mod.adapterErrorLine('API Error: 529 {"type":"error"}', 'Claude', code), ER4('Claude'), `${ code || 'none' }, raw`);
  }
  assert.equal(mod.adapterErrorLine('', 'Claude', 'max-turns'), '', 'no error, no line, whatever the code');
  assert.equal(mod.adapterErrorLine('Claude stream process exited (code=1, signal=null)', 'Claude', 'max-turns'), '', 'an exit\'s words, whatever the code');
  // P1-R3's replay: claude's max-turns result, on its error event; then an error with no code takes the code away.
  socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'error', error: 'Reached maximum number of turns (1)', code: 'max-turns' } });
  await flush();
  assert.equal(mod.error.value, CODES['max-turns']('Claude'));
  socketOf(mod).say({ kind: 'adapter_event', adapter: 'stream-json', event: { type: 'error', error: 'FAKE later failure' } });
  await flush();
  assert.equal(mod.error.value, 'FAKE later failure', 'the code went with its words');
});

test('the one rule: every road draws an adapter\'s `error` through adapterErrorOf', () => {
  const calls = (source, name) => [...source.matchAll(new RegExp(`\\b${ name }\\(`, 'g'))].length;
  const adapter = read('chat-adapter.ts');

  // projectAdapterState, which a state and an event both go through, and its own definition; and a refused send's ack.
  assert.equal(calls(adapter, 'adapterErrorOf'), 2);
  assert.equal(calls(chatSource, 'adapterErrorOf'), 1);
  assert.equal(calls(adapter, 'adapterErrorLine'), 2, 'its definition, and adapterErrorOf');
  assert.equal(calls(adapter, 'saidByStatusRow'), 2, 'its definition, and adapterErrorOf');
  assert.doesNotMatch(chatSource, /adapterErrorLine|saidByStatusRow/);
  assert.doesNotMatch(chatSource, /error\.value = [^;\n]*(snap|said|src|ev|event|adapterSnapshot)\??\.error\b/, 'no red line set from an adapter\'s words but through it');
});
