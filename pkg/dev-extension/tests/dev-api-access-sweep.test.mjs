// The sweep that stops the pods of whoever lost Workbench access (S18) acts only on a certain no. It used to read a
// list of bindings that failed once, or a review the apiserver did not answer, as "nobody has access", which stopped
// everybody's agent and deleted their bindings; and it judged people without their Rancher groups, so a person given
// access through a group lost it within the minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callerClassFor } from '../dev-api/caller-class.mjs';
import * as people from '../dev-api/access-people.mjs';

const { accessPeopleBindings, accessPeopleRevocationSweep } = people;
const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const CRBS = '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings';
const GROUP = 'github_org://42';
const fail = (status) => Object.assign(new Error(`${ status }`), { status });

function slice(name) {
  const start = server.search(new RegExp(`^async function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `no ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** server.mjs's sweep over three people: `direct` bound by name, `member` through a Rancher group, `gone` neither. */
function rig({
  bindings = null, review = null, attribute = null, group = 'ui.example.internal/v1', instances = null, patch = null, projects = null, roles = null, unbind = null, records = true, now = () => Date.now(),
} = {}) {
  const deleted = [];
  const said = [];
  const removed = [];
  const owners = [];
  const attributeOf = attribute || ((uid) => (uid === 'member' ? { GroupPrincipals: { github: { items: [{ metadata: { name: GROUP } }] }, local: {} } } : null));
  const reviewed = (spec) => ({ allowed: spec.resourceAttributes.resource === 'devapis' && spec.resourceAttributes.group === 'ui.example.internal' && (spec.groups || []).includes(GROUP) });
  const k8s = async(url, init = {}) => {
    const { method = 'GET', body } = init;

    if (method === 'DELETE' && url.includes('/projectroletemplatebindings/') && unbind) {
      await unbind();
    }
    if (method === 'DELETE') {
      deleted.push(url.split('/').pop());

      return {};
    }
    if (url.startsWith(`${ CRBS }?`)) {
      return bindings ? bindings() : {
        items: [
          { metadata: { name: people.accessPeopleUserCrbName('direct') }, roleRef: { name: people.ACCESS_PEOPLE_CLUSTER_ROLE }, subjects: [{ kind: 'User', name: 'direct' }] },
          { metadata: { name: 'workbench-group-x', labels: { 'dev.rancher.io/kind': 'workbench-group' } }, roleRef: { name: people.ACCESS_PEOPLE_CLUSTER_ROLE }, subjects: [{ kind: 'Group', name: GROUP }] },
        ],
      };
    }
    if (url.includes('/subjectaccessreviews')) {
      const { spec } = JSON.parse(body);

      return { status: await (review || reviewed)(spec) };
    }
    if (url.includes('/userattributes/')) {
      return attributeOf(url.split('/').pop());
    }
    if (url.includes('/configmaps/')) {
      if (method === 'PUT' && JSON.parse(JSON.parse(body).data['person.json']).state === 'removed') {
        removed.push(url.split('/')[4]);
      }

      return { metadata: {}, data: { 'person.json': JSON.stringify({ state: 'active' }) } };
    }
    if (url.includes('/deployments/')) {
      return method === 'PATCH' && patch ? patch() : { spec: { replicas: 1 } };
    }
    if (url.includes('appinstances') && instances) {
      return instances();
    }
    if (url.includes('/projects?') && projects) {
      return projects();
    }
    if (url.includes('/projectroletemplatebindings')) {
      return roles();
    }
    if (url.includes('appinstances') || url.includes('/projects')) {
      return { items: [] };
    }
    throw fail(404);
  };
  const workbenchUse = new Function('aggHere', 'NAMESPACE', `${ slice('workbenchUse') } return workbenchUse;`)(async() => ({ groupVersion: typeof group === 'function' ? group() : group }), 'dev-system');
  const callerClass = callerClassFor({
    pods:      async() => [],
    instance:  async() => null,
    groups:    async(user) => people.accessPeopleGroupsIn(await k8s(`/apis/management.cattle.io/v3/userattributes/${ user }`)),
    review:    async(spec) => (await k8s('/apis/authorization.k8s.io/v1/subjectaccessreviews', { method: 'POST', body: JSON.stringify({ spec }) })).status,
    workbench: workbenchUse,
    now,
  });
  const run = new Function('k8s', 'people', 'callerClass', 'workbenchUse', 'accessPeopleBindings', 'accessPeopleRevocationSweep', 'INSTANCES', 'LABEL_WORKSPACE', 'NAMESPACE',
    'failure', 'console', 'projectMembersConversationsOf', 'accessPeopleTellOwners',
    `${ slice('accessPeopleInstances') } ${ slice('peopleRead') } ${ slice('accessPeopleConversationsOf') } ${ slice('accessPeopleSweepRun') } return accessPeopleSweepRun;`)(
    k8s, { people: async() => (records ? ['direct', 'member', 'gone'].map((userId) => ({ userId, owner: `local---${ userId }`, state: 'active' })) : null) }, callerClass, workbenchUse,
    accessPeopleBindings, accessPeopleRevocationSweep, '/apis/appsplus.io/v1alpha1/appinstances', 'dev.rancher.io/workspace', 'dev-system', (status, message) => Object.assign(new Error(message), { status }), { log: (line) => said.push(line) },
    async({ userId }) => [{ id: 'one', workspace: `lte-of-${ userId }` }], async(...told) => void owners.push(told));

  return {
    run: () => run().catch((e) => ({ failed: e.message, revoked: [] })), said, callerClass, deleted, removed, owners, k8s,
  };
}

test('only whoever has access by no way is taken for gone: not a direct binding, not a Rancher group\'s', async() => {
  const r = rig();
  const out = await r.run();

  assert.deepEqual(out.revoked.map((p) => p.userId), ['gone']);
  assert.deepEqual(r.deleted, [people.accessPeopleUserCrbName('gone')]);
  assert.deepEqual(r.removed, ['dev-u-gone'], 'recorded as removed, so the next sweep leaves them alone');
});

for (const [what, over] of [
  ['the bindings could not be listed', { bindings: () => Promise.reject(fail(503)) }],
  ['the apiserver did not answer a review', { review: () => Promise.reject(fail(500)) }],
  ['their Rancher groups could not be read', { attribute: () => Promise.reject(fail(403)) }],
  ['the workspaces could not be listed', { instances: () => Promise.reject(fail(503)) }],
  ['the aggregator\'s API group is not known yet', { group: '' }],
]) {
  test(`nobody loses anything while ${ what }`, async() => {
    const r = rig(over);
    const out = await r.run();

    assert.deepEqual([out.revoked, r.deleted], [[], []]);
  });
}

test('what could not be told is said, and records that could not be read are not nobody', async() => {
  const r = rig({ review: () => Promise.reject(fail(500)) });

  await r.run();
  assert.deepEqual(r.said, ['[dev-api] access-revoke: whether member, gone may still use Workbench could not be told, so they keep what they have until the next look']);
  assert.match((await rig({ records: false }).run()).failed, /^The people could not be read just now\./);
});

test('a caller who is somebody else\'s pod is judged with that person\'s Rancher groups, held until the rights are let go', async() => {
  let groups = [GROUP];
  const r = rig({ attribute: () => ({ GroupPrincipals: { github: { items: groups.map((name) => ({ metadata: { name } })) } } }) });

  assert.deepEqual(await r.callerClass.rightsOf('member'), { admin: false, user: true });
  groups = [];
  assert.equal((await r.callerClass.rightsOf('member')).user, true, 'held for the minute');
  r.callerClass.forgetRights();
  assert.equal((await r.callerClass.rightsOf('member')).user, false);
  assert.deepEqual(await r.callerClass.rightsOf(null), { admin: null, user: null });
});

test('somebody whose pods could not all be stopped is not recorded as removed, so they are stopped at the next look', async() => {
  let answers = false;
  const r = rig({ patch: () => (answers ? {} : Promise.reject(fail(500))) });

  await r.run();
  assert.deepEqual(r.removed, []);
  await assert.rejects(
    people.accessPeopleRevokeUser({ k8s: r.k8s, userId: 'gone', isAdmin: async() => false }),
    (e) => e.status === 502 && /still to be stopped or taken away: dev-u-gone\/agent/.test(e.message),
  );
  assert.deepEqual(r.removed, []);
  answers = true;
  await r.run();
  assert.deepEqual(r.removed, ['dev-u-gone']);
});

test('an answer from before the aggregator\'s group was known is no answer: nobody of a group is swept by it', async() => {
  let group = '';
  let at = 1_000_000;
  const r = rig({ group: () => group, now: () => at });

  assert.deepEqual(await r.callerClass.rightsOf('member'), { admin: false, user: null }, 'one of their pods calls while it is not');
  group = 'ui.example.internal/v1';
  at += 1_000;
  assert.deepEqual((await r.run()).revoked.map((p) => p.userId), ['gone'], 'what was answered then is not a no now');
  at += 10_000;
  assert.deepEqual(await r.callerClass.rightsOf('member'), { admin: false, user: true });
});

test('an administrator\'s no is not known without their groups, and a yes is a yes', async() => {
  let read = false;
  const r = rig({
    attribute: () => (read ? null : Promise.reject(fail(503))),
    review:    (spec) => ({ allowed: spec.user === 'direct' }),
  });

  assert.deepEqual(await r.callerClass.rightsOf('member'), { admin: null, user: null });
  assert.deepEqual(await r.callerClass.rightsOf('direct'), { admin: true, user: true });
  const isAdmin = new Function('callerClass', `${ slice('userIsAdmin') } return userIsAdmin;`)(r.callerClass);

  assert.equal(await isAdmin('member'), null, 'what the VPN\'s list and Remove access wait for');
  read = true;
  r.callerClass.forgetRights();
  assert.equal(await isAdmin('member'), false);
});

const PROJECT = { items: [{ metadata: { name: 'p-gone', labels: { 'dev.rancher.io/user': 'u-alex' } }, status: { backingNamespace: 'local-p-gone' } }] };
const ROLES = { items: [['one', 'gone'], ['two', 'member']].map(([name, userName]) => ({ metadata: { name }, userName, roleTemplateName: 'workbench-collaborator' })) };

for (const [what, over, said] of [
  ['people\'s projects could not be listed', { projects: () => Promise.reject(fail(504)) }, 'their roles in people\'s projects'],
  ['a project\'s roles could not be listed', { projects: () => PROJECT, roles: () => Promise.reject(fail(500)) }, 'the roles in project p-gone'],
  ['their role could not be taken away', { projects: () => PROJECT, roles: () => ROLES, unbind: () => Promise.reject(fail(500)) }, 'their role in project p-gone'],
]) {
  test(`somebody is not recorded as removed while ${ what }`, async() => {
    const r = rig(over);

    await r.run();
    assert.deepEqual(r.removed, []);
    const done = await people.accessPeopleRevokeWorkloads({ k8s: r.k8s, userId: 'gone' });

    assert.deepEqual(done.unfinished, [said]);
    assert.ok(!done.removedBindings.some((b) => b.startsWith('Project')), 'and nothing is said to be gone that is not');
  });
}

test('a role that is gone already, or a cluster without projects, is nothing left to do', async() => {
  for (const over of [{ projects: () => Promise.reject(fail(404)) }, { projects: () => PROJECT, roles: () => ROLES, unbind: () => Promise.reject(fail(404)) }]) {
    const r = rig(over);

    await r.run();
    assert.deepEqual(r.removed, ['dev-u-gone']);
  }
  const r = rig({
    projects: () => PROJECT, roles: () => ROLES, instances: () => ({ items: [{ metadata: { name: 'lte-of-gone', labels: { 'dev.rancher.io/owner': 'local---u-alex' } }, spec: {} }] }),
  });

  await r.run();
  assert.deepEqual(r.deleted.slice(-1), ['one'], 'their own role alone');
  assert.deepEqual(r.owners, [['gone', [{ ownerUserId: 'u-alex', ended: 1 }]]], 'and whose it was is told');
});
