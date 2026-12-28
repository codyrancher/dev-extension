// The chat names its conversation's tmux session exactly. `-t mc-agent-1` is any one session whose name begins so: with
// agent-1 closed and agent-12 running, agent-1's chat drew agent-12's screen, and what was typed in it went there.
// The agent pod's half is session-names-exact.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatPaneScript } from '../chat-read.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** tmux with one session, found as 3.3a finds a target: `=name` exactly, anything else by how it begins. */
const TMUX = `#!/bin/sh
verb=$1; shift; t=''
while [ $# -gt 0 ]; do [ "$1" = -t ] && t=\${2%:}; shift; done
case "$t" in
  =*) [ "\${t#=}" = mc-agent-12 ] || exit 1 ;;
  *) case mc-agent-12 in "$t"*) ;; *) exit 1 ;; esac ;;
esac
[ "$verb" = capture-pane ] && echo 'the screen of agent-12'
exit 0
`;

test('a closed conversation has no pane, though another\'s name begins with its own', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-pane-exact-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'tmux'), TMUX, { mode: 0o755 });
  const paneOf = (id) => spawnSync('/bin/sh', ['-c', chatPaneScript({ id, nonce: 'n', cli: 'claude' })], {
    encoding: 'utf8', env: { PATH: `${ dir }:${ process.env.PATH }` },
  }).stdout;

  assert.equal(paneOf('agent-1'), '@@PANE-n\n@@NOPANE-n\n');
  assert.equal(paneOf('agent-12'), '@@PANE-n\nthe screen of agent-12\n');
});

test('every tmux target the chat writes is an exact one', () => {
  const chat = fs.readFileSync(path.join(PKG, 'chat-conversation.ts'), 'utf8');
  const targets = [...chat.matchAll(/"(=?)mc-\$\{ paneId\.value \}(:?)"/g)];

  assert.ok(targets.length >= 7);
  assert.deepEqual(targets.filter(([, exact, pane]) => !exact || !pane).map(([all]) => all), []);
});
