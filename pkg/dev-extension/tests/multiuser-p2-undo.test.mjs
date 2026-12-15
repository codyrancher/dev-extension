// Undo of Finish against the real runner (multi-user phase 2, P2.13 part 3; phase2-checks.md, "Finish on N=14"): the
// page's finish-update.ts drives dev-api/migrate-p1.mjs's runner, with fake steps whose items apply, fail or are
// restored in a small world. Undo puts back what was applied and leaves what never was: a step that stopped partway
// is undone, and one applied before a later plan of it is still put back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { migrateP1For, MIGRATE_P1_REGISTRY } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY } from '../dev-api/migrate-p2.mjs';
import {
  finishUpdateUndoAsk, finishUpdateUndoFailed, finishUpdateSheet, FINISH_UPDATE_UNDO,
} from '../finish-update.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/** The items each phase 2 step plans; person-docs has one per person with preferences, as on N=14. */
const ITEMS = {
  'person-adopt':    ['adopt-a'],
  owners:            ['row-1', 'row-2'],
  'secret-store':    ['store-a', 'store-b'],
  'person-docs':     ['prefs-a', 'prefs-c', 'prefs-d', 'docs'],
  'automation-defs': ['def-1'],
};

/**
 * The real runner over fake steps, and the page's run wired to it. `world.fail` holds the `<step>:<id>` items whose
 * apply throws, `world.restoreFail` those whose restore throws; `world.applied` is what is in place now.
 */
async function undoRig() {
  const world = {
    applied: new Set(), restored: [], fail: new Set(), restoreFail: new Set(), plans: 0, data: {},
  };
  const step = (name, ids) => ({
    name,
    deps: async() => ({}),
    // Each plan differs from the last, as a real copy's does once it reads what it last wrote (2.8's kept-newer).
    plan:  async() => ({ items: ids.map((id) => ({ id })), counts: {}, notes: [`plan ${ ++world.plans }`] }),
    apply: async(item) => {
      const key = `${ name }:${ item.id }`;

      if (world.fail.has(key)) {
        throw new Error(`${ key }: the person has no private namespace yet: apply person-adopt first`);
      }
      if (world.applied.has(key)) {
        return { id: item.id, state: 'already' };
      }
      world.applied.add(key);

      return { id: item.id, state: 'applied' };
    },
    restore: async(item) => {
      const key = `${ name }:${ item.id }`;

      if (world.restoreFail.has(key)) {
        throw new Error(`${ key }: the apiserver answered 409`);
      }
      world.applied.delete(key);
      world.restored.push(key);

      return { id: item.id, state: 'restored' };
    },
  });
  // Phase 1's six have nothing left to do here: a plan with no items is applied (2.8).
  const phase1 = MIGRATE_P1_REGISTRY.map((r) => ({
    name: r.name, deps: async() => ({}), plan: async() => ({ items: [] }), apply: async() => ({}), restore: async() => ({}),
  }));
  const runner = migrateP1For({
    migrations: [...phase1, ...Object.entries(ITEMS).map(([name, ids]) => step(name, ids))],
    extra:      MIGRATE_P2_REGISTRY,
    read:       async() => ({ ...world.data }),
    write:      async(name, value) => {
      world.data[name] = JSON.stringify(value);
    },
    hash: (text) => crypto.createHash('sha256').update(String(text)).digest('hex'),
  });

  for (const r of MIGRATE_P1_REGISTRY) {
    await runner.plan(r.name);
  }
  const it = { runner, world, marked: [], restores: [] };

  globalThis.undoRig = it;
  it.fetch = async(url, init = {}) => {
    const method = init.method || 'GET';
    const p = url.replace(/^\/api/, '');
    const body = init.body ? JSON.parse(init.body) : {};
    const said = (out) => {
      if (out.status >= 400) {
        throw Object.assign(new Error(out.body?.error || `HTTP ${ out.status }`), { status: out.status });
      }

      return out.body;
    };

    if (p === '/me') {
      const done = (await runner.list()).every((e) => e.applied);

      return { owner: 'local---u-dana', userId: 'u-dana', name: 'Dana', ...(done ? {} : { finish: 'needed' }) };
    }
    if (p === '/system/counts') {
      return { counts: { workspaces: 2 } };
    }
    if (p === '/system/migrations') {
      return { migrations: await runner.list() };
    }
    const m = /^\/system\/migrations\/([a-z0-9-]+)(?:\/(plan|apply|restore))?(\?verify=1)?$/.exec(p);

    if (!m[2]) {
      await new Promise((resolve) => setTimeout(resolve, 1));

      return said(await runner.get(m[1], { verify: !!m[3] }));
    }
    if (m[2] === 'restore') {
      it.restores.push({ name: m[1], ids: body.ids });
    }

    return said(await runner[m[2]](m[1], body));
  };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-undo-'));

  fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `
export const DEV_API = '/api';
export const devFetch = (url, init) => globalThis.undoRig.fetch(url, init);
export async function readMe() { return globalThis.undoRig.fetch('/api/me'); }
export const meNow = { record: null, known: false, finish: '' };
`);
  fs.writeFileSync(path.join(dir, 'state-stub.mjs'), 'export const markFinish = (form) => globalThis.undoRig.marked.push(form);\n');
  fs.writeFileSync(path.join(dir, 'memory-stub.mjs'), 'export const readKept = () => \'\';\nexport const writeKept = () => {};\n');
  fs.writeFileSync(path.join(dir, 'calls-stub.mjs'), 'export const setFinishProbe = (probe) => { globalThis.undoRig.finishProbe = probe; };\n');
  for (const file of ['finish-update.mjs', 'me-record.mjs']) {
    fs.copyFileSync(path.join(PKG, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, 'finish-update.ts'), read('finish-update.ts')
    .replace("import { reactive } from 'vue';", 'const reactive = <T>(o: T): T => o;')
    .replace("from './api'", "from './api-stub.mjs'").replace("from './install-state'", "from './state-stub.mjs'").replace("from './page-memory.mjs'", "from './memory-stub.mjs'").replace("from './page-calls'", "from './calls-stub.mjs'")
    .replace('const FINISH_POLL_MS = 1500;', 'const FINISH_POLL_MS = 1;')
    .replace('const FINISH_UNCLEAR_PAUSE_MS = [500, 1000, 2000, 4000, 8000, 15_000];', 'const FINISH_UNCLEAR_PAUSE_MS = [1, 1, 1, 1, 1, 1];'));
  const run = await import(pathToFileURL(path.join(dir, 'finish-update.ts')).href);

  return { it, run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const entryOf = async(runner, name) => (await runner.get(name)).body;

test('Undo gets past a step that stopped partway, puts back an item applied before a later plan, and leaves what never applied', async() => {
  const { it, run, done } = await undoRig();

  try {
    // N=14: Finish stops at person-docs, whose items for C and D cannot apply; A's and the docs apply.
    it.world.fail = new Set(['person-docs:prefs-c', 'person-docs:prefs-d']);
    await run.planFinish();
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    assert.equal(run.finishRun.failedAt, 4);
    // automation-defs applied alone through the runner, as D did.
    const defs = await it.runner.plan('automation-defs');

    await it.runner.apply('automation-defs', { hash: defs.body.hash });
    await it.runner.idle();
    // Finish again: person-docs alone is left. A's prefs and the docs are `already` in its newest report.
    await run.planFinish();
    assert.deepEqual(run.finishRun.steps.map((s) => s.name), ['person-docs']);
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    const docs = await entryOf(it.runner, 'person-docs');

    assert.equal(docs.report.results.docs.state, 'already');
    assert.equal(docs.report.results['prefs-c'].state, 'failed');
    // secret-store planned once more after its apply: its newest report has nothing applied in it.
    await it.runner.plan('secret-store');
    assert.equal((await entryOf(it.runner, 'secret-store')).state, 'planned');
    assert.deepEqual([...it.world.applied].sort(), [
      'automation-defs:def-1', 'owners:row-1', 'owners:row-2', 'person-adopt:adopt-a', 'person-docs:docs', 'person-docs:prefs-a', 'secret-store:store-a', 'secret-store:store-b',
    ]);

    // "Undo the steps that finished".
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone', run.finishRun.reason);
    assert.deepEqual([...it.world.applied], [], 'everything that was applied is put back');
    assert.deepEqual(it.world.restored, [
      'automation-defs:def-1', 'person-docs:prefs-a', 'person-docs:docs', 'secret-store:store-a', 'secret-store:store-b', 'owners:row-1', 'owners:row-2', 'person-adopt:adopt-a',
    ], 'last step first, and only what was applied');
    assert.ok(!it.world.restored.some((k) => /prefs-[cd]/.test(k)), 'what never applied is left alone');
    assert.equal(it.marked.at(-1), 'needed', 'the gate is back');
    // Finish again from the start works, and Undo again has nothing left to put back.
    it.world.fail = new Set();
    await run.planFinish();
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone', run.finishRun.reason);
    assert.deepEqual([...it.world.applied], []);
  } finally {
    done();
  }
});

test('Undo the steps that finished, straight from the failed sheet: the stopped step\'s failed applies are not Undo\'s failures', async() => {
  const { it, run, done } = await undoRig();

  try {
    it.world.fail = new Set(['person-docs:prefs-c', 'person-docs:prefs-d']);
    await run.planFinish();
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    // Offered only where the release has Undo (R2-F2): R2's failed sheet has none, and its run still undoes as R1's.
    assert.deepEqual(finishUpdateSheet(run.finishRun).caret, FINISH_UPDATE_UNDO ? [{ id: 'undo', label: 'Undo the steps that finished' }] : []);
    const docs = await entryOf(it.runner, 'person-docs');

    assert.deepEqual(Object.fromEntries(Object.entries(docs.report.results).map(([id, r]) => [id, r.state])), {
      'prefs-a': 'applied', 'prefs-c': 'failed', 'prefs-d': 'failed', docs: 'applied',
    }, 'one step with items applied and items failed in the same report');
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone', run.finishRun.reason);
    assert.deepEqual(it.world.restored, ['person-docs:prefs-a', 'person-docs:docs', 'secret-store:store-a', 'secret-store:store-b', 'owners:row-1', 'owners:row-2', 'person-adopt:adopt-a']);
    assert.deepEqual([...it.world.applied], []);
    assert.deepEqual(it.restores, [
      { name: 'person-docs', ids: ['prefs-a', 'docs'] }, { name: 'secret-store', ids: ['store-a', 'store-b'] }, { name: 'owners', ids: ['row-1', 'row-2'] }, { name: 'person-adopt', ids: ['adopt-a'] },
    ], 'exactly what is restorable: automation-defs never applied, and person-docs\' failed items are not asked');
  } finally {
    done();
  }
});

test('Undo after Finish stopped at step 1: nothing was applied, so nothing is put back and nothing fails', async() => {
  const { it, run, done } = await undoRig();

  try {
    it.world.fail = new Set(['person-adopt:adopt-a']);
    await run.planFinish();
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'failed');
    assert.equal(run.finishRun.failedAt, 1);
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone', run.finishRun.reason);
    assert.deepEqual(it.world.restored, []);
  } finally {
    done();
  }
});

test('a restore that fails is an Undo failure, kept in the run record and never quoted; Try again asks for it again and finishes', async() => {
  const { it, run, done } = await undoRig();

  try {
    await run.planFinish();
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    it.world.restoreFail = new Set(['owners:row-2']);
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undo-failed');
    assert.equal(run.finishRun.reason, 'Give every workspace, conversation and record its owner: owners:row-2: the apiserver answered 409');
    assert.ok(it.world.applied.has('owners:row-2') && it.world.applied.has('person-adopt:adopt-a'), 'it stops there: person-adopt is not undone under owners');
    const owners = await entryOf(it.runner, 'owners');

    assert.deepEqual(owners.restorable, ['row-2'], 'the failed restore is still restorable; row-1 is not');
    assert.match(owners.restoreFailed['row-2'], /the apiserver answered 409/);
    const sheet = finishUpdateSheet(run.finishRun);

    assert.equal(sheet.title, 'Undo finishing the update');
    assert.equal(sheet.face.label, 'Try again');
    assert.ok(sheet.blocks.every((b) => !JSON.stringify(b).includes('apiserver')), 'the reason is not on the sheet');
    // Try again, once the cause is gone: owners' row-2 alone, then person-adopt. Nothing is put back twice.
    it.world.restoreFail = new Set();
    const before = it.world.restored.length;

    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone', run.finishRun.reason);
    assert.deepEqual(it.world.restored.slice(before), ['owners:row-2', 'person-adopt:adopt-a']);
    assert.deepEqual(it.restores.slice(-2), [{ name: 'owners', ids: ['row-2'] }, { name: 'person-adopt', ids: ['adopt-a'] }], 'exactly what is restorable');
    assert.deepEqual([...it.world.applied], []);
  } finally {
    done();
  }
});

test('applied, then planned again: Undo still puts it back from the plan run that applied it, and Try again does after a failed restore', async() => {
  const { it, run, done } = await undoRig();

  try {
    await run.planFinish();
    await run.pressFinish();
    assert.equal(run.finishRun.state, 'done');
    // D's extra plan: secret-store's newest plan run has nothing applied in it, yet both items are in place.
    await it.runner.plan('secret-store');
    const replanned = await entryOf(it.runner, 'secret-store');

    assert.deepEqual(replanned.report.results, {});
    assert.deepEqual(replanned.restorable, ['store-a', 'store-b'], 'older plan runs included');
    // Its restore of store-b fails first: the reason comes from the older plan run, where the page cannot look.
    it.world.restoreFail = new Set(['secret-store:store-b']);
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undo-failed');
    assert.match(run.finishRun.reason, /^Move each person's connections to a place of their own: secret-store:store-b: the apiserver answered 409$/);
    assert.ok(it.world.applied.has('secret-store:store-b') && !it.world.applied.has('secret-store:store-a'));
    it.world.restoreFail = new Set();
    await run.pressUndo();
    assert.equal(run.finishRun.state, 'undone', run.finishRun.reason);
    assert.deepEqual([...it.world.applied], []);
    assert.equal(it.world.restored.filter((k) => k === 'secret-store:store-a').length, 1, 'store-a once');
    assert.deepEqual((await entryOf(it.runner, 'secret-store')).restorable, []);
  } finally {
    done();
  }
});

test('what Undo asks for is exactly `restorable`, and a step is undone when none of it is restorable any more', () => {
  assert.deepEqual(finishUpdateUndoAsk({ restorable: ['a', 'c'], report: { report: { items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } } }), ['a', 'c']);
  assert.deepEqual(finishUpdateUndoAsk({ report: { results: { a: { state: 'applied' } } } }), [], 'no `restorable`, nothing asked');
  assert.deepEqual(finishUpdateUndoAsk(null), []);
  assert.deepEqual(finishUpdateUndoFailed({ restorable: [], restoreFailed: {} }, ['a', 'c']), []);
  assert.deepEqual(finishUpdateUndoFailed({ restorable: ['c'], restoreFailed: { c: 'no' } }, ['a', 'c']), [{ id: 'c', why: 'no' }]);
  assert.deepEqual(finishUpdateUndoFailed({ restorable: ['c', 'z'] }, ['a', 'c']), [{ id: 'c', why: '' }], 'only what was asked');
  // An apply's failure is not on `restorable`, so it is never Undo's.
  assert.deepEqual(finishUpdateUndoFailed({ restorable: [], report: { results: { b: { state: 'failed', why: 'apply failed' } } } }, ['a']), []);
  const ts = read('finish-update.ts');
  const undo = ts.slice(ts.indexOf('export async function pressUndo'), ts.indexOf('export function previewFinish'));

  assert.match(undo, /const ids = finishUpdateUndoAsk\(entry\);/);
  assert.match(undo, /const failed = finishUpdateUndoFailed\(await followStep\(name\), ids\);/);
  assert.doesNotMatch(undo, /state === 'failed'|failureOf|report\?\.results/);
});
