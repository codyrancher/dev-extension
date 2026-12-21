// A navigation between two pages that watch the same path (C11, M=2's finding on 0.3.10037): the Workspaces page and a
// machine workspace's page both watch /me/machines, and a router push stops the one's watch and starts the other's in
// one flush. The socket's subscription never changed, so the hub sent nothing, and the machine page had no machines
// until one changed: its line read the folder whole ("/home/dev/proj-a"), with no user to shorten it by. events.ts
// itself, fed the hub's frames, in a child process (events-handover-rig.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

test('the page a navigation reaches has a path the page it left was watching, read once, with the footer remounted too; a new or returning path is the hub\'s', () => {
  const run = spawnSync(process.execPath, ['--no-warnings', path.join(here, 'events-handover-rig.mjs')], { encoding: 'utf8', timeout: 60_000 });
  const out = JSON.parse(String(run.stdout || '').trim().split('\n').at(-1) || 'null');

  assert.ok(out, `the rig said nothing: ${ String(run.stderr || '').slice(0, 400) }`);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.steps, [
    { step: 'first page', heard: 1, up: true },
    {
      step: 'next page', heard: ['dev'], reads: ['/me/machines'], frames: 0,
    },
    { step: 'a push', heard: 2 },
    { step: 'a new path', reads: 0, frames: 1 },
    { step: 'a second watcher', reads: 0 },
    {
      step: 'back later', reads: 0, frames: 1, named: true,
    },
    { step: 'a slow read', heard: ['fresh'] },
    {
      step: 'a remounted footer', footer: ['dev'], page: ['dev'], reads: ['/me/machines'], frames: 0,
    },
    { step: 'the footer alone remounted', heard: ['dev'], reads: 0 },
  ]);
});
