// The restore rig (C9): what a page is given for a structured chat before agents-api restarts and after it, a restart
// after a turn and one in the middle of a turn, for pod claude (stream-json) and pod agy (ACP). Every release restarts
// agents-api, so what a chat looks like after one is what it looks like after every ship.
//
// The stand-ins (fixtures/restore-rig/) write their transcripts as the real CLIs do, a turn of several steps each a
// text and a tool call, since a restart reads the chat back from there. What is compared is what the page draws: every
// turn, each text once and in order, the tool calls, the phase and the model, and that a turn cut off says so (V28).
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
import { mountSeed } from './seed-mount-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RIG = path.join(PKG, 'tests/fixtures/restore-rig');
const TOKEN = 'c9c9'.repeat(16);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SEED_MODULES = [
  'seed/agent/state-api.mjs', 'seed/agent/provider-adapter.mjs', 'seed/agent/adapter-history.mjs', 'seed/agent/agy-acp-adapter.mjs',
  'seed/agent/tmux-legacy-adapter.mjs', 'seed/agent/claude-stream-adapter.mjs', 'seed/agent/removal-asks.mjs', 'seed/agent/claude-stream-connection.mjs',
  'seed/agent/structured-idle.mjs', 'seed/agent/rest-idle.mjs', 'agy-state.mjs',
  'seed/claude-platform-env.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs',
  'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs',
  'dev-api/ws-frame.mjs', 'seed/agent/tunnel-browser.sh',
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

/**
 * agents-api over the test's folder, its CLIs the rig's stand-ins; `restart` is a release's: TERM, then up again.
 * `update` is what comes before that: the seed mounted anew under it, with `over` in place of its own files.
 */
async function startAgents(tmp) {
  const seed = path.join(tmp, 'seed');
  const w = path.join(tmp, 'agent');
  const home = path.join(w, '.home');
  const bin = path.join(tmp, 'bin');

  for (const d of [seed, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), home, path.join(tmp, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  const files = Object.fromEntries(SEED_MODULES.map((file) => [path.basename(file), fs.readFileSync(path.join(PKG, file), 'utf8')]));
  const sessionsSh = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seed }/sessions.sh`);

  Object.assign(files, {
    'sessions.sh': sessionsSh, 'shell.sh': '#!/bin/sh\nexit 0\n', 'rancher-credential.sh': '#!/bin/sh\nexit 0\n', 'pty-relay.py': 'import sys\nsys.exit(0)\n',
  });
  mountSeed(seed, files);
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(bin, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  write(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(tmp, 'token'), TOKEN, 0o600);

  const agents = {
    w, home, bin, stderr: '', toolWait: '200', update: (over = {}) => mountSeed(seed, { ...files, ...over }),
  };

  agents.launch = async() => {
    const port = await freePort();
    const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
      env: {
        ...process.env,
        // No kubectl but the rig's own, which is there when a test puts it there (V34).
        PATH:                 `${ bin }:/usr/bin:/bin`,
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
        STATE_API_TOOL_WAIT_MS:       agents.toolWait,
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
  agents.restart = async(signal = 'SIGTERM') => {
    const gone = new Promise((resolve) => agents.child.on('exit', resolve));

    agents.child.kill(signal);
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
  api = await startAgents(tmp);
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
    // As the chat said of it before the restart: "Stopped before it finished.", with Continue (chat-interrupted.mjs).
    assert.equal(now.turns.at(-1).status, 'interrupted');

    const next = api.chat(id, cli, adapter);

    await next.find((f) => f.kind === 'adapter_state' && settled(2)(f.state), 'the chat to attach again');
    await turn(next, 'after', 'hello');
    await next.find((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end', 'the next turn to end');
    next.ws.close();
    const later = view(await api.read(id, cli, adapter, settled(4), 'the state after the next turn'));

    assert.deepEqual(said(later), [...words, 'Reply: hello']);
  });

  test(`pod ${ cli }: a turn cut in its first words is there after a restart, said cut off, and once ever after (V28)`, async() => {
    const { id, chat } = await begin();
    const saidOf = (state) => state.turns.map((t) => [t.role, t.role === 'user' ? t.text : t.text.trim().split(' ').filter(Boolean).length, t.status]);

    await turn(chat, 'words', 'WORDS 20');
    await chat.find(() => chat.frames.filter((f) => f.event?.type === 'turn_delta').length >= 10, 'ten words');
    chat.ws.close();
    await api.restart();
    const [asked, reply] = saidOf(await api.read(id, cli, adapter, settled(2), 'the restored state'));

    assert.deepEqual(asked, ['user', 'WORDS 20', undefined]);
    assert.ok(reply[1] >= 10, `${ reply[1] } words`);
    assert.equal(reply[2], 'interrupted');

    const next = api.chat(id, cli, adapter);

    await next.find((f) => f.kind === 'adapter_state' && settled(2)(f.state), 'the chat to attach again');
    await turn(next, 'after', 'hello');
    await next.find((f) => f.kind === 'adapter_event' && f.event?.type === 'turn_end', 'the next turn to end');
    next.ws.close();
    await api.restart();
    const whole = [asked, reply, ['user', 'hello', undefined], ['assistant', 2, 'completed']];

    assert.deepEqual(saidOf(await api.read(id, cli, adapter, settled(4), 'the state after another restart')), whole);
    // At rest it is drawn with no CLI started for it, off the same transcript.
    assert.equal((await api.post('/conversations/rest', { id })).status, 200);
    assert.deepEqual(saidOf(await api.read(id, cli, adapter, (state) => state.resting, 'the chat at rest')), whole);
  });
}

test('pod claude: a turn cut with nothing kept, as a killed agents-api leaves it and as one from before V28 did, is said cut off', async() => {
  const made = await api.post('/conversations/new', { adapter: 'stream-json' });
  const { id } = made.body;

  await api.post('/conversations/start', { id, adapter: 'stream-json' });
  const chat = api.chat(id, 'claude', 'stream-json');

  await chat.find((f) => f.kind === 'adapter_state' && f.state.phase === 'idle', 'the chat to attach');
  chat.send({ cmd: 'send_turn', cmdId: 'words', text: 'WORDS 20' });
  await chat.find((f) => f.event?.type === 'turn_delta', 'a word');
  chat.ws.close();
  await api.restart('SIGKILL');
  const now = await api.read(id, 'claude', 'stream-json', settled(2), 'the restored state');

  assert.deepEqual(now.turns.map((t) => [t.role, t.text, t.status]), [['user', 'WORDS 20', undefined], ['assistant', '', 'interrupted']]);
});

// kubectl of a cluster whose new conversations start on Claude Platform on AWS.
const AWS_KUBECTL = `#!/bin/sh\ncase "$*" in *configmap*) echo '${ JSON.stringify({ via: 'aws', workspace: 'wrkspc_sample01', region: 'us-east-1' }) }' ;; *) printf sample-key-0123456789 | base64 ;; esac\n`;

test('pod claude: a chat on Claude Platform on AWS comes back by itself once its pod has kubectl, and reads idle until then (V34)', async() => {
  const kubectl = path.join(api.bin, 'kubectl');
  const laidOut = () => write(kubectl, AWS_KUBECTL);
  const listed = async(id) => {
    const res = await fetch(`http://127.0.0.1:${ api.port }/conversations`, { headers: { 'x-state-token': TOKEN } });
    const { alive, state } = (await res.json()).conversations.find((c) => c.id === id);

    return { alive, state };
  };

  laidOut();
  const [id, rested] = await Promise.all([1, 2].map(async() => {
    const made = (await api.post('/conversations/new', { adapter: 'stream-json' })).body.id;

    assert.equal((await api.post('/conversations/start', { id: made, adapter: 'stream-json' })).status, 200);

    return made;
  }));

  assert.equal(fs.readFileSync(path.join(api.w, 'sessions', `${ id }.connection`), 'utf8').trim(), 'aws');
  fs.rmSync(kubectl);
  api.stderr = '';
  await api.restart();
  await until(() => api.stderr.includes(`restore structured ${ id } failed`), 'the first try to fail');
  assert.deepEqual(await listed(id), { alive: true, state: 'idle' });

  // There, and the cluster does not answer yet; one put to rest while it is asked stays at rest.
  write(kubectl, `#!/bin/sh\ntouch ${ kubectl }.asked\nsleep 1\nexit 1\n`);
  await until(() => fs.existsSync(`${ kubectl }.asked`), 'the next try');
  assert.equal((await api.post('/conversations/rest', { id: rested })).status, 200);
  await sleep(1_500);
  laidOut();
  await until(() => api.stderr.includes(`restored structured session ${ id }`), 'the chat to come back with nobody opening it');
  assert.deepEqual(await listed(id), { alive: true, state: 'idle' });
  assert.ok(!api.stderr.includes(`restored structured session ${ rested }`));
  assert.equal((await listed(rested)).alive, false);
});

test('pod claude: a chat asked for while its pod still lays kubectl out waits for it, and one that never gets it says so (V102)', async(t) => {
  const kubectl = path.join(api.bin, 'kubectl');
  const seen = path.join(tmp, 'kubectl-seen');
  const born = async() => (await api.post('/conversations/new', { adapter: 'stream-json' })).body.id;
  const start = async(id) => {
    const at = Date.now();
    const { status, body } = await api.post('/conversations/start', { id, adapter: 'stream-json' });

    return { status, body, took: Date.now() - at };
  };

  t.after(() => {
    write(kubectl, AWS_KUBECTL);
    api.toolWait = '200';
    api.update();
  });
  fs.rmSync(kubectl);
  api.update({ 'rancher-credential.sh': `#!/bin/sh\necho "$(command -v kubectl)." >> ${ seen }\n` });
  api.toolWait = '60000';
  await api.restart();
  const id = await born();
  let ended = false;
  const first = start(id).finally(() => {
    ended = true;
  });

  await sleep(700);
  // Its download is under way: there, and not to be run yet.
  write(kubectl, AWS_KUBECTL, 0o644);
  await sleep(1_200);
  assert.equal(ended, false);
  fs.chmodSync(kubectl, 0o755);
  assert.deepEqual([(await first).status, fs.readFileSync(path.join(api.w, 'sessions', `${ id }.connection`), 'utf8').trim()], [200, 'aws']);
  assert.deepEqual([...new Set(fs.readFileSync(seen, 'utf8').trim().split('\n'))], [`${ kubectl }.`], 'the person\'s credential is read after it too');

  fs.rmSync(kubectl);
  api.toolWait = '6000';
  await api.restart();
  const failed = await start(await born());
  const again = await start(await born());

  for (const one of [failed, again]) {
    assert.equal(one.status, 500);
    assert.match(one.body.error, /^Claude cannot connect: your agent is still starting\. Try again in a moment$/);
  }
  assert.ok(again.took < 5_000, `waited for once in a process, not at each start: ${ again.took } ms`);
});

test('an update mounted under a running agents-api: what it had not loaded yet works, and a file that is not there is said in the log (V49)', async() => {
  // A process of its own time: the tests before this one have made theirs load most of the seed.
  await api.restart();
  api.update();
  const read = (route) => fetch(`http://127.0.0.1:${ api.port }${ route }`, { headers: { 'x-state-token': TOKEN } }).then((r) => r.text());

  // The sign-in's wait for its pane, which said "pane-send.mjs is not in its seed".
  assert.doesNotMatch(await read('/conversations/read?id=agent-1&what=ready&wait=1'), /is not in its seed/);
  assert.doesNotMatch(api.stderr, /pane-send\.mjs could not be loaded/);
  // The rig's seed has no agent-tools.mjs.
  assert.match(await read('/tools'), /agent-tools\.mjs is not in its seed/);
  assert.match(api.stderr, /agent-tools\.mjs could not be loaded, so what needs it does not work: /);
});

test('an update ends an earlier release\'s browser tunnels, which gave every workspace on another cluster the first administrator\'s browser', async(t) => {
  const script = path.join(tmp, 'seed/tunnel-browser.sh');
  const key = path.join(api.w, '.tunnel/id');
  const held = [];
  const run = (cmd, args, options) => held[held.push(spawn(cmd, args, { stdio: 'ignore', ...options })) - 1];
  // Named `ssh` and doing nothing: what is looked for is a command line.
  const ssh = (...args) => run(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', '--', ...args], { argv0: 'ssh' });
  const cmdline = (child) => fs.readFileSync(`/proc/${ child.pid }/cmdline`, 'utf8').split('\0').join(' ');

  t.after(() => held.forEach((child) => child.kill('SIGKILL')));
  // The release before: its loop, as boot.sh runs it, and the ssh that holds a tunnel open.
  api.update({ 'tunnel-browser.sh': '#!/bin/sh\nwhile true; do sleep 1; done\n' });
  [key, `${ key }.pub`, path.join(api.w, '.tunnel/far.pid')].forEach((file) => write(file, 'made up', 0o600));
  const loop = run('/bin/sh', [script]);
  const tunnel = ssh('-N', '-i', key, '-R', '127.0.0.1:9223:browser.invalid:9222', 'root@downstream');
  const machine = ssh('-M', '-F', path.join(api.w, '.machines/aaaaaaaaaa/config'));

  await until(() => cmdline(loop) === `/bin/sh ${ script } ` && [tunnel, machine].every((child) => cmdline(child).startsWith('ssh ')), 'all three to run');
  api.stderr = '';
  api.update();
  await api.restart();
  await until(() => loop.signalCode && tunnel.signalCode, 'the loop and its tunnel to end');
  assert.equal(machine.signalCode, null, 'a machine\'s own connection is left alone');
  await until(() => /browser tunnels: ended loop \d+, ended tunnel \d+/.test(api.stderr), 'the log to say so');
  assert.equal(fs.existsSync(path.dirname(key)), false, 'and the key that opened those workspaces goes');

  api.stderr = '';
  await api.restart();
  await sleep(500);
  assert.doesNotMatch(api.stderr, /browser tunnels/, 'nothing to end, nothing said');
  const code = fs.readFileSync(path.join(PKG, 'seed/agent/tunnel-browser.sh'), 'utf8').replace(/^#.*$/gm, '');

  assert.doesNotMatch(code, /kubectl|9223|9222|\bwhile\b/, 'and it opens none');
});
