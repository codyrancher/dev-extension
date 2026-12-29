// Chats P1, steps A2 and A4: what a start runs, what becomes of its first message, SENT and a send_turn ack meaning
// the CLI has the turn, and an agy conversation that cannot be reopened stopping rather than starting empty.
//
// agents-api runs for real against a seed of its own: the real sessions.sh pointed at the test's folder, a tmux that
// is never there, and fake `claude` and `agy` named by CLAUDE_BIN and AGY_BIN, so no real CLI, pane or conversation
// is ever reached. The adapters' own hand-off is tested in-process at the end.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { chatSocketQuery } from '../chat-socket.mjs';
import { ProviderAdapterManager, ADAPTER_EVENT_TYPES } from '../seed/agent/provider-adapter.mjs';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { AgyAcpAdapter } from '../seed/agent/agy-acp-adapter.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'd7a2'.repeat(16);
const PROJ = '-workspace-conversations';
// Larger than a pipe holds, so a CLI that does not read leaves its write unfinished until it exits.
const UNREAD = 'FAKE unread '.repeat(75_000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

/** sessions.sh as the pod has it, with its pod's folders moved under the test's own. */
function sessionsShAt(root, seedDir) {
  const real = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8');
  const moved = real
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ root }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seedDir }/sessions.sh`);

  assert.ok(!/\/workspace\//.test(moved.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n')), 'no line of the copy names the pod\'s /workspace');

  return moved;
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

async function until(check, what, ms = 8_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = await check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(20);
  }
}

/**
 * A fake `claude --print --input-format stream-json`. It logs every start and every user line it reads, with what
 * `.queue/<id>` held at that moment, to `<log>/<id>.claude.log`. `<log>/<id>.mode` `deaf` makes one that never
 * reads its stdin, says nothing, and exits after 600 ms; `late` reads nothing for the first 1.5 s it is up. A message
 * with `FAKE exit` in it is answered, and it is gone.
 */
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const id = process.env.MC_SESSION || 'none';
const dir = process.env.FAKE_LOG_DIR;
const log = (o) => fs.appendFileSync(path.join(dir, id + '.claude.log'), JSON.stringify(o) + '\\n');
let mode = 'normal';
try { mode = fs.readFileSync(path.join(dir, id + '.mode'), 'utf8').trim(); } catch {}
log({ spawn: process.argv.slice(2), mode });
if (mode === 'mute') {
  // Exits at its start with its own words, answering nothing, as claude given an option it does not know does.
  process.stderr.write('FAKE claude: cannot start here\\n');
  setTimeout(() => process.exit(1), 50);
} else if (mode === 'deaf') {
  // Up (it answers the start's initialize), then gone before it takes any message.
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
  });
  setTimeout(() => process.exit(0), 600);
} else {
  const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
  const queueFile = path.join(process.env.FAKE_QUEUE_DIR, id);
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    if (mode === 'late' && msg.type === 'control_request') { lines.pause(); setTimeout(() => lines.resume(), 1500); }
    // claude answers the start's initialize (claude-stream-adapter.mjs, _answered) before any message.
    if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') { send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }); return; }
    if (msg.type !== 'user') return;
    let queued = null; try { queued = fs.readFileSync(queueFile, 'utf8'); } catch {}
    const text = (msg.message.content || []).map((b) => b.text || '').join('');
    log({ said: text.length > 200 ? 'long:' + text.length : text, queued: queued === null ? null : queued.length > 200 ? 'long:' + queued.length : queued });
    send({ type: 'system', subtype: 'init', session_id: 'claude-' + id, model: 'fake-model' });
    send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Fake: ' + text.slice(0, 40) } } });
    send({ type: 'result', subtype: 'success', session_id: 'claude-' + id, result: 'Fake' });
    if (text.includes('FAKE exit')) setTimeout(() => process.exit(0), 20);
  });
}
`;

/**
 * A fake \`agy acp --stdio\`, logging every method it is asked to \`<log>/<id>.agy.log\`. \`<log>/<id>.mode\`
 * \`fail-reopen\` makes \`session/resume\` and \`session/load\` fail, as for a session agy no longer has, and \`broken\`
 * one that exits as it starts.
 */
const FAKE_AGY = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const id = process.env.MC_SESSION || 'none';
const dir = process.env.FAKE_LOG_DIR;
const log = (o) => fs.appendFileSync(path.join(dir, id + '.agy.log'), JSON.stringify(o) + '\\n');
let mode = 'normal';
try { mode = fs.readFileSync(path.join(dir, id + '.mode'), 'utf8').trim(); } catch {}
if (mode === 'broken') process.exit(3);
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let sessionId = '';
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (!msg.method) return;
  log({ method: msg.method, sessionId: msg.params?.sessionId || '', hidden: process.env.AGY_CLI_HIDE_ACCOUNT_INFO || '' });
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, sessionCapabilities: { resume: {}, close: {}, load: {} } } });
  } else if ((msg.method === 'session/resume' || msg.method === 'session/load') && mode === 'fail-reopen') {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'Session not found' } });
  } else if (msg.method === 'session/new' && mode === 'fail-new') {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'FAKE internal error' } });
  } else if (msg.method === 'session/new' || msg.method === 'session/resume' || msg.method === 'session/load') {
    sessionId = msg.params?.sessionId || 'acp-new-' + id;
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId } });
  } else if (msg.method === 'session/prompt') {
    const text = (msg.params?.prompt || []).map((b) => b.text || '').join('');
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Echo: ' + text } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    if (text.includes('FAKE exit')) setTimeout(() => process.exit(0), 20);
  } else if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    setTimeout(() => process.exit(0), 20);
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
`;

const SEED_MODULES = [
  'seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/adapter-history.mjs', 'seed/agent/agy-acp-adapter.mjs',
  'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-adapter.mjs', 'seed/agent/removal-asks.mjs', 'seed/agent/claude-stream-connection.mjs',
  'seed/claude-platform-env.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs',
  'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs',
  'dev-api/ws-frame.mjs',
];

let tmp;

/**
 * One agents-api over a folder of its own. `without` leaves seed modules out, as an older or partial seed would.
 * `sessions.sh` is the real one behind a wrapper: `unqueue` waits 300 ms, so a CLI has read its line well before
 * the line is taken off the queue, and with `<tmp>/append-on-unqueue` present it first queues a second message, as
 * a message sent while the first was being handed over would be.
 */
async function startAgents(name, { without = [] } = {}) {
  const root = path.join(tmp, name);
  const seed = path.join(root, 'seed');
  const w = path.join(root, 'agent');
  const home = path.join(w, '.home');
  const logs = path.join(root, 'logs');
  const bin = path.join(root, 'bin');

  for (const d of [seed, logs, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(home, '.local/bin'), path.join(root, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const file of SEED_MODULES.filter((f) => !without.includes(path.basename(f)))) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  write(path.join(seed, 'sessions-real.sh'), sessionsShAt(w, seed));
  write(path.join(seed, 'sessions.sh'), [
    '#!/bin/sh',
    'if [ "$1" = unqueue ]; then',
    '  sleep 0.3',
    `  if [ -f ${ tmp }/append-on-unqueue ]; then rm -f ${ tmp }/append-on-unqueue; printf %s 'FAKE second message' | /bin/sh ${ seed }/sessions-real.sh queue "$2" >/dev/null; fi`,
    'fi',
    `exec /bin/sh ${ seed }/sessions-real.sh "$@"`,
  ].join('\n'));
  write(path.join(seed, 'shell.sh'), `#!/bin/sh\necho "$*" >> ${ logs }/shell.log\n`);
  write(path.join(seed, 'pty-relay.py'), 'import sys\nsys.exit(0)\n');
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  // The cluster has no Claude Code connection saved: every claude here is the login, and asks nothing of a cluster.
  write(path.join(bin, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  write(path.join(home, '.local/bin/claude'), FAKE_CLAUDE);
  write(path.join(home, '.local/bin/agy'), FAKE_AGY);
  write(path.join(root, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(root, 'token'), TOKEN, 0o600);

  const port = await freePort();
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      AGY_BIN:              path.join(home, '.local/bin/agy'),
      CLAUDE_BIN:           path.join(home, '.local/bin/claude'),
      FAKE_LOG_DIR:         logs,
      FAKE_QUEUE_DIR:       path.join(w, '.queue'),
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(root, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_WORKSPACES: path.join(root, 'workspaces'),
      STATE_API_PROC:       path.join(root, 'proc'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const agents = {
    child, port, w, home, logs, stderr: '',
  };

  child.stderr.on('data', (chunk) => {
    agents.stderr += chunk.toString('utf8');
  });
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), `${ name } to listen`);

  agents.post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
    });

    return { status: res.status, body: await res.json() };
  };
  agents.get = async(route) => {
    const res = await fetch(`http://127.0.0.1:${ port }${ route }`, { headers: { 'x-state-token': TOKEN } });

    return { status: res.status, body: await res.json() };
  };
  agents.made = async(body = {}) => {
    const made = await agents.post('/conversations/new', body);

    assert.equal(made.status, 200, JSON.stringify(made.body));

    return made.body.id;
  };
  agents.file = (rel) => {
    try {
      return fs.readFileSync(path.join(w, rel), 'utf8');
    } catch {
      return null;
    }
  };
  agents.log = (id, cli) => {
    try {
      return fs.readFileSync(path.join(logs, `${ id }.${ cli }.log`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  agents.shellRan = (id) => {
    try {
      return fs.readFileSync(path.join(logs, 'shell.log'), 'utf8').split('\n').some((l) => l.split(' ')[0] === id);
    } catch {
      return false;
    }
  };
  agents.chat = (id, over = {}) => {
    const url = `ws://127.0.0.1:${ port }/conversations/chat?id=${ id }&${ chatSocketQuery({
      off: 0, soff: 0, sub: '', proj: PROJ, home, cli: 'claude', adapter: 'stream-json', ...over,
    }) }`;
    const ws = new WebSocket(url, { headers: { 'x-state-token': TOKEN } });
    const seen = { ws, frames: [] };

    ws.onmessage = (event) => seen.frames.push(JSON.parse(event.data));
    ws.onerror = () => {};
    seen.send = (value) => ws.send(JSON.stringify(value));
    seen.find = (check, what, ms) => until(() => seen.frames.find(check), what, ms);

    return seen;
  };

  return agents;
}

let api;
let partial;

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-start-'));
  fs.chmodSync(tmp, 0o755);
  api = await startAgents('full');
  // A seed without Claude Code's connection: agents-api has no stream-json runtime to give.
  partial = await startAgents('partial', { without: ['claude-stream-connection.mjs'] });
});

after(async() => {
  // Gone before their folders are, or a write still running puts part of one back.
  await Promise.all([api, partial].filter((a) => a && a.child.exitCode === null).map((a) => new Promise((resolve) => {
    a.child.on('exit', resolve);
    a.child.kill('SIGKILL');
  })));
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the first chat of a fresh install, before any terminal: the folder it runs in is made, and it starts', async() => {
  const folder = path.join(api.w, 'conversations');

  for (const [adapter, cli] of [['stream-json', 'claude'], ['acp', 'agy']]) {
    fs.rmSync(folder, { recursive: true, force: true });
    const id = await api.made();
    const started = await api.post('/conversations/start', { id, adapter });

    assert.equal(started.status, 200, JSON.stringify(started.body));
    await until(() => api.log(id, cli).length, `its ${ cli } to start`);
    assert.equal(fs.statSync(folder).isDirectory(), true);
  }
  assert.doesNotMatch(api.stderr, /ENOENT/);
});

/* ── The adapter rule ─────────────────────────────────────────────────────────────────────────── */

test('a conversation with no flag that has never run takes the runtime it is started with', async() => {
  const id = await api.made();

  assert.equal(api.file(`sessions/${ id }.adapter`), null);
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.adapter, 'stream-json');
  assert.equal(started.body.first, 'none');
  assert.equal(started.body.fallback, undefined);
  assert.equal(api.file(`sessions/${ id }.adapter`), 'stream-json\n');
  await until(() => api.log(id, 'claude')[0]?.mode === 'normal', 'the stream-json claude to start');
  assert.equal(api.shellRan(id), false, 'no pane');
});

test('one that has run in a pane stays in the terminal, and the ask is logged as ignored', async() => {
  const id = await api.made();

  write(path.join(api.w, '.panes', id), `${ id }\n/workspace/conversations\n/workspace/.home\nstart\n\nclaude\n`, 0o644);
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.deepEqual([started.body.adapter, started.body.first, started.body.fallback], ['tmux', 'none', undefined]);
  assert.notEqual(api.file(`sessions/${ id }.adapter`), 'stream-json\n');
  assert.equal(api.shellRan(id), true, 'its pane was started');
  assert.deepEqual(api.log(id, 'claude'), [], 'no structured claude');
  assert.match(api.stderr, new RegExp(`start ${ id }: asked for stream-json, which is ignored: it has run in the terminal`));
});

test('so does one that has only a session id', async() => {
  const id = await api.made();

  write(path.join(api.w, 'sessions', `${ id }.id`), 'fake-session-1\n', 0o644);
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.adapter, 'tmux');
  assert.notEqual(api.file(`sessions/${ id }.adapter`), 'stream-json\n');
  assert.equal(api.shellRan(id), true);
  assert.deepEqual(api.log(id, 'claude'), []);
});

test('one started with no runtime is the terminal\'s; one started with tmux is flagged so', async() => {
  const id = await api.made();
  const started = await api.post('/conversations/start', { id });

  assert.equal(started.status, 200);
  assert.equal(started.body.adapter, 'tmux');
  assert.equal(api.shellRan(id), true);
  assert.equal(api.file(`sessions/${ id }.adapter`), null);

  const asked = await api.made();

  assert.equal((await api.post('/conversations/start', { id: asked, adapter: 'tmux' })).body.adapter, 'tmux');
  assert.equal(api.file(`sessions/${ asked }.adapter`), 'tmux\n');
});

test('one whose runtime does not start keeps the runtime it was started with', async() => {
  const id = await api.made();

  write(path.join(api.logs, `${ id }.mode`), 'broken', 0o644);
  const started = await api.post('/conversations/start', { id, adapter: 'acp' });

  assert.equal(started.status, 500, JSON.stringify(started.body));
  assert.equal(started.body.adapter, 'acp');
  assert.equal(started.body.first, 'none');
  assert.equal(started.body.code, 'start-failed');
  assert.equal(api.file(`sessions/${ id }.adapter`), 'acp\n', 'it is an agy conversation that has not started');
  assert.equal(api.shellRan(id), false);
});

test('a flagged conversation runs its flag, whatever the start asks', async() => {
  const id = await api.made({ adapter: 'acp' });
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json', cli: 'claude' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.adapter, 'acp');
  assert.equal(api.file(`sessions/${ id }.adapter`), 'acp\n');
  assert.equal(api.log(id, 'agy').find((l) => l.method === 'initialize')?.hidden, '1', 'agy ran, set up as agy');
  assert.deepEqual(api.log(id, 'claude'), [], 'claude did not');
  assert.match(api.stderr, new RegExp(`start ${ id }: asked for stream-json, which is ignored: it runs acp`));
});

test('with no stream-json runtime in the pod, the start says it fell back and the flag says tmux', async() => {
  const id = await partial.made();
  const started = await partial.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.adapter, 'tmux');
  assert.match(started.body.fallback, /cannot run stream-json/);
  assert.equal(partial.file(`sessions/${ id }.adapter`), 'tmux\n');
  assert.equal(partial.shellRan(id), true);
});

/* ── The first message ─────────────────────────────────────────────────────────────────────────── */

test('a queued first message is handed to claude, then taken off the queue', async() => {
  const id = await api.made({ adapter: 'stream-json' });
  const queued = await api.post('/conversations/queue', { id, text: 'FAKE hello' });

  assert.equal(queued.status, 200);
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.first, 'sent');
  const said = api.log(id, 'claude').filter((l) => 'said' in l);

  assert.deepEqual(said, [{ said: 'FAKE hello', queued: 'FAKE hello' }], 'claude read it while it was still queued');
  assert.equal(api.file(`.queue/${ id }`), null, 'and then it went');
  assert.equal((await api.get(`/conversations/pane?id=${ id }`)).body.queued, false);
});

test('a message queued while the first is handed over stays queued, and the pane says so', async() => {
  const id = await api.made({ adapter: 'stream-json' });

  await api.post('/conversations/queue', { id, text: 'FAKE first message' });
  write(path.join(tmp, 'append-on-unqueue'), '', 0o644);
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.body.first, 'sent');
  assert.deepEqual(api.log(id, 'claude').filter((l) => 'said' in l).map((l) => l.said), ['FAKE first message']);
  assert.equal(api.file(`.queue/${ id }`), 'FAKE second message', 'only what was handed over went');
  const pane = await api.get(`/conversations/pane?id=${ id }`);

  assert.equal(pane.body.agent, true, 'answered for the structured chat');
  assert.equal(pane.body.queued, true);
});

test('a first message claude never takes stays queued, whole, and the start says it failed', async() => {
  const id = await api.made({ adapter: 'stream-json' });

  write(path.join(api.logs, `${ id }.mode`), 'deaf', 0o644);
  await api.post('/conversations/queue', { id, text: UNREAD });
  const before = api.file(`.queue/${ id }`);
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.adapter, 'stream-json');
  assert.equal(started.body.first, 'failed');
  assert.ok(started.body.firstError, 'with why');
  assert.equal(api.file(`.queue/${ id }`), before);
  assert.match(api.stderr, new RegExp(`start ${ id }: the queued first message was not handed to the CLI, and stays queued`));
});

/* ── SENT, and a send_turn ack ─────────────────────────────────────────────────────────────────── */

test('typing to a claude that never takes the message answers 500, not SENT', async() => {
  const id = await api.made({ adapter: 'stream-json' });

  write(path.join(api.logs, `${ id }.mode`), 'deaf', 0o644);
  const typed = await api.post('/conversations/type', { id, text: UNREAD });

  assert.equal(typed.status, 500, JSON.stringify(typed.body).slice(0, 300));
  assert.notEqual(typed.body.said, 'SENT');
});

test('typing to one that takes it answers SENT', async() => {
  const id = await api.made({ adapter: 'stream-json' });
  const typed = await api.post('/conversations/type', { id, text: 'FAKE typed' });

  assert.equal(typed.status, 200);
  assert.equal(typed.body.said, 'SENT');
  await until(() => api.log(id, 'claude').some((l) => l.said === 'FAKE typed'), 'claude to read it');
});

test('a send_turn claude never takes is acked ok: false', async() => {
  const id = await api.made({ adapter: 'stream-json' });

  write(path.join(api.logs, `${ id }.mode`), 'deaf', 0o644);
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'the chat to attach');
  chat.send({ cmd: 'send_turn', cmdId: 'deaf-1', text: UNREAD });
  const ack = await chat.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'deaf-1', 'the ack');

  assert.equal(ack.ok, false);
  assert.ok(ack.error);
  assert.equal(chat.frames.some((f) => f.event?.type === ADAPTER_EVENT_TYPES.TURN_START), false, 'no turn was started');
  await sleep(100);
  const last = chat.frames.filter((f) => f.kind === 'adapter_state').at(-1);

  assert.deepEqual(last.state.turns.filter((t) => t.role === 'user'), [], 'nor kept as said');
  chat.ws.close();
});

test('a send_turn after the session was closed brings it back and is said once', async() => {
  const id = await api.made({ adapter: 'stream-json' });
  const chat = api.chat(id);

  await chat.find((f) => f.kind === 'adapter_state', 'the chat to attach');
  chat.send({ cmd: 'send_turn', cmdId: 'one', text: 'FAKE one' });
  assert.equal((await chat.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'one', 'the first ack')).ok, true);
  await chat.find((f) => f.event?.type === ADAPTER_EVENT_TYPES.TURN_END, 'the first turn to end');

  assert.equal((await api.post('/conversations/rest', { id })).status, 200);
  assert.notEqual((await api.get(`/conversations/pane?id=${ id }`)).body.agent, true, 'no session is attached now');
  chat.send({ cmd: 'send_turn', cmdId: 'two', text: 'FAKE two' });
  const ack = await chat.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'two', 'the second ack');

  assert.equal(ack.ok, true, ack.error);
  assert.ok(ack.turnId, 'acked with its turn');
  await until(() => api.log(id, 'claude').some((l) => l.said === 'FAKE two'), 'claude to read it');
  await sleep(200);
  const log = api.log(id, 'claude');

  assert.equal(log.filter((l) => l.said === 'FAKE two').length, 1, 'said once');
  assert.equal(log.filter((l) => l.spawn).length, 2, 'by a claude started again');
  chat.ws.close();
});

/* ── A chat at rest, and what is kept for it (designs/capacity, G2) ─────────────────────────────── */

/** A chat that has run and rests, and what its claude has read since. `ended`: its claude went by itself instead. */
async function rested(agents = api, { ended = false } = {}) {
  const id = await agents.made({ adapter: 'stream-json' });

  await agents.post('/conversations/type', { id, text: 'FAKE before' });
  await until(() => agents.log(id, 'claude').some((l) => l.said === 'FAKE before'), 'claude to read the first message');
  if (ended) {
    const page = agents.chat(id);

    await page.find((f) => f.kind === 'adapter_state', 'the chat to open');
    await agents.post('/conversations/type', { id, text: 'FAKE exit' });
    await page.find((f) => /"phase":"gone"/.test(JSON.stringify(f)), 'its claude to be gone');
    page.ws.close();
  } else {
    assert.equal((await agents.post('/conversations/rest', { id })).status, 200);
    await until(async() => !(await agents.get(`/conversations/pane?id=${ id }`)).body.agent, 'it to rest');
  }
  const starts = agents.log(id, 'claude').filter((l) => l.spawn).length;
  const read = agents.log(id, 'claude').filter((l) => 'said' in l).length;

  return {
    id,
    said:   () => agents.log(id, 'claude').filter((l) => 'said' in l).map((l) => l.said).slice(read),
    starts: () => agents.log(id, 'claude').filter((l) => l.spawn).length - starts,
  };
}

test('typed with `rests: say`, a chat at rest says RESTS and starts nothing, and one that runs takes it as ever', async() => {
  // One whose claude ended by itself, as on a machine out of memory, is attached still and no more awake.
  for (const how of ['open nowhere', 'open on a page', 'its claude ended by itself']) {
    const chat = await rested(api, { ended: how === 'its claude ended by itself' });
    const page = how === 'open on a page' ? api.chat(chat.id) : null;

    page && await page.find((f) => f.kind === 'adapter_state', 'the chat to open');
    const typed = await api.post('/conversations/type', { id: chat.id, text: 'FAKE word', rests: 'say' });

    assert.deepEqual([typed.status, typed.body.said], [200, 'RESTS'], how);
    // By which dev-api knows it from one that its person woke: the list has it as alive.
    assert.equal(!!(await api.get(`/conversations/pane?id=${ chat.id }`)).body.ended, how === 'its claude ended by itself', how);
    await sleep(300);
    assert.deepEqual([chat.starts(), chat.said(), api.file(`.queue/${ chat.id }`)], [0, [], null], 'nothing started, and nothing kept: the caller does');
    assert.equal((await api.post('/conversations/type', { id: chat.id, text: 'FAKE word' })).body.said, 'SENT', 'without it, it starts');
    assert.equal((await api.post('/conversations/type', { id: chat.id, text: 'FAKE more', rests: 'say' })).body.said, 'SENT', 'it runs now');
    await until(() => chat.said().length === 2, 'claude to read both');
    assert.deepEqual([chat.starts(), chat.said()], [1, ['FAKE word', 'FAKE more']]);
    assert.equal(!!(await api.get(`/conversations/pane?id=${ chat.id }`)).body.ended, false, 'it runs');
    page?.ws.close();
  }
});

test('a person\'s own message at the page starts a claude that ended by itself at once', async() => {
  const chat = await rested(api, { ended: true });
  const page = api.chat(chat.id);

  await page.find((f) => f.kind === 'adapter_state', 'the chat to open');
  page.send({ cmd: 'send_turn', cmdId: 'new', text: 'FAKE new' });
  assert.equal((await page.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'new', 'the ack')).ok, true);
  await until(() => chat.said().length, 'claude to read it');
  assert.deepEqual([chat.starts(), chat.said()], [1, ['FAKE new']]);
  page.ws.close();
});

test('what was kept for a chat at rest goes before the message that wakes it, once, whichever way that comes', async() => {
  for (const how of ['go', 'typed', 'socket', 'tap', 'model']) {
    const chat = await rested();
    const page = ['socket', 'tap', 'model'].includes(how) ? api.chat(chat.id) : null;

    page && await page.find((f) => f.kind === 'adapter_state', 'the chat to open');
    await api.post('/conversations/queue', { id: chat.id, text: 'FAKE kept', messageId: 'wake-1' });
    await api.post('/conversations/queue', { id: chat.id, text: 'FAKE kept', messageId: 'wake-1' });
    if (how === 'tap') {
      // Whoever has begun to write has not said yet that it may go.
      page.send({ cmd: 'warm', cmdId: 'warm' });
      assert.equal((await page.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'warm', 'the warm\'s ack')).kept, true);
      await sleep(300);
      assert.deepEqual([chat.starts(), chat.said()], [0, []], 'nothing is started for a tap');
      const later = api.chat(chat.id);

      assert.equal((await later.find((f) => f.kind === 'adapter_state', 'the chat opened again')).state.kept, true, 'and a chat opened now says why');
      later.ws.close();
    }
    if (how === 'model') {
      page.send({ cmd: 'set_model', cmdId: 'model', model: 'sonnet' });
      await page.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'model', 'the model\'s ack');
      assert.deepEqual(chat.said(), [], 'a model picked starts it, and says nothing to it');
    }
    if (page) {
      page.send({ cmd: 'send_turn', cmdId: 'new', text: 'FAKE new' });
      assert.equal((await page.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'new', 'the ack')).ok, true);
    } else {
      assert.equal((await api.post('/conversations/type', { id: chat.id, text: 'FAKE new', ...(how === 'go' ? { rests: 'go' } : {}) })).body.said, 'SENT');
    }
    await until(() => chat.said().length >= 2, `claude to read both (${ how })`);
    await sleep(400);
    assert.deepEqual([chat.said(), chat.starts(), api.file(`.queue/${ chat.id }`)], [['FAKE kept', 'FAKE new'], 1, null], how);
    page?.ws.close();
  }
});

test('a start and a message at the same moment hand what was kept over once', async() => {
  for (const how of ['typed', 'socket', 'late']) {
    const chat = await rested();
    const page = how === 'typed' ? null : api.chat(chat.id);
    // Longer than a pipe holds, and nobody reads it yet: the hand-over is still under way as the other one comes.
    const kept = how === 'late' ? UNREAD.trim() : 'FAKE kept';

    how === 'late' && write(path.join(api.logs, `${ chat.id }.mode`), 'late', 0o644);
    page && await page.find((f) => f.kind === 'adapter_state', 'the chat to open');
    await api.post('/conversations/queue', { id: chat.id, text: kept });
    // The writes of one conversation take turns with each other, and the page's socket with none of them.
    page?.send({ cmd: 'send_turn', cmdId: 'new', text: 'FAKE new' });
    const [started, sent] = await Promise.all([
      api.post('/conversations/start', { id: chat.id }),
      page ? page.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'new', 'the ack') : api.post('/conversations/type', { id: chat.id, text: 'FAKE new' }),
    ]);

    assert.deepEqual([started.body.first, page ? sent.ok : sent.body.said], ['sent', page ? true : 'SENT'], how);
    await until(() => chat.said().length >= 2, 'claude to read both');
    await sleep(400);
    assert.deepEqual([[...chat.said()].sort(), chat.starts()], [['FAKE new', how === 'late' ? `long:${ kept.length }` : kept].sort(), 1], how);
    page?.ws.close();
  }
});

test('an agents-api that ends while it takes a message off the queue does not give it again at its next start', async() => {
  let own = await startAgents('ends');

  try {
    const chat = await rested(own);

    await own.post('/conversations/queue', { id: chat.id, text: 'FAKE kept' });
    own.post('/conversations/start', { id: chat.id }).catch(() => {});
    // Read by claude, and for 300 ms more in the queue.
    await until(() => own.log(chat.id, 'claude').some((l) => l.said === 'FAKE kept'), 'claude to read it');
    await until(() => own.file(`.queue/.${ chat.id }.handed`), 'that it was given to be noted', 250);
    const ended = new Promise((resolve) => own.child.on('exit', resolve));

    own.child.kill('SIGKILL');
    await ended;
    await sleep(500);
    // The script it had begun may have ended by itself: put back what a machine without room had left there.
    write(path.join(own.w, '.queue', chat.id), 'FAKE kept', 0o644);
    own = await startAgents('ends');
    await own.post('/conversations/queue', { id: chat.id, text: 'FAKE next' });
    assert.equal((await own.post('/conversations/start', { id: chat.id })).body.first, 'sent');
    await until(() => own.log(chat.id, 'claude').some((l) => l.said === 'FAKE next'), 'claude to read the next');
    assert.deepEqual(own.log(chat.id, 'claude').filter((l) => /kept|next/.test(l.said || '')).map((l) => l.said), ['FAKE kept', 'FAKE next']);
    assert.deepEqual([own.file(`.queue/${ chat.id }`), own.file(`.queue/.${ chat.id }.handed`)], [null, null]);
  } finally {
    own.child.kill('SIGKILL');
  }
});

/* ── agy: a session it cannot reopen ───────────────────────────────────────────────────────────── */

test('an agy conversation whose session cannot be reopened stops, says resume-failed, and keeps its id and message', async() => {
  const id = await api.made({ adapter: 'acp' });

  write(path.join(api.w, 'sessions', `${ id }.id`), 'acp-kept-1\n', 0o644);
  write(path.join(api.logs, `${ id }.mode`), 'fail-reopen', 0o644);
  await api.post('/conversations/queue', { id, text: 'FAKE for a gone session' });
  const started = await api.post('/conversations/start', { id, adapter: 'acp' });

  assert.equal(started.status, 500, JSON.stringify(started.body));
  assert.equal(started.body.code, 'resume-failed');
  assert.equal(started.body.error, 'Session not found', 'agy\'s own words');
  assert.equal(started.body.first, 'failed');
  assert.equal(started.body.adapter, 'acp');
  const methods = api.log(id, 'agy').map((l) => l.method);

  assert.ok(methods.includes('session/resume') || methods.includes('session/load'), `it tried to reopen it: ${ methods.join() }`);
  assert.equal(methods.includes('session/new'), false, 'no empty session in its place');
  assert.equal(methods.includes('session/prompt'), false);
  assert.equal(api.file(`sessions/${ id }.id`), 'acp-kept-1\n');
  assert.equal(api.file(`sessions/${ id }.adapter`), 'acp\n');
  assert.equal(api.file(`.queue/${ id }`), 'FAKE for a gone session');
  assert.equal((await api.get(`/conversations/pane?id=${ id }`)).body.queued, true);
  assert.match(api.stderr, new RegExp(`start ${ id }: acp did not start \\(resume-failed\\): Session not found`));
  const typed = await api.post('/conversations/type', { id, text: 'FAKE typed to a gone session' });

  assert.equal(typed.status, 500);
  assert.equal(typed.body.code, 'resume-failed');
});

test('an agy that exits on its own is started again as its own session, or not at all', async() => {
  const id = await api.made({ adapter: 'acp' });

  assert.equal((await api.post('/conversations/start', { id, adapter: 'acp' })).status, 200);
  assert.equal((await api.post('/conversations/type', { id, text: 'FAKE exit' })).body.said, 'SENT');
  await until(() => api.log(id, 'agy').some((l) => l.method === 'session/prompt'), 'agy to take it');
  await sleep(300);
  write(path.join(api.logs, `${ id }.mode`), 'fail-reopen', 0o644);
  const typed = await api.post('/conversations/type', { id, text: 'FAKE after it went' });

  assert.equal(typed.status, 500, JSON.stringify(typed.body));
  assert.equal(typed.body.code, 'resume-failed');
  assert.deepEqual(api.log(id, 'agy').filter((l) => l.method === 'session/new').length, 1, 'only its first start made a session');
});

test('the first message is read under the queue\'s lock, so a message being queued is read whole', async() => {
  const id = await api.made({ adapter: 'stream-json' });
  const queueDir = path.join(api.w, '.queue');

  fs.mkdirSync(queueDir, { recursive: true });
  const writer = spawn('flock', [queueDir, 'sh', '-c', `printf %s 'FAKE first half' > ${ queueDir }/${ id }; sleep 0.6; printf %s ', second half' >> ${ queueDir }/${ id }`]);

  await until(() => api.file(`.queue/${ id }`), 'the first half');
  const started = await api.post('/conversations/start', { id, adapter: 'stream-json' });

  await new Promise((resolve) => (writer.exitCode === null ? writer.on('exit', resolve) : resolve()));
  assert.equal(started.body.first, 'sent');
  assert.deepEqual(api.log(id, 'claude').filter((l) => 'said' in l).map((l) => l.said), ['FAKE first half, second half']);
});

test('its chat says resume-failed in its state, its error frame and a send_turn\'s ack', async() => {
  const id = await api.made({ adapter: 'acp' });

  write(path.join(api.w, 'sessions', `${ id }.id`), 'acp-kept-2\n', 0o644);
  write(path.join(api.logs, `${ id }.mode`), 'fail-reopen', 0o644);
  const chat = api.chat(id, { adapter: 'acp', cli: 'agy' });
  const error = await chat.find((f) => f.kind === 'error', 'the error frame');

  assert.equal(error.code, 'resume-failed');
  assert.equal(error.error, 'Session not found');
  const state = await chat.find((f) => f.kind === 'adapter_state' && f.state?.closedReason, 'the state that says why');

  assert.equal(state.state.phase, 'gone');
  assert.equal(state.state.closedReason, 'resume-failed');
  chat.send({ cmd: 'send_turn', cmdId: 'gone-1', text: 'FAKE to a gone session' });
  const ack = await chat.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'gone-1', 'the ack');

  assert.equal(ack.ok, false);
  assert.equal(ack.code, 'resume-failed');
  assert.equal(api.log(id, 'agy').some((l) => l.method === 'session/new'), false);
  assert.equal(api.file(`sessions/${ id }.id`), 'acp-kept-2\n');
  chat.ws.close();
});

test('a start agy refuses with an error of its own answers start-failed and its words, never its JSON-RPC code', async() => {
  const id = await api.made({ adapter: 'acp' });

  write(path.join(api.logs, `${ id }.mode`), 'fail-new', 0o644);
  const typed = await api.post('/conversations/type', { id, text: UNREAD });

  assert.equal(typed.status, 500, JSON.stringify(typed.body));
  assert.match(typed.body.error, /FAKE internal error/);
  assert.equal(typed.body.code, 'start-failed', 'agy\'s own JSON-RPC code is not one the page knows');
});

test('an agy conversation with no session yet gets a new one', async() => {
  const id = await api.made({ adapter: 'acp' });
  const started = await api.post('/conversations/start', { id, adapter: 'acp' });

  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.ok(api.log(id, 'agy').some((l) => l.method === 'session/new'));
  assert.equal(api.file(`sessions/${ id }.id`)?.trim(), `acp-new-${ id }`);
});

/* ── The adapters' hand-off, in process ────────────────────────────────────────────────────────── */

/**
 * A process whose stdin is a Writable the test controls: `take(line)` is each line written, answering it as the
 * CLI would; `fail` makes every write end in EPIPE, and `hold` leaves every write unfinished.
 */
function fakeProc({ take = () => {}, fail = false, hold = false } = {}) {
  const proc = new EventEmitter();
  let buf = '';

  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.pid = 4242;
  proc.stdin = new Writable({
    write(chunk, enc, done) {
      const first = JSON.parse(chunk.toString('utf8').split('\n')[0] || '{}');

      // claude's answer to the start's initialize (claude-stream-adapter.mjs, _answered), whatever its turns' writes do.
      if (first.type === 'control_request' && first.request?.subtype === 'initialize') {
        setImmediate(() => proc.stdout.write(`${ JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: first.request_id, response: {} } }) }\n`));

        return done();
      }
      if (fail) {
        return done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      }
      if (hold) {
        return;
      }
      buf += chunk.toString('utf8');
      for (let i = buf.indexOf('\n'); i !== -1; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i);

        buf = buf.slice(i + 1);
        take(JSON.parse(line), (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`));
      }
      // Done a turn of the loop after: what take answered can be read before the write's callback.
      setImmediate(done);
    },
  });
  let exited = false;

  // SIGINT stops a turn, as it does claude's; anything else ends the process.
  proc.kill = (sig) => {
    if (sig !== 'SIGINT' && !exited) {
      exited = true;
      proc.stdout.end();
      proc.emit('exit', 0, null);
      proc.emit('close', 0, null);
    }
  };
  // A CLI exits when its stdin is closed.
  proc.stdin.on('finish', () => setImmediate(proc.kill));

  return proc;
}

/** What a promise came to within `ms`: its value, or 'still waiting'. */
const within = (promise, ms = 1_000) => Promise.race([promise, sleep(ms).then(() => 'still waiting')]);

function events(adapter) {
  const seen = [];

  adapter.on('event', (e) => seen.push(e.type));

  return seen;
}

test('claude: a turn whose write fails goes again once, then is not sent, never started, and gone from the state', async() => {
  // A claude that cannot be written to has gone before it had the turn, as one that exits has (chat-p1-unspoken).
  const adapter = new ClaudeStreamAdapter({ id: 'unit-c1', spawn: () => fakeProc({ fail: true }) });
  const seen = events(adapter);

  await adapter.startSession();
  await assert.rejects(adapter.sendTurn('FAKE lost'), (e) => e.code === 'not-sent' && /not sent/.test(e.message));
  assert.equal(seen.includes(ADAPTER_EVENT_TYPES.TURN_START), false);
  assert.ok(seen.includes(ADAPTER_EVENT_TYPES.ERROR));
  assert.deepEqual(adapter.state.turns, []);
  assert.equal(adapter.state.phase, 'gone');
  assert.match(adapter.state.error, /not sent/);
});

test('claude: submitTurn resolves once claude has the line, before the turn ends, and a follow-up says queued', async() => {
  const mgr = new ProviderAdapterManager({});
  // claude says the message back once it has read it (--replay-user-messages), and then works on it.
  const echo = (msg, send) => (msg.type === 'user' ? send({ ...msg, isReplay: true }) : null);

  mgr.register('stream-json', (opts) => new ClaudeStreamAdapter({ ...opts, spawn: () => fakeProc({ take: echo }) }));
  const adapter = await mgr.attach('unit-c2', { adapter: 'stream-json' });
  const seen = events(adapter);
  const handed = await within(mgr.submitTurn('unit-c2', 'FAKE held'));

  assert.equal(handed.accepted, true, handed);
  assert.ok(handed.turnId);
  assert.equal(adapter.state.phase, 'working', 'the turn is still running');
  assert.deepEqual(seen, [ADAPTER_EVENT_TYPES.TURN_START]);
  const next = await within(mgr.submitTurn('unit-c2', 'FAKE next'));

  assert.equal(next.queued, true);
  assert.equal(next.position, 1);
  await mgr.close('unit-c2');
});

test('claude: submitTurn rejects for a write that fails', async() => {
  const mgr = new ProviderAdapterManager({});

  mgr.register('stream-json', (opts) => new ClaudeStreamAdapter({ ...opts, spawn: () => fakeProc({ fail: true }) }));
  await mgr.attach('unit-c3', { adapter: 'stream-json' });
  await assert.rejects(mgr.submitTurn('unit-c3', 'FAKE lost'), (e) => e.code === 'not-sent');
});

test('claude: an answer read before the write\'s callback still starts the turn first', async() => {
  const adapter = new ClaudeStreamAdapter({
    id:    'unit-c4',
    spawn: () => fakeProc({
      take: (msg, send) => {
        send({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Fake' } } });
        send({ type: 'result', subtype: 'success', result: 'Fake' });
      },
    }),
  });
  const seen = events(adapter);

  await adapter.startSession();
  await adapter.sendTurn('FAKE quick');
  assert.equal(seen[0], ADAPTER_EVENT_TYPES.TURN_START);
  assert.equal(seen.filter((t) => t === ADAPTER_EVENT_TYPES.TURN_START).length, 1, 'once');
  assert.equal(seen.at(-1), ADAPTER_EVENT_TYPES.TURN_END);
});

test('claude: a turn closed while its write is unfinished is rejected and gone from the state', async() => {
  const adapter = new ClaudeStreamAdapter({ id: 'unit-c5', spawn: () => fakeProc({ hold: true }), exitGraceMs: 50, killGraceMs: 50 });
  const seen = events(adapter);

  await adapter.startSession();
  const sent = adapter.sendTurn('FAKE unfinished').then(() => 'resolved', (e) => e.message);

  await sleep(20);
  await adapter.close();
  assert.match(await sent, /closed/);
  assert.equal(seen.includes(ADAPTER_EVENT_TYPES.TURN_START), false);
  assert.deepEqual(adapter.state.turns, []);
});

test('claude: a turn whose claude exits before its write is finished goes again on a new claude, and is not sent when that one exits too', async() => {
  const procs = [];
  const adapter = new ClaudeStreamAdapter({ id: 'unit-c7', spawn: () => procs[procs.push(fakeProc({ hold: true })) - 1] });
  const seen = events(adapter);

  await adapter.startSession();
  const sent = adapter.sendTurn('FAKE unfinished').then(() => 'resolved', (e) => e);

  await sleep(20);
  procs[0].kill('SIGTERM');
  await until(() => procs.length === 2, 'the second claude');
  await sleep(20);
  procs[1].kill('SIGTERM');
  const err = await within(sent);

  assert.deepEqual([err.code, /not sent/.test(err.message)], ['not-sent', true], String(err));
  assert.equal(seen.includes(ADAPTER_EVENT_TYPES.TURN_START), false);
  assert.deepEqual(adapter.state.turns, []);
});

test('claude: a turn stopped while its write is unfinished starts before it ends', async() => {
  const adapter = new ClaudeStreamAdapter({ id: 'unit-c6', spawn: () => fakeProc({ hold: true }), exitGraceMs: 50, killGraceMs: 50 });
  const seen = events(adapter);

  await adapter.startSession();
  const sent = adapter.sendTurn('FAKE unfinished');

  await sleep(20);
  await adapter.interruptTurn();
  assert.equal((await sent).stopReason, 'cancelled');
  assert.deepEqual(seen.filter((t) => t === ADAPTER_EVENT_TYPES.TURN_START || t === ADAPTER_EVENT_TYPES.TURN_END), [ADAPTER_EVENT_TYPES.TURN_START, ADAPTER_EVENT_TYPES.TURN_END]);
  await adapter.close();
});

function acpProc({
  capabilities, failReopen = false, failNew = false, failPrompt = false, take = () => {},
} = {}) {
  const sent = [];
  let failing = false;
  const proc = fakeProc({
    take: (msg, send) => {
      sent.push(msg.method);
      take(msg);
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: capabilities } });
      } else if ((msg.method === 'session/resume' || msg.method === 'session/load') && failReopen) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32002, message: 'Session not found' } });
      } else if (msg.method === 'session/new' && failNew) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'No room for a session' } });
      } else if (msg.method?.startsWith('session/') && msg.method !== 'session/prompt') {
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params?.sessionId || 'unit-new' } });
        failing = failPrompt;
      }
    },
  });
  const write = proc.stdin._write.bind(proc.stdin);

  // From the first prompt on, every write fails, as to an agy that has closed its stdin.
  proc.stdin._write = (chunk, enc, done) => (failing ? done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })) : write(chunk, enc, done));

  return { proc, sent };
}

const BOTH = { loadSession: true, sessionCapabilities: { resume: {}, load: {} } };

test('agy: createIfMissing false never opens a new session in place of one it cannot reopen', async() => {
  const { proc, sent } = acpProc({ capabilities: BOTH, failReopen: true });
  const adapter = new AgyAcpAdapter({ id: 'unit-a1', spawn: () => proc, isLockHeld: () => false });

  await assert.rejects(adapter.startSession({ sessionId: 'unit-kept', createIfMissing: false }), { code: 'resume-failed', message: 'Session not found' });
  assert.deepEqual(sent, ['initialize', 'session/resume', 'session/load']);
  assert.equal(adapter.state.phase, 'gone');
  assert.equal(adapter.state.closedReason, 'resume-failed');
  assert.equal(adapter.state.error, 'Session not found', 'agy\'s own words, not overwritten by the exit that follows');
});

test('agy: a start that works again clears closedReason; another failure does not set it', async() => {
  const procs = [acpProc({ capabilities: BOTH, failReopen: true }), acpProc({ capabilities: BOTH })];
  const adapter = new AgyAcpAdapter({ id: 'unit-a7', spawn: () => procs.shift().proc, isLockHeld: () => false });

  await assert.rejects(adapter.startSession({ sessionId: 'unit-kept', createIfMissing: false }));
  assert.equal(adapter.state.closedReason, 'resume-failed');
  await adapter.startSession({ sessionId: 'unit-kept', createIfMissing: false });
  assert.equal(adapter.state.phase, 'idle');
  assert.equal('closedReason' in adapter.state, false);

  const other = new AgyAcpAdapter({ id: 'unit-a8', spawn: () => acpProc({ capabilities: BOTH, failNew: true }).proc, isLockHeld: () => false });

  await assert.rejects(other.startSession({}), /No room for a session/);
  assert.equal(other.state.phase, 'gone');
  assert.equal(other.state.closedReason, undefined);
});

test('agy: nor when it can neither resume nor load, nor when it is given no session to reopen', async() => {
  const none = acpProc({ capabilities: {} });
  const adapter = new AgyAcpAdapter({ id: 'unit-a2', spawn: () => none.proc, isLockHeld: () => false });

  await assert.rejects(adapter.startSession({ sessionId: 'unit-kept', createIfMissing: false }), { code: 'resume-failed', message: /can neither resume nor load session unit-kept/ });
  assert.equal(adapter.state.closedReason, 'resume-failed');
  assert.deepEqual(none.sent, ['initialize']);

  const empty = acpProc({ capabilities: BOTH });
  const second = new AgyAcpAdapter({ id: 'unit-a3', spawn: () => empty.proc, isLockHeld: () => false });

  await assert.rejects(second.startSession({ createIfMissing: false }), { code: 'resume-failed', message: /given none/ });
  assert.deepEqual(empty.sent, ['initialize']);
});

test('agy: without createIfMissing false, one it cannot reopen is replaced, as before', async() => {
  const { proc, sent } = acpProc({ capabilities: BOTH, failReopen: true });
  const adapter = new AgyAcpAdapter({ id: 'unit-a4', spawn: () => proc, isLockHeld: () => false });

  await adapter.startSession({ sessionId: 'unit-kept' });
  assert.deepEqual(sent, ['initialize', 'session/resume', 'session/load', 'session/new']);
});

test('agy: a prompt whose write fails is rejected at once, never started, and gone from the state', async() => {
  const { proc } = acpProc({ capabilities: BOTH, failPrompt: true });
  const adapter = new AgyAcpAdapter({ id: 'unit-a5', spawn: () => proc, isLockHeld: () => false });
  const seen = events(adapter);

  await adapter.startSession();
  const outcome = await Promise.race([
    adapter.sendTurn('FAKE lost').then(() => 'resolved', (e) => e.message),
    sleep(1_000).then(() => 'still waiting'),
  ]);

  assert.match(outcome, /EPIPE/);
  assert.equal(seen.includes(ADAPTER_EVENT_TYPES.TURN_START), false);
  assert.deepEqual(adapter.state.turns, []);
});

test('agy: submitTurn resolves once the prompt is written, before agy answers it', async() => {
  const mgr = new ProviderAdapterManager({});
  let prompts = 0;

  mgr.register('acp', (opts) => new AgyAcpAdapter({
    ...opts,
    isLockHeld: () => false,
    spawn:      () => acpProc({ capabilities: BOTH, take: (msg) => { prompts += msg.method === 'session/prompt' ? 1 : 0; } }).proc,
  }));
  const adapter = await mgr.attach('unit-a6', { adapter: 'acp' });
  const handed = await within(mgr.submitTurn('unit-a6', 'FAKE held'));

  assert.equal(handed.accepted, true, handed);
  assert.equal(prompts, 1);
  assert.equal(adapter.state.phase, 'working', 'agy has not answered');
  await mgr.close('unit-a6');
});

test('agy: one that can resume and not load stops when resume fails', async() => {
  const { proc, sent } = acpProc({ capabilities: { sessionCapabilities: { resume: {} } }, failReopen: true });
  const adapter = new AgyAcpAdapter({ id: 'unit-a9', spawn: () => proc, isLockHeld: () => false });

  await assert.rejects(adapter.startSession({ sessionId: 'unit-kept', createIfMissing: false }), { code: 'resume-failed', message: 'Session not found' });
  assert.deepEqual(sent, ['initialize', 'session/resume']);
});

test('agy: an answer read before the prompt\'s write callback still starts the turn first, once', async() => {
  const { proc } = acpProc({
    capabilities: BOTH,
    take:         (msg) => {
      if (msg.method === 'session/prompt') {
        const out = (o) => proc.stdout.write(`${ JSON.stringify(o) }\n`);

        out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'unit-new', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fake' } } } });
        out({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
      }
    },
  });
  const adapter = new AgyAcpAdapter({ id: 'unit-a10', spawn: () => proc, isLockHeld: () => false });
  const seen = events(adapter);

  await adapter.startSession();
  await adapter.sendTurn('FAKE quick');
  const turn = seen.filter((t) => t.startsWith('turn_'));

  assert.equal(turn[0], ADAPTER_EVENT_TYPES.TURN_START);
  assert.equal(turn.filter((t) => t === ADAPTER_EVENT_TYPES.TURN_START).length, 1);
  assert.equal(turn.at(-1), ADAPTER_EVENT_TYPES.TURN_END);
});
