// A roll a closed tab left undone is finished by the next page (multi-user phase 2's N=15, phase2-checks.md step 3): a
// page wrote dev-api's source and was gone before it rolled, so the stamp was current, no later page wrote, and none
// rolled. The installers now decide the roll by the pod template's `dev.rancher.io/source-version`, the release whose
// source the pods were rolled onto: a later page rolls when it is not this release, a matching install never rolls
// again, and the version order and the release pin hold as they do for every installer. Run over the installers' rig
// (tests/livedev-installers.mjs): api.ts's own functions over a fake Steve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  K, OURS, clone, load, stampedBy, variantFile,
} from './livedev-installers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const SOURCE = 'dev.rancher.io/source-version';
const SERVICES = ['dev-api', 'external-services-api', 'ui-aggregator-api'];
const deployment = (name) => `${ K }/v1/apps.deployments/dev-system/${ name }`;
const now = () => variantFile('this', { api: `${ read('api.ts') }\n${ read('api-bootstrap.ts') }`, ensure: read('ensure.ts'), apps: read('apps.ts') });
let runs = 0;

/** A cluster an older release installed and rolled: its sources, and each service's Deployment rolled onto them. */
function olderCluster(rolledFor = '0.3.808') {
  const world = stampedBy('0.3.808');

  for (const name of SERVICES) {
    world[deployment(name)] = {
      metadata: { namespace: 'dev-system', name, resourceVersion: '7', labels: { app: name } },
      spec:     { template: { metadata: { labels: { app: name }, annotations: { 'dev.rancher.io/restarted-at': '2026-12-10T04:36:00.000Z', ...(rolledFor ? { [SOURCE]: rolledFor } : {}) } }, spec: { containers: [] } } },
    };
  }

  return world;
}

/** The rolls a load asked for, by service: the PATCHes of a Deployment's pod template. */
const rollsOf = (writes) => SERVICES.filter((name) => writes.some((w) => w.startsWith(`PATCH ${ deployment(name) } `)));

/** A page load: the installers the rig runs, then dev-api's and ext-api's finish of a roll, as their call sites do. */
async function page(world, opts = {}) {
  const run = await load(now(), world, { run: `roll-${ ++runs }`, ...opts });

  for (const name of ['dev-api', 'external-services-api']) {
    await run.fns.rollOntoSource('dev-system', name, K);
  }

  return run;
}

/** The cluster after a load's rolls landed: each PATCHed template's annotations merged in, as the apiserver does. */
function rolled(state, writes) {
  const world = Object.fromEntries([...state].map(([k, v]) => [k, clone(v)]));

  for (const w of writes.filter((x) => x.startsWith('PATCH '))) {
    const [, at] = w.split(' ');
    const body = JSON.parse(w.slice(w.indexOf('{')));
    const live = world[at.split('?')[0]];

    if (live && body.spec?.template?.metadata?.annotations) {
      live.spec.template.metadata.annotations = { ...(live.spec.template.metadata.annotations || {}), ...body.spec.template.metadata.annotations };
    }
  }

  return world;
}

test('written, then the tab gone: the next page rolls each service onto the source, and the page after rolls nothing', async() => {
  // The tab that wrote: every source rewritten to this release. Its rolls never happen: the tab is gone, so the
  // cluster is what the writes left (the rig applies no PATCH).
  const wrote = await load(now(), olderCluster(), { run: `roll-${ ++runs }` });

  for (const name of SERVICES) {
    assert.ok(wrote.T.writes.some((w) => w.startsWith(`PUT ${ K }/v1/configmaps/dev-system/${ name } `)), `${ name }'s source written`);
  }
  const gone = Object.fromEntries(wrote.state);

  for (const name of SERVICES) {
    assert.equal(gone[`${ K }/v1/configmaps/dev-system/${ name }`].metadata.labels['dev.rancher.io/version'], OURS);
    assert.equal(gone[deployment(name)].spec.template.metadata.annotations[SOURCE], '0.3.808', `${ name } still on the old code`);
  }

  // A new page: the stamps are its own, so it writes no source, and rolls each service, once.
  const next = await page(gone);

  assert.ok(!next.T.writes.some((w) => / .*\/configmaps\/dev-system\//.test(w) && /^(PUT|POST)/.test(w)), 'no source written again');
  assert.deepEqual(rollsOf(next.T.writes), SERVICES, 'each service rolled onto the source');
  for (const name of SERVICES) {
    const patch = next.T.writes.filter((w) => w.startsWith(`PATCH ${ deployment(name) } `));

    assert.equal(patch.length, 1, name);
    assert.deepEqual(JSON.parse(patch[0].slice(patch[0].indexOf('{'))).spec.template.metadata.annotations, { 'dev.rancher.io/restarted-at': '<now>', [SOURCE]: OURS });
  }
  // The page after: the pods were rolled onto this release, so nothing rolls again, and nothing is written.
  const after = await page(rolled(next.state, next.T.writes));

  assert.deepEqual(rollsOf(after.T.writes), []);
  assert.deepEqual(after.T.writes.filter((w) => /apps\.deployments/.test(w)), []);
});

test('a page that writes the source rolls it and marks the roll, so the next page does not roll it a second time', async() => {
  const first = await load(now(), olderCluster(''), { run: `roll-${ ++runs }` });

  // The rig runs the aggregator's whole installer: it wrote, then rolled, marked with this release.
  const patch = first.T.writes.find((w) => w.startsWith(`PATCH ${ deployment('ui-aggregator-api') } `));

  assert.ok(patch);
  assert.equal(JSON.parse(patch.slice(patch.indexOf('{'))).spec.template.metadata.annotations[SOURCE], OURS);
  const next = await page(rolled(first.state, first.T.writes));

  assert.ok(!rollsOf(next.T.writes).includes('ui-aggregator-api'), 'rolled once');
});

test('the version order and the pin: a later release\'s roll is left alone unless the pin names this release; a pin on another release reads nothing', async() => {
  // This release's sources, under pods a later release rolled (a pin back to this release wrote them).
  const world = rolled(new Map(Object.entries(olderCluster('9.9.9'))), []);

  for (const name of SERVICES) {
    world[`${ K }/v1/configmaps/dev-system/${ name }`].metadata.labels['dev.rancher.io/version'] = OURS;
    world[`${ K }/v1/configmaps/dev-system/${ name }`].data.version = OURS;
  }
  const unpinned = await page(clone(world));

  assert.deepEqual(rollsOf(unpinned.T.writes), [], 'a later release\'s pods are left alone');
  const pinned = await page(clone(world), { pin: OURS });

  assert.deepEqual(rollsOf(pinned.T.writes), SERVICES, 'the pin names this release: its source is what runs');
  for (const pin of ['0.3.802', '9.9.9']) {
    const other = await page(clone(world), { pin, available: false });

    assert.deepEqual(other.T.writes, [], `pinned to ${ pin }: nothing written`);
    assert.ok(!other.T.reads.some((r) => /apps\.deployments/.test(r)), `pinned to ${ pin }: no Deployment read`);
  }
});

test('a fresh install\'s Deployments are made marked, so its second page does not roll them', async() => {
  const fresh = await load(now(), {}, { run: `roll-${ ++runs }` });
  const made = fresh.T.writes.find((w) => w.startsWith(`POST ${ K }/v1/apps.deployments `) && w.includes('"name":"ui-aggregator-api"'));

  assert.ok(made, 'the aggregator\'s Deployment made');
  assert.equal(JSON.parse(made.slice(made.indexOf('{'))).spec.template.metadata.annotations[SOURCE], OURS);
  // dev-api's and ext-api's are made by their own installers, outside the rig: their bodies go through the same helper.
  const api = read('api-bootstrap.ts');

  const devApi = api.slice(api.indexOf('await ensureApi(\'apps.deployments\', namespace, API_NAME, {'), api.indexOf('await reconcileApiMounts('));

  assert.match(devApi, /template: \{\n\s+metadata: \{ labels, annotations: sourceAnnotations\(base, namespace, API_NAME\) \},/);
  for (const name of ['EXT_API_NAME', 'UI_AGG_NAME']) {
    assert.match(api, new RegExp(`Object\\.assign\\(objects\\.deployment\\.spec\\.template\\.metadata, \\{ annotations: sourceAnnotations\\(base, namespace, ${ name }\\) \\}\\);\\n\\s+await ensure\\('apps\\.deployments', namespace, ${ name }, objects\\.deployment, base\\);`));
  }
});

test('every service the page installs from a source finishes an interrupted roll, after the source and only when it wrote nothing', () => {
  const api = read('api-bootstrap.ts');

  assert.match(api, /if \(await ensureSourceConfigMap\(base, namespace, API_NAME, labels, data\)\) \{\n\s+await rollWorkspaceApi\(namespace, base\);\n\s+\} else \{\n\s+await rollOntoSource\(namespace, API_NAME, base\);\n\s+\}/);
  assert.match(api, /if \(await ensureSourceConfigMap\(base, namespace, UI_AGG_NAME, [^\n]+\)\) \{\n\s+await rollDeployment\(namespace, UI_AGG_NAME, base\);\n\s+\} else \{\n\s+await rollOntoSource\(namespace, UI_AGG_NAME, base\);\n\s+\}/);
  assert.match(api, /if \(!await ensureTemplate\(namespace, EXT_API_NAME, objects\.deployment, base\) && sourced\) \{\n\s+await rollDeployment\(namespace, EXT_API_NAME, base\);\n\s+\} else if \(!sourced\) \{\n\s+await rollOntoSource\(namespace, EXT_API_NAME, base\);\n\s+\}/);
  // A roll is marked with the release it rolls onto, and a template ensureTemplate rewrites (which rolls) is too.
  assert.match(api, /annotations: \{ \[RESTART_ANNOTATION\]: new Date\(\)\.toISOString\(\), \[SOURCE_ANNOTATION\]: OUR_VERSION \}/);
  assert.match(api, /const annotations = \{ \.\.\.\(live\.spec\.template\.metadata\?\.annotations \|\| \{\}\), \.\.\.sourceAnnotations\(base, namespace, name\) \};/);
  // What is held: the stamp already this release's, a source created, or one written (and taken back if that failed).
  const source = api.slice(api.indexOf('async function ensureSourceConfigMap('), api.indexOf('\n}\n', api.indexOf('async function ensureSourceConfigMap(')));

  assert.equal((source.match(/sourcesHeld\.add\(sourceKey\(base, namespace, name\)\)/g) || []).length, 3);
  assert.match(source, /function notWritten\(e: any\): boolean \{\n\s+sourcesHeld\.delete\(sourceKey\(base, namespace, name\)\);/);
});

test('held is per cluster: a source held on one cluster rolls nothing on another, where this load held none', async() => {
  const run = await page(rolled(new Map(Object.entries(olderCluster())), []));
  const other = '/k8s/clusters/c-m-other';
  const before = run.T.reads.length;

  for (const name of SERVICES) {
    await run.fns.rollOntoSource('dev-system', name, other);
  }
  assert.ok(!run.T.reads.slice(before).some((r) => r.includes(other)), 'nothing read there');
  assert.ok(!run.T.writes.some((w) => w.includes(other)), 'nothing rolled there');
});
