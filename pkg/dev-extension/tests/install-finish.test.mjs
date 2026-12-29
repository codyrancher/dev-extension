// How setup ends, and how a page decides whether there is one to run. Setup is done only once the person who ran it has
// a record: stamped done without it, dev-api answers everybody 409 and no page asks again (the locked setup found on
// 2026-12-14). And a look at the cluster that failed is made again, not taken as "not set up" until a reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

import * as marker from '../install-situation.mjs';
import { moduleOf } from './module-of.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const refused = (status, message = `HTTP ${ status }`) => Object.assign(new Error(message), { status });
const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * install-setup.ts over a dev-api whose POST /system/adopt answers each of `answers` in turn. `recorded` is what it answers
 * once setup is done, `{}` from an older one, which records nothing; a number is a refusal.
 */
function setupOver(answers, calls = [], recorded = { doneAt: 5 }) {
  return moduleOf('install-setup.ts', {
    CHANNEL:              'stable',
    DEV_API:              '/dev-api',
    DEV_SYSTEM_NAMESPACE: 'dev-system',
    OUR_VERSION:          '1.0.0',
    clusterBase:          () => '',
    removalFoldersOf:     () => null,
    markerOf:             () => ({ startedAt: 1 }),
    SETUP_MARKER:         'marker',
    installState:         {},
    keptRow:              () => null,
    markKept:             (status) => calls.push(`kept ${ status }`),
    markFinish:           () => {},
    setupRunning:         () => true,
    currentOwner:         async() => 'local---u-a',
    readMe:               async(force) => calls.push(`readMe ${ force }`),
    RELEASE_TRACK_GOOD:   'good',
    writeReleaseRecord:   async(was, data) => calls.push(`record ${ JSON.stringify([was, data]) }`),
    forgetSecretStore:    () => calls.push('forget'),
    setTimeout:           (fn) => setImmediate(fn),
    window:               { sessionStorage: { getItem: () => 'tab', setItem: () => {} } },
    sessionStorage:       { getItem: () => 'tab', setItem: () => {} },
    devFetch:             async(url, init = {}) => {
      if (init.body?.includes('"done"')) {
        calls.push(`done ${ JSON.stringify(JSON.parse(init.body).done) }`);
        const status = typeof recorded === 'number' ? recorded : answers[0];

        if (status !== 200) {
          throw refused(status);
        }

        return recorded;
      }
      if (url === '/dev-api/system/adopt') {
        calls.push('adopt');
        const answer = answers.length > 1 ? answers.shift() : answers[0];

        if (answer !== 200) {
          throw refused(answer);
        }

        return { adopted: true };
      }
      if (init.method === 'PATCH') {
        calls.push(`marker ${ JSON.stringify(JSON.parse(init.body)).includes('doneAt') ? 'done' : '' }`);
      }

      return { metadata: { uid: 'p' }, data: [] };
    },
  }, ['markSetupDone', 'adoptInstaller']);
}

test('setup is not stamped done while dev-api cannot make the installing person\'s record', { timeout: 15_000 }, async() => {
  for (const status of [503, 500, 403, 0]) {
    const calls = [];

    await assert.rejects(setupOver([status], calls).markSetupDone(), (e) => e.status === status);
    assert.deepEqual(calls, ['adopt', 'adopt', 'adopt'], `${ status }: asked three times, and no doneAt written`);
  }
  const calls = [];

  await setupOver([503, 200], calls).markSetupDone();
  assert.deepEqual(calls.slice(0, 5), ['adopt', 'adopt', 'readMe true', 'forget', 'done {"pluginUid":"p","version":"1.0.0"}'], 'and done once it went through');
  // With no version recorded, an update made on Rancher's Extensions page is never checked, nor taken back when it is bad.
  assert.equal(calls[5], 'record [null,{"good":"1.0.0"}]', 'the version to go back to, created and never written over');
});

test('an answer that will not change ends setup as before: no Rancher user, or a dev-api with no such route', { timeout: 15_000 }, async() => {
  for (const status of [400, 404, 405]) {
    const calls = [];

    await setupOver([status], calls).markSetupDone();
    assert.deepEqual(calls.filter((c) => c === 'adopt').length, 1);
    assert.ok(calls.includes('marker done'), String(status));
  }
  // V64: one that made no record is not such an answer. Everybody was shut out of a setup that said it was done.
  const calls = [];

  await assert.rejects(setupOver([409], calls).markSetupDone(), (e) => e.status === 409);
  assert.deepEqual(calls, ['adopt', 'kept failed'], 'asked once, said on its row, and no doneAt written');
});

test('dev-api records that setup is done; the page does it itself only where dev-api is older', { timeout: 15_000 }, async() => {
  const calls = [];

  await setupOver([200], calls).markSetupDone();
  assert.equal(calls.includes('marker done'), false, 'a cluster can refuse the person that write');
  const older = [];

  await setupOver([200], older, {}).markSetupDone();
  assert.deepEqual(older.slice(4, 6), ['marker done', 'record [null,{"good":"1.0.0"}]']);

  // Refused or no answer: setup is not over, and whoever asked is told that the record itself is made.
  for (const status of [502, 503, 0]) {
    const failed = [];

    await assert.rejects(setupOver([200], failed, status).markSetupDone(), (e) => e.status === status && e.adopted === true);
    assert.deepEqual(failed.map((c) => c.split(' ')[0]), ['adopt', 'readMe', 'forget', 'done']);
  }
  await assert.rejects(setupOver([503], []).markSetupDone(), (e) => !e.adopted, 'a record that is not made is another matter');
});

test('while the record is not made the rows say so, nothing opens, and the next pass tries again', { timeout: 15_000 }, async() => {
  const steps = ['cluster', 'rbac', 'devApi'].map((id) => ({ id, status: 'ready' }));
  const state = {
    steps, setupStartedAt: 1, setupDoneAt: 0, setUp: false, readyCard: false, following: false, writing: {}, problems: {},
  };
  const said = [];
  let released = 0;
  let fails = true;
  let doneAt = 0;
  const asked = [];
  const { readInstallReadiness } = moduleOf('install-readiness.ts', {
    DEV_SYSTEM_NAMESPACE:   'dev-system',
    AGENT_NS:               'dev-agents',
    AGENT_OBJECT:           'agent',
    API_NAME:               'dev-api',
    clusterBase:            () => '',
    installState:           state,
    registerInstallVerify:  () => {},
    devFetch:               async() => ({ metadata: { annotations: { [marker.SETUP_MARKER]: JSON.stringify({ startedAt: 1, doneAt }) } } }),
    markerOf:               marker.markerOf,
    readMe:                 async(force) => asked.push(force),
    forgetSecretStore:      () => asked.push('store'),
    resetUiAggReadRoad:     () => {},
    installPodsRunningSince: () => 0,
    installRightRefused:    () => null,
    serviceReadinessOf:     () => ({ state: 'ready', reason: '' }),
    markInstallWritten:     () => {},
    releaseSetupHold:       () => released++,
    probeDevApiHealth:      async() => true,
    installSetupReady:      (rows) => rows.every((r) => r.status === 'ready'),
    meNow:                  { finish: '' },
    keptRow:                () => null,
    setInstallStep:         (id, status, detail = '', reason = '') => {
      Object.assign(steps.find((s) => s.id === id) || {}, { status, detail, reason });
      if (status === 'failed') {
        said.push([id, detail, reason]);
      }
    },
    load: async(file) => {
      assert.equal(file, './install-setup');

      return {
        markSetupDone: async() => {
          if (fails) {
            throw refused(503, 'dev-api could not read the person records; ask again.');
          }
        },
      };
    },
  }, ['readInstallReadiness']);

  assert.equal(await readInstallReadiness(), true, 'still coming up: read again');
  assert.deepEqual(said, [['devApi', 'Running, but it could not make your record yet. Trying again.', 'dev-api could not read the person records; ask again.']]);
  assert.deepEqual([state.setupDoneAt, state.setUp, state.readyCard, released], [0, false, false, 0], 'no "Workbench is installed." over a locked one');

  fails = false;
  steps.find((s) => s.id === 'devApi').status = 'ready';
  await readInstallReadiness();
  assert.ok(state.setupDoneAt && state.setUp && state.readyCard && released === 1);

  // A second tab following that setup: every row is ready a few seconds before the record is made.
  Object.assign(state, { setupDoneAt: 0, readyCard: false, following: true });
  assert.equal(await readInstallReadiness(), true, 'read again');
  assert.deepEqual([state.readyCard, asked.splice(0)], [false, [true]], 'not installed until the tab running it says so');
  doneAt = 5;
  await readInstallReadiness();
  assert.deepEqual([state.readyCard, asked], [true, [true, 'store']], 'and it asks for the record there was none of before');
});

/** install-setup.ts in one page load of a tab whose sessionStorage is `kept`, over one dev-system namespace. */
function tabOver(cluster, kept = new Map()) {
  const events = {};
  const ticks = [];
  const state = { setupStartedAt: 1, setupDoneAt: 0, interrupted: false };
  const api = moduleOf('install-setup.ts', {
    ...marker,
    CHANNEL:              'stable',
    DEV_API:              '/dev-api',
    DEV_SYSTEM_NAMESPACE: 'dev-system',
    OUR_VERSION:          '1.0.0',
    AGENT_NS:             'dev-agents',
    clusterBase:          () => '',
    removalFoldersOf:     () => null,
    installState:         state,
    keptRow:              () => null,
    markFinish:           () => {},
    setupRunning:         () => true,
    currentOwner:         async() => 'local---u-a',
    readMe:               async() => null,
    forgetSecretStore:    () => {},
    RELEASE_TRACK_GOOD:   'good',
    writeReleaseRecord:   async() => true,
    setInterval:          (fn) => ticks.push(fn),
    clearInterval:        () => {},
    window:               { addEventListener: (name, fn) => (events[name] = fn), removeEventListener: (name) => delete events[name] },
    sessionStorage:       { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v) },
    devFetch:             async(url, init = {}) => {
      if (init.method === 'PATCH') {
        const { resourceVersion, annotations } = JSON.parse(init.body).metadata;

        if (cluster.hang) {
          cluster.hang = false;
          await new Promise((resolve, reject) => init.timeoutMs && setImmediate(reject, refused(0, 'no answer in time')));
        }
        cluster.writes.push(init.keepalive ? 'closing' : 'open');
        // The API server's own rule: a write that names a version is for that version alone.
        if (resourceVersion && resourceVersion !== String(cluster.version || 0)) {
          throw refused(409);
        }
        cluster.version = (cluster.version || 0) + 1;
        cluster.annotations = { ...cluster.annotations, ...annotations };
      }
      const seen = structuredClone({ metadata: { uid: 'n', resourceVersion: String(cluster.version || 0), annotations: cluster.annotations }, data: [] });

      await cluster.slow?.();

      return seen;
    },
  }, ['SETUP_TAB', 'startSetupBeat', 'markSetupDone', 'setupEnded']);

  return { api, state, events, ticks, kept };
}

test('a reloaded tab carries its own setup on, and a closed one gives it up as it goes', { timeout: 15_000 }, async() => {
  const cluster = { writes: [], annotations: {} };
  const first = tabOver(cluster);
  const now = Date.now();

  cluster.annotations[marker.SETUP_MARKER] = JSON.stringify({ startedAt: now, beat: now, tab: first.api.SETUP_TAB });
  const situation = (tab) => marker.setupSituationOf({ devSystem: {}, devAgents: {}, marker: marker.markerOf({ metadata: cluster }) }, { now: now + 100, tab }).kind;

  assert.equal(situation(tabOver(cluster, first.kept).api.SETUP_TAB), 'resume', 'the same tab, loaded again');
  assert.equal(situation(tabOver(cluster).api.SETUP_TAB), 'following', 'another tab follows');

  first.api.startSetupBeat();
  await tick();
  assert.deepEqual(cluster.writes, [], 'a new setup\'s marker comes with its namespace');
  first.ticks[0]();
  await tick();
  first.events.pagehide();
  await tick();
  assert.deepEqual(cluster.writes, ['open', 'closing'], 'one write the browser finishes after the page is gone');
  assert.equal(situation(tabOver(cluster).api.SETUP_TAB), 'resume', 'whoever comes next carries it on at once');

  const next = tabOver(cluster);

  next.state.interrupted = true;
  next.api.startSetupBeat();
  await tick();
  assert.equal(marker.markerOf({ metadata: cluster }).tab, next.api.SETUP_TAB, 'claimed as it is carried on');
  assert.equal(situation(tabOver(cluster).api.SETUP_TAB), 'following');
});

test('a beat under way as setup ends does not take the end away', { timeout: 15_000 }, async() => {
  const cluster = { writes: [], annotations: { [marker.SETUP_MARKER]: JSON.stringify({ startedAt: 1, beat: 1, tab: 'x' }) } };
  const { api, ticks, events } = tabOver(cluster);
  let answer;

  api.startSetupBeat();
  // The beat has read the marker, and its answer is on the way while setup is stamped done.
  cluster.slow = () => {
    cluster.slow = null;

    return new Promise((resolve) => (answer = resolve));
  };
  ticks[0]();
  await tick();
  const done = api.markSetupDone();

  for (let n = 0; n < 10; n++) {
    await tick();
  }
  answer();
  await done;
  for (let n = 0; n < 10; n++) {
    await tick();
  }
  assert.ok(marker.markerOf({ metadata: cluster }).doneAt);
  const before = cluster.writes.length;

  events.pagehide();
  await tick();
  assert.equal(cluster.writes.length, before, 'and nothing is given up once it is done');
});

/** install-gate.ts for an administrator, over a cluster whose setup facts read as each of `looks` in turn (null fails). */
function gateOver(looks, { names = false, deployment = 200 } = {}) {
  const log = [];
  let waits = 0;
  const state = { steps: [], setUp: false, phase: 'idle' };
  const store = { getters: {} };
  const api = moduleOf('install-gate.ts', {
    installState:         state,
    installNames:         { known: names },
    whenLoggedIn:         (fn) => fn(),
    whenDashboardStore:   (fn) => fn(store),
    whenManagementReady:  (_store, fn) => fn(),
    isAdminUser:          () => true,
    markAdmin:            () => {},
    takeAdminAnswer:      () => {},
    clusterBase:          () => '',
    DEV_SYSTEM_NAMESPACE: 'dev-system',
    markNeedsConsent:     () => log.push('consent'),
    markSetupPending:     () => log.push('hold'),
    markKept:             (status) => log.push(`kept ${ status }`),
    setInstallStep:       (id) => log.push(`reads ${ id }`),
    verifyInstallNow:     async() => log.push('verify'),
    releaseSetupHold:     () => log.push('release'),
    // Ten looks and no more: a gate that never settles fails its test rather than running on.
    setTimeout:           (fn) => (waits++ < 10 ? setImmediate(fn) : 0),
    setupSituation:       (facts) => ({ kind: facts.kind }),
    devFetch:             async() => {
      if (deployment !== 200) {
        throw refused(deployment);
      }
    },
    readSetupFacts: async() => {
      const look = looks.length > 1 ? looks.shift() : looks[0];

      log.push(look ? 'read' : 'no answer');
      if (!look) {
        throw refused(502);
      }

      return look;
    },
  }, ['whenInstallAllowed']);

  return { api, log, state };
}

test('a cluster that did not answer is asked again: a set-up one goes on, a new one gets its setup card', { timeout: 15_000 }, async() => {
  const { api, log, state } = gateOver([null, null, { kind: 'set-up' }]);
  const ran = await new Promise((resolve) => api.whenInstallAllowed(() => resolve(true)));

  assert.equal(ran, true);
  assert.equal(state.setUp, true);
  assert.deepEqual(log, ['no answer', 'hold', 'no answer', 'hold', 'read', 'release'], 'held only until it answered');

  const fresh = gateOver([null, { kind: 'fresh' }], { names: true, deployment: 404 });
  let installed = false;

  fresh.api.whenInstallAllowed(() => {
    installed = true;
  });
  for (let n = 0; n < 12; n++) {
    await tick();
  }
  assert.deepEqual(fresh.log, ['no answer', 'hold', 'read', 'consent']);
  assert.equal(installed, false, 'nothing is made before they say so');
});

test('what an earlier Workbench kept has its row from the start of a setup, and none once one is done (V64)', { timeout: 15_000 }, async() => {
  const keptFolders = { at: 'then' };

  for (const [kind, seen] of [['set-up', ['read', 'release']], ['resume', ['read', 'kept pending', 'hold']], ['fresh', ['read', 'kept pending', 'consent']]]) {
    const { api, log } = gateOver([{ kind, keptFolders }], { names: true });

    api.whenInstallAllowed(() => undefined);
    for (let n = 0; n < 12; n++) {
      await tick();
    }
    assert.deepEqual(log, seen, kind);
  }
  const follows = gateOver([{ kind: 'following', keptFolders }], { names: true });

  follows.state.steps = [{ id: 'devApi' }, { id: 'kept' }];
  follows.api.whenInstallAllowed(() => undefined);
  for (let n = 0; n < 12; n++) {
    await tick();
  }
  assert.deepEqual(follows.log.slice(0, 5), ['read', 'kept pending', 'hold', 'reads devApi', 'verify'], 'it waits for the others in a tab that follows too');
});

test('two reads that fail do not make a new Rancher a set-up one: nothing is installed without the card', { timeout: 15_000 }, async() => {
  for (const deployment of [502, 0, 403]) {
    const { api, log, state } = gateOver([null, { kind: 'fresh' }], { names: true, deployment });
    let installed = false;

    api.whenInstallAllowed(() => {
      installed = true;
    });
    for (let n = 0; n < 12; n++) {
      await tick();
    }
    assert.deepEqual(log, ['no answer', 'hold', 'read', 'consent'], `HTTP ${ deployment }`);
    assert.deepEqual([installed, state.setUp], [false, false]);
  }
});

test('with the names known and dev-api there, a failed look still brings the cluster up to date at once', { timeout: 15_000 }, async() => {
  const { api, log } = gateOver([null], { names: true });

  await new Promise((resolve) => api.whenInstallAllowed(() => resolve(true)));
  assert.deepEqual(log, ['no answer', 'release']);
});

/** probeDevApiHealth over a dev-api that answers GET /me 409 `setup` until somebody is adopted. */
function probeOver(state, adoptWorks = true, ended = async() => true) {
  const src = read('api-bootstrap.ts');
  const at = src.indexOf('let adoptRefused');
  const code = stripTypeScriptTypes(src.slice(at, src.indexOf('\n}\n', src.indexOf('export async function probeDevApiHealth')) + 3))
    .replace(/^export /gm, '').replace(/await import\(/g, 'await load(');
  const seen = { adopts: 0, finish: null, reachable: null };
  const meNow = { finish: 'setup', known: false };
  let adopted = false;
  let row = null;
  const deps = {
    keptRow:              () => row,
    markKept:             (status) => (row = { status }),
    installState:         { finish: '', ...state },
    meNow,
    DEV_API:              '',
    devFetch:             async() => ({}),
    meRecordFinishForm:   () => '',
    finishOfHealth:       () => '',
    probeAsPerson:        async() => true,
    markNoAccess:         () => {},
    markFinish:           (form) => (seen.finish = form),
    markDevApiReachable:  (ok) => (seen.reachable = ok),
    readMe:               async() => {
      meNow.finish = adopted ? '' : 'setup';

      return adopted ? { owner: 'local---u-a' } : null;
    },
    load: async() => ({
      setupEnded:     ended,
      adoptInstaller: async() => {
        seen.adopts++;
        if (!adoptWorks) {
          row = { status: adoptWorks === false ? 'failed' : 'running' };
          throw refused(503);
        }
        adopted = true;
      },
    }),
  };

  return { seen, probe: new Function(...Object.keys(deps), `${ code }\nreturn probeDevApiHealth;`)(...Object.values(deps)) };
}

test('a cluster an earlier setup left without anybody\'s record opens at an administrator\'s next page', { timeout: 15_000 }, async() => {
  const healed = probeOver({ admin: true, setUp: true });

  assert.equal(await healed.probe(), true);
  assert.deepEqual(healed.seen, { adopts: 1, finish: '', reachable: true });

  const failing = probeOver({ admin: true, setUp: true }, false);

  await failing.probe();
  await failing.probe();
  assert.deepEqual(failing.seen, { adopts: 1, finish: 'setup', reachable: true }, 'one that was refused waits for Retry setup, and is not asked again at every probe');
  const away = probeOver({ admin: true, setUp: true }, 0);

  await away.probe();
  await away.probe();
  assert.equal(away.seen.adopts, 2, 'a dev-api that was not there for a moment is asked again');
  for (const state of [{ admin: null, setUp: true }, { admin: true, setUp: false }, { admin: true, setUp: true, setupStartedAt: 5 }]) {
    const other = probeOver(state);

    await other.probe();
    assert.equal(other.seen.adopts, 0, JSON.stringify(state));
  }
});

test('a closing tab does not take back the end another tab wrote', { timeout: 15_000 }, async() => {
  const cluster = { writes: [], annotations: { [marker.SETUP_MARKER]: JSON.stringify({ startedAt: 1, beat: 1, tab: 'x' }) } };
  const closing = tabOver(cluster);

  closing.api.startSetupBeat();
  closing.ticks[0]();
  await tick();
  await tabOver(cluster).api.markSetupDone();
  assert.ok(marker.markerOf({ metadata: cluster }).doneAt);
  closing.events.pagehide();
  await tick();
  assert.equal(cluster.writes.at(-1), 'closing', 'it cannot know, so it still asks');
  assert.ok(marker.markerOf({ metadata: cluster }).doneAt, 'and is refused');
});

test('a beat nothing answers does not hold up the end of setup', { timeout: 15_000 }, async() => {
  const cluster = { writes: [], hang: true, annotations: { [marker.SETUP_MARKER]: JSON.stringify({ startedAt: 1, beat: 1, tab: 'x' }) } };
  const { api, ticks } = tabOver(cluster);

  api.startSetupBeat();
  ticks[0]();
  await tick();
  assert.equal(await Promise.race([api.markSetupDone().then(() => 'done'), new Promise((resolve) => setTimeout(resolve, 1_000, 'held'))]), 'done');
  assert.ok(marker.markerOf({ metadata: cluster }).doneAt);
});

test('nobody is adopted while another administrator\'s setup runs, or while that cannot be read', { timeout: 15_000 }, async() => {
  const cluster = { writes: [], annotations: { [marker.SETUP_MARKER]: JSON.stringify({ startedAt: 1, beat: 1, tab: 'x' }) } };
  const { api } = tabOver(cluster);
  const page = probeOver({ admin: true, setUp: true }, true, api.setupEnded);

  await page.probe();
  assert.equal(page.seen.adopts, 0, 'theirs is running');
  cluster.slow = () => {
    throw refused(502);
  };
  await page.probe();
  assert.equal(page.seen.adopts, 0, 'not known');
  cluster.slow = null;
  cluster.annotations = { [marker.SETUP_MARKER]: JSON.stringify({ startedAt: 1, doneAt: 2 }) };
  await page.probe();
  assert.equal(page.seen.adopts, 1, 'ended without a record: asked again, not once a page');
});
