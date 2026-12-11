// Multi-user phase 2, P2.9 (designs/multi-user/phase2-plan.md, P2.9; decision 8): automations per person. server.mjs's
// own automations section, sliced out as it ships and run over temp folders standing for the node's: `auto` is the
// acting person's (their events, state, Team and runs in their record's `automations` folder), the definitions are
// the acting person's namespace's, an owner-named route is refused to anyone else, a run for someone whose agent this
// is not is recorded as not run, and the skills repository mirrors the adopted person's definitions alone.
//
// Proofs: no test here makes an HTTP request. The guard's rule is run on the caller caller-class.mjs would classify,
// and the rest inside people.run, as the loops and the owner-named routes run, so there is no x-dev-proof to carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { personScopeFor, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { personIdOf } from '../person-id.mjs';
import { routeGuardFind, routeGuardParse, routeGuardRule } from '../dev-api/route-guard.mjs';
import { objectOwnerFor } from '../dev-api/object-owner.mjs';
import {
  AUTOMATION_BURST, SCRIPT_TIMEOUT_S, SCRIPT_TIMEOUT_MAX_S, actionOf, evaluateEvent,
} from '../dev-api/automation-rules.mjs';
import { MIGRATE_P2_OWNERS, MIGRATE_P2_OWNERS_BY, migrateP2OwnersUnowned } from '../dev-api/migrate-p2-owners.mjs';
import { serverPods } from './server-pods-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const A = 'local---u-a';
const C = 'local---u-c';
const NODE = '/var/lib/rancher';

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

/** A top-level statement that spans lines, from `head` to its closing `});`. */
function statement(head) {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf('\n});\n', start) + 4);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** A (adopted in place: `.automations`, definitions moved to dev-u-u-a, the namespace of user u-a) and C (their home; definitions moved too). */
const recordA = {
  v: 1, userId: 'u-a', owner: A, paths: { automations: `${ NODE }/dev-workspaces/.automations`, artifacts: `${ NODE }/dev-workspaces/.artifacts` }, agentPod: PERSON_SCOPE_AGENT_POD, moved: ['automations'], state: 'active', adoptedBy: 'person-adopt',
};
const recordC = {
  v: 1, userId: 'u-c', owner: C, paths: { automations: `${ NODE }/users/u-c/automations`, artifacts: `${ NODE }/users/u-c/artifacts` }, agentPod: '', moved: ['automations'], state: 'active', adoptedBy: '',
};
const def = (name, extra = {}) => ({
  name, triggers: [{ type: 'event', event: { source: 'github', names: ['pr.review-requested'] } }], action: 'script', script: 'echo "$TEAM"', ...extra,
});
const cm = (namespace, d) => ({ metadata: { name: `x-${ d.name }`, namespace }, data: { 'agent.json': JSON.stringify(d) } });

/** server.mjs's automations over a temp node, with A's and C's definitions in their own namespaces. */
function rig({ records = [recordA, recordC], defs = [cm('dev-u-u-a', def('review-mine')), cm('dev-u-u-c', def('review-mine'))] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-auto-'));
  const workspaces = path.join(root, 'dev-workspaces');
  const users = path.join(root, 'dev-users');
  const callerRequest = new AsyncLocalStorage();
  const people = personScopeFor({
    storage: new AsyncLocalStorage(),
    detach:  (fn) => callerRequest.run(undefined, fn),
    records: async() => records,
    legacy:  { paths: { automations: `${ NODE }/dev-workspaces/.automations` } },
    mounts:  { workspaces, users, nodeWorkspaces: `${ NODE }/dev-workspaces` },
  });
  const said = {
    pods: 0, own: [], env: [], credentials: [],
  };
  const AUTO_DIR = path.join(workspaces, '.automations');
  // Since multi-user P3.4 a run goes to its person's own pod (autoPodFor), the adopted person's to the adopted pod: by
  // the shipped routing, whose `partsPerson` the rig's own (sliced below, over `people`) replaces.
  const pods = serverPods();
  const fns = built({
    ...pods.stubs,
    // Each person's own pod, running: the run is made there.
    agentPodOf:          async(person) => {
      said.own.push(person.owner);

      return { metadata: { namespace: `dev-u-${ person.userId }`, name: 'agent-0' } };
    },
    personPodApply:      async() => {
      throw new Error('the rig\'s pods are running already');
    },
    AUTO_DIR,
    AUTO_DIR_IN_AGENT:   '/workspaces/.automations',
    AUTO_EVENTS_KEEP:    2000,
    AUTO_RUNS_KEEP:      100,
    RUN_ID_RE:           /^r[0-9a-z]{10,24}$/,
    AUTOMATION_RE:       /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/,
    AUTOMATION_BURST,
    SCRIPT_TIMEOUT_S,
    SCRIPT_TIMEOUT_MAX_S,
    NAMESPACE:           'dev-system',
    PORT:                8080,
    AGENT_CONTAINER:     'agent',
    PERSON_SCOPE_AGENT_POD,
    actionOf,
    evaluateEvent,
    conditionChecker:    () => () => true,
    withoutReviewAction: (d) => d,
    kube:                { list: () => defs, version: () => 1 },
    k8s:                 async() => ({ items: defs }),
    workspaceDirs:       () => [],
    workspaceForItem:    () => '',
    assistantFromEvents: () => {},
    assistantRunMoved:   () => {},
    agentPod:            async() => {
      said.pods++;

      return { metadata: { namespace: 'dev-agents', name: 'agent-0' } };
    },
    podExec:             async() => 'STARTED',
    // The person's credential, asked for by user id before any run (multiuser-p2-run-credential.test.mjs has the rest).
    autoCredential:      async(pod, userId) => {
      said.credentials.push(userId);

      return '';
    },
    wsPersonId:          async() => '',
    envFile:             (vars) => {
      said.env.push(vars);

      return '';
    },
    scriptWrapper:       () => '',
    chownTree:           () => {},
    personIdOf,
    personUnsaved:       async() => Object.assign(new Error('Workbench\'s update isn\'t finished, so this can\'t be saved for you yet.'), { status: 409 }),
    failure:             (status, message) => Object.assign(new Error(message), { status }),
    callerRequest,
    people,
    fs,
    path,
    crypto,
    process:             { pid: 7 },
    MIGRATE_P2_OWNERS_BY,
    reviewStore:         () => path.join(workspaces, '.artifacts'),
    readStoreDoc:        (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null),
    writeStoreDoc:       (file, doc) => fs.writeFileSync(file, JSON.stringify(doc)),
  }, [
    pods.code, line('const AGENT_PREFIX = '), line('const AUTO_POD_WAIT_MS = '), slice('autoDirInPod'), slice('autoPodFor'),
    slice('partsPerson'), line('const partsOwner = '), slice('partsAt'), slice('personOwns'), slice('agentIsTheirs'),
    line('const AUTO_SHARED = '), line('const autoPeople = '), slice('autoOf'), statement('const auto = new Proxy('), slice('autoAdopted'), slice('autoTakes'),
    line('const AUTO_SKIPPED = '), line('const AUTO_NOT_THEIRS = '), line('const autoPath = '), slice('freshAutoState'), slice('autoReadJson'), slice('autoWriteJson'), slice('autoDiskMark'),
    slice('autoLoad'), slice('autoFresh'), slice('autoSaveState'), slice('autoAppend'), line('const autoMuted = '), slice('automationDefs'),
    slice('autoRuns'), slice('autoSaveRuns'), slice('updateAutoRun'), slice('eventBrief'), slice('newAutoRun'), slice('startAutoRun'),
    slice('recordAutoEvents'), slice('requestAutoRun'), slice('autoAs'), slice('ownersDropped'), slice('ownersEntryKind'), slice('ownersRunsKind'),
    slice('ownersFileKind'),
  ].join('\n'), ['auto', 'autoFresh', 'autoSaveState', 'automationDefs', 'recordAutoEvents', 'requestAutoRun', 'autoRuns', 'autoAs', 'autoOf', 'ownersRunsKind', 'ownersFileKind']);
  const as = (person, fn) => people.run(person, async() => {
    fns.autoFresh();

    return fn();
  });

  return {
    ...fns, people, said, as, workspaces, users, settle: () => new Promise((resolve) => setTimeout(resolve, 20)),
  };
}

/** A GitHub event the poll would record: a review asked of the person. */
const asked = (id) => ({
  id, source: 'github', name: 'pr.review-requested', at: '2026-12-10T10:00:00Z', subject: 'o/r#7', title: 'Fix', url: '', workspace: '', payload: { kind: 'pr', repo: 'o/r', number: 7 },
});

test('two people\'s definitions, events and Team are each their own, each in their own place', async() => {
  const r = rig({ defs: [cm('dev-u-u-a', def('review-mine')), cm('dev-u-u-c', def('triage-mine')), cm('dev-system', def('old-copy'))] });

  assert.deepEqual((await r.as(recordA, () => r.automationDefs())).map((d) => d.name), ['review-mine']);
  assert.deepEqual((await r.as(recordC, () => r.automationDefs())).map((d) => d.name), ['triage-mine'], 'dev-system\'s kept copy is nobody\'s now');
  await r.as(recordA, () => r.recordAutoEvents([asked('gh-000000000001')]));
  // C's first, one no automation of theirs listens to, before anything else of theirs is saved: a home's folder is made
  // as it is first used, since the log is only appended to.
  await r.as(recordC, () => r.recordAutoEvents([{ ...asked('gh-000000000009'), name: 'issue.opened' }]));
  await r.as(recordC, () => {
    r.auto.state.team = ['carol'];
    r.autoSaveState();
  });
  assert.deepEqual(await r.as(recordA, () => r.auto.events.map((e) => e.id)), ['gh-000000000001']);
  assert.deepEqual(await r.as(recordC, () => r.auto.events.map((e) => e.id)), ['gh-000000000009']);
  assert.deepEqual(await r.as(recordA, () => r.auto.state.team), []);
  assert.ok(fs.existsSync(path.join(r.workspaces, '.automations', 'events.jsonl')), 'A\'s where they always were');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.users, 'u-c', 'automations', 'state.json'), 'utf8')).team, ['carol'], 'C\'s in C\'s home');
  // Nobody's (a loop with no person) is phase 1's place, which is A's.
  assert.equal(await r.people.run(null, () => r.autoOf().dir), path.join(r.workspaces, '.automations'));
  // The lease is this process's, whoever asks.
  await r.people.run(null, () => {
    r.auto.holder = true;
  });
  assert.equal(await r.as(recordC, () => r.auto.holder), true);
});

test('an event on A\'s poll runs only A\'s automations, and with A\'s Team; C\'s Team is C\'s', async() => {
  const r = rig();

  await r.as(recordA, () => {
    r.auto.state.team = ['alice'];
    r.autoSaveState();
  });
  await r.as(recordC, () => {
    r.auto.state.team = ['carol'];
    r.autoSaveState();
  });
  await r.as(recordA, () => r.recordAutoEvents([asked('gh-000000000002')]));
  await r.settle();
  assert.equal((await r.as(recordA, () => r.autoRuns('review-mine'))).length, 1);
  assert.deepEqual(await r.as(recordC, () => r.autoRuns('review-mine')), [], 'C\'s automation of the same name saw nothing');
  assert.deepEqual(r.said.env.map((e) => e.TEAM), ['alice']);
  assert.deepEqual(r.said.credentials, ['u-a'], 'run with A\'s Rancher credential');
});

test('multi-user P3.4: a run of someone else\'s is made in their own pod, never the adopted one; the adopted person\'s in the adopted pod', async() => {
  const r = rig();
  const { run } = await r.as(recordC, () => r.requestAutoRun('review-mine'));

  await r.settle();
  const [kept] = await r.as(recordC, () => r.autoRuns('review-mine'));

  assert.equal(kept.id, run.id);
  // Phase 2 skipped it (multiuser-p2-agent-own has the skip, now for someone with no record): phase 3 runs it.
  assert.notEqual(kept.state, 'skipped');
  assert.deepEqual(r.said.own, [C], 'in C\'s own pod');
  assert.equal(r.said.pods, 0, 'nothing reaches the adopted pod');
  assert.deepEqual(r.said.credentials, ['u-c'], 'with C\'s credential');
  // A's runs, from the same route as A.
  await r.as(recordA, () => r.requestAutoRun('review-mine'));
  await r.settle();
  assert.equal(r.said.pods, 1);
  assert.deepEqual(r.said.own, [C]);
});

test('an owner-named route: only that owner passes the guard, even past an administrator; it runs as them; no record is 409', async() => {
  const start = server.indexOf("  ['PUT', /^\\/automations\\/([a-z0-9][a-z0-9.-]{0,200})");
  const end = server.indexOf("}), 'p:auto1'],", start) + "}), 'p:auto1'],".length;

  assert.ok(start > 0 && end > start);
  const r = rig({ records: [recordA] });
  const saved = [];
  const automationWrites = { save: async(name, body, req, { scope }) => saved.push([name, scope.owner]), remove: async(name, { scope }) => saved.push([`-${ name }`, scope.owner]) };
  // eslint-disable-next-line no-new-func
  const table = new Function('autoAs', 'automationWrites', 'requestAutoRun', 'dropAutoRuns', `return [${ server.slice(start, end) }];`)(r.autoAs, automationWrites, r.requestAutoRun, (name) => saved.push([`runs-${ name }`, r.autoOf().dir]));
  const of = objectOwnerFor({ instance: async() => null });
  const callerC = { class: 'person', names: [C], admin: true };
  const callerA = { class: 'person', names: [A], admin: false };
  const calls = [['PUT', `/automations/${ A }/review-mine`], ['DELETE', `/automations/${ A }/review-mine`], ['POST', `/automations/${ A }/review-mine/run`], ['DELETE', `/automations/${ A }/review-mine/runs`]];

  assert.equal(table.length, calls.length);
  for (const [method, p] of calls) {
    const found = routeGuardFind([table], method, p);

    assert.equal(found?.cls, 'p:auto1', `${ method } ${ p }`);
    const object = { ...(await of('auto', found.match[1])), ownerUser: 'u-a' };

    assert.equal(routeGuardRule(callerC, routeGuardParse(found.cls), object).status, 403, `C on A's: ${ method } ${ p }`);
    assert.equal(routeGuardRule(callerA, routeGuardParse(found.cls), object).pass, true, `A on A's: ${ method } ${ p }`);
    await table.find(([verb, re]) => verb === method && re.test(p))[2](found.match, new URL(`http://d${ p }`), {}, {});
  }
  await r.settle();
  assert.deepEqual(saved, [['review-mine', A], ['-review-mine', A], ['runs-review-mine', path.join(r.workspaces, '.automations')]]);
  assert.equal(r.said.pods, 1, 'the run was A\'s, in A\'s agent pod');
  await assert.rejects(r.autoAs(C, () => 'written'), (e) => e.status === 409, 'C has no record: dev-system is everyone\'s');
});

test('server.mjs: the skills repository mirrors the adopted person\'s definitions alone, as them; commits are theirs alone', async() => {
  const calls = [];
  let reads = 0;
  const people = {
    people: async() => [recordC, recordA],
    run:    async(person, fn) => {
      calls.push(['as', person?.owner || '']);

      return fn();
    },
    scope: (person) => ({ owner: person?.owner || '', person }),
  };
  const { syncAutomationsFromRepo } = built({
    // main moves on every read, so each sync is one that would mirror.
    aiSkillsFiles:          async() => ({ sha: `abc${ ++reads }`, automations: { hasDir: true, defs: [def('from-repo')] } }),
    automationDefs:         async() => [def('held')],
    automationRepoMirror:   async(args) => {
      calls.push(['mirror', args.scope.owner, args.held.map((d) => d.name)]);

      return { upsert: [], remove: [] };
    },
    automationWrites:       {},
    people,
    autoAdopted:            (person) => !person || !!person.legacy || person.adoptedBy === 'person-adopt',
    hubPublish:             () => {},
    aiSkillsRepo:           () => 'o/skills',
    console,
  }, `let lastSyncedAutomationsSha = '';\n${ slice('syncAutomationsFromRepo') }`, ['syncAutomationsFromRepo']);

  await syncAutomationsFromRepo();
  assert.deepEqual(calls, [['as', A], ['mirror', A, ['held']]]);
  // The records unread: nothing is mirrored as nobody, which would be dev-system's kept copies.
  calls.length = 0;
  people.people = async() => null;
  await syncAutomationsFromRepo();
  assert.deepEqual(calls, []);
  assert.match(server, /commitSave: {3}\(name, def, who, scope\) => \(autoAdopted\(scope\?\.person\) \? commitAutomationChange\(\{ name, def \}\) : null\),/);
  assert.match(server, /commitRemove: \(name, scope\) => \(autoAdopted\(scope\?\.person\) \? commitAutomationChange\(\{ name, remove: true \}\) : null\),/);
});

test('server.mjs: the loops run for each person, workspace events go to whoever\'s workspace it is, and the writes are the caller\'s own', () => {
  assert.match(server, /setInterval\(\(\) => autoRound\(\)\.catch\(/);
  assert.match(server, /setTimeout\(\(\) => autoRound\(\)\.catch\(\(\) => \{\}\), 8_000\);/);
  assert.match(slice('autoRecordEach'), /recordAutoEvents\(events\.filter\(\(e\) => autoTakes\(workspaceOwnerOf\(e\.workspace\)\)\)\.map\(\(e\) => \(\{ \.\.\.e \}\)\)\)/);
  assert.match(slice('autoStagesMoved'), /return people\.run\(null, async\(\) => \{/);
  assert.match(slice('workspaceCostTick'), /await autoRecordEach\(events\);/);
  // Since P3.9 every person's resource triggers watch for them (resourceWatchOf; multiuser-p3-pod-person.test.mjs).
  assert.doesNotMatch(slice('resourceTick'), /autoAdopted/);
  assert.match(slice('holderTook'), /autoPeople\.clear\(\);\n\s+autoLoad\(\);/);
  assert.match(server, /kube\.add\('agentDefs', \{ path: '\/api\/v1\/configmaps',/);
  for (const route of ['mutes', 'team']) {
    assert.match(server, new RegExp(`\\['PUT', /\\^\\\\/automations\\\\/${ route }\\$/, async\\(m, url, body, req\\) => \\{\\n(\\s+//[^\\n]*\\n)*\\s+await personHere\\(req\\);`), route);
  }
});

test('which person takes a workspace\'s events: its owner; one nobody owns, the adopted person; R2 has no legacy person', () => {
  const { autoTakes, autoAdopted } = built({ partsPerson: () => null, personIdOf }, [slice('personOwns'), slice('autoAdopted'), slice('autoTakes')].join('\n'), ['autoTakes', 'autoAdopted']);
  // A record marked as R1's legacy one is just another person's in R2 (P2.15): it takes only its own.
  const legacy = { owner: A, legacy: true };

  // Whose automations are phase 1's (resource triggers, the skills repository's commits): the adopted person's, and a
  // loop's that runs for nobody.
  assert.deepEqual([legacy, recordA, recordC, null].map(autoAdopted), [false, true, false, true]);

  assert.equal(autoTakes(C, recordA), false);
  assert.equal(autoTakes(C, recordC), true);
  assert.equal(autoTakes('', recordA), true);
  assert.equal(autoTakes('', recordC), false);
  assert.equal(autoTakes(C, legacy), false);
  assert.equal(autoTakes(C, null), true, 'nobody\'s loop takes everything, as phase 1 did');
});

test('automation runs have owners (I1): a new one is its person\'s; Finish gives older ones the adopted person, and Undo takes off only that', async() => {
  const r = rig();
  const file = path.join(r.workspaces, '.automations', 'runs', 'review-mine.json');
  const owners = () => JSON.parse(fs.readFileSync(file, 'utf8')).map((run) => [run.owner, run.writtenBy]);

  // Two runs from before this release in the old folder, which is A's: nobody's.
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify([{ id: 'r00000000000a', automation: 'review-mine' }, { id: 'r00000000000b', automation: 'review-mine', owner: '' }]));
  // A new run names its person, in that person's own folder.
  await r.as(recordA, () => r.requestAutoRun('review-mine'));
  await r.as(recordC, () => r.requestAutoRun('review-mine'));
  await r.settle();
  assert.deepEqual(owners(), [[undefined, undefined], ['', undefined], [A, undefined]]);
  assert.deepEqual((await r.as(recordC, () => r.autoRuns('review-mine'))).map((run) => run.owner), [C]);

  // Finish's owners step: the two older ones become the adopted person's, written by the migration.
  const kind = r.ownersRunsKind();
  const deps = {
    kinds: [kind], hash: (text) => crypto.createHash('sha256').update(text).digest('hex'), canonical: (o) => o, adopted: async() => A, workspaceOwner: () => '',
  };
  const plan = await MIGRATE_P2_OWNERS.plan(deps);

  assert.deepEqual(plan.items.map((item) => [item.kind, item.rows.map((row) => [row.ref, row.rule])]), [
    ['runs', [['runs/review-mine.json#r00000000000a', 'adopted'], ['runs/review-mine.json#r00000000000b', 'adopted']]],
  ]);
  const applied = await MIGRATE_P2_OWNERS.apply(plan.items[0], deps);

  assert.equal(applied.state, 'applied');
  assert.deepEqual(owners(), [[A, MIGRATE_P2_OWNERS_BY], [A, MIGRATE_P2_OWNERS_BY], [A, undefined]]);
  assert.deepEqual(await migrateP2OwnersUnowned([kind]), { runs: 0 });
  assert.deepEqual(await MIGRATE_P2_OWNERS.verify(plan.items[0], deps), { ok: true });

  // A run made after Finish keeps its owner through Undo, as does the one that named A itself.
  await r.as(recordA, () => r.requestAutoRun('review-mine'));
  await r.settle();
  assert.equal((await MIGRATE_P2_OWNERS.restore(plan.items[0], deps, applied)).state, 'restored');
  assert.deepEqual(owners(), [[undefined, undefined], [undefined, undefined], [A, undefined], [A, undefined]]);
  assert.deepEqual(await migrateP2OwnersUnowned([kind]), { runs: 2 });
});

test('server.mjs: the owners step has the runs kind beside 2.6\'s others', () => {
  assert.match(slice('ownersMigrationDeps'), /\n {6}ownersRunsKind\(\),\n {4}\],/);
  assert.match(slice('newAutoRun'), /\n {4}owner: {8}partsOwner\(\),\n/);
  // A conversation row gets back the name it had, through the lease holder, as its stamp went on.
  assert.match(slice('ownersMigrationDeps'), /unwrite: \(refs, was\) => conversationOwnersSet\(Object\.fromEntries\(refs\.map\(\(ref\) => \[ref, was\?\.\[ref\] \|\| ''\]\)\)\),/);
});

test('Undo puts back exactly what was there (M7): a run, a document and an object that had a legacy name get it back, one that had none loses the stamp; one an older build stamped keeps its owner', async() => {
  const r = rig();
  const LEGACY = 'github---123';
  const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
  const runs = path.join(r.workspaces, '.automations', 'runs', 'review-mine.json');
  const doc = path.join(r.workspaces, '.artifacts', 'pr-7', 'review', 'run.json');
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const objects = new Map();
  const { ownersLabelKind } = built({
    MIGRATE_P2_OWNERS_BY,
    // A merge patch: null takes a key off.
    k8s:                  async(at, { body }) => {
      const o = objects.get(at);

      for (const [field, patch] of Object.entries(JSON.parse(body).metadata)) {
        o.metadata[field] = Object.fromEntries(Object.entries({ ...o.metadata[field], ...patch }).filter(([, v]) => v !== null));
      }
    },
  }, slice('ownersLabelKind'), ['ownersLabelKind']);
  const before = () => {
    fs.mkdirSync(path.dirname(runs), { recursive: true });
    fs.mkdirSync(path.dirname(doc), { recursive: true });
    fs.writeFileSync(runs, JSON.stringify([{ id: 'r00000000000a', owner: LEGACY }, { id: 'r00000000000b' }]));
    fs.writeFileSync(doc, JSON.stringify({ owner: LEGACY, state: 'done' }));
    objects.set('/defs/old', { metadata: { uid: 'u1', name: 'old', labels: { 'dev.rancher.io/owner': LEGACY } } });
  };
  const deps = {
    kinds:          [r.ownersRunsKind(), r.ownersFileKind('reviews', () => ['pr-7/review/run.json']), ownersLabelKind('automations', async() => [...objects.values()], () => '/defs/old')],
    hash:           sha,
    canonical:      (o) => ({ [LEGACY]: A }[o] || o),
    adopted:        async() => A,
    workspaceOwner: () => '',
  };
  const finish = async() => {
    const plan = await MIGRATE_P2_OWNERS.plan(deps);
    const results = [];

    for (const item of plan.items) {
      results.push(await MIGRATE_P2_OWNERS.apply(item, deps));
    }

    return { items: plan.items, results };
  };
  const undo = async({ items, results }) => {
    const out = [];

    for (const [i, item] of items.entries()) {
      out.push(await MIGRATE_P2_OWNERS.restore(item, deps, results[i]));
    }

    return out.map((x) => [x.state, x.stayed]);
  };

  before();
  const done = await finish();

  assert.deepEqual(done.items.map((i) => [i.kind, (i.rows || [i]).map((line) => line.rule)]), [['runs', ['canonical', 'adopted']], ['reviews', ['canonical']], ['automations', ['canonical']]]);
  // The name a stamp replaced is kept beside it on the record, never in the report.
  assert.deepEqual(read(runs).map((run) => [run.owner, run.writtenBy, run.ownerWas]), [[A, MIGRATE_P2_OWNERS_BY, LEGACY], [A, MIGRATE_P2_OWNERS_BY, undefined]]);
  assert.equal(read(doc).ownerWas, LEGACY);
  assert.ok(!JSON.stringify(done).includes(LEGACY));
  assert.deepEqual(await undo(done), [['restored', undefined], ['restored', undefined], ['restored', undefined]]);
  assert.deepEqual(read(runs), [{ id: 'r00000000000a', owner: LEGACY }, { id: 'r00000000000b' }]);
  assert.deepEqual(read(doc), { owner: LEGACY, state: 'done' });
  assert.deepEqual(objects.get('/defs/old').metadata, { uid: 'u1', name: 'old', labels: { 'dev.rancher.io/owner': LEGACY }, annotations: {} });

  // Stamps an older build wrote, which kept no name beside them on a run or a document: what had a name keeps what
  // apply wrote; the stamp where there was none still comes off. (The objects' `owner-was` is older than that.)
  before();
  const older = await finish();

  fs.writeFileSync(runs, JSON.stringify(read(runs).map((run) => ({ ...run, ownerWas: undefined }))));
  // And a document keeping a name the plan never saw it replace is no better: it is not put back.
  fs.writeFileSync(doc, JSON.stringify({ ...read(doc), ownerWas: 'github---999' }));
  assert.deepEqual(await undo(older), [['restored', 1], ['nothing', undefined], ['restored', undefined]]);
  assert.deepEqual(read(runs).map((run) => [run.owner, run.writtenBy]), [[A, MIGRATE_P2_OWNERS_BY], [undefined, undefined]]);
  assert.equal(read(doc).owner, A);
  assert.equal(objects.get('/defs/old').metadata.labels['dev.rancher.io/owner'], LEGACY);
});

test('Undo puts back a conversation row\'s legacy name through the lease holder, and takes off a stamp where there was none', async() => {
  const LEGACY = 'github---123';
  const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
  const deps = slice('ownersMigrationDeps');
  const at = deps.indexOf("{\n        kind:    'conversations',");
  const kind = deps.slice(at, deps.indexOf('\n      },', at) + '\n      }'.length);
  const items = { 'agent-1': { id: 'agent-1', workspace: '', owner: LEGACY }, 'agent-2': { id: 'agent-2', workspace: '' } };
  const stubs = {
    writeDoc: async() => {}, kickStatusTick: () => {}, hubPublish: () => {}, auto: { holder: true }, listingDocHeld: true, failure: (status, message) => Object.assign(new Error(message), { status }), CONVERSATIONS_DOC: '', CONVERSATIONS_KEY: '', CONVERSATION_LABELS: {},
  };
  const code = [
    `let memo = { at: 0, doc: ${ JSON.stringify({ items }) } };`,
    'async function conversationDoc() { return memo.doc; }',
    line('const CONVERSATION_OWNERS_HOLD_MS'), line('const conversationOwnersWaiting'),
    slice('conversationOwnersMerge'), slice('conversationOwned'), slice('conversationOwnersSet'), slice('writeConversations'),
    `return { kind: ${ kind }, doc: () => memo.doc };`,
  ].join('\n');
  const keys = Object.keys(stubs);
  // eslint-disable-next-line no-new-func
  const h = new Function(...keys, code)(...keys.map((k) => stubs[k]));
  const migration = {
    kinds: [h.kind], hash: sha, canonical: (o) => ({ [LEGACY]: A }[o] || o), adopted: async() => A, workspaceOwner: () => '',
  };
  const [item] = (await MIGRATE_P2_OWNERS.plan(migration)).items;
  const applied = await MIGRATE_P2_OWNERS.apply(item, migration);

  assert.deepEqual(item.rows.map((row) => row.rule), ['canonical', 'agent']);
  assert.deepEqual(Object.values(h.doc().items).map((row) => [row.owner, row.ownerWas]), [[A, LEGACY], [A, undefined]]);
  assert.equal((await MIGRATE_P2_OWNERS.restore(item, migration, applied)).state, 'restored');
  assert.deepEqual(h.doc().items, items);
});
