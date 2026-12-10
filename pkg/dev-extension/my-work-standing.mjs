/**
 * What a page makes of dev-api's GitHub queue (GET /my-work/queue, step B4b of the data-model
 * refactor): the sections My Work draws, whether they are current, and - the part that
 * matters most - when they cannot be had, a reason rather than an empty list.
 *
 * An empty queue reads as "nothing is waiting on you". That is the one wrong answer this page must
 * not give for "the queue could not be read", so every way of not having it - a dev-api older than
 * the route (it answers 404 while a rollout has not reached it), dev-api or external-services-api not
 * answering, a poll that has stopped or never ran, no GitHub token - comes out of here as a sentence
 * the page shows where the rows would be, or over the rows it last had.
 *
 * Pure, for tests/refactor-stepB4b.test.mjs; the reading and the watching are github.ts's.
 */

/** The topic and the route: one path, as every hub topic is. */
export const MY_WORK_QUEUE_PATH = '/my-work/queue';

/** The answer's shape this page draws (dev-api/my-work-queue.mjs, MY_WORK_QUEUE_SHAPE). */
export const MY_WORK_QUEUE_SHAPE_KNOWN = 1;

/**
 * Why the queue could not be read, from the read's error (devFetch's, which carries the status).
 * A 404 is a dev-api from before step B4b: the page that rolled it is newer than it, and the queue
 * appears once it has rolled.
 */
export function queueTrouble(error) {
  const status = Number(error?.status) || 0;
  const said = String(error?.message || error || '').slice(0, 300);

  if (status === 404) {
    return 'The in-cluster API (dev-api) is older than this page and does not serve the queue yet. It rolls onto the new release within a minute or two of this page loading; the queue appears then.';
  }
  if (status >= 500 || !status) {
    return `The in-cluster API (dev-api) could not be asked for the queue: ${ said || 'no answer' }.`;
  }

  return `The queue could not be read: ${ said }.`;
}

/**
 * Where an answer stands: `fresh`; `stale` (drawn, under `note`: the poll is late, failing or
 * waiting, and what it shows is what it last read); `setup` (no GitHub token, so nothing was ever
 * read: Settings is the way out); `unavailable` (nothing to draw, and `note` says why). A shape this
 * page does not know is unavailable too, rather than drawn wrong.
 */
export function queueStanding(answer) {
  if (!answer || typeof answer !== 'object') {
    return { state: 'unavailable', note: 'dev-api answered the queue with nothing.' };
  }
  if (Number(answer.shape) !== MY_WORK_QUEUE_SHAPE_KNOWN) {
    return { state: 'unavailable', note: `dev-api answered the queue in a shape this page does not know (${ answer.shape ?? 'none' }); reload the page.` };
  }
  const poll = answer.poll || {};
  const reason = String(poll.reason || '');

  if (/no github token/i.test(reason)) {
    return { state: 'setup', note: 'Connect GitHub to see the pull requests and issues waiting on you.' };
  }
  if (poll.state === 'never') {
    return { state: 'unavailable', note: `dev-api has not read your GitHub work yet: ${ reason || 'it does within seconds of starting' }.` };
  }
  if (poll.state && poll.state !== 'ok') {
    const asOf = answer.checkedAt ? ` What is shown is as of ${ new Date(answer.checkedAt).toLocaleString() }.` : '';

    return { state: 'stale', note: `${ reason || 'dev-api\'s GitHub poll is not current.' }${ asOf }` };
  }

  return { state: 'fresh', note: '' };
}

/** The sections, in the shape the pages have always drawn (github.ts, GithubWork). */
export function workOfQueue(answer) {
  return {
    login:              String(answer?.login || ''),
    projectStatusError: String(answer?.projectStatusError || ''),
    unassignedError:    String(answer?.unassignedError || ''),
    reviewing:          Array.isArray(answer?.reviewing) ? answer.reviewing : [],
    mine:               Array.isArray(answer?.mine) ? answer.mine : [],
    issues:             Array.isArray(answer?.issues) ? answer.issues : [],
    // The pull requests assigned to the person (a dev-api from before 2026-11-26 has none to say).
    assignedPrs:        Array.isArray(answer?.assignedPrs) ? answer.assignedPrs : [],
    unassigned:         Array.isArray(answer?.unassigned) ? answer.unassigned : [],
    // Members the poll has not read whole yet: an empty list with some is still loading (queueSyncing).
    missing:            Number(answer?.missing) || 0,
    // Followed issues the person's own token cannot read (multi-user phase 2, design 2.8); 0 from an older dev-api.
    unreadable:         Number(answer?.unreadable) || 0,
  };
}

// ── The first read after GitHub is connected (the fresh-install test, W2) ──────────────────────────────────────

/** How long after a connect in this tab a queue read before it still counts as "not read yet". */
export const QUEUE_SYNC_MAX_MS = 6 * 60_000;

/**
 * Whether My Work is waiting on its first read of GitHub with a token that is connected: widgets show that they are
 * loading, never "Nothing is waiting on you". For three minutes after GitHub was connected on a new Rancher, every list
 * said nothing was there while dev-api's poll had not yet run with the token; 66 issues and 11 pull requests arrived
 * at its next turn.
 *
 *   github       the setup's GitHub state (`done` once the token is saved and checked)
 *   standing     queueStanding's answer; `setup` means dev-api's poll last ran without a token
 *   work         the sections drawn, or null; `missing` counts members the poll has not read whole yet
 *   checkedAt    when dev-api's poll last answered
 *   connectedAt  when GitHub was connected in this tab (ms), 0 when it was not: a poll answer older than it is the
 *                token's predecessor's, for QUEUE_SYNC_MAX_MS
 */
export function queueSyncing({
  github = 'unknown', standing = null, work = null, checkedAt = '', connectedAt = 0, now = Date.now(),
} = {}) {
  if (github !== 'done') {
    return false;
  }
  if (standing?.state === 'setup') {
    return true;
  }
  const recent = !!connectedAt && now - connectedAt < QUEUE_SYNC_MAX_MS;

  if (recent && (!checkedAt || (Date.parse(checkedAt) || 0) < connectedAt)) {
    return true;
  }
  if (!work) {
    return recent && standing?.state === 'unavailable';
  }
  const empty = ['reviewing', 'mine', 'issues', 'assignedPrs'].every((s) => !Array.isArray(work[s]) || !work[s].length);

  return empty && Number(work.missing) > 0;
}

/** How often My Work asks dev-api to read GitHub again while its first read after Connect GitHub found no token yet. */
export const QUEUE_SYNC_RETRY_MS = 15_000;

/**
 * Whether My Work asks dev-api to read GitHub again now (2026-12-01b, N7): the read Connect GitHub asked for can run in
 * the moment before Workbench's services have the token, and dev-api's own poll comes back only three minutes later,
 * which was most of the four minutes My Work spent loading. While the lists are syncing and the last answer says the
 * poll ran without a token, the page asks again, for as long as a connect counts as recent.
 */
export function queueSyncRetry({
  syncing = false, standing = null, connectedAt = 0, reading = false, now = Date.now(),
} = {}) {
  return !!syncing && !reading && standing?.state === 'setup' && !!connectedAt && now - connectedAt < QUEUE_SYNC_MAX_MS;
}

/**
 * The line over the loading lists, so the first read is seen to move: what it waits on, how long it has taken so far
 * (from `connectedAt`, when GitHub was connected in this tab) and, once dev-api knows them, how many items it is
 * reading. `missing` is the queue's count of items not read whole yet.
 */
export function queueSyncLine({
  standing = null, connectedAt = 0, missing = 0, now = Date.now(),
} = {}) {
  const seconds = connectedAt ? Math.max(0, Math.round((now - connectedAt) / 1000)) : 0;
  // No-break spaces: a phone wrapped "31" and "s" onto two lines.
  const took = seconds >= 60 ? `${ Math.floor(seconds / 60) }\u00a0min ${ seconds % 60 }\u00a0s` : `${ seconds }\u00a0s`;
  const so = connectedAt ? ` ${ took } so far.` : '';

  if (standing?.state === 'setup') {
    return `Connecting to GitHub…${ so }`;
  }
  const what = Number(missing) > 0 ? `${ Number(missing) } issues and pull requests` : 'your issues and pull requests';

  return `Loading ${ what } from GitHub…${ so } The first read can take a minute or two.`;
}
