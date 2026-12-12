// What phase 4 of multi-user (designs/multi-user/phase4-plan.md, steps P4.1 to P4.10) added to the three shipped
// services, summed from the records in mu-p4-sizes/: one per wave or builder.
// after-p5b-share.mjs adds these sums beside phases 1 to 3, so every pin that already measures out what came after
// Phase 5b measures phase 4 out too.
// Not a test file itself.
import p4_w1_a from './mu-p4-sizes/p4-w1-a.mjs';
import p4_w1_b from './mu-p4-sizes/p4-w1-b.mjs';
import p4_w23_a from './mu-p4-sizes/p4-w23-a.mjs';
import p4_11_r2 from './mu-p4-sizes/p4-11-r2.mjs';

/** Every record, by its wave and builder. */
export const MU_P4_STEPS = {
  'P4 W1 A':    p4_w1_a,
  'P4 W1 B':    p4_w1_b,
  'P4 W2+3 A':  p4_w23_a,
  'P4.11 R2':   p4_11_r2,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const MU_P4 = Object.values(MU_P4_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
