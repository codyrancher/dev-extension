// Deleting an Apps Plus installation that brought its own cluster: the cluster goes with it, and the installation
// stays in the list until the cluster is really gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../models/appsplus.io.appinstance.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace('export default class', 'return class');
const names = {
  FLEET_BUNDLE: 'bundle', FLEET_CLUSTER: 'fleet-cluster', PROVISIONING_CLUSTER: 'cluster', PROVISION_WORKSPACE: 'fleet-default',
  DEFAULT_WORKSPACE: 'fleet-local', BUNDLE_PREFIX: 'apps-plus-', CHANNEL: 'release',
};

const notFound = () => { throw Object.assign(new Error('gone'), { _status: 404 }); };

/**
 * An installation, `find(type, id)` answering its reads; `asked` is every delete, `patched` every finalizer patch.
 * `clusters` is the page's list of clusters, and `unseen` the types this person has no schema for.
 */
function installation({
  provisions = true, find = notFound, finalizers = ['foregroundDeletion'], clusters = [], unseen = [],
} = {}) {
  const asked = [];
  const patched = [];

  class Steve {
    linkFor() { return '/v1/appsplus.io.appinstances/rancher-one'; }
    async remove(opt) { asked.push(opt); }
    async patch(ops) { patched.push(ops[0].value); }
    get $getters() { return { schemaFor: (type) => (unseen.includes(type) ? null : { id: type }) }; }
    get $rootGetters() { return { 'management/haveAll': () => true, 'management/all': (type) => (type === 'cluster' ? clusters : []) }; }
    async $dispatch(action, { type, id }) {
      return action === 'findAll' ? [] : find(type, id);
    }
  }
  const Model = new Function('SteveModel', ...Object.keys(names), source)(Steve, ...Object.values(names));

  return Object.assign(new Model(), {
    asked, patched, spec: { provisionCluster: { enabled: provisions } },
    metadata: {
      name: 'rancher-one', uid: 'uid-1', deletionTimestamp: 'now', finalizers: ['appsplus.io/cleanup', ...finalizers],
    },
  });
}

/** A cluster of the installation's name (or `name`), its own unless `owner` says otherwise; `gone` counts its deletes. */
function cluster({ name = 'rancher-one', owner = 'uid-1', deletionTimestamp } = {}) {
  const it = {
    id: `fleet-default/${ name }`, deletes: 0, metadata: { name, namespace: 'fleet-default', deletionTimestamp, ownerReferences: owner ? [{ uid: owner }] : [] },
    async remove() { it.deletes += 1; },
  };

  return it;
}

test('one that brought a cluster is a foreground delete, since its own finalizer holds it until the cluster is gone', async() => {
  const cloud = installation();

  await cloud.remove();
  assert.deepEqual(cloud.asked, [{ url: '/v1/appsplus.io.appinstances/rancher-one?propagationPolicy=Foreground' }]);
  const plain = installation({ provisions: false });

  await plain.remove();
  assert.deepEqual(plain.asked, [{}], 'any other is deleted as before');
});

test('it is let go only once its cluster and its Bundles are not found, never on a read that failed', async() => {
  const down = () => { throw Object.assign(new Error('down'), { _status: 503 }); };
  const cases = [
    [(type) => (type === 'cluster' ? cluster() : notFound()), false],
    [(type) => (type === 'cluster' ? down() : notFound()), false],
    [(type) => (type === 'bundle' ? down() : notFound()), false],
    [notFound, true],
  ];

  for (const [find, released] of cases) {
    const it = installation({ find });

    assert.equal(await it.releaseWhenEmpty(), released);
    assert.deepEqual(it.patched, released ? [['foregroundDeletion']] : []);
  }
});

test('one on its way out from a plain delete: its cluster and then its Bundle are deleted, once each, or its machine runs on', async() => {
  const left = { cluster: cluster(), bundle: { ...cluster(), id: 'fleet-default/apps-plus-rancher-one' } };

  left.bundle.remove = async() => { left.bundle.deletes += 1; };
  const at = { cluster: 'fleet-default/rancher-one', bundle: 'fleet-default/apps-plus-rancher-one' };
  const it = installation({ finalizers: [], find: (type, id) => (id === at[type] && left[type]) || notFound() });

  for (const type of ['cluster', 'bundle']) {
    const one = left[type];

    assert.equal(await it.releaseWhenEmpty(), false);
    one.metadata.deletionTimestamp = 'now';
    assert.equal(await it.releaseWhenEmpty(), false);
    assert.equal(one.deletes, 1, type);
    left[type] = null;
  }
  assert.equal(await it.releaseWhenEmpty(), true);
});

test('what Kubernetes deletes itself, or was told to leave, is not deleted from here', async() => {
  const own = cluster();
  const find = (type) => (type === 'cluster' ? own : notFound());

  assert.equal(await installation({ find }).releaseWhenEmpty(), false, 'a foreground delete waits for it');
  assert.equal(await installation({ find, finalizers: ['orphan'] }).releaseWhenEmpty(), true, 'its cluster is to stay');
  assert.equal(own.deletes, 0);
});

test('a cluster of that name that was there before is neither deleted, waited for nor warned of', async() => {
  for (const owner of ['', 'uid-of-another']) {
    const other = cluster({ owner });
    const it = installation({ finalizers: [], clusters: [other], find: (type) => (type === 'cluster' ? other : notFound()) });

    assert.equal(await it.releaseWhenEmpty(), true);
    assert.equal(other.deletes, 0);
    assert.equal(it.takenCluster, '');
    assert.equal(it.confirmRemove, false);
  }
});

test('provision turned off, or another name given, after its cluster was made: deleting it still says so, and takes it', async() => {
  const own = cluster({ name: 'first-name' });
  const it = installation({ provisions: false, clusters: [cluster({ owner: '' }), own], find: (type, id) => (id === own.id ? own : notFound()) });

  assert.equal(it.confirmRemove, true, 'its name is asked for');
  assert.equal(it.takenCluster, 'first-name', 'and the dialog names it (apps-plus-delete-dialog)');
  await it.remove();
  assert.match(it.asked[0].url, /\?propagationPolicy=Foreground$/);
  assert.equal(await it.releaseWhenEmpty(), false, 'and it stays in the list until that one is gone');
  assert.equal(installation({ provisions: false }).confirmRemove, false);
  assert.equal(installation().confirmRemove, true, 'one it should have made, which no list shows');
  const form = fs.readFileSync(new URL('../edit/appsplus.io.appinstance.vue', import.meta.url), 'utf8');

  assert.match(form, /v-if="provisions \|\| value\.ownedCluster"/);
  assert.match(form, /dispatch\('management\/findAll', \{ type: PROVISIONING_CLUSTER \}\)/);
});

test('a person who may not read Bundles does not hold the row for ever', async() => {
  const refused = (type) => { throw new Error(`Unknown schema for type: ${ type }`); };

  assert.equal(await installation({ provisions: false, unseen: ['bundle'], find: refused }).releaseWhenEmpty(), true);
});
