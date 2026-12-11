// R2's hold on every road to an install (multi-user phase 2, P2.13 and P2.15; the plan's 2.8; the pm's R1
// verification, B2): a release whose chart names migrations in `dev.rancher.io/needs-migration` is not installed until
// GET /system/migrations answers each one `applied: true`. release-install.ts's releaseHeld is the one gate, asked before
// anything is claimed by the runner's hand-off (a Rancher with `extensionRepo`, as the person's has), by a carry-on of an
// install another page started, and by a person's Update. Run here as a tab runs it, over a fake Steve and dev-api.
// Mutation: drop the gate from handOff, and the hand-off claims and installs R2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-install-hold-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));

const K = '/k8s/clusters/local';
const RECORD = `${ K }/v1/configmaps/dev-system/dev-release`;
const REPO = `${ K }/v1/catalog.cattle.io.clusterrepos/dev-extension`;
const PLUGIN = `${ K }/v1/catalog.cattle.io.uiplugins/cattle-ui-plugin-system/dev-extension`;
const UPGRADE = '/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade';
const MIGRATIONS = '/dev-api/system/migrations';
const R2 = '0.4.0';
const NEEDS = 'person-adopt,owners,secret-store,person-docs,automation-defs';
const settle = () => new Promise((resolve) => setImmediate(resolve));
const clone = (o) => JSON.parse(JSON.stringify(o));
const fail = (status, message = `HTTP ${ status }`) => Object.assign(new Error(message), { status });

/** GET /system/migrations with phase 1's six applied and phase 2's five as `applied` says (by name, true or false). */
function migrationsWith(applied) {
  const p1 = ['tree-relink', 'grants', 'proof-keys', 'store-labels', 'prefs-labels', 'network'].map((name) => ({ name, applied: true }));

  return [...p1, ...NEEDS.split(',').map((name) => ({ name, applied: applied[name] === true }))];
}

/** A Finish that stopped at secret-store: person-adopt and owners applied, the rest not. */
const STOPPED = migrationsWith({ 'person-adopt': true, owners: true });
const FINISHED = migrationsWith(Object.fromEntries(NEEDS.split(',').map((n) => [n, true])));

/** The index Rancher answers `?link=index` with: R2 needing phase 2's five, R1 and 0.3.950 needing nothing. */
const INDEX = {
  entries: {
    'dev-extension': [
      { version: R2, annotations: { 'catalog.cattle.io/rancher-version': '>= 2.10.0', 'dev.rancher.io/needs-migration': NEEDS } },
      { version: '0.3.950', annotations: {} },
      { version: '0.3.900', annotations: {} },
    ],
  },
};

/** Steve and dev-api as an admin tab's install sees them; every request is logged. */
function fakeCluster({ migrations = STOPPED, index = INDEX, plugin = '0.3.900' } = {}) {
  const s = {
    cm: null, rv: 10, log: [], plugin, pending: '', migrations, index,
  };

  s.fetch = async(url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();

    s.log.push(`${ method } ${ url }`);
    await settle();
    if (url === RECORD && method === 'GET') {
      if (!s.cm) {
        throw fail(404);
      }

      return clone(s.cm);
    }
    if (url === RECORD && method === 'PUT') {
      const body = JSON.parse(init.body);

      s.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(++s.rv) } };

      return clone(s.cm);
    }
    if (url === `${ K }/v1/configmaps` && method === 'POST') {
      const body = JSON.parse(init.body);

      s.cm = { ...body, metadata: { ...body.metadata, resourceVersion: String(++s.rv) } };

      return clone(s.cm);
    }
    if (url === REPO && method === 'PATCH') {
      return {};
    }
    if (url === `${ REPO }?link=index` && method === 'GET') {
      if (!s.index) {
        throw fail(503);
      }

      return clone(s.index);
    }
    if (url === MIGRATIONS && method === 'GET') {
      if (!s.migrations) {
        throw fail(404);
      }

      return { migrations: clone(s.migrations) };
    }
    if (url === UPGRADE && method === 'POST') {
      s.pending = JSON.parse(init.body).charts[0].version;

      return {};
    }
    if (url === PLUGIN && method === 'GET') {
      if (s.pending) {
        s.plugin = s.pending;
        s.pending = '';
      }

      return { spec: { plugin: { version: s.plugin } } };
    }
    throw fail(404);
  };
  s.writes = () => s.log.filter((l) => !l.startsWith('GET '));
  s.upgrades = () => s.log.filter((l) => l === `POST ${ UPGRADE }`);

  return s;
}

let tabs = 0;

/**
 * release-install.ts (or `source`, a mutant) as an admin tab of 0.3.900 runs it, over `cluster`. Timers of ten seconds or
 * less run at once; a later look again is kept, not run.
 */
async function tabOf(cluster, source = read('release-install.ts')) {
  const dir = path.join(scratch, `tab-${ ++tabs }`);
  const name = `holdTab${ tabs }`;
  const later = [];

  fs.mkdirSync(dir);
  for (const file of ['release-install.mjs', 'release-pin.mjs', 'dev-log.mjs', 'finish-update.mjs', 'go-back-agents.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, file));
  }
  globalThis[name] = { cluster, later, probe: null };
  const me = `globalThis.${ name }`;

  fs.writeFileSync(path.join(dir, 'channel.mjs'), 'export const CHANNEL = \'stable\';');
  fs.writeFileSync(path.join(dir, 'api.mjs'), `export const OUR_VERSION = '0.3.900'; export const DEV_API = '/dev-api'; export function clusterBase(c) { return '/k8s/clusters/' + c; } export function devFetch(url, init) { return ${ me }.cluster.fetch(url, init); }`);
  fs.writeFileSync(path.join(dir, 'dashboard.mjs'), 'export function dashboardStore() { return { dispatch() { return Promise.resolve(); } }; }');
  fs.writeFileSync(path.join(dir, 'calls.mjs'), `export function setReleaseInstallProbe(p) { ${ me }.probe = p; }`);
  fs.writeFileSync(path.join(dir, 'tab.mjs'), [
    `const setTimeout = (fn, ms) => { if (ms <= 10000) { return globalThis.setTimeout(fn, 0); } ${ me }.later.push(ms); return 0; };`,
    'const clearTimeout = (t) => globalThis.clearTimeout(t);',
    stripTypeScriptTypes(source)
      .replace('from \'./channel\';', 'from \'./channel.mjs\';').replace('from \'./api\';', 'from \'./api.mjs\';').replace('from \'./dashboard-app\';', 'from \'./dashboard.mjs\';')
      .replace('from \'./page-calls\';', 'from \'./calls.mjs\';'),
  ].join('\n'));
  const mod = await import(pathToFileURL(path.join(dir, 'tab.mjs')).href);
  const held = globalThis[name];

  return {
    mod,
    later,
    steps: () => held.probe().steps.map((s) => `${ s.what }${ s.detail ? `: ${ s.detail }` : '' }`),
    /** Hand it a /live release (or carry on one), and wait until its hand-off has ended. */
    async hear(release, via = 'releaseHandOff') {
      mod[via](release);
      for (let i = 0; i < 4000 && held.probe().running; i++) {
        await settle();
      }
      for (let i = 0; i < 20; i++) {
        await settle();
      }
    },
  };
}

test('the runner\'s hand-off: R2 ready while Finish stopped part way is not claimed or installed, and is looked at again', async() => {
  const cluster = fakeCluster();
  const tab = await tabOf(cluster);

  await tab.hear({ state: 'ready', version: R2 });
  assert.deepEqual(cluster.writes(), [], 'no claim, no refresh, no upgrade');
  assert.deepEqual(cluster.log, [`GET ${ REPO }?link=index`, `GET ${ MIGRATIONS }`], 'the chart\'s needs, then the migrations, and nothing else');
  assert.ok(tab.steps().includes(`held: ${ R2 } needs secret-store, person-docs, automation-defs first`), tab.steps().join('\n'));
  // The delay is `at - Date.now()`, so a clock tick between the two reads takes a millisecond or two off it.
  assert.equal(tab.later.length, 1, 'it looks again once');
  assert.ok(tab.later[0] <= 5 * 60_000 + 1_000 && tab.later[0] > 5 * 60_000 + 1_000 - 50, `it looks again in five minutes: ${ tab.later[0] }`);
  // Finish done: the next look installs it.
  const done = fakeCluster({ migrations: FINISHED });
  const next = await tabOf(done);

  await next.hear({ state: 'ready', version: R2 });
  assert.deepEqual(done.upgrades(), [`POST ${ UPGRADE }`]);
  assert.equal(JSON.parse(done.cm.data.install).state, 'installed');
});

test('a carry-on of an install another page started (state `installing`) asks the same gate', async() => {
  const cluster = fakeCluster();
  const tab = await tabOf(cluster);

  await tab.hear({ state: 'installing', version: R2 }, 'releaseCarryOn');
  assert.deepEqual(cluster.writes(), []);
  assert.ok(tab.steps().some((s) => s.startsWith(`held: ${ R2 } needs`)));
});

test('a person\'s Update: held with the version section\'s words, nothing written; once Finish is done it installs', async() => {
  const cluster = fakeCluster();
  const tab = await tabOf(cluster);

  assert.deepEqual(await tab.mod.installByPress({ version: R2, purpose: 'release' }, { listed: '[]' }), { outcome: 'held', why: 'Finish this update before installing the next one.' });
  assert.deepEqual(cluster.writes(), []);
  const done = fakeCluster({ migrations: FINISHED });
  const pressed = await (await tabOf(done)).mod.installByPress({ version: R2, purpose: 'release' }, { listed: '[]' });

  assert.equal(pressed.outcome, 'installed');
  assert.deepEqual(done.upgrades(), [`POST ${ UPGRADE }`]);
});

test('2.8\'s rule: every named migration applied, and nothing else; an unread list holds; a chart that needs nothing is not held', async() => {
  const holds = async(migrations, version = R2) => {
    const cluster = fakeCluster({ migrations });

    return (await (await tabOf(cluster)).mod.releaseHeld({ version, purpose: 'release' })).held;
  };

  assert.deepEqual(await holds(STOPPED), ['secret-store', 'person-docs', 'automation-defs']);
  assert.deepEqual(await holds(migrationsWith({ 'person-adopt': true, owners: true, 'secret-store': true, 'person-docs': true })), ['automation-defs']);
  assert.deepEqual(await holds(FINISHED), []);
  assert.deepEqual(await holds(null), NEEDS.split(','), 'a dev-api with no GET /system/migrations');
  assert.deepEqual(await holds(STOPPED, '0.3.950'), [], 'a release that needs nothing');
});

test('a chart the index does not list after one refresh is held, since what it needs is unknown; a rollback never is', async() => {
  const cluster = fakeCluster({ index: { entries: { 'dev-extension': [{ version: '0.3.900', annotations: {} }] } } });
  const tab = await tabOf(cluster);

  await tab.hear({ state: 'ready', version: R2 });
  assert.deepEqual(cluster.writes(), [`PATCH ${ REPO }`], 'one refresh, and no claim');
  assert.ok(tab.steps().includes(`held: ${ R2 } needs its chart first`));
  const unread = fakeCluster({ index: null });

  await (await tabOf(unread)).hear({ state: 'ready', version: R2 });
  assert.ok(!unread.writes().some((w) => w.includes('configmaps') || w.includes('upgrade')), 'an index that cannot be read holds too');
  const back = fakeCluster({ plugin: '0.4.0' });

  assert.deepEqual(await (await tabOf(back)).mod.releaseHeld({ version: '0.3.900', purpose: 'rollback' }), { held: [], why: '' });
});

test('every road to installAs asks releaseHeld first, before anything is claimed', () => {
  const source = read('release-install.ts');
  const bodyOf = (head) => source.slice(source.indexOf(head), source.indexOf('\n}\n', source.indexOf(head)));
  const callers = [...source.matchAll(/^(?:export )?async function (\w+)\(/gm)].map((m) => m[1])
    .filter((name) => name !== 'installAs' && /\binstallAs\(/.test(bodyOf(`function ${ name }(`)));

  assert.deepEqual(callers.sort(), ['handOff', 'installByPress']);
  for (const name of callers) {
    const body = bodyOf(`function ${ name }(`);

    assert.ok(body.indexOf('await releaseHeld(wanted)') > 0, `${ name } asks the gate`);
    assert.ok(body.indexOf('await releaseHeld(wanted)') < body.indexOf('readReleaseRecord()'), `${ name } asks before it reads the claim`);
  }
  // The press's caller hands no gate of its own any more: the hold is release-install's.
  assert.doesNotMatch(read('release-updates.ts'), /finishUpdateHeld|held: async/);
});

test('mutation: drop the gate from handOff, and the runner\'s hand-off installs R2 before Finish', async() => {
  const source = read('release-install.ts');
  const gate = /\n {2}\/\/ Before anything is claimed[^\n]*\n {2}const hold = await releaseHeld\(wanted\);\n\n {2}if \(hold\.held\.length\) \{[\s\S]*?\n {4}return;\n {2}\}\n/;

  assert.match(source, gate);
  const cluster = fakeCluster();

  await (await tabOf(cluster, source.replace(gate, '\n'))).hear({ state: 'ready', version: R2 });
  assert.deepEqual(cluster.upgrades(), [`POST ${ UPGRADE }`], 'the mutant installs it');
});
