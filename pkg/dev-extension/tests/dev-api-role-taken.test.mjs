// A role somebody loses in another's workspaces, or their access to Workbench, takes everything it gave them: "Make
// viewer" ended none of their conversations and left the owner's trees in their pod (V88), and somebody whose access was
// removed kept their roles in other people's projects, by which Rancher itself lets them run commands there (V91).
//
// project-members.mjs and access-people.mjs as they are and server.mjs's part that calls them (members-rig.mjs), with the
// lists of conversations as agents-listing.mjs keeps them, over an apiserver that keeps what it is given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  accessPeopleGrantUser, accessPeopleLostNotice, accessPeopleRevocationSweep, accessPeopleRevokeUser,
} from '../dev-api/access-people.mjs';
import { collabExecDeployment, collabExecDeploymentName } from '../dev-api/collab-exec.mjs';
import { personPodExecBinding, personPodExecRole, PERSON_POD_ANNOTATIONS } from '../dev-api/person-pod.mjs';
import { personRecordBody, personRecordNewPlaces } from '../dev-api/person-record.mjs';
import {
  projectMembersBellText, projectMembersSync, projectMembersWriteBellItem, PROJECT_MEMBERS_BELL_FILE, PROJECT_MEMBERS_ENDED_FILE,
} from '../dev-api/project-members.mjs';
import {
  agentPods, apiserver, INSTANCES, membersParts, owned, person, sliced,
} from './members-rig.mjs';

const RANCHER = '/apis/management.cattle.io/v3';
const RBAC = '/apis/rbac.authorization.k8s.io/v1';
const APPS = '/apis/apps/v1';
const A = 'local---u-a';
const B = 'local---u-b';
const C = 'local---u-c';
const recordOf = (r) => personRecordBody({ v: 1, ...personRecordNewPlaces({ userId: r.userId, usersRoot: '/fake/users' }), ...r });

/** Workbench on it: `people` with a project each, `workspaces` as [name, owner], and what runs in their pods. */
function workbench(t, { people = [person('u-a'), person('u-b'), person('u-c')], workspaces = [['lte-a', A], ['lte-b', B], ['lte-c', C]], owners = {} } = {}) {
  const api = apiserver();
  const pods = agentPods({ owners });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'role-taken-'));
  const c = {
    ...api, api, pods, home, said: [], failed: [], took: [], isAdmin: async() => true, records: people, instances: workspaces.map(([name, owner]) => owned(name, owner)),
  };
  const put = (at, body) => api.kept.set(at, body);

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  c.set = (...records) => {
    c.records = [...c.records.filter((r) => !records.some((one) => one.userId === r.userId)), ...records];
    records.forEach((r) => put(`/api/v1/namespaces/dev-u-${ r.userId }/configmaps/person`, recordOf(r)));
  };
  c.set(...people);
  for (const { userId } of people) {
    put(`${ RANCHER }/namespaces/local/projects/p-${ userId }`, { metadata: { name: `p-${ userId }`, labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': userId } }, status: { backingNamespace: `local-p-${ userId }` } });
    put(`${ APPS }/namespaces/dev-u-${ userId }/deployments/agent`, { metadata: { name: 'agent' }, spec: { replicas: 1 } });
  }
  for (const [name] of workspaces) {
    put(`/api/v1/namespaces/dev-${ name }`, { metadata: { name: `dev-${ name }`, labels: { 'dev.rancher.io/workspace': name } } });
    put(`${ APPS }/namespaces/dev-${ name }/deployments/dev-${ name }`, { metadata: { name: `dev-${ name }`, namespace: `dev-${ name }`, labels: {} }, spec: { replicas: 1, template: { spec: { containers: [{ name: 'workspace', image: 'fake/ws:1' }] } } } });
  }
  const rolesAt = (owner) => `${ RANCHER }/namespaces/local-p-${ owner }/projectroletemplatebindings`;

  /** `who` has `role` in `owner`'s project, and no role of Workbench's that they had there. */
  c.share = (owner, who, role) => {
    [...api.kept.keys()].filter((at) => at.startsWith(`${ rolesAt(owner) }/${ who }-workbench`)).forEach((at) => api.kept.delete(at));
    if (role) {
      put(`${ rolesAt(owner) }/${ who }-${ role }`, { metadata: { name: `${ who }-${ role }`, namespace: `local-p-${ owner }` }, projectName: `local:p-${ owner }`, userName: who, roleTemplateName: role });
    }
  };
  /** Who has which role in `owner`'s project, as Rancher sees it. */
  c.roles = (owner) => [...api.kept].filter(([at]) => at.startsWith(`${ rolesAt(owner) }/`)).map(([, b]) => `${ b.userName } ${ b.roleTemplateName }`).sort();
  /** The agent of `who` may run commands in `ws`, and their pod for it is there, as a sync makes them for a collaborator. */
  c.letIn = (ws, who) => {
    put(`${ RBAC }/namespaces/dev-${ ws }/roles/dev-agent-exec`, personPodExecRole(ws));
    put(`${ RBAC }/namespaces/dev-${ ws }/rolebindings/dev-agent-exec-${ who }`, personPodExecBinding(`dev-${ ws }`, who));
    put(`${ APPS }/namespaces/dev-${ ws }/deployments/${ collabExecDeploymentName(ws, who) }`, collabExecDeployment({ workspace: ws, userId: who }));
  };
  /** Whose agents may run commands in each workspace, and whose pod for it is there. */
  c.in = (ws) => [...api.kept.keys()].filter((at) => at.includes(`/namespaces/dev-${ ws }/`) && /dev-agent-exec-|-u-[^/]+$/.test(at)).map((at) => at.split('/').pop()).sort();
  c.told = (who) => JSON.parse(fs.existsSync(path.join(home, who, PROJECT_MEMBERS_BELL_FILE)) ? fs.readFileSync(path.join(home, who, PROJECT_MEMBERS_BELL_FILE), 'utf8') : '[]').map((b) => [b.kind, b.owner, b.endedCount, b.text]);
  c.bell = (who) => c.told(who).map((b) => b.slice(0, 3));
  c.endedByShare = (who) => Object.keys(JSON.parse(fs.readFileSync(path.join(home, who, PROJECT_MEMBERS_ENDED_FILE), 'utf8')));
  const log = c.said;

  const scope = {
    ...c, said: (line) => log.push(line), run: pods.run, k8s: async(at, init) => (at.startsWith(INSTANCES) ? { items: c.instances } : api.k8s(at, init)),
  };

  c.acting = (who) => Object.assign(scope, { acting: who });
  // The instances, records and lists are read as they are now, not as they were.
  Object.defineProperties(scope, { records: { get: () => c.records }, instances: { get: () => c.instances }, spaces: { get: () => new Map(c.instances.map(({ metadata: { name } }) => [`dev-${ name }`, api.kept.get(`/api/v1/namespaces/dev-${ name }`)])) } });
  const { agentsListHeard, listingPodOf, personPodDown, conversationEnd, conversationDoc, listingTick, personPodNamespace, agentsListingInWorkspaces } = pods;

  c.start = () => Object.assign(c, membersParts(scope, {
    projectMembersPlace:  async() => {},
    projectMembersSync,
    PERSON_RECORD_MOUNTS: { users: home },
    PERSON_POD_ANNOTATIONS,
    console:              { log: (line) => log.push(line.replace('[dev-api] project-members: ', '')), error: (line) => c.failed.push(line) },
    // Their pod restarts without A's trees once; one that is stopped only gets the other template.
    personPodApply:       async(who, how) => {
      const first = c.took.push([who.owner, how]) === 1;
      const up = c.pods.personPodRunning.get(personPodNamespace(who))?.running !== false;

      return first ? [{ method: 'PATCH', body: { ...(up ? { metadata: { annotations: { [PERSON_POD_ANNOTATIONS.began]: 'restart' } } } : {}), spec: {} } }] : [];
    },
    agentsListHeard, listingPodOf, personPodDown, conversationEnd, conversationDoc, listingTick, personPodNamespace, agentsListingInWorkspaces,
  }));
  c.start();
  fs.mkdirSync(path.join(home, 'u-b'));
  c.lines = (re) => log.filter((l) => re.test(l));
  // What server.mjs gives a removal and the sweep, over the lists as they are.
  const leaving = new Function('peopleRead', 'projectMembersConversationsOf', 'meNameOf', 'projectMembersWriteBellItem', 'accessPeopleLostNotice', 'fs', 'path', 'PERSON_RECORD_MOUNTS', 'console', // eslint-disable-line no-new-func
    `${ sliced('accessPeopleConversationsOf', 'accessPeopleTellOwners') } return { conversationsOf: accessPeopleConversationsOf, tellOwners: accessPeopleTellOwners };`)(
    // A pod that is stopped has ended what ran in it.
    async() => c.records, async(who) => (api.kept.get(`${ APPS }/namespaces/dev-u-${ who.userId }/deployments/agent`).spec.replicas ? c.projectMembersConversationsOf(who) : []), async(uid) => `${ uid.slice(2).toUpperCase() } Park`, projectMembersWriteBellItem, accessPeopleLostNotice, fs, path, { users: home }, { error: (line) => c.failed.push(line) });

  c.sweep = (...gone) => accessPeopleRevocationSweep({
    k8s: api.k8s, records: c.records, hasAccess: async(uid) => !gone.includes(uid), instances: async() => c.instances, ...leaving,
  });
  c.remove = (userId, actorUserId = '') => accessPeopleRevokeUser({
    k8s: api.k8s, userId, actorUserId, instances: async() => c.instances, ...leaving,
  }).then(() => c.set({ ...c.records.find((r) => r.userId === userId), state: 'removed' }));

  return c;
}

/** B works in A's and C's workspaces and in their own, with a conversation in each and one of no workspace. */
async function shared(t, more) {
  const c = workbench(t, more);

  c.share('u-a', 'u-b', 'workbench-collaborator');
  c.share('u-c', 'u-b', 'workbench-collaborator');
  c.pods.hear(A, []);
  c.pods.hear(B, ['p-lte-a-1', 'p-lte-a-2', 'p-lte-c-1', 'p-lte-b-1', 'agent-1']);
  c.pods.hear(C, []);
  await c.projectMembersSyncRun();
  assert.deepEqual([c.pods.ended, c.bell('u-b')], [[], []]);

  return c;
}

for (const [what, role, kind, says] of [
  ['made a viewer', 'workbench-viewer', 'downgraded', `${ A } made you a viewer of their workspaces.`],
  ['removed', '', 'removed', `You're no longer in ${ A }'s workspaces.`],
]) {
  test(`somebody ${ what } has what they run in that owner's workspaces ended, and nothing else, and is told how many`, async(t) => {
    const c = await shared(t);

    assert.deepEqual(c.in('lte-a').length, 3, 'A\'s own agent, B\'s, and the pod B\'s commands run in');
    c.share('u-a', 'u-b', role);
    const { revocations, waiting } = await c.projectMembersSyncRun();

    assert.deepEqual(c.pods.ended, [[B, 'p-lte-a-1'], [B, 'p-lte-a-2']], 'as their person');
    assert.deepEqual(c.endedByShare('u-b'), ['p-lte-a-1', 'p-lte-a-2'], 'what they said is kept, and why it ended');
    assert.deepEqual([revocations.map((r) => [r.kind, r.endedConversations.length]), waiting], [[[kind, 2]], []]);
    assert.deepEqual(c.told('u-b'), [[kind, A, 2, `${ says } Your 2 conversations in them ended; you keep the transcripts. Your agent restarted, so anything else it was doing stopped.`]]);
    const [first, last] = ['1 role(s) in people\'s workspaces are taken away: 2 conversation(s) to end', `${ kind } u-b on ${ A }'s workspaces: ended=2`].map((line) => c.said.indexOf(line));

    assert.ok(first >= 0 && first < last, 'the count before the first is ended');
    assert.equal(c.lines(new RegExp(`^${ kind } u-b on ${ A }'s workspaces: ended=2$`)).length, 1);
    assert.deepEqual(c.took, [[B, { tend: true }]], 'their pod is put right at once');
    assert.deepEqual([c.in('lte-a'), c.in('lte-c').length], [['dev-agent-exec-u-a'], 3], 'their commands\' way in goes from A\'s alone');
    await c.projectMembersSyncRun();
    assert.deepEqual([c.pods.ended.length, c.bell('u-b').length], [2, 1], 'once');
  });
}

for (const [what, broken, mended] of [
  ['cannot be listed', (c) => c.pods.agentsHeldPods.delete(B), (c) => c.pods.hear(B, ['p-lte-a-1', 'p-lte-a-2'])],
  ['are not ended by agents-api', (c) => Object.assign(c.pods, { refuse: (id) => id.endsWith('-2') }), (c) => Object.assign(c.pods, { refuse: () => false })],
]) {
  test(`conversations that ${ what } are no "nothing to end": it is said, the role isn't done with, and the next look ends them`, async(t) => {
    const c = await shared(t);

    c.share('u-a', 'u-b', 'workbench-viewer');
    broken(c);
    const { revocations, waiting } = await c.projectMembersSyncRun();

    assert.deepEqual([revocations, waiting], [[], [{ owner: A, member: 'u-b' }]]);
    assert.deepEqual(c.bell('u-b'), [], 'nothing is told that isn\'t so yet');
    await c.projectMembersSyncRun();
    assert.equal(c.lines(/what u-b runs in local---u-a's workspaces could not be ended, and is tried again/).length, 1, 'said once, not every minute');
    mended(c);
    assert.deepEqual((await c.projectMembersSyncRun()).revocations.map((r) => r.endedConversations), [['p-lte-a-1', 'p-lte-a-2']], 'the true count, over both tries');
    assert.deepEqual(c.bell('u-b'), [['downgraded', A, 2]]);
    assert.match(c.told('u-b')[0][3], /Your agent restarted/, 'at the first of the looks');
  });
}

test('a role taken while dev-api was down is seen through by what still runs, and one whose owner\'s members are not read by nothing', async(t) => {
  const c = await shared(t);

  c.share('u-a', 'u-b', '');
  c.start();
  c.api.refuse = (method, at) => (at.includes('/v3/projectroletemplatebindings') ? 504 : 0);
  await c.projectMembersSyncRun();
  assert.deepEqual([c.pods.ended, c.in('lte-a').length], [[], 3]);
  c.api.refuse = () => 0;
  await c.projectMembersSyncRun();
  assert.deepEqual(c.pods.ended.map(([, id]) => id), ['p-lte-a-1', 'p-lte-a-2']);
  assert.deepEqual(c.bell('u-b'), [['removed', A, 2]]);
});

test('a pod that is stopped runs nothing: its list, which nobody can hear, is not waited for', async(t) => {
  const c = await shared(t);

  c.pods.agentsHeldPods.delete(B);
  c.pods.personPodRunning.set('dev-u-u-b', { running: false });
  c.share('u-a', 'u-b', '');
  assert.deepEqual((await c.projectMembersSyncRun()).waiting, []);
  assert.deepEqual(c.told('u-b'), [['removed', A, 0, `You're no longer in ${ A }'s workspaces.`]], 'nothing about a restart');
  assert.equal(projectMembersBellText({ kind: 'removed', ownerName: 'A', endedCount: 1 }), 'You\'re no longer in A\'s workspaces. Your conversation in them ended; you keep the transcript.');
});

test('the pod a collaborator\'s commands run in is paused and started with the workspace, and stays as it is while that can\'t be read', async(t) => {
  const c = await shared(t);
  const at = (ws) => `${ APPS }/namespaces/dev-${ ws }/deployments`;
  const runs = () => ['lte-a', 'lte-c'].map((ws) => c.api.kept.get(`${ at(ws) }/${ collabExecDeploymentName(ws, 'u-b') }`).spec.replicas);
  const own = c.api.kept.get(`${ at('lte-a') }/dev-lte-a`);
  const paused = (replicas) => c.api.kept.set(`${ at('lte-a') }/dev-lte-a`, { ...own, spec: { ...own.spec, replicas } });

  assert.deepEqual(runs(), [1, 1]);
  paused(0);
  await c.projectMembersSyncRun();
  assert.deepEqual(runs(), [0, 1], 'and no other workspace\'s');
  c.api.refuse = (method, url) => (url.endsWith('/dev-lte-a') ? 504 : 0);
  await c.projectMembersSyncRun();
  assert.deepEqual(runs(), [0, 1]);
  c.api.refuse = () => 0;
  paused(1);
  await c.projectMembersSyncRun();
  assert.deepEqual(runs(), [1, 1]);
});

test('a way in for commands that could not be taken is tried again, and one in a workspace that has another owner since goes too', async(t) => {
  const c = await shared(t);
  const pod = collabExecDeploymentName('lte-a', 'u-b');

  c.share('u-a', 'u-b', 'workbench-viewer');
  c.api.refuse = (method, at) => (method === 'DELETE' && at.endsWith(pod) ? 500 : 0);
  await c.projectMembersSyncRun();
  assert.ok(c.in('lte-a').includes(pod));
  assert.equal(c.lines(/the pod u-b's commands ran in for lte-a could not be removed/).length, 1);
  c.api.refuse = () => 0;
  await c.projectMembersSyncRun();
  assert.deepEqual(c.in('lte-a'), ['dev-agent-exec-u-a']);
  // C hands lte-c to somebody with no project.
  c.instances = [...c.instances.filter((i) => i.metadata.name !== 'lte-c'), owned('lte-c', 'local---u-new')];
  await c.projectMembersSyncRun();
  assert.deepEqual(c.in('lte-c'), []);
  assert.ok(c.pods.ended.some(([, id]) => id === 'p-lte-c-1'));
});

test('access removed takes their roles in everybody\'s project and their agent\'s leave everywhere before it is answered, and nothing given by hand', async(t) => {
  const c = await shared(t);

  c.share('u-a', 'u-c', 'workbench-collaborator');
  c.letIn('lte-a', 'u-c');
  c.share('u-c', 'u-b', 'project-member');
  c.share('u-b', 'u-b', 'workbench-owner');
  c.letIn('lte-c', 'u-b');
  c.api.refuse = (method, at) => (method === 'DELETE' && /local-p-u-a|dev-lte-c\/rolebindings/.test(at) ? 500 : 0);
  await assert.rejects(c.remove('u-b'), (e) => e.status === 502 && /: their role in project p-u-a, dev-lte-c\/dev-agent-exec-u-b\. Remove them again to finish\.$/.test(e.message));
  assert.equal(JSON.parse(c.api.kept.get('/api/v1/namespaces/dev-u-u-b/configmaps/person').data['person.json']).state, 'active', 'not recorded as removed');
  c.api.refuse = () => 0;
  await c.remove('u-b');
  assert.deepEqual(['u-a', 'u-b', 'u-c'].map(c.roles), [['u-c workbench-collaborator'], [], ['u-b project-member']]);
  assert.deepEqual([c.in('lte-a'), c.in('lte-b'), c.in('lte-c')], [['dev-agent-exec-u-a', 'dev-agent-exec-u-c', collabExecDeploymentName('lte-a', 'u-c')], [], ['dev-agent-exec-u-c']]);

  // The next look finds nothing left to take, and tells nobody that somebody removed them.
  c.api.writes.length = 0;
  c.pods.agentsHeldPods.delete(B);
  assert.deepEqual((await c.projectMembersSyncRun()).waiting, []);
  assert.deepEqual([c.api.writes.filter((w) => w.startsWith('DELETE')), c.bell('u-b')], [[], []]);
});

test('whoever they worked for is told that they lost access, once, with how many conversations ended there (Q82)', async(t) => {
  const c = await shared(t);
  const words = (who) => c.told(who).map((b) => b[3]);

  c.share('u-a', 'u-c', 'workbench-viewer');
  c.api.refuse = (method, at) => (method === 'DELETE' && /dev-lte-c\/rolebindings/.test(at) ? 500 : 0);
  await assert.rejects(c.remove('u-b'), /Remove them again to finish\.$/);
  c.api.refuse = () => 0;
  await c.remove('u-b');
  await c.sweep();
  await c.projectMembersSyncRun();
  assert.deepEqual([words('u-a'), words('u-c'), words('u-b')], [
    ['B Park no longer has access to Workbench. Their 2 conversations in your workspaces ended, and what they changed there stays.'],
    ['B Park no longer has access to Workbench. Their conversation in your workspaces ended, and what they changed there stays.'], [],
  ]);
  const [item] = JSON.parse(fs.readFileSync(path.join(c.home, 'u-a', PROJECT_MEMBERS_BELL_FILE), 'utf8'));

  assert.deepEqual([item.kind, item.member, item.owner], ['access-lost', 'u-b', A], 'the page keeps one for each member');
});

test('nobody is told of a viewer, of what they took away themselves, or of anything when they lost their own access too (Q82)', async(t) => {
  const c = await shared(t);

  c.share('u-a', 'u-c', 'workbench-viewer');
  await c.sweep('u-c');
  assert.deepEqual([c.bell('u-a'), c.bell('u-b')], [[], []], 'a viewer did no work there');
  await c.remove('u-b', 'u-a');
  assert.deepEqual(c.bell('u-a'), [], 'who did it knows');

  // An owner goes before B in the one sweep and after B in the other.
  for (const [gone, stays] of [['u-a', 'u-c'], ['u-c', 'u-a']]) {
    const both = await shared(t);

    both.pods.hear(B, []);
    await both.sweep('u-b', gone);
    assert.deepEqual(both.bell(gone), [], gone);
    assert.deepEqual(both.told(stays).map((b) => b[3]), ['B Park no longer has access to Workbench, so they are no longer in your workspaces.']);
  }
});

test('a bell that cannot be written keeps nobody\'s access', async(t) => {
  const c = await shared(t);

  fs.writeFileSync(path.join(c.home, 'u-a'), 'no folder');
  await c.remove('u-b');
  assert.deepEqual([c.roles('u-a'), c.failed.length, c.told('u-c').length], [[], 1, 1]);
  assert.match(c.failed[0], /u-a could not be told that u-b lost access/);
});

test('one whose list, or whose project, could not be read is not taken for nothing', async(t) => {
  for (const [unread, named] of [
    ['/namespaces/local/projects', 'their roles in people\'s projects'], ['local-p-u-a/projectroletemplatebindings', 'the roles in project p-u-a'],
    [`${ RBAC }/rolebindings`, 'where their agent may run commands'], [`${ APPS }/deployments`, 'the pods their commands run in'],
  ]) {
    const c = await shared(t);

    c.api.refuse = (method, at) => (at.includes(unread) ? 504 : 0);
    await assert.rejects(c.remove('u-b'), (e) => e.status === 502 && e.message.includes(`: ${ named }. Remove`), unread);
  }
});

test('an owner without access has viewers alone: who worked for them has that role from Rancher too, and is told', async(t) => {
  const c = await shared(t);

  c.share('u-a', 'u-c', 'project-member');
  c.api.refuse = (method, at) => (method === 'DELETE' && at.includes('local-p-u-a') ? 500 : 0);
  await assert.rejects(c.remove('u-a'), /: u-b's role in project p-u-a\. Remove/);
  c.api.refuse = () => 0;
  await c.remove('u-a');
  assert.deepEqual(c.roles('u-a'), ['u-b workbench-viewer', 'u-c project-member'], 'a role given by hand in Rancher stays');
  assert.deepEqual(c.bell('u-a'), [], 'an owner is no collaborator of their own');
  await c.projectMembersSyncRun();
  assert.deepEqual(c.pods.ended.map(([, id]) => id), ['p-lte-a-1', 'p-lte-a-2']);
  assert.deepEqual([c.bell('u-b'), c.in('lte-a')], [[['owner-removed', A, 2]], []]);
  assert.match(c.told('u-b')[0][3], /no longer has access to Workbench\. You can still see their workspaces, but not work in them\. Your 2 conversations in them ended/);
  assert.match(projectMembersBellText({ kind: 'owner-removed', ownerName: 'A' }), /Workbench\. Their workspaces are kept, and you can still see them\.$/);

  // Given access again, A has their own project back, and nobody works in it until A says so.
  await accessPeopleGrantUser({ k8s: c.api.k8s, userId: 'u-a', displayName: 'A', syncAdmission: false });
  assert.deepEqual(c.roles('u-a'), ['u-a workbench-owner', 'u-b workbench-viewer', 'u-c project-member']);
});

test('access given again brings back none of what others shared', async(t) => {
  const c = await shared(t);

  await c.remove('u-b');
  await accessPeopleGrantUser({ k8s: c.api.k8s, userId: 'u-b', displayName: 'B', syncAdmission: false });
  c.set({ ...c.records.find((r) => r.userId === 'u-b'), state: 'active' });
  await c.projectMembersSyncRun();
  assert.deepEqual([c.roles('u-a'), c.roles('u-c'), c.roles('u-b')], [[], [], ['u-b workbench-owner']]);
  assert.deepEqual(c.in('lte-a'), ['dev-agent-exec-u-a']);
});

test('who was removed before this version loses the same at the next look: said first, one at a time, the first refusal ends it', async(t) => {
  const c = await shared(t);
  const removed = { ...person('u-b'), state: 'removed' };

  c.share('u-b', 'u-c', 'workbench-collaborator');
  c.share('u-b', 'u-b', 'workbench-owner');
  c.share('u-c', 'u-a', 'project-member');
  c.api.writes.length = 0;
  c.set(removed);
  c.api.refuse = (method, at) => (method === 'DELETE' && at.includes('local-p-u-a') ? 403 : 0);
  await c.projectMembersSyncRun();
  assert.equal(c.lines(/^3 role\(s\) to take away in people's projects: 2 of somebody without access to Workbench, 1 of who works for an owner without it, a viewer from now on$/).length, 1);
  assert.deepEqual([c.roles('u-a'), c.roles('u-c'), c.roles('u-b')], [['u-b workbench-collaborator'], ['u-a project-member', 'u-b workbench-collaborator'], ['u-b workbench-owner', 'u-c workbench-collaborator']], 'nothing after the first refusal');
  assert.deepEqual(c.in('lte-a').concat(c.in('lte-c')), ['dev-agent-exec-u-a', 'dev-agent-exec-u-c'], 'but Workbench gives them nothing by those roles');
  // One that somebody else took meanwhile is no refusal; and while the roles can't be read, nothing more goes.
  c.api.refuse = (method, at) => (at.includes('local-p-u-a') ? (method === 'DELETE' ? 403 : 0) : method === 'DELETE' && at.includes('local-p-u-c') ? 404 : 0);
  await c.projectMembersSyncRun();
  assert.deepEqual([c.roles('u-a'), c.roles('u-b')], [['u-b workbench-collaborator'], ['u-b workbench-owner', 'u-c workbench-viewer']], 'the refused one last');
  assert.equal(c.lines(/in project p-u-c could not be taken/).length, 0);
  c.api.refuse = (method, at) => (at.includes('/v3/projectroletemplatebindings') ? 504 : 0);
  await c.projectMembersSyncRun();
  assert.deepEqual([c.roles('u-a'), c.roles('u-c')], [['u-b workbench-collaborator'], ['u-a project-member', 'u-b workbench-collaborator']]);
  c.api.refuse = () => 0;
  await c.projectMembersSyncRun();
  assert.deepEqual([c.roles('u-a'), c.roles('u-c'), c.roles('u-b')], [[], ['u-a project-member'], ['u-b workbench-owner', 'u-c workbench-viewer']]);
  c.api.writes.length = 0;
  c.said.length = 0;
  await c.projectMembersSyncRun();
  assert.deepEqual([c.api.writes, c.lines(/to take away in people/)], [[], []]);
});

test('no record, one that is not read, and access given back meanwhile take nothing from anybody', async(t) => {
  const c = await shared(t);
  const roles = () => [c.roles('u-a'), c.roles('u-c')];
  const before = roles();

  c.records = c.records.filter((r) => r.userId !== 'u-b');
  await c.projectMembersSyncRun();
  assert.deepEqual(roles(), before);
  // Read as removed, and active by the time it is acted on.
  c.records.push({ ...person('u-b'), state: 'removed' });
  await c.projectMembersSyncRun();
  assert.deepEqual(roles(), before);
  assert.equal(c.lines(/stays: u-b is no longer recorded as removed/).length, 2);
  c.api.refuse = (method, at) => (at.endsWith('dev-u-u-b/configmaps/person') ? 504 : 0);
  await c.projectMembersSyncRun();
  assert.deepEqual(roles(), before);
});

test('on the original agent, which may refuse them by now, it is Workbench that ends what a person without access runs', async(t) => {
  const first = person('u-b', { agentPod: 'dev-agents/agent' });
  const c = workbench(t, { people: [person('u-a'), first, person('u-c')], owners: { 'p-lte-a-1': B, 'p-lte-b-1': B, 'p-lte-a-9': A } });

  c.share('u-a', 'u-b', 'workbench-collaborator');
  c.pods.hear('', ['p-lte-a-1', 'p-lte-b-1', 'p-lte-a-9']);
  c.pods.hear(A, []);
  await c.projectMembersSyncRun();
  await c.remove('u-b');
  // By a dev-api that has just started, and compares with nothing.
  c.start();
  await c.projectMembersSyncRun();
  assert.deepEqual(c.pods.ended, [['nobody', 'p-lte-a-1']], 'their own workspace\'s, and somebody else\'s, go on');
  assert.deepEqual(c.bell('u-b'), []);
});

test('a workspace that is deleted ends what everybody ran in it, each in their own pod, and says what could not be', async(t) => {
  const c = await shared(t);

  c.pods.hear(A, ['p-lte-a-1', 'p-lte-a-9']);
  c.pods.agentsHeldPods.delete(C);
  // A deletes it, and their own first one is ended already: B's of the same id is another.
  c.acting(person('u-a'));
  assert.deepEqual(await c.workspaceConversationsEnd('lte-a', ['p-lte-a-1']), ['p-lte-a-9', 'p-lte-a-1', 'p-lte-a-2']);
  assert.deepEqual(c.pods.ended, [[A, 'p-lte-a-9'], [B, 'p-lte-a-1'], [B, 'p-lte-a-2']]);
  assert.deepEqual(c.failed, ['[dev-api] workspace lte-a is deleted, and what u-c runs in it could not be ended: their conversations are not listed yet']);
});
