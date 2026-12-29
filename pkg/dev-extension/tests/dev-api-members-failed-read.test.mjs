// One failed read of a project's members revoked every collaborator of its owner: their exec access went, their
// conversations in the owner's workspaces were ended, and each was told they had been removed. A failed or partial read
// keeps the members last read; only a read that succeeds and leaves someone out removes them.
//
// The real projectMembersLoadAll and projectMembersSync, and server.mjs's part that calls them (members-rig.mjs), over a
// fake apiserver whose reads can fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { projectMembersLoadAll, projectMembersSync } from '../dev-api/project-members.mjs';
import { personPodExecBinding, personPodExecRole } from '../dev-api/person-pod.mjs';
import {
  agentPods, INSTANCES, membersParts, person,
} from './members-rig.mjs';

const OWNER = 'local---u-fakea';
const PROJECTS = '/apis/management.cattle.io/v3/namespaces/local/projects';
const PRTBS = '/apis/management.cattle.io/v3/namespaces/c-fake-p-fakea/projectroletemplatebindings';
const WS = 'lte-fakea-ws';
const OWNER_D = 'local---u-faked';
const PRTBS_D = '/apis/management.cattle.io/v3/namespaces/c-fake-p-faked/projectroletemplatebindings';
const WS_D = 'lte-faked-ws';

/**
 * A cluster with A's project, B as its collaborator, and A's one workspace; with `second`, D's too, with E as its
 * collaborator. `fail` names the reads that throw now ('prtbs' is A's).
 */
function cluster({ second = false } = {}) {
  const it = {
    fail:     new Set(),
    members:  [{ metadata: { name: 'b' }, userName: 'u-fakeb', roleTemplateName: 'workbench-collaborator' }],
    projects: true,
    dProject: second,
    deleted:  [],
    created:  [],
  };
  const projectOf = (user, name) => ({
    metadata: {
      name, namespace: 'local', labels: { 'dev.rancher.io/kind': 'person-project', 'dev.rancher.io/user': user },
    },
    status: { backingNamespace: `c-fake-${ name }` },
  });
  const memberOf = (ns) => (ns.includes(WS_D) ? 'u-fakee' : 'u-fakeb');
  const failing = (what) => {
    if (it.fail.has(what)) {
      throw Object.assign(new Error(`${ what } timed out`), { status: 504 });
    }
  };

  it.k8s = async(p, opts = {}) => {
    const method = opts.method || 'GET';

    if (p.startsWith(PROJECTS)) {
      failing('projects');

      return { items: [...(it.projects ? [projectOf('u-fakea', 'p-fakea')] : []), ...(it.dProject ? [projectOf('u-faked', 'p-faked')] : [])] };
    }
    if (p === PRTBS) {
      failing('prtbs');

      return { items: it.members };
    }
    if (p === PRTBS_D) {
      return { items: [{ metadata: { name: 'e' }, userName: 'u-fakee', roleTemplateName: 'workbench-collaborator' }] };
    }
    if (method === 'DELETE') {
      it.deleted.push(p);

      return {};
    }
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
      it.created.push(p);

      return {};
    }
    if (p.includes('/rolebindings?')) {
      return { items: it.instances.map(({ spec: { namespace } }) => personPodExecBinding(namespace, memberOf(namespace))) };
    }
    if (p.endsWith('/roles/dev-agent-exec')) {
      return personPodExecRole(WS);
    }
    if (p.includes('/deployments')) {
      return p.includes('labelSelector') ? { items: it.instances.map(({ metadata: { name }, spec: { namespace } }) => ({ metadata: { name: `${ name }-u-x`, namespace, labels: { 'dev.rancher.io/user': memberOf(namespace), 'dev.rancher.io/workspace': name } } })) } : { spec: { template: { spec: { containers: [{ image: 'fake/ws:1' }] } } } };
    }

    return {};
  };
  const instanceOf = (ws, owner) => ({
    metadata: { name: ws, labels: { 'dev.rancher.io/workspace': ws, 'dev.rancher.io/owner': owner, 'dev.rancher.io/cluster': 'local' } },
    spec:     { app: 'lte-workspace', namespace: `dev-${ ws }` },
  });

  it.instances = [instanceOf(WS, OWNER), ...(second ? [instanceOf(WS_D, OWNER_D)] : [])];

  return it;
}

test('a load that cannot read a project\'s members, or the projects, or the records, keeps the members last read', async() => {
  const c = cluster();
  const first = await projectMembersLoadAll({ k8s: c.k8s, records: [] });

  assert.equal(first.complete, true);
  assert.deepEqual(first.byOwner.get(OWNER).collaborators, ['u-fakeb']);

  c.fail.add('prtbs');
  const prtbs = await projectMembersLoadAll({ k8s: c.k8s, records: [], previous: first });

  assert.equal(prtbs.complete, false);
  assert.deepEqual(prtbs.failed, ['u-fakea']);
  assert.deepEqual(prtbs.byOwner.get(OWNER).collaborators, ['u-fakeb'], 'the owner\'s entry as last read');
  assert.equal(prtbs.byOwnerUserId.get('u-fakea'), first.byOwnerUserId.get('u-fakea'));
  assert.equal((await projectMembersLoadAll({ k8s: c.k8s, records: [] })).byOwner.size, 0, 'with nothing read before, nothing is made up');

  c.fail = new Set(['projects']);
  const projects = await projectMembersLoadAll({ k8s: c.k8s, records: [], previous: first });

  assert.deepEqual([projects.complete, projects.failed, projects.byOwner.get(OWNER).collaborators], [false, ['projects'], ['u-fakeb']]);
  c.fail.clear();
  const records = await projectMembersLoadAll({ k8s: c.k8s, records: null, previous: first });

  assert.deepEqual([records.complete, records.failed, records.byOwner.get(OWNER).collaborators], [false, ['records'], ['u-fakeb']]);
});

/** server.mjs's sync over the real modules and `c`, B and E each with a conversation in what is shared with them; `ended` the ones it ended. */
function syncRun(t, c, { instancesFail = () => false, peopleFail = () => false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'members-read-'));
  const pods = agentPods();
  const it = { home, told: [] };

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  pods.hear('local---u-fakeb', [`p-${ WS }-1`]);
  pods.hear('local---u-fakee', [`p-${ WS_D }-1`]);
  for (const x of ['a', 'd']) {
    pods.hear(`local---u-fake${ x }`, []);
  }
  const { agentsListHeard, listingPodOf, personPodDown, conversationEnd, conversationDoc, listingTick, personPodNamespace, agentsListingInWorkspaces } = pods;
  const { projectMembersSyncRun, projectMembersState } = membersParts({
    get records() {
      if (peopleFail()) {
        throw Object.assign(new Error('records timed out'), { status: 504 });
      }

      return ['a', 'b', 'd', 'e'].map((x) => person(`u-fake${ x }`));
    },
    get spaces() {
      return new Map(c.instances.map(({ metadata, spec }) => [spec.namespace, { metadata: { name: spec.namespace, labels: metadata.labels } }]));
    },
    said: () => {},
    run:  pods.run,
    k8s:  async(p, opts) => {
      if (p.startsWith(INSTANCES)) {
        if (instancesFail()) {
          throw Object.assign(new Error('installations timed out'), { status: 504 });
        }

        return { items: c.instances };
      }

      return c.k8s(p, opts);
    },
  }, {
    projectMembersSync,
    projectMembersPlace:  async() => {},
    PERSON_RECORD_MOUNTS: { users: home },
    personPodApply:       async() => {},
    // What it shows a page then: whoever watches /members reads the memberships put in place just now.
    hubPublish:           (wanted) => ['/members', '/registrar'].filter(wanted).forEach((topic) => it.told.push([topic, it.state.current.byOwner.get(OWNER)?.collaborators.length])),
    agentsListHeard, listingPodOf, personPodDown, conversationEnd, conversationDoc, listingTick, personPodNamespace, agentsListingInWorkspaces,
  });

  it.state = projectMembersState;
  it.run = projectMembersSyncRun;
  it.ended = () => pods.ended.map(([, id]) => id);
  it.bells = () => (fs.existsSync(path.join(home, 'u-fakeb')) ? fs.readdirSync(path.join(home, 'u-fakeb'), { recursive: true }).filter((f) => /bell/.test(String(f))) : []);

  return it;
}

test('the sync: a failed read revokes nobody; a read that leaves B out removes B', async(t) => {
  const c = cluster();
  let instancesFail = false;
  const s = syncRun(t, c, { instancesFail: () => instancesFail });

  await s.run();
  assert.equal(s.state.current.complete, true);

  c.fail.add('prtbs');
  c.deleted.length = 0;
  const failed = await s.run();

  assert.deepEqual(failed.revocations, [], 'nobody revoked on a read that failed');
  assert.deepEqual(c.deleted, [], 'B\'s exec access and exec Deployment stay');
  assert.deepEqual(s.ended(), [], 'B\'s conversation in A\'s workspace runs on');
  assert.deepEqual(s.bells(), [], 'B is told nothing');
  assert.deepEqual(s.state.current.byOwner.get(OWNER).collaborators, ['u-fakeb'], 'the guard still sees B as A\'s collaborator');

  // The workspaces cannot be read: B goes this time, and the sync that would revoke without ending B's work waits.
  c.fail.clear();
  c.members = [];
  instancesFail = true;
  const waited = await s.run();

  assert.deepEqual(waited, { skipped: 'installations', revocations: [] });
  assert.equal(s.state.current.byOwner.get(OWNER).collaborators.length, 0, 'the guard refuses B at once');
  assert.deepEqual(s.told, [['/members', 1], ['/members', 1], ['/members', 0]], 'and A\'s open pages see it, whatever else could not be read');
  assert.deepEqual(s.ended(), []);

  // Read whole: B is left out, so B is removed, and what B ran in A's workspace is ended.
  instancesFail = false;
  const removed = await s.run();

  assert.deepEqual(removed.revocations.map((r) => [r.member, r.kind]), [['u-fakeb', 'removed']]);
  assert.deepEqual(s.ended(), [`p-${ WS }-1`]);
  assert.ok(c.deleted.some((p) => p.endsWith('/rolebindings/dev-agent-exec-u-fakeb')), 'B\'s exec access goes');
  assert.equal(s.bells().length, 1, 'and B is told');
});

test('a read that succeeds without the owner\'s project removes its members; one that fails does not', async(t) => {
  const c = cluster();
  const s = syncRun(t, c);

  await s.run();
  c.fail.add('projects');
  assert.deepEqual((await s.run()).revocations, []);
  assert.deepEqual(s.ended(), []);

  c.fail.clear();
  c.projects = false;
  assert.deepEqual((await s.run()).revocations.map((r) => [r.member, r.kind]), [['u-fakeb', 'removed']]);
  assert.deepEqual(s.ended(), [`p-${ WS }-1`]);
});

test('records that cannot be read keep the members last read', async(t) => {
  const c = cluster();
  let fail = false;
  const s = syncRun(t, c, { peopleFail: () => fail });

  await s.run();
  fail = true;
  const kept = await s.run();

  assert.deepEqual(kept.revocations, []);
  assert.deepEqual([s.state.current.complete, s.state.current.failed], [false, ['records']]);
  assert.deepEqual(s.state.current.byOwner.get(OWNER).collaborators, ['u-fakeb']);
});

test('one owner\'s members that cannot be read stay, while an owner a read that succeeded left out loses theirs', async(t) => {
  const c = cluster({ second: true });
  const s = syncRun(t, c);

  await s.run();
  assert.deepEqual([...s.state.current.byOwner.keys()].sort(), [OWNER, OWNER_D]);
  c.fail.add('prtbs');
  c.dProject = false;
  const r = await s.run();

  assert.deepEqual(r.revocations.map((x) => [x.member, x.kind]), [['u-fakee', 'removed']], 'D\'s project was read as gone');
  assert.deepEqual(s.ended(), [`p-${ WS_D }-1`]);
  assert.ok(c.deleted.some((p) => p.endsWith('/rolebindings/dev-agent-exec-u-fakee')));
  assert.ok(!c.deleted.some((p) => p.includes('u-fakeb')), 'A\'s collaborator, whose read failed, keeps access');
});
