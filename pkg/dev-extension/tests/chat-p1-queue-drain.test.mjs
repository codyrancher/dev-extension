// Follow-ups queued behind a running turn, for both CLIs: each is sent once, in the order it was queued, and the queue
// drains to empty with no later turn to push it. Before, the flush held a flag until the turn it sent had ended, and
// that turn's own end found the flag still set: with three queued, the third waited for some later turn to end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A process whose stdin lines go to `take(msg, say)`, `say` writing a line to its stdout. */
function fakeProc(take) {
  const proc = new EventEmitter();
  let buf = '';

  proc.pid = 4646;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = new PassThrough();
  proc.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);

      buf = buf.slice(i + 1);
      if (line.trim()) {
        take(JSON.parse(line), (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`));
      }
    }
  });
  proc.kill = () => {
    proc.stdout.end();
    proc.emit('exit', 0, null);
    proc.emit('close', 0, null);
  };
  proc.stdin.on('finish', () => setImmediate(proc.kill));

  return proc;
}

const textOf = (content) => (content || []).map((b) => b.text || '').join('');

/** claude: the start's initialize answered; each message said back, then answered `ms` later. */
function claudeOver(heard, ms) {
  return new ClaudeStreamAdapter({
    id:    'unit-q-claude',
    spawn: () => fakeProc((msg, say) => {
      if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
        return say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
      }
      if (msg.type !== 'user') {
        return;
      }
      heard.push(textOf(msg.message.content));
      say({ ...msg, isReplay: true });
      setTimeout(() => say({ type: 'result', subtype: 'success', is_error: false, result: `FAKE answer to ${ textOf(msg.message.content) }` }), ms);
    }),
  });
}

/** agy: initialize and session/new answered; each session/prompt answered `ms` later. */
function agyOver(heard, ms) {
  return new AgyAcpAdapter({
    id:         'unit-q-agy',
    isLockHeld: () => false,
    spawn:      () => fakeProc((msg, say) => {
      if (msg.method === 'initialize') {
        return say({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      }
      if (msg.method === 'session/new') {
        return say({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'FAKE-agy-q' } });
      }
      if (msg.method === 'session/prompt') {
        heard.push(textOf(msg.params.prompt));
        setTimeout(() => say({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }), ms);
      } else if (msg.id !== undefined) {
        say({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    }),
  });
}

for (const [cli, over] of [['claude', claudeOver], ['agy', agyOver]]) {
  for (let n = 1; n <= 5; n++) {
    test(`${ cli }: ${ n } follow-up${ n > 1 ? 's' : '' } queued behind a turn are each sent once, in order, and the queue drains`, async() => {
      const heard = [];
      const adapter = over(heard, 30);
      const started = [];

      adapter.on('event', (e) => {
        if (e.type === ADAPTER_EVENT_TYPES.TURN_START) {
          started.push(e.turnId);
        }
      });
      await adapter.startSession({});
      const first = adapter.sendTurn('FAKE first');
      const follows = Array.from({ length: n }, (_, i) => `FAKE follow-up ${ i + 1 }`);
      const queued = follows.map((text) => adapter.sendTurn(text));

      assert.deepEqual((await Promise.all(queued)).map((q) => [q.queued, q.position]), follows.map((_, i) => [true, i + 1]));
      await first;
      // Nothing else is sent: the queue empties itself, each one's end sending the next.
      const end = Date.now() + 10_000;

      while ((adapter.state.queuedFollowUps.length || adapter.turnRunning()) && Date.now() < end) {
        await sleep(10);
      }
      await sleep(100);
      assert.deepEqual(heard, ['FAKE first', ...follows], 'each once, in the order queued');
      assert.equal(adapter.state.queuedFollowUps.length, 0);
      assert.equal(adapter.turnRunning(), false);
      assert.equal(new Set(started).size, n + 1, 'a turn started for each');
      assert.deepEqual(adapter.state.turns.filter((t) => t.role === 'user').map((t) => t.text), ['FAKE first', ...follows]);
      assert.ok(adapter.state.turns.filter((t) => t.role === 'assistant').every((t) => t.status === 'completed'), 'each answered');
      await adapter.close();
    });
  }
}

test('a follow-up queued while the flushed one runs goes after it, and one sent once the queue is empty is not held', async() => {
  for (const over of [claudeOver, agyOver]) {
    const heard = [];
    const adapter = over(heard, 40);

    await adapter.startSession({});
    const first = adapter.sendTurn('FAKE one');

    await adapter.sendTurn('FAKE two');
    await first;
    // `two` is running now, sent by the flush: one queued now waits for it, and then goes.
    await sleep(5);
    assert.equal(adapter.turnRunning(), true);
    assert.equal((await adapter.sendTurn('FAKE three')).queued, true);
    const end = Date.now() + 10_000;

    while ((adapter.state.queuedFollowUps.length || adapter.turnRunning()) && Date.now() < end) {
      await sleep(10);
    }
    const four = await adapter.sendTurn('FAKE four');

    assert.equal(four.queued, false, 'nothing running: sent at once');
    assert.deepEqual(heard, ['FAKE one', 'FAKE two', 'FAKE three', 'FAKE four']);
    await adapter.close();
  }
});

test('a flush while a turn runs sends nothing and keeps the queue in its order', async() => {
  for (const over of [claudeOver, agyOver]) {
    const heard = [];
    const adapter = over(heard, 60);

    await adapter.startSession({});
    const first = adapter.sendTurn('FAKE one');

    await adapter.sendTurn('FAKE two');
    await adapter.sendTurn('FAKE three');
    // Asked for with `one` still running, as any caller might: it must not send `two`, which sendTurn would only queue
    // again, behind `three`.
    adapter._scheduleQueueFlush();
    await sleep(5);
    assert.deepEqual(adapter.state.queuedFollowUps.map((q) => q.text), ['FAKE two', 'FAKE three']);
    await first;
    const end = Date.now() + 10_000;

    while ((adapter.state.queuedFollowUps.length || adapter.turnRunning()) && Date.now() < end) {
      await sleep(10);
    }
    assert.deepEqual(heard, ['FAKE one', 'FAKE two', 'FAKE three']);
    await adapter.close();
  }
  // Mutation: send whatever runs - `two` goes behind `three`.
});
