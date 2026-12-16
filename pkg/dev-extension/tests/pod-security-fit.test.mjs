// A workspace namespace's Pod Security label follows the pod its Deployment makes (dev-api/tree-volumes.mjs,
// treeVolumesBaselineFixes; server.mjs, fitPodSecurity).
//
// Every workspace namespace used to be labelled `baseline` on each setup and start, whatever its pod mounted. A release
// that names no workspace image renders the pod on a hostPath, which `baseline` refuses, and Kubernetes asks only when a
// pod is made: so the workspaces ran on until a release replaced their pods, and then twelve of them sat at "Creating
// its pod" (2026-12-16). The pods here are the ones the real template renders, in both of its modes.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { singleFlight } from '../dev-api/housekeeping.mjs';
import { treeVolumesBaselineFixes, treeVolumesNamespacePatch, TREE_VOLUMES_PSS_LABELS } from '../dev-api/tree-volumes.mjs';
import {
  appsFromSource, podOf, read, RELEASED, renderApp,
} from './multiuser-p1-templates.mjs';

const WS = 'dev.rancher.io/workspace';
const ENFORCE = 'pod-security.kubernetes.io/enforce';
const VERSION = 'pod-security.kubernetes.io/enforce-version';
const BASELINE = { [ENFORCE]: 'baseline', [VERSION]: 'latest' };
const server = read('dev-api/server.mjs');
const { lteWorkspaceApp } = appsFromSource();

/** The pod a workspace gets from a release that names no image (the node's disk), and from one that does (claims). */
const POD = { disk: podOf(renderApp(lteWorkspaceApp(''))), claims: podOf(renderApp(lteWorkspaceApp(RELEASED))) };

const ns = (name, labels = {}, more = {}) => ({ metadata: { name: `dev-${ name }`, labels: { [WS]: name, ...labels }, ...more } });
const dep = (name, pod, deployment = `dev-${ name }`) => ({ metadata: { name: deployment, namespace: `dev-${ name }`, labels: { [WS]: name } }, spec: { template: { spec: pod } } });
const fixes = (namespaces, deployments, opts = {}) => treeVolumesBaselineFixes(namespaces, deployments, { label: WS, ...opts });

test('the template has the two modes the label has to follow', () => {
  assert.ok(POD.disk.volumes.some((v) => v.hostPath), 'no released image: the trees root, by hostPath');
  assert.ok(POD.claims.volumes.every((v) => !v.hostPath), 'a released image: no hostPath');
  assert.deepEqual(TREE_VOLUMES_PSS_LABELS, BASELINE);
});

test('baseline comes off a namespace whose pod mounts a hostPath, and goes on one whose pod does not', () => {
  assert.deepEqual(fixes([ns('a', BASELINE), ns('b')], [dep('a', POD.disk), dep('b', POD.claims)]), [
    { namespace: 'dev-a', hostPath: true, labels: { [ENFORCE]: null, [VERSION]: null } },
    { namespace: 'dev-b', hostPath: false, labels: BASELINE },
  ]);
  assert.deepEqual(fixes([ns('a'), ns('b', BASELINE)], [dep('a', POD.disk), dep('b', POD.claims)]), [], 'one that fits is not written');
});

test('what is not a workspace\'s own to decide is left alone', () => {
  const left = (namespace, deployments = [dep('a', POD.disk)], opts = {}) => assert.deepEqual(fixes([namespace], deployments, opts), []);

  left(ns('a', BASELINE), []);
  left(ns('a', BASELINE), [dep('a', POD.disk, 'dev-release-1')]);
  left(ns('a', { ...BASELINE, [ENFORCE]: 'restricted' }));
  left(ns('a', { [ENFORCE]: 'privileged' }), [dep('a', POD.claims)]);
  left(ns('a', BASELINE, { deletionTimestamp: '2026-12-16T12:00:00Z' }));
  left({ ...ns('a', BASELINE), status: { phase: 'Terminating' } });
  left(ns('a', BASELINE), [dep('a', POD.disk)], { removing: new Set(['a']) });
  left({ metadata: { name: 'dev-other', labels: { [WS]: 'a', ...BASELINE } } });
  // The live build's workspace stays outside `baseline` (S16).
  left(ns('lte-live'), [dep('lte-live', POD.claims)]);
});

test('a setup or a start no longer labels a namespace whatever its pod mounts', () => {
  const patch = treeVolumesNamespacePatch({ workspace: 'a', projectId: 'local:p-a' });

  assert.ok(!Object.keys(patch.metadata.labels).some((k) => k.startsWith('pod-security')));
  const from = server.indexOf('async function wsFinishNamespace(');

  assert.doesNotMatch(server.slice(from, server.indexOf('\n}\n', from)), /pod-security|PSS|baseline/);
});

/** dev-api's fitPodSecurity over a fake apiserver, which merges the labels it is sent into `held`. */
function fitter(held, { refuse = () => false } = {}) {
  const start = server.indexOf('const fitPodSecurity = singleFlight(');
  const code = server.slice(start, server.indexOf('\n});\n', start) + 5);
  const writes = [];
  const said = [];
  const deps = {
    singleFlight,
    treeVolumesBaselineFixes,
    LABEL_WORKSPACE: WS,
    wsDeletingNames: () => new Set(),
    console:         { log: (line) => said.push(line), error: (...line) => said.push(line.join(' ')) },
    k8s:             async(url, init) => {
      writes.push([init.method, url]);
      if (refuse(url)) {
        throw new Error('503 from the apiserver');
      }
      const { labels } = held.find((n) => url === `/api/v1/namespaces/${ n.metadata.name }`).metadata;

      for (const [key, value] of Object.entries(JSON.parse(init.body).metadata.labels)) {
        if (value === null) {
          delete labels[key];
        } else {
          labels[key] = value;
        }
      }
    },
  };

  return { writes, said, fit: new Function(...Object.keys(deps), `${ code }\nreturn fitPodSecurity;`)(...Object.values(deps)) };
}

test('a mislabelled namespace is written once, and follows its workspace on to claims and back', async() => {
  const held = [ns('a', BASELINE)];
  const f = fitter(held);

  await f.fit(held, [dep('a', POD.disk)]);
  await f.fit(held, [dep('a', POD.disk)]);
  assert.deepEqual(held[0].metadata.labels, { [WS]: 'a' });
  assert.deepEqual(f.writes, [['PATCH', '/api/v1/namespaces/dev-a']]);
  assert.match(f.said[0], /dev-a: Pod Security baseline taken off/);
  await f.fit(held, [dep('a', POD.claims)]);
  assert.deepEqual(held[0].metadata.labels, { [WS]: 'a', ...BASELINE });
  await f.fit(held, [dep('a', POD.disk)]);
  assert.deepEqual(held[0].metadata.labels, { [WS]: 'a' });
});

test('one refused write does not keep the others from theirs, and is made again', async() => {
  const held = [ns('a', BASELINE), ns('b', BASELINE)];
  const deployments = [dep('a', POD.disk), dep('b', POD.disk)];
  let down = true;
  const f = fitter(held, { refuse: (url) => down && url.endsWith('dev-a') });

  await f.fit(held, deployments);
  assert.deepEqual(held.map((n) => n.metadata.labels[ENFORCE]), ['baseline', undefined]);
  assert.match(f.said.join('\n'), /dev-a: its Pod Security label could not be written/);
  down = false;
  await f.fit(held, deployments);
  assert.deepEqual(held.map((n) => n.metadata.labels[ENFORCE]), [undefined, undefined]);
});

test('the registrar\'s reconcile runs it, from the namespaces and Deployments it has just read', () => {
  const from = server.indexOf('async function reconcileRegistrar(instances) {');

  assert.match(server.slice(from, server.indexOf('\n}\n', from)), /fitPodSecurity\(nss\.items, deps\.items\)\.catch\(/);
});
