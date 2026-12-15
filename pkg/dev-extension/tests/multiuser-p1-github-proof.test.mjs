// Multi-user P1.6b: the GitHub token behind the command proof (phase1-plan-rev1.md, P1.6b), as external-services-api
// answers git, gh and whoami in each mode, and the gh wrapper that hands gh the token.
//
// What is pinned here:
//   - `report` (R2's mode, and the default) answers a request with no proof as before and counts it by workspace and
//     route; a proof that does not hold is counted too, and still answered;
//   - `enforce` (R3) refuses a request with no proof and answers one with its session; a workspace on another
//     cluster is exempt (decision 11);
//   - ext-api-install.mjs ships `enforce` (R3's flip), and the mode is an administrator's explicit one when set
//     (DEV_CRED_GITHUB_PROOF_SET, from the pod template's annotation), else the release's (DEV_CRED_GITHUB_PROOF);
//   - the gh wrapper puts the token in gh's environment and nowhere else: no file, no argv.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import {
  credentialService, credGithubProofMode, CRED_GIT_PATH, CRED_GH_PATH, CRED_WHOAMI_PATH, CRED_REDEEM_PATH, CRED_GITHUB_PROOF_MODES,
} from '../ext-api/credential-service.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import {
  proofMint, proofKeyParse, proofKeyMake, PROOF_HEADER,
} from '../workspace-proof.mjs';
import { extApiObjects, EXT_API_GITHUB_PROOF, EXT_API_GITHUB_PROOF_SET } from '../ext-api-install.mjs';
import { ghWrapperSource } from '../workspace-credential.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

const ALICE = 'local---user-alice1';
// Made up, and in no real token's shape.
const GITHUB = 'github-made-up-value-for-alice';
const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const account = (namespace) => `system:serviceaccount:${ namespace }:dev-workspace`;
const REVIEWS = {
  'sa-alice': { authenticated: true, user: { username: account('dev-lte-alice') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'sa-far':   { authenticated: true, user: { username: account('dev-lte-far') }, audiences: [CALLER_AUTH_AUDIENCE] },
};
const INSTALLATIONS = {
  'lte-alice': { metadata: { name: 'lte-alice', labels: { 'dev.rancher.io/owner': ALICE } }, spec: { namespace: 'dev-lte-alice', targets: [{ clusterName: 'local' }] } },
  // A workspace on a downstream cluster, whose pod cannot carry a proof dev-api mints here.
  'lte-far':   { metadata: { name: 'lte-far', labels: { 'dev.rancher.io/owner': ALICE } }, spec: { namespace: 'dev-lte-far', targets: [{ clusterName: 'c-m-downstream' }] } },
};

async function service(t, mode) {
  const credentials = credentialService({
    installation: async(name) => INSTALLATIONS[name] || null,
    token:        async(owner) => (owner === ALICE ? GITHUB : ''),
    viewer:       async() => 'alice',
    proofKeys:    () => KEYS,
    crypto,
    githubProof:  () => mode,
  });
  const srv = http.createServer(extHttpHandler({
    service: { tokens: () => [GITHUB], heard() {} }, jira: null, confluence: null, connections: null, credentials, auth: callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha }), calls: callCounter(), asking: new AsyncLocalStorage(), openapi: EXT_OPENAPI, log: () => {},
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const url = `http://127.0.0.1:${ srv.address().port }`;
  const ask = async(sa, route, { proof, body } = {}) => {
    const res = await fetch(`${ url }${ route }`, {
      method: body === undefined ? 'GET' : 'POST', body, headers: { authorization: `Bearer ${ sa }`, ...(proof ? { [PROOF_HEADER]: proof } : {}) },
    });

    return { status: res.status, text: await res.text() };
  };
  const session = async(workspace, sa) => {
    const { ticket } = proofMint({
      crypto, keys: KEYS, workspace, person: ALICE, origin: 'dev-shell',
    });

    return (await ask(sa, CRED_REDEEM_PATH, { body: ticket })).text.trim();
  };

  return { ask, session, credentials };
}

const GIT_ASK = 'protocol=https\nhost=github.com\n\n';

test('report: git, gh and whoami answer with no proof as before, and each is counted by workspace and route', async(t) => {
  const at = await service(t, 'report');

  assert.equal((await at.ask('sa-alice', CRED_GIT_PATH, { body: GIT_ASK })).text, `protocol=https\nhost=github.com\nusername=alice\npassword=${ GITHUB }\n`);
  assert.equal((await at.ask('sa-alice', CRED_GH_PATH)).text, `${ GITHUB }\n`);
  assert.equal((await at.ask('sa-alice', CRED_GH_PATH)).status, 200);
  const whoami = JSON.parse((await at.ask('sa-alice', CRED_WHOAMI_PATH)).text);

  assert.deepEqual(whoami, {
    workspace: 'lte-alice', owner: ALICE, login: 'alice', hasToken: true,
  }, 'no proof, so whoami names none');
  // With its session: answered, and whoami says where the proof came from.
  const session = await at.session('lte-alice', 'sa-alice');

  assert.equal((await at.ask('sa-alice', CRED_GH_PATH, { proof: session })).status, 200);
  assert.equal(JSON.parse((await at.ask('sa-alice', CRED_WHOAMI_PATH, { proof: session })).text).proof, 'dev-shell');
  // A proof that does not hold: counted, and in report still answered, since leaving it off would be.
  assert.equal((await at.ask('sa-alice', CRED_GH_PATH, { proof: 's1.bm9wZQ.bm9wZQ' })).status, 200);
  const report = at.credentials.report();

  assert.equal(report.githubProof, 'report');
  assert.equal(report.proofs.noProof, 4);
  assert.deepEqual(report.proofs.noProofBy, { 'lte-alice git': 1, 'lte-alice gh': 2, 'lte-alice whoami': 1 });
  assert.equal(report.proofs.refused, 1);
  assert.equal(report.answered.gh, 4);
  assert.ok(!JSON.stringify(report).includes(GITHUB), 'the report holds no token');
});

test('enforce: no proof is refused, saying to use dev-shell; its session is answered; a downstream workspace is exempt', async(t) => {
  const at = await service(t, 'enforce');

  for (const [route, body] of [[CRED_GIT_PATH, GIT_ASK], [CRED_GH_PATH], [CRED_WHOAMI_PATH]]) {
    const refused = await at.ask('sa-alice', route, { body });

    assert.equal(refused.status, 403, route);
    assert.equal(JSON.parse(refused.text).error, 'This command carries no proof; run it through dev-shell.');
    assert.ok(!refused.text.includes(GITHUB));
  }
  assert.equal((await at.ask('sa-alice', CRED_GH_PATH, { proof: 's1.bm9wZQ.bm9wZQ' })).status, 403, 'nor with one that does not hold');
  const session = await at.session('lte-alice', 'sa-alice');

  assert.match((await at.ask('sa-alice', CRED_GIT_PATH, { body: GIT_ASK, proof: session })).text, new RegExp(`^password=${ GITHUB }$`, 'm'));
  assert.equal((await at.ask('sa-alice', CRED_GH_PATH, { proof: session })).text, `${ GITHUB }\n`);
  // Git asking about a host that is not GitHub is still "not mine", with or without a proof.
  assert.equal((await at.ask('sa-alice', CRED_GIT_PATH, { body: 'protocol=https\nhost=example.com\n\n' })).text, '');
  // P5.6: downstream workspaces are no longer exempt from proof enforcement.
  const farRefused = await at.ask('sa-far', CRED_GH_PATH);

  assert.equal(farRefused.status, 403);
  assert.equal(JSON.parse(farRefused.text).error, 'This command carries no proof; run it through dev-shell.');
  assert.equal(at.credentials.report().proofs.noProofBy['lte-far gh'], 1);
});

test('R3: the mode ships as enforce; an explicit setting wins either way; only the two modes are taken', () => {
  assert.deepEqual(CRED_GITHUB_PROOF_MODES, ['report', 'enforce']);
  assert.equal(EXT_API_GITHUB_PROOF, 'enforce');
  assert.equal(EXT_API_GITHUB_PROOF_SET, 'dev.rancher.io/github-proof');
  const env = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/x' }).deployment.spec.template.spec.containers[0].env;

  assert.deepEqual(env.filter((e) => e.name.startsWith('DEV_CRED_GITHUB_PROOF')), [
    { name: 'DEV_CRED_GITHUB_PROOF', value: 'enforce' },
    { name: 'DEV_CRED_GITHUB_PROOF_SET', valueFrom: { fieldRef: { fieldPath: "metadata.annotations['dev.rancher.io/github-proof']" } } },
  ]);
  assert.match(read('ext-api/server.mjs'), /const GITHUB_PROOF = credGithubProofMode\(process\.env\);/);
  // Nothing set by hand: the annotation is absent, so the downward API gives '' and the release's mode stands.
  assert.equal(credGithubProofMode({ DEV_CRED_GITHUB_PROOF: 'enforce', DEV_CRED_GITHUB_PROOF_SET: '' }), 'enforce');
  // An explicit setting wins, either way.
  assert.equal(credGithubProofMode({ DEV_CRED_GITHUB_PROOF: 'enforce', DEV_CRED_GITHUB_PROOF_SET: 'report' }), 'report');
  assert.equal(credGithubProofMode({ DEV_CRED_GITHUB_PROOF: 'report', DEV_CRED_GITHUB_PROOF_SET: 'enforce' }), 'enforce');
  // A value that is not a mode is no setting: the next one down decides.
  assert.equal(credGithubProofMode({ DEV_CRED_GITHUB_PROOF: 'enforce', DEV_CRED_GITHUB_PROOF_SET: 'off' }), 'enforce');
  assert.equal(credGithubProofMode({ DEV_CRED_GITHUB_PROOF: 'nonsense' }), 'report');
  assert.equal(credGithubProofMode({}), 'report', 'a Deployment from before P1.6b, with neither');
  assert.equal(credentialService({ installation: async() => null, token: async() => '', viewer: async() => '' }).report().githubProof, 'report', 'the service\'s own default');
});

test('the gh wrapper hands gh the token in its environment alone: not in a file, not in an argument', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p16b-gh-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'log');

  fs.mkdirSync(bin);
  fs.mkdirSync(log);
  // gh, faked: it writes down its arguments and whether its environment has the token; the helper, faked, prints it.
  const gh = path.join(dir, 'gh-real');

  fs.writeFileSync(gh, `#!/bin/sh\nprintf '%s\\n' "$@" > ${ log }/argv\n[ "$GH_TOKEN" = '${ GITHUB }' ] && echo yes > ${ log }/env\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'git-credential-dev'), `#!/bin/sh\n[ "$1" = token ] && echo '${ GITHUB }'\n`, { mode: 0o755 });
  // The system's gh is no candidate here: an execute-only one in the pod running this would be preferred to the fake.
  fs.writeFileSync(path.join(bin, 'gh'), ghWrapperSource({ gh, also: [] }), { mode: 0o755 });
  const before = new Set(fs.readdirSync(os.tmpdir()));
  const ran = spawnSync(path.join(bin, 'gh'), ['pr', 'list', '--repo', 'rancher/dashboard'], { encoding: 'utf8', env: { PATH: `${ bin }:${ process.env.PATH }`, HOME: dir } });

  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(fs.readFileSync(path.join(log, 'env'), 'utf8'), 'yes\n', 'gh had it in its environment');
  assert.equal(fs.readFileSync(path.join(log, 'argv'), 'utf8'), 'pr\nlist\n--repo\nrancher/dashboard\n', 'gh\'s arguments are the caller\'s');
  assert.ok(!ran.stdout.includes(GITHUB) && !ran.stderr.includes(GITHUB), 'nothing printed it');
  // No file anywhere under the workspace's home or bin, nor a new one in the temp directory, holds it.
  assert.equal(spawnSync('grep', ['-rlF', GITHUB, dir, '--exclude-dir=bin', '--exclude=gh-real']).status, 1);
  const fresh = fs.readdirSync(os.tmpdir()).filter((name) => !before.has(name));

  assert.ok(!fresh.some((name) => {
    try {
      return fs.readFileSync(path.join(os.tmpdir(), name), 'utf8').includes(GITHUB);
    } catch {
      return false;
    }
  }), 'no temporary file holds it');
  // The wrapper itself: the token is read into a variable and exported for the one exec, never echoed or written.
  const wrapper = ghWrapperSource({ gh });

  assert.doesNotMatch(wrapper, /GH_TOKEN[^\n]*>|echo "?\$GH_TOKEN|printf[^\n]*\$GH_TOKEN/);
  assert.match(wrapper, /exec "\$GH" "\$@"\n$/, 'gh is run with the caller\'s arguments only');
});
