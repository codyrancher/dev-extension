// Multi-user phase 1, step P1.6a, dev-api's half: the proof key made and rotated, tickets minted for dev-shell and the
// page and never for a workspace's own pod, setup steps run under a setup ticket, the person's kept token tried first
// without being put in any command, a token that works kept for its person, and the health check's warning when a
// ticket is used twice. server.mjs's own functions and routes are run here over stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  proofMint, proofKeyParse, proofKeyMake, proofKeyRotate, proofVerify, PROOF_KEY_SECRET, PROOF_TICKET,
} from '../workspace-proof.mjs';
import { credentialProofScript } from '../workspace-credential.mjs';
import { firstWorkingTokenScript, rancherTokenScript } from '../workspace-provision.mjs';
import { PERSON_ID_TOKEN_SHAPE } from '../person-id.mjs';
import { systemHealthOf, systemHealthProofs } from '../dev-api/system-health.mjs';
import { projectMembersCallerRole } from '../dev-api/project-members.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const failure = (status, message) => Object.assign(new Error(message), { status });

/** A top-level function of server.mjs, whole. */
function fn(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** A route's handler, from its pattern's tail to the line that closes it with its class. */
function route(tail, cls) {
  const at = server.indexOf(`${ tail }$/, async(`);
  const end = server.indexOf(`\n  }, '${ cls }'],`, at);

  assert.ok(at > 0 && end > at, tail);

  return `${ server.slice(at + tail.length + 4, end) }\n  }`;
}

/** The proof key's code (its `let`, its path, ensure, the setup ticket, inWorkspacePod) and two routes, over stubs. */
function proofRig({ owner = 'local---u-a', secret = null, caller = null } = {}) {
  const block = server.slice(server.indexOf('\nlet wsProofKeys = null;'), server.indexOf('\n}\n', server.indexOf('async function wsPersonId(')) + 2);
  const it = {
    secret, writes: [], execs: [], owner, caller, logs: [],
  };
  const deps = {
    crypto,
    NAMESPACE:                      'dev-system',
    PROOF_KEY_SECRET,
    CALLER_CLASS_DOWNSTREAM_SECRET: 'dev-downstream-proof',
    proofKeyMake,
    proofKeyParse,
    proofKeyRotate,
    proofMint,
    credentialProofScript,
    INSTANCES,
    failure,
    WS_EXEC_MS: 1,
    workspaceTree: (ws) => `/workspaces/${ ws }`,
    rootScript:    (tree, body) => body,
    nodeScript:    (tree, body) => body,
    rootCommand:   (encoded) => encoded,
    nodeCommand:   (encoded) => encoded,
    podExec:       async(ns, pod, container, encoded) => {
      it.execs.push(Buffer.from(encoded, 'base64').toString('utf8'));

      return 'OK';
    },
    personIdOf:               () => '',
    projectMembersCallerRole,
    projectMembersNow:        async() => ({}),
    projectMembersState:      { current: null },
    routeGuard:               { caller: async() => it.caller },
    console:       { log: (...a) => it.logs.push(a.join(' ')), error: (...a) => it.logs.push(a.join(' ')) },
    k8s:           async(p, init = {}) => {
      const method = init.method || 'GET';

      if (p.startsWith(`${ INSTANCES }/`)) {
        return { metadata: { labels: it.owner ? { 'dev.rancher.io/owner': it.owner } : {} } };
      }
      if (p === `/api/v1/namespaces/dev-system/secrets/${ PROOF_KEY_SECRET }`) {
        if (method === 'PUT') {
          const body = JSON.parse(init.body);

          it.writes.push(['PUT', body]);
          it.secret = { ...body, metadata: { ...body.metadata, resourceVersion: String(Number(body.metadata.resourceVersion) + 1) } };

          return it.secret;
        }
        if (!it.secret) {
          throw failure(404, 'not found');
        }

        return it.secret;
      }
      if (p === '/api/v1/namespaces/dev-system/secrets' && method === 'POST') {
        const body = JSON.parse(init.body);

        it.writes.push(['POST', body]);
        if (it.raced) {
          it.secret = it.raced;
          throw failure(409, 'already exists');
        }
        it.secret = { ...body, metadata: { ...body.metadata, resourceVersion: '1' } };

        return it.secret;
      }
      throw failure(404, `no stub for ${ method } ${ p }`);
    },
  };
  const names = Object.keys(deps);
  const code = `${ block }
const proofsRoute = ${ route('proofs', 'p:ws1') };
const rotateRoute = ${ route('proof-key\\/rotate', 'a') };
return { proofKeyEnsure, wsSetupTicket, inWorkspacePod, proofsRoute, rotateRoute, keys: () => wsProofKeys };`;

  // eslint-disable-next-line no-new-func
  return { it, ...new Function(...names, code)(...names.map((n) => deps[n])) };
}

test('the proof key: made once when missing, read from another replica\'s make, kept, and never logged', async() => {
  const rig = proofRig();

  assert.equal(rig.keys(), null);
  await rig.proofKeyEnsure();
  assert.equal(rig.it.writes.length, 1);
  const [method, made] = rig.it.writes[0];

  assert.equal(method, 'POST');
  assert.deepEqual([made.metadata.name, made.metadata.namespace, made.type], [PROOF_KEY_SECRET, 'dev-system', 'Opaque']);
  assert.equal(Buffer.from(made.data.current, 'base64').length, 32);
  assert.ok(rig.keys().current.equals(Buffer.from(made.data.current, 'base64')));
  await rig.proofKeyEnsure();
  assert.equal(rig.it.writes.length, 1, 'read, not made again');

  // Another replica made it between the read and the write: its key is the one kept.
  const raced = proofRig();
  const theirs = proofKeyMake(crypto);

  raced.it.raced = { metadata: { name: PROOF_KEY_SECRET, resourceVersion: '7' }, data: { current: theirs } };
  await raced.proofKeyEnsure();
  assert.ok(raced.keys().current.equals(Buffer.from(theirs, 'base64')));
  assert.deepEqual([...rig.it.logs, ...raced.it.logs], []);
});

test('the rotation: a new current, the old one previous, written over the version read, and no key in the answer', async() => {
  const old = proofKeyMake(crypto);
  const rig = proofRig({ secret: { metadata: { name: PROOF_KEY_SECRET, resourceVersion: '41' }, data: { current: old } } });

  await rig.proofKeyEnsure();
  const answer = await rig.rotateRoute();

  assert.deepEqual(Object.keys(answer), ['rotated', 'at']);
  const [method, written] = rig.it.writes.at(-1);

  assert.equal(method, 'PUT');
  assert.equal(written.metadata.resourceVersion, '41', 'a rotation another replica made first is a conflict, not lost');
  assert.equal(written.data.previous, old);
  assert.notEqual(written.data.current, old);
  assert.ok(rig.keys().current.equals(Buffer.from(written.data.current, 'base64')));
  assert.ok(rig.keys().previous.equals(Buffer.from(old, 'base64')));
});

test('a ticket: for dev-shell in the agent pod or a person\'s page, as the owner now; never setup, never the workspace\'s own pod', async() => {
  const agent = { class: 'agent', names: ['local---u-a'], admin: true };
  const person = { class: 'person', names: ['local---u-a'], admin: false };
  const other = { class: 'person', names: ['local---u-c'], admin: false };
  const pod = { class: 'workspace', workspace: 'lte-a', names: [], admin: false };
  const rig = proofRig({ caller: agent });
  const ask = (body) => rig.proofsRoute(['', 'lte-a'], null, body, {});

  // No key yet: 503, and dev-shell runs the command without a proof.
  await assert.rejects(ask({ origin: 'dev-shell' }), (e) => e.status === 503);
  await rig.proofKeyEnsure();
  const { ticket, expires } = await ask({ origin: 'dev-shell', conversation: 'agent-1' });
  const claims = proofVerify({
    crypto, keys: rig.keys(), proof: ticket, kind: PROOF_TICKET, workspace: 'lte-a', owner: 'local---u-a',
  });

  assert.deepEqual([claims.o, claims.p, claims.c], ['dev-shell', 'local---u-a', 'agent-1']);
  assert.ok(Date.parse(expires) > Date.now());
  for (const origin of ['setup', '', 'shell']) {
    await assert.rejects(ask({ origin }), (e) => e.status === 400, origin);
  }
  rig.it.caller = person;
  assert.equal(proofVerify({
    crypto, keys: rig.keys(), proof: (await ask({ origin: 'page' })).ticket, kind: PROOF_TICKET, workspace: 'lte-a', owner: 'local---u-a',
  }).o, 'page');
  await assert.rejects(ask({ origin: 'dev-shell' }), (e) => e.status === 403, 'a page is not dev-shell');
  rig.it.caller = other;
  await assert.rejects(ask({ origin: 'page' }), (e) => e.status === 403 && /not yours/.test(e.message));
  rig.it.caller = pod;
  await assert.rejects(ask({ origin: 'dev-shell' }), (e) => e.status === 403);
  // The owner is read now: a workspace handed to somebody else is theirs from the next ticket.
  rig.it.caller = agent;
  rig.it.owner = 'local---u-c';
  await assert.rejects(ask({ origin: 'dev-shell' }), (e) => e.status === 403);
  // Nobody's workspace: an administrator's.
  rig.it.owner = '';
  assert.equal(proofVerify({
    crypto, keys: rig.keys(), proof: (await ask({ origin: 'dev-shell' })).ticket, kind: PROOF_TICKET, workspace: 'lte-a', owner: '',
  }).p, '');
});

test('a setup step under the proof: minted at the exec, for the owner, as setup; without a key or without asking, the script as it is', async() => {
  const rig = proofRig();
  const target = { namespace: 'dev-lte-a', pod: 'p' };

  await rig.inWorkspacePod(target, 'lte-a', 'echo ONE', false, { proof: true });
  assert.equal(rig.it.execs.at(-1), 'echo ONE', 'no key: as it is');
  await rig.proofKeyEnsure();
  await rig.inWorkspacePod(target, 'lte-a', 'echo TWO', true);
  assert.equal(rig.it.execs.at(-1), 'echo TWO', 'not asked: as it is');
  await rig.inWorkspacePod(target, 'lte-a', 'echo THREE', true, { proof: true });
  const sent = rig.it.execs.at(-1);
  const ticket = /DEV_TICKET=(\S+)/.exec(sent)?.[1];

  assert.match(sent, /\/seed\/dev-proof run -- /);
  assert.ok(sent.endsWith('echo THREE'));
  assert.deepEqual((({ o, p, w }) => ({ o, p, w }))(proofVerify({
    crypto, keys: rig.keys(), proof: ticket, kind: PROOF_TICKET, workspace: 'lte-a', owner: 'local---u-a',
  })), { o: 'setup', p: 'local---u-a', w: 'lte-a' });
  assert.deepEqual(rig.it.logs, []);
});

/** wsRancherToken over a pod whose answers are given, and the person's kept token. */
function tokenRig({
  kept = null, answers = {}, handed = null, treeHolds = false, others = [], ...more
} = {}) {
  const it = { scripts: [], writes: [] };
  const deps = {
    INSTANCES,
    k8s:                       async(p) => (p === INSTANCES ? { items: [] } : { metadata: { labels: { 'dev.rancher.io/owner': 'local---u-a' } } }),
    wsPersonId:                async(owner) => (owner === 'local---u-a' ? 'u-a' : ''),
    personNamespaceTokenRead:  async({ userId }) => (userId === 'u-a' ? kept : null),
    personNamespaceTokenWrite: async(o) => it.writes.push(o),
    WS_PERSON_READER:          { namespace: 'dev-system', name: 'external-services-api' },
    PERSON_ID_TOKEN_SHAPE,
    wsTreeEnv:                 (ws) => (ws === 'lte-a' && treeHolds ? { text: 'A=1\nRANCHER_TOKEN=token-own:xyz\n', at: 1 } : null),
    firstWorkingTokenScript,
    rancherTokenScript,
    inWorkspacePod:            async(target, ws, script, asNode, opts) => {
      it.scripts.push({ script, opts });

      return Object.entries(answers).find(([marker]) => script.includes(marker))?.[1] || '';
    },
    wsSetup:              { tokens: new Map(handed ? [['lte-a', { token: handed, at: Date.now(), rancher: 'https://handed.example' }]] : []) },
    WS_TOKEN_KEEP_MS:     60_000,
    wsTokenOwnerMap:      () => new Map(),
    wsTokenOwnerSources:  () => others,
    workspaceDirs:        () => [],
    WORKSPACES_ROOT:      '/nowhere',
    fs,
    path,
    console:              { log: () => {} },
    ...more,
  };
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const run = new Function(...names, `${ fn('wsRancherToken') }\nreturn wsRancherToken;`)(...names.map((n) => deps[n]));

  return { it, run: () => run({ namespace: 'dev-lte-a', pod: 'p' }, 'lte-a', 'https://app.example') };
}

test('the person\'s kept token first, fetched by the helper under the proof: it is in no command, and kept as it is', async() => {
  const rig = tokenRig({ kept: { token: 'token-kept:abc', rancher: 'https://kept.example' }, answers: { 'HT=': 'token-kept:abc https://kept.example' } });

  assert.deepEqual(await rig.run(), {
    token: 'token-kept:abc', host: 'https://kept.example', handed: false, kept: true,
  });
  assert.equal(rig.it.scripts.length, 1);
  assert.ok(!rig.it.scripts[0].script.includes('token-kept'), 'the token is fetched in the pod, not sent to it');
  assert.ok(rig.it.scripts[0].script.includes('https://kept.example'));
  assert.deepEqual(rig.it.scripts[0].opts, { proof: true });
  assert.deepEqual(rig.it.writes, [], 'already kept');
});

test('another of the person\'s trees lends its token from its own .env, never through a link to somebody else\'s', async(t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-tree-env-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of ['lte-a-2', 'lte-a-3', 'lte-b']) {
    fs.mkdirSync(path.join(root, name));
  }
  fs.writeFileSync(path.join(root, 'lte-a-2/.env'), 'RANCHER_TOKEN=token-ana2:abc\n');
  fs.writeFileSync(path.join(root, 'lte-b/.env'), 'RANCHER_TOKEN=token-bo:abc\n');
  fs.symlinkSync('../lte-b/.env', path.join(root, 'lte-a-3/.env'));
  // eslint-disable-next-line no-new-func
  const wsTreeEnv = new Function('fs', 'path', 'WORKSPACES_ROOT', `${ fn('wsTreeEnv') }\nreturn wsTreeEnv;`)(fs, path, root);
  const rig = tokenRig({ others: ['lte-a-2', 'lte-a-3', 'lte-a-4'], wsTreeEnv, WORKSPACES_ROOT: root });

  await rig.run();
  assert.ok(rig.it.scripts.some((s) => s.script.includes('token-ana2:abc')));
  assert.ok(!rig.it.scripts.some((s) => s.script.includes('token-bo')));
});

test('a tree whose .env still holds its token is not given the kept one: it keeps its own until the migration moves it', async() => {
  const rig = tokenRig({
    kept: { token: 'token-kept:abc', rancher: 'https://kept.example' }, treeHolds: true, answers: { 'HT=': 'token-kept:abc https://kept.example', RANCHER_TOKEN: 'token-own:xyz' },
  });
  const found = await rig.run();

  assert.equal(found.token, 'token-own:xyz');
  assert.ok(!found.kept, 'prepared as before phase 1, with the token in .env');
  assert.ok(!rig.it.scripts.some((s) => s.script.includes('HT=')), 'the kept token is not asked for');
  assert.deepEqual(rig.it.writes, []);
});

test('a token a dashboard handed over that works is kept for its person, in place of a kept one that no longer answers', async() => {
  const rig = tokenRig({ kept: { token: 'token-dead:abc', rancher: '' }, handed: 'token-new:def', answers: { "T='token-new:def'": 'token-new:def https://handed.example' } });

  assert.deepEqual(await rig.run(), { token: 'token-new:def', host: 'https://handed.example', handed: true });
  assert.ok(rig.it.scripts.every((s) => s.opts?.proof === true), 'every token script runs under the proof');
  assert.deepEqual(rig.it.writes.map(({ userId, owner, token, rancher }) => ({
    userId, owner, token, rancher,
  })), [{
    userId: 'u-a', owner: 'local---u-a', token: 'token-new:def', rancher: 'https://handed.example',
  }]);
  // Nothing answers: nothing kept, and the dashboard is asked as before.
  const none = tokenRig({});

  assert.deepEqual(await none.run(), { token: '', host: '', handed: false });
  assert.deepEqual(none.it.writes, []);
});

test('the health check asks for attention once a ticket was used twice, and says how every other session is ended', () => {
  const credentials = { proofs: { redeemed: 9, reused: 1, lastReuse: { workspace: 'lte-a', owner: 'local---u-a', at: '2026-12-08T12:00:00.000Z' } } };
  const proofs = systemHealthProofs(credentials);

  assert.match(proofs.warn, /used twice, last in lte-a at 2026-12-08T12:00:00.000Z/);
  assert.match(proofs.warn, /POST \/system\/proof-key\/rotate/);
  assert.equal(systemHealthOf({ credentials }).attention, 1);
  assert.equal(systemHealthOf({ credentials: { proofs: { redeemed: 9, reused: 0 } } }).attention, 0);
  assert.equal(systemHealthProofs({ error: 'external-services-api could not be reached' }), null, 'not read is not a warning');
  // The service's own count, which names no person (multi-user P2.4).
  assert.ok(server.includes("maybe(extServices.call('/system/credentials', { service: true, what: 'credentials' })),"));
});

test('server.mjs: the broker among the terminal files, the Rancher helper in every tree, setup under the proof, and the proof never logged', () => {
  assert.match(server, /^const WS_TERMINAL_FILES = \[[^\]]*'dev-proof'\];$/m);
  const prepare = fn('wsPrepare');

  assert.ok(prepare.includes("credentialScript({ service: EXT_SERVICES_URL, github: !!helper })"));
  // The helper's way only with the person's token kept and the tree holding none; otherwise .env keeps it (R1, 2026-12-10).
  assert.match(prepare, /rancher: {7}found\.kept \? '' : rancher,\n {4}rancherHelper: !!found\.kept,/);
  assert.ok(prepare.includes("}), 'ENV-OK', false, { proof: true });"));
  assert.ok(prepare.includes('await inWorkspacePod(target, workspace, script, true, { proof: true })'), 'the checkout');
  // The proof header and the key are in no log line, and the key is in no answer.
  for (const line of server.split('\n').filter((l) => /console\.(log|error)/.test(l))) {
    assert.ok(!/x-dev-proof|wsProofKeys|DEV_TICKET|ticket\b/.test(line), line.trim());
  }
  assert.ok(server.includes("  proofKey();\n  setInterval(proofKey, 60_000);"));
});
