// The finalizer that keeps an Installation in the list until what it made is gone, through Rancher's own model and its
// real save (rancher-rig.mjs): Rancher takes `metadata.finalizers` out of all it writes, so a form's Save took it off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load } from './rancher-rig.mjs';

const CLEANUP = 'appsplus.io/cleanup';
const AT = '/v1/appsplus.io.appinstances/shop';
const Model = load('./models/appsplus.io.appinstance.js').default;
const copy = (it) => JSON.parse(JSON.stringify(it));

/**
 * One Installation in a Rancher kept in memory: `live` the object there, or null; `calls` what was asked of it. A PUT
 * replaces the object and a PATCH does what it says, as Kubernetes does. `refuse` fails a method.
 */
function rancher(live, { refuse = '' } = {}) {
  const server = { live, calls: [] };
  const fail = (_status) => Promise.reject(Object.assign(new Error(`HTTP ${ _status }`), { _status }));
  const links = { self: AT, view: AT, update: AT };
  const answer = () => ({ ...copy(server.live), id: 'shop', type: 'appsplus.io.appinstance', links, _status: 200 });

  async function dispatch(action, payload) {
    if (action === 'load') {
      return payload.existing ? Object.assign(payload.existing, payload.data) : null;
    }
    if (action === 'find') {
      return server.live ? answer() : fail(404);
    }
    const { method, data } = payload.opt;

    server.calls.push(method.toUpperCase());
    if (method === refuse) {
      return fail(403);
    }
    if (method === 'delete') {
      return {};
    }
    if (method === 'patch') {
      for (const { op, path, value } of data) {
        assert.deepEqual([op, path], ['add', '/metadata/finalizers']);
        server.live.metadata.finalizers = value;
      }
    } else {
      const sent = typeof data === 'string' ? load('js-yaml').load(data) : copy(data);

      server.live = { metadata: { uid: 'uid-1', ...sent.metadata }, spec: sent.spec };
    }

    return answer();
  }
  const schema = { linkFor: () => '/v1/appsplus.io.appinstances', followLink: (_, opt) => dispatch('request', { opt: { ...opt, method: opt.method.toLowerCase() } }) };
  const getters = { schemaFor: () => schema, keyFieldForType: () => 'id' };
  const model = (data) => Object.assign(new Model(data, { dispatch, getters, rootGetters: { 'management/all': () => [] } }), {
    reconcile: async() => server.calls.push('reconcile'),
  });

  return { server, model, open: () => model(answer()) };
}

const object = (metadata = {}) => ({ metadata: { name: 'shop', uid: 'uid-1', ...metadata }, spec: { app: 'web', targets: [] } });
const finalizers = ({ server }) => server.live.metadata.finalizers || [];

test('saved in its form, an Installation still has its finalizer, and any that somebody else put there', async() => {
  const shop = rancher(object({ finalizers: ['other/keep', CLEANUP] }));

  await shop.open().save();
  assert.deepEqual(finalizers(shop), ['other/keep', CLEANUP]);
  assert.deepEqual(shop.server.calls, ['PUT', 'PATCH', 'reconcile'], 'before anything is made for it');
});

test('one made in the form has it from the start, and so has one made or changed as YAML', async() => {
  const made = rancher(null);

  await made.model({ type: 'appsplus.io.appinstance', ...object({ uid: undefined }) }).save();
  assert.deepEqual(finalizers(made), [CLEANUP]);
  const yaml = 'metadata:\n  name: shop\nspec:\n  app: web\n';

  for (const shop of [rancher(null), rancher(object({ finalizers: [CLEANUP] }))]) {
    const it = shop.server.live ? shop.open() : shop.model({ type: 'appsplus.io.appinstance', ...object({ uid: undefined }) });

    await it.saveYaml(yaml);
    assert.deepEqual(finalizers(shop), [CLEANUP]);
  }
});

test('one that lost it gets it back at its next save, or as it is deleted', async() => {
  const saved = rancher(object());

  await saved.open().save();
  assert.deepEqual(finalizers(saved), [CLEANUP]);
  const deleted = rancher(object());

  await deleted.open().remove();
  assert.deepEqual(finalizers(deleted), [CLEANUP]);
  assert.deepEqual(deleted.server.calls, ['PATCH', 'DELETE']);
  const held = rancher(object({ finalizers: [CLEANUP] }));

  await held.open().remove();
  assert.deepEqual(held.server.calls, ['DELETE'], 'nothing is written where it is');
});

test('it is never put on one already on its way out, and a refused patch stops neither a save nor a delete', async() => {
  const leaving = rancher(object({ deletionTimestamp: 'now', finalizers: ['foregroundDeletion'] }));

  await leaving.open().remove();
  assert.deepEqual(leaving.server.calls, ['DELETE']);
  const refused = rancher(object(), { refuse: 'patch' });

  await refused.open().save();
  await refused.open().remove();
  assert.deepEqual(refused.server.calls, ['PUT', 'PATCH', 'reconcile', 'PATCH', 'DELETE']);
});
