// seed/terminal-tools.sh's install and its lock (lap 6 of the fresh-install test, T1), run for real in a temporary
// directory with curl, apt-get, npm, node and Claude's installer faked on the PATH: a live holder is waited for and never
// taken over, a dead one is cleared, a claude already on the PATH is enough, zstd is installed first so the download is
// the compressed one, a start that runs out of time exits 75 with the install's progress, and the installer releases
// only a lock it still owns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(here, '..', 'seed', 'terminal-tools.sh');
const VERSION = '2.1.337';
const RAW = 428306920;
const ZST = 150951829;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function exe(file, body) {
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
}

/** A temporary pod: a home, a bin of fakes, and the lock, state and log the script is pointed at. */
function pod({ claudeOnPath = '', tmux = true, kubectl = true, zstd = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-'));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const log = path.join(root, 'calls.log');

  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  fs.writeFileSync(log, '');
  const manifest = (size) => JSON.stringify({ version: VERSION, platforms: { 'linux-x64': { binary: 'claude', checksum: 'a'.repeat(64), size }, 'linux-arm64': { binary: 'claude', checksum: 'b'.repeat(64), size } } }, null, 2);

  fs.writeFileSync(path.join(root, 'manifest.json'), manifest(RAW));
  fs.writeFileSync(path.join(root, 'manifest.zst.json'), manifest(ZST));
  // Claude's installer as far as this script can tell: a download into ~/.claude/downloads (the .zst one when zstd is
  // on the PATH), then the binary in ~/.local/bin, or a failure the way the real one says it.
  fs.writeFileSync(path.join(root, 'install.sh'), [
    'mkdir -p "$HOME/.claude/downloads"',
    `f="$HOME/.claude/downloads/claude-${ VERSION }-linux-x64"`,
    'if command -v zstd >/dev/null 2>&1; then f="$f.zst"; echo "installer: zst" >> "$FAKE_LOG"; else echo "installer: raw" >> "$FAKE_LOG"; fi',
    'head -c 2000000 /dev/zero > "$f"',
    'if [ -n "$FAKE_SWAP_LOCK" ]; then echo "$FAKE_SWAP_LOCK" > "$TOOLS_LOCK/pid"; fi',
    'sleep "${FAKE_INSTALL_SLEEP:-0}"',
    'if [ -n "$FAKE_INSTALL_FAIL" ]; then rm -f "$f"; echo "Checksum verification failed" >&2; exit 1; fi',
    'mkdir -p "$HOME/.local/bin"',
    `printf '#!/bin/sh\\necho ${ VERSION }\\n' > "$HOME/.local/bin/claude"`,
    'chmod +x "$HOME/.local/bin/claude"',
    'rm -f "$f"',
    'echo "Installation complete"',
  ].join('\n'));
  exe(path.join(bin, 'curl'), [
    '#!/bin/sh',
    'for a; do url=$a; done',
    'echo "curl $url" >> "$FAKE_LOG"',
    'case "$url" in',
    `  */latest) echo ${ VERSION } ;;`,
    '  */manifest.json) cat "$FAKE_ROOT/manifest.json" ;;',
    '  */manifest.zst.json) cat "$FAKE_ROOT/manifest.zst.json" ;;',
    '  https://claude.ai/install.sh) cat "$FAKE_ROOT/install.sh" ;;',
    '  *) exit 22 ;;',
    'esac',
  ].join('\n'));
  exe(path.join(bin, 'apt-get'), [
    '#!/bin/sh',
    'echo "apt-get $*" >> "$FAKE_LOG"',
    'case "$*" in',
    `  *install*zstd*) printf '#!/bin/sh\\nexit 0\\n' > "${ bin }/zstd"; chmod +x "${ bin }/zstd" ;;`,
    `  *install*tmux*) printf '#!/bin/sh\\nexit 0\\n' > "${ bin }/tmux"; chmod +x "${ bin }/tmux" ;;`,
    'esac',
  ].join('\n'));
  exe(path.join(bin, 'npm'), '#!/bin/sh\necho "npm $*" >> "$FAKE_LOG"\necho "npm ERR! network ETIMEDOUT" >&2\nexit 1\n');
  // claude-defaults.mjs is the pod's; the fake only says it was asked.
  exe(path.join(bin, 'node'), '#!/bin/sh\necho "node $*" >> "$FAKE_LOG"\n');
  if (tmux) {
    exe(path.join(bin, 'tmux'), '#!/bin/sh\nexit 0\n');
  }
  if (kubectl) {
    exe(path.join(bin, 'kubectl'), '#!/bin/sh\nexit 0\n');
  }
  if (zstd) {
    exe(path.join(bin, 'zstd'), '#!/bin/sh\nexit 0\n');
  }
  if (claudeOnPath) {
    exe(path.join(bin, 'claude'), claudeOnPath);
  }

  return {
    root,
    bin,
    home,
    lock:     path.join(root, 'lock'),
    state:    path.join(root, 'state'),
    log:      path.join(root, 'install.log'),
    calls:    () => fs.readFileSync(log, 'utf8'),
    download: path.join(home, '.claude', 'downloads', `claude-${ VERSION }-linux-x64`),
    env:      (extra = {}) => ({
      // No /usr/local/bin: a real claude there would answer for the fake one.
      PATH:      `${ bin }:/usr/bin:/bin`,
      HOME_DIR:  home,
      TOOLS_LOCK:  path.join(root, 'lock'),
      TOOLS_STATE: path.join(root, 'state'),
      TOOLS_LOG:   path.join(root, 'install.log'),
      FAKE_LOG:  log,
      FAKE_ROOT: root,
      ...extra,
    }),
  };
}

/** Run the script as a caller (or the installer, with `--install`): its exit code, stdout and stderr. */
function run(p, extra = {}, timeoutMs = 60_000, args = []) {
  return new Promise((resolve) => {
    const child = spawn('/bin/sh', [SCRIPT, ...args], { env: p.env(extra), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);

    child.stdout.on('data', (c) => {
      out += c;
    });
    child.stderr.on('data', (c) => {
      err += c;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

/** A process that looks like an install to the lock (its command line says terminal-tools), until it is killed. */
function liveHolder() {
  const child = spawn('/bin/sh', ['-c', 'sleep 120; :', 'terminal-tools.sh', '--install'], { stdio: 'ignore' });

  return child;
}

/** Wait for the detached installer to let go of the lock, as a test that started one must before it looks. */
async function installerDone(p, ms = 30_000) {
  for (const until = Date.now() + ms; Date.now() < until;) {
    if (!fs.existsSync(p.lock) && /^step=(done|failed)$/m.test(readState(p))) {
      return;
    }
    await sleep(200);
  }
  throw new Error(`the installer did not finish: ${ readState(p) } ${ fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '' }`);
}

function readState(p) {
  return fs.existsSync(p.state) ? fs.readFileSync(p.state, 'utf8') : '';
}

test('a claude on the PATH that answers is enough: nothing is installed, and the lock is never touched', async() => {
  const p = pod({ claudeOnPath: '#!/bin/sh\necho 2.1.300\n' });
  const r = await run(p);

  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /\[tools\] ready/);
  assert.doesNotMatch(r.out, /installing/);
  assert.equal(fs.existsSync(p.lock), false);
  assert.equal(fs.existsSync(p.state), false);
  assert.doesNotMatch(p.calls(), /curl|apt-get/);
  assert.match(p.calls(), /node \/seed\/claude-defaults\.mjs/, 'the first-run answers are still written');
});

test('a claude on the PATH that does not answer is not one: the install runs', async() => {
  const p = pod({ claudeOnPath: '#!/bin/sh\nexit 1\n', zstd: true });
  const r = await run(p);

  assert.equal(r.code, 0, r.err);
  await installerDone(p);
  assert.ok(fs.existsSync(path.join(p.home, '.local', 'bin', 'claude')));
  assert.match(readState(p), /^step=done$/m);
});

test('a live holder is waited for and never taken over; a start that runs out of time exits 75 with the progress', async() => {
  const p = pod({ zstd: true });
  const holder = liveHolder();

  try {
    fs.mkdirSync(p.lock);
    fs.writeFileSync(path.join(p.lock, 'pid'), String(holder.pid));
    // The holder's download, part way: 50 MB of the compressed 151.
    fs.mkdirSync(path.dirname(p.download), { recursive: true });
    fs.writeFileSync(`${ p.download }.zst`, '');
    fs.truncateSync(`${ p.download }.zst`, 50_000_000);
    fs.writeFileSync(p.state, `pid=${ holder.pid }\nsince=1\nstep=claude\nstepSince=1\nfile=${ p.download }\ntotal=${ RAW }\nzstTotal=${ ZST }\nversion=${ VERSION }\nattempt=1\nerror=\n`);
    const started = Date.now();
    const r = await run(p, { TOOLS_WAIT: '6' });

    assert.equal(r.code, 75, r.out + r.err);
    assert.ok(Date.now() - started < 20_000);
    assert.match(r.err.trim().split('\n').pop(), /still being installed in this pod \(Claude Code, 50 of 150 MB so far\)/);
    assert.match(r.out, /another install is running, waiting for it/);
    assert.doesNotMatch(r.out, /taking it over|installing in the background/);
    // Nothing of the holder's was touched: its lock, its pid, its download.
    assert.equal(fs.readFileSync(path.join(p.lock, 'pid'), 'utf8').trim(), String(holder.pid));
    assert.equal(fs.statSync(`${ p.download }.zst`).size, 50_000_000);
    assert.doesNotMatch(p.calls(), /curl|apt-get|npm/);

    // An installer started beside it leaves at once.
    const second = await run(p, {}, 60_000, ['--install']);

    assert.equal(second.code, 0);
    assert.match(second.out, /holds the lock; leaving it to finish/);
    assert.equal(fs.readFileSync(path.join(p.lock, 'pid'), 'utf8').trim(), String(holder.pid));
  } finally {
    holder.kill('SIGKILL');
  }
});

test('a caller with no time limit waits for a live holder, then carries on once it has installed', async() => {
  const p = pod();
  const holder = liveHolder();

  fs.mkdirSync(p.lock);
  fs.writeFileSync(path.join(p.lock, 'pid'), String(holder.pid));
  const waiting = run(p);

  await sleep(2500);
  // The holder finishes: claude lands, the lock goes.
  fs.mkdirSync(path.join(p.home, '.local', 'bin'), { recursive: true });
  exe(path.join(p.home, '.local', 'bin', 'claude'), '#!/bin/sh\necho 2.1.337\n');
  holder.kill('SIGKILL');
  fs.rmSync(p.lock, { recursive: true });
  const r = await waiting;

  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /another install is running, waiting for it/);
  assert.match(r.out, /\[tools\] ready/);
  assert.doesNotMatch(p.calls(), /curl|apt-get/);
});

test('a dead holder is cleared, and the one installer installs zstd first so the download is the compressed one', async() => {
  const p = pod({ zstd: false });
  const gone = spawn('/bin/true');

  await new Promise((resolve) => gone.on('close', resolve));
  fs.mkdirSync(p.lock);
  fs.writeFileSync(path.join(p.lock, 'pid'), String(gone.pid));
  const r = await run(p);

  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /installing in the background/);
  await installerDone(p);
  const calls = p.calls();

  assert.match(calls, /apt-get .*install -y -qq zstd/);
  assert.match(calls, /installer: zst/);
  assert.doesNotMatch(calls, /installer: raw/);
  assert.ok(calls.indexOf('install -y -qq zstd') < calls.indexOf('installer: zst'));
  const state = readState(p);

  assert.match(state, /^step=done$/m);
  assert.match(state, new RegExp(`^file=${ p.download.replace(/[.]/g, '\\.') }$`, 'm'));
  assert.match(state, new RegExp(`^total=${ RAW }$`, 'm'));
  assert.match(state, new RegExp(`^zstTotal=${ ZST }$`, 'm'));
  assert.match(fs.readFileSync(p.log, 'utf8'), /the install holding this lock is gone; clearing it/);
  assert.equal(fs.existsSync(p.lock), false, 'released when done');
});

test('a start that runs out of time leaves the install it started running, and the next caller does not start another', async() => {
  const p = pod({ zstd: true });
  const r = await run(p, { TOOLS_WAIT: '3', FAKE_INSTALL_SLEEP: '6' });

  assert.equal(r.code, 75, r.out + r.err);
  assert.match(r.err, /still being installed in this pod \(Claude Code, 2 of 150 MB so far\)/);
  const again = await run(p, { TOOLS_WAIT: '30', FAKE_INSTALL_SLEEP: '6' });

  assert.equal(again.code, 0, again.out + again.err);
  assert.doesNotMatch(again.out, /installing in the background/);
  assert.equal((p.calls().match(/curl https:\/\/claude\.ai\/install\.sh/g) || []).length, 1, 'one download, whoever asks');
  await installerDone(p);
});

test('a failed install says why, in the state and to the caller, and npm is the fallback', async() => {
  const p = pod({ zstd: true });
  const r = await run(p, { FAKE_INSTALL_FAIL: '1' });

  assert.equal(r.code, 1);
  assert.match(r.err, /the install did not finish: npm: npm ERR! network ETIMEDOUT/);
  const calls = p.calls();

  assert.equal((calls.match(/curl https:\/\/claude\.ai\/install\.sh/g) || []).length, 2, 'the native installer is tried twice');
  assert.match(calls, /npm install -g --silent @anthropic-ai\/claude-code/);
  assert.match(readState(p), /^step=failed$/m);
  assert.equal(fs.existsSync(p.lock), false);
});

test('the installer releases only a lock it still owns', async() => {
  const p = pod({ zstd: true });
  const other = liveHolder();

  try {
    // Mid-install the lock names somebody else (as a takeover would have): this installer must leave it.
    // The caller waits on whoever the lock names, so it gives up on the other holder rather than waiting for ever.
    const r = await run(p, { FAKE_SWAP_LOCK: String(other.pid), TOOLS_WAIT: '8' });

    assert.ok([0, 75].includes(r.code), r.out + r.err);
    for (const until = Date.now() + 20_000; Date.now() < until && !/^step=done$/m.test(readState(p));) {
      await sleep(200);
    }
    await sleep(500);
    assert.match(readState(p), /^step=done$/m);
    assert.equal(fs.readFileSync(path.join(p.lock, 'pid'), 'utf8').trim(), String(other.pid));
  } finally {
    other.kill('SIGKILL');
  }
});

test('shell.sh bounds only a detached start, under agents-api\'s 50 s', () => {
  const shell = fs.readFileSync(path.join(here, '..', 'seed', 'shell.sh'), 'utf8');
  const state = fs.readFileSync(path.join(here, '..', 'seed', 'agent', 'state-api.mjs'), 'utf8');

  assert.match(shell, /if \[ "\$\{4:-\}" = start \]; then\n {2}TOOLS_WAIT=30\nfi\nHOME_DIR="\$HOME_DIR" TRUST_DIRS="\$WORKDIR" TOOLS_WAIT="\$TOOLS_WAIT" \/bin\/sh \/seed\/terminal-tools\.sh/);
  assert.match(state, /^const PANE_START_MS = 50_000;$/m);
});
