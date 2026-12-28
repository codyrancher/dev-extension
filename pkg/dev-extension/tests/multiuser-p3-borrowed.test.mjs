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

import { AGENT_PLACES_OLD, agentPlaces, agentPlacesAdopted } from '../dev-api/agent-places.mjs';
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

/** GET /me/agent's answer by server.mjs's personAgentAnswer, over a pod with none running. */
function meAgent() {
  const unused = () => {
    throw new Error('not reached without a Deployment');
  };

  return new Function('personHere', 'agentPlacesAdopted', 'AGENT_NAMESPACE', 'personPodNamespace', 'personPodLook', 'personPodObjects', 'personPodRoots', // eslint-disable-line no-new-func
    'personPodTreesFor', 'personPodRestart', 'personPodBusyOf', 'PERSON_POD_NAME', 'agentPlaces', 'agentGate', `${ slice('personAgentAnswer') }\nreturn personAgentAnswer;`)(
    async(req) => req.person, agentPlacesAdopted, 'dev-agents', personPodNamespace, async() => ({ deployment: null, state: { running: true } }), unused,
    { get: unused }, unused, unused, unused, 'agent', agentPlaces, { ask: async() => true, check: () => {} },
  );
}

test('R2: GET /me/agent always answers each person\'s own namespace, and R1\'s borrowed counters are gone', async() => {
  const answer = meAgent();

  assert.deepEqual((await answer({ person: ADOPTED })).places, {
    credential: { namespace: 'dev-u-u-fakea', name: 'agent-credential' },
    login:      { namespace: 'dev-u-u-fakea', name: 'claude-login' },
  }, 'R2: adopted person gets their own namespace, never old places');
  assert.deepEqual((await answer({ person: OTHER })).places, {
    credential: { namespace: 'dev-u-u-fakec', name: 'agent-credential' },
    login:      { namespace: 'dev-u-u-fakec', name: 'claude-login' },
  });

  // R1's borrowed module, tick, and /system/calls fields are removed in R2.
  assert.equal(fs.existsSync(path.join(EXT, 'dev-api', 'agent-borrowed.mjs')), false, 'agent-borrowed.mjs deleted');
  assert.doesNotMatch(server, /agent-borrowed|agentBorrowed|borrowedWhere|loginOldPlace|credentialOldPlace|oldSyncDaemon|paneAddress/);
  assert.doesNotMatch(server, /borrowedBrowserDirect|browserDirect/);
  assert.match(server, /borrowed: people\.report\(\) \};/, '/system/calls returns phase 2 borrowed shape cleanly (P4.11 R2 removed browserDirect)');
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
