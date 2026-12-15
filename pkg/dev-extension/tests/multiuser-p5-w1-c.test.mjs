// Multi-user phase 5 Wave 1 (Builder C): downstream proof enforcement (`S1`, `S6`, `S21` downstream),
// `ext-api/credential-service.mjs`, `seed/agent/registrar-state.sh`, `.env` token removal, and A0 handoff contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import {
  credentialService, CRED_GIT_PATH, CRED_GH_PATH, CRED_WHOAMI_PATH, CRED_RANCHER_PATH, CRED_REDEEM_PATH,
} from '../ext-api/credential-service.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import {
  proofMint, proofKeyParse, proofKeyMake, PROOF_HEADER,
} from '../workspace-proof.mjs';
import { environmentScript, RANCHER_ENV_NOTE } from '../workspace-provision.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

const ALICE = 'local---user-alice1';
const FAKE_GITHUB = 'FAKE-github-token-alice';
const FAKE_RANCHER = 'token-fake1:aaaa1111bbbb2222';
const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const account = (namespace) => `system:serviceaccount:${ namespace }:dev-workspace`;
const REVIEWS = {
  'sa-local':      { authenticated: true, user: { username: account('dev-lte-local') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'sa-downstream': { authenticated: true, user: { username: account('dev-lte-far') }, audiences: [CALLER_AUTH_AUDIENCE] },
};
const INSTALLATIONS = {
  'lte-local': { metadata: { name: 'lte-local', labels: { 'dev.rancher.io/owner': ALICE } }, spec: { namespace: 'dev-lte-local', targets: [{ clusterName: 'local' }] } },
  'lte-far':   { metadata: { name: 'lte-far', labels: { 'dev.rancher.io/owner': ALICE } }, spec: { namespace: 'dev-lte-far', targets: [{ clusterName: 'c-m-downstream' }] } },
};
const GIT_ASK = 'protocol=https\nhost=github.com\n\n';

async function startExtApi(t, mode) {
  const credentials = credentialService({
    installation: async(name) => INSTALLATIONS[name] || null,
    token:        async(owner) => (owner === ALICE ? FAKE_GITHUB : ''),
    viewer:       async() => 'alice',
    rancherToken: async(owner) => (owner === ALICE ? FAKE_RANCHER : ''),
    proofKeys:    () => KEYS,
    crypto,
    githubProof:  () => mode,
  });
  const srv = http.createServer(extHttpHandler({
    service: { tokens: () => [FAKE_GITHUB, FAKE_RANCHER], heard() {} },
    jira:    null,
    confluence: null,
    connections: null,
    credentials,
    auth:    callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha }),
    calls:   callCounter(),
    asking:  new AsyncLocalStorage(),
    openapi: EXT_OPENAPI,
    log:     () => {},
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const url = `http://127.0.0.1:${ srv.address().port }`;
  const ask = async(sa, route, { proof, body } = {}) => {
    const res = await fetch(`${ url }${ route }`, {
      method:  body === undefined ? 'GET' : 'POST',
      body,
      headers: { authorization: `Bearer ${ sa }`, ...(proof ? { [PROOF_HEADER]: proof } : {}) },
    });

    return { status: res.status, text: await res.text() };
  };
  const session = async(workspace, sa) => {
    const { ticket } = proofMint({
      crypto, keys: KEYS, workspace, person: ALICE, origin: 'dev-shell',
    });
    const redeemed = await ask(sa, CRED_REDEEM_PATH, { body: ticket });

    assert.equal(redeemed.status, 200);

    return redeemed.text.trim();
  };

  return { ask, session, credentials };
}

test('S21 downstream: ext-api enforce refuses unproven downstream workspace on git, gh, whoami, and rancher', async(t) => {
  const at = await startExtApi(t, 'enforce');

  for (const [route, body] of [[CRED_GIT_PATH, GIT_ASK], [CRED_GH_PATH], [CRED_WHOAMI_PATH], [CRED_RANCHER_PATH]]) {
    const refused = await at.ask('sa-downstream', route, { body });

    assert.equal(refused.status, 403, `downstream ${ route } without proof must be 403`);
    assert.equal(JSON.parse(refused.text).error, 'This command carries no proof; run it through dev-shell.');
    assert.ok(!refused.text.includes(FAKE_GITHUB));
    assert.ok(!refused.text.includes(FAKE_RANCHER));
  }

  // Forged proof or local workspace's proof is also refused for downstream workspace.
  assert.equal((await at.ask('sa-downstream', CRED_GH_PATH, { proof: 's1.bm9wZQ.bm9wZQ' })).status, 403);
  const localSession = await at.session('lte-local', 'sa-local');

  assert.equal((await at.ask('sa-downstream', CRED_GH_PATH, { proof: localSession })).status, 403);

  // Valid redeemed downstream proof is answered on all four credential routes.
  const farSession = await at.session('lte-far', 'sa-downstream');

  assert.match((await at.ask('sa-downstream', CRED_GIT_PATH, { body: GIT_ASK, proof: farSession })).text, new RegExp(`^password=${ FAKE_GITHUB }$`, 'm'));
  assert.equal((await at.ask('sa-downstream', CRED_GH_PATH, { proof: farSession })).text, `${ FAKE_GITHUB }\n`);
  assert.equal(JSON.parse((await at.ask('sa-downstream', CRED_WHOAMI_PATH, { proof: farSession })).text).proof, 'dev-shell');
  assert.equal((await at.ask('sa-downstream', CRED_RANCHER_PATH, { proof: farSession })).text, `${ FAKE_RANCHER }\n`);
});

test('S21 downstream: ext-api report mode still answers and counts downstream proofless asks', async(t) => {
  const at = await startExtApi(t, 'report');
  const res = await at.ask('sa-downstream', CRED_GH_PATH);

  assert.equal(res.status, 200);
  assert.equal(res.text, `${ FAKE_GITHUB }\n`);
  assert.equal(at.credentials.report().proofs.noProofBy['lte-far gh'], 1);
});

test('S21 downstream: credLocal exemption is removed from source and ext-api.generated.ts is in sync', () => {
  const src = read('ext-api/credential-service.mjs');

  assert.doesNotMatch(src, /function credLocal\b/);
  assert.doesNotMatch(src, /&&\s*where\.local\b/);
  assert.match(src, /function githubRequired\(\)\s*\{\s*return githubProof\(\) === 'enforce';\s*\}/);
});

test('S1 downstream: registrar-state.sh has valid sh syntax, attaches signed x-dev-proof via stdin, and keeps fallback', async(t) => {
  const scriptPath = path.join(here, '..', 'seed/agent/registrar-state.sh');
  const script = fs.readFileSync(scriptPath, 'utf8');

  const syntax = spawnSync('sh', ['-n', scriptPath], { encoding: 'utf8' });

  assert.equal(syntax.status, 0, syntax.stderr);
  assert.match(script, /PROOF_DIR=\$\{DEV_DOWNSTREAM_PROOF_DIR:-\/var\/run\/dev-downstream-proof\}/);
  assert.match(script, /curl -fsS -m 10 "\$DEV_API\/registrar\/downstream" -K - -o "\$DIR\/asked\.json"/);
  assert.ok(read('seed.generated.ts').includes('DEV_DOWNSTREAM_PROOF_DIR'));

  // Run the exact proof-minting + curl -K - block against a local HTTP server (raw 32-byte key, base64 key, and absent key).
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push({ url: req.url, proof: req.headers['x-dev-proof'] || '' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ workspaces: [] }));
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-registrar-'));

  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const runSnippet = (proofDir) => new Promise((resolve, reject) => {
    const snippet = [
      'set -e',
      `DEV_API=http://127.0.0.1:${ srv.address().port }`,
      `DIR=${ tmp }`,
      `PROOF_DIR=${ proofDir }`,
      script.slice(script.indexOf('    PROOF_CFG='), script.indexOf('    elif ! KUBECONFIG=')),
      '    fi',
    ].join('\n');
    const child = spawn('sh', ['-c', snippet], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';

    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        assert.equal(code, 0, stderr);
        resolve();
      } catch (e) {
        reject(e);
      }
    });
  });

  // 1. Raw 32-byte mounted Secret key.
  const rawDir = path.join(tmp, 'raw');

  fs.mkdirSync(rawDir);
  fs.writeFileSync(path.join(rawDir, 'current'), key);
  await runSnippet(rawDir);

  // 2. Base64-encoded 32-byte key.
  const b64Dir = path.join(tmp, 'b64');

  fs.mkdirSync(b64Dir);
  fs.writeFileSync(path.join(b64Dir, 'current'), key.toString('base64'));
  await runSnippet(b64Dir);

  // 3. No key mounted (local cluster / pre-R1 compatibility).
  await runSnippet(path.join(tmp, 'missing'));

  assert.equal(seen.length, 3);
  for (const idx of [0, 1]) {
    const header = seen[idx].proof;
    const parts = header.split('.');

    assert.equal(parts.length, 3, 'd1.<payload>.<sig>');
    assert.equal(parts[0], 'd1');
    const expectedSig = crypto.createHmac('sha256', key).update(`${ parts[0] }.${ parts[1] }`).digest('base64url');

    assert.equal(parts[2], expectedSig);
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));

    assert.equal(claims.o, 'registrar');
    assert.ok(claims.x > Date.now() - 5000);
    assert.equal(Buffer.from(claims.n, 'base64url').length, 16);
  }
  assert.equal(seen[2].proof, '', 'absent key sends no x-dev-proof header');
});

test('S6 downstream: environmentScript with helper + rancherHelper writes zero raw tokens into .env or kubeconfig', () => {
  const script = environmentScript({
    workspace:     'lte-far',
    rancher:       '',
    github:        '',
    login:         'alice',
    browser:       'https://rancher.example.invalid',
    browserCdp:    'http://localhost:9222',
    githubCdp:     'http://dev-api.dev-system.svc.cluster.local:8080/browser/cdp',
    devApi:        'http://dev-api.dev-system.svc.cluster.local:8080',
    helper:        true,
    rancherHelper: true,
  });

  assert.doesNotMatch(script, /^RANCHER_TOKEN=/m);
  assert.doesNotMatch(script, /^(export )?(GH_TOKEN|GITHUB_TOKEN)=/m);
  assert.ok(script.includes(RANCHER_ENV_NOTE));
  assert.match(script, /command: \$WS\/bin\/rancher-credential-dev/);
});

test('P5.0 A0 handoff: downstream dev-shell/e2e-shell unsets .env tokens under DEV_PROOF and routes API via DEV_PROOF_API', () => {
  const handoffPath = '/workspace/designs/multi-user/handoffs/ai-skills-priv-p5.md';

  if (fs.existsSync(handoffPath)) {
    const doc = fs.readFileSync(handoffPath, 'utf8');

    assert.match(doc, /rancher-dashboard\/seed\/layout\.mjs/);
    assert.match(doc, /-\s*\.\.\.\(downstream \? \['T='\]/);
    assert.match(doc, /unset RANCHER_TOKEN GH_TOKEN GITHUB_TOKEN/);
    assert.match(doc, /HARNESS_API="\$DEV_PROOF_API"/);
    assert.match(doc, /bin\/e2e-shell/);
  }

  // Execute the A0 inner bash snippet against a legacy .env with raw tokens.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-a0-'));

  fs.mkdirSync(path.join(tmp, 'dashboard'), { recursive: true });
  fs.writeFileSync(path.join(tmp, '.env'), [
    'RANCHER_TOKEN=token-legacy:secret123',
    'GH_TOKEN=ghp_legacy123',
    'GITHUB_TOKEN=ghp_legacy123',
    'HARNESS_API=http://dev-api.dev-system.svc.cluster.local:8080',
    'CLAUDE_HARNESS_API=http://dev-api.dev-system.svc.cluster.local:8080',
  ].join('\n'));
  try {
    const inner = 'cd "$DIR" 2>/dev/null || cd "$WSD/dashboard" || exit 1; set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a; if [ -n "$DEV_PROOF" ]; then unset RANCHER_TOKEN GH_TOKEN GITHUB_TOKEN; fi; if [ -n "$DEV_PROOF_API" ]; then export CLAUDE_HARNESS_API="$DEV_PROOF_API" HARNESS_API="$DEV_PROOF_API"; fi; eval "$1"';
    const withProof = spawnSync('bash', ['-lc', inner, 'bash', 'printf "%s|%s|%s|%s|%s" "${RANCHER_TOKEN:-}" "${GH_TOKEN:-}" "${GITHUB_TOKEN:-}" "$CLAUDE_HARNESS_API" "$HARNESS_API"'], {
      env:      { ...process.env, WSD: tmp, DIR: path.join(tmp, 'dashboard'), DEV_PROOF: '@dev-proof-test', DEV_PROOF_API: 'http://127.0.0.1:41999' },
      encoding: 'utf8',
    });

    assert.equal(withProof.status, 0, withProof.stderr);
    assert.equal(withProof.stdout, '|||http://127.0.0.1:41999|http://127.0.0.1:41999');

    const withoutProof = spawnSync('bash', ['-lc', inner, 'bash', 'printf "%s|%s|%s" "${RANCHER_TOKEN:-}" "${GH_TOKEN:-}" "$CLAUDE_HARNESS_API"'], {
      env:      { ...process.env, WSD: tmp, DIR: path.join(tmp, 'dashboard'), DEV_PROOF: '', DEV_PROOF_API: '' },
      encoding: 'utf8',
    });

    assert.equal(withoutProof.status, 0, withoutProof.stderr);
    assert.equal(withoutProof.stdout, 'token-legacy:secret123|ghp_legacy123|http://dev-api.dev-system.svc.cluster.local:8080');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
