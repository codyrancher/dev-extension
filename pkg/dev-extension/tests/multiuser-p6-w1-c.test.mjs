// Multi-user phase 6 Wave 0+1 (Builder C):
// - P6.0 A0 handoff (`handoffs/ai-skills-priv-p6.md`): `dev-shell` / `e2e-shell` target `DEV_EXEC_POD`,
//   set `umask 002`, forward actor git identity (`GIT_AUTHOR_*` / `GIT_COMMITTER_*`), and stay backwards-compatible
//   with pre-Phase 6 R2 pods.
// - P6.2 `ext-api/credential-service.mjs` (`F19.1`): active `workbench-collaborator` (or admin with reason) gets
//   their own GitHub/Rancher credentials, NEVER the workspace owner's; `workbench-viewer`, stock roles, and
//   removed members get `403` on `redeem`, `git`, `gh`, `whoami`, and `rancher` (even in `report` mode).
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
  credentialService, credRoleAllowed, CRED_COLLABORATOR_ROLE, CRED_VIEWER_ROLE,
  CRED_GIT_PATH, CRED_GH_PATH, CRED_WHOAMI_PATH, CRED_RANCHER_PATH, CRED_REDEEM_PATH,
} from '../ext-api/credential-service.mjs';
import { callerAuth, CALLER_AUTH_AUDIENCE } from '../ext-api/caller-auth.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import {
  proofMint, proofKeyParse, proofKeyMake, PROOF_HEADER,
} from '../workspace-proof.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

const ALICE = 'local---user-alice1';
const BOB = 'local---user-bob22';
const VIEWER = 'local---user-view33';
const ADMIN = 'local---user-admin44';
const TOKENLESS = 'local---user-notok55';

const GITHUB = {
  [ALICE]: 'FAKE-github-token-alice',
  [BOB]:   'FAKE-github-token-bob',
  [ADMIN]: 'FAKE-github-token-admin',
};
const RANCHER = {
  [ALICE]: 'token-fakea:aaaa1111bbbb2222',
  [BOB]:   'token-fakeb:cccc3333dddd4444',
  [ADMIN]: 'token-faked:eeee5555ffff6666',
};
const KEYS = proofKeyParse({ current: proofKeyMake(crypto) });
const account = (namespace) => `system:serviceaccount:${ namespace }:dev-workspace`;
const REVIEWS = {
  'sa-ws': { authenticated: true, user: { username: account('dev-lte-alice') }, audiences: [CALLER_AUTH_AUDIENCE] },
};
const INSTALLATIONS = {
  'lte-alice': { metadata: { name: 'lte-alice', labels: { 'dev.rancher.io/owner': ALICE } }, spec: { namespace: 'dev-lte-alice' } },
};
const GIT_ASK = 'protocol=https\nhost=github.com\n\n';

/** Fixture generator mirroring the A0 `rancher-dashboard/seed/layout.mjs` patch for `bin/dev-shell` and `bin/e2e-shell`. */
function renderA0DevShell(projectName) {
  return [
    '#!/bin/sh',
    `NS="dev-${ projectName }"`,
    `WS="/workspaces/${ projectName }"`,
    'DIR="${DEV_DIR:-$WS/dashboard}"',
    'KARGS="${KARGS:-}"',
    `P=$(curl -fsS -m 5 -X POST -H 'content-type: application/json' -d "{\\"origin\\":\\"dev-shell\\",\\"conversation\\":\\"\${MC_SESSION:-}\\"}" "\${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc:8080}/workspaces/${ projectName }/proofs" 2>/dev/null || true)`,
    'T=$(printf \'%s\' "$P" | sed -n \'s/.*"ticket":"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')',
    'EP=$(printf \'%s\' "$P" | sed -n \'s/.*"execPod":"\\([a-z0-9][a-z0-9-]*\\)".*/\\1/p\')',
    '[ -n "$EP" ] && DEV_EXEC_POD="$EP"',
    'GN=$(printf \'%s\' "$P" | sed -n \'s/.*"gitName":"\\([^"\\\\]*\\)".*/\\1/p\')',
    'GE=$(printf \'%s\' "$P" | sed -n \'s/.*"gitEmail":"\\([^"\\\\]*\\)".*/\\1/p\')',
    '[ -n "$GN" ] && GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$GN}" && GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$GN}"',
    '[ -n "$GE" ] && GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$GE}" && GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-$GE}"',
    'exec kubectl $KARGS exec -i -n "$NS" "deploy/${DEV_EXEC_POD:-$NS}" -c workspace -- \\',
    '  /bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 --regid=1000 --init-groups "$@"; fi; exec "$@"\' sh \\',
    '  /usr/bin/env HOME="$WS/.home" WSD="$WS" DIR="$DIR" DEV_TICKET="$T" DEV_GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-}" DEV_GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-}" DEV_GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-}" DEV_GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-}" \\',
    '  /bin/sh -c \'if [ -n "$DEV_TICKET" ] && [ -x /seed/dev-proof ] && command -v python3 >/dev/null 2>&1; then exec /seed/dev-proof run -- "$@"; fi; unset DEV_TICKET; exec "$@"\' sh \\',
    '  /bin/bash -lc \'umask 002; cd "$DIR" 2>/dev/null || cd "$WSD/dashboard" || exit 1; PATH="$WSD/bin:$WSD/.home/.local/bin:$PATH"; set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a; if [ -n "$DEV_PROOF" ]; then unset RANCHER_TOKEN GH_TOKEN GITHUB_TOKEN; fi; if [ -n "$DEV_PROOF_API" ]; then export CLAUDE_HARNESS_API="$DEV_PROOF_API" HARNESS_API="$DEV_PROOF_API"; fi; [ -n "$DEV_GIT_AUTHOR_NAME" ] && export GIT_AUTHOR_NAME="$DEV_GIT_AUTHOR_NAME"; [ -n "$DEV_GIT_AUTHOR_EMAIL" ] && export GIT_AUTHOR_EMAIL="$DEV_GIT_AUTHOR_EMAIL"; [ -n "$DEV_GIT_COMMITTER_NAME" ] && export GIT_COMMITTER_NAME="$DEV_GIT_COMMITTER_NAME"; [ -n "$DEV_GIT_COMMITTER_EMAIL" ] && export GIT_COMMITTER_EMAIL="$DEV_GIT_COMMITTER_EMAIL"; unset DEV_GIT_AUTHOR_NAME DEV_GIT_AUTHOR_EMAIL DEV_GIT_COMMITTER_NAME DEV_GIT_COMMITTER_EMAIL; if [ "$#" -gt 1 ]; then exec "$@"; fi; case "$1" in *RANCHER_TOKEN*) [ -n "$DEV_PROOF" ] && DEV_T=$("$WSD/bin/rancher-credential-dev" token 2>/dev/null) && [ -n "$DEV_T" ] && RANCHER_TOKEN=$DEV_T; unset DEV_T; export -n RANCHER_TOKEN 2>/dev/null ;; esac; eval "$1"\' bash "$@"',
    '',
  ].join('\n');
}

function renderA0E2eShell(projectName) {
  return [
    '#!/bin/sh',
    `NS="dev-${ projectName }"`,
    `WS="/workspaces/${ projectName }"`,
    'DIR="${DEV_DIR:-$WS/dashboard}"',
    'KARGS="${KARGS:-}"',
    `P=$(curl -fsS -m 5 -X POST -H 'content-type: application/json' -d "{\\"origin\\":\\"dev-shell\\",\\"conversation\\":\\"\${MC_SESSION:-}\\"}" "\${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc:8080}/workspaces/${ projectName }/proofs" 2>/dev/null || true)`,
    'T=$(printf \'%s\' "$P" | sed -n \'s/.*"ticket":"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')',
    'GN=$(printf \'%s\' "$P" | sed -n \'s/.*"gitName":"\\([^"\\\\]*\\)".*/\\1/p\')',
    'GE=$(printf \'%s\' "$P" | sed -n \'s/.*"gitEmail":"\\([^"\\\\]*\\)".*/\\1/p\')',
    '[ -n "$GN" ] && GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-$GN}" && GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$GN}"',
    '[ -n "$GE" ] && GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-$GE}" && GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-$GE}"',
    'exec kubectl $KARGS exec -i -n "$NS" "deploy/$NS" -c e2e -- \\',
    '  /bin/sh -c \'if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=1000 --regid=1000 --clear-groups "$@"; fi; exec "$@"\' sh \\',
    '  /usr/bin/env HOME="$WS/.home" WSD="$WS" DIR="$DIR" DISPLAY=:99 DEV_TICKET="$T" DEV_GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-}" DEV_GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-}" DEV_GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-}" DEV_GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-}" \\',
    '  /bin/sh -c \'if [ -n "$DEV_TICKET" ] && [ -x /seed/dev-proof ] && command -v python3 >/dev/null 2>&1; then exec /seed/dev-proof run -- "$@"; fi; unset DEV_TICKET; exec "$@"\' sh \\',
    '  /bin/bash -lc \'umask 002; cd "$DIR" 2>/dev/null || cd "$WSD/dashboard" || exit 1; PATH="$WSD/bin:$WSD/.home/.local/bin:$PATH"; set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a; if [ -n "$DEV_PROOF" ]; then unset RANCHER_TOKEN GH_TOKEN GITHUB_TOKEN; fi; if [ -n "$DEV_PROOF_API" ]; then export CLAUDE_HARNESS_API="$DEV_PROOF_API" HARNESS_API="$DEV_PROOF_API"; fi; [ -n "$DEV_GIT_AUTHOR_NAME" ] && export GIT_AUTHOR_NAME="$DEV_GIT_AUTHOR_NAME"; [ -n "$DEV_GIT_AUTHOR_EMAIL" ] && export GIT_AUTHOR_EMAIL="$DEV_GIT_AUTHOR_EMAIL"; [ -n "$DEV_GIT_COMMITTER_NAME" ] && export GIT_COMMITTER_NAME="$DEV_GIT_COMMITTER_NAME"; [ -n "$DEV_GIT_COMMITTER_EMAIL" ] && export GIT_COMMITTER_EMAIL="$DEV_GIT_COMMITTER_EMAIL"; unset DEV_GIT_AUTHOR_NAME DEV_GIT_AUTHOR_EMAIL DEV_GIT_COMMITTER_NAME DEV_GIT_COMMITTER_EMAIL; export CYPRESS_CACHE_FOLDER="${CYPRESS_CACHE_FOLDER:-/workspaces/.shared/cypress}"; if [ "$#" -gt 1 ]; then exec "$@"; else eval "$1"; fi\' bash "$@"',
    '',
  ].join('\n');
}

async function startExtApi(t, { mode = 'enforce', roles = new Map() } = {}) {
  const credentials = credentialService({
    installation: async(name) => INSTALLATIONS[name] || null,
    token:        async(person) => GITHUB[person] || '',
    viewer:       async(person) => `${ person.split('-').pop() }-gh`,
    rancherToken: async(person) => RANCHER[person] || '',
    proofKeys:    () => KEYS,
    crypto,
    githubProof:  () => mode,
    memberRole:   async(where, person) => roles.get(person) ?? 'none',
  });
  const srv = http.createServer(extHttpHandler({
    service:     { tokens: () => [...Object.values(GITHUB), ...Object.values(RANCHER)], heard() {} },
    jira:        null,
    confluence:  null,
    connections: null,
    credentials,
    auth:        callerAuth({ review: async(token) => REVIEWS[token] || { authenticated: false }, hash: sha }),
    calls:       callCounter(),
    asking:      new AsyncLocalStorage(),
    openapi:     EXT_OPENAPI,
    log:         () => {},
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const url = `http://127.0.0.1:${ srv.address().port }`;
  const ask = async(route, { proof, body } = {}) => {
    const res = await fetch(`${ url }${ route }`, {
      method:  body === undefined ? 'GET' : 'POST',
      body,
      headers: { authorization: 'Bearer sa-ws', ...(proof ? { [PROOF_HEADER]: proof } : {}) },
    });

    return { status: res.status, text: await res.text() };
  };
  const mintTicket = (person) => proofMint({
    crypto, keys: KEYS, workspace: 'lte-alice', person, origin: 'dev-shell',
  }).ticket;
  const session = async(person) => {
    const redeemed = await ask(CRED_REDEEM_PATH, { body: mintTicket(person) });

    assert.equal(redeemed.status, 200, `redeem for ${ person } failed: ${ redeemed.text }`);

    return redeemed.text.trim();
  };

  return {
    ask, mintTicket, session, credentials,
  };
}

// ── P6.0 A0 handoff & layout.mjs fixture ───────────────────────────────────────────────────────

test('P6.0 A0 handoff doc and layout.mjs fixture: valid sh syntax, DEV_EXEC_POD, umask 002, and actor git identity', async(t) => {
  const handoffPath = '/workspace/designs/multi-user/handoffs/ai-skills-priv-p6.md';

  if (fs.existsSync(handoffPath)) {
    const doc = fs.readFileSync(handoffPath, 'utf8');

    assert.match(doc, /rancher-dashboard\/seed\/layout\.mjs/);
    assert.match(doc, /deploy\/\$\{DEV_EXEC_POD:-\$NS\}/);
    assert.match(doc, /umask 002/);
    assert.match(doc, /GIT_AUTHOR_NAME/);
    assert.match(doc, /GIT_AUTHOR_EMAIL/);
    assert.match(doc, /GIT_COMMITTER_NAME/);
    assert.match(doc, /GIT_COMMITTER_EMAIL/);
    assert.match(doc, /bin\/dev-shell/);
    assert.match(doc, /bin\/e2e-shell/);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-a0-'));

  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const wsDir = path.join(tmp, 'ws');
  const dashDir = path.join(wsDir, 'dashboard');
  const stubBin = path.join(tmp, 'stub-bin');

  fs.mkdirSync(dashDir, { recursive: true });
  fs.mkdirSync(stubBin, { recursive: true });
  fs.writeFileSync(path.join(wsDir, '.env'), 'DUMMY_ENV=1\n');

  const devShellPath = path.join(tmp, 'dev-shell');
  const e2eShellPath = path.join(tmp, 'e2e-shell');

  fs.writeFileSync(devShellPath, renderA0DevShell('lte-alice').replace('WS="/workspaces/lte-alice"', `WS="${ wsDir }"`), { mode: 0o755 });
  fs.writeFileSync(e2eShellPath, renderA0E2eShell('lte-alice').replace('WS="/workspaces/lte-alice"', `WS="${ wsDir }"`), { mode: 0o755 });

  // Both generated scripts pass POSIX sh syntax check.
  for (const scriptPath of [devShellPath, e2eShellPath]) {
    const syntax = spawnSync('sh', ['-n', scriptPath], { encoding: 'utf8' });

    assert.equal(syntax.status, 0, `${ scriptPath } syntax error: ${ syntax.stderr }`);
  }

  // Stub kubectl records the target deployment and executes the inner command locally.
  const targetLog = path.join(tmp, 'target.txt');
  const stubKubectl = path.join(stubBin, 'kubectl');

  fs.writeFileSync(stubKubectl, [
    '#!/bin/sh',
    `printf '%s' "$5" > "${ targetLog }"`,
    'while [ "$#" -gt 0 ]; do',
    '  if [ "$1" = "--" ]; then shift; break; fi',
    '  shift',
    'done',
    'exec "$@"',
    '',
  ].join('\n'), { mode: 0o755 });

  // Local mock dev-api /workspaces/lte-alice/proofs returning configurable JSON.
  let proofReply = {};
  const api = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(proofReply));
  });

  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => api.close(resolve)));
  const apiUrl = `http://127.0.0.1:${ api.address().port }`;

  const runDevShell = (cmd, extraEnv = {}) => new Promise((resolve, reject) => {
    const child = spawn('sh', [devShellPath, cmd], {
      env: {
        PATH:               `${ stubBin }:${ process.env.PATH }`,
        CLAUDE_HARNESS_API: apiUrl,
        DEV_DIR:            dashDir,
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });

  // 1. Collaborator on Phase 6 R1: proof returns execPod + gitName/gitEmail.
  proofReply = {
    ticket:   't1.fake.ticket',
    execPod:  'lte-alice-u-deadbeef',
    gitName:  'Bo Collaborator',
    gitEmail: 'bo@example.invalid',
  };
  const collabFile = path.join(dashDir, 'collab-write.txt');
  const collab = await runDevShell(`touch "${ collabFile }"; printf '%s|%s|%s|%s|%s' "$(umask)" "$GIT_AUTHOR_NAME" "$GIT_AUTHOR_EMAIL" "$GIT_COMMITTER_NAME" "$GIT_COMMITTER_EMAIL"`);

  assert.equal(collab.status, 0, collab.stderr);
  assert.equal(fs.readFileSync(targetLog, 'utf8'), 'deploy/lte-alice-u-deadbeef', 'targets collaborator exec Deployment');
  assert.equal(collab.stdout, '0002|Bo Collaborator|bo@example.invalid|Bo Collaborator|bo@example.invalid');
  assert.equal(fs.statSync(collabFile).mode & 0o020, 0o020, 'umask 002 creates group-writable files (S20)');

  // 2. Pre-Phase 6 R2 backwards-compatibility: proof returns ticket only (no execPod, no gitName/gitEmail).
  proofReply = { ticket: 't1.legacy.ticket' };
  const legacy = await runDevShell('printf \'%s|%s|%s|%s|%s\' "$(umask)" "${GIT_AUTHOR_NAME+set}" "${GIT_AUTHOR_EMAIL+set}" "${GIT_COMMITTER_NAME+set}" "${GIT_COMMITTER_EMAIL+set}"');

  assert.equal(legacy.status, 0, legacy.stderr);
  assert.equal(fs.readFileSync(targetLog, 'utf8'), 'deploy/dev-lte-alice', 'falls back to deploy/$NS when DEV_EXEC_POD is unset');
  assert.equal(legacy.stdout, '0002||||', 'leaves GIT_* unset instead of exporting empty strings');

  // 3. Explicit DEV_EXEC_POD and GIT_AUTHOR_NAME env override when proof omits them.
  proofReply = { ticket: 't1.override.ticket' };
  const override = await runDevShell('printf \'%s|%s\' "${GIT_AUTHOR_NAME:-}" "${GIT_COMMITTER_NAME:-}"', {
    DEV_EXEC_POD:    'lte-alice-u-env12345',
    GIT_AUTHOR_NAME: 'Env Actor',
  });

  assert.equal(override.status, 0, override.stderr);
  assert.equal(fs.readFileSync(targetLog, 'utf8'), 'deploy/lte-alice-u-env12345');
  assert.equal(override.stdout, 'Env Actor|');
});

// ── P6.2 ext-api F19.1 active-collaborator proof enforcement ───────────────────────────────────

test('P6.2 F19.1: credRoleAllowed allows active workbench-collaborator and admin-with-reason, refuses viewer/stock/removed', () => {
  assert.deepEqual(credRoleAllowed('collaborator'), { allowed: true, role: 'collaborator' });
  assert.deepEqual(credRoleAllowed(CRED_COLLABORATOR_ROLE), { allowed: true, role: 'collaborator' });
  assert.deepEqual(credRoleAllowed({ role: CRED_COLLABORATOR_ROLE }), { allowed: true, role: 'collaborator' });
  assert.deepEqual(credRoleAllowed({ role: 'admin', reason: 'investigating incident #42' }), { allowed: true, role: 'admin' });

  // Viewer is explicitly refused.
  assert.deepEqual(credRoleAllowed('viewer'), { allowed: false, viewer: true });
  assert.deepEqual(credRoleAllowed(CRED_VIEWER_ROLE), { allowed: false, viewer: true });
  assert.deepEqual(credRoleAllowed({ role: CRED_VIEWER_ROLE }), { allowed: false, viewer: true });

  // Admin without reason, stock roles, and removed/unknown roles are refused.
  for (const denied of ['admin', { role: 'admin', reason: '' }, { role: 'admin', reason: '   ' }, 'stock-member', 'stock-owner', 'stock-readonly', 'project-member', 'none', '', null, undefined]) {
    assert.deepEqual(credRoleAllowed(denied), { allowed: false, viewer: false }, `expected denied for ${ JSON.stringify(denied) }`);
  }
});

test('P6.2 F19.1: active collaborator gets own GitHub and Rancher credentials, NEVER the workspace owner\'s', async(t) => {
  const roles = new Map([
    [BOB, CRED_COLLABORATOR_ROLE],
    [TOKENLESS, CRED_COLLABORATOR_ROLE],
    [ADMIN, { role: 'admin', reason: 'emergency-triage' }],
  ]);
  const at = await startExtApi(t, { mode: 'enforce', roles });

  // Active collaborator BOB gets BOB's own credentials on all four routes.
  const bobSession = await at.session(BOB);
  const gitRes = await at.ask(CRED_GIT_PATH, { body: GIT_ASK, proof: bobSession });

  assert.equal(gitRes.status, 200);
  assert.equal(gitRes.text, `protocol=https\nhost=github.com\nusername=bob22-gh\npassword=${ GITHUB[BOB] }\n`);
  assert.ok(!gitRes.text.includes(GITHUB[ALICE]), 'never serves owner GitHub token to collaborator');

  const ghRes = await at.ask(CRED_GH_PATH, { proof: bobSession });

  assert.equal(ghRes.status, 200);
  assert.equal(ghRes.text, `${ GITHUB[BOB] }\n`);

  const rancherRes = await at.ask(CRED_RANCHER_PATH, { proof: bobSession });

  assert.equal(rancherRes.status, 200);
  assert.equal(rancherRes.text, `${ RANCHER[BOB] }\n`);
  assert.ok(!rancherRes.text.includes(RANCHER[ALICE]), 'never serves owner Rancher token to collaborator');

  const whoamiRes = await at.ask(CRED_WHOAMI_PATH, { proof: bobSession });

  assert.equal(whoamiRes.status, 200);
  assert.deepEqual(JSON.parse(whoamiRes.text), {
    workspace: 'lte-alice', owner: ALICE, actor: BOB, login: 'bob22-gh', hasToken: true, proof: 'dev-shell',
  });

  // Collaborator with no saved credentials gets 404 naming themselves, NEVER owner's tokens.
  const noTokSession = await at.session(TOKENLESS);

  for (const [route, body] of [[CRED_GIT_PATH, GIT_ASK], [CRED_GH_PATH], [CRED_RANCHER_PATH]]) {
    const res = await at.ask(route, { body, proof: noTokSession });

    assert.equal(res.status, 404, `${ route } for tokenless collaborator must be 404`);
    assert.ok(!res.text.includes(GITHUB[ALICE]) && !res.text.includes(RANCHER[ALICE]));
  }

  // Admin with reason gets admin's own credentials (never owner's).
  const adminSession = await at.session(ADMIN);

  assert.equal((await at.ask(CRED_GH_PATH, { proof: adminSession })).text, `${ GITHUB[ADMIN] }\n`);
  assert.equal((await at.ask(CRED_RANCHER_PATH, { proof: adminSession })).text, `${ RANCHER[ADMIN] }\n`);
});

test('P6.2 F19.1: viewer, stock member, admin without reason, and removed collaborator get 403 and zero tokens', async(t) => {
  const roles = new Map([
    [BOB, CRED_COLLABORATOR_ROLE],
    [VIEWER, CRED_VIEWER_ROLE],
    [ADMIN, { role: 'admin', reason: '' }],
  ]);
  const at = await startExtApi(t, { mode: 'enforce', roles });

  // Viewer cannot redeem a ticket.
  const viewerRedeem = await at.ask(CRED_REDEEM_PATH, { body: at.mintTicket(VIEWER) });

  assert.equal(viewerRedeem.status, 403);
  assert.match(JSON.parse(viewerRedeem.text).error, /viewer/i);

  // Admin without reason cannot redeem a ticket.
  assert.equal((await at.ask(CRED_REDEEM_PATH, { body: at.mintTicket(ADMIN) })).status, 403);

  // BOB starts as an active collaborator and redeems a valid session.
  const bobSession = await at.session(BOB);

  assert.equal((await at.ask(CRED_GH_PATH, { proof: bobSession })).status, 200);

  // Downgrade BOB to workbench-viewer -> existing session immediately gets 403 on all four routes.
  roles.set(BOB, CRED_VIEWER_ROLE);
  for (const [route, body] of [[CRED_GIT_PATH, GIT_ASK], [CRED_GH_PATH], [CRED_WHOAMI_PATH], [CRED_RANCHER_PATH]]) {
    const res = await at.ask(route, { body, proof: bobSession });

    assert.equal(res.status, 403, `downgraded viewer on ${ route } must be 403`);
    assert.ok(!res.text.includes(GITHUB[ALICE]) && !res.text.includes(GITHUB[BOB]));
    assert.ok(!res.text.includes(RANCHER[ALICE]) && !res.text.includes(RANCHER[BOB]));
  }

  // Remove BOB completely -> existing session still gets 403 on all four routes.
  roles.delete(BOB);
  for (const [route, body] of [[CRED_GIT_PATH, GIT_ASK], [CRED_GH_PATH], [CRED_WHOAMI_PATH], [CRED_RANCHER_PATH]]) {
    const res = await at.ask(route, { body, proof: bobSession });

    assert.equal(res.status, 403, `removed collaborator on ${ route } must be 403`);
    assert.ok(!res.text.includes(GITHUB[ALICE]) && !res.text.includes(GITHUB[BOB]));
  }

  // Stock member role grants zero access.
  roles.set(BOB, 'stock-member');
  assert.equal((await at.ask(CRED_GH_PATH, { proof: bobSession })).status, 403);
});

test('P6.2 F19.1: even in report mode, a refused non-owner proof NEVER falls back to the workspace owner', async(t) => {
  const roles = new Map([[BOB, CRED_COLLABORATOR_ROLE]]);
  const at = await startExtApi(t, { mode: 'report', roles });
  const bobSession = await at.session(BOB);

  // Revoke BOB while server is in report mode.
  roles.set(BOB, CRED_VIEWER_ROLE);
  for (const [route, body] of [[CRED_GIT_PATH, GIT_ASK], [CRED_GH_PATH], [CRED_WHOAMI_PATH], [CRED_RANCHER_PATH]]) {
    const res = await at.ask(route, { body, proof: bobSession });

    assert.equal(res.status, 403, `report mode must still refuse non-owner viewer on ${ route }`);
    assert.ok(!res.text.includes(GITHUB[ALICE]), 'must never leak owner GitHub token in report mode');
    assert.ok(!res.text.includes(RANCHER[ALICE]), 'must never leak owner Rancher token in report mode');
  }
});

test('P6.2: ext-api.generated.ts is in sync with active-collaborator enforcement', () => {
  const gen = read('ext-api.generated.ts');

  assert.ok(gen.includes('credRoleAllowed'));
  assert.ok(gen.includes('workbench-collaborator'));
  assert.ok(gen.includes('memberRoleOf'));
});
