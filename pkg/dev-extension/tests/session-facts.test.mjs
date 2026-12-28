// The conversations' listing, answered inside agents-api (seed/agent/session-facts.mjs) instead of by sessions.sh, which
// started ten processes for each conversation ever held and on a full machine was killed before it was through: the same
// bytes as the script over one made-up folder, one tmux process a listing, nothing read twice, and a slow tmux waited for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sessionFacts } from '../seed/agent/session-facts.mjs';
import { titleOf, cliOf, aiTitleIn } from '../agent-conversations.mjs';
import { DIE_WITH_PARENT } from './die-with-parent.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NOW = 1_797_000_000;

const line = (type, extra = {}) => JSON.stringify({ type, ...extra, timestamp: '2026-12-01T00:00:00.000Z' });
const ASKED = line('user', { message: 'x' });
const CALLS = line('assistant', { message: { stop_reason: 'tool_use' } });
const ENDS = line('assistant', { message: { stop_reason: 'end_turn' } });
const ENDS_FIRST = '{"message":{"stop_reason":"end_turn"},"type":"assistant","timestamp":"2026-12-01T00:00:00.000Z"}';
const HOUSEKEEPING = '{"type":"permission-mode","mode":"plan"}';
const over = (subtype) => `{"type":"system","subtype":"${ subtype }","timestamp":"2026-12-01T00:00:00.000Z"}`;

/** A folder as the agent pod's, sessions.sh over it, and a tmux whose panes are `screens/<session>`: what each shows. */
function pod(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-facts-'));
  const projects = `${ root }/.home/.claude/projects/-workspaces-sample-dashboard`;
  const brain = `${ root }/.home/.gemini/antigravity-cli/brain`;
  const write = (file, text, ago = 0) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.utimesSync(file, NOW - ago, NOW - ago);

    return file;
  };

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of ['sessions', '.panes', 'screens', 'bin']) {
    fs.mkdirSync(`${ root }/${ dir }`, { recursive: true });
  }
  // `list-sessions` searches each screen for the format's own expression, as tmux's `C/r` does; `slow` holds it up.
  write(`${ root }/bin/tmux`, `#!/bin/sh
echo "$1" >> ${ root }/tmux-runs
cd ${ root }/screens
case "$1" in
  has-session) [ -f "\${3#=}" ] ;;
  capture-pane) one=\${6#=}; cat "\${one%:}" ;;
  list-sessions)
    [ -f ${ root }/slow ] && sleep "$(cat ${ root }/slow)"
    [ -f ${ root }/broken ] && { cat ${ root }/broken >&2; exit 1; }
    find=\${3#??C/r:}; find=\${find%\\} *}
    for one in *; do [ -f "$one" ] && echo "$(grep -Ec "$find" "$one") $one"; done; true ;;
esac
`);
  fs.chmodSync(`${ root }/bin/tmux`, 0o755);
  write(`${ root }/bin/date`, `#!/bin/sh\necho ${ NOW }\n`);
  fs.chmodSync(`${ root }/bin/date`, 0o755);
  write(`${ root }/sessions.sh`, read('seed/agent/sessions.sh').split('/workspace/').join(`${ root }/`));

  return {
    root,
    projects,
    brain,
    write,
    state:  (id, transcript, more = {}, ago = 0) => write(`${ root }/sessions/${ id }.state.json`, JSON.stringify({ event: 'Stop', at: '2026-12-01T00:00:00.000Z', transcript, ...more }), ago),
    script: (...args) => {
      const done = spawnSync('/bin/sh', [`${ root }/sessions.sh`, ...args], { encoding: 'utf8', env: { PATH: `${ root }/bin:${ process.env.PATH }`, LC_ALL: 'C' } });

      assert.equal(done.status, 0, done.stderr);

      return done.stdout;
    },
    tmux: (format) => spawnSync(`${ root }/bin/tmux`, ['list-sessions', '-F', format], { encoding: 'utf8' }).stdout,
    // As state-api.mjs reads them.
    who:  async(id) => {
      const small = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
      const at = `${ root }/.home/.claude/projects/${ `${ root }/conversations`.replace(/\//g, '-') }/${ small(`${ root }/sessions/${ id }.id`).trim() }.jsonl`;

      return { title: titleOf(id, small(`${ root }/sessions/${ id }/.title`), aiTitleIn(small(at)) || small(`${ root }/sessions/${ id }/.prompt-title`)), cli: cliOf(small(`${ root }/.panes/${ id }`)) };
    },
  };
}

/** Every case the script has a line for. */
function everyCase(p) {
  const { projects, brain, write, state, root } = p;
  const runs = (id, shows = '') => write(`${ root }/screens/mc-${ id }`, shows);
  const rests = (id) => write(`${ root }/sessions/${ id }.resting`, '');
  const transcript = (name, lines, ago) => write(`${ projects }/${ name }.jsonl`, `${ lines.join('\n') }\n`, ago);
  const helper = (name, sub, lines, ago) => write(`${ projects }/${ name }/subagents/${ sub }.jsonl`, `${ lines.join('\n') }\n`, ago);

  // The pane: running, resting, a mark left behind while it runs, a mark and no state file, and neither.
  state('agent-1', transcript('works', [ASKED, CALLS], 4));
  runs('agent-1');
  state('agent-2', transcript('rests', [ASKED, ENDS], 5000));
  rests('agent-2');
  state('p-sample-3', transcript('marked', [ASKED], 20));
  runs('p-sample-3');
  rests('p-sample-3');
  rests('agent-7');
  rests('p-sample-8');
  runs('p-sample-8');
  state('p-sample-1', transcript('ended', [ASKED], 90_000));

  // The transcript: none named, gone, an empty name, one with no time in it, its last line longer than what is read.
  state('p-sample-10', undefined);
  state('p-sample-11', `${ projects }/gone.jsonl`);
  state('p-sample-12', '');
  state('p-sample-13', transcript('untimed', [HOUSEKEEPING], 9));
  state('p-sample-14', transcript('long', [over('turn_duration'), line('user', { image: 'x'.repeat(100_000) })], 9));
  state('p-sample-15', write(`${ projects }/café.jsonl`, `${ ASKED }\n`, 33));
  // A turn that is over, with the CLI's own lines after it, and one whose words are only quoted.
  for (const [n, kind] of ['turn_duration', 'stop_hook_summary', 'away_summary'].entries()) {
    state(`p-sample-${ 20 + n }`, transcript(kind, [ASKED, over(kind), HOUSEKEEPING], 3));
  }
  state('p-sample-23', transcript('quoted', [over('turn_duration'), line('user', { message: over('turn_duration') })], 3));

  // Subagents: writing, quiet in their turn, quiet and done (either way round), quiet for long, with no time, not yet written.
  state('p-sample-30', transcript('helped', [ASKED, over('turn_duration')], 200));
  helper('helped', 'writes', [CALLS], 10);
  helper('helped', 'open', [CALLS, HOUSEKEEPING], 300);
  helper('helped', 'opened', [ASKED], 450);
  helper('helped', 'done', [CALLS, ENDS], 200);
  helper('helped', 'done-too', [ENDS_FIRST], 210);
  helper('helped', 'long-ago', [CALLS], 601);
  helper('helped', 'untimed', [HOUSEKEEPING], 100);
  helper('helped', '.hidden', [CALLS], 1);
  write(`${ projects }/helped/subagents/notes.json`, '{}', 1);
  state('p-sample-31', transcript('idle-helper', [ASKED], 4000));
  helper('idle-helper', 'done', [ENDS], 3000);
  state('p-sample-32', transcript('ahead', [ASKED], 40));
  helper('ahead', 'ahead', [CALLS], -30);

  // Antigravity: its subagents by index, its tasks on the screen, and neither for one that is not running.
  const agy = (id, uuid, { shows = null, subs = [] } = {}) => {
    state(id, write(`${ brain }/${ uuid }/.system_generated/logs/transcript.jsonl`, `${ ASKED }\n`, 700));
    shows !== null && runs(id, shows);
    for (const [sub, ago] of subs) {
      write(`${ brain }/${ uuid }/.system_generated/subagents/${ sub }.json`, '{}');
      ago !== null && write(`${ brain }/${ sub }/.system_generated/logs/transcript.jsonl`, `${ ASKED }\n`, ago);
    }
  };

  agy('agent-40', 'aaaa', { shows: 'agy\n\n  2 task(s) running\n' });
  agy('agent-41', 'bbbb', { shows: 'agy\n0 task(s)\n' });
  agy('agent-42', 'cccc', { shows: '[12:03:44] make test running\n' });
  agy('agent-43', 'dddd', { subs: [['d1', 15], ['d2', 800], ['d3', null]] });
  agy('agent-44', 'eeee', { shows: '', subs: [['e1', 500]] });
  state('agent-45', transcript('claude-busy', [ASKED], 700));
  runs('agent-45', '1 task(s)\n');

  // The state file: half written (inside a value, inside a letter), empty, longer than its head, over several lines, another name in it.
  write(`${ root }/sessions/p-sample-50.state.json`, '{"event":"UserPromptSubmit","at":"2026-12-01T00:00:00.000Z","transcr');
  write(`${ root }/sessions/p-sample-51.state.json`, Buffer.from('{"event":"Stop","message":"caf\u00e9').subarray(0, -1));
  write(`${ root }/sessions/p-sample-52.state.json`, '');
  state('p-sample-53', `${ projects }/works.jsonl`, { message: `${ 'é'.repeat(330) }x${ 'é'.repeat(330) }` });
  write(`${ root }/sessions/p-sample-54.state.json`, `{\n\t"event": "Stop",\n\t"transcript":"${ projects }/works.jsonl",\n\t"message": "a\\tb"\n}\n`);
  write(`${ root }/sessions/p-sample-55.state.json`, `{"transcript":"${ projects }/gone.jsonl","was":{"transcript":"${ projects }/works.jsonl"},"transcript":"open`);

  // Every kind of id, two projects whose names begin alike, and names that are no conversation's.
  for (const id of ['h-ada-1', 'h-ada_notes-2', 'm-basalt-1', 'p-sample-pup-2', 'p-samplely-1', 'p-sample_review-l19-4', 'agent_pr-7-review-6', 'agent-odd-5']) {
    state(id, `${ projects }/ended.jsonl`);
  }
  for (const name of ['agent', 'agent-x', 'p-1', 'notes', 'x-sample-1', '.agent-9', 'p-sample-1x']) {
    state(name, `${ projects }/ended.jsonl`);
  }
  fs.mkdirSync(`${ root }/sessions/agent-60.state.json`);
}

test('every conversation the script lists, in the same bytes', async(t) => {
  const p = pod(t);

  everyCase(p);
  t.mock.method(Date, 'now', () => NOW * 1000 + 400);
  const run = sessionFacts({ root: p.root, tmux: async(format) => p.tmux(format), who: p.who });
  const all = p.script('states-all');

  assert.ok(all.split('\n').length > 38 && all.endsWith('@@end\n'), 'the script lists them');
  assert.equal(await run('states-all'), all);
  assert.equal(await run('states-all'), all, 'and again from what was kept');
  // What the cases are there for, so that a folder of nothing would not pass.
  const cols = Object.fromEntries(all.split('\n').map((one) => one.split('\t')).map(([id, ...rest]) => [id, rest]));

  assert.deepEqual([cols['agent-1'][0], cols['agent-2'][0], cols['p-sample-3'][0], cols['agent-7'], cols['p-sample-8']], ['yes', 'rest', 'yes', ['rest', '-1', ''], undefined]);
  assert.deepEqual(['p-sample-20', 'p-sample-21', 'p-sample-22', 'p-sample-23', 'p-sample-14'].map((id) => cols[id][1]), ['-1', '-1', '-1', '3', '9']);
  assert.deepEqual([cols['p-sample-30'][1], ...cols['p-sample-30'].slice(3)], ['10', '10', '3', '300', '-1']);
  assert.deepEqual(['agent-40', 'agent-41', 'agent-42', 'agent-43', 'agent-44', 'agent-45'].map((id) => cols[id][3]), ['0', undefined, '0', '15', '500', undefined]);

  for (const id of ['agent-1', 'agent-7', 'agent-40', 'p-sample-30', 'p-sample-51', 'p-sample-8', 'p-nobody-1']) {
    assert.equal(await run('state', id), p.script('state', id), `state ${ id }`);
  }
  for (const project of ['', 'sample', 'sample-pup', 'private:ada', 'machine:basalt', 'nobody']) {
    assert.equal(await run('states', project), p.script('states', project), `states ${ project }`);
  }
});

test('what a tab is called and which CLI holds it, in the same bytes', async(t) => {
  const p = pod(t);
  const made = (id, files = {}) => {
    fs.mkdirSync(`${ p.root }/sessions/${ id }`);
    Object.entries(files).forEach(([name, text]) => p.write(`${ p.root }/sessions/${ id }${ name }`, text));
  };
  const talk = `${ p.root }/.home/.claude/projects/${ `${ p.root }/conversations`.replace(/\//g, '-') }/named.jsonl`;

  p.write(talk, `{"type":"ai-title","aiTitle":"First","sessionId":"x"}\n${ ASKED }\n{"type":"ai-title","aiTitle":"The last one","sessionId":"x"}\n${ ASKED }\n`);
  made('agent-1', { '/.title': 'By\thand\n', '.id': 'named' });
  made('agent-2', { '.id': 'named\n' });
  made('agent-3', { '.id': 'gone', '/.prompt-title': 'What was asked' });
  made('agent-12');
  made('agent_pr-7-review-6');
  made('p-sample-1', { '/.title': '\n' });
  made('p-sample_review-2');
  made('p-sample_review-2-3');
  made('p-sample-pup-2');
  made('h-ada-1');
  made('m-basalt-1');
  p.write(`${ p.root }/.panes/agent-1`, 'mc\n\n\n\n\nagy\n');
  p.write(`${ p.root }/.panes/p-sample-1`, 'mc\n\n\n\n\nCl aude;x\n');
  p.write(`${ p.root }/sessions/agent-30`, 'a file, not a conversation');
  const run = sessionFacts({ root: p.root, tmux: () => assert.fail('a list needs no tmux'), who: p.who });

  assert.match(p.script('list'), /^agent-1\tByhand\tagy\nagent-12\t12\t\nagent-2\tThe last one\t\nagent-3\tWhat was asked\t\n/);
  for (const project of ['', 'sample', 'sample-pup', 'private:ada', 'machine:basalt', 'nobody']) {
    assert.equal(await run('list', project), p.script('list', project), `list ${ project }`);
  }
  for (const [verb, arg] of [['list', 'Not A Name'], ['states', '-sample'], ['list', 'elsewhere:sample'], ['state', '../x'], ['state', ''], ['end', 'agent-1'], ['pane', 'agent-1']]) {
    assert.equal(await run(verb, arg), null, `${ verb } ${ arg } is left to the script`);
  }
});

test('one tmux process a listing, a file read again only once it moved, and never two walks at once', async(t) => {
  const p = pod(t);
  let going = 0;
  let most = 0;
  let asked = 0;
  const opened = [];
  const open = fs.promises.open;

  everyCase(p);
  t.mock.method(fs.promises, 'open', (file, ...rest) => {
    opened.push(path.basename(String(file)));

    return open(file, ...rest);
  });
  const run = sessionFacts({
    root: p.root,
    who:  p.who,
    tmux: async() => {
      asked++;
      most = Math.max(most, ++going);
      await sleep(40);
      going--;

      return '0 mc-agent-1\n';
    },
  });

  await run('states-all');
  assert.ok(opened.length > 40);
  assert.equal(asked, 1);
  opened.length = 0;
  await run('states-all');
  assert.deepEqual(opened, [], 'nothing moved, nothing is read');

  fs.appendFileSync(`${ p.projects }/works.jsonl`, `${ over('turn_duration') }\n`);
  assert.match(await run('states-all'), /^agent-1\tyes\t-1\t/m, 'its turn is over now');
  assert.deepEqual(opened, ['works.jsonl']);
  p.write(`${ p.root }/sessions/p-sample-52.state.json`, '{"event":"Stop"}');
  assert.match(await run('states-all'), /^p-sample-52\tno\t-1\t\{"event":"Stop"\}$/m, 'and a half-written one is read again when it is whole');

  asked = 0;
  await Promise.all([run('states-all'), run('states-all'), run('states-all')]);
  assert.deepEqual([asked, most], [3, 1]);
});

test('nothing outside the pod\'s own folder is touched, and no link is followed', async(t) => {
  const p = pod(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'elsewhere-'));

  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(`${ outside }/mounted.jsonl`, `${ ASKED }\n`);
  fs.writeFileSync(`${ outside }/secret`, 'not yours');
  p.state('p-sample-1', `${ outside }/mounted.jsonl`);
  p.state('p-sample-2', `${ p.root }/../${ path.basename(outside) }/mounted.jsonl`);
  fs.symlinkSync(`${ outside }/secret`, `${ p.root }/sessions/p-sample-3.state.json`);
  const text = await sessionFacts({ root: p.root, tmux: async() => '', who: p.who })('states-all');

  assert.deepEqual(text.split('\n').map((one) => one.split('\t').slice(0, 3)), [['p-sample-1', 'no', '-1'], ['p-sample-2', 'no', '-1'], ['@@end'], ['']]);
});

test('tmux itself answers the format: which sessions there are, and which show agy at work', { skip: spawnSync('tmux', ['-V']).status !== 0 }, async(t) => {
  const p = pod(t);
  // A server of the test's own, by its folder.
  const env = { PATH: process.env.PATH, TMUX_TMPDIR: p.root, LC_ALL: 'C.UTF-8' };
  const tmux = (...args) => spawnSync('tmux', ['-f', '/dev/null', ...args], { encoding: 'utf8', env });

  t.after(() => tmux('kill-server'));
  p.state('agent-1', p.write(`${ p.brain }/aaaa/.system_generated/logs/transcript.jsonl`, `${ ASKED }\n`, 700));
  p.state('agent-2', p.write(`${ p.brain }/bbbb/.system_generated/logs/transcript.jsonl`, `${ ASKED }\n`, 700));
  tmux('new-session', '-d', '-s', 'mc-agent-1', 'echo "3 subagent(s)"; exec sleep 60');
  tmux('new-session', '-d', '-s', 'mc-agent-2', 'echo "0 task(s)"; exec sleep 60');
  for (let i = 0; i < 100 && !/subagent/.test(tmux('capture-pane', '-p', '-t', 'mc-agent-1').stdout); i++) {
    await sleep(50);
  }
  const text = await sessionFacts({ root: p.root, who: p.who, tmux: async(format) => tmux('list-sessions', '-F', format).stdout })('states-all');

  assert.match(text, /^agent-1\tyes\t\d+\t\{.*\}\t0\t0\t-1\t\d+$/m);
  assert.match(text, /^agent-2\tyes\t\d+\t\{[^\t]*\}$/m);
});

/** agents-api on a folder of its own, with a sessions.sh that says when a listing is asked of it. */
async function service(t, p) {
  const seed = `${ p.root }/seed`;
  const port = await new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const at = server.address().port;

      server.close(() => resolve(at));
    });
  });

  fs.mkdirSync(seed);
  for (const file of ['seed/agent/state-api.mjs', 'seed/agent/session-facts.mjs', 'agent-conversations.mjs', 'agent-activity.mjs', 'conversation-id.mjs']) {
    fs.copyFileSync(path.join(PKG, file), `${ seed }/${ path.basename(file) }`);
  }
  p.write(`${ seed }/sessions.sh`, `echo "$*" >> ${ p.root }/script-runs\nexec /bin/sh ${ p.root }/sessions.sh "$@"\n`);
  p.write(`${ p.root }/token`, 'c'.repeat(64));
  const child = spawn(process.execPath, [...DIE_WITH_PARENT, `${ seed }/state-api.mjs`], {
    stdio: 'ignore',
    env:   {
      ...process.env, PATH: `${ p.root }/bin:${ process.env.PATH }`, STATE_API_PORT: String(port), STATE_API_SEED: seed, STATE_API_TOKEN_FILE: `${ p.root }/token`, STATE_API_AGENT_ROOT: p.root, STATE_API_AGED_MS: '300',
    },
  });
  const ask = async(route) => (await fetch(`http://127.0.0.1:${ port }${ route }`, { headers: { 'x-state-token': 'c'.repeat(64) } })).json();

  t.after(() => child.kill('SIGKILL'));
  for (let i = 0; i < 200 && !await ask('/served').catch(() => null); i++) {
    await sleep(50);
  }

  return { ask, runs: (file) => (fs.existsSync(`${ p.root }/${ file }`) ? fs.readFileSync(`${ p.root }/${ file }`, 'utf8').trim().split('\n').filter(Boolean) : []) };
}

test('agents-api lists them itself: no script, one tmux however slow and however many ask, and none while nobody does', async(t) => {
  const p = pod(t);

  everyCase(p);
  for (const id of ['agent-1', 'agent-2', 'p-sample-30']) {
    fs.mkdirSync(`${ p.root }/sessions/${ id }`);
  }
  p.write(`${ p.root }/slow`, '1');
  const { ask, runs } = await service(t, p);
  const many = await Promise.all(Array.from({ length: 12 }, () => ask('/conversations')));

  for (const got of many) {
    assert.equal(got.ok, true, got.error);
    assert.deepEqual(got.conversations.map((c) => c.id), ['agent-1', 'agent-2', 'p-sample-30']);
  }
  assert.deepEqual(runs('tmux-runs'), ['list-sessions'], 'twelve asked, one looked');
  assert.ok((await ask('/states')).text.endsWith('@@end\n'));
  assert.match((await ask('/project-sessions?project=sample')).text, /^p-sample-30\t30\t\n$/);
  await sleep(3500);
  const quiet = runs('tmux-runs').length;

  await sleep(3500);
  assert.equal(runs('tmux-runs').length, quiet, 'nobody asked, nothing ran');
  assert.deepEqual(runs('script-runs'), []);

  // No server is an answer; a tmux that could not say is not, and must not end every chat on the page.
  p.write(`${ p.root }/broken`, 'server exited unexpectedly');
  const doubt = await ask('/conversations/now');

  assert.equal(doubt.conversations.find((c) => c.id === 'agent-1').alive, true);
  p.write(`${ p.root }/broken`, 'no server running on /tmp/tmux-1000/default');
  assert.equal((await ask('/conversations/now')).conversations.find((c) => c.id === 'agent-1').alive, false);
});

test('the watchdog ends a process that answers nothing, and not one that was idle or kept from running', () => {
  const source = read('seed/agent/state-api.mjs');
  const fn = source.slice(source.indexOf('function watchdog() {'), source.indexOf('\n}\n', source.indexOf('function watchdog() {')) + 2);
  const dog = (clock) => {
    const exits = [];
    const at = new Function('setInterval', 'process', 'say', 'Date', 'WATCHDOG_MS', 'WATCHDOG_LOOK_MS',
      `let lastAsked = 0; let answered = 0; ${ fn }; watchdog(); return { asked: (t) => { lastAsked = t; }, answered: (t) => { answered = t; } };`);
    let look;
    const it = at((run) => {
      look = run;

      return {};
    }, { exit: (code) => exits.push(code) }, () => {}, { now: () => clock.t }, 300_000, 30_000);

    return { ...it, exits, look: () => look() };
  };
  const clock = { t: 1000 };
  const idle = dog(clock);

  // Quiet for an hour, or not run for one; then a request, and the watchdog looks before it is answered.
  clock.t += 3_600_000;
  idle.asked(clock.t);
  clock.t += 5;
  idle.look();
  assert.deepEqual(idle.exits, []);
  idle.answered(clock.t);
  idle.look();

  const wedged = dog(clock);

  wedged.asked(clock.t);
  for (let i = 0; i < 9; i++) {
    clock.t += 30_000;
    wedged.look();
  }
  assert.deepEqual(wedged.exits, []);
  clock.t += 30_000;
  wedged.look();
  assert.deepEqual(wedged.exits, [3], 'five minutes of looking with nothing answered');
});
