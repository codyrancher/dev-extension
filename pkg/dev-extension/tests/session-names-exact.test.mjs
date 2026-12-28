// A conversation's tmux session is named to tmux exactly. `-t mc-agent-1` is any one session whose name begins so: with
// agent-1 closed and agent-12 the only other, ending agent-1 ended agent-12, its screen was agent-12's, and what was
// typed into it went there. A structured chat has no session at all, so each one was a name waiting to be another's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEED = path.join(path.dirname(fileURLToPath(import.meta.url)), '../seed');

/** tmux as 3.3a finds a target: `=name` exactly, else the name, else the one session that begins with it. */
const TMUX = `#!/bin/sh
verb=$1; shift; t=''
while [ $# -gt 0 ]; do [ "$1" = -t ] && t=\${2%:}; shift; done
case "$t" in
  =*) found=$(grep -x "\${t#=}" "$RUNNING") ;;
  *) found=$(grep -x "$t" "$RUNNING") || { found=$(grep "^$t" "$RUNNING"); [ "$(echo "$found" | wc -l)" = 1 ] || found=''; } ;;
esac
[ -n "$found" ] || exit 1
case "$verb" in
  kill-session) grep -vx "$found" "$RUNNING" > "$RUNNING.new"; mv "$RUNNING.new" "$RUNNING" ;;
  capture-pane) echo "the screen of $found" ;;
  display-message) echo 1 ;;
esac
exit 0
`;

test('a closed conversation is never another whose name begins with its own', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-names-'));
  const sessions = path.join(dir, 'w/sessions');
  const running = path.join(dir, 'running');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const id of ['agent-1', 'agent-12']) {
    fs.mkdirSync(path.join(sessions, id), { recursive: true });
    fs.writeFileSync(path.join(sessions, `${ id }.state.json`), '{"event":"Stop"}\n');
  }
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin/tmux'), TMUX, { mode: 0o755 });
  fs.writeFileSync(running, 'mc-agent-12\n');
  fs.writeFileSync(path.join(dir, 'sessions.sh'), fs.readFileSync(path.join(SEED, 'agent/sessions.sh'), 'utf8')
    .replace(/^if \[ "\$\(id -u\)" = 0 \]; then[\s\S]*?^fi$/m, '')
    .replace('SESSIONS=/workspace/sessions', `SESSIONS=${ sessions }`)
    .replace('AGENT_HOME=/workspace/.home', `AGENT_HOME=${ dir }/w/.home`)
    .replace('IMAGES=/workspace/.images', `IMAGES=${ dir }/w/.images`));
  const run = (...args) => spawnSync('/bin/sh', [path.join(dir, 'sessions.sh'), ...args], {
    encoding: 'utf8', env: { PATH: `${ dir }/bin:${ process.env.PATH }`, HOME: dir, RUNNING: running },
  }).stdout;

  assert.deepEqual(run('states-all').split('\n').filter((l) => l.startsWith('agent-')).map((l) => l.split('\t').slice(0, 2)), [['agent-1', 'no'], ['agent-12', 'yes']]);
  assert.equal(run('screen', 'agent-1'), '@@NOPANE\n');
  assert.equal(run('screen', 'agent-12'), 'the screen of mc-agent-12\n@@END\n');
  assert.equal(run('pane', 'agent-1'), '@@END\n');
  assert.match(run('pane', 'agent-12'), /^alive\n/);
  run('rest', 'agent-1');
  assert.equal(fs.existsSync(path.join(sessions, 'agent-1.resting')), false, 'not running, so nothing was rested');
  run('end', 'agent-1');
  assert.equal(fs.readFileSync(running, 'utf8'), 'mc-agent-12\n', 'still running');
  run('end', 'agent-12');
  assert.equal(fs.readFileSync(running, 'utf8'), '');
});

test('nothing the agent pod runs names a session to tmux by its beginning', () => {
  const files = fs.readdirSync(SEED, { recursive: true }).filter((f) => /\.(mjs|sh|py)$/.test(f));
  const loose = files.flatMap((file) => fs.readFileSync(path.join(SEED, file), 'utf8').split('\n')
    .filter((line) => /-t'?,? ["'`]mc-|\bpane: +[`"']mc-|'-t', session\b/.test(line)).map((line) => `${ file }: ${ line.trim() }`));

  assert.deepEqual(loose, []);
});
