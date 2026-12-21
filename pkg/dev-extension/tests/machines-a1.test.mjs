/**
 * Machines in agents-api (designs/machines/p1-plan.md, step A1): seed/agent/machine-ssh.mjs against a stand-in machine.
 *
 * The injected spawn stands in for ssh and ssh-keyscan and nothing else: ssh-keygen is the real one, the askpass
 * helper is the real seed file run by the real /bin/sh, and what a client runs on the machine is run by the real
 * /bin/sh in a home of the test's own, so the probe, the folder, the authorized_keys append and the remove are the
 * scripts the machine would run. The stand-in machine reads the options ssh was given the way sshd and ssh would: the
 * pinned known_hosts against its host key, the key against its authorized_keys, the askpass answer against its
 * password.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { execFileSync, spawn as realSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { terminalRefusal } from '../terminal-socket.mjs';
import {
  MACHINES_CLIENT, MACHINES_TABS_PER_MASTER, machinesAppendKey, machinesFailure, machinesQuote, machinesSecretStore, machinesService, machinesTools,
} from '../seed/agent/machine-ssh.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.join(PKG, 'seed', 'agent');
const ASKPASS = path.join(SEED, 'machine-askpass.sh');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ids = 0;
const newId = () => `m${ String(++ids).padStart(3, '0') }${ crypto.randomBytes(3).toString('hex') }`;

async function until(check, what, ms = 5_000) {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    if (await check()) {
      return;
    }
    await sleep(20);
  }
  assert.fail(`timed out waiting for ${ what }`);
}

function hostKey(dir, name) {
  const file = path.join(dir, name);

  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file]);
  const [type, key] = fs.readFileSync(`${ file }.pub`, 'utf8').trim().split(' ');
  const fingerprint = execFileSync('ssh-keygen', ['-lf', `${ file }.pub`], { encoding: 'utf8' }).split(' ')[1];

  return { type, key, fingerprint };
}

/** The option ssh was given last for `name` (`-o Name=value`), the way ssh takes the first one it reads from argv. */
function option(args, name) {
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '-o' && args[i + 1].toLowerCase().startsWith(`${ name.toLowerCase() }=`)) {
      return args[i + 1].slice(name.length + 1);
    }
  }

  return '';
}

function child(pid) {
  const proc = new EventEmitter();

  proc.pid = pid;
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.input = '';
  proc.stdin = new Writable({
    write(chunk, enc, done) {
      proc.input += chunk;
      done();
    },
  });
  proc.unref = () => {};
  proc.end = (code, out = '', err = '') => {
    if (proc.ended) {
      return;
    }
    proc.ended = true;
    proc.stdout.end(out);
    proc.stderr.end(err);
    setImmediate(() => {
      proc.emit('exit', code, null);
      proc.emit('close', code, null);
    });
  };
  proc.kill = () => proc.end(null);

  return proc;
}

/**
 * A stand-in machine and the spawn that reaches it. `accepts` is sshd's methods for the user, in sshd's words.
 * `reach` is `yes`, `name`, `refused` or `timeout`. Every spawn is recorded, argv and env, for the leak checks.
 */
function rig(t, { accepts = ['publickey'], password = crypto.randomBytes(24).toString('base64url'), prompt = 'password' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a1-'));
  const home = path.join(dir, 'home');
  const stubs = path.join(dir, 'stubs');
  const root = path.join(dir, 'agent', '.machines');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of [home, stubs, path.join(home, '.local', 'bin'), path.join(home, 'proj'), path.join(dir, 'keys')]) {
    fs.mkdirSync(sub, { recursive: true });
  }
  // The machine's login shell finds tmux on its PATH and claude only where claude's installer puts it (M8).
  fs.writeFileSync(path.join(home, '.profile'), `PATH=${ stubs }:/usr/bin:/bin; export PATH\n`);
  fs.writeFileSync(path.join(stubs, 'tmux'), `#!/bin/sh\n[ "$1" = -V ] && { echo 'tmux 3.3a'; exit 0; }\necho "$*" >> ${ dir }/tmux.log\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.local', 'bin', 'claude'), '#!/bin/sh\necho \'2.1.353 (Claude Code)\'\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'afile'), 'not a folder\n');
  const machine = {
    dir, home, root, accepts, password, prompt, reach: 'yes', key: hostKey(path.join(dir, 'keys'), 'host'),
    calls: [], masters: new Set(), signIns: 0, failedSignIns: 0, accepted: 0,
  };
  const store = { data: {}, puts: [], drops: [] };

  machine.store = {
    async get(id) {
      return { key: store.data[`${ id }.key`] || '', password: store.data[`${ id }.password`] || '' };
    },
    async put(id, values) {
      store.puts.push({ id, names: Object.keys(values) });
      for (const [name, value] of Object.entries(values)) {
        store.data[`${ id }.${ name }`] = value;
      }

      return true;
    },
    async drop(id, names = ['key', 'password']) {
      store.drops.push({ id, names });
      for (const name of names) {
        delete store.data[`${ id }.${ name }`];
      }

      return true;
    },
  };
  machine.secret = store;

  /** sshd's answer to a sign-in, as the options ask for it: true, or the words ssh would say. */
  async function signIn(args, env) {
    const methods = `${ machine.accepts.join(',') }`;
    const denied = `user@host: Permission denied (${ methods }).`;

    if (option(args, 'PubkeyAuthentication') === 'yes' && machine.accepts.includes('publickey')) {
      const file = option(args, 'IdentityFile');
      const pub = fs.existsSync(`${ file }.pub`) ? fs.readFileSync(`${ file }.pub`, 'utf8').trim().split(' ').slice(0, 2).join(' ') : '';
      const authorized = fs.existsSync(path.join(home, '.ssh', 'authorized_keys')) ? fs.readFileSync(path.join(home, '.ssh', 'authorized_keys'), 'utf8') : '';

      machine.signIns++;
      if (pub && authorized.split('\n').some((l) => l.startsWith(pub))) {
        machine.accepted++;

        return true;
      }
      machine.failedSignIns++;

      return denied;
    }
    const passwordMethod = machine.accepts.find((a) => a === 'password' || a === 'keyboard-interactive');

    if (option(args, 'PubkeyAuthentication') === 'no' && passwordMethod) {
      assert.equal(env.SSH_ASKPASS_REQUIRE, 'force');
      assert.equal(option(args, 'NumberOfPasswordPrompts'), '1');
      const asked = machine.prompt === 'password'
        ? (passwordMethod === 'password' ? 'user@host\'s password: ' : '(user@host) Password: ')
        : machine.prompt;
      const answer = await new Promise((resolve) => {
        const p = realSpawn(env.SSH_ASKPASS, [asked], { env, stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';

        p.stdout.on('data', (d) => {
          out += d;
        });
        p.on('close', (code) => resolve(code === 0 ? out.split('\n')[0] : null));
      });

      machine.signIns++;
      if (answer === machine.password) {
        machine.accepted++;

        return true;
      }
      machine.failedSignIns++;

      return `user@host: Permission denied (${ methods }).`;
    }

    return denied;
  }

  /** What ssh says before it signs in at all: the address, then the pinned key. */
  function reachable(args) {
    const config = fs.readFileSync(args[args.indexOf('-F') + 1], 'utf8');
    const port = /Port (\d+)/.exec(config)[1];

    if (machine.reach === 'name') {
      return 'ssh: Could not resolve hostname nohost.test: Name or service not known';
    }
    if (machine.reach === 'refused') {
      return `ssh: connect to host host port ${ port }: Connection refused`;
    }
    if (machine.reach === 'timeout') {
      return `ssh: connect to host host port ${ port }: Connection timed out`;
    }
    const knownFile = /UserKnownHostsFile (\S+)/.exec(config)[1];
    const pinnedLine = fs.existsSync(knownFile) ? fs.readFileSync(knownFile, 'utf8').trim().split(' ') : [];

    assert.match(config, /StrictHostKeyChecking yes/);
    if (pinnedLine[2] !== machine.key.key) {
      return [
        '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
        '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @',
        '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@',
        'IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!',
        'The fingerprint for the ED25519 key sent by the remote host is',
        `${ machine.key.fingerprint }.`,
        'Host key for wb-x has changed and you have requested strict checking.',
        'Host key verification failed.',
      ].join('\n');
    }

    return '';
  }

  const spawn = (cmd, args, opts = {}) => {
    machine.calls.push({ cmd, args: [...args], env: { ...(opts.env || {}) } });
    // The Secret is the injected store's: nothing here reaches a cluster.
    assert.notEqual(cmd, 'kubectl');
    if (cmd === 'ssh-keygen') {
      return realSpawn(cmd, args, opts);
    }
    const proc = child(90_000 + machine.calls.length);

    if (cmd === 'ssh-keyscan') {
      setImmediate(() => {
        if (machine.reach !== 'yes') {
          proc.end(0, '', machine.reach === 'name' ? 'getaddrinfo nohost.test: Name or service not known\n' : machine.reach === 'refused' ? 'connect (`host\'): Connection refused\n' : '');
        } else {
          proc.end(0, `# host:22 SSH-2.0-OpenSSH_9.2p1\nhost ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQDstandin\nhost ${ machine.key.type } ${ machine.key.key }\n`, '');
        }
      });

      return proc;
    }
    assert.equal(cmd, 'ssh');
    const socket = args.includes('-S') ? args[args.indexOf('-S') + 1] : '';

    if (args.includes('-O')) {
      const verb = args[args.indexOf('-O') + 1];

      setImmediate(() => {
        // As ssh does, it reads its -F config first, and without one it reaches no socket.
        if (!fs.existsSync(args[args.indexOf('-F') + 1])) {
          proc.end(255, '', 'Can\'t open user config file: No such file or directory\n');

          return;
        }
        if (verb === 'exit') {
          machine.masters.delete(socket);
          fs.rmSync(socket, { force: true });
        }
        proc.end(machine.masters.has(socket) ? 0 : 255, '', machine.masters.has(socket) ? 'Master running\n' : 'Control socket connect: No such file or directory\n');
      });

      return proc;
    }
    if (args.includes('-M')) {
      // A master: its stderr is a file of agents-api's, which outlives agents-api.
      const logFile = fs.readlinkSync(`/proc/self/fd/${ opts.stdio[2] }`);

      assert.deepEqual(opts.stdio.slice(0, 2), ['ignore', 'ignore'], 'a master has no TTY and no input');
      assert.equal(opts.detached, true);
      proc.drop = (words = 'Timeout, server host not responding.') => {
        machine.masters.delete(socket);
        fs.rmSync(socket, { force: true });
        fs.appendFileSync(logFile, `${ words }\n`);
        proc.end(255);
      };
      // ssh takes a moment to end on SIGTERM, and its socket goes as it does.
      proc.kill = () => setTimeout(() => {
        machine.masters.delete(socket);
        fs.rmSync(socket, { force: true });
        proc.end(null);
      }, 30);
      setImmediate(async() => {
        const before = reachable(args);
        const signed = before || await signIn(args, opts.env);

        if (signed === true) {
          machine.masters.add(socket);
          machine.lastMaster = proc;
          fs.writeFileSync(socket, '');
        } else {
          fs.appendFileSync(logFile, `${ signed }\n`);
          proc.end(255);
        }
      });

      return proc;
    }
    if (option(args, 'ControlPath') === 'none') {
      // A fresh connection of its own (use a key instead): signs in, and runs `true`.
      setImmediate(async() => {
        const before = reachable(args);
        const signed = before || await signIn(args, opts.env);

        proc.end(signed === true ? 0 : 255, '', signed === true ? '' : `${ signed }\n`);
      });

      return proc;
    }
    // A client of a master: what it runs, run here by the real /bin/sh in the machine's home.
    setImmediate(() => {
      if (!machine.masters.has(socket)) {
        proc.end(255, '', 'user@host: Permission denied (publickey).\n');

        return;
      }
      const remote = realSpawn('/bin/sh', ['-c', args[args.length - 1]], {
        cwd: home, env: { HOME: home, SHELL: '/bin/sh', USER: 'user', PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';

      remote.stdout.on('data', (d) => {
        out += d;
      });
      remote.stderr.on('data', (d) => {
        err += d;
      });
      remote.on('close', (code) => proc.end(code, out, err));
    });

    return proc;
  };

  machine.spawn = spawn;
  machine.service = (extra = {}) => machinesService({
    root, seed: SEED, spawn, store: machine.store, pollMs: 10, connectMs: 3_000, clientMs: 8_000, watchMs: 100, backoffMs: [60, 120, 240], ...extra,
  });
  machine.svc = machine.service();
  machine.where = (id, signIn = 'key') => ({ id, host: 'host', port: 22, user: 'user', signIn });
  /** A machine added, scanned and pinned, as dev-api does it before the first check. */
  machine.add = async(id, signIn = 'key') => {
    if (signIn === 'key') {
      const made = await machine.svc.key({ id, name: 'box' });

      assert.equal(made.status, 200);
    } else {
      assert.equal((await machine.svc.password({ id, password: machine.password })).status, 200);
    }
    const scanned = await machine.svc.scan({ id, host: 'host', port: 22 });

    assert.equal(scanned.status, 200, JSON.stringify(scanned));
    assert.equal((await machine.svc.pin({ id, host: 'host', port: 22, type: scanned.type, key: scanned.key })).status, 200);

    return scanned;
  };
  machine.authorize = (id) => {
    fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
    fs.appendFileSync(path.join(home, '.ssh', 'authorized_keys'), fs.readFileSync(path.join(root, id, 'key.pub'), 'utf8'));
  };
  machine.masterCalls = () => machine.calls.filter((c) => c.cmd === 'ssh' && c.args.includes('-M'));

  return machine;
}

const mode = (file) => fs.statSync(file).mode & 0o777;

/* ── The askpass helper ─────────────────────────────────────────────────────────────────────── */

function askpass(t, prompt, { file = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-askpass-'));
  const secret = crypto.randomBytes(24).toString('base64url');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (file) {
    fs.writeFileSync(path.join(dir, 'password'), secret, { mode: 0o600 });
  }
  let out = '';

  try {
    out = execFileSync('/bin/sh', [ASKPASS, prompt], {
      encoding: 'utf8', env: { PATH: '/usr/bin:/bin', MACHINE_PASSWORD_FILE: path.join(dir, 'password'), MACHINE_REFUSED_FILE: path.join(dir, 'refused') },
    });

    return { code: 0, out, secret, refused: fs.existsSync(path.join(dir, 'refused')) ? fs.readFileSync(path.join(dir, 'refused'), 'utf8') : null };
  } catch (e) {
    return { code: e.status, out: String(e.stdout || ''), secret, refused: fs.existsSync(path.join(dir, 'refused')) ? fs.readFileSync(path.join(dir, 'refused'), 'utf8') : null };
  }
}

test('the askpass helper answers a password prompt in either case, with the file\'s password and nothing more', (t) => {
  for (const prompt of ['dev@sshd.example\'s password: ', '(kbdint@sshd.example) Password: ', 'Password:', 'PASSWORD:\t']) {
    const got = askpass(t, prompt);

    assert.equal(got.code, 0, prompt);
    assert.equal(got.out, got.secret, `${ prompt }: the password, exactly`);
    assert.equal(got.refused, null);
  }
});

test('the askpass helper refuses any other prompt, and leaves the prompt for the machine\'s state', (t) => {
  for (const prompt of ['Verification code: ', 'Enter passphrase for key: ', 'One-time password (OATH) for `dev\': ', 'password: please type the code:']) {
    const got = askpass(t, prompt);

    assert.equal(got.code, 1, prompt);
    assert.equal(got.out, '', `${ prompt }: nothing said`);
    assert.equal(got.refused, `${ prompt }\n`);
  }
  assert.equal(askpass(t, 'dev@host\'s password: ', { file: false }).code, 1, 'no password file: no answer');
});

/* ── Keys, passwords, pins ──────────────────────────────────────────────────────────────────── */

test('a key is made once per machine, at 0600 in a 0700 folder, and its line is all anyone is told (M1, M2, X8)', async(t) => {
  const m = rig(t);
  const a = newId();
  const b = newId();
  const first = await m.svc.key({ id: a, name: 'box' });
  const again = await m.svc.key({ id: a, name: 'box' });
  const other = await m.svc.key({ id: b, name: 'box' });

  assert.equal(first.status, 200);
  assert.match(first.publicKey, new RegExp(`^ssh-ed25519 [A-Za-z0-9+/]+=* workbench-${ a }$`));
  assert.equal(again.publicKey, first.publicKey, 'asked again, the same key');
  assert.notEqual(other.publicKey, first.publicKey, 'another machine, another key');
  assert.equal(mode(m.root), 0o700);
  assert.equal(mode(path.join(m.root, a)), 0o700);
  assert.equal(mode(path.join(m.root, a, 'key')), 0o600);
  assert.equal(fs.statSync(path.join(m.root, a, 'key')).uid, process.getuid(), 'owned by agents-api\'s user');
  const secretKey = fs.readFileSync(path.join(m.root, a, 'key'), 'utf8');

  assert.ok(!JSON.stringify([first, again, other]).includes('PRIVATE KEY'));
  assert.equal(m.secret.data[`${ a }.key`], secretKey, 'the Secret has the copy');
  assert.ok(!JSON.stringify(m.calls).includes(secretKey.split('\n')[1]), 'and no argv or env had it');
});

test('a key whose disk copy is gone is pulled back from the Secret, the same key', async(t) => {
  const m = rig(t);
  const id = newId();
  const first = await m.svc.key({ id, name: 'box' });

  fs.rmSync(path.join(m.root, id, 'key'));
  fs.rmSync(path.join(m.root, id, 'key.pub'));
  const back = await m.service().key({ id, name: 'box' });

  assert.equal(back.publicKey, first.publicKey);
  assert.equal(mode(path.join(m.root, id, 'key')), 0o600);
});

test('a password is kept at 0600 and in the Secret, and is in no answer, argv or env (M-P3, X8)', async(t) => {
  const m = rig(t, { accepts: ['password'] });
  const id = newId();

  assert.deepEqual(await m.svc.password({ id, password: m.password }), { status: 200, kept: true });
  assert.equal(fs.readFileSync(path.join(m.root, id, 'password'), 'utf8'), m.password);
  assert.equal(mode(path.join(m.root, id, 'password')), 0o600);
  assert.equal(m.secret.data[`${ id }.password`], m.password);
  for (const bad of ['two\nlines', '', 'x'.repeat(4097), 42]) {
    const refused = await m.svc.password({ id, password: bad });

    assert.equal(refused.status, 400);
    assert.ok(!JSON.stringify(refused).includes('two'), 'the refusal says nothing of it');
  }
  await m.add(id, 'password');
  const checked = await m.svc.check(m.where(id, 'password'));

  assert.equal(checked.state, 'connected', JSON.stringify(checked));
  assert.equal(mode(path.join(m.root, 'askpass')), 0o700, 'the askpass copy is 0700');
  assert.ok(!JSON.stringify(m.calls).includes(m.password), 'no argv or env given to spawn has the password');
  assert.ok(!JSON.stringify(checked).includes(m.password));
  const master = m.masterCalls()[0];

  assert.deepEqual(Object.keys(master.env).sort(), ['HOME', 'MACHINE_PASSWORD_FILE', 'MACHINE_REFUSED_FILE', 'PATH', 'SSH_ASKPASS', 'SSH_ASKPASS_REQUIRE']);
  assert.equal(master.env.MACHINE_PASSWORD_FILE, path.join(m.root, id, 'password'));
});

test('scan answers the offered key and its SHA256 fingerprint, and sends no sign-in; a check before the pin sends nothing at all (M3)', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.svc.key({ id, name: 'box' });
  const scanned = await m.svc.scan({ id, host: 'host', port: 22 });

  assert.deepEqual(scanned, { status: 200, type: m.key.type, key: m.key.key, fingerprint: m.key.fingerprint }, 'ed25519 first, as ssh-keygen -lf says it');
  const checked = await m.svc.check(m.where(id));

  assert.equal(checked.status, 422);
  // A terminal or chat asks for its place on a master without a check first (step A2), and is refused the same way.
  const placed = await m.svc.acquire(id);

  assert.equal(placed.status, 409);
  assert.equal(placed.state, 'new');
  assert.equal(m.calls.filter((c) => c.cmd === 'ssh').length, 0, 'no ssh at all before the pin');
  assert.equal(m.signIns, 0);
  assert.equal((await m.svc.pin({ id, host: 'host', port: 22, type: 'ssh-ed25519', key: '!!' })).status, 400);
});

/* ── States ─────────────────────────────────────────────────────────────────────────────────── */

test('a key machine connects once its line is in authorized_keys, and the check reads the tools by the login shell (M6, M8)', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  const refused = await m.svc.check(m.where(id));

  assert.equal(refused.state, 'key-refused');
  assert.equal(refused.detail.methods, 'publickey');
  m.authorize(id);
  const checked = await m.svc.check(m.where(id));

  assert.deepEqual(checked, { status: 200, state: 'connected', detail: {}, tools: { tmux: 'tmux 3.3a', claude: '2.1.353 (Claude Code)', agy: false } });
  const master = m.masterCalls().at(-1).args;

  for (const [name, value] of [['BatchMode', 'yes'], ['IdentitiesOnly', 'yes'], ['PasswordAuthentication', 'no'], ['KbdInteractiveAuthentication', 'no'], ['IdentityAgent', 'none']]) {
    assert.equal(option(master, name), value, name);
  }
  assert.ok(master.includes('-M') && master.includes('-N') && master.includes('-T'));
  const config = fs.readFileSync(path.join(m.root, id, 'config'), 'utf8');

  for (const line of ['StrictHostKeyChecking yes', 'GlobalKnownHostsFile /dev/null', 'ServerAliveInterval 10', `HostKeyAlgorithms ${ m.key.type }`, `UserKnownHostsFile ${ path.join(m.root, id, 'known_hosts') }`]) {
    assert.ok(config.split('\n').includes(line), line);
  }
  const client = m.calls.filter((c) => c.cmd === 'ssh' && !c.args.includes('-M') && !c.args.includes('-O')).at(-1).args;

  assert.equal(option(client, 'ControlMaster'), 'no');
  assert.equal(option(client, 'PubkeyAuthentication'), 'no', 'a client has nothing to sign in with');
});

test('a refused sign-in is never tried again by itself (R5)', async(t) => {
  const m = rig(t, { accepts: ['password'] });
  const id = newId();

  m.password = 'the-new-one';
  await m.add(id, 'password');
  m.password = crypto.randomBytes(24).toString('base64url');
  const checked = await m.svc.check(m.where(id, 'password'));

  assert.equal(checked.state, 'password-refused');
  assert.equal(m.failedSignIns, 1, 'one try, one failed line (M-P4)');
  await sleep(600);
  assert.equal(m.masterCalls().length, 1, 'and nothing tried again');
  assert.equal(m.svc.states().states[id].state, 'password-refused');
});

test('a prompt that is not a password\'s is not answered, and the state names it (M-P4)', async(t) => {
  const m = rig(t, { accepts: ['keyboard-interactive'], prompt: 'Verification code: ' });
  const id = newId();

  await m.add(id, 'password');
  const checked = await m.svc.check(m.where(id, 'password'));

  assert.equal(checked.state, 'password-refused');
  assert.equal(checked.detail.prompt, 'Verification code:');
});

test('a kbdint machine signs in with its `Password: ` prompt (M-P1)', async(t) => {
  const m = rig(t, { accepts: ['keyboard-interactive'] });
  const id = newId();

  await m.add(id, 'password');
  assert.equal((await m.svc.check(m.where(id, 'password'))).state, 'connected');
  assert.equal(option(m.masterCalls()[0].args, 'PreferredAuthentications'), 'keyboard-interactive,password');
});

test('a changed host key is host-key-changed with both fingerprints, sends no sign-in, and is not tried again (M5)', async(t) => {
  const m = rig(t);
  const id = newId();
  const pinnedKey = await m.add(id);

  m.authorize(id);
  m.key = hostKey(path.join(m.dir, 'keys'), 'rekeyed');
  const checked = await m.svc.check(m.where(id));

  assert.equal(checked.state, 'host-key-changed');
  assert.equal(checked.detail.pinned, pinnedKey.fingerprint);
  assert.equal(checked.detail.offered, m.key.fingerprint);
  assert.equal(m.signIns, 0, 'nothing signed in');
  await sleep(600);
  assert.equal(m.masterCalls().length, 1);
  // Only a new pin re-pins; then it connects.
  const scanned = await m.svc.scan({ id, host: 'host', port: 22 });

  await m.svc.pin({ id, host: 'host', port: 22, type: scanned.type, key: scanned.key });
  assert.equal((await m.svc.check(m.where(id))).state, 'connected');
});

test('an unreachable machine says which, is tried again by itself, and is connected once it answers (M7, M11)', async(t) => {
  for (const [reach, why] of [['name', 'name'], ['refused', 'refused'], ['timeout', 'timeout']]) {
    const m = rig(t);
    const id = newId();

    await m.add(id);
    m.authorize(id);
    m.reach = reach;
    const checked = await m.svc.check(m.where(id));

    assert.equal(checked.state, 'unreachable', reach);
    assert.equal(checked.detail.why, why);
    await until(() => m.masterCalls().length >= 3, `${ reach }: retries`);
    m.reach = 'yes';
    await until(() => m.svc.states().states[id]?.state === 'connected', `${ reach }: connected without a check`);
  }
});

test('a master that drops is unreachable in /machines/states without a check, and comes back by itself (M11)', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  assert.equal((await m.svc.check(m.where(id))).state, 'connected');
  const before = m.svc.states().states[id];

  assert.equal(before.state, 'connected');
  m.reach = 'timeout';
  m.lastMaster.drop();
  await until(() => m.svc.states().states[id]?.state === 'unreachable', 'the drop seen');
  assert.equal(m.svc.states().states[id].detail.why, 'timeout');
  assert.ok(Date.parse(m.svc.states().states[id].since) >= Date.parse(before.since));
  m.reach = 'yes';
  await until(() => m.svc.states().states[id]?.state === 'connected', 'back by itself');

  // A connection that ends on anything but the network waits for the person (R5).
  const masters = m.masterCalls().length;

  m.lastMaster.drop('Host key verification failed.');
  await until(() => m.svc.states().states[id]?.state === 'host-key-changed', 'the second drop seen');
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(m.masterCalls().length, masters, 'and not tried again');
});

/* ── Masters ────────────────────────────────────────────────────────────────────────────────── */

test('a master takes 7 sessions, and the next opens a second, which signs in once more (M-P2)', async(t) => {
  const m = rig(t, { accepts: ['password'] });
  const id = newId();

  // sshd's MaxSessions is 10 and a check needs room, so the plan's number, not whatever the module says.
  assert.equal(MACHINES_TABS_PER_MASTER, 7);
  await m.add(id, 'password');
  assert.equal((await m.svc.check(m.where(id, 'password'))).state, 'connected');
  const held = [];

  for (let i = 0; i < 7; i++) {
    held.push(await m.svc.acquire(id));
  }
  assert.ok(held.every((h) => h.status === 200 && h.socket));
  assert.equal(new Set(held.map((h) => h.socket)).size, 1);
  assert.equal(m.accepted, 1, 'seven sessions, one sign-in');
  const eighth = await m.svc.acquire(id);

  assert.notEqual(eighth.socket, held[0].socket, 'the eighth is on a second master');
  assert.equal(m.accepted, 2);
  held[0].release();
  held[0].release();
  assert.equal((await m.svc.acquire(id)).socket, held[0].socket, 'a place freed on the first is used again');
  assert.equal((await m.svc.acquire(id)).socket, eighth.socket, 'and only one place: a release said twice frees it once');
});

test('a restarted agents-api keeps a master that is still running, and signs in again for none', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  const masters = m.masterCalls().length;
  const later = m.service();

  await later.restore();
  await until(() => later.states().states[id]?.state === 'connected', 'restored');
  assert.equal(m.masterCalls().length, masters, 'no new master');
  assert.equal((await later.check(m.where(id))).state, 'connected');

  // The master it kept is one it did not start, so it is asked now and then whether it is still there.
  m.reach = 'timeout';
  m.lastMaster.drop();
  await until(() => later.states().states[id]?.state === 'unreachable', 'a kept master\'s drop seen');
});

test('removing a machine ends a master from before a restart through its socket, before its folder goes', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  const later = m.service();

  await later.restore();
  await until(() => later.states().states[id]?.state === 'connected', 'restored');
  assert.equal(m.masters.size, 1);
  assert.equal((await later.remove({ id, terminals: [] })).removed, true);
  assert.equal(m.masters.size, 0, 'no master left holding a connection');
  assert.equal(fs.existsSync(path.join(m.root, id)), false);
});

test('a new pin ends a master from before a restart through its socket, before its config is written again', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  const later = m.service();

  await later.restore();
  await until(() => later.states().states[id]?.state === 'connected', 'restored');
  assert.equal((await later.pin({ id, host: 'host', port: 22, type: m.key.type, key: m.key.key })).status, 200);
  assert.equal(m.masters.size, 0, 'what was connected to the old pin is not left running');
});

test('a restarted agents-api reaches again a machine that was connected, and leaves a refused one for the person', async(t) => {
  const m = rig(t);
  const id = newId();
  const refused = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  await m.add(refused);
  assert.equal((await m.svc.check(m.where(refused))).state, 'key-refused');
  // Its master gone with the pod's restart, so the folder says connected and no socket answers.
  fs.rmSync(path.join(m.root, id, 'm0'));
  const masters = m.masterCalls().length;
  const later = m.service();

  await later.restore();
  await until(() => later.states().states[id]?.state === 'connected' && m.masterCalls().length === masters + 1, 'reached again');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(later.states().states[refused].state, 'key-refused');
  assert.equal(m.masterCalls().length, masters + 1, 'one new master, and none for the refused machine');
});

test('the backoff starts again from its first step once a retry has connected', async(t) => {
  const delays = [];
  const timers = {
    ...globalThis,
    setTimeout: (fn, ms) => {
      delays.push(ms);

      return setTimeout(fn, ms > 500 ? 20 : ms);
    },
    clearTimeout, setInterval, clearInterval,
  };
  const m = rig(t);
  const svc = m.service({ timers, backoffMs: [601, 602, 603] });
  const id = newId();

  await m.add(id);
  m.authorize(id);
  m.reach = 'timeout';
  assert.equal((await svc.check(m.where(id))).state, 'unreachable');
  await until(() => delays.includes(603), 'three retries');
  m.reach = 'yes';
  await until(() => svc.states().states[id]?.state === 'connected', 'connected by a retry');
  const from = delays.length;

  m.reach = 'timeout';
  m.lastMaster.drop();
  await until(() => delays.slice(from).some((ms) => ms > 600), 'a retry after the drop');
  assert.equal(delays.slice(from).find((ms) => ms > 600), 601);
});

/* ── Use a key, folders, remove ─────────────────────────────────────────────────────────────── */

test('use a key: one line appended however often, nothing else changed, then the key alone; the password goes (M-P5)', async(t) => {
  const m = rig(t, { accepts: ['publickey', 'password'] });
  const id = newId();
  const keys = path.join(m.home, '.ssh', 'authorized_keys');

  fs.mkdirSync(path.dirname(keys), { recursive: true });
  // A last line with no newline: the new line must not be joined to it.
  fs.writeFileSync(keys, 'ssh-ed25519 AAAAotherkey someone');
  await m.add(id, 'password');
  await m.svc.key({ id, name: 'box' });
  const line = fs.readFileSync(path.join(m.root, id, 'key.pub'), 'utf8').trim();
  const first = await m.svc.useKey({ id, host: 'host', port: 22, user: 'user' });

  assert.deepEqual(first, { status: 200, accepted: true });
  assert.equal(fs.readFileSync(keys, 'utf8'), `ssh-ed25519 AAAAotherkey someone\n${ line }\n`);
  assert.equal(fs.existsSync(path.join(m.root, id, 'password')), false, 'the pod copy of the password is gone');
  assert.deepEqual(m.secret.drops.at(-1), { id, names: ['password'] }, 'and the Secret\'s');
  assert.equal(JSON.parse(fs.readFileSync(path.join(m.root, id, 'where.json'), 'utf8')).signIn, 'key');
  await m.svc.useKey({ id, host: 'host', port: 22, user: 'user' });
  assert.equal(fs.readFileSync(keys, 'utf8'), `ssh-ed25519 AAAAotherkey someone\n${ line }\n`, 'pressed again: still one copy');
});

test('use a key on a machine that takes no keys: appended, refused, and still on the password (M-P5)', async(t) => {
  const m = rig(t, { accepts: ['password'] });
  const id = newId();

  await m.add(id, 'password');
  await m.svc.key({ id, name: 'box' });
  const tried = await m.svc.useKey({ id, host: 'host', port: 22, user: 'user' });

  assert.equal(tried.accepted, false);
  assert.equal(tried.detail.methods, 'password');
  assert.equal(fs.readFileSync(path.join(m.home, '.ssh', 'authorized_keys'), 'utf8').split('\n').filter(Boolean).length, 1);
  assert.equal(fs.readFileSync(path.join(m.root, id, 'password'), 'utf8'), m.password, 'the password is kept');
});

test('a folder resolves to an absolute path on the machine, and one that is not there is 422 missing', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  const real = fs.realpathSync(path.join(m.home, 'proj'));

  for (const folder of ['~/proj', 'proj', real, '~']) {
    const got = await m.svc.folder({ ...m.where(id), folder });

    assert.deepEqual(got, { status: 200, folder: folder === '~' ? fs.realpathSync(m.home) : real }, folder);
  }
  for (const folder of ['~/nothing', 'afile', '/no/such/place', '-rf']) {
    assert.deepEqual(await m.svc.folder({ ...m.where(id), folder }), { status: 422, error: `No folder ${ folder } on the machine.`, missing: true }, folder);
  }
  assert.equal((await m.svc.folder({ ...m.where(id), folder: 'a\nb' })).status, 400);
});

test('remove ends each recorded tmux session by its exact name, deletes ~/.workbench/<id>, and every copy here (M9, M10)', async(t) => {
  const m = rig(t);
  const id = newId();
  const other = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  fs.mkdirSync(path.join(m.home, '.workbench', id, 'chat'), { recursive: true });
  fs.mkdirSync(path.join(m.home, '.workbench', other), { recursive: true });
  assert.equal((await m.svc.remove({ id, terminals: [`wb-${ id }-`], conversations: [] })).status, 400, 'a prefix is not a name');
  assert.equal((await m.svc.remove({ id, terminals: [`wb-${ other }-a1`], conversations: [] })).status, 400, 'nor another machine\'s');
  const removed = await m.svc.remove({ id, terminals: [`wb-${ id }-a1`, `wb-${ id }-b2`], conversations: [] });

  assert.deepEqual(removed, { status: 200, removed: true, reached: true });
  assert.deepEqual(fs.readFileSync(path.join(m.dir, 'tmux.log'), 'utf8').trim().split('\n'), [`kill-session -t =wb-${ id }-a1`, `kill-session -t =wb-${ id }-b2`]);
  assert.equal(fs.existsSync(path.join(m.home, '.workbench', id)), false);
  assert.equal(fs.existsSync(path.join(m.home, '.workbench', other)), true, 'another machine\'s folder stays');
  assert.equal(fs.existsSync(path.join(m.root, id)), false, 'the pod\'s copies are gone');
  assert.deepEqual(m.secret.drops.at(-1), { id, names: ['key', 'password'] });
  assert.equal(m.svc.states().states[id], undefined);
  assert.equal(m.masters.size, 0, 'its master ended, before the answer');
});

test('a terminal is ended by its exact name only', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  assert.equal((await m.svc.terminalEnd({ id, session: `wb-${ id }` })).status, 400);
  assert.deepEqual(await m.svc.terminalEnd({ id, session: `wb-${ id }-t1` }), { status: 200, ended: true });
  assert.deepEqual(fs.readFileSync(path.join(m.dir, 'tmux.log'), 'utf8').trim().split('\n'), [`kill-session -t =wb-${ id }-t1`]);
});

/* ── The pieces ─────────────────────────────────────────────────────────────────────────────── */

test('OpenSSH\'s words map to the states', () => {
  const cases = [
    ['dev@host: Permission denied (publickey).', 'key', 'key-refused'],
    ['dev@host: Permission denied (publickey,password).', 'key', 'key-refused'],
    ['dev@host: Permission denied (publickey,password).', 'password', 'password-refused'],
    ['kbdint@host: Permission denied (keyboard-interactive).', 'password', 'password-refused'],
    ['Host key verification failed.', 'key', 'host-key-changed'],
    ['Unable to negotiate with 10.0.0.1 port 22: no matching host key type found. Their offer: ssh-rsa', 'key', 'host-key-changed'],
    ['ssh: Could not resolve hostname nohost: Name or service not known', 'key', 'unreachable'],
    ['ssh: connect to host h port 2222: Connection refused', 'key', 'unreachable'],
    ['ssh: connect to host h port 22: Connection timed out', 'key', 'unreachable'],
    ['Timeout, server h not responding.', 'key', 'unreachable'],
  ];

  for (const [words, signIn, state] of cases) {
    assert.equal(machinesFailure(words, { signIn }).state, state, words);
  }
  assert.deepEqual(['name', 'refused', 'timeout', 'timeout'].map((why, i) => machinesFailure(cases[6 + i][0]).detail.why), ['name', 'refused', 'timeout', 'timeout']);
  assert.equal(machinesFailure('x', { refused: 'Verification code: ' }).detail.prompt, 'Verification code:');
});

test('the tools are read only between the markers', () => {
  assert.deepEqual(machinesTools('tmux 9.9 from the profile\n@wb-tools@\ntmux tmux 3.3a\nclaude\nagy 1.6.1\n@wb-end@\nclaude 0.0.1 from a logout script\n'), { tmux: 'tmux 3.3a', claude: false, agy: '1.6.1' });
  assert.deepEqual(machinesTools('nothing'), { tmux: false, claude: false, agy: false });
});

test('a quoted word survives the shell, quotes and all', () => {
  for (const text of ['plain', 'it\'s', '$(touch x) `y` "z"', '\'\'']) {
    assert.equal(execFileSync('/bin/sh', ['-c', `printf %s ${ machinesQuote(text) }`], { encoding: 'utf8' }), text);
  }
  assert.ok(machinesAppendKey('ssh-ed25519 AAAA workbench-x').includes('grep -qxF'));
});

test('the Secret is written through kubectl\'s stdin, never its arguments, in the namespace dev-api names', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-store-'));
  const runs = [];

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '.agent-places'), JSON.stringify({ at: new Date().toISOString(), places: { login: { namespace: 'dev-u-abc12', name: 'claude-login' } } }));
  let made = false;
  const store = machinesSecretStore({
    agentRoot: dir,
    fetchImpl: null,
    run: async(cmd, args, { input }) => {
      runs.push({ cmd, args, input });
      if (args.includes('patch') && !made) {
        return { code: 1, stdout: '', stderr: 'Error from server (NotFound): secrets "machine-credentials" not found' };
      }
      if (args.includes('create')) {
        made = true;
      }
      if (args.includes('get')) {
        return { code: 0, stdout: JSON.stringify({ data: { 'abcdefghij.password': Buffer.from('s3cret-value').toString('base64') } }), stderr: '' };
      }

      return { code: 0, stdout: '', stderr: '' };
    },
  });

  assert.equal(await store.put('abcdefghij', { password: 's3cret-value' }), true);
  assert.equal(await store.put('abcdefghij', { key: 'KEYTEXT' }), true);
  assert.deepEqual(await store.get('abcdefghij'), { key: '', password: 's3cret-value' });
  await store.drop('abcdefghij');
  assert.ok(runs.every((r) => r.args.includes('dev-u-abc12')), 'the person\'s namespace');
  assert.ok(!JSON.stringify(runs.map((r) => r.args)).includes(Buffer.from('s3cret-value').toString('base64')), 'no value in argv');
  assert.ok(runs.find((r) => r.args.includes('create')).input.includes(Buffer.from('s3cret-value').toString('base64')), 'made from stdin');
  assert.deepEqual(JSON.parse(runs.at(-1).input), { data: { 'abcdefghij.key': null, 'abcdefghij.password': null } });
});

/* ── Terminals (step A2) ────────────────────────────────────────────────────────────────────── */

/** What the page is told for a refused upgrade, as dev-api turns agents-api's answer into a Status (terminal-socket.mjs). */
const pageSays = (answer) => terminalRefusal({ status: answer.status, error: answer.error }).status;

test('a terminal is ssh -tt as a client of the master, with no way to sign in and no password, in the folder and tmux session (T1, M-P3)', async(t) => {
  const m = rig(t, { accepts: ['password'] });
  const id = newId();
  const session = `wb-${ id }-t1`;

  await m.add(id, 'password');
  assert.equal((await m.svc.check(m.where(id, 'password'))).state, 'connected');
  const to = m.svc.terminal({ machine: id, session, folder: '~/proj' });

  assert.equal(to.status, 200);
  assert.ok(to.argv.includes('-tt') && to.argv[to.argv.indexOf('-S') + 1] === to.socket);
  for (const [name, value] of [['ControlMaster', 'no'], ['BatchMode', 'yes'], ['PubkeyAuthentication', 'no'], ['PasswordAuthentication', 'no'], ['KbdInteractiveAuthentication', 'no'], ['IdentityAgent', 'none']]) {
    assert.equal(option(to.argv, name), value, name);
  }
  assert.ok(MACHINES_CLIENT.every((a) => to.argv.includes(a)), 'the exported client options are the ones used');
  assert.deepEqual(Object.keys(to.env).sort(), ['HOME', 'PATH']);
  assert.ok(!JSON.stringify(to).includes(m.password), 'no password in its argv or env');
  assert.equal(to.tmux, true, 'the check found tmux');
  // The scripts the service runs there (the check's probe here) have no TTY, so a login shell prints them plain.
  const probe = m.calls.filter((c) => c.cmd === 'ssh' && c.args.includes('-S') && !c.args.includes('-O') && !c.args.includes('-M'));

  assert.ok(probe.length && probe.every((c) => c.args.includes('-T') && !c.args.includes('-tt')));
  // What the machine runs: the folder, then the tab's session made or attached to.
  const ran = m.spawn('ssh', to.argv);
  const code = await new Promise((resolve) => ran.on('close', resolve));

  assert.equal(code, 0);
  assert.equal(fs.readFileSync(path.join(m.dir, 'tmux.log'), 'utf8').trim(), `new -A -s ${ session }`);
  to.release();
});

test('a terminal on a machine that is connecting is 503, asked again by the page, and its connection is opened meanwhile', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  await m.svc.check(m.where(id));
  // A restarted agents-api that has not reached it yet.
  const later = m.service();
  const session = `wb-${ id }-t1`;

  fs.rmSync(path.join(m.root, id, 'm0'));
  const before = m.masterCalls().length;
  const first = later.terminal({ machine: id, session, folder: '~' });

  assert.equal(first.status, 503);
  assert.match(first.error, /Connecting/);
  assert.ok(pageSays(first).details.retryAfterSeconds > 0, 'the page asks again');
  assert.equal(later.terminal({ machine: id, session, folder: '~' }).status, 503, 'asked again before it is up');
  await until(() => later.terminal({ machine: id, session, folder: '~' }).status === 200, 'connected for it');
  assert.equal(m.masterCalls().length, before + 1, 'one master for all the asks');
});

test('a terminal asked while the machine is being checked waits its turn, and a refusal or loss then is left alone (R5)', async(t) => {
  for (const [state, lose] of [
    ['key-refused', (m) => fs.rmSync(path.join(m.home, '.ssh', 'authorized_keys'))],
    ['unreachable', (m) => (m.reach = 'name')],
  ]) {
    const m = rig(t);
    const id = newId();

    await m.add(id);
    m.authorize(id);
    await m.svc.check(m.where(id));
    const later = m.service({ backoffMs: [60_000] });
    const before = m.masterCalls().length;

    fs.rmSync(path.join(m.root, id, 'm0'));
    lose(m);
    const checking = later.check(m.where(id));

    assert.equal(later.terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~' }).status, 503, `${ state }: asked while the check is under way`);
    assert.equal((await checking).state, state);
    await sleep(300);
    assert.equal(m.masterCalls().length, before + 1, `${ state }: the check's connection, and none after it for the terminal`);
  }
});

test('a terminal on an unreachable machine is 503 with what failed, and opens nothing itself (R5)', async(t) => {
  const m = rig(t);
  const id = newId();

  await m.add(id);
  m.authorize(id);
  m.reach = 'name';
  const svc = m.service({ backoffMs: [60_000] });

  assert.equal((await svc.check(m.where(id))).state, 'unreachable');
  const masters = m.masterCalls().length;
  const to = svc.terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~' });

  assert.equal(to.status, 503);
  assert.equal(to.error, 'The machine cannot be reached (name)');
  assert.ok(pageSays(to).details.retryAfterSeconds > 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(m.masterCalls().length, masters, 'its own backoff is what tries again');
});

test('a terminal on a refused machine is 409 with the fix on its card, and the page does not ask again', async(t) => {
  const cases = [
    ['key-refused', async(m, id) => {
      await m.add(id);
      await m.svc.check(m.where(id));
    }, /authorized_keys/],
    ['password-refused', async(m, id) => {
      await m.add(id, 'password');
      fs.writeFileSync(path.join(m.root, id, 'password'), 'not it');
      await m.svc.check(m.where(id, 'password'));
    }, /enter it again/],
    ['host-key-changed', async(m, id) => {
      await m.add(id);
      m.authorize(id);
      m.key = hostKey(path.join(m.dir, 'keys'), 'other');
      await m.svc.check(m.where(id));
    }, /fingerprints/],
  ];

  for (const [state, make, fix] of cases) {
    const m = rig(t, { accepts: state === 'password-refused' ? ['password'] : ['publickey'] });
    const id = newId();

    await make(m, id);
    const to = m.svc.terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~' });

    assert.equal(to.status, 409, state);
    assert.equal(to.state, state);
    assert.match(to.error, fix, state);
    assert.equal(pageSays(to).details?.retryAfterSeconds, undefined, `${ state }: said, and left for the person`);
  }
  const m = rig(t);
  const id = newId();

  assert.equal(m.svc.terminal({ machine: id, session: `wb-${ id }-t1` }).status, 422, 'a machine with no pin');
  await m.add(id);
  const never = m.svc.terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~' });

  assert.deepEqual([never.status, never.state], [409, 'new'], 'pinned and never checked: nowhere to connect to yet');
  await sleep(200);
  assert.equal(m.masterCalls().length, 0, 'and nothing tried');
  for (const session of [`wb-${ id }-`, `wb-${ newId() }-t1`, `wb-${ id }-T1`, 'top']) {
    assert.equal(m.svc.terminal({ machine: id, session, folder: '~' }).status, 400, session);
  }
  assert.equal(m.svc.terminal({ machine: id, session: `wb-${ id }-t1`, folder: 'a\nb' }).status, 400, 'a folder with a line break');
});

test('terminals take places on the master, the 8th opens a second master that signs in once more, and a closed one frees its place (T7, M-P2)', async(t) => {
  const m = rig(t, { accepts: ['password'] });
  const id = newId();

  await m.add(id, 'password');
  await m.svc.check(m.where(id, 'password'));
  const open = [];

  for (let i = 0; i < 7; i++) {
    open.push(m.svc.terminal({ machine: id, session: `wb-${ id }-t${ i }`, folder: '~' }));
  }
  assert.ok(open.every((to) => to.status === 200 && to.socket === open[0].socket));
  assert.equal(m.accepted, 1);
  assert.equal(m.svc.terminal({ machine: id, session: `wb-${ id }-t7`, folder: '~' }).status, 503, 'the 8th waits for another connection');
  await until(() => m.accepted === 2, 'a second master signs in');
  const eighth = m.svc.terminal({ machine: id, session: `wb-${ id }-t7`, folder: '~' });

  assert.equal(eighth.status, 200);
  assert.notEqual(eighth.socket, open[0].socket);
  open[0].release();
  assert.equal(m.svc.terminal({ machine: id, session: `wb-${ id }-t8`, folder: '~' }).socket, open[0].socket, 'the place it freed');
});

test('a machine whose check found no tmux has terminals that say a drop ends them (T8)', async(t) => {
  const m = rig(t);
  const id = newId();

  fs.rmSync(path.join(m.dir, 'stubs', 'tmux'));
  fs.writeFileSync(path.join(m.home, '.profile'), `PATH=${ path.join(m.dir, 'stubs') }; export PATH\n`);
  await m.add(id);
  m.authorize(id);
  assert.equal((await m.svc.check(m.where(id))).tools.tmux, false);
  const to = m.svc.terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~' });

  assert.equal(to.tmux, false);
  // And it is still known after a restart, from the machine's folder.
  assert.equal(m.service().terminal({ machine: id, session: `wb-${ id }-t1`, folder: '~' }).status, 503);
  assert.equal(JSON.parse(fs.readFileSync(path.join(m.root, id, 'tools.json'), 'utf8')).tmux, false);
});
