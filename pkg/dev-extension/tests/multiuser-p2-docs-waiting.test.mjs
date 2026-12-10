// Multi-user phase 2, the Finish on N=14 (designs/multi-user/phase2-checks.md, "Finish on N=14"; handoffs/p2-fix-n14-c.md):
// person-docs failed Finish for everyone with preferences and no record, saying "apply person-adopt first" after
// person-adopt had applied. A record is made on an administrator's first person route after Finish (2.1), so until
// then their item is `waiting`: nothing written, their preferences read where they are, and the step applied. When the
// record is made, migrateP2DocsCarry moves them through the same plan and apply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateP1For, migrateP1Applied } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_DOCS, migrateP2DocsCarry } from '../dev-api/migrate-p2-docs.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const short = (text) => sha(text).slice(0, 16);
// The adopted person; an administrator who has not opened Workbench since; and one with a namespace from phase 1's
// token and still no record.
const ADOPTED = 'local---u-early1';
const LATER = 'local---u-later1';
const TOKENED = 'local---u-later2';

/**
 * Three people's preferences and the adopted person's defaults, in memory. `records` are the owners with an active
 * record, `targets[owner]` the documents in their namespace (absent: no namespace).
 */
function rig({ recorded = true } = {}) {
  const world = {
    prefs:   { [ADOPTED]: { theme: '"dark"' }, [LATER]: { theme: '"light"', seen: '{"lte-b":1}' }, [TOKENED]: { theme: '"blue"' } },
    records: [ADOPTED],
    targets: { [ADOPTED]: {}, [TOKENED]: {} },
    // What person-docs last copied, kept on each of a person's documents (pm N=26).
    copied:  {},
    moved:   { [ADOPTED]: [] },
    writes:  [],
  };
  const deps = () => ({
    hash:      sha,
    adopted:   async() => ADOPTED,
    // Every record, a restored one included (restore finds people by it); `recorded` is the active ones.
    owners:    async() => [...world.records, ...recorded ? [TOKENED] : []],
    ...(recorded ? { recorded: async(owner) => world.records.includes(owner) } : {}),
    documents: async() => [
      ...Object.entries(world.prefs).map(([owner, units]) => ({
        id: `prefs:uid-${ owner.slice(-6) }`, kind: 'prefs', owner, sources: [`uid-${ owner.slice(-6) }`], targets: [{ to: 'prefs', units: { ...units } }],
      })),
      {
        id: 'docs', kind: 'docs', owner: '', sources: ['uid-style'], targets: [{ to: 'defaults', units: { 'comment-style.json': '{"tone":"plain"}' } }],
      },
    ],
    target: async(owner, to) => (world.targets[owner] ? { ...world.targets[owner][to] || {} } : null),
    copied: async(owner, to) => ({ ...world.copied[`${ owner }/${ to }`] || {} }),
    write:  async(owner, to, units, copied) => {
      world.writes.push(`${ owner }/${ to }`);
      world.targets[owner][to] = { ...world.targets[owner][to] || {}, ...units };
      world.copied[`${ owner }/${ to }`] = { ...copied };
    },
    moved: async(owner, kind, on) => {
      if (!world.records.includes(owner)) {
        throw Object.assign(new Error('their record is not active'), { status: 409 });
      }
      const had = world.moved[owner].includes(kind);

      world.moved[owner] = on ? [...new Set([...world.moved[owner], kind])] : world.moved[owner].filter((k) => k !== kind);

      return had !== on;
    },
  });
  const kept = {};
  const runner = migrateP1For({
    migrations: [{ ...MIGRATE_P2_DOCS, deps }],
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });

  /** Their first person route: the record personEnsure makes, every kind moved, in a namespace of their own. */
  const recordMade = (owner) => {
    world.records.push(owner);
    world.targets[owner] ||= {};
    world.moved[owner] = ['notes', 'automations', 'artifacts', 'githubStore', 'secrets', 'prefs', 'docs'];
  };

  return {
    world, runner, deps, recordMade
  };
}

async function finish(r) {
  const planned = await r.runner.plan('person-docs');

  await r.runner.apply('person-docs', { hash: planned.body.hash });
  await r.runner.idle();

  return (await r.runner.get('person-docs')).body;
}

for (const recorded of [true, false]) {
  test(`Finish: those with no record wait, nothing is written for them, and the step is applied (${ recorded ? 'deps.recorded' : 'any record, from deps.owners' })`, async() => {
    const r = rig({ recorded });
    const entry = await finish(r);
    const results = entry.report.results;

    assert.equal(entry.applied, true);
    assert.equal(entry.state, 'applied');
    assert.deepEqual(Object.fromEntries(Object.entries(results).map(([id, x]) => [id, x.state])), {
      'prefs:uid-early1': 'applied', 'prefs:uid-later1': 'waiting', 'prefs:uid-later2': 'waiting', docs: 'applied',
    });
    assert.deepEqual(r.world.writes, [`${ ADOPTED }/prefs`, `${ ADOPTED }/defaults`], 'a namespace with no record is not written');
    assert.deepEqual(r.world.targets[TOKENED], {});
    assert.equal(results['prefs:uid-later1'].person, short(LATER));
    for (const x of Object.values(results)) {
      assert.doesNotMatch(String(x.why || ''), /person-adopt/, 'person-adopt was applied: it is not what they wait for');
    }
    assert.match(results['prefs:uid-later1'].why, /no record yet/);
    assert.equal(results['prefs:uid-later1'].kept, undefined, 'their documents are not a kept copy: they are still the ones read');
    // M12: nothing of theirs moved, so nothing is missing.
    assert.deepEqual((await r.runner.get('person-docs', { verify: true })).body.verify.items.map((i) => i.ok), [true, true, true, true]);
  });
}

test('their record made, the carry moves their preferences through the same apply; applying the step again writes nothing', async() => {
  const r = rig();

  await finish(r);
  r.recordMade(LATER);
  const carried = await migrateP2DocsCarry(LATER, r.deps());

  assert.deepEqual(carried.map((x) => [x.id, x.state]), [['prefs:uid-later1', 'applied']]);
  assert.deepEqual(r.world.targets[LATER].prefs, r.world.prefs[LATER]);
  assert.deepEqual(carried[0].wrote, { 'prefs/seen': short('{"lte-b":1}'), 'prefs/theme': short('"light"') });
  // A save made in the new place since is theirs: carried again, it is kept-newer, as in Finish (pm round 3 B1).
  r.world.targets[LATER].prefs.theme = '"solarized"';
  const again = await migrateP2DocsCarry(LATER, r.deps());

  assert.equal(r.world.targets[LATER].prefs.theme, '"solarized"');
  assert.deepEqual(again[0].keptNewer, { 'prefs/theme': { target: short('"solarized"'), source: short('"light"') } });
  assert.deepEqual(await migrateP2DocsCarry('local---u-nobody', r.deps()), [], 'no preferences, nothing to carry');
  assert.deepEqual((await migrateP2DocsCarry(ADOPTED, r.deps())).map((x) => x.state), ['already']);
  // The step's own report is unchanged, and verify now reads the carried person's new place.
  const writes = r.world.writes.length;
  const entry = (await r.runner.get('person-docs', { verify: true })).body;

  assert.equal(entry.applied, true);
  assert.equal(entry.verify.items.find((i) => i.id === 'prefs:uid-later1').ok, true);
  delete r.world.targets[LATER].prefs.seen;
  assert.equal((await r.runner.get('person-docs', { verify: true })).body.verify.items.find((i) => i.id === 'prefs:uid-later1').ok, false);
  assert.equal(r.world.writes.length, writes);
});

test('a record whose namespace cannot be read fails, and says so rather than naming person-adopt', async() => {
  const r = rig();

  r.world.records.push(LATER);
  r.world.moved[LATER] = [];
  const results = (await finish(r)).report.results;

  assert.equal(results['prefs:uid-later1'].state, 'failed');
  assert.equal(results['prefs:uid-later1'].why, 'their record is there but prefs could not be read: plan again');
});

test('the runner: `waiting` needs nothing more, `failed` still does', () => {
  const report = (states) => ({
    report:  { items: states.map((_, k) => ({ id: `i${ k }` })) },
    results: Object.fromEntries(states.map((state, k) => [`i${ k }`, { state }])),
  });

  assert.equal(migrateP1Applied(report(['applied', 'already', 'waiting'])), true);
  assert.equal(migrateP1Applied(report(['applied', 'waiting', 'failed'])), false);
  assert.equal(migrateP1Applied(report(['waiting', 'restored'])), false);
});

/** server.mjs's own function, by name. */
const fnOf = (name) => {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  return start < 0 ? '' : server.slice(start, server.indexOf('\n}\n', start) + 2);
};

test('server.mjs: person-docs reads whether a record is active, and a record made moves its person\'s preferences', () => {
  assert.match(fnOf('docsMigrationDeps'), /\n {4}recorded: +async\(owner\) => /);
  assert.match(fnOf('personMade'), /migrateP2DocsCarry\(/);
  assert.doesNotMatch(fnOf('personMovedSet'), /person-adopt makes it/);
});
