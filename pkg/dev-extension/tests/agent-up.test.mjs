// V77: what a page asks of the person's agent waits for it, in the one place every page's press comes through
// (conversations.ts: agentUp, conversationApi, listConversations), and what nobody pressed for leaves an agent that rests
// alone. Run here as they ship, over a dev-api that answers GET /me/agent, starts the agent for POST /me/agent/start, and
// refuses what is asked of one that is stopped.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { fnOf } from './chat-p1-page-rig.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const real = (file) => pathToFileURL(path.join(PKG, file)).href;
const dirs = [];
let runs = 0;

test.after(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const says = (state, adopted = false) => ({ pod: 'dev-u-sam/agent', state, adopted, reason: state === 'failed' ? 'image' : '', message: '', since: new Date().toISOString(), restart: { pending: false, workspaces: [], busy: [] } });
const refusal = (status, message, more = {}) => Object.assign(new Error(message), { status, ...more });
const STOPPED = () => refusal(503, 'agents-api: its person\'s agent is stopped');

/**
 * The page's modules over `it`: `state` (its person's agent), `starts` (what a start makes of it), `known` and `adopted`
 * (GET /me), `calls` (every request, in order) and `answer(method, path)` for the rest, asked of an agent that is up.
 */
async function page(it) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-up-'));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);

  dirs.push(dir);
  globalThis.agentUpWorld = Object.assign(it, { calls: [], back: 0 });
  write('vue.mjs', 'export const reactive = (o) => o; export const ref = (v) => ({ value: v });\n');
  write('api.mjs', `
const it = globalThis.agentUpWorld;
export const DEV_API = '';
export const meNow = { known: it.known !== false, record: { owner: 'u-sam', adopted: !!it.adopted, agentPod: 'x' } };
export const activeBase = () => '';
export async function devFetch(url, init = {}) {
  const method = init.method || 'GET';

  it.calls.push(method + ' ' + url);
  if (url === '/me/agent') { return it.says(it.state, !!it.adopted); }
  if (url === '/me/agent/start') { it.state = it.starts || 'running'; return it.says(it.state); }
  return it.answer(method, url);
}
`);
  write('agent-now.ts', read('agent-now.ts')
    .replace("from 'vue';", "from './vue.mjs';")
    .replace("from './api';", "from './api.mjs';")
    .replace("from './agent-start.mjs';", `from '${ real('agent-start.mjs') }';`)
    .replace('const AGENT_UP_EVERY_MS = 3_000;', 'const AGENT_UP_EVERY_MS = 5;'));
  const conv = read('conversations.ts');
  const line = (name) => new RegExp(`^(?:export )?const ${ name } = [^\\n]+;$`, 'm').exec(conv)[0];

  write('conv.ts', [
    "import { DEV_API, devFetch, meNow } from './api.mjs';",
    "import { agentNow, agentNotAnswering, readAgent, whenAgentUp } from './agent-now.ts';",
    `import { meRecordAdopted } from '${ real('me-record.mjs') }'; import { updateWords } from '${ real('chat-state.mjs') }';`,
    'type Json = any; type ProjectConversation = any;',
    'const it = (globalThis as any).agentUpWorld;',
    'const podStateBack = () => { it.back++; }; const forgetPushedLists = () => {};',
    "const requireAgents = async() => ({ agent: { projectSessions: (w: string) => devFetch('/agents-api/project-sessions/' + w) } });",
    'const workspacePod = async() => \'pod-0\'; const workspaceNamespace = (w: string) => w; const WORKSPACE_CONTAINER = \'workspace\';',
    "const attachment = (id: string) => ({ id }); const conversationPath = (id: string, more = '') => '/conversations/' + id + more;",
    line('CONVERSATION_CALL_MS'), line('MAYBE_DONE'),
    fnOf(conv, 'export function agentOriginal('), fnOf(conv, 'export async function agentUp<T>('), fnOf(conv, 'async function agentLeft<T>('),
    fnOf(conv, 'export function agentReady('), fnOf(conv, 'export async function conversationApi('), fnOf(conv, 'async function conversationCall('),
    fnOf(conv, 'export async function listConversations('), fnOf(conv, 'export async function restConversation('), fnOf(conv, 'export async function whileHeld<T>('),
    'type HeldStart = any;',
    "export { agentNow, readAgent } from './agent-now.ts';",
  ].join('\n'));

  return import(`${ pathToFileURL(path.join(dir, 'conv.ts')).href }?${ ++runs }`);
}

/** A dev-api whose agent answers `made` while it runs and is refused while it doesn't. */
const world = (more) => {
  const it = { says, answer: () => (it.state === 'running' ? { id: 'p-1' } : Promise.reject(STOPPED())), ...more };

  return it;
};
const SAVE = { method: 'POST', body: '{}' };

test('a press is made once its agent is up: one that rests is started first, and nothing is refused on the way', async() => {
  const it = world({ state: 'stopped' });
  const conv = await page(it);

  assert.deepEqual(await conv.conversationApi('/conversations', SAVE), { id: 'p-1' });
  assert.deepEqual(it.calls, ['GET /me/agent', 'POST /me/agent/start', 'POST /conversations']);
  assert.equal(it.back, 1, 'and what the pod\'s reads failed on while it rested is let go of');
});

test('one that went to rest since the page last heard is started then, and the press made again', async() => {
  const it = world({ state: 'running' });
  const conv = await page(it);

  await conv.readAgent();
  it.state = 'stopped';
  it.calls.length = 0;
  assert.deepEqual(await conv.conversationApi('/conversations', SAVE), { id: 'p-1' });
  assert.deepEqual(it.calls, ['POST /conversations', 'GET /me/agent', 'POST /me/agent/start', 'POST /conversations']);
});

test('a write whose answer never came may have been done, so it is not made twice', async() => {
  const it = world({ state: 'running' });
  const conv = await page(it);

  it.answer = () => {
    it.state = 'stopped';
    throw refusal(503, 'agents-api didn\'t answer; it may have done it');
  };
  await assert.rejects(conv.conversationApi('/conversations', SAVE), /it may have done it/);
  assert.equal(it.calls.filter((c) => c === 'POST /conversations').length, 1);
  assert.equal(it.calls.includes('POST /me/agent/start'), false);
});

test('a restart held for running replies is whileHeld\'s to wait out, around the agent\'s wait', async() => {
  const it = world({ state: 'running' });
  const conv = await page(it);
  const heard = [];
  let n = 0;

  it.answer = () => {
    if (!n++) {
      throw refusal(503, 'Not yet.', { notYet: 'held', busy: 1, until: new Date(Date.now() + 60_000).toISOString(), retryAfter: 0.01 });
    }

    return { id: 'p-1' };
  };
  assert.deepEqual(await conv.whileHeld(() => conv.conversationApi('/conversations', SAVE), (held) => heard.push(held?.busy ?? null)), { id: 'p-1' });
  assert.deepEqual(heard, [1, null], 'said while it is held, and not after');
  assert.equal(it.calls.filter((c) => c === 'GET /me/agent').length, 1, 'its state is not asked about for a hold');
});

test('an agent that doesn\'t start says why, as an error the page knows for the agent\'s', async() => {
  const conv = await page(world({ state: 'stopped', starts: 'failed' }));

  await assert.rejects(conv.conversationApi('/conversations', SAVE), (e) => e.agentDown === true && e.message === 'Your agent didn\'t start: its image couldn\'t be downloaded.');
  const other = await page(world({ state: 'running', answer: () => Promise.reject(refusal(400, 'No such workspace.')) }));

  await assert.rejects(other.conversationApi('/conversations', SAVE), (e) => e.agentDown === undefined && e.message === 'No such workspace.');
});

test('a read never starts it, nor does stopping a conversation, which one at rest has stopped already', async() => {
  const it = world({ state: 'stopped' });
  const conv = await page(it);

  await assert.rejects(conv.conversationApi('/conversations/p-1/read?what=screen'), /is stopped/);
  assert.equal(await conv.restConversation('p-1'), undefined);
  assert.equal(it.calls.includes('POST /me/agent/start'), false);
  it.answer = () => Promise.reject(refusal(503, 'busy'));
  it.state = 'running';
  await assert.rejects(conv.restConversation('p-1'), /busy/, 'one that runs and refuses is an error still');
});

test('the list: opened, it starts the agent; on a page\'s own beat, one that rests is not started and not asked', async() => {
  const it = world({ state: 'stopped' });

  it.answer = () => (it.state === 'running' ? [{ id: 'p-1', title: 'The fix' }] : Promise.reject(STOPPED()));
  const conv = await page(it);

  await assert.rejects(conv.listConversations('ws'));
  await assert.rejects(conv.listConversations('ws'));
  assert.deepEqual(it.calls, ['GET /me/agent', 'GET /me/agent'], 'its state is, since it may have come up');
  assert.deepEqual((await conv.listConversations('ws', { wake: true })).map((c) => c.id), ['p-1']);
  assert.equal(it.calls.filter((c) => c === 'POST /me/agent/start').length, 1);
  assert.deepEqual((await conv.listConversations('ws')).map((c) => c.id), ['p-1'], 'and once it is up the beat reads it');
});

test('the list, looked at: a failed agent is left to its Try again; pressed for, it is tried', async() => {
  const it = world({ state: 'failed' });

  it.answer = () => (it.state === 'running' ? [] : Promise.reject(STOPPED()));
  const conv = await page(it);

  await assert.rejects(conv.listConversations('ws', { wake: true }), { agentDown: true });
  assert.equal(it.calls.includes('POST /me/agent/start'), false);
  assert.deepEqual(await conv.listConversations('ws', { wake: true, again: true }), []);
  assert.equal(it.calls.filter((c) => c === 'POST /me/agent/start').length, 1);
});

test('the original agent\'s person: every press and read is the one request it was', async() => {
  const it = world({ state: 'running', adopted: true });

  it.answer = (method) => (method === 'GET' ? [] : { id: 'agent-1' });
  const conv = await page(it);

  await conv.conversationApi('/conversations', SAVE);
  await conv.agentReady();
  await conv.listConversations('ws', { wake: true });
  await conv.listConversations('ws');
  assert.deepEqual(it.calls, ['POST /conversations', 'GET /agents-api/project-sessions/ws', 'GET /agents-api/project-sessions/ws']);
});

// ── The sign-in sheet ────────────────────────────────────────────────────────────────────────────────────────────

/** agent-signin.ts as it ships, its flow's rules real, over `it.ready` (the agent's wait) and the calls it makes. */
async function sheet(it) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-up-signin-'));
  const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);

  dirs.push(dir);
  globalThis.signinWorld = Object.assign(it, { calls: [] });
  write('stubs.mjs', `
const it = globalThis.signinWorld;
export const reactive = (o) => o;
export const ref = (v) => ({ value: v });
export const agentNow = it.agentNow;
export const DEV_API = '';
export async function devFetch(url) { it.calls.push(url); return url === '/me/usage' ? { cli: { claude: { state: 'signed-out' } } } : {}; }
export const installState = { admin: false };
export const askHosted = () => true;
export const readKept = () => ''; export const writeKept = () => {};
export const refreshSetupStatus = () => Promise.resolve();
export const agentReady = () => { it.calls.push('agent'); return it.ready(); };
export const createConversation = async() => { it.calls.push('create'); return { id: 'agent-1' }; };
export const startConversationPane = async() => 'tmux';
export const conversationReady = async() => true;
export const readConversationPlace = async() => ({ text: 'https://claude.ai/oauth/authorize?code=true&client_id=abc\\nPaste code here' });
export const endConversation = async() => { it.calls.push('end'); };
`);
  write('agent-signin.ts', read('agent-signin.ts')
    .replace(/from '(?:vue|\.\/agent-now|\.\/api|\.\/install-state|\.\/connect|\.\/page-memory\.mjs)'/g, "from './stubs.mjs'")
    .replace("from './agent-signin.mjs'", `from '${ real('agent-signin.mjs') }'`)
    .replace(/import\('\.\/(?:conversations|setup-status)'\)/g, "import('./stubs.mjs')")
    .replace('const AGENT_LOOK_MS = 500;', 'const AGENT_LOOK_MS = 5;'));

  return import(`${ pathToFileURL(path.join(dir, 'agent-signin.ts')).href }?${ ++runs }`);
}

const soon = async(want) => {
  for (let i = 0; i < 200 && !want(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.ok(want(), 'it came to it');
};
const down = () => Object.assign(new Error('Your agent didn\'t start.'), { agentDown: true });

test('the sign-in asks for nothing until the agent is up, and then carries on by itself', async() => {
  let up = null;
  const it = { agentNow: { agent: { state: 'starting' } }, ready: () => new Promise((resolve) => {
    up = resolve;
  }) };
  const signin = await sheet(it);

  signin.askAgentSignin();
  await soon(() => up);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(it.calls, ['agent']);
  assert.equal(signin.signinAsk.step, 'starting');
  up();
  await soon(() => signin.signinAsk.step === 'url');
  assert.equal(it.calls.filter((c) => c === 'create').length, 1);
  signin.closeAgentSignin();
});

test('an agent that didn\'t start is the sheet\'s to say; its Try again carries the sign-in on', async() => {
  const it = { agentNow: { agent: { state: 'failed' } }, ready: () => (it.agentNow.agent.state === 'failed' ? Promise.reject(down()) : Promise.resolve()) };
  const signin = await sheet(it);

  signin.askAgentSignin();
  await soon(() => it.calls.length);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(signin.signinAsk.step, 'starting', 'not "could not start" over the agent\'s own words');
  assert.deepEqual(it.calls, ['agent'], 'not asked again and again either');
  it.agentNow.agent = { state: 'starting' };
  await soon(() => signin.signinAsk.step === 'url');
  assert.equal(it.calls.filter((c) => c === 'create').length, 1);
  signin.closeAgentSignin();
});

test('a sheet closed while the agent starts makes no conversation for it', async() => {
  let up = null;
  const it = { agentNow: { agent: { state: 'starting' } }, ready: () => new Promise((resolve) => {
    up = resolve;
  }) };
  const signin = await sheet(it);
  const answer = signin.askAgentSignin();

  await soon(() => up);
  signin.closeAgentSignin();
  up();
  assert.equal(await answer, false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(it.calls, ['agent']);
});
