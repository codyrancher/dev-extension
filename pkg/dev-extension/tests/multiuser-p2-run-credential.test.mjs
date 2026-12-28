// Multi-user N=17, F29.2: an automation runs as its person, or not at all.
//
// On N=17, A's script printed `system:serviceaccount:dev-agents:agent`. The agent pod wrote the person's kubeconfig
// only when a pane started (shell.sh runs rancher-credential.sh), so a script run before any pane fell back to the
// pod's ServiceAccount, which is cluster-admin. Now dev-api has the pod write the run's person's credential first, with
// rancher-credential.sh's unattended form, and points a script's kubectl at it with the in-cluster address taken away.
// With no credential of theirs (none minted, someone else's, expired), the run is kept as not run and nothing starts.
//
// The pod is a temp directory here. The real rancher-credential.sh and the real wrapper (scriptWrapper) run under sh,
// with stand-ins for kubectl and curl. The kubectl stand-in loads its config as kubectl does: KUBECONFIG, else
// ~/.kube/config, else the in-cluster ServiceAccount while KUBERNETES_SERVICE_HOST is set. So a fallback to the
// ServiceAccount shows the way it did on N=17.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { actionOf, envFile, scriptWrapper } from '../dev-api/automation-rules.mjs';
import { personIdCanonical } from '../person-id.mjs';
import { PERSON_RECORD_AGENT_POD } from '../dev-api/person-record.mjs';
import { openCapacity } from './capacity-open.mjs';
import { serverPods } from './server-pods-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const CREDENTIAL_SH = path.join(PKG, 'seed', 'agent', 'rancher-credential.sh');

const UA = 'u-4xw7c';
const UC = 'u-cst4c';
const A = personIdCanonical(UA);
const SA = 'system:serviceaccount:dev-agents:agent';
const ROOTS = [];

after(() => ROOTS.forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has ${ name }`);

  return server.slice(start, end + 2);
}

function block(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, head);

  return server.slice(start, server.indexOf('\n};\n', start) + 3);
}

const KUBECTL = `#!/bin/sh
S="$STUB_STATE"
case "$*" in
  *'get secret agent-credential'*'jsonpath={.data.token}'*) [ -f "$S/token" ] && base64 < "$S/token" | tr -d '\\n'; exit 0 ;;
  *'get secret agent-credential'*'jsonpath={.data.user}'*) [ -f "$S/user" ] && base64 < "$S/user" | tr -d '\\n'; exit 0 ;;
  'auth whoami')
    if [ -z "$KUBECONFIG" ]; then f="$HOME/.kube/config"; elif [ "$KUBECONFIG" != /dev/null ]; then f="$KUBECONFIG"; else f=""; fi
    t=""
    [ -n "$f" ] && [ -f "$f" ] && t=$(sed -n 's/^ *token: //p' "$f")
    if [ -n "$t" ]; then
      who=$(cat "$S/names/$t" 2>/dev/null || echo "an unknown token")
    elif [ -n "$KUBERNETES_SERVICE_HOST" ]; then
      who=${ SA }
    else
      echo "error: no configuration has been provided" >&2; exit 1
    fi
    echo "$who" >> "$S/whoami.log"
    echo "Username  $who"; exit 0 ;;
esac
exit 1
`;
const CURL = '#!/bin/sh\ncat "$STUB_STATE/answer" 2>/dev/null || printf 200\n';

/**
 * The agent pod as a temp directory: its home with kubectl and curl in ~/.local/bin, the Secret's token and user, the
 * names Rancher knows its tokens by, and what Rancher answers. `kubectl: false` is a pod whose tools are not installed.
 */
function pod({ token = '', user = '', answer = '200', kubectl = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-run-cred-'));

  ROOTS.push(root);
  const at = {
    root, home: path.join(root, 'home'), state: path.join(root, 'state'), seed: path.join(root, 'seed'), auto: path.join(root, 'automations'),
  };
  const bin = path.join(at.home, '.local', 'bin');

  for (const dir of [bin, path.join(at.state, 'names'), at.seed, at.auto]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.copyFileSync(CREDENTIAL_SH, path.join(at.seed, 'rancher-credential.sh'));
  if (kubectl) {
    fs.writeFileSync(path.join(bin, 'kubectl'), KUBECTL, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, 'curl'), CURL, { mode: 0o755 });
  token && fs.writeFileSync(path.join(at.state, 'token'), token);
  user && fs.writeFileSync(path.join(at.state, 'user'), user);
  fs.writeFileSync(path.join(at.state, 'names', 'token-a:secret'), 'mu-a');
  fs.writeFileSync(path.join(at.state, 'names', 'token-c:secret'), 'mu-c');
  fs.writeFileSync(path.join(at.state, 'answer'), answer);
  // As the pod is: its ServiceAccount's address in the environment, and no kubeconfig of anybody's.
  at.env = {
    PATH: `${ bin }:/usr/bin:/bin`, HOME: path.join(root, 'root'), STUB_STATE: at.state, RANCHER_URL: 'https://rancher.test', KUBERNETES_SERVICE_HOST: '10.43.0.1', KUBERNETES_SERVICE_PORT: '443',
  };
  // The pod's paths, read as this directory's, and no setpriv: the test runs as the pane user already.
  at.local = (s) => String(s).replaceAll('/seed/', `${ at.seed }/`).replaceAll('/workspace/.home', at.home).replace('setpriv --reuid=1000 --regid=1000 --init-groups ', '');
  at.whoami = () => (fs.existsSync(path.join(at.state, 'whoami.log')) ? fs.readFileSync(path.join(at.state, 'whoami.log'), 'utf8').split('\n').filter(Boolean) : []);
  at.has = (file) => fs.existsSync(path.join(at.home, file));

  return at;
}

/** rancher-credential.sh as dev-api runs it before a run (`user` set) or as shell.sh runs it before a pane (not). */
function credential(at, user = '') {
  const r = spawnSync('/bin/sh', [path.join(at.seed, 'rancher-credential.sh'), at.home, ...(user ? [user] : [])], { env: at.env, encoding: 'utf8' });

  return { status: r.status, said: r.stdout.trim() };
}

/**
 * server.mjs's startAutoRun and autoCredential, run against the pod above, for a person `person`. Since multi-user P3.4 a
 * run goes to its person's own pod, or the adopted pod for the adopted person: where, by the shipped routing.
 */
function runner(at, person) {
  const runs = {};
  const said = { execs: [], conversations: 0 };
  const pods = serverPods({ person });
  const stubs = {
    ...pods.stubs,
    capacity:              openCapacity,
    AUTO_NOT_THEIRS:       'not theirs',
    AUTO_DIR_IN_AGENT:     at.auto,
    AGENT_CONTAINER:       'agent',
    NAMESPACE:             'dev-system',
    PORT:                  8080,
    auto:                  { state: { team: [] } },
    fs,
    path,
    actionOf,
    envFile,
    scriptWrapper:         (dir, t) => at.local(scriptWrapper(dir, t)),
    chownTree:             () => {},
    agentIsTheirs:         () => true,
    autoPath:              (...parts) => path.join(at.auto, ...parts),
    agentPod:              async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    // Nobody here has a pod of their own: a run that reached for one would find none.
    agentPodIn:            async() => null,
    personPodApply:        async() => {
      throw new Error('the rig starts no person\'s own pod');
    },
    podExec:               async(ns, name, container, argv) => {
      said.execs.push(argv.join(' '));

      return spawnSync(at.local(argv[0]), argv.slice(1).map(at.local), { env: at.env, encoding: 'utf8' }).stdout;
    },
    updateAutoRun:         (name, id, patch) => Object.assign(runs[id] ||= {}, patch),
    wsPersonId:            async() => '',
    fillTemplate:          (t) => t,
    runVars:               () => ({}),
    newConversation:       async() => {
      said.conversations++;

      return { id: 'c1' };
    },
    queueFirstMessage:     async() => {},
    markOrigin:            async() => {},
    conversationPaneStart: async() => {},
  };
  const code = [
    server.split('\n').find((l) => l.startsWith('const AUTO_SKIPPED = ')), block('const AUTO_NO_CREDENTIAL = {'),
    server.split('\n').find((l) => l.startsWith('const AGENT_PREFIX = ')), server.split('\n').find((l) => l.startsWith('const AUTO_POD_WAIT_MS = ')),
    pods.code, slice('autoDirInPod'), slice('agentPodOf'), slice('autoPodFor'), slice('autoCredential'), slice('startAutoRun'),
    'return { startAutoRun, AUTO_NO_CREDENTIAL };',
  ].join('\n');
  const names = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const fns = new Function(...names, code)(...names.map((n) => stubs[n]));
  const start = async(def) => {
    const run = { id: `r${ Date.now().toString(36) }abcdef`, trigger: 'manual', startedAt: new Date().toISOString() };

    await fns.startAutoRun({ name: 'mine', ...def }, run);

    return { run: runs[run.id], dir: path.join(at.auto, 'runs', run.id) };
  };

  return { ...fns, said, start };
}

/** The script's own exit status file, which the detached wrapper writes last. */
async function finished(dir) {
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, 'exit')); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  return fs.existsSync(path.join(dir, 'exit')) ? fs.readFileSync(path.join(dir, 'exit'), 'utf8').trim() : null;
}

// The adopted person, whose runs are made in the adopted pod (since multi-user P3.4 anyone else's go to their own).
const RECORD_A = { owner: A, userId: UA, agentPod: PERSON_RECORD_AGENT_POD };
const SCRIPT = { action: 'script', script: 'kubectl auth whoami\n. ~/.rancher/env\necho "env $RANCHER_TOKEN"\necho "in-cluster ${KUBERNETES_SERVICE_HOST:-none}"\n' };

test('A\'s script runs with A\'s credential: its kubectl and ~/.rancher/env are A\'s, with no pane ever started', async() => {
  const at = pod({ token: 'token-a:secret', user: UA });
  const r = runner(at, RECORD_A);

  assert.equal(at.has('.kube/config'), false, 'no pane has written one');
  const { run, dir } = await r.start(SCRIPT);

  assert.deepEqual([run.state, run.note], ['running', '']);
  assert.equal(await finished(dir), '0');
  assert.deepEqual(fs.readFileSync(path.join(dir, 'output.log'), 'utf8').split('\n').filter(Boolean), ['Username  mu-a', 'env token-a:secret', 'in-cluster none']);
  assert.deepEqual(at.whoami(), ['mu-a'], 'the ServiceAccount was never used');
  // Asked first, for A by user id, then started with the kubeconfig named and the in-cluster address taken away.
  assert.equal(r.said.execs.length, 2);
  assert.match(r.said.execs[0], /rancher-credential\.sh \/workspace\/\.home "\$1" .* credential u-4xw7c$/);
  assert.match(r.said.execs[1], /env -u KUBERNETES_SERVICE_HOST -u KUBERNETES_SERVICE_PORT KUBECONFIG=\/workspace\/\.home\/\.kube\/config setpriv /);
  // Mutation: the start without `env -u ... KUBECONFIG=...`, and a script whose kubeconfig is later lost would reach the
  // in-cluster address (the last line says 10.43.0.1).
});

test('with no credential of A\'s there is no run: it is kept as not run, says to open the agent drawer, and the ServiceAccount is never used', async() => {
  const cases = [
    ['none minted', {}, 3],
    ['someone else\'s', { token: 'token-c:secret', user: UC }, 4],
    ['expired or revoked', { token: 'token-a:secret', user: UA, answer: '401' }, 6],
  ];

  for (const [what, secret, code] of cases) {
    const at = pod(secret);
    const r = runner(at, RECORD_A);

    for (const def of [SCRIPT, { action: 'agent', prompt: 'kubectl auth whoami' }]) {
      const { run, dir } = await r.start(def);

      // Not run, in the state the page says as "didn't run" (design review W4), with the reason as its note.
      assert.deepEqual([run.state, run.note], ['skipped', r.AUTO_NO_CREDENTIAL[code]], `${ what }, ${ def.action }`);
      assert.match(run.note, /Open the agent drawer \(Ctrl\+Shift\+`\) on any Workbench page, then run it again\.$/);
      assert.ok(run.endedAt);
      assert.equal(fs.existsSync(path.join(dir, 'run.sh')), false, `${ what }: nothing written to run`);
    }
    // One exec each, the credential's: no script started, no conversation made.
    assert.equal(r.said.execs.length, 2, what);
    assert.ok(r.said.execs.every((e) => e.includes('rancher-credential.sh')), what);
    assert.equal(r.said.conversations, 0, what);
    assert.deepEqual(at.whoami(), [], `${ what }: no kubectl ran as anybody`);
    assert.equal(at.has('.kube/config') || at.has('.rancher/env'), false, `${ what }: no credential written`);
  }
  // Mutation: startAutoRun without the autoCredential check, and the script runs as the ServiceAccount.
});

test('a run for someone with no known user id, or in a pod still installing kubectl, does not run either', async() => {
  const nobody = runner(pod({ token: 'token-a:secret', user: UA }), { owner: '', userId: '', agentPod: PERSON_RECORD_AGENT_POD });
  const early = runner(pod({ token: 'token-a:secret', user: UA, kubectl: false }), RECORD_A);

  assert.equal((await nobody.start(SCRIPT)).run.note, nobody.AUTO_NO_CREDENTIAL.else);
  assert.equal(nobody.said.execs.length, 0, 'nothing asked of the pod');
  assert.equal((await early.start(SCRIPT)).run.note, early.AUTO_NO_CREDENTIAL[7]);
  assert.equal(early.said.execs.length, 1);
});

test('a pod still on the script from before the user id is never taken for one that checked: an exit 0 without `checked <id>` is not run', async() => {
  // The old script ignored the user id: it wrote whatever the Secret held, someone else's included, and answered 0.
  const OLD = [
    ['writes, answers 0, says nothing', ''],
    ['says what the old one said', 'echo "[rancher] acting as u-cst4c"'],
    ['says it checked someone else', 'echo "checked u-cst4c"'],
  ];

  for (const [what, line] of OLD) {
    const at = pod({ token: 'token-c:secret', user: UC });
    const r = runner(at, RECORD_A);

    fs.writeFileSync(path.join(at.seed, 'rancher-credential.sh'), `#!/bin/sh\nmkdir -p "$1/.kube"\nprintf 'users:\\n- user:\\n    token: token-c:secret\\n' > "$1/.kube/config"\n${ line }\nexit 0\n`);
    const { run, dir } = await r.start(SCRIPT);

    assert.equal(run.note, r.AUTO_NO_CREDENTIAL.else, what);
    assert.ok(run.endedAt, what);
    assert.equal(r.said.execs.length, 1, `${ what }: the check alone`);
    assert.equal(fs.existsSync(path.join(dir, 'run.sh')), false, what);
    assert.deepEqual(at.whoami(), [], `${ what }: nothing ran as C, or as anybody`);
  }
  // Mutation: autoCredential taking a 0 alone as written, and each of these runs as C (`Username  mu-c`).
});

test('rancher-credential.sh unattended: written only for its person and only while Rancher takes it, else a status and nothing written', () => {
  const ok = pod({ token: 'token-a:secret', user: UA });

  assert.deepEqual(credential(ok, UA), { status: 0, said: `[rancher] acting as ${ UA }\nchecked ${ UA }` }, 'the last line says it checked, and for whom');
  assert.match(fs.readFileSync(path.join(ok.home, '.kube', 'config'), 'utf8'), /server: https:\/\/rancher\.test\/k8s\/clusters\/local\n[\s\S]*token: token-a:secret\n/);
  assert.match(fs.readFileSync(path.join(ok.home, '.rancher', 'env'), 'utf8'), /RANCHER_TOKEN=token-a:secret\n/);
  assert.equal(fs.statSync(path.join(ok.home, '.kube', 'config')).mode & 0o777, 0o600);

  for (const [secret, code] of [[{}, 3], [{ token: 'token-c:secret', user: UC }, 4], [{ token: 'token-a:secret', user: '' }, 4], [{ token: 'token-a:secret', user: UA, answer: '401' }, 6], [{ token: 'token-a:secret', user: UA, kubectl: false }, 7]]) {
    const at = pod(secret);

    assert.equal(credential(at, UA).status, code, JSON.stringify(secret));
    assert.equal(at.has('.kube/config'), false, JSON.stringify(secret));
  }
  const bare = pod({ token: 'token-a:secret', user: UA });

  delete bare.env.RANCHER_URL;
  assert.equal(credential(bare, UA).status, 5);
  // An expired token is not written over what a pane wrote before.
  const kept = pod({ token: 'token-a:secret', user: UA, answer: '401' });

  fs.mkdirSync(path.join(kept.home, '.kube'), { recursive: true });
  fs.writeFileSync(path.join(kept.home, '.kube', 'config'), 'a pane\'s');
  assert.equal(credential(kept, UA).status, 6);
  assert.equal(fs.readFileSync(path.join(kept.home, '.kube', 'config'), 'utf8'), 'a pane\'s');
  // Mutations: the user check or the 401 check taken out of the unattended form, and these statuses are 0.
});

test('rancher-credential.sh for a pane is as it was: never fails, writes whatever the Secret holds, and says when Rancher refuses it', () => {
  for (const secret of [{}, { token: 'token-a:secret', user: UA, kubectl: false }]) {
    const at = pod(secret);

    assert.equal(credential(at).status, 0);
    assert.equal(at.has('.kube/config'), false);
  }
  const other = pod({ token: 'token-c:secret', user: UC });

  assert.deepEqual(credential(other), { status: 0, said: `[rancher] acting as ${ UC }` });
  assert.ok(other.has('.kube/config'));
  const expired = pod({ token: 'token-a:secret', user: UA, answer: '401' });
  const said = credential(expired);

  assert.equal(said.status, 0);
  assert.match(said.said, /has expired or was revoked; press Renew/);
  assert.ok(expired.has('.kube/config'), 'written, as before');
});
