// Each conversation keeps the connection it started on (spec v2, 2026-12-15): the real claude-session.sh and
// claude-platform-env.mjs, run against stand-ins. A fake `claude` writes down its arguments and the three variables
// it was given and ends the loop; a fake `kubectl` answers the cluster's choice and the Secret from files, or
// NotFound; `node /seed/...` (the login sync and the trust defaults) does nothing, so no real seed script runs and no
// stored login is read. Every process's arguments are logged, and the made-up key must be in none of them, nor in any
// file under the pane's home.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { claudeConnectionBase, claudeConnectionHeaders } from '../claude-connection.mjs';
import { DEV_SETTINGS_CLAUDE_WORKSPACE, DEV_SETTINGS_CLAUDE_REGION, devSettingsFrom } from '../dev-settings.mjs';
import { forkScript, paneForkConnection } from '../pane-fork.mjs';
import { SIGNIN_TITLE } from '../agent-signin.mjs';
import { deriveState } from '../chat-state.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SESSION_SH = path.join(PKG, 'seed/claude-session.sh');
const HELPER = path.join(PKG, 'seed/claude-platform-env.mjs');
const KEY = 'sk-made-up-0123456789-abcdefghijklmnop';
const WS = 'wrkspc_01MadeUpWorkspace000000';
const VARS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'];
// The pod's own account by name where the seed has it (multi-user phase 3), and the in-cluster config where it has not.
const POD_KUBECONFIG_HERE = fs.existsSync('/seed/pod-kubeconfig') ? '/seed/pod-kubeconfig' : '/dev/null';

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

/** A pane's world: its home, its sessions directory, its working directory, and the stand-ins on PATH. */
function rig({
  settings, key, recorded, started = true, kubectlFails = false, kubectlRefuses = false, title = '',
}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-conn-'));
  const bin = path.join(root, 'bin');
  const kube = path.join(root, 'kube');
  const home = path.join(root, 'home');
  const work = path.join(root, 'conversations');
  const sessions = path.join(root, 'sessions');
  const idFile = path.join(sessions, 'p-test-1.id');
  const record = path.join(sessions, 'p-test-1.connection');
  const logs = path.join(root, 'logs');

  for (const d of [kube, home, work, sessions, logs]) {
    fs.mkdirSync(d, { recursive: true });
  }
  write(path.join(home, '.claude/settings.json'), '{"model":"opus"}\n', 0o600);
  if (settings !== undefined) {
    write(path.join(kube, 'settings.json'), JSON.stringify(settings), 0o600);
  }
  if (key) {
    write(path.join(kube, 'key.b64'), Buffer.from(key).toString('base64'), 0o600);
  }
  if (kubectlFails) {
    write(path.join(kube, 'fail'), '1', 0o600);
  }
  if (kubectlRefuses) {
    write(path.join(kube, 'refuse'), '1', 0o600);
  }
  if (started) {
    write(idFile, '11111111-2222-3333-4444-555555555555\n', 0o644);
  }
  if (recorded) {
    write(record, `${ recorded }\n`, 0o644);
  }
  // The title the pod keeps for a conversation (sessions.sh rename), in its directory beside the record.
  if (title) {
    write(path.join(sessions, 'p-test-1/.title'), title, 0o644);
  }

  // Every argument list, one JSON array a line, so a test can look for the key in all of them.
  write(path.join(bin, 'kubectl'), `#!/bin/bash
printf '%s\\n' "$(node -e 'console.log(JSON.stringify(["kubectl", "KUBECONFIG=" + (process.env.KUBECONFIG || ""), ...process.argv.slice(1)]))' -- "$@")" >> "${ logs }/argv"
D="${ kube }"
[ -f "$D/fail" ] && { echo 'Unable to connect to the server: dial tcp: i/o timeout' >&2; exit 1; }
[ -f "$D/refuse" ] && { echo 'Error from server (Forbidden): configmaps "dev-settings" is forbidden: User "system:serviceaccount:dev-u-test:agent" cannot get resource "configmaps" in API group "" in the namespace "dev-system"' >&2; exit 1; }
case "$*" in
  *"get configmap dev-settings"*) [ -f "$D/settings.json" ] && { cat "$D/settings.json"; exit 0; } ;;
  *"get secret claude-platform"*) [ -f "$D/key.b64" ] && { cat "$D/key.b64"; exit 0; } ;;
esac
echo 'Error from server (NotFound): not found' >&2
exit 1
`);
  const realNode = process.execPath;

  write(path.join(bin, 'node'), `#!/bin/bash
printf '%s\\n' "$(${ realNode } -e 'console.log(JSON.stringify(["node", ...process.argv.slice(1)]))' -- "$@")" >> "${ logs }/argv"
case "$1" in /seed/*) exit 0 ;; esac
exec ${ realNode } "$@"
`);
  // claude: what it was started with, and the three variables as it saw them; then the loop is ended.
  write(path.join(bin, 'claude'), `#!/bin/bash
${ realNode } -e '
  const fs = require("fs");
  fs.appendFileSync(process.argv[1] + "/argv", JSON.stringify(["claude", ...process.argv.slice(2)]) + "\\n");
  const vars = Object.fromEntries(${ JSON.stringify(VARS) }.filter((v) => v in process.env).map((v) => [v, process.env[v]]));
  fs.appendFileSync(process.argv[1] + "/claude", JSON.stringify(vars) + "\\n");
' "${ logs }" "$@"
kill -TERM $PPID
`);

  const run = () => {
    const out = path.join(logs, 'pane');
    const fd = fs.openSync(out, 'w');
    const env = {
      PATH: `${ bin }:/usr/bin:/bin`, HOME: home, TERM: 'dumb', ANTHROPIC_AUTH_TOKEN: 'inherited-from-the-tmux-server', ANTHROPIC_BASE_URL: 'https://inherited.example',
    };

    spawnSync('/bin/bash', [SESSION_SH, '', idFile], {
      cwd: work, env, stdio: ['ignore', fd, fd], timeout: 30_000,
    });
    fs.closeSync(fd);
    const lines = (f) => (fs.existsSync(path.join(logs, f)) ? fs.readFileSync(path.join(logs, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

    return {
      pane:     fs.readFileSync(out, 'utf8'),
      claude:   lines('claude'),
      argv:     lines('argv'),
      record:   fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : null,
      settings: fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8'),
      homeHas:  (text) => {
        const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) => {
          const p = path.join(d, e.name);

          return e.isDirectory() ? walk(p) : fs.readFileSync(p, 'utf8').includes(text);
        });

        return walk(home);
      },
    };
  };

  return {
    run, record, idFile, sessions, root,
  };
}

/** What every run must hold, whichever connection: the key on no command line, settings.json as it was. */
function clean(r) {
  for (const argv of r.argv) {
    assert.ok(!argv.join(' ').includes(KEY), `the key is no argument: ${ argv[0] }`);
  }
  assert.equal(r.settings, '{"model":"opus"}\n', 'settings.json is untouched');
  assert.equal(r.homeHas(KEY), false, 'nor is the key in any file of the pane\'s home');
  assert.ok(!r.pane.includes(KEY), 'nor on the pane');
  for (const argv of r.argv.filter((a) => a[0] === 'kubectl')) {
    assert.equal(argv[1], `KUBECONFIG=${ POD_KUBECONFIG_HERE }`, 'kubectl as the pod, not as whoever opened the panel');
  }
}

const AWS_SETTINGS = { via: 'aws', workspace: WS, region: 'eu-west-1' };
const LOGIN_SETTINGS = { via: 'login', workspace: WS, region: 'eu-west-1' };
const AWS_ENV = {
  ANTHROPIC_BASE_URL: claudeConnectionBase('eu-west-1'), ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_CUSTOM_HEADERS: claudeConnectionHeaders(WS),
};

test('a login conversation resumes with none of the three variables after the choice moved to AWS, inherited ones taken away', () => {
  const r = rig({ settings: AWS_SETTINGS, key: KEY }).run();

  assert.equal(r.claude.length, 1);
  assert.deepEqual(r.claude[0], {}, 'nothing of AWS, and nothing the pane inherited');
  assert.deepEqual(r.argv.find((a) => a[0] === 'claude').slice(-2), ['--resume', '11111111-2222-3333-4444-555555555555']);
  assert.equal(r.record, null, 'and it is not recorded as anything');
  assert.ok(!r.argv.some((a) => a[0] === 'kubectl'), 'a conversation already begun on the login does not ask the cluster');
  clean(r);
});

test('an AWS conversation resumes with them after the choice moved back to the login', () => {
  const r = rig({ settings: LOGIN_SETTINGS, key: KEY, recorded: 'aws' }).run();

  assert.deepEqual(r.claude[0], AWS_ENV);
  assert.equal(r.record, 'aws\n');
  clean(r);
});

test('an unrecorded conversation is the login, and so is any record that is not aws', () => {
  for (const recorded of [undefined, 'login', 'AWS ', 'bedrock']) {
    const r = rig({ settings: AWS_SETTINGS, key: KEY, recorded }).run();

    assert.deepEqual(r.claude[0], {}, `record ${ JSON.stringify(recorded) }`);
    clean(r);
  }
});

test('a fresh start takes the cluster\'s choice: AWS is recorded and given, the login is neither', () => {
  const aws = rig({ settings: AWS_SETTINGS, key: KEY, started: false }).run();

  assert.equal(aws.record, 'aws\n');
  assert.deepEqual(aws.claude[0], AWS_ENV);
  assert.ok(!aws.argv.find((a) => a[0] === 'claude').includes('--resume'), 'a new conversation');
  clean(aws);

  for (const settings of [LOGIN_SETTINGS, undefined, { via: 'aws', workspace: WS }]) {
    const login = rig({ settings, key: KEY, started: false }).run();

    assert.equal(login.record, null, `settings ${ JSON.stringify(settings) }`);
    assert.deepEqual(login.claude[0], {});
    clean(login);
  }
});

test('an AWS conversation whose key is gone says why and stays stopped, with no fallback to the login', () => {
  const r = rig({ settings: LOGIN_SETTINGS, recorded: 'aws' }).run();

  assert.deepEqual(r.claude, [], 'claude never ran');
  assert.match(r.pane, /\[claude cannot connect: it started on Claude Platform on AWS, and its API key is no longer saved \(Settings → Agent CLI\)\]/);
  assert.match(r.pane, /stays stopped rather than use the Claude login/);
  assert.equal(r.record, 'aws\n', 'still an AWS conversation');
  clean(r);
});

test('so does one whose workspace or region is gone, or whose cluster cannot be read', () => {
  const gone = rig({ settings: { via: 'login' }, key: KEY, recorded: 'aws' }).run();

  assert.deepEqual(gone.claude, []);
  assert.match(gone.pane, /its workspace ID or region is no longer set/);
  clean(gone);
  const unreadable = rig({ settings: AWS_SETTINGS, key: KEY, recorded: 'aws', kubectlFails: true }).run();

  assert.deepEqual(unreadable.claude, []);
  assert.match(unreadable.pane, /could not be read \(Unable to connect to the server/);
  clean(unreadable);
  const fresh = rig({ settings: AWS_SETTINGS, key: KEY, started: false, kubectlFails: true }).run();

  assert.deepEqual(fresh.claude, [], 'a new conversation whose choice cannot be read does not guess the login');
  assert.match(fresh.pane, /\[claude cannot connect: how new conversations connect could not be read \(/);
  clean(fresh);
});

test('a person\'s own agent pod, which may not read dev-system, starts a new conversation on its own login and records nothing', () => {
  // Multi-user phase 3: the choice and its key reach only the adopted pod; anyone else's pod is refused, and is the login.
  const r = rig({ settings: AWS_SETTINGS, key: KEY, started: false, kubectlRefuses: true }).run();

  assert.equal(r.record, null);
  assert.deepEqual(r.claude[0], {});
  assert.ok(!r.argv.some((a) => a[0] === 'kubectl' && a.includes('secret')), 'the key is never asked for');
  clean(r);
  // One recorded on AWS still stops, rather than resume on the login: a refusal is no answer about its key.
  const recorded = rig({ settings: AWS_SETTINGS, key: KEY, recorded: 'aws', kubectlRefuses: true }).run();

  assert.deepEqual(recorded.claude, []);
  assert.match(recorded.pane, /\[claude cannot connect: it started on Claude Platform on AWS, and its workspace ID or region is no longer set/);
  clean(recorded);
});

test('the helper reads the setting as dev-settings.mjs does, and builds the URL and header as claude-connection.mjs does', () => {
  const src = fs.readFileSync(HELPER, 'utf8');

  assert.ok(src.includes(`const CPE_WORKSPACE = ${ DEV_SETTINGS_CLAUDE_WORKSPACE };`));
  assert.ok(src.includes(`const CPE_REGION = ${ DEV_SETTINGS_CLAUDE_REGION };`));
  assert.ok(src.includes('`https://aws-external-anthropic.${ settings.region }.api.aws`'));
  assert.equal(claudeConnectionBase('x'), 'https://aws-external-anthropic.x.api.aws');
  assert.ok(src.includes('`anthropic-workspace-id: ${ settings.workspace }`'));
  assert.equal(claudeConnectionHeaders('w'), 'anthropic-workspace-id: w');
  for (const v of [AWS_SETTINGS, LOGIN_SETTINGS, { via: 'aws', workspace: 'ws_1', region: 'eu-west-1' }, { via: 'aws', workspace: WS, region: 'Ireland' }]) {
    const shared = devSettingsFrom({ claudeConnection: JSON.stringify(v) }).claudeConnection;
    const r = rig({ settings: v, key: KEY, started: false }).run();

    assert.equal(r.record === 'aws\n', shared?.via === 'aws', JSON.stringify(v));
  }
  assert.ok(!/settings\.json|ANTHROPIC_/.test(src.replace(/^\s*\/\/.*$/gm, '')), 'its code names neither settings.json nor the variables: the session script sets those');
});

test('sessions.sh new clears the record with the rest a new holder of the id must not take', () => {
  const src = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8');
  const line = src.split('\n').find((l) => l.includes('"$SESSIONS/$id.launch" "$SESSIONS/$id.id"'));

  assert.ok(line.includes('"$SESSIONS/$id.connection"'));
});

test('the seed carries the helper beside the session script, which never hands the variables over as arguments', () => {
  const generated = fs.readFileSync(path.join(PKG, 'seed.generated.ts'), 'utf8');

  assert.ok(generated.includes("'claude-platform-env.mjs'") || generated.includes('"claude-platform-env.mjs"'), 'gen-seed packs it into /seed');
  const sh = fs.readFileSync(SESSION_SH, 'utf8');

  assert.ok(!/ANTHROPIC_AUTH_TOKEN=\$CONN_TOKEN|env [^\n]*ANTHROPIC_/.test(sh), 'never an env argument');
  assert.ok(!/settings\.json/.test(sh.replace(/^\s*#.*$/gm, '')), 'and never settings.json');
});

// ── Round 4 (2026-12-15): the fork, the sign-in, and the chat ───────────────────────────────────────────────────

/** pane-fork.mjs's real script and then its record copy, as agents-api runs them, from `p-src` into the rig's own conversation. */
function fork(r, srcRecord) {
  const projectDir = path.join(r.root, 'projects');
  const src = 'aaaaaaaa-0000-0000-0000-000000000001';
  const uuid = 'bbbbbbbb-0000-0000-0000-000000000002';

  write(path.join(r.sessions, 'p-src.id'), src, 0o644);
  if (srcRecord) {
    write(path.join(r.sessions, 'p-src.connection'), `${ srcRecord }\n`, 0o644);
  }
  write(path.join(projectDir, `${ src }.jsonl`), `${ JSON.stringify({ sessionId: src, type: 'user' }) }\n`, 0o644);
  const out = spawnSync('/bin/bash', ['-c', forkScript({
    sessions: r.sessions, source: 'p-src', target: 'p-test-1', uuid, projectDir,
  }).join('\n')], { encoding: 'utf8', env: { PATH: `${ path.dirname(process.execPath) }:/usr/bin:/bin` } });

  assert.equal(out.stdout.trim(), 'FORKED', out.stderr);
  assert.equal(fs.readFileSync(r.idFile, 'utf8'), uuid);
  assert.equal(paneForkConnection(fs, r.sessions, 'p-src', 'p-test-1'), true);
}

test('a fork of an AWS conversation keeps AWS, after the choice moved to the login; a fork of a login one stays the login', () => {
  const aws = rig({ settings: LOGIN_SETTINGS, key: KEY, started: false });

  fork(aws, 'aws');
  const resumed = aws.run();

  assert.equal(resumed.record, 'aws\n', 'the fork is recorded as its source was, before its pane starts');
  assert.deepEqual(resumed.claude[0], AWS_ENV, 'and resumes the copied transcript on AWS, not on the login');
  assert.deepEqual(resumed.argv.find((a) => a[0] === 'claude').slice(-2), ['--resume', 'bbbbbbbb-0000-0000-0000-000000000002']);
  clean(resumed);
  const login = rig({ settings: AWS_SETTINGS, key: KEY, started: false });

  fork(login);
  const kept = login.run();

  assert.equal(kept.record, null);
  assert.deepEqual(kept.claude[0], {}, 'a login conversation\'s fork resumes on the login whatever the choice');
  clean(kept);
});

test('the sign-in conversation always starts on the Claude login, never recorded AWS, whatever the cluster\'s choice', () => {
  const r = rig({
    settings: AWS_SETTINGS, key: KEY, started: false, title: SIGNIN_TITLE,
  }).run();

  assert.deepEqual(r.claude[0], {}, 'none of the three variables, so claude says it is not logged in and /login can run');
  assert.equal(r.record, null);
  assert.ok(!r.argv.some((a) => a[0] === 'kubectl'), 'the choice is not even read');
  clean(r);
  const other = rig({
    settings: AWS_SETTINGS, key: KEY, started: false, title: 'Fix the sign-in page',
  }).run();

  assert.equal(other.record, 'aws\n', 'any other conversation takes the choice');
  assert.ok(fs.readFileSync(HELPER, 'utf8').includes(`const CPE_SIGNIN_TITLE = '${ SIGNIN_TITLE }';`), 'the title is agent-signin.mjs\'s');
});

test('the chat says why an AWS conversation stopped, in the pane loop\'s own words', () => {
  const r = rig({ settings: LOGIN_SETTINGS, recorded: 'aws' }).run();
  const state = deriveState({ attached: true, alive: false, paneText: r.pane });

  assert.equal(state.phase, 'gone');
  assert.equal(state.status, 'Claude cannot connect: it started on Claude Platform on AWS, and its API key is no longer saved (Settings → Agent CLI)');
});

test('agents-api keeps the fork\'s connection after the copy and before answering, and says so when it cannot', () => {
  const api = fs.readFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), 'utf8');

  assert.match(api, /if \(said === 'FORKED'\) \{[\s\S]{0,200}if \(!lib\.paneForkConnection\(fs, SESSIONS_DIR, out\.source, out\.id\)\) \{\n\s+return \{ status: 500,/);
  assert.match(api, /paneForkConnection: fork\.paneForkConnection,/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-conn-'));
  const failing = { ...fs, copyFileSync: () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); } };

  write(path.join(dir, 'a.connection'), 'aws\n', 0o644);
  assert.equal(paneForkConnection(failing, dir, 'a', 'b'), false, 'a record there and not kept is a failed fork');
  assert.equal(paneForkConnection(fs, dir, 'none', 'b'), true, 'no record to keep is the login');
  assert.equal(fs.existsSync(path.join(dir, 'b.connection')), false);
});

test('the helper\'s kubectl is the pod by its seed\'s kubeconfig, as claude-credentials.mjs\'s is: a pane has no apiserver address of its own', () => {
  // Live 2026-12-16: with KUBECONFIG=/dev/null alone, kubectl in a phase-3 pane asked localhost:8080, and every new
  // conversation stopped at "how new conversations connect could not be read".
  const helper = fs.readFileSync(HELPER, 'utf8');
  const credentials = fs.readFileSync(path.join(PKG, 'seed/claude-credentials.mjs'), 'utf8');

  assert.match(credentials, /const POD_KUBECONFIG = '\/seed\/pod-kubeconfig';/);
  assert.match(credentials, /KUBECONFIG: fs\.existsSync\(POD_KUBECONFIG\) \? POD_KUBECONFIG : '\/dev\/null'/);
  assert.match(helper, /const CPE_POD_KUBECONFIG = '\/seed\/pod-kubeconfig';/);
  assert.match(helper, /KUBECONFIG: fs\.existsSync\(CPE_POD_KUBECONFIG\) \? CPE_POD_KUBECONFIG : '\/dev\/null'/);
  assert.ok(fs.existsSync(path.join(PKG, 'seed/pod-kubeconfig')), 'and the seed carries the file');
});
