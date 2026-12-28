/**
 * A new conversation that reuses an id starts with the CLI it was made with, not the last holder's
 * (2026-11-30: Claude chosen for a new "9", Antigravity started, because the previous 9's pane record
 * still said agy). `sessions.sh new` clears the old pane, and shell.sh reads a pane record only when it
 * is from this conversation's generation (`.born`).
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SEED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed');

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reused-id-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.chmodSync(dir, 0o777);

  return dir;
}

/** As the pane's user, as sessions.sh needs to be. */
function sh(line) {
  return process.getuid() === 0 ?
    spawnSync('su', ['node', '-s', '/bin/sh', '-c', line], { encoding: 'utf8' }) :
    spawnSync('/bin/sh', ['-c', line], { encoding: 'utf8' });
}

test('new: the id\'s last pane record, its tmux session and its Antigravity state go with it', (t) => {
  const dir = scratch(t);
  const w = path.join(dir, 'w');

  fs.writeFileSync(path.join(dir, 'tmux'), `#!/bin/sh\necho "$*" >> ${ dir }/tmux.calls\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'sessions.sh'), fs.readFileSync(path.join(SEED, 'agent', 'sessions.sh'), 'utf8').replace('SESSIONS=/workspace/sessions', `SESSIONS=${ w }/sessions`), { mode: 0o755 });
  const script = `
    mkdir -p ${ w }/sessions ${ w }/.panes ${ w }/.numbers
    echo 999 > ${ w }/.numbers/agent
    printf '%s\\n' agent-1 /workspace/conversations /workspace/.home start '' agy > ${ w }/.panes/agent-1
    echo '{}' > ${ w }/sessions/agent-1.agy.json
    echo '{}' > ${ w }/sessions/agent-1.agy-turn.json
    /bin/sh sessions.sh new
    for f in .panes/agent-1 sessions/agent-1.agy.json sessions/agent-1.agy-turn.json; do [ -e ${ w }/$f ] && echo "kept $f"; done
    cat ${ dir }/tmux.calls`;
  const { stdout, stderr } = sh(`cd ${ dir }; export PATH=${ dir }:$PATH; ${ script }`);

  assert.match(stdout, /^agent-1$/m, stderr);
  assert.doesNotMatch(stdout, /^kept /m);
  assert.match(stdout, /^kill-session -t =mc-agent-1$/m);
});

test('new: a number is given out once, whatever the last chat to have it left behind (2026-12-24)', (t) => {
  const dir = scratch(t);
  const w = path.join(dir, 'w');

  fs.writeFileSync(path.join(dir, 'tmux'), '#!/bin/sh\n', { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'sessions.sh'), fs.readFileSync(path.join(SEED, 'agent', 'sessions.sh'), 'utf8').replace('SESSIONS=/workspace/sessions', `SESSIONS=${ w }/sessions`), { mode: 0o755 });
  const run = (line) => {
    const { stdout, stderr } = sh(`cd ${ dir }; export PATH=${ dir }:$PATH; ${ line }`);

    assert.equal(stderr, '');

    return stdout.trim().split('\n').filter((l) => l && l !== 'ok').join(' ');
  };
  const made = (...asked) => `/bin/sh sessions.sh new ${ asked.join(' ') }`;

  sh(`mkdir -p ${ w }/sessions; chmod -R 777 ${ w }`);
  assert.equal(run(`${ made() }; /bin/sh sessions.sh end agent-1; ${ made() }; ${ made('""', 'pr-7') }; /bin/sh sessions.sh end agent_pr-7-3; /bin/sh sessions.sh end agent-2; ${ made() }`), 'agent-1 agent-2 agent_pr-7-3 agent-4', 'ended ones too, from anywhere under the base');
  // Before the count was kept: past what is still here for one, its files with no directory included.
  assert.equal(run(`rm -r ${ w }/.numbers; touch ${ w }/sessions/agent-8.events.jsonl ${ w }/sessions/agent_pr-9-12.state.json; ${ made() }; ${ made() }`), 'agent-13 agent-14');
  // Another base is another count, one whose name begins with it too.
  assert.equal(run(`touch ${ w }/sessions/p-lab-40-3.events.jsonl ${ w }/sessions/p-lab-extra-9.events.jsonl; ${ made('lab') }; ${ made('lab-40') }; ${ made('lab-extra') }; ${ made('machine:lab') }; /bin/sh sessions.sh end m-lab-1; ${ made('machine:lab') }`), 'p-lab-1 p-lab-40-4 p-lab-extra-10 m-lab-1 m-lab-2');
  // Past three digits, the lowest free: the id has no room for more.
  assert.equal(run(`echo 998 > ${ w }/.numbers/agent; ${ made() }; ${ made() }; ${ made() }`), 'agent-999 agent-1 agent-2');
  // A count that cannot be read is not a chat that cannot be made.
  assert.equal(run(`echo junk09 > ${ w }/.numbers/p-new; ${ made('new') }; echo 08 > ${ w }/.numbers/p-new; ${ made('new') }`), 'p-new-1 p-new-2');
});

/** shell.sh's own lines from the pane record to the CLI it settles on, run with this pane's arguments. */
function cliOf(t, { record, recordAge, born, launch, cli = '' }) {
  const dir = scratch(t);
  const text = fs.readFileSync(path.join(SEED, 'shell.sh'), 'utf8');
  const from = text.indexOf('PANE_RECORD="$(dirname "$HOME_DIR")/.panes/$SESSION"');
  const to = text.indexOf('CLI=${CLI:-claude}');

  assert.ok(from > 0 && to > from, 'shell.sh still settles the CLI between these two lines');
  fs.mkdirSync(path.join(dir, '.panes'));
  fs.mkdirSync(path.join(dir, 'sessions', 'agent-9'), { recursive: true });
  if (born) {
    fs.writeFileSync(path.join(dir, 'sessions', 'agent-9', '.born'), '2026-11-30T23:37:08.089Z\n');
  }
  if (record) {
    const file = path.join(dir, '.panes', 'agent-9');
    const when = new Date(Date.now() + recordAge * 1000);

    fs.writeFileSync(file, `agent-9\n${ dir }/conversations\n${ dir }/.home\nstart\n\n${ record }\n`);
    fs.utimesSync(file, when, when);
  }
  if (launch) {
    fs.writeFileSync(path.join(dir, 'sessions', 'agent-9.launch'), `${ launch }\nopus\nxhigh\n\n`);
  }
  const body = `SESSION=agent-9; HOME_DIR=${ dir }/.home; WORKDIR=${ dir }/conversations; CLI='${ cli }'\n${ text.slice(from, to) }CLI=\${CLI:-claude}\necho "$CLI|$L_MODEL"`;

  return spawnSync('/bin/sh', ['-c', body], { encoding: 'utf8' }).stdout.trim();
}

test('shell.sh: a record left by the id\'s last holder loses to the launch it was made with', (t) => {
  assert.equal(cliOf(t, { record: 'agy', recordAge: -3600, born: true, launch: 'claude' }), 'claude|opus', 'Claude chosen for a reused 9');
  assert.equal(cliOf(t, { record: 'claude', recordAge: -3600, born: true, launch: 'agy' }), 'agy|opus', 'and the other way round');
});

test('shell.sh: this conversation\'s own record, one from before .born existed, and a named CLI still win', (t) => {
  assert.equal(cliOf(t, { record: 'agy', recordAge: 5, born: true, launch: 'agy' }), 'agy|opus', 'its own, started after it was made');
  assert.equal(cliOf(t, { record: 'agy', recordAge: -3600, born: false }), 'agy|', 'a conversation older than .born');
  assert.equal(cliOf(t, { record: 'agy', recordAge: -3600, born: true, launch: 'agy', cli: 'claude' }), 'claude|', 'named by whoever started it');
});
