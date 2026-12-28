// Multi-user phase 2, P2.8 (designs/multi-user/phase2-plan.md, P2.8, 2.1 and 2.2): notes per person. server.mjs's own
// functions, sliced out as they ship, over temp folders standing for the node's: each person's notes are in their
// record's folder, their backup runs as them, and a person with no record after Finish has one made on their first
// person route.
//
// Proofs: no test here makes an HTTP request. Each route's handler is called with the caller caller-class.mjs would
// classify (a page's person), so there is no x-dev-proof header to carry; the guard's part is in
// multiuser-p2-agent-person.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeFor, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import {
  strataInit, strataNotes, strataNote, strataCreateNote,
} from '../dev-api/strata-store.mjs';
import { strataBackupFiles, STRATA_BACKUP_EVERY_MS, STRATA_BACKUP_RETRY_MS } from '../dev-api/strata-backup.mjs';
import { ROUTE_GUARD_UNFINISHED } from '../dev-api/route-guard.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** One top-level line of server.mjs, as it ships. */
function line(head) {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf('\n', start));
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const NODE = '/var/lib/rancher';
const recordA = {
  v: 1, userId: 'u-a', owner: A, displayName: 'Ana', home: `${ NODE }/extension-studio/agent`, paths: { notes: `${ NODE }/dev-workspaces/.strata` }, agentPod: PERSON_SCOPE_AGENT_POD, moved: [], state: 'active', adoptedBy: 'person-adopt',
};
const recordC = {
  v: 1, userId: 'u-c', owner: C, displayName: 'Cyd', home: `${ NODE }/users/u-c`, paths: { notes: `${ NODE }/users/u-c/strata` }, agentPod: '', moved: ['secrets', 'prefs', 'docs', 'automations'], state: 'active', adoptedBy: '',
};
const callerOf = {
  [A]: { class: 'person', names: [A], username: 'u-a', admin: true },
  [C]: { class: 'person', names: [C], username: 'u-c', admin: true },
};

/**
 * server.mjs's notes over a temp node: `records` is every person record there is (none adopted: before Finish).
 * `asked` logs each GitHub call with the person it was made as; `made` each record personEnsure made.
 */
function notes({
  records = [recordA, recordC], logins = { [A]: 'ana', [C]: 'cyd' }, env = '', running = async() => {},
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-strata-'));
  const workspaces = path.join(root, 'dev-workspaces');
  const users = path.join(root, 'dev-users');
  const asked = [];
  const made = [];
  const carried = [];
  const all = [...records];
  const people = personScopeFor({
    storage: new AsyncLocalStorage(),
    records: async() => all,
    mounts:  { workspaces, users, nodeWorkspaces: `${ NODE }/dev-workspaces` },
  });
  const as = async() => (await people.acting())?.owner || '';
  const stubs = {
    WORKSPACES_ROOT: workspaces,
    people,
    personOf:        async(req) => people.forCaller(req.caller),
    routeGuard:      { caller: async(req) => req.caller },
    meNothingHeld:   { get: async() => false },

    // Every migration R2 needs is applied once person-adopt is (N=21's partial Finish: multiuser-p2-nothing-borrowed).
    personMigrationsOpen: async() => false,

    meUsers:         { get: async() => ({ items: [{ metadata: { name: 'u-n' }, displayName: 'Noor' }] }) },
    personEnsure:    async({ userId, displayName }) => {
      made.push({ userId, displayName });
      await new Promise((r) => setTimeout(r, 5));
      const record = {
        ...recordC, userId, owner: `local---${ userId }`, displayName, paths: { notes: `${ NODE }/users/${ userId }/strata` },
      };

      all.push(record);

      return { record, wrote: ['record'] };
    },
    personRecordMounts: () => ({}),
    k8s:                async() => ({}),
    NAMESPACE:          'dev-system',
    WS_PERSON_READER:   {},
    failure:            (status, message) => Object.assign(new Error(message), { status }),
    ROUTE_GUARD_UNFINISHED,
    fs,
    path,
    process:            { pid: 7, env: { STRATA_BACKUP_REPO: env } },
    auto:               { holder: true },
    strataInit,
    strataBackupFiles,
    STRATA_BACKUP_EVERY_MS,
    STRATA_BACKUP_RETRY_MS,
    strataRancherId:        async() => 'rancher-1',
    githubViewer:           async() => {
      asked.push({ as: await as(), call: 'viewer' });

      return logins[await as()] || '';
    },
    ghAnswer:               async() => ({ status: 200, body: {} }),
    gitBlobSha:             () => 'sha',
    strataBackupCheckRepo:  async({ repo }) => {
      asked.push({ as: await as(), call: 'check', repo });

      return '';
    },
    strataBackupRun:        async({ repo, login }) => {
      asked.push({
        as: await as(), call: 'run', repo, login,
      });
      await running();

      return {
        changed: true, commit: 'c0ffee1', uploaded: ['a'], removed: [],
      };
    },
    console:                { log: () => {}, error: () => {} },
    // A new record's waiting preferences moved (person-docs' carry, handoffs/p2-fix-n14-c.md): who it ran for.
    docsMigrationDeps:      async() => ({}),
    migrateP2DocsCarry:     async(owner) => carried.push(owner),
  };
  const post = server.indexOf("['POST', /^\\/strata\\/backup$/");
  const route = `${ server.slice(server.indexOf('async(m, url, body, req) => {', post), server.indexOf("\n  }, 'p'],", post)) }\n}`;
  const code = [
    line('const STRATA_DIR = '), line('const strataOpening = '), line('const STRATA_STORES = '), slice('strataStoreOf'), slice('strataDbAt'),
    slice('strataPlaceOf'), slice('strataDb'), line('const withStrata = '),
    line('const STRATA_BACKUP_NAME = '), line('const strataBackingUp = '), slice('strataBackupState'), slice('strataBackupWrite'),
    slice('strataBackupEnvFor'), slice('strataBackupRepo'), slice('strataBackupLocal'), slice('strataBackupNow'), slice('strataBackupDue'),
    line('let strataTicking = '), slice('strataBackupTick'), slice('strataBackupAnswer'),
    slice('personFinish'), slice('personUnsaved'), slice('personFinished'), line('const personMaking = '), slice('personMade'), slice('personHere'),
    `const strataBackupPost = ${ route };`,
  ].join('\n');
  const fns = built(stubs, code, ['strataBackupPost', 'withStrata', 'strataDb', 'strataDbAt', 'strataPlaceOf', 'strataBackupNow', 'strataBackupTick', 'strataBackupAnswer', 'strataBackupLocal', 'personHere', 'STRATA_DIR']);
  const url = (q = '') => new URL(`http://dev-api/strata/notes${ q }`);
  const req = (owner, method = 'GET') => ({ caller: callerOf[owner] || { class: 'person', names: [owner], username: owner.replace(/^local---/, ''), admin: true }, method });
  const list = (owner) => fns.withStrata((db) => strataNotes(db))(null, url(), null, req(owner));
  const add = (owner, title) => fns.withStrata((db, m, u, body) => strataCreateNote(db, body))(null, url(), { title }, req(owner, 'POST'));
  const get = (owner, id) => fns.withStrata((db, m) => strataNote(db, m[1]))([null, id], url(), null, req(owner));

  return {
    ...fns, root, workspaces, users, asked, made, carried, people, list, add, get, req, all,
  };
}

test('A\'s and C\'s notes are in their own folders: C\'s list is empty, and C\'s read of A\'s note id is 404', async() => {
  const n = notes();
  const note = await n.add(A, 'A\'s plan');

  assert.deepEqual((await n.list(A)).map((x) => x.title), ['A\'s plan']);
  assert.deepEqual(await n.list(C), [], 'C reads their own, empty');
  await assert.rejects(n.get(C, note.id), (e) => e.status === 404);
  assert.ok(fs.existsSync(path.join(n.workspaces, '.strata', 'strata.db')), 'A\'s where they always were');
  assert.ok(fs.existsSync(path.join(n.users, 'u-c', 'strata', 'strata.db')), 'C\'s in C\'s home');
  // A tester's store is per person too.
  await n.withStrata((db, m, u, body) => strataCreateNote(db, body))(null, new URL('http://dev-api/strata/notes?store=test'), { title: 'C test' }, n.req(C, 'POST'));
  assert.deepEqual((await n.withStrata((db) => strataNotes(db))(null, new URL('http://dev-api/strata/notes?store=test'), null, n.req(A))), []);
});

test('the adopted person\'s note ids are unchanged: a note made before Finish is the same note after (M11)', async() => {
  // Phase 1 and R1 wrote the notes in STRATA_DIR; R2 writes none there before Finish, so the note is made as they did.
  const before = notes({ records: [] });
  const note = strataCreateNote(await before.strataDbAt(before.STRATA_DIR), { title: 'kept' });
  // Finish: person-adopt's record names today's folder. Same node, so the same folder.
  const after = notes({ records: [recordA] });

  fs.rmSync(after.workspaces, { recursive: true, force: true });
  fs.cpSync(before.workspaces, after.workspaces, { recursive: true });
  assert.equal((await after.get(A, note.id)).title, 'kept');
  assert.deepEqual((await after.list(A)).map((x) => x.id), [note.id]);
});

test('before Finish nobody reads or writes notes, an administrator included: the gate\'s 409, and phase 1\'s notes are not lent', async() => {
  // R2 (P2.15) has no legacy person, so phase 1's notes are nobody's until person-adopt names whose they are.
  const n = notes({ records: [] });

  strataCreateNote(await n.strataDbAt(n.STRATA_DIR), { title: 'phase 1\'s' });
  for (const who of [A, C]) {
    const unfinished = (e) => e.status === 409 && e.message === ROUTE_GUARD_UNFINISHED.needed;

    await assert.rejects(n.list(who), unfinished, `${ who } reads`);
    await assert.rejects(n.add(who, 'mine'), unfinished, `${ who } writes`);
    await assert.rejects(n.strataPlaceOf(n.req(who, 'POST')), unfinished, 'the backup\'s choice likewise');
  }
  const { since, ...borrowed } = n.people.report();

  assert.ok(since);
  assert.deepEqual(Object.values(borrowed), [0, 0, 0, 0, 0], 'nothing borrowed');
  assert.deepEqual(n.made, [], 'no record is made before Finish');
  assert.deepEqual(n.carried, [], 'nor anything carried');
});

test('after Finish an administrator with no record gets one on their first person route, made once however many ask', async() => {
  const n = notes({ records: [recordA] });
  const N = 'local---u-n';
  const [one, two] = await Promise.all([n.personHere(n.req(N, 'POST')), n.personHere(n.req(N))]);

  assert.deepEqual(n.made, [{ userId: 'u-n', displayName: 'Noor' }]);
  assert.equal(one.owner, N);
  assert.equal(two.owner, N);
  await n.add(N, 'Noor\'s');
  assert.ok(fs.existsSync(path.join(n.users, 'u-n', 'strata', 'strata.db')));
  // Not an administrator: refused rather than given a home (non-administrators come in phase 5).
  await assert.rejects(n.personHere({ caller: { class: 'person', names: ['local---u-z'], username: 'u-z', admin: false }, method: 'GET' }), (e) => e.status === 403);
});

test('each person\'s backup runs as them, to their own repository; C\'s choice leaves A\'s backup.json as it was', async() => {
  const n = notes({ env: 'ana/notes-env' });

  await n.add(A, 'A1');
  await n.add(C, 'C1');
  const aPlace = await n.strataPlaceOf(n.req(A, 'POST'), true);
  const cPlace = await n.strataPlaceOf(n.req(C, 'POST'), true);

  await n.strataBackupNow(aPlace, 'asked', 'ana/notes');
  const aFile = path.join(n.workspaces, '.strata', 'backup.json');
  const aHash = crypto.createHash('sha256').update(fs.readFileSync(aFile)).digest('hex');

  await n.strataBackupNow(cPlace, 'asked', 'cyd-notes');
  n.strataBackupLocal(cPlace.dir);
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(aFile)).digest('hex'), aHash, 'A\'s backup.json is untouched by C');
  assert.equal(JSON.parse(fs.readFileSync(path.join(n.users, 'u-c', 'strata', 'backup.json'), 'utf8')).local, true);
  assert.deepEqual(n.asked.filter((a) => a.call === 'run').map((a) => [a.as, a.repo, a.login]), [[A, 'ana/notes', 'ana'], [C, 'cyd/cyd-notes', 'cyd']]);
  assert.deepEqual(fs.readdirSync(path.join(n.workspaces, '.strata')).filter((f) => f.endsWith('.tmp')), [], 'written whole, nothing left half-way');

  // The tick: each person in turn, as themself. A's is due (a day has passed); C keeps theirs here, so nothing.
  const state = JSON.parse(fs.readFileSync(aFile, 'utf8'));

  fs.writeFileSync(aFile, JSON.stringify({ ...state, checkedAt: new Date(Date.now() - STRATA_BACKUP_EVERY_MS - 1000).toISOString() }));
  n.asked.length = 0;
  await n.strataBackupTick();
  assert.deepEqual(n.asked.filter((a) => a.call === 'run').map((a) => [a.as, a.repo]), [[A, 'ana/notes']]);
  assert.ok(n.asked.every((a) => a.as === A), 'every GitHub call of A\'s backup is made as A');
});

test('STRATA_BACKUP_REPO is the adopted person\'s choice alone, and a person\'s answer is their own', async() => {
  const n = notes({ env: 'ana/notes-env', running: () => new Promise((r) => setTimeout(r, 40)) });
  const aPlace = await n.strataPlaceOf(n.req(A));
  const cPlace = await n.strataPlaceOf(n.req(C));

  assert.equal((await n.strataBackupAnswer(null, aPlace)).repo, 'ana/notes-env');
  assert.equal((await n.strataBackupAnswer(null, cPlace)).repo, '', 'never guessed for C');
  // A backup running for A is A's: C's answer does not say one is running, and A asking again joins it.
  await n.add(A, 'A1');
  const running = n.strataBackupNow(aPlace, 'asked', 'ana/x');

  assert.equal(n.strataBackupNow(aPlace, 'asked', 'ana/x'), running);
  assert.equal((await n.strataBackupAnswer(null, aPlace)).running, true);
  assert.equal((await n.strataBackupAnswer(null, cPlace)).running, false);
  await running;
  assert.equal((await n.strataBackupAnswer(null, aPlace)).running, false);
  // Kept here only, chosen while a backup runs: the running one ended by writing its repository over that choice.
  const going = n.strataBackupNow(aPlace, 'scheduled');
  const answer = await n.strataBackupPost(null, null, { local: true }, n.req(A, 'POST'));

  await going;
  assert.deepEqual([answer.local, (await n.strataBackupAnswer(null, aPlace)).local], [true, true]);
});
