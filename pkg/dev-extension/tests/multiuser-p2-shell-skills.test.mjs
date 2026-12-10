// Multi-user phase 2, P2.7 (designs/multi-user/phase2-plan.md, I6, F30.2): seed/shell.sh lays out the skills of the
// person the agent pod is, as dev-api answers the pod for them, over the shipped copies. Its block is run here as the
// pod runs it, against a fake dev-api, in a temp home and a temp /seed: only in the agent pod (which alone has
// rancher-credential.sh), only `skills/...` paths, the last person's own taken away, a shipped one kept, and nothing
// changed when dev-api is not there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHELL = fs.readFileSync(path.join(here, '..', 'seed', 'shell.sh'), 'utf8');
const START = '# The skills of the person this agent pod is';

/** The block as shell.sh has it, from its comment to its `fi`, with `/seed` the test's own. */
function block(seed) {
  const at = SHELL.indexOf(START);
  const end = SHELL.indexOf('\nfi\n', at) + 4;

  assert.ok(at > 0 && end > at, 'the block is in shell.sh');

  return SHELL.slice(at, end).split('/seed').join(seed);
}

/** A dev-api that answers GET /agent-seed/skills with `answer()`, and counts what it was asked. */
async function devApi(answer) {
  const asked = [];
  const srv = http.createServer((req, res) => {
    asked.push(req.url);
    const [status, body] = answer();

    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, asked, close: () => new Promise((resolve) => srv.close(resolve)) };
}

/** A pod: a temp /seed (with the agent pod's marker or not) holding shipped skill files, and a temp home. */
function pod({ agent = true, shipped = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p27-'));
  const seed = path.join(root, 'seed');
  const home = path.join(root, 'home');

  fs.mkdirSync(seed);
  if (agent) {
    fs.writeFileSync(path.join(seed, 'rancher-credential.sh'), '#!/bin/sh\n');
  }
  for (const [rel, text] of Object.entries(shipped)) {
    fs.writeFileSync(path.join(seed, rel.split('/').join('__')), text);
  }

  return {
    seed, home, claude: path.join(home, '.claude'), close: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

/** Run the block under `sh -e`, as shell.sh runs (`set -e`), with the separator gen-seed fills in. */
function run(p, api) {
  const script = `SKILL_SEP=__\nHOME_DIR=${ p.home }\n${ block(p.seed) }echo done\n`;

  return new Promise((resolve) => {
    const child = spawn('sh', ['-e', '-c', script], { env: { ...process.env, CLAUDE_HARNESS_API: api } });
    let out = '';

    child.stdout.on('data', (d) => {
      out += d;
    });
    child.on('close', (code) => resolve({ code, out }));
  });
}

const read = (p, rel) => fs.readFileSync(path.join(p.claude, rel), 'utf8');
const has = (p, rel) => fs.existsSync(path.join(p.claude, rel));
/** Every file under the home, relative to it. */
const tree = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((rel) => fs.statSync(path.join(dir, rel)).isFile()).sort() : []);

test('the agent pod writes its person\'s skills over the shipped ones, and only `skills/...` paths', async() => {
  const p = pod({ shipped: { 'skills/review/SKILL.md': 'shipped review' } });
  const api = await devApi(() => [200, {
    'skills/review/SKILL.md':      'review, as the person changed it',
    'skills/mine/SKILL.md':        'a skill of their own',
    'skills/mine/scripts/run.mjs': 'console.log(1)',
    'skills/../settings.json':     '{"escaped": true}',
    'skills/./x.md':               'dot',
    '/etc/passwd':                 'absolute',
    'rules/style.md':              'not a skill',
    'skills/bad name/SKILL.md':    'a space',
    'skills/number/SKILL.md':      7,
  }]);

  // What the loop before it leaves: the shipped copy.
  fs.mkdirSync(path.join(p.claude, 'skills', 'review'), { recursive: true });
  fs.writeFileSync(path.join(p.claude, 'skills', 'review', 'SKILL.md'), 'shipped review');
  try {
    const done = await run(p, api.url);

    assert.deepEqual(done, { code: 0, out: 'done\n' });
    assert.deepEqual(api.asked, ['/agent-seed/skills']);
    assert.equal(read(p, 'skills/review/SKILL.md'), 'review, as the person changed it');
    assert.equal(read(p, 'skills/mine/scripts/run.mjs'), 'console.log(1)');
    assert.deepEqual(tree(p.home), ['.claude/.person-skills', '.claude/skills/mine/SKILL.md', '.claude/skills/mine/scripts/run.mjs', '.claude/skills/review/SKILL.md']);
    assert.ok(!fs.existsSync(path.join(p.claude, 'settings.json')), 'nothing outside skills/');
    assert.equal(read(p, '.person-skills'), 'skills/review/SKILL.md\nskills/mine/SKILL.md\nskills/mine/scripts/run.mjs\n');
  } finally {
    await api.close();
    p.close();
  }
});

test('a workspace\'s pane, which has no rancher-credential.sh, asks dev-api nothing and writes nothing', async() => {
  const p = pod({ agent: false });
  const api = await devApi(() => [200, { 'skills/mine/SKILL.md': 'the agent person\'s own' }]);

  try {
    assert.deepEqual(await run(p, api.url), { code: 0, out: 'done\n' });
    assert.deepEqual(api.asked, []);
    assert.deepEqual(tree(p.home), []);
  } finally {
    await api.close();
    p.close();
  }
});

test('a skill the person dropped, or the last person\'s own, is taken away; a shipped one and anyone else\'s file stay', async() => {
  const p = pod({ shipped: { 'skills/review/SKILL.md': 'shipped review' } });
  let answer = {
    'skills/review/SKILL.md': 'review, changed', 'skills/mine/SKILL.md': 'theirs', 'skills/mine/notes.md': 'theirs too',
  };
  const api = await devApi(() => [200, answer]);

  try {
    await run(p, api.url);
    fs.writeFileSync(path.join(p.claude, 'skills', 'hand-made.md'), 'written by someone in the pod');
    // Finish named someone else, whose answer has neither their predecessor's skill nor (a dev-api that left it out)
    // the shipped one.
    answer = { 'skills/other/SKILL.md': 'the new person\'s' };
    assert.equal((await run(p, api.url)).code, 0);
    assert.ok(!has(p, 'skills/mine/SKILL.md') && !has(p, 'skills/mine/notes.md'), 'the last person\'s own is gone');
    assert.equal(read(p, 'skills/review/SKILL.md'), 'review, changed', 'a shipped path is left to the shipped copy');
    assert.equal(read(p, 'skills/hand-made.md'), 'written by someone in the pod');
    assert.equal(read(p, 'skills/other/SKILL.md'), 'the new person\'s');
    assert.equal(read(p, '.person-skills'), 'skills/other/SKILL.md\n');
  } finally {
    await api.close();
    p.close();
  }
});

test('dev-api down, refusing, or answering something else leaves the skills as they were, and the pane starts', async() => {
  const p = pod();
  let answer = [200, { 'skills/mine/SKILL.md': 'theirs' }];
  const api = await devApi(() => answer);

  try {
    await run(p, api.url);
    const before = tree(p.home).map((rel) => [rel, fs.readFileSync(path.join(p.home, rel), 'utf8')]);

    for (const next of [[403, { error: 'Only the agent pod reads this.' }], [500, 'oops'], [200, 'not json'], [200, ['skills/x']], [200, null]]) {
      answer = next;
      assert.deepEqual(await run(p, api.url), { code: 0, out: 'done\n' }, JSON.stringify(next));
      assert.deepEqual(tree(p.home).map((rel) => [rel, fs.readFileSync(path.join(p.home, rel), 'utf8')]), before, JSON.stringify(next));
    }
    // Nothing listening at all.
    assert.deepEqual(await run(p, 'http://127.0.0.1:1'), { code: 0, out: 'done\n' });
  } finally {
    await api.close();
    p.close();
  }
});

test('where the block sits: after the shipped skills, before the home is handed to the pane\'s user; no hashed file moved', () => {
  const loop = SHELL.indexOf('for f in /seed/skills"$SKILL_SEP"*; do');
  const ours = SHELL.indexOf(START);
  const chown = SHELL.indexOf('# Everything in the pane\'s home has to belong to the pane\'s user.');

  assert.ok(loop > 0 && loop < ours && ours < chown);
  assert.match(block('/seed'), /^if \[ -f \/seed\/rancher-credential\.sh \]; then$/m, 'the agent pod\'s own marker, as the credential step keys on');
  assert.match(block('/seed'), /AbortSignal\.timeout\(5000\)/);
  assert.match(block('/seed'), / >\/dev\/null 2>&1 \|\| true\nfi\n$/, 'swallowed under set -e');
  // The pod gets it from the generated seed, and only boot.sh and tmux.conf roll the pod (agent.ts, agentBootVersion).
  const generated = /^ {2}"shell\.sh": (".*"),$/m.exec(fs.readFileSync(path.join(here, '..', 'seed.generated.ts'), 'utf8'));

  assert.equal(JSON.parse(generated[1]), SHELL.split('__PATH_SEPARATOR__').join('__'), 'seed.generated.ts is current');
  assert.match(fs.readFileSync(path.join(here, '..', 'agent.ts'), 'utf8'), /const boot = \['boot\.sh', 'tmux\.conf'\]\.filter/);
});
