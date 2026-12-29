/**
 * Every automated or built-in action Workbench's split buttons offer, and every place that offers them, in one table
 * (the person, 2026-12-01: "Everywhere we have an automated action it needs to be a split button. We also shouldn't
 * hide any of the actions that the button has access to in the given context/stage ... In the drop down we should
 * always have an edit actions option").
 *
 * - An ACTION is a prompt (words for the agent, which name the skill they run in prose and never as a `/slash`
 *   command, which a running pane swallows), a script (run as written in the workspace, by its agent) or built in
 *   (something Workbench does itself: open, merge, mark ready; its `does` says what in one line). Labels and bodies
 *   are templates with one placeholder syntax, `{{ name }}`.
 * - A CONTEXT is a kind of place a button stands, saved for as a whole (the person chose this): every fix workspace
 *   at one stage, every row of one My Work list, every Next up card of one kind, every pull request view. It names
 *   the placeholders it can fill and the built-in actions its page can perform (`offers`, in the order its face
 *   rule prefers them). A Discuss button is not an action button (the person, 2026-12-01), so none is here.
 * - An action is AVAILABLE in a context when the context can fill everything it needs and can run it; it is offered
 *   NOW when its values are there and the facts gate (action-applies.mjs, plus the action's own `when`) allows it,
 *   or when the place's own rules offer it at this moment. The face is the place's own most likely press when that
 *   is on the button, else the first that is.
 *
 * The person's changes live in one document (dev-api's `dev-actions` ConfigMap, actions-store.ts): per context the
 * ids on its button in menu order, the shipped actions they edited, and their own actions (clones). Pure, for node
 * tests; tests/action-registry.test.mjs holds it.
 */
import { actionApplies } from './action-applies.mjs';
import { TRIAGE_MOVES } from './jira-steps.mjs';
import { TASKS } from './next-up.mjs';
import { ANSWER_FEEDBACK_TEMPLATE } from './review-prompt.mjs';
import { DOCS_WORK_PROMPT, docsWorkPressPrompt } from './docs-work.mjs';
import { STAGE_LABELS } from './stage-derive.mjs';
import { mergeWay, MERGE_ON_GITHUB } from './merge-ways.mjs';
import { OWN_ORDER, OWN_AGENT_ORDER } from './own-next.mjs';
import { REVIEW_ORDER } from './review-next.mjs';

/** What each kind is called where a kind is named (the modal's lists, the editor). */
export const ACTION_KIND_LABELS = { prompt: 'Prompt', script: 'Script', builtin: 'Built in' };

/** `{{ name }}`, with or without the spaces. */
const ACTION_TOKEN = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Every placeholder a label, prompt or script may use, and what it is. */
export const ACTION_PLACEHOLDERS = {
  repo:          'The repository',
  pr:            'The pull request, as #n',
  prNumber:      'The pull request\'s number alone',
  prUrl:         'The pull request on GitHub',
  issue:         'The issue, as #n',
  issueNumber:   'The issue\'s number alone',
  issueUrl:      'The issue on GitHub',
  subject:       'The pull request if there is one, else the issue',
  title:         'Its title',
  workspace:     'The workspace\'s name',
  stage:         'Where the work is on the rail',
  context:       'Where the agent reads the pull request, inside the workspace',
  contextClause: 'Where to read the pull request, or just a full stop',
  failures:      'The failing checks, read when it runs',
  bug:           'The Jira bug',
  bugUrl:        'The bug in Jira',
  bugContext:    'Where the agent reads the ticket and files what it concludes',
  advisory:      'The advisory and its open alerts',
  bump:          'Where the agent reads the Dependabot bump',
  step:          'What the card is waiting on, in Next up\'s words',
  docsSkill:     'The skill that writes the issue\'s docs, its project\'s own (Start doc)',
};

/** Placeholders filled by the runner as it runs, so a context that lists them always has them. */
const ACTION_RUNTIME = new Set(['failures']);

/** A placeholder as it is written. */
export function actionToken(name) {
  return `{${ '{' } ${ name } }${ '}' }`;
}

/** The placeholders a template uses, each once, in order. */
export function placeholdersIn(text) {
  return [...new Set([...String(text || '').matchAll(ACTION_TOKEN)].map((m) => m[1]))];
}

/** A template with `vars` filled in; a placeholder `vars` has nothing for is left as written. */
export function fillTemplate(text, vars = {}) {
  return String(text || '').replace(ACTION_TOKEN, (whole, name) => (vars && Object.hasOwn(vars, name) && vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : whole));
}

// ── The shipped actions ─────────────────────────────────────────────────────────────────────────────────────────

const own = (f) => f.own !== false;
const others = (f) => f.own !== true && !f.bump;

const prompt = (id, label, body, extra = {}) => ({
  id, label, kind: 'prompt', body, ...extra,
});
const builtin = (id, label, does, extra = {}) => ({
  id, label, kind: 'builtin', body: '', does, needs: [], ...extra,
});

/** What opens a page of its own says so with this icon, wherever its row is drawn. */
const NEW_TAB = { icon: 'icon-external-link' };

const JIRA_STEP_PROMPT = (skill, step) => `Use the ${ skill } skill on {{ bug }}. The ticket, its comments and its attachments: {{ bugContext }}/detail. File what you conclude for a person to approve with POST {{ bugContext }}/recommendation, and report where you are with POST {{ bugContext }}/run/${ step }.`;

/**
 * Every action that ships. `legacy` names the keys an edit of its prompt was kept under before this table (the
 * dev-skills ConfigMap's `prompt__<key>`, PUT /prompts/:key), which are read as edits of it. `gate` is the id
 * action-applies.mjs judges it by (its own id when unset); `when` is a further condition for offering it where the
 * place's own rules did not; `spread: false` keeps it off the default buttons of the places that do not offer it
 * themselves. `needs` is what a built-in action needs beyond the placeholders its label uses.
 */
const ACTION_LIST = [
  // ── Prompts: the agent's work, on a whole pull request, issue or bug ──
  prompt('fix-issue', 'Fix it', 'Use the my-issue-fix skill to fix {{ repo }} issue {{ issue }} — this project was created for it.', { legacy: ['startFix'], gate: 'startFix' }),
  // Start doc (docs-work.mjs): only where a docs card offers it, and only for a project whose docs repository is known.
  prompt('doc-issue', 'Write the docs', DOCS_WORK_PROMPT, { gate: 'start-doc', spread: false }),
  prompt('full-review', 'Start the review', 'Use the my-pr-full-review skill to review {{ repo }} PR {{ pr }} — harness portal context, file through {{ context }}.', { legacy: ['startReview'], gate: 'start-review', when: others }),
  prompt('review-new-commits', 'See the new commits', 'Use the my-pr-review-new-commits skill on {{ repo }} PR {{ pr }} - the developer pushed new commits or replied since your review was submitted. File through {{ context }}.', { legacy: ['reviewAgain'], gate: 'review-again', when: others }),
  prompt('address-feedback', 'Address the feedback', ANSWER_FEEDBACK_TEMPLATE, { legacy: ['answerFeedback', 'my-pr-address-feedback'], when: own }),
  prompt('create-pr', 'Open draft pull request', 'Use the my-pr-create skill. {{ subject }}{{ contextClause }}', {
    legacy: ['openPr'], gate: 'open-pr', spread: false, when: (f) => !f.stage || f.stage === 'code',
  }),
  prompt('fix-ci', 'Fix checks with the agent', 'Use the my-ci-triage skill. {{ repo }} PR {{ pr }} is red. The failing checks:\n\n{{ failures }}\n\nDecide whether this PR\'s own change caused them. If they are ours, fix them with the my-ci-fix skill, verify, commit and push; if not, re-run the failed jobs with gh. Finish with OURS or FLAKE alone on the last line.', { when: own }),
  prompt('resolve-conflicts', 'Resolve conflicts', 'Rebase {{ repo }} PR {{ prNumber }}\'s branch onto its base branch, resolve the conflicts, re-verify, and push. Say what you changed.', { when: own }),
  prompt('describe', 'Describe it', 'Use the my-pr-fill-template skill to write the description of {{ repo }} PR {{ prNumber }}, and update it on GitHub once I have read it.', { spread: false, when: own }),
  prompt('alert-fix', 'Fix the advisory', 'Use the my-dependabot-fix skill on {{ advisory }}. The advisories: $CLAUDE_HARNESS_API/my-work/dependabot.'),
  prompt('bot-review', 'Review the bump', 'Use the my-dependabot-review skill to review {{ repo }} PR {{ pr }} — a dependabot bump. Its full context: curl -s "{{ bump }}". Finish with MERGE or STOP alone on the last line.'),
  prompt('jira-review', 'Review {{ bug }}', JIRA_STEP_PROMPT('my-jira-bug-review', 'review'), { legacy: ['jiraReview'] }),
  prompt('jira-reproduce', 'Reproduce {{ bug }}', JIRA_STEP_PROMPT('my-jira-bug-reproduce', 'reproduce'), { legacy: ['jiraReproduce'] }),
  prompt('jira-unstick', 'Unstick {{ bug }}', JIRA_STEP_PROMPT('my-jira-bug-stuck', 'unstick'), { legacy: ['jiraUnstick'] }),
  prompt('jira-fix', 'Fix {{ bug }}', JIRA_STEP_PROMPT('my-jira-bug-fix', 'fix'), { legacy: ['jiraFix'] }),

  // ── Built in: a workspace's stage row ──
  builtin('reply', 'Reply', 'Shows the conversation that is waiting for your answer.', { needs: ['workspace'], when: (f) => f.agent === 'input' }),
  builtin('mark-ready', 'Mark ready for review', 'Takes the pull request out of draft on GitHub, ticks its checklist and moves its issue on the board.'),
  builtin('rerun-ci', 'Re-run failed checks', 'Runs the failed jobs behind every failing check again.'),
  builtin('merge', mergeWay('merge').label, 'Merges it, with all its commits as one.'),
  builtin('merge-commit', mergeWay('merge-commit').label, 'Merges it with a merge commit, every commit kept.'),
  builtin(MERGE_ON_GITHUB.id, MERGE_ON_GITHUB.label, 'Opens the pull request on GitHub, where its repository only allows rebasing.', NEW_TAB),
  builtin('delete-workspace', 'Delete the workspace', 'Deletes the workspace; the pull request and its conversations stay.'),
  builtin('jira-apply', 'Read it and apply', 'Opens the agent\'s conclusion in the triage panel, filled in. Nothing is written to the ticket until you apply it.'),
  builtin('jira-panel', 'Triage it', 'Opens the triage panel for the bug.'),
  ...TRIAGE_MOVES.map((m) => builtin(`jira-move-${ m.id }`, m.short || m.label, `Opens the triage panel on "${ m.label }", filled in. Nothing is written to the ticket until you apply it.`)),

  // ── Built in: My Work's rows ──
  builtin('open-workspace', 'Open workspace', 'Opens the workspace.'),
  builtin('go-findings', 'Review findings', 'Opens the pull request at the agent\'s first finding still to go.'),
  builtin('open-review', 'Open review', 'Opens the workspace at its pull request.'),
  builtin('see-checks', 'See the failing checks', 'Opens the pull request at its failing checks.'),
  builtin('start-workspace', 'Start a workspace without an agent', 'Makes a workspace for it, with no agent started.'),
  builtin('open-github', 'Open on GitHub', 'Opens it on GitHub in a new tab.', NEW_TAB),
  builtin('copy-link', 'Copy link', 'Copies its address.'),
  builtin('unfollow', 'Unfollow', 'Takes it off the issues you follow.'),
  builtin('open-advisory', 'Open advisory', 'Opens the advisory on GitHub in a new tab.'),
  builtin('bot-merge', mergeWay('bot-merge').label, 'Approves the bump and merges it, with all its commits as one, then deletes its branch.'),
  builtin('bot-merge-commit', mergeWay('bot-merge-commit').label, 'Approves the bump and merges it with a merge commit, every commit kept, then deletes its branch.'),
  builtin('bot-forget', 'Forget review', 'Forgets the agent\'s review of the bump.'),
  builtin('jira-triage', 'Triage', 'Starts the triage step the bug is waiting on (review, reproduce, unstick or fix) in its workspace.'),
  builtin('open-jira', 'Open in Jira', 'Opens the bug in Jira in a new tab.'),

  // ── Built in: Next up's cards ──
  builtin('open-at-item', 'Open it', 'Opens its workspace over My Work, at what needs you.'),
  builtin('open-pr-view', 'Open the pull request', 'Opens the pull request\'s view.'),
  builtin('open-drawer', 'Open in the agent drawer', 'Opens the agent drawer at the conversation.'),
  builtin('pick-one', 'Pick one', 'Opens the unassigned work on GitHub in a new tab.'),
  builtin('open-issue', 'Open the issue', 'Opens the issue on GitHub in a new tab.'),

  // ── Built in: the pull request view ──
  builtin('go-replies', 'Review replies', 'Goes to the next drafted reply to mark good.'),
  builtin('send-replies', 'Send replies', 'Sends your drafted replies to GitHub as comments, with no verdict.'),
  builtin('send-rerequest', 'Send and re-request review', 'Sends your drafted replies as comments, with no verdict, and asks the reviewers to look again.'),
  builtin('rerequest-only', 'Re-request review only…', 'Asks the reviewers to look again, without sending your replies.'),
  builtin('conflicts-github', 'Resolve conflicts on GitHub', 'Opens the pull request\'s conflicts on GitHub in a new tab.', NEW_TAB),
  builtin('read-feedback', 'Read the feedback', 'Goes to the first comment that needs you.'),
  builtin('look-again', 'Look again', 'Goes to what was said since your review.'),
  builtin('read-replies', 'Read the replies', 'Goes to the first reply that needs you.'),
  builtin('rerequest', 'Re-request review…', 'Asks the reviewers who reviewed to look again.'),
  builtin('request-reviewers', 'Request reviewers…', 'Opens the reviewers, to ask someone.'),
  builtin('update-branch', 'Update branch on GitHub', 'Opens the pull request on GitHub, to update its branch.', NEW_TAB),
  builtin('finish-github', 'Finish on GitHub', 'Opens your pending review on GitHub in a new tab.', NEW_TAB),
  builtin('show-agent', 'Show the agent', 'Shows or hides the review agent\'s conversation.'),
  builtin('stop-agent', 'Stop the agent', 'Stops the review agent; what it filed stays.'),
  builtin('look-new-commits', 'See the new commits', 'Goes to the commits since your review.'),
  builtin('post-findings', 'Post findings', 'Posts your findings with the verdict you chose.'),
  builtin('mark-all', 'Mark all good', 'Marks every finding still to review as good.'),
  builtin('post-request-changes', 'Post and ask for changes', 'Posts your findings as a review that asks for changes.'),
  builtin('post-approve', 'Post and approve', 'Posts your findings with an approval.'),
  builtin('post-comments-only', 'Post as comments only', 'Posts your findings as comments, with no verdict.'),
  builtin('post-all-comments', 'Post findings and replies as comments only', 'Posts your findings and your drafted replies as comments, with no verdict.'),
  builtin('add-summary', 'Add a summary…', 'Opens a box for a summary to post with the findings.'),
  builtin('ship-without', 'Ship it without comments', 'Approves with nothing posted; the findings are kept and marked skipped.'),
];

/** The shipped actions by id. */
export const SHIPPED_ACTIONS = Object.fromEntries(ACTION_LIST.map((a) => [a.id, Object.freeze({ ...a })]));

/** The edits kept before this table, by their old key: which action each one is an edit of. */
export const LEGACY_PROMPT_KEYS = Object.fromEntries(ACTION_LIST.flatMap((a) => (a.legacy || []).map((key) => [key, a.id])));

// ── The contexts ────────────────────────────────────────────────────────────────────────────────────────────────

const PR_VARS = ['repo', 'pr', 'prNumber', 'prUrl', 'subject', 'title', 'context', 'contextClause', 'failures'];
const ISSUE_VARS = ['repo', 'issue', 'issueNumber', 'issueUrl', 'subject', 'title'];
const BUG_VARS = ['repo', 'bug', 'bugUrl', 'bugContext', 'subject', 'title'];
const RAIL_VARS = [...new Set([...PR_VARS, ...ISSUE_VARS, 'workspace', 'stage'])];
const MOVES = TRIAGE_MOVES.map((m) => `jira-move-${ m.id }`);

const context = (id, host, name, scope, vars, offers, extra = {}) => ({
  id, host, name, scope, vars, offers, ...extra,
});

/** An own pull request's steps, in the one order every button lists them (own-next.mjs). */
const OWN_STEPS = [...OWN_ORDER, ...OWN_AGENT_ORDER];
/** A fix workspace's button from its pull request on: any step can be the next one at any of those stages. */
const OWN_RAIL = [...OWN_STEPS, 'open-pr-view', 'open-github', 'delete-workspace'];
/** A bump's steps, and a review workspace's button from its first pass on (review-next.mjs). */
const BUMP_STEPS = ['bot-merge', 'bot-merge-commit', MERGE_ON_GITHUB.id, 'bot-review', 'bot-forget'];
const REVIEW_RAIL = [...REVIEW_ORDER, ...BUMP_STEPS, 'open-pr-view', 'open-github', 'delete-workspace'];

/**
 * A workspace's stage row: what stage-actions.ts and the rail offer at each stage, its primary first. Delete the
 * workspace is last at every stage, so it is always in the menu and never the face until the work is done (the person,
 * 2026-12-07: "Workspaces always need a delete action").
 */
const RAIL_OFFERS = {
  fix: {
    assess:   ['fix-issue', 'reply', 'delete-workspace'],
    code:     ['create-pr', 'reply', 'delete-workspace'],
    draft:    OWN_RAIL,
    review:   OWN_RAIL,
    feedback: OWN_RAIL,
    approved: OWN_RAIL,
    merged:   ['delete-workspace'],
  },
  review: {
    agent:     REVIEW_RAIL,
    findings:  REVIEW_RAIL,
    submitted: REVIEW_RAIL,
    response:  REVIEW_RAIL,
    approved:  REVIEW_RAIL,
    merged:    ['delete-workspace'],
  },
};

/** The press a Next up card's face starts, by task, when it starts something (next-up.mjs STARTS, as action ids). */
const NEXT_STARTS = {
  'review-asked': 'full-review', 'review-unstarted': 'full-review', 'review-response': 'review-new-commits', 'issue-not-started': 'fix-issue', 'issue-in-progress': 'fix-issue', 'jira-bug': 'jira-triage', 'jira-urgent': 'jira-triage', 'changes-requested': 'address-feedback', 'fix-feedback': 'address-feedback', 'pr-red': 'fix-ci', conflicts: 'resolve-conflicts', 'no-pr': 'create-pr', thin: 'describe',
  'docs-not-started': 'doc-issue',
};
const NEXT_AGENT = /^(agent-|discussion-)/;

/** The cards that are about the person's own open pull request (next-up.mjs mineItems, and a draft its agent left): what it asks of them next. */
export const OWN_PR_TASKS = ['reply-drafts', 'changes-requested', 'fix-feedback', 'pr-red', 'conflicts', 'needs-reviewers', 'draft-to-read', 'draft-green', 'behind', 'thin', 'merge', 'rerequest', 'pr-ongoing'];

/** The cards that are about somebody else's pull request, which the person reviews (next-up.mjs reviewingItems, workspaceItems). */
export const REVIEW_PR_TASKS = ['review-post', 'review-findings', 'review-response', 'review-look-again', 'review-asked', 'review-unstarted'];

/** What a Next up card of `task` can fill and run: its face's start, its workspace at the item, its PR's view. */
function nextContext(task) {
  const label = TASKS[task]?.label || task;
  // A docs card not started is about its issue, as an issue's own card is: it has no pull request to fill.
  const issue = /^issue-/.test(task) || task === 'docs-not-started';
  const bug = /^jira-/.test(task);
  const agent = NEXT_AGENT.test(task);
  const vars = ['workspace', 'step', ...(bug ? BUG_VARS : issue ? ISSUE_VARS : agent ? ['subject', 'title'] : PR_VARS), ...(task === 'dependabot' ? ['bump', 'advisory'] : []), ...(task === 'docs-not-started' ? ['docsSkill'] : [])];
  // An issue's docs track (link-rules.mjs): not started writes its docs (or opens its issue where Start doc does not
  // know its docs repository); its docs pull request opens in its view.
  const docs = { 'docs-not-started': ['doc-issue', 'open-issue'], 'docs-in-progress': ['open-pr-view', 'open-at-item'] }[task];
  const offers = docs || (task === 'pick-up' ? ['pick-one'] : task === 'workspace-merged' ? ['delete-workspace'] : task === 'dependabot' ? [...BUMP_STEPS, 'alert-fix', 'open-at-item', 'open-pr-view', 'open-github'] : [
    ...(NEXT_STARTS[task] ? [NEXT_STARTS[task]] : []),
    'open-at-item',
    ...(agent ? ['open-drawer'] : (issue || bug ? [] : ['open-pr-view'])),
  ]);

  // A card about a pull request, the person's own or one they review, can be at any of its steps, first in its button.
  const steps = OWN_PR_TASKS.includes(task) ? OWN_STEPS : (REVIEW_PR_TASKS.includes(task) ? REVIEW_ORDER : []);

  return context(`next-${ task }`, 'next', `Next up · ${ label }`, `every Next up card: ${ label }`, [...new Set(vars)], [...steps, ...offers.filter((id) => !steps.includes(id))]);
}

const CONTEXT_LIST = [
  ...Object.entries(RAIL_OFFERS.fix).map(([stage, offers]) => context(`fix-${ stage }`, 'rail', `Fix workspace · ${ STAGE_LABELS[stage] }`, `every fix workspace at the ${ STAGE_LABELS[stage] } stage`, RAIL_VARS, offers)),
  ...Object.entries(RAIL_OFFERS.review).map(([stage, offers]) => context(`review-${ stage }`, 'rail', `Review workspace · ${ STAGE_LABELS[stage] }`, `every review workspace at the ${ STAGE_LABELS[stage] } stage`, [...RAIL_VARS, 'bump'], offers)),
  context('jira-workspace', 'rail', 'Jira workspace', 'every Jira workspace', [...new Set([...BUG_VARS, 'workspace', 'stage', 'pr', 'prNumber', 'prUrl', 'context', 'contextClause'])], [
    'jira-apply', 'jira-review', 'jira-reproduce', 'jira-unstick', 'jira-fix', 'reply', 'jira-panel', ...MOVES, 'delete-workspace',
  ]),

  context('row-review', 'row', 'My Work · Review requests', 'every row in My Work\'s review list', [...PR_VARS, 'workspace'], ['go-findings', 'open-review', 'full-review', 'start-workspace', 'rerun-ci', 'open-github', 'copy-link']),
  context('row-mine', 'row', 'My Work · Your pull requests', 'every row in My Work\'s list of your pull requests', [...PR_VARS, 'workspace'], ['fix-ci', 'merge', 'merge-commit', MERGE_ON_GITHUB.id, 'open-workspace', 'see-checks', 'rerun-ci', 'mark-ready', 'start-workspace', 'open-github', 'copy-link']),
  context('row-issue', 'row', 'My Work · Issues', 'every row in My Work\'s issue lists', [...ISSUE_VARS, 'workspace'], ['open-workspace', 'fix-issue', 'start-workspace', 'unfollow', 'open-github', 'copy-link']),
  context('row-advisory', 'row', 'My Work · Dependabot advisories', 'every advisory in My Work\'s Dependabot list', ['repo', 'advisory', 'title', 'subject', 'workspace'], ['open-workspace', 'alert-fix', 'open-advisory']),
  context('row-bot', 'row', 'My Work · Dependabot pull requests', 'every Dependabot pull request in My Work', [...PR_VARS, 'bump', 'workspace'], [...BUMP_STEPS, 'open-github']),
  context('row-jira', 'row', 'My Work · Jira bugs', 'every bug in My Work\'s Jira list', [...BUG_VARS, 'workspace'], ['jira-triage', 'open-jira']),

  ...Object.keys(TASKS).map(nextContext),

  context('pr-view', 'pr', 'Pull request view', 'every pull request view', [...PR_VARS, 'workspace', 'bump'], [
    ...OWN_ORDER, ...[...REVIEW_ORDER, ...BUMP_STEPS].filter((id) => !OWN_ORDER.includes(id)), 'look-new-commits', 'finish-github', 'show-agent',
    ...OWN_AGENT_ORDER, 'stop-agent', 'open-github',
  ]),
  context('pr-checks', 'pr', 'Pull request view · Checks', 'every pull request\'s checks', [...PR_VARS, 'workspace'], ['fix-ci', 'rerun-ci']),
];

/** Every context by id. */
export const ACTION_CONTEXTS = Object.fromEntries(CONTEXT_LIST.map((c) => [c.id, Object.freeze(c)]));

/** The rail's presses (WorkspaceRail.vue's methods, stage-actions.ts's `run`), as action ids. */
const RAIL_RUN_IDS = {
  startFix: 'fix-issue', startReview: 'full-review', reviewAgain: 'review-new-commits', answerFeedback: 'address-feedback', openPr: 'create-pr', markReady: 'mark-ready', openAddReviewer: 'request-reviewers', rerunCi: 'rerun-ci', merge: 'merge', remove: 'delete-workspace', requestChanges: 'post-request-changes', shipWithComments: 'post-approve', openApprove: 'ship-without', postComments: 'post-comments-only', jiraReview: 'jira-review', jiraReproduce: 'jira-reproduce', jiraUnstick: 'jira-unstick', jiraFix: 'jira-fix',
};

/** The action a press of the rail's row is (`{ run, arg, skill }`), or '' for one the table does not know. */
export function railActionId(press = {}) {
  if (press.skill) {
    return press.skill === 'my-pr-address-feedback' ? 'address-feedback' : '';
  }
  if (press.run === 'openTab') {
    return press.arg === 'conversations' ? 'reply' : '';
  }
  if (press.run === 'openTriage') {
    return !press.arg ? 'jira-panel' : (press.arg === 'recommendation' ? 'jira-apply' : `jira-move-${ press.arg }`);
  }

  return RAIL_RUN_IDS[press.run] || '';
}

/** My Work's and Next up's presses (row-actions.mjs's ids, nextUpRowActions' faces) that the table calls otherwise. */
const PLACE_IDS = {
  review: 'full-review', fix: 'fix-issue', doc: 'doc-issue', 'review-again': 'review-new-commits', 'open-checks': 'see-checks', rerun: 'rerun-ci', 'alert-workspace': 'open-workspace', open: 'open-at-item', 'open-pr': 'open-pr-view', 'open-url': 'pick-one',
};

/** The action a My Work row's or a Next up card's press is, or '' for one the table does not know (Snooze, Done). */
export function placeActionId(id) {
  return PLACE_IDS[id] || (SHIPPED_ACTIONS[id] ? id : '');
}

/** The pull request view's presses (pr-view.mjs prFace and prMenu) that the table calls otherwise. */
const PR_VIEW_IDS = {
  ready: 'mark-ready', conflicts: 'conflicts-github', 'hide-agent': 'show-agent', 'start-review': 'full-review', 'see-new-commits': 'look-new-commits', 'new-commits': 'review-new-commits', 'rerun-failed': 'rerun-ci', 'post:requestChanges': 'post-request-changes', 'post:shipWithComments': 'post-approve', 'post:postComments': 'post-comments-only',
};

/** The action a press of the pull request view, or a step of review-next.mjs, is, or '' for a divider or one the table does not know. */
export function prActionId(id) {
  return PR_VIEW_IDS[id] || (SHIPPED_ACTIONS[id] ? id : '');
}

/** The context of a workspace's stage row: its kind and the stage looked at, or a Jira workspace's one. */
export function railContextId(kind, stage) {
  if (kind === 'jira') {
    return 'jira-workspace';
  }

  return ACTION_CONTEXTS[`${ kind }-${ stage }`] ? `${ kind }-${ stage }` : '';
}

// ── The person's document ───────────────────────────────────────────────────────────────────────────────────────

const plain = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const KIND_IDS = ['prompt', 'script', 'builtin'];

/**
 * The document's version: 2 since a merge has two ways, `merge` and `merge-commit` (merge-ways.mjs); 3 since the
 * workspace asks for reviewers, and posts a review, by the pull request view's own actions.
 */
export const ACTIONS_DOC_VERSION = 3;
const OTHER_WAY = { merge: 'merge-commit', 'bot-merge': 'bot-merge-commit' };
const RENAMED = {
  'add-reviewer': 'request-reviewers', 'request-changes': 'post-request-changes', 'ship-with-comments': 'post-approve', 'post-comments': 'post-comments-only', approve: 'ship-without',
};
/** The action an id is now: the documents of the versions before 3 have the workspace's own. */
const nowCalled = (id) => (Object.hasOwn(RENAMED, id) ? RENAMED[id] : id);

/**
 * The document as kept, made safe to read: `{ v, contexts: { <context>: [ids] }, edited: { <id>: { label?, kind?,
 * body? } }, custom: { <id>: { label, kind, body, does?, from } } }`. Anything else in it is dropped.
 */
export function normalizeActionsDoc(raw) {
  const doc = plain(raw) ? raw : {};
  const contexts = {};
  const edited = {};
  const custom = {};

  for (const [id, ids] of Object.entries(plain(doc.contexts) ? doc.contexts : {})) {
    if (Array.isArray(ids)) {
      contexts[id] = [...new Set(ids.filter((one) => typeof one === 'string' && one).map(nowCalled))];
    }
  }
  for (const [kept, edit] of Object.entries(plain(doc.edited) ? doc.edited : {})) {
    const id = nowCalled(kept);

    if (SHIPPED_ACTIONS[id] && plain(edit)) {
      const one = {};

      for (const field of ['label', 'body']) {
        if (typeof edit[field] === 'string') {
          one[field] = edit[field];
        }
      }
      if (KIND_IDS.includes(edit.kind) && SHIPPED_ACTIONS[id].kind !== 'builtin' && edit.kind !== 'builtin') {
        one.kind = edit.kind;
      }
      if (Object.keys(one).length) {
        edited[id] = one;
      }
    }
  }
  for (const [id, mine] of Object.entries(plain(doc.custom) ? doc.custom : {})) {
    if (!SHIPPED_ACTIONS[id] && plain(mine) && typeof mine.label === 'string' && KIND_IDS.includes(mine.kind)) {
      custom[id] = {
        label: mine.label, kind: mine.kind, body: typeof mine.body === 'string' ? mine.body : '', from: typeof mine.from === 'string' ? nowCalled(mine.from) : '',
      };
    }
  }

  // Before version 2 `merge` was the only way to merge: a button that carries it gets the other one beside it, once.
  if (!(Number(doc.v) >= 2)) {
    for (const [id, ids] of Object.entries(contexts)) {
      contexts[id] = ids.flatMap((one) => (OTHER_WAY[one] && !ids.includes(OTHER_WAY[one]) ? [one, OTHER_WAY[one]] : [one]));
    }
  }

  return {
    v: ACTIONS_DOC_VERSION, contexts, edited, custom,
  };
}

/**
 * The document with the edits kept before it (`prompts`, GET /prompts: key -> template) read as edits of their
 * actions, where the document has no edit of its own for that action's prompt. Two old keys for one action: the
 * first that has one wins (the PR view's and dev-api's address-feedback, before the rail's skill button).
 */
export function withLegacyPrompts(doc, prompts = {}) {
  const out = normalizeActionsDoc(doc);

  for (const [key, id] of Object.entries(LEGACY_PROMPT_KEYS)) {
    const template = prompts?.[key];

    if (typeof template === 'string' && template.trim() && out.edited[id]?.body === undefined) {
      out.edited[id] = { ...(out.edited[id] || {}), body: template };
    }
  }

  return out;
}

/** The old keys among `prompts` that the document now holds, which a save takes over. */
export function legacyKeysIn(prompts = {}) {
  return Object.keys(prompts || {}).filter((key) => LEGACY_PROMPT_KEYS[key]);
}

/** One action as it is now: a shipped one with the person's edit over it, or one of theirs. Null for none. */
export function actionOf(id, doc = null) {
  const d = doc || {};
  const mine = d.custom?.[id];

  if (mine) {
    const from = rootOf(mine.from, d);

    return {
      ...(from ? { gate: from.gate, when: from.when, does: from.does, needs: from.needs || [] } : { needs: [] }),
      id, label: mine.label, kind: mine.kind, body: mine.body || '', from: mine.from || '', custom: true, shipped: false,
    };
  }
  const shipped = SHIPPED_ACTIONS[id];

  if (!shipped) {
    return null;
  }
  const edit = d.edited?.[id] || null;

  return {
    ...shipped, ...(edit || {}), shipped: true, custom: false, edited: !!edit,
  };
}

/** The shipped action a clone came from, through clones of clones. */
function rootOf(id, doc) {
  let at = id;

  for (let hops = 0; at && hops < 8; hops++) {
    if (SHIPPED_ACTIONS[at]) {
      return SHIPPED_ACTIONS[at];
    }
    at = doc?.custom?.[at]?.from || '';
  }

  return null;
}

/** The shipped action whose behavior a built-in action has: itself, or what a clone of one was cloned from. */
export function builtinBase(action, doc = null) {
  if (!action || action.kind !== 'builtin') {
    return '';
  }

  return action.shipped ? action.id : (rootOf(action.from, doc)?.id || '');
}

/** Every action there is: the shipped ones (edits applied), then the person's own. */
export function allActions(doc = null) {
  return [...Object.keys(SHIPPED_ACTIONS), ...Object.keys(doc?.custom || {})].map((id) => actionOf(id, doc)).filter(Boolean);
}

/** What an action needs from where it runs: the placeholders it uses, and a built-in action's own needs. */
export function actionNeeds(action) {
  if (!action) {
    return [];
  }

  return [...new Set([...placeholdersIn(`${ action.label } ${ action.kind === 'builtin' ? '' : action.body }`), ...(action.needs || [])])];
}

/** The placeholders `action` uses that `contextId` cannot fill. */
export function missingIn(action, contextId) {
  const ctx = ACTION_CONTEXTS[contextId];

  return ctx ? actionNeeds(action).filter((name) => !ctx.vars.includes(name)) : actionNeeds(action);
}

/** Where an action is used, in words: the places that offer it by default. */
export function whereUsed(action, doc = null) {
  if (!action) {
    return '';
  }
  if (action.custom) {
    return 'Your action';
  }
  const hosts = {
    rail: 'Workspaces', row: 'My Work', next: 'Workbench', pr: 'Pull request view',
  };
  const places = [...new Set(CONTEXT_LIST.filter((c) => defaultSelection(c.id).includes(action.id)).map((c) => (c.host === 'rail' ? c.name.split(' · ')[0] : hosts[c.host])))];

  return places.length ? places.join(', ') : 'Nowhere by default';
}

/**
 * Why `action` cannot go on a button in `contextId`, or '' when it can: something it needs that is not there, or a
 * built-in action this place cannot perform.
 */
export function addReason(action, contextId, doc = null) {
  const ctx = ACTION_CONTEXTS[contextId];

  if (!ctx || !action) {
    return 'Not here';
  }
  const missing = missingIn(action, contextId);

  if (missing.length) {
    return `Needs ${ missing.map(actionToken).join(', ') }`;
  }
  if (action.kind === 'builtin' && !ctx.offers.includes(builtinBase(action, doc))) {
    return 'Workbench does not do it here';
  }

  return '';
}

/**
 * What a context's button carries before the person changes it: everything it can run (nothing hidden), the place's
 * own presses first in the order its face rule prefers them, then the prompts that fit, in the table's order.
 */
export function defaultSelection(contextId) {
  const ctx = ACTION_CONTEXTS[contextId];

  if (!ctx) {
    return [];
  }
  if (!DEFAULTS.has(contextId)) {
    const spread = ACTION_LIST.filter((a) => a.kind !== 'builtin' && a.spread !== false && !ctx.offers.includes(a.id) && !addReason(SHIPPED_ACTIONS[a.id], contextId));

    DEFAULTS.set(contextId, Object.freeze([...ctx.offers, ...spread.map((a) => a.id)]));
  }

  return [...DEFAULTS.get(contextId)];
}

/** The defaults, which depend on the shipped table alone, worked out once per context. */
const DEFAULTS = new Map();

/** The ids on a context's button, in menu order: the person's, else the default. Ids of actions gone are dropped. */
export function selectionOf(contextId, doc = null) {
  const saved = doc?.contexts?.[contextId];

  return (Array.isArray(saved) ? saved : defaultSelection(contextId)).filter((id) => !!actionOf(id, doc));
}

/**
 * An action's label as the button says it: the person's words filled in, else the place's own (even '', a count not
 * read yet), else the shipped words filled in.
 */
export function actionLabel(action, vars = {}, placeLabel = undefined) {
  if (!action) {
    return '';
  }
  if ((action.custom || action.edited) && action.label !== SHIPPED_ACTIONS[action.id]?.label) {
    return fillTemplate(action.label, vars);
  }

  return typeof placeLabel === 'string' ? placeLabel : fillTemplate(action.label, vars);
}

/** Whether a value is there to fill a placeholder with. */
const filled = (value) => value !== undefined && value !== null && String(value) !== '';

/**
 * Whether `action` is offered now where it is not the place's own press: every value it needs is there and the facts
 * gate allows it. A built-in action is only ever the place's own.
 */
export function offeredNow(action, { vars = {}, facts = {} } = {}) {
  if (!action || action.kind === 'builtin') {
    return false;
  }
  if (!actionNeeds(action).every((name) => ACTION_RUNTIME.has(name) || filled(vars[name]))) {
    return false;
  }

  return actionApplies(action.gate || action.id, facts) && (!action.when || !!action.when(facts || {}));
}

/**
 * The button for one place now: `{ context, face, items, empty }`. `offered` is what the place's own rules offer at
 * this moment, `[{ id, label?, host?, description?, disabled? }]` by action id (`host` its own id for the press, `label`
 * its own words for it, `description` a second line it draws under them, what a verdict records on GitHub, `disabled`
 * a row shown but waiting, its description saying on what, `group` which rows it stands with);
 * `face` the id its rule picks. With none to pick it is the first that can be pressed, but never deleting the workspace
 * while its work is open: only where that is the first thing the place offers. Items are the button's actions offered now, in the person's order, each `{ id, label,
 * kind, own, host, isFace, description?, disabled?, danger?, icon? }`; `own` when the place's own press runs it. `empty` when nothing is on
 * the button at all. `groups`: each item says its group, for a line between two of them (ActionButton.vue): the place's
 * own word, else 'agent' for a prompt and '' for the rest.
 */
export function actionButton(contextId, {
  vars = {}, facts = {}, offered = [], face = '', doc = null, groups = false,
} = {}) {
  const ctx = ACTION_CONTEXTS[contextId];
  // An order the person chose is theirs: its rows are not told apart by a line between groups.
  const grouped = groups && !Array.isArray(doc?.contexts?.[contextId]);

  if (!ctx) {
    return {
      context: null, face: null, items: [], empty: true,
    };
  }
  const places = new Map((offered || []).map((one) => (typeof one === 'string' ? { id: one } : one)).filter((one) => one?.id).map((one) => [one.id, one]));
  const selection = selectionOf(contextId, doc);
  const items = [];
  const deletes = new Set();

  for (const id of selection) {
    const action = actionOf(id, doc);
    const base = builtinBase(action, doc);
    const place = places.get(action?.kind === 'builtin' ? base : id) || null;
    // An edit that turned a shipped prompt into a script, or a clone, is not the place's own press any more.
    const own = !!place && (action.kind === 'builtin' || (!action.custom && action.kind === SHIPPED_ACTIONS[id]?.kind));
    const now = own || (!!place && action.kind !== 'builtin') || offeredNow(action, { vars, facts });

    if (now) {
      if (base === 'delete-workspace' && ctx.offers[0] !== base) {
        deletes.add(id);
      }
      items.push({
        id, label: actionLabel(action, vars, own && typeof place.label === 'string' ? place.label : undefined), kind: action.kind, own, host: own ? place.host || base || id : '', isFace: false, ...(own && place.description ? { description: place.description } : {}), ...(own && place.disabled ? { disabled: true } : {}), ...(base === 'delete-workspace' ? { danger: true } : {}), ...(SHIPPED_ACTIONS[base]?.icon ? { icon: SHIPPED_ACTIONS[base].icon } : {}), ...(grouped ? { group: place?.group || (action.kind === 'builtin' ? '' : 'agent') } : {}),
      });
    }
  }
  const faces = items.filter((item) => !deletes.has(item.id));
  const faceItem = faces.find((item) => item.id === face) || faces.find((item) => !item.disabled) || null;

  if (faceItem) {
    faceItem.isFace = true;
  }

  return {
    context: ctx, face: faceItem, items, empty: !selection.length,
  };
}

/**
 * What to send when `id` is pressed and the place's own press is not what runs it: a prompt's words, or a script
 * wrapped for the agent that runs it, filled with `vars`. Null for a built-in action.
 */
export function actionPrompt(id, vars = {}, doc = null) {
  const action = actionOf(id, doc);

  if (!action || action.kind === 'builtin') {
    return null;
  }
  // A docs repository's review, feedback and pull request are the docs skills' (docs-work.mjs), whatever the code's
  // words say; a script or a clone of the person's is theirs.
  const docs = !action.custom && action.kind === 'prompt' ? docsWorkPressPrompt(id, { repo: vars.repo, pr: vars.prNumber, workspace: { name: vars.workspace, repo: vars.repo } }) : '';

  if (docs) {
    return { kind: 'prompt', text: docs, title: actionLabel(action, vars) };
  }
  const text = fillTemplate(action.body, vars);

  return { kind: action.kind, text: action.kind === 'script' ? scriptPrompt(text) : text, title: actionLabel(action, vars) };
}

/**
 * A script, as its workspace's agent is asked to run it: as written, in the checkout, and what it printed said back.
 * A script runs where the work is, and the agent is what runs commands there.
 */
export function scriptPrompt(script) {
  return `Run this script in the workspace's checkout exactly as written, then say what it printed and whether it succeeded. Do nothing else.\n\n\`\`\`sh\n${ String(script || '').trim() }\n\`\`\``;
}

/**
 * The person's edit of a shipped prompt that the place's own press sends with its own words, as the template to
 * send instead, or '' for none: an edit of the words alone (a change of kind runs as a prompt or script of its own).
 */
export function editedTemplate(id, doc = null) {
  const edit = doc?.edited?.[id];

  return edit && typeof edit.body === 'string' && (!edit.kind || edit.kind === SHIPPED_ACTIONS[id]?.kind) ? edit.body : '';
}

/** The old keys' templates the rail's own presses read (`this.prompts`), from the document's edits. */
export function legacyPromptsOf(doc = null) {
  const out = {};

  for (const [key, id] of Object.entries(LEGACY_PROMPT_KEYS)) {
    const template = editedTemplate(id, doc);

    if (template && out[key] === undefined) {
      out[key] = template;
    }
  }

  return out;
}

/** A placeholder's value as a chip shows it: cut to a few words. */
export function shortValue(value, most = 28) {
  const text = String(value ?? '');

  return text.length > most ? `${ text.slice(0, most - 1) }…` : text;
}
