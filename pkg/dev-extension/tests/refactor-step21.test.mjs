// Step 21 of the data-model refactor: one artifact keeper, hygiene, a workspace's Rancher token deleted
// with it, and the earlier steps' one-release leftovers out (agents/docs/data-model/refactor-plan.md, step 21).
//
// What is held here:
//   - the artifact keeper: removeTree and the sweep keep a tree's artifacts with housekeeping.mjs's
//     captureArtifacts, once per delete, every kept set's tag in one shape; the agent pod's quarter-hourly
//     copy is a file that does nothing, and boot.sh, which runs it, is as it was;
//   - the token: server.mjs's own delete, teardown and sweep, run for real over a disk in a temporary
//     directory and a Rancher that answers as rancher/rancher's token handlers do, delete only the token
//     the workspace holds, by the token itself, never one another workspace holds, never by a list; a
//     failure is said and the delete goes on; no token's key is ever written to a log;
//   - each leftover's removal, statically: step 12's lease.json, step 13's PUT, step 14's number-only
//     topics and revision route (the number-only routes stay), step 17's name reading for an Installation;
//   - the identity backfill's second version, run for real;
//   - no Extension Studio lookup anywhere, and one DEV_API;
//   - the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  sweepHousekeeping, captureArtifacts, removeInside, capturedTag, artifactTag, TREE_AGE_FLOOR_MS,
} from '../dev-api/housekeeping.mjs';
import {
  tokenRevokeFor, tokenRevokeEnv, tokenRevokeName, tokenRevokeWhyKept, TOKEN_REVOKE_PREFIX, TOKEN_REVOKE_PERSON_PREFIX,
} from '../dev-api/token-revoke.mjs';
import {
  identityOf, identityBackfillLabels, identityFromName,
} from '../workspace-identity.mjs';
import { UI_AGG_STREAM_DEV_API } from '../ui-aggregator-stream.mjs';
import { RANCHER_ENV_NOTE } from '../workspace-provision.mjs';
import { uiAggDevApiUrl, uiAggDevApiPlainUrl } from '../ui-aggregator-write.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { step21Share, STEP21_SCATTERED, STEP17_DEV_API } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR } from './after-p5b-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const WS = 'dev.rancher.io/workspace';
const RANCHER = 'https://rancher.test';
const DEV_API_VALUE = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** A top-level `const x = {...};` or `[...]` of a source, from its head to the line that closes it. */
function constOf(text, head, close = '\n};\n') {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf(close, start) + close.length);
}

/** One line of a source that starts with `prefix`. */
function lineOf(text, prefix) {
  const at = text.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at, text.indexOf('\n', at));
}

/** Code from a source run with `stubs` in scope, answering `names`. */
function built(stubs, code, names) {
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(stubs), `${ code }\nreturn { ${ names.join(', ') } };`)(...Object.values(stubs));
}

/** A disk standing for /dev-workspaces, removed when the test ends. */
function disk(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'step21-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  return root;
}

/** A workspace's tree: its `.env` as a setup writes it, artifacts if any, and old enough for the sweep. */
function tree(root, name, { token = '', rancher = RANCHER, artifacts = {}, old = false } = {}) {
  const dir = path.join(root, name);

  fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true });
  if (token) {
    fs.writeFileSync(path.join(dir, '.env'), `API=${ rancher }\nRANCHER_URL=${ rancher }\nRANCHER_HOST_NAME=x\nRANCHER_TOKEN=${ token }\nHARNESS_PROJECT=${ name }\n`);
  }
  for (const [file, text] of Object.entries(artifacts)) {
    fs.mkdirSync(path.dirname(path.join(dir, 'artifacts', file)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'artifacts', file), text);
  }
  if (old) {
    const when = (Date.now() - TREE_AGE_FLOOR_MS - 60_000) / 1000;

    fs.utimesSync(dir, when, when);
  }

  return dir;
}

/** A command's exit code, as server.mjs's runForHousekeeping answers it. */
function run(cmd, args) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'ignore' });

    child.on('error', () => resolve(1));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/**
 * Rancher's token API as rancher/rancher v2.15.1 serves it (pkg/auth/tokens: api.go, manager.go): a bearer
 * token that is not a live token is a 401; GET and DELETE of `/v3/tokens/<id>` answer only for a token of the
 * same user (404 otherwise); a DELETE of the request's own token is refused (400, "Use logout instead") unless
 * that token is a derived one, which every token `POST /v3/tokens` mints is. A list is answered too, so that a
 * caller that asked for one would be seen doing it.
 */
function fakeRancher(tokens) {
  const calls = [];

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = init.method || 'GET';
    const bearer = /^Bearer ([^:]+):(.+)$/.exec(init.headers?.authorization || '');
    const me = bearer && tokens.get(bearer[1]);

    calls.push(`${ method } ${ u.origin }${ u.pathname }${ u.search }`);
    if (u.origin !== RANCHER) {
      throw new Error(`fetch failed: ${ u.origin } is not this Rancher`);
    }
    if (!me || me.key !== bearer[2]) {
      return new Response('{"message":"must authenticate"}', { status: 401 });
    }
    const one = /^\/v3\/tokens\/([^/]+)$/.exec(u.pathname);

    if (!one) {
      return Response.json({ data: [...tokens.entries()].filter(([, t]) => t.userId === me.userId).map(([id, t]) => ({ id, description: t.description })) });
    }
    const id = decodeURIComponent(one[1]);
    const it = tokens.get(id);

    if (!it || it.userId !== me.userId) {
      return new Response('{"message":"not found"}', { status: 404 });
    }
    if (method === 'GET') {
      return Response.json({
        id, name: id, description: it.description, userId: it.userId, isDerived: it.derived !== false, current: id === bearer[1] && it.derived === false,
      });
    }
    if (method === 'DELETE') {
      if (id === bearer[1] && me.derived === false) {
        return new Response('{"message":"Cannot delete token for current session. Use logout instead"}', { status: 400 });
      }
      tokens.delete(id);

      return new Response(null, { status: 204 });
    }

    return new Response('{}', { status: 405 });
  }

  return { fetch, calls, tokens };
}

/** A token minted for a workspace by the page (workspace-service.ts, handRancherToken): its value and its record. */
function minted(id, workspace, { userId = 'user-abc12', derived = true, description = `dev workspace ${ workspace }` } = {}) {
  const key = crypto.createHash('sha256').update(id).digest('hex').slice(0, 54).replace(/[^a-z0-9]/g, 'x');

  return { value: `${ id }:${ key }`, record: [id, { key, userId, description, derived }] };
}

// ── The artifact keeper ─────────────────────────────────────────────────────────────────────────

test('the one shape: every kept set\'s tag is capturedTag\'s, whatever the tree carried, with one capturedAt', () => {
  const at = '2026-11-15T12:00:00.000Z';
  const numbers = { issue: 0, pr: 40 };
  const shape = (text) => Object.keys(JSON.parse(text));

  // Nothing there, the sweep's live tag, the retired loop's tag, a set kept before, a tag nobody can read.
  for (const existing of [null, artifactTag('lte-pr-40', numbers, '2026-11-15T11:00:00.000Z'), '{"workspace":"lte-pr-40","keptBy":"live"}', `{"workspace":"lte-pr-40","issue":0,"pr":40,"capturedAt":"before"}`, '{"workspace":"lte-pr-40","capturedAt":"a","capturedAt":"b"}', 'garbage']) {
    const tag = capturedTag(existing, 'lte-pr-40', numbers, at);

    assert.deepEqual(shape(tag).slice(0, 3), ['workspace', 'issue', 'pr'], existing);
    assert.equal(shape(tag).at(-1), 'capturedAt', existing);
    assert.equal((tag.match(/"capturedAt"/g) || []).length, 1, `one capturedAt: ${ existing }`);
    assert.equal(JSON.parse(tag).capturedAt, at);
    assert.ok(!('keptBy' in JSON.parse(tag)), 'the retired loop\'s word is not carried');
  }
  // What a tag says is kept over the name's numbers: it may say what no name could.
  assert.deepEqual(JSON.parse(capturedTag('{"workspace":"chosen","issue":7}', 'lte-x', { issue: 0, pr: 0 }, at)), {
    workspace: 'chosen', issue: 7, pr: 0, capturedAt: at,
  });
});

test('removeTree keeps the artifacts with housekeeping\'s capture and takes the tree from here: no exec, no shell of its own', () => {
  const fn = fnOf(server, 'async function removeTree(');

  assert.match(fn, /const tokens = await tokenRevoke\.revoke\(name\)\.catch\(\(\) => \[\]\);\n\s+const artifacts = await captureArtifacts\(housekeepingDeps, name\)\.catch\(\(\) => false\);/);
  assert.match(fn, /await removeInside\(housekeepingDeps, WORKSPACES_ROOT, name\);/);
  assert.doesNotMatch(fn, /inAgent|agentPod|podExec|'\/bin\/sh'|set\.json|cp -a|sed -i/);
  // The sweep and removeTree work with one set of deps, so the two keep alike.
  assert.match(server, /const sweepOnce = singleFlight\(async\(\) => \{\n\s+const report = await sweepHousekeeping\(\{\n\s+\.\.\.housekeepingDeps,/);
  assert.match(constOf(server, 'const housekeepingDeps = {'), /root: {6}WORKSPACES_ROOT,[\s\S]*run: {7}runForHousekeeping,/);
  // Nothing else in dev-api or the page writes a kept set's tag: the page's capture went (it had no caller).
  assert.doesNotMatch(read('api.ts'), /captureWorkspaceArtifacts|removeWorkspaceTree|ARTIFACT_SETS_DIR|capturedAt/);
  assert.doesNotMatch(server, /capturedAt/);
  assert.match(read('dev-api/housekeeping.mjs'), /^export async function captureArtifacts\(deps, name\) \{$/m);
});

/**
 * server.mjs's own delete, teardown, tree removal, token revoker and keeps, over `root` and a cluster in which
 * `name`'s Installation and namespace exist until its DELETE; Rancher is `rancher`.
 */
function serverRig(root, rancher, { installations = [], holders = [] } = {}) {
  const calls = [];
  const logs = [];
  const live = new Set(installations);
  const kicked = [];
  const tokens = new Map();
  const stubs = {
    fs,
    path,
    spawn,
    Date,
    fetch:              rancher.fetch,
    console:            { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    WORKSPACES_ROOT:    root,
    WORKSPACE_NAME:     /^[a-z0-9][a-z0-9-]{0,40}$/,
    INSTANCES,
    LABEL_WORKSPACE:    WS,
    WS_DELETE_WAIT_MS:  60_000,
    CLEANUP_FINALIZER:  'appsplus.io/cleanup',
    PREVIEW_APP:        'dashboard-preview',
    NAMESPACE:          'dev-system',
    WS_SA:              'dev-workspace',
    TOOL_KINDS:         [],
    captureArtifacts,
    removeInside,
    tokenRevokeFor,
    tokenRevokeEnv,
    // The informer's copy: the Installations still there; `get` is null for one that is not.
    kube:               { get: (kind, name) => (kind === 'instances' ? (live.has(name) ? { metadata: { name } } : null) : undefined) },
    workspaceIdentity:  (name) => identityFromName(name),
    workspaceDirs:      () => fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name),
    wsSetup:            { tokens, prepared: new Map() },
    wsSetupForget:      () => {},
    heldConversations:  async() => [],
    endHeldConversation: async() => true,
    conversationProject: () => '',
    stopTool:           async() => null,
    failure:            (status, message) => Object.assign(new Error(message), { status }),
    wsDeletingMark:     (name, fields) => calls.push(`MARK ${ name } ${ fields.step || fields.error || '' }`),
    wsListMoved:        () => {},
    wsTeardownKick:     (name) => kicked.push(name),
    treeVolumesDelete:  async() => {},
    k8s:                async(p, init = {}) => {
      const method = init.method || 'GET';

      calls.push(`${ method } ${ p }`);
      const inst = p.startsWith(`${ INSTANCES }/`) ? decodeURIComponent(p.slice(INSTANCES.length + 1)) : '';
      const ns = /^\/api\/v1\/namespaces\/dev-([^/]+)$/.exec(p)?.[1];

      if (inst) {
        if (method === 'DELETE') {
          live.delete(inst);

          return {};
        }
        if (live.has(inst)) {
          return { metadata: { name: inst, labels: { [WS]: inst }, finalizers: [] } };
        }
      }
      if (ns && live.has(ns)) {
        return { metadata: { name: `dev-${ ns }`, labels: { [WS]: ns } } };
      }
      if (p.startsWith('/api/v1/pods?')) {
        return { items: [] };
      }
      // Multi-user P1.6: the tokens people keep in their own namespaces, none of them any of these workspaces'.
      if (p.startsWith('/api/v1/secrets?labelSelector=')) {
        return { items: [] };
      }
      if (method === 'DELETE' || method === 'PATCH') {
        return {};
      }
      throw Object.assign(new Error('not found'), { status: 404 });
    },
  };
  for (const [name, token] of holders) {
    tokens.set(name, { token, at: Date.now(), rancher: RANCHER });
  }
  const code = [
    server.slice(server.indexOf('function wsTokensHeld('), server.indexOf('\n}\n', server.indexOf('function wsKept(')) + 2),
    fnOf(server, 'async function workspaceDelete('),
    fnOf(server, 'async function wsTeardown('),
    fnOf(server, 'async function removeTree('),
    fnOf(server, 'function runForHousekeeping('),
    constOf(server, 'const housekeepingDeps = {'),
  ].join('\n');
  const api = built(stubs, code, ['workspaceDelete', 'wsTeardown', 'removeTree', 'tokenRevoke', 'wsKeeps', 'housekeepingDeps', 'wsTokensHeld']);

  return {
    ...api, calls, logs, kicked, live, handed: tokens,
  };
}

test('a delete keeps the artifacts once, in the one shape, and deletes the workspace\'s own token and nothing else', async(t) => {
  const root = disk(t);
  const mine = minted('token-mine1', 'lte-pr-40');
  const theirs = minted('token-other', 'lte-pr-41');
  const personal = minted('token-personal', '', { description: 'my laptop' });
  const rancher = fakeRancher(new Map([mine.record, theirs.record, personal.record]));

  tree(root, 'lte-pr-40', { token: mine.value, artifacts: { 'clip.webm': 'video', 'review/notes.md': 'notes', '.set.json': artifactTag('lte-pr-40', { issue: 0, pr: 40 }, '2026-11-15T11:00:00.000Z') } });
  tree(root, 'lte-pr-41', { token: theirs.value });
  const rig = serverRig(root, rancher, { installations: ['lte-pr-40', 'lte-pr-41'] });
  const answer = await rig.workspaceDelete('lte-pr-40', { tree: true });

  // The token, by itself: one GET of it and one DELETE, its own path; Rancher's list never read.
  assert.deepEqual(answer.tokens, [{ token: 'token-mine1', result: 'deleted' }]);
  assert.deepEqual(rancher.calls, [`GET ${ RANCHER }/v3/tokens/token-mine1`, `DELETE ${ RANCHER }/v3/tokens/token-mine1`]);
  assert.deepEqual([...rancher.tokens.keys()].sort(), ['token-other', 'token-personal'], 'every other token untouched');
  assert.equal(answer.deleted, true);
  assert.ok(rig.calls.includes(`DELETE ${ INSTANCES }/lte-pr-40`), 'the Installation went too');
  assert.deepEqual(rig.kicked, ['lte-pr-40'], 'and the tree is the teardown\'s');
  // The teardown: the pod is gone, so the tree goes now, its artifacts kept once.
  await rig.wsTeardown('lte-pr-40');
  const set = path.join(root, '.artifacts', 'lte-pr-40');
  const tag = fs.readFileSync(path.join(set, '.set.json'), 'utf8');

  assert.equal(fs.existsSync(path.join(root, 'lte-pr-40')), false, 'the tree is gone');
  assert.equal(fs.readFileSync(path.join(set, 'clip.webm'), 'utf8'), 'video');
  assert.equal(fs.readFileSync(path.join(set, 'review', 'notes.md'), 'utf8'), 'notes');
  assert.deepEqual(Object.keys(JSON.parse(tag)), ['workspace', 'issue', 'pr', 'taggedAt', 'capturedAt']);
  assert.equal((tag.match(/"capturedAt"/g) || []).length, 1);
  assert.equal(JSON.parse(tag).pr, 40);
  // Kept once: one removal of the tree, its token already gone (asked of nobody), the artifacts kept.
  assert.deepEqual(rig.wsKeeps.map((k) => [k.name, k.by, k.artifacts, k.tokens.map((x) => x.result).join(','), k.tree]), [
    ['lte-pr-40', 'delete', undefined, 'deleted', undefined],
    ['lte-pr-40', 'tree', 'kept', 'gone', 'gone'],
  ]);
  assert.equal(rancher.calls.length, 2, 'the tree\'s removal asked Rancher nothing more');
  // The other workspace is as it was, its token included.
  assert.equal(fs.existsSync(path.join(root, 'lte-pr-41', '.env')), true);
  assert.ok(rancher.tokens.has('token-other'));
  // No token's key in any log line, and the name said once.
  const key = mine.value.split(':')[1];

  assert.ok(!rig.logs.some((line) => line.includes(key)), 'never a key');
  assert.deepEqual(rig.logs.filter((line) => line.includes('token-mine1')), ['[dev-api] workspace lte-pr-40: its Rancher token token-mine1 deleted']);
});

test('a token another workspace holds stays; one minted for a gone workspace goes with its last holder; a person\'s own never goes', async(t) => {
  const root = disk(t);
  const shared = minted('token-shared', 'lte-pr-1');
  const inherited = minted('token-inherit', 'lte-pr-gone');
  const living = minted('token-living', 'lte-pr-2');
  const personal = minted('token-mine', '', { description: 'kubectl on my laptop' });
  const rancher = fakeRancher(new Map([shared.record, inherited.record, living.record, personal.record]));

  // A new workspace is given the newest working token of another tree (wsRancherToken), so one is in two.
  tree(root, 'lte-pr-1', { token: shared.value });
  tree(root, 'lte-pr-3', { token: shared.value });
  tree(root, 'lte-pr-4', { token: inherited.value });
  tree(root, 'lte-pr-5', { token: living.value });
  tree(root, 'lte-pr-2', {});
  tree(root, 'lte-pr-6', { token: personal.value });
  const rig = serverRig(root, rancher, { installations: ['lte-pr-1', 'lte-pr-2', 'lte-pr-3', 'lte-pr-4', 'lte-pr-5', 'lte-pr-6'] });

  assert.deepEqual((await rig.workspaceDelete('lte-pr-1')).tokens, [{ token: 'token-shared', result: 'shared' }]);
  assert.deepEqual(rancher.calls, [], 'not even asked: lte-pr-3 holds it');
  assert.ok(rig.logs.some((l) => /its Rancher token token-shared shared \(also held by lte-pr-3\)/.test(l)));
  // lte-pr-gone (no Installation, no tree) minted it; lte-pr-4 inherited it and is its last holder.
  assert.deepEqual((await rig.workspaceDelete('lte-pr-4')).tokens, [{ token: 'token-inherit', result: 'deleted' }]);
  // lte-pr-2 minted this one and is still there: it is lte-pr-2's, not lte-pr-5's to lose.
  assert.deepEqual((await rig.workspaceDelete('lte-pr-5')).tokens, [{ token: 'token-living', result: 'kept' }]);
  assert.ok(rancher.tokens.has('token-living'));
  // A token a person put in a .env by hand is not a workspace's, whoever holds it.
  assert.deepEqual((await rig.workspaceDelete('lte-pr-6')).tokens, [{ token: 'token-mine', result: 'kept' }]);
  assert.ok(rancher.tokens.has('token-mine'));
  assert.ok(rancher.tokens.has('token-shared'));
  assert.ok(!rancher.calls.some((c) => /\/v3\/tokens(\?|$)/.test(c)), 'no list, ever');
  assert.ok(rancher.calls.every((c) => c.startsWith('GET ') || c === `DELETE ${ RANCHER }/v3/tokens/token-inherit`), 'one DELETE in all');
});

test('a token handed over and not used yet goes too; a failure is said, and the delete goes on', async(t) => {
  const root = disk(t);
  const handed = minted('token-handed', 'lte-pr-7');
  const rancher = fakeRancher(new Map([handed.record]));
  // A setup still waiting: the token a dashboard handed over is in memory, its tree has no .env yet.
  const rig = serverRig(root, rancher, { installations: ['lte-pr-7'], holders: [['lte-pr-7', handed.value]] });

  tree(root, 'lte-pr-7', {});
  assert.deepEqual((await rig.workspaceDelete('lte-pr-7')).tokens, [{ token: 'token-handed', result: 'deleted' }]);
  assert.equal(rig.handed.has('lte-pr-7'), false, 'and forgotten');

  // Rancher refusing the delete, and Rancher not answering: said, never thrown, and the rest goes.
  for (const [name, fetch, why] of [
    ['lte-pr-8', async(url, init) => (init.method === 'DELETE' ? new Response('{}', { status: 500 }) : Response.json({ description: 'dev workspace lte-pr-8' })), /failed \(Rancher refused the delete\)/],
    ['lte-pr-9', async() => {
      throw new Error('getaddrinfo ENOTFOUND rancher.test');
    }, /failed \(getaddrinfo ENOTFOUND rancher\.test\)/],
  ]) {
    const token = minted(`token-${ name.slice(-1) }x`, name);
    const failing = serverRig(root, { fetch }, { installations: [name] });

    tree(root, name, { token: token.value });
    const answer = await failing.workspaceDelete(name, { tree: true });

    assert.equal(answer.deleted, true, name);
    assert.equal(answer.tokens[0].result, 'failed', name);
    assert.ok(failing.calls.includes(`DELETE ${ INSTANCES }/${ name }`), `${ name }: the Installation went anyway`);
    assert.ok(failing.logs.some((l) => why.test(l)), `${ name }: said`);
    assert.ok(!failing.logs.some((l) => l.includes(token.value.split(':')[1])), `${ name }: never the key`);
  }
  // No Rancher recorded with a token: nothing asked, said as failed.
  const nowhere = minted('token-nowhere', 'lte-pr-10');
  const noUrl = serverRig(root, rancher, { installations: ['lte-pr-10'] });

  tree(root, 'lte-pr-10', { token: nowhere.value, rancher: '' });
  fs.writeFileSync(path.join(root, 'lte-pr-10', '.env'), `RANCHER_TOKEN=${ nowhere.value }\n`);
  assert.deepEqual((await noUrl.workspaceDelete('lte-pr-10')).tokens, [{ token: 'token-nowhere', result: 'failed' }]);
});

test('a .env that is a link is not read: a tree is whatever last ran in it', async(t) => {
  const root = disk(t);
  const other = minted('token-linked', 'lte-pr-12');
  const rancher = fakeRancher(new Map([other.record]));

  tree(root, 'lte-pr-12', { token: other.value });
  tree(root, 'lte-pr-11', {});
  fs.symlinkSync(path.join(root, 'lte-pr-12', '.env'), path.join(root, 'lte-pr-11', '.env'));
  const rig = serverRig(root, rancher, { installations: ['lte-pr-11', 'lte-pr-12'] });

  assert.deepEqual((await rig.workspaceDelete('lte-pr-11')).tokens, []);
  assert.deepEqual(rancher.calls, []);
});

test('the sweep: a gone workspace\'s tree takes its token along before it goes, and keeps its artifacts once, in the one shape', async(t) => {
  const root = disk(t);
  const gone = minted('token-swept', 'lte-pr-30');
  const rancher = fakeRancher(new Map([gone.record]));
  const rig = serverRig(root, rancher);

  tree(root, 'lte-pr-30', { token: gone.value, artifacts: { 'a.png': 'png' } });
  tree(root, 'kept-one', {});
  const order = [];
  // Nothing sets a ctime back, so the sweep's clock runs ahead instead, past the age a tree must reach.
  const later = Date.now() + 2 * TREE_AGE_FLOOR_MS;
  const report = await sweepHousekeeping({
    ...rig.housekeepingDeps,
    now:           () => later,
    run:           async(cmd, args) => {
      order.push(cmd);

      return run(cmd, args);
    },
    listInstances: async() => ({ items: [{ metadata: { name: 'kept-one', labels: { [WS]: 'kept-one' } } }] }),
    readRegistrar: async() => ({ at: new Date(later).toISOString(), workspaces: [{ name: 'kept-one' }] }),
    readNamespace: async() => Promise.reject(Object.assign(new Error('gone'), { status: 404 })),
    readInstance:  async() => Promise.reject(Object.assign(new Error('gone'), { status: 404 })),
    revokeToken:   async(name) => {
      order.push(`revoke ${ name }`);

      return { tokens: (await rig.tokenRevoke.revoke(name)).map(({ token, result }) => ({ token, result })) };
    },
  });

  assert.deepEqual(report.trees, ['lte-pr-30']);
  assert.deepEqual(report.tokens, [{ name: 'lte-pr-30', tokens: [{ token: 'token-swept', result: 'deleted' }] }]);
  assert.deepEqual(order.slice(0, 2), ['revoke lte-pr-30', 'cp'], 'the token first, while the .env says which');
  assert.equal(order.filter((c) => c === 'cp').length, 1, 'kept once');
  const tag = JSON.parse(fs.readFileSync(path.join(root, '.artifacts', 'lte-pr-30', '.set.json'), 'utf8'));

  // The sweep tags a live tree's artifacts first (its `taggedAt`), and the capture keeps that tag, dated.
  assert.deepEqual(Object.keys(tag), ['workspace', 'issue', 'pr', 'taggedAt', 'capturedAt']);
  assert.equal(tag.pr, 30);
  assert.equal(fs.existsSync(path.join(root, 'lte-pr-30')), false);
  assert.equal(fs.existsSync(path.join(root, 'kept-one')), true);
  // server.mjs hands the sweep the same revoker.
  assert.match(server, /revokeToken: {7}async\(name\) => \(\{ tokens: \(await tokenRevoke\.revoke\(name\)\)\.map\(\(\{ token, result \}\) => \(\{ token, result \}\)\) \}\),/);
});

test('the revoker on its own: one delete however many ask, nothing asked twice, and a token that no longer authenticates is gone', async() => {
  const one = minted('token-once', 'lte-pr-50');
  const rancher = fakeRancher(new Map([one.record]));
  let slow = null;
  const revoker = tokenRevokeFor({
    held:    () => [{ token: one.value, rancher: RANCHER }],
    holders: () => [],
    gone:    () => false,
    fetch:   async(url, init) => {
      await slow;

      return rancher.fetch(url, init);
    },
  });

  slow = new Promise((resolve) => setTimeout(resolve, 20));
  const [a, b] = await Promise.all([revoker.revoke('lte-pr-50'), revoker.revoke('lte-pr-50')]);

  assert.deepEqual([a, b].map((x) => x[0].result), ['deleted', 'deleted'], 'two asks at once share one delete');
  assert.equal(rancher.calls.length, 2);
  assert.deepEqual((await revoker.revoke('lte-pr-50'))[0], { token: 'token-once', result: 'gone', why: 'deleted already' });
  assert.equal(rancher.calls.length, 2, 'not asked again');
  // Another process, which did not delete it: Rancher says it no longer authenticates.
  const later = tokenRevokeFor({
    held: () => [{ token: one.value, rancher: RANCHER }], holders: () => [], gone: () => false, fetch: rancher.fetch,
  });

  assert.equal((await later.revoke('lte-pr-50'))[0].result, 'gone');
  // A session token (not derived) asking to delete itself is refused by Rancher, and said.
  const session = minted('token-session', 'lte-pr-51', { derived: false });
  const own = fakeRancher(new Map([session.record]));
  const refused = tokenRevokeFor({
    held: () => [{ token: session.value, rancher: RANCHER }], holders: () => [], gone: () => false, fetch: own.fetch,
  });

  assert.deepEqual((await refused.revoke('lte-pr-51'))[0], {
    token: 'token-session', result: 'failed', status: 400, why: 'Rancher refused the delete',
  });
});

test('the pieces: a .env read, a token\'s name, and which description goes with which workspace', () => {
  assert.deepEqual(tokenRevokeEnv('API=x\nRANCHER_URL=https://r.example\nRANCHER_TOKEN=token-ab12c:abcdef0123\n'), { token: 'token-ab12c:abcdef0123', rancher: 'https://r.example' });
  assert.equal(tokenRevokeEnv('RANCHER_TOKEN=\n'), null);
  assert.equal(tokenRevokeEnv('RANCHER_TOKEN=$(rm -rf /)\n'), null, 'only a token\'s shape');
  // Multi-user P1.6a: a tree whose .env has the note in place of the token holds none, and there is nothing in it to delete.
  assert.equal(tokenRevokeEnv(`RANCHER_URL=https://r.example\n${ RANCHER_ENV_NOTE }\n`), null);
  assert.equal(tokenRevokeName('token-ab12c:abcdef0123'), 'token-ab12c');
  assert.equal(tokenRevokeName('nope'), '');
  const gone = (w) => w === 'lte-old';

  assert.equal(tokenRevokeWhyKept('dev workspace lte-x', 'lte-x', gone), '');
  assert.equal(tokenRevokeWhyKept('dev workspace lte-old', 'lte-x', gone), '');
  assert.equal(tokenRevokeWhyKept('dev workspace lte-y', 'lte-x', gone), 'it was minted for lte-y, which is still there');
  assert.equal(tokenRevokeWhyKept('Extension Studio agent terminal', 'lte-x', gone), 'it was not minted for a workspace');
  assert.equal(tokenRevokeWhyKept('', 'lte-x', gone), 'it was not minted for a workspace');
  // Multi-user P1.6: a person's one token, minted as `dev workspaces <owner>`, goes with no workspace.
  assert.equal(tokenRevokeWhyKept('dev workspaces local---user-abc12', 'lte-x', gone), 'it is its person\'s workspace token, kept for all their workspaces');
  assert.equal(tokenRevokeWhyKept('dev workspaces lte-x', 'lte-x', gone), 'it is its person\'s workspace token, kept for all their workspaces');
  // The page mints with exactly the descriptions this reads: the person's when the claim names them, else the old one.
  assert.match(read('workspace-service.ts'), /description: owner \? `dev workspaces \$\{ owner \}` : `dev workspace \$\{ name \}`, ttl: 0/);
  assert.equal(TOKEN_REVOKE_PREFIX, 'dev workspace ');
  assert.equal(TOKEN_REVOKE_PERSON_PREFIX, 'dev workspaces ');
  // dev-api asks for one token by its name and never lists them: no `/v3/tokens` without an id in its code.
  const code = (text) => text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
  const revoker = code(read('dev-api/token-revoke.mjs'));

  assert.match(revoker, /\/v3\/tokens\/\$\{ encodeURIComponent\(id\) \}/);
  assert.doesNotMatch(`${ revoker }\n${ code(server) }`, /\/v3\/tokens[`'"?]/);
});

test('every delete path takes the token: the DELETE route, the tree\'s removal, the sweep; and the answer and keeps say what became of it', () => {
  const del = fnOf(server, 'async function workspaceDelete(');

  // Read before the handed token is forgotten, awaited after the rest, never thrown.
  assert.ok(del.indexOf('const revoking = tokenRevoke.revoke(name, wsTokensHeld(name)).catch(() => []);') < del.indexOf('wsSetup.tokens.delete(name);'));
  assert.match(del, /const tokens = await revoking;\n\n\s+wsKept\(\{ name, by: 'delete', tokens \}\);/);
  assert.match(del, /tokens: {8}tokens\.map\(\(\{ token, result \}\) => \(\{ token, result \}\)\),/);
  assert.match(fnOf(server, 'async function wsTeardown('), /await removeTree\(name\);/);
  assert.match(server, /await removeTree\(name, 'again'\);/);
  assert.match(server, /keeps: {8}wsKeeps,/);
  const spec = server.slice(server.indexOf("'/workspaces/{name}': {"), server.indexOf("'/workspaces/{name}': {") + 2000);

  assert.match(spec, /the Rancher token minted for it, deleted by the token itself/);
  assert.match(server.slice(server.indexOf("'/housekeeping': {")), /^'\/housekeeping': \{[\s\S]*?`keeps` is this process/);
  // The housekeeping module's sweep takes the hook before the capture.
  const sweep = fnOf(read('dev-api/housekeeping.mjs'), 'export async function sweepHousekeeping(');

  assert.ok(sweep.indexOf('deps.revokeToken') < sweep.indexOf('captureArtifacts(deps, name)'));
});

// ── The agent pod's quarter-hourly copy ─────────────────────────────────────────────────────────

test('the agent pod\'s 15-minute artifact loop does nothing: keep-artifacts.sh is a no-op, and boot.sh is as it was', (t) => {
  const root = disk(t);

  tree(root, 'lte-pr-60', { artifacts: { 'clip.webm': 'video' } });
  const ran = spawnSync('sh', [path.join(PKG, 'seed', 'agent', 'keep-artifacts.sh'), root], { encoding: 'utf8' });

  assert.equal(ran.status, 0);
  assert.equal(ran.stdout, '');
  assert.equal(fs.existsSync(path.join(root, '.artifacts')), false, 'nothing kept, nothing made');
  // boot.sh still runs it on its loop; boot.sh and tmux.conf are byte for byte as they were, so the agent
  // pod does not roll (agent.ts, agentBootVersion).
  const boot = read('seed/agent/boot.sh');
  const file = (name) => sha(fs.readFileSync(path.join(PKG, name)));

  assert.match(boot, /\/bin\/sh \/seed\/keep-artifacts\.sh \/workspaces 2>&1 \|\| true\n\s+sleep 900/);
  assert.equal(file('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  // terminal-tools.sh rolls no pod since 2026-12-07 (agent.ts agentBootVersion); multi-user P3.2 added TOOLS_SHARED to it.
  assert.equal(file('seed/terminal-tools.sh'), 'd3b6170bef3057f336f5b699886651e0be4d7c0544b746a63ab3c2fd0bda8e92');
  assert.equal(file('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
  // The seed the page ships carries the no-op.
  assert.match(read('seed.generated.ts'), /"keep-artifacts\.sh": "#!\/bin\/sh\\n# Retired in step 21[^"]*\\nexit 0\\n"/);
});

// ── The leftovers ───────────────────────────────────────────────────────────────────────────────

test('step 12\'s leftovers: no lease.json, no mirror, no 0.3.795 holder; the shadow\'s recorder is the keeper\'s', () => {
  const keeper = read('dev-api/holder-lease.mjs').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '');

  assert.doesNotMatch(keeper, /legacy|lease\.json|olderHolder|mirror\(|unmirror/);
  assert.doesNotMatch(server, /autoPath\('lease\.json'\)|older-holder|target\.legacy|olderHolder/);
  assert.match(fnOf(server, 'function shadowAnswer('), /recorder: {3}holderLease\.holderPod\(\),/);
  assert.doesNotMatch(read('dev-api/write-forward.mjs'), /older-holder/);
});

test('step 13\'s leftover: C4a\'s PUT /prefs, its spec, its piece of caller-writes.mjs and of c4-share', () => {
  // (Multi-user P2.11's PUT under /prefs/ is a layout's, /prefs/<owner>/layout.)
  assert.doesNotMatch(server, /\['PUT', \/\^\\\/prefs\\\/\(\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\)\$\/|callerWritesFor|callerWrites\.prefs|operationId: 'writePrefs'/);
  assert.doesNotMatch(read('dev-api/caller-writes.mjs'), /function callerWritesFor|PUT \/prefs\/<owner> {7}/);
  assert.match(read('dev-api/caller-writes.mjs'), /export function callerWritePrefs\(/, 'the PATCH still builds its ConfigMap with it');
  assert.doesNotMatch(read('tests/c4-share.mjs').replace(/^\/\/.*$/gm, ''), /callerWritesFor|callerWrites\.prefs|'PUT'/);
  // The aggregator never forwarded it since step 13; nothing to change there.
  assert.doesNotMatch(read('ui-aggregator-api/dev-api-writes.mjs'), /'PUT \/prefs/);
});

test('step 14\'s leftovers: the number-only topics and the revision route; the number-only routes the skills call stay', () => {
  const watchable = constOf(server, 'const WATCHABLE = [', '\n];\n');

  assert.doesNotMatch(watchable, /my-work\\\/pr\\\/\\d\+\\\/(comments|review-run)/);
  assert.match(watchable, /\[\/\^\\\/my-work\\\/pr\\\/\[\\w\.-\]\+\\\/\[\\w\.-\]\+\\\/\\d\+\\\/review\$\/, 15_000\],/);
  assert.match(fnOf(server, 'function reviewPublish('), /hubPublish\(\(p\) => p\.toLowerCase\(\) === topic\);/);
  assert.doesNotMatch(server, /comments\\\/revision|\/comments\/revision'|prCommentsRevision|reviewDocs\.stat/);
  assert.doesNotMatch(read('dev-api/review-docs.mjs'), /function stat\(/);
  // The aliases the skills in ai-skills-priv call by number are all still served.
  for (const [method, route] of [['GET', ''], ['GET', '/comments'], ['POST', '/comments'], ['PUT', '/comments\\/(\\d+)'], ['POST', '/reply-draft'], ['GET', '/threads'], ['GET', '/ci'], ['GET', '/ci\\/(\\d+)'], ['GET', '/review-run']]) {
    const head = `['${ method }', /^\\/my-work\\/pr\\/(\\d+)${ route.replace(/^\//, '\\/') }$/,`;

    assert.ok(server.includes(head), head);
  }
});

test('step 17\'s leftover: an Installation is what its labels say; a name is read only for what has no Installation', () => {
  const unlabelled = {
    metadata: { name: 'lte-pr-123', labels: { [WS]: 'lte-pr-123' } }, spec: { app: 'lte-workspace' },
  };

  assert.deepEqual(identityOf(unlabelled), {
    kind: 'other', pr: 0, issue: 0, bug: '', leased: true, labelled: false,
  });
  assert.equal(identityOf({ ...unlabelled, spec: { app: 'rancher-dev' } }).leased, false);
  // A tree, a gone workspace's stage, a row with no identity: by the name, the one rule.
  assert.deepEqual(identityOf({ name: 'lte-pr-123' }), {
    kind: 'review', pr: 123, issue: 0, bug: '', leased: true, labelled: false,
  });
  // The backfill still labels an unlabelled Installation from its name: that is what it is for.
  assert.deepEqual(identityBackfillLabels(unlabelled), {
    'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '123', 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'true',
  });
  assert.doesNotMatch(fnOf(read('workspace-identity.mjs'), 'export function identityOf('), /identityFromName\(labels|thing\.metadata\.name/);
  // B4c's pinned automation-events.mjs keeps its own name rule until its switch.
  // Re-pinned 2026-12-03 (our fork): a comment's author says whether it is a Bot (COMMENT), for snooze's bot check.
  assert.equal(sha(read('dev-api/automation-events.mjs')), '659f55c43c462224935346f71c64037b769ec3c19ff30004863856d465108b0a');
});

/** identityBackfill from server.mjs over `items`, with its record on a disk in a temporary directory. */
function backfill(items, dir) {
  const patches = [];
  const stubs = {
    auto:            { holder: true },
    kube:            { list: (kind) => (kind === 'instances' ? items : null) },
    autoPath:        (...parts) => path.join(dir, ...parts),
    autoReadJson:    (file, fallback) => {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return fallback;
      }
    },
    autoWriteJson:   (file, value) => fs.writeFileSync(file, JSON.stringify(value)),
    identityBackfillLabels,
    LABEL_WORKSPACE: WS,
    PREVIEW_APP:     'dashboard-preview',
    DEFAULT_REPO:    'rancher/dashboard',
    INSTANCES,
    AUTO_HOST:       'dev-api-a',
    console:         { log: () => {}, error: () => {} },
    setTimeout:      () => 0,
    k8s:             async(url, init) => {
      const name = decodeURIComponent(url.slice(INSTANCES.length + 1));
      const inst = items.find((i) => i.metadata.name === name);

      patches.push(name);
      Object.assign(inst.metadata.labels, JSON.parse(init.body).metadata.labels);

      return inst;
    },
  };
  const at = server.indexOf('const IDENTITY_BACKFILL_VERSION = ');
  const code = server.slice(at, server.indexOf('\n}\n', server.indexOf('function identityBackfillReport(', at)) + 2);

  return { ...built(stubs, code, ['identityBackfill', 'IDENTITY_BACKFILL_VERSION']), patches };
}

test('the backfill runs once more: version 2, so an Installation an older dev-api made after version 1 is labelled', async(t) => {
  const dir = disk(t);
  const labelled = {
    metadata: {
      name: 'lte-pr-1', labels: {
        [WS]: 'lte-pr-1', 'dev.rancher.io/kind': 'review', 'dev.rancher.io/pr': '1', 'dev.rancher.io/repo': 'rancher__dashboard', 'dev.rancher.io/leased': 'true',
      },
    },
    spec: { app: 'lte-workspace' },
  };
  const made = { metadata: { name: 'lte-issue-9', labels: { [WS]: 'lte-issue-9' } }, spec: { app: 'lte-workspace' } };

  // What version 1 recorded on the live disk: done.
  fs.writeFileSync(path.join(dir, 'identity-labels.json'), JSON.stringify({ version: 1, done: true, counts: {} }));
  const b = backfill([labelled, made], dir);

  assert.equal(b.IDENTITY_BACKFILL_VERSION, 2);
  const record = await b.identityBackfill();

  assert.deepEqual(b.patches, ['lte-issue-9'], 'version 1\'s record is not this version\'s: it runs, and patches what lacks a label');
  assert.equal(record.version, 2);
  assert.equal(record.done, true);
  assert.equal(identityOf(made).issue, 9);
  // Recorded: a later holder or a restart finds version 2 done and runs nothing.
  const again = backfill([labelled, made], dir);

  assert.equal((await again.identityBackfill()).version, 2);
  assert.deepEqual(again.patches, []);
});

// ── Hygiene ─────────────────────────────────────────────────────────────────────────────────────

/** Every file of the extension's own code: the page, dev-api, the other two services and the seeds. */
function codeFiles() {
  const skip = /(^|\/)(node_modules|\.shell|tests|dist|dist-pkg)(\/|$)|\.generated\.ts$/;

  return fs.readdirSync(PKG, { recursive: true })
    .map((f) => String(f))
    .filter((f) => !skip.test(f) && /\.(ts|mjs|js|vue|sh|py)$/.test(f));
}

test('no Extension Studio lookup anywhere: no pod, namespace, Deployment or Secret of it is asked for, and no window alias', () => {
  // What may still say `extension-studio`, and why: the node's directories keep their name on a cluster that has
  // them (the agents' conversations and the github-browser's login are there; node-folders.mjs), the agent pod's env
  // var stays until its spec has to change (a change rolls the pod), and two names a browser has stored under.
  const kept = [
    /\/var\/lib\/rancher\/extension-studio\//,
    /NODE_ROOT_FIRST = '\/var\/lib\/rancher\/extension-studio';/,
    /EXTENSION_STUDIO_API', value: 'http:\/\/extension-studio-api:8006'/,
    /'extension-studio-agent-overlay'/,
    /'extension-studio\.agent\.drawer'/,
  ];
  const found = [];

  // Code, not comments: a comment may say where something used to be, which is history, not a lookup.
  for (const file of codeFiles()) {
    read(file).split('\n').forEach((line, i) => {
      if (/extension-studio/.test(line) && !/^\s*(\/\/|\*|\/\*|#)/.test(line) && !kept.some((k) => k.test(line))) {
        found.push(`${ file }:${ i + 1 }: ${ line.trim() }`);
      }
    });
  }
  assert.deepEqual(found, []);
  for (const file of codeFiles()) {
    const code = read(file).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*|#)/.test(line)).join('\n');

    assert.doesNotMatch(code, /__extensionStudio|extension-studio:ready|STUDIO_NS\b|STUDIO_AGENT_NAMESPACE|STUDIO_GLOBAL|LEGACY_GLOBAL|retireStudioAgent/, file);
  }
  // dev-api looks for the agent pod in its own namespace alone, and says once when there is none.
  const agentPod = fnOf(server, 'async function agentPod(');

  assert.equal((agentPod.match(/k8s\(/g) || []).length, 1);
  assert.match(agentPod, /\/api\/v1\/namespaces\/\$\{ AGENT_NAMESPACE \}\/pods\?labelSelector=app%3D\$\{ AGENT_APP \}/);
  // The agent seed's credential reads its own namespace's Secret, with no second name for Studio's.
  assert.doesNotMatch(read('seed/agent/rancher-credential.sh').replace(/^#.*$/gm, ''), /extension-studio/);
});

test('the window\'s agents API is `__agents` alone: what the page installs and what it waits for, run with a window that minds its methods\' `this`', async() => {
  const conversations = read('conversations.ts');
  const code = [
    lineOf(conversations, 'export const AGENTS_GLOBAL ='),
    lineOf(conversations, 'export const AGENTS_READY_EVENT ='),
    fnOf(conversations, 'export function studioApi(').replace(/: StudioBrowserApi \| null/g, '').replace(/ as unknown as Record<string, unknown>/, '').replace(/ as StudioBrowserApi \| undefined/, ''),
    fnOf(conversations, 'export function waitForStudio(').replace(/: Promise<StudioBrowserApi \| null>/, '').replace(/timeoutMs = 15000/, 'timeoutMs = 50')
      .replace(/<StudioBrowserApi \| null>|: ReturnType<typeof set(Interval|Timeout)> \| null|\(api: StudioBrowserApi \| null\)/g, (m) => (m.startsWith('(api') ? '(api)' : '')),
  ].join('\n').replace(/export /g, '');
  // Chrome's EventTarget methods throw "Illegal invocation" when called with another `this`.
  const listeners = new Map();
  const window = {};

  window.addEventListener = function(type, fn) {
    if (this !== window) {
      throw new TypeError('Illegal invocation');
    }
    listeners.set(type, fn);
  };
  window.removeEventListener = function(type) {
    if (this !== window) {
      throw new TypeError('Illegal invocation');
    }
    listeners.delete(type);
  };
  const { studioApi, waitForStudio } = built({ window }, code, ['studioApi', 'waitForStudio']);
  const api = { terminal: { component: {} } };

  window.__extensionStudio = api;
  assert.equal(studioApi(), null, 'Extension Studio\'s name is no longer read');
  assert.equal(await waitForStudio(), null);
  assert.deepEqual([...listeners.keys()], [], 'and its listener let go');
  const waiting = waitForStudio();

  assert.deepEqual([...listeners.keys()], ['agents:ready'], 'one event, this extension\'s');
  window.__agents = api;
  listeners.get('agents:ready')();
  assert.equal(await waiting, api);
  // public-api.ts installs it under the one name and fires the one event.
  const install = read('public-api.ts');

  assert.match(install, /w\[AGENTS_GLOBAL\] = api;\n\s+window\.dispatchEvent\(new CustomEvent\(AGENTS_READY_EVENT, \{ detail: api \}\)\);\n\n\s+return api;/);
});

test('one DEV_API: api.ts exports it, every page module reaches dev-api by it, and the two pure road modules agree with it', () => {
  const api = read('api.ts');
  const code = [
    lineOf(api, 'const DEFAULT_CLUSTER ='),
    fnOf(api, 'export function clusterBase('),
    lineOf(api, 'const PROXIED_API ='),
    lineOf(api, 'export const DEV_SYSTEM_NAMESPACE ='),
    fnOf(api, 'export function devApiOn('),
    lineOf(api, 'export const DEV_API ='),
  ].join('\n').replace(/export /g, '').replace(/: string/g, '');
  const { DEV_API, devApiOn } = built({}, code, ['DEV_API', 'devApiOn']);

  assert.equal(DEV_API, DEV_API_VALUE);
  assert.equal(devApiOn('c-m-abc'), '/k8s/clusters/c-m-abc/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy');
  // Defined after the namespace it reads as the module loads.
  assert.ok(api.indexOf('export const DEV_API =') > api.indexOf('export const DEV_SYSTEM_NAMESPACE ='));
  // The pure .mjs road modules, which node runs without the page, carry the same path.
  assert.equal(UI_AGG_STREAM_DEV_API, DEV_API);
  assert.deepEqual(uiAggDevApiUrl(`${ DEV_API }/prefs/me`)?.route, '/prefs/me');
  // Since P1.3 devFetch takes either form back to this one, so a URL from the byte helper still has its road chosen there.
  assert.equal(uiAggDevApiPlainUrl(uiAggDevApiUrl(`${ DEV_API }/share/ws/dashboard.tar.gz?base=%2F`).url), `${ DEV_API }/share/ws/dashboard.tar.gz?base=%2F`);
  // Nobody else builds it: no other `const DEV_API =`, and dev-api's service path in code only in api.ts
  // and the two road modules (comments that name it are not code).
  const page = codeFiles().filter((f) => !/^(dev-api|ext-api|ui-aggregator-api|seed|agent-seed|scripts)\//.test(f));
  const defining = page.filter((f) => /const DEV_API\s*=/.test(read(f)));

  assert.deepEqual(defining, ['api.ts']);
  const building = page.filter((f) => read(f).split('\n').some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /dev-api:8080/.test(line)));

  assert.deepEqual(building.sort(), ['api.ts', 'ui-aggregator-stream.mjs', 'ui-aggregator-write.mjs']);
  for (const file of ['reviews.ts', 'github-store.ts', 'workspace-service.ts', 'events.ts', 'conversations.ts', 'ranchers.ts', 'github.ts', 'prefs.ts', 'pod-state.ts', 'previews.ts']) {
    assert.match(read(file), /^import \{[^}]*\bDEV_API\b[^}]*\} from '\.\/api';$/m, file);
    assert.match(read(file), /\$\{ DEV_API \}/, file);
  }
  assert.doesNotMatch(read('conversations.ts'), /STUDIO_CLUSTER/);
  // A workspace's media stays with its own cluster's dev-api, which has its tree; since P1.3 the local one's
  // through the byte helper, which leaves another cluster's as it is.
  assert.match(fnOf(api, 'function workspaceMediaBase('), /return devApiLoadUrl\(`\$\{ devApiOn\(currentCluster\) \}\/workspace\/\$\{ path \}\/media`\);/);
  // The byte URLs a browser loads by itself are spelled by one helper (P1.3): reviews.ts' devApiUrl, and the share tarball.
  const reviews = read('reviews.ts');

  assert.match(fnOf(reviews, 'export function devApiUrl('), /return devApiLoadUrl\(`\$\{ DEV_API \}\$\{ path\.startsWith\('\/'\) \? path : `\/\$\{ path \}` \}`\);/);
  assert.match(fnOf(reviews, 'export function ghAssetUrl('), /return devApiUrl\(`\/my-work\/gh-asset\?url=/);
  assert.match(fnOf(reviews, 'export function artifactUrl('), /return devApiUrl\(`\/my-work\/pr\/\$\{ num \}\/artifact\?path=/);
  assert.match(fnOf(read('previews.ts'), 'export function shareTarballUrl('), /\$\{ devApiLoadUrl\(`\$\{ DEV_API \}\/share\/\$\{ workspace \}\/\$\{ kind \}\.tar\.gz\$\{ query \}`\) \}/);
});

// ── Sizes ───────────────────────────────────────────────────────────────────────────────────────

test('the sizes: dev-api as sent under its budget and grown by step 21\'s pieces alone; the aggregator untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.equal(agg - AFTER_P5B_AGGREGATOR, 91_420, 'ui-aggregator-api as the PUT carries it, as step 14 left it: 580 bytes left of 92,000 (what came after Phase 5b measured out)');
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // About 412,700 since P1 put the settings, a tool's own password and the aggregator's names in (2026-11-28).
  // About 420,000 since Next up's links, milestones and board rule (2026-12-01): its line moved to 425,000.
  // About 438,400 since the Releases page's route (2026-12-04): its line moved to 445,000.
  // About 452,700 since multi-user's route guard (phase 1's P1.1, 2026-12-08): its line moved to 460,000.
  // About 483,000 since multi-user phase 1's second wave (the migrations, the proof's wiring, the tree links; 2026-12-08): its line moved to 495,000.
  // About 499,000 since multi-user phase 1's third wave (the NetworkPolicies, the grants migration, the workspace image's publication; 2026-12-08): its line moved to 515,000.
  // About 515,700 with main's workspace start merged in (2026-12-10): main's own growth (about 4,850, for which main
  // moved its line from 445,000 to 450,000) took it past 515,000, so its line moved by main's same 5,000, to 520,000.
  // The budget is 900,000.
  // Multi-user phase 2's soft line (decision 5), as P2.0 moved the six live dev pins to.
  // Multi-user phase 3 (its decision 11, 2026-12-11): about 593,200 as sent in R1's wave 3, about 607,000 after R1 by its
  // plan's estimate: its line moved to 640,000.
  // Multi-user phase 5 (Q1, 2026-12-12): about 622,100 before phase 5, whose People, projects, PV/PVC, admission, and
  // downstream proof additions put R1 near 653,000 as sent: its line moved to 700,000.
  // Live hooks phase 2 (LH2.0, 2026-12-13): about 669,800 before live hooks phase 2, whose hook store, versioning,
  // validator, rate limiter, private hooks workspace, and guide put dev-api near 710,000 as sent: its line moved to 760,000.
  assert.ok(devApiAsSent() < 760_000, 'about 318,000 as step 17 left it, about 332,600 since live dev\'s Phase 5a, about 348,400 since its Phase 5b, about 358,600 since its Phase 5c, about 376,300 since the browser contexts and the GitHub sign-in (2026-11-19), about 392,400 since the CLI launch options (2026-11-20), and about 400,100 since the workspace ordering & needs-reviewer stage (2026-11-24), about 430,000 since the Assistant, its feed and its suggested work (2026-12-02), and about 438,400 since the Releases page (2026-12-04), and about 447,300 since a workspace\'s start (2026-12-09), about 515,700 before multi-user phase 2, about 581,000 after it');
  const devSource = devApiSource();
  const share = step21Share(devSource);

  assert.ok(share > 4_000 && share < 8_000, `step 21's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= STEP17_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it step 21's`);
  for (const name of ['function tokenRevokeFor(', 'function wsTokensHeld(', 'function wsKept(', 'async function captureArtifacts(', 'async function removeInside(']) {
    assert.ok(devSource.includes(name), name);
  }
  for (const gone of ['function callerWritesFor(', "'lease.json'", 'extension-studio-agent', 'comments/revision']) {
    assert.ok(!devSource.includes(gone), gone);
  }
});
