// Step A5a of the data-model refactor: a conversation's pane is agents-api's
// (agents/docs/data-model/refactor-plan.md, step A5, split into A5a, A5b and A5c).
//
// Until A5a the page typed into an agent-pod pane, pressed its keys, wrote an image beside it and
// read its MCP servers, its files, a command's description, what it showed and whether it had come
// up, all by exec - one WebSocket and one forked process each - and dev-api typed into panes and
// started them the same way. Now agents-api does each as the pane's user (`POST
// /conversations/type|keys|start|image|thinking`, `GET /conversations/read`), dev-api calls those
// routes and serves the page's (`/conversations/{id}/type|keys|image|read|thinking`), and the page
// calls dev-api. Typing is one request at each hop: the check that the agent is in the pane is
// folded into the send script rather than asked first.
//
// The real state-api.mjs runs here over a pod laid out in a temporary directory, with a tmux that
// keeps its panes in files and a shell.sh that writes down what it was asked. server.mjs cannot be
// imported (it reads a service account token at load), so its functions are taken out of the source
// and served over HTTP against that agents-api, as in refactor-stepA4b.test.mjs; the browser's are
// taken out of conversations.ts and chat-conversation.ts and run over a fake dev-api.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { agentsApiSupervisor, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';
import { CONV_ID_PATTERN, convRoute } from '../dev-api/conv-route.mjs';
import { conversationText } from '../dev-api/workspace-setup.mjs';
import { conversationProject } from '../conversation-id.mjs';
import { paneSendScript, paneReadyScript, PANE_SEND_RESULTS } from '../pane-send.mjs';
import { expandImages } from '../draft-images.mjs';
import { openCapacity } from './capacity-open.mjs';
import { serverPods } from './server-pods-rig.mjs';
// What /seed holds for a source file: an .mjs without its comments (scripts/seed-strip.mjs).
import { seedCopyOf } from '../../../scripts/seed-strip.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const service = read('seed/agent/state-api.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ROOT = process.getuid?.() === 0;

/** One of server.mjs's functions, by name, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** One line of a source, from where `prefix` starts it. */
function lineOf(text, prefix) {
  const at = text.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at, text.indexOf('\n', at));
}

/** A top-level function or block of a browser source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}', start) + 2);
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

  return text.slice(start, text.indexOf('\n    },\n', start) + 7);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** A TypeScript module made of `parts`, imported: node strips the types. */
async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5a-'));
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

// ── pane-send.mjs: the agent asked about inside the send ────────────────────────────────────

test('the send script asks whether the agent is in the pane before it pastes anything, when it is told to', () => {
  const lines = paneSendScript({
    pane: 'mc-p-x-1', file: '/tmp/f', frag: '/tmp/f.frag', events: '/w/sessions/p-x-1.events.jsonl', agent: true,
  });
  const check = lines.findIndex((l) => l.includes('done_ NOAGENT'));

  assert.ok(lines[0].startsWith('done_()'), 'done_ is there for it to end with');
  assert.ok(check > 0 && check < lines.findIndex((l) => l.includes('load-buffer')), 'asked before the buffer is loaded, so nothing reaches bash');
  assert.match(lines[check - 1], /display-message -p -t mc-p-x-1 '#\{pane_pid\}' 2>\/dev\/null\) \|\| done_ NOPANE$/);
  assert.match(lines[check], /ps -o comm= --ppid "\$pid" 2>\/dev\/null \| grep -qE '\^\(claude\|agy\)\(\[\^A-Za-z0-9_\]\|\$\)' \|\| done_ NOAGENT/);
  assert.ok(!paneSendScript({ pane: 'p', file: 'f', frag: 'g', events: '' }).some((l) => l.includes('NOAGENT')), 'not asked unless told: a pane elsewhere has its own way');
  assert.deepEqual(PANE_SEND_RESULTS, ['SENT', 'NOAGENT', 'NOBUFFER', 'NOPANE', 'STUCK', 'NOTTYPED', 'DIALOG']);
  assert.match(paneReadyScript({ pane: 'p', tries: 4 }).join('\n'), /while \[ \$n -lt 4 \]/);
  assert.match(paneReadyScript({ pane: 'p' }).join('\n'), /while \[ \$n -lt 120 \]/, 'a minute unless told otherwise, as before');
});

// ── agents-api for real, over a pod in a temporary directory ────────────────────────────────

const STATE_TOKEN = 'b'.repeat(64);
let port;
let tmp;
let w;
let ctl;
let tmuxd;
let workspaces;
let child;
const inW = (...p) => path.join(w, ...p);

/**
 * tmux, as far as the pane routes ask it. A pane is up while `panes/<id>/pid` exists, and that file
 * holds the pid of its process. A paste lands in `composer` (and is kept in `pasted`); Enter takes
 * the composer as claude would, writing the hook's UserPromptSubmit to the conversation's event
 * log - unless the pane is `blind`, which takes nothing. `capture-pane` shows `screen` and then the
 * composer. Every call is written to `log`, and `nobuffer` makes load-buffer fail.
 */
const FAKE_TMUX = [
  '#!/bin/sh',
  'D=$TMUXD',
  'cmd=$1; shift',
  'printf \'%s\\n\' "$cmd $*" >> "$D/log"',
  "t=''; b=''",
  'while [ $# -gt 0 ]; do',
  '  case "$1" in',
  '    -t) t=$2; shift 2 ;;',
  '    -b) b=$2; shift 2 ;;',
  '    --) shift; break ;;',
  '    -*) shift ;;',
  '    *) break ;;',
  '  esac',
  'done',
  't=${t#=}; t=${t%:}; id=${t#mc-}',
  'P="$D/panes/$id"',
  'case "$cmd" in',
  '  has-session) [ -f "$P/pid" ] ;;',
  '  display-message) [ -f "$P/pid" ] && cat "$P/pid" ;;',
  '  load-buffer) [ -f "$D/nobuffer" ] && exit 1; cat "$1" > "$D/buffer-$b" ;;',
  '  paste-buffer) [ -f "$P/pid" ] || exit 1; [ -f "$P/blind" ] || { cat "$D/buffer-$b" >> "$P/composer"; cat "$D/buffer-$b" >> "$P/pasted"; }; rm -f "$D/buffer-$b" ;;',
  '  capture-pane) [ -f "$P/pid" ] || exit 1; cat "$P/screen" 2>/dev/null; cat "$P/composer" 2>/dev/null; true ;;',
  '  send-keys)',
  '    [ -f "$P/pid" ] || { echo "can\'t find session: $t" >&2; exit 1; }',
  '    for k in "$@"; do',
  '      printf \'%s\\n\' "$k" >> "$P/keys"',
  '      if [ "$k" = Enter ] && [ -s "$P/composer" ] && [ ! -f "$P/blind" ]; then : > "$P/composer"; echo \'{"event":"UserPromptSubmit"}\' >> "$EVENTS/$id.events.jsonl"; fi',
  '    done ;;',
  '  *) exit 1 ;;',
  'esac',
].join('\n');

/** A pane's process with `program` running under it, its pid what tmux says the pane's is. */
function paneProcess(t, program) {
  const proc = spawn('/bin/sh', ['-c', `"${ program }" & wait`], { detached: true, stdio: 'ignore' });

  t.after(() => {
    try {
      process.kill(-proc.pid, 'SIGKILL');
    } catch { /* gone */ }
  });

  return proc.pid;
}

/**
 * A pane that is up: the agent in it (`claude`), or the shell it drops to (`shell`, whose child is
 * something else). Its directory is the pane user's to write, as tmux's would be.
 */
async function paneUp(t, id, { runs = 'claude', screen = 'Claude Code\n\n  ⏵⏵ bypass permissions on\n', blind = false } = {}) {
  const dir = path.join(tmuxd, 'panes', id);

  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, 0o777);
  fs.writeFileSync(path.join(dir, 'screen'), screen);
  if (blind) {
    fs.writeFileSync(path.join(dir, 'blind'), '');
  }
  fs.writeFileSync(path.join(dir, 'pid'), `${ paneProcess(t, path.join(tmp, 'programs', runs)) }\n`);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Long enough for the pane's process to have forked its child, which is what is asked about.
  await sleep(150);

  return {
    pasted:   () => (fs.existsSync(path.join(dir, 'pasted')) ? fs.readFileSync(path.join(dir, 'pasted'), 'utf8') : ''),
    keys:     () => (fs.existsSync(path.join(dir, 'keys')) ? fs.readFileSync(path.join(dir, 'keys'), 'utf8').split('\n').filter(Boolean) : []),
    composer: () => (fs.existsSync(path.join(dir, 'composer')) ? fs.readFileSync(path.join(dir, 'composer'), 'utf8') : ''),
  };
}

/** A conversation the pod holds: its directory, as `sessions.sh new` makes it. */
function conversation(id) {
  fs.mkdirSync(inW('sessions', id), { recursive: true });
}

/** What tmux was asked, line by line, since `from`. */
const tmuxLog = (from = 0) => (fs.existsSync(path.join(tmuxd, 'log')) ? fs.readFileSync(path.join(tmuxd, 'log'), 'utf8').split('\n').filter(Boolean).slice(from) : []);
/** What shell.sh was asked, one run a line, its arguments tab-separated. */
const shellRuns = () => (fs.existsSync(path.join(ctl, 'shell.log')) ? fs.readFileSync(path.join(ctl, 'shell.log'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t').slice(0, -1)) : []);

/** A request to agents-api: its status, version header and body. */
async function call(p, { method = 'GET', body, bytes, token = STATE_TOKEN } = {}) {
  const resp = await fetch(`http://127.0.0.1:${ port }${ p }`, {
    method,
    headers: {
      'x-state-token': token,
      ...(bytes ? { 'content-type': 'application/octet-stream' } : body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: bytes || (body === undefined ? undefined : JSON.stringify(body)),
  });

  return { status: resp.status, version: resp.headers.get('x-state-api'), answer: await resp.json() };
}

const post = (p, body) => call(p, { method: 'POST', body });

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5a-api-'));
  // The pane routes run as the pane's user, who has to be able to reach all of this.
  fs.chmodSync(tmp, 0o755);
  const seed = path.join(tmp, 'seed');
  const bin = path.join(tmp, 'bin');
  const nowS = Math.floor(Date.now() / 1000);

  w = path.join(tmp, 'workspace');
  ctl = path.join(tmp, 'ctl');
  tmuxd = path.join(tmp, 'tmux');
  workspaces = path.join(tmp, 'workspaces');
  for (const d of [seed, bin, ctl, tmuxd, path.join(tmuxd, 'panes'), inW('sessions'), inW('.home'), inW('.images'), inW('conversations')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  // What the seed carries beside it (gen-seed.mjs's SHARED), pane-send.mjs among them since A5a.
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'chat-read.mjs', 'pane-fork.mjs', 'pane-send.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  // shell.sh, writing down what it was asked, and failing with a code and a word when `exit-shell` says so.
  writeFile(path.join(seed, 'shell.sh'), [
    '#!/bin/sh',
    `C=${ ctl }`,
    'if [ -f "$C/exit-shell" ]; then cat "$C/say-shell" >&2 2>/dev/null; exit "$(cat "$C/exit-shell")"; fi',
    'printf \'%s\\n\' "$(printf \'%s\\t\' "$@")" >> "$C/shell.log"',
  ].join('\n'), 0o755);
  writeFile(path.join(bin, 'tmux'), FAKE_TMUX, 0o755);
  // The programs a pane can be running: the agent, or something that is not it.
  writeFile(path.join(tmp, 'programs', 'claude'), '#!/bin/sh\nsleep 30\n', 0o755);
  writeFile(path.join(tmp, 'programs', 'shell'), '#!/bin/sh\nsleep 30\n', 0o755);
  // The claude a pane's PATH finds first, in the panes' home: it says who asked, from where.
  writeFile(inW('.home', '.local', 'bin', 'claude'), [
    '#!/bin/sh',
    'echo "asked: $*"',
    'echo "home: $HOME"',
    'echo "in: $(pwd)"',
    'echo "user: $(id -u)"',
    'echo "github: https://api.githubcopilot.com/mcp/ (HTTP) - ✓ Connected"',
  ].join('\n'), 0o755);
  // A checkout, and what a commands read finds in the panes' home.
  writeFile(path.join(workspaces, 'ws', 'dashboard', 'a.txt'), 'a');
  writeFile(path.join(workspaces, 'ws', 'dashboard', 'src', 'b.ts'), 'b');
  writeFile(path.join(workspaces, 'ws', 'dashboard', 'node_modules', 'x', 'c.js'), 'c');
  writeFile(inW('.home', '.claude', 'commands', 'review.md'), ['---', 'description: Review the pull request', '---', ...Array.from({ length: 60 }, (_, i) => `line ${ i }`)].join('\n'));
  writeFile(path.join(tmp, 'proc/1/stat'), `1 (boot sh) S ${ Array.from({ length: 18 }, () => '0').join(' ') } 0 0 0\n`);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ nowS - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), STATE_TOKEN, 0o600);
  execFileSync('chmod', ['-R', 'a+rX', tmp]);
  // What the pane's user writes: the hook's logs, its home, its pictures, tmux's own state.
  for (const d of [inW('sessions'), inW('.home'), inW('.home', '.claude'), inW('.images'), tmuxd, path.join(tmuxd, 'panes')]) {
    fs.chmodSync(d, 0o777);
  }
  port = await freePort();

  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      TMUXD:                tmuxd,
      EVENTS:               inW('sessions'),
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_WORKSPACES: workspaces,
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

test('POST /conversations/type: pasted, entered and seen taken, the whole text on stdin, in one run of the script', async(t) => {
  const pane = await paneUp(t, 'p-ws-1');
  const text = 'It\'s "quoted", $HOME and `ticks`\n\nand a second paragraph.';
  const from = tmuxLog().length;
  const typed = await post('/conversations/type', { id: 'p-ws-1', text });

  assert.equal(typed.status, 200, typed.answer.error);
  assert.equal(typed.version, String(AGENTS_API_VERSION));
  assert.deepEqual(typed.answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id: 'p-ws-1', said: 'SENT',
  });
  assert.equal(pane.pasted(), text, 'what was asked, byte for byte: nothing in it was read by a shell');
  assert.equal(pane.composer(), '', 'and entered');
  const asked = tmuxLog(from);

  assert.match(asked[0], /^display-message -p -t =mc-p-ws-1: #\{pane_pid\}$/, 'whether the agent is in the pane, before anything else');
  assert.ok(asked.some((l) => l.startsWith('load-buffer -b say-p-ws-1 ')), 'its own buffer, so two conversations cannot paste each other\'s');
  assert.ok(asked.includes('paste-buffer -b say-p-ws-1 -t =mc-p-ws-1: -d -p'));
  assert.ok(asked.includes('send-keys -t =mc-p-ws-1: Enter'));
  assert.deepEqual(fs.readdirSync('/tmp').filter((f) => f.startsWith('.say-') && fs.statSync(path.join('/tmp', f)).mtimeMs > Date.now() - 10_000), [], 'nothing left behind in /tmp');
});

test('POST /conversations/type: a pane at a shell, no pane, and a buffer refused are each the word that says so, and nothing is pasted', async(t) => {
  const shell = await paneUp(t, 'p-ws-2', { runs: 'shell' });

  assert.deepEqual((await post('/conversations/type', { id: 'p-ws-2', text: 'rm -rf ~' })).answer.said, 'NOAGENT');
  assert.equal(shell.pasted(), '', 'nothing reached the shell');
  assert.deepEqual((await post('/conversations/type', { id: 'p-ws-9', text: 'Hello' })).answer.said, 'NOPANE');

  await paneUp(t, 'p-ws-3');
  fs.writeFileSync(path.join(tmuxd, 'nobuffer'), '');
  try {
    assert.deepEqual((await post('/conversations/type', { id: 'p-ws-3', text: 'Hello' })).answer.said, 'NOBUFFER');
  } finally {
    fs.rmSync(path.join(tmuxd, 'nobuffer'));
  }
});

test('POST /conversations/type: a pane that took nothing is NOTTYPED, with a 200: the script ran, and that is its answer', async(t) => {
  const blind = await paneUp(t, 'p-ws-4', { blind: true });
  const typed = await post('/conversations/type', { id: 'p-ws-4', text: 'Hello' });

  assert.equal(typed.status, 200);
  assert.equal(typed.answer.said, 'NOTTYPED');
  assert.equal(blind.keys().filter((k) => k === 'Enter').length, 6, 'Enter pressed on each look, as the script does');
});

test('POST /conversations/type: what it refuses', async() => {
  const refused = async(body) => {
    const r = await post('/conversations/type', body);

    return [r.status, r.answer.error];
  };

  assert.deepEqual(await refused({ id: 'p-ws-1', text: '   ' }), [400, 'There is nothing to type.']);
  assert.deepEqual(await refused({ id: 'p-ws-1' }), [400, 'There is no text.']);
  assert.deepEqual(await refused({ id: '../x', text: 'hi' }), [400, 'Bad id.']);
  assert.deepEqual(await refused({ id: 'p-ws-1', text: ['hi'] }), [400, 'text is not a string.']);
});

test('POST /conversations/keys: pressed in the pane as argv, after a typing in flight for the same conversation', async(t) => {
  const pane = await paneUp(t, 'p-ws-5');
  const keyed = await post('/conversations/keys', { id: 'p-ws-5', keys: ['Escape', '-l', "it's"] });

  assert.equal(keyed.status, 200, keyed.answer.error);
  assert.equal(keyed.answer.sent, 3);
  assert.deepEqual(pane.keys(), ['Escape', '-l', "it's"], 'a key that looks like a flag is a key, after `--`');
  assert.ok(tmuxLog().includes("send-keys -t =mc-p-ws-5: -- Escape -l it's"));

  // One writer per conversation: an Escape sent while a message is being typed waits for it.
  const [typed, pressed] = await Promise.all([post('/conversations/type', { id: 'p-ws-5', text: 'Then the tests.' }), sleep(50).then(() => post('/conversations/keys', { id: 'p-ws-5', keys: ['Escape'] }))]);

  assert.equal(typed.answer.said, 'SENT');
  assert.equal(pressed.status, 200);
  assert.deepEqual(pane.keys().slice(-2), ['Enter', 'Escape'], 'the Escape after the message was entered, not in the middle of it');
});

test('POST /conversations/keys: no pane is a 409 in tmux\'s words; what is not a list of keys is a 400', async() => {
  assert.deepEqual(await post('/conversations/keys', { id: 'p-ws-77', keys: ['Escape'] }), {
    status: 409, version: String(AGENTS_API_VERSION), answer: { version: AGENTS_API_VERSION, ok: false, error: 'can\'t find session: mc-p-ws-77', id: 'p-ws-77' },
  });
  for (const keys of [[], 'Escape', [''], [7], Array.from({ length: 17 }, () => 'a'), ['x'.repeat(257)]]) {
    const r = await post('/conversations/keys', { id: 'p-ws-1', keys });

    assert.equal(r.status, 400, JSON.stringify(keys));
    assert.equal(r.answer.error, 'keys is a list of 1 to 16 key names or strings, each up to 256 characters.');
  }
  assert.equal((await post('/conversations/keys', { id: 'x;y', keys: ['a'] })).status, 400);
});

test('POST /conversations/start: shell.sh with the arguments dev-api exec\'d it with, tunnel and all', async() => {
  const from = shellRuns().length;

  for (const [id, cli] of [['p-ws_review-3', ''], ['p-ws-4', 'agy'], ['agent-7', ''], ['agent_pr-9-2', 'claude']]) {
    const r = await post('/conversations/start', { id, cli });

    assert.equal(r.status, 200, r.answer.error);
    assert.deepEqual(r.answer, {
      version: AGENTS_API_VERSION, ok: true, error: '', id, started: true, adapter: 'tmux', first: 'none',
    });
  }
  assert.deepEqual(shellRuns().slice(from), [
    ['p-ws_review-3', '/workspaces/ws/dashboard', '/workspace/.home', 'start', '/workspaces/ws/bin/dev-shell'],
    ['p-ws-4', '/workspaces/ws/dashboard', '/workspace/.home', 'start', '/workspaces/ws/bin/dev-shell', 'agy'],
    ['agent-7', '/workspace/conversations', '/workspace/.home', 'start'],
    ['agent_pr-9-2', '/workspace/conversations', '/workspace/.home', 'start', '', 'claude'],
  ], 'a workspace\'s in its checkout through its tunnel; the drawer\'s with no tunnel, the CLI after an empty one');
});

test('POST /conversations/start: a pane that will not start is the script\'s code and words; what it refuses is a 400', async() => {
  fs.writeFileSync(path.join(ctl, 'exit-shell'), '1');
  fs.writeFileSync(path.join(ctl, 'say-shell'), 'tmux would not start the pane\nand more\n');
  try {
    assert.deepEqual((await post('/conversations/start', { id: 'p-ws-1' })).answer, {
      version: AGENTS_API_VERSION, ok: false, error: 'tmux would not start the pane', id: 'p-ws-1',
    });
    fs.writeFileSync(path.join(ctl, 'exit-shell'), '3');
    assert.equal((await post('/conversations/start', { id: 'p-ws-1' })).status, 500);
  } finally {
    fs.rmSync(path.join(ctl, 'exit-shell'));
  }
  assert.deepEqual((await post('/conversations/start', { id: 'p-ws-1', cli: 'gpt' })).answer.error, 'Bad cli.');
  assert.equal((await post('/conversations/start', { id: '/etc' })).status, 400);
});

test('POST /conversations/image: the bytes as the body, written by the pane\'s user where ending the conversation removes them', async() => {
  conversation('p-ws-6');
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300_000, 7)]);
  const written = await call('/conversations/image?id=p-ws-6&name=2026-11-14T12-00-00-000Z.png', { method: 'POST', bytes: png });

  assert.equal(written.status, 200, written.answer.error);
  assert.deepEqual(written.answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id: 'p-ws-6', path: '/workspace/.images/p-ws-6/2026-11-14T12-00-00-000Z.png', bytes: png.length,
  });
  const file = inW('.images', 'p-ws-6', '2026-11-14T12-00-00-000Z.png');

  assert.ok(fs.readFileSync(file).equals(png), 'the bytes, unchanged');
  assert.equal(fs.statSync(file).uid, ROOT ? 1000 : process.getuid(), 'the pane\'s, as the exec wrote it');
  assert.deepEqual(fs.readdirSync(inW('.images', 'p-ws-6')), ['2026-11-14T12-00-00-000Z.png'], 'and no half-written file beside it');
});

test('POST /conversations/image: over the limit is a 413 that says it; no name, a bad one, no bytes or no conversation is refused', async() => {
  conversation('p-ws-6');
  const over = await call('/conversations/image?id=p-ws-6&name=big.png', { method: 'POST', bytes: Buffer.alloc(1_000_001, 1) });

  assert.deepEqual([over.status, over.answer.error], [413, 'The body is over 1000000 bytes.']);
  assert.equal((await call('/conversations/image?id=p-ws-6&name=fits.png', { method: 'POST', bytes: Buffer.alloc(1_000_000, 1) })).status, 200, 'the limit itself fits');
  for (const name of ['../x.png', 'x', '.hidden.png', 'a/b.png', `${ 'x'.repeat(120) }.png`]) {
    const r = await call(`/conversations/image?id=p-ws-6&name=${ encodeURIComponent(name) }`, { method: 'POST', bytes: Buffer.from('x') });

    assert.equal(r.status, 400, name);
  }
  assert.deepEqual((await call('/conversations/image?id=p-ws-6', { method: 'POST', bytes: Buffer.from('x') })).answer.error, 'There is no name.');
  assert.deepEqual((await call('/conversations/image?id=p-ws-6&name=a.png', { method: 'POST' })).answer.error, 'There is no image: send its bytes as the body.');
  assert.deepEqual((await call('/conversations/image?id=p-gone-1&name=a.png', { method: 'POST', bytes: Buffer.from('x') })).answer, {
    version: AGENTS_API_VERSION, ok: false, error: 'there is no conversation called p-gone-1', id: 'p-gone-1',
  });
  assert.ok(!fs.existsSync(inW('.images', 'p-gone-1')));
});

test('POST /conversations/thinking: the panes\' settings.json, written as their user, keeping what else is in it', async() => {
  const settings = inW('.home', '.claude', 'settings.json');

  assert.equal((await post('/conversations/thinking', { id: 'agent-3', on: false })).status, 200);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), { alwaysThinkingEnabled: false }, 'a file that was not there is made');
  fs.writeFileSync(settings, JSON.stringify({ model: 'opus', alwaysThinkingEnabled: false }));
  const reading = fs.openSync(settings, 'r');

  assert.deepEqual((await post('/conversations/thinking', { id: 'p-ws-1', on: true })).answer, {
    version: AGENTS_API_VERSION, ok: true, error: '', id: 'p-ws-1', on: true,
  });
  assert.equal(fs.readFileSync(settings, 'utf8'), '{\n  "model": "opus",\n  "alwaysThinkingEnabled": true\n}\n');
  assert.equal(fs.statSync(settings).uid, ROOT ? 1000 : process.getuid());
  assert.deepEqual(JSON.parse(fs.readFileSync(reading, 'utf8')), { model: 'opus', alwaysThinkingEnabled: false }, 'whole for a claude reading it meanwhile');
  assert.deepEqual((await post('/conversations/thinking', { id: 'p-ws-1', on: 'yes' })).answer.error, 'on is true or false.');
  fs.writeFileSync(settings, 'not json');
  const broken = await post('/conversations/thinking', { id: 'p-ws-1', on: true });

  assert.equal(broken.status, 409);
  assert.match(broken.answer.error, /settings\.json could not be read: /);
  assert.equal(fs.readFileSync(settings, 'utf8'), 'not json', 'left as it was');
  fs.rmSync(settings);
});

test('GET /conversations/read: the pane as it is, box drawing and all; the MCP servers from its directory; the checkout\'s files', async(t) => {
  await paneUp(t, 'p-ws-8', { screen: '╭──────╮\n│ Status │\n╰──────╯\n❯ \n' });
  const screen = await call('/conversations/read?id=p-ws-8&what=screen');

  assert.equal(screen.status, 200);
  assert.deepEqual(screen.answer, {
    version: AGENTS_API_VERSION, ok: true, text: '╭──────╮\n│ Status │\n╰──────╯\n❯ \n', age: 0, stale: false, error: '', id: 'p-ws-8', what: 'screen',
  });
  assert.equal((await call('/conversations/read?id=p-ws-99&what=screen')).answer.text, '', 'no pane shows nothing, as the exec\'s pipe did');

  const mcp = (await call('/conversations/read?id=p-ws_review-2&what=mcp')).answer;

  assert.ok(mcp.ok, mcp.error);
  assert.equal(mcp.text, [
    'asked: mcp list', `home: ${ inW('.home') }`, `in: ${ path.join(workspaces, 'ws', 'dashboard') }`, `user: ${ ROOT ? 1000 : process.getuid() }`,
    'github: https://api.githubcopilot.com/mcp/ (HTTP) - ✓ Connected', '',
  ].join('\n'), 'the claude on the panes\' PATH, as their user, in the conversation\'s checkout');
  assert.match((await call('/conversations/read?id=agent-4&what=mcp')).answer.text, new RegExp(`in: ${ inW('conversations') }`), 'the drawer\'s from theirs');

  const files = (await call('/conversations/read?id=p-ws-1&what=files')).answer;

  assert.ok(files.ok, files.error);
  assert.deepEqual(files.text.split('\n').filter(Boolean).sort(), ['a.txt', 'src/b.ts'], 'node_modules left out');
  assert.equal((await call('/conversations/read?id=p-nowhere-1&what=files')).answer.ok, false, 'a checkout that is not there is said, not an empty list');
});

test('GET /conversations/read: a command\'s first forty lines, and only a command\'s', async() => {
  const about = await call(`/conversations/read?id=p-ws-1&what=command&path=${ encodeURIComponent('/workspace/.home/.claude/commands/review.md') }`);

  assert.ok(about.answer.ok, about.answer.error);
  assert.equal(about.answer.text.split('\n').filter(Boolean).length, 40);
  assert.match(about.answer.text, /^---\ndescription: Review the pull request\n/);
  for (const bad of ['/etc/passwd', '/workspace/.home/.claude/commands/../../../token.md', '/workspace/.home/notes.md', '/workspace/.claude/commands/x.sh', '$(id).md', '']) {
    assert.deepEqual((await call(`/conversations/read?id=p-ws-1&what=command&path=${ encodeURIComponent(bad) }`)).answer.error, 'That is not a command or skill file.', bad);
  }
});

test('GET /conversations/read: ready once the footer is drawn, and not after the wait asked for; what it refuses', async(t) => {
  await paneUp(t, 'p-ws-10');
  await paneUp(t, 'p-ws-11', { screen: 'Resuming…\n' });
  const ready = await call('/conversations/read?id=p-ws-10&what=ready&wait=5');

  assert.equal(ready.answer.ready, true);
  assert.equal(ready.answer.text, 'READY\n');
  const began = Date.now();
  const late = await call('/conversations/read?id=p-ws-11&what=ready&wait=1');

  assert.deepEqual([late.answer.ok, late.answer.ready, late.answer.text], [true, false, 'NOTREADY\n']);
  assert.ok(Date.now() - began >= 900 && Date.now() - began < 5_000, `waited the second asked for, not a minute (${ Date.now() - began } ms)`);
  assert.equal((await call('/conversations/read?id=p-ws-1&what=everything')).answer.error, 'what is one of queued, screen, mcp, models, files, command, ready.');
  assert.equal((await call('/conversations/read?id=..&what=screen')).answer.error, 'That is not a conversation id.');
  assert.equal((await call('/conversations/read?id=p-ws-1&what=toString')).answer.ok, false, 'not a property of the object it looks in');
  // Its own bound, past the request timeout every other read has.
  assert.match(service, /\['\/conversations\/read', \(url\) => paneRead\(url\), \{ timeoutMs: 60_000 \}\]/);
  assert.match(service, /if \(route\[2\]\?\.timeoutMs\) \{\s+res\.setTimeout\?\.\(route\[2\]\.timeoutMs\);/);
});

test('every pane route is behind the token, and an unknown path is still the 404 dev-api replaces a service on', async() => {
  for (const [method, p] of [['POST', '/conversations/type'], ['POST', '/conversations/keys'], ['POST', '/conversations/start'], ['POST', '/conversations/image?id=p-ws-6&name=a.png'],
    ['POST', '/conversations/thinking'], ['GET', '/conversations/read?id=p-ws-1&what=screen']]) {
    const r = await call(p, { method, token: 'nope', body: method === 'POST' ? {} : undefined });

    assert.equal(r.status, 401, `${ method } ${ p }`);
  }
  assert.equal((await post('/conversations/paste', { id: 'p-ws-1' })).status, 404);
});

// ── dev-api: the page's routes and its own pane calls, through that agents-api ─────────────

/** What dev-api's pane calls are made of, as they ship. */
const HELPERS = ['agentsApi', 'agentsApiWrite', 'paneWrite', 'paneStartStatus', 'typeIntoPane', 'wsStartPane', 'conversationPaneStart', 'conversationType', 'conversationKeys',
  'conversationRead', 'conversationThinking', 'conversationImage', 'readBytes', 'conversationCli', 'conversationStartedAdapter', 'conversationStart', 'conversationStartNow'];

/** The A5a block of the route table, as it ships, and the page's start beside it. */
function routeTable() {
  const start = server.lastIndexOf('\n', server.indexOf('conversationType(m[1], body)')) + 1;
  const end = server.indexOf("  ['GET', /^\\/templates$/");

  assert.ok(start > 0 && end > start, 'the routes are where they were put');

  return `${ lineOf(server, "  ['POST', convRoute('/start')") }\n${ server.slice(start, end) }`;
}

/** The imperative route an image takes, as the handler spells its pattern. */
const IMAGE_ROUTE = lineOf(server, '  const conversationImageTo = ').replace(/^\s*const conversationImageTo = /, '').replace(/\.exec\(url\.pathname\);$/, '');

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

/**
 * dev-api's pane routes over HTTP, dispatched as server.mjs dispatches them, over the agents-api
 * above or `agentsFetch` in front of it. Each request dev-api made of agents-api is in `asked`, and
 * an exec into the agent pod in `execs`.
 */
async function devApiRig(t, { agentsFetch = null, clock = null } = {}) {
  const asked = [];
  const execs = [];
  const logs = [];
  const sleeps = [];
  const client = agentsApiSupervisor({
    url:   `http://127.0.0.1:${ port }`,
    fetch: (url, init = {}) => {
      asked.push(`${ init.method || 'GET' } ${ url.replace(/^http:\/\/127\.0\.0\.1:\d+/, '') }`);

      return (agentsFetch || fetch)(url, init);
    },
    exec: async(verb) => {
      execs.push(['state-api.sh', verb]);

      return { out: `token ${ STATE_TOKEN }` };
    },
    log:   (l) => logs.push(l),
    // A clock of the test's own, when it is given one: waiting out a rollout is minutes of real time.
    ...(clock ? { now: () => clock.at } : {}),
    sleep: async(ms) => {
      sleeps.push(ms);
      if (clock) {
        clock.at += ms;
      }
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
    failure:         (status, message) => Object.assign(new Error(message), { status }),
    conversationText,
    conversationProject,
    conversationsRing: () => {},
    // Which runtime a start asks for is chats P1's (B2, its own tests): here, what it was before, none.
    paneStartAdapter:  async(id, cli, adapter) => adapter || '',
    capacity:           openCapacity,
    CAPACITY_ALONE_MS:  0,
    conversationRowFor: async() => null,
    AGENT_CONTAINER: 'agent',
    CONV_ID_PATTERN,
    convRoute,
    console:         { error: () => {}, log: () => {} },
  };
  const code = [
    lineOf(server, 'const CONVERSATION_ID ='), lineOf(server, 'const PANE_START_WAIT_MS ='), lineOf(server, 'const CONVERSATION_READS ='),
    lineOf(server, 'const CONVERSATION_READ_MS ='), lineOf(server, 'const CONVERSATION_IMAGE_MAX ='), pods.code,
    ...HELPERS.map(slice),
    `const routes = [\n${ routeTable() }];`,
    `const imageRoute = ${ IMAGE_ROUTE };`,
  ].join('\n');
  const made = built(stubs, code, ['routes', 'imageRoute', 'conversationImage', 'readBytes', 'CONVERSATION_IMAGE_MAX', 'typeIntoPane', 'wsStartPane', 'conversationPaneStart']);
  const front = http.createServer(async(req, res) => {
    const url = new URL(req.url, 'http://dev-api');
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };

    try {
      const image = made.imageRoute.exec(url.pathname);

      if (image && req.method === 'POST') {
        return send(200, await made.conversationImage(image[1], url.searchParams.get('name'), await made.readBytes(req, made.CONVERSATION_IMAGE_MAX)));
      }
      for (const [method, pattern, handler] of made.routes) {
        const m = pattern.exec(url.pathname);

        if (m && req.method === method) {
          return send(200, await handler(m, url, method === 'GET' ? {} : await readJson(req), req));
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

  const ask = async(method, p, body, { bytes } = {}) => {
    const resp = await fetch(`http://127.0.0.1:${ front.address().port }${ p }`, {
      method,
      headers: bytes ? { 'content-type': 'application/octet-stream' } : body === undefined ? {} : { 'content-type': 'application/json' },
      body:    bytes || (body === undefined ? undefined : JSON.stringify(body)),
    });

    return { status: resp.status, answer: await resp.json() };
  };

  return {
    ask, asked, execs, logs, sleeps, client, ...made,
  };
}

/** What dev-api asked agents-api, without the supervisor's own learning of the token. */
const toAgents = (rig) => rig.asked.filter((a) => !/^GET \/healthz/.test(a));

test('POST /conversations/{id}/type: one request to agents-api, nothing read before it, and its word back', async(t) => {
  const rig = await devApiRig(t);
  const pane = await paneUp(t, 'p-ws-20');

  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-20/type', { text: 'Run the tests.' }), { status: 200, answer: { id: 'p-ws-20', said: 'SENT' } });
  assert.equal(pane.pasted(), 'Run the tests.');
  assert.deepEqual(toAgents(rig), ['POST /conversations/type', 'POST /conversations/type'], 'the first refused for the token, which the supervisor learned, then the one');
  assert.deepEqual(rig.execs, [['state-api.sh', 'start']], 'and no exec but that');

  rig.asked.length = 0;
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-21/type', { text: 'Hello' }), { status: 200, answer: { id: 'p-ws-21', said: 'NOPANE' } });
  assert.deepEqual(rig.asked, ['POST /conversations/type'], 'one request a message: no listing, no pane read');
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-21/type', { text: ' ' }), { status: 400, answer: { error: 'There is nothing to type: send {"text": "..."}.' } });
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-21/type', { text: 7 }), { status: 400, answer: { error: '"text" is a string.' } });
  assert.equal((await rig.ask('POST', '/conversations/..%2Fx/type', { text: 'x' })).status, 404, 'not an id, so not a route');
});

test('POST /conversations/{id}/keys, /thinking and GET /read: through agents-api, its refusals passed on with their status', async(t) => {
  const rig = await devApiRig(t);
  const pane = await paneUp(t, 'p-ws-22');

  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-22/keys', { keys: ['Escape', 'Escape'] }), { status: 200, answer: { id: 'p-ws-22', sent: 2 } });
  assert.deepEqual(pane.keys(), ['Escape', 'Escape']);
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-23/keys', { keys: ['Escape'] }), { status: 409, answer: { error: 'can\'t find session: mc-p-ws-23' } });
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-22/keys', {}), { status: 400, answer: { error: 'There are no keys: send {"keys": ["Escape"]}.' } });
  assert.equal((await rig.ask('POST', '/conversations/p-ws-22/keys', { keys: [] })).status, 400, 'agents-api\'s refusal, as it said it');

  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-22/thinking', { on: true }), { status: 200, answer: { id: 'p-ws-22', on: true } });
  assert.equal(JSON.parse(fs.readFileSync(inW('.home', '.claude', 'settings.json'), 'utf8')).alwaysThinkingEnabled, true);
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-22/thinking', { on: 1 }), { status: 400, answer: { error: '"on" is true or false.' } });

  assert.deepEqual(await rig.ask('GET', '/conversations/p-ws-22/read?what=screen'), {
    status: 200, answer: { id: 'p-ws-22', what: 'screen', text: 'Claude Code\n\n  ⏵⏵ bypass permissions on\n' },
  });
  assert.deepEqual(await rig.ask('GET', '/conversations/p-ws-22/read?what=ready&wait=3'), {
    status: 200, answer: {
      id: 'p-ws-22', what: 'ready', text: 'READY\n', ready: true,
    },
  });
  const about = await rig.ask('GET', `/conversations/p-ws-22/read?what=command&path=${ encodeURIComponent('/workspace/.home/.claude/commands/review.md') }&ignored=1`);

  assert.match(about.answer.text, /description: Review the pull request/);
  assert.deepEqual(await rig.ask('GET', '/conversations/p-ws-22/read?what=command&path=%2Fetc%2Fpasswd'), {
    status: 502, answer: { error: 'p-ws-22\'s command could not be read: That is not a command or skill file..' },
  });
  assert.deepEqual(await rig.ask('GET', '/conversations/p-ws-22/read?what=all'), { status: 400, answer: { error: '"what" is one of screen, mcp, files, command, ready, models, queued.' } });
  assert.ok(rig.asked.includes('GET /conversations/read?id=p-ws-22&what=command&path=%2Fworkspace%2F.home%2F.claude%2Fcommands%2Freview.md'), 'only what the read takes is passed on');
  assert.deepEqual(rig.execs, [['state-api.sh', 'start']]);
});

test('POST /conversations/{id}/image: bytes in, bytes on, the path back; over the limit refused by dev-api before agents-api is asked', async(t) => {
  const rig = await devApiRig(t);

  conversation('p-ws-24');
  const bytes = Buffer.alloc(200_000, 3);
  const written = await rig.ask('POST', '/conversations/p-ws-24/image?name=shot.png', undefined, { bytes });

  assert.deepEqual(written, { status: 200, answer: { id: 'p-ws-24', path: '/workspace/.images/p-ws-24/shot.png', bytes: 200_000 } });
  assert.ok(fs.readFileSync(inW('.images', 'p-ws-24', 'shot.png')).equals(bytes));

  rig.asked.length = 0;
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-24/image?name=big.png', undefined, { bytes: Buffer.alloc(1_000_001) }), {
    status: 413, answer: { error: 'The body is over 1000000 bytes, the most one image may be.' },
  });
  assert.deepEqual(rig.asked, [], 'never sent on');
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-24/image?name=..%2Fx.png', undefined, { bytes: Buffer.from('x') }), { status: 400, answer: { error: 'Bad name.' } });
  assert.deepEqual(await rig.ask('POST', '/conversations/p-ws-24/image?name=a.png', undefined, { bytes: Buffer.alloc(0) }), { status: 400, answer: { error: 'There is no image: send its bytes as the body.' } });
  // The handler reads it as bytes, in front of the JSON routes, and says so in its own words.
  assert.match(server, /return send\(res, 200, await conversationImage\(\s*conversationImageTo\[1\],\s*url\.searchParams\.get\('name'\),\s*await readBytes\(req, CONVERSATION_IMAGE_MAX\)(?:,\s*\{[\s\S]*?\},?)?\s*\)\);/);
  assert.ok(server.indexOf('const conversationImageTo = ') < server.lastIndexOf('for (const [method, pattern, handler] of routes) {'));
  assert.equal(Number(/^const IMAGE_MAX = ([\d_]+);$/m.exec(service)[1].replace(/_/g, '')), 1_000_000, 'agents-api\'s limit is dev-api\'s');
  assert.match(server, /^const CONVERSATION_IMAGE_MAX = 1_000_000;$/m);
  assert.match(read('pod.ts'), /^export const IMAGE_MAX = 1_000_000;$/m, 'and the page\'s');
});

test('dev-api starts a pane and types into one through agents-api: wsStartPane, conversationPaneStart, typeIntoPane', async(t) => {
  const rig = await devApiRig(t);
  const from = shellRuns().length;

  await rig.wsStartPane('ws', 'p-ws-30', '');
  await rig.wsStartPane('ws', 'p-ws_fix-31', 'agy');
  await rig.conversationPaneStart('p-ws-32', 'claude');
  await rig.conversationPaneStart('agent_auto-nightly-4');
  await rig.conversationPaneStart('agent-5', 'agy');
  assert.deepEqual(shellRuns().slice(from), [
    ['p-ws-30', '/workspaces/ws/dashboard', '/workspace/.home', 'start', '/workspaces/ws/bin/dev-shell'],
    ['p-ws_fix-31', '/workspaces/ws/dashboard', '/workspace/.home', 'start', '/workspaces/ws/bin/dev-shell', 'agy'],
    ['p-ws-32', '/workspaces/ws/dashboard', '/workspace/.home', 'start', '/workspaces/ws/bin/dev-shell'],
    ['agent_auto-nightly-4', '/workspace/conversations', '/workspace/.home', 'start'],
    ['agent-5', '/workspace/conversations', '/workspace/.home', 'start', '', 'agy'],
  ], 'what dev-api exec\'d before, the automation\'s drawer pane included');
  await assert.rejects(rig.wsStartPane('other', 'p-ws-30'), /is not a conversation to start/, 'the workspace is the id\'s');
  await assert.rejects(rig.wsStartPane('ws', 'p-ws-30', 'claude'), /is not a conversation to start/);
  await assert.rejects(rig.typeIntoPane('x; rm', 'hi'), /is not a conversation id/);
  await paneUp(t, 'p-ws-33', { runs: 'shell' });
  assert.equal(await rig.typeIntoPane('p-ws-33', 'hi'), 'NOAGENT', 'a shell is never typed into');
  assert.deepEqual(rig.execs.filter((a) => a[0] !== 'state-api.sh'), []);
});

/** agents-api of this version, answering each ask with what `answers` holds next, or a 404 once they run out. */
function scriptedAgents(answers = []) {
  return async() => {
    const next = answers.shift() ?? { status: 404, body: { error: 'No such path.' } };

    if (typeof next === 'string') {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(next), { code: next }) });
    }

    return new Response(JSON.stringify({ version: AGENTS_API_VERSION, ...next.body }), { status: next.status, headers: { 'x-state-api': String(AGENTS_API_VERSION) } });
  };
}

/** What `patiently` said, without the supervisor's own lines. */
const waitingSaid = (rig) => rig.logs.filter((l) => /waiting|serves|giving up|answered/.test(l));

test('the page\'s calls do not wait: an agents-api from before these routes is the 503 that says so, after one restart, and nothing is exec\'d instead', async(t) => {
  const rig = await devApiRig(t, { agentsFetch: scriptedAgents() });

  for (const [method, p, body] of [['POST', '/conversations/p-ws-1/type', { text: 'x' }], ['POST', '/conversations/p-ws-1/keys', { keys: ['Escape'] }],
    ['GET', '/conversations/p-ws-1/read?what=screen'], ['POST', '/conversations/p-ws-1/thinking', { on: true }], ['POST', '/conversations/p-ws-1/start', {}]]) {
    const r = await rig.ask(method, p, body);

    assert.equal(r.status, method === 'POST' && p.endsWith('/start') ? 502 : 503, `${ method } ${ p }`);
    assert.match(r.answer.error, /agents-api: it does not serve that path yet \(404\)$/, `${ method } ${ p }`);
  }
  await assert.rejects(rig.conversationPaneStart('agent-1'), (e) => e.status === 503);
  await assert.rejects(rig.typeIntoPane('p-ws-1', 'x'), (e) => e.status === 503);
  assert.deepEqual(rig.execs, [['state-api.sh', 'restart']], 'replaced once, and nothing done by exec instead');
  assert.deepEqual(rig.sleeps, [], 'and nobody waited: a person is on the other end of each');
  assert.deepEqual(waitingSaid(rig), []);
});

// ── A rollout's window: the background callers wait it out, the page's do not ───────────────

test('a background pane start rides out an agents-api that 404s twice, then serves the route', async(t) => {
  const clock = { at: 1_000_000 };
  const rig = await devApiRig(t, {
    clock,
    agentsFetch: scriptedAgents([{ status: 404, body: { error: 'No such path.' } }, { status: 404, body: { error: 'No such path.' } }, { status: 200, body: { ok: true, id: 'p-ws-40', started: true } }]),
  });

  await rig.wsStartPane('ws', 'p-ws-40', '', { patient: true });
  assert.deepEqual(rig.asked, ['POST /conversations/start', 'POST /conversations/start', 'POST /conversations/start']);
  assert.deepEqual(rig.execs, [['state-api.sh', 'restart']], 'replaced at once, which was too soon for the seed');
  assert.deepEqual(rig.sleeps, [31_000], 'and asked again as soon as the supervisor may replace it again');
  assert.deepEqual(waitingSaid(rig), [
    'does not serve /conversations/start yet; waiting for it (seed not synced?)',
    'serves /conversations/start now after 31s of waiting',
  ], 'said once, and again when it was over');

  // An automation's drawer pane the same way; a replacement still binding its port is asked again soon.
  const auto = await devApiRig(t, {
    clock,
    agentsFetch: scriptedAgents([{ status: 404, body: {} }, 'ECONNREFUSED', { status: 200, body: { ok: true, id: 'agent_auto-nightly-2', started: true } }]),
  });

  await auto.conversationPaneStart('agent_auto-nightly-2', '', { patient: true });
  assert.deepEqual(auto.sleeps, [5_000]);
  assert.deepEqual(auto.execs, [['state-api.sh', 'restart']]);
  assert.deepEqual(waitingSaid(auto), [
    'is not answering /conversations/start; waiting for it (being replaced?)',
    'serves /conversations/start now after 5s of waiting',
  ]);
});

test('a background pane start gives up after two minutes with the 503 a page would have had at once', async(t) => {
  const clock = { at: 5_000_000 };
  const rig = await devApiRig(t, { clock, agentsFetch: scriptedAgents() });
  const began = clock.at;

  await assert.rejects(rig.conversationPaneStart('p-ws-41', '', { patient: true }), (e) => e.status === 503 && e.message === 'agents-api: it does not serve that path yet (404)');
  assert.equal(clock.at - began, 120_000, 'two minutes, and no more');
  assert.deepEqual(rig.sleeps, [31_000, 31_000, 31_000, 27_000]);
  // A replacement every time it may: the supervisor holds a service that lacks a route to the base
  // backoff rather than doubling it, so the seed is picked up whenever in the window it lands.
  assert.deepEqual(rig.execs, Array.from({ length: 4 }, () => ['state-api.sh', 'restart']), 'replaced at 0, 31, 62 and 93 seconds');
  assert.equal(rig.client.held.backoffMs, 30_000);
  assert.deepEqual(waitingSaid(rig), [
    'does not serve /conversations/start yet; waiting for it (seed not synced?)',
    'still does not serve /conversations/start; giving up after 120s of waiting',
  ]);
  // The setup's pane starts and its typing wait; the automation's start waits; the page's do not.
  const steps = server.slice(server.indexOf('const WS_STEPS = {'), server.indexOf('\n};\n', server.indexOf('const WS_STEPS = {')));

  // `onHold || true`: chats P1's B3 hands the hold through, and the start still waits.
  assert.equal([...steps.matchAll(/await wsSetupPane\(record, c, onHold\)/g)].length, 2);
  assert.match(slice('wsSetupPane'), /wsStartPane\(record\.name, c\.id, c\.cli, \{ patient: onHold \|\| true \}\)/);
  assert.match(steps, /await typeIntoPane\(c\.id, c\.prompt \|\| '', \{ patient: (onHold \|\| )?true \}\)/);
  // An automation's run waits a held restart out, all of it (chats P1 W5): tests/chat-p1-held-create.test.mjs.
  assert.match(slice('startAutoRun'), /await conversationPaneStart\(id, '', \{ patient: patience \}\);/);
  assert.match(slice('startAutoRun'), /const patience = \{\n\s+boundMs: AGENTS_API_HOLD_PATIENCE_MS,/);
  for (const name of ['conversationCreate', 'conversationStart', 'conversationFork', 'conversationType']) {
    assert.doesNotMatch(slice(name), /patient/, `${ name } is a page's: it does not wait`);
  }
});

test('a refusal or a timeout is never asked again: the write may have run, or the route answered', async(t) => {
  const clock = { at: 9_000_000 };

  for (const [answer, check] of [
    [{ status: 409, body: { ok: false, error: 'tmux would not start the pane' } }, (e) => e.status === 409 && e.message === 'tmux would not start the pane'],
    [{ status: 500, body: { ok: false, error: 'shell.sh start exited 3' } }, (e) => e.status === 500],
    [{ status: 400, body: { ok: false, error: 'Bad cli.' } }, (e) => e.status === 400],
    ['TimeoutError', (e) => e.status === 503 && /it may have done it$/.test(e.message)],
    ['ECONNRESET', (e) => e.status === 503 && /it may have done it$/.test(e.message)],
  ]) {
    const rig = await devApiRig(t, { clock, agentsFetch: scriptedAgents([answer]) });

    await assert.rejects(rig.wsStartPane('ws', 'p-ws-42', '', { patient: true }), check, JSON.stringify(answer));
    assert.equal(rig.asked.length, 1, `asked once: ${ JSON.stringify(answer) }`);
    assert.deepEqual(rig.sleeps, [], JSON.stringify(answer));
    assert.deepEqual(rig.execs, [], JSON.stringify(answer));
  }
});

test('a message for an open conversation that cannot be typed into yet is queued, and the setup types it in', async() => {
  const done = [];
  const notYet = (kind) => Object.assign(new Error('agents-api: it does not serve that path yet (404)'), { status: 503, notYet: kind });
  let typing = () => Promise.reject(notYet('lacking'));
  const wsConversation = built({
    conversationsIn:   async() => [{ id: 'p-ws-1', title: 'Review #9' }],
    paneAlive:         async() => true,
    conversationRowFor: async() => ({ state: 'idle' }),
    capacity:          openCapacity,
    partsPerson:       () => null,
    stageContext:      async(id) => done.push(`context ${ id }`),
    queueFirstMessage: async(id, text) => {
      done.push(`queue ${ id } ${ text }`);

      return text;
    },
    typeIntoPane: (id, text) => {
      done.push(`type ${ id } ${ text }`);

      return typing();
    },
    newConversation:   async() => assert.fail('nothing new is made'),
    failure:           (status, message) => Object.assign(new Error(message), { status }),
    isDiscussion:      () => false,
    pickConversation:  (own) => own[0],
    locationSlug:      (s) => s,
    CONV_ID_PATTERN,
    PANE_SEND_FAILURE: {},
  }, [lineOf(server, 'const CONVERSATION_ID ='), slice('wsConversation')].join('\n'), ['wsConversation']).wsConversation;
  const message = {
    find: 'any', open: 'send', prompt: 'New commits.', title: 'Review #9',
  };

  assert.deepEqual(await wsConversation('ws', message), {
    id: 'p-ws-1', title: 'Review #9', reused: true, delivery: 'queued', queued: 'New commits.', runs: true,
  }, 'queued, which the setup types in once agents-api serves typing (WS_STEPS.delivered, patient)');
  assert.deepEqual(done, ['type p-ws-1 New commits.', 'queue p-ws-1 New commits.']);
  // Anything else is the error it was: a refused connection, a timeout, a refusal.
  for (const kind of ['refused', '']) {
    typing = () => Promise.reject(notYet(kind));
    await assert.rejects(wsConversation('ws', message), /does not serve that path yet/);
  }
});

test('dev-api execs none of it: its pane calls, the page\'s routes and the automation\'s pane are agents-api\'s routes', () => {
  for (const name of ['typeIntoPane', 'wsStartPane', 'conversationPaneStart', 'conversationType', 'conversationKeys', 'conversationRead', 'conversationThinking', 'conversationImage']) {
    assert.doesNotMatch(slice(name), /podExec|inAgent\(|runningAgentPod|\/seed\/shell\.sh|paneSendScript/, name);
  }
  assert.match(slice('typeIntoPane'), /await paneWrite\('\/conversations\/type', \{ id, text, \.\.\.\(rests \? \{ rests \} : \{\}\) \}, \{\}, patient\);/);
  assert.match(slice('conversationKeys'), /await agentsApiWrite\('\/conversations\/keys', body\.literal === true \? \{ id, keys: body\.keys, literal: true \} : \{ id, keys: body\.keys \}\);/);
  assert.match(slice('conversationThinking'), /await agentsApiWrite\('\/conversations\/thinking', \{ id, on: body\.on \}\);/);
  assert.match(slice('conversationRead'), /await agentsApi\(`\/conversations\/read\?\$\{ query \}`, \{ timeoutMs: CONVERSATION_READ_MS \}\);/);
  assert.match(slice('conversationImage'), /agentsApiWrite\(`\/conversations\/image\?\$\{ (?:params|new URLSearchParams\(\{ id, name: String\(name \|\| ''\) \}\)) \}`, \{\}, \{ bytes \}\)/);
  // Typing reads nothing first: not the document, not the pane.
  assert.doesNotMatch(slice('typeIntoPane') + slice('conversationType'), /agentsApi\(|conversationDoc|paneOf|paneAlive/);
  assert.doesNotMatch(server, /function agentInPane\(|function runningAgentPod\(|from '\.\.\/pane-send\.mjs'/, 'gone with the execs they served');
  // Where the old exec waited 60 s for a pane, agents-api waits 50 and dev-api 60 for its answer.
  assert.match(server, /^const PANE_START_WAIT_MS = 60_000;$/m);
  assert.match(service, /^const PANE_START_MS = 50_000;$/m);
  assert.match(service, /\['\/conversations\/start', paneStart, \{ timeoutMs: PANE_START_MS \+ 5_000 \}\]/);
  // The client: a read that waits on purpose says how long, and a write can be bytes.
  const client = read('dev-api/agents-api.mjs');

  assert.match(client, /async function call\(path, \{ timeoutMs = readMs, \.\.\.init \} = \{\}\) \{/);
  assert.match(client, /\{ method: 'POST', headers: \{ 'content-type': 'application\/octet-stream' \}, body: bytes \}/);
});

test('the page\'s pane routes are documented, each with an operation of its own', () => {
  const openApiSrc = read('dev-api/openapi.mjs');
  const start = openApiSrc.indexOf('export const OPENAPI = {');
  const spec = openApiSrc.slice(start, openApiSrc.indexOf('\n};', start));

  for (const [p, verb, op] of [['/conversations/{id}/type', 'post', 'typeIntoConversation'], ['/conversations/{id}/keys', 'post', 'pressConversationKeys'],
    ['/conversations/{id}/image', 'post', 'attachConversationImage'], ['/conversations/{id}/read', 'get', 'readConversationPlace'], ['/conversations/{id}/thinking', 'post', 'setConversationThinking']]) {
    const at = spec.indexOf(`    '${ p }': {`);

    assert.ok(at > 0, p);
    assert.match(spec.slice(at, spec.indexOf('\n    },\n', at)), new RegExp(`${ verb }: \\{\\n\\s+operationId: '${ op }'`), p);
  }
  assert.match(spec, /Up to 1,000,000 bytes, as `application\/octet-stream`/, 'the image\'s limit is said');
});

// ── The page: one dev-api call each, and no exec into the agent pod ─────────────────────────

const conversationsSource = read('conversations.ts');
const chatSource = read('chat-conversation.ts');
const podSource = read('pod.ts');

/** conversations.ts's pane functions as they ship, over a fake dev-api that records each call. */
async function pageRig() {
  const rig = {
    calls: [], answers: [], fail: null,
  };

  globalThis.stepA5aPage = rig;
  rig.fetch = async(url, init = {}) => {
    rig.calls.push({
      url, method: init.method || 'GET', body: init.body, headers: init.headers, timeoutMs: init.timeoutMs,
    });
    if (rig.fail) {
      throw new Error(rig.fail);
    }

    return rig.answers.shift() ?? {};
  };
  const mod = await tsModule([
    `import { isConversationId, conversationProject } from '${ pathToFileURL(path.join(PKG, 'conversation-id.mjs')).href }';`,
    'type Json = any;',
    'type ConversationPlaceRead = string;',
    'const rig = (globalThis as any).stepA5aPage;',
    "const DEV_API = '/dev-api';",
    'const devFetch = async(url: string, init: any = {}) => rig.fetch(url, init);',
    'const forgetPushedLists = () => {};',
    // The person's agent is up here; the wait for one that isn't is agent-up.test.mjs's.
    'const agentUp = (make: any) => make();',
    lineOf(conversationsSource, 'const CONVERSATION_CALL_MS'),
    lineOf(conversationsSource, 'const PANE_CALL_MS'),
    lineOf(conversationsSource, 'const PANE_READ_CALL_MS'),
    'const noteChatStart = () => null;',
    // What a start ran, as its answer says (chats B3).
    lineOf(conversationsSource, 'const ADAPTERS'),
    lineOf(conversationsSource, 'const adapterOf = '),
    lineOf(conversationsSource, 'const startedAs = '),
    fnOf(conversationsSource, 'const SEND_FAILURE'),
    ...['export async function conversationApi(', 'async function conversationCall(', 'export function conversationPath(', 'export async function startInLine(', 'export async function startConversationPane(', 'export async function sendToPane(',
      'export async function typeIntoConversation(', 'export async function pressConversationKeys(', 'export async function readConversationPlace(',
      'export async function conversationReady(', 'export async function setConversationThinking(', 'export async function writeConversationImage('].map((h) => fnOf(conversationsSource, h)),
  ]);

  return { rig, mod };
}

const asked = (rig) => rig.calls.map((c) => [c.method, c.url, typeof c.body === 'string' ? JSON.parse(c.body) : c.body]);

test('the page types, presses keys, reads, sets thinking and attaches an image in one dev-api call each', async() => {
  const { rig, mod } = await pageRig();

  rig.answers.push({ id: 'p-ws-2', said: 'SENT' });
  assert.equal(await mod.typeIntoConversation('p-ws-2', 'Hello.'), 'SENT');
  await mod.pressConversationKeys('p-ws-2', ['Escape']);
  rig.answers.push({ id: 'p-ws-2', what: 'mcp', text: 'github: x - ✓ Connected' });
  assert.deepEqual(await mod.readConversationPlace('p-ws-2', 'mcp'), { text: 'github: x - ✓ Connected', ready: false });
  rig.answers.push({ text: '---' });
  await mod.readConversationPlace('agent-3', 'command', { path: '/workspace/.home/.claude/commands/a b.md' });
  await mod.setConversationThinking('agent-3', false);
  const png = new Uint8Array([1, 2, 3]);

  rig.answers.push({ id: 'agent-3', path: '/workspace/.images/agent-3/x.png', bytes: 3 });
  assert.equal(await mod.writeConversationImage('agent-3', 'x.png', png), '/workspace/.images/agent-3/x.png');
  assert.deepEqual(asked(rig), [
    ['POST', '/dev-api/conversations/p-ws-2/type', { text: 'Hello.' }],
    ['POST', '/dev-api/conversations/p-ws-2/keys', { keys: ['Escape'] }],
    ['GET', '/dev-api/conversations/p-ws-2/read?what=mcp', undefined],
    ['GET', '/dev-api/conversations/agent-3/read?what=command&path=%2Fworkspace%2F.home%2F.claude%2Fcommands%2Fa+b.md', undefined],
    ['POST', '/dev-api/conversations/agent-3/thinking', { on: false }],
    ['POST', '/dev-api/conversations/agent-3/image?name=x.png', png],
  ]);
  assert.deepEqual(rig.calls.at(-1).headers, { 'Content-Type': 'application/octet-stream' }, 'the bytes as they are');
  assert.deepEqual(rig.calls.map((c) => c.timeoutMs), [45_000, 45_000, 70_000, 70_000, 45_000, 45_000]);

  rig.answers.push({ id: 'agent-3' });
  await assert.rejects(mod.writeConversationImage('agent-3', 'x.png', png), /did not say where the image was written/);
  await assert.rejects(mod.typeIntoConversation('../etc', 'x'), /is not a conversation id/);
  rig.fail = 'No such path.';
  await assert.rejects(mod.pressConversationKeys('agent-3', ['Escape']), /dev-api cannot do this yet: it is still being replaced/);
});

test('sendToPane: one call for a running pane; a stopped one started, waited for and typed into again; a shell said as one', async() => {
  const { rig, mod } = await pageRig();

  rig.answers.push({ said: 'SENT' });
  await mod.sendToPane('p-ws-2', '1');
  assert.deepEqual(asked(rig), [['POST', '/dev-api/conversations/p-ws-2/type', { text: '1' }]], 'an inline chat\'s answer to a dialog: one request');

  rig.calls.length = 0;
  rig.answers.push({ said: 'NOPANE' }, { id: 'p-ws-2', started: true }, { ready: false, text: 'NOTREADY' }, { ready: true, text: 'READY' }, { said: 'SENT' });
  await mod.sendToPane('p-ws-2', 'Go.');
  assert.deepEqual(asked(rig).map(([m, u]) => `${ m } ${ u.split('?')[0] }`), [
    'POST /dev-api/conversations/p-ws-2/type', 'POST /dev-api/conversations/p-ws-2/start', 'GET /dev-api/conversations/p-ws-2/read', 'GET /dev-api/conversations/p-ws-2/read',
    'POST /dev-api/conversations/p-ws-2/type',
  ]);
  assert.match(rig.calls[2].url, /what=ready&wait=(30|29)$/, 'waited for in asks no proxy gives up on');

  rig.answers.push({ said: 'NOAGENT' });
  await assert.rejects(mod.sendToPane('p-ws-2', 'Go.'), /The agent isn't running in that conversation, so the message wasn't sent/);
  rig.answers.push({ said: 'NOPANE' });
  await assert.rejects(mod.sendToPane('agent-4', 'Go.'), /That conversation isn't running/, 'the drawer\'s is not started from here, as before');
  await assert.rejects(mod.sendToPane('p-ws-2', '  '), /There is nothing to send/);
  assert.doesNotMatch(conversationsSource, /podExec|execUrl|clusterBase\(STUDIO_CLUSTER\);\nconst AGENT_BASE|paneSendScript|base64Of/, 'conversations.ts execs nothing now');
});

/**
 * The chat's own pane functions as they ship, out of useConversation, over stubs for what they
 * close over: `rig.inAgentPod` says which pane it is, dev-api's calls are recorded as `calls` and an
 * exec as `execs`.
 */
async function chatRig(inAgentPod) {
  const rig = {
    calls: [], execs: [], said: 'SENT', ready: true, read: 'read text', inAgentPod: { value: inAgentPod },
  };

  globalThis.stepA5aChat = rig;
  const mod = await tsModule([
    `import { paneSendScript, paneReadyScript } from '${ pathToFileURL(path.join(PKG, 'pane-send.mjs')).href }';`,
    `import { freeImageChar } from '${ pathToFileURL(path.join(PKG, 'draft-images.mjs')).href }';`,
    'type ChatCommand = any;',
    'const rig = (globalThis as any).stepA5aChat;',
    'const ref = (value: any) => ({ value });',
    'const inAgentPod = rig.inAgentPod;',
    "const paneId = ref('p-ws-2');",
    "const paneHome = ref('/workspace/.home');",
    "const workdir = ref('/workspaces/ws/dashboard');",
    "const cli = ref('claude');",
    'const prefix = ref([]);',
    "const from = ref({ session: 'p-ws-2', imageDir: '/workspace/.images', label: 'the agent', container: 'agent', namespace: 'dev-agents' });",
    "const pasting = ref(''); const error = ref(''); const draft = ref(''); const draftImages = ref({} as any); const uploads = ref([]); const mcp = ref({}); const thinking = ref(false); const optionBusy = ref('');",
    'const setTimeout = (fn: any, ms: number) => 0;',
    "const locatePod = async() => 'agent-0';",
    'const podExecOnce = async(...args: any[]) => { rig.execs.push(args); return rig.execOut || ""; };',
    "const start = async() => { rig.calls.push(['start']); };",
    "const typeIntoConversation = async(id: string, text: string) => { rig.calls.push(['type', id, text]); return rig.said; };",
    "const pressConversationKeys = async(id: string, keys: string[]) => { rig.calls.push(['keys', id, keys]); };",
    "const readConversationPlace = async(id: string, what: string, extra = {}) => { rig.calls.push(['read', id, what, extra]); return { text: rig.read, ready: rig.ready }; };",
    "const conversationReady = async(id: string) => { rig.calls.push(['ready', id]); return rig.ready; };",
    'const chatLine = { waits: { value: false } };',
    "const setConversationThinking = async(id: string, on: boolean) => { rig.calls.push(['thinking', id, on]); };",
    "const writeConversationImage = async(id: string, name: string, bytes: Uint8Array) => { rig.calls.push(['image', id, name, bytes.length]); return rig.imagePath || `/workspace/.images/${ id }/${ name }`; };",
    'const parseMcpList = (out: string) => [out];',
    "const fitImage = async(blob: any, converting: boolean) => ({ bytes: new Uint8Array(await blob.arrayBuffer()), extension: 'png' });",
    fnOf(podSource, 'export function imagePathFor('),
    lineOf(chatSource, 'const CHUNK'),
    fnOf(chatSource, 'const SAY_FAILURE'),
    fnOf(chatSource, 'function b64('),
    ...['  function firstLine(', '  async function run(', '  async function keys(', '  async function say(', '  async function wake(', '  async function readMcp(',
      '  async function toggleThinking(', '  async function readAbout(', '  async function readFiles(', '  function attachImage('].map((h) => innerFn(chatSource, h)),
    'export { run, keys, say, wake, readMcp, toggleThinking, readAbout, readFiles, attachImage, draft, draftImages, error, mcp, thinking };',
  ]);

  return { rig, mod };
}

test('the chat in an agent-pod pane: every one of its pane functions is a dev-api call, and its exec wrapper refuses', async() => {
  const { rig, mod } = await chatRig(true);

  await mod.keys('Escape');
  await mod.say('Hello there.');
  await mod.wake();
  await mod.readMcp();
  await mod.toggleThinking();
  assert.equal(await mod.readAbout({ path: '/workspace/.home/.claude/commands/review.md' }), 'read text');
  rig.read = 'a.txt\nsrc/b.ts\n';
  assert.deepEqual(await mod.readFiles(), ['a.txt', 'src/b.ts']);
  mod.draft.value = 'Look at';
  await mod.attachImage(new Blob([new Uint8Array(5)], { type: 'image/png' }));
  assert.deepEqual(rig.calls.map((c) => c.slice(0, 3)), [
    ['keys', 'p-ws-2', ['Escape']],
    ['type', 'p-ws-2', 'Hello there.'],
    ['start'],
    ['ready', 'p-ws-2'],
    ['read', 'p-ws-2', 'mcp'],
    ['thinking', 'p-ws-2', true],
    ['read', 'p-ws-2', 'command'],
    ['read', 'p-ws-2', 'files'],
    ['image', 'p-ws-2', rig.calls.at(-1)[2]],
  ]);
  assert.deepEqual(rig.calls[6][3], { path: '/workspace/.home/.claude/commands/review.md' });
  assert.match(rig.calls.at(-1)[2], /^\d{4}-\d\d-\d\dT[\d-]+Z\.png$/);
  // The picture is one character in the box (draft-images.mjs), sent as the path the bytes went to.
  assert.equal(mod.draft.value, 'Look at  ', 'the picture in the box before the bytes went');
  assert.equal(expandImages(mod.draft.value, mod.draftImages.value), `Look at /workspace/.images/p-ws-2/${ rig.calls.at(-1)[2] } `, 'and the path they went to');
  assert.equal(mod.error.value, '');
  assert.deepEqual(mod.mcp.value, {
    read: true, loading: false, servers: ['read text'], error: '',
  });
  assert.equal(mod.thinking.value, true);
  assert.deepEqual(rig.execs, [], 'nothing exec\'d into the agent pod');
  await assert.rejects(mod.run('tmux ls'), /the agent pod is reached through dev-api, not by exec/);

  // A word that is not SENT is said as what it means, and a path dev-api put elsewhere follows into the box.
  rig.said = 'NOAGENT';
  await assert.rejects(mod.say('Hello.'), /The agent isn't running in this conversation, so your message wasn't sent/);
  rig.imagePath = '/workspace/.images/p-ws-2/moved.png';
  mod.draft.value = '';
  await mod.attachImage(new Blob([new Uint8Array(2)], { type: 'image/png' }));
  assert.equal(expandImages(mod.draft.value, mod.draftImages.value), '/workspace/.images/p-ws-2/moved.png ');
});

test('the chat in a pane elsewhere still execs there, in that pod, as it always did', async() => {
  const { rig, mod } = await chatRig(false);

  rig.execOut = 'SENT\n';
  await mod.keys('Escape');
  await mod.say('Hello.');
  await mod.readFiles();
  assert.equal(rig.calls.length, 0, 'no dev-api call for a pod no agents-api serves');
  assert.equal(rig.execs.length, 3);
  for (const [pod, argv] of rig.execs) {
    assert.equal(pod, 'agent-0');
    assert.deepEqual(argv.slice(0, 2), ['/bin/sh', '-c']);
  }
});

test('a terminal pasted into on an agent-pod pane sends the image through dev-api; one elsewhere still writes it by exec', async() => {
  const terminal = read('components/PodTerminal.vue');
  const method = methodOf(terminal, '    agentConversation() {');
  const { kubectlPrefix } = await tsModule([`export ${ fnOf(podSource, 'function kubectlPrefix(') }`]);
  // eslint-disable-next-line no-new-func
  const agentConversation = new Function('sessionCommand', 'kubectlPrefix', 'AGENT_NS', `return { ${ method } }.agentConversation;`)(
    (id, mode) => ['/bin/sh', '/seed/shell.sh', id, '/workspace/conversations', '/workspace/.home', mode], kubectlPrefix, 'dev-agents',
  );
  const pane = (over) => agentConversation.call({
    command: null, session: 'agent-4', runs: 'claude', findPod: null, namespace: 'dev-agents', ...over,
  });

  assert.equal(pane({}), 'agent-4');
  assert.equal(pane({ command: ['/bin/sh', '/seed/shell.sh', 'p-ws-3', '/workspaces/ws/dashboard', '/workspace/.home', 'claude', '/workspaces/ws/bin/dev-shell'] }), 'p-ws-3');
  assert.equal(pane({ command: ['kubectl', 'exec', '-it', '-n', 'dev-ws', 'ws-0', '--', 'bash'] }), '', 'a kubectl exec into another pod');
  assert.equal(pane({ findPod: async() => 'x' }), '', 'a pod the host finds itself');
  assert.equal(pane({ namespace: 'dev-ws' }), '');
  const images = methodOf(terminal, '    async onImages(event, source) {');

  assert.match(images, /const conversation = this\.agentConversation\(\);\n\n\s+if \(conversation\) \{[\s\S]*await writeConversationImage\(conversation, `\$\{ stamp \}\.\$\{ extension \}`, bytes\);[\s\S]*return;\n\s+\}/);
  assert.ok(images.indexOf('writeConversationImage(') < images.indexOf('writeImageToPod('), 'the exec only after the agent pod\'s pane has returned');
  assert.match(images, /fitImage\(file, file\.size > IMAGE_MAX && typeof createImageBitmap === 'function'\)/, 'made small enough first');
  // The chat asks the same question of the same argv.
  assert.match(chatSource, /const prefix = computed<string\[\]>\(\(\) => kubectlPrefix\(argv\.value\)\);/);
});

// ── The live check's controls ───────────────────────────────────────────────────────────────

test('the chat\'s send, stop, escape and attach controls carry stable test ids', () => {
  const chat = read('components/ChatPane.vue');

  for (const [id, does] of [['chat-input', 'v-model="draft"'], ['chat-send', '@click="send"'], ['chat-stop', '@click="stop"'], ['chat-escape', '@click="escapePane"'],
    ['chat-attach', '@click="$refs.filePick?.click()"'],
    ['chat-attach-input', '@change="attachPicked"'], ['chat-commands', '@click="openCommandMenu"']]) {
    const at = chat.indexOf(`data-testid="${ id }"`);

    assert.ok(at > 0, id);
    assert.ok(chat.slice(at, chat.indexOf('>', at)).includes(does) || chat.slice(chat.lastIndexOf('<', at), at).includes(does), `${ id } is on the control that ${ does }`);
  }
  const bar = read('components/chat/ChatComposer.vue');

  assert.ok(bar.includes('data-testid="chat-bar-input"') && bar.includes('data-testid="chat-bar-send"'));
  // "+" attaches at once: no menu and no Thinking option (2026-12-05).
  assert.doesNotMatch(chat, /menu === 'actions'|chat-thinking|toggleThinking/);
  assert.doesNotMatch(chat, /chat-mention|openFiles|clearConversation|lookToggles|setLook|runCommand\('\/(compact|usage|status)'\)|openManager\('rewind'\)|Switch model/);
});

// ── Rollout ─────────────────────────────────────────────────────────────────────────────────

test('new routes, not a new version, the seed carries pane-send.mjs, and nothing the agent pod\'s template hashes moved', async() => {
  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), 3);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(read('pod-state.ts'))[1]), 3);
  assert.equal(AGENTS_API_VERSION, 3);
  for (const route of ['/conversations/type', '/conversations/keys', '/conversations/start', '/conversations/image', '/conversations/thinking']) {
    assert.ok(service.includes(`['${ route }', pane`), route);
  }
  const generated = read('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  for (const [name, file] of [['state-api.mjs', 'seed/agent/state-api.mjs'], ['pane-send.mjs', 'pane-send.mjs']]) {
    assert.equal(files[name], await seedCopyOf(name, read(file)), `the seed carries this ${ name }`);
  }
  assert.match(service, /function seedModule\(name\) \{\s+return seedImport\(name, /, 'loaded when wanted, through the mount, not at the top');
  assert.doesNotMatch(service, /^import .*pane-send/m);
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]/);
  assert.doesNotMatch(read('agent.ts'), /containerPort/);
  // The terminal itself moved in A5b (refactor-stepA5b.test.mjs), and the chat's poll is A5c's.
  assert.doesNotMatch(read('agent.ts'), /agentShellUrl|execUrl/);
});
