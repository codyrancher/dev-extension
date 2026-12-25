/** machine-shell.mjs: which of what claude runs with its shell is the machine's, and which this pod's. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { bashCommand, podsOwn, shellWords } from '../seed/agent/machine-shell.mjs';

const values = (text) => shellWords(text).map((w) => w.value);
/** As claude 2.1 wraps a Bash command. */
const wrapped = (quoted, file = '/tmp/claude-1-cwd') => `source /home/dev/.claude/shell-snapshots/s.sh 2>/dev/null || true && shopt -u extglob 2>/dev/null || true && eval ${ quoted } < /dev/null && pwd -P >| ${ file }`;

test('words are split and read as a POSIX shell does', () => {
  assert.deepEqual(values('a \'b c\' "d \\"e\\" \\n" f\\ g'), ['a', 'b c', 'd "e" \\n', 'f g']);
  assert.deepEqual(values('\'it\'"\'"\'s\''), ['it\'s']);
  assert.deepEqual(shellWords('\'eval\' eval').map((w) => w.raw), ['\'eval\'', 'eval']);
  assert.deepEqual(values('\'open'), ['open'], 'an unclosed quote ends with the text');
  assert.deepEqual(values(''), []);
});

test('the command and the file its folder is read from are taken out of claude\'s wrapping', () => {
  assert.deepEqual(bashCommand(wrapped('\'ls -la\'')), { command: 'ls -la', cwdFile: '/tmp/claude-1-cwd' });
  assert.equal(bashCommand(wrapped('\'echo \'"\'"\'x\'"\'"\' && eval "y"\'')).command, 'echo \'x\' && eval "y"', 'an eval in the command is its own');
  assert.equal(bashCommand(wrapped('ls')).command, 'ls');
  assert.equal(bashCommand(wrapped('\'eval\'')).command, 'eval', 'a command that is the word itself');
  assert.equal(bashCommand(`eval "$(tool init)" && ${ wrapped('\'ls\'') }`).command, 'ls', 'an eval in what sets the shell up is not it');
  assert.equal(bashCommand(wrapped('\'pwd -P >| /tmp/other\'')).cwdFile, '/tmp/claude-1-cwd');
  assert.equal(bashCommand(wrapped('\'a\nb\'')).command, 'a\nb');
});

test('anything else claude runs is no Bash command', () => {
  for (const text of ['', 'node /seed/hook.mjs', 'eval \'ls\'', 'eval \'ls\' && pwd >| /tmp/x', 'npx some-server --stdio', undefined]) {
    assert.equal(bashCommand(text), null, String(text));
  }
});

test('a hook, an MCP server or a plugin the person set up here is this pod\'s; one from the machine\'s files is not', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-shell-'));

  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  assert.equal(podsOwn('echo hi', home, {}), false, 'nothing set up');
  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(path.join(home, '.claude/settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'notify "done"' }] }] } }));
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { notes: { command: 'npx', args: ['notes', '--dir', '/a b'] } } }));
  assert.equal(podsOwn('notify "done"', home, {}), true);
  assert.equal(podsOwn('notify', home, {}), false, 'part of one is not it');
  assert.equal(podsOwn('npx notes --dir \'/a b\'', home, {}), true);
  assert.equal(podsOwn('npx notes', home, {}), false);
  assert.equal(podsOwn('make check', home, {}), false);
  assert.equal(podsOwn('make check', home, { CLAUDE_PLUGIN_ROOT: '/x' }), true);
});
