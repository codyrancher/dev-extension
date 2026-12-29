/**
 * What a workspace's stage actions are judged by (action-applies.mjs): its status (workspace-status.ts) and its pull
 * request as the GitHub store holds it, read the way the pull request view reads them, so the actions row and the
 * view's header offer the same things.
 *
 * Until the store has the pull request, what the status already says stands in where it says it: a stage of feedback
 * has feedback, a pass's findings are there to post, and "CI n failing" is a red CI. Everything else waits for the read.
 */
import { reviewerStates, requestedNow, rerequestEligible } from './components/pr/pr-view.mjs';
import { feedbackOf, praiseOf, CHECKS_LABEL } from './stage-derive.mjs';
import { ciStateOf } from './action-applies.mjs';
import { docsWorkCodeRepoOf } from './docs-work.mjs';

/** How much waits on a pull request's author, by its detail as the store holds it: threads, standing change requests, remarks. */
export function feedbackCount(detail) {
  const { threads, changes, remarks } = feedbackOf(detail);

  return threads + changes.length + remarks;
}

/**
 * The facts for `actionApplies`, from `status`, the store's `detail` (null until read), `viewer` (the person's GitHub
 * login, '' while unknown), `findings` (the findings still to post that the page has drawn), `drafted` (the drafted
 * replies, `{ all, good }`, null for none) and `repo` (the workspace's repository).
 */
export function stageFacts({
  status = null, detail = null, viewer = '', findings = 0, drafted = null, repo = '',
} = {}) {
  const s = status || {};
  const m = detail?.meta || null;
  const author = String(m?.author || '');
  const rows = m ? reviewerStates(m, detail.reviews || []) : [];
  const spoke = Number(s.spokeAt) || 0;
  const label = String(s.label || '');

  return {
    pr:         Number(s.pr) || 0,
    open:       m ? !m.merged && String(m.state || '').toUpperCase() !== 'CLOSED' : undefined,
    ci:         m ? ciStateOf(m.ci ?? null) : (CHECKS_LABEL.test(label) && label.endsWith('failing') ? 'failing' : ''),
    cancelled:  Number(m?.ci?.cancelled) || 0,
    draft:      !!m?.draft,
    approved:   !!m?.approved,
    merge:      String(m?.mergeableState || '').toLowerCase(),
    asked:      requestedNow(rows).length,
    again:      rerequestEligible(rows, author).length,
    feedback:   m ? feedbackCount(detail) : (s.stage === 'feedback' ? 1 : 0),
    findings:   Math.max(Number(findings) || 0, s.kind === 'review' && s.stage === 'findings' && label !== 'nothing left to review' ? 1 : 0),
    replies:    Number(drafted?.all) || 0,
    repliesToGo: Math.max(0, (Number(drafted?.all) || 0) - (Number(drafted?.good) || 0)),
    praise:     praiseOf(detail?.reviews || [], author),
    own:        !!viewer && !!author && viewer.toLowerCase() === author.toLowerCase(),
    reviewed:   !!s.reviewed,
    newCommits: (detail?.commits || []).filter((c) => (Date.parse(c.date || '') || 0) > spoke).length,
    responded:  s.stage === 'response' || !!s.pushedSince,
    agent:      s.agent || '',
    running:    s.agent === 'working' || s.tone === 'working',
    docsPr:     !!docsWorkCodeRepoOf(repo),
  };
}

/**
 * The facts for a My Work queue row (dev-api/my-work-queue.mjs): a pull request as the queue read it, its checks,
 * draft, approval, mergeability (GraphQL's upper case), reviewers asked and the person's own review. Its checks are
 * null until read, and nothing that needs them applies until then.
 */
export function queueFacts(row) {
  const pr = row || {};

  return {
    pr:       Number(pr.number) || 0,
    open:     !pr.merged && String(pr.state || '').toUpperCase() !== 'CLOSED',
    ci:       pr.checks ? ciStateOf(pr.checks) : '',
    draft:    !!pr.draft,
    approved: !!pr.approved,
    merge:    String(pr.mergeState || '').toLowerCase(),
    asked:    (pr.reviewers || []).length,
    reviewed: !!(pr.reviewedAt || pr.myReviewState),
    docsPr:   !!docsWorkCodeRepoOf(pr.repo),
  };
}
