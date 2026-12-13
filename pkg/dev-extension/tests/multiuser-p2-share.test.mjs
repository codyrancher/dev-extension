// Multi-user phase 2, P2.0 (designs/multi-user/phase2-plan.md): the size records every other step writes into, and
// the soft line the phase moves dev-api's pins to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MU_P1 } from './multiuser-p1-share.mjs';
import { MU_P2, MU_P2_STEPS } from './multiuser-p2-share.mjs';
import { MU_P3 } from './multiuser-p3-share.mjs';
import { MU_P4 } from './multiuser-p4-share.mjs';
import { MU_P5 } from './multiuser-p5-share.mjs';
import { MU_P6 } from './multiuser-p6-share.mjs';
import { LH_P2 } from './live-hooks-p2-share.mjs';
import { LH_P3 } from './live-hooks-p3-share.mjs';
import { LH_P4 } from './live-hooks-p4-share.mjs';
import { LH_P5 } from './live-hooks-p5-share.mjs';
import { AFTER_P5B_SCATTERED, AFTER_P5B_AGGREGATOR, AFTER_P5B_EXT_SCATTERED } from './after-p5b-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVICES = ['devApi', 'aggregator', 'extApi'];

// Who builds each step (the plan's section 6.4). A step with one builder has one record; a shared step has one per
// builder, so two builders recording at once never write the same file.
const BUILDERS = {
  0: 'D', 1: 'ABC', 2: 'ABC', 3: 'ACD', 4: 'A', 5: 'C', 6: 'A', 7: 'ABC',
  8: 'A', 9: 'A', 10: 'A', 11: 'ABD', 12: 'A', 13: 'B', 14: 'D', 15: 'ABCD',
  // Not a step of the plan: R1's fix, after R1 was installed (handoffs/r1-release-proof.md).
  R1: 'C',
};

const recordFile = (step) => `p2-${ step.slice(3).replace(' ', '-').toLowerCase() }.mjs`;

test('every step of phase 2, and every builder of a shared one, has its own size record', () => {
  const wanted = Object.entries(BUILDERS).flatMap(([n, who]) => (who.length > 1 ? [...who].map((b) => `P2.${ n } ${ b }`) : [`P2.${ n }`]));
  const files = fs.readdirSync(path.join(here, 'mu-p2-sizes')).filter((f) => f.endsWith('.mjs')).sort();

  assert.deepEqual(Object.keys(MU_P2_STEPS).sort(), wanted.sort(), 'the sum reads one record per step, or per builder of a shared step');
  assert.deepEqual(files, Object.keys(MU_P2_STEPS).map(recordFile).sort(), 'a file in mu-p2-sizes/ that the sum does not read, or a record with no file');
});

test('each record holds three whole byte counts', () => {
  for (const [step, sizes] of Object.entries(MU_P2_STEPS)) {
    assert.deepEqual(Object.keys(sizes).sort(), [...SERVICES].sort(), `${ step } records devApi, aggregator and extApi`);
    for (const k of SERVICES) {
      assert.ok(Number.isInteger(sizes[k]), `${ step }'s ${ k } is a whole number of bytes`);
    }
  }
});

test('the sums are what the records add up to, and the after-Phase-5b shares carry them after phase 1\'s', () => {
  for (const k of SERVICES) {
    assert.equal(MU_P2[k], Object.values(MU_P2_STEPS).reduce((n, s) => n + s[k], 0));
  }
  // Phase 3's sums follow phase 2's (multiuser-p3-share.mjs).
  assert.equal(AFTER_P5B_SCATTERED, 71_900 + MU_P1.devApi + MU_P2.devApi + MU_P3.devApi + MU_P4.devApi + MU_P5.devApi + MU_P6.devApi + LH_P2.devApi + LH_P3.devApi + LH_P4.devApi + LH_P5.devApi);
  assert.equal(AFTER_P5B_AGGREGATOR, 548 + MU_P1.aggregator + MU_P2.aggregator + MU_P3.aggregator + MU_P4.aggregator + MU_P5.aggregator + MU_P6.aggregator + LH_P2.aggregator + LH_P3.aggregator + LH_P4.aggregator + LH_P5.aggregator);
  assert.equal(AFTER_P5B_EXT_SCATTERED, 2_750 + MU_P1.extApi + MU_P2.extApi + MU_P3.extApi + MU_P4.extApi + MU_P5.extApi + MU_P6.extApi + LH_P2.extApi + LH_P3.extApi + LH_P4.extApi + LH_P5.extApi);
});

test('P2.0 itself changes no shipped bundle, and the page-only halves record nothing', () => {
  assert.deepEqual({ ...MU_P2_STEPS['P2.0'] }, { devApi: 0, aggregator: 0, extApi: 0 });
  // B's halves of P2.1 and P2.2 are api.ts and node-folders.mjs, which the page alone carries.
  assert.deepEqual({ ...MU_P2_STEPS['P2.1 B'] }, { devApi: 0, aggregator: 0, extApi: 0 });
  assert.deepEqual({ ...MU_P2_STEPS['P2.2 B'] }, { devApi: 0, aggregator: 0, extApi: 0 });
});

// The seven pins of dev-api's soft line (coordinator decision 5): P2.0 moved the six live dev ones, and A's wave 1
// moved refactor-step21's when its own bytes crossed 520,000. Multi-user phase 3 moved all seven to 640,000 (its
// decision 11) when R1's wave 3 crossed 590,000. Multi-user phase 5 moved all seven to 700,000 (Q1, 2026-12-12).
// Live hooks phase 2 moved all seven to 760,000 (LH2.0, 2026-12-13).
const PINS = ['livedev-phase0b', 'livedev-phase1', 'livedev-phase3', 'livedev-phase5a', 'livedev-phase5b', 'livedev-phase5c', 'refactor-step21'];

test('the seven soft-line pins say 760,000 and why, and none still says 700,000, 640,000, 590,000 or 520,000', () => {
  for (const pin of PINS) {
    const src = fs.readFileSync(path.join(here, `${ pin }.test.mjs`), 'utf8');

    assert.ok(src.includes('assert.ok(devApiAsSent() < 760_000,'), `${ pin } holds dev-api under 760,000`);
    assert.ok(src.includes('Live hooks phase 2 (LH2.0, 2026-12-13)'), `${ pin } says why`);
    assert.ok(!src.includes('devApiAsSent() < 700_000') && !src.includes('devApiAsSent() < 640_000') && !src.includes('devApiAsSent() < 590_000') && !src.includes('devApiAsSent() < 520_000'), `${ pin } no longer holds it under an older line`);
    assert.ok(src.includes('about 515,700 before multi-user phase 2, about 581,000 after it'), `${ pin }'s message says where phase 2 starts and ends`);
  }
});
