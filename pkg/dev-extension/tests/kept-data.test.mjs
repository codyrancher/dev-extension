// A setup over what an earlier Workbench left on the node (V64): whoever set that up has their notes and chats back,
// nobody else is given them, nobody is locked out, and nothing is deleted to get in. The records are the real ones
// (person-record.mjs, person-scope.mjs, access-people.mjs) over a cluster in memory, and the folders real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import {
  personEnsure, personRecordEarlier, personRecordLegacyPlaces, personRecordMounts, personRecordParse,
  PERSON_RECORD_AGENT_POD, PERSON_RECORD_KINDS, PERSON_RECORD_MOUNTS, PERSON_RECORD_OWNER_FILE,
} from '../dev-api/person-record.mjs';
import {
  personScopeAdopted, personScopeFor, personScopeRecords, PERSON_SCOPE_NOBODY,
} from '../dev-api/person-scope.mjs';
import { accessPeopleRevocationSweep } from '../dev-api/access-people.mjs';
import { agentPlaces, agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { heldFor } from '../dev-api/hub-pace.mjs';
import { personPodNamespace, PERSON_POD_NAME } from '../dev-api/person-pod.mjs';
import { ROUTE_GUARD_UNFINISHED, routeGuardAdminAudit } from '../dev-api/route-guard.mjs';
import { markerOf, SETUP_MARKER } from '../install-situation.mjs';
import {
  personIdNamespace, personIdOf, personIdValid, PERSON_ID_STORE_SECRET,
} from '../person-id.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const failure = (status, message) => Object.assign(new Error(message), { status });
const MOUNTED = { '/agent-workspace': 'agent', '/dev-workspaces': 'workspaces', '/dev-users': 'users' };

/** A top-level declaration of server.mjs, as it is written. */
function slice(name) {
  const start = server.search(new RegExp(`^((async )?function|const) ${ name }\\b`, 'm'));
  const end = /\n\}[);]*\n|(?<=^const [^\n]*;)\n/.exec(server.slice(start));

  assert.ok(start >= 0 && end, `server.mjs has no ${ name }`);

  return server.slice(start, start + end.index + end[0].length);
}

/** Where a path in dev-api is here: its mounts are folders under `root`. */
function onNode(root, p) {
  const mount = Object.keys(MOUNTED).find((m) => typeof p === 'string' && (p === m || p.startsWith(`${ m }/`)));

  return mount ? path.join(root, MOUNTED[mount], p.slice(mount.length)) : p;
}

/** `node:fs` as dev-api has it. */
function mounted(root, over = fs) {
  return new Proxy(over, {
    get: (target, key) => {
      if (key === 'promises') {
        return mounted(root, target.promises);
      }

      // An owner is root's to give, and the tests run as nobody much.
      return typeof target[key] !== 'function' ? target[key] : /chown/.test(String(key)) ? async() => {} : (...args) => target[key](...args.map((arg) => onNode(root, arg)));
    },
  });
}

/** One Rancher: its users, who of them is an administrator, its objects, and the node's folders, which outlive those. */
function rancher(t, { users = ['u-ann', 'u-bob', 'u-cat'], admins = ['u-ann', 'u-bob'] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kept-'));

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of Object.values(MOUNTED)) {
    fs.mkdirSync(path.join(root, dir));
  }

  return {
    root, users, admins: new Set(admins), objects: new Map(), rows: {}, installations: [], stores: [], held: null,
  };
}

function k8sOf(cluster) {
  const { objects } = cluster;

  return async(at, init = {}) => {
    const [p, query] = at.split('?');
    const method = init.method || 'GET';

    if (p.endsWith('/v3/users')) {
      return { items: cluster.users.map((name) => ({ metadata: { name }, displayName: `Person ${ name }` })) };
    }
    if (p.endsWith('/deployments/dev-api')) {
      const mounts = Object.entries(MOUNTED);

      return {
        spec: {
          template: {
            spec: {
              volumes:    mounts.map(([, name]) => ({ name, hostPath: { path: name === 'workspaces' ? '/var/lib/rancher/dev-workspaces' : `/var/lib/rancher/dev-extension/${ name }` } })),
              containers: [{ name: 'api', volumeMounts: mounts.map(([mountPath, name]) => ({ name, mountPath })) }],
            },
          },
        },
      };
    }
    if (method === 'GET' && query) {
      const [key, value] = decodeURIComponent(query.replace('labelSelector=', '')).split('=');

      return { items: [...objects].filter(([o, body]) => o.split('/').at(-2) === p.split('/').pop() && body.metadata.labels?.[key] === value).map(([, body]) => structuredClone(body)) };
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);

      if (objects.has(`${ p }/${ body.metadata.name }`)) {
        throw failure(409, 'AlreadyExists');
      }
      objects.set(`${ p }/${ body.metadata.name }`, body);

      return body;
    }
    if (!objects.has(p)) {
      throw failure(404, `not found: ${ p }`);
    }
    if (method === 'PUT') {
      objects.set(p, JSON.parse(init.body));
    }
    if (method === 'PATCH') {
      const { data, metadata = {} } = JSON.parse(init.body);

      cluster.patched?.();
      const held = objects.get(p);

      if (metadata.resourceVersion && metadata.resourceVersion !== held.metadata.resourceVersion) {
        throw failure(409, 'the object has been modified');
      }
      Object.assign(held.data ||= {}, data);
      Object.assign(held.metadata.annotations ||= {}, metadata.annotations);
    }

    return structuredClone(objects.get(p));
  };
}

/** A dev-api on it, just started: what it holds is read again. */
function devApi(cluster) {
  const k8s = k8sOf(cluster);
  const said = [];
  const files = mounted(cluster.root);
  const stubs = {
    k8s,
    failure,
    heldFor,
    path,
    fs:                      files,
    process:                 { pid: 7 },
    console:                 { log: (line) => said.push(line), error: (line) => said.push(line) },
    NAMESPACE:               'dev-system',
    WS_PERSON_READER:        { namespace: 'dev-system', name: 'external-services-api' },
    SECRET_KIND_LABEL:       'dev.rancher.io/kind',
    INSTANCES:               '/installations',
    PERSON_RECORD_SELECTOR:  'dev.rancher.io/kind=person-record',
    WORKSPACES_ROOT:         '/dev-workspaces',
    AGENT_ROOT:              '/agent-workspace',
    STRATA_DIR:              '/dev-workspaces/.strata',
    STRATA_STORES:           { '': 'strata.db' },
    secretStores:            { get: async() => ({ items: cluster.stores }) },
    conversationDoc:         async() => ({ items: cluster.rows }),
    strataDbAt:              async(dir) => new DatabaseSync(onNode(cluster.root, `${ dir }/strata.db`)),
    routeGuard:              { caller: async(req) => ({ class: 'person', username: req.who, admin: cluster.admins.has(req.who), user: true }) },
    userIsAdmin:             async(userId) => cluster.admins.has(userId),
    kubeList:                (kind) => (kind === 'instances' ? { items: cluster.installations } : kind === 'personRecords' ? cluster.held : null),
    releaseCopyState:        { release: '1.2.3' },
    partsPerson:             () => null,
    ROUTE_GUARD_UNFINISHED,
    routeGuardAdminAudit,
    personRecordEarlier,
    personRecordLegacyPlaces,
    personRecordMounts,
    personEnsure,
    personScopeAdopted,
    personScopeFor,
    personScopeRecords,
    personIdNamespace,
    personIdOf,
    personIdValid,
    PERSON_ID_STORE_SECRET,
    PERSON_RECORD_AGENT_POD,
    PERSON_RECORD_KINDS,
    PERSON_RECORD_MOUNTS,
    PERSON_RECORD_OWNER_FILE,
    agentPlacesAdopted,
    personPodNamespace,
    PERSON_POD_NAME,
    AsyncLocalStorage,
    callerRequest:           new AsyncLocalStorage(),
  };
  const names = [
    'people', 'peopleRecordsNow', 'meUsers', 'meNameOf', 'meNothingHeld', 'strataHasNotes', 'adoptText', 'adoptHome', 'adoptFound', 'adoptAsked', 'adoptOwnerKeep', 'personFinish',
    'personUnsaved', 'personFinished', 'systemAdopt', 'personMaking', 'personMade', 'personHere', 'meAnswer', 'autoAdopted', 'autoWriteJson', 'conversationOwnersOf', 'conversationBefore',
    'SYSTEM_SETUP_MARKER', 'systemSetupDone',
  ];
  // eslint-disable-next-line no-new-func
  const api = new Function(...Object.keys(stubs), `const personOf = async(req) => people.forCaller({ class: 'person', names: ['local---' + req.who], username: req.who });
${ names.map(slice).join('\n') }\nreturn { ${ names.join(', ') } };`)(...Object.values(stubs));

  return {
    ...api,
    said,
    k8s,
    /** What the page does as `who`: the setup's last step. */
    adopt: (who, body) => api.systemAdopt({ who }, body),
    /** The minute's keeping of whose the first places are. */
    tick:  async() => api.adoptOwnerKeep(personIdOf(await api.people.agentOwner())),
    sweep: async() => accessPeopleRevocationSweep({ k8s, records: await api.people.people(), hasAccess: async(uid) => cluster.admins.has(uid) }),
    /** The notes `who` reads, through their own record. */
    notes: async(who) => {
      const person = await api.personHere({ who });
      const file = path.join(api.people.scope(person).path('notes'), 'strata.db');

      return files.existsSync(file) ? new DatabaseSync(onNode(cluster.root, file)).prepare('SELECT text FROM notes').all().map((r) => r.text) : [];
    },
  };
}

function writeNote(cluster, dir, text) {
  const at = path.join(cluster.root, dir);

  fs.mkdirSync(at, { recursive: true });
  const db = new DatabaseSync(path.join(at, 'strata.db'));

  db.exec('CREATE TABLE IF NOT EXISTS notes (text TEXT)');
  db.prepare('INSERT INTO notes VALUES (?)').run(text);
  db.close();
}

/** What the agent pod keeps of GET /me/agent's last answer (seed/claude-credentials.mjs). */
function agentTold(cluster, userId) {
  fs.writeFileSync(path.join(cluster.root, 'agent', '.agent-places'), JSON.stringify({ at: '', pod: PERSON_RECORD_AGENT_POD, places: agentPlaces({ userId }) }));
}

/** Workbench removed, its folders kept: everything it had in the cluster goes. */
function removed(cluster) {
  cluster.objects.clear();
  cluster.stores = [];
}

const refusedAs = (finish) => (e) => e.status === 409 && e.finish === finish && e.message === ROUTE_GUARD_UNFINISHED[finish];

test('removal, setup, adoption, sweep: whoever set it up before has their notes and chats again, and still after the sweep', async(t) => {
  const cluster = rancher(t);
  const first = devApi(cluster);

  await assert.rejects(first.personHere({ who: 'u-ann' }), refusedAs('setup'));
  assert.equal((await first.adopt('u-ann')).userId, 'u-ann');
  writeNote(cluster, 'workspaces/.strata', 'Ann\'s note');
  assert.deepEqual(await first.notes('u-ann'), ['Ann\'s note']);
  removed(cluster);

  const again = devApi(cluster);

  // The setup finds a note and the sessions' rows, and knows whose: nobody is asked.
  cluster.rows = { 'agent-1': { id: 'agent-1', workspace: '' } };
  assert.equal(await again.personFinish(), 'setup');
  const answer = await again.adopt('u-ann');

  assert.deepEqual([answer.adopted, answer.userId], [true, 'u-ann']);
  assert.equal(await again.personFinish(), '');
  assert.deepEqual(await again.notes('u-ann'), ['Ann\'s note']);
  assert.equal((await again.conversationOwnersOf())(cluster.rows['agent-1']), 'local---u-ann');
  assert.deepEqual((await again.sweep()).revoked, []);
  assert.deepEqual(await again.notes('u-ann'), ['Ann\'s note']);
  // Asked again, it changes nothing.
  assert.deepEqual((await again.adopt('u-bob')).wrote, []);
});

test('another administrator sets it up again: places of their own for them, and the earlier one\'s are theirs when they come', async(t) => {
  const cluster = rancher(t);

  await devApi(cluster).adopt('u-ann');
  writeNote(cluster, 'workspaces/.strata', 'Ann\'s note');
  removed(cluster);
  const api = devApi(cluster);

  cluster.rows = { 'agent-1': { id: 'agent-1', workspace: '' } };
  assert.equal((await api.adopt('u-bob')).userId, 'u-ann');
  assert.deepEqual(await api.notes('u-bob'), []);
  assert.deepEqual(await api.notes('u-ann'), ['Ann\'s note']);
  const [ann, bob] = await Promise.all(['u-ann', 'u-bob'].map((who) => api.personHere({ who })));

  assert.deepEqual([ann, bob].map(agentPlacesAdopted), [true, false]);
  // Never nobody's, which an administrator is shown.
  assert.equal((await api.conversationOwnersOf())(cluster.rows['agent-1']), 'local---u-ann');
});

test('a record made for the earlier one gives them no access: the sweep takes it away, and nobody is locked out by that', async(t) => {
  const cluster = rancher(t);

  await devApi(cluster).adopt('u-ann');
  removed(cluster);
  cluster.admins.delete('u-ann');
  const api = devApi(cluster);

  await api.adopt('u-bob');
  assert.deepEqual((await api.sweep()).revoked.map((r) => r.userId), ['u-ann']);
  // Set up still: with the one record that says so removed, everybody was answered that it was not.
  assert.equal(await api.personFinish(), '');
  assert.equal((await api.personHere({ who: 'u-bob' })).userId, 'u-bob');
  await assert.rejects(api.personHere({ who: 'u-ann' }), /access to Workbench was removed/);
  assert.equal(await api.people.agent(), null);
  assert.equal(await api.people.agentOwner(), 'local---u-ann');
  // An administrator always has access, so one made one again is let back in.
  cluster.admins.add('u-ann');
  assert.equal((await api.personHere({ who: 'u-ann' })).state, 'active');
});

test('removed by a version that kept no file: whose it is comes from what the agent pod was last told', async(t) => {
  const cluster = rancher(t);

  writeNote(cluster, 'workspaces/.strata', 'Ann\'s note');
  agentTold(cluster, 'u-ann');
  const api = devApi(cluster);

  // As it is locked today: every page is told to finish the setup, which an administrator's page asks for by itself.
  await assert.rejects(api.personHere({ who: 'u-bob' }), refusedAs('setup'));
  assert.equal((await api.adopt('u-bob')).userId, 'u-ann');
  assert.deepEqual(await api.notes('u-ann'), ['Ann\'s note']);
  assert.deepEqual(await api.notes('u-bob'), []);
  // Kept at once: the pod's own file is written over by its next answer.
  assert.equal(JSON.parse(fs.readFileSync(path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE), 'utf8')).userId, 'u-ann');
});

for (const [what, prepare] of [
  ['nothing says whose', () => {}],
  ['a name that is no user here', (cluster) => agentTold(cluster, 'u-gone')],
  ['files that are not JSON', (cluster) => ['agent/.agent-places', `workspaces/${ PERSON_RECORD_OWNER_FILE }`].forEach((f) => fs.writeFileSync(path.join(cluster.root, f), '{'))],
]) {
  test(`${ what }: an administrator is asked, and nothing is made until they answer`, async(t) => {
    const cluster = rancher(t);

    writeNote(cluster, 'workspaces/.strata', 'Somebody\'s note');
    prepare(cluster);
    const api = devApi(cluster);

    cluster.rows = { 'agent-1': { id: 'agent-1', workspace: '' } };
    await assert.rejects(api.personHere({ who: 'u-bob' }), refusedAs('whose'));
    for (const body of [undefined, {}, { mine: 'true' }]) {
      await assert.rejects(api.adopt('u-bob', body), refusedAs('whose'));
    }
    assert.equal(cluster.objects.size, 0);
    // Nobody's row is shown to an administrator, so until then it is held by somebody who is nobody.
    assert.equal((await api.conversationOwnersOf())(cluster.rows['agent-1']), PERSON_SCOPE_NOBODY);

    assert.equal((await api.adopt('u-bob', { mine: true })).userId, 'u-bob');
    assert.deepEqual(await api.notes('u-bob'), ['Somebody\'s note']);
    assert.equal(api.said.filter((line) => /admin-audit .*"actor":"u-bob".*kept data theirs/.test(line)).length, 1);
  });
}

test('not theirs: places of their own, and what is there stays there and is shown to nobody', async(t) => {
  const cluster = rancher(t);

  writeNote(cluster, 'workspaces/.strata', 'Somebody\'s note');
  const api = devApi(cluster);

  cluster.rows = { 'agent-1': { id: 'agent-1', workspace: '' } };
  assert.equal((await api.adopt('u-bob', { mine: false })).userId, 'u-bob');
  assert.equal(await api.personFinish(), '');
  assert.deepEqual(await api.notes('u-bob'), []);
  assert.deepEqual(await api.notes('u-cat'), []);
  assert.ok(!agentPlacesAdopted(await api.personHere({ who: 'u-bob' })));
  assert.equal((await api.conversationOwnersOf())(cluster.rows['agent-1']), PERSON_SCOPE_NOBODY);
  assert.ok(fs.existsSync(path.join(cluster.root, 'workspaces/.strata/strata.db')));
  await api.tick();
  assert.ok(!fs.existsSync(path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE)), 'nobody is said to have them');
  assert.equal(api.said.filter((line) => /kept data not theirs/.test(line)).length, 1);
  // Nor by what has no owner of its own: the Assistant's feed and the events of workspaces go by this.
  assert.equal(api.autoAdopted(await api.personHere({ who: 'u-bob' })), false);
});

test('not theirs: the next administrator to come is asked the same, and nobody else is', async(t) => {
  const cluster = rancher(t, { users: ['u-ann', 'u-bob', 'u-cat', 'u-dan', 'u-eve'], admins: ['u-ann', 'u-bob', 'u-dan', 'u-eve'] });

  writeNote(cluster, 'workspaces/.strata', 'Somebody\'s note');
  const api = devApi(cluster);

  await api.adopt('u-bob', { mine: false });
  // Not whoever answered, though they press again, and not somebody who could not answer it.
  assert.deepEqual((await api.adopt('u-bob', { mine: true })).wrote, []);
  assert.equal((await api.meAnswer({ who: 'u-bob' })).userId, 'u-bob');
  assert.equal((await api.personHere({ who: 'u-cat' })).agentPod, '');
  for (const ask of [() => api.meAnswer({ who: 'u-dan' }), () => api.personHere({ who: 'u-dan' }), () => api.adopt('u-dan')]) {
    await assert.rejects(ask(), refusedAs('whose'));
  }
  const dan = await api.adopt('u-dan', { mine: false });

  assert.deepEqual([dan.userId, dan.name], ['u-dan', 'Person u-dan']);
  assert.deepEqual(await api.notes('u-dan'), []);
  assert.equal((await api.meAnswer({ who: 'u-dan' })).adopted, false);

  // An administrator with a record is let back in, and not asked.
  const at = '/api/v1/namespaces/dev-u-u-bob/configmaps/person';

  cluster.objects.get(at).data['person.json'] = JSON.stringify({ ...JSON.parse(cluster.objects.get(at).data['person.json']), state: 'removed' });
  assert.equal((await api.personHere({ who: 'u-bob' })).state, 'active');

  // What dev-api holds of the records comes a moment after they are written. GET /me says it at once: the page asks that
  // next, and would put the question again.
  cluster.held = await api.k8s(`/api/v1/configmaps?labelSelector=${ encodeURIComponent('dev.rancher.io/kind=person-record') }`);
  setTimeout(() => {
    cluster.held = null;
  }, 100);
  assert.equal((await api.adopt('u-ann', { mine: true })).userId, 'u-ann');
  assert.equal((await api.meAnswer({ who: 'u-ann' })).adopted, true);
  assert.deepEqual(await api.notes('u-ann'), ['Somebody\'s note']);
  for (const who of ['u-bob', 'u-dan', 'u-eve']) {
    assert.equal((await api.meAnswer({ who })).adopted, false, 'theirs now, so nobody else is asked');
    assert.deepEqual(await api.notes(who), []);
  }
  assert.equal(await api.people.agentOwner(), 'local---u-ann');
  // Nor once their Rancher user is gone: whose it was is known.
  cluster.users = [...cluster.users.filter((id) => id !== 'u-ann'), 'u-fay'];
  cluster.admins.add('u-fay');
  api.meUsers.forget();
  fs.rmSync(path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE));
  assert.equal((await api.meAnswer({ who: 'u-fay' })).userId, 'u-fay');
});

test('`mine` counts only where nothing says whose', async(t) => {
  const cluster = rancher(t);

  writeNote(cluster, 'workspaces/.strata', 'Ann\'s note');
  agentTold(cluster, 'u-ann');
  const api = devApi(cluster);

  assert.equal((await api.adopt('u-bob', { mine: true })).userId, 'u-ann');
  assert.deepEqual(await api.notes('u-bob'), []);
  assert.equal(api.said.length, 0);
});

test('whose the first places are is kept beside them, for a Workbench set up before there was such a file too', async(t) => {
  const cluster = rancher(t);
  const file = path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE);
  const api = devApi(cluster);

  await api.adopt('u-ann');
  fs.rmSync(file);
  await api.tick();
  assert.deepEqual([JSON.parse(fs.readFileSync(file, 'utf8'))].map((o) => [o.userId, o.version]), [['u-ann', '1.2.3']]);
  const before = fs.statSync(file).mtimeMs;

  await api.tick();
  assert.equal(fs.statSync(file).mtimeMs, before, 'written once');
  fs.writeFileSync(file, JSON.stringify({ userId: 'u-bob' }));
  await api.tick();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).userId, 'u-ann');
  assert.match(server, /setInterval\(\(\) => \{\n {4}if \(auto\.holder\) \{\n {6}people\.agentOwner\(\)\.then\(\(owner\) => adoptOwnerKeep\(personIdOf\(owner\)\)\)/);
});

test('an Undo\'s record is taken up again with its own places, and one with a home of their own keeps it', async(t) => {
  const cluster = rancher(t);
  const api = devApi(cluster);

  await api.adopt('u-ann');
  await api.personHere({ who: 'u-bob' });
  const at = '/api/v1/namespaces/dev-u-u-ann/configmaps/person';
  const state = (next) => {
    const body = cluster.objects.get(at);

    body.data['person.json'] = JSON.stringify({ ...JSON.parse(body.data['person.json']), state: next });
  };

  state('restored');
  fs.rmSync(path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE));
  writeNote(cluster, 'workspaces/.strata', 'Ann\'s note');
  assert.equal(await api.personFinish(), 'setup');
  assert.equal((await api.adopt('u-bob')).userId, 'u-ann');
  assert.equal(personRecordParse(cluster.objects.get(at)).state, 'active');

  // The record that names the first places is gone, and the file names somebody with a home of their own since.
  cluster.objects.delete(at);
  fs.writeFileSync(path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE), JSON.stringify({ userId: 'u-bob' }));
  writeNote(cluster, 'users/u-bob/strata', 'Bob\'s own');
  assert.equal((await api.adopt('u-ann')).userId, 'u-bob');
  assert.deepEqual(await api.notes('u-bob'), ['Bob\'s own']);
});

test('nothing is made while what is here cannot be read, and only for a Rancher user', async(t) => {
  const cluster = rancher(t);
  const api = devApi(cluster);

  cluster.stores = null;
  await assert.rejects(api.adopt('u-ann'), (e) => e.status === 503);
  // Not told is no question of whose: the page asks again.
  await assert.rejects(api.personHere({ who: 'u-ann' }), refusedAs('setup'));
  cluster.stores = [];
  api.meNothingHeld.forget();
  await assert.rejects(api.adopt(''), (e) => e.status === 400);
  assert.equal(cluster.objects.size, 0);
});

test('a kept chat of a workspace is not its new namesake\'s, nor one\'s that is gone nobody\'s', async(t) => {
  const cluster = rancher(t);
  const api = devApi(cluster);

  await api.adopt('u-ann');
  cluster.installations = [{ metadata: { name: 'fix-1', creationTimestamp: '2026-03-02T00:00:00Z', labels: { 'dev.rancher.io/owner': 'local---u-bob' } } }];
  const whose = await api.conversationOwnersOf();

  assert.equal(whose({ workspace: 'fix-1', born: '2026-03-01T00:00:00Z' }), 'local---u-ann');
  assert.equal(whose({ workspace: 'fix-1', born: '2026-03-03T00:00:00Z' }), 'local---u-bob');
  assert.equal(whose({ workspace: 'fix-1' }), 'local---u-bob');
  assert.equal(whose({ workspace: 'fix-2', born: '2026-03-01T00:00:00Z' }), 'local---u-ann');
  assert.equal(whose({ workspace: 'fix-1', born: '2026-03-01T00:00:00Z', owner: 'local---u-cat' }), 'local---u-cat');
  // Nor is it shown to the namesake's people as one shared with them.
  assert.match(server, /const role = inst && !conversationBefore\(c, inst\) \? projectMembersCallerRole\(/);
});

/** Ann set Workbench up and Bob came to it, both wrote a note, and it was removed; `file` whether that kept whose the first places are. */
async function bothHadNotes(t, file, make = (cluster) => writeNote(cluster, 'users/u-bob/strata', 'Bob\'s own')) {
  const cluster = rancher(t, { users: ['u-ann', 'u-bob', 'u-dan'], admins: ['u-ann', 'u-bob', 'u-dan'] });
  const before = devApi(cluster);

  await before.adopt('u-ann');
  await before.personHere({ who: 'u-bob' });
  writeNote(cluster, 'workspaces/.strata', 'Ann\'s note');
  make(cluster);
  removed(cluster);
  if (!file) {
    fs.rmSync(path.join(cluster.root, 'workspaces', PERSON_RECORD_OWNER_FILE));
  }

  return cluster;
}

for (const file of [true, false]) {
  const kept = file ? 'with whose the first places are kept' : 'with nothing that says whose the first places are';

  test(`V71: ${ kept }, one with a home of their own sets it up first and is not asked`, async(t) => {
    const api = devApi(await bothHadNotes(t, file));

    // Their page is told to finish the setup, which it does by itself, never that question.
    await assert.rejects(api.meAnswer({ who: 'u-bob' }), refusedAs('setup'));
    await assert.rejects(api.personHere({ who: 'u-bob' }), refusedAs('setup'));
    assert.equal((await api.adopt('u-bob')).userId, file ? 'u-ann' : 'u-bob');
    assert.equal((await api.meAnswer({ who: 'u-bob' })).adopted, false);
    assert.deepEqual(await api.notes('u-bob'), ['Bob\'s own']);
    // The first places are as they were, for Ann: who has them by the file, or else says so.
    if (!file) {
      await assert.rejects(api.meAnswer({ who: 'u-ann' }), refusedAs('whose'));
      assert.equal((await api.adopt('u-ann', { mine: true })).userId, 'u-ann');
    }
    assert.deepEqual(await api.notes('u-ann'), ['Ann\'s note']);
    assert.deepEqual(await api.notes('u-bob'), ['Bob\'s own']);
  });

  test(`V71: ${ kept }, one with a home of their own comes later and is not asked`, async(t) => {
    const api = devApi(await bothHadNotes(t, file));

    // Ann does not know the notes, so nobody has the first places when Bob comes.
    assert.equal((await api.adopt('u-ann', { mine: false })).userId, 'u-ann');
    assert.equal((await api.meAnswer({ who: 'u-bob' })).adopted, false);
    assert.deepEqual(await api.notes('u-bob'), ['Bob\'s own']);
    if (file) {
      assert.deepEqual(await api.notes('u-ann'), ['Ann\'s note'], 'the file says they are hers');
    } else {
      // Asked still, the next one who has none.
      await assert.rejects(api.meAnswer({ who: 'u-dan' }), refusedAs('whose'));
    }
  });
}

test('V71: a home counts with something of theirs in it, and one that cannot be read is no answer', async(t) => {
  const inHome = (name) => (cluster) => {
    const at = path.join(cluster.root, 'users/u-bob', name);

    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, 'x');
  };
  const emptyStore = (cluster) => {
    writeNote(cluster, 'users/u-bob/strata', 'gone');
    new DatabaseSync(path.join(cluster.root, 'users/u-bob/strata/strata.db')).exec('DELETE FROM notes');
  };

  for (const [what, make, finish] of [
    ['a chat', inHome('sessions/agent-7.id'), 'setup'],
    ['an artifact', inHome('artifacts/plan.md'), 'setup'],
    ['a file of theirs', inHome('scratch/list.txt'), 'setup'],
    ['folders alone, as every home has', () => {}, 'whose'],
    ['a store with no note in it', emptyStore, 'whose'],
    // Also the home of whoever has the first places has these.
    ['what Workbench writes there itself', (cluster) => ['hooks/HOOKS.md', 'browser/Local State', 'sessions/agent-7.lock'].forEach((name) => inHome(name)(cluster)), 'whose'],
  ]) {
    const api = devApi(await bothHadNotes(t, false, make));

    assert.equal(await api.personFinish('u-bob'), finish, what);
  }
  const cluster = await bothHadNotes(t, false, inHome('sessions'));
  const api = devApi(cluster);

  await assert.rejects(api.adopt('u-bob', { mine: true }), (e) => e.status === 503 && /could not read what u-bob has here/.test(e.message));
  assert.equal(cluster.objects.size, 0, 'nothing is made');
});

test('V70: the page ends the setup in a request of its own, which asks and makes nothing more, whatever was said before', async(t) => {
  const chat = (cluster) => {
    const at = path.join(cluster.root, 'users/u-bob/sessions/agent-7.id');

    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, 'x');
  };

  for (const [mine, make] of [[true, () => {}], [false, () => {}], [undefined, chat]]) {
    const cluster = await bothHadNotes(t, false, make);
    const api = devApi(cluster);

    cluster.objects.set('/api/v1/namespaces/dev-system', { metadata: { name: 'dev-system', annotations: {} } });
    assert.ok((await api.adopt('u-bob', { mine })).wrote.length);
    const made = cluster.objects.size;
    const answer = await api.systemSetupDone(await api.adopt('u-bob', { done: {} }), {});

    assert.deepEqual([answer.userId, answer.wrote, answer.doneAt > 0, cluster.objects.size], ['u-bob', [], true, made], String(mine));
  }
});

test('V70: dev-api says that the setup is done, over what the marker has, also for one who was refused it', async(t) => {
  const cluster = rancher(t);
  const api = devApi(cluster);
  const at = '/api/v1/namespaces/dev-system';
  const mark = (marker, version = '1') => cluster.objects.set(at, { metadata: { name: 'dev-system', resourceVersion: version, annotations: { [SETUP_MARKER]: JSON.stringify(marker) } } });
  const marker = () => markerOf(cluster.objects.get(at));
  const done = { pluginUid: 'uid-2', version: '1.2.3' };

  assert.equal(api.SYSTEM_SETUP_MARKER, SETUP_MARKER);
  mark({ startedAt: 1, beat: 2, tab: 'a' });
  const first = await api.adopt('u-ann');

  // An old page's call, and an answer to whose the notes are, end no setup.
  assert.deepEqual([await api.systemSetupDone(first), marker()], [first, { startedAt: 1, beat: 2, tab: 'a' }]);
  // Set up already, with the marker still open: how a second setup's administrator is left on every load.
  const answer = await api.systemSetupDone(await api.adopt('u-bob'), done);

  assert.deepEqual([answer.wrote, answer.userId], [[], 'u-ann']);
  assert.ok(Date.now() - answer.doneAt < 60_000);
  assert.deepEqual(marker(), { startedAt: 1, beat: 2, tab: 'a', doneAt: answer.doneAt, ...done });

  // A page's beat between the read and the write is kept.
  mark({ startedAt: 1, beat: 2 });
  const beating = devApi(Object.assign(cluster, { patched: () => {
    mark({ startedAt: 1, beat: 3 }, '2');
    cluster.patched = null;
  } }));

  assert.ok((await beating.systemSetupDone({}, done)).doneAt);
  assert.equal(marker().beat, 3);

  // Refused or not there: said, and the setup stands.
  cluster.objects.delete(at);
  await assert.rejects(api.systemSetupDone(first, done), (e) => e.status === 502 && /^Workbench is set up, but this cluster could not record that: not found/.test(e.message));
  assert.equal(await api.personFinish(), '');
});
