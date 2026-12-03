// What a playing guided tour lets the page send (tour-writes.mjs, held by tour-guard.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tourWriteRule } from '../tour-writes.mjs';
import { uiAggDevApiUrl } from '../ui-aggregator-write.mjs';

const API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const AGG = '/k8s/clusters/local/apis/ext.dev.rancher.io/v1alpha1/devapis/prefs/proxy/github-user---1';

/** A write to dev-api by both of its roads: dev-api's service proxy, and the aggregator's address devFetch sends it to. */
const roads = (route) => [`${ API }${ route }`, uiAggDevApiUrl(`${ API }${ route }`).url];

test('reads always go', () => {
  for (const m of ['GET', 'get', 'HEAD', 'OPTIONS', undefined]) {
    assert.equal(tourWriteRule(m, `${ API }/workspaces`), 'read');
  }
});

test('Rancher\'s who-am-I and its own preference saves pass', () => {
  assert.equal(tourWriteRule('POST', '/v1/ext.cattle.io.selfuser'), 'pass');
  assert.equal(tourWriteRule('PUT', '/v1/userpreferences/u-abc'), 'pass');
});

test('the Workbench\'s preferences are answered as saved, by either road', () => {
  assert.equal(tourWriteRule('PATCH', AGG), 'echo');
  assert.equal(tourWriteRule('PATCH', `${ API }/prefs/github-user---1`), 'echo');
});

test('a workspace page\'s own visit writes pass, by either road', () => {
  for (const route of ['prepare', 'presence', 'status/refresh']) {
    for (const url of roads(`/workspaces/lte-issue-1/${ route }`)) {
      assert.equal(tourWriteRule('POST', url), 'pass', url);
    }
  }
  // Not forced, as dev-api reads it
  for (const url of roads('/workspaces/lte-issue-1/prepare?force=0')) {
    assert.equal(tourWriteRule('POST', url), 'pass', url);
  }
});

test('a forced prepare comes from a button, and is refused by either road', () => {
  for (const url of [...roads('/workspaces/lte-issue-1/prepare?force=1'), ...roads('/workspaces/lte-issue-1/prepare?x=1&force=1')]) {
    assert.equal(tourWriteRule('POST', url), 'refuse', url);
  }
});

test('a workspace\'s other writes are refused, by either road', () => {
  const writes = [
    ['DELETE', '/workspaces/lte-issue-1'],
    ['PUT', '/workspaces/lte-issue-1/stage'],
    ['PUT', '/workspaces/lte-issue-1/role'],
    ['POST', '/workspaces/lte-issue-1/running'],
    ['POST', '/workspaces/lte-issue-1/setup/retry'],
    ['POST', '/workspaces/lte-issue-1/rancher-token'],
    ['POST', '/workspaces/lte-issue-1/prepare/again'],
    ['POST', '/workspaces/lte-issue-1/status/refresh/all'],
    ['PUT', '/workspaces/lte-issue-1/presence'],
    ['DELETE', '/workspaces/lte-issue-1/prepare'],
  ];

  for (const [method, route] of writes) {
    for (const url of roads(route)) {
      assert.equal(tourWriteRule(method, url), 'refuse', `${ method } ${ url }`);
    }
  }
  // The same route anywhere but dev-api's two roads
  assert.equal(tourWriteRule('POST', '/v1/workspaces/lte-issue-1/presence'), 'refuse');
});

test('every other write is refused: a delete, a workspace started, a resource saved', () => {
  assert.equal(tourWriteRule('DELETE', `${ API }/workspaces/lte-issue-1`), 'refuse');
  assert.equal(tourWriteRule('POST', `${ API }/workspaces`), 'refuse');
  assert.equal(tourWriteRule('PUT', '/v1/apps.deployments/default/web'), 'refuse');
  assert.equal(tourWriteRule('POST', '/v3/clusters/c-1?action=generateKubeconfig'), 'refuse');
  assert.equal(tourWriteRule('PUT', `${ API }/tours/x`), 'refuse');
});
