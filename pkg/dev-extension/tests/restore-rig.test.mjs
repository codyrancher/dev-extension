// The restore rig (C9): what a page is given for a structured chat before agents-api restarts and after it, a restart
// after a turn and one in the middle of a turn, for pod claude (stream-json) and pod agy (ACP). Every release restarts
// agents-api, so what a chat looks like after one is what it looks like after every ship.
//
// The stand-ins (fixtures/restore-rig/) write their transcripts as the real CLIs do, a turn of several steps each a
// text and a tool call, since a restart reads the chat back from there. What is compared is what the page draws: every
// turn, each text once and in order, the tool calls, the phase and the model, and no turn read as never having replied.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chatSocketQuery } from '../chat-socket.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';
import { pageTurns } from './page-turns-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RIG = path.join(PKG, 'tests/fixtures/restore-rig');
const TOKEN = 'c9c9'.repeat(16);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SEED_MODULES = [
  'seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/adapter-history.mjs', 'seed/agent/agy-acp-adapter.mjs',
  'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-adapter.mjs', 'seed/agent/claude-stream-connection.mjs',
  'seed/agent/structured-idle.mjs', 'seed/agent/rest-idle.mjs', 'agy-state.mjs',
  'seed/claude-platform-env.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs',
  'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs',
  'dev-api/ws-frame.mjs',
];

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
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

// As long as a loaded run needs: a wait is never the thing tested.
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
    await sleep(20);
  }
}

let tmp;
let api;

/** agents-api over the test's folder, its CLIs the rig's stand-ins; `restart` is a release's: TERM, then up again. */
async function startAgents() {
  const seed = path.join(tmp, 'seed');
  const w = path.join(tmp, 'agent');
  const home = path.join(w, '.home');
  const bin = path.join(tmp, 'bin');

  for (const d of [seed, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), home, path.join(tmp, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const file of SEED_MODULES) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  const sessionsSh = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seed }/sessions.sh`);

  write(path.join(seed, 'sessions.sh'), sessionsSh);
  write(path.join(seed, 'shell.sh'), '#!/bin/sh\nexit 0\n');
  write(path.join(seed, 'rancher-credential.sh'), '#!/bin/sh\nexit 0\n');
  write(path.join(seed, 'pty-relay.py'), 'import sys\nsys.exit(0)\n');
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(bin, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  write(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(tmp, 'token'), TOKEN, 0o600);

  const agents = { w, home, stderr: '' };

  agents.launch = async() => {
    const port = await freePort();
    const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
      env: {
        ...process.env,
        PATH:                 `${ bin }:${ process.env.PATH }`,
        AGY_BIN:              path.join(RIG, 'agy'),
        CLAUDE_BIN:           path.join(RIG, 'claude'),
        STATE_API_PORT:       String(port),
        STATE_API_SEED:       seed,
        STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
        STATE_API_AGENT_ROOT: w,
        STATE_API_WORKSPACES: path.join(tmp, 'workspaces'),
        STATE_API_PROC:       path.join(tmp, 'proc'),
        // No idle pass may rest a chat the rig is reading.
        STATE_API_STRUCTURED_IDLE_MS: '3600000',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    child.stderr.on('data', (chunk) => {
      agents.stderr += chunk.toString('utf8');
    });
    Object.assign(agents, { child, port });
    await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
  };
  // SIGTERM, as state-api.sh's restart sends it, and up again over the same folder.
  agents.restart = async() => {
    const gone = new Promise((resolve) => agents.child.on('exit', resolve));

    agents.child.kill('SIGTERM');
    await gone;
    await agents.launch();
  };
  agents.post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ agents.port }${ route }`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
    });

    return { status: res.status, body: await res.json() };
  };
  agents.chat = (id, cli, adapter) => {
    const url = `ws://127.0.0.1:${ agents.port }/conversations/chat?id=${ id }&${ chatSocketQuery({
      off: 0, soff: 0, sub: '', proj: '-workspace-conversations', home, cli, adapter,
    }) }`;
    const ws = new WebSocket(url, { headers: { 'x-state-token': TOKEN } });
    const seen = { ws, frames: [] };

    const had = pageTurns();

    ws.onmessage = (event) => seen.frames.push(had(JSON.parse(event.data)));
    ws.onerror = () => {};
    seen.send = (value) => ws.send(JSON.stringify(value));
    seen.find = (check, what, ms) => until(() => seen.frames.find(check), what, ms);

    return seen;
  };
  /** The state a page opening the chat now is given, once `check` holds of it: a page load's. */
  agents.read = async(id, cli, adapter, check, what) => {
    const chat = agents.chat(id, cli, adapter);

    try {
      return (await until(() => chat.frames.findLast((f) => f.kind === 'adapter_state' && check(f.state)), what)).state;
    } finally {
      chat.ws.close();
    }
  };
  await agents.launch();

  return agents;
}

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-rig-'));
  fs.chmodSync(tmp, 0o755);
  api = await startAgents();
});

after(() => {
  api?.child?.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

const STEP = /Done \d+\.|All \d+ done\.|Reply: \w+/g;

/** What the page draws of a chat: each turn's words (the steps, in order), its tool calls and how it ended. */
const view = (state) => ({
  phase: state.phase,
  model: state.model,
  turns: state.turns.map((t) => (t.role === 'user'
    ? { role: 'user', text: t.text }
    : {
      role: 'assistant', said: t.text.match(STEP) || [], tools: (t.toolCalls || []).length, status: t.status,
    })),
});
const said = (v) => v.turns.flatMap((t) => t.said || []);
const settled = (n) => (s) => s.phase === 'idle' && s.turns.length >= n && !s.turns.some((t) => t.status === 'working');

for (const [cli, adapter, model] of [['claude', 'stream-json', 'claude-stand-in-5'], ['agy', 'acp', 'agy-stand-in-model']]) {
  /** A pod chat on the stand-in, started and attached. */
  const begin = async() => {
    const made = await api.post('/conversations/new', { adapter });

    assert.equal(made.status, 200, JSON.stringify(made.body));
    const { id } = made.body;

    assert.equal((await api.post('/conversations/start', { id, adapter })).status, 200);
    const chat = api.chat(id, cli, adapter);

    await chat.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the chat to attach');

    return { id, chat };
  };
  const turn = async(chat, cmdId, text) => {
    chat.send({ cmd: 'send_turn', cmdId, text });
    await chat.find((f) => f.kind === 'adapter_ack' && f.cmdId === cmdId, `the ack of ${ cmdId }`);
  };

  test(`pod ${ cli }: a restart after a turn of several steps gives the page the chat it had`, async() => {
    const { id, chat } = await begin();

    await turn(chat, 'steps', 'STEPS 4 40');
    await chat.find((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end', 'the turn to end');
    chat.ws.close();
    const was = view(await api.read(id, cli, adapter, settled(2), 'the state before'));

    assert.deepEqual(said(was), ['Done 1.', 'Done 2.', 'Done 3.', 'Done 4.', 'All 4 done.'], 'the live chat itself');
    assert.equal(was.model, model);

    await api.restart();
    const now = view(await api.read(id, cli, adapter, settled(2), 'the restored state'));

    // Every turn, every text once and in order, the tool calls, idle, and the model its replies ran on.
    assert.deepEqual(now, was);
  });

  test(`pod ${ cli }: a restart in the middle of a turn keeps what it said, once, and the chat goes on`, async() => {
    const { id, chat } = await begin();

    await turn(chat, 'steps', 'STEPS 6 400');
    // Two steps said and their calls made: the restart comes in the third.
    await chat.find(() => new Set(chat.frames.filter((f) => f.event?.type === 'tool_call').map((f) => f.event.toolCall?.toolCallId)).size >= 2, 'two steps');
    chat.ws.close();
    await api.restart();
    const now = view(await api.read(id, cli, adapter, settled(2), 'the restored state'));
    const words = said(now);

    // A pod's CLI ends with agents-api, so the turn is cut: what it said before is there, each once and in order.
    assert.ok(words.length >= 2, JSON.stringify(now));
    assert.deepEqual(words, words.map((_, i) => `Done ${ i + 1 }.`));
    assert.equal(now.phase, 'idle');
    assert.equal(now.model, model);
    // It replied, if not to the end: not "Interrupted before replying".
    assert.notEqual(now.turns.at(-1).status, 'interrupted');

    const next = api.chat(id, cli, adapter);

    await next.find((f) => f.kind === 'adapter_state' && settled(2)(f.state), 'the chat to attach again');
    await turn(next, 'after', 'hello');
    await next.find((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end', 'the next turn to end');
    next.ws.close();
    const later = view(await api.read(id, cli, adapter, settled(4), 'the state after the next turn'));

    assert.deepEqual(said(later), [...words, 'Reply: hello']);
  });
}
