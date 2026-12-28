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
//     on a cluster where Dev was never set up, `needs-admin` for anybody else whose dev-api is not
//     answering at all) hold until dev-api answers this person.

/** How long each row usually takes, from a cold node: image pulls dominate. Twice this is stuck. */
// From P2's cold test Ranchers (2026-11-28): node:24 pulled in 18 to 28 s, the services Available at 30 to 40 s, the
// APIService at 33 to 67 s, the agent pod running at about 32 s, the shared browser's 1.1 GB at 68 to 87 s. Each is
// the slower run, since twice it is "taking longer than usual", and a cluster that already has Dev sees these rows
// while a release rolls its Deployments. No row that holds the gate says more than the header's "about 35 s" give or
// take five seconds (a cold reader read 60 s, 90 s and 3 min beside "usually about 35 s" and did not know which to
// trust); the APIService is retried every 5 s now, so it follows its pod.
// The templates row (`apps`) waits on its CRDs being established while the other rows' images pull: lap 6 of the
// fresh-install test (2026-12-05, a link throttled to 8 Mbit/s) had it Ready by itself at 51 s, called slow at 33 s, and
// Retry setup offered for a row that needed nothing (T4). A minute, so slow is two.
export const INSTALL_TYPICAL_MS = {
  cluster: 5_000,
  rbac:    5_000,
  extApi:  35_000,
  devApi:  35_000,
  uiAgg:   40_000,
  agent:   35_000,
  apps:    60_000,
  browser: 90_000,
  kept:    15_000,
};

/**
 * Every row that holds the gate is ready: the shared browser's does not (P2's R10, R14), and what an earlier Workbench
 * kept is asked for only after these.
 */
export function installSetupReady(steps) {
  const held = (steps || []).filter((s) => !s.optional && s.id !== 'kept');

  return held.length > 0 && held.every((s) => s.status === 'ready');
}

/** How long a failure lasts before the phase says degraded: a rolling restart's blips stay quiet. */
export const INSTALL_DEGRADED_GRACE_MS = 45_000;

/** The phases that wait on something outside this page: they hold until dev-api answers this person. */
export const INSTALL_WAITING = ['needs-consent', 'needs-admin'];

/** Problems that describe a normal rollout rather than a fault. */
const INSTALL_TRANSIENT = /^(?:waiting for |starting |restarting |rollout )/i;

/**
 * A row that has been running for more than twice its typical time. A row whose pod is downloading its image is not
 * (install-messages.mjs installDownloadOf): over a slow link that is waiting rightly, and the bell said "stuck" at a
 * browser still downloading (lap 3b's P4).
 */
export function installStepStuck(step, now) {
  const typical = step?.typicalMs || INSTALL_TYPICAL_MS[step?.id] || 60_000;

  return step?.status === 'running' && !step.downloading && step.startedAt > 0 && now - step.startedAt > 2 * typical;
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
 * The form of Finish `/system/health` says the cluster waits on: its `update.finish`, 'needed' or 'setup', '' for none
 * or for anything else (multi-user R2, P2.15: GET /me answers 409 until Finish, so the page reads this instead).
 */
export function installHealthFinish(health) {
  const form = health && typeof health === 'object' ? health.update?.finish : '';

  return form === 'needed' || form === 'setup' ? form : '';
}

/**
 * The next phase, and since when the install has been failing (0 when it is not), from `state`:
 * `{ phase, reachable, checked, steps, problems, writing, failingSince, setUp, finish, admin }` at time `now`.
 *
 * `finish` is GET /me's: the setup isn't finished, so a dev-api that answers is `needs-finish` until it is. A question
 * for an administrator (`whose`) is `needs-admin` for anyone else. A dev-api that does not answer keeps today's phases.
 */
export function installPhaseNext(state, now) {
  const s = state || {};
  const steps = s.steps || [];
  const running = steps.some((st) => st.status === 'running');
  const failing = installFailing(steps, s.problems, now);

  // An administrator's consent is the page's to wait for, whether or not dev-api answers: after Rancher's Uninstall and
  // a reinstall the earlier Dev's services still answer, and the card must still ask (P2's R31).
  if (s.phase === 'needs-consent') {
    return { phase: 'needs-consent', failingSince: 0 };
  }
  if (!s.reachable) {
    if (INSTALL_WAITING.includes(s.phase)) {
      return { phase: s.phase, failingSince: 0 };
    }
    // Set up before this load (`setUp`): an unanswered check is a slow link or a moment's restart, and the page draws
    // from what it has. A row that fails says so in the bell (inbox-items.mjs), with Open setup.
    if (s.setUp) {
      return { phase: s.phase === 'bootstrapping' ? 'idle' : s.phase, failingSince: 0 };
    }
    const bootstrapping = s.phase === 'bootstrapping' || (s.checked && (running || failing));

    return { phase: bootstrapping ? 'bootstrapping' : s.phase, failingSince: 0 };
  }
  if (s.finish) {
    return { phase: s.finish === 'whose' && s.admin === false ? 'needs-admin' : 'needs-finish', failingSince: 0 };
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
