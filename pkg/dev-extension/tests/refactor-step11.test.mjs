// Step 11 of the data-model refactor: the browser's reconcilers retired (CO-11, DD-4b). Installation
// stays in the browser.
//
// Every open tab rendered every workspace's Bundle again through the Apps Plus model, because dev-api,
// which had rendered it, never said what from; it released every deleted Installation's finalizer beside
// dev-api doing the same; it minted a Rancher token for each setup waiting on one, one per tab; and it
// stopped idle workspaces on clocks of its own, under another tab's reader. Now dev-api renders every
// Installation that does not provision a cluster, stamps what it rendered from, and renders it again
// exactly when that moves, driven by its informer's Installation and App events; the browser renders and
// releases only the Installations that provision one (the Ranchers). A tab mints a token only when it
// holds the setup's claim on the mint. And dev-api stops idle workspaces once, on the lease holder, told
// by a workspace page that it is being shown.
//
// dev-api's own renderer, render check, claim route, presence route and idle clock run here from
// server.mjs's source against fakes; the page's token hand-over and its two remaining reconcilers run
// for real with node's type stripping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  rendersInBrowser, RENDERED_FROM, RENDERED_INPUTS, RENDER_DEFINITION_STAMP, renderMissingValues, renderAppTemplates,
  renderValuesSecretName, renderSecretValues, renderValuesHold, RENDER_VALUES_NAMESPACE,
} from '../render-core.mjs';
import {
  renderFingerprint, renderWanted, renderWorkspaces, renderCandidates, renderSame, renderOwned, renderBundleBody, renderDue, renderCanonical,
  renderRollGate,
} from '../dev-api/render-bundles.mjs';
import { idleStops, IDLE_STOP_MS, IDLE_VIEW_MS } from '../dev-api/idle-stop.mjs';
import { wsTokenOwnerMayHand } from '../dev-api/workspace-token-owner.mjs';
import { identityOf } from '../workspace-identity.mjs';
import {
  newSetup, setupFailed, setupResumed, setupAdvance, setupTokenClaim, setupClaimLet, SETUP_TOKEN_CLAIM_MS, SETUP_CLAIMANT,
} from '../dev-api/workspace-setup.mjs';
import { singleFlight } from '../dev-api/housekeeping.mjs';
import { informerSoon } from '../dev-api/informer.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { step11Share, STEP11_SCATTERED, STEP10_DEV_API } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED, STEP14_AGGREGATOR } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR } from './after-p5b-share.mjs';
import { MU_P1 } from './multiuser-p1-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');

const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const APPS = '/apis/appsplus.io/v1alpha1/apps';
const FLEET_CLUSTERS = '/apis/fleet.cattle.io/v1alpha1/clusters';
const WS = 'dev.rancher.io/workspace';

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

/** Wait until `cond()` is true, or fail after `ms`. */
async function until(cond, ms = 3_000, what = 'the condition') {
  const end = Date.now() + ms;

  while (!(await cond())) {
    if (Date.now() > end) {
      assert.fail(`${ what } did not happen within ${ ms } ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (o) => JSON.parse(JSON.stringify(o));

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────────

function anApp(name, content, values = {}, stamp = '') {
  return {
    metadata: { name, uid: `uid-app-${ name }`, ...(stamp ? { annotations: { [RENDER_DEFINITION_STAMP]: stamp } } : {}) },
    spec:     { templates: [{ name: 'deploy.yaml', content }], values },
  };
}

const LTE = anApp('lte-workspace', 'namespace: ${namespace}\nurl: "${rancherUrl}"\nimage: ${image}\nscript: ${ SA }', { rancherUrl: 'https://r.example', image: 'img:1' }, '0.3.532|cd06f021');
const SHARE = anApp('rancher-share', 'host: ${host}', { host: 'h.example' }, '0.3.277|9a1d05e6');
const SINGLE = anApp('rancher-single', 'rancher: ${install}', { adminPassword: 'x' }, '0.3.657|41284377');

function anInstallation(name, {
  app = 'lte-workspace', values = {}, targets = [{ clusterName: 'local' }], provision = false, labels, annotations,
} = {}) {
  return {
    metadata: {
      name, uid: `uid-${ name }`, resourceVersion: '1', labels: labels || { [WS]: name, 'dev.rancher.io/app': app }, annotations: annotations || {},
    },
    spec: {
      app, namespace: provision ? undefined : `dev-${ name }`, targets: provision ? [] : targets, values, provisionCluster: { enabled: provision },
    },
  };
}

// ── The fingerprint, who renders, and the Bundles wanted ─────────────────────────────────────────

test('the fingerprint covers the renderer, the App\'s definition and the Installation\'s spec, and nothing else', () => {
  const inst = anInstallation('lte-pr-1', { values: { rancherUrl: 'https://a' } });
  const fp = renderFingerprint(LTE, inst);

  assert.match(fp, /^1\.[0-9a-f]{8}\.[0-9a-f]{8}$/);
  assert.equal(renderFingerprint(clone(LTE), clone(inst)), fp, 'the same content is the same fingerprint');
  // What a render reads.
  const changed = [
    ['an App template', { ...LTE, spec: { ...LTE.spec, templates: [{ name: 'deploy.yaml', content: 'other' }] } }, inst],
    ['an App default', { ...LTE, spec: { ...LTE.spec, values: { ...LTE.spec.values, image: 'img:2' } } }, inst],
    ['the App\'s name', { ...LTE, metadata: { ...LTE.metadata, name: 'lte-other' } }, inst],
    ['an Installation value', LTE, { ...inst, spec: { ...inst.spec, values: { rancherUrl: 'https://b' } } }],
    ['a value no template uses', LTE, { ...inst, spec: { ...inst.spec, values: { ...inst.spec.values, step11: '1' } } }],
    ['its targets', LTE, { ...inst, spec: { ...inst.spec, targets: [{ clusterName: 'alpha' }] } }],
    ['its namespace', LTE, { ...inst, spec: { ...inst.spec, namespace: 'elsewhere' } }],
    ['its App', LTE, { ...inst, spec: { ...inst.spec, app: 'rancher-dev' } }],
  ];

  for (const [what, app, instance] of changed) {
    assert.notEqual(renderFingerprint(app, instance), fp, what);
  }
  // What it does not read: the stamps themselves, labels, status, versions; and the order keys came in.
  const same = [
    ['its stamps', { ...inst, metadata: { ...inst.metadata, annotations: { [RENDERED_INPUTS]: fp, [RENDERED_FROM]: 'x' } } }],
    ['a label', { ...inst, metadata: { ...inst.metadata, labels: { ...inst.metadata.labels, 'dev.rancher.io/role': 'review' } } }],
    ['its status and version', { ...inst, status: { ready: true }, metadata: { ...inst.metadata, resourceVersion: '99' } }],
    ['the order of its keys', { metadata: inst.metadata, spec: Object.fromEntries(Object.entries(inst.spec).reverse()) }],
  ];

  for (const [what, instance] of same) {
    assert.equal(renderFingerprint(LTE, instance), fp, what);
  }
  assert.equal(renderCanonical({ b: [1, { d: 1, c: undefined }], a: null }), '{"a":null,"b":[1,{"d":1}]}');
  // The two stamps are two annotations: a tab from before step 11 reads and rewrites RENDERED_FROM.
  assert.equal(RENDERED_FROM, 'dev.rancher.io/rendered-from');
  assert.equal(RENDERED_INPUTS, 'dev.rancher.io/rendered-inputs');
  assert.equal(RENDER_DEFINITION_STAMP, 'dev.rancher.io/definition-by');
});

test('who renders: the browser the Installations that provision a cluster (every Rancher), dev-api every other', () => {
  assert.equal(rendersInBrowser(anInstallation('color', { app: 'rancher-single', provision: true })), true);
  for (const inst of [anInstallation('lte-pr-1'), anInstallation('issue-18062', { app: 'rancher-dev' }), anInstallation('preview-x', { app: 'dashboard-preview', targets: [{ clusterName: 'alpha' }] }), anInstallation('share-x', { app: 'rancher-share', targets: [{ clusterName: 'alpha' }] }), {}]) {
    assert.equal(rendersInBrowser(inst), false, inst.metadata?.name || 'nothing');
  }
  // dev-api releases by the same rule (finishDeletes skips what provisions a cluster).
  assert.match(fnOf(server, 'async function finishDeletes(instances, bundles) {'), /if \(inst\.spec\?\.provisionCluster\?\.enabled\) continue;/);
});

test('the Bundles wanted are the Apps Plus model\'s: one per Fleet workspace, the model\'s fallback, and a workspace that cannot be told is a failure, not a guess', () => {
  const fleet = new Map([['local', 'fleet-local'], ['alpha', 'fleet-default'], ['color', 'fleet-default']]);
  const inst = anInstallation('lte-pr-1');

  assert.deepEqual(renderWanted(LTE, inst, fleet), [{ namespace: 'fleet-local', spec: { resources: renderAppTemplates(LTE, inst), targets: [{ clusterName: 'local' }], defaultNamespace: 'dev-lte-pr-1' } }]);
  assert.deepEqual([...renderWorkspaces(anInstallation('p', { targets: [{ clusterName: 'alpha' }, { clusterName: 'local' }, { clusterName: 'color' }] }), fleet)], [
    ['fleet-default', [{ clusterName: 'alpha' }, { clusterName: 'color' }]], ['fleet-local', [{ clusterName: 'local' }]],
  ]);
  assert.deepEqual([...renderWorkspaces(anInstallation('p', { targets: [{ clusterName: 'gone' }] }), fleet)], [['fleet-local', [{ clusterName: 'gone' }]]], 'a cluster Fleet does not list: the model\'s fallback');
  // Fleet's clusters unreadable: local is still known, anything else is refused.
  assert.deepEqual([...renderWorkspaces(inst, null)], [['fleet-local', [{ clusterName: 'local' }]]]);
  assert.throws(() => renderWorkspaces(anInstallation('p', { targets: [{ clusterName: 'alpha' }] }), null), /Fleet's clusters could not be read/);
  assert.deepEqual(renderCandidates(fleet), ['fleet-local', 'fleet-default']);
  assert.deepEqual(renderCandidates(new Map([['x', 'fleet-other']])), ['fleet-local', 'fleet-default', 'fleet-other']);
  assert.deepEqual(renderCandidates(null), ['fleet-local', 'fleet-default']);
  // The default namespace when the Installation names none, as the model's DEFAULT_TARGET_NAMESPACE.
  assert.equal(renderWanted(LTE, { metadata: { name: 'x' }, spec: { targets: [{ clusterName: 'local' }] } }, fleet)[0].spec.defaultNamespace, 'default');

  const [want] = renderWanted(LTE, inst, fleet);
  const held = { metadata: { name: 'apps-plus-lte-pr-1' }, spec: { ...clone(want.spec), targetCustomizationMode: 'x', resources: want.spec.resources.map((r) => ({ ...r, encoding: '' })) } };

  assert.equal(renderSame(held, want.spec), true, 'Fleet\'s own defaults are not a difference');
  assert.equal(renderSame({ spec: { ...held.spec, resources: [{ name: 'deploy.yaml', content: 'old' }] } }, want.spec), false);
  assert.equal(renderSame({ spec: { ...held.spec, targets: [{ clusterName: 'alpha' }] } }, want.spec), false);
  assert.equal(renderSame({ spec: { ...held.spec, defaultNamespace: 'x' } }, want.spec), false);
  assert.equal(renderSame(null, want.spec), false);
  // Only its own Bundle is pruned: by its label, or an owner reference to this Installation.
  assert.equal(renderOwned({ metadata: { labels: { 'appsplus.io/instance': 'lte-pr-1' } } }, inst), true);
  assert.equal(renderOwned({ metadata: { ownerReferences: [{ kind: 'AppInstance', name: 'lte-pr-1', uid: 'uid-lte-pr-1' }] } }, inst), true);
  assert.equal(renderOwned({ metadata: { ownerReferences: [{ kind: 'AppInstance', name: 'lte-pr-1', uid: 'uid-before' }] } }, inst), false, 'another generation\'s');
  assert.equal(renderOwned({ metadata: { labels: { 'appsplus.io/instance': 'other' } } }, inst), false);
  const body = renderBundleBody('apps-plus-lte-pr-1', inst, 'fleet-local', want.spec);

  assert.deepEqual(body.metadata.labels, { 'appsplus.io/instance': 'lte-pr-1' });
  assert.deepEqual(body.metadata.ownerReferences, [{ apiVersion: 'appsplus.io/v1alpha1', kind: 'AppInstance', name: 'lte-pr-1', uid: 'uid-lte-pr-1', blockOwnerDeletion: true }]);
  // A change is left to settle, and a new change starts the wait again.
  const first = renderDue(undefined, 'a', 1000, 50);

  assert.deepEqual(first, { seen: { fp: 'a', due: 1050 }, render: false });
  assert.equal(renderDue(first.seen, 'a', 1049, 50).render, false);
  assert.equal(renderDue(first.seen, 'a', 1050, 50).render, true);
  assert.deepEqual(renderDue(first.seen, 'b', 1060, 50), { seen: { fp: 'b', due: 1110 }, render: false });
  // What an Installation that provisions no cluster still owes: a declared value nobody sets.
  assert.deepEqual(renderMissingValues(anApp('a', '', { need: '', given: 'x', install: '' }), anInstallation('i')), ['need']);
  assert.deepEqual(renderMissingValues(anApp('a', '', { need: '' }), anInstallation('i', { values: { need: ' y ' } })), []);
  assert.deepEqual(renderMissingValues(anApp('a', '', { need: null }), anInstallation('i', { values: { need: '  ' } })), ['need']);
  // render.ts asks the same rule for these, so the page and dev-api agree on what needs attention.
  assert.match(fnOf(read('render.ts'), 'export function missingValues('), /if \(!includeCluster\) \{\s+return renderMissingValues\(app, instance, secretValues\);/);
});

// ── dev-api's renderer and its check, run for real ───────────────────────────────────────────────

/**
 * A cluster held in memory: Installations, Apps, Fleet's clusters and Bundles, answering the calls
 * dev-api's renderer makes and logging each write. A write to an Installation is followed by the
 * informer's MODIFIED, which is the render check asked for again (`onInstallationEvent`).
 */
function fakeCluster({ fleet = [['local', 'fleet-local'], ['alpha', 'fleet-default']] } = {}) {
  const c = {
    instances: new Map(), apps: new Map(), bundles: new Map(), fleet: new Map(fleet), fleetDenied: false, log: [], onInstallationEvent: () => {}, rv: 10,
  };
  const fail = (status, message) => Promise.reject(Object.assign(new Error(message), { status }));
  const bundleKey = (ns, name) => `${ ns }/${ name }`;

  c.k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    c.log.push(`${ method } ${ p }`);
    await null;
    if (p === FLEET_CLUSTERS) {
      return c.fleetDenied ? fail(403, 'forbidden') : { items: [...c.fleet].map(([name, namespace]) => ({ metadata: { name, namespace } })) };
    }
    if (p === APPS) {
      return { items: [...c.apps.values()].map(clone) };
    }
    let m = /^\/apis\/appsplus\.io\/v1alpha1\/apps\/(.+)$/.exec(p);

    if (m) {
      return c.apps.has(m[1]) ? clone(c.apps.get(m[1])) : fail(404, 'no app');
    }
    m = /^\/apis\/appsplus\.io\/v1alpha1\/appinstances\/(.+)$/.exec(p);
    if (m) {
      const held = c.instances.get(m[1]);

      if (!held) {
        return fail(404, 'no installation');
      }
      if (method === 'PATCH') {
        const patch = JSON.parse(init.body);

        held.metadata.annotations = { ...(held.metadata.annotations || {}), ...patch.metadata.annotations };
        held.metadata.resourceVersion = String(++c.rv);
        c.onInstallationEvent();
      }

      return clone(held);
    }
    m = /^\/apis\/fleet\.cattle\.io\/v1alpha1\/namespaces\/([^/]+)\/bundles(?:\/(.+))?$/.exec(p);
    if (m) {
      const [, ns, name] = m;

      if (method === 'POST') {
        const body = JSON.parse(init.body);

        if (c.bundles.has(bundleKey(ns, body.metadata.name))) {
          return fail(409, 'already exists');
        }
        c.bundles.set(bundleKey(ns, body.metadata.name), { ...body, metadata: { ...body.metadata, resourceVersion: String(++c.rv) } });

        return clone(body);
      }
      const held = c.bundles.get(bundleKey(ns, name));

      if (!held) {
        return fail(404, 'no bundle');
      }
      if (method === 'PUT') {
        const body = JSON.parse(init.body);

        if (body.metadata.resourceVersion !== held.metadata.resourceVersion) {
          return fail(409, 'conflict');
        }
        c.bundles.set(bundleKey(ns, name), { ...body, metadata: { ...body.metadata, resourceVersion: String(++c.rv) } });

        return clone(body);
      }
      if (method === 'DELETE') {
        c.bundles.delete(bundleKey(ns, name));

        return {};
      }

      return clone(held);
    }

    return fail(404, `nothing at ${ p }`);
  };
  c.writes = () => c.log.filter((l) => !l.startsWith('GET '));
  c.bundleWrites = () => c.writes().filter((l) => l.includes('/bundles'));
  c.stampWrites = () => c.writes().filter((l) => l.startsWith('PATCH /apis/appsplus.io'));
  c.add = (inst) => c.instances.set(inst.metadata.name, clone(inst));
  c.change = (name, fn) => {
    const held = c.instances.get(name);

    fn(held);
    held.metadata.resourceVersion = String(++c.rv);
    c.onInstallationEvent();
  };

  return c;
}

/**
 * server.mjs's renderer, its check and its report, built from the source over the fake cluster, with
 * the settle (5 s), the retry (60 s) and the debounce (1 s) shortened to 60, 300 and 10 ms. The
 * informer's copies are the fake's own maps, as a current informer's would be.
 */
function renderer(c, { holder = true } = {}) {
  const startAt = server.indexOf('/** How long a changed Installation is left before it is rendered');
  const block = server.slice(startAt, server.indexOf('\n}\n', server.indexOf('function renderReport() {')) + 2);

  assert.ok(block.includes('const RENDER_SETTLE_MS = 5_000;') && block.includes('const RENDER_RETRY_MS = 60_000;') && block.includes('.message || e)), 1_000);'), 'the waits are where they were');
  const code = `${ fnOf(server, 'function wsLocked(name, fn) {') }\n${ block
    .replace('const RENDER_SETTLE_MS = 5_000;', 'const RENDER_SETTLE_MS = 60;')
    .replace('const RENDER_RETRY_MS = 60_000;', 'const RENDER_RETRY_MS = 300;')
    .replace('.message || e)), 1_000);', '.message || e)), 10);') }\nreturn { wsRenderBundle, renderCheck, rendersSoon, renderReport, renderState };`;
  const auto = { holder };
  const deps = {
    k8s:            c.k8s,
    kube:           { list: (kind) => (kind === 'instances' ? [...c.instances.values()].map(clone) : kind === 'apps' ? [...c.apps.values()].map(clone) : null) },
    auto,
    singleFlight,
    informerSoon,
    outboundCalls:  { count: () => {} },
    console:        { log: () => {}, error: () => {} },
    wsSetup:        { locks: new Map() },
    INSTANCES,
    APPS,
    APPS_PLUS_PREFIX: 'apps-plus-',
    FLEET_CLUSTERS,
    finalFailure:   (message) => Object.assign(new Error(message), { final: true }),
    rendersInBrowser,
    RENDERED_FROM,
    RENDERED_INPUTS,
    RENDER_DEFINITION_STAMP,
    renderMissingValues,
    renderFingerprint,
    renderWanted,
    renderCandidates,
    renderSame,
    renderOwned,
    renderBundleBody,
    renderDue,
    // Multi-user P1.7 and P1.9a: none of these Installations names a values Secret, and no gate holds a restart
    // (both run in tests/multiuser-p1-values-render.test.mjs).
    renderValuesSecretName,
    renderSecretValues,
    renderValuesHold,
    RENDER_VALUES_NAMESPACE,
    renderRollGate,
    treeLinksGate:  null,
  };
  const names = Object.keys(deps);
  // eslint-disable-next-line no-new-func
  const built = new Function(...names, code)(...names.map((n) => deps[n]));

  // The informer's MODIFIED for every Installation write, as instanceChanged hears it.
  c.onInstallationEvent = () => built.rendersSoon();

  return { ...built, auto };
}

/** The render check's queue drained: nothing settling, and a check after the last event has run. */
async function settled(r, ms = 600) {
  await sleep(ms);
  await until(() => !r.renderState.seen.size, 3_000, 'every change rendered');
  await sleep(40);
}

const bundleAt = (c, ns, name) => c.bundles.get(`${ ns }/apps-plus-${ name }`);

test('a setup renders and stamps: its Bundle made once, both stamps written, and the check after it finds nothing to render', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('lte-workspace', clone(LTE));
  c.add(anInstallation('lte-new'));
  assert.equal(await r.wsRenderBundle('lte-new', { why: 'setup', force: true }), 'wrote');
  const inst = c.instances.get('lte-new');
  const fp = renderFingerprint(LTE, inst);

  assert.equal(inst.metadata.annotations[RENDERED_INPUTS], fp, 'what it rendered from');
  assert.equal(inst.metadata.annotations[RENDERED_FROM], '0.3.532|cd06f021', 'the App definition, exactly as a tab from before step 11 compares it');
  assert.deepEqual(c.bundleWrites(), ['POST /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles']);
  assert.deepEqual(bundleAt(c, 'fleet-local', 'lte-new').spec, renderWanted(LTE, inst, new Map([['local', 'fleet-local']]))[0].spec);
  assert.equal(c.stampWrites().length, 1);
  // The informer's MODIFIED for the stamp, and every later event, finds it current: no call at all.
  await settled(r);
  c.log.length = 0;
  r.rendersSoon();
  await settled(r);
  assert.deepEqual(c.log, [], 'no render without a change');
  // A setup run again (a retry) checks the Bundle and writes nothing that is already there.
  assert.equal(await r.wsRenderBundle('lte-new', { why: 'setup', force: true }), 'stamped');
  assert.deepEqual(c.writes(), []);
  assert.deepEqual(r.renderReport().counts, { wrote: 1, stamped: 1 });
});

test('a change to one Installation\'s own input is rendered exactly once, by dev-api, after it settles; a burst of events is one render; no change, no render', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('lte-workspace', clone(LTE));
  for (const name of ['lte-a', 'lte-b']) {
    c.add(anInstallation(name));
    await r.wsRenderBundle(name, { why: 'setup', force: true });
  }
  await settled(r);
  c.log.length = 0;
  const before = bundleAt(c, 'fleet-local', 'lte-a').metadata.resourceVersion;

  // A value its template uses: the Bundle changes. Five events close together, as a save and its echoes.
  c.change('lte-a', (i) => {
    i.spec.values = { rancherUrl: 'https://other.example' };
  });
  for (let i = 0; i < 4; i++) {
    r.rendersSoon();
    await sleep(3);
  }
  await sleep(20);
  assert.deepEqual(c.writes(), [], 'nothing before the change has settled');
  await settled(r);
  assert.deepEqual(c.bundleWrites(), ['PUT /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles/apps-plus-lte-a'], 'one Bundle write');
  assert.deepEqual(c.stampWrites(), [`PATCH ${ INSTANCES }/lte-a`], 'one stamp');
  assert.notEqual(bundleAt(c, 'fleet-local', 'lte-a').metadata.resourceVersion, before);
  assert.match(bundleAt(c, 'fleet-local', 'lte-a').spec.resources[0].content, /url: "https:\/\/other\.example"/);
  assert.equal(c.instances.get('lte-a').metadata.annotations[RENDERED_INPUTS], renderFingerprint(LTE, c.instances.get('lte-a')));
  assert.equal(c.log.filter((l) => l.includes('lte-b')).length, 0, 'the other workspace is not even read');
  // More events, and time: nothing more.
  c.log.length = 0;
  r.rendersSoon();
  await settled(r);
  assert.deepEqual(c.log, []);
  // A label or an annotation of its own is no change to render.
  c.change('lte-a', (i) => {
    i.metadata.labels['dev.rancher.io/role'] = 'review';
    i.metadata.annotations['dev.rancher.io/title'] = 'x';
  });
  await settled(r);
  assert.deepEqual(c.log, []);
  // A value no template uses: rendered once, and only stamped, since the Bundle already says it.
  c.change('lte-a', (i) => {
    i.spec.values.step11 = String(Date.now());
  });
  await settled(r);
  assert.deepEqual(c.bundleWrites(), []);
  assert.deepEqual(c.stampWrites(), [`PATCH ${ INSTANCES }/lte-a`]);
  const report = r.renderReport();

  assert.deepEqual(report.counts, { wrote: 3, stamped: 1 });
  assert.deepEqual(report.last.slice(-2).map((x) => [x.name, x.why, x.result]), [['lte-a', 'changed', 'wrote'], ['lte-a', 'changed', 'stamped']]);
  assert.deepEqual(report.waiting, []);
});

test('an App\'s definition changing renders each of its Installations once; another App\'s, and a Rancher\'s, are not touched', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('lte-workspace', clone(LTE));
  c.apps.set('rancher-share', clone(SHARE));
  c.apps.set('rancher-single', clone(SINGLE));
  for (const inst of [anInstallation('lte-a'), anInstallation('lte-b'), anInstallation('share-a', { app: 'rancher-share', targets: [{ clusterName: 'alpha' }], labels: { 'dev.rancher.io/app': 'rancher-share' } })]) {
    c.add(inst);
    await r.wsRenderBundle(inst.metadata.name, { why: 'setup', force: true });
  }
  c.add(anInstallation('color', { app: 'rancher-single', provision: true, labels: { 'dev.rancher.io/kind': 'rancher' } }));
  assert.equal(await r.wsRenderBundle('color', { why: 'changed' }), 'browser', 'a Rancher is the browser\'s');
  await settled(r);
  c.log.length = 0;
  // A new release's ensureDefaultApp rewrites the App: its informer event is the check.
  c.apps.set('lte-workspace', { ...clone(LTE), metadata: { ...LTE.metadata, annotations: { [RENDER_DEFINITION_STAMP]: '0.3.800|0badc0de' } }, spec: { ...LTE.spec, templates: [{ name: 'deploy.yaml', content: 'v2: ${namespace}' }] } });
  r.rendersSoon();
  await settled(r);
  assert.deepEqual(c.bundleWrites().sort(), [
    'PUT /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles/apps-plus-lte-a',
    'PUT /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles/apps-plus-lte-b',
  ]);
  assert.equal(c.stampWrites().length, 2);
  for (const name of ['lte-a', 'lte-b']) {
    assert.equal(c.instances.get(name).metadata.annotations[RENDERED_FROM], '0.3.800|0badc0de');
  }
  assert.equal(c.log.filter((l) => /share-a|color/.test(l)).length, 0, 'the share and the Rancher are not read');
  c.log.length = 0;
  r.rendersSoon();
  await settled(r);
  assert.deepEqual(c.log, [], 'and once is all');
});

test('a Bundle another writer already wrote is a stamp, not a write; one made meanwhile is compared, not overwritten; the setup and the check never write one Bundle twice', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('rancher-share', clone(SHARE));
  // The share skill: its Installation, then its own Bundle, within the settle.
  const share = anInstallation('share-b', { app: 'rancher-share', targets: [{ clusterName: 'alpha' }], labels: { 'dev.rancher.io/app': 'rancher-share' } });

  c.add(share);
  c.onInstallationEvent();
  const [want] = renderWanted(SHARE, share, c.fleet);

  c.bundles.set('fleet-default/apps-plus-share-b', { ...renderBundleBody('apps-plus-share-b', share, 'fleet-default', want.spec), metadata: { ...renderBundleBody('apps-plus-share-b', share, 'fleet-default', want.spec).metadata, resourceVersion: '5' } });
  await settled(r);
  assert.deepEqual(c.bundleWrites(), [], 'the skill\'s Bundle stands');
  assert.deepEqual(c.stampWrites(), [`PATCH ${ INSTANCES }/share-b`]);
  // Made between the render's read and its create: the create's 409, then a compare that finds it the same.
  c.log.length = 0;
  c.add(anInstallation('share-c', { app: 'rancher-share', targets: [{ clusterName: 'alpha' }], labels: { 'dev.rancher.io/app': 'rancher-share' } }));
  const k8s = c.k8s;

  c.k8s = async(p, init = {}) => {
    if ((init.method || 'GET') === 'POST' && p.endsWith('/bundles')) {
      const body = JSON.parse(init.body);

      c.bundles.set(`fleet-default/${ body.metadata.name }`, { ...body, metadata: { ...body.metadata, resourceVersion: '7' } });
    }

    return k8s(p, init);
  };
  const r2 = renderer(c);

  assert.equal(await r2.wsRenderBundle('share-c', { why: 'changed' }), 'stamped');
  assert.deepEqual(c.bundleWrites(), ['POST /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-default/bundles'], 'the 409 read and compared, no PUT');
  c.k8s = k8s;
  // A new workspace: the setup's render and a check that heard its Installation at once.
  const c3 = fakeCluster();
  const r3 = renderer(c3);

  c3.apps.set('lte-workspace', clone(LTE));
  c3.add(anInstallation('lte-race'));
  r3.renderState.seen.set('lte-race', { fp: renderFingerprint(LTE, c3.instances.get('lte-race')), due: 0 });
  await Promise.all([r3.wsRenderBundle('lte-race', { why: 'setup', force: true }), r3.renderCheck()]);
  await settled(r3);
  assert.deepEqual(c3.bundleWrites(), ['POST /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles'], 'one create');
  assert.equal(c3.stampWrites().length, 1, 'one stamp');
});

test('retargeted: the Bundle goes to its cluster\'s Fleet workspace and the old one is removed; with Fleet\'s clusters unreadable nothing is written and it is tried again', async() => {
  const c = fakeCluster();
  const r = renderer(c);
  const preview = anInstallation('preview-x', { app: 'rancher-share', labels: { [WS]: 'preview-x' } });

  c.apps.set('rancher-share', clone(SHARE));
  c.add(preview);
  await r.wsRenderBundle('preview-x', { why: 'setup', force: true });
  assert.ok(bundleAt(c, 'fleet-local', 'preview-x'));
  await settled(r);
  c.log.length = 0;
  c.fleetDenied = true;
  c.change('preview-x', (i) => {
    i.spec.targets = [{ clusterName: 'alpha' }];
  });
  await sleep(150);
  assert.deepEqual(c.writes(), [], 'no guess at the workspace, and the one that works is not pruned');
  assert.ok(bundleAt(c, 'fleet-local', 'preview-x'));
  assert.equal(r.renderReport().counts.failed, 1);
  c.fleetDenied = false;
  await settled(r, 500);
  assert.deepEqual(c.bundleWrites(), [
    'POST /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-default/bundles',
    'DELETE /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles/apps-plus-preview-x',
  ]);
  assert.ok(bundleAt(c, 'fleet-default', 'preview-x'));
  assert.equal(bundleAt(c, 'fleet-local', 'preview-x'), undefined);
});

test('held back: an Installation whose App asks for a value it lacks is not rendered, and not asked again until it changes; only the lease holder renders', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('needy', anApp('needy', 'v: ${need}', { need: '' }));
  c.add(anInstallation('lte-needy', { app: 'needy' }));
  r.rendersSoon();
  await sleep(250);
  assert.deepEqual(c.writes(), []);
  assert.equal(r.renderReport().counts.held, 1);
  c.log.length = 0;
  r.rendersSoon();
  await sleep(150);
  assert.deepEqual(c.log, [], 'held until it changes');
  c.change('lte-needy', (i) => {
    i.spec.values = { need: 'given' };
  });
  await settled(r);
  assert.deepEqual(c.bundleWrites(), ['POST /apis/fleet.cattle.io/v1alpha1/namespaces/fleet-local/bundles']);
  await assert.rejects(r.wsRenderBundle('lte-gone', { why: 'setup' }), /has no Installation any more/);
  // Not the holder: nothing at all.
  const c2 = fakeCluster();
  const r2 = renderer(c2, { holder: false });

  c2.apps.set('lte-workspace', clone(LTE));
  c2.add(anInstallation('lte-x'));
  r2.rendersSoon();
  await sleep(150);
  assert.deepEqual(c2.log, []);
});

test('the wiring: Installation and App events and the lease ask for the check; the setup renders through it; the old early return is gone; the ClusterRole may do what it does', () => {
  assert.match(fnOf(server, 'function instanceChanged(type, inst, prev) {'), /^function instanceChanged\(type, inst, prev\) \{\n\s+\/\/[^\n]*\n\s+rendersSoon\(\);/);
  const watching = fnOf(server, 'function watchKubernetes() {');

  assert.match(watching, /kube\.add\('apps', \{ path: APPS, onChange: \(\) => rendersSoon\(\) \}\);/);
  // Taking the lease asks for it: since step 12 in holderTook, which the Lease's keeper calls.
  assert.match(fnOf(server, 'function holderTook() {'), /listingTick\(\)[^\n]*\n[^\n]*\n\s+rendersSoon\(\);/);
  assert.match(server, /async bundle\(record\) \{\n\s+await wsRenderBundle\(record\.name, \{ why: 'setup', force: true \}\);\n\s+\},/);
  assert.doesNotMatch(server, /if \(held\) \{\n\s+return;\n\s+\}\n\s+const app = await k8s\(`\$\{ APPS \}/, 'a render no longer stops at a Bundle that exists');
  assert.equal((server.match(/wsRenderBundle\(/g) || []).length, 3, 'defined, the setup\'s and the check\'s');
  const api = read('api.ts');

  assert.match(api, /apiGroups: \['appsplus\.io'\], resources: \['apps'\], verbs: \['get', 'list', 'watch'\]/);
  assert.match(api, /apiGroups: \['fleet\.cattle\.io'\], resources: \['clusters'\], verbs: \['get', 'list'\]/);
  // Renders are on /system/calls, counted since the start so one can be counted exactly.
  // Step 12 put the lease's and the forwarded writes' counters after it.
  // Step 14 put the number-only review routes' callers after those, and step 17 its backfill's record.
  assert.match(server, /informer: kube\.report\(\), renders: renderReport\(\)(, lease: holderLease\.report\(\), forwarded: writeForwards\.report\(\))?(, reviewAliases: reviewAliasReport\(\))?(, identity: identityBackfillReport\(\))?(, guard: routeGuard\.report\(\))? \};/);
});

// ── The token claim ─────────────────────────────────────────────────────────────────────────────

function waitingSetup(name = 'lte-tok') {
  const record = newSetup({ repo: 'rancher/dashboard', app: 'lte-workspace' }, { name, created: true, now: 1_000 });

  setupFailed(record, 'No Rancher token works here', 2_000, { needs: 'rancher-token' });

  return record;
}

test('the claim: exactly one of several claimants wins, the winner asking again is told it holds it and nothing moves, and a claim lapses if its holder goes away', () => {
  const record = waitingSetup();
  const answers = ['tab-aaaaaa', 'tab-bbbbbb', 'tab-cccccc'].map((by) => setupTokenClaim(record, by, 10_000));

  assert.deepEqual(answers.map((a) => a.claimed), [true, false, false]);
  assert.deepEqual(answers.map((a) => a.changed), [true, false, false]);
  assert.equal(answers[1].retryInMs, SETUP_TOKEN_CLAIM_MS);
  assert.equal(answers[1].why, 'another dashboard is minting it');
  assert.deepEqual({ by: record.claimedBy, at: record.claimedAt }, { by: 'tab-aaaaaa', at: 10_000 });
  // The winner again, later: still its, no change, the claim not extended.
  assert.deepEqual(setupTokenClaim(record, 'tab-aaaaaa', 40_000), { claimed: true, retryInMs: SETUP_TOKEN_CLAIM_MS - 30_000, changed: false });
  assert.equal(record.claimedAt, 10_000);
  assert.equal(setupTokenClaim(record, 'tab-bbbbbb', 69_999).claimed, false, 'not a moment early');
  // Its holder went away: the claim lapses and the next claimant has it.
  assert.deepEqual(setupTokenClaim(record, 'tab-bbbbbb', 70_000), { claimed: true, retryInMs: SETUP_TOKEN_CLAIM_MS, changed: true });
  assert.equal(setupTokenClaim(record, 'tab-aaaaaa', 70_001).claimed, false);
  // Nothing to claim when it is not waiting on a token, or there is no setup.
  assert.deepEqual(setupTokenClaim(null, 'tab-aaaaaa', 1), { claimed: false, retryInMs: 0, why: 'there is no setup', changed: false });
  const working = newSetup({}, { name: 'x', created: true, now: 1 });

  assert.equal(setupTokenClaim(working, 'tab-aaaaaa', 2).claimed, false);
  assert.equal(working.claimedBy, undefined);
  assert.ok(SETUP_CLAIMANT.test('tab-k3j2h1g0lzx8'));
  for (const bad of ['', 'tab', 'tab with spaces', 'x'.repeat(81), 'tab/../x']) {
    assert.ok(!SETUP_CLAIMANT.test(bad), bad);
  }
});

test('the claim belongs to the wait: the token arriving, a retry, a step finishing or another failure lets it go; waiting again for a token keeps it', () => {
  for (const [what, end] of [
    ['a token arrives (or Retry)', (r) => setupResumed(r, 20_000)],
    ['the step finishes', (r) => setupAdvance(r, r.step, 20_000)],
    ['another failure', (r) => setupFailed(r, 'the pod went', 20_000)],
  ]) {
    const record = waitingSetup();

    setupTokenClaim(record, 'tab-aaaaaa', 10_000);
    end(record);
    assert.equal(record.claimedBy, undefined, what);
    assert.equal(record.claimedAt, undefined, what);
  }
  const record = waitingSetup();

  setupTokenClaim(record, 'tab-aaaaaa', 10_000);
  // The runner's retry while it waits: the same wait.
  setupFailed(record, 'No Rancher token works here', 15_000, { needs: 'rancher-token' });
  assert.equal(record.claimedBy, 'tab-aaaaaa');
  // A later wait starts unclaimed, within the old claim's minute.
  setupResumed(record, 16_000);
  setupFailed(record, 'No Rancher token works here', 17_000, { needs: 'rancher-token' });
  assert.equal(setupTokenClaim(record, 'tab-bbbbbb', 18_000).claimed, true);
  setupClaimLet(record);
  assert.deepEqual([record.claimedBy, record.claimedAt], [undefined, undefined]);
});

/** server.mjs's claim route and presence route, built from the source over stand-ins. */
function routes() {
  const claimAt = server.indexOf("rancher-token\\/claim$/, async(m, url, body, req) => {");
  const claimEnd = server.indexOf("\n  }, 'p:ws1'],\n  // A page is showing this workspace", claimAt);
  const presenceAt = server.indexOf('presence$/, async(m) => {');
  const presenceEnd = server.indexOf("\n  }, 'p:ws1'],\n  // Prepare a workspace", presenceAt);

  assert.ok(claimAt > 0 && claimEnd > claimAt && presenceAt > 0 && presenceEnd > presenceAt, 'the routes are where they were');
  const it = {
    records: new Map(), saved: [], loads: 0, viewed: new Map(), inside: false,
  };
  const deps = {
    callerOf:      async() => (it.inside ? { workspace: 'lte-other' } : { workspace: '' }),
    failure:       (status, message) => Object.assign(new Error(message), { status }),
    SETUP_CLAIMANT,
    setupTokenClaim,
    wsSetupLoad:   () => it.loads++,
    wsSetup:       { records: it.records },
    wsSetupSave:   (record) => it.saved.push({ ...record }),
    wsIdle:        { viewed: it.viewed },
    IDLE_VIEW_MS,
    // Onboarding P3 (criterion 22): the claim is the workspace's own person's. Here every tab is that person's.
    k8s:           async() => ({ metadata: { labels: { 'dev.rancher.io/owner': 'local---user-aaaaa' } } }),
    INSTANCES:     '/apis/appsplus.io/v1alpha1/appinstances',
    secretOwnerOf: async() => it.caller ?? 'local---user-aaaaa',
    wsTokenOwnerMayHand,
  };
  const names = Object.keys(deps);
  const handler = (text) => new Function(...names, `return ${ text }\n  }`)(...names.map((n) => deps[n]));

  return {
    it,
    claim:    handler(server.slice(claimAt + "rancher-token\\/claim$/, ".length, claimEnd)),
    presence: handler(server.slice(presenceAt + 'presence$/, '.length, presenceEnd)),
  };
}

test('the claim route: of five tabs asking at once exactly one is told to mint, and the claim is kept once; inside a workspace or without a name it is refused', async() => {
  const { it, claim } = routes();

  it.records.set('lte-tok', waitingSetup());
  const answers = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((t) => claim(['', 'lte-tok'], null, { by: `tab-${ t.repeat(6) }` }, {})));

  assert.equal(answers.filter((a) => a.claimed).length, 1);
  assert.deepEqual(answers.map((a) => a.name), Array(5).fill('lte-tok'));
  assert.ok(answers.every((a) => !('changed' in a)));
  assert.equal(it.saved.length, 1, 'the new claim kept on the shared disk, once');
  assert.equal(it.loads, 5, 'another process\'s claim read first');
  const winner = answers.find((a) => a.claimed);

  assert.equal(winner.retryInMs, SETUP_TOKEN_CLAIM_MS);
  // Multi-user P1.6a: the answer names whose workspace it is, so the page mints that person's token.
  assert.deepEqual(await claim(['', 'lte-none'], null, { by: 'tab-zzzzzz' }, {}), {
    name: 'lte-none', claimed: false, retryInMs: 0, why: 'there is no setup', owner: 'local---user-aaaaa',
  });
  await assert.rejects(claim(['', 'lte-tok'], null, {}, {}), (e) => e.status === 400);
  // Somebody else's tab never mints for this workspace: it loses the claim, and nothing is kept.
  it.caller = 'local---user-bbbbb';
  const theirs = await claim(['', 'lte-tok'], null, { by: 'tab-yyyyyy' }, {});

  assert.deepEqual([theirs.claimed, theirs.why], [false, 'Only the person whose workspace it is mints its Rancher token.']);
  assert.equal(it.saved.length, 1);
  it.caller = undefined;
  it.inside = true;
  await assert.rejects(claim(['', 'lte-tok'], null, { by: 'tab-zzzzzz' }, {}), (e) => e.status === 403);
});

/**
 * workspace-service.ts's handRancherToken, run for real (type stripping), once per tab: each tab its
 * own module, as each tab is its own page. They share one dev-api, whose claim route is the real
 * setupTokenClaim over one waiting setup, and count what each mints.
 */
async function tabs(count, { claimRoute = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-tabs-'));
  const ws = read('workspace-service.ts');
  const from = ws.indexOf("/** This page's name for itself when it claims a token's mint");
  const body = ws.slice(from, ws.indexOf('\n}\n', ws.indexOf('export async function handRancherToken(')) + 3);
  const file = path.join(dir, 'hand.ts');

  fs.writeFileSync(file, `
type Json = any;
const rig = (globalThis as any).tokenRig;
const tab = Number(new URL(import.meta.url).searchParams.get('tab'));
const call = (p: string, init: Json) => rig.call(tab, p, init);
const devFetch = (p: string, init: Json) => rig.mint(tab, p, init);
${ body }
export const tabName = TAB;`);
  const rig = {
    record: waitingSetup('lte-tok'), mints: [], handed: [], claims: [], hang: new Set(), failMint: new Set(),
    async call(tab, p, init) {
      await null;
      if (p.endsWith('/rancher-token/claim')) {
        if (!claimRoute) {
          throw Object.assign(new Error('Not found'), { status: 404 });
        }
        const { changed, ...answer } = setupTokenClaim(rig.record, JSON.parse(init.body).by, Date.now());

        rig.claims.push([tab, answer.claimed]);

        return answer;
      }
      if (p.endsWith('/rancher-token')) {
        rig.handed.push([tab, JSON.parse(init.body).token]);
        setupResumed(rig.record, Date.now());

        return { taken: true };
      }
      throw new Error(`unexpected ${ p }`);
    },
    async mint(tab, p) {
      assert.equal(p, '/v3/tokens');
      rig.mints.push(tab);
      if (rig.hang.has(tab)) {
        return new Promise(() => {});
      }
      await null;

      return rig.failMint.has(tab) ? null : { token: `token-${ tab }:secret` };
    },
  };

  globalThis.tokenRig = rig;
  const mods = [];

  for (let i = 0; i < count; i++) {
    mods.push(await import(`${ pathToFileURL(file).href }?tab=${ i }`));
  }
  fs.rmSync(dir, { recursive: true, force: true });

  return { rig, mods };
}

test('three tabs hear one wait: exactly one claims it and mints one Rancher token, handed over once; the others mint nothing, then or later', async() => {
  const { rig, mods } = await tabs(3);

  assert.equal(new Set(mods.map((m) => m.tabName)).size, 3, 'each tab names itself');
  const handed = await Promise.all(mods.map((m) => m.handRancherToken('lte-tok')));

  assert.equal(handed.filter(Boolean).length, 1);
  assert.equal(rig.mints.length, 1, 'one /v3/tokens');
  assert.equal(rig.handed.length, 1);
  assert.equal(rig.claims.filter(([, won]) => won).length, 1);
  assert.equal(rig.record.state, 'working', 'the setup goes on');
  // Every later push of the setup, in every tab: nothing more is minted.
  for (let i = 0; i < 3; i++) {
    await Promise.all(mods.map((m) => m.handRancherToken('lte-tok')));
  }
  assert.equal(rig.mints.length, 1);
});

test('a winner that goes away mid-mint holds the wait for a minute, then another tab mints; a dev-api from before the claim leaves each tab minting as before', async() => {
  const realNow = Date.now;
  let skew = 0;

  Date.now = () => realNow() + skew;
  try {
    const { rig, mods } = await tabs(3);

    rig.hang.add(0);
    const first = mods[0].handRancherToken('lte-tok');

    await sleep(5);
    await Promise.all([mods[1].handRancherToken('lte-tok'), mods[2].handRancherToken('lte-tok')]);
    assert.deepEqual(rig.mints, [0], 'only the claimant tried');
    assert.equal(rig.handed.length, 0);
    // A push half a minute on: the claim still stands, so nobody else mints.
    skew = 30_000;
    await Promise.all([mods[1].handRancherToken('lte-tok'), mods[2].handRancherToken('lte-tok')]);
    assert.deepEqual(rig.mints, [0]);
    // Past the claim's minute: the next tab to hear the wait takes it.
    skew = SETUP_TOKEN_CLAIM_MS + 2_000;
    await Promise.all([mods[1].handRancherToken('lte-tok'), mods[2].handRancherToken('lte-tok')]);
    assert.equal(rig.mints.length, 2);
    assert.equal(rig.handed.length, 1, 'one token handed over');
    assert.equal(rig.record.state, 'working');
    void first;

    // An older dev-api: no claim route (404), so each tab mints as every tab did before step 11.
    const old = await tabs(2, { claimRoute: false });

    await Promise.all(old.mods.map((m) => m.handRancherToken('lte-tok')));
    assert.equal(old.rig.mints.length, 2);
  } finally {
    Date.now = realNow;
  }
});

// ── The page renders and releases only the Installations that provision a cluster ───────────────

/** apps.ts's reconcileUnrendered and releaseTerminating, run for real (type stripping) over a counted store. */
async function sweeps() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sweeps-'));
  const apps = read('apps.ts');
  const reconcile = apps.slice(apps.indexOf('export async function reconcileUnrendered('), apps.indexOf('\n}\n', apps.indexOf('function fingerprintOf(')) + 3);

  fs.writeFileSync(path.join(dir, 'sweeps.ts'), `
type Json = any;
type Store = any;
import { rendersInBrowser } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'render-core.mjs')).href) };
const APP_INSTANCE = 'appsplus.io.appinstance';
const APP = 'appsplus.io.app';
const LABEL_WORKSPACE = 'dev.rancher.io/workspace';
const DEFINITION_STAMP = 'dev.rancher.io/definition-by';
const RENDERED_FROM = 'dev.rancher.io/rendered-from';
const note = () => {};
// The entry gate's build channel (channel.ts): these sweeps run as a release runs them.
const CHANNEL = 'stable';
${ reconcile }
${ fnOf(apps, 'export async function releaseTerminating(') }`);
  const mod = await import(pathToFileURL(path.join(dir, 'sweeps.ts')).href);

  fs.rmSync(dir, { recursive: true, force: true });

  return mod;
}

function storeOf(instances, apps = [SINGLE, LTE]) {
  const it = { reads: [], calls: [] };
  const model = (inst, { bundle = true } = {}) => ({
    ...clone(inst),
    bundle,
    reconcile:        async() => it.calls.push(`reconcile ${ inst.metadata.name }`),
    save:             async() => it.calls.push(`save ${ inst.metadata.name }`),
    releaseWhenEmpty: async() => it.calls.push(`release ${ inst.metadata.name }`),
  });

  it.store = {
    dispatch: async(action, { type }) => {
      it.reads.push(type);

      return type === 'appsplus.io.appinstance' ? instances.map(([inst, opts]) => model(inst, opts)) : type === 'appsplus.io.app' ? apps.map(clone) : [];
    },
  };

  return it;
}

test('the page\'s sweeps render and release only the Ranchers: a workspace with no Bundle, a stale stamp or a delete in flight is left to dev-api', async() => {
  const { reconcileUnrendered, releaseTerminating } = await sweeps();
  const deleting = (inst) => ({ ...inst, metadata: { ...inst.metadata, deletionTimestamp: '2026-11-15T12:00:00Z' } });
  const stale = { [RENDERED_FROM]: '0.3.1|00000000' };
  const it = storeOf([
    [anInstallation('lte-unrendered'), { bundle: false }],
    [anInstallation('lte-stale', { annotations: stale })],
    [anInstallation('issue-1', { app: 'rancher-dev', annotations: stale })],
    [deleting(anInstallation('lte-going'))],
    [deleting(anInstallation('preview-going', { app: 'dashboard-preview' }))],
    [anInstallation('color', { app: 'rancher-single', provision: true, labels: { 'dev.rancher.io/kind': 'rancher' } }), { bundle: false }],
    [anInstallation('alpha', {
      app: 'rancher-single', provision: true, labels: { 'dev.rancher.io/kind': 'rancher' }, annotations: stale, values: { creator: 'octocat (github)' },
    })],
    // A Rancher from before its values named its creator and admins is left on the Bundle it has (instanceNeedsCreator).
    [anInstallation('beta', { app: 'rancher-single', provision: true, labels: { 'dev.rancher.io/kind': 'rancher' }, annotations: stale })],
    [deleting(anInstallation('old-rancher', { app: 'rancher-single', provision: true, labels: { 'dev.rancher.io/kind': 'rancher' } }))],
  ]);

  await reconcileUnrendered(it.store);
  await releaseTerminating(it.store);
  assert.deepEqual(it.calls, ['reconcile color', 'save color', 'reconcile alpha', 'save alpha', 'release old-rancher']);
  // With no Rancher at all, the sweeps read the Installations and nothing else.
  const quiet = storeOf([[anInstallation('lte-a'), { bundle: false }], [deleting(anInstallation('lte-b'))]]);

  await reconcileUnrendered(quiet.store);
  await releaseTerminating(quiet.store);
  assert.deepEqual(quiet.calls, []);
  assert.deepEqual(quiet.reads, ['appsplus.io.appinstance', 'appsplus.io.appinstance'], 'no Apps or Bundles read for nothing');
});

test('static: every place the page renders or releases an Installation is limited to the ones that provision a cluster, or is a person\'s own save', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'dev-api', 'ext-api', 'ui-aggregator-api', 'agent-seed', 'seed', 'dist', 'builder', 'assets', 'l10n'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|vue|js|mjs)$/.test(entry.name) && !entry.name.includes('.generated.')) {
        files.push(rel);
      }
    }
  };

  walk('.');
  // The function a line is in, as the C4 test names it.
  const ENCLOSING = [/^(?:export )?(?:async )?function\*? (\w+)/, /^\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/, /^\s*(\w+):\s*(?:async\s*)?\(/, /^(?:export )?const (\w+) = (?:async\s*)?\(/];
  const NOT_A_NAME = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return']);
  const enclosing = (lines, i) => {
    for (let j = i; j >= 0; j--) {
      for (const pattern of ENCLOSING) {
        const m = pattern.exec(lines[j]);

        if (m && !NOT_A_NAME.has(m[1])) {
          return m[1];
        }
      }
    }

    return '';
  };
  const sites = [];

  for (const file of files) {
    const lines = read(file).split('\n');

    lines.forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) {
        return;
      }
      for (const m of line.matchAll(/\.(reconcile|releaseWhenEmpty|syncBundle|redeployInstances)\(\)/g)) {
        sites.push(`${ file.replace(/^\.\//, '') }:${ enclosing(lines, i) }:${ m[1] }`);
      }
    });
  }
  assert.deepEqual([...new Set(sites)].sort(), [
    // The Rancher sweep, limited by rendersInBrowser (above, run for real).
    'apps.ts:reconcileUnrendered:reconcile', 'apps.ts:releaseTerminating:releaseWhenEmpty', 'apps.ts:rerenderIfStale:reconcile',
    // The Apps list's release, limited below.
    'list/appsplus.io.app.vue:releaseTerminating:releaseWhenEmpty',
    // An App's save: its Installations that provision a cluster, limited below.
    'models/appsplus.io.app.js:redeployInstances:reconcile', 'models/appsplus.io.app.js:save:redeployInstances',
    // A new Rancher's first render, once its values Secret is written (multi-user P1.7): a person's action.
    'ranchers.ts:createRancherInstance:reconcile',
    // The Installation model itself: its own save and Redeploy, a person's action on one Installation.
    'models/appsplus.io.appinstance.js:reconcile:syncBundle', 'models/appsplus.io.appinstance.js:redeploy:reconcile', 'models/appsplus.io.appinstance.js:save:reconcile',
  ].sort());
  assert.match(read('list/appsplus.io.app.vue'), /this\.instances\.filter\(\(row\) => row\.isTerminating && rendersInBrowser\(row\)\)/);
  assert.match(read('models/appsplus.io.app.js'), /instances\.filter\(\(instance\) => instance\.spec\?\.app === this\.metadata\?\.name && rendersInBrowser\(instance\)\)/);
  // A preview's delete waits for dev-api's release and does not release it itself.
  const del = fnOf(read('apps.ts'), 'export async function deleteWorkspaceInstance(');

  assert.doesNotMatch(del, /\.releaseWhenEmpty\(/);
  assert.match(del, /management\/find/);
  // Nothing in the page renders a Bundle on its own: only the Installation model writes one.
  for (const file of files.filter((f) => !f.includes('models/appsplus.io.appinstance.js'))) {
    assert.doesNotMatch(read(file), /fleet\.cattle\.io\.bundle'?, *\.\.\.|writeBundle\(/, file);
  }
});

// ── autoStopIdle's replacement ──────────────────────────────────────────────────────────────────

test('idle stop, decided once: a workspace from before leasing whose agent has been idle 45 minutes, with no page showing it, is stopped once; nothing else is', () => {
  const row = (name, extra = {}) => ({
    name, state: 'running', replicas: 1, cluster: 'local', ...extra,
  });
  const clocks = () => ({ since: new Map(), viewed: new Map(), stopping: new Set() });
  const rows = [row('issue-1'), row('lte-pr-2'), row('preview-issue-1', { preview: true }), row('issue-3', { cluster: 'c-m-1' }), row('issue-4', { state: 'stopped', replicas: 0 }), row('issue-5'), row('issue-6'), row('issue-7')];
  const agents = { 'issue-5': 'working', 'issue-6': 'input', 'issue-7': 'idle' };
  const c = clocks();

  assert.deepEqual(idleStops(rows, agents, { now: 0, ...c }), []);
  assert.deepEqual([...c.since.keys()].sort(), ['issue-1', 'issue-7'], 'the clock starts on the first idle sight, for candidates only');
  assert.deepEqual(idleStops(rows, agents, { now: IDLE_STOP_MS - 1, ...c }), []);
  assert.deepEqual(idleStops(rows, agents, { now: IDLE_STOP_MS, ...c }), ['issue-1', 'issue-7']);
  assert.deepEqual([...c.since.keys()], [], 'and its clock with it');
  // Busy again, or shown: its clock starts over.
  const d = clocks();

  idleStops([row('issue-1')], {}, { now: 0, ...d });
  idleStops([row('issue-1')], { 'issue-1': 'working' }, { now: 10, ...d });
  assert.equal(d.since.has('issue-1'), false);
  idleStops([row('issue-1')], {}, { now: 20, ...d });
  d.viewed.set('issue-1', IDLE_STOP_MS);
  assert.deepEqual(idleStops([row('issue-1')], {}, { now: IDLE_STOP_MS + 20, ...d }), [], 'a page said it is showing it');
  assert.equal(d.since.has('issue-1'), false);
  // The word lapses after IDLE_VIEW_MS, and the clock runs again from there.
  assert.deepEqual(idleStops([row('issue-1')], {}, { now: IDLE_STOP_MS + IDLE_VIEW_MS, ...d }), []);
  assert.deepEqual(idleStops([row('issue-1')], {}, { now: 2 * IDLE_STOP_MS + IDLE_VIEW_MS, ...d }), ['issue-1']);
  // One already being stopped is not asked again; one gone from the list forgets its clock.
  const e = clocks();

  idleStops([row('issue-1'), row('issue-2')], {}, { now: 0, ...e });
  e.stopping.add('issue-1');
  assert.deepEqual(idleStops([row('issue-1')], {}, { now: IDLE_STOP_MS, ...e }), []);
  assert.deepEqual([...e.since.keys()], []);
  assert.equal(IDLE_STOP_MS, 45 * 60_000);
  assert.equal(IDLE_VIEW_MS, 12 * 60_000);
});

test('dev-api\'s idle clock: the lease holder\'s, blind is not idle, nothing read with only leased workspaces; a page\'s presence holds a workspace', async() => {
  const it = {
    holder: true, fresh: { watchedAt: 'x', stale: false, ok: true }, rows: [], agentReads: 0, stopped: [], now: 1_000_000,
  };
  const code = `${ server.slice(server.indexOf('const wsIdle = {'), server.indexOf('\n}\n', server.indexOf('async function idleStopTick() {')) + 2) }\nreturn { wsIdle, idleStopTick };`;
  const deps = {
    auto:             { get holder() { return it.holder; } },
    Date:             { now: () => it.now },
    registrarAnswer:  async() => ({ workspaces: it.rows }),
    freshness:        () => it.fresh,
    agentsByWorkspace: async() => {
      it.agentReads++;

      return {};
    },
    workspaceRunning: async(name, running) => it.stopped.push([name, running]),
    // Step 17: leased is what a row's identity says; these rows carry none, so their names are read.
    identityOf,
    idleStops,
    IDLE_STOP_MS,
    IDLE_VIEW_MS,
    console:          { log: () => {}, error: () => {} },
  };
  const names = Object.keys(deps);
  const { wsIdle, idleStopTick } = new Function(...names, code)(...names.map((n) => deps[n]));
  const running = (name) => ({ name, state: 'running', replicas: 1, cluster: 'local' });

  it.rows = [running('lte-a'), running('lte-b')];
  await idleStopTick();
  assert.equal(it.agentReads, 0, 'only leased workspaces: nothing read');
  it.rows = [running('lte-a'), running('issue-1')];
  for (const fresh of [{ watchedAt: '', stale: false, ok: true }, { watchedAt: 'x', stale: true, ok: true }, { watchedAt: 'x', stale: false, ok: false }]) {
    it.fresh = fresh;
    await idleStopTick();
  }
  assert.equal(it.agentReads, 0, 'a listing not yet run, stopped or failing is not read as idle');
  it.fresh = { watchedAt: 'x', stale: false, ok: true };
  await idleStopTick();
  it.now += IDLE_STOP_MS;
  await idleStopTick();
  await sleep(5);
  assert.deepEqual(it.stopped, [['issue-1', false]], 'stopped once, through the same stop as a page\'s');
  // A page saying it shows one holds it.
  it.stopped.length = 0;
  wsIdle.viewed.set('issue-1', it.now);
  it.now += IDLE_STOP_MS;
  await idleStopTick();
  assert.deepEqual(it.stopped, []);
  // Not the holder: nothing.
  it.holder = false;
  it.now += 10 * IDLE_STOP_MS;
  await idleStopTick();
  assert.deepEqual(it.stopped, []);
});

test('the presence route takes a page\'s word; the workspace page says it for a workspace from before leasing, now and every five minutes while shown; the sidebar stops nothing', async() => {
  const { it, presence } = routes();
  const before = Date.now();
  const answer = await presence(['', 'issue-1']);

  assert.deepEqual(answer, { name: 'issue-1', forMs: IDLE_VIEW_MS });
  assert.ok(it.viewed.get('issue-1') >= before);
  // The page.
  const detail = read('pages/WorkspaceDetail.vue');

  assert.match(detail, /const SHOWING_MS = 5 \* 60_000;/);
  // Since step 17 once the workspace is read and its identity says it is not leased, not by its name.
  assert.match(detail, /fromBeforeLeasing\(\) \{\n\s+return !!this\.workspace && !identityOf\(this\.workspace\)\.leased;/);
  // ── workspace design (2026-11-27) ── said from a person's visit (visit-gate.mjs), then every five minutes.
  assert.match(detail, /fromBeforeLeasing: \{\n\s+handler\(legacy\) \{\n\s+if \(legacy && !this\.stopShowing && !this\.gone\) \{\n\s+const showing = \(\) => sayShowing\(this\.wsName\)\.catch\(\(\) => \{\}\);\n[\s\S]{0,300}this\.stopShowingWait = pageVisit\(\)\.onVisit\(\(\) => \{\n\s+if \(!this\.gone\) \{\n\s+showing\(\);\n\s+this\.stopShowing = everyWhileShown\(showing, SHOWING_MS\);/);
  assert.match(detail, /this\.stopShowing\?\.\(\);/);
  assert.doesNotMatch(detail, /setViewing/);
  const ws = read('workspace-service.ts');

  assert.match(fnOf(ws, 'export async function sayShowing('), /call\(`\/workspaces\/\$\{ encodeURIComponent\(name\) \}\/presence`, \{ method: 'POST', body: '\{\}' \}\)/);
  // The tab's own idle stop is gone, with its clocks and its storage.
  const statuses = read('workspace-status.ts');

  for (const gone of ['autoStopIdle', 'setViewing', 'IDLE_STOP_MS', 'dev-extension.idle-since', 'agentsCurrent']) {
    assert.ok(!statuses.includes(gone), gone);
  }
  const sidebar = read('components/DevSidebar.vue');

  assert.doesNotMatch(sidebar, /autoStopIdle/);
  assert.match(sidebar, /handRancherToken\(setup\.name\)/, 'the sidebar still hands tokens over, through the claim');
  // The idle clock runs once a minute at listen.
  assert.match(server.slice(server.indexOf('server.listen(PORT')), /setInterval\(\(\) => idleStopTick\(\)\.catch\([^\n]*\), 60_000\);/);
});

// ── The aggregator, and sizes ───────────────────────────────────────────────────────────────────

test('the aggregator forwards the claim and the presence, and nothing that only looks like them', () => {
  assert.ok(uiAggDevApiAllowed('POST', '/workspaces/lte-x/rancher-token/claim'));
  assert.ok(uiAggDevApiAllowed('POST', '/workspaces/issue-18062/presence'));
  assert.ok(uiAggDevApiAllowed('POST', '/workspaces/lte-x/rancher-token'), 'the hand-over still');
  for (const [method, route] of [['PUT', '/workspaces/lte-x/rancher-token/claim'], ['POST', '/workspaces/lte-x/rancher-token/claim/x'], ['POST', '/workspaces/lte-x/rancher-token/claims'], ['POST', '/workspaces/lte-x/claim'], ['GET', '/workspaces/lte-x/presence'], ['POST', '/workspaces/lte-x/presence/x'], ['DELETE', '/workspaces/lte-x/presence']]) {
    assert.ok(!uiAggDevApiAllowed(method, route), `${ method } ${ route }`);
  }
});

test('the size budgets hold: dev-api as sent, grown by step 11\'s pieces; the aggregator by its one allowlist entry', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const agg = JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length;

  assert.ok(agg - MU_P1.aggregator < 92_000, `ui-aggregator-api is ${ agg } bytes as the PUT carries it`);
  // Step 14's keyed review paths and submit are measured out (STEP14_AGGREGATOR).
  assert.ok(agg - STEP14_AGGREGATOR - AFTER_P5B_AGGREGATOR - 91_340 <= 40, `step 11 adds ${ agg - STEP14_AGGREGATOR - AFTER_P5B_AGGREGATOR - 91_340 } bytes to the aggregator: two alternatives in one allowlist entry`);
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  const devSource = devApiSource();
  const share = step11Share(devSource);

  // About 20,800 since multi-user P1.7 and P1.9a (2026-12-09): the renderer reads an Installation's values Secret,
  // waits for one not written yet, and asks the tree-links gate before a write would restart a workspace pod. Those
  // bytes are also in mu-p1-sizes' p1-7.mjs and p1-9a.mjs. Its line moved to 22,000.
  assert.ok(share > 12_000 && share < 22_000, `step 11's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - STEP11_SCATTERED - step12Share(devSource) - STEP12_SCATTERED - step13Share(devSource) - STEP13_SCATTERED - step14Share(devSource) - STEP14_SCATTERED - step17Share(devSource) - STEP17_SCATTERED - step21Share(devSource) - STEP21_SCATTERED - livedevP0bShare(devSource) - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= STEP10_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it step 11's`);
  for (const name of ['function renderFingerprint(', 'function wsRenderBundle(', 'const renderCheck = singleFlight(', 'function idleStops(', 'async function idleStopTick(', 'function setupTokenClaim(']) {
    assert.ok(devSource.includes(name), name);
  }
});
