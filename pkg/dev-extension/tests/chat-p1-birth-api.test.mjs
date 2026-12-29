// Chats P1, B1 (designs/chat-one-interface/p1-plan.md): dev-api decides a conversation's runtime as it makes it, for
// every way it makes one. conversationCreate (POST /conversations), wsConversation (POST /workspaces), an automation's
// run and a fork each send agents-api's `/conversations/new` the owner's Structured chat setting for the CLI: `stream-json`
// for claude and `acp` for agy, or `tmux` for someone who opted out. The setting is the acting person's, read on each
// make. Only the sign-in conversation pins `tmux` (P-20); any other `adapter` is a 400. The answers carry what
// agents-api wrote.
//
// B2: every start asks for that runtime too, so a conversation made before B1 that has never run takes it on its first
// start. Only of an agents-api that says `X-State-Features: adapter-at-birth`, which gives an asked runtime to a
// never-run conversation alone; an older one would give it to one that ran in the terminal too, so it is asked none.
//
// B4: a workspace setup's first message reads agents-api's answers as they are since A2 (`first`, a `queued` that
// holds while the message waits, SENT once the CLI has the turn, a 500 when it did not) and says them in the
// designer's words (reviews/p1-plan-design.md section 4, "Workspace setup notes").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';
import {
  conversationRequest, conversationText, CONVERSATION_TITLE_MAX, newSetup, addConversation, setupRequest, setupToStart, setupToConfirm,
} from '../dev-api/workspace-setup.mjs';
import { agentsApiSupervisor, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';
import { conversationProject } from '../conversation-id.mjs';
import { openCapacity } from './capacity-open.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = fs.readFileSync(path.join(PKG, 'dev-api', 'server.mjs'), 'utf8');
const openapi = fs.readFileSync(path.join(PKG, 'dev-api', 'openapi.mjs'), 'utf8');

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

const failure = (status, message) => Object.assign(new Error(message), { status });
// A person with a record, and one adopted from before Finish, who has none: both have settings of their own.
const WITH_RECORD = { owner: 'local---u-fakea', userId: 'u-fakea', names: ['local---u-fakea'] };
const NO_RECORD = {
  owner: 'local---u-fakeb', userId: 'u-fakeb', names: ['local---u-fakeb'], record: false,
};
const EXPECT = {
  claude: { unset: 'stream-json', structured: 'stream-json', tmux: 'tmux' },
  agy:    { unset: 'acp', structured: 'acp', tmux: 'tmux' },
};

/**
 * server.mjs's four makers of a conversation and newConversation, built as one, with agents-api, the settings and the
 * rest of the pod faked. `wrote` is what agents-api answers to `/conversations/new` for the payload it was sent.
 */
function rig({
  acting = { person: WITH_RECORD }, settings = new Map(), wrote = (payload) => payload.adapter, held = new Map(), startAnswer = () => undefined,
} = {}) {
  const sent = [];
  const started = [];
  const runs = [];
  const logs = [];
  const prefsRead = [];
  let n = 0;
  const stubs = {
    // agents-api: `/conversations/new` answers a fresh id with the flag `wrote` says it wrote (undefined: it is older).
    agentsApiWrite: async(route, payload) => {
      sent.push([route, payload]);
      if (route !== '/conversations/new') {
        return { ok: true };
      }
      const id = payload.workspace ? `p-${ payload.workspace }-${ ++n }` : `agent-${ ++n }`;
      const adapter = wrote(payload);

      return { ok: true, id, title: payload.title || '', ...(adapter === undefined ? {} : { adapter }) };
    },
    partsPerson:            () => acting.person,
    defaultsPerson:         (person) => (person && !person.refused && person.record !== false ? person : null),
    prefsWrites:            {
      read: async(owner) => {
        prefsRead.push(owner);
        const setting = settings.get(owner);

        if (setting instanceof Error) {
          throw setting;
        }

        return { prefs: setting ? { chatAdapter: setting } : {} };
      },
    },
    CONVERSATION_ID:        new RegExp(`^${ CONV_ID_PATTERN }$`),
    privateWorkspaceOwnsId: () => true,
    endHeldConversation:    async() => true,
    console:                { log: (line) => logs.push(line), error: (line) => logs.push(line) },
    failure,
    // conversationCreate's: nobody here has a pod of their own, a workspace is the caller's, and nothing waits.
    conversationRequest,
    wsDeletingNames:        () => new Set(),
    personOf:               async() => acting.person,
    workspaceRoleOf:        async(req, name) => ({ role: 'owner', inst: { metadata: { name, labels: { 'dev.rancher.io/owner': acting.person.owner } } } }),
    agentPlacesAdopted:     () => true,
    agentPodNamespaceOf:    () => '',
    LABEL_CLUSTER:          'dev.rancher.io/cluster',
    locationSlug:           () => '',
    assistantCapToday:      async() => ({ ok: true }),
    launchOfAsk:            async(cli) => ({ cli: cli || 'claude' }),
    conversationWaits:      async() => null,
    assistantAskMade:       () => {},
    stageContext:           async() => {},
    queueFirstMessage:      async(id, text) => text,
    markOrigin:             async() => {},
    conversationPrepare:    async() => true,
    // agents-api's `/conversations/start` answer, as `startAnswer` says (nothing: one too old to say what it ran).
    conversationPaneStart:  async(id, cli, opts = {}) => {
      started.push([id, cli, opts.adapter]);

      return startAnswer(id, cli, opts);
    },
    paneStartStatus:        () => 502,
    conversationRowFor:     async() => null,
    conversationsRing:      () => {},
    conversationsListFresh: async() => {},
    conversationOwnersSet:  async() => {},
    // wsConversation's: a workspace with no conversations yet.
    conversationsIn:        async() => [],
    paneAlive:              async() => false,
    // An automation's run: an agent run in the adopted pod, which holds its person's credential.
    autoPath:               (...parts) => `/fake/${ parts.join('/') }`,
    autoDirInPod:           () => '/fake/automations',
    fs:                     { mkdirSync: () => {}, writeFileSync: () => {} },
    path,
    autoPodFor:             async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-x' } }),
    autoCredential:         async() => '',
    wsPersonId:             async() => '',
    updateAutoRun:          (name, id, change) => runs.push(change),
    actionOf:               () => 'agent',
    fillTemplate:           (text) => text,
    runVars:                () => ({}),
    chownTree:              () => {},
    // A fork's: the source's CLI as the listing holds it.
    agentsHeldFor:          () => ({ conversations: held }),
    conversationProject,
    conversationText,
    CONVERSATION_TITLE_MAX,
    forkTitle:              (title) => `Fork of ${ title }`,
    CONVERSATION_FORK_MS:   150_000,
    // An automation's run is patient (chats P1 W5): here, nothing makes it wait.
    agentsApiHere:          () => ({ patiently: (what, fn) => fn() }),
    AGENTS_API_HOLD_PATIENCE_MS: 0,
    capacity:               openCapacity,
    CAPACITY_ALONE_MS:      0,
  };
  const made = built(stubs, ['newConversation', 'conversationAdapterFor', 'preferredAdapterFor', 'conversationCli', 'conversationStartedAdapter', 'conversationCreate',
    'conversationStart', 'conversationStartNow', 'wsConversation', 'wsConversationGiven', 'startAutoRun', 'conversationFork'].map(slice).join('\n'), ['newConversation', 'conversationCreate', 'conversationStart', 'wsConversation',
    'startAutoRun', 'conversationFork']);
  const asked = () => sent.filter(([route]) => route === '/conversations/new').map(([, payload]) => payload.adapter);

  return {
    ...made, sent, asked, started, runs, logs, prefsRead,
  };
}

test('every way dev-api makes a conversation sends agents-api its owner\'s runtime for its CLI, started or not', async() => {
  for (const setting of ['unset', 'structured', 'tmux']) {
    const settings = new Map(setting === 'unset' ? [] : [[WITH_RECORD.owner, setting]]);
    const held = new Map([['agent-90', { cli: 'claude' }], ['agent-91', { cli: 'agy' }]]);
    const r = rig({ settings, held });

    for (const cli of ['claude', 'agy']) {
      const want = EXPECT[cli][setting];
      const before = r.asked().length;

      // POST /conversations, not started (the drawer's +, P-1), and a workspace's (P-13).
      await r.conversationCreate({ cli, prompt: 'FAKE hello' }, {});
      await r.conversationCreate({ cli, workspace: 'ws-one' }, {});
      // POST /workspaces with a message (P-8 to P-12): its CLI is the message's, else the person's default.
      await r.wsConversation('ws-one', { find: 'none', cli: cli === 'agy' ? 'agy' : '', prompt: 'FAKE review it' });
      // A fork of a conversation whose listing says which CLI holds it (P-17).
      await r.conversationFork(cli === 'agy' ? 'agent-91' : 'agent-90', {});
      // An automation's run (P-15) is claude's alone.
      if (cli === 'claude') {
        await r.startAutoRun({ name: 'fake-auto', prompt: 'FAKE do it' }, { id: 'run-1', trigger: 'manual', startedAt: '2026-12-16T22:00:00Z' });
      }
      const got = r.asked().slice(before);

      assert.deepEqual(got, Array(got.length).fill(want), `${ setting } / ${ cli }: ${ got.join(', ') }`);
      assert.equal(got.length, cli === 'claude' ? 5 : 4);
    }
    assert.deepEqual(r.runs.filter((c) => c.state === 'failed'), [], 'the automation ran');
    assert.equal(r.started.length, 3, 'of these, only the two forks and the run start their panes');
  }
  // Mutations, each failing the deepEqual above: newConversation sends no `adapter` (today's, where only a started
  // create decided one); `cli` no longer defaults to the launch's, or the fork drops it (agy's makes stream-json);
  // preferredAdapterFor ignores the setting (tmux's makes stream-json).
});

test('the setting read is the acting person\'s, record or not, read again for each conversation, and unreadable is structured', async() => {
  const acting = { person: WITH_RECORD };
  const settings = new Map([[NO_RECORD.owner, 'tmux']]);
  const r = rig({ acting, settings });

  await r.conversationCreate({}, {});
  acting.person = NO_RECORD;
  await r.conversationCreate({}, {});
  await r.wsConversation('ws-one', { find: 'none', prompt: 'FAKE hi' });
  assert.deepEqual(r.asked(), ['stream-json', 'tmux', 'tmux'], 'each person\'s own setting');
  assert.deepEqual(r.prefsRead, [WITH_RECORD.owner, NO_RECORD.owner, NO_RECORD.owner]);
  // Changed in Settings: the next conversation follows it.
  settings.set(NO_RECORD.owner, 'structured');
  await r.conversationCreate({}, {});
  assert.equal(r.asked().at(-1), 'stream-json');
  // A setting that cannot be read is unset, and the conversation is still made.
  settings.set(NO_RECORD.owner, new Error('FAKE the ConfigMap is not there'));
  await r.conversationCreate({ cli: 'agy' }, {});
  assert.equal(r.asked().at(-1), 'acp');
  // Nobody acting (a system call): unset, and nothing read.
  acting.person = null;
  await r.conversationCreate({}, {});
  assert.equal(r.asked().at(-1), 'stream-json');
  assert.equal(r.prefsRead.length, 5);
  // Mutations: read defaultsPerson()'s (the person with no record is nobody there, so their tmux becomes stream-json);
  // keep the first answer for the process (the change to structured stays tmux); drop the read's catch (the create fails).
});

test('only the sign-in conversation pins tmux; any other adapter is a 400 before anything is made', async() => {
  const r = rig();

  const pinned = await r.conversationCreate({ adapter: 'tmux', start: true }, {});

  assert.deepEqual(r.asked(), ['tmux'], 'tmux on a structured person\'s setting');
  assert.equal(pinned.adapter, 'tmux');
  assert.deepEqual(r.started, [[pinned.id, 'claude', 'tmux']], 'and started as one');
  for (const adapter of ['acp', 'stream-json', '', 'TMUX', 7]) {
    await assert.rejects(r.conversationCreate({ adapter }, {}), (e) => e.status === 400 && /"adapter" is "tmux" or absent/.test(e.message), String(adapter));
  }
  assert.equal(r.sent.length, 1, 'nothing was made for a refused one');
  assert.equal((await r.conversationCreate({ adapter: null }, {})).adapter, 'stream-json', 'null is absent');
  // Mutations: drop the check (acp is made); pass any value through (acp is sent); newConversation ignores the pin
  // (stream-json is sent for the sign-in).
});

test('the create and workspace answers carry the flag agents-api wrote, and an older agents-api is said and still started on the setting', async() => {
  const r = rig();
  const created = await r.conversationCreate({ prompt: 'FAKE hi' }, {});
  const ws = await r.wsConversation('ws-one', { find: 'none', cli: 'agy', prompt: 'FAKE hi' });

  assert.equal(created.adapter, 'stream-json');
  assert.equal(ws.adapter, 'acp');
  assert.deepEqual(r.logs, [], 'nothing to say when it wrote what was asked');

  // An agents-api from before adapter-at-birth answers no flag: the answer says none, the log says so, and a started
  // one is still started on its owner's setting, which that agents-api applies.
  const old = rig({ wrote: () => undefined });
  const before = await old.conversationCreate({ start: true }, {});

  assert.equal(before.adapter, '');
  assert.deepEqual(old.started, [[before.id, 'claude', 'stream-json']]);
  assert.match(old.logs.join('\n'), new RegExp(`conversation ${ before.id }: made stream-json, and agents-api did not hear adapter-at-birth`));
  // Said as '' in the workspace answer too, never left out (plan 8.1): '' tells an older agents-api from no field at all.
  assert.equal((await old.wsConversation('ws-one', { find: 'none', prompt: 'FAKE hi' })).adapter, '');
  // One that wrote something else is said too, and answered as written.
  const other = rig({ wrote: () => 'tmux' });

  assert.equal((await other.conversationCreate({}, {})).adapter, 'tmux');
  assert.match(other.logs.join('\n'), /made stream-json, and agents-api wrote "tmux"/);

  // POST /workspaces always has it: a new conversation's as wsConversation answered it, '' for one found (its flag is
  // on its listing row) or none written.
  assert.match(slice('workspaceRequest'), /\n {8}adapter: {2}conversation\.adapter \|\| '',\n/);
  // C's own test pins the start's call (chat-adapter-client.test.mjs).
  assert.match(slice('conversationCreate'), /const adapter = born\.asked;\n\n {4}started = await conversationPaneStart\(id, launch\.cli, \{ adapter \}\)/);
  // And the spec says both.
  assert.match(openapi, /`\{ id, title, workspace, cli, model, effort, mode, adapter, started, prepared\?, queued\? \}`/);
  assert.match(openapi, /conversation: \{id, title, cli\?, adapter, reused, delivery\}/);
  assert.match(openapi, /`adapter` is always there/);
  assert.match(openapi, /`adapter: "tmux"` asks for a terminal whatever the setting/);
  // Mutations: answer the asked adapter instead of the written one (the old agents-api's '' fails); drop `adapter` from
  // either answer, or leave it out when empty (today's build); start with `born.adapter` (the old agents-api's start
  // gets none); drop the log.
});

// ── B2 and B4: starting a conversation ─────────────────────────────────────────────────────────

/** A top-level statement of server.mjs that starts with `head`: its one line, or to the `};` that closes it. */
function block(head) {
  const start = server.indexOf(`\n${ head }`) + 1;
  const line = server.slice(start, server.indexOf('\n', start));

  assert.ok(start > 0, `server.mjs has no ${ head }`);

  return line.endsWith(';') ? line : server.slice(start, server.indexOf('\n', server.indexOf('\n}', start) + 1));
}

const T0 = Date.parse('2026-12-16T22:00:00Z');

/**
 * server.mjs's starts, as they ship, over a fake agents-api: wsStartPane, conversationPaneStart and paneStartAdapter, every
 * caller of them, and the setup's two steps that start and deliver. `features` is the `X-State-Features` agents-api says;
 * `starts(payload)` answers a `/conversations/start` (an Error is thrown as the supervisor throws a refusal); `panes`
 * answers `/conversations/pane` look by look; `types(payload)` answers `/conversations/type`. A clock of its own: the
 * setup's 3s between looks moves it, and nothing sleeps.
 */
function startRig({
  features = 'adapter-at-birth', acting = { person: WITH_RECORD }, settings = new Map(), held = new Map(),
  starts = (payload) => ({ ok: true, started: true, adapter: payload.adapter || 'tmux', first: 'none' }),
  panes = [], types = () => ({ ok: true, said: 'SENT' }),
} = {}) {
  const clock = { at: T0 };
  const writes = [];
  const prefsRead = [];
  const patient = [];
  const ring = [];
  let n = 0;
  const client = {
    hasFeature: (name) => features.split(/[\s,]+/).includes(name),
    patiently:  async(what, fn, opts = {}) => {
      patient.push([what, typeof opts.onHold]);

      return fn();
    },
  };
  const stubs = {
    agentsApiHere:  () => client,
    AGENTS_API_HOLD_PATIENCE_MS: 0,
    agentsApiWrite: async(route, payload) => {
      writes.push([route, payload]);
      if (route === '/conversations/new') {
        const id = payload.workspace ? `p-${ payload.workspace }-${ ++n }` : `agent-${ ++n }`;

        return {
          ok: true, id, title: payload.title || '', adapter: payload.adapter,
        };
      }
      const answer = route === '/conversations/start' ? starts(payload) : route === '/conversations/type' ? types(payload) : { ok: true };

      if (answer instanceof Error) {
        throw answer;
      }

      return answer;
    },
    agentsApi: async() => ({ ok: true, ...(panes.length ? panes.shift() : { alive: true, agent: true, queued: false }) }),
    partsPerson:          () => acting.person,
    prefsWrites:          {
      read: async(owner) => {
        prefsRead.push(owner);

        return { prefs: settings.get(owner) ? { chatAdapter: settings.get(owner) } : {} };
      },
    },
    agentsHeldFor:        () => ({ conversations: held }),
    people:               {
      run: async(person, fn) => {
        const was = acting.person;

        acting.person = person;
        try {
          return await fn();
        } finally {
          acting.person = was;
        }
      },
    },
    CONVERSATION_ID:      new RegExp(`^${ CONV_ID_PATTERN }$`),
    conversationProject,
    failure,
    paneStartStatus:      () => 502,
    conversationRowFor:   async() => null,
    capacity:             openCapacity,
    CAPACITY_ALONE_MS:    0,
    conversationsRing:    (id) => ring.push(id),
    conversationsListFresh: async() => {},
    console:              { log: () => {}, error: () => {} },
    // A fork's and an automation's.
    conversationText,
    CONVERSATION_TITLE_MAX,
    forkTitle:            (title) => `Fork of ${ title }`,
    CONVERSATION_FORK_MS: 150_000,
    markOrigin:           async() => {},
    endHeldConversation:  async() => true,
    queueFirstMessage:    async(id, text) => text,
    autoPath:             (...parts) => `/fake/${ parts.join('/') }`,
    autoDirInPod:         () => '/fake/automations',
    fs:                   { mkdirSync: () => {}, writeFileSync: () => {} },
    path,
    autoPodFor:           async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-x' } }),
    autoCredential:       async() => '',
    wsPersonId:           async() => '',
    updateAutoRun:        () => {},
    actionOf:             () => 'agent',
    fillTemplate:         (text) => text,
    runVars:              () => ({}),
    chownTree:            () => {},
    // The setup's.
    setupToStart,
    setupToConfirm,
    DELIVERY_WAIT_MS:     120_000,
    unqueueMessage:       async(id) => writes.push(['unqueue', { id }]),
    Date:                 class extends Date {
      constructor(...a) {
        super(...(a.length ? a : [clock.at]));
      }

      static now() {
        return clock.at;
      }
    },
    setTimeout:           (fn, ms) => {
      clock.at += ms;
      fn();
    },
  };
  const code = [
    block('const PANE_START_WAIT_MS ='), block('const ADAPTERS_STRUCTURED ='), block('const PANE_SEND_FAILURE = {'),
    ...['paneWrite', 'wsStartPane', 'paneStartAdapter', 'preferredAdapterFor', 'conversationAdapterFor', 'conversationPaneStart', 'conversationCli',
      'conversationStartedAdapter', 'conversationStart', 'conversationStartNow', 'personPodConversationStart', 'startAutoRun', 'newConversation', 'conversationFork', 'typeIntoPane', 'paneOf', 'firstMessageState',
      'wsSetupPane', 'wsFirstMissed', 'saidError'].map(slice),
    block('const WS_STEPS = {'),
  ].join('\n');
  const made = built(stubs, code, ['conversationStart', 'conversationPaneStart', 'personPodConversationStart', 'startAutoRun', 'conversationFork', 'WS_STEPS']);
  const started = () => writes.filter(([route]) => route === '/conversations/start').map(([, payload]) => payload);

  return {
    ...made, writes, started, prefsRead, patient, clock,
  };
}

/** A setup on its conversation step, with `entries` queued to start: `{ id, title, cli }`. */
function setupWith(entries) {
  const record = newSetup(setupRequest({ name: 'ws-one', repo: 'rancher/dashboard' }), { name: 'ws-one', created: false });

  for (const e of entries) {
    addConversation(record, { id: e.id, title: e.title || '', delivery: 'queued' }, { prompt: 'FAKE review it', cli: e.cli || '' });
  }

  return record;
}

test('every start asks for its owner\'s runtime, and only of an agents-api that says adapter-at-birth', async() => {
  for (const features of ['adapter-at-birth', 'something-else, adapter-at-birth', '', 'adapter-at-death']) {
    const heard = features.split(/[\s,]+/).includes('adapter-at-birth');
    const held = new Map([['p-ws-one-7', { cli: 'agy' }]]);
    const r = startRig({ features, held });
    const record = setupWith([{ id: 'p-ws-one-3', title: 'Review #3' }, { id: 'p-ws-one-4', title: 'Fix #4', cli: 'agy' }]);

    // The page's start (P-14, Start on a conversation that has not run): the CLI asked, else its listing row's, else claude.
    await r.conversationStart('agent-5', { cli: 'agy' });
    await r.conversationStart('agent-6', {});
    await r.conversationStart('p-ws-one-7', {});
    // A person's own pod, started for what waited on it (multi-user P3).
    await r.personPodConversationStart(NO_RECORD, { id: 'agent-8' });
    // An automation's run, and a fork.
    await r.startAutoRun({ name: 'fake-auto', prompt: 'FAKE do it' }, { id: 'run-1', trigger: 'manual', startedAt: '2026-12-16T22:00:00Z' });
    await r.conversationFork('agent-5', { cli: 'agy' });
    // A setup's conversations (P-8 to P-12), and one restarted because its pane went before it read its message.
    await r.WS_STEPS.conversation(record, () => {});
    const restarted = setupWith([{ id: 'p-ws-one-9', title: 'Review #9' }]);

    restarted.conversations[0].startedAt = new Date(T0).toISOString();
    const looks = startRig({ features, panes: [{ alive: false }, { alive: true, queued: false }] });

    await looks.WS_STEPS.delivered(restarted, () => {});

    const got = [...r.started(), ...looks.started()].map((p) => [p.id, p.adapter]);

    assert.deepEqual(got, [
      ['agent-5', 'acp'], ['agent-6', 'stream-json'], ['p-ws-one-7', 'acp'], ['agent-8', 'stream-json'], ['agent-1', 'stream-json'],
      ['agent-2', 'acp'], ['p-ws-one-3', 'stream-json'], ['p-ws-one-4', 'acp'], ['p-ws-one-9', 'stream-json'],
    ].map(([id, adapter]) => [id, heard ? adapter : undefined]), `${ features || 'none said' }: ${ JSON.stringify(got) }`);
    // Asked of none at all, not as '', when it is not heard: an older agents-api reads a key as the ask.
    assert.ok(heard || [...r.started(), ...looks.started()].every((p) => !('adapter' in p)), features);
    // The background starts still wait out a rollout's window: the person's pod's, the automation's and the setup's two;
    // and since chats P1 W5 the automation's making, queueing and marking as well.
    assert.deepEqual(r.patient.map(([what]) => what), [
      '/conversations/start', '/conversations/new', '/conversations/queue', '/conversations/origin', ...Array(3).fill('/conversations/start'),
    ]);
  }
  // Mutations: pass it regardless of the feature (the unheard runs get adapters); read the feature off a substring
  // ('adapter-at-death' passes); drop the listing row's CLI (p-ws-one-7 is stream-json); `cli || 'claude'` before the
  // listing (the same); pass `''` rather than no key.
});

test('the runtime a start asks for is its owner\'s setting, read on each start, and a just-made conversation\'s goes as it was made', async() => {
  const acting = { person: WITH_RECORD };
  const settings = new Map([[NO_RECORD.owner, 'tmux']]);
  const r = startRig({ acting, settings });

  await r.conversationStart('agent-1', {});
  acting.person = NO_RECORD;
  await r.conversationStart('agent-2', {});
  settings.set(NO_RECORD.owner, 'structured');
  await r.conversationStart('agent-3', { cli: 'agy' });
  acting.person = WITH_RECORD;
  settings.set(WITH_RECORD.owner, 'tmux');
  await r.conversationStart('agent-4', {});
  assert.deepEqual(r.started().map((p) => p.adapter), ['stream-json', 'tmux', 'acp', 'tmux'], 'each owner\'s own, as it is now');
  assert.deepEqual(r.prefsRead, [WITH_RECORD.owner, NO_RECORD.owner, NO_RECORD.owner, WITH_RECORD.owner]);

  // conversationCreate's start of the conversation it has just made asks for what it was made with (B1), whatever was
  // heard: an older agents-api is told it too, since there is no history for it to cut.
  for (const features of ['adapter-at-birth', '']) {
    const made = startRig({ features, settings: new Map([[WITH_RECORD.owner, 'tmux']]) });

    await made.conversationPaneStart('agent-20', 'claude', { adapter: 'stream-json' });
    await made.conversationPaneStart('p-ws-one-21', '', { adapter: 'tmux' });
    assert.deepEqual(made.started().map((p) => p.adapter), ['stream-json', 'tmux'], features || 'none said');
    assert.deepEqual(made.prefsRead, [], 'and reads no setting');
  }
  // Mutations: keep the first answer for the process (agent-2 stays stream-json); read the defaults' person (the one
  // with no record is nobody); ask of the setting over an explicit adapter (agent-20 becomes tmux).
});

test('the supervisor hears X-State-Features from every kind of answer, and a refusal keeps what agents-api said with it', async() => {
  const answers = [];
  const client = agentsApiSupervisor({
    url:    'http://agents-api.fake',
    holder: () => true,
    log:    () => {},
    exec:   async() => ({ out: 'token 0123456789abcdef' }),
    fetch:  async(url) => {
      const a = answers.shift();

      return new Response(JSON.stringify(a.body || { ok: true, version: AGENTS_API_VERSION }), {
        status:  a.status || 200,
        headers: {
          'x-state-api': String(AGENTS_API_VERSION), 'x-state-seed': '..a', 'content-type': 'application/json', ...(a.features === undefined ? {} : { 'x-state-features': a.features }),
        },
      });
    },
  });

  // A read.
  answers.push({ features: 'adapter-at-birth' });
  await client.call('/healthz');
  assert.equal(client.hasFeature('adapter-at-birth'), true);
  assert.equal(client.report().features, 'adapter-at-birth');
  // A process that says nothing is an older one: none.
  answers.push({});
  await client.call('/healthz');
  assert.equal(client.hasFeature('adapter-at-birth'), false);
  // A write, and a pass-through for a page.
  answers.push({ features: 'adapter-at-birth' });
  await client.write('/conversations/new', { workspace: 'ws-one' });
  assert.equal(client.hasFeature('adapter-at-birth'), true);
  answers.push({});
  await client.relay('/conversations');
  assert.equal(client.hasFeature('adapter-at-birth'), false);
  answers.push({ features: 'adapter-at-birth' });
  await client.relay('/conversations');
  assert.equal(client.hasFeature('adapter-at-birth'), true);
  assert.equal(client.hasFeature('adapter'), false, 'a whole name, not a part of one');
  assert.match(openapi, /`features` is what the process that answered last says it does beyond/);
  assert.match(openapi, /hasToken, answeredAt, lastStart, lastError, errorAt, retryAt, features, restartHeld, stream, listing \}/);

  // A start that did not attach (A2, CC-2): its 500 says what runs and where its first message is, and the error keeps it.
  const said = {
    ok: false, error: 'FAKE the runtime did not attach', id: 'agent-1', adapter: 'stream-json', first: 'failed', firstError: 'FAKE gone', code: 'resume-failed',
  };

  answers.push({ status: 500, body: said, features: 'adapter-at-birth' });
  const refused = await client.write('/conversations/start', { id: 'agent-1' }).then(() => null, (e) => e);

  assert.equal(refused?.status, 500);
  assert.equal(refused.message, 'FAKE the runtime did not attach');
  assert.deepEqual(refused.answer, said);
  // Mutations: drop `features` from ask (the read never hears it); from relayOnce (the pass-through keeps the last);
  // keep it when nothing is said (the older one still has it); `includes` on the whole string (`adapter` matches);
  // drop `error.answer`.
});

test('an upgrade hears X-State-Features from the head it reads', async() => {
  const net = await import('node:net');
  const crypto = await import('node:crypto');
  const heads = [
    (accept) => `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${ accept }\r\nX-State-API: ${ AGENTS_API_VERSION }\r\nX-State-Features: adapter-at-birth\r\n\r\n`,
    () => `HTTP/1.1 409 Conflict\r\nX-State-API: ${ AGENTS_API_VERSION }\r\nContent-Type: application/json\r\nContent-Length: 17\r\n\r\n{"error":"FAKE"}\n`,
  ];
  const sockets = [];
  const server = net.createServer((socket) => {
    let got = '';

    sockets.push(socket);

    socket.on('data', (chunk) => {
      got += chunk.toString('latin1');
      if (!got.includes('\r\n\r\n')) {
        return;
      }
      const key = /Sec-WebSocket-Key: (\S+)/.exec(got)[1];
      const accept = crypto.createHash('sha1').update(`${ key }258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');

      socket.write(heads.shift()(accept));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const client = agentsApiSupervisor({
      url:    `http://127.0.0.1:${ server.address().port }`,
      holder: () => false,
      log:    () => {},
      exec:   async() => ({ out: '' }),
      dial:   (options) => net.connect(options),
    });
    const up = await client.upgrade('/conversations/chat?id=agent-1');

    sockets.push(up.socket);
    assert.equal(up.status, 101);
    assert.equal(client.hasFeature('adapter-at-birth'), true);
    const refused = await client.upgrade('/conversations/chat?id=agent-1');

    assert.equal(refused.status, 409);
    assert.equal(client.hasFeature('adapter-at-birth'), false, 'a refusal that says none is an older one');
  } finally {
    sockets.forEach((s) => s?.destroy());
    server.close();
  }
  // Mutations: drop `features` from the head, the 101 or the refusal.
});

test('a setup\'s first message waits while agents-api still holds it queued, and is typed in only after the wait', async() => {
  // Structured: alive from the start, the message queued until the CLI has it (A2), three looks, then taken.
  const r = startRig({ panes: [{ alive: true, queued: true }, { alive: true, queued: true }, { alive: true, queued: true }, { alive: true, queued: false }] });
  const record = setupWith([{ id: 'p-ws-one-1', title: 'Review #1' }]);

  await r.WS_STEPS.conversation(record, () => {});
  await r.WS_STEPS.delivered(record, () => {});
  assert.equal(record.conversations[0].takenAt, new Date(T0 + 9_000).toISOString(), 'taken at the fourth look, when the queue was empty');
  assert.equal(record.conversations[0].delivery, 'queued', 'taken off the queue, not typed');
  assert.deepEqual(r.writes.filter(([route]) => route !== '/conversations/start'), []);

  // Still queued at the end of the wait: typed in, and taken off the queue once the CLI has it (SENT).
  const late = startRig({ panes: Array.from({ length: 60 }, () => ({ alive: true, queued: true })) });
  const waited = setupWith([{ id: 'p-ws-one-2', title: 'Review #2' }]);
  const said = [];

  await late.WS_STEPS.conversation(waited, () => {});
  await late.WS_STEPS.delivered(waited, (note) => said.push(note));
  assert.equal(waited.conversations[0].delivery, 'typed');
  assert.deepEqual(late.writes.filter(([route]) => route !== '/conversations/start').map(([route]) => route), ['/conversations/type', 'unqueue']);
  assert.equal(late.clock.at - T0, 120_000, 'after the whole wait');
  assert.deepEqual(said, ['waiting for Review #2 to take its first message', 'Review #2 started without reading its first message; typing it in']);
  // Mutation: paneOf's `queued` stubbed false, as agents-api answered a structured chat before A2 (taken at once).
});

test('a setup says a first message its agent did not get in the designer\'s words, and keeps a terminal\'s words for a terminal', async() => {
  const MISSED = 'Review #1 did not get its first message, so it is still waiting.';
  const fresh = () => setupWith([{ id: 'p-ws-one-1', title: 'Review #1' }]);

  // A start whose agent did not get its first message (A2's `first: 'failed'`): a note, and the step goes on to delivered.
  const notes = [];
  const r = startRig({ starts: (p) => ({ ok: true, started: true, adapter: p.adapter, first: 'failed', firstError: 'FAKE' }) });
  const record = fresh();

  await r.WS_STEPS.conversation(record, (note) => notes.push(note));
  assert.deepEqual(notes, ['starting Review #1', 'Review #1 did not get its first message, so it is still waiting'], 'a note has no period of its own');
  assert.ok(record.conversations[0].startedAt);
  assert.equal(record.conversations[0].adapter, 'stream-json', 'what runs, kept for the words a later failure is said in');

  // One that did not attach, and said so (A2's 500, CC-2): the step fails in the same words, and is tried again.
  const refusal = Object.assign(new Error('FAKE resume failed'), {
    status: 500, upstream: 500, answer: {
      ok: false, error: 'FAKE resume failed', id: 'p-ws-one-1', adapter: 'stream-json', first: 'failed', code: 'resume-failed',
    },
  });
  const refused = fresh();

  // Said for the person as well as for logs (surprise 5): the stage quotes `said`, never `error`.
  await assert.rejects(startRig({ starts: () => refusal }).WS_STEPS.conversation(refused, () => {}), (e) => e.message === MISSED && e.said === MISSED);
  assert.equal(refused.conversations[0].startedAt, null, 'not started: started again on the retry');
  assert.equal(refused.conversations[0].adapter, 'stream-json');
  // Any other refusal is said as it was.
  const other = Object.assign(new Error('tmux would not start the pane'), { status: 409, answer: { ok: false, error: 'tmux would not start the pane' } });

  await assert.rejects(startRig({ starts: () => other }).WS_STEPS.conversation(fresh(), () => {}), (e) => e === other);

  // Typed in at the end of the wait, and agents-api answered 500: the agent did not get it, and it is still queued.
  const typed = fresh();
  const t = startRig({
    panes: Array.from({ length: 60 }, () => ({ alive: true, queued: true })),
    types: () => Object.assign(new Error('FAKE the CLI did not take the turn'), { status: 500, upstream: 500 }),
  });

  await t.WS_STEPS.conversation(typed, () => {});
  await assert.rejects(t.WS_STEPS.delivered(typed, () => {}), (e) => e.message === MISSED && e.said === MISSED);
  assert.ok(!t.writes.some(([route]) => route === 'unqueue'), 'left queued');
  assert.equal(typed.conversations[0].delivery, 'queued');
  // A held restart or a rollout is not that: it stays the error it was, for the setup to wait out.
  const holdErr = Object.assign(new Error('Workbench is updating.'), { status: 503, notYet: 'held' });
  const h = startRig({ panes: Array.from({ length: 60 }, () => ({ alive: true, queued: true })), types: () => holdErr });
  const holding = fresh();

  await h.WS_STEPS.conversation(holding, () => {});
  await assert.rejects(h.WS_STEPS.delivered(holding, () => {}), (e) => e === holdErr && e.said === undefined);
  // Typed in and refused some other way: the pane's own answer is for the log, and the person is told in words.
  const odd = fresh();
  const o = startRig({ panes: Array.from({ length: 60 }, () => ({ alive: true, queued: true })), types: () => ({ ok: true, said: 'FAKE-CODE' }) });

  await o.WS_STEPS.conversation(odd, () => {});
  await assert.rejects(o.WS_STEPS.delivered(odd, () => {}), (e) => e.message === 'Review #1 never took its first message, and sending it again failed: FAKE-CODE.'
    && e.said === 'Review #1 never took its first message, and sending it again failed: the agent did not answer.');

  // Its agent keeps stopping before it reads the message: a structured conversation will not stay running, a terminal's
  // pane will not stay up.
  for (const [adapter, words] of [
    ['stream-json', 'Review #1 will not stay running, so its first message is still waiting.'],
    ['acp', 'Review #1 will not stay running, so its first message is still waiting.'],
    ['tmux', 'Review #1\'s pane will not stay up, so its first message is still waiting.'],
  ]) {
    const dying = fresh();
    const d = startRig({ starts: () => ({ ok: true, started: true, adapter, first: 'none' }), panes: Array.from({ length: 10 }, () => ({ alive: false })) });

    await d.WS_STEPS.conversation(dying, () => {});
    await assert.rejects(d.WS_STEPS.delivered(dying, () => {}), (e) => e.message === words && e.said === words, adapter);
    assert.equal(d.started().length, 4, 'started, then again three times');
  }
  // An entry from before this (no `adapter` kept) is said as a terminal's, as it was; one restart that says its
  // runtime is enough to say it as one.
  const older = fresh();

  older.conversations[0].startedAt = new Date(T0).toISOString();
  await assert.rejects(startRig({ starts: () => ({ ok: true, started: true }), panes: Array.from({ length: 10 }, () => ({ alive: false })) })
    .WS_STEPS.delivered(older, () => {}), /'s pane will not stay up/);
  const learnt = fresh();

  learnt.conversations[0].startedAt = new Date(T0).toISOString();
  await assert.rejects(startRig({ panes: Array.from({ length: 10 }, () => ({ alive: false })) }).WS_STEPS.delivered(learnt, () => {}), /will not stay running/);
  // Mutations: treat any typing answer as SENT (`.catch(() => 'SENT')`: no failure, and unqueued); one string for both
  // runtimes; drop the note on `first: 'failed'`; keep the period on the note; let the 500's `first` go unread (the
  // refusal's words); map every typing failure to the words (the hold's 503 becomes it); keep no adapter from the start.
});

test('a message for an open structured conversation that its agent did not get is said in Workbench\'s words; a terminal\'s failure is said as it was', async() => {
  const failed = Object.assign(new Error('FAKE stream-json: the CLI is gone'), { status: 500, upstream: 500 });
  const wsConversationFor = (adapter) => built({
    conversationsIn:   async() => [{ id: 'p-ws-1', title: 'Review #9' }],
    paneAlive:         async() => true,
    conversationRowFor: async() => ({ state: 'idle', ...(adapter ? { adapter } : {}) }),
    capacity:          openCapacity,
    partsPerson:       () => null,
    stageContext:      async() => {},
    queueFirstMessage: async() => assert.fail('a failure to send is not queued'),
    typeIntoPane:      async() => Promise.reject(failed),
    newConversation:   async() => assert.fail('nothing new is made'),
    launchOfAsk:       async() => assert.fail('nothing new is made'),
    failure,
    isDiscussion:      () => false,
    pickConversation:  (own) => own[0],
    locationSlug:      (x) => x,
    CONV_ID_PATTERN,
  }, [block('const CONVERSATION_ID ='), block('const ADAPTERS_STRUCTURED ='), block('const PANE_SEND_FAILURE = {'), slice('wsConversation')].join('\n'), ['wsConversation']).wsConversation;
  const send = { find: 'any', open: 'send', prompt: 'FAKE new commits' };

  for (const adapter of ['stream-json', 'acp']) {
    await assert.rejects(wsConversationFor(adapter)('ws', send), (e) => e.message === 'The message could not be sent to Review #9: the agent didn\'t get the message.', adapter);
  }
  await assert.rejects(wsConversationFor('')('ws', send), (e) => e === failed, 'a terminal\'s 500 is agents-api\'s own words, as before');
  // Mutations: map every 500 (the terminal's becomes it); drop NOTGIVEN's words (the code is said).
});

test('B3: a start\'s answer says the runtime agents-api started, so the page takes its road without waiting for the listing', async() => {
  const answers = {
    'agent-1': { id: 'agent-1', started: true, adapter: 'stream-json', first: 'none' },
    'agent-2': { id: 'agent-2', started: true, adapter: 'acp', first: 'none' },
    'agent-3': { id: 'agent-3', started: true, adapter: 'tmux', first: 'none', fallback: 'this pod cannot run acp conversations' },
    'agent-4': { id: 'agent-4', started: true, adapter: 'tmux', first: 'none' },
    // From before adapter-at-birth: it does not say.
    'agent-5': { id: 'agent-5', started: true },
    'agent-6': { id: 'agent-6', started: true, adapter: 'FAKE-weird' },
  };
  const r = rig({ startAnswer: (id) => answers[id] });

  assert.deepEqual(await r.conversationStart('agent-1', {}), { id: 'agent-1', started: true, adapter: 'stream-json' });
  assert.deepEqual(await r.conversationStart('agent-2', { cli: 'agy' }), { id: 'agent-2', started: true, adapter: 'acp' });
  assert.deepEqual(await r.conversationStart('agent-3', {}), {
    id: 'agent-3', started: true, adapter: 'tmux', fallback: 'this pod cannot run acp conversations',
  }, 'a structured start that fell back says so');
  assert.deepEqual(await r.conversationStart('agent-4', {}), { id: 'agent-4', started: true, adapter: 'tmux' });
  assert.deepEqual(await r.conversationStart('agent-5', {}), { id: 'agent-5', started: true }, 'not said is left out: the page keeps what it knew');
  assert.deepEqual(await r.conversationStart('agent-6', {}), { id: 'agent-6', started: true }, 'nor anything that is not a runtime');
});

test('B3: a create that starts its conversation answers the runtime it started, which a fallback makes differ from the flag', async() => {
  const fell = rig({ startAnswer: (id) => ({ id, started: true, adapter: 'tmux', fallback: 'FAKE no adapters' }) });
  const made = await fell.conversationCreate({ start: true }, {});

  assert.deepEqual([made.adapter, made.fallback, made.started], ['tmux', 'FAKE no adapters', true], 'the flag said stream-json');
  const ran = rig({ startAnswer: (id) => ({ id, started: true, adapter: 'stream-json' }) });

  assert.equal((await ran.conversationCreate({ start: true }, {})).adapter, 'stream-json');
  const old = rig({ startAnswer: (id) => ({ id, started: true }) });

  assert.equal((await old.conversationCreate({ start: true }, {})).adapter, 'stream-json', 'an older agents-api: the flag, as before');
  const notStarted = rig({ startAnswer: () => assert.fail('not started') });
  const unstarted = await notStarted.conversationCreate({}, {});

  assert.deepEqual([unstarted.adapter, 'fallback' in unstarted, unstarted.started], ['stream-json', false, false]);
});
