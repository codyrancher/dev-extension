import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  projectMembersResolveBindings, projectMembersMarkEndedTranscripts, projectMembersCallerRole,
} from '../dev-api/project-members.mjs';
import { accessPeopleFilterRegistrar } from '../dev-api/access-people.mjs';
import { collabExecPodFor, collabExecDeploymentName, collabExecUid } from '../dev-api/collab-exec.mjs';
import {
  membersIsSystemUser, membersSearchUsers, membersListForOwner, membersRecordNotify,
  membersMarkSeen, membersReadSeen, membersReadBell, membersMarkBellRead, membersReadEnded,
} from '../dev-api/members.mjs';
import {
  routeGuardParse, routeGuardRule, routeGuardFor,
} from '../dev-api/route-guard.mjs';
import { reviewDocsFor } from '../dev-api/review-docs.mjs';
import { browserRelayActorOf, browserRelayTarget } from '../dev-api/browser-relay.mjs';
import {
  ADMISSION_CONFIG_MAP, ADMISSION_CONFIG_MANAGED_BY_LABEL, ADMISSION_CONFIG_MANAGED_BY_VALUE, ADMISSION_CONFIG_WORKSPACE_LABEL,
  admissionConfigClusterAdmins, admissionConfigSync, admissionConfigReconcile,
} from '../dev-api/admission-config.mjs';
import { callerClassPlace } from '../dev-api/caller-class.mjs';
import { askNamespaces } from './admission-cel.mjs';

const SERVER_SRC = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p6-w2-a-'));
}

test('P6.4: membersListForOwner returns projectId, backingNamespace, members, and legacy stockMembers (N2.10)', () => {
  const resolved = projectMembersResolveBindings({
    ownerUserId:      'u-owner1',
    projectId:        'p-proj1',
    backingNamespace: 'local-p-proj1',
    prtbs:            [
      { metadata: { name: 'prtb-own' }, userName: 'u-owner1', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'prtb-col' }, userName: 'u-collab1', roleTemplateName: 'workbench-collaborator' },
      { metadata: { name: 'prtb-vwr' }, userName: 'u-viewer1', roleTemplateName: 'workbench-viewer' },
      { metadata: { name: 'prtb-stk' }, userName: 'u-legacy1', roleTemplateName: 'project-member' },
    ],
  });
  const memberships = {
    byOwnerUserId: new Map([['u-owner1', resolved]]),
    byOwner:       new Map([[resolved.owner, resolved]]),
  };
  const users = [
    { metadata: { name: 'u-collab1' }, username: 'collab1', displayName: 'Collab One' },
    { metadata: { name: 'u-viewer1' }, username: 'viewer1', displayName: 'Viewer One' },
    { metadata: { name: 'u-legacy1' }, username: 'legacy1', displayName: 'Legacy One' },
  ];
  const records = [
    { userId: 'u-collab1', owner: 'rancher-u-collab1', state: 'active' },
    { userId: 'u-legacy1', owner: 'rancher-u-legacy1', state: 'removed' },
  ];
  const activeConvsByUser = new Map([['u-collab1', 2]]);
  const out = membersListForOwner({
    ownerUserId: 'u-owner1', memberships, users, records, activeConvsByUser,
  });

  assert.equal(out.projectId, 'p-proj1');
  assert.equal(out.backingNamespace, 'local-p-proj1');
  assert.equal(out.members.length, 2);
  const collab = out.members.find((m) => m.userId === 'u-collab1');
  const viewer = out.members.find((m) => m.userId === 'u-viewer1');

  assert.equal(collab.role, 'collaborator');
  assert.equal(collab.hasWorkbenchAccess, true);
  assert.equal(collab.activeConversations, 2);
  assert.equal(viewer.role, 'viewer');
  assert.equal(viewer.hasWorkbenchAccess, false);
  assert.equal(out.stockMembers.length, 1);
  assert.equal(out.stockMembers[0].userId, 'u-legacy1');
  assert.equal(out.stockMembers[0].role, 'none');
  assert.equal(out.stockMembers[0].stockRoles[0].kind, 'stock-member');
});

test('P6.4 Q2(a): membersSearchUsers filters out Rancher internal system accounts and self, prioritizing Workbench users', () => {
  const users = [
    { metadata: { name: 'u-self1' }, username: 'self1', displayName: 'Self User', principalIds: ['local://u-self1'] },
    { metadata: { name: 'u-sys1' }, username: 'system-agent', displayName: 'System Account', principalIds: ['system://agent'] },
    { metadata: { name: 'u-sys2' }, username: 'u-sys2', displayName: 'Internal', principalIds: ['system://internal'] },
    { metadata: { name: 'u-off1' }, username: 'disabled1', displayName: 'Disabled User', enabled: false, principalIds: ['local://u-off1'] },
    { metadata: { name: 'u-user1' }, username: 'alex', displayName: 'Alex Example', principalIds: ['local://u-user1'] },
    { metadata: { name: 'u-user2' }, username: 'alex2', displayName: 'Alex Two', principalIds: ['local://u-user2'] },
  ];
  const records = [{ userId: 'u-user2', state: 'active' }];

  assert.equal(membersIsSystemUser(users[1]), true);
  assert.equal(membersIsSystemUser(users[2]), true);
  assert.equal(membersIsSystemUser(users[3]), true);
  assert.equal(membersIsSystemUser(users[4]), false);

  const res = membersSearchUsers({
    users, records, callerUserId: 'u-self1', query: 'alex',
  });

  assert.deepEqual(res.users.map((u) => u.userId), ['u-user2', 'u-user1']);
  assert.equal(res.users[0].hasWorkbenchAccess, true);
  assert.equal(res.users[1].hasWorkbenchAccess, false);
});

test('P6.4: membersRecordNotify, membersReadBell, membersMarkBellRead, and membersMarkSeen persist cleanly', () => {
  const home = tmpDir();

  try {
    const added = membersRecordNotify({
      fs,
      path,
      memberHomeDir: home,
      owner:         'rancher-u-a',
      ownerName:     'Owner A',
      memberUserId:  'u-b',
      action:        'added',
      toRole:        'viewer',
      at:            '2026-12-13T01:00:00Z',
    });

    assert.equal(added.audit.action, 'share-added');
    assert.match(added.item.text, /Owner A shared their workspaces with you\./);

    const bell1 = membersReadBell({ fs, path, homeDir: home });

    assert.equal(bell1.items.length, 1);
    assert.equal(bell1.unreadCount, 1);

    const bell2 = membersMarkBellRead({
      fs, path, homeDir: home, ids: [added.item.id], at: '2026-12-13T01:05:00Z',
    });

    assert.equal(bell2.unreadCount, 0);
    assert.equal(bell2.items[0].readAt, '2026-12-13T01:05:00Z');

    assert.deepEqual(membersReadSeen({ fs, path, homeDir: home }), {});
    const marked = membersMarkSeen({
      fs, path, homeDir: home, workspace: 'lte-shared-1', at: '2026-12-13T01:06:00Z',
    });

    assert.equal(marked.workspace, 'lte-shared-1');
    assert.equal(membersReadSeen({ fs, path, homeDir: home })['lte-shared-1'], '2026-12-13T01:06:00Z');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('P6.3: route-guard matrix enforces Viewer read-only + D14(a) 403 on tools/share vs Collaborator permissions', async() => {
  const viewerCaller = {
    class: 'person', username: 'u-b', names: ['rancher-u-b'], admin: false, user: true,
  };
  const collabCaller = {
    class: 'person', username: 'u-b', names: ['rancher-u-b'], admin: false, user: true,
  };
  const wsOwnerCaller = {
    class: 'person', username: 'u-a', names: ['rancher-u-a'], admin: false, user: true,
  };
  const wsObj = {
    kind: 'ws', workspace: 'lte-ws1', exists: true, owner: 'rancher-u-a',
  };
  const convObjA = {
    kind: 'conv', workspace: 'lte-ws1', exists: true, owner: 'rancher-u-a',
  };
  const convObjB = {
    kind: 'conv', workspace: 'lte-ws1', exists: true, owner: 'rancher-u-b',
  };
  const drawerObjA = {
    kind: 'conv', workspace: '', exists: true, owner: 'rancher-u-a',
  };
  const toolObj = {
    kind: 'tool', workspace: 'lte-ws1', exists: true, owner: 'rancher-u-a',
  };
  const shareObj = {
    kind: 'share', workspace: 'lte-ws1', exists: true, owner: 'rancher-u-a',
  };

  // Viewer: read-only on ws/conv, POST /seen allowed; 403 on running, stage, proofs, address-feedback, delete, conv writes, tools, share (D14a).
  assert.equal(routeGuardRule(viewerCaller, routeGuardParse('p:ws1'), wsObj, { method: 'GET', pathname: '/workspaces/lte-ws1/start', shareRole: 'viewer' }).pass, true);
  assert.equal(routeGuardRule(viewerCaller, routeGuardParse('p:ws1'), wsObj, { method: 'POST', pathname: '/workspaces/lte-ws1/seen', shareRole: 'viewer' }).pass, true);
  assert.equal(routeGuardRule(viewerCaller, routeGuardParse('p:conv1'), convObjA, { method: 'GET', pathname: '/conversations/p-lte-ws1-1/read', shareRole: 'viewer' }).pass, true);
  for (const [cls, obj, method, pathname] of [
    ['p:ws1', wsObj, 'POST', '/workspaces/lte-ws1/running'],
    ['p:ws1', wsObj, 'PUT', '/workspaces/lte-ws1/stage'],
    ['p:ws1', wsObj, 'POST', '/workspaces/lte-ws1/proofs'],
    ['p:ws1', wsObj, 'POST', '/workspaces/lte-ws1/address-feedback'],
    ['p:ws1', wsObj, 'DELETE', '/workspaces/lte-ws1'],
    ['p:conv1', convObjA, 'POST', '/conversations/p-lte-ws1-1/type'],
    ['p:conv1', convObjA, 'POST', '/conversations/p-lte-ws1-1/queue'],
    ['p:conv1', convObjA, 'DELETE', '/conversations/p-lte-ws1-1'],
    ['p:conv1', drawerObjA, 'GET', '/conversations/agent-1/read'],
    ['p:tool1', toolObj, 'GET', '/tools/lte-ws1/rancher'],
    ['p:tool1', toolObj, 'POST', '/tools/lte-ws1/dev-server'],
    ['p:share1', shareObj, 'GET', '/share/lte-ws1/dashboard.tar.gz'],
  ]) {
    const res = routeGuardRule(viewerCaller, routeGuardParse(cls), obj, { method, pathname, shareRole: 'viewer' });

    assert.equal(res.pass, false, `Viewer must be refused on ${ method } ${ pathname }`);
    assert.equal(res.status, 403);
  }

  // Collaborator: allowed on running, stage, proofs, address-feedback (F18.5), tools, share (F20.2), read-only on A's conv;
  // 403 on DELETE workspace (F18.4), PUT role, typing/ending A's conv, and A's drawer conv (F26.4).
  for (const [cls, obj, method, pathname] of [
    ['p:ws1', wsObj, 'POST', '/workspaces/lte-ws1/running'],
    ['p:ws1', wsObj, 'PUT', '/workspaces/lte-ws1/stage'],
    ['p:ws1', wsObj, 'POST', '/workspaces/lte-ws1/proofs'],
    ['p:ws1', wsObj, 'POST', '/workspaces/lte-ws1/address-feedback'],
    ['p:conv1', convObjA, 'GET', '/conversations/p-lte-ws1-1/read'],
    ['p:tool1', toolObj, 'POST', '/tools/lte-ws1/dev-server'],
    ['p:share1', shareObj, 'GET', '/share/lte-ws1/dashboard.tar.gz'],
  ]) {
    const res = routeGuardRule(collabCaller, routeGuardParse(cls), obj, { method, pathname, shareRole: 'collaborator' });

    assert.equal(res.pass, true, `Collaborator must pass on ${ method } ${ pathname }`);
  }
  for (const [cls, obj, method, pathname] of [
    ['p:ws1', wsObj, 'DELETE', '/workspaces/lte-ws1'],
    ['p:ws1', wsObj, 'PUT', '/workspaces/lte-ws1/role'],
    ['p:conv1', convObjA, 'POST', '/conversations/p-lte-ws1-1/type'],
    ['p:conv1', convObjA, 'DELETE', '/conversations/p-lte-ws1-1'],
    ['p:conv1', drawerObjA, 'GET', '/conversations/agent-1/read'],
  ]) {
    const res = routeGuardRule(collabCaller, routeGuardParse(cls), obj, { method, pathname, shareRole: 'collaborator' });

    assert.equal(res.pass, false, `Collaborator must be refused on ${ method } ${ pathname }`);
    assert.equal(res.status, 403);
  }

  // Workspace owner A on collaborator B's conversation: GET read + DELETE end allowed, POST type refused (F26.3).
  assert.equal(routeGuardRule(wsOwnerCaller, routeGuardParse('p:conv1'), convObjB, { method: 'GET', pathname: '/conversations/p-lte-ws1-2/read', shareRole: 'owner' }).pass, true);
  assert.equal(routeGuardRule(wsOwnerCaller, routeGuardParse('p:conv1'), convObjB, { method: 'DELETE', pathname: '/conversations/p-lte-ws1-2', shareRole: 'owner' }).pass, true);
  assert.equal(routeGuardRule(wsOwnerCaller, routeGuardParse('p:conv1'), convObjB, { method: 'POST', pathname: '/conversations/p-lte-ws1-2/type', shareRole: 'owner' }).pass, false);

  // End-to-end routeGuardFor check with shareRoleOf hook.
  const guard = routeGuardFor({
    classify:    async() => viewerCaller,
    objectOf:    async(kind) => (kind === 'share' ? shareObj : wsObj),
    shareRoleOf: async() => 'viewer',
    tables:      () => [[
      ['POST', /^\/workspaces\/([^/]+)\/seen$/, () => ({}), 'p:ws1'],
      ['GET', /^\/share\/([^/]+)\/([^/]+)\.tar\.gz$/, () => ({}), 'p:share1'],
    ]],
    setting: () => 'enforce',
  });

  assert.equal(await guard.check({}, 'POST', '/workspaces/lte-ws1/seen'), null);
  const denied = await guard.check({}, 'GET', '/share/lte-ws1/dashboard.tar.gz');

  assert.equal(denied?.status, 403);
});

test('P6.3 F18.3: reviewDocsFor isolates collaborator review drafts from workspace owner review documents', () => {
  const dir = tmpDir();

  try {
    const ownerRoot = path.join(dir, 'home-a', 'parts');
    const collabRoot = path.join(dir, 'home-b', 'parts');
    const wsRoot = path.join(dir, 'workspaces');

    fs.mkdirSync(path.join(wsRoot, 'pr-42'), { recursive: true });
    let currentActorRoot = '';
    const docs = reviewDocsFor({
      fs,
      path,
      root:            () => ownerRoot,
      rootOf:          (ws) => (ws === 'pr-42' ? ownerRoot : ''),
      actorRoot:       () => currentActorRoot,
      workspacesRoot:  () => wsRoot,
      workspaceRepo:   () => 'rancher/dashboard',
      defaultRepo:     'rancher/dashboard',
      workspacesForPr: (num) => (num === 42 ? ['pr-42'] : []),
    });

    // Owner A writes findings.
    currentActorRoot = ownerRoot;
    docs.write('rancher/dashboard', 42, 'comments.json', [{ id: 'a-1', body: 'Owner finding' }]);
    const stagedLink = path.join(wsRoot, 'pr-42', 'artifacts', 'review', 'comments.json');

    assert.equal(fs.lstatSync(stagedLink).isSymbolicLink(), true);
    const linkTargetBefore = fs.readlinkSync(stagedLink);

    // Collaborator B writes findings on the same PR: must land in B's own root without overwriting A's doc or symlink.
    currentActorRoot = collabRoot;
    docs.write('rancher/dashboard', 42, 'comments.json', [{ id: 'b-1', body: 'Collab finding' }]);
    assert.deepEqual(docs.read('rancher/dashboard', 42, 'comments.json'), [{ id: 'b-1', body: 'Collab finding' }]);
    assert.equal(fs.readlinkSync(stagedLink), linkTargetBefore);

    // Owner A's findings remain completely untouched.
    currentActorRoot = ownerRoot;
    assert.deepEqual(docs.read('rancher/dashboard', 42, 'comments.json'), [{ id: 'a-1', body: 'Owner finding' }]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P6.3 F21.1: browserRelayActorOf routes workspace command proofs to the proof actor browser pod', () => {
  const collabWsCaller = {
    class:     'workspace',
    workspace: 'lte-ws-a',
    owner:     'rancher-u-a',
    names:     ['rancher-u-a'],
    proof:     { person: 'rancher-u-b', origin: 'dev-shell' },
  };
  const actor = browserRelayActorOf(collabWsCaller);

  assert.equal(actor, 'rancher-u-b');
  const target = browserRelayTarget({ userId: 'u-b', owner: 'rancher-u-b' });

  assert.equal(target?.namespace, 'dev-u-u-b');
  assert.equal(target?.host, 'browser.dev-u-u-b.svc.cluster.local');
});

test('P6.3 F21.1: a CDP call reaches the browser of the person its proof names, whether asked by HTTP or by socket', async() => {
  const at = SERVER_SRC.indexOf('async function browserRelayPerson(');
  const records = [{ owner: 'rancher-u-a', userId: 'u-a' }, { owner: 'rancher-u-b', userId: 'u-b' }];
  // eslint-disable-next-line no-new-func
  const make = (people, personHere, enter = async() => {}) => new Function('browserRelayActorOf', 'people', 'personHere', 'agentGate', `${ SERVER_SRC.slice(at, SERVER_SRC.indexOf('\n}\n', at) + 2) }\nreturn browserRelayPerson;`)(browserRelayActorOf, { people }, personHere, { enter });
  const caller = { class: 'workspace', owner: 'rancher-u-a', proof: { person: 'rancher-u-b' } };
  const here = async() => records[0];

  assert.equal((await make(async() => records, here)({}, caller)).userId, 'u-b', 'the one who typed it, not the workspace\'s owner');
  assert.equal((await make(async() => records, here)({}, { class: 'person', owner: 'u-b' })).userId, 'u-b', 'by their id as well');
  assert.equal((await make(async() => null, here)({}, caller)).userId, 'u-a', 'whoever the request is by, when the records cannot be read');
  assert.equal(await make(async() => { throw new Error('unread'); }, async() => { throw new Error('nobody'); })({}, caller), null);
  await assert.rejects(make(async() => records, here, async(person) => Promise.reject(new Error(person.userId)))({}, caller), /^Error: u-b$/, 'and it says so when they may not reach it');
  assert.equal(SERVER_SRC.split('await browserRelayPerson(req, caller)').length, 3);
});

test('P6.3 N2.8 & server.mjs wiring: endedByShare, scope=shared, POST /share, F18.5, and /members* routes are wired', () => {
  const home = tmpDir();

  try {
    projectMembersMarkEndedTranscripts({
      fs,
      path,
      homeDir:       home,
      conversations: [{ id: 'p-lte-ws1-7', workspace: 'lte-ws1' }],
      kind:          'downgraded',
      owner:         'rancher-u-a',
      ownerName:     'Owner A',
      at:            '2026-12-13T01:10:00Z',
    });
    const ended = membersReadEnded({ fs, path, homeDir: home });

    assert.equal(ended['p-lte-ws1-7']?.kind, 'downgraded');
    assert.equal(ended['p-lte-ws1-7']?.ownerName, 'Owner A');
    // Theirs to go on with once they are a collaborator again, and only then.
    const now = (more, userId = 'u-b') => Object.keys(membersReadEnded({
      fs, path, homeDir: home, userId, memberships: { byOwner: new Map([['rancher-u-a', { ownerState: 'active', collaborators: ['u-b'], ...more }]]) },
    }));

    assert.deepEqual(now({}), []);
    assert.deepEqual(now({ collaborators: [], viewers: ['u-b'] }), ['p-lte-ws1-7'], 'a viewer');
    assert.deepEqual(now({}, 'u-c'), ['p-lte-ws1-7'], 'somebody else');
    assert.deepEqual(now({ ownerState: 'removed' }), ['p-lte-ws1-7'], 'an owner who is gone');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }

  for (const needle of [
    "scope === 'shared'",
    'shareRole,',
    'ownerRemoved:',
    'unseen:',
    "['GET', /^\\/members$/,",
    "['GET', /^\\/members\\/search$/,",
    "['POST', /^\\/members\\/notify$/,",
    "['GET', /^\\/members\\/notifications$/,",
    "['POST', /^\\/members\\/notifications\\/read$/,",
    "['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/seen$/,",
    "['POST', /^\\/share$/,",
    'endedByShare:',
    'browserRelayActorOf(caller)',
    'addressFeedbackOnce(m[1], await repoOf(url), number, req)',
  ]) {
    assert.ok(SERVER_SRC.includes(needle), `server.mjs must wire ${ needle }`);
  }
});

test('N=59 Blocker 4: POST /workspaces/:w/proofs resolves caller.userId when caller.username is absent and returns execPod/execDeploy/actorUid/umask/actor/gitName/gitEmail', async() => {
  // Agent pod caller sets caller.userId (not caller.username).
  const agentCaller = {
    class: 'agent', userId: 'u-collab1', names: ['rancher-u-collab1'], admin: false, user: true,
  };
  const resolved = projectMembersResolveBindings({
    ownerUserId:      'u-owner1',
    projectId:        'p-proj1',
    backingNamespace: 'local-p-proj1',
    prtbs:            [
      { metadata: { name: 'prtb-own' }, userName: 'u-owner1', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'prtb-col' }, userName: 'u-collab1', roleTemplateName: 'workbench-collaborator' },
    ],
  });
  const memberships = {
    byOwnerUserId: new Map([['u-owner1', resolved]]),
    byOwner:       new Map([[resolved.owner, resolved]]),
  };
  const role = projectMembersCallerRole({
    caller:    agentCaller,
    workspace: { name: 'lte-shared-ws', owner: resolved.owner },
    memberships,
  });

  assert.equal(role, 'collaborator');

  // Verify collaborator exec target resolution with agentCaller.userId (username absent).
  const actorUid = String(agentCaller.userId || agentCaller.username || '');

  assert.equal(actorUid, 'u-collab1');
  const deployName = collabExecDeploymentName('lte-shared-ws', actorUid);
  const k8s = async(url) => {
    if (url.includes('/pods?')) {
      return { items: [{ metadata: { name: `${ deployName }-pod1` }, status: { phase: 'Running' } }] };
    }

    return { items: [] };
  };
  const execTarget = await collabExecPodFor({ k8s, workspace: 'lte-shared-ws', userId: actorUid });

  assert.equal(execTarget.execDeploy, deployName);
  assert.equal(execTarget.execPod, `${ deployName }-pod1`);
  assert.equal(execTarget.uid, collabExecUid('u-collab1'));

  // Verify server.mjs POST /workspaces/:w/proofs reads caller.userId || caller.username and returns full collaborator proof fields.
  const proofsStart = SERVER_SRC.indexOf("['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/proofs$/,");

  assert.ok(proofsStart > 0, 'POST /workspaces/:w/proofs route must exist');
  const proofsEnd = SERVER_SRC.indexOf("}, 'p:ws1'],", proofsStart);

  assert.ok(proofsEnd > proofsStart, 'POST /workspaces/:w/proofs route block must terminate');
  const proofsBlock = SERVER_SRC.slice(proofsStart, proofsEnd);

  for (const needle of [
    "const actorUid = String(caller.userId || caller.username || '');",
    'execDeploy:  execTarget.execDeploy,',
    'execPod:     execTarget.execDeploy,',
    'execPodName: execTarget.execPod,',
    'actorUid:    execTarget.uid,',
    "umask:       '002',",
    'actor:       { userId: actorUid, owner: actorOwner },',
    "secretFromStores('GIT_NAME', actorOwner)",
    "secretFromStores('GIT_EMAIL', actorOwner)",
    'gitName:',
    'gitEmail:',
  ]) {
    assert.ok(proofsBlock.includes(needle), `POST /workspaces/:w/proofs must include ${ needle }`);
  }
});

test('N=59 Blocker 3: accessPeopleFilterRegistrar includes shared collaborator/viewer workspaces with metadata and excludes unowned, private, and unshared', () => {
  const resolvedA = projectMembersResolveBindings({
    ownerUserId:      'u-a',
    projectId:        'p-a',
    backingNamespace: 'local-p-a',
    ownerState:       'active',
    prtbs:            [
      { metadata: { name: 'prtb-a-own' }, userName: 'u-a', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'prtb-a-col' }, userName: 'u-b', roleTemplateName: 'workbench-collaborator' },
    ],
  });
  const resolvedC = projectMembersResolveBindings({
    ownerUserId:      'u-c',
    projectId:        'p-c',
    backingNamespace: 'local-p-c',
    ownerState:       'removed',
    prtbs:            [
      { metadata: { name: 'prtb-c-own' }, userName: 'u-c', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'prtb-c-vwr' }, userName: 'u-b', roleTemplateName: 'workbench-viewer' },
    ],
  });
  const resolvedD = projectMembersResolveBindings({
    ownerUserId:      'u-d',
    projectId:        'p-d',
    backingNamespace: 'local-p-d',
    ownerState:       'active',
    prtbs:            [
      { metadata: { name: 'prtb-d-own' }, userName: 'u-d', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'prtb-d-stk' }, userName: 'u-b', roleTemplateName: 'project-member' },
    ],
  });
  const memberships = {
    byOwner:       new Map([[resolvedA.owner, resolvedA], [resolvedC.owner, resolvedC], [resolvedD.owner, resolvedD]]),
    byOwnerUserId: new Map([['u-a', resolvedA], ['u-c', resolvedC], ['u-d', resolvedD]]),
  };
  const users = [
    { metadata: { name: 'u-a' }, username: 'testa', displayName: 'Test A' },
    { metadata: { name: 'u-c' }, username: 'testc', displayName: 'Test C' },
    { metadata: { name: 'u-d' }, username: 'testd', displayName: 'Test D' },
  ];
  const doc = {
    rev:        12,
    workspaces: [
      { name: 'ws-own', owner: 'rancher-u-b' },
      { name: 'ws-a-shared', owner: resolvedA.owner },
      { name: 'ws-a-private', owner: resolvedA.owner, private: true },
      { name: 'hooks', owner: resolvedA.owner },
      { name: 'ws-a-preview', owner: resolvedA.owner, preview: true },
      { name: 'ws-c-viewed', owner: resolvedC.owner },
      { name: 'ws-d-stock', owner: resolvedD.owner },
      { name: 'ws-other-unshared', owner: 'rancher-u-e' },
      { name: 'ws-unowned', owner: '' },
      { name: 'ws-no-owner' },
    ],
  };
  const callerB = {
    class: 'person', admin: false, user: true, username: 'u-b', names: ['rancher-u-b'],
  };
  const filtered = accessPeopleFilterRegistrar(doc, {
    caller: callerB,
    person: { owner: 'rancher-u-b', userId: 'u-b' },
    memberships,
    users,
  });

  assert.equal(filtered.rev, 12);
  assert.deepEqual(filtered.workspaces.map((w) => w.name), ['ws-own', 'ws-a-shared', 'ws-c-viewed']);
  assert.equal(filtered.workspaces[0].shareRole, undefined);
  assert.equal(filtered.workspaces[1].shareRole, 'collaborator');
  assert.equal(filtered.workspaces[1].ownerDisplayName, 'Test A');
  assert.equal(filtered.workspaces[1].ownerRemoved, false);
  assert.equal(filtered.workspaces[2].shareRole, 'viewer');
  assert.equal(filtered.workspaces[2].ownerDisplayName, 'Test C');
  assert.equal(filtered.workspaces[2].ownerRemoved, true);

  // Verify registrarAnswerFor in server.mjs passes memberships & ownerNames into accessPeopleFilterRegistrar.
  const regStart = SERVER_SRC.indexOf('async function registrarAnswerFor(req)');

  assert.ok(regStart > 0);
  const regBlock = SERVER_SRC.slice(regStart, regStart + 900);

  assert.ok(regBlock.includes('accessPeopleFilterRegistrar(doc, {'));
  assert.ok(regBlock.includes('memberships'));
  assert.ok(regBlock.includes('ownerNames'));
});

test('S29 real-world fix: admissionConfigSync & admissionConfigReconcile populate cluster admins from globalrolebindings and stamp dev-lte-live provenance', async() => {
  const bindings = [
    { globalRoleName: 'admin', userName: 'user-z9999' },
    { globalRoleName: 'admin', userName: 'user-z9999' },
    { globalRoleName: 'admin', userName: 'user-admin2' },
    { globalRoleName: 'user', userName: 'user-regular' },
    { globalRoleName: 'admin', userName: 'user-deleting', metadata: { deletionTimestamp: '2026-12-13T00:00:00Z' } },
    { globalRoleName: 'admin', userName: '' },
  ];

  assert.deepEqual(admissionConfigClusterAdmins(bindings), ['user-admin2', 'user-z9999']);

  const cmUrl = `/api/v1/namespaces/dev-system/configmaps/${ ADMISSION_CONFIG_MAP }`;
  const liveNsUrl = '/api/v1/namespaces/dev-lte-live';
  const liveInstUrl = '/apis/appsplus.io/v1alpha1/appinstances/lte-live';
  const grbUrl = '/apis/management.cattle.io/v3/globalrolebindings';
  const store = new Map([
    [cmUrl, { metadata: { name: ADMISSION_CONFIG_MAP, namespace: 'dev-system' }, data: { projects: '{"p-1":"u-a"}', 'project.p-1': 'u-a', admins: '["u-existing"]' } }],
    [grbUrl, { items: bindings }],
    [liveInstUrl, { metadata: { name: 'lte-live', labels: { 'dev.rancher.io/owner': 'rancher-user-z9999' } }, spec: { namespace: 'dev-lte-live' } }],
    [liveNsUrl, { metadata: { name: 'dev-lte-live', labels: { 'dev.rancher.io/workspace': 'lte-live', 'dev.rancher.io/app': 'lte-workspace' } } }],
  ]);
  const k8s = async(url, init = {}) => {
    const method = init.method || 'GET';

    if (method === 'GET') {
      if (!store.has(url)) {
        throw Object.assign(new Error('not found'), { status: 404 });
      }

      return store.get(url);
    }
    if (method === 'PATCH') {
      const held = store.get(url);
      const patch = JSON.parse(init.body);

      if (patch.data) {
        const nextData = { ...(held.data || {}) };

        for (const [k, v] of Object.entries(patch.data)) {
          if (v === null) {
            delete nextData[k];
          } else {
            nextData[k] = v;
          }
        }
        const next = { ...held, data: nextData };

        store.set(url, next);

        return next;
      }
      if (patch.metadata?.labels) {
        const next = {
          ...held,
          metadata: { ...held.metadata, labels: { ...(held.metadata?.labels || {}), ...patch.metadata.labels } },
        };

        store.set(url, next);

        return next;
      }
    }
    throw new Error(`unexpected ${ method } ${ url }`);
  };

  // Before reconcile, dev-lte-live lacks S29 provenance and user-z9999 is denied by S29.
  const livePod = { metadata: { name: 'lte-live-0', namespace: 'dev-lte-live', uid: 'uid-live' }, status: { phase: 'Running' }, spec: {} };

  assert.equal(callerClassPlace([livePod], { instance: store.get(liveInstUrl), namespaceObj: store.get(liveNsUrl) }).class, 'unproven');
  assert.equal(askNamespaces({
    object:  { metadata: { name: 'dev-ws1' } },
    request: { userInfo: { username: 'user-z9999', groups: ['system:authenticated'] } },
    params:  store.get(cmUrl),
  }).allowed, false);

  // Reconcile populates cluster admins (preserving existing admins & projects) and stamps dev-lte-live.
  const first = await admissionConfigReconcile({ k8s });

  assert.equal(first.wrote, true);
  assert.equal(first.stampedLive, true);
  assert.deepEqual(JSON.parse(store.get(cmUrl).data.admins), ['u-existing', 'user-admin2', 'user-z9999']);
  assert.equal(store.get(cmUrl).data['project.p-1'], 'u-a');
  assert.equal(store.get(liveNsUrl).metadata.labels[ADMISSION_CONFIG_MANAGED_BY_LABEL], ADMISSION_CONFIG_MANAGED_BY_VALUE);
  assert.equal(store.get(liveNsUrl).metadata.labels[ADMISSION_CONFIG_WORKSPACE_LABEL], 'lte-live');

  // After reconcile, S29 allows user-z9999 (still denying regular users) and callerClassPlace recognizes dev-lte-live.
  assert.equal(askNamespaces({
    object:  { metadata: { name: 'dev-ws1' } },
    request: { userInfo: { username: 'user-z9999', groups: ['system:authenticated'] } },
    params:  store.get(cmUrl),
  }).allowed, true);
  assert.equal(askNamespaces({
    object:  { metadata: { name: 'dev-ws1' } },
    request: { userInfo: { username: 'user-regular', groups: ['system:authenticated'] } },
    params:  store.get(cmUrl),
  }).allowed, false);
  const placed = callerClassPlace([livePod], { instance: store.get(liveInstUrl), namespaceObj: store.get(liveNsUrl) });

  assert.equal(placed.class, 'workspace');
  assert.equal(placed.workspace, 'lte-live');

  // Second reconcile is a no-op.
  const second = await admissionConfigReconcile({ k8s });

  assert.equal(second.wrote, false);
  assert.equal(second.stampedLive, false);

  // Direct admissionConfigSync also merges cluster admins from globalrolebindings.
  await admissionConfigSync({ k8s, projects: { 'p-1': 'u-a' }, admins: ['u-manual'] });
  assert.deepEqual(JSON.parse(store.get(cmUrl).data.admins), ['u-existing', 'u-manual', 'user-admin2', 'user-z9999']);

  // Without Installation lte-live, dev-lte-live is NOT stamped (S29 stays strict).
  store.delete(liveInstUrl);
  store.set(liveNsUrl, { metadata: { name: 'dev-lte-live', labels: { 'dev.rancher.io/workspace': 'lte-live' } } });
  const rogue = await admissionConfigReconcile({ k8s });

  assert.equal(rogue.stampedLive, false);
  assert.equal(store.get(liveNsUrl).metadata.labels[ADMISSION_CONFIG_MANAGED_BY_LABEL], undefined);

  // server.mjs wires admissionConfigReconcileRun on startup and 60s interval.
  assert.ok(SERVER_SRC.includes('async function admissionConfigReconcileRun()'));
  assert.ok(SERVER_SRC.includes('admissionConfigReconcileRun().catch('));
});
