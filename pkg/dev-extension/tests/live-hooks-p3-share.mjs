// What Live Hooks Phase 3 (designs/live-hooks/phase3-plan.md) added to the three shipped services,
// summed from the records in lh-p3-sizes/: one per builder.
// after-p5b-share.mjs adds these sums beside multi-user phases 1 to 6 and Live Hooks Phase 2, so every pin
// that already measures out what came after Phase 5b measures Live Hooks Phase 3 out too.
// Not a test file itself.
import lh3_a from './lh-p3-sizes/lh3-a.mjs';

/** Every record, by its builder. */
export const LH_P3_STEPS = {
  'LH3 A': lh3_a,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const LH_P3 = Object.values(LH_P3_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
