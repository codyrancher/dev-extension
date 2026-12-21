// A picture pasted into a machine chat (C8, M=2's finding on 0.3.10037): the page writes it into this pod and puts its
// path in the words, which the machine does not have. A machine chat's `images` (state-api.mjs, machineImages) gives
// the adapter the picture's bytes, which go in the blocks the CLI is sent and nowhere else: the turn the page is sent
// keeps the words, or every state frame would carry a megabyte. A pod chat has no `images` and sends the words alone.
// End to end, through the real agents-api and the transport: tests/machines-a3-chat.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';

const WORDS = 'what is in /workspace/.images/m-proj-a-1/2026-12-21T20-00-00-000Z.png ?';
const PICTURE = { data: Buffer.from('FAKE picture bytes').toString('base64'), mimeType: 'image/png' };

/** A child whose stdin lines are kept, answering `answer(msg, say)` for each. */
function fakeProc(answer) {
  const proc = new EventEmitter();
  const lines = [];
  let buf = '';

  Object.assign(proc, {
    pid: 4848, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), lines,
  });
  proc.kill = () => setImmediate(() => {
    proc.emit('exit', null, 'SIGTERM');
    proc.emit('close', null, 'SIGTERM');
  });
  proc.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buf.slice(0, i));

      buf = buf.slice(i + 1);
      lines.push(msg);
      answer(msg, (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`));
    }
  });

  return proc;
}

/** claude, answering each message `slow` ms after saying it back. */
const claudeProc = (slow = 0) => fakeProc((msg, say) => {
  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {
    say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
  } else if (msg.type === 'user') {
    say({ session_id: 'FAKE-s', ...msg });
    setTimeout(() => {
      say({ type: 'assistant', session_id: 'FAKE-s', message: { role: 'assistant', content: [{ type: 'text', text: 'FAKE reply' }] } });
      say({
        type: 'result', session_id: 'FAKE-s', subtype: 'success', is_error: false, result: 'FAKE reply', stop_reason: 'end_turn', num_turns: 1,
      });
    }, slow);
  }
});

const agyProc = () => fakeProc(({ id, method }, say) => {
  if (method === 'initialize') {
    say({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
  } else if (method === 'session/new') {
    say({ jsonrpc: '2.0', id, result: { sessionId: 'FAKE-agy-1' } });
  } else if (id !== undefined) {
    say({ jsonrpc: '2.0', id, result: method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
  }
});

/** A chat of `cli` with `opts`; `sent()` is the content of every message its CLI was sent. */
async function chat(t, cli, opts = {}) {
  const proc = cli === 'claude' ? claudeProc(opts.slow) : agyProc();

  t.proc = proc;
  const Adapter = cli === 'claude' ? ClaudeStreamAdapter : AgyAcpAdapter;
  const adapter = new Adapter({
    id: 'm-proj-a-1', exitGraceMs: 30, killGraceMs: 30, isLockHeld: () => false, ...opts, spawn: () => proc,
  });

  t.after(() => adapter.close().catch(() => {}));
  await adapter.startSession({});

  return {
    adapter,
    sent: () => (cli === 'claude'
      ? proc.lines.filter((l) => l.type === 'user').map((l) => l.message.content)
      : proc.lines.filter((l) => l.method === 'session/prompt').map((l) => l.params.prompt)),
  };
}

const IMAGE_BLOCK = {
  claude: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PICTURE.data } },
  agy:    { type: 'image', data: PICTURE.data, mimeType: 'image/png' },
};

for (const cli of ['claude', 'agy']) {
  test(`${ cli } on a machine: the picture's bytes go in the blocks the CLI is sent, after the words, and nowhere in the state`, async(t) => {
    const asked = [];
    const c = await chat(t, cli, { machine: true, images: (text) => asked.push(text) && [PICTURE] });

    await c.adapter.sendTurn(WORDS);
    assert.deepEqual(asked, [WORDS]);
    assert.deepEqual(c.sent(), [[{ type: 'text', text: WORDS }, IMAGE_BLOCK[cli]]]);
    assert.deepEqual(c.adapter.state.turns.filter((turn) => turn.role === 'user').map((turn) => [turn.text, turn.attachments]), [[WORDS, []]]);
    assert.ok(!JSON.stringify(c.adapter.state).includes(PICTURE.data), 'no byte of it in what the page is sent');
    // Mutations: images not asked; its bytes put in the turn's attachments.
  });

  test(`${ cli } on a machine: a picture that cannot go stops the message in its words, before anything is sent or drawn`, async(t) => {
    const c = await chat(t, cli, { machine: true, images: () => { throw new Error('FAKE.png is no longer here: attach it again.'); } });

    await assert.rejects(() => c.adapter.sendTurn(WORDS), /FAKE\.png is no longer here: attach it again\./);
    assert.deepEqual(c.sent(), []);
    assert.deepEqual(c.adapter.state.turns, []);
  });

  test(`${ cli } on a machine: what its transport still holds is the state's machineHeld, which the page draws as waiting (C8)`, async(t) => {
    const c = await chat(t, cli, { machine: true });

    assert.equal(c.adapter.state.machineHeld, undefined);
    t.proc.emit('held', ['FAKE held']);
    assert.deepEqual(c.adapter.snapshot().machineHeld, ['FAKE held']);
    t.proc.emit('held', []);
    assert.deepEqual(c.adapter.snapshot().machineHeld, []);
    // Mutation: the adapter not listening.
  });

  test(`${ cli } in the pod: a path in the words stays words, as before`, async(t) => {
    const c = await chat(t, cli);

    await c.adapter.sendTurn(WORDS);
    assert.deepEqual(c.sent(), [[{ type: 'text', text: WORDS }]]);
  });
}

test('claude on a machine: a message queued behind a running turn is sent with its picture when its turn comes', async(t) => {
  const c = await chat(t, 'claude', { machine: true, slow: 150, images: (text) => (/png/.test(text) ? [PICTURE] : []) });
  const first = c.adapter.sendTurn('first');

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await c.adapter.sendTurn(WORDS)).queued, true);
  assert.ok(!JSON.stringify(c.adapter.state).includes(PICTURE.data), 'not in the queue the page is sent');
  await first;
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(c.sent(), [[{ type: 'text', text: 'first' }], [{ type: 'text', text: WORDS }, IMAGE_BLOCK.claude]]);
  assert.ok(!JSON.stringify(c.adapter.state).includes(PICTURE.data));
});
