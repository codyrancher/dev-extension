// A cluster that hosts a workspace runs a dev-api of its own: ensureWorkspaceApi(cluster), run whole, writes every
// object there. Three of its creates named no cluster and went to this Rancher's own, where they already existed, so
// another cluster got dev-api's source and roles but no Deployment, no Service and no `edit` binding.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'api-bootstrap.ts'), 'utf8');

/** ensureWorkspaceApi as it ships; every other name in it is a stub, and each stub that writes keeps what it was given. */
async function writesFor(cluster) {
  const at = source.indexOf('export async function ensureWorkspaceApi(');
  const text = stripTypeScriptTypes(source.slice(at, source.indexOf('\n}\n', at) + 3).replace('export ', ''));
  const writes = [];
  const known = {
    clusterBase: (c) => `/k8s/clusters/${ c }`, activeBase: () => '/k8s/clusters/local', DEFAULT_CLUSTER: 'local', DEV_SYSTEM_NAMESPACE: 'dev-system', API_NAME: 'dev-api', nodeUsersOnPod: () => ({}), gzipBase64: async() => '', sourceAnnotations: () => ({}),
  };
  // `ensure` is the page's own: with no cluster named it writes to the one the page is on.
  const ensure = async(type, namespace, name, body, base = known.activeBase()) => {
    writes.push({ what: `${ type }/${ name }`, base });
  };
  const stub = (name) => async(...args) => {
    writes.push({ what: name, base: args.find((a) => typeof a === 'string' && a.startsWith('/k8s/')) || (name === 'ensureExternalServicesApi' ? `/k8s/clusters/${ args[0] || 'local' }` : '') });

    return true;
  };
  const scope = new Proxy({ ...known, ensure }, {
    has: (t, key) => typeof key === 'string' && (key in t || !(key in globalThis)),
    get: (t, key) => (key in t ? t[key] : (/^(?:ensure|roll|reconcile|drop)/.test(String(key)) ? stub(key) : (typeof key === 'string' ? key : undefined))),
  });
  // eslint-disable-next-line no-new-func
  const run = new Function('scope', `with (scope) { return (${ text.replace('async function ensureWorkspaceApi', 'async function') }); }`)(scope);

  await run(cluster);

  return writes;
}

test('dev-api on another cluster is installed there whole: nothing of it goes to this Rancher\'s own cluster', async() => {
  const writes = await writesFor('c-m-abc');

  assert.deepEqual(writes.filter((w) => w.base !== '/k8s/clusters/c-m-abc'), []);
  for (const what of ['apps.deployments/dev-api', 'services/dev-api', 'rbac.authorization.k8s.io.clusterrolebindings/dev-api', 'rbac.authorization.k8s.io.clusterrolebindings/dev-api-edit']) {
    assert.ok(writes.some((w) => w.what === what), what);
  }
  assert.equal(writes.some((w) => w.what === 'ensureUiAggregatorApi'), false, 'the aggregated API is this Rancher\'s own only');
});

test('with no cluster named it is this Rancher\'s own, with its aggregated API', async() => {
  const writes = await writesFor('');

  assert.deepEqual(writes.filter((w) => w.base !== '/k8s/clusters/local').map((w) => w.what), ['ensureUiAggregatorApi']);
  assert.ok(writes.some((w) => w.what === 'apps.deployments/dev-api'));
});
