// Phase 2 Wave 1: chat-socket.mjs canonical adapter wire contract + state-api.mjs ProviderAdapter
// integration (WebSocket command dispatch, multi-tab fan-out, HTTP /conversations/type routing,
// and Adapter <-> Tmux hand-off without presence lock collisions).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHAT_SOCKET_ADAPTERS,
  CHAT_SOCKET_COMMANDS,
  CHAT_SOCKET_ADAPTER_FRAMES,
  chatSocketAsk,
  chatSocketQuery,
  chatSocketMessage,
  chatSocketAdapterState,
  chatSocketAdapterEvent,
  chatSocketAdapterAck,
  chatSocketIsAdapterFrame,
} from '../chat-socket.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'b3e9'.repeat(16);
const PROJ = '-workspaces-ws-dashboard';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

async function until(check, what, ms = 6_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = await check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(15);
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

// ── Unit tests: chat-socket.mjs wire contract ────────────────────────────────────────────────

test('chat-socket.mjs: adapter query param is optional, validated, and backwards-compatible', () => {
  assert.deepEqual(CHAT_SOCKET_ADAPTERS, ['tmux', 'acp', 'stream-json']);
  assert.deepEqual(CHAT_SOCKET_ADAPTER_FRAMES, ['adapter_state', 'adapter_event', 'adapter_ack']);

  const legacy = {
    off: 42, soff: 0, sub: '', proj: PROJ, home: '/workspace/.home', cli: 'claude',
  };

  assert.deepEqual(chatSocketAsk(new URLSearchParams(chatSocketQuery(legacy))), legacy);
  assert.equal(chatSocketQuery(legacy).includes('adapter='), false, 'omits adapter when unset');

  for (const adapter of CHAT_SOCKET_ADAPTERS) {
    const withAdapter = { ...legacy, cli: 'agy', adapter };
    const q = chatSocketQuery(withAdapter);

    assert.ok(q.includes(`adapter=${ adapter }`), q);
    assert.deepEqual(chatSocketAsk(new URLSearchParams(q)), withAdapter);
  }

  assert.deepEqual(
    chatSocketAsk(new URLSearchParams(`proj=${ PROJ }&home=/workspace/.home&adapter=invalid`)),
    { bad: 'Bad adapter.' },
  );
});

test('chat-socket.mjs: parses canonical adapter commands and rejects malformed payloads', () => {
  for (const cmd of [
    'send_turn', 'interrupt', 'respond_request', 'respond_input',
    'set_model', 'set_mode', 'handoff_to_tmux', 'handoff_to_adapter', 'set_adapter',
  ]) {
    assert.ok(CHAT_SOCKET_COMMANDS.includes(cmd), cmd);
  }

  assert.deepEqual(
    chatSocketMessage(JSON.stringify({ cmd: 'send_turn', cmdId: 'c1', text: 'hello' })),
    { cmd: 'send_turn', cmdId: 'c1', text: 'hello', attachments: [] },
  );
  assert.deepEqual(
    chatSocketMessage(JSON.stringify({ cmd: 'send_turn', id: 'c2', text: 'hi', attachments: [{ type: 'image', data: 'abc' }] })),
    { cmd: 'send_turn', cmdId: 'c2', text: 'hi', attachments: [{ type: 'image', data: 'abc' }] },
  );
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'interrupt', cmdId: 'i1' })), { cmd: 'interrupt', cmdId: 'i1' });
  assert.deepEqual(
    chatSocketMessage(JSON.stringify({ cmd: 'respond_request', requestId: 'req-1', decision: 'allow' })),
    { cmd: 'respond_request', requestId: 'req-1', decision: 'allow' },
  );
  assert.deepEqual(
    chatSocketMessage(JSON.stringify({ cmd: 'respond_input', requestId: 'req-2', answers: { q1: 'Yes' } })),
    { cmd: 'respond_input', requestId: 'req-2', answers: { q1: 'Yes' } },
  );
  assert.deepEqual(
    chatSocketMessage(JSON.stringify({ cmd: 'set_model', model: 'gemini-2.5-pro', effort: 'high' })),
    { cmd: 'set_model', model: 'gemini-2.5-pro', effort: 'high' },
  );
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'set_mode', mode: 'auto' })), { cmd: 'set_mode', mode: 'auto' });
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'handoff_to_tmux' })), { cmd: 'handoff_to_tmux' });
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'handoff_to_adapter', adapter: 'acp' })), { cmd: 'handoff_to_adapter', adapter: 'acp' });
  assert.deepEqual(chatSocketMessage(JSON.stringify({ cmd: 'set_adapter', adapter: 'stream-json' })), { cmd: 'set_adapter', adapter: 'stream-json' });

  for (const bad of [
    '{"cmd":"unknown"}',
    '{"cmd":"send_turn","text":"   "}',
    '{"cmd":"send_turn","text":"ok","attachments":"nope"}',
    '{"cmd":"respond_request","requestId":"","decision":"allow"}',
    '{"cmd":"respond_request","requestId":"r1"}',
    '{"cmd":"respond_input","requestId":"r1"}',
    '{"cmd":"set_model","model":123}',
    '{"cmd":"set_mode","mode":null}',
    '{"cmd":"handoff_to_adapter","adapter":"tmux"}',
    '{"cmd":"set_adapter","adapter":"bogus"}',
  ]) {
    assert.equal(chatSocketMessage(bad), null, bad);
  }

  const stateFrame = chatSocketAdapterState('p-1', { phase: 'idle' });
  const eventFrame = chatSocketAdapterEvent('p-1', { type: 'turn_delta', delta: 'hi' });
  const ackFrame = chatSocketAdapterAck('send_turn', true, { cmdId: 'c1' });

  assert.deepEqual(stateFrame, { kind: 'adapter_state', id: 'p-1', state: { phase: 'idle' } });
  assert.deepEqual(eventFrame, { kind: 'adapter_event', id: 'p-1', event: { type: 'turn_delta', delta: 'hi' } });
  assert.deepEqual(ackFrame, { kind: 'adapter_ack', cmd: 'send_turn', ok: true, cmdId: 'c1' });
  assert.equal(chatSocketIsAdapterFrame(stateFrame), true);
  assert.equal(chatSocketIsAdapterFrame(eventFrame), true);
  assert.equal(chatSocketIsAdapterFrame(ackFrame), true);
  assert.equal(chatSocketIsAdapterFrame({ kind: 'read' }), false);
  assert.equal(chatSocketIsAdapterFrame(null), false);
});

// ── Integration tests: state-api.mjs + ProviderAdapterManager + fake agy acp ─────────────────

/**
 * Fake `agy acp --stdio` server that speaks JSON-RPC 2.0 NDJSON, holds a real presence lock file
 * while running (deleting it on session/close or SIGTERM), echoes turns as streaming deltas, and
 * emits an incoming `session/ask_question` request when prompted with `ASK_ME`.
 */
const FAKE_AGY_ACP = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const home = process.env.HOME || '/tmp';
let sessionId = '';
let lockPath = '';
let pendingQuestion = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

function releaseLock() {
  if (lockPath) {
    try { fs.unlinkSync(lockPath); } catch {}
    lockPath = '';
  }
}

process.on('SIGTERM', () => { releaseLock(); process.exit(0); });
process.on('SIGINT', () => { releaseLock(); process.exit(0); });

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }

  // Response from adapter to our incoming ask_question RPC
  if (msg.id !== undefined && !msg.method && pendingQuestion && String(msg.id) === String(pendingQuestion.rpcId)) {
    const pq = pendingQuestion;
    pendingQuestion = null;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answered: ' + JSON.stringify(msg.result) } },
      },
    });
    send({ jsonrpc: '2.0', id: pq.promptId, result: { stopReason: 'end_turn' } });
    return;
  }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        sessionCapabilities: { resume: {}, close: {}, load: {} },
      },
    });
  } else if (msg.method === 'session/new' || msg.method === 'session/resume' || msg.method === 'session/load') {
    sessionId = msg.params?.sessionId || 'acp-sess-1';
    lockPath = path.join(home, '.gemini', 'antigravity-cli', 'presence', sessionId + '.lock');
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, String(process.pid));
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
  } else if (msg.method === 'session/prompt') {
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    if (text.includes('ASK_ME')) {
      pendingQuestion = { rpcId: 'q-srv-1', promptId: msg.id };
      send({
        jsonrpc: '2.0',
        id: 'q-srv-1',
        method: 'session/ask_question',
        params: {
          sessionId,
          title: 'Pick one',
          questions: [{ id: 'choice', prompt: 'Which?', options: [{ label: 'Alpha' }, { label: 'Beta' }] }],
        },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Echo: ' + text } },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.method === 'session/cancel') {
    if (pendingQuestion) {
      const pq = pendingQuestion;
      pendingQuestion = null;
      send({ jsonrpc: '2.0', id: pq.promptId, result: { stopReason: 'cancelled' } });
    }
    if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  } else if (msg.method === 'session/close') {
    releaseLock();
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    setTimeout(() => process.exit(0), 20);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
`;

let tmp;
let seed;
let w;
let home;
let agents;
let port;
let lockCheckLog;

function chatClient(url, headers = { 'x-state-token': TOKEN }) {
  const ws = new WebSocket(url, { headers });
  const seen = {
    ws, frames: [], closed: null, opened: false,
  };

  ws.onopen = () => {
    seen.opened = true;
  };
  ws.onmessage = (event) => {
    seen.frames.push(JSON.parse(event.data));
  };
  ws.onerror = () => {};
  ws.onclose = (event) => {
    seen.closed = { code: event.code, reason: event.reason };
  };
  seen.send = (value) => ws.send(JSON.stringify(value));
  seen.next = (check, what = 'a frame', ms = 6_000) => {
    const from = seen.frames.length;

    return until(() => seen.frames.slice(from).find(check), what, ms);
  };
  seen.first = (check, what, ms = 6_000) => until(() => seen.frames.find(check), what, ms);

  return seen;
}

const chatUrl = (id, over = {}) => `ws://127.0.0.1:${ port }/conversations/chat?id=${ id }&${ chatSocketQuery({
  off: 0, soff: 0, sub: '', proj: PROJ, home, cli: 'agy', ...over,
}) }`;

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-adapter-sock-'));
  fs.chmodSync(tmp, 0o755);
  seed = path.join(tmp, 'seed');
  w = path.join(tmp, 'workspace');
  home = path.join(w, '.home');
  lockCheckLog = path.join(tmp, 'terminal-lock-check.txt');
  for (const d of [seed, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(home, '.local/bin'), path.join(tmp, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  // Claude Code's structured chat runs only with its connection (claude-stream-connection.mjs, asking claude-platform-env.mjs).
  for (const file of ['seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/agy-acp-adapter.mjs', 'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-connection.mjs', 'seed/claude-platform-env.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  const realClaudeAdapter = path.join(PKG, 'seed/agent/claude-stream-adapter.mjs');

  if (fs.existsSync(realClaudeAdapter)) {
    fs.copyFileSync(realClaudeAdapter, path.join(seed, 'claude-stream-adapter.mjs'));
  } else {
    // Fallback stub when running before Builder A lands claude-stream-adapter.mjs; exercises
    // state-api.mjs's seedImport + ProviderAdapterManager 'stream-json' registration verbatim.
    writeFile(path.join(seed, 'claude-stream-adapter.mjs'), [
      "import { ADAPTER_EVENT_TYPES, ProviderAdapter } from './provider-adapter.mjs';",
      'export class ClaudeStreamAdapter extends ProviderAdapter {',
      "  constructor(opts = {}) { super({ ...opts, adapter: 'stream-json' }); this._busy = false; }",
      "  async startSession() { this.started = true; this.paused = false; this.closed = false; this.updateState({ phase: 'idle', error: '' }); return { sessionId: this.id, state: this.snapshot() }; }",
      '  async sendTurn(text) {',
      '    const turnId = `claude-${ Date.now() }`;',
      "    this._busy = true; this.updateState({ phase: 'working', turnId });",
      '    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_START, { turnId, text });',
      "    if (!String(text).includes('HOLD_TURN')) {",
      "      this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, { turnId, delta: 'Claude: ' + text });",
      "      this.state.turns.push({ id: turnId, role: 'assistant', text: 'Claude: ' + text });",
      "      this._busy = false; this.updateState({ phase: 'idle', turnId: null });",
      '      this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, { turnId });',
      '    }',
      '    return { queued: false, turnId, state: this.snapshot() };',
      '  }',
      "  async interruptTurn() { const was = this._busy; this._busy = false; this.updateState({ phase: 'idle', turnId: null }); return { interrupted: was }; }",
      "  async pause() { this.paused = true; this._busy = false; this.updateState({ phase: 'idle', turnId: null }); }",
      '}',
    ].join('\n'));
  }
  for (const shared of ['chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, path.basename(shared)));
  }
  const fakeAgy = path.join(home, '.local/bin/agy');
  const fakeClaude = path.join(home, '.local/bin/claude');

  writeFile(fakeAgy, FAKE_AGY_ACP, 0o755);
  // The cluster has no choice saved: every Claude Code conversation here is the login.
  writeFile(path.join(home, '.local/bin/kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n", 0o755);
  writeFile(fakeClaude, [
    '#!/usr/bin/env node',
    "const readline = require('node:readline');",
    "const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');",
    "send({ type: 'system', subtype: 'init', session_id: 'claude-sess-1', model: 'claude-sonnet-4' });",
    "let held = false;",
    "process.on('SIGINT', () => { if (held) { held = false; send({ type: 'result', subtype: 'interrupted', session_id: 'claude-sess-1' }); } });",
    'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
    "rl.on('line', (line) => {",
    '  if (!line.trim()) return;',
    '  let msg; try { msg = JSON.parse(line); } catch { return; }',
    "  if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {",
    "    if (msg.request_id) send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });",
    "    if (held) { held = false; send({ type: 'result', subtype: 'interrupted', session_id: 'claude-sess-1' }); }",
    '    return;',
    '  }',
    "  const text = msg?.message?.content?.[0]?.text || msg?.message?.content || '';",
    "  if (String(text).includes('HOLD_TURN')) { held = true; return; }",
    "  send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Claude: ' + text } } });",
    "  send({ type: 'result', subtype: 'success', session_id: 'claude-sess-1', result: 'Claude: ' + text });",
    '});',
  ].join('\n'), 0o755);
  // Fake shell.sh for terminalUpgrade hand-off verification: records whether the presence lock
  // was ALREADY released before tmux/shell.sh started.
  writeFile(path.join(seed, 'shell.sh'), [
    '#!/bin/sh',
    `LOCK="${ home }/.gemini/antigravity-cli/presence/acp-sess-1.lock"`,
    `if [ -e "$LOCK" ]; then echo "LOCK_HELD" > "${ lockCheckLog }"; else echo "LOCK_FREE" > "${ lockCheckLog }"; fi`,
    'sleep 0.2',
  ].join('\n'), 0o755);
  // Minimal pty-relay.py so terminalUpgrade spawns shell.sh in tests without needing real tmux.
  writeFile(path.join(seed, 'pty-relay.py'), [
    'import subprocess, sys',
    'idx = sys.argv.index("--") + 1',
    'subprocess.run(sys.argv[idx:])',
  ].join('\n'), 0o755);
  writeFile(path.join(seed, 'sessions.sh'), '#!/bin/sh\necho OK\n', 0o755);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), TOKEN, 0o600);

  port = await freePort();
  const child = spawn(process.execPath, [path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      AGY_BIN:              fakeAgy,
      CLAUDE_BIN:           fakeClaude,
      PATH:                 `${ path.join(home, '.local/bin') }:${ process.env.PATH }`,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_PROC:       path.join(tmp, 'proc'),
    },
    stdio: 'ignore',
  });

  agents = child;
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
});

after(() => {
  agents?.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('state-api.mjs: ACP chat streams canonical state/events to multiple tabs and dispatches send_turn + respond_input', async() => {
  const id = 'agent-1';
  const tabA = chatClient(chatUrl(id, { adapter: 'acp' }));
  const tabB = chatClient(chatUrl(id, { adapter: 'acp' }));

  const snapA = await tabA.first((f) => f.kind === 'adapter_state', 'Tab A initial adapter_state');
  const snapB = await tabB.first((f) => f.kind === 'adapter_state', 'Tab B initial adapter_state');

  assert.equal(snapA.id, id);
  assert.equal(snapA.state.adapter, 'acp');
  assert.equal(snapA.state.phase, 'idle');
  assert.equal(snapB.state.phase, 'idle');

  // Send a turn from Tab A; both tabs receive streaming delta & turn_end.
  tabA.send({ cmd: 'send_turn', cmdId: 't1', text: 'hello acp' });
  const ack = await tabA.next((f) => f.kind === 'adapter_ack' && f.cmdId === 't1', 'send_turn ack');

  assert.equal(ack.ok, true);
  assert.equal(ack.cmd, 'send_turn');
  const deltaB = await tabB.first((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_delta' && String(f.event.delta || f.event.text || '').includes('Echo: hello acp'), 'Tab B turn_delta');

  assert.ok(deltaB);

  // Ask-question flow: server emits structured requestId, Tab A answers via respond_input, Tab B sees it clear.
  tabA.send({ cmd: 'send_turn', cmdId: 't2', text: 'ASK_ME' });
  const reqEvent = await tabB.first((f) => f.kind === 'adapter_event' && f.event?.type === 'request_open', 'request_open on Tab B');
  const reqId = reqEvent.event.request?.requestId || reqEvent.event.requestId;

  assert.ok(reqId, 'requestId present');

  tabA.send({ cmd: 'respond_input', cmdId: 'r1', requestId: reqId, answers: { choice: 'Alpha' } });
  const rAck = await tabA.next((f) => f.kind === 'adapter_ack' && f.cmdId === 'r1', 'respond_input ack');

  assert.equal(rAck.ok, true);
  const resolvedB = await tabB.first((f) => f.kind === 'adapter_event' && f.event?.type === 'request_resolved', 'request_resolved on Tab B');

  assert.ok(resolvedB);

  // HTTP POST /conversations/type routes directly to active structured adapter.
  const httpRes = await fetch(`http://127.0.0.1:${ port }/conversations/type`, {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-state-token': TOKEN },
    body:    JSON.stringify({ id, text: 'via http type' }),
  });
  const httpBody = await httpRes.json();

  assert.equal(httpRes.status, 200);
  assert.equal(httpBody.said, 'SENT');
  await tabB.first((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_delta' && String(f.event.delta || f.event.text || '').includes('Echo: via http type'), 'HTTP send reached ACP');

  tabA.ws.close();
  tabB.ws.close();
});

test('state-api.mjs: opening Terminal WebSocket hands off active ACP adapter and releases presence lock before tmux starts', async() => {
  const id = 'agent-2';
  const chat = chatClient(chatUrl(id, { adapter: 'acp' }));

  await chat.first((f) => f.kind === 'adapter_state', 'initial adapter_state');
  const lockFile = path.join(home, '.gemini/antigravity-cli/presence/acp-sess-1.lock');

  assert.equal(fs.existsSync(lockFile), true, 'ACP server holds presence lock while active');

  // Opening /conversations/terminal must cleanly hand off the ACP adapter and release the lock
  // BEFORE shell.sh / tmux launches.
  const termWs = new WebSocket(
    `ws://127.0.0.1:${ port }/conversations/terminal?id=${ id }&mode=agy&cols=80&rows=24`,
    { protocols: ['base64.channel.k8s.io'], headers: { 'x-state-token': TOKEN } },
  );

  termWs.onerror = () => {};
  const handoffEv = await chat.first((f) => f.kind === 'adapter_event' && f.event?.type === 'handoff' && f.event.to === 'tmux', 'handoff event to tmux');

  assert.equal(handoffEv.event.from, 'acp');
  await until(() => fs.existsSync(lockCheckLog), 'shell.sh to check presence lock');
  assert.equal(fs.readFileSync(lockCheckLog, 'utf8').trim(), 'LOCK_FREE', 'presence lock was released before tmux started');

  termWs.close();
  chat.ws.close();
});

test('state-api.mjs: set_adapter persists .adapter flag and defaults to tmux when absent', async() => {
  const id = 'agent-3';
  const flagFile = path.join(w, 'sessions', `${ id }.adapter`);

  assert.equal(fs.existsSync(flagFile), false);
  const chat = chatClient(chatUrl(id));

  await until(() => chat.opened, 'tmux socket open');
  chat.send({ cmd: 'set_adapter', cmdId: 's1', adapter: 'acp' });
  const ack = await chat.first((f) => f.kind === 'adapter_ack' && f.cmdId === 's1', 'set_adapter ack');

  assert.equal(ack.ok, true);
  assert.equal(ack.adapter, 'acp');
  assert.equal(fs.readFileSync(flagFile, 'utf8').trim(), 'acp');

  chat.ws.close();
});

test('state-api.mjs: stream-json adapter registration and command dispatch (send_turn, interrupt, handoff_to_tmux)', async() => {
  const id = 'agent-4';
  const chat = chatClient(chatUrl(id, { cli: 'claude', adapter: 'stream-json' }));
  const snap = await chat.first((f) => f.kind === 'adapter_state', 'stream-json initial adapter_state');

  assert.equal(snap.id, id);
  assert.equal(snap.state.adapter, 'stream-json');
  assert.equal(snap.state.phase, 'idle');

  chat.send({ cmd: 'send_turn', cmdId: 'st1', text: 'hello claude' });
  const ack1 = await chat.next((f) => f.kind === 'adapter_ack' && f.cmdId === 'st1', 'stream-json send_turn ack');

  assert.equal(ack1.ok, true);
  const delta = await chat.first(
    (f) => f.kind === 'adapter_event' && f.event?.type === 'turn_delta' && String(f.event.delta || f.event.text || '').includes('Claude: hello claude'),
    'stream-json turn_delta',
  );

  assert.ok(delta);

  // Start a turn that stays open, wait for turn_start, then interrupt it.
  chat.send({ cmd: 'send_turn', cmdId: 'st2', text: 'HOLD_TURN' });
  await chat.next((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_start', 'HOLD_TURN turn_start');
  chat.send({ cmd: 'interrupt', cmdId: 'st-int' });
  const intAck = await chat.next((f) => f.kind === 'adapter_ack' && f.cmdId === 'st-int', 'interrupt ack');

  assert.equal(intAck.ok, true);
  await chat.first((f) => f.kind === 'adapter_ack' && f.cmdId === 'st2', 'HOLD_TURN settled after interrupt');

  // Hand off from stream-json to tmux.
  chat.send({ cmd: 'handoff_to_tmux', cmdId: 'st-ho' });
  const hoAck = await chat.next((f) => f.kind === 'adapter_ack' && f.cmdId === 'st-ho', 'handoff_to_tmux ack');

  assert.equal(hoAck.ok, true);
  assert.equal(hoAck.handedOff, true);
  assert.equal(hoAck.previousMode, 'stream-json');
  const hoEv = await chat.first((f) => f.kind === 'adapter_event' && f.event?.type === 'handoff' && f.event.to === 'tmux', 'stream-json handoff event');

  assert.equal(hoEv.event.from, 'stream-json');

  chat.ws.close();
});

test('state-api.mjs: multi-tab reconnect replays canonical state (seq, turns, activeRequests) with zero duplicate turns', async() => {
  const id = 'agent-5';
  const tabA = chatClient(chatUrl(id, { adapter: 'acp' }));
  const tabB = chatClient(chatUrl(id, { adapter: 'acp' }));

  const initB = await tabB.first((f) => f.kind === 'adapter_state', 'Tab B initial snapshot');
  const seqBefore = initB.state.seq;

  await tabA.first((f) => f.kind === 'adapter_state', 'Tab A initial snapshot');

  // Complete one turn while both tabs are connected.
  tabA.send({ cmd: 'send_turn', cmdId: 'rc1', text: 'first message' });
  await tabA.next((f) => f.kind === 'adapter_ack' && f.cmdId === 'rc1', 'rc1 ack');
  await tabB.first((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end', 'Tab B saw turn_end');

  // Disconnect Tab B, then open a question request on Tab A while Tab B is offline.
  tabB.ws.close();
  await until(() => tabB.closed, 'Tab B closed');

  tabA.send({ cmd: 'send_turn', cmdId: 'rc2', text: 'ASK_ME' });
  const reqEv = await tabA.first((f) => f.kind === 'adapter_event' && f.event?.type === 'request_open', 'request_open on Tab A');
  const reqId = reqEv.event.request?.requestId || reqEv.event.requestId;

  assert.ok(reqId, 'open requestId');

  // Reconnect Tab B: must immediately receive up-to-date canonical state with seq, turns, and activeRequests.
  const tabB2 = chatClient(chatUrl(id, { adapter: 'acp' }));
  const replayed = await tabB2.first((f) => f.kind === 'adapter_state', 'Tab B reconnect snapshot');

  assert.ok(replayed.state.seq > seqBefore, 'replayed seq advanced');
  const userTurns = replayed.state.turns.filter((t) => t.role === 'user' && JSON.stringify(t).includes('first message'));
  const assistantTurns = replayed.state.turns.filter((t) => t.role === 'assistant' && JSON.stringify(t).includes('Echo: first message'));

  assert.equal(userTurns.length, 1, 'user turn appears exactly once (no missed or duplicate turns)');
  assert.equal(assistantTurns.length, 1, 'assistant reply appears exactly once');
  assert.equal(replayed.state.activeRequests.length, 1, 'activeRequests replayed on reconnect');
  assert.equal(replayed.state.activeRequests[0].requestId, reqId);
  assert.equal(replayed.state.dialog?.requestId, reqId);

  // Reconnected Tab B answers the request; both tabs see it resolve cleanly.
  tabB2.send({ cmd: 'respond_input', cmdId: 'rc-ans', requestId: reqId, answers: { choice: 'Beta' } });
  const ansAck = await tabB2.next((f) => f.kind === 'adapter_ack' && f.cmdId === 'rc-ans', 'respond_input ack');

  assert.equal(ansAck.ok, true);
  await tabA.first((f) => f.kind === 'adapter_event' && f.event?.type === 'request_resolved', 'Tab A saw request_resolved');

  tabA.ws.close();
  tabB2.ws.close();
});

test('state-api.mjs: active structured adapter reports alive=true on /conversations/pane even without a tmux pane', async() => {
  const id = 'agent-5';
  const chat = chatClient(chatUrl(id, { adapter: 'acp' }));

  await chat.first((f) => f.kind === 'adapter_state', 'initial adapter_state');

  const paneRes = await fetch(`http://127.0.0.1:${ port }/conversations/pane?id=${ id }`, {
    headers: { 'x-state-token': TOKEN },
  });
  const pane = await paneRes.json();

  assert.equal(paneRes.status, 200);
  assert.equal(pane.ok, true);
  assert.equal(pane.alive, true, 'structured adapter conversation reports alive=true');
  assert.equal(pane.agent, true, 'structured adapter conversation reports agent=true');

  chat.ws.close();
});
