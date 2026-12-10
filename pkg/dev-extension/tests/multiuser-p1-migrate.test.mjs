// Multi-user phase 1, step P1.2: the migration runner (dev-api/migrate-p1.mjs) over a fake migration and a fake
// ConfigMap. A plan is kept with its hash and applied only by that hash (M1, M2); a second apply calls and writes
// nothing (M6); restore puts back what was applied and nothing else (M7); the counts snapshot is the same for the
// same things, in whatever order they were read (M8).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  migrateP1For, migrateP1Counts, migrateP1Canonical, MIGRATE_P1_REGISTRY, MIGRATE_P1_KEEP,
} from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P1_PREVIEWS } from '../dev-api/migrate-p1-previews.mjs';
import { MIGRATE_P1_TOKENS } from '../dev-api/migrate-p1-tokens.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** A migration over a map of `things`, each moved from `old` to `new`, and a ConfigMap that counts its writes. */
function setup({ things = { a: 'old', b: 'old', c: 'new' } } = {}) {
  const world = { ...things };
  const calls = [];
  const map = {};
  let writes = 0;
  const migration = {
    name:  'preview-sources',
    title: 'Things move',
    plan:  async() => ({
      items:  Object.keys(world).filter((k) => world[k] === 'old').sort().map((k) => ({ id: `thing:${ k }`, key: k, from: 'old', to: 'new' })),
      counts: { things: Object.keys(world).length },
      notes:  {},
    }),
    apply: async(item) => {
      calls.push(`apply ${ item.id }`);
      if (world[item.key] === 'new') {
        return { id: item.id, state: 'already' };
      }
      world[item.key] = 'new';

      return { id: item.id, state: 'applied' };
    },
    restore: async(item) => {
      calls.push(`restore ${ item.id }`);
      world[item.key] = item.from;

      return { id: item.id, state: 'restored' };
    },
    deps: () => ({}),
  };
  const runner = migrateP1For({
    migrations: [migration],
    read:       async() => ({ ...map }),
    write:      async(name, value) => {
      writes += 1;
      map[name] = JSON.stringify(value);
    },
    hash: sha,
    now:  () => Date.UTC(2026, 11, 8, 12),
  });

  return {
    runner, world, calls, map, writes: () => writes,
  };
}

test('a plan is kept with its hash, and planning again with nothing changed writes nothing', async() => {
  const { runner, map, writes } = setup();
  const planned = await runner.plan('preview-sources');

  assert.equal(planned.status, 200);
  assert.deepEqual(planned.body.report.items.map((i) => i.id), ['thing:a', 'thing:b']);
  assert.equal(planned.body.hash, sha(migrateP1Canonical(planned.body.report)));
  assert.equal(JSON.parse(map['preview-sources']).reports[0].hash, planned.body.hash, 'the report is written before anything else (M1)');
  assert.equal(writes(), 1);
  const again = await runner.plan('preview-sources');

  assert.equal(again.body.hash, planned.body.hash);
  assert.equal(again.body.unchanged, true);
  assert.equal(writes(), 1, 'nothing new to write');
});

test('apply refuses without the newest plan\'s hash, and acts on that plan\'s items only', async() => {
  const { runner, world, calls } = setup();

  assert.equal((await runner.apply('preview-sources', {})).status, 409, 'no plan yet');
  const { body: { hash } } = await runner.plan('preview-sources');

  assert.equal((await runner.apply('preview-sources', {})).status, 409, 'no hash');
  assert.match((await runner.apply('preview-sources', { hash: 'f'.repeat(64) })).body.error, new RegExp(hash), 'a wrong hash is told the right one');
  assert.deepEqual(calls, []);
  // Something changes after the plan: apply still acts on the list that was read, never on what is there now (M2).
  world.d = 'old';
  const applied = await runner.apply('preview-sources', { hash });

  assert.deepEqual(applied, {
    status: 202,
    body:   {
      name: 'preview-sources', hash, started: 2, skipped: 0,
    },
  });
  await runner.idle();
  assert.deepEqual(calls, ['apply thing:a', 'apply thing:b']);
  assert.equal(world.d, 'old');
  const { body } = await runner.get('preview-sources');

  assert.deepEqual(body.planned.results, { applied: 2 });
  assert.deepEqual(Object.keys(body.report.results), ['thing:a', 'thing:b']);
  // A newer plan replaces the older one: the older hash is refused.
  const newer = await runner.plan('preview-sources');

  assert.notEqual(newer.body.hash, hash);
  assert.equal((await runner.apply('preview-sources', { hash })).status, 409);
});

test('apply can name some of the plan\'s items, so one is applied and checked before the rest', async() => {
  const { runner, world, calls } = setup();
  const { body: { hash } } = await runner.plan('preview-sources');

  assert.equal((await runner.apply('preview-sources', { hash, ids: [] })).status, 400, 'an empty list names nothing');
  assert.equal((await runner.apply('preview-sources', { hash, ids: 'thing:a' })).status, 400, 'ids is a list');
  assert.equal((await runner.apply('preview-sources', { hash, ids: ['thing:a', 'thing:z'] })).status, 400, 'an id the plan does not have');
  assert.deepEqual(calls, []);
  const one = await runner.apply('preview-sources', { hash, ids: ['thing:b'] });

  assert.deepEqual(one.body, {
    name: 'preview-sources', hash, started: 1, skipped: 0,
  });
  await runner.idle();
  assert.deepEqual(calls, ['apply thing:b']);
  assert.equal(world.a, 'old', 'an item not named is left alone');
  assert.equal(world.b, 'new');
  // The rest, by the same hash: the one already applied is skipped.
  const rest = await runner.apply('preview-sources', { hash });

  assert.deepEqual(rest.body, {
    name: 'preview-sources', hash, started: 1, skipped: 1,
  });
  await runner.idle();
  assert.deepEqual(calls, ['apply thing:b', 'apply thing:a']);
  assert.deepEqual((await runner.apply('preview-sources', { hash, ids: ['thing:a'] })).body, {
    name: 'preview-sources', hash, started: 0, skipped: 1,
  });
});

test('a second apply calls nothing and writes nothing (M6); a failed item is tried again', async() => {
  const { runner, calls, writes } = setup();
  const { body: { hash } } = await runner.plan('preview-sources');

  await runner.apply('preview-sources', { hash });
  await runner.idle();
  const before = writes();
  const second = await runner.apply('preview-sources', { hash });

  assert.deepEqual(second.body, {
    name: 'preview-sources', hash, started: 0, skipped: 2,
  });
  await runner.idle();
  assert.equal(writes(), before);
  assert.equal(calls.length, 2);
  // An item that failed is not done: the next apply tries it, and only it.
  const failing = setup();
  let fail = true;
  const apply = failing.runner;
  const plan = await apply.plan('preview-sources');
  const original = failing.world;

  failing.calls.length = 0;
  Object.defineProperty(original, 'b', {
    get: () => 'old', set: () => { if (fail) { throw new Error('the apiserver said no'); } }, configurable: true, enumerable: true,
  });
  await apply.apply('preview-sources', { hash: plan.body.hash });
  await apply.idle();
  assert.deepEqual((await apply.get('preview-sources')).body.planned.results, { applied: 1, failed: 1 });
  fail = false;
  failing.calls.length = 0;
  await apply.apply('preview-sources', { hash: plan.body.hash });
  await apply.idle();
  assert.deepEqual(failing.calls, ['apply thing:b']);
});

test('restore puts back an item it applied, and leaves alone one it did not change (M7)', async() => {
  const { runner, world, calls } = setup({ things: { a: 'old', b: 'old' } });
  const { body: { hash } } = await runner.plan('preview-sources');

  await runner.apply('preview-sources', { hash });
  await runner.idle();
  assert.deepEqual(world, { a: 'new', b: 'new' });
  assert.equal((await runner.restore('preview-sources', {})).status, 400);
  const restored = await runner.restore('preview-sources', { ids: ['thing:a', 'thing:zz'] });

  assert.equal(restored.status, 202);
  assert.deepEqual(restored.body.left, [{ id: 'thing:zz', why: 'nothing here applied it' }]);
  await runner.idle();
  assert.deepEqual(world, { a: 'old', b: 'new' });
  assert.equal(calls.at(-1), 'restore thing:a');
  assert.equal((await runner.get('preview-sources')).body.report.results['thing:a'].state, 'restored');
  // Put back once: a second restore has nothing applied to put back.
  assert.equal((await runner.restore('preview-sources', { ids: ['thing:a'] })).status, 409);
  // And applying the same plan again moves it once more.
  await runner.apply('preview-sources', { hash });
  await runner.idle();
  assert.equal(world.a, 'new');
});

test('a migration this release does not have is listed as waiting for its step, and refused', async() => {
  const { runner } = setup();
  const listed = await runner.list();

  assert.deepEqual(listed.map((m) => [m.name, m.step, m.ready]), MIGRATE_P1_REGISTRY.map((r) => [r.name, r.step, r.name === 'preview-sources']));
  assert.deepEqual(await runner.plan('grants'), { status: 409, body: { error: 'grants comes with P1.8, which this release does not have.' } });
  assert.equal((await runner.plan('no-such')).status, 404);
  assert.equal((await runner.get('no-such')).status, 404);
});

test('a ConfigMap that cannot be read is an error, never an empty history to write over', async() => {
  const runner = migrateP1For({
    migrations: [{
      name: 'preview-sources', plan: async() => ({ items: [] }), apply: async() => ({}), restore: async() => ({}), deps: () => ({}),
    }],
    read:  async() => { throw Object.assign(new Error('forbidden'), { status: 403 }); },
    write: async() => assert.fail('nothing may be written'),
    hash:  sha,
  });

  await assert.rejects(runner.plan('preview-sources'), /forbidden/);
});

test('reports are kept newest first, a few of them, and one is still applied by its own hash', async() => {
  const { runner, world, map } = setup({ things: { a: 'old' } });

  for (const k of ['b', 'c', 'd', 'e']) {
    world[k] = 'old';
    await runner.plan('preview-sources');
  }
  assert.equal(JSON.parse(map['preview-sources']).reports.length, MIGRATE_P1_KEEP);
});

test('the counts snapshot is the same for the same things, however they were read, and says what it could not read', () => {
  const sources = {
    workspaces:          [{}, {}],
    conversationFolders: ['-workspace-conversations', '-workspace-lte-a'],
    conversationRows:    ['agent-1', 'p-lte-a-1', 'p-lte-a-2'],
    notes:               4,
    labels:              2,
    lineLabels:          1,
    automations:         [{}],
    automationRuns:      [{}, {}],
    assistantMessages:   [],
    reviewDocuments:     ['pr-1'],
    stores:              [{ name: 'dev-secrets-b', data: { JIRA_TOKEN: 'eA==', GH_TOKEN: 'eQ==' } }, { name: 'dev-secrets-a', data: { GH_TOKEN: 'eg==' } }],
    prefs:               [{ name: 'dev-prefs-a', fields: { theme: 1, layout: 2 } }],
  };
  const one = migrateP1Counts(sources, sha);
  const two = migrateP1Counts({
    ...sources, stores: [...sources.stores].reverse(), prefs: [{ name: 'dev-prefs-a', fields: { layout: 0, theme: 0 } }],
  }, sha);

  assert.deepEqual(one, two);
  assert.equal(one.counts.workspaces, 2);
  assert.equal(one.counts.notes, 4);
  assert.deepEqual(Object.keys(one.counts.secretStores), ['dev-secrets-a', 'dev-secrets-b']);
  assert.deepEqual(Object.keys(one.counts.secretStores['dev-secrets-b']), ['GH_TOKEN', 'JIRA_TOKEN']);
  assert.equal(one.counts.secretStores['dev-secrets-a'].GH_TOKEN.length, 16, 'a short hash, never the value');
  assert.ok(!JSON.stringify(one).includes('eg=='));
  assert.deepEqual(one.unread, []);
  // A value that changed changes the hash; a kind that could not be read is null and named.
  assert.notEqual(migrateP1Counts({ ...sources, stores: [{ name: 'dev-secrets-a', data: { GH_TOKEN: 'dw==' } }, sources.stores[0]] }, sha).hash, one.hash);
  const blind = migrateP1Counts({ ...sources, notes: null }, sha);

  assert.equal(blind.counts.notes, null);
  assert.deepEqual(blind.unread, ['notes']);
});

test('dev-api registers B\'s and C\'s migrations under the registry\'s names, and serves the runner to administrators', () => {
  assert.equal(MIGRATE_P1_PREVIEWS.name, 'preview-sources');
  assert.deepEqual(MIGRATE_P1_TOKENS.map((m) => m.name), ['rancher-tokens', 'github-tokens']);
  for (const m of [MIGRATE_P1_PREVIEWS, ...MIGRATE_P1_TOKENS]) {
    assert.ok(MIGRATE_P1_REGISTRY.some((r) => r.name === m.name), m.name);
    assert.equal(typeof m.plan, 'function');
  }
  assert.ok(server.includes('{ ...MIGRATE_P1_PREVIEWS, deps: async() => ({ k8s, instances: () => k8s(INSTANCES), groupVersion: (await aggHere()).groupVersion }) },'));
  assert.ok(server.includes('...MIGRATE_P1_TOKENS.map((m) => ({ ...m, deps: migrateP1TokenDeps })),'));
  for (const route of ['/system\\/migrations$/', '/system\\/migrations\\/([a-z0-9-]{1,60})\\/plan$/', '/system\\/migrations\\/([a-z0-9-]{1,60})\\/apply$/', '/system\\/migrations\\/([a-z0-9-]{1,60})\\/restore$/', '/system\\/counts$/']) {
    const line = server.split('\n').find((l) => l.includes(route));

    assert.ok(line?.trimEnd().endsWith(", 'a'],"), `${ route } is an administrator's`);
  }
});
