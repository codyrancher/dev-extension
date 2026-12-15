// Multi-user P1.12a, the page's half (designs/multi-user/phase1-plan-rev1.md, "P1.12a"): pod.ts' asPodUser, which
// every page exec into a pane's pod goes through, drops to uid 1000 only when the exec is root. Today's workspace pods
// run as root and still get setpriv; a pod that runs as 1000 (P1.12b) has no right to setpriv and needs none. An `id`
// that cannot answer counts as root, so nothing that ran as 1000 before runs as root now.
//
// The command asPodUser builds is run here for real, by /bin/sh, with stand-ins for `id` (root, uid 1000, or none at
// all) and a `setpriv` that records how it was called and then runs the rest, as the real one does after it drops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pod = fs.readFileSync(path.join(PKG, 'pod.ts'), 'utf8');
const fnOf = (head) => {
  const at = pod.indexOf(head);

  assert.ok(at >= 0, head);

  return pod.slice(at, pod.indexOf('\n}\n', at) + 3);
};
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-pod-user-'));

process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
fs.writeFileSync(path.join(dir, 'pod-user.mjs'), stripTypeScriptTypes([fnOf('export function shellQuote('), fnOf('export function asPodUser(')].join('\n')));
const { asPodUser } = await import(pathToFileURL(path.join(dir, 'pod-user.mjs')).href);

/** A PATH whose `id -u` says `uid` (or that has no `id` at all), and whose setpriv notes its flags and runs the rest. */
function world(uid) {
  const bin = fs.mkdtempSync(path.join(dir, 'bin-'));
  const log = path.join(bin, 'setpriv.log');

  if (uid !== null) {
    fs.writeFileSync(path.join(bin, 'id'), `#!/bin/sh\n[ "$1" = -u ] && echo ${ uid }\n`, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, 'setpriv'), `#!/bin/sh\necho "$1 $2 $3" >> ${ log }\nshift 3\nexec "$@"\n`, { mode: 0o755 });

  return { bin, setpriv: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
}

function run(command, bin) {
  const [shell, flag, script] = command;
  const done = spawnSync(shell, [flag, script], { env: { PATH: bin }, encoding: 'utf8' });

  return { status: done.status, out: done.stdout, err: done.stderr };
}

test('as root, the command drops to 1000 through setpriv, with the pane\'s home, and runs the script once', () => {
  const it = world(0);
  const done = run(asPodUser('echo "home=$HOME"; echo "it\'s here"', '/workspace/.home'), it.bin);

  assert.equal(done.status, 0, done.err);
  assert.equal(done.out, 'home=/workspace/.home\nit\'s here\n');
  assert.deepEqual(it.setpriv(), ['--reuid=1000 --regid=1000 --init-groups']);
});

test('as uid 1000 (a P1.12b pod), no setpriv: the script runs as it is, with the same home', () => {
  const it = world(1000);
  const done = run(asPodUser('echo "home=$HOME"', '/workspace/.home'), it.bin);

  assert.equal(done.status, 0, done.err);
  assert.equal(done.out, 'home=/workspace/.home\n');
  assert.deepEqual(it.setpriv(), []);
});

test('with no `id` to ask, it counts as root and drops, saying nothing about it', () => {
  const it = world(null);
  const done = run(asPodUser('echo ran', '/home/x'), it.bin);

  assert.equal(done.status, 0, done.err);
  assert.equal(done.out, 'ran\n');
  assert.equal(done.err, '');
  assert.deepEqual(it.setpriv(), ['--reuid=1000 --regid=1000 --init-groups']);
});

test('the script\'s exit status comes back, and the script is in the command once (an exec is URL arguments)', () => {
  const it = world(1000);

  assert.equal(run(asPodUser('exit 7'), it.bin).status, 7);
  const command = asPodUser('printf %s SCRIPT-MARK');

  assert.equal(command.length, 3);
  assert.deepEqual(command.slice(0, 2), ['/bin/sh', '-c']);
  assert.equal(command[2].split('SCRIPT-MARK').length, 2);
  assert.doesNotMatch(command[2], /^setpriv /, 'setpriv is no longer unconditional');
});
