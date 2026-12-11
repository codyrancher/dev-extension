// Multi-user phase 3, P3.6's seed half (designs/multi-user/phase3-plan.md, 2.3 and 2.6): the Claude login sync
// (seed/claude-credentials.mjs) keeps a pod's login in step with its person's own Secret, where GET /me/agent says it
// is, cached for when dev-api does not answer; replaces phase 2's daemon, which pushed to the old place whatever it was
// told; and stays newest-wins both ways when the place moves (Finish) and back (Undo). B's half, the sign-in, has its
// own tests.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p3-login-'));
const HOME = path.join(DIR, 'home');
const BIN = path.join(DIR, 'bin');
const KUBE = path.join(DIR, 'kube.json');

fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true });
fs.mkdirSync(BIN);
// kubectl as the sync calls it: `-n <ns> get secret <name> -o jsonpath=...` and `-n <ns> patch secret <name> ... -p <json>`.
fs.writeFileSync(path.join(BIN, 'kubectl'), `#!/usr/bin/env node
const fs = require('fs');
const db = JSON.parse(fs.readFileSync(process.env.FAKE_KUBE, 'utf8'));
const a = process.argv.slice(2);
const key = a[a.indexOf('-n') + 1] + '/' + a[a.indexOf('secret') + 1];
fs.appendFileSync(process.env.FAKE_KUBE + '.log', a[2] + ' ' + key + '\\n');
if (!db[key]) { process.stderr.write('NotFound'); process.exit(1); }
if (a.includes('patch')) {
  Object.assign(db[key], JSON.parse(a[a.indexOf('-p') + 1]).data);
  fs.writeFileSync(process.env.FAKE_KUBE, JSON.stringify(db));
} else {
  process.stdout.write(db[key]['credentials.json'] || '');
}
`, { mode: 0o755 });
process.env.HOME = HOME;
process.env.FAKE_KUBE = KUBE;
process.env.PATH = `${ BIN }:${ process.env.PATH }`;

const {
  loginPlace, placeFallback, syncOnce, takeLock,
} = await import('../seed/claude-credentials.mjs');

after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const OLD = { namespace: 'dev-system', name: 'claude-credentials' };
const NEW = { namespace: 'dev-u-u-fakea', name: 'claude-login' };
const blob = (expiresAt, refreshToken) => ({ claudeAiOauth: { accessToken: 'FAKE-access', refreshToken, expiresAt } });
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
const secret = (place) => {
  const data = JSON.parse(fs.readFileSync(KUBE, 'utf8'))[`${ place.namespace }/${ place.name }`]['credentials.json'];

  return data ? JSON.parse(Buffer.from(data, 'base64').toString('utf8')) : {};
};
const local = () => JSON.parse(fs.readFileSync(path.join(HOME, '.claude', '.credentials.json'), 'utf8'));
const answer = (login) => ({ pod: 'dev-u-u-fakea/agent', places: { credential: { namespace: login.namespace, name: 'agent-credential' }, login } });

test('the sync uses GET /me/agent\'s place, caches it a minute for the pod\'s scripts, and falls back as 2.3 says', () => {
  const file = path.join(DIR, '.agent-places');
  let asks = 0;
  const ask = (said) => () => {
    asks++;

    return said;
  };
  const now = Date.parse('2026-12-11T12:00:00Z');

  assert.deepEqual(loginPlace({
    ask: ask(answer(NEW)), file, namespace: 'dev-agents', now,
  }), NEW);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { at: new Date(now).toISOString(), ...answer(NEW) }, 'cached whole, credential included');
  assert.deepEqual(loginPlace({
    ask: ask(answer(OLD)), file, namespace: 'dev-agents', now: now + 59_000,
  }), NEW, 'a cache under a minute old is not asked past');
  assert.equal(asks, 1);
  assert.deepEqual(loginPlace({
    ask: ask(answer(OLD)), file, namespace: 'dev-agents', now: now + 61_000,
  }), OLD, 'asked again after a minute');
  assert.deepEqual(loginPlace({
    ask: ask(null), file, namespace: 'dev-agents', now: now + 200_000,
  }), OLD, 'dev-api not answering: the cache, however old');
  assert.deepEqual(loginPlace({
    ask: ask({ places: { login: { namespace: 'dev-u-x/../y', name: 'claude-login' } } }), file, namespace: 'dev-agents', now: now + 400_000,
  }), OLD, 'an answer that is not a place is not taken');

  const none = path.join(DIR, 'none');

  assert.deepEqual(loginPlace({ ask: ask(null), file: none, namespace: 'dev-u-u-fakec' }), { namespace: 'dev-u-u-fakec', name: 'claude-login' }, 'a person\'s own pod: its namespace');
  assert.deepEqual(loginPlace({ ask: ask(null), file: none, namespace: 'dev-agents' }), OLD, 'the adopted pod: the old place');
  assert.deepEqual(placeFallback('dev-fake-ws'), OLD, 'a workspace pod: the old place, which it cannot read, as before');

  // And the sync reads and writes the place it was given.
  fs.writeFileSync(KUBE, JSON.stringify({ [`${ NEW.namespace }/${ NEW.name }`]: { 'credentials.json': encoded(blob(50, 'FAKE-r0')) } }));
  fs.writeFileSync(path.join(HOME, '.claude', '.credentials.json'), JSON.stringify(blob(60, 'FAKE-r1')));
  fs.rmSync(`${ KUBE }.log`, { force: true });
  syncOnce(NEW);
  assert.equal(secret(NEW).claudeAiOauth.expiresAt, 60);
  assert.deepEqual(fs.readFileSync(`${ KUBE }.log`, 'utf8').trim().split('\n'), [`get ${ NEW.namespace }/${ NEW.name }`, `patch ${ NEW.namespace }/${ NEW.name }`]);
  // Mutation: the old fixed Secret (readRemote and pushUp name dev-system/claude-credentials) - NotFound, nothing moves.
});

test('newest wins both ways across a place switch: Finish moves it, Undo moves it back, and neither copy is lost', () => {
  fs.writeFileSync(KUBE, JSON.stringify({
    [`${ OLD.namespace }/${ OLD.name }`]: { 'credentials.json': encoded({ other: 'kept', ...blob(100, 'FAKE-r100') }) },
    [`${ NEW.namespace }/${ NEW.name }`]: { 'credentials.json': encoded(blob(300, 'FAKE-r300')) },
  }));
  fs.writeFileSync(path.join(HOME, '.claude', '.credentials.json'), JSON.stringify({ mine: 'kept', ...blob(200, 'FAKE-r200') }));

  syncOnce(OLD);
  assert.equal(secret(OLD).claudeAiOauth.expiresAt, 200, 'before Finish: this pod\'s newer login is pushed to the old place');
  assert.equal(secret(OLD).other, 'kept');

  syncOnce(NEW);
  assert.equal(local().claudeAiOauth.expiresAt, 300, 'after Finish: the newer one there is pulled');
  assert.equal(local().mine, 'kept', 'only the login moves');

  syncOnce(OLD);
  assert.equal(secret(OLD).claudeAiOauth.expiresAt, 300, 'after Undo: the old place is caught up, not taken back from');
  assert.equal(local().claudeAiOauth.refreshToken, 'FAKE-r300');

  syncOnce(NEW);
  assert.equal(secret(NEW).claudeAiOauth.expiresAt, 300);
  // Mutation: always pull (the pull branch first, without comparing) - the first turn takes 100 over the local 200.
});

/** A process that lives until killed, with `args` on its command line. */
function running(args) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', ...args], { stdio: 'ignore' });

  return child;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

test('the lock: phase 2\'s daemon, and only it, is stopped and replaced; this release\'s daemon is left to run', async(t) => {
  const lock = path.join(DIR, '.login-sync.lock');
  const signalled = [];
  const kill = (pid, signal) => {
    signalled.push(pid);
    process.kill(pid, signal);
  };
  const old = running(['/seed/claude-credentials.mjs', 'sync']);
  const other = running(['/seed/claude-credentials.mjs', 'pull']);

  t.after(() => [old, other].forEach((c) => c.kill('SIGKILL')));
  await new Promise((resolve) => setTimeout(resolve, 200));

  // Phase 2's lock: the pid alone, a live daemon behind it.
  fs.writeFileSync(lock, String(old.pid));
  assert.equal(await takeLock({ file: lock, pid: 4242, kill }), true);
  assert.equal(fs.readFileSync(lock, 'utf8'), '4242 3');
  await new Promise((resolve) => (old.exitCode === null && old.signalCode === null ? old.once('exit', resolve) : resolve()));
  assert.equal(old.signalCode, 'SIGTERM', 'phase 2\'s daemon was stopped');

  // A pid alone whose process is not a sync daemon: a stale number, taken over, and the process left alone.
  fs.writeFileSync(lock, String(other.pid));
  assert.equal(await takeLock({ file: lock, pid: 4243, kill }), true);
  assert.equal(fs.readFileSync(lock, 'utf8'), '4243 3');
  assert.deepEqual(signalled, [old.pid], 'a process that is not the daemon, `pull` included, is not signalled');

  // This release's daemon holds it: bow out, and nothing is signalled.
  fs.writeFileSync(lock, `${ other.pid } 3`);
  assert.equal(await takeLock({ file: lock, pid: 4244, kill }), false);
  assert.equal(fs.readFileSync(lock, 'utf8'), `${ other.pid } 3`);
  assert.deepEqual(signalled, [old.pid]);
  assert.equal(alive(other.pid), true);

  // A dead holder's lock is taken; no lock is made.
  fs.writeFileSync(lock, '999999 3');
  assert.equal(await takeLock({ file: lock, pid: 4245 }), true);
  fs.rmSync(lock);
  assert.equal(await takeLock({ file: lock, pid: 4246 }), true);
  assert.equal(fs.readFileSync(lock, 'utf8'), '4246 3');
  // Mutation: replace any pid (no command-line check) - the `pull` process is killed.
});

test('agents-api reports the lock, so dev-api can count phase 2\'s daemon until it is replaced', async(t) => {
  const root = path.join(DIR, 'agent-root');
  const seed = path.join(DIR, 'seed');
  const token = 'f'.repeat(64);
  const port = 20000 + (process.pid % 2000);
  const old = running(['/seed/claude-credentials.mjs', 'sync']);

  fs.mkdirSync(root);
  fs.mkdirSync(seed);
  for (const file of ['seed/agent/state-api.mjs', 'agent-reads.mjs', 'chat-read.mjs']) {
    fs.copyFileSync(path.join(import.meta.dirname, '..', file), path.join(seed, path.basename(file)));
  }
  fs.writeFileSync(path.join(DIR, 'token'), token, { mode: 0o600 });
  const service = spawn(process.execPath, [path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env, STATE_API_PORT: String(port), STATE_API_SEED: seed, STATE_API_TOKEN_FILE: path.join(DIR, 'token'), STATE_API_AGENT_ROOT: root,
    },
    stdio: 'ignore',
  });

  t.after(() => [old, service].forEach((c) => c.kill('SIGKILL')));
  const healthz = async() => {
    for (let i = 0; i < 100; i++) {
      try {
        return (await (await fetch(`http://127.0.0.1:${ port }/healthz`, { headers: { 'x-state-token': token } })).json()).loginSync;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  };

  assert.equal(await healthz(), null, 'no lock, no daemon');
  fs.writeFileSync(path.join(root, '.login-sync.lock'), String(old.pid));
  assert.deepEqual(await healthz(), { pid: old.pid, version: 0, alive: true }, 'phase 2\'s, running');
  fs.writeFileSync(path.join(root, '.login-sync.lock'), '999999 3');
  assert.deepEqual(await healthz(), { pid: 999999, version: 3, alive: false });
  // Mutation: report no version (version: 0 always) - the last is counted as phase 2's.
});
