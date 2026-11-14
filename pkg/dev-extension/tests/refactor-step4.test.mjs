// Step 4 of the data-model refactor: dead and per-tab paths deleted, pod names memoised, the
// sidebar's sweep trimmed (docs/data-model/refactor-plan.md, proposed-model.md §6).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionOf } from '../dev-api/automation-rules.mjs';
import { seedRollout, seedRolloutStep } from '../dev-api/seed-rollout.mjs';
import { terminalsToRepair } from '../dev-api/workspace-setup.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';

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
    assert.ok(!server.includes(gone), `dev-api has no ${ gone }`);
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

// ── 2. /workspaces/coded ─────────────────────────────────────────────────────────────────────

test('the tab no longer asks dev-api which checkouts have commits; dev-api\'s statuses carry it', () => {
  const statuses = source('workspace-status.ts');

  assert.ok(!server.includes('/workspaces/coded') && !server.includes('workspaces\\/coded'), 'no route, no OpenAPI entry');
  assert.doesNotMatch(statuses, /refreshCoded|\/workspaces\/coded|CODED_EVERY_MS/);
  // What is left reads `coded` only where this tab derives the stage itself, fed by the page's own git.
  assert.equal((statuses.match(/coded\[name\] \|\| false/g) || []).length, 3);
  assert.match(source('workspace-rail.ts'), /noteCoded\(workspace, /);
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
  const make = new Function('k8s', 'terminalsToRepair', 'singleFlight', 'LABEL_WORKSPACE', 'wsDeletingNames', 'wsFinishNamespace', 'WS_TERMINAL_MAP', `${ code }\nreturn repairTerminals;`);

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
      terminalsToRepair,
      singleFlight,
      LABEL,
      () => new Set(),
      async(name, title) => finished.push([name, title]),
      'dev-terminal',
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
