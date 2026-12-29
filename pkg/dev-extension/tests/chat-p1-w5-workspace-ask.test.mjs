// P1, W5: POST /workspaces may answer `deferred: true` with no conversation, when agents-api could not take the first
// message yet and the setup keeps it (`setup.pending`) and sends it itself. The page threw "registered no conversation"
// at that. Every page that asks for a workspace now asks through askWorkspace, which says what each of the three
// answers came to (made, deferred, a held 503 from a dev-api before W5), and the setup stage says what waits (UP-3n).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  firstWaitsWords, keepsFirstMessage, setupNeedsWords, setupStageView, SETUP_STAGE_USUAL, FIRST_WAITS_SLOW_S,
} from '../setup-stage.mjs';
import { updateWords } from '../chat-state.mjs';
import { PKG, read, fnOf } from './chat-p1-page-rig.mjs';

const SERVER_SIDE = new Set(['node_modules', 'dev-api', 'ext-api', 'ui-aggregator-api', 'seed', 'agent-seed', 'tests', 'builder', 'certs', 'assets', 'l10n']);
// automation-scripts.mjs is a script run in the agent pod with curl, not a page: dev-api waits out what it cannot do yet.
const NOT_A_PAGE = new Set(['automation-scripts.mjs']);

function pageSources() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = dir ? `${ dir }/${ entry.name }` : entry.name;

      if (entry.isDirectory()) {
        if (!SERVER_SIDE.has(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|mjs|js|vue)$/.test(entry.name) && !/\.generated\.ts$|\.d\.ts$/.test(entry.name) && !NOT_A_PAGE.has(entry.name)) {
        out.push(rel);
      }
    }
  };

  walk('');

  return out;
}

/** The function or method a place in a file is in. */
function enclosing(text, at) {
  const end = text.indexOf('\n', at);
  const lines = text.slice(0, end < 0 ? text.length : end).split('\n').reverse();

  for (const line of lines) {
    const m = /^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)/.exec(line) || /^ {2,4}(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::[^{]*)?\{\s*$/.exec(line);

    if (m && !['if', 'for', 'while', 'switch', 'catch'].includes(m[1])) {
      return m[1];
    }
  }

  return '';
}

function sitesOf(re) {
  const found = [];

  for (const file of pageSources()) {
    const text = read(file);

    for (const m of text.matchAll(re)) {
      found.push(`${ file }:${ enclosing(text, m.index) }`);
    }
  }

  return found;
}

test('every page that posts to /workspaces goes through askWorkspace, which alone calls the request', () => {
  // The route itself, with or without a query, in any of the page's dev-api helpers, as a POST.
  const posts = sitesOf(/(['"`])(?:\$\{ ?DEV_API ?\})?\/workspaces(?:\?[^'"`]*)?\1\s*,\s*\{[^}]*method:\s*'POST'/g);

  assert.deepEqual(posts, ['workspace-service.ts:requestWorkspace'], 'one request, and nothing else posts to the route');
  const raw = sitesOf(/\brequestWorkspace\(/g).filter((site) => site !== 'workspace-service.ts:requestWorkspace');

  assert.deepEqual(raw, ['workspace-service.ts:askWorkspace'], 'the request is askWorkspace\'s alone');
  const callers = new Set(sitesOf(/\baskWorkspace\(/g).map((site) => site.split(':')[0]));

  for (const file of ['reviews.ts', 'stage-actions.ts', 'api-workspaces.ts', 'tools.ts', 'components/LiveTourRow.vue', 'components/WorkspaceReview.vue']) {
    assert.ok(callers.has(file), `${ file } asks through it`);
  }
  for (const file of pageSources()) {
    assert.doesNotMatch(read(file), /registered no conversation/, `${ file } throws at a deferred answer`);
  }
});

/** A function cut from a page's TypeScript, with what it calls stubbed, imported as TypeScript (node strips the types). */
async function load(head, source, stubs, file = 'cut.ts') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-w5-'));

  fs.writeFileSync(path.join(dir, file), `${ stubs }\n${ source }`);
  try {
    return await import(pathToFileURL(path.join(dir, file)).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const service = read('workspace-service.ts');
const conversations = read('conversations.ts');
const UNTIL = new Date(Date.now() + 10 * 60_000).toISOString();
const MADE = {
  name: 'fake-ws', created: true, conversation: { id: 'p-fake-ws-1', title: 'Fix #1', cli: '', reused: false, delivery: 'queued' }, setup: { state: 'working' },
};
const DEFERRED = {
  name: 'fake-ws', created: true, conversation: null, deferred: true, setup: { state: 'working', step: 'conversation', pending: [{ title: 'Fix #1', at: UNTIL }] },
};

async function askWith(answers) {
  const mod = await load('askWorkspace', [
    fnOf(conversations, 'export async function whileHeld'),
    fnOf(service, 'export async function askWorkspace('),
  ].join('\n'), [
    'type HeldStart = any; type WorkspaceRequest = any; type WorkspaceAnswer = any;',
    'export const asked: any[] = []; let answers: any[] = [];',
    'export function answerWith(list: any[]) { answers = list; }',
    'async function requestWorkspace(request: any) { asked.push(request); const next = answers.shift(); if (next instanceof Error) { throw next; } return next; }',
    'export const said: any[] = []; function startAnswered(answer: any, how: any) { said.push([answer.line || null, how.press]); }',
    // The person's agent: what is waited for before a request, and started behind an answer.
    'export const agent: string[] = []; export const its = { original: false };',
    'async function agentReady() { agent.push(`ready before ${ asked.length + 1 }`); } function agentOriginal() { return its.original; }',
    'async function readAgent() { return null; } async function agentWake() { agent.push(`woken after ${ asked.length }`); }',
  ].join('\n'));

  mod.answerWith(answers);

  return mod;
}

test('askWorkspace: a made workspace keeps its conversation; a deferred one has none and says so', async() => {
  const made = await askWith([MADE]);

  assert.deepEqual(await made.askWorkspace({ name: 'fake-ws' }), { ...MADE, deferred: false });
  const later = await askWith([DEFERRED]);
  const answer = await later.askWorkspace({ name: 'fake-ws', message: { prompt: 'go' } });

  assert.equal(answer.conversation, null);
  assert.equal(answer.deferred, true);
  assert.deepEqual(answer.setup, DEFERRED.setup, 'the setup with what it keeps');
  const missing = await askWith([{ ...DEFERRED, deferred: undefined, conversation: undefined }]);

  assert.deepEqual([(await missing.askWorkspace({ name: 'fake-ws' })).conversation, (await (await askWith([{ ...MADE, deferred: true }])).askWorkspace({})).deferred], [null, false], 'only an answer with no conversation is deferred');
});

test('askWorkspace: waits in line when there is no room, unless a hook asked, and the one sheet hears of a press only', async() => {
  const line = { id: 'q-1', place: 3 };
  const mod = await askWith([{ ...MADE, line }, MADE]);

  assert.deepEqual((await mod.askWorkspace({ name: 'fake-ws' })).line, line);
  await mod.askWorkspace({ name: 'fake-ws', room: '' }, undefined, { press: false });
  assert.deepEqual(mod.asked, [{ name: 'fake-ws', room: 'wait' }, { name: 'fake-ws' }]);
  assert.deepEqual(mod.said, [[line, true], [null, false]]);
});

test('askWorkspace: the person\'s agent is up before a message to a workspace that is there; one being made does not wait for it', async() => {
  const mod = await askWith([MADE, MADE, DEFERRED, { ...DEFERRED, line: { id: 'q-1', place: 3 } }, DEFERRED]);
  const settled = () => new Promise((resolve) => setImmediate(resolve));

  await mod.askWorkspace({ name: 'fake-ws', create: false, message: { prompt: 'go' } });
  assert.deepEqual(mod.agent.splice(0), ['ready before 1']);
  await mod.askWorkspace({ name: 'fake-ws', message: { prompt: 'go' } });
  await settled();
  assert.deepEqual(mod.agent.splice(0), [], 'made with its message taken: the agent was up');
  await mod.askWorkspace({ name: 'fake-ws', message: { prompt: 'go' } });
  await settled();
  assert.deepEqual(mod.agent.splice(0), ['woken after 3'], 'its message waits for an agent, so one is started');
  await mod.askWorkspace({ name: 'fake-ws', message: { prompt: 'go' } });
  mod.its.original = true;
  await mod.askWorkspace({ name: 'fake-ws', message: { prompt: 'go' } });
  await settled();
  assert.deepEqual(mod.agent, [], 'not for one that waits for room, nor the original, which is never at rest');
});

test('askWorkspace: a held 503 from a dev-api before W5 is asked again, with when it goes said (UP-4)', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const held = () => Object.assign(new Error('held'), { notYet: 'held', busy: 2, until: new Date(Date.now() + 5 * 60_000).toISOString(), retryAfter: 10 });
  const first = held();
  const mod = await askWith([first, held(), MADE]);
  const heard = [];
  const going = mod.askWorkspace({ name: 'fake-ws' }, (h) => heard.push(h));

  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(10_000);
  }
  const answer = await going;

  assert.equal(answer.conversation.id, 'p-fake-ws-1');
  assert.equal(mod.asked.length, 3);
  assert.deepEqual(heard[0], { busy: 2, until: first.until });
  assert.equal(heard.at(-1), null, 'cleared once it is asked through');
  const refused = await askWith([Object.assign(new Error('That workspace is not there.'), { status: 404 })]);

  await assert.rejects(refused.askWorkspace({ name: 'fake-ws' }), /not there/, 'a refusal is still an error');
});

test('a start whose first message waits has no conversation, and does not throw', async() => {
  const reviews = read('reviews.ts');
  const mod = await load('startWork', [
    fnOf(reviews, 'async function handleOf('),
    fnOf(reviews, 'async function startWork('),
    'export { startWork };',
  ].join('\n'), [
    'type Store = any; type WorkspaceRequest = any; type WorkspaceAnswer = any; type ProjectConversation = any;',
    'let answer: any = null; export function answerWith(a: any) { answer = a; }',
    'async function askWorkspace(request: any) { return { ...answer, conversation: answer.conversation || null, deferred: !answer.conversation && !!answer.deferred }; }',
    'async function creationValues() { return {}; }',
    'async function conversationHandle(workspace: string, id: string, title: string, cli: string) { return { workspace, id, title, cli }; }',
  ].join('\n'));

  mod.answerWith(DEFERRED);
  assert.deepEqual(await mod.startWork(undefined, { name: 'fake-ws', create: false, message: { prompt: 'go' } }), {
    workspace: 'fake-ws', conversation: null, created: true, reused: false, deferred: true,
  });
  mod.answerWith(MADE);
  assert.deepEqual((await mod.startWork(undefined, { name: 'fake-ws', create: false })).conversation, {
    workspace: 'fake-ws', id: 'p-fake-ws-1', title: 'Fix #1', cli: '',
  });
  // Every start carries it, so a page can tell a start that waits from one that is running.
  for (const name of ['startPrReview', 'startIssueFix', 'startIssueDocs', 'startJiraTriage', 'startAlertFix', 'startDependabotReview', 'startCiTriage']) {
    assert.match(fnOf(reviews, `export async function ${ name }(`), /return started;|return \{ \.\.\.started, /, name);
  }
  // And its place, when there is no room for it: nothing is running, so no page opens the workspace.
  mod.answerWith({ ...MADE, line: { id: 'q-1', place: 3 } });
  assert.deepEqual((await mod.startWork(undefined, { name: 'fake-ws' })).line, { id: 'q-1', place: 3 });
});

test('Ask the agent: a new conversation whose prompt waits is none yet, and is not thrown at', async() => {
  const stage = read('stage-actions.ts');
  const mod = await load('sayInWorkspace', `${ fnOf(stage, 'export function sendTarget(') }\n${ fnOf(stage, 'export async function sayInWorkspace(') }`, [
    'type ProjectConversation = any;',
    'let answer: any = null; let own: any[] = []; export function answerWith(a: any, list: any[] = []) { answer = a; own = list; }',
    'export const asked: any[] = [];',
    'async function askWorkspace(request: any) { asked.push(request); return { ...answer, conversation: answer.conversation || null, deferred: !answer.conversation && !!answer.deferred }; }',
    'export const listed: any[] = []; export const its: any = { fails: null };',
    'async function listConversations(workspace: string, how: any) { listed.push(how); if (its.fails) { throw its.fails; } return own; }',
    'const isProjectConversationId = () => true; const isDiscussion = () => false;',
    'const pickConversation = (list: any[]) => list[0] || null;',
    'async function conversationHandle(workspace: string, id: string, title: string) { return { workspace, id, title }; }',
  ].join('\n'));

  mod.answerWith(DEFERRED);
  assert.deepEqual(await mod.sayInWorkspace('fake-ws', 'Fix #1', 'go', { reuse: false }), {
    conversation: null, running: false, started: true, deferred: true,
  });
  mod.answerWith(MADE);
  assert.deepEqual((await mod.sayInWorkspace('fake-ws', 'Fix #1', 'go', { reuse: false })).conversation, { workspace: 'fake-ws', id: 'p-fake-ws-1', title: 'Fix #1' });
  const kept = { id: 'p-fake-ws-2', title: 'Review #2' };

  mod.answerWith(DEFERRED, [kept]);
  assert.equal((await mod.sayInWorkspace('fake-ws', '', 'again')).conversation, kept, 'one that is there is still the one');

  // An agent at rest says nothing of the conversations there are: it is started for the list, or a second was made.
  assert.deepEqual(mod.listed, [{ wake: true, again: true }]);
  mod.asked.length = 0;
  mod.its.fails = Object.assign(new Error('Your agent didn\'t start.'), { agentDown: true });
  await assert.rejects(mod.sayInWorkspace('fake-ws', '', 'again'), /didn't start/);
  assert.equal(mod.asked.length, 0);
});

/* ── UP-3n: the setup stage, while the setup keeps a first message ─────────────────────────── */

const T0 = Date.parse('2026-12-19T10:00:00.000Z');
const iso = (s) => new Date(T0 + s * 1000).toISOString();
const ready = { bundle: iso(1), namespace: iso(3), pod: iso(40), prepare: iso(60) };
const keeping = (extra = {}) => ({
  repo: 'octocat/reading-list', requestedAt: iso(0), state: 'working', step: 'conversation', done: ready,
  note: 'sending the message for Fix #1', pending: [{ title: 'Fix #1', at: iso(61) }], ...extra,
});
const MISSED = 'fake-ws did not get its first message, so it is still waiting.';
const UP_3N = 'Setting up: waiting for Claude to be ready, then the first message sends by itself. You can close this. Next up shows it when your agent needs you or when the fix is ready.';

test('UP-3n: a first message kept with no hold says it sends by itself, with no Retry and no problem', () => {
  const view = setupStageView(keeping({ error: 'agents-api: it does not serve that path yet (404)', said: MISSED }), { now: T0 + 65_000 });

  assert.equal(view.line, UP_3N);
  assert.equal(view.retry, false, 'it already tries by itself');
  assert.equal(view.problem, null, 'nothing has gone wrong, whatever dev-api said of the last try');
  assert.equal(view.slow, false);
  assert.equal(view.rows.find((r) => r.id === 'start').state, 'running');
  assert.equal(firstWaitsWords({ pending: [{ title: 'Fix #1' }] }, 'agy'), 'waiting for Antigravity to be ready, then the first message sends by itself', 'the person\'s default agent');
  assert.equal(firstWaitsWords({ pending: [{ title: 'Fix #1', cli: 'agy' }] }, ''), 'waiting for Antigravity to be ready, then the first message sends by itself', 'the message\'s own, first');
  assert.match(setupStageView(keeping(), { now: T0 + 65_000, cli: 'agy', kind: 'review' }).line, /^Setting up: waiting for Antigravity to be ready, then the first message sends by itself\. .*when the findings are ready\.$/);
});

test('UP-3n gives way only to a hold (UP-3) and to dev-api giving up (failed); a step before the agent is not it', () => {
  const held = { busy: 1, until: iso(900) };

  assert.equal(setupStageView(keeping({ held }), { now: T0 + 65_000 }).line, `Setting up: ${ updateWords('note', held) }. You can close this. Next up shows it when your agent needs you or when the fix is ready.`);
  const failed = setupStageView(keeping({ state: 'failed', error: 'boom', said: MISSED, finishedAt: iso(70) }), { now: T0 + 80_000 });

  assert.equal(failed.line, 'Setup stopped.');
  // dev-api's bound on an overdue first message: the agent may be running for another conversation, so it is not reached
  // rather than not started (the designer's round 7c finding 3).
  assert.deepEqual(failed.problem, { sentence: 'Workbench could not reach the agent.', fix: MISSED });
  const started = (extra) => setupStageView(keeping({ state: 'failed', said: MISSED, finishedAt: iso(70), ...extra }), { now: T0 + 80_000 }).problem.sentence;

  assert.equal(started({ pending: [] }), 'Workbench could not start the agent.', 'nothing kept: its start failed');
  assert.equal(started({ step: 'delivered' }), 'Workbench could not reach the agent.', 'kept at the step after');
  assert.equal(started({ step: 'prepare', done: { bundle: iso(1), namespace: iso(3), pod: iso(40) } }), 'Workbench could not prepare the agent.', 'kept, but failed before the agent');
  assert.equal(failed.retry, true, 'Retry comes with the failed state');
  assert.notEqual(setupStageView(keeping({ pending: [] }), { now: T0 + 65_000 }).line, UP_3N, 'nothing kept, nothing said of it');
  const earlier = setupStageView(keeping({ step: 'prepare', done: { bundle: iso(1), namespace: iso(3), pod: iso(40) } }), { now: T0 + 50_000 });

  assert.notEqual(earlier.line, UP_3N, 'a message is kept from the start, but the setup is not yet starting the agent');
  assert.deepEqual([keepsFirstMessage(null), keepsFirstMessage(keeping({ step: 'delivered' })), keepsFirstMessage(keeping({ held }))], [false, true, false]);
  // dev-api giving up past its bound is failed, not a long wait: no "taking longer" on the row it stopped at.
  const gaveUp = setupStageView(keeping({ state: 'failed', said: MISSED, finishedAt: iso(61 + 2 * FIRST_WAITS_SLOW_S) }), { now: T0 + 3 * 3600_000 });

  assert.equal(keepsFirstMessage(keeping({ state: 'failed' })), false);
  assert.equal(gaveUp.slow, false);
  assert.deepEqual([gaveUp.rows.find((r) => r.id === 'start').state, gaveUp.rows.find((r) => r.id === 'start').time], ['error', '10 min 1 s'], 'the step\'s own time, frozen where it stopped');
});

test('UP-3n on a finished workspace taken back to its conversation step is timed from the message, not from the old steps', () => {
  const old = Date.parse('2026-12-18T09:00:00.000Z');
  const ago = (s) => new Date(old + s * 1000).toISOString();
  const record = keeping({
    requestedAt: ago(0), done: { bundle: ago(1), namespace: ago(3), pod: ago(40), prepare: ago(60) }, pending: [{ title: 'Ask', at: iso(0) }],
  });
  const view = setupStageView(record, { now: T0 + 4_000 });

  assert.equal(view.line, UP_3N, 'a day after its last step, and seconds after the message');
  assert.equal(view.rows.find((r) => r.id === 'start').time, '4 s');
});

/* ── The pages that start work ────────────────────────────────────────────────────────────── */

const rail = read('components/WorkspaceRail.vue');

/** A Vue options member, from its head to its closing at the member indent. */
function memberOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf('\n    },\n', start) + 6);
}

test('the rail\'s banner says UP-3n for a kept message, in a try and between tries, and a failed try is not said over it', () => {
  // eslint-disable-next-line no-new-func
  const banner = new Function('updateWords', 'firstWaitsWords', 'keepsFirstMessage', 'setupNeedsWords', `return { ${ memberOf(rail, '    setupBanner() {') } }`)(updateWords, firstWaitsWords, keepsFirstMessage, setupNeedsWords).setupBanner;
  const said = (setup, defaultCli = '') => banner.call({ setup, defaultCli });
  const UP_3N_BANNER = 'Setting up: waiting for Claude to be ready, then the first message sends by itself.';

  assert.equal(said(keeping({ error: 'connect ECONNREFUSED', said: MISSED })).text, UP_3N_BANNER);
  assert.equal(said(keeping({ state: 'waiting', said: MISSED })).text, UP_3N_BANNER, 'between tries is no new state');
  assert.equal(said(keeping({ state: 'waiting' })).retry, false);
  assert.equal(said(keeping(), 'agy').text, 'Setting up: waiting for Antigravity to be ready, then the first message sends by itself.');
  assert.equal(said(keeping()).retry, false);
  assert.equal(said(keeping({ held: { busy: 1, until: iso(900) } })).text, `Setting up: ${ updateWords('note', { busy: 1, until: iso(900) }) }.`);
  assert.equal(said(keeping({ pending: undefined, error: 'boom', said: 'The last message did not go.' })).text, 'Setting up: sending the message for Fix #1 (the last try failed: The last message did not go; trying again).');
  assert.equal(said(keeping({ state: 'failed', said: MISSED })).retry, true, 'dev-api gave up: Retry');
  assert.match(rail, /<WorkspaceSetupStage\n[^>]*:cli="defaultCli"/, 'the stage is told the person\'s agent');
});

test('the rail\'s say: a deferred message clears the notice and answers no conversation; its starts say nothing is running', async() => {
  // eslint-disable-next-line no-new-func
  const say = new Function('sayInWorkspace', 'setIssueStatus', `return { ${ memberOf(rail, '    async say(title, text,') } }`)(
    async() => ({ conversation: null, running: false, started: true, deferred: true }), async() => null,
  ).say;
  const rig = {
    workspace: { name: 'fake-ws' }, notice: 'before', closedMarks: {}, status: null, loaded: 0, shown: [],
    async loadConversations() {
      this.loaded++;
    },
    showConversation(id) {
      this.shown.push(id);
    },
  };

  assert.equal(await say.call(rig, 'Fix #1', 'go', true), null);
  assert.deepEqual([rig.notice, rig.loaded, rig.shown], ['', 1, []]);
  assert.match(memberOf(rail, '    async startFix() {'), /waits = !await this\.say\(`Fix #/);
  assert.match(memberOf(rail, '    async startFix() {'), /deferred: waits = false \} = await startIssueFix\(/);
  assert.match(memberOf(rail, '    async startFix() {'), /waits \? '' : 'The fix is running;/);
  assert.match(memberOf(rail, '    async startReview() {'), /\(await startPrReview\([^\n]*\)\)\.deferred;/);
  assert.match(memberOf(rail, '    async startReview() {'), /this\.notice = waits \? '' : 'The review has started;/);
  assert.match(memberOf(rail, '    async jiraStep(action) {'), /\(await startJiraTriage\([^\n]*\)\)\.deferred;/);
  assert.match(memberOf(rail, '    async jiraStep(action) {'), /this\.notice = waits \? '' : `\$\{ TRIAGE_ACTIONS/);
  assert.match(rail, /\/\/ None yet while agents-api cannot take it \(W5\)[^\n]*\n\s+if \(conversation\) \{\n\s+this\.conversations = \[\.\.\.this\.conversations, conversation\];/);
});

test('the PR view, a code discussion and a Dependabot review take a start with no conversation', async() => {
  const pr = read('components/WorkspacePr.vue');

  assert.match(pr, /reviewSession\.value = started\.conversation\?\.id \|\| null;/);
  assert.match(pr, /if \(started\.conversation\) \{\n\s+toast\(`Checks triage opened as "\$\{ started\.conversation\.title \}"/);
  assert.match(read('components/code/CodeDiscussion.vue'), /if \(!conversation\) \{\n\s+draft\.value = '';\n\n\s+return;\n\s+\}\n\s+current\.value = conversation\.id;/);
  assert.match(fnOf(read('reviews.ts'), 'export async function startDependabotReview('), /conversation: started\.conversation\?\.id \|\| '', title,/);

  const mod = await load('readBotVerdicts', fnOf(read('home/home-data.ts'), 'async function readBotVerdicts('), [
    'type Json = any;',
    'export const home: any = { botReviews: {} }; export const refreshed: any[] = [];',
    'let listed: any[] = []; export function listWith(list: any[]) { listed = list; }',
    'async function listConversations() { return listed; }',
    'async function refreshDependabotReview(review: any) { refreshed.push(review); return { ...review, state: "running" }; }',
    'export { readBotVerdicts };',
  ].join('\n'));

  mod.home.botReviews = { 7: { pr: 7, workspace: 'pr-7', conversation: '', title: 'Dependabot review #7', verdict: null } };
  mod.listWith([{ id: 'p-pr-7-1', title: 'Something else', attach: {} }, { id: 'p-pr-7-2', title: 'Dependabot review #7', attach: {} }]);
  await mod.readBotVerdicts();
  assert.equal(mod.refreshed[0].conversation, 'p-pr-7-2', 'found by its title once it is there');
  mod.refreshed.length = 0;
  mod.home.botReviews = { 7: { pr: 7, workspace: 'pr-7', conversation: '', verdict: null } };
  mod.listWith([{ id: 'p-pr-7-3', attach: {} }]);
  await mod.readBotVerdicts();
  assert.deepEqual(mod.refreshed, [], 'no id and no title is no conversation');
  mod.home.botReviews = { 7: { pr: 7, workspace: 'pr-7', conversation: 'p-pr-7-1', title: 'Dependabot review #7', verdict: null } };
  mod.listWith([{ id: 'p-pr-7-2', title: 'Dependabot review #7', attach: {} }, { id: 'p-pr-7-1', title: 'Renamed', attach: {} }]);
  await mod.readBotVerdicts();
  assert.equal(mod.refreshed[0].conversation, 'p-pr-7-1', 'an id is still the id');
});

/* ── The coordinator's two rulings: dev-api's own patience, and a fork whose start is held ─────────────────────────── */

test('UP-3n-slow: one state through every try and the gaps between them, with the slow note 5 min after the message was kept', () => {
  // dev-api gives the message for 120 s (its `until`), waits, and gives again: `working` in a give, `waiting` between.
  const cycle = (s) => {
    const n = Math.floor((s - 61) / 150);
    const inGive = (s - 61) % 150 < 120;

    return keeping({
      state: inGive ? 'working' : 'waiting', said: inGive ? '' : MISSED, error: inGive ? '' : 'agents-api: it does not serve that path yet (404)',
      pending: [{ title: 'Fix #1', at: iso(61), ...(inGive ? { until: iso(61 + n * 150 + 120) } : {}) }],
    });
  };
  const start = (view) => view.rows.find((r) => r.id === 'start');

  for (let s = 62; s < 61 + 900; s += 7) {
    const view = setupStageView(cycle(s), { now: T0 + s * 1000 });
    const late = s - 61 > FIRST_WAITS_SLOW_S;

    assert.equal(view.line, UP_3N, `the line at ${ s - 61 } s`);
    assert.deepEqual([view.problem, view.retry], [null, false], `nothing wrong and nothing to press at ${ s - 61 } s`);
    assert.equal(view.slow, late, `slow at ${ s - 61 } s`);
    assert.equal(start(view).state, late ? 'warn' : 'running', `the row at ${ s - 61 } s`);
    assert.equal(/^Taking longer than usual · /.test(start(view).time), late, `the row's time at ${ s - 61 } s`);
  }
  const just = setupStageView(keeping(), { now: T0 + (61 + FIRST_WAITS_SLOW_S) * 1000 });
  const past = setupStageView(keeping(), { now: T0 + (61 + FIRST_WAITS_SLOW_S + 1) * 1000 });

  assert.deepEqual([just.slow, start(just).time], [false, '5 min']);
  assert.deepEqual([past.slow, start(past).time], [true, 'Taking longer than usual · 5 min 1 s'], 'timed from when the message was kept');
  assert.ok(FIRST_WAITS_SLOW_S * 1000 > 2 * SETUP_STAGE_USUAL.start * 1000, 'later than the step\'s own slow time, which a rollout passes');
});

test('a fork whose pane start met the hold is kept until its `until`, and only that', async(t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { holdForkStart, startHeldOf, releaseStart, startHolds } = await import('../start-holds.mjs');
  const now = Date.parse('2026-12-19T10:00:00.000Z');
  const held = { busy: 2, until: '2026-12-19T10:05:00.000Z' };

  assert.equal(holdForkStart({ id: 'p-fake-ws-3', started: false, startsLater: { note: 'held', held } }, now), true);
  assert.deepEqual(startHeldOf('p-fake-ws-3'), held);
  assert.equal(holdForkStart({ id: 'p-fake-ws-4', started: true, startsLater: { held } }, now), false, 'one that started');
  assert.equal(holdForkStart({ id: 'p-fake-ws-5', started: false, startsLater: { note: 'agents-api is rolling out' } }, now), false, 'not a hold: no time it starts by');
  assert.equal(holdForkStart({ id: 'p-fake-ws-6', started: false, startsLater: { held: { busy: 1, until: '2026-12-19T09:59:00.000Z' } } }, now), false, 'a hold already over');
  assert.equal(holdForkStart(null, now), false);
  assert.deepEqual(Object.keys(startHolds), ['p-fake-ws-3']);
  t.mock.timers.tick(5 * 60_000 - 1);
  assert.ok(startHeldOf('p-fake-ws-3'), 'until its until');
  t.mock.timers.tick(1);
  assert.equal(startHeldOf('p-fake-ws-3'), null, 'then an ordinary resting fork');
  holdForkStart({ id: 'p-fake-ws-7', started: false, startsLater: { held } }, now);
  releaseStart('p-fake-ws-7');
  assert.equal(startHeldOf('p-fake-ws-7'), null);
  for (const [file, head] of [['conversations.ts', 'export async function forkConversation('], ['agent.ts', 'export async function forkAgentSession(']]) {
    assert.match(fnOf(read(file), head), /timeoutMs: 180_000,\n {2}\}\);\n\n {2}holdForkStart\(forked\);\n/, `${ file }'s fork keeps it`);
  }
});

test('a held fork\'s chat says UP-4 with its until in the status row, not that it rests; its pane starting ends it', () => {
  const pane = read('components/ChatPane.vue');
  const held = { busy: 2, until: '2026-12-19T10:05:00.000Z' };
  // eslint-disable-next-line no-new-func
  const words = new Function('startHeldOf', 'updateWords', `return { ${ memberOf(pane, '    startsLaterWords() {') } }`)((id) => (id === 'p-fake-ws-3' ? held : null), updateWords).startsLaterWords;

  assert.equal(words.call({ session: 'p-fake-ws-3' }), updateWords('start', held));
  assert.match(words.call({ session: 'p-fake-ws-3' }), /^Starting once Workbench updates, by .+ at the latest\.$/);
  assert.equal(words.call({ session: 'p-fake-ws-1' }), '');
  const row = pane.slice(pane.indexOf('data-testid="chat-status-state"'));
  const later = row.indexOf('v-else-if="(restingShown || goneShown) && startsLaterWords"');

  assert.ok(later > 0, 'drawn while it rests or is gone');
  assert.ok(later < row.indexOf('v-else-if="restingShown && restingWords"') && later < row.indexOf('data-testid="chat-resting"') && later < row.indexOf('data-testid="chat-gone"'), 'before every resting and gone line');
  // The designer's placement: one branch of the state's chain, so it replaces the resting line; the waiting token, still.
  const drawn = row.slice(later, row.indexOf('</Row>', later));

  assert.match(row.slice(row.lastIndexOf('<', later), later), /^<Row\n\s+$/, 'a branch of the chain, not beside it');
  assert.match(drawn, /<UiDot\n\s+tone="waiting"\n\s+size="sm"\n\s+\/>/);
  assert.doesNotMatch(drawn, /pulse|muted/, 'still, and not the resting line\'s tone');
  assert.match(drawn, /<UiText\n\s+size="sm"\n\s+tone="waiting"\n\s+truncate\n\s+:title="startsLaterWords"\n\s+>\n\s+\{\{ startsLaterWords \}\}/);
  assert.doesNotMatch(drawn, /Sending a message|is resting/);
  const released = [];
  // eslint-disable-next-line no-new-func
  const watcher = new Function('releaseStart', `return { ${ pane.slice(pane.indexOf("    'state.phase'(phase) {"), pane.indexOf('\n    },\n', pane.indexOf("    'state.phase'(phase) {")) + 6) } }`)((id) => released.push(id))['state.phase'];

  for (const phase of ['absent', 'gone', 'reconnecting', '', 'idle', 'working', 'waiting', 'question', 'permission']) {
    watcher.call({ session: `s-${ phase }` }, phase);
  }
  assert.deepEqual(released, ['s-idle', 's-working', 's-waiting', 's-question', 's-permission'], 'a running pane, not a rest or a reconnect');
  assert.match(memberOf(rail, '    async forkLive(conversation) {'), /if \(startHeldOf\(forked\.id\)\) \{\n\s+this\.keptChats = \{ \.\.\.this\.keptChats, \[forked\.id\]: true \};\n\s+\}/, 'the rail keeps its chat on show');
});

test('the designer\'s fix 3: no Open conversation while setup holds its first message, failed included; the phone the same', () => {
  // eslint-disable-next-line no-new-func
  const members = new Function('chatInLine', `return { ${ ['    chatMounted(c) {', '    setupHolds(c) {', '    setupTabWords(c) {'].map((head) => memberOf(rail, head)).join(',') } }`)(() => false);
  const BEFORE = 'Your agent starts here once the workspace is set up.';
  const AFTER = 'This conversation starts once setup goes on. Its first message is kept.';
  const words = (setup, c, extra = {}) => members.setupTabWords.call({
    ...members, setup, setupBanner: setup && setup.state !== 'done' ? { text: 'x' } : null, recentLive: {}, keptChats: {}, ...extra,
  }, c);
  const kept = { id: 'p-ws-1', title: 'Fix #1' };
  const failed = (extra) => keeping({ state: 'failed', finishedAt: iso(70), ...extra });

  assert.equal(words(keeping({ pending: [{ ...kept, at: iso(61) }] }), kept), BEFORE, 'before a failure');
  assert.equal(words(keeping(), { id: 'p-ws-9' }), BEFORE, 'before a failure, for any');
  assert.equal(words(failed({ pending: [{ ...kept, at: iso(61) }] }), kept), AFTER, 'kept for agents-api (W5)');
  assert.equal(words(failed({ pending: [], conversations: [{ ...kept, delivery: 'queued', takenAt: null }] }), kept), AFTER, 'queued for its pane (W4)');
  // Once failed, an ordinary conversation is opened as any is, and one setup no longer holds is too.
  assert.equal(words(failed({ pending: [{ ...kept, at: iso(61) }] }), { id: 'p-ws-9' }), '');
  assert.equal(words(failed({ pending: [], conversations: [{ ...kept, delivery: 'queued', takenAt: iso(65) }] }), kept), '', 'taken');
  assert.equal(words(failed({ pending: [], conversations: [{ ...kept, delivery: 'typed', takenAt: null }] }), kept), '', 'typed, not queued');
  assert.equal(words(failed({ pending: [{ title: 'Fix #1', at: iso(61) }] }), kept), '', 'no id: not known to be this one');
  assert.equal(words(null, kept), '', 'no setup');
  assert.equal(words(keeping({ state: 'done', pending: [{ ...kept, at: iso(61) }] }), kept), '', 'done');
  assert.equal(words(failed({ pending: [{ ...kept, at: iso(61) }] }), { ...kept, alive: true }), '', 'its chat is up');
  assert.equal(words(failed({ pending: [{ ...kept, at: iso(61) }] }), kept, { keptChats: { [kept.id]: true } }), '', 'kept at rest');
  // The tab and the phone's body draw it, with no button, ahead of the resting one with its Open conversation.
  assert.match(rail, /<UiEmptyState\n\s+v-else-if="shownConversation && shownConversation\.id === c\.id && setupTabWords\(c\)"\n\s+:description="setupTabWords\(c\)"\n\s+data-testid="rail-setup-tab"\n\s+\/>/);
  const phone = rail.indexOf('data-testid="rail-setup-tab-phone"');

  assert.match(rail, /<UiEmptyState\n\s+v-else-if="phoneChatConversation && setupTabWords\(phoneChatConversation\)"\n\s+:description="setupTabWords\(phoneChatConversation\)"\n\s+data-testid="rail-setup-tab-phone"\n\s+\/>/);
  assert.ok(phone > 0 && phone < rail.indexOf('v-else-if="phoneChatConversation"\n'), 'before the phone\'s Open conversation');
  assert.ok(rail.indexOf('data-testid="rail-setup-tab"') < rail.indexOf('description="This conversation is not running right now. Open it to start the agent here'), 'before the tab\'s');
});
