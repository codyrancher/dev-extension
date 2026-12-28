/**
 * The restore rig for machine chats (C9): what a page is given for a machine's structured chat before agents-api
 * restarts and after it, for claude (stream-json) and agy (ACP). On a machine the CLI goes on while agents-api is down,
 * so a turn running at a restart is still running after it: the restored chat says so, takes the rest of it, and ends
 * it, every step once. The machine is this test's own (a stand-in ssh runs its side here, as machines-a3-chat.test.mjs
 * does), and its CLIs the restore rig's stand-ins (fixtures/restore-rig/), which write their transcripts as the real
 * ones do.
 *
 * SIGTERM is a release's restart (state-api.sh): the chat keeps what it has drawn as of the byte it has had
 * (machine-transport.mjs, detach) and the next agents-api goes on from both. SIGKILL keeps nothing: the chat is read
 * back from the machine's transcript, and what it says after the byte it had comes in one turn that its end ends.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chatSocketQuery } from '../chat-socket.mjs';
import { CLAUDE_MODELS } from '../seed/claude-defaults.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';
import { pageTurns } from './page-turns-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RIG = path.join(PKG, 'tests/fixtures/restore-rig');
const TOKEN = 'c'.repeat(64);
const MID = 'fghij67890';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let dir;
let port;
let agents;

// As machines-a3-chat.test.mjs's: a master makes its socket and stays while it is there; a client runs its command as
// the config's User, in that user's home, with its own stdin.
// Its master ends with this process too: a run cut off left one looping for days.
const FAKE_SSH = `#!/bin/sh
for a; do last=$a; done
sock=; op=; master=; cfg=
while [ $# -gt 0 ]; do
  case $1 in
    -S) sock=$2; shift ;;
    -O) op=$2; shift ;;
    -F) cfg=$2; shift ;;
    -M) master=1 ;;
    -o) shift ;;
  esac
  shift
done
if [ "$op" = check ]; then [ -e "$sock" ]; exit $?; fi
if [ "$op" = exit ]; then rm -f "$sock"; exit 0; fi
if [ -n "$master" ]; then : > "$sock"; while [ -e "$sock" ] && kill -0 ${ process.pid } 2>/dev/null; do sleep 0.1; done; exit 255; fi
[ -e "$sock" ] || { echo 'user@host: Permission denied (publickey).' >&2; exit 255; }
HOME=$HOME/$(sed -n 's/^User //p' "$cfg"); export HOME
cd "$HOME" || exit 1
exec /bin/sh -c "$last"
`;

// As long as a loaded run needs: a wait is never the thing tested.
async function until(check, what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const got = await check();

    if (got) {
      return got;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
  });

  return { status: res.status, body: await res.json() };
}

const seedDir = () => path.join(dir, 'seed');
const machineHome = () => path.join(dir, 'homes', 'dev');
const holder = (conv) => path.join(machineHome(), '.workbench', MID, conv);
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** agents-api on the test's folders; resolves once it listens. */
async function startAgents() {
  agents = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seedDir(), 'state-api.mjs')], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TMUX'))),
      PATH:                         `${ path.join(dir, 'bin') }:${ process.env.PATH }`,
      HOME:                         path.join(dir, 'homes'),
      CLAUDE_HARNESS_API:           'http://127.0.0.1:1',
      STATE_API_PORT:               String(port),
      STATE_API_SEED:               seedDir(),
      STATE_API_TOKEN_FILE:         path.join(dir, 'token'),
      STATE_API_AGENT_ROOT:         path.join(dir, 'agent'),
      STATE_API_WORKSPACES:         path.join(dir, 'workspaces'),
      STATE_API_PROC:               path.join(dir, 'proc'),
      STATE_API_STRUCTURED_IDLE_MS: '3600000',
    },
    stdio: ['ignore', 'ignore', fs.openSync(path.join(dir, 'agents.log'), 'a')],
  });
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
}

/**
 * SIGTERM is a release's restart; SIGKILL leaves agents-api no moment to keep anything. Up again either way, and on
 * once chat `id` is attached again: a message typed before then is refused (as one is in the pod), so a check of what
 * the page is given waits for the chat itself, not for what was kept of it.
 */
async function restart(id, signal = 'SIGTERM') {
  const log = path.join(dir, 'agents.log');
  const attached = () => read(log).split(`restored structured session ${ id } (`).length;
  const had = attached();
  const gone = new Promise((resolve) => agents.on('exit', resolve));

  agents.kill(signal);
  await gone;
  await startAgents();
  await until(() => attached() > had, `${ id } attached again`);
}

before(async() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-c9-'));
  const w = path.join(dir, 'agent');

  for (const sub of ['seed', 'bin', 'agent/sessions', 'agent/conversations', 'agent/.home', 'workspaces', 'proc', 'homes/dev/proj', 'homes/dev/.local/bin']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  for (const name of fs.readdirSync(path.join(PKG, 'seed/agent')).filter((n) => /\.(mjs|py)$/.test(n) || n === 'machine-askpass.sh')) {
    fs.copyFileSync(path.join(PKG, 'seed/agent', name), path.join(seedDir(), name));
  }
  for (const shared of ['machine-paths.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs', 'agy-state.mjs', 'seed/claude-defaults.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seedDir(), path.basename(shared)));
  }
  fs.writeFileSync(path.join(seedDir(), 'sessions.sh'), fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seedDir() }/sessions.sh`), { mode: 0o755 });
  fs.writeFileSync(path.join(seedDir(), 'shell.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  for (const cli of ['claude', 'agy']) {
    // Never here: a machine's CLI runs on the machine.
    fs.writeFileSync(path.join(dir, 'bin', cli), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(machineHome(), '.local/bin', cli), `#!/bin/sh\nexec ${ process.execPath } ${ path.join(RIG, cli) } "$@"\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(dir, 'bin/tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin/kubectl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', path.join(dir, 'hostkey')]);
  const hostLine = fs.readFileSync(path.join(dir, 'hostkey.pub'), 'utf8').trim().split(' ').slice(0, 2).join(' ');

  fs.writeFileSync(path.join(dir, 'bin/ssh'), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin/ssh-keyscan'), `#!/bin/sh\necho "host ${ hostLine }"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  fs.writeFileSync(path.join(dir, 'token'), TOKEN, { mode: 0o600 });
  port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();

      probe.close(() => resolve(free));
    });
  });
  await startAgents();
  assert.equal((await post('/machines/key', { id: MID, name: 'dev' })).status, 200);
  const scanned = (await post('/machines/scan', { id: MID, host: 'host', port: 22 })).body;

  assert.equal((await post('/machines/pin', { id: MID, host: 'host', port: 22, type: scanned.type, key: scanned.key })).status, 200);
  assert.equal((await post('/machines/check', { id: MID, host: 'host', port: 22, user: 'dev', signIn: 'key' })).body.state, 'connected');
});

after(async() => {
  agents?.kill('SIGKILL');
  if (dir) {
    for (const conv of fs.existsSync(path.join(machineHome(), '.workbench', MID)) ? fs.readdirSync(path.join(machineHome(), '.workbench', MID)) : []) {
      for (const name of ['pid', 'tpid']) {
        try {
          process.kill(Number(read(path.join(holder(conv), name))), 'SIGKILL');
        } catch {}
      }
    }
    for (const sock of fs.existsSync(path.join(dir, 'agent/.machines', MID)) ? fs.readdirSync(path.join(dir, 'agent/.machines', MID)).filter((n) => /^m\d+$/.test(n)) : []) {
      fs.rmSync(path.join(dir, 'agent/.machines', MID, sock), { force: true });
    }
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** The states a page opening the chat now is given, until `check` holds of one: a page load's. */
async function pageState(id, cli, adapter, check, what) {
  const url = `ws://127.0.0.1:${ port }/conversations/chat?id=${ id }&${ chatSocketQuery({
    off: 0, soff: 0, sub: '', proj: '-workspace-conversations', home: path.join(dir, 'agent/.home'), cli, adapter,
  }) }`;
  const ws = new WebSocket(url, { headers: { 'x-state-token': TOKEN } });
  const states = [];
  const had = pageTurns();

  ws.onmessage = (event) => {
    const frame = had(JSON.parse(event.data));

    frame.kind === 'adapter_state' && states.push(frame.state);
  };
  ws.onerror = () => {};
  try {
    return await until(() => states.findLast(check), what);
  } finally {
    ws.close();
  }
}

const STEP = /Done \d+\.|All \d+ done\.|Reply: \w+/g;
/** What the page draws of a chat: each turn's words (the steps, in order), its tool calls and how it ended. */
const view = (state) => ({
  phase: state.phase,
  model: state.model,
  // The turn running, which the page times ("working since"): none once it ends.
  turn:  state.turnId || null,
  turns: state.turns.map((t) => (t.role === 'user'
    ? { role: 'user', text: t.text }
    : {
      role: 'assistant', said: t.text.match(STEP) || [], tools: (t.toolCalls || []).length, status: t.status,
    })),
});
const said = (v) => v.turns.flatMap((t) => t.said || []);
const done = (n) => (s) => s.phase === 'idle' && !s.turns.some((t) => t.status === 'working') && (s.turns.at(-1)?.text || '').includes(`All ${ n } done.`);
const steps = (n) => [...Array.from({ length: n }, (_, i) => `Done ${ i + 1 }.`), `All ${ n } done.`];
let made = 0;

for (const [cli, adapter, model] of [['claude', 'stream-json', 'claude-stand-in-5'], ['agy', 'acp', 'agy-stand-in-model']]) {
  /** A machine chat on the stand-in, started, and its holder's `out` on the machine. */
  const begin = async() => {
    const folder = path.join(machineHome(), 'proj');
    const { body } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });

    assert.equal(body.id, `m-rig-${ ++made }`, JSON.stringify(body));
    assert.equal((await post('/conversations/start', { id: body.id, cli })).status, 200);

    return { id: body.id, out: () => read(path.join(holder(body.id), 'out')) };
  };
  const type = async(id, text) => {
    const typed = await post('/conversations/type', { id, text });

    assert.equal(typed.status, 200, JSON.stringify(typed.body));
  };

  test(`machine ${ cli }: a restart after a turn of several steps gives the page the chat it had`, async() => {
    const { id } = await begin();

    await type(id, 'STEPS 4 40');
    const was = view(await pageState(id, cli, adapter, done(4), 'the turn to end'));

    assert.deepEqual(said(was), steps(4), 'the live chat itself');
    assert.equal(was.model, model);
    await restart(id);
    // Every turn, every text once and in order, the tool calls, idle, and the model its replies ran on.
    assert.deepEqual(view(await pageState(id, cli, adapter, done(4), 'the restored state')), was);
    // Mutations: nothing kept at the detach, or the kept state not read - the history read back (agy's text joined,
    // claude's model the launch's).
  });

  test(`machine ${ cli }: rested, the chat draws its turns from the history cached here, and the machine is not asked`, async() => {
    const { id } = await begin();

    await type(id, 'STEPS 3 40');
    const was = view(await pageState(id, cli, adapter, done(3), 'the turn to end'));

    assert.equal((await post('/conversations/rest', { id })).status, 200);
    await until(() => fs.existsSync(path.join(dir, 'agent/sessions', `${ id }.resting`)), 'the rest');
    // The machine out of reach, and every ask of it written down: a resting chat is read here or not at all.
    const ssh = path.join(dir, 'bin/ssh');
    const asked = path.join(dir, `asked-${ id }`);

    fs.renameSync(ssh, `${ ssh }.kept`);
    fs.writeFileSync(ssh, `#!/bin/sh\necho "$*" >> ${ asked }\nexit 255\n`, { mode: 0o755 });
    try {
      const rested = await pageState(id, cli, adapter, (s) => s.resting, 'the resting chat');

      assert.deepEqual(view(rested).turns, was.turns, 'every turn, as the live chat had it');
      assert.equal(read(asked), '', 'the machine is not asked');
    } finally {
      fs.renameSync(`${ ssh }.kept`, ssh);
    }
    // Mutation: the page's home and the pod's folder for it, as a pod chat's - no turns ("Nothing has been said yet").
  });

  test(`machine ${ cli }: a restart in the middle of a turn says it is working, then takes the rest of it, every step once, a message sent meanwhile after it, and a restart after it changes nothing`, async() => {
    const { id, out } = await begin();
    let ended;

    // Twice: a turn on its own, and one with a message sent while it runs, which waits for it as with no restart.
    for (const [n, typed, said2, all, turns] of [[6, '', 1, steps(6), 2], [4, 'hello', 2, [...steps(6), ...steps(4), 'Reply: hello'], 6]]) {
      await type(id, `STEPS ${ n } 2000`);
      await until(() => (out().match(/Done 2\./g) || []).length === said2, 'two steps said on the machine');
      await restart(id);
      const running = view(await pageState(id, cli, adapter, (s) => s.turns.at(-1)?.role === 'assistant', 'the restored state'));

      // Not "Interrupted before replying", not idle with Stop gone: the turn is running on the machine.
      assert.equal(running.phase, 'working', JSON.stringify(running));
      assert.equal(running.turns.at(-1).status, 'working');
      typed && await type(id, typed);
      ended = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === turns, 'the turns to end'));
      assert.deepEqual(said(ended), all, 'each step once, in order, none lost');
      const turn = ended.turns[ended.turns.length - (typed ? 3 : 1)];

      assert.deepEqual([turn.tools, turn.status, ended.turn, ended.model], [n, 'completed', null, model]);
    }
    await restart(id);
    assert.deepEqual(view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 6, 'the state after a restart')), ended);
    // And it goes on.
    await type(id, 'again');
    const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 8, 'the next turn'));

    assert.deepEqual(said(next), [...said(ended), 'Reply: again']);
    if (cli === 'agy') {
      // One agy hears four agents-apis here: an answer still due to the last one must not be taken for one of this
      // one's, so no request id is used twice in all it is sent.
      const ids = read(path.join(holder(id), 'in')).split('\n').filter((l) => l.includes('"method"')).map((l) => JSON.parse(l).id).filter((n) => n !== undefined);

      assert.ok(ids.length >= 7, ids.join());
      assert.equal(new Set(ids).size, ids.length, `request ids: ${ ids.join() }`);
    }
    // Mutations: the running turn not taken back - its frames in a turn each, the text twice, working for ever; agy's
    // ids from 1; the phase idle at the start's end; the kept turn's end leaving it working or running, or not sending
    // what waited.
  });

  test(`machine ${ cli }: its CLI gone on the machine in the middle of a turn kept across a restart is said interrupted, and the chat goes on (10045)`, async() => {
    const { id, out } = await begin();

    await type(id, 'STEPS 8 1500');
    await until(() => out().includes('Done 2.'), 'two steps said on the machine');
    await restart(id);
    await until(() => out().includes('Done 3.'), 'a step said with this agents-api attached');
    process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
    const cut = view(await pageState(id, cli, adapter, (s) => s.turns.at(-1)?.role === 'assistant' && s.turns.at(-1).status !== 'working', 'the turn to end'));

    // Not an error, and not a turn that ended quietly: the page says it stopped before it finished, with Continue.
    assert.deepEqual([cut.turn, cut.turns.length, cut.turns.at(-1).status], [null, 2, 'interrupted'], JSON.stringify(cut));
    assert.deepEqual(said(cut), steps(8).slice(0, said(cut).length));
    assert.ok(said(cut).includes('Done 3.'), said(cut).join(' '));
    await type(id, 'again');
    const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 4, 'the next turn'));

    assert.deepEqual(said(next), [...said(cut), 'Reply: again']);
  });
}

/** A page's chat socket on chat `id`: every frame it is sent, and `cmd` to send one of the page's commands. */
function chatSocket(id, cli, adapter) {
  const url = `ws://127.0.0.1:${ port }/conversations/chat?id=${ id }&${ chatSocketQuery({
    off: 0, soff: 0, sub: '', proj: '-workspace-conversations', home: path.join(dir, 'agent/.home'), cli, adapter,
  }) }`;
  const ws = new WebSocket(url, { headers: { 'x-state-token': TOKEN } });
  const frames = [];
  const times = [];
  const had = pageTurns();
  let openedAt = 0;

  ws.onopen = () => (openedAt = Date.now());
  ws.onmessage = (event) => frames.push(had(JSON.parse(event.data))) && times.push(Date.now());
  ws.onerror = () => {};

  return {
    frames,
    // Its states, and how long after its open the first came.
    states: () => frames.filter((f) => f.kind === 'adapter_state').map((f) => f.state),
    firstIn: () => times[frames.findIndex((f) => f.kind === 'adapter_state')] - openedAt,
    open: until(() => ws.readyState === 1, 'the chat socket to open'),
    cmd:  (got) => ws.send(JSON.stringify(got)),
    close: () => ws.close(),
  };
}

test('machine agy: a message that starts an agy slow to open its session says waking, and goes once though its page took the socket for lost meanwhile (10046)', async() => {
  const [cli, adapter] = ['agy', 'acp'];
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });
  const slow = path.join(machineHome(), '.agy-open-ms');

  made += 1;
  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'first' });
  await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 2, 'the first reply');
  const a = chatSocket(id, cli, adapter);

  try {
    await a.open;
    await until(() => a.frames.some((f) => f.kind === 'adapter_state' && f.state.phase === 'idle'), 'page A to have the chat');
    // To an agy that runs: no waking said.
    a.cmd({ cmd: 'send_turn', text: 'second', cmdId: 'a-0' });
    assert.equal((await until(() => a.frames.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'a-0'), 'the ack to a running agy')).ok, true);
    await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.at(-1)?.text?.includes('Reply: second'), 'the second reply');
    assert.equal(a.frames.some((f) => f.state?.waking), false);
    // agy gone on the machine, and the next one opens its session 4 s after it starts, as agy waits on its backend.
    fs.writeFileSync(slow, '4000');
    process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
    await until(() => a.frames.some((f) => f.kind === 'adapter_state' && f.state.phase === 'gone'), 'page A to see agy gone');
    a.cmd({ cmd: 'send_turn', text: 'again', cmdId: 'a-1' });
    // Waking, as a warm's start says: the page's own waking state, not a chat gone quiet.
    await until(() => a.frames.some((f) => f.kind === 'adapter_state' && f.state.waking === true), 'page A to be told it wakes');
    assert.equal(a.frames.some((f) => f.cmdId === 'a-1'), false, 'no ack before agy has the turn');
    // Page A gives up on its ack and opens another socket, B, which sends the message again (SEND_TURN_ACK_MS).
    a.close();
    const b = chatSocket(id, cli, adapter);

    try {
      await b.open;
      await until(() => b.frames.some((f) => f.kind === 'adapter_state'), 'page B to have a state');
      b.cmd({ cmd: 'send_turn', text: 'again', cmdId: 'b-1' });
      await until(() => b.frames.some((f) => f.kind === 'adapter_state' && f.state.waking === true), 'page B to be told it wakes');
      const ack = await until(() => b.frames.find((f) => f.kind === 'adapter_ack' && f.cmdId === 'b-1'), 'the ack, once agy has the turn');

      assert.equal(ack.ok, true, JSON.stringify(ack));
      const states = b.frames.filter((f) => f.kind === 'adapter_state').map((f) => f.state);

      // Waking until agy has the session: no state between says otherwise, as one would end the page's waking line.
      assert.equal(states[states.findIndex((st) => st.waking) + 1]?.phase, 'idle', JSON.stringify(states.map((st) => st.phase)));
      const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.at(-1)?.text?.includes('Reply: again'), 'the reply'));

      // Once: page A's send, whose socket went, is not run as well.
      assert.deepEqual(next.turns.filter((t) => t.role === 'user').map((t) => t.text), ['first', 'second', 'again']);
      await sleep(500);
      assert.deepEqual(view(await pageState(id, cli, adapter, (s) => s.phase === 'idle', 'the chat after')).turns.filter((t) => t.role === 'user').length, 3);
      // Gone again, and its session not to be had: waking, then gone as the reopen failed, and the message refused with
      // its code, which the page draws "not sent" with Send again (drainHeld).
      fs.rmSync(slow);
      const sessionId = states.at(-1).sessionId;

      const live = b.frames.length;

      process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
      await until(() => b.frames.slice(live).some((f) => f.state?.phase === 'gone'), 'page B to see agy gone');
      await sleep(200);
      fs.rmSync(path.join(machineHome(), '.gemini', 'antigravity-cli', 'brain', sessionId), { recursive: true });
      const from = b.frames.length;

      b.cmd({ cmd: 'send_turn', text: 'lost', cmdId: 'b-2' });
      const refused = await until(() => b.frames.find((f) => f.cmdId === 'b-2'), 'the refusal');
      const after = b.frames.slice(from).filter((f) => f.kind === 'adapter_state').map((f) => f.state);

      assert.deepEqual([refused.ok, refused.code], [false, 'resume-failed'], JSON.stringify(refused));
      assert.deepEqual(after.map((st) => [!!st.waking, st.phase, st.closedReason || '']), [[true, 'gone', ''], [false, 'gone', 'resume-failed']]);
    } finally {
      b.close();
    }
  } finally {
    a.close();
    fs.rmSync(slow, { force: true });
  }
});

test('machine agy: a chat opened on an agy that went wakes it: each socket says waking at once and never gone, a message meanwhile goes once agy has the session; one whose open fails is refused, never asked, and Send again goes once (10046)', async() => {
  const [cli, adapter] = ['agy', 'acp'];
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });
  const slow = path.join(machineHome(), '.agy-open-ms');
  const asked = path.join(machineHome(), '.agy-asked');
  const sockets = [];
  const socket = async() => {
    const s = chatSocket(id, cli, adapter);

    sockets.push(s);
    await s.open;

    return s;
  };
  const log = () => read(asked).split('\n').filter(Boolean);
  // Its session reopened: by resume or load, whichever the adapter asks.
  const opens = (said) => log().filter((l) => new RegExp(`^${ said } session/(resume|load)$`).test(l));
  // Gone on the machine, its next agy opening its session `ms` after it starts.
  const kill = async(s, ms) => {
    const from = s.frames.length;

    fs.writeFileSync(slow, String(ms));
    fs.rmSync(asked, { force: true });
    process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
    await until(() => s.frames.slice(from).some((f) => f.state?.phase === 'gone'), 'agy gone');
  };
  // A socket opened in the wake: its first state at once, waking, and every state waking until agy is idle.
  const woke = (s) => {
    const states = s.states();
    const idle = states.findIndex((st) => st.phase === 'idle');

    assert.ok(s.firstIn() < 1_000, `its first state ${ s.firstIn() } ms after its open`);
    assert.ok(idle > 0, JSON.stringify(states.map((st) => st.phase)));
    assert.deepEqual(states.slice(0, idle).map((st) => [st.phase, st.waking]), states.slice(0, idle).map(() => ['gone', true]));
  };
  const users = async() => view(await pageState(id, cli, adapter, (st) => st.phase === 'idle', 'the chat')).turns.filter((t) => t.role === 'user').map((t) => t.text);

  made += 1;
  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'first' });
  await pageState(id, cli, adapter, (st) => st.phase === 'idle' && st.turns.length === 2, 'the first reply');
  try {
    const a = await socket();

    await until(() => a.states().some((st) => st.phase === 'idle'), 'page A to have the chat');
    await kill(a, 3000);
    // The page reloaded: its new socket's open wakes agy, and a second socket joins the wake, which sends Continue.
    a.close();
    const b = await socket();

    await sleep(1_000);
    const c = await socket();

    c.cmd({ cmd: 'send_turn', text: 'Continue.', cmdId: 'c-1' });
    const sent = await until(() => c.frames.find((f) => f.cmdId === 'c-1'), 'the ack');

    assert.equal(sent.ok, true, JSON.stringify(sent));
    woke(b);
    woke(c);
    await pageState(id, cli, adapter, (st) => st.phase === 'idle' && st.turns.at(-1)?.text === 'Reply: Continue.', 'the reply');
    // agy asked the prompt after it answered the open, and once.
    assert.ok(opens('answered').length === 1 && log().indexOf(opens('answered')[0]) < log().indexOf('asked session/prompt'), log().join(', '));
    assert.equal(log().filter((l) => l === 'asked session/prompt').length, 1);
    assert.deepEqual(await users(), ['first', 'Continue.']);

    // Again, and its session not there to open: the message sent in the wake is refused with the open's code, and agy
    // was never asked it.
    const session = path.join(machineHome(), '.gemini', 'antigravity-cli', 'brain', b.states().at(-1).sessionId);

    await kill(c, 1500);
    fs.renameSync(session, `${ session }.aside`);
    b.close();
    c.close();
    const d = await socket();

    d.cmd({ cmd: 'send_turn', text: 'lost', cmdId: 'd-1' });
    const refused = await until(() => d.frames.find((f) => f.cmdId === 'd-1'), 'the refusal');

    assert.deepEqual([refused.ok, refused.code], [false, 'resume-failed'], JSON.stringify(refused));
    assert.deepEqual([d.states()[0].waking, d.states().at(-1).waking, d.states().at(-1).closedReason], [true, undefined, 'resume-failed']);
    assert.equal(log().includes('asked session/prompt'), false, log().join(', '));
    assert.equal(opens('asked').length, 1, `one open for both: ${ log().join(', ') }`);
    // Send again, once the session is there: it goes, once.
    fs.renameSync(`${ session }.aside`, session);
    d.cmd({ cmd: 'send_turn', text: 'lost', cmdId: 'd-2' });
    assert.equal((await until(() => d.frames.find((f) => f.cmdId === 'd-2'), 'the second ack')).ok, true);
    await pageState(id, cli, adapter, (st) => st.phase === 'idle' && st.turns.at(-1)?.text === 'Reply: lost', 'its reply');
    assert.equal(log().filter((l) => l === 'asked session/prompt').length, 1);
    assert.deepEqual(await users(), ['first', 'Continue.', 'lost']);
  } finally {
    sockets.forEach((s) => s.close());
    fs.rmSync(slow, { force: true });
    fs.rmSync(asked, { force: true });
  }
});

test('machine agy: a turn whose agy ended while agents-api was down is said interrupted, and the chat goes on with a new agy', async() => {
  const [cli, adapter] = ['agy', 'acp'];
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });

  made += 1;
  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'STEPS 6 2000' });
  await until(() => read(path.join(holder(id), 'out')).includes('Done 2.'), 'two steps said on the machine');
  // agents-api down, and agy with it on the machine: at the next attach its holder starts a new one (`new`).
  const log = path.join(dir, 'agents.log');
  const had = read(log).split(`restored structured session ${ id } (`).length;
  const gone = new Promise((resolve) => agents.on('exit', resolve));

  agents.kill('SIGTERM');
  await gone;
  process.kill(Number(read(path.join(holder(id), 'pid'))), 'SIGKILL');
  await until(() => fs.existsSync(path.join(holder(id), 'exit')), 'the holder to see agy end');
  await startAgents();
  await until(() => read(log).split(`restored structured session ${ id } (`).length > had, `${ id } attached again`);
  const cut = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 2, 'the restored state'));

  // What it said after the byte the last agents-api had went with its holder: the steps up to there, in order.
  assert.deepEqual([cut.turn, cut.turns[1].status, said(cut).slice(0, 1)], [null, 'interrupted', ['Done 1.']]);
  assert.deepEqual(said(cut), steps(6).slice(0, said(cut).length));
  // The new agy was opened as any is, in the chat's session, and the chat goes on in it.
  const [init, reopen] = read(path.join(holder(id), 'in')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  assert.equal(init.method, 'initialize');
  assert.match(reopen.method, /^session\/(resume|load)$/);
  assert.equal(reopen.params.sessionId, read(path.join(dir, 'agent/sessions', `${ id }.id`)).trim());
  await post('/conversations/type', { id, text: 'again' });
  const next = view(await pageState(id, cli, adapter, (s) => s.phase === 'idle' && s.turns.length === 4, 'the next turn'));

  assert.deepEqual(said(next), [...said(cut), 'Reply: again']);
  // Mutations: the holder taken as live (nothing opens the new agy), or the kept prompt left waiting (working for ever).
});

test('machine claude: a chat whose history cannot be copied at its rest rests all the same', async() => {
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter: 'stream-json' });

  made += 1;
  assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
  await post('/conversations/type', { id, text: 'STEPS 1 40' });
  await pageState(id, 'claude', 'stream-json', done(1), 'the turn to end');
  // Its claude was given the models its aliases run (claude-defaults.mjs), the machine's env naming none.
  const environ = fs.readFileSync(`/proc/${ read(path.join(holder(id), 'pid')).trim() }/environ`, 'utf8').split('\0');

  assert.deepEqual(Object.entries(CLAUDE_MODELS).filter(([key, value]) => environ.includes(`${ key }=${ value }`)).length, 2, environ.filter((e) => /^ANTHROPIC/.test(e)).join(' '));
  // Its cache made a file, so the copy into it fails.
  const cache = path.join(dir, 'agent/.machine-cache', id);

  fs.rmSync(cache, { recursive: true, force: true });
  fs.writeFileSync(cache, '');
  assert.equal((await post('/conversations/rest', { id })).status, 200);
  assert.ok(fs.existsSync(path.join(dir, 'agent/sessions', `${ id }.resting`)));
  assert.match(read(path.join(dir, 'agents.log')), new RegExp(`RESTED ${ id } stream-json rest`));
  // Mutation: the copy's failure not caught - the rest answers 500 and the agent is left running.
});

test('machine claude: an agents-api killed in the middle of a turn keeps nothing, and the rest of the turn comes in one turn that its end ends', async() => {
  const cli = 'claude';
  const adapter = 'stream-json';
  const folder = path.join(machineHome(), 'proj');
  const { body: { id } } = await post('/conversations/new', { machine: { id: MID, workspace: 'rig', folder }, adapter });

  made += 1;
  assert.equal((await post('/conversations/start', { id, cli })).status, 200);
  await post('/conversations/type', { id, text: 'STEPS 6 1500' });
  await until(() => read(path.join(holder(id), 'out')).includes('Done 2.'), 'two steps said on the machine');
  await restart(id, 'SIGKILL');
  const ended = view(await pageState(id, cli, adapter, done(6), 'the turn to end'));
  const words = said(ended);

  // Nothing stuck working, and nothing lost. What claude said between the byte the killed agents-api had and the
  // restart can be both in the history read back and in the turn after it: that is what keeping the state is for.
  assert.equal(ended.phase, 'idle');
  assert.deepEqual([...new Set(words)], steps(6));
  assert.equal(ended.model, 'claude-stand-in-5');
  // Mutation: no turn of claude's own after an attach - a turn a frame, the last working for ever.
});
