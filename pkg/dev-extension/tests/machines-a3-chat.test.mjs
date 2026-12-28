/**
 * Machines A3 through agents-api itself: a machine workspace's conversation made, started and typed into over the real
 * state-api.mjs and machine-ssh.mjs, with a stand-in ssh first on its PATH that runs the machine's side here, in a
 * home of the `User` its config names, where the claude stand-in is installed in ~/.local/bin.
 *
 * What it shows: the CLI runs on the machine, in the folder, under the holder and not under agents-api (C1), with no
 * pod connection asked for (C3); agents-api stopping leaves it running, and the next agents-api attaches to it by
 * offset and does not start another (C9); ending the conversation ends it there and removes its files (C10).
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const STUB = path.join(PKG, 'tests/fixtures/machine-stubs/claude');
const TOKEN = 'e'.repeat(64);
const MID = 'abcde12345';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let dir;
let port;
let agents;

// A master makes its socket and stays while it is there; a client runs its command as the config's User, in that
// user's home, with its own stdin.
const FAKE_SSH = `#!/bin/sh
for a; do last=$a; done
sock=; op=; master=; cfg=
while [ $# -gt 0 ]; do
  case $1 in
    -S) sock=$2; shift ;;
    -O) op=$2; shift ;;
    -F) cfg=$2; shift ;;
    -M) master=1 ;;
    -tt) echo "$*" >> "$HOME/tty-asked" ;;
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

async function until(check, what, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (await check()) {
      return;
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
/** What of conversation `id` is in the pod: its records beside the sessions, its directory, and its history's copy. */
const leftHere = (id) => [
  ...fs.readdirSync(path.join(dir, 'agent/sessions')).filter((n) => n === id || n.startsWith(`${ id }.`)),
  ...(fs.existsSync(path.join(dir, 'agent/.machine-cache', id)) ? ['.machine-cache'] : []),
];
const alive = (pid) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

/** agents-api on the test's folders; resolves once it listens. */
async function startAgents() {
  agents = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seedDir(), 'state-api.mjs')], {
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('TMUX'))),
      PATH:                 `${ path.join(dir, 'bin') }:${ process.env.PATH }`,
      HOME:                 path.join(dir, 'homes'),
      CLAUDE_HARNESS_API:   'http://127.0.0.1:1',
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seedDir(),
      STATE_API_TOKEN_FILE: path.join(dir, 'token'),
      STATE_API_AGENT_ROOT: path.join(dir, 'agent'),
      STATE_API_WORKSPACES: path.join(dir, 'workspaces'),
      STATE_API_PROC:       path.join(dir, 'proc'),
      STATE_API_MACHINE_AGENTS: path.join(dir, 'machine-agents'),
    },
    stdio: ['ignore', 'ignore', fs.openSync(path.join(dir, 'agents.log'), 'a')],
  });
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
}

before(async() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a3-c-'));
  const w = path.join(dir, 'agent');

  for (const sub of ['seed', 'bin', 'agent/sessions', 'agent/conversations', 'agent/.home', 'workspaces', 'proc', 'homes/dev/proj', 'homes/dev/.local/bin']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
  }
  for (const name of fs.readdirSync(path.join(PKG, 'seed/agent')).filter((n) => /\.(mjs|py)$/.test(n) || n === 'machine-askpass.sh')) {
    fs.copyFileSync(path.join(PKG, 'seed/agent', name), path.join(seedDir(), name));
  }
  for (const shared of ['machine-paths.mjs', 'chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seedDir(), path.basename(shared)));
  }
  fs.writeFileSync(path.join(seedDir(), 'sessions.sh'), fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seedDir() }/sessions.sh`), { mode: 0o755 });
  // Anything started in the pod leaves a mark: a machine's conversation never does.
  fs.writeFileSync(path.join(seedDir(), 'shell.sh'), `#!/bin/sh\necho "$1" >> ${ dir }/pod-pane\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin/claude'), `#!/bin/sh\necho "$@" >> ${ dir }/pod-claude\nexit 1\n`, { mode: 0o755 });
  // The pod's connection helper, which a pod chat asks at every start (claude-stream-connection.mjs): never a machine's.
  fs.writeFileSync(path.join(seedDir(), 'claude-platform-env.mjs'), `import fs from 'node:fs';\nfs.appendFileSync(${ JSON.stringify(path.join(dir, 'pod-connection')) }, process.argv.slice(2).join(' ') + '\\n');\n`);
  // As the real one with nothing running: a failure that says nothing is not an answer (state-api.mjs, listedHere).
  fs.writeFileSync(path.join(dir, 'bin/tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'bin/kubectl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(machineHome(), '.local/bin/claude'), `#!/bin/sh\nexec ${ process.execPath } ${ STUB } "$@"\n`, { mode: 0o755 });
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
    for (const sock of fs.readdirSync(path.join(dir, 'agent/.machines', MID)).filter((n) => /^m\d+$/.test(n))) {
      fs.rmSync(path.join(dir, 'agent/.machines', MID, sock), { force: true });
    }
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a machine chat runs its CLI on the machine; agents-api stopping leaves it there, the next attaches to it, and an end ends it (C1, C3, C9, C10)', async() => {
  const folder = path.join(machineHome(), 'proj');
  const made = await post('/conversations/new', { machine: { id: MID, workspace: 'lab', folder }, adapter: 'stream-json' });

  assert.equal(made.body.id, 'm-lab-1', JSON.stringify(made.body));
  const id = made.body.id;
  const out = () => read(path.join(holder(id), 'out'));

  assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
  assert.equal((await post('/conversations/type', { id, text: 'STUB_HOSTNAME' })).status, 200);
  await until(() => out().includes(folder), 'the folder said from the machine');
  const pid = Number(read(path.join(holder(id), 'pid')));

  // C1: on the machine, in the folder, under the holder, and not a child of agents-api.
  assert.equal(fs.readlinkSync(`/proc/${ pid }/cwd`), fs.realpathSync(folder));
  assert.notEqual(Number(read(`/proc/${ pid }/stat`).split(') ')[1].split(' ')[1]), agents.pid);
  assert.match(read(`/proc/${ pid }/environ`), /HOME=[^\0]*\/homes\/dev\0/);
  assert.doesNotMatch(read(`/proc/${ pid }/environ`), /(^|\0)(STATE_API_|CLAUDE_HARNESS_API)/, 'nothing of agents-api\'s environment');
  assert.equal(read(path.join(dir, 'homes/tty-asked')), '', 'a chat\'s ssh asks for no terminal');
  // C3: nothing of the pod's claude: no claude run here, no pane, and no connection record written for it.
  assert.equal(read(path.join(dir, 'pod-claude')), '');
  assert.equal(read(path.join(dir, 'pod-pane')), '');
  assert.equal(read(path.join(dir, 'pod-connection')), '', 'the pod\'s connection helper is never asked');

  // C9: a turn running, agents-api told to stop.
  assert.equal((await post('/conversations/type', { id, text: 'STUB_SLOW 10 300' })).status, 200);
  await until(() => (out().match(/tick \d+\/10/g) || []).length >= 2, 'two ticks');
  const stopped = new Promise((resolve) => agents.on('exit', resolve));

  agents.kill('SIGTERM');
  await stopped;
  assert.ok(alive(pid), 'the CLI goes on on the machine');
  // The byte it had, and on the line after it what the chat had drawn (C9's restore, machines-c9-restore.test.mjs).
  const had = parseInt(read(path.join(dir, 'agent/sessions', `${ id }.machine-offset`)));

  assert.ok(had > 0 && had <= out().length, `the offset kept: ${ had }`);
  await startAgents();
  await until(() => out().includes('"result"') && out().includes('tick 10/10'), 'the turn to finish');
  await until(() => parseInt(read(path.join(dir, 'agent/sessions', `${ id }.machine-offset`))) === fs.statSync(path.join(holder(id), 'out')).size, 'all of it read');
  assert.equal(Number(read(path.join(holder(id), 'pid'))), pid, 'attached to, not started again');
  // Its history, copied from the machine into the cache home before the attach.
  const cached = path.join(dir, 'agent/.machine-cache', id, '.claude/projects', fs.realpathSync(folder).replace(/\//g, '-'));

  assert.ok(fs.existsSync(cached) && fs.readdirSync(cached).some((n) => n.endsWith('.jsonl')), 'the transcript in the cache');
  assert.equal((await post('/conversations/type', { id, text: 'after' })).status, 200);
  await until(() => /stub reply \d+: /.test(out()), 'an answer after the restart');

  // C10: ended, its CLI ends on the machine within 10 s and its files go.
  const t0 = Date.now();

  assert.equal((await post('/conversations/end', { id })).status, 200);
  await until(() => !alive(pid) && !fs.existsSync(holder(id)), 'the CLI ended and its files gone', 10_000);
  assert.ok(Date.now() - t0 < 10_000);
  await until(() => leftHere(id).length === 0, `nothing of it here: ${ leftHere(id) }`);
  assert.equal(read(path.join(dir, 'pod-claude')), '', 'and nothing ran here at any point');

  // One made with the terminal asked for, as the sign-in's is: on a machine it still runs structured, on the machine.
  const other = (await post('/conversations/new', { machine: { id: MID, workspace: 'lab', folder }, adapter: 'tmux' })).body.id;
  const started = await post('/conversations/start', { id: other, cli: 'claude' });

  assert.equal(started.body.adapter, 'stream-json', JSON.stringify(started.body));
  await until(() => fs.existsSync(path.join(holder(other), 'pid')), 'its holder on the machine');
  assert.equal(read(path.join(dir, 'pod-pane')), '', 'never a pane here');
  assert.equal((await post('/conversations/end', { id: other })).status, 200);
  // One never started, with the byte an end left when its machine could not be reached: ended, none of it stays.
  const unstarted = (await post('/conversations/new', { machine: { id: MID, workspace: 'lab', folder }, adapter: 'stream-json' })).body.id;

  fs.writeFileSync(path.join(dir, 'agent/sessions', `${ unstarted }.machine-offset`), '5');
  fs.mkdirSync(path.join(dir, 'agent/.machine-cache', unstarted, '.claude'), { recursive: true });
  assert.ok(leftHere(unstarted).length >= 3, leftHere(unstarted).join());
  assert.equal((await post('/conversations/end', { id: unstarted })).status, 200);
  await until(() => [other, unstarted].every((c) => leftHere(c).length === 0), `nothing of them here: ${ leftHere(other) } ${ leftHere(unstarted) }`);
  // Mutations: the detach on SIGTERM gone - the CLI ends with agents-api; machineOpts's spawn gone - claude runs here
  // (pod-claude); `machine: true` gone - the pod's connection helper is asked; restore without the offset - ticks twice;
  // any of an end's machine records kept - it stays here.
});


/** The machine's stand-in claude, signed out there while $HOME/signed-out is: each turn ends as claude's does with no credential. */
const SIGNED_OUT_WRAP = `import { spawn } from 'node:child_process';
import fs from 'node:fs';
import readline from 'node:readline';
const stub = spawn(process.execPath, [${ JSON.stringify(STUB) }, ...process.argv.slice(2)], { stdio: ['inherit', 'pipe', 'inherit'] });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => stub.kill(s));
stub.on('exit', (code) => process.exit(code ?? 1));
readline.createInterface({ input: stub.stdout }).on('line', (line) => {
  let e = null;
  try { e = JSON.parse(line); } catch {}
  if (e && fs.existsSync(process.env.HOME + '/signed-out') && ['assistant', 'stream_event', 'result'].includes(e.type)) {
    if (e.type === 'result') {
      out({ type: 'assistant', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] }, session_id: e.session_id, error: 'authentication_failed', is_api_error_message: true, api_error: 'no_credential' });
      out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', api_error: 'no_credential', terminal_reason: 'api_error', session_id: e.session_id, num_turns: 1 });
    }
    return;
  }
  process.stdout.write(line + '\\n');
});
`;

test('claude signed out on the machine: agents-api says so of the machine, until a turn goes through (C3)', async() => {
  const folder = path.join(machineHome(), 'proj');
  const states = async() => (await (await fetch(`http://127.0.0.1:${ port }/machines/states`, { headers: { 'x-state-token': TOKEN } })).json()).states[MID];

  fs.writeFileSync(path.join(machineHome(), '.local/bin/signed-out.mjs'), SIGNED_OUT_WRAP);
  fs.writeFileSync(path.join(machineHome(), '.local/bin/claude'), `#!/bin/sh\nexec ${ process.execPath } ${ path.join(machineHome(), '.local/bin/signed-out.mjs') } "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(machineHome(), 'signed-out'), '');
  const id = (await post('/conversations/new', { machine: { id: MID, workspace: 'lab', folder }, adapter: 'stream-json' })).body.id;
  const out = () => read(path.join(holder(id), 'out'));

  assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
  assert.equal((await post('/conversations/type', { id, text: 'hello' })).status, 200);
  await until(async() => (await states())?.signedOut?.includes('claude'), 'the machine said signed out');
  assert.deepEqual((await states()).signedOut, ['claude']);
  assert.equal((await states()).state, 'connected', 'the connection is not what is wrong');

  // Signed in there: the next turn goes through, and the machine's word goes with it.
  fs.rmSync(path.join(machineHome(), 'signed-out'));
  assert.equal((await post('/conversations/type', { id, text: 'again' })).status, 200);
  await until(() => /stub reply 2: /.test(out()), 'an answer');
  await until(async() => !('signedOut' in (await states())), 'the word gone');
  assert.equal((await post('/conversations/end', { id })).status, 200);
  await until(() => !fs.existsSync(holder(id)), 'its files gone', 10_000);
  // Mutation: machineOpts without signedIn - the machine is never told.
});

test('a machine chat is named by its first message, until a rename; one sent nothing keeps its ordinal', async() => {
  const folder = path.join(machineHome(), 'proj');
  const id = (await post('/conversations/new', { machine: { id: MID, workspace: 'lab', folder }, adapter: 'stream-json' })).body.id;
  const title = async() => (await (await fetch(`http://127.0.0.1:${ port }/conversations/one?id=${ id }`, { headers: { 'x-state-token': TOKEN } })).json()).conversation?.title;
  // What the page names its tab by, as it reads it: the cached list, not /now.
  const tab = async() => (await (await fetch(`http://127.0.0.1:${ port }/project-sessions?project=machine:lab`, { headers: { 'x-state-token': TOKEN } })).json()).text
    .split('\n').find((l) => l.startsWith(`${ id }\t`))?.split('\t')[1];

  fs.rmSync(path.join(machineHome(), 'signed-out'), { force: true });
  assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
  assert.equal(await title(), id.split('-').pop(), 'the ordinal while nothing has been sent');
  assert.equal(await tab(), id.split('-').pop(), 'and on its tab, which the list now holds');
  assert.equal((await post('/conversations/type', { id, text: 'Why does the nightly job on this box stop at the backup step' })).status, 200);
  await until(async() => (await title()) === 'Why does the nightly job on this box stop at the backup step', 'named by its first message');
  // On the tab at the next read, as a reload's: the list held is read again, where before it was given out once more
  // (up to 55 s old) and only the read after had the name.
  assert.equal(await tab(), 'Why does the nightly job on this box stop at the backup step', 'the tab named');
  assert.equal((await post('/conversations/rename', { id, title: 'Nightly job' })).status, 200);
  await until(async() => (await title()) === 'Nightly job', 'the rename first');
  assert.equal((await post('/conversations/end', { id })).status, 200);
  await until(() => !fs.existsSync(holder(id)), 'its files gone', 10_000);
});

test('a picture pasted into a machine chat reaches the CLI there as an image block of its bytes; one that cannot go says why (C8)', async() => {
  const folder = path.join(machineHome(), 'proj');
  const id = (await post('/conversations/new', { machine: { id: MID, workspace: 'lab', folder }, adapter: 'stream-json' })).body.id;
  // Where the page's paste puts it (paneImage): this pod's image folder for the conversation, named in the words.
  const images = path.join(dir, 'agent', '.images', id);
  const picture = Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) % 256));
  const named = (name, conv = id) => `/workspace/.images/${ conv }/${ name }`;
  const sent = () => read(path.join(holder(id), 'in')).split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => m.type === 'user');

  fs.mkdirSync(images, { recursive: true });
  fs.writeFileSync(path.join(images, '2026-12-21T20-00-00-000Z.png'), picture);
  fs.writeFileSync(path.join(images, 'big.jpg'), Buffer.alloc(1_000_001));
  fs.writeFileSync(path.join(images, 'notes.txt'), 'FAKE notes');
  fs.rmSync(path.join(machineHome(), 'signed-out'), { force: true });
  assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
  const words = `what is in ${ named('2026-12-21T20-00-00-000Z.png') } (not ${ named('x.png', 'm-other-9') })? Again: ${ named('2026-12-21T20-00-00-000Z.png') }.`;

  assert.equal((await post('/conversations/type', { id, text: words })).status, 200);
  await until(() => sent().length === 1, 'the message on the machine');
  const [text, image, ...more] = sent()[0].message.content;

  assert.deepEqual(text, { type: 'text', text: words });
  assert.equal(image.type, 'image');
  assert.equal(image.source.media_type, 'image/png');
  assert.ok(Buffer.from(image.source.data, 'base64').equals(picture), 'the file\'s own bytes');
  assert.deepEqual(more, [], 'once, and another conversation\'s picture is not this one\'s to send');
  await until(() => /stub reply 1: /.test(read(path.join(holder(id), 'out'))), 'an answer');

  for (const [name, said] of [['gone.png', /gone\.png is no longer here: attach it again\./], ['big.jpg', /big\.jpg is 1001 KB, over the 1 MB a picture can be\./], ['notes.txt', /notes\.txt is not a picture, and a chat on a machine takes only pictures\./]]) {
    const typed = await post('/conversations/type', { id, text: `and ${ named(name) }` });

    assert.equal(typed.status, 500, name);
    assert.match(typed.body.error, said);
  }
  assert.equal(sent().length, 1, 'none of those went');
  assert.equal((await post('/conversations/end', { id })).status, 200);
  await until(() => !fs.existsSync(holder(id)), 'its files gone', 10_000);
  // Mutations: machineOpts without images; another conversation's path read; no size, type or presence check.
});

/** The pod's claude for Workbench's agent: the stand-in, with what it was started with written down, and one Bash call run as claude runs it. */
const POD_CLAUDE = () => `#!/bin/sh
printf '%s\\n' "$@" > ${ dir }/ours-args
pwd > ${ dir }/ours-cwd
"$CLAUDE_CODE_SHELL_PREFIX" "eval 'pwd; echo made > by-workbench' < /dev/null && pwd -P >| ${ dir }/ours-at" > ${ dir }/ours-out 2>&1
exec ${ process.execPath } ${ STUB } "$@"
`;

test('Workbench\'s agent on a machine is the pod\'s claude with its commands run there, and an agents-api restart resumes it', async() => {
  const folder = fs.realpathSync(path.join(machineHome(), 'proj'));
  const machine = {
    id: MID, workspace: 'ours', folder, name: 'home', agent: 'workbench',
  };
  const claude = read(path.join(dir, 'bin/claude'));
  const agents0 = () => (fs.existsSync(path.join(dir, 'machine-agents')) ? fs.readdirSync(path.join(dir, 'machine-agents')) : []);
  const row = async(id) => (await (await fetch(`http://127.0.0.1:${ port }/conversations/one?id=${ id }`, { headers: { 'x-state-token': TOKEN } })).json()).conversation;

  for (const bad of [{ machine: { ...machine, name: '../x' }, adapter: 'stream-json' }, { machine: { ...machine, name: undefined }, adapter: 'stream-json' }, { machine, adapter: 'acp' }]) {
    assert.equal((await post('/conversations/new', bad)).status, 400, JSON.stringify(bad));
  }
  fs.writeFileSync(path.join(dir, 'bin/claude'), POD_CLAUDE(), { mode: 0o755 });
  try {
    const made = await post('/conversations/new', { machine, adapter: 'stream-json' });
    const { id } = made.body;

    assert.deepEqual([id, made.body.machineAgent], ['m-ours-1', 'workbench'], JSON.stringify(made.body));
    assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
    await until(() => read(path.join(dir, 'ours-out')), 'its command\'s output');
    assert.equal(read(path.join(dir, 'ours-out')), `${ folder }\n`, 'run on the machine, in the folder');
    assert.equal(read(path.join(folder, 'by-workbench')), 'made\n');
    assert.match(read(path.join(dir, 'ours-args')), /--append-system-prompt\nYou are working on home, one of the person's machines/);
    assert.equal(read(path.join(dir, 'ours-cwd')), '/\n', 'no files of the machine here without root to mount them');
    assert.equal(fs.existsSync(holder(id)), false, 'nothing of it is kept on the machine');
    assert.equal((await row(id)).machineAgent, 'workbench');
    assert.equal(agents0().length, 1);
    assert.equal((await post('/conversations/type', { id, text: 'hello' })).status, 200);
    const said = async() => JSON.stringify(await (await fetch(`http://127.0.0.1:${ port }/conversations/one?id=${ id }`, { headers: { 'x-state-token': TOKEN } })).json());

    await until(async() => /hello/.test(await said()), 'named by its first message');
    await until(() => read(path.join(dir, 'agent/sessions', `${ id }.id`)).trim(), 'its session kept');
    const session = read(path.join(dir, 'agent/sessions', `${ id }.id`)).trim();
    const stopped = new Promise((resolve) => agents.on('exit', resolve));

    agents.kill('SIGTERM');
    await stopped;
    fs.rmSync(path.join(dir, 'ours-args'));
    await startAgents();
    assert.equal((await post('/conversations/start', { id, cli: 'claude' })).status, 200);
    await until(() => read(path.join(dir, 'ours-args')).includes(session), 'the same session again');
    assert.match(read(path.join(dir, 'ours-args')), /--resume\n/);
    assert.match(read(path.join(dir, 'ours-args')), /You are working on home/, 'told again');
    assert.equal(agents0().length, 1, 'what the last agents-api left is gone');

    assert.equal((await post('/conversations/end', { id })).status, 200);
    await until(() => leftHere(id).length === 0 && !agents0().length, `nothing of it here: ${ leftHere(id) } ${ agents0() }`);
  } finally {
    fs.writeFileSync(path.join(dir, 'bin/claude'), claude, { mode: 0o755 });
  }
  // Mutations: machinePlace answering Workbench's too - a holder on the machine; agentOpts's spawn left out - the
  // command runs here; its words left out - the system prompt.
});
