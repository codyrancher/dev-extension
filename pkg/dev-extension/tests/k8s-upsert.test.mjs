// Unit tests for dev-api/k8s-upsert.mjs and dynamic informer header refresh (Phase 3 C3.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { k8sUpsertConfigMap, k8sUpsertSecret } from '../dev-api/k8s-upsert.mjs';
import { informerFor } from '../dev-api/informer.mjs';

function errWithStatus(status, message = `HTTP ${ status }`) {
  return Object.assign(new Error(message), { status });
}

test('k8sUpsertConfigMap patches existing ConfigMap without falling back to POST', async() => {
  const calls = [];
  const k8sFn = async(p, init) => {
    calls.push({ p, init });

    return { ok: true };
  };

  await k8sUpsertConfigMap(k8sFn, {
    namespace: 'dev-system',
    name:      'my-cm',
    data:      { k: 'v' },
    labels:    { 'dev.rancher.io/kind': 'test' },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].p, '/api/v1/namespaces/dev-system/configmaps/my-cm');
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[0].init.body), { data: { k: 'v' } });
});

test('k8sUpsertConfigMap creates via POST on 404, propagates labels, and strips null patch deletions', async() => {
  const calls = [];
  const k8sFn = async(p, init) => {
    calls.push({ p, init });
    if (init.method === 'PATCH') {
      throw errWithStatus(404);
    }

    return { created: true };
  };

  await k8sUpsertConfigMap(k8sFn, {
    namespace: 'dev-u-1',
    name:      'defaults',
    data:      { keep: 'yes', drop: null },
    labels:    { 'dev.rancher.io/owner': 'alice' },
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls[0].init.body), { data: { keep: 'yes', drop: null } });
  assert.equal(calls[1].p, '/api/v1/namespaces/dev-u-1/configmaps');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    apiVersion: 'v1',
    kind:       'ConfigMap',
    metadata:   { namespace: 'dev-u-1', name: 'defaults', labels: { 'dev.rancher.io/owner': 'alice' } },
    data:       { keep: 'yes' },
  });
});

test('k8sUpsertConfigMap rethrows non-404 errors without attempting POST', async() => {
  const calls = [];
  const k8sFn = async(p, init) => {
    calls.push({ p, init });
    throw errWithStatus(403, 'forbidden');
  };

  await assert.rejects(
    k8sUpsertConfigMap(k8sFn, { namespace: 'dev-system', name: 'my-cm', data: { a: '1' } }),
    (e) => e.status === 403,
  );
  assert.equal(calls.length, 1);
});

test('k8sUpsertConfigMap supports PUT mode with 404->POST fallback', async() => {
  const calls = [];
  const k8sFn = async(p, init) => {
    calls.push({ p, init });
    if (init.method === 'PUT') {
      throw errWithStatus(404);
    }

    return {};
  };

  await k8sUpsertConfigMap(k8sFn, {
    namespace: 'dev-u-1',
    name:      'plan-usage',
    data:      { 'usage.json': '{"pct":10}' },
    labels:    { 'dev.rancher.io/owner': 'bob' },
    method:    'PUT',
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].p, '/api/v1/namespaces/dev-u-1/configmaps/plan-usage');
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[1].p, '/api/v1/namespaces/dev-u-1/configmaps');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), JSON.parse(calls[1].init.body));
});

test('k8sUpsertSecret supports stringData, custom type, labels, and retryOnConflict', async() => {
  const calls = [];
  const k8sFn = async(p, init) => {
    calls.push({ p, init });
    if (calls.length === 1) {
      throw errWithStatus(404);
    }
    if (calls.length === 2) {
      throw errWithStatus(409);
    }

    return { ok: true };
  };

  await k8sUpsertSecret(k8sFn, {
    namespace:       'dev-u-2',
    name:            'agent-credential',
    stringData:      { token: 'abc', stale: null },
    type:            'kubernetes.io/opaque-custom',
    labels:          { 'dev.rancher.io/owner': 'carol' },
    retryOnConflict: true,
  });

  assert.equal(calls.length, 3);
  assert.equal(calls[0].init.method, 'PATCH');
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    apiVersion: 'v1',
    kind:       'Secret',
    type:       'kubernetes.io/opaque-custom',
    metadata:   { namespace: 'dev-u-2', name: 'agent-credential', labels: { 'dev.rancher.io/owner': 'carol' } },
    stringData: { token: 'abc' },
  });
  assert.equal(calls[2].init.method, 'PATCH');
  assert.equal(calls[2].p, '/api/v1/namespaces/dev-u-2/secrets/agent-credential');
});

test('informerFor re-reads dynamic headers function on list and watch reconnects', async() => {
  let tokenNum = 0;
  const seenAuth = [];
  let listCount = 0;

  const fakeFetch = async(url, init) => {
    seenAuth.push({ url, auth: init?.headers?.authorization });
    if (url.includes('watch=1')) {
      return {
        status: 410,
        ok:     false,
        body:   { cancel: async() => {} },
      };
    }
    listCount++;

    return {
      status: 200,
      ok:     true,
      text:   async() => JSON.stringify({
        metadata: { resourceVersion: String(listCount) },
        items:    [],
      }),
    };
  };

  const inf = informerFor({
    fetch:     fakeFetch,
    root:      'http://apiserver.test',
    headers:   () => ({ authorization: `Bearer rotated-${ ++tokenNum }` }),
    backoffMs: [5, 10],
    log:       () => {},
  });

  inf.add('pods', { path: '/api/v1/pods' });

  // Wait until at least 3 requests have been issued (initial LIST, WATCH -> 410, re-LIST).
  const deadline = Date.now() + 2000;

  while (seenAuth.length < 3 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  inf.stop();

  assert.ok(seenAuth.length >= 3, `expected >= 3 requests, got ${ seenAuth.length }`);
  assert.equal(seenAuth[0].auth, 'Bearer rotated-1');
  assert.equal(seenAuth[1].auth, 'Bearer rotated-2');
  assert.equal(seenAuth[2].auth, 'Bearer rotated-3');
});
