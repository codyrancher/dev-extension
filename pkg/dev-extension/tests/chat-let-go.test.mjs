// What a chat keeps when its CLI, or agents-api, goes at a bad moment: each message goes once and in order, nothing
// it was told is lost, and no CLI is left running. The machine transport here is the real one, its machine a folder.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeTranscriptPath } from '../seed/agent/adapter-history.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { claudeStreamConnected } from '../seed/agent/claude-stream-connection.mjs';
import { ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'let-go-'));
const folder = () => fs.mkdtempSync(path.join(root, 'chat-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The CLIs on the test's machine and what feeds them, and the sessions to it, ended whatever a test did with them. */
const holders = new Set();
const sessions = new Set();

/** The connection gone, with all that a session ran: `tail` left behind by its shell would hold its pipe, and this file, open. */
const cutOff = (kids) => kids.forEach((kid) => {
  try {
    process.kill(-kid.pid, 'SIGKILL');
  } catch {
    // Over already.
  }
});

after(() => {
  sessions.forEach(cutOff);
  for (const file of [...holders].flatMap((dir) => [`${ dir }/tpid`, `${ dir }/pid`]).filter((name) => fs.existsSync(name))) {
    try {
      process.kill(Number(fs.readFileSync(file, 'utf8')) || NaN);
    } catch {
      // Gone already.
    }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

async function until(check, what) {
  for (const end = Date.now() + 20_000; Date.now() < end; await sleep(20)) {
    if (await check()) {
      return;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

/** A CLI in this process: `on(msg, cli)` sees each line it is sent, `ending(cli)` its stdin closed. */
class Cli extends EventEmitter {
  constructor(on, ending = (cli) => cli.exit(0)) {
    super();
    this.up = true;
    this.got = [];
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.stdin = Object.assign(new EventEmitter(), {
      write: (text, done) => queueMicrotask(() => {
        const msg = JSON.parse(text);

        msg.type === 'user' && this.got.push(msg.message.content[0].text);
        done?.();
        this.up && on(msg, this);
      }),
      end: () => queueMicrotask(() => ending(this)),
    });
  }

  say(...msgs) {
    this.up && this.stdout.emit('data', Buffer.from(msgs.map((m) => `${ JSON.stringify(m) }\n`).join('')));
  }

  exit(code, signal = null) {
    this.up && this.emit('exit', code, signal, this.up = false);
  }

  kill(signal) {
    this.exit(null, signal);
  }
}

const up = (msg, cli) => msg.request?.subtype === 'initialize' && cli.say({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });
const reads = (msg) => [{ type: 'command_lifecycle', command_uuid: msg.uuid, state: 'started' }, { type: 'user', uuid: msg.uuid, isReplay: true, message: msg.message }];
const agy = (msg, cli) => {
  const result = { initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } }, 'session/resume': {}, 'session/close': {} }[msg.method];

  result && cli.say({ jsonrpc: '2.0', id: msg.id, result });
};
const kept = (dir) => (fs.existsSync(`${ dir }/agent-1.followups`) ? JSON.parse(fs.readFileSync(`${ dir }/agent-1.followups`, 'utf8')).map((q) => q.text) : []);
const queued = (chat) => chat.state.queuedFollowUps.map((q) => q.text);
const optsOf = (dir, spawn) => ({
  id: 'agent-1', sessionId: 's-1', cwd: dir, home: dir, sessionsDir: dir, isLockHeld: () => false, spawn,
});

test('a queued message claude reads while agents-api lets it go is not kept for the next one', async() => {
  const dir = folder();
  let later;
  const chat = new ClaudeStreamAdapter(optsOf(dir, () => new Cli((msg, cli) => {
    up(msg, cli);
    if (msg.type === 'user') {
      msg.message.content[0].text === 'first' ? cli.say(...reads(msg)) : (later = msg);
    }
  }, (cli) => {
    cli.say(...reads(later));
    cli.exit(0);
  })));

  await chat.startSession();
  chat.sendTurn('first').catch(() => {});
  await sleep(5);
  await chat.sendTurn('second');
  assert.deepEqual(kept(dir), ['second']);
  await sleep(5);
  await chat.close();
  assert.deepEqual(kept(dir), []);
});

test('a queued message sent to a claude that goes before reading it is kept for the next one', async() => {
  const dir = folder();

  fs.writeFileSync(`${ dir }/agent-1.followups`, JSON.stringify([{ text: 'one', queuedAt: Date.now() }]));
  const clis = [];
  const chat = new ClaudeStreamAdapter(optsOf(dir, () => clis[clis.push(new Cli(up)) - 1]));

  await chat.startSession();
  await until(() => clis[0].got.length, 'the message to be sent');
  assert.deepEqual(kept(dir), []);
  await chat.close();
  assert.deepEqual([queued(chat), kept(dir)], [['one'], ['one']]);
});

test('a queued message claude exits twice before taking stays first in the queue; one agy cannot be written does too, and nothing spins', async() => {
  for (const [Adapter, on] of [
    [ClaudeStreamAdapter, (msg, cli) => (msg.type === 'user' ? cli.exit(1) : up(msg, cli))],
    [AgyAcpAdapter, agy],
  ]) {
    const dir = folder();
    let writes = 0;

    fs.writeFileSync(`${ dir }/agent-1.followups`, JSON.stringify(['one', 'two'].map((text) => ({ id: text, text, attachments: [], queuedAt: Date.now() }))));
    const chat = new Adapter(optsOf(dir, () => {
      const cli = new Cli(on);
      const { write } = cli.stdin;

      cli.stdin.write = (text, done) => (text.includes('session/prompt') ? queueMicrotask(() => done(new Error('write EPIPE')), writes++) : write(text, done));

      return cli;
    }));

    await chat.startSession();
    await sleep(100);
    assert.deepEqual([queued(chat), kept(dir), writes < 2], [['one', 'two'], ['one', 'two'], true]);
    await chat.close();
  }
});

/** A manager whose claude reads its connection first, for 40 ms, as the pod's does. */
function managerOf(dir) {
  const mgr = new ProviderAdapterManager({ sessionsDir: dir });
  const Connected = claudeStreamConnected(ClaudeStreamAdapter, { sessionsDir: dir, helper: 'helper', run: () => sleep(40).then(() => 'login\n') });

  mgr.register('stream-json', (o) => new Connected(o));
  mgr.register('acp', (o) => new AgyAcpAdapter(o));

  return mgr;
}

for (const wait of [5, 60]) {
  test(`a message sent while the one before it is sent again waits behind it, on the one claude started for both (${ wait } ms after)`, async() => {
    const dir = folder();
    const clis = [];
    const mgr = managerOf(dir);
    const opts = {
      adapter: 'stream-json',
      ...optsOf(dir, () => clis[clis.push(new Cli((msg, cli) => {
        msg.type === 'user' && (cli === clis[0] ? cli.exit(1) : cli.say(...reads(msg), { type: 'result', subtype: 'success', result: '' }));
        setTimeout(() => up(msg, cli), clis.length > 1 ? 50 : 0);
      })) - 1]),
    };

    await mgr.attach('agent-1', opts);
    mgr.submitTurn('agent-1', 'first').catch(() => {});
    await until(() => !clis[0].up, 'the exit');
    await sleep(wait);
    // Another page of the chat, opened meanwhile.
    await mgr.attach('agent-1', opts);
    assert.equal((await mgr.submitTurn('agent-1', 'second')).queued, true);
    await until(() => clis[1]?.got.length > 1, 'both');
    await sleep(100);
    assert.deepEqual(clis.map((cli) => cli.got), [['first'], ['first', 'second']]);
    await mgr.close('agent-1');
  });
}

test('a chat closed while its message is sent again starts no claude for it, and keeps the words as not sent', async() => {
  const dir = folder();
  const clis = [];
  const mgr = managerOf(dir);

  await mgr.attach('agent-1', { adapter: 'stream-json', ...optsOf(dir, () => clis[clis.push(new Cli((msg, cli) => (msg.type === 'user' ? cli.exit(1) : up(msg, cli)))) - 1]) });
  const sent = mgr.submitTurn('agent-1', 'first').then(() => 'sent', (e) => e.code);

  await until(() => !clis[0].up, 'the exit');
  await mgr.close('agent-1');
  assert.equal(await sent, 'not-sent');
  await sleep(80);
  assert.equal(clis.length, 1);
});

test('a chat closed while it starts leaves no CLI running and no record of it; one opened again waits for the last to go', async() => {
  for (const [mode, prepareMs] of [['stream-json', 0], ['stream-json', 60], ['acp', 60]]) {
    const dir = folder();
    const clis = [];
    const most = { up: 0 };
    const mgr = managerOf(dir);
    const spawn = () => {
      const cli = new Cli(mode === 'acp' ? agy : up, (one) => setTimeout(() => one.exit(0), 100));

      clis.push(cli);
      most.up = Math.max(most.up, clis.filter((one) => one.up).length);

      return cli;
    };
    const opts = { adapter: mode, prepare: () => sleep(prepareMs).then(() => optsOf(dir, spawn)) };

    const start = assert.rejects(mgr.attach('agent-1', opts), /^Error: (Claude stream|ACP) session closed$/);

    await sleep(10);
    assert.equal(mgr.has('agent-1'), true, 'what an end or a rest asks before it closes one');
    await mgr.close('agent-1');
    await start;
    assert.deepEqual([clis.filter((cli) => cli.up).length, mgr.has('agent-1'), Object.keys(mgr.readActiveRegistry().sessions)], [0, false, []]);

    await mgr.attach('agent-1', opts);
    const closing = mgr.close('agent-1', { reason: 'rest' });

    assert.equal((await mgr.attach('agent-1', opts)).state.phase, 'idle');
    assert.equal(most.up, 1);
    await closing;
    await mgr.close('agent-1');
  }
});

test('a Stop agy does not answer ends its turn as stopped, and a message sent meanwhile goes to the agy after it', async() => {
  const dir = folder();
  const prompts = [];
  const chat = new AgyAcpAdapter({
    // The first closes neither for a Stop nor for its stdin's end.
    ...optsOf(dir, () => new Cli((msg, cli) => (msg.method === 'session/prompt' ? prompts.push([cli, msg.params.prompt[0].text]) : agy(msg, cli)), () => {})), stopGraceMs: 30, exitGraceMs: 30, killGraceMs: 30, sessionId: 's-1',
  });

  await chat.startSession();
  chat.sendTurn('first').catch(() => {});
  await until(() => prompts.length, 'its prompt');
  await chat.interruptTurn();
  assert.equal((await chat.sendTurn('second')).queued, true);
  await until(() => prompts.length > 1, 'the next prompt');
  assert.deepEqual([prompts[1][1], prompts[0][0].up, prompts[1][0].up, queued(chat)], ['second', false, true, []]);
  assert.deepEqual(chat.state.turns.map((turn) => turn.status || turn.text), ['first', 'cancelled', 'second', 'working']);
  await chat.close();
});

// A CLI on the machine, claude or agy by what it is asked: each line it is sent is kept in the file it is given.
const THERE = `import fs from 'node:fs';
import readline from 'node:readline';
const say = (...msgs) => msgs.forEach((m) => process.stdout.write(JSON.stringify(m) + '\\n'));
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  fs.appendFileSync(process.argv[2], line + '\\n');
  if (m.method) {
    const result = { initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } }, 'session/resume': {}, 'session/prompt': { stopReason: 'end_turn' } }[m.method];
    result && say({ jsonrpc: '2.0', id: m.id, result });
  }
  if (m.request?.subtype === 'initialize') say({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id } });
  if (m.message?.content[0].text.startsWith('later')) return;
  if (m.message?.content[0].text.startsWith('slow')) {
    say({ type: 'user', uuid: m.uuid, isReplay: true, message: m.message });
    const at = setInterval(() => {
      if (!fs.existsSync(process.argv[2] + '.go')) return;
      clearInterval(at);
      say({ type: 'assistant', message: { id: 'm-slow', role: 'assistant', content: [{ type: 'text', text: 'All of it.' }] } }, { type: 'result', subtype: 'success', stop_reason: 'end_turn' });
    }, 20);
    return;
  }
  if (m.type === 'user') say({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'started' }, { type: 'user', uuid: m.uuid, isReplay: true, message: m.message });
  if (m.type === 'user') say({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } } });
});
`;

/**
 * A chat of `Adapter`'s on a machine: `drop()` ends its connection, `leave()` is agents-api stopping, `next()` the one
 * after it, and `restart()` the two with the machine back between them. `gone()` ends the CLI there, `killed()` is an
 * agents-api that had no moment to keep the chat, and `go()` lets the CLI answer a message that begins `slow`.
 */
async function onMachine(Adapter, name) {
  const dir = folder();
  const kids = new Set();

  sessions.add(kids);
  const log = `${ dir }/log`;
  const offsetFile = `${ dir }/agent-1.machine-offset`;
  const it = { away: false, dir, got: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') };
  const service = {
    states:  () => ({ states: {} }),
    acquire: async() => (it.away ? { status: 409 } : { status: 200, socket: '', release() {} }),
    client:  (id, socket, script, args) => ({ argv: ['-c', script, 'sh', ...args], env: { PATH: process.env.PATH, HOME: dir, SHELL: '/bin/sh' } }),
  };
  // As ssh: a session its connection was dropped from ends with 255. A group of its own, so a drop ends all of a session
  // and not the CLI, which the session that started it left behind.
  const spawn = (cmd, argv, opts) => {
    const kid = nodeSpawn('/bin/sh', argv, { ...opts, detached: true });
    const on = kid.on.bind(kid);

    kids.add(kid);
    on('close', () => kids.delete(kid));
    kid.on = (event, fn) => on(event, event === 'close' ? (code, signal) => fn(signal ? 255 : code) : fn);

    return kid;
  };

  holders.add(`${ dir }/.workbench/m-1/agent-1`);
  fs.writeFileSync(`${ dir }/cli.mjs`, THERE);
  it.drop = async() => {
    it.away = true;
    cutOff(kids);
    await until(() => !kids.size, 'the drop');
  };
  it.gone = () => process.kill(Number(fs.readFileSync(`${ dir }/.workbench/m-1/agent-1/pid`, 'utf8')), 'SIGKILL');
  it.killed = () => fs.writeFileSync(offsetFile, fs.readFileSync(offsetFile, 'utf8').split('\n')[0]);
  it.go = () => fs.writeFileSync(`${ log }.go`, '');
  let nth = 0;

  it.next = async(opts = {}) => {
    nth++;
    const { machineChat, machinesDetachChats } = await import(`../seed/agent/machine-transport.mjs?${ name }${ nth }`);
    const had = fs.existsSync(offsetFile) ? JSON.parse(fs.readFileSync(offsetFile, 'utf8').split('\n')[1] || 'null') || undefined : undefined;

    it.chat = new Adapter({
      ...optsOf(dir, () => machineChat({ service, machine: 'm-1', conv: 'agent-1', spawn }, {
        folder: dir, argv: [process.execPath, `${ dir }/cli.mjs`, log], offsetFile, retryMs: 50,
      })), machine: true, kept: had, exitGraceMs: 30, killGraceMs: 30, ...opts,
    });
    it.leave = async() => {
      machinesDetachChats();
      await it.chat.close();
      cutOff(kids);
    };
    await it.chat.startSession({ sessionId: 's-1' });
  };
  it.restart = async() => {
    await it.leave();
    it.away = false;
    await it.next();
  };
  await it.next();

  return it;
}

test('machine claude: a queued message and an answer the machine had not taken as agents-api restarted reach its claude after it, once', async() => {
  const at = await onMachine(ClaudeStreamAdapter, 'claude');

  at.chat.sendTurn('first').catch(() => {});
  await until(() => at.chat.state.activeRequests.length, 'its question');
  await at.drop();
  assert.equal((await at.chat.sendTurn('second')).queued, true);
  await at.chat.respondToRequest('ask-1', 'allow');
  await at.restart();
  await until(() => at.got().includes('second') && /"request_id":"ask-1"/.test(at.got()), 'both');
  await sleep(200);
  assert.deepEqual([at.got().split('second').length - 1, at.got().split('first').length - 1], [1, 1]);
  await at.chat.close();
});

test('machine agy: a message the machine had not taken as agents-api restarted reaches its agy after it, and its turn ends', async() => {
  const at = await onMachine(AgyAcpAdapter, 'agy');

  await at.drop();
  at.chat.sendTurn('first').catch(() => {});
  await sleep(5);
  await at.restart();
  await until(() => at.chat.state.phase === 'idle', 'its turn to end');
  assert.equal(at.got().split('first').length - 1, 1);
  await at.chat.close();
});

test('machine claude: what is not on the machine yet is kept as still to send, in case agents-api has no moment to let go', async() => {
  const at = await onMachine(ClaudeStreamAdapter, 'killed');

  at.chat.sendTurn('first').catch(() => {});
  await until(() => at.chat.state.activeRequests.length, 'its question');
  await at.drop();
  await at.chat.sendTurn('later');
  const given = () => JSON.parse(fs.readFileSync(`${ at.dir }/agent-1.followups`, 'utf8')).map((q) => Boolean(q.given));

  await until(() => at.chat.state.machineHeld?.length, 'the transport to hold it');
  assert.deepEqual(given(), [false]);
  at.away = false;
  await until(() => at.got().includes('later'), 'the machine to have it');
  await until(() => given()[0], 'that to be kept');
  await at.chat.close();
});

test('machine claude: a message its claude has and has not read waits in the queue over a restart, a start that did not reach the machine included, and is not sent again', async() => {
  const at = await onMachine(ClaudeStreamAdapter, 'waits');

  at.chat.sendTurn('first').catch(() => {});
  await until(() => at.chat.state.activeRequests.length, 'its question');
  await at.chat.sendTurn('later');
  await until(() => at.got().includes('later'), 'the machine to have it');
  await at.leave();
  at.away = true;
  await assert.rejects(at.next({ readyMs: 200 }));
  at.away = false;
  await at.next();
  await sleep(300);
  assert.deepEqual([queued(at.chat), at.got().split('later').length - 1, at.chat.state.phase], [['later'], 1, 'permission']);
  await at.chat.close();
});

test('machine claude: one that ended while no agents-api had it leaves its turn interrupted, and the next is given what it did not read', async() => {
  for (const read of [false, true]) {
    const at = await onMachine(ClaudeStreamAdapter, `ended-${ read }`);

    at.chat.sendTurn('first').catch(() => {});
    await until(() => at.chat.state.activeRequests.length, 'its question');
    await at.chat.sendTurn('later');
    await until(() => at.got().includes('later'), 'the machine to have it');
    await at.leave();
    at.gone();
    if (read) {
      const file = claudeTranscriptPath('s-1', { home: at.dir, cwd: at.dir });

      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, ['first', 'done', 'later', 'done too'].map((text, i) => `${ JSON.stringify({
        type: i % 2 ? 'assistant' : 'user', uuid: `u-${ i }`, message: { role: i % 2 ? 'assistant' : 'user', content: [{ type: 'text', text }], ...(i % 2 ? { id: `m-${ i }`, stop_reason: 'end_turn' } : {}) },
      }) }\n`).join(''));
    }
    await at.next();
    await until(() => !read === (at.got().split('later').length > 2), 'the next to have it, or not');
    await sleep(100);
    assert.deepEqual([at.got().split('later').length - 1, at.chat.state.activeRequests], [read ? 1 : 2, []]);
    assert.deepEqual(at.chat.state.turns.map((turn) => turn.text || turn.status), read ? ['first', 'done', 'later', 'done too'] : ['first', 'interrupted', 'later', 'working']);
    assert.equal(at.chat.state.phase, read ? 'idle' : 'working');
    await at.chat.close();
  }
});

for (const killed of [false, true]) {
  for (const begun of [false, true]) {
    test(`machine claude: a turn ${ begun ? 'at its first command' : 'with nothing written yet' } as agents-api ${ killed ? 'is killed' : 'restarts' } is not said cut off while claude is at it, and is once claude has ended (V28)`, async() => {
      const texts = (chat) => chat.state.turns.map((turn) => [turn.text, turn.status]);
      const asked = ['slow', undefined];

      for (const ended of [false, true]) {
        const at = await onMachine(ClaudeStreamAdapter, `at-it-${ killed }-${ begun }-${ ended }`);
        const file = claudeTranscriptPath('s-1', { home: at.dir, cwd: at.dir });

        at.chat.sendTurn('slow').catch(() => {});
        await until(() => at.chat._activeTurn?.handed, 'claude to have it');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, [
          { type: 'user', uuid: 'u-1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'slow' } },
          { type: 'assistant', uuid: 'a-1', timestamp: new Date().toISOString(), message: { id: 'm-1', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'text', text: 'First.' }] } },
        ].slice(0, begun ? 2 : 1).map((line) => `${ JSON.stringify(line) }\n`).join(''));
        await at.leave();
        killed && at.killed();
        ended && at.gone();
        await at.next();
        if (ended) {
          assert.deepEqual([texts(at.chat), at.chat.state.phase, at.chat.state.turnId], [[asked, [begun ? 'First.' : '', 'interrupted']], 'idle', null]);
        } else {
          assert.ok(!texts(at.chat).some(([, status]) => status === 'interrupted'), JSON.stringify(texts(at.chat)));
          at.go();
          await until(() => at.chat.state.turns.at(-1).text === 'All of it.' && at.chat.state.phase === 'idle', 'the rest of it');
          assert.deepEqual(texts(at.chat), [asked, ...(killed && begun ? [['First.', 'completed']] : []), ['All of it.', 'completed']]);
        }
        assert.equal(at.got().split('slow').length - 1, 1, 'asked once');
        await at.chat.close();
      }
    });
  }
}

test('machine claude: a message sent while a start finds that claude ended keeps its turn', async() => {
  const at = await onMachine(ClaudeStreamAdapter, 'sent-in-start');
  const file = claudeTranscriptPath('s-1', { home: at.dir, cwd: at.dir });

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${ JSON.stringify({ type: 'user', uuid: 'u-1', message: { role: 'user', content: 'slow' } }) }\n`);
  const before = at.chat;

  await at.leave();
  at.killed();
  at.gone();
  const up = at.next();

  await until(() => at.chat !== before && at.chat.started, 'the start');
  at.chat.sendTurn('later').catch(() => {});
  await up;
  assert.deepEqual(at.chat.state.turns.map((turn) => turn.text || turn.status), ['slow', 'interrupted', 'later', 'working']);
  await at.chat.close();
});

test('an idle chat spoken to while its rest copies its transcript is left open; one a person rests is closed', async() => {
  const source = fs.readFileSync(new URL('../seed/agent/state-api.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function restStructured(');
  const dir = folder();
  const commandAt = new Map([['agent-1', 1]]);
  const closed = [];
  let meanwhile = () => {};
  const scope = {
    adapterManager:   { get: () => ({ adapter: 'stream-json', turnRunning: () => running }), getMode: () => '', close: async(id, { reason }) => closed.push(reason) },
    commandAt,
    onMachine:        () => true,
    machinePlace:     () => ({}),
    machineAt:        async() => ({}),
    machineCopy:      async() => meanwhile(),
    readSessionId:    () => '',
    machineCache:     () => '',
    writeOwned:       (file, text) => fs.writeFileSync(file, text),
    say:              () => {},
    cache:            new Map(),
    conversationFold: {},
    SESSIONS_DIR:     dir,
  };
  let running = false;
  // eslint-disable-next-line no-new-func
  const rest = new Function(...Object.keys(scope), `return (${ source.slice(start, source.indexOf('\n}\n', start) + 2) });`)(...Object.values(scope));
  const marked = () => fs.existsSync(`${ dir }/agent-1.resting`);

  meanwhile = () => commandAt.set('agent-1', 2);
  await rest('agent-1', 'idle');
  meanwhile = () => (running = true);
  await rest('agent-1', 'idle');
  assert.deepEqual([closed, marked()], [[], false]);
  await rest('agent-1', 'rest');
  assert.deepEqual([closed, marked()], [['rest'], true]);
  [running, meanwhile] = [false, () => {}];
  await rest('agent-1', 'idle');
  assert.deepEqual(closed, ['rest', 'idle']);
});
