// Step 9 of the data-model refactor: the stage store's one writer, and the Jira bug stage.
//
// dev-api writes `dev-workspace-stages` and nothing else does: its status tick, and
// `PUT /workspaces/<name>/stage`, which a page calls to hold a stage by hand or let it go. A held
// stage keeps `basis`, the hard derivation it was chosen against, and stands until a different one
// comes (CO-1). Each write merges one workspace's record into the store under the version it read, so
// nothing replaces the document and two writes at once both land (CO-4, DD-3). Each write records its
// `stage.changed` events as it is made, a manual choice's as much as a derived one's, with the ids the
// stage ConfigMap's watch (kept one release) would give them. A SURE bug's stage is dev-api's too,
// read once per bug with `jiraStageOf` (CO-12). The page derives nothing and writes only the route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  stageWriteMerge, stageWriterFor, stageWriteNewer, stageWriteAsked, stageWriteRecord, stageWriteRouteFor,
} from '../dev-api/stage-writes.mjs';
import {
  toDerived, reconcileRecord, basisOf, sameBasis, STAGE_TONE, FIX_ORDER, REVIEW_ORDER,
} from '../stage-derive.mjs';
import { jiraStageOf } from '../jira-steps.mjs';
import { stageEvents } from '../dev-api/automation-events.mjs';
import { evaluateEvent } from '../dev-api/automation-rules.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { uiAggReadList } from '../ui-aggregator-api/workspace-reads.mjs';
import { uiAggStatusesOf } from '../ui-aggregator-read.mjs';
import { UI_AGG_STATUSES } from '../ui-aggregator-api/names.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { step9Share, STEP9_SCATTERED, C5_DEV_API } from './step9-share.mjs';
import { step10Share, STEP10_SCATTERED } from './step10-share.mjs';
import { step11Share, STEP11_SCATTERED } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';
import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2 } from './multiuser-p2-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const NS = 'dev-system';
const MAP = 'dev-workspace-stages';
const REPO = 'rancher/dashboard';
const T0 = '2026-11-15T10:00:00.000Z';
const T1 = '2026-11-15T10:05:00.000Z';
const T2 = '2026-11-15T10:10:00.000Z';
const failure = (status, message) => Object.assign(new Error(message), { status });

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** One line of a source, from where `prefix` starts it. */
function lineOf(text, prefix) {
  const at = text.indexOf(`\n${ prefix }`);

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at + 1, text.indexOf('\n', at + 1));
}

/** Functions of server.mjs, built with `deps` in scope, answering `names`. */
function fromServer(heads, deps, names) {
  const keys = Object.keys(deps);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ heads.map((h) => (h.startsWith('const ') ? lineOf(server, h) : fnOf(server, h))).join('\n') }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => deps[k]));
}

/**
 * The stage ConfigMap as the apiserver keeps it: a GET answers it with its resourceVersion, a PUT
 * carrying another version is a 409, a POST over one that exists is a 409. `hold(method)` may delay a
 * call, so a test can line two writers' reads up before either writes.
 */
function cmStore(initial = null) {
  const it = {
    rv:    1,
    calls: [],
    hold:  null,
    cm:    initial ? {
      apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: NS, name: MAP, resourceVersion: '1' }, data: { 'stages.json': JSON.stringify(initial) },
    } : null,
  };

  it.k8s = async(at, init = {}) => {
    const method = init.method || 'GET';

    it.calls.push(`${ method } ${ at }`);
    if (it.hold) {
      await it.hold(method);
    }
    if (method === 'GET') {
      if (!it.cm) {
        throw failure(404, 'not found');
      }

      return structuredClone(it.cm);
    }
    const body = JSON.parse(init.body);

    if (method === 'POST' && it.cm) {
      throw failure(409, 'already exists');
    }
    if (method === 'PUT' && body.metadata?.resourceVersion !== it.cm?.metadata?.resourceVersion) {
      it.calls.push('409');
      throw failure(409, 'the object has been modified');
    }
    it.rv++;
    it.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(it.rv) } };

    return structuredClone(it.cm);
  };
  it.stages = () => JSON.parse(it.cm?.data?.['stages.json'] || '{}');

  return it;
}

/** The first `n` calls of `method` wait for each other, then go on together. */
function lineUp(method, n) {
  let waiting = 0;
  let release;
  const all = new Promise((resolve) => {
    release = resolve;
  });

  return async(m) => {
    if (m !== method || waiting >= n) {
      return;
    }
    waiting++;
    if (waiting === n) {
      release();
    }
    await all;
  };
}

/** A fix's record as the tick stores one. */
const fixRecord = (stage, at = T0, extra = {}) => ({
  stage, manual: false, hard: true, round: 1, reviewed: false, pr: 9, repo: REPO, at, ...extra,
});

const writerOf = (store) => stageWriterFor({ k8s: store.k8s, namespace: NS, map: MAP });

/** The route over a real writer: `derived` is each workspace's derivation now. */
function routeOver(write, derived = {}, kind = 'fix') {
  return stageWriteRouteFor({
    inputs: async(name) => ({
      kind: typeof kind === 'function' ? kind(name) : kind, derived: derived[name] || null, prev: null, repo: REPO,
    }),
    write,
    tick:   async(name) => ({ status: { name }, refreshed: true }),
    failure,
    now:    () => T1,
  });
}

const caller = (username) => ({ devCaller: { username, via: 'ui-aggregator-api' } });

// ── The trust rule: `basis` ─────────────────────────────────────────────────────────────────────

test('a hold keeps the hard derivation it was chosen against, and a different one releases it (CO-1)', () => {
  const opts = { now: T1, fallbackRepo: REPO };
  const review = toDerived('fix', { stage: 'review' }, 9, REPO);
  const held = {
    ...fixRecord('feedback', T0), manual: true, basis: basisOf(review),
  };

  assert.deepEqual(basisOf(review), {
    stage: 'review', stageLabel: '', round: 1, pr: 9,
  });
  assert.equal(basisOf(toDerived('fix', { stage: 'code', soft: true }, 0, REPO)), null, 'a guess is nothing to outlast');
  // Tick after tick, the same fact keeps it.
  for (let tick = 0; tick < 3; tick++) {
    assert.deepEqual(reconcileRecord(held, review, opts), { record: held, write: false });
  }
  // A new fact: merged, approved (another word for the stage), another pull request, another round.
  for (const d of [
    toDerived('fix', { stage: 'merged' }, 9, REPO),
    toDerived('fix', { stage: 'merged', stageLabel: 'Approved' }, 9, REPO),
    toDerived('fix', { stage: 'review' }, 10, REPO),
    toDerived('review', { stage: 'review', round: 2 }, 9, REPO),
  ]) {
    assert.equal(sameBasis(held.basis, d), false, JSON.stringify(d));
    assert.equal(reconcileRecord(held, d, opts).record.manual, false, JSON.stringify(d));
  }
  // A record from before `basis` was kept: any hard fact releases it, as before step 9.
  assert.equal(reconcileRecord({ ...held, basis: undefined }, review, opts).record.manual, false);
});

// ── The route: merged, never replacing ──────────────────────────────────────────────────────────

test('PUT /workspaces/<name>/stage merges one workspace\'s record into the store and never replaces it', async() => {
  const store = cmStore({
    'lte-issue-1': fixRecord('review'), 'lte-issue-2': fixRecord('draft'), 'share-issue-3': fixRecord('code'),
  });
  const review = toDerived('fix', { stage: 'review' }, 9, REPO);
  const choose = routeOver(writerOf(store), { 'lte-issue-1': review });

  const answer = await choose('lte-issue-1', { stage: 'feedback', by: 'someone-else' }, caller('user-abc12'));

  assert.deepEqual(answer.record, {
    stage: 'feedback', stageLabel: 'Feedback', manual: true, hard: true, round: 1, reviewed: false, pr: 9, repo: REPO, at: T1, basis: basisOf(review), by: 'user-abc12',
  });
  assert.deepEqual(answer.status, { name: 'lte-issue-1' }, 'the tick\'s status comes back with it');
  const after = store.stages();

  assert.deepEqual(after['lte-issue-2'], fixRecord('draft'), 'another workspace\'s record as it was');
  assert.deepEqual(after['share-issue-3'], fixRecord('code'), 'and every other key');
  assert.deepEqual(after['lte-issue-1'], answer.record);
  assert.deepEqual(store.calls, [`GET /api/v1/namespaces/${ NS }/configmaps/${ MAP }`, `PUT /api/v1/namespaces/${ NS }/configmaps/${ MAP }`], 'one read, one write carrying its version');

  // Let go: what the rules say now stands at once, with no hold, no basis and no name on it.
  const released = await choose('lte-issue-1', { stage: null }, caller('user-abc12'));

  assert.deepEqual(released.record, {
    stage: 'review', stageLabel: undefined, manual: false, hard: true, round: 1, reviewed: false, pr: 9, repo: REPO, at: T1,
  });
  assert.equal(store.stages()['lte-issue-2'].stage, 'draft');
  // A store that does not exist yet is made, labelled as the tick makes it.
  const empty = cmStore();

  await routeOver(writerOf(empty))('lte-issue-4', { stage: 'code' }, {});
  assert.equal(empty.cm.metadata.labels['dev.rancher.io/kind'], 'workspace-stages');
  assert.equal(empty.stages()['lte-issue-4'].by, undefined, 'a write that names nobody records nobody');
});

test('the route takes only a stage of the workspace\'s kind, and no bug, no other and no unknown workspace', async() => {
  const store = cmStore({});
  const kinds = {
    'lte-pr-1': 'review', 'lte-issue-1': 'fix', 'lte-sure-1': 'jira', scratch: 'other', gone: '',
  };
  const choose = routeOver(writerOf(store), {}, (name) => kinds[name]);

  assert.deepEqual(FIX_ORDER, ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged']);
  assert.deepEqual(REVIEW_ORDER, ['agent', 'findings', 'submitted', 'response', 'approved', 'merged']);
  await assert.rejects(choose('lte-pr-1', { stage: 'draft' }, {}), (e) => e.status === 400 && /not a stage of a review/.test(e.message));
  // A review's stage that a fix has no step for (`approved` is both kinds' since the fix's Approved stage).
  await assert.rejects(choose('lte-issue-1', { stage: 'findings' }, {}), (e) => e.status === 400);
  await assert.rejects(choose('lte-issue-1', {}, {}), (e) => e.status === 400, 'no stage key');
  await assert.rejects(choose('lte-issue-1', ['code'], {}), (e) => e.status === 400);
  await assert.rejects(choose('lte-sure-1', { stage: 'bug-done' }, {}), (e) => e.status === 409 && /Jira ticket/.test(e.message));
  await assert.rejects(choose('scratch', { stage: 'code' }, {}), (e) => e.status === 409);
  await assert.rejects(choose('gone', { stage: 'code' }, {}), (e) => e.status === 404);
  assert.deepEqual(store.calls, [], 'nothing refused was written');
  assert.deepEqual(stageWriteAsked({ stage: null }, 'fix'), { stage: null });
  assert.deepEqual(stageWriteAsked({ stage: 'agent' }, 'review'), { stage: 'agent' });
  // With nothing derived and nothing stored, letting go has nothing to write.
  assert.equal(stageWriteRecord({
    stage: null, derived: null, prev: null, repo: REPO, now: T1, by: '',
  }), null);
  // With nothing derived, letting go takes the hold off the record there is.
  assert.deepEqual(stageWriteRecord({
    stage: null, derived: null, prev: { ...fixRecord('draft'), manual: true, basis: null, by: 'x' }, repo: REPO, now: T1, by: '',
  }), {
    ...fixRecord('draft', T1), manual: false, hard: false,
  });
  // A store that will not be written is said.
  await assert.rejects(routeOver(async() => undefined)('lte-issue-1', { stage: 'code' }, {}), (e) => e.status === 409);
});

test('two tabs at once: both writes land, neither is lost, and the one that met a 409 merged onto the other', async() => {
  const store = cmStore({ 'lte-issue-9': fixRecord('code') });
  const choose = routeOver(writerOf(store));

  store.hold = lineUp('GET', 2);
  const [a, b] = await Promise.all([
    choose('lte-issue-1', { stage: 'review' }, caller('user-abc12')),
    choose('lte-issue-2', { stage: 'draft' }, caller('user-abc12')),
  ]);
  const after = store.stages();

  assert.deepEqual(after['lte-issue-1'], a.record);
  assert.deepEqual(after['lte-issue-2'], b.record);
  assert.deepEqual(after['lte-issue-9'], fixRecord('code'));
  assert.equal(store.calls.filter((c) => c === '409').length, 1, 'one of the two was refused once');
  assert.equal(store.calls.filter((c) => c.startsWith('GET')).length, 3, 'and read again before writing');

  // The same workspace from two tabs: the later write stands, and neither is dropped silently.
  const same = cmStore({});
  const chooseSame = routeOver(writerOf(same));

  same.hold = lineUp('GET', 2);
  const answers = await Promise.all([chooseSame('lte-issue-1', { stage: 'review' }, {}), chooseSame('lte-issue-1', { stage: 'feedback' }, {})]);

  assert.equal(answers.length, 2);
  assert.ok(['review', 'feedback'].includes(same.stages()['lte-issue-1'].stage));
  assert.equal(same.rv, 3, 'both were written, one after the other');

  // Three refusals in a row: not written, and said.
  const busy = cmStore({});
  let refusals = 0;

  busy.hold = async(method) => {
    if (method === 'PUT' && refusals < 3) {
      refusals++;
      busy.cm.metadata.resourceVersion = `x${ refusals }`;
    }
  };
  await assert.rejects(routeOver(writerOf(busy))('lte-issue-1', { stage: 'code' }, {}), (e) => e.status === 409);
});

test('a tick that read the store before a hold was chosen leaves the hold as it is, and a deleted record stays deleted', async() => {
  const store = cmStore({ 'lte-issue-1': fixRecord('review'), 'share-issue-3': fixRecord('code') });
  const write = writerOf(store);
  const seen = store.stages();

  // The person chooses while the tick is reading GitHub.
  await routeOver(write, { 'lte-issue-1': toDerived('fix', { stage: 'review' }, 9, REPO) })('lte-issue-1', { stage: 'feedback' }, {});
  // The tick writes what it derived against what it had read: its change to the held one is dropped,
  // the stray name it takes away goes, and a record that appeared since it read is left alone too.
  await write({ 'lte-issue-1': fixRecord('review', T2), 'share-issue-3': null }, seen);
  assert.equal(store.stages()['lte-issue-1'].manual, true);
  assert.equal(store.stages()['share-issue-3'], undefined);
  assert.deepEqual(stageWriteMerge({ 'lte-issue-5': fixRecord('code', T1) }, { 'lte-issue-5': fixRecord('assess', T2) }, {}), { 'lte-issue-5': fixRecord('code', T1) });
  // A hold written after the stray went brings nothing back: there is no copy of the store to bring it from.
  await routeOver(write)('lte-issue-2', { stage: 'code' }, {});
  assert.equal(store.stages()['share-issue-3'], undefined);
  // A merge that changes nothing is no write.
  const calls = store.calls.length;

  await write({ 'lte-issue-1': fixRecord('assess', T2) }, seen);
  assert.deepEqual(store.calls.slice(calls), [`GET /api/v1/namespaces/${ NS }/configmaps/${ MAP }`]);
});

// ── stage.changed: recorded by the writer, a manual choice's as much as a derived one's ──────────

/** server.mjs's writer, its events and the watch's taker, run for real over a ConfigMap in memory. */
function eventsRig(initial, { holder = true } = {}) {
  const store = cmStore(initial);
  const it = {
    store,
    recorded: [],
    saved:    0,
    auto:     { holder, state: { stages: null }, stagesAt: 0 },
    wsStatus: { stored: initial },
  };
  // Since multi-user P2.9 through autoStagesMoved, on nobody's baseline, each person told of their own (autoRecordEach).
  const built = fromServer(['function slimStages(', 'async function writeDerivedStages(', 'async function stageWritten(', 'async function takeStages(', 'function autoStagesMoved('], {
    stageWrite:     writerOf(store),
    stageWriteNewer,
    stageEvents,
    wsStatus:       it.wsStatus,
    auto:           it.auto,
    people:         { run: (person, fn) => fn() },
    autoFresh:      () => {},
    autoRecordEach: async(events) => {
      it.recorded.push(...events);
    },
    autoSaveState: () => {
      it.saved++;
    },
    console,
  }, ['slimStages', 'writeDerivedStages', 'takeStages']);

  Object.assign(it, built);
  it.auto.state.stages = built.slimStages(initial);

  return it;
}

test('a manual choice records stage.changed as it is written, and an automation on stage.changed fires for it', async() => {
  const rig = eventsRig({ 'lte-issue-1': fixRecord('code'), 'lte-issue-2': fixRecord('draft') });
  const choose = routeOver((records) => rig.writeDerivedStages(records), { 'lte-issue-1': toDerived('fix', { stage: 'code', soft: true }, 0, REPO) });

  await choose('lte-issue-1', { stage: 'review' }, caller('user-abc12'));
  assert.equal(rig.recorded.length, 1);
  const [event] = rig.recorded;

  assert.equal(event.name, 'stage.changed');
  assert.equal(event.source, 'workspace');
  assert.equal(event.workspace, 'lte-issue-1');
  assert.deepEqual(event.payload, {
    workspace: 'lte-issue-1', from: 'code', fromLabel: 'code', to: 'review', toLabel: 'In review', manual: true, pr: 0, repo: REPO, round: 1,
  });
  const def = { name: 'on-stage', triggers: [{ type: 'event', event: { source: 'workspace', names: ['stage.changed'] } }] };

  assert.deepEqual(evaluateEvent(def, event, { check: () => true }), { automation: 'on-stage', outcome: 'run', reason: '' });
  assert.equal(rig.wsStatus.stored['lte-issue-1'].manual, true, 'the copy the tick reconciles against has it');
  assert.equal(rig.auto.state.stages['lte-issue-1'].stage, 'review', 'and so has the baseline the watch diffs against');
  assert.equal(rig.saved, 1);

  // The watch then brings the same write: nothing new. A read it had queued from before the write
  // brings nothing either, and does not put the old stage back.
  await rig.takeStages(JSON.stringify(rig.store.stages()));
  await rig.takeStages(JSON.stringify({ 'lte-issue-1': fixRecord('code'), 'lte-issue-2': fixRecord('draft') }));
  assert.equal(rig.recorded.length, 1);
  assert.equal(rig.wsStatus.stored['lte-issue-1'].stage, 'review');
  // The ids are the watch's own: the diff it would have made of the same two reads.
  const watch = stageEvents(rig.slimStages({ 'lte-issue-1': fixRecord('code'), 'lte-issue-2': fixRecord('draft') }), rig.store.stages(), T2);

  assert.deepEqual(watch.map((e) => e.id), [event.id]);
});

test('a derived change records stage.changed too, a bug\'s included; another process\'s write reaches the recorder through the watch', async() => {
  const rig = eventsRig({ 'lte-issue-1': fixRecord('code') });

  await rig.writeDerivedStages({ 'lte-issue-1': fixRecord('review', T1), 'lte-sure-7': { ...fixRecord('bug-triage', T1), stageLabel: 'In Triage', pr: 0 } }, rig.store.stages());
  assert.deepEqual(rig.recorded.map((e) => [e.workspace, e.payload.from, e.payload.to, e.payload.manual]), [['lte-issue-1', 'code', 'review', false], ['lte-sure-7', '', 'bug-triage', false]]);
  // The same stage again (a new `at` only) is no event.
  await rig.writeDerivedStages({ 'lte-issue-1': fixRecord('review', T2) }, rig.store.stages());
  assert.equal(rig.recorded.length, 2);

  // A replica that does not record events (a roll's second pod) writes, records nothing, and the
  // recorder's watch makes the event from the store.
  const other = eventsRig({ 'lte-issue-1': fixRecord('code') }, { holder: false });

  await other.writeDerivedStages({ 'lte-issue-1': { ...fixRecord('draft', T1), manual: true } });
  assert.deepEqual(other.recorded, []);
  const recorder = eventsRig({ 'lte-issue-1': fixRecord('code') });

  await recorder.takeStages(JSON.stringify(other.store.stages()));
  assert.deepEqual(recorder.recorded.map((e) => [e.payload.to, e.payload.manual]), [['draft', true]]);
});

test('the writer and the events are wired where the tick and the route write', () => {
  const write = fnOf(server, 'async function writeDerivedStages(');

  assert.match(write, /const written = await stageWrite\(changes, seen\);/);
  assert.match(write, /wsStatus\.stored = written\.merged;\n\s+await stageWritten\(written\.merged\)\.catch\(/);
  assert.match(fnOf(server, 'async function stageWritten('), /if \(!auto\.holder\) \{\s+return;\s+\}\s+await autoStagesMoved\(merged\);/);
  assert.match(fnOf(server, 'function autoStagesMoved('), /return people\.run\(null, async\(\) => \{\n\s+autoFresh\(\);\n\s+const events = stageEvents\(auto\.state\.stages, stages, new Date\(\)\.toISOString\(\)\);/);
  assert.match(server, /const stageWrite = stageWriterFor\(\{ k8s, namespace: NAMESPACE, map: STAGES_MAP \}\);/);
  assert.match(server, /const stageChoose = stageWriteRouteFor\(\{\n\s+inputs: stageChoiceInputs,\n\s+write: {2}\(records\) => writeDerivedStages\(records\),\n\s+tick: {3}statusTickNow,/);
  assert.match(server, /\['PUT', \/\^\\\/workspaces\\\/\(\[a-z0-9\]\[a-z0-9-\]\{0,120\}\)\\\/stage\$\/, async\(m, url, body, req\) => stageChoose\(m\[1\], body, req\), 'p:ws1'\],/);
  assert.match(server, /'\/workspaces\/\{name\}\/stage': \{\n\s+put: \{\n\s+operationId: 'holdWorkspaceStage',/);
  // The tick hands its write `seen`, the store as it read it; the store's watch stayed one release and
  // went in step 10, leaving the tick's read once a minute, which takeStages guards the same way.
  assert.match(server, /await writeDerivedStages\(changes, stored\)\.catch\(/);
  assert.match(fnOf(server, 'async function takeStages('), /const after = stageWriteNewer\(wsStatus\.stored, read\);/);
  assert.doesNotMatch(server, /watchStageStore/);
  // The route's inputs are the ones the status was derived from, and the tick it runs reads nothing again.
  const inputs = fnOf(server, 'async function stageChoiceInputs(');

  // Since step 17 with what the workspace is for, as the tick kept it with the inputs.
  assert.match(inputs, /derived: \['review', 'fix'\]\.includes\(status\.kind\) \? workspaceWork\(\{ name, repo, identity: i\.identity \}, i, agent\)\?\.derived \|\| null : null/);
  assert.doesNotMatch(fnOf(server, 'async function statusTickNow('), /workspaceMoved/);
  assert.match(fnOf(server, 'async function refreshWorkspaceStatus('), /workspaceMoved\(name\);\s+return statusTickNow\(name\);/);
  assert.equal(stageWriteNewer(null, { a: 1 }).a, 1);
});

// ── The bug stage: dev-api's, from jiraStageOf ───────────────────────────────────────────────────

test('the tick derives a bug\'s stage with jiraStageOf, stores it, and says the ticket\'s own status (CO-12)', () => {
  const { deriveBugStatus } = fromServer(['function deriveBugStatus('], {
    jiraBase: () => 'https://jira.example', jiraStageOf, reconcileRecord, STAGE_TONE, DEFAULT_REPO: REPO,
  }, ['deriveBugStatus']);
  const w = { name: 'lte-sure-12', repo: REPO };
  const at = (ticket, stored = {}) => deriveBugStatus(w, { ticket, detailAt: 5, error: '' }, 'idle', stored, T1, 'SURE-12');

  const fresh = at({
    status: 'In Triage', resolution: null, summary: 'It breaks', overdue: false,
  });

  assert.deepEqual(fresh.status, {
    kind: 'jira', bug: 'SURE-12', pr: 0, links: [{ label: 'SURE-12', url: 'https://jira.example/browse/SURE-12' }], agent: 'idle', reviewed: false, round: 1, manual: false, readAt: 5, title: 'It breaks', stage: 'bug-triage', stageLabel: 'In Triage', label: '', tone: 'attention',
  });
  assert.deepEqual(fresh.write, {
    stage: 'bug-triage', stageLabel: 'In Triage', manual: false, hard: true, round: 1, reviewed: false, pr: 0, repo: REPO, at: T1,
  });
  // The same reading again is no write; a move is one; a resolution is done whatever the status says.
  assert.equal(at({ status: 'In Triage', resolution: null }, { 'lte-sure-12': fresh.write }).write, null);
  assert.equal(at({ status: 'Prioritized', resolution: null }, { 'lte-sure-12': fresh.write }).write.stage, 'bug-prioritized');
  assert.equal(at({ status: 'QA Working', resolution: 'Done' }).status.stage, 'bug-done');
  // Overdue is said; not read yet is the name and no stage.
  assert.deepEqual([at({ status: 'New', overdue: true }).status.label, at({ status: 'New', overdue: true }).status.tone], ['past its deadline', 'attention']);
  const unread = deriveBugStatus(w, {}, 'none', {}, T1, 'SURE-12');

  assert.equal(unread.status.stage, '');
  assert.equal(unread.status.title, 'SURE-12');
  assert.equal(unread.write, null);
  // A hold an older page set on a bug comes off at the ticket's first reading.
  assert.equal(at({ status: 'New' }, { 'lte-sure-12': { ...fresh.write, manual: true } }).write.manual, false);
});

test('a bug\'s ticket is read once per bug by the tick, with the fields its status needs', async() => {
  const asked = [];
  const { readWorkspaceTicket } = fromServer([
    'const REVIEW_SLA_DAYS', 'const TRIAGE_SLA_DAYS', 'function jiraKey(', 'function businessDaysSince(', 'function jiraSla(', 'async function readWorkspaceTicket(',
  ], {
    failure,
    jiraFetch: async(at) => {
      asked.push(at);

      return {
        fields: {
          summary: 'It breaks', status: { name: 'New' }, resolution: null, created: '2020-01-01T00:00:00.000Z',
        },
      };
    },
  }, ['readWorkspaceTicket']);
  const i = { fresh: true, error: 'the last one failed' };

  await readWorkspaceTicket('SURE-12', i);
  assert.deepEqual(asked, ['/rest/api/2/issue/SURE-12?fields=summary,status,resolution,created']);
  assert.deepEqual(i.ticket, {
    status: 'New', resolution: null, summary: 'It breaks', overdue: true,
  });
  assert.equal(i.fresh, false);
  assert.equal(i.error, '');
  assert.ok(i.detailAt > 0);

  // In the tick: a bug is read on its own clock, before a fix's test, and nowhere else.
  const tick = fnOf(server, 'const workspaceStatusTick = singleFlight(');

  assert.match(tick, /const every = bug \? BUG_READ_EVERY_MS : /);
  assert.match(tick, /const due = \(hasGithub \|\| !!bug\) && /);
  // As the workspace's owner since multi-user P2.4.
  assert.match(tick, /await personAs\(w\.owner, \(\) => \(bug \? readWorkspaceTicket\(bug, i\) : readWorkspaceGithub\(w, i\)\)\);/);
  assert.match(server, /const BUG_READ_EVERY_MS = 5 \* 60_000;/);
  assert.match(fnOf(server, 'function deriveWorkspaceStatus('), /if \(bug\) \{\s+return deriveBugStatus\(w, i, agent, stored, now, bug\);\s+\}\s+const isReview = named > 0;/);
  // One table of triage steps: dev-api's copy went when it inlined jira-steps.mjs.
  assert.equal((devApiSource().match(/const TRIAGE_ACTIONS = /g) || []).length, 1);
  assert.match(server, /import \{ jiraStageOf, TRIAGE_ACTIONS \} from '\.\.\/jira-steps\.mjs';/);
});

test('every view shows the one bug stage: the page reads it from dev-api and reads no ticket for it', () => {
  const status = read('workspace-status.ts');

  assert.doesNotMatch(status, /jiraDetail\(|jiraStageOf\(|readWork\(|readStale\(|from '\.\/jira-steps\.mjs'/);
  assert.match(fnOf(status, 'function serverDerives('), /return pr > 0 \|\| !!bug \|\| isFix\(name\);/);
  assert.match(fnOf(status, 'function fromServer('), /bug: {8}String\(s\.bug \|\| ''\),/);
  assert.match(fnOf(status, 'export function statusNote('), /const derived = status\?\.kind === 'review' \|\| status\?\.kind === 'fix' \|\| status\?\.kind === 'jira';/);
  // A bug's stage is moved in Jira: no picker on its rail (and Viewers cannot hold stages in Phase 6).
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /holdable\(\) \{\s+return !this\.isViewer && \(this\.status\?\.kind === 'review' \|\| this\.status\?\.kind === 'fix'\);/);
  assert.match(rail, /v-if="index === currentIndex && !lookingBack && !manual && holdable"/);
  assert.match(rail, /v-if="steps\.length && holdable && !lookingBack && \(manual \|\| stagePicker\)"/);
});

// ── The page ────────────────────────────────────────────────────────────────────────────────────

/** The page's own code, as tests/refactor-stepC4.test.mjs walks it: not the services, the seeds or the tests. */
function pageFiles() {
  const skipDirs = new Set(['node_modules', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'tests', 'builder', 'certs', 'assets', 'l10n', 'design', 'cards']);
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|mjs|js|vue)$/.test(entry.name) && !/\.generated\.ts$|\.d\.ts$/.test(entry.name)) {
        out.push(rel);
      }
    }
  };

  walk('');

  return out;
}

test('the page has no stage writer but the route: no store, no copy of it, no derivation', () => {
  assert.equal(fs.existsSync(path.join(PKG, 'stages.ts')), false, 'stages.ts is gone');
  const writes = [];

  for (const file of pageFiles()) {
    const text = read(file);

    assert.doesNotMatch(text, /dev-workspace-stages|stages\.json|\/workspaces\/stages\b/, `${ file } reaches the stage store`);
    // stage-derive.mjs defines the rules, which dev-api inlines; nothing the page runs calls them.
    if (file !== 'stage-derive.mjs') {
      assert.doesNotMatch(text, /\breconcileRecord\(|\breconcileStage\(|\btoDerived\(/, `${ file } reconciles a stage`);
    }
    if (/\/stage`/.test(text)) {
      writes.push(file);
    }
  }
  assert.deepEqual(writes, ['workspace-status.ts'], 'one place writes a stage');
  const status = read('workspace-status.ts');

  assert.equal((status.match(/\/workspaces\/\$\{ name \}\/stage`/g) || []).length, 1);
  assert.match(fnOf(status, 'async function writeStage('), /await devApi\(`\/workspaces\/\$\{ name \}\/stage`, \{ method: 'PUT', body: JSON\.stringify\(\{ stage \}\) \}\);/);
  assert.match(fnOf(status, 'export function setManualStage('), /return writeStage\(name, stage\);/);
  assert.match(fnOf(status, 'export function clearManualStage('), /return writeStage\(name, null\);/);
  // `manual` is the status's: the rail reads it, and the click does not read GitHub again after.
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /manual\(\) \{\s+return !!this\.status\?\.manual;/);
  assert.doesNotMatch(rail, /this\.manual = |isManual\(/);
  assert.match(rail, /async chooseStage\(key\) \{[\s\S]*?await setManualStage\(this\.workspace\.name, key\);\n\s+\} catch \(e\) \{/);
  assert.doesNotMatch(fnOf(rail, '    async chooseStage(key) {').split('async stageToAuto')[0], /refreshStatus/);
  // My Work reads the stored stages from the status document: its issues widget for an issue's stages,
  // Next up for the ranking (the editable home).
  assert.match(read('components/home/widgets/IssueListWidget.vue'), /import \{ knownStatus, storedStages \} from '\.\.\/\.\.\/\.\.\/workspace-status';/);
  // Next up's reads moved to home/next-up-data.ts (2026-11-27), which takes the statuses dev-api pushed.
  // It watches the document's arrival too (statusDoc), to rank once it lands (criterion 137); it writes none of it.
  assert.match(read('home/next-up-data.ts'), /import \{ workspaceStatuses, statusDoc \} from '\.\.\/workspace-status';/);
  // The aggregator forwards the route and no longer the store's merge.
  assert.equal(uiAggDevApiAllowed('PUT', '/workspaces/lte-issue-1/stage'), true);
  assert.equal(uiAggDevApiAllowed('PUT', '/workspaces/stages'), false);
  assert.equal(uiAggDevApiAllowed('DELETE', '/workspaces/lte-issue-1/stage'), false);
});

/** workspace-status.ts's stage half and the status taker, run for real over stubs. */
async function pageRig() {
  const text = read('workspace-status.ts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step9-'));
  const file = path.join(dir, 'rig.ts');
  const rig = { sent: [], answer: null, persisted: 0 };

  globalThis.step9Page = rig;
  fs.writeFileSync(file, [
    `import { versionedStore } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'versioned-store.mjs')).href) };`,
    'type Json = any; type Stage = string; type WorkspaceStatus = any; type AgentState = string;',
    'const rig = (globalThis as any).step9Page;',
    'export const workspaceStatusStore = { byName: {} as Record<string, any>, agents: {} as Record<string, string> };',
    "export const statusDoc = { at: '', checkedAt: '', holder: '', error: '', failed: false };",
    'const devApi = async(at: string, init: any) => { rig.sent.push([init.method, at, JSON.parse(init.body)]); return rig.answer; };',
    'const persist = () => { rig.persisted++; };',
    "const agentOf = (name: string) => 'none';",
    'let goneStages: Record<string, any> = {};',
    fnOf(text, 'function empty('),
    fnOf(text, 'function fromServer('),
    text.slice(text.indexOf('const serverTaken = versionedStore('), text.indexOf('\n});\n', text.indexOf('const serverTaken = versionedStore(')) + 5),
    fnOf(text, 'function takeServer('),
    'const serverStatuses = async() => { if (rig.doc) { takeServer(rig.doc); } };',
    ...['export function knownStatus(', 'async function writeStage(', 'export function setManualStage(', 'export function clearManualStage(', 'export function isManual(', 'export async function storedStages('].map((h) => fnOf(text, h)),
    'export { takeServer };',
  ].join('\n'));
  try {
    return { rig, mod: await import(pathToFileURL(file).href) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the page holds a stage through the route and takes the status dev-api answers; whether it is held is that status\'s', async() => {
  const { rig, mod } = await pageRig();

  rig.answer = {
    record: { stage: 'feedback', manual: true },
    status: {
      kind: 'fix', stage: 'feedback', stageLabel: 'Feedback', manual: true, rev: 4, gen: 'g', pr: 9,
    },
    refreshed: true,
  };
  const status = await mod.setManualStage('lte-issue-1', 'feedback');

  assert.deepEqual(rig.sent, [['PUT', '/workspaces/lte-issue-1/stage', { stage: 'feedback' }]]);
  assert.equal(status.stage, 'feedback');
  assert.equal(mod.isManual('lte-issue-1'), true);
  assert.equal(rig.persisted, 1);
  rig.answer = { record: { stage: 'review' }, status: { kind: 'fix', stage: 'review', manual: false, rev: 5, gen: 'g' } };
  await mod.clearManualStage('lte-issue-1');
  assert.deepEqual(rig.sent[1], ['PUT', '/workspaces/lte-issue-1/stage', { stage: null }]);
  assert.equal(mod.isManual('lte-issue-1'), false);
  assert.equal(mod.knownStatus('lte-issue-1').stage, 'review');
  // An older answer (a push that lost the race) does not undo it.
  rig.answer = { status: { kind: 'fix', stage: 'feedback', manual: true, rev: 4, gen: 'g' } };
  await mod.setManualStage('lte-issue-1', 'feedback');
  assert.equal(mod.knownStatus('lte-issue-1').stage, 'review');

  // My Work's stored stages: the statuses', and the document's for workspaces that have gone; a
  // document without `stages` (a replica that does not derive) leaves what was heard.
  rig.doc = {
    at: 'a', checkedAt: 'c', holder: 'h', error: '', statuses: { 'lte-issue-1': { kind: 'fix', stage: 'review', round: 1, rev: 6, gen: 'g' } }, stages: { 'issue-77': { stage: 'merged', round: 1 } },
  };
  assert.deepEqual(await mod.storedStages(), { 'issue-77': { stage: 'merged', round: 1 }, 'lte-issue-1': { stage: 'review', round: 1 } });
  rig.doc = { ...rig.doc, stages: undefined };
  assert.deepEqual(Object.keys(await mod.storedStages()).sort(), ['issue-77', 'lte-issue-1']);
  delete globalThis.step9Page;
});

test('the status document carries the stored stages of workspaces that have gone, through the aggregator too', () => {
  const doc = {
    at: 'a', checkedAt: 'c', holder: 'h', error: '', statuses: { 'lte-issue-1': { kind: 'fix', stage: 'review' } }, stages: { 'issue-77': { stage: 'merged', round: 1 } },
  };
  const list = uiAggReadList(UI_AGG_STATUSES, doc);

  assert.deepEqual(list.metadata.stages, doc.stages);
  assert.deepEqual(uiAggStatusesOf(list), doc);
  const { stages, ...without } = doc;

  assert.ok(stages);
  assert.equal('stages' in uiAggReadList(UI_AGG_STATUSES, without).metadata, false);
  assert.equal('stages' in uiAggStatusesOf(uiAggReadList(UI_AGG_STATUSES, without)), false);

  // dev-api: from the copy of the store the deriving process holds, for names with no status.
  const { storedStagesDoc } = fromServer(['function storedStagesDoc('], {
    auto:     { holder: true },
    wsStatus: { stored: { 'lte-issue-1': fixRecord('review'), 'issue-77': fixRecord('merged'), junk: {} }, statuses: { 'lte-issue-1': {} } },
  }, ['storedStagesDoc']);

  assert.deepEqual(storedStagesDoc(), { 'issue-77': { stage: 'merged', round: 1 } });
  const { storedStagesDoc: notHolding } = fromServer(['function storedStagesDoc('], { auto: { holder: false }, wsStatus: { stored: {} } }, ['storedStagesDoc']);

  assert.equal(notHolding(), null);
});

// ── Sizes ───────────────────────────────────────────────────────────────────────────────────────

test('the size budgets hold: the aggregator as the PUT carries it, dev-api as sent, and dev-api grown by step 9\'s pieces', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.ok(agg - MU_P1.aggregator - MU_P2.aggregator < 92_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();
  const share = step9Share(devSource);

  assert.ok(share > 12_000 && share < 20_000, `step 9's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - STEP9_SCATTERED - step10Share(devSource) - STEP10_SCATTERED - step11Share(devSource) - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= C5_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it step 9's`);
  for (const name of ['function stageWriteMerge(', 'function stageWriterFor(', 'function stageWriteRouteFor(', 'function basisOf(', 'function jiraStageOf(', 'function deriveBugStatus(']) {
    assert.ok(devSource.includes(name), name);
  }
});
