// A machine chat whose claude is not signed in on the machine (C3, M=2's finding on 0.3.10037): the turn ends with the
// code `signed-out` and none of the CLI's own words in it, and the machine is told, so its line says it once; a turn
// that goes through tells the machine claude is signed in again. A pod chat keeps the CLI's words, as before.
// The lines are claude's own, captured 2026-12-21 from a claude with an empty scratch home (no credential).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';

const SAID = 'Not logged in · Please run /login';

/** A claude the test speaks for: initialize answered, and each message answered with `out.error` while `out.now` is true. */
function fakeClaude(out) {
  const proc = new EventEmitter();
  let buf = '';
  const say = (o) => proc.stdout.write(`${ JSON.stringify({ session_id: 'FAKE-s', ...o }) }\n`);

  proc.pid = 4848;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = new PassThrough();
  proc.kill = () => setImmediate(() => {
    proc.emit('exit', null, 'SIGTERM');
    proc.emit('close', null, 'SIGTERM');
  });
  proc.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buf.slice(0, i));

      buf = buf.slice(i + 1);
      if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
        say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
      } else if (msg.type === 'user') {
        say(msg);
        if (out.now) {
          say({
            type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: SAID }] }, error: 'authentication_failed', is_api_error_message: true, api_error: out.error,
          });
          say({
            type: 'result', subtype: 'success', is_error: true, result: SAID, api_error: out.error, terminal_reason: 'api_error', stop_reason: 'stop_sequence', num_turns: 1,
          });
        } else {
          say({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE reply' }] } });
          say({
            type: 'result', subtype: 'success', is_error: false, result: 'FAKE reply', stop_reason: 'end_turn', num_turns: 1,
          });
        }
      }
    }
  });

  return proc;
}

function chat(opts, error = 'no_credential') {
  const out = { now: true, error };
  const errors = [];
  const adapter = new ClaudeStreamAdapter({
    id: 'unit-c3', exitGraceMs: 30, killGraceMs: 30, ...opts, spawn: () => fakeClaude(out),
  });

  adapter.on('event', (e) => e.type === ADAPTER_EVENT_TYPES.ERROR && errors.push(e));

  return { adapter, out, errors };
}

const lastTurn = (adapter) => adapter.state.turns.findLast((t) => t.role === 'assistant');

test('a machine chat signed out on the machine: the turn ends signed-out with none of the CLI\'s words, and the machine is told; a turn that goes through tells it again', async() => {
  const told = [];
  const c = chat({ machine: true, signedIn: (yes) => told.push(yes) });

  await c.adapter.startSession({});
  await assert.rejects(() => c.adapter.sendTurn('FAKE hello'));
  assert.deepEqual(c.errors.map((e) => e.code), ['signed-out']);
  assert.equal(c.adapter.state.errorCode, 'signed-out');
  assert.deepEqual([lastTurn(c.adapter).status, lastTurn(c.adapter).text], ['error', ''], 'the machine\'s line says it, not the turn');
  assert.deepEqual(told, [false]);

  // Signed in on the machine (claude, then /login, in a terminal there): the next turn goes through.
  c.out.now = false;
  assert.equal((await c.adapter.sendTurn('FAKE again')).stopReason, 'end_turn');
  assert.equal(lastTurn(c.adapter).text, 'FAKE reply');
  assert.deepEqual(told, [false, true]);
  await c.adapter.close();
  // Mutations: the code not mapped - `failed`; the words kept on a machine - in the turn; the machine not told.
});

test('a pod chat signed out keeps the CLI\'s words in its turn, with the same code, and has no machine to tell', async() => {
  const c = chat({});

  await c.adapter.startSession({});
  await assert.rejects(() => c.adapter.sendTurn('FAKE hello'));
  assert.deepEqual(c.errors.map((e) => [e.code, e.error]), [['signed-out', SAID]]);
  assert.equal(lastTurn(c.adapter).text, SAID);
  await c.adapter.close();
  // Mutation: the words dropped for every chat - this turn is empty.
});

test('an error that is not a sign-in tells the machine nothing: a rate limit is no word on it either way', async() => {
  const told = [];
  // The same turn, ended as another API error is: an error result whose `api_error` is not no_credential.
  const c = chat({ machine: true, signedIn: (yes) => told.push(yes) }, 'rate_limit');

  await c.adapter.startSession({});
  await assert.rejects(() => c.adapter.sendTurn('FAKE hello'));
  assert.deepEqual(c.errors.map((e) => e.code), ['failed']);
  assert.deepEqual(told, []);
  await c.adapter.close();
  // Mutation: every result telling the machine - an error says signed in.
});
