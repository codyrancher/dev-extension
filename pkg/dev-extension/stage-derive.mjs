/**
 * Where a workspace's work is: its stage, derived from the pull request and the agent, and the
 * rules that decide whether a derived stage may replace the one already stored.
 *
 * dev-api derives every workspace's stage with these, on a clock of its own, and since step 9 of the
 * data-model refactor it is the stage store's one writer: its status tick, and the route a page
 * calls to hold a stage by hand (dev-api/stage-writes.mjs). So a stage moves, and the Automations
 * log hears `stage.changed`, whether or not anybody has a page open, and every view reads the one
 * stage dev-api stored. The page imports what it draws with: the labels, the tones, the ranking.
 *
 * Pure: the inputs are passed in. tests/stage-derive.test.mjs.
 */
import { afterSubmission } from './review-stage.mjs';
import { passRunning } from './review-pass.mjs';
import { readFrom } from './workspace-repos.mjs';
import { plural } from './format.mjs';

/** The latest of some timestamps, as milliseconds; 0 when there are none. */
export const latestOf = (dates) => Math.max(0, ...dates.map((d) => Date.parse(d || '') || 0));

const latest = latestOf;

/**
 * Whether a login is a bot's, whose comments and approvals are not a person's word. A `-bot` suffix
 * counts too: machine accounts such as `rancher-ui-project-bot` are ordinary users to GitHub, so they
 * never get the `[bot]` mark, and their comments were counted as somebody waiting on an answer.
 */
export const isBot = (login) => /\[bot\]$/i.test(login || '') || /-bot$/i.test(login || '') || /^(github-actions|dependabot|codecov|renovate)/i.test(login || '');

/**
 * Who can be asked to look again: whoever's verdict is changes requested, dismissed or only a comment, and who is not asked
 * now (`asked`). Never a bot, nor anyone in `not` (the author, the person). A comment after a verdict leaves it standing.
 * The one rule for it: My Work's queue row and its read of the pull request, the pull request view, and fixWork's words.
 */
export function askableAgain(reviews = [], asked = [], not = []) {
  const who = (r) => String(r?.login || r?.author || '');
  const out = new Set([...asked, ...not].map((login) => String(login || '').toLowerCase()));
  const verdicts = new Map();

  for (const r of [...(reviews || [])].sort((a, b) => latest([a?.at || a?.submittedAt]) - latest([b?.at || b?.submittedAt]))) {
    if (who(r) && r.state !== 'PENDING' && !(r.state === 'COMMENTED' && verdicts.has(who(r)))) {
      verdicts.set(who(r), r.state);
    }
  }

  return [...verdicts].filter(([login, state]) => ['CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'].includes(state) && !out.has(login.toLowerCase()) && !isBot(login) && !/^copilot/i.test(login)).map(([login]) => login);
}

/**
 * A question outranks work in progress. A workspace's state is the busiest of its conversations',
 * and with `working` on top a question went invisible behind a sibling that happened to be busy.
 */
export const AGENT_RANK = {
  none: 0, finished: 1, idle: 2, working: 3, input: 4,
};

/**
 * Each workspace's agent: the busiest state among its conversations in dev-api's `/conversations`
 * items, keyed by workspace. A workspace with nothing busier than `none` has no entry, and an ended
 * conversation (`gone`) counts for nothing.
 *
 * One function for both halves: dev-api puts this in every status's `agent` (the status tick), and
 * a page draws the sidebar's dot from it between ticks, off the same document's push. Two copies of
 * the ranking were how a dot and a row came to disagree.
 *
 * @param {Iterable<{ workspace?: string, state?: string }>} items
 * @returns {Record<string, string>}
 */
export function workspaceAgents(items) {
  const out = {};

  for (const item of items || []) {
    const state = item?.state;

    if (!item?.workspace || !Object.hasOwn(AGENT_RANK, state)) {
      continue;
    }
    if (AGENT_RANK[state] > (AGENT_RANK[out[item.workspace]] ?? 0)) {
      out[item.workspace] = state;
    }
  }

  return out;
}

/**
 * Whether a workspace is its owner's own work: the fix of an issue, or a workspace for nothing in
 * particular labelled a developer's. `identity` is what it is for (workspace-identity.mjs, identityOf:
 * since step 17 its Installation's labels, which the status tick reads instead of its name); a review
 * or a bug is never a fix, whatever its role says, since the role is only which nav group it is in.
 */
export function isFixWorkspace(identity, role = '') {
  return identity?.kind === 'fix' || (identity?.kind === 'other' && role === 'developer');
}

/**
 * A review workspace (`pr-<n>`): the person reviews someone else's PR with an agent's help.
 *
 * Read from the PR and the review's own comments (which ride in prDetail): the agent's
 * findings not yet submitted are the person's to go through; a submitted review is waiting
 * on the developer until they push or answer; an approval, theirs or anyone's, is done.
 */
export function reviewWork(d, agent) {
  const m = d.meta || {};
  const local = d.localComments || [];
  const submitted = local.filter((c) => c.submitted_at);
  const pending = local.filter((c) => !c.submitted_at);
  // A review YOU left on GitHub itself counts as submitted too - but only yours. Counting
  // anyone's put the stage back to "waiting for the developer" the moment a bot approved the
  // PR, days after the developer had answered.
  const viewer = d.viewer || '';
  const reviews = (d.reviews || []).filter((r) => r.submittedAt && (viewer ? r.author === viewer : r.author && r.author !== m.author && !isBot(r.author)));
  // Your own latest opinionated review. GitHub's PR-wide `approved` (m.approved) is true only when
  // every required reviewer has approved and none is requesting changes - so another reviewer's
  // "changes requested" from rounds ago keeps it false even after you approve today. This is your
  // reviewer workspace and the stage is about your review: if the last opinion you left is an
  // approval, your review is done, whatever the rest of the PR is still waiting on.
  const myLatestOpinion = (d.reviews || [])
    .filter((r) => r.author === viewer && ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state))
    .sort((a, b) => (Date.parse(a.submittedAt || '') || 0) - (Date.parse(b.submittedAt || '') || 0))
    .pop();
  const iApproved = !!viewer && myLatestOpinion?.state === 'APPROVED';
  // How many times you have already sent this PR a review. The same review is often recorded
  // twice - once as the comments submitted here, once as GitHub's own review - so they are
  // counted by the minute they went out rather than one by one.
  const rounds = new Set([...submitted.map((c) => c.submitted_at), ...reviews.map((r) => r.submittedAt)]
    .map((at) => String(at || '').slice(0, 16))
    .filter(Boolean)).size;

  // Merged is a step of its own after Approved, as a fix's is: it was Approved labelled "Merged", so
  // the stepper never moved past Approved and an automation waiting on a merge never heard of one.
  if (m.merged) {
    return { label: '', tone: 'green', stage: 'merged' };
  }
  if (m.approved || iApproved) {
    return { label: '', tone: 'green', stage: 'approved' };
  }
  /*
   * The agent is still making its pass.
   *
   * Above the findings, and that is the whole of the fix: a pass writes its findings one at a
   * time over an hour, so the first one used to move the rail to Your pass and the step stayed
   * there for the rest of the run - with the conversation directly beneath it saying eleven
   * subagents, two still working. "There are findings" never meant "the agent has finished
   * finding things".
   *
   * What says so is the agent's own report rather than a guess about it - see review-pass.mjs,
   * which has the reasoning and the one thing the busy/idle bucket cannot carry alone.
   *
   * Hard, not soft: a stage already latched on the first finding is exactly what has to be
   * corrected, and a soft signal by definition cannot undo a stored one.
   */
  if (passRunning(d.run, agent)) {
    return {
      label:    pending.length ? `${ pending.length } finding${ pending.length === 1 ? '' : 's' } so far` : '',
      tone:     'working',
      stage:    'agent',
      reviewed: rounds > 0,
      round:    rounds + 1,
    };
  }
  if (submitted.length || reviews.length) {
    const submittedAt = Math.max(latest(submitted.map((c) => c.submitted_at)), latest(reviews.map((r) => r.submittedAt)));
    const pushed = latest((d.commits || []).map((c) => c.date)) > submittedAt;
    const replied = latest([...(d.discussion || []), ...(d.reviewComments || [])].filter((c) => c.author === m.author).map((c) => c.createdAt)) > submittedAt;

    // Findings of the agent's that have not gone anywhere are a pass waiting to be made,
    // whichever round this is: the rail goes back to Your pass and carries the round with it.
    // A review is a loop, not a line, and the step that says what you have to do is this one.
    if (pending.length) {
      return {
        label: 'review the new findings', tone: 'attention', stage: 'findings', reviewed: true, round: rounds + 1,
      };
    }

    // Whether this is a reply or still waiting turns on who you are (your review, your comments). If
    // the viewer's identity came back blank - a degraded read - that distinction is not trustworthy,
    // so it is marked soft and the store keeps whatever it already had rather than dropping, say, a
    // stored Approved to Submitted for one bad read.
    /*
     * Only two things end your wait: they answered you, or they asked you to look again.
     *
     * A push is neither, and used to be treated as one whenever a change request of yours was
     * still standing. That is how a pull request with thirteen threads waiting on the developer
     * and none of them answered came to read "Developer responded, round 3": the developer had
     * pushed, and nothing else. A commit is work, not a reply - it can be a rebase, a merge of
     * main, or a change to something nobody asked about - and a timestamp cannot tell those
     * apart from an answer. Treating it as one moves the stage off the person who is actually
     * being waited on, and the review's own count sitting beside it said so.
     *
     * `reRequested` is the second thing, and it is a real signal rather than an inferred one:
     * GitHub drops you from `requested_reviewers` the moment you submit a review, and the only
     * way back onto that list is the author asking for you again. So your name being there,
     * after you have already reviewed, is the author saying "another look, please" in the one
     * place that cannot be confused with a push.
     *
     * `pushed` survives as a label: when they have answered AND pushed, "replied and pushed" is
     * more use than either half. A push on its own falls through to `submitted` below, which is
     * where it belongs - and `REVIEW_NEEDS` has no `submitted` key, so it makes no card, which
     * is the point.
     */
    const reRequested = !!viewer && (m.reviewers || []).some((login) => login === viewer);
    const since = afterSubmission({ replied, reRequested, pushed });

    return {
      label:       since.label,
      tone:        since.stage === 'response' ? 'attention' : 'waiting',
      stage:       since.stage,
      reviewed:    true,
      round:       rounds,
      soft:        !viewer,
      pushedSince: since.pushedSince,
    };
  }
  if (agent === 'working') {
    return { label: '', tone: 'working', stage: 'agent', soft: true };
  }
  if (pending.length) {
    return { label: 'read the agent\'s findings', tone: 'attention', stage: 'findings' };
  }
  // The agent's pass finished and what it found is gone - read and deleted, every one of them.
  // That is a pass made, not a review still to run: falling back to Agent review offered to
  // review the PR again, which is the opposite of what emptying the list said. The run record
  // is what remembers, because the findings themselves no longer exist to say so.
  // Soft, unlike the pending-findings case above where findings actually exist: this is inferred
  // from the run record with an empty list, which a degraded read can also produce. It still carries
  // a soft 'agent' stage forward to findings (higher rank), but must not knock back a stored Approved.
  if (d.run?.state === 'complete') {
    return { label: 'nothing left to review', tone: 'muted', stage: 'findings', soft: true };
  }
  if (agent === 'input') {
    return { label: '', tone: 'attention', stage: 'agent', soft: true };
  }

  return { label: 'not started', tone: 'muted', stage: 'agent', soft: true };
}

const OPINIONS = ['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'];

/**
 * What on a pull request is waiting on its author: the feedback a developer has to address or
 * answer. `{ threads, changes, remarks }`: review threads whose last word is a reviewer's, the
 * reviewers whose change request still stands, and remarks on the conversation tab said since the
 * author last said anything. `answered`: only change requests are left of it, and the author has pushed or
 * answered on a line since the newest of them, so what they still owe is asking for another look.
 *
 * A push answers none of them. It used to answer all of them - "somebody spoke after my last
 * comment or commit" - so a rebase, or a fix for one comment of five, put the pull request back to
 * In review with every other thread still waiting, and the stage said nothing was the author's to
 * do. That is the reviewer's half of the same mistake (see `afterSubmission`): a commit is work,
 * not a reply, and a timestamp cannot tell the two apart. What does end the author's turn:
 *
 *   - a thread answered in the thread, or resolved, by anyone;
 *   - a review asked for again: GitHub takes a reviewer off `requested_reviewers` when they submit
 *     a review, so their name back on the list, after the threads and summaries their review left,
 *     is the author saying "look again" - which hands those back to the reviewer;
 *   - for a conversation comment, which takes nobody off the list, the author saying anything later.
 *
 * Bots are nobody's turn. Until the store holds a pull request's threads (`d.threads`, read with
 * GraphQL), its inline comments are counted as remarks, which is the best the comments alone say.
 */
export function feedbackOf(d) {
  const m = d?.meta || {};
  const author = m.author || '';
  const other = (login) => !!login && login !== author && !isBot(login);
  const asked = new Set(m.reviewers || []);
  const waiting = (login) => other(login) && !asked.has(login);
  const reviews = [...(d?.reviews || [])].sort((a, b) => (Date.parse(a.submittedAt || '') || 0) - (Date.parse(b.submittedAt || '') || 0));
  const opinion = new Map();

  for (const r of reviews) {
    if (OPINIONS.includes(r.state)) {
      opinion.set(r.author, r.state);
    }
  }
  const changes = [...opinion].filter(([who, state]) => state === 'CHANGES_REQUESTED' && waiting(who)).map(([who]) => who);
  const held = Array.isArray(d?.threads);
  const threads = held ? d.threads.filter((t) => !t.resolved && waiting(t.lastAuthor)).length : 0;
  const inline = (d?.reviewComments || []).filter((c) => !c.pending);
  const spoke = latest([
    ...(d?.discussion || []).filter((c) => c.author === author).map((c) => c.createdAt),
    ...inline.filter((c) => c.author === author).map((c) => c.createdAt),
    ...reviews.filter((r) => r.author === author).map((r) => r.submittedAt),
  ]);
  const remarks = [
    ...(d?.discussion || []).filter((c) => other(c.author)).map((c) => c.createdAt),
    // A review's own words, when it has some: an approval's are not something to answer, and a
    // change request's are its change request, counted once above.
    ...reviews.filter((r) => r.said && r.state === 'COMMENTED' && waiting(r.author)).map((r) => r.submittedAt),
    ...(held ? [] : inline.filter((c) => waiting(c.author)).map((c) => c.createdAt)),
  ].filter((at) => (Date.parse(at || '') || 0) > spoke).length;

  const requested = latest(reviews.filter((r) => r.state === 'CHANGES_REQUESTED' && changes.includes(r.author)).map((r) => r.submittedAt));
  const acted = latest([...(d?.commits || []).map((c) => c.date), ...inline.filter((c) => c.author === author).map((c) => c.createdAt)]);

  return {
    threads, changes, remarks, answered: !!changes.length && !threads && !remarks && acted > requested,
  };
}

/**
 * How many reviewers approved with words of their own: nothing to answer (feedbackOf leaves them out), but something to
 * read, so Read the feedback stays offered for them. `said` is the store's; a review read with its words has a `body`.
 */
export function praiseOf(reviews = [], author = '') {
  const latestBy = new Map();

  for (const r of [...(reviews || [])].sort((a, b) => latest([a?.submittedAt]) - latest([b?.submittedAt]))) {
    if (r?.author && r.author !== author && !isBot(r.author) && OPINIONS.includes(r.state)) {
      latestBy.set(r.author, r);
    }
  }

  return [...latestBy.values()].filter((r) => r.state === 'APPROVED' && (r.said || String(r.body || '').trim())).length;
}

/** What a developer has to do about their feedback, in a few words: "2 threads to answer · changes requested by a". */
export function feedbackLabel({ threads, changes, remarks }) {
  return [
    threads ? `${ plural(threads, 'thread') } to answer` : '',
    changes.length ? `changes requested by ${ changes.join(', ') }` : '',
    remarks ? `${ plural(remarks, 'comment') } to answer` : '',
  ].filter(Boolean).join(' · ');
}

/**
 * A fix workspace (`issue-<n>`): the agent writes the code and opens a PR the person owns.
 *
 * Without a PR the agent is the story. With one: a draft is the person's to read and mark
 * ready (the skills never do), feedback waiting on the author is theirs to address or answer
 * (feedbackOf), and otherwise the PR waits for a reviewer.
 */
export function fixWork(d, agent, coded = false) {
  if (!d) {
    // Before a PR the branch says which of the first two stages this is: commits on it mean the
    // code is being written (or is written); none, and the agent is still assessing.
    const stage = coded ? 'code' : 'assess';

    if (agent === 'working') {
      return { label: '', tone: 'working', stage, soft: true };
    }
    if (agent === 'input') {
      return { label: '', tone: 'attention', stage, soft: true };
    }

    return { label: 'no PR yet', tone: 'muted', stage, soft: true };
  }
  const m = d.meta || {};

  if (m.merged) {
    return { label: '', tone: 'green', stage: 'merged' };
  }
  // Approved is a stage of its own, before Merged: it has things to do (merge, restart CI), and a
  // workspace that read "Merged" while its pull request was still open said the work was finished
  // and fired every automation waiting for a merge.
  if (m.approved) {
    return { label: 'ready to merge', tone: 'green', stage: 'approved' };
  }
  // Before the feedback: a closed pull request waits on nobody, whatever was said on it.
  if (m.state === 'CLOSED') {
    return {
      label: '', tone: 'muted', stage: 'merged', stageLabel: 'Closed',
    };
  }
  const feedback = feedbackOf(d);

  if (feedback.threads || feedback.changes.length || feedback.remarks) {
    return { label: feedbackLabel(feedback), tone: 'attention', stage: 'feedback' };
  }
  if (agent === 'working') {
    return { label: '', tone: 'working', stage: m.draft ? 'draft' : 'review' };
  }
  const ciCounts = m.ci || {};
  // In My Work's words, so one pull request is not two pieces of advice.
  const failing = ciCounts.failing ? { label: `${ ciCounts.failing } check${ ciCounts.failing === 1 ? '' : 's' } failing`, tone: 'asking' } : null;

  if (m.draft) {
    return { ...(failing || { label: 'read it and mark it ready', tone: 'attention' }), stage: 'draft' };
  }
  // Checks while the PR waits for its reviewer (2026-11-20): running reads as work under way, the agent's blue;
  // red as something for the person to act on, an agent's question's orange - a failed check does not wait
  // for the reviewer, and the row said "waiting for a reviewer" over it in the same colour as a quiet one.
  if (failing) {
    return { ...failing, stage: 'review' };
  }
  if (ciCounts.pending) {
    return { label: `Checks ${ ciCounts.pending } running`, tone: 'working', stage: 'review' };
  }
  // A PR ready for review with no human reviewer requested (and no human review yet) still needs
  // the author to assign someone: yellow attention tone and "Needs reviewer" stage label so it
  // sorts above PRs already waiting on an assigned reviewer.
  const asked = (m.reviewers || []).some((login) => login && login !== m.author && !isBot(login));

  // Reviewed before, and nobody is asked now: it waits on its author, who has to ask again.
  if (!asked && askableAgain(d.reviews, m.reviewers, [m.author]).length) {
    return { label: 'nobody is asked to look again', tone: 'attention', stage: 'review' };
  }
  const hasReviewer = asked || (d.reviews || []).some((r) => r.author && r.author !== m.author && !isBot(r.author));

  if (!hasReviewer) {
    return {
      label: 'needs a reviewer', tone: 'attention', stage: 'review', stageLabel: 'Needs reviewer',
    };
  }

  return { label: 'waiting for a reviewer', tone: 'waiting', stage: 'review' };
}

/** A derived work state, packaged for the store to reconcile against what it already holds. */
export function toDerived(kind, w, pr, repo) {
  return {
    kind, stage: w.stage || (kind === 'review' ? 'agent' : 'assess'), stageLabel: w.stageLabel, soft: !!w.soft, round: w.round || 1, reviewed: !!w.reviewed, pr, repo,
  };
}

/** A status label that says how the checks stand: this one's words, and those of the release before (`Checks 2 failing`). */
export const CHECKS_LABEL = /^(?:(?:CI|Checks) \d+ (?:failing|running)|\d+ checks? failing)$/;

/** What each stage is called: the rail's stepper, the page's headline and the sidebar's line. */
export const STAGE_LABELS = {
  assess:            'Assess',
  code:              'Code',
  draft:             'Draft PR',
  review:            'In review',
  feedback:          'Feedback',
  merged:            'Merged',
  agent:             'Agent review',
  findings:          'Your pass',
  submitted:         'Submitted',
  response:          'Developer responded',
  approved:          'Approved',
  'bug-new':         'New',
  'bug-triage':      'In Triage',
  'bug-waiting':     'Waiting for Reporter',
  'bug-prioritized': 'Reproduced',
  'bug-done':        'Done',
};

/** A stage's own tone, for when the stored stage is not the one just derived and has no note of its own. */
export const STAGE_TONE = {
  assess: 'muted', code: 'muted', draft: 'attention', review: 'waiting', feedback: 'attention', merged: 'green',
  agent: 'muted', findings: 'attention', submitted: 'waiting', response: 'attention', approved: 'green',
  'bug-new': 'attention', 'bug-triage': 'attention', 'bug-waiting': 'waiting', 'bug-prioritized': 'green', 'bug-done': 'green',
};

/** What `attentionRank` answers, first to last. */
export const ATTENTION_RANK = {
  asking: 1, mine: 2, theirs: 3, moving: 4, done: 5,
};

/**
 * Where a workspace goes in its nav section: the one that needs me most at the top.
 *
 *   1. asking - an agent asked something and stopped until it hears back.
 *   2. mine   - nothing is running and the stage is mine to move on: findings to go through,
 *               feedback to answer, a draft to mark ready, a developer who responded.
 *   3. theirs - somebody else's turn: a reviewer, the developer, the reporter.
 *   4. moving - an agent is working, or the stage says nothing either way: not started, no PR
 *               yet, nothing left to review, or not read yet.
 *   5. done   - approved, merged, closed, or a bug past triage.
 *
 * One that waits in line for room (`line`) is moving whatever its stage says: it starts by itself.
 * A question is first whatever the stage says, because it blocks everything behind it; done is
 * last even with an agent at work in it. The order inside a rank is the caller's.
 *
 * @param {{agent?: string, tone?: string, stage?: string, line?: object | null} | null | undefined} status
 * @returns {number}
 */
export function attentionRank(status) {
  if (!status || status.line) {
    return ATTENTION_RANK.moving;
  }
  // An agent waiting on an answer, or CI that failed under a PR waiting for review: both are the person's next.
  if (status.agent === 'input' || status.tone === 'asking') {
    return ATTENTION_RANK.asking;
  }
  if (status.tone === 'green' || ['approved', 'merged', 'bug-done', 'bug-prioritized'].includes(status.stage || '')) {
    return ATTENTION_RANK.done;
  }
  if (status.agent === 'working' || status.tone === 'working') {
    return ATTENTION_RANK.moving;
  }
  // Anything waiting on you — including an idle workspace with no agent running (`muted`, drawn
  // yellow by attentionTone) — belongs at the top ahead of items waiting on somebody else.
  if (status.tone === 'attention' || (status.tone === 'muted' && !!status.stage)) {
    return ATTENTION_RANK.mine;
  }
  if (status.tone === 'waiting') {
    return ATTENTION_RANK.theirs;
  }

  return ATTENTION_RANK.moving;
}

/**
 * The stored stage, as the row shows it. When it is the one just derived, the derived state's own
 * words and tone are used - they say the most; when they differ - a manual hold, or a soft guess
 * the store would not follow - the stage's name stands alone in the stage's own tone.
 */
export function displayOf(rec, w) {
  const match = rec.stage === w.stage;

  return {
    stage:      rec.stage,
    stageLabel: (match && w.stageLabel) || rec.stageLabel || STAGE_LABELS[rec.stage] || '',
    reviewed:   !!rec.reviewed,
    round:      rec.round || 1,
    label:      match ? (w.label || '') : '',
    tone:       match ? w.tone : (STAGE_TONE[rec.stage] || 'muted'),
  };
}

/**
 * When somebody else last did something on a pull request, and when you last spoke on it: what
 * "new" in the sidebar is, whatever stage the heuristics settle on. Bots do not count; an unsent
 * draft of yours is not you speaking, and a commit GitHub could not match to an account is left out.
 */
export function activityTimes(d) {
  const viewer = d?.viewer || '';

  if (!d || !viewer) {
    return { othersAt: 0, spokeAt: 0 };
  }
  const said = [
    ...(d.reviewComments || []).filter((c) => !c.pending).map((c) => ({ who: c.author, at: c.createdAt })),
    ...(d.discussion || []).map((c) => ({ who: c.author, at: c.createdAt })),
    ...(d.reviews || []).map((r) => ({ who: r.author, at: r.submittedAt })),
  ].filter((x) => x.who && !isBot(x.who));
  const theirCommits = (d.commits || []).filter((c) => c.login && c.login !== viewer && !isBot(c.login)).map((c) => c.date);

  return {
    othersAt: latest([...said.filter((x) => x.who !== viewer).map((x) => x.at), ...theirCommits]),
    spokeAt:  latest([...said.filter((x) => x.who === viewer).map((x) => x.at), ...(d.localComments || []).map((c) => c.submitted_at)]),
  };
}

/**
 * What of a pull request's detail the stage reads, and nothing else: no diff, no bodies. dev-api
 * keeps this per workspace between GitHub reads, so a stage can be re-derived when the agent or a
 * local comment moves without asking GitHub again.
 */
export function stageInputs(d) {
  if (!d) {
    return null;
  }
  const m = d.meta || {};

  return {
    meta: {
      number: m.number, title: m.title || '', url: m.url || '', author: m.author || '', state: m.state || '', merged: !!m.merged, approved: !!m.approved, draft: !!m.draft, reviewers: m.reviewers || [],
    },
    commits:        (d.commits || []).map((c) => ({ date: c.date, login: c.login || '' })),
    reviewComments: (d.reviewComments || []).map((c) => ({ author: c.author, createdAt: c.createdAt, pending: !!c.pending })),
    discussion:     (d.discussion || []).map((c) => ({ author: c.author, createdAt: c.createdAt })),
    reviews:        (d.reviews || []).map((r) => ({
      author: r.author, state: r.state, submittedAt: r.submittedAt, said: !!r.said,
    })),
    localComments:  (d.localComments || []).map((c) => ({ submitted_at: c.submitted_at || null })),
    run:            d.run || null,
    viewer:         d.viewer || '',
    // Only when the store has read them: feedbackOf tells "none" from "not read yet".
    ...(Array.isArray(d.threads) ? { threads: d.threads.map((t) => ({ resolved: !!t.resolved, lastAuthor: t.lastAuthor || '' })) } : {}),
  };
}

// ── The store's trust rules ─────────────────────────────────────────────────────────────────
//
// How advanced each stage is within its kind, so a soft signal can carry a workspace forward but
// not back. A hard signal ignores this - a review dropping from Approved back to Your pass on a
// new round is real progress, not a regression - so ranking only ever gates soft moves.

// Exported for the route that holds a stage by hand, which takes only a stage of the workspace's kind.
export const FIX_ORDER = ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged'];
export const REVIEW_ORDER = ['agent', 'findings', 'submitted', 'response', 'approved', 'merged'];

function stageRank(kind, stage) {
  const i = (kind === 'review' ? REVIEW_ORDER : FIX_ORDER).indexOf(stage);

  return i < 0 ? 0 : i;
}

/** The record a derived stage would be stored as. */
export function recordOf(d, manual, hard, now, fallbackRepo) {
  return {
    stage: d.stage, stageLabel: d.stageLabel, manual, hard, round: d.round, reviewed: d.reviewed, pr: d.pr, repo: d.repo || fallbackRepo, at: now,
  };
}

/** Whether two records say the same thing - everything but when they were made. */
export function sameRecord(a, b, fallbackRepo) {
  return a.stage === b.stage && a.stageLabel === b.stageLabel && a.manual === b.manual && a.hard === b.hard && a.round === b.round && a.reviewed === b.reviewed &&
    readFrom(a, b.repo, fallbackRepo);
}

/**
 * What a stage held by hand was chosen against: the hard derivation at that moment - its stage, the
 * stage's own word for it, the round and the pull request - or null when the derivation was a soft
 * guess, which no hold has to outlast. Stored on the manual record as `basis`.
 *
 * Without it a hold was released by the first hard derivation after the choice, and on a workspace
 * with a pull request nearly every derivation is hard: the tick re-derived the very fact the person
 * had just overruled and put it back, so the stage picker did nothing (CO-1).
 */
export function basisOf(d) {
  return d && !d.soft ? {
    stage: d.stage, stageLabel: d.stageLabel || '', round: d.round || 1, pr: d.pr || 0,
  } : null;
}

/** Whether a hard derivation is the one a hold was chosen against: nothing has happened since that the person had not seen. */
export function sameBasis(basis, d) {
  return !!basis && basis.stage === d.stage && (basis.stageLabel || '') === (d.stageLabel || '') && (basis.round || 1) === (d.round || 1) && (basis.pr || 0) === (d.pr || 0);
}

/**
 * The stored stage for a workspace, reconciled with what was just derived: `{ record, write }`,
 * where `write` says the store has to change. A hard fact wins, a soft guess never undoes a stored
 * stage, and a manual choice holds until a hard fact other than the one it was chosen against
 * (`basis`) overtakes it. A record read from another repository is not this workspace's, and is
 * replaced as if absent.
 */
export function reconcileRecord(stored0, d, { now = new Date().toISOString(), fallbackRepo = '' } = {}) {
  const stored = stored0 && readFrom(stored0, d.repo, fallbackRepo) ? stored0 : undefined;
  const accept = (manual, hard) => {
    const record = recordOf(d, manual, hard, now, fallbackRepo);

    return { record, write: !stored || !sameRecord(stored, record, fallbackRepo) };
  };

  if (!stored) {
    return accept(false, !d.soft);
  }
  if (stored.manual) {
    // A hold from before `basis` was kept has none, so any hard fact releases it, as every hold was
    // released before step 9; that is also a hold chosen while the derivation was only a guess.
    return d.soft || sameBasis(stored.basis, d) ? { record: stored, write: false } : accept(false, true);
  }
  if (!d.soft) {
    return accept(false, true);
  }
  // A hard Agent review is only ever "the pass is running" (passRunning), which ends with the pass: a
  // pass that finished with nothing to post derives a soft Your pass, and holding the hard stage
  // against it left the workspace on Agent review for good.
  if ((!stored.hard || stored.stage === 'agent') && stageRank(d.kind, d.stage) > stageRank(d.kind, stored.stage)) {
    return accept(false, false);
  }

  return { record: stored, write: false };
}
