// Every seed .mjs reaches the agent pod without its comments (scripts/seed-strip.mjs), which took the agent ConfigMap
// from 1,035,812 bytes to about 776,000 (chats P2): agent-configmap-size.test.mjs keeps the budget. What this file
// holds up is that nothing a program can see changed:
// - each stripped file is its source's program, tree for tree, parses with `node --check`, and has no comment left;
// - each module that can be imported without running exports what its source exports;
// - agents-api, from the seed exactly as it ships, starts a stream-json and an acp conversation and takes a turn.
// Nothing here reaches a real CLI, cluster or credential: the CLIs are stand-ins, and the two scripts that read the
// person's Secrets (rancher-credential.sh, claude-credentials.mjs) are replaced, with no in-cluster address passed on.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'acorn';

import { KEEP_COMMENTS, programShape, seedCopyOf, stripModule } from '../../../scripts/seed-strip.mjs';
import { chatSocketQuery } from '../chat-socket.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const TOKEN = '5eed'.repeat(16);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const generated = read('seed.generated.ts');
const SHIPPED = Function(`return ${ generated.slice(generated.indexOf('{'), generated.lastIndexOf('}') + 1) }`)();
const MODULES = Object.keys(SHIPPED).filter((name) => name.endsWith('.mjs'));
// Scripts that run when imported (agents-api itself, the hooks, two one-shot tools): their export lists are empty
// either way, and the tree comparison, `node --check` and the start below are what say they are unchanged.
const SCRIPTS = new Set(['state-api.mjs', 'chat-hook.mjs', 'claude-defaults.mjs', 'dedupe-trees.mjs']);

/** A shipped name's source: under seed/, or one of the modules gen-seed.mjs shares with the browser. */
function sourceOf(name) {
  const found = ['seed', 'seed/agent', '.', 'dev-api', 'ui-aggregator-api'].map((dir) => path.join(dir, name)).filter((file) => fs.existsSync(path.join(PKG, file)));

  assert.equal(found.length, 1, `${ name } has one source: ${ found.join(', ') }`);

  return found[0];
}

let tmp;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-strip-'));
  fs.chmodSync(tmp, 0o755);
});

after(async() => {
  await agents?.stop();
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('the tree comparison sees what a program would, and nothing else', async() => {
  assert.equal(programShape('// a note\nexport const a = 1;'), programShape('export const a = 0x1;'), 'comments and spellings');
  assert.equal(programShape('export const s = `one\ntwo`;'), programShape('export const s = `one\\ntwo`;'), 'an untagged template\'s cooked text');
  assert.notEqual(programShape('export const a = 1;'), programShape('export const a = 2;'));
  assert.notEqual(programShape('export const s = String.raw`one\ntwo`;'), programShape('export const s = String.raw`one\\ntwo`;'), 'a tag reads the raw text');
  assert.notEqual(programShape('const a = 1; export const o = { a };'), programShape('const a = 1; export const o = { a: a };'));
  // A tagged template keeps its raw text through the strip, so String.raw says the same.
  const source = '// note\nexport const s = String.raw`one\ntwo\\n`;\n';
  const stripped = await stripModule('raw.mjs', source);
  const load = async(text, file) => {
    fs.writeFileSync(path.join(tmp, file), text);

    return (await import(pathToFileURL(path.join(tmp, file)).href)).s;
  };

  assert.equal(await load(stripped, 'raw-stripped.mjs'), await load(source, 'raw-source.mjs'));
  assert.doesNotMatch(stripped, /note/);
  assert.equal(await seedCopyOf('x.sh', '# kept\n'), '# kept\n', 'only .mjs files are stripped');
  // A stripper that changed the program is refused, and gen-seed fails with it.
  await assert.rejects(stripModule('changed.mjs', 'export const a = 1;\n', async(code) => ({ code: code.replace('1', '2') })), /not the same program/);
  // Mutations: compare untagged templates' raw text - the second equal fails; drop the tagged check - the fourth; skip
  // the comparison in stripModule - the changed program is shipped.
});

test('every seed .mjs ships stripped: its source\'s program, no comment left, and `node --check` passes', async() => {
  const dir = fs.mkdtempSync(path.join(tmp, 'check-'));

  assert.deepEqual([...KEEP_COMMENTS], [], 'no file ships with its comments');
  assert.ok(MODULES.length >= 35, `${ MODULES.length } modules`);
  for (const name of MODULES) {
    const source = read(sourceOf(name));
    const shipped = SHIPPED[name];
    const comments = [];

    assert.equal(shipped, await seedCopyOf(name, source), `${ name }: the seed is current`);
    assert.equal(programShape(shipped), programShape(source), `${ name }: the same program`);
    parse(shipped, {
      ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, onComment: comments,
    });
    // acorn hands the `#!` line over as a comment; it is the one that stays.
    assert.deepEqual(comments.filter((c) => !(c.start === 0 && shipped.startsWith('#!'))), [], `${ name }: no comment left`);
    assert.ok(shipped.length < source.length, `${ name }: smaller`);
    fs.writeFileSync(path.join(dir, name), shipped);
    const checked = spawnSync(process.execPath, ['--check', path.join(dir, name)], { encoding: 'utf8' });

    assert.equal(checked.status, 0, `${ name }: ${ checked.stderr }`);
  }
  // Mutations: ship one .mjs as written (KEEP_COMMENTS) - the first assertion and its "no comment left" fail.
});

/** What a module exports, as a value that compares by what it is: functions by name, length and prototype. */
function described(value, depth = 0, seen = new Set()) {
  if (typeof value === 'function') {
    return {
      fn: value.name, length: value.length, proto: value.prototype ? Object.getOwnPropertyNames(value.prototype).sort() : null,
      statics: Object.getOwnPropertyNames(value).filter((k) => !['length', 'name', 'prototype', 'arguments', 'caller'].includes(k)).sort(),
    };
  }
  if (value instanceof RegExp) {
    return { regexp: `${ value }` };
  }
  if (!value || typeof value !== 'object') {
    return typeof value === 'bigint' ? `${ value }n` : value;
  }
  if (seen.has(value) || depth > 5) {
    return '[seen]';
  }
  seen.add(value);
  if (value instanceof Map || value instanceof Set) {
    return { [value.constructor.name]: [...value.entries()].map((e) => described(e, depth + 1, seen)) };
  }

  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, described(value[k], depth + 1, seen)]));
}

test('every seed module that can be imported exports what its source does', async() => {
  // The seed as the pod holds it, flat, so the shipped copies import each other as they do in /seed.
  const dir = fs.mkdtempSync(path.join(tmp, 'import-'));

  for (const [name, text] of Object.entries(SHIPPED)) {
    fs.writeFileSync(path.join(dir, name), text);
  }
  const importable = MODULES.filter((name) => !SCRIPTS.has(name));

  assert.ok(importable.length >= 30, `${ importable.length } importable`);
  for (const name of importable) {
    const [source, shipped] = await Promise.all([
      import(pathToFileURL(path.join(PKG, sourceOf(name))).href),
      import(pathToFileURL(path.join(dir, name)).href),
    ]);

    assert.deepEqual(Object.keys(shipped).sort(), Object.keys(source).sort(), `${ name }: its export names`);
    assert.deepEqual(described({ ...shipped }), described({ ...source }), `${ name }: its exports`);
  }
});

/* ── agents-api, from the seed as it ships ─────────────────────────────────────────────────────── */

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const id = process.env.MC_SESSION || 'none';
const log = (o) => fs.appendFileSync(path.join(process.env.FAKE_LOG_DIR, id + '.claude.log'), JSON.stringify(o) + '\\n');
log({ spawn: process.argv.slice(2) });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  // claude answers the start's initialize (claude-stream-adapter.mjs, _answered) before any message.
  if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') { send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } }); return; }
  if (msg.type !== 'user') return;
  log({ said: (msg.message.content || []).map((b) => b.text || '').join('') });
  send({ type: 'system', subtype: 'init', session_id: 'claude-' + id, model: 'fake-model' });
  send({ type: 'result', subtype: 'success', session_id: 'claude-' + id, result: 'Fake' });
});
`;

const FAKE_AGY = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const id = process.env.MC_SESSION || 'none';
const log = (o) => fs.appendFileSync(path.join(process.env.FAKE_LOG_DIR, id + '.agy.log'), JSON.stringify(o) + '\\n');
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (!msg.method) return;
  log({ method: msg.method });
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, sessionCapabilities: { resume: {}, close: {}, load: {} } } });
  } else if (msg.method.startsWith('session/') && msg.method !== 'session/prompt') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params?.sessionId || 'acp-new-' + id } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`;

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();

      s.close(() => resolve(port));
    });
  });
}

async function until(check, what, ms = 10_000) {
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

let agents;

test('agents-api from the seed as it ships starts a stream-json and an acp conversation and takes a turn', async() => {
  const root = fs.mkdtempSync(path.join(tmp, 'agents-'));
  const seed = path.join(root, 'seed');
  const w = path.join(root, 'agent');
  const home = path.join(w, '.home');
  const logs = path.join(root, 'logs');
  const bin = path.join(root, 'bin');

  for (const d of [seed, logs, bin, path.join(w, 'sessions'), path.join(w, 'conversations'), path.join(root, 'proc')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  for (const [name, text] of Object.entries(SHIPPED)) {
    write(path.join(seed, name), text, name.endsWith('.sh') ? 0o755 : 0o644);
  }
  // sessions.sh with the pod's folders moved under this test's, as every agents-api fixture has it.
  write(path.join(seed, 'sessions.sh'), SHIPPED['sessions.sh']
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seed }/sessions.sh`));
  // The two that read the person's Secrets, and the pane, are stand-ins.
  write(path.join(seed, 'rancher-credential.sh'), `#!/bin/sh\necho "$1" >> ${ logs }/credential.log\n`);
  write(path.join(seed, 'claude-credentials.mjs'), '', 0o644);
  write(path.join(seed, 'shell.sh'), '#!/bin/sh\nexit 0\n');
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(bin, 'kubectl'), "#!/bin/sh\necho 'Error from server (NotFound): not found' >&2\nexit 1\n");
  write(path.join(home, '.local/bin/claude'), FAKE_CLAUDE);
  write(path.join(home, '.local/bin/agy'), FAKE_AGY);
  write(path.join(root, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(root, 'token'), TOKEN, 0o600);
  const env = { ...process.env };

  for (const key of Object.keys(env).filter((k) => k.startsWith('KUBERNETES_'))) {
    delete env[key];
  }
  const port = await freePort();
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, path.join(seed, 'state-api.mjs')], {
    env: {
      ...env,
      HOME:                 home,
      PATH:                 `${ bin }:${ process.env.PATH }`,
      AGY_BIN:              path.join(home, '.local/bin/agy'),
      CLAUDE_BIN:           path.join(home, '.local/bin/claude'),
      FAKE_LOG_DIR:         logs,
      STATE_API_PORT:       String(port),
      STATE_API_SEED:       seed,
      STATE_API_TOKEN_FILE: path.join(root, 'token'),
      STATE_API_AGENT_ROOT: w,
      STATE_API_WORKSPACES: path.join(root, 'workspaces'),
      STATE_API_PROC:       path.join(root, 'proc'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  agents = {
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) {
        return resolve();
      }
      child.on('exit', resolve);
      child.kill('SIGKILL');
    }),
  };
  const post = async(route, body) => {
    const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-state-token': TOKEN }, body: JSON.stringify(body),
    });

    return { status: res.status, body: await res.json() };
  };
  const logOf = (id, cli) => {
    try {
      return fs.readFileSync(path.join(logs, `${ id }.${ cli }.log`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };

  await until(() => fetch(`http://127.0.0.1:${ port }/served`).then((r) => r.ok, () => false), 'agents-api to listen');
  const claude = (await post('/conversations/new', { adapter: 'stream-json', title: 'FAKE stripped' })).body.id;
  const started = await post('/conversations/start', { id: claude, adapter: 'stream-json' });

  assert.equal(started.status, 200, `${ JSON.stringify(started.body) }\n${ stderr }`);
  assert.deepEqual([started.body.started, started.body.adapter], [true, 'stream-json']);
  const ws = new WebSocket(`ws://127.0.0.1:${ port }/conversations/chat?id=${ claude }&${ chatSocketQuery({
    off: 0, soff: 0, sub: '', proj: '-workspace-conversations', home, cli: 'claude', adapter: 'stream-json',
  }) }`, { headers: { 'x-state-token': TOKEN } });
  const frames = [];

  ws.onmessage = (event) => frames.push(JSON.parse(event.data));
  ws.onerror = () => {};
  await until(() => frames.find((f) => f.kind === 'adapter_state'), 'its state');
  assert.deepEqual(frames[0].features, ['adapter-at-birth', 'warm']);
  ws.send(JSON.stringify({ cmd: 'send_turn', cmdId: 's-1', text: 'FAKE through the stripped seed' }));
  const acked = await until(() => frames.find((f) => f.kind === 'adapter_ack' && f.cmdId === 's-1'), 'the ack');

  assert.equal(acked.ok, true, acked.error);
  await until(() => logOf(claude, 'claude').some((l) => l.said === 'FAKE through the stripped seed'), 'claude to read it');
  ws.close();

  const agy = (await post('/conversations/new', { adapter: 'acp' })).body.id;
  const agyStarted = await post('/conversations/start', { id: agy, adapter: 'acp' });

  assert.equal(agyStarted.status, 200, `${ JSON.stringify(agyStarted.body) }\n${ stderr }`);
  await until(() => logOf(agy, 'agy').some((l) => l.method === 'session/new'), 'agy to open a session');
  const listed = await (await fetch(`http://127.0.0.1:${ port }/sessions`, { headers: { 'x-state-token': TOKEN } })).json();

  assert.match(String(listed.text), new RegExp(`^${ claude }\\tFAKE stripped\\t`, 'm'));
  assert.doesNotMatch(stderr, /SyntaxError|ReferenceError|TypeError/);
  // Mutation: a stripped file that does not run (gen-seed with `compress: true, mangle: true`, which renames exports
  // and shared names) - this start or the import comparison fails.
});
