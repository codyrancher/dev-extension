// "{Member} sees that you deleted it, and why", every such question said, and nobody told them: the reason went to a log
// (V62). What an administrator does to somebody's workspace or agent is now told in their bell, after it is done.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { accessPeopleStopAgent } from '../dev-api/access-people.mjs';
import { hooksStoreCreate } from '../dev-api/hooks-store.mjs';
import { projectMembersCallerRole } from '../dev-api/project-members.mjs';
import { routeGuardAdminAudit, routeGuardAdminReason, ROUTE_GUARD_ADMIN_REASON_MESSAGE } from '../dev-api/route-guard.mjs';
import { personIdOf } from '../person-id.mjs';

const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../dev-api/server.mjs'), 'utf8');
const LEE = 'u-lee';
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
const fail = (status) => Object.assign(new Error(`${ status }`), { status });

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));

  assert.ok(start >= 0, `no ${ name }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** The handler of one route, as server.mjs has it. */
function handler(head, cls) {
  const start = server.indexOf(`  ${ head }`);

  assert.ok(start >= 0, `no ${ head }`);
  const text = server.slice(start, server.indexOf(`, '${ cls }'],\n`, start));

  return text.slice(text.indexOf('async('));
}

function rig({
  owner = `local---${ LEE }`, act = async(what) => ({ name: what }), start = null, replicas = 1, notices = true, members = null, records = [], unread = false,
} = {}) {
  const objects = new Map([[`${ INSTANCES }/lte-one`, { metadata: { name: 'lte-one', labels: { 'dev.rancher.io/owner': owner } } }]]);
  const calls = [];
  let title = 'Fix the login page';
  const k8s = async(url, { method = 'GET', body } = {}) => {
    if (url.includes('/configmaps')) {
      if (method === 'GET') {
        return url.includes('?') ? { items: [] } : objects.get(url) || Promise.reject(fail(404));
      }
      if (!notices) {
        throw fail(503);
      }
      const o = JSON.parse(body);

      objects.set(method === 'POST' ? `${ url }/${ o.metadata.name }` : url, o);

      return o;
    }
    if (url.includes('/deployments/')) {
      return { spec: { replicas } };
    }

    return objects.get(url) || Promise.reject(fail(404));
  };
  const hooksStore = hooksStoreCreate({ k8s, hooksRootFor: () => '' });
  const done = (what) => async(...args) => {
    calls.push([what, ...args]);
    title = 'gone';

    return act(what);
  };
  const scope = {
    k8s, hooksStore, INSTANCES, projectMembersCallerRole, routeGuardAdminReason, routeGuardAdminAudit, ROUTE_GUARD_ADMIN_REASON_MESSAGE, personIdOf, accessPeopleStopAgent,
    projectMembersState: { current: members },
    projectMembersNow:   async() => members,
    personHere:          async() => ({}),
    conversationDoc:     async() => ({ items: {} }),
    routeGuard:          { caller: async(req) => req.caller },
    people:              { byOwner: async() => null, people: async() => records },
    meUsers:             { get: async() => [{ metadata: { name: 'u-dana' }, displayName: 'Dana Shah' }] },
    failure:             (status, text) => Object.assign(new Error(text), { status }),
    hooksPublishChange:  () => calls.push(['published']),
    capacity:            {
      titleOf: () => title, pause: done('pause'), leave: async() => {}, start: async() => start,
    },
    installationNamed: async() => ({}),
    installationRead:  async(name) => (unread ? Promise.reject(fail(500)) : objects.get(`${ INSTANCES }/${ name }`) || null),
    wsStartAsked:      done('start'),
    workspaceDelete:   done('delete'),
    console:           { log() {}, error: (line) => calls.push(['logged', line]) },
  };
  // eslint-disable-next-line no-new-func
  const made = new Function(...Object.keys(scope), `${ ['meNameOf', 'adminNameOf', 'ownerUserId', 'adminActTold', 'workspaceRoleOf', 'peopleRead', 'wsRequireAdminReasonIfOther', 'wsRunningAsked'].map(slice).join('\n') }
    return {
      running: ${ handler('[\'POST\', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/running$/', 'p:ws1') },
      remove: ${ handler('[\'DELETE\', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})$/', 'p:ws1') },
      members: ${ handler('[\'GET\', /^\\/members$/', 'p:me') },
      search: ${ handler('[\'GET\', /^\\/members\\/search$/', 'p:me') },
      stopAgent: ${ handler('[\'POST\', /^\\/people\\/([a-z0-9][a-z0-9._-]{0,120})\\/stop-agent$/', 'a') },
    };`)(...Object.values(scope));
  const url = new URL('http://dev-api/workspaces/lte-one?tree=1');
  const dana = {
    class: 'person', admin: true, username: 'u-dana', names: ['local---u-dana'],
  };
  const req = (reason = 'the disk is full', caller = dana) => ({ caller, headers: reason ? { 'x-dev-admin-reason': reason } : {} });

  return {
    calls, req, dana, members: () => made.members([], url), search: () => made.search([], url),
    running:   (body, r = req()) => made.running(['', 'lte-one'], url, body, r),
    remove:    (r = req()) => made.remove(['', 'lte-one'], url, {}, r),
    stopAgent: (r = req(), who = LEE) => made.stopAgent(['', who], url, {}, r),
    told:      async() => (await hooksStore.list({ userId: LEE, owner: `local---${ LEE }`, name: 'Lee Doe' })).notices.map(({ id, at, byId, ...rest }) => rest),
  };
}

const said = (action) => ({
  action, workspace: 'lte-one', workspaceTitle: 'Fix the login page', by: 'Dana Shah', reason: 'the disk is full',
});

for (const [what, press, action, ran] of [
  ['deleted', (r) => r.remove(), 'workspace-delete', 'delete'],
  ['paused', (r) => r.running({ running: false, pause: true }), 'workspace-pause', 'pause'],
  ['stopped by an older page', (r) => r.running({ running: false }), 'workspace-pause', 'start'],
  ['started', (r) => r.running({ running: true }), 'workspace-start', 'start'],
]) {
  test(`the owner of a workspace an administrator ${ what } is told who and why, with the title it had`, async() => {
    const r = rig();

    assert.deepEqual(await press(r), { name: ran });
    assert.deepEqual(await r.told(), [said(action)]);
    assert.deepEqual(r.calls.map(([call]) => call), [ran, 'published'], 'after it is done');
  });
}

test('one that waits in line is told as started; one that was only asked about is not', async() => {
  const inLine = rig({ start: { name: 'lte-one', running: false, line: { place: 2 } } });

  await inLine.running({ running: true });
  assert.deepEqual(await inLine.told(), [said('workspace-start')]);
  const asked = rig({ start: { name: 'lte-one', running: false, held: { why: 'no room' } } });

  await asked.running({ running: true });
  assert.deepEqual(await asked.told(), []);
});

test('a reason a header cannot carry as typed is told as it was typed', async() => {
  const typed = 'it’s stuck — 100% of the disk';
  const r = rig();

  assert.throws(() => new Headers({ 'x-dev-admin-reason': typed }), TypeError);
  await r.remove(r.req(`utf-8''${ encodeURIComponent(typed) }`));
  await r.remove(r.req('100% full'));
  await r.remove(r.req('utf-8\'\'%zz'));
  assert.deepEqual((await r.told()).map((n) => n.reason), ['utf-8\'\'%zz', '100% full', typed]);
});

test('nothing is told of what did not happen, was not asked, or is one\'s own', async() => {
  const refused = rig({ act: async() => Promise.reject(fail(502)) });

  await assert.rejects(refused.remove(), { status: 502 });
  await assert.rejects(refused.running({ running: false, pause: true }), { status: 502 });
  assert.deepEqual(await refused.told(), []);
  const silent = rig();

  await assert.rejects(silent.remove(silent.req('')), { status: 400 });
  assert.deepEqual([silent.calls, await silent.told()], [[], []]);
  const own = rig({ owner: 'local---u-dana' });

  await own.remove(own.req(''));
  await own.running({ running: false, pause: true }, own.req(''));
  assert.deepEqual(own.calls.map(([call]) => call), ['delete', 'pause']);
  assert.equal(own.calls[1][2], null, 'a pause of one\'s own keeps no reason');
  const shared = rig({ members: { byOwner: new Map([[`local---${ LEE }`, { members: [{ userId: 'u-dana', owner: 'local---u-dana', role: 'collaborator' }] }]]) } });

  await shared.remove(shared.req(''));
  assert.deepEqual(await shared.told(), [], 'whoever works in it needs no reason, an administrator too');
  const lee = rig();

  await lee.remove(lee.req('', { class: 'person', admin: false, username: LEE, names: [`local---${ LEE }`] }));
  assert.deepEqual(await lee.told(), []);
});

test('somebody whose agent was stopped is told, and not when it was not running or is one\'s own', async() => {
  const r = rig();

  await r.stopAgent();
  assert.deepEqual(await r.told(), [{ action: 'stop-agent', by: 'Dana Shah', reason: 'the disk is full' }]);
  const idle = rig({ replicas: 0 });

  await idle.stopAgent();
  assert.deepEqual(await idle.told(), []);
  const own = rig();

  await own.stopAgent(own.req(), 'u-dana');
  assert.deepEqual(own.calls, []);
});

test('what could not be read is nobody\'s and nobody: nothing is done, and it says to try again', async() => {
  const whose = rig({ unread: true });

  await assert.rejects(whose.remove(whose.req('')), { status: 503, message: 'Workbench could not check whose workspace this is. Try again in a moment.' });
  await assert.rejects(whose.running({ running: false }, whose.req('')), { status: 503 });
  const who = rig({ records: null });

  // Who of the members has access is on those records too: everybody was shown without.
  for (const ask of [who.stopAgent, who.members, who.search]) {
    await assert.rejects(ask(), { status: 503, message: 'The people could not be read just now. Try again in a moment.' });
  }
  assert.deepEqual([whose.calls, who.calls], [[], []]);
});

test('an administrator known by no name is one of the administrators, never a user id; their pod speaks for them', async() => {
  const r = rig();

  await r.remove(r.req('tidying up', { ...r.dana, username: 'u-x9', names: [] }));
  await r.remove(r.req('tidying up', { class: 'agent', admin: true, names: ['local---u-dana'], person: 'local---u-dana' }));
  assert.deepEqual((await r.told()).map((n) => n.by), ['Dana Shah', '']);
});

test('what was done stands when it cannot be told, and the log says so', async() => {
  const r = rig({ notices: false });

  assert.deepEqual(await r.remove(), { name: 'delete' });
  assert.match(r.calls.at(-1).join(' '), /logged .*u-lee was not told of workspace-delete: 503/);
  const nobodys = rig({ owner: 'someone-else' });

  await nobodys.remove();
  assert.match(nobodys.calls.at(-1).join(' '), /an owner nobody knows was not told/);
});

test('a tool stopped in a workspace is told with the workspace\'s title', () => {
  const stop = slice('adminStopUserTool');

  assert.match(stop, /\.\.\.\(isPersonalTarget \? \{\} : \{ workspaceTitle: capacity\.titleOf\(workspace\) \}\)/);
  assert.ok(stop.indexOf('await stopTool(') < stop.indexOf('recordToolStopped('));
});
