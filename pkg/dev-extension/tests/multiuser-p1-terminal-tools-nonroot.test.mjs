// Multi-user P1.12a: in the workspace image, seed/terminal-tools.sh runs as uid 1000 without changing. A workspace pod
// sets TOOLS_NO_CLAUDE=1 (lte.ts), and the image carries tmux and kubectl, so `have_tools` is true at once and the
// script never reaches its installer, whose apt-get, /usr/local/bin and setpriv need root. This runs the real script,
// as this (non-root) test's user, with tmux and kubectl on PATH as the image has them and an apt-get that fails the
// test if anything calls it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'seed', 'terminal-tools.sh');

function stubs(dir, marker, names) {
  for (const name of names) {
    // Each records that it ran: `command -v` only looks, so nothing should.
    fs.writeFileSync(path.join(dir, name), `#!/bin/sh\necho "${ name } $*" >> '${ marker }'\nexit 97\n`, { mode: 0o755 });
  }
}

function runTools(env, stubNames) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-nonroot-'));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const marker = path.join(dir, 'ran');

  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  stubs(bin, marker, stubNames);
  const r = spawnSync('/bin/sh', [script], {
    encoding: 'utf8',
    timeout:  30_000,
    env:      {
      PATH:        `${ bin }:/usr/bin:/bin`,
      HOME:        home,
      HOME_DIR:    home,
      TOOLS_LOCK:  path.join(dir, 'lock'),
      TOOLS_STATE: path.join(dir, 'state'),
      TOOLS_LOG:   path.join(dir, 'install.log'),
      ...env,
    },
  });
  const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '';
  const left = fs.readdirSync(dir).filter((f) => !['bin', 'home', 'ran'].includes(f));

  fs.rmSync(dir, { recursive: true, force: true });

  return { ...r, ran, left };
}

test('as non-root with TOOLS_NO_CLAUDE=1 and tmux and kubectl present, it is ready without installing anything', { skip: process.getuid?.() === 0 && 'this test is about a non-root user' }, () => {
  const r = runTools({ TOOLS_NO_CLAUDE: '1' }, ['tmux', 'kubectl', 'apt-get', 'apt', 'setpriv', 'sudo', 'curl']);

  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '[tools] ready');
  assert.equal(r.stderr, '');
  assert.equal(r.ran, '', 'no apt-get, curl, setpriv or sudo ran, and tmux and kubectl were only looked for');
  assert.deepEqual(r.left, [], 'no lock, state or install log: the installer never started');
});

test('the image has what have_tools looks for: tmux in its packages, kubectl at a PATH location', async() => {
  const { WORKSPACE_IMAGE_PACKAGES, WORKSPACE_IMAGE_KUBECTL } = await import('../workspace-image.mjs');
  const tools = fs.readFileSync(script, 'utf8');

  assert.ok(WORKSPACE_IMAGE_PACKAGES.includes('tmux'));
  assert.equal(path.dirname(WORKSPACE_IMAGE_KUBECTL.path), '/usr/local/bin', 'on every PATH a pod has');
  // Multi-user P3.2 added the shared copy (TOOLS_SHARED) beside TOOLS_NO_CLAUDE: either means claude is not installed here.
  assert.match(tools, /have_tools\(\) \{\n\s+command -v tmux >\/dev\/null 2>&1 &&\n\s+\{ \[ "\$\{TOOLS_NO_CLAUDE:-0\}" = 1 \] \|\| \[ -n "\$\{TOOLS_SHARED:-\}" \] \|\| have_claude; \} &&\n\s+command -v kubectl >\/dev\/null 2>&1\n\}/,
    'have_tools still asks for exactly tmux and kubectl when claude is not wanted');
});
