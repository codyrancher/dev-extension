// What a pane's CLI is started with, start after start: claude-session.sh and agy-session.sh run for real, with a
// stand-in for the CLI, the clock and tmux. A message queued for a resting conversation is handed to its next start
// once, whatever it begins with, and a CLI that ran and then crashed is resumed: a fresh session in its place asked the
// same thing again and was recorded as the conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SEED = path.join(path.dirname(fileURLToPath(import.meta.url)), '../seed');
const ID = '11111111-2222-4333-8444-555555555555';

/** The CLI as its parser reads its arguments: what it resumes, what it is asked, and an option it has not got. */
const CLI = `#!/bin/bash
resume=- open=-
while [ $# -gt 0 ]; do
  case "$1" in
    --resume|--conversation) resume=$2; shift ;;
    --prompt-interactive) open=$2; shift ;;
    --) open=$2; break ;;
    --dangerously-skip-permissions) ;;
    -*) echo "error: unknown option" >&2; echo "refused" >> "$D/runs"; exit 1 ;;
    *) open=$1 ;;
  esac
  shift
done
echo "$resume | \${open//$'\\n'/ / }" >> "$D/runs"
read -r secs code < <(sed -n "$(wc -l < "$D/runs")p" "$D/plan")
[ -n "$secs" ] || kill -9 "$PPID"
echo $(( $(cat "$D/clock") + secs )) > "$D/clock"
exit "$code"
`;

/** Each start of `script` for a conversation with `queued` waiting, until the runs in \`plan\` ([seconds, exit]) are over. */
function starts(t, { cli, queued = '', plan }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-open-'));
  const file = (name) => path.join(dir, name);
  const stub = (name, text) => fs.writeFileSync(file(`bin/${ name }`), text, { mode: 0o755 });

  // The last run kills the script, and what it had started in the background may still be writing here.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }));
  for (const d of ['bin', 'queue', 'sessions']) {
    fs.mkdirSync(file(d));
  }
  stub(cli, CLI);
  stub('date', '#!/bin/sh\n[ "$1" = +%s ] && exec cat "$D/clock"\necho 2026-12-27T00:00:00Z\n');
  for (const name of ['node', 'sleep', 'pgrep', 'tmux']) {
    stub(name, '#!/bin/sh\nexit 0\n');
  }
  fs.writeFileSync(file('clock'), '1000\n');
  fs.writeFileSync(file('plan'), plan.map((p) => `${ p.join(' ') }\n`).join(''));
  fs.writeFileSync(file('sessions/a.id'), `${ ID }\n`);
  if (queued) {
    fs.writeFileSync(file('queue/a'), queued);
  }
  spawnSync('bash', [path.join(SEED, `${ cli }-session.sh`), file('queue/a'), file('sessions/a.id')], {
    cwd: dir, env: { PATH: `${ file('bin') }:${ process.env.PATH }`, HOME: dir, D: dir, SHLVL: '1' }, stdio: 'ignore', timeout: 20_000,
  });

  return { runs: fs.readFileSync(file('runs'), 'utf8').trim().split('\n'), id: fs.readFileSync(file('sessions/a.id'), 'utf8').trim() };
}

for (const cli of ['claude', 'agy']) {
  test(`${ cli }: a list is a message, said once in the conversation it was sent to`, (t) => {
    const { runs, id } = starts(t, { cli, queued: '- the first\n- the second', plan: [[60, 0]] });

    assert.deepEqual(runs, [`${ ID } | - the first / - the second`, `${ ID } | -`]);
    assert.equal(id, ID);
  });

  test(`${ cli }: one that ran and then crashed is resumed, and not asked again`, (t) => {
    const { runs } = starts(t, { cli, queued: 'look at it', plan: [[3600, 1]] });

    assert.deepEqual(runs, [`${ ID } | look at it`, `${ ID } | -`]);
  });

  test(`${ cli }: one that cannot be resumed starts fresh, with the message`, (t) => {
    const { runs } = starts(t, { cli, queued: 'look at it', plan: [[1, 1], [60, 0]] });

    assert.deepEqual(runs.slice(0, 2), [`${ ID } | look at it`, '- | look at it']);
  });

  test(`${ cli }: exits hours apart are not a CLI that cannot start`, (t) => {
    assert.equal(starts(t, { cli, plan: Array(7).fill([3600, 0]) }).runs.length, 8);
    assert.ok(starts(t, { cli, plan: Array(9).fill([1, 0]) }).runs.length <= 5, 'and exits in moments are');
  });
}
