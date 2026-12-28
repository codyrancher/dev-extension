// A message queued for a conversation that is closed is waiting, whatever other conversation runs (agent-reads.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { queuedScript } from '../agent-reads.mjs';

test('a queued message waits while its own conversation is closed, though one whose name begins the same is running', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queued-'));
  const bin = path.join(root, '.home', '.local', 'bin');

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(root, '.queue'));
  for (const id of ['agent-1', 'agent-12', 'agent-3']) {
    fs.writeFileSync(path.join(root, '.queue', id), 'the message');
  }
  // tmux's own rule: a target is any session it is the beginning of, and with = the one of that name.
  fs.writeFileSync(path.join(bin, 'tmux'), `#!/bin/sh
for s in mc-agent-12 mc-agent-3; do
  case "$3" in
    =*) [ "$3" = "=$s" ] && exit 0 ;;
    *) case "$s" in "$3"*) exit 0 ;; esac ;;
  esac
done
exit 1
`, { mode: 0o755 });
  // The pod's own root runs tmux as uid 1000: said without setpriv here, which only root may use.
  const script = queuedScript().replaceAll('/workspace/', `${ root }/`).replace(/if \[ "\$\(id -u\)" = 0 \]/, 'if false');
  const ran = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' });

  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, 'agent-1\n');
  assert.equal(queuedScript().match(/has-session -t "=mc-\$id"/g).length, 2, 'asked the same way as root');
});
