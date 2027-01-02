// How new conversations connect (spec v2, 2026-12-15): the Claude login or Claude Platform on AWS. The words and
// shapes (claude-connection.mjs), the free check and the adoption script (dev-api/claude-connection.mjs), dev-api's
// routes run on fakes as server.mjs has them, the health and the sign-in gate, the Agent CLI row, and the bottom of the
// sidebar compiled and mounted. Every key here is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import * as shared from '../claude-connection.mjs';
import * as server from '../dev-api/claude-connection.mjs';
import { devSettingsFrom } from '../dev-settings.mjs';
import { systemHealthOf } from '../dev-api/system-health.mjs';
import { signinNeeded, agentSigninRow, signinChat } from '../agent-signin.mjs';
import { setupStatusOf } from '../setup-status.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const KEY = 'made-up-key-0123456789-abcdefghij';
const OTHER_KEY = 'another-made-up-key-9876543210-zyx';
const WS = 'wrkspc_01CFUeoMadeUp000000000000';

test('each /v1/models answer maps to its state and its field\'s sentence', () => {
  assert.equal(shared.claudeConnectionAnswer(200, ''), 'connected');
  assert.equal(shared.claudeConnectionAnswer(401, '{"type":"authentication_error"}'), 'key');
  assert.equal(shared.claudeConnectionAnswer(403, ''), 'key');
  assert.equal(shared.claudeConnectionAnswer(400, '{"error":{"message":"anthropic-workspace-id must be a valid workspace ID"}}'), 'workspace');
  assert.equal(shared.claudeConnectionAnswer(400, 'must not include both'), 'unreachable', 'a 400 about anything else is no answer about the workspace');
  assert.equal(shared.claudeConnectionAnswer(0, ''), 'unreachable');
  assert.equal(shared.claudeConnectionAnswer(503, ''), 'unreachable');
  assert.deepEqual(shared.claudeConnectionFieldError('key', 'us-east-1'), { field: 'key', message: 'AWS didn\'t accept this key' });
  assert.deepEqual(shared.claudeConnectionFieldError('workspace', 'us-east-1'), { field: 'workspace', message: 'No workspace with this ID for this key' });
  assert.deepEqual(shared.claudeConnectionFieldError('unreachable', 'eu-west-2'), { field: 'region', message: 'Couldn\'t reach AWS in eu-west-2' });
  assert.equal(shared.claudeConnectionFieldError('connected', 'us-east-1'), null);
});

test('the check sends one Bearer header and the workspace to the region\'s endpoint, and no answer is unreachable', async() => {
  const seen = [];
  const fake = (status, body = '') => async(url, init) => {
    seen.push({ url, headers: init.headers });

    return { ok: status < 300, status, text: async() => body };
  };

  assert.equal(await server.claudeConnectionCheck({ key: KEY, workspace: WS, region: 'us-east-1' }, fake(200)), 'connected');
  assert.equal(seen[0].url, 'https://aws-external-anthropic.us-east-1.api.aws/v1/models');
  assert.equal(seen[0].headers.authorization, `Bearer ${ KEY }`);
  assert.equal(seen[0].headers['x-api-key'], undefined, 'never both auth headers: the endpoint refuses that');
  assert.equal(seen[0].headers['anthropic-workspace-id'], WS);
  assert.equal(await server.claudeConnectionCheck({ key: KEY, workspace: WS, region: 'us-east-1' }, fake(400, 'must be a valid workspace ID')), 'workspace');
  assert.equal(await server.claudeConnectionCheck({ key: KEY, workspace: WS, region: 'us-east-1' }, async() => {
    throw new Error('getaddrinfo ENOTFOUND');
  }), 'unreachable');
});

test('a field empty keeps Save disabled, one malformed says so, and a saved key may be left empty', () => {
  const none = { key: '', workspace: '', region: '' };

  assert.deepEqual(shared.claudeConnectionProblems({ key: KEY, workspace: WS, region: 'us-east-1' }), none);
  assert.equal(shared.claudeConnectionProblems({ key: '', workspace: WS, region: 'us-east-1' }).key, 'Enter the API key');
  assert.equal(shared.claudeConnectionProblems({ key: '', workspace: WS, region: 'us-east-1' }, { keySaved: true }).key, '');
  assert.match(shared.claudeConnectionProblems({ key: 'has a space in it 0123456789', workspace: WS, region: 'us-east-1' }).key, /look like an API key/);
  assert.match(shared.claudeConnectionProblems({ key: KEY, workspace: 'ws_123', region: 'us-east-1' }).workspace, /wrkspc_/);
  assert.match(shared.claudeConnectionProblems({ key: KEY, workspace: WS, region: 'Virginia' }).region, /us-east-1/);
});

test('the setting keeps the choice, the workspace and the region, never a key, and AWS needs all of it', () => {
  const of = (v) => devSettingsFrom({ claudeConnection: JSON.stringify(v) }).claudeConnection;

  assert.equal(devSettingsFrom({}).claudeConnection, null, 'unset is the Claude login');
  assert.deepEqual(of({ via: 'aws', workspace: WS, region: 'us-east-1', key: KEY }), { via: 'aws', workspace: WS, region: 'us-east-1' });
  assert.deepEqual(of({ via: 'login', workspace: WS, region: 'us-east-1' }), { via: 'login', workspace: WS, region: 'us-east-1' });
  assert.equal(of({ via: 'aws', workspace: WS }), null, 'AWS without a region is not a connection');
  assert.equal(of({ via: 'bedrock' }), null);
});

test('the parked values are taken whole, the region from the base URL when the file has none', () => {
  assert.deepEqual(shared.claudeConnectionOfPending({
    baseUrl: 'https://aws-external-anthropic.us-east-1.api.aws', region: 'us-east-1', workspace: WS, key: KEY,
  }), { workspace: WS, region: 'us-east-1', key: KEY });
  assert.equal(shared.claudeConnectionOfPending({ baseUrl: 'https://aws-external-anthropic.eu-west-1.api.aws/', workspace: WS, key: KEY }).region, 'eu-west-1');
  assert.equal(shared.claudeConnectionOfPending({ region: 'us-east-1', workspace: WS }), null, 'no key, nothing to adopt');
  assert.equal(shared.claudeConnectionOfPending(null), null);
});

test('the agent pod script adopts nothing it cannot keep, forgets the file, prints no key and touches no settings.json', () => {
  const script = server.claudeConnectionScript();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-conn-'));
  const pending = path.join(dir, 'aws-connection.pending.json');
  const settings = path.join(dir, 'settings.json');
  const run = (...args) => execFileSync(process.execPath, ['-e', script, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 20_000 });

  fs.writeFileSync(settings, '{"model":"opus"}\n', { mode: 0o600 });
  assert.deepEqual(JSON.parse(run('adopt', pending)), { adopted: false, why: 'none' });
  fs.writeFileSync(pending, JSON.stringify({ region: 'us-east-1', workspace: WS, key: KEY }), { mode: 0o600 });
  // No apiserver here, so the Secret cannot be written: nothing is adopted, and the file stays for the next try.
  const failed = run('adopt', pending);

  assert.equal(JSON.parse(failed).adopted, false);
  assert.ok(!failed.includes(KEY), 'the key is never printed');
  assert.ok(fs.existsSync(pending), 'kept until the key is in the Secret');
  assert.deepEqual(JSON.parse(run('forget', pending)), { ok: true });
  assert.ok(!fs.existsSync(pending));
  assert.deepEqual(JSON.parse(run('forget', pending)), { ok: true }, 'gone already is forgotten');
  assert.equal(fs.readFileSync(settings, 'utf8'), '{"model":"opus"}\n');
  assert.ok(!/settings\.json/.test(script), 'the script never names settings.json');
  assert.ok(!/ANTHROPIC_/.test(script), 'nor sets a connection anywhere');
});

test('the counts: Antigravity on neither, AWS only where it is recorded, anything else the login', () => {
  const records = { 'p-a-1': 'aws\n', 'p-a-2': '', 'p-a-3': 'login', 'agent-4': 'aws' };
  const clis = { 'agent-4': 'agy' };

  assert.deepEqual(server.claudeConnectionCounts(Object.keys(records).concat('p-old-9'), (id) => records[id] || '', (id) => clis[id] || ''), { login: 3, aws: 1 });
  assert.equal(shared.claudeConnectionCountsNote({ login: 70, aws: 2 }), 'Conversations keep the connection they started with: 70 on the Claude login, 2 on AWS.');
  assert.equal(shared.claudeConnectionCountsNote(null), 'Conversations keep the connection they started with.');
});

// ── dev-api's routes, as server.mjs has them, on fakes ─────────────────────────────────────────────────────────────

/** server.mjs's block from `const claudeConn = ` to the end of claudeConnSave, run with `io` in place of the rest. */
function serverBlock(io) {
  const src = read('dev-api/server.mjs');
  const at = src.indexOf('const claudeConn = ');
  const end = src.indexOf('\n}\n', src.indexOf('async function claudeConnSave(', at)) + 3;
  const names = Object.keys(io);
  const body = `${ src.slice(at, end) }\nreturn { claudeConnView, claudeConnSave: (b, req) => claudeConnSave(null, null, b, req), claudeConnHealth, claudeConnAdopt, claudeConn };`;

  return new Function(...names, body)(...names.map((n) => io[n]));
}

function rig({
  settings = null, secretKey = '', answer = 200, agent = {}, staleSettings = false, systemHealth = { forget: () => {} }, secretFails = false,
  held = { rev: 1, conversations: new Map([['p-lte-live-27', {}], ['p-lte-live-1', {}]]) }, files = {},
} = {}) {
  const state = {
    settings, secretKey, writes: [], execs: [], fetches: [], published: 0, errors: [], secretFails,
  };
  const of = (v) => devSettingsFrom(v ? { claudeConnection: JSON.stringify(v) } : {});
  const first = of(settings);
  // The settings this process holds: as the ConfigMap is, or, with `staleSettings`, as they were when it started.
  const now = () => (staleSettings ? first : of(state.settings));
  const failure = (status, message) => Object.assign(new Error(message), { status });
  const io = {
    NAMESPACE:                    'dev-system',
    DEV_SETTINGS_MAP:             'dev-settings',
    AGENT_CONTAINER:              'agent',
    AGENT_ROOT:                   '/nowhere',
    CLAUDE_CONNECTION_SECRET:     shared.CLAUDE_CONNECTION_SECRET,
    CLAUDE_CONNECTION_SECRET_KEY: shared.CLAUDE_CONNECTION_SECRET_KEY,
    CLAUDE_CONNECTION_REGION:     shared.CLAUDE_CONNECTION_REGION,
    CLAUDE_CONNECTION_RECORD:     shared.CLAUDE_CONNECTION_RECORD,
    CLAUDE_CONNECTION_PENDING:    server.CLAUDE_CONNECTION_PENDING,
    CLAUDE_CONNECTION_CHECK_MS:   server.CLAUDE_CONNECTION_CHECK_MS,
    claudeConnectionProblems:     shared.claudeConnectionProblems,
    claudeConnectionFieldError:   shared.claudeConnectionFieldError,
    claudeConnectionCounts:       server.claudeConnectionCounts,
    claudeConnectionScript:       server.claudeConnectionScript,
    claudeConnectionCheck:        (conn) => server.claudeConnectionCheck(conn, async(url, init) => {
      state.fetches.push(init.headers.authorization);
      const status = await (typeof answer === 'function' ? answer(init.headers) : answer);

      return { ok: status < 300, status, text: async() => (status === 400 ? 'must be a valid workspace ID' : '') };
    }),
    k8s: async(p, init = {}) => {
      const method = init.method || 'GET';

      if (method === 'GET') {
        if (p.endsWith(`/secrets/${ shared.CLAUDE_CONNECTION_SECRET }`) && state.secretFails) {
          throw failure(500, 'the apiserver is restarting');
        }
        if (p.endsWith(`/secrets/${ shared.CLAUDE_CONNECTION_SECRET }`) && state.secretKey) {
          return { data: { [shared.CLAUDE_CONNECTION_SECRET_KEY]: Buffer.from(state.secretKey).toString('base64') } };
        }
        if (p.endsWith('/configmaps/dev-settings') && state.settings) {
          return { data: { claudeConnection: JSON.stringify(state.settings) } };
        }
        throw failure(404, 'not found');
      }
      const body = JSON.parse(init.body);

      state.writes.push({ method, path: p, body });
      if (p.includes('/secrets')) {
        state.secretKey = Buffer.from(body.data[shared.CLAUDE_CONNECTION_SECRET_KEY], 'base64').toString('utf8');
      } else {
        state.settings = JSON.parse(body.data.claudeConnection);
      }

      return {};
    },
    devSettingsRefresh:  async() => now(),
    devSettings:         () => now(),
    devSettingsFrom,
    agentPod:            async() => ({ metadata: { namespace: 'dev-agents', name: 'dev-agents-0' } }),
    podExec:             async(ns, pod, container, command) => {
      const mode = command[3];

      state.execs.push(mode);

      return `${ JSON.stringify(agent[mode] || (mode === 'forget' ? { ok: true } : { adopted: false, why: 'none' })) }\n`;
    },
    agentsHeld:          held,
    systemHealth,
    hubPublish:          () => {
      state.published++;
    },
    fs:      { readFileSync: (file) => files[path.basename(file)] || '' },
    path,
    failure,
    console: {
      log:   () => {},
      error: (line) => state.errors.push(line),
    },
    // A workspace's pod, for a request that says it is one; the page's own call, through the aggregator, is nobody's.
    callerOf: async(req) => ({ workspace: req?.fromWorkspace || '' }),
  };

  return { state, api: serverBlock(io) };
}

test('Check and save with a made-up workspace says why under the workspace and saves nothing', async() => {
  const { state, api } = rig({ settings: { via: 'login', workspace: WS, region: 'us-east-1' }, secretKey: KEY, answer: 400 });
  const out = await api.claudeConnSave({ via: 'aws', key: '', workspace: 'wrkspc_MadeUpMadeUp', region: 'us-east-1' });

  assert.deepEqual(out, {
    ok: false, state: 'workspace', field: 'workspace', message: 'No workspace with this ID for this key',
  });
  assert.deepEqual(state.writes, [], 'no Secret, no setting');
  assert.deepEqual(state.settings, { via: 'login', workspace: WS, region: 'us-east-1' });
  assert.equal(state.fetches[0], `Bearer ${ KEY }`, 'the saved key, left empty in the form, is the one asked with');
});

test('a malformed field is refused before AWS is asked', async() => {
  const { state, api } = rig({ secretKey: KEY });

  assert.equal((await api.claudeConnSave({ via: 'aws', workspace: 'nope', region: 'us-east-1' })).field, 'workspace');
  assert.deepEqual(state.fetches, []);
  await assert.rejects(api.claudeConnSave({ via: 'vertex' }), /login or aws/);
});

test('Check and save that AWS answers keeps the key in the Secret and the rest in the settings, and no answer carries the key', async() => {
  const { state, api } = rig({ settings: { via: 'login', workspace: '', region: '' }, secretKey: OTHER_KEY });
  const out = await api.claudeConnSave({ via: 'aws', key: KEY, workspace: WS, region: 'us-east-1' });

  assert.equal(out.ok, true);
  assert.deepEqual({ via: out.via, workspace: out.workspace, region: out.region, keySaved: out.keySaved, state: out.state }, {
    via: 'aws', workspace: WS, region: 'us-east-1', keySaved: true, state: 'connected',
  });
  assert.equal(state.secretKey, KEY);
  assert.deepEqual(state.settings, { via: 'aws', workspace: WS, region: 'us-east-1' });
  assert.ok(state.writes.every((w) => !w.path.includes('configmaps') || !JSON.stringify(w.body).includes(KEY)), 'never in a ConfigMap');
  const view = await api.claudeConnView();

  for (const answer of [out, view, await api.claudeConnHealth()]) {
    assert.ok(!JSON.stringify(answer).includes(KEY), 'no answer carries the key');
  }
  assert.deepEqual(state.execs, ['forget'], 'the agent pod is asked only to delete any parked file: no conversation\'s settings are written');
});

test('choosing the login keeps the AWS values for a switch back, and touches no running conversation', async() => {
  const { state, api } = rig({ settings: { via: 'aws', workspace: WS, region: 'us-east-1' }, secretKey: KEY });
  const out = await api.claudeConnSave({ via: 'login' });

  assert.equal(out.ok, true);
  assert.equal(out.via, 'login');
  assert.deepEqual(state.settings, { via: 'login', workspace: WS, region: 'us-east-1' });
  assert.equal(out.keySaved, true);
  assert.deepEqual(state.execs, ['forget']);
});

test('the parked values are adopted once: the key by the agent pod, the rest into the settings with the choice on the login, then the file deleted', async() => {
  const { state, api } = rig({ agent: { adopt: { adopted: true, workspace: WS, region: 'us-east-1' }, forget: { ok: true } } });
  const view = await api.claudeConnView();

  assert.deepEqual(state.execs, ['adopt', 'forget']);
  assert.deepEqual(state.settings, { via: 'login', workspace: WS, region: 'us-east-1' });
  assert.equal(view.via, 'login', 'the person switches it at the verdict');
  assert.equal(view.workspace, WS);
  await api.claudeConnView();
  assert.deepEqual(state.execs, ['adopt', 'forget'], 'once');
});

test('nothing is adopted over a connection already set, and a file still parked beside it is deleted', async() => {
  const { state, api } = rig({ settings: { via: 'login', workspace: '', region: '' }, agent: { adopt: { adopted: true, workspace: WS, region: 'us-east-1' } } });

  await api.claudeConnView();
  await api.claudeConnView();
  assert.deepEqual(state.execs, ['forget'], 'once a process');
  assert.deepEqual(state.settings, { via: 'login', workspace: '', region: '' });
});

test('adoption is done only once the parked file is gone: a failed delete is logged and tried again', async() => {
  const forget = { ok: false, why: 'EACCES' };
  const { state, api } = rig({ agent: { adopt: { adopted: true, workspace: WS, region: 'us-east-1' }, forget } });

  await api.claudeConnView();
  assert.deepEqual(state.execs, ['adopt', 'forget']);
  assert.equal(state.errors.length, 1);
  assert.match(state.errors[0], /the parked Claude Platform on AWS file could not be deleted \(EACCES\); trying again/);
  assert.ok(!state.errors[0].includes(KEY));
  forget.ok = true;
  await api.claudeConnView();
  assert.deepEqual(state.execs, ['adopt', 'forget', 'forget'], 'the next read deletes it, adopting nothing again over the setting');
  await api.claudeConnView();
  assert.deepEqual(state.execs, ['adopt', 'forget', 'forget'], 'and then it is done');
  assert.equal(state.errors.length, 1);
});

test('a workspace\'s pod cannot change the connection or the key; the page, through the aggregator, can', async() => {
  const { state, api } = rig({ settings: { via: 'login', workspace: '', region: '' }, secretKey: OTHER_KEY });

  await assert.rejects(api.claudeConnSave({ via: 'aws', key: KEY, workspace: WS, region: 'us-east-1' }, { fromWorkspace: 'lte-live' }), (e) => e.status === 403 && /from a dashboard/.test(e.message));
  await assert.rejects(api.claudeConnSave({ via: 'login' }, { fromWorkspace: 'lte-live' }), (e) => e.status === 403);
  assert.deepEqual([state.writes, state.fetches, state.secretKey], [[], [], OTHER_KEY], 'nothing written, AWS not asked');
  assert.equal((await api.claudeConnSave({ via: 'aws', key: KEY, workspace: WS, region: 'us-east-1' }, { devCaller: 'u-1' })).ok, true);
  const routes = read('dev-api/server.mjs');

  // Since multi-user's route guard every route has a class: this one is an administrator's (`a`), the key being one for everyone.
  assert.match(routes, /\['POST', \/\^\\\/claude\\\/connection\$\/, claudeConnSave, 'a'\]/, 'the route hands the handler its request');
});

test('the counts are of every conversation listed, the Assistant\'s with the workspaces\', and none before the list is known (V50)', async() => {
  const held = { rev: 3, conversations: new Map(['agent-1', 'agent-2', 'agent-3', 'h-scratch-1', 'p-lte-live-1'].map((id) => [id, {}])) };
  const files = { 'agent-1.connection': 'aws\n', 'agent-2.connection': 'aws\n', 'agent-3.launch': 'agy\n' };

  assert.deepEqual((await rig({ held, files }).api.claudeConnView()).counts, { login: 2, aws: 2 });
  assert.equal((await rig({ held: { rev: 0, conversations: new Map() } }).api.claudeConnView()).counts, null, 'not "0 and 0"');
});

test('a Secret that cannot be read is not a key AWS refused, and is not kept as the key\'s state', async() => {
  const aws = { via: 'aws', workspace: WS, region: 'us-east-1' };
  const { state, api } = rig({ settings: aws, secretKey: KEY, secretFails: true });
  const view = await api.claudeConnView();

  assert.deepEqual([view.state, view.keySaved], ['unread', true], 'not "key", and not "none saved"');
  assert.equal(shared.claudeConnectionStateText('unread'), 'Key couldn\'t be read');
  assert.deepEqual(state.fetches, [], 'AWS is not asked with no key');
  assert.deepEqual(await api.claudeConnSave({ ...aws, key: '' }), {
    ok: false, state: 'unread', field: 'key', message: 'The saved key couldn\'t be read just now: try again, or enter it again',
  });
  state.secretFails = false;
  assert.equal((await api.claudeConnHealth()).state, 'unread', 'health does not wait for the check it starts');
  assert.equal((await api.claudeConnView()).state, 'connected', 'the next read checks again at once: nothing was kept');
  state.secretKey = '';
  api.claudeConn.check.at = 0;
  assert.deepEqual([(await api.claudeConnView()).state, shared.claudeConnectionStateText('nokey')], ['', 'No key saved'], 'a deleted key is no key, not a refused one');
  api.claudeConn.check.at = 0;
  await api.claudeConnHealth();
  await api.claudeConn.checking;
  assert.equal((await api.claudeConnHealth()).state, 'nokey');
});

test('an older check cannot put its answer over a newer save', async() => {
  const aws = { via: 'aws', workspace: WS, region: 'us-east-1' };
  let release = null;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  // The old key's check is held until the new key has been saved, then refused.
  const { state, api } = rig({ settings: aws, secretKey: OTHER_KEY, answer: (h) => (h.authorization.includes(OTHER_KEY) ? held.then(() => 401) : 200) });

  await api.claudeConnHealth();
  const checking = api.claudeConn.checking;

  assert.ok(checking, 'a check with the old key is running');
  assert.equal((await api.claudeConnSave({ ...aws, key: KEY })).ok, true);
  release();
  await checking;
  assert.equal((await api.claudeConnHealth()).state, 'connected', 'the old key\'s late "Key not accepted" changes nothing');
  assert.equal(state.secretKey, KEY);
});

test('health on AWS reports the check\'s state, and only a new conversation stops asking for the login', async() => {
  const signedOut = { claude: { error: 'Claude is not signed in' }, agy: null };
  const aws = (s) => ({ via: 'aws', workspace: WS, region: 'us-east-1', state: s });
  const connected = systemHealthOf({ usage: signedOut, claude: aws('connected') });

  assert.equal(connected.cli.claude.state, 'signed-out', 'the login stays what it is: old conversations resume on it');
  assert.deepEqual(connected.cli.claude.connection, aws('connected'));
  assert.equal(signinNeeded(connected), false, 'a new conversation starts on AWS');
  assert.equal(signinNeeded(systemHealthOf({ usage: signedOut, claude: aws('key') })), true, 'AWS not Connected: the login is still asked for');
  assert.equal(signinNeeded(systemHealthOf({ usage: signedOut, claude: { via: 'login' } })), true, 'the login chosen: as today');
  assert.equal(systemHealthOf({ usage: signedOut, claude: aws('workspace') }).attention, connected.attention + 1);
  assert.deepEqual(systemHealthOf({ usage: signedOut }).cli.claude.connection, { via: 'login' }, 'nothing read is the login');
  const step = (setupStatusOf({ health: connected, prefs: { cli: 'claude' } }).steps || []).find((s) => s.id === 'agent');

  assert.equal(step.state, 'done', 'the coding agent step needs no sign-in on AWS Connected');
});

test('health follows each save at once, whatever the settings held for the process still say', async() => {
  const { heldFor } = await import('../dev-api/hub-pace.mjs');
  const signedIn = { claude: { week: { percent: 40 }, plan: 'max', account: 'someone@example.com' } };
  let held = null;
  const { state, api } = rig({
    settings: { via: 'login', workspace: WS, region: 'us-east-1' }, secretKey: KEY, staleSettings: true, systemHealth: { forget: () => held.forget() },
  });

  held = heldFor(15_000, async() => systemHealthOf({ usage: signedIn, claude: await api.claudeConnHealth() }));
  const connection = async() => (await held.get()).cli.claude.connection;

  assert.deepEqual(await connection(), { via: 'login' });
  assert.equal((await api.claudeConnSave({ via: 'aws', key: '', workspace: WS, region: 'us-east-1' })).ok, true);
  assert.deepEqual(await connection(), {
    via: 'aws', workspace: WS, region: 'us-east-1', state: 'connected',
  }, 'within the hold, without waiting for the settings to be read again');
  assert.equal((await api.claudeConnView()).via, 'aws');
  assert.equal((await api.claudeConnSave({ via: 'login' })).ok, true);
  assert.deepEqual(await connection(), { via: 'login' });
  assert.equal((await api.claudeConnView()).via, 'login');
  assert.ok(state.published >= 2, 'each save tells the pages watching health');
});

test('the Agent CLI row: Claude Platform on AWS with its workspace cut short and its state, and the login as today', () => {
  const aws = agentSigninRow({ cli: { claude: { state: 'signed-in', connection: { via: 'aws', workspace: 'wrkspc_01CFUeoZZZZZZZZZZZZZZZZZ', region: 'us-east-1', state: 'connected' } } } });

  assert.equal(aws.line.join(' · '), 'Claude Platform on AWS · wrkspc_01CFUeo… · us-east-1');
  assert.equal(aws.statusText, 'Connected');
  assert.equal(agentSigninRow({ cli: { claude: { state: 'signed-in', connection: { via: 'aws', workspace: WS, region: 'us-east-1', state: 'workspace' } } } }).statusText, 'Workspace not found');
  const login = agentSigninRow({ cli: { claude: { state: 'signed-in', account: 'someone@example.com', plan: 'Max', connection: { via: 'login' } } } });

  assert.equal(login.statusText, 'Signed in');
  assert.ok(login.line.includes('Max'));
});

// ── The bottom of the sidebar, compiled and mounted ───────────────────────────────────────────────────────────────

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.localStorage = dom.window.localStorage;
const Vue = await import('vue');

function meters(watched, signins = []) {
  const { descriptor } = parse(read('components/UsageMeters.vue'), { filename: 'UsageMeters.vue' });
  const script = descriptor.script.content.replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace('export default', 'return');
  const stub = (name) => ({ name, render() { return Vue.h('div', { 'data-stub': name, ...this.$attrs }, this.$slots.default?.()); } });
  const ui = Object.fromEntries(['Box', 'Row', 'Stack', 'UiButton', 'UiIcon', 'UiLink', 'UiProgressBar', 'UiText', 'CliMark'].map((n) => [n, stub(n)]));
  const watch = (p, cb) => {
    watched[p] = cb;

    return () => {};
  };
  // Someone with an agent of their own, whom the shell has said is an administrator (multi-user: the plans are theirs,
  // and the health that names the connection is an administrator's read).
  const me = { owner: 'u-test', agent: true };
  const deps = {
    watch,
    ...ui,
    cliMark:                   (id) => id,
    claudeConnectionMeterName:  shared.claudeConnectionMeterName,
    claudeConnectionMeterTitle: shared.claudeConnectionMeterTitle,
    claudeConnectionMeterLabel: shared.claudeConnectionMeterLabel,
    signinChat,
    askAgentSignin:             async(attach, how) => {
      signins.push([attach ?? null, how]);

      return true;
    },
    DEV_PRODUCT:               'dev',
    BLANK_CLUSTER:             '_',
    SETTINGS_ROUTE:            'settings',
    whenAdminKnown:            async() => true,
    meNow:                     { record: me, known: true },
    readMe:                    async() => me,
    devFetch:                  async() => null,
    DEV_API:                   '/dev-api',
    meRecordAgentOwn:          () => true,
  };
  const component = new Function(...Object.keys(deps), script)(...Object.values(deps));
  const { code, errors } = compileTemplate({ source: descriptor.template.content, filename: 'UsageMeters.vue', id: 'usage', compilerOptions: { mode: 'function' } });

  assert.deepEqual(errors, []);
  component.render = new Function('Vue', code)(Vue);

  return component;
}

async function mountMeters(layout, via, { usage = null, signins = [] } = {}) {
  localStorage.clear();
  const watched = {};
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(meters(watched, signins), { layout }) });

  app.directive('clean-tooltip', {});
  app.mount(host);
  watched['/me/usage'](usage || { claude: { week: { percent: 40, resetsAt: '' }, session: { percent: 10 }, plan: 'Max' }, agy: { week: { percent: 20 } } });
  // The health watch starts once whenAdminKnown has answered.
  await new Promise((r) => setImmediate(r));
  watched['/system/health']({ cli: { claude: { connection: { via } } } });
  await Vue.nextTick();

  return { host, unmount: () => app.unmount() };
}

for (const layout of ['footer', 'stack']) {
  test(`the sidebar's bottom (${ layout }): on AWS no Claude limit at all, one line naming it; on the login the limit, labeled`, async() => {
    const aws = await mountMeters(layout, 'aws');
    const text = aws.host.textContent;
    const awsLink = aws.host.querySelector('[data-testid="dev-usage-claude-connection"]');

    // Claude's mark alone, in both, as Antigravity's is (the person, 2026-12-20: "We don't need the text label for
    // claude", and on the phone's drawer "just like we have for agy").
    assert.doesNotMatch(text, /Claude/);
    assert.equal(awsLink.textContent.trim(), '');
    assert.equal(awsLink.querySelector('[data-stub="CliMark"]')?.getAttribute('mark'), 'claude', 'Claude\'s mark');
    assert.equal(awsLink.getAttribute('title'), 'New conversations use Claude Platform on AWS', 'its tooltip says which connection');
    assert.equal(awsLink.getAttribute('aria-label'), 'Claude on AWS: new conversations use Claude Platform on AWS', 'named, then the tooltip\'s words');
    assert.ok(!aws.host.querySelector('[label="CLD"], [data-meter-group="claude"]'), 'no Claude bar');
    assert.ok(!/40%/.test(aws.host.innerHTML) && !/Max/.test(aws.host.innerHTML), 'no percentage, no plan');
    assert.ok(aws.host.querySelector('[label="AGY"], [data-meter-group="agy"]'), 'Antigravity unchanged');
    aws.unmount();

    const login = await mountMeters(layout, 'login');

    assert.ok(login.host.querySelector('[label="CLD"], [data-meter-group="claude"]'), 'the limit as today');
    // Never "login", which read as a sign-in to do while it was signed in (2026-12-20). Claude's mark alone in both, as
    // Antigravity's is (2026-12-20), which replaces visible words on the phone's drawer (review finding 10, 2026-12-15).
    assert.doesNotMatch(login.host.textContent, /login/i);
    const links = login.host.querySelectorAll('[data-testid="dev-usage-claude-connection"]');
    const [link] = links;

    assert.equal(links.length, 1, 'one link to Agent CLI');
    assert.equal(link.textContent.trim(), '');
    assert.equal(link.getAttribute('title'), 'New conversations use your Claude plan', 'the tooltip says which connection');
    assert.equal(link.getAttribute('aria-label'), 'Claude: new conversations use your Claude plan', 'named, then the tooltip\'s words');
    assert.equal(link.querySelector('[data-stub="CliMark"]')?.getAttribute('mark'), 'claude', 'the mark, in the link');
    assert.equal(login.host.querySelector('[data-testid="dev-usage-claude-label"]'), null, 'no words beside it');
    assert.doesNotMatch(login.host.textContent, /Claude/, 'nor anywhere');
    assert.ok(link.closest('[data-meter-group="claude"]').querySelector('[label="5 hr"]'), 'beside the limit');
    // Named as Antigravity's mark is, by its name: Claude's first, then what its tooltip says.
    assert.equal(login.host.querySelector('[data-meter-group="agy"] [role="img"]').getAttribute('aria-label'), 'Antigravity');
    assert.equal(login.host.querySelector('[data-meter-group="claude"] [role="img"]'), null, 'Claude\'s mark is its link, not a picture beside one');
    if (layout === 'footer') {
      assert.match(read('components/UsageMeters.vue'), /v-if="group\.id === 'claude'"\n\s+:to="cliTo"/, 'still opening Agent CLI');
    }
    assert.ok(!/Platform on AWS/.test(login.host.innerHTML.replace(/<!--[\s\S]*?-->/g, '')));
    login.unmount();
  });

  test(`the sidebar's bottom (${ layout }): Claude signed out has Sign in in its bars' place, the chat's sheet, and so has Antigravity whose login expired`, async() => {
    const signins = [];
    const out = await mountMeters(layout, 'login', {
      signins,
      usage: { claude: { error: 'Claude Code is not signed in' }, agy: { error: 'The Antigravity login has expired' } },
    });
    const signin = out.host.querySelector('[data-testid="dev-usage-signin"]');

    assert.ok(signin, 'Sign in');
    assert.equal(signin.textContent.trim(), 'Sign in');
    assert.equal(signin.getAttribute('variant'), 'link');
    assert.equal(signin.getAttribute('title'), 'You\'re not signed in to Claude Code', 'the chat\'s line');
    assert.equal(signin.getAttribute('aria-label'), 'Sign in: you\'re not signed in to Claude Code', 'its name starts with what it shows');
    assert.ok(!out.host.querySelector('[data-meter-group="claude"] [label="5 hr"]'), 'no bars');
    assert.equal(out.host.querySelector('[data-testid="dev-usage-claude-connection"] [data-stub="CliMark"]')?.getAttribute('mark'), 'claude', 'the mark stays');
    assert.ok(out.host.querySelector('[data-testid="dev-usage-claude-connection"]').getAttribute('aria-label').startsWith('Claude: '));
    signin.click();
    await Vue.nextTick();
    const agy = out.host.querySelector('[data-meter-group="agy"] [data-testid="dev-usage-signin"]');

    assert.equal(agy?.textContent.trim(), 'Sign in');
    assert.equal(agy.getAttribute('title'), 'You\'re not signed in to Antigravity');
    assert.equal(agy.getAttribute('aria-label'), 'Sign in: you\'re not signed in to Antigravity');
    agy.click();
    await Vue.nextTick();
    assert.deepEqual(signins, [[null, { cli: 'claude' }], [null, { cli: 'agy' }]], 'each its own sheet, as the chat\'s Sign in without a pane opens it');
    out.unmount();

    const never = await mountMeters(layout, 'login', { usage: { claude: { error: 'Claude Code is not signed in' }, agy: { error: 'not signed in' } } });

    assert.ok(!never.host.querySelector('[data-meter-group="agy"]'), 'never signed in to Antigravity: nothing of it here');
    never.unmount();
  });
}

test('the shipped dev-api builds the same agent pod script, and it runs', async() => {
  const { devApiSource } = await import('./dev-api-shipped.mjs');
  const src = devApiSource();
  const at = src.indexOf('function claudeConnectionOfPending(');

  assert.ok(at > 0 && src.includes('function claudeConnectionScript('), 'both are in the bundle');
  const body = src.slice(at, src.indexOf('\n}\n', at) + 2);
  const shipped = server.claudeConnectionScript().replace(shared.claudeConnectionOfPending.toString(), body);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-conn-shipped-'));
  const out = execFileSync(process.execPath, ['-e', shipped, 'adopt', path.join(dir, 'none.json')], { encoding: 'utf8', env: { PATH: process.env.PATH }, timeout: 20_000 });

  assert.deepEqual(JSON.parse(out), { adopted: false, why: 'none' });
  assert.deepEqual(new Function(`${ body }\nreturn claudeConnectionOfPending;`.replace(/^/, 'const DEV_SETTINGS_CLAUDE_WORKSPACE = /^wrkspc_[A-Za-z0-9]{6,64}$/; const DEV_SETTINGS_CLAUDE_REGION = /^[a-z]{2}(-[a-z]+)+-\\d{1,2}$/;\n'))()({ region: 'us-east-1', workspace: WS, key: KEY }), { workspace: WS, region: 'us-east-1', key: KEY });
});

// ── Settings → Connections → Coding agent (round 3, 2026-12-15) ───────────────────────────────────────────────────

test('the Coding agent row: on AWS the connection and its check, never the login\'s account; on the login as today', async() => {
  const { connectionAgentFacts, connectionRow } = await import(path.join(PKG, 'connections.mjs'));
  const at = '2026-12-15T16:00:00Z';
  const row = (claude) => {
    const f = connectionAgentFacts(claude, at);

    return connectionRow('agent', { set: f.set, meta: { identity: f.identity, checkedAt: f.checkedAt }, problem: f.problem, now: Date.parse(at) });
  };
  const login = { state: 'signed-in', plan: 'max', account: 'mona.lisa@example.com' };
  const aws = (state) => ({ ...login, connection: { via: 'aws', workspace: 'wrkspc_01CFUeoZZZZZZZZZZZZZZZZZ', region: 'us-east-1', state } });

  const connected = row(aws('connected'));

  assert.deepEqual([connected.statusText, connected.line], ['Connected', ['Claude Platform on AWS · wrkspc_01CFUeo… · us-east-1']]);
  assert.ok(!JSON.stringify(connected).includes('mo•••'), 'not the login\'s email');
  assert.equal(connected.face.label, 'Edit');
  const refused = row(aws('workspace'));

  assert.deepEqual([refused.statusText, refused.line], ['Needs attention', ['Workspace not found', 'Claude Platform on AWS · wrkspc_01CFUeo… · us-east-1']]);
  assert.deepEqual([row(aws('key')).line[0], row(aws('unreachable')).line[0]], ['Key not accepted', 'Can\'t reach AWS']);
  assert.equal(row({ ...aws('unknown'), state: 'signed-out' }).statusText, 'Saved, not checked yet', 'AWS while its first check runs, whatever the login');
  const today = row({ ...login, connection: { via: 'login' } });

  assert.deepEqual([today.statusText, today.line], ['Connected', ['mo•••@example.com']]);
  assert.deepEqual([row({ state: 'signed-out', connection: { via: 'login' } }).statusText, row({}).face.label], ['Not signed in', 'Sign in']);
});

test('its Edit opens Settings → Agent CLI at how new conversations connect, on either connection', async() => {
  const { CONNECTION_AGENT_EDIT_HASH } = await import(path.join(PKG, 'connections.mjs'));
  const section = read('components/connect/ConnectionsSection.vue');
  const settings = read('pages/Settings.vue');
  const edit = section.slice(section.indexOf("} else if (action === 'edit' || action === 'replace') {"), section.indexOf("} else if (action === 'remove'"));

  assert.equal(CONNECTION_AGENT_EDIT_HASH, '#claude-connection');
  assert.match(edit, /if \(id === 'agent'\) \{[\s\S]*?this\.\$router\?\.push\(\{ name: SETTINGS_ROUTE, params: \{ product: DEV_PRODUCT, cluster: BLANK_CLUSTER \}, hash: CONNECTION_AGENT_EDIT_HASH \}\)/);
  assert.doesNotMatch(section, /openAgentPanel/, 'no longer the Assistant panel, usually open already');
  // The target: Agent CLI opened and highlighted as #agent-cli is, and the connection choice scrolled to.
  assert.match(settings, /'claude-connection': \{ id: 'claude-connection', highlight: 'cli', open: \(\) => \{ this\.showCli = true; \} \},/);
  assert.match(settings, /highlightKey = hit\.highlight \|\| hit\.id;/);
  // Waited for, since the card is drawn only once Agent CLI opens (a fresh load from Setup scrolled to nothing).
  assert.match(settings, /for \(let i = 0; i < 30 && !el; i\+\+\) \{\n\s+await this\.\$nextTick\(\);\n\s+el = this\.\$el\?\.querySelector\?\.\(`\[id="\$\{ domId \}"\]`\);/);
  // Drawn for an administrator only: the choice and its key are this Rancher's (GET and POST /claude/connection are `a`).
  assert.match(settings, /<ClaudeConnection\n\s+v-if="isAdmin"\n\s+id="claude-connection"\n\s+\/>/);
  // Kept in view while the sections above fill in: watched on every box up to the page, not on the page alone.
  assert.match(settings, /for \(let node = el\.parentElement; node; node = node\.parentElement\) \{\n\s+observer\.observe\(node\);/);
  assert.match(settings, /id="cli"[\s\S]*?:tone="highlighted === 'cli' \? 'accent' : 'plain'"[\s\S]*?<ClaudeConnection\n\s+v-if="isAdmin"\n\s+id="claude-connection"/);
});

test('the Coding agent row is read again when the connection or its check moves, and a save in Agent CLI says so', async() => {
  const { connectionAgentKey } = await import(path.join(PKG, 'connections.mjs'));
  const at = (connection) => connectionAgentKey({ state: 'signed-in', connection });
  const aws = { via: 'aws', workspace: WS, region: 'us-east-1', state: 'unknown' };
  const keys = [at({ via: 'login' }), at(aws), at({ ...aws, state: 'connected' }), at({ ...aws, workspace: 'wrkspc_Another000' }), at({ ...aws, region: 'eu-west-1' })];

  assert.equal(new Set(keys).size, keys.length, 'each of via, state, workspace and region is a change');
  assert.equal(connectionAgentKey({}), connectionAgentKey({ connection: {} }));
  const section = read('components/connect/ConnectionsSection.vue');

  assert.match(section, /const now = \[s\?\.viewerLogin, \(s\?\.steps \|\| \[\]\)\.find\(\(st\) => st\.id === 'github'\)\?\.state, claude\?\.state, connectionAgentKey\(claude\)\]\.join\('\|'\);/);
  assert.match(section, /this\.stops\.push\(onConnectionSaved\(\(\) => this\.load\(\)\)\);/);
  const save = read('claude-connect.ts');

  assert.match(save, /if \(answer\?\.ok\) \{\n\s+await import\('\.\/connect'\)\.then\(\(m\) => m\.announceConnectionSaved\('agent'\)\)/);
  assert.match(read('connect.ts'), /export function announceConnectionSaved\(id: string\): void \{\n\s+announceSaved\(id\);/);
});
