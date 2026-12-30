// The last process of a workspace pod and of a collaborator's exec pod reaps what the commands exec-ed into it leave
// behind (workspace-reaper.mjs). `sleep infinity` as PID 1 reaped nothing: lte-live's pod held 15,526 zombies.
//
// The rendered commands are read first: each boot ends in the reaper, right after "[workspace] ready". Then the exact
// final command runs as PID 1 of a PID namespace of its own (`unshare --user --map-root-user --pid --fork`), commands
// are sent into it with nsenter, from outside its process tree as `kubectl exec` does, and leave orphans behind: alive
// ones handed over to end later, and ones already dead when handed over. `sleep infinity` runs the same way beside it,
// so the test shows the zombies it would leave. Where a PID namespace cannot be made (a workspace pod's seccomp
// profile refuses unshare, and its image has no nsenter), the namespace tests are skipped and say why: run this file
// from the agent pod for them.
//
// `node --test pkg/dev-extension/tests/workspace-reaper.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import { WORKSPACE_REAPER } from '../workspace-reaper.mjs';
import { collabExecDeployment } from '../dev-api/collab-exec.mjs';
import {
  appsFromSource, renderApp, podOf, RELEASED,
} from './multiuser-p1-templates.mjs';

const APPS = appsFromSource();
const READY = 'echo "[workspace] ready: the tree is at $WS, tools are started with \\`tools start <kind>\\`"';

/** The workspace container's `sh -c` script, rendered for a release with an image (uid 1000) or without (root). */
function workspaceScript(image) {
  const main = podOf(renderApp(APPS.lteWorkspaceApp(image))).containers.find((c) => c.name === 'workspace');

  assert.deepEqual(main.command.slice(0, 2), ['/bin/sh', '-c']);

  return main.command[2];
}

/** A collaborator's exec pod's container command, as dev-api writes its Deployment. */
function collabCommand() {
  const dep = collabExecDeployment({ workspace: 'lte-x', userId: 'u-example', owner: 'local---u-owner' });

  return dep.spec.template.spec.containers[0].command;
}

test('the uid 1000 workspace boot ends in the reaper, right after it says ready', () => {
  const script = workspaceScript(RELEASED);

  assert.ok(script.endsWith(` && ${ READY } && ${ WORKSPACE_REAPER }`), script.slice(-300));
  assert.doesNotMatch(script, /sleep infinity/);
  assert.equal(spawnSync('sh', ['-n', '-c', script]).status, 0, 'sh -n');
});

test('the root workspace boot ends in the reaper too, inside the half it runs as uid 1000', () => {
  const script = workspaceScript('');

  assert.ok(script.endsWith(` && ${ READY } && ${ WORKSPACE_REAPER }'`), script.slice(-300));
  assert.match(script, /exec setpriv --reuid=1000 --regid=1000 --init-groups \/bin\/sh -c '/);
  assert.doesNotMatch(script, /sleep infinity/);
  assert.equal(spawnSync('sh', ['-n', '-c', script]).status, 0, 'sh -n');
});

test('a collaborator\'s exec pod keeps its umask and ends in the reaper', () => {
  const [sh, flag, script] = collabCommand();

  assert.deepEqual([sh, flag], ['/bin/sh', '-c']);
  assert.ok(script.startsWith('umask 002; ') && script.endsWith(`; ${ WORKSPACE_REAPER }`), script);
});

test('the reaper nests in a single-quoted sh -c: no quote, $, backtick or backslash, and nothing Apps Plus substitutes', () => {
  assert.match(WORKSPACE_REAPER, /^exec python3 -I -c "[^"]+"$/);
  assert.doesNotMatch(WORKSPACE_REAPER, /['$`\\]/);
  assert.equal(spawnSync('sh', ['-n', '-c', `sh -c '${ WORKSPACE_REAPER }'`]).status, 0);
});

// ── As PID 1 ────────────────────────────────────────────────────────────────────────────────────

/** Why PID 1 cannot be run here, or '' when it can. */
function cannotRun() {
  for (const tool of ['unshare', 'nsenter', 'python3']) {
    if (spawnSync('sh', ['-c', `command -v ${ tool }`]).status !== 0) {
      return `no ${ tool } here`;
    }
  }
  const probe = spawnSync('unshare', ['--user', '--map-root-user', '--pid', '--fork', '--mount-proc', 'sh', '-c', 'echo $$'], { encoding: 'utf8', timeout: 10_000 });

  return probe.stdout.trim() === '1' ? '' : `no PID namespace for uid ${ process.getuid() } here: ${ (probe.stderr || '').trim() || probe.status }`;
}

const SKIP = cannotRun();

/** Where in the kernel the process sleeps, by function name. */
function wchan(pid) {
  try {
    return fs.readFileSync(`/proc/${ pid }/wchan`, 'utf8');
  } catch {
    return '';
  }
}

/** The fields of /proc/<pid>/status this test reads, or null once the process is gone. */
function status(pid) {
  try {
    const text = fs.readFileSync(`/proc/${ pid }/status`, 'utf8');
    const field = (name) => (new RegExp(`^${ name }:\\s*(.*)$`, 'm').exec(text) || [])[1] || '';

    return {
      name: field('Name'), state: field('State')[0], ppid: Number(field('PPid')), wchan: wchan(pid),
    };
  } catch {
    return null;
  }
}

/** Every pid whose parent is `ppid`, with its state, read from the host's /proc. */
function childrenOf(ppid) {
  return fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map(Number).map((pid) => ({ pid, s: status(pid) })).filter(({ s }) => s && s.ppid === ppid);
}

async function until(check, what, ms = 10_000) {
  const end = Date.now() + ms;

  while (Date.now() < end) {
    const value = check();

    if (value) {
      return value;
    }
    await sleep(25);
  }
  assert.fail(`timed out waiting for ${ what }`);
}

/**
 * `argv` as PID 1 of a new PID namespace, as the container runtime starts a container's command. Answers the host pid
 * of PID 1 once `ready(status)` holds, `exec(script)` to run a command in its namespaces from outside its tree, and
 * `exited`, which settles with the namespace's exit code.
 */
async function asPid1(t, argv, ready) {
  const ns = spawn('unshare', ['--user', '--map-root-user', '--pid', '--fork', '--mount-proc', ...argv], { stdio: 'ignore' });
  const exited = new Promise((resolve) => ns.once('exit', (code, signal) => resolve({ code, signal })));
  let pid1 = 0;

  t.after(() => {
    pid1 && status(pid1) && process.kill(pid1, 'SIGKILL');
    ns.exitCode === null && ns.kill('SIGKILL');
  });
  pid1 = await until(() => childrenOf(ns.pid)[0]?.pid, 'PID 1 to start');
  await until(() => ready(status(pid1)), 'PID 1 to be ready');

  // --preserve-credentials: the namespace's uid 0 is this test's own uid, and the map refuses setgroups.
  const exec = (script) => spawnSync('nsenter', ['--preserve-credentials', '--target', String(pid1), '--user', '--pid', '--mount', 'sh', '-c', script], { encoding: 'utf8', timeout: 20_000 });

  return { pid1, exec, exited };
}

/**
 * Orphans, made by a command PID 1 did not start: `n` alive when handed over (a subshell's background sleep, its
 * subshell gone), and `n` already dead when handed over (a `true` its parent never waited for, the parent then gone).
 */
const ORPHANS = (n) => `i=0; while [ $i -lt ${ n } ]; do ( sleep 0.3 & ); sh -c 'true & exec sleep 0.2' & i=$((i+1)); done; wait; echo made`;

/** python3, waiting in sigwaitinfo. Whether it reaps is what the orphans show, not its signal mask. */
const reaping = (s) => s?.name === 'python3' && /sigtimedwait/.test(s.wchan);

async function reaps(t, argv) {
  const { pid1, exec, exited } = await asPid1(t, argv, reaping);
  const made = exec(ORPHANS(40));

  assert.equal(made.stdout.trim(), 'made', made.stderr);
  // The live orphans end 0.3 s after they are made; allow for a slow host before counting.
  await until(() => !childrenOf(pid1).length, 'every orphan PID 1 was handed to end and be reaped', 5_000)
    .catch(() => assert.fail(`${ childrenOf(pid1).filter((c) => c.s.state === 'Z').length } zombies left under PID 1`));

  // A signal from inside the pod, as a command's `pkill` would send it: passed over, as PID 1 always has.
  const inside = exec('kill -TERM 1; kill -INT 1; echo sent');

  assert.equal(inside.stdout.trim(), 'sent', inside.stderr);
  await sleep(300);
  assert.ok(reaping(status(pid1)), 'PID 1 is still the reaper after SIGTERM and SIGINT from inside');

  // The kubelet's SIGTERM, from outside the namespace: it ends, at once and cleanly.
  const at = Date.now();

  process.kill(pid1, 'SIGTERM');
  const end = await Promise.race([exited, sleep(5_000).then(() => null)]);

  assert.deepEqual(end, { code: 0, signal: null }, 'SIGTERM from outside ends PID 1 with 0');
  assert.ok(Date.now() - at < 5_000);
}

test('the workspace\'s final command, as PID 1: reaps every orphan, ignores a kill from inside, ends on the kubelet\'s SIGTERM', { skip: SKIP || false }, async(t) => {
  const script = workspaceScript(RELEASED);
  const last = script.slice(script.lastIndexOf(' && ') + ' && '.length);

  assert.equal(last, WORKSPACE_REAPER);
  await reaps(t, ['/bin/sh', '-c', last]);
});

test('a collaborator\'s exec pod\'s whole command, as PID 1: the same', { skip: SKIP || false }, async(t) => {
  await reaps(t, collabCommand());
});

test('what it replaces: `sleep infinity` as PID 1 keeps every orphan as a zombie, and sits out the kubelet\'s SIGTERM', { skip: SKIP || false }, async(t) => {
  const { pid1, exec, exited } = await asPid1(t, ['/bin/sh', '-c', 'umask 002; exec sleep infinity'], (s) => s?.name === 'sleep');

  assert.equal(exec(ORPHANS(40)).stdout.trim(), 'made');
  const zombies = await until(() => {
    const kids = childrenOf(pid1);

    return kids.length >= 80 && kids.every((c) => c.s.state === 'Z') && kids.length;
  }, 'the orphans to end', 5_000);

  assert.equal(zombies, 80, 'each orphan a zombie of PID 1, alive or dead when handed over');
  process.kill(pid1, 'SIGTERM');
  assert.equal(await Promise.race([exited.then(() => 'ended'), sleep(1_000).then(() => 'still there')]), 'still there');
});
