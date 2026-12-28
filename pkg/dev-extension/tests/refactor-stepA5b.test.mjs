// Step A5b of the data-model refactor: a conversation's terminal goes from the page through dev-api
// to a PTY in agents-api (agents/docs/data-model/refactor-plan.md, step A5).
//
// Until A5b the page opened the apiserver's exec subresource into the agent pod with shell.sh's argv
// on a TTY, one WebSocket per terminal, and the kubelet left each one's tmux client running after the
// socket went. Now the page opens dev-api's `/conversations/{id}/terminal`, dev-api pipes it to
// agents-api's `/conversations/terminal` with its token, and agents-api runs the same attach command
// under a PTY of its own (seed/agent/pty-relay.py, python3's pty and a TIOCSWINSZ on the master) and
// hangs it up when the socket closes. The framing is the exec subresource's, so the page's terminal
// changed only in where it connects.
//
// The real state-api.mjs runs here over a seed laid out in a temporary directory, with the real
// relay and a shell.sh that runs a small pane reporting its pid, its size and what it was asked.
// server.mjs cannot be imported (it reads a service account token at load), so its terminal
// functions are taken out of the source and served in front of a fake agents-api, as the A4b and
// A5a tests do; the page's are taken out of conversations.ts and PodTerminal.vue.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { agentsApiSupervisor, agentsApiReason, agentsApiLacking, AGENTS_API_VERSION } from '../dev-api/agents-api.mjs';
import { convRoute } from '../dev-api/conv-route.mjs';
import {
  encodeFrame, decodeFrames, joinFrames, closeFrame, channelFrame, channelMessage, handshakeResponse, OP_TEXT, OP_BINARY, OP_CLOSE,
} from '../dev-api/ws-frame.mjs';
import {
  terminalProtocols, terminalAsk, terminalStatus, terminalRefusal, terminalRetry, terminalReason,
  TERMINAL_RETRY_MS, TERMINAL_BASE64, TERMINAL_V4, TERMINAL_NOT_YET,
} from '../terminal-socket.mjs';
import { socketAskParams, socketAskOf } from '../socket-ask.mjs';
import { UI_AGG_GROUP } from '../ui-aggregator-api/names.mjs';
import { serverPods } from './server-pods-rig.mjs';
// What /seed holds for a source file: an .mjs without its comments (scripts/seed-strip.mjs).
import { seedCopyOf } from '../../../scripts/seed-strip.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const service = read('seed/agent/state-api.mjs');
const terminalVue = read('components/PodTerminal.vue');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const TOKEN = 'f00d'.repeat(16);
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const HAS_PYTHON = (() => {
  try {
    execFileSync('python3', ['-c', 'import pty, fcntl, termios']);

    return true;
  } catch {
    return false;
  }
})();

/** One of server.mjs's top-level functions, by name, as it ships. */
function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

/** One line of server.mjs, from where `prefix` starts it. */
function lineOf(text, prefix) {
  const at = text.search(new RegExp(`^${ prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'm'));

  assert.ok(at >= 0, `${ prefix } is there`);

  return text.slice(at, text.indexOf('\n', at));
}

/** A top-level function of a browser source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}', start) + 2);
}

/** A component's method, to its closing brace. */
function methodOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n    },\n', start) + 7);
}

function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

/** A TypeScript module made of `parts`, imported: node strips the types. */
async function tsModule(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5b-'));
  const file = path.join(dir, 'rig.ts');

  fs.writeFileSync(file, parts.join('\n'));
  try {
    return await import(pathToFileURL(file).href);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(file, text, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

/** Wait for `check` to answer something truthy, asking every 25 ms, or fail saying `what`. */
async function until(check, what, ms = 5_000) {
  const end = Date.now() + ms;

  for (;;) {
    const got = await check();

    if (got) {
      return got;
    }
    if (Date.now() > end) {
      assert.fail(`waited ${ ms } ms for ${ what }`);
    }
    await sleep(25);
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}

/**
 * A terminal's socket as a client sees it: everything printed on channel 1 as text, every Status on
 * channel 3, and how it closed. `send(channel, text)` frames it as the page does.
 */
function terminalClient(url, { headers = {}, protocol = TERMINAL_BASE64 } = {}) {
  const ws = new WebSocket(url, { protocols: [protocol], headers });
  const seen = {
    ws, out: '', statuses: [], closed: null, opened: false, binary: 0,
  };

  ws.binaryType = 'arraybuffer';
  ws.onopen = () => {
    seen.opened = true;
  };
  ws.onmessage = (event) => {
    let got;

    if (typeof event.data === 'string') {
      got = channelMessage(OP_TEXT, Buffer.from(event.data, 'latin1'));
    } else {
      seen.binary++;
      got = channelMessage(OP_BINARY, Buffer.from(event.data));
    }
    if (got?.channel === 1 || got?.channel === 2) {
      seen.out += got.data.toString('utf8');
    } else if (got?.channel === 3) {
      seen.statuses.push(JSON.parse(got.data.toString('utf8')));
    }
  };
  ws.onerror = () => {};
  ws.onclose = (event) => {
    seen.closed = { code: event.code, reason: event.reason };
  };
  seen.send = (channel, text) => {
    if (protocol === TERMINAL_V4) {
      ws.send(Buffer.concat([Buffer.from([channel]), Buffer.from(text, 'utf8')]));
    } else {
      ws.send(`${ channel }${ b64(text) }`);
    }
  };
  seen.opening = new Promise((resolve) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('close', resolve);
  });

  return seen;
}

/** An upgrade asked for by hand: the status agents-api answered with, its version header and its JSON. */
function upgradeAnswer(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host:    '127.0.0.1',
      port,
      path:    p,
      headers: {
        Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13', ...headers,
      },
    });

    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ status: 101, version: res.headers['x-state-api'], protocol: res.headers['sec-websocket-protocol'] });
    });
    req.on('response', (res) => {
      let text = '';

      res.on('data', (c) => {
        text += c;
      });
      res.on('end', () => resolve({ status: res.statusCode, version: res.headers['x-state-api'], answer: text ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end();
  });
}

// ── The rules the three of them share ───────────────────────────────────────────────────────

test('terminal-socket.mjs: the protocols, the ask, the Status, the refusals and when to ask again', () => {
  assert.deepEqual(terminalProtocols('channel.k8s.io, base64.channel.k8s.io, v4.channel.k8s.io'), [TERMINAL_BASE64, TERMINAL_V4], 'in the client\'s order, only what is spoken');
  assert.deepEqual(terminalProtocols(undefined), []);

  const ask = (q) => terminalAsk(new URLSearchParams(q));

  assert.deepEqual(ask(''), { mode: 'claude', cols: 80, rows: 24 });
  assert.deepEqual(ask('mode=shell&cols=120&rows=40'), { mode: 'shell', cols: 120, rows: 40 });
  assert.deepEqual(ask('mode=start'), { bad: 'mode is one of claude, agy, shell.' }, 'a terminal never starts a pane detached');
  for (const q of ['cols=0', 'rows=1001', 'cols=12.5', 'cols=x']) {
    assert.match(ask(q).bad, /whole numbers from 1 to 1000/, q);
  }

  assert.deepEqual(terminalStatus({ ok: true }), { metadata: {}, status: 'Success' });
  assert.deepEqual(terminalStatus({ message: 'command terminated with non-zero exit code: 3', exitCode: 3 }), {
    metadata: {}, status: 'Failure', message: 'command terminated with non-zero exit code: 3', reason: 'NonZeroExitCode', details: { causes: [{ reason: 'ExitCode', message: '3' }] },
  }, 'where the exec subresource put the exit code, which pod.ts reads');

  const refused = (answer) => {
    const r = terminalRefusal(answer);

    return [r.code, r.status.details?.retryAfterSeconds || 0, r.status.message];
  };

  assert.deepEqual(refused({ status: 0, error: 'ECONNREFUSED' }), [4503, 2, 'The agent pod\'s terminal service did not answer (ECONNREFUSED); trying again.']);
  assert.deepEqual(refused({ status: 404, error: 'No such path.', lacking: true }), [4404, 5, 'The agent pod\'s service does not serve terminals yet (it is being replaced with this release\'s); trying again.']);
  assert.deepEqual(refused({ status: 401, error: 'No.' }), [4401, 2, 'The agent pod\'s terminal service did not take dev-api\'s token; trying again.']);
  assert.deepEqual(refused({ status: 503, error: 'Busy.' }), [4503, 2, 'Busy; trying again.']);
  assert.deepEqual(refused({ status: 429, error: 'There are already 40 terminals open in the agent pod.' }), [4429, 0, 'There are already 40 terminals open in the agent pod.'], 'said, and left for a person');
  assert.deepEqual(refused({ status: 400, error: 'Bad id.' }), [4400, 0, 'Bad id.']);
  assert.deepEqual(refused({ status: 501, error: 'This agent pod cannot give a terminal a PTY: it has no python3.' })[0], 4501);
  assert.equal(Buffer.byteLength(terminalRefusal({ status: 429, error: 'é'.repeat(200) }).reason), 122, 'a close reason is at most 123 bytes, cut at a character');
  assert.equal(terminalReason('short'), 'short');

  // When to ask again: a Status that says to wait, or none at all (never opened, or dropped).
  const now = 1_000_000;

  assert.deepEqual(terminalRetry({ status: null, now, attempt: 0 }), { retry: true, delayMs: 1000, said: TERMINAL_NOT_YET });
  assert.deepEqual([0, 1, 2, 3, 4].map((attempt) => terminalRetry({ now, attempt }).delayMs), [1000, 2000, 4000, 5000, 5000]);
  assert.equal(terminalRetry({ status: terminalRefusal({ status: 404, lacking: true }).status, now }).delayMs, 5000, 'no sooner than it said');
  assert.deepEqual(terminalRetry({ status: terminalStatus({ ok: true }), now }), { retry: false, delayMs: 0, said: '' }, 'the shell ended: left for a person, as an exec was');
  assert.equal(terminalRetry({ status: terminalStatus({ message: 'x', exitCode: 1 }), now }).retry, false);
  assert.equal(terminalRetry({ status: terminalRefusal({ status: 429, error: 'Too many.' }).status, now }).retry, false);
  assert.equal(terminalRetry({ since: now - TERMINAL_RETRY_MS + 1, now }).retry, true);
  assert.deepEqual(terminalRetry({ since: now - TERMINAL_RETRY_MS, now }), {
    retry: false, delayMs: 0, said: 'The terminal is not connected (dev-api may be being replaced). Gave up after 2 minutes: reconnect to try again.',
  }, 'two minutes from the first refusal, and it says so');
});

test('ws-frame.mjs: a subprotocol named back in the 101, and a channel message in either framing', () => {
  const sha1 = (s) => crypto.createHash('sha1').update(s).digest('base64');

  assert.equal(handshakeResponse('k', sha1), handshakeResponse('k', sha1, {}), 'the old shape when nothing is added');
  assert.match(handshakeResponse('k', sha1, { 'Sec-WebSocket-Protocol': TERMINAL_BASE64, 'X-Empty': '' }), /\r\nSec-WebSocket-Protocol: base64\.channel\.k8s\.io\r\n\r\n$/);
  assert.doesNotMatch(handshakeResponse('k', sha1, { 'X-Empty': '' }), /X-Empty/, 'an empty value is left out');

  for (const binary of [false, true]) {
    const { frames } = decodeFrames(channelFrame(binary, 1, Buffer.from([0, 0xff, 0x1b, 0x41])));

    assert.equal(frames[0].opcode, binary ? OP_BINARY : OP_TEXT);
    assert.deepEqual(channelMessage(frames[0].opcode, frames[0].payload), { channel: 1, data: Buffer.from([0, 0xff, 0x1b, 0x41]) });
  }
  assert.equal(channelFrame(false, 0, 'x').subarray(2).toString(), `0${ b64('x') }`, 'the page\'s: a digit and base64');
  assert.equal(channelMessage(OP_TEXT, Buffer.from('hello')), null, 'not a channel message');
});

// ── agents-api: the endpoint, over a real WebSocket, against a real PTY ─────────────────────

let tmp;
let seed;
let port;
let agents;

/** A pane that says what it is: its pid, its size, its TERM and argv, then echoes lines, or exits with `exit<n>`. */
const PANE = [
  'import os, sys, signal, fcntl, termios, struct',
  'def size():',
  '    r, c, _, _ = struct.unpack("HHHH", fcntl.ioctl(0, termios.TIOCGWINSZ, b"\\0" * 8))',
  '    return "%dx%d" % (c, r)',
  'signal.signal(signal.SIGWINCH, lambda *a: print("SIZE", size(), flush=True))',
  'print("PID", os.getpid(), "SIZE", size(), "TERM", os.environ.get("TERM", "-"), "LEAK", os.environ.get("STATE_API_SEED", "-"), "ARGS", " ".join(sys.argv[1:]), flush=True)',
  'for line in sys.stdin:',
  '    line = line.strip()',
  '    if line.startswith("exit"):',
  '        sys.exit(int(line[4:] or 0))',
  '    print("GOT", line, flush=True)',
].join('\n');

/** state-api.mjs, as the supervisor runs it, over the seed laid out above. */
async function startAgents(env = {}) {
  const p = await new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port: free } = s.address();

      s.close(() => resolve(free));
    });
  });
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...process.env,
      STATE_API_PORT:         String(p),
      STATE_API_SEED:         seed,
      STATE_API_TOKEN_FILE:   path.join(tmp, 'token'),
      STATE_API_AGENT_ROOT:   path.join(tmp, 'workspace'),
      STATE_API_WORKSPACES:   path.join(tmp, 'workspaces'),
      STATE_API_PROC:         path.join(tmp, 'proc'),
      STATE_API_TERMINAL_MAX: '2',
      ...env,
    },
    stdio: 'ignore',
  });

  await until(() => fetch(`http://127.0.0.1:${ p }/served`).then((r) => r.ok, () => false), 'agents-api to listen');

  return { port: p, child };
}

const terminalUrl = (p, q) => `ws://127.0.0.1:${ p }/conversations/terminal?${ q }`;
const served = async(p = port) => (await (await fetch(`http://127.0.0.1:${ p }/served`)).json());

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'step-a5b-api-'));
  seed = path.join(tmp, 'seed');
  fs.mkdirSync(seed, { recursive: true });
  fs.mkdirSync(path.join(tmp, 'workspace', 'sessions'), { recursive: true });
  fs.copyFileSync(path.join(PKG, 'seed/agent/state-api.mjs'), path.join(seed, 'state-api.mjs'));
  fs.copyFileSync(path.join(PKG, 'seed/agent/pty-relay.py'), path.join(seed, 'pty-relay.py'));
  // What the seed carries beside it (gen-seed.mjs's SHARED), ws-frame.mjs and terminal-socket.mjs among them since A5b.
  for (const shared of ['agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs', 'agent-reads.mjs', 'chat-read.mjs', 'pane-fork.mjs', 'pane-send.mjs', 'terminal-socket.mjs', 'dev-api/ws-frame.mjs']) {
    fs.copyFileSync(path.join(PKG, shared), path.join(seed, path.basename(shared)));
  }
  writeFile(path.join(seed, 'pane.py'), PANE);
  // shell.sh, which runs the pane above with what it was given.
  writeFile(path.join(seed, 'shell.sh'), '#!/bin/sh\nexec python3 -I -S "$(dirname "$0")/pane.py" "$@"\n', 0o755);
  writeFile(path.join(tmp, 'token'), TOKEN, 0o600);
  agents = await startAgents();
  port = agents.port;
});

after(() => {
  agents?.child.kill('SIGKILL');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('agents-api: a workspace conversation\'s pane under a PTY - a typed byte echoed, a resize applied, and the closed socket ends it', { skip: !HAS_PYTHON && 'no python3 here' }, async() => {
  const term = terminalClient(terminalUrl(port, 'id=p-ws-1&mode=claude&cols=100&rows=30'), { headers: { 'x-state-token': TOKEN } });

  await term.opening;
  assert.equal(term.ws.protocol, TERMINAL_BASE64, 'the protocol it asked for, named back');
  const said = await until(() => /PID (\d+) SIZE (\S+) TERM (\S+) LEAK (\S+) ARGS (.*)\r\n/.exec(term.out), 'the pane to say what it is');
  const pid = Number(said[1]);

  assert.equal(said[2], '100x30', 'drawn at the size asked for from the first frame');
  assert.equal(said[3], 'xterm-256color');
  assert.equal(said[4], '-', 'agents-api\'s own settings are not the pane\'s');
  assert.equal(said[5], 'p-ws-1 /workspaces/ws/dashboard /workspace/.home claude /workspaces/ws/bin/dev-shell', 'the argv the page exec\'d, derived from the id');
  assert.equal((await served()).terminals.open, 1);

  // A typed byte, echoed by the terminal as it would be on the exec's TTY.
  const before = term.out.length;
  const typedAt = process.hrtime.bigint();

  term.send(0, 'x');
  await until(() => term.out.slice(before).includes('x'), 'the echo');
  const echoMs = Number(process.hrtime.bigint() - typedAt) / 1e6;

  assert.ok(echoMs < 1000, `echoed in ${ echoMs } ms`);
  term.send(0, '\r');
  await until(() => term.out.includes('GOT x'), 'the line');

  // A resize, as the exec subresource took one: SIGWINCH and the new size.
  term.send(4, JSON.stringify({ Width: 132, Height: 43 }));
  await until(() => term.out.includes('SIZE 132x43'), 'the resize');
  term.send(4, JSON.stringify({ Width: 0, Height: 43 }));
  term.send(4, 'not json');
  term.send(0, 'y\r');
  await until(() => term.out.includes('GOT y'), 'a bad resize is ignored, and the terminal goes on');

  // The socket closed: the pane is hung up on, not left running as an exec's was.
  assert.ok(alive(pid));
  term.ws.close();
  await until(() => !alive(pid), 'the pane to be gone', 5_000);
  await until(async() => (await served()).terminals.open === 0, 'the terminal to be let go');
  assert.equal((await served()).served['WS /conversations/terminal'] >= 1, true, 'counted');
});

test('agents-api: the drawer\'s conversation in its shared directory, in the binary framing, and its exit said as the exec said it', { skip: !HAS_PYTHON && 'no python3 here' }, async() => {
  const term = terminalClient(terminalUrl(port, 'id=agent_pr-9-3&mode=shell'), { headers: { 'x-state-token': TOKEN }, protocol: TERMINAL_V4 });

  await term.opening;
  assert.equal(term.ws.protocol, TERMINAL_V4);
  const said = await until(() => /SIZE (\S+) .* ARGS (.*)\r\n/.exec(term.out), 'the pane');

  assert.equal(said[1], '80x24', 'no size asked for: 80x24');
  assert.equal(said[2], 'agent_pr-9-3 /workspace/conversations /workspace/.home shell', 'no tunnel for the drawer\'s');
  assert.ok(term.binary > 0, 'binary frames for the binary protocol');
  term.send(0, 'exit3\r');
  await until(() => term.closed, 'the socket to close');
  assert.deepEqual(term.statuses, [terminalStatus({ message: 'command terminated with non-zero exit code: 3', exitCode: 3 })]);
  assert.equal(term.closed.code, 1000, 'the command ended: a normal close, the Status says how');

  const ok = terminalClient(terminalUrl(port, 'id=agent-4'), { headers: { 'x-state-token': TOKEN } });

  await until(() => ok.out.includes('ARGS'), 'the pane');
  ok.send(0, 'exit0\r');
  await until(() => ok.closed, 'the socket to close');
  assert.deepEqual(ok.statuses, [{ metadata: {}, status: 'Success' }]);
});

test('agents-api: what it refuses, each with the status dev-api maps and this version on it', { skip: !HAS_PYTHON && 'no python3 here' }, async() => {
  const auth = { 'x-state-token': TOKEN };
  const refused = async(p, headers = auth) => {
    const r = await upgradeAnswer(port, p, headers);

    return [r.status, r.version, r.answer?.error];
  };

  assert.deepEqual(await refused('/conversations/terminals?id=agent-1'), [404, '3', 'No such path.'], 'any other path asked as an upgrade: the 404 dev-api reads as a route this lacks');
  assert.deepEqual(await refused('/conversations/terminal?id=agent-1', {}), [401, '3', 'No.'], 'no token');
  assert.deepEqual(await refused('/conversations/terminal?id=agent-1', { 'x-state-token': 'nope' }), [401, '3', 'No.']);
  assert.deepEqual(await refused('/conversations/terminal?id=../x'), [400, '3', 'Bad id.']);
  assert.deepEqual(await refused('/conversations/terminal?id=agent-1&mode=start'), [400, '3', 'mode is one of claude, agy, shell.']);
  assert.deepEqual(await refused('/conversations/terminal?id=agent-1&cols=5000'), [400, '3', 'cols and rows are whole numbers from 1 to 1000.']);

  // Bounded: two here (STATE_API_TERMINAL_MAX), and the third told why.
  const open = [terminalClient(terminalUrl(port, 'id=agent-5'), { headers: auth }), terminalClient(terminalUrl(port, 'id=agent-6'), { headers: auth })];

  await Promise.all(open.map((t) => until(() => t.out.includes('ARGS'), 'a pane')));
  assert.deepEqual(await refused('/conversations/terminal?id=agent-7'), [429, '3', 'There are already 2 terminals open in the agent pod, the most it holds: close one and reconnect.']);
  assert.deepEqual((await served()).terminals, { open: 2, max: 2 });
  for (const t of open) {
    t.ws.close();
  }
  await until(async() => (await served()).terminals.open === 0, 'both let go');
  assert.equal((await upgradeAnswer(port, '/conversations/terminal?id=agent-7', auth)).status, 101, 'room again');
  await until(async() => (await served()).terminals.open === 0, 'that one let go');

  // A pod with no python3 says so rather than half working.
  const bare = await startAgents({ PATH: path.dirname(process.execPath) === '/usr/bin' ? '/nonexistent' : path.dirname(process.execPath) });

  try {
    const r = await upgradeAnswer(bare.port, '/conversations/terminal?id=agent-1', auth);

    assert.deepEqual([r.status, r.answer.error], [501, 'This agent pod cannot give a terminal a PTY: there is no python3 on its PATH.']);
  } finally {
    bare.child.kill('SIGKILL');
  }
});

test('agents-api: a restart tells each open terminal to come back, and hangs its pane up', { skip: !HAS_PYTHON && 'no python3 here' }, async() => {
  const own = await startAgents();
  const term = terminalClient(terminalUrl(own.port, 'id=p-ws-8'), { headers: { 'x-state-token': TOKEN } });
  const pid = Number((await until(() => /PID (\d+)/.exec(term.out), 'the pane'))[1]);

  own.child.kill('SIGTERM');
  await until(() => term.closed, 'the socket to close');
  assert.equal(term.closed.code, 1012, 'service restart');
  assert.equal(term.statuses.length, 1);
  assert.equal(term.statuses[0].details.retryAfterSeconds, 1, 'a Status that says to ask again');
  assert.equal(terminalRetry({ status: term.statuses[0] }).retry, true, 'which the page does');
  await until(() => !alive(pid), 'the pane to be hung up on');
});

// ── dev-api: the pass-through, against a fake agents-api ────────────────────────────────────

/**
 * agents-api as dev-api meets it: `answer` decides each upgrade - 'echo' accepts and answers channel 0
 * with what it got in capitals, 'old' is an agents-api from before the route (no upgrade listener: the
 * request handler's 404), or `{ status, error }` a refusal - and every upgrade it was asked for, and
 * every frame that reached it, is recorded raw.
 */
async function fakeAgents(t, answer) {
  const fake = {
    answer, asked: [], frames: [], masked: [], ended: false, sockets: [],
  };
  const sha1 = (s) => crypto.createHash('sha1').update(s).digest('base64');
  const s = http.createServer((req, res) => {
    res.writeHead(404, { 'content-type': 'application/json', 'x-state-api': String(AGENTS_API_VERSION) });
    res.end(JSON.stringify({ version: AGENTS_API_VERSION, error: 'No such path.' }));
  });
  const upgrade = (req, socket) => {
    fake.asked.push({ url: req.url, token: req.headers['x-state-token'] || '', protocol: req.headers['sec-websocket-protocol'] || '' });
    if (fake.answer === 'echo' && req.headers['x-state-token'] !== TOKEN) {
      const text = JSON.stringify({ version: AGENTS_API_VERSION, ok: false, error: 'No.' });

      socket.end(`HTTP/1.1 401 Unauthorized\r\nx-state-api: ${ AGENTS_API_VERSION }\r\ncontent-length: ${ text.length }\r\n\r\n${ text }`);

      return;
    }
    if (fake.answer !== 'echo') {
      const text = JSON.stringify({ version: AGENTS_API_VERSION, ok: false, error: fake.answer.error });

      socket.end(`HTTP/1.1 ${ fake.answer.status } X\r\nx-state-api: ${ AGENTS_API_VERSION }\r\ncontent-type: application/json\r\ncontent-length: ${ Buffer.byteLength(text) }\r\n\r\n${ text }`);

      return;
    }
    fake.sockets.push(socket);
    socket.write(handshakeResponse(req.headers['sec-websocket-key'], sha1, { 'Sec-WebSocket-Protocol': terminalProtocols(req.headers['sec-websocket-protocol'])[0], 'X-State-Api': '3' }));
    let held = Buffer.alloc(0);
    const joining = { opcode: 0, parts: [] };

    socket.on('data', (chunk) => {
      // The mask bit of a frame as it arrived: dev-api passes the page's frames on as they are.
      if (!held.length && chunk.length > 1) {
        fake.masked.push((chunk[1] & 0x80) !== 0);
      }
      held = Buffer.concat([held, chunk]);
      const decoded = decodeFrames(held);

      held = decoded.rest;
      const { messages, control } = joinFrames(decoded.frames, joining);

      for (const message of messages) {
        const got = channelMessage(message.opcode, message.payload);

        fake.frames.push(got);
        if (got.channel === 0) {
          socket.write(channelFrame(false, 1, got.data.toString('utf8').toUpperCase()));
        }
      }
      for (const frame of control) {
        if (frame.opcode === OP_CLOSE) {
          fake.frames.push({ close: frame.payload.readUInt16BE(0) });
          socket.end(closeFrame(1000));
        }
      }
    });
    socket.on('end', () => {
      fake.ended = true;
    });
    socket.on('error', () => {});
  };

  if (answer !== 'old') {
    s.on('upgrade', upgrade);
  }
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  fake.port = s.address().port;
  fake.url = `http://127.0.0.1:${ fake.port }`;
  fake.becomes = (next) => {
    fake.answer = next;
    if (next !== 'old' && !s.listenerCount('upgrade')) {
      s.on('upgrade', upgrade);
    }
  };
  t.after(() => {
    for (const socket of fake.sockets) {
      socket.destroy();
    }
    s.closeAllConnections?.();
    s.close();
  });

  return fake;
}

/**
 * dev-api's terminal functions as they ship, behind a front server that dispatches upgrades with
 * server.mjs's own pattern, over a supervised client of `url`. `execs` is what the supervisor ran in
 * the agent pod; `onExec` is a test's hook into that (a replacement that picks up the new seed).
 */
async function devApiRig(t, { url, token = TOKEN, onExec = () => {} }) {
  const execs = [];
  const client = agentsApiSupervisor({
    url,
    fetch: () => Promise.reject(new Error('the terminal never fetches')),
    exec:  async(verb) => {
      execs.push(verb);
      onExec(verb);

      return { out: `token ${ TOKEN }` };
    },
    dial: (options) => net.connect(options),
    log:  () => {},
  });

  client.held.token = token;
  // Since multi-user P3.4 a terminal goes to its caller's own pod: nobody here has one, so the adopted pod's.
  const pods = serverPods({ client });
  const code = [
    lineOf(server, 'const terminalsOpen ='), lineOf(server, 'const terminalTally ='), pods.code,
    ...['terminalAccept', 'serveTerminal', 'refuseTerminal', 'socketKey', 'refuseSocket', 'passSocket'].map(slice),
  ].join('\n');
  const made = built({
    ...pods.stubs, terminalProtocols, terminalAsk, terminalRefusal, TERMINAL_V4, handshakeResponse, channelFrame, closeFrame, agentsApiReason, agentsApiLacking, crypto, socketAskParams,
  }, code, ['serveTerminal', 'terminalsOpen', 'terminalTally']);
  const pattern = convRoute(/const wantsTerminal = convRoute\('([^']*)'\)\.exec\(url\.pathname\);/.exec(server)[1]);
  const front = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });

  front.on('upgrade', (req, socket, head) => {
    const at = new URL(req.url, 'http://dev-api');
    const wants = pattern.exec(at.pathname);

    if (wants) {
      made.serveTerminal(req, socket, head, wants[1], at).catch(() => socket.destroy());
    } else {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    }
  });
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    front.closeAllConnections?.();
    front.close();
  });

  return {
    ...made, execs, client, url: (p) => `ws://127.0.0.1:${ front.address().port }${ p }`,
  };
}

test('dev-api: frames both ways as they are, the page\'s still masked, the token and the size added on the way', async(t) => {
  const fake = await fakeAgents(t, 'echo');
  const rig = await devApiRig(t, { url: fake.url });
  const page = terminalClient(rig.url('/conversations/p-ws-1/terminal?mode=agy&cols=90&rows=20&sockId=7'));

  await page.opening;
  assert.equal(page.ws.protocol, TERMINAL_BASE64, 'agents-api\'s choice, named back to the page');
  assert.deepEqual(fake.asked, [{ url: '/conversations/terminal?id=p-ws-1&mode=agy&cols=90&rows=20', token: TOKEN, protocol: TERMINAL_BASE64 }], 'only what agents-api takes, and the token');
  page.send(0, 'hi there');
  await until(() => page.out === 'HI THERE', 'the answer');
  page.send(4, '{"Width":100,"Height":30}');
  await until(() => fake.frames.length === 2, 'the resize');
  assert.deepEqual(fake.frames, [{ channel: 0, data: Buffer.from('hi there') }, { channel: 4, data: Buffer.from('{"Width":100,"Height":30}') }]);
  assert.ok(fake.masked.length >= 2 && fake.masked.every(Boolean), 'the page\'s frames arrive masked: passed on, not decoded and made again');
  assert.equal(rig.terminalsOpen.size, 1);
  assert.equal(rig.terminalTally.opened, 1);
  assert.deepEqual(rig.execs, []);

  // The page closes: agents-api hears the close and its socket ends.
  page.ws.close(1000);
  await until(() => fake.ended, 'agents-api\'s side to end');
  assert.deepEqual(fake.frames.at(-1), { close: 1000 });
  await until(() => rig.terminalsOpen.size === 0, 'the pair let go');
});

test('dev-api: agents-api closing ends the page\'s socket, with what it said', async(t) => {
  const fake = await fakeAgents(t, 'echo');
  const rig = await devApiRig(t, { url: fake.url });
  const page = terminalClient(rig.url('/conversations/agent-2/terminal'));

  await page.opening;
  await until(() => fake.sockets.length === 1, 'agents-api\'s socket');
  fake.sockets[0].write(channelFrame(false, 3, JSON.stringify(terminalStatus({ ok: true }))));
  fake.sockets[0].end(closeFrame(1000, 'ended'));
  await until(() => page.closed, 'the page\'s socket to close');
  assert.deepEqual(page.closed, { code: 1000, reason: 'ended' });
  assert.deepEqual(page.statuses, [{ metadata: {}, status: 'Success' }]);
  await until(() => rig.terminalsOpen.size === 0, 'the pair let go');
});

test('dev-api: a refusal is the page\'s socket opened, a Status on channel 3 and a close code it can show', async(t) => {
  const fake = await fakeAgents(t, { status: 429, error: 'There are already 40 terminals open in the agent pod, the most it holds: close one and reconnect.' });
  const rig = await devApiRig(t, { url: fake.url });
  const page = terminalClient(rig.url('/conversations/p-ws-1/terminal'));

  await until(() => page.closed, 'the refusal');
  assert.equal(page.opened, true, 'opened, so the page can be told why');
  assert.deepEqual(page.closed, { code: 4429, reason: 'There are already 40 terminals open in the agent pod, the most it holds: close one and reconnect.' });
  assert.equal(page.statuses[0].status, 'Failure');
  assert.equal(page.statuses[0].message, page.closed.reason);
  assert.equal(terminalRetry({ status: page.statuses[0] }).retry, false, 'left for a person');
  assert.deepEqual(rig.execs, [], 'a refusal of the service\'s own is not a service to replace');
  assert.equal(rig.terminalTally.refused, 1);

  // Asked badly: refused here, and agents-api is not asked at all.
  const bad = terminalClient(rig.url('/conversations/p-ws-1/terminal?mode=start'), { protocol: TERMINAL_V4 });

  await until(() => bad.closed, 'the refusal');
  assert.equal(bad.closed.code, 4400);
  assert.equal(bad.binary, 1, 'the Status in the page\'s own framing');
  assert.equal(fake.asked.length, 1);
});

test('rollout: an agents-api from before the route is replaced once, and the terminal goes through the new one', async(t) => {
  const fake = await fakeAgents(t, 'old');
  const rig = await devApiRig(t, { url: fake.url, onExec: (verb) => verb === 'restart' && fake.becomes('echo') });
  const page = terminalClient(rig.url('/conversations/p-ws-1/terminal'));

  await page.opening;
  assert.deepEqual(rig.execs, ['restart'], 'the 404 of this version: replaced once');
  page.send(0, 'ok');
  await until(() => page.out === 'OK', 'the terminal, through the replacement');
  page.ws.close();
});

test('rollout: one the replacement did not mend is a close the page waits out, and nothing is exec\'d instead', async(t) => {
  const fake = await fakeAgents(t, 'old');
  const rig = await devApiRig(t, { url: fake.url });
  const first = terminalClient(rig.url('/conversations/p-ws-1/terminal'));

  await until(() => first.closed, 'the refusal');
  assert.equal(first.closed.code, 4404);
  assert.equal(first.statuses[0].details.retryAfterSeconds, 5);
  assert.match(first.statuses[0].message, /does not serve terminals yet/);
  assert.equal(terminalRetry({ status: first.statuses[0] }).retry, true, 'which the page asks for again');
  assert.deepEqual(rig.execs, ['restart'], 'replaced once');

  // Asked again within the supervisor's backoff: no second replacement, the same answer.
  const second = terminalClient(rig.url('/conversations/p-ws-1/terminal'));

  await until(() => second.closed, 'the refusal');
  assert.equal(second.closed.code, 4404);
  assert.deepEqual(rig.execs, ['restart'], 'not replaced again inside the backoff');

  // Nothing listening: started once, then the 4503 that says it will come back.
  const gone = await new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port: free } = s.address();

      s.close(() => resolve(free));
    });
  });
  const down = await devApiRig(t, { url: `http://127.0.0.1:${ gone }` });
  const third = terminalClient(down.url('/conversations/agent-1/terminal'));

  await until(() => third.closed, 'the refusal');
  assert.equal(third.closed.code, 4503);
  assert.match(third.statuses[0].message, /did not answer \(ECONNREFUSED\); trying again\.$/);
  assert.deepEqual(down.execs, ['start']);
});

test('dev-api: without the token yet, it learns it once and the terminal goes through', async(t) => {
  const fake = await fakeAgents(t, 'echo');
  const rig = await devApiRig(t, { url: fake.url, token: '' });
  const page = terminalClient(rig.url('/conversations/agent-1/terminal'));

  await page.opening;
  page.send(0, 'a');
  await until(() => page.out === 'A', 'the terminal');
  assert.deepEqual(rig.execs, ['start'], 'the 401 is the lease holder\'s start, which says the token');
  assert.deepEqual(fake.asked.map((a) => a.token), ['', TOKEN]);
  page.ws.close();
});

test('dev-api: the route, documented, and a plain GET of it says it is a websocket', () => {
  // Since A5c's fix the ask may be the path's last segment (socket-ask.mjs, refactor-stepA5c.test.mjs).
  assert.match(server, /const wantsTerminal = convRoute\('\/terminal\(\?:\/\(\[A-Za-z0-9_-\]\+\)\)\?'\)\.exec\(url\.pathname\);/);
  assert.match(server, /\} else if \(wantsTerminal\) \{\n\s+serveTerminal\(req, socket, head, wantsTerminal\[1\], url, wantsTerminal\[2\]\)/);
  assert.match(read('dev-api/openapi.mjs'), /'\/conversations\/\{id\}\/terminal': \{[\s\S]*?operationId: 'openConversationTerminal'/);
  assert.match(server, /\['GET', convRoute\('\/terminal\(\?:\/\[A-Za-z0-9_-\]\+\)\?'\), async\(\) => \{\n\s+throw failure\(426, /);
  // Bytes, not frames: piped, and no exec into the agent pod for any of it.
  assert.match(slice('passSocket'), /socket\.pipe\(upstream\);\n\s+upstream\.pipe\(socket\);/);
  for (const name of ['serveTerminal', 'refuseTerminal', 'refuseSocket', 'passSocket']) {
    assert.doesNotMatch(slice(name), /podExec|inAgent\(|decodeFrames|encodeFrame\(/, name);
  }
  assert.match(slice('socketKey'), /socket\.setNoDelay\(true\);/);
  assert.match(slice('passSocket'), /upstream\.setNoDelay\(true\);/);
  // The socket counted with everything else dev-api calls, and the terminals in /system/agents-api.
  // Since A5c dial is told which kind of socket it opens; a terminal's is still `ws:agents-api terminal`.
  assert.match(server, /dial: {3}\(options, kind = 'terminal'\) => \{\n\s+outboundCalls\.count\(`ws:agents-api \$\{ kind \}`\);/);
  assert.match(slice('agentsApiStatus'), /terminals: \{ open: terminalsOpen\.size, \.\.\.terminalTally \}/);
});

// ── The page ────────────────────────────────────────────────────────────────────────────────

test('the page: a conversation\'s terminal URL is dev-api\'s route, with the mode and the size, through the aggregator or the service proxy', async() => {
  const source = read('conversations.ts');
  const mod = await tsModule([
    `import { isConversationId } from '${ pathToFileURL(path.join(PKG, 'conversation-id.mjs')).href }';`,
    `import { socketAskSegment } from '${ pathToFileURL(path.join(PKG, 'socket-ask.mjs')).href }';`,
    `import { uiAggStreamUrl } from '${ pathToFileURL(path.join(PKG, 'ui-aggregator-stream.mjs')).href }';`,
    'const window = { location: { origin: \'https://rancher.example\' } };',
    'const clusterBase = (cluster: string) => `/k8s/clusters/${ cluster }`;',
    // dev-api's base URL as api.ts ships it since step 21 (DEV_API), which conversations.ts imports.
    lineOf(read('api.ts'), 'const PROXIED_API ='),
    "const DEV_SYSTEM_NAMESPACE = 'dev-system';",
    fnOf(read('api.ts'), 'export function devApiOn('),
    lineOf(read('api.ts'), 'export const DEV_API =').replace('DEFAULT_CLUSTER', "'local'"),
    `export ${ fnOf(source, 'function conversationPath(') }`,
    fnOf(source, 'export function conversationTerminalUrl('),
    fnOf(source, 'function socketPath('),
  ]);
  const base = 'wss://rancher.example/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
  // Since step C5 the default road is ui-aggregator-api's, with dev-api's route after its base.
  const aggregator = `wss://rancher.example/k8s/clusters/local/apis/${ UI_AGG_GROUP }/v1alpha1/namespaces/dev-system/streams/terminal/proxy`;
  // The mode and the size in the path's last segment, since an upgrade's query never reaches dev-api.
  const ask = (url) => {
    const [, at, segment] = /^(.*\/terminal)\/([A-Za-z0-9_-]+)$/.exec(url);

    return [at, Object.fromEntries(socketAskOf(segment))];
  };

  assert.deepEqual(ask(mod.conversationTerminalUrl('p-ws-1', 'claude', { cols: 120.6, rows: 40 }, 'dev-api')), [`${ base }/conversations/p-ws-1/terminal`, { mode: 'claude', cols: '120', rows: '40' }]);
  assert.deepEqual(ask(mod.conversationTerminalUrl('agent_pr-9-3', 'shell', {}, 'dev-api')), [`${ base }/conversations/agent_pr-9-3/terminal`, { mode: 'shell' }], 'no size until there is one');
  assert.deepEqual(ask(mod.conversationTerminalUrl('p-ws-1', 'claude', { cols: 120.6, rows: 40 })), [`${ aggregator }/conversations/p-ws-1/terminal`, { mode: 'claude', cols: '120', rows: '40' }]);
  assert.doesNotMatch(mod.conversationTerminalUrl('p-ws-1', 'shell'), /\?/, 'and no query');
  assert.throws(() => mod.conversationTerminalUrl('../x'), /is not a conversation id/);
  // What scratchpad/mob/typing.mjs looks for in a terminal socket's URL.
  assert.match(mod.conversationTerminalUrl('p-ws-1'), /\/terminal|\/pty|shell/);
});

/** PodTerminal's own methods, over stubs for what they close over. */
async function terminalMethods(names, stubs = {}) {
  const { kubectlPrefix } = await tsModule([`export ${ fnOf(read('pod.ts'), 'function kubectlPrefix(') }`]);
  const { isConversationId } = await import(pathToFileURL(path.join(PKG, 'conversation-id.mjs')).href);
  const all = {
    sessionCommand: (id, mode) => ['/bin/sh', '/seed/shell.sh', id, '/workspace/conversations', '/workspace/.home', mode],
    kubectlPrefix,
    isConversationId,
    AGENT_NS:       'dev-agents',
    terminalRetry,
    ...stubs,
  };
  const keys = Object.keys(all);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `return { ${ names.map((n) => methodOf(terminalVue, `    ${ n }(`)).join('\n') } };`)(...keys.map((k) => all[k]));
}

test('the page: which terminals go through dev-api, and which are still the exec subresource', async() => {
  const methods = await terminalMethods(['agentConversation', 'terminalTarget']);
  const pane = (over) => methods.terminalTarget.call({
    ...methods, command: null, session: 'agent-4', runs: 'claude', findPod: null, namespace: 'dev-agents', ...over,
  });

  assert.deepEqual(pane({}), { id: 'agent-4', mode: 'claude' }, 'the drawer\'s');
  assert.deepEqual(pane({ runs: 'shell' }), { id: 'agent-4', mode: 'shell' }, 'the Terminal tab\'s');
  assert.deepEqual(pane({ command: ['/bin/sh', '/seed/shell.sh', 'p-ws-3', '/workspaces/ws/dashboard', '/workspace/.home', 'agy', '/workspaces/ws/bin/dev-shell'] }), { id: 'p-ws-3', mode: 'agy' }, 'a workspace\'s (paneCommand)');
  assert.equal(pane({ command: ['kubectl', 'exec', '-it', '-n', 'dev-ws', 'ws-0', '--', 'bash'] }), null, 'a kubectl exec into another pod');
  assert.equal(pane({ findPod: async() => 'x' }), null, 'a pod the host finds itself');
  assert.equal(pane({ namespace: 'dev-ws' }), null, 'another namespace');
  assert.equal(pane({ command: ['bash', '-l'] }), null, 'a command that is not a conversation\'s pane: agents-api runs nothing a caller names');

  // connect points at one or the other, and nothing after the URL differs.
  const connect = methodOf(terminalVue, '    connect(pod) {');

  assert.match(connect, /const target = this\.terminalTarget\(\);\n\s+const road = this\.road;\n\s+const because = this\.roadWhy;\n\s+const url = target\?\.url \? target\.url\(this\.terminalSize\(\), road\) : target \? conversationTerminalUrl\(target\.id, target\.mode, this\.terminalSize\(\), road\) : this\.podExecUrl\(pod\);\n\s+const socket = new Socket\(url, false, 0, 'base64\.channel\.k8s\.io'\);/);
  assert.doesNotMatch(connect, /execUrl\(/);
  assert.equal([...terminalVue.matchAll(/\bexecUrl\(/g)].length, 1, 'one exec URL in the component');
  assert.match(methodOf(terminalVue, '    podExecUrl(pod) {'), /return execUrl\(pod, argv, true, this\.container, this\.namespace\);/);
});

test('the page: a terminal that is not there yet is asked for again for two minutes, and one that ended is left for a person', async() => {
  const timers = [];
  const doc = { hidden: false };
  const methods = await terminalMethods(['afterTerminalClose'], {
    document:     doc,
    setTimeout:   (fn, ms) => timers.push(ms),
    clearTimeout: () => {},
  });
  const pane = (over = {}) => ({
    unmounted: false, heard: null, retrySince: 0, retries: 0, notice: '', error: '', state: 'closed', retryTimer: null, ...over,
  });
  const close = (p) => {
    methods.afterTerminalClose.call(p);

    return p;
  };

  // Never opened, or dropped with nothing said: asked again, with a notice, from a spell that starts now.
  let p = close(pane());

  assert.deepEqual([p.state, p.notice, p.retries, timers.at(-1)], ['connecting', TERMINAL_NOT_YET, 1, 1000]);
  assert.ok(p.retrySince > 0);
  p = close(p);
  assert.deepEqual([p.retries, timers.at(-1)], [2, 2000], 'backing off');

  // A refusal that says to wait: its words, and no sooner than it said.
  p = close(pane({ heard: terminalRefusal({ status: 404, lacking: true }).status }));
  assert.equal(timers.at(-1), 5000);
  assert.match(p.notice, /does not serve terminals yet/);

  // Two minutes on, it stops and says so; the Reconnect button is what is left.
  p = close(pane({ retrySince: Date.now() - TERMINAL_RETRY_MS - 1, retries: 20 }));
  assert.deepEqual([p.state, p.notice, p.retrySince], ['closed', '', 0]);
  assert.match(p.error, /Gave up after 2 minutes: reconnect to try again\.$/);

  // The shell ended, or a refusal waiting will not mend: closed, as an exec's end was.
  const asked = timers.length;

  for (const heard of [terminalStatus({ ok: true }), terminalStatus({ message: 'command terminated with non-zero exit code: 1', exitCode: 1 }), terminalRefusal({ status: 429, error: 'Too many.' }).status]) {
    p = close(pane({ heard }));
    assert.equal(p.state, 'closed');
  }
  assert.equal(timers.length, asked, 'nothing asked again');

  // A tab nobody is looking at waits for somebody to come back to it, as before.
  doc.hidden = true;
  p = close(pane());
  assert.deepEqual([p.state, timers.length], ['closed', asked]);
  doc.hidden = false;
  assert.equal(close(pane({ unmounted: true })).state, 'closed', 'and a pane that has gone asks for nothing');

  // A close from here is not one to answer; a person's reconnect starts a fresh spell.
  // Since C5 a socket through the aggregator that never opened asks why first (refactor-stepC5.test.mjs).
  assert.match(methodOf(terminalVue, '    connect(pod) {'), /if \(socket\.devLeaving\) \{\n\s+return;\n\s+\}\n\s+this\.state = 'closed';\n\s+if \(target\) \{\n\s+if \(!opened && road === 'ui-aggregator-api'\) \{\n\s+this\.afterAggregatorRefused\(socket, url, pod\);\n\s+\} else \{\n\s+this\.afterTerminalClose\(\);/);
  const reconnect = methodOf(terminalVue, '    async reconnect() {');

  assert.match(reconnect, /if \(!this\.retrying\) \{\n\s+this\.retrySince = 0;\n\s+this\.retries = 0;\n\s+this\.notice = '';\n\s+this\.gaveUp = false;\n\s+\}/);
  assert.match(reconnect, /leaving\.devLeaving = true;\n\s+\}\n\s+await leaving\?\.disconnect\(\);/);
  assert.match(terminalVue, /<UiText[\s\S]{0,80}>[\s\n]*\{\{ error \|\| notice \|\| statusText \}\}[\s\n]*<\/UiText>/);
  // The resize on connect and on every fit is what it was: channel 4, the grid as JSON.
  assert.match(methodOf(terminalVue, '    sendResize() {'), /this\.send\(RESIZE \+ base64Encode\(JSON\.stringify\(\{ Width: Math\.floor\(cols\), Height: Math\.floor\(rows\) \}\)\)\);/);
});

test('the page: its call counter names a terminal\'s socket', async() => {
  const { socketKind } = await tsModule([`export ${ fnOf(read('page-calls.ts'), 'function socketKind(') }`]);
  const proxy = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';

  assert.equal(socketKind(`wss://h${ proxy }/conversations/p-ws-1/terminal?mode=claude&sockId=3`), 'dev-api terminal');
  assert.equal(socketKind(`wss://h${ proxy }/events`), 'dev-api events');
  assert.equal(socketKind('wss://h/k8s/clusters/local/api/v1/namespaces/dev-ws/pods/ws-0/exec?command=bash'), 'exec');
});

// ── What still execs, and the rollout ───────────────────────────────────────────────────────

test('the browser opens no exec into the agent pod for a conversation\'s terminal: agentShellUrl is gone and PodTerminal execs only elsewhere', () => {
  const sources = [];
  const walk = (at) => {
    for (const entry of fs.readdirSync(path.join(PKG, at), { withFileTypes: true })) {
      const rel = path.join(at, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'dev-api', 'seed', 'agent-seed', 'certs'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|vue|mjs|js)$/.test(entry.name) && !/\.generated\.ts$/.test(entry.name)) {
        sources.push(rel);
      }
    }
  };

  walk('.');
  for (const file of sources) {
    assert.doesNotMatch(read(file), /agentShellUrl/, file);
  }
  assert.doesNotMatch(read('agent.ts'), /\bexecUrl\b/);
  // The pinned list (refactor-stepA4b.test.mjs) holds PodTerminal's exec as a pane elsewhere's, and no agent.ts entry.
  const pinned = read('tests/refactor-stepA4b.test.mjs');

  assert.match(pinned, /'components\/PodTerminal\.vue': \{ podExecUrl: \['execUrl'\] \},/);
  assert.doesNotMatch(pinned, /agentShellUrl: \['execUrl'\]|'components\/PodTerminal\.vue': \{ connect:/);
});

test('rollout: new paths, not a new version; the seed carries the relay and the framing, loaded when wanted; nothing the pod template hashes moved', async() => {
  assert.equal(Number(/^const VERSION = (\d+);$/m.exec(service)[1]), 3);
  assert.equal(Number(/^const WANT_VERSION = (\d+);$/m.exec(read('pod-state.ts'))[1]), 3);
  assert.equal(AGENTS_API_VERSION, 3);
  // A machine's terminal (designs/machines, step A2) is the one other path.
  assert.match(service, /const machine = path === '\/machines\/terminal';\n\n\s+if \(\(!machine && path !== '\/conversations\/terminal'\) \|\| req\.method !== 'GET'\) \{\n\s+return refuseUpgrade\(socket, 404, 'No such path\.'\);/);
  assert.match(service, /\['ws-frame\.mjs', 'terminal-socket\.mjs', 'conversation-id\.mjs'\]\.map\(seedModule\)/, 'loaded when wanted');
  assert.doesNotMatch(service, /^import .*(ws-frame|terminal-socket)/m);

  const generated = read('seed.generated.ts');
  const files = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();

  for (const [name, file] of [['state-api.mjs', 'seed/agent/state-api.mjs'], ['pty-relay.py', 'seed/agent/pty-relay.py'], ['ws-frame.mjs', 'dev-api/ws-frame.mjs'], ['terminal-socket.mjs', 'terminal-socket.mjs']]) {
    assert.equal(files[name], await seedCopyOf(name, read(file)), `the seed carries this ${ name }`);
  }
  // The relay runs from the seed as python3 with nothing of the environment's: no site, no PYTHON* settings.
  assert.match(service, /spawn\('python3', \['-I', '-S', PTY_RELAY, String\(cols\), String\(rows\), '--', \.\.\.\(machine \? \['ssh', \.\.\.machine\.argv\] : \['\/bin\/sh', `\$\{ SEED \}\/shell\.sh`, id, \.\.\.places\]\)\]/);
  assert.match(read('agent.ts'), /const boot = \['boot\.sh', 'tmux\.conf'\]/);
  assert.doesNotMatch(read('agent.ts'), /containerPort/);
  for (const hashed of ['seed/agent/boot.sh', 'seed/terminal-tools.sh', 'seed/tmux.conf']) {
    assert.doesNotMatch(read(hashed), /pty-relay|conversations\/terminal/, hashed);
  }
});
