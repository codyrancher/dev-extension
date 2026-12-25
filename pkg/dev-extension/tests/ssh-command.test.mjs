// What the person types to add a machine (ssh-command.mjs), read as ssh reads it, and the names made from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  folderWorkspaceName, machineNameFrom, sshAddKeyCommand, sshCommand, sshCommandFor, sshTakesPassword, windowsAddKeyCommand,
} from '../ssh-command.mjs';

const at = (text) => {
  const {
    host, user, port, error,
  } = sshCommand(text);

  return error || `${ user } ${ host } ${ port }`;
};

test('an ssh command, or only its destination, is an address, a user and a port', () => {
  for (const [text, where] of [
    ['ssh dev@home.example.com', 'dev home.example.com 22'],
    ['  dev@home.example.com ', 'dev home.example.com 22'],
    ['/usr/bin/ssh dev@home.example.com', 'dev home.example.com 22'],
    ['ssh -p 2222 dev@home.example.com', 'dev home.example.com 2222'],
    ['ssh dev@home.example.com -p2222', 'dev home.example.com 2222'],
    ['ssh -Ap 2222 dev@home.example.com', 'dev home.example.com 2222'],
    ['ssh -l dev home.example.com', 'dev home.example.com 22'],
    ['ssh -l other dev@home.example.com', 'dev home.example.com 22'],
    ['ssh -o "Port 2200" -oUser=dev home.example.com', 'dev home.example.com 2200'],
    ['ssh -o HostName=10.0.0.5 dev@home', 'dev 10.0.0.5 22'],
    ['ssh -o ProxyJump=none dev@home.example.com', 'dev home.example.com 22'],
    ['ssh -i "~/my key.pem" -L 80:x:80 dev@home.example.com uptime -p 9', 'dev home.example.com 22'],
    ['dev@home.example.com:2222', 'dev home.example.com 2222'],
    ['ssh://dev@[::1]:2200/', 'dev ::1 2200'],
    ['dev@::1', 'dev ::1 22'],
    ['ssh dev@home.example.com -p 65535', 'dev home.example.com 65535'],
  ]) {
    assert.equal(at(text), where, text);
  }
});

test('what is wrong is one sentence that says what to do', () => {
  const empty = 'Type how you connect to it, such as ssh dev@home-server.';
  const jump = 'Workbench connects straight to a machine, so it cannot use a jump host.';

  for (const [text, error] of [
    ['', empty], ['ssh', empty], ['ssh -p', empty], ['ssh -p 22', empty],
    ['home.example.com', 'Add the user to sign in as, such as dev@home.example.com.'],
    ['dev@-home', '"-home" is not an address.'],
    ['1dev@home', '"1dev" is not a user name.'],
    ['ssh -p 0 dev@home', 'Use a port from 1 to 65535.'],
    ['ssh -p 65536 dev@home', 'Use a port from 1 to 65535.'],
    ['ssh -p x dev@home', 'Use a port from 1 to 65535.'],
    ['ssh -J hop dev@home', jump], ['ssh -oProxyJump=hop dev@home', jump], ['ssh -o "ProxyCommand nc %h 22" dev@home', jump],
  ]) {
    assert.equal(at(text), error, text);
    assert.equal(sshCommand(text).command, '', text);
  }
});

test('the command that adds the key keeps the person\'s own options and nothing they would run there', () => {
  assert.equal(sshCommand('ssh -i "~/my key.pem" dev@home.example.com uptime').command, 'ssh -i "~/my key.pem" dev@home.example.com');
  assert.equal(sshCommand('dev@home.example.com').command, 'ssh dev@home.example.com');
  assert.equal(sshCommand('ssh dev@home.example.com:2222').command, 'ssh -p 2222 dev@home.example.com', 'ssh itself takes no port there');
  assert.equal(sshCommandFor({ host: 'home.example.com', user: 'dev', port: '22' }), 'ssh dev@home.example.com');
  assert.equal(sshAddKeyCommand('ssh dev@home.example.com', 'ssh-ed25519 AAAA workbench-x'),
    'ssh dev@home.example.com "umask 077; mkdir -p ~/.ssh; printf \'\\n%s\\n\' \'ssh-ed25519 AAAA workbench-x\' >> ~/.ssh/authorized_keys"');
});

test('a password is asked for unless the machine said it takes none', () => {
  assert.deepEqual(['publickey,password', 'keyboard-interactive', '', undefined, 'publickey', 'publickey,gssapi-with-mic'].map(sshTakesPassword), [true, true, true, true, false, false]);
});

test('names come from the address and the folder, past the ones taken', () => {
  assert.deepEqual([machineNameFrom('home.example.com'), machineNameFrom('home.example.com', ['home', 'home-2']), machineNameFrom('10.0.0.5'), machineNameFrom('fe80::1'), machineNameFrom('')],
    ['home', 'home-3', '10.0.0.5', 'ip-fe80-1', '']);
  assert.deepEqual([folderWorkspaceName('~/Home Server/', 'lab'), folderWorkspaceName('~', 'My.Lab'), folderWorkspaceName('/', 'lab', ['lab']), folderWorkspaceName('~/__', '__')],
    ['home-server', 'my-lab', 'lab-2', 'folder']);
  const long = folderWorkspaceName(`~/${ 'a'.repeat(50) }`, 'lab', ['a'.repeat(40)]);

  assert.deepEqual([long.length, long.endsWith('-2')], [40, true], 'a number still fits');
});

test('a Windows user name, with a space or a domain, is read and written back in quotes', () => {
  for (const [typed, user] of [['ssh "Jo Doe@pc.example.com"', 'Jo Doe'], ['ssh -l "corp\\dev" pc.example.com', 'corp\\dev'], ['ssh dev@corp.example@pc.example.com', 'dev@corp.example']]) {
    const got = sshCommand(typed);

    assert.deepEqual([got.user, got.host], [user, 'pc.example.com'], typed);
  }
  assert.equal(sshCommandFor({ host: 'pc.example.com', user: 'Jo Doe', port: 2222 }), 'ssh -p 2222 "Jo Doe@pc.example.com"');
  assert.equal(sshCommandFor({ host: 'pc.example.com', user: 'corp\\dev', port: 22 }), 'ssh "corp\\dev@pc.example.com"');
});

test('on Windows the key goes to the administrators\' file, which only Administrators and SYSTEM are left to write', () => {
  assert.equal(windowsAddKeyCommand('ssh-ed25519 AAAA workbench-x'),
    '$f = "$env:ProgramData\\ssh\\administrators_authorized_keys"; Add-Content $f "`nssh-ed25519 AAAA workbench-x"; icacls $f /inheritance:r /grant "*S-1-5-32-544:F" "*S-1-5-18:F"');
});
