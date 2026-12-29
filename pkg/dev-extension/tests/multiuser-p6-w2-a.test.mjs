import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  projectMembersResolveBindings, projectMembersMarkEndedTranscripts, projectMembersCallerRole, projectMembersCallerId,
} from '../dev-api/project-members.mjs';
import { accessPeopleFilterRegistrar } from '../dev-api/access-people.mjs';
import { collabExecPodFor, collabExecDeploymentName, collabExecUid } from '../dev-api/collab-exec.mjs';
import {
  membersIsSystemUser, membersSearchUsers, membersListForOwner, membersRecordNotify,
  membersMarkSeen, membersReadSeen, membersReadBell, membersMarkBellRead, membersReadEnded, membersCloseEnded,
} from '../dev-api/members.mjs';
import {
  routeGuardParse, routeGuardRule, routeGuardFor,
} from '../dev-api/route-guard.mjs';
import { reviewDocsFor } from '../dev-api/review-docs.mjs';
import { browserRelayActorOf, browserRelayTarget } from '../dev-api/browser-relay.mjs';
import {
  ADMISSION_CONFIG_MANAGED_BY_LABEL, ADMISSION_CONFIG_MANAGED_BY_VALUE, ADMISSION_CONFIG_WORKSPACE_LABEL,
  admissionConfigReconcile,
} from '../dev-api/admission-config.mjs';
import { callerClassPlace } from '../dev-api/caller-class.mjs';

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
    'seenMap[wsName]',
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

/** dev-api's own listing as `u-b` gets it, over the document's `items`. */
function listingFor(items, more = {}) {
  const deps = {
    conversationDoc:               async() => ({ items }),
    routeGuard:                    { caller: async() => ({ admin: false }) },
    personOf:                      async() => ({ userId: 'u-b', owner: 'local---u-b' }),
    conversationOwnersOf:          async() => (c) => c.owner,
    listingPodOf:                  () => '',
    projectMembersState:           { current: null },
    PERSON_RECORD_MOUNTS:          { users: '/none' },
    membersReadEnded,
    fs,
    path,
    meUsers:                       { get: async() => [] },
    people:                        { people: async() => [] },
    accessPeopleOwnerDisplayNames: () => new Map(),
    capacity:                      { who: async() => null, conversationLines: () => new Map() },
    freshness:                     () => ({}),
    ...more,
  };
  const start = SERVER_SRC.indexOf('async function conversationsAnswer(');
  // eslint-disable-next-line no-new-func
  const answer = new Function(...Object.keys(deps), `${ SERVER_SRC.slice(start, SERVER_SRC.indexOf('\n}\n', start) + 2) }\nreturn conversationsAnswer;`)(...Object.values(deps));

  return async() => (await answer(new URL('http://dev-api/conversations'), {})).conversations;
}

test('a conversation that ended with a share is listed by its name and its CLI until its person puts it away', async(t) => {
  const home = tmpDir();
  const homeDir = path.join(home, 'u-b');

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  projectMembersMarkEndedTranscripts({
    fs, path, homeDir, kind: 'removed', owner: 'local---u-a', ownerName: 'A', conversations: [{ id: 'p-lte-ws1-7', workspace: 'lte-ws1', title: 'Fix the list', cli: 'agy' }, { id: 'p-lte-ws1-8', workspace: 'lte-ws1' }],
  });
  // dev-api's own document lists the second one for some hours yet.
  const items = {
    'p-lte-ws1-8': { id: 'p-lte-ws1-8', owner: 'local---u-b', workspace: 'lte-ws1', title: 'Tidy up', state: 'ended' },
    'p-lte-b-1':   { id: 'p-lte-b-1', owner: 'local---u-b', workspace: 'lte-b', title: 'Mine', state: 'idle' },
  };
  const rows = listingFor(items, { PERSON_RECORD_MOUNTS: { users: home } });
  const listed = async() => (await rows()).map((c) => [c.id, c.title, c.cli || '', !!c.endedByShare]).sort();
  const away = (id) => membersCloseEnded({ fs, path, homeDir, id });
  const mine = ['p-lte-b-1', 'Mine', '', false];

  assert.deepEqual(await listed(), [mine, ['p-lte-ws1-7', 'Fix the list', 'agy', true], ['p-lte-ws1-8', 'Tidy up', '', true]]);
  assert.equal(away('p-lte-ws1-8'), true);
  assert.deepEqual(await listed(), [mine, ['p-lte-ws1-7', 'Fix the list', 'agy', true]], 'not one of theirs like any other either');
  assert.equal(away('p-lte-ws1-7'), true);
  assert.deepEqual(await listed(), [mine]);
  assert.deepEqual([away('p-lte-b-1'), away('constructor')], [false, false], 'only one that ended so');
});

test('two people\'s conversations with one id are two rows: neither hides the other, and a place in line is on the row of who waits', async() => {
  const id = 'p-lte-ws1-1';
  const theirs = { id, owner: 'local---u-a', workspace: 'lte-ws1', title: 'Theirs', state: 'idle' };
  const line = (mine) => ({ who: async() => null, conversationLines: () => new Map([[id, { place: 2, mine }]]) });
  const shared = {
    projectMembersState:                 { current: {} },
    kube:                                { list: () => [{ metadata: { name: 'lte-ws1' } }] },
    LABEL_WORKSPACE:                     'workspace',
    isDrawerConversationId:              () => false,
    conversationBefore:                  () => false,
    projectMembersCallerRole:            () => 'viewer',
    accessPeopleResolveOwnerDisplayName: () => 'A',
    membersReadEnded:                    () => ({}),
  };
  const look = (rows) => rows.map((c) => [c.title, !!c.readOnly, !!c.endedByShare, c.line?.place || 0]);

  // A viewer now, whose own conversation from before no agent lists any more.
  assert.deepEqual(look(await listingFor({ theirs }, { ...shared, membersReadEnded: () => ({ [id]: { workspace: 'lte-ws1', title: 'Mine, ended' } }) })()), [
    ['Theirs', true, false, 0], ['Mine, ended', true, true, 0],
  ]);
  const both = { theirs, own: { ...theirs, owner: 'local---u-b', title: 'Mine' } };

  assert.deepEqual(look(await listingFor(both, { ...shared, capacity: line(true) })()), [['Theirs', true, false, 0], ['Mine', false, false, 2]]);
  assert.deepEqual(look(await listingFor(both, { ...shared, capacity: line(false) })()), [['Theirs', true, false, 2], ['Mine', false, false, 0]], 'as an administrator sees everybody\'s line');
});

test('POST /workspaces/:w/proofs sends a collaborator\'s command into their own pod, from their own agent and from the original one (N=59, V103)', async() => {
  const resolved = projectMembersResolveBindings({
    ownerUserId:      'u-owner1',
    projectId:        'p-proj1',
    backingNamespace: 'local-p-proj1',
    prtbs:            [
      { metadata: { name: 'prtb-own' }, userName: 'u-owner1', roleTemplateName: 'workbench-owner' },
      { metadata: { name: 'prtb-col' }, userName: 'u-collab1', roleTemplateName: 'workbench-collaborator' },
    ],
  });
  const memberships = { byOwnerUserId: new Map([['u-owner1', resolved]]), byOwner: new Map([[resolved.owner, resolved]]) };
  const deployName = collabExecDeploymentName('lte-shared-ws', 'u-collab1');
  const start = SERVER_SRC.indexOf("['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/proofs$/,");
  const asked = async(caller) => {
    const made = [];
    const deps = {
      INSTANCES:           '/apis/appsplus.io/v1alpha1/appinstances',
      routeGuard:          { caller: async() => caller },
      k8s:                 async(url) => (url.includes('/pods?') ? { items: [{ metadata: { name: `${ deployName }-pod1` }, status: { phase: 'Running' } }] } : { metadata: { name: 'lte-shared-ws', labels: { 'dev.rancher.io/owner': resolved.owner } } }),
      projectMembersNow:   async() => memberships,
      projectMembersState: { current: memberships },
      projectMembersCallerRole,
      projectMembersCallerId,
      failure:             (status, message) => Object.assign(new Error(message), { status }),
      wsProofKeys:         {},
      crypto:              {},
      proofMint:           ({ person }) => ({ ticket: `for ${ person }` }),
      collabExecEnsure:    async({ userId }) => void made.push(userId),
      collabExecPodFor,
      secretFromStores:    async(key, owner) => `${ key } of ${ owner }`,
    };
    // eslint-disable-next-line no-new-func
    const route = new Function(...Object.keys(deps), `return ${ SERVER_SRC.slice(start, SERVER_SRC.indexOf("}, 'p:ws1'],", start)) }}];`)(...Object.values(deps));

    return { made, answer: await route[2](['', 'lte-shared-ws'], null, { origin: 'dev-shell' }, {}).catch((e) => e.status) };
  };
  const names = ['local---u-collab1'];

  // The original agent's pod names no user id (caller-class.mjs), only whose it is.
  for (const caller of [{ userId: 'u-collab1' }, { person: 'local---u-collab1', admin: true }]) {
    const { made, answer } = await asked({ class: 'agent', names, ...caller });

    assert.deepEqual([made, answer], [['u-collab1'], {
      ticket: 'for local---u-collab1', execDeploy: deployName, execPod: deployName, execPodName: `${ deployName }-pod1`, actorUid: collabExecUid('u-collab1'), umask: '002', actor: { userId: 'u-collab1', owner: names[0] }, gitName: `GIT_NAME of ${ names[0] }`, gitEmail: `GIT_EMAIL of ${ names[0] }`,
    }]);
  }
  assert.equal((await asked({ class: 'agent', names: ['local---u-else'], person: 'local---u-else', admin: true })).answer, 403, 'an administrator nobody shared with');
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

test('S29 real-world fix: admissionConfigReconcile stamps dev-lte-live provenance', async() => {
  const liveNsUrl = '/api/v1/namespaces/dev-lte-live';
  const liveInstUrl = '/apis/appsplus.io/v1alpha1/appinstances/lte-live';
  const store = new Map([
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

  // Before reconcile, dev-lte-live lacks S29 provenance.
  const livePod = { metadata: { name: 'lte-live-0', namespace: 'dev-lte-live', uid: 'uid-live' }, status: { phase: 'Running' }, spec: {} };

  assert.equal(callerClassPlace([livePod], { instance: store.get(liveInstUrl), namespaceObj: store.get(liveNsUrl) }).class, 'unproven');

  assert.deepEqual(await admissionConfigReconcile({ k8s }), { stampedLive: true });
  assert.equal(store.get(liveNsUrl).metadata.labels[ADMISSION_CONFIG_MANAGED_BY_LABEL], ADMISSION_CONFIG_MANAGED_BY_VALUE);
  assert.equal(store.get(liveNsUrl).metadata.labels[ADMISSION_CONFIG_WORKSPACE_LABEL], 'lte-live');
  const placed = callerClassPlace([livePod], { instance: store.get(liveInstUrl), namespaceObj: store.get(liveNsUrl) });

  assert.equal(placed.class, 'workspace');
  assert.equal(placed.workspace, 'lte-live');

  // Second reconcile is a no-op.
  assert.deepEqual(await admissionConfigReconcile({ k8s }), { stampedLive: false });

  // Without Installation lte-live, dev-lte-live is NOT stamped (S29 stays strict).
  store.delete(liveInstUrl);
  store.set(liveNsUrl, { metadata: { name: 'dev-lte-live', labels: { 'dev.rancher.io/workspace': 'lte-live' } } });
  const rogue = await admissionConfigReconcile({ k8s });

  assert.equal(rogue.stampedLive, false);
  assert.equal(store.get(liveNsUrl).metadata.labels[ADMISSION_CONFIG_MANAGED_BY_LABEL], undefined);

  // server.mjs wires it, and the marks S28 goes by, on startup and 60s interval.
  assert.match(SERVER_SRC, /async function admissionConfigReconcileRun\(\) \{\n {2}personProjectsMark\(\{ k8s \}\)\.catch\(/);
  assert.equal(SERVER_SRC.split('admissionConfigReconcileRun().catch(').length - 1, 2);
});
