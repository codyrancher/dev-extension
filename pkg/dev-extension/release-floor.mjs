// Go back past multi-user phase 1 (designs/multi-user/reviews/phase1-design.md, section 7).
//
// The first phase 1 release (R1) leaves things behind that a Go back does not take away and that an older release
// cannot work with: NetworkPolicies an older dev-api neither knows nor removes, trees set up with the Rancher helper,
// and later the migrations (values in their own Secret, tokens behind a helper). So once this Rancher has run R1 or
// any release after it, no version older than R1 is offered: not by Go back, and not by the automatic rollback.
// Phase 1 releases differ only by flags, so going back between them stays offered.
//
// One constant, R1's version, read by the page (release-updates.mjs) and by whatever picks the automatic rollback's
// version. Plain JavaScript, every top-level name starting with `releasePhase1` or `RELEASE_PHASE1_`, so dev-api's
// generator can inline it beside everything else.

/** R1: the version the first phase 1 release ships as. 0.3.895 is the newest release without phase 1. */
export const RELEASE_PHASE1_R1 = '0.3.896';

const RELEASE_PHASE1_VERSION = /^\d+\.\d+\.\d+$/;

/** Negative when `a` is the earlier version, as release-install.mjs's compare (kept here so this module imports nothing). */
function releasePhase1Compare(a, b) {
  const left = String(a).split('.').map(Number);
  const right = String(b).split('.').map(Number);

  for (let i = 0; i < 3; i++) {
    if ((left[i] || 0) !== (right[i] || 0)) {
      return (left[i] || 0) - (right[i] || 0);
    }
  }

  return 0;
}

/**
 * The oldest version that may be offered, from every version this Rancher has run: R1 once any of them is R1 or
 * later, else '' (nothing is held back). What is not a version is ignored.
 */
export function releasePhase1Floor(ran = [], r1 = RELEASE_PHASE1_R1) {
  return (ran || []).some((v) => RELEASE_PHASE1_VERSION.test(String(v || '')) && releasePhase1Compare(v, r1) >= 0) ? r1 : '';
}

/** `versions` without those older than `floor`; all of them when there is no floor. Order is kept. */
export function releasePhase1Keep(versions = [], floor = '') {
  if (!floor) {
    return [...(versions || [])];
  }

  return (versions || []).filter((v) => RELEASE_PHASE1_VERSION.test(String(v || '')) && releasePhase1Compare(v, floor) >= 0);
}
