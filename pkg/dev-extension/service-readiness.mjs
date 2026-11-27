// Whether one of Dev's services is really running, from what the cluster says about it: its
// Deployment, its pods and, for ui-aggregator-api, its APIService. One rule for the two places that
// ask: an admin's page after it installs (install-readiness.ts), and dev-api's GET /system/health,
// which every person's page reads (dev-api/system-health.mjs).
//
// Before this, a setup row read "ready" when the function that created the object returned, so the
// bar could reach 100% with nothing running (install-onboarding F7). These read the result instead.
//
// A plain module with no imports: dev-api inlines it (scripts/gen-dev-api.mjs), so every top-level
// name starts with `serviceReadiness`/`SERVICE_READINESS_`.

/** Container reasons that will not clear by waiting: the pod needs something fixed first. */
const SERVICE_READINESS_BROKEN = /ImagePullBackOff|ErrImagePull|InvalidImageName|CrashLoopBackOff|CreateContainerConfigError|CreateContainerError|RunContainerError/;

/** Reasons every healthy start passes through, which say nothing about trouble. */
const SERVICE_READINESS_NORMAL = /^(?:ContainerCreating|PodInitializing)$/;

/**
 * Why a Deployment's pods are not running, in a line, or '' when nothing stands out: a container's
 * waiting reason (ImagePullBackOff, CrashLoopBackOff), a container that keeps restarting, or a pod
 * the scheduler could not place (`Pending: 0/1 nodes are available: Insufficient memory`).
 */
export function serviceReadinessReason(pods) {
  for (const pod of pods || []) {
    if (pod?.metadata?.deletionTimestamp) {
      continue;
    }
    const statuses = [...(pod?.status?.initContainerStatuses || []), ...(pod?.status?.containerStatuses || [])];

    for (const cs of statuses) {
      const waiting = cs?.state?.waiting;

      if (waiting?.reason && !SERVICE_READINESS_NORMAL.test(waiting.reason)) {
        return `${ waiting.reason }${ waiting.message ? `: ${ String(waiting.message).slice(0, 160) }` : '' }`;
      }
      const last = cs?.lastState?.terminated;

      if ((cs?.restartCount || 0) >= 3 && last?.reason) {
        return `restarted ${ cs.restartCount } times (last: ${ last.reason }${ last.exitCode !== undefined ? `, exit ${ last.exitCode }` : '' })`;
      }
    }
    const unscheduled = (pod?.status?.conditions || []).find((c) => c?.type === 'PodScheduled' && c?.status === 'False');

    if (unscheduled) {
      return `Pending: ${ String(unscheduled.message || unscheduled.reason || 'not scheduled').slice(0, 200) }`;
    }
  }

  return '';
}

/**
 * One Deployment's state: `ready` (a pod is Available, even while a roll is under way, since the old
 * pod keeps serving), `starting` (no pod is Available yet, and nothing says it will not be), `down`
 * (scaled to nothing, or a pod reason that waiting will not clear) or `missing` (no Deployment).
 * `reason` is the pods' trouble, kept for a ready service too, where it is a roll that is not taking;
 * `rolling` says a ready service is still moving onto a new template.
 */
export function serviceReadinessOf(deployment, pods) {
  if (!deployment) {
    return { state: 'missing', reason: 'not created yet' };
  }
  const desired = deployment.spec?.replicas ?? 1;

  if (desired === 0) {
    return { state: 'down', reason: 'scaled to 0 replicas' };
  }
  const reason = serviceReadinessReason(pods);
  const available = (deployment.status?.conditions || []).find((c) => c?.type === 'Available');

  const status = deployment.status || {};
  // A roll under way: the new pods are not all up yet, or the controller has not seen the change.
  const rolling = (status.updatedReplicas || 0) < desired || (status.replicas || 0) > (status.updatedReplicas || 0) ||
    (status.observedGeneration || 0) < (deployment.metadata?.generation || 0);

  if ((status.availableReplicas || 0) >= 1 && available?.status !== 'False') {
    return { state: 'ready', reason, rolling };
  }
  if (reason && SERVICE_READINESS_BROKEN.test(reason)) {
    return { state: 'down', reason };
  }

  return { state: 'starting', reason: reason || ((pods || []).length ? 'waiting for its pod to be Ready' : 'waiting for a pod to be created') };
}

/** An APIService's state from its Available condition: `ready`, `down` (with the apiserver's reason), or `missing`. */
export function serviceReadinessApiService(apiService) {
  if (!apiService) {
    return { state: 'missing', reason: 'not registered' };
  }
  const available = (apiService.status?.conditions || []).find((c) => c?.type === 'Available');

  if (available?.status === 'True') {
    return { state: 'ready', reason: '' };
  }

  return { state: available ? 'down' : 'starting', reason: String(available?.message || available?.reason || 'not available yet').slice(0, 200) };
}
