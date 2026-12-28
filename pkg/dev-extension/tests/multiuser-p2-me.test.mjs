// Multi-user phase 2's GET /me and GET /me/owner (P2.2; designs/multi-user/phase2-plan.md 2.1 and 2.2), and the
// health fields Finish and the bell read (P2.3): server.mjs's own functions, sliced out as they ship.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldFor } from '../dev-api/hub-pace.mjs';
import {
  systemHealthPeople, systemHealthOf, SYSTEM_HEALTH_FINISH,
} from '../dev-api/system-health.mjs';
import { ROUTE_GUARD_UNFINISHED } from '../dev-api/route-guard.mjs';
import {
  personIdOf, personIdNamespace, personIdCanonical, PERSON_ID_STORE_SECRET,
} from '../person-id.mjs';
import { extApiObjects } from '../ext-api-install.mjs';
import { personNamespaceObjects } from '../dev-api/person-namespace.mjs';
import { personPodNamespace, PERSON_POD_NAME } from '../dev-api/person-pod.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';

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

/** A top-level `const` of server.mjs, from its line to the `});` that closes it. */
function constant(name) {
  const start = server.indexOf(`\nconst ${ name } = `) + 1;
  const end = server.indexOf('\n});\n', start);

  assert.ok(start > 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 5);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/**
 * GET /me over a cluster of records: `records` by owner, `agent` the record naming the agent pod (or null), `adopted`
 * whether Workbench is set up (null: the records could not be read), `nothing` whether nobody's data is here.
 */
function me({
  records, agent = null, adopted = false, nothing = false, adoptSetup = false,
}) {
  const users = {
    items: [
      { metadata: { name: 'u-a' }, displayName: 'Ana' }, { metadata: { name: 'u-c' }, username: 'cyd' }, { metadata: { name: 'u-x' } },
    ],
  };

  return built({
    personOf:      async(req) => records[req.who] || null,
    personIdOf,
    failure:       (status, message) => Object.assign(new Error(message), { status }),
    heldFor,
    k8s:           async(path) => (path === '/apis/management.cattle.io/v3/users' ? users : Promise.reject(new Error(path))),
    peopleRecordsNow: async() => [],
    adoptFound:    async() => ({ ask: !nothing }),
    adoptAsked:    async() => false,
    migrations:    { get: async() => ({ body: { setup: adoptSetup } }) },
    people:        { adopted: async() => adopted, agent: async() => agent },
    ROUTE_GUARD_UNFINISHED,
    routeGuard:        { caller: async() => null },
    accessPeopleCheck: () => ({}),
    personPodNamespace,
    PERSON_POD_NAME,
    agentPlacesAdopted,
  }, [/^const meUsers = .*$/m.exec(server)[0], ...['meNameOf', 'personFinish', 'personUnsaved', 'personFinished', 'meAnswer'].map(slice)].join('\n'), ['meAnswer']).meAnswer;
}

const recordOf = (owner, extra = {}) => ({
  owner, userId: owner.slice('local---'.length), names: [owner], agentPod: '', moved: [], ...extra,
});

test('before Finish every GET /me is the gate\'s 409, whose or setup, an administrator\'s included; unreadable records are a 503', async() => {
  // R2 (P2.15) has no legacy person: nobody is anybody's until person-adopt is applied, so /me answers nobody either.
  const records = { [A]: recordOf(A, { agentPod: 'dev-agents/agent' }), [C]: recordOf(C) };

  for (const who of [A, C]) {
    const whose = await me({ records })({ who }).catch((e) => e);

    assert.deepEqual([whose.status, whose.message], [409, ROUTE_GUARD_UNFINISHED.whose], who);
    const setup = await me({ records, nothing: true })({ who }).catch((e) => e);

    assert.deepEqual([setup.status, setup.message], [409, ROUTE_GUARD_UNFINISHED.setup], who);
  }
  const unread = await me({ records, adopted: null })({ who: C }).catch((e) => e);

  assert.equal(unread.status, 503, 'no reason to tell anyone to finish');
  // Nobody's caller is refused before anything is said of the update.
  assert.equal((await me({ records })({ who: 'nobody' }).catch((e) => e)).status, 403);
});

test('after Finish: neither legacy nor finish; finishedBy names who finished it, by name; agentFor whose the agent is', async() => {
  const adoptedA = recordOf(A, { agentPod: 'dev-agents/agent', moved: ['prefs'], finishedBy: C });
  const records = { [A]: adoptedA, [C]: recordOf(C) };
  const meAnswer = me({
    records, agent: adoptedA, adopted: true, adoptSetup: true,
  });
  const a = await meAnswer({ who: A });

  assert.equal('legacy' in a || 'finish' in a, false);
  assert.deepEqual(a.finishedBy, { owner: C, name: 'cyd', setup: false });
  assert.deepEqual(a.moved, ['prefs']);
  const c = await meAnswer({ who: C });

  assert.equal('finish' in c, false);
  assert.equal(c.name, 'cyd', 'no display name: the username');
  // Since phase 3 (P3.3) C has a pod of their own, `dev-u-<id>/agent`, so nobody else's agent is named to them.
  assert.deepEqual([c.agentPod, c.adopted, 'agentFor' in c], ['dev-u-u-c/agent', false, false]);
  assert.deepEqual(Object.keys(c).sort(), ['adopted', 'agentPod', 'moved', 'name', 'owner', 'userId']);
  // agentFor is for a caller with no pod (a record with no user id): whose the agent is, by display name.
  const noPod = { ...recordOf(C), userId: '', displayName: 'Cyd' };

  assert.equal((await me({ records: { [C]: noPod }, agent: adoptedA, adopted: true })({ who: C })).agentFor, 'Ana', 'A\'s display name, never C\'s or an id');
  // No record names the agent pod: an empty agentFor, so the page waits.
  assert.equal((await me({ records: { [C]: noPod }, adopted: true })({ who: C })).agentFor, '');
  // Somebody who finished it themselves is told nothing.
  assert.equal('finishedBy' in await me({ records: { [A]: { ...adoptedA, finishedBy: A } }, agent: adoptedA, adopted: true })({ who: A }), false);
  // Nobody's caller is refused.
  assert.equal((await meAnswer({ who: 'nobody' }).catch((e) => e)).status, 403);
});

test('a read of /me makes no record: meAnswer writes nothing (decision 15)', () => {
  assert.doesNotMatch(slice('meAnswer'), /personEnsure|method: '(?:POST|PUT|PATCH)'|k8s\(/);
});

test('GET /me/owner is the owner alone, as text; both routes are a person\'s own (class p:me since phase 3\'s N=42)', () => {
  const at = server.indexOf('const meOwner = /^\\/me\\/owner$/.exec(url.pathname);');
  const handler = server.slice(at, server.indexOf('\n  }\n', at));

  assert.ok(at > 0);
  assert.match(handler, /const text = `\$\{ \(await meAnswer\(req\)\)\.owner \}\\n`;/);
  assert.match(handler, /'content-type': 'text\/plain; charset=utf-8'/);
  assert.match(server, /\['GET', \/\^\\\/me\$\/, async\(m, url, body, req\) => meAnswer\(req\), 'p:me'\],/);
  assert.match(server, /\{ method: 'GET', pattern: \/\^\\\/me\\\/owner\$\/, cls: 'p:me' \}/);
});

test('nothing to adopt is read once for two GET /me, and again after a write (pm round 3 S4)', async() => {
  const strata = fs.mkdtempSync(path.join(os.tmpdir(), 'me-'));
  let reads = 0;
  let stores = { items: [] };
  let conversations = async() => ({ items: {} });
  const { meNothingHeld } = built({
    heldFor,
    failure:         (status, message) => Object.assign(new Error(message), { status }),
    secretStores:    { get: async() => (reads++, stores) },
    conversationDoc: () => conversations(),
    fs,
    path,
    STRATA_DIR:      strata,
    STRATA_STORES:   { '': 'notes.db' },
    strataDbAt:      null,
  }, constant('meNothingHeld'), ['meNothingHeld']);

  assert.equal(await meNothingHeld.get(), true);
  assert.equal(await meNothingHeld.get(), true);
  assert.equal(reads, 1);
  // The request handler forgets it on any write, before the route runs.
  const head = server.slice(server.indexOf('const server = http.createServer('), server.indexOf('const guarded = routeGuard.check(req, req.method, url.pathname);'));

  assert.match(head, /if \(req\.method !== 'GET'\) \{\n {4}meNothingHeld\.forget\(\);\n {2}\}/);
  meNothingHeld.forget();
  fs.writeFileSync(path.join(strata, 'notes.db'), '');
  assert.equal(await meNothingHeld.get().catch(() => 'read again'), 'read again', 'a notes database now: it is read');
  assert.equal(reads, 2);
  fs.rmSync(path.join(strata, 'notes.db'));

  // A kind that cannot be read is neither: asked again by the next caller, not held as "there is something".
  stores = null;
  meNothingHeld.forget();
  await assert.rejects(meNothingHeld.get(), (e) => e.status === 503);
  stores = { items: [] };
  conversations = async() => {
    throw new Error('no answer');
  };
  await assert.rejects(meNothingHeld.get(), /no answer/);
  conversations = async() => ({ items: { 'claude-1': {} } });
  assert.equal(await meNothingHeld.get(), false);
});

test('the health fields: update.finish, each person\'s store readable, drift; each raises attention', () => {
  const all = SYSTEM_HEALTH_FINISH.map((name) => ({ name, applied: true }));
  const open = all.map((m, i) => (i === 2 ? { ...m, applied: false } : m));

  assert.deepEqual(systemHealthPeople({ migrations: open }).update, { finish: 'needed' });
  assert.deepEqual(systemHealthPeople({ migrations: open, nothingToAdopt: true }).update, { finish: 'setup' });
  assert.deepEqual(systemHealthPeople({ migrations: all, nothingToAdopt: true }).update, { finish: '' });
  assert.deepEqual(systemHealthPeople({ migrations: all.slice(1) }).update, { finish: 'needed' }, 'one the registry does not name is not applied');
  assert.deepEqual(systemHealthPeople({ migrations: null }).update, { finish: '' }, 'unreadable: nothing claimed');
  // A phase 1 migration is the administrator's runner work, not one R2 reads the places of: unapplied, it leaves
  // `update.finish` alone.
  assert.deepEqual(systemHealthPeople({ migrations: [...all, { name: 'tree-relink', applied: false }] }).update, { finish: '' });
  const persons = {
    migrations: all, people: [{ owner: A, name: 'Ana', storeReadable: true }, { owner: C, name: 'cyd', storeReadable: false }], drift: ['person-docs: changed'],
  };
  const block = systemHealthPeople(persons);

  assert.deepEqual(block.people.map((p) => p.storeReadable), [true, false]);
  assert.equal('env' in block, false, 'the env line is systemHealthEnv\'s, from the Deployment (multiuser-p2-nothing-borrowed)');
  const quiet = systemHealthOf({ persons: { migrations: [] } });
  const loud = systemHealthOf({ persons });

  assert.equal(loud.attention - quiet.attention, 2, 'C\'s store and the drift line');
  assert.deepEqual(loud.people, block.people);
  assert.deepEqual(loud.update, { finish: '' });
});

/** A SubjectAccessReview answered by RBAC over `roles` (each `{ role, binding }`), as the apiserver would. */
function rbacOver(roles) {
  const reviews = [];
  const allows = (rule, a) => (rule.apiGroups || []).includes('') && (rule.resources || []).includes(a.resource) && (rule.verbs || []).includes(a.verb) &&
    (!rule.resourceNames?.length || (!!a.name && rule.resourceNames.includes(a.name)));

  return {
    reviews,
    k8s: async(url, init) => {
      assert.equal(url, '/apis/authorization.k8s.io/v1/subjectaccessreviews');
      const { spec } = JSON.parse(init.body);
      const a = spec.resourceAttributes;

      reviews.push(a);
      const allowed = roles.some(({ role, binding }) => role.metadata.namespace === a.namespace &&
        binding.subjects.some((s) => s.kind === 'ServiceAccount' && spec.user === `system:serviceaccount:${ s.namespace }:${ s.name }`) &&
        role.rules.some((rule) => allows(rule, a)));

      return { status: { allowed } };
    },
  };
}

test('N=25 in R2: health asks what ext-api does with each store, and R2\'s Role reads only a moved one', async() => {
  const ext = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });
  const reader = { namespace: 'dev-system', name: ext.serviceAccount.metadata.name };
  const C = 'u-hfxl7';
  const own = personNamespaceObjects({ userId: C, owner: personIdCanonical(C), reader });
  // A after an Undo (`moved []`, the store still in dev-system), and C, whose store was moved.
  const everyone = [
    { owner: personIdCanonical('u-4xw7c'), userId: 'u-4xw7c', displayName: 'Test A', moved: [] },
    { owner: personIdCanonical(C), userId: C, displayName: 'Test C', moved: ['secrets', 'prefs'] },
  ];
  const run = async(roles, k8s = null) => {
    const api = rbacOver(roles);
    const { healthPersons } = built({
      personFinishRegistry: { get: async() => [] },
      people:               { people: async() => everyone },
      NAMESPACE:            'dev-system',
      personIdNamespace,
      PERSON_ID_STORE_SECRET,
      k8s:                  k8s || api.k8s,
      meNameOf:             async() => '',
      meNothingHeld:        { get: async() => false },
      healthDriftHeld:      { get: async() => [] },
    }, slice('healthPersons'), ['healthPersons']);

    return { people: (await healthPersons()).people, reviews: api.reviews };
  };
  // The Roles as R2 writes them: ext-api's in dev-system (no secrets since S18), and the reader's in C's namespace. A store
  // left in dev-system is one R2's ext-api cannot read (it answers no store), so health says so; R1's own copy of this
  // test pins A readable under R1's Role.
  const r2 = [{ role: ext.role, binding: ext.roleBinding }, { role: own.role, binding: own.roleBinding }];
  const both = await run(r2);

  assert.deepEqual(both.people.map((p) => [p.name, p.storeReadable]), [['Test A', false], ['Test C', true]]);
  assert.deepEqual(both.reviews, [
    { resource: 'secrets', verb: 'list', namespace: 'dev-system' },
    { resource: 'secrets', verb: 'get', namespace: personIdNamespace(C), name: PERSON_ID_STORE_SECRET },
  ], 'the same verb on the same resource as ext-api\'s own reads');
  // C reads false without the reader Role in C's namespace.
  assert.deepEqual((await run([{ role: ext.role, binding: ext.roleBinding }])).people.map((p) => p.storeReadable), [false, false]);
  assert.deepEqual((await run([{ role: own.role, binding: own.roleBinding }])).people.map((p) => p.storeReadable), [false, true]);
  // An apiserver that does not answer has refused nobody.
  assert.deepEqual((await run([], async() => {
    throw new Error('no answer');
  })).people.map((p) => p.storeReadable), [true, true]);
  // ext-api's reads, which the probe follows: a moved store by name, and no LIST of dev-system's stores in R2.
  const store = fs.readFileSync(path.join(PKG, 'ext-api', 'person-store.mjs'), 'utf8');
  const extServer = fs.readFileSync(path.join(PKG, 'ext-api', 'server.mjs'), 'utf8');

  assert.match(store, /get\(`\/api\/v1\/namespaces\/\$\{ personIdNamespace\(who\.userId\) \}\/secrets\/\$\{ PERSON_ID_STORE_SECRET \}`\)/);
  assert.doesNotMatch(extServer, /k8s\(`\/api\/v1\/namespaces\/\$\{ NAMESPACE \}\/secrets\?labelSelector=/);
  // Mutation: the probe back to `get` on `dev-system/dev-secrets-<owner>`, and A's working store reads false.
});

test('dev-api checks ext-api\'s read of each store where that person reads it, without counting a borrowed read', () => {
  const persons = slice('healthPersons');

  assert.match(persons, /user: reader, resourceAttributes: \{ resource: 'secrets', \.\.\.attributes \}/);
  assert.match(persons, /const reader = `system:serviceaccount:\$\{ NAMESPACE \}:external-services-api`;/);
  assert.match(persons, /\(person\.moved \|\| \[\]\)\.includes\('secrets'\)/);
  assert.doesNotMatch(persons, /people\.scope\(/);
});
