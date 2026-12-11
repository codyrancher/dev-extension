// What phase 2 of multi-user (designs/multi-user/phase2-plan.md, steps P2.0 to P2.15) added to the three shipped
// services, summed from the records in mu-p2-sizes/: one per step, or one per builder where several build a step.
// after-p5b-share.mjs adds these sums to its own beside phase 1's, so every pin that already measures out what came
// after Phase 5b measures phase 2 out too.
// Not a test file itself.
import p2_0 from './mu-p2-sizes/p2-0.mjs';
import p2_1_a from './mu-p2-sizes/p2-1-a.mjs';
import p2_1_b from './mu-p2-sizes/p2-1-b.mjs';
import p2_1_c from './mu-p2-sizes/p2-1-c.mjs';
import p2_2_a from './mu-p2-sizes/p2-2-a.mjs';
import p2_2_b from './mu-p2-sizes/p2-2-b.mjs';
import p2_2_c from './mu-p2-sizes/p2-2-c.mjs';
import p2_3_a from './mu-p2-sizes/p2-3-a.mjs';
import p2_3_c from './mu-p2-sizes/p2-3-c.mjs';
import p2_3_d from './mu-p2-sizes/p2-3-d.mjs';
import p2_4 from './mu-p2-sizes/p2-4.mjs';
import p2_5 from './mu-p2-sizes/p2-5.mjs';
import p2_6 from './mu-p2-sizes/p2-6.mjs';
import p2_7_a from './mu-p2-sizes/p2-7-a.mjs';
import p2_7_b from './mu-p2-sizes/p2-7-b.mjs';
import p2_7_c from './mu-p2-sizes/p2-7-c.mjs';
import p2_8 from './mu-p2-sizes/p2-8.mjs';
import p2_9 from './mu-p2-sizes/p2-9.mjs';
import p2_10 from './mu-p2-sizes/p2-10.mjs';
import p2_11_a from './mu-p2-sizes/p2-11-a.mjs';
import p2_11_b from './mu-p2-sizes/p2-11-b.mjs';
import p2_11_d from './mu-p2-sizes/p2-11-d.mjs';
import p2_12 from './mu-p2-sizes/p2-12.mjs';
import p2_13 from './mu-p2-sizes/p2-13.mjs';
import p2_14 from './mu-p2-sizes/p2-14.mjs';
import p2_15_a from './mu-p2-sizes/p2-15-a.mjs';
import p2_15_b from './mu-p2-sizes/p2-15-b.mjs';
import p2_15_c from './mu-p2-sizes/p2-15-c.mjs';
import p2_15_d from './mu-p2-sizes/p2-15-d.mjs';
import p2_r1 from './mu-p2-sizes/p2-r1.mjs';

/** Every record, by its step, and by its builder where a step is shared ('P2.1 A'). */
export const MU_P2_STEPS = {
  'P2.0':   p2_0,
  'P2.1 A': p2_1_a,
  'P2.1 B': p2_1_b,
  'P2.1 C': p2_1_c,
  'P2.2 A': p2_2_a,
  'P2.2 B': p2_2_b,
  'P2.2 C': p2_2_c,
  'P2.3 A': p2_3_a,
  'P2.3 C': p2_3_c,
  'P2.3 D': p2_3_d,
  'P2.4':   p2_4,
  'P2.5':   p2_5,
  'P2.6':   p2_6,
  'P2.7 A': p2_7_a,
  'P2.7 B': p2_7_b,
  'P2.7 C': p2_7_c,
  'P2.8':   p2_8,
  'P2.9':   p2_9,
  'P2.10':  p2_10,
  'P2.11 A':p2_11_a,
  'P2.11 B':p2_11_b,
  'P2.11 D':p2_11_d,
  'P2.12':  p2_12,
  'P2.13':  p2_13,
  'P2.14':  p2_14,
  'P2.15 A':p2_15_a,
  'P2.15 B':p2_15_b,
  'P2.15 C':p2_15_c,
  'P2.15 D':p2_15_d,
  // R1's fix (0.3.909's release failed under enforce): handoffs/r1-release-proof.md.
  'P2.R1':  p2_r1,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const MU_P2 = Object.values(MU_P2_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
