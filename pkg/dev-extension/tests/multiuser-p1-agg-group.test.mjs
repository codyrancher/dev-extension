// Multi-user phase 1, from R1 on the person's Rancher (0.3.896): dev-api did not know the aggregator's group there.
// The page hands it in as DEV_UI_AGG_GROUP_VERSION, but only in a Deployment it creates, and the person's dev-api was
// created on 2026-09-05: `/system/health` said the APIService was unknown, `preview-sources` left preview-issue-18062
// ("unset"), and the guard's `local` would have kept an unset mode in report after the flip. dev-api now reads the
// group from discovery when the variable is missing or stale (dev-api/agg-here.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  aggHereFor, aggHereOf, AGG_HERE_PREFIX, AGG_HERE_NEUTRAL,
} from '../dev-api/agg-here.mjs';
import { UI_AGG_GROUP_FIRST, UI_AGG_GROUP_NEUTRAL, UI_AGG_VERSION } from '../ui-aggregator-api/names.mjs';
import { MIGRATE_P1_PREVIEWS } from '../dev-api/migrate-p1-previews.mjs';
import { systemHealthOf } from '../dev-api/system-health.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const FIRST = `${ UI_AGG_GROUP_FIRST }/${ UI_AGG_VERSION }`;
const NEUTRAL = `${ UI_AGG_GROUP_NEUTRAL }/${ UI_AGG_VERSION }`;

/**
 * An apiserver whose `/apis` lists `registered` (group-versions, beside two of Kubernetes' own) and whose discovery
 * of each answers `status[groupVersion]` (200 when not said; 404 for one not registered), counting each ask. `list`
 * false makes `/apis` fail with no answer.
 */
function apiserver(registered, { status = {}, list = true } = {}) {
  const asked = [];
  const groups = [...registered, 'apps/v1', 'rbac.authorization.k8s.io/v1'].map((gv) => ({
    name: gv.split('/')[0], versions: [{ groupVersion: gv }], preferredVersion: { groupVersion: gv, version: gv.split('/')[1] },
  }));

  return {
    asked,
    k8s: async(p) => {
      asked.push(p);
      if (p === '/apis') {
        if (!list) {
          throw new Error('no answer');
        }

        return { kind: 'APIGroupList', groups };
      }
      const gv = p.replace(/^\/apis\//, '');
      const answer = registered.includes(gv) ? (status[gv] ?? 200) : 404;

      if (answer === 200) {
        return { kind: 'APIResourceList', groupVersion: gv };
      }
      throw Object.assign(new Error(`answered ${ answer }`), answer ? { status: answer } : {});
    },
  };
}

test('dev-api knows the aggregator\'s groups as ui-aggregator-api/names.mjs spells them, without spelling the first', () => {
  assert.equal(AGG_HERE_NEUTRAL, UI_AGG_GROUP_NEUTRAL);
  assert.ok(UI_AGG_GROUP_FIRST.startsWith(AGG_HERE_PREFIX) && UI_AGG_GROUP_NEUTRAL.startsWith(AGG_HERE_PREFIX));
  assert.equal(aggHereOf({ groups: [{ name: UI_AGG_GROUP_FIRST, preferredVersion: { groupVersion: FIRST } }] }), FIRST);
  assert.equal(aggHereOf({
    groups: [
      { name: UI_AGG_GROUP_FIRST, preferredVersion: { groupVersion: FIRST } },
      { name: UI_AGG_GROUP_NEUTRAL, preferredVersion: { groupVersion: NEUTRAL } },
    ],
  }), NEUTRAL, 'the neutral one when both are, as the page chooses');
  assert.equal(aggHereOf({ groups: [{ name: 'ui.cattle.io', preferredVersion: { groupVersion: 'ui.cattle.io/v1' } }] }), '', 'another extension\'s group is not it');
  assert.equal(aggHereOf(null), '');
});

test('with no variable, the person\'s Rancher: the first group is found in discovery, then asked alone', async() => {
  const api = apiserver([FIRST]);
  const read = aggHereFor({ k8s: api.k8s, hint: '' });

  assert.deepEqual(await read(), { groupVersion: FIRST, status: 200 });
  assert.deepEqual(api.asked, ['/apis', `/apis/${ FIRST }`]);
  assert.deepEqual(await read(), { groupVersion: FIRST, status: 200 });
  assert.equal(api.asked.length, 3, 'one GET a read once found');
});

test('the variable is asked first and kept while it answers, a 503 included; a stale one gives way to the group served', async() => {
  const multiuser = apiserver([NEUTRAL]);

  assert.deepEqual(await aggHereFor({ k8s: multiuser.k8s, hint: NEUTRAL })(), { groupVersion: NEUTRAL, status: 200 });
  assert.deepEqual(multiuser.asked, [`/apis/${ NEUTRAL }`], 'the test Rancher, whose dev-api has it');

  const down = apiserver([FIRST], { status: { [FIRST]: 503 } });

  assert.deepEqual(await aggHereFor({ k8s: down.k8s, hint: FIRST })(), { groupVersion: FIRST, status: 503 }, 'registered and down is still its group');
  assert.deepEqual(down.asked, [`/apis/${ FIRST }`], 'and the list is not read for it');

  // Removed and set up again, which registers the neutral group: the Deployment still names the first.
  const moved = apiserver([NEUTRAL]);
  const read = aggHereFor({ k8s: moved.k8s, hint: FIRST });

  assert.deepEqual(await read(), { groupVersion: NEUTRAL, status: 200 });
  assert.deepEqual(await read(), { groupVersion: NEUTRAL, status: 200 });
  assert.deepEqual(moved.asked, [`/apis/${ FIRST }`, '/apis', `/apis/${ NEUTRAL }`, `/apis/${ NEUTRAL }`]);
});

test('none registered is a 404 with no group; a list that does not come is unknown, never a guess', async() => {
  assert.deepEqual(await aggHereFor({ k8s: apiserver([]).k8s })(), { groupVersion: '', status: 404 });
  assert.deepEqual(await aggHereFor({ k8s: apiserver([FIRST], { list: false }).k8s })(), { groupVersion: '', status: undefined });
  assert.deepEqual(await aggHereFor({ k8s: apiserver([FIRST], { status: { [FIRST]: 0 } }).k8s })(), { groupVersion: FIRST, status: 0 }, 'listed but its discovery did not answer');
  assert.deepEqual(await aggHereFor({
    k8s: () => {
      throw new Error('no apiserver');
    },
  })(), { groupVersion: '', status: undefined }, 'a k8s that throws at once');
  assert.deepEqual(await aggHereFor({ k8s: apiserver([FIRST]).k8s, hint: 'not a group' })(), { groupVersion: FIRST, status: 200 }, 'a malformed variable is ignored');

  // A list that failed once is read again on the next read.
  let up = false;
  const flaky = apiserver([FIRST]);
  const read = aggHereFor({
    k8s: (p) => {
      if (!up) {
        throw new Error('not yet');
      }

      return flaky.k8s(p);
    },
  });

  assert.equal((await read()).status, undefined);
  up = true;
  assert.deepEqual(await read(), { groupVersion: FIRST, status: 200 });
});

test('preview-sources plans the preview on the person\'s Rancher that it left "unset"', async() => {
  const sourceUrl = 'https://rancher.example/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy/share/issue-18062/dashboard.tar.gz?base=%2Fx';
  const instances = async() => ({
    items: [{
      metadata: { name: 'preview-issue-18062', uid: 'u-1' }, spec: { app: 'dashboard-preview', values: { sourceUrl } },
    }],
  });
  const read = aggHereFor({ k8s: apiserver([FIRST]).k8s, hint: '' });
  const report = await MIGRATE_P1_PREVIEWS.plan({ k8s: async() => ({}), instances, groupVersion: (await read()).groupVersion });

  assert.deepEqual(report.counts, { previews: 1, moved: 1, left: 0 });
  assert.equal(report.items[0].to, `https://rancher.example/k8s/clusters/local/apis/${ FIRST }/namespaces/dev-system/devapis/share/proxy/issue-18062/dashboard.tar.gz?base=%2Fx`);

  const before = await MIGRATE_P1_PREVIEWS.plan({ k8s: async() => ({}), instances, groupVersion: '' });

  assert.deepEqual(before.notes.left, [{ name: 'preview-issue-18062', why: 'dev-api does not know ui-aggregator-api\'s group here (unset)' }], 'what 0.3.896 planned');
});

test('the health line reads the aggregator\'s state from it', async() => {
  const row = async(api) => systemHealthOf({ apiServiceStatus: (await aggHereFor({ k8s: api.k8s })()).status })
    .services.find((s) => s.id === 'aggregator-apiservice');

  assert.equal((await row(apiserver([FIRST]))).state, 'ready');
  assert.equal((await row(apiserver([FIRST], { status: { [FIRST]: 503 } }))).state, 'down');
  assert.equal((await row(apiserver([]))).state, 'missing');
  assert.equal((await row(apiserver([FIRST], { list: false }))).state, 'unknown');
});

test('server.mjs reads the group through it for the health line, the guard\'s `local` and preview-sources', () => {
  assert.ok(server.includes("const aggHere = aggHereFor({ k8s, hint: process.env.DEV_UI_AGG_GROUP_VERSION || '' });"));
  assert.ok(server.includes('    aggHere().then((here) => here.status, () => undefined),\n'), 'readSystemHealth');
  assert.ok(server.includes('  local:     async() => [200, 503].includes((await aggHere()).status),\n'), 'served, or there and down');
  assert.ok(server.includes('{ ...MIGRATE_P1_PREVIEWS, deps: async() => ({ k8s, instances: () => k8s(INSTANCES), groupVersion: (await aggHere()).groupVersion }) },'));
  assert.equal((server.match(/process\.env\.DEV_UI_AGG_GROUP_VERSION/g) || []).length, 1, 'the variable is only a hint');
});
