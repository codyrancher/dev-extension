// What phase 6 of multi-user (designs/multi-user/phase6-plan.md) added to the three shipped services,
// summed from the records in mu-p6-sizes/: one per wave or builder.
// after-p5b-share.mjs adds these sums beside phases 1 to 5, so every pin that already measures out what came after
// Phase 5b measures phase 6 out too.
// Not a test file itself.
import p6_w1_a from './mu-p6-sizes/p6-w1-a.mjs';
import p6_w1_c from './mu-p6-sizes/p6-w1-c.mjs';
import p6_w2_a from './mu-p6-sizes/p6-w2-a.mjs';
import p6_w2_b from './mu-p6-sizes/p6-w2-b.mjs';

/** Every record, by its wave and builder. */
export const MU_P6_STEPS = {
  'P6 W1 A': p6_w1_a,
  'P6 W1 C': p6_w1_c,
  'P6 W2 A': p6_w2_a,
  'P6 W2 B': p6_w2_b,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const MU_P6 = Object.values(MU_P6_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
