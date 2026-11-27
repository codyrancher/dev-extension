// The setup gate's phase, from the install rows and whether dev-api answers: the rules install-state.ts
// applies, here so node tests run them (install-onboarding F8, F9, AC 7, 8, 10).
//
// What changed from the rules that lived in install-state.ts:
//   - "Updating cluster services" (`upgrading`) is shown only while something is really being written
//     and rolled (`writing`), not whenever an install row is running. Every admin page load runs the
//     rows, and a pass that finds everything current is a handful of reads; it used to flash the
//     banner on every load (F9).
//   - A row running for more than twice its typical time is `stuck`, which counts as a failure, so a
//     bootstrap waiting on an image that will never pull says so instead of spinning for ever (F8).
//   - The waiting phases a page can be in before anything is installed (`needs-consent` for an admin
//     on a cluster where Dev was never set up, `needs-admin` and `no-access` for everybody else) hold
//     until dev-api answers this person.

/** How long each row usually takes, from a cold node: image pulls dominate. Twice this is stuck. */
export const INSTALL_TYPICAL_MS = {
  rbac:   10_000,
  extApi: 90_000,
  devApi: 90_000,
  uiAgg:  60_000,
  agent:  180_000,
  apps:   30_000,
};

/** How long a failure lasts before the phase says degraded: a rolling restart's blips stay quiet. */
export const INSTALL_DEGRADED_GRACE_MS = 45_000;

/** The phases that wait on something outside this page: they hold until dev-api answers this person. */
export const INSTALL_WAITING = ['needs-consent', 'needs-admin', 'no-access'];

/** Problems that describe a normal rollout rather than a fault. */
const INSTALL_TRANSIENT = /^(?:waiting for |starting |restarting |rollout )/i;

/** A row that has been running for more than twice its typical time. */
export function installStepStuck(step, now) {
  const typical = step?.typicalMs || INSTALL_TYPICAL_MS[step?.id] || 60_000;

  return step?.status === 'running' && step.startedAt > 0 && now - step.startedAt > 2 * typical;
}

/** The recorded problems that are faults, as `[what, why]`. */
export function installPersistentProblems(problems) {
  return Object.entries(problems || {}).filter(([, why]) => why && !INSTALL_TRANSIENT.test(String(why).trim()));
}

/** Whether anything has failed: a failed row, a stuck one, or a recorded problem that is not a rollout's. */
export function installFailing(steps, problems, now) {
  return (steps || []).some((s) => s.status === 'failed' || installStepStuck(s, now)) || installPersistentProblems(problems).length > 0;
}

/**
 * The next phase, and since when the install has been failing (0 when it is not), from `state`:
 * `{ phase, reachable, checked, steps, problems, writing, failingSince }` at time `now`.
 */
export function installPhaseNext(state, now) {
  const s = state || {};
  const steps = s.steps || [];
  const running = steps.some((st) => st.status === 'running');
  const failing = installFailing(steps, s.problems, now);

  if (!s.reachable) {
    if (INSTALL_WAITING.includes(s.phase)) {
      return { phase: s.phase, failingSince: 0 };
    }
    const bootstrapping = s.phase === 'bootstrapping' || (s.checked && (running || failing));

    return { phase: bootstrapping ? 'bootstrapping' : s.phase, failingSince: 0 };
  }
  if (s.writing) {
    return { phase: 'upgrading', failingSince: 0 };
  }
  if (failing) {
    const since = s.failingSince || now;

    return { phase: s.phase === 'degraded' || now - since >= INSTALL_DEGRADED_GRACE_MS ? 'degraded' : 'ready', failingSince: since };
  }

  return { phase: 'ready', failingSince: 0 };
}
