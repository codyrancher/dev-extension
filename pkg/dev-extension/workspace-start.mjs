// A workspace's start, read from its pod and the pod's events (designs/workspace-start, 2026-12-09).
//
// One reading for both sides of a start: dev-api, which restarts a start that stalls (once), and the
// workspace page, which draws the four steps. Pure: the caller reads the Deployment's replica count,
// the workspace's newest pod and that pod's events, and keeps the clock and the restart record.
// Inlined into dev-api's server.mjs (scripts/server-bundle.mjs), so every top-level name starts with
// `start`/`START_`.
//
//   step 'pod'        the Deployment wants a pod and there is none yet
//        'schedule'   the pod is there and not on a node yet
//        'images'     on a node, and an image is still to come
//        'containers' every image is there, and the workspace container is not running yet
//
// A start is over once the workspace container runs. Its dev server compiling, or its dependencies
// installing, is after that, and never a reason to restart.

/**
 * How long a step may take before the start is taking too long. `setup` is the containers step while a setup
 * container (an init container) runs: a preview's build, or the tree laid out before the workspace starts,
 * which takes minutes as a matter of course.
 */
export const START_LIMITS = {
  pod: 30_000, schedule: 60_000, images: 10 * 60_000, containers: 2 * 60_000, setup: 20 * 60_000,
};

/** The steps a restart can help: a pull that is still running, or one that failed, it cannot. */
export const START_RESTARTABLE = new Set(['pod', 'schedule', 'containers']);

/** Two reads this far apart, both taking too long at the same step, before dev-api restarts. */
export const START_CONFIRM_MS = 10_000;

const START_IMAGE_ERRORS = new Set(['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName', 'ErrImageNeverPull', 'RegistryUnavailable']);

function startTime(...values) {
  for (const v of values) {
    const t = v ? Date.parse(v) : NaN;

    if (Number.isFinite(t)) {
      return t;
    }
  }

  return 0;
}

function startEventTime(e) {
  return startTime(e?.lastTimestamp, e?.eventTime, e?.firstTimestamp, e?.metadata?.creationTimestamp);
}

function startEventFirst(e) {
  return startTime(e?.firstTimestamp, e?.eventTime, e?.lastTimestamp, e?.metadata?.creationTimestamp);
}

/** The image an image event names: `Pulling image "x"`, `Successfully pulled image "x" in…`, `Container image "x" already present…`. */
function startEventImage(e) {
  const m = /image "([^"]+)"/i.exec(String(e?.message || ''));

  return m ? m[1] : '';
}

/**
 * Whether the scheduler refused a pod for want of room, by its own sentence: that frees by itself, or by a pause. A taint,
 * a selector or a volume that is not there does not, and its words are the only clue there is.
 */
export function startNoRoom(message) {
  return /Insufficient |Too many pods/.test(String(message || ''));
}

/** The container the workspace is: `workspace` when there is one, else the first. */
function startMain(pod) {
  const names = (pod?.spec?.containers || []).map((c) => c.name);

  return names.includes('workspace') ? 'workspace' : names[0] || '';
}

/**
 * Where a start is. `replicas` is the Deployment's `spec.replicas`; `pod` the workspace's newest pod,
 * or null; `events` that pod's events (others are ignored); `startedAt` when this start, or its
 * restart, was asked for, which is all the first step has to time itself by; `logTail` the workspace
 * container's last lines, quoted when it keeps stopping.
 *
 * Answers `{ running, runningSince }` once it runs, `{ stopped: true }` with no replicas, and otherwise
 * `{ step, since, images: { pulled, total, pulling }, problem }`, `problem` being `{ cause, quote }` when
 * the cluster has said the start cannot go on as it is: `no-room` (the scheduler found too little left),
 * `unplaced` (it refused for another reason), `image` (a pull failed), `crash` (the container keeps
 * stopping). `quote` is the cluster's own words for the current step, when it has any.
 */
export function startReading({
  replicas = 0, pod = null, events = [], startedAt = 0, logTail = '', now = Date.now(),
} = {}) {
  if (!(replicas > 0)) {
    return { stopped: true };
  }
  if (!pod || pod.metadata?.deletionTimestamp) {
    return {
      step: 'pod', since: startedAt || now, images: null, problem: null, quote: '',
    };
  }
  const name = pod.metadata?.name;
  const mine = (events || []).filter((e) => !name || !e?.involvedObject?.name || e.involvedObject.name === name)
    .sort((a, b) => startEventTime(a) - startEventTime(b));
  const newest = (pred) => [...mine].reverse().find(pred);
  const last = mine.at(-1);
  const quote = last && last.type === 'Warning' ? String(last.message || '').trim() : '';
  const created = startTime(pod.metadata?.creationTimestamp) || now;
  const statuses = [...(pod.status?.initContainerStatuses || []), ...(pod.status?.containerStatuses || [])];
  const main = startMain(pod);
  const mainStatus = (pod.status?.containerStatuses || []).find((s) => s.name === main);

  if (pod.status?.phase === 'Running' && mainStatus?.state?.running) {
    return { running: true, runningSince: startTime(mainStatus.state.running.startedAt, pod.status?.startTime) || now };
  }

  // 2. Not on a node yet. The scheduler's reason, when it gives one, is the answer: a restart does not make room.
  const scheduled = (pod.status?.conditions || []).find((c) => c.type === 'PodScheduled');

  if (scheduled?.status !== 'True') {
    const failed = newest((e) => e.reason === 'FailedScheduling');
    const reason = String(failed?.message || (scheduled?.reason === 'Unschedulable' ? scheduled.message || '' : '')).trim();

    return {
      step: 'schedule', since: created, images: null, problem: reason ? { cause: startNoRoom(reason) ? 'no-room' : 'unplaced', quote: reason } : null, quote: reason,
    };
  }
  const scheduledAt = startTime(scheduled.lastTransitionTime) || created;

  // 3. The images: one per distinct image the pod's containers name.
  const images = [...new Set([...(pod.spec?.initContainers || []), ...(pod.spec?.containers || [])].map((c) => c.image).filter(Boolean))];
  const pulled = new Set();
  const pulling = new Set();

  for (const e of mine) {
    const image = startEventImage(e);

    if (!image) {
      continue;
    }
    if (e.reason === 'Pulled') {
      pulled.add(image);
      pulling.delete(image);
    } else if (e.reason === 'Pulling') {
      pulling.add(image);
    }
  }
  // A container that has started had its image, whatever the events kept.
  for (const s of statuses) {
    if ((s.state?.running || s.state?.terminated || s.imageID) && s.image) {
      pulled.add(images.find((i) => i === s.image || s.image.endsWith(`/${ i }`) || i.endsWith(`/${ s.image }`)) || s.image);
    }
  }
  const failedPull = statuses.find((s) => START_IMAGE_ERRORS.has(s.state?.waiting?.reason));

  if (failedPull) {
    const words = String(failedPull.state.waiting.message || newest((e) => e.reason === 'Failed' && startEventImage(e))?.message || failedPull.state.waiting.reason).trim();

    return {
      step: 'images', since: scheduledAt, images: { pulled: pulled.size, total: images.length, pulling: false }, problem: { cause: 'image', quote: `${ failedPull.image }: ${ words }` }, quote: words,
    };
  }
  const have = images.filter((i) => pulled.has(i)).length;
  const setupRunning = (pod.status?.initContainerStatuses || []).find((s) => s.state?.running);
  // A container that keeps stopping can't start, whichever image is still to come beside it.
  const crashing = statuses.find((s) => s.state?.waiting?.reason === 'CrashLoopBackOff') || (mainStatus && mainStatus.restartCount >= 2 && !mainStatus.state?.running ? mainStatus : null);

  if (crashing) {
    const tail = String(logTail || '').trim().split('\n').slice(-3).join('\n');
    const lastPull = newest((e) => e.reason === 'Pulled');

    return {
      step: 'containers', since: lastPull ? startEventTime(lastPull) : scheduledAt, images: { pulled: have, total: images.length, pulling: false }, problem: { cause: 'crash', quote: tail || String(crashing.state?.waiting?.message || crashing.lastState?.terminated?.reason || '').trim() }, quote,
    };
  }

  // A setup container at work is the start going on, whatever images are still to come after it.
  if (setupRunning) {
    return {
      step: 'containers', setup: true, since: startTime(setupRunning.state.running.startedAt) || scheduledAt, images: { pulled: have, total: images.length, pulling: false }, problem: null, quote,
    };
  }

  if (have < images.length) {
    const firstPull = mine.find((e) => e.reason === 'Pulling');

    return {
      step: 'images', since: firstPull ? startEventFirst(firstPull) : scheduledAt, images: { pulled: have, total: images.length, pulling: pulling.size > 0 }, problem: null, quote,
    };
  }

  // 4. Every image is there, and the workspace container is not running yet.
  const lastPulled = newest((e) => e.reason === 'Pulled');
  const since = lastPulled ? startEventTime(lastPulled) : scheduledAt;
  return {
    step: 'containers', since, images: { pulled: have, total: images.length, pulling: false }, problem: null, quote,
  };
}

/**
 * What the start is, from a reading and the start's record. `record` is the caller's: `{ restarted:
 * { at, step } }` once dev-api has restarted this start, and `manual: true` when a person's Restart
 * began it (which leaves nothing to restart automatically).
 *
 *   'stopped' | 'running'
 *   'starting'  on time
 *   'slow'      past its step's limit, and dev-api is about to restart it (once)
 *   'cannot'    `cause`: 'no-room' | 'unplaced' | 'image' | 'crash' | 'stuck-twice'
 *
 * 'cannot' is never final: the next reading says again, so a pull the kubelet retried, or room that
 * freed up, brings the start back to where the pod is.
 */
export function startVerdict(reading, record = {}, now = Date.now()) {
  if (reading?.stopped) {
    return { state: 'stopped' };
  }
  if (reading?.running) {
    return { state: 'running', runningSince: reading.runningSince };
  }
  const restarted = record?.restarted || null;
  const base = {
    step: reading.step, since: reading.since, images: reading.images, quote: reading.quote || '', restarted,
  };

  if (reading.problem) {
    return {
      ...base, state: 'cannot', cause: reading.problem.cause, quote: reading.problem.quote,
    };
  }
  const over = now - reading.since > START_LIMITS[reading.setup ? 'setup' : reading.step];

  if (!over) {
    return { ...base, state: 'starting' };
  }
  if (reading.step === 'images') {
    return { ...base, state: 'cannot', cause: 'image' };
  }
  if (!restarted && !record?.manual && START_RESTARTABLE.has(reading.step)) {
    return { ...base, state: 'slow' };
  }

  return { ...base, state: 'cannot', cause: 'stuck-twice' };
}

/**
 * dev-api's half: given the verdict and the start's record, whether to restart now. A restart needs
 * two 'slow' reads at the same step at least START_CONFIRM_MS apart, so one odd read never restarts a
 * workspace. Answers `{ restart, record }`, the record to keep.
 */
export function startDecide(verdict, record = {}, now = Date.now()) {
  if (verdict.state !== 'slow') {
    return { restart: false, record: { ...record, due: null } };
  }
  const due = record.due && record.due.step === verdict.step ? record.due : { step: verdict.step, at: now };

  if (now - due.at >= START_CONFIRM_MS) {
    return { restart: true, record: { ...record, due: null, restarted: { at: now, step: verdict.step } } };
  }

  return { restart: false, record: { ...record, due } };
}
