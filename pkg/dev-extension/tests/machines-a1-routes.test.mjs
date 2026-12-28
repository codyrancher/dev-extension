/**
 * agents-api's `/machines/*` routes (p1-plan.md section 3, step A1), served by the real state-api.mjs from a seed laid
 * out as /seed is, with stand-ins for ssh, ssh-keyscan and kubectl first on its PATH.
 *
 * What dev-api reads of them: no route answers 401, 404 or 405 for any body, since dev-api would take that for a token
 * to mint or a process to replace (dev-api/agents-api.mjs, agentsApiDecision); every refusal carries `error`, which is
 * what makes it a refusal there (agentsApiRefusal); a missing folder is 422 `{ missing: true }`; the header says
 * `machines`; and a marked password is in no answer, no log line and no process's argv or environment.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'c'.repeat(64);
const PASSWORD = crypto.randomBytes(24).toString('base64url');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let dir;
let home;
let port;
let child;
let stderr = '';

// A master makes its socket and stays until the socket goes; a client runs its command in this home with /bin/sh.
// A password master asks the askpass helper first, as ssh would, and is refused unless it was answered.
const FAKE_SSH = `#!/bin/sh
for a; do last=$a; done
sock=; op=; master=; password=
while [ $# -gt 0 ]; do
  case $1 in
    -S) sock=$2; shift ;;
    -O) op=$2; shift ;;
    -M) master=1 ;;
    -o) case $2 in PubkeyAuthentication=no) password=1 ;; esac; shift ;;
    -F) shift ;;
  esac
  shift
done
if [ "$op" = check ]; then [ -e "$sock" ]; exit $?; fi
if [ "$op" = exit ]; then rm -f "$sock"; exit 0; fi
if [ -n "$master" ]; then
  if [ -n "$password" ]; then
    said=$("$SSH_ASKPASS" "user@host's password: ") || { echo 'user@host: Permission denied (password).' >&2; exit 255; }
    [ -n "$said" ] || exit 255
  fi
  : > "$sock"
  while [ -e "$sock" ] && kill -0 ${ process.pid } 2>/dev/null; do sleep 0.1; done
  exit 255
fi
[ -e "$sock" ] || { echo 'user@host: Permission denied (publickey).' >&2; exit 255; }
cd "$HOME" && exec /bin/sh -c "$last"
`;

function freePort() {
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();

      probe.close(() => resolve(free));
    });
  });
}

async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
  });

  return { status: res.status, features: res.headers.get('x-state-features') || '', body: await res.json() };
}

before(async() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a1-routes-'));
  const seed = path.join(dir, 'seed');
  const bin = path.join(dir, 'bin');

  home = path.join(dir, 'home');
  for (const sub of [seed, bin, home, path.join(dir, 'agent', 'sessions'), path.join(dir, 'workspaces'), path.join(dir, 'proc'), path.join(home, 'proj')]) {
    fs.mkdirSync(sub, { recursive: true });
  }
  for (const name of ['state-api.mjs', 'machine-ssh.mjs', 'machine-windows.mjs', '../../machine-paths.mjs', 'machine-askpass.sh']) {
    fs.copyFileSync(path.join(PKG, 'seed/agent', name), path.join(seed, path.basename(name)));
    fs.chmodSync(path.join(seed, path.basename(name)), 0o644);
  }
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', path.join(dir, 'hostkey')]);
  const hostLine = fs.readFileSync(path.join(dir, 'hostkey.pub'), 'utf8').trim().split(' ').slice(0, 2).join(' ');

  fs.writeFileSync(path.join(bin, 'ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'ssh-keyscan'), `#!/bin/sh\nfor a; do h=$a; done\n[ "$h" = host ] && echo "host ${ hostLine }"\nexit 0\n`, { mode: 0o755 });
  // Nothing here may reach a cluster: the Secret's copy fails, which agents-api says and goes on without.
  fs.writeFileSync(path.join(bin, 'kubectl'), '#!/bin/sh\necho \'Error from server (Forbidden): not here\' >&2\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  fs.writeFileSync(path.join(dir, 'token'), TOKEN, { mode: 0o600 });
  port = await freePort();
  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      HOME:                 home,
      CLAUDE_HARNESS_API:   'http://127.0.0.1:1',
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(dir, 'token'),
      STATE_API_AGENT_ROOT: path.join(dir, 'agent'),
      STATE_API_WORKSPACES: path.join(dir, 'workspaces'),
      STATE_API_PROC:       path.join(dir, 'proc'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${ port }/served`)).ok) {
        break;
      }
    } catch {}
    await sleep(100);
  }
});

after(async() => {
  child?.kill('SIGKILL');
  // The stand-in masters end when their sockets go, which they do with the folder.
  fs.rmSync(dir, { recursive: true, force: true });
  await sleep(300);
});

const ROUTES = ['key', 'password', 'scan', 'pin', 'check', 'use-key', 'folder', 'remove', 'terminal-end'];

test('no machine route answers 401, 404 or 405, whatever it is sent, and every refusal says why', async() => {
  const unknown = 'zzzzzzzzzz';
  const bodies = [
    {}, { id: 'NOT-AN-ID' }, { id: unknown }, { id: unknown, host: '-oProxyCommand=x', port: 22, user: 'u', signIn: 'key' },
    { id: unknown, host: 'host', port: 70000, user: 'u', signIn: 'key' }, { id: unknown, host: 'host', port: 22, user: 'u', signIn: 'telnet' },
    {
      id: unknown, host: 'host', port: 22, user: 'u', signIn: 'key', folder: '~', type: 'ssh-ed25519', key: '!', terminals: ['wb-x'], session: 'wb-x', password: '',
    },
  ];

  for (const route of ROUTES) {
    for (const body of bodies) {
      const got = await post(`/machines/${ route }`, body);

      assert.ok(![401, 404, 405].includes(got.status), `${ route } ${ JSON.stringify(body) }: ${ got.status }`);
      assert.ok(got.status < 500, `${ route } ${ JSON.stringify(body) }: ${ got.status } ${ got.body.error }`);
      if (got.status >= 400) {
        assert.equal(typeof got.body.error, 'string', route);
        assert.ok(got.body.error.length > 0, route);
      }
    }
  }
  const unknownCheck = await post('/machines/check', { id: unknown, host: 'host', port: 22, user: 'u', signIn: 'key' });

  assert.equal(unknownCheck.status, 422);
  assert.equal(unknownCheck.body.unknown, true, 'an id it has no file of is 422 unknown');
});

test('a machine from key to remove over the routes: states, a 422 missing folder, the header', async() => {
  const id = 'routes0001';
  const key = await post('/machines/key', { id, name: 'box' });

  assert.equal(key.status, 200);
  assert.match(key.body.publicKey, new RegExp(`^ssh-ed25519 \\S+ workbench-${ id }$`));
  assert.ok(key.features.split(',').includes('machines'), 'X-State-Features says machines');
  assert.ok(key.features.split(',').includes('machine-panes'), 'and machine-panes, which dev-api asks before /machines/terminal-panes');
  const scanned = await post('/machines/scan', { id, host: 'host', port: 22 });

  assert.equal(scanned.status, 200);
  assert.match(scanned.body.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.equal((await post('/machines/scan', { id, host: 'elsewhere', port: 22 })).status, 422, 'no host key offered');
  assert.deepEqual((await post('/machines/pin', { id, host: 'host', port: 22, type: scanned.body.type, key: scanned.body.key })).body.pinned, true);
  const where = { id, host: 'host', port: 22, user: 'user', signIn: 'key' };
  const checked = await post('/machines/check', where);

  assert.equal(checked.status, 200);
  assert.equal(checked.body.state, 'connected', JSON.stringify(checked.body));
  const states = await (await fetch(`http://127.0.0.1:${ port }/machines/states`, { headers: { 'x-state-token': TOKEN } })).json();

  assert.equal(states.states[id].state, 'connected');
  assert.ok(!Number.isNaN(Date.parse(states.states[id].since)));
  const missing = await post('/machines/folder', { ...where, folder: '~/nothing-here' });

  assert.equal(missing.status, 422);
  assert.equal(missing.body.missing, true);
  assert.equal(missing.body.ok, false);
  assert.deepEqual((await post('/machines/folder', { ...where, folder: '~/proj' })).body.folder, fs.realpathSync(path.join(home, 'proj')));
  // Served, over the master up now: a session with no tmux there is left out.
  assert.deepEqual((await post('/machines/terminal-panes', { id, sessions: [`wb-${ id }-t1`] })).body.panes, {});
  assert.equal((await post('/machines/terminal-panes', { id, sessions: ['other'] })).status, 400);
  assert.deepEqual((await post('/machines/remove', { id, terminals: [], conversations: [] })).body.removed, true);
  assert.equal(fs.existsSync(path.join(dir, 'agent', '.machines', id)), false);
});

test('a marked password is in no answer, no log line, and no process\'s argv or environment while it signs in (M-P3)', async() => {
  const id = 'routes0002';
  const answers = [];

  answers.push(await post('/machines/password', { id, password: PASSWORD }));
  const scanned = await post('/machines/scan', { id, host: 'host', port: 22 });

  answers.push(await post('/machines/pin', { id, host: 'host', port: 22, type: scanned.body.type, key: scanned.body.key }));
  answers.push(await post('/machines/password', { id, password: `${ PASSWORD }\nsecond line` }));
  const where = { id, host: 'host', port: 22, user: 'user', signIn: 'password' };
  const checking = post('/machines/check', where);
  const seen = [];
  // Every process of this user, every 50 ms, while the master signs in and stays.
  const sample = setInterval(() => {
    for (const pid of fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
      for (const part of ['cmdline', 'environ']) {
        try {
          if (fs.readFileSync(`/proc/${ pid }/${ part }`).includes(PASSWORD)) {
            seen.push(`${ pid } ${ part }`);
          }
        } catch {}
      }
    }
  }, 50);
  const checked = await checking;

  await sleep(300);
  clearInterval(sample);
  answers.push(checked);
  assert.equal(checked.body.state, 'connected', JSON.stringify(checked.body));
  assert.deepEqual(seen, [], 'no argv or environment had it');
  assert.ok(!JSON.stringify(answers).includes(PASSWORD), 'no answer had it');
  assert.ok(!stderr.includes(PASSWORD), 'no log line had it');
  assert.ok(stderr.includes(`${ id }'s copy`), 'and that the Secret has no copy was said, without it');
  const mode = (file) => fs.statSync(file).mode & 0o777;

  assert.equal(mode(path.join(dir, 'agent', '.machines', id, 'password')), 0o600);
  assert.equal(mode(path.join(dir, 'agent', '.machines', 'askpass')), 0o700);
  await post('/machines/remove', { id, terminals: [], conversations: [] });
});

/** Another agents-api, on a seed of `files` (name → text), for as long as `use(port)` runs. */
async function servedFrom(files, use, extra = {}) {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a1-seed-'));
  const seed = path.join(own, 'seed');

  for (const sub of [seed, path.join(own, 'agent', 'sessions'), path.join(own, 'workspaces'), path.join(own, 'proc')]) {
    fs.mkdirSync(sub, { recursive: true });
  }
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(seed, name), text);
  }
  fs.writeFileSync(path.join(own, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  fs.writeFileSync(path.join(own, 'token'), TOKEN, { mode: 0o600 });
  const ownPort = await freePort();
  const served = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      HOME:                 own,
      CLAUDE_HARNESS_API:   'http://127.0.0.1:1',
      STATE_API_PORT:       String(ownPort),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(own, 'token'),
      STATE_API_AGENT_ROOT: path.join(own, 'agent'),
      STATE_API_WORKSPACES: path.join(own, 'workspaces'),
      STATE_API_PROC:       path.join(own, 'proc'),
      ...extra,
    },
    stdio: 'ignore',
  });

  try {
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${ ownPort }/served`)).ok) {
          break;
        }
      } catch {}
      await sleep(100);
    }
    await use(ownPort);
  } finally {
    served.kill('SIGKILL');
    fs.rmSync(own, { recursive: true, force: true });
  }
}

test('a machine service that answers 401, 404 or 405 is answered as 422, and a seed without one answers 422 too', async() => {
  const ask = async(at, route, body) => {
    const res = await fetch(`http://127.0.0.1:${ at }${ route }`, {
      method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, ...(body && { body: JSON.stringify(body) }),
    });

    return { status: res.status, body: await res.json() };
  };
  // Whatever the service of a later seed says, dev-api must never take it for a token or a restart.
  const stub = `export function machinesService() {
  const answer = (status) => () => ({ status, error: 'stub ' + status });
  return { key: answer(401), password: answer(404), scan: answer(405), pin: answer(404), check: answer(401), useKey: answer(405),
    folder: answer(404), remove: answer(401), terminalEnd: answer(409), states: () => ({ states: {} }), restore() {} };
}
`;

  await servedFrom({ 'machine-ssh.mjs': stub }, async(at) => {
    for (const route of ROUTES) {
      const got = await ask(at, `/machines/${ route }`, { id: 'aaaaaaaaaa' });

      assert.equal(got.status, route === 'terminal-end' ? 409 : 422, route);
      assert.match(got.body.error, /^stub /, route);
    }
  });
  await servedFrom({}, async(at) => {
    assert.deepEqual((await ask(at, '/machines/states')).body.states, {}, 'no states, and no failure');
    for (const route of ROUTES) {
      const got = await ask(at, `/machines/${ route }`, { id: 'aaaaaaaaaa' });

      assert.equal(got.status, 422, route);
      assert.match(got.body.error, /no machine-ssh\.mjs/, route);
    }
  });
});

test('a start restores the machines, and they are tidied now and then, by what dev-api has on record (V72)', async() => {
  const stub = `const did = [];
export const machinesOnRecord = async() => null;
export function machinesService({ records }) {
  const note = (what) => () => did.push(records === machinesOnRecord ? what : 'no records');
  return { restore: note('restore'), tidy: note('tidy'), states: () => ({ states: {}, did }) };
}
`;

  await servedFrom({ 'machine-ssh.mjs': stub }, async(at) => {
    let did = [];

    for (let i = 0; i < 50 && did.length < 3; i++) {
      did = (await (await fetch(`http://127.0.0.1:${ at }/machines/states`, { headers: { 'x-state-token': TOKEN } })).json()).did;
      await sleep(100);
    }
    assert.deepEqual(did.slice(0, 3), ['restore', 'tidy', 'tidy']);
  }, { STATE_API_MACHINES_TIDY_MS: '100' });
});

test('a terminal on a machine, from a seed without machine-ssh.mjs, is refused before the upgrade and says so (A2)', async() => {
  const shared = Object.fromEntries(['terminal-socket.mjs', 'conversation-id.mjs', 'dev-api/ws-frame.mjs'].map((f) => [path.basename(f), fs.readFileSync(path.join(PKG, f), 'utf8')]));

  await servedFrom(shared, async(at) => {
    const answer = await new Promise((resolve, reject) => {
      const s = net.connect(at, '127.0.0.1', () => s.write([
        'GET /machines/terminal?machine=aaaaaaaaaa&session=wb-aaaaaaaaaa-t1 HTTP/1.1', 'Host: pod', `x-state-token: ${ TOKEN }`, 'Connection: Upgrade', 'Upgrade: websocket',
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version: 13', '', '',
      ].join('\r\n')));
      let got = '';

      s.on('data', (d) => {
        got += d;
      });
      s.on('end', () => resolve(got));
      s.on('error', reject);
    });

    assert.match(answer, /^HTTP\/1\.1 501 /);
    assert.match(answer, /no machine-ssh\.mjs/);
  });
});
