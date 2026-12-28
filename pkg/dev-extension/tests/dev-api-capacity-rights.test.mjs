// What dev-api may do for the overload guard and the governor (designs/capacity/api.md): the governor runs against its
// made-up cluster, and every call it makes is held against the ClusterRole as api-bootstrap.ts writes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rig } from './capacity-rig.mjs';
import { read } from './sfc-mount-rig.mjs';
import { installCreates, installCreatesText } from '../install-objects.mjs';
import { devSettingsFrom } from '../dev-settings.mjs';
import { capacitySettingsFrom } from '../capacity.mjs';

/** dev-api's ClusterRole's rules, evaluated from api-bootstrap.ts as written. */
function devApiRules() {
  const source = read('api-bootstrap.ts');
  const role = source.slice(source.indexOf("await ensureApiRules('rbac.authorization.k8s.io.clusterroles', API_NAME, {"), source.indexOf("await ensureApi('rbac.authorization.k8s.io.clusterrolebindings', null, API_NAME, {"));

  // eslint-disable-next-line no-new-func
  return new Function('API_NAME', `return ${ role.slice(role.indexOf('rules:') + 'rules:'.length, role.lastIndexOf('],') + 1) };`)('dev-api');
}

const RULES = devApiRules();
const allowed = (verb, resource) => RULES.some((r) => r.apiGroups.includes('') && !r.resourceNames && r.resources.includes(resource) && r.verbs.includes(verb));

/** "verb resource" as RBAC sees a call of dev-api's; '' for the list of what the apiserver serves, which anyone may read. */
function asks(call) {
  const [method, url] = call.split(' ');
  const [resource, name, sub] = url.replace(/\?.*$/, '').replace(/^\/api\/v1\/?(namespaces\/[^/]+\/)?/, '').split('/');
  const verb = { GET: name ? 'get' : 'list', PATCH: 'patch', POST: 'create', PUT: 'update' }[method];

  return resource && `${ verb } ${ sub ? `${ resource }/${ sub }` : resource }`;
}

test('a full machine of two nodes: every call the guard and the governor make is one the ClusterRole allows', async() => {
  const world = rig({ nodes: [{ name: 'node-1', cores: 12 }, { name: 'node-2', cores: 12 }] });
  const dev = world.process();

  for (let i = 1; i <= 8; i++) {
    world.pod(`lte-w${ i }`, 4);
  }
  await world.run(dev, 180_000);
  assert.ok(world.patches.length > 0, 'something was slowed');

  const made = [...new Set(world.calls.map(asks).filter(Boolean))];

  assert.ok(['list nodes', 'patch pods/resize', 'list pods'].every((a) => made.includes(a)), made.join(', '));
  assert.deepEqual(made.filter((a) => !allowed(...a.split(' '))), [], 'refused');
  // The kubelet asks the apiserver whether the caller may `get` its `nodes/stats` for this path.
  assert.match(world.asked.url, /^https:\/\/[^/]+:10250\/stats\/summary/);
  assert.equal(world.asked.authorization, 'Bearer sa-token');
  assert.ok(allowed('get', 'nodes/stats'));
});

test('and nothing wider: no way to run a command through a node, to change a node, or to resize other than by a patch', () => {
  const rights = RULES.flatMap((r) => r.resources.flatMap((resource) => r.verbs.map((verb) => `${ verb } ${ resource }`)));

  assert.deepEqual(rights.filter((r) => / (nodes|pods\/resize)/.test(r)).sort(), ['get nodes', 'get nodes/stats', 'list nodes', 'patch pods/resize']);
  assert.deepEqual(rights.filter((r) => r.includes('*')), []);
});

test('the list of what setup creates says it, in the card and in the text for an approver', () => {
  const said = /reads how busy this Rancher's nodes are\. When they are full, it has new work wait and slows the largest workspaces until there is room\./;

  assert.match(installCreates().find((i) => i.objects.some((o) => o.kind === 'ClusterRole' && o.name === 'dev-api')).text, said);
  assert.match(installCreatesText(), said);
});

test('the setting `capacity` reaches the guard as it was saved, and unset or unreadable it is the defaults', () => {
  const of = (data) => capacitySettingsFrom(devSettingsFrom(data).capacity);

  assert.deepEqual(of({ capacity: '{"governor":"off","fullAt":95}' }), { ...of({}), governor: 'off', fullAt: 95 });
  assert.deepEqual(of({ capacity: 'not JSON' }), of({}));
  assert.equal(of({}).governor, 'on');
});
