// A person's Rancher project, and their record as access is given: what could not be read or written was taken for
// nothing there. A list that failed made a second project beside the first, a record that was not written left somebody
// refused who had just been given access, and an Owner role an administrator gave by hand was taken away.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { accessPeopleGrantUser, accessPeopleList } from '../dev-api/access-people.mjs';
import { personProjectEnsure } from '../dev-api/person-project.mjs';
import { projectMembersLoadAll } from '../dev-api/project-members.mjs';
import { apiserver, INSTANCES, membersParts, owned, person } from './members-rig.mjs';

const PROJECTS = '/apis/management.cattle.io/v3/namespaces/local/projects';
const RECORD = '/api/v1/namespaces/dev-u-u-a/configmaps/person';
const rolesAt = (name) => `/apis/management.cattle.io/v3/namespaces/local-${ name }/projectroletemplatebindings`;
const labels = { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': 'u-a' };

/** Rancher and u-a's record, with the projects `having`. */
function rancher({ having = [], state = 'active' } = {}) {
  const api = apiserver();
  const ensure = () => personProjectEnsure({
    k8s: api.k8s, userId: 'u-a', displayName: 'A', syncAdmission: false, pollTimeoutMs: 0,
  });
  const project = (name) => api.kept.set(`${ PROJECTS }/${ name }`, { metadata: { name, labels }, status: { backingNamespace: `local-${ name }` } });
  const role = (at, name, userName, roleTemplateName) => api.kept.set(`${ rolesAt(at) }/${ name }`, { metadata: { name }, userName, roleTemplateName });
  const names = (at) => [...api.kept.keys()].filter((p) => p.startsWith(`${ at }/`)).map((p) => p.split('/').pop()).sort();

  having.forEach(project);
  api.kept.set(RECORD, { metadata: { name: 'person' }, data: { 'person.json': JSON.stringify({ v: 1, ...person('u-a'), state }) } });

  return {
    ...api, api, ensure, role, projects: () => names(PROJECTS), roles: (at) => names(rolesAt(at)), record: () => JSON.parse(api.kept.get(RECORD).data['person.json']),
  };
}

test('projects that could not be listed are not none: no second one is made', async() => {
  const c = rancher({ having: ['p-a'] });

  c.api.refuse = (method, at) => (at.startsWith(`${ PROJECTS }?`) ? 504 : 0);
  await assert.rejects(c.ensure(), { status: 504 });
  assert.deepEqual([c.projects(), c.writes], [['p-a'], []]);
  c.api.refuse = () => 0;
  assert.equal((await c.ensure()).projectId, 'p-a');
  assert.deepEqual(c.roles('p-a'), ['wb-workbench-owner-u-a']);
});

test('a grant and a look at the same moment make one project', async() => {
  const c = rancher();

  assert.equal(new Set((await Promise.all([c.ensure(), c.ensure()])).map((p) => p.projectId)).size, 1);
  assert.equal(c.projects().length, 1);
  // And what failed is not held on to.
  c.api.refuse = () => 500;
  await assert.rejects(c.ensure());
  c.api.refuse = () => 0;
  await c.ensure();
});

test('of two projects an earlier version made, access is given in the one that is shared from', async() => {
  const c = rancher({ having: ['p-a', 'p-b'] });
  const { projectId } = await c.ensure();
  const memberships = await projectMembersLoadAll({ k8s: c.k8s, records: [person('u-a')] });

  assert.equal(projectId, memberships.byOwnerUserId.get('u-a').projectId);
});

test('the role Rancher gives a project\'s maker goes, one given by hand stays, and a refusal is said', async() => {
  const c = rancher({ having: ['p-a'] });

  c.role('p-a', 'creator-project-owner', 'u-admin', 'project-owner');
  c.role('p-a', 'prtb-x1', 'u-b', 'project-owner');
  // Roles that could not be read are not none: the maker's would be left, and nobody told.
  c.api.refuse = (method, at) => (method === 'GET' && at === rolesAt('p-a') ? 503 : 0);
  await assert.rejects(c.ensure(), { status: 503 });
  c.api.refuse = (method) => (method === 'DELETE' ? 500 : 0);
  await assert.rejects(c.ensure(), { status: 500 });
  assert.ok(c.roles('p-a').includes('wb-workbench-owner-u-a'), 'their own role all the same');
  c.api.refuse = (method) => (method === 'DELETE' ? 404 : 0);
  await c.ensure();
  c.api.refuse = () => 0;
  await c.ensure();
  assert.deepEqual(c.roles('p-a'), ['prtb-x1', 'wb-workbench-owner-u-a']);
  // Their own, where Rancher takes them for the maker.
  c.role('p-a', 'creator-project-owner', 'u-a', 'project-owner');
  await c.ensure();
  assert.equal(c.roles('p-a').length, 3);
});

test('a role Rancher is still taking away is not theirs again: giving access says to try again', async() => {
  const c = rancher({ having: ['p-a'] });
  const at = `${ rolesAt('p-a') }/wb-workbench-owner-u-a`;

  c.api.kept.set(at, { metadata: { name: 'wb-workbench-owner-u-a', deletionTimestamp: '2030-01-01T00:00:00Z' }, userName: 'u-a', roleTemplateName: 'workbench-owner' });
  await assert.rejects(c.ensure(), /still taking away the role they had in their project\. Try again/);
  c.api.kept.delete(at);
  await c.ensure();
  assert.deepEqual(c.roles('p-a'), ['wb-workbench-owner-u-a']);
});

test('a project whose making failed halfway is finished at the next look', async() => {
  const c = rancher();
  const space = { metadata: { name: 'dev-lte-a', labels: { 'dev.rancher.io/workspace': 'lte-a' } } };
  const patched = [];
  const said = [];
  const scope = {
    ...c, records: [person('u-a')], instances: [owned('lte-a', 'local---u-a')], spaces: new Map([['dev-lte-a', space]]), isAdmin: async() => false, said: (line) => said.push(line),
    k8s: async(at, init) => (at.startsWith(INSTANCES) ? { items: scope.instances } : at === '/api/v1/namespaces/dev-lte-a' ? patched.push(JSON.parse(init.body).metadata.annotations) : c.k8s(at, init)),
  };
  const { projectMembersSyncRun } = membersParts(scope, { projectMembersExecPlace: async() => {}, projectMembersRolesTake: async() => {} });

  c.api.refuse = (method, at) => (at.endsWith('/projectroletemplatebindings') ? 500 : 0);
  await projectMembersSyncRun();
  const [name] = c.projects();

  assert.deepEqual([c.projects().length, patched], [1, []], said.join('\n'));
  c.api.refuse = () => 0;
  await projectMembersSyncRun();
  assert.deepEqual([c.projects(), c.roles(name), patched], [[name], ['wb-workbench-owner-u-a'], [{ 'field.cattle.io/projectId': `local:${ name }` }]]);
});

test('access that could not be written on the record is not given: it says so, the list too, and giving it again finishes', async() => {
  const c = rancher({ having: ['p-a'], state: 'removed' });
  const give = () => accessPeopleGrantUser({
    k8s: c.k8s, userId: 'u-a', displayName: 'A', actorUserId: 'u-admin', syncAdmission: false,
  });
  const listed = async() => (await accessPeopleList({ k8s: c.k8s, records: [c.record()] })).people.map((p) => [p.userId, p.state, p.access]);

  c.api.refuse = (method) => (method === 'PUT' ? 500 : 0);
  await assert.rejects(give(), /not given yet: it could not be written on their record \(refused\)\. Give it again to finish\.$/);
  assert.deepEqual(await listed(), [['u-a', 'removed', 'none']]);
  c.api.refuse = () => 0;
  await give();
  assert.deepEqual([c.record().state, c.record().givenBy, await listed()], ['active', 'u-admin', [['u-a', 'active', 'direct']]]);
});
