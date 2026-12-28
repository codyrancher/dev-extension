// Multi-user P1, from builder D's verification run (handoffs/p1-verify-d.md, "For builders C and B"): an upgraded
// install's external-services-api had no `proof-key` mount, because ensureExternalServicesApi made its Deployment with
// `ensure`, which never rewrites. api.ts' ensureTemplate keeps the pod template ext-api-install.mjs's:
//
// - a Deployment missing the mount (made before P1.6a) is rewritten once, with the volume and the mount as
//   ext-api-install.mjs has them, and nothing else of it touched;
// - an identical one, however the apiserver filled in its defaults, is left alone, and so is a later release's;
// - a proof mode an administrator tightened by hand (DEV_CRED_GITHUB_PROOF=enforce) is never put back to report;
// - R3's flip: an install from before it enforces with nothing set by hand, and a mode set explicitly by the pod
//   template's annotation (EXT_API_GITHUB_PROOF_SET) wins either way and outlasts the rewrite;
// - ensureExternalServicesApi rolls onto a new source only when the rewrite did not already.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  extApiObjects, EXT_API_NAME, EXT_API_GITHUB_PROOF, EXT_API_GITHUB_PROOF_SET,
} from '../ext-api-install.mjs';
import { credGithubProofMode } from '../ext-api/credential-service.mjs';
import { PROOF_KEY_MOUNT, PROOF_KEY_SECRET } from '../workspace-proof.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-ext-template-'));
const NS = 'dev-system';
const RELEASE = '0.3.10006';
const URL_ = `/k8s/clusters/local/v1/apps.deployments/${ NS }/${ EXT_API_NAME }`;
const BODY = extApiObjects({ namespace: NS, workspacesHostPath: '/var/lib/x' }).deployment;

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function sliceOf(text, head, end = '\n}\n') {
  const at = text.indexOf(head);

  assert.ok(at >= 0, head);

  return text.slice(at, text.indexOf(end, at) + end.length);
}

/** ensureTemplate as api.ts has it, over a fake Steve and the release pin's answers in `globalThis.p1t`. */
async function pageModule() {
  const api = read('api-bootstrap.ts');
  const file = path.join(dir, `template-${ Math.random() }.ts`);

  fs.writeFileSync(file, [
    `import { SERVICE_LOOK_MS, SERVICE_READINESS, SERVICE_REQUESTS, SERVICE_REQUESTS_ANNOTATION, podWaitsForRoom, serviceAsksInFull, serviceRequestNext, serviceRequestsOf, serviceRequestsRecord, serviceRoom } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'service-requests.mjs')).href) };`,
    'type Json = any;',
    'let nodeRoomRead: any = null;',
    'const lookForRoom = () => undefined;',
    'const T = () => (globalThis as any).p1t;',
    'const BASE = \'/k8s/clusters/local\';',
    'const activeBase = () => BASE;',
    'const VERSION_LABEL = \'dev.rancher.io/version\';',
    `const OUR_VERSION = ${ JSON.stringify(RELEASE) };`,
    'const CHANNEL: string = (globalThis as any).p1t.channel;',
    'const devFetch = (...args: any[]) => T().devFetch(...args);',
    'const installPinned = async(what: string) => T().pinned(what);',
    'const pinnedHere = () => T().here;',
    'const noteInstall = (what: string, why: string | null) => T().notes.push([what, why]);',
    sliceOf(api, 'function noteFailed('),
    // Since multi-user phase 2's N=15: what a rewrite marks on the template when this load holds the source.
    'const SOURCE_ANNOTATION = \'dev.rancher.io/source-version\';',
    'const sourcesHeld = new Set<string>((globalThis as any).p1t.held || []);',
    sliceOf(api, 'function sourceKey('),
    sliceOf(api, 'function sourceAnnotations('),
    sliceOf(api, 'export function laterThan('),
    sliceOf(api, 'const TEMPLATE_PROOF_MODES', ';\n'),
    sliceOf(api, 'export function templateHolds('),
    ...['export function nodeRoom(', 'function serviceContainer(', 'async function requestNext('].map((head) => sliceOf(api, head)),
    sliceOf(api, 'async function ensureTemplate('),
    'export { ensureTemplate };',
  ].join('\n'));

  return import(pathToFileURL(file).href);
}

/** The Deployment as the apiserver keeps it after `ensure` made it from `body`: every default it fills in, and a roll's stamp. */
function asServed(body = BODY, { labels = { app: EXT_API_NAME } } = {}) {
  const live = structuredClone(body);
  const pod = live.spec.template.spec;
  const container = pod.containers[0];

  Object.assign(live, { id: `${ NS }/${ EXT_API_NAME }`, type: 'apps.deployment', links: { self: 'x' }, status: { replicas: 1, readyReplicas: 1 } });
  Object.assign(live.metadata, {
    labels, uid: 'uid-d', resourceVersion: '41', generation: 3, annotations: { 'deployment.kubernetes.io/revision': '3' },
  });
  Object.assign(live.spec, { revisionHistoryLimit: 10, progressDeadlineSeconds: 600 });
  live.spec.template.metadata.annotations = { 'dev.rancher.io/restarted-at': '2026-12-08T01:40:00.000Z' };
  Object.assign(pod, {
    dnsPolicy: 'ClusterFirst', restartPolicy: 'Always', schedulerName: 'default-scheduler', securityContext: {}, terminationGracePeriodSeconds: 30, serviceAccount: EXT_API_NAME,
  });
  Object.assign(container, { imagePullPolicy: 'IfNotPresent', resources: {}, terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'File' });
  container.ports[0].protocol = 'TCP';
  for (const e of container.env.filter((x) => x.valueFrom?.fieldRef)) {
    e.valueFrom.fieldRef.apiVersion = 'v1';
  }
  container.readinessProbe = {
    timeoutSeconds: 1, successThreshold: 1, failureThreshold: 3, ...container.readinessProbe,
  };
  container.readinessProbe.httpGet.scheme = 'HTTP';
  pod.volumes.find((v) => v.configMap).configMap.defaultMode = 420;

  return live;
}

/** What a Deployment made before P1.6a has: no proof-key volume, no mount. */
function beforeP16a(live) {
  live.spec.template.spec.volumes = live.spec.template.spec.volumes.filter((v) => v.name !== 'proof-key');
  live.spec.template.spec.containers[0].volumeMounts = live.spec.template.spec.containers[0].volumeMounts.filter((m) => m.name !== 'proof-key');

  return live;
}

const envOf = (deployment, name) => deployment.spec.template.spec.containers[0].env.find((e) => e.name === name)?.value;
const setEnv = (deployment, name, value) => {
  deployment.spec.template.spec.containers[0].env.find((e) => e.name === name).value = value;

  return deployment;
};

/** A fake Steve holding `live`, recording each call; the pin's answers as given. */
function rig(live, { channel = 'stable', pinned = false, here = false, put = null } = {}) {
  const it = { calls: [], notes: [], live };

  globalThis.p1t = {
    channel,
    here,
    notes:    it.notes,
    pinned:   async() => pinned,
    devFetch: async(url, init = {}) => {
      const method = init.method || 'GET';

      it.calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
      if (url !== URL_) {
        throw Object.assign(new Error('404 not found'), { status: 404 });
      }
      if (method === 'GET') {
        if (!it.live) {
          throw Object.assign(new Error('404 not found'), { status: 404 });
        }

        return structuredClone(it.live);
      }
      if (put) {
        throw put;
      }
      it.live = JSON.parse(init.body);

      return it.live;
    },
  };

  return it;
}

const writes = (it) => it.calls.filter((c) => c.method !== 'GET');

test('a Deployment made before P1.6a is rewritten once: the proof-key volume and mount as ext-api-install.mjs has them, nothing else of it touched', async() => {
  const it = rig(beforeP16a(asServed()));
  const { ensureTemplate } = await pageModule();

  assert.equal(await ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.deepEqual(writes(it).map((c) => [c.method, c.url]), [['PUT', URL_]]);
  const sent = writes(it)[0].body;
  const pod = sent.spec.template.spec;

  assert.deepEqual(pod.volumes.find((v) => v.name === 'proof-key'), { name: 'proof-key', secret: { secretName: PROOF_KEY_SECRET, optional: true, defaultMode: 0o400 } });
  assert.deepEqual(pod.containers[0].volumeMounts.find((m) => m.name === 'proof-key'), { name: 'proof-key', mountPath: PROOF_KEY_MOUNT, readOnly: true });
  assert.deepEqual(sent.spec.template.spec, BODY.spec.template.spec, 'the template is the release\'s');
  // What is not the template stays as it was: the object's identity and version, its selector and strategy, the roll's stamp.
  assert.equal(sent.metadata.resourceVersion, '41', 'a write over a change made meanwhile is refused (409), not lost');
  assert.equal(sent.metadata.uid, 'uid-d');
  assert.deepEqual(sent.metadata.labels, { app: EXT_API_NAME, 'dev.rancher.io/version': RELEASE });
  assert.deepEqual(sent.spec.selector, BODY.spec.selector);
  assert.equal(sent.spec.revisionHistoryLimit, 10);
  assert.deepEqual(sent.spec.template.metadata, { labels: BODY.spec.template.metadata.labels, annotations: { 'dev.rancher.io/restarted-at': '2026-12-08T01:40:00.000Z' } });
  assert.deepEqual(it.notes, [[`apps.deployments/${ EXT_API_NAME }`, null]]);

  // The next load finds it current, with whatever the apiserver adds to it again.
  it.calls.length = 0;
  it.live = asServed(it.live, { labels: it.live.metadata.labels });
  assert.equal(await ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(writes(it), []);
});

test('an identical Deployment is left alone, whatever defaults the apiserver filled in; so is a missing one, which `ensure` makes', async() => {
  const it = rig(asServed());
  const { ensureTemplate } = await pageModule();

  assert.equal(await ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(it.calls.map((c) => c.method), ['GET']);
  assert.deepEqual(it.notes, []);

  const none = rig(null);

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(none.calls.map((c) => c.method), ['GET']);
});

test('a difference the release makes is one: another image, a mount\'s path, a mount too many, an env value, a volume, the account', async() => {
  for (const change of [
    (d) => {
      d.spec.template.spec.volumes.find((v) => v.name === 'proof-key').secret.secretName = 'another';
    },
    (d) => {
      d.spec.template.spec.serviceAccountName = 'default';
    },
    (d) => {
      d.spec.template.spec.containers[0].image = 'node:22';
    },
    (d) => {
      d.spec.template.spec.containers[0].volumeMounts[2].mountPath = '/elsewhere';
    },
    (d) => {
      d.spec.template.spec.containers[0].volumeMounts.push({ name: 'extra', mountPath: '/extra' });
    },
    (d) => setEnv(d, 'PORT', '9090'),
  ]) {
    const live = asServed();

    change(live);
    const it = rig(live);

    assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true, String(change));
    assert.deepEqual(it.live.spec.template.spec, BODY.spec.template.spec);
  }
});

test('a proof mode tightened by hand stays tightened: enforce is never put back to report, and a release that enforces reaches every install', async() => {
  assert.equal(envOf(BODY, 'DEV_CRED_GITHUB_PROOF'), EXT_API_GITHUB_PROOF, 'this release\'s default (ext-api-install.mjs)');
  // Identical but for enforce: nothing written.
  const same = rig(setEnv(asServed(), 'DEV_CRED_GITHUB_PROOF', 'enforce'));

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(writes(same), []);
  // Missing the mount as well: the mount comes, and enforce stays.
  const upgraded = rig(setEnv(beforeP16a(asServed()), 'DEV_CRED_GITHUB_PROOF', 'enforce'));

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(envOf(upgraded.live, 'DEV_CRED_GITHUB_PROOF'), 'enforce');
  assert.ok(upgraded.live.spec.template.spec.volumes.some((v) => v.name === 'proof-key'));
  // A release whose default is enforce: a report install becomes enforce. A value no mode names is the release's.
  const enforcing = setEnv(structuredClone(BODY), 'DEV_CRED_GITHUB_PROOF', 'enforce');

  for (const was of ['report', 'nonsense']) {
    const it = rig(setEnv(asServed(), 'DEV_CRED_GITHUB_PROOF', was));

    assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, enforcing), true, was);
    assert.equal(envOf(it.live, 'DEV_CRED_GITHUB_PROOF'), 'enforce', was);
  }
  const odd = rig(setEnv(asServed(), 'DEV_CRED_GITHUB_PROOF', 'nonsense'));

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(envOf(odd.live, 'DEV_CRED_GITHUB_PROOF'), EXT_API_GITHUB_PROOF);
  // Only proof modes: another env value set by hand is the release's again.
  const port = rig(setEnv(asServed(), 'PORT', '9090'));

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(envOf(port.live, 'PORT'), '8080');
});

test('a later release\'s Deployment is left alone unless the pin names this release; a live build and a pin on another release write nothing', async() => {
  const later = () => {
    const live = beforeP16a(asServed());

    live.metadata.labels['dev.rancher.io/version'] = '0.3.10007';

    return live;
  };
  const left = rig(later());

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(writes(left), []);
  const back = rig(later(), { here: true });

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(back.live.metadata.labels['dev.rancher.io/version'], RELEASE);
  // An older release's stamp is this one's to bring up to date.
  const older = beforeP16a(asServed());

  older.metadata.labels['dev.rancher.io/version'] = '0.3.10005';
  const behind = rig(older);

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(behind.live.metadata.labels['dev.rancher.io/version'], RELEASE);

  for (const options of [{ channel: 'live' }, { pinned: true }]) {
    const it = rig(beforeP16a(asServed()), options);

    assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false, JSON.stringify(options));
    assert.deepEqual(it.calls, [], 'not even read');
  }
});

test('a refused write is noted and answers false, so the new source is still rolled onto; another tab\'s write first (409) is no problem', async() => {
  const refused = rig(beforeP16a(asServed()), { put: Object.assign(new Error('403 forbidden: cannot update deployments'), { status: 403 }) });

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(refused.notes, [[`apps.deployments/${ EXT_API_NAME }`, '403 forbidden: cannot update deployments']]);
  const raced = rig(beforeP16a(asServed()), { put: Object.assign(new Error('409 conflict'), { status: 409 }) });

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false);
  assert.deepEqual(raced.notes, [[`apps.deployments/${ EXT_API_NAME }`, null]]);
});

test('ensureExternalServicesApi: the source, then the template, and a roll only when the template did not already roll it; the proof mode is one ext-api-install.mjs sets', () => {
  const api = read('api-bootstrap.ts');
  const ensureExt = sliceOf(api, 'export async function ensureExternalServicesApi(');
  const sourced = ensureExt.indexOf("const sourced = await ensureSourceConfigMap(base, namespace, EXT_API_NAME, objects.labels, { 'server.mjs': EXT_API_SERVER, version: OUR_VERSION });");
  const kept = ensureExt.indexOf('if (!await ensureTemplate(namespace, EXT_API_NAME, objects.deployment, base) && sourced) {\n    await rollDeployment(namespace, EXT_API_NAME, base);\n  }');

  assert.ok(sourced > 0 && kept > sourced, 'the new source is there before the template rolls onto it');
  assert.equal((ensureExt.match(/rollDeployment\(/g) || []).length, 1);
  assert.ok(kept < ensureExt.indexOf("await ensure('apps.deployments', namespace, EXT_API_NAME, objects.deployment, base);"), 'a fresh install is still made whole by ensure');
  // Each name the page treats as a proof mode is one this release's Deployment sets, at one of its modes.
  const modes = new Function(`return ${ sliceOf(api, 'const TEMPLATE_PROOF_MODES', ';\n').replace(/^const TEMPLATE_PROOF_MODES: Record<string, string\[\]> = /, '').replace(/;\n$/, '') };`)();

  for (const [name, order] of Object.entries(modes)) {
    assert.ok(order.includes(envOf(BODY, name)), name);
  }
});

/** The mode the pod runs in, as the kubelet hands it the environment: a value as written, a fieldRef from the template's annotations. */
function podMode(deployment) {
  const annotations = deployment.spec.template.metadata?.annotations || {};
  const env = {};

  for (const e of deployment.spec.template.spec.containers[0].env) {
    const field = e.valueFrom?.fieldRef?.fieldPath?.match(/^metadata\.annotations\['([^']+)'\]$/);

    env[e.name] = field ? (annotations[field[1]] ?? '') : e.value;
  }

  return credGithubProofMode(env);
}

/** The Deployment the second release (R2) left: `report` as its mode, and no explicit setting in its environment. */
function fromR2() {
  const live = asServed();
  const container = live.spec.template.spec.containers[0];

  container.env = container.env.filter((e) => e.name !== 'DEV_CRED_GITHUB_PROOF_SET');
  setEnv(live, 'DEV_CRED_GITHUB_PROOF', 'report');

  return live;
}

const explicit = (live, mode) => {
  live.spec.template.metadata.annotations = { ...live.spec.template.metadata.annotations, [EXT_API_GITHUB_PROOF_SET]: mode };

  return live;
};

test('R3: with nothing set by hand an upgraded install enforces; a mode set explicitly wins either way and outlasts the rewrite', async() => {
  assert.equal(podMode(asServed()), 'enforce', 'a new install');
  // Upgraded from R2, nothing set by hand: rewritten once, and it enforces.
  const plain = rig(fromR2());

  assert.equal(podMode(plain.live), 'report', 'R2\'s mode before the page load');
  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(podMode(plain.live), 'enforce');
  assert.deepEqual(plain.live.spec.template.spec, BODY.spec.template.spec);

  // Upgraded from R2 with report set explicitly: the rewrite adds the setting's variable, keeps the annotation, and
  // the pod stays at report.
  const kept = rig(explicit(fromR2(), 'report'));

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(kept.live.spec.template.metadata.annotations[EXT_API_GITHUB_PROOF_SET], 'report');
  assert.equal(kept.live.spec.template.metadata.annotations['dev.rancher.io/restarted-at'], '2026-12-08T01:40:00.000Z');
  assert.equal(podMode(kept.live), 'report');

  // Set explicitly on a current install: nothing to rewrite, and the setting stands; and either way.
  for (const mode of ['report', 'enforce']) {
    const current = rig(explicit(asServed(), mode));

    assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), false, mode);
    assert.deepEqual(writes(current), []);
    assert.equal(podMode(current.live), mode);
  }
  // The explicit setting is the annotation: `kubectl set env ...=report` by hand is put back to the release's.
  const env = rig(setEnv(asServed(), 'DEV_CRED_GITHUB_PROOF', 'report'));

  assert.equal(await (await pageModule()).ensureTemplate(NS, EXT_API_NAME, BODY), true);
  assert.equal(podMode(env.live), 'enforce');
});
