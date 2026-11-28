/**
 * The steps the team's bug-triage process runs a bug through, and the skill that is each one.
 *
 * Its own module, with nothing imported into it, because both halves of the product need it and
 * they are on opposite sides of an import: `jira.ts` reads the queue through dev-api, and
 * `reviews.ts` starts the conversations. Putting the table in either one made the other import
 * it and the two imported each other.
 *
 * dev-api inlines this module since step 9 of the data-model refactor (its status tick reads a
 * bug's stage with `jiraStageOf`), so its `/my-work/jira/<KEY>/run/<step>` routes read this table
 * too, where they had a copy that had to be kept the same. Every top-level name here is therefore
 * also a name in dev-api's bundle, and must stay unique there.
 *
 * `needsTools` is the harness's `needsProject` under the name that is true here. In the harness
 * a step that only read Jira ran in the harness's own CLI container, which had the token and the
 * API; this extension's agent pod has neither, so every step runs in the bug's own workspace and
 * what differs is whether the step has to drive the product - reproducing and fixing want a
 * Rancher and a browser up, reading a report and chasing a reporter want only Jira.
 *
 * @typedef {{ skill: string, label: string, states: string[], needsTools: boolean }} TriageAction
 * @type {Record<string, TriageAction>}
 */
export const TRIAGE_ACTIONS = {
  review: {
    skill: 'my-jira-bug-review', label: 'Review', states: ['New'], needsTools: false,
  },
  reproduce: {
    skill: 'my-jira-bug-reproduce', label: 'Reproduce', states: ['In Triage'], needsTools: true,
  },
  unstick: {
    skill: 'my-jira-bug-stuck', label: 'Unstick', states: ['Waiting for Reporter'], needsTools: false,
  },
  fix: {
    skill:      'my-jira-bug-fix',
    label:      'Fix',
    states:     ['To Prioritize', 'Prioritized', 'Needs Sign Off', 'In Development', 'Eng PR Review'],
    needsTools: true,
  },
};

/**
 * The step this bug is waiting on, read off its own status.
 *
 * The queue's own `action` is right for the four filters that are one status each and wrong for
 * "All Team Bugs", which is every unresolved bug in the team's mixed states - so a row in that
 * queue gets the step its status asks for rather than the queue's. A status no step covers (To
 * Test, QA Working, Blocked, anything downstream) answers with nothing, which is the honest
 * answer: those are not this team's triage steps.
 *
 * @param {string} status
 * @returns {string}
 */
export function actionForStatus(status) {
  return Object.keys(TRIAGE_ACTIONS).find((id) => TRIAGE_ACTIONS[id].states.includes(status)) || '';
}

/**
 * The step to offer on one row: the bug's own status first, then the queue's.
 *
 * @param {{ status: string }} bug
 * @param {{ action: string | null }} category
 * @returns {string}
 */
export function actionForBug(bug, category) {
  return actionForStatus(bug.status) || category.action || '';
}

/**
 * One bug's workspace name. `sure-<n>`, which is what dev-api's `workspaceForJira` looks for.
 *
 * @param {string} key
 * @returns {string}
 */
export function jiraWorkspaceName(key) {
  return key.toLowerCase();
}

/**
 * Where a bug is in the team's process, from the status its ticket carries.
 *
 * Jira has two dozen statuses and the process has five positions, so this is a narrowing, not a
 * rename: everything from To Prioritize to QA Working is one position here - "it has left our
 * triage" - because every step this team owns is behind it and nothing downstream is a step
 * anybody opens this page to take.
 *
 * `bug-` on every id because these share a namespace with a fix's stages and a review's, and
 * `review` was taken by a step of a different process entirely.
 *
 * @param {string} status
 * @param {string | null} [resolution]
 * @returns {'bug-new'|'bug-triage'|'bug-waiting'|'bug-prioritized'|'bug-done'}
 */
export function jiraStageOf(status, resolution = null) {
  // A resolution is what makes a bug finished, whatever the status column calls it. A ticket
  // Jira marks "Rejected" or "Duplicate" is done with, and its status alone does not say so.
  if (resolution || ['Closed', 'Resolved', 'Done', 'Rejected'].includes(status)) {
    return 'bug-done';
  }
  if (status === 'New') {
    return 'bug-new';
  }
  if (status === 'In Triage') {
    return 'bug-triage';
  }
  if (status === 'Waiting for Reporter') {
    return 'bug-waiting';
  }

  // To Prioritize, Prioritized, Needs Sign Off, In Development, Eng PR Review, To Test, QA
  // Working, Blocked - and anything this instance adds later. Reproduced and handed on.
  return 'bug-prioritized';
}

/**
 * Which part a person is playing in this bug's workspace, for the nav's grouping.
 *
 * One part, Jira, whatever step the bug is on. It was two - reviewer and reproducer - which
 * read the steps of one job as two jobs. They are not: the same person carries a ticket from
 * the report through the reproduction, and splitting the nav by which step it is on put one
 * person's own queue into two piles that each had to be read to know what was waiting. Where
 * the bug is in that job is the row's stage, which is the ticket's own status (`jiraStageOf`,
 * and `stageLabel` in workspace-status.ts) - said once, in the place the other roles say it.
 *
 * Fixing is not a step of this job at all: it is ordinary development and groups with it.
 *
 * @param {string} action
 * @returns {string}
 */
export function roleForStep(action) {
  return action === 'fix' ? 'developer' : 'jira';
}

/**
 * Which fields a move cannot decide for the person, by name.
 *
 * `edits` says what the move does on its own; this says what it has to ASK. The dialog opened
 * on one move shows these and nothing else - "Another team" is a team to pick, not the whole
 * change form with a team select somewhere in it - and says the rest as a sentence, because a
 * select whose answer is already decided is a control that cannot be used for anything.
 *
 * `comment` is in every one of them. It is the half of a move that reaches the reporter, and
 * each `edits` leaves it part-written on purpose: a sentence ending "This is a duplicate of "
 * is not a comment until somebody finishes it.
 *
 * The invariant worth remembering, and the one the tests hold: an edit whose value is EMPTY is
 * a field the move is asking for, so it has to be named here. `not-ours` sets `team: ''`; a
 * dialog that did not ask for a team would apply "take UI off it and put nothing on it".
 */

/**
 * The runbook's compound moves, each as the set of edits it is.
 *
 * Here rather than in the panel because both ends of the product need them: the rail offers them
 * as buttons on the Actions row and the panel is where one is filled in and sent, and a second
 * copy of the wording is a second thing to keep in step with the document.
 *
 * Straight off the document: the wording of the comments is the wording it gives, because these
 * are what a customer reads and the team has already settled how they should sound. A preset
 * fills the form in; nothing is sent until Apply, so every part of it can still be changed or
 * taken out - which is the point of filling a form in rather than firing a button.
 */
export const TRIAGE_MOVES = [
  {
    id:      'to-triage',
    needs:   ['comment'],
    label:   'Reviewed - move to In Triage',
    short:   'Move to In Triage',
    when:    ['New'],
    about:   'The report makes sense and an engineer should try to reproduce it. Sets the team, puts it on the triage owner and says so on the ticket.',
    edits:   (o) => ({
      toStatus: 'In Triage',
      team:     o.defaults.team,
      assignee: o.defaults.assignee,
      comment:  'Thank you for the bug report, we\'ve moved this to "In Triage" and an engineer will be taking a look to try and reproduce the bug. We\'ll update you soon and let you know if further information is required',
    }),
  },
  {
    id:    'need-more',
    needs: ['comment'],
    short: 'Ask the reporter',
    label: 'Ask the reporter for more',
    when:  ['New', 'In Triage'],
    about: 'Not enough here to go on. Moves it to Waiting for Reporter - say what is needed in the comment.',
    edits: () => ({
      toStatus: 'Waiting for Reporter',
      comment:  'Thanks for the report. Before we can look into this we need a little more from you:\n\n- ',
    }),
  },
  {
    id:    'reproduced',
    needs: ['comment'],
    short: 'Reproduced',
    label: 'Reproduced - move to To Prioritize',
    when:  ['In Triage'],
    about: 'It happens. Record anything extra you found in the comment; the GitHub issue is filed separately and carries nothing from this ticket.',
    edits: () => ({
      toStatus: 'To Prioritize',
      comment:  'We have reproduced this and it is now with the team to prioritize.',
    }),
  },
  {
    id:    'cannot-reproduce',
    needs: ['comment'],
    short: 'Could not reproduce',
    label: 'Could not reproduce',
    when:  ['In Triage'],
    about: 'Moves it to Waiting for Reporter. Say what you tried and what would help - the version you used, the steps you followed.',
    edits: () => ({
      toStatus: 'Waiting for Reporter',
      comment:  'We have tried to reproduce this and could not. So that we can try again, could you review the steps to reproduce and update them with any more detail that would help - in particular:\n\n- ',
    }),
  },
  {
    id:    'not-ours',
    needs: ['team', 'comment'],
    short: 'Another team',
    label: 'Not a UI bug',
    when:  ['New', 'In Triage'],
    about: 'Set Rancher Team to whoever it belongs to and take UI off it. The doc says to raise it with your triage lead if you are not sure which team that is.',
    edits: () => ({ team: '' }),
  },
  {
    id:    'duplicate',
    needs: ['duplicate', 'comment'],
    short: 'Duplicate',
    label: 'Duplicate of another bug',
    when:  ['New', 'In Triage'],
    about: 'Links this to the bug it duplicates and rejects it, with the duplicate said plainly in the comment.',
    edits: () => ({
      resolution: 'Duplicate',
      comment:    'This is a duplicate of ',
      links:      [{ type: 'Duplicate', key: '' }],
    }),
  },
  {
    id:    'already-fixed',
    needs: ['fixVersions', 'comment'],
    short: 'Already fixed',
    label: 'Already fixed in a newer version',
    when:  ['New', 'In Triage'],
    about: 'Sets the fix version to the release it was fixed in and resolves it, saying which version that is.',
    edits: () => ({
      resolution: 'Fixed',
      comment:    'This has already been fixed and the fix is in ',
    }),
  },
];

/**
 * The agent's answer to each field a move asks about, where it gave one.
 *
 * A move's `edits` cannot answer the question the move is FOR. `not-ours` is "set Rancher Team to
 * whoever it belongs to", so its edits set `team: ''` and the dialog asks - and that is right
 * when nobody has decided yet. It is wrong when somebody has: the reproduce pass had already
 * concluded "team Collie, owns #56362, no transition", and pressing Another team threw that away
 * and offered "leave as it is". Apply then commented, moved nothing, and left the team alone,
 * which looks exactly like the move not working.
 *
 * So a move opened with a proposal behind it starts from what the proposal says, for the fields
 * that move is asking about and no others. `toStatus` is never taken, however it was asked for:
 * the move IS the status, and the proposal's own target may be a different one it only suggested
 * (the same conclusion offered To Prioritize as an alternative). Everything the move decides for
 * itself - the comment's wording, a resolution - is still the move's.
 *
 * Only values that are actually there, so a proposal silent about the team leaves the preset's
 * empty one and the dialog still asks.
 *
 * @param {{ needs?: string[] }} move The move the dialog is focused on.
 * @param {object|null} rec The pending recommendation, or null.
 * @returns {object} A partial form: only the keys the move asks about and the proposal answered.
 */
export function answeredBy(move, rec) {
  const needs = Array.isArray(move?.needs) ? move.needs : [];

  if (!rec || !needs.length) {
    return {};
  }
  const fields = rec.fields || {};
  const answers = {
    team:            fields.team,
    comment:         rec.comment,
    resolution:      fields.resolution,
    assignee:        rec.assignee,
    fixVersions:     fields.fixVersions,
    affectsVersions: fields.affectsVersions,
    duplicate:       (fields.links || []).map((l) => l?.key).filter(Boolean).join(', '),
  };
  const out = {};

  for (const field of needs) {
    const value = answers[field];

    if (Array.isArray(value) ? value.length : (value !== null && value !== undefined && value !== '')) {
      out[field] = value;
    }
  }

  return out;
}

/**
 * What a triage step concluded, as the move it amounts to and the words the rail's press says it in.
 *
 * A bug's Actions row is one split button (the owner's word, 2026-11-16), and its press is the
 * agent's conclusion where there is one: "Reproduced", "Another team: Collie", "Duplicate of
 * SURE-123" - not "Read it and apply", which said a conclusion existed and made you open it to
 * learn what it was. `move` is the runbook move it is (TRIAGE_MOVES), so the menu does not offer
 * the same move a second time beside it; '' where it is none of them, and the label then says
 * what it does in Jira's own terms.
 *
 * The order is the order the edits decide things: a resolution ends the bug whatever else is set,
 * then where the status goes, then a team other than ours with nowhere to move, then the lesser
 * edits.
 *
 * @param {object|null} rec The pending recommendation (JiraRecommendation), or null.
 * @param {string} [ours] The team a UI bug carries, which is not "another team": dev-api's `TEAM`.
 * @returns {{ move: string, label: string } | null}
 */
export function conclusionOf(rec, ours = 'UI') {
  if (!rec) {
    return null;
  }
  const fields = rec.fields || {};
  const to = rec.toStatus || '';
  const dupes = (fields.links || []).filter((l) => /duplicate/i.test(l?.type || '')).map((l) => l?.key).filter(Boolean);
  const fixed = (fields.fixVersions || []).filter(Boolean);

  if (fields.resolution === 'Duplicate' || dupes.length) {
    return { move: 'duplicate', label: dupes.length ? `Duplicate of ${ dupes.join(', ') }` : 'Duplicate' };
  }
  if (fields.resolution === 'Fixed') {
    return { move: 'already-fixed', label: fixed.length ? `Already fixed in ${ fixed.join(', ') }` : 'Already fixed' };
  }
  if (fields.resolution) {
    return { move: '', label: `Resolve as ${ fields.resolution }` };
  }
  if (to === 'To Prioritize') {
    return { move: 'reproduced', label: 'Reproduced' };
  }
  if (to === 'Waiting for Reporter') {
    // The same status for two different answers: the reproduce step tried and could not, any other
    // step is asking for what it needs to start.
    return rec.action === 'reproduce' ? { move: 'cannot-reproduce', label: 'Could not reproduce' } : { move: 'need-more', label: 'Ask the reporter' };
  }
  if (fields.team && fields.team !== ours) {
    return { move: 'not-ours', label: `Another team: ${ fields.team }` };
  }
  if (to === 'In Triage') {
    return { move: 'to-triage', label: 'Move to In Triage' };
  }
  if (to) {
    return { move: '', label: `Move to ${ to }` };
  }
  if (rec.assignee) {
    return { move: '', label: `Assign to ${ rec.assigneeLabel || rec.assignee }` };
  }

  return { move: '', label: rec.comment ? 'Comment on the ticket' : 'Apply what it concluded' };
}
