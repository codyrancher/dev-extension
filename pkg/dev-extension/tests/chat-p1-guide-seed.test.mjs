// Chats P1, step A5: a structured chat starts with what a pane starts with - the person's Rancher credential,
// refreshed, and the session guide - and the agent pod is not restarted for it (R1).
//
// The guide's rules moved out of shell.sh into seed/agent/session-guide.sh, which shell.sh and agents-api both run.
// The block as shell.sh had it until then is kept below, comments out, and run beside today's shell.sh on the same
// trees: the CLAUDE.md files they leave have to be the same bytes. No real CLI, cluster or dev-api is reached: the
// renderer and the credential are stand-ins, and shell.sh's skills fetch goes to a port nothing listens on.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const TOKEN = 'c0de'.repeat(16);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** shell.sh's guide, as it was before session-guide.sh (8ebc3d6df8, lines 222-270), without its comments. */
const OLD_GUIDE = `GUIDE_DIR=$WORKDIR
PRIVATE_NAME=\${WORKDIR#"$(dirname "$HOME_DIR")"/}
PRIVATE_NAME=\${PRIVATE_NAME%/work}
case "$PRIVATE_NAME" in
  ''|*[!a-z0-9-]*|-*|*-) ;;
  *) if [ "$WORKDIR" = "$(dirname "$HOME_DIR")/$PRIVATE_NAME/work" ]; then GUIDE_DIR=$(dirname "$WORKDIR"); fi ;;
esac
if [ -f /seed/session-claude.md ]; then
  REFRESH_CLAUDE_MD=no
  if [ -n "$SHELL_PREFIX" ]; then
    REFRESH_CLAUDE_MD=no
  elif [ "$GUIDE_DIR" != "$WORKDIR" ] || [ ! -f "$WORKDIR/CLAUDE.md" ]; then
    REFRESH_CLAUDE_MD=yes
  else
    case "$WORKDIR" in
      */conversations) REFRESH_CLAUDE_MD=yes ;;
    esac
  fi
fi
if [ -f /seed/rancher-credential.sh ]; then
  /bin/sh /seed/rancher-credential.sh "$HOME_DIR" || true
fi
if [ "\${REFRESH_CLAUDE_MD:-no}" = yes ]; then
  if env "HOME=$HOME_DIR" node /seed/session-render.mjs /seed/session-claude.md > "$GUIDE_DIR/CLAUDE.md.new" 2>/dev/null && [ -s "$GUIDE_DIR/CLAUDE.md.new" ]; then
    mv "$GUIDE_DIR/CLAUDE.md.new" "$GUIDE_DIR/CLAUDE.md"
  else
    rm -f "$GUIDE_DIR/CLAUDE.md.new"
    sed -e 's/{{[^}]*}}//g' /seed/session-claude.md > "$GUIDE_DIR/CLAUDE.md"
  fi
  if [ "$(id -u)" = 0 ]; then
    chown node:node "$GUIDE_DIR/CLAUDE.md"
  fi
fi
`;

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

/**
 * The guide's stand-ins, in `seed`: the credential leaves a stamp in the home it is given, and the renderer prints the
 * guide with that stamp and STUB_GUIDE (`fail`: it prints nothing, so the template is copied without its markers).
 */
function standIns(seed, log) {
  write(path.join(seed, 'session-claude.md'), '# FAKE guide {{name}}\n', 0o644);
  write(path.join(seed, 'session-render.mjs'), [
    "import fs from 'node:fs';",
    "if (process.env.STUB_GUIDE === 'fail') process.exit(1);",
    "let cred = 'none'; try { cred = fs.readFileSync(process.env.HOME + '/.rancher/stamp', 'utf8').trim(); } catch {}",
    "process.stdout.write('FAKE guide ' + (process.env.STUB_GUIDE || '1') + ' ' + cred + '\\n');",
  ].join('\n'), 0o644);
  write(path.join(seed, 'rancher-credential.sh'), `#!/bin/sh\necho "$1" >> ${ log }/credential\nmkdir -p "$1/.rancher" && echo "cred-$$" > "$1/.rancher/stamp"\n`);
  fs.copyFileSync(path.join(PKG, 'seed/agent/session-guide.sh'), path.join(seed, 'session-guide.sh'));
}

/** Every CLAUDE.md under `dir`, by path, with its bytes; the credential's stamp is a pid and is made the same. */
function guides(dir, found = {}, base = dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      guides(full, found, base);
    } else if (/^CLAUDE\.md/.test(entry.name)) {
      found[path.relative(base, full)] = fs.readFileSync(full, 'utf8').replace(/cred-\d+/, 'cred-N');
    }
  }

  return found;
}

/** Two copies of one agent tree: today's shell.sh runs in one, the block it had in the other. */
function guideRig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-guide-'));
  const seed = path.join(dir, 'seed');
  const stubs = path.join(dir, 'stubs');
  const log = path.join(dir, 'log');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(log);
  standIns(seed, log);
  write(path.join(seed, 'terminal-tools.sh'), '#!/bin/sh\nexit 0\n');
  write(path.join(seed, 'claude-credentials.mjs'), '', 0o644);
  write(path.join(seed, 'shell.sh'), read('seed/shell.sh').replace(/\/seed\/(?!pod-kubeconfig)/g, `${ seed }/`).replaceAll('__PATH_SEPARATOR__', '__'));
  write(path.join(seed, 'old-guide.sh'), `#!/bin/sh\nset -e\nWORKDIR=$1\nHOME_DIR=$2\nSHELL_PREFIX=$3\n${ OLD_GUIDE.replaceAll('/seed/', `${ seed }/`) }`);
  write(path.join(stubs, 'tmux'), '#!/bin/sh\ncase "$*" in *has-session*) exit 1 ;; esac\nexit 0\n');
  write(path.join(stubs, 'setpriv'), '#!/bin/sh\nwhile [ "$#" -gt 0 ] && [ "${1#--}" != "$1" ]; do shift; done\nexec "$@"\n');
  write(path.join(stubs, 'setsid'), '#!/bin/sh\nexit 0\n');

  const env = (stamp) => ({
    PATH: `${ stubs }:${ process.env.PATH }`, HOME: path.join(dir, 'nobody'), CLAUDE_HARNESS_API: 'http://127.0.0.1:9', STUB_GUIDE: stamp,
  });
  const tree = (name) => {
    const agent = path.join(dir, name);

    fs.mkdirSync(path.join(agent, '.home'), { recursive: true });

    return agent;
  };
  const trees = { now: tree('now'), was: tree('was') };

  /** One start, in both trees: `workdir` under the tree, `prefix` a workspace's dev-shell or ''. */
  const run = ({ workdir, prefix = '', stamp = '1' }) => {
    for (const [name, agent] of Object.entries(trees)) {
      const args = name === 'now'
        ? [path.join(seed, 'shell.sh'), 'agent-1', path.join(agent, workdir), path.join(agent, '.home'), 'shell', prefix]
        : [path.join(seed, 'old-guide.sh'), path.join(agent, workdir), path.join(agent, '.home'), prefix];

      if (name === 'was') {
        fs.mkdirSync(path.join(agent, workdir), { recursive: true });
      }
      const said = spawnSync('/bin/sh', args, { encoding: 'utf8', env: env(stamp) });

      assert.equal(said.status, 0, `${ name }: ${ said.stderr }`);
    }
  };
  const both = (rel, text) => Object.values(trees).forEach((agent) => write(path.join(agent, rel), text, 0o644));

  return { run, both, trees, log };
}

test('shell.sh leaves the same CLAUDE.md files as the block it moved out, in each of the four cases', (t) => {
  const rig = guideRig(t);

  // The drawer's shared directory: refreshed on every start, over whatever is there.
  rig.both('conversations/CLAUDE.md', 'FAKE stale\n');
  rig.run({ workdir: 'conversations', stamp: '2' });
  rig.run({ workdir: 'conversations', stamp: '3' });
  // A private workspace's folder, beside its tree: refreshed, and the person's own CLAUDE.md in the tree is left.
  rig.both('hooks/work/CLAUDE.md', 'FAKE mine\n');
  rig.run({ workdir: 'hooks/work', stamp: '4' });
  rig.run({ workdir: 'hooks/work', stamp: '5' });
  // A workspace's conversation: its tree is somebody else's, with a guide or without one.
  rig.both('ws/dashboard/CLAUDE.md', 'FAKE theirs\n');
  rig.run({ workdir: 'ws/dashboard', prefix: '/nowhere/bin/dev-shell', stamp: '6' });
  rig.run({ workdir: 'ws2/dashboard', prefix: '/nowhere/bin/dev-shell', stamp: '7' });
  // A directory of its own: written once, then its own.
  rig.run({ workdir: 'sessions/agent-1', stamp: '8' });
  rig.run({ workdir: 'sessions/agent-1', stamp: '9' });
  // A renderer that gives nothing: the template, its markers taken out.
  rig.run({ workdir: 'a/b/work', stamp: 'fail' });

  const now = guides(rig.trees.now);

  assert.deepEqual(now, guides(rig.trees.was));
  assert.deepEqual(now, {
    'conversations/CLAUDE.md':    'FAKE guide 3 cred-N\n',
    'hooks/CLAUDE.md':            'FAKE guide 5 cred-N\n',
    'hooks/work/CLAUDE.md':       'FAKE mine\n',
    'ws/dashboard/CLAUDE.md':     'FAKE theirs\n',
    'sessions/agent-1/CLAUDE.md': 'FAKE guide 8 cred-N\n',
    'a/b/work/CLAUDE.md':         '# FAKE guide \n',
  }, 'and the stand-ins did what the rules say');
  assert.doesNotMatch(read('seed/shell.sh'), /REFRESH_CLAUDE_MD|session-render\.mjs/, 'one copy of the rules');
  // Mutations: change any one case's rule in session-guide.sh - the trees differ; drop shell.sh's call - `now` has
  // no guides; run the credential after the guide - `cred-N` reads `none`.
});

/* ── A structured start ────────────────────────────────────────────────────────────────────────── */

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

const FAKE_CLAUDE = `#!/usr/bin/env node
require('node:fs').appendFileSync(require('node:path').join(process.env.FAKE_LOG_DIR, (process.env.MC_SESSION || 'none') + '.claude.log'), JSON.stringify({ spawn: process.cwd() }) + '\\n');
// claude answers the start's \`initialize\` (claude-stream-adapter.mjs, _answered), and nothing else here.
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }) + '\\n');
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
let api;

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-guide-start-'));
  fs.chmodSync(tmp, 0o755);
  const seed = path.join(tmp, 'seed');
  const w = path.join(tmp, 'agent');
  const home = path.join(w, '.home');
  const logs = path.join(tmp, 'logs');
  const bin = path.join(tmp, 'bin');
  const workspaces = path.join(tmp, 'workspaces');

  for (const d of [seed, logs, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(home, '.local/bin'), path.join(tmp, 'proc'), path.join(workspaces, 'ws/dashboard'), path.join(workspaces, 'ws2/dashboard')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const file of SEED_MODULES) {
    fs.copyFileSync(path.join(PKG, file), path.join(seed, path.basename(file)));
  }
  const sessions = read('seed/agent/sessions.sh')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seed }/sessions.sh`);

  write(path.join(seed, 'sessions.sh'), sessions);
  write(path.join(seed, 'shell.sh'), `#!/bin/sh\necho "$*" >> ${ logs }/shell.log\n`);
  standIns(seed, logs);
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(bin, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  write(path.join(home, '.local/bin/claude'), FAKE_CLAUDE);
  // Already signed in to Rancher: the credential is refreshed all the same, as a pane's is.
  write(path.join(home, '.rancher/env'), 'RANCHER_TOKEN=FAKE\n', 0o600);
  write(path.join(workspaces, 'ws/dashboard/CLAUDE.md'), 'FAKE theirs\n', 0o644);
  write(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(tmp, 'token'), TOKEN, 0o600);

  const port = await freePort();
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      CLAUDE_BIN:           path.join(home, '.local/bin/claude'),
      FAKE_LOG_DIR:         logs,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_WORKSPACES: workspaces,
      STATE_API_PROC:       path.join(tmp, 'proc'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  api = {
    child, w, home, logs, workspaces,
  };
  api.post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
    });

    return { status: res.status, body: await res.json() };
  };
  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
});

after(async() => {
  if (api?.child.exitCode === null) {
    await new Promise((resolve) => {
      api.child.on('exit', resolve);
      api.child.kill('SIGKILL');
    });
  }
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const text = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const credentials = () => (text(path.join(api.logs, 'credential')) || '').split('\n').filter(Boolean);

test('a structured start refreshes the credential and writes the guide, for the drawer and a private workspace', async() => {
  for (const [body, guide] of [[{}, 'conversations/CLAUDE.md'], [{ private: 'hooks' }, 'hooks/CLAUDE.md']]) {
    const made = await api.post('/conversations/new', { ...body, adapter: 'stream-json' });
    const ran = credentials().length;
    const started = await api.post('/conversations/start', { id: made.body.id, adapter: 'stream-json' });

    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.adapter, 'stream-json');
    assert.match(text(path.join(api.w, guide)) || '', /^FAKE guide 1 cred-\d+\n$/, `${ guide }, rendered after the credential`);
    assert.deepEqual(credentials().slice(ran), [api.home], 'with ~/.rancher/env already there');
  }
  assert.equal(text(path.join(api.w, 'hooks/work/CLAUDE.md')), null, 'nothing in the person\'s tree');
  // Mutations: skip the guide - no CLAUDE.md; put the `.rancher/env` check back - no credential run; the guide before
  // the credential - `cred-` reads `none` on the first start.
});

test('a workspace conversation\'s structured start leaves its tree\'s CLAUDE.md alone, and writes none where there is none', async() => {
  for (const workspace of ['ws', 'ws2']) {
    const made = await api.post('/conversations/new', { workspace, adapter: 'stream-json' });
    const started = await api.post('/conversations/start', { id: made.body.id, adapter: 'stream-json' });

    assert.equal(started.status, 200, JSON.stringify(started.body));
    await until(() => text(path.join(api.logs, `${ made.body.id }.claude.log`)), 'its claude to start');
  }
  assert.equal(text(path.join(api.workspaces, 'ws/dashboard/CLAUDE.md')), 'FAKE theirs\n');
  assert.deepEqual(fs.readdirSync(path.join(api.workspaces, 'ws2/dashboard')), []);
  // Mutation: pass no shell prefix to session-guide.sh - ws2's tree gets the drawer's guide.
});

/* ── R1: nothing the agent pod's template hashes moved ─────────────────────────────────────────── */

/** `export function <name>` of a .ts file, as JavaScript. */
function fn(file, name) {
  const source = read(file);
  const start = source.indexOf(`export function ${ name }(`);

  assert.ok(start >= 0, `${ file } has ${ name }`);

  return stripTypeScriptTypes(source.slice(start, source.indexOf('\n}\n', start) + 2)).replace(/^export /, '');
}

test('the agent pod\'s boot hash is what it was before chats P1: the person\'s agent pod does not restart', async() => {
  const generated = read('seed.generated.ts');
  const AGENT_FILES = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();
  const { MCP_GUIDANCE, mcpSeedFiles, withMcpBoot } = await import('../agent-mcp.ts');
  const boot = new Function('AGENT_FILES', 'MCP_GUIDANCE', 'mcpSeedFiles', 'withMcpBoot', [
    fn('agent.ts', 'agentSourceFiles'), fn('ensure.ts', 'contentVersion'), fn('agent.ts', 'agentBootVersion'), 'return agentBootVersion();',
  ].join('\n'))(AGENT_FILES, MCP_GUIDANCE, mcpSeedFiles, withMcpBoot);

  // agentBootVersion at 8ebc3d6df8, P1's base: boot.sh and tmux.conf, with the MCP splice.
  assert.equal(boot, '9a1e3ffe');
  assert.ok(AGENT_FILES['session-guide.sh'] && AGENT_FILES['structured-idle.mjs'], 'and the seed carries the new files');
  // Mutation: change tmux.conf (or boot.sh) and run gen-seed - the hash moves.
});
