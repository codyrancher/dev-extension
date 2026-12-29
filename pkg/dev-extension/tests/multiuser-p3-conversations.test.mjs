// Multi-user phase 3, P3.4 (designs/multi-user/phase3-plan.md, 2.5): conversations per pod. agents-api.mjs keeps one
// supervisor per person's pod, each with its own URL, token and backoff, and never execs into a stopped one;
// agents-listing.mjs merges every pod's held list with each row's owner and key, lists a stopped pod's conversations
// as resting, and gives GET /me/agent's `busy` (person-pod.mjs) every conversation's title and state. The routes and
// the loops that use them are server.mjs's (builder A, its own tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  agentsApiPods, agentsApiSupervisor, agentsApiUrlOf, AGENTS_API_URL, AGENTS_API_VERSION,
} from '../dev-api/agents-api.mjs';
import {
  agentsListingApply, agentsListingInWorkspaces, agentsListingKey, agentsListingMerge, agentsListingRow, agentsListingTurns,
} from '../dev-api/agents-listing.mjs';
import { personPodBusy } from '../dev-api/person-pod.mjs';

const NS_A = 'dev-u-u-fakea';
const NS_C = 'dev-u-u-fakec';

/**
 * Pods by URL, each answering with its own token only, after an exec in it printed that token; `/conversations/one`
 * answers the conversation it holds under the id asked for.
 */
function fakeCluster(pods) {
  const execs = [];
  const asked = [];
  const fetch = async(url, init) => {
    const at = new URL(url);
    const pod = pods[at.origin];

    asked.push(at.origin);
    if (!pod?.up) {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    }
    const headers = { 'x-state-api': String(AGENTS_API_VERSION) };

    if (init.headers['x-state-token'] !== pod.token) {
      return new Response(JSON.stringify({ version: AGENTS_API_VERSION, error: 'No.' }), { status: 401, headers });
    }
    const id = at.searchParams.get('id');

    return new Response(JSON.stringify({
      version: AGENTS_API_VERSION, ok: true, service: { pid: 7 }, conversation: pod.conversations[id] || null,
    }), { status: 200, headers });
  };
  const execIn = (origin) => async(verb) => {
    execs.push(`${ origin } ${ verb }`);
    pods[origin].up = true;

    return { pod: origin, out: `state-api started (7) on 8111\ntoken ${ pods[origin].token }\n` };
  };

  return {
    fetch, execIn, execs, asked,
  };
}

function podsOf(cluster, running = () => true) {
  return agentsApiPods({
    make: ({ url, person }) => agentsApiSupervisor({
      url, fetch: cluster.fetch, exec: cluster.execIn(new URL(url).origin), running: () => running(person), sleep: async() => {},
    }),
  });
}

const origin = (namespace) => new URL(agentsApiUrlOf(namespace)).origin;

test('two pods both holding agent-1: each person\'s read reaches their own pod, with its own token', async() => {
  const pods = {
    [origin(NS_A)]: { token: 'aa'.repeat(32), up: false, conversations: { 'agent-1': { id: 'agent-1', title: 'FAKE A\'s first' } } },
    [origin(NS_C)]: { token: 'cc'.repeat(32), up: false, conversations: { 'agent-1': { id: 'agent-1', title: 'FAKE C\'s first' } } },
  };
  const cluster = fakeCluster(pods);
  const supervisors = podsOf(cluster);
  const a = supervisors.of('u-fakea', NS_A);
  const c = supervisors.of('u-fakec', NS_C);

  assert.equal((await a.call('/conversations/one?id=agent-1')).conversation.title, 'FAKE A\'s first');
  assert.equal((await c.call('/conversations/one?id=agent-1')).conversation.title, 'FAKE C\'s first');
  assert.deepEqual(cluster.execs, [`${ origin(NS_A) } start`, `${ origin(NS_C) } start`], 'each token learned by an exec into its own pod');
  assert.notEqual(a, c);
  assert.equal(supervisors.of('u-fakea', NS_A), a, 'one supervisor per pod, held');
  assert.deepEqual(Object.keys(supervisors.report()), ['u-fakea', 'u-fakec']);
  assert.equal(supervisors.report()['u-fakec'].url, agentsApiUrlOf(NS_C));

  assert.equal(agentsApiUrlOf(NS_A), 'http://agents-api.dev-u-u-fakea.svc:8111');
  assert.equal(agentsApiUrlOf('dev-agents'), AGENTS_API_URL, 'the adopted pod keeps its Service');
  assert.equal(supervisors.of('', NS_A), null, 'nobody has no pod');
  assert.equal(supervisors.of('u-fakea', 'Not A Namespace'), null);

  // The document keys them apart and says whose each is; the adopted pod's rows keep their ids and stamped owners.
  const held = (conversations, rev) => agentsListingApply(null, { full: true, rev, conversations }).held;
  const merged = agentsListingMerge([
    { owner: 'fake-a', held: held([{ id: 'agent-1', rev: 2, state: 'idle' }], 1) },
    { owner: 'fake-c', held: held([{ id: 'agent-1', rev: 3, state: 'working' }], 1) },
    { owner: 'fake-old', adopted: true, held: held([{ id: 'agent-1', rev: 4, state: 'idle', owner: 'fake-stamped' }], 1) },
  ]);

  assert.deepEqual(merged.map((r) => [r.key, r.owner, r.state]), [
    ['agent-1@fake-a', 'fake-a', 'idle'], ['agent-1@fake-c', 'fake-c', 'working'], ['agent-1', 'fake-stamped', 'idle'],
  ]);
  assert.equal(agentsListingRow(merged[1]).owner, 'fake-c', 'the row the fold writes says whose it is');
  assert.equal(agentsListingKey('agent-1', '', false), 'agent-1');
  // Mutation: one supervisor for every person (resolve by id alone) - C's read answers A's title.
});

test('a stopped pod is not exec\'d or asked, and its conversations list as resting', async() => {
  const pods = { [origin(NS_C)]: { token: 'cc'.repeat(32), up: false, conversations: {} } };
  const cluster = fakeCluster(pods);
  let up = false;
  const supervisors = podsOf(cluster, () => up);
  const c = supervisors.of('u-fakec', NS_C);

  await assert.rejects(c.call('/conversations'), (e) => e.status === 503 && e.stopped === true && /stopped/.test(e.message));
  await assert.rejects(c.write('/conversations/type', { id: 'agent-1', text: 'FAKE' }), (e) => e.stopped === true);
  assert.equal((await c.relay('/sessions')).code, 'stopped');
  assert.equal((await c.upgrade('/conversations/terminal?id=agent-1')).code, 'stopped');
  assert.match(await c.follow('/conversations/stream', () => {}), /stopped/);
  assert.deepEqual(cluster.execs, [], 'no exec into a stopped pod');
  assert.deepEqual(cluster.asked, [], 'and nothing asked of it');
  assert.equal(c.report().running, false);

  // A pod that stops while a read is on its way is not exec'd for the failure either.
  up = true;
  const racing = agentsApiSupervisor({
    url:   agentsApiUrlOf(NS_C),
    fetch: async() => {
      up = false;
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    },
    exec:    cluster.execIn(origin(NS_C)),
    running: () => up,
  });

  await assert.rejects(racing.call('/conversations'));
  assert.deepEqual(cluster.execs, []);

  const held = agentsListingApply(null, {
    full: true, rev: 1, conversations: [{ id: 'agent-1', rev: 1, state: 'working', alive: true, subagents: 2 }, { id: 'agent-2', rev: 1, state: 'none' }],
  }).held;
  const [working, never] = agentsListingMerge([{ owner: 'fake-c', held, running: false }]);

  assert.deepEqual([working.state, working.alive, working.resting, working.subagents], ['idle', false, true, 0]);
  assert.equal(never.state, 'none', 'never opened stays so');
  assert.equal(agentsListingMerge([{ owner: 'fake-c', held }])[0].state, 'working', 'a running pod\'s stand as heard');
  // Mutation: exec anyway (drop call's stopped check) - the first test's execs are not empty.
});

test('an automation for a stopped pod waits for the start it asked for, then reaches its owner\'s pod', async() => {
  const adopted = { token: 'dd'.repeat(32), up: true, conversations: {} };
  const own = { token: 'cc'.repeat(32), up: false, conversations: { 'agent-4': { id: 'agent-4', title: 'FAKE run' } } };
  const cluster = fakeCluster({ [new URL(AGENTS_API_URL).origin]: adopted, [origin(NS_C)]: own });
  let up = false;
  let waited = 0;
  const c = agentsApiSupervisor({
    url:     agentsApiUrlOf(NS_C),
    fetch:   cluster.fetch,
    exec:    cluster.execIn(origin(NS_C)),
    running: () => up,
    // The start dev-api asked for lands while the run waits.
    sleep:   async() => {
      waited++;
      up = true;
    },
  });
  const answer = await c.patiently('/conversations/one', () => c.call('/conversations/one?id=agent-4'));

  assert.equal(answer.conversation.title, 'FAKE run');
  assert.equal(waited, 1);
  assert.deepEqual([...new Set(cluster.asked)], [origin(NS_C)], 'the adopted pod is never asked');
  // Mutation: agentsApiUrlOf answers the adopted pod's URL - the run reaches it, and its title is not there.
});

test('rev 1: each pod\'s listing carries every conversation\'s title and its working or asking state, for busy', () => {
  const held = agentsListingApply(null, {
    full:          true,
    rev:           5,
    conversations: [
      { id: 'agent-1', rev: 1, state: 'working', title: 'FAKE fixing the tests', at: '2026-12-11T10:00:00Z' },
      { id: 'agent-2', rev: 1, state: 'input', title: 'FAKE asks which branch', at: '2026-12-11T11:00:00Z' },
      { id: 'agent-3', rev: 1, state: 'idle', title: 'FAKE done' },
      { id: 'p-fake-ws-1', rev: 1, state: 'working', title: 'FAKE in a workspace', cli: 'agy', at: '2026-12-11T09:00:00Z' },
      { id: 'agent-5', rev: 1, state: '' },
    ],
  }).held;
  const turns = agentsListingTurns(held);

  assert.deepEqual(turns.map((t) => [t.id, t.state, t.title]), [
    ['agent-1', 'working', 'FAKE fixing the tests'], ['agent-2', 'input', 'FAKE asks which branch'], ['agent-3', 'idle', 'FAKE done'], ['p-fake-ws-1', 'working', 'FAKE in a workspace'],
  ], 'every conversation with a state it believes, and none in doubt');
  assert.deepEqual(agentsListingInWorkspaces(held), [{
    id: 'p-fake-ws-1', workspace: 'fake-ws', title: 'FAKE in a workspace', cli: 'agy',
  }], 'what is kept of one that ends with a share of its workspace');
  assert.deepEqual(personPodBusy({ conversations: turns, runs: [] }), {
    known: true,
    items: [
      {
        kind: 'conversation', id: 'agent-2', title: 'FAKE asks which branch', state: 'asking', workspace: '',
      },
      {
        kind: 'conversation', id: 'agent-1', title: 'FAKE fixing the tests', state: 'working', workspace: '',
      },
      {
        kind: 'conversation', id: 'p-fake-ws-1', title: 'FAKE in a workspace', state: 'working', workspace: 'fake-ws',
      },
    ],
  });
  // Mutation: drop asking (`input` out of AGENTS_LISTING_STATES) - agent-2 is missing from both.
});
