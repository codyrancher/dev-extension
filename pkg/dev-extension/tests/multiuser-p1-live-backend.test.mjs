// Multi-user phase 1, step P1.1: the dormant live-backend door, closed. dev-api's loader ran a server out of
// lte-live's `.live/backend` by default, and so did the agent pod's state-api; any workspace pod can write that tree,
// and dev-api runs as root with the cluster's rights. Neither had ever been used, so each now takes a live backend
// only where an env var nothing sets says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { gzipBase64 } from '../../../scripts/server-bundle.mjs';
import { DEV_API_LOADER } from './dev-api-shipped.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');

test('the shipped loader names no live tree of its own: only DEV_API_LIVE_DIR is one', () => {
  assert.doesNotMatch(DEV_API_LOADER, /lte-live|\.live\/backend/);
  assert.match(DEV_API_LOADER, /const lr = process\.env\.DEV_API_LIVE_DIR \|\| "";|const lr = process\.env\.DEV_API_LIVE_DIR \|\| '';/);
});

test('without DEV_API_LIVE_DIR the loader runs its own payload, in its own process, and reads no live tree', async(t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p1-loader-'));
  const mount = path.join(base, 'seed');
  const tmp = path.join(base, 'tmp');
  const marker = path.join(base, 'running.json');

  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(mount, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(mount, 'server.mjs'), DEV_API_LOADER);
  fs.writeFileSync(path.join(mount, 'server.mjs.gz.b64'), gzipBase64([
    'import fs from "node:fs";',
    `fs.writeFileSync(${ JSON.stringify(marker) }, JSON.stringify({ pid: process.pid, worker: process.env.DEV_API_WORKER || "", channel: process.env.DEV_API_LIVE_CHANNEL || "" }));`,
  ].join('\n')));
  const env = { ...process.env, TMPDIR: tmp };

  delete env.DEV_API_LIVE_DIR;
  delete env.DEV_API_WORKER;
  const proc = spawn(process.execPath, [path.join(mount, 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const code = await new Promise((resolve) => proc.on('exit', resolve));
  const ran = JSON.parse(fs.readFileSync(marker, 'utf8'));

  assert.equal(code, 0);
  assert.equal(ran.pid, proc.pid, 'imported in the loader\'s own process: no supervisor, so no live build to swap to');
  assert.equal(ran.worker, '');
  assert.equal(ran.channel, '');
});

test('state-api takes a live seed only behind STATE_API_LIVE_SEED, which nothing sets', () => {
  const script = fs.readFileSync(path.join(PKG, 'seed', 'agent', 'state-api.sh'), 'utf8');
  const line = script.split('\n').find((l) => l.includes('.live/backend/seed'));

  assert.match(line, /^\[ -n "\$\{STATE_API_LIVE_SEED:-\}" \] && /);
  // The line itself, over a live tree of the test's own that would be taken if the flag were set.
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p1-state-api-'));
  const live = path.join(base, '.live', 'backend');

  try {
    fs.mkdirSync(path.join(live, 'seed'), { recursive: true });
    fs.writeFileSync(path.join(live, 'seed', 'state-api.mjs'), '');
    fs.writeFileSync(path.join(live, 'seed', 'status.json'), '{"state": "ok"}');
    const run = (flag) => spawnSync('sh', ['-c', `SEED=/seed\n${ line.replaceAll('/workspaces/lte-live/.live/backend', live) }\necho "$SEED"`], {
      env: { PATH: process.env.PATH, ...(flag ? { STATE_API_LIVE_SEED: '1' } : {}) }, encoding: 'utf8',
    }).stdout.trim();

    assert.equal(run(false), '/seed');
    assert.equal(run(true), path.join(live, 'seed'), 'the gate is the only thing that changed');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  // And nothing in the package names it but the script itself (and the seed bundle and tests that carry it).
  const naming = spawnSync('grep', ['-rl', 'STATE_API_LIVE_SEED', PKG, '--include=*.ts', '--include=*.mjs', '--include=*.sh', '--include=*.vue', '--include=*.yaml'], { encoding: 'utf8' }).stdout
    .split('\n').filter((f) => f && !/(seed\/agent\/state-api\.sh|\.generated\.ts|\/tests\/[^/]+)$/.test(f));

  assert.deepEqual(naming, []);
});
