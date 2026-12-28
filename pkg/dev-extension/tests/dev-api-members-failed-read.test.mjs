// One failed read of a project's members revoked every collaborator of its owner: their exec access went, their
// conversations in the owner's workspaces were ended, and each was told they had been removed. A failed or partial read
// keeps the members last read; only a read that succeeds and leaves someone out removes them.
//
// The real projectMembersLoadAll and projectMembersSync, and server.mjs's projectMembersSyncRun sliced out, over a fake
// apiserver whose reads can fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  projectMembersLoadAll, projectMembersSync,
} from '../dev-api/project-members.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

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
    if (p.includes('/rolebindings')) {
      return { items: [{ metadata: { name: `dev-agent-exec-${ memberOf(p) }` } }] };
    }
    if (p.includes('/deployments')) {
      return p.includes('labelSelector') ? { items: [{ metadata: { name: `${ p.includes(WS_D) ? WS_D : WS }-u-x`, labels: { 'dev.rancher.io/user': memberOf(p) } } }] } : { spec: { template: { spec: { containers: [{ image: 'fake/ws:1' }] } } } };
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

/** server.mjs's projectMembersSyncRun, over the real module and `c`; `ended` the conversations it ended. */
function syncRun(c, { instancesFail = () => false, peopleFail = () => false } = {}) {
  const start = SERVER.indexOf('const projectMembersSyncRun = singleFlight(async() => {');
  const source = SERVER.slice(start, SERVER.indexOf('\n});\n', start) + 4);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'members-read-'));
  const it = { ended: [], home, told: [] };
  const free = {
    singleFlight:                (fn) => fn,
    people:                      {
      people: async() => {
        if (peopleFail()) {
          throw Object.assign(new Error('records timed out'), { status: 504 });
        }

        return ['a', 'b', 'd', 'e'].map((x) => ({ userId: `u-fake${ x }`, owner: `local---u-fake${ x }`, state: 'active' }));
      },
    },
    k8s:                         async(p, opts) => {
      if (p.startsWith('/fake/instances')) {
        if (instancesFail()) {
          throw Object.assign(new Error('installations timed out'), { status: 504 });
        }

        return { items: c.instances };
      }

      return c.k8s(p, opts);
    },
    INSTANCES:                   '/fake/instances',
    LABEL_WORKSPACE:             'dev.rancher.io/workspace',
    meUsers:                     { get: async() => [] },
    accessPeopleOwnerDisplayNames: () => new Map(),
    projectMembersLoadAll,
    projectMembersSync,
    projectMembersPlace:         async() => {},
    projectMembersPlacing:       () => ({}),
    projectMembersSaid:          () => {},
    kubeList:                    () => null,
    toolNamespacesNow:           async() => [],
    projectMembersState:         { current: null, synced: null },
    fs,
    path,
    PERSON_RECORD_MOUNTS:        { users: home },
    agentsHeldPods:              new Map([
      ['local---u-fakeb', { held: { conversations: [{ id: `p-${ WS }-1`, workspace: WS }] } }],
      ['local---u-fakee', { held: { conversations: [{ id: `p-${ WS_D }-1`, workspace: WS_D }] } }],
    ]),
    personPodNamespace:          () => 'dev-u-u-fakeb',
    agentsApiOwn:                { of: () => ({ call: async(route, opts) => (it.ended.push(JSON.parse(opts.body).id), {}) }) },
    agentsApiClient:             null,
    // What it shows a page then: whoever watches /members reads the memberships put in place just now.
    hubPublish:                  (wanted) => ['/members', '/registrar'].filter(wanted).forEach((topic) => it.told.push([topic, it.state.current.byOwner.get(OWNER)?.collaborators.length])),
    console:                     { log: () => {}, error: () => {} },
  };

  it.state = free.projectMembersState;
  it.run = new Function(...Object.keys(free), `${ source }\nreturn projectMembersSyncRun;`)(...Object.values(free));
  it.bells = () => (fs.existsSync(path.join(home, 'u-fakeb')) ? fs.readdirSync(path.join(home, 'u-fakeb'), { recursive: true }).filter((f) => /bell/.test(String(f))) : []);

  return it;
}

test('the sync: a failed read revokes nobody; a read that leaves B out removes B', async() => {
  const c = cluster();
  let instancesFail = false;
  const s = syncRun(c, { instancesFail: () => instancesFail });

  await s.run();
  assert.equal(s.state.current.complete, true);

  c.fail.add('prtbs');
  c.deleted.length = 0;
  const failed = await s.run();

  assert.deepEqual(failed.revocations, [], 'nobody revoked on a read that failed');
  assert.deepEqual(c.deleted, [], 'B\'s exec access and exec Deployment stay');
  assert.deepEqual(s.ended, [], 'B\'s conversation in A\'s workspace runs on');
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
  assert.deepEqual(s.ended, []);

  // Read whole: B is left out, so B is removed, and what B ran in A's workspace is ended.
  instancesFail = false;
  const removed = await s.run();

  assert.deepEqual(removed.revocations.map((r) => [r.member, r.kind]), [['u-fakeb', 'removed']]);
  assert.deepEqual(s.ended, [`p-${ WS }-1`]);
  assert.ok(c.deleted.some((p) => p.endsWith('/rolebindings/dev-agent-exec-u-fakeb')), 'B\'s exec access goes');
  assert.equal(s.bells().length, 1, 'and B is told');
});

test('a read that succeeds without the owner\'s project removes its members; one that fails does not', async() => {
  const c = cluster();
  const s = syncRun(c);

  await s.run();
  c.fail.add('projects');
  assert.deepEqual((await s.run()).revocations, []);
  assert.deepEqual(s.ended, []);

  c.fail.clear();
  c.projects = false;
  assert.deepEqual((await s.run()).revocations.map((r) => [r.member, r.kind]), [['u-fakeb', 'removed']]);
  assert.deepEqual(s.ended, [`p-${ WS }-1`]);
});

test('records that cannot be read keep the members last read', async() => {
  const c = cluster();
  let fail = false;
  const s = syncRun(c, { peopleFail: () => fail });

  await s.run();
  fail = true;
  const kept = await s.run();

  assert.deepEqual(kept.revocations, []);
  assert.deepEqual([s.state.current.complete, s.state.current.failed], [false, ['records']]);
  assert.deepEqual(s.state.current.byOwner.get(OWNER).collaborators, ['u-fakeb']);
});

test('one owner\'s members that cannot be read stay, while an owner a read that succeeded left out loses theirs', async() => {
  const c = cluster({ second: true });
  const s = syncRun(c);

  await s.run();
  assert.deepEqual([...s.state.current.byOwner.keys()].sort(), [OWNER, OWNER_D]);
  c.fail.add('prtbs');
  c.dProject = false;
  const r = await s.run();

  assert.deepEqual(r.revocations.map((x) => [x.member, x.kind]), [['u-fakee', 'removed']], 'D\'s project was read as gone');
  assert.deepEqual(s.ended, [`p-${ WS_D }-1`]);
  assert.ok(c.deleted.some((p) => p.endsWith('/rolebindings/dev-agent-exec-u-fakee')));
  assert.ok(!c.deleted.some((p) => p.includes('u-fakeb')), 'A\'s collaborator, whose read failed, keeps access');
});
