// The stand of the machine chats' two test files (machines-c9-restore, machines-c9-wake): agents-api over a folder of
// the test's own, and one machine, signed in to. The machine is a stand-in ssh that runs its side here, as
// machines-a3-chat.test.mjs's does, and its CLIs are the restore rig's (fixtures/restore-rig/), which write their
// transcripts as the real ones do.
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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
export const TOKEN = 'c'.repeat(64);
export const MID = 'fghij67890';
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export let dir;
export let port;
export let agents;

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
export async function until(check, what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    const got = await check();

    if (got) {
      return got;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

export async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
  });

  return { status: res.status, body: await res.json() };
}

const seedDir = () => path.join(dir, 'seed');
export const machineHome = () => path.join(dir, 'homes', 'dev');
export const holder = (conv) => path.join(machineHome(), '.workbench', MID, conv);
export const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

/** agents-api on the test's folders; resolves once it listens. */
export async function startAgents() {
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
export async function restart(id, signal = 'SIGTERM') {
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
export async function pageState(id, cli, adapter, check, what) {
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
export const view = (state) => ({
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
export const said = (v) => v.turns.flatMap((t) => t.said || []);
export const done = (n) => (s) => s.phase === 'idle' && !s.turns.some((t) => t.status === 'working') && (s.turns.at(-1)?.text || '').includes(`All ${ n } done.`);
export const steps = (n) => [...Array.from({ length: n }, (_, i) => `Done ${ i + 1 }.`), `All ${ n } done.`];
