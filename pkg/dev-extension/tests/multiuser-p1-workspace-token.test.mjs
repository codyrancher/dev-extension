// Multi-user P1.6a: no Rancher token at rest in a workspace's tree (spec S6), and the person's one token kept in their
// private namespace instead, given only to a command that carries its proof (phase1-plan-rev1.md, P1.6a).
//
// What is pinned here:
//   - whose namespace an owner name is (person-id.mjs), and the namespace, Role, binding and Secret dev-api writes
//     (dev-api/person-namespace.mjs): no project, a Role that lets external-services-api `get` that one Secret;
//   - external-services-api's `/credentials/rancher`, run whole over HTTP with real proofs (workspace-proof.mjs): it
//     refuses a request with no proof, with another workspace's session, and once the owner has changed, and reads no
//     Secret for any of them; with its session a workspace gets its owner's token and nobody else's;
//   - the Rancher helper's `rancher-exec` and `token`, run for real against a fake broker: they ask the command's
//     broker and nothing else, and hold nothing; with no broker they give nothing and say to use dev-shell;
//   - provisioning with `rancherHelper`: .env holds no token and sets none (the S6 check), .kube/config runs the
//     helper, a token asked of the helper is in no argv; the token scripts ask the helper; a setup step under the proof;
//   - token-revoke.mjs never deletes a person's kept token, and the page mints one per person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import {
  personIdOf, personIdNamespace, personIdValid, PERSON_ID_TOKEN_SECRET,
} from '../person-id.mjs';
import {
  personNamespaceObjects, personNamespaceEnsure, personNamespaceTokenRead, personNamespaceTokenWrite, PERSON_NAMESPACE_READER,
} from '../dev-api/person-namespace.mjs';
import {
  credentialService, CRED_RANCHER_PATH, CRED_REDEEM_PATH,
} from '../ext-api/credential-service.mjs';
import {
  proofMint, proofKeyParse, proofKeyMake, PROOF_HEADER, PROOF_KEY_MOUNT, PROOF_KEY_SECRET,
} from '../workspace-proof.mjs';
import { extApiObjects, EXT_API_GITHUB_PROOF } from '../ext-api-install.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import {
  environmentScript, rancherTokenScript, firstWorkingTokenScript, rancherKubeconfig, rootScript, nodeScript, RANCHER_HELPER_NAME, RANCHER_ENV_NOTE,
} from '../workspace-provision.mjs';
import {
  credentialScript, credentialHelperSource, credentialProofScript, CREDENTIAL_HELPER_NAME,
} from '../workspace-credential.mjs';
import { tokenRevokeFor } from '../dev-api/token-revoke.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The helper's file hands a command with a proof to the broker's python client: this checkout's, here.
const BROKER = path.join(here, '..', 'seed', 'dev-proof');
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** The S6 check on a tree's .env, as the spec writes it. */
const S6_ENV = /^(export )?(RANCHER_TOKEN|GH_TOKEN|GITHUB_TOKEN)=.+/m;

const ALICE = 'local---user-alice1';
const BOB = 'local---user-bob22';
const TOKENS = { [ALICE]: 'token-alice:aaaa1111', [BOB]: 'token-bob:bbbb2222' };
const EXT = { namespace: 'dev-system', name: 'external-services-api' };

function scratch(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mu-p16-${ name }-`));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** A child process, awaited without blocking this one, so the fake servers below can answer it. */
function run(cmd, args, { env = process.env, input = '' } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    // One that ends without reading it closes it first: what it did is what is checked.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function listen(handler) {
  const srv = http.createServer(handler);

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

// ── Whose namespace ─────────────────────────────────────────────────────────────────────────────

test('an owner name is a Rancher user: a local principal by its name, any other through the users\' principals', () => {
  assert.equal(personIdOf('local---user-x7k2p'), 'user-x7k2p');
  assert.equal(personIdOf('local---u-abcdefgh'), 'u-abcdefgh');
  assert.equal(personIdOf(''), '');
  assert.equal(personIdOf('github-user---4242'), '', 'not local, and no users to look in');
  const users = { items: [{ metadata: { name: 'u-zzzzz' }, principalIds: ['local://u-zzzzz'] }, { metadata: { name: 'u-ghabc' }, principalIds: ['github_user://4242', 'local://u-ghabc'] }] };

  // secret-stores.mjs's rule: `github_user://4242` is the owner name `github-user---4242`.
  assert.equal(personIdOf('github-user---4242', users), 'u-ghabc');
  assert.equal(personIdOf('github-user---9999', users), '');
  assert.equal(personIdOf('local---user-x7k2p', users), 'user-x7k2p', 'a local owner is never looked up');
  assert.equal(personIdNamespace('user-x7k2p'), 'dev-u-user-x7k2p');
  for (const bad of ['', 'User-X', '-x', 'x/../y', 'a'.repeat(58)]) {
    assert.equal(personIdValid(bad), false, bad);
    assert.equal(personIdNamespace(bad), '');
  }
});

/** The apiserver, as far as person-namespace.mjs uses it: objects by path, with what was asked. */
function fakeApiserver(seed = {}) {
  const objects = new Map(Object.entries(seed));
  const calls = [];
  let version = 1;
  const missing = () => Object.assign(new Error('404'), { status: 404 });

  async function k8s(at, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ at }`);
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw missing();
      }

      return structuredClone(objects.get(at));
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      const where = `${ at }/${ body.metadata.name }`;

      if (objects.has(where)) {
        throw Object.assign(new Error('409'), { status: 409 });
      }
      objects.set(where, { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } });

      return objects.get(where);
    }
    if (method === 'PUT') {
      objects.set(at, { ...JSON.parse(init.body), metadata: { ...JSON.parse(init.body).metadata, resourceVersion: String(version++) } });

      return objects.get(at);
    }
    if (method === 'DELETE') {
      objects.delete(at);

      return {};
    }
    throw new Error(`${ method } not faked`);
  }

  return { k8s, objects, calls };
}

test('a person\'s namespace: in no project, and a Role that lets external-services-api get the token and nothing else', () => {
  const objects = personNamespaceObjects({ userId: 'user-alice1', owner: ALICE, reader: EXT });

  assert.equal(objects.namespace.metadata.name, 'dev-u-user-alice1');
  assert.ok(!JSON.stringify(objects.namespace).includes('field.cattle.io/projectId'), 'in no project');
  assert.deepEqual(objects.namespace.metadata.labels, { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': 'user-alice1', 'dev.rancher.io/owner': ALICE });
  // Phase 2 adds the store and the record to what it may get, each by name (multiuser-p2-person-record.test.mjs).
  assert.deepEqual(objects.role.rules, [{
    apiGroups: [''], resourceNames: [PERSON_ID_TOKEN_SECRET, 'secrets'], resources: ['secrets'], verbs: ['get'],
  }, {
    apiGroups: [''], resourceNames: ['person'], resources: ['configmaps'], verbs: ['get'],
  }], 'get, by name, and nothing else: no list, no watch');
  assert.equal(objects.role.metadata.namespace, 'dev-u-user-alice1');
  assert.deepEqual(objects.roleBinding.roleRef, { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: PERSON_NAMESPACE_READER });
  assert.deepEqual(objects.roleBinding.subjects, [{ kind: 'ServiceAccount', name: 'external-services-api', namespace: 'dev-system' }]);
  assert.throws(() => personNamespaceObjects({ userId: 'Not An Id', reader: EXT }), /not a Rancher user id/);
});

test('the token kept: the namespace and its Role made once, the Secret written, read back, and rewritten only when it changes', async() => {
  const api = fakeApiserver();
  const write = (token, rancher = 'https://r.example') => personNamespaceTokenWrite({
    k8s: api.k8s, userId: 'user-alice1', owner: ALICE, token, rancher, reader: EXT, now: () => '2026-12-08T00:00:00.000Z',
  });

  assert.equal(await personNamespaceTokenRead({ k8s: api.k8s, userId: 'user-alice1' }), null);
  assert.deepEqual(await write(TOKENS[ALICE]), { namespace: 'dev-u-user-alice1', changed: true });
  assert.deepEqual(await personNamespaceTokenRead({ k8s: api.k8s, userId: 'user-alice1' }), { token: TOKENS[ALICE], rancher: 'https://r.example', at: '2026-12-08T00:00:00.000Z' });
  const secret = api.objects.get('/api/v1/namespaces/dev-u-user-alice1/secrets/workspace-token');

  assert.equal(secret.metadata.labels['dev.rancher.io/kind'], 'workspace-token');
  assert.equal(Buffer.from(secret.data.token, 'base64').toString(), TOKENS[ALICE]);

  api.calls.length = 0;
  assert.deepEqual(await write(TOKENS[ALICE]), { namespace: 'dev-u-user-alice1', changed: false });
  assert.ok(api.calls.every((c) => c.startsWith('GET ')), `the same token writes nothing: ${ api.calls }`);
  assert.deepEqual(await write('token-newer:cccc3333'), { namespace: 'dev-u-user-alice1', changed: true });
  assert.ok(api.calls.includes('PUT /api/v1/namespaces/dev-u-user-alice1/secrets/workspace-token'));
  await assert.rejects(write('not a token'), /not a Rancher token/);

  // A Role somebody widened is put back.
  const role = '/apis/rbac.authorization.k8s.io/v1/namespaces/dev-u-user-alice1/roles/workspace-token-reader';

  api.objects.get(role).rules[0].verbs = ['get', 'list'];
  assert.deepEqual((await personNamespaceEnsure({
    k8s: api.k8s, userId: 'user-alice1', owner: ALICE, reader: EXT,
  })).wrote, ['role']);
  assert.deepEqual(api.objects.get(role).rules[0].verbs, ['get']);
});

test('no token is kept in a namespace of that name that is in a project, or that is somebody else\'s', async() => {
  const inProject = fakeApiserver({ '/api/v1/namespaces/dev-u-user-alice1': { metadata: { name: 'dev-u-user-alice1', annotations: { 'field.cattle.io/projectId': 'c-x:p-y' }, labels: { 'dev.rancher.io/user': 'user-alice1' } } } });

  await assert.rejects(personNamespaceTokenWrite({
    k8s: inProject.k8s, userId: 'user-alice1', owner: ALICE, token: TOKENS[ALICE], reader: EXT,
  }), /is in a project/);
  const squatted = fakeApiserver({ '/api/v1/namespaces/dev-u-user-alice1': { metadata: { name: 'dev-u-user-alice1', labels: {} } } });

  await assert.rejects(personNamespaceTokenWrite({
    k8s: squatted.k8s, userId: 'user-alice1', owner: ALICE, token: TOKENS[ALICE], reader: EXT,
  }), /not marked as user-alice1's/);
  for (const api of [inProject, squatted]) {
    assert.ok(!api.calls.some((c) => c.includes('/secrets')), 'no Secret was touched');
  }
});

// ── external-services-api's route ───────────────────────────────────────────────────────────────

const account = (namespace, name = 'dev-workspace') => `system:serviceaccount:${ namespace }:${ name }`;
const REVIEWS = {
  'ws-alice': { authenticated: true, user: { username: account('dev-lte-alice') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-bob':   { authenticated: true, user: { username: account('dev-lte-bob') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-none':  { authenticated: true, user: { username: account('dev-lte-nobody') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-carol': { authenticated: true, user: { username: account('dev-lte-carol') }, audiences: [CALLER_AUTH_AUDIENCE] },
  dev:        { authenticated: true, user: { username: 'system:serviceaccount:dev-system:dev-api' }, audiences: [CALLER_AUTH_AUDIENCE] },
  agent:      { authenticated: true, user: { username: account('dev-agents', 'agent') }, audiences: [CALLER_AUTH_AUDIENCE] },
};
const OWNERS = {
  'lte-alice': ALICE, 'lte-bob': BOB, 'lte-nobody': '', 'lte-carol': 'local---user-carol',
};
const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });

async function rancherService() {
  const reads = [];
  let at = Date.now();
  const credentials = credentialService({
    installation: async(name) => (name in OWNERS ? { metadata: { name, labels: OWNERS[name] ? { 'dev.rancher.io/owner': OWNERS[name] } : {} }, spec: { namespace: `dev-${ name }` } } : null),
    token:        async() => '',
    viewer:       async() => '',
    rancherToken: async(owner) => {
      reads.push(owner);

      return TOKENS[owner] || '';
    },
    proofKeys: () => KEYS,
    crypto,
    now:       () => at,
  });
  const auth = callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha });
  const logs = [];
  const srv = await listen(extHttpHandler({
    service: { tokens: () => [], heard() {} }, jira: null, confluence: null, connections: null, credentials, auth, calls: callCounter(), asking: new AsyncLocalStorage(), openapi: EXT_OPENAPI, log: (line) => logs.push(line),
  }));
  const ask = (token, init = {}) => fetch(`${ srv.url }${ CRED_RANCHER_PATH }`, { ...init, headers: { authorization: `Bearer ${ token }`, ...(init.headers || {}) } });
  /** A session for `workspace`'s command, as its pod's broker gets one: a ticket from dev-api, redeemed by the pod's own account. */
  const session = async(workspace, account) => {
    const { ticket } = proofMint({
      crypto, keys: KEYS, workspace, person: OWNERS[workspace], origin: 'dev-shell', now: at,
    });
    const res = await fetch(`${ srv.url }${ CRED_REDEEM_PATH }`, { method: 'POST', body: ticket, headers: { authorization: `Bearer ${ account }` } });

    assert.equal(res.status, 200, `${ workspace } redeems its own ticket`);

    return (await res.text()).trim();
  };

  return {
    ...srv, ask, session, reads, credentials, logs, tick: (ms) => {
      at += ms;
    },
  };
}

test('the Rancher route refuses with no proof, with another workspace\'s session, and after an owner change, and reads no Secret', async() => {
  const at = await rancherService();

  try {
    const alice = await at.session('lte-alice', 'ws-alice');

    for (const token of ['ws-alice', 'ws-bob', 'ws-none', 'ws-carol']) {
      const answer = await at.ask(token);
      const text = await answer.text();

      assert.equal(answer.status, 403, token);
      assert.equal(JSON.parse(text).error, 'This command carries no proof; run it through dev-shell.');
      assert.ok(!Object.values(TOKENS).some((t) => text.includes(t)), 'no token in a refusal');
    }
    // Alice's session, sent from Bob's workspace: his account places the request, and the session is not for it.
    assert.equal((await at.ask('ws-bob', { headers: { [PROOF_HEADER]: alice } })).status, 403);
    // A session that is no session.
    assert.equal((await at.ask('ws-alice', { headers: { [PROOF_HEADER]: 'anything at all' } })).status, 403);
    assert.deepEqual(at.reads, [], 'no Secret is read for a request without a proof that holds');

    // The workspace handed to Bob: Alice's running command is refused once the owner is read again.
    assert.equal((await at.ask('ws-alice', { headers: { [PROOF_HEADER]: alice } })).status, 200);
    OWNERS['lte-alice'] = BOB;
    at.tick(6_000);
    try {
      assert.equal((await at.ask('ws-alice', { headers: { [PROOF_HEADER]: alice } })).status, 403, 'not Bob\'s token for Alice\'s command, nor Alice\'s');
    } finally {
      OWNERS['lte-alice'] = ALICE;
    }
    assert.deepEqual(at.reads, [ALICE], 'only the one that held');
    const report = at.credentials.report();

    assert.equal(report.answered.rancher, 1);
    assert.equal(report.proofs.noProof, 4);
    assert.ok(!JSON.stringify(report).includes('token-'), 'the report holds no token');
  } finally {
    await at.close();
  }
});

test('with its session, each workspace gets its owner\'s token, and nobody gets anybody else\'s', async() => {
  const at = await rancherService();

  try {
    const alice = await at.ask('ws-alice', { headers: { [PROOF_HEADER]: await at.session('lte-alice', 'ws-alice') } });

    assert.equal(alice.status, 200);
    assert.equal(await alice.text(), `${ TOKENS[ALICE] }\n`);
    assert.match(alice.headers.get('content-type'), /^text\/plain/);
    assert.equal(alice.headers.get('cache-control'), 'no-store');
    assert.equal(await (await at.ask('ws-bob', { headers: { [PROOF_HEADER]: await at.session('lte-bob', 'ws-bob') } })).text(), `${ TOKENS[BOB] }\n`, 'bob\'s workspace, bob\'s token');

    const nobody = await at.ask('ws-none', { headers: { [PROOF_HEADER]: await at.session('lte-nobody', 'ws-none') } });

    assert.equal(nobody.status, 404);
    assert.match((await nobody.json()).error, /has no owner recorded, so it is given nobody's Rancher token/);
    // A person with no token kept.
    const empty = await at.ask('ws-carol', { headers: { [PROOF_HEADER]: await at.session('lte-carol', 'ws-carol') } });

    assert.equal(empty.status, 404);
    assert.match((await empty.json()).error, /No Rancher token is kept for local---user-carol yet/);
    assert.deepEqual(at.reads, [ALICE, BOB, 'local---user-carol']);

    // Every other caller: dev-api's account is kept off the credential routes, the agent pod is not let in, and a
    // workspace's account is answered on GET only.
    assert.equal((await at.ask('dev')).status, 403);
    assert.equal((await at.ask('agent')).status, 403);
    assert.equal((await at.ask('forged')).status, 401);
    assert.equal((await at.ask('ws-alice', { method: 'POST', body: '' })).status, 403);
    assert.ok(!at.logs.some((line) => Object.values(TOKENS).some((t) => line.includes(t))), 'never logged');
  } finally {
    await at.close();
  }
});

test('the route is documented, and the shipped service checks the proof with its mounted key and reads the token by name', () => {
  assert.match(EXT_OPENAPI.paths[CRED_RANCHER_PATH].get.summary, /With none, 403/);
  assert.ok(EXT_OPENAPI.paths[CRED_REDEEM_PATH].post, 'the redeem route is documented');
  const server = read('ext-api/server.mjs');

  const reader = server.split('async function rancherTokenOf(owner) {')[1].split('\n}\n')[0];

  assert.match(reader, /k8s\(`\/api\/v1\/namespaces\/\$\{ namespace \}\/secrets\/\$\{ PERSON_ID_TOKEN_SECRET \}`\)/);
  assert.equal(reader.match(/k8s\(/g).length, 1, 'one Secret, by name: never a list');
  assert.match(server, /rancherToken: rancherTokenOf,/);
  assert.match(server, /proofKeys: +\(\) => extProofKeys,/);
  assert.match(server, /setInterval\(extProofKeysRead, 30_000\)/, 'the mounted key read again every 30 s');
  assert.doesNotMatch(read('ext-api/credential-service.mjs'), /credRancherProofPending/, 'the stand-in is gone');
  const generated = read('ext-api.generated.ts');

  for (const name of ['proofSessionCheck', 'proofRedeem', 'rancherTokenOf', 'personIdOf']) {
    assert.ok(generated.includes(name), `the bundle ships ${ name }`);
  }
  // external-services-api mounts the key read-only and optional, and nothing else of its own changes.
  const objects = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });
  const pod = objects.deployment.spec.template.spec;
  const mount = pod.containers[0].volumeMounts.find((m) => m.name === 'proof-key');
  const volume = pod.volumes.find((v) => v.name === 'proof-key');

  assert.deepEqual(mount, { name: 'proof-key', mountPath: PROOF_KEY_MOUNT, readOnly: true });
  assert.deepEqual(volume, { name: 'proof-key', secret: { secretName: PROOF_KEY_SECRET, optional: true, defaultMode: 0o400 } });
  assert.deepEqual(pod.containers[0].env.find((e) => e.name === 'DEV_CRED_GITHUB_PROOF'), { name: 'DEV_CRED_GITHUB_PROOF', value: EXT_API_GITHUB_PROOF });
});

// ── The helper ──────────────────────────────────────────────────────────────────────────────────

/** A projected ServiceAccount token whose claims name a workspace's account. */
function podToken(namespace) {
  const claims = Buffer.from(JSON.stringify({ 'kubernetes.io': { namespace, serviceaccount: { name: 'dev-workspace' } } })).toString('base64url');

  return `header.${ claims }.signature`;
}

/**
 * The Rancher helper laid out in a scratch tree, a fake broker on an abstract socket that answers it, and a fake
 * apiserver and service that must never be asked: the helper asks the broker and nothing else. The helper is run as
 * its file is (sh reads its second line), so a command with a proof is answered by the broker's python client.
 */
async function helperRig(t, { status = 200, answer = `${ TOKENS[ALICE] }\n` } = {}) {
  const dir = scratch(t, 'helper');
  const sa = path.join(dir, 'sa');
  const tree = path.join(dir, 'tree');
  const asked = [];
  const direct = [];

  fs.mkdirSync(sa);
  fs.mkdirSync(path.join(tree, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(sa, 'token'), podToken('dev-lte-alice'));
  const apiserver = await listen((req, res) => {
    direct.push(`apiserver ${ req.url }`);
    res.writeHead(500);
    res.end();
  });
  const service = await listen((req, res) => {
    direct.push(`service ${ req.url }`);
    res.writeHead(500);
    res.end();
  });
  const name = `mu-p16-test-${ process.pid }-${ crypto.randomBytes(4).toString('hex') }`;
  const broker = net.createServer((socket) => {
    const chunks = [];

    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => {
      asked.push(Buffer.concat(chunks).toString('utf8'));
      socket.end(`${ status }\n${ status === 200 ? answer : JSON.stringify({ error: 'refused for the test' }) }`);
    });
  });

  await new Promise((resolve) => broker.listen(`\0${ name }`, resolve));
  t.after(async() => {
    await apiserver.close();
    await service.close();
    await new Promise((resolve) => broker.close(resolve));
  });
  const helper = path.join(tree, 'bin', RANCHER_HELPER_NAME);

  fs.writeFileSync(helper, credentialHelperSource({
    service: service.url, apiserver: apiserver.url, sa, rancher: true, broker: BROKER,
  }), { mode: 0o755 });
  // A clean environment: whatever the test runs with (a RANCHER_TOKEN, a DEV_PROOF of its own) must not stand in.
  const env = (proof = `@${ name }`) => ({ PATH: process.env.PATH, ...(proof ? { DEV_PROOF: proof } : {}) });

  return {
    dir, tree, helper, asked, direct, env,
  };
}

test('the helper: rancher-exec and token give the token as kubectl and $(...) want it, asked of the broker, never kept', async(t) => {
  const rig = await helperRig(t);
  const token = await run(rig.helper, ['token'], { env: rig.env() });

  assert.equal(token.code, 0, token.stderr);
  assert.equal(token.stdout, `${ TOKENS[ALICE] }\n`);
  assert.deepEqual(rig.asked, ['rancher\n'], 'one request, on the broker\'s socket');
  const exec = await run(rig.helper, ['rancher-exec'], { env: rig.env() });

  assert.equal(exec.code, 0, exec.stderr);
  assert.deepEqual(JSON.parse(exec.stdout), { apiVersion: 'client.authentication.k8s.io/v1', kind: 'ExecCredential', status: { token: TOKENS[ALICE] } });
  assert.equal(rig.asked.length, 2, 'asked again: nothing is held between calls');
  assert.deepEqual(rig.direct, [], 'neither the apiserver nor the service was asked directly');
  // Nothing of it in the tree, nor anywhere this user could read it later.
  assert.equal(spawnSync('grep', ['-rlF', TOKENS[ALICE], rig.dir]).status, 1, 'no file holds it');
  assert.doesNotMatch(read('workspace-credential.mjs'), /\/dev\/shm|rancher-env/, 'no hold in memory files, no .env form');
});

test('with no broker, the Rancher helper gives nothing and says to use dev-shell; refused, it says why', async(t) => {
  const rig = await helperRig(t);

  for (const action of ['token', 'rancher-exec']) {
    const bare = await run(rig.helper, [action], { env: rig.env('') });

    assert.equal(bare.code, 1);
    assert.equal(bare.stdout, '');
    assert.equal(bare.stderr, 'rancher-credential-dev: this command carries no proof; run it through dev-shell.\n');
  }
  // node run on the file itself, with a proof, answers nothing: the file's second line is what hands it to the broker.
  const node = await run(process.execPath, [rig.helper, 'token'], { env: rig.env() });

  assert.deepEqual([node.code, node.stdout], [1, '']);
  assert.match(node.stderr, /answered by this file run as itself, not by node/);
  assert.deepEqual(rig.asked, [], 'and the broker was not asked');
  assert.deepEqual(rig.direct, [], 'the pod\'s account alone is never tried for Rancher');
  assert.equal((await run(rig.helper, ['rancher-env'], { env: rig.env() })).code, 2, 'rancher-env is gone');
  const gone = await run(rig.helper, ['token'], { env: rig.env('@mu-p16-nobody-listens') });

  assert.equal(gone.code, 1);
  assert.match(gone.stderr, /proof broker \(@mu-p16-nobody-listens\) did not answer/);
  assert.equal((await run(rig.helper, ['token'], { env: rig.env('/not/a/name') })).code, 1);

  const refused = await helperRig(t, { status: 403 });
  const said = await run(refused.helper, ['token'], { env: refused.env() });

  assert.equal(said.code, 1);
  assert.equal(said.stdout, '');
  assert.equal(said.stderr, 'rancher-credential-dev: external-services-api answered 403: refused for the test\n');
  const garbled = await helperRig(t, { answer: 'not-a-token\n' });
  const exec = await run(garbled.helper, ['rancher-exec'], { env: garbled.env() });

  assert.equal(exec.code, 1);
  assert.equal(exec.stdout, '');
  assert.match(exec.stderr, /not a Rancher token/);
});

// ── Provisioning ────────────────────────────────────────────────────────────────────────────────

const ENV_ARGS = {
  workspace: 'lte-alice', rancher: TOKENS[ALICE], github: '', login: 'alice', browser: '', browserCdp: 'http://cdp', githubCdp: 'http://gh-cdp', devApi: 'http://dev-api', helper: true,
};

/** The script run on a scratch tree as root would run it, with chown made a no-op so it runs as anybody. */
function provision(t, script, { bin = {} } = {}) {
  const ws = scratch(t, 'tree');

  for (const dir of ['bin', '.home/.config/gh', '.home/.local/bin', '.kube']) {
    fs.mkdirSync(path.join(ws, dir), { recursive: true });
  }
  for (const [name, text] of Object.entries(bin)) {
    fs.writeFileSync(path.join(ws, 'bin', name), text, { mode: 0o755 });
  }
  const out = execFileSync('bash', ['-c', `chown() { :; }\n${ rootScript(ws, script) }`], { encoding: 'utf8', env: { PATH: process.env.PATH } });

  return { ws, out };
}

test('with the Rancher helper, the environment holds no token: .env says where it is and .kube/config runs the helper (S6)', (t) => {
  const { ws, out } = provision(t, environmentScript({ ...ENV_ARGS, rancherHelper: true }));
  const env = fs.readFileSync(path.join(ws, '.env'), 'utf8');
  const kube = fs.readFileSync(path.join(ws, '.kube/config'), 'utf8');

  assert.match(out, /ENV-OK/);
  assert.doesNotMatch(env, S6_ENV, 'the S6 check finds nothing');
  assert.doesNotMatch(env, /rancher-credential-dev [a-z-]+ 2>|\$\(|eval/, 'nothing in .env runs anything: whatever it set would be in every process\'s environment');
  assert.doesNotMatch(kube, /token:/, 'no token in .kube/config');
  assert.equal(spawnSync('grep', ['-rlF', TOKENS[ALICE], ws]).status, 1, 'the token is in no file of the tree');
  assert.ok(env.split('\n').includes(RANCHER_ENV_NOTE), 'the note, written as it is');
  assert.equal(kube, rancherKubeconfig({ server: '/k8s/clusters/local', exec: `${ ws }/bin/${ RANCHER_HELPER_NAME }` }), 'no Rancher answered the test, so the server is the empty one');
  assert.match(kube, /apiVersion: client\.authentication\.k8s\.io\/v1\n\s+command: \S+\/bin\/rancher-credential-dev\n\s+args:\n\s+- rancher-exec\n\s+interactiveMode: Never/);
  assert.equal(fs.statSync(path.join(ws, '.kube/config')).mode & 0o777, 0o640);
  assert.equal(fs.statSync(path.join(ws, '.env')).mode & 0o777, 0o640);
  // Sourced as dev-shell sources it, it sets no RANCHER_TOKEN, so no process a command starts inherits one.
  assert.equal(execFileSync('bash', ['-c', `set -a; . ${ ws }/.env; set +a; printf '%s|%s' "\${RANCHER_TOKEN:+set}" "$HARNESS_PROJECT"`], { env: { PATH: process.env.PATH } }).toString(), '|lte-alice');

  // Given no token, the script asks the helper (under the setup's proof), so the token is in no exec's argv.
  const script = environmentScript({ ...ENV_ARGS, rancher: '', rancherHelper: true });

  assert.ok(!script.includes(TOKENS[ALICE]));
  assert.match(script, /^T=\$\(\$WS\/bin\/rancher-credential-dev token 2>\/dev\/null\)$/m);
  assert.match(script, /printf 'Authorization: Bearer %s\\n' "\$T" \| curl -sk --max-time 10 -H @-/, 'the token goes to curl on its stdin');
  const asked = provision(t, script, { bin: { [RANCHER_HELPER_NAME]: `#!/bin/sh\n[ "$1" = token ] && echo '${ TOKENS[ALICE] }'\n` } });

  assert.match(asked.out, /ENV-OK/);
  assert.equal(spawnSync('grep', ['-rlF', TOKENS[ALICE], asked.ws, '--exclude-dir=bin']).status, 1, 'what the helper gave is written nowhere');

  // Without it, the Rancher half is as it was.
  const before = provision(t, environmentScript(ENV_ARGS));

  assert.match(fs.readFileSync(path.join(before.ws, '.env'), 'utf8'), new RegExp(`^RANCHER_TOKEN=${ TOKENS[ALICE] }$`, 'm'));
  assert.match(fs.readFileSync(path.join(before.ws, '.kube/config'), 'utf8'), new RegExp(`token: ${ TOKENS[ALICE] }`));
});

test('no line of the .env the script writes matches the S6 check, whatever the token and helper modes', () => {
  for (const helper of [true, false]) {
    for (const rancher of ['', TOKENS[ALICE]]) {
      const script = environmentScript({
        ...ENV_ARGS, helper, rancher, github: 'ghp_x', rancherHelper: true,
      });
      const lines = script.slice(script.indexOf('cat > $WS/.env <<EOF'), script.indexOf('\nEOF\n', script.indexOf('cat > $WS/.env'))).split('\n');

      assert.ok(!lines.some((line) => S6_ENV.test(line) && !/=\$GH_KEEP$|=ghp_x$/.test(line)), `${ helper } ${ rancher }: ${ lines.filter((l) => S6_ENV.test(l)).length } lines`);
      assert.ok(!lines.some((line) => /^RANCHER_TOKEN=/.test(line)));
      assert.ok(!lines.some((line) => /\$\(|`/.test(line)), 'the heredoc runs nothing');
    }
  }
});

test('the helper laid out: in every tree for Rancher, and for GitHub only where asked; a program node accepts', async(t) => {
  const service = 'http://external-services-api.dev-system.svc:8080';
  const alone = scratch(t, 'rancher-only');

  fs.mkdirSync(path.join(alone, '.home'), { recursive: true });
  const only = await run('bash', ['-c', nodeScript(alone, credentialScript({ service, github: false }))], { env: { PATH: process.env.PATH } });

  assert.match(only.stdout, /CREDENTIAL-OK/, only.stderr);
  assert.ok(fs.existsSync(path.join(alone, 'bin', RANCHER_HELPER_NAME)));
  assert.ok(!fs.existsSync(path.join(alone, 'bin', CREDENTIAL_HELPER_NAME)), 'GitHub\'s helper is not laid out: that tree still gets its token the old way');
  assert.ok(!fs.existsSync(path.join(alone, 'bin', 'gh')));
  assert.ok(!fs.existsSync(path.join(alone, '.home', '.gitconfig')), 'git is left as it was');
  assert.equal(fs.readFileSync(path.join(alone, 'bin', RANCHER_HELPER_NAME), 'utf8'), `${ credentialHelperSource({ service, rancher: true }) }\n`);
  assert.equal(fs.statSync(path.join(alone, 'bin', RANCHER_HELPER_NAME)).mode & 0o777, 0o755);
  assert.equal((await run(process.execPath, ['--check', path.join(alone, 'bin', RANCHER_HELPER_NAME)])).code, 0);

  const both = scratch(t, 'both');

  fs.mkdirSync(path.join(both, '.home'), { recursive: true });
  const all = await run('bash', ['-c', nodeScript(both, credentialScript({ service }))], { env: { PATH: process.env.PATH } });

  assert.match(all.stdout, /CREDENTIAL-OK/, all.stderr);
  for (const file of [RANCHER_HELPER_NAME, CREDENTIAL_HELPER_NAME, 'gh']) {
    assert.ok(fs.existsSync(path.join(both, 'bin', file)), file);
  }
  // The Rancher helper's header says what it is, and its call names the kind; the GitHub one's is as before.
  assert.match(credentialHelperSource({ service, rancher: true }), /^\/\/ rancher-credential-dev: the Rancher token of this workspace's person/m);
  assert.match(credentialHelperSource({ service, rancher: true }), /\("http:\/\/external-services-api\.dev-system\.svc:8080", "", "\/var\/run\/secrets\/kubernetes\.io\/serviceaccount", "rancher"\)\n/);
  assert.match(credentialHelperSource({ service }), /^\/\/ git-credential-dev: this workspace's GitHub credentials/m);
  assert.match(credentialHelperSource({ service }), /\("http:\/\/external-services-api\.dev-system\.svc:8080", "", "\/var\/run\/secrets\/kubernetes\.io\/serviceaccount"\)\n/, 'git\'s helper is called with three arguments, as before');
});

test('the token scripts ask the helper when the tree holds none, and the tree\'s own still comes first', async(t) => {
  const rancher = await listen((req, res) => {
    const ok = req.url === '/v3/users?me=true' && [`Bearer ${ TOKENS[ALICE] }`, `Bearer ${ TOKENS[BOB] }`].includes(req.headers.authorization);

    res.writeHead(ok ? 200 : 401);
    res.end();
  });

  t.after(() => rancher.close());
  const ws = scratch(t, 'ask');

  fs.mkdirSync(path.join(ws, 'bin'));
  fs.writeFileSync(path.join(ws, 'bin', RANCHER_HELPER_NAME), `#!/bin/sh\n[ "$1" = token ] && echo '${ TOKENS[ALICE] }'\n`, { mode: 0o755 });
  const env = { PATH: process.env.PATH, API: rancher.url };
  const own = (script) => run('bash', ['-c', rootScript(ws, script)], { env });

  fs.writeFileSync(path.join(ws, '.env'), `RANCHER_URL=${ rancher.url }\n${ RANCHER_ENV_NOTE }\n`);
  assert.equal((await own(rancherTokenScript('', { helper: true }))).stdout, `${ TOKENS[ALICE] }\n`, 'the helper\'s');
  assert.equal((await own(rancherTokenScript(''))).stdout, '', 'without `helper`, as before: nothing in .env');
  fs.writeFileSync(path.join(ws, '.env'), `RANCHER_URL=${ rancher.url }\nRANCHER_TOKEN=${ TOKENS[BOB] }\n`);
  assert.equal((await own(rancherTokenScript('', { helper: true }))).stdout, `${ TOKENS[BOB] }\n`, 'a tree\'s own token first');

  assert.equal((await own(firstWorkingTokenScript([], [rancher.url], { helper: true }))).stdout, `${ TOKENS[ALICE] } ${ rancher.url }\n`, 'none handed in: the helper\'s alone');
  assert.equal((await own(firstWorkingTokenScript(['token-dead:0000'], [rancher.url], { helper: true }))).stdout, `${ TOKENS[ALICE] } ${ rancher.url }\n`);
  assert.equal((await own(firstWorkingTokenScript(['token-dead:0000'], [rancher.url]))).stdout, '', 'without `helper`, only the tokens handed in');
  assert.equal(firstWorkingTokenScript(['token-a:abc'], ['https://r.example']), firstWorkingTokenScript(['token-a:abc'], ['https://r.example'], {}), 'the default is the old script');
  // In helper mode the helper's token goes to curl on stdin, never in its arguments.
  assert.doesNotMatch(firstWorkingTokenScript([], ['https://r.example'], { helper: true }), /-H "Authorization: Bearer \$T"/);
});

test('a setup step under the proof: the script starts again under the broker with the ticket, once, and runs as it is without one', async(t) => {
  const ws = scratch(t, 'setup-proof');
  const stub = path.join(ws, 'dev-proof');
  const ticket = 't1.dGVzdC10aWNrZXQ.bm90LXNpZ25lZA';

  // The broker's stand-in: says whether it was handed the ticket, and runs the command with a socket name and no ticket.
  fs.writeFileSync(stub, `#!/bin/sh\n[ "$DEV_TICKET" = '${ ticket }' ] && echo broker-had-ticket\nshift; shift\nunset DEV_TICKET\nDEV_PROOF=@stub exec "$@"\n`, { mode: 0o755 });
  const script = credentialProofScript('echo "proof=${DEV_PROOF:-none} ticket=${DEV_TICKET:-none} tried=${DEV_PROOF_TRIED:-none}"; echo STEP-OK', ticket).replaceAll('/seed/dev-proof', stub);
  const file = path.join(ws, 'step.sh');

  fs.writeFileSync(file, script);
  const ran = await run('/bin/bash', [file], { env: { PATH: process.env.PATH } });

  assert.equal(ran.stdout, 'broker-had-ticket\nproof=@stub ticket=none tried=none\nSTEP-OK\n', ran.stderr);
  // A broker that does not take it runs the file again without a proof: it is not started a second time.
  fs.writeFileSync(stub, '#!/bin/sh\nshift; shift\nunset DEV_TICKET\nexec "$@"\n', { mode: 0o755 });
  assert.equal((await run('/bin/bash', [file], { env: { PATH: process.env.PATH } })).stdout, 'proof=none ticket=none tried=none\nSTEP-OK\n');
  // No broker in the pod, or no ticket of a ticket's shape: the script as it is.
  assert.match(credentialProofScript('echo x', ticket), /\[ -x \/seed\/dev-proof \] && command -v python3/);
  for (const bad of ['', 'nope', `${ ticket }; rm -rf /`, 's1.dGVzdA.c2ln']) {
    assert.equal(credentialProofScript('echo x', bad), 'echo x', bad.slice(0, 8));
  }
});

// ── What is never deleted, and what the page mints ──────────────────────────────────────────────

test('a person\'s kept token is never deleted with a workspace, and Rancher is not even asked; a tree\'s old token still is', async() => {
  const asked = [];
  const fetch = async(url, init) => {
    asked.push(`${ init.method } ${ url }`);

    return init.method === 'GET' ? Response.json({ description: 'dev workspace lte-alice' }) : new Response('{}', { status: 200 });
  };
  const revoker = tokenRevokeFor({
    held: () => [], holders: () => [], gone: () => false, fetch, kept: (token) => token === TOKENS[ALICE],
  });

  assert.deepEqual(await revoker.revoke('lte-alice', [{ token: TOKENS[ALICE], rancher: 'https://r.example' }]), [{ token: 'token-alice', result: 'kept', why: 'it is its person\'s workspace token, kept for all their workspaces' }]);
  assert.deepEqual(asked, []);
  assert.deepEqual(await revoker.revoke('lte-alice', [{ token: 'token-old:9999', rancher: 'https://r.example' }]), [{ token: 'token-old', result: 'deleted' }]);
  assert.deepEqual(asked, ['GET https://r.example/v3/tokens/token-old', 'DELETE https://r.example/v3/tokens/token-old']);

  // Not knowing is keeping.
  const unsure = tokenRevokeFor({
    held: () => [], holders: () => [], gone: () => false, fetch, kept: () => Promise.reject(new Error('the Secret could not be read')),
  });

  assert.equal((await unsure.revoke('lte-alice', [{ token: 'token-old2:9999', rancher: 'https://r.example' }]))[0].result, 'kept');
  // And the description alone keeps it.
  const described = tokenRevokeFor({
    held: () => [], holders: () => [], gone: () => false, fetch: async(url, init) => (init.method === 'GET' ? Response.json({ description: `dev workspaces ${ ALICE }` }) : assert.fail('no delete')),
  });

  assert.equal((await described.revoke('lte-alice', [{ token: 'token-person:7777', rancher: 'https://r.example' }]))[0].result, 'kept');
});

test('the page mints one token per person, named for them when dev-api says whose the workspace is', () => {
  const service = read('workspace-service.ts');

  assert.match(service, /description: owner \? `dev workspaces \$\{ owner \}` : `dev workspace \$\{ name \}`, ttl: 0/);
  assert.match(service, /const owner = typeof claim\?\.owner === 'string' && \/\^\[a-z0-9\]\[a-z0-9\.-\]\{0,250\}\$\/\.test\(claim\.owner\) \? claim\.owner : '';/);
});
