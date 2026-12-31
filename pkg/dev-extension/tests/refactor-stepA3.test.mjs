// Step A3 of the data-model refactor: the browser takes agent state from dev-api's pushes (the
// `/conversations` document, and the status's `agent`), and reads the agent pod through dev-api -
// a read-only pass-through to agents-api - rather than through the apiserver's pods proxy with a
// service it started itself (agents/docs/data-model/refactor-plan.md, step A). The hook rings dev-api's
// doorbell when a turn starts, so the document is `working` without waiting for agents-api's tick.
//
// server.mjs cannot be imported (it reads a service account token at load), and the browser's
// modules import Vue, so their functions are taken out of the source and run against fakes, as in
// refactor-stepA2.test.mjs and refactor-step4.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  agentsApiSupervisor, agentsApiPassRoute, AGENTS_API_PASS_READS, AGENTS_API_PASS_STREAMS, AGENTS_API_VERSION,
} from '../dev-api/agents-api.mjs';
import { workspaceAgents } from '../stage-derive.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One top-level function of a file, from its first line to the `}` that closes it. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 3);
}

/** One statement of a file that starts a line with `prefix`, to the end of that line. */
function lineOf(text, prefix) {
  const at = text.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at, text.indexOf('\n', at));
}

/** A TypeScript module made of `parts`, imported: node strips the types. */
async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a3-'));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, parts.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);

    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

const portOf = (s) => s.address().port;

// ── The pass-through ────────────────────────────────────────────────────────────────────────

test('what a page may read through dev-api is named, read by read, and nothing else is', () => {
  for (const route of AGENTS_API_PASS_READS) {
    assert.deepEqual(agentsApiPassRoute(`/agents-api${ route }`), { route, stream: false }, route);
  }
  assert.deepEqual(AGENTS_API_PASS_STREAMS, ['/stream']);
  assert.deepEqual(agentsApiPassRoute('/agents-api/stream'), { route: '/stream', stream: true });

  // What the browser read through the pods proxy, and every one of them a GET the service serves.
  assert.deepEqual([...AGENTS_API_PASS_READS].sort(), ['/chat', '/commands', '/earlier', '/options', '/origins', '/project-sessions', '/report', '/sessions', '/thinking']);
  const service = read('seed/agent/state-api.mjs');

  for (const route of AGENTS_API_PASS_READS) {
    assert.ok(service.includes(`['${ route }', async`), `agents-api serves ${ route }`);
  }

  // dev-api folds `/conversations` and serves it itself; `/states` is the signals the page no longer
  // reads; `/ready`, `/queued`, `/healthz` and `/served` no page reads. A path is one route, whole.
  for (const refused of ['/agents-api/conversations', '/agents-api/conversations/now', '/agents-api/conversations/stream', '/agents-api/states', '/agents-api/ready',
    '/agents-api/queued', '/agents-api/healthz', '/agents-api/served', '/agents-api/sessions/x', '/agents-api/../x', '/agents-api/', '/agents/conversations', '/sessions']) {
    assert.equal(agentsApiPassRoute(refused), null, refused);
  }
});

test('the route is GET only, documented, and not under the automation agents\' `/agents/`', () => {
  assert.match(server, /const agentsApiPath = \/\^\\\/agents-api\\\/\(\[a-z-\]\+\)\$\/\.exec\(url\.pathname\);\n\n\s+if \(agentsApiPath && req\.method === 'GET'\) \{\n\s+return serveAgentsApi\(res, url, req\);/);
  const openapi = read('dev-api/openapi.mjs');

  assert.match(openapi, /'\/agents-api\/\{route\}': \{/);
  assert.match(openapi, /operationId: 'readAgentsApiPassThrough'/);
  const serve = fnOf(server, 'async function serveAgentsApi(');

  // Said where it is served, because it is the step that widens who may read the pod: step C knows the caller.
  const doc = server.slice(server.lastIndexOf('/**', server.indexOf('async function serveAgentsApi(')), server.indexOf('async function serveAgentsApi('));

  assert.match(doc, /the same audience as every other route here/);
  assert.match(doc, /Step C, the aggregated API, is where a caller's identity reaches dev-api/);
  assert.doesNotMatch(serve, /method|POST|PUT|DELETE/, 'it forwards no method and no body');
});

/** agents-api, faked over real HTTP: the token it wants, what it was asked, and its stream. */
function fakeAgentsApi() {
  const it = {
    token: 'a1'.repeat(16), asked: [], streams: [], closed: 0,
  };
  const handler = (req, res) => {
    it.asked.push({ url: req.url, token: req.headers['x-state-token'] || '', method: req.method });
    const answer = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-state-api': String(AGENTS_API_VERSION) });
      res.end(JSON.stringify({ version: AGENTS_API_VERSION, ...body }));
    };

    if (req.headers['x-state-token'] !== it.token) {
      return answer(401, { error: 'No.' });
    }
    const at = req.url.split('?')[0];

    if (at === '/sessions') {
      return answer(200, {
        ok: true, text: 'agent-1\tFirst\tclaude\n', age: 0, stale: false, error: '',
      });
    }
    if (at === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-accel-buffering': 'no', 'x-state-api': String(AGENTS_API_VERSION) });
      res.write(': open\n\n');
      it.streams.push(res);
      res.on('close', () => {
        it.closed += 1;
      });

      return;
    }

    return answer(404, { error: 'No such path.' });
  };

  return { it, handler };
}

/** serveAgentsApi and send, out of server.mjs as they ship, in front of `client`. */
function passThrough(client) {
  const code = [fnOf(server, 'function send(res, status, body) {'), fnOf(server, 'async function serveAgentsApi('), 'return { serveAgentsApi, send };'].join('\n');
  // eslint-disable-next-line no-new-func
  // Since multi-user P3.4 each caller's own pod answers (agentsApiOf); here there is one, `client`.
  const built = new Function('agentsApiPassRoute', 'agentsApiOf', 'agentGateHold', 'Readable', code)(agentsApiPassRoute, async() => client, () => undefined, Readable);

  // dev-api's own dispatch, as the handler spells it (pinned above): GET and that shape, or its 404.
  return (req, res) => {
    const url = new URL(req.url, 'http://dev-api');

    if (/^\/agents-api\/([a-z-]+)$/.exec(url.pathname) && req.method === 'GET') {
      return built.serveAgentsApi(res, url, req);
    }

    return built.send(res, 404, { error: 'No such path.' });
  };
}

let agents;
let agentsServer;
let devApi;
let execs;

before(async() => {
  agents = fakeAgentsApi();
  agentsServer = await listen(agents.handler);
  execs = [];
  const client = agentsApiSupervisor({
    url:    `http://127.0.0.1:${ portOf(agentsServer) }`,
    fetch:  (...args) => fetch(...args),
    holder: () => true,
    exec:   async(verb) => {
      execs.push(verb);

      return { pod: 'agent-x', out: `state-api started (7) on 8111\ntoken ${ agents.it.token }\n` };
    },
  });

  devApi = await listen(passThrough(client));
});

after(() => {
  if (!agents) {
    return;
  }
  for (const res of agents.it.streams) {
    res.destroy();
  }
  agentsServer.closeAllConnections?.();
  agentsServer.close();
  devApi.closeAllConnections?.();
  devApi.close();
});

const viaDevApi = (p, init) => fetch(`http://127.0.0.1:${ portOf(devApi) }${ p }`, init);

test('a read passes through with dev-api\'s token added, and comes back as agents-api sent it', async() => {
  const resp = await viaDevApi('/agents-api/sessions?project=ws');
  const body = await resp.text();

  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get('x-state-api'), String(AGENTS_API_VERSION), 'the version, for the page to read first');
  assert.equal(resp.headers.get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(body), {
    version: AGENTS_API_VERSION, ok: true, text: 'agent-1\tFirst\tclaude\n', age: 0, stale: false, error: '',
  });
  // The page sent no token; agents-api refused the first ask, dev-api learned the token once and asked again.
  assert.deepEqual(agents.it.asked.map((a) => [a.url, a.token]), [['/sessions?project=ws', ''], ['/sessions?project=ws', agents.it.token]]);
  assert.deepEqual(execs, ['start']);

  // Now it holds the token: one request, no exec.
  agents.it.asked.length = 0;
  assert.equal((await viaDevApi('/agents-api/sessions')).status, 200);
  assert.deepEqual(agents.it.asked.map((a) => [a.url, a.token, a.method]), [['/sessions', agents.it.token, 'GET']]);
  assert.deepEqual(execs, ['start']);
});

test('agents-api\'s 404 comes back as its 404, version and all; dev-api\'s own refusal has no version', async() => {
  const missing = await viaDevApi('/agents-api/thinking?home=%2Fworkspace%2F.home');

  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('x-state-api'), String(AGENTS_API_VERSION), 'the service saying it does not serve that');
  assert.deepEqual(await missing.json(), { version: AGENTS_API_VERSION, error: 'No such path.' });
  assert.deepEqual(execs, ['start'], 'the replacement it earns waits out the backoff the start began');

  const asked = agents.it.asked.length;

  for (const p of ['/agents-api/conversations', '/agents-api/states', '/agents-api/ready', '/agents-api/healthz']) {
    const resp = await viaDevApi(p);

    assert.equal(resp.status, 404, p);
    assert.equal(resp.headers.get('x-state-api'), null, `${ p }: dev-api's own answer carries no version`);
    assert.match((await resp.json()).error, /not passed through/);
  }
  const posted = await viaDevApi('/agents-api/sessions', { method: 'POST', body: '{}' });

  assert.equal(posted.status, 404, 'a write is not a read');
  await posted.body?.cancel();
  assert.equal(agents.it.asked.length, asked, 'agents-api was not asked for any of them');
});

test('the stream is piped as it arrives, nothing held, and ends upstream when the page goes', async() => {
  const stop = new AbortController();
  const resp = await viaDevApi('/agents-api/stream?watch=sessions%2Csessions%3Aws', { signal: stop.signal });

  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get('content-type'), 'text/event-stream');
  assert.equal(resp.headers.get('x-state-api'), String(AGENTS_API_VERSION));
  assert.equal(resp.headers.get('x-accel-buffering'), 'no');
  assert.equal(agents.it.asked.at(-1).url, '/stream?watch=sessions%2Csessions%3Aws', 'the watch list as the page sent it');

  const reader = resp.body.getReader();
  const decode = new TextDecoder();

  assert.equal(decode.decode((await reader.read()).value), ': open\n\n');
  // A frame written now reaches the page now: nothing waits for more of the stream first.
  agents.it.streams.at(-1).write(`data: ${ JSON.stringify({ name: 'sessions', ok: true, text: 'agent-1\tFirst' }) }\n\n`);
  assert.match(decode.decode((await reader.read()).value), /^data: \{"name":"sessions"/);

  stop.abort();
  await reader.cancel().catch(() => {});
  for (let i = 0; i < 50 && !agents.it.closed; i++) {
    await sleep(10);
  }
  assert.equal(agents.it.closed, 1, 'agents-api stopped running reads for a watcher that has gone');
});

test('agents-api not answering is dev-api\'s 502, with no version, after the one start it earns', async() => {
  const tried = [];
  // A port something listened on and does not any more.
  const gone = await listen(() => {});
  const port = portOf(gone);

  await new Promise((resolve) => gone.close(resolve));
  const dead = agentsApiSupervisor({
    url:    `http://127.0.0.1:${ port }`,
    fetch:  (...args) => fetch(...args),
    holder: () => true,
    exec:   async(verb) => {
      tried.push(verb);

      return { pod: 'agent-x', out: 'state-api: did not come up\n' };
    },
  });
  const front = await listen(passThrough(dead));

  try {
    const resp = await fetch(`http://127.0.0.1:${ portOf(front) }/agents-api/origins`);

    assert.equal(resp.status, 502);
    assert.equal(resp.headers.get('x-state-api'), null);
    assert.match((await resp.json()).error, /^agents-api did not answer \(ECONNREFUSED\)$/);
    assert.deepEqual(tried, ['start']);
  } finally {
    front.close();
  }
});

test('the browser\'s client, through the pass-through: the version first, and a 404 costs one route', async() => {
  // pod-state.ts as it ships, with the cluster base pointed at the fake dev-api above.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a3-client-'));
  const front = await listen((req, res) => {
    const prefix = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';

    if (!req.url.startsWith(prefix)) {
      res.writeHead(404);

      return res.end();
    }
    req.url = req.url.slice(prefix.length);

    return devApi.emit('request', req, res);
  });

  try {
    // dev-api's base URL, api.ts' DEV_API since step 21, pointed at the front.
    fs.writeFileSync(path.join(dir, 'api-stub.mjs'), `export const DEV_API = 'http://127.0.0.1:${ portOf(front) }/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';\nexport const devApiResponse = (url, init) => fetch(url, init);\n`);
    // Since C5 its stream tries ui-aggregator-api's road first (the real module), and notes the road it took (a stub).
    fs.writeFileSync(path.join(dir, 'page-calls-stub.mjs'), 'export function notePageStream() {}\n');
    fs.writeFileSync(path.join(dir, 'session-guard-stub.mjs'), 'export function noteRancherAnswer() {}\n');
    fs.writeFileSync(path.join(dir, 'pod-state.ts'), read('pod-state.ts').replace(/from '\.\/api'/, "from './api-stub.mjs'")
      .replace(/from '\.\/page-calls'/, "from './page-calls-stub.mjs'")
      .replace(/from '\.\/session-guard'/, "from './session-guard-stub.mjs'")
      .replace(/from '\.\/ui-aggregator-stream\.mjs'/, `from '${ pathToFileURL(path.join(PKG, 'ui-aggregator-stream.mjs')).href }'`));
    const { podStateText, resetPodState, PodStateUnavailable } = await import(pathToFileURL(path.join(dir, 'pod-state.ts')).href);

    try {
      assert.equal(await podStateText('/sessions'), 'agent-1\tFirst\tclaude\n');
      await assert.rejects(podStateText('/commands?home=%2Fa'), (e) => e instanceof PodStateUnavailable && /agents-api does not serve \/commands yet/.test(e.message));
      await assert.rejects(podStateText('/states?project=ws'), (e) => e instanceof PodStateUnavailable && /dev-api does not pass \/states through/.test(e.message));
      assert.equal(await podStateText('/sessions'), 'agent-1\tFirst\tclaude\n', 'neither 404 opened the circuit');
    } finally {
      // The read started the stream's settle timer: a reset ends it, and the stream with it.
      resetPodState();
    }
  } finally {
    front.closeAllConnections?.();
    front.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── The doorbell ────────────────────────────────────────────────────────────────────────────

/** Run the hook as claude does, with dev-api faked; what it rang. */
async function ring(event, payload = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'));
  const rang = [];
  const fake = await listen((req, res) => {
    rang.push(`${ req.method } ${ req.url }`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(PKG, 'seed/chat-hook.mjs')], {
        env: {
          ...process.env, HOME: path.join(home, '.home'), MC_SESSION: 'p-ws-1', CLAUDE_HARNESS_API: `http://127.0.0.1:${ portOf(fake) }`,
        },
        stdio: ['pipe', 'ignore', 'ignore'],
      });

      child.on('error', reject);
      child.on('exit', resolve);
      // One that ends without reading it closes it first: what it did is what is checked.
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ hook_event_name: event, session_id: 'u1', ...payload }));
    });

    return { rang, state: JSON.parse(fs.readFileSync(path.join(home, 'sessions', 'p-ws-1.state.json'), 'utf8')) };
  } finally {
    fake.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('the hook rings the doorbell when a turn starts, as well as when one settles', async() => {
  const started = await ring('UserPromptSubmit', { prompt: 'Fix it.' });

  // Naming its conversation since step A4, so dev-api reads that one (refactor-stepA4a.test.mjs).
  assert.deepEqual(started.rang, ['POST /conversations/ring?id=p-ws-1']);
  assert.equal(started.state.event, 'UserPromptSubmit', 'after the state file it is ringing about was written');

  for (const event of ['Stop', 'Notification', 'SessionEnd']) {
    assert.deepEqual((await ring(event)).rang, ['POST /conversations/ring?id=p-ws-1'], event);
  }
  // Not for the CLI coming up, which is not a turn's edge.
  assert.deepEqual((await ring('SessionStart')).rang, []);

  // Bounded and swallowed as before: one second, and nothing a failure can do to the turn.
  const hook = read('seed/chat-hook.mjs');

  // StopFailure: a turn that ended on an API error settles too (2026-11-26).
  assert.match(hook, /const NOTIFY = new Set\(\['UserPromptSubmit', 'TurnStart', 'Stop', 'StopFailure', 'Notification', 'SessionEnd'\]\);/);
  assert.match(hook, /await fetch\(`\$\{ api \}\/conversations\/ring\?id=\$\{ encodeURIComponent\(SESSION\) \}`, \{ method: 'POST', signal: AbortSignal\.timeout\(1000\) \}\);\n\s+\} catch \{ \/\* the sweep will find it \*\/ \}/);
});

test('a dev-api that does not answer costs the turn at most the hook\'s second', async() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'));
  // Accepts and never answers.
  const silent = await listen(() => {});
  const began = Date.now();

  try {
    const code = await new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(PKG, 'seed/chat-hook.mjs')], {
        env: {
          ...process.env, HOME: path.join(home, '.home'), MC_SESSION: 'p-ws-1', CLAUDE_HARNESS_API: `http://127.0.0.1:${ portOf(silent) }`,
        },
        stdio: ['pipe', 'ignore', 'ignore'],
      });

      child.on('exit', resolve);
      // One that ends without reading it closes it first: what it did is what is checked.
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: 'x' }));
    });

    assert.equal(code, 0);
    assert.ok(Date.now() - began < 4_000, `${ Date.now() - began } ms`);
  } finally {
    silent.closeAllConnections?.();
    silent.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── The browser: no pods proxy, no exec of the service ──────────────────────────────────────

/** Every module the browser bundle is built from: not dev-api's, not the agent pod's, no tests. */
function browserSources() {
  const out = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(path.join(PKG, at), { withFileTypes: true })) {
      const rel = path.join(at, entry.name);

      if (entry.isDirectory()) {
        // dev-api's, the agent pod's, a workspace's seed and the cert pod's own script are not the page's.
        if (!['node_modules', 'tests', 'dev-api', 'seed', 'agent-seed', 'certs'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|vue|mjs|js)$/.test(entry.name) && !/\.generated\.ts$/.test(entry.name)) {
        out.push(rel);
      }
    }
  };

  walk('.');

  return out;
}

test('nothing in the browser builds a pods-proxy URL, or starts or replaces the service', () => {
  const sources = browserSources();

  assert.ok(sources.length > 100 && sources.includes('pod-state.ts') && sources.includes('agent.ts'), 'found the browser\'s sources');
  for (const file of sources) {
    const text = read(file);

    assert.doesNotMatch(text, /pods\/http:\$\{|\/seed\/state-api\.sh|x-state-token/, file);
  }
  const client = read('pod-state.ts');

  assert.match(client, /^const PASS = `\$\{ DEV_API \}\/agents-api`;$/m);
  assert.doesNotMatch(client, /podExec|REPLACE_GAP|RouteMissing|WrongVersion|tokenFor|restart/);
  assert.match(client, /^const WANT_VERSION = 3;$/m, 'the version did not move');
  // Every caller asks without a pod. Since step A4b none falls back to exec on the one error: see
  // refactor-stepA4b.test.mjs.
  assert.match(read('agent.ts'), /return podStateText\(project \? `\/project-sessions\?project=/);
  assert.match(read('agent.ts'), /\(await podStateText\('\/origins'\)\)/);
  assert.match(read('chat-conversation.ts'), /out = await podStateText\(`\/chat\?\$\{ new URLSearchParams/);
  assert.match(read('chat-conversation.ts'), /const out = await podStateText\(path\);/);
});

test('the browser runs no state rules of its own: agent-activity.mjs is dev-api\'s and agents-api\'s', () => {
  for (const file of browserSources()) {
    if (['agent-activity.mjs', 'agent-conversations.mjs'].includes(file)) {
      continue; // agents-api's own, which the seed carries; no browser module imports either.
    }
    const text = read(file);

    assert.doesNotMatch(text, /from '\.\.?\/(agent-activity|agent-conversations)\.mjs'|activityBucket\(|activityState\(/, file);
  }
  assert.doesNotMatch(read('workspace-status.ts'), /agentStateOf|refreshAgents|conversationStates\b|agentConversations/);
  assert.doesNotMatch(read('conversations.ts'), /conversationStatesByExec|statesFromSnapshot|p-\*\.state\.json|ConversationState\b/);
  assert.doesNotMatch(read('agent.ts'), /sessionStates|'states-all'|'\/states'|agentPodStartedAt/);
  // And the stream no longer watches the signals for them.
  assert.doesNotMatch(fnOf(read('pod-state.ts'), 'function feedName('), /states|queued/);
});

// ── State, as dev-api's document says it ────────────────────────────────────────────────────

const item = (id, state, workspace = id.startsWith('p-') ? id.slice(2).replace(/(_[a-z0-9-]+)?-\d+$/, '') : '') => ({ id, state, workspace, kind: workspace ? 'workspace' : 'drawer' });

test('each workspace\'s agent is the busiest of its conversations, by the one function both halves use', () => {
  const items = [
    item('p-a-1', 'idle'), item('p-a-2', 'working'), item('p-a-3', 'input'),
    item('p-b-1', 'finished'), item('p-b-2', 'gone'),
    item('p-c-1', 'none'), item('p-c-2', 'gone'),
    item('p-d-1', 'toString'), item('agent-1', 'working'),
  ];

  assert.deepEqual(workspaceAgents(items), { a: 'input', b: 'finished' }, 'a question outranks work; gone, none and the drawer\'s count for nothing');
  assert.deepEqual(workspaceAgents([]), {});
  assert.deepEqual(workspaceAgents(null), {});

  // dev-api's status `agent` and the page's dot are the same function over the same document.
  assert.match(fnOf(server, 'async function agentsByWorkspace('), /return workspaceAgents\(Object\.values\(doc\?\.items \|\| \{\}\)\);/);
  assert.match(fnOf(read('workspace-status.ts'), 'function takeAgents('), /const all = conversationsOfAll\(answer\);\n\n\s+workspaceStatusStore\.agents = workspaceAgents\(all\)/);
});

/** conversations.ts's document half, as it ships, over a fake dev-api and a fake socket. */
async function documentRig() {
  const text = read('conversations.ts');
  const rig = {
    reads: 0, answers: [], fail: false, pushed: false, watched: [], api: null,
  };

  globalThis.stepA3Rig = rig;

  const mod = await tsModule([
    `import { conversationsByPerson } from '${ pathToFileURL(path.join(PKG, 'conversation-person.mjs')).href }';`,
    'type Json = any;',
    'type AgentActivity = string;',
    'const rig = (globalThis as any).stepA3Rig;',
    "const DEV_API = '/dev-api';",
    'const devFetch = async(url: string) => { rig.reads++; rig.urls = [...(rig.urls || []), url]; if (rig.fail) { throw new Error("503"); } return rig.answers.shift(); };',
    'const watchPath = (p: string, fn: any, opts: any) => { rig.watched.push({ p, fn, opts }); return () => {}; };',
    'const pushed = (p: string) => p === "/conversations" && rig.pushed;',
    'const requireAgents = async() => rig.api;',
    // The person's agent is up here; one that rests is agent-up.test.mjs's.
    'const agentLeft = (read: any) => read();',
    lineOf(text, 'const CONVERSATIONS_POLL_MS'),
    lineOf(text, 'const CONVERSATIONS_FRESH_MS'),
    lineOf(text, 'const AGENT_STATES'),
    lineOf(text, 'export const conversationsHeard'),
    lineOf(text, 'const conversationListeners'),
    lineOf(text, 'let conversationsWatched'),
    lineOf(text, 'let conversationsReading'),
    ...['function takeConversations(', 'function readConversations(', 'export function conversationsCurrent(', 'export async function heardConversations(',
      'export function onConversations(', 'export function agentStatesIn(', 'export async function conversationStatesById(', 'export async function workspaceAgentStates('].map((h) => fnOf(text, h)),
  ]);

  return { rig, mod };
}

const doc = (conversations, extra = {}) => ({
  conversations, ok: true, stale: false, detail: '', watchedAt: '2026-11-14T12:00:00.000Z', ...extra,
});

test('a page holds dev-api\'s document: read once, then pushed, and read again only when it cannot vouch for it', async() => {
  const { rig, mod } = await documentRig();
  const realNow = Date.now;
  let now = 1_000_000;

  Date.now = () => now;
  try {
    const heard = [];

    rig.answers.push(doc([item('p-ws-1', 'working'), item('p-ws-2', 'none'), item('p-ws-3', 'gone'), item('agent-1', 'idle'), item('p-other-1', 'input')]));
    mod.onConversations((answer) => heard.push(answer));

    const states = await mod.conversationStatesById('ws');

    assert.deepEqual([...states], [['p-ws-1', 'working']], 'only what is an agent, and only that workspace\'s');
    assert.deepEqual([...await mod.conversationStatesById()], [['p-ws-1', 'working'], ['agent-1', 'idle'], ['p-other-1', 'input']], 'every one, the drawer\'s too');
    assert.equal(rig.reads, 1, 'one read for a cold page');
    assert.deepEqual(rig.urls, ['/dev-api/conversations']);
    assert.equal(rig.watched.length, 1, 'and from then on it is watched');
    assert.equal(rig.watched[0].p, '/conversations');
    assert.equal(heard.length, 1);

    // A push: no read, and what the page holds is the pushed one.
    rig.pushed = true;
    rig.watched[0].fn(doc([item('p-ws-1', 'idle')]));
    now += 10 * 60_000;
    assert.deepEqual([...await mod.conversationStatesById('ws')], [['p-ws-1', 'idle']]);
    assert.equal(rig.reads, 1, 'pushed: current without asking');
    assert.equal(heard.length, 2);

    // The socket is down and the last poll long ago: asked again.
    rig.pushed = false;
    rig.answers.push(doc([item('p-ws-1', 'input')]));
    assert.deepEqual([...await mod.conversationStatesById('ws')], [['p-ws-1', 'input']]);
    assert.equal(rig.reads, 2);

    // dev-api stops answering: what was last heard stands, and the page can tell it is not current.
    now += 60_000;
    rig.fail = true;
    assert.deepEqual([...await mod.conversationStatesById('ws')], [['p-ws-1', 'input']], 'kept, not emptied and not worked out');
    assert.equal(mod.conversationsCurrent(), false);
    assert.equal(mod.conversationsHeard.failed, true);
  } finally {
    Date.now = realNow;
  }
});

test('a page dev-api has never answered does not know, and says so rather than drawing every agent stopped', async() => {
  const { rig, mod } = await documentRig();

  rig.fail = true;
  rig.api = { agent: { projectSessions: async() => [{ id: 'p-ws-1', title: 'One' }] } };
  assert.equal(await mod.conversationStatesById('ws'), null);
  await assert.rejects(mod.workspaceAgentStates('ws'), /dev-api has not said what this workspace's conversations are doing/);

  // Answered: the pod's list crossed with the document. Listed and not an agent is `none`; an agent
  // the pod no longer lists is not this workspace's.
  rig.fail = false;
  rig.api = { agent: { projectSessions: async() => [{ id: 'p-ws-1', title: 'One' }, { id: 'p-ws-2', title: 'Two' }] } };
  rig.answers.push(doc([item('p-ws-1', 'working'), item('p-ws-3', 'idle')]));
  assert.deepEqual(await mod.workspaceAgentStates('ws'), { 'p-ws-1': 'working', 'p-ws-2': 'none' });
});

/** workspace-status.ts's agents half, as it ships. */
async function statusRig() {
  const text = read('workspace-status.ts');
  const rig = { current: true };

  globalThis.stepA3Status = rig;
  const block = (head, end) => {
    const start = text.indexOf(head);

    assert.ok(start >= 0, head);

    return text.slice(start, text.indexOf(end, start) + end.length);
  };

  return {
    rig,
    mod: await tsModule([
      `import { workspaceAgents } from '${ pathToFileURL(path.join(PKG, 'stage-derive.mjs')).href }';`,
      `import { workspaceBackground } from '${ pathToFileURL(path.join(PKG, 'workspace-background.mjs')).href }';`,
      `import { conversationsOfAll } from '${ pathToFileURL(path.join(PKG, 'conversation-person.mjs')).href }';`,
      'type Json = any; type AgentState = string; type WorkspaceStatus = any;',
      'const rig = (globalThis as any).stepA3Status;',
      'const reactive = (o: any) => o;',
      'export const workspaceStatusStore = { byName: {} as Record<string, any>, agents: {} as Record<string, string>, background: {} as Record<string, true> };',
      "export const statusDoc = { failed: false, error: '', at: '', checkedAt: '' };",
      'const conversationsCurrent = () => rig.current;',
      block('export const agentsDoc = reactive({', '\n});\n'),
      lineOf(text, 'let agentsTaken'),
      // Since step 11 without agentsCurrent, which went with autoStopIdle: dev-api stops idle workspaces.
      ...['function takeAgents(', 'export function agentOf(', 'export function agentBackgroundOf(', 'export function knownStatus(', 'export function statusNote('].map((h) => fnOf(text, h)),
      'export { takeAgents };',
    ]),
  };
}

test('a workspace working for its subagents alone says so, from the same document; nothing says it before one', async() => {
  // Next up's darker blue (2026-12-01): every working conversation of the workspace is `background`.
  const { mod } = await statusRig();

  mod.workspaceStatusStore.byName.a = { kind: 'review', agent: 'working', error: '', readAt: 0 };
  assert.equal(mod.agentBackgroundOf('a'), false, 'no document yet');
  mod.takeAgents(doc([{ ...item('p-a-1', 'working'), background: true }, item('p-a-2', 'idle'), { ...item('p-b-1', 'working'), background: true }, item('p-b-2', 'working')]));
  assert.equal(mod.agentOf('a'), 'working');
  assert.equal(mod.agentBackgroundOf('a'), true);
  assert.equal(mod.agentBackgroundOf('b'), false, 'its main agent works in another conversation');
  mod.takeAgents(doc([{ ...item('p-a-1', 'input'), background: false }, { ...item('p-a-2', 'working'), background: true }]));
  assert.equal(mod.agentBackgroundOf('a'), false, 'a question outranks it, as it outranks working');
});

test('the dot is the document\'s, the status\'s own agent stands only until there is one, and staleness is said', async() => {
  const { rig, mod } = await statusRig();

  mod.workspaceStatusStore.byName.a = { kind: 'review', agent: 'working', error: '', readAt: 0 };
  mod.workspaceStatusStore.byName.b = { kind: 'other', agent: 'idle', error: '', readAt: 0 };
  assert.equal(mod.agentOf('a'), 'working', 'the status tick\'s, before any document');

  mod.takeAgents(doc([item('p-a-1', 'input'), item('p-a-2', 'working')]));
  assert.equal(mod.agentOf('a'), 'input');
  assert.equal(mod.knownStatus('a').agent, 'input', 'the row and the dot read the same');
  assert.equal(mod.agentOf('b'), 'none', 'not in the document is no agent, whatever an older status said');
  assert.deepEqual(mod.statusNote(mod.knownStatus('b')), { error: '', asOf: '' });

  // dev-api's listing failing: kept, said, and not acted on.
  mod.takeAgents(doc([item('p-a-1', 'input')], { ok: false, detail: 'agents-api did not answer; keeping the last snapshot', watchedAt: '2026-11-14T11:58:00.000Z' }));
  assert.equal(mod.agentOf('a'), 'input');
  assert.deepEqual(mod.statusNote(mod.knownStatus('b')), { error: 'agent state: agents-api did not answer; keeping the last snapshot', asOf: '2026-11-14T11:58:00.000Z' });

  mod.takeAgents(doc([item('p-a-1', 'idle')], { stale: true }));
  assert.match(mod.statusNote(mod.knownStatus('b')).error, /^agent state: the conversation listing has stopped$/);

  // This page's own ask unanswered.
  mod.takeAgents(doc([item('p-a-1', 'idle')]));
  mod.agentsDoc.failed = true;
  rig.current = false;
  assert.equal(mod.statusNote(mod.knownStatus('b')).error, 'agent state: dev-api is not answering');

  // The stage's own staleness still comes first, as step 6 had it.
  mod.statusDoc.failed = true;
  assert.equal(mod.statusNote(mod.knownStatus('a')).error, 'dev-api is not answering');
});

test('the sidebar and the rail take the document, nothing stops a workspace automatically, and nothing polls the pod for state', () => {
  const statuses = read('workspace-status.ts');

  assert.match(fnOf(statuses, 'async function heardAgents('), /onConversations\(takeAgents\);[\s\S]*await heardConversations\(\);/);
  assert.match(fnOf(statuses, 'export async function workspaceStatuses('), /await heardAgents\(\);/);
  // dev-api stopped idle workspaces from step 11 until 2026-12-09 (designs/workspace-start); nothing stops one now.
  assert.doesNotMatch(server, /idleStopTick/);
  assert.match(fnOf(statuses, 'function fromServer('), /agent: {6}\(s\.agent \|\| 'none'\) as AgentState,/);
  // The drawer: what dev-api has not said is no state, which keeps the dot it had.
  const agent = read('agent.ts');

  assert.match(fnOf(agent, 'export async function agentSessions('), /conversationStatesById\(\)\.catch\(\(\) => null\)/);
  assert.match(fnOf(agent, 'export async function agentSessions('), /return states \? \{ \.\.\.session, cli, state: states\.get\(session\.id\) \|\| 'none' as AgentActivity \} : \(cli \? \{ \.\.\.session, cli \} : session\);/);
  assert.match(read('components/AgentPanel.vue'), /state: now\.state \?\? session\.state/);
  assert.match(read('components/GlobalConversations.vue'), /state: at\.state \?\? s\.state/);
  // The public API's two state reads are the document, and say when they cannot.
  assert.match(fnOf(agent, 'export async function conversationActivity('), /const states = await conversationStatesById\(project\);\s+if \(!states\) \{\s+throw/);
  assert.match(fnOf(agent, 'export async function projectConversations('), /const states = await conversationStatesById\(\);\s+if \(!states\) \{\s+throw/);
});

test('the doorbell answers before the listing it starts, so a hook never waits out a read', () => {
  const route = server.slice(server.indexOf("['POST', /^\\/conversations\\/ring$/"), server.indexOf("['GET', /^\\/templates$/"));

  // Since multi-user P3.4 the listing is the ringing pod's (`pod`).
  assert.match(route, /listingTick\(CONVERSATION_ID\.test\(id\) \? \{ read: false, one: id, pod \} : \{ fresh: true, pod \}\)\s+\.catch\(/, 'started, its failure logged');
  assert.doesNotMatch(route, /await listingTick/, 'not waited for');
  assert.match(route, /return \{ rung: true \};/);
  assert.match(read('dev-api/openapi.mjs'), /'\/conversations\/ring': \{/, 'documented');
});

test('the conversations document is served from memory between listings, which read it through and set it', () => {
  const body = (name) => {
    const at = server.indexOf(`function ${ name }(`);

    return server.slice(at, server.indexOf('\n}\n', at));
  };

  assert.match(body('conversationDoc'), /Date\.now\(\) - memo\.at < AGENTS_LISTING_FLOOR_MS/, 'as long as the listing floor, not two seconds');
  assert.match(body('writeConversations'), /^[^]*?memo = \{ at: Date\.now\(\), doc \};[^]*?if \(!changed\)/, 'every write, changed or not, sets the memo first');
  // Since step 10 the listing is the lease holder's alone, so it reads the document through once and
  // then holds it (refactor-step10.test.mjs); before, every listing read it through.
  assert.match(body('absorb'), /conversationDoc\(!listingDocHeld\)/, 'the first listing as the holder reads it through');
});
