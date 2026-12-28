// What a person is told as they delete an Installation: Rancher's own delete dialog, its name field and its buttons as
// they ship (rancher-rig.mjs), with Workbench's part for the type in it. The warning was a model's `warnDeletionMessage`,
// which Rancher hands to a slot its field does not have, so a cluster went without a word of it.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { PKG, Vue, flush } from './sfc-mount-rig.mjs';
import { load, mountRancher, rancherStore, SHELL } from './rancher-rig.mjs';

const TYPE = 'appsplus.io.appinstance';
const CLUSTER = 'provisioning.cattle.io.cluster';
const Model = load('./models/appsplus.io.appinstance.js').default;
const PromptRemove = load('@shell/components/PromptRemove').default;
let shown = null;

/**
 * The dialog up over these Installations, which are Workbench's own model on Rancher's: `cluster` is one it still owns,
 * whatever its form says by now. `clusters` is how the list of clusters is: here already ('read'), refused as the dialog
 * asks for it ('refused'), or never answered ('waiting'). `parts` false is a Rancher that finds none of Workbench's for
 * the type.
 */
async function dialog(rows, { parts = true, clusters = 'read', remove = async() => undefined } = {}) {
  const actionMenu = load('@shell/store/action-menu');
  const reads = [];
  const deleted = [];
  const list = Vue.reactive({ read: clusters === 'read' });
  const owned = rows.filter((row) => row.cluster).map((row) => ({ metadata: { name: row.cluster, namespace: 'fleet-default', ownerReferences: [{ uid: `uid-${ row.name }` }] } }));
  const store = rancherStore({
    getters: {
      'management/all':                   () => (type) => (list.read && type === CLUSTER ? owned : []),
      'management/haveAll':               () => (type) => type === CLUSTER && list.read,
      'type-map/importCustomPromptRemove': () => () => (parts ? Vue.defineAsyncComponent(async() => load(`./promptRemove/${ TYPE }.vue`)) : null),
      'type-map/hasCustomPromptRemove':    () => (type) => parts && type === TYPE,
      'type-map/labelFor':                 () => (schema, count) => (count === 1 ? 'Installation' : 'Installations'),
      'type-map/isSpoofed':                () => () => false,
    },
    modules:  { 'action-menu': { namespaced: true, state: actionMenu.state(), mutations: actionMenu.mutations } },
    dispatch: async(action, { type }) => {
      reads.push([action, type]);
      if (clusters === 'refused') {
        throw new Error('HTTP 503');
      }

      return clusters === 'waiting' ? new Promise(() => {}) : [];
    },
  });
  const installation = ({ name, provisions = false }) => {
    const it = new Model({ type: TYPE, id: name, metadata: { name, uid: `uid-${ name }` }, spec: { app: 'web', provisionCluster: { enabled: provisions } } }, {
      dispatch: async() => null, getters: { schemaFor: () => ({}) }, rootGetters: store.getters, rootState: store.state,
    });

    if (!parts) {
      Object.defineProperty(it, 'warnDeletionMessage', { value: 'This also deletes shop-cluster' });
    }

    return Object.assign(it, {
      currentRouter: () => ({ push() {} }),
      remove:        async() => {
        await remove(name);
        deleted.push(name);
      },
    });
  };

  shown = mountRancher(PromptRemove, { store });
  store.commit('action-menu/togglePromptRemove', rows.map(installation));
  for (let i = 0; i < 5; i++) {
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const { modals } = shown;
  const field = () => modals.querySelector('[data-testid="prompt-remove-input"]');

  const text = () => modals.textContent.replace(/\s+/g, ' ').trim();

  return {
    reads,
    deleted,
    list,
    field,
    text,
    /** The name Rancher asks for: with several rows, that of one of them by chance. */
    wanted: () => /Enter (\S+) below to confirm:/.exec(text())?.[1],
    button: () => modals.querySelector('[data-testid="prompt-remove-confirm-button"]'),
    /** Whether `words` are drawn before the name field. */
    above(words) {
      const at = [...modals.querySelectorAll('*')].filter((el) => el.textContent.replace(/\s+/g, ' ').includes(words)).at(-1);

      return !!at && !!(at.compareDocumentPosition(field()) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    },
    async type(name) {
      field().value = name;
      field().dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    },
    async press() {
      this.button().click();
      await flush(20);
    },
  };
}

afterEach(() => {
  shown?.unmount();
  shown = null;
});

test('an Installation with its own cluster: the dialog names the cluster and says it goes, above the name to type', async() => {
  const it = await dialog([{ name: 'shop', cluster: 'shop-cluster' }]);

  assert.match(it.text(), /You are attempting to delete the Installation shop\./);
  assert.ok(it.above('This also deletes the cluster shop-cluster and everything running on it, including anything deployed there by someone else.'), it.text());
  assert.match(it.text(), /Enter shop below to confirm:/);
  assert.equal(it.button().disabled, true);
  await it.type('shop');
  assert.equal(it.button().disabled, false);
  await it.press();
  assert.deepEqual(it.deleted, ['shop'], 'and Rancher deletes it as before');
  assert.deepEqual(it.reads[0], ['management/findAll', 'provisioning.cattle.io.cluster'], 'its cluster is known whatever page this is');
});

test('one with no cluster of its own is named, and nothing is said of a cluster', async() => {
  const it = await dialog([{ name: 'shop' }]);

  assert.equal(it.field(), null);
  assert.match(it.text(), /You are attempting to delete the Installation shop\./);
  assert.doesNotMatch(it.text(), /cluster/);
  assert.equal(it.button().disabled, false);
});

test('several at once: every cluster that goes is named, and a name asked for, whichever row it is of', async() => {
  const plain = { name: 'web' };
  const shop = { name: 'shop', cluster: 'shop-cluster' };
  const blog = { name: 'blog', cluster: 'blog-cluster' };

  for (const [rows, said] of [
    [[plain, shop], 'This also deletes the cluster shop-cluster and everything running on it,'],
    [[shop, plain], 'This also deletes the cluster shop-cluster and everything running on it,'],
    [[shop, blog], 'This also deletes the clusters shop-cluster and blog-cluster and everything running on them,'],
    [[plain, shop, blog, { name: 'api', cluster: 'api-cluster' }], 'This also deletes the clusters shop-cluster, blog-cluster and api-cluster and everything running on them,'],
  ]) {
    const it = await dialog(rows);
    const names = rows.map(({ name }) => name);

    assert.ok(it.above(said), it.text());
    assert.ok(names.includes(it.wanted()), it.text());
    assert.equal(it.button().disabled, true, `${ names }: not on a press alone`);
    await it.type(it.wanted());
    assert.equal(it.button().disabled, false);
    await it.press();
    assert.deepEqual(it.deleted, names);
    shown.unmount();
    shown = null;
  }
});

test('several with no cluster among them: no name is asked for and nothing is said of a cluster', async() => {
  const it = await dialog([{ name: 'web' }, { name: 'docs' }]);

  assert.equal(it.field(), null);
  assert.equal(it.wanted(), undefined);
  assert.doesNotMatch(it.text(), /cluster/);
  assert.equal(it.button().disabled, false);
});

test('the list of clusters not read: that is said and a name asked for, until it is here', async() => {
  const unread = 'Workbench could not check whether this also deletes a cluster. If it does, everything running on that cluster goes too.';

  for (const [clusters, said] of [['refused', unread], ['waiting', 'Checking whether this also deletes a cluster…']]) {
    // The second is one that turned provisioning off and still owns its cluster, which only the list would say.
    for (const rows of [[{ name: 'web' }], [{ name: 'web' }, { name: 'shop', cluster: 'shop-cluster' }]]) {
      const it = await dialog(rows, { clusters });

      assert.ok(it.above(said), it.text());
      assert.equal(it.button().disabled, true, clusters);
      await it.type(it.wanted());
      assert.equal(it.button().disabled, false, 'it can still be deleted');

      it.list.read = true;
      await flush();
      assert.ok(!it.text().includes(said), it.text());
      assert.equal(!!it.field(), rows.length > 1, 'and once the list is here, only for a cluster');
      assert.equal(it.text().includes('shop-cluster'), rows.length > 1);
      shown.unmount();
      shown = null;
    }
  }

  const it = await dialog([{ name: 'shop', provisions: true }], { clusters: 'refused' });

  assert.ok(it.above('This also deletes the cluster shop and everything running on it,'), 'one whose form asks for a cluster names it with no list');
  assert.ok(!it.text().includes(unread));
  assert.equal(it.button().disabled, true);
});

test('why a delete failed is said, with a name to type or without', async() => {
  for (const cluster of ['shop-cluster', '']) {
    const it = await dialog([{ name: 'shop', cluster }], {
      remove: async() => {
        throw new Error('admission webhook refused it');
      },
    });

    if (cluster) {
      await it.type('shop');
    }
    await it.press();
    assert.match(it.text(), /admission webhook refused it/);
    assert.deepEqual(it.deleted, []);
    shown.unmount();
    shown = null;
  }
});

test('Rancher alone shows no warning beside a name to type, which is why the type has its own part', async() => {
  const it = await dialog([{ name: 'shop', cluster: 'shop-cluster' }], { parts: false });

  assert.ok(it.field());
  assert.doesNotMatch(it.text(), /shop-cluster/);
});

test('the build registers it for the type', () => {
  const generated = createRequire(import.meta.url)(path.join(SHELL, 'pkg/auto-import.js')).generateTypeImport('@pkg/dev-extension', PKG);

  assert.match(generated, /register\('promptRemove', 'appsplus\.io\.appinstance', \(\) => import\(.*'@pkg\/dev-extension\/promptRemove\/appsplus\.io\.appinstance\.vue'\)\)/);
});

test('no words with an apostrophe, a quote or an angle bracket: Rancher\'s `t` in a template writes them as entities', () => {
  const bad = [];
  const look = (words, at) => Object.entries(words).forEach(([key, text]) => (
    typeof text === 'object' && text ? look(text, `${ at }${ key }.`) : /[&<>"']/.test(String(text)) && bad.push(at + key)
  ));

  look(load('./l10n/en-us.yaml').default, '');
  assert.deepEqual(bad, []);
});

test('what the dialog says comes with the page: read at the first Delete, it was gone after an update, and a cluster went without a word', () => {
  assert.match(fs.readFileSync(path.join(PKG, 'main.ts'), 'utf8'), /^import '\.\/promptRemove\/appsplus\.io\.appinstance\.vue';$/m);
});
