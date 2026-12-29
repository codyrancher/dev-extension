// Multi-user P1.7 (S14), dev-api's half, and P1.9a's gate in the renderer: an Installation that names its values
// Secret renders from that Secret, waits for it while it is not written, and renders again when it changes (read as
// metadata by one GET, never watched or held); a render
// that would restart a workspace pod asks the tree-links gate first and writes nothing anywhere while it says wait;
// and the values migration is the runner's. wsRenderBundle and the render check run here from server.mjs's source
// over a fake apiserver, as tests/refactor-step11.test.mjs runs them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  rendersInBrowser, RENDERED_FROM, RENDERED_INPUTS, RENDER_DEFINITION_STAMP, renderMissingValues,
  renderValuesSecretName, renderSecretValues, renderValuesHold, RENDER_VALUES_NAMESPACE,
} from '../render-core.mjs';
import {
  renderFingerprint, renderWanted, renderCandidates, renderLeft, renderSame, renderOwned, renderBundleBody, renderDue, renderRollGate,
} from '../dev-api/render-bundles.mjs';
import {
  newSetup, addConversation, setupRequest, setupToStart, setupToConfirm, setupAdvance, setupFailed, setupDue, setupNoted, SETUP_STEPS,
} from '../dev-api/workspace-setup.mjs';
import { openCapacity } from './capacity-open.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '..', 'dev-api', 'server.mjs'), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (o) => JSON.parse(JSON.stringify(o));
const fail = (status, message) => Promise.reject(Object.assign(new Error(message), { status }));
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const APPS = '/apis/appsplus.io/v1alpha1/apps';
const FLEET_CLUSTERS = '/apis/fleet.cattle.io/v1alpha1/clusters';
const META = 'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1';
const SECRETS = `/api/v1/namespaces/${ RENDER_VALUES_NAMESPACE }/secrets/`;

/** An apiserver with Installations, Apps, values Secrets and Bundles; every call logged, a Secret's GET as asked. */
function fakeCluster() {
  const c = {
    instances: new Map(), apps: new Map(), secrets: new Map(), bundles: new Map(), log: [], rv: 10,
  };

  c.k8s = async(p, init = {}) => {
    const method = init.method || 'GET';

    c.log.push(`${ method } ${ p }${ init.headers?.accept === META ? ' (metadata)' : '' }`);
    if (p === FLEET_CLUSTERS) {
      return { items: [] };
    }
    if (p.startsWith(SECRETS)) {
      const held = c.secrets.get(p.slice(SECRETS.length));

      if (!held) {
        return fail(404, 'no secret');
      }

      return init.headers?.accept === META ? { metadata: clone(held.metadata) } : clone(held);
    }
    if (p.startsWith(`${ INSTANCES }/`)) {
      const held = c.instances.get(p.slice(INSTANCES.length + 1));

      if (!held) {
        return fail(404, 'no installation');
      }
      if (method === 'PATCH') {
        held.metadata.annotations = { ...(held.metadata.annotations || {}), ...JSON.parse(init.body).metadata.annotations };
        held.metadata.resourceVersion = String(++c.rv);
      }

      return clone(held);
    }
    if (p.startsWith(`${ APPS }/`)) {
      return c.apps.has(p.slice(APPS.length + 1)) ? clone(c.apps.get(p.slice(APPS.length + 1))) : fail(404, 'no app');
    }
    const bundle = /^\/apis\/fleet\.cattle\.io\/v1alpha1\/namespaces\/([^/]+)\/bundles(?:\/(.+))?$/.exec(p);

    if (bundle) {
      const [, ns, name] = bundle;

      if (method === 'POST') {
        const body = JSON.parse(init.body);

        c.bundles.set(`${ ns }/${ body.metadata.name }`, { ...body, metadata: { ...body.metadata, resourceVersion: String(++c.rv) } });

        return body;
      }
      const held = c.bundles.get(`${ ns }/${ name }`);

      if (!held) {
        return fail(404, 'no bundle');
      }
      if (method === 'PUT') {
        c.bundles.set(`${ ns }/${ name }`, { ...JSON.parse(init.body), metadata: { ...held.metadata, resourceVersion: String(++c.rv) } });

        return {};
      }
      if (method === 'DELETE') {
        c.bundles.delete(`${ ns }/${ name }`);

        return {};
      }

      return clone(held);
    }

    return fail(404, `nothing at ${ p }`);
  };
  c.writes = () => c.log.filter((l) => !l.startsWith('GET '));
  c.secret = (name, values, uid = `uid-${ name }`) => {
    c.secrets.set(name, {
      metadata: {
        name, namespace: RENDER_VALUES_NAMESPACE, uid, resourceVersion: String(++c.rv), labels: { 'dev.rancher.io/kind': 'values' },
      },
      data: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, b64(v)])),
    });
  };

  return c;
}

function fnOf(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, head);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** The renderer from server.mjs's source, its waits shortened as step 11's tests shorten them. */
function renderer(c, { gate = null } = {}) {
  const startAt = server.indexOf('/** How long a changed Installation is left before it is rendered');
  const block = server.slice(startAt, server.indexOf('\n}\n', server.indexOf('function renderReport() {')) + 2);
  const code = `${ fnOf('function wsLocked(name, fn) {') }\n${ block
    .replace('const RENDER_SETTLE_MS = 5_000;', 'const RENDER_SETTLE_MS = 40;')
    .replace('const RENDER_RETRY_MS = 60_000;', 'const RENDER_RETRY_MS = 200;')
    .replace('.message || e)), 1_000);', '.message || e)), 10);') }\nreturn { wsRenderBundle, renderCheck, rendersSoon, renderReport, renderState, renderValuesMeta };`;
  const deps = {
    k8s:  c.k8s,
    kube: { list: (kind) => (kind === 'instances' ? [...c.instances.values()].map(clone) : kind === 'apps' ? [...c.apps.values()].map(clone) : null) },
    auto:             { holder: true },
    singleFlight:     (fn) => {
      let running = null;

      return () => {
        running = running || fn().finally(() => {
          running = null;
        });

        return running;
      };
    },
    informerSoon:     (fn, ms) => () => setTimeout(fn, ms),
    outboundCalls:    { count: () => {} },
    console:          { log: () => {}, error: () => {} },
    wsSetup:          { locks: new Map(), records: new Map() },
    INSTANCES,
    APPS,
    APPS_PLUS_PREFIX: 'apps-plus-',
    FLEET_CLUSTERS,
    finalFailure:     (message) => Object.assign(new Error(message), { final: true }),
    treeLinksGate:    gate,
    rendersInBrowser,
    RENDERED_FROM,
    RENDERED_INPUTS,
    RENDER_DEFINITION_STAMP,
    renderMissingValues,
    renderValuesSecretName,
    renderSecretValues,
    renderValuesHold,
    RENDER_VALUES_NAMESPACE,
    renderFingerprint,
    renderWanted,
    renderCandidates,
    renderLeft,
    renderSame,
    renderOwned,
    renderBundleBody,
    renderDue,
    renderRollGate,
  };
  const names = Object.keys(deps);

  return new Function(...names, code)(...names.map((n) => deps[n]));
}

const PREVIEW_APP = {
  metadata: { name: 'preview', annotations: {} },
  spec:     { values: { sourceToken: 'none' }, templates: [{ name: 'fetch.yaml', content: 'token: ${sourceToken}\nfrom: ${source}' }] },
};
const preview = (name, extra = {}) => ({
  metadata: {
    name, uid: `uid-${ name }`, resourceVersion: '1', annotations: { 'dev.rancher.io/values-secret': `dev-values-${ name }` },
  },
  spec: {
    app: 'preview', namespace: `dev-${ name }`, targets: [{ clusterName: 'local' }], values: { source: 'https://example.invalid/x', ...extra },
  },
});
const content = (c, name) => c.bundles.get(`fleet-local/apps-plus-${ name }`)?.spec?.resources?.[0]?.content;

test('an Installation naming its values Secret waits for it, writing and stamping nothing, then renders from it', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('preview', PREVIEW_APP);
  c.instances.set('preview-a', preview('preview-a'));

  assert.equal(await r.wsRenderBundle('preview-a', { why: 'changed' }), 'waiting');
  await assert.rejects(r.wsRenderBundle('preview-a', { why: 'setup', force: true }), /^Error: preview-a is not rendered yet: its values Secret dev-system\/dev-values-preview-a does not exist yet$/);
  assert.deepEqual(c.writes(), [], 'no Bundle with `Bearer none` in it, and no stamp');
  assert.equal(r.renderReport().counts.waiting, 2);

  c.secret('dev-values-preview-a', { sourceToken: 's3cret' });
  assert.equal(await r.wsRenderBundle('preview-a', { why: 'changed' }), 'wrote');
  assert.equal(content(c, 'preview-a'), 'token: s3cret\nfrom: https://example.invalid/x');
  const stamp = c.instances.get('preview-a').metadata.annotations[RENDERED_INPUTS];

  assert.equal(stamp, renderFingerprint(PREVIEW_APP, c.instances.get('preview-a'), c.secrets.get('dev-values-preview-a')));
  assert.ok(!stamp.includes('s3cret') && !JSON.stringify(c.instances.get('preview-a')).includes('s3cret'), 'the stamp says which Secret, never what is in it');
  assert.equal(await r.wsRenderBundle('preview-a', { why: 'changed' }), 'current');
});

test('the Secret wins over a copy left in spec.values, and an App value nobody gives is still held', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('preview', PREVIEW_APP);
  c.instances.set('preview-b', preview('preview-b', { sourceToken: 'old-copy' }));
  c.secret('dev-values-preview-b', { sourceToken: 'from-the-secret' });
  await r.wsRenderBundle('preview-b', { why: 'setup', force: true });
  assert.match(content(c, 'preview-b'), /^token: from-the-secret$/m);

  c.apps.set('needs', { metadata: { name: 'needs' }, spec: { values: { sourceToken: '', other: '' }, templates: [{ content: '${sourceToken} ${other}' }] } });
  c.instances.set('preview-c', { ...preview('preview-c'), spec: { ...preview('preview-c').spec, app: 'needs' } });
  c.secret('dev-values-preview-c', { sourceToken: 't' });
  await assert.rejects(r.wsRenderBundle('preview-c', { why: 'setup', force: true }), /its App asks for other, which neither the App, the Installation nor its values Secret gives/);
});

test('the render check: one Installation whose Secret cannot be read holds back no other, and is asked about again', async() => {
  const c = fakeCluster();
  const read = c.k8s;
  let down = true;

  c.k8s = async(p, init) => {
    if (down && p.endsWith('/dev-values-preview-e')) {
      throw Object.assign(new Error('503'), { status: 503 });
    }

    return read(p, init);
  };
  const r = renderer(c);

  c.apps.set('preview', PREVIEW_APP);
  for (const name of ['preview-e', 'preview-f']) {
    c.instances.set(name, preview(name));
    c.secret(`dev-values-${ name }`, { sourceToken: name });
  }
  await r.renderCheck();
  await sleep(150);
  assert.match(content(c, 'preview-f'), /^token: preview-f$/m);
  down = false;
  // With nothing else said to have moved.
  await sleep(500);
  assert.match(content(c, 'preview-e'), /^token: preview-e$/m);
});

test('the render check: a waiting Installation is asked again, and its Secret appearing or changing renders it at the next check', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.apps.set('preview', PREVIEW_APP);
  c.instances.set('preview-d', preview('preview-d'));
  await r.renderCheck();
  await sleep(80);
  await r.renderCheck();
  assert.equal(r.renderReport().counts.waiting, 1);
  assert.equal(r.renderReport().waiting.length, 1, 'kept, due again after the retry');
  assert.deepEqual(c.writes(), []);

  c.secret('dev-values-preview-d', { sourceToken: 'first' });
  r.rendersSoon();
  await sleep(150);
  await r.renderCheck();
  assert.match(content(c, 'preview-d'), /^token: first$/m);

  // A changed Secret is a new resourceVersion, so a new fingerprint: rendered again with the new value.
  c.secret('dev-values-preview-d', { sourceToken: 'second' }, 'uid-dev-values-preview-d');
  r.rendersSoon();
  await sleep(150);
  await r.renderCheck();
  assert.match(content(c, 'preview-d'), /^token: second$/m);
  assert.ok(c.log.includes(`GET ${ SECRETS }dev-values-preview-d (metadata)`), 'the check reads the Secret\'s metadata alone');
});

test('the fingerprint\'s Secret is one metadata GET, and none for an Installation that names none', async() => {
  const c = fakeCluster();
  const r = renderer(c);

  c.secret('dev-values-preview-e', { sourceToken: 'x' });
  const meta = await r.renderValuesMeta(preview('preview-e'));

  assert.deepEqual(Object.keys(meta), ['metadata']);
  assert.deepEqual(c.log, [`GET ${ SECRETS }dev-values-preview-e (metadata)`]);
  assert.equal(await r.renderValuesMeta(preview('preview-f')), null);
  assert.equal(await r.renderValuesMeta({ metadata: { name: 'lte-x' } }), null);
  assert.equal(c.log.length, 2);
});

const WORKSPACE_APP = {
  metadata: { name: 'lte-workspace', labels: { 'dev.rancher.io/kind': 'workspace' } },
  spec:     {
    values:    { image: 'one' },
    templates: [{ name: 'deploy.yaml', content: 'kind: Deployment\nspec:\n  template:\n    spec:\n      containers:\n        - name: workspace\n          image: ${image}\n' }],
  },
};
const workspace = (name, image) => ({
  metadata: { name, uid: `uid-${ name }`, resourceVersion: '1' },
  spec:     {
    app: 'lte-workspace', namespace: `dev-${ name }`, targets: [{ clusterName: 'local' }], values: { image },
  },
});

test('a render that would restart a workspace pod asks the gate first, and writes nothing anywhere while it says wait', async() => {
  const c = fakeCluster();
  const asked = [];
  let answer = { roll: false, waiting: 'idle', why: '1 conversation open on it' };
  const r = renderer(c, {
    gate: {
      check: async(name, template) => {
        asked.push([name, template.spec.containers]);

        return answer;
      },
    },
  });

  c.apps.set('lte-workspace', WORKSPACE_APP);
  c.instances.set('lte-a', workspace('lte-a', 'one'));
  assert.equal(await r.wsRenderBundle('lte-a', { why: 'setup', force: true }), 'wrote');
  assert.deepEqual(asked, [], 'a first render starts a pod rather than restarting one');

  c.instances.get('lte-a').spec.values.image = 'two';
  const stamp = c.instances.get('lte-a').metadata.annotations[RENDERED_INPUTS];
  const before = c.writes().length;

  assert.equal(await r.wsRenderBundle('lte-a', { why: 'changed' }), 'waiting');
  assert.deepEqual(asked, [['lte-a', [{ name: 'workspace', image: 'two' }]]]);
  assert.equal(c.writes().length, before, 'no Bundle and no stamp');
  assert.equal(c.instances.get('lte-a').metadata.annotations[RENDERED_INPUTS], stamp);
  assert.match(content(c, 'lte-a'), /image: one/);
  assert.equal(r.renderReport().last.at(-1).detail, 'lte-a waits to restart its pod: 1 conversation open on it');
  // A setup goes on with the pod there is (R1): it writes nothing and stamps nothing either, so the check rolls it later.
  assert.equal(await r.wsRenderBundle('lte-a', { why: 'setup', force: true }), 'waiting');
  assert.equal(c.writes().length, before);
  assert.equal(c.instances.get('lte-a').metadata.annotations[RENDERED_INPUTS], stamp);
  assert.match(content(c, 'lte-a'), /image: one/);

  answer = { roll: true };
  assert.equal(await r.wsRenderBundle('lte-a', { why: 'changed' }), 'wrote');
  assert.match(content(c, 'lte-a'), /image: two/);

  // A change outside the pod template restarts nothing, so nothing is asked.
  asked.length = 0;
  c.apps.set('lte-workspace', { ...WORKSPACE_APP, spec: { ...WORKSPACE_APP.spec, templates: [...WORKSPACE_APP.spec.templates, { name: 'cm.yaml', content: 'kind: ConfigMap' }] } });
  assert.equal(await r.wsRenderBundle('lte-a', { why: 'changed' }), 'wrote');
  assert.deepEqual(asked, []);
});

/**
 * server.mjs's setup steps and their runner (WS_STEPS, wsSetupRun) over the renderer above: its bundle step is the real
 * render, and the steps after it are stubs that log what they were handed. `pod` is the pod the workspace runs, from the
 * Bundle it was last rendered from, as Fleet would deploy it.
 */
function setupRunner(c, r, name) {
  const did = [];
  const record = newSetup(setupRequest({ name, repo: 'rancher/dashboard' }), { name, created: false });
  const setup = { records: new Map([[name, record]]) };
  const pod = () => ({ namespace: `dev-${ name }`, pod: `${ name }-0`, image: /image: (\S+)/.exec(content(c, name) || '')?.[1] || '' });

  addConversation(record, { id: `p-${ name }-1`, title: 'Review #1', delivery: 'queued' }, { prompt: 'Review it' });
  // The request that came in over a workspace already made: the setup starts at its first step again.
  Object.assign(record, { step: SETUP_STEPS[0], state: 'working' });
  const deps = {
    wsSetup:           setup,
    capacity:          openCapacity,
    setupDue,
    setupNoted,
    setupAdvance,
    setupFailed,
    setupToStart,
    setupToConfirm,
    wsSetupSave:       () => {},
    workspaceMoved:    () => {},
    NeedsDashboard:    class NeedsDashboard extends Error {},
    console:           { log: () => {}, error: () => {} },
    wsRenderBundle:    r.wsRenderBundle,
    wsFinishNamespace: async(ws) => did.push(`namespace ${ ws }`),
    wsPodReady:        async() => {
      did.push(`pod ${ pod().image }`);

      return pod();
    },
    WS_POD_WAIT_MS:    0,
    wsPrepareOnce:     async(target) => did.push(`prepare ${ target.pod } ${ target.image }`),
    wsStartPane:       async(ws, id) => did.push(`start ${ id }`),
    DELIVERY_WAIT_MS:  0,
    firstMessageState: async() => 'taken',
    typeIntoPane:      async() => 'SENT',
    unqueueMessage:    async() => {},
    PANE_SEND_FAILURE: {},
  };
  const code = `${ fnOf('async function wsSetupPane(record, c, onHold) {') }\n${ server.slice(server.indexOf('const WS_STEPS = {'), server.indexOf('\n};\n', server.indexOf('const WS_STEPS = {')) + 4) }\n${ fnOf('async function wsSetupRun(name) {') }\nreturn wsSetupRun;`;
  const names = Object.keys(deps);
  const run = new Function(...names, code)(...names.map((n) => deps[n]));

  return { record, did, run: () => run(name) };
}

test('R1: a setup over a workspace whose pod is there goes on with that pod to delivered while the gate holds its restart', async() => {
  const c = fakeCluster();
  let answer = { roll: true };
  const r = renderer(c, { gate: { check: async() => answer } });

  c.apps.set('lte-workspace', WORKSPACE_APP);
  c.instances.set('lte-pr-1', workspace('lte-pr-1', 'node'));
  assert.equal(await r.wsRenderBundle('lte-pr-1', { why: 'setup', force: true }), 'wrote');
  const stamp = c.instances.get('lte-pr-1').metadata.annotations[RENDERED_INPUTS];
  const before = c.writes().length;

  // lte-pr-20073: rendered by an older release, and the App's pod template since moved to an image its node cannot pull.
  c.instances.get('lte-pr-1').spec.values.image = 'dev-workspace';
  answer = { roll: false, waiting: 'image', why: 'waiting for dev-workspace to be on its node' };
  const setup = setupRunner(c, r, 'lte-pr-1');

  await setup.run();
  assert.equal(setup.record.state, 'done', setup.record.error);
  assert.deepEqual(Object.keys(setup.record.done), SETUP_STEPS);
  assert.equal(setup.record.attempts, 0);
  // `prepare` asks for the pod again: both are the one running the image it had.
  assert.deepEqual(setup.did, ['namespace lte-pr-1', 'pod node', 'pod node', 'prepare lte-pr-1-0 node', 'start p-lte-pr-1-1']);
  assert.ok(setup.record.conversations[0].takenAt, 'its first message taken');
  // Nothing written and nothing stamped, so 'waiting' is not taken for rendered: the check still finds it due.
  assert.equal(c.writes().length, before);
  assert.equal(c.instances.get('lte-pr-1').metadata.annotations[RENDERED_INPUTS], stamp);
  assert.equal(r.renderReport().last.at(-1).detail, 'lte-pr-1 waits to restart its pod: waiting for dev-workspace to be on its node');

  // The image reaches the node: the render check rolls the pod, as P1.9a designed it.
  answer = { roll: true };
  await r.renderCheck();
  await sleep(80);
  await r.renderCheck();
  assert.match(content(c, 'lte-pr-1'), /image: dev-workspace/);
  assert.notEqual(c.instances.get('lte-pr-1').metadata.annotations[RENDERED_INPUTS], stamp);
  // Mutation: renderWaiting throwing for the setup whatever `goOn` says - the setup stops at `bundle`, failing.
});

test('R1: a first render asks no gate, a values Secret not written still fails the setup\'s step, and so does a target with no Bundle yet', async() => {
  const c = fakeCluster();
  const asked = [];
  const r = renderer(c, {
    gate: {
      check: async(name) => {
        asked.push(name);

        return { roll: false, waiting: 'image', why: 'waiting for two to be on its node' };
      },
    },
  });

  // No Bundle: nothing to restart, so the gate is never asked and the setup writes it, whatever the gate would say.
  c.apps.set('lte-workspace', WORKSPACE_APP);
  c.instances.set('lte-b', workspace('lte-b', 'one'));
  assert.equal(await r.wsRenderBundle('lte-b', { why: 'setup', force: true }), 'wrote');
  assert.deepEqual(asked, []);
  assert.match(content(c, 'lte-b'), /image: one/);
  assert.ok(c.instances.get('lte-b').metadata.annotations[RENDERED_INPUTS]);

  // A new target beside the one there is: its pod is not there yet, so the setup's step still fails and is tried again.
  c.instances.get('lte-b').spec.values.image = 'two';
  c.instances.get('lte-b').spec.targets.push({ clusterName: 'down-1' });
  const fleetOf = new Map([['local', 'fleet-local'], ['down-1', 'fleet-default']]);

  await assert.rejects(r.wsRenderBundle('lte-b', { why: 'setup', force: true, fleetOf }), /^Error: lte-b waits to restart its pod: waiting for two to be on its node$/);
  assert.equal(c.bundles.has('fleet-default/apps-plus-lte-b'), false);
  assert.match(content(c, 'lte-b'), /image: one/);

  // The values Secret's hold (P1.7) is the setup's to wait for, as before.
  c.apps.set('preview', PREVIEW_APP);
  c.instances.set('preview-g', preview('preview-g'));
  await assert.rejects(r.wsRenderBundle('preview-g', { why: 'setup', force: true }), /is not rendered yet: its values Secret/);
  // Mutation: `goOn: true` whatever the Bundles - the first rejects fails.
});
