/**
 * Machines A3: a chat's CLI on its machine, through machine-transport.mjs (p1-plan wave 4; spec section 4 and C5-C10).
 * The real claude stream adapter drives the claude stand-in through the transport. "ssh" is /bin/sh run here, as the
 * machine, in a home of the test's own and with a PATH of POSIX tools only, so every machine-side command is shown to
 * need nothing else. A drop is the service saying `unreachable` with every running "ssh" killed, its commands on the
 * machine with it; the holder and the CLI were started apart from any of them, as on a machine.
 */
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { machineChat, machineHistory, machineLockHeld, machinesDetachChats } from '../seed/agent/machine-transport.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB = path.join(PKG, 'tests/fixtures/machine-stubs/claude');
const MID = 'abcde12345';
const POSIX = ['sh', 'cat', 'tail', 'mkdir', 'rm', 'mv', 'mkfifo', 'wc', 'sleep', 'ls', 'grep', 'nohup', 'env', 'sed', 'head', 'mktemp'];
const it = (name, fn) => test(name, { timeout: 60_000 }, fn);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (await check()) {
      return;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

/** A machine, a service in front of it, and the claude adapter's options for a chat on it. */
function machine(t, conv = 'm-lab-1') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a3-t-'));
  const home = path.join(root, 'machine-home');
  const bin = path.join(root, 'machine-bin');
  const folder = path.join(home, 'proj');
  const cache = path.join(root, 'cache');
  const sessions = path.join(root, 'sessions');
  const live = new Set();
  const spawned = [];
  const chats = [];
  // How many "ssh" runs next fail as ssh does over a master that has gone: 255, the script never run.
  const gone = { runs: 0 };

  for (const d of [folder, bin, cache, sessions]) {
    fs.mkdirSync(d, { recursive: true });
  }
  // POSIX tools only, and the CLI: node is not on the machine's PATH, so no machine-side command can use it.
  for (const tool of POSIX) {
    fs.symlinkSync(spawnSync('sh', ['-c', `command -v ${ tool }`], { encoding: 'utf8' }).stdout.trim(), path.join(bin, tool));
  }
  // The CLI where its installer puts it, which a login PATH has (spec 4); a login shell that keeps the PATH it is given,
  // as a profile setting none would, so no system PATH with node on it comes in.
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local/bin/claude'), `#!/bin/sh\nexec ${ process.execPath } ${ STUB } "$@"\n`, { mode: 0o755 });
  // An interactive one (-ilc) reads the home's rc first, when a test has one, and is counted.
  fs.writeFileSync(path.join(bin, 'login-sh'), `#!/bin/sh\n[ "$1" = -ilc ] && { echo i >> ${ root }/interactive; [ -f "$HOME/rc" ] && . "$HOME/rc"; }\nshift\nexec /bin/sh -c "$@"\n`, { mode: 0o755 });
  const service = {
    state:    'connected',
    acquired: 0,
    open:     0,
    states:   () => ({ states: { [MID]: { state: service.state } } }),
    // A master still up: places are had whatever the state says (a refusal while other masters live, M-P4).
    up:       false,
    async acquire(id) {
      assert.equal(id, MID);
      service.acquired++;
      if (service.state !== 'connected' && !service.up) {
        return { status: 409 };
      }
      service.open++;
      let held = true;

      return { status: 200, socket: 'S', release: () => held && (held = false, service.open--) };
    },
    client: (id, socket, script, args) => ({ argv: [script, ...args], env: { HOME: home, PATH: bin, SHELL: path.join(bin, 'login-sh') } }),
  };
  // `ssh` is /bin/sh here, in a group of its own so that a drop ends what it ran and not the holder it started.
  const spawn = (cmd, argv, opts) => {
    assert.equal(cmd, 'ssh');
    const [script, ...args] = argv;
    const child = gone.runs > 0 && gone.runs--
      ? nodeSpawn('/bin/sh', ['-c', 'exit 255'], { ...opts, detached: true })
      : nodeSpawn('/bin/sh', ['-c', script, 'sh', ...args], { ...opts, cwd: home, detached: true });

    spawned.push(script);
    live.add(child);
    child.on('close', () => live.delete(child));

    return child;
  };
  const at = { service, machine: MID, conv, spawn };
  const dir = path.join(home, '.workbench', MID, conv);
  const offsetFile = path.join(sessions, `${ conv }.machine-offset`);
  const lines = [];
  const written = [];
  const opts = {
    id:          conv,
    cwd:         folder,
    home:        cache,
    sessionsDir: sessions,
    exitGraceMs: 2_500,
    killGraceMs: 1_500,
    readyMs:     20_000,
    spawn:       (cmd, args) => {
      const proc = machineChat(at, { folder, argv: ['env', 'CLAUDE_AFK_TIMEOUT_MS=86400000', 'claude', ...args], offsetFile, retryMs: 200 });

      chats.push(proc);

      const write = proc.stdin.write;

      proc.stdout.on('data', (line) => lines.push(String(line)));
      proc.stdin.write = (chunk, ...rest) => (written.push(String(chunk)), write(chunk, ...rest));

      return proc;
    },
  };
  const pidOf = (name) => Number(fs.readFileSync(path.join(dir, name), 'utf8')) || 0;
  const alive = (pid) => {
    try {
      process.kill(pid, 0);

      return true;
    } catch {
      return false;
    }
  };

  t.after(() => {
    // A chat still waiting for its machine (a test that failed) would otherwise keep retrying and this file running.
    chats.forEach((chat) => chat.detach());
    for (const child of live) {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }
    for (const d of fs.existsSync(path.join(home, '.workbench', MID)) ? fs.readdirSync(path.join(home, '.workbench', MID)) : []) {
      for (const name of ['pid', 'tpid']) {
        try {
          process.kill(Number(fs.readFileSync(path.join(home, '.workbench', MID, d, name), 'utf8')), 'SIGKILL');
        } catch {}
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  return {
    at, home, folder, cache, sessions, service, dir, offsetFile, lines, written, opts, spawned, pidOf, alive, gone,
    /** The connection gone: every "ssh" running ends, and none is had until `back`. */
    drop(state = 'unreachable') {
      service.state = state;
      for (const child of live) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
      }
    },
    back() {
      service.state = 'connected';
    },
    // Each tick as its delta says it: the message and result after say them all again.
    ticks: () => lines.filter((l) => l.includes('"text_delta"')).join('').match(/tick \d+\/\d+/g) || [],
  };
}

/** One of the transport's machine-side scripts, as its source has it, for the script tests. */
function script(name) {
  const source = fs.readFileSync(path.join(PKG, 'seed/agent/machine-transport.mjs'), 'utf8');
  const body = source.match(new RegExp(`^const ${ name } = (\`[\\s\\S]*?\`);$`, 'm'))[1];

  return new Function('AT', `return ${ body };`)('D=$HOME/.workbench/$1/$2\n');
}

it('a turn runs on the machine, in the folder, under the holder, and nothing of it runs here (C1)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  const done = await chat.sendTurn('STUB_HOSTNAME');

  assert.equal(done.stopReason, 'end_turn');
  assert.ok(done.text.split('\n').includes(fs.realpathSync(m.folder)), done.text);
  const pid = m.pidOf('pid');

  assert.ok(m.alive(pid), 'the CLI runs, apart from every "ssh"');
  assert.equal(fs.readlinkSync(`/proc/${ pid }/cwd`), fs.realpathSync(m.folder), 'in the folder');
  // Its own environment: the machine's, with what the pod gives a claude and nothing else of this pod's.
  const env = JSON.parse((await chat.sendTurn('STUB_ENV')).text);

  assert.ok(env.envNames.includes('CLAUDE_AFK_TIMEOUT_MS'));
  assert.ok(!env.envNames.some((n) => /^(KUBERNETES|STATE_API|NODE_|CLAUDE_CODE_SHELL)/.test(n)), env.envNames.join(' '));
  assert.equal(env.home, m.home);
  // Mutations: the holder without `nohup ... &` - the first ssh never ends, so no answer; `cd` gone - the folder.
});

it('a drop during a turn: the CLI keeps its pid, and every event comes after it, in order, once (C6)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  const turn = chat.sendTurn('STUB_SLOW 8 250');

  await until(() => m.ticks().length >= 2, 'two ticks');
  const pid = m.pidOf('pid');

  m.drop();
  await sleep(1_500);
  assert.ok(m.alive(pid), 'the CLI goes on through the drop');
  assert.equal(chat.state.phase === 'gone', false, 'no exit is said for a drop');
  m.back();
  const done = await turn;

  assert.equal(done.stopReason, 'end_turn');
  assert.deepEqual(m.ticks(), Array.from({ length: 8 }, (_, i) => `tick ${ i + 1 }/8`));
  assert.equal(m.pidOf('pid'), pid);
  assert.equal(Number(fs.readFileSync(m.offsetFile, 'utf8')), fs.statSync(path.join(m.dir, 'out')).size, 'the offset kept is the bytes had');
  // Mutations: the offset not kept (READ from 0) - ticks twice; a partial line emitted - a broken frame; the reader's
  // end taken as an exit - phase gone.
});

it('a master gone before the service sees it: ssh\'s own failure is waited out, never taken for the CLI\'s exit', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  const turn = chat.sendTurn('STUB_SLOW 6 250');

  await until(() => m.ticks().length >= 2, 'two ticks');
  // Still "connected" as far as the service knows, and the next runs (the reader's restart, the holder's check) are
  // ssh failing on the master that went.
  m.gone.runs = 3;
  m.drop('connected');
  const done = await turn;

  assert.equal(done.stopReason, 'end_turn');
  assert.deepEqual(m.ticks(), Array.from({ length: 6 }, (_, i) => `tick ${ i + 1 }/6`));
  assert.equal(m.gone.runs, 0, 'the failing runs were had');
  // Mutations: 255 taken as an answer - the holder's check reads as gone, and the turn ends in an exit.
});

it('a message sent during a drop is delivered once, and a 10 MB one arrives whole (C8)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  m.drop();
  const big = crypto.randomBytes(5 * 1024 * 1024).toString('hex');
  const first = chat.sendTurn('sent while it was down');
  const second = chat.sendTurn(big);

  await sleep(1_000);
  assert.equal(fs.readFileSync(path.join(m.dir, 'delivered'), 'utf8').trim(), '1', 'nothing more reached the machine while it was down');
  const t0 = Date.now();

  m.back();
  assert.match((await first).text, /^stub reply 1: /);
  // Sent while the first was the turn, so the adapter queued it: its answer is the next turn's.
  assert.equal((await second).queued, true);
  await until(() => chat.state.phase === 'idle' && chat.state.turns.some((x) => /^stub reply 2: /.test(x.text || '')), 'the second answer');
  const replies = chat.state.turns.map((x) => x.text || '').filter((x) => x.startsWith('stub reply'));
  const line = m.written.find((w) => w.includes(big)).replace(/\n$/, '');

  assert.deepEqual(replies.map((r) => r.split(':')[0]), ['stub reply 1', 'stub reply 2'], 'each once');
  // The stand-in hashes the line it read: the same as the one written here, byte for byte.
  assert.equal(replies[1].split('sha256 ')[1], crypto.createHash('sha256').update(line).digest('hex').slice(0, 16), `10 MB whole (${ Date.now() - t0 } ms)`);
  assert.ok(line.length > 10 * 1024 * 1024);
  const transcript = fs.readFileSync(fs.readdirSync(path.join(m.home, '.claude/projects')).map((d) => path.join(m.home, '.claude/projects', d))
    .flatMap((d) => fs.readdirSync(d).map((f) => path.join(d, f)))[0], 'utf8');

  assert.equal(transcript.split('sent while it was down').length - 1, 1, 'the transcript has it once');
  // Mutations: WRITE without its `delivered` check - a resend lands twice; the queue not shifted - "stub reply 3".
});

it('a message sent while the machine is away is the chat\'s machineHeld, and goes from it once the machine takes it (C8)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  m.drop();
  const first = chat.sendTurn('sent while it was down');

  await until(() => chat.state.machineHeld?.length, 'held');
  assert.deepEqual(chat.state.machineHeld, ['sent while it was down'], 'what the page draws as waiting for the machine');
  assert.equal(chat.state.phase, 'working', 'the phase is the turn\'s, as agreed with the page');
  m.back();
  await first;
  assert.deepEqual(chat.state.machineHeld, []);
  // Mutations: the adapter not listening; the queue's shift not said.
});

it('what the transport holds is said as the messages\' words, claude\'s and agy\'s, never a control line, and nothing once it ends (C8)', (t) => {
  const m = machine(t);

  m.drop();
  const proc = m.opts.spawn('claude', []);
  const said = [];
  const line = (o) => proc.stdin.write(`${ JSON.stringify(o) }\n`);

  proc.on('held', (texts) => said.push(texts));
  line({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  line({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text: 'agy words' }, { type: 'image', data: 'eA==', mimeType: 'image/png' }] } });
  line({ type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: {} } });
  line({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'claude words' }] } });
  assert.deepEqual(said, [[], ['agy words'], ['agy words'], ['agy words', 'claude words']]);
  proc.detach();
  assert.deepEqual(said.at(-1), [], 'what an ended transport held is no longer held');
  // Mutations: control lines said; agy's prompt not read; the end not said.
});

it('the writer on the machine keeps a line whole or not at all, and once however often it is sent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a3-w-'));
  const dir = path.join(root, '.workbench', MID, 'm-lab-1');

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'in'), '');
    fs.writeFileSync(path.join(dir, 'delivered'), '0\n');
    const write = (seq, line, bytes = Buffer.byteLength(line)) => spawnSync('/bin/sh', ['-c', script('WRITE'), 'sh', MID, 'm-lab-1', String(seq), String(bytes)], {
      input: line, env: { HOME: root, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 10_000,
    });
    const had = () => fs.readFileSync(path.join(dir, 'in'), 'utf8');

    assert.equal(write(1, 'one\n').stdout.trim(), '1');
    assert.equal(write(1, 'one\n').stdout.trim(), '1', 'a resend is a no-op');
    assert.equal(write(2, 'tw', 4).status, 4, 'a line cut short is refused');
    assert.equal(had(), 'one\n');
    assert.equal(write(3, 'three\n').stdout.trim(), '1', 'nothing out of turn');
    assert.equal(write(2, 'two\n').stdout.trim(), '2');
    assert.equal(had(), 'one\ntwo\n');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['delivered', 'in'], 'no part or lock left');
    // A lock left by a writer that is gone is taken.
    fs.mkdirSync(path.join(dir, 'lock'));
    fs.writeFileSync(path.join(dir, 'lock/p'), '999999999');
    assert.equal(write(3, 'three\n').stdout.trim(), '3');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  // Mutations: `-eq "$4"` check gone - the cut line kept; `$(cat delivered) + 1` check gone - "one" twice.
});

it('a refused machine with no master up leaves the chat waiting and saying so, and it goes on once the machine is back (password change)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);
  const said = [];

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  chat.proc.stderr.on('data', (d) => said.push(String(d)));
  const turn = chat.sendTurn('STUB_SLOW 4 250');

  await until(() => m.ticks().length >= 1, 'a tick');
  m.drop('password-refused');
  await sleep(1_500);
  assert.match(said.join(''), /The machine is password-refused/);
  assert.equal(chat.state.phase === 'gone', false, 'waiting, not ended');
  m.back();
  assert.equal((await turn).stopReason, 'end_turn');
  assert.deepEqual(m.ticks(), ['tick 1/4', 'tick 2/4', 'tick 3/4', 'tick 4/4']);
  // Mutation: `WAIT` without password-refused - nothing said. That no master is opened for it is the service's
  // (machines-a1, M-P4).
});

it('a machine refused while a master of its is up goes on serving the chat over that master (M-P4)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  // A third master was refused; the two up still have room for this chat's commands.
  Object.assign(m.service, { state: 'password-refused', up: true });
  const done = await Promise.race([chat.sendTurn('STUB_SLOW 3 100'), sleep(10_000).then(() => ({ stopReason: 'never ended' }))]);

  assert.equal(done.stopReason, 'end_turn');
  assert.deepEqual(m.ticks(), ['tick 1/3', 'tick 2/3', 'tick 3/3']);
  // Mutation: the chat waiting on the state before asking for a place - the turn never ends.
});

it('an exit is said only when the CLI exits, with its code and words, and its holder files go (C10)', async(t) => {
  const m = machine(t);
  const chat = new ClaudeStreamAdapter(m.opts);
  let exited = null;

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  chat.proc.on('exit', (code) => {
    exited = { code, at: Date.now() };
  });
  const pid = m.pidOf('pid');

  m.drop();
  await sleep(1_000);
  assert.equal(exited, null, 'a drop is not an exit');
  m.back();
  chat.sendTurn('STUB_EXIT 3').catch(() => {});
  await until(() => exited, 'the exit');
  assert.equal(exited.code, 3);
  assert.equal(m.alive(pid), false);
  await until(() => !fs.existsSync(m.dir), 'the holder files to go');
  assert.equal(fs.existsSync(m.offsetFile), false);
  // Mutations: READ's code 4 (tail ended) taken as an exit - the drop; FINISH's code not read - the 3; END gone - the files.
});

it('closing the chat ends its CLI on the machine within 10 s and removes the holder files; reopened, it resumes with its history (C10)', async(t) => {
  const m = machine(t);
  const first = new ClaudeStreamAdapter(m.opts);

  await first.startSession();
  assert.match((await first.sendTurn('hello there')).text, /^stub reply 1: /);
  const sessionId = first.state.sessionId;
  const pid = m.pidOf('pid');
  const t0 = Date.now();
  let code;

  first.proc.on('exit', (c) => {
    code = c;
  });
  await first.close('done');
  await until(() => !m.alive(pid) && !fs.existsSync(m.dir), 'the CLI ended and its files gone', 10_000);
  assert.ok(Date.now() - t0 < 10_000);
  assert.equal(code, 0, 'it read the end of its input and exited by itself, not by a signal');

  // The history cache, as agents-api fills it before a start: the machine's transcript, copied into the home here.
  const rel = `.claude/projects/${ fs.realpathSync(m.folder).replace(/\//g, '-') }/${ sessionId }.jsonl`;

  await machineHistory(m.at, m.cache, [`.claude/none/${ sessionId }.jsonl`, rel]);
  assert.equal(fs.readFileSync(path.join(m.cache, rel), 'utf8'), fs.readFileSync(path.join(m.home, rel), 'utf8'));
  const second = new ClaudeStreamAdapter({ ...m.opts, cwd: fs.realpathSync(m.folder), sessionId });

  t.after(() => second.close('test end').catch(() => {}));
  await second.startSession();
  assert.ok(second.state.turns.some((x) => x.role === 'user' && x.text === 'hello there'), 'its history, read from the cache');
  assert.match((await second.sendTurn('again')).text, /^stub reply 2: /, 'the same session, resumed');
  // Mutations: stdin.end without the tail's TERM - the CLI never ends, so a kill; CACHE's `exec tail` of a missing file - the copy.
});

it('agy\'s lock is asked of the machine: held while a process there has it open', async(t) => {
  const m = machine(t);
  const rel = '.gemini/antigravity-cli/presence/s1.lock';
  const lock = path.join(m.home, rel);

  assert.equal(await machineLockHeld(m.at, rel), false, 'no lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '');
  const holder = nodeSpawn('sh', ['-c', `exec 3<"${ lock }"; exec sleep 30`], { stdio: 'ignore' });

  t.after(() => holder.kill('SIGKILL'));
  await until(() => fs.readdirSync(`/proc/${ holder.pid }/fd`).length > 3, 'the lock open');
  assert.equal(await machineLockHeld(m.at, rel), true);
  holder.kill('SIGKILL');
  await sleep(200);
  assert.equal(await machineLockHeld(m.at, rel), false, 'a lock file no process holds');
});

it('agents-api stopping lets go of a running chat, and the next one attaches by offset: no respawn, no event lost or doubled (C9)', async(t) => {
  const m = machine(t);
  const rel = '.gemini/antigravity-cli/presence/s9.lock';

  // A lock file on the machine, which asking would mean an ssh to read.
  fs.mkdirSync(path.dirname(path.join(m.home, rel)), { recursive: true });
  fs.writeFileSync(path.join(m.home, rel), '');
  const first = new ClaudeStreamAdapter(m.opts);

  await first.startSession();
  await first.sendTurn('hello');
  const sessionId = first.state.sessionId;

  assert.ok(sessionId);

  first.sendTurn('STUB_SLOW 8 250').catch(() => {});
  await until(() => m.ticks().length >= 2, 'two ticks');
  const pid = m.pidOf('pid');
  const holds = m.spawned.filter((s) => s.includes('@wb-held@')).length;

  machinesDetachChats();
  await first.close('agents-api stopping').catch(() => {});
  assert.ok(m.alive(pid), 'left running on the machine');
  await sleep(700);
  const second = new ClaudeStreamAdapter({ ...m.opts, sessionId });

  t.after(() => second.close('test end').catch(() => {}));
  await second.startSession();
  await until(() => m.ticks().length >= 8, 'the rest of the ticks');
  assert.equal(m.pidOf('pid'), pid, 'the same CLI: attached, not started again');
  assert.equal(m.spawned.filter((s) => s.includes('@wb-held@')).length, holds + 1);
  assert.deepEqual(m.ticks(), Array.from({ length: 8 }, (_, i) => `tick ${ i + 1 }/8`), 'each once, in order, across the two');
  const asked = m.spawned.length;

  assert.equal(await machineLockHeld(m.at, rel), false, 'and no lock is waited on while stopping');
  assert.equal(m.spawned.length, asked, 'nor asked of the machine');
  // Mutations: detach that ends the CLI - the pid; the offset counted after a detach - a tick lost.
});

it('a reader the connection dropped gives way to the next one, and to its holder\'s removal, on the machine', async() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a3-r-'));
  const dir = path.join(root, '.workbench', MID, 'm-lab-1');
  const readers = [];
  const read = () => {
    const p = nodeSpawn('/bin/sh', ['-c', script('READ'), 'sh', MID, 'm-lab-1', '0'], {
      env: { HOME: root, PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'ignore'], detached: true,
    });
    const r = { p, out: '', code: undefined };

    p.stdout.on('data', (d) => (r.out += d));
    p.on('exit', (code) => (r.code = code));
    readers.push(r);

    return r;
  };
  // The reader's own tail, by its parent; read before the reader goes, which would hand it to init.
  const tailOf = (pid) => fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).find((n) => {
    try {
      const stat = fs.readFileSync(`/proc/${ n }/stat`, 'utf8');

      return stat.startsWith(`${ n } (tail) `) && stat.split(') ')[1].split(' ')[1] === String(pid);
    } catch {
      return false;
    }
  });
  const alive = (pid) => fs.existsSync(`/proc/${ pid }`) && !fs.readFileSync(`/proc/${ pid }/stat`, 'utf8').split(') ')[1].startsWith('Z');

  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'out'), 'one\n');
    const first = read();

    await until(() => first.out === 'one\n' && tailOf(first.p.pid), 'the first reader reading');
    const tails = [tailOf(first.p.pid)];
    // Its connection dropped: nothing tells it. The next connection's reader starts.
    const second = read();

    await until(() => first.code !== undefined, 'the first reader gone', 5_000);
    assert.equal(first.code, 4);
    await until(() => second.out === 'one\n' && tailOf(second.p.pid), 'the second reading');
    tails.push(tailOf(second.p.pid));
    fs.rmSync(dir, { recursive: true });
    await until(() => second.code !== undefined, 'and the second gone with its holder', 5_000);
    await until(() => !tails.some(alive), 'no tail left behind', 5_000);
  } finally {
    // Each reader's group, its tail included, so a reader that never gave way leaves nothing running.
    readers.forEach((r) => {
      try {
        process.kill(-r.p.pid, 'SIGKILL');
      } catch {}
    });
    fs.rmSync(root, { recursive: true, force: true });
  }
  // Mutations: the reader check gone from the loop - the first never ends, nor the second on removal.
});

it('a CLI that is a script runs in what an interactive shell there finds, said plainly when it finds none; a reconnect asks no shell for it', async(t) => {
  const m = machine(t);
  const claude = path.join(m.home, '.local/bin/claude');
  const interactive = () => fs.readFileSync(path.join(m.home, '../interactive'), 'utf8').length / 2;

  fs.mkdirSync(path.join(m.home, 'later'));
  fs.renameSync(claude, path.join(m.home, 'later/wb-runtime.real'));
  fs.writeFileSync(path.join(m.home, 'later/wb-runtime'), `#!/bin/sh\nshift\nexec ${ path.join(m.home, 'later/wb-runtime.real') } "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(claude, '#!/usr/bin/env wb-runtime\n', { mode: 0o755 });
  const refused = new ClaudeStreamAdapter(m.opts);

  t.after(() => refused.close('test end').catch(() => {}));
  await assert.rejects(refused.startSession(), (e) => e.message === 'The machine\'s shell does not find wb-runtime, which claude there needs to run. Install it there, then try again.');
  fs.rmSync(claude);
  const none = new ClaudeStreamAdapter(m.opts);

  t.after(() => none.close('test end').catch(() => {}));
  await assert.rejects(none.startSession(), (e) => e.message === 'The machine\'s shell does not find claude. Install it there, then try again.');

  fs.writeFileSync(claude, '#!/usr/bin/env wb-runtime\n', { mode: 0o755 });
  fs.writeFileSync(path.join(m.home, 'rc'), 'PATH=$HOME/later:$PATH\n');
  const chat = new ClaudeStreamAdapter(m.opts);

  t.after(() => chat.close('test end').catch(() => {}));
  await chat.startSession();
  assert.equal((await chat.sendTurn('STUB_HOSTNAME')).stopReason, 'end_turn');
  const asked = interactive();

  assert.equal(asked, 3, 'once a start');
  m.drop();
  m.back();
  await until(() => m.spawned.filter((s) => s.startsWith('exec 2>&1')).length > 3, 'the reconnect');
  assert.equal((await chat.sendTurn('STUB_HOSTNAME')).stopReason, 'end_turn');
  assert.equal(interactive(), asked, 'attaching starts no CLI, so it reads no rc');
});

it('every machine-side command is sh and POSIX tools: no node, python or perl', () => {
  const source = fs.readFileSync(path.join(PKG, 'seed/agent/machine-transport.mjs'), 'utf8');
  const scripts = [...source.matchAll(/^const [A-Z]+ = `([\s\S]*?)`;$/gm)].map((x) => x[1]);

  assert.ok(scripts.length >= 8, `${ scripts.length } scripts`);
  for (const s of scripts) {
    assert.doesNotMatch(s, /\b(node|python3?|perl|bash|awk)\b/);
  }
  // And run, they found nothing else: the PATH above is POSIX tools and the CLI.
});
