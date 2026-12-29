/**
 * What somebody else's pull request asks of the person next, and a bot's bump: one answer for the workspace window, the
 * pull request window and My Work's card, as own-next.mjs is for the person's own (the person, 2026-12-29). Each place
 * gives the facts read from the same pull request (stage-facts.mjs reviewFacts), and draws the face and the rows given
 * here, in this order; what only makes sense in one of them it adds after these. Where nothing waits on the person there
 * is no face, and each place offers its own way on. Nobody merges somebody else's pull request from here.
 */
import { mergeRows } from './merge-ways.mjs';
import { postEffect, bothEffect, replyEffect } from './review-post.mjs';
import { plural } from './format.mjs';

/** The verdicts findings post as, in the caret's words (the face uses the stage's own, `verdict`). */
export const POST_ROWS = [
  { verdict: 'requestChanges', label: 'Post and ask for changes' },
  { verdict: 'shipWithComments', label: 'Post and approve' },
  { verdict: 'postComments', label: 'Post as comments only' },
];

/** Approving with nothing posted, the findings kept and marked skipped: the same words wherever it is offered. */
export const SHIP_WITHOUT = { id: 'ship-without', label: 'Ship it without comments' };

/** A POST_ROWS verdict's words for the findings alone, counted: "Post 1 finding as comments only". */
export function findingsAlone(verdict, n) {
  const what = plural(n, 'finding');

  return { requestChanges: `Post ${ what } and ask for changes`, shipWithComments: `Post ${ what } and approve`, postComments: `Post ${ what } as comments only` }[verdict];
}

/** Findings and drafted replies in one review, which gives no verdict. */
export function bothAsComments(findings, replies) {
  return `Post ${ plural(findings, 'finding') } and ${ plural(replies, 'reply', 'replies') } as comments only`;
}

/** "Review 3 findings and 2 replies": what is still to go through, in one walk. */
export function goThroughWords(findings, replies) {
  return `Review ${ [findings ? plural(findings, 'finding') : '', replies ? plural(replies, 'reply', 'replies') : ''].filter(Boolean).join(' and ') }`;
}

/** The steps that only go somewhere: a place draws them with less weight than a press that writes or decides. */
export const REVIEW_LOOKS = ['go-findings', 'go-replies', 'read-replies', 'look-again'];
/** Every step, in the order a button lists them (action-registry.mjs), by the action it is there. */
export const REVIEW_ORDER = ['look-again', 'go-findings', 'go-replies', 'read-replies', 'post-findings', 'send-replies', 'mark-all', 'post-request-changes', 'post-approve', 'post-comments-only', 'post-all-comments', 'add-summary', 'ship-without', 'full-review', 'review-new-commits'];

/** Which step comes first, by what waits on the person; '' when it waits on somebody else, or on the agent. */
function faceOf(f) {
  if (f.reviewed && f.newCommits && !f.lookedAt) {
    return 'new-commits';
  }
  if (f.findingsToGo || f.repliesToGo) {
    return f.findingsToGo ? 'go-findings' : 'go-replies';
  }
  // Nothing is posted while the agent is still adding to it.
  if (f.running) {
    return f.toRead ? 'read-replies' : '';
  }
  if (f.findings) {
    return 'post-findings';
  }
  if (f.replies) {
    return 'send-replies';
  }
  if (f.toRead) {
    return 'read-replies';
  }
  // Nothing found, or every finding set aside.
  if ((f.finished || f.findingsSkipped) && (!f.reviewed || (f.newCommits && f.lookedAt))) {
    return SHIP_WITHOUT.id;
  }
  if (f.reviewed) {
    return f.askedAgain ? 'look-again' : '';
  }

  return f.started ? '' : 'start-review';
}

/**
 * Why shipping without comments comes first, said after somebody's name: nobody is asked to approve what nobody read.
 * Once the agent has been over new commits, what was skipped before them is no reason any more.
 */
function shipWhy({ findingsSkipped: skipped = 0, lookedAt = false }) {
  if (lookedAt) {
    return 'your agent found nothing new to raise';
  }
  if (!skipped) {
    return 'your agent found nothing to raise';
  }

  return skipped === 1 ? 'you skipped the one finding' : `you skipped all ${ skipped } findings`;
}

/**
 * The next step of somebody else's open pull request: `{ face, rows }` as ownNext gives it, and `why` where the face alone
 * does not say it; or null for one that is merged, closed or not read. `facts` are stage-facts.mjs's; `verdict` is what the
 * face posts findings as, asking for changes unless the stage says otherwise; `marks` whether the place can mark findings
 * good itself. One that can't would only go to them, which "Review 3 findings" does.
 */
export function reviewNext(facts = {}, { verdict = '', marks = true } = {}) {
  const f = facts || {};

  if (f.open !== true) {
    return null;
  }
  const face = faceOf(f);
  const posts = POST_ROWS.some((r) => r.verdict === verdict) ? verdict : 'requestChanges';
  const {
    findings = 0, findingsToGo = 0, replies = 0, repliesToGo = 0,
  } = f;
  const wait = repliesToGo ? { disabled: true, description: repliesToGo === 1 ? 'Mark the last one good first' : `Mark the other ${ repliesToGo } good first` } : null;
  const ready = findings > 0 && !findingsToGo;
  const rows = [
    ...(face === 'look-again' ? [{ id: 'look-again', label: 'Look again' }] : []),
    ...(findingsToGo || repliesToGo ? [{ id: findingsToGo ? 'go-findings' : 'go-replies', label: goThroughWords(findingsToGo, repliesToGo) }] : []),
    ...(face === 'read-replies' ? [{ id: 'read-replies', label: 'Read the replies' }] : []),
    ...(ready ? [{ id: 'post-findings', label: face === 'post-findings' || replies ? findingsAlone(posts, findings) : POST_ROWS.find((r) => r.verdict === posts).label, description: postEffect(posts, findings) }] : []),
    ...(replies ? [{ id: 'send-replies', label: `Send ${ plural(replies, 'reply', 'replies') }`, ...(wait || { description: replyEffect(replies) }) }] : []),
    ...(marks && findingsToGo >= 2 ? [{ id: 'mark-all', label: `Mark all ${ findingsToGo } good` }] : []),
    // Beside drafted replies each counts what it posts, so posting the findings alone reads as that.
    ...(ready ? POST_ROWS.filter((r) => r.verdict !== posts).map((r) => ({
      id: `post:${ r.verdict }`, label: replies ? findingsAlone(r.verdict, findings) : r.label, description: postEffect(r.verdict, findings),
    })) : []),
    ...(ready && replies && !repliesToGo ? [{
      id: 'post-all-comments', label: bothAsComments(findings, replies), description: bothEffect(findings, replies),
    }] : []),
    ...(findings && !f.summary ? [{ id: 'add-summary', label: 'Add a summary…' }] : []),
    // Not once it is approved with nothing new to look at: that is this row already pressed.
    ...(!f.iApproved || f.newCommits ? [{ ...SHIP_WITHOUT, description: postEffect('ship', findings) }] : []),
    ...(face === 'start-review' ? [{ id: 'start-review', label: 'Start the review', agent: true }] : []),
    ...(f.reviewed && f.newCommits && !(f.running && f.lookedAt) ? [{ id: 'new-commits', label: 'See the new commits', agent: true }] : []),
  ];

  return { face, rows, ...(face === SHIP_WITHOUT.id ? { why: shipWhy(f) } : {}) };
}

/**
 * A step's words where the findings and the drafts aren't on show. A press that goes to them, to be done there, ends in
 * dots; `posts` when the place asks and posts the findings itself.
 */
export function reviewGoesTo(row, { posts = false } = {}) {
  const id = String(row?.id || '');
  const goes = ['send-replies', 'post-all-comments'].includes(id) || (!posts && (id === 'post-findings' || id.startsWith('post:')));

  return goes ? `${ row.label }…` : row?.label || '';
}

/**
 * What a bump the agent said to merge waits for, in words, or '' when it waits for nothing. Another review changes none of
 * these. A failing check is not one of them: that is the bump's own fault until somebody looks. One with no checks at all
 * has passed none.
 */
export function bumpWaits({
  ci = '', merge = '', draft = false, verdict = '',
} = {}) {
  if (verdict !== 'merge' || ci === 'failing') {
    return '';
  }
  if (draft) {
    return 'still a draft';
  }
  if (merge === 'dirty') {
    return 'conflicts';
  }
  // Its own approval is what `approved` waits for, so only what GitHub refuses outright stands in the way.
  if (merge === 'behind') {
    return 'behind its base branch';
  }
  if (ci === 'running') {
    return 'checks are running';
  }

  return ci === 'passing' ? '' : 'no checks';
}

/**
 * The next step of a bot's bump: `{ face, rows }`, or null for one that is merged, closed or not read. `verdict` is what
 * the agent's review of it said ('merge' or 'stop', '' while it says nothing), `reviewed` that there is one. A cleared bump
 * is merged, which approves it, or waits (bumpWaits) with no face of its own; anything else is looked at again.
 */
export function bumpNext({
  open = false, ci = '', merge = '', draft = false, verdict = '', reviewed = false,
} = {}, { merges = {} } = {}) {
  if (!open) {
    return null;
  }
  const again = { id: 'bot-review', label: reviewed ? 'Review again' : 'Review the bump', agent: true };
  // Both are about the agent's review, so no line stands between them.
  const forget = reviewed ? [{ id: 'bot-forget', label: 'Forget review', group: 'agent' }] : [];
  const waits = bumpWaits({
    ci, merge, draft, verdict,
  });
  const cleared = verdict === 'merge' && ci === 'passing' && !waits;
  const ways = cleared ? mergeRows(typeof merges === 'function' ? merges() : merges, { bot: true }) : [];

  return { face: waits ? '' : ways[0]?.id || again.id, rows: [...ways, again, ...forget] };
}
