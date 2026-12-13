// What phase 5 of multi-user (designs/multi-user/phase5-plan.md) added to the three shipped services,
// summed from the records in mu-p5-sizes/: one per wave or builder.
// after-p5b-share.mjs adds these sums beside phases 1 to 4, so every pin that already measures out what came after
// Phase 5b measures phase 5 out too.
// Not a test file itself.
import p5_w1_a from './mu-p5-sizes/p5-w1-a.mjs';
import p5_w2_a from './mu-p5-sizes/p5-w2-a.mjs';
import p5_w2_b from './mu-p5-sizes/p5-w2-b.mjs';
import p5_12_r2 from './mu-p5-sizes/p5-12-r2.mjs';

/** Every record, by its wave and builder. */
export const MU_P5_STEPS = {
  'P5 W1 A':  p5_w1_a,
  'P5 W2 A':  p5_w2_a,
  'P5 W2 B':  p5_w2_b,
  'P5.12 R2': p5_12_r2,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const MU_P5 = Object.values(MU_P5_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
