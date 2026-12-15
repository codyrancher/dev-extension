// Multi-user phase 3, P3.12's `agent-login` (dev-api/migrate-p3-login.mjs, builder C), through phase 1's runner with
// phase 3's registry, against an apiserver held in memory (multiuser-p2-migrate-rig.mjs). What is held: one item for
// the adopted person, values only as 16-hex prefixes with `expiresAt`; the `claudeAiOauth` block copied into their own
// place, with the record of what was copied on it, and the old place left byte for byte (M5); a sign-in changed since
// the plan refused (M2); the newer sign-in winning by `expiresAt` across Finish, Undo, a save in each place and Finish
// again, judged by the record on the copy after the first report has aged out (N=26); Undo, through what the runner
// says is restorable as the page asks, moving the place back with nothing written; counts reading the same before
// Finish, after it and after Undo (M8); the health line while the old place holds a newer sign-in than its copy.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { agentPlaces, agentPlacesAdopted, AGENT_PLACES_OLD } from '../dev-api/agent-places.mjs';
import { migrateP1For, MIGRATE_P1_KEEP } from '../dev-api/migrate-p1.mjs';
import { migrateP2Copied } from '../dev-api/migrate-p2.mjs';
import { migrateP3AgentCounts, MIGRATE_P3_REGISTRY } from '../dev-api/migrate-p3.mjs';
import { MIGRATE_P3_LOGIN, MIGRATE_P3_LOGIN_BY, MIGRATE_P3_LOGIN_DRIFT } from '../dev-api/migrate-p3-login.mjs';
import { personRecordParse } from '../dev-api/person-record.mjs';
import { finishUpdateUndoAsk } from '../finish-update.mjs';
import { personIdCanonical } from '../person-id.mjs';
import {
  apiserver, b64, seedRecord, sha, short,
} from './multiuser-p2-migrate-rig.mjs';

const A = 'u-4xw7c';
const C = 'u-hfxl7';
const NAME = 'agent-login';
const at = ({ namespace, name }) => `/api/v1/namespaces/${ namespace }/secrets/${ name }`;
const OLD = at(AGENT_PLACES_OLD.login);
const NEW = `/api/v1/namespaces/dev-u-${ A }/secrets/${ agentPlaces({ userId: A }, () => true).login.name }`;

/** A FAKE sign-in file: it can sign nothing in. `more` is what else Claude Code keeps beside the block. */
function file(n, expiresAt, more = {}) {
  return {
    claudeAiOauth: {
      accessToken: `FAKE-access-${ n }`, refreshToken: `FAKE-refresh-${ n }`, expiresAt, scopes: ['user:inference'],
    },
    ...more,
  };
}
const blockHash = (f) => short(JSON.stringify(f.claudeAiOauth));
const secret = (namespace, name, f) => ({
  apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { namespace, name }, data: f ? { 'credentials.json': b64(JSON.stringify(f)) } : {},
});
const read = (api, path) => {
  const data = api.get(path)?.data?.['credentials.json'];

  return data ? JSON.parse(Buffer.from(data, 'base64').toString()) : null;
};

/** Phase 3's runner, as server.mjs builds it, with this migration alone; `undo` asks for what the page asks for. */
function site({ old = file(0, 1000) } = {}) {
  const api = apiserver();
  const kept = {};

  seedRecord(api, {
    userId: A, adoptedBy: 'person-adopt', agentPod: 'dev-agents/agent', moved: ['secrets', 'prefs', 'docs', 'automations'],
  });
  seedRecord(api, { userId: C });
  api.seed('/api/v1/namespaces/dev-system', { metadata: { name: 'dev-system' } });
  if (old) {
    api.seed(OLD, secret(AGENT_PLACES_OLD.login.namespace, AGENT_PLACES_OLD.login.name, old));
  }
  const record = (id) => personRecordParse(api.get(`/api/v1/namespaces/dev-u-${ id }/configmaps/person`));
  const deps = () => ({ k8s: api.k8s, hash: sha, adopted: async() => [record(A), record(C)].find(agentPlacesAdopted) || null });
  const runs = migrateP1For({
    migrations: [{ ...MIGRATE_P3_LOGIN, deps }],
    extra:      MIGRATE_P3_REGISTRY,
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });

  async function finish() {
    const planned = await runs.plan(NAME);

    await runs.apply(NAME, { hash: planned.body.hash });
    await runs.idle();
    const entry = (await runs.get(NAME, { verify: true })).body;

    return { planned: planned.body, entry, result: entry.report.results[NAME] };
  }

  async function undo() {
    const ids = finishUpdateUndoAsk((await runs.get(NAME)).body);

    assert.ok(ids.length, 'Undo has something to put back');
    await runs.restore(NAME, { ids });
    await runs.idle();

    return (await runs.get(NAME)).body;
  }

  /** Where GET /me/agent sends the adopted pod's sync now: personAgentPlaces' rule over the runner's list. */
  async function place() {
    const applied = new Set((await runs.list()).filter((m) => m.applied).map((m) => m.name));

    return at(agentPlaces(record(A), (name) => applied.has(name)).login);
  }

  async function counts() {
    const applied = new Set((await runs.list()).filter((m) => m.applied).map((m) => m.name));
    const { agentLogin } = await migrateP3AgentCounts({ k8s: api.k8s, persons: [record(A), record(C)], applied: (name) => applied.has(name) });

    return agentLogin.map(({ owner, value }) => ({ owner, value: short(value) }));
  }

  /** A save in one place, as the pod's sync or a sign-in in a pane makes one. */
  function save(path, f) {
    const now = api.get(path) || secret(path.split('/')[4], path.split('/').pop(), null);

    api.seed(path, { ...now, data: { ...now.data, 'credentials.json': b64(JSON.stringify(f)) } });
  }

  return {
    api, deps, runs, kept, finish, undo, place, counts, save,
  };
}

test('the plan has one item for the adopted person, values only as 16-hex with expiresAt, and writes nothing', async() => {
  const s = site();

  s.save(NEW, file(9, 500));
  const report = await MIGRATE_P3_LOGIN.plan(s.deps());

  assert.deepEqual(s.api.writes, []);
  assert.deepEqual(report.items, [{
    id:      NAME,
    kind:    'login',
    person:  short(personIdCanonical(A)),
    sources: [s.api.get(OLD).metadata.uid],
    from:    { login: blockHash(file(0, 1000)), expiresAt: 1000 },
    to:      { login: blockHash(file(9, 500)), expiresAt: 500 },
  }]);
  assert.doesNotMatch(JSON.stringify(report), /FAKE-|local---|u-4xw7c/, 'no token, owner or user id in the clear');
  assert.deepEqual(MIGRATE_P3_LOGIN.count(report), { agentLogin: 1 });
  assert.equal(MIGRATE_P3_LOGIN.label, MIGRATE_P3_REGISTRY.find((r) => r.name === NAME).label, 'the label 2.10 words');
});

test('with no old sign-in there is still one item, nothing to count, and Finish makes the new place and moves to it', async() => {
  const s = site({ old: null });
  const report = await MIGRATE_P3_LOGIN.plan(s.deps());

  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].from, null);
  assert.deepEqual(MIGRATE_P3_LOGIN.count(report), { agentLogin: 0 });
  assert.equal(await s.place(), NEW, 'R2: always names the person\'s own place');
  const { result, entry } = await s.finish();

  assert.equal(result.state, 'applied', 'applied, so Undo can take it back');
  assert.equal(result.act, 'nothing');
  assert.ok(s.api.get(NEW), 'made empty, since the sync only patches one');
  assert.deepEqual(s.api.get(NEW).data, {});
  assert.equal(await s.place(), NEW);
  assert.equal(entry.verify.ok, true);
  s.api.objects.delete(NEW);
  assert.equal((await MIGRATE_P3_LOGIN.verify(entry.report.report.items[0], s.deps())).ok, false, 'verify wants the place there');
  await s.undo();
  assert.equal(await s.place(), NEW, 'R2: never falls back to the old place after Undo');
});

test('nobody adopted: no item and nothing to count', async() => {
  const s = site();
  const deps = { ...s.deps(), adopted: async() => null };
  const report = await MIGRATE_P3_LOGIN.plan(deps);

  assert.deepEqual(report.items, []);
  assert.deepEqual(MIGRATE_P3_LOGIN.count(report), { agentLogin: 0 });
});

test('Finish copies the block into the person\'s own place with the record, keeps what else is there, and leaves the old place byte for byte', async() => {
  const s = site({ old: file(0, 1000, { oauthAccount: { emailAddress: 'old@example.invalid' } }) });

  s.save(NEW, { mcpOAuth: { FAKE: 'kept' } });
  const old = s.api.get(OLD);
  const before = await s.counts();
  const { result, entry } = await s.finish();
  const copy = s.api.get(NEW);

  assert.deepEqual(read(s.api, NEW), { mcpOAuth: { FAKE: 'kept' }, claudeAiOauth: file(0, 1000).claudeAiOauth }, 'the block alone moves; the rest stays');
  assert.equal(copy.metadata.annotations['dev.rancher.io/written-by'], MIGRATE_P3_LOGIN_BY);
  assert.equal(copy.metadata.labels['dev.rancher.io/owner'], personIdCanonical(A));
  assert.deepEqual(migrateP2Copied(copy.metadata), { login: blockHash(file(0, 1000)) });
  assert.deepEqual(s.api.get(OLD), old, 'the old place is untouched (M5)');
  assert.ok(!s.api.writes.some((w) => w.includes('/namespaces/dev-system/') || w.includes(`dev-u-${ C }`)), 'only the adopted person\'s own place is written');
  assert.deepEqual(result.wrote, { login: blockHash(file(0, 1000)) });
  assert.equal(result.act, 'copy');
  assert.deepEqual(result.kept, [`Secret uid ${ old.metadata.uid }`]);
  assert.equal(entry.applied, true);
  assert.deepEqual(entry.count, { agentLogin: 1 });
  assert.equal(entry.verify.ok, true);
  assert.equal(await s.place(), NEW);
  assert.deepEqual((await s.counts()).map((x) => x.owner), [personIdCanonical(A)], 'counted from its new place after Finish');
  assert.deepEqual(before.map((x) => x.owner), [personIdCanonical(A)], 'existing new-place Secret was counted before Finish');

  // A second apply of the same plan calls nothing and writes nothing (M6).
  const writes = s.api.writes.length;
  const again = await s.runs.apply(NAME, { hash: entry.report.hash });

  await s.runs.idle();
  assert.equal(again.body.started, 0);
  assert.equal(s.api.writes.length, writes);
});

test('M2: a sign-in refreshed between the plan and the apply is refused, and nothing is written', async() => {
  const s = site();
  const planned = await s.runs.plan(NAME);

  s.save(OLD, file(1, 2000));
  await s.runs.apply(NAME, { hash: planned.body.hash });
  await s.runs.idle();
  const result = (await s.runs.get(NAME)).body.report.results[NAME];

  assert.equal(result.state, 'failed');
  assert.match(result.why, /changed since the plan/);
  assert.equal(s.api.get(NEW), undefined);
  assert.equal(await s.place(), NEW, 'R2: still names the new place even when unapplied');
});

test('a newer sign-in already in the person\'s own place is kept, and one with the same expiresAt too', async() => {
  for (const expiresAt of [5000, 1000]) {
    const s = site();

    s.save(NEW, file(7, expiresAt));
    const { result } = await s.finish();

    assert.equal(result.state, 'applied');
    assert.equal(result.act, 'kept-newer', `expiresAt ${ expiresAt }`);
    assert.deepEqual(result.keptNewer, { login: { target: { login: blockHash(file(7, expiresAt)), expiresAt }, source: { login: blockHash(file(0, 1000)), expiresAt: 1000 } } });
    assert.deepEqual(read(s.api, NEW), file(7, expiresAt));
    assert.deepEqual(migrateP2Copied(s.api.get(NEW).metadata), {}, 'nothing was copied, so the record holds nothing');
  }
});

test('an older sign-in this migration did not put there is replaced, and reported with both hashes', async() => {
  const s = site();

  s.save(NEW, file(7, 400));
  const { result } = await s.finish();

  assert.equal(result.act, 'replaced');
  assert.deepEqual(result.replaced, { login: { target: { login: blockHash(file(7, 400)), expiresAt: 400 }, source: { login: blockHash(file(0, 1000)), expiresAt: 1000 } } });
  assert.deepEqual(read(s.api, NEW).claudeAiOauth, file(0, 1000).claudeAiOauth);
});

test('Undo writes nothing, deletes nothing, and in R2 the place and counts stay on the new place', async() => {
  const s = site();

  await s.finish();
  const after = await s.counts();
  const copy = s.api.get(NEW);
  const writes = s.api.writes.length;
  const entry = await s.undo();

  assert.equal(entry.report.results[NAME].state, 'restored');
  assert.equal(entry.applied, false);
  assert.equal(s.api.writes.length, writes, 'nothing written or deleted');
  assert.deepEqual(s.api.get(NEW), copy, 'the copy and its record stay');
  assert.equal(await s.place(), NEW, 'R2: GET /me/agent stays on the new place');
  assert.deepEqual(await s.counts(), after);
});

test('N=26: the newer sign-in wins across Finish, Undo, a save in each place and Finish again, after the first report aged out', async() => {
  const s = site();
  const first = (await s.finish()).planned.hash;

  // The pod refreshes its sign-in in its own place.
  s.save(NEW, file(1, 3000));
  // Undo and Finish more times than the runner keeps reports; phase 2's daemon refreshes the old place each time, never
  // past the person's own save, so each Finish keeps theirs.
  for (let round = 1; round <= MIGRATE_P1_KEEP + 3; round++) {
    await s.undo();
    s.save(OLD, file(10 + round, 1000 + round));
    const { result } = await s.finish();

    assert.equal(result.act, 'kept-newer', `round ${ round }`);
    assert.deepEqual(migrateP2Copied(s.api.get(NEW).metadata), { login: blockHash(file(0, 1000)) }, 'the record keeps the last copy');
  }
  assert.ok(!JSON.parse(s.kept[NAME]).reports.some((r) => r.hash === first), 'the first report has aged out');
  // Then a sign-in in the old place after an Undo, newer than the person's save there: it wins over a target this
  // migration did not write, so `replaced`.
  await s.undo();
  s.save(OLD, file(2, 4000));
  const second = (await s.finish()).result;

  assert.equal(second.act, 'replaced');
  assert.deepEqual(second.replaced.login.target, { login: blockHash(file(1, 3000)), expiresAt: 3000 });
  assert.deepEqual(read(s.api, NEW).claudeAiOauth, file(2, 4000).claudeAiOauth);
  assert.deepEqual(migrateP2Copied(s.api.get(NEW).metadata), { login: blockHash(file(2, 4000)) });
  // And again, with the new place left as the last copy wrote it: a plain copy.
  await s.undo();
  s.save(OLD, file(3, 5000));
  const third = (await s.finish()).result;

  assert.equal(third.act, 'copy');
  assert.equal(third.replaced, undefined);
  assert.deepEqual(read(s.api, NEW).claudeAiOauth, file(3, 5000).claudeAiOauth);
});

test('verify: the new place must hold a sign-in at least as new as the one planned (M12)', async() => {
  const s = site();
  const { entry } = await s.finish();
  const item = entry.report.report.items[0];

  assert.deepEqual(await MIGRATE_P3_LOGIN.verify(item, s.deps()), { ok: true });
  s.save(NEW, file(4, 900));
  assert.equal((await MIGRATE_P3_LOGIN.verify(item, s.deps())).ok, false);
  s.api.objects.delete(NEW);
  assert.equal((await MIGRATE_P3_LOGIN.verify(item, s.deps())).ok, false);
});

test('a copy that does not read back as written fails: a write that never landed, or one without its record', async() => {
  for (const [old, lose] of [[null, () => null], [file(0, 1000), () => null], [file(0, 1000), (body) => ({ ...body, metadata: { ...body.metadata, annotations: {} } })]]) {
    const s = site({ old });
    const deps = () => ({
      ...s.deps(),
      k8s: (path, init) => {
        if (init?.method === 'POST') {
          const kept = lose(JSON.parse(init.body));

          return kept ? s.api.k8s(path, { ...init, body: JSON.stringify(kept) }) : Promise.resolve({});
        }

        return s.api.k8s(path, init);
      },
    });
    const item = (await MIGRATE_P3_LOGIN.plan(deps())).items[0];
    const result = await MIGRATE_P3_LOGIN.apply(item, deps());

    assert.equal(result.state, 'failed');
    assert.match(result.why, /did not read back/);
  }
});

test('the adopted person changed since the plan: refused, and nothing is written', async() => {
  const s = site();
  const item = (await MIGRATE_P3_LOGIN.plan(s.deps())).items[0];
  const other = { ...await s.deps().adopted(), userId: 'u-zzzz9', owner: personIdCanonical('u-zzzz9') };
  const result = await MIGRATE_P3_LOGIN.apply(item, { ...s.deps(), adopted: async() => other });

  assert.equal(result.state, 'failed');
  assert.match(result.why, /not the one planned/);
  assert.deepEqual(s.api.writes, []);
});

test('health: a line while the old place holds a sign-in newer than its copy, none for an older one or before Finish', async() => {
  const s = site();
  const drift = async() => MIGRATE_P3_LOGIN.drift((await s.runs.get(NAME)).body.report, s.deps());

  s.save(OLD, file(5, 9000));
  assert.deepEqual(await drift(), [], 'not applied: nothing to say');
  s.save(OLD, file(0, 1000));
  await s.finish();
  assert.deepEqual(await drift(), []);
  // The person signs in again in their own place with a shorter-lived sign-in: the old place has not changed since
  // the copy, so there is nothing to plan.
  s.save(NEW, file(9, 10));
  assert.deepEqual(await drift(), []);
  s.save(NEW, file(0, 1000));
  // Phase 2's daemon writes an older sign-in there: the copy is newer, nothing to plan.
  s.save(OLD, file(6, 800));
  assert.deepEqual(await drift(), []);
  // It writes a newer one: plan again.
  s.save(OLD, file(5, 9000));
  assert.deepEqual(await drift(), [MIGRATE_P3_LOGIN_DRIFT]);
  // The pod's own place catches up first: nothing to say.
  s.save(NEW, file(8, 9500));
  assert.deepEqual(await drift(), []);
  // Finish again copies it and the line goes.
  s.save(NEW, file(8, 100));
  assert.equal((await s.finish()).result.act, 'replaced');
  assert.deepEqual(await drift(), []);
});
