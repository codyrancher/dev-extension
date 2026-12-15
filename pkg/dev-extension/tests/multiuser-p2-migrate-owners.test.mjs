// Multi-user phase 2's `owners` migration (P2.3, M9; designs/multi-user/phase2-plan.md 2.6 and 2.8), through phase
// 1's runner as dev-api runs it: whose each record becomes, that the report names no owner, that apply twice writes
// nothing and restore takes off only what apply added, and that the conversation rows' owners, written by the lease
// holder, survive a listing fold that read the document before them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateP1For } from '../dev-api/migrate-p1.mjs';
import { MIGRATE_P2_REGISTRY } from '../dev-api/migrate-p2.mjs';
import {
  MIGRATE_P2_OWNERS, MIGRATE_P2_OWNERS_CLUSTER_WIDE, migrateP2OwnersWant, migrateP2OwnersUnowned,
} from '../dev-api/migrate-p2-owners.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const A = 'local---u-a';
const B = 'local---u-b';
const C = 'local---u-c';
const LEGACY_C = 'github---123';

/**
 * A Rancher with every rule in it: A's workspace (owned), an unowned workspace, A's share, the two cluster-wide
 * Installations, a workspace whose owner is C's legacy name; conversation rows in each; an Assistant message.
 * `adopted` is whom person-adopt adopted ('' before it). Each kind writes into `world` and counts its writes.
 */
function rig({ adopted = B } = {}) {
  const world = {
    instances: [
      { ref: 'u1', name: 'lte-a', owner: A },
      { ref: 'u2', name: 'lte-b', owner: '' },
      { ref: 'u3', name: 'preview-lte-a', owner: '', workspace: 'lte-a' },
      { ref: 'u4', name: 'rancher-master', owner: '' },
      { ref: 'u5', name: 'lte-live', owner: '' },
      { ref: 'u6', name: 'lte-c', owner: LEGACY_C },
    ],
    rows: [
      { ref: 'p-lte-a-1', owner: '', workspace: 'lte-a' },
      { ref: 'agent-1', owner: '', drawer: true },
      { ref: 'p-lte-c-1', owner: '', workspace: 'lte-c' },
    ],
    assistant: [{ ref: 'm:one', owner: '' }],
    was:       {},
    writes:    0,
    adopted,
  };
  // A record keeps the name a stamp replaced beside it (`was`), as dev-api's kinds do.
  const single = (kind, list) => ({
    kind,
    list:  async() => list().map((r) => ({ ...r, was: world.was[r.ref] || '' })),
    read:  async(ref) => {
      const r = list().find((one) => one.ref === ref);

      return r ? { ...r, was: world.was[r.ref] || '' } : null;
    },
    write: async(changes) => {
      for (const c of changes) {
        Object.assign(list().find((r) => r.ref === c.ref), { owner: c.owner });
        world.was[c.ref] = c.was;
        world.writes++;
      }
    },
    unwrite: async(refs, was) => {
      for (const ref of refs) {
        list().find((r) => r.ref === ref).owner = was[ref];
        delete world.was[ref];
        world.writes++;
      }
    },
  });
  const batch = (kind, list) => ({ ...single(kind, list), batch: true, read: undefined });
  const canonical = (owner) => ({ [A]: A, [B]: B, [C]: C, [LEGACY_C]: C }[owner] || '');
  const workspaces = () => new Map(world.instances.filter((i) => !i.workspace).map((i) => [i.name, i.owner]));
  const deps = () => ({
    hash:           sha,
    canonical,
    adopted:        async() => world.adopted,
    workspaceOwner: (name) => workspaces().get(name) || '',
    kinds:          [single('appinstances', () => world.instances), batch('conversations', () => world.rows), batch('assistant', () => world.assistant)],
  });
  const kept = {};
  const runner = migrateP1For({
    migrations: [{ ...MIGRATE_P2_OWNERS, deps }],
    extra:      MIGRATE_P2_REGISTRY,
    read:       async() => ({ ...kept }),
    write:      async(name, value) => {
      kept[name] = JSON.stringify(value);
    },
    hash: sha,
  });
  const ownerOf = (list, ref) => list.find((r) => r.ref === ref).owner;

  return {
    world, runner, deps, ownerOf,
  };
}

async function planApply(r) {
  const planned = await r.runner.plan('owners');

  assert.equal(planned.status, 200);
  const applied = await r.runner.apply('owners', { hash: planned.body.hash });

  await r.runner.idle();

  return { planned: planned.body, applied };
}

test('each kind gets its owner by the rules: the workspace\'s, the adopted person\'s, the canonical name', async() => {
  const r = rig();
  const { planned } = await planApply(r);
  const { world, ownerOf } = r;

  // An unowned workspace is the adopted person's; a share is its workspace's; a legacy name becomes canonical.
  assert.equal(ownerOf(world.instances, 'u2'), B);
  assert.equal(ownerOf(world.instances, 'u3'), A);
  assert.equal(ownerOf(world.instances, 'u6'), C);
  assert.equal(ownerOf(world.instances, 'u1'), A, 'already canonical: not listed, not written');
  assert.ok(!planned.report.items.some((i) => i.ref === 'u1'));
  // A workspace's row is its workspace's owner's, never the adopted person's; a drawer row is the adopted person's.
  assert.equal(ownerOf(world.rows, 'p-lte-a-1'), A);
  assert.equal(ownerOf(world.rows, 'agent-1'), B);
  assert.equal(ownerOf(world.rows, 'p-lte-c-1'), C, 'a workspace owner under a legacy name is given canonical');
  assert.equal(ownerOf(world.assistant, 'm:one'), B);
  // The rows are one item, written at once (through the lease holder in dev-api).
  assert.deepEqual(planned.report.items.filter((i) => i.kind === 'conversations').map((i) => i.rows.length), [3]);
  assert.deepEqual(MIGRATE_P2_OWNERS.count(planned.report), { appinstances: 3, conversations: 3, assistant: 1 });
});

test('rancher-master and lte-live are left alone, in the plan and in the unowned count', async() => {
  const r = rig();
  const { planned } = await planApply(r);

  assert.deepEqual(MIGRATE_P2_OWNERS_CLUSTER_WIDE, ['rancher-master', 'lte-live']);
  for (const ref of ['u4', 'u5']) {
    assert.ok(!planned.report.items.some((i) => i.ref === ref), ref);
    assert.equal(r.ownerOf(r.world.instances, ref), '');
  }
  assert.deepEqual(await migrateP2OwnersUnowned(r.deps().kinds), { appinstances: 0, conversations: 0, assistant: 0 });
});

test('the unowned count is each kind\'s records with no owner, and the owners migration takes it to zero', async() => {
  const r = rig();

  assert.deepEqual(await migrateP2OwnersUnowned(r.deps().kinds), { appinstances: 2, conversations: 3, assistant: 1 });
  await planApply(r);
  assert.deepEqual(await migrateP2OwnersUnowned(r.deps().kinds), { appinstances: 0, conversations: 0, assistant: 0 });
});

test('the report names records by uid, path or id, and owners only by hash', async() => {
  const r = rig();
  const { planned } = await planApply(r);
  const text = JSON.stringify(planned.report) + JSON.stringify((await r.runner.get('owners')).body.report.results);

  for (const name of [A, B, C, LEGACY_C, 'local---', 'github---']) {
    assert.ok(!text.includes(name), name);
  }
  const line = planned.report.items.find((i) => i.ref === 'u6');

  assert.equal(line.from, sha(LEGACY_C).slice(0, 16));
  assert.equal(line.to, sha(C).slice(0, 16));
  assert.equal(line.rule, 'canonical');
  // The adopted person's lines name nobody: Finish plans every entry before person-adopt has applied.
  assert.equal(planned.report.items.find((i) => i.ref === 'u2').to, '');
});

test('applying twice writes nothing the second time, and the entry is applied', async() => {
  const r = rig();
  const { planned } = await planApply(r);
  const writes = r.world.writes;
  const again = await r.runner.apply('owners', { hash: planned.hash });

  await r.runner.idle();
  assert.equal(again.body.started, 0);
  assert.equal(r.world.writes, writes);
  // A new plan finds nothing to do.
  const fresh = await r.runner.plan('owners');

  assert.deepEqual(fresh.body.report.items, []);
  const entry = (await r.runner.list()).find((m) => m.name === 'owners');

  assert.equal(entry.applied, true);
  assert.equal(entry.state, 'applied');
});

test('restore takes off only what apply added: a legacy name comes back, an added owner goes, a later change stays', async() => {
  const r = rig();
  const { planned } = await planApply(r);

  // Somebody gives the share to C after the migration: not the migration's to take back.
  r.world.instances.find((i) => i.ref === 'u3').owner = C;
  const back = await r.runner.restore('owners', { ids: planned.report.items.map((i) => i.id) });

  assert.equal(back.status, 202);
  await r.runner.idle();
  assert.equal(r.ownerOf(r.world.instances, 'u6'), LEGACY_C);
  assert.equal(r.ownerOf(r.world.instances, 'u2'), '');
  assert.equal(r.ownerOf(r.world.instances, 'u3'), C);
  assert.deepEqual(r.world.rows.map((row) => row.owner), ['', '', '']);
  assert.equal(r.ownerOf(r.world.assistant, 'm:one'), '');
  const entry = (await r.runner.list()).find((m) => m.name === 'owners');

  assert.equal(entry.applied, false);
  assert.equal(entry.state, 'restored');
});

test('before person-adopt, a line for the adopted person fails and says why; a workspace\'s line still applies', async() => {
  const r = rig({ adopted: '' });

  await planApply(r);
  const { body } = await r.runner.get('owners');

  assert.equal(body.report.results['appinstances:u2'].state, 'failed');
  assert.match(body.report.results['appinstances:u2'].why, /person-adopt/);
  assert.equal(body.report.results['appinstances:u6'].state, 'applied');
  assert.equal(r.ownerOf(r.world.instances, 'u6'), C);
  assert.equal(body.applied, false);
});

test('a record that changed since the plan is skipped (M2), and verify says when a record lost its owner (M12)', async() => {
  const r = rig();
  const planned = await r.runner.plan('owners');

  // Somebody already gave lte-c its canonical name; somebody else gave the unowned workspace to A.
  r.world.instances.find((i) => i.ref === 'u6').owner = C;
  r.world.instances.find((i) => i.ref === 'u2').owner = A;
  await r.runner.apply('owners', { hash: planned.body.hash });
  await r.runner.idle();
  const { body } = await r.runner.get('owners', { verify: true });

  assert.equal(body.report.results['appinstances:u6'].state, 'already', 'now canonical: nothing to do');
  assert.equal(body.report.results['appinstances:u2'].state, 'skipped', 'owned since the plan: not the migration\'s');
  assert.equal(r.ownerOf(r.world.instances, 'u2'), A);
  r.world.instances.find((i) => i.ref === 'u6').owner = LEGACY_C;
  r.world.instances.find((i) => i.ref === 'u3').owner = '';
  const checked = (await r.runner.get('owners', { verify: true })).body.verify;

  assert.equal(checked.ok, false);
  assert.equal(checked.items.find((i) => i.id === 'appinstances:u3').ok, false);
  assert.equal(checked.items.find((i) => i.id === 'appinstances:u6').ok, false);
  // A row whose workspace changed hands since the plan is skipped, never given the old owner.
  const fresh = rig();
  const plan2 = await fresh.runner.plan('owners');

  fresh.world.instances.find((i) => i.ref === 'u1').owner = C;
  await fresh.runner.apply('owners', { hash: plan2.body.hash });
  await fresh.runner.idle();
  assert.equal((await fresh.runner.get('owners')).body.report.results.conversations.state, 'skipped');
  assert.equal(fresh.ownerOf(fresh.world.rows, 'p-lte-a-1'), '');
});

test('the rules themselves', () => {
  const rule = { workspaceOwner: (n) => ({ ws: A }[n] || ''), canonical: (o) => ({ [LEGACY_C]: C, [A]: A }[o] || '') };

  assert.deepEqual(migrateP2OwnersWant({ owner: LEGACY_C }, rule), { owner: C, rule: 'canonical' });
  assert.equal(migrateP2OwnersWant({ owner: A }, rule), null);
  assert.equal(migrateP2OwnersWant({ owner: 'nobody---here' }, rule), null, 'a name that names nobody is left as it is');
  assert.deepEqual(migrateP2OwnersWant({ owner: '', workspace: 'ws' }, rule), { owner: A, rule: 'workspace' });
  assert.deepEqual(migrateP2OwnersWant({ owner: '', drawer: true }, rule), { owner: '', rule: 'agent' });
  assert.deepEqual(migrateP2OwnersWant({ owner: '', workspace: 'gone' }, rule), { owner: '', rule: 'adopted' });
});

/** One of server.mjs's functions, by name, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function line(prefix) {
  const at = server.indexOf(`\n${ prefix }`) + 1;

  assert.ok(at > 0, `server.mjs has no ${ prefix }`);

  return server.slice(at, server.indexOf('\n', at));
}

/**
 * The lease holder's conversation document as server.mjs keeps it: `memo`, conversationOwnersSet, the merge in
 * writeConversations. `fold(doc)` stands for absorb: it read the document before, and writes its own copy back.
 */
function holder(items) {
  const writes = [];
  const stubs = {
    writeDoc:            async(name, key, doc) => writes.push(JSON.parse(JSON.stringify(doc))),
    kickStatusTick:      () => {},
    hubPublish:          () => {},
    auto:                { holder: true },
    listingDocHeld:      true,
    failure:             (status, message) => Object.assign(new Error(message), { status }),
    CONVERSATIONS_DOC:   'dev-conversations',
    CONVERSATIONS_KEY:   'conversations.json',
    CONVERSATION_LABELS: {},
  };
  const code = [
    `let memo = { at: 0, doc: ${ JSON.stringify({ items }) } };`,
    'async function conversationDoc() { return memo.doc; }',
    line('const CONVERSATION_OWNERS_HOLD_MS'), line('const conversationOwnersWaiting'),
    slice('conversationOwnersMerge'), slice('conversationOwned'), slice('conversationOwnersSet'), slice('writeConversations'),
    'return { conversationOwnersSet, writeConversations, doc: () => memo.doc };',
  ].join('\n');
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return { ...new Function(...keys, code)(...keys.map((k) => stubs[k])), writes };
}

test('rows owned through the lease holder stay owned after a fold that read the document before them (pm S2)', async() => {
  const h = holder({ 'p-lte-a-1': { id: 'p-lte-a-1', state: 'idle', workspace: 'lte-a' }, 'agent-1': { id: 'agent-1', state: 'idle', workspace: '' } });
  const before = h.doc();

  await h.conversationOwnersSet({ 'p-lte-a-1': A, 'agent-1': B, 'p-new-1': A });
  assert.deepEqual(Object.values(h.doc().items).map((r) => r.owner), [A, B]);
  // The fold that started before the stamp writes back what it read, plus a row it has just seen.
  await h.writeConversations({ ...before, items: { ...before.items, 'p-new-1': { id: 'p-new-1', state: 'idle', workspace: 'lte-a' } } }, true);
  assert.deepEqual(Object.fromEntries(Object.values(h.doc().items).map((r) => [r.id, r.owner])), { 'p-lte-a-1': A, 'agent-1': B, 'p-new-1': A });
  assert.deepEqual(h.writes.at(-1).items['agent-1'].owner, B, 'and the ConfigMap has them');
  // Restore through the same road: '' takes a stamp off.
  await h.conversationOwnersSet({ 'agent-1': '' });
  assert.ok(!('owner' in h.doc().items['agent-1']));
});

test('dev-api hands the migration its kinds: rows through the lease holder, labels with written-by, the artifacts\' documents', () => {
  const deps = slice('ownersMigrationDeps');

  for (const kind of ['appinstances', 'automations', 'conversations', 'assistant', 'changelog', 'dependabot', 'triage', 'reviews']) {
    assert.ok(deps.includes(`'${ kind }'`), kind);
  }
  assert.match(deps, /write: {3}\(changes\) => conversationOwnersSet\(/);
  assert.match(slice('ownersLabelKind'), /'dev\.rancher\.io\/written-by': MIGRATE_P2_OWNERS_BY/);
  assert.match(slice('ownersEntryKind'), /writtenBy: MIGRATE_P2_OWNERS_BY/);
  assert.match(server, /\{ \.\.\.MIGRATE_P2_OWNERS, deps: ownersMigrationDeps \}/);
});
