// Multi-user phase 3, P3.12 (designs/multi-user/phase3-plan.md 2.10, rev 1), builder A's part: phase 3's registry and
// its phase tags, the `agent-credential` migration (dev-api/migrate-p3-credential.mjs) run by phase 1's runner beside
// C's `agent-login`, Undo reaching those two alone, the gate and `update.finish` reading phase 2's entries alone, M8's
// two new kinds, GET /system/agent-pods, and the version a pod's Deployment is made with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { migrateP1For, migrateP1Counts, MIGRATE_P1_REGISTRY } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY, MIGRATE_P2_COPIED } from '../dev-api/migrate-p2.mjs';
import { MIGRATE_P3_REGISTRY, migrateP3Phased, migrateP3AgentCounts } from '../dev-api/migrate-p3.mjs';
import { MIGRATE_P3_CREDENTIAL, MIGRATE_P3_CREDENTIAL_DRIFT } from '../dev-api/migrate-p3-credential.mjs';
import { MIGRATE_P3_LOGIN } from '../dev-api/migrate-p3-login.mjs';
import { agentPlaces, agentPlacesAdopted, AGENT_PLACES_OLD } from '../dev-api/agent-places.mjs';
import { systemHealthUnfinished, systemHealthPeople } from '../dev-api/system-health.mjs';
import { routeGuardFor, routeGuardFind } from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import { personPodObjects, personPodActions, personPodDeployment, PERSON_POD_ANNOTATIONS } from '../dev-api/person-pod.mjs';
import { finishUpdateUndoSteps, finishUpdateUndoAsk, finishUpdateFormFrom } from '../finish-update.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');
const short = (text) => sha(text).slice(0, 16);
const b64 = (text) => Buffer.from(String(text)).toString('base64');

const ADOPTED = {
  owner: 'local---u-a', userId: 'u-a', agentPod: 'dev-agents/agent', state: 'active',
};
const B = {
  owner: 'local---u-b', userId: 'u-b', agentPod: '', state: 'active',
};
const NEW = agentPlaces(ADOPTED, () => true);
const OLD = AGENT_PLACES_OLD;

/** A credential's Secret data as the page writes it. */
const credential = (token, user = 'u-a') => ({ token: b64(token), user: b64(user), tokenId: b64(`id-${ token }`) });
/** A credential's text as the migration hashes it: its keys in order. */
const textOf = (data) => JSON.stringify(Object.fromEntries(Object.keys(data).sort().map((k) => [k, data[k]])));
/** A sign-in's Secret data as the sync writes it. */
const login = (access, expiresAt) => ({ 'credentials.json': b64(JSON.stringify({ claudeAiOauth: { accessToken: access, refreshToken: `r-${ access }`, expiresAt } })) });

/** The apiserver's Secrets: GET, POST and PUT by path, with uids and resource versions. */
function cluster() {
  const objects = new Map();
  let version = 1;
  let uid = 1;
  const missing = () => Object.assign(new Error('not found'), { status: 404 });
  const k8s = async(at, init = {}) => {
    const m = /^\/api\/v1\/namespaces\/([^/]+)\/secrets(?:\/([^/?]+))?$/.exec(at);

    if (!m) {
      throw missing();
    }
    const method = init.method || 'GET';

    if (method === 'GET') {
      if (!objects.has(`${ m[1] }/${ m[2] }`)) {
        throw missing();
      }

      return structuredClone(objects.get(`${ m[1] }/${ m[2] }`));
    }
    const body = JSON.parse(init.body);
    const key = `${ m[1] }/${ m[2] || body.metadata.name }`;
    const had = objects.get(key);

    if ((method === 'POST' && had) || (method === 'PUT' && (!had || body.metadata.resourceVersion !== had.metadata.resourceVersion))) {
      throw Object.assign(new Error('conflict'), { status: method === 'PUT' && !had ? 404 : 409 });
    }
    objects.set(key, {
      ...body, metadata: { ...body.metadata, uid: had?.metadata?.uid || `uid-${ uid++ }`, resourceVersion: String(version++) },
    });

    return structuredClone(objects.get(key));
  };
  // A save as the page or the sync makes one: new data, the Secret's metadata (and its record of a copy) kept.
  const save = (place, data) => {
    const had = objects.get(`${ place.namespace }/${ place.name }`);

    objects.set(`${ place.namespace }/${ place.name }`, {
      apiVersion: 'v1', kind: 'Secret', metadata: { ...(had?.metadata || { namespace: place.namespace, name: place.name, uid: `uid-${ uid++ }` }), resourceVersion: String(version++) }, data,
    });
  };
  const at = (place) => objects.get(`${ place.namespace }/${ place.name }`) || null;

  return {
    k8s, save, at, objects,
  };
}

/** Phase 1's runner with phase 1's and 2's entries as stand-ins with nothing left to do, and phase 3's two real ones. */
function world({ adopted = ADOPTED } = {}) {
  const c = cluster();
  const data = {};
  const it = { adopted };
  const deps = () => ({ k8s: c.k8s, hash: sha, adopted: async() => it.adopted });
  const none = (r) => ({
    name: r.name, deps: async() => ({}), plan: async() => ({ items: r.name === 'person-adopt' ? [{ id: 'adopt' }] : [] }), apply: async() => ({ state: 'applied' }), restore: async() => ({ state: 'restored' }),
  });
  const runner = migrateP1For({
    migrations: [...MIGRATE_P1_REGISTRY.map(none), ...MIGRATE_P2_REGISTRY.map(none), { ...MIGRATE_P3_LOGIN, deps }, { ...MIGRATE_P3_CREDENTIAL, deps }],
    extra:      [...MIGRATE_P2_REGISTRY, ...MIGRATE_P3_REGISTRY],
    read:       async() => ({ ...data }),
    write:      async(name, value) => {
      data[name] = JSON.stringify(value);
    },
    hash: sha,
  });

  return Object.assign(it, {
    c, data, runner, deps,
  });
}

/** Plan and apply one migration whole, and answer its entry once it has run. */
async function finish(w, name) {
  const planned = await w.runner.plan(name);

  assert.ok(planned.status < 300, JSON.stringify(planned.body));
  const applied = await w.runner.apply(name, { hash: planned.body.hash });

  assert.ok(applied.status < 300, JSON.stringify(applied.body));
  await w.runner.idle();

  return (await w.runner.get(name)).body;
}

/** Undo of one step, as the page asks it (finish-update.mjs finishUpdateUndoAsk), answering its entry after. */
async function undo(w, name) {
  const ids = finishUpdateUndoAsk((await w.runner.get(name)).body);

  if (ids.length) {
    await w.runner.restore(name, { ids });
    await w.runner.idle();
  }

  return (await w.runner.get(name)).body;
}

const result = (entry) => entry.report.results['agent-credential'];

/** A server.mjs function, sliced out whole. */
function slice(name) {
  const start = server.search(new RegExp(`\\n(async )?function ${ name }\\(`)) + 1;

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

/** GET /me/agent's `places`, by server.mjs's own personAgentPlaces over the runner's list. */
function placesOf(w) {
  return new Function('personFinishRegistry', 'agentPlacesAdopted', 'agentPlaces', 'failure', `${ slice('personAgentPlaces') }\nreturn personAgentPlaces;`)( // eslint-disable-line no-new-func
    { get: () => w.runner.list() }, agentPlacesAdopted, agentPlaces, (status, message) => Object.assign(new Error(message), { status }),
  );
}

/** /system/counts' two phase 3 kinds and the snapshot hash over them, read through the registry as systemCounts does. */
async function countsOf(w, persons = [ADOPTED]) {
  const applied = new Set((await w.runner.list()).filter((m) => m.applied).map((m) => m.name));
  const agent = await migrateP3AgentCounts({ k8s: w.c.k8s, persons, applied: (name) => applied.has(name) });

  return migrateP1Counts({ agentLogin: agent.agentLogin, agentCredential: agent.agentCredential }, sha);
}

test('agent-credential: plan, apply, verify and restore, with values only as 16-hex hashes and the old Secret kept', async() => {
  const w = world();

  w.c.save(OLD.credential, credential('token-one'));
  const oldVersion = w.c.at(OLD.credential).metadata.resourceVersion;
  const planned = await w.runner.plan('agent-credential');
  const item = planned.body.report.items[0];

  assert.deepEqual(planned.body.report.items.map((i) => [i.id, i.from, i.user, i.skipped]), [['agent-credential', short(textOf(credential('token-one'))), short('u-a'), undefined]]);
  assert.equal(MIGRATE_P3_CREDENTIAL.count(planned.body.report).agentCredential, 1);
  assert.match(item.from, /^[0-9a-f]{16}$/);
  await w.runner.apply('agent-credential', { hash: planned.body.hash });
  await w.runner.idle();
  const entry = (await w.runner.get('agent-credential', { verify: true })).body;

  assert.equal(entry.applied, true);
  assert.deepEqual(result(entry).kept, [`Secret uid ${ w.c.at(OLD.credential).metadata.uid }`], 'M5: kept names the old Secret');
  assert.equal(result(entry).act, 'copy');
  assert.deepEqual(w.c.at(NEW.credential).data, credential('token-one'));
  assert.equal(w.c.at(NEW.credential).metadata.namespace, 'dev-u-u-a');
  assert.deepEqual(JSON.parse(w.c.at(NEW.credential).metadata.annotations[MIGRATE_P2_COPIED]), { credential: item.from }, 'N=27: the copy carries its record');
  assert.equal(w.c.at(OLD.credential).metadata.resourceVersion, oldVersion, 'M5: the old Secret is never written');
  assert.deepEqual(entry.verify, { ok: true, items: [{ id: 'agent-credential', ok: true }] });
  // Values only as 16-hex prefixes: no token, no base64 of it, no user id in what the runner keeps.
  const kept = JSON.stringify(w.data);

  for (const secret of ['token-one', b64('token-one'), b64('u-a'), '"u-a"']) {
    assert.ok(!kept.includes(secret), secret);
  }

  // Restore writes nothing and leaves the copy; in R2 agentPlaces always names the person's own namespace.
  const after = await undo(w, 'agent-credential');

  assert.deepEqual([after.applied, after.state, after.restorable], [false, 'restored', []]);
  assert.deepEqual(w.c.at(NEW.credential).data, credential('token-one'));
  assert.deepEqual(agentPlaces(ADOPTED).credential, NEW.credential);

  // M12: a copy gone, or one whose record names another credential, is not verified.
  await finish(w, 'agent-credential');
  const copy = w.c.at(NEW.credential);

  w.c.save(NEW.credential, copy.data);
  w.c.at(NEW.credential).metadata = { ...copy.metadata, annotations: {} };
  assert.deepEqual((await w.runner.get('agent-credential', { verify: true })).body.verify.items, [{ id: 'agent-credential', ok: false, why: 'the copy\'s record names another credential' }]);
  w.c.objects.delete(`${ NEW.credential.namespace }/${ NEW.credential.name }`);
  assert.deepEqual((await w.runner.get('agent-credential', { verify: true })).body.verify.items, [{ id: 'agent-credential', ok: false, why: 'the agent credential is not in its person\'s own place' }]);
});

test('agent-credential, M2: a credential changed since the plan is refused, and nothing is written', async() => {
  const w = world();

  w.c.save(OLD.credential, credential('token-one'));
  const planned = await w.runner.plan('agent-credential');

  w.c.save(OLD.credential, credential('token-two'));
  await w.runner.apply('agent-credential', { hash: planned.body.hash });
  await w.runner.idle();
  const entry = (await w.runner.get('agent-credential')).body;

  assert.deepEqual([result(entry).state, result(entry).why], ['failed', 'The agent credential changed since the plan: plan again.']);
  assert.equal(w.c.at(NEW.credential), null);
  assert.equal(entry.applied, false);
});

test('N=26: the newest save wins across Finish, a save in each place, Undo and Finish again, six reports in between', async() => {
  const w = world();
  const plans = async(values) => {
    for (const token of values) {
      w.c.save(OLD.credential, credential(token));
      await w.runner.plan('agent-credential');
    }
  };

  w.c.save(OLD.credential, credential('token-one'));
  await finish(w, 'agent-credential');
  // Finished: the page saves in the new place. Undone: in the old one, six times, each planned.
  w.c.save(NEW.credential, credential('token-new'));
  await undo(w, 'agent-credential');
  await plans(['token-o1', 'token-o2', 'token-o3', 'token-o4', 'token-o5', 'token-o6']);
  assert.ok(JSON.parse(w.data['agent-credential']).reports.length <= 3, 'the first apply\'s report has aged out');
  let entry = await finish(w, 'agent-credential');

  // The old place's save came after the Undo, later than the new place's: it is copied over it, and both are reported.
  assert.equal(result(entry).act, 'replaced');
  assert.deepEqual(w.c.at(NEW.credential).data, credential('token-o6'));
  assert.deepEqual(result(entry).replaced.credential, { target: short(textOf(credential('token-new'))), source: short(textOf(credential('token-o6'))) });

  // Then a save in the new place only: six more reports, the old place back where it was copied from, and Finish again.
  w.c.save(NEW.credential, credential('token-newer'));
  await undo(w, 'agent-credential');
  await plans(['token-p1', 'token-p2', 'token-p3', 'token-p4', 'token-p5', 'token-o6']);
  entry = await finish(w, 'agent-credential');
  assert.equal(result(entry).act, 'kept-newer');
  assert.deepEqual(w.c.at(NEW.credential).data, credential('token-newer'), 'the person\'s own newer save is kept');
  assert.deepEqual(result(entry).keptNewer.credential, { target: short(textOf(credential('token-newer'))), source: short(textOf(credential('token-o6'))) });
  // An apply that wrote nothing is still `applied`, so Undo can take it back (decision 14).
  assert.deepEqual([result(entry).state, entry.restorable], ['applied', ['agent-credential']]);
  assert.equal((await undo(w, 'agent-credential')).applied, false);
  assert.ok(!JSON.stringify(w.data).includes('token-'), 'no value in any report');
});

test('a credential minted for somebody else is skipped as not theirs, counted nowhere, and its migration still undoes', async() => {
  const w = world();

  w.c.save(OLD.credential, credential('token-b', 'u-b'));
  const before = await countsOf(w);
  const planned = await w.runner.plan('agent-credential');

  assert.deepEqual(planned.body.report.items.map((i) => i.skipped), ['not theirs']);
  assert.match(planned.body.report.notes[0], /^skipped: not theirs\./);
  assert.equal(MIGRATE_P3_CREDENTIAL.count(planned.body.report).agentCredential, 0);
  await w.runner.apply('agent-credential', { hash: planned.body.hash });
  await w.runner.idle();
  const entry = (await w.runner.get('agent-credential', { verify: true })).body;

  assert.deepEqual([entry.applied, result(entry).act, result(entry).skipped, entry.verify.ok], [true, 'skipped', 'not theirs', true]);
  assert.equal(w.c.at(NEW.credential), null, 'nothing is copied');
  assert.deepEqual(before.counts.agentCredential, {});
  assert.deepEqual((await countsOf(w)).counts.agentCredential, {});
  // An old place with nothing in it is one item too, so Finish moves the place and Undo moves it back.
  assert.equal((await undo(w, 'agent-credential')).applied, false);
  const empty = world();

  assert.deepEqual((await finish(empty, 'agent-credential')).report.report.items.map((i) => [i.from, i.skipped]), [['', 'nothing there']]);
  assert.deepEqual(agentPlaces(ADOPTED).credential, NEW.credential);
  assert.equal((await undo(empty, 'agent-credential')).applied, false);
  assert.deepEqual(agentPlaces(ADOPTED).credential, NEW.credential, 'R2: never falls back to old place after Undo');
});

test('R2: GET /me/agent and counts always read each person\'s own namespace, never the old places', async() => {
  const w = world();

  w.c.save(OLD.credential, credential('token-one'));
  w.c.save(OLD.login, login('login-one', 1000));
  const before = await countsOf(w);

  assert.deepEqual(agentPlaces(ADOPTED), NEW);
  assert.deepEqual([Object.keys(before.counts.agentLogin), Object.keys(before.counts.agentCredential)], [[], []], 'R2: unmigrated old places are not read');
  assert.ok(!before.unread.includes('agentLogin') && !before.unread.includes('agentCredential'));
  await finish(w, 'agent-login');
  await finish(w, 'agent-credential');
  assert.deepEqual(agentPlaces(ADOPTED), NEW);
  const after = await countsOf(w);

  assert.deepEqual([Object.keys(after.counts.agentLogin), Object.keys(after.counts.agentCredential)], [['local---u-a'], ['local---u-a']], 'counted from new places after Finish');
  for (const name of [...finishUpdateUndoSteps(migrateP3Phased(await w.runner.list(), MIGRATE_P2_REGISTRY))].reverse()) {
    await undo(w, name);
  }
  assert.deepEqual(agentPlaces(ADOPTED), NEW, 'R2: stays on new places after Undo');
  assert.equal((await countsOf(w)).hash, after.hash, 'R2: counts stay on new places');
  // Someone else's pod has its own places from the start, and is counted there.
  w.c.save(agentPlaces(B).credential, credential('token-b', 'u-b'));
  assert.deepEqual(Object.keys((await countsOf(w, [ADOPTED, B])).counts.agentCredential), ['local---u-a', 'local---u-b']);
  // server.mjs counts the two kinds directly via migrateP3AgentCounts without consulting personFinishRegistry.
  assert.match(slice('systemCounts'), /migrateP3AgentCounts\(\{ k8s, persons \}\)/);
  assert.match(slice('systemCounts'), /agentLogin: {10}agent && agent\.agentLogin,\n {4}agentCredential: {5}agent && agent\.agentCredential,/);
});

test('Undo walks agent-credential then agent-login and nothing else; GET /system/migrations tags each entry\'s phase', async() => {
  const w = world();

  w.c.save(OLD.credential, credential('token-one'));
  for (const r of [...MIGRATE_P1_REGISTRY, ...MIGRATE_P2_REGISTRY, ...MIGRATE_P3_REGISTRY]) {
    await finish(w, r.name);
  }
  const phased = migrateP3Phased(await w.runner.list(), MIGRATE_P2_REGISTRY);

  assert.deepEqual(phased.map((m) => [m.name, m.phase]), [
    ...MIGRATE_P1_REGISTRY.map((r) => [r.name, 1]), ...MIGRATE_P2_REGISTRY.map((r) => [r.name, 2]), ['agent-login', 3], ['agent-credential', 3],
  ]);
  assert.ok(phased.every((m) => m.applied));
  const walked = [];

  for (const name of [...finishUpdateUndoSteps(phased)].reverse()) {
    walked.push(name);
    await undo(w, name);
  }
  assert.deepEqual(walked, ['agent-credential', 'agent-login']);
  const left = migrateP3Phased(await w.runner.list(), MIGRATE_P2_REGISTRY);

  assert.deepEqual(left.filter((m) => !m.applied).map((m) => m.name), ['agent-login', 'agent-credential'], 'person-adopt and the rest stay applied');
  // With phase 3's left alone, the sheet takes phase 3's form.
  assert.equal(finishUpdateFormFrom(left, {}), 'agent');
  assert.match(server, /\['GET', \/\^\\\/system\\\/migrations\$\/, async\(\) => \(\{ migrations: migrateP5Phased\(await migrationsListed\(\), MIGRATE_P2_REGISTRY, MIGRATE_P3_REGISTRY, MIGRATE_P4_REGISTRY\),/);
  assert.match(server, /extra: \[\.\.\.MIGRATE_P2_REGISTRY, \.\.\.MIGRATE_P3_REGISTRY, \.\.\.MIGRATE_P4_REGISTRY, \.\.\.MIGRATE_P5_REGISTRY\],/);
  assert.match(server, /const migrationsP3 = \[\n {2}\{ \.\.\.MIGRATE_P3_LOGIN, deps: [^\n]*\n {2}\{ \.\.\.MIGRATE_P3_CREDENTIAL, deps: /);
});

test('decision 15: with only phase 3\'s entries unapplied, the gate is open and update.finish is not needed', async() => {
  const w = world();

  for (const r of [...MIGRATE_P1_REGISTRY, ...MIGRATE_P2_REGISTRY]) {
    await finish(w, r.name);
  }
  const list = migrateP3Phased(await w.runner.list(), MIGRATE_P2_REGISTRY);

  assert.deepEqual(list.filter((m) => !m.applied).map((m) => m.phase), [3, 3]);
  assert.equal(systemHealthUnfinished(list), false, 'the gate (personMigrationsOpen) reads it');
  assert.equal(systemHealthPeople({ migrations: list }).update.finish, '');
  assert.match(slice('personMigrationsOpen'), /systemHealthUnfinished\(await personFinishRegistry\.get\(\)\) !== false/);
});

test('health names agent-credential to plan again when its old place changes after the copy', async() => {
  const w = world();

  w.c.save(OLD.credential, credential('token-one'));
  await finish(w, 'agent-credential');
  const newest = async() => (await w.runner.get('agent-credential')).body.report;
  const deps = w.deps();

  assert.deepEqual(await MIGRATE_P3_CREDENTIAL.drift(await newest(), deps), []);
  w.c.save(OLD.credential, credential('token-stale-tab'));
  assert.deepEqual(await MIGRATE_P3_CREDENTIAL.drift(await newest(), deps), [MIGRATE_P3_CREDENTIAL_DRIFT]);
  assert.match(MIGRATE_P3_CREDENTIAL_DRIFT, /^agent-credential: .*plan Finish again$/);
  // Undone, the old place is the person's again: no line.
  await undo(w, 'agent-credential');
  assert.deepEqual(await MIGRATE_P3_CREDENTIAL.drift(await newest(), deps), []);
  assert.match(server, /for \(const m of \[\.\.\.migrationsP2, \.\.\.migrationsP3\]\.filter\(\(one\) => one\.drift\)\)/);
});

/** server.mjs's routes as the guard reads them (the pattern of multiuser-p1-enforce.test.mjs). */
function routes() {
  const at = server.indexOf('\nconst routes = [\n');
  const entries = [];

  for (const line of server.slice(at, server.indexOf('\n];\n', at)).split('\n')) {
    const start = /^ {2}\['(GET|POST|PUT|PATCH|DELETE)', \/(\^.*?\$)\/, /.exec(line);

    if (start) {
      entries.push({ method: start[1], re: new RegExp(start[2]), lines: [line] });
    } else if (entries.length) {
      entries.at(-1).lines.push(line);
    }
  }

  return [[], entries.map((e) => [e.method, e.re, null, /, '([^']*)'\],?$/.exec(e.lines.filter((l) => l.trim() && !/^\s*(\/\/|\/\*|\*)/.test(l)).at(-1))[1]])];
}

test('GET /system/agent-pods: administrators only, a 403 for any other person', async() => {
  const guard = routeGuardFor({
    classify:  (req) => req.caller,
    objectOf:  objectOwnerFor({ instance: async() => null }),
    ownerUser: async(owner) => owner.replace(/^local---/, ''),
    tables:    routes,
    setting:   () => 'enforce',
  });
  const admin = {
    class: 'person', names: ['local---u-a'], admin: true, username: 'u-a', namespace: '',
  };
  const person = {
    class: 'person', names: ['local---u-c'], admin: false, username: 'u-c', namespace: '',
  };

  assert.equal(routeGuardFind(routes(), 'GET', '/system/agent-pods')?.cls, 'a');
  assert.equal((await guard.check({ caller: person }, 'GET', '/system/agent-pods'))?.status, 403);
  assert.equal(await guard.check({ caller: admin }, 'GET', '/system/agent-pods'), null);
  // An administrator's route answers before Finish too, where a person's route answers the gate's 409.
  assert.equal(await guard.check({ caller: { ...admin, finish: 'needed' } }, 'GET', '/system/agent-pods'), null);
});

test('GET /system/agent-pods answers each phase 3 pod and the adopted one, in the agreed shape', async() => {
  const deployments = {
    'dev-agents':  { spec: { replicas: 1 }, metadata: { annotations: { [PERSON_POD_ANNOTATIONS.version]: '0.0.1' } } },
    'dev-u-u-b':   { spec: { replicas: 1 }, metadata: { annotations: { [PERSON_POD_ANNOTATIONS.version]: '0.4.2' } } },
    'dev-u-u-c':   null,
  };
  const C = { ...B, owner: 'local---u-c', userId: 'u-c' };
  const make = (everyone) => new Function( // eslint-disable-line no-new-func
    'noAgentPod', 'people', 'agentPlacesAdopted', 'AGENT_NAMESPACE', 'PERSON_POD_NAME', 'personPodNamespace', 'personPodLook', 'personPodBusyOf', 'meNameOf', 'PERSON_POD_ANNOTATIONS',
    `${ slice('systemAgentPods') }\nreturn systemAgentPods;`,
  )(
    false, { people: async() => everyone }, agentPlacesAdopted, 'dev-agents', 'agent', (p) => (agentPlacesAdopted(p) ? '' : `dev-u-${ p.userId }`),
    async(namespace) => ({ deployment: deployments[namespace] || null, state: { state: deployments[namespace] ? 'running' : 'none' } }),
    async(p) => ({ known: true, items: p.userId === 'u-b' ? [{ kind: 'conversation' }, { kind: 'run' }] : [] }),
    async(userId) => `Name ${ userId }`, PERSON_POD_ANNOTATIONS,
  );

  assert.deepEqual(await make([ADOPTED, B, C])(), [
    {
      owner: 'local---u-a', userId: 'u-a', name: 'Name u-a', pod: 'dev-agents/agent', state: 'running', running: 0, adopted: true, version: '',
    },
    {
      owner: 'local---u-b', userId: 'u-b', name: 'Name u-b', pod: 'dev-u-u-b/agent', state: 'running', running: 2, adopted: false, version: '0.4.2',
    },
  ]);
  // Before anyone is adopted, the one pod there is still listed.
  assert.deepEqual((await make([])()).map((p) => [p.pod, p.adopted, p.owner]), [['dev-agents/agent', true, '']]);
  assert.match(fs.readFileSync(path.join(PKG, 'dev-api', 'openapi.mjs'), 'utf8'), /'\/system\/agent-pods': \{\n {6}get: \{\n {8}operationId: 'listAgentPods',/);
});

test('the version a pod\'s Deployment is made with is written at its POST only, never on a PATCH or into the template', () => {
  const objects = (person) => personPodObjects({
    person, nodeRoot: '/node', treesRoot: '/trees', trees: ['ws-one'], seed: { data: { 'shell.sh': 'echo' } },
  });
  const want = objects(B);
  const made = personPodActions({
    person: B, want, have: { exists: [] }, start: true, version: '0.4.2', at: '2026-12-11T12:00:00Z',
  }).find((a) => a.method === 'POST' && a.body.kind === 'Deployment');

  assert.equal(made.body.metadata.annotations[PERSON_POD_ANNOTATIONS.version], '0.4.2');
  assert.equal(made.body.metadata.annotations[PERSON_POD_ANNOTATIONS.template], want.objects.find((o) => o.key === 'deployment').body.metadata.annotations[PERSON_POD_ANNOTATIONS.template], 'not in the template hash');
  // A stopped pod started again, and a running one given a new tree: PATCHes, with no version.
  const stopped = personPodDeployment({
    userId: 'u-b', nodeRoot: '/node', treesRoot: '/trees', trees: ['ws-one'], replicas: 0,
  });
  const have = { exists: ['account', 'role', 'binding', 'login', 'seed', 'service', 'policy'], deployment: stopped, seed: want.objects.find((o) => o.key === 'seed').body };
  const started = personPodActions({
    person: B, want: objects(B), have, start: true, version: '0.4.3',
  });
  const moved = personPodActions({
    person: B, want: personPodObjects({ person: B, nodeRoot: '/node', treesRoot: '/trees', trees: ['ws-one', 'ws-two'], seed: { data: { 'shell.sh': 'echo' } } }), have: { ...have, deployment: { ...stopped, spec: { ...stopped.spec, replicas: 1 } } }, restart: true, version: '0.4.3', busy: { known: true, items: [] },
  });

  for (const action of [...started, ...moved].filter((a) => a.method === 'PATCH')) {
    assert.ok(!(PERSON_POD_ANNOTATIONS.version in (action.body.metadata?.annotations || {})), action.why);
  }
  assert.ok([...started, ...moved].some((a) => a.method === 'PATCH'));
  // server.mjs hands it the release this process runs.
  assert.match(slice('personPodApply'), /version: releaseCopyState\.release,/);
});
