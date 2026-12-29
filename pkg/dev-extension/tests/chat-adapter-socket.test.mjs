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
import { decodeFrames } from '../dev-api/ws-frame.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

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
  for (const file of ['seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/adapter-history.mjs', 'seed/agent/agy-acp-adapter.mjs', 'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-connection.mjs', 'seed/agent/removal-asks.mjs', 'seed/claude-platform-env.mjs']) {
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
    // claude's answer to the start's initialize (claude-stream-adapter.mjs, _answered), once nothing holds it.
    "  if (msg.type === 'control_request' && msg.request?.subtype === 'initialize') {",
    "    const answer = () => (require('node:fs').existsSync(process.env.HOME + '/start-held') ? setTimeout(answer, 20) : send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }));",
    "    answer();",
    "    return;",
    "  }",
    "  if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {",
    "    if (msg.request_id) send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });",
    "    if (held) { held = false; send({ type: 'result', subtype: 'interrupted', session_id: 'claude-sess-1' }); }",
    '    return;',
    '  }',
    // As claude does with --replay-user-messages: the message said back once it has read it.
    "  if (msg.type === 'user' && process.argv.includes('--replay-user-messages')) send({ ...msg, isReplay: true });",
    "  const text = msg?.message?.content?.[0]?.text || msg?.message?.content || '';",
    "  if (String(text).includes('HOLD_TURN')) { held = true; return; }",
    "  if (String(text).includes('DUMP_ENV')) {",
    "    const dump = JSON.stringify({ argv: process.argv.slice(2), k8sHost: process.env.KUBERNETES_SERVICE_HOST ?? null, k8sPort: process.env.KUBERNETES_SERVICE_PORT ?? null, shellPrefix: process.env.CLAUDE_CODE_SHELL_PREFIX ?? null, afk: process.env.CLAUDE_AFK_TIMEOUT_MS ?? null, mcSession: process.env.MC_SESSION ?? null });",
    "    send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: dump } } });",
    "    send({ type: 'result', subtype: 'success', session_id: 'claude-sess-1', result: dump });",
    "    return;",
    "  }",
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
  // The panes: a file each in `panes`. `rest` ends one, as sessions.sh does.
  fs.mkdirSync(path.join(tmp, 'panes'));
  writeFile(path.join(home, '.local/bin/tmux'), [
    '#!/bin/sh',
    `echo "$*" >> "${ tmp }/tmux.log"`,
    `[ -e "${ tmp }/no-answer" ] && exit 2`,
    `[ "$1" = display-message ] && exec cat "${ tmp }/panes/$(echo "$4" | sed 's/^=mc-//; s/:$//')"`,
    `[ "$1" = has-session ] && [ -e "${ tmp }/panes/\${3#=mc-}" ]`,
  ].join('\n'), 0o755);
  writeFile(path.join(seed, 'sessions.sh'), `#!/bin/sh\n[ "$1" = rest ] && [ ! -e "${ tmp }/stays" ] && rm -f "${ tmp }/panes/$2"\necho OK\n`, 0o755);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), TOKEN, 0o600);

  port = await freePort();
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      AGY_BIN:              fakeAgy,
      CLAUDE_BIN:           fakeClaude,
      PATH:                 `${ path.join(home, '.local/bin') }:${ process.env.PATH }`,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT:    w,
      STATE_API_WORKSPACES:    path.join(tmp, 'workspaces'),
      STATE_API_PROC:          path.join(tmp, 'proc'),
      STATE_API_TERMINAL_STOP_MS: '1000',
      KUBERNETES_SERVICE_HOST: '10.43.0.1',
      KUBERNETES_SERVICE_PORT: '443',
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

test('state-api.mjs: a page that takes nothing for a while is sent the newest state once it does, not every one it missed', async() => {
  const id = 'agent-90';
  const quick = chatClient(chatUrl(id, { cli: 'claude', adapter: 'stream-json' }));

  await quick.first((f) => f.kind === 'adapter_state', 'the chat');
  const url = new URL(chatUrl(id, { cli: 'claude', adapter: 'stream-json' }));
  const slow = net.connect({ port, host: '127.0.0.1' });
  const frames = [];
  let held = null;

  slow.write(`GET ${ url.pathname }${ url.search } HTTP/1.1\r\nhost: x\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-version: 13\r\nsec-websocket-key: ${ 'A'.repeat(22) }==\r\nx-state-token: ${ TOKEN }\r\n\r\n`);
  slow.on('data', (chunk) => {
    // What follows the 101, which comes in one piece.
    const read = decodeFrames(held ? Buffer.concat([held, chunk]) : chunk.subarray(chunk.indexOf('\r\n\r\n') + 4));

    held = read.rest;
    frames.push(...read.frames.map((f) => JSON.parse(f.payload.toString('utf8'))));
  });
  const states = (list) => list.filter((f) => f.kind === 'adapter_state');

  await until(() => states(frames).length, 'the slow page\'s first state');
  slow.pause();
  for (let i = 0; i < 10; i++) {
    quick.send({ cmd: 'send_turn', cmdId: `big-${ i }`, text: `${ i } ${ 'x'.repeat(300_000) }` });
    await quick.first((f) => f.kind === 'adapter_event' && f.event.type === 'turn_end' && quick.frames.filter((g) => g.event?.type === 'turn_end').length === i + 1, `turn ${ i }`);
  }
  slow.resume();
  await until(() => states(frames).at(-1)?.state.turns?.length === 20, 'the newest state');
  assert.equal(states(frames).at(-1).state.phase, 'idle');
  assert.ok(states(frames).length < states(quick.frames).length / 2, `${ states(frames).length } of ${ states(quick.frames).length }`);
  slow.destroy();
  quick.ws.close();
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

test('state-api.mjs: a tab opened while a new chat\'s agent starts has that chat, not its terminal', async(t) => {
  const id = 'agent-91';
  const held = path.join(home, 'start-held');
  const kept = (what) => path.join(w, 'sessions', `${ id }.${ what }`);

  writeFile(held, '');
  t.after(() => fs.rmSync(held, { force: true }));
  const one = chatClient(chatUrl(id, { adapter: 'stream-json', cli: 'claude' }));

  await until(() => fs.existsSync(kept('id')), 'the session\'s id, which claude says before it is up');
  const other = chatClient(chatUrl(id, { adapter: 'stream-json', cli: 'claude' }));
  const said = await other.first(() => true, 'its first frame');

  assert.deepEqual([said.kind, said.state?.waking], ['adapter_state', true], JSON.stringify(said).slice(0, 300));
  assert.equal(fs.readFileSync(kept('adapter'), 'utf8'), 'stream-json\n', 'an agents-api that ended now would leave a chat, too');
  fs.rmSync(held);
  await other.first((f) => f.kind === 'adapter_state' && f.state.phase === 'idle' && !f.state.waking, 'the chat, once it is up');
  [one, other].forEach((chat) => chat.ws.close());
});

test('state-api.mjs: a chat whose terminal runs is given no second agent, by any tab, message or start, until it is brought back to Chat', async() => {
  const id = 'agent-9';
  const pane = path.join(tmp, 'panes', id);
  const registry = path.join(w, 'sessions/.structured-active.json');
  const agent = () => fs.existsSync(registry) && !!JSON.parse(fs.readFileSync(registry, 'utf8')).sessions[id];
  const post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
      method: 'POST', headers: { 'x-state-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ id, ...body }),
    });

    return res.json();
  };
  const open = async() => {
    const chat = chatClient(chatUrl(id, { adapter: 'stream-json', cli: 'claude' }));
    const first = await chat.first((f) => ['adapter_state', 'error'].includes(f.kind), 'the first state');

    return { chat, first };
  };

  fs.mkdirSync(path.join(w, 'sessions', id), { recursive: true });
  const { chat: one, first } = await open();
  const { chat: other } = await open();

  assert.equal(first.state.phase, 'idle');
  await until(agent, 'the chat\'s agent');
  // One tab goes to the terminal, whose pane starts.
  one.send({ cmd: 'handoff_to_tmux', cmdId: 'h1' });
  await one.first((f) => f.kind === 'adapter_ack' && f.cmdId === 'h1', 'the handoff');
  writeFile(pane, '4100\n');

  // The other tab's message is refused in words a person reads, and so is its warm, with the chat at rest and not waking.
  other.send({ cmd: 'send_turn', cmdId: 's1', text: 'from the other tab' });
  const refused = await other.first((f) => f.kind === 'adapter_ack' && f.cmdId === 's1', 'the refusal');

  // The page goes by the code, and has its own words; an older one draws these.
  assert.deepEqual([refused.ok, refused.code, refused.error], [false, 'in-terminal', 'Not sent. This chat\'s agent is running in the terminal.']);
  const said = other.frames[other.frames.indexOf(refused) - 1];

  assert.deepEqual([said.kind, said.state?.resting, said.state?.terminal], ['adapter_state', true, true], 'its state before the ack: it has not heard of the terminal');
  other.send({ cmd: 'warm', cmdId: 'w1' });
  const cold = await other.first((f) => f.kind === 'adapter_ack' && f.cmdId === 'w1', 'the refused warm');

  assert.deepEqual([cold.ok, cold.code], [false, 'in-terminal']);
  const last = other.frames.findLast((f) => f.kind === 'adapter_state').state;

  assert.deepEqual([last.resting, !!last.waking, last.terminal], [true, false, true]);

  // A tab opened now shows the chat and starts nothing.
  const { chat: late, first: opened } = await open();

  // It says that the terminal is why, and is a structured chat's still: a page from before `terminal` reads no pane.
  assert.deepEqual([opened.state?.resting, opened.state?.terminal, opened.state?.adapter, opened.state?.phase], [true, true, 'stream-json', 'gone'], JSON.stringify(opened));
  assert.equal(agent(), false);

  // A message by HTTP goes to the pane, and a start leaves the pane as it is.
  await post('/conversations/type', { text: 'typed' });
  assert.match(fs.readFileSync(path.join(tmp, 'tmux.log'), 'utf8'), /^(?!has-session).*=mc-agent-9:/m, 'typed into the pane');
  assert.equal((await post('/conversations/start', { adapter: 'stream-json' })).adapter, 'tmux');
  assert.equal(agent(), false);

  // Back to Chat: the terminal is stopped, and the chat's own agent answers in every tab.
  late.send({ cmd: 'handoff_to_adapter', cmdId: 'h2', adapter: 'stream-json' });
  assert.equal((await late.first((f) => f.kind === 'adapter_ack' && f.cmdId === 'h2', 'the way back')).ok, true);
  assert.equal(fs.existsSync(pane), false);
  other.send({ cmd: 'send_turn', cmdId: 's2', text: 'again' });
  assert.equal((await other.first((f) => f.kind === 'adapter_ack' && f.cmdId === 's2', 'the message')).ok, true);
  assert.equal(agent(), true);

  // One put to rest, with no terminal, does not say so.
  assert.equal((await post('/conversations/rest', {})).ok, true);
  const { chat: rested, first: atRest } = await open();

  assert.deepEqual([atRest.state?.resting, 'terminal' in atRest.state], [true, false], JSON.stringify(atRest));
  [one, other, late, rested].forEach((chat) => chat.ws.close());
});

test('state-api.mjs: a chat takes over from its terminal only once that is sure to have stopped', async() => {
  const id = 'agent-11';
  const session = 'session-of-eleven';
  const pane = path.join(tmp, 'panes', id);
  const flag = path.join(w, 'sessions', `${ id }.adapter`);
  const lock = path.join(home, '.gemini/antigravity-cli/presence', `${ session }.lock`);
  // One process of the pane's session, as /proc has it.
  const proc = (pid, name, state = 'S') => writeFile(path.join(tmp, 'proc', String(pid), 'stat'), `${ pid } (${ name }) ${ state } 1 ${ pid } 4200 34816 -1 0\n`);
  const chat = chatClient(chatUrl(id, { adapter: 'stream-json', cli: 'claude' }));
  let asked = 0;
  const tell = async(cmd, extra = {}) => {
    const cmdId = `${ cmd }-${ ++asked }`;

    chat.send({ cmd, cmdId, ...extra });
    const { ok, code } = await chat.first((f) => f.kind === 'adapter_ack' && f.cmdId === cmdId, `${ cmdId }'s ack`);

    return [ok, code];
  };
  const back = () => tell('handoff_to_adapter', { adapter: 'stream-json' });
  const NO = [false, 'terminal-not-stopped'];

  fs.mkdirSync(path.join(w, 'sessions', id), { recursive: true });
  await chat.first((f) => f.kind === 'adapter_state', 'the first state');
  assert.deepEqual(await back(), [true, undefined], 'nothing to stop: the chat has it already');
  await tell('handoff_to_tmux');
  writeFile(flag, 'tmux\n');
  writeFile(pane, '4200\n');
  proc(4200, 'claude-session');
  proc(4201, 'claude');
  proc(4202, 'mcp-server');

  // Its session does not end, though `rest` says ok.
  writeFile(path.join(tmp, 'stays'), '');
  assert.deepEqual(await back(), NO);
  assert.equal(fs.readFileSync(flag, 'utf8'), 'tmux\n', 'the flag is as it was');
  fs.rmSync(path.join(tmp, 'stays'));

  // It ends, and the agent in it does not. Neither a second press nor a message starts one beside it.
  assert.deepEqual(await back(), NO);
  assert.equal(fs.existsSync(pane), false);
  assert.deepEqual(await back(), NO, 'no pane is left to ask');
  proc(4200, 'claude-session', 'Z');
  assert.deepEqual(await back(), NO, 'the pane has ended, and its claude has not');
  assert.deepEqual(await tell('send_turn', { text: 'hello' }), [false, 'in-terminal']);
  fs.rmSync(path.join(tmp, 'proc/4201'), { recursive: true });

  // agy's lock, held by a process: this one.
  writeFile(path.join(w, 'sessions', `${ id }.id`), session);
  writeFile(lock, '');
  const holder = fs.openSync(lock, 'r');

  assert.deepEqual(await back(), NO);
  fs.closeSync(holder);

  // tmux that does not answer: it may run.
  writeFile(path.join(tmp, 'no-answer'), '');
  assert.deepEqual(await back(), NO);
  assert.deepEqual(await tell('warm'), [false, 'in-terminal']);
  fs.rmSync(path.join(tmp, 'no-answer'));
  fs.rmSync(path.join(w, 'sessions', `${ id }.id`));
  assert.equal(fs.readFileSync(flag, 'utf8'), 'tmux\n');

  // All of it over: what the agent left running, and a lock that nobody holds, are in nobody's way.
  assert.deepEqual(await back(), [true, undefined]);
  assert.equal(fs.readFileSync(flag, 'utf8'), 'stream-json\n');
  assert.deepEqual(await tell('send_turn', { text: 'hello' }), [true, undefined]);
  chat.ws.close();
});

test('state-api.mjs: a chat asked back to Chat while its agy holds its own lock goes on with that agy', async() => {
  const id = 'agent-12';

  fs.mkdirSync(path.join(w, 'sessions', id), { recursive: true });
  const chat = chatClient(chatUrl(id, { adapter: 'acp' }));

  await chat.first((f) => f.kind === 'adapter_state', 'the first state');
  // The conversation's session, which is the lock's name.
  writeFile(path.join(w, 'sessions', `${ id }.id`), 'acp-sess-1');
  // The stand-in writes its lock; agy keeps it open too.
  const holder = fs.openSync(path.join(home, '.gemini/antigravity-cli/presence/acp-sess-1.lock'), 'r');

  chat.send({ cmd: 'handoff_to_adapter', cmdId: 'h1', adapter: 'acp' });
  const back = await chat.first((f) => f.kind === 'adapter_ack' && f.cmdId === 'h1', 'the ack');

  fs.closeSync(holder);
  assert.deepEqual([back.ok, back.error], [true, undefined]);
  chat.ws.close();
});

test('state-api.mjs: a terminal just opened counts as running before its pane does', async() => {
  const id = 'agent-10';

  fs.mkdirSync(path.join(w, 'sessions', id), { recursive: true });
  const chat = chatClient(chatUrl(id, { adapter: 'stream-json', cli: 'claude' }));

  await chat.first((f) => f.kind === 'adapter_state', 'the first state');
  // The rig's shell.sh starts no pane at all, so has-session says no throughout.
  writeFile(path.join(seed, 'pty-relay.py'), 'import time\ntime.sleep(30)\n');
  const terminal = new WebSocket(`ws://127.0.0.1:${ port }/conversations/terminal?id=${ id }&mode=claude&cols=80&rows=24`, {
    protocols: ['base64.channel.k8s.io'], headers: { 'x-state-token': TOKEN },
  });

  terminal.onerror = () => {};
  await until(() => terminal.readyState === WebSocket.OPEN, 'the terminal to open');
  chat.send({ cmd: 'send_turn', cmdId: 's1', text: 'meanwhile' });
  assert.equal((await chat.first((f) => f.kind === 'adapter_ack' && f.cmdId === 's1', 'the refusal')).ok, false);
  terminal.close();
  chat.ws.close();
});

test('state-api.mjs: HTTP /conversations/type lazily attaches structured adapter and acks long-running turns promptly', async() => {
  const id = 'agent-6';

  fs.mkdirSync(path.join(w, 'sessions', id), { recursive: true });
  writeFile(path.join(w, 'sessions', `${ id }.adapter`), 'stream-json\n');

  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${ port }/conversations/type`, {
    method:  'POST',
    headers: { 'x-state-token': TOKEN, 'content-type': 'application/json' },
    body:    JSON.stringify({ id, text: 'HOLD_TURN forever' }),
  });
  const elapsed = Date.now() - t0;
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.said, 'SENT');
  assert.ok(elapsed < 2000, `expected SENT once claude has the turn, not at its end, got ${ elapsed }ms`);
});

test('state-api.mjs: structured attach enforces workspace env parity, strips KUBERNETES_SERVICE_*, and respects .launch', async() => {
  // Workspace conversation with explicit .launch (mode: plan)
  const wsId = 'p-demo-1';
  const wsDash = path.join(tmp, 'workspaces', 'demo', 'dashboard');

  fs.mkdirSync(wsDash, { recursive: true });
  fs.mkdirSync(path.join(w, 'sessions', wsId), { recursive: true });
  writeFile(path.join(w, 'sessions', `${ wsId }.adapter`), 'stream-json\n');
  writeFile(path.join(w, 'sessions', `${ wsId }.launch`), 'claude\nclaude-opus-4-6\nhigh\nplan\n');

  const chat = chatClient(chatUrl(wsId, { adapter: 'stream-json', cli: 'claude' }));

  await chat.first((f) => f.kind === 'adapter_state', 'ws adapter_state');
  chat.send({ cmd: 'send_turn', cmdId: 'env-1', text: 'DUMP_ENV' });
  const end = await chat.next((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end', 'env dump turn_end');
  const info = JSON.parse(end.event.text);

  assert.equal(info.k8sHost, null, 'KUBERNETES_SERVICE_HOST must be stripped');
  assert.equal(info.k8sPort, null, 'KUBERNETES_SERVICE_PORT must be stripped');
  assert.equal(info.shellPrefix, '/workspaces/demo/bin/dev-shell');
  assert.equal(info.afk, '86400000');
  assert.equal(info.mcSession, wsId);
  assert.ok(info.argv.includes('--allow-dangerously-skip-permissions'));
  assert.ok(info.argv.includes('--permission-mode') && info.argv[info.argv.indexOf('--permission-mode') + 1] === 'plan');
  assert.equal(info.argv.includes('--dangerously-skip-permissions'), false);
  assert.ok(info.argv.includes('--model') && info.argv[info.argv.indexOf('--model') + 1] === 'claude-opus-4-6');
  assert.ok(info.argv.includes('--effort') && info.argv[info.argv.indexOf('--effort') + 1] === 'high');

  chat.ws.close();
});

test('state-api.mjs: survives SIGTERM restart by preserving .structured-active.json, auto-reattaching active sessions, and honoring explicit rest', async() => {
  const aliveId = 'agent-7';
  const restedId = 'agent-8';

  fs.mkdirSync(path.join(w, 'sessions', aliveId), { recursive: true });
  fs.mkdirSync(path.join(w, 'sessions', restedId), { recursive: true });

  // Pre-seed on-disk transcript for aliveId's ACP session so history hydrates on restart
  const transcriptPath = path.join(home, '.gemini', 'antigravity-cli', 'brain', 'acp-sess-1', '.system_generated', 'logs', 'transcript.jsonl');

  fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
  fs.writeFileSync(transcriptPath, [
    JSON.stringify({ step_index: 1, source: 'USER', type: 'USER_INPUT', content: 'Remember me' }),
    JSON.stringify({ step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', content: 'I remember!' }),
  ].join('\n') + '\n', 'utf8');

  const c1 = chatClient(chatUrl(aliveId, { adapter: 'acp' }));
  const c2 = chatClient(chatUrl(restedId, { adapter: 'acp' }));

  await c1.first((f) => f.kind === 'adapter_state', 'aliveId initial state');
  await c2.first((f) => f.kind === 'adapter_state', 'restedId initial state');

  // Verify both were persisted in .structured-active.json and <id>.id
  const regBefore = await until(() => {
    try {
      const r = JSON.parse(fs.readFileSync(path.join(w, 'sessions', '.structured-active.json'), 'utf8'));

      return r.sessions[aliveId] && r.sessions[restedId] ? r : null;
    } catch {
      return null;
    }
  }, 'both sessions registered in .structured-active.json');

  assert.ok(regBefore.sessions[aliveId], 'aliveId registered');
  assert.ok(regBefore.sessions[restedId], 'restedId registered');
  assert.equal(fs.readFileSync(path.join(w, 'sessions', `${ aliveId }.id`), 'utf8').trim(), 'acp-sess-1');

  // Explicitly rest restedId -> must be removed from .structured-active.json
  const restRes = await fetch(`http://127.0.0.1:${ port }/conversations/rest`, {
    method:  'POST',
    headers: { 'x-state-token': TOKEN, 'content-type': 'application/json' },
    body:    JSON.stringify({ id: restedId }),
  });

  assert.equal(restRes.status, 200);
  c1.ws.close();
  c2.ws.close();

  // Send SIGTERM to state-api.mjs and wait for clean exit
  const exited = new Promise((resolve) => agents.once('exit', resolve));

  agents.kill('SIGTERM');
  await exited;

  // .structured-active.json must STILL contain aliveId (and NOT restedId)
  const regAfterTerm = JSON.parse(fs.readFileSync(path.join(w, 'sessions', '.structured-active.json'), 'utf8'));

  assert.ok(regAfterTerm.sessions[aliveId], 'aliveId preserved across SIGTERM');
  assert.equal(regAfterTerm.sessions[restedId], undefined, 'restedId removed on explicit rest');

  // Restart state-api.mjs against the exact same workspace
  const fakeAgy = path.join(home, '.local/bin/agy');
  const fakeClaude = path.join(home, '.local/bin/claude');

  agents = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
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
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'restarted agents-api to listen');

  // aliveId must report alive=true immediately via startup auto-reattach without clicking Open
  await until(async() => {
    const r = await fetch(`http://127.0.0.1:${ port }/conversations/pane?id=${ aliveId }`, {
      headers: { 'x-state-token': TOKEN },
    });
    const d = await r.json();

    return d.ok && d.alive === true;
  }, 'aliveId auto-reattached after restart');

  // Connecting a chat socket receives hydrated history (never blank!)
  const c1After = chatClient(chatUrl(aliveId, { adapter: 'acp' }));
  const stateAfter = await c1After.first((f) => f.kind === 'adapter_state', 'aliveId hydrated adapter_state');

  assert.equal(stateAfter.state.sessionId, 'acp-sess-1');
  assert.ok(stateAfter.state.turns.some((t) => t.role === 'user' && t.text === 'Remember me'), `user turn hydrated: got ${ JSON.stringify(stateAfter.state) }`);
  assert.ok(stateAfter.state.turns.some((t) => t.role === 'assistant' && t.text === 'I remember!'), 'assistant turn hydrated');
  c1After.ws.close();
});
