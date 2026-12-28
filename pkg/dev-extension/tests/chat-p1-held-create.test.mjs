// Chats P1, W5 (the verifier's W3 to W5 on 10008): `POST /workspaces` with a message during a held agents-api restart
// answered 503 at once, because the message is queued in the request path, after the conversation was made. The
// workspace was made anyway (its setup done in 39 s, `conversations: []`), so the caller was told "not yet" of something
// half done, and the message was lost unless they asked again.
//
// Now a create never answers 503 for a workspace it made: the message rides on the setup record (addPending), with the
// conversation the request had made already, and the setup's `conversation` step waits the hold out (held: {busy,
// until} on the record) and then gives it to that same conversation. The same for the other create paths that queue a
// prompt or start what they made: an automation's run waits the hold out, and POST /conversations and a fork answer
// with the conversation they made and start its pane once they can.
//
// The request and the setup are server.mjs's own (sliced), over the real supervisor of agents-api.mjs on a fake clock,
// whose fake agents-api lacks a route until it is restarted: what a rollout with a structured turn running looks like.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  agentsApiSupervisor, agentsApiStructuredBusy, AGENTS_API_VERSION, AGENTS_API_HOLD_PATIENCE_MS, AGENTS_API_RESTART_HOLD_MS, AGENTS_API_PATIENCE_MS,
} from '../dev-api/agents-api.mjs';
import {
  setupRequest, resolveName, setupPlace, newSetup, addConversation, addPending, setupToStart, setupToConfirm, setupSummary,
  setupDue, setupNoted, setupOnHold, setupAdvance, setupFailed, STEP_NOTES, conversationRequest, setupGiving, SETUP_PENDING_MS, SETUP_SAID,
  setupResumed, setupSaid,
} from '../dev-api/workspace-setup.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';
import { conversationProject } from '../conversation-id.mjs';
import { openCapacity } from './capacity-open.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const T0 = Date.parse('2026-12-16T22:00:00Z');
const UNTIL_ISO = new Date(T0 + AGENTS_API_RESTART_HOLD_MS).toISOString();
const ONE_REPLY = 'Workbench is updating. It waits for 1 reply to finish first, until 22:10 UTC at the latest.';
const WS = 'ws-one';
const MADE = `p-${ WS }-1`;
const failure = (status, message) => Object.assign(new Error(message), { status });

/**
 * The supervisor on a fake clock over a fake agents-api: `pod.lacks` are the routes it answers 404 (a seed older than
 * them), until a restart (its exec) replaces it with one that serves them all. A structured turn runs while
 * `pod.records` says so. Every write is in `writes`, as `[route, payload, status]`; a sleep moves the clock.
 */
function agentsRig({
  lacks = [], times = [], records = [{ id: 'agent-1', state: 'working', adapter: 'acp' }], onSleep = () => {}, gated = false, stays = false,
} = {}) {
  const t = { now: T0 };
  // `times`: the routes whose write times out, which may have done it.
  const pod = {
    lacks: new Set(lacks), times: new Set(times), records, pid: 41, stays,
  };
  const writes = [];
  const execs = [];
  const sleeps = [];
  const client = agentsApiSupervisor({
    url:   'http://agents-api.fake',
    fetch: async(url, init = {}) => {
      const route = new URL(url).pathname;
      const status = pod.lacks.has(route) ? 404 : 200;

      if (init.method === 'POST') {
        writes.push([route, JSON.parse(init.body || '{}'), pod.times.has(route) ? 0 : status]);
      }
      if (pod.times.has(route)) {
        throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
      }

      return new Response(JSON.stringify({ version: AGENTS_API_VERSION, ok: true, service: { pid: pod.pid } }), {
        status, headers: { 'x-state-api': String(AGENTS_API_VERSION), 'x-state-seed': '..a' },
      });
    },
    holder: () => true,
    now:    () => t.now,
    busy:   () => agentsApiStructuredBusy(pod.records),
    timer:  () => {},
    exec:   async(verb) => {
      execs.push(verb);
      // `stays`: a rollout whose seed has not landed, so a replacement lacks what the last one did.
      if (!pod.stays) {
        pod.lacks.clear();
      }
      pod.pid = 50;

      return { out: 'state-api started (2) on 8111\ntoken 0123456789abcdef', pod: 'agent-x' };
    },
    // `gated`: a sleep ends only when the test says (`wake`), for a caller nobody awaits.
    sleep: async(ms) => {
      sleeps.push(ms);
      if (gated) {
        await new Promise((resolve) => gates.push(resolve));
      }
      t.now += ms;
      onSleep(sleeps.length, pod);
    },
  });
  const gates = [];
  const wake = () => gates.splice(0).forEach((resolve) => resolve());

  return {
    client, pod, writes, execs, sleeps, t, wake,
  };
}

/**
 * workspaceRequest and the setup runner (wsSetupRun, WS_STEPS) as they ship, sharing one setup store, with wsConversation
 * and its queue over the supervisor of `r`. The workspace is there already and its pod up: the setup's first steps are
 * stubs. `once` is the sent-once store.
 */
function workspaceRig(r, { made = [] } = {}) {
  const wsSetup = { records: new Map() };
  const saves = [];
  const once = {};
  const runs = [];
  const logs = [];
  const stubs = {
    setupRequest,
    resolveName,
    setupPlace,
    newSetup,
    addConversation,
    addPending,
    setupToStart,
    setupToConfirm,
    setupSummary,
    setupDue,
    setupNoted,
    setupOnHold,
    setupAdvance,
    setupFailed,
    setupGiving,
    SETUP_PENDING_MS,
    SETUP_SAID,
    // The supervisor's clock, so a give's limit and the setup's retry times are on it too.
    Date:                    class extends Date {
      constructor(...a) {
        super(...(a.length ? a : [r.t.now]));
      }

      static now() {
        return r.t.now;
      }
    },
    identityOf:              () => ({ pr: 0, issue: 0 }),
    LABEL_WORKSPACE:         'dev.rancher.io/workspace',
    LTE_APP:                 'lte-workspace',
    DEFAULT_REPO:            'rancher/dashboard',
    INSTANCES:               '/apis/appsplus.io/v1/namespaces/dev-system/installations',
    console:                 { log: (line) => logs.push(line), error: (line) => logs.push(line) },
    failure,
    wsOnceRead:              () => once,
    wsOnceWrite:             (key, value) => {
      once[key] = { ...value, at: new Date(r.t.now).toISOString() };
    },
    installations:           async() => ({ items: [{ metadata: { name: WS, labels: { 'dev.rancher.io/workspace': WS } }, spec: { values: { repo: 'rancher/dashboard' } } }] }),
    workspaceDirs:           () => [],
    workspacePlaces:         () => [],
    wsLocked:                (key, fn) => fn(),
    wsSetupLoad:             () => {},
    wsDeletingNames:         () => new Set(),
    k8s:                     async() => ({ metadata: { name: WS, labels: { 'dev.rancher.io/owner': 'mona' } }, spec: { values: { repo: 'rancher/dashboard' } } }),
    secretOwnerOf:           async() => 'mona',
    personActing:            async() => ({ owner: 'mona' }),
    identityContext:         () => ({ issue: null, pr: null }),
    callerWriteName:         () => '',
    LABEL_ROLE:              'dev.rancher.io/role',
    workspaceRole:           async() => {},
    projectMembersCallerRole: () => 'owner',
    routeGuard:              { caller: async() => ({ admin: true }) },
    projectMembersState:     { current: null },
    wsSetup,
    wsSetupSave:             (record) => {
      wsSetup.records.set(record.name, record);
      saves.push({
        step: record.step, state: record.state, note: record.note, said: record.said, pending: (record.pending || []).length, until: setupSummary(record).pending?.[0]?.until,
        ...(record.held ? { held: { ...record.held } } : {}),
      });
    },
    partsPerson:             () => ({ owner: 'mona' }),
    wsSetupKick:             () => {},
    workspaceMoved:          () => {},
    templatePrompt:          async(template) => `FAKE ${ template }`,
    ghWrite:                 async() => {},
    readReview:              async() => null,
    writeReview:             async(repo, pr, file, value) => runs.push(value.state),
    rememberReviewWorkspace: () => {},
    wsSetupSettled:          async() => null,
    // wsConversation's: a workspace with none of its own yet, and a pane nobody runs.
    conversationsIn:         async() => [],
    paneAlive:               async() => false,
    pickConversation:        () => null,
    isDiscussion:            () => false,
    launchOfAsk:             async(cli) => ({ cli: cli || '' }),
    locationSlug:            () => '',
    newConversation:         async({ title }) => {
      await r.client.write('/conversations/new', { title });
      made.push(title);

      return { id: MADE, title, adapter: 'acp', asked: 'acp' };
    },
    agentsApiHere:           () => r.client,
    agentsApiWrite:          (route, payload, opts) => r.client.write(route, payload, opts),
    AGENTS_API_PATIENCE_MS,
    // The setup's: its first steps done, its pane started and its message taken.
    wsRenderBundle:          async() => {},
    wsFinishNamespace:       async() => {},
    wsPodReady:              async() => ({}),
    WS_POD_WAIT_MS:          0,
    wsPrepareOnce:           async() => {},
    NeedsDashboard:          class NeedsDashboard extends Error {},
    conversationProject,
    DELIVERY_WAIT_MS:        0,
    firstMessageState:       async() => 'taken',
    typeIntoPane:            async() => 'SENT',
    unqueueMessage:          async() => {},
    capacity:                openCapacity,
    registrarAnswer:         async() => ({ workspaces: [{ name: WS, replicas: 1 }] }),
  };
  const line = (head) => server.split('\n').find((l) => l.startsWith(head));
  const steps = server.slice(server.indexOf('const WS_STEPS = {'), server.indexOf('\n};\n', server.indexOf('const WS_STEPS = {')) + 4);
  const code = [
    line('const CONVERSATION_ID ='), line('const PANE_START_WAIT_MS ='), line('const ADAPTERS_STRUCTURED ='), 'const PANE_SEND_FAILURE = {};',
    ...['stageContext', 'queueFirstMessage', 'wsConversation', 'wsConversationGiven', 'requestNote', 'requestDeferredNote', 'workspaceRequest',
      'paneWrite', 'wsStartPane', 'paneStartAdapter', 'wsSetupPane', 'wsFirstMissed', 'saidError', 'wsGivePending', 'wsSetupRun'].map(slice),
    steps,
  ].join('\n');
  const fns = built({ ...stubs, CONV_ID_PATTERN }, code, ['workspaceRequest', 'wsSetupRun', 'wsConversation']);

  return {
    ...fns, wsSetup, saves, once, runs, logs, made, record: () => wsSetup.records.get(WS),
  };
}

const ask = (message) => ({ name: WS, repo: 'rancher/dashboard', create: false, message });

test('W5: a create whose queue meets the hold answers with the message on the setup, and the setup gives it to the conversation it made', async() => {
  const r = agentsRig({
    lacks:   ['/conversations/queue'],
    // The turn ends while the setup waits on the hold.
    onSleep: (n, pod) => {
      if (n === 1) {
        pod.records = [];
      }
    },
  });
  const w = workspaceRig(r);
  const answer = await w.workspaceRequest(ask({
    find: 'none', newTitle: 'Review #1', template: 'review', pr: 1, once: 'review:1',
  }), null);

  // Answered, not refused: the conversation it made is on the setup with the message, which is not said.
  assert.equal(answer.conversation, null);
  assert.equal(answer.deferred, true);
  assert.deepEqual(answer.setup.pending.map(({ title, id }) => [title, id]), [['Review #1', MADE]]);
  assert.deepEqual(answer.setup.held, { busy: 1, until: UNTIL_ISO }, 'what the page says, and until when');
  assert.equal(answer.setup.conversations.length, 0);
  assert.doesNotMatch(JSON.stringify(answer), /FAKE review/, 'the message goes nowhere but to its conversation');
  assert.ok(!('id' in answer), 'answered as a request, not as a refusal');
  assert.match(answer.note, /^ws-one is there, and its message is kept for it: Workbench is updating\. .* dev-api sends it then/);
  assert.deepEqual(w.made, ['Review #1']);
  assert.deepEqual(w.runs, ['starting'], 'a review kept for the setup is starting, as one queued is');
  assert.deepEqual(w.once['review:1'], { name: WS, conversation: MADE, title: 'Review #1', at: w.once['review:1'].at }, 'and sent once');
  const record = w.record();

  assert.equal(record.pending[0].message.prompt, 'FAKE review', 'kept on the record, where the setup reads it');
  assert.deepEqual(r.execs, [], 'the restart is held');

  // The setup: its first steps, then the hold waited out with its facts on the record, then the message given.
  await w.wsSetupRun(WS);
  assert.deepEqual(w.made, ['Review #1'], 'given to the conversation the request made, not to a second one');
  assert.deepEqual(r.execs, ['restart']);
  const queues = r.writes.filter(([route]) => route === '/conversations/queue');

  assert.ok(queues.every(([, p]) => p.id === MADE && p.text === 'FAKE review'), JSON.stringify(queues));
  assert.deepEqual(queues.map(([, , status]) => status), [404, 404, 404, 404, 200],
    'refused at the request (asked again once its restart was held), at the setup\'s first try, and queued on its second, after the restart');
  assert.deepEqual(r.writes.filter(([route]) => route === '/conversations/start').map(([, p]) => p.id), [MADE], 'and its pane started');
  assert.ok(w.saves.some((s) => s.step === 'conversation' && s.pending === 1 && s.held?.busy === 1 && s.note === ONE_REPLY), JSON.stringify(w.saves));
  // While the setup gave it, the page was told until when it tries: its limit, fifteen minutes from when it was kept.
  const giving = w.saves.filter((s) => s.step === 'conversation' && s.pending === 1 && s.held).map((s) => s.until);

  assert.ok(giving.length && giving.every((u) => u === new Date(T0 + SETUP_PENDING_MS).toISOString()), JSON.stringify(giving));
  assert.equal(w.saves.filter((s) => s.step !== 'conversation' && s.until).length, 0, 'and not before the step gave it');
  assert.deepEqual([record.state, record.pending, record.held], ['done', [], undefined]);
  assert.deepEqual(record.conversations.map((c) => [c.id, c.delivery, !!c.startedAt]), [[MADE, 'queued', true]]);
  assert.deepEqual(setupSummary(record).pending, undefined);
  assert.equal(w.once['review:1'].conversation, MADE);
  // Mutations: workspaceRequest rethrows every error (the 503 again); addPending loses `made` (a second newConversation);
  // wsConversation ignores `made`; wsConversationGiven attaches no `made`; the step skips pending (done with none
  // given); wsGivePending is impatient (fails at the hold, no restart); setupSummary keeps the prompt.
});

test('W5: refused before anything was made, the message is kept with nothing made, and the setup makes it after the hold', async() => {
  const r = agentsRig({
    lacks:   ['/conversations/new', '/conversations/queue'],
    onSleep: (n, pod) => {
      if (n === 1) {
        pod.records = [];
      }
    },
  });
  const w = workspaceRig(r);
  const answer = await w.workspaceRequest(ask({
    find: 'none', newTitle: 'Fix it', prompt: 'FAKE fix it', once: 'fix:1',
  }), null);

  assert.deepEqual(answer.setup.pending.map(({ title, id }) => [title, id]), [['Fix it', undefined]]);
  assert.deepEqual(w.made, []);
  assert.deepEqual([w.once['fix:1'].conversation, w.once['fix:1'].title], ['', 'Fix it'], 'sent once, to the conversation it will be');
  await w.wsSetupRun(WS);
  assert.deepEqual(w.made, ['Fix it'], 'made once, by the setup');
  assert.equal(w.once['fix:1'].conversation, MADE, 'and the key says which, once there is one');
  assert.deepEqual(w.record().conversations.map((c) => [c.id, c.delivery]), [[MADE, 'queued']]);
  assert.equal(w.record().state, 'done');
});

test('W5: the setup keeps what the setup itself made when the queue then meets the hold, and a fresh setup carries a kept message', async() => {
  // The request refused at the new; by its setup the new is served and the queue is not.
  const r = agentsRig({
    lacks:   ['/conversations/new'],
    onSleep: (n, pod) => {
      if (n === 1) {
        pod.records = [];
      }
    },
  });
  const w = workspaceRig(r);

  await w.workspaceRequest(ask({ find: 'none', newTitle: 'Fix it', prompt: 'FAKE fix it' }), null);
  assert.deepEqual(w.made, []);
  r.pod.lacks = new Set(['/conversations/queue']);
  await w.wsSetupRun(WS);
  assert.deepEqual(w.made, ['Fix it'], 'made by the setup once, and the message queued into it after the hold');
  assert.deepEqual(w.record().conversations.map((c) => [c.id, c.delivery]), [[MADE, 'queued']]);

  // A setup that stopped (failed) with a message kept: a request made after it makes a fresh setup, which keeps it.
  const f = workspaceRig(agentsRig());
  const stopped = newSetup(setupRequest({ name: WS, repo: 'rancher/dashboard' }), { name: WS, created: false });

  addPending(stopped, { prompt: 'FAKE kept', newTitle: 'Kept' }, { id: MADE, title: 'Kept' });
  Object.assign(stopped, { state: 'failed', error: 'FAKE gave up' });
  f.wsSetup.records.set(WS, stopped);
  await f.workspaceRequest(ask(null), null);
  assert.notEqual(f.record(), stopped, 'a fresh setup');
  assert.deepEqual(f.record().pending.map((p) => [p.message.prompt, p.made.id]), [['FAKE kept', MADE]]);
});

test('surprise 5 and UP-3n-slow: a kept message is tried for fifteen minutes from when it was kept, saying nothing raw, then the setup fails in words and keeps it for Retry', async() => {
  // A rollout whose seed never lands: every replacement lacks the route too, and nothing holds it.
  const r = agentsRig({ lacks: ['/conversations/queue'], records: [], stays: true });
  const w = workspaceRig(r);
  const answer = await w.workspaceRequest(ask({ find: 'none', newTitle: 'Fix it', prompt: 'FAKE fix it' }), null);

  assert.equal(answer.setup.said, SETUP_SAID.kept, 'kept, with no hold to say');
  assert.equal(answer.setup.pending[0].at, new Date(T0).toISOString(), 'when it was kept: the page\'s slow note counts from it');
  assert.equal(answer.setup.pending[0].until, undefined, 'not given yet');
  await w.wsSetupRun(WS);
  const record = w.record();
  const summary = setupSummary(record);

  assert.ok(r.t.now - T0 >= SETUP_PENDING_MS && r.t.now - T0 < SETUP_PENDING_MS + 60_000, `tried as one give until its limit, ${ (r.t.now - T0) / 1000 }s`);
  assert.deepEqual([record.state, record.retryAt, record.pending.length], ['failed', 0, 1], 'failed, so Retry is offered, and the message kept');
  assert.equal(summary.said, 'The first message for Fix it was not sent, and it goes once you try again.');
  assert.match(summary.error, /not given in 15 minutes: .*\(404\)/, 'what stopped it is for logs');
  assert.equal(summary.pending[0].until, undefined, 'and no give under way');
  const giving = w.saves.filter((s) => s.until);

  assert.ok(giving.length && giving.every((s) => s.said === '' && s.until === new Date(T0 + SETUP_PENDING_MS).toISOString()), JSON.stringify(giving));
  assert.ok(w.saves.every((s) => s.said === setupSaid(s.said || '')), 'every said is a sentence or nothing');
  assert.ok(!w.saves.some((s) => s.state === 'working' && s.until === undefined && s.step === 'conversation' && s.pending && s.said === ''), 'never a step with its message kept and nothing said or shown');

  // Retry: tried for fifteen minutes again, from now, and the seed has landed meanwhile.
  r.t.now += 60_000;
  setupResumed(record, r.t.now);
  assert.equal(setupSummary(record).pending[0].at, new Date(r.t.now).toISOString(), 'the slow note and the limit count from Retry');
  assert.equal(record.said, SETUP_SAID.kept);
  r.pod.stays = false;
  r.pod.lacks.clear();
  await w.wsSetupRun(WS);
  assert.deepEqual([record.state, record.said, record.pending.length, record.conversations.length], ['done', '', 0, 1]);
  // Mutations: the give bounded by two minutes (fails as an attempt, raw); the limit from the give's start, not `at`;
  // Retry keeps `at` (fails at once); the overdue error with no `said`, or not final; `until` kept after the give.
});

test('a kept message whose limit passed before its step came is tried once, and then fails in words', async() => {
  const late = (lacks) => {
    const r = agentsRig({ lacks, records: [], stays: true });
    const w = workspaceRig(r);
    const record = newSetup(setupRequest({ name: WS, repo: 'rancher/dashboard' }), { name: WS, created: false, now: T0 });

    addPending(record, { prompt: 'FAKE late', newTitle: 'Late', find: 'none' }, null, T0 - SETUP_PENDING_MS - 60_000);
    Object.assign(record, { step: 'conversation', state: 'working' });
    w.wsSetup.records.set(WS, record);

    return { r, w, record };
  };
  const served = late([]);

  await served.w.wsSetupRun(WS);
  assert.deepEqual([served.record.state, served.record.conversations.length], ['done', 1], 'tried once, and it went');
  const lacking = late(['/conversations/new']);

  await lacking.w.wsSetupRun(WS);
  assert.deepEqual([lacking.record.state, lacking.record.said], ['failed', 'The first message for Late was not sent, and it goes once you try again.']);
  assert.ok(lacking.r.t.now - T0 < 60_000, 'at once');
});

test('W5: a refusal of the request itself, or a failure that may have done it, is still the request\'s', async() => {
  // wsConversation's own refusal: an id the workspace does not have.
  const w = workspaceRig(agentsRig());

  await assert.rejects(w.workspaceRequest(ask({ conversation: 'p-ws-one-9', prompt: 'FAKE hi' }), null), (e) => e.status === 404 && !e.notYet);
  assert.equal(w.record()?.pending, undefined, 'nothing kept');
  // A queue that timed out may have queued it: said, never kept to be queued again.
  const r = agentsRig({ times: ['/conversations/queue'] });
  const t = workspaceRig(r);

  await assert.rejects(t.workspaceRequest(ask({ find: 'none', prompt: 'FAKE hi' }), null), (e) => /may have done it/.test(e.message) && !e.notYet);
  assert.equal(t.record()?.pending, undefined);
  assert.deepEqual(r.execs, []);
});

test('W5: wsConversation given what an earlier try made queues into it, staging its context once, and a later refusal keeps it', async() => {
  const r = agentsRig({ lacks: [] });
  const w = workspaceRig(r);
  const made = {
    id: MADE, title: 'Review #1', adapter: 'acp', cli: 'agy', staged: true,
  };
  const given = await w.wsConversation(WS, { prompt: 'FAKE again', context: 'FAKE context', find: 'none' }, made);

  assert.deepEqual(given, {
    id: MADE, title: 'Review #1', adapter: 'acp', cli: 'agy', reused: false, delivery: 'queued', queued: 'FAKE again',
  });
  assert.deepEqual(r.writes.map(([route, p]) => [route, p.id]), [['/conversations/queue', MADE]], 'no list, no new one, no second context');

  // Not staged yet: it is, once; refused at the queue, the error carries it staged.
  r.pod.lacks = new Set(['/conversations/queue']);
  r.pod.records = [{ id: 'agent-1', state: 'working', adapter: 'acp' }];
  const e = await w.wsConversation(WS, { prompt: 'FAKE again', context: 'FAKE context', find: 'none' }, { ...made, staged: false }).then(
    (v) => assert.fail(JSON.stringify(v)), (error) => error,
  );

  assert.equal(e.notYet, 'held');
  assert.deepEqual(e.made, { ...made, staged: true });
  assert.deepEqual(r.writes.slice(1).map(([route]) => route), ['/conversations/context', '/conversations/queue', '/conversations/queue'], 'staged once, the queue asked again after the held restart');
  // A failure that is not "not yet" carries nothing: it is the request's.
  r.pod.lacks.clear();
  const dead = await built({
    agentsApiWrite: async(route) => (route === '/conversations/queue' ? { ok: false } : { ok: true }),
  }, [slice('stageContext'), slice('queueFirstMessage'), slice('wsConversationGiven')].join('\n'), ['wsConversationGiven'])
    .wsConversationGiven(made, { prompt: 'FAKE x' }).then(() => null, (error) => error);

  assert.match(dead.message, /could not be queued/);
  assert.equal(dead.made, undefined);
});

test('W5: the setup record keeps a message for later as addConversation keeps one, and says only what it is for', () => {
  const record = newSetup(setupRequest({ name: WS, repo: 'rancher/dashboard' }), { name: WS, created: true, now: T0 });

  Object.assign(record, {
    step: 'delivered', state: 'done', finishedAt: 'x', attempts: 3, error: 'FAKE old',
  });
  const rev = record.rev;

  addPending(record, { prompt: 'FAKE secret', newTitle: 'Fix it' }, null, T0);
  assert.deepEqual([record.step, record.state, record.finishedAt, record.attempts, record.error, record.note], ['conversation', 'working', null, 0, '', STEP_NOTES.conversation]);
  assert.equal(record.rev, rev + 1);
  addPending(record, { prompt: 'FAKE other', title: 'Review #2' }, { id: MADE, title: 'Review #2 (made)' }, T0 + 1);
  // The CLI it waits for, when known: what was made with, else what the message asked for.
  addPending(record, { prompt: 'FAKE agy', newTitle: 'Agy', cli: 'agy' }, null, T0 + 2);
  // What it was made with wins over what the message asked for.
  addPending(record, { prompt: 'FAKE made', newTitle: 'Made', cli: 'agy' }, { id: 'p-ws-one-2', title: 'Made', cli: 'claude' }, T0 + 3);
  assert.deepEqual(setupSummary(record).pending, [
    { title: 'Fix it', at: new Date(T0).toISOString() },
    { title: 'Review #2 (made)', id: MADE, at: new Date(T0 + 1).toISOString() },
    { title: 'Agy', cli: 'agy', at: new Date(T0 + 2).toISOString() },
    { title: 'Made', id: 'p-ws-one-2', cli: 'claude', at: new Date(T0 + 3).toISOString() },
  ]);
  assert.doesNotMatch(JSON.stringify(setupSummary(record)), /FAKE/);
  // One still going is left on its step.
  const early = newSetup(setupRequest({ name: WS, repo: 'rancher/dashboard' }), { name: WS, created: true, now: T0 });

  addPending(early, { prompt: 'FAKE' }, null, T0);
  assert.deepEqual([early.step, early.state], ['bundle', 'working']);
  assert.equal(setupSummary(newSetup(setupRequest({ name: WS, repo: 'rancher/dashboard' }), { name: WS, created: true })).pending, undefined);
});

/** startAutoRun's agent branch, POST /conversations and a fork, as they ship, over the supervisor of `r`. */
function createRig(r) {
  const runs = [];
  const logs = [];
  const rings = [];
  const ended = [];
  const stubs = {
    agentsApiHere:          () => r.client,
    agentsApiWrite:         (route, payload, opts) => r.client.write(route, payload, opts),
    AGENTS_API_HOLD_PATIENCE_MS,
    newConversation:        async({ title }) => {
      await r.client.write('/conversations/new', { title });

      return { id: 'agent-7', title: title || '', adapter: 'acp', asked: 'acp' };
    },
    console:                { log: (line) => logs.push(line), error: (line) => logs.push(line) },
    failure,
    fs:                     { mkdirSync: () => {}, writeFileSync: () => {} },
    path,
    autoPath:               (...parts) => `/fake/${ parts.join('/') }`,
    autoDirInPod:           () => '/fake/automations',
    autoPodFor:             async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-x' } }),
    autoCredential:         async() => '',
    wsPersonId:             async() => '',
    partsPerson:            () => ({ owner: 'mona' }),
    updateAutoRun:          (name, id, change) => runs.push(change),
    actionOf:               () => 'agent',
    fillTemplate:           (text) => text,
    runVars:                () => ({}),
    chownTree:              () => {},
    conversationProject,
    CONV_ID_PATTERN,
    paneStartAdapter:       async() => '',
    paneStartStatus:        () => 502,
    conversationsRing:      (id) => rings.push(id),
    conversationsListFresh: async() => {},
    endHeldConversation:    async(id) => ended.push(id),
    agentsHeldFor:          () => ({ conversations: new Map() }),
    conversationCli:        () => '',
    conversationText:       () => '',
    CONVERSATION_TITLE_MAX: 200,
    forkTitle:              (title) => `Fork of ${ title }`,
    CONVERSATION_FORK_MS:   150_000,
    // POST /conversations's: the drawer's, by nobody in particular, with nothing to wait for.
    conversationRequest,
    wsDeletingNames:        () => new Set(),
    personOf:               async() => null,
    locationSlug:           () => '',
    launchOfAsk:            async(cli) => ({ cli: cli || 'claude' }),
    conversationWaits:      async() => null,
    conversationPrepare:    async() => true,
    conversationOwnersSet:  async() => {},
    agentPodNamespaceOf:    () => '',
    capacity:               openCapacity,
  };
  const line = (head) => server.split('\n').find((l) => l.startsWith(head));
  const code = [
    line('const CONVERSATION_ID ='), line('const PANE_START_WAIT_MS ='),
    ...['stageContext', 'queueFirstMessage', 'markOrigin', 'paneWrite', 'wsStartPane', 'conversationPaneStart', 'paneStartLater', 'conversationStartedAdapter',
      'startAutoRun', 'conversationFork', 'conversationCreate'].map(slice),
  ].join('\n');

  return {
    ...built(stubs, code, ['startAutoRun', 'conversationFork', 'conversationCreate']), runs, logs, rings, ended,
  };
}

test('W5: an automation\'s run waits a held restart out, all of it, saying so on its row, and gives its prompt to the one it made', async() => {
  // Held at its first write (nothing made yet), or at its queue, after it made the conversation.
  for (const lacks of [['/conversations/new'], ['/conversations/queue']]) {
    const r = agentsRig({
      lacks,
      // Still running after the setup's two minutes: the run waits longer, to the turn's end at five.
      onSleep: (n, pod) => {
        if (r.t.now - T0 >= 5 * 60_000) {
          pod.records = [];
        }
      },
    });
    const c = createRig(r);

    await c.startAutoRun({ name: 'fake-auto', prompt: 'FAKE do it' }, { id: 'run-1', trigger: 'manual', startedAt: '2026-12-16T22:00:00Z' });
    assert.deepEqual(r.execs, ['restart'], lacks[0]);
    assert.ok(r.t.now - T0 > 2 * 60_000, `${ lacks[0] }: waited ${ (r.t.now - T0) / 1000 }s`);
    assert.deepEqual(c.runs.filter((x) => x.state).map((x) => x.state), ['running'], `${ lacks[0] }: it ran, and did not fail`);
    assert.ok(c.runs.some((x) => x.note === ONE_REPLY), `${ lacks[0] }: its row said the hold while it waited`);
    assert.deepEqual(r.writes.filter(([, , status]) => status === 200).map(([route, p]) => [route, p.id || p.title]), [
      ['/conversations/new', 'fake-auto · manual'], ['/conversations/queue', 'agent-7'], ['/conversations/origin', 'agent-7'], ['/conversations/start', 'agent-7'],
    ], `${ lacks[0] }: one conversation, given its prompt, marked, started`);
  }
  // Mutations: the run's new or queue impatient (failed at once); patient with the default two minutes (failed at 2:00).
});

test('W5: a fork whose pane start meets the hold answers with the fork it made, and starts its pane once it can', async() => {
  const r = agentsRig({ lacks: ['/conversations/start'], gated: true });
  const c = createRig(r);
  const answer = await c.conversationFork('agent-1', {});

  assert.deepEqual(answer, {
    id: 'agent-7', title: 'Fork of ', source: 'agent-1', workspace: '', cli: '', started: false, startsLater: { note: ONE_REPLY, held: { busy: 1, until: UNTIL_ISO } },
  });
  const starts = () => r.writes.filter(([route]) => route === '/conversations/start').map(([, , status]) => status);

  for (let i = 0; i < 20 && r.sleeps.length < 1; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(starts(), [404, 404, 404], 'refused at the request (asked again once its restart was held), and in the background, which waits');
  assert.deepEqual(r.execs, []);
  // Still held past the two minutes a setup's step waits: the background start waits on, the hold's length.
  while (r.t.now - T0 < 150_000) {
    const slept = r.sleeps.length;

    r.wake();
    for (let i = 0; i < 20 && r.sleeps.length === slept; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.ok(r.sleeps.length > slept, 'still waiting');
  }
  assert.ok(!c.logs.some((l) => /did not start after the wait/.test(l)), c.logs.join('\n'));
  // The turn ends: the start waiting in the background goes through.
  r.pod.records = [];
  r.wake();
  for (let i = 0; i < 20 && !c.logs.some((l) => /its pane started after the wait/.test(l)); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(starts().slice(-2), [404, 200], 'asked again after the wait: the restart goes, and the start with it');
  assert.equal(starts().filter((status) => status === 200).length, 1);
  assert.deepEqual(r.execs, ['restart']);
  assert.ok(c.logs.some((l) => /agent-7: its pane started after the wait/.test(l)), c.logs.join('\n'));
  assert.ok(c.rings.includes('agent-7'));
  // A start that timed out may have started it: the request's failure, as it was.
  const s = agentsRig({ times: ['/conversations/start'] });
  const d = createRig(s);

  await assert.rejects(d.conversationFork('agent-1', {}), (e) => e.status === 502 && /its pane did not start/.test(e.message));
  // Mutations: paneStartLater not called (the 502 again); started on the request's own patience (it waits).
});

test('W5: POST /conversations made nothing it keeps: a start that meets the hold ends what it made, and answers CC-5\'s held 503', async() => {
  const r = agentsRig({ lacks: ['/conversations/start'] });
  const c = createRig(r);
  const e = await c.conversationCreate({ prompt: 'FAKE hello', start: true }, null).then((v) => assert.fail(JSON.stringify(v)), (error) => error);

  assert.deepEqual([e.status, e.notYet, e.busy, e.until, e.message], [503, 'held', 1, UNTIL_ISO, ONE_REPLY], 'what the page writes UP-4 from');
  assert.ok(e.retryAfter >= 1 && e.retryAfter <= 30, 'and what Retry-After says');
  assert.deepEqual(c.ended, ['agent-7'], 'what it made and queued is ended again');
  assert.ok(!c.logs.some((l) => /starts once agents-api can start it/.test(l)), 'and nothing is started later');
  // Any other start failure keeps it, and the 502 says so, as it did.
  const s = agentsRig({ times: ['/conversations/start'] });
  const d = createRig(s);

  await assert.rejects(d.conversationCreate({ prompt: 'FAKE hello', start: true }, null), (error) => error.status === 502 && /was made, but its pane did not start/.test(error.message));
  assert.deepEqual(d.ended, []);
  // Mutations: the notYet branch dropped (the 502, the conversation kept); not ended (kept); rethrown as a failure (no notYet).
});
