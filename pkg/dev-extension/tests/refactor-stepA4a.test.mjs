// Step A4a of the data-model refactor: a conversation's lifecycle is agents-api's
// (agents/docs/data-model/refactor-plan.md, step A4). agents-api makes, names and ends a conversation,
// stages its context, queues its first message and marks who started it, over HTTP, running the
// sessions.sh verbs dev-api ran by exec, one write at a time per conversation; dev-api calls those
// routes instead of exec'ing. A queued message is appended rather than written whole, so a second
// one sent before the pane starts is said after the first rather than instead of it. `new` stamps
// a generation (`.born`), so a reused id does not inherit the state of the conversation that held
// it before. And the hook's doorbell names its conversation, so one conversation is read rather
// than every state file in the pod.
//
// The real sessions.sh runs here against a pod laid out in a temporary directory, and the real
// state-api.mjs against that. server.mjs cannot be imported (it reads a service account token at
// load), so its functions are taken out of the source and run against fakes, as in
// refactor-stepA2.test.mjs and refactor-stepA3.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseStates, foldConversations, foldConversation, factsOfGeneration, bornStamp,
} from '../agent-conversations.mjs';
import {
  agentsListingEmpty, agentsListingRow, agentsListingState, agentsListingApply, agentsListingUnseen, agentsListingOne, agentsListingReborn,
} from '../dev-api/agents-listing.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';
import {
  agentsApiSupervisor, agentsApiDecision, agentsApiUnsent, agentsApiRefusal, AGENTS_API_VERSION,
} from '../dev-api/agents-api.mjs';
import { POD_SETTLE_MS, hookAsks } from '../agent-activity.mjs';
import { openCapacity } from './capacity-open.mjs';
import { serverPods, serverPodsListing } from './server-pods-rig.mjs';
import { isDiscussion, pickConversation } from '../conversation-pick.mjs';
import { locationSlug } from '../conversation-id.mjs';
import { addConversation, newSetup, setupRequest } from '../dev-api/workspace-setup.mjs';
// What /seed holds for a source file: an .mjs without its comments (scripts/seed-strip.mjs).
import { seedCopyOf } from '../../../scripts/seed-strip.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const service = read('seed/agent/state-api.mjs');
const sessionsSource = read('seed/agent/sessions.sh');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NOW = Date.parse('2026-11-14T12:00:00Z');
const SEPARATOR = '\n\n--- Another message, sent before this conversation started: ---\n\n';

/** One of server.mjs's functions, by name, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** One line of server.mjs, from where `prefix` starts it. */
function line(prefix) {
  const at = server.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `server.mjs has no ${ prefix }`);

  return server.slice(at, server.indexOf('\n', at));
}

/** A statement of server.mjs that runs over lines, from where `prefix` starts it to its closing `};`. */
function block(prefix) {
  const at = server.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `server.mjs has no ${ prefix }`);

  return server.slice(at, server.indexOf('\n};\n', at) + 3);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

/** A port nothing is listening on, for a service started as a child process. */
function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();

      s.close(() => resolve(port));
    });
  });
}

/**
 * The real sessions.sh with its fixed places moved under `w`, and its re-exec as the pane's user
 * taken out: these run as whoever runs the tests, and /seed is not there.
 */
function sessionsScript(w) {
  return sessionsSource
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then[\s\S]*?^fi$/m, '')
    .replace('SESSIONS=/workspace/sessions', `SESSIONS=${ w }/sessions`)
    .replace('AGENT_HOME=/workspace/.home', `AGENT_HOME=${ w }/.home`)
    .replace('PANES=/workspace/.panes', `PANES=${ w }/.panes`)
    .replace('IMAGES=/workspace/.images', `IMAGES=${ w }/.images`);
}

/**
 * tmux, as far as sessions.sh asks it: a pane is up while `$PANES_UP/<id>` exists, and that file
 * holds the pid of the pane's process.
 */
const FAKE_TMUX = [
  '#!/bin/sh',
  'cmd=$1; shift',
  "t=''",
  'while [ $# -gt 0 ]; do case "$1" in -t) t=$2; shift 2 ;; *) shift ;; esac; done',
  't=${t#=}; t=${t%:}; id=${t#mc-}',
  'case "$cmd" in',
  '  has-session) [ -f "$PANES_UP/$id" ] ;;',
  '  display-message) [ -f "$PANES_UP/$id" ] && cat "$PANES_UP/$id" ;;',
  '  kill-session) rm -f "$PANES_UP/$id" ;;',
  '  *) exit 1 ;;',
  'esac',
].join('\n');

/**
 * A pane's process with the agent running under it: a shell whose child is called claude. Its pid
 * is what tmux would say the pane's is.
 */
function agentPane(t, dir) {
  const claude = path.join(dir, 'claude');

  writeFile(claude, '#!/bin/sh\nsleep 30\n', 0o755);
  const pane = spawn('/bin/sh', ['-c', `"${ claude }" & wait`], { detached: true, stdio: 'ignore' });

  t.after(() => {
    try {
      process.kill(-pane.pid, 'SIGKILL');
    } catch { /* gone */ }
  });

  return pane.pid;
}

// ── sessions.sh, for real ───────────────────────────────────────────────────────────────────

/** A pod laid out in a temporary directory, and the real sessions.sh over it. */
function podRig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a4a-pod-'));
  const w = path.join(dir, 'w');
  const bin = path.join(dir, 'bin');
  const up = path.join(dir, 'up');
  const at = (...p) => path.join(w, ...p);

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(at('sessions'), { recursive: true });
  fs.mkdirSync(up);
  writeFile(path.join(dir, 'sessions.sh'), sessionsScript(w), 0o755);
  writeFile(path.join(bin, 'tmux'), FAKE_TMUX, 0o755);

  return {
    dir,
    at,
    up,
    put:   (p, text) => writeFile(at(p), text),
    has:   (p) => fs.existsSync(at(p)),
    text:  (p) => fs.readFileSync(at(p), 'utf8'),
    mkdir: (p) => fs.mkdirSync(at(p), { recursive: true }),
    run:   (verb, ...args) => {
      const opts = typeof args.at(-1) === 'object' ? args.pop() : {};

      return spawnSync('/bin/sh', [path.join(dir, 'sessions.sh'), verb, ...args], {
        encoding: 'utf8', input: opts.input ?? '', env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }`, PANES_UP: up },
      });
    },
  };
}

test('new stamps the generation it hands an id out at, and clears what the last holder left to be taken', (t) => {
  const pod = podRig(t);

  // What the previous p-ws-1 left beside where its directory was: `end` keeps the hook's two files.
  // Its number comes round again once the base has been past 999.
  pod.put('.numbers/p-ws', '999\n');
  pod.put('sessions/p-ws-1.state.json', '{"event":"Stop","at":"2026-01-01T00:00:00.000Z"}\n');
  pod.put('sessions/p-ws-1.events.jsonl', '{"event":"Stop","at":"2026-01-01T00:00:00.000Z"}\n');
  pod.put('sessions/p-ws-1.context.md', 'what the old one was to be told');
  pod.put('sessions/p-ws-1.by', 'api');
  pod.put('.queue/p-ws-1', 'what the old one was to be asked');
  const began = Date.now();
  const made = pod.run('new', 'ws');

  assert.equal(made.status, 0, made.stderr);
  assert.equal(made.stdout, 'p-ws-1\n', 'the id, alone, as callers read it');
  const born = pod.text('sessions/p-ws-1/.born').trim();

  assert.match(born, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'to the millisecond, as the hook stamps its own');
  assert.ok(Date.parse(born) >= began - 1_000 && Date.parse(born) <= Date.now(), born);
  assert.equal(bornStamp(`${ born }\n`), born);
  for (const gone of ['sessions/p-ws-1.context.md', 'sessions/p-ws-1.by', '.queue/p-ws-1']) {
    assert.ok(!pod.has(gone), `${ gone }: taken by whatever reads it, whatever its age`);
  }
  for (const kept of ['sessions/p-ws-1.state.json', 'sessions/p-ws-1.events.jsonl']) {
    assert.ok(pod.has(kept), `${ kept }: kept, and read as the previous conversation's by its generation`);
  }

  // The next one is the next ordinal, with a stamp of its own; mkdir still settles who gets which.
  assert.equal(pod.run('new', 'ws', 'review').stdout, 'p-ws_review-2\n');
  assert.ok(pod.has('sessions/p-ws_review-2/.born'));
  assert.equal(pod.run('new', '').stdout, 'agent-1\n');
});

test('end keeps the hook\'s state file and event log, and says why where it does it', (t) => {
  const pod = podRig(t);

  assert.equal(pod.run('new', 'ws').stdout, 'p-ws-1\n');
  pod.put('sessions/p-ws-1.state.json', '{"event":"Stop"}\n');
  pod.put('sessions/p-ws-1.events.jsonl', '{"event":"Stop"}\n');
  pod.put('.queue/p-ws-1', 'waiting');
  assert.match(pod.run('end', 'p-ws-1').stdout, /^ok$/m);
  assert.ok(!pod.has('sessions/p-ws-1') && !pod.has('.queue/p-ws-1'));
  assert.ok(pod.has('sessions/p-ws-1.state.json') && pod.has('sessions/p-ws-1.events.jsonl'));
  const end = sessionsSource.slice(sessionsSource.indexOf('  end)'), sessionsSource.indexOf('  ids)'));

  assert.match(end, /GET \/conversations\/<id>\/events/);
  assert.match(end, /the generation `new` stamps is what\s+# stops that now/);
});

test('queue appends after what is waiting, with a line between, and says all that is waiting', (t) => {
  const pod = podRig(t);

  pod.mkdir('sessions/p-ws-1');
  const first = pod.run('queue', 'p-ws-1', { input: 'Review it.' });

  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout, 'Review it.');
  const second = pod.run('queue', 'p-ws-1', { input: 'And the tests.\n' });

  assert.equal(second.stdout, `Review it.${ SEPARATOR }And the tests.\n`, 'the first is still there, and first');
  assert.equal(pod.text('.queue/p-ws-1'), second.stdout);

  const missing = pod.run('queue', 'p-ws-9', { input: 'x' });

  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /there is no conversation called p-ws-9/);
  assert.equal(pod.run('queue', 'p-ws-1', { input: '' }).status, 2, 'nothing to queue');
  assert.equal(pod.run('queue', '../x', { input: 'x' }).status, 2, 'not an id');
});

test('a message queued with an id is taken once, while it waits and after the pane took it, until its conversation ends', (t) => {
  const pod = podRig(t);
  const queue = (input, ...id) => pod.run('queue', 'p-ws-1', ...id, { input }).stdout;
  const said = (id) => pod.run('said', 'p-ws-1', id).stdout.trim();

  pod.mkdir('sessions/p-ws-1');
  assert.equal(said('m.1'), 'no');
  assert.equal(queue('one', 'm.1'), 'one');
  assert.equal(queue('one', 'm.1'), 'one', 'its answer was lost: asked again');
  assert.equal(queue('two', 'm-1'), `one${ SEPARATOR }two`, 'a dot is a dot');
  fs.rmSync(pod.at('.queue/p-ws-1'));
  assert.equal(queue('one', 'm.1'), '', 'the pane took it');
  assert.deepEqual([said('m.1'), said('m-1'), said('m')], ['yes', 'yes', 'no']);
  assert.equal(pod.run('said', 'p-ws-1').status, 2);
  pod.run('end', 'p-ws-1');
  assert.deepEqual(fs.readdirSync(pod.at('.queue')), []);
  // An id is given out again past 999, and what its last holder left is not the new one's.
  const left = ['.queue/p-ws-1', '.queue/.p-ws-1.said', 'sessions/p-ws-1.context.md', 'sessions/p-ws-1.by', 'sessions/p-ws-1.cost.json'];

  left.forEach((file) => pod.put(file, 'm.1\n'));
  pod.put('.numbers/p-ws', '999\n');
  assert.equal(pod.run('new', 'ws').stdout, 'p-ws-1\n');
  assert.deepEqual(left.filter(pod.has), []);
  assert.equal(said('m.1'), 'no');
});

test('unqueue takes out only what was typed in, and leaves what was queued after it waiting', (t) => {
  const pod = podRig(t);

  pod.mkdir('sessions/p-ws-1');
  pod.run('queue', 'p-ws-1', { input: 'first' });
  pod.run('queue', 'p-ws-1', { input: 'second' });
  assert.equal(pod.run('unqueue', 'p-ws-1', { input: 'first' }).stdout.trim(), 'left');
  assert.equal(pod.text('.queue/p-ws-1'), 'second', 'without the line that joined it on');
  assert.equal(pod.run('unqueue', 'p-ws-1', { input: 'something else' }).stdout.trim(), 'left', 'not what is there: left alone');
  assert.equal(pod.text('.queue/p-ws-1'), 'second');
  assert.equal(pod.run('unqueue', 'p-ws-1', { input: 'second' }).stdout.trim(), 'ok');
  assert.ok(!pod.has('.queue/p-ws-1'));
  pod.run('queue', 'p-ws-1', { input: 'third' });
  assert.equal(pod.run('unqueue', 'p-ws-1').stdout.trim(), 'ok', 'nothing said: all of it');
  assert.ok(!pod.has('.queue/p-ws-1'));
  assert.deepEqual(fs.readdirSync(pod.at('.queue')), [], 'and nothing of its own left behind');
});

test('stage and mark write the context and the origin beside the conversation', (t) => {
  const pod = podRig(t);

  pod.mkdir('sessions/agent-3');
  assert.equal(pod.run('stage', 'agent-3', { input: 'Lines 4-9 of x.vue' }).stdout.trim(), 'ok');
  assert.equal(pod.text('sessions/agent-3.context.md'), 'Lines 4-9 of x.vue');
  assert.equal(pod.run('stage', 'agent-9', { input: 'x' }).status, 1);
  assert.equal(pod.run('mark', 'agent-3', 'api').stdout.trim(), 'ok');
  assert.equal(pod.text('sessions/agent-3.by'), 'api');
  assert.equal(pod.run('mark', 'agent-3', 'root').status, 2);
  assert.deepEqual(fs.readdirSync(pod.at('sessions')).sort(), ['agent-3', 'agent-3.by', 'agent-3.context.md']);
});

test('state reads one conversation\'s line and the sentinel; pane says alive, agent and queued', async(t) => {
  const pod = podRig(t);

  pod.mkdir('sessions/p-ws-1');
  pod.mkdir('sessions/p-ws-2');
  pod.put('sessions/p-ws-1.state.json', '{"event":"Stop","at":"2026-11-14T12:00:00.000Z"}\n');
  pod.put('sessions/p-ws-10.state.json', '{"event":"Stop"}\n');
  const one = pod.run('state', 'p-ws-1').stdout.trim().split('\n');

  assert.deepEqual(one.map((l) => l.split('\t')[0]), ['p-ws-1', '@@end'], 'that one, not p-ws-10');
  assert.equal(one[0], 'p-ws-1\tno\t-1\t{"event":"Stop","at":"2026-11-14T12:00:00.000Z"}');
  assert.deepEqual(pod.run('state', 'p-ws-2').stdout.trim().split('\n'), ['@@end'], 'no state file: an answer, and an empty one');
  assert.equal(pod.run('state', '').status, 2);

  assert.deepEqual(pod.run('pane', 'p-ws-1').stdout.trim().split('\n'), ['@@END'], 'no pane');
  fs.writeFileSync(path.join(pod.up, 'p-ws-1'), `${ agentPane(t, pod.dir) }\n`);
  await sleep(200);
  pod.run('queue', 'p-ws-1', { input: 'go' });
  assert.deepEqual(pod.run('pane', 'p-ws-1').stdout.trim().split('\n'), ['alive', 'child claude', 'queued', '@@END']);
  fs.writeFileSync(path.join(pod.up, 'p-ws-2'), '');
  assert.deepEqual(pod.run('pane', 'p-ws-2').stdout.trim().split('\n'), ['alive', '@@END'], 'a pane with nothing in it is not the agent');
});

/** The queue's reader as each pane script defines it, run on `file`. */
function takeQueue(script, file) {
  const text = read(script);
  const start = text.indexOf('take_queue() {');
  const fn = text.slice(start, text.indexOf('\n}\n', start) + 3);

  assert.ok(start > 0, `${ script } has take_queue`);

  return spawnSync('/bin/bash', ['-c', `${ fn }\nPROMPT=$(take_queue "$1")\nprintf '%s' "$PROMPT"`, 'take', file], { encoding: 'utf8' });
}

test('the pane takes every queued message as one first prompt, in order, under the queue\'s lock', async(t) => {
  for (const script of ['seed/claude-session.sh', 'seed/agy-session.sh']) {
    const pod = podRig(t);

    pod.mkdir('sessions/p-ws-1');
    pod.run('queue', 'p-ws-1', { input: 'Review #9.' });
    pod.run('queue', 'p-ws-1', { input: 'Then address the comments.' });
    const took = takeQueue(script, pod.at('.queue/p-ws-1'));

    assert.equal(took.stdout, `Review #9.${ SEPARATOR }Then address the comments.`, script);
    assert.ok(!pod.has('.queue/p-ws-1'), `${ script }: used once and then gone`);
    assert.match(read(script), /if \[ -n "\$QUEUE" \] && \[ -f "\$QUEUE" \]; then\n {2}PROMPT=\$\(take_queue "\$QUEUE"\)\nfi/);

    // While `queue` holds the lock, the pane waits for it rather than reading half a queue.
    pod.run('queue', 'p-ws-1', { input: 'Again.' });
    const holder = spawn('flock', [pod.at('.queue'), 'sleep', '0.7'], { stdio: 'ignore' });

    await sleep(150);
    const began = Date.now();

    assert.equal(takeQueue(script, pod.at('.queue/p-ws-1')).stdout, 'Again.');
    assert.ok(Date.now() - began >= 400, `${ Date.now() - began } ms: it waited`);
    await new Promise((resolve) => holder.on('exit', resolve));
  }
});

// ── agents-api for real, over that pod ──────────────────────────────────────────────────────

const STATE_TOKEN = 'e'.repeat(64);
let port;
let tmp;
let w;
let ctl;
let up;
let child;

/** A request to agents-api: its status, version header and body. */
async function call(p, { method = 'GET', body, token = STATE_TOKEN } = {}) {
  const resp = await fetch(`http://127.0.0.1:${ port }${ p }`, {
    method,
    headers: { 'x-state-token': token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body:    body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

  return { status: resp.status, version: resp.headers.get('x-state-api'), answer: await resp.json() };
}

const post = (p, body) => call(p, { method: 'POST', body });

/** What sessions.sh was asked, as `{ verb, arg, start, end }`, from the wrapper's log. */
function runs() {
  const lines = fs.existsSync(path.join(ctl, 'log')) ? fs.readFileSync(path.join(ctl, 'log'), 'utf8').trim().split('\n') : [];
  const open = new Map();
  const out = [];

  for (const l of lines.filter(Boolean)) {
    const [what, verb, arg, ms] = l.split(' ');
    const key = `${ verb } ${ arg }`;

    if (what === 'start') {
      const run = {
        verb, arg, start: Number(ms), end: Infinity,
      };

      out.push(run);
      open.set(key, [...(open.get(key) || []), run]);
    } else {
      const run = (open.get(key) || []).shift();

      if (run) {
        run.end = Number(ms);
      }
    }
  }

  return out;
}

const stateLine = (event, at = new Date().toISOString()) => `${ JSON.stringify({ event, at, transcript: '' }) }\n`;

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a4a-api-'));
  // The chat is read as the pane's user, who has to be able to reach the pod's files.
  fs.chmodSync(tmp, 0o755);
  const seed = path.join(tmp, 'seed');
  const bin = path.join(tmp, 'bin');
  const nowS = Math.floor(Date.now() / 1000);

  w = path.join(tmp, 'workspace');
  ctl = path.join(tmp, 'ctl');
  up = path.join(tmp, 'up');
  for (const d of [seed, bin, ctl, up, path.join(w, 'sessions')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'chat-read.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  writeFile(path.join(tmp, 'real-sessions.sh'), sessionsScript(w), 0o755);
  /*
   * The real script behind a wrapper that logs when each run began and ended, and can make a verb
   * slow before it runs (`slow-<verb>`), slow after it has read the files (`late-<verb>`), or fail
   * with a code and a word on stderr (`exit-<verb>`, `say-<verb>`).
   */
  writeFile(path.join(seed, 'sessions.sh'), [
    '#!/bin/sh',
    `C=${ ctl }`,
    `REAL=${ path.join(tmp, 'real-sessions.sh') }`,
    'echo "start $1 ${2:--} $(date +%s%3N)" >> "$C/log"',
    'if [ -f "$C/exit-$1" ]; then cat "$C/say-$1" >&2 2>/dev/null; code=$(cat "$C/exit-$1"); echo "end $1 ${2:--} $(date +%s%3N)" >> "$C/log"; exit "$code"; fi',
    '[ -f "$C/slow-$1" ] && sleep "$(cat "$C/slow-$1")"',
    'if [ -f "$C/late-$1" ]; then out=$(/bin/sh "$REAL" "$@"); rc=$?; sleep "$(cat "$C/late-$1")"; printf \'%s\\n\' "$out"; else /bin/sh "$REAL" "$@"; rc=$?; fi',
    'echo "end $1 ${2:--} $(date +%s%3N)" >> "$C/log"',
    'exit $rc',
  ].join('\n'), 0o755);
  writeFile(path.join(bin, 'tmux'), FAKE_TMUX, 0o755);
  writeFile(path.join(tmp, 'proc/1/stat'), `1 (boot sh) S ${ Array.from({ length: 18 }, () => '0').join(' ') } 0 0 0\n`);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ nowS - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), STATE_TOKEN, 0o600);
  execFileSync('chmod', ['-R', 'a+rX', w]);
  port = await freePort();

  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      PANES_UP:             up,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_PROC:       path.join(tmp, 'proc'),
      STATE_API_AGED_MS:    '300',
      STATE_API_WAIT_MS:    '4000',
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

const inW = (...p) => path.join(w, ...p);

test('POST /conversations/new makes one, named, and the id is the pod\'s', async() => {
  const made = await post('/conversations/new', { workspace: 'one', location: 'review', title: 'Review #9' });

  assert.equal(made.status, 200);
  assert.equal(made.version, String(AGENTS_API_VERSION));
  // `adapter`: the runtime it was given, written as its flag; '' when none was (chats P1, plan 1.1).
  assert.deepEqual(made.answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id: 'p-one_review-1', title: 'Review #9', adapter: '',
  });
  assert.equal(fs.readFileSync(inW('sessions/p-one_review-1/.title'), 'utf8'), 'Review #9\n', 'as sessions.sh rename writes it');
  assert.ok(bornStamp(fs.readFileSync(inW('sessions/p-one_review-1/.born'), 'utf8')));
  assert.deepEqual((await post('/conversations/new', { workspace: 'one' })).answer.id, 'p-one-2', 'counted across the base');
  assert.deepEqual((await post('/conversations/new', {})).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id: 'agent-1', title: '', adapter: '',
  });
});

test('rename, context, origin, queue, unqueue and end: each its sessions.sh verb, and its answer', async() => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'two' });

  assert.deepEqual((await post('/conversations/rename', { id, title: 'Fix #3' })).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id, title: 'Fix #3',
  });
  assert.equal(fs.readFileSync(inW(`sessions/${ id }/.title`), 'utf8'), 'Fix #3\n');
  assert.equal((await post('/conversations/context', { id, text: 'Lines 4-9' })).status, 200);
  assert.equal(fs.readFileSync(inW(`sessions/${ id }.context.md`), 'utf8'), 'Lines 4-9');
  assert.equal((await post('/conversations/origin', { id, by: 'api' })).status, 200);
  assert.equal(fs.readFileSync(inW(`sessions/${ id }.by`), 'utf8'), 'api');

  // What any other browser reads of it (V30).
  const waiting = async(of) => (await call(`/conversations/read?id=${ of }&what=queued`)).answer;

  assert.equal((await waiting(id)).text, '');
  assert.equal((await post('/conversations/queue', { id, text: 'Fix it.' })).answer.queued, 'Fix it.');
  assert.equal((await post('/conversations/queue', { id, text: 'With a test.' })).answer.queued, `Fix it.${ SEPARATOR }With a test.`);
  const { ok, text } = await waiting(id);

  assert.deepEqual([ok, text], [true, `Fix it.${ SEPARATOR }With a test.`]);
  assert.equal((await waiting('../two')).ok, false);
  assert.deepEqual((await post('/conversations/unqueue', { id, text: 'Fix it.' })).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id, left: true,
  });
  assert.equal(fs.readFileSync(inW(`.queue/${ id }`), 'utf8'), 'With a test.');
  const said = async() => (await post('/conversations/said', { id, messageId: 'm-1' })).answer.said;

  assert.equal(await said(), false);
  for (const _ of [1, 2]) {
    assert.equal((await post('/conversations/queue', { id, text: 'Once.', messageId: 'm-1' })).answer.queued, `With a test.${ SEPARATOR }Once.`);
  }
  assert.equal(await said(), true);

  assert.equal((await post('/conversations/end', { id })).status, 200);
  assert.ok(!fs.existsSync(inW('sessions', id)) && !fs.existsSync(inW('.queue', id)));
});

test('what a write cannot do is its status and what the script said; nothing is ever a 405', async() => {
  const answer = (status, error) => ({ status, error });
  const got = async(p, body) => {
    const r = await post(p, body);

    assert.equal(r.version, String(AGENTS_API_VERSION), `${ p }: the version rides on a refusal too`);

    return answer(r.status, r.answer.error);
  };

  assert.deepEqual(await got('/conversations/rename', { id: 'p-two-77', title: 'x' }), answer(409, 'there is no conversation called p-two-77'), 'exit 1: the pod says no');
  assert.deepEqual(await got('/conversations/queue', { id: 'p-two-77', text: 'x' }), answer(409, 'there is no conversation called p-two-77'));
  assert.deepEqual(await got('/conversations/queue', { id: '../etc', text: 'x' }), answer(400, 'Bad id.'));
  assert.deepEqual(await got('/conversations/queue', { id: 'agent-1', text: '' }), answer(400, 'There is no text.'));
  assert.deepEqual(await got('/conversations/queue', { id: 'agent-1', text: 7 }), answer(400, 'text is not a string.'));
  assert.deepEqual(await got('/conversations/queue', { id: 'agent-1', text: 'x', messageId: '../x' }), answer(400, 'Bad messageId.'));
  assert.deepEqual(await got('/conversations/said', { id: 'agent-1' }), answer(400, 'There is no messageId.'));
  assert.deepEqual(await got('/conversations/origin', { id: 'agent-1', by: 'root' }), answer(400, 'Bad by.'));
  assert.deepEqual(await got('/conversations/new', { workspace: 'Not One' }), answer(400, 'Bad workspace.'));
  assert.deepEqual(await got('/conversations/new', { location: 'x'.repeat(49) }), answer(400, 'location is longer than 48 characters.'));

  fs.writeFileSync(path.join(ctl, 'exit-rename'), '2');
  fs.writeFileSync(path.join(ctl, 'say-rename'), 'not a session id: agent-1\nmore\n');
  assert.deepEqual(await got('/conversations/rename', { id: 'agent-1', title: 'x' }), answer(400, 'not a session id: agent-1'), 'exit 2: what it was asked is not a thing it does');
  fs.writeFileSync(path.join(ctl, 'exit-rename'), '3');
  fs.writeFileSync(path.join(ctl, 'say-rename'), '');
  assert.deepEqual(await got('/conversations/rename', { id: 'agent-1', title: 'x' }), answer(500, 'sessions.sh rename exited 3'), 'anything else: a 500 that says so');
  fs.rmSync(path.join(ctl, 'exit-rename'));

  const notJson = await call('/conversations/end', { method: 'POST', body: '{"id":' });

  assert.deepEqual([notJson.status, notJson.answer.error], [400, 'The body is not JSON.']);
  assert.equal((await call('/conversations/end', { method: 'POST', body: '[]' })).status, 400);
  // Paths it does not serve are 404 whatever the method - dev-api replaces a service that 404s, and
  // reads a 405 as one from before the writes - and the token comes first.
  assert.equal((await post('/conversations/archive', { id: 'agent-1' })).status, 404);
  assert.equal((await post('/sessions', {})).status, 404);
  assert.equal((await call('/conversations/new')).status, 404, 'a write is not a read');
  assert.equal((await call('/conversations/end', { method: 'PUT', body: '{}' })).status, 404);
  assert.equal((await call('/conversations/end', { method: 'POST', body: { id: 'agent-1' }, token: 'wrong' })).status, 401);
  assert.ok(fs.existsSync(inW('sessions/agent-1')), 'and nothing was ended by any of them');
  assert.doesNotMatch(service, /send\(405/);
});

test('one writer per conversation: two writes for one id run one after the other, two ids at once', async() => {
  const a = (await post('/conversations/new', { workspace: 'three' })).answer.id;
  const b = (await post('/conversations/new', { workspace: 'three' })).answer.id;

  fs.writeFileSync(path.join(ctl, 'slow-queue'), '0.4');
  try {
    await Promise.all([
      post('/conversations/queue', { id: a, text: 'one' }),
      post('/conversations/queue', { id: a, text: 'two' }),
      post('/conversations/queue', { id: b, text: 'three' }),
    ]);
  } finally {
    fs.rmSync(path.join(ctl, 'slow-queue'));
  }
  const queued = runs().filter((r) => r.verb === 'queue' && [a, b].includes(r.arg));
  const ofA = queued.filter((r) => r.arg === a).sort((x, y) => x.start - y.start);
  const ofB = queued.find((r) => r.arg === b);

  assert.equal(ofA.length, 2);
  assert.ok(ofA[1].start >= ofA[0].end, `${ a }: the second began after the first ended (${ ofA[0].end } <= ${ ofA[1].start })`);
  assert.ok(ofB.start < ofA[0].end && ofB.end > ofA[0].start, `${ b } ran alongside ${ a }'s first`);
  const text = fs.readFileSync(inW('.queue', a), 'utf8');

  assert.ok([`one${ SEPARATOR }two`, `two${ SEPARATOR }one`].includes(text), JSON.stringify(text));
  assert.match(service, /`new` needs no turn: it has no id until mkdir has\n \* given it one/);
});

test('two messages queued before the pane starts both reach it, through agents-api and the pane\'s own reader', async() => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'four' });

  await post('/conversations/queue', { id, text: 'The setup\'s first message.' });
  const second = await post('/conversations/queue', { id, text: 'An automation\'s, while the first still waits.' });

  assert.equal(second.answer.queued, `The setup's first message.${ SEPARATOR }An automation's, while the first still waits.`);
  assert.equal(takeQueue('seed/claude-session.sh', inW('.queue', id)).stdout, second.answer.queued);
  assert.ok(!fs.existsSync(inW('.queue', id)));
});

test('GET /conversations/pane: alive, the agent in it, and a message waiting', async(t) => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'five' });

  assert.deepEqual((await call(`/conversations/pane?id=${ id }`)).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id, alive: false, agent: false, queued: false,
  });
  fs.writeFileSync(path.join(up, id), `${ agentPane(t, tmp) }\n`);
  await sleep(200);
  await post('/conversations/queue', { id, text: 'go' });
  assert.deepEqual((await call(`/conversations/pane?id=${ id }`)).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id, alive: true, agent: true, queued: true,
  });
  fs.writeFileSync(path.join(up, id), '');
  assert.equal((await call(`/conversations/pane?id=${ id }`)).answer.agent, false, 'a shell in the pane is not the agent');
  fs.rmSync(path.join(up, id));
  assert.equal((await call('/conversations/pane?id=..%2Fx')).answer.ok, false);
});

test('GET /conversations/held and /project-sessions/now: housekeeping\'s list, and one read after the ask', async() => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'six', title: 'Six' });
  const held = (await call('/conversations/held')).answer;

  assert.equal(held.ok, true);
  assert.ok(held.ids.includes(id) && held.ids.every((h) => h.startsWith('p-')), held.ids.join(' '));
  const asked = Date.now();
  const now = (await call('/project-sessions/now?project=six')).answer;

  assert.equal(now.ok, true, now.error);
  assert.equal(now.text, `${ id }\tSix\t\n`);
  assert.ok(runs().some((r) => r.verb === 'list' && r.arg === 'six' && r.start >= asked - 5), 'from a run that began after it was asked');
  assert.equal((await call('/project-sessions/now?project=Six')).answer.ok, false);
});

test('a reused id is a new generation: the old conversation\'s state file is not its state', async() => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'seven' });
  const listed = async() => (await call('/conversations/now?workspace=seven')).answer.conversations.find((c) => c.id === id);

  fs.writeFileSync(path.join(up, id), '');
  writeFile(inW('sessions', `${ id }.state.json`), stateLine('Stop'));
  const first = await listed();

  assert.equal(first.state, 'idle');
  assert.equal(first.stamped, true);
  assert.equal(first.born, bornStamp(fs.readFileSync(inW('sessions', id, '.born'), 'utf8')));

  // Ended, and the id handed out again, as it is once its base has been past 999.
  await post('/conversations/end', { id });
  writeFile(inW('.numbers', 'p-seven'), '999\n');
  await sleep(5);
  assert.equal((await post('/conversations/new', { workspace: 'seven' })).answer.id, id);
  assert.ok(fs.existsSync(inW('sessions', `${ id }.state.json`)), 'the old state file is still there');
  const again = await listed();

  assert.equal(again.state, 'none', 'never opened, not finished with the old hook\'s time on it');
  assert.equal(again.event, '');
  assert.equal(again.at, '');
  assert.ok(Date.parse(again.born) > Date.parse(first.born));
  assert.ok(again.rev > first.rev);
  assert.deepEqual((await call('/conversations/now?workspace=seven')).answer.orphans, [], 'and its old file is no orphan either');
  // Nor does its chat open under the old hook.
  assert.equal(await chatHook(id), '');

  // Its own hook firing is its own, once its pane is up (`end` took the last one's down).
  fs.writeFileSync(path.join(up, id), '');
  writeFile(inW('sessions', `${ id }.state.json`), stateLine('UserPromptSubmit'));
  assert.equal((await listed()).state, 'working');
  assert.equal(JSON.parse(await chatHook(id)).event, 'UserPromptSubmit');
  fs.rmSync(path.join(up, id), { force: true });
});

/** The hook section of a chat read of `id`, as agents-api's `/chat` answers it. */
async function chatHook(id) {
  const q = new URLSearchParams({
    id, n: 'abcd', proj: '-workspace-conversations', home: inW('.home'), cli: 'claude', off: '0', soff: '0',
  });
  const { answer } = await call(`/chat?${ q }`);

  assert.equal(answer.ok, true, answer.error);
  const at = answer.text.indexOf('@@HOOK-abcd\n');

  assert.ok(at >= 0, answer.text.slice(0, 400));

  return answer.text.slice(at + 12, answer.text.indexOf('\n@@ENDHOOK-abcd', at)).trim();
}

test('a conversation made before the stamp keeps its state, and is not reset', async() => {
  fs.mkdirSync(inW('sessions/p-eight-1'));
  fs.writeFileSync(path.join(up, 'p-eight-1'), '');
  // Its state file is older than its directory reads, which a stamp would call the last holder's.
  writeFile(inW('sessions/p-eight-1.state.json'), stateLine('Stop', new Date(Date.now() - 86_400_000).toISOString()));
  const c = (await call('/conversations/now?workspace=eight')).answer.conversations.find((x) => x.id === 'p-eight-1');

  assert.equal(c.stamped, false);
  assert.equal(c.state, 'idle');
  assert.equal(c.event, 'Stop');
  fs.rmSync(path.join(up, 'p-eight-1'));
});

test('the doorbell\'s read: one conversation, fast, and a listing begun before it does not take it back', async() => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'nine' });

  fs.writeFileSync(path.join(up, id), '');
  writeFile(inW('sessions', `${ id }.state.json`), stateLine('UserPromptSubmit'));
  const before = (await call('/conversations/now')).answer;

  assert.equal(before.conversations.find((c) => c.id === id).state, 'working');

  // A whole run that reads the files now and answers a second and a half later.
  fs.writeFileSync(path.join(ctl, 'late-states-all'), '1.5');
  let whole;

  try {
    whole = call('/conversations/now');
    await sleep(300);
    // The hook writes its Stop and rings; dev-api asks for that one conversation.
    writeFile(inW('sessions', `${ id }.state.json`), stateLine('Stop'));
    const rang = Date.now();
    const one = await call(`/conversations/one?id=${ id }`);
    const took = Date.now() - rang;

    assert.equal(one.status, 200);
    assert.equal(one.answer.ok, true, one.answer.error);
    assert.equal(one.answer.conversation.state, 'idle');
    assert.ok(one.answer.rev > before.rev, 'the listing\'s rev moved with it');
    assert.ok(took < 1_000, `${ took } ms, without waiting for the whole run going`);
    assert.ok(runs().some((r) => r.verb === 'state' && r.arg === id && r.start >= rang - 5), 'its own read, begun after the ring');

    const late = (await whole).answer;

    assert.equal(late.conversations.find((c) => c.id === id).state, 'idle', 'facts read before the doorbell\'s do not take it back');
  } finally {
    fs.rmSync(path.join(ctl, 'late-states-all'), { force: true });
  }
  assert.equal((await call('/conversations')).answer.conversations.find((c) => c.id === id).state, 'idle');

  // Answered from the facts, so the next listing that began after it agrees, and moves nothing.
  await sleep(2_700);
  const settled = (await call('/conversations/now')).answer.conversations.find((c) => c.id === id);

  assert.equal(settled.state, 'idle');
  fs.rmSync(path.join(up, id));
});

test('the doorbell\'s read refuses what is not an id, and finds nothing where there is no conversation', async() => {
  assert.equal((await call('/conversations/one?id=..%2Fx')).answer.ok, false);
  const none = (await call('/conversations/one?id=p-nobody-1')).answer;

  assert.equal(none.ok, true, none.error);
  assert.equal(none.conversation, null, 'not made, or ended: the next listing says it went');
  assert.match(service, /\['\/conversations\/one', async\(url\) => \{/, 'a path of its own, not a parameter on /conversations/now');
});

// ── The fold's two rules, pure ──────────────────────────────────────────────────────────────

const dirOf = (id, extra = {}) => ({
  id, born: '2026-11-14T11:00:00.000Z', stamped: false, title: id, cli: '', ...extra,
});
const factLine = (id, alive, wrote, hook) => `${ [id, alive, wrote, typeof hook === 'string' ? hook : JSON.stringify(hook)].join('\t') }\n`;

test('facts from before a stamped generation are the previous conversation\'s; an unstamped one keeps its own', () => {
  const { facts } = parseStates(`${ factLine('p-ws-1', 'yes', 3, { event: 'Stop', at: '2026-11-14T10:00:00.000Z' }) }@@end\n`);
  const fact = facts.get('p-ws-1');

  assert.equal(fact.stamp, Date.parse('2026-11-14T10:00:00.000Z'));
  assert.equal(factsOfGeneration(dirOf('p-ws-1'), fact), fact, 'no stamp: nothing to compare with');
  // Written before the stamp: the hook's half is the previous conversation's, the pane's is now (2026-11-20).
  const paneOnly = {
    alive: true, resting: false, wroteAgo: -1, event: '', notification: '', message: '', reason: '', at: '', transcript: '', stamp: NaN,
  };

  assert.deepEqual(factsOfGeneration(dirOf('p-ws-1', { stamped: true }), fact), paneOnly, 'written before the stamp: only the pane');
  assert.equal(factsOfGeneration(dirOf('p-ws-1', { stamped: true }), { ...fact, alive: false }), null, 'and nothing at all when no pane runs');
  assert.equal(factsOfGeneration(dirOf('p-ws-1', { stamped: true, born: '2026-11-14T09:00:00.000Z' }), fact), fact);
  assert.deepEqual(factsOfGeneration(dirOf('p-ws-1', { stamped: true }), { ...fact, stamp: NaN }), paneOnly, 'a file that cannot say when is not this one\'s');
  assert.equal(factsOfGeneration(dirOf('p-ws-1', { stamped: true }), null), null);

  // A prompt longer than the listing's 800 bytes leaves JSON that does not parse; its time is still there,
  // and since 2026-12-01 the members before the prompt are read too (conversation-flicker.test.mjs).
  const head = JSON.stringify({ event: 'UserPromptSubmit', at: '2026-11-14T12:00:00.000Z', prompt: 'x'.repeat(2000) }).slice(0, 800);
  const cut = parseStates(`${ factLine('p-ws-2', 'yes', 1, head) }@@end\n`).facts.get('p-ws-2');

  assert.equal(cut.event, 'UserPromptSubmit', 'the members whole before the cut');
  assert.equal(cut.stamp, Date.parse('2026-11-14T12:00:00.000Z'));
  // Cut before the time ends: the time read out of the bytes is all there is.
  const early = parseStates(`${ factLine('p-ws-2', 'yes', 1, head.slice(0, 40)) }@@end\n`).facts.get('p-ws-2');

  assert.equal(early.event, 'UserPromptSubmit');
  assert.equal(early.at, '');

  assert.equal(bornStamp('2026-11-14T12:00:00.123Z\n'), '2026-11-14T12:00:00.123Z');
  assert.equal(bornStamp('2026-11-14T12:00:00Z'), '2026-11-14T12:00:00.000Z');
  for (const bad of ['', 'yesterday', '2026-11-14', '2026-11-14T12:00:00.3NZ', '../../x']) {
    assert.equal(bornStamp(bad), '', bad);
  }
});

test('a listing keeps what a newer read of one conversation folded, and folds the rest', () => {
  const held = new Map();
  const at = NOW;
  const listing = parseStates(`${ factLine('p-ws-1', 'yes', 3, { event: 'UserPromptSubmit', at: new Date(NOW - 2_000).toISOString() }) }${
    factLine('p-ws-2', 'yes', 300, { event: 'Stop', at: new Date(NOW - 300_000).toISOString() }) }@@end\n`).facts;

  foldConversations(held, {
    dirs: [dirOf('p-ws-1'), dirOf('p-ws-2')], facts: listing, podStartedMs: NOW - 3600_000, at, now: NOW,
  });
  const stop = parseStates(`${ factLine('p-ws-1', 'yes', 400, { event: 'Stop', at: new Date(NOW + 1_000).toISOString() }) }@@end\n`).facts.get('p-ws-1');
  const { record, moved } = foldConversation(held, dirOf('p-ws-1'), stop, { podStartedMs: NOW - 3600_000, at: NOW + 1_000, now: NOW + 1_000 });

  assert.equal(moved, true);
  assert.equal(record.state, 'idle');
  // The listing that was going when the doorbell rang still says working; p-ws-1 is kept as it is.
  const later = foldConversations(held, {
    dirs: [dirOf('p-ws-1'), dirOf('p-ws-2')], facts: listing, podStartedMs: NOW - 3600_000, at, now: NOW + 2_000, keep: new Map([['p-ws-1', record]]),
  });

  assert.deepEqual(later.conversations.map((c) => [c.id, c.state]), [['p-ws-1', 'idle'], ['p-ws-2', 'idle']]);
  assert.equal(later.conversations[0], record);
  assert.equal(held.get('p-ws-1').state, 'idle');
  assert.equal(later.changed, false, 'nothing moved backwards, so nothing moved');
});

// ── dev-api's client: a write is asked again only when it cannot have run ───────────────────

/** A supervisor over `answers`, one per request, each `{ status, version, body }` or an error code. */
function writeClient(answers, { holder = true } = {}) {
  const asked = [];
  const execs = [];
  const client = agentsApiSupervisor({
    url:   'http://agents',
    holder: () => holder,
    fetch: async(url, init) => {
      asked.push(`${ init.method || 'GET' } ${ url.replace('http://agents', '') } ${ init.body || '' }`.trim());
      const next = answers.shift();

      if (typeof next === 'string') {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: next } });
      }

      return new Response(JSON.stringify({ version: next.version ?? AGENTS_API_VERSION, ...next.body }), {
        status: next.status, headers: { 'x-state-api': String(next.version ?? AGENTS_API_VERSION) },
      });
    },
    exec: async(verb) => {
      execs.push(verb);

      return { out: `state-api started (9) on 8111\ntoken ${ 'f'.repeat(32) }\n` };
    },
  });

  return { client, asked, execs };
}

test('a write the old service answers 405 replaces it, once, and is asked again', async() => {
  const { client, asked, execs } = writeClient([
    { status: 405, body: { error: 'Only GET.' } },
    { status: 200, body: { ok: true, id: 'p-ws-1', title: '' } },
  ]);

  assert.deepEqual(await client.write('/conversations/new', { workspace: 'ws' }), {
    version: AGENTS_API_VERSION, ok: true, id: 'p-ws-1', title: '',
  });
  assert.deepEqual(execs, ['restart']);
  assert.equal(asked.length, 2);
  assert.equal(agentsApiDecision({ status: 405, version: AGENTS_API_VERSION }), 'restart');
  assert.equal(agentsApiDecision({ status: 405, version: AGENTS_API_VERSION }, { holder: false }), 'wait', 'only the lease holder replaces it');
});

test('a write refused at the token, or never delivered, is asked again; one that may have run is not', async() => {
  const token = writeClient([{ status: 401, body: { error: 'No.' } }, { status: 200, body: { ok: true } }]);

  await token.client.write('/conversations/end', { id: 'p-ws-1' });
  assert.deepEqual(token.execs, ['start']);
  assert.equal(token.asked.length, 2);

  const down = writeClient(['ECONNREFUSED', { status: 200, body: { ok: true } }]);

  await down.client.write('/conversations/end', { id: 'p-ws-1' });
  assert.deepEqual(down.execs, ['start']);

  const lost = writeClient(['UND_ERR_SOCKET', { status: 200, body: { ok: true } }]);

  await assert.rejects(lost.client.write('/conversations/new', { workspace: 'ws' }), (e) => e.status === 503 && /it may have done it/.test(e.message));
  assert.equal(lost.asked.length, 1, 'a conversation made twice is worse than an error');
  assert.deepEqual(lost.execs, [], 'and nothing restarted on a guess');
  assert.equal(agentsApiUnsent({ status: 0, code: 'TimeoutError' }), false);
  assert.equal(agentsApiUnsent({ status: 404, version: AGENTS_API_VERSION }), true);
  assert.equal(agentsApiUnsent({ status: 409, version: AGENTS_API_VERSION }), false);
});

test('a write\'s own refusal comes back with its status and words, and the service is not down for it', async() => {
  const { client, execs } = writeClient([{ status: 409, body: { ok: false, error: 'there is no conversation called p-ws-9', id: 'p-ws-9' } }]);

  await assert.rejects(client.write('/conversations/rename', { id: 'p-ws-9', title: 'x' }), (e) => e.status === 409 && e.message === 'there is no conversation called p-ws-9');
  assert.deepEqual(execs, []);
  assert.equal(client.report().lastError, '');
  assert.equal(agentsApiRefusal({ status: 400, version: AGENTS_API_VERSION, body: { error: 'Bad id.' } }), true);
  assert.equal(agentsApiRefusal({ status: 404, version: AGENTS_API_VERSION, body: { error: 'No such path.' } }), false, 'a missing route is the service\'s, not the write\'s');
  assert.equal(agentsApiRefusal({ status: 500, version: 2, body: { error: 'x' } }), false);
});

// ── dev-api: the lifecycle through agents-api, and no exec for it ───────────────────────────

/**
 * The lifecycle helpers as they ship: agents-api's routes and nothing else.
 */
const HELPERS = ['agentsApi', 'agentsApiWrite', 'newConversation', 'conversationsIn', 'paneOf', 'paneAlive', 'stageContext',
  'queueFirstMessage', 'unqueueMessage', 'markOrigin', 'firstMessageState', 'heldConversations', 'endHeldConversation',
  // Chats P1 (B1): a new conversation's runtime, its owner's setting; nobody acts here, so it is the default's.
  'conversationAdapterFor', 'preferredAdapterFor'];
/** The nine that each call one of agents-api's routes, and the route. */
const LIFECYCLE = [['newConversation', '/conversations/new'], ['conversationsIn', '/project-sessions/now'], ['paneOf', '/conversations/pane'],
  ['stageContext', '/conversations/context'], ['queueFirstMessage', '/conversations/queue'], ['unqueueMessage', '/conversations/unqueue'],
  ['markOrigin', '/conversations/origin'], ['heldConversations', '/conversations/held'], ['endHeldConversation', '/conversations/end']];
const helperCode = (...more) => [`const CONV_ID_PATTERN = ${ JSON.stringify(CONV_ID_PATTERN) };`, line('const CONVERSATION_ID ='), ...[...HELPERS, ...more].map(slice)].join('\n');

/** wsConversation and the helpers it calls, as they ship, over the real agents-api above. */
function lifecycleRig() {
  const execs = [];
  const typed = [];
  const client = agentsApiSupervisor({
    url:   `http://127.0.0.1:${ port }`,
    fetch: (...args) => fetch(...args),
    exec:  async(verb) => {
      execs.push(`state-api.sh ${ verb }`);

      return { out: `token ${ STATE_TOKEN }` };
    },
  });
  // Since multi-user P3.4 a route goes to its caller's own pod (agentsApiHere): here nobody has one, so the adopted pod's.
  const pods = serverPods({ client });
  const stubs = {
    ...pods.stubs,
    launchOfAsk:      async(cli, asked = {}) => ({
      cli, model: '', effort: '', mode: '', ...asked,
    }),
    podExec:          async(ns, pod, container, argv) => {
      execs.push(argv.join(' '));
      throw new Error('exec');
    },
    runningAgentPod:  async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    typeIntoPane:     async(id, text) => {
      typed.push(`${ id } ${ text }`);

      return 'SENT';
    },
    conversationRowFor: async() => null,
    capacity:         openCapacity,
    failure:          (status, message) => Object.assign(new Error(message), { status }),
    isDiscussion,
    pickConversation,
    locationSlug,
    PANE_SEND_FAILURE: {},
    AGENT_CONTAINER:   'agent',
    AGENT_DIR:         '/workspace',
    console:           { error: () => {}, log: () => {} },
  };
  const code = `${ helperCode('wsConversation', 'wsConversationGiven') }\n${ pods.code }`;

  return {
    ...built(stubs, code, ['wsConversation', 'firstMessageState', 'heldConversations', 'endHeldConversation', 'paneOf', 'unqueueMessage']),
    execs,
    typed,
  };
}

test('dev-api makes, names, queues and ends a conversation through agents-api, and execs for none of it', async(t) => {
  const rig = lifecycleRig();
  const say = (m) => rig.wsConversation('ten', setupRequest({ name: 'ten', message: m }).message);
  const made = await say({ title: 'Fix #10', prompt: 'Fix it.', context: 'Lines 1-2', from: 'fix' });

  assert.deepEqual(made, {
    id: 'p-ten_fix-1', title: 'Fix #10', adapter: 'stream-json', reused: false, delivery: 'queued', queued: 'Fix it.',
  });
  assert.equal(fs.readFileSync(inW('sessions/p-ten_fix-1/.title'), 'utf8'), 'Fix #10\n');
  assert.equal(fs.readFileSync(inW('sessions/p-ten_fix-1.context.md'), 'utf8'), 'Lines 1-2');

  // A second message before its pane has started: found by its title, and queued after the first.
  const again = await say({ title: 'Fix #10', prompt: 'And the tests.' });

  assert.deepEqual(again, {
    id: 'p-ten_fix-1', title: 'Fix #10', reused: true, delivery: 'queued', queued: `Fix it.${ SEPARATOR }And the tests.`,
  });
  assert.equal(fs.readFileSync(inW('.queue/p-ten_fix-1'), 'utf8'), again.queued);
  // The setup keeps all that is waiting, to type in if the pane starts without reading it.
  const record = newSetup(setupRequest({ name: 'ten' }), { name: 'ten', created: false });

  addConversation(record, made, { prompt: 'Fix it.' });
  addConversation(record, again, { prompt: 'And the tests.' });
  assert.deepEqual(record.conversations.map((c) => [c.id, c.prompt]), [['p-ten_fix-1', again.queued]]);

  assert.equal(await rig.firstMessageState('p-ten_fix-1'), 'nopane');
  fs.writeFileSync(path.join(up, 'p-ten_fix-1'), `${ agentPane(t, tmp) }\n`);
  await sleep(200);
  assert.equal(await rig.firstMessageState('p-ten_fix-1'), 'waiting');
  assert.equal((await rig.paneOf('p-ten_fix-1')).agent, true);

  // Running now: typed into, not queued.
  assert.equal((await say({ title: 'Fix #10', prompt: 'Now.', open: 'send' })).delivery, 'typed');
  assert.deepEqual(rig.typed, ['p-ten_fix-1 Now.']);
  await rig.unqueueMessage('p-ten_fix-1', again.queued);
  assert.equal(await rig.firstMessageState('p-ten_fix-1'), 'taken');

  assert.ok((await rig.heldConversations()).includes('p-ten_fix-1'));
  assert.equal(await rig.endHeldConversation('p-ten_fix-1'), true);
  assert.ok(!fs.existsSync(inW('sessions/p-ten_fix-1')));
  assert.deepEqual(rig.execs, ['state-api.sh start'], 'the one start that learned the token, and no exec for a conversation');
});

/**
 * Every place server.mjs execs into the agent pod, by the top-level function or constant it is
 * in, and what each runs there: a seed script (with its verb where that is fixed), `sh -c` for a
 * script of its own, or `argv` for the one wrapper that runs whatever it is given.
 */
function agentExecSites() {
  const sites = {};
  const lines = server.split('\n');
  let owner = '';

  lines.forEach((row, i) => {
    const head = /^(?:async )?function (\w+)\(|^const (\w+) = /.exec(row);

    if (head) {
      owner = head[1] || head[2];

      return;
    }
    if (/^\s*(\*|\/\/|\/\*)/.test(row) || !/\binAgent\(|\bpodExec\(.*\bAGENT_CONTAINER\b|\baskAgentSessions\('/.test(row)) {
      return;
    }
    // An argv opened at the end of the call's line starts on the next.
    const text = row.trimEnd().endsWith('[') ? `${ row } ${ lines[i + 1] }` : row;
    const verb = /askAgentSessions\('([\w-]+)'/.exec(text)?.[1];
    const seed = /\/seed\/([\w-]+\.(?:sh|mjs))'?(?:, '([\w-]+)')?/.exec(text);

    (sites[owner] ||= []).push(verb ? `sessions.sh ${ verb }` : seed ? [seed[1], seed[2]].filter(Boolean).join(' ') : /'-c'/.test(text) ? 'sh -c' : 'argv');
  });

  return sites;
}

test('dev-api execs none of a conversation\'s lifecycle, and since A5a neither its typing nor its pane', () => {
  for (const name of ['wsConversation', 'newConversation', 'conversationsIn', 'paneOf', 'paneAlive', 'stageContext', 'queueFirstMessage',
    'unqueueMessage', 'markOrigin', 'firstMessageState', 'heldConversations', 'endHeldConversation']) {
    assert.doesNotMatch(slice(name), /podExec|inAgent\(|agentPodExec\(|'\/seed\/sessions\.sh'|\.queue\/|su node/, name);
  }
  // Each is its agents-api route, called directly: the A4a fallback to exec is gone (A4b verified in 0.3.770).
  for (const [name, route] of LIFECYCLE) {
    assert.match(slice(name), new RegExp(`await agentsApi(Write)?\\(['\`]${ route }['?\`]`), name);
  }
  // The A steps' own transitional code; step B3 marks its own the same way (`TRANSITIONAL (step B3)`).
  assert.doesNotMatch(server, /TRANSITIONAL \(step A|agentsOrExec|agentPodExec|agentsExecSpell|ByExec\(|ExecScript\(/);
  assert.doesNotMatch(server, /function agentSessions\(|function agentFile\(/);
  assert.doesNotMatch(server, /askAgentSessions\('(ids|end|new|rename|list)'/);
  assert.deepEqual([...server.matchAll(/askAgentSessions\('([a-z-]+)'/g)].map((m) => m[1]).sort(), ['reap-clients', 'sweep-images']);
  // The automation's agent: made, named, queued, marked and its pane started by agents-api (A5a).
  const run = slice('startAutoRun');
  const agent = run.slice(run.indexOf('const prompt = fillTemplate('), run.indexOf("updateAutoRun(def.name, run.id, { state: 'running', note: '' });", run.indexOf('const prompt = fillTemplate(')));

  assert.match(agent, /newConversation\(\{ location: `auto-\$\{ def\.name \}`, title:/);
  // Each waiting a held restart out (chats P1 W5), all of it.
  assert.match(agent, /await patiently\('\/conversations\/queue', \(\) => queueFirstMessage\(id, prompt\)\);\n\s+await patiently\('\/conversations\/origin', \(\) => markOrigin\(id, 'api'\)\);\n\s+await conversationPaneStart\(id, '', \{ patient: patience \}\);/);
  assert.equal([...agent.matchAll(/podExec\(|inAgent\(|\/seed\/shell\.sh/g)].length, 0);
  // What still execs in the agent pod, and nothing else: agents-api's own start, an automation's
  // script and its person's credential, the tree removal, plan usage and housekeeping. None of it is a lifecycle verb, a pane
  // started or a message typed: those are agents-api's routes since A5a (refactor-stepA5a.test.mjs).
  assert.deepEqual(agentExecSites(), {
    agentsApiClient:         ['state-api.sh'],
    // Multi-user P3.4: agents-api's own start in each person's own pod, as the adopted pod's above.
    agentsApiOwn:            ['state-api.sh'],
    startAutoRun:            ['sh -c'],
    // Multi-user N=17: the run's person's Rancher credential, written before either kind of run (F29.2).
    autoCredential:          ['rancher-credential.sh'],
    stopAutoRun:             ['sh -c'],
    // GET /system/fs and /system/fs/file: an administrator's read-only look at the pod's files (P4.8).
    systemFsRun:             ['sh -c'],
    // removeTree's own capture-and-remove script went in step 21: housekeeping.mjs keeps the artifacts
    // and takes the tree from dev-api's own mount, as the sweep always has.
    askAgentSessions:        ['sessions.sh'],
    readPlanUsage:           ['plan-usage.mjs'],
    sweepConversationImages: ['sessions.sh sweep-images'],
    reapTerminalClients:     ['sessions.sh reap-clients'],
    restIdle:                ['sessions.sh rest-idle'],
    // The parked Claude Platform values, adopted once and then their file deleted (2026-12-15): the agent
    // pod reads the file and writes the key's Secret itself, so the key never crosses the exec.
    claudeConnAgent:         ['argv'],
    // Multi-user P3.2: the adopted pod's claude and agy copied for every person's own pod, before one starts.
    personPodTools:          ['share-tools.sh'],
  });
  assert.match(slice('typeIntoPane'), /await paneWrite\('\/conversations\/type', \{ id, text, \.\.\.\(rests \? \{ rests \} : \{\}\) \}, \{\}, patient\)/);
  assert.match(slice('wsStartPane'), /return paneWrite\('\/conversations\/start', \{ id, cli, \.\.\.\(runs \? \{ adapter: runs \} : \{\}\) \}, \{ timeoutMs: PANE_START_WAIT_MS \}, patient\)/);
  assert.match(slice('paneWrite'), /const write = \(\) => agentsApiWrite\(route, payload, opts\);/);
  // The setup's typed-in first message comes out of the queue through agents-api too.
  const steps = server.slice(server.indexOf('const WS_STEPS = {'), server.indexOf('\n};\n', server.indexOf('const WS_STEPS = {')));

  assert.match(steps, /await unqueueMessage\(c\.id, c\.prompt \|\| ''\)/);
  assert.doesNotMatch(steps, /inAgent\(|rm -f/);
});

// ── dev-api: the doorbell's one conversation, and a reused id ───────────────────────────────

/** An agents-api record, as `/conversations` answers it. */
function record(id, state, extra = {}) {
  return {
    id,
    kind:         id.startsWith('p-') ? 'workspace' : 'drawer',
    workspace:    id.startsWith('p-') ? id.slice(2).replace(/(_[a-z0-9-]+)?-\d+$/, '') : '',
    title:        id,
    cli:          '',
    born:         '2026-11-14T11:00:00.000Z',
    stamped:      true,
    state,
    rev:          NOW,
    alive:        true,
    resting:      false,
    wroteAgo:     3,
    event:        'UserPromptSubmit',
    notification: '',
    message:      '',
    reason:       '',
    at:           '2026-11-14T11:59:57.000Z',
    transcript:   '',
    ...extra,
  };
}

const listAnswer = (conversations, extra = {}) => ({
  version: AGENTS_API_VERSION, ok: true, at: new Date(NOW).toISOString(), rev: NOW, podStartedAt: new Date(NOW - 3600_000).toISOString(), conversations, orphans: [], ...extra,
});

/** listingTick and what it calls, out of server.mjs, over a fake agents-api and a fake document. */
function listingRig({ api, items = {}, gap = () => null }) {
  const calls = [];
  const gaps = [];
  let doc = {
    v: 1, epoch: 'e1', at: '', pod: '', items,
  };
  const clock = { t: NOW };
  // The adopted pod's list is read through its own client (multi-user P3.4); nobody here has a pod of their own, so the
  // per-person listing, as it ships, reads nothing beside it.
  const pods = serverPods({
    client: {
      call: async(p) => {
        calls.push(p);

        return api(p);
      },
    },
  });
  const perPerson = serverPodsListing();
  const stubs = {
    ...pods.stubs,
    ...perPerson.stubs,
    agentPod:           async() => ({ metadata: { name: 'agent-abc' } }),
    capacity:           openCapacity,
    conversationDoc:    async() => doc,
    // Since step 10 only the process holding the automations lease lists: this one does.
    auto:               { holder: true },
    writeConversations: async(next, changed) => {
      if (changed) {
        doc = next;
      }
    },
    hookGap: (...args) => {
      gaps.push(args);

      return gap(...args);
    },
    detailOf:            () => ({ said: '', question: null }),
    agentsListingEmpty,
    agentsListingRow,
    agentsListingState,
    agentsListingApply,
    agentsListingUnseen,
    agentsListingOne,
    agentsListingReborn,
    POD_SETTLE_MS,
    Date:                class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [clock.t]));
      }

      static now() {
        return clock.t;
      }
    },
    console: { log: () => {}, error: () => {} },
  };
  const code = [
    line('let agentsHeld ='), line('let listingReadAt ='), block('const listingWants ='), line('let agentPodSeen ='),
    line('let watch ='), line('let ticking ='), line('let tickingAgain ='), line('let listingDocHeld ='),
    line('const GONE_TTL_MS ='), line('const ITEM_CAP ='), line('const SETTLED ='),
    ...['listingTick', 'agentsOne', 'listingWork', 'listingFailed', 'agentPodNamed', 'agentsFrame', 'foldOne', 'absorb', 'once', 'note'].map(slice),
    pods.code, perPerson.code,
  ].join('\n');
  const rig = built(stubs, `${ code }\nconst held = () => agentsHeld;\nconst first = (v) => { watch = { ...watch, first: v }; };`, ['listingTick', 'agentsFrame', 'held', 'first']);

  return {
    ...rig, calls, gaps, clock, doc: () => doc,
  };
}

test('the doorbell folds the one conversation agents-api read after it, and leaves the list\'s rev alone', async() => {
  let list = [record('p-ws-1', 'working'), record('p-ws-2', 'idle', { event: 'Stop' })];
  const l = listingRig({
    api: async(p) => (p.startsWith('/conversations/one') ? {
      version: AGENTS_API_VERSION, ok: true, rev: NOW + 50, conversation: record('p-ws-1', 'idle', { event: 'Stop', at: '2026-11-14T12:00:01.000Z', rev: NOW + 50 }),
    } : listAnswer(list)),
  });

  await l.listingTick();
  await l.listingTick({ read: false, one: 'p-ws-1' });
  assert.deepEqual(l.calls, ['/conversations', '/conversations/one?id=p-ws-1'], 'that one, not the whole list');
  assert.equal(l.doc().items['p-ws-1'].state, 'idle');
  assert.equal(l.doc().items['p-ws-1'].stops, 1, 'a turn that ended, counted once');
  assert.equal(l.held().rev, NOW, 'the stream may still bring a frame from before it, with other conversations in it');

  // That frame: older than the doorbell's record for p-ws-1, newer for p-ws-2.
  l.agentsFrame({
    version: AGENTS_API_VERSION, ok: true, rev: NOW + 20, changed: [record('p-ws-1', 'working', { rev: NOW + 10 }), record('p-ws-2', 'working', { rev: NOW + 20 })], gone: [],
  });
  await l.listingTick({ read: false });
  assert.equal(l.doc().items['p-ws-1'].state, 'idle', 'not taken back a step');
  assert.equal(l.doc().items['p-ws-1'].stops, 1, 'so not counted twice');
  assert.equal(l.doc().items['p-ws-2'].state, 'working', 'and the rest of the frame is taken');

  // The ring route names the conversation, and only an id that is one.
  const route = server.slice(server.indexOf("['POST', /^\\/conversations\\/ring$/"), server.indexOf("['GET', /^\\/templates$/"));

  assert.match(route, /const id = url\.searchParams\.get\('id'\) \|\| '';/);
  // For the pod that rang since multi-user P3.4: a person's own pod is read on its own.
  assert.match(route, /const pod = listingPodOf\(await personOf\(req\)\.catch\(\(\) => null\)\);/);
  assert.match(route, /listingTick\(CONVERSATION_ID\.test\(id\) \? \{ read: false, one: id, pod \} : \{ fresh: true, pod \}\)/);
  list = [];
});

test('a doorbell agents-api cannot answer for one conversation reads the whole list after it, as before', async() => {
  const old = listingRig({
    api: async(p) => {
      if (p.startsWith('/conversations/one')) {
        throw Object.assign(new Error('agents-api: it does not serve that path yet (404)'), { status: 503, upstream: 404 });
      }

      return listAnswer([record('agent-1', 'idle', { event: 'Stop' })]);
    },
  });

  await old.listingTick();
  await old.listingTick({ read: false, one: 'agent-1' });
  assert.deepEqual(old.calls, ['/conversations', '/conversations/one?id=agent-1', '/conversations/now']);

  // Nothing held yet: nothing to fold one conversation into, so the whole list, read after the ring.
  const cold = listingRig({ api: async() => listAnswer([record('agent-1', 'idle')]) });

  await cold.listingTick({ read: false, one: 'agent-1' });
  assert.deepEqual(cold.calls, ['/conversations/now']);
});

test('one conversation\'s answer is taken by its own rev and moves nothing else', () => {
  const held = agentsListingApply(agentsListingEmpty(), { ...listAnswer([record('agent-1', 'working')]), full: true }).held;
  const newer = agentsListingOne(held, { ok: true, rev: NOW + 9, conversation: record('agent-1', 'idle', { rev: NOW + 5 }) });

  assert.equal(newer.moved, true);
  assert.equal(newer.held.conversations.get('agent-1').state, 'idle');
  assert.equal(newer.held.rev, NOW);
  assert.equal(agentsListingOne(newer.held, { ok: true, conversation: record('agent-1', 'working', { rev: NOW + 4 }) }).moved, false, 'older');
  assert.equal(agentsListingOne(newer.held, { ok: true, conversation: record('agent-1', 'idle', { rev: NOW + 5 }) }).moved, false, 'the same');
  assert.equal(agentsListingOne(agentsListingEmpty(), { ok: true, conversation: record('agent-1', 'idle') }).moved, false, 'no list to take it into');
  assert.equal(agentsListingOne(held, { ok: false, conversation: record('agent-1', 'idle', { rev: NOW + 99 }) }).moved, false);
  assert.equal(agentsListingOne(held, { ok: true, conversation: null }).moved, false, 'not found is for a listing to say');
  assert.equal(agentsListingOne(held, { ok: true, conversation: record('agent-1', 'idle', { id: '../x', rev: NOW + 99 }) }).moved, false);
  const added = agentsListingOne(held, { ok: true, conversation: record('agent-2', 'none', { rev: NOW + 1 }) });

  assert.deepEqual([...added.held.conversations.keys()], ['agent-1', 'agent-2'], 'one made since the list was read');
});

test('a reused id starts afresh in the document: adopted with nothing counted, its old row\'s counters gone', async() => {
  const old = {
    ...agentsListingRow(record('p-ws-1', 'idle', { born: '2026-11-10T00:00:00.000Z' })), state: 'idle', was: 'working', stops: 4, asks: 2, bornAt: '2026-11-10T00:00:05.000Z', changedAt: '2026-11-10T01:00:00.000Z', hookAt: '2026-11-10T01:00:00.000Z',
  };
  const l = listingRig({
    items: { 'p-ws-1': old },
    api:   async() => listAnswer([record('p-ws-1', 'idle', { event: 'Stop', at: '2026-11-14T11:59:00.000Z', born: '2026-11-14T11:58:00.000Z' })]),
  });

  await l.listingTick();
  const item = l.doc().items['p-ws-1'];

  assert.deepEqual([item.stops, item.asks, item.was], [0, 0, ''], 'the old conversation\'s turns are not this one\'s');
  assert.equal(item.bornAt, new Date(NOW).toISOString(), 'a new bornAt, which tells a client holding the old counters');
  assert.equal(item.born, '2026-11-14T11:58:00.000Z');
  assert.deepEqual(l.gaps, [], 'and no gap is read across the two');
});

test('a conversation without a stamp is never reset for its born, nor is a row written before rows had one', async() => {
  const counted = (born) => ({
    ...agentsListingRow(record('p-ws-1', 'idle')), born, state: 'idle', was: 'working', stops: 4, asks: 2, bornAt: '2026-11-10T00:00:05.000Z', changedAt: '2026-11-10T01:00:00.000Z', hookAt: '2026-11-14T11:59:57.000Z',
  });
  // A directory's birth, guessed differently by a restarted agents-api on a file system without birth times.
  const unstamped = listingRig({ items: { 'p-ws-1': counted('2026-11-10T00:00:00.000Z') }, api: async() => listAnswer([record('p-ws-1', 'idle', { stamped: false, born: '2026-11-10T00:00:09.000Z' })]) });

  await unstamped.listingTick();
  assert.equal(unstamped.doc().items['p-ws-1'].stops, 4);
  // A row from before A4: no born to differ from; it takes the record's and keeps counting.
  const before = counted(undefined);

  delete before.born;
  const old = listingRig({ items: { 'p-ws-1': before }, api: async() => listAnswer([record('p-ws-1', 'idle')]) });

  await old.listingTick();
  assert.equal(old.doc().items['p-ws-1'].stops, 4);
  assert.equal(old.doc().items['p-ws-1'].born, '2026-11-14T11:00:00.000Z', 'written once, so the next reuse can be told');

  assert.equal(agentsListingReborn({ state: 'gone', born: 'a' }, { stamped: true, born: 'b' }), false, 'gone is adopted anyway');
  assert.equal(agentsListingReborn(null, { stamped: true, born: 'b' }), false);
});

test('the gap a restart leaves is read from the conversation\'s generation on, not the last holder\'s', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a4a-gap-'));

  try {
    const lines = [
      { event: 'Stop', at: '2026-11-14T11:50:00.000Z' }, // the last holder of the id
      { event: 'Stop', at: '2026-11-14T11:57:00.000Z' }, // the last holder of the id
      { event: 'Stop', at: '2026-11-14T11:58:30.000Z' }, // this conversation's own
    ];

    writeFile(path.join(dir, 'sessions/p-ws-1.events.jsonl'), `${ lines.map((l) => JSON.stringify(l)).join('\n') }\n`);
    const { hookGap, hookEvents } = built({ AGENT_SESSIONS: path.join(dir, 'sessions'), fs, hookAsks }, [slice('hookGap'), slice('hookEvents')].join('\n'), ['hookGap', 'hookEvents']);

    assert.deepEqual(hookGap('p-ws-1', '2026-11-14T11:40:00.000Z', '2026-11-14T11:59:00.000Z'), { stops: 3, asks: 0 }, 'unstamped: as it was');
    assert.deepEqual(hookGap('p-ws-1', '2026-11-14T11:40:00.000Z', '2026-11-14T11:59:00.000Z', '2026-11-14T11:58:00.000Z'), { stops: 1, asks: 0 });
    assert.deepEqual(hookEvents('p-ws-1', 50, '2026-11-14T11:58:00.000Z').events.map((e) => e.at), ['2026-11-14T11:58:30.000Z']);
    assert.equal(hookEvents('p-ws-1', 50).events.length, 3);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // The route reads the generation of the conversation that holds the id now.
  // Since multi-user P3.4, in the sessions folder of the pod the conversation is in.
  assert.match(server, /hookEvents\(m\[1\], Number\(url\.searchParams\.get\('limit'\) \|\| 50\), held\?\.stamped \? held\.born : '', `\$\{ agentRootFor\(person\) \}\/sessions`\)/);
  assert.match(slice('absorb'), /hookGap\(row\.id, before\.hookAt, row\.at, record\.stamped \? row\.born : '', `\$\{ agentRootOf\(own\) \}\/sessions`\)/);
});

// ── A route agents-api does not serve: the client's 503, and no exec ───────────────────────

/**
 * The lifecycle helpers as they ship, over an agents-api answered by `route(method, path)`:
 * `{ status, body }`, or a string, the error code of a request that got no answer. An exec into
 * the agent pod is recorded and runs nothing; the supervisor's own is recorded apart.
 */
function routeRig(route) {
  const execs = [];
  const logs = [];
  const asked = [];
  const supervised = [];
  const client = agentsApiSupervisor({
    url:   'http://agents',
    fetch: async(url, init) => {
      const p = url.replace('http://agents', '');

      asked.push(`${ init.method || 'GET' } ${ p }`);
      const got = route(init.method || 'GET', p.split('?')[0]);

      if (typeof got === 'string') {
        throw Object.assign(new TypeError('fetch failed'), { cause: { code: got } });
      }

      return new Response(JSON.stringify({ version: AGENTS_API_VERSION, ...got.body }), { status: got.status, headers: { 'x-state-api': String(AGENTS_API_VERSION) } });
    },
    exec: async(verb) => {
      supervised.push(verb);

      return { out: `state-api ${ verb }\ntoken ${ 'f'.repeat(32) }\n` };
    },
  });
  // Since multi-user P3.4 a route goes to its caller's own pod (agentsApiHere): here nobody has one, so the adopted pod's.
  const pods = serverPods({ client });
  const stubs = {
    ...pods.stubs,
    podExec:         async(ns, name, container, argv) => {
      execs.push(argv.join(' '));

      return '';
    },
    runningAgentPod: async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    AGENT_CONTAINER: 'agent',
    AGENT_DIR:       '/workspace',
    console:         { log: (l) => logs.push(l), error: (l) => logs.push(l) },
  };
  const names = LIFECYCLE.map(([name]) => name);

  return {
    ...built(stubs, `${ helperCode() }\n${ pods.code }`, names), execs, logs, asked, supervised,
  };
}

/** An agents-api of this version started before the seed had the routes: every one is a 404. */
const lacking = () => ({ status: 404, body: { error: 'No such path.' } });

test('where agents-api does not serve a route, each lifecycle call is the 503 that says so, after one restart, and nothing is exec\'d', async() => {
  const rig = routeRig(lacking);
  const calls = {
    newConversation:     () => rig.newConversation({ workspace: 'ws', location: 'review', title: 'Review #9' }),
    conversationsIn:     () => rig.conversationsIn('ws'),
    paneOf:              () => rig.paneOf('p-ws-1'),
    stageContext:        () => rig.stageContext('p-ws-1', 'Lines 1-2'),
    queueFirstMessage:   () => rig.queueFirstMessage('p-ws-1', 'Review it.'),
    unqueueMessage:      () => rig.unqueueMessage('p-ws-1', 'Review it.'),
    markOrigin:          () => rig.markOrigin('p-ws-1', 'api'),
    endHeldConversation: () => rig.endHeldConversation('p-ws-1'),
  };

  for (const [name, run] of Object.entries(calls)) {
    await assert.rejects(run(), (e) => e.status === 503 && e.message === 'agents-api: it does not serve that path yet (404)', name);
  }
  // Housekeeping's list says it cannot say, which ends nothing.
  assert.equal(await rig.heldConversations(), null);
  assert.deepEqual(rig.asked.map((a) => a.split('?')[0]), [
    'POST /conversations/new', 'POST /conversations/new', 'GET /project-sessions/now', 'GET /conversations/pane', 'POST /conversations/context',
    'POST /conversations/queue', 'POST /conversations/unqueue', 'POST /conversations/origin', 'POST /conversations/end', 'GET /conversations/held',
  ], 'the first asked again after the restart; the backoff held the rest to the answer it had');
  assert.deepEqual(rig.supervised, ['restart'], 'replaced once');
  assert.deepEqual(rig.execs, [], 'and nothing done by exec instead');
  assert.deepEqual(rig.logs, [], 'nor said to be');

  // The service from before the writes, which answered every POST 405: the same, in its words.
  const old = routeRig((method) => (method === 'POST' ? { status: 405, body: { error: 'Only GET.' } } : lacking()));

  await assert.rejects(old.queueFirstMessage('p-ws-1', 'x'), (e) => e.status === 503 && e.message === 'agents-api: it serves no writes yet (405)');
  assert.deepEqual(old.supervised, ['restart']);
  assert.deepEqual(old.execs, []);
});

test('a refusal, a timeout or an outage is the error it was, and nothing is done by exec', async() => {
  const refusing = routeRig((method, p) => {
    if (p === '/conversations/queue') {
      return { status: 409, body: { ok: false, error: 'there is no conversation called p-ws-9' } };
    }
    if (p === '/conversations/context') {
      return { status: 500, body: { ok: false, error: 'sessions.sh stage exited 3' } };
    }
    if (p === '/conversations/new') {
      return 'UND_ERR_SOCKET';
    }
    if (p === '/conversations/pane') {
      return { status: 200, body: { ok: false, error: 'exit 1' } };
    }
    if (p === '/conversations/end') {
      return 'TimeoutError';
    }

    return 'ECONNREFUSED';
  });

  await assert.rejects(refusing.queueFirstMessage('p-ws-9', 'x'), (e) => e.status === 409 && /no conversation called p-ws-9/.test(e.message));
  await assert.rejects(refusing.stageContext('p-ws-9', 'x'), (e) => e.status === 500);
  await assert.rejects(refusing.newConversation({ workspace: 'ws' }), (e) => e.status === 503 && /it may have done it/.test(e.message));
  await assert.rejects(refusing.paneOf('p-ws-9'), /could not be told: exit 1/);
  assert.equal(await refusing.endHeldConversation('p-ws-9').catch((e) => e.status), 503, 'a timed-out end may have ended it');
  await assert.rejects(refusing.conversationsIn('ws'), (e) => e.status === 503, 'agents-api down is not a route it lacks');
  assert.deepEqual(refusing.execs, [], 'and none of them by exec');
  assert.equal(refusing.asked.filter((a) => a === 'POST /conversations/new').length, 1, 'nor asked twice');
  assert.equal(refusing.asked.filter((a) => a === 'POST /conversations/end').length, 1);
});

// ── What must not move ──────────────────────────────────────────────────────────────────────

test('new routes, not a new version: VERSION and both readers stay 3, and the pod template\'s hash is untouched', async() => {
  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), 3);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(read('pod-state.ts'))[1]), 3);
  assert.equal(AGENTS_API_VERSION, 3);
  for (const route of ['/conversations/new', '/conversations/rename', '/conversations/end', '/conversations/context', '/conversations/queue', '/conversations/unqueue', '/conversations/origin']) {
    assert.ok(service.includes(`['${ route }', `), `agents-api writes ${ route }`);
  }
  for (const route of ['/conversations/one', '/conversations/pane', '/conversations/held', '/project-sessions/now']) {
    assert.ok(service.includes(`['${ route }', async`), `agents-api reads ${ route }`);
  }
  // Only boot.sh and tmux.conf roll the pod; nothing this step changed is among them. terminal-tools.sh
  // is run again by shell.sh on every pane start, so a running pod takes a new one without rolling.
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]/);
  assert.match(read('seed/shell.sh'), /\/bin\/sh \/seed\/terminal-tools\.sh/, 'every pane start runs terminal-tools.sh');
  const generated = read('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  for (const [name, file] of [['state-api.mjs', 'seed/agent/state-api.mjs'], ['sessions.sh', 'seed/agent/sessions.sh'], ['claude-session.sh', 'seed/claude-session.sh'],
    ['agy-session.sh', 'seed/agy-session.sh'], ['chat-hook.mjs', 'seed/chat-hook.mjs'], ['agent-conversations.mjs', 'agent-conversations.mjs']]) {
    assert.equal(files[name], await seedCopyOf(name, read(file)), `the seed carries this ${ name }`);
  }
  assert.doesNotMatch(read('agent.ts'), /containerPort/);
});

test('the route section says why agents-api writes now', () => {
  const header = service.slice(service.indexOf('/* ── The routes ──'), service.indexOf('*/', service.indexOf('/* ── The routes ──')));

  assert.doesNotMatch(header, /all reads/);
  assert.match(header, /agents-api owns\n \* everything in the agent pod, writes included/);
  assert.match(header, /one at a time|oneWriter/);
});
