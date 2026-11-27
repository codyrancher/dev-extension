/**
 * What a page makes of dev-api's GitHub queue (GET /my-work/queue, step B4b of the data-model
 * refactor): the sections My Work and Focus draw, whether they are current, and - the part that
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
    return { state: 'setup', note: 'The queue is built from GitHub, and no token is set yet. Add one in Settings and this fills with what is waiting on you.' };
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
  };
}

/**
 * The work narrowed to the repositories Focus is told to look in: `repos` an allow-list (empty is
 * everywhere), `without` taken out either way, compared without case as GitHub compares them. The
 * searches did this before step B4b, scoped in the query; dev-api's queue is every repository, so it
 * is done here. The unassigned pool is one repository's and was never scoped.
 */
export function scopeWork(work, repos = [], without = []) {
  if (!work) {
    return work;
  }
  const named = (list) => (list || []).map((r) => String(r || '').trim().toLowerCase()).filter((r) => /^[\w.-]+\/[\w.-]+$/.test(r));
  const only = new Set(named(repos));
  const not = new Set(named(without));

  if (!only.size && !not.size) {
    return work;
  }
  const keep = (row) => {
    const repo = String(row?.repo || '').toLowerCase();

    return (!only.size || only.has(repo)) && !not.has(repo);
  };

  return {
    ...work,
    reviewing: (work.reviewing || []).filter(keep),
    mine:      (work.mine || []).filter(keep),
    issues:    (work.issues || []).filter(keep),
  };
}
