/**
 * The color a Next up card's left edge is drawn in (the person, 2026-12-01): the sidebar's answer to "is this waiting on
 * me?" (workspace-status.ts attentionTone, and attentionReason for the words), carried to every card.
 *
 *   asking     an agent asked something and stopped: yours to answer, whatever else is true
 *   working    an agent is working: in flight, nobody is needed yet (the edge breathes)
 *   background its subagents are working, the agent itself stopped: running too, in a darker blue (2026-12-01)
 *   attention  nothing is running and it is on the person: a review to do, feedback to answer, an issue to start
 *   waiting    somebody else's turn: they reviewed and wait to be asked again, their PR waits for reviewers
 *   error      something is broken: checks failing, conflicts, a stuck agent, a blocker
 *   done       nothing waits on them: approved and green, ready to merge
 *   muted      nothing of theirs: the unassigned pool
 *
 * A card with a workspace takes the workspace's own tone (`workspace`, from attentionTone and attentionReason, which
 * NextUpWidget works out where the status is), except that a pull request card only takes an agent's asking or
 * working (or its subagents' background) from it; anything else is decided by the card's task, and for a review by where the person stands
 * (next-up-refs.mjs prDecision). Pure, for tests/next-up-tone.test.mjs.
 */

/** Why an edge is its color, in a sentence: the tooltip and the screen reader's words. */
export const TONE_REASONS = {
  asking:    'An agent asked something and stopped until it hears back',
  working:   'An agent is working',
  background: 'Its subagents are working; the agent itself has stopped',
  attention: 'Nothing is running - this is waiting on you',
  waiting:   'Waiting on somebody else',
  error:     'Something is broken and needs fixing',
  done:      'Nothing is waiting on you',
  muted:     'Nothing of yours',
};

/** A task's tone and its own words, where the task says more than its tone's sentence. */
const TASK_TONES = {
  'agent-plan':       ['asking', 'An agent wrote a plan and waits for your approval'],
  'agent-permission': ['asking', 'An agent asks for a permission and stopped until it hears back'],
  'agent-question':   ['asking'],
  'agent-stuck':      ['error', 'An agent errored or is stuck'],
  'pr-red':           ['error', 'Checks are failing'],
  conflicts:          ['error', 'It conflicts with the base branch'],
  'jira-urgent':      ['error', 'A Blocker or Critical bug'],
  merge:              ['done', 'Approved and every check passing: ready to merge'],
  // The two the designer's state-line table (§3.3) also set: a review ready to post, and one still open elsewhere.
  'review-post':      ['done', 'Every finding is marked good: ready to post'],
  'reviewing-open':   ['waiting'],
  'draft-green':      ['done', 'The draft\'s checks pass: ready to mark ready'],
  'pick-up':          ['muted', 'Unassigned work, for when nothing else is waiting'],
  // An issue's docs track (link-rules.mjs): not started is the person's, an open docs pull request waits on review.
  'docs-not-started': ['attention', 'Its docs are not started'],
  'docs-in-progress': ['waiting', 'Its docs pull request is open and waits on review'],
  // Ongoing (the Workbench): waiting on its reviewers or checks; a draft is the person's to finish.
  'pr-ongoing':       ['waiting', 'Waiting on its review or its checks'],
  'workspace-merged': ['done', 'Its pull request is merged: the workspace can go'],
  // A review whose agent is at it, should its workspace's own tone not be read yet.
  'review-running':   ['working', 'Your review agent is at it'],
  // A fix whose agent is at it with no pull request yet, likewise.
  'fix-running':      ['working', 'The agent is working on the fix'],
};

/** The tones a card's left edge is drawn in (UiItemCard's own). */
export const EDGE_TONES = ['asking', 'working', 'background', 'attention', 'waiting', 'error', 'done', 'muted'];

const fromWorkspace = { green: 'done' };

/**
 * A card's tone and why: `{ tone, reason }`.
 *
 *   - `started`: a press here just started its work, so an agent is on it;
 *   - `workspace`: its workspace's `{ tone, reason }` (attentionTone/attentionReason), when it has one;
 *   - `review`: its pull request's badges (prDecision), for a review card.
 */
export function nextUpTone(item, { started = false, workspace = null, review = null } = {}) {
  const make = (tone, reason) => ({ tone, reason: reason || TONE_REASONS[tone] });

  if (started) {
    return make('working');
  }
  const ws = workspace?.tone ? { tone: fromWorkspace[workspace.tone] || workspace.tone, reason: workspace.reason || '' } : null;

  // Stalled is decided only when nothing in its workspace runs: a status still saying working ("3 findings so far")
  // is the pass it stopped in, and the card is the person's to move (review round 1, 2). An agent asking, or subagents
  // the agents' document says are running, are facts of now and stay the louder ones.
  if (item?.task === 'stalled' && !['asking', 'background'].includes(ws?.tone)) {
    return make('attention', 'The agent stopped and nothing is running');
  }

  // An agent asking or working, or its subagents, is the louder fact, on any card about that workspace.
  if (ws && ['asking', 'working', 'background'].includes(ws.tone)) {
    return make(ws.tone, ws.reason);
  }
  if (item?.task === 'pr-ongoing' && item.data?.state === 'draft') {
    return make('attention', 'A draft: yours to finish and mark ready');
  }
  const [tone, reason] = TASK_TONES[item?.task] || [];

  if (tone) {
    return make(tone, reason);
  }
  if (item?.origin === 'workspace' && ws && EDGE_TONES.includes(ws.tone)) {
    return make(ws.tone, ws.reason);
  }
  if (String(item?.task || '').startsWith('review-')) {
    const labels = (review?.badges || []).map((b) => b.label);

    if (labels.includes('You reviewed')) {
      return make('waiting', 'You reviewed it; it waits until you are asked to look again');
    }

    return make('attention', labels.includes('Re-review requested') ? 'You are asked to look again' : 'Your review is needed');
  }
  if (item?.task === 'dependabot') {
    const kind = item.data?.kind;

    if (item.data?.waits) {
      return make('waiting', 'A bump its review cleared, which can\'t be merged yet');
    }
    // Cleared, and a check fails since.
    if (kind === 'cleared' && Number(item.data?.pr?.ci?.failing) > 0) {
      return make('error', 'A bump that is red, or that its review stopped');
    }

    return kind === 'cleared' ? make('done', 'A bump its review cleared') : (['red', 'stopped'].includes(kind) ? make('error', 'A bump that is red, or that its review stopped') : make('attention'));
  }

  return make('attention');
}
