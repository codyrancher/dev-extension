// What a playing guided tour lets the page send (tour-writes.mjs, held by tour-guard.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { tourWriteRule } from '../tour-writes.mjs';

const API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const AGG = '/k8s/clusters/local/apis/ext.dev.rancher.io/v1alpha1/devapis/prefs/proxy/github-user---1';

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

test('every other write is refused: a delete, a workspace started, a resource saved', () => {
  assert.equal(tourWriteRule('DELETE', `${ API }/workspaces/lte-issue-1`), 'refuse');
  assert.equal(tourWriteRule('POST', `${ API }/workspaces`), 'refuse');
  assert.equal(tourWriteRule('PUT', '/v1/apps.deployments/default/web'), 'refuse');
  assert.equal(tourWriteRule('POST', '/v3/clusters/c-1?action=generateKubeconfig'), 'refuse');
  assert.equal(tourWriteRule('PUT', `${ API }/tours/x`), 'refuse');
});
