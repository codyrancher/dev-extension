// Step B3 of the data-model refactor: a workspace's git and gh get GitHub's token from
// external-services-api when they need it, rather than from a token written into the workspace
// (agents/docs/data-model/refactor-plan.md, step B).
//
// What is pinned here:
//   - who is let in: a workspace's own account (`dev-workspace` in `dev-<name>`) as that workspace,
//     beside dev-api's; the agent pod's account, a token for another audience and any other account
//     are not;
//   - the credential routes over HTTP, run whole - the gate, the handler, the credential service and
//     the GitHub service's token cache - for allowed and refused callers: git's protocol, gh's token,
//     whoami, and a workspace's account kept to those routes and dev-api kept off them;
//   - the owner mapping: the Installation's owner, the standing owner for one without, and the
//     Installations that are refused (gone, going, another namespace, unreadable);
//   - no token in any log, error, report or other answer;
//   - provisioning: a new workspace gets the helper, the gh wrapper and no token anywhere, and an
//     existing one gets exactly the scripts it got before B3, byte for byte; dev-api's prepare,
//     choice and label; the agent pod's ready check;
//   - the helper itself, written by the provisioning script and run by real git against a fake
//     apiserver and the real service: git's protocol in and out, `store` and `erase` keeping
//     nothing, another host left alone, and gh through its wrapper;
//   - the install, the version, and both size budgets.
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
  callerAuth, callerAuthWorkspace, CALLER_AUTH_AUDIENCE, CALLER_AUTH_ALLOWED, CALLER_AUTH_WORKSPACE_ACCOUNT,
} from '../ext-api/caller-auth.mjs';
import {
  credentialService, credParse, credIsGithub, CRED_GIT_PATH, CRED_GH_PATH, CRED_WHOAMI_PATH, CRED_ANY_USER,
} from '../ext-api/credential-service.mjs';
import { githubService } from '../ext-api/github-service.mjs';
import { extHttpHandler, extHttpRoutes, EXT_HTTP_VERSION } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { callCounter } from '../call-counter.mjs';
import { extApiObjects, EXT_API_NAME, EXT_API_INSTALLATIONS } from '../ext-api-install.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { identityOf } from '../workspace-identity.mjs';
import { EXT_SERVICES_URL, EXT_SERVICES_VERSION, EXT_SERVICES_SINCE } from '../dev-api/external-services.mjs';
import {
  environmentScript, checkoutScript, toolsCheckScript, toolsScript, toolsMissing, nodeScript, rootScript, GH_VERSION, JQ_VERSION, SHARED_TOOLS, RANCHER_ENV_NOTE,
} from '../workspace-provision.mjs';
import {
  credentialScript, credentialHelperSource, ghWrapperSource, credentialHelperWanted, CREDENTIAL_HELPER_LABEL, CREDENTIAL_HELPER_VALUE, CREDENTIAL_HELPER_NAME,
} from '../workspace-credential.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const extServer = read('ext-api/server.mjs');

/** One top-level function of a source, from its first line to the `}` that closes it. */
function slice(head, source = server) {
  const start = source.indexOf(head);

  assert.ok(start >= 0, `the source has ${ head }`);

  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}

function built(stubs, code, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

const shipped = (file, name) => {
  const text = read(file);
  const line = text.split('\n').find((l) => l.startsWith(`export const ${ name } = `));

  return JSON.parse(line.slice(`export const ${ name } = `.length).replace(/;\s*$/, ''));
};

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const b64 = (s) => Buffer.from(s).toString('base64');

/** A command run without blocking this process, which serves the fakes the command calls. */
function run(cmd, args, { input = '', env = {}, cwd } = {}) {
  return new Promise((resolve, reject) => {
    // Without the proof a dev-shell command carries (multi-user phase 1): with it, the helper asks that command's broker.
    const outer = { ...process.env };

    delete outer.DEV_PROOF;
    delete outer.DEV_PROOF_API;
    const child = spawn(cmd, args, { cwd, env: { ...outer, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];

    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    // A child that exits before reading its input (`git config`, say) closes the pipe, and writing to
    // a closed pipe raises EPIPE on the stream; under a loaded machine that lost the race and failed
    // the test. The exit code and output are what is asserted, so the write's error is not news.
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// ── The people, their tokens, and their workspaces ──────────────────────────────────────────────
//
// Each token is spelled so it can be searched for and never needs printing: a test says whose token
// a thing carried by name.

const TOKENS = { alice: 'ghp_alice_B3_DO_NOT_PRINT_01', bob: 'ghp_bob_B3_DO_NOT_PRINT_0002' };
const ALL_TOKENS = Object.values(TOKENS);
const LOGINS = { [TOKENS.alice]: 'alice-gh', [TOKENS.bob]: 'bob-gh' };
const stores = (names = ['alice', 'bob']) => ({ items: names.map((n) => ({ metadata: { name: `dev-secrets-${ n }` }, data: { GH_TOKEN: b64(TOKENS[n]) } })) });
/** One person's store, read by name, as ext-api's server.mjs reads it since multi-user phase 2 (person-store.mjs). */
const storeOf = (names) => async(owner) => stores(names).items.find((s) => s.metadata.name === `dev-secrets-${ owner }`) || null;
const account = (namespace, name = 'dev-workspace') => `system:serviceaccount:${ namespace }:${ name }`;
const DEV_API = 'system:serviceaccount:dev-system:dev-api';
const INSTALLATIONS = {
  'lte-alice':     { metadata: { labels: { 'dev.rancher.io/owner': 'alice', [CREDENTIAL_HELPER_LABEL]: CREDENTIAL_HELPER_VALUE } }, spec: { namespace: 'dev-lte-alice' } },
  'lte-bob':       { metadata: { labels: { 'dev.rancher.io/owner': 'bob' } }, spec: { namespace: 'dev-lte-bob' } },
  'issue-7':       { metadata: { labels: {} }, spec: { namespace: 'dev-issue-7' } },
  'lte-going':     { metadata: { labels: { 'dev.rancher.io/owner': 'alice' }, deletionTimestamp: '2026-11-14T00:00:00Z' }, spec: { namespace: 'dev-lte-going' } },
  'lte-elsewhere': { metadata: { labels: { 'dev.rancher.io/owner': 'alice' } }, spec: { namespace: 'dev-somewhere-else' } },
  'lte-odd-owner': { metadata: { labels: { 'dev.rancher.io/owner': 'Not A Name!' } }, spec: { namespace: 'dev-lte-odd-owner' } },
};

/** GitHub: `/user` says whose a token is, and `/echo` says the token back, to prove the guard. */
function fakeGithub() {
  const calls = [];

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const auth = String(init.headers?.authorization || '').replace(/^Bearer /, '');

    calls.push({ path: u.pathname, who: Object.keys(TOKENS).find((n) => TOKENS[n] === auth) || 'none' });
    if (u.pathname === '/user') {
      return new Response(JSON.stringify({ login: LOGINS[auth] || '' }), { status: LOGINS[auth] ? 200 : 401 });
    }
    if (u.pathname === '/echo') {
      return new Response(JSON.stringify({ said: auth }), { status: 200 });
    }

    return new Response('{}', { status: 404 });
  }

  return { fetch, calls };
}

/**
 * external-services-api as server.mjs wires it, on a port: the real gate over a fake TokenReview,
 * the real GitHub service over a fake GitHub and fake stores, the real credential service over fake
 * Installations. `reviews` maps a bearer token to what the apiserver would say of it.
 */
async function serviceOn({ reviews, names = ['alice', 'bob'], installations = INSTALLATIONS, logs = [] }) {
  const asking = new AsyncLocalStorage();
  const github = fakeGithub();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-store-'));
  const service = githubService({
    fetch: github.fetch, store: storeOf(names), asking: () => asking.getStore() || {}, fs, path, dir,
  });
  const installationReads = [];
  const credentials = credentialService({
    installation: async(name) => {
      installationReads.push(name);
      if (name === 'lte-unreadable') {
        throw Object.assign(new Error('403 from /apis/appsplus.io/v1alpha1/appinstances/lte-unreadable'), { status: 403 });
      }

      return installations[name] || null;
    },
    token:  (owner) => service.token(owner),
    viewer: (owner) => asking.run({ owner }, () => service.viewer()),
  });
  const auth = callerAuth({
    review: async(token) => reviews(token),
    hash:   (token) => sha(token),
  });
  const srv = http.createServer(extHttpHandler({
    service, jira: null, confluence: null, credentials, auth, calls: callCounter(), asking, openapi: EXT_OPENAPI, log: (line) => logs.push(line),
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return {
    url:   `http://127.0.0.1:${ srv.address().port }`,
    service,
    credentials,
    auth,
    github,
    installationReads,
    logs,
    close: () => new Promise((resolve) => {
      srv.close(resolve);
      fs.rmSync(dir, { recursive: true, force: true });
    }),
  };
}

/** The apiserver's word on the test's bearer tokens: each a workspace's account, dev-api's, or something else. */
const REVIEWS = {
  'ws-alice':     { authenticated: true, user: { username: account('dev-lte-alice') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-bob':       { authenticated: true, user: { username: account('dev-lte-bob') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-issue':     { authenticated: true, user: { username: account('dev-issue-7') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-gone':      { authenticated: true, user: { username: account('dev-lte-gone') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-going':     { authenticated: true, user: { username: account('dev-lte-going') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-elsewhere': { authenticated: true, user: { username: account('dev-lte-elsewhere') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-unread':    { authenticated: true, user: { username: account('dev-lte-unreadable') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-odd':       { authenticated: true, user: { username: account('dev-lte-odd-owner') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-apiserver': { authenticated: true, user: { username: account('dev-lte-alice') }, audiences: ['https://kubernetes.default.svc.cluster.local'] },
  dev:            { authenticated: true, user: { username: DEV_API }, audiences: [CALLER_AUTH_AUDIENCE] },
  agent:          { authenticated: true, user: { username: account('dev-agents', 'agent') }, audiences: [CALLER_AUTH_AUDIENCE] },
  'ws-default':   { authenticated: true, user: { username: account('dev-lte-alice', 'default') }, audiences: [CALLER_AUTH_AUDIENCE] },
};
const reviewOf = (token) => REVIEWS[token] || { authenticated: false };

/** git's request for github.com, and git's answer parsed back. */
const GIT_ASK = 'protocol=https\nhost=github.com\n\n';
const gitAnswer = (text) => credParse(text);

// ── Who is let in ───────────────────────────────────────────────────────────────────────────────

test('a workspace\'s own account names its workspace; every other account, and the namespaces that are not workspaces, name none', () => {
  assert.equal(CALLER_AUTH_WORKSPACE_ACCOUNT, 'dev-workspace');
  assert.equal(callerAuthWorkspace(account('dev-lte-pr-19838')), 'lte-pr-19838');
  assert.equal(callerAuthWorkspace(account('dev-issue-7')), 'issue-7');
  assert.equal(callerAuthWorkspace(account('dev-lte-alice', 'default')), '', 'another account in the namespace');
  assert.equal(callerAuthWorkspace(account('dev-system')), '', 'this service\'s own namespace');
  assert.equal(callerAuthWorkspace(account('dev-agents')), '', 'the agent pod\'s namespace');
  assert.equal(callerAuthWorkspace(account('dev-agents', 'agent')), '', 'the agent pod\'s account');
  assert.equal(callerAuthWorkspace(DEV_API), '');
  assert.equal(callerAuthWorkspace(account('kube-system')), '', 'not a workspace namespace');
  assert.equal(callerAuthWorkspace('system:serviceaccount:dev-x:dev-workspace:extra'), '');
  assert.equal(callerAuthWorkspace('alice'), '', 'a person');
  assert.deepEqual(CALLER_AUTH_ALLOWED, [DEV_API], 'the allowlist is still dev-api\'s alone');
});

test('the gate: a workspace\'s account is let in as its workspace, dev-api as before, and the agent pod, another account or another audience are not', async() => {
  const auth = callerAuth({ review: async(token) => reviewOf(token), hash: sha });

  assert.deepEqual(await auth.check('Bearer ws-alice'), { ok: true, user: account('dev-lte-alice'), workspace: 'lte-alice' });
  assert.deepEqual(await auth.check('Bearer dev'), { ok: true, user: DEV_API }, 'dev-api\'s answer has no workspace in it');
  assert.equal((await auth.check('Bearer agent')).status, 403, 'the agent pod');
  assert.equal((await auth.check('Bearer ws-default')).status, 403, 'another account in a workspace\'s namespace');
  assert.equal((await auth.check('Bearer ws-apiserver')).status, 401, 'a workspace\'s apiserver token is not a token for this service');
  assert.equal((await auth.check('Bearer forged')).status, 401);
  assert.deepEqual(await auth.check('Bearer ws-alice'), { ok: true, user: account('dev-lte-alice'), workspace: 'lte-alice' }, 'held, and still the workspace');
  const report = auth.report();

  assert.equal(report.workspaces, 2);
  assert.equal(report.workspaceAccounts, 'system:serviceaccount:dev-<workspace>:dev-workspace');
  assert.ok(!JSON.stringify(report).includes('Bearer'));
});

// ── The credential routes, over HTTP ────────────────────────────────────────────────────────────

test('over HTTP: each workspace is answered with its owner\'s token, by git\'s protocol, for gh and to whoami', async() => {
  const at = await serviceOn({ reviews: reviewOf });
  const ask = (token, target, init = {}) => fetch(`${ at.url }${ target }`, { ...init, headers: { authorization: `Bearer ${ token }`, ...(init.headers || {}) } });

  try {
    // dev-api names the person, as it does on every call; a workspace never can.
    assert.equal((await ask('dev', '/github/viewer', { headers: { 'x-dev-owner': 'alice' } })).status, 200);

    const git = await ask('ws-alice', CRED_GIT_PATH, { method: 'POST', body: GIT_ASK, headers: { 'content-type': 'text/plain' } });

    assert.equal(git.status, 200);
    assert.match(git.headers.get('content-type'), /^text\/plain/);
    assert.equal(git.headers.get('cache-control'), 'no-store');
    assert.equal(git.headers.get('x-external-services-api'), String(EXT_HTTP_VERSION));
    const answer = gitAnswer(await git.text());

    assert.deepEqual(Object.keys(answer), ['protocol', 'host', 'username', 'password']);
    assert.equal(answer.protocol, 'https');
    assert.equal(answer.host, 'github.com');
    assert.equal(answer.username, 'alice-gh', 'the token\'s own login, as .git-credentials had it');
    assert.ok(answer.password === TOKENS.alice, 'alice\'s workspace gets alice\'s token');

    const bobs = gitAnswer(await (await ask('ws-bob', CRED_GIT_PATH, { method: 'POST', body: GIT_ASK })).text());

    assert.ok(bobs.password === TOKENS.bob, 'bob\'s workspace gets bob\'s');
    assert.equal(bobs.username, 'bob-gh');

    // Owner headers from a workspace are not read: whose workspace it is comes from its Installation.
    const claimed = gitAnswer(await (await ask('ws-bob', CRED_GIT_PATH, { method: 'POST', body: GIT_ASK, headers: { 'x-dev-owner': 'alice' } })).text());

    assert.ok(claimed.password === TOKENS.bob, 'a workspace cannot say it is somebody else\'s');

    // No owner on the Installation, or an owner label that is not a name: nobody's token, since multi-user phase 2
    // left no standing owner to answer for them (S18).
    for (const nobody of ['ws-issue', 'ws-odd']) {
      const none = await ask(nobody, CRED_GIT_PATH, { method: 'POST', body: GIT_ASK });

      assert.equal(none.status, 404, nobody);
      assert.match((await none.json()).error, /has no owner/);
    }

    // Another host, or http: nothing, which is git's "not mine".
    for (const other of ['protocol=https\nhost=gitlab.com\n\n', 'protocol=http\nhost=github.com\n\n', '']) {
      const none = await ask('ws-alice', CRED_GIT_PATH, { method: 'POST', body: other });

      assert.equal(none.status, 200);
      assert.equal(await none.text(), '', JSON.stringify(other));
    }

    // gh's: the token and a newline, as `gh auth token` prints it.
    const gh = await ask('ws-bob', CRED_GH_PATH);

    assert.equal(gh.status, 200);
    assert.ok(await gh.text() === `${ TOKENS.bob }\n`);

    // whoami: who it is taken for, and no token.
    const who = await (await ask('ws-alice', CRED_WHOAMI_PATH)).json();

    assert.deepEqual(who, {
      workspace: 'lte-alice', owner: 'alice', login: 'alice-gh', hasToken: true,
    });

    // The counts dev-api can read, which say who asked and never what was given.
    const report = await (await ask('dev', '/system/credentials')).json();

    // Multi-user P1.6 counts the Rancher route beside them; it answers nothing until its proof exists.
    assert.deepEqual(report.answered, {
      git: 3, gh: 1, whoami: 1, rancher: 0,
    });
    assert.equal(report.elsewhere, 3);
    assert.deepEqual({ ...report.lastAnswer, at: '' }, {
      workspace: 'lte-alice', owner: 'alice', route: 'whoami', at: '',
    });
    assert.deepEqual(at.installationReads.filter((n) => n === 'lte-alice').length, 1, 'a placement is held');
  } finally {
    await at.close();
  }
});

test('over HTTP: refused callers - a workspace off its routes, dev-api on them, the agent pod, no token, and Installations that are not a live workspace', async() => {
  const logs = [];
  const at = await serviceOn({ reviews: reviewOf, logs });
  const ask = (token, target, init = {}) => fetch(`${ at.url }${ target }`, { ...init, headers: { ...(token ? { authorization: `Bearer ${ token }` } : {}), ...(init.headers || {}) } });
  const seen = [];
  const refused = async(resp, status, pattern, marked = true) => {
    const text = await resp.text();

    seen.push(text);
    assert.equal(resp.status, status, text);
    assert.equal(resp.headers.get('x-caller-refused'), marked ? '1' : null, text);
    assert.match(JSON.parse(text).error, pattern);
  };

  try {
    assert.equal((await ask('dev', '/github/viewer', { headers: { 'x-dev-owner': 'alice' } })).status, 200);

    // A workspace's account reaches its credentials and nothing else.
    for (const [target, init] of [['/github/items', {}], ['/github/viewer', {}], ['/system/credentials', {}], ['/system/auth', {}], ['/jira/rest', { method: 'POST', body: '{}' }], [CRED_GIT_PATH, {}], [CRED_GH_PATH, { method: 'POST' }]]) {
      await refused(await ask('ws-alice', target, init), 403, /answered on \/credentials\/git, \/credentials\/gh, \/credentials\/rancher, \/credentials\/whoami and \/credentials\/proofs\/redeem, and nowhere else/);
    }
    // dev-api, which may call everything else, is given no workspace's credentials.
    await refused(await ask('dev', CRED_GIT_PATH, { method: 'POST', body: GIT_ASK }), 403, /given to a workspace's own account, and to no other caller/);
    await refused(await ask('dev', CRED_GH_PATH), 403, /given to a workspace's own account/);
    // Nobody else at all.
    await refused(await ask('agent', CRED_GH_PATH), 403, /dev-agents:agent may not call this service/);
    await refused(await ask('ws-default', CRED_GH_PATH), 403, /may not call this service/);
    await refused(await ask('ws-apiserver', CRED_GH_PATH), 401, /not external-services-api/);
    await refused(await ask('', CRED_GH_PATH), 401, /Send a ServiceAccount token/);
    await refused(await ask('forged', CRED_GIT_PATH, { method: 'POST', body: GIT_ASK }), 401, /does not vouch/);

    // An account of a workspace that is not one: its Installation gone, going, or another namespace's.
    await refused(await ask('ws-gone', CRED_GH_PATH), 403, /no workspace called lte-gone/, false);
    await refused(await ask('ws-going', CRED_GIT_PATH, { method: 'POST', body: GIT_ASK }), 403, /lte-going is being deleted/, false);
    await refused(await ask('ws-elsewhere', CRED_GH_PATH), 403, /for the namespace dev-somewhere-else, not dev-lte-elsewhere/, false);
    // One that cannot be read - the service's rights not in place yet - is a 503 to ask again after, and not held.
    await refused(await ask('ws-unread', CRED_GH_PATH), 503, /could not be read .*ask again/, false);
    await refused(await ask('ws-unread', CRED_WHOAMI_PATH), 503, /could not be read/, false);
    assert.equal(at.installationReads.filter((n) => n === 'lte-unreadable').length, 2, 'a failed read is asked again');

    const report = at.credentials.report();

    assert.equal(report.refused, 5);
    assert.equal(report.lastRefusal.workspace, 'lte-unreadable');
    assert.deepEqual(report.answered, {
      git: 0, gh: 0, whoami: 0, rancher: 0,
    });
    seen.push(JSON.stringify(report), JSON.stringify(at.auth.report()));
  } finally {
    await at.close();
  }
  for (const text of [...seen, ...logs]) {
    for (const token of ALL_TOKENS) {
      assert.ok(!text.includes(token), 'a token in a refusal, a report or a log');
    }
  }
});

test('no token where it should not be: other answers are still guarded, an owner with no token is said, a workspace with no owner is refused, and a bad token is not passed on', async() => {
  const logs = [];
  const at = await serviceOn({ reviews: reviewOf, logs });
  const ask = (token, target, init = {}) => fetch(`${ at.url }${ target }`, { ...init, headers: { authorization: `Bearer ${ token }`, ...(init.headers || {}) } });
  const said = [];
  const realError = console.error;
  const realLog = console.log;

  console.error = (...args) => said.push(args.join(' '));
  console.log = (...args) => said.push(args.join(' '));
  try {
    // A workspace with no owner is given nobody's token: since multi-user phase 2 there is no standing owner to fall back on.
    const reads = at.github.calls.length;
    const unplaced = await ask('ws-issue', CRED_GH_PATH);

    assert.equal(unplaced.status, 404);
    assert.match((await unplaced.json()).error, /has no owner/);
    assert.equal(at.github.calls.length, reads);

    // The token is in the cache now; an answer of any other route that would carry it is withheld.
    assert.equal((await ask('ws-alice', CRED_GH_PATH)).status, 200);
    const echo = await ask('dev', '/github/rest', { method: 'POST', body: JSON.stringify({ path: '/echo' }), headers: { 'x-dev-owner': 'alice' } });

    assert.equal(echo.status, 500);
    assert.match(await echo.text(), /withheld/);
    assert.ok(at.service.tokens().includes(TOKENS.alice), 'the credential route\'s token is one the guard knows');
  } finally {
    console.error = realError;
    console.log = realLog;
    await at.close();
  }

  // An owner whose store has no token, with no standing owner either: said, with no token in it.
  const empty = await serviceOn({ reviews: reviewOf, names: [] });

  try {
    const none = await fetch(`${ empty.url }${ CRED_GIT_PATH }`, { method: 'POST', body: GIT_ASK, headers: { authorization: 'Bearer ws-alice' } });

    assert.equal(none.status, 404);
    assert.match((await none.json()).error, /No GitHub token is saved for alice/);
  } finally {
    await empty.close();
  }

  // A stored token that is not one printable line would break git's format, and is not passed on.
  const broken = credentialService({
    installation: async() => INSTALLATIONS['lte-alice'], token: async() => 'ghp_x\npassword=other', viewer: async() => 'alice-gh',
  });

  await assert.rejects(broken.git('lte-alice', GIT_ASK), (e) => e.status === 500 && !e.message.includes('ghp_x') && /not one line/.test(e.message));
  await assert.rejects(broken.gh('lte-alice'), (e) => e.status === 500);
  assert.ok(!JSON.stringify(broken.report()).includes('ghp_x'));

  for (const line of [...said, ...logs]) {
    for (const token of ALL_TOKENS) {
      assert.ok(!line.includes(token), 'a token in a log line');
    }
  }
});

// ── The owner mapping ───────────────────────────────────────────────────────────────────────────

test('the owner is the Installation\'s, held a minute; a refusal is not held; git\'s request is parsed as git sends it', async() => {
  const clock = { now: 0 };
  const reads = [];
  let installations = { 'lte-x': { metadata: { labels: { 'dev.rancher.io/owner': 'carol' } }, spec: { namespace: 'dev-lte-x' } } };
  const asked = [];
  const svc = credentialService({
    installation: async(name) => {
      reads.push(name);

      return installations[name] || null;
    },
    token:  async(owner) => {
      asked.push(owner);

      return 'ghp_carol_B3_DO_NOT_PRINT_003';
    },
    viewer: async() => '',
    now:    () => clock.now,
  });

  // Phase 5 (P5.6) removed the downstream exemption, so `place()` returns `{ workspace, owner }`.
  assert.deepEqual(await svc.place('lte-x'), { workspace: 'lte-x', owner: 'carol' });
  clock.now = 59_000;
  assert.deepEqual(await svc.place('lte-x'), { workspace: 'lte-x', owner: 'carol' });
  assert.equal(reads.length, 1);
  clock.now = 61_000;
  installations = {};
  await assert.rejects(svc.place('lte-x'), (e) => e.status === 403, 'read again after a minute, and gone');
  installations = { 'lte-x': { metadata: { labels: { 'dev.rancher.io/owner': 'carol' } } } };
  assert.deepEqual(await svc.place('lte-x'), { workspace: 'lte-x', owner: 'carol' }, 'the refusal was not held; no namespace said is not a mismatch');
  assert.equal(reads.length, 3);

  // The token is asked for as the owner, and with no login known git is given GitHub's any-user name.
  const answer = credParse(await svc.git('lte-x', 'protocol=https\r\nhost=GitHub.com\r\npath=o/r.git\r\ncapability[]=authtype\r\n\r\nhost=evil.example\n'));

  assert.deepEqual(asked, ['carol']);
  assert.equal(answer.username, CRED_ANY_USER);
  assert.equal(answer.host, 'github.com');
  assert.deepEqual(credParse('protocol=https\nhost=github.com\n\nhost=evil.example\n'), { protocol: 'https', host: 'github.com' }, 'nothing after the blank line');
  assert.deepEqual(credParse('protocol=https\nhost=github.com\nhost=evil.example\n'), { protocol: 'https', host: 'github.com' }, 'the first of a key');
  assert.equal(credIsGithub({ protocol: 'https', host: 'github.com' }), true);
  assert.equal(credIsGithub({ protocol: 'https', host: 'api.github.com' }), false);
  assert.equal(credIsGithub({ protocol: 'ssh', host: 'github.com' }), false);
});

// ── Provisioning: new workspaces get the helper and no token, existing ones what they had ──────

/** What each script made for a workspace before step B3, as hashed from the code at bbe376e7. */
const BEFORE_B3 = {
  env:     '906e1ae5f51e482d6f9d069eec780b4f8acacd590aef04a0b1d5e205ac3bffb6',
  envNoGh: '444656729fb5e938f55d3cc4ef0b178448d43322e7bf789542f36171c6606d3f',
  co:      '19bd540d21f1a556b1bf90af1564f02fe08cf2b7008d5f1bfbc9a52f53a5fffd',
  co2:     '9e24551f76757cc263e44da33f758d3f2a00ecd775bc262d9e2b7e59ed26ac67',
  tc:      '55a90d5b392a9bece0f6a34343eed209ca77ab31b6d75a23d3ab3c8a225ea515',
  ts:      'e8cbb82b1a2a4d7c3eb9c95a9b1a87e74477a2d5b810cb3e468e68f0def7c17d',
};
const ENV_ARGS = {
  workspace: 'issue-1', rancher: 'token-abcde:xyz', github: 'FAKE_GH_VALUE', login: 'alice', browser: 'https://r.example', browserCdp: 'http://localhost:9222', githubCdp: 'http://gb:9222', devApi: 'http://dev-api.dev-system.svc:8000',
};
const BOTH_TOOLS = [{ tool: 'gh', version: GH_VERSION }, { tool: 'jq', version: JQ_VERSION }];

test('an existing workspace is provisioned exactly as before step B3, byte for byte', () => {
  // V81 added one line, dev-api's addresses at the command's proof, which does nothing where there is none
  // (workspace-browser-address.test.mjs).
  const beforeV81 = (script) => script.split('\n').filter((line) => !line.includes('DEV_PROOF_API')).join('\n');

  assert.equal(sha(beforeV81(environmentScript(ENV_ARGS))), BEFORE_B3.env);
  assert.equal(sha(beforeV81(environmentScript({
    workspace: 'issue-1', rancher: 'token-abcde:xyz', github: '', login: 'alice', browser: '', browserCdp: 'http://x', githubCdp: 'http://y', devApi: 'http://z',
  }))), BEFORE_B3.envNoGh);
  assert.equal(sha(beforeV81(environmentScript({ ...ENV_ARGS, helper: false }))), BEFORE_B3.env, 'helper: false is the old script too');
  // R1 added one line, the first checkout when there is no HEAD (r1-release-proof.test.mjs), which does nothing in a
  // tree that has one, as every existing workspace's does: the rest is B3's, byte for byte.
  const beforeR1 = (script) => script.split('\n').filter((line) => !line.startsWith('if [ -n "$REPO" ] && ! git rev-parse -q --verify HEAD')).join('\n');

  assert.equal(sha(beforeR1(checkoutScript({
    name: 'A', email: 'a@x', fork: 'alice', github: 'FAKE_GH_VALUE', pr: 12, repo: 'rancher/dashboard',
  }))), BEFORE_B3.co);
  assert.equal(sha(beforeR1(checkoutScript({
    name: '', email: '', fork: 'alice', github: '', pr: 0, repo: '',
  }))), BEFORE_B3.co2);
  assert.equal(sha(toolsCheckScript()), BEFORE_B3.tc);
  assert.equal(sha(toolsScript(BOTH_TOOLS)), BEFORE_B3.ts);
  assert.deepEqual(toolsMissing('gh '), [{ tool: 'jq', version: JQ_VERSION }]);
});

test('a new workspace\'s scripts write no token: no GH_TOKEN, no hosts.yml, no .git-credentials, and gh is not linked over the wrapper', () => {
  const env = environmentScript({ ...ENV_ARGS, helper: true });

  assert.ok(!env.includes('FAKE_GH_VALUE'), 'the token handed in is not written');
  assert.doesNotMatch(env, /GH_TOKEN=|GITHUB_TOKEN=|GH_KEEP|hosts\.yml|oauth_token|\.git-credentials/);
  assert.match(env, /# No GitHub token here: git and gh ask external-services-api/);
  // The .env heredoc is unquoted: a backquote or `$(` in the note would run a command - `gh auth
  // token` would write the very token the note says is not there.
  const note = env.split('\n').find((l) => l.startsWith('# No GitHub token here'));

  assert.doesNotMatch(note, /[`$\\]/);
  // Multi-user P1.6a's Rancher note stands in the same heredoc, and must run nothing either.
  const rancherNote = environmentScript({ ...ENV_ARGS, helper: true, rancherHelper: true }).split('\n').find((l) => l.startsWith('# No Rancher token here'));

  assert.equal(rancherNote, RANCHER_ENV_NOTE);
  assert.doesNotMatch(rancherNote, /[`$\\]/);
  for (const line of ['RANCHER_TOKEN=token-abcde:xyz', 'KUBECONFIG=$WS/.kube/config', 'CLAUDE_BROWSER_CDP=http://localhost:9222', 'echo ENV-OK']) {
    assert.ok(env.includes(line), line);
  }
  // The rest of .env is the same as an old workspace's: its heredoc, less the GitHub lines.
  const envFile = (text) => {
    const lines = text.split('\n').filter((l) => !/GH_TOKEN|GITHUB_TOKEN|GH_KEEP|^# No GitHub/.test(l));
    const start = lines.findIndex((l) => l.startsWith('cat > $WS/.env'));

    return lines.slice(start, lines.indexOf('EOF', start) + 1);
  };

  assert.ok(envFile(env).length > 15);
  assert.deepEqual(envFile(env), envFile(environmentScript(ENV_ARGS)));

  const checkout = checkoutScript({
    name: 'A', email: 'a@x', fork: 'alice-gh', github: '', pr: 12, repo: 'rancher/dashboard',
  });

  assert.doesNotMatch(checkout, /credential\.helper|git-credentials/, 'no store helper in the checkout');

  const check = toolsCheckScript({ helper: true });

  assert.match(check, new RegExp(`\\[ -x ${ SHARED_TOOLS }/gh-${ GH_VERSION } \\] && printf '%s ' gh`));
  assert.match(check, /readlink \$WS\/bin\/jq/);
  const tools = toolsScript(BOTH_TOOLS, { helper: true });

  assert.doesNotMatch(tools, /ln -sf \S+gh-\S+ \$WS\/bin\/gh|\.local\/bin\/gh/, 'gh downloaded, not linked over the wrapper');
  assert.match(tools, /ln -sf \S+jq-\S+ \$WS\/bin\/jq/);
  assert.match(tools, /gh_2\.76\.1_linux_amd64\.tar\.gz/);
});

test('the scripts run: a new workspace\'s tree holds no token; an old one\'s holds it where it always did', { skip: process.getuid?.() !== 0 && 'the environment step chowns to node, which needs root' }, () => {
  const made = [];
  const make = (helper) => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), `b3-env-${ helper ? 'new' : 'old' }-`));

    made.push(ws);
    for (const dir of ['bin', '.home/.config/gh', '.home/.local/bin', '.kube']) {
      fs.mkdirSync(path.join(ws, dir), { recursive: true });
    }
    // The token handed in as an old workspace's would be; the new kind must write it nowhere.
    const out = execFileSync('bash', ['-c', rootScript(ws, environmentScript({
      ...ENV_ARGS, github: TOKENS.alice, browser: '', helper,
    }))], { encoding: 'utf8', env: { PATH: process.env.PATH } });

    assert.match(out, /ENV-OK/);

    return ws;
  };

  try {
    const fresh = make(true);
    const old = make(false);

    assert.doesNotMatch(fs.readFileSync(path.join(fresh, '.env'), 'utf8'), /^GH_TOKEN=|^GITHUB_TOKEN=/m);
    assert.ok(!fs.existsSync(path.join(fresh, '.git-credentials')));
    assert.ok(!fs.existsSync(path.join(fresh, '.home/.config/gh/hosts.yml')));
    // grep exits 1 when it finds nothing: the token is in no file of the new tree.
    assert.equal(spawnSync('grep', ['-rlF', TOKENS.alice, fresh]).status, 1, 'the token is somewhere in the new tree');

    assert.ok(fs.readFileSync(path.join(old, '.env'), 'utf8').includes(`GH_TOKEN=${ TOKENS.alice }`), 'the old kind still gets it');
    assert.ok(fs.existsSync(path.join(old, '.git-credentials')));
    assert.ok(fs.existsSync(path.join(old, '.home/.config/gh/hosts.yml')));
  } finally {
    for (const ws of made) {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }
});

test('which workspaces get the helper: the label dev-api writes when it makes one, or the helper already there; unknown is not guessed', () => {
  const label = { [CREDENTIAL_HELPER_LABEL]: CREDENTIAL_HELPER_VALUE };

  assert.equal(CREDENTIAL_HELPER_LABEL, 'dev.rancher.io/git-credentials');
  assert.equal(credentialHelperWanted({ labels: label }), true);
  assert.equal(credentialHelperWanted({ labels: label, hasEnv: true }), true);
  assert.equal(credentialHelperWanted({ labels: {}, hasHelper: true }), true, 'once it has the helper it keeps it');
  assert.equal(credentialHelperWanted({ labels: null, hasHelper: true }), true);
  assert.equal(credentialHelperWanted({ labels: {}, hasEnv: true }), false, 'an existing workspace');
  assert.equal(credentialHelperWanted({ labels: { 'dev.rancher.io/owner': 'alice' } }), false, 'an existing workspace not provisioned yet');
  assert.equal(credentialHelperWanted({ labels: null, hasEnv: true }), false, 'an existing workspace whose Installation could not be read');
  assert.throws(() => credentialHelperWanted({ labels: null }), (e) => e.status === 503 && /not known yet/.test(e.message), 'never provisioned and unreadable: asked again, not guessed');

  // dev-api: the label on every Installation it makes, and the choice read off the Installation and the tree.
  const make = slice('async function wsMakeInstallation(');

  assert.match(make, /\[CREDENTIAL_HELPER_LABEL\]: CREDENTIAL_HELPER_VALUE,/);
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-tree-'));
  const choose = built({
    credentialHelperWanted, CREDENTIAL_HELPER_NAME, fs, path, WORKSPACES_ROOT: tree,
  }, slice('function wsCredentialHelper('), 'wsCredentialHelper');

  try {
    fs.mkdirSync(path.join(tree, 'old', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'old', '.env'), 'GH_TOKEN=x\n');
    fs.mkdirSync(path.join(tree, 'made', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'made', 'bin', CREDENTIAL_HELPER_NAME), '#!/usr/bin/env node\n');
    assert.equal(choose('old', { metadata: { labels: {} } }), false);
    assert.equal(choose('old', null), false);
    assert.equal(choose('new', { metadata: { labels: label } }), true);
    assert.equal(choose('made', { metadata: {} }), true);
    assert.throws(() => choose('new', null), (e) => e.status === 503);
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
  }
});

/** wsPrepare, every pod step answering, and what each script was asked for recorded. */
function preparing({ helper, owner = 'alice' }) {
  const asked = [];
  const calls = {
    env: [], checkout: [], viewer: [], toolsCheck: [], tools: [], credential: [], githubToken: 0,
  };
  const stubs = {
    baseScript:         () => 'BASE',
    seedMark:           () => 'v1',
    seedVersion:        async() => 'v1',
    workspacePersonOf:  async() => null,
    seedCurrent:        () => true,
    seedCheckScript:    () => 'SEEDCHECK',
    seedScript:         () => 'SEED',
    toolsCheckScript:   (...args) => {
      calls.toolsCheck.push(args);

      return 'TOOLSCHECK';
    },
    toolsMissing:       () => [{ tool: 'gh', version: GH_VERSION }],
    toolsScript:        (...args) => {
      calls.tools.push(args);

      return 'TOOLS';
    },
    wsCredentialHelper: () => helper,
    credentialScript:   (o) => {
      calls.credential.push(o);

      return 'CREDENTIAL';
    },
    EXT_SERVICES_URL,
    wsRancherToken:       async() => ({ token: 'token-x:abc', host: '', handed: false }),
    wsSetup:              { tokens: new Map(), prepared: new Map(), tokenFailed: new Map() },
    workspaceGithubToken: async() => {
      calls.githubToken++;

      return TOKENS.alice;
    },
    githubViewer: async(o) => {
      calls.viewer.push(o);

      return 'alice-gh';
    },
    environmentScript: (o) => {
      calls.env.push(o);

      return 'ENV';
    },
    cdpBase:              async() => 'http://cdp',
    browserRelayUrl:      (base) => `${ base }/browser/cdp`,
    GITHUB_BROWSER_CDP:   'http://github-browser',
    DEV_API_FOR_PODS:     'http://dev-api',
    NeedsDashboard:       class NeedsDashboard extends Error {},
    // Step 17: what the workspace is for, from the Installation's labels or, as here, its name.
    identityOf,
    identityContext:      (identity) => ({ issue: identity.issue || null, pr: identity.pr || null }),
    secretFromStores:     async() => '',
    // Onboarding P3: a fix whose person has no commit author yet asks them on their page, once.
    credentialAskNote:    () => true,
    k8s:                  async() => ({ metadata: { labels: { 'dev.rancher.io/owner': owner } }, spec: { values: { repo: 'rancher/dashboard' } } }),
    INSTANCES:            '/apis/appsplus.io/v1alpha1/appinstances',
    checkoutScript:       (o) => {
      calls.checkout.push(o);

      return 'CHECKOUT';
    },
    WS_CHECKOUT_TRIES:    1,
    WS_CHECKOUT_RETRY_MS: 0,
    inWorkspacePod:       async(target, ws, script, asNode) => {
      asked.push({ script, asNode });

      return {
        BASE: 'BASE-OK', TOOLS: 'TOOLS-OK', CREDENTIAL: 'CREDENTIAL-OK', ENV: 'ENV-OK', CHECKOUT: 'CHECKOUT-OK',
      }[script] || '';
    },
  };
  const prepare = built(stubs, slice('async function wsPrepare('), 'wsPrepare');

  return { prepare: () => prepare({ namespace: 'dev-lte-pr-857', pod: 'p', restarts: 0 }, 'lte-pr-857', {}, () => {}), asked, calls };
}

test('dev-api prepares a new workspace with the helper and reads no GH_TOKEN for it; an existing one as it always did', async() => {
  const fresh = preparing({ helper: true });

  await fresh.prepare();
  assert.equal(fresh.calls.githubToken, 0, 'GH_TOKEN not read for a workspace with the helper');
  // Multi-user P1.6a: the Rancher helper in every tree, and GitHub's where the workspace has it.
  assert.deepEqual(fresh.calls.credential, [{ service: EXT_SERVICES_URL, github: true }]);
  assert.equal(EXT_SERVICES_URL, 'http://external-services-api.dev-system.svc:8080');
  assert.deepEqual(fresh.asked.find((a) => a.script === 'CREDENTIAL'), { script: 'CREDENTIAL', asNode: true }, 'laid out as the pane\'s user, not root');
  const order = ['TOOLS', 'CREDENTIAL', 'ENV', 'CHECKOUT'].map((s) => fresh.asked.findIndex((a) => a.script === s));

  assert.deepEqual([...order].sort((a, b) => a - b), order, 'after the tools, before the environment and the checkout');
  assert.equal(fresh.calls.env[0].helper, true);
  assert.equal(fresh.calls.env[0].github, '');
  assert.equal(fresh.calls.checkout[0].github, '', 'no store helper in the checkout');
  assert.equal(fresh.calls.checkout[0].fork, 'alice-gh');
  assert.deepEqual(fresh.calls.viewer, [{ patient: true, owner: 'alice' }], 'the fork is the login of the person the helper answers as');
  assert.deepEqual(fresh.calls.toolsCheck, [[{ helper: true }]]);
  assert.deepEqual(fresh.calls.tools, [[[{ tool: 'gh', version: GH_VERSION }], { helper: true }]]);

  const old = preparing({ helper: false });

  await old.prepare();
  assert.equal(old.calls.githubToken, 1, 'TRANSITIONAL: GH_TOKEN still read for an existing workspace');
  // Multi-user P1.6a: the Rancher helper alone, and the environment with no Rancher token in it.
  assert.deepEqual(old.calls.credential, [{ service: EXT_SERVICES_URL, github: false }]);
  assert.ok(old.asked.some((a) => a.script === 'CREDENTIAL'));
  assert.ok(!('helper' in old.calls.env[0]), 'GitHub\'s half of the environment is asked for exactly as before');
  // No token kept for the person yet (the wsRancherToken stub keeps none): .env keeps the token, as before phase 1.
  for (const env of [fresh.calls.env[0], old.calls.env[0]]) {
    assert.equal(env.rancher, 'token-x:abc');
    assert.equal(env.rancherHelper, false);
  }
  assert.ok(old.calls.env[0].github === TOKENS.alice);
  assert.ok(old.calls.checkout[0].github === TOKENS.alice);
  assert.deepEqual(old.calls.viewer, [{ patient: true }]);
  assert.deepEqual(old.calls.toolsCheck, [[]], 'the tools check asked with no arguments, as before');
  assert.deepEqual(old.calls.tools, [[[{ tool: 'gh', version: GH_VERSION }]]]);

  // The one read of GH_TOKEN left in dev-api, called only without the helper, and marked.
  assert.equal((server.match(/secretFromStores\('GH_TOKEN'/g) || []).length, 1);
  assert.match(slice('async function wsPrepare('), /const github = helper \? '' : await workspaceGithubToken\(\);/);
  assert.equal((server.match(/workspaceGithubToken\(\)/g) || []).length, 2, 'its definition and the one call');
  assert.equal((server.match(/TRANSITIONAL \(step B3\)/g) || []).length, 2, 'both marked');
});

test('the agent pod\'s ready check takes the helper for `.git-credentials`, and still wants one of the two', async() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-ready-'));
  const trees = path.join(dir, 'workspaces');
  const seed = path.join(dir, 'seed');
  const TOKEN = 'd'.repeat(64);
  const port = await new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();

      probe.close(() => resolve(free));
    });
  });

  fs.mkdirSync(trees, { recursive: true });
  fs.mkdirSync(seed);
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  fs.copyFileSync(path.join(PKG, 'agent-reads.mjs'), path.join(seed, 'agent-reads.mjs'));
  fs.writeFileSync(path.join(dir, 'token'), TOKEN);
  fs.writeFileSync(path.join(dir, 'mountinfo'), '36 35 98:0 / / rw,noatime master:1 - ext4 /dev/root rw\n');
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env, STATE_API_PORT: String(port), STATE_API_SEED: seed, STATE_API_TOKEN_FILE: path.join(dir, 'token'), STATE_API_WORKSPACES: trees, STATE_API_MOUNT_TABLE: path.join(dir, 'mountinfo'),
    },
    stdio: 'ignore',
  });
  const stamp = (workspace) => JSON.stringify({
    workspace, pod: 'dev-x-1', boot: 0, seed: '4f1a2b3c+0123456789ab:1::x', tools: 'gh-2.76.1,jq-1.7.1', rancher: 'https://r.example', identity: 'c'.repeat(64), bundle: '0.3.782', at: 1_800_000_000, expires: 0,
  });
  const tree = (name, files) => {
    for (const file of ['.env', 'bin/dev-shell', '.kube/config', '.dev-ready', ...files]) {
      fs.mkdirSync(path.dirname(path.join(trees, name, file)), { recursive: true });
      fs.writeFileSync(path.join(trees, name, file), file === '.dev-ready' ? stamp(name) : '#\n');
    }
    fs.chmodSync(path.join(trees, name, 'bin/dev-shell'), 0o755);
  };
  const ready = async(name) => {
    const resp = await fetch(`http://127.0.0.1:${ port }/ready?workspace=${ name }`, { headers: { 'x-state-token': TOKEN } });

    return (await resp.json()).text;
  };

  try {
    tree('made-before', ['.git-credentials']);
    tree('made-since', [`bin/${ CREDENTIAL_HELPER_NAME }`]);
    tree('neither', []);
    for (let i = 0; i < 100; i++) {
      try {
        await ready('neither');
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.notEqual(await ready('made-before'), '', 'a workspace made before B3, as before');
    assert.notEqual(await ready('made-since'), '', 'a workspace with the helper and no .git-credentials');
    assert.equal(await ready('neither'), '', 'one with neither is not provisioned');
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const stateApi = read('seed/agent/state-api.mjs');

  assert.match(stateApi, /const READY_NEEDS = \['\.env', 'bin\/dev-shell', \['\.git-credentials', 'bin\/git-credential-dev'\], '\.kube\/config'\];/);
  assert.match(stateApi, /^const VERSION = 3;$/m, 'agents-api\'s version is unchanged');
});

// ── The helper, run by git, against a fake apiserver and the real service ──────────────────────

/** A pod's projected token: a JWT whose claims name its namespace and account. Its signature is nobody's business here. */
function podToken(namespace, name = 'dev-workspace') {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

  return `${ part({ alg: 'RS256' }) }.${ part({ 'kubernetes.io': { namespace, serviceaccount: { name, uid: 'u' } }, aud: ['https://kubernetes.default.svc.cluster.local'] }) }.sig`;
}

/** An apiserver that mints audience tokens from pod tokens it was given, and the reviews of what it minted. */
async function fakeApiserver() {
  const minted = new Map();
  const asked = [];
  const srv = http.createServer(async(req, res) => {
    const chunks = [];

    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const m = /^\/api\/v1\/namespaces\/([^/]+)\/serviceaccounts\/([^/]+)\/token$/.exec(req.url);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');

    asked.push({
      url: req.url, method: req.method, audiences: body.spec?.audiences, seconds: body.spec?.expirationSeconds, bearer: bearer === podToken(m?.[1] || '', m?.[2] || '') ? 'its own' : 'other',
    });
    if (!m || req.method !== 'POST' || bearer !== podToken(m[1], m[2])) {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end('{"message":"forbidden"}');

      return;
    }
    const token = `minted-${ minted.size + 1 }`;

    minted.set(token, { namespace: m[1], name: m[2], audiences: body.spec.audiences });
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ kind: 'TokenRequest', status: { token, expirationTimestamp: '2026-11-14T00:10:00Z' } }));
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return {
    url:    `http://127.0.0.1:${ srv.address().port }`,
    asked,
    review: (token) => {
      const held = minted.get(token);

      return held ? { authenticated: true, user: { username: account(held.namespace, held.name) }, audiences: held.audiences } : { authenticated: false };
    },
    close: () => new Promise((resolve) => srv.close(resolve)),
  };
}

/**
 * credentialScript with the wrapper looking for its gh in the test's place alone. A workspace's image has an
 * execute-only /usr/bin/gh, which the wrapper rightly takes before a readable one: the test ran the real gh there.
 */
function credentialScriptAlone(options) {
  const script = credentialScript(options);
  const image = ' /usr/bin/gh /usr/local/bin/gh; do';

  assert.ok(script.includes(image));

  return script.replace(image, '; do');
}

/** A workspace's tree with the helper laid out by the real script, its pod's account files, and a fake gh. */
async function workspaceWith({ namespace, service, apiserver }) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'b3-ws-'));
  const sa = path.join(ws, '.pod-sa');
  const shared = path.join(ws, '.shared-gh');
  const fakeGh = path.join(shared, `gh-${ GH_VERSION }`);

  fs.mkdirSync(sa, { recursive: true });
  fs.writeFileSync(path.join(sa, 'token'), podToken(namespace));
  fs.writeFileSync(path.join(sa, 'namespace'), namespace);
  fs.mkdirSync(shared, { recursive: true });
  // gh as far as these tests need it: whose token it was run with, by hash, and its arguments.
  fs.writeFileSync(fakeGh, '#!/bin/sh\nif [ -n "$GH_TOKEN" ]; then printf "token %s\\n" "$(printf %s "$GH_TOKEN" | sha256sum | cut -c1-64)"; else echo "no token"; fi\necho "args $*"\n', { mode: 0o755 });
  // What an older provisioning left: bin/gh a link to the node's shared gh, which the wrapper must replace, not write through.
  fs.mkdirSync(path.join(ws, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(ws, '.home'), { recursive: true });
  fs.symlinkSync(fakeGh, path.join(ws, 'bin', 'gh'));
  const before = fs.readFileSync(fakeGh, 'utf8');
  const laid = await run('bash', ['-c', nodeScript(ws, credentialScriptAlone({
    service, gh: fakeGh, apiserver, sa,
  }))], { env: { PATH: process.env.PATH } });

  assert.equal(laid.code, 0, laid.stderr);
  assert.match(laid.stdout, /CREDENTIAL-OK/);
  assert.equal(fs.readFileSync(fakeGh, 'utf8'), before, 'the shared gh was not written through the old link');

  return {
    ws,
    home: path.join(ws, '.home'),
    env:  {
      HOME: path.join(ws, '.home'), PATH: `${ path.join(ws, 'bin') }:${ process.env.PATH }`, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GH_TOKEN: '', GITHUB_TOKEN: '',
    },
    done: () => fs.rmSync(ws, { recursive: true, force: true }),
  };
}

test('the helper, by real git: git\'s protocol in and out with the owner\'s token, nothing kept, another host left alone, and gh through its wrapper', async() => {
  const apiserver = await fakeApiserver();
  const logs = [];
  const at = await serviceOn({ reviews: (token) => apiserver.review(token), logs });
  const it = await workspaceWith({ namespace: 'dev-lte-alice', service: at.url, apiserver: apiserver.url });
  const outputs = [];

  try {
    // The gate is the real one: a token the apiserver did not mint is refused.
    const forged = await fetch(`${ at.url }${ CRED_GH_PATH }`, { headers: { authorization: 'Bearer minted-0' } });

    assert.equal(forged.status, 401);

    // What provisioning laid out: the helper and the wrapper, executable; git's helpers for github.com this one alone.
    const helper = path.join(it.ws, 'bin', CREDENTIAL_HELPER_NAME);

    assert.ok(fs.statSync(helper).mode & 0o111);
    assert.ok(!fs.lstatSync(path.join(it.ws, 'bin', 'gh')).isSymbolicLink(), 'bin/gh is the wrapper now, not the link');
    assert.equal(fs.readlinkSync(path.join(it.home, '.local', 'bin', 'gh')), path.join(it.ws, 'bin', 'gh'));
    const helpers = await run('git', ['config', '--global', '--get-all', 'credential.https://github.com.helper'], { env: it.env });

    assert.deepEqual(helpers.stdout.split('\n'), ['', helper, ''], 'the list cleared, then this helper');
    // Laid out twice is the same, not two helpers.
    await run('bash', ['-c', nodeScript(it.ws, credentialScriptAlone({
      service: at.url, gh: path.join(it.ws, '.shared-gh', `gh-${ GH_VERSION }`), apiserver: apiserver.url, sa: path.join(it.ws, '.pod-sa'),
    }))], { env: { PATH: process.env.PATH } });
    assert.deepEqual((await run('git', ['config', '--global', '--get-all', 'credential.https://github.com.helper'], { env: it.env })).stdout.split('\n'), ['', helper, '']);

    // git credential fill: git runs the helper, which mints its token and asks the service.
    const fill = await run('git', ['credential', 'fill'], { input: GIT_ASK, env: it.env, cwd: it.ws });

    outputs.push(fill.stderr);
    assert.equal(fill.code, 0, fill.stderr);
    const answer = credParse(fill.stdout);

    assert.equal(answer.username, 'alice-gh');
    assert.ok(answer.password === TOKENS.alice, 'alice\'s workspace was given alice\'s token');
    assert.deepEqual(apiserver.asked.at(-1), {
      url: '/api/v1/namespaces/dev-lte-alice/serviceaccounts/dev-workspace/token', method: 'POST', audiences: [CALLER_AUTH_AUDIENCE], seconds: 600, bearer: 'its own',
    }, 'minted from its own pod token, for the service\'s audience alone, ten minutes long');

    // approve and reject: git's store and erase, which keep and forget nothing, and ask nobody.
    const mints = apiserver.asked.length;
    const files = execFileSync('find', [it.home], { encoding: 'utf8' });

    for (const verb of ['approve', 'reject']) {
      const done = await run('git', ['credential', verb], { input: `protocol=https\nhost=github.com\nusername=alice-gh\npassword=${ TOKENS.alice }\n\n`, env: it.env });

      assert.equal(done.code, 0, done.stderr);
    }
    assert.equal(apiserver.asked.length, mints, 'nothing minted for store or erase');
    assert.equal(execFileSync('find', [it.home], { encoding: 'utf8' }), files, 'nothing written under the home');

    // Another host: git is left to its own devices, and nothing is minted or asked for it.
    const other = await run('git', ['credential', 'fill'], { input: 'protocol=https\nhost=gitlab.com\n\n', env: it.env });

    outputs.push(other.stderr, other.stdout);
    assert.notEqual(other.code, 0, 'git, with prompting off, has no credential for it');
    assert.equal(apiserver.asked.length, mints, 'no token minted for another host');

    // The helper's own verbs.
    const token = await run(helper, ['token'], { env: it.env });

    assert.equal(token.code, 0, token.stderr);
    assert.ok(token.stdout === `${ TOKENS.alice }\n`);
    const who = await run(helper, ['whoami'], { env: it.env });

    assert.deepEqual(JSON.parse(who.stdout), {
      workspace: 'lte-alice', owner: 'alice', login: 'alice-gh', hasToken: true,
    });
    outputs.push(who.stdout, who.stderr);
    assert.equal((await run(helper, ['something-new'], { env: it.env })).code, 0, 'an action it does not know is ignored, as git\'s protocol says');

    // gh, through the wrapper on the PATH and through the pane's own bin, with the token in its environment only.
    for (const gh of [path.join(it.ws, 'bin', 'gh'), path.join(it.home, '.local', 'bin', 'gh')]) {
      const ran = await run(gh, ['api', 'user'], { env: it.env });

      assert.equal(ran.code, 0, ran.stderr);
      assert.equal(ran.stdout, `token ${ sha(TOKENS.alice) }\nargs api user\n`, gh);
    }
    // A token the caller set is left to gh.
    const own = await run(path.join(it.ws, 'bin', 'gh'), ['pr', 'list'], { env: { ...it.env, GH_TOKEN: 'ghp_brought_its_own_00000001' } });

    assert.equal(own.stdout, `token ${ sha('ghp_brought_its_own_00000001') }\nargs pr list\n`);
    const elsewhere = await run(path.join(it.ws, 'bin', 'gh'), ['api', 'user'], { env: { ...it.env, GH_HOST: 'github.example.com' } });

    assert.equal(elsewhere.stdout, 'no token\nargs api user\n', 'another GitHub is not given github.com\'s token');

    assert.equal(at.credentials.report().answered.git, 1);
    assert.equal(at.credentials.report().answered.gh, 3);
  } finally {
    await at.close();
    await apiserver.close();
    it.done();
  }
  for (const text of [...outputs, ...logs]) {
    for (const value of ALL_TOKENS) {
      assert.ok(!text.includes(value), 'a token in the helper\'s output that is not its answer, or in a log');
    }
  }
});

test('the helper\'s failures say why, wait out a rollout\'s window, and carry no token', async() => {
  const apiserver = await fakeApiserver();
  // A service that is not there, then one older than the credentials, then a refusal.
  let answer = (req, res) => {
    res.writeHead(503, { 'x-external-services-api': '3', 'content-type': 'application/json' });
    res.end('{"error":"no endpoints yet"}');
  };
  const hits = [];
  const svc = http.createServer((req, res) => {
    hits.push(req.url);
    answer(req, res);
  });

  await new Promise((resolve) => svc.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${ svc.address().port }`;
  const it = await workspaceWith({ namespace: 'dev-lte-alice', service: url, apiserver: apiserver.url });
  const helper = path.join(it.ws, 'bin', CREDENTIAL_HELPER_NAME);
  const said = [];

  try {
    const waited = await run(helper, ['token'], { env: it.env });

    said.push(waited.stderr);
    assert.equal(waited.code, 1);
    assert.equal(hits.length, 3, 'a 503 is asked again twice before it is said');
    assert.match(waited.stderr, /^git-credential-dev: external-services-api answered 503: no endpoints yet\n$/);

    answer = (req, res) => {
      res.writeHead(404, { 'x-external-services-api': '2', 'content-type': 'application/json' });
      res.end('{"error":"No such path."}');
    };
    const old = await run(helper, ['token'], { env: it.env });

    said.push(old.stderr);
    assert.match(old.stderr, /speaks version 2, and credentials are answered from version 3/);

    answer = (req, res) => {
      res.writeHead(403, { 'x-external-services-api': '3', 'x-caller-refused': '1', 'content-type': 'application/json' });
      res.end('{"error":"There is no workspace called lte-alice: its Installation is not there, so its account is given nothing."}');
    };
    const fill = await run('git', ['credential', 'fill'], { input: GIT_ASK, env: it.env });

    said.push(fill.stderr);
    assert.notEqual(fill.code, 0);
    assert.match(fill.stderr, /git-credential-dev: external-services-api answered 403: There is no workspace called lte-alice/);

    // The gh wrapper still runs gh, which then says it is not logged in; the helper said why.
    const gh = await run(path.join(it.ws, 'bin', 'gh'), ['api', 'user'], { env: it.env });

    said.push(gh.stderr);
    assert.equal(gh.stdout, 'no token\nargs api user\n');
    assert.match(gh.stderr, /git-credential-dev: external-services-api answered 403/);

    // No service at all: said, after the same two waits.
    await new Promise((resolve) => svc.close(resolve));
    const gone = await run(helper, ['token'], { env: it.env });

    said.push(gone.stderr);
    assert.equal(gone.code, 1);
    assert.match(gone.stderr, /external-services-api could not be reached: .*ECONNREFUSED/);

    // The e2e runner's pod, on the same tree with its namespace's default account: sent to dev-shell, and nobody asked.
    const mints = apiserver.asked.length;

    fs.writeFileSync(path.join(it.ws, '.pod-sa', 'token'), podToken('dev-lte-alice-e2e', 'default'));
    const tool = await run(helper, ['token'], { env: it.env });

    said.push(tool.stderr);
    assert.equal(tool.code, 1);
    assert.equal(tool.stderr, 'git-credential-dev: only the workspace\'s own pod is given this; run it through dev-shell.\n');
    assert.equal(apiserver.asked.length, mints);

    // A pod with no account token cannot say which workspace it is, and asks nobody.
    fs.rmSync(path.join(it.ws, '.pod-sa', 'token'));
    const none = await run(helper, ['get'], { input: GIT_ASK, env: it.env });

    said.push(none.stderr);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /this pod has no ServiceAccount token/);
    assert.equal(apiserver.asked.length, mints);
  } finally {
    await new Promise((resolve) => svc.close(resolve));
    await apiserver.close();
    it.done();
  }
  for (const text of said) {
    assert.ok(!/minted-\d|ghp_/.test(text), `a credential in: ${ text.slice(0, 80) }`);
  }
});

test('the helper and the wrapper are what provisioning writes: self-contained, executable, and the wrapper never runs itself', () => {
  // The page bundles workspace-provision.mjs, so the helper - a Node program - lives where only dev-api imports it.
  assert.doesNotMatch(read('workspace-provision.mjs'), /import\(['"]node:|from ['"]node:|credentialHelperMain/);
  for (const file of fs.readdirSync(PKG).filter((f) => /\.(ts|vue)$/.test(f) && !/\.generated\.ts$/.test(f))) {
    assert.doesNotMatch(read(file), /from '\.\/workspace-credential\.mjs'/, `${ file } imports the helper`);
  }
  assert.match(server, /\} from '\.\.\/workspace-credential\.mjs';/);

  const source = credentialHelperSource({ service: EXT_SERVICES_URL });

  // sh reads its first two lines (multi-user P1.6: a command with a proof goes to the broker's python client), node the rest.
  assert.match(source, /^#!\/bin\/sh\n":" \/\/; [^\n]*; exec node "\$0" "\$@"\n/);
  assert.match(source, /\("http:\/\/external-services-api\.dev-system\.svc:8080", "", "\/var\/run\/secrets\/kubernetes\.io\/serviceaccount"\)/);
  assert.doesNotMatch(source, /\brequire\(|^import /m, 'runs as CommonJS or as a module');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'b3-src-')), 'git-credential-dev.mjs');

  fs.writeFileSync(file, source.replace(/^#!.*\n/, ''));
  assert.equal(execFileSync(process.execPath, ['--check', file], { encoding: 'utf8' }), '');
  fs.rmSync(path.dirname(file), { recursive: true, force: true });

  const wrapper = ghWrapperSource();

  assert.match(wrapper, new RegExp(`for C in '${ SHARED_TOOLS }/gh-${ GH_VERSION }' /usr/bin/gh /usr/local/bin/gh; do`));
  assert.doesNotMatch(wrapper, /exec gh |command -v gh|which gh/, 'never gh on the PATH, which is itself');
  assert.match(wrapper, /exec "\$GH" "\$@"/);
  const script = credentialScript({ service: EXT_SERVICES_URL });

  assert.match(script, /T=\$\(mktemp \$WS\/bin\/\.git-credential-dev\.XXXXXX\)/);
  assert.match(script, /mv -f "\$T" \$WS\/bin\/gh/);
  assert.doesNotMatch(script, /cat > \$WS\/bin/, 'never written in place, where an old link would be written through');
  assert.match(script, /git config --global --add credential\.https:\/\/github\.com\.helper ''\n/);
});

// ── The install, the version, the sizes ─────────────────────────────────────────────────────────

test('the install: a ClusterRole of its own to read an Installation, bound to the service, written by the page before its Deployment', () => {
  const o = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });

  assert.equal(EXT_API_INSTALLATIONS, 'external-services-api-installations');
  // Multi-user P1.6a lists Rancher's users beside it, to place an owner who is not a local principal; phase 2 reads a
  // namespace by name, to read a person record only in the user's own namespace (ext-api/person-store.mjs).
  assert.deepEqual(o.installationsRole.rules, [
    { apiGroups: ['appsplus.io'], resources: ['appinstances'], verbs: ['get'] }, { apiGroups: ['management.cattle.io'], resources: ['users'], verbs: ['list'] },
    { apiGroups: [''], resources: ['namespaces'], verbs: ['get'] },
    // V85: who a project is shared with, so that a collaborator's commands get their own credentials.
    { apiGroups: ['management.cattle.io'], resources: ['projectroletemplatebindings'], verbs: ['list'] },
  ], 'nothing it can write, and no more than it reads');
  for (const rule of o.installationsRole.rules) {
    assert.deepEqual(Object.keys(rule), [...Object.keys(rule)].sort(), 'in the order the apiserver hands back');
  }
  assert.equal(o.installationsRole.metadata.name, EXT_API_INSTALLATIONS);
  assert.deepEqual(o.installationsRole.metadata.labels, { app: EXT_API_NAME });
  assert.deepEqual(o.installationsBinding.roleRef, { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: EXT_API_INSTALLATIONS });
  assert.deepEqual(o.installationsBinding.subjects, [{ kind: 'ServiceAccount', name: EXT_API_NAME, namespace: 'dev-system' }]);
  // The B1 role is untouched, so an older tab's write of it takes nothing of B3's away.
  assert.deepEqual(o.clusterRole.rules, [{ apiGroups: ['authentication.k8s.io'], resources: ['tokenreviews'], verbs: ['create'] }]);
  const env = o.deployment.spec.template.spec.containers[0].env;

  assert.ok(!env.some((e) => /TOKEN|CALLERS/.test(e.name)), 'nothing in the Deployment changed for it: the allowlist is code');

  const api = read('api-bootstrap.ts');
  const ensureExt = api.slice(api.indexOf('export async function ensureExternalServicesApi('), api.indexOf('\n}\n', api.indexOf('export async function ensureExternalServicesApi(')));
  const order = ["ensure('rbac.authorization.k8s.io.rolebindings'", 'EXT_API_INSTALLATIONS, objects.installationsRole', 'EXT_API_INSTALLATIONS, objects.installationsBinding', "ensure('apps.deployments'"].map((s) => ensureExt.indexOf(s));

  assert.ok(order.every((at) => at > 0), String(order));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'its rights, then its pod');
  assert.match(ensureExt, /await ensureRules\('rbac\.authorization\.k8s\.io\.clusterroles', EXT_API_INSTALLATIONS, objects\.installationsRole, base\);/);
  assert.match(extServer, /installation: \(name\) => k8s\(`\/apis\/appsplus\.io\/v1alpha1\/appinstances\/\$\{ encodeURIComponent\(name\) \}`\)/);

  // A workspace's account in legacy apps.ts binds `edit`; in Phase 6 (S31), lte.ts dropped `ClusterRole/edit` and set `automountServiceAccountToken: false`.
  const legacyText = read('apps.ts');

  assert.match(legacyText, /'kind: RoleBinding',[\s\S]{0,400}'  kind: ClusterRole',\n\s+'  name: edit',[\s\S]{0,200}'    name: dev-workspace',/, 'apps.ts');
  assert.match(legacyText, /'      serviceAccountName: dev-workspace',/, 'apps.ts');
  assert.doesNotMatch(legacyText, /automountServiceAccountToken: false',\n[\s\S]{0,40}serviceAccountName: dev-workspace/, 'apps.ts: its token is mounted');

  const lteText = read('lte.ts');

  assert.doesNotMatch(lteText, /'kind: RoleBinding',[\s\S]{0,400}'  kind: ClusterRole',\n\s+'  name: edit',[\s\S]{0,200}'    name: dev-workspace',/, 'lte.ts: S31 dropped edit RoleBinding');
  assert.match(lteText, /'      serviceAccountName: dev-workspace',/, 'lte.ts');
  assert.match(lteText, /'      automountServiceAccountToken: false',/, 'lte.ts: S31 disables token automount');
});

test('the version: the service says 3 or later and serves the credentials from 3; GitHub, Jira and Confluence keep theirs; the routes are documented', () => {
  // Step B4b moved it to 4 for an issue's board status (tests/refactor-stepB4b.test.mjs); the
  // credentials are still served from 3, and nothing before them moved.
  assert.ok(EXT_HTTP_VERSION >= 3);
  assert.equal(EXT_SERVICES_VERSION, EXT_HTTP_VERSION);
  // B4b added the board status (4) and B4c the events shadow's read of the store (5), and multi-user phase 2 the
  // per-person service (8): later steps'.
  assert.deepEqual({
    ...EXT_SERVICES_SINCE, issueStatus: undefined, githubPeek: undefined, connections: undefined, person: undefined,
  }, {
    github: 1, jira: 2, confluence: 2, credentials: 3, issueStatus: undefined, githubPeek: undefined, connections: undefined, person: undefined,
  });
  assert.equal(EXT_OPENAPI.info.version, String(EXT_HTTP_VERSION));
  for (const [p, verb] of [[CRED_GIT_PATH, 'post'], [CRED_GH_PATH, 'get'], [CRED_WHOAMI_PATH, 'get'], ['/system/credentials', 'get']]) {
    assert.ok(EXT_OPENAPI.paths[p]?.[verb], `${ verb } ${ p }`);
  }
  assert.ok(extHttpRoutes({}, {}, {}, {}, {}, {}).some(([m, re]) => m === 'GET' && re.test('/system/credentials')));
  assert.match(slice('async function externalServicesStatus('), /credentials: await extServices\.call\('\/system\/credentials', \{ service: true, what: 'credentials' \}\)/);
});

test('both size budgets hold', () => {
  const devSource = devApiSource();
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  // Since dev-api went behind a loader, its PUT carries the loader and the gzipped server rather than
  // the server itself (tests/dev-api-size.test.mjs), and that is what the budget is about.
  const dev = devApiAsSent();
  const ext = JSON.stringify({ 'server.mjs': extSource, version: '0.0.0' }).length;

  assert.ok(dev < 900_000, `dev-api as the PUT carries it: ${ dev }`);
  assert.ok(ext < 350_000, `external-services-api as the PUT carries it: ${ ext }`);
  for (const name of ['function credentialService(', 'function callerAuthWorkspace(', 'function extHttpSecret(']) {
    assert.ok(extSource.includes(name), name);
  }
  for (const name of ['function credentialHelperMain(', 'function credentialScript(', 'function wsCredentialHelper(']) {
    assert.ok(devSource.includes(name), name);
  }
  assert.doesNotMatch(devSource, /^\s*\/\/ /m, 'the bundle carries no comments, the helper\'s header being strings');
  // What a workspace is given is the function as the shipped bundle has it, laid out again by the
  // bundler: still a program on its own.
  const start = devSource.indexOf('async function credentialHelperMain(');
  const main = devSource.slice(start, devSource.indexOf('\n}\n', start) + 2);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'b3-shipped-')), 'git-credential-dev.mjs');

  assert.ok(start > 0 && main.length > 2000, 'the helper is in the bundle');
  assert.doesNotMatch(main, /\b(BIN|SHARED_TOOLS|GH_VERSION|CREDENTIAL_\w+)\b/, 'it uses nothing of the module around it');
  fs.writeFileSync(file, `(${ main })("http://x", "", "/sa").then((code) => { process.exitCode = code; });\n`);
  assert.equal(spawnSync(process.execPath, ['--check', file]).status, 0);
  // Run with no action, it does nothing and says nothing, as git's protocol wants of an unknown one.
  const ran = spawnSync(process.execPath, [file], { encoding: 'utf8' });

  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', '']);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});
