/**
 * Machine terminals (designs/machines/p1-plan.md, step A2): the upgrade `/machines/terminal` served by the real
 * state-api.mjs and pty-relay.py, with a stand-in ssh first on its PATH that runs the machine's side here, in a home
 * of the `User` its config names, and the real tmux on a server of the test's own (TMUX_TMPDIR).
 *
 * What it shows: typing reaches the machine's shell, in the folder, inside the tab's tmux session (T1, T9); a closed
 * socket leaves the session, and the next socket reattaches to it (T2); terminal-end ends it (T5); a drop is asked
 * again with tmux (T3) and said as an end without it (T8); and machine terminals count against TERMINAL_MAX.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';
import { channelMessage, OP_BINARY, OP_TEXT } from '../dev-api/ws-frame.mjs';
import { TERMINAL_BASE64 } from '../terminal-socket.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'd'.repeat(64);
const HAS_TOOLS = ['python3', 'tmux'].every((tool) => spawnSync('sh', ['-c', `command -v ${ tool }`]).status === 0);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let dir;
let port;
let child;

// A master makes its socket, is listed in masters.log, and stays while the socket is there. A client runs its command
// as the config's User, in that user's home, and goes as a dropped connection does (255) once `drop` appears there.
// A terminal's (-tt) writes the names in its environment to terminal-env.
const FAKE_SSH = `#!/bin/sh
for a; do last=$a; done
sock=; op=; master=; cfg=; tt=
while [ $# -gt 0 ]; do
  case $1 in
    -S) sock=$2; shift ;;
    -O) op=$2; shift ;;
    -F) cfg=$2; shift ;;
    -M) master=1 ;;
    -tt) tt=1 ;;
    -o) shift ;;
  esac
  shift
done
if [ "$op" = check ]; then [ -e "$sock" ]; exit $?; fi
if [ "$op" = exit ]; then rm -f "$sock"; exit 0; fi
if [ -n "$master" ]; then echo "$sock" >> "$HOME/masters.log"; : > "$sock"; while [ -e "$sock" ] && kill -0 ${ process.pid } 2>/dev/null; do sleep 0.1; done; exit 255; fi
[ -e "$sock" ] || { echo 'user@host: Permission denied (publickey).' >&2; exit 255; }
[ -n "$tt" ] && env | sed 's/=.*//' | sort > "$HOME/terminal-env"
# agents-api gives ssh its own HOME and PATH and nothing else: the homes are under its HOME.
HOME=$HOME/$(sed -n 's/^User //p' "$cfg"); export HOME
TMUX_TMPDIR=$HOME/.tmux; export TMUX_TMPDIR
mkdir -p "$TMUX_TMPDIR"
cd "$HOME" || exit 1
# A command run in the background has /dev/null for its input unless it is handed the terminal by hand.
exec 9<&0
/bin/sh -c "$last" <&9 9<&- &
pid=$!
while kill -0 $pid 2>/dev/null; do
  [ -e "$HOME/drop" ] && { kill -9 $pid; exit 255; }
  sleep 0.1
done
wait $pid
`;

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();

      probe.close(() => resolve(free));
    });
  });
}

// Roomy: beside other suites a loaded pod takes seconds to draw a tmux screen.
async function until(check, what, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (await check()) {
      return;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
  });

  return { status: res.status, body: await res.json() };
}

/** A machine as dev-api adds it: a key, the scan, the pin, then the check. */
async function machine(id, user) {
  assert.equal((await post('/machines/key', { id, name: user })).status, 200);
  const scanned = (await post('/machines/scan', { id, host: 'host', port: 22 })).body;

  assert.equal((await post('/machines/pin', { id, host: 'host', port: 22, type: scanned.type, key: scanned.key })).status, 200);

  return (await post('/machines/check', { id, host: 'host', port: 22, user, signIn: 'key' })).body;
}

/** A terminal's socket as the page sees it: what is printed, each Status, and how it closed. */
function terminal(query) {
  const ws = new WebSocket(`ws://127.0.0.1:${ port }/machines/terminal?${ new URLSearchParams(query) }`, {
    protocols: [TERMINAL_BASE64], headers: { 'x-state-token': TOKEN },
  });
  const seen = { ws, out: '', statuses: [], closed: null };

  ws.binaryType = 'arraybuffer';
  ws.onmessage = (event) => {
    const got = typeof event.data === 'string' ? channelMessage(OP_TEXT, Buffer.from(event.data, 'latin1')) : channelMessage(OP_BINARY, Buffer.from(event.data));

    if (got?.channel === 1) {
      seen.out += got.data.toString('utf8');
    } else if (got?.channel === 3) {
      seen.statuses.push(JSON.parse(got.data.toString('utf8')));
    }
  };
  ws.onerror = () => {};
  ws.onclose = (event) => {
    seen.closed = { code: event.code, reason: event.reason };
  };
  seen.type = (text) => ws.send(`0${ Buffer.from(text).toString('base64') }`);
  seen.opened = new Promise((resolve) => {
    ws.addEventListener('open', () => resolve(true));
    ws.addEventListener('close', () => resolve(false));
  });

  return seen;
}

// Nothing of a tmux this test runs inside: with TMUX set, tmux talks to that server, and kill-server would end it.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TMUX')));
// The machine's own server, by its socket, which the fake ssh puts under the user's TMUX_TMPDIR.
const tmuxOf = (user, ...args) => spawnSync('tmux', ['-S', path.join(dir, 'homes', user, '.tmux', `tmux-${ process.getuid() }`, 'default'), ...args], { env: ENV, encoding: 'utf8' });

before(async() => {
  if (!HAS_TOOLS) {
    return;
  }
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a2-'));
  const seed = path.join(dir, 'seed');
  const bin = path.join(dir, 'bin');

  for (const sub of [seed, bin, path.join(dir, 'agent', 'sessions'), path.join(dir, 'workspaces'), path.join(dir, 'proc')]) {
    fs.mkdirSync(sub, { recursive: true });
  }
  for (const file of ['seed/agent/state-api.mjs', 'seed/agent/machine-ssh.mjs', 'seed/agent/machine-windows.mjs', 'machine-paths.mjs', 'seed/agent/machine-askpass.sh', 'seed/agent/pty-relay.py', 'terminal-socket.mjs', 'conversation-id.mjs', 'dev-api/ws-frame.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  // `withtmux` has the machine's tmux on its PATH; `notmux` has a PATH with a shell and nothing else of note.
  for (const user of ['withtmux', 'notmux']) {
    fs.mkdirSync(path.join(dir, 'homes', user, 'proj'), { recursive: true });
  }
  const bare = path.join(dir, 'homes', 'notmux', 'bin');

  fs.mkdirSync(bare);
  for (const tool of ['sh', 'cat', 'sed', 'tail', 'head', 'sleep']) {
    fs.symlinkSync(execFileSync('sh', ['-c', `command -v ${ tool }`], { encoding: 'utf8' }).trim(), path.join(bare, tool));
  }
  // MARK is set only by a login shell's profile.
  fs.writeFileSync(path.join(dir, 'homes', 'notmux', '.profile'), `PATH=${ bare }; export PATH; MARK=login; export MARK\n`);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', path.join(dir, 'hostkey')]);
  const hostLine = fs.readFileSync(path.join(dir, 'hostkey.pub'), 'utf8').trim().split(' ').slice(0, 2).join(' ');

  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ssh-keyscan'), `#!/bin/sh\necho "host ${ hostLine }"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'kubectl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  fs.writeFileSync(path.join(dir, 'token'), TOKEN, { mode: 0o600 });
  port = await freePort();
  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...ENV,
      PATH:                   `${ bin }:${ process.env.PATH }`,
      HOME:                   path.join(dir, 'homes'),
      CLAUDE_HARNESS_API:     'http://127.0.0.1:1',
      STATE_API_PORT:         String(port),
      STATE_API_SEED:         seed,
      STATE_API_TOKEN_FILE:   path.join(dir, 'token'),
      STATE_API_AGENT_ROOT:   path.join(dir, 'agent'),
      STATE_API_WORKSPACES:   path.join(dir, 'workspaces'),
      STATE_API_PROC:         path.join(dir, 'proc'),
      STATE_API_TERMINAL_MAX: '2',
    },
    stdio: 'ignore',
  });
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
});

after(async() => {
  child?.kill('SIGKILL');
  if (dir) {
    for (const user of ['withtmux', 'notmux']) {
      tmuxOf(user, 'kill-server');
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await sleep(200);
});

test('a terminal types into the machine\'s shell in the folder and tmux session, outlives its socket, reattaches, and ends by name (T1, T2, T5, T9)', { skip: !HAS_TOOLS && 'no python3 or tmux here' }, async() => {
  const id = 'aaaaaaaaa1';
  const session = `wb-${ id }-t1`;
  const checked = await machine(id, 'withtmux');

  assert.equal(checked.state, 'connected');
  assert.match(String(checked.tools.tmux), /^tmux /, JSON.stringify(checked));
  const first = terminal({ machine: id, session, folder: '~/proj', cols: 100, rows: 30 });

  assert.equal(await first.opened, true);
  await sleep(300);
  first.type('pwd; echo "ok-$((40 + 2))"\r');
  await until(() => first.out.includes('ok-42'), 'the typed line\'s output');
  assert.ok(first.out.includes(path.join(dir, 'homes', 'withtmux', 'proj')), 'in the folder');
  // ssh is given this process's PATH and HOME, and TERM: nothing else of agents-api's environment. LC_CTYPE is the
  // relay's Python's own (PEP 538), and stays here: ssh sends no environment with its own -F config.
  const names = fs.readFileSync(path.join(dir, 'homes', 'terminal-env'), 'utf8').trim().split('\n');

  assert.deepEqual(names.filter((n) => !['PWD', 'OLDPWD', 'SHLVL', '_', 'LC_CTYPE'].includes(n)), ['HOME', 'PATH', 'TERM']);
  assert.equal(tmuxOf('withtmux', 'list-sessions', '-F', '#{session_name} #{session_attached}').stdout.trim(), `${ session } 1`, 'inside the tab\'s session');
  // Nothing before the sleep: `top` there took the Ctrl+C below for itself, and the sleep ran on.
  first.type('sleep 600\r');
  // In the session before the socket goes, or the reattach finds an idle prompt and shows nothing of T2.
  await until(() => first.out.includes('sleep 600'), 'the long command typed');
  first.ws.close();
  await until(() => first.closed, 'the socket closed');
  await sleep(500);
  assert.equal(tmuxOf('withtmux', 'has-session', '-t', `=${ session }`).status, 0, 'the session is left running');
  const again = terminal({ machine: id, session, folder: '~/proj' });

  assert.equal(await again.opened, true);
  // Typed once tmux has drawn the screen it kept: before that, Ctrl+C ends the shell that starts tmux (exit 130).
  await until(() => again.out.includes('sleep 600'), 'the session\'s screen drawn again');
  again.type('\u0003echo "back-$((1 + 1))"\r');
  await until(() => again.out.includes('back-2'), 'the same session, reattached');
  assert.deepEqual((await post('/machines/terminal-end', { id, session })).body.ended, true);
  await until(() => again.closed, 'the terminal ends with its session');
  assert.notEqual(tmuxOf('withtmux', 'has-session', '-t', `=${ session }`).status, 0, 'and the session is gone');
});

test('a drop is asked again where tmux keeps the session (T3), and said as the end where nothing does (T8)', { skip: !HAS_TOOLS && 'no python3 or tmux here' }, async() => {
  const kept = 'aaaaaaaaa2';
  const bare = 'aaaaaaaaa3';

  await machine(kept, 'withtmux');
  assert.equal((await machine(bare, 'notmux')).tools.tmux, false);
  const withTmux = terminal({ machine: kept, session: `wb-${ kept }-t1`, folder: '~' });
  const without = terminal({ machine: bare, session: `wb-${ bare }-t1`, folder: '~/proj' });

  assert.equal(await withTmux.opened, true);
  assert.equal(await without.opened, true);
  await until(() => without.out.includes('No tmux on this machine'), 'the no-tmux line');
  without.type('echo "typed-$((2 + 3))-$MARK"\r');
  await until(() => without.out.includes('typed-5-login'), 'a login shell with no tmux');
  for (const user of ['withtmux', 'notmux']) {
    fs.writeFileSync(path.join(dir, 'homes', user, 'drop'), '');
  }
  await until(() => withTmux.closed && without.closed, 'both dropped');
  for (const user of ['withtmux', 'notmux']) {
    fs.rmSync(path.join(dir, 'homes', user, 'drop'));
  }
  assert.equal(withTmux.statuses.at(-1).details.retryAfterSeconds, 2, 'tmux kept it: the page asks again');
  assert.deepEqual([withTmux.closed.code, without.closed.code], [1012, 1000], 'closed as a restart, and as an end');
  assert.equal(without.statuses.at(-1).details?.retryAfterSeconds, undefined, 'nothing kept it: said and left');
  assert.match(without.statuses.at(-1).message, /no tmux/);
  const back = terminal({ machine: kept, session: `wb-${ kept }-t1`, folder: '~' });

  assert.equal(await back.opened, true);
  back.ws.close();
  await until(() => back.closed, 'closed');
});

test('machine terminals count against TERMINAL_MAX, and a refused one is refused before the upgrade with its status', { skip: !HAS_TOOLS && 'no python3 or tmux here' }, async() => {
  const id = 'aaaaaaaaa4';

  await machine(id, 'withtmux');
  const open = [1, 2].map((n) => terminal({ machine: id, session: `wb-${ id }-t${ n }`, folder: '~' }));

  assert.deepEqual(await Promise.all(open.map((o) => o.opened)), [true, true]);
  // The status of an upgrade asked for by hand, as dev-api asks for it: a refusal is an HTTP answer.
  const upgrade = (query) => new Promise((resolve, reject) => {
    const req = http.request({
      host:    '127.0.0.1',
      port,
      path:    `/machines/terminal?${ new URLSearchParams(query) }`,
      headers: {
        'x-state-token': TOKEN, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13',
      },
    });

    req.on('upgrade', (res, socket) => resolve(socket.destroy() && 101));
    req.on('response', (res) => resolve(res.resume() && res.statusCode));
    req.on('error', reject);
    req.end();
  });

  assert.equal(await upgrade({ machine: id, session: `wb-${ id }-t3`, folder: '~' }), 429, 'the third, past the most');
  for (const o of open) {
    o.ws.close();
  }
  await until(() => open.every((o) => o.closed), 'closed');
  await sleep(300);
  assert.equal(await upgrade({ machine: 'zzzzzzzzzz', session: 'wb-zzzzzzzzzz-t1', folder: '~' }), 422, 'a machine with no pin');
  assert.equal(await upgrade({ machine: id, session: `wb-${ id }`, folder: '~' }), 400, 'not one of its sessions');
  const served = await (await fetch(`http://127.0.0.1:${ port }/served`)).json();

  assert.ok(JSON.stringify(served).includes('WS /machines/terminal'), 'counted as its own route');
});

test('a closed terminal gives its place on the connection back: the eighth in turn opens no second master (M-P2)', { skip: !HAS_TOOLS && 'no python3 or tmux here' }, async() => {
  const id = 'aaaaaaaaa5';

  await machine(id, 'withtmux');
  const masters = () => fs.readFileSync(path.join(dir, 'homes', 'masters.log'), 'utf8').split('\n').filter((l) => l.includes(`/${ id }/`));

  assert.equal(masters().length, 1);
  for (let n = 1; n <= 8; n++) {
    const tab = terminal({ machine: id, session: `wb-${ id }-t${ n }`, folder: '~' });

    assert.equal(await tab.opened, true, `the ${ n }th`);
    tab.ws.close();
    await until(() => tab.closed, 'closed');
  }
  await sleep(300);
  assert.equal(masters().length, 1, 'all eight on the first connection');
});

test('a terminal in a folder that has gone ends with what cd said, and nothing is typed into the home', { skip: !HAS_TOOLS && 'no python3 or tmux here' }, async() => {
  const id = 'aaaaaaaaa6';

  await machine(id, 'withtmux');
  const tab = terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~/gone' });

  await until(() => tab.closed, 'it ends');
  assert.match(tab.out, /gone/);
  assert.equal(tab.statuses.at(-1).details.causes[0].message, '1');
  assert.notEqual(tmuxOf('withtmux', 'has-session', '-t', `=wb-${ id }-t1`).status, 0, 'no session made');
});
