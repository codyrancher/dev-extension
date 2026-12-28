// mount-downstream.sh looks for workspaces on another cluster every twenty seconds for as long as the agent pod lives.
// With none it asks for nothing more: it downloaded the whole agent seed, over a megabyte, on every one of those passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../seed/agent/mount-downstream.sh');

/** One pass of the loop over `listed`, the Installations' `<workspace> <cluster>` lines: what was fetched, and mounted. */
function pass(t, listed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mount-downstream-'));
  const log = path.join(dir, 'log');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'token'), 't');
  fs.writeFileSync(path.join(dir, 'rancherUrl'), 'https://rancher.example');
  fs.writeFileSync(path.join(dir, 'listed'), listed);
  const stubs = {
    kubectl:    `[ "$1" = get ] && cat ${ dir }/listed; exit 0`,
    curl:       `echo "fetch $(echo "$*" | grep -o 'agent-seed[^ ]*')" >> ${ log }; exit 1`,
    sshfs:      `echo "mount $3" >> ${ log }; exit 1`,
    mountpoint: 'exit 1',
    timeout:    'exit 1',
    // The end of the first pass.
    sleep:      'kill -9 $PPID',
  };

  for (const [name, text] of Object.entries(stubs)) {
    fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\n${ text }\n`, { mode: 0o755 });
  }
  const script = fs.readFileSync(SCRIPT, 'utf8')
    .replace('SECRET=/var/run/downstream-exec', `SECRET=${ dir }`)
    .replace('PATH=/workspace/.home/.local/bin:', `PATH=${ dir }/bin:`)
    .replaceAll('/workspaces/', `${ dir }/w/`)
    .replaceAll('=/workspace/.', `=${ dir }/.`);

  fs.writeFileSync(log, '');
  spawnSync('/bin/sh', ['-c', script], { env: { PATH: process.env.PATH }, timeout: 10_000 });

  return fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => l.replace(`${ dir }/`, ''));
}

test('with no workspace on another cluster nothing is fetched, and with one the seed is, and it is mounted', (t) => {
  assert.deepEqual(pass(t, 'one local\ntwo \npreview-three far\n'), []);
  assert.deepEqual(pass(t, 'one local\nfour far\n'), ['fetch agent-seed', 'mount x:w/four']);
});
