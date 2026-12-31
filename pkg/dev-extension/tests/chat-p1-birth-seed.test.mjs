// Chats P1, step A1: a conversation's runtime written the moment agents-api makes it, and the feature that tells
// dev-api this agents-api does so. agents-api runs for real against a seed of its own, with the real sessions.sh
// pointed at the test's folder and a tmux that is never there, so nothing here can reach a real conversation.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN = 'c4f1'.repeat(16);
// Comma-separated in a header; a chat socket's frames carry the list without `machines`, which is the HTTP service's
// (the /machines/* routes, designs/machines step A1), not a chat's (chat-p1-idle-seed.test.mjs pins those).
const FEATURES = 'adapter-at-birth,warm,machines,machine-panes';

let tmp;
let w;
let port;
let agents;

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

/** sessions.sh as the pod has it, with its pod's folders moved under the test's own. */
function sessionsShAt(root, seedDir) {
  const real = fs.readFileSync(path.join(PKG, 'seed/agent/sessions.sh'), 'utf8');
  const moved = real
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ root }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seedDir }/sessions.sh`);
  const code = moved.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');

  assert.ok(!/\/workspace\//.test(code), 'no line of the copy names the pod\'s /workspace');

  return moved;
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();

      s.close(() => resolve(p));
    });
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
    method:  'POST',
    headers: { 'content-type': 'application/json', 'x-state-token': TOKEN },
    body:    JSON.stringify(body),
  });

  return { status: res.status, headers: res.headers, body: await res.json() };
}

/** An upgrade asked by hand, so the 101's own headers can be read (WebSocket hides them). */
function upgrade(route, protocol = '') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host:    '127.0.0.1',
      port,
      path:    route,
      headers: {
        Connection:              'Upgrade',
        Upgrade:                 'websocket',
        'Sec-WebSocket-Key':     crypto.randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
        'x-state-token':         TOKEN,
        ...(protocol ? { 'Sec-WebSocket-Protocol': protocol } : {}),
      },
    });

    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode, headers: res.headers });
    });
    req.on('response', (res) => {
      res.resume();
      resolve({ status: res.statusCode, headers: res.headers });
    });
    req.on('error', reject);
    req.end();
  });
}

/** A stream's headers, read and let go. */
async function streamHeaders(route) {
  const ctl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, { headers: { 'x-state-token': TOKEN }, signal: ctl.signal });
  const headers = res.headers;

  ctl.abort();

  return { status: res.status, headers };
}

const sessions = () => fs.readdirSync(path.join(w, 'sessions')).filter((n) => fs.statSync(path.join(w, 'sessions', n)).isDirectory()).sort();
const flagOf = (id) => {
  try {
    return fs.readFileSync(path.join(w, 'sessions', `${ id }.adapter`), 'utf8');
  } catch {
    return null;
  }
};

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-p1-birth-'));
  fs.chmodSync(tmp, 0o755);
  const seed = path.join(tmp, 'seed');
  const bin = path.join(tmp, 'bin');

  w = path.join(tmp, 'agent');
  for (const d of [seed, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(w, '.home'), path.join(tmp, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  for (const shared of ['chat-read.mjs', 'chat-frames.mjs', 'chat-socket.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, path.basename(shared)));
  }
  write(path.join(seed, 'sessions-real.sh'), sessionsShAt(w, seed));
  // The real one, but for an `end` the test makes fail.
  write(path.join(seed, 'sessions.sh'), [
    '#!/bin/sh',
    `if [ "$1" = end ] && [ -f ${ tmp }/fail-end ]; then echo 'FAKE end failed' >&2; exit 1; fi`,
    `exec /bin/sh ${ seed }/sessions-real.sh "$@"`,
  ].join('\n'));
  write(path.join(seed, 'shell.sh'), '#!/bin/sh\nexit 0\n');
  write(path.join(seed, 'pty-relay.py'), 'import sys\nsys.exit(0)\n');
  // No tmux server is ever asked: every pane is absent, and a real one on this machine is never touched.
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(tmp, 'token'), TOKEN, 0o600);

  port = await freePort();
  agents = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_WORKSPACES: path.join(tmp, 'workspaces'),
      STATE_API_PROC:       path.join(tmp, 'proc'),
    },
    stdio: 'ignore',
  });
  for (let i = 0; i < 200; i++) {
    if (await fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false)) {
      break;
    }
    await sleep(25);
  }
});

after(async() => {
  // Gone before its folder is, or a write still running puts part of it back.
  if (agents && agents.exitCode === null) {
    await new Promise((resolve) => {
      agents.on('exit', resolve);
      agents.kill('SIGKILL');
    });
  }
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a conversation made with a runtime has its flag from the moment it is made, and says so', async() => {
  const made = await post('/conversations/new', { adapter: 'stream-json', title: 'FAKE first' });

  assert.equal(made.status, 200);
  assert.equal(made.body.id, 'agent-1');
  assert.equal(made.body.adapter, 'stream-json');
  assert.equal(made.body.title, 'FAKE first');
  assert.equal(flagOf('agent-1'), 'stream-json\n');

  const agy = await post('/conversations/new', { adapter: 'acp' });

  assert.deepEqual([agy.body.id, agy.body.adapter, flagOf(agy.body.id)], ['agent-2', 'acp', 'acp\n']);
});

test('one made without a runtime has no flag, not even one its id\'s last holder left', async() => {
  // What an ended agent-3 left beside its id: sessions.sh end and new keep `<id>.adapter`. Ids are reused past 999.
  write(path.join(w, '.numbers', 'agent'), '999\n', 0o644);
  write(path.join(w, 'sessions', 'agent-3.adapter'), 'acp\n', 0o644);
  const made = await post('/conversations/new', {});

  assert.equal(made.status, 200);
  assert.equal(made.body.id, 'agent-3');
  assert.equal(made.body.adapter, '');
  assert.equal(made.body.error, '', 'nothing went wrong');
  assert.equal(flagOf('agent-3'), null);
});

test('a runtime that is not one is refused, and nothing is made', async() => {
  const before = sessions();

  for (const adapter of ['bogus', 'stream', 'tmux;rm', 'ACP', 'stream-jsonx', 7]) {
    const made = await post('/conversations/new', { adapter });

    assert.equal(made.status, 400, `${ adapter } is refused`);
    assert.equal(made.body.ok, false);
  }
  assert.deepEqual(sessions(), before, 'no conversation was made');
});

test('every answer and both handshakes say the feature', async() => {
  const made = await post('/conversations/new', { workspace: 'fake-ws' });

  assert.equal(made.headers.get('x-state-features'), FEATURES, 'a write');

  const read = await fetch(`http://127.0.0.1:${ port }/conversations/pane?id=agent-1`, { headers: { 'x-state-token': TOKEN } });

  assert.equal(read.status, 200);
  assert.equal(read.headers.get('x-state-features'), FEATURES, 'a read');
  const refused = await fetch(`http://127.0.0.1:${ port }/conversations/pane?id=agent-1`);

  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get('x-state-features'), FEATURES, 'a refusal');

  for (const route of ['/stream?watch=queued', '/conversations/stream?workspace=all']) {
    const sse = await streamHeaders(route);

    assert.equal(sse.status, 200);
    assert.equal(sse.headers.get('x-state-features'), FEATURES, route);
  }

  // The chat's home is the test's own: its sessions directory is where the chat reads the conversation's flag.
  const chat = await upgrade(`/conversations/chat?id=agent-3&proj=-workspace-conversations&home=${ encodeURIComponent(path.join(w, '.home')) }&cli=claude`);

  assert.equal(chat.status, 101);
  assert.equal(chat.headers['x-state-features'], FEATURES, 'the chat handshake');
  const terminal = await upgrade('/conversations/terminal?id=agent-3&mode=claude&cols=80&rows=24', 'base64.channel.k8s.io');

  assert.equal(terminal.status, 101);
  assert.equal(terminal.headers['x-state-features'], FEATURES, 'the terminal handshake');
  const refusedUpgrade = await upgrade('/conversations/chat?id=not-an-id');

  assert.equal(refusedUpgrade.status, 400);
  assert.equal(refusedUpgrade.headers['x-state-features'], FEATURES, 'a refused upgrade');
});

test('an ended conversation\'s runtime goes with it, and stays when the end failed', async() => {
  const ended = (await post('/conversations/new', { adapter: 'acp' })).body.id;

  assert.equal(flagOf(ended), 'acp\n');
  const done = await post('/conversations/end', { id: ended });

  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(flagOf(ended), null);

  const kept = (await post('/conversations/new', { adapter: 'stream-json' })).body.id;

  write(path.join(tmp, 'fail-end'), '', 0o644);
  const failed = await post('/conversations/end', { id: kept });

  fs.rmSync(path.join(tmp, 'fail-end'));
  assert.notEqual(failed.status, 200);
  assert.equal(flagOf(kept), 'stream-json\n', 'it was not ended');
});

/** agent.ts's `sessionLine`, the page's read of one `sessions.sh list` line, as JavaScript. */
function sessionLineOfPage() {
  const source = fs.readFileSync(path.join(PKG, 'agent.ts'), 'utf8');
  const start = source.indexOf('function sessionLine(');

  assert.ok(start >= 0, 'agent.ts has sessionLine');

  return new Function(`${ stripTypeScriptTypes(source.slice(start, source.indexOf('\n}\n', start) + 2)) }\nreturn sessionLine;`)();
}

test('B-16: a title set through the API lists with no tab after it, whether or not a pane ever ran', async() => {
  const sessionLine = sessionLineOfPage();
  const fresh = await post('/conversations/new', { title: 'FAKE cold title', adapter: 'stream-json' });
  const bare = await post('/conversations/new', { title: 'FAKE bare title' });
  const ran = await post('/conversations/new', { title: 'FAKE warm title' });

  // The pane's record, whose sixth line is the CLI it ran (sessions.sh `cli_of`).
  write(path.join(w, '.panes', ran.body.id), '1\n2\n3\n4\n5\nagy\n', 0o644);
  const listed = await (await fetch(`http://127.0.0.1:${ port }/sessions`, { headers: { 'x-state-token': TOKEN } })).json();
  const lines = String(listed.text).split('\n').filter(Boolean);
  const line = (id) => lines.find((l) => l.startsWith(`${ id }\t`));

  assert.equal(line(fresh.body.id), `${ fresh.body.id }\tFAKE cold title\tclaude`, 'sessions.sh: stream-json adapter infers claude');
  assert.deepEqual(sessionLine(line(fresh.body.id)), { id: fresh.body.id, title: 'FAKE cold title', cli: 'claude' });
  assert.equal(line(bare.body.id), `${ bare.body.id }\tFAKE bare title\t`, 'sessions.sh: no CLI or adapter recorded is an empty third field');
  assert.deepEqual(sessionLine(line(bare.body.id)), { id: bare.body.id, title: 'FAKE bare title', cli: '' });
  assert.deepEqual(sessionLine(line(ran.body.id)), { id: ran.body.id, title: 'FAKE warm title', cli: 'agy' });
  assert.deepEqual(sessionLine('agent-9\tFAKE older seed'), { id: 'agent-9', title: 'FAKE older seed', cli: '' }, 'two fields');
  // Mutation: take the empty third field back into the title - "FAKE bare title\t", as the drawer's tab said.
});

test('a structured chat\'s first frame says what agents-api does even when it is an error', async() => {
  const { chatSocketQuery } = await import('../chat-socket.mjs');
  const made = await post('/conversations/new', { adapter: 'stream-json' });
  const query = chatSocketQuery({
    off: 0, soff: 0, sub: '', proj: '-workspace-conversations', home: path.join(w, '.home'), cli: 'claude', adapter: 'stream-json',
  });
  const ws = new WebSocket(`ws://127.0.0.1:${ port }/conversations/chat?id=${ made.body.id }&${ query }`, { headers: { 'x-state-token': TOKEN } });
  const first = await new Promise((resolve, reject) => {
    ws.onmessage = (event) => resolve(JSON.parse(event.data));
    ws.onerror = () => reject(new Error('the chat socket failed'));
  });

  ws.close();
  // This fixture has no adapter modules, so the structured chat can only say so.
  assert.equal(first.kind, 'error');
  assert.match(first.error, /not available in this pod/);
  assert.deepEqual(first.features, ['adapter-at-birth', 'warm']);
  // Mutation: the adapter socket's `first` never true - this frame has no features.
});
