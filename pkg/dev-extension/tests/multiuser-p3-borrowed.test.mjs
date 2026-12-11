// R1's counters of the phase 2 roads still taken (multi-user phase 3; designs/multi-user/phase3-plan.md, section 1,
// "Counted in borrowed"), which R2 (P3.13) waits 24 h of zeros for: each rises when its old road is used and stays 0
// otherwise. `loginOldPlace` and `credentialOldPlace` are GET /me/agent's answers naming the adopted person's old places;
// `oldSyncDaemon` and `paneAddress` are what each pod's agents-api reports on /healthz, read by dev-api a minute apart.
// And plan 2.7's other half: rancher-credential.sh reads the credential where that answer says, not always the old place.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

import { AGENT_BORROWED_KINDS, agentBorrowedFor } from '../dev-api/agent-borrowed.mjs';
import { AGENT_PLACES_OLD, agentPlaces, agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { PERSON_SCOPE_BORROWED } from '../dev-api/person-scope.mjs';
import { personPodNamespace } from '../dev-api/person-pod.mjs';
import { PERSON_RECORD_AGENT_POD } from '../dev-api/person-record.mjs';

const EXT = path.join(import.meta.dirname, '..');
const server = fs.readFileSync(path.join(EXT, 'dev-api', 'server.mjs'), 'utf8');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p3-borrowed-'));

after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const ADOPTED = { userId: 'u-fakea', owner: 'fakea', agentPod: PERSON_RECORD_AGENT_POD };
const OTHER = { userId: 'u-fakec', owner: 'fakec' };
const failure = (status, message) => Object.assign(new Error(message), { status });

/** One of server.mjs's top-level functions, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `server.mjs has no function ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** GET /me/agent's answer by server.mjs's personAgentAnswer and personAgentPlaces, over a migration list and a pod with none running. */
function meAgent(borrowed, list) {
  const places = new Function('personFinishRegistry', 'agentPlacesAdopted', 'agentPlaces', 'failure', `${ slice('personAgentPlaces') }\nreturn personAgentPlaces;`)( // eslint-disable-line no-new-func
    { get: async() => list() }, agentPlacesAdopted, agentPlaces, failure,
  );
  const unused = () => {
    throw new Error('not reached without a Deployment');
  };

  return new Function('personHere', 'agentPlacesAdopted', 'AGENT_NAMESPACE', 'personPodNamespace', 'personPodLook', 'personPodObjects', 'personPodRoots', // eslint-disable-line no-new-func
    'personPodTreesFor', 'personPodRestart', 'personPodBusyOf', 'PERSON_POD_NAME', 'personAgentPlaces', 'agentBorrowed', `${ slice('personAgentAnswer') }\nreturn personAgentAnswer;`)(
    async(req) => req.person, agentPlacesAdopted, 'dev-agents', personPodNamespace, async() => ({ deployment: null, state: { running: true } }), unused,
    { get: unused }, unused, unused, unused, 'agent', places, borrowed,
  );
}

test('GET /me/agent counts loginOldPlace and credentialOldPlace for each answer naming an old place, and nothing once each migration is applied', async() => {
  const borrowed = agentBorrowedFor();
  let list = [];
  const answer = meAgent(borrowed, () => list);
  const counts = () => {
    const { loginOldPlace, credentialOldPlace } = borrowed.report();

    return { loginOldPlace, credentialOldPlace };
  };

  // Before Finish: the adopted person's answer names both old places, and the answer is the places as they were.
  const first = await answer({ person: ADOPTED });

  assert.deepEqual(first.places, { credential: AGENT_PLACES_OLD.credential, login: AGENT_PLACES_OLD.login });
  await answer({ person: ADOPTED });
  assert.deepEqual(counts(), { loginOldPlace: 2, credentialOldPlace: 2 }, 'one count for each answer');
  // Anyone else's places are in their own namespace from the start.
  await answer({ person: OTHER });
  assert.deepEqual(counts(), { loginOldPlace: 2, credentialOldPlace: 2 }, 'another person\'s answer counts nothing');

  // agent-login applied: only the credential's road is still the old one.
  list = [{ name: 'agent-login', applied: true }];
  assert.deepEqual((await answer({ person: ADOPTED })).places.login, { namespace: 'dev-u-u-fakea', name: 'claude-login' });
  assert.deepEqual(counts(), { loginOldPlace: 2, credentialOldPlace: 3 });

  // Both applied: nothing rises however often it is asked.
  list = [{ name: 'agent-login', applied: true }, { name: 'agent-credential', applied: true }];
  await answer({ person: ADOPTED });
  await answer({ person: ADOPTED });
  assert.deepEqual(counts(), { loginOldPlace: 2, credentialOldPlace: 3 }, 'after Finish, 0 more');

  // An Undo puts the login back where phase 2 left it, and it counts again.
  list = [{ name: 'agent-login', applied: false }, { name: 'agent-credential', applied: true }];
  await answer({ person: ADOPTED });
  assert.deepEqual(counts(), { loginOldPlace: 3, credentialOldPlace: 3 });
  // Mutation: `places: await personAgentPlaces(person)` in personAgentAnswer (no count) - fails.
  // Mutation: compare the name alone in places() - the credential's new place has the old name, and counts after Finish.
});

test('a fresh process counts nothing, and its kinds sit beside phase 2\'s without replacing one', () => {
  const borrowed = agentBorrowedFor();

  assert.deepEqual(borrowed.report(), {
    loginOldPlace: 0, credentialOldPlace: 0, oldSyncDaemon: 0, paneAddress: 0,
  });
  assert.deepEqual(borrowed.where(), { paneAddress: [] });
  assert.deepEqual(Object.keys(borrowed.report()), AGENT_BORROWED_KINDS);
  assert.deepEqual(AGENT_BORROWED_KINDS.filter((kind) => PERSON_SCOPE_BORROWED.includes(kind) || kind === 'since'), []);
  // Nothing an agents-api might answer counts without the old road in it.
  for (const answer of [null, undefined, 'nonsense', {}, { loginSync: null, panesAddress: [] }, { loginSync: { pid: 7, version: 3, alive: true } }, { panesAddress: 'agent-1 fake-ws' }]) {
    borrowed.health('dev-agents', answer);
  }
  borrowed.places(null);
  borrowed.places({ credential: { namespace: 'dev-u-u-fakec', name: 'agent-credential' }, login: { namespace: 'dev-u-u-fakec', name: 'claude-login' } });
  // The old namespace is not the old place by itself (mutation: compare the namespace alone).
  borrowed.places({ credential: { namespace: 'dev-agents', name: 'fake-other' }, login: { namespace: 'dev-system', name: 'fake-other' } });
  assert.deepEqual(Object.values(borrowed.report()), [0, 0, 0, 0]);
});

test('oldSyncDaemon counts each pod\'s phase 2 sync that is running, once, and never R1\'s or a dead one', () => {
  const borrowed = agentBorrowedFor();
  const count = () => borrowed.report().oldSyncDaemon;

  borrowed.health('dev-agents', { loginSync: { pid: 41, version: 0, alive: false } });
  assert.equal(count(), 0, 'a lock left by a daemon that has gone');
  borrowed.health('dev-agents', { loginSync: { pid: 41, version: 3, alive: true } });
  assert.equal(count(), 0, 'R1\'s daemon');
  borrowed.health('dev-agents', { loginSync: { pid: 41, version: 0, alive: true } });
  borrowed.health('dev-agents', { loginSync: { pid: 41, version: 0, alive: true } });
  assert.equal(count(), 1, 'the same daemon read twice is one');
  borrowed.health('dev-agents', { loginSync: { pid: 42, version: 0, alive: true } });
  borrowed.health('dev-u-u-fakec', { loginSync: { pid: 41, version: 0, alive: true } });
  assert.equal(count(), 3, 'another daemon, and another pod\'s with the same pid');
  // Mutation: count on `version === 0` without `alive` - the first read counts.
  // Mutation: key the once on the pod alone - the 42 is not counted.
});

/**
 * A pod's agents-api, as state-api.mjs runs in it, over `root` as its /workspace. Its tmux is a stub that lists the
 * sessions written to `<root>.tmux`, one a line, and answers as a pod with no tmux server when there is no such file.
 */
function agentsApi(t, root) {
  const seed = path.join(DIR, `seed-${ path.basename(root) }`);
  const stubs = path.join(DIR, `stubs-${ path.basename(root) }`);
  const token = 'f'.repeat(64);
  const port = 22000 + (process.pid % 2000);

  fs.mkdirSync(seed, { recursive: true });
  fs.mkdirSync(stubs, { recursive: true });
  for (const file of ['seed/agent/state-api.mjs', 'agent-reads.mjs', 'chat-read.mjs']) {
    fs.copyFileSync(path.join(EXT, file), path.join(seed, path.basename(file)));
  }
  fs.writeFileSync(path.join(stubs, 'tmux'), `#!/bin/sh\n[ "$1" = list-sessions ] && [ -f '${ root }.tmux' ] && exec cat '${ root }.tmux'\necho 'no server running' >&2\nexit 1\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(seed, 'token'), token, { mode: 0o600 });
  const service = spawn(process.execPath, [path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env, PATH: `${ stubs }:${ process.env.PATH }`, STATE_API_PORT: String(port), STATE_API_SEED: seed, STATE_API_TOKEN_FILE: path.join(seed, 'token'), STATE_API_AGENT_ROOT: root,
    },
    stdio: 'ignore',
  });

  t.after(() => service.kill('SIGKILL'));

  return async() => {
    for (let i = 0; i < 100; i++) {
      try {
        return await (await fetch(`http://127.0.0.1:${ port }/healthz`, { headers: { 'x-state-token': token } })).json();
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    throw new Error('agents-api did not answer');
  };
}

test('agents-api reports the panes that kept the address while their tmux session lasts, and dev-api counts each once', async(t) => {
  const root = path.join(DIR, 'workspace');
  const healthz = agentsApi(t, root);
  const borrowed = agentBorrowedFor();

  const sessions = (...names) => fs.writeFileSync(`${ root }.tmux`, names.map((name) => `${ name }\n`).join(''));

  fs.mkdirSync(root, { recursive: true });
  assert.deepEqual((await healthz()).panesAddress, [], 'no list, none kept');
  borrowed.health('dev-agents', await healthz());
  assert.equal(borrowed.report().paneAddress, 0);

  // As shell.sh writes it: `<pane> <workspace>`, one line a pane. Only a pane whose tmux session is live is one, and
  // with no tmux server none is.
  fs.writeFileSync(path.join(root, '.panes-address'), 'agent-3 fake-ws\nagent-4 fake-other\n../x fake-ws\n');
  assert.deepEqual((await healthz()).panesAddress, [], 'no tmux server');
  sessions('mc-agent-3', 'mc-../x');
  assert.deepEqual((await healthz()).panesAddress, [{ pane: 'agent-3', workspace: 'fake-ws' }]);
  borrowed.health('dev-agents', await healthz());
  borrowed.health('dev-agents', await healthz());
  assert.equal(borrowed.report().paneAddress, 1, 'one pane, read twice');
  assert.deepEqual(borrowed.where(), { paneAddress: ['fake-ws'] });

  sessions('mc-agent-3', 'mc-agent-4');
  borrowed.health('dev-agents', await healthz());
  assert.equal(borrowed.report().paneAddress, 2);
  assert.deepEqual(borrowed.where(), { paneAddress: ['fake-other', 'fake-ws'] });

  // Its session ended, and so is its line in the report.
  sessions('mc-agent-4');
  assert.deepEqual((await healthz()).panesAddress, [{ pane: 'agent-4', workspace: 'fake-other' }]);

  // The lock, as before, through the same answer: phase 2's daemon is counted, R1's is not.
  const old = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });

  t.after(() => old.kill('SIGKILL'));
  fs.writeFileSync(path.join(root, '.login-sync.lock'), `${ old.pid } 3`);
  borrowed.health('dev-agents', await healthz());
  assert.equal(borrowed.report().oldSyncDaemon, 0, 'R1\'s');
  fs.writeFileSync(path.join(root, '.login-sync.lock'), String(old.pid));
  borrowed.health('dev-agents', await healthz());
  assert.equal(borrowed.report().oldSyncDaemon, 1, 'phase 2\'s, running');
  // Mutation: drop the live-session check in panesAddress - agent-3 is reported with no tmux server, and after its end.
  // Mutation: count on the old `.panes/<pane>` record instead - nothing is reported, since none is written here.
  // Mutation: drop `panesAddress: await panesAddress()` from /healthz - nothing is counted.
});

test('dev-api reads /healthz from the adopted pod and each running pod of a person, a minute apart, into /system/calls', async() => {
  const asked = [];
  const client = (pod, answer) => ({
    call: async(route) => {
      asked.push(`${ pod } ${ route }`);
      if (answer instanceof Error) {
        throw answer;
      }

      return answer;
    },
  });
  const C = { userId: 'u-fakec', owner: 'fakec' };
  const D = { userId: 'u-faked', owner: 'faked' };
  const E = { userId: 'u-fakee', owner: 'fakee' };
  const own = {
    fakec: client('c', { loginSync: { pid: 9, version: 0, alive: true }, panesAddress: [{ pane: 'agent-1', workspace: 'fake-ws' }] }),
    faked: client('d', { loginSync: { pid: 9, version: 0, alive: true } }),
    fakee: client('e', new Error('agents-api is not answering')),
  };
  const run = async({ noAgentPod = false, running }) => {
    const borrowed = agentBorrowedFor();

    asked.length = 0;
    await new Function('noAgentPod', 'AGENT_NAMESPACE', 'agentsApiClient', 'people', 'personPodRunning', 'agentsApiOwn', 'personPodNamespace', 'agentBorrowed', // eslint-disable-line no-new-func
      `${ slice('agentPodNamespaceOf') }\n${ slice('agentBorrowedTick') }\nreturn agentBorrowedTick;`)(
      noAgentPod, 'dev-agents', client('adopted', { loginSync: { pid: 5, version: 0, alive: true } }), { people: async() => [ADOPTED, C, D, E] }, running,
      { of: (owner) => own[owner] }, personPodNamespace, borrowed,
    )();

    return { asked: [...asked], counts: borrowed.report(), where: borrowed.where() };
  };

  // C's pod running, D's stopped, E's unknown to this process: only the adopted pod and C's are asked.
  const once = await run({ running: new Map([['dev-u-u-fakec', { at: 0, running: true }], ['dev-u-u-faked', { at: 0, running: false }]]) });

  assert.deepEqual(once.asked, ['adopted /healthz', 'c /healthz']);
  assert.deepEqual(once.counts, {
    loginOldPlace: 0, credentialOldPlace: 0, oldSyncDaemon: 2, paneAddress: 1,
  });
  assert.deepEqual(once.where, { paneAddress: ['fake-ws'] });

  // No adopted pod in this install, and a pod that does not answer: the rest are still read.
  const none = await run({ noAgentPod: true, running: new Map([['dev-u-u-fakee', { at: 0, running: true }], ['dev-u-u-faked', { at: 0, running: true }]]) });

  assert.deepEqual(none.asked, ['d /healthz', 'e /healthz']);
  assert.equal(none.counts.oldSyncDaemon, 1);

  // Wired: the minute's loop, and the counts in /system/calls's `borrowed` with the workspaces beside it, documented.
  assert.match(server, /^import \{ agentBorrowedFor \} from '\.\/agent-borrowed\.mjs';$/m);
  assert.match(server, /^const agentBorrowed = agentBorrowedFor\(\);$/m);
  assert.match(server, /^ {2}setInterval\(\(\) => agentBorrowedTick\(\)\.catch\(\(\) => \{\}\), 60_000\);$/m);
  assert.match(server, /borrowed: \{ \.\.\.people\.report\(\), \.\.\.agentBorrowed\.report\(\) \}, borrowedWhere: agentBorrowed\.where\(\) \};/);
  const doc = server.slice(server.indexOf('`borrowed` (multi-user phase 2) counts'), server.indexOf('`borrowed` (multi-user phase 2) counts') + 1500);

  for (const kind of [...AGENT_BORROWED_KINDS, 'borrowedWhere.paneAddress']) {
    assert.ok(doc.includes(`\`${ kind }\``), `the /system/calls doc names ${ kind }`);
  }
  // Mutation: read every person's pod, running or not - D's stopped pod is asked.
  // Mutation: `await client.call('/healthz')` without the catch - E's refusal ends the tick before D is read.
});

/** The adopted pod as a directory: its seed (this rancher-credential.sh and the login sync beside it), kubectl, curl and the Secrets. */
function credentialPod(name, { secrets = {}, meAgent = null, cache = null } = {}) {
  const root = path.join(DIR, name);
  const at = {
    root, home: path.join(root, '.home'), seed: path.join(root, 'seed'), bin: path.join(root, 'bin'), state: path.join(root, 'state'),
  };

  for (const dir of [at.home, at.seed, at.bin, at.state]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.copyFileSync(path.join(EXT, 'seed', 'agent', 'rancher-credential.sh'), path.join(at.seed, 'rancher-credential.sh'));
  fs.copyFileSync(path.join(EXT, 'seed', 'claude-credentials.mjs'), path.join(at.seed, 'claude-credentials.mjs'));
  // `-n <namespace> get secret <name> -o jsonpath={.data.<key>}`, answered from the Secrets given.
  fs.writeFileSync(path.join(at.bin, 'kubectl'), [
    '#!/bin/sh',
    'echo "$2/$5" >> "$STUB_STATE/kubectl.log"',
    'key=${7#jsonpath=\\{.data.}; key=${key%\\}}',
    'f="$STUB_STATE/secrets/$2/$5/$key"',
    '[ -f "$f" ] && base64 < "$f" | tr -d "\\n"',
    'exit 0',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(at.bin, 'curl'), [
    '#!/bin/sh',
    'case "$*" in',
    '  */me/agent*) echo me-agent >> "$STUB_STATE/curl.log"; [ -f "$STUB_STATE/me-agent" ] || exit 22; cat "$STUB_STATE/me-agent" ;;',
    '  *) printf 200 ;;',
    'esac',
  ].join('\n'), { mode: 0o755 });
  for (const [place, data] of Object.entries(secrets)) {
    fs.mkdirSync(path.join(at.state, 'secrets', place), { recursive: true });
    for (const [key, value] of Object.entries(data)) {
      fs.writeFileSync(path.join(at.state, 'secrets', place, key), value);
    }
  }
  meAgent && fs.writeFileSync(path.join(at.state, 'me-agent'), JSON.stringify(meAgent));
  cache && fs.writeFileSync(path.join(root, '.agent-places'), JSON.stringify(cache));
  at.run = (forUser = '', env = {}) => {
    const r = spawnSync('/bin/sh', [path.join(at.seed, 'rancher-credential.sh'), at.home, ...(forUser ? [forUser] : [])], {
      encoding: 'utf8',
      env:      {
        PATH: `${ at.bin }:${ path.dirname(process.execPath) }:/usr/bin:/bin`, HOME: at.home, STUB_STATE: at.state, RANCHER_URL: 'https://rancher.test', CLAUDE_HARNESS_API: 'http://dev-api.test', ...env,
      },
    });

    return { status: r.status, said: r.stdout.trim() };
  };
  at.read = () => (fs.existsSync(path.join(at.state, 'kubectl.log')) ? [...new Set(fs.readFileSync(path.join(at.state, 'kubectl.log'), 'utf8').split('\n').filter(Boolean))] : []);
  at.asked = () => fs.existsSync(path.join(at.state, 'curl.log'));
  at.token = () => (fs.existsSync(path.join(at.home, '.rancher', 'env')) ? /RANCHER_TOKEN=(\S+)/.exec(fs.readFileSync(path.join(at.home, '.rancher', 'env'), 'utf8'))?.[1] : null);

  return at;
}

test('rancher-credential.sh reads the credential where GET /me/agent says, as before with no answer, and keeps its strict form', () => {
  const NEW = 'dev-u-u-fakea/agent-credential';
  const OLD = `${ AGENT_PLACES_OLD.credential.namespace }/${ AGENT_PLACES_OLD.credential.name }`;
  const places = (credential) => ({ credential, login: AGENT_PLACES_OLD.login });
  const fresh = (credential) => ({ at: new Date().toISOString(), pod: 'dev-agents/agent', places: places(credential) });
  const secrets = { [NEW]: { token: 'FAKE-new', user: 'u-fakea' }, [OLD]: { token: 'FAKE-old', user: 'u-fakea' } };
  let pod;

  // After Finish: the login sync's cache names the person's own namespace, and that is the one read.
  pod = credentialPod('after-finish', { secrets, cache: fresh({ namespace: 'dev-u-u-fakea', name: 'agent-credential' }) });
  assert.equal(pod.run().status, 0);
  assert.deepEqual(pod.read(), [NEW]);
  assert.equal(pod.token(), 'FAKE-new');
  assert.equal(pod.asked(), false, 'a cache under a minute old is not asked again');

  // Before it: the old place, named.
  pod = credentialPod('before-finish', { secrets, cache: fresh(AGENT_PLACES_OLD.credential) });
  pod.run();
  assert.deepEqual(pod.read(), [OLD]);

  // No cache: dev-api is asked, and its answer kept for the sync.
  pod = credentialPod('asked', { secrets, meAgent: { pod: 'dev-agents/agent', places: places({ namespace: 'dev-u-u-fakea', name: 'agent-credential' }) } });
  pod.run();
  assert.deepEqual(pod.read(), [NEW]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(pod.root, '.agent-places'), 'utf8')).places.credential.namespace, 'dev-u-u-fakea');

  // No answer ever: the pod's own namespace's, which is what it read before it asked.
  let own = 'dev-agents';

  try {
    own = fs.readFileSync('/var/run/secrets/kubernetes.io/serviceaccount/namespace', 'utf8').trim() || own;
  } catch {}
  pod = credentialPod('no-answer', { secrets });
  pod.run();
  assert.equal(pod.asked(), true);
  assert.deepEqual(pod.read(), [`${ own }/agent-credential`]);

  // A Secret named for it is still that Secret, in the pod's namespace, and nothing is asked.
  pod = credentialPod('named', { secrets, cache: fresh({ namespace: 'dev-u-u-fakea', name: 'agent-credential' }) });
  pod.run('', { AGENT_CREDENTIAL_SECRET: 'fake-named' });
  assert.deepEqual(pod.read(), [`${ own }/fake-named`]);

  // The strict form, at the new place: someone else's credential is 4, none there is 3, never the old place's instead.
  pod = credentialPod('strict', { secrets, cache: fresh({ namespace: 'dev-u-u-fakea', name: 'agent-credential' }) });
  assert.equal(pod.run('u-fakec').status, 4);
  assert.equal(pod.run('u-fakea').status, 0);
  pod = credentialPod('strict-none', { secrets: { [OLD]: secrets[OLD] }, cache: fresh({ namespace: 'dev-u-u-fakea', name: 'agent-credential' }) });
  assert.equal(pod.run('u-fakea').status, 3);
  assert.deepEqual(pod.read(), [NEW]);

  // Anything but two Kubernetes names from the helper (a seed from before it had `place`, say) leaves the default.
  pod = credentialPod('odd', { secrets });
  fs.writeFileSync(path.join(pod.seed, 'claude-credentials.mjs'), 'process.stdout.write(process.env.FAKE_PLACE + "\\n");\n');
  for (const odd of ['', 'fake-one', 'dev-u-u-fakea agent-credential extra', '[credentials] pulled the login', 'Dev-U agent-credential', 'dev-u-u-fakea ']) {
    fs.rmSync(path.join(pod.state, 'kubectl.log'), { force: true });
    pod.run('', { FAKE_PLACE: odd });
    assert.deepEqual(pod.read(), [`${ own }/agent-credential`], JSON.stringify(odd));
  }
  pod.run('', { FAKE_PLACE: 'dev-u-u-fakea agent-credential' });
  assert.ok(pod.read().includes(NEW), 'and two names are used');
  // Mutation: drop the `place credential` lookup - the first case reads the old place.
  // Mutation: drop the outer `*' '*` case - `fake-one` becomes both the namespace and the name.
});
