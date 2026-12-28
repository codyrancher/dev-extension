// A conversation route answers a person the same for a workspace that does not exist as for somebody else's, so an id
// tells nothing of which workspaces there are. The guard took every id it had not seen listed as the caller's own, so an
// unknown workspace reached the route (404, 200 or 503) while somebody else's was refused with 403.
//
// The real conversationGuardRow and conversationGuardMayHold, cut from server.mjs, behind the real objectOwnerFor and
// routeGuardFor in enforce mode, over the real conversation routes' pattern.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { conversationProject } from '../conversation-id.mjs';
import { convRoute } from '../dev-api/conv-route.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { projectMembersCallerRole } from '../dev-api/project-members.mjs';
import { routeGuardFor } from '../dev-api/route-guard.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

/** A top-level function of server.mjs, whole: from its declaration to the first line that closes it. */
function slice(name) {
  const at = SERVER.indexOf(`\nasync function ${ name }(`);

  assert.ok(at >= 0, `server.mjs declares ${ name }`);

  return SERVER.slice(at + 1, SERVER.indexOf('\n}\n', at) + 2);
}

const A = 'local---u-fakea';
const B = 'local---u-fakeb';
const C = 'local---u-fakec';
const ADOPTED = 'local---u-fakeadopted';

const inst = (name, owner) => ({ metadata: { name, labels: { 'dev.rancher.io/workspace': name, ...(owner ? { 'dev.rancher.io/owner': owner } : {}) } }, spec: { namespace: `dev-${ name }` } });
const INSTANCES = new Map([
  ['lte-fakea-ws1', inst('lte-fakea-ws1', A)],
  ['lte-fakeb-ws', inst('lte-fakeb-ws', B)],
  ['lte-fakec-ws', inst('lte-fakec-ws', C)],
  ['lte-nobodys', inst('lte-nobodys', '')],
]);
// B's project: C collaborates on it, and a viewer only reads.
const MEMBERSHIPS = (role) => ({
  byOwner: new Map([[B, {
    owner: B, ownerState: 'active', members: [{ userId: 'u-fakec', owner: C, role }],
  }]]),
  byOwnerUserId: new Map(),
});

function guardFor({ memberships = MEMBERSHIPS('collaborator') } = {}) {
  const listed = { items: { 'pod-a/1': { id: 'p-lte-fakea-ws1_fake-loc-1', owner: A } } };
  const free = {
    listingPodOf:          (person) => (person?.hasPod ? person.owner : ''),
    conversationRowFor:    async() => null,
    conversationDoc:       async() => listed,
    conversationProject,
    installationNamed:     async(name) => INSTANCES.get(name) || null,
    projectMembersCallerRole,
    projectMembersState:   { current: memberships },
  };
  const { conversationGuardRow } = new Function(...Object.keys(free), `${ slice('conversationGuardRow') }\n${ slice('conversationGuardMayHold') }\nreturn { conversationGuardRow };`)(...Object.values(free));
  const people = (caller) => caller.person;

  return routeGuardFor({
    classify: (req) => req.caller,
    // As server.mjs wires it: the caller's person, the id, and the caller.
    objectOf: objectOwnerFor({
      instance: free.installationNamed, row: async(id, caller) => conversationGuardRow(caller ? people(caller) : null, id, caller), agent: async() => ADOPTED,
    }),
    shareRoleOf: async(caller, object) => projectMembersCallerRole({ caller, workspace: INSTANCES.get(object.workspace) || null, memberships }),
    tables:      () => [[
      { method: 'GET', pattern: convRoute(), cls: 'p:conv1' },
      { method: 'GET', pattern: convRoute('/events'), cls: 'p:conv1' },
      { method: 'PATCH', pattern: convRoute(), cls: 'p:conv1' },
      { method: 'DELETE', pattern: convRoute(), cls: 'p:conv1' },
      { method: 'POST', pattern: convRoute('/type'), cls: 'p:conv1' },
    ]],
    setting:          () => 'enforce',
    workspaceSetting: () => 'enforce',
  });
}

const personC = ({ hasPod = true, admin = false } = {}) => ({
  class: 'person', names: [C], username: 'u-fakec', userId: 'u-fakec', admin, user: true, finish: '',
  person: { owner: C, names: [C], hasPod },
});
const ROUTES = [['GET', ''], ['GET', '/events'], ['PATCH', ''], ['DELETE', ''], ['POST', '/type']];

/** What the guard answers `caller` for `id` on each conversation route, as the bytes it would send (null: it passes). */
async function answers(guard, caller, id) {
  const out = [];

  for (const [method, suffix] of ROUTES) {
    out.push(JSON.stringify(await guard.check({ caller }, method, `/conversations/${ id }${ suffix }`)));
  }

  return out;
}

test('a person with a pod of their own: an unknown workspace\'s conversation and somebody else\'s get byte-identical 403s', async() => {
  const guard = guardFor();
  const others = await answers(guard, personC(), 'p-lte-fakea-ws1_fake-loc-1');

  assert.equal(others[0], JSON.stringify({ status: 403, body: { error: 'no such conversation here, or not yours' } }));
  assert.deepEqual(new Set(others).size, 1, 'one answer on every route');
  assert.deepEqual(await answers(guard, personC(), 'p-lte-nobody-999'), others, 'a workspace that does not exist');
  assert.deepEqual(await answers(guard, personC(), 'p-lte-fakea-ws1-7'), others, 'somebody else\'s, a conversation nobody listed');
  assert.deepEqual(await answers(guard, personC(), 'p-lte-nobodys-1'), others, 'a workspace nobody owns, which only an administrator starts in');
});

test('without a pod of their own, the same', async() => {
  const guard = guardFor();
  const others = await answers(guard, personC({ hasPod: false }), 'p-lte-fakea-ws1_fake-loc-1');

  assert.equal(others[0], JSON.stringify({ status: 403, body: { error: 'no such conversation here, or not yours' } }));
  assert.deepEqual(await answers(guard, personC({ hasPod: false }), 'p-lte-nobody-999'), others);
});

test('what conversationCreate makes in the caller\'s own pod still passes before it is listed', async() => {
  const passes = [null, null, null, null, null].map((v) => JSON.stringify(v));
  const guard = guardFor();

  assert.deepEqual(await answers(guard, personC(), 'p-lte-fakec-ws-3'), passes, 'their own workspace\'s');
  assert.deepEqual(await answers(guard, personC(), 'p-lte-fakeb-ws-2'), passes, 'a workspace they collaborate on: typing into their own conversation there');
  assert.deepEqual(await answers(guard, personC(), 'agent-5'), passes, 'their drawer\'s');
  assert.deepEqual(await answers(guard, personC(), 'h-hooks-2'), passes, 'their private workspace\'s');
  assert.deepEqual(await answers(guard, personC(), 'm-home-server-1'), passes, 'their machine workspace\'s, which no Installation names');

  // A viewer starts nothing in B's workspace (conversationCreate), so reads as a member and is refused the rest.
  const viewer = await answers(guardFor({ memberships: MEMBERSHIPS('viewer') }), personC(), 'p-lte-fakeb-ws-2');

  assert.deepEqual(viewer.map((a) => JSON.parse(a)?.status ?? 'pass'), ['pass', 'pass', 403, 403, 403]);
});

test('an administrator passes on an absent workspace as on an unowned one, since they can list both anyway', async() => {
  const guard = guardFor();

  assert.equal((await answers(guard, personC({ admin: true }), 'p-lte-nobody-999'))[0], 'null');
  assert.equal(JSON.parse((await answers(guard, personC({ admin: true }), 'p-lte-fakea-ws1-7'))[0]).status, 403, 'somebody else\'s still asks for a reason');
});

test('server.mjs hands the guard\'s row lookup the caller, which the collaborator rule reads', () => {
  assert.match(SERVER, /row: async\(id, caller\) => conversationGuardRow\(caller \? await people\.forCaller\(caller\)\.catch\(\(\) => null\) : null, id, caller\)/);
});
