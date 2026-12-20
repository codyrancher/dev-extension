// agents-api's `GET /tools` and its 503 for a pane whose tools are still being installed (lap 6 of the fresh-install
// test, T1): agent-tools.mjs reads terminal-tools.sh's state, lock and download, and state-api.mjs answers a
// `shell.sh start` that exits 75 as a 503 carrying its last line, which is what the sign-in waits on.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseToolsState, readAgentTools } from '../seed/agent/agent-tools.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'b'.repeat(64);
const PORT = 20000 + (process.pid % 2000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tools-'));

  return {
    dir,
    home:  path.join(dir, 'home'),
    state: path.join(dir, 'state'),
    lock:  path.join(dir, 'lock'),
    file:  path.join(dir, 'home', '.claude', 'downloads', 'claude-2.1.337-linux-x64'),
  };
}

test('the state file is key=value lines, and a value may hold an equals sign', () => {
  assert.deepEqual(parseToolsState('step=claude\nerror=a=b c\n\nbad\n'), { step: 'claude', error: 'a=b c' });
  assert.deepEqual(parseToolsState(''), {});
});

test('nothing installed and nothing running: not ready, not installing, no step', () => {
  const s = scratch();

  assert.deepEqual(readAgentTools({ home: s.home, path: '', statePath: s.state, lockPath: s.lock }), {
    ready: false, installing: false, step: '', since: 0, stepSince: 0, bytes: -1, total: 0, compressed: false, claudeVersion: '', attempt: 0, error: '',
  });
});

test('a compressed download part way, under a live install: its bytes of the compressed size', () => {
  const s = scratch();
  const holder = spawn('/bin/sh', ['-c', 'sleep 60; :', 'terminal-tools.sh', '--install'], { stdio: 'ignore' });

  try {
    write(`${ s.file }.zst`, '', 0o644);
    fs.truncateSync(`${ s.file }.zst`, 52_000_000);
    fs.mkdirSync(s.lock);
    fs.writeFileSync(path.join(s.lock, 'pid'), `${ holder.pid }\n`);
    fs.writeFileSync(s.state, `pid=${ holder.pid }\nsince=1764900000\nstep=claude\nstepSince=1764900060\nfile=${ s.file }\ntotal=428306920\nzstTotal=150951829\nversion=2.1.337\nattempt=1\nerror=\n`);
    const tools = readAgentTools({ home: s.home, path: '', statePath: s.state, lockPath: s.lock });

    assert.equal(tools.installing, true);
    assert.equal(tools.ready, false);
    assert.equal(tools.step, 'claude');
    assert.equal(tools.since, 1764900000000);
    assert.equal(tools.stepSince, 1764900060000);
    assert.equal(tools.bytes, 52_000_000);
    assert.equal(tools.total, 150951829);
    assert.equal(tools.compressed, true);
    assert.equal(tools.claudeVersion, '2.1.337');
    assert.equal(tools.attempt, 1);
  } finally {
    holder.kill('SIGKILL');
  }
});

test('a lock whose holder is gone, or is some other process, is not an install', async() => {
  const s = scratch();
  // A caller of terminal-tools.sh (no --install) holds no lock, whatever its command line says.
  const other = spawn('/bin/sh', ['-c', 'sleep 60; :', 'terminal-tools.sh'], { stdio: 'ignore' });

  try {
    fs.mkdirSync(s.lock);
    fs.writeFileSync(path.join(s.lock, 'pid'), String(other.pid));
    assert.equal(readAgentTools({ home: s.home, statePath: s.state, lockPath: s.lock }).installing, false);
    const gone = spawn('/bin/true');

    await new Promise((resolve) => gone.on('close', resolve));
    fs.writeFileSync(path.join(s.lock, 'pid'), String(gone.pid));
    assert.equal(readAgentTools({ home: s.home, statePath: s.state, lockPath: s.lock }).installing, false);
  } finally {
    other.kill('SIGKILL');
  }
});

test('ready is any claude a pane can run: the native one in its home, or one on the PATH', () => {
  const s = scratch();
  const bin = path.join(s.dir, 'usr-local-bin');

  write(path.join(bin, 'claude'), '#!/bin/sh\n');
  assert.equal(readAgentTools({ home: s.home, path: `/nowhere:${ bin }`, statePath: s.state, lockPath: s.lock }).ready, true);
  fs.chmodSync(path.join(bin, 'claude'), 0o644);
  assert.equal(readAgentTools({ home: s.home, path: bin, statePath: s.state, lockPath: s.lock }).ready, false, 'not executable');
  write(path.join(s.home, '.local', 'bin', 'claude'), '#!/bin/sh\n');
  assert.equal(readAgentTools({ home: s.home, path: '', statePath: s.state, lockPath: s.lock }).ready, true);
});

test('a failed install keeps its step and its reason; a raw download counts against the raw size', () => {
  const s = scratch();

  write(s.file, '', 0o644);
  fs.truncateSync(s.file, 3_000_000);
  fs.writeFileSync(s.state, `step=failed\nfile=${ s.file }\ntotal=428306920\nzstTotal=\nerror=npm: npm ERR! network ETIMEDOUT\n`);
  const tools = readAgentTools({ home: s.home, statePath: s.state, lockPath: s.lock });

  assert.equal(tools.step, 'failed');
  assert.equal(tools.error, 'npm: npm ERR! network ETIMEDOUT');
  assert.equal(tools.bytes, 3_000_000);
  assert.equal(tools.total, 428306920);
  assert.equal(tools.compressed, false);
});

/* ── Through the service ───────────────────────────────────────────────────────────────────── */

let dir;
let child;

async function call(url, init = {}) {
  const resp = await fetch(`http://127.0.0.1:${ PORT }${ url }`, { ...init, headers: { 'x-state-token': TOKEN, 'content-type': 'application/json' } });

  return { status: resp.status, answer: await resp.json() };
}

before(async() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tools-api-'));
  const seed = path.join(dir, 'seed');

  fs.mkdirSync(seed);
  for (const [from, to] of [['seed/agent/state-api.mjs', 'state-api.mjs'], ['seed/agent/agent-tools.mjs', 'agent-tools.mjs'], ['conversation-id.mjs', 'conversation-id.mjs']]) {
    fs.copyFileSync(path.join(PKG, from), path.join(seed, to));
  }
  // shell.sh as a start that ran out of time waiting for the install: what it said on the way, then terminal-tools.sh's line.
  write(path.join(seed, 'shell.sh'), [
    '#!/bin/sh',
    'echo "[tools] another install is running, waiting for it" >&2',
    'echo "The pane\'s tools are still being installed in this pod (Claude Code, 52 of 150 MB so far). The install carries on by itself; start the pane again when it has finished." >&2',
    'exit 75',
  ].join('\n'));
  write(path.join(dir, 'token'), TOKEN, 0o600);
  fs.mkdirSync(path.join(dir, 'root', 'sessions'), { recursive: true });
  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(PORT),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(dir, 'token'),
      STATE_API_AGENT_ROOT: path.join(dir, 'root'),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      await call('/healthz');
      break;
    } catch {
      await sleep(100);
    }
  }
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('GET /tools answers how the pod\'s tools are, at the version dev-api reads', async() => {
  const { status, answer } = await call('/tools');

  assert.equal(status, 200);
  assert.equal(answer.version, 3);
  assert.equal(answer.ok, true);
  for (const key of ['ready', 'installing', 'step', 'since', 'stepSince', 'bytes', 'total', 'compressed', 'claudeVersion', 'attempt', 'error']) {
    assert.ok(key in answer, key);
  }
});

test('a start whose tools are still being installed is a 503 with the install\'s own line, not a 500', async() => {
  const { status, answer } = await call('/conversations/start', { method: 'POST', body: JSON.stringify({ id: 'agent-7' }) });

  assert.equal(status, 503);
  assert.equal(answer.ok, false);
  assert.equal(answer.id, 'agent-7');
  assert.match(answer.error, /^The pane's tools are still being installed in this pod \(Claude Code, 52 of 150 MB so far\)\./);
});
