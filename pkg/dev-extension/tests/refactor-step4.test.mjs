// Step 4 of the data-model refactor: dead and per-tab paths deleted, pod names memoised, the
// sidebar's sweep trimmed (agents/docs/data-model/refactor-plan.md, proposed-model.md §6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { actionOf } from '../dev-api/automation-rules.mjs';
import { seedRollout, seedRolloutStep } from '../dev-api/seed-rollout.mjs';
import { terminalsToRepair, terminalRepairOutcome } from '../dev-api/workspace-setup.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import { podMemo, POD_MEMO_MS } from '../pod-memo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = source('dev-api/server.mjs');

/** One top-level function of a file, from its first line to the `}` that closes it. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 3);
}

// ── 1. The review-claim path ─────────────────────────────────────────────────────────────────

test('no run is ever a review, so the claim path that started them from a tab is gone', () => {
  for (const action of ['review', 'agent', undefined]) {
    assert.equal(actionOf({ action }), 'agent', `${ action } runs as an agent`);
  }
  assert.equal(actionOf({ action: 'script' }), 'script');

  for (const gone of ['claimableReviews', 'claimAutoRun', 'reportAutoRun', 'startWaitingReviews', 'startReviewHere', 'REVIEW_CLAIM_', '/automations/claims', '/claim', 'needsDashboard']) {
    // Step 11's claim on a Rancher token's mint is another claim, of a setup's wait and not of a run.
    assert.ok(!server.replace(/\/rancher-token\/claim/g, '').replace(/rancher-token\\\/claim/g, '').includes(gone), `dev-api has no ${ gone }`);
  }
  const defs = source('agent-defs.ts');

  assert.doesNotMatch(defs, /tickAgents|claimReviews|startPrReview/);
  assert.doesNotMatch(source('components/DevSidebar.vue'), /tickAgents/);
  assert.doesNotMatch(source('components/automations/RunLog.vue'), /needsDashboard/);
});

test('a review run left on the disk from before is settled like any run that never started', async() => {
  const old = new Date(Date.now() - 10 * 60_000).toISOString();
  const runs = [
    { id: 'r1', kind: 'review', state: 'requested', startedAt: old, needsDashboard: true, note: '' },
    { id: 'r2', kind: 'review', state: 'starting', startedAt: new Date().toISOString(), note: '' },
  ];
  const updates = [];
  const settle = new Function(
    'autoRunNames', 'autoRuns', 'autoPath', 'updateAutoRun', 'LIVE_RUN_STATES',
    `${ fnOf(server, 'async function settleAutoRuns() {') }\nreturn settleAutoRuns;`,
  )(
    () => ['nightly'],
    () => runs,
    () => '/nowhere',
    (name, id, change) => updates.push({ id, ...change }),
    new Set(['requested', 'starting', 'running', 'waiting']),
  );

  await settle();
  assert.deepEqual(updates.map((u) => [u.id, u.state]), [['r1', 'failed']], 'the old one fails; the new one is left its five minutes');
});

test('a finished run keeps what its agent last said, read from its own person\'s pod', async() => {
  const updates = [];
  const free = {
    autoRunNames:       () => ['nightly'],
    autoRuns:           () => [{ id: 'r1', kind: 'agent', state: 'running', startedAt: new Date().toISOString(), conversation: 'agent-1' }],
    autoPath:           () => '/nowhere',
    updateAutoRun:      (name, id, change) => updates.push(change),
    LIVE_RUN_STATES:    new Set(['running']),
    conversationDoc:    async() => ({ items: { 'u-b/agent-1': { state: 'finished', stops: 1, transcript: '/workspace/t.jsonl' } } }),
    agentsListingKey:   (id, pod) => `${ pod }/${ id }`,
    partsPerson:        () => ({ owner: 'u-b' }),
    listingPodOf:       (person) => person.owner,
    agentRootOf:        (pod) => `/homes/${ pod }`,
    detailOf:           (row, root = '/the-first-person') => ({ said: `FAKE ${ root }${ row.transcript.slice('/workspace'.length) }` }),
  };

  await new Function(...Object.keys(free), `${ fnOf(server, 'async function settleAutoRuns() {') }\nreturn settleAutoRuns;`)(...Object.values(free))();
  assert.deepEqual(updates.map((u) => [u.state, u.result]), [['done', 'FAKE /homes/u-b/t.jsonl']]);
});

// ── 2. /workspaces/coded ─────────────────────────────────────────────────────────────────────

test('the tab no longer asks dev-api which checkouts have commits; dev-api\'s statuses carry it', () => {
  const statuses = source('workspace-status.ts');

  assert.ok(!server.includes('/workspaces/coded') && !server.includes('workspaces\\/coded'), 'no route, no OpenAPI entry');
  assert.doesNotMatch(statuses, /refreshCoded|\/workspaces\/coded|CODED_EVERY_MS/);
  // Since step 9 the tab derives no stage, so nothing reads `coded` here and the rail notes none.
  assert.doesNotMatch(statuses, /\bcoded\b|noteCoded/);
  assert.doesNotMatch(source('workspace-rail.ts'), /noteCoded/);
  // And dev-api still reads it off the disk for every workspace, into the statuses it pushes.
  assert.match(server, /const state = branchState\(WORKSPACES_ROOT, w\.name, \{ fs, path \}\);/);
  assert.match(server, /fixWork\(pr \? i\.detail : null, agent, !!i\.coded\)/);
});

// ── 3. The skill rollout ─────────────────────────────────────────────────────────────────────

test('a seed version is rolled out when it moved, adopted when nothing was rolled out before', () => {
  assert.equal(seedRolloutStep('v1', 'v2'), 'roll');
  assert.equal(seedRolloutStep('v1', 'v1'), 'none');
  assert.equal(seedRolloutStep('', 'v1'), 'adopt', 'a first sight prepares nothing: each workspace started on the seed of its day');
  assert.equal(seedRolloutStep('v1', ''), 'none', 'no answer is not a move');
});

/** A rollout on fakes: a disk, a seed version, a list of running workspaces and a log of prepares. */
function rig({ disk = null, version = 'v2', running = ['a', 'b'], fail = [] } = {}) {
  const it = {
    disk, version, running, prepared: [], published: 0, active: 0, overlapped: false,
  };

  it.make = () => seedRollout({
    version: async() => it.version,
    running: () => it.running,
    prepare: async(name) => {
      it.overlapped = it.overlapped || it.active > 0;
      it.active++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      it.active--;
      it.prepared.push(name);
      if (fail.includes(name)) {
        throw new Error(`${ name } has no pod that is up yet.`);
      }
    },
    load:    () => (it.disk ? JSON.parse(it.disk) : null),
    save:    (record) => {
      it.disk = JSON.stringify(record);
    },
    publish: () => it.published++,
  });

  return it;
}

test('a moved seed prepares each running workspace once, one at a time, however many ask', async() => {
  const it = rig({ disk: JSON.stringify({ rolled: 'v1', endedAt: '2026-11-14T10:00:00.000Z' }), running: ['a', 'b', 'a'] });
  const rollout = it.make();

  // Three tabs saving, or a save and the minute's tick, at the same moment.
  const flights = [rollout.check(), rollout.check(), rollout.check()];

  assert.ok(flights.every((f) => f === flights[0]), 'one rollout, which the later asks wait on');
  await flights[0];
  assert.deepEqual(it.prepared, ['a', 'b'], 'once each');
  assert.equal(it.overlapped, false, 'sequentially');
  const answer = rollout.answer();

  assert.equal(answer.rolled, 'v2');
  assert.equal(answer.running, false);
  assert.deepEqual(answer.done, ['a', 'b']);
  assert.ok(it.published >= 4, 'the page is told as each one starts');

  assert.equal(await rollout.check(), 'none');
  assert.deepEqual(it.prepared, ['a', 'b'], 'the same version again is nothing');

  // A restart reads the disk and does not roll the same version out again.
  const restarted = it.make();

  assert.equal(await restarted.check(), 'none');
  assert.equal(it.prepared.length, 2);
  assert.equal(JSON.parse(it.disk).rolled, 'v2');
});

test('nothing rolled out before: the version is adopted and nothing is prepared', async() => {
  const it = rig();
  const rollout = it.make();

  assert.equal(await rollout.check(), 'adopt');
  assert.deepEqual(it.prepared, []);
  assert.equal(JSON.parse(it.disk).rolled, 'v2');
  it.version = 'v3';
  assert.equal(await rollout.check(), 'roll');
  assert.deepEqual(it.prepared, ['a', 'b']);
});

test('a workspace that cannot be prepared is reported, and the version still counts as rolled out', async() => {
  const it = rig({ disk: JSON.stringify({ rolled: 'v1', endedAt: '2026-11-14T10:00:00.000Z' }), fail: ['a'] });
  const rollout = it.make();

  await rollout.check();
  const answer = rollout.answer();

  assert.deepEqual(answer.done, ['b']);
  assert.deepEqual(answer.failed.map((f) => f.name), ['a']);
  assert.match(answer.failed[0].error, /no pod/);
  assert.equal(await rollout.check(), 'none', 'not retried every minute');
});

test('a save in the middle of a rollout is rolled out straight after it', async() => {
  const it = rig({ disk: JSON.stringify({ rolled: 'v1', endedAt: '2026-11-14T10:00:00.000Z' }) });
  const rollout = it.make();
  const first = rollout.check();

  await new Promise((resolve) => setTimeout(resolve, 2));
  it.version = 'v3';
  rollout.check();
  await first;
  assert.deepEqual(it.prepared, ['a', 'b', 'a', 'b']);
  assert.equal(rollout.answer().rolled, 'v3');
});

test('another process that rolled a version out is believed; a record this one could not write is not', async() => {
  const it = rig({ disk: JSON.stringify({ rolled: 'v1', endedAt: '2026-11-14T10:00:00.000Z' }) });
  const rollout = it.make();

  await rollout.check();
  assert.equal(it.prepared.length, 2);
  // The lease moved away and back: the other holder rolled v3 out meanwhile.
  it.version = 'v3';
  it.disk = JSON.stringify({ rolled: 'v3', endedAt: '2099-01-01T00:00:00.000Z' });
  assert.equal(await rollout.check(), 'none');
  // And a disk stuck at an old record (writes failing) does not send it round again.
  it.disk = JSON.stringify({ rolled: 'v1', endedAt: '2026-11-14T10:00:00.000Z' });
  assert.equal(await rollout.check(), 'none');
  assert.equal(it.prepared.length, 2);
});

test('dev-api\'s lease holder rolls it out, a save kicks it, and the page only watches', () => {
  assert.match(fnOf(server, 'function kickSeedRollout() {'), /if \(auto\.holder\) \{\n\s*skillRollout\.check\(\)/);
  assert.match(server, /const saved = await saveSkill\(m\[1\], body\);\n\n\s*kickSeedRollout\(\);/);
  assert.match(server, /await dropSkillOverride\(m\[1\], path\);\n\s*kickSeedRollout\(\);/);
  assert.match(server, /setInterval\(kickSeedRollout, SEED_ROLLOUT_EVERY_MS\);/);
  assert.match(server, /\[\/\^\\\/agent-seed\\\/rollout\$\/, 30_000\],/, 'watchable');
  assert.match(server, /const SEED_ROLLOUT_FILE = path\.join\(WORKSPACES_ROOT, '\.seed-rollout\.json'\);/);

  const sidebar = source('components/DevSidebar.vue');
  const skills = source('skills.ts');

  assert.doesNotMatch(sidebar, /watchSkills|refreshSkillsEverywhere|seedVersion/);
  assert.doesNotMatch(skills, /refreshSkillsEverywhere|prepareWorkspaceNow|listAllWorkspaces/);
  assert.match(skills, /watch\('\/agent-seed\/rollout'/);
  assert.equal((source('pages/Skills.vue').match(/await seedRolledOut\(/g) || []).length, 2, 'save and reset show the rollout');
});

// ── 4. The terminal scripts, repaired by dev-api ─────────────────────────────────────────────

const LABEL = 'dev.rancher.io/workspace';
const ns = (name, label = name, extra = {}) => ({ metadata: { name: `dev-${ name }`, labels: { [LABEL]: label }, ...extra.metadata }, status: extra.status || { phase: 'Active' } });

test('only a workspace namespace with no dev-terminal in it is repaired, and not one on its way out', () => {
  const now = Date.now();
  const namespaces = [
    ns('a'),
    ns('b'),
    ns('c', 'c', { metadata: { deletionTimestamp: '2026-11-14T10:00:00Z' } }),
    ns('d'),
    ns('e'),
    ns('f', 'g'), // a namespace whose label is another workspace's: not one wsFinishNamespace would write into
    ns('h', 'h', { status: { phase: 'Terminating' } }),
  ];
  const terminals = [{ metadata: { namespace: 'dev-b', name: 'dev-terminal' } }];
  const opts = {
    label: LABEL, removing: new Set(['d']), tried: new Map([['dev-e', now - 60_000]]), now, gapMs: 10 * 60_000,
  };

  assert.deepEqual(terminalsToRepair(namespaces, terminals, opts), ['a']);
  assert.deepEqual(terminalsToRepair(namespaces, terminals, { ...opts, now: now + 10 * 60_000 }), ['a', 'e'], 'tried again after the gap');
  assert.deepEqual(terminalsToRepair(namespaces, [...terminals, { metadata: { namespace: 'dev-a' } }], opts), []);
});

/** dev-api's repairTerminals against a fake apiserver. */
function repairer(list) {
  const calls = [];
  const finished = [];
  const start = server.indexOf('const TERMINAL_REPAIR_GAP_MS');
  const code = server.slice(start, server.indexOf('\n});\n', start) + 5);
  const make = new Function('k8s', 'kubeList', 'terminalsToRepair', 'terminalRepairOutcome', 'singleFlight', 'LABEL_WORKSPACE', 'wsDeletingNames', 'wsFinishNamespace', 'WS_TERMINAL_MAP', 'WS_TERMINAL_FILES', `${ code }\nreturn repairTerminals;`);

  return {
    calls,
    finished,
    repair: make(
      async(url) => {
        calls.push(url);
        if (!list) {
          throw new Error('apiserver unreachable');
        }

        return { items: list };
      },
      // No informer copy to read (step 10's own test reads one): the LIST it falls back to.
      () => null,
      terminalsToRepair,
      terminalRepairOutcome,
      singleFlight,
      LABEL,
      () => new Set(),
      // As the real one, it answers the files the agent seed lacked: none.
      async(name, title) => {
        finished.push([name, title]);

        return [];
      },
      'dev-terminal',
      // No file asked for, so only a missing map is repaired here; a map lacking a file is
      // tests/multiuser-p1-terminal-repair.test.mjs's.
      [],
    ),
  };
}

test('dev-api lists every dev-terminal once per reconcile and rewrites only what is missing', async() => {
  const r = repairer([{ metadata: { namespace: 'dev-b', name: 'dev-terminal' } }]);

  await r.repair([ns('a'), ns('b')]);
  assert.deepEqual(r.calls, ['/api/v1/configmaps?fieldSelector=metadata.name%3Ddev-terminal'], 'one cluster-wide LIST');
  assert.deepEqual(r.finished, [['a', '']], 'the title is left alone');
  await r.repair([ns('a'), ns('b')]);
  assert.equal(r.finished.length, 1, 'not again on the next tick');

  const blind = repairer(null);

  await blind.repair([ns('a')]);
  assert.deepEqual(blind.finished, [], 'a list that did not arrive repairs nothing');
});

test('the registrar\'s reconcile repairs; the sidebar\'s per-workspace checks are gone', () => {
  assert.match(fnOf(server, 'async function reconcileRegistrar(instances) {'), /repairTerminals\(nss\.items\)\.catch\(/);
  const api = source('api.ts');

  for (const gone of ['refreshWorkspaceScripts', 'ensureWorkspaceScripts', 'ensureWorkspaceTerminal', 'resolveTerminalSeed', 'ensureWorkspaceRbac', 'TERMINAL_FILES', "'dev-terminal'"]) {
    assert.ok(!api.includes(gone), `api.ts has no ${ gone }`);
  }
  assert.doesNotMatch(source('components/DevSidebar.vue'), /refreshWorkspaceScripts/);
  // Downstream clusters keep their API refresh; nothing there mounts dev-terminal (previews do not).
  assert.match(source('components/DevSidebar.vue'), /refreshWorkspaceApis\(/);
  assert.doesNotMatch(fnOf(source('apps.ts'), 'export function dashboardPreviewApp(): Json {'), /dev-terminal/);
});

// ── 5. Pod names, remembered ─────────────────────────────────────────────────────────────────

/** A memo on a hand-turned clock, and a LIST that counts itself. */
function memo(answers) {
  const clock = { t: 1_000_000 };
  const it = { lists: 0, clock };

  it.memo = podMemo({ now: () => clock.t });
  it.find = async() => {
    it.lists++;

    return answers.length > 1 ? answers.shift() : answers[0];
  };

  return it;
}

test('a pod found is remembered for a minute: one LIST, however often it is asked for', async() => {
  const it = memo([{ name: 'agent-abc', startedAt: 5 }]);
  const ask = () => it.memo.lookup('local|dev-agents', 'dev-agents', it.find);

  assert.deepEqual(await Promise.all([ask(), ask(), ask()]), [{ name: 'agent-abc', startedAt: 5 }, { name: 'agent-abc', startedAt: 5 }, { name: 'agent-abc', startedAt: 5 }]);
  assert.equal(it.lists, 1, 'callers at the same moment share one LIST');
  it.clock.t += POD_MEMO_MS - 1;
  await ask();
  assert.equal(it.lists, 1, 'a chat polling every 1.5 s lists nothing');
  it.clock.t += 2;
  await ask();
  assert.equal(it.lists, 2, 'and after a minute it is asked again');
});

test('a failure sent to the pod forgets it at once; another pod\'s failure does not', async() => {
  const it = memo([{ name: 'agent-old', startedAt: 1 }, { name: 'agent-new', startedAt: 2 }]);
  const ask = () => it.memo.lookup('local|dev-agents', 'dev-agents', it.find);

  assert.equal((await ask()).name, 'agent-old');
  it.memo.forget('dev-agents', 'agent-other');
  it.memo.forget('dev-lte-pr-1', 'agent-old');
  assert.equal((await ask()).name, 'agent-old', 'not this namespace\'s pod, or not this one');
  it.memo.forget('dev-agents', 'agent-old');
  assert.equal((await ask()).name, 'agent-new', 'replaced: found on the next call');
  assert.equal(it.lists, 2);
});

test('no pod is never remembered, and a find on its way when the pod failed does not put it back', async() => {
  const it = memo([null, null, { name: 'ws-1', startedAt: 0 }]);
  const ask = () => it.memo.lookup('local|dev-lte-1', 'dev-lte-1', it.find);

  assert.equal(await ask(), null);
  assert.equal(await ask(), null);
  assert.equal((await ask()).name, 'ws-1', 'a pod on its way is asked for on every call until it is up');
  assert.equal(it.lists, 3);

  const slow = memo([{ name: 'ws-gone', startedAt: 0 }, { name: 'ws-2', startedAt: 0 }]);
  const asking = slow.memo.lookup('local|dev-lte-2', 'dev-lte-2', slow.find);

  slow.memo.forget('dev-lte-2');
  assert.equal((await asking).name, 'ws-gone', 'the caller still gets its answer');
  assert.equal((await slow.memo.lookup('local|dev-lte-2', 'dev-lte-2', slow.find)).name, 'ws-2', 'but it was not kept');
});

test('every pod lookup goes through the one memo, and every exec or proxy failure forgets', () => {
  const agent = source('agent.ts');
  const api = source('api.ts');

  const apiWorkspaces = source('api-workspaces.ts');

  // The agent pod's readiness comes from GET /me/agent (multi-user phase 3, N=46), never a Steve LIST
  // of `dev-agents` (which non-administrators cannot read). Workspace pods still go through the memo.
  assert.doesNotMatch(agent, /\/v1\/pods\/\$\{ AGENT_NS \}/);
  assert.match(fnOf(agent, 'export async function agentPod(): Promise<string | null> {'), /return readAgentPod\(\);/);
  assert.doesNotMatch(agent, /agentPodStartedAt/);
  assert.match(fnOf(apiWorkspaces, 'export async function workspacePod(name: string): Promise<string | null> {'), /runningPods\.lookup\(`\$\{ activeBase\(\) \}\|\$\{ namespace \}`, namespace,/);

  // Forgotten: an exec that could not reach the pod (pod.ts and api.ts), and a workspace started or
  // stopped from this page. pod-state.ts reaches agents-api through dev-api since step A3 and names
  // no pod, so a service that stops answering says nothing about the pod's name.
  assert.match(source('pod.ts'), /out\.transport = true;\n\s*out\.status = out\.status \|\| status;\n[^\n]*\n\s*forgetPod\(namespace, pod\);/);
  assert.equal((fnOf(api, 'export function podExecDetail(').match(/forgetPod\(namespace, pod\);/g) || []).length, 3);
  assert.doesNotMatch(source('pod-state.ts'), /forgetPod|podExec/);
  assert.match(fnOf(apiWorkspaces, 'export async function setWorkspaceRunning('), /forgetPod\(workspaceNamespace\(name\)\);/);
});

// ── 6. The sweep, trimmed ────────────────────────────────────────────────────────────────────

test('one /v3/clusters read serves the whole sweep, and a cluster\'s pods are read only when its kubelets did not answer', () => {
  const api = source('api.ts');
  const list = fnOf(api, 'export async function listClusters(): Promise<DevCluster[]> {');

  assert.match(api, /const clustersRead: \(key: string\) => Promise<Json> = sharedRead\(\(\) => devFetch\('\/v3\/clusters'\), 10_000\);/);
  assert.match(list, /await readClusters\(\)/);
  assert.match(fnOf(source('api-bootstrap.ts'), 'export async function refreshWorkspaceApis('), /await readClusters\(\)/);
  assert.match(source('ranchers.ts'), /readClusters\(\)\.then/);
  assert.doesNotMatch(source('ranchers.ts'), /devFetch\('\/v3\/clusters'/);
  // Only missingCluster, which a workspace page asks on its own, still reads it for itself.
  assert.equal((api.match(/devFetch\('\/v3\/clusters'/g) || []).length, 2);
  assert.ok(list.indexOf('/v1/pods') > list.indexOf('if (live.length && live.every(Boolean)) {'), 'the pods after the measured return');
});

test('the Installations come from the store\'s watched list, and a ready Rancher is not re-read for five minutes', () => {
  const apps = source('apps.ts');

  for (const fn of ['export async function reconcileUnrendered(store: Store): Promise<void> {', 'export async function releaseTerminating(store: Store): Promise<void> {']) {
    assert.doesNotMatch(fnOf(apps, fn), /force: true/, fn);
  }
  const ranchers = source('ranchers.ts');
  const kept = fnOf(ranchers, 'async function instanceTargetKept(');

  assert.match(ranchers, /const READY_KEEP_MS = 5 \* 60_000;/);
  assert.match(ranchers, /out\.push\(await instanceTargetKept\(/);
  assert.match(kept, /if \(kept && cluster\?\.state === 'active' && Date\.now\(\) - kept\.at < READY_KEEP_MS\) \{\n\s*return \{ \.\.\.kept\.target \};/);
  assert.match(kept, /if \(target\.phase === 'ready' && cluster\?\.state === 'active'\) \{/);
});

/**
 * prefs.ts, run for real with node's type stripping against a fake ConfigMap. Since step C4a a save went
 * to dev-api, and since step 13 it is a PATCH of the keys it changes, which the stub applies with the real
 * prefs-patch.mjs as dev-api does; the page's socket is a stub that says whether the copy is being pushed
 * (tests/refactor-step13.test.mjs runs the push itself).
 */
async function prefsRig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefs-'));
  const it = {
    gets: 0, puts: 0, patches: 0, stored: null, fail: false, clock: Date.now(), watched: [], up: false,
  };

  globalThis.prefsRig = it;
  fs.writeFileSync(path.join(dir, 'calls-stub.mjs'), 'export const setPrefsProbe = (probe) => { globalThis.prefsRig.probe = probe; };\n');
  fs.writeFileSync(path.join(dir, 'events-stub.mjs'), `
export function watch(path, listener, opts) { globalThis.prefsRig.watched.push({ path, listener, opts }); return () => {}; }
export const pushed = () => globalThis.prefsRig.up;
`);
  fs.copyFileSync(path.join(here, '..', 'prefs-patch.mjs'), path.join(dir, 'prefs-patch.mjs'));
  // prefsOf is its own module since the onboarding work (F46).
  fs.copyFileSync(path.join(here, '..', 'prefs-of.mjs'), path.join(dir, 'prefs-of.mjs'));
  fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `
import { prefsPatchApply } from './prefs-patch.mjs';
export const DEV_SYSTEM_NAMESPACE = 'dev-system';
export const clusterBase = () => '/k8s/clusters/local';
export const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
export const currentOwner = async() => 'me';
export const personDocPlace = async() => ({ owner: 'me', namespace: 'dev-system', name: 'dev-prefs-me' });
export async function devFetch(url, init = {}) {
  const it = globalThis.prefsRig;
  if (url === '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/prefs/me' && init.method === 'PATCH') {
    it.patches++;
    const prefs = prefsPatchApply(JSON.parse(it.stored?.data?.['prefs.json'] || '{}'), JSON.parse(init.body).ops);
    it.stored = { metadata: { name: 'dev-prefs-me', annotations: { 'dev.rancher.io/written-by': 'user-abc12' } }, data: { 'prefs.json': JSON.stringify(prefs) } };
    return { prefs, tries: 1 };
  }
  if ((init.method || 'GET') === 'GET') {
    it.gets++;
    if (it.fail || !it.stored) throw new Error('HTTP 404');
    return JSON.parse(JSON.stringify(it.stored));
  }
  it.puts++;
  throw new Error('the page writes its preferences by PATCH alone');
}
`);
  fs.writeFileSync(path.join(dir, 'prefs.ts'), source('prefs.ts').replace(/from '\.\/api'/, "from './api-stub.mjs'").replace(/from '\.\/page-calls'/, "from './calls-stub.mjs'").replace(/from '\.\/events'/, "from './events-stub.mjs'"));
  const realNow = Date.now;

  Date.now = () => it.clock;
  const prefs = await import(pathToFileURL(path.join(dir, 'prefs.ts')).href);

  return {
    it, prefs, done: () => {
      Date.now = realNow;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('prefs are read once in five minutes, kept current by this tab\'s saves, and a failed read is not kept', async() => {
  const { it, prefs, done } = await prefsRig();

  try {
    it.stored = { metadata: { name: 'dev-prefs-me' }, data: { 'prefs.json': JSON.stringify({ defaultRancher: 'https://a', cli: 'agy' }) } };
    assert.equal((await prefs.readPrefs()).defaultRancher, 'https://a');
    const again = await prefs.readPrefs();

    assert.equal(it.gets, 1, 'the sweep\'s second read is the kept one');
    again.trackedIssues.push('mutated');
    assert.deepEqual((await prefs.readPrefs()).trackedIssues, [], 'a caller cannot edit the kept copy');

    // Another tab saves; this tab's save is the key it changes, applied to what is stored, not to its own copy.
    it.stored.data['prefs.json'] = JSON.stringify({ defaultRancher: 'https://b', cli: 'agy', trackedIssues: ['o/r#1'] });
    await prefs.patchPrefs([{ op: 'set', path: 'cli', value: '' }]);
    assert.deepEqual(JSON.parse(it.stored.data['prefs.json']).trackedIssues, ['o/r#1'], 'the other tab\'s change survives');
    const gets = it.gets;
    const after = await prefs.readPrefs();

    assert.equal(it.gets, gets, 'the save left the copy current');
    assert.equal(after.defaultRancher, 'https://b');
    assert.equal(after.cli, '');
    // One PATCH, and since step 13 nothing through Steve.
    assert.equal(it.patches, 1);
    assert.equal(it.puts, 0);

    it.clock += 5 * 60_000 + 1;
    it.fail = true;
    assert.equal((await prefs.readPrefs()).defaultRancher, '', 'past five minutes it is read again; failing, there is nothing');
    it.fail = false;
    assert.equal((await prefs.readPrefs()).defaultRancher, 'https://b', 'and the failure was not kept');
  } finally {
    done();
  }
});

// ── 7. Auto-stop, when there is nothing it could stop ────────────────────────────────────────

// Since step 11 auto-stop was dev-api's, once, on the lease holder; the page's autoStopIdle went then.
// Since 2026-12-09 (designs/workspace-start) there is no automatic stop at all: dev-api's went too.
test('nothing stops a workspace automatically: neither the page nor dev-api', () => {
  assert.doesNotMatch(source('workspace-status.ts'), /autoStopIdle/);
  const server = source('dev-api/server.mjs');

  assert.doesNotMatch(server, /idleStopTick|idleStops|idle-stop\.mjs/);
  assert.ok(!fs.existsSync(path.join(here, '..', 'dev-api', 'idle-stop.mjs')));
});
