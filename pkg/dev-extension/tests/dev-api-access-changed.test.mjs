// Access given or removed counts at the next request, in every dev-api: a "no" held for a minute drew half of Workbench
// for somebody who had just been let in, until they reloaded (V66). And the record keeps who removed it, and why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as people from '../dev-api/access-people.mjs';
import { callerClassFor, CALLER_CLASS_ADMIN_MS, CALLER_CLASS_UNPLACED_MS } from '../dev-api/caller-class.mjs';
import { personEnsure, personRecordParse } from '../dev-api/person-record.mjs';
import { routeGuardParse, routeGuardRule } from '../dev-api/route-guard.mjs';
import { meRecordRemoval } from '../me-record.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const GROUP = 'github_org://42';
const LEE = 'u-lee';
const RECORD = `/api/v1/namespaces/dev-u-${ LEE }/configmaps/person`;
const fail = (status) => Object.assign(new Error(`${ status }`), { status });

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `no ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** The handler of one of an administrator's routes, as server.mjs has it. */
function handler(head) {
  const start = server.indexOf(`  ${ head }`);

  assert.ok(start >= 0, `no ${ head }`);
  const text = server.slice(start, server.indexOf(", 'a'],\n", start));

  return text.slice(text.indexOf('async('));
}

/** A cluster of ClusterRoleBindings and Lee's record, and dev-api's own functions over it. */
function rig({ state = '', put = () => {}, scale = () => ({ spec: { replicas: 0 } }) } = {}) {
  const objects = new Map();
  const clock = { t: 1_000_000 };
  const k8s = async(url, { method = 'GET', body } = {}) => {
    const at = url.split('?')[0];

    if (at.includes('subjectaccessreviews')) {
      const { spec } = JSON.parse(body);
      const subjects = [...objects].filter(([key]) => key.includes('/clusterrolebindings/')).flatMap(([, crb]) => crb.subjects.map((s) => s.name));

      return { status: { allowed: spec.resourceAttributes.resource === 'devapis' && [spec.user, ...spec.groups].some((name) => subjects.includes(name)) } };
    }
    if (at.includes('/deployments/')) {
      return scale();
    }
    if (method === 'POST') {
      const o = JSON.parse(body);

      o.metadata.name ||= `${ o.metadata.generateName }1`;
      if (at.endsWith('/projects')) {
        // Rancher makes the project's namespace, which giving access waits for.
        o.status = { backingNamespace: o.metadata.name };
        objects.set(`/api/v1/namespaces/${ o.metadata.name }`, { metadata: { name: o.metadata.name } });
      }
      objects.set(`${ at }/${ o.metadata.name }`, o);

      return o;
    }
    if (method === 'DELETE') {
      return objects.delete(at) ? {} : Promise.reject(fail(404));
    }
    if (method === 'PUT') {
      put(at, objects);
      objects.set(at, JSON.parse(body));

      return {};
    }
    if (at.endsWith('/clusterrolebindings') || at.endsWith('/projects') || at.endsWith('/projectroletemplatebindings') || at.endsWith('/namespaces')) {
      return { items: [...objects].filter(([key]) => key.startsWith(`${ at }/`)).map(([, o]) => o) };
    }

    return objects.get(at) || Promise.reject(fail(404));
  };

  if (state) {
    objects.set(RECORD, { metadata: { name: 'person', namespace: `dev-u-${ LEE }` }, data: { 'person.json': JSON.stringify({ userId: LEE, owner: `local---${ LEE }`, state }) } });
  }
  const classes = () => callerClassFor({
    pods:      async() => [],
    instance:  async() => null,
    groups:    async() => [GROUP],
    review:    async(spec) => (await k8s('subjectaccessreviews', { method: 'POST', body: JSON.stringify({ spec }) })).status,
    workbench: async() => ({ verb: 'get', resource: 'devapis' }),
    now:       () => clock.t,
  });
  const callerClass = classes();
  const scope = {
    ...people,
    k8s,
    callerClass,
    migrationHash: (text) => text,
    accessPeopleGrantUser: async(o) => people.accessPeopleGrantUser(o),
    accessPeopleInstances: async() => [],
    accessPeopleConversationsOf: async() => [],
    accessPeopleTellOwners: async() => {},
    personMade:    async() => null,
    userIsAdmin:   async(uid) => uid === 'u-dana',
    meUsers:       { get: async() => [{ metadata: { name: 'u-dana' }, displayName: 'Dana Shah' }] },
    routeGuard:    { caller: async(req) => ({ username: req.who }) },
    failure:       (status, text) => Object.assign(new Error(text), { status }),
    routeGuardAdminReason: (req) => req.reason || '',
    accessPeopleSweepNow:  async() => null,
  };
  // eslint-disable-next-line no-new-func
  const made = new Function(...Object.keys(scope), `${ ['meNameOf', 'adminNameOf', 'accessPeopleChange', 'accessPeopleGrantUserNow', 'accessPeopleRevokeUserNow'].map(slice).join('\n') }
    return { grant: accessPeopleGrantUserNow, revoke: accessPeopleRevokeUserNow, setGroup: ${ handler('[\'PUT\', /^\\/people\\/group$/') }, addGroup: ${ handler('[\'POST\', /^\\/access\\/groups$/') } };`)(...Object.values(scope));

  return {
    ...made, objects, k8s, clock, classes, callerClass, dana: (reason = '') => ({ who: 'u-dana', reason }), record: () => JSON.parse(objects.get(RECORD).data['person.json']),
  };
}

const may = async(callerClass) => (await callerClass.rightsOf(LEE)).user;

for (const [what, give] of [
  ['by name', (r) => r.grant(LEE, 'Lee Doe', r.dana())],
  ['through a group', (r) => r.setGroup(null, null, { groupId: GROUP })],
  ['through one more group', (r) => r.addGroup(null, null, { groupId: GROUP })],
]) {
  test(`somebody given access ${ what } has it at their next request`, async() => {
    const r = rig();

    assert.equal(await may(r.callerClass), false);
    await give(r);
    assert.equal(await may(r.callerClass), true);
  });
}

test('somebody whose access was removed has none at their next request, also when the removal could not finish', async() => {
  for (const scale of [undefined, () => Promise.reject(fail(500))]) {
    const r = rig({ state: 'active', ...(scale ? { scale } : {}) });

    await r.grant(LEE, 'Lee Doe', r.dana());
    assert.equal(await may(r.callerClass), true);
    await r.revoke(LEE, {}, r.dana('left the team')).catch((e) => assert.equal(e.status, 502));
    assert.equal(await may(r.callerClass), false);
  }
});

test('another dev-api lets its held answers go when the record changes, and holds a no for seconds only', async() => {
  const r = rig({ state: 'active' });
  const other = r.classes();
  const kinds = {};
  // eslint-disable-next-line no-new-func
  const watch = new Function('kube', 'callerClass', 'PERSON_RECORD_SELECTOR', `${ slice('watchPeople') } return watchPeople;`)({ add: (kind, o) => (kinds[kind] = o) }, other, 'x');

  watch();
  assert.equal(await may(other), false);
  await r.grant(LEE, 'Lee Doe', r.dana());
  kinds.personRecords.onChange();
  assert.equal(await may(other), true);
  await r.revoke(LEE, {}, r.dana());
  assert.equal(await may(other), true, 'a yes is held');
  kinds.personRecords.onChange();
  assert.equal(await may(other), false);
  // A group says so on no record.
  await r.setGroup(null, null, { groupId: GROUP });
  r.clock.t += CALLER_CLASS_UNPLACED_MS + 1;
  assert.equal(await may(other), true);
  r.objects.clear();
  r.clock.t += CALLER_CLASS_ADMIN_MS - 1;
  assert.equal(await may(other), true, 'a yes for its minute');
});

test('GET /me refuses somebody without access, which puts the gate up, and answers while that could not be told', () => {
  const me = (caller) => routeGuardRule({ class: 'person', username: LEE, names: [`local---${ LEE }`], ...caller }, routeGuardParse('p:me'), null, { pathname: '/me' });

  assert.deepEqual([me({ admin: false, user: false }).pass, me({ admin: false, user: false }).status], [false, 403]);
  assert.deepEqual([{ admin: false, user: true }, { admin: false, user: null }, { admin: null, user: null }, { admin: true, user: true }].map((c) => me(c).pass), [true, true, true, true]);
  assert.doesNotMatch(slice('meAnswer'), /accessPeopleCheck/);
});

test('a removal keeps who and why where the person can read it, and giving access lets go of both', async() => {
  const r = rig({ state: 'active' });

  await r.revoke(LEE, {}, r.dana(' left the team '));
  assert.deepEqual(meRecordRemoval(r.objects.get(RECORD)), { by: 'Dana Shah', reason: 'left the team' });
  assert.deepEqual([r.record().state, r.record().removedBy], ['removed', 'u-dana']);
  await r.grant(LEE, 'Lee Doe', r.dana());
  assert.equal(meRecordRemoval(r.objects.get(RECORD)), null);
  assert.deepEqual([r.record().removedByName, r.record().removedReason, r.record().removedBy, r.record().removedAt], ['', '', '', '']);
  await r.revoke(LEE, {}, { who: 'u-nobody' });
  assert.deepEqual(meRecordRemoval(r.objects.get(RECORD)), { by: '', reason: '' }, 'an id is no name, and nobody typed a reason');
});

const sweep = (r) => people.accessPeopleRevocationSweep({ k8s: r.k8s, records: [{ userId: LEE, state: 'active' }], hasAccess: async() => false });

test('the sweep that finishes a removal, or comes just after one, leaves who and why', async() => {
  let stops = false;
  const r = rig({ state: 'active', scale: () => (stops ? { spec: { replicas: 0 } } : Promise.reject(fail(500))) });

  await assert.rejects(r.revoke(LEE, {}, r.dana('left the team')), (e) => e.status === 502);
  assert.equal(r.record().state, 'active', 'it is still to finish');
  stops = true;
  await sweep(r);
  assert.deepEqual(meRecordRemoval(r.objects.get(RECORD)), { by: 'Dana Shah', reason: 'left the team' });
  await sweep(r);
  assert.deepEqual(meRecordRemoval(r.objects.get(RECORD)), { by: 'Dana Shah', reason: 'left the team' });
  // Given again, then lost through a group: nobody's name stands for that one.
  await r.grant(LEE, 'Lee Doe', r.dana());
  await sweep(r);
  assert.deepEqual(meRecordRemoval(r.objects.get(RECORD)), { by: '', reason: '' });
});

test('a removal is written again after somebody else\'s write, and one that cannot be kept says so', async() => {
  let busy = 2;
  const r = rig({
    state: 'active',
    put:   (at) => {
      if (at === RECORD && busy-- > 0) {
        throw fail(409);
      }
    },
  });

  await r.revoke(LEE, {}, r.dana('left the team'));
  assert.deepEqual(meRecordRemoval(r.objects.get(RECORD)), { by: 'Dana Shah', reason: 'left the team' });
  busy = Infinity;
  await assert.rejects(r.revoke(LEE, {}, r.dana('again')), (e) => e.status === 502 && /could not be saved/.test(e.message));
});

test('a record that is active again by itself keeps nothing of the removal, and the People list reads who did it', async() => {
  const labels = { 'dev.rancher.io/kind': 'person-record', 'dev.rancher.io/user': LEE };
  const paths = { notes: '/n', automations: '/a', artifacts: '/f', githubStore: '/g' };
  let held = {
    metadata: { name: 'person', namespace: `dev-u-${ LEE }`, labels },
    data:     {
      'person.json': JSON.stringify({
        v: 1, userId: LEE, owner: `local---${ LEE }`, home: '/h', paths, state: 'removed', removedBy: 'u-dana', removedByName: 'Dana Shah', removedReason: 'left', removedAt: '2026-12-01T00:00:00Z', givenBy: 'u-dana',
      }),
    },
  };
  const listed = await people.accessPeopleList({
    k8s: async() => ({ items: [] }), records: [personRecordParse(held)], users: [{ metadata: { name: LEE }, displayName: 'Lee Doe' }, { metadata: { name: 'u-dana' }, displayName: 'Dana Shah' }],
  });
  const lee = (listed.users || listed.people).find((p) => p.userId === LEE);

  assert.deepEqual([lee.state, lee.removedBy, lee.removedOn], ['removed', 'Dana Shah', '2026-12-01T00:00:00Z']);
  const k8s = async(url, { method = 'GET', body } = {}) => {
    if (method === 'PUT' && url.endsWith('/configmaps/person')) {
      held = JSON.parse(body);
    }

    return url.endsWith('/configmaps/person') ? held : { metadata: { labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': LEE } } };
  };

  await personEnsure({ k8s, fs: {}, userId: LEE, back: true, reader: { name: 'x', namespace: 'dev-system' } });
  assert.equal(personRecordParse(held).state, 'active');
  assert.deepEqual([personRecordParse(held).removedByName, personRecordParse(held).givenBy], [undefined, 'u-dana']);
});

test('what is no record says nothing of a removal', () => {
  assert.deepEqual([null, {}, { data: { 'person.json': '{' } }, { data: { 'person.json': '{"state":"active","removedByName":"Dana Shah"}' } }].map(meRecordRemoval), [null, null, null, null]);
});
