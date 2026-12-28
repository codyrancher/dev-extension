// Settings, People: whoever's access was removed was never in the list (only people in force were asked for), so
// nobody could give it back or delete what is kept of them there; everybody's agent said Stopped, whatever it did, so
// it could not be stopped either; and the person who removed somebody was a user id.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { accessPeopleCheck, accessPeopleList } from '../dev-api/access-people.mjs';
import { prefsPatchCheck } from '../prefs-patch.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const failure = (status, message) => Object.assign(new Error(message), { status });
const RECORDS = [
  { userId: 'u-a', owner: 'local---u-a', state: 'active', agentPod: 'dev-agents/agent' },
  { userId: 'u-b', owner: 'local---u-b', state: 'active' },
  { userId: 'u-c', owner: 'local---u-c', state: 'removed', removedBy: 'u-a' },
  { userId: 'u-d', owner: 'local---u-d', state: 'restored' },
];
const USERS = ['a', 'b', 'c', 'd'].map((id) => ({ metadata: { name: `u-${ id }` }, username: `user-${ id }`, displayName: `Person ${ id.toUpperCase() }` }));

function slice(name) {
  const start = server.search(new RegExp(`^async function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `no ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** GET /people as server.mjs answers it, with each agent pod's look by namespace. */
function list({ records = RECORDS, looks = {} } = {}) {
  const names = ['meUsers', 'k8s', 'INSTANCES', 'LABEL_WORKSPACE', 'peopleRecordsNow', 'people', 'failure', 'accessPeopleList', 'userIsAdmin', 'agentPlacesAdopted', 'AGENT_NAMESPACE', 'personPodNamespace', 'personPodLook'];

  return new Function(...names, `${ slice('accessPeopleInstances') } ${ slice('accessPeopleAgentState') } ${ slice('accessPeopleListNow') } return accessPeopleListNow();`)(
    { get: async() => ({ items: USERS }) }, async() => ({ items: [] }), '/apis/appsplus.io/v1alpha1/appinstances', 'dev.rancher.io/workspace', async() => records,
    { people: async() => (records || []).filter((r) => r.state === 'active') }, failure, accessPeopleList, async(uid) => uid === 'u-a',
    (r) => r.agentPod === 'dev-agents/agent', 'dev-agents', (r) => `dev-u-${ r.userId }`,
    async(namespace) => {
      const look = looks[namespace];

      if (look === undefined) {
        throw failure(500, 'no answer');
      }

      return look ? { deployment: {}, state: { state: look } } : { deployment: null, state: { state: 'stopped' } };
    });
}

test('the list has who was removed, by whom, and how each agent is doing', async() => {
  const { people } = await list({ looks: { 'dev-agents': 'running', 'dev-u-u-b': 'no-room', 'dev-u-u-c': null } });
  const seen = Object.fromEntries(people.map((p) => [p.userId, [p.state, p.agentState]]));

  assert.deepEqual(seen, { 'u-a': ['active', 'running'], 'u-b': ['active', 'failing'], 'u-c': ['removed', 'never'] });
  assert.equal(people.find((p) => p.userId === 'u-c').removedBy, 'Person A');
});

test('an agent whose pod could not be read has no state, and people who could not be read are not an empty list', async() => {
  const { people } = await list({ looks: { 'dev-agents': 'restarting', 'dev-u-u-c': null } });

  assert.equal(people.find((p) => p.userId === 'u-a').agentState, 'starting');
  assert.equal('agentState' in people.find((p) => p.userId === 'u-b'), false);
  await assert.rejects(list({ records: null }), (e) => e.status === 503);
});

test('somebody whose access was removed is told so: GET /access/check reads every record', () => {
  const route = server.slice(server.indexOf("['GET', /^\\/access\\/check$/"), server.indexOf("}, 'p:gate'],"));

  assert.match(route, /peopleRecordsNow\(\)/);
  assert.equal(accessPeopleCheck({ caller: { class: 'person', user: false, username: 'u-c' }, record: RECORDS[2] }).removed, true);
});

test('the tours a person has played are a preference the page may save', () => {
  assert.equal(prefsPatchCheck([{ op: 'add', path: 'playedTours', value: 'machines' }]), '');
});
