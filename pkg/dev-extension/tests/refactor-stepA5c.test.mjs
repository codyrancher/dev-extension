// Step A5c of the data-model refactor: an open chat is pushed to the page rather than polled
// (agents/docs/data-model/refactor-plan.md, step A5).
//
// Until A5c an open chat asked `/agents-api/chat` through dev-api every 1.5 seconds, and dev-api asked
// agents-api, which ran the chat's read: about forty requests a minute each way per open chat, and a
// line claude wrote showed up to 1.5 seconds later. Now the page opens `/conversations/{id}/chat` on
// dev-api, dev-api pipes it to agents-api's `/conversations/chat` as it does a terminal's, and agents-api
// runs the same read when the transcript, the hook's file or the pane changes and sends it. The page
// keeps the offsets and adds only a read that joins what it holds; a hidden tab closes the socket; and
// without a socket the chat reads by asking, as before, until it can open one again.
//
// The real state-api.mjs runs here over a pod laid out in a temporary directory, with real transcripts
// appended to and a tmux that answers from files. server.mjs cannot be imported (it reads a service
// account token at load), so its chat functions are taken out of the source and served in front, as
// the A5b test does; the page's are taken out of chat-conversation.ts and run with Node's WebSocket.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { agentsApiSupervisor, agentsApiReason, agentsApiLacking, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';
import { convRoute } from '../dev-api/conv-route.mjs';
import {
  encodeFrame, closeFrame, handshakeResponse, decodeFrames, joinFrames, channelFrame, OP_TEXT,
} from '../dev-api/ws-frame.mjs';
import {
  chatSocketAsk, chatSocketQuery, chatSocketMessage, chatSocketRefusal, chatSocketRetry, chatSocketReason,
  CHAT_SOCKET_RETRY_LONGEST_MS,
} from '../chat-socket.mjs';
import { readFrames, readSpan, markers } from '../chat-frames.mjs';
import { chatReadScript, chatPaneScript } from '../chat-read.mjs';
import {
  socketAskSegment, socketAskOf, socketAskParams, SOCKET_ASK_MAX,
} from '../socket-ask.mjs';
import {
  terminalProtocols, terminalAsk, terminalRefusal, TERMINAL_V4, TERMINAL_BASE64,
} from '../terminal-socket.mjs';
import { UI_AGG_GROUP } from '../ui-aggregator-api/names.mjs';
import { serverPods } from './server-pods-rig.mjs';
// What /seed holds for a source file: an .mjs without its comments (scripts/seed-strip.mjs).
import { seedCopyOf } from '../../../scripts/seed-strip.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const service = read('seed/agent/state-api.mjs');
const chatSource = read('chat-conversation.ts');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN = 'c4a7'.repeat(16);
const PROJ = '-workspaces-ws-dashboard';
/** The poll this replaces: one read every 1.5 seconds per open chat (chat-conversation.ts, POLL_MS). */
const POLL_MS = 1500;

/** One of server.mjs's top-level functions, by name, as it ships. */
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

/** A top-level function of a browser source, from its head to the brace that closes it at the start of a line. */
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

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** A TypeScript module made of `parts`, imported: node strips the types. */
async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5c-'));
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

/** Wait for `check` to answer something truthy, asking every 10 ms, or fail saying `what`. */
// As long as a loaded run (the full suite, six at once) needs for what is coming: a wait is never the thing tested.
async function until(check, what, ms = 30_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = await check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(10);
  }
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();

      s.close(() => resolve(port));
    });
  });
}

const line = (n, extra = '') => JSON.stringify({ type: 'user', uuid: `u-${ n }`, message: { role: 'user', content: `line ${ n }${ extra }` } });

// ── The rules the three of them share ───────────────────────────────────────────────────────

test('chat-socket.mjs: the ask, its query, the page\'s messages, the refusals and when to open it again', () => {
  const ask = (q) => chatSocketAsk(new URLSearchParams(q));
  const good = {
    off: 120, soff: 0, sub: '', proj: PROJ, home: '/workspace/.home', cli: 'claude',
  };

  assert.deepEqual(ask(chatSocketQuery(good)), good, 'what the page sends is what dev-api and agents-api read back');
  assert.deepEqual(ask(`proj=${ PROJ }&home=/workspace/.home`), { ...good, off: 0 }, 'offsets default to 0, the CLI to claude');
  assert.equal(ask(`proj=${ PROJ }&home=/workspace/.home&sub=a1b2&soff=9&cli=agy`).sub, 'a1b2');
  for (const [q, bad] of [
    [`proj=${ PROJ }&home=/workspace/../etc`, 'Bad home.'], [`proj=${ PROJ }&home=rel`, 'Bad home.'], ['proj=a/b&home=/h', 'Bad proj.'],
    [`proj=${ PROJ }&home=/h&cli=sh`, 'Bad cli.'], [`proj=${ PROJ }&home=/h&off=-1`, 'Bad off.'], [`proj=${ PROJ }&home=/h&soff=1.5`, 'Bad off.'],
    [`proj=${ PROJ }&home=/h&sub=../x`, 'Bad sub.'],
  ]) {
    assert.deepEqual(ask(q), { bad }, q);
  }

  assert.deepEqual(chatSocketMessage('{"ask":3}'), { ask: 3, sub: null });
  assert.deepEqual(chatSocketMessage('{"ask":4,"sub":""}'), { ask: 4, sub: '' }, 'back to the main conversation');
  assert.deepEqual(chatSocketMessage('{"ask":5,"resync":{"off":10,"soff":0,"sub":"a1"}}'), { ask: 5, resync: { off: 10, soff: 0, sub: 'a1' } });
  for (const bad of ['nope', '{}', '{"ask":0}', '{"ask":1.5}', '{"ask":1,"sub":"../x"}', '{"ask":1,"resync":{"off":-1,"soff":0}}', '{"ask":1,"resync":null}']) {
    assert.equal(chatSocketMessage(bad), null, bad);
  }

  const refused = (answer) => {
    const r = chatSocketRefusal(answer);

    return [r.code, r.frame.retryAfterSeconds, r.frame.error];
  };

  assert.deepEqual(refused({ status: 0, error: 'ECONNREFUSED' }), [4503, 2, 'agents-api did not answer (ECONNREFUSED)']);
  assert.deepEqual(refused({ status: 404, lacking: true }), [4404, 5, 'agents-api does not push chats yet (it is being replaced with this release\'s)']);
  assert.deepEqual(refused({ status: 401 }), [4401, 2, 'agents-api did not take dev-api\'s token']);
  assert.deepEqual(refused({ status: 429, error: 'There are already 32 chats followed in the agent pod.' }), [4429, 0, 'There are already 32 chats followed in the agent pod.']);
  assert.deepEqual(refused({ status: 400, error: 'Bad home.' }), [4400, 0, 'Bad home.']);
  assert.equal(Buffer.byteLength(chatSocketRefusal({ status: 429, error: 'é'.repeat(200) }).reason), 122, 'a close reason is at most 123 bytes, cut at a character');
  assert.equal(chatSocketReason('short'), 'short');

  // When to open it again: doubling from a second to a minute, over the upper half of each, no
  // sooner than a refusal said, the longest for one that did not say, and never for a bad ask.
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((attempt) => chatSocketRetry({ attempt, random: 1 })), [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]);
  assert.equal(chatSocketRetry({ attempt: 1, random: 0 }), 500);
  assert.equal(chatSocketRetry({ attempt: 1, refused: chatSocketRefusal({ status: 404, lacking: true }).frame, random: 0 }), 5000);
  assert.equal(chatSocketRetry({ attempt: 1, refused: chatSocketRefusal({ status: 429 }).frame, random: 1 }), CHAT_SOCKET_RETRY_LONGEST_MS);
  assert.equal(chatSocketRetry({ attempt: 1, refused: chatSocketRefusal({ status: 400, error: 'Bad sub.' }).frame }), -1);
});

test('socket-ask.mjs: a socket\'s ask as its path\'s last segment, read back exactly, and nothing else taken for one', () => {
  const query = chatSocketQuery({
    off: 1234, soff: 0, sub: 'a1b2', proj: PROJ, home: '/workspace/.home', cli: 'agy',
  });
  const segment = socketAskSegment(query);

  assert.match(segment, /^[A-Za-z0-9_-]+$/, 'base64url: nothing a path or a proxy would rewrite');
  assert.equal(socketAskOf(segment).toString(), query);
  assert.deepEqual(chatSocketAsk(socketAskOf(segment)), chatSocketAsk(new URLSearchParams(query)), 'checked exactly as the query was');
  assert.equal(socketAskSegment(''), '');
  assert.throws(() => socketAskSegment('mode=é'), /ASCII/);
  for (const bad of ['', 'Y', 'YR', 'a+b', 'a/b', 'YQ==', 'A'.repeat(SOCKET_ASK_MAX + 4), Buffer.from('mode=\u007f').toString('base64url'), Buffer.from('mode=\u0001').toString('base64url')]) {
    assert.equal(socketAskOf(bad), null, JSON.stringify(bad.slice(0, 40)));
  }
  // The path's segment when there is one, the request's own query when there is not.
  const url = new URL(`http://dev-api/conversations/p-ws-1/chat?${ query }`);

  assert.equal(socketAskParams(url, ''), url.searchParams);
  assert.equal(socketAskParams(url, segment).toString(), query);
  assert.equal(socketAskParams(url, 'YR'), null);
});

test('readSpan: a read joins only at the offset held, and a different or shorter transcript starts again from 0', () => {
  const held = { file: '/p/a.jsonl', offset: 100 };

  assert.deepEqual(readSpan(held, { file: '/p/a.jsonl', size: 150, off: 100 }), { restart: false, use: true }, 'the next bytes');
  assert.deepEqual(readSpan(held, { file: '/p/a.jsonl', size: 150, off: 60 }), { restart: false, use: false }, 'bytes already held: not drawn twice');
  assert.deepEqual(readSpan(held, { file: '/p/a.jsonl', size: 190, off: 150 }), { restart: false, use: false }, 'bytes past a gap: not drawn with a hole');
  assert.deepEqual(readSpan(held, { file: '/p/b.jsonl', size: 40, off: 0 }), { restart: true, use: true }, 'a new session, read from its start');
  assert.deepEqual(readSpan(held, { file: '/p/b.jsonl', size: 400, off: 100 }), { restart: true, use: false }, 'a new session read from the old one\'s offset');
  assert.deepEqual(readSpan(held, { file: '/p/a.jsonl', size: 20, off: 100 }), { restart: true, use: false }, 'cut shorter');
  assert.deepEqual(readSpan({ file: '', offset: 0 }, { file: '/p/a.jsonl', size: 80, off: 0 }), { restart: true, use: true }, 'the first read is taken, not thrown away');
  assert.deepEqual(readSpan({ offset: 30 }, { size: null, off: 30 }), { restart: false, use: true }, 'a subagent whose file was not found is not a shorter one');
});

test('chat-read.mjs: a read takes exactly the bytes up to the size it reports, however much is written meanwhile, and its pane part stands alone', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5c-read-'));

  try {
    const home = path.join(dir, 'home');
    const transcript = path.join(home, '.claude/projects', PROJ, 'uuid-r.jsonl');
    const bin = path.join(dir, 'bin');

    writeFile(path.join(dir, 'sessions/p-ws-9.id'), 'uuid-r\n');
    writeFile(transcript, `${ line(1) }\n${ line(2) }\n`);
    // A `wc` that measures and then lets claude write another line: the moment between the size and the read.
    writeFile(path.join(bin, 'wc'), `#!/bin/sh\nout=$(command -p wc "$@")\nprintf '%s\\n' '${ line(3) }' >> '${ transcript }'\necho "$out"\n`, 0o755);
    const run = (off) => execFileSync('/bin/bash', ['-c', chatReadScript({
      id: 'p-ws-9', off, sub: '', soff: 0, nonce: 'n0nce', projKey: PROJ, cli: 'claude',
    })], { env: { ...process.env, HOME: home, PATH: `${ bin }:${ process.env.PATH }` }, encoding: 'utf8' });
    const first = readFrames(run(0), 'n0nce');

    assert.equal(first.data, `${ line(1) }\n${ line(2) }\n`, 'not the line written after the size was taken');
    assert.equal(first.size, Buffer.byteLength(first.data));
    const second = readFrames(run(first.size), 'n0nce');

    assert.equal(second.data, `${ line(3) }\n`, 'which the next read takes, once');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const whole = chatReadScript({
    id: 'p-ws-1', off: 0, sub: '', soff: 0, nonce: 'abcd', projKey: PROJ, cli: 'agy',
  });
  const pane = chatPaneScript({ id: 'p-ws-1', nonce: 'abcd', cli: 'agy' });
  const lines = pane.split('\n');

  assert.ok(whole.endsWith(lines.slice(1).join('\n')), 'the pane part of the read, the same lines');
  assert.equal(lines[0], 'ID="p-ws-1"; N="abcd"');
  assert.match(pane, /pgrep -P "\$P" -x agy/);
  assert.match(whole, /tail -c \+\$\(\(FROM\+1\)\) "\$FILE" \| head -c \$\(\(size - FROM\)\)/);
  assert.match(whole, /tail -c \+\$\(\(SFROM\+1\)\) "\$SF" \| head -c \$\(\(ssize - SFROM\)\)/);
});

// ── agents-api: the push, for real, over a pod in a temporary directory ────────────────────

let tmp;
let seed;
let w;
let home;
let up;
let agents;
let port;

const sessionsDir = () => path.join(w, 'sessions');
const transcriptOf = (uuid) => path.join(home, '.claude/projects', PROJ, `${ uuid }.jsonl`);
const served = async(p = port) => (await (await fetch(`http://127.0.0.1:${ p }/served`)).json());

/** A conversation whose id file names `uuid`, with `lines` in that transcript. */
function conversation(id, uuid, lines) {
  writeFile(transcriptOf(uuid), lines.map((l) => `${ l }\n`).join(''));
  writeFile(path.join(sessionsDir(), `${ id }.id`), `${ uuid }\n`);

  return transcriptOf(uuid);
}

/** tmux as the read asks it: a pane is a file of its text, and the session is there while it is. */
function fakeTmux(dir) {
  return [
    '#!/bin/sh',
    'cmd=$1; shift',
    "t=''",
    'while [ $# -gt 0 ]; do case "$1" in -t) t=$2; shift 2 ;; *) shift ;; esac; done',
    't=${t#=}; t=${t%:}; id=${t#mc-}',
    'case "$cmd" in',
    `  has-session) [ -f "${ dir }/$id" ] ;;`,
    `  display|display-message) cat "${ dir }/$id.pid" 2>/dev/null ;;`,
    `  capture-pane) cat "${ dir }/$id" ;;`,
    '  *) exit 1 ;;',
    'esac',
  ].join('\n');
}

async function startAgents(env = {}) {
  const p = await freePort();
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ path.join(tmp, 'bin') }:${ process.env.PATH }`,
      STATE_API_PORT:       String(p),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_PROC:       path.join(tmp, 'proc'),
      ...env,
    },
    stdio: 'ignore',
  });

  await until(() => fetch(`http://127.0.0.1:${ p }/served`).then((r) => r.ok, () => false), 'agents-api to listen');

  return { port: p, child };
}

/**
 * A chat's socket as a client sees it: every frame, parsed, and how it closed. `next(check)` waits for
 * the first frame from now on that `check` takes; `send` says something to agents-api.
 */
function chatClient(url, headers = { 'x-state-token': TOKEN }) {
  const ws = new WebSocket(url, { headers });
  const seen = {
    ws, frames: [], closed: null, opened: false,
  };

  ws.onopen = () => {
    seen.opened = true;
  };
  ws.onmessage = (event) => {
    seen.frames.push({ ...JSON.parse(event.data), at: performance.now() });
  };
  ws.onerror = () => {};
  ws.onclose = (event) => {
    seen.closed = { code: event.code, reason: event.reason };
  };
  seen.send = (value) => ws.send(JSON.stringify(value));
  seen.next = (check, what = 'a frame', ms = 30_000) => {
    const from = seen.frames.length;

    return until(() => seen.frames.slice(from).find(check), what, ms);
  };
  seen.first = (check, what, ms) => until(() => seen.frames.find(check), what, ms);

  return seen;
}

const agentsChatUrl = (p, id, over = {}) => `ws://127.0.0.1:${ p }/conversations/chat?id=${ id }&${ chatSocketQuery({
  off: 0, soff: 0, sub: '', proj: PROJ, home, cli: 'claude', ...over,
}) }`;

/** A pushed read taken apart, with where it was asked from. */
const framesOf = (frame) => ({ ...readFrames(frame.text, frame.n), off: frame.off, soff: frame.soff, sub: frame.sub });

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5c-api-'));
  // The chat is read as the pane's user, who has to be able to reach the pod's files.
  fs.chmodSync(tmp, 0o755);
  seed = path.join(tmp, 'seed');
  w = path.join(tmp, 'workspace');
  home = path.join(w, '.home');
  up = path.join(tmp, 'up');
  for (const d of [seed, up, sessionsDir(), path.join(home, '.claude/projects', PROJ)]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  // What the seed carries beside it (gen-seed.mjs's SHARED), chat-socket.mjs and chat-frames.mjs among them since A5c.
  for (const shared of ['chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, path.basename(shared)));
  }
  // On the PATH, and in the pane's own ~/.local/bin, which the read puts first whoever runs it.
  for (const at of [path.join(tmp, 'bin/tmux'), path.join(home, '.local/bin/tmux')]) {
    writeFile(at, fakeTmux(up), 0o755);
  }
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), TOKEN, 0o600);
  fs.chmodSync(up, 0o777);
  agents = await startAgents();
  port = agents.port;
});

after(() => {
  agents?.child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('agents-api: a chat opened from nothing has its transcript at once, and an idle chat sends nothing', async() => {
  const file = conversation('p-ws-1', 'uuid-a', [line(1), line(2)]);
  const before = await served();
  const chat = chatClient(agentsChatUrl(port, 'p-ws-1'));
  const first = framesOf(await chat.first((f) => f.kind === 'read', 'the first read'));

  assert.equal(chat.ws.readyState, 1);
  assert.deepEqual([first.file, first.off, first.from, first.data, first.size], [file, 0, 0, `${ line(1) }\n${ line(2) }\n`, fs.statSync(file).size]);
  assert.equal(first.attached, false, 'no pane yet');

  // Idle: no frame at all over three of the poll's intervals, and no read asked for.
  const held = chat.frames.length;

  await sleep(3 * POLL_MS);
  assert.equal(chat.frames.length, held, 'nothing sent while nothing changed');
  const now = await served();

  assert.equal(now.served['/chat'] || 0, before.served['/chat'] || 0, 'no /chat read');
  assert.equal(now.served['WS /conversations/chat'], (before.served['WS /conversations/chat'] || 0) + 1);
  assert.deepEqual(now.chats, { open: 1, max: 32 });
  chat.ws.close();
  await until(async() => (await served()).chats.open === 0, 'the chat to be let go');
});

test('agents-api: a line written is pushed, each from where the last ended, with no ask', async(t) => {
  const file = conversation('p-ws-21', 'uuid-w', [line(1), line(2)]);
  const chat = chatClient(agentsChatUrl(port, 'p-ws-21'));

  await chat.first((f) => f.kind === 'read', 'the first read');
  // By the file's watch, within CHAT_SETTLE_MS, or by the tick for a write the watch missed. How long it took is said
  // and not asserted: any bound on it is a race with whatever else the machine runs.
  const latencies = [];

  for (let n = 3; n <= 7; n++) {
    const at = performance.now();
    const offset = fs.statSync(file).size;

    fs.appendFileSync(file, `${ line(n) }\n`);
    const pushed = await chat.next((f) => f.kind === 'read' && framesOf(f).data?.includes(`line ${ n }`), `line ${ n }`);

    latencies.push(Math.round(pushed.at - at));
    assert.equal(pushed.off, offset, 'from where the last read sent ended');
    assert.equal(framesOf(pushed).data, `${ line(n) }\n`, 'that line and nothing before it');
    // Apart, as a person's turn and the next are: lines written together are read together (CHAT_GAP_MS).
    await sleep(400);
  }
  t.diagnostic(`written to sent by agents-api: ${ latencies.sort((a, b) => a - b).join(', ') } ms; the poll took up to ${ POLL_MS }`);
  chat.ws.close();
  await until(async() => (await served()).chats.open === 0, 'the chat to be let go');
});

test('agents-api: the pane changing is pushed, an ask is answered, and a subagent is followed from its start', async() => {
  const file = conversation('p-ws-2', 'uuid-b', [line(1)]);
  const chat = chatClient(agentsChatUrl(port, 'p-ws-2'));

  await chat.first((f) => f.kind === 'read', 'the first read');

  // What no file says: a question drawn in the pane, seen by the tick's look at the pane alone.
  const at = performance.now();

  writeFile(path.join(up, 'p-ws-2'), 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n', 0o644);
  const drawn = await chat.next((f) => f.kind === 'read' && framesOf(f).pane.includes('proceed'), 'the pane');

  assert.equal(framesOf(drawn).attached, true);
  assert.equal(framesOf(drawn).data, null, 'no transcript bytes: none were written');
  // The tick's look, not the whole read every 15 s (CHAT_FULL_MS): a bound with room for a loaded run's late ticks.
  assert.ok(drawn.at - at < 12_000, `the pane in ${ Math.round(drawn.at - at) } ms`);

  // An ask with nothing new: answered, briefly.
  chat.send({ ask: 1 });
  assert.equal((await chat.next((f) => f.asked >= 1, 'the answer')).kind, 'same');

  // A subagent: from 0, and then its own lines as they are written.
  const subFile = path.join(file.slice(0, -'.jsonl'.length), 'subagents', 'agent-s1.jsonl');

  writeFile(subFile, `${ line(101) }\n`);
  chat.send({ ask: 2, sub: 's1' });
  const subRead = await chat.next((f) => f.asked >= 2, 'the subagent');

  assert.deepEqual([subRead.kind, subRead.sub, subRead.soff, framesOf(subRead).sdata], ['read', 's1', 0, `${ line(101) }\n`]);
  fs.appendFileSync(subFile, `${ line(102) }\n`);
  const more = await chat.next((f) => f.kind === 'read' && framesOf(f).sdata, 'the subagent\'s next line');

  assert.deepEqual([more.soff, framesOf(more).sdata], [fs.statSync(subFile).size - Buffer.byteLength(`${ line(102) }\n`), `${ line(102) }\n`]);

  // A resync: read from the offsets the page holds, whatever was sent.
  chat.send({ ask: 3, resync: { off: 0, soff: 0, sub: '' } });
  const again = await chat.next((f) => f.asked >= 3, 'the resync');

  assert.deepEqual([again.kind, again.off, again.sub, framesOf(again).data], ['read', 0, '', `${ line(1) }\n`]);
  chat.ws.close();
});

test('agents-api: a new session under the same conversation (a /clear, a resume) is followed from its start', async() => {
  conversation('p-ws-3', 'uuid-c1', [line(1), line(2), line(3)]);
  const chat = chatClient(agentsChatUrl(port, 'p-ws-3'));

  await chat.first((f) => f.kind === 'read', 'the first read');
  const next = conversation('p-ws-3', 'uuid-c2', [line(201)]);
  const moved = framesOf(await chat.next((f) => f.kind === 'read' && framesOf(f).file === next, 'the new session'));

  assert.deepEqual([moved.file, moved.off, moved.data], [next, 0, `${ line(201) }\n`], 'read again from 0 before anything was sent');
  assert.equal(chat.frames.filter((f) => f.kind === 'read' && framesOf(f).file === next && f.off !== 0).length, 0, 'nothing sent from the old file\'s offset');
  chat.ws.close();
});

test('agents-api: lines written without a pause arrive whole, once each and in order, however the reads fall', async() => {
  const file = conversation('p-ws-4', 'uuid-d', [line(0)]);
  const chat = chatClient(agentsChatUrl(port, 'p-ws-4'));
  // The page's side of it: add a read only where it joins, and ask for a resync where it does not.
  const view = { file: '', offset: 0, text: '' };
  let resyncs = 0;
  let asked = 0;

  chat.ws.addEventListener('message', (event) => {
    const frame = JSON.parse(event.data);

    if (frame.kind !== 'read') {
      return;
    }
    const got = readFrames(frame.text, frame.n);
    const span = readSpan(view, { file: got.file, size: got.size, off: frame.off });

    if (span.restart) {
      Object.assign(view, { file: got.file, offset: 0, text: '' });
    }
    if (!span.use) {
      resyncs++;
      chat.send({ ask: ++asked, resync: { off: view.offset, soff: 0, sub: '' } });
    } else if (got.data !== null) {
      view.text += got.data;
      view.offset = got.size;
    }
  });
  await chat.first((f) => f.kind === 'read', 'the first read');
  for (let n = 1; n <= 150; n++) {
    // Half of them in two writes, so a read can land between the halves of a line.
    const text = `${ line(n, ' '.repeat(n % 7)) }\n`;

    if (n % 2) {
      fs.appendFileSync(file, text.slice(0, 20));
      fs.appendFileSync(file, text.slice(20));
    } else {
      fs.appendFileSync(file, text);
    }
    await sleep(n % 10 === 0 ? 40 : Math.floor(Math.random() * 6));
  }
  await until(() => view.offset === fs.statSync(file).size, 'the view to hold the whole transcript', 8_000);
  assert.equal(view.text, fs.readFileSync(file, 'utf8'), 'byte for byte: nothing twice, nothing missing');
  assert.equal(resyncs, 0, 'and every read joined');
  chat.ws.close();
});

test('agents-api: what it refuses, bounded, and a restart said as one', async() => {
  const auth = { 'x-state-token': TOKEN };
  const refusedWith = async(url, headers = auth) => {
    const c = chatClient(url, headers);

    await until(() => c.closed, 'the refusal');

    return c.opened;
  };

  // A refused upgrade never opens: what it said is the status dev-api reads (below, through dev-api).
  assert.equal(await refusedWith(agentsChatUrl(port, 'p-ws-1'), {}), false, 'no token');
  assert.equal(await refusedWith(agentsChatUrl(port, '..%2Fx')), false, 'not a conversation id');
  assert.equal(await refusedWith(agentsChatUrl(port, 'p-ws-1', { home: '/workspace/../etc' })), false, 'a bad ask');

  const small = await startAgents({ STATE_API_CHAT_MAX: '1' });

  try {
    conversation('p-ws-5', 'uuid-e', [line(1)]);
    const one = chatClient(agentsChatUrl(small.port, 'p-ws-5'));

    await one.first((f) => f.kind === 'read', 'the first');
    const second = new URL(agentsChatUrl(small.port, 'p-ws-5'));
    const answer = await new Promise((resolve) => {
      const req = http.request({
        host:    '127.0.0.1',
        port:    small.port,
        path:    `${ second.pathname }${ second.search }`,
        headers: {
          ...auth, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13',
        },
      });

      req.on('response', (res) => {
        let text = '';

        res.on('data', (c) => {
          text += c;
        });
        res.on('end', () => resolve({ status: res.statusCode, version: res.headers['x-state-api'], body: JSON.parse(text) }));
      });
      req.end();
    });

    assert.deepEqual([answer.status, answer.version, answer.body.error], [429, '3', 'There are already 1 chats followed in the agent pod, the most it holds: this one is read by asking until one closes.']);
    assert.deepEqual((await served(small.port)).chats, { open: 1, max: 1 });

    // A restart tells the open chat to come back.
    small.child.kill('SIGTERM');
    await until(() => one.closed, 'the close');
    assert.equal(one.closed.code, 1012);
  } finally {
    small.child.kill('SIGKILL');
  }
});

// ── dev-api: the pass-through ───────────────────────────────────────────────────────────────

/** agents-api as dev-api meets it in a rollout: 'old' (no upgrade served: its 404), or `{ status, error }`. */
async function fakeAgents(t, answer) {
  const fake = { answer, asked: [] };
  const s = http.createServer((req, res) => {
    res.writeHead(404, { 'content-type': 'application/json', 'x-state-api': String(AGENTS_API_VERSION) });
    res.end(JSON.stringify({ version: AGENTS_API_VERSION, error: 'No such path.' }));
  });
  const upgrade = (req, socket) => {
    fake.asked.push({ url: req.url, token: req.headers['x-state-token'] || '' });
    const text = JSON.stringify({ version: AGENTS_API_VERSION, ok: false, error: fake.answer.error });

    socket.end(`HTTP/1.1 ${ fake.answer.status } X\r\nx-state-api: ${ AGENTS_API_VERSION }\r\ncontent-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\n\r\n${ text }`);
  };

  if (answer !== 'old') {
    s.on('upgrade', upgrade);
  }
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    s.closeAllConnections?.();
    s.close();
  });
  fake.url = `http://127.0.0.1:${ s.address().port }`;

  return fake;
}

/** How the page reaches dev-api: Rancher's proxy and then the apiserver's service proxy. */
const PROXY = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
/**
 * How it has reached a socket since step C5: through ui-aggregator-api's streams, the same route after
 * `proxy`. The rig's front hands an upgrade under it on as the aggregator does (streams.mjs): the route
 * after `proxy`, the ask still in its path; refactor-stepC5.test.mjs has the aggregator itself.
 */
const STREAMS = new RegExp(`^/k8s/clusters/local/apis/${ UI_AGG_GROUP.replace(/\./g, '\\.') }/v1alpha1/namespaces/dev-system/streams/(?:chat|terminal)/proxy(?=/)`);

/** conversations.ts's socket URL builders as they ship, for a page served from `origin`. */
async function pageUrls(origin) {
  const conversations = read('conversations.ts');

  return tsModule([
    `import { isConversationId } from '${ pathToFileURL(path.join(PKG, 'conversation-id.mjs')).href }';`,
    `import { socketAskSegment } from '${ pathToFileURL(path.join(PKG, 'socket-ask.mjs')).href }';`,
    `import { uiAggStreamUrl } from '${ pathToFileURL(path.join(PKG, 'ui-aggregator-stream.mjs')).href }';`,
    `const window = { location: { origin: ${ JSON.stringify(origin) } } };`,
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    // dev-api's base URL as api.ts ships it since step 21 (DEV_API), which conversations.ts imports.
    lineOf(read('api.ts'), 'const PROXIED_API ='),
    "const DEV_SYSTEM_NAMESPACE = 'dev-system';",
    fnOf(read('api.ts'), 'export function devApiOn('),
    lineOf(read('api.ts'), 'export const DEV_API =').replace('DEFAULT_CLUSTER', "'local'"),
    `export ${ fnOf(conversations, 'function conversationPath(') }`,
    fnOf(conversations, 'export function conversationTerminalUrl('),
    fnOf(conversations, 'export function conversationChatUrl('),
    fnOf(conversations, 'function socketPath('),
  ]);
}

/**
 * dev-api's chat and terminal functions as they ship, behind a front server that dispatches upgrades
 * with server.mjs's own patterns, over a supervised client of `url`. An upgrade that comes the page's
 * way, under PROXY, is handed on as the service proxy hands it on: the prefix off, and the query lost
 * with it. `route: false` is a dev-api from before this step, which answers the upgrade with a 404;
 * `drop()` cuts every socket it is passing through; `page` is the page's own URL builders, aimed here.
 */
async function devApiRig(t, { url, onExec = () => {} }) {
  const execs = [];
  const client = agentsApiSupervisor({
    url,
    fetch: () => Promise.reject(new Error('the chat never fetches')),
    exec:  async(verb) => {
      execs.push(verb);
      onExec(verb);

      return { out: `token ${ TOKEN }` };
    },
    dial: (options) => net.connect(options),
    log:  () => {},
  });

  client.held.token = TOKEN;
  // Since multi-user P3.4 a socket goes to its caller's own pod: nobody here has one, so the adopted pod's.
  const pods = serverPods({ client });
  const code = [
    lineOf(server, 'const chatsOpen ='), lineOf(server, 'const chatTally ='), lineOf(server, 'const terminalsOpen ='), lineOf(server, 'const terminalTally ='), pods.code,
    ...['terminalAccept', 'serveChat', 'refuseChat', 'serveTerminal', 'refuseTerminal', 'socketKey', 'refuseSocket', 'passSocket'].map(slice),
  ].join('\n');
  const made = built({
    ...pods.stubs,
    chatSocketAsk,
    chatSocketQuery,
    chatSocketRefusal,
    terminalProtocols,
    terminalAsk,
    terminalRefusal,
    TERMINAL_V4,
    channelFrame,
    socketAskParams,
    handshakeResponse,
    encodeFrame,
    closeFrame,
    OP_TEXT,
    agentsApiReason,
    agentsApiLacking,
    crypto,
  }, code, ['serveChat', 'serveTerminal', 'chatsOpen', 'chatTally']);
  const chatRoute = convRoute(/const wantsChat = convRoute\('([^']*)'\)\.exec\(url\.pathname\);/.exec(server)[1]);
  const terminalRoute = convRoute(/const wantsTerminal = convRoute\('([^']*)'\)\.exec\(url\.pathname\);/.exec(server)[1]);
  const sockets = new Set();
  const rig = {
    ...made, execs, client, route: true, upgrades: 0, proxied: 0, aggregated: 0,
  };
  // A plain GET of a socket's path under the aggregator is its 426 (the page's probe after a refused
  // open, ui-aggregator-stream.mjs): the aggregator is there.
  const front = http.createServer((req, res) => {
    res.writeHead(STREAMS.test(req.url) ? 426 : 404);
    res.end();
  });

  front.on('upgrade', (req, socket, head) => {
    let asked = req.url;

    if (asked.startsWith(PROXY)) {
      asked = asked.slice(PROXY.length).replace(/\?.*$/, '');
      rig.proxied++;
    } else if (STREAMS.test(asked)) {
      asked = asked.replace(STREAMS, '');
      rig.aggregated++;
    }
    const at = new URL(asked, 'http://dev-api');
    const chat = chatRoute.exec(at.pathname);
    const terminal = terminalRoute.exec(at.pathname);

    rig.upgrades++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    if (chat && rig.route) {
      made.serveChat(req, socket, head, chat[1], at, chat[2]).catch(() => socket.destroy());
    } else if (terminal && rig.route) {
      made.serveTerminal(req, socket, head, terminal[1], at, terminal[2]).catch(() => socket.destroy());
    } else {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    }
  });
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    front.closeAllConnections?.();
    front.close();
  });
  rig.url = (p) => `ws://127.0.0.1:${ front.address().port }${ p }`;
  rig.page = await pageUrls(`http://127.0.0.1:${ front.address().port }`);
  rig.drop = () => {
    for (const socket of sockets) {
      socket.destroy();
    }
  };

  return rig;
}

const chatAsk = (over = {}) => chatSocketQuery({
  off: 0, soff: 0, sub: '', proj: PROJ, home, cli: 'claude', ...over,
});
/** A chat's socket asked for with a query, straight to dev-api: a direct caller's, which dev-api still reads. */
const devChatUrl = (rig, id, over = {}) => rig.url(`/conversations/${ id }/chat?${ chatAsk(over) }`);

test('dev-api: the push passed through to agents-api as it is, the ask rebuilt and the token added, both ways', async(t) => {
  const file = conversation('p-ws-6', 'uuid-f', [line(1)]);
  const rig = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });
  const page = chatClient(`${ devChatUrl(rig, 'p-ws-6') }&sockId=4`, {});

  assert.equal(framesOf(await page.first((f) => f.kind === 'read', 'the first read')).data, `${ line(1) }\n`);
  fs.appendFileSync(file, `${ line(2) }\n`);
  assert.equal(framesOf(await page.next((f) => f.kind === 'read', 'the next line')).data, `${ line(2) }\n`);
  page.send({ ask: 1 });
  assert.equal((await page.next((f) => f.asked >= 1, 'the answer')).kind, 'same', 'the page\'s frames reach agents-api, masked as they came');
  assert.equal(rig.chatsOpen.size, 1);
  assert.equal(rig.chatTally.opened, 1);
  assert.deepEqual(rig.execs, []);
  page.ws.close();
  await until(() => rig.chatsOpen.size === 0, 'the pair let go');
});

test('dev-api: a refusal is the page\'s socket opened, a `refused` frame and a close code; a bad ask never reaches agents-api', async(t) => {
  const fake = await fakeAgents(t, { status: 429, error: 'There are already 32 chats followed in the agent pod, the most it holds: this one is read by asking until one closes.' });
  const rig = await devApiRig(t, { url: fake.url });
  const page = chatClient(devChatUrl(rig, 'p-ws-1'), {});

  await until(() => page.closed, 'the refusal');
  assert.equal(page.opened, true, 'opened, so the page can be told why');
  assert.equal(page.closed.code, 4429);
  assert.deepEqual(page.frames.map(({ at, ...f }) => f), [{
    kind: 'refused', status: 429, error: fake.answer.error, retryAfterSeconds: 0,
  }]);
  assert.match(fake.asked[0].url, new RegExp(`^/conversations/chat\\?id=p-ws-1&off=0&soff=0&sub=&proj=${ PROJ }&home=`), 'only what agents-api takes');
  assert.equal(fake.asked[0].token, TOKEN);
  assert.deepEqual(rig.execs, [], 'a refusal of the service\'s own is not a service to replace');

  const bad = chatClient(devChatUrl(rig, 'p-ws-1', { cli: 'bash' }), {});

  await until(() => bad.closed, 'the refusal');
  assert.equal(bad.closed.code, 4400);
  assert.equal(chatSocketRetry({ refused: bad.frames[0] }), -1, 'which the page does not ask for again');
  assert.equal(fake.asked.length, 1);
  assert.equal(rig.chatTally.refused, 2);
});

test('rollout: an agents-api from before the route is replaced once, and its refusal until then says when to ask again', async(t) => {
  const fake = await fakeAgents(t, 'old');
  const rig = await devApiRig(t, { url: fake.url });
  const page = chatClient(devChatUrl(rig, 'p-ws-1'), {});

  await until(() => page.closed, 'the refusal');
  assert.equal(page.closed.code, 4404);
  assert.equal(page.frames[0].retryAfterSeconds, 5);
  assert.deepEqual(rig.execs, ['restart'], 'the 404 of this version: replaced once, as for any route it lacks');

  // The replacement, which serves it: the next ask goes through.
  const through = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });

  conversation('p-ws-7', 'uuid-g', [line(1)]);
  const again = chatClient(devChatUrl(through, 'p-ws-7'), {});

  await again.first((f) => f.kind === 'read', 'the read');
  again.ws.close();
});

test('dev-api: through the proxy a chat\'s ask arrives in the path; a query still works straight to dev-api, and is what the proxy loses', async(t) => {
  const file = conversation('p-ws-8', 'uuid-h', [line(1)]);
  const rig = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });
  // The service proxy's road (the fallback since C5), which is the one that loses a query.
  const page = chatClient(rig.page.conversationChatUrl('p-ws-8', chatAsk({ off: Buffer.byteLength(`${ line(1) }\n`) }), 'dev-api'), {});

  await page.first((f) => f.kind === 'read', 'the first read');
  assert.equal(rig.proxied, 1, 'it came the page\'s way, and the query would have been dropped');
  assert.equal(page.frames[0].off, Buffer.byteLength(`${ line(1) }\n`), 'from the offset in the path');
  fs.appendFileSync(file, `${ line(2) }\n`);
  assert.equal(framesOf(await page.next((f) => f.kind === 'read', 'line 2')).data, `${ line(2) }\n`);
  page.ws.close();

  // Straight to dev-api, the query form is read as it always was.
  const direct = chatClient(devChatUrl(rig, 'p-ws-8'), {});

  assert.equal(framesOf(await direct.first((f) => f.kind === 'read', 'the read')).data, `${ line(1) }\n${ line(2) }\n`);
  direct.ws.close();

  // What 0.3.775's page met: the query form through the proxy arrives with no query at all.
  const old = chatClient(`ws://127.0.0.1:${ new URL(rig.url('/')).port }${ PROXY }/conversations/p-ws-8/chat?${ chatAsk() }`, {});

  await until(() => old.closed, 'the refusal');
  assert.deepEqual([old.closed.code, old.frames[0].error], [4400, 'Bad proj.']);

  // A last segment that is not an ask is a bad ask, said as one.
  const bad = chatClient(rig.url('/conversations/p-ws-8/chat/YR'), {});

  await until(() => bad.closed, 'the refusal');
  assert.deepEqual([bad.closed.code, bad.frames[0].error], [4400, 'The ask in the path is not one.']);
});

/** agents-api's terminal as dev-api meets it: every upgrade it is asked for, recorded, and answered with a 101. */
async function fakeTerminals(t) {
  const fake = { asked: [], sockets: [] };
  const sha1 = (s) => crypto.createHash('sha1').update(s).digest('base64');
  const s = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });

  s.on('upgrade', (req, socket) => {
    fake.asked.push(req.url);
    fake.sockets.push(socket);
    socket.on('error', () => {});
    socket.write(handshakeResponse(req.headers['sec-websocket-key'], sha1, { 'Sec-WebSocket-Protocol': terminalProtocols(req.headers['sec-websocket-protocol'])[0], 'X-State-Api': '3' }));
  });
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const socket of fake.sockets) {
      socket.destroy();
    }
    s.closeAllConnections?.();
    s.close();
  });
  fake.url = `http://127.0.0.1:${ s.address().port }`;

  return fake;
}

test('dev-api: a terminal\'s mode, cols and rows arrive through the path form, where the query form lost them', async(t) => {
  const fake = await fakeTerminals(t);
  const rig = await devApiRig(t, { url: fake.url });
  const open = async(url) => {
    const ws = new WebSocket(url, { protocols: [TERMINAL_BASE64] });

    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    ws.close();

    return fake.asked.at(-1);
  };

  // The page's builder, under the proxy: the shell at the size it measured.
  assert.equal(await open(rig.page.conversationTerminalUrl('p-ws-1', 'shell', { cols: 120, rows: 40 }, 'dev-api')), '/conversations/terminal?id=p-ws-1&mode=shell&cols=120&rows=40');
  // And on the aggregator's road (C5's default), the same route after its base, the same ask.
  assert.equal(await open(rig.page.conversationTerminalUrl('p-ws-1', 'shell', { cols: 120, rows: 40 })), '/conversations/terminal?id=p-ws-1&mode=shell&cols=120&rows=40');
  assert.equal(rig.aggregated, 1);
  assert.equal(rig.proxied, 1);
  // The query form through the proxy: what every terminal was until now - claude, at 80x24.
  const front = new URL(rig.url('/')).port;

  assert.equal(await open(`ws://127.0.0.1:${ front }${ PROXY }/conversations/p-ws-1/terminal?mode=shell&cols=120&rows=40`), '/conversations/terminal?id=p-ws-1&mode=claude&cols=80&rows=24');
  // Straight to dev-api, the query form is still read.
  assert.equal(await open(rig.url('/conversations/agent-4/terminal?mode=agy&cols=90&rows=30')), '/conversations/terminal?id=agent-4&mode=agy&cols=90&rows=30');
  assert.equal(fake.asked.length, 4);
});

// ── The page ────────────────────────────────────────────────────────────────────────────────

test('the page: the push\'s URL is dev-api\'s route, through the aggregator or the service proxy, with the ask in its path, and its call counter names the socket', async() => {
  const mod = await pageUrls('https://rancher.example');
  const query = chatSocketQuery({
    off: 5, soff: 0, sub: '', proj: PROJ, home: '/workspace/.home', cli: 'claude',
  });
  const url = mod.conversationChatUrl('p-ws-1', query, 'dev-api');

  // The ask is the last segment, since an upgrade's query does not reach dev-api through the proxy.
  assert.equal(url, `wss://rancher.example${ PROXY }/conversations/p-ws-1/chat/${ socketAskSegment(query) }`);
  // Since C5 the aggregator's road is the default, with the same route after its base.
  assert.equal(mod.conversationChatUrl('p-ws-1', query), `wss://rancher.example/k8s/clusters/local/apis/${ UI_AGG_GROUP }/v1alpha1/namespaces/dev-system/streams/chat/proxy/conversations/p-ws-1/chat/${ socketAskSegment(query) }`);
  assert.doesNotMatch(url, /\?/);
  assert.equal(socketAskOf(url.split('/').pop()).toString(), query);
  assert.ok(url.length < 400, `${ url.length } characters`);
  assert.throws(() => mod.conversationChatUrl('../x', query), /is not a conversation id/);

  const { socketKind } = await tsModule([`export ${ fnOf(read('page-calls.ts'), 'function socketKind(') }`]);

  assert.equal(socketKind(url), 'dev-api chat');
  assert.equal(socketKind(mod.conversationTerminalUrl('p-ws-1', 'shell', { cols: 80, rows: 24 }, 'dev-api')), 'dev-api terminal');
  assert.equal(socketKind(mod.conversationChatUrl('p-ws-1', query)), 'ui-aggregator-api chat');
  assert.equal(socketKind(mod.conversationTerminalUrl('p-ws-1', 'shell', { cols: 80, rows: 24 })), 'ui-aggregator-api terminal');
  assert.equal(socketKind(`wss://h${ PROXY }/conversations/p-ws-1/chat?${ query }`), 'dev-api chat', 'and the query form a page from before this sends');
  assert.equal(socketKind(`wss://h${ PROXY }/events`), 'dev-api events');
});

/**
 * The chat's reading as it ships, out of useConversation: its push, its read by asking, its fold and
 * its derivation, over refs that are plain boxes. The read by asking is agents-api's `/chat`, asked
 * as dev-api asks it, and counted (`asks`); every socket the page opens is counted (`urls`).
 */
async function pageRig({ devApi, id, hidden = false }) {
  const rig = {
    asks: [], urls: [], document: { hidden }, id,
  };

  globalThis.stepA5cPage = rig;
  rig.readChat = async(at, nonce) => {
    rig.asks.push({ off: at.off, at: Date.now() });
    const q = new URLSearchParams({
      id: at.id, off: String(at.off), sub: at.sub, soff: String(at.soff), n: nonce, proj: at.projKey, home: at.home, cli: at.cli,
    });
    const answer = await (await fetch(`http://127.0.0.1:${ port }/chat?${ q }`, { headers: { 'x-state-token': TOKEN } })).json();

    return answer.text;
  };
  // The page's own builder, so the push goes the way it does live: under the proxy, which drops a query.
  rig.chatUrl = (conversation, query, road) => {
    rig.urls.push(query);

    return devApi.page.conversationChatUrl(conversation, query, road);
  };
  rig.notes = [];
  rig.front = devApi.url('').replace(/^ws/, 'http');
  const push = chatSource.slice(chatSource.indexOf('  const pushed = ref(false);'), chatSource.indexOf('  /* ── Lifecycle'));
  const at = (file) => pathToFileURL(path.join(PKG, file)).href;
  const mod = await tsModule([
    `import { readFrames, readSpan, isFramed, frameNonce } from '${ at('chat-frames.mjs') }';`,
    `import { chatSocketQuery, chatSocketRetry, CHAT_SOCKET_OPEN_MS, CHAT_SOCKET_SILENCE_MS } from '${ at('chat-socket.mjs') }';`,
    `import { wasStable } from '${ at('events-retry.mjs') }';`,
    `import { uiAggStreamProbe as probe } from '${ at('ui-aggregator-stream.mjs') }';`,
    `import { deriveState, parseEntries, noModelEvidence } from '${ at('chat-state.mjs') }';`,
    `import { settlePicked } from '${ at('chat-model.mjs') }';`,
    `import { agyPhase, agyTailText } from '${ at('agent-clis.mjs') }';`,
    `import { keptMessages } from '${ at('chat-state.mjs') }';`,
    `import { chatTroubleNone, chatTroubleFailed, chatTroubleDue, chatTroubleLine } from '${ at('chat-quiet.mjs') }';`,
    `import { chatCacheKey, chatCacheSnapshot, chatCacheJoins, chatCacheFits, chatCacheHeld, chatCacheHold, chatCacheLetGo, chatCacheStore } from '${ at('chat-cache.mjs') }';`,
    'type ChatToolCall = any;',
    'const rig = (globalThis as any).stepA5cPage;',
    'const ref = (value: any) => ({ value });',
    'const watch = () => {};',
    'const canForceSend = ref(false); const forcing = ref(false);',
    'const document = rig.document;',
    lineOf(chatSource, 'const POLL_MS'),
    lineOf(chatSource, 'const PUSH_ASK_MS'),
    // What this browser kept (chat-cache.mjs): no IndexedDB here, and nobody whose it would be, so nothing kept or found.
    ...['const KEPT = ', 'const KEPT_OWNER_WAIT_MS', 'const KEPT_LOOK_WAIT_MS', 'const KEPT_SAVE_MS', '  const stale = ', '  let trouble = ', '  const fromCache = '].map((l) => lineOf(chatSource, l)),
    'const currentOwner = async() => \'\';',
    'const enabled = ref(true); const inAgentPod = ref(true); const endedWhy = ref(\'\'); const paneId = ref(rig.id); const cli = ref(\'claude\');',
    `const workdir = ref('/workspaces/ws/dashboard'); const paneHome = ref(${ JSON.stringify(home) });`,
    'const view = ref(\'main\'); const sub = ref({ offset: 0, lines: [], remainder: \'\', messages: [] });',
    'const offset = ref(0); const historyStart = ref(0); const file = ref(\'\'); const lines = ref([] as string[]); const remainder = ref(\'\');',
    'const messages = ref([] as any[]); const entries = ref([] as any[]); const hook = ref(null); const alive = ref(false); const attached = ref(false);',
    'const paneText = ref(\'\'); const state = ref({ phase: \'absent\', queue: [] } as any); const pane = ref({} as any); const polledAt = ref(\'\');',
    'const clock = ref(Date.now()); const grew = ref(0); const restarted = ref(0); const error = ref(\'\'); const polling = ref(false);',
    'const tails = ref({} as any); const picks = ref({} as any); const picked = ref({ model: null, effort: null } as any);',
    'let seekingModelIn = \'\';',
    'const parseTranscript = (all: string[]) => all.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);',
    'const toolSummary = () => \'\';',
    'const paneFromState = () => ({ busy: false, idle: true, gone: false, dialog: null, status: \'\' });',
    'const withPlanFile = (view: any) => view;',
    'const seekModel = () => {};',
    'const prunePending = () => {};',
    'const clearManager = () => {};',
    'const projectKey = () => rig.proj;',
    'const conversationChatUrl = (conversation: string, query: string, road: string) => rig.chatUrl(conversation, query, road);',
    'const uiAggStreamProbe = (url: string) => probe(url, { fetch: (at: string, init: any) => fetch(`${ rig.front }${ at }`, init) });',
    'const notePageStream = (note: any) => rig.notes.push(note);',
    'const readChat = (at: any, nonce: string) => rig.readChat(at, nonce);',
    ...['  async function poll(', '  async function readByAsking(', '  function hold(', '  function absorb(', '  function derive(', '  function readFailed(', '  function readOk(', '  function sayTrouble('].map((h) => innerFn(chatSource, h)),
    push,
    'export { begin, tick, poll, unfollow, onVisibility, pushed, offset, file, lines, error, restarted, polledAt };',
  ]);

  rig.proj = PROJ;

  return { rig, mod };
}

/** The page's view, as lines: each transcript line it holds, by its number. */
const numbersIn = (mod) => mod.lines.value.map((l) => JSON.parse(l).message.content.replace(/^line (\d+).*$/, '$1')).map(Number);

test('the page: once subscribed an idle chat makes no requests at all, and a line written reaches the view by the push', async(t) => {
  const file = conversation('p-ws-10', 'uuid-p1', [line(1), line(2)]);
  const devApi = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });
  const { rig, mod } = await pageRig({ devApi, id: 'p-ws-10' });
  const before = await served();
  const ticker = setInterval(mod.tick, POLL_MS);

  t.after(() => {
    clearInterval(ticker);
    mod.unfollow();
  });
  mod.begin();
  await until(() => mod.pushed.value && mod.lines.value.length === 2, 'the push');
  assert.deepEqual(numbersIn(mod), [1, 2]);

  const latencies = [];

  for (let n = 3; n <= 7; n++) {
    const at = performance.now();

    fs.appendFileSync(file, `${ line(n) }\n`);
    await until(() => mod.lines.value.length === n, `line ${ n } in the view`);
    latencies.push(Math.round(performance.now() - at));
    await sleep(400);
  }
  latencies.sort((a, b) => a - b);
  // Said, not asserted: a bound on it is a race with whatever else the machine runs. That the push brought them, and
  // no read by asking, is what is asserted below.
  t.diagnostic(`written to drawn, through dev-api: ${ latencies.join(', ') } ms; the poll took up to ${ POLL_MS } ms and a round trip`);

  // Held open and idle for four of the poll's intervals: today's poll would have read four times.
  const asks = rig.asks.length;
  const polled = mod.polledAt.value;

  await sleep(4 * POLL_MS + 200);
  const after = await served();

  assert.equal(rig.asks.length, asks, 'no read by asking');
  assert.equal(asks, 0, 'not even the first: the push brought it');
  assert.equal(rig.urls.length, 1, 'one socket');
  // Since C5 the page's way is ui-aggregator-api's road, the ask still in the path.
  assert.equal(devApi.aggregated, 1, 'opened the page\'s way, through the aggregator: its ask came in the path');
  assert.deepEqual(rig.notes.map((n) => [n.stream, n.path, n.status]), [['chat', 'ui-aggregator-api', 101]], 'and noted for window.__devCalls.streams()');
  assert.equal(devApi.chatTally.opened, 1, 'one through dev-api');
  assert.equal((after.served['/chat'] || 0) - (before.served['/chat'] || 0), 0, 'agents-api answered no /chat');
  assert.equal(after.served['WS /conversations/chat'] - (before.served['WS /conversations/chat'] || 0), 1);
  assert.notEqual(mod.polledAt.value, polled, 'and the view says it is current, on the tick');
  assert.deepEqual(numbersIn(mod), [1, 2, 3, 4, 5, 6, 7], 'each line once');

  // A read asked for over the push: answered there, not by a request.
  await mod.poll();
  assert.equal(rig.asks.length, 0);
});

test('the page: a hidden tab closes its push and does nothing timed; shown again it reopens from its offset and catches up', async(t) => {
  const file = conversation('p-ws-11', 'uuid-p2', [line(1)]);
  const devApi = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });
  const { rig, mod } = await pageRig({ devApi, id: 'p-ws-11' });
  const ticker = setInterval(mod.tick, POLL_MS);

  t.after(() => {
    clearInterval(ticker);
    mod.unfollow();
  });
  mod.begin();
  await until(() => mod.pushed.value && mod.lines.value.length === 1, 'the push');
  fs.appendFileSync(file, `${ line(2) }\n`);
  await until(() => mod.lines.value.length === 2, 'line 2');
  const held = mod.offset.value;

  rig.document.hidden = true;
  mod.onVisibility();
  assert.equal(mod.pushed.value, false);
  await until(() => devApi.chatsOpen.size === 0, 'the socket closed through to agents-api');
  for (let n = 3; n <= 5; n++) {
    fs.appendFileSync(file, `${ line(n) }\n`);
  }
  await sleep(2 * POLL_MS + 200);
  assert.deepEqual([rig.asks.length, rig.urls.length, mod.lines.value.length], [0, 1, 2], 'hidden: no read, no socket, nothing drawn');

  rig.document.hidden = false;
  mod.onVisibility();
  await until(() => mod.lines.value.length === 5, 'caught up');
  assert.deepEqual(numbersIn(mod), [1, 2, 3, 4, 5], 'each line once');
  assert.equal(new URLSearchParams(rig.urls[1]).get('off'), String(held), 'reopened from the offset it held');
  assert.equal(rig.asks.length, 0);
});

test('the page: a push that drops is opened again from the view\'s offset, with nothing missed and nothing twice', async(t) => {
  const file = conversation('p-ws-12', 'uuid-p3', [line(1)]);
  const devApi = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });
  const { rig, mod } = await pageRig({ devApi, id: 'p-ws-12' });
  const ticker = setInterval(mod.tick, POLL_MS);

  t.after(() => {
    clearInterval(ticker);
    mod.unfollow();
  });
  mod.begin();
  await until(() => mod.pushed.value && mod.lines.value.length === 1, 'the push');

  // dev-api rolls: every socket it passed through is cut. Lines are written meanwhile.
  devApi.drop();
  for (let n = 2; n <= 4; n++) {
    fs.appendFileSync(file, `${ line(n) }\n`);
    await sleep(150);
  }
  await until(() => mod.pushed.value && rig.urls.length >= 2, 'the push opened again', 5_000);
  for (let n = 5; n <= 6; n++) {
    fs.appendFileSync(file, `${ line(n) }\n`);
  }
  await until(() => mod.lines.value.length === 6, 'every line', 5_000);
  assert.deepEqual(numbersIn(mod), [1, 2, 3, 4, 5, 6], 'nothing twice and nothing missed, whichever of the read by asking and the push brought each');
});

test('the page: with no push to be had it reads by asking, as before, and opens the push once it can', async(t) => {
  const file = conversation('p-ws-13', 'uuid-p4', [line(1)]);
  const devApi = await devApiRig(t, { url: `http://127.0.0.1:${ port }` });

  // A dev-api from before this step: the upgrade is a 404.
  devApi.route = false;
  const { rig, mod } = await pageRig({ devApi, id: 'p-ws-13' });
  const ticker = setInterval(mod.tick, POLL_MS);

  t.after(() => {
    clearInterval(ticker);
    mod.unfollow();
  });
  mod.begin();
  await until(() => mod.lines.value.length === 1, 'the read by asking');
  fs.appendFileSync(file, `${ line(2) }\n`);
  await until(() => mod.lines.value.length === 2, 'line 2, read by asking');
  // It goes on reading by asking while there is no push (about forty a minute, what the live check measured), and tries
  // the push again meanwhile: waited for, so a loaded run's slower ticks are not a failure.
  await until(() => rig.asks.length >= 3, 'three reads by asking');
  await until(() => rig.urls.length >= 2, 'a second try at the push, backing off');
  assert.equal(mod.pushed.value, false);

  // The new dev-api: the push opens on its next try, and the asking stops.
  devApi.route = true;
  await until(() => mod.pushed.value, 'the push', 20_000);
  const asks = rig.asks.length;

  fs.appendFileSync(file, `${ line(3) }\n`);
  await until(() => mod.lines.value.length === 3, 'line 3, pushed');
  await sleep(2 * POLL_MS + 200);
  assert.equal(rig.asks.length, asks, 'no read by asking once pushed');
  assert.deepEqual(numbersIn(mod), [1, 2, 3]);
});

test('the page: the chat\'s lifecycle closes the push when it stops reading, and the poll is the push\'s fallback, not its replacement', () => {
  const lifecycle = chatSource.slice(chatSource.indexOf('  /* ── Lifecycle'));

  assert.match(lifecycle, /watch\(enabled, \(on\) => \{\n\s+if \(!on\) \{\n\s+unfollow\(\);/);
  assert.match(lifecycle, /timer = setInterval\(tick, POLL_MS\);\n\s+if \(typeof document !== 'undefined'\) \{\n\s+document\.addEventListener\('visibilitychange', onVisibility\);/);
  assert.match(lifecycle, /onBeforeUnmount\(\(\) => \{[\s\S]*?\n\s+leave\(\);\n\s+\}\);/);
  assert.match(lifecycle, /restarted\.value\+\+;\n\s+\/\/ The push was this conversation's: closed, and the next one opened from nothing\.\n\s+unfollow\(\);/);
  // The read by asking is still agents-api's `/chat` through dev-api, and an exec only for a pane elsewhere.
  assert.match(innerFn(chatSource, '  async function readChat('), /podStateText\(`\/chat\?\$\{ new URLSearchParams/);
  assert.match(innerFn(chatSource, '  function tick('), /follow\(\);\n\s+if \(!socket(?: && !isStructuredConversation\(\))?\) \{\n\s+readByAsking\(\);/);
  assert.match(innerFn(chatSource, '  function pushable('), /inAgentPod\.value && enabled\.value && inView\(\)/);
  assert.match(read('components/ChatPane.vue'), /:data-pushed="pushed \? 'yes' : 'no'"/);
});

// ── dev-api's route and the rollout ─────────────────────────────────────────────────────────

test('dev-api: the route, documented, a plain GET of it a 426, counted, and in /system/agents-api', () => {
  assert.match(server, /const wantsChat = convRoute\('\/chat\(\?:\/\(\[A-Za-z0-9_-\]\+\)\)\?'\)\.exec\(url\.pathname\);/);
  assert.match(server, /\} else if \(wantsChat\) \{\n\s+serveChat\(req, socket, head, wantsChat\[1\], url, wantsChat\[2\]\)/);
  // Where the next socket would be added, the warning that its query will not arrive.
  assert.match(server, /But not its query: an upgrade's query string is dropped on that route, so a socket added here takes\n \* what it is asked for in its path \(socket-ask\.mjs\)/);
  for (const name of ['serveChat', 'serveTerminal']) {
    assert.match(slice(name), /const params = socketAskParams\(url, segment\);/, name);
  }
  assert.match(read('dev-api/openapi.mjs'), /'\/conversations\/\{id\}\/chat': \{[\s\S]*?operationId: 'followConversationChat'/);
  assert.match(server, /\['GET', convRoute\('\/chat\(\?:\/\[A-Za-z0-9_-\]\+\)\?'\), async\(\) => \{\n\s+throw failure\(426, /);
  // The caller's own pod's agents-api since multi-user P3.4, and counted open while it is, so that pod is not stopped under it.
  assert.match(slice('serveChat'), /agentsApiUpgrade\(req, `\/conversations\/chat\?id=\$\{ encodeURIComponent\(id\) \}&\$\{ chatSocketQuery\(ask\) \}`, \{ kind: 'chat' \}\)/);
  assert.match(slice('serveChat'), /passSocket\(\{\n\s+socket, head, key, up, person: req\.devPerson, id, open: chatsOpen, tally: chatTally,/);
  assert.match(slice('passSocket'), /socket\.on\('close', personPodStream\(person\)\);/);
  assert.match(slice('passSocket'), /socket\.pipe\(upstream\);\n\s+upstream\.pipe\(socket\);/);
  for (const name of ['serveChat', 'refuseChat', 'refuseSocket', 'passSocket']) {
    assert.doesNotMatch(slice(name), /podExec|decodeFrames/, name);
  }
  assert.match(slice('agentsApiStatus'), /chats: {5}\{ open: chatsOpen\.size, \.\.\.chatTally \}/);
  // The pass-through of `/chat` stays: it is the read a page falls back on.
  assert.match(read('dev-api/agents-api.mjs'), /export const AGENTS_API_PASS_READS = \[[^\]]*'\/chat'/);
});

test('rollout: new paths, not a new version; the seed carries what the push needs, loaded when wanted; nothing the pod template hashes moved', async() => {
  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), 3);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(read('pod-state.ts'))[1]), 3);
  assert.equal(AGENTS_API_VERSION, 3);
  assert.match(service, /\['ws-frame\.mjs', 'chat-socket\.mjs', 'chat-read\.mjs', 'chat-frames\.mjs'\]\.map\(seedModule\)/, 'loaded when wanted');
  assert.doesNotMatch(service, /^import .*(chat-socket|chat-frames)/m);
  // An upgrade to any other path is still terminalUpgrade's 404, which is how dev-api tells an older service.
  assert.match(service, /\(chat \? chatUpgrade\(req, socket, head, url\) : terminalUpgrade\(req, socket, head\)\)/);

  const generated = read('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  for (const [name, file] of [['state-api.mjs', 'seed/agent/state-api.mjs'], ['chat-socket.mjs', 'chat-socket.mjs'], ['chat-frames.mjs', 'chat-frames.mjs'], ['chat-read.mjs', 'chat-read.mjs']]) {
    assert.equal(files[name], await seedCopyOf(name, read(file)), `the seed carries this ${ name }`);
  }
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]/);
  assert.doesNotMatch(read('agent.ts'), /containerPort/);
  for (const hashed of ['seed/agent/boot.sh', 'seed/terminal-tools.sh', 'seed/tmux.conf']) {
    assert.doesNotMatch(read(hashed), /conversations\/chat|chat-socket/, hashed);
  }
  // The frame decoder is the seed's own; nothing here needs decodeFrames or joinFrames from the test.
  assert.equal(typeof decodeFrames, 'function');
  assert.equal(typeof joinFrames, 'function');
  assert.equal(markers('x').pane, '@@PANE-x');
});
