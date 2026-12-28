// A type the cluster gains after dev-api started: a setup whose Apps Plus CRDs landed late used to leave dev-api
// saying "this cluster has no such type" until somebody restarted it, so no workspace was ever reconciled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { informerFor } from '../dev-api/informer.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');

/** An apiserver of one kind, whose type is there only while `cluster.has`. */
function clusterOf() {
  const cluster = { has: false, lists: 0 };

  cluster.fetch = async(url, { signal } = {}) => {
    if (/[?&]watch=1/.test(url)) {
      return new Response(new ReadableStream({ start: (c) => signal.addEventListener('abort', () => c.error(new Error('aborted'))) }));
    }
    cluster.lists++;

    return cluster.has
      ? Response.json({ metadata: { resourceVersion: '7' }, items: [{ metadata: { name: 'one', resourceVersion: '5' } }] })
      : new Response('404 page not found', { status: 404 });
  };

  return cluster;
}

async function until(check, what) {
  for (let i = 0; i < 400 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(check(), what);
}

function installationsOver(kube, k8s, said) {
  const at = server.indexOf('const noInstallations = new Set();');
  const list = server.slice(server.indexOf('function kubeList(kind) {'), server.indexOf('\n}\n', server.indexOf('function kubeList(kind) {')) + 2);

  return new Function('kube', 'k8s', 'INSTANCES', 'console', `${ list }\n${ server.slice(at, server.indexOf('\n}\n', at) + 2) }\nreturn installations;`)(
    kube, k8s, '/instances', { log: (l) => said.push(l), error: (l) => said.push(l) });
}

test('a type that lands after the start is found, and the reconcilers have their list without a restart', async() => {
  const cluster = clusterOf();
  const lines = [];
  const kube = informerFor({ fetch: cluster.fetch, root: '', absentMs: 20, log: (l) => lines.push(l) });
  const said = [];
  let asked = 0;
  const installations = installationsOver(kube, async() => {
    asked++;
    throw Object.assign(new Error('404'), { status: 404 });
  }, said);

  try {
    kube.add('instances', { path: '/instances' });
    await until(() => cluster.lists >= 3, 'the type is looked for again');
    assert.equal(kube.absent('instances'), true);
    assert.equal(lines.length, 1, 'said once, not once a look');
    assert.equal(await installations('reconcile'), null);
    assert.equal(await installations('reconcile'), null);
    assert.equal(asked, 0, 'the informer\'s answer is the answer');
    assert.equal(said.length, 1, 'one line per reconciler');

    cluster.has = true;
    await until(() => kube.current('instances'), 'the type is found once it is there');
    assert.equal(kube.absent('instances'), false);
    assert.deepEqual((await installations('reconcile')).items.map((i) => i.metadata.name), ['one']);
  } finally {
    kube.stop();
  }
});
