// dev-api's one workspace service: the request, the setup it becomes, and the parts of server.mjs
// that carry it - which conversation a message goes to, how the pod is prepared, what the
// automations ask for, and how a first message is seen taken.
//
// Workspaces were made in three places (the page, an automation, `POST /workspaces`), and a
// conversation's first message was the page's to deliver, so a page closed part-way left a
// workspace with a conversation nothing was ever said to. These pin the one path that replaced them.
//
// server.mjs cannot be imported (it reads a service account token at load), so its functions are
// taken out of its source and run against fakes - the code under test is the code that ships, as in
// repo-of-caller.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  SETUP_STEPS, STEP_NOTES, SETUP_RETRY_MS, MAX_ATTEMPTS, PROMPT_MAX, setupRequest, resolveName, newSetup, addConversation,
  setupToStart, setupToConfirm, setupAdvance, setupFailed, setupResumed, setupDue, setupExpired, setupSummary, setupNoted,
} from '../dev-api/workspace-setup.mjs';
import { isDiscussion, pickConversation } from '../conversation-pick.mjs';
import { CONV_ID_PATTERN } from '../dev-api/conv-route.mjs';
import { identityOf, identityAsked } from '../workspace-identity.mjs';

/** server.mjs's: what the skills are laid out for, from what a workspace is for. */
const identityContext = (identity) => ({ issue: identity.issue || null, pr: identity.pr || null });
import { locationSlug } from '../conversation-id.mjs';
import { docsWorkPressPrompt } from '../docs-work.mjs';
import { openCapacity } from './capacity-open.mjs';

const source = fs.readFileSync(new URL('../dev-api/server.mjs', import.meta.url), 'utf8');
const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

function slice(name) {
  const start = source.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = source.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return source.slice(start, end + 2);
}

function line(prefix) {
  const at = source.indexOf(prefix);

  assert.ok(at >= 0, `server.mjs has no ${ prefix }`);

  return source.slice(at, source.indexOf('\n', at));
}

function built(stubs, code, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

/* ── The request ────────────────────────────────────────────────────────────────────────────── */

test('a request is checked and put in one shape', () => {
  const r = setupRequest({
    name: 'pr-123', repo: 'rancher/security-ui-exts', title: '  Fix   the\nthing ', message: { prompt: 'Review it', title: 'Review #123' },
  });

  assert.equal(r.name, 'pr-123');
  assert.equal(r.title, 'Fix the thing');
  assert.equal(r.create, true);
  assert.deepEqual(r.message, {
    prompt: 'Review it', launch: {}, title: 'Review #123', conversation: '', from: '', context: '', cli: '', find: 'title', open: 'send', template: '', pr: null, issue: null, newTitle: '', once: '',
  });
  assert.equal(setupRequest({ name: 'x', create: false }).create, false);
  assert.equal(setupRequest({ name: 'x' }).message, null, 'no message: a workspace with nothing started in it');
});

test('a request that is not one is a 400 saying what is wrong', () => {
  const bad = [
    [{}, /Name the workspace/],
    [{ name: 'Has Caps' }, /not a workspace name/],
    [{ name: 'a'.repeat(41) }, /not a workspace name/],
    [{ name: 'x', repo: 'not a repo' }, /not a repository/],
    [{ name: 'x', rancherUrl: 'ftp://x' }, /not a Rancher URL/],
    [{ name: 'x', cluster: 'c-m-123' }, /local cluster/],
    [{ name: 'x', message: { find: 'first' } }, /"find" is one of/],
    [{ name: 'x', message: { open: 'yes' } }, /"open" is one of/],
    [{ name: 'x', message: { cli: 'gpt' } }, /"cli"/],
    [{ name: 'x', message: { conversation: 'p-x; rm -rf /' } }, /not a conversation id/],
    [{ name: 'x', message: { prompt: 'x'.repeat(PROMPT_MAX + 1) } }, /longer than/],
  ];

  for (const [body, why] of bad) {
    assert.throws(() => setupRequest(body), (e) => e.status === 400 && why.test(e.message), JSON.stringify(body).slice(0, 80));
  }
});

test('work that has a workspace keeps it; new work is leased, and says so in its name', () => {
  const names = new Set(['pr-1', 'lte-pr-2']);

  assert.equal(resolveName('pr-1', 'lte-workspace', names), 'pr-1', 'an old plain workspace is the one');
  assert.equal(resolveName('pr-2', 'lte-workspace', names), 'lte-pr-2');
  assert.equal(resolveName('pr-3', 'lte-workspace', names), 'lte-pr-3', 'new work gets the prefix');
  assert.equal(resolveName('lte-pr-4', 'lte-workspace', names), 'lte-pr-4', 'never twice');
  assert.equal(resolveName('pr-5', 'rancher-dev', names), 'pr-5', 'another App: the name as asked');
  assert.equal(resolveName('a'.repeat(38), 'lte-workspace', names), 'a'.repeat(38), 'no prefix past 40');
});

test('the skills are laid out for what the work is: the request\'s context, else the workspace\'s labels, else (TRANSITIONAL) its name', () => {
  const named = (name) => identityContext(identityOf({ name }));

  assert.deepEqual(named('lte-issue-18062'), { issue: 18062, pr: null });
  assert.deepEqual(named('pr-19840'), { issue: null, pr: 19840 });
  assert.deepEqual(named('lte-sure-12167'), { issue: null, pr: null });
  // A label says it whatever the name: a leased name with no room for its prefix, or no number at all.
  const labelled = { metadata: { name: 'x', labels: { 'dev.rancher.io/kind': 'fix', 'dev.rancher.io/issue': '9', 'dev.rancher.io/leased': 'true' } } };

  assert.deepEqual(identityContext(identityOf(labelled)), { issue: 9, pr: null });
  // A setup takes the request's own context first, then the one it is given.
  assert.deepEqual(newSetup({ context: { issue: 3, pr: null } }, { name: 'n', created: true, context: { issue: 4, pr: null } }).context, { issue: 3, pr: null });
  assert.deepEqual(newSetup({}, { name: 'n', created: true, context: { issue: 4, pr: null } }).context, { issue: 4, pr: null });
  assert.deepEqual(newSetup({}, { name: 'n', created: true }).context, { issue: null, pr: null });
  assert.equal(identityAsked('lte-pr-5', { bug: 'SURE-9' }).kind, 'bug', 'a request\'s context over its name');
});

/* ── The setup ──────────────────────────────────────────────────────────────────────────────── */

const asked = (over = {}) => setupRequest({ name: 'lte-pr-9', repo: 'rancher/dashboard', ...over });
const queued = (id, title = 'Review #9') => ({
  id, title, reused: false, delivery: 'queued',
});

test('a setup walks its steps in order to done, and says what it did', () => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: true, now: 1000 });

  addConversation(record, queued('p-lte-pr-9-1'), { prompt: 'Review it' }, 1000);
  assert.equal(record.step, SETUP_STEPS[0]);
  assert.equal(record.note, STEP_NOTES[SETUP_STEPS[0]]);
  for (const step of SETUP_STEPS) {
    assert.equal(record.step, step);
    setupAdvance(record, step, 2000);
  }
  assert.equal(record.state, 'done');
  assert.match(record.note, /Review #9 took its first message/);
  assert.ok(record.finishedAt);
  assert.deepEqual(Object.keys(record.done), SETUP_STEPS);
});

test('only a conversation with a message waiting has its pane started, and its message watched', () => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: false });

  addConversation(record, queued('p-lte-pr-9-1'), { prompt: 'Review it' });
  addConversation(record, {
    id: 'p-lte-pr-9-2', title: 'Conversation', reused: false, delivery: 'none',
  }, { prompt: '' });
  addConversation(record, {
    id: 'p-lte-pr-9-3', title: 'Fix', reused: true, delivery: 'typed',
  }, { prompt: 'go' });

  assert.deepEqual(setupToStart(record).map((c) => c.id), ['p-lte-pr-9-1'], 'a quiet one is left for a person: a claude with no prompt is an idle one nothing can close');
  assert.deepEqual(setupToConfirm(record).map((c) => c.id), ['p-lte-pr-9-1']);
  assert.equal(record.conversations[0].prompt, 'Review it', 'kept, so it can be typed in');
  assert.equal(record.conversations[2].prompt, '', 'typed already: nothing to keep');
});

test('a second request joins a setup still going, and takes a finished one back to its conversations', () => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: true });

  addConversation(record, queued('p-lte-pr-9-1'), { prompt: 'one' });
  setupAdvance(record, 'bundle');
  addConversation(record, queued('p-lte-pr-9-2', 'CI #9'), { prompt: 'two' });
  assert.equal(record.step, 'namespace', 'still early: nothing to go back for');
  assert.deepEqual(record.conversations.map((c) => c.id), ['p-lte-pr-9-1', 'p-lte-pr-9-2']);

  for (const step of SETUP_STEPS.slice(1)) {
    setupAdvance(record, step);
  }
  assert.equal(record.state, 'done');
  addConversation(record, queued('p-lte-pr-9-3', 'Again'), { prompt: 'three' });
  assert.equal(record.state, 'working');
  assert.equal(record.step, 'conversation', 'the workspace is up and prepared: only the starting is left');
  assert.equal(record.finishedAt, null);
});

test('a failed step is tried again on the schedule, then stops for a person; a token is waited for', () => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: true });

  setupFailed(record, new Error('Fleet has not applied it'), 10_000);
  assert.equal(record.state, 'working');
  assert.equal(record.retryAt, 10_000 + SETUP_RETRY_MS[0]);
  assert.equal(setupDue(record, 10_000), false);
  assert.equal(setupDue(record, 10_000 + SETUP_RETRY_MS[0]), true);
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    setupFailed(record, 'again', 20_000);
  }
  assert.equal(record.state, 'failed');
  assert.equal(record.retryAt, 0);
  assert.equal(setupDue(record, Infinity), false, 'stopped: Retry is a person\'s');

  setupResumed(record, 30_000);
  assert.equal(record.state, 'working');
  assert.equal(record.attempts, 0);
  assert.equal(setupDue(record, 30_000), true);

  setupFailed(record, 'No Rancher token works', 40_000, { needs: 'rancher-token' });
  assert.equal(record.state, 'waiting');
  assert.equal(record.needs, 'rancher-token');
  assert.equal(record.attempts, 0, 'waiting on a dashboard is not a failure');
  assert.equal(setupDue(record, 40_000 + SETUP_RETRY_MS[2]), true, 'and is looked at again');

  setupFailed(record, 'deleted', 50_000, { final: true });
  assert.equal(record.state, 'failed', 'nothing a retry could change');
});

test('a progress note moves the revision only when it changes', () => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: true });
  const rev = record.rev;

  assert.equal(setupNoted(record, 'waiting for its pod'), true);
  assert.equal(setupNoted(record, 'waiting for its pod'), false);
  assert.equal(record.rev, rev + 1);
});

test('a finished setup is kept a day, a failed one a week', () => {
  const day = 24 * 60 * 60_000;
  const done = { state: 'done', finishedAt: new Date(0).toISOString() };
  const failed = { state: 'failed', finishedAt: new Date(0).toISOString() };

  assert.equal(setupExpired(done, day - 1), false);
  assert.equal(setupExpired(done, day + 1), true);
  assert.equal(setupExpired(failed, day + 1), false);
  assert.equal(setupExpired(failed, 7 * day + 1), true);
  assert.equal(setupExpired({ state: 'working', finishedAt: null }, Infinity), false);
});

test('a page is told everything but the prompts', () => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: true });

  addConversation(record, queued('p-lte-pr-9-1'), { prompt: 'a secret plan' });
  const summary = setupSummary(record);

  assert.equal(JSON.stringify(summary).includes('a secret plan'), false);
  assert.deepEqual(summary.steps, SETUP_STEPS);
  assert.equal(summary.conversations[0].id, 'p-lte-pr-9-1');
  assert.equal(setupSummary(null), null);
});

/* ── Which conversation a message goes to ───────────────────────────────────────────────────── */

/**
 * wsConversation over a fake agents-api: `existing` is [id, title, alive?, state?]. What it is asked
 * is said in sessions.sh's words, since each route runs that verb.
 */
function conversationIn(existing = []) {
  const list = existing.map(([id, title, alive = false, state = '']) => ({
    id, title, alive, state,
  }));
  const done = [];
  const stubs = {
    // Looked up only to type into, which is still an exec.
    runningAgentPod: async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    agentsApi:       async(p) => {
      const project = /^\/project-sessions\/now\?project=([a-z0-9-]+)$/.exec(p)?.[1];

      if (!project) {
        throw new Error(`unexpected ${ p }`);
      }
      done.push(`sessions list ${ project }`);

      return { ok: true, text: list.map((c) => `${ c.id }\t${ c.title }\t\n`).join('') };
    },
    launchOfAsk:     async(cli, asked = {}) => ({
      cli, model: '', effort: '', mode: '', ...asked,
    }),
    newConversation: async({ workspace, location, title }) => {
      const id = `p-${ workspace }${ location ? `_${ location }` : '' }-${ list.length + 1 }`;

      done.push(`sessions new ${ workspace } ${ location }`);
      list.push({ id, title: '', alive: false });
      if (title) {
        done.push(`sessions rename ${ id } ${ title }`);
        list.at(-1).title = title;
      }

      // The flag agents-api wrote: none here, as from an agents-api before adapter-at-birth (chats P1, plan 8.1).
      return { id, title, adapter: '' };
    },
    paneAlive:         async(id) => !!list.find((c) => c.id === id)?.alive,
    conversationRowFor: async(person, id) => list.find((c) => c.id === id) || null,
    capacity:          openCapacity,
    partsPerson:       () => null,
    stageContext:      async(id) => done.push(`context ${ id }`),
    queueFirstMessage: async(id, text) => {
      done.push(`queue ${ id } ${ text }`);

      return text;
    },
    typeIntoPane:      async(id, text) => {
      done.push(`type ${ id } ${ text }`);

      return list.find((c) => c.id === id)?.alive ? 'SENT' : 'NOPANE';
    },
    isDiscussion,
    pickConversation,
    locationSlug,
    CONV_ID_PATTERN,
    PANE_SEND_FAILURE: {},
  };
  const code = [line('const CONVERSATION_ID ='), slice('failure'), slice('conversationsIn'), slice('wsConversation'), slice('wsConversationGiven')].join('\n');
  const wsConversation = built(stubs, code, 'wsConversation');

  return { done, list, say: (workspace, m) => wsConversation(workspace, setupRequest({ name: workspace, message: m }).message) };
}

test('a new conversation is registered, named, given its context and its message queued, in that order', async() => {
  const { done, say } = conversationIn();
  const c = await say('lte-pr-9', {
    title: 'Review #9', prompt: 'Review it', context: 'quietly', from: 'pr-9-review',
  });

  assert.deepEqual(c, {
    id: 'p-lte-pr-9_pr-9-review-1', title: 'Review #9', adapter: '', reused: false, delivery: 'queued', queued: 'Review it',
  });
  const order = ['sessions rename p-lte-pr-9_pr-9-review-1 Review #9', 'context p-lte-pr-9_pr-9-review-1', 'queue p-lte-pr-9_pr-9-review-1 Review it'].map((d) => done.indexOf(d));

  assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), done.join(' | '));
});

test('the conversation of that title is found: typed into if running, resumed with it if it stopped', async() => {
  const running = conversationIn([['p-ws-1', 'Fix #9', true]]);

  assert.equal((await running.say('ws', { title: 'Fix #9', prompt: 'again' })).delivery, 'typed');
  assert.ok(running.done.includes('type p-ws-1 again'));
  assert.ok(!running.done.some((d) => d.startsWith('queue')));

  const stopped = conversationIn([['p-ws-1', 'Fix #9', false]]);
  const c = await stopped.say('ws', { title: 'Fix #9', prompt: 'again' });

  assert.deepEqual(c, {
    id: 'p-ws-1', title: 'Fix #9', reused: true, delivery: 'queued', queued: 'again',
  });
  assert.ok(!stopped.done.some((d) => d.startsWith('sessions new')));
});

test('an open conversation can be left alone, or stepped round', async() => {
  const left = conversationIn([['p-ws-1', 'Review #9', true]]);

  assert.equal((await left.say('ws', { title: 'Review #9', prompt: 'review', open: 'leave' })).delivery, 'left');
  assert.ok(!left.done.some((d) => /^(type|queue|context)/.test(d)), 'nothing queued, nothing typed');

  const beside = conversationIn([['p-ws-1', 'Review #9', true]]);
  const c = await beside.say('ws', { title: 'Review #9', prompt: 'review', open: 'new' });

  assert.notEqual(c.id, 'p-ws-1');
  assert.equal(c.delivery, 'queued');
});

test('a conversation waiting on its person\'s answer is never typed into', async() => {
  const { done, say } = conversationIn([['p-ws-1', 'Fix #9', true, 'input']]);

  await assert.rejects(say('ws', { title: 'Fix #9', prompt: 'more' }), (e) => e.status === 409 && /waiting on your answer/.test(e.message));
  assert.ok(!done.some((d) => d.startsWith('type')));
});

test('one that stops as it is typed into is queued instead', async() => {
  const flaky = conversationIn([['p-ws-1', 'Fix #9', true]]);
  let looks = 0;

  // Running when it is looked at; gone by the time it is typed into.
  Object.defineProperty(flaky.list[0], 'alive', { get: () => looks++ === 0 });
  const c = await flaky.say('ws', { title: 'Fix #9', prompt: 'go' });

  assert.equal(c.delivery, 'queued');
  assert.ok(flaky.done.includes('queue p-ws-1 go'));
});

test('"any" is the title, else the newest of the workspace\'s own, never a discussion; "none" is always new', async() => {
  const any = conversationIn([['p-ws-1', 'Review #9'], ['p-ws-2', 'Fix #9'], ['p-ws_x-3', 'Discuss comment #4']]);

  assert.equal((await any.say('ws', { title: 'Conversation', prompt: '', find: 'any' })).id, 'p-ws-2');

  const none = conversationIn([['p-ws-1', 'CI #9']]);

  assert.notEqual((await none.say('ws', { title: 'CI #9', prompt: 'triage', find: 'none' })).id, 'p-ws-1');
  assert.ok(!none.done.includes('sessions list ws'), 'not even looked for');

  const quiet = conversationIn([]);
  const made = await quiet.say('ws', { title: 'Conversation', prompt: '', find: 'any' });

  assert.equal(made.delivery, 'none');
  assert.ok(!quiet.done.some((d) => d.startsWith('queue')), 'nothing said to it');
});

test('a conversation named by id is that one, or a 404', async() => {
  const it = conversationIn([['p-ws-1', 'Fix #9'], ['p-ws-2', 'Feedback on #9']]);

  assert.equal((await it.say('ws', { conversation: 'p-ws-2', prompt: 'address it' })).id, 'p-ws-2');
  await assert.rejects(it.say('ws', { conversation: 'p-ws-7', prompt: 'x' }), (e) => e.status === 404);
});

/* ── Preparing the pod ──────────────────────────────────────────────────────────────────────── */

/** wsPrepare with every pod step answering, and the checkout answering `checkouts` in turn. */
function preparing(checkouts, { token = 'token-x:abc', context = null, handed = false } = {}) {
  const asked = [];
  const stubs = {
    baseScript:           () => 'BASE',
    seedMark:             () => 'v1',
    seedVersion:          async() => 'v1',
    workspacePersonOf:    async() => null,
    seedCurrent:          () => false,
    seedCheckScript:      () => 'SEEDCHECK',
    seedScript:           (o) => `SEED ${ o.issue }/${ o.pr }`,
    toolsCheckScript:     () => 'TOOLSCHECK',
    toolsMissing:         () => [],
    toolsScript:          () => 'TOOLS',
    wsRancherToken:       async() => ({ token, host: '', handed }),
    // A workspace made before step B3, provisioned as it always was (refactor-stepB3.test.mjs has the other kind).
    wsCredentialHelper:   () => false,
    // Multi-user P1.6a: the Rancher helper is laid out in every tree.
    credentialScript:     () => 'CREDENTIAL',
    EXT_SERVICES_URL:     'http://external-services-api',
    wsSetup:              { tokens: new Map(), prepared: new Map(), tokenFailed: new Map() },
    workspaceGithubToken: async() => 'gh-token',
    githubViewer:         async() => 'someone',
    environmentScript:    (o) => `ENV ${ o.browserCdp }`,
    cdpBase:              async() => 'http://cdp',
    browserRelayUrl:      (base) => `${ base }/browser/cdp`,
    GITHUB_BROWSER_CDP:   'http://github-browser',
    DEV_API_FOR_PODS:     'http://dev-api',
    NeedsDashboard:       class NeedsDashboard extends Error {},
    // Step 17: what the workspace is for; the stub's Installation carries no labels, so its name is read.
    identityOf,
    identityContext,
    secretFromStores:     async() => '',
    // Multi-user P2.4: who an unowned workspace's author is asked of, the person it is prepared for (here nobody).
    people:               { now: () => null },
    k8s:                  async() => ({ spec: { values: { repo: 'rancher/security-ui-exts', rancherUrl: 'https://rancher.example' } } }),
    INSTANCES:            '/apis/appsplus.io/v1alpha1/appinstances',
    checkoutScript:       (o) => `CHECKOUT ${ o.repo } ${ o.pr }`,
    WS_CHECKOUT_TRIES:    3,
    WS_CHECKOUT_RETRY_MS: 0,
    inWorkspacePod:       async(target, ws, script) => {
      asked.push(script);
      if (script.startsWith('CHECKOUT')) {
        return checkouts[Math.min(asked.filter((s) => s.startsWith('CHECKOUT')).length, checkouts.length) - 1];
      }
      if (script.startsWith('SEED ')) {
        return 'SEED-OK';
      }
      if (script.startsWith('ENV')) {
        return 'ENV-OK';
      }

      return { BASE: 'BASE-OK', CREDENTIAL: 'CREDENTIAL-OK' }[script] || '';
    },
  };
  const prepare = built(stubs, slice('wsPrepare'), 'wsPrepare');

  return {
    prepare: (name = 'lte-pr-857') => prepare({ namespace: 'dev-x', pod: 'p', restarts: 0 }, name, { context }, () => {}), asked, stubs,
  };
}

const FAILED_FETCH = 'fatal: couldn\'t find remote ref pull/857/head\nCHECKOUT-PENDING\nCHECKOUT-OK\n';

test('an Installation that cannot be read is not a workspace with none: nothing is prepared for nobody', async() => {
  const { asked, stubs } = preparing(['CHECKOUT-OK\n']);
  const refusing = (status) => built({
    ...stubs,
    k8s: async() => {
      throw Object.assign(new Error(`answered ${ status }`), { status });
    },
  }, slice('wsPrepare'), 'wsPrepare')({ namespace: 'dev-x', pod: 'p', restarts: 0 }, 'lte-pr-857', {}, () => {});

  await assert.rejects(refusing(503), /answered 503/);
  assert.deepEqual(asked, []);
  await refusing(404);
  assert.ok(asked.length, 'one that is only a tree is prepared as it was');
});

test('a pull request whose head never checks out is an error, with git\'s reason, not a success', async() => {
  const { prepare, asked } = preparing([FAILED_FETCH]);

  await assert.rejects(prepare(), /Pull request #857's head did not check out, so the tree is not the change: fatal: couldn't find remote ref pull\/857\/head/);
  assert.equal(asked.filter((s) => s.startsWith('CHECKOUT')).length, 3, 'asked again before believing it');
  assert.ok(asked.includes('CHECKOUT rancher/security-ui-exts 857'), 'from the Installation\'s repository');
});

test('a checkout still landing is waited for, and a prepared pod remembered', async() => {
  const { prepare, stubs } = preparing(['CHECKOUT-PENDING\nCHECKOUT-OK\n', 'CHECKOUT-OK\n']);

  await prepare();
  assert.equal(stubs.wsSetup.prepared.get('lte-pr-857')?.key, 'p:0:v1');
});

test('no clone after the pod says it is ready is an error the setup retries, not a success', async() => {
  const { prepare, stubs } = preparing(['NO-CHECKOUT\n']);

  await assert.rejects(prepare('lte-issue-12'), /The checkout is not there yet/);
  assert.equal(stubs.wsSetup.prepared.size, 0, 'not remembered as prepared');
});

test('the skills are laid out for the workspace\'s issue or pull request, and a leased one drives the shared browser', async() => {
  const issue = preparing(['CHECKOUT-OK\n']);

  await issue.prepare('lte-issue-12');
  assert.ok(issue.asked.includes('SEED 12/'), issue.asked.join(' | '));
  assert.ok(issue.asked.some((a) => a.startsWith('ENV ') && a.endsWith('/browser/cdp')), issue.asked.join(' | '));

  const own = preparing(['CHECKOUT-OK\n']);

  await own.prepare('issue-12');
  assert.ok(own.asked.includes('ENV http://localhost:9222'), 'an all-in-one workspace has its own browser');
});

test('no Rancher token anywhere waits for a dashboard rather than failing', async() => {
  const { prepare, stubs } = preparing(['CHECKOUT-OK\n'], { token: '' });

  await assert.rejects(prepare(), (e) => e instanceof stubs.NeedsDashboard);
});

test('a dashboard\'s token that does not work is said, and not asked for again within the hour', async() => {
  const it = preparing(['CHECKOUT-OK\n'], { token: '', handed: true });

  await assert.rejects(it.prepare(), (e) => !(e instanceof it.stubs.NeedsDashboard) && /handed over does not answer/.test(e.message));
  assert.ok(it.stubs.wsSetup.tokenFailed.has('lte-pr-857'));
  const again = preparing(['CHECKOUT-OK\n'], { token: '' });

  again.stubs.wsSetup.tokenFailed.set('lte-pr-857', Date.now());
  // The same stubs object is what the function closed over, so mark it there.
  await assert.rejects(again.prepare(), (e) => !(e instanceof again.stubs.NeedsDashboard), 'no second mint to ask for');
});

/* ── What the automations ask for ───────────────────────────────────────────────────────────── */

/** The old review routes, which are now the scripts' own requests: what they send to workspaceRequest. */
function wrapping(answer = {}) {
  const requests = [];
  const stubs = {
    workspaceRequest: async(body, req, opts) => {
      requests.push({ body, opts });

      return {
        name: 'lte-pr-9', created: true, conversation: { id: 'p-lte-pr-9-1', title: body.message.title, delivery: 'queued' }, note: 'a sentence', ...answer,
      };
    },
    WS_AUTOMATION_WAIT_S: 480,
  };
  const code = [line('const QUIET_CONVERSATION_TITLE ='), slice('reviewRequest'), slice('reviewHere'), slice('reviewAgainHere'), slice('addressFeedbackHere')].join('\n');

  return { ...built(stubs, `${ code }\nconst all = { reviewHere, reviewAgainHere, addressFeedbackHere };`, 'all'), requests };
}

test('the old review route sends what the review script sends, and waits as it does', async() => {
  const { reviewHere, requests } = wrapping();
  const answer = await reviewHere(9, 'rancher/dashboard', 'A title');

  assert.deepEqual(requests[0], {
    body: {
      name: 'pr-9', repo: 'rancher/dashboard', title: 'A title', context: { pr: 9 }, message: {
        title: 'Review #9', template: 'review', pr: 9, from: 'pr-9-review', open: 'leave',
      },
    },
    opts: { wait: 480 },
  });
  assert.equal(answer.note, 'a sentence');
  await reviewHere(857, 'rancher/security-ui-exts', '', false);
  assert.deepEqual(requests[1].body.message, { title: 'Conversation', prompt: '', find: 'any' }, 'start=0: a quiet conversation');
});

test('review-again is once per head commit, and goes into the review itself, as the button does', async() => {
  const { reviewAgainHere, requests } = wrapping();

  await reviewAgainHere(9, 'rancher/dashboard', 'abc123');
  assert.deepEqual(requests[0].body.message, {
    newTitle: 'Review #9', template: 'review-again', pr: 9, from: 'pr-9-again', find: 'any', open: 'send', once: 'review-again:rancher/dashboard#9@abc123',
  });
  await reviewAgainHere(9, 'rancher/dashboard', '');
  assert.equal('once' in requests[1].body.message, false);
});

test('address-feedback goes to the workspace\'s own work on the PR, and a conversation waiting on me is a skip', async() => {
  const { addressFeedbackHere, requests } = wrapping();

  await addressFeedbackHere('issue-11', 'rancher/dashboard', 12);
  assert.deepEqual(requests[0].body, {
    name: 'issue-11', repo: 'rancher/dashboard', create: false, message: {
      template: 'address-feedback', pr: 12, find: 'any', newTitle: 'Feedback on #12', from: 'pr-12-feedback',
    },
  });

  const stubs = {
    workspaceRequest:     async() => { throw Object.assign(new Error('Fix #11 is waiting on your answer, so nothing was typed into it.'), { status: 409 }); },
    WS_AUTOMATION_WAIT_S: 1,
  };
  const skip = await built(stubs, slice('addressFeedbackHere'), 'addressFeedbackHere')('issue-11', 'rancher/dashboard', 12);

  assert.equal(skip.skipped, true);
  assert.match(skip.note, /waiting on your answer/);
});

test('a named message is written by dev-api, the person\'s edit of the feedback prompt included', async() => {
  const stubs = {
    failure:                  (status, message) => Object.assign(new Error(message), { status }),
    reviewPrompt:             (pr, repo) => `review ${ repo }#${ pr }`,
    reviewAgainPrompt:        (pr, repo) => `again ${ repo }#${ pr }`,
    fixPrompt:                (issue, repo) => `fix ${ repo }#${ issue }`,
    // A docs repository's review and feedback are the docs skills' (start-doc.test.mjs); a/b is no docs repository.
    docsWorkPressPrompt,
    promptOverrides:          async() => ({ answerFeedback: 'Mine: {{ subject }} in {{ workspace }}' }),
    // Multi-user P2.11: the person the action is for, here nobody's, who has the cluster's documents.
    defaultsOf:               async(kind) => (kind === 'prompts' ? ({ answerFeedback: 'Mine: {{ subject }} in {{ workspace }}' }) : {}),
    workspaceOwnerOf:         () => '',
    workspacePersonOf:        async() => null,
    defaultsPerson:           () => null,
    // The action buttons' document (action-registry.mjs): an edit of the review, none of the rest.
    actionsEditedBody:        async(id) => (id === 'full-review' ? 'Edited review of {{ pr }} in {{ repo }}, from {{ context }}' : ''),
    ANSWER_FEEDBACK_TEMPLATE: 'default {{ pr }}',
    expandTemplate:           (t, v) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => v[k] ?? ''),
  };
  const templatePrompt = built(stubs, slice('templatePrompt'), 'templatePrompt');

  assert.equal(await templatePrompt('review', { repo: 'a/b', pr: 9 }), 'Edited review of #9 in a/b, from $CLAUDE_HARNESS_API/my-work/pr/9', 'the person\'s edit, from Edit actions');
  assert.equal(await templatePrompt('review-again', { repo: 'a/b', pr: 9 }), 'again a/b#9');
  assert.equal(await templatePrompt('address-feedback', { repo: 'a/b', pr: 12, workspace: 'issue-11' }), 'Mine: a/b PR #12 in issue-11', 'an edit kept before Edit actions still holds');
  stubs.actionsEditedBody = async(id) => (id === 'address-feedback' ? 'Newer: {{ pr }}' : '');
  assert.equal(await built(stubs, slice('templatePrompt'), 'templatePrompt')('address-feedback', { repo: 'a/b', pr: 12, workspace: 'issue-11' }), 'Newer: #12', 'and Edit actions\' edit wins over it');
  await assert.rejects(templatePrompt('review', { repo: 'a/b', pr: null }), (e) => e.status === 400);
  assert.throws(() => setupRequest({ name: 'x', message: { template: 'review', prompt: 'and words' } }), /not both/);
  assert.throws(() => setupRequest({ name: 'x', message: { template: 'deploy' } }), /"template" is one of/);
  assert.throws(() => setupRequest({ name: 'x', message: { once: 'a b' } }), /"once"/);
});

test('a fix is written for the issue it is about, in My Work\'s words, and is refused without one', async() => {
  const { fixPrompt } = await import('../review-prompt.mjs');
  const stubs = {
    failure:                  (status, message) => Object.assign(new Error(message), { status }),
    reviewPrompt:             () => assert.fail('a fix is not a review'),
    reviewAgainPrompt:        () => assert.fail('a fix is not a review'),
    fixPrompt,
    promptOverrides:          async() => ({}),
    // Multi-user P2.11: the person the action is for, here nobody's, who has the cluster's documents.
    defaultsOf:               async(kind) => (kind === 'prompts' ? ({}) : {}),
    workspaceOwnerOf:         () => '',
    workspacePersonOf:        async() => null,
    defaultsPerson:           () => null,
    actionsEditedBody:        async() => '',
    ANSWER_FEEDBACK_TEMPLATE: '',
    expandTemplate:           () => assert.fail('a fix has no template to fill'),
  };
  const templatePrompt = built(stubs, slice('templatePrompt'), 'templatePrompt');

  // The words the "Start fix" button always sent (reviews.ts), em dash and all.
  assert.equal(await templatePrompt('fix', { repo: 'rancher/dashboard', issue: 4152, pr: null }), 'Use the my-issue-fix skill to fix rancher/dashboard issue #4152 — this project was created for it.');
  assert.equal(await templatePrompt('fix', { repo: 'rancher/dashboard', issue: 4152, pr: 19836 }), fixPrompt(4152, 'rancher/dashboard'), 'the issue, not a pull request that closes it');
  await assert.rejects(templatePrompt('fix', { repo: 'a/b', issue: null, pr: 9 }), (e) => e.status === 400 && /about an issue/.test(e.message), 'a pull request is not an issue to fix');

  // The request: `fix` is a template, and the issue a number like `pr`.
  const asked = setupRequest({
    name: 'issue-4152', message: {
      title: 'Fix #4152', template: 'fix', issue: '4152', from: 'issue-4152-fix', open: 'leave',
    },
  });

  assert.equal(asked.message.template, 'fix');
  assert.equal(asked.message.issue, 4152);
  assert.equal(asked.message.pr, null);
  assert.equal(setupRequest({ name: 'x', message: { template: 'fix', issue: -3 } }).message.issue, null, 'not an issue number: the name\'s is used');
  assert.throws(() => setupRequest({ name: 'x', message: { template: 'fix', prompt: 'and words' } }), /not both/);

  // dev-api gives it the message's issue, else the one the workspace is for: its labels since step 17.
  assert.match(slice('workspaceRequest'), /const identity = identityOf\(instance \|\| \{ name \}\);/);
  assert.match(slice('workspaceRequest'), /templatePrompt\(asked\.message\.template, \{[^}]*issue: asked\.message\.issue \|\| identity\.issue/);
  // One copy of the words: the button's fixPrompt is the shared one.
  assert.match(read('reviews.ts'), /export function fixPrompt\(num: number, repo = DEFAULT_REPO\): string \{\n[^\n]*\n  return sharedFixPrompt\(num, repo\);/);
});

test('a conversation made new takes newTitle; "any" finds the workspace\'s own work on the PR first', async() => {
  const beside = conversationIn([['p-ws-1', 'Review #9', true]]);
  const c = await beside.say('ws', {
    title: 'Review #9', newTitle: 'Review #9: new commits', prompt: 'again', open: 'new',
  });

  assert.equal(c.title, 'Review #9: new commits');
  assert.ok(beside.done.includes(`sessions rename ${ c.id } Review #9: new commits`));

  const work = conversationIn([['p-ws-1', 'Fix #11'], ['p-ws-2', 'Conversation'], ['p-ws_x-3', 'Discuss comment #4']]);

  assert.equal((await work.say('ws', { prompt: 'address it', find: 'any', pr: 12 })).id, 'p-ws-1', 'a Fix, not the newest chat beside it');
});

test('review-again lands in the review it continues: typed into an open one, resumed in a stopped one, new only when there is none', async() => {
  const asked = {
    newTitle: 'Review #9', prompt: 'again', pr: 9, from: 'pr-9-again', find: 'any', open: 'send',
  };
  // Open, with an earlier pass beside it and a discussion newer than both: the newest pass, typed in.
  const open = conversationIn([['p-ws-1', 'Review #9', true], ['p-ws-2', 'Review #9: new commits', true], ['p-ws_x-3', 'Discuss comment #4', true]]);
  const typed = await open.say('ws', asked);

  assert.equal(typed.id, 'p-ws-2');
  assert.equal(typed.delivery, 'typed');
  assert.ok(open.done.includes('type p-ws-2 again'));
  assert.ok(!open.done.some((d) => d.startsWith('sessions new')), 'nothing started beside it');

  // Stopped: queued into it, which the setup resumes with the message.
  const stopped = conversationIn([['p-ws-1', 'Review #9']]);
  const resumed = await stopped.say('ws', asked);

  assert.equal(resumed.id, 'p-ws-1');
  assert.equal(resumed.delivery, 'queued');
  assert.ok(stopped.done.includes('queue p-ws-1 again'));

  // None at all: a Review #9 with it.
  const none = conversationIn([]);
  const made = await none.say('ws', asked);

  assert.equal(made.reused, false);
  assert.equal(made.title, 'Review #9');
});

test('one sentence on how a request went, for the run\'s row', () => {
  const requestNote = built({}, slice('requestNote'), 'requestNote');
  const c = (delivery, reused = false) => ({
    id: 'p-ws-1', title: 'Review #9', delivery, reused,
  });

  assert.equal(requestNote('lte-pr-9', c('left'), null, false), 'Review #9 is already open in lte-pr-9; it was left as it is.');
  assert.equal(requestNote('lte-pr-9', c('typed'), null, false), 'Sent to Review #9 in lte-pr-9.');
  assert.match(requestNote('lte-pr-9', c('queued'), { state: 'done' }, true), /^Review #9 in lte-pr-9 took its first message\.$/);
  assert.match(requestNote('lte-pr-9', c('queued', true), { state: 'done' }, true), /was resumed with the message/);
  assert.match(requestNote('lte-pr-9', c('queued'), { state: 'failed', step: 'pod', error: 'no pod' }, true), /stopped at "pod": no pod Retry it/);
  assert.match(requestNote('lte-pr-9', c('queued'), null, false), /has its message queued; dev-api starts it/);
});

/* ── Seeing the first message taken ─────────────────────────────────────────────────────────── */

function delivering(states) {
  const done = [];
  const stubs = {
    setupToConfirm,
    runningAgentPod:   async() => ({ metadata: { namespace: 'dev-agents', name: 'agent-0' } }),
    DELIVERY_WAIT_MS:  0,
    firstMessageState: async() => states.shift() || 'taken',
    wsStartPane:       async(ws, id) => done.push(`start ${ id }`),
    typeIntoPane:      async(id, text) => {
      done.push(`type ${ id } ${ text }`);

      return 'SENT';
    },
    unqueueMessage:    async(id) => done.push(`agent unqueue ${ id }`),
    PANE_SEND_FAILURE: {},
    WS_POD_WAIT_MS:    0,
    AGENT_DIR:         '/workspace',
  };
  const start = source.indexOf('const WS_STEPS = {');
  const steps = built(stubs, source.slice(start, source.indexOf('\n};\n', start) + 3).replace(/^const WS_STEPS/, 'const WS_STEPS_'), 'WS_STEPS_');

  return { delivered: steps.delivered, done };
}

test('a first message read off the queue is taken; one a pane started without reading is typed in, and unqueued', async() => {
  const record = newSetup(asked(), { name: 'lte-pr-9', created: false });

  addConversation(record, queued('p-lte-pr-9-1'), { prompt: 'Review it' });
  const taken = delivering(['taken']);

  await taken.delivered(record, () => {});
  assert.ok(record.conversations[0].takenAt);
  assert.equal(record.conversations[0].delivery, 'queued');
  assert.equal(record.conversations[0].prompt, '', 'not kept once it has been said');
  assert.deepEqual(taken.done, []);

  const late = newSetup(asked(), { name: 'lte-pr-9', created: false });

  addConversation(late, queued('p-lte-pr-9-1'), { prompt: 'Review it' });
  const missed = delivering(['waiting']);

  await missed.delivered(late, () => {});
  assert.equal(late.conversations[0].delivery, 'typed');
  assert.deepEqual(missed.done, ['type p-lte-pr-9-1 Review it', 'agent unqueue p-lte-pr-9-1']);
});

/* ── The wiring ─────────────────────────────────────────────────────────────────────────────── */

test('the page makes, deletes and starts workspaces only through dev-api, and stops them through ui-aggregator-api with dev-api as the fallback', () => {
  const api = read('api-workspaces.ts');
  const body = (name) => api.slice(api.indexOf(`export async function ${ name }(`), api.indexOf('\n}\n', api.indexOf(`export async function ${ name }(`)));

  assert.match(body('createWorkspace'), /askWorkspace\(/);
  assert.doesNotMatch(body('createWorkspace'), /management\/create|createWorkspaceInstance/);
  assert.match(body('deleteWorkspace'), /deleteWorkspaceVia\(name, true, reason\)/);
  // Step C2 / Phase 5: a stop without an admin reason is made as the person (refactor-stepC2.test.mjs); dev-api's route is its fallback (and used when an admin reason is supplied).
  assert.match(body('setWorkspaceRunning'), /if \(running \|\| reason\) \{\s+await setWorkspaceRunningVia\(name, running, \{ reason \}\);/);
  assert.match(body('setWorkspaceRunning'), /await stopWorkspace\(name, \(\) => setWorkspaceRunningVia\(name, false\)\);/);
  assert.match(body('setWorkspaceRole'), /setWorkspaceRoleVia\(/);
  for (const gone of ['ensureWorkspaceReady', 'ensureWorkspaceOnOpen', 'startPendingConversations', 'queuedNotStarted']) {
    for (const file of ['api.ts', 'reviews.ts', 'workspace-tools.ts', 'conversations.ts', 'components/WorkspaceRail.vue', 'components/DevSidebar.vue']) {
      assert.doesNotMatch(read(file), new RegExp(`\\b${ gone }\\(`), `${ gone } in ${ file }`);
    }
  }
});

test('every button that starts work starts it through dev-api, with its first message', () => {
  const reviews = read('reviews.ts');

  for (const name of ['startPrReview', 'startIssueFix', 'startJiraTriage', 'startAlertFix', 'startDependabotReview', 'startCiTriage']) {
    const at = reviews.indexOf(`export async function ${ name }(`);
    const fn = reviews.slice(at, reviews.indexOf('\n}\n', at));

    assert.match(fn, /startWork\(store, \{/, name);
    assert.match(fn, /prompt: /, `${ name } says something`);
    assert.doesNotMatch(fn, /startConversation\(|queuePrompt\(|startPaneDetached\(/, name);
  }
  assert.match(reviews.slice(reviews.indexOf('async function startWork(')), /askWorkspace\(/);
});

test('a stopped conversation sent something is resumed with it, not without it', () => {
  const session = read('seed/claude-session.sh');

  assert.match(session, /claude "\$\{LAUNCH\[@\]\}" --resume "\$CONVERSATION" "\$\{OPEN\[@\]\}"/);
  assert.match(session, /claude "\$\{LAUNCH\[@\]\}" --continue "\$\{OPEN\[@\]\}"/);
});

test('the routes are there, and the setups are pushed and swept', () => {
  for (const route of [
    "['POST', /^\\/workspaces$/, async(m, url, body, req) => workspaceRequest(body, req, { wait: Number(url.searchParams.get('wait')) || 0 }), 'p']",
    "['GET', /^\\/workspaces\\/setup$/",
    "['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/setup\\/retry$/",
    "['POST', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})\\/rancher-token$/",
    "['DELETE', /^\\/workspaces\\/([a-z0-9][a-z0-9-]{0,40})$/",
  ]) {
    assert.ok(source.includes(route), route);
  }
  assert.match(source, /\[\/\^\\\/workspaces\\\/setup\$\/, 15_000\]/);
  assert.match(source.slice(source.indexOf('server.listen(PORT')), /setInterval\(\(\) => wsSetupTick\(\)/);
  assert.match(slice('wsSetupSave'), /wsSetupPublish\(record\.name\)/);
  // A token is handed over only by a dashboard, never from inside a workspace.
  const token = source.slice(source.indexOf("rancher-token$/, async"), source.indexOf("rancher-token$/, async") + 400);

  assert.match(token, /callerOf\(req\)[\s\S]*\.workspace\)[\s\S]*403/);
});

test('the rail does not stretch an empty strip over its "No conversation" message', () => {
  const rail = read('components/WorkspaceRail.vue');
  const tabsStart = rail.indexOf('<ConversationTabbed');
  const tabsTag = rail.slice(tabsStart, rail.indexOf('>', tabsStart) + 1);

  assert.doesNotMatch(tabsTag, /\bfill\b/, 'ConversationTabbed does not flex-stretch over the empty state');
  assert.match(rail, /<UiEmptyState\n\s+v-else-if="!railConversations\.length"\n\s+:description="emptyWords"/);
  assert.match(rail, /: 'No conversation has been started in this workspace yet\.';/, 'still said when none was ever closed (W6)');
});

/* ── What the review of this found ──────────────────────────────────────────────────────────── */

test('a DELETE removes only a workspace: dev-system and dev-agents are named the same way and are nobody\'s', async() => {
  const calls = [];
  const namespaces = {
    'dev-system': { metadata: { name: 'dev-system', labels: {} } },
    'dev-lte-pr-9': { metadata: { name: 'dev-lte-pr-9', labels: { 'dev.rancher.io/workspace': 'lte-pr-9' } } },
  };
  const stubs = {
    INSTANCES:            '/apis/appsplus.io/v1alpha1/appinstances',
    LABEL_WORKSPACE:      'dev.rancher.io/workspace',
    k8s:                  async(path, init = {}) => {
      calls.push(`${ init.method || 'GET' } ${ path }`);
      const ns = /^\/api\/v1\/namespaces\/([^/]+)$/.exec(path)?.[1];

      if (ns && namespaces[ns]) {
        return namespaces[ns];
      }
      if (path.endsWith('/appinstances/rancher-master')) {
        return { metadata: { name: 'rancher-master', labels: {} } };
      }
      throw Object.assign(new Error('not found'), { status: 404 });
    },
    workspaceDirs:        () => [],
    failure:              (status, message) => Object.assign(new Error(message), { status }),
    wsSetupForget:        () => {},
    wsSetup:              { tokens: new Map(), prepared: new Map() },
    heldConversations:    async() => ['p-lte-pr-9-1', 'p-lte-pr-8-1'],
    // What others run in it, in their own agents' pods.
    workspaceConversationsEnd: async(name, ended) => [`others in ${ name } but ${ ended }`],
    endHeldConversation:  async() => true,
    conversationProject:  (id) => id.replace(/^p-|-\d$/g, ''),
    TOOL_KINDS:           [],
    stopTool:             async() => null,
    CLEANUP_FINALIZER:    'appsplus.io/cleanup',
    PREVIEW_APP:          'dashboard-preview',
    NAMESPACE:            'dev-system',
    WS_SA:                'dev-workspace',
    wsDeletingMark:       (name, fields) => calls.push(`MARK ${ name } ${ fields.step }`),
    wsListMoved:          () => {},
    wsTeardownKick:       (name) => calls.push(`TEARDOWN ${ name }`),
    // Its Rancher token (step 21): read and revoked beside the rest; tests/refactor-step21.test.mjs has it.
    wsTokensHeld:         () => [],
    tokenRevoke:          { revoke: async() => [] },
    wsKept:               () => {},
    treeVolumesDelete:    async() => {},
  };
  const workspaceDelete = built(stubs, slice('workspaceDelete'), 'workspaceDelete');

  // An apiserver that does not answer has not said there is none: nothing is removed, and the person asks again.
  const unread = built({
    ...stubs,
    k8s: async(at, init = {}) => {
      calls.push(`${ init.method || 'GET' } ${ at }`);
      throw Object.assign(new Error('no answer'), { status: 503 });
    },
    workspaceDirs: () => ['lte-pr-9'],
  }, slice('workspaceDelete'), 'workspaceDelete');

  await assert.rejects(unread('lte-pr-9', { tree: true }), (e) => e.status === 503);
  assert.ok(!calls.some((c) => /^(MARK|DELETE|TEARDOWN)/.test(c)), calls.join(' | '));

  await assert.rejects(workspaceDelete('system'), (e) => e.status === 404);
  await assert.rejects(workspaceDelete('rancher-master'), (e) => e.status === 400, 'an Installation that is not a workspace');
  assert.ok(!calls.some((c) => c.startsWith('DELETE /api/v1/namespaces/dev-system')), calls.join(' | '));

  assert.equal((await workspaceDelete('lte-pr-9', { tree: true })).conversations, 2, 'one\'s own there, and another\'s');
  assert.ok(calls.includes('DELETE /api/v1/namespaces/dev-lte-pr-9'), 'a workspace\'s own, left with no Installation to take it');
  assert.ok(calls.indexOf('MARK lte-pr-9 started') < calls.findIndex((c) => c.startsWith('DELETE')), 'off the list before anything of it goes');
  assert.equal(calls[calls.length - 1], 'TEARDOWN lte-pr-9', 'and the tree is the teardown\'s, after the pod - not taken here');
});

/** wsTeardown over a fake cluster that goes away in `rounds` reads, and a disk. */
async function tearingDown({
  rounds = 2, nsLabel = 'lte-pr-9', comesBack = false, installation = null,
} = {}) {
  const done = [];
  let reads = 0;
  let treeThere = true;
  const stubs = {
    INSTANCES:         '/apis/appsplus.io/v1alpha1/appinstances',
    LABEL_WORKSPACE:   'dev.rancher.io/workspace',
    WS_DELETE_WAIT_MS: 60_000,
    WORKSPACES_ROOT:   '/w',
    path:              { join: (...p) => p.join('/') },
    fs:                { existsSync: () => treeThere },
    CLEANUP_FINALIZER: 'appsplus.io/cleanup',
    k8s:               async(p, init = {}) => {
      if (init.method) {
        done.push(`${ init.method } ${ p }`);
        if (init.method === 'DELETE' && p.endsWith('/appinstances/lte-pr-9')) {
          installation = null;
        }

        return {};
      }
      if (installation && p.endsWith('/appinstances/lte-pr-9')) {
        return installation;
      }
      if (p.startsWith('/api/v1/pods')) {
        reads++;

        return { items: reads <= rounds ? [{ metadata: { name: 'pod' } }] : [] };
      }
      if (p.startsWith('/api/v1/namespaces/')) {
        if (reads > rounds) {
          throw Object.assign(new Error('gone'), { status: 404 });
        }

        return { metadata: { labels: { 'dev.rancher.io/workspace': nsLabel } } };
      }
      throw Object.assign(new Error('gone'), { status: 404 });
    },
    wsDeletingMark:    (name, fields) => done.push(`MARK ${ fields.step || fields.error }`),
    removeTree:        async() => {
      done.push(`TREE (pods left ${ Math.max(0, rounds - reads + 1) })`);
      treeThere = comesBack && !done.includes('TREE (pods left 0)') ? true : false;

      return true;
    },
    setTimeout:        (fn) => fn(),
  };
  const teardown = built(stubs, `${ slice('wsInstallationDelete') }\n${ slice('wsTeardown') }`.replace('await new Promise((resolve) => setTimeout(resolve, 5000));', 'await null;'), 'wsTeardown');

  await teardown('lte-pr-9');

  return done;
}

test('a removed workspace\'s tree is taken only once its pod has stopped, so nothing can make it again', async() => {
  const done = await tearingDown({ rounds: 2 });
  const tree = done.findIndex((d) => d.startsWith('TREE'));

  assert.ok(tree > done.indexOf('MARK waiting for its pod to stop'), done.join(' | '));
  assert.ok(done[tree].includes('pods left 0'), 'not while a pod is still up');
  assert.equal(done[done.length - 1], 'MARK done');
});

test('an Installation whose delete was refused, or that a restart came before, is deleted by the teardown, once', async() => {
  const at = '/apis/appsplus.io/v1alpha1/appinstances/lte-pr-9';
  const labels = { 'dev.rancher.io/workspace': 'lte-pr-9' };
  const of = async(metadata) => (await tearingDown({ installation: { metadata: { name: 'lte-pr-9', ...metadata } } })).filter((d) => d.endsWith(at));

  assert.deepEqual(await of({ labels }), [`PATCH ${ at }`, `DELETE ${ at }`], 'with the finalizer that has what it made taken');
  assert.deepEqual(await of({ labels, finalizers: ['appsplus.io/cleanup'] }), [`DELETE ${ at }`]);
});

test('a namespace that is not the workspace\'s is never waited for or deleted', async() => {
  const done = await tearingDown({ rounds: 0, nsLabel: 'something-else' });

  assert.ok(!done.some((d) => d.startsWith('DELETE /api/v1/namespaces/')), done.join(' | '));
});

test('the registrar leaves out a workspace being removed, and a new one of that name waits for it to go', () => {
  const registrar = slice('reconcileRegistrar');

  assert.match(registrar, /const removing = wsDeletingNames\(\);[\s\S]*if \(removing\.has\(name\)\) \{\n\s*continue;/);
  assert.match(source, /instance\?\.metadata\?\.deletionTimestamp \|\| wsDeletingNames\(\)\.has\(name\)/);
  // Let go only after a grace, its tree taken once more if something made it again.
  const tick = source.slice(source.indexOf('const wsDeleteTick = singleFlight('), source.indexOf('\n});\n', source.indexOf('const wsDeleteTick = singleFlight(')));

  assert.match(tick, /WS_DELETE_GRACE_MS[\s\S]*existsSync[\s\S]*removeTree\(name, 'again'\)[\s\S]*wsDeletingDrop\(name\)/);
});

test('a token is tried on the pod\'s own Rancher and every candidate, and nothing that is not a token or a URL reaches the shell', async() => {
  const { firstWorkingTokenScript } = await import('../workspace-provision.mjs');
  const script = firstWorkingTokenScript(['token-a:abc', "bad'; rm -rf /;'"], ['https://rancher.example/', '', "https://x'; id;'", 'https://dash.example']);

  assert.match(script, /^for H in "\$API" 'https:\/\/rancher\.example' 'https:\/\/dash\.example'; do$/m);
  assert.match(script, /T='token-a:abc'/);
  assert.doesNotMatch(script, /rm -rf|id;/);
  assert.match(script, /echo "\$T \$H"/, 'which Rancher it answered on, for the environment');
});

test('a resume that ran and ended is not said again in a fresh conversation', () => {
  const session = read('seed/claude-session.sh');
  const block = session.slice(session.indexOf('if [ -n "$CONVERSATION" ]; then'), session.indexOf('PROMPT=""', session.indexOf('if [ -n "$CONVERSATION" ]; then')));

  assert.doesNotMatch(block, /"\$\{OPEN\[@\]\}" 2>\/dev\/null \|\|\s*\n\s*claude/, 'no unconditional fresh fallback after a resume');
  assert.match(block, /\$\(\( \$\(date \+%s\) - tried \)\) -lt 10/);
});

test('ids read back off the shared disk are checked before they go near a shell, and a shell is never typed into', () => {
  const load = slice('wsSetupLoad');

  assert.match(load, /CONVERSATION_ID\.test\(/);
  // Never typed into a shell: agents-api's typing asks whether the agent is in the pane first (NOAGENT).
  assert.match(slice('typeIntoPane'), /CONVERSATION_ID\.test\(id\)[\s\S]*paneWrite\('\/conversations\/type'/);
  assert.match(read('seed/agent/state-api.mjs'), /lib\.paneSendScript\(\{\n[^\n]+, agent: true,\n\s+\}\)/);
  assert.match(slice('wsStartPane'), /CONVERSATION_ID\.test\(id\)/);
});

test('one preparation of a tree at a time, and the stamp is checked inside the lock', () => {
  const once = slice('wsPrepareOnce');

  assert.match(once, /wsLocked\(`\$\{ name \}\\u0000prepare`/);
  assert.ok(once.indexOf('wsSetup.prepared.get(name)') > once.indexOf('wsLocked('));
  assert.match(source, /async prepare\(record, say\) \{\n\s*await wsPrepareOnce\(/);
  assert.match(slice('workspacePrepare'), /wsPrepareOnce\(/);
});

test('every GitHub write a page makes goes through dev-api, which puts it on the store', () => {
  const reviews = read('reviews.ts');
  const github = read('github.ts');
  const gh = reviews.slice(reviews.indexOf('async function gh('), reviews.indexOf('\n}\n', reviews.indexOf('async function gh(')));
  const rest = github.slice(github.indexOf('async function rest('), github.indexOf('\n}\n', github.indexOf('async function rest(')));

  // Since step B4b a read is dev-api's too (GET /github/read): the page calls GitHub for nothing.
  assert.doesNotMatch(gh + rest, /fetch\(/, 'no direct fetch at all');
  assert.ok(gh.indexOf("method !== 'GET'") < gh.indexOf('return githubReadNow(path);'), 'a change is a write, a read is dev-api\'s');
  assert.match(gh, /writeGithub\(method, path, body, target\)/);
  assert.match(rest, /writeGithub\(method, path, body, itemOfPath\(path\)\)/);
  assert.match(github.slice(github.indexOf('export async function rerunFailed(')), /^[\s\S]{0,400}writeGithub\('POST'/);
  assert.match(github.slice(github.indexOf('export async function markReadyForReview(')), /^[\s\S]{0,300}markReady\(repo, number\)/);
  assert.doesNotMatch(gh + rest, /method: 'POST'|method: 'PUT'|method: 'PATCH'|method: 'DELETE'/);
  assert.match(source, /\['POST', \/\^\\\/github\\\/write\$\/, async\(m, url, body\) => ghWrite\(body\), 'p'\]/);
  // Since step B1 dev-api passes the write to external-services-api, which owns the store and puts
  // the write on it there.
  assert.match(slice('ghWrite'), /githubCall\('\/github\/write', \{ method: 'POST', body/);
  const service = read('ext-api/github-service.mjs');
  const apply = service.slice(service.indexOf('  async function ghWriteApply('), service.indexOf('\n  }\n', service.indexOf('  async function ghWriteApply(')));

  assert.match(apply, /ghStoreChanged\(item, 'write'\)[\s\S]*CONFIRM_MS/);
  assert.match(read('ext-api/ext-http.mjs'), /\['POST', re\('\\\\\/github\\\\\/write'\), \(m, url, body\) => service\.write\(body\)\]/);
});

/* ── One conversation of a title (lte-pr-1255) ─────────────────────────────────────────────── */

const newCommits = {
  title: 'Review #1255', newTitle: 'Review #1255: new commits', prompt: 'review the new commits', open: 'new',
};

test('a push and a re-request in one poll, with the review closed, make one "new commits" conversation, not two', async() => {
  // The review conversation had been closed: only what the two requests make is there.
  const it = conversationIn([]);
  const first = await it.say('lte-pr-1255', newCommits);
  const second = await it.say('lte-pr-1255', newCommits);

  assert.equal(first.reused, false);
  assert.equal(second.id, first.id, 'the second goes into the first');
  assert.equal(second.delivery, 'queued');
  assert.equal(it.list.filter((c) => c.title === 'Review #1255: new commits').length, 1);
});

test('new commits go into the "new commits" conversation that is there, running or stopped, rather than a second one', async() => {
  const running = conversationIn([['p-ws-1', 'Review #1255', true], ['p-ws-2', 'Review #1255: new commits', true]]);
  const typed = await running.say('ws', newCommits);

  assert.equal(typed.id, 'p-ws-2');
  assert.equal(typed.delivery, 'typed');
  assert.ok(!running.done.some((d) => d.startsWith('sessions new')));

  const stopped = conversationIn([['p-ws-1', 'Review #1255', true], ['p-ws-2', 'Review #1255: new commits', false]]);
  const resumed = await stopped.say('ws', newCommits);

  assert.equal(resumed.id, 'p-ws-2');
  assert.equal(resumed.delivery, 'queued');

  const review = conversationIn([['p-ws-1', 'Review #1255', false], ['p-ws-2', 'Review #1255: new commits', false]]);

  assert.equal((await review.say('ws', newCommits)).id, 'p-ws-1', 'a stopped review is still resumed first: it knows the most');
});

test('two requests with one once-key are told apart inside the workspace\'s lock, where the key is written', () => {
  const request = source.slice(source.indexOf('async function workspaceRequest('), source.indexOf('\n}\n', source.indexOf('async function workspaceRequest(')));
  const locked = request.slice(request.indexOf('return wsLocked(name, async() => {'));

  assert.ok(locked.indexOf('wsOnceRead()[asked.message.once]') > -1, 'checked inside the lock');
  assert.ok(locked.indexOf('wsOnceRead()[asked.message.once]') < locked.indexOf('wsConversation(name, message)'), 'before anything is registered');
  assert.ok(locked.indexOf('wsOnceWrite(message.once') < locked.indexOf('}).then('), 'and written before the lock is let go');
});

test('a thread already on GitHub is discussed with no way to change it, and the answer is the person\'s to post', async() => {
  const reviews = read('reviews.ts');
  const prompt = reviews.slice(reviews.indexOf('export function discussPrompt('), reviews.indexOf('\n}\n', reviews.indexOf('export function discussPrompt(')));

  assert.match(prompt, /lives === 'thread'[\s\S]*started by/);
  assert.match(prompt, /do not edit, resolve or reply to it yourself/);
});
