// R1: the release Job under `enforce` (handoffs/r1-release-proof.md). 0.3.909's release failed in `fetch` because
// external-services-api refused the Job's git with no proof. dev-api now mints the Job a proof of origin `release`
// (workspace-proof.mjs proofReleaseMint), which `fetch` and `push` alone carry with their pod's name, and which the
// credential service takes for git and whoami from a pod of that Job alone. Run here end to end: the Job's env, the
// helper's text as the Job writes it, a fake apiserver's TokenRequest, and external-services-api's own handler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { credentialService, CRED_GIT_PATH, CRED_GH_PATH, CRED_WHOAMI_PATH, CRED_RANCHER_PATH } from '../ext-api/credential-service.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE, CALLER_AUTH_POD_NAME } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import {
  proofReleaseMint, proofMint, proofVerify, proofKeyParse, proofKeyMake, PROOF_HEADER, PROOF_RELEASE,
} from '../workspace-proof.mjs';
import { credentialHelperSource } from '../workspace-credential.mjs';
import { releaseRunnerJob, releaseRunnerJobName, RELEASE_RUNNER_DEADLINE_SECONDS } from '../dev-api/release-runner.mjs';
import { checkoutScript, rootScript } from '../workspace-provision.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

const OWNER = 'local---user-fakea1';
const GITHUB = 'github-made-up-value-for-fakea';
const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const WORKSPACE = 'lte-fake';
const JOB = releaseRunnerJobName('0.3.999');
const JOB_POD = `${ JOB }-abc12`;
const account = (namespace) => `system:serviceaccount:${ namespace }:dev-workspace`;
const review = (namespace, pod = '') => ({
  authenticated: true, user: { username: account(namespace), ...(pod ? { extra: { [CALLER_AUTH_POD_NAME]: [pod] } } : {}) }, audiences: [CALLER_AUTH_AUDIENCE],
});
// Each token the fake apiserver mints, and what a TokenReview says of it.
const REVIEWS = {
  'sa-job':       review(`dev-${ WORKSPACE }`, JOB_POD),
  // The workspace's own pod, whose token is bound to it: the same account, another pod.
  'sa-workspace': review(`dev-${ WORKSPACE }`, 'lte-fake-7d9f8c-x2k4p'),
  // The same account with a token bound to no pod, as the helper mints one without a release proof.
  'sa-unbound':   review(`dev-${ WORKSPACE }`),
  // Another workspace's Job pod, of a Job with the same name.
  'sa-other':     review('dev-lte-other', JOB_POD),
  // The same workspace's account in a pod of another Job, named longer: `<job>-x-<suffix>`.
  'sa-longer':    review(`dev-${ WORKSPACE }`, `${ JOB }-x-abc12`),
};
const INSTALLATIONS = {
  [WORKSPACE]:   { metadata: { name: WORKSPACE, labels: { 'dev.rancher.io/owner': OWNER } }, spec: { namespace: `dev-${ WORKSPACE }`, targets: [{ clusterName: 'local' }] } },
  'lte-other':   { metadata: { name: 'lte-other', labels: { 'dev.rancher.io/owner': OWNER } }, spec: { namespace: 'dev-lte-other', targets: [{ clusterName: 'local' }] } },
};

/** The proof dev-api mints for the Job, `ago` ms in the past. */
const releaseProof = ({ workspace = WORKSPACE, person = OWNER, ago = 0 } = {}) => proofReleaseMint({
  crypto, keys: KEYS, workspace, person, job: JOB, seconds: RELEASE_RUNNER_DEADLINE_SECONDS, now: Date.now() - ago,
}).proof;

/** external-services-api's handler under `enforce`, on a port: `ask(token, route, { proof, body })`. */
async function extApi(t) {
  const credentials = credentialService({
    installation:  async(name) => INSTALLATIONS[name] || null,
    token:         async(owner) => (owner === OWNER ? GITHUB : ''),
    viewer:        async() => 'fakea',
    rancherToken:  async() => 'token-fake1:abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstu',
    proofKeys:     () => KEYS,
    crypto,
    githubProof:   () => 'enforce',
  });
  const srv = http.createServer(extHttpHandler({
    service: { tokens: () => [GITHUB], heard() {} }, jira: null, confluence: null, connections: null, credentials, auth: callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha }), calls: callCounter(), asking: new AsyncLocalStorage(), openapi: EXT_OPENAPI, log: () => {},
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const url = `http://127.0.0.1:${ srv.address().port }`;
  const ask = async(token, route, { proof, body } = {}) => {
    const res = await fetch(`${ url }${ route }`, {
      method: body === undefined ? 'GET' : 'POST', body, headers: { authorization: `Bearer ${ token }`, ...(proof ? { [PROOF_HEADER]: proof } : {}) },
    });

    return { status: res.status, text: await res.text() };
  };

  return { url, ask, credentials };
}

const GIT_ASK = 'protocol=https\nhost=github.com\n';

test('the release Job\'s fetch and push carry its proof and their own pod, and no other step does', () => {
  const job = releaseRunnerJob({
    version: '0.3.999', sha: 'a'.repeat(40), workspace: WORKSPACE, helper: '#!/bin/sh\n', proof: 'FAKE-proof',
  });
  const spec = job.spec.template.spec;
  const steps = Object.fromEntries([...spec.initContainers, ...spec.containers].map((c) => [c.name, Object.fromEntries((c.env || []).map((e) => [e.name, e.value ?? e.valueFrom]))]));

  for (const name of ['fetch', 'push']) {
    assert.equal(steps[name].RELEASE_GIT_PROOF, 'FAKE-proof', name);
    assert.deepEqual(steps[name].RELEASE_POD_NAME, { fieldRef: { apiVersion: 'v1', fieldPath: 'metadata.name' } }, name);
    assert.deepEqual(steps[name].RELEASE_POD_UID, { fieldRef: { apiVersion: 'v1', fieldPath: 'metadata.uid' } }, name);
  }
  for (const name of ['build', 'site']) {
    assert.deepEqual(Object.keys(steps[name]).filter((k) => /^RELEASE_(GIT|POD)_/.test(k)), [], `${ name } runs the branch's code and carries nothing`);
  }
  // With no proof (no key yet), nothing of it is written, and the Job is the one 0.3.909 made.
  const bare = releaseRunnerJob({
    version: '0.3.999', sha: 'a'.repeat(40), workspace: WORKSPACE, helper: '#!/bin/sh\n',
  }).spec.template.spec;

  assert.deepEqual([...bare.initContainers, ...bare.containers].flatMap((c) => (c.env || []).map((e) => e.name)).filter((n) => /^RELEASE_(GIT_PROOF|POD_)/.test(n)), []);
  // Mutation: drop the proof from fetch's env (or from push's) - the first loop fails for that step.
});

/** One of server.mjs's top-level functions, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `server.mjs has no function ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

test('dev-api makes the Job with a proof for the workspace\'s owner now, naming the Job, ending at its deadline', async() => {
  const posted = [];
  const lock = {
    // Who shipped, which is not whose the workspace is: the proof is for its owner now, as its Installation says.
    version: '0.3.999', sha: 'a'.repeat(40), workspace: WORKSPACE, namespace: `dev-${ WORKSPACE }`, job: JOB, owner: 'local---user-fakeb1',
  };
  let before409 = null;
  const k8s = async(url, opts = {}) => {
    if (before409 && url.endsWith(`/jobs/${ JOB }`)) {
      return before409;
    }
    if (opts.method === 'DELETE') {
      assert.ok(url.endsWith(`/jobs/${ JOB }?propagationPolicy=Background`));
      before409 = null;

      return {};
    }
    if (opts.method === 'POST' && before409) {
      throw Object.assign(new Error('already there'), { status: 409 });
    }
    if (opts.method === 'POST') {
      posted.push(JSON.parse(opts.body));

      return {};
    }
    if (url === `/instances/${ WORKSPACE }`) {
      return INSTALLATIONS[WORKSPACE];
    }
    throw Object.assign(new Error('not found'), { status: 404 });
  };
  const make = (keys) => new Function('releaseRunnerJob', 'releaseRunnerHeld', 'credentialHelperSource', 'EXT_SERVICES_URL', 'secretFromStores', 'k8s', 'failure', 'wsProofKeys', 'INSTANCES', // eslint-disable-line no-new-func
    'proofReleaseMint', 'crypto', 'RELEASE_RUNNER_DEADLINE_SECONDS', 'console', `${ slice('releaseRunnerProof') }\n${ slice('jobDeleted') }\n${ slice('releaseRunnerMakeJob') }\nreturn releaseRunnerMakeJob;`)(
    releaseRunnerJob, {}, () => '#!/bin/sh\n', 'http://ext.test', async() => '', k8s, (status, message) => Object.assign(new Error(message), { status }), keys, '/instances',
    proofReleaseMint, crypto, RELEASE_RUNNER_DEADLINE_SECONDS, { log() {} },
  );
  const before = Date.now();

  await make(KEYS)({ release: {} }, lock, '');
  const env = (name) => Object.fromEntries([...posted[0].spec.template.spec.initContainers, ...posted[0].spec.template.spec.containers].find((c) => c.name === name).env.map((e) => [e.name, e.value]));
  const proof = env('fetch').RELEASE_GIT_PROOF;

  assert.ok(proof, 'fetch carries one');
  assert.equal(env('push').RELEASE_GIT_PROOF, proof, 'push the same');
  const claims = proofVerify({
    crypto, keys: KEYS, proof, workspace: WORKSPACE, owner: OWNER, release: { pod: JOB_POD },
  });

  assert.equal(claims.o, PROOF_RELEASE);
  assert.equal(claims.c, JOB);
  assert.ok(claims.x >= before + RELEASE_RUNNER_DEADLINE_SECONDS * 1000 && claims.x <= Date.now() + RELEASE_RUNNER_DEADLINE_SECONDS * 1000, 'it ends at the Job\'s deadline');
  // No key yet: the Job is made as before, with no proof (and enforce then refuses it, saying so).
  posted.length = 0;
  await make(null)({ release: {} }, lock, '');
  assert.equal(env('fetch').RELEASE_GIT_PROOF, undefined);
  // Mutation: `proof: ''` in releaseRunnerMakeJob - the first assertion fails.

  // A finished Job of the same name is deleted and the new one made; one still running is not this runner's to stop.
  posted.length = 0;
  before409 = { status: { succeeded: 1 } };
  await make(KEYS)({ release: {} }, lock, '');
  assert.equal(posted.length, 1);
  before409 = { status: { active: 1 } };
  await assert.rejects(make(KEYS)({ release: {} }, lock, ''), { status: 409 });
});

test('under enforce a release proof gets git and whoami from its Job\'s own pod, and is refused everywhere else', async(t) => {
  const { ask } = await extApi(t);
  const proof = releaseProof();

  // The Job, as it is now.
  const git = await ask('sa-job', CRED_GIT_PATH, { proof, body: GIT_ASK });

  assert.equal(git.status, 200, git.text);
  assert.match(git.text, new RegExp(`password=${ GITHUB }`));
  const who = await ask('sa-job', CRED_WHOAMI_PATH, { proof });

  assert.equal(who.status, 200);
  assert.equal(JSON.parse(who.text).proof, PROOF_RELEASE);

  // No proof: refused, as 0.3.909's Job was (mutation: send none from the helper).
  const none = await ask('sa-job', CRED_GIT_PATH, { body: GIT_ASK });

  assert.equal(none.status, 403);
  assert.match(none.text, /carries no proof/);

  // The same proof from another pod of the workspace, or from a token bound to no pod (mutation: drop the pod check).
  for (const token of ['sa-workspace', 'sa-unbound', 'sa-longer']) {
    const other = await ask(token, CRED_GIT_PATH, { proof, body: GIT_ASK });

    assert.equal(other.status, 403, token);
    assert.match(other.text, /that Job's own pod/, token);
  }
  // The same proof from another workspace, even from a pod named like the Job's (mutation: drop the workspace check).
  const far = await ask('sa-other', CRED_GIT_PATH, { proof, body: GIT_ASK });

  assert.equal(far.status, 403);
  assert.match(far.text, /another workspace/);

  // Not for gh or the Rancher token, from the Job's pod either.
  for (const route of [CRED_GH_PATH, CRED_RANCHER_PATH]) {
    const res = await ask('sa-job', route, { proof });

    assert.equal(res.status, 403, route);
    assert.match(res.text, /its git alone/, route);
  }
  // After the Job's deadline: refused.
  const late = await ask('sa-job', CRED_GIT_PATH, { proof: releaseProof({ ago: RELEASE_RUNNER_DEADLINE_SECONDS * 1000 + 1000 }), body: GIT_ASK });

  assert.equal(late.status, 403);
  assert.match(late.text, /expired/);
  // Minted for somebody who is not the owner now: refused.
  const stale = await ask('sa-job', CRED_GIT_PATH, { proof: releaseProof({ person: 'local---user-fakec1' }), body: GIT_ASK });

  assert.equal(stale.status, 403);
});

test('a release proof is no use anywhere a check does not ask for one: dev-api\'s callers and tickets', () => {
  const proof = releaseProof();

  // dev-api's caller check (caller-class.mjs's verify) asks no `release`: a workspace pod holding the Job's proof is
  // not its owner there.
  assert.throws(() => proofVerify({
    crypto, keys: KEYS, proof, workspace: WORKSPACE, owner: OWNER,
  }), /its git alone/);
  // No ticket is of this origin, so none is minted or redeemed as one.
  assert.throws(() => proofMint({
    crypto, keys: KEYS, workspace: WORKSPACE, person: OWNER, origin: PROOF_RELEASE,
  }), /origin is one of/);
  // A release proof lasts at most a session.
  assert.throws(() => proofReleaseMint({
    crypto, keys: KEYS, workspace: WORKSPACE, person: OWNER, job: JOB, seconds: 13 * 60 * 60,
  }), /never longer than a session/);
});

test('the helper, as the Job writes it, binds its token to the Job\'s pod and sends the proof; without one it is refused', async(t) => {
  const { url } = await extApi(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-release-proof-'));
  const asked = [];

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The pod's own token, as the kubelet mounts it: its claims name the namespace and account.
  const claims = Buffer.from(JSON.stringify({ 'kubernetes.io': { namespace: `dev-${ WORKSPACE }`, serviceaccount: { name: 'dev-workspace' } } })).toString('base64url');

  fs.mkdirSync(path.join(dir, 'sa'));
  fs.writeFileSync(path.join(dir, 'sa', 'token'), `x.${ claims }.y`);
  // The apiserver: a token bound to the Job's pod is the Job's; any other is the workspace's account bound to nothing.
  const apiserver = http.createServer((req, res) => {
    const chunks = [];

    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const spec = JSON.parse(Buffer.concat(chunks).toString('utf8')).spec;

      asked.push({ url: req.url, spec });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: { token: spec.boundObjectRef?.name === JOB_POD ? 'sa-job' : 'sa-unbound' } }));
    });
  });

  await new Promise((resolve) => apiserver.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => apiserver.close(resolve)));
  const helper = path.join(dir, 'git-credential-dev');

  fs.writeFileSync(helper, credentialHelperSource({ service: url, apiserver: `http://127.0.0.1:${ apiserver.address().port }`, sa: path.join(dir, 'sa') }), { mode: 0o755 });
  const run = (env) => new Promise((resolve) => {
    const child = spawn('/bin/sh', [helper, 'get'], { env: { PATH: process.env.PATH, ...env } });
    let out = '';
    let err = '';

    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
    // One that ends without reading it closes it first: what it did is what is checked.
    child.stdin.on('error', () => {});
    child.stdin.end(`${ GIT_ASK }\n`);
  });

  const job = await run({ RELEASE_GIT_PROOF: releaseProof(), RELEASE_POD_NAME: JOB_POD, RELEASE_POD_UID: 'fake-uid-1' });

  assert.equal(job.code, 0, job.err);
  assert.match(job.out, new RegExp(`password=${ GITHUB }`));
  assert.deepEqual(asked[0].spec.boundObjectRef, {
    apiVersion: 'v1', kind: 'Pod', name: JOB_POD, uid: 'fake-uid-1',
  });
  assert.equal(asked[0].url, `/api/v1/namespaces/dev-${ WORKSPACE }/serviceaccounts/dev-workspace/token`);

  // A workspace pod's helper (no proof in its environment) binds nothing and sends nothing, and enforce refuses it.
  asked.length = 0;
  const bare = await run({});

  assert.equal(bare.code, 1);
  assert.match(bare.err, /answered 403: This command carries no proof/);
  assert.equal(asked[0].spec.boundObjectRef, undefined);
  // Mutation: no boundObjectRef in the helper's TokenRequest - the Job's git is refused as from another pod.
  // Mutation: no `x-dev-proof` from the helper - the Job's git is refused for carrying none.
});

test('a workspace\'s checkout carries the setup proof on every try, not only the first', () => {
  const tries = slice('wsPrepare').match(/inWorkspacePod\(target, workspace, script, true(, \{ proof: true \})?\)/g);

  assert.deepEqual(tries, ['inWorkspacePod(target, workspace, script, true, { proof: true })', 'inWorkspacePod(target, workspace, script, true, { proof: true })']);
  // Mutation: the retry without `{ proof: true }` - the second entry differs.
});

test('setup\'s checkout makes the first checkout the pod\'s own clone could not, and leaves one that is there', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r1-first-checkout-'));
  const env = {
    ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b', GIT_CONFIG_NOSYSTEM: '1', HOME: root,
  };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // "GitHub": a private repository, fake/private-app, whose default branch is trunk.
  const work = path.join(root, 'work');
  const far = path.join(root, 'far');

  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'trunk');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'private-app trunk');
  fs.mkdirSync(path.join(far, 'fake'), { recursive: true });
  git(root, 'clone', '-q', '--bare', work, path.join(far, 'fake', 'private-app.git'));
  // The tree as the pod's clone loop leaves it when it cannot fetch: git init and origin, no HEAD.
  const ws = path.join(root, 'ws');
  const checkout = path.join(ws, 'dashboard');

  fs.mkdirSync(path.join(ws, 'node_modules', 'playwright-core'), { recursive: true });
  fs.mkdirSync(checkout, { recursive: true });
  git(checkout, 'init', '-q');
  git(checkout, 'config', `url.file://${ far }/.insteadOf`, 'https://github.com/');
  git(checkout, 'remote', 'add', 'origin', 'https://github.com/fake/private-app');
  const run = () => execFileSync('bash', ['-c', rootScript(ws, checkoutScript({}))], { env, encoding: 'utf8', stdio: 'pipe' });

  const out = run();

  assert.match(out, /CHECKOUT-OK/);
  assert.doesNotMatch(out, /CHECKOUT-PENDING/, 'the checkout is made here');
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', 'HEAD'), 'trunk');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'private-app trunk');
  // A checkout somebody works in is not touched: another commit upstream does not move it.
  git(checkout, 'checkout', '-q', '-b', 'mine');
  git(work, 'commit', '-q', '--allow-empty', '-m', 'private-app later');
  git(work, 'push', '-q', path.join(far, 'fake', 'private-app.git'), 'trunk');
  run();
  assert.equal(git(checkout, 'rev-parse', '--abbrev-ref', 'HEAD'), 'mine');
  assert.equal(git(checkout, 'log', '-1', '--format=%s'), 'private-app trunk');
  // Mutation: take the first-checkout line out of checkoutScript - the run says CHECKOUT-PENDING.
});
