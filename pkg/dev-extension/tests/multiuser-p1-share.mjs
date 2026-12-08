// What phase 1 of multi-user (designs/multi-user/phase1-plan.md, steps P1.0 to P1.13 with phase1-plan-rev1.md's
// splits) added to the three shipped services, summed from one file per step in mu-p1-sizes/. Each step's builder
// writes only its own file, so builders working at the same time never edit the same line; after-p5b-share.mjs adds
// these sums to its own, so every pin that already measures out what came after Phase 5b measures phase 1 out too,
// and keeps saying what it was written to say.
// Not a test file itself.
import p10 from './mu-p1-sizes/p1-0.mjs';
import p11 from './mu-p1-sizes/p1-1.mjs';
import p12 from './mu-p1-sizes/p1-2.mjs';
import p13 from './mu-p1-sizes/p1-3.mjs';
import p14 from './mu-p1-sizes/p1-4.mjs';
import p15 from './mu-p1-sizes/p1-5.mjs';
import p16 from './mu-p1-sizes/p1-6.mjs';
import p16a from './mu-p1-sizes/p1-6a.mjs';
import p16b from './mu-p1-sizes/p1-6b.mjs';
import p16c from './mu-p1-sizes/p1-6c.mjs';
import p17 from './mu-p1-sizes/p1-7.mjs';
import p18 from './mu-p1-sizes/p1-8.mjs';
import p19a from './mu-p1-sizes/p1-9a.mjs';
import p19b from './mu-p1-sizes/p1-9b.mjs';
import p110 from './mu-p1-sizes/p1-10.mjs';
import p111 from './mu-p1-sizes/p1-11.mjs';
import p112a from './mu-p1-sizes/p1-12a.mjs';
import p112b from './mu-p1-sizes/p1-12b.mjs';
import p113 from './mu-p1-sizes/p1-13.mjs';

/** Every step's record, by the step's name. */
export const MU_P1_STEPS = {
  'P1.0':   p10,
  'P1.1':   p11,
  'P1.2':   p12,
  'P1.3':   p13,
  'P1.4':   p14,
  'P1.5':   p15,
  'P1.6':   p16,
  'P1.6a':  p16a,
  'P1.6b':  p16b,
  'P1.6c':  p16c,
  'P1.7':   p17,
  'P1.8':   p18,
  'P1.9a':  p19a,
  'P1.9b':  p19b,
  'P1.10':  p110,
  'P1.11':  p111,
  'P1.12a': p112a,
  'P1.12b': p112b,
  'P1.13':  p113,
};

/** The three services' growth over every step: `{ devApi, aggregator, extApi }`. */
export const MU_P1 = Object.values(MU_P1_STEPS).reduce((sum, step) => ({
  devApi:     sum.devApi + step.devApi,
  aggregator: sum.aggregator + step.aggregator,
  extApi:     sum.extApi + step.extApi,
}), { devApi: 0, aggregator: 0, extApi: 0 });
