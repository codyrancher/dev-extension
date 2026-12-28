// What the claude and Antigravity adapters do alike with their CLI (provider-adapter.mjs CliAdapter): whose output is
// read, what becomes of a queued message whatever ends the turn before it, and of a request the CLI takes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';

const settled = async(turns = 6) => {
  for (let i = 0; i < turns; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** A CLI that keeps every line it is sent and says what the test has it say. `on(msg, cli)` sees each line. */
class FakeCli extends EventEmitter {
  constructor(on) {
    super();
    this.lines = [];
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.stdin = Object.assign(new EventEmitter(), {
      write: (text, done) => {
        const msg = JSON.parse(text);

        this.lines.push(msg);
        queueMicrotask(() => {
          done?.();
          on(msg, this);
        });
      },
      end: () => queueMicrotask(() => this.exit(0)),
    });
  }

  say(...msgs) {
    this.stdout.emit('data', Buffer.from(msgs.map((m) => `${ JSON.stringify(m) }\n`).join('')));
  }

  exit(code, signal = null) {
    this.emit('exit', code, signal);
  }

  kill(signal) {
    this.exit(null, signal);
  }
}

/** Each CLI as the tests drive it: a chat of its own, what its turns are, and how one ends. */
const CLIS = {
  agy: {
    make: (opts) => new AgyAcpAdapter({ sessionId: 's-1', isLockHeld: () => false, ...opts }),
    on:   (msg, cli) => {
      const result = {
        initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } }, 'session/resume': {}, 'session/new': { sessionId: 's-2' }, 'session/close': {},
      }[msg.method];

      result && cli.say({ jsonrpc: '2.0', id: msg.id, result });
    },
    sent: (cli) => cli.lines.filter((m) => m.method === 'session/prompt').map((m) => m.params.prompt.at(-1).text),
    fail: (cli) => cli.say({ jsonrpc: '2.0', id: cli.lines.findLast((m) => m.method === 'session/prompt').id, error: { code: -32000, message: 'FAKE overloaded' } }),
    end:  (cli) => cli.say({ jsonrpc: '2.0', id: cli.lines.findLast((m) => m.method === 'session/prompt').id, result: { stopReason: 'end_turn' } }),
    stop: (cli) => cli.say({ jsonrpc: '2.0', id: cli.lines.findLast((m) => m.method === 'session/prompt').id, error: { code: -32800, message: 'Request cancelled' } }),
    says: (cli, text) => cli.say({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }),
  },
  // A claude from before command_lifecycle, which is given a message only once its turn has ended.
  claude: {
    make: (opts) => new ClaudeStreamAdapter({ sessionId: 's-1', ...opts }),
    on:   (msg, cli) => msg.request?.subtype === 'initialize' && cli.say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } }),
    sent: (cli) => cli.lines.filter((m) => m.type === 'user').map((m) => m.message.content[0].text),
    fail: (cli) => cli.say({ type: 'result', subtype: 'success', is_error: true, result: 'FAKE overloaded' }),
    end:  (cli) => cli.say({ type: 'result', subtype: 'success', result: '' }),
    stop: (cli) => cli.say({ type: 'result', subtype: 'error_during_execution', terminal_reason: 'aborted_streaming' }),
    says: (cli, text) => cli.say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } }),
  },
};

/** A started chat of `name`'s, every CLI it was given in `clis`, newest last. */
async function chat(t, name, opts = {}) {
  const dir = opts.sessionsDir || fs.mkdtempSync(path.join(os.tmpdir(), 'cli-base-'));
  const clis = [];
  const adapter = CLIS[name].make({
    id: 'agent-1', cwd: dir, home: dir, sessionsDir: dir, ...opts, spawn: () => clis[clis.push(new FakeCli(opts.on || CLIS[name].on)) - 1],
  });

  t.after(async() => {
    await adapter.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await adapter.startSession();

  return { ...CLIS[name], adapter, clis, dir, cli: () => clis.at(-1), send: (text) => adapter.sendTurn(text).catch((e) => e) };
}

for (const name of Object.keys(CLIS)) {
  test(`${ name }: what the CLI before a restart still had to say is not the new one's`, async(t) => {
    const c = await chat(t, name);
    const [old] = c.clis;

    old.stdout.emit('data', Buffer.from('{"half":'));
    old.exit(1);
    await settled();
    await c.adapter.startSession();
    old.stdout.emit('data', Buffer.from('"a line"}\n'));
    old.emit('close', 1, null);
    c.send('one');
    await settled();
    c.says(c.cli(), 'heard');
    assert.deepEqual([c.adapter._exited, c.adapter.state.phase, c.adapter.state.turns.at(-1).text], [false, 'working', 'heard']);
  });

  for (const [how, ends] of [['fails', 'fail'], ['is stopped', 'stop']]) {
    test(`${ name }: a queued message goes once the turn before it ${ how }`, async(t) => {
      const c = await chat(t, name);

      c.send('one');
      await settled();
      c.send('two');
      await settled();
      assert.deepEqual([c.sent(c.cli()), c.adapter.state.queuedFollowUps.length], [['one'], 1]);
      ends === 'stop' && await c.adapter.interruptTurn();
      c[ends](c.cli());
      await settled();
      assert.deepEqual([c.sent(c.cli()), c.adapter.state.queuedFollowUps.length, c.adapter.state.phase], [['one', 'two'], 0, 'working']);
    });
  }

  test(`${ name }: a queued message is sent by the CLI started after a crash, before one typed since`, async(t) => {
    const c = await chat(t, name);

    c.send('one');
    await settled();
    c.says(c.cli(), 'on it');
    c.send('two');
    await settled();
    c.cli().exit(1);
    await settled();
    await c.adapter.startSession();
    c.send('three');
    await settled();
    assert.deepEqual([c.clis.length, c.sent(c.cli())], [2, ['two']]);
    c.end(c.cli());
    await settled();
    assert.deepEqual(c.sent(c.cli()), ['two', 'three']);
  });

  test(`${ name }: a queued message outlives agents-api, once`, async(t) => {
    const before = await chat(t, name);

    before.send('one');
    await settled();
    before.send('two');
    await settled();
    const after = await chat(t, name, { sessionsDir: before.dir });

    await settled();
    assert.deepEqual(after.sent(after.cli()), ['two']);
    assert.equal(fs.existsSync(path.join(before.dir, 'agent-1.followups')), false, 'and it is not kept for the one after');
  });

  test(`${ name }: a chat being closed sends nothing it had queued: it is kept for the next start`, async(t) => {
    const c = await chat(t, name);

    c.send('one');
    await settled();
    c.send('two');
    await settled();
    await c.adapter.pause();
    assert.deepEqual([c.sent(c.cli()), c.adapter.state.queuedFollowUps.map((q) => q.text)], [['one'], ['two']]);
  });
}

test('claude: a request it takes back closes its card, and the turn goes on', async(t) => {
  const c = await chat(t, 'claude');
  const events = [];

  c.send('one');
  await settled();
  c.says(c.cli(), 'on it');
  for (const id of ['r-1', 'r-2']) {
    c.cli().say({ type: 'control_request', request_id: id, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'true' } } });
  }
  c.adapter.on('event', (e) => events.push([e.type, e.requestId, e.cancelled]));
  c.cli().say({ type: 'control_cancel_request', request_id: 'r-1' });
  assert.deepEqual([c.adapter.state.phase, c.adapter.state.dialog.requestId], ['permission', 'r-2']);
  c.cli().say({ type: 'control_cancel_request', request_id: 'r-2' }, { type: 'control_cancel_request', request_id: 'r-2' });
  assert.deepEqual([c.adapter.state.phase, c.adapter.state.dialog], ['working', null]);
  assert.deepEqual(events, [['request_resolved', 'r-1', true], ['request_resolved', 'r-2', true]]);
});

const update = (cli, u) => cli.say({ jsonrpc: '2.0', method: 'session/update', params: { update: u } });

test('agy: a word on a call after its turn goes to that turn, and no turn is left working', async(t) => {
  const c = await chat(t, 'agy');

  c.send('one');
  await settled();
  update(c.cli(), { sessionUpdate: 'tool_call', toolCallId: 'c-1', title: 'Run' });
  c.end(c.cli());
  await settled();
  update(c.cli(), { sessionUpdate: 'tool_call_update', toolCallId: 'c-1', status: 'completed', content: { type: 'text', text: 'done' } });
  c.says(c.cli(), 'and one more thing');
  const { turns } = c.adapter.state;

  assert.deepEqual(turns.map((x) => [x.role, x.status, x.toolCalls?.[0]?.rawOutput]), [['user', undefined, undefined], ['assistant', 'completed', 'done'], ['assistant', 'completed', undefined]]);
});

test('agy: a session it loads by saying it again is read turn by turn, each one over', async(t) => {
  const said = (kind, text) => ({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: kind, content: { type: 'text', text } } } });
  const c = await chat(t, 'agy', {
    on(msg, cli) {
      if (msg.method === 'session/load') {
        cli.say(...['a', 'b'].flatMap((x) => [said('user_message_chunk', `ask ${ x }`), said('agent_message_chunk', `answer ${ x }`)]), { jsonrpc: '2.0', id: msg.id, result: {} });
      } else if (msg.method === 'initialize') {
        cli.say({ jsonrpc: '2.0', id: msg.id, result: { agentCapabilities: { loadSession: true } } });
      } else {
        CLIS.agy.on(msg, cli);
      }
    },
  });

  assert.deepEqual(c.adapter.state.turns.map((x) => [x.text, x.status]), [['ask a', undefined], ['answer a', 'completed'], ['ask b', undefined], ['answer b', 'completed']]);
});

test('agy: a message sent while a turn is asked again in a fresh session waits for it', async(t) => {
  let open;
  const c = await chat(t, 'agy', {
    on: (msg, cli) => (msg.method === 'session/new' ? (open = () => CLIS.agy.on(msg, cli)) : CLIS.agy.on(msg, cli)),
  });

  c.send('one');
  await settled();
  c.cli().say({ jsonrpc: '2.0', id: c.cli().lines.findLast((m) => m.method === 'session/prompt').id, error: { code: -32000, message: 'inline media limit exceeded' } });
  await settled();
  const second = await c.send('two');

  assert.equal(second.queued, true);
  open();
  await settled();
  c.end(c.cli());
  await settled();
  assert.deepEqual(c.sent(c.cli()), ['one', 'one', 'two']);
});

test('a machine\'s chat keeps what its CLI was not given yet: what it was given, the CLI there has', async(t) => {
  const machine = { machine: { name: 'box' } };
  const agy = await chat(t, 'agy', machine);

  agy.send('one');
  await settled();
  agy.send('two');
  await settled();
  const kept = (c) => JSON.parse(fs.readFileSync(path.join(c.dir, 'agent-1.followups'), 'utf8')).map((q) => [q.text, !!q.given]);

  assert.deepEqual(kept(agy), [['two', false]]);
  const claude = await chat(t, 'claude', machine);

  claude.send('one');
  await settled();
  claude.send('two');
  await settled();
  assert.deepEqual(kept(claude), [['two', false]]);
  claude.cli().say({ type: 'command_lifecycle', state: 'started', command_uuid: 'other' });
  await settled();
  assert.deepEqual([claude.sent(claude.cli()), kept(claude)], [['one', 'two'], [['two', true]]]);
});
