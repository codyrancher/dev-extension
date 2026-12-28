// rancher-credential.sh ended part way, as agents-api ends one that takes over 5 s: what panes read stays readable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'seed', 'agent', 'rancher-credential.sh');
const TOKEN = 'token-a:secret';

/**
 * A pod's home, with the script run as root there: `chown` keeps the inode of each file it is given, since the test
 * cannot. `end` ends the run with that signal: `write`, half way into the first file, or `rename`, just after it.
 */
function pod(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cred-killed-'));
  const bin = path.join(root, 'bin');
  const home = path.join(root, 'home');
  const kube = path.join(home, '.kube');
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${ body }\n`, { mode: 0o755 });

  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(bin);
  fs.mkdirSync(kube, { recursive: true });
  stub('id', 'echo 0');
  stub('kubectl', `case "$*" in *data.token*) printf %s '${ TOKEN }' | base64 ;; *) printf %s u-one | base64 ;; esac`);
  stub('curl', 'printf 200');
  stub('chown', `for f in "$@"; do [ -e "$f" ] && find "$f" -printf '%i\\n' >> ${ root }/owned; done; exit 0`);
  stub('cat', `[ "$#" = 0 ] && [ -n "$END_WRITE" ] && { head -c 40; kill -"$END_WRITE" "$PPID"; exit 0; }\nexec /bin/cat "$@"`);
  stub('mv', '/bin/mv "$@"; [ -z "$END_RENAME" ] || kill -"$END_RENAME" "$PPID"');

  return {
    kube,
    run: (end = {}) => spawnSync('/bin/sh', [SCRIPT, home], {
      env: {
        PATH: `${ bin }:/usr/bin:/bin`, AGENT_CREDENTIAL_SECRET: 'agent-credential', RANCHER_URL: 'https://rancher.test', END_WRITE: end.write || '', END_RENAME: end.rename || '',
      },
      encoding: 'utf8',
    }),
    files:     () => fs.readdirSync(kube).sort(),
    config:    () => fs.readFileSync(path.join(kube, 'config'), 'utf8'),
    paneUsers: (file) => fs.readFileSync(path.join(root, 'owned'), 'utf8').split('\n').includes(String(fs.statSync(path.join(kube, file)).ino)),
  };
}

test('ended between its two files, the first is already the pane user\'s', (t) => {
  const at = pod(t);

  assert.equal(at.run({ rename: 'KILL' }).signal, 'SIGKILL');
  assert.match(at.config(), /token: token-a:secret\n/);
  assert.ok(fs.existsSync(path.join(at.kube, '..', '.rancher')) === false, 'it got no further');
  assert.equal(at.paneUsers('config'), true);
});

test('killed half way into a file, the old one stands and the half is nobody else\'s to read; a copy with a token in it goes at the next run', (t) => {
  const at = pod(t);

  fs.writeFileSync(path.join(at.kube, 'config'), 'the last one');
  assert.equal(at.run({ write: 'KILL' }).signal, 'SIGKILL');
  assert.equal(at.config(), 'the last one');
  const [, half] = at.files();

  assert.match(half, /^config\.\d+$/);
  assert.equal(fs.statSync(path.join(at.kube, half)).mode & 0o777, 0o600);

  // A whole one, as a run killed before its rename leaves; one being written now; and the person's own.
  const ours = '    server: https://rancher.test/k8s/clusters/local\n';
  const kept = [`config.${ process.pid }`, 'config.2', 'config.2026-old'];

  fs.writeFileSync(path.join(at.kube, 'config.99999999'), ours);
  fs.writeFileSync(path.join(at.kube, kept[0]), ours);
  fs.writeFileSync(path.join(at.kube, kept[1]), 'server: https://elsewhere.test\n');
  fs.writeFileSync(path.join(at.kube, kept[2]), ours);
  assert.equal(at.run().status, 0);
  assert.deepEqual(at.files(), ['config', half, ...kept].sort());
  assert.match(at.config(), /token: token-a:secret\n/);
});

test('asked to stop half way, it leaves no copy of the token behind', (t) => {
  const at = pod(t);

  at.run({ write: 'TERM' });
  assert.deepEqual(at.files(), []);
});
