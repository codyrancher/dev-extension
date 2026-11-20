/**
 * Whether another review of a pull request has anything new to read (2026-11-20).
 *
 * The review buttons (Full review, Review the new commits) each start an agent, and the same one was
 * pressed two to four times on unchanged pull requests in six workspaces; once the agent itself said the
 * PR had not changed, after the run was paid for. review-scope.mjs in the skills stops the agent in its
 * first phase, but by then the agent is already running. This answers before anything is started, from
 * what dev-api already holds: no commit landed (the committer's date, so a rebase counts) and nobody else
 * commented or reviewed since the later of the last completed review run's start and your own last
 * submitted review. The page asks before starting one anyway; a read that fails never stops a review.
 */

const reviewScopeAt = (s) => Date.parse(s || '') || 0;

/** `detail` is the pull request as the store holds it, `run` the review's run record, `viewer` your login. */
export function reviewScopeOf(detail, run, viewer) {
  const ran = run?.state === 'complete' ? reviewScopeAt(run.startedAt) : 0;
  const mine = (detail?.reviews || []).filter((r) => viewer && r.author === viewer).map((r) => reviewScopeAt(r.submittedAt));
  const since = Math.max(ran, 0, ...mine);
  const head = detail?.meta?.headSha || '';

  if (!since) {
    return {
      unchanged: false, since: '', by: '', commits: 0, comments: 0, reviews: 0, head,
    };
  }
  const others = (c) => !viewer || c.author !== viewer;
  const commits = (detail.commits || []).filter((c) => reviewScopeAt(c.date) > since).length;
  const comments = [...(detail.discussion || []), ...(detail.reviewComments || [])].filter((c) => others(c) && reviewScopeAt(c.createdAt) > since).length;
  const reviews = (detail.reviews || []).filter((r) => others(r) && reviewScopeAt(r.submittedAt) > since).length;

  return {
    unchanged: !commits && !comments && !reviews,
    since:     new Date(since).toISOString(),
    by:        since === ran ? 'run' : 'review',
    commits,
    comments,
    reviews,
    head,
  };
}
