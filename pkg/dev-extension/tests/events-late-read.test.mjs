// A read that was asked for before something newer was heard, and answers after it. The page drew the older answer over
// the newer one, and with the socket up nothing corrected it until the next change: a card just marked done came back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rig = path.join(path.dirname(fileURLToPath(import.meta.url)), 'events-late-read-rig.mjs');
const run = spawnSync(process.execPath, ['--no-warnings', rig], { encoding: 'utf8', timeout: 60_000 });
const out = JSON.parse(String(run.stdout || '').trim().split('\n').at(-1) || 'null');

test('the rig ran', () => {
  assert.ok(out, `the rig said nothing: ${ String(run.stderr || '').slice(0, 400) }`);
  assert.deepEqual(out.errors, []);
});

test('of two reads, the one asked for last stands, whichever answers last', () => {
  assert.deepEqual(out.twoReads, ['later']);
});

test('a frame that overtook a read is not undone by its answer, and a nudge is then asked once more', () => {
  assert.deepEqual(out.overtaken, ['pushed']);
  assert.equal(out.askedAgain, 4);
  assert.deepEqual(out.after, ['after the change']);
});
