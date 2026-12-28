// node-busy.mjs: what the scripts that wait for a busy node ask. It was the load average, which counts threads that use
// no processor: it read 32 on twelve processors, three quarters of them idle, while workspaces were frozen. The live
// build and a release waited minutes for that node, and a hung Chromium on it was taken for a starved one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NODE_BUSY_PERCENT, NODE_BUSY_SH } from '../node-busy.mjs';
import { RELEASE_RUNNER_BUILD } from '../dev-api/release-runner.mjs';
import { LIVE_BUILD_SCRIPT } from '../live-tool.mjs';
import { SHARED_BROWSER_PROBES } from '../shared-browser-install.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHELLS = ['/bin/sh', '/bin/bash'];
// user nice system idle iowait irq softirq steal guest guest_nice, as a node that has been up for weeks has them.
const BEFORE = [305955318, 10241165, 295879198, 2335772413, 10233399, 0, 9576195, 0, 0, 0];

/** `script` under `shell`, on a node whose processors did `ticks` more while it slept. */
function run(t, shell, script, ticks = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-busy-'));
  const stat = path.join(dir, 'stat');
  const line = (numbers) => `cpu  ${ numbers.join(' ') }\ncpu0 1 1 1 1 1 1 1 1 1 1\nintr 5\n`;

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (ticks) {
    fs.writeFileSync(stat, line(BEFORE));
    fs.writeFileSync(path.join(dir, 'next'), line(BEFORE.map((n, i) => n + (ticks[i] || 0))));
  }
  fs.writeFileSync(path.join(dir, 'sleep'), `#!/bin/sh\necho "$1" > ${ dir }/slept\n[ -f ${ dir }/next ] && mv ${ dir }/next ${ stat }\nexit 0\n`, { mode: 0o755 });
  const { stdout } = spawnSync(shell, ['-c', `set -u\n${ NODE_BUSY_SH.replaceAll('/proc/stat', stat) }\n${ script }`], { encoding: 'utf8', env: { PATH: `${ dir }:/usr/bin:/bin` } });

  return stdout.trim();
}

const ASK = 'if cpu_busy; then echo "busy $used"; else echo "free $used"; fi';

test('a node is busy by what its processors did in the two seconds it is looked at', (t) => {
  assert.equal(NODE_BUSY_PERCENT, 90);
  for (const shell of SHELLS) {
    assert.equal(run(t, shell, ASK, [400, 0, 176, 1824]), 'free 24', `${ shell }: the node of 2026-12-28, whose load average was 32`);
    assert.equal(run(t, shell, ASK, [2000, 0, 159, 241]), 'free 89');
    assert.equal(run(t, shell, ASK, [2000, 0, 160, 240]), 'busy 90');
    assert.equal(run(t, shell, ASK, [2400]), 'busy 100');
    assert.equal(run(t, shell, ASK, [800, 400, 400, 200, 0, 200, 200, 200]), 'busy 91', 'niced work, the kernel\'s, and what another machine took count');
    assert.equal(run(t, shell, ASK, [240, 0, 0, 160, 2000]), 'free 10', 'waiting for a disk is not a processor in use');
  }
});

test('figures that cannot be read, or that did not move, hold nothing up', (t) => {
  for (const shell of SHELLS) {
    assert.equal(run(t, shell, ASK), 'free 0');
    assert.equal(run(t, shell, ASK, []), 'free 0');
  }
});

test('on this machine it answers a percentage', () => {
  for (const shell of SHELLS) {
    const used = spawnSync(shell, ['-c', `${ NODE_BUSY_SH }\nt=$(cpu_ticks); sleep 0.3; cpu_used "$t"`], { encoding: 'utf8' }).stdout.trim();

    assert.ok(/^\d+$/.test(used) && Number(used) <= 100, used);
  }
});

test('every script that asks how busy the node is asks this, and nothing asks for the load average', () => {
  const apps = fs.readFileSync(path.join(PKG, 'apps.ts'), 'utf8');
  const serve = apps.slice(apps.indexOf('const WORKSPACE_SERVE = ['), apps.indexOf('].join(\'\\n\');', apps.indexOf('const WORKSPACE_SERVE = [')));

  assert.match(serve, /\n {2}NODE_BUSY_SH,\n/);
  assert.match(serve, /while \[ "\$waited" -lt 300 \] && cpu_busy; do/);
  for (const script of [RELEASE_RUNNER_BUILD, LIVE_BUILD_SCRIPT, SHARED_BROWSER_PROBES.livenessProbe.exec.command[2]]) {
    assert.ok(script.includes(NODE_BUSY_SH));
  }
  for (const file of fs.readdirSync(PKG, { recursive: true })) {
    if (/\.(ts|mjs|js|vue|sh)$/.test(file) && !/^(tests|node_modules|\.shell)\/|\.generated\./.test(file)) {
      assert.doesNotMatch(fs.readFileSync(path.join(PKG, file), 'utf8'), /\/proc\/loadavg|\bloadavg\(/, file);
    }
  }
});
