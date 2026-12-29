/**
 * Whether an action makes sense now: one rule for every place that offers one (the person, 2026-11-29: "Only show
 * actions if they make sense given the context. If CI is passing, don't show restart ci.").
 *
 * The workspace's actions row (WorkspaceRail.vue, from stage-actions.ts), the pull request view's header
 * (components/pr/pr-view.mjs) and Next up's cards (next-up.mjs) offer the same actions under their own names, and each
 * used to decide alone when to offer them: a fix waiting for its reviewer offered Restart CI as its one press while CI
 * read passing beside it. Each now asks `actionApplies` with what it has read, as `facts`:
 *
 *   - `pr`: the pull request's number, 0 for none; `open`: true once it is read and open, false once merged or closed;
 *   - `ci`: 'failing', 'running', 'passing', 'none' (no checks) or '' (not read yet), as `ciStateOf` reads it;
 *     `cancelled`: cancelled checks, where a reading counts them apart from the failing ones;
 *   - `draft`, `approved`, and `merge`: GitHub's mergeable state, lower case ('clean', 'has_hooks', 'behind', 'dirty', ...);
 *   - `asked`: reviewers asked now; `again`: reviewers who reviewed and are not asked now, who can be asked again;
 *   - `feedback`: what waits on the author (threads, standing change requests, remarks), `answered` when they did all of it
 *     but asking for another look; `findings`: findings still to
 *     post; `replies`: drafted replies to send,
 *     `repliesToGo`: those not marked good; `praise`: approving reviews that say something, which wait on nobody;
 *   - `reviewed`, `newCommits`, `responded`: whether the person's review went, the commits since, and whether the
 *     author answered it; `own`: the pull request is the person's;
 *   - `agent`: what the workspace's agent is doing; `running`: a pass of it is under way;
 *   - `docs`: the card is about an issue's docs, not its code; `docsRepo`: where Start doc writes them, '' when the
 *     project's docs repository is not known (docs-work.mjs); `docsPr`: the pull request is in a docs repository.
 *
 * What is not read yet does not apply: an action appears once what it needs is known, and is never offered on a guess.
 */

/** Each kind of action, and the ids the places that offer it know it by. */
const KINDS = {
  'restart-ci':        ['rerunCi', 'rerun-failed', 'rerun'],
  'fix-ci':            ['fix-ci'],
  'mark-ready':        ['markReady', 'ready', 'mark-ready'],
  'request-reviewers': ['openAddReviewer', 'request-reviewers'],
  rerequest:           ['rerequest', 'rerequest-only', 'send-rerequest'],
  merge:               ['merge', 'merge-commit'],
  'address-feedback':  ['answerFeedback', 'address-feedback', 'my-pr-address-feedback'],
  'resolve-conflicts': ['resolve-conflicts', 'conflicts'],
  'update-branch':     ['update-branch'],
  'start-fix':         ['startFix'],
  'start-doc':         ['start-doc'],
  'open-pr':           ['openPr', 'create-pr'],
  'start-review':      ['startReview', 'start-review', 'review'],
  'review-again':      ['reviewAgain', 'review-new-commits'],
  approve:             ['openApprove', 'ship-without'],
  'post-findings':     ['requestChanges', 'shipWithComments', 'postComments', 'post-findings'],
  'send-replies':      ['send-replies'],
  reply:               ['openTab'],
  'delete-workspace':  ['remove'],
};
const KIND_OF = Object.fromEntries(Object.entries(KINDS).flatMap(([kind, ids]) => ids.map((id) => [id, kind])));

/**
 * The order a stage's press is chosen in when its own does not apply: what is waiting on the person first (an agent's
 * question, a red CI, feedback), then what moves the pull request on, then the rest.
 */
const LIKELY = ['reply', 'restart-ci', 'fix-ci', 'resolve-conflicts', 'address-feedback', 'send-replies', 'merge', 'mark-ready', 'post-findings', 'review-again', 'start-review', 'approve', 'open-pr', 'start-fix', 'start-doc', 'rerequest', 'request-reviewers', 'update-branch', 'delete-workspace'];

/** The kind of action an id is, or the id itself when no kind knows it. */
export function actionKind(id) {
  return KIND_OF[id] || String(id || '');
}

/** A pull request's checks as one word: 'failing', 'running', 'passing', 'none' (null: no checks) or '' (undefined: not read). */
export function ciStateOf(ci) {
  if (ci === undefined) {
    return '';
  }
  if (!ci) {
    return 'none';
  }
  if (Number(ci.failing) > 0) {
    return 'failing';
  }
  if (Number(ci.pending) > 0) {
    return 'running';
  }

  return Number(ci.total) > 0 ? 'passing' : 'none';
}

/**
 * Whether the action `id` (any place's name for it) makes sense with `facts`. An id no kind knows applies: it is an
 * action this rule has no say over (a Jira move, a link).
 */
export function actionApplies(id, facts = {}) {
  const f = facts || {};
  // Not known to be merged or closed, for what needs no reading of the pull request; read and open, for what does.
  const open = f.open !== false;
  const read = f.open === true;
  const green = f.ci === 'passing' || f.ci === 'none';
  const count = (n) => Number(n) || 0;

  switch (actionKind(id)) {
  case 'restart-ci':
    // Failed or cancelled; never while passing, and never while only running. A run that is stuck is not restarted
    // here: the restart reruns failed jobs, and a stuck one has not failed. `ci` is '' until it is read.
    return open && (f.ci === 'failing' || count(f.cancelled) > 0);
  case 'fix-ci':
    // Not on a docs pull request: the CI skills build the dashboard and commit without a sign-off, which a docs
    // repository's checks (DCO) refuse. Re-running its failed checks stays.
    return open && f.ci === 'failing' && !f.docsPr;
  case 'mark-ready':
    return read && !!f.draft && green;
  case 'request-reviewers':
    return read && (count(f.asked) === 0 || count(f.again) > 0);
  case 'rerequest':
    return read && count(f.again) > 0;
  case 'merge':
    return read && !f.draft && !!f.approved && ['clean', 'has_hooks'].includes(f.merge) && green;
  case 'address-feedback':
    return open && count(f.feedback) > 0;
  case 'resolve-conflicts':
    return read && f.merge === 'dirty';
  case 'update-branch':
    return read && f.merge === 'behind';
  case 'start-fix':
    // An issue's docs are not its code: a docs card never offers a fix.
    return !count(f.pr) && !f.docs;
  case 'start-doc':
    return !count(f.pr) && !!f.docsRepo;
  case 'open-pr':
    return !count(f.pr);
  case 'start-review':
    // Never a fresh review of a pull request the person has reviewed: the new commits are what is left to look at.
    // Nor a second one beside a review that has begun (`started`, stage-facts.mjs reviewFacts).
    return open && !f.running && !f.reviewed && !f.started;
  case 'review-again':
    return open && !f.running && !!f.reviewed && (count(f.newCommits) > 0 || !!f.responded);
  case 'approve':
    return open && !f.own;
  case 'post-findings':
    return open && count(f.findings) > 0;
  case 'send-replies':
    return open && count(f.replies) > 0;
  case 'reply':
    return f.agent !== 'working';
  default:
    return true;
  }
}

/** The likeliest of `buttons` (each `{ run }`), by LIKELY; the first of equals; null for none. */
export function mostLikely(buttons = []) {
  const rank = (b) => {
    const at = LIKELY.indexOf(actionKind(b?.run));

    return at < 0 ? LIKELY.length : at;
  };

  return (buttons || []).reduce((best, b) => (!best || rank(b) < rank(best) ? b : best), null);
}

/**
 * A stage's action (stage-actions.ts `{ headline, detail, primary, tools }`) with what does not apply now taken out.
 * When its own press does not apply, the likeliest of the tools left takes its place; with none left there is no press
 * at all, rather than one that does nothing.
 */
/**
 * A stage's action with Delete the workspace last in its menu, once: every stage offers it (the person, 2026-12-07:
 * "Workspaces always need a delete action"). Added after applicableAction, so it is never promoted to the face.
 */
export function withDelete(action) {
  if (!action) {
    return action;
  }
  const tools = action.tools || [];

  if (action.primary?.run === 'remove' || tools.some((b) => b.run === 'remove')) {
    return action;
  }

  return { ...action, tools: [...tools, { label: 'Delete the workspace', run: 'remove' }] };
}

export function applicableAction(action, facts = {}) {
  if (!action) {
    return action;
  }
  const tools = (action.tools || []).filter((b) => actionApplies(b.run, facts));

  if (!action.primary || actionApplies(action.primary.run, facts)) {
    return { ...action, tools };
  }
  const next = mostLikely(tools);

  return { ...action, primary: next, tools: tools.filter((b) => b !== next) };
}
