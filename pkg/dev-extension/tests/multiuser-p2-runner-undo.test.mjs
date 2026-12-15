// Multi-user phase 2, the runner's half of B's Undo fix (handoffs/p2-13-b.md, "What I need from A";
// handoffs/p2-fix-n14-c.md, the runner): Undo must find every item still in place, see whether its restore worked, and
// try again after one that did not.
//
// 1. GET answers `restorable`: each item a restore would put back, across the kept reports, and `restoreFailed`.
// 2. A restore that fails keeps the item's `applied` result, with the failure's `why` and when (`restoreFailed`), so
//    Try again finds it, and the item still counts as applied.
// 3. A report past MIGRATE_P1_KEEP, or past MIGRATE_P1_MAX_TEXT, that an item is still restorable from is kept, cut to
//    those items.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  migrateP1For, migrateP1Restorable, MIGRATE_P1_KEEP, MIGRATE_P1_MAX_TEXT,
} from '../dev-api/migrate-p1.mjs';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

/** A step over things in memory: `rev` changes the plan, `pad` its size; restore fails while an id is in `fail`. */
function rig() {
  const world = {
    things: ['a', 'b'], rev: 1, pad: '', applied: new Set(), fail: new Set(), restores: [],
  };
  const kept = {};
  let clock = Date.parse('2026-12-10T00:00:00Z');
  const runner = migrateP1For({
    migrations: [{
      name:    'person-docs',
      plan:    async() => ({ items: world.things.map((id) => ({ id, rev: world.rev, pad: world.pad })), counts: {}, notes: [] }),
      apply:   async(item) => {
        if (world.applyFail === item.id) {
          throw new Error('no room');
        }

        return world.applied.has(item.id) ? { state: 'already' } : (world.applied.add(item.id), { state: 'applied', rev: item.rev, why: 'copied' });
      },
      restore: async(item, deps, applied) => {
        world.restores.push(`${ item.id }@${ applied.rev }`);
        if (world.fail.has(item.id)) {
          throw Object.assign(new Error('the apiserver answered 409'), { status: 409 });
        }

        return world.applied.delete(item.id) ? { state: 'restored' } : { state: 'nothing', why: 'not there' };
      },
      deps: () => ({}),
    }],
    read:  async() => ({ ...kept }),
    write: async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
    now:  () => (clock += 1000),
  });
  const plan = async() => (await runner.plan('person-docs')).body.hash;
  const apply = async() => {
    await runner.apply('person-docs', { hash: await plan() });
    await runner.idle();
  };
  const restore = async(ids) => {
    const answer = await runner.restore('person-docs', { ids });

    await runner.idle();

    return answer;
  };
  const entry = async() => (await runner.get('person-docs')).body;

  return {
    world, kept, runner, plan, apply, restore, entry
  };
}

test('1. `restorable` names what an older plan applied, though the newest says `already`; restored, it is gone from it', async() => {
  const r = rig();

  await r.apply();
  r.world.rev = 2;
  await r.apply();
  const e = await r.entry();

  assert.deepEqual(Object.values(e.report.results).map((x) => x.state), ['already', 'already']);
  assert.deepEqual(e.restorable, ['a', 'b']);
  assert.deepEqual(e.restoreFailed, {});
  assert.equal((await r.restore(['a', 'b'])).status, 202);
  assert.deepEqual(r.world.restores, ['a@1', 'b@1'], 'put back from the plan that applied them');
  assert.deepEqual((await r.entry()).restorable, []);
  assert.equal((await r.runner.list()).find((m) => m.name === 'person-docs').restorable.length, 0, 'the list says it too');
});

test('1. an item applied again by a later plan is put back once, from that plan, and not again from the older one', async() => {
  const r = rig();

  await r.apply();
  // Changed under it after the first apply (say, a tab from before the update): the next plan applies it again.
  r.world.applied.delete('a');
  r.world.rev = 2;
  await r.apply();
  assert.deepEqual(Object.values((await r.entry()).report.results).map((x) => x.state), ['applied', 'already']);
  assert.deepEqual((await r.entry()).restorable, ['a', 'b']);
  await r.restore(['a']);
  assert.deepEqual(r.world.restores, ['a@2']);
  assert.deepEqual((await r.entry()).restorable, ['b']);
  assert.equal((await r.restore(['a'])).status, 409, 'nothing here applied it any more');
  // A restore that finds nothing to put back is a restore all the same: b's apply in the first plan stays behind it.
  r.world.applied.delete('b');
  r.world.rev = 3;
  await r.apply();
  r.world.applied.delete('b');
  await r.restore(['b']);
  assert.deepEqual([(await r.entry()).restorable, r.world.restores], [['a'], ['a@2', 'b@3']]);
  assert.equal((await r.restore(['b'])).status, 409);
  // A result for an item its report does not name (a write that fell back to the newest report) is not restorable.
  assert.deepEqual(migrateP1Restorable([{ hash: 'h', report: { items: [] }, results: { x: { state: 'applied' } } }]), new Map());
  assert.deepEqual(migrateP1Restorable(null), new Map());
});

test('2. a restore that fails keeps the item restorable, says why, and Try again puts it back', async() => {
  const r = rig();

  r.world.applyFail = 'b';
  await r.apply();
  const failed = (await r.entry()).report.results.b;

  assert.deepEqual([failed.state, failed.why, failed.restoreFailed], ['failed', 'no room', undefined], 'an apply\'s failure is the apply\'s');
  r.world.applyFail = '';
  await r.apply();
  r.world.fail.add('b');
  await r.restore(['a', 'b']);
  const e = await r.entry();
  const b = e.report.results.b;

  assert.equal(b.state, 'applied');
  assert.equal(b.why, 'the apiserver answered 409');
  assert.match(b.restoreFailed, /^2026-12-10T/);
  assert.equal(b.rev, 1, 'what apply kept is still there for the next restore');
  assert.equal(e.report.results.a.state, 'restored');
  assert.deepEqual(e.restorable, ['b']);
  assert.deepEqual(e.restoreFailed, { b: 'the apiserver answered 409' });
  assert.equal(e.applied, false, 'a is back, so the step is not applied; b is still in place');
  r.world.fail.clear();
  assert.equal((await r.restore(['b'])).status, 202);
  assert.deepEqual(r.world.restores, ['a@1', 'b@1', 'b@1']);
  assert.deepEqual([(await r.entry()).restorable, (await r.entry()).restoreFailed, r.world.applied.size], [[], {}, 0]);
});

test('3. the report an item was applied from outlives MIGRATE_P1_KEEP newer plans, cut to the items still in place', async() => {
  const r = rig();

  await r.apply();
  await r.restore(['a']);
  for (let k = 0; k < MIGRATE_P1_KEEP + 1; k++) {
    r.world.rev = 10 + k;
    await r.plan();
  }
  const reports = JSON.parse(r.kept['person-docs']).reports;

  assert.equal(reports.length, MIGRATE_P1_KEEP + 1);
  assert.deepEqual(reports.at(-1).report.items.map((i) => i.id), ['b']);
  assert.deepEqual(Object.keys(reports.at(-1).results), ['b']);
  assert.deepEqual((await r.entry()).restorable, ['b']);
  assert.equal((await r.restore(['b'])).status, 202);
  assert.deepEqual(r.world.restores, ['a@1', 'b@1']);
  // Put back, it is nobody's to keep: the next write lets the old report go.
  r.world.rev = 99;
  await r.plan();
  assert.equal(JSON.parse(r.kept['person-docs']).reports.length, MIGRATE_P1_KEEP);
});

test('3. past MIGRATE_P1_MAX_TEXT the newest report is kept whole and an older one only for what it applied', async() => {
  const r = rig();

  await r.apply();
  r.world.things = ['a', 'b', 'c'];
  r.world.pad = 'x'.repeat(MIGRATE_P1_MAX_TEXT / 2);
  r.world.rev = 2;
  await r.plan();
  const reports = JSON.parse(r.kept['person-docs']).reports;

  assert.deepEqual(reports.map((x) => x.report.items.map((i) => i.id)), [['a', 'b', 'c'], ['a', 'b']]);
  assert.equal(reports[1].report.counts, undefined, 'cut: the items and their results alone');
  await r.restore(['a', 'b', 'c']);
  assert.deepEqual(r.world.restores, ['a@1', 'b@1']);
});
