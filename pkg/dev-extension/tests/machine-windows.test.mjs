/**
 * machine-windows.mjs: what a Windows machine is asked to run. No Windows here to run it on, so what is held is what a
 * Windows machine would refuse it for: the length of a cmd.exe line, a character its shells read, syntax newer than
 * Windows PowerShell 5.1, and a value that could be read as code.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WINDOWS_PROBE, WINDOWS_RUN, WINDOWS_SCRIPT_MAX, windowsAppendKey, windowsCommand, windowsFolder, windowsRun, windowsTerminal,
} from '../seed/agent/machine-windows.mjs';

const CMD_LINE = 8_191;
const KEY = `ssh-ed25519 ${ 'A'.repeat(68) } workbench-abcde12345`;
const decoded = (command) => Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le');
const asked = (line) => JSON.parse(Buffer.from(line, 'base64').toString());

const SCRIPTS = {
  probe: WINDOWS_PROBE, folder: windowsFolder(`/c/${ 'x'.repeat(1_021) }`, true), key: windowsAppendKey(KEY), run: WINDOWS_RUN,
};

test('each script fits a cmd.exe line, as one word no shell there reads anything in', () => {
  for (const [name, script] of Object.entries(SCRIPTS)) {
    const command = windowsCommand(script);

    assert.ok(script.length < WINDOWS_SCRIPT_MAX, `${ name }: ${ script.length }`);
    assert.ok(command.length < CMD_LINE, `${ name }: ${ command.length }`);
    assert.match(command, /^powershell\.exe( -[A-Za-z]+( Text)?)+ [A-Za-z0-9+/=]+$/, name);
    assert.equal(decoded(command), script, name);
  }
  assert.ok(windowsCommand('x'.repeat(WINDOWS_SCRIPT_MAX)).length < CMD_LINE, 'the limit itself fits');
});

test('nothing in them is newer than Windows PowerShell 5.1, or needs a code page', () => {
  const inner = decoded(asked(windowsRun({ command: '', script: '', folder: '/c', end: 'm' })).args);

  for (const [name, script] of Object.entries({ ...SCRIPTS, inner })) {
    // eslint-disable-next-line no-control-regex
    assert.match(script, /^[\x00-\x7f]*$/, name);
    assert.doesNotMatch(script, /&&|\|\||\?\?|\?\.|-Parallel\b/, name);
  }
});

test('a folder and a key go over as data, whatever is in them', () => {
  const folder = '/c/it\'s $(whoami) `n "x"';

  assert.doesNotMatch(windowsFolder(folder), /whoami/);
  assert.ok(windowsFolder(folder).includes(Buffer.from(folder).toString('base64')));
  assert.doesNotMatch(windowsAppendKey(KEY), /AAAA/);
  assert.doesNotMatch(decoded(windowsTerminal(folder)), /whoami/);
});

test('an administrator\'s key goes to the file sshd reads for them, which only Administrators and SYSTEM may write', () => {
  const script = windowsAppendKey(KEY);

  assert.match(script, /administrators_authorized_keys/);
  assert.match(script, /if\(\$all -and \$new\)\{icacls\.exe \$f \/inheritance:r \/grant '\*S-1-5-32-544:F' \/grant '\*S-1-5-18:F'/, 'one that was there keeps its own');
});

test('a terminal is the person\'s own PowerShell, 7 where there is one, left open in the folder', () => {
  assert.match(windowsTerminal('/c/Users/dev'), /^powershell\.exe -NoLogo -NoExit -EncodedCommand /);
  assert.match(windowsTerminal('/c/Users/dev', true), /^pwsh\.exe /);
  assert.ok(decoded(windowsTerminal('/c/Users/dev')).includes(Buffer.from('C:\\Users\\dev').toString('base64')));
});

test('a command goes over stdin: to Git Bash with its script, else to PowerShell with the mark it ends on', () => {
  const ask = {
    command: 'Get-ChildItem "é"', script: 'eval \'ls\'\n', folder: '/d/work', end: '@wb-1@',
  };
  const bash = asked(windowsRun({ ...ask, bash: 'C:\\Program Files\\Git\\bin\\bash.exe' }));

  assert.deepEqual(bash, {
    exe: 'C:\\Program Files\\Git\\bin\\bash.exe', args: '-s', text: 'eval \'ls\'\n', end: '@wb-1@', cwd: 'D:\\work',
  });
  const own = asked(windowsRun(ask));

  assert.deepEqual([own.exe, own.text, own.end, own.cwd], ['powershell.exe', '@wb-1@\nGet-ChildItem "é"', '@wb-1@', 'D:\\work']);
  assert.match(windowsRun(ask), /^[A-Za-z0-9+/=]+\n$/, 'one line: the end of stdin after it is a stop');
});
