/**
 * How far along a piece of work is, decided once.
 *
 * Two places show stages and they were deciding differently. The workspace column asks the
 * workspace's own status, which is the careful answer: dev-api keeps a stored stage per
 * workspace and lets a hard GitHub fact move it, a soft signal only fill it in, and a person's
 * choice hold against everything but a fact they had not seen. The Issue tracker did none of that - it
 * looked the issue up in the stored stages directly, so an issue whose workspace had been
 * deleted, or that never had one, showed no stage at all even when its pull request was merged.
 *
 * So the order is written down here, once, and both call it:
 *
 *   1. the workspace's status, when the issue has a workspace and that workspace's stage is
 *      known. This is the column's answer, and it already carries the store's reconciliation.
 *   2. the stored record, by workspace name and then under a gone workspace named for the issue.
 *      Covers a workspace that has gone and a stage somebody set by hand before one existed.
 *   3. the column it sits in on the UI Project Board, which somebody moved by hand and which
 *      survives the workspace being deleted;
 *   4. the issue's own GitHub facts, which are all that is left when nothing here has ever
 *      worked on it: a merged pull request is merged, an open one is in review, a closed issue
 *      with no pull request is merged-or-abandoned and reads as merged, and anything else has
 *      not started.
 *
 * Step 3 is the weak one and is meant to be. It cannot see a branch that exists with no pull
 * request, work in progress in somebody else's checkout, or a pull request that was opened and
 * closed without merging; it says "not started" for all three. What it must never do is
 * contradict steps 1 and 2, which know more - hence the order rather than a vote.
 *
 * Plain JavaScript, importing only the pure workspace-identity.mjs, so `node --test` loads it
 * directly - see tests/issue-stage.test.mjs.
 */
import { identityFromName } from './workspace-identity.mjs';

/**
 * What each column of the UI Project Board says about where the work is.
 *
 * The board is the most reliable thing on an issue that nothing here had been reading: a person
 * moves a card when the work moves, and for an issue whose workspace is gone it is the only
 * record left. #19437 is the case that showed it up - open, in QA Review, with two merged pull
 * requests - and the tracker said "Not started", because every source it had was empty.
 *
 * The columns after a merge all map to `merged`, which is where this pipeline ends: QA Review
 * is what happens *after* the developer's part is done, not a stage of it. A column that means
 * nobody has started is left blank rather than guessed at.
 */
const BOARD_STAGES = {
  'to triage':       '',
  backlog:           '',
  'ice box':         '',
  'backend blocked': '',
  'next up':         '',
  working:           'code',
  reopened:          'code',
  review:            'review',
  'qa blocked':      'merged',
  'to test':         'merged',
  'qa working':      'merged',
  'qa review':       'merged',
  done:              'merged',
};

/** The fix pipeline, in order. The same keys dev-api stores and StageSteps draws. */
export const FIX_STAGES = ['assess', 'code', 'draft', 'review', 'feedback', 'approved', 'merged'];

/** Where a stage sits in the pipeline, or -1 for one this does not know. */
export function stageIndex(stage, steps = FIX_STAGES) {
  return steps.indexOf(String(stage || ''));
}

/** The stored stage of a workspace whose name says it was this issue's fix, preferring one that has a stage. */
function goneFix(stages, number) {
  const keys = Object.keys(stages || {}).filter((name) => identityFromName(name).issue === number);

  return stages[keys.find((name) => stages[name]?.stage) || keys[0]] || null;
}

/**
 * The stage of one issue, with where the answer came from.
 *
 * `source` is part of the answer rather than a debugging aid: a stage taken from a workspace's
 * status is one somebody can act on in that workspace, and a stage guessed from GitHub is not,
 * so a page may want to draw them differently. Returns `{ stage: '', index: -1 }` for work that
 * has not started.
 */
export function issueStage(issue, {
  workspace = '', statuses = {}, stages = {}, steps = FIX_STAGES,
} = {}) {
  const number = Number(issue?.number) || 0;
  const answer = (stage, round, source) => ({
    stage: stage || '', index: stageIndex(stage, steps), round: Number(round) || 1, source,
  });

  // 1. What the workspace column says, which is the reconciled answer.
  const status = workspace ? statuses[workspace] : null;

  if (status?.stage) {
    return answer(status.stage, status.round, 'workspace');
  }

  /*
   * 2. What was stored for it: under its workspace, else under a workspace that has gone.
   *
   * The store is keyed by workspace, and a gone workspace has no Installation left to carry the
   * labels that say what it was for (step 17), so its name is the one record of it. It is read by
   * the one name rule (workspace-identity.mjs) rather than as the two spellings `issue-<n>` and
   * `lte-issue-<n>` this used to probe, which missed a leased name with no room for the prefix.
   * Looking under only one name loses the stage of every issue whose workspace was made on the
   * other side of that change and has since been deleted.
   */
  const record = (workspace && stages[workspace])
    || (number && goneFix(stages, number))
    || null;

  if (record?.stage) {
    return answer(record.stage, record.round, 'stored');
  }

  // 3. Where the board says it is. A person moved that card deliberately, which makes it better
  // evidence than anything inferred below - and for an issue with no workspace and no stored
  // stage it is usually the only evidence there is.
  const column = String(issue?.projectStatus?.name || '').trim().toLowerCase();

  if (column && BOARD_STAGES[column]) {
    return answer(BOARD_STAGES[column], 1, 'board');
  }

  // 4. The issue itself. Last, because it knows least.
  return answer(...fromGithub(issue));
}

/**
 * What the issue's own fields imply, as `[stage, round, source]`.
 *
 * Deliberately conservative: everything it is not sure about is "not started", because the
 * cost of being wrong differs by direction. A stage shown too early tells somebody work is in
 * hand that is not, and they leave it alone; a stage left blank tells them nothing, which is
 * what they already had.
 */
function fromGithub(issue) {
  const pr = issue?.pr || issue?.pullRequest || null;
  const merged = !!(pr?.merged || pr?.mergedAt || issue?.mergedAt);

  if (merged) {
    return ['merged', 1, 'github'];
  }
  if (pr?.number) {
    // Open, and in front of somebody: `draft` is the pull request that exists but is not asking
    // for anything yet, which is the distinction the column draws too.
    return [pr.draft ? 'draft' : 'review', 1, 'github'];
  }
  // A closed issue with no pull request this product can see: it was dealt with somewhere else,
  // and saying "not started" about finished work is the more misleading of the two.
  if (String(issue?.state || '').toLowerCase() === 'closed') {
    return ['merged', 1, 'github'];
  }

  return ['', 1, 'none'];
}
