// agents-api with nobody left to hear it (2026-12-19). A test run killed before its after() left four agents-api
// serving deleted trees in lte-live's pod for 27 hours, two of them at 97% of a core each, which is what kept the
// timing tests of every later suite failing.
//
// Two faults, and one rule:
// - the spin is the product's: a stderr that refuses writes (its pipe's reader gone, as there; or a full disk under the
//   pod's log file) made the uncaught handler and say() feed each other. The person's agent pod would heat the same way;
// - the leak is the tests': DIE_WITH_PARENT ends a spawned agents-api when the test that spawned it goes, however it
//   goes; and every spawn of state-api.mjs in tests/ carries it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TICKS = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) || 100;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();

    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();

      probe.close(() => resolve(port));
    });
  });
}

/** A seed that is the service alone, and a root of its own, so nothing it reads or writes is the pod's. */
function stage(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-api-orphan-'));
  const seed = path.join(dir, 'seed');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const sub of ['seed', 'agent/sessions', 'home', 'workspaces', 'proc']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  fs.writeFileSync(path.join(dir, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  fs.writeFileSync(path.join(dir, 'token'), 'b'.repeat(64), { mode: 0o600 });

  return {
    dir,
    seed,
    env: (port) => ({
      ...process.env,
      HOME:                 path.join(dir, 'home'),
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(dir, 'token'),
      STATE_API_AGENT_ROOT: path.join(dir, 'agent'),
      STATE_API_WORKSPACES: path.join(dir, 'workspaces'),
      STATE_API_PROC:       path.join(dir, 'proc'),
    }),
  };
}

async function served(port) {
  try {
    return (await fetch(`http://127.0.0.1:${ port }/served`, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
}

async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    if (await check()) {
      return;
    }
    await sleep(100);
  }
  assert.fail(`timed out waiting for ${ what }`);
}

/** The process's state letter and its CPU time so far in seconds; null when it is not there at all. */
function proc(pid) {
  try {
    const fields = fs.readFileSync(`/proc/${ pid }/stat`, 'utf8').split(') ').pop().split(' ');

    return { state: fields[0], cpu: (Number(fields[11]) + Number(fields[12])) / TICKS };
  } catch {
    return null;
  }
}

/** Ended: gone, or a zombie, which is all an orphan can be under a pod whose PID 1 reaps nothing (`sleep infinity`). */
const ended = (pid) => !proc(pid) || proc(pid).state === 'Z';

async function quietWithStderr(t, stderr, prepare = () => {}) {
  const { env, seed } = stage(t);
  const port = await freePort();
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: env(port), stdio: ['ignore', 'ignore', stderr],
  });

  t.after(() => child.exitCode === null && child.kill('SIGKILL'));
  prepare(child);
  // It has said that it is listening by the time it answers, so its stderr has already refused a write.
  await until(() => served(port), 'agents-api to answer');
  await sleep(300);
  const before = proc(child.pid).cpu;

  await sleep(1_500);
  const spent = proc(child.pid).cpu - before;

  assert.ok(spent < 0.3, `agents-api spent ${ spent.toFixed(2) } s of CPU in 1.5 s of doing nothing`);
  assert.equal(await served(port), true, 'and goes on answering');
  const exited = new Promise((resolve) => child.once('exit', resolve));

  child.kill('SIGTERM');
  assert.equal(await Promise.race([exited.then(() => true), sleep(7_000).then(() => false)]), true, 'and SIGTERM ends it');
}

test('agents-api whose stderr pipe has no reader any more (an orphan) idles instead of spinning', async(t) => {
  await quietWithStderr(t, 'pipe', (child) => child.stderr.destroy());
});

test('agents-api whose log refuses every write (a full disk: ENOSPC) idles instead of spinning', { skip: !fs.existsSync('/dev/full') && 'no /dev/full here' }, async(t) => {
  const full = fs.openSync('/dev/full', 'w');

  t.after(() => fs.closeSync(full));
  await quietWithStderr(t, full);
});

test('agents-api a test spawns with DIE_WITH_PARENT stops serving when that test is killed', async(t) => {
  const { env, seed } = stage(t);
  const port = await freePort();
  // The test, as a process that can be killed: it spawns agents-api as a suite does, says its pid, and waits. It goes
  // when its own stdin closes, so it outlives this test no more than agents-api outlives it.
  const argv = [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')];
  const suite = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ${ JSON.stringify(argv) }, { env: ${ JSON.stringify(env(port)) }, stdio: 'ignore' });
    process.stdout.write(child.pid + '\\n');
    process.stdin.on('end', () => process.exit(0));
    process.stdin.resume();
  `], { stdio: ['pipe', 'pipe', 'ignore'] });
  let agents = 0;

  t.after(() => {
    suite.stdin.destroy();
    suite.kill('SIGKILL');
    if (agents && !ended(agents)) {
      process.kill(agents, 'SIGKILL');
    }
  });
  suite.stdout.on('data', (chunk) => {
    agents ||= Number(String(chunk).trim());
  });
  await until(() => agents > 0 && served(port), 'agents-api to answer');
  suite.kill('SIGKILL');
  await until(async() => !(await served(port)) && ended(agents), 'agents-api to end with the process that spawned it', 6_000);
});

test('every spawn of state-api.mjs in tests/ puts DIE_WITH_PARENT first', () => {
  const dir = path.join(PKG, 'tests');
  const spawns = [];

  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.test.mjs'))) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');

    for (const m of text.matchAll(/spawn\(\s*[^,()]+,\s*\[([^\]]*state-api\.mjs[^\]]*)\]/g)) {
      spawns.push({ name, args: m[1].trim() });
    }
  }
  // The scan is only worth what it finds: there were 24 of these when it was written.
  assert.ok(spawns.length >= 20, `found only ${ spawns.length } spawns of state-api.mjs; the pattern has rotted`);
  assert.deepEqual(spawns.filter((s) => !s.args.startsWith('...DIE_WITH_PARENT,')), []);
});
