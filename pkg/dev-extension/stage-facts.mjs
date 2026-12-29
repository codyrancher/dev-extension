/**
 * What a workspace's stage actions are judged by (action-applies.mjs): its status (workspace-status.ts) and its pull
 * request as the GitHub store holds it, read the way the pull request view reads them, so the actions row and the
 * view's header offer the same things.
 *
 * Until the store has the pull request, what the status already says stands in where it says it: a stage of feedback
 * has feedback, a pass's findings are there to post, and "CI n failing" is a red CI. Everything else waits for the read.
 */
import { reviewerStates, requestedNow, rerequestEligible, sinceReviewOf } from './components/pr/pr-view.mjs';
import { feedbackOf, praiseOf, isBot, CHECKS_LABEL } from './stage-derive.mjs';
import { passRunning } from './review-pass.mjs';
import { ciStateOf } from './action-applies.mjs';
import { docsWorkCodeRepoOf } from './docs-work.mjs';

/**
 * What the reviewers of a pull request left its author, by its detail as the store holds it: `feedback`, how much waits
 * on them (threads, standing change requests, remarks); `answered`, that only asking for another look is left of it; and
 * `praise`, the approvals that say something. The one reading for every place that says what is next (own-next.mjs).
 */
export function feedbackFacts(detail) {
  const {
    threads, changes, remarks, answered,
  } = feedbackOf(detail);

  return { feedback: threads + changes.length + remarks, answered, praise: praiseOf(detail?.reviews || [], String(detail?.meta?.author || '')) };
}

const when = (at) => Date.parse(at || '') || 0;

/**
 * How many threads of a pull request somebody else has said something new in since `since` (the viewer's last review, in
 * ms): what is there to read. As the pull request window's walk counts it (walk.mjs threadNeed): never a thread a bot
 * started, an approval's own words, or one with a reply drafted into it, which counts as that reply.
 */
function toReadIn(d, viewer, since) {
  const other = (login) => !!login && String(login).toLowerCase() !== viewer;
  const fresh = (login, at) => other(login) && when(at) > since;
  const comments = new Map((d.reviewComments || []).map((c) => [Number(c.id), c]));
  const drafted = new Set();
  const heard = new Map();
  const rootOf = (id) => {
    let one = comments.get(id);

    while (one?.inReplyTo && comments.has(Number(one.inReplyTo))) {
      one = comments.get(Number(one.inReplyTo));
    }

    return one ? Number(one.id) : id;
  };

  for (const draft of d.replyDrafts || []) {
    drafted.add(rootOf(Number(draft.in_reply_to ?? draft.inReplyTo)));
  }
  for (const c of comments.values()) {
    const root = rootOf(Number(c.id));

    heard.set(root, heard.get(root) || (!c.pending && fresh(c.author, c.createdAt)));
  }
  const threads = [...heard].filter(([root, yes]) => yes && !drafted.has(root) && !isBot(comments.get(root).author)).length;
  const remarks = (d.discussion || []).filter((c) => !isBot(c.author) && !drafted.has(Number(c.id)) && fresh(c.author, c.createdAt)).length;
  const reviews = (d.reviews || []).filter((r) => r.said && r.state !== 'APPROVED' && !isBot(r.author) && fresh(r.author, r.submittedAt)).length;

  return threads + remarks + reviews;
}

/**
 * What somebody else's pull request holds for the person who reviews it, by its detail as the store holds it: the one
 * reading for every place that says what is next (review-next.mjs). `agent` is its workspace's conversation, 'none' and
 * 'finished' ending a pass whatever its record says (review-pass.mjs); `run` the record, where a place has a newer one.
 * `reviewed` and `iApproved` are the person's own reviews, `lookedAt` that the agent has been over the newest commits,
 * `toRead` the threads with something new, `finished` a pass that is over, `summary` a finding about the whole change.
 */
export function reviewFacts(detail, { viewer = '', agent = '', run = detail?.run || null } = {}) {
  const d = detail || {};
  const me = String(viewer || d.viewer || '').toLowerCase();
  const reviews = (d.reviews || []).filter((r) => r.submittedAt && r.state !== 'PENDING');
  const mine = reviews.filter((r) => !!me && String(r.author || '').toLowerCase() === me).sort((a, b) => when(a.submittedAt) - when(b.submittedAt));
  const opinion = mine.filter((r) => ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)).pop();
  const since = sinceReviewOf({ reviews, commits: d.commits || [], viewer: me });
  const shas = new Set(since?.shas || []);
  const newest = Math.max(0, ...(d.commits || []).filter((c) => shas.has(c.sha)).map((c) => when(c.date)));
  const open = (d.localComments || []).filter((c) => c && !c.submitted_at);
  const live = open.filter((c) => c.status !== 'skipped');
  const replies = d.replyDrafts || [];
  const running = passRunning(run, agent);
  const ran = running || run?.state === 'complete';

  return {
    reviewed:        mine.length > 0,
    iApproved:       opinion?.state === 'APPROVED',
    askedAgain:      mine.length > 0 && (d.meta?.reviewers || []).some((login) => String(login).toLowerCase() === me),
    newCommits:      shas.size,
    lookedAt:        !!newest && ((ran && when(run.updatedAt) > newest) || live.some((c) => when(c.created_at) > newest)),
    findings:        live.length,
    findingsToGo:    live.filter((c) => c.status !== 'approved').length,
    findingsSkipped: open.length - live.length,
    summary:         live.some((c) => !c.path),
    replies:         replies.length,
    repliesToGo:     replies.filter((r) => r.status !== 'approved').length,
    toRead:          since ? toReadIn(d, me, when(since.at)) : 0,
    running,
    // One whose agent went away before it wrote anything has not started, whatever its record says.
    started:         running || !!(d.localComments || []).length || ['idle', 'complete'].includes(run?.state),
    finished:        run?.state === 'complete',
    // The status's word for "something came", which `newCommits` and `toRead` now say exactly.
    responded:       false,
  };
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
  const facts = {
    pr:         Number(s.pr) || 0,
    open:       m ? !m.merged && String(m.state || '').toUpperCase() !== 'CLOSED' : undefined,
    ci:         m ? ciStateOf(m.ci ?? null) : (CHECKS_LABEL.test(label) && label.endsWith('failing') ? 'failing' : ''),
    cancelled:  Number(m?.ci?.cancelled) || 0,
    draft:      !!m?.draft,
    approved:   !!m?.approved,
    merge:      String(m?.mergeableState || '').toLowerCase(),
    asked:      requestedNow(rows).length,
    again:      rerequestEligible(rows, author).length,
    ...(m ? feedbackFacts(detail) : { feedback: s.stage === 'feedback' ? 1 : 0, answered: false, praise: 0 }),
    findings:   Math.max(Number(findings) || 0, s.kind === 'review' && s.stage === 'findings' && label !== 'nothing left to review' ? 1 : 0),
    replies:    Number(drafted?.all) || 0,
    repliesToGo: Math.max(0, (Number(drafted?.all) || 0) - (Number(drafted?.good) || 0)),
    own:        !!viewer && !!author && viewer.toLowerCase() === author.toLowerCase(),
    reviewed:   !!s.reviewed,
    newCommits: (detail?.commits || []).filter((c) => (Date.parse(c.date || '') || 0) > spoke).length,
    responded:  s.stage === 'response' || !!s.pushedSince,
    agent:      s.agent || '',
    running:    s.agent === 'working' || s.tone === 'working',
    docsPr:     !!docsWorkCodeRepoOf(repo),
  };

  // Once the pull request and its review document are read, a review workspace's facts are its reviewer's, read as every
  // other place reads them. GitHub's item alone has no `localComments`, and would say nothing was found.
  return s.kind === 'review' && m && Array.isArray(detail.localComments) ? { ...facts, ...reviewFacts(detail, { viewer, agent: facts.agent }) } : facts;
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

/**
 * The facts of a bot's bump (review-next.mjs bumpNext), by its Dependabot row and the agent's `review` of it, if any. Its row
 * says conflicts as `mergeable: false`, and from a server that has it the rest as `mergeState`, as the queue's rows do.
 */
export function bumpFacts(row, review = null) {
  return {
    ...queueFacts({ ...row, checks: row?.ci, mergeState: row?.mergeable === false ? 'dirty' : row?.mergeState }), own: false, bump: true, verdict: String(review?.verdict || '').toLowerCase(), reviewed: !!review,
  };
}
