// A structured chat keeps the connection its conversation started on, as a pane does (spec v2, 2026-12-15): the real
// ClaudeStreamAdapter, connected by claude-stream-connection.mjs, asking the real claude-platform-env.mjs, against
// stand-ins. A fake `claude` writes down its arguments and the three variables it was given; in stream-json it says
// its session id and waits on its stdin as the real one does, and in a pane (the real claude-session.sh, for the
// hand-off) it ends the loop. A fake `kubectl` answers the cluster's choice and the Secret from files, or NotFound.
// Every argument list is logged (the adapter's and the helper's through the pane-user wrapper, kubectl's and claude's
// by themselves), and the made-up key must be in none of them, nor in any file under the pane's home or sessions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ClaudeStreamAdapter } from '../seed/agent/claude-stream-adapter.mjs';
import { ProviderAdapterManager } from '../seed/agent/provider-adapter.mjs';
import { claudeTranscriptPath } from '../seed/agent/adapter-history.mjs';
import {
  claudeStreamConnected, connectionFromLines, connectionEnv, CONNECTION_VARS, CONNECTION_UNREAD,
} from '../seed/agent/claude-stream-connection.mjs';
import { claudeConnectionBase, claudeConnectionHeaders } from '../claude-connection.mjs';
import { forkScript, paneForkConnection } from '../pane-fork.mjs';
import { SIGNIN_TITLE, signinNeeded } from '../agent-signin.mjs';
import { deriveState } from '../chat-state.mjs';
import { systemHealthOf } from '../dev-api/system-health.mjs';
import { setupStatusOf } from '../setup-status.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const SESSION_SH = path.join(PKG, 'seed/claude-session.sh');
const HELPER = path.join(PKG, 'seed/claude-platform-env.mjs');
const KEY = 'sk-made-up-0123456789-abcdefghijklmnop';
const WS = 'wrkspc_01MadeUpWorkspace000000';
const VARS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'];
const STARTED = '11111111-2222-3333-4444-555555555555';
const NEW_SESSION = 'cccccccc-0000-4000-8000-00000000000c';
const ID = 'p-test-1';

const AWS_SETTINGS = { via: 'aws', workspace: WS, region: 'eu-west-1' };
const LOGIN_SETTINGS = { via: 'login', workspace: WS, region: 'eu-west-1' };
const AWS_ENV = {
  ANTHROPIC_BASE_URL: claudeConnectionBase('eu-west-1'), ANTHROPIC_AUTH_TOKEN: KEY, ANTHROPIC_CUSTOM_HEADERS: claudeConnectionHeaders(WS),
};

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, ok, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) {
    if (ok()) {
      return;
    }
  }
  assert.fail(`timed out waiting for ${ what }`);
}

/** A pod's world for conversation `p-test-1`: its home, sessions and working directory, and the stand-ins. */
function rig({
  settings, key, recorded, started = false, kubectlFails = false, kubectlMode = 0o755, title = '',
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-conn-'));
  const bin = path.join(root, 'bin');
  const kube = path.join(root, 'kube');
  const home = path.join(root, 'home');
  const work = path.join(root, 'conversations');
  const sessions = path.join(root, 'sessions');
  const logs = path.join(root, 'logs');
  const realNode = process.execPath;

  for (const d of [bin, kube, home, work, sessions, logs]) {
    fs.mkdirSync(d, { recursive: true });
  }
  write(path.join(home, '.claude/settings.json'), '{"model":"opus"}\n', 0o600);
  if (started) {
    write(path.join(sessions, `${ ID }.id`), `${ started === true ? STARTED : started }\n`, 0o644);
    // A conversation that has been spoken in: claude's transcript of it, which a start resumes.
    write(path.join(home, '.claude/projects', work.replace(/\//g, '-'), `${ started === true ? STARTED : started }.jsonl`), '{}\n', 0o644);
  }
  if (recorded) {
    write(path.join(sessions, `${ ID }.connection`), `${ recorded }\n`, 0o644);
  }
  if (title) {
    write(path.join(sessions, `${ ID }/.title`), title, 0o644);
  }
  const cluster = {
    settings(v) {
      fs.rmSync(path.join(kube, 'settings.json'), { force: true });
      if (v !== undefined) {
        write(path.join(kube, 'settings.json'), JSON.stringify(v), 0o600);
      }
    },
    key(k) {
      fs.rmSync(path.join(kube, 'key.b64'), { force: true });
      if (k) {
        write(path.join(kube, 'key.b64'), Buffer.from(k).toString('base64'), 0o600);
      }
    },
  };

  cluster.settings(settings);
  cluster.key(key);
  if (kubectlFails) {
    write(path.join(kube, 'fail'), '1', 0o600);
  }
  const log = `${ realNode } -e 'require("fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")'`;

  write(path.join(bin, 'kubectl'), `#!/bin/bash
${ log } "${ logs }/argv" kubectl "KUBECONFIG=\${KUBECONFIG:-}" "$@"
D="${ kube }"
[ -f "$D/fail" ] && { echo 'Unable to connect to the server: dial tcp: i/o timeout' >&2; exit 1; }
case "$*" in
  *"get configmap dev-settings"*) [ -f "$D/settings.json" ] && { cat "$D/settings.json"; exit 0; } ;;
  *"get secret claude-platform"*) [ -f "$D/key.b64" ] && { cat "$D/key.b64"; exit 0; } ;;
esac
echo 'Error from server (NotFound): not found' >&2
exit 1
`, kubectlMode || 0o755);
  if (!kubectlMode) {
    fs.rmSync(path.join(bin, 'kubectl'));
  }
  // The pane loop's `node /seed/...` (the login sync, the trust defaults) does nothing; anything else is node.
  write(path.join(bin, 'node'), `#!/bin/bash
${ log } "${ logs }/argv" node "$@"
case "$1" in /seed/*) exit 0 ;; esac
exec ${ realNode } "$@"
`);
  // claude: its arguments and the three variables as it saw them. In stream-json it says its session (the one it
  // resumes, or a new one) and waits on stdin, as the real one does; in a pane it ends the loop.
  write(path.join(bin, 'claude'), `#!/bin/bash
${ log } "${ logs }/argv" claude "$@"
${ realNode } -e '
  const fs = require("fs");
  const vars = Object.fromEntries(${ JSON.stringify(VARS) }.filter((v) => v in process.env).map((v) => [v, process.env[v]]));
  fs.appendFileSync(process.argv[1], JSON.stringify({ mode: process.argv.includes("--print") ? "stream" : "pane", args: process.argv.slice(2), vars }) + "\\n");
' "${ logs }/claude" "$@"
case " $* " in
  *" --print "*)
    sid=${ NEW_SESSION }
    prev=''
    for a in "$@"; do { [ "$prev" = --resume ] || [ "$prev" = --session-id ]; } && sid=$a; prev=$a; done
    # Its conversations have been spoken in: the transcript claude writes at the first message, so a start resumes it.
    proj="$HOME/.claude/projects/$(pwd | tr / -)"
    mkdir -p "$proj"
    [ -f "$proj/$sid.jsonl" ] || printf '{}\\n' > "$proj/$sid.jsonl"
    printf '{"type":"system","subtype":"init","session_id":"%s","model":"opus"}\\n' "$sid"
    # Its answer to the start's initialize (claude-stream-adapter.mjs, _answered); nothing else is answered here.
    while IFS= read -r line; do
      case "$line" in
        *'"subtype":"initialize"'*)
          rid=$(printf '%s' "$line" | sed -n 's/.*"request_id":"\\([^"]*\\)".*/\\1/p')
          printf '{"type":"control_response","response":{"subtype":"success","request_id":"%s","response":{}}}\\n' "$rid"
          ;;
      esac
    done
    ;;
  *) kill -TERM $PPID ;;
esac
`);

  const env = {
    PATH: `${ bin }:/usr/bin:/bin`, HOME: home, TERM: 'dumb', ANTHROPIC_AUTH_TOKEN: 'inherited-from-agents-api', ANTHROPIC_BASE_URL: 'https://inherited.example',
  };
  // The pane user's wrapper: what it is handed is logged, and run as it is.
  const asPaneUser = (argv) => {
    fs.appendFileSync(path.join(logs, 'argv'), `${ JSON.stringify(['as-pane-user', ...argv]) }\n`);

    return argv;
  };
  const Connected = claudeStreamConnected(ClaudeStreamAdapter, { sessionsDir: sessions, helper: HELPER });
  const lines = (f) => (fs.existsSync(path.join(logs, f)) ? fs.readFileSync(path.join(logs, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const idOf = (id = ID) => (fs.existsSync(path.join(sessions, `${ id }.id`)) ? fs.readFileSync(path.join(sessions, `${ id }.id`), 'utf8').trim() : '');
  // What state-api's attach hands the adapter (attachOpts): its id, its session id read off `.id`, its places.
  const opts = (id = ID) => ({
    id, adapter: 'stream-json', cli: 'claude', sessionId: idOf(id), cwd: work, workdir: work, home, sessionsDir: sessions, env, asPaneUser, bin: path.join(bin, 'claude'), exitGraceMs: 3_000,
  });
  const adapters = [];
  const manager = () => {
    const mgr = new ProviderAdapterManager({ sessionsDir: sessions });

    mgr.register('stream-json', (o) => {
      const a = new Connected(o);

      adapters.push(a);

      return a;
    });

    return mgr;
  };

  return {
    root,
    home,
    work,
    sessions,
    cluster,
    claude:   () => lines('claude'),
    argv:     () => lines('argv'),
    record:   () => (fs.existsSync(path.join(sessions, `${ ID }.connection`)) ? fs.readFileSync(path.join(sessions, `${ ID }.connection`), 'utf8') : null),
    idOf,
    opts,
    manager,
    adapters,
    settings: () => fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8'),
    /** One structured start, as attach makes it: the adapter, claude's turn at its stdin, and then closed. */
    async stream({ id = ID, keep = false } = {}) {
      const before = lines('claude').length;
      const a = new Connected(opts(id));

      adapters.push(a);
      await a.startSession(opts(id));
      await until('claude to start', () => lines('claude').length > before);
      await until('its session id', () => !!a.state.sessionId);
      if (!keep) {
        await a.close();
      }

      return { adapter: a, run: lines('claude')[before] };
    },
    /** The real claude-session.sh, as the Terminal runs it for this conversation. */
    pane() {
      const before = lines('claude').length;
      const out = path.join(logs, 'pane');
      const fd = fs.openSync(out, 'w');

      spawnSync('/bin/bash', [SESSION_SH, '', path.join(sessions, `${ ID }.id`)], {
        cwd: work, env, stdio: ['ignore', fd, fd], timeout: 30_000,
      });
      fs.closeSync(fd);

      return { text: fs.readFileSync(out, 'utf8'), run: lines('claude')[before] };
    },
    async done() {
      await Promise.allSettled(adapters.map((a) => a.close()));
    },
  };
}

/** What every run must hold: the key on no command line and in no file it may not be in, settings.json as it was. */
function clean(r) {
  for (const argv of r.argv()) {
    assert.ok(!argv.join(' ').includes(KEY), `the key is no argument: ${ argv[0] } ${ argv[1] || '' }`);
  }
  for (const argv of r.argv().filter((a) => a[0] === 'kubectl')) {
    assert.equal(argv[1], `KUBECONFIG=${ fs.existsSync('/seed/pod-kubeconfig') ? '/seed/pod-kubeconfig' : '/dev/null' }`, 'kubectl as the pod');
  }
  assert.equal(r.settings(), '{"model":"opus"}\n', 'settings.json is untouched');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) => {
    const p = path.join(d, e.name);

    return e.isDirectory() ? walk(p) : fs.readFileSync(p, 'utf8').includes(KEY);
  });

  for (const dir of ['home', 'sessions', 'conversations']) {
    assert.equal(walk(path.join(r.root, dir)), false, `nor in any file under ${ dir }`);
  }
  for (const a of r.adapters) {
    assert.ok(!JSON.stringify(a.snapshot()).includes(KEY), 'nor in what the chat is sent');
    assert.ok(!a.spawnArgs.join(' ').includes(KEY) && !a.stderrChunks.join('').includes(KEY), 'nor in what the adapter keeps');
    assert.ok(!JSON.stringify({ ...a.opts, env: undefined }).includes(KEY) && !JSON.stringify(a.opts.env || {}).includes(KEY), 'nor in the options it was made with');
  }
}

test('a login conversation gets none of the three variables after the choice moved to AWS, inherited ones taken away', async() => {
  const r = rig({ settings: AWS_SETTINGS, key: KEY, started: true });

  try {
    const { run } = await r.stream();

    assert.equal(run.mode, 'stream');
    assert.deepEqual(run.vars, {}, 'nothing of AWS, and nothing agents-api inherited');
    assert.deepEqual(run.args.slice(run.args.indexOf('--resume'), run.args.indexOf('--resume') + 2), ['--resume', STARTED]);
    assert.equal(r.record(), null, 'and it is not recorded as anything');
    assert.ok(!r.argv().some((a) => a[0] === 'kubectl'), 'a conversation already begun on the login does not ask the cluster');
    clean(r);
  } finally {
    await r.done();
  }
});

test('an AWS conversation gets them after the choice moved back to the login', async() => {
  const r = rig({
    settings: LOGIN_SETTINGS, key: KEY, recorded: 'aws', started: true,
  });

  try {
    const { run } = await r.stream();

    assert.deepEqual(run.vars, AWS_ENV);
    assert.equal(r.record(), 'aws\n');
    clean(r);
  } finally {
    await r.done();
  }
});

test('a conversation with nothing recorded counts as the login, and so does any record that is not aws', async() => {
  for (const recorded of [undefined, 'login', 'AWS ', 'bedrock']) {
    const r = rig({
      settings: AWS_SETTINGS, key: KEY, recorded, started: true,
    });

    try {
      assert.deepEqual((await r.stream()).run.vars, {}, `record ${ JSON.stringify(recorded) }`);
      clean(r);
    } finally {
      await r.done();
    }
  }
});

test('a fresh structured start takes the cluster\'s choice, keeps claude\'s session in .id, and resumes on it after the choice moved', async() => {
  const r = rig({ settings: AWS_SETTINGS, key: KEY });

  try {
    const first = await r.stream();

    assert.deepEqual(first.run.vars, AWS_ENV);
    assert.ok(!first.run.args.includes('--resume'), 'a new conversation');
    assert.equal(r.record(), 'aws\n', 'recorded as the pane loop records it');
    assert.equal(r.idOf(), NEW_SESSION, 'and its session where the pane loop keeps it');
    r.cluster.settings(LOGIN_SETTINGS);
    const again = await r.stream();

    assert.deepEqual(again.run.vars, AWS_ENV, 'begun on AWS, it stays there');
    assert.deepEqual(again.run.args.slice(again.run.args.indexOf('--resume'), again.run.args.indexOf('--resume') + 2), ['--resume', NEW_SESSION]);
    clean(r);
  } finally {
    await r.done();
  }
  for (const settings of [LOGIN_SETTINGS, undefined, { via: 'aws', workspace: WS }]) {
    const login = rig({ settings, key: KEY });

    try {
      const first = await login.stream();

      assert.deepEqual(first.run.vars, {}, `settings ${ JSON.stringify(settings) }`);
      assert.equal(login.record(), null);
      login.cluster.settings(AWS_SETTINGS);
      assert.deepEqual((await login.stream()).run.vars, {}, 'begun on the login, it stays there once the choice is AWS');
      assert.equal(login.record(), null);
      clean(login);
    } finally {
      await login.done();
    }
  }
});

test('an AWS conversation whose key is gone stops with its reason, in the pane loop\'s words, and claude never runs', async() => {
  const r = rig({ settings: LOGIN_SETTINGS, recorded: 'aws', started: true });
  const why = 'Claude cannot connect: it started on Claude Platform on AWS, and its API key is no longer saved (Settings → Agent CLI)';

  try {
    const mgr = r.manager();
    const heard = [];

    mgr.subscribe(ID, (msg) => heard.push(msg));
    await assert.rejects(mgr.attach(ID, r.opts()), (e) => e.message === why);
    assert.deepEqual(r.claude(), [], 'claude never ran: not on AWS, and not on the login');
    assert.equal(mgr.get(ID), null, 'and nothing is left running');
    const said = heard.filter((m) => m.kind === 'adapter_state').pop();

    assert.equal(said.state.phase, 'gone');
    assert.equal(said.state.status, why, 'the chat says why, as projectAdapterState reads `status`');
    assert.equal(said.state.error, why);
    assert.ok(heard.some((m) => m.kind === 'adapter_event' && m.event.type === 'error' && m.event.error === why));
    assert.equal(r.record(), 'aws\n', 'still an AWS conversation');
    // The same words the chat takes from the pane loop for the same conversation in the Terminal.
    const pane = r.pane();

    assert.equal(pane.run, undefined, 'and the Terminal does not start it on the login either');
    assert.equal(deriveState({ attached: true, alive: false, paneText: pane.text }).status, why);
    // Once Settings has the key again, the next start goes, on AWS.
    r.cluster.key(KEY);
    await mgr.attach(ID, r.opts());
    await until('claude to start', () => r.claude().length === 1);
    assert.deepEqual(r.claude()[0].vars, AWS_ENV);
    assert.equal(mgr.get(ID).snapshot().status, undefined, 'and the reason is gone with the stop');
    clean(r);
  } finally {
    await r.done();
  }
});

test('so does one whose workspace or region is gone, or whose cluster cannot be read, and a new one whose choice cannot be read', async() => {
  const cases = [
    [{ settings: { via: 'login' }, key: KEY, recorded: 'aws', started: true }, /^Claude cannot connect: it started on Claude Platform on AWS, and its workspace ID or region is no longer set/],
    [{
      settings: AWS_SETTINGS, key: KEY, recorded: 'aws', started: true, kubectlFails: true,
    }, /^Claude cannot connect: it started on Claude Platform on AWS, and its workspace and region could not be read \(Unable to connect to the server/],
    [{ settings: AWS_SETTINGS, key: KEY, kubectlFails: true }, /^Claude cannot connect: how new conversations connect could not be read \(/],
    // A pod whose kubectl has not come, or is still being written (V102).
    [{ settings: AWS_SETTINGS, key: KEY, kubectlMode: 0 }, /^Claude cannot connect: your agent is still starting\. Try again in a moment$/],
    [{
      settings: AWS_SETTINGS, key: KEY, recorded: 'aws', started: true, kubectlMode: 0o644,
    }, /^Claude cannot connect: your agent is still starting\. Try again in a moment$/],
  ];

  for (const [given, reason] of cases) {
    const r = rig(given);

    try {
      await assert.rejects(r.stream(), (e) => reason.test(e.message));
      assert.deepEqual(r.claude(), [], 'claude never ran');
      assert.match(r.adapters[0].snapshot().status, reason);
      clean(r);
    } finally {
      await r.done();
    }
  }
});

test('a helper that says nothing stops an AWS conversation and leaves a login one on the login, as the pane loop does', () => {
  assert.deepEqual(connectionFromLines([''], 'aws'), { via: 'stop', why: CONNECTION_UNREAD });
  assert.deepEqual(connectionFromLines([], ''), { via: 'login' });
  assert.deepEqual(connectionFromLines(['aws', 'https://x', ''], 'aws'), { via: 'stop', why: CONNECTION_UNREAD }, 'an AWS answer short of a value');
  assert.match(read('seed/claude-session.sh'), new RegExp(`CONN_WHY='${ CONNECTION_UNREAD }'`), 'in the pane loop\'s own words');
  const env = connectionEnv({ PATH: '/bin', ANTHROPIC_AUTH_TOKEN: 'inherited' }, { via: 'login' });

  assert.deepEqual(env, { PATH: '/bin' });
  assert.deepEqual(CONNECTION_VARS, VARS);
});

test('nothing is written to settings.json, and the key is in no argument list, whichever way a conversation connects', async() => {
  const runs = [
    { settings: AWS_SETTINGS, key: KEY },
    { settings: LOGIN_SETTINGS, key: KEY, recorded: 'aws', started: true },
    { settings: AWS_SETTINGS, key: KEY, started: true },
  ];

  for (const given of runs) {
    const r = rig(given);

    try {
      await r.stream();
      const helper = r.argv().filter((a) => a[0] === 'as-pane-user' && a[2] === HELPER);

      assert.equal(helper.length, 1, 'the helper is asked once, as the pane user');
      assert.deepEqual(helper[0].slice(2), [HELPER, path.join(r.sessions, `${ ID }.connection`), given.started ? '0' : '1'], 'with the record and whether it is fresh, as claude-session.sh asks it');
      assert.ok(r.argv().some((a) => a[0] === 'as-pane-user' && a[1].endsWith('/claude') && a.includes('--print')), 'and claude as the pane user too');
      clean(r);
    } finally {
      await r.done();
    }
  }
  const src = read('seed/agent/claude-stream-connection.mjs').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');

  assert.ok(!/settings\.json/.test(src), 'its code never names settings.json');
  // One copy of the rules: the record, the choice, the key and the URL are the helper's, which it runs.
  assert.ok(!/kubectl|wrkspc_|aws-external-anthropic|claude-platform|dev-settings|Claude Code sign-in/.test(src), 'and holds none of the helper\'s rules');
});

test('the hand-off to the Terminal and back keeps a login conversation on the login after the choice moved to AWS', async() => {
  const r = rig({ settings: LOGIN_SETTINGS, key: KEY, started: true });

  try {
    const mgr = r.manager();

    // Begun in the Terminal on the login; the choice then moves; the chat takes it over, and gives it back.
    r.cluster.settings(AWS_SETTINGS);
    const adapter = await mgr.handoffToAdapter(ID, { ...r.opts(), adapter: 'stream-json', stopTmux: async() => {} });

    await until('claude to start', () => r.claude().length === 1);
    assert.deepEqual(r.claude()[0].vars, {});
    assert.ok(r.claude()[0].args.includes(STARTED), 'the same transcript');
    assert.deepEqual(await mgr.handoffToTmux(ID), { handedOff: true, previousMode: 'stream-json' });
    assert.equal(adapter.paused, true);
    const pane = r.pane();

    assert.deepEqual(pane.run.vars, {}, 'the Terminal resumes it on the login');
    assert.deepEqual(pane.run.args.slice(-2), ['--resume', STARTED]);
    assert.equal(r.record(), null);
    clean(r);
  } finally {
    await r.done();
  }
});

test('the hand-off both ways keeps a structured AWS conversation on AWS after the choice moved to the login', async() => {
  const r = rig({ settings: AWS_SETTINGS, key: KEY });

  try {
    const mgr = r.manager();

    await mgr.attach(ID, r.opts());
    await until('claude to start', () => r.claude().length === 1 && r.idOf() === NEW_SESSION);
    assert.deepEqual(r.claude()[0].vars, AWS_ENV);
    r.cluster.settings(LOGIN_SETTINGS);
    await mgr.handoffToTmux(ID);
    const pane = r.pane();

    assert.deepEqual(pane.run.vars, AWS_ENV, 'the Terminal resumes the structured chat\'s transcript on AWS');
    assert.deepEqual(pane.run.args.slice(-2), ['--resume', NEW_SESSION]);
    // And back: the paused adapter starts again, and asks again.
    await mgr.handoffToAdapter(ID, { ...r.opts(), adapter: 'stream-json', stopTmux: async() => {} });
    await until('claude to start again', () => r.claude().length === 3);
    assert.equal(r.claude()[2].mode, 'stream');
    assert.deepEqual(r.claude()[2].vars, AWS_ENV);
    assert.ok(r.claude()[2].args.includes(NEW_SESSION));
    assert.equal(r.argv().filter((a) => a[0] === 'as-pane-user' && a[2] === HELPER).length, 2, 'asked at each start');
    clean(r);
  } finally {
    await r.done();
  }
});

test('a fork of a structured AWS conversation keeps AWS after the choice moved; a fork of a login one stays the login', async() => {
  for (const [settings, recordWanted, envWanted] of [[AWS_SETTINGS, 'aws\n', AWS_ENV], [LOGIN_SETTINGS, null, {}]]) {
    const r = rig({ settings, key: KEY });

    try {
      // The original, started structured, keeps its session where the fork looks for it.
      await r.stream({ id: 'p-src' });
      assert.equal(r.idOf('p-src'), NEW_SESSION, 'a structured conversation can be forked: its transcript is named');
      // The conversation's folder of claude's transcripts, where the fork writes its copy and a start looks for it.
      const projectDir = path.join(r.home, '.claude/projects', r.work.replace(/\//g, '-'));
      const uuid = 'bbbbbbbb-0000-0000-0000-000000000002';

      write(path.join(projectDir, `${ NEW_SESSION }.jsonl`), `${ JSON.stringify({ sessionId: NEW_SESSION, type: 'user' }) }\n`, 0o644);
      const out = spawnSync('/bin/bash', ['-c', forkScript({
        sessions: r.sessions, source: 'p-src', target: ID, uuid, projectDir,
      }).join('\n')], { encoding: 'utf8', env: { PATH: `${ path.dirname(process.execPath) }:/usr/bin:/bin` } });

      assert.equal(out.stdout.trim(), 'FORKED', out.stderr);
      assert.equal(paneForkConnection(fs, r.sessions, 'p-src', ID), true);
      r.cluster.settings(settings === AWS_SETTINGS ? LOGIN_SETTINGS : AWS_SETTINGS);
      const fork = await r.stream();

      assert.equal(r.record(), recordWanted);
      assert.deepEqual(fork.run.vars, envWanted);
      assert.deepEqual(fork.run.args.slice(fork.run.args.indexOf('--resume'), fork.run.args.indexOf('--resume') + 2), ['--resume', uuid]);
      clean(r);
    } finally {
      await r.done();
    }
  }
});

test('the sign-in conversation is the login in a structured chat too, whatever the cluster\'s choice', async() => {
  const r = rig({ settings: AWS_SETTINGS, key: KEY, title: SIGNIN_TITLE });

  try {
    assert.deepEqual((await r.stream()).run.vars, {});
    assert.equal(r.record(), null);
    assert.ok(!r.argv().some((a) => a[0] === 'kubectl'), 'the choice is not even read');
    clean(r);
  } finally {
    await r.done();
  }
});

test('agents-api runs Claude Code\'s structured chat only through the connection, and the seed carries it', () => {
  const api = read('seed/agent/state-api.mjs');

  assert.match(api, /seedImport\('claude-stream-connection\.mjs', /);
  assert.match(api, /if \(claude\?\.ClaudeStreamAdapter && connected\?\.claudeStreamConnected\) \{\n\s+const ConnectedClaude = connected\.claudeStreamConnected\(claude\.ClaudeStreamAdapter, \{\n\s+sessionsDir: SESSIONS_DIR,\n\s+helper:\s+`\$\{ SEED \}\/claude-platform-env\.mjs`,\n\s+asPaneUser,/);
  assert.match(api, /mgr\.register\('stream-json', \(opts\) => new ConnectedClaude\(opts\)\);/);
  assert.ok(!/new claude\.ClaudeStreamAdapter\(/.test(api), 'never the bare adapter: without the connection, no stream-json, and paneStart starts the terminal');
  const generated = read('seed.generated.ts');

  assert.ok(generated.includes('"claude-stream-connection.mjs"') || generated.includes("'claude-stream-connection.mjs'"), 'gen-seed packs it into /seed');
  // Every structured start since 0.3.1003 (the start, the chat, typing into one at rest, the hand-off back, the restore
  // after a restart) builds its options in one place and goes through the manager, whose factory is the connected one.
  const attaches = api.match(/mgr\.(attach|handoffToAdapter)\(/g) || [];

  assert.ok(attaches.length >= 5, `${ attaches.length } attach sites`);
  for (const site of ['async function paneType(', 'async function paneStart(', 'async function restoreStructuredSessions(']) {
    const body = api.slice(api.indexOf(site), api.indexOf('\n}\n', api.indexOf(site)));

    assert.match(body, /buildStructuredAttachOpts\(/, site);
    assert.match(body, /mgr\.attach\(/, site);
  }
  assert.equal((api.match(/claude-stream-adapter\.mjs/g) || []).length, 1, 'and nothing else loads the adapter class');
  // And the adapter spawns claude in one place, the start this wraps.
  const adapter = read('seed/agent/claude-stream-adapter.mjs');

  assert.equal((read('seed/agent/provider-adapter.mjs').match(/this\.spawnFn\(/g) || []).length, 1);
  assert.deepEqual([adapter.match(/this\.spawnFn\(/g), adapter.match(/this\._launch\(/g)?.length], [null, 1]);
  assert.match(adapter.slice(adapter.indexOf('async startSession('), adapter.indexOf('_readHistory(transcript, tail) {')), /this\._launch\(/);
});

test('a session restored after agents-api restarts asks again: AWS kept after the choice moved, stopped once its key is gone', async() => {
  const r = rig({ settings: AWS_SETTINGS, key: KEY });

  try {
    const before = r.manager();

    await before.attach(ID, r.opts());
    await until('claude to start', () => r.claude().length === 1 && r.idOf() === NEW_SESSION);
    await until('the restart registry', () => before.readActiveRegistry().sessions[ID]?.sessionId === NEW_SESSION);
    // agents-api stops, keeping what it restores (closeAll on shutdown); the choice moves meanwhile.
    await before.closeAll({ preserveRegistry: true });
    r.cluster.settings(LOGIN_SETTINGS);
    const after = r.manager();
    const entry = after.readActiveRegistry().sessions[ID];

    // As restoreStructuredSessions attaches it: buildStructuredAttachOpts reads `.id` again.
    await after.attach(entry.id, { ...r.opts(), cwd: entry.cwd, home: entry.home });
    await until('claude to start again', () => r.claude().length === 2);
    assert.deepEqual(r.claude()[1].vars, AWS_ENV);
    assert.deepEqual(r.claude()[1].args.slice(r.claude()[1].args.indexOf('--resume'), r.claude()[1].args.indexOf('--resume') + 2), ['--resume', NEW_SESSION]);
    await after.closeAll({ preserveRegistry: true });
    r.cluster.key('');
    const again = r.manager();

    await assert.rejects(again.attach(ID, r.opts()), /^Error: Claude cannot connect: it started on Claude Platform on AWS, and its API key is no longer saved/);
    assert.equal(r.claude().length, 2, 'not restored on the login');
    clean(r);
  } finally {
    await r.done();
  }
});

test('a stopped AWS conversation keeps its history in view beside the reason, read back as a start reads it', async() => {
  const r = rig({ settings: LOGIN_SETTINGS, recorded: 'aws', started: true });

  try {
    const file = claudeTranscriptPath(STARTED, { home: r.home, cwd: r.work });

    write(file, `${ [
      { type: 'user', uuid: 'u-1', timestamp: '2026-12-16T10:00:00Z', message: { role: 'user', content: 'Check git status' } },
      {
        type: 'assistant', uuid: 'a-1', timestamp: '2026-12-16T10:00:02Z', message: { id: 'msg_1', role: 'assistant', content: [{ type: 'text', text: 'Working tree is clean.' }] },
      },
    ].map((l) => JSON.stringify(l)).join('\n') }\n`, 0o644);
    const mgr = r.manager();

    await assert.rejects(mgr.attach(ID, r.opts()), /API key is no longer saved/);
    const a = r.adapters[0];

    assert.deepEqual(a.snapshot().turns.map((t) => [t.role, t.text]), [['user', 'Check git status'], ['assistant', 'Working tree is clean.']]);
    assert.match(a.snapshot().status, /^Claude cannot connect: /);
    assert.deepEqual(r.claude(), []);
    clean(r);
  } finally {
    await r.done();
  }
});

test('the login gate lets a new conversation start on AWS Connected whichever runtime it starts on', () => {
  const signedOut = { claude: { error: 'Claude is not signed in' }, agy: null };
  const health = systemHealthOf({ usage: signedOut, claude: { via: 'aws', workspace: WS, region: 'us-east-1', state: 'connected' } });

  for (const chatAdapter of [undefined, 'structured', 'tmux']) {
    const prefs = { cli: 'claude', ...(chatAdapter ? { chatAdapter } : {}) };

    assert.equal(signinNeeded(health), false);
    assert.equal(setupStatusOf({ health, prefs }).steps.find((s) => s.id === 'agent').state, 'done', `chatAdapter ${ chatAdapter }`);
  }
  // The structured start asks nothing of the login on the way: agents-api's start and the adapter have no gate of their own.
  const api = read('seed/agent/state-api.mjs');
  const start = api.slice(api.indexOf('async function paneStart('), api.indexOf('\n}\n', api.indexOf('async function paneStart(')));

  assert.ok(start.includes('mgr.attach(id,') && !/signin|signed-out|Not logged in|login/i.test(start));
  assert.ok(!/signin|signed-out|Not logged in/i.test(read('seed/agent/claude-stream-connection.mjs')));
});
