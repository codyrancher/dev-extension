// Surprise 9: a pane's id file (`<sessions>/<id>.id`, which transcript is its own) is learned from a transcript seen
// appearing only where the hook has not named it, and never as one another conversation's id file names. The real
// claude-session.sh runs against stand-ins: a `claude` that plays each start's part from a plan (the hook's
// SessionStart write, transcripts appearing in the shared project folder, how long it runs, how it ends) and ends the
// loop on the start the plan has no part for; a `kubectl` that answers the login; `node /seed/...` does nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_SH = path.join(PKG, 'seed/claude-session.sh');
const OWN = 'aaaaaaaa-0000-4000-8000-000000000001';
const STRANGER = 'bbbbbbbb-0000-4000-8000-000000000002';
const LATER = 'cccccccc-0000-4000-8000-000000000003';
const GONE = 'dddddddd-0000-4000-8000-000000000004';

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

/**
 * One pane, `p-fake-1`, in a working folder it shares, beside the id files of `others` (name: session). `plan[n]` is
 * the n-th start: steps of `{ hook: sid }` (what chat-hook.mjs writes on SessionStart), `{ transcript: sid }` (a
 * transcript appearing, whoever's), `{ wait: ms }` and `{ exit: code }`. A start past the plan ends the loop.
 */
function rig(t, { id = '', others = {}, plan }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-id-'));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const work = path.join(root, 'conversations');
  const sessions = path.join(root, 'sessions');
  const logs = path.join(root, 'logs');
  const idFile = path.join(sessions, 'p-fake-1.id');
  const project = path.join(home, '.claude', 'projects', work.replace(/\//g, '-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const d of [home, work, sessions, logs, project]) {
    fs.mkdirSync(d, { recursive: true });
  }
  write(idFile, id ? `${ id }\n` : '', 0o644);
  for (const [name, sid] of Object.entries(others)) {
    write(path.join(sessions, `${ name }.id`), `${ sid }\n`, 0o644);
  }
  write(path.join(logs, 'plan.json'), JSON.stringify(plan), 0o644);
  const realNode = process.execPath;

  write(path.join(bin, 'kubectl'), `#!/bin/bash
case "$*" in *"get configmap dev-settings"*) echo '{"via":"login"}'; exit 0 ;; esac
echo 'Error from server (NotFound): not found' >&2
exit 1
`);
  write(path.join(bin, 'node'), `#!/bin/bash
case "$1" in /seed/*) exit 0 ;; esac
exec ${ realNode } "$@"
`);
  write(path.join(bin, 'claude'), `#!/bin/bash
${ realNode } -e '
  const fs = require("fs");
  const path = require("path");
  const [logs, idFile, project, ...args] = process.argv.slice(1);
  const n = fs.readdirSync(logs).filter((f) => f.startsWith("start-")).length;
  fs.writeFileSync(path.join(logs, "start-" + n), JSON.stringify(args));
  const plan = JSON.parse(fs.readFileSync(path.join(logs, "plan.json"), "utf8"))[n];
  if (!plan) process.exit(99);
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  let code = 0;
  for (const step of plan) {
    if (step.hook) fs.writeFileSync(idFile, step.hook + "\\n");
    if (step.transcript) fs.writeFileSync(path.join(project, step.transcript + ".jsonl"), "{}\\n");
    if (step.wait) sleep(step.wait);
    if (step.exit !== undefined) code = step.exit;
  }
  process.exit(code);
' "${ logs }" "${ idFile }" "${ project }" "$@"
rc=$?
[ "$rc" = 99 ] && kill -TERM $PPID
exit $rc
`);

  /**
   * The loop until the start past the plan ends it: then every start's arguments, the id file, and whether the
   * watcher it started stopped by itself within `settle` ms after (it is ended either way).
   */
  const run = ({ settle = 0 } = {}) => new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', [SESSION_SH, '', idFile], {
      cwd: work, env: { PATH: `${ bin }:/usr/bin:/bin`, HOME: home, TERM: 'dumb' }, stdio: 'ignore', detached: true,
    });
    const timer = setTimeout(() => reject(new Error('the loop did not end')), 60_000);

    child.on('exit', async() => {
      clearTimeout(timer);
      // Signal 0 to the group: whether any process of the loop's is still there.
      const lingering = () => {
        try {
          return process.kill(-child.pid, 0);
        } catch {
          return false;
        }
      };
      const end = Date.now() + settle;

      while (settle && lingering() && Date.now() < end) {
        await new Promise((done) => setTimeout(done, 100));
      }
      const left = settle ? lingering() : '';

      // The watcher outlives the loop it was started from: its group goes with it.
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch { /* gone already */ }
      const starts = fs.readdirSync(logs).filter((f) => f.startsWith('start-')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(logs, f), 'utf8')));

      resolve({ starts, id: fs.readFileSync(idFile, 'utf8').trim(), watching: Boolean(left) });
    });
  });

  return { run };
}

const resumed = (args) => (args.includes('--resume') ? args[args.indexOf('--resume') + 1] : '');

test('the hook\'s id stays when a stranger\'s transcript appears after it, while claude runs and when it exits', async(t) => {
  // A claude not yet spoken to: the hook names its session, and it makes no transcript of its own. Another
  // conversation's appears in the shared folder meanwhile, before that one has an id file of its own (a structured
  // start writes one once its CLI has said its session), and stays the one new file through two of the watcher's
  // looks (2 s apart) and the exit.
  const r = await rig(t, { plan: [[{ wait: 300 }, { hook: OWN }, { wait: 300 }, { transcript: STRANGER }, { wait: 4_500 }]] }).run();

  assert.equal(r.id, OWN);
  assert.equal(r.starts.length, 2);
  assert.equal(resumed(r.starts[1]), OWN, 'and the next start resumes its own');
  // Mutations: the watcher as before (no look at the id file once started) - the stranger's; remember_conversation as
  // before (written over at the exit) - the stranger's; record_seen with neither look at the id file - the stranger's.
});

test('a transcript another conversation\'s id file names is never taken, and the pane\'s own is, where no hook named it', async(t) => {
  const r = await rig(t, {
    others: { 'p-fake-2': STRANGER },
    plan:   [[{ wait: 300 }, { transcript: STRANGER }, { wait: 2_600 }, { transcript: LATER }, { wait: 2_600 }]],
  }).run();

  assert.equal(r.id, LATER, 'its own, beside the one that is another\'s');
  assert.equal(resumed(r.starts[1]), LATER);
  // Mutation: count the claimed one - the watcher's first look takes the stranger's.
});

test('a resume that cannot start lets its id go, so the fresh conversation it falls back to is learned', async(t) => {
  // No hook here: the fallback must still learn the fresh one, as it did before the hook's id was kept.
  const r = await rig(t, { id: GONE, plan: [[{ exit: 1 }], [{ transcript: LATER }, { wait: 300 }]] }).run();

  assert.equal(resumed(r.starts[0]), GONE, 'it tried its own first');
  assert.equal(resumed(r.starts[1]), '', 'then a fresh one');
  assert.equal(r.id, LATER);
  assert.equal(resumed(r.starts[2]), LATER, 'which the next start resumes');
  // Mutation: keep the id of the one that would not resume - every start after tries it again.
});

test('two new transcripts, neither another\'s, give no id: no id starts fresh, the wrong one resumes a stranger', async(t) => {
  const r = await rig(t, { plan: [[{ transcript: STRANGER }, { transcript: LATER }, { wait: 300 }]] }).run();

  assert.equal(r.id, '');
  assert.equal(resumed(r.starts[1]), '');
});

test('once the hook has named its session, the watcher stops looking', async(t) => {
  // Nothing appears: a watcher that only looked before writing would go on looking for its five minutes.
  const r = await rig(t, { plan: [[{ hook: OWN }, { wait: 2_500 }]] }).run({ settle: 30_000 });

  assert.equal(r.id, OWN);
  assert.equal(r.watching, false, 'its watcher stopped by itself');
  // Mutation: record_seen without its first look at the id file - the watcher is still there 30 s on.
});

test('claude-session.sh exports MC_LOOP_PID and chat-hook.mjs ignores nested or mismatched-loop claude hooks', (t) => {
  const sessionSh = fs.readFileSync(SESSION_SH, 'utf8');

  assert.match(sessionSh, /^export MC_LOOP_PID=\$\$$/m, 'claude-session.sh exports MC_LOOP_PID=$$');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nested-claude-hook-'));
  const home = path.join(root, '.home');
  const sessions = path.join(root, 'sessions');
  const hook = path.join(PKG, 'seed/chat-hook.mjs');

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(sessions, { recursive: true });

  // Build a fake /proc tree rooted at process.pid (which is the child hook's real process.ppid).
  const makeProc = (name, chain) => {
    const dir = path.join(root, `proc-${ name }`);

    for (const { pid, comm, ppid } of chain) {
      const p = path.join(dir, String(pid));

      fs.mkdirSync(p, { recursive: true });
      fs.writeFileSync(path.join(p, 'comm'), `${ comm }\n`);
      fs.writeFileSync(path.join(p, 'status'), `Name:\t${ comm }\nPPid:\t${ ppid }\n`);
    }

    return dir;
  };

  const runHook = (args, payload, envOver = {}) => spawnSync(process.execPath, [hook, ...args], {
    input:    JSON.stringify(payload),
    env:      {
      ...process.env, HOME: home, MC_SESSION: 'agent-8', CLAUDE_HARNESS_API: 'http://127.0.0.1:9', ...envOver,
    },
    encoding: 'utf8',
  });

  const idFile = path.join(sessions, 'agent-8.id');
  const stateFile = path.join(sessions, 'agent-8.state.json');
  const costFile = path.join(sessions, 'agent-8.cost.json');
  const eventsFile = path.join(sessions, 'agent-8.events.jsonl');

  fs.writeFileSync(idFile, `${ OWN }\n`);
  fs.writeFileSync(stateFile, JSON.stringify({ event: 'Stop', sessionId: OWN }) + '\n');
  fs.writeFileSync(costFile, JSON.stringify({ usd: 1.25, sessionId: OWN }) + '\n');
  fs.writeFileSync(eventsFile, JSON.stringify({ event: 'Stop', sessionId: OWN }) + '\n');

  const snap = () => ({
    id:     fs.readFileSync(idFile, 'utf8'),
    state:  fs.readFileSync(stateFile, 'utf8'),
    cost:   fs.readFileSync(costFile, 'utf8'),
    events: fs.readFileSync(eventsFile, 'utf8'),
  });
  const before = snap();

  // Case 1: nested claude -> bash -> claude (2 claude ancestors), even without MC_LOOP_PID.
  const nestedProc = makeProc('nested', [
    { pid: process.pid, comm: 'claude', ppid: 50001 },
    { pid: 50001, comm: 'bash', ppid: 50002 },
    { pid: 50002, comm: 'claude', ppid: 50003 },
    { pid: 50003, comm: 'claude-session.', ppid: 1 },
  ]);

  for (const [args, payload] of [
    [[], { hook_event_name: 'SessionStart', session_id: STRANGER, cwd: '/tmp' }],
    [[], { hook_event_name: 'UserPromptSubmit', session_id: STRANGER, prompt: 'Reply ok' }],
    [['status'], { session_id: STRANGER, cost: { total_cost_usd: 0.01 } }],
  ]) {
    const res = runHook(args, payload, { MC_PROC_DIR: nestedProc, MC_LOOP_PID: '' });

    assert.equal(res.status, 0);
  }
  assert.deepEqual(snap(), before, 'nested claude hook leaves .id, .state.json, .cost.json, and .events.jsonl untouched');

  // Case 2: single claude ancestor whose parent PID !== MC_LOOP_PID (e.g. subshell probe).
  const mismatchProc = makeProc('mismatch', [
    { pid: process.pid, comm: 'claude', ppid: 60001 },
    { pid: 60001, comm: 'bash', ppid: 60002 },
    { pid: 60002, comm: 'claude-session.', ppid: 1 },
  ]);

  for (const [args, payload] of [
    [[], { hook_event_name: 'SessionStart', session_id: STRANGER, cwd: '/tmp' }],
    [['status'], { session_id: STRANGER, cost: { total_cost_usd: 0.01 } }],
  ]) {
    const res = runHook(args, payload, { MC_PROC_DIR: mismatchProc, MC_LOOP_PID: '60002' });

    assert.equal(res.status, 0);
  }
  assert.deepEqual(snap(), before, 'claude whose parent !== MC_LOOP_PID leaves all session files untouched');

  // Case 3: top-level claude whose parent PID === MC_LOOP_PID (via sh wrapper -> claude -> claude-session).
  const topProc = makeProc('top', [
    { pid: process.pid, comm: 'sh', ppid: 70001 },
    { pid: 70001, comm: 'claude', ppid: 70002 },
    { pid: 70002, comm: 'claude-session.', ppid: 1 },
  ]);

  assert.equal(runHook([], { hook_event_name: 'SessionStart', session_id: LATER, cwd: '/w' }, { MC_PROC_DIR: topProc, MC_LOOP_PID: '70002' }).status, 0);
  assert.equal(runHook(['status'], { session_id: LATER, cost: { total_cost_usd: 2.5 } }, { MC_PROC_DIR: topProc, MC_LOOP_PID: '70002' }).status, 0);
  assert.equal(fs.readFileSync(idFile, 'utf8').trim(), LATER, 'top-level claude updates .id');
  assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).sessionId, LATER, 'top-level claude updates .state.json');
  assert.equal(JSON.parse(fs.readFileSync(costFile, 'utf8')).usd, 2.5, 'top-level claude updates .cost.json');
  assert.ok(fs.readFileSync(eventsFile, 'utf8').includes(LATER), 'top-level claude appends to .events.jsonl');

  // Case 4: legacy pane (single claude ancestor, MC_LOOP_PID unset) still writes normally.
  assert.equal(runHook([], { hook_event_name: 'SessionStart', session_id: OWN, cwd: '/w' }, { MC_PROC_DIR: topProc, MC_LOOP_PID: '' }).status, 0);
  assert.equal(fs.readFileSync(idFile, 'utf8').trim(), OWN, 'legacy pane without MC_LOOP_PID still updates .id');
});
