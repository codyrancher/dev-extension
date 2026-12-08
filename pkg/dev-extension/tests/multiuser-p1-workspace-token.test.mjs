// Multi-user P1.6: no Rancher token at rest in a workspace's tree (spec S6), and the person's one token kept in their
// private namespace instead (phase1-plan.md, P1.6).
//
// What is pinned here:
//   - whose namespace an owner name is (person-id.mjs), and the namespace, Role, binding and Secret dev-api writes
//     (dev-api/person-namespace.mjs): no project, a Role that lets external-services-api `get` that one Secret;
//   - external-services-api's `/credentials/rancher`, run whole over HTTP: until the proof a command must carry is
//     designed it refuses every request and reads no Secret; with a stand-in proof, a workspace's account gets its
//     owner's token and nobody else's, and every other caller nothing;
//   - the helper's `rancher-env` and `rancher-exec`, run for real against a fake apiserver and service: what they
//     print, the ten-minute hold in a memory directory and never in the tree, and one ask for .env's sake;
//   - provisioning with `rancherHelper`: the .env and .kube/config written hold no token (the S6 check) and still give
//     a command RANCHER_TOKEN; the token scripts ask the helper; the helper laid out with and without GitHub's half;
//   - token-revoke.mjs never deletes a person's kept token, and the page mints one per person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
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
  credentialService, credRancherProofPending, CRED_RANCHER_PATH,
} from '../ext-api/credential-service.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import {
  environmentScript, rancherTokenScript, firstWorkingTokenScript, rancherEnvLine, rancherKubeconfig, rootScript, nodeScript, RANCHER_HELPER_NAME,
} from '../workspace-provision.mjs';
import { credentialScript, credentialHelperSource, CREDENTIAL_HELPER_NAME } from '../workspace-credential.mjs';
import { tokenRevokeFor } from '../dev-api/token-revoke.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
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
  assert.deepEqual(objects.role.rules, [{
    apiGroups: [''], resourceNames: [PERSON_ID_TOKEN_SECRET], resources: ['secrets'], verbs: ['get'],
  }], 'get, by name, one Secret: no list, no watch, no other kind');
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

async function rancherService(proof) {
  const reads = [];
  const proofs = [];
  const credentials = credentialService({
    installation: async(name) => (name in OWNERS ? { metadata: { name, labels: OWNERS[name] ? { 'dev.rancher.io/owner': OWNERS[name] } : {} }, spec: { namespace: `dev-${ name }` } } : null),
    token:        async() => '',
    viewer:       async() => '',
    rancherToken: async(owner) => {
      reads.push(owner);

      return TOKENS[owner] || '';
    },
    ...(proof ? {
      proof: async(asked) => {
        proofs.push(asked);

        return proof(asked);
      },
    } : {}),
  });
  const auth = callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha });
  const logs = [];
  const at = await listen(extHttpHandler({
    service: { tokens: () => [], heard() {} }, jira: null, confluence: null, connections: null, credentials, auth, calls: callCounter(), asking: new AsyncLocalStorage(), openapi: EXT_OPENAPI, log: (line) => logs.push(line),
  }));
  const ask = (token, init = {}) => fetch(`${ at.url }${ CRED_RANCHER_PATH }`, { ...init, headers: { authorization: `Bearer ${ token }`, ...(init.headers || {}) } });

  return {
    ...at, ask, reads, proofs, credentials, logs,
  };
}

test('until the proof exists, every request for a Rancher token is refused, and no Secret is read', async() => {
  const at = await rancherService();

  try {
    for (const token of ['ws-alice', 'ws-bob', 'ws-none', 'ws-carol']) {
      const answer = await at.ask(token, { headers: { 'x-dev-proof': 'anything at all' } });
      const text = await answer.text();

      assert.equal(answer.status, 403, token);
      assert.match(JSON.parse(text).error, /proves its person started it, and that proof does not exist yet/);
      assert.ok(!Object.values(TOKENS).some((t) => text.includes(t)), 'no token in a refusal');
    }
    assert.deepEqual(at.reads, [], 'the Secret is not read for a request without a proof');
    const report = at.credentials.report();

    assert.equal(report.answered.rancher, 0);
    assert.equal(report.refused, 4);
    assert.ok(!JSON.stringify(report).includes('token-'), 'the report holds no token');
  } finally {
    await at.close();
  }
  // The stub is the service's default, and the shipped service passes no other: nothing can be given on the account alone.
  assert.throws(() => credRancherProofPending(), (e) => e.status === 403);
  const credentialsCall = read('ext-api/server.mjs').split('const credentials = credentialService({')[1].split('});')[0];

  assert.doesNotMatch(credentialsCall, /proof/, 'external-services-api passes no proof check of its own yet');
  assert.match(read('ext-api/credential-service.mjs'), /rancherToken = async\(\) => '', proof = credRancherProofPending,/);
});

test('with a proof (a stand-in for the design to come): each workspace gets its owner\'s token, and nobody gets anybody else\'s', async() => {
  const at = await rancherService(async({ workspace }) => {
    if (workspace === 'lte-carol') {
      throw Object.assign(new Error('that command proved nothing'), { status: 403 });
    }
  });

  try {
    const alice = await at.ask('ws-alice', { headers: { 'x-dev-proof': 'p-1' } });

    assert.equal(alice.status, 200);
    assert.equal(await alice.text(), `${ TOKENS[ALICE] }\n`);
    assert.match(alice.headers.get('content-type'), /^text\/plain/);
    assert.equal(alice.headers.get('cache-control'), 'no-store');
    assert.equal(await (await at.ask('ws-bob')).text(), `${ TOKENS[BOB] }\n`, 'bob\'s workspace, bob\'s token');
    // The proof is asked with the workspace, its owner and the request's headers, before any Secret is read.
    assert.deepEqual(at.proofs[0], { workspace: 'lte-alice', owner: ALICE, headers: at.proofs[0].headers });
    assert.equal(at.proofs[0].headers['x-dev-proof'], 'p-1');

    const nobody = await at.ask('ws-none');

    assert.equal(nobody.status, 404);
    assert.match((await nobody.json()).error, /has no owner recorded, so it is given nobody's Rancher token/);
    assert.equal((await at.ask('ws-carol')).status, 403, 'a proof that fails');
    assert.deepEqual(at.reads, [ALICE, BOB], 'only the owners whose workspaces proved themselves were read');

    // A person with no token kept.
    const none = await rancherService(async() => {});

    try {
      OWNERS['lte-carol'] = 'local---user-carol';
      const empty = await none.ask('ws-carol');

      assert.equal(empty.status, 404);
      assert.match((await empty.json()).error, /No Rancher token is kept for local---user-carol yet/);
    } finally {
      await none.close();
    }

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

test('the route is documented, and the shipped service reads the token by name from the owner\'s namespace', () => {
  assert.match(EXT_OPENAPI.paths[CRED_RANCHER_PATH].get.summary, /Until the proof is designed every request is refused with 403/);
  const server = read('ext-api/server.mjs');

  const reader = server.split('async function rancherTokenOf(owner) {')[1].split('\n}\n')[0];

  assert.match(reader, /k8s\(`\/api\/v1\/namespaces\/\$\{ namespace \}\/secrets\/\$\{ PERSON_ID_TOKEN_SECRET \}`\)/);
  assert.equal(reader.match(/k8s\(/g).length, 1, 'one Secret, by name: never a list');
  assert.match(server, /rancherToken: rancherTokenOf,/);
  const generated = read('ext-api.generated.ts');

  for (const name of ['credRancherProofPending', 'rancherTokenOf', 'personIdOf']) {
    assert.ok(generated.includes(name), `the bundle ships ${ name }`);
  }
});

// ── The helper ──────────────────────────────────────────────────────────────────────────────────

/** A projected ServiceAccount token whose claims name a workspace's account. */
function podToken(namespace) {
  const claims = Buffer.from(JSON.stringify({ 'kubernetes.io': { namespace, serviceaccount: { name: 'dev-workspace' } } })).toString('base64url');

  return `header.${ claims }.signature`;
}

async function helperRig(t, { status = 200, answer = `${ TOKENS[ALICE] }\n` } = {}) {
  const dir = scratch(t, 'helper');
  const sa = path.join(dir, 'sa');
  const shm = path.join(dir, 'shm');
  const tree = path.join(dir, 'tree');
  const asked = [];

  fs.mkdirSync(sa);
  fs.mkdirSync(shm, { mode: 0o700 });
  fs.mkdirSync(path.join(tree, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(sa, 'token'), podToken('dev-lte-alice'));
  const apiserver = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: { token: 'minted-audience-token' } }));
    });
  });
  const service = await listen((req, res) => {
    asked.push(`${ req.method } ${ req.url } ${ req.headers.authorization }`);
    res.writeHead(status, { 'content-type': 'text/plain', 'x-external-services-api': '6' });
    res.end(status === 200 ? answer : JSON.stringify({ error: 'refused for the test' }));
  });

  t.after(async() => {
    await apiserver.close();
    await service.close();
  });
  const helper = path.join(tree, 'bin', RANCHER_HELPER_NAME);

  fs.writeFileSync(helper, credentialHelperSource({
    service: service.url, apiserver: apiserver.url, sa, shm, rancher: true,
  }), { mode: 0o755 });

  return {
    dir, shm, tree, helper, asked, cache: path.join(shm, `.rancher-credential-${ process.getuid() }`),
  };
}

test('the helper: rancher-env and rancher-exec print the token as .env and kubectl want it, held ten minutes in memory, never in the tree', async(t) => {
  const rig = await helperRig(t);
  const env = await run(process.execPath, [rig.helper, 'rancher-env']);

  assert.equal(env.code, 0, env.stderr);
  assert.equal(env.stdout, `export RANCHER_TOKEN=${ TOKENS[ALICE] }\n`);
  assert.deepEqual(rig.asked, ['GET /credentials/rancher Bearer minted-audience-token'], 'asked with the token minted for the service, not the pod\'s own');
  const held = fs.lstatSync(rig.cache);

  assert.equal(held.mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(rig.cache, 'utf8'), TOKENS[ALICE]);

  const exec = await run(process.execPath, [rig.helper, 'rancher-exec']);
  const credential = JSON.parse(exec.stdout);

  assert.equal(exec.code, 0, exec.stderr);
  assert.equal(rig.asked.length, 1, 'answered from what is held');
  assert.deepEqual({ ...credential, status: { ...credential.status, expirationTimestamp: 'x' } }, {
    apiVersion: 'client.authentication.k8s.io/v1', kind: 'ExecCredential', status: { token: TOKENS[ALICE], expirationTimestamp: 'x' },
  });
  const expires = Date.parse(credential.status.expirationTimestamp) - held.mtimeMs;

  assert.ok(Math.abs(expires - 600_000) < 2_000, 'kubectl asks again when the hold ends');
  // Nothing of it in the tree.
  assert.equal(spawnSync('grep', ['-rlF', TOKENS[ALICE], rig.tree]).status, 1, 'no file in the tree holds it');
});

test('the helper asks again once the hold is old, or is not this user\'s alone, and never takes a link', async(t) => {
  const rig = await helperRig(t);

  fs.writeFileSync(rig.cache, 'token-stale:ffff', { mode: 0o600 });
  const old = (Date.now() - 11 * 60_000) / 1000;

  fs.utimesSync(rig.cache, old, old);
  assert.equal((await run(process.execPath, [rig.helper, 'rancher-env'])).stdout, `export RANCHER_TOKEN=${ TOKENS[ALICE] }\n`);
  assert.equal(rig.asked.length, 1, 'an old hold is asked again');

  fs.chmodSync(rig.cache, 0o644);
  fs.writeFileSync(rig.cache, 'token-planted:eeee');
  assert.equal((await run(process.execPath, [rig.helper, 'rancher-env'])).stdout, `export RANCHER_TOKEN=${ TOKENS[ALICE] }\n`);
  assert.equal(rig.asked.length, 2, 'a hold others could read or write is not believed');

  fs.rmSync(rig.cache);
  fs.writeFileSync(path.join(rig.dir, 'elsewhere'), 'token-linked:dddd', { mode: 0o600 });
  fs.symlinkSync(path.join(rig.dir, 'elsewhere'), rig.cache);
  assert.equal((await run(process.execPath, [rig.helper, 'rancher-exec'])).code, 0);
  assert.equal(rig.asked.length, 3, 'a link is not a hold');
});

test('refused, the helper prints nothing and says why; for .env it asks once, so a command is not held up', async(t) => {
  const rig = await helperRig(t, { status: 403 });
  const started = Date.now();
  const env = await run(process.execPath, [rig.helper, 'rancher-env']);

  assert.equal(env.code, 1);
  assert.equal(env.stdout, '');
  assert.equal(env.stderr, 'rancher-credential-dev: external-services-api answered 403: refused for the test\n');
  assert.ok(Date.now() - started < 3_000);
  assert.ok(!fs.existsSync(rig.cache), 'nothing held');

  const garbled = await helperRig(t, { answer: 'not-a-token\n' });
  const exec = await run(process.execPath, [garbled.helper, 'rancher-exec']);

  assert.equal(exec.code, 1);
  assert.equal(exec.stdout, '');
  assert.match(exec.stderr, /not a Rancher token/);
});

// ── Provisioning ────────────────────────────────────────────────────────────────────────────────

const ENV_ARGS = {
  workspace: 'lte-alice', rancher: TOKENS[ALICE], github: '', login: 'alice', browser: '', browserCdp: 'http://cdp', githubCdp: 'http://gh-cdp', devApi: 'http://dev-api', helper: true,
};

/** The script run on a scratch tree as root would run it, with chown made a no-op so it runs as anybody. */
function provision(t, script) {
  const ws = scratch(t, 'tree');

  for (const dir of ['bin', '.home/.config/gh', '.home/.local/bin', '.kube']) {
    fs.mkdirSync(path.join(ws, dir), { recursive: true });
  }
  const out = execFileSync('bash', ['-c', `chown() { :; }\n${ rootScript(ws, script) }`], { encoding: 'utf8', env: { PATH: process.env.PATH } });

  return { ws, out };
}

test('with the Rancher helper, the environment holds no token: .env evaluates the helper and .kube/config runs it (S6)', (t) => {
  const { ws, out } = provision(t, environmentScript({ ...ENV_ARGS, rancherHelper: true }));
  const env = fs.readFileSync(path.join(ws, '.env'), 'utf8');
  const kube = fs.readFileSync(path.join(ws, '.kube/config'), 'utf8');

  assert.match(out, /ENV-OK/);
  assert.doesNotMatch(env, S6_ENV, 'the S6 check finds nothing');
  assert.doesNotMatch(kube, /token:/, 'no token in .kube/config');
  assert.equal(spawnSync('grep', ['-rlF', TOKENS[ALICE], ws]).status, 1, 'the token is in no file of the tree');
  assert.ok(env.includes(rancherEnvLine(ws)), 'the helper\'s call, written as it is');
  assert.equal(kube, rancherKubeconfig({ server: '/k8s/clusters/local', exec: `${ ws }/bin/${ RANCHER_HELPER_NAME }` }), 'no Rancher answered the test, so the server is the empty one');
  assert.match(kube, /apiVersion: client\.authentication\.k8s\.io\/v1\n\s+command: \S+\/bin\/rancher-credential-dev\n\s+args:\n\s+- rancher-exec\n\s+interactiveMode: Never/);
  assert.equal(fs.statSync(path.join(ws, '.kube/config')).mode & 0o777, 0o600);

  // A command still sees RANCHER_TOKEN: dev-shell sources .env with `set -a`, and the helper answers.
  fs.writeFileSync(path.join(ws, 'bin', RANCHER_HELPER_NAME), `#!/bin/sh\n[ "$1" = rancher-env ] && echo 'export RANCHER_TOKEN=${ TOKENS[ALICE] }'\n`, { mode: 0o755 });
  // A clean environment: whatever RANCHER_TOKEN the test itself runs with must not stand in for the helper's.
  const clean = { env: { PATH: process.env.PATH } };

  assert.equal(execFileSync('bash', ['-c', `set -a; . ${ ws }/.env; set +a; printf %s "$RANCHER_TOKEN"`], clean).toString(), TOKENS[ALICE]);
  // A helper that is refused leaves it unset and the command runs on.
  fs.writeFileSync(path.join(ws, 'bin', RANCHER_HELPER_NAME), '#!/bin/sh\necho refused >&2; exit 1\n', { mode: 0o755 });
  assert.equal(execFileSync('bash', ['-c', `set -a; . ${ ws }/.env; set +a; printf '%s|%s' "\${RANCHER_TOKEN:+set}" "$HARNESS_PROJECT"`], clean).toString(), '|lte-alice');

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

      assert.ok(!lines.some((line) => S6_ENV.test(line) && !/=\$GH_KEEP$|=ghp_x$/.test(line)), `${ helper } ${ rancher }: ${ lines.filter((l) => S6_ENV.test(l)) }`);
      assert.ok(!lines.some((line) => /^RANCHER_TOKEN=/.test(line)));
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
  // The Rancher helper's header says what it is; the GitHub one's is as before.
  assert.match(credentialHelperSource({ service, rancher: true }), /^\/\/ rancher-credential-dev: the Rancher token of this workspace's person/m);
  assert.match(credentialHelperSource({ service }), /^\/\/ git-credential-dev: this workspace's GitHub credentials/m);
  assert.match(credentialHelperSource({ service }), /\("http:\/\/external-services-api\.dev-system\.svc:8080", "", "\/var\/run\/secrets\/kubernetes\.io\/serviceaccount"\)\n/, 'the default hold is not written out');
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
  fs.writeFileSync(path.join(ws, 'bin', RANCHER_HELPER_NAME), `#!/bin/sh\n[ "$1" = rancher-env ] && echo 'export RANCHER_TOKEN=${ TOKENS[ALICE] }'\n`, { mode: 0o755 });
  const env = { PATH: process.env.PATH, API: rancher.url };
  const own = (script) => run('bash', ['-c', rootScript(ws, script)], { env });

  fs.writeFileSync(path.join(ws, '.env'), `RANCHER_URL=${ rancher.url }\n${ rancherEnvLine(ws) }\n`);
  assert.equal((await own(rancherTokenScript('', { helper: true }))).stdout, `${ TOKENS[ALICE] }\n`, 'the helper\'s');
  assert.equal((await own(rancherTokenScript(''))).stdout, '', 'without `helper`, as before: nothing in .env');
  fs.writeFileSync(path.join(ws, '.env'), `RANCHER_URL=${ rancher.url }\nRANCHER_TOKEN=${ TOKENS[BOB] }\n`);
  assert.equal((await own(rancherTokenScript('', { helper: true }))).stdout, `${ TOKENS[BOB] }\n`, 'a tree\'s own token first');

  assert.equal((await own(firstWorkingTokenScript(['token-dead:0000'], [rancher.url], { helper: true }))).stdout, `${ TOKENS[ALICE] } ${ rancher.url }\n`);
  assert.equal((await own(firstWorkingTokenScript(['token-dead:0000'], [rancher.url]))).stdout, '', 'without `helper`, only the tokens handed in');
  assert.equal(firstWorkingTokenScript(['token-a:abc'], ['https://r.example']), firstWorkingTokenScript(['token-a:abc'], ['https://r.example'], {}), 'the default is the old script');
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
