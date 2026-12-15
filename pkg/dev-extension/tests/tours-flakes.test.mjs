// Unit tests for dev-api/tours-flakes.mjs (guided tours store + CI known-flakes / verdict / rerun).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TOURS_DOC, TOUR_MAX, CI_FLAKES_DOC, CI_FLAKES_KEY, toursStoreFor, ciFlakesStoreFor,
} from '../dev-api/tours-flakes.mjs';

function makeFailure(status, message) {
  return Object.assign(new Error(message), { status });
}

function makeHeldFor() {
  return (_ttl, loader) => {
    let val = undefined;

    return {
      async get() {
        if (val === undefined) {
          val = await loader();
        }

        return val;
      },
      put(next) {
        val = next;
      },
    };
  };
}

test('toursStoreFor: lists empty on 404, saves and reads tours, and enforces TOUR_MAX', async() => {
  const docs = new Map();
  const published = [];
  const store = toursStoreFor({
    k8s: async(p) => {
      if (docs.size === 0) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }
      assert.match(p, new RegExp(`/configmaps/${ TOURS_DOC }$`));
      const data = {};

      for (const [k, v] of docs.entries()) {
        data[k] = JSON.stringify(v);
      }

      return { data };
    },
    namespace:  'dev-system',
    readDoc:    async(_doc, key) => docs.get(key) || null,
    writeDoc:   async(_doc, key, val) => {
      docs.set(key, val);
    },
    failure:    makeFailure,
    hubPublish: (pred) => published.push(pred),
  });

  assert.deepEqual(await store.tours(), []);
  await assert.rejects(() => store.tourRead('missing'), (e) => e.status === 404);
  await assert.rejects(() => store.tourSave('t1', { format: 1, id: 'wrong', steps: [{}] }), (e) => e.status === 400);
  await assert.rejects(() => store.tourSave('t1', { format: 1, id: 't1', steps: [] }), (e) => e.status === 400);

  const oversized = { format: 1, id: 'big', title: 'Big', steps: [{ body: 'x'.repeat(TOUR_MAX + 10) }] };

  await assert.rejects(() => store.tourSave('big', oversized), (e) => e.status === 400 && /at most/.test(e.message));

  const saved = await store.tourSave('intro', { format: 1, id: 'intro', title: 'Intro', steps: [{ text: 'Step 1' }] });

  assert.equal(saved.id, 'intro');
  assert.ok(saved.saved.at);
  assert.equal(published.length, 1);
  assert.equal(published[0]('/tours'), true);
  assert.equal(published[0]('/tours/intro'), true);

  const read = await store.tourRead('intro');

  assert.equal(read.title, 'Intro');
  const list = await store.tours();

  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'intro');
  assert.equal(list[0].steps, 1);
});

test('ciFlakesStoreFor: adds flakes, deduplicates ids, increments seen counts, computes verdicts, and reruns', async() => {
  let savedDoc = null;
  const ghWrites = [];
  const store = ciFlakesStoreFor({
    readDoc:      async(doc, key) => {
      assert.equal(doc, CI_FLAKES_DOC);
      assert.equal(key, CI_FLAKES_KEY);

      return savedDoc;
    },
    writeDoc:     async(_doc, _key, val) => {
      savedDoc = val;
    },
    heldFor:      makeHeldFor(),
    failure:      makeFailure,
    defaultRepo:  'rancher/dashboard',
    githubCall:   async() => ({ detail: { meta: { headSha: 'abc123', ci: { state: 'failure' } } } }),
    ciFailures:   async() => ({
      sha:    'abc123',
      checks: [
        { id: 1, name: 'e2e-cypress', url: 'https://github.com/rancher/dashboard/actions/runs/999/job/11', jobId: 11 },
        { id: 2, name: 'unit-tests', url: 'https://github.com/rancher/dashboard/actions/runs/888/job/22', jobId: 22 },
      ],
    }),
    ciFailureLog: async(_repo, _num, id) => ({
      text: id === 1 ? 'AssertionError: Timed out retrying after 4000ms: expected element' : 'AssertionError: real bug in unit test',
    }),
    ghWrite:      async(req) => {
      ghWrites.push(req);
    },
  });

  await assert.rejects(() => store.ciFlakeAdd({ job: '[invalid', assertion: 'x' }), (e) => e.status === 400);

  const f1 = await store.ciFlakeAdd({ job: 'e2e-cypress', assertion: 'Timed out retrying', note: 'cypress timeout' });
  const f2 = await store.ciFlakeAdd({ job: 'e2e-cypress', assertion: 'Timed out retrying', note: 'cypress timeout' });

  assert.equal(f1.id, 'cypress-timeout');
  assert.notEqual(f2.id, f1.id);

  await assert.rejects(() => store.ciFlakeSeen('nope'), (e) => e.status === 404);
  const seen = await store.ciFlakeSeen(f1.id, { pr: 42 });

  assert.equal(seen.reruns, 1);

  const verdict = await store.ciVerdict('rancher/dashboard', 42);

  assert.equal(verdict.pr, 42);
  assert.equal(verdict.failing.length, 2);
  assert.equal(verdict.failing[0].flake?.id, f1.id);
  assert.equal(verdict.failing[1].flake, null);

  const rerun = await store.ciRerun('rancher/dashboard', 42, { flakesOnly: true });

  assert.deepEqual(rerun.rerun, ['999']);
  assert.equal(rerun.flakes, 1);
  assert.equal(ghWrites.length, 1);
  assert.equal(ghWrites[0].path, '/repos/rancher/dashboard/actions/runs/999/rerun-failed-jobs');
});
