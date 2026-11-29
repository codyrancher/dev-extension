// Step 13 of the data-model refactor: a person's preferences written by key (CO-8), its "owner on writes"
// half skipped (one person per cluster).
//
// What is tested, and against what:
//   - the operations (prefs-patch.mjs), as dev-api and the page both apply them;
//   - dev-api's writer (dev-api/prefs-writes.mjs) against an apiserver in memory that keeps
//     resourceVersions: what is stored, what is answered, the turns in one process, the 409 retry
//     between two, the publish;
//   - server.mjs's own pieces, run for real: the writer's instance and its publish, the PATCH and GET
//     routes and the floor for /prefs/<owner>, over the hub (pump, hubPublish, join) on a fake clock, with
//     two tabs of the same person watching;
//   - the page: prefs.ts run for real (node's type stripping) over stubs of devFetch and the socket, the
//     seen marks' block of workspace-status.ts over Vue's own reactivity, and focus.ts's operations;
//   - statically: every page site that writes the preferences, the aggregator's allowlist, step 12's
//     forwarding, and the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reactive, computed } from '@vue/reactivity';
import {
  PREFS_PATCH_FIELDS, PREFS_PATCH_MAX, prefsPatchPath, prefsPatchCheck, prefsPatchApply, prefsPatchGet,
} from '../prefs-patch.mjs';
import { prefsWritesFor, prefsWriteStored, PREFS_WRITE_TRIES } from '../dev-api/prefs-writes.mjs';
import { CALLER_WRITE_PREFS_BY } from '../dev-api/caller-writes.mjs';
import { writeForwardWanted } from '../dev-api/write-forward.mjs';
import { uiAggDevApiAllowed, UI_AGG_DEV_API_WRITES } from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggOwnerName } from '../ui-aggregator-api/owner-name.mjs';
import { newsOf } from '../dev-api/news.mjs';
import { HUB_LINGER_MS, hubReadIn } from '../dev-api/hub-pace.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { step13Share, STEP13_SCATTERED, STEP12_DEV_API } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED, STEP14_AGGREGATOR } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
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
const NS = 'dev-system';
const AT = `/api/v1/namespaces/${ NS }/configmaps`;
const ME = 'local---user-abc12';
const failure = (status, message) => Object.assign(new Error(message), { status });
const clone = (o) => JSON.parse(JSON.stringify(o));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const flush = async() => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** The one line of a source that starts with `prefix`. */
function lineOf(text, prefix) {
  const start = text.indexOf(prefix);

  assert.ok(start >= 0, `${ prefix } is there`);

  return text.slice(start, text.indexOf('\n', start));
}

/** A piece of TypeScript as JavaScript a Function can run: its types stripped, its exports plain. */
function js(ts) {
  return stripTypeScriptTypes(ts).replace(/^export /gm, '');
}

// ── An apiserver that keeps ConfigMaps ──────────────────────────────────────────────────────────

/**
 * ConfigMaps in memory as the apiserver keeps them: every write moves a resourceVersion, a PUT that
 * carries another one is a 409, a second POST of a name a 409, a GET of none a 404. `readDelay` holds
 * every GET's answer for that long after reading, so two writers asking at once read the same version; `hooks.afterGet(path)` runs between a
 * GET and its answer, where another writer's change lands; `hooks.failPut` answers PUTs with that status.
 */
function apiserver({ readDelay = 0 } = {}) {
  const objects = new Map();
  const calls = [];
  const hooks = { afterGet: null, failPut: 0 };
  let version = 100;

  async function k8s(p, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ p.replace(`${ AT }`, 'cm') }`);
    await null;
    if (method === 'GET') {
      // Read when asked and answered later, as a slow apiserver's answer is: two writers asking at once
      // are both answered the same version.
      const held = objects.get(p);
      const copy = held && clone(held);

      if (readDelay) {
        await wait(readDelay);
      }
      if (!held) {
        throw failure(404, `${ p } not found`);
      }

      if (hooks.afterGet) {
        await hooks.afterGet(p);
      }

      return copy;
    }
    if (hooks.failPut) {
      throw failure(hooks.failPut, 'the apiserver is not answering');
    }
    const body = JSON.parse(init.body);
    const key = method === 'POST' ? `${ p }/${ body.metadata.name }` : p;
    const current = objects.get(key);

    if (method === 'POST' && current) {
      throw failure(409, `${ body.metadata.name } already exists`);
    }
    if (method === 'PUT' && (!current || current.metadata.resourceVersion !== body.metadata.resourceVersion)) {
      throw failure(409, 'the object has been modified; please apply your changes to the latest version and try again');
    }
    body.metadata.resourceVersion = String(++version);
    objects.set(key, body);

    return clone(body);
  }

  return {
    k8s,
    calls,
    hooks,
    objects,
    /** Write a person's document as another writer would: straight in, its version moved. */
    put(owner, prefs, metadata = {}) {
      const name = `dev-prefs-${ owner }`;

      objects.set(`${ AT }/${ name }`, {
        apiVersion: 'v1', kind: 'ConfigMap', metadata: { ...objects.get(`${ AT }/${ name }`)?.metadata, namespace: NS, name, ...metadata, resourceVersion: String(++version) }, data: { 'prefs.json': JSON.stringify(prefs) },
      });
    },
    stored: (owner) => JSON.parse(objects.get(`${ AT }/dev-prefs-${ owner }`)?.data?.['prefs.json'] || 'null'),
    meta:   (owner) => objects.get(`${ AT }/dev-prefs-${ owner }`)?.metadata,
  };
}

/** One dev-api process's writer over `api`, with the publishes it makes. */
function writer(api) {
  const published = [];

  return {
    ...prefsWritesFor({
      k8s: api.k8s, namespace: NS, failure, publish: (owner) => published.push(owner),
    }),
    published,
  };
}

const person = { devCaller: { username: 'user-abc12', via: 'ui-aggregator-api' } };
const set = (p, value) => ({ op: 'set', path: p, value });

/** What the owner's document looked like on the live cluster (2026-11-15), its shape and nothing of its values. */
const LIVE_LIKE = {
  defaultRancher: '',
  trackedIssues:  [],
  cli:            'claude',
  focus:          {
    pinned: [], snoozed: {}, done: {}, awaiting: { 'ws:lte-a': { conversation: 'agent-1', stops: 1, asks: 0, epoch: 'e', bornAt: 'b', at: '2026-11-15T00:00:00.000Z' }, 'ws:lte-b': { conversation: 'agent-2', stops: 0, asks: 0, epoch: 'e', bornAt: 'b', at: '2026-11-15T00:00:00.000Z' } },
  },
  seen:      { 'lte-a': 1, 'lte-b': 2, 'lte-c': 3 },
  seenSince: 1_700_000_000_000,
};

// ── The operations ──────────────────────────────────────────────────────────────────────────────

test('the operations: set, delete, add and remove, on a field, a list, a map and one of its keys; each idempotent, and the argument never changed', () => {
  const before = clone(LIVE_LIKE);
  const frozen = JSON.stringify(before);

  // set: a field, a map's key (made when there is no map), a whole list.
  assert.equal(prefsPatchApply(before, [set('cli', 'agy')]).cli, 'agy');
  assert.equal(prefsPatchApply(before, [set('seenSince', 5)]).seenSince, 5);
  assert.deepEqual(prefsPatchApply(before, [set('seen.lte-d', 4)]).seen, { 'lte-a': 1, 'lte-b': 2, 'lte-c': 3, 'lte-d': 4 });
  assert.deepEqual(prefsPatchApply({}, [set('seen.lte-d', 4)]), { seen: { 'lte-d': 4 } });
  assert.deepEqual(prefsPatchApply({}, [set('focus.snoozed.ws:lte-a', 'T')]), { focus: { snoozed: { 'ws:lte-a': 'T' } } });
  assert.deepEqual(prefsPatchApply(before, [set('trackedIssues', ['o/r#1'])]).trackedIssues, ['o/r#1']);
  // delete: one key, leaving the rest; a whole field; a key or a field that is not there changes nothing.
  const without = prefsPatchApply(before, [{ op: 'delete', path: 'seen.lte-b' }]);

  assert.deepEqual(without.seen, { 'lte-a': 1, 'lte-c': 3 });
  assert.deepEqual({ ...without, seen: before.seen }, before, 'nothing else moved');
  assert.ok(!('seenSince' in prefsPatchApply(before, [{ op: 'delete', path: 'seenSince' }])));
  assert.deepEqual(prefsPatchApply(before, [{ op: 'delete', path: 'seen.nope' }, { op: 'delete', path: 'focus.done.x' }]), before);
  assert.deepEqual(prefsPatchApply({}, [{ op: 'delete', path: 'seen.x' }]), {}, 'no map is made to delete from');
  // add and remove: a set of strings, in the order added; an add of a member keeps it where it is.
  const pinned = prefsPatchApply(before, [
    { op: 'add', path: 'focus.pinned', value: 'ws:lte-a' }, { op: 'add', path: 'focus.pinned', value: 'github:rancher/dash.board#1' }, { op: 'add', path: 'focus.pinned', value: 'ws:lte-a' },
  ]);

  assert.deepEqual(pinned.focus.pinned, ['ws:lte-a', 'github:rancher/dash.board#1']);
  assert.deepEqual(prefsPatchApply(pinned, [{ op: 'remove', path: 'focus.pinned', value: 'ws:lte-a' }]).focus.pinned, ['github:rancher/dash.board#1']);
  assert.deepEqual(prefsPatchApply({}, [{ op: 'remove', path: 'trackedIssues', value: 'x' }]), { trackedIssues: [] });
  // Idempotent: every operation applied twice is the same as once.
  for (const op of [set('cli', 'x'), set('seen.lte-z', 9), { op: 'delete', path: 'seen.lte-a' }, { op: 'add', path: 'focus.pinned', value: 'k' }, { op: 'remove', path: 'focus.pinned', value: 'k' }, set('focus.awaiting.ws:lte-a', { at: 'T' })]) {
    assert.deepEqual(prefsPatchApply(prefsPatchApply(before, [op]), [op]), prefsPatchApply(before, [op]), JSON.stringify(op));
  }
  // Nothing the caller holds is changed or shared.
  const value = { conversation: 'agent-3' };
  const out = prefsPatchApply(before, [set('focus.awaiting.ws:lte-c', value)]);

  value.conversation = 'moved';
  assert.equal(out.focus.awaiting['ws:lte-c'].conversation, 'agent-3');
  assert.equal(JSON.stringify(before), frozen);
  // Read back by path, which is all a check needs.
  assert.equal(prefsPatchGet(before, 'seen.lte-b'), 2);
  assert.equal(prefsPatchGet(before, 'focus.awaiting.ws:lte-a').conversation, 'agent-1');
  assert.equal(prefsPatchGet(before, 'seen.nope'), undefined);
  assert.equal(prefsPatchGet(before, 'nope'), undefined);
});

test('what is refused, before anything is read: an op not one of four, a path not in the table, add or remove off a list or of a non-string, a set of the wrong kind, too many, `__proto__`', () => {
  // And the open discussions since 2026-11-19, the person's rather than a browser's (open-discussions.ts), and Next
  // up's interrupt duty since 2026-11-27 (home/interrupt-duty.ts).
  assert.deepEqual(Object.keys(PREFS_PATCH_FIELDS), ['defaultRancher', 'cli', 'seenSince', 'trackedIssues', 'seen', 'focus.pinned', 'focus.snoozed', 'focus.done', 'focus.awaiting', 'discussions', 'setupDone', 'githubUser', 'notesBackup', 'setupLater', 'inbox', 'interruptDuty', 'firstSteps']);
  // A map's key is whatever follows its name: Focus's keys have colons, slashes and dots.
  assert.deepEqual(prefsPatchPath('focus.awaiting.github:rancher/ui.plugins#12'), { field: 'focus.awaiting', key: 'github:rancher/ui.plugins#12' });
  assert.deepEqual(prefsPatchPath('seen.lte-pr-1'), { field: 'seen', key: 'lte-pr-1' });
  assert.deepEqual(prefsPatchPath('focus.pinned'), { field: 'focus.pinned', key: '' });
  for (const p of ['focus', 'focus.pinned.x', 'cli.x', 'seen.', 'seen.__proto__', 'other', '', `seen.${ 'k'.repeat(301) }`]) {
    assert.equal(prefsPatchPath(p), null, p);
  }
  assert.equal(prefsPatchCheck([set('seen.lte-a', 1), { op: 'add', path: 'focus.pinned', value: 'k' }, { op: 'delete', path: 'focus.snoozed.k' }, set('seen', {}), set('trackedIssues', ['a'])]), '');
  for (const [ops, why] of [
    [undefined, /at least one/], [[], /at least one/], [{ ops: [] }, /at least one/],
    [Array.from({ length: PREFS_PATCH_MAX + 1 }, () => set('cli', 'x')), /at most 500/],
    [[{ op: 'replace', path: 'cli', value: 'x' }], /op is one of set, delete, add, remove/],
    [[set('focus', {})], /is not a preference/], [[set('seen.__proto__', {})], /is not a preference/], [[set('theme', 'dark')], /is not a preference/],
    [[{ op: 'add', path: 'seen', value: 'x' }], /only on a list/], [[{ op: 'add', path: 'seen.x', value: 'x' }], /only on a list/],
    [[{ op: 'add', path: 'focus.pinned', value: 3 }], /takes a string/], [[{ op: 'remove', path: 'focus.pinned' }], /takes a string/],
    [[{ op: 'set', path: 'cli' }], /takes a string or a number/], [[set('cli', { a: 1 })], /takes a string or a number/],
    [[set('focus.pinned', 'k')], /takes a list of strings/], [[set('trackedIssues', [1])], /takes a list of strings/],
    [[set('seen', [1])], /takes an object/], [[{ op: 'set', path: 'seen.x' }], /takes a value/],
  ]) {
    assert.match(prefsPatchCheck(ops), why, JSON.stringify(ops)?.slice(0, 80));
  }
});

// ── dev-api's writer ────────────────────────────────────────────────────────────────────────────

test('PATCH /prefs/<owner>: applied to what is stored now, answering the whole merged document; a delete of one key leaves every other alone', async() => {
  const api = apiserver();
  const w = writer(api);

  api.put(ME, LIVE_LIKE);
  const answer = await w.patch(ME, { ops: [set('seen.lte-d', 4), { op: 'delete', path: 'seen.lte-b' }] }, person);
  const expected = prefsPatchApply(LIVE_LIKE, [set('seen.lte-d', 4), { op: 'delete', path: 'seen.lte-b' }]);

  assert.deepEqual(answer, { prefs: expected, tries: 1 });
  assert.deepEqual(api.stored(ME), expected, 'the answer is what is stored');
  assert.deepEqual(api.stored(ME).seen, { 'lte-a': 1, 'lte-c': 3, 'lte-d': 4 });
  for (const field of ['defaultRancher', 'trackedIssues', 'cli', 'focus', 'seenSince']) {
    assert.deepEqual(api.stored(ME)[field], LIVE_LIKE[field], `${ field } as it was`);
  }
  // A field the operations delete stays deleted (C4a's merge lays fields over what is stored).
  await w.patch(ME, { ops: [{ op: 'delete', path: 'seenSince' }] }, person);
  assert.ok(!('seenSince' in api.stored(ME)));
  // One read and one write per PATCH, nothing else.
  assert.deepEqual(api.calls, [`GET cm/dev-prefs-${ ME }`, `PUT cm/dev-prefs-${ ME }`, `GET cm/dev-prefs-${ ME }`, `PUT cm/dev-prefs-${ ME }`]);
});

test('made with C4a\'s labels and the writer\'s annotation, written over the version read; nothing written or told when nothing moves', async() => {
  const api = apiserver();
  const w = writer(api);

  assert.deepEqual(await w.patch('me', { ops: [{ op: 'add', path: 'focus.pinned', value: 'k' }] }, person), { prefs: { focus: { pinned: ['k'] } }, tries: 1 });
  assert.deepEqual(api.meta('me'), {
    namespace: NS, name: 'dev-prefs-me', labels: { 'dev.rancher.io/kind': 'prefs', 'dev.rancher.io/owner': 'me' }, annotations: { [CALLER_WRITE_PREFS_BY]: 'user-abc12' }, resourceVersion: '101',
  });
  api.objects.get(`${ AT }/dev-prefs-me`).metadata.annotations.other = 'kept';
  await w.patch('me', { ops: [set('cli', 'agy')] }, {});
  assert.deepEqual(api.meta('me').annotations, { other: 'kept' }, 'a write by nobody known names nobody');
  assert.equal(api.meta('me').resourceVersion, '102');
  // The same pin again: nothing moved, so no write and no publish.
  const calls = api.calls.length;

  assert.deepEqual(await w.patch('me', { ops: [{ op: 'add', path: 'focus.pinned', value: 'k' }] }, person), { prefs: { focus: { pinned: ['k'] }, cli: 'agy' }, tries: 1 });
  assert.deepEqual(api.calls.slice(calls), ['GET cm/dev-prefs-me']);
  assert.deepEqual(w.published, ['me', 'me']);
  // A stored text that does not parse is no preferences, as the page reads it.
  assert.deepEqual(prefsWriteStored({ data: { 'prefs.json': 'not json' } }), {});
  assert.deepEqual(prefsWriteStored({ data: { 'prefs.json': '[1]' } }), {});
  assert.deepEqual(await w.read('nobody'), { prefs: {} });
  assert.deepEqual(await w.read('me'), { prefs: { focus: { pinned: ['k'] }, cli: 'agy' } });
});

test('two PATCHes at once on different keys from one process both land: they take turns, so neither needs a retry', async() => {
  const api = apiserver({ readDelay: 15 });
  const w = writer(api);

  api.put(ME, LIVE_LIKE);
  const [a, b] = await Promise.all([
    w.patch(ME, { ops: [set('seen.lte-tab-a', 10)] }, person),
    w.patch(ME, { ops: [set('seen.lte-tab-b', 20)] }, person),
  ]);

  assert.deepEqual([a.tries, b.tries], [1, 1]);
  assert.equal(api.stored(ME).seen['lte-tab-a'], 10);
  assert.equal(api.stored(ME).seen['lte-tab-b'], 20);
  assert.deepEqual(b.prefs, api.stored(ME), 'the second answer has both');
  assert.deepEqual(api.calls.map((c) => c.split(' ')[0]), ['GET', 'PUT', 'GET', 'PUT'], 'one after the other');
});

test('two PATCHes at once on different keys from two processes (the holder and a pod in a roll) both land: the one that lost the race reads, merges and writes again on its 409', async() => {
  const api = apiserver({ readDelay: 15 });
  const holder = writer(api);
  const other = writer(api);

  api.put(ME, LIVE_LIKE);
  const [a, b] = await Promise.all([
    holder.patch(ME, { ops: [set('seen.lte-tab-a', 10)] }, person),
    other.patch(ME, { ops: [set('focus.snoozed.ws:lte-b', '2026-12-01T00:00:00.000Z')] }, person),
  ]);

  assert.deepEqual([a.tries, b.tries].sort(), [1, 2], 'both read the same version; one PUT was a 409 and was made again');
  assert.equal(api.calls.filter((c) => c.startsWith('PUT')).length, 3);
  assert.equal(api.stored(ME).seen['lte-tab-a'], 10);
  assert.equal(api.stored(ME).focus.snoozed['ws:lte-b'], '2026-12-01T00:00:00.000Z');
  assert.deepEqual({ ...api.stored(ME), seen: LIVE_LIKE.seen, focus: LIVE_LIKE.focus }, LIVE_LIKE, 'and nothing else moved');
  // The later answer is the whole document with both.
  assert.deepEqual((a.tries === 2 ? a : b).prefs, api.stored(ME));
});

test('two pins added at once both stay pinned: from two tabs on one process, and from two processes', async() => {
  for (const two of [false, true]) {
    const api = apiserver({ readDelay: 10 });
    const first = writer(api);
    const second = two ? writer(api) : first;

    api.put(ME, LIVE_LIKE);
    await Promise.all([
      first.patch(ME, { ops: [{ op: 'add', path: 'focus.pinned', value: 'ws:lte-a' }] }, person),
      second.patch(ME, { ops: [{ op: 'add', path: 'focus.pinned', value: 'github:rancher/dashboard#16000' }] }, person),
    ]);
    assert.deepEqual([...api.stored(ME).focus.pinned].sort(), ['github:rancher/dashboard#16000', 'ws:lte-a'], two ? 'two processes' : 'one process');
    assert.deepEqual(api.stored(ME).focus.awaiting, LIVE_LIKE.focus.awaiting);
  }
});

test('a writer elsewhere between the read and the write (an older tab\'s whole-field PUT): the 409 is retried over it, and both changes stand', async() => {
  const api = apiserver();
  const w = writer(api);
  let once = true;

  api.put(ME, LIVE_LIKE);
  api.hooks.afterGet = () => {
    if (once) {
      once = false;
      // C4a's PUT from a tab on the release before: the whole `seen` from its own copy, plus its mark.
      api.put(ME, { ...api.stored(ME), seen: { ...LIVE_LIKE.seen, 'lte-old-tab': 7 } });
    }
  };
  const answer = await w.patch(ME, { ops: [{ op: 'add', path: 'focus.pinned', value: 'k' }] }, person);

  assert.equal(answer.tries, 2);
  assert.equal(api.stored(ME).seen['lte-old-tab'], 7, 'theirs');
  assert.deepEqual(api.stored(ME).focus.pinned, ['k'], 'ours');
  assert.deepEqual(answer.prefs, api.stored(ME));
});

test('three conflicts in a row are a 409 that says so; any other failure is passed on; a bad body is a 400 before anything is read; none of them is told', async() => {
  const api = apiserver();
  const w = writer(api);

  api.put(ME, LIVE_LIKE);
  api.hooks.afterGet = () => api.put(ME, { ...api.stored(ME) });
  await assert.rejects(w.patch(ME, { ops: [set('cli', 'x')] }, person), (e) => e.status === 409 && /changed under 3 writes in a row/.test(e.message));
  assert.equal(api.calls.filter((c) => c.startsWith('PUT')).length, PREFS_WRITE_TRIES);
  api.hooks.afterGet = null;
  api.hooks.failPut = 503;
  await assert.rejects(w.patch(ME, { ops: [set('cli', 'x')] }, person), (e) => e.status === 503);
  api.hooks.failPut = 0;
  const calls = api.calls.length;

  for (const body of [{}, { ops: [] }, { ops: [set('theme', 'dark')] }, null, ['x']]) {
    await assert.rejects(w.patch(ME, body, person), (e) => e.status === 400, JSON.stringify(body));
  }
  assert.equal(api.calls.length, calls, 'nothing read for a refusal');
  assert.deepEqual(w.published, []);
  assert.equal(api.stored(ME).cli, LIVE_LIKE.cli);
});

// ── server.mjs: the routes over the hub ─────────────────────────────────────────────────────────

/** A clock and timers that move only when told to (as refactor-step5.test.mjs's). */
function fakeClock() {
  let now = 1_000_000;
  let id = 0;
  const timers = new Map();

  return {
    Date:         { now: () => now },
    setTimeout:   (fn, ms = 0) => {
      timers.set(++id, { at: now + ms, fn });

      return id;
    },
    clearTimeout: (t) => timers.delete(t),
    setImmediate: (fn) => {
      timers.set(++id, { at: now, fn });

      return id;
    },
    async advance(ms) {
      const until = now + ms;

      for (;;) {
        await flush();
        const [next] = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at);

        if (!next) {
          break;
        }
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = until;
      await flush();
    },
  };
}

/**
 * server.mjs's hub (pump, hubPublish, join, leave) with its own `prefsWrites` instance, its PATCH and GET
 * routes and its floor for /prefs/<owner>, each as server.mjs has it, over an apiserver in memory.
 */
function hubWithPrefs(api) {
  const clock = fakeClock();
  const hubStart = server.indexOf('/** How often a page may ask for the same path, at most');
  const hub = server.slice(hubStart, server.indexOf('/**\n * The same hub over a plain HTTP response', hubStart));
  const instanceAt = server.indexOf('const prefsWrites = prefsWritesFor({');
  const instance = server.slice(instanceAt, server.indexOf('});\n', instanceAt) + 4);
  const routes = ['PATCH', 'GET'].map((m) => lineOf(server, `  ['${ m }', /^\\/prefs\\/(`));
  const floor = lineOf(server, '  [/^\\/prefs\\/');
  const deps = {
    prefsWritesFor, k8s: api.k8s, NAMESPACE: NS, failure, callerRequest: { run: (req, fn) => fn() }, outboundCalls: { count() {} }, shapeOf: (p) => p, newsOf, HUB_LINGER_MS, hubReadIn, Date: clock.Date, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setImmediate: clock.setImmediate,
  };
  const code = `${ hub }\n${ instance }\nconst routes = [\n${ routes.join('\n') }\n];\nconst WATCHABLE = [\n${ floor }\n];\nreturn { join, leave, hubPublish, watches, routes };`;
  // eslint-disable-next-line no-new-func
  const built = new Function(...Object.keys(deps), code)(...Object.values(deps));
  const tab = (owner = 'user-abc12') => {
    const frames = [];

    return {
      req: {}, owner, topics: new Set(), frames, send: (text) => frames.push(JSON.parse(text)),
    };
  };
  /** A request as the dispatcher makes it: the route whose method and pattern match, with the body. */
  const ask = (method, p, body, req = person) => {
    const [, pattern, handler] = built.routes.find(([m, re]) => m === method && re.test(p));

    return handler(pattern.exec(p), new URL(p, 'http://dev-api'), body, req);
  };

  return {
    ...built, clock, tab, ask,
  };
}

test('the push: two tabs watching /prefs/<owner> both have a PATCH\'s key at once; nothing else is read but the five-minute floor; another person\'s write tells them nothing', async() => {
  const api = apiserver();
  const h = hubWithPrefs(api);
  const reads = () => api.calls.filter((c) => c === `GET cm/dev-prefs-${ ME }`).length;

  api.put(ME, LIVE_LIKE);
  const a = h.tab();
  const b = h.tab();

  h.join(a, `/prefs/${ ME }`);
  await h.clock.advance(0);
  h.join(b, `/prefs/${ ME }`);
  await h.clock.advance(0);
  assert.equal(reads(), 1, 'one read for both tabs');
  assert.deepEqual([a.frames.length, b.frames.length], [1, 1]);
  assert.deepEqual(b.frames[0].d, { prefs: LIVE_LIKE });

  // Tab A marks a workspace seen: one PATCH; the hub reads once and both tabs are sent the new document.
  const answer = await h.ask('PATCH', `/prefs/${ ME }`, { ops: [set('seen.lte-step13-check', 42)] });

  await h.clock.advance(0);
  assert.equal(answer.prefs.seen['lte-step13-check'], 42);
  assert.equal(reads(), 3, 'the PATCH\'s own read, and the hub\'s one read for its publish');
  for (const t of [a, b]) {
    assert.equal(t.frames.length, 2);
    assert.equal(t.frames[1].d.prefs.seen['lte-step13-check'], 42);
    assert.deepEqual(t.frames[1].d, { prefs: api.stored(ME) });
  }
  // The floor: five minutes without a read; then a read that sends nothing, nothing having moved.
  await h.clock.advance(300_000 - 1);
  assert.equal(reads(), 3);
  await h.clock.advance(1);
  assert.equal(reads(), 4);
  assert.equal(a.frames.length, 2);
  // A PATCH that moves nothing is not told; another person's write is not this watch's.
  await h.ask('PATCH', `/prefs/${ ME }`, { ops: [set('seen.lte-step13-check', 42)] });
  await h.ask('PATCH', '/prefs/local---user-step13-probe', { ops: [set('seen.x', 1)] });
  await h.clock.advance(0);
  assert.equal(reads(), 5, 'the no-op PATCH\'s own read only');
  assert.equal(b.frames.length, 2);
  // GET answers what the watch reads.
  assert.deepEqual(await h.ask('GET', `/prefs/${ ME }`, {}), { prefs: api.stored(ME) });
});

test('server.mjs: the instance and its publish, the PATCH and GET routes (C4a\'s PUT gone since step 21), the floor, and the spec', () => {
  assert.match(server, /import \{ prefsWritesFor \} from '\.\/prefs-writes\.mjs';/);
  assert.match(server, /const prefsWrites = prefsWritesFor\(\{\n\s+k8s, namespace: NAMESPACE, failure, publish: \(owner\) => hubPublish\(\(p\) => p === `\/prefs\/\$\{ owner \}`\),\n\}\);/);
  // C4a's whole-field PUT stayed one release for tabs from before this step, and went in step 21.
  assert.ok(!server.includes("['PUT', /^\\/prefs\\/("), 'C4a\'s PUT is gone');
  assert.match(server, /\['PATCH', \/\^\\\/prefs\\\/\(\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\)\$\/, async\(m, url, body, req\) => prefsWrites\.patch\(m\[1\], body, req\)\],/);
  assert.match(server, /\['GET', \/\^\\\/prefs\\\/\(\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\)\$\/, async\(m\) => prefsWrites\.read\(m\[1\]\)\],/);
  assert.match(server, /\[\/\^\\\/prefs\\\/\[a-z0-9\]\[a-z0-9\.-\]\{0,200\}\$\/, 300_000\],/);
  const spec = server.slice(server.indexOf("'/prefs/{owner}': {"), server.indexOf("'/focus': {"));

  assert.match(spec, /^'\/prefs\/\{owner\}': \{\n\s+patch: \{\n\s+operationId: 'patchPrefs',[\s\S]*get: \{\n\s+operationId: 'readPrefs',/);
  assert.doesNotMatch(spec, /writePrefs|put: \{/);
  // Every name the page gives the person's document is one the routes and the floor take.
  for (const principal of ['local://user-abc12', 'github_user://583231', `activedirectory_user://CN=${ 'A'.repeat(60) },OU=x`]) {
    const owner = uiAggOwnerName(principal);

    assert.match(`/prefs/${ owner }`, /^\/prefs\/[a-z0-9][a-z0-9.-]{0,200}$/, principal);
  }
});

test('the aggregator forwards PATCH /prefs/<owner> and no longer C4a\'s PUT, which an older tab sends by the service proxy; dev-api passes the PATCH to the lease\'s holder', () => {
  assert.ok(uiAggDevApiAllowed('PATCH', `/prefs/${ ME }`));
  assert.ok(uiAggDevApiAllowed('PATCH', '/prefs/github-user---583231'));
  for (const [method, p] of [['PUT', `/prefs/${ ME }`], ['GET', `/prefs/${ ME }`], ['DELETE', `/prefs/${ ME }`], ['PATCH', '/prefs/'], ['PATCH', '/prefs/Me'], ['PATCH', `/prefs/${ ME }/x`]]) {
    assert.ok(!uiAggDevApiAllowed(method, p), `${ method } ${ p }`);
  }
  assert.equal(UI_AGG_DEV_API_WRITES.filter((w) => w.pattern.test(`/prefs/${ ME }`)).length, 1, 'one entry');
  // Step 12: a write is the holder's unless it is named local, and this one is not.
  assert.equal(writeForwardWanted('PATCH', `/prefs/${ ME }`), true);
  assert.equal(writeForwardWanted('PUT', `/prefs/${ ME }`), true);
  assert.equal(writeForwardWanted('GET', `/prefs/${ ME }`), false, 'the read is served where it lands');
  // And step 12's static list of every write route has the PATCH, passed on.
  assert.match(read('tests/refactor-step12.test.mjs'), /\['PATCH \/prefs\/user-1', true\]/);
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────

/**
 * prefs.ts, run for real with node's type stripping. devFetch is a stub that answers a PATCH as dev-api
 * does (the real prefs-patch.mjs over a stored document), unless `it.hold` holds it or `it.fail` fails it;
 * the socket is a stub that keeps the watch so a test can push a frame through it.
 */
async function pageRig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs13-'));
  const it = {
    calls: [], stored: clone(LIVE_LIKE), fail: 0, hold: null, watched: [], up: false, probe: null,
  };

  globalThis.prefs13 = it;
  fs.writeFileSync(path.join(dir, 'calls-stub.mjs'), 'export const setPrefsProbe = (probe) => { globalThis.prefs13.probe = probe; };\n');
  fs.writeFileSync(path.join(dir, 'events-stub.mjs'), `
export function watch(path, listener, opts) { globalThis.prefs13.watched.push({ path, listener, opts }); return () => {}; }
export const pushed = () => globalThis.prefs13.up;
`);
  fs.copyFileSync(path.join(PKG, 'prefs-patch.mjs'), path.join(dir, 'prefs-patch.mjs'));
  // prefsOf is its own module since the onboarding work (F46), so a node test can hold it to the patch table.
  fs.copyFileSync(path.join(PKG, 'prefs-of.mjs'), path.join(dir, 'prefs-of.mjs'));
  fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `
import { prefsPatchApply } from './prefs-patch.mjs';
export const DEV_SYSTEM_NAMESPACE = 'dev-system';
export const clusterBase = () => '/k8s/clusters/local';
export const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
export const currentOwner = async() => '${ ME }';
export async function devFetch(url, init = {}) {
  const it = globalThis.prefs13;
  it.calls.push(\`\${ init.method || 'GET' } \${ url }\`);
  if ((init.method || 'GET') === 'GET') {
    return { data: { 'prefs.json': JSON.stringify(it.stored) } };
  }
  if (it.hold) await it.hold;
  if (it.fail) throw Object.assign(new Error('HTTP ' + it.fail), { status: it.fail });
  it.stored = prefsPatchApply(it.stored, JSON.parse(init.body).ops);
  return { prefs: it.stored, tries: 1 };
}
`);
  fs.writeFileSync(path.join(dir, 'prefs.ts'), read('prefs.ts').replace(/from '\.\/api'/, "from './api-stub.mjs'").replace(/from '\.\/page-calls'/, "from './calls-stub.mjs'").replace(/from '\.\/events'/, "from './events-stub.mjs'"));
  const prefs = await import(pathToFileURL(path.join(dir, 'prefs.ts')).href);

  return {
    it, prefs, done: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const ROUTE = `PATCH /k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/prefs/${ ME }`;

test('the page: one PATCH per save and no read; its own change shown at once and taken back if the write fails; a push moves the copy and every listener with no read; the probe says keys, never values', async() => {
  const { it, prefs, done } = await pageRig();

  try {
    const heard = [];

    prefs.onPrefs((p) => heard.push(p));
    await prefs.readPrefs();
    assert.equal(it.watched.length, 1, 'the person\'s document followed once');
    assert.equal(it.watched[0].path, `/prefs/${ ME }`);
    assert.equal(it.watched[0].opts.every, 5 * 60_000);
    assert.deepEqual(await it.watched[0].opts.read(), { prefs: LIVE_LIKE }, 'with no socket, the same document read through Steve');
    it.calls.length = 0;

    // One save, one call: the PATCH with the operations, and nothing read before or after.
    await prefs.patchPrefs([set('seen.lte-step13-check', 42)]);
    assert.deepEqual(it.calls, [ROUTE]);
    assert.equal((await prefs.readPrefs()).seen['lte-step13-check'], 42);
    assert.deepEqual(it.calls, [ROUTE], 'the answer is the copy');

    // While a pin is on its way, every reader and listener has it; the answer keeps it.
    let release;

    it.hold = new Promise((resolve) => {
      release = resolve;
    });
    heard.length = 0;
    const pinning = prefs.patchPrefs([{ op: 'add', path: 'focus.pinned', value: 'ws:lte-a' }]);

    await flush();
    assert.deepEqual((await prefs.readPrefs()).focus.pinned, ['ws:lte-a'], 'shown before the answer');
    assert.deepEqual(heard.map((p) => p.focus.pinned), [['ws:lte-a']]);
    // A push from another tab that predates the pin does not take it away.
    it.watched[0].listener({ prefs: { ...LIVE_LIKE, cli: 'agy' } });
    assert.deepEqual(heard.at(-1).focus.pinned, ['ws:lte-a']);
    assert.equal(heard.at(-1).cli, 'agy');
    it.hold = null;
    release();
    await pinning;
    assert.deepEqual((await prefs.readPrefs()).focus.pinned, ['ws:lte-a']);
    assert.deepEqual(it.calls.filter((c) => c.startsWith('PATCH')).length, 2);

    // A write that fails: the rejection says so, and every listener is handed the stored document back.
    it.fail = 404;
    heard.length = 0;
    await assert.rejects(prefs.patchPrefs([set('focus.snoozed.ws:lte-b', 'T')]), (e) => e.status === 404);
    assert.deepEqual(heard.map((p) => p.focus.snoozed), [{ 'ws:lte-b': 'T' }, {}], 'shown, then taken back');
    assert.deepEqual((await prefs.readPrefs()).focus.snoozed, {});
    it.fail = 0;

    // A push: the copy and every listener move, and with the socket up nothing is read again, ever.
    it.up = true;
    it.calls.length = 0;
    it.watched[0].listener({ prefs: { ...it.stored, seen: { ...it.stored.seen, 'lte-from-b': 7 } } });
    assert.equal(heard.at(-1).seen['lte-from-b'], 7);
    assert.equal((await prefs.readPrefs()).seen['lte-from-b'], 7);
    assert.deepEqual(it.calls, []);
    // A frame that is not a document (an error frame's shape) is ignored.
    it.watched[0].listener({ error: 'x' });
    assert.equal(heard.at(-1).seen['lte-from-b'], 7);

    // The probe: how many pushes, and whether a key is there - never what it holds.
    const probe = it.probe('seen.lte-from-b');

    assert.deepEqual(Object.keys(probe).sort(), ['has', 'heard', 'heardAt', 'kept', 'sending']);
    assert.equal(probe.has, true);
    assert.equal(probe.heard, 2);
    assert.equal(it.probe('seen.lte-never').has, false);
    assert.equal(it.probe().has, undefined, 'no path, no answer about one');
  } finally {
    done();
  }
});

test('the page\'s seen marks: one PATCH per batch, a key per workspace; a push from another tab clears the NEW here (Vue\'s own reactivity), never with an older mark than this tab\'s', async() => {
  const ws = read('workspace-status.ts');
  const block = ws.slice(ws.indexOf('const seen: Record<string, number> = reactive({});'), ws.indexOf('\nconst AGENT_LABEL'));
  const clock = fakeClock();
  const patches = [];
  let listener = null;
  let failNext = false;
  const deps = {
    reactive,
    readPrefs:  async() => ({ seen: { 'lte-a': 10 }, seenSince: 5 }),
    patchPrefs: async(ops) => {
      patches.push(ops);
      if (failNext) {
        failNext = false;
        throw new Error('HTTP 503');
      }
    },
    onPrefs: (fn) => {
      listener = fn;
    },
    setTimeout:   clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    Date:         clock.Date,
  };
  // eslint-disable-next-line no-new-func
  const s = new Function(...Object.keys(deps), `${ js(block) }\nreturn { seen, loadSeen, markSeen, unread };`)(...Object.values(deps));

  await s.loadSeen();
  assert.equal(typeof listener, 'function', 'the push is followed once the record is read');
  // Tab B's sidebar row for lte-a, worked out as a computed is: NEW while lte-a was last seen at 10.
  const status = { othersAt: 15, spokeAt: 0 };
  const isNew = computed(() => s.unread('lte-a', status));

  assert.equal(isNew.value, true);
  // Tab A opened lte-a at 20: its push reaches this tab, and the row is worked out again without a reload.
  listener({ seen: { 'lte-a': 20 } });
  assert.equal(isNew.value, false, 'the dot clears');
  // A push older than this tab's own mark does not move it back.
  s.markSeen('lte-a');
  const mine = s.seen['lte-a'];

  listener({ seen: { 'lte-a': 20 } });
  assert.equal(s.seen['lte-a'], mine);
  // Marks made within five seconds go as one PATCH, one key for each workspace, not the whole map.
  s.markSeen('lte-b');
  s.markSeen('lte-a');
  await clock.advance(5_000);
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].map((o) => o.path).sort(), ['seen.lte-a', 'seen.lte-b']);
  assert.ok(patches[0].every((o) => o.op === 'set' && typeof o.value === 'number'));
  // A save that fails puts its keys back for the next.
  failNext = true;
  s.markSeen('lte-c');
  await clock.advance(5_000);
  s.markSeen('lte-d');
  await clock.advance(5_000);
  assert.deepEqual(patches.at(-1).map((o) => o.path).sort(), ['seen.lte-c', 'seen.lte-d']);
  // The record is reactive and seenSince is written by key when it was never kept.
  assert.match(ws, /patchPrefs\(\[\{ op: 'set', path: 'seenSince', value: seenSince \}\]\)/);
});

test('Focus: each action is its own operations and the sweep\'s deletes, in one save, applied on the page as dev-api applies them', async() => {
  const focus = read('focus.ts');
  const code = ['const DONE_HOURS', 'const AWAIT_HOURS'].map((h) => lineOf(focus, h)).join('\n') + '\n' +
    ['export function focusApplied(', 'export async function saveFocusOps(', 'export function sweepOps('].map((h) => fnOf(focus, h)).join('\n');
  const saved = [];
  const now = Date.parse('2026-11-15T12:00:00.000Z');
  const deps = {
    prefsPatchApply, patchPrefs: async(ops) => saved.push(ops), Date: { now: () => now, parse: Date.parse },
  };
  // eslint-disable-next-line no-new-func
  const f = new Function(...Object.keys(deps), `${ js(code) }\nreturn { focusApplied, saveFocusOps, sweepOps };`)(...Object.values(deps));
  const state = {
    pinned:   ['ws:lte-a'],
    snoozed:  { 'ws:over': '2026-11-15T11:00:00.000Z', 'ws:later': '2026-11-16T00:00:00.000Z' },
    done:     { 'ws:old': '2026-11-14T00:00:00.000Z', 'ws:fresh': '2026-11-15T11:00:00.000Z' },
    awaiting: { 'ws:stale': { at: '2026-11-11T00:00:00.000Z' }, 'ws:held': { at: '2026-11-15T11:00:00.000Z' } },
  };
  const pin = [{ op: 'add', path: 'focus.pinned', value: 'github:rancher/dashboard#1' }];
  const next = f.focusApplied(state, pin);

  assert.deepEqual(next.pinned, ['ws:lte-a', 'github:rancher/dashboard#1']);
  assert.deepEqual(next.snoozed, state.snoozed);
  await f.saveFocusOps(next, pin);
  assert.equal(saved.length, 1, 'one save');
  assert.deepEqual(saved[0], [
    ...pin, { op: 'delete', path: 'focus.snoozed.ws:over' }, { op: 'delete', path: 'focus.done.ws:old' }, { op: 'delete', path: 'focus.awaiting.ws:stale' },
  ]);
  assert.equal(prefsPatchCheck(saved[0]), '', 'every one is an operation dev-api applies');
  // Applied by dev-api to a stored state with another tab's pin made meanwhile: both pins, the swept keys gone.
  const stored = prefsPatchApply({ focus: { ...state, pinned: ['ws:lte-a', 'ws:other-tab'] } }, saved[0]).focus;

  assert.deepEqual(stored.pinned, ['ws:lte-a', 'ws:other-tab', 'github:rancher/dashboard#1']);
  assert.deepEqual(Object.keys(stored.snoozed), ['ws:later']);
  assert.deepEqual(Object.keys(stored.done), ['ws:fresh']);
  assert.deepEqual(Object.keys(stored.awaiting), ['ws:held']);

  // Focus.vue: every action writes its own operation through remember, and the push replaces the state.
  const page = read('pages/Focus.vue');
  const remember = fnOf(page, 'function remember(ops: PrefsOp[]): Promise<void> {');

  assert.match(remember, /const next = focusApplied\(state\.value, ops\);\n\n\s+state\.value = next;\n\n\s+return saveFocusOps\(next, ops\)\.catch\(/);
  for (const action of [
    /await remember\(\[\{\n\s+op: {4}'set',\n\s+path: {2}`focus\.awaiting\.\$\{ task\.key \}`,/,
    /void remember\(\[\{ op: 'add', path: 'focus\.pinned', value: task\.key \}\]\);/,
    /void remember\(\[\{ op: 'remove', path: 'focus\.pinned', value: task\.key \}\]\);/,
    /await remember\(\[\{ op: 'set', path: `focus\.snoozed\.\$\{ task\.key \}`, value: until\.toISOString\(\) \}\]\);/,
    /await remember\(\[\{ op: 'set', path: `focus\.done\.\$\{ task\.key \}`, value: new Date\(\)\.toISOString\(\) \}\]\);/,
    /@click="remember\(\[\{ op: 'delete', path: 'focus\.snoozed\.' \+ key \}\]\)"/,
  ]) {
    assert.match(page, action);
  }
  assert.equal((page.match(/remember\(/g) || []).length, 7, 'the six actions and the definition');
  assert.match(page, /const stopPrefs = onPrefs\(\(prefs\) => \{\n\s+if \(JSON\.stringify\(prefs\.focus\) !== JSON\.stringify\(state\.value\)\) \{\n\s+state\.value = prefs\.focus;/);
  assert.match(page, /stopPrefs\(\);/);
});

test('every page site that writes the preferences makes one patchPrefs per save, by key; nothing writes them whole, and nothing through Steve', () => {
  const sites = {
    'ranchers.ts': [/export async function setDefaultRancher\(url: string\): Promise<void> \{\n\s+await patchPrefs\(\[\{ op: 'set', path: 'defaultRancher', value: url\.replace\(\/\\\/\$\/, ''\) \}\]\);\n\}/],
    'pages/Settings.vue': [/await patchPrefs\(\[\{ op: 'set', path: 'cli', value: id \}\]\)\.catch\(/],
    // My Work since 2026-11-26 (its layout is a ConfigMap an agent edits, not prefs): a follow from the
    // issues widget, and the row actions' unfollow and Next up's Snooze and Done (Focus's own marks).
    'components/home/widgets/IssueListWidget.vue': [/await patchPrefs\(\[\{ op: 'add', path: 'trackedIssues', value: key \}\]\);/],
    'home/run-action.ts': [
      /await patchPrefs\(\[\{ op: 'remove', path: 'trackedIssues', value: row\.key \}\]\);/,
      /await patchPrefs\(\[\{ op: 'set', path: `focus\.snoozed\.\$\{ item\.key \}`, value: new Date\(Date\.now\(\) \+ 24 \* 3600 \* 1000\)\.toISOString\(\) \}\]\);/,
      /await patchPrefs\(\[\{ op: 'set', path: `focus\.done\.\$\{ item\.key \}`, value: new Date\(\)\.toISOString\(\) \}\]\);/,
    ],
    'workspace-status.ts': [/patchPrefs\(\[\{ op: 'set', path: 'seenSince', value: seenSince \}\]\)/, /return patchPrefs\(names\.map\(\(n\) => \(\{ op: 'set' as const, path: `seen\.\$\{ n \}`, value: seen\[n\] \}\)\)\)\.catch\(/],
    'focus.ts': [/await patchPrefs\(\[\.\.\.ops, \.\.\.sweepOps\(state\)\]\);/],
    // The open discussions, by key (2026-11-19): a browser's old list moved in, one remembered, one forgotten.
    // A conversation read (conversation-unread.md): its changedAt then, beside the open discussions, on a click.
    'conversation-reads.ts': [
      /return patchPrefs\(\[\{\n\s+op: 'set', path: `discussions\.\$\{ CONV_READ_PREFIX \}\$\{ id \}`, value: \{ session: id, at: new Date\(\)\.toISOString\(\), seenAt: at \},/,
    ],
    // What a discussion is about, as it was when it started (2026-11-28): once per conversation, on a person's visit.
    'discussion-anchor.ts': [
      /return patchPrefs\(\[\{\n\s+op: 'set', path: `discussions\.\$\{ anchorPrefKey\(conversation\) \}`, value: \{ session: conversation, at: new Date\(\)\.toISOString\(\), anchor: kept \},/,
    ],
    'open-discussions.ts': [
      /await patchPrefs\(mine\.map\(\(key\) => \(\{\n\s+op: 'set' as const, path: `discussions\.\$\{ keyOf\(repo, pr, key\.slice\(prefix\.length\)\) \}`/,
      /return patchPrefs\(\[\{ op: 'set', path: `discussions\.\$\{ keyOf\(repo, pr, comment\) \}`, value: \{ session, at: new Date\(\)\.toISOString\(\) \} \}\]\)\.then\(\(\) => true, \(\) => false\);/,
      /patchPrefs\(\[\{ op: 'delete', path: `discussions\.\$\{ keyOf\(repo, pr, comment\) \}` \}\]\)\.catch\(/,
    ],
    // The onboarding work: an optional integration put off with "Later". (The coding-agent step that chose the CLI is
    // gone since onboarding P3: Claude Code is the default, and Settings' Agent CLI is where it changes.)
    // Kept in this browser first (answered.ts); a dev-api older than `setupLater` refuses the PATCH, which changes nothing.
    'setup-status.ts': [/await patchPrefs\(\[\{ op: 'add', path: 'setupLater', value: id \}\]\)\.catch\(\(\) => undefined\);/],
    // The inbox's marks, one key each (the notifications work), the open panel's seen marks in one save, a key per item
    // (nextup-cards-v3.md §4.3), and this browser's carried over once after the release.
    'inbox.ts': [/patchPrefs\(\[\{ op: 'set', path: `inbox\.\$\{ item\.id \}`, value: next \}\]\)\.catch\(/, /patchPrefs\(Object\.entries\(next\)\.map\(\(\[id, value\]\) => \(\{ op: 'set', path: `inbox\.\$\{ id \}`, value \}\) as PrefsOp\)\)\.catch\(/, /patchPrefs\(ops\)\.catch\(\(\) => \{/],
    'pages/Strata.vue': [
      /await patchPrefs\(\[\{ op: 'set', path: 'notesBackup', value: enable \? 'enabled' : 'disabled' \}\]\)\.catch\(/,
    ],
    // First steps (onboarding P4, first-steps.mjs): started by the Connect GitHub press, marked on a person's visit when the
    // page sees a step happen, hidden on a press; and the drawer's first message, from any page.
    'home/first-steps.ts': [
      /await patchPrefs\(firstStepsStartOps\(\) as Json\);/,
      /return patchPrefs\(firstStepsMarkOps\(key, value\) as Json\)\.catch\(\(\) => undefined\);/,
      /pageVisit\(\)\.onVisit\(\(\) => \{\n\s+patchPrefs\(ops\)\.catch\(/,
    ],
    'first-steps-ask.ts': [/await patchPrefs\(firstStepsMarkOps\('ask', new Date\(\)\.toISOString\(\)\) as Json\);/],
    // Next up's interrupt duty (2026-11-27): the toggle's press, one key; a dev-api that refuses it keeps it in this browser.
    'home/interrupt-duty.ts': [/const prefs = await patchPrefs\(\[\{ op: 'set', path: 'interruptDuty', value \}\]\);/],
    // Next up's Done, Snooze and Unsnooze (2026-11-27): Focus's own marks, by key, each only on a press.
    'home/next-up-run.ts': [
      /await patchPrefs\(\[\{ op: 'set', path: `focus\.done\.\$\{ item\.key \}`, value: new Date\(\)\.toISOString\(\) \}\]\);/,
      /await patchPrefs\(\[\{ op: 'set', path: `focus\.snoozed\.\$\{ item\.key \}`, value: mark\.snoozeUntil \}\]\);/,
      /await patchPrefs\(\[\{ op: 'delete', path: `focus\.snoozed\.\$\{ item\.key \}` \}\]\)/,
      // Undo of a Done, on its own press (2026-11-27).
      /await patchPrefs\(\[\{ op: 'delete', path: `focus\.done\.\$\{ item\.key \}` \}\]\)/,
    ],
  };
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);

      if (entry.isDirectory() && !['node_modules', 'tests', 'dev-api', 'ui-aggregator-api', 'ext-api', 'seed', 'agent-seed', 'dist-pkg'].includes(entry.name)) {
        walk(rel);
      } else if (/\.(ts|vue|mjs|js)$/.test(entry.name) && !entry.name.endsWith('.generated.ts')) {
        files.push(rel);
      }
    }
  };

  walk('');
  for (const file of files) {
    const text = read(file);
    const calls = (text.match(/\bpatchPrefs\(/g) || []).length;

    assert.doesNotMatch(text, /\bsavePrefs\b/, `${ file }: savePrefs is gone`);
    if (file === 'prefs.ts') {
      continue;
    }
    assert.equal(calls, (sites[file] || []).length, `${ file } makes ${ calls } saves of the preferences`);
    for (const site of sites[file] || []) {
      assert.match(text, site, file);
    }
  }
  // prefs.ts's one write: the PATCH, through devFetch (which sends it through the aggregator).
  const prefs = read('prefs.ts');
  const patch = fnOf(prefs, 'export async function patchPrefs(');

  assert.equal((patch.match(/devFetch\(/g) || []).length, 1);
  assert.match(patch, /await devFetch\(`\$\{ DEV_API_PREFS \}\$\{ owner \}`, \{ method: 'PATCH', body: JSON\.stringify\(\{ ops \}\) \}\);/);
  assert.doesNotMatch(prefs, /method: '(PUT|POST)'|dev\.rancher\.io\/kind|notePageWrite/, 'no road through Steve, and no ConfigMap made by the page');
  // The probe on window.__devCalls.
  assert.match(read('page-calls.ts'), /w\.__devCalls\.prefs = \(path\?: string\) => prefsProbe\?\.\(path\) \?\? null;/);
});

// ── Sizes ───────────────────────────────────────────────────────────────────────────────────────

test('the size budgets hold: dev-api as sent, grown by step 13\'s pieces; the aggregator by two bytes', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  // `PUT /prefs/:o` became `PATCH /prefs/:o`: the one entry changed, nothing added (92,000 is its budget).
  // Step 14's keyed review paths and submit are measured out (STEP14_AGGREGATOR).
  assert.ok(agg - STEP14_AGGREGATOR - AFTER_P5B_AGGREGATOR - 91_358 <= 2 && agg < 92_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();
  const share = step13Share(devSource);

  assert.ok(share > 6_000 && share < 11_000, `step 13's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= STEP12_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it step 13's`);
  for (const name of ['function prefsWritesFor(', 'function prefsPatchApply(', 'function prefsPatchCheck(', 'const PREFS_PATCH_FIELDS = ']) {
    assert.ok(devSource.includes(name), name);
  }
});
