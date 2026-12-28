// Machines A3 (designs/machines/p1-plan.md wave 4): a machine workspace's conversations, `m-<name>[_<location>]-<n>`, which
// run on the machine and never in the pod. This file holds the list of every place that spells the id bases (spec X3,
// section 3) and agents-api's side of the base: sessions.sh makes the ids, and agents-api keeps where each runs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const TOKEN = 'a3f1'.repeat(16);

const YES = ['m-lab-1', 'm-lab_here-2', 'm-lab-2-3', 'p-lab-1', 'h-lab-1', 'agent-1', 'agent_here-4'];
const NO = ['x-lab-1', 'm-lab', 'm--1', 'mm-lab-1', 'M-lab-1', 'm-Lab-1'];

/** One place's own pattern, taken from its line, as a RegExp: `literal` for a /.../ literal, else a quoted source. */
function patternIn(file, line, literal = false) {
  const text = read(file).split('\n').find((l) => line.test(l));

  assert.ok(text, `${ file }: its line is still there`);
  if (literal) {
    const body = text.match(/\/(\^\(agent.*\$)\//)[1];

    return new RegExp(body);
  }
  const quoted = text.match(/'((?:\(\?:|\()agent[^']*)'/)[1].replace(/\\\\/g, '\\');

  return new RegExp(`^${ quoted }$`);
}

/** sessions.sh as the pod has it, with its pod's folders moved under `root`. */
function sessionsSh(root) {
  const script = read('seed/agent/sessions.sh')
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then[\s\S]*?^fi$/m, '')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ root }/`);
  const file = path.join(root, 'sessions.sh');

  assert.ok(!/^[^#]*\/workspace\//m.test(script.replace(/\/workspaces\//g, '')), 'the copy names none of the pod\'s /workspace');
  fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
  fs.writeFileSync(file, script, { mode: 0o755 });

  return (...args) => spawnSync('/bin/sh', [file, ...args], { encoding: 'utf8' });
}

test('every place that spells the id bases takes `m-`, and refuses any other base (X3: the list of eight)', async() => {
  const ids = await import(path.join(PKG, 'conversation-id.mjs'));
  const { CONV_ID_PATTERN } = await import(path.join(PKG, 'dev-api/conv-route.mjs'));
  const { faceRuleOf } = await import(path.join(PKG, 'next-up.mjs'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a3-list-'));

  try {
    const run = sessionsSh(root);
    // The id sessions.sh makes for a base, or '' when it refuses one.
    const made = (base) => {
      const done = run('new', base);

      return done.status === 0 ? done.stdout.trim().split('\n').pop() : '';
    };
    const PLACES = {
      'conversation-id.mjs':                  (id) => ids.isConversationId(id),
      'seed/agent/state-api.mjs':             (id) => patternIn('seed/agent/state-api.mjs', /^const CONVERSATION = \//, true).test(id),
      'seed/agent/sessions.sh':               null,
      'dev-api/conv-route.mjs':               (id) => new RegExp(`^${ CONV_ID_PATTERN }$`).test(id),
      'ui-aggregator-api/streams.mjs':        (id) => patternIn('ui-aggregator-api/streams.mjs', /^const UI_AGG_STREAM_ID = /).test(id),
      'ui-aggregator-api/dev-api-writes.mjs': (id) => patternIn('ui-aggregator-api/dev-api-writes.mjs', /^\s+':c':\s+'/).test(id),
      'call-counter.mjs':                     (id) => patternIn('call-counter.mjs', /const arg = named\?\.\[2\] && \//, true).test(id),
      'next-up.mjs':                          null,
    };

    assert.equal(Object.keys(PLACES).length, 8, 'spec section 3 names eight places');
    for (const [file, takes] of Object.entries(PLACES).filter(([, f]) => f)) {
      for (const id of YES) {
        assert.ok(takes(id), `${ file } takes ${ id }`);
      }
      for (const id of NO) {
        assert.equal(takes(id), false, `${ file } refuses ${ id }`);
      }
    }

    // sessions.sh makes them: `machine:<name>` is `m-<name>`, apart from a pod workspace of the same name.
    assert.equal(made('machine:lab'), 'm-lab-1');
    assert.equal(run('new', 'machine:lab', 'here').stdout.trim().split('\n').pop(), 'm-lab_here-2');
    assert.equal(made('m-lab'), 'p-m-lab-1', 'a pod workspace named m-lab is a pod workspace');
    assert.equal(made('machine:Lab'), '');
    assert.equal(made('machine:-x'), '');
    assert.equal(made('x:lab'), '', 'no other base');
    // states-all walks the state files the hook writes, and lists a file by its id's shape.
    for (const id of ['m-lab-1', 'm-lab_here-2', 'x-lab-1']) {
      fs.writeFileSync(path.join(root, `sessions/${ id }.state.json`), '{}');
    }
    const listed = run('states-all').stdout.split('\n').map((l) => l.split('\t')[0]).filter(Boolean);

    for (const id of ['m-lab-1', 'm-lab_here-2']) {
      assert.ok(listed.includes(id), `states-all lists ${ id }: ${ listed.join(' ') }`);
    }
    assert.ok(!listed.includes('x-lab-1'));
    // A reused id, which only a base past 999 has, starts with nothing of its last holder's place.
    fs.writeFileSync(path.join(root, '.numbers/m-lab'), '999\n');
    fs.writeFileSync(path.join(root, 'sessions/m-lab-3.machine'), '{}');
    fs.writeFileSync(path.join(root, 'sessions/m-lab-3.machine-offset'), '9');
    assert.equal(made('machine:lab'), 'm-lab-3');
    assert.ok(!fs.existsSync(path.join(root, 'sessions/m-lab-3.machine')) && !fs.existsSync(path.join(root, 'sessions/m-lab-3.machine-offset')));

    // Next up's face: a machine chat opens on its workspace's page.
    assert.equal(faceRuleOf({ conversation: 'm-lab-1', task: 'agent-question' }), 'machine-workspace');

    // The parse: a machine's names its workspace, and is nothing else's.
    assert.deepEqual(ids.parseConversationId('m-lab_here-2'), {
      id: 'm-lab_here-2', kind: 'machine', base: 'm-lab', project: '', machineWorkspace: 'lab', location: 'here', line: 0, ordinal: 2,
    });
    assert.equal(ids.conversationMachine('m-lab-2-3'), 'lab-2');
    for (const id of ['p-lab-1', 'h-lab-1', 'agent-1', 'x-lab-1']) {
      assert.equal(ids.conversationMachine(id), '', id);
    }
    assert.equal(ids.conversationProject('m-lab-1'), '');
    assert.equal(ids.conversationPrivate('m-lab-1'), '');
    assert.equal('machineWorkspace' in ids.parseConversationId('h-lab-1'), false, 'only a machine\'s has the field');

    // No ninth place: whatever else spells the bases is one of the eight.
    const sources = fs.readdirSync(PKG, { recursive: true }).map(String)
      .filter((f) => /\.(mjs|sh|ts|js|vue)$/.test(f) && !/^(tests|node_modules|dist|dist-pkg)\/|\/node_modules\/|generated/.test(f));
    const spelling = /\[p?h?m?\]-\[a-z0-9-\]|\[ph\]-|startsWith\('[phm]-'\)|BASE="[phm]-/;
    const spelled = sources.filter((f) => fs.existsSync(path.join(PKG, f)) && spelling.test(read(f)));

    assert.deepEqual(spelled.filter((f) => !(f in PLACES)), [], 'a place that spells the bases and is not on the list');
    assert.deepEqual(Object.keys(PLACES).filter((f) => !spelled.includes(f)).filter((f) => f !== 'conversation-id.mjs'), [],
      'every place on the list still spells them');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  // Mutations: `[ph]` back in state-api's CONVERSATION, or `m` out of conversation-id's `[phm]` - its row; sessions.sh's
  // `machine:*)` case gone - its `made`; `m-*-*` out of its listed() - states-all; its rm of `.machine` - the reused id.
});

// ── agents-api: a machine workspace's conversation is made with where it runs, and never runs here ──

let tmp;
let w;
let port;
let agents;

function write(file, text, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, mode);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${ port }${ route }`, {
    method: 'POST', headers: { 'x-state-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  return { status: res.status, body: await res.json().catch(() => ({})) };
}

/** The status line agents-api answers a WebSocket upgrade of `route` with. */
function upgrade(route) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: route, headers: {
        'x-state-token': TOKEN, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      },
    });

    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

before(async() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'machines-a3-'));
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
  write(path.join(seed, 'sessions.sh'), read('seed/agent/sessions.sh')
    .replace(/^(SESSIONS|WORKDIR|AGENT_HOME|PANES|IMAGES)=\/workspace\//gm, `$1=${ w }/`)
    .replace('/bin/sh /seed/sessions.sh', `/bin/sh ${ seed }/sessions.sh`));
  // A pane started here would run shell.sh: it leaves a mark, which a machine's conversation must never.
  write(path.join(seed, 'shell.sh'), `#!/bin/sh\necho "$1" >> ${ tmp }/pod-pane\nexit 0\n`);
  write(path.join(seed, 'pty-relay.py'), `import sys\nopen('${ tmp }/pod-pane', 'a').write('relay\\n')\nsys.exit(0)\n`);
  write(path.join(bin, 'tmux'), '#!/bin/sh\necho "no server running on /tmp/tmux-1000/default" >&2\nexit 1\n');
  write(path.join(tmp, 'proc/stat'), `cpu 1 2 3\nbtime ${ Math.floor(Date.now() / 1000) - 3600 }\n`);
  write(path.join(tmp, 'token'), TOKEN, 0o600);

  port = await new Promise((resolve) => {
    const s = net.createServer();

    s.listen(0, '127.0.0.1', () => {
      const { port: p } = s.address();

      s.close(() => resolve(p));
    });
  });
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
  if (agents && agents.exitCode === null) {
    await new Promise((resolve) => {
      agents.on('exit', resolve);
      agents.kill('SIGKILL');
    });
  }
  await sleep(100);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('/conversations/new with a machine makes `m-<workspace>`, keeps where it runs, and it never runs in the pod', async() => {
  const machine = { id: 'abcde12345', workspace: 'lab', folder: '/home/dev/my lab' };
  const made = await post('/conversations/new', { machine, location: 'here', adapter: 'tmux', title: 'FAKE lab' });

  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal(made.body.id, 'm-lab_here-1');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w, 'sessions/m-lab_here-1.machine'), 'utf8')), machine);
  assert.ok(!fs.existsSync(path.join(w, 'sessions/m-lab_here-1.adapter')), 'tmux is never a machine\'s flag');

  for (const bad of [{ ...machine, id: 'ABCDE12345' }, { ...machine, workspace: 'Lab' }, { ...machine, folder: 'a\nb' }, { ...machine, folder: '' },
    { ...machine, folder: ['x'] }, { id: machine.id }, 'lab']) {
    const refused = await post('/conversations/new', { machine: bad });

    assert.equal(refused.status, 400, JSON.stringify(bad));
  }
  assert.equal((await post('/conversations/new', { machine, workspace: 'lab' })).status, 400, 'one workspace\'s, not two');
  assert.equal((await post('/conversations/new', { machine, private: 'lab' })).status, 400);
  assert.equal((await post('/conversations/new', { workspace: 'lab' })).body.id, 'p-lab-1', 'a pod workspace of the same name is apart');

  // This pod has no structured adapters here, so the start is refused: never a pane or a terminal here in its place.
  const started = await post('/conversations/start', { id: 'm-lab_here-1', cli: 'claude' });

  assert.equal(started.status, 409, JSON.stringify(started.body));
  assert.equal(await upgrade('/conversations/terminal?id=m-lab_here-1&cols=80&rows=24'), 409);
  assert.ok(!fs.existsSync(path.join(tmp, 'pod-pane')), 'nothing ran in the pod');
  // A pod workspace's still starts in the terminal: the refusal is a machine's alone.
  assert.equal((await post('/conversations/start', { id: 'p-lab-1' })).status, 200);
  assert.equal(fs.readFileSync(path.join(tmp, 'pod-pane'), 'utf8'), 'p-lab-1\n');
  // Mutations: the `.machine` write gone - the deepEqual; the 409 in paneStart gone - the start (and pod-pane); the
  // upgrade's refusal gone - the 409 (and pod-pane); `place` taken without its checks - a 400.
});

test('a structured chat\'s tab is named by its first message, on a machine and in the pod, after a rename and claude\'s own title (sessions.sh, title_of)', async() => {
  const get = async(route) => (await fetch(`http://127.0.0.1:${ port }${ route }`, { headers: { 'x-state-token': TOKEN } })).json();
  // What the page names its tabs by: the route's `<id>\t<title>\t<cli>` lines.
  const titles = async(project) => Object.fromEntries(String((await get(`/project-sessions/now?project=${ project }`)).text || '')
    .split('\n').filter(Boolean).map((l) => l.split('\t').slice(0, 2)));
  const machine = { id: 'abcde12345', workspace: 'named', folder: '/home/dev/named' };
  const onMachine = (await post('/conversations/new', { machine, adapter: 'stream-json' })).body.id;
  const inPod = (await post('/conversations/new', { workspace: 'named', adapter: 'stream-json' })).body.id;

  assert.deepEqual([onMachine, inPod], ['m-named-1', 'p-named-1']);
  assert.deepEqual([(await titles('machine:named'))[onMachine], (await titles('named'))[inPod]], ['1', '1'], 'the ordinal before a message');
  for (const id of [onMachine, inPod]) {
    write(path.join(w, 'sessions', id, '.prompt-title'), 'FAKE first\tmessage', 0o644);
  }
  assert.deepEqual([(await titles('machine:named'))[onMachine], (await titles('named'))[inPod]], ['FAKE firstmessage', 'FAKE firstmessage'], 'its first message, its tab taken out');

  // claude's own title, where sessions.sh reads it, comes first.
  write(path.join(w, 'sessions', `${ inPod }.id`), 'FAKE-sid-named\n', 0o644);
  write(path.join(w, '.home/.claude/projects', path.join(w, 'conversations').replace(/\//g, '-'), 'FAKE-sid-named.jsonl'),
    `${ JSON.stringify({ type: 'ai-title', aiTitle: 'FAKE claude title' }) }\n`, 0o644);
  assert.equal((await titles('named'))[inPod], 'FAKE claude title');
  // And a rename before both.
  assert.equal((await post('/conversations/rename', { id: onMachine, title: 'FAKE renamed' })).status, 200);
  assert.equal((await titles('machine:named'))[onMachine], 'FAKE renamed');
  // Mutations: title_of without .prompt-title - the ordinal; read before the ai-title - the first message; before the
  // rename - the first message; without its control characters taken out - a tab in the title splits the line.
});

test('/project-sessions and /project-sessions/now list a machine workspace\'s by `machine:<name>`, and take no other punctuation', async() => {
  const get = async(route) => (await fetch(`http://127.0.0.1:${ port }${ route }`, { headers: { 'x-state-token': TOKEN } })).json();
  const ids = (text) => String(text || '').split('\n').map((l) => l.split('\t')[0]).filter(Boolean);

  for (const route of ['/project-sessions', '/project-sessions/now']) {
    const listed = await get(`${ route }?project=machine:lab`);

    assert.equal(listed.ok, true, `${ route }: ${ JSON.stringify(listed) }`);
    assert.deepEqual(ids(listed.text), ['m-lab_here-1'], 'the machine workspace\'s, as sessions.sh lists them');
    assert.deepEqual(ids((await get(`${ route }?project=lab`)).text), ['p-lab-1'], 'and a pod workspace of the same name is its own');
    for (const bad of ['machine:Lab', 'machine:lab;id', 'machine:', 'machine:-x', 'machine:lab-', 'private:lab', 'x:lab', 'machine:lab:x', 'machine:lab x', 'lab:machine', 'machine:../lab', 'machine:la.b']) {
      // Refused by the route itself, before sessions.sh is run with it (which would refuse it too, in its own words).
      assert.equal((await get(`${ route }?project=${ encodeURIComponent(bad) }`)).error, 'That is not a project name.', `${ route } refuses ${ bad }`);
    }
  }
  // Mutations: MACHINE_LIST gone from either route - its listing; MACHINE_LIST without its anchors or with `.` - the
  // refusal comes from sessions.sh instead.
});
