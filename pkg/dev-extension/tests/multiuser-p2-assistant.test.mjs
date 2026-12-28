// Multi-user phase 2, P2.9 (designs/multi-user/phase2-plan.md, P2.9): the Assistant per person, as server.mjs keeps it.
// Each person's feed and their asks ledger are in their own parts of the artifact store (P2.10's partsRoot), a review
// asked of A by A's poll is said in A's feed and no one else's, a run is said to the person it ran for, the daily cap
// on asks counts each person's own asks, and GET /assistant answers the caller's messages and the caller's agents
// asking. assistant-messages.mjs's own half is tests/assistant-messages.test.mjs and multiuser-p2-assistant-owner.
//
// Proofs: no test here makes an HTTP request. Each route's function runs inside callerRequest with the person the
// dispatcher would have resolved, and a loop's inside people.run, so there is no x-dev-proof to carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

import { agentsListingKey } from '../dev-api/agents-listing.mjs';
import { personScopeFor, PERSON_SCOPE_AGENT_POD } from '../dev-api/person-scope.mjs';
import { agentPlacesAdopted } from '../dev-api/agent-places.mjs';
import { personIdOf } from '../person-id.mjs';
import {
  assistantDoc, upsertMessage, resolveMessages, dropMessage, trimMessages, reviewRequestMessage, reviewRequestDone, runMessage, assistantCapVerdict, assistantAnswer, ASSISTANT_CAP,
} from '../dev-api/assistant-messages.mjs';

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

function line(head) {
  const start = server.indexOf(`\n${ head }`) + 1;

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return server.slice(start, server.indexOf('\n', start));
}

/** One route's handler, as the routes table has it. */
function route(head) {
  const at = server.indexOf(head);

  assert.ok(at > 0, `server.mjs has no ${ head }`);
  const start = server.indexOf('async(', at);

  // A person's route, or since N=44 (decision 17) the caller's own: GET /assistant is the drawer's.
  return server.slice(start, start + server.slice(start).search(/, 'p(?::me)?'\],\n/));
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const recordA = {
  v: 1, userId: 'u-a', owner: A, paths: { artifacts: `${ NODE }/dev-workspaces/.artifacts` }, agentPod: PERSON_SCOPE_AGENT_POD, moved: [], state: 'active', adoptedBy: 'person-adopt',
};
const recordC = {
  v: 1, userId: 'u-c', owner: C, paths: { artifacts: `${ NODE }/users/u-c/artifacts` }, agentPod: '', moved: [], state: 'active', adoptedBy: '',
};

/** `runs` are the automations' runs on the disk, by name; `line` is what waits for room, by run. */
function rig({ conversations = {}, runs = {}, line: waits = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-assistant-'));
  const workspaces = path.join(root, 'dev-workspaces');
  const users = path.join(root, 'dev-users');
  const callerRequest = new AsyncLocalStorage();
  const people = personScopeFor({
    storage: new AsyncLocalStorage(),
    detach:  (fn) => callerRequest.run(undefined, fn),
    records: async() => [recordA, recordC],
    mounts:  { workspaces, users, nodeWorkspaces: `${ NODE }/dev-workspaces` },
  });
  const said = { published: 0 };
  const fns = built({
    WORKSPACES_ROOT:    workspaces,
    callerRequest,
    people,
    agentPlacesAdopted,
    personIdOf,
    conversationDoc:    async() => ({ items: conversations }),
    autoRuns:           (name) => runs[name] || [],
    capacity:           { runSaid: (run) => (run?.inLine && waits[run.id] ? { ...run, line: waits[run.id] } : run) },
    agentsListingKey,
    // C's conversations run in C's own agent pod, A's in the first one.
    agentPodNamespaceOf: (person) => (person?.userId === 'u-c' ? 'dev-u-c' : ''),
    hubPublish:         () => {
      said.published++;
    },
    assistantDoc,
    upsertMessage,
    resolveMessages,
    dropMessage,
    trimMessages,
    reviewRequestMessage,
    reviewRequestDone,
    runMessage,
    assistantCapVerdict,
    assistantAnswer,
    fs,
    path,
    process:            { pid: 7 },
    console:            { error: (...a) => assert.fail(a.join(' ')) },
  }, [
    line('const reviewStore = '), slice('partsPerson'), slice('partsAt'), slice('partsRoot'), slice('personOwns'), slice('autoAdopted'), slice('autoTakes'),
    line('const assistantFile = '), slice('assistantChange'), slice('assistantFromEvents'), line('const assistantAsksFile = '), line('const partsOwner = '),
    slice('listingPodOf'), slice('conversationRowFor'), slice('assistantAsksToday'), slice('assistantCapToday'), slice('assistantAskMade'), line('const AUTO_SKIPPED = '), slice('assistantRunMoved'), slice('readStoreDoc'), slice('writeStoreDoc'),
    `const feed = ${ route("['GET', /^\\/assistant$/,") };`,
  ].join('\n'), ['assistantFromEvents', 'assistantCapToday', 'assistantAskMade', 'assistantRunMoved', 'feed']);
  const loop = (person, fn) => people.run(person, fn);
  const as = (person, fn) => callerRequest.run({ devPerson: person, devPersonAt: Date.now() }, fn);

  return {
    ...fns, loop, as, said, workspaces, users,
  };
}

const asked = {
  id: 'gh-000000000001', source: 'github', name: 'pr.review-requested', at: '2026-12-10T10:00:00Z', subject: 'o/r#7', title: 'Fix', url: '', actor: 'bob', payload: { kind: 'pr' },
};

test('a review asked of A by A\'s poll is in A\'s feed, as A\'s, and not in C\'s; a run is said to the person it ran for', async() => {
  const r = rig();

  await r.loop(recordA, () => r.assistantFromEvents([asked]));
  await r.loop(recordC, () => r.assistantRunMoved({
    id: 'rabcdefghij12', automation: 'triage', state: 'failed', trigger: 'manual', note: 'Didn\'t run: your own agent isn\'t on this Rancher yet.',
  }));
  const a = (await r.as(recordA, () => r.feed())).messages;
  const c = (await r.as(recordC, () => r.feed())).messages;

  assert.deepEqual(a.map((m) => [m.kind, m.owner]), [['review-requested', A]]);
  assert.deepEqual(c.map((m) => [m.kind, m.owner, m.result]), [['automation-run', C, 'Didn\'t run: your own agent isn\'t on this Rancher yet.']]);
  // Each where that person's parts are: A's where they always were, C's in C's home.
  assert.ok(fs.existsSync(path.join(r.workspaces, '.artifacts', '.assistant', 'messages.json')));
  assert.ok(fs.existsSync(path.join(r.users, 'u-c', 'artifacts', '.assistant', 'messages.json')));
  // C's pull request merging takes back nothing of A's.
  await r.loop(recordC, () => r.assistantFromEvents([{ ...asked, id: 'gh-000000000002', name: 'pr.merged' }]));
  assert.equal((await r.as(recordA, () => r.feed())).messages[0].resolvedAt, undefined);
});

test('a run taken out of line leaves the feed, where it was about to start; one that never waited says nothing', async() => {
  const r = rig();
  const run = { id: 'r1', automation: 'triage', trigger: 'manual', state: 'requested', note: '1st in line' };
  const say = (more) => r.loop(recordA, () => r.assistantRunMoved({ ...run, ...more }));
  const feed = async() => (await r.as(recordA, () => r.feed())).messages.map((m) => [m.key, m.state]);

  await say({});
  await say({ id: 'r2' });
  await say({ state: 'skipped', note: 'Taken out of line.' });
  assert.deepEqual(await feed(), [['run:triage:r2', 'requested']]);
  const { published } = r.said;

  await say({ id: 'r3', state: 'skipped', note: 'No agent of their own.' });
  assert.deepEqual([await feed(), r.said.published], [[['run:triage:r2', 'requested']], published], 'nothing to take back, nothing pushed');
});

test('a run that waits for room says so while it waits, then that it is about to start; what 0.3.1070 kept reads the same', async() => {
  const run = {
    id: 'r1', automation: 'triage', trigger: 'manual', state: 'requested', inLine: 'q-1', note: '6th in line',
  };
  const runs = { triage: [run, { ...run, id: 'r2', event: { subject: 'o/r#7' } }, { ...run, id: 'r3', state: 'skipped', inLine: '' }] };
  const waits = { r1: { id: 'q-1', place: 2 }, r2: { id: 'q-2', place: 3 } };
  const r = rig({ runs, line: waits });
  const feed = async() => (await r.as(recordA, () => r.feed())).messages.map((m) => [m.source.run, m.title, m.line?.place]).sort();

  // Kept with the run's state alone, by this release as by 0.3.1070, which kept r3's after it was taken out of line.
  for (const kept of [run, runs.triage[1], { ...run, id: 'r3' }]) {
    await r.loop(recordA, () => r.assistantRunMoved(kept));
  }
  const file = fs.readFileSync(path.join(r.workspaces, '.artifacts', '.assistant', 'messages.json'), 'utf8');

  assert.doesNotMatch(file, /waiting for room|"line"/);
  assert.deepEqual(await feed(), [['r1', 'triage is waiting for room', 2], ['r2', 'triage on o/r#7 is waiting for room', 3]]);
  waits.r1.place = 1;
  assert.equal((await feed())[0][2], 1, 'its place now');
  assert.ok((await r.as(recordA, () => r.feed())).messages.every((m) => m.fp === 'requested'), 'and a place that moves is not news');
  delete waits.r1;
  assert.deepEqual((await feed())[0], ['r1', 'triage is about to start', undefined], 'its wait is over');
  assert.equal(fs.readFileSync(path.join(r.workspaces, '.artifacts', '.assistant', 'messages.json'), 'utf8'), file, 'a read writes nothing');
});

test('the cap on asks is each person\'s: C\'s day of asks stops C and leaves A free', async() => {
  const r = rig();

  for (let i = 0; i < ASSISTANT_CAP.runs; i++) {
    await r.as(recordC, () => r.assistantAskMade(`agent-${ i }`));
  }
  assert.equal((await r.as(recordC, () => r.assistantCapToday())).ok, false);
  assert.equal((await r.as(recordA, () => r.assistantCapToday())).ok, true);
  await r.as(recordA, () => r.assistantAskMade('agent-99'));
  assert.equal((await r.as(recordA, () => r.assistantCapToday())).runs, 1);
  // Yesterday's asks are not today's.
  const file = path.join(r.workspaces, '.artifacts', '.assistant', 'asks.json');

  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), day: '2026-11-01' }));
  assert.equal((await r.as(recordA, () => r.assistantCapToday())).runs, 0);
  await r.as(recordA, () => r.assistantAskMade('agent-1'));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).asks.map((a) => a.id), ['agent-1']);
});

test('an ask costs what its conversation did, whichever pod it ran in: ten cheap ones are not the day\'s dollars', async() => {
  const asks = Array.from({ length: 10 }, (_, i) => `agent-${ i }`);
  const r = rig({ conversations: Object.fromEntries(asks.flatMap((id) => [[id, { cost: 0.1 }], [`${ id }@${ C }`, { cost: 0.2 }]])) });

  for (const person of [recordA, recordC]) {
    for (const id of asks) {
      await r.as(person, () => r.assistantAskMade(id));
    }
  }
  const spent = async(person) => {
    const cap = await r.as(person, () => r.assistantCapToday());

    return [cap.ok, cap.spent.toFixed(2)];
  };

  assert.deepEqual([await spent(recordA), await spent(recordC)], [[true, '1.00'], [true, '2.00']]);
});

test('GET /assistant: the caller\'s agents asking them; one nobody owns is the adopted person\'s', async() => {
  const question = { header: 'Which one?' };
  const r = rig({
    conversations: {
      'agent-1': {
        id: 'agent-1', owner: A, state: 'input', question,
      },
      'agent-2': {
        id: 'agent-2', owner: C, state: 'input', question,
      },
      'agent-3': {
        id: 'agent-3', owner: '', state: 'input', question,
      },
    },
  });
  const ids = async(person) => (await r.as(person, () => r.feed())).messages.map((m) => m.conversation).sort();

  assert.deepEqual(await ids(recordA), ['agent-1', 'agent-3']);
  assert.deepEqual(await ids(recordC), ['agent-2']);
});

test('server.mjs: every message the Assistant keeps names its person, and the owners migration reads the shared one', () => {
  for (const head of ['function assistantFromEvents(', 'function assistantRunMoved(']) {
    assert.match(slice(head.slice(9, -1)), /upsertMessage\(doc, \{ \.\.\.(reviewRequestMessage\(e\)|runMessage\(run\)), owner: partsOwner\(\) \}\)/);
  }
  assert.match(server, /assistantChange\(\(doc\) => upsertMessage\(doc, \{ \.\.\.message, owner: partsOwner\(\) \}\)\);/);
});
