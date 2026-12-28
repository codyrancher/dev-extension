// The setup list of a workspace that waited in line, or was taken out and made later: its clock starts when it was let
// go on (`begunAt`) and not when it was asked for, which said "Make the workspace · 46 min" of one that took a minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SETUP_STAGE_USUAL, setupStageUsual, setupStageView } from '../setup-stage.mjs';

const T0 = Date.parse('2026-01-02T10:00:00.000Z');
const at = (minutes) => new Date(T0 + (minutes * 60_000)).toISOString();
const record = (over) => ({
  repo: 'acme/app', state: 'working', step: 'bundle', requestedAt: at(0), done: {}, ...over,
});
/** Each row as it is drawn `seconds` after `minutes`. */
const times = (it, minutes, seconds = 0) => setupStageView(it, { now: T0 + (minutes * 60_000) + (seconds * 1000) }).rows.map((row) => `${ row.state } ${ row.time }`.trim());

test('what waited 45 minutes is timed from when it began', () => {
  assert.equal(times(record({ begunAt: at(45) }), 45, 5)[0], 'running 5 s');
  assert.equal(times(record({}), 0, 5)[0], 'running 5 s', 'one that never waited has no begunAt');
  assert.equal(times(record({ begunAt: 'not a time' }), 0, 5)[0], 'running 5 s', 'and one that says no time is not taken for one');
  const made = record({ begunAt: at(45), step: 'prepare', done: { bundle: at(45.5), namespace: at(46), pod: at(47) } });

  assert.deepEqual(times(made, 47, 5).slice(0, 3), ['ok 1 min', 'ok 1 min', 'running 5 s']);
});

test('only its agent waited: what was made before has no time, and the row under way counts from when it went on', () => {
  const it = record({ begunAt: at(45), step: 'prepare', done: { bundle: at(1), namespace: at(1), pod: at(2) } });

  assert.deepEqual(times(it, 45, 5).slice(0, 3), ['ok', 'ok', 'running 5 s']);
});

test('a wait is not taken for how long a setup usually takes', () => {
  const done = (over, from) => ({ ...record(over), state: 'done', finishedAt: at(from + 3), done: { bundle: at(from + 1), namespace: at(from + 1), pod: at(from + 2) } });
  const usual = (history) => setupStageUsual(history, 'acme/app').rows.make;

  assert.equal(usual([done({ begunAt: at(45) }, 45)]), 60);
  assert.equal(usual([done({}, 0)]), 60);
  // Made before the wait: that says nothing of how long making one takes.
  assert.equal(usual([done({ begunAt: at(45) }, 0)]), SETUP_STAGE_USUAL.make);
});
