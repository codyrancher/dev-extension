// A list of workspaces that could not be read, or not for the one who asks, is a 503 (V74). As a shorter list it told
// the page that somebody's own workspace isn't here or isn't theirs, for as long as dev-api couldn't look them up.
//
// server.mjs's answers sliced out, over what each of them reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { accessPeopleFilterRegistrar, accessPeopleOwnerDisplayNames, accessPeopleResolveOwnerDisplayName } from '../dev-api/access-people.mjs';
import { projectMembersCallerRole } from '../dev-api/project-members.mjs';
import { routeGuardFor } from '../dev-api/route-guard.mjs';

const SERVER = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dev-api', 'server.mjs'), 'utf8');
const slice = (name) => {
  const start = SERVER.indexOf(`async function ${ name }(`);

  return SERVER.slice(start, SERVER.indexOf('\n}\n', start) + 2);
};
const LIST = SERVER.indexOf("  ['GET', /^\\/workspaces$/, async(m, url, body, req) => {");
const ROUTE = SERVER.slice(SERVER.indexOf('async(', LIST), SERVER.indexOf("\n  }, 'p'],\n", LIST) + 4);
const DOC = SERVER.slice(SERVER.indexOf('let registrarDoc = null;'), SERVER.indexOf('/** Keep the list built this tick'));

const failure = (status, message) => Object.assign(new Error(message), { status });
const MINE = 'local---u-a';
const row = (name, owner) => ({ name, owner, state: 'running' });
const inst = (name, owner) => ({ metadata: { name, labels: { workspace: name, 'dev.rancher.io/owner': owner } }, spec: { app: 'lte-workspace' } });
const A = { class: 'person', admin: false, names: [MINE], username: 'u-a' };
const READ = { byOwner: new Map(), byOwnerUserId: new Map(), loadedAt: '2026-12-01T00:00:00.000Z' };

/** The answers, for a caller, their person and the memberships as `given` has them, each a function that may throw. */
function answers(given = {}) {
  const at = {
    stored: async() => ({ workspaces: [row('lte-mine', MINE), row('lte-other', 'local---u-b'), row('lte-nobodys', '')] }), caller: async() => A, person: async() => ({ owner: MINE, userId: 'u-a' }), memberships: async() => READ, ...given,
  };
  const free = {
    failure,
    REGISTRAR:           'dev-workspaces',
    readDoc:             () => at.stored(),
    routeGuard:          { caller: () => at.caller() },
    personOf:            () => at.person(),
    projectMembersNow:   () => at.memberships(),
    projectMembersState: { current: null },
    projectMembersCallerRole,
    accessPeopleFilterRegistrar,
    accessPeopleOwnerDisplayNames,
    accessPeopleResolveOwnerDisplayName,
    meUsers:             { get: async() => [] },
    people:              { people: async() => [] },
    kube:                { list: () => [inst('lte-mine', MINE), inst('lte-other', 'local---u-b')], get: () => undefined },
    capacity:            { who: async() => null, lineOf: () => null },
    wsSetup:             { records: new Map() },
    wsStarts:            new Map(),
    wsStartRead:         async() => ({ deployment: null, reading: {} }),
    membersReadSeen:     () => at.opened || {},
    PERSON_RECORD_MOUNTS: { users: '/dev-users' },
    LABEL_WORKSPACE:     'workspace',
    LABEL_CLUSTER:       'cluster',
    PREVIEW_APP:         'preview',
    DEFAULT_REPO:        'rancher/dashboard',
    fs,
    path,
  };
  const names = ['workspacesAskedBy', 'projectMembersRead', 'registrarAnswerFor', 'wsStartAnswer'];
  const fns = new Function(...Object.keys(free), `${ DOC }\n${ names.map(slice).join('\n') }\nreturn { ${ names.join(', ') }, list: ${ ROUTE } };`)(...Object.values(free)); // eslint-disable-line no-new-func

  return {
    registrar: () => fns.registrarAnswerFor({}).then((d) => d.workspaces.map((w) => w.name)),
    mine:      (scope = 'mine') => fns.list([], new URL(`http://dev-api/workspaces?scope=${ scope }`), null, {}).then((d) => d.workspaces.map((w) => w.name)),
    shared:    () => fns.list([], new URL('http://dev-api/workspaces?scope=shared'), null, {}).then((d) => d.workspaces),
    start:     (name) => fns.wsStartAnswer(name),
  };
}

const unread = (e) => e.status === 503 && /Try again in a moment\.$/.test(e.message);
const lost = async() => {
  throw new Error('connection refused');
};

test('a person gets their own, and an administrator everything', async() => {
  assert.deepEqual(await answers().registrar(), ['lte-mine']);
  assert.deepEqual(await answers().mine(), ['lte-mine']);
  assert.deepEqual(await answers({ caller: async() => ({ ...A, admin: true }) }).registrar(), ['lte-mine', 'lte-other', 'lte-nobodys']);
});

test('while whoever asks can\'t be told, or whether they are an administrator, the answer is a 503', async() => {
  for (const given of [{ caller: lost }, { person: lost }, { caller: async() => ({ ...A, admin: null }) }]) {
    await assert.rejects(answers(given).registrar(), unread);
    await assert.rejects(answers(given).mine(), unread);
  }
  // As the guard itself hands on a caller it could not look up.
  const guard = routeGuardFor({ classify: lost, objectOf: async() => null });

  await assert.rejects(answers({ caller: () => guard.caller({}) }).registrar(), unread);
});

test('a dev-api that has just started and has read no list yet has no empty one to give', async() => {
  for (const stored of [async() => null, lost]) {
    await assert.rejects(answers({ stored }).registrar(), unread);
    // Nor does it say of a workspace that it isn't there.
    await assert.rejects(answers({ stored }).start('lte-mine'), unread);
  }
  // The list as last written is one, an empty one too.
  assert.deepEqual(await answers({ stored: async() => ({ workspaces: [] }) }).registrar(), []);
  await assert.rejects(answers({ stored: async() => ({ workspaces: [] }) }).start('lte-mine'), { status: 404 });
});

test('until it has read who shares with whom, somebody shared with is not told that nobody does', async() => {
  const memberships = async() => ({ byOwner: new Map(), byOwnerUserId: new Map(), loadedAt: '', complete: false });

  await assert.rejects(answers({ memberships }).registrar(), unread);
  await assert.rejects(answers({ memberships }).mine('shared'), unread);
  assert.deepEqual(await answers({ memberships }).mine(), ['lte-mine'], 'their own need no such reading');
  assert.deepEqual(await answers().mine('shared'), []);
});

test('what is shared with somebody says whether they have opened it, under the name the pages read', async() => {
  const entry = { ownerState: 'active', members: [{ userId: 'u-a', owner: MINE, role: 'viewer' }] };
  const memberships = async() => ({ ...READ, byOwner: new Map([['local---u-b', entry]]) });
  const row = async(opened) => (await answers({ memberships, opened }).shared()).map(({ name, shareRole, seen }) => ({ name, shareRole, seen }));

  assert.deepEqual(await row({}), [{ name: 'lte-other', shareRole: 'viewer', seen: false }]);
  assert.deepEqual(await row({ 'lte-other': '2026-12-01T00:00:00.000Z' }), [{ name: 'lte-other', shareRole: 'viewer', seen: true }]);
});
