// Step A4b of the data-model refactor: the page's half of A4 (agents/docs/data-model/refactor-plan.md).
//
// Until A4b the page made, renamed, ended, forked and started conversations, queued their messages,
// staged their context, marked who started them and read what their panes showed, all by exec in
// the agent pod; and when dev-api could not answer a read, it read the same thing by exec instead.
// Now each change is one call to dev-api - POST /conversations, PATCH and DELETE
// /conversations/{id}, and its queue, context, start, fork and screen - which makes it through
// agents-api with the helpers its own workspace service uses, and a read dev-api cannot answer is
// said to be unavailable. The queue the page writes is appended, so it no longer erases a message
// dev-api queued a moment before.
//
// The real sessions.sh and the real state-api.mjs run here over a pod laid out in a temporary
// directory. server.mjs cannot be imported (it reads a service account token at load), so its
// functions and the routes that call them are taken out of the source and served over HTTP against
// that agents-api, as in refactor-stepA4a.test.mjs. The browser's functions are taken out of
// agent.ts and conversations.ts the way refactor-stepA3.test.mjs takes them.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { agentsApiSupervisor, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';
import { CONV_ID_PATTERN, convRoute } from '../dev-api/conv-route.mjs';
import { conversationRequest, conversationText, CONVERSATION_TITLE_MAX, PROMPT_MAX } from '../dev-api/workspace-setup.mjs';
import { conversationProject, locationSlug } from '../conversation-id.mjs';
import { forkTitle } from '../pane-fork.mjs';
import { execCallKey } from '../call-counter.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { agentsListingEmpty } from '../dev-api/agents-listing.mjs';
import { openCapacity } from './capacity-open.mjs';
import { serverPods } from './server-pods-rig.mjs';
// What /seed holds for a source file: an .mjs without its comments (scripts/seed-strip.mjs).
import { seedCopyOf } from '../../../scripts/seed-strip.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const service = read('seed/agent/state-api.mjs');
const sessionsSource = read('seed/agent/sessions.sh');
const SEPARATOR = '\n\n--- Another message, sent before this conversation started: ---\n\n';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

/** A function of a browser source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 3);
}

/** A function nested one level in (the chat's, inside useConversation), to its closing brace. */
function innerFn(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n  }\n', start) + 5);
}

/** A component's method, to its closing brace. */
function methodOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n    },\n', start) + 8);
}

/** One statement of a browser source that starts a line with `prefix`, to the end of that line. */
function lineOf(text, prefix) {
  const at = text.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at, text.indexOf('\n', at));
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** A TypeScript module made of `parts`, imported: node strips the types. */
async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a4b-'));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, parts.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function freePort() {
  return new Promise((resolve) => {
    const s = http.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();

      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The real sessions.sh with its fixed places moved under `w`, and its re-exec as the pane's user
 * taken out: these run as whoever runs the tests.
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
 * tmux, as far as sessions.sh asks it: a pane is up while `$PANES_UP/<id>` exists, and what it
 * shows is `$PANES_UP/<id>.screen`.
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
  '  capture-pane) [ -f "$PANES_UP/$id" ] && cat "$PANES_UP/$id.screen" 2>/dev/null ;;',
  '  kill-session) rm -f "$PANES_UP/$id" ;;',
  '  *) exit 1 ;;',
  'esac',
].join('\n');

/** What a pane shows, with what the screen read has to take out: control bytes, blank lines, trailing space. */
const SCREEN = 'one\n\x1b[1mtwo\x1b[0m   \n\n three\nfour\t\nfive\n';

// ── sessions.sh screen, for real ────────────────────────────────────────────────────────────

test('screen: the pane\'s last lines as printable text, its end said, and a pane that is not there said as that', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a4b-pod-'));
  const w = path.join(dir, 'w');
  const up = path.join(dir, 'up');
  const bin = path.join(dir, 'bin');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(w, 'sessions', 'p-ws-1'), { recursive: true });
  fs.mkdirSync(up);
  writeFile(path.join(dir, 'sessions.sh'), sessionsScript(w), 0o755);
  writeFile(path.join(bin, 'tmux'), FAKE_TMUX, 0o755);
  const run = (...args) => spawnSync('/bin/sh', [path.join(dir, 'sessions.sh'), 'screen', ...args], {
    encoding: 'utf8', env: { ...process.env, PATH: `${ bin }:${ process.env.PATH }`, PANES_UP: up },
  });

  assert.equal(run('p-ws-1').stdout, '@@NOPANE\n', 'no pane: that, and nothing else');
  fs.writeFileSync(path.join(up, 'p-ws-1'), '1\n');
  fs.writeFileSync(path.join(up, 'p-ws-1.screen'), SCREEN);
  assert.equal(run('p-ws-1').stdout, 'one\n[1mtwo[0m\n three\nfour\nfive\n@@END\n', 'escape bytes and blank lines out, trailing space trimmed');
  fs.writeFileSync(path.join(up, 'p-ws-1.screen'), Array.from({ length: 10 }, (_, i) => `line ${ i }`).join('\n'));
  assert.equal(run('p-ws-1', '2').stdout, 'line 6\nline 7\nline 8\nline 9\n@@END\n', 'never fewer than four');
  assert.equal(run('p-ws-1', '5').stdout.split('\n').length - 2, 5);
  fs.writeFileSync(path.join(up, 'p-ws-1.screen'), Array.from({ length: 450 }, (_, i) => `line ${ i }`).join('\n'));
  assert.equal(run('p-ws-1', '9999').stdout.split('\n').length - 2, 400, 'never more than four hundred');
  assert.equal(run('p-ws-1', 'many').status, 2, 'a count is a number');
  assert.equal(run('').status, 2, 'an id is needed');
  assert.equal(run('../x').status, 2, 'and checked');
});

// ── agents-api for real, over a pod in a temporary directory ────────────────────────────────

const STATE_TOKEN = 'a'.repeat(64);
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
    body:    body === undefined ? undefined : JSON.stringify(body),
  });

  return { status: resp.status, version: resp.headers.get('x-state-api'), answer: await resp.json() };
}

const post = (p, body) => call(p, { method: 'POST', body });
const inW = (...p) => path.join(w, ...p);

/** claude's transcript directory for a pane whose working directory is `workdir`, as the pod names it. */
const projectDir = (workdir) => inW('.home', '.claude', 'projects', workdir.replace(/\//g, '-'));

/**
 * A conversation with something said in it: its pane's id file names a transcript, which holds a
 * line of JSON with that uuid in it, a line that is not JSON, and a subagent's directory beside it.
 */
function withHistory(id, uuid, { agy = false } = {}) {
  const workspace = conversationProject(id);
  const dir = projectDir(workspace ? `/workspaces/${ workspace }/dashboard` : '/workspace/conversations');

  fs.writeFileSync(inW('sessions', `${ id }.id`), `${ uuid }\n`);
  if (agy) {
    writeFile(inW('.home', '.gemini', 'antigravity-cli', 'brain', uuid, 'turns.json'), '{"said":"hello"}');

    return;
  }
  writeFile(path.join(dir, `${ uuid }.jsonl`), `${ JSON.stringify({ sessionId: uuid, type: 'user', message: 'hello' }) }\nnot json\n`);
  writeFile(path.join(dir, uuid, 'agent-1.jsonl'), '{"sub":true}\n');
}

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a4b-api-'));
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
  // What the seed carries beside it (gen-seed.mjs's SHARED), pane-fork.mjs among them since A4b.
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'chat-read.mjs', 'pane-fork.mjs', 'pane-send.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  /*
   * shell.sh, which agents-api starts a pane with since step A5a: what it was asked, one run a line,
   * and a failure with a code and a word on stderr when `exit-shell` says so.
   */
  writeFile(path.join(seed, 'shell.sh'), [
    '#!/bin/sh',
    `C=${ ctl }`,
    'if [ -f "$C/exit-shell" ]; then cat "$C/say-shell" >&2 2>/dev/null; exit "$(cat "$C/exit-shell")"; fi',
    'printf \'%s\\n\' "$(printf \'%s\\t\' "$@")" >> "$C/shell.log"',
  ].join('\n'), 0o755);
  writeFile(path.join(tmp, 'real-sessions.sh'), sessionsScript(w), 0o755);
  // The real script behind a wrapper that can make a verb fail, with a code and a word on stderr.
  writeFile(path.join(seed, 'sessions.sh'), [
    '#!/bin/sh',
    `C=${ ctl }`,
    'if [ -f "$C/exit-$1" ]; then cat "$C/say-$1" >&2 2>/dev/null; exit "$(cat "$C/exit-$1")"; fi',
    `exec /bin/sh ${ path.join(tmp, 'real-sessions.sh') } "$@"`,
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

test('GET /conversations/screen: what the pane shows, and whether there is a pane', async() => {
  const { answer: { id } } = await post('/conversations/new', { workspace: 'scr' });

  const none = await call(`/conversations/screen?id=${ id }`);

  assert.equal(none.version, String(AGENTS_API_VERSION));
  assert.deepEqual(none.answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id, running: false, text: '',
  });
  fs.writeFileSync(path.join(up, id), '1\n');
  fs.writeFileSync(path.join(up, `${ id }.screen`), SCREEN);
  assert.deepEqual((await call(`/conversations/screen?id=${ id }&lines=4`)).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id, running: true, text: '[1mtwo[0m\n three\nfour\nfive',
  });
  const bad = await call('/conversations/screen?id=..%2Fetc');

  assert.equal(bad.status, 200);
  assert.deepEqual([bad.answer.ok, bad.answer.error], [false, 'That is not a conversation id.']);
  assert.match(service, /\['\/conversations\/screen', async\(url\) => \{/, 'a read, among the reads');
});

test('POST /conversations/fork copies the history under a uuid of its own, and claims it for the fork', async() => {
  const source = (await post('/conversations/new', { workspace: 'fk' })).answer.id;
  const fork = (await post('/conversations/new', { workspace: 'fk', location: 'fork' })).answer.id;
  const uuid = '11111111-2222-4333-8444-555555555555';

  withHistory(source, uuid);
  const forked = await post('/conversations/fork', { id: fork, source });

  assert.equal(forked.status, 200);
  assert.deepEqual(forked.answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id: fork, source,
  });
  const copy = fs.readFileSync(inW('sessions', `${ fork }.id`), 'utf8');

  assert.match(copy, UUID, 'claimed for the fork\'s pane, before there is one');
  assert.notEqual(copy, uuid);
  const dir = projectDir('/workspaces/fk/dashboard');
  const lines = fs.readFileSync(path.join(dir, `${ copy }.jsonl`), 'utf8').split('\n');

  assert.equal(JSON.parse(lines[0]).sessionId, copy, 'the copy says its own id');
  assert.equal(lines[1], 'not json', 'and carries what it cannot read as it stands');
  assert.ok(fs.existsSync(path.join(dir, copy, 'agent-1.jsonl')), 'with the subagents');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, `${ uuid }.jsonl`), 'utf8').split('\n')[0]).sessionId, uuid, 'the original as it was');

  // The drawer's, in the directory every drawer conversation shares.
  const drawer = (await post('/conversations/new', {})).answer.id;
  const drawerFork = (await post('/conversations/new', { location: 'fork' })).answer.id;

  withHistory(drawer, '21111111-2222-4333-8444-555555555555');
  assert.equal((await post('/conversations/fork', { id: drawerFork, source: drawer })).status, 200);
  assert.ok(fs.existsSync(path.join(projectDir('/workspace/conversations'), `${ fs.readFileSync(inW('sessions', `${ drawerFork }.id`), 'utf8') }.jsonl`)));

  // agy keeps a directory per conversation, which is copied whole.
  const agy = (await post('/conversations/new', { workspace: 'fk' })).answer.id;
  const agyFork = (await post('/conversations/new', { workspace: 'fk', location: 'fork' })).answer.id;

  withHistory(agy, '31111111-2222-4333-8444-555555555555', { agy: true });
  assert.equal((await post('/conversations/fork', { id: agyFork, source: agy, cli: 'agy' })).status, 200);
  const agyCopy = fs.readFileSync(inW('sessions', `${ agyFork }.id`), 'utf8');

  assert.equal(fs.readFileSync(inW('.home', '.gemini', 'antigravity-cli', 'brain', agyCopy, 'turns.json'), 'utf8'), '{"said":"hello"}');
});

test('a fork with nothing to copy is a 409 that says so; one elsewhere or onto itself is a 400; nothing is claimed', async() => {
  const source = (await post('/conversations/new', { workspace: 'fk2' })).answer.id;
  const fork = (await post('/conversations/new', { workspace: 'fk2', location: 'fork' })).answer.id;
  const got = async(body) => {
    const r = await post('/conversations/fork', body);

    assert.equal(r.version, String(AGENTS_API_VERSION));

    return [r.status, r.answer.error];
  };

  assert.deepEqual(await got({ id: fork, source }), [409, 'That conversation has not said anything yet, so there is no history to fork. Ask it something first.']);
  fs.writeFileSync(inW('sessions', `${ source }.id`), '41111111-2222-4333-8444-555555555555\n');
  assert.deepEqual(await got({ id: fork, source }), [409, 'Its transcript is not in the agent pod any more, so there is nothing to copy.']);
  assert.ok(!fs.existsSync(inW('sessions', `${ fork }.id`)), 'a fork that copied nothing claims nothing');
  assert.deepEqual(await got({ id: 'p-other-1', source }), [400, 'A fork is another conversation in the same place as the one it forks.']);
  assert.deepEqual(await got({ id: source, source }), [400, 'A fork is another conversation in the same place as the one it forks.']);
  assert.deepEqual(await got({ id: '../x', source }), [400, 'Bad id.']);
  assert.deepEqual(await got({ id: fork, source, cli: 'gpt' }), [400, 'Bad cli.']);
  // Its own bound, past every other write's, and the request's with it.
  assert.match(service, /run = await runScript\(\['\/bin\/sh', '-c', script\], FORK_TIMEOUT_MS\);/);
  assert.match(service, /\}, \{ timeoutMs: FORK_TIMEOUT_MS \+ 5_000 \}\],\n/);
  assert.match(service, /if \(write\[2\]\?\.timeoutMs\) \{\s+res\.setTimeout\?\.\(write\[2\]\.timeoutMs\);/);
});

// ── dev-api: the routes as they ship, served over HTTP against that agents-api ──────────────

/** What A4a's lifecycle uses, and what A4b adds. */
const HELPERS = ['agentsApi', 'agentsApiWrite', 'newConversation', 'conversationsIn', 'paneOf', 'paneAlive', 'stageContext', 'queueFirstMessage',
  'unqueueMessage', 'markOrigin', 'heldConversations', 'endHeldConversation', 'paneWrite', 'paneStartStatus', 'wsStartPane',
  'conversationsRing', 'conversationsListFresh', 'conversationCli', 'conversationPaneStart', 'conversationPrepare', 'conversationCreate', 'conversationRename', 'conversationEnd',
  'conversationQueue', 'conversationUnqueue', 'conversationContext', 'conversationStartedAdapter', 'conversationStart', 'conversationFork', 'conversationScreen',
  // Multi-user P3.4: whose pod a conversation is in, and what waits for that pod to restart.
  'agentsHeldFor', 'conversationWaits', 'conversationUnwait',
  // Chats P1 (B1): a new conversation's runtime, its owner's setting; nobody acts here, so it is the default's.
  'conversationAdapterFor', 'preferredAdapterFor',
  // Chats P1 (B2): the runtime a start asks for, only of an agents-api that says it gives it to a never-run one alone.
  'paneStartAdapter',
  // The start itself, past the guard on room.
  'conversationStartNow'];

/** The A4b block of the route table, as it ships. */
function routeTable() {
  const start = server.indexOf("  ['POST', /^\\/conversations$/");
  const end = server.indexOf("  ['GET', /^\\/templates$/");

  assert.ok(start > 0 && end > start, 'the routes are where they were put');

  return server.slice(start, end);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let text = '';

    req.on('data', (c) => {
      text += c;
    });
    req.on('end', () => {
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(Object.assign(new Error('The body is not JSON.'), { status: 400 }));
      }
    });
  });
}

/** Every pane agents-api's shell.sh was asked to start, as the argv dev-api used to exec. */
function shellRuns() {
  const log = path.join(ctl, 'shell.log');

  return fs.existsSync(log)
    ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => ['/bin/sh', '/seed/shell.sh', ...l.split('\t').slice(0, -1)])
    : [];
}

/** What the fake shell.sh says when it is told to fail. */
const START_FAILURE = 'tmux would not start the pane';

/**
 * dev-api's conversation routes over HTTP, dispatched as server.mjs dispatches (by method and
 * pattern, a body read for anything but a GET, a thrown status sent as it is), with what they call
 * out of server.mjs and the rest faked: the listing records each ring, an exec records its argv,
 * and a pane started is the shell.sh run agents-api made for it.
 */
async function devApiRig(t, { agentsUrl = `http://127.0.0.1:${ port }`, deleting = [], startFails = false, podUp = true } = {}) {
  const rings = [];
  const execs = [];
  const prepared = [];
  const woken = [];
  const held = { conversations: new Map() };
  const client = agentsApiSupervisor({
    url:   agentsUrl,
    fetch: (...args) => fetch(...args),
    exec:  async(verb) => {
      execs.push(['state-api.sh', verb]);

      return { out: `token ${ STATE_TOKEN }` };
    },
  });
  // Since multi-user P3.4 a route goes to its caller's own pod: nobody here has one, so every route is the adopted pod's.
  const pods = serverPods({ client });
  const stubs = {
    ...pods.stubs,
    podExec:         async(ns, pod, container, argv) => {
      execs.push(argv);

      return '';
    },
    runningAgentPod:  async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    listingTick:      async(asked) => {
      rings.push(asked);
    },
    wsPodReady: async(name, say, waitMs, opts = {}) => {
      woken.push({ name, waitMs, wake: opts.wake !== false });
      if (!podUp) {
        throw new Error('Its pod did not start within 0 minutes.');
      }

      return { namespace: `dev-${ name }`, pod: `${ name }-0`, restarts: 0 };
    },
    wsPrepareOnce: async(target, name, o, say, flags) => {
      prepared.push({ name, flags });

      return { skipped: false };
    },
    wsDeletingNames: () => new Set(deleting),
    // Multi-user phase 2 (P2.6): nobody's request and no Installation, so a workspace is nobody's and nothing is stamped.
    personOf:          async() => null,
    // Since phase 3's N=42 a workspace nobody owns is an administrator's to start in: these requests are one's.
    workspaceRoleOf:   async() => ({ caller: { class: 'person', admin: true }, inst: null, role: 'owner' }),
    capacity:           openCapacity,
    CAPACITY_ALONE_MS:  0,
    conversationRowFor: async() => null,
    agentsHeld:      held,
    agentsListingEmpty,
    agentPlacesAdopted,
    failure:         (status, message) => Object.assign(new Error(message), { status }),
    // Settings' defaults are none here: the CLI as asked, and what was asked for (launch-options.mjs).
    launchOfAsk:     async(cli, asked = {}) => ({
      cli, model: '', effort: '', mode: '', ...asked,
    }),
    locationSlug,
    conversationProject,
    conversationRequest,
    conversationText,
    CONVERSATION_TITLE_MAX,
    forkTitle,
    AGENT_CONTAINER: 'agent',
    AGENT_DIR:       '/workspace',
    CONV_ID_PATTERN,
    convRoute,
    console:         { error: () => {}, log: () => {} },
  };
  const code = [
    line('const CONVERSATION_ID ='), line('const CONVERSATION_FORK_MS ='), line('const PANE_START_WAIT_MS ='), line('const LABEL_CLUSTER ='),
    line('const agentsHeldPods ='), pods.code,
    ...HELPERS.map(slice),
    `const routes = [\n${ routeTable() }];`,
  ].join('\n');
  const { routes } = built(stubs, code, ['routes']);
  const front = http.createServer(async(req, res) => {
    const url = new URL(req.url, 'http://dev-api');
    const send = (status, value) => {
      const text = JSON.stringify(value);

      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(text);
    };

    try {
      for (const [method, pattern, handler] of routes) {
        const m = pattern.exec(url.pathname);

        if (m && req.method === method) {
          const body = method === 'GET' ? {} : await readJson(req);

          return send(200, await handler(m, url, body, req));
        }
      }

      return send(404, { error: 'No such path.' });
    } catch (e) {
      return send(e.status || 500, { error: e.message });
    }
  });

  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    front.closeAllConnections?.();
    front.close();
  });
  const startedBefore = shellRuns().length;

  if (startFails) {
    fs.writeFileSync(path.join(ctl, 'exit-shell'), '1');
    fs.writeFileSync(path.join(ctl, 'say-shell'), `${ START_FAILURE }\n`);
    t.after(() => fs.rmSync(path.join(ctl, 'exit-shell'), { force: true }));
  }

  const ask = async(method, p, body) => {
    const resp = await fetch(`http://127.0.0.1:${ front.address().port }${ p }`, {
      method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });

    return { status: resp.status, answer: await resp.json() };
  };

  return {
    ask, rings, execs, prepared, woken, held, panes: () => shellRuns().slice(startedBefore),
  };
}

/** The argv a pane is started with: shell.sh, detached, as agents-api runs it for dev-api since A5a. */
const paneArgv = (id, workspace, ...rest) => (workspace
  ? ['/bin/sh', '/seed/shell.sh', id, `/workspaces/${ workspace }/dashboard`, '/workspace/.home', 'start', `/workspaces/${ workspace }/bin/dev-shell`, ...rest]
  : ['/bin/sh', '/seed/shell.sh', id, '/workspace/conversations', '/workspace/.home', 'start', ...rest]);

/** agents-api's reason a structured start ran in the terminal, where nothing registered an adapter (state-api.mjs paneStart). */
const NO_ADAPTERS = 'this pod has no structured chat adapters';

test('POST /conversations: made by agents-api, named, its context staged and its message queued, and the document rung', async(t) => {
  const rig = await devApiRig(t);
  const made = await rig.ask('POST', '/conversations', {
    workspace: 'cr', title: '  A   scratch ', from: { label: 'Scratch' }, context: 'Lines 1-2', prompt: 'Hello.',
  });

  assert.equal(made.status, 200, made.answer.error);
  assert.deepEqual(made.answer, {
    id: 'p-cr_scratch-1', title: 'A scratch', workspace: 'cr', cli: '', adapter: 'stream-json', started: false, queued: 'Hello.',
  });
  assert.equal(fs.readFileSync(inW('sessions/p-cr_scratch-1/.title'), 'utf8'), 'A scratch\n');
  assert.equal(fs.readFileSync(inW('sessions/p-cr_scratch-1.context.md'), 'utf8'), 'Lines 1-2');
  assert.equal(fs.readFileSync(inW('.queue/p-cr_scratch-1'), 'utf8'), 'Hello.');
  assert.deepEqual(rig.rings, [{ read: false, one: 'p-cr_scratch-1', pod: '' }], 'the one conversation read after the write');
  assert.deepEqual(rig.panes(), [], 'not started unless asked');

  // The strip's +: started, the workspace prepared first, on the CLI asked for.
  const plus = await rig.ask('POST', '/conversations', {
    workspace: 'cr', cli: 'agy', start: true, prepare: true,
  });

  assert.equal(plus.status, 200, plus.answer.error);
  // Made acp, and started in the terminal, since this agents-api has no adapters: the answer is what runs (chats B3).
  assert.deepEqual(plus.answer, {
    id: 'p-cr-2', title: '', workspace: 'cr', cli: 'agy', adapter: 'tmux', fallback: NO_ADAPTERS, started: true, prepared: true,
  });
  assert.deepEqual(rig.panes(), [paneArgv('p-cr-2', 'cr', 'agy')]);
  assert.deepEqual(rig.woken, [{ name: 'cr', waitMs: 0, wake: true }], 'a stopped workspace started, and not waited for');
  assert.deepEqual(rig.prepared, [{ name: 'cr', flags: { strict: false } }]);

  // The drawer's, marked as the API's so the panel does not list it; started with no tunnel.
  const drawer = await rig.ask('POST', '/conversations', { by: 'api', from: 'pr-9', start: true });

  assert.match(drawer.answer.id, /^agent_pr-9-\d+$/);
  assert.equal(fs.readFileSync(inW(`sessions/${ drawer.answer.id }.by`), 'utf8'), 'api');
  assert.deepEqual(rig.panes().at(-1), paneArgv(drawer.answer.id, ''));
  // Nothing is an exec, the panes included since A5a: every write to a conversation went through agents-api.
  assert.deepEqual(rig.execs, [['state-api.sh', 'start']], 'the one start that learned the token');
});

test('POST /conversations: a workspace whose pod is not up still gets its pane; one being deleted gets nothing', async(t) => {
  const down = await devApiRig(t, { podUp: false });
  const plus = await down.ask('POST', '/conversations', { workspace: 'cr2', start: true, prepare: true });

  assert.equal(plus.status, 200, plus.answer.error);
  assert.equal(plus.answer.prepared, false);
  assert.deepEqual(down.panes(), [paneArgv(plus.answer.id, 'cr2')], 'started regardless, as the + always did');
  assert.deepEqual(down.prepared, []);

  const deleting = await devApiRig(t, { deleting: ['gone'] });
  const refused = await deleting.ask('POST', '/conversations', { workspace: 'gone', start: true });

  assert.deepEqual(refused, { status: 409, answer: { error: 'gone is being deleted, so nothing is started in it.' } });
  assert.ok(!fs.readdirSync(inW('sessions')).some((d) => d.startsWith('p-gone')), 'and nothing was made');
});

test('POST /conversations: what it refuses, and a conversation refused its context is ended rather than left', async(t) => {
  const rig = await devApiRig(t);
  const refused = async(body) => {
    const r = await rig.ask('POST', '/conversations', body);

    return [r.status, r.answer.error];
  };

  assert.deepEqual(await refused({ workspace: 'Not One' }), [400, '"Not One" is not a workspace name.']);
  assert.deepEqual(await refused({ cli: 'gpt' }), [400, '"cli" is "", "claude" or "agy".']);
  assert.deepEqual(await refused({ by: 'root' }), [400, '"by" is "panel" or "api".']);
  assert.deepEqual(await refused({ prompt: 'x'.repeat(PROMPT_MAX + 1) }), [400, `"prompt" is longer than ${ PROMPT_MAX } characters.`]);
  assert.deepEqual(await refused({ title: 'x'.repeat(CONVERSATION_TITLE_MAX + 1) }), [400, `"title" is longer than ${ CONVERSATION_TITLE_MAX } characters.`]);
  assert.deepEqual(await refused({ context: 7 }), [400, '"context" is a string.']);
  assert.deepEqual(rig.rings, [], 'nothing was made, so nothing moved');

  fs.writeFileSync(path.join(ctl, 'exit-stage'), '1');
  fs.writeFileSync(path.join(ctl, 'say-stage'), 'the context could not be written\n');
  try {
    assert.deepEqual(await refused({ workspace: 'cx', context: 'Lines 1-2', prompt: 'Go.' }), [409, 'the context could not be written']);
  } finally {
    fs.rmSync(path.join(ctl, 'exit-stage'));
  }
  assert.ok(!fs.existsSync(inW('sessions/p-cx-1')), 'made and then ended: asking again makes one, not two');
  assert.ok(!fs.existsSync(inW('.queue/p-cx-1')), 'and nothing was queued for it');
  assert.deepEqual(rig.rings, [{ fresh: true, pod: '' }]);
});

test('POST /conversations: one whose pane did not start is kept, and the answer says so', async(t) => {
  const rig = await devApiRig(t, { startFails: true });
  const made = await rig.ask('POST', '/conversations', { workspace: 'pf', start: true });

  assert.deepEqual(made, { status: 502, answer: { error: `p-pf-1 was made, but its pane did not start: ${ START_FAILURE }` } });
  assert.ok(fs.existsSync(inW('sessions/p-pf-1')), 'there, with what it was given: opening it starts it');
  assert.deepEqual(rig.rings, [{ read: false, one: 'p-pf-1', pod: '' }]);
});

test('PATCH and DELETE /conversations/{id}: renamed and ended through agents-api, the document rung after each', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 're' });

  rig.rings.length = 0;
  assert.deepEqual(await rig.ask('PATCH', `/conversations/${ id }`, { title: ' Scratch   two ' }), { status: 200, answer: { id, title: 'Scratch two' } });
  assert.equal(fs.readFileSync(inW(`sessions/${ id }/.title`), 'utf8'), 'Scratch two\n');
  assert.deepEqual(rig.rings, [{ read: false, one: id, pod: '' }], 'the adopted pod\'s list, its caller having none of their own');
  assert.deepEqual(await rig.ask('PATCH', '/conversations/p-re-99', { title: 'x' }), { status: 409, answer: { error: 'there is no conversation called p-re-99' } });
  assert.deepEqual(await rig.ask('PATCH', `/conversations/${ id }`, { title: ['x'] }), { status: 400, answer: { error: '"title" is a string.' } });

  assert.deepEqual(await rig.ask('DELETE', `/conversations/${ id }`), { status: 200, answer: { id, ended: true } });
  assert.ok(!fs.existsSync(inW('sessions', id)));
  assert.deepEqual(rig.rings.at(-1), { fresh: true, pod: '' }, 'the whole list: an ended conversation has nothing of its own to read');
  assert.deepEqual(await rig.ask('DELETE', `/conversations/${ id }`), { status: 200, answer: { id, ended: true } }, 'ending what has gone does nothing, and says so as before');
  // Not an id, so not a route: the pattern is spelled out because the id reaches a path in the pod.
  assert.equal((await rig.ask('DELETE', '/conversations/..%2Fsessions')).status, 404);
  assert.equal((await rig.ask('PATCH', '/conversations/refresh', { title: 'x' })).status, 404);
  assert.deepEqual(rig.panes(), []);
});

test('the queue is appended, never written whole: a message the page queues after dev-api\'s own leaves both', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'qu', prompt: 'From an automation.' });
  const queued = await rig.ask('POST', `/conversations/${ id }/queue`, { text: 'From the page.' });

  assert.deepEqual(queued, { status: 200, answer: { id, queued: `From an automation.${ SEPARATOR }From the page.` } });
  assert.equal(fs.readFileSync(inW('.queue', id), 'utf8'), queued.answer.queued);
  assert.deepEqual(await rig.ask('DELETE', `/conversations/${ id }/queue`, { text: 'From an automation.' }), { status: 200, answer: { id, unqueued: true } });
  assert.equal(fs.readFileSync(inW('.queue', id), 'utf8'), 'From the page.', 'only what was typed in instead goes');
  assert.deepEqual(await rig.ask('DELETE', `/conversations/${ id }/queue`), { status: 200, answer: { id, unqueued: true } });
  assert.ok(!fs.existsSync(inW('.queue', id)), 'no text: all of it');
  assert.deepEqual(await rig.ask('POST', `/conversations/${ id }/queue`, { text: '  ' }), { status: 400, answer: { error: 'There is nothing to queue: send {"text": "..."}.' } });
  assert.deepEqual(await rig.ask('POST', '/conversations/p-qu-77/queue', { text: 'x' }), { status: 409, answer: { error: 'there is no conversation called p-qu-77' } });
});

test('POST /conversations/{id}/context and /start: staged through agents-api, and the pane started by agents-api', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'st' });

  assert.deepEqual(await rig.ask('POST', `/conversations/${ id }/context`, { text: 'The comment, and its lines.' }), { status: 200, answer: { id, staged: true } });
  assert.equal(fs.readFileSync(inW(`sessions/${ id }.context.md`), 'utf8'), 'The comment, and its lines.');
  assert.equal((await rig.ask('POST', `/conversations/${ id }/context`, {})).status, 400);
  assert.equal((await rig.ask('POST', '/conversations/p-st-77/context', { text: 'x' })).status, 409);

  rig.rings.length = 0;
  // Each says what it started (chats B3). Made structured, the first fell back to the terminal, since this agents-api has
  // no adapters, and wrote the flag tmux; so the second is a terminal's start with nothing to fall back from.
  assert.deepEqual(await rig.ask('POST', `/conversations/${ id }/start`, {}), { status: 200, answer: { id, started: true, adapter: 'tmux', fallback: NO_ADAPTERS } });
  assert.deepEqual(await rig.ask('POST', `/conversations/${ id }/start`, { cli: 'agy' }), { status: 200, answer: { id, started: true, adapter: 'tmux' } });
  assert.deepEqual(rig.panes(), [paneArgv(id, 'st'), paneArgv(id, 'st', 'agy')], 'in the checkout, with the tunnel the page\'s own start left out');
  assert.deepEqual(rig.rings, [{ read: false, one: id, pod: '' }, { read: false, one: id, pod: '' }]);
  assert.deepEqual(await rig.ask('POST', `/conversations/${ id }/start`, { cli: 'gpt' }), { status: 400, answer: { error: '"cli" is "", "claude" or "agy".' } });
  assert.deepEqual(await rig.ask('POST', '/conversations/agent-41/start', { cli: 'claude' }), {
    status: 200, answer: {
      id: 'agent-41', started: true, adapter: 'tmux', fallback: NO_ADAPTERS,
    },
  });
  assert.deepEqual(rig.panes().at(-1), paneArgv('agent-41', '', '', 'claude'), 'the drawer\'s: no tunnel, then the CLI');
});

test('a pane that will not start is the start\'s error, and a fork\'s: kept, with its history, and said', async(t) => {
  const rig = await devApiRig(t, { startFails: true });
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'sf', title: 'Plan' });

  assert.deepEqual(await rig.ask('POST', `/conversations/${ id }/start`, {}), { status: 502, answer: { error: `${ id }'s pane did not start: ${ START_FAILURE }` } });
  withHistory(id, '81111111-2222-4333-8444-555555555555');
  const forked = await rig.ask('POST', `/conversations/${ id }/fork`, { title: 'Plan B' });

  assert.equal(forked.status, 502);
  assert.equal(forked.answer.error, `p-sf_fork-2 has p-sf-1's history, but its pane did not start: ${ START_FAILURE }`);
  assert.match(fs.readFileSync(inW('sessions/p-sf_fork-2.id'), 'utf8'), UUID, 'the fork is there, and opening it starts it');
});

test('a pane agents-api could not read is a 502 that says why', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'se' });

  fs.writeFileSync(path.join(ctl, 'exit-screen'), '1');
  try {
    assert.deepEqual(await rig.ask('GET', `/conversations/${ id }/screen`), { status: 502, answer: { error: `What ${ id }'s pane shows could not be read: exit 1.` } });
  } finally {
    fs.rmSync(path.join(ctl, 'exit-screen'));
  }
});

test('POST /conversations/{id}/fork through dev-api: made beside it, its history copied, then its pane started', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'fd', title: 'Review #9' });

  withHistory(id, '51111111-2222-4333-8444-555555555555');
  rig.held.conversations.set(id, { id, title: 'Review #9', cli: '' });
  rig.rings.length = 0;
  const forked = await rig.ask('POST', `/conversations/${ id }/fork`, {});

  assert.equal(forked.status, 200, forked.answer.error);
  assert.deepEqual(forked.answer, {
    id: 'p-fd_fork-2', title: 'Fork of Review #9', source: id, workspace: 'fd', cli: '',
  });
  assert.match(fs.readFileSync(inW('sessions/p-fd_fork-2.id'), 'utf8'), UUID, 'claimed before the pane started');
  assert.equal(fs.readFileSync(inW('sessions/p-fd_fork-2/.title'), 'utf8'), 'Fork of Review #9\n');
  assert.deepEqual(rig.panes(), [paneArgv('p-fd_fork-2', 'fd')]);
  assert.deepEqual(rig.rings, [{ read: false, one: 'p-fd_fork-2', pod: '' }]);

  // Held with agy, as the listing says: copied as agy's, and started on it.
  const agy = (await rig.ask('POST', '/conversations', { workspace: 'fd' })).answer.id;

  withHistory(agy, '61111111-2222-4333-8444-555555555555', { agy: true });
  rig.held.conversations.set(agy, { id: agy, title: 'Plan', cli: 'agy' });
  const agyFork = await rig.ask('POST', `/conversations/${ agy }/fork`, { title: 'Try the other way' });

  assert.deepEqual([agyFork.answer.title, agyFork.answer.cli], ['Try the other way', 'agy']);
  assert.deepEqual(rig.panes().at(-1), paneArgv(agyFork.answer.id, 'fd', 'agy'));

  // The drawer's: marked as the panel's, and started on claude outright.
  const drawer = (await rig.ask('POST', '/conversations', { by: 'panel' })).answer.id;

  withHistory(drawer, '71111111-2222-4333-8444-555555555555');
  const drawerFork = await rig.ask('POST', `/conversations/${ drawer }/fork`, { title: 'Side road' });

  assert.equal(drawerFork.status, 200, drawerFork.answer.error);
  assert.equal(fs.readFileSync(inW(`sessions/${ drawerFork.answer.id }.by`), 'utf8'), 'panel');
  assert.deepEqual(rig.panes().at(-1), paneArgv(drawerFork.answer.id, '', '', 'claude'));
});

test('a fork with no history is refused with why, and what was made for it is ended', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'fe' });

  rig.rings.length = 0;
  const forked = await rig.ask('POST', `/conversations/${ id }/fork`, { title: 'x' });

  assert.deepEqual(forked, { status: 409, answer: { error: 'That conversation has not said anything yet, so there is no history to fork. Ask it something first.' } });
  assert.deepEqual(fs.readdirSync(inW('sessions')).filter((d) => d.startsWith('p-fe_fork')), [], 'not left behind as a tab nobody asked for');
  assert.deepEqual(rig.rings, [{ fresh: true, pod: '' }]);
  assert.deepEqual(rig.panes(), []);
});

test('GET /conversations/{id}/screen: what the pane shows, through agents-api', async(t) => {
  const rig = await devApiRig(t);
  const { answer: { id } } = await rig.ask('POST', '/conversations', { workspace: 'sc' });

  assert.deepEqual(await rig.ask('GET', `/conversations/${ id }/screen`), { status: 200, answer: { id, running: false, text: '' } });
  fs.writeFileSync(path.join(up, id), '1\n');
  fs.writeFileSync(path.join(up, `${ id }.screen`), Array.from({ length: 10 }, (_, i) => `line ${ i }`).join('\n'));
  assert.deepEqual(await rig.ask('GET', `/conversations/${ id }/screen?lines=5`), { status: 200, answer: { id, running: true, text: 'line 5\nline 6\nline 7\nline 8\nline 9' } });
  assert.equal((await rig.ask('GET', `/conversations/${ id }/screen?lines=2`)).answer.text.split('\n').length, 4, 'four at the least');
  assert.deepEqual(rig.execs.filter((a) => a[0] !== 'state-api.sh'), [], 'a read, not an exec');
});

test('agents-api not answering is a 503 that says so, for a read and a write alike, and nothing is done by exec', async(t) => {
  const dead = await freePort();
  const rig = await devApiRig(t, { agentsUrl: `http://127.0.0.1:${ dead }` });

  for (const [method, p, body] of [['POST', '/conversations', { workspace: 'dn' }], ['PATCH', '/conversations/p-dn-1', { title: 'x' }],
    ['DELETE', '/conversations/p-dn-1'], ['POST', '/conversations/p-dn-1/queue', { text: 'x' }], ['DELETE', '/conversations/p-dn-1/queue', { text: 'x' }],
    ['POST', '/conversations/p-dn-1/context', { text: 'x' }], ['POST', '/conversations/p-dn-1/fork', {}], ['GET', '/conversations/p-dn-1/screen']]) {
    const r = await rig.ask(method, p, body);

    assert.equal(r.status, 503, `${ method } ${ p }`);
    assert.match(r.answer.error, /^agents-api: it did not answer \(ECONNREFUSED\)/, `${ method } ${ p }`);
  }
  assert.deepEqual(rig.execs.filter((a) => a[0] !== 'state-api.sh'), [], 'only the supervisor\'s own start, which found nothing either');
  assert.deepEqual(rig.rings, []);
});

test('the routes are dev-api\'s own: dispatched with their bodies, documented, and made with the A4a helpers', () => {
  // PATCH carries a body as a PUT does, and so may a DELETE; the preflight names PATCH.
  assert.match(server, /const body = method === 'GET' \? \{\} : await readBody\(req\);/);
  assert.match(server, /'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE'/);
  const openapi = read('dev-api/openapi.mjs');

  for (const [verb, op] of [['post', 'createConversation'], ['patch', 'renameConversation'], ['delete', 'endConversation'], ['post', 'queueConversationMessage'],
    ['delete', 'unqueueConversationMessage'], ['post', 'stageConversationContext'], ['post', 'startConversationPane'], ['post', 'forkConversation'],
    ['get', 'readConversationScreen']]) {
    assert.match(openapi, new RegExp(`${ verb }: \\{\\n\\s+operationId: '${ op }'`), op);
  }
  // Each write is a helper dev-api's own workspace service uses, and so goes where it goes.
  // Since multi-user P3.4 whether the caller's pod mounts the workspace yet is asked between the two (plan 2.1 rev 1).
  assert.match(slice('conversationCreate'), /const launch = await launchOfAsk\(ask\.cli, ask\.launch\);\n(?:\s+\/\/.*\n)*\s+const machine = onMachine \? await machines\.chatPlace\(.*\) : null;\n(?:\s+\/\/.*\n)*\s+const waits = !!ask\.workspace && await conversationWaits\(person\);\n\s+const born = await newConversation\(\{\n\s+adapter: body\?\.adapter \|\| '', workspace: ask\.workspace, location: locationSlug\(ask\.from\), title: ask\.title, launch, own, machine,\n\s+\}\);\n\s+const \{ id, title \} = born;/);
  assert.match(slice('conversationCreate'), /await stageContext\(id, ask\.context\);[\s\S]*await queueFirstMessage\(id, ask\.prompt\)/);
  assert.match(slice('conversationEnd'), /await endHeldConversation\(id\)/);
  // One that waits in line is kept under an id: the same words, sent again while it waits, are kept once.
  assert.match(slice('conversationQueue'), /await queueFirstMessage\(id, text, line \? capacity\.keptAs\(line, text\) : ''\)/);
  assert.match(slice('conversationUnqueue'), /await unqueueMessage\(id, /);
  assert.match(slice('conversationRename'), /agentsApiWrite\('\/conversations\/rename', \{ id, title \}\)/);
  assert.match(slice('conversationFork'), /agentsApiWrite\('\/conversations\/fork', \{ id: made\.id, source: id, cli: [^}]+\}, \{ timeoutMs: CONVERSATION_FORK_MS \}\)/);
  assert.match(slice('conversationScreen'), /await agentsApi\(`\/conversations\/screen\?id=\$\{ encodeURIComponent\(id\) \}&lines=\$\{ n \}`\)/);
  // No exec, here or in the A4a helpers they call: a route agents-api does not serve is its 503.
  for (const name of ['conversationCreate', 'conversationRename', 'conversationEnd', 'conversationQueue', 'conversationUnqueue', 'conversationContext',
    'conversationFork', 'conversationScreen', 'conversationsRing', 'newConversation', 'conversationsIn', 'paneOf', 'stageContext', 'queueFirstMessage',
    'unqueueMessage', 'markOrigin', 'heldConversations', 'endHeldConversation']) {
    assert.doesNotMatch(slice(name), /podExec|inAgent\(|agentPodExec\(|agentsOrExec\(|ByExec\(|'\/seed\/sessions\.sh'/, name);
  }
  // Starting a pane is agents-api's since step A5a, here as in the setup.
  // Chats P1 (B2, B4): with the runtime it asks for, and agents-api's answer returned to the caller.
  assert.match(slice('conversationPaneStart'), /return wsStartPane\(workspace, id, cli === 'agy' \? 'agy' : '', \{ patient, adapter \}\);/);
  assert.match(slice('conversationPaneStart'), /return paneWrite\('\/conversations\/start', \{ id, cli, \.\.\.\(runs \? \{ adapter: runs \} : \{\}\) \}, \{ timeoutMs: PANE_START_WAIT_MS \}, patient\);/);
  // The page's start is not patient: a person is waiting on it (refactor-stepA5a.test.mjs). Only the line's is, for a chat with messages kept.
  assert.match(slice('conversationStart'), /await conversationStartNow\(id, cli\)/);
  assert.match(slice('conversationStartNow'), /await conversationPaneStart\(id, cli, kept \? \{ patient: \{ boundMs: \w+ \} \} : \{\}\)\.catch\(/);
  assert.doesNotMatch(slice('conversationPaneStart') + slice('wsStartPane'), /podExec|inAgent\(|\/seed\/shell\.sh/);
  // The A4a block's exec fallback is gone, now that this has shipped and been verified (0.3.770).
  // The A steps' own transitional code; step B3 marks its own the same way (`TRANSITIONAL (step B3)`).
  assert.doesNotMatch(server, /TRANSITIONAL \(step A|agentsOrExec|agentPodExec|ByExec\(|ExecScript\(/);
});

test('a request\'s fields, checked: what POST /conversations takes', () => {
  assert.deepEqual(conversationRequest({}), {
    workspace: '', title: '', from: '', context: '', prompt: '', cli: '', launch: {}, by: '', start: false, prepare: false,
  });
  assert.deepEqual(conversationRequest({
    workspace: 'ws', title: ' A\n title ', from: { path: 'x.vue', line: 3 }, context: 'c\r\nd', prompt: 'p', cli: 'claude', model: 'opus', effort: 'high', by: 'panel', start: true, prepare: true,
  }), {
    workspace: 'ws', title: 'A title', from: { path: 'x.vue', line: 3 }, context: 'c\nd', prompt: 'p', cli: 'claude', launch: { model: 'opus', effort: 'high' }, by: 'panel', start: true, prepare: true,
  });
  assert.throws(() => conversationRequest({ model: 7 }), (e) => e.status === 400, 'a launch option is a string');
  assert.equal(conversationRequest({ start: 'yes' }).start, false, 'only true starts a pane');
  assert.equal(conversationRequest(null).workspace, '');
  assert.throws(() => conversationRequest({ workspace: 'x'.repeat(41) }), (e) => e.status === 400);
  assert.equal(conversationText({ text: 'x'.repeat(PROMPT_MAX) }, 'text').length, PROMPT_MAX, 'a whole message, not a cut one');
});

// ── The page: one dev-api call each, and no exec ────────────────────────────────────────────

const agentSource = read('agent.ts');
const conversationsSource = read('conversations.ts');

/** The page's lifecycle functions as they ship, over a fake dev-api that records each call. */
async function pageRig() {
  const rig = {
    calls: [],
    answers: [],
    fail:    null,
  };

  globalThis.stepA4bRig = rig;
  rig.fetch = async(url, init = {}) => {
    rig.calls.push({
      url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, timeoutMs: init.timeoutMs,
    });
    if (rig.fail) {
      throw new Error(rig.fail);
    }

    return rig.answers.shift() ?? {};
  };
  const mod = await tsModule([
    `import { isConversationId, isDrawerConversationId, isProjectConversationId, locationSlug } from '${ pathToFileURL(path.join(PKG, 'conversation-id.mjs')).href }';`,
    `import { forkTitle } from '${ pathToFileURL(path.join(PKG, 'pane-fork.mjs')).href }';`,
    // W5: a fork whose pane start was held is kept for its chat (start-holds.mjs).
    `import { holdForkStart } from '${ pathToFileURL(path.join(PKG, 'start-holds.mjs')).href }';`,
    `import { LAUNCH_CLIS, launchOptionsOf } from '${ pathToFileURL(path.join(PKG, 'launch-options.mjs')).href }';`,
    'type Json = any;',
    'type ConversationLaunch = any;',
    'const rig = (globalThis as any).stepA4bRig;',
    "const DEV_API = '/dev-api';",
    'const devFetch = async(url: string, init: any = {}) => rig.fetch(url, init);',
    'const forgetPushedLists = () => { rig.forgot = (rig.forgot || 0) + 1; };',
    'const noteChatStart = () => null;',
    // The person's agent is up here; the wait for one that isn't is agent-up.test.mjs's.
    'const agentUp = (make: any) => make();',
    'const conversationHandle = async(workspace: string, id: string, title = "", cli = "") => ({ workspace, id, title, cli });',
    lineOf(conversationsSource, 'const CONVERSATION_CALL_MS'),
    lineOf(conversationsSource, 'const launchesMade'),
    // Chats P1 (C1): what a made conversation runs on is kept beside its launch.
    lineOf(conversationsSource, 'const ADAPTERS'),
    lineOf(conversationsSource, 'const adapterOf'),
    ...['export async function conversationApi(', 'async function conversationCall(', 'export function conversationPath(', 'export async function createConversation(',
      'export async function startInLine(', 'export async function startConversationPane(', 'export async function forkConversation(', 'export async function startPaneDetached('].map((h) => fnOf(conversationsSource, h)),
    lineOf(agentSource, 'export const PROJECT_NAME_RE'),
    ...['function assertProject(', 'export function isProjectSession(', 'export async function startAgentSession(', 'export async function startProjectSession(',
      'export async function queueSessionPrompt(', 'export async function stageSessionContext(', 'export async function sessionPane(',
      'export async function forkAgentSession(', 'export async function renameAgentSession(', 'export async function endAgentSession('].map((h) => fnOf(agentSource, h)),
  ]);

  return { rig, mod };
}

const asked = (rig) => rig.calls.map((c) => [c.method, c.url, c.body]);

test('the page makes, renames and ends a conversation in one dev-api call each', async() => {
  const { rig, mod } = await pageRig();

  rig.answers.push({ id: 'agent_pr-9-3', title: '' });
  assert.equal(await mod.startAgentSession('api', { label: 'PR #9' }), 'agent_pr-9-3');
  rig.answers.push({ id: 'p-ws_review-2', title: 'Review' });
  assert.equal(await mod.startProjectSession('ws', ' Review ', 'Go.', 'review'), 'p-ws_review-2');
  await mod.renameAgentSession('p-ws_review-2', 'Scratch');
  await mod.endAgentSession('p-ws_review-2');
  assert.deepEqual(asked(rig), [
    ['POST', '/dev-api/conversations', { from: 'pr-9', by: 'api' }],
    ['POST', '/dev-api/conversations', {
      workspace: 'ws', title: 'Review', prompt: 'Go.', from: 'review',
    }],
    ['PATCH', '/dev-api/conversations/p-ws_review-2', { title: 'Scratch' }],
    ['DELETE', '/dev-api/conversations/p-ws_review-2', undefined],
  ]);
  assert.equal(rig.forgot, 4, 'each change that answered let go of the lists the feed held');

  // What dev-api answers is checked: an id that is not the drawer's is not taken as one.
  rig.answers.push({ id: 'p-ws-1' });
  await assert.rejects(mod.startAgentSession(), /not one of the drawer's conversations/);
  rig.answers.push({ id: 'p-other-1' });
  await assert.rejects(mod.startProjectSession('ws'), /not one of ws's conversations/);
  rig.answers.push({ id: 'x; rm -rf /' });
  await assert.rejects(mod.startProjectSession('ws'), { message: 'The conversation did not start. Try again.' });
  // An id goes into the URL only once it is one.
  await assert.rejects(mod.renameAgentSession('../x', 't'), /is not a conversation id/);
});

test('the page queues, stages, starts, forks and reads a pane through dev-api, and queues by appending', async() => {
  const { rig, mod } = await pageRig();

  await mod.queueSessionPrompt('agent-4', 'Then the tests.');
  await mod.stageSessionContext('agent-4', 'The lines.');
  await mod.startPaneDetached('ws', 'p-ws-2', 'agy');
  rig.answers.push({ id: 'p-ws-2', running: true, text: 'MERGE' });
  assert.deepEqual(await mod.sessionPane('p-ws-2', 900), { text: 'MERGE', running: true });
  rig.answers.push({ id: 'agent_fork-5', title: 'Fork of Plan', cli: '' });
  assert.equal(await mod.forkAgentSession({ id: 'agent-4', title: 'Plan', cli: 'agy' }), 'agent_fork-5');
  rig.answers.push({ id: 'p-ws_fork-3', title: 'Fork of Review', cli: '' });
  assert.deepEqual(await mod.forkConversation('ws', { id: 'p-ws-2', title: 'Review', cli: '' }), {
    workspace: 'ws', id: 'p-ws_fork-3', title: 'Fork of Review', cli: '',
  });
  rig.answers.push({
    id: 'p-ws-6', title: '', cli: 'agy', started: true,
  });
  await mod.createConversation({
    workspace: 'ws', cli: 'agy', start: true, prepare: true,
  });
  assert.deepEqual(asked(rig), [
    ['POST', '/dev-api/conversations/agent-4/queue', { text: 'Then the tests.' }],
    ['POST', '/dev-api/conversations/agent-4/context', { text: 'The lines.' }],
    ['POST', '/dev-api/conversations/p-ws-2/start', { cli: 'agy' }],
    ['GET', '/dev-api/conversations/p-ws-2/screen?lines=400', undefined],
    ['POST', '/dev-api/conversations/agent-4/fork', { title: 'Fork of Plan', cli: 'agy', by: 'panel' }],
    ['POST', '/dev-api/conversations/p-ws-2/fork', { title: 'Fork of Review', cli: '' }],
    ['POST', '/dev-api/conversations', {
      workspace: 'ws', cli: 'agy', start: true, prepare: true, from: '', room: 'wait',
    }],
  ]);
  // A fork waits for its copy, and a prepared start for the workspace's preparation.
  assert.equal(rig.calls[4].timeoutMs, 180_000);
  assert.equal(rig.calls.at(-1).timeoutMs, 600_000);
});

test('a dev-api from before these routes is said as one, not as the conversation missing', async() => {
  const { rig, mod } = await pageRig();

  rig.fail = 'No such path.';
  await assert.rejects(mod.endAgentSession('agent-4'), /dev-api cannot do this yet: it is still being replaced with this release's/);
  rig.fail = 'there is no conversation called agent-4';
  await assert.rejects(mod.endAgentSession('agent-4'), /^Error: there is no conversation called agent-4$/);
});

// ── The page: what still execs, and whose it is ─────────────────────────────────────────────

/** Every browser source: not dev-api's, the pods' seeds or the tests. */
function browserSources() {
  const out = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(path.join(PKG, at), { withFileTypes: true })) {
      const rel = path.join(at, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'dev-api', 'seed', 'agent-seed', 'certs'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|vue|mjs|js)$/.test(entry.name) && !/\.generated\.ts$/.test(entry.name)) {
        out.push(rel);
      }
    }
  };

  walk('.');

  return out;
}

/** What opens an exec: the four primitives, and the wrappers that are nothing but one. */
const EXEC_CALL = /\b(podExecResult|podExecOnce|podExecDetail|execUrl|inPod|inAgentPod)\(/g;
/** chat-conversation.ts's own wrapper, `run`, which execs into the pane's pod as its user. */
const CHAT_RUN = /(?<![.\w])run\(/g;
/** The function a line is in: a declaration, at any depth, or a component's method. */
const FUNCTION_HEAD = /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*[(<]|^\s{4}(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{\s*$/;

/** `file -> function -> [what it calls]`, for every exec in the browser's sources. */
function execSites() {
  const sites = {};

  for (const file of browserSources()) {
    const lines = read(file).split('\n');

    lines.forEach((text, i) => {
      const code = text.trim();

      if (/^(\/\/|\*|\/\*)/.test(code)) {
        return;
      }
      const calls = [...text.matchAll(EXEC_CALL), ...(file === 'chat-conversation.ts' ? text.matchAll(CHAT_RUN) : [])]
        .map((m) => m[1] || 'run')
        .filter((callee) => !new RegExp(`function\\s+${ callee }\\(`).test(text));

      if (!calls.length) {
        return;
      }
      let name = '?';

      for (let j = i; j >= 0; j--) {
        const m = FUNCTION_HEAD.exec(lines[j]);

        if (m && !['if', 'for', 'while', 'switch', 'catch'].includes(m[1] || m[2])) {
          name = m[1] || m[2];
          break;
        }
      }
      sites[file] ||= {};
      sites[file][name] = [...new Set([...(sites[file][name] || []), ...calls])].sort();
    });
  }

  return sites;
}

/**
 * Every exec the page still makes, by where it is, and the step that owns it. Nothing here makes,
 * renames, ends, forks, starts, queues for, stages context for or marks a conversation in the agent
 * pod, or reads one of its panes; and no read of the agent pod falls back to one. Since step A5a
 * nothing types into an agent-pod pane, presses its keys or writes its images either
 * (refactor-stepA5a.test.mjs says how each of the chat's sites below is a pane elsewhere's).
 */
const ALLOWED = {
  // The exec primitives and the wrappers that are one, which every site below goes through.
  'pod.ts':                     { podExecResult: ['execUrl'], podExecOnce: ['podExecResult'], inPod: ['podExecResult'] },
  'api.ts':                     { podExecOnce: ['podExecDetail'] },
  'api-workspaces.ts':          { inAgentPod: ['podExecOnce'] },
  // A pane outside the agent pod (a `kubectl exec` command, or a pod the host found itself), which
  // no agents-api serves: read, started, typed into, its keys pressed, its files found and an image
  // written by exec in that pod, as always, through the chat's own wrapper, which refuses the agent pod.
  // And since A5b its terminal: an agent-pod conversation's goes through dev-api to agents-api, and
  // only a pane that is not one is opened by exec (refactor-stepA5b.test.mjs).
  'components/PodTerminal.vue': { podExecUrl: ['execUrl'] },
  'chat-conversation.ts':       {
    run: ['podExecOnce'], keys: ['run'], say: ['run'], wake: ['run'], echoTerminal: ['run'], readMcp: ['run'], toggleThinking: ['run'], readAbout: ['run'],
    readFiles: ['run'], attachImage: ['run'], readChat: ['run'], runRead: ['run'], start: ['podExecOnce'], mediaTarget: ['podExecOnce'],
    // A dialog's choice is decided against the screen as it is now, and an answer's own words typed (2026-11-26).
    screenNow: ['run'], typeText: ['run'],
  },
  // Not yet given a step: the file viewer's listings and reads (also the
  // chat's thumbnails), and the tools in a workspace's own pod. And an image pasted into a terminal
  // on a pod that is not the agent pod.
  'pod.ts ':                    { writeImageToPod: ['inPod'], statPodPath: ['inPod'], listPodDir: ['inPod'], listPodDirDetailed: ['inPod'], readPodFileBase64: ['inPod'] },
  'workspace-tools.ts':         { ran: ['podExecDetail'] },
  // Step 11: the node's housekeeping a tab does when dev-api is not doing it. The artifacts kept on a
  // delete that nothing called any more (removeWorkspaceTree, captureWorkspaceArtifacts) went in step 21.
  'api-workspaces.ts ':         {
    tagWorkspaceArtifacts: ['inAgentPod'], pruneModuleTemplates: ['inAgentPod'],
  },
};

test('what still execs in the browser is a pod that is not the agent pod\'s, or not the conversations\' at all', () => {
  const expected = {};

  for (const [key, fns] of Object.entries(ALLOWED)) {
    const file = key.trim();

    expected[file] = { ...(expected[file] || {}), ...fns };
  }
  assert.deepEqual(execSites(), expected);
});

test('no lifecycle or read path of the agent pod execs, or falls back to exec', () => {
  const lifecycle = {
    'agent.ts': ['export async function agentSessions(', 'async function sessionOrigins(', 'export async function panelSessions(', 'export async function startAgentSession(',
      'export async function projectSessions(', 'export async function startProjectSession(', 'export async function queueSessionPrompt(', 'export async function stageSessionContext(',
      'export async function sessionPane(', 'export async function forkAgentSession(', 'export async function renameAgentSession(', 'export async function endAgentSession(', 'function sessionList('],
    'conversations.ts': ['export async function forkConversation(', 'export async function startPaneDetached(',
      'export async function renameConversation(', 'export async function endConversation(', 'export async function queuePrompt(', 'export async function createConversation('],
  };

  for (const [file, heads] of Object.entries(lifecycle)) {
    for (const head of heads) {
      assert.doesNotMatch(fnOf(read(file), head), /podExec|execUrl|inPod\(|PodStateUnavailable|\.catch\(async/, `${ file } ${ head }`);
    }
  }
  // Gone, and not left behind under another name.
  for (const gone of ['sessionScript', 'markSessionOrigin', 'function readAgent', 'transcriptPathOf', 'startConversation', 'lastFallback', 'httpRead', 'originsScript', 'reportScript']) {
    for (const file of ['agent.ts', 'conversations.ts', 'chat-conversation.ts']) {
      assert.doesNotMatch(read(file), new RegExp(`\\b${ gone }\\b`), `${ gone } in ${ file }`);
    }
  }
  assert.doesNotMatch(read('api.ts'), /queueConversation|asWorkspaceUser/, 'the dead queue writer into a workspace\'s pod');
  // The chat reads the agent pod through dev-api only; exec only for a pane outside it.
  const chat = read('chat-conversation.ts');

  assert.match(chat, /const inAgentPod = computed\(\(\) => !prefix\.value\.length && !from\.value\.findPod\);/);
  assert.match(innerFn(chat, '  async function readChat('), /if \(!inAgentPod\.value\) \{\s+return run\(chatReadScript\(at\)\);\s+\}/);
  assert.match(innerFn(chat, '  async function readChat('), /if \(e instanceof PodStateUnavailable\) \{\s+throw new Error\(`Not read just now/);
  assert.match(innerFn(chat, '  async function start('), /if \(inAgentPod\.value\) \{\s+await startConversationPane\(paneId\.value/);
  // A list that could not be read keeps what was there, and starts nothing.
  assert.match(read('components/AgentPanel.vue'), /\} catch \(e\) \{\s+\/\/ A list that could not be read is not a pod with no conversations/);
  // And no queue file is written from the page.
  for (const file of browserSources()) {
    assert.doesNotMatch(read(file), /\/\.queue\/\$\{|AGENT_QUEUE/, file);
  }
});

test('the browser stops asking a failing dev-api for seconds, not a minute, now that nothing goes round it', () => {
  const client = read('pod-state.ts');

  assert.match(client, /^const COOLDOWN_MS = 10_000;$/m);
  assert.match(client, /^const ROUTE_RETRY_MS = 15_000;$/m);
  assert.doesNotMatch(client, /use exec|uses exec|ask the pod the old way"\./);
});

// ── The live check's controls ───────────────────────────────────────────────────────────────

test('a workspace page\'s new, rename and close controls carry stable test ids', () => {
  const rail = read('components/WorkspaceRail.vue');
  const tab = read('components/tabbed/ConversationTab.vue');

  assert.match(rail, /<SplitButton\n\s+label="New conversation"\n\s+testid="dev-conversation-new"/);
  assert.match(rail, /testid="dev-conversation-new-phone"/);
  assert.match(rail, /data-testid="dev-conversation-new-first"/);
  assert.match(read('components/SplitButton.vue'), /:data-testid="testid \|\| null"/);
  assert.match(tab, /data-testid="dev-conversation-tab"\n\s+:data-conversation="conversation\.id \|\| null"/);
  for (const id of ['dev-conversation-tab-menu', 'dev-conversation-tab-name', 'dev-conversation-rename-input', "testid: 'dev-conversation-rename'", "testid: 'dev-conversation-close'"]) {
    assert.ok(tab.includes(id), id);
  }
  assert.match(read('components/ui/SMenu.vue'), /:data-testid="item\.testid \|\| null"/);
  // The rail's three acts: one dev-api call each.
  assert.match(methodOf(rail, '    async renameLive('), /await renameConversation\(/);
  // Close rests the conversation (W6, 2026-12-01): its agent stops, and it is kept to open again.
  assert.match(methodOf(rail, '    async closeLive('), /await restConversation\(/);
  assert.doesNotMatch(methodOf(rail, '    async closeLive('), /endConversation\(/);
  assert.match(methodOf(rail, '    async newConversation('), /await whileHeld\(\(\) => createConversation\(\{/);
});

// ── The call counter ────────────────────────────────────────────────────────────────────────

test('the call counter: a conversation\'s event log is not a .js file, and a script still is', () => {
  const send = 'export PATH=/x\necho aGk= | base64 -d > /tmp/.say-1\nevents=/workspace/sessions/p-ws-1.events.jsonl tail -c 200 "$events"';

  assert.equal(execCallKey('dev-agents', ['/bin/sh', '-c', send]), 'exec:agents export');
  assert.doesNotMatch(execCallKey('dev-agents', ['/bin/sh', '-c', 'cat /workspace/sessions/agent-3.events.jsonl']), /\.js\b/);
  assert.equal(execCallKey('dev-agents', ['/bin/sh', '-c', 'node /seed/plan-usage.mjs']), 'exec:agents plan-usage.mjs');
  assert.equal(execCallKey('dev-agents', ['/bin/sh', '-c', 'node /app/x.js run']), 'exec:agents x.js run');
  assert.equal(execCallKey('dev-agents', ['/bin/sh', '/seed/shell.sh', 'p-ws-1', '/workspaces/ws/dashboard']), 'exec:agents shell.sh <conversation>');
  assert.equal(execCallKey('dev-agents', ['/bin/sh', '-c', 'sh /seed/sessions.sh list']), 'exec:agents sessions.sh list');
});

// ── Rollout ─────────────────────────────────────────────────────────────────────────────────

test('new routes, not a new version, and nothing the agent pod\'s template hashes', async() => {
  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), 3);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(read('pod-state.ts'))[1]), 3);
  assert.equal(AGENTS_API_VERSION, 3);
  assert.ok(service.includes("['/conversations/fork', async(input) => {"), 'agents-api writes /conversations/fork');
  assert.ok(service.includes("['/conversations/screen', async(url) => {"), 'agents-api reads /conversations/screen');
  assert.match(read('../../scripts/gen-seed.mjs'), /'pane-fork\.mjs', 'pane-send\.mjs', 'ui-aggregator-api\/owner-name\.mjs', 'mcp-tools\.mjs', 'mcp-sync\.mjs', 'machine-paths\.mjs'\];/);
  const generated = read('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  for (const [name, file] of [['state-api.mjs', 'seed/agent/state-api.mjs'], ['sessions.sh', 'seed/agent/sessions.sh'], ['pane-fork.mjs', 'pane-fork.mjs']]) {
    assert.equal(files[name], await seedCopyOf(name, read(file)), `the seed carries this ${ name }`);
  }
  assert.match(service, /await Promise\.all\(\[seedImport\('pane-fork\.mjs'[^)]*\), seedImport\('conversation-id\.mjs'\)\]\)/, 'loaded when wanted, through the mount, not at the top');
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]/);
  assert.doesNotMatch(read('agent.ts'), /containerPort/);
});

test('a create, rename, end or fork freshens its workspace list before it answers, so the page re-reads the list after the write', () => {
  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');
  const body = (name) => {
    const at = server.indexOf(`async function ${ name }(`);

    return server.slice(at, server.indexOf('\n}\n', at));
  };

  assert.match(body('conversationsListFresh'), /agentsApi\(`\/project-sessions\/now\?project=\$\{ encodeURIComponent\(workspace\) \}`\)\.catch\(/);
  for (const name of ['conversationCreate', 'conversationRename', 'conversationEnd', 'conversationFork']) {
    const route = body(name);
    const fresh = route.lastIndexOf('await conversationsListFresh(');

    assert.ok(fresh > 0, `${ name } freshens the list`);
    assert.ok(fresh < route.lastIndexOf('return '), `${ name } freshens it before it answers`);
  }
});

test('a renamed tab takes its new label from the rename that answered, not from a re-read', () => {
  const rail = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'components', 'WorkspaceRail.vue'), 'utf8');
  const at = rail.indexOf('async renameLive(conversation, title) {');
  const body = rail.slice(at, rail.indexOf('\n    },', at));

  assert.match(body, /await renameConversation\([^\n]*\);\n\s+this\.conversations = this\.conversations\.map\(\(c\) => \(c\.id === conversation\.id \? \{ \.\.\.c, title \} : c\)\);/);
});
