// Step A1 of the data-model refactor: agents-api (the agent pod's state service) reached by dev-api
// over a Service, supervised by dev-api's lease holder, and the one place each conversation's state
// is computed - with the one copy of the rules, agent-activity.mjs (agents/docs/data-model/refactor-plan.md,
// step A; DD-2 in proposed-model.md).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { activityBucket, POD_SETTLE_MS } from '../agent-activity.mjs';
import {
  parseStates, foldConversations, nextRev, aiTitleIn, titleOf, cliOf, conversationIds, inWorkspace,
} from '../agent-conversations.mjs';
import {
  agentsApiDecision, agentsApiBackoff, agentsApiTokenOf, agentsApiSupervisor, agentsApiReason,
  AGENTS_API_VERSION, AGENTS_API_BACKOFF_MS, AGENTS_API_BACKOFF_MAX_MS, AGENTS_API_URL,
} from '../dev-api/agents-api.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = source('dev-api/server.mjs');

const NOW = Date.parse('2026-11-14T12:00:00Z');
const agoIso = (seconds) => new Date(NOW - (seconds * 1000)).toISOString();

// ── The supervision decision ────────────────────────────────────────────────────────────────

const answer = (status, version = AGENTS_API_VERSION, extra = {}) => ({ status, version, ...extra });

test('a good answer from the wanted version is used; any other 2xx is not believed', () => {
  assert.equal(agentsApiDecision(answer(200)), 'use');
  assert.equal(agentsApiDecision(answer(200, 0)), 'wait', 'something answered that is not agents-api');
});

test('nothing listening is a start for the lease holder, and nothing for anyone else', () => {
  const refused = { status: 0, code: 'ECONNREFUSED' };

  assert.equal(agentsApiDecision(refused), 'start');
  assert.equal(agentsApiDecision(refused, { holder: false }), 'wait');
});

test('a service that is slow, or broke off, took the connection: it is there, and nothing is run at it', () => {
  for (const code of ['TimeoutError', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'UND_ERR_SOCKET', '']) {
    assert.equal(agentsApiDecision({ status: 0, code }), 'wait', code);
  }
});

test('no Service to reach is not something an exec can fix', () => {
  assert.equal(agentsApiDecision({ status: 0, code: 'ENOTFOUND' }), 'wait');
  assert.equal(agentsApiDecision({ status: 0, code: 'EAI_AGAIN' }), 'wait');
});

test('a 401 is a token the pod did not mint: the holder runs start, anyone else asks for the token', () => {
  assert.equal(agentsApiDecision(answer(401)), 'start');
  assert.equal(agentsApiDecision(answer(401), { holder: false }), 'token');
});

test('the version is read before the status: an older service is replaced whatever it answered', () => {
  assert.equal(agentsApiDecision(answer(200, 2)), 'restart');
  assert.equal(agentsApiDecision(answer(401, 2)), 'restart', 'a 401 from an older service is not a token problem');
  assert.equal(agentsApiDecision(answer(404, 2)), 'restart');
  assert.equal(agentsApiDecision(answer(200, 2), { holder: false }), 'wait', 'replacing it is the holder\'s');
});

test('a 404 from the right version is a service started before the seed had the route', () => {
  assert.equal(agentsApiDecision(answer(404)), 'restart');
});

test('a newer service is neither trusted nor replaced: a restart would run the same seed', () => {
  assert.equal(agentsApiDecision(answer(200, AGENTS_API_VERSION + 1)), 'wait');
  assert.equal(agentsApiDecision(answer(401, AGENTS_API_VERSION + 1)), 'wait');
});

test('a service that is up and failing is not restarted for it', () => {
  assert.equal(agentsApiDecision(answer(500)), 'wait');
});

test('inside the backoff every exec waits, and a good answer is still used', () => {
  const ctx = { now: NOW, retryAt: NOW + 1 };

  for (const a of [{ status: 0, code: 'ECONNREFUSED' }, answer(401), answer(404), answer(200, 2)]) {
    assert.equal(agentsApiDecision(a, ctx), 'wait', JSON.stringify(a));
  }
  assert.equal(agentsApiDecision(answer(200), ctx), 'use');
  assert.equal(agentsApiDecision(answer(401), { now: NOW + 1, retryAt: NOW + 1 }), 'start', 'and over at retryAt');
});

test('the backoff doubles from thirty seconds to ten minutes', () => {
  const steps = [];
  let ms = 0;

  for (let i = 0; i < 8; i++) {
    ms = agentsApiBackoff(ms);
    steps.push(ms / 1000);
  }
  assert.equal(AGENTS_API_BACKOFF_MS, 30_000);
  assert.equal(AGENTS_API_BACKOFF_MAX_MS, 600_000);
  assert.deepEqual(steps, [30, 60, 120, 240, 480, 600, 600, 600]);
});

test('the token is the one state-api.sh prints, whichever way it ran', () => {
  const hex = 'ab'.repeat(32);

  assert.equal(agentsApiTokenOf(`state-api started (42) on 8111\ntoken ${ hex }\n`), hex);
  assert.equal(agentsApiTokenOf(`state-api already running (42) on 8111\ntoken ${ hex }`), hex);
  assert.equal(agentsApiTokenOf('state-api: did not come up; the browser will keep using exec'), '');
  assert.equal(agentsApiTokenOf('token \n'), '', 'status on a pod with no token file');
});

test('the reasons say what is wrong in words', () => {
  assert.match(agentsApiReason({ status: 0, code: 'ENOTFOUND' }), /no agents-api Service/);
  assert.match(agentsApiReason(answer(200, 2)), /version 2/);
  assert.match(agentsApiReason(answer(404)), /404/);
});

// ── The supervisor, with the pod and the network faked ──────────────────────────────────────

const TOKEN = 'cd'.repeat(32);

/**
 * A service that is down until `start` runs, then answers with `pid` to the minted token and 401 to
 * anything else; `restart` makes a new pid. `version` is what it says it is.
 */
function fakePod({ up = false, version = AGENTS_API_VERSION, routes = ['/conversations', '/healthz'] } = {}) {
  const pod = {
    up, version, routes, pid: 100, execs: [], token: TOKEN, asked: [],
  };

  pod.fetch = async(url, init) => {
    pod.asked.push({ url, token: init.headers['x-state-token'] || '' });
    if (!pod.up) {
      throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    }
    const headers = { 'x-state-api': String(pod.version) };
    const at = new URL(url).pathname;

    if (init.headers['x-state-token'] !== pod.token) {
      return new Response(JSON.stringify({ version: pod.version, error: 'No.' }), { status: 401, headers });
    }
    if (!pod.routes.includes(at)) {
      return new Response(JSON.stringify({ version: pod.version, error: 'No such path.' }), { status: 404, headers });
    }

    return new Response(JSON.stringify({
      version: pod.version, ok: true, service: { pid: pod.pid }, conversations: [],
    }), { status: 200, headers });
  };
  pod.exec = async(verb) => {
    pod.execs.push(verb);
    if (verb === 'status') {
      return { pod: 'agent-x', out: `${ pod.up ? 'running 7' : 'not running' }\ntoken ${ pod.token }\n` };
    }
    if (verb === 'restart' || !pod.up) {
      pod.up = true;
      pod.pid += 1;
      Object.assign(pod, pod.next || {});

      return { pod: 'agent-x', out: `state-api started (7) on 8111\ntoken ${ pod.token }\n` };
    }

    return { pod: 'agent-x', out: `state-api already running (7) on 8111\ntoken ${ pod.token }\n` };
  };

  return pod;
}

function client(pod, { holder = true, clock = { t: NOW } } = {}) {
  const lines = [];
  const api = agentsApiSupervisor({
    fetch: pod.fetch, exec: pod.exec, holder: () => holder, log: (line) => lines.push(line), now: () => clock.t,
  });

  return { api, lines, clock };
}

test('a service that does not answer is started with one exec, and the read then succeeds', async() => {
  const pod = fakePod();
  const { api, lines } = client(pod);
  const body = await api.call('/conversations');

  assert.equal(body.ok, true);
  assert.deepEqual(pod.execs, ['start']);
  assert.equal(pod.asked.at(-1).token, TOKEN, 'with the token the start printed');
  const report = api.report();

  assert.equal(report.ok, true);
  assert.equal(report.version, AGENTS_API_VERSION);
  assert.equal(report.startedBy, 'dev-api');
  assert.equal(report.lastStart.verb, 'start');
  assert.equal(report.lastStart.pod, 'agent-x');
  assert.match(report.lastStart.said, /started/);
  assert.ok(lines.some((l) => /start in agent-x: state-api started/.test(l)), lines.join('\n'));
});

test('while it is up there are no execs', async() => {
  const pod = fakePod();
  const { api } = client(pod);

  await api.call('/conversations');
  for (let i = 0; i < 5; i++) {
    await api.call('/conversations');
  }
  assert.deepEqual(pod.execs, ['start']);
});

test('a running service that somebody else started gives its token and is not restarted', async() => {
  const pod = fakePod({ up: true });
  const { api } = client(pod);

  await api.call('/conversations');
  assert.deepEqual(pod.execs, ['start'], 'start on a running service only prints the token');
  assert.equal(api.report().startedBy, 'unknown');
});

test('a killed service is started again after a failed read', async() => {
  const pod = fakePod();
  const { api, clock } = client(pod);

  await api.call('/conversations');
  pod.up = false;
  clock.t += AGENTS_API_BACKOFF_MS;
  await api.call('/conversations');
  assert.deepEqual(pod.execs, ['start', 'start']);
  assert.equal(api.report().ok, true);
});

test('a rotated token is a 401, which a start answers with the new one', async() => {
  const pod = fakePod();
  const { api, clock } = client(pod);

  await api.call('/conversations');
  pod.token = 'ef'.repeat(32);
  clock.t += AGENTS_API_BACKOFF_MS;
  await api.call('/conversations');
  assert.equal(pod.asked.at(-1).token, pod.token);
  assert.deepEqual(pod.execs, ['start', 'start']);
});

test('a service older than the seed (a 404 for the route) is replaced, once', async() => {
  const pod = fakePod({ up: true, routes: ['/healthz'] });
  const { api } = client(pod);

  // The first exec learns the token; the read then 404s and the restart waits for the backoff.
  await assert.rejects(api.call('/conversations'), (e) => e.status === 503 && /404/.test(e.message));
  pod.next = { routes: ['/healthz', '/conversations'] };
  api.held.retryAt = 0;
  await api.call('/conversations');
  assert.deepEqual(pod.execs, ['start', 'restart']);
  assert.equal(api.report().startedBy, 'dev-api');
});

test('a pod that cannot run it is not exec\'d in a loop: one exec per backoff, doubling', async() => {
  const pod = fakePod();

  pod.exec = async(verb) => {
    pod.execs.push(verb);

    return { pod: 'agent-x', out: 'state-api: did not come up; the browser will keep using exec' };
  };
  const { api, clock } = client(pod);

  for (let i = 0; i < 10; i++) {
    await assert.rejects(api.call('/conversations'), (e) => e.status === 503);
    clock.t += 1_000;
  }
  assert.deepEqual(pod.execs, ['start'], 'ten reads in ten seconds, one exec');
  clock.t = NOW + AGENTS_API_BACKOFF_MS;
  await assert.rejects(api.call('/conversations'));
  assert.deepEqual(pod.execs, ['start', 'start']);
  clock.t += AGENTS_API_BACKOFF_MS;
  await assert.rejects(api.call('/conversations'));
  assert.equal(pod.execs.length, 2, 'the second wait is a minute');
  assert.ok(api.report().retryAt, 'and the report says when the next may run');
  assert.match(api.report().lastError, /did not answer/);
});

test('callers at the same moment share one start', async() => {
  const pod = fakePod();
  const { api } = client(pod);
  const bodies = await Promise.all([1, 2, 3, 4].map(() => api.call('/conversations')));

  assert.equal(bodies.length, 4);
  assert.deepEqual(pod.execs, ['start']);
});

test('a process without the lease starts nothing, and may still learn the token', async() => {
  const down = fakePod();
  const { api: idle } = client(down, { holder: false });

  await assert.rejects(idle.call('/conversations'));
  assert.deepEqual(down.execs, []);

  const up = fakePod({ up: true });
  const { api: reader } = client(up, { holder: false });

  await reader.call('/conversations');
  assert.deepEqual(up.execs, ['status'], 'status prints the token and starts nothing');
});

// ── The state: one algorithm ────────────────────────────────────────────────────────────────

/** A `states-all` line, as sessions.sh prints it. */
const line = (id, alive, wrote, hook = {}) => [id, alive, wrote, JSON.stringify(hook)].join('\t');
const listing = (...lines) => `${ lines.join('\n') }\n@@end\n`;
const dir = (id, extra = {}) => ({
  id, born: '2026-11-01T00:00:00.000Z', title: id, cli: '', ...extra,
});

function fold(text, dirs, { held = new Map(), podStartedMs = NOW - 3600_000, now = NOW } = {}) {
  const { facts } = parseStates(text);

  return {
    held, ...foldConversations(held, {
      dirs, facts, podStartedMs, at: NOW, now,
    }),
  };
}

const stateOf = (result, id) => result.conversations.find((c) => c.id === id)?.state;

test('agents-api states are activityBucket\'s, case for case (the cases of activity.test.mjs)', () => {
  const cases = [
    [line('p-ws-1', 'yes', 5, { event: 'PreToolUse', at: agoIso(5) }), 'working'],
    [line('p-ws-2', 'yes', 3, { event: 'Stop', at: agoIso(2) }), 'idle'],
    [line('p-ws-3', 'yes', 300, { event: 'Notification', notification: 'permission_prompt', at: agoIso(300) }), 'input'],
    [line('p-ws-4', 'yes', 300, { event: 'Notification', notification: 'idle_prompt', at: agoIso(300) }), 'idle'],
    [line('p-ws-5', 'yes', 200, { event: 'SessionEnd', at: agoIso(200) }), 'finished'],
    [line('p-ws-6', 'no', 30, { event: 'Stop', at: agoIso(30) }), 'finished'],
    [line('p-ws-7', 'rest', 5000, { event: 'Stop', at: agoIso(5000) }), 'idle'],
    [line('agent-1', 'yes', 40, { event: 'UserPromptSubmit', at: agoIso(100) }), 'working'],
  ];
  const result = fold(listing(...cases.map(([l]) => l)), cases.map(([l]) => dir(l.split('\t')[0])));

  for (const [l, want] of cases) {
    const id = l.split('\t')[0];
    const { facts } = parseStates(listing(l));

    assert.equal(stateOf(result, id), want, id);
    assert.equal(activityBucket(facts.get(id), NOW - 3600_000, NOW), want, `${ id }: the same function`);
  }
});

test('a conversation with a directory and no state file has never run: none', () => {
  assert.equal(stateOf(fold(listing(), [dir('p-ws-1')]), 'p-ws-1'), 'none');
});

test('a state file whose directory has gone is an orphan, not a conversation', () => {
  const result = fold(listing(line('p-ws-9', 'no', -1, { event: 'SessionEnd', at: agoIso(9) })), [dir('p-ws-1')]);

  assert.deepEqual(result.conversations.map((c) => c.id), ['p-ws-1']);
  assert.deepEqual(result.orphans, ['p-ws-9']);
});

test('doubt keeps the last believable state, and has none to keep at first', () => {
  const held = new Map();
  const alive = fold(listing(line('p-ws-1', 'yes', 3, { event: 'Stop', at: agoIso(2) })), [dir('p-ws-1')], { held });

  assert.equal(stateOf(alive, 'p-ws-1'), 'idle');
  // The pod restarted ten seconds ago: an absent pane says nothing yet.
  const settling = fold(listing(line('p-ws-1', 'no', 3, { event: 'Stop', at: agoIso(2) })), [dir('p-ws-1')], { held, podStartedMs: NOW - 10_000 });

  assert.equal(stateOf(settling, 'p-ws-1'), 'idle');
  assert.equal(settling.conversations[0].rev, alive.conversations[0].rev, 'and its rev does not move');
  assert.equal(stateOf(fold(listing(line('p-ws-2', 'no', 3, { event: 'Stop', at: agoIso(2) })), [dir('p-ws-2')], { podStartedMs: NOW - 10_000 }), 'p-ws-2'), '');
  assert.ok(NOW - (NOW - 10_000) < POD_SETTLE_MS);
});

test('the facts used are served beside the state', () => {
  const [c] = fold(listing(line('p-lte-pr-1_review-2', 'yes', 7, {
    event: 'Notification', notification: 'permission_prompt', message: 'x'.repeat(900), at: agoIso(3), transcript: '/t.jsonl',
  })), [dir('p-lte-pr-1_review-2', { title: 'Review', cli: 'claude' })]).conversations;

  assert.equal(c.workspace, 'lte-pr-1');
  assert.equal(c.kind, 'workspace');
  assert.equal(c.alive, true);
  assert.equal(c.wroteAgo, 7);
  assert.equal(c.event, 'Notification');
  assert.equal(c.notification, 'permission_prompt');
  assert.equal(c.message.length, 500);
  assert.equal(c.transcript, '/t.jsonl');
  assert.equal(c.title, 'Review');
  assert.equal(c.cli, 'claude');
});

test('parseStates needs the sentinel, and survives a state file caught mid-write', () => {
  assert.equal(parseStates('p-ws-1\tyes\t3\t{}\n').complete, false);
  const { complete, facts } = parseStates(`p-ws-1\tyes\t3\t{"event":"St\nnot-an-id\tyes\t1\t{}\n@@end\n`);

  assert.equal(complete, true);
  assert.equal(facts.get('p-ws-1').event, '');
  assert.equal(facts.size, 1);
});

// ── born and rev ────────────────────────────────────────────────────────────────────────────

test('rev is set on first sight and stays while nothing moves', () => {
  const held = new Map();
  const text = listing(line('p-ws-1', 'yes', 300, { event: 'Stop', at: agoIso(300) }));
  const first = fold(text, [dir('p-ws-1')], { held });

  assert.equal(first.conversations[0].rev, NOW);
  assert.equal(first.changed, true);
  const again = fold(text, [dir('p-ws-1')], { held, now: NOW + 5_000 });

  assert.equal(again.conversations[0].rev, NOW);
  assert.equal(again.changed, false);
});

test('rev moves when the state does, and when the title does', () => {
  const held = new Map();

  fold(listing(line('p-ws-1', 'yes', 300, { event: 'Stop', at: agoIso(300) })), [dir('p-ws-1')], { held });
  const working = fold(listing(line('p-ws-1', 'yes', 2, { event: 'UserPromptSubmit', at: agoIso(2) })), [dir('p-ws-1')], { held, now: NOW + 1_000 });

  assert.equal(working.conversations[0].state, 'working');
  assert.equal(working.conversations[0].rev, NOW + 1_000);
  const renamed = fold(listing(line('p-ws-1', 'yes', 2, { event: 'UserPromptSubmit', at: agoIso(2) })), [dir('p-ws-1', { title: 'New name' })], { held, now: NOW + 2_000 });

  assert.equal(renamed.conversations[0].rev, NOW + 2_000);
});

test('a reused id is a new conversation: a new born moves rev, and doubt inherits nothing', () => {
  const held = new Map();

  fold(listing(line('p-ws-1', 'yes', 3, { event: 'Stop', at: agoIso(2) })), [dir('p-ws-1')], { held });
  const reborn = fold(
    listing(line('p-ws-1', 'no', 3, { event: 'Stop', at: agoIso(2) })),
    [dir('p-ws-1', { born: '2026-11-14T11:59:00.000Z' })],
    { held, podStartedMs: NOW - 10_000, now: NOW + 1_000 },
  );

  assert.equal(reborn.conversations[0].born, '2026-11-14T11:59:00.000Z');
  assert.equal(reborn.conversations[0].state, '', 'the old conversation\'s idle is not this one\'s');
  assert.equal(reborn.conversations[0].rev, NOW + 1_000);
});

test('a rev never goes backwards, even with the clock standing still or a process starting over', () => {
  assert.equal(nextRev(0, NOW), NOW);
  assert.equal(nextRev(NOW, NOW), NOW + 1);
  assert.equal(nextRev(NOW + 50, NOW), NOW + 51);
  // A new process holds nothing, and the time has moved on since its predecessor's last rev.
  assert.ok(nextRev(undefined, NOW + 60_000) > NOW);
});

test('a conversation that went is dropped from what is held, and the fold says so', () => {
  const held = new Map();

  fold(listing(), [dir('p-ws-1'), dir('p-ws-2')], { held });
  const after = fold(listing(), [dir('p-ws-1')], { held, now: NOW + 1 });

  assert.equal(after.changed, true);
  assert.deepEqual([...held.keys()], ['p-ws-1']);
});

// ── Who each conversation is ────────────────────────────────────────────────────────────────

test('a title is a rename, then claude\'s own, then what the id says', () => {
  assert.equal(titleOf('p-ws-3', 'Mine\n', 'Claude\'s'), 'Mine');
  assert.equal(titleOf('p-ws-3', '', 'Claude\'s'), 'Claude\'s');
  assert.equal(titleOf('p-ws-3', '', ''), '3');
  assert.equal(titleOf('p-ws_shell-dialog-3', '', ''), 'shell-dialog');
});

test('claude\'s title is the last one in the transcript, quotes and all; a cut line is skipped', () => {
  const text = [
    '{"type":"ai-title","aiTitle":"First","sessionId":"s"}',
    '{"type":"user","message":{"content":"say \\"type\\":\\"ai-title\\""}}',
    '{"type":"ai-title","aiTitle":"Second \\"quoted\\"","sessionId":"s"}',
    'ai-title","aiTitle":"Cut off',
  ].join('\n');

  assert.equal(aiTitleIn(text), 'Second "quoted"');
  assert.equal(aiTitleIn('{"type":"user"}'), '');
});

test('the CLI is line six of the pane record, one lowercase word', () => {
  assert.equal(cliOf('mc-p-ws-1\n/w\n/h\nstart\n/p\nagy\n'), 'agy');
  assert.equal(cliOf('a\nb\nc\nd\ne\nCl4ude; rm\n'), 'luderm');
  assert.equal(cliOf('a\nb\n'), '');
});

test('directories are conversations by the shape of their name', () => {
  assert.deepEqual(conversationIds(['p-ws-2', 'agent-1', 'notes', 'p-ws_x-1', '.cache']), ['agent-1', 'p-ws-2', 'p-ws_x-1']);
  assert.deepEqual(inWorkspace({ conversations: [{ id: 'p-a-1', workspace: 'a' }, { id: 'agent-1', workspace: '' }], orphans: ['p-a-2', 'p-b-1'] }, 'a'), {
    conversations: [{ id: 'p-a-1', workspace: 'a' }], orphans: ['p-a-2'],
  });
});

// ── agents-api for real, against a stub seed ────────────────────────────────────────────────

const PORT = 20000 + (process.pid % 2000);
const STATE_TOKEN = 'b'.repeat(64);
let tmp;
let child;
let states;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function ask(url, token = STATE_TOKEN) {
  const resp = await fetch(`http://127.0.0.1:${ PORT }${ url }`, { headers: { 'x-state-token': token } });

  return { status: resp.status, version: resp.headers.get('x-state-api'), answer: await resp.json() };
}

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-api-'));
  const seed = path.join(tmp, 'seed');
  const root = path.join(tmp, 'workspace');
  const projects = path.join(root, '.home/.claude/projects/-workspace-conversations');
  const transcript = path.join(projects, 'u1.jsonl');
  const nowS = Math.floor(Date.now() / 1000);

  fs.mkdirSync(seed, { recursive: true });
  // Laid out the way /seed is: flat, the shared modules beside the service.
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, shared));
  }
  states = path.join(tmp, 'states.txt');
  writeFile(path.join(seed, 'sessions.sh'), `#!/bin/sh\n[ "$1" = states-all ] && cat ${ states }\n`, 0o755);
  writeFile(states, listing(
    line('agent-1', 'yes', 2, { event: 'UserPromptSubmit', at: new Date().toISOString(), transcript }),
    line('p-ws-1', 'yes', 400, { event: 'Stop', at: new Date(Date.now() - 400_000).toISOString() }),
    line('p-ws-9', 'no', -1, { event: 'SessionEnd', at: new Date().toISOString() }),
  ));
  for (const id of ['agent-1', 'p-ws-1', 'p-ws_review-2', 'p-other-1']) {
    fs.mkdirSync(path.join(root, 'sessions', id), { recursive: true });
  }
  writeFile(path.join(root, 'sessions/p-ws-1/.title'), 'Named by hand\n');
  writeFile(path.join(root, '.panes/agent-1'), 'mc-agent-1\n/workspace/conversations\n/workspace/.home\nstart\n\nagy\n');
  writeFile(transcript, `${ JSON.stringify({ type: 'ai-title', aiTitle: 'What claude called it' }) }\n${ 'x'.repeat(1000) }\n`);
  // A link a pane could plant: read as root it would be somebody else's file.
  fs.symlinkSync(path.join(tmp, 'secret'), path.join(root, 'sessions/p-other-1/.title'));
  writeFile(path.join(tmp, 'secret'), 'not yours');
  // A container that started an hour ago.
  writeFile(path.join(tmp, 'proc/1/stat'), `1 (boot sh) S ${ Array.from({ length: 18 }, () => '0').join(' ') } 0 0 0\n`);
  writeFile(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ nowS - 3600 }\n`);
  writeFile(path.join(tmp, 'token'), STATE_TOKEN, 0o600);
  execFileSync('chmod', ['-R', 'a+rX', root]);

  child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:       String(PORT),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: root,
      STATE_API_PROC:       path.join(tmp, 'proc'),
      STATE_API_AGED_MS:    '300',
      STATE_API_WAIT_MS:    '4000',
    },
    stdio: 'ignore',
  });

  for (let i = 0; i < 100; i++) {
    try {
      await ask('/healthz');
      break;
    } catch {
      await sleep(100);
    }
  }
});

after(() => {
  child?.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('/conversations: every directory, with who it is and what it is doing', async() => {
  const { status, version, answer: got } = await ask('/conversations');

  assert.equal(status, 200);
  assert.equal(version, String(AGENTS_API_VERSION));
  assert.equal(got.version, AGENTS_API_VERSION);
  assert.equal(got.ok, true, got.error);
  assert.deepEqual(got.conversations.map((c) => c.id), ['agent-1', 'p-other-1', 'p-ws-1', 'p-ws_review-2']);
  assert.deepEqual(got.orphans, ['p-ws-9']);
  const by = Object.fromEntries(got.conversations.map((c) => [c.id, c]));

  assert.equal(by['agent-1'].state, 'working');
  assert.equal(by['agent-1'].title, 'What claude called it');
  assert.equal(by['agent-1'].cli, 'agy');
  assert.equal(by['p-ws-1'].state, 'idle');
  assert.equal(by['p-ws-1'].title, 'Named by hand');
  assert.equal(by['p-ws_review-2'].state, 'none');
  assert.equal(by['p-ws_review-2'].title, 'review');
  assert.equal(by['p-other-1'].title, '1', 'a linked .title is not followed');
  for (const c of got.conversations) {
    assert.ok(Date.parse(c.born) > 0, `${ c.id } has a birth`);
    assert.ok(c.rev > 0, `${ c.id } has a rev`);
  }
  assert.ok(got.rev > 0);
  assert.ok(Math.abs(Date.parse(got.podStartedAt) - (Date.now() - 3600_000)) < 5_000, got.podStartedAt);
  assert.equal(got.service.pid, child.pid);
});

test('/conversations?workspace= is that workspace\'s, and anything else is refused', async() => {
  const { answer: got } = await ask('/conversations?workspace=ws');

  assert.deepEqual(got.conversations.map((c) => c.id), ['p-ws-1', 'p-ws_review-2']);
  assert.deepEqual(got.orphans, ['p-ws-9']);
  const bad = await ask(`/conversations?workspace=${ encodeURIComponent('a b') }`);

  assert.equal(bad.status, 200);
  assert.equal(bad.answer.ok, false);
  assert.equal((await ask('/conversations', 'wrong')).status, 401);
  assert.equal((await ask('/conversations', 'wrong')).version, String(AGENTS_API_VERSION), 'the version rides on a 401 too');
});

test('born holds and rev stays while nothing moves; a state change moves only that rev', async() => {
  const first = (await ask('/conversations')).answer;

  await sleep(2_800);
  const again = (await ask('/conversations')).answer;
  const revs = (a) => Object.fromEntries(a.conversations.map((c) => [c.id, [c.born, c.rev]]));

  assert.deepEqual(revs(again), revs(first));

  writeFile(states, listing(
    line('agent-1', 'yes', 2, { event: 'UserPromptSubmit', at: new Date().toISOString() }),
    line('p-ws-1', 'yes', 1, { event: 'UserPromptSubmit', at: new Date().toISOString() }),
  ));
  await sleep(2_800);
  const moved = (await ask('/conversations')).answer;
  const p1 = moved.conversations.find((c) => c.id === 'p-ws-1');

  assert.equal(p1.state, 'working');
  assert.ok(p1.rev > revs(first)['p-ws-1'][1]);
  assert.equal(p1.born, revs(first)['p-ws-1'][0]);
  assert.deepEqual(moved.orphans, []);
  assert.ok(moved.rev > first.rev);
});

test('/conversations/stream: the list once, then only what moved', async() => {
  const stop = new AbortController();
  const resp = await fetch(`http://127.0.0.1:${ PORT }/conversations/stream`, {
    headers: { 'x-state-token': STATE_TOKEN }, signal: stop.signal,
  });
  const reader = resp.body.getReader();
  const decode = new TextDecoder();
  const frames = [];
  let buffer = '';
  const until = async(test, ms) => {
    const deadline = Date.now() + ms;

    while (!frames.some(test) && Date.now() < deadline) {
      const { value, done } = await Promise.race([reader.read(), sleep(deadline - Date.now()).then(() => ({ done: true }))]);

      if (done) {
        break;
      }
      buffer += decode.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');

      buffer = chunks.pop();
      frames.push(...chunks.filter((c) => c.startsWith('data:')).map((c) => JSON.parse(c.slice(5))));
    }

    return frames.find(test);
  };

  assert.equal(resp.headers.get('x-state-api'), String(AGENTS_API_VERSION));
  const full = await until((f) => f.full, 5_000);

  assert.ok(full, 'the first frame is the whole list');
  assert.equal(full.conversations.length, 4);
  writeFile(states, listing(
    line('agent-1', 'yes', 500, { event: 'Stop', at: new Date(Date.now() - 400_000).toISOString() }),
    line('p-ws-1', 'yes', 1, { event: 'UserPromptSubmit', at: new Date().toISOString() }),
  ));
  const changed = await until((f) => f.changed?.length, 9_000);

  stop.abort();
  assert.ok(changed, 'a frame with what moved');
  assert.deepEqual(changed.changed.map((c) => [c.id, c.state]), [['agent-1', 'idle']]);
  assert.ok(changed.rev > full.rev);
});

// ── The wiring ──────────────────────────────────────────────────────────────────────────────

test('the install step makes the Service, and nothing the pod template hashes changes', () => {
  const agent = source('agent.ts');
  const steps = agent.slice(agent.indexOf('export function agentSteps('), agent.indexOf('let ensureAgentInFlight'));
  const body = agent.slice(agent.indexOf('export function agentsApiServiceBody('), agent.indexOf('export function agentSteps('));

  assert.match(agent, /ensureCurrent\(\[\.\.\.sharedSteps\(\), \.\.\.agentSteps\(\)\]\)/);
  assert.match(steps, /type:\s+'services',[\s\S]*?namespace:\s+AGENT_NS,\s+name:\s+AGENTS_API_SERVICE,\s+body:\s+agentsApiServiceBody/);
  assert.ok(steps.indexOf('agents-api-service') > steps.indexOf('agent-deployment'), 'last, so a refusal leaves the seed written');
  assert.match(agent, /export const AGENTS_API_SERVICE = 'agents-api';/);
  assert.match(agent, /export const AGENTS_API_PORT = 8111;/);
  assert.match(body, /selector: \{ app: AGENT_OBJECT \}/);
  assert.match(body, /port: AGENTS_API_PORT, targetPort: AGENTS_API_PORT/);
  assert.match(body, /type:\s+'ClusterIP'/);
  assert.match(body, /namespace:\s+AGENT_NS,\s+name:\s+AGENTS_API_SERVICE/);
  // The pod template: still hashed from the three boot files alone, and no port declared on it.
  assert.match(agent, /const boot = \['boot\.sh', 'tmux\.conf'\]/);
  const spec = agent.slice(agent.indexOf('function deploymentSpec('), agent.indexOf('export function sharedSteps('));

  assert.doesNotMatch(spec, /containerPort|ports:/);
  assert.equal(AGENTS_API_URL, 'http://agents-api.dev-agents.svc:8111');
});

test('dev-api exposes it, documents it, and only the lease holder supervises', () => {
  const openApiSrc = source('dev-api/openapi.mjs');
  const spec = openApiSrc.slice(openApiSrc.indexOf('export const OPENAPI = {'), openApiSrc.indexOf('\n};', openApiSrc.indexOf('export const OPENAPI = {')));

  assert.match(server, /\['GET', \/\^\\\/agents\\\/conversations\$\/, async\(m, url\) => \{/);
  assert.match(server, /\['GET', \/\^\\\/system\\\/agents-api\$\/, async\(\) => agentsApiStatus\(\), 'a'\]/);
  assert.match(spec, /'\/agents\/conversations': \{/);
  assert.match(spec, /'\/system\/agents-api': \{/);
  assert.match(server, /holder: \(\) => auto\.holder,/);
  assert.match(server, /\['\/bin\/sh', '\/seed\/state-api\.sh', verb\]/);
  // Since A2 the conversation listing's reads are what supervise it (refactor-stepA2.test.mjs).
  // The adopted pod's own client since multi-user P3.4 (each person's pod is read through its own).
  assert.match(server, /agentsApiClient\.call\(fresh \? '\/conversations\/now' : '\/conversations'\)/);
  assert.match(server, /setInterval\(listingFloor, AGENTS_LISTING_FLOOR_MS \/ 4\);/);
});

test('one copy of the rules: agents-api calls it, and neither chat-state nor the browser holds one', () => {
  // dev-api takes each state from agents-api since A2, and keeps only the rules' settle window.
  // And which hook firings ask the person (hookAsks), which the asks it counts are counted by.
  assert.match(server, /^import \{ POD_SETTLE_MS, hookAsks \} from '\.\.\/agent-activity\.mjs';$/m);
  assert.doesNotMatch(server, /activityBucket\(/);
  assert.doesNotMatch(server, /function conversationState\(|const SPEAKS_LAST\b|const WORKING_WINDOW_S\b|const POD_SETTLE_MS/);
  assert.doesNotMatch(source('chat-state.mjs'), /activityBucket|SPEAKS_LAST_EVENTS|POD_SETTLE_MS/);
  // The browser called it too until step A3; it takes each state from dev-api's document now.
  assert.doesNotMatch(source('agent.ts'), /agent-activity\.mjs'|activityBucket\(/);
  assert.doesNotMatch(source('agent-activity.mjs'), /^import /m, 'it imports nothing: it is inlined and copied flat');
});

test('the browser and dev-api want the same version, so neither replaces what the other started', () => {
  const service = source('seed/agent/state-api.mjs');

  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), AGENTS_API_VERSION);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(source('pod-state.ts'))[1]), AGENTS_API_VERSION);
  // The browser reaches agents-api through dev-api since step A3: it knows neither the Service nor a
  // token, and still reads the version off every answer.
  assert.doesNotMatch(source('pod-state.ts'), /agents-api\.dev-agents|x-state-token|8111/);
  // dev-api by the one base URL every page module uses since step 21 (api.ts, DEV_API).
  assert.match(source('pod-state.ts'), /^const PASS = `\$\{ DEV_API \}\/agents-api`;$/m);
  assert.match(source('api.ts'), /\$\{ clusterBase\(cluster\) \}\/api\/v1\/namespaces\/\$\{ DEV_SYSTEM_NAMESPACE \}\$\{ PROXIED_API \}/);
  assert.match(source('api.ts'), /^const PROXIED_API = '\/services\/http:dev-api:8080\/proxy';$/m);
});

test('the seed carries the new modules flat, and its service loads them without a top-level import', () => {
  // pane-fork.mjs joined them in step A4b, for agents-api's fork, pane-send.mjs in A5a, for its typing,
  // terminal-socket.mjs and dev-api's ws-frame.mjs in A5b, for its terminals, and chat-frames.mjs and
  // chat-socket.mjs in A5c, for the chat's push, and mcp-tools.mjs and mcp-sync.mjs for every CLI's tools.
  assert.match(source('../../scripts/gen-seed.mjs'), /const SHARED = \['chat-read\.mjs', 'chat-frames\.mjs', 'subagents\.mjs', 'agy-state\.mjs', 'agy-listing\.mjs', 'chat-socket\.mjs', 'agent-reads\.mjs', 'agent-conversations\.mjs', 'agent-activity\.mjs', 'conversation-id\.mjs', 'terminal-socket\.mjs', 'dev-api\/ws-frame\.mjs', 'pane-fork\.mjs', 'pane-send\.mjs', 'ui-aggregator-api\/owner-name\.mjs', 'mcp-tools\.mjs', 'mcp-sync\.mjs', 'machine-paths\.mjs'\];/);
  const generated = source('seed.generated.ts');

  for (const name of ['state-api.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
    assert.ok(generated.includes(`  ${ JSON.stringify(name) }: `), name);
  }
  const service = source('seed/agent/state-api.mjs');

  // Through the seed's mount (seedImport), since a relative import outlived its directory (2026-11-15).
  assert.match(service, /seedImport\('agent-conversations\.mjs'/);
  assert.doesNotMatch(service, /^import .*agent-conversations/m);
});

test('the generated seed\'s copies parse and import each other the way /seed lays them out', async() => {
  const generated = source('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();
  const flat = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-flat-'));

  try {
    for (const name of ['state-api.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
      fs.writeFileSync(path.join(flat, name), files[name]);
    }
    execFileSync(process.execPath, ['--check', path.join(flat, 'state-api.mjs')]);
    const lib = await import(pathToFileURL(path.join(flat, 'agent-conversations.mjs')).href);

    assert.equal(typeof lib.foldConversations, 'function');
  } finally {
    fs.rmSync(flat, { recursive: true, force: true });
  }
});
