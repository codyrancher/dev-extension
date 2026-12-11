// What phase 3 of multi-user (designs/multi-user/phase3-plan.md, steps P3.0 to P3.13) added to the three shipped
// services, summed from the records in mu-p3-sizes/: one per step, or one per builder where several build a step.
// after-p5b-share.mjs adds these sums beside phases 1 and 2, so every pin that already measures out what came after
// Phase 5b measures phase 3 out too. Started by builder B in wave 1 for P3.5's record; P3.0 (D) takes the index over.
// Not a test file itself.
import p3_1_c from './mu-p3-sizes/p3-1-c.mjs';
import p3_2_a from './mu-p3-sizes/p3-2-a.mjs';
import p3_2_a_tools from './mu-p3-sizes/p3-2-a-tools.mjs';
import p3_3_a from './mu-p3-sizes/p3-3-a.mjs';
import p3_3_a_users from './mu-p3-sizes/p3-3-a-users.mjs';
import p3_3_a_drawer from './mu-p3-sizes/p3-3-a-drawer.mjs';
import p3_3_a_pod_ready from './mu-p3-sizes/p3-3-a-pod-ready.mjs';
import p3_4_a from './mu-p3-sizes/p3-4-a.mjs';
import p3_4_c from './mu-p3-sizes/p3-4-c.mjs';
import p3_5_a from './mu-p3-sizes/p3-5-a.mjs';
import p3_5_b from './mu-p3-sizes/p3-5-b.mjs';
import p3_6_c from './mu-p3-sizes/p3-6-c.mjs';
import p3_7_a from './mu-p3-sizes/p3-7-a.mjs';
import p3_8_c from './mu-p3-sizes/p3-8-c.mjs';
import p3_9_a from './mu-p3-sizes/p3-9-a.mjs';
import p3_9_a_seed from './mu-p3-sizes/p3-9-a-seed.mjs';
import p3_10_a from './mu-p3-sizes/p3-10-a.mjs';
import p3_10_a_ids from './mu-p3-sizes/p3-10-a-ids.mjs';
import p3_12_a from './mu-p3-sizes/p3-12-a.mjs';
import p3_12_c from './mu-p3-sizes/p3-12-c.mjs';
import p3_13_b from './mu-p3-sizes/p3-13-b.mjs';
import p3_13_c_borrowed from './mu-p3-sizes/p3-13-c-borrowed.mjs';
import p3_r1_deepen_b from './mu-p3-sizes/p3-r1-deepen-b.mjs';

/** Every record, by its step, and by its builder where a step is shared ('P3.5 B'). */
export const MU_P3_STEPS = {
  'P3.1 C': p3_1_c,
  'P3.2 A': p3_2_a,
  'P3.2 A (tools)': p3_2_a_tools,
  'P3.3 A': p3_3_a,
  'P3.3 A (users)': p3_3_a_users,
  'P3.3 A (drawer)': p3_3_a_drawer,
  'P3.3 A (pod ready)': p3_3_a_pod_ready,
  'P3.4 A': p3_4_a,
  'P3.4 C': p3_4_c,
  'P3.5 A': p3_5_a,
  'P3.5 B': p3_5_b,
  'P3.6 C': p3_6_c,
  'P3.7 A': p3_7_a,
  'P3.8 C': p3_8_c,
  'P3.9 A': p3_9_a,
  'P3.9 A (seed)': p3_9_a_seed,
  'P3.10 A': p3_10_a,
  'P3.10 A (ids)': p3_10_a_ids,
  'P3.12 A': p3_12_a,
  'P3.12 C': p3_12_c,
  'P3.13 B': p3_13_b,
  'P3.13 C (borrowed)': p3_13_c_borrowed,
  'R1 proof B (deepen)': p3_r1_deepen_b,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const MU_P3 = Object.values(MU_P3_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
