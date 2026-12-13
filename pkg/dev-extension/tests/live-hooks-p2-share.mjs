// What Live Hooks Phase 2 (designs/live-hooks/phase2-plan.md) added to the three shipped services,
// summed from the records in lh-p2-sizes/: one per builder.
// after-p5b-share.mjs adds these sums beside multi-user phases 1 to 6, so every pin that already measures out
// what came after Phase 5b measures Live Hooks Phase 2 out too.
// Not a test file itself.
import lh2_a from './lh-p2-sizes/lh2-a.mjs';
import lh2_b from './lh-p2-sizes/lh2-b.mjs';

/** Every record, by its builder. */
export const LH_P2_STEPS = {
  'LH2 A': lh2_a,
  'LH2 B': lh2_b,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const LH_P2 = Object.values(LH_P2_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
