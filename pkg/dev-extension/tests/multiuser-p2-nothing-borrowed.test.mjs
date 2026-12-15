// Multi-user phase 2, R2 (P2.15; designs/multi-user/phase2-plan.md, P2.15 "Tests"): nothing is borrowed. One test per
// I5 item, each a scan of what ships and a check of what it does; then the person routes' 409 before Finish, for the
// agent too, and the borrowed counters that stay at 0. Each test names the mutation that puts its fallback back, which
// it fails on (handoffs/p2-15-a.md says how each was run).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { devApiSource } from './dev-api-shipped.mjs';
import { secretFromList } from '../secret-stores.mjs';
import { extApiObjects } from '../ext-api-install.mjs';
import { personStorePlace } from '../seed/agent/person-store.mjs';
import { extServicesClient, extServicesNoPerson, EXT_SERVICES_VERSION } from '../dev-api/external-services.mjs';
import {
  systemHealthEnv, systemHealthOf, systemHealthPeople, systemHealthUnfinished, SYSTEM_HEALTH_FINISH,
} from '../dev-api/system-health.mjs';
import { personScopeFor, personScopeRecords, PERSON_SCOPE_BORROWED } from '../dev-api/person-scope.mjs';
import { personRecordBody } from '../dev-api/person-record.mjs';
import { callerClassFor } from '../dev-api/caller-class.mjs';
import { personPodNamespace, PERSON_POD_NAME } from '../dev-api/person-pod.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import {
  routeGuardFor, routeGuardFind, routeGuardParse, routeGuardRule, ROUTE_GUARD_UNFINISHED,
} from '../dev-api/route-guard.mjs';
import { accessPeopleCheck } from '../dev-api/access-people.mjs';
import { personIdOf, personIdCanonical } from '../person-id.mjs';
import { extPersonStoresFor } from '../ext-api/person-store.mjs';
import { extHttpHandler } from '../ext-api/ext-http.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import { apiserver, seedStore, sha } from './multiuser-p2-migrate-rig.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';

const expandConvRoutes = (text) => text.replace(/convRoute\((?:'([^']*)')?\)/g, (_, suffix = '') => `/^\\/conversations\\/${ CONV_ID_PATTERN }${ suffix.replace(/\//g, '\\/') }$/`);

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const bundle = devApiSource();
// Rancher's user ids are `u-` and five characters: a record naming any other is not one person-scope.mjs trusts.
const UA = 'u-4xw7c';
const UC = 'u-cst4c';
const A = personIdCanonical(UA);
const C = personIdCanonical(UC);

/**
 * Every file the release ships, as `{ file, text }`: the extension's source, its seeds and services, and the generated
 * files built from them; dev-api's own generated file as the loader unpacks it. Tests, e2e, the build's scripts and
 * anything hidden are not shipped.
 */
const SHIPPED = (() => {
  const skip = /(^|\/)(node_modules|tests|e2e|scripts|dist|dist-pkg|\.[^/]+)(\/|$)/;
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

      if (skip.test(rel)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(rel);
      } else if (/\.(ts|mjs|js|vue|sh|py)$/.test(entry.name) || /^(seed|agent-seed)\//.test(rel)) {
        out.push({ file: rel, text: rel === 'dev-api.generated.ts' ? bundle : read(rel) });
      }
    }
  };

  walk('');

  return out;
})();

/** A file's lines that are code: whole-line comments (`//`, `*`, `/*`, `#`, `<!--`) and trailing `// ...` dropped. */
function codeLines(text) {
  return text.split('\n').filter((l) => !/^\s*(\/\/|\/?\*|#|<!--)/.test(l)).map((l) => l.replace(/\s\/\/\s.*$/, ''));
}

/** The shipped files whose raw text matches `re`, the generated ones and dev-api's bundle included. */
const shippedWith = (re) => SHIPPED.filter(({ text }) => re.test(text)).map(({ file }) => file);

/** One top-level function of server.mjs, from its line to the `}` that closes it. */
function slice(name, source = server) {
  const start = source.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = source.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has ${ name }`);

  return source.slice(start, end + 2);
}

/** Code from server.mjs, run with what it names handed in. */
function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const failure = (status, message) => Object.assign(new Error(message), { status });
const b64 = (s) => Buffer.from(s).toString('base64');
const store = (owner, data) => ({ metadata: { name: `dev-secrets-${ owner }` }, data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, b64(v)])) });

/** A person's four places under their home, which a record must name all of. */
const PLACES = (userId) => Object.fromEntries(['notes', 'automations', 'artifacts', 'githubStore'].map((kind) => [kind, `/users/${ userId }/${ kind }`]));

/** A record as person-record.mjs writes it, in its trusted private namespace. */
function recorded(userId, extra = {}) {
  const record = {
    v:           1,
    userId,
    owner:       personIdCanonical(userId),
    displayName: userId,
    projectId:   '',
    home:        `/users/${ userId }`,
    paths:       PLACES(userId),
    parts:       [],
    agentPod:    '',
    moved:       [],
    state:       'active',
    adoptedBy:   '',
    finishedBy:  '',
    ...extra,
  };

  return {
    configMap: personRecordBody(record),
    namespace: { metadata: { name: `dev-u-${ userId }`, labels: { 'dev.rancher.io/kind': 'person', 'dev.rancher.io/user': userId } } },
  };
}

/** The people over `records` (a function, so a test can change them), or records that cannot be read. */
function peopleOver(records = () => [], { unreadable = false } = {}) {
  return personScopeFor({
    storage: new AsyncLocalStorage(),
    records: async() => {
      if (unreadable) {
        throw new Error('informer not synced');
      }
      const all = records();

      return personScopeRecords(all.map((r) => r.configMap), all.map((r) => r.namespace));
    },
  });
}

const ADOPTED = () => [recorded(UA, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent' }), recorded(UC)];
/** The registry's list after Finish applied its first `k` steps, in its order, beside a phase 1 migration. */
const FINISHED_AFTER = (k) => [{ name: 'previews', applied: true }, ...SYSTEM_HEALTH_FINISH.map((name, i) => ({ name, applied: i < k }))];

// ── I5.1: DEV_SECRET_OWNER ───────────────────────────────────────────────────────────────────

test('I5.1 nothing reads DEV_SECRET_OWNER: named only to be deleted, and the health line says while it is left', () => {
  // The scan: no env read anywhere, in any language the release ships.
  assert.deepEqual(shippedWith(/env(?:\.|\?\.)DEV_SECRET_OWNER|env\[\s*['"`]DEV_SECRET_OWNER|\$\{?DEV_SECRET_OWNER|getenv\(\s*['"]DEV_SECRET_OWNER|environ(?:\.get\(|\[)\s*['"]DEV_SECRET_OWNER/), []);
  // In code (not comments) it is a name in two places: the installer that deletes it and the health line that says it is
  // left; each a constant, read by neither as an env.
  const inCode = SHIPPED.filter(({ file }) => file !== 'dev-api.generated.ts' && !file.endsWith('.generated.ts'))
    .flatMap(({ file, text }) => codeLines(text).filter((l) => l.includes('DEV_SECRET_OWNER')).map((l) => `${ file }: ${ l.trim() }`));

  assert.deepEqual(inCode, ['api-bootstrap.ts: const SECRET_OWNER_ENV = \'DEV_SECRET_OWNER\';', 'dev-api/system-health.mjs: const SYSTEM_HEALTH_RETIRED_ENV = \'DEV_SECRET_OWNER\';']);
  assert.deepEqual(shippedWith(/env\[\s*(SECRET_OWNER_ENV|SYSTEM_HEALTH_RETIRED_ENV)\s*\]/), []);
  // api.ts may name it in one place only, its installer, which has to name the env to delete it: every use of the
  // constant is dropSecretOwnerEnv's, and the only thing it writes with it is `$patch: 'delete'`.
  const apiTs = read('api-bootstrap.ts');
  const drop = slice('dropSecretOwnerEnv', apiTs);
  const uses = (text) => codeLines(text).filter((l) => l.includes('SECRET_OWNER_ENV')).length;

  assert.equal(uses(apiTs), 1 + uses(drop), 'the constant and the installer, nothing else in api.ts');
  assert.deepEqual(codeLines(drop).filter((l) => /\bname: SECRET_OWNER_ENV\b/.test(l)).map((l) => /\$patch: 'delete'/.test(l)), [true]);
  assert.deepEqual(codeLines(bundle).filter((l) => l.includes('DEV_SECRET_OWNER')).map((l) => l.trim()), ['const SYSTEM_HEALTH_RETIRED_ENV = \'DEV_SECRET_OWNER\';'], 'dev-api as it ships');
  // The dev-api Deployment the installer makes sets no such env.
  const api = read('api-bootstrap.ts');
  const at = api.indexOf('await ensure(\'apps.deployments\', namespace, API_NAME, {');
  const deployment = api.slice(at, api.indexOf('\n  });\n', at));

  assert.ok(at > 0 && /name: 'PORT'/.test(deployment), 'the dev-api Deployment is found');
  assert.doesNotMatch(deployment, /SECRET_OWNER/);

  // The check: the health document names it while the live Deployment's `api` container has it, as attention.
  const deploy = (env) => [{ metadata: { name: 'dev-api' }, spec: { template: { spec: { containers: [{ name: 'api', env }] } } } }];
  const left = systemHealthEnv(deploy([{ name: 'PORT', value: '8080' }, { name: 'DEV_SECRET_OWNER', value: 'dev-secrets-x' }]));

  assert.equal(left.secretOwner, true);
  assert.match(left.warn, /still sets DEV_SECRET_OWNER, which nothing reads now/);
  assert.doesNotMatch(left.warn, /dev-secrets-x/, 'the name, never its value');
  assert.deepEqual(systemHealthEnv(deploy([{ name: 'PORT', value: '8080' }])), { secretOwner: false });
  assert.equal(systemHealthEnv(null), null, 'not read: nothing claimed');
  const quiet = systemHealthOf({ systemDeployments: deploy([]) });
  const loud = systemHealthOf({ systemDeployments: deploy([{ name: 'DEV_SECRET_OWNER', value: 'x' }]) });

  assert.equal(loud.attention - quiet.attention, 1);
  assert.deepEqual(loud.env, { secretOwner: true, warn: left.warn });
  // Mutations: `const standing = process.env.DEV_SECRET_OWNER || '';` back in server.mjs's secretFromStores, and both
  // the env scan and the code list fail; api.ts naming SECRET_OWNER_ENV outside its installer, or the installer
  // setting it rather than deleting it, and the installer's check fails.
});

// ── I5.2: secretFromList ─────────────────────────────────────────────────────────────────────

test('I5.2 a store read that names nobody gets nothing, with one store or several, and dev-api lends nobody one', async() => {
  const fn = slice('secretFromList', read('secret-stores.mjs').replace(/^export /gm, ''));

  // The scan: the caller's store is the only one found, and nothing picks the first or the only one.
  assert.match(fn, /const theirs = caller \? \(items \|\| \[\]\)\.find\(\(secret\) => secret\?\.metadata\?\.name === `dev-secrets-\$\{ caller \}` && secret\.data\?\.\[key\]\) : null;/);
  assert.doesNotMatch(fn, /\[0\]|\.length|holding/);
  assert.doesNotMatch(server, /people\.count\(|\bcount\('(standingOwner|onlyStore)'\)/, 'dev-api counts no borrowed store, having none to borrow');

  // The check.
  const one = [store('a', { GH_TOKEN: 'a-token' })];
  const two = [...one, store('b', { GH_TOKEN: 'b-token' })];

  assert.equal(secretFromList(two, 'GH_TOKEN'), '', 'two stores, nobody: nothing');
  assert.equal(secretFromList(one, 'GH_TOKEN'), '', 'the only store, nobody: nothing');
  assert.equal(secretFromList(one, 'GH_TOKEN', ''), '');
  assert.equal(secretFromList(two, 'GH_TOKEN', 'b'), 'b-token', 'a caller gets their own');
  assert.equal(secretFromList(two, 'GH_TOKEN', 'c'), '', 'and someone with no store, nothing');
  assert.equal(secretFromList(two, 'GH_TOKEN', '', 'a'), '', 'phase 1\'s standing-owner argument is not read');
  // dev-api's read of a key for nobody (a loop before Finish) reads no store at all.
  const asked = [];
  const { secretFromStores } = built({
    people:           peopleOver(),
    personActing:     async() => null,
    personStoreValue: async(person, key) => asked.push([person.owner, key]) && 'theirs',
  }, slice('secretFromStores'), ['secretFromStores']);

  assert.equal(await secretFromStores('GH_TOKEN'), '');
  assert.deepEqual(asked, []);
  assert.equal(await secretFromStores('GH_TOKEN', A), 'theirs', 'one said by name is theirs');
  // Mutation: `: (items || []).find((secret) => secret?.data?.[key])` for `: null` in secretFromList (the first store
  // for nobody), and the scan and the first two checks fail.
});

// ── I5.3: the agent pod's seed ───────────────────────────────────────────────────────────────

test('I5.3 the agent pod picks no store off a list: its own person\'s, by name, or none', () => {
  const seeds = SHIPPED.filter(({ file }) => file === 'agent-mcp.ts' || file.startsWith('seed/agent/'));

  assert.ok(seeds.length > 5 && seeds.some(({ file }) => file === 'seed/agent/rancher-ec2.mjs'), 'the seed is read');
  for (const { file, text } of seeds) {
    const code = codeLines(text).join('\n');

    assert.doesNotMatch(code, /\.items\s*(\?\.)?\[\s*0\s*\]/, `${ file }: no first item`);
    assert.doesNotMatch(code, /secrets\?[^'"`\s]*labelSelector|kind(%3D|=)secrets/, `${ file }: no list of the stores`);
  }

  // The check: the place is the person /me answers for, once their store has moved; else none.
  assert.equal(personStorePlace(null), null);
  assert.equal(personStorePlace({ owner: A, userId: 'u-a', moved: [] }), null, 'not moved: none, not somebody\'s');
  assert.equal(personStorePlace({ owner: A, userId: 'u-a' }), null);
  assert.deepEqual(personStorePlace({ owner: A, userId: 'u-a', moved: ['secrets'] }), { namespace: 'dev-u-u-a', name: 'secrets' });
  assert.equal(personStorePlace({ userId: 'NOT valid', moved: ['secrets'] }), null);
  // Mutation: `const first = JSON.parse(list).items[0];` in agent-mcp.ts's available(), and the scan fails.
});

// ── I5.4: workspaceRequest ───────────────────────────────────────────────────────────────────

/** workspaceRequest up to the Installation it makes, over stubs: `owners` are the workspaces there are. */
function making({ people = peopleOver(), owners = [A] } = {}) {
  const made = [];
  const callerRequest = new AsyncLocalStorage();
  const fns = built({
    setupRequest:       () => ({ name: 'lte-new', repo: 'rancher/dashboard', create: true }),
    wsOnceRead:         () => ({}),
    installations:      async() => ({ items: owners.map((owner, i) => ({ metadata: { name: `lte-${ i }`, labels: { 'dev.rancher.io/workspace': `lte-${ i }`, 'dev.rancher.io/owner': owner } } })) }),
    LABEL_WORKSPACE:    'dev.rancher.io/workspace',
    workspaceDirs:      () => [],
    LTE_APP:            'lte',
    setupPlace:         (asked, name) => ({ name, why: 'asked' }),
    resolveName:        (name) => name,
    workspacePlaces:    () => ({}),
    DEFAULT_REPO:       'rancher/dashboard',
    wsLocked:           (name, fn) => fn(),
    wsSetupLoad:        () => {},
    k8s:                async() => Promise.reject(failure(404, 'not found')),
    INSTANCES:          '/instances',
    wsDeletingNames:    () => new Set(),
    failure,
    secretOwnerOf:      async(req) => req.owner || '',
    callerRequest,
    personOf:           async(req) => (req.owner ? { owner: req.owner } : null),
    people,
    wsMakeInstallation: async(name, asked, owner) => {
      made.push(owner);
      throw Object.assign(new Error('made'), { made: true });
    },
  }, [slice('personActing'), slice('workspaceRequest')].join('\n'), ['workspaceRequest']);

  return { ...fns, made, people };
}

test('I5.4 a workspace is made only for someone: with nobody it is refused, never given the newest workspace\'s owner', async() => {
  const fn = slice('workspaceRequest');

  // The scan: its owner is the request's, the one said for it, or the acting person's, and none is a 409.
  assert.match(fn, /const owner = req \? await secretOwnerOf\(req\)\.catch\(\(\) => ''\) : String\(person \|\| \(await personActing\(\)\)\?\.owner \|\| ''\);\n\n\s+if \(!owner\) \{\n\s+throw Object\.assign\(failure\(409, /);
  assert.doesNotMatch(codeLines(fn).join('\n'), /creationTimestamp|\.sort\(|\.pop\(\)|newest/);
  assert.doesNotMatch(server, /count\(\s*'newestOwner'/, 'nothing counts one, as nothing borrows one');

  // The check: a loop with nobody (before Finish the agent pod's loops are nobody's too), and a caller who is nobody's.
  const before = making();
  const nobody = (e) => e.status === 409 && e.noPerson === true;

  await assert.rejects(before.workspaceRequest({}, null), nobody);
  await assert.rejects(before.people.run(await before.people.agent(), () => before.workspaceRequest({}, null)), nobody);
  await assert.rejects(before.workspaceRequest({}, { owner: '' }), nobody);
  assert.deepEqual(before.made, [], 'nothing is made');
  // Someone: made as them.
  await assert.rejects(before.workspaceRequest({}, null, { person: C }), (e) => e.made);
  await assert.rejects(before.workspaceRequest({}, { owner: C }), (e) => e.made);
  const after = making({ people: peopleOver(ADOPTED) });

  await assert.rejects(after.people.run(await after.people.agent(), () => after.workspaceRequest({}, null)), (e) => e.made);
  assert.deepEqual([...before.made, ...after.made], [C, C, A]);
  // Mutation: `|| instances.map((i) => i.metadata?.labels?.['dev.rancher.io/owner']).filter(Boolean).pop() || ''` on
  // the owner's line (phase 1's newest owner), and the scan fails and the first check makes one as A.
});

// ── I5.5: ext-api's Role ─────────────────────────────────────────────────────────────────────

test('I5.5 external-services-api cannot list the secret stores: no rule anywhere in its install gives it', () => {
  // The scan: no rule object in the installer names secrets with list.
  const code = codeLines(read('ext-api-install.mjs')).join('\n');

  assert.doesNotMatch(code, /\{[^{}]*'secrets'[^{}]*'list'[^{}]*\}|\{[^{}]*'list'[^{}]*'secrets'[^{}]*\}/);

  // The check: every rule of every object it installs.
  const objects = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });
  const rules = Object.values(objects).flatMap((o) => (Array.isArray(o?.rules) ? o.rules.map((r) => ({ ...r, in: `${ o.kind }/${ o.metadata?.name }` })) : []));

  assert.ok(rules.length >= 3, 'the rules are found');
  assert.deepEqual(rules.filter((r) => (r.resources || []).includes('secrets') && ((r.verbs || []).includes('list') || (r.verbs || []).includes('*'))), []);
  assert.deepEqual(objects.role.rules.flatMap((r) => r.resources), ['configmaps'], 'dev-system: the settings alone');
  // Mutation: `{ apiGroups: [''], resources: ['secrets'], verbs: ['list'] }` back in the Role's rules, and both fail.
});

// ── I5.6: "secret stores hold" ───────────────────────────────────────────────────────────────

test('I5.6 nothing says which "secret stores hold" a key: no refusal asks for a store to be named', async() => {
  assert.deepEqual(shippedWith(/secret stores hold/i), []);

  // The check: the read that refused with it answers nothing now, and the refusal for nobody says why without it.
  const two = [store('a', { GH_TOKEN: 'a' }), store('b', { GH_TOKEN: 'b' })];

  assert.doesNotThrow(() => secretFromList(two, 'GH_TOKEN'));
  const refusal = extServicesNoPerson('github');

  assert.equal(refusal.status, 409);
  assert.doesNotMatch(refusal.message, /stores hold|DEV_SECRET_OWNER|dev-secrets-/);
  // Mutation: R1's `throw` back in secretFromList (two stores, nobody: "`${ n } secret stores hold ${ key }`..."), and
  // the scan and the first check fail.
});

// ── I5.7: x-dev-secret-owner ─────────────────────────────────────────────────────────────────

test('I5.7 no call names a standing owner: the header is sent and read nowhere', async() => {
  assert.deepEqual(shippedWith(/x-dev-secret-owner/i), []);

  // The check: a client handed R1's option sends only whose request it is.
  const sent = [];
  const client = extServicesClient({
    url:         'http://ext-api',
    fetch:       async(url, init) => {
      sent.push(Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])));

      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json', 'x-external-services-api': String(EXT_SERVICES_VERSION) } });
    },
    mint:        async() => ({ token: 'minted', expiresAt: Date.now() + 3_600_000 }),
    secretOwner: 'dev-secrets-standing',
  });

  await client.call('/github/items', { owner: C });
  await client.call('/system/credentials', { service: true, what: 'credentials' });
  assert.equal(sent.length, 2);
  assert.equal(sent[0]['x-dev-owner'], C);
  assert.ok(sent.every((h) => !('x-dev-secret-owner' in h)), JSON.stringify(sent));
  assert.ok(!('x-dev-owner' in sent[1]), 'the service\'s own call names nobody');
  // Mutation: `'x-dev-secret-owner': String(secretOwner || '')` back beside x-dev-owner in external-services.mjs, and
  // the scan and the check fail.
});

// ── ext-api's half (S18): C's checks (handoffs/p2-15-c.md), each mutant killed on C's scratch copy ──

/** A string export of a generated file, as the page sends it. */
const shippedExport = (file, name) => {
  const line = read(file).split('\n').find((l) => l.startsWith(`export const ${ name } = `));

  return JSON.parse(line.slice(`export const ${ name } = `.length).replace(/;\s*$/, ''));
};
const EXT_SHIPPED = shippedExport('ext-api.generated.ts', 'EXT_API_SERVER');

/** Whether RBAC `rules` let a request through: the apiserver's match, `*` included. */
const rbacAllows = (rules, {
  group = '', resource, verb, name,
}) => rules.some((r) => (r.apiGroups.includes(group) || r.apiGroups.includes('*')) &&
  (r.resources.includes(resource) || r.resources.includes('*')) && (r.verbs.includes(verb) || r.verbs.includes('*')) &&
  (!r.resourceNames?.length || (name !== undefined && r.resourceNames.includes(name))));

test('S18: nothing external-services-api holds lists or reads a Secret in dev-system or cluster-wide', () => {
  const o = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/var/lib/rancher/dev-workspaces' });

  assert.ok(o.role.rules.every((r) => !r.verbs.includes('list') && !r.verbs.includes('*')), 'no `list` in the Role');
  const inDevSystem = o.role.rules;
  const clusterWide = [...o.clusterRole.rules, ...o.installationsRole.rules];

  for (const verb of ['list', 'watch', 'get']) {
    assert.ok(!rbacAllows(inDevSystem, { resource: 'secrets', verb }), `${ verb } Secrets in dev-system`);
    assert.ok(!rbacAllows(inDevSystem, { resource: 'secrets', verb, name: 'dev-secrets-u-early1' }), `${ verb } a store by name in dev-system`);
    assert.ok(!rbacAllows(clusterWide, { resource: 'secrets', verb }), `${ verb } Secrets cluster-wide`);
  }
  assert.ok(rbacAllows(inDevSystem, { resource: 'configmaps', verb: 'get', name: 'dev-settings' }), 'and still the settings');
  assert.doesNotMatch(EXT_SHIPPED, /labelSelector=/, 'no store is found by label');
});

test('S18: external-services-api reads no store in dev-system, for anybody or nobody', async() => {
  const api = apiserver();
  const reads = [];

  seedStore(api, 'local---u-early1', { GH_TOKEN: 'token-early1' });
  const people = extPersonStoresFor({
    k8s:      (at, init) => (reads.push(at), api.k8s(at, init)),
    personOf: async(owner) => (owner === 'local---u-early1' ? 'u-early1' : ''),
    hash:     sha,
    dir:      '/github-store/items',
  });

  assert.equal(await people.storeOf('local---u-early1'), null, 'not moved: no store, rather than the old one');
  assert.equal(await people.storeOf(''), null, 'nobody: no store, rather than the only one');
  assert.equal(await people.dirOf('local---u-early1'), '/dev-users/u-early1/github-store/items', 'not today\'s folder');
  assert.ok(!reads.some((at) => at.startsWith('/api/v1/namespaces/dev-system/')), 'nothing read in dev-system');
  const { since, ...borrowed } = people.report();

  assert.ok(since);
  assert.deepEqual(borrowed, {
    oldStore: 0, legacyPlace: 0, ownerlessStream: 0, secretOwnerHeader: 0,
  }, 'the counters stay, reading 0');
});

test('S18: a request to external-services-api naming nobody is refused, whatever x-dev-secret-owner says', async() => {
  for (const text of ['x-dev-secret-owner', 'DEV_SECRET_OWNER', 'secret stores hold']) {
    assert.ok(!EXT_SHIPPED.includes(text), text);
  }
  const env = extApiObjects({ namespace: 'dev-system', workspacesHostPath: '/w' }).deployment.spec.template.spec.containers.flatMap((c) => c.env || []);

  assert.ok(!env.some((e) => e.name === 'DEV_SECRET_OWNER'), 'nor in its Deployment');
  const asked = [];
  // Every call a route could make, recorded; `tokens` is the answer guard's, which reads no store.
  const service = new Proxy({}, {
    get: (_, call) => (call === 'tokens' ? () => [] : call === 'stream' ? (send) => (asked.push(call), send({ kind: 'full' }), () => {}) : async() => (asked.push(call), {})),
  });
  const srv = http.createServer(extHttpHandler({
    service,
    jira:       service,
    confluence: service,
    auth:       { check: async() => ({ ok: true, user: 'system:serviceaccount:dev-system:dev-api' }), report: () => ({}) },
    calls:      { report: () => ({}) },
    asking:     new AsyncLocalStorage(),
    openapi:    EXT_OPENAPI,
  }));

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  try {
    for (const target of ['/github/viewer', '/github/stream', '/jira/rest', '/confluence/search?q=x']) {
      const resp = await fetch(`http://127.0.0.1:${ srv.address().port }${ target }`, {
        headers: { authorization: 'Bearer x', 'x-dev-secret-owner': 'local---u-early1' }, signal: AbortSignal.timeout(5_000),
      });

      assert.equal(resp.status, 400, target);
      assert.equal((await resp.json()).noPerson, true, target);
    }
    assert.deepEqual(asked, [], 'nothing was asked of any service, the change stream included');
  } finally {
    // A stream answered would hold its connection open.
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
  }
});

// ── Before Finish: every person route is the gate's 409, for the agent too ───────────────────

/** The entries of one table in server.mjs, as tests/multiuser-p1-route-classes.test.mjs reads them. */
function table(name) {
  const at = server.indexOf(`\nconst ${ name } = [\n`);
  const end = server.indexOf('\n];\n', at);
  const entries = [];

  for (const line of expandConvRoutes(server.slice(at, end)).split('\n').slice(2)) {
    const start = /^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^.*?\$)\/, /.exec(line);

    if (start) {
      entries.push({ method: start[1], re: new RegExp(start[2]), lines: [line] });
    } else if (entries.length) {
      entries[entries.length - 1].lines.push(line);
    }
  }
  for (const e of entries) {
    const body = e.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l));

    e.cls = /, '([^']*)'\],?$/.exec(body[body.length - 1])?.[1];
  }

  return entries;
}

const handlerRoutes = [...expandConvRoutes(server.slice(server.indexOf('\nconst handlerRoutes = [\n'), server.indexOf('\n];\n', server.indexOf('\nconst handlerRoutes = [\n'))))
  .matchAll(/^ {2}\{ method: '(GET|POST)', pattern: \/(\^.*?\$)\/, cls: '([^']*)' \},$/gm)].map(([, method, source, cls]) => ({ method, re: new RegExp(source), cls }));
const ROUTES = [...handlerRoutes, ...table('routes')];
const TABLES = [handlerRoutes, table('routes')].map((t) => t.map((e) => [e.method, e.re, null, e.cls]));

/**
 * server.mjs's personFinish and the handlers' refusals (personUnsaved, personFinished, personHere, meAnswer), over
 * person-scope.mjs; the classifier as server.mjs wires it (agentPerson, finish); and the guard over server.mjs's own
 * tables, where every named object is the caller's own. `state.records` are the records, `state.nothing` whether
 * there is nothing to adopt, `state.migrations` the registry's list (every migration R2 needs applied when not given;
 * null when it cannot be read).
 */
function finishing(state) {
  const people = peopleOver(() => state.records, { unreadable: state.unreadable });
  const made = [];
  const fns = built({
    people,
    personIdOf,
    failure,
    ROUTE_GUARD_UNFINISHED,
    meNothingHeld: { get: async() => !!state.nothing },
    meUsers:       { get: async() => ({ items: [] }) },
    migrations:    { get: async() => null },
    personOf:      async(req) => people.forCaller(req.caller),
    routeGuard:        { caller: async(req) => req.caller },
    accessPeopleCheck,
    personMade:        async(person) => made.push(person.owner) && { ...person, record: true },
    systemHealthUnfinished,
    personPodNamespace,
    PERSON_POD_NAME,
    agentPlacesAdopted,

    personFinishRegistry: { get: async() => ('migrations' in state ? state.migrations : FINISHED_AFTER(5)) },
  }, ['personMigrationsOpen', 'personFinish', 'personUnsaved', 'personFinished', 'personHere', 'meNameOf', 'meAnswer'].map((n) => slice(n)).join('\n'),
  ['personFinish', 'personUnsaved', 'personFinished', 'personHere', 'meAnswer']);
  const pods = {
    '10.0.0.1': [{ metadata: { namespace: 'dev-agents', name: 'agent-1', uid: 'u1', labels: { app: 'agent' } }, spec: {}, status: { phase: 'Running' } }],
    '10.0.0.2': [{ metadata: { namespace: 'dev-lte-a', name: 'ws-1', uid: 'u2', labels: {} }, spec: {}, status: { phase: 'Running' } }],
  };
  const classifier = callerClassFor({
    pods:        async(ip) => pods[ip] || [],
    instance:    async(name) => (name === 'lte-a' ? { metadata: { name, labels: { 'dev.rancher.io/owner': A } }, spec: {} } : null),
    users:       async() => [UA, UC].map((id) => ({ metadata: { name: id }, principalIds: [`local://${ id }`] })),
    review:      async(spec) => ({ allowed: spec.user === UA }),
    agentPerson: () => people.agent(),
    finish:      fns.personFinish,
    verify:      async() => ({ p: A, o: 'dev-shell' }),
  });
  const guard = routeGuardFor({
    classify: (req) => classifier.of(req.from),
    objectOf: async() => ({ exists: true, owner: A }),
    tables:   () => TABLES,
    setting:  () => 'enforce',
  });
  const page = (user) => ({ person: { username: user, groups: ['system:authenticated'], extra: { principalid: [`local://${ user }`] } } });
  const callers = {
    admin:     page(UA),
    person:    page(UC),
    workspace: { ip: '10.0.0.2', proof: 'signed' },
    agent:     { ip: '10.0.0.1' },
    unproven:  { ip: '10.0.0.9' },
  };

  return {
    ...fns, people, made, guard, callers, of: (who) => classifier.of(callers[who]), check: (who, method, p) => guard.check({ from: callers[who] }, method, p),
  };
}

test('before Finish every person route answers the gate\'s 409, in both forms, to a person, a proven workspace and the agent', async() => {
  // The scan: the guard's rule, and server.mjs hands the classifier personFinish and the agent pod's record.
  // Since phase 3 (P3.3) a person's own pod is placed with its user id, and is its record's; the adopted pod's has none.
  assert.match(server, /agentPerson: {4}\(placement\) => people\.agent\(String\(placement\?\.userId \|\| ''\)\),/);
  assert.match(server, /finish: {9}personFinish,/);
  const personal = ROUTES.filter((e) => routeGuardParse(e.cls)?.kind === 'p' && !routeGuardParse(e.cls)?.gate);
  const admin = ROUTES.filter((e) => routeGuardParse(e.cls)?.kind === 'a');

  assert.ok(personal.length > 150 && admin.length > 30, `${ personal.length } person routes, ${ admin.length } an administrator's`);

  for (const [finish, nothing] of [['needed', false], ['setup', true]]) {
    const r = finishing({ records: [], nothing });
    const body = { error: ROUTE_GUARD_UNFINISHED[finish], finish };
    const who = Object.fromEntries(await Promise.all(Object.keys(r.callers).map(async(k) => [k, await r.of(k)])));

    assert.deepEqual(['admin', 'person', 'workspace', 'agent'].map((k) => who[k].finish), [finish, finish, finish, finish]);
    assert.deepEqual([who.admin.admin, who.agent.person, !!who.workspace.proof], [true, '', true]);
    // Every person route, each named object the caller's own: 409 with the gate's body, before anything is said of it.
    for (const e of personal) {
      const parsed = routeGuardParse(e.cls);

      for (const k of ['admin', 'person', 'workspace', 'agent']) {
        const ruled = routeGuardRule(who[k], parsed, parsed.object ? { exists: true, owner: A } : null);

        assert.deepEqual([ruled.status, ruled.body], [409, body], `${ k } ${ e.method } ${ e.re.source }`);
      }
      assert.equal(routeGuardRule(who.unproven, parsed).status, 401, `unproven ${ e.re.source }`);
    }
    // The administrator's routes still answer an administrator, the migrations among them; the agent, which acts for
    // nobody, gets the gate's body there too, and anyone who is not an administrator what they always got.
    for (const e of admin) {
      const parsed = routeGuardParse(e.cls);

      assert.equal(routeGuardRule(who.admin, parsed).pass, true, `admin ${ e.re.source }`);
      assert.deepEqual(routeGuardRule(who.agent, parsed).body, body, `agent ${ e.re.source }`);
      assert.equal(routeGuardRule(who.person, parsed).status, 403);
    }
    // Through the guard itself, at paths the page and the agent call.
    for (const [method, p] of [['GET', '/me'], ['GET', '/strata/notes'], ['GET', '/workspaces'], ['PATCH', `/prefs/${ A }`]]) {
      assert.ok(routeGuardFind(TABLES, method, p), `${ method } ${ p } is served`);
      for (const k of ['admin', 'person', 'workspace', 'agent']) {
        assert.deepEqual(await r.check(k, method, p), { status: 409, body }, `${ k } ${ method } ${ p }`);
      }
      assert.equal((await r.check('unproven', method, p)).status, 401);
    }
    for (const [method, p] of [['GET', '/system/migrations'], ['GET', '/system/migrations/person-adopt'], ['POST', '/system/migrations/person-adopt/plan'], ['POST', '/system/migrations/person-adopt/apply'], ['POST', '/system/migrations/person-adopt/restore'], ['GET', '/system/counts']]) {
      assert.equal(routeGuardFind(TABLES, method, p)?.cls, 'a', `${ method } ${ p }`);
      assert.equal(await r.check('admin', method, p), null, `the administrator: ${ method } ${ p }`);
      assert.deepEqual(await r.check('agent', method, p), { status: 409, body });
      assert.equal((await r.check('unproven', method, p)).status, 401);
    }
    assert.equal(await r.check('agent', 'GET', '/agent-seed/skills'), null, 'the pod\'s own routes, whoever it is');
  }
  // Mutation: the guard's `kind === 'p' && ROUTE_GUARD_UNFINISHED[caller.finish]` moved below its object checks, and a
  // person route naming the caller's own object passes before Finish.
});

test('before Finish /system/health and /live still answer, so the page can read what is unfinished from them', async() => {
  // The scan: both are an administrator's routes, which the guard's finish check (a person route's) never reaches. The
  // page's probe reads /live first and /system/health's `update.finish` when GET /me answers the gate's 409.
  for (const p of ['/system/health', '/live']) {
    assert.equal(routeGuardFind(TABLES, 'GET', p)?.cls, 'a', p);
  }
  const after = finishing({ records: ADOPTED() });

  for (const [finish, nothing] of [['needed', false], ['setup', true]]) {
    const r = finishing({ records: [], nothing });

    for (const p of ['/system/health', '/live']) {
      assert.equal(await r.check('admin', 'GET', p), null, `the administrator: ${ p }`);
      assert.equal(await r.check('workspace', 'GET', p), null, `a proven workspace of an administrator's: ${ p }`);
      // Anyone else is refused as after Finish, with nothing said of it: the same people read these as before.
      const other = await r.check('person', 'GET', p);

      assert.deepEqual([other.status, 'finish' in other.body], [403, false], p);
      assert.deepEqual(await after.check('person', 'GET', p), other);
      assert.equal((await r.check('unproven', 'GET', p)).status, 401);
      // The agent acts for nobody until Finish, and every call it makes says so (design review R2-S7).
      assert.deepEqual(await r.check('agent', 'GET', p), { status: 409, body: { error: ROUTE_GUARD_UNFINISHED[finish], finish } });
      assert.equal(await after.check('agent', 'GET', p), null, 'A\'s, once adopted');
    }
  }
  // Mutation: either route back to 'p', and the administrator is answered the gate's 409 before Finish.
});

test('N=21: a Finish stopped after any of its first four steps keeps the gate, and after all five opens it, as /system/health says', async() => {
  const unfinished = (finish) => ({ status: 409, body: { error: ROUTE_GUARD_UNFINISHED[finish], finish } });
  const person = [['GET', '/me'], ['GET', '/strata/notes'], ['GET', '/workspaces'], ['PATCH', `/prefs/${ A }`]];

  for (let k = 1; k <= 5; k++) {
    for (const nothing of [false, true]) {
      const r = finishing({ records: ADOPTED(), migrations: FINISHED_AFTER(k), nothing });
      const finish = await r.personFinish();
      const done = k === 5;

      // One rule over one list: the gate's form is /system/health's `update.finish`, step by step.
      assert.equal(finish, systemHealthPeople({ migrations: FINISHED_AFTER(k), nothingToAdopt: nothing }).update.finish, `after step ${ k }`);
      assert.equal(finish, done ? '' : nothing ? 'setup' : 'needed', `after step ${ k }`);
      for (const [method, p] of person) {
        for (const who of ['admin', 'person', 'workspace', 'agent']) {
          const got = await r.check(who, method, p);

          if (done) {
            assert.notEqual(got?.status, 409, `after step 5, ${ who } ${ method } ${ p }`);
          } else {
            assert.deepEqual(got, unfinished(finish), `after step ${ k }, ${ who } ${ method } ${ p }`);
          }
        }
      }
      // The handlers answer the same, for a route reached in the guard's report mode or by a script.
      const req = { caller: await r.of('admin') };

      if (done) {
        assert.equal((await r.meAnswer(req)).owner, A);
        assert.equal((await r.personHere(req)).owner, A);
      } else {
        // With the form, as the guard's body has it: the route table's catch sends `finish` beside `error`.
        await assert.rejects(r.meAnswer(req), (e) => e.status === 409 && e.message === ROUTE_GUARD_UNFINISHED[finish] && e.finish === finish, `after step ${ k }`);
        await assert.rejects(r.personHere(req), (e) => e.status === 409 && e.finish === finish, `after step ${ k }`);
      }
    }
  }
  // A registry that cannot be read is not finished: the gate stays though /system/health cannot say.
  const unread = finishing({ records: ADOPTED(), migrations: null });

  assert.equal(systemHealthUnfinished(null), null);
  assert.equal(await unread.personFinish(), 'needed');
  assert.deepEqual(await unread.check('admin', 'GET', '/me'), unfinished('needed'));
  // The scan: personFinish asks the registry through systemHealthUnfinished, the rule `update.finish` is read by, and
  // /system/health's input reads the same held list.
  assert.match(slice('personMigrationsOpen'), /systemHealthUnfinished\(await personFinishRegistry\.get\(\)\) !== false/);
  assert.match(slice('healthPersons'), /const list = await personFinishRegistry\.get\(\);/);
  assert.match(read('dev-api/system-health.mjs'), /const open = systemHealthUnfinished\(migrations\) === true;/);
  // Phase 3 (P3.3) puts a 409's `reason` beside it (decision 13's `downstream`).
  assert.match(server, /return send\(res, e\.status \|\| 500, \{ error: e\.message, \.\.\.\(e\.status === 409 && e\.finish \? \{ finish: e\.finish \} : \{\}\), \.\.\.\(e\.status === 409 && e\.reason \? \{ reason: e\.reason \} : \{\}\) \}\);\n {2}\}\n\}\);/);
  // Mutations: personFinish back to person-adopt alone (`adopted !== false`), and steps 2 to 4 answer ''; the gate or
  // the health reading its own list (one without automation-defs), and step 4 has them disagree.
});

test('the handlers say the same: 409 before Finish and after an Undo, nothing once adopted, 503 when the records cannot be read', async() => {
  const state = { records: [], nothing: false };
  const r = finishing(state);
  const req = async(who) => ({ caller: await r.of(who) });
  const unfinished = (finish) => (e) => e.status === 409 && e.message === ROUTE_GUARD_UNFINISHED[finish];

  // Before person-adopt: needed, or setup with nothing to adopt; nobody is made a record.
  assert.equal(await r.personFinish(), 'needed');
  await assert.rejects(r.meAnswer(await req('admin')), unfinished('needed'));
  await assert.rejects(r.personHere(await req('admin')), unfinished('needed'));
  await assert.rejects(r.personHere(await req('person')), unfinished('needed'));
  state.nothing = true;
  assert.equal(await r.personFinish(), 'setup');
  await assert.rejects(r.personHere(await req('admin')), unfinished('setup'));
  assert.equal((await r.personUnsaved()).status, 409);
  // Adopted: nothing unfinished, and the callers carry no finish.
  state.records = ADOPTED();
  assert.equal(await r.personFinish(), '');
  assert.equal('finish' in await r.of('admin'), false);
  assert.equal((await r.personHere(await req('admin'))).owner, A);
  assert.equal((await r.meAnswer(await req('person'))).owner, C);
  assert.equal(await r.check('agent', 'GET', '/strata/notes'), null, 'the agent is A\'s');
  // Undo sets person-adopt's record restored: before Finish again, the agent nobody's again.
  state.records = [recorded(UA, { adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent', state: 'restored' }), recorded(UC)];
  state.nothing = false;
  assert.equal(await r.personFinish(), 'needed');
  await assert.rejects(r.personHere(await req('admin')), unfinished('needed'));
  assert.deepEqual(await r.check('agent', 'GET', '/strata/notes'), { status: 409, body: { error: ROUTE_GUARD_UNFINISHED.needed, finish: 'needed' } });
  assert.deepEqual(r.made, [], 'no record is made before Finish');
  // Records that cannot be read: no reason to tell anyone to finish, and no answer either.
  const unread = finishing({ records: [], unreadable: true });

  assert.equal(await unread.personFinish(), '');
  await assert.rejects(unread.personHere(await (async() => ({ caller: await unread.of('admin') }))()), (e) => e.status === 503);
  // Mutation: `return '';` for personFinish's `!== false` test (a finish that is never unfinished), and the first
  // assertion fails.
});

// ── The borrowed counters stay at 0 ──────────────────────────────────────────────────────────

test('the borrowed counters: five names that read 0, and R1\'s fallbacks gone from dev-api', async() => {
  // The scan: R1's fallbacks are not in dev-api's source.
  const guard = codeLines(read('dev-api/route-guard.mjs')).join('\n');
  const classes = codeLines(read('dev-api/caller-class.mjs')).join('\n');
  const scope = codeLines(read('dev-api/person-scope.mjs')).join('\n');

  assert.doesNotMatch(guard, /borrowed|ownerUser|routeGuardAdminLegacy/);
  assert.doesNotMatch(classes, /standingOwner|agentFinish/);
  assert.doesNotMatch(scope, /standingOwner\s*[=:(]|personScopeLegacy|\.legacy\b/);
  assert.deepEqual([...scope.matchAll(/\bcount\('(\w+)'\)/g)].map((m) => m[1]), ['legacyPlace'], 'only a kind not moved yet can still count');
  assert.doesNotMatch(server, /agentStandingOwner|secretOwnerState|secret-owner-state|\/system\\\/secret-owner/);
  assert.ok(!fs.existsSync(path.join(PKG, 'dev-api', 'secret-owner-state.mjs')));
  assert.doesNotMatch(bundle, /\['GET', \/\^\\\/system\\\/secret-owner\$\//);

  // The check: everything a loop and a request asks of the people, before Finish and after it.
  const zero = Object.fromEntries(PERSON_SCOPE_BORROWED.map((n) => [n, 0]));

  for (const records of [() => [], ADOPTED]) {
    const people = peopleOver(records);

    await people.people();
    await people.agent();
    await people.each(async() => {});
    for (const caller of [{ class: 'person', names: [A], username: UA }, { class: 'person', names: ['local---u-zzzzz'], username: 'u-zzzzz' }, { class: 'agent' }, { class: 'workspace', owner: C }]) {
      const person = await people.forCaller(caller);
      const placed = people.scope(person);

      for (const kind of ['notes', 'automations', 'artifacts', 'githubStore']) {
        placed?.path(kind);
      }
    }
    const { since, ...borrowed } = people.report();

    assert.ok(since);
    assert.deepEqual(borrowed, zero);
  }
  // Mutation: R1's `if (person.legacy || person.record === false) { count('legacyPlace'); }` back in scope's path(),
  // and the scan and the check fail.
});
