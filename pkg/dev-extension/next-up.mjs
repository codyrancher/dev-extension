/**
 * Next up: what needs the person, in the order they work (2026-11-27, the PM's Next up spec and the
 * person's answers). Pure, for tests/next-up.test.mjs; NextUpWidget feeds it what the page already reads.
 *
 * Every item is a TASK (what it is: a plan to approve, a review requested, a red PR) about a SUBJECT (a
 * conversation, `owner/repo#n`, an issue, a bump). Tasks fall into GROUPS, which are one ordered table with
 * a classifier, so the order the person wants is one place to change. Inside a group, tasks keep the
 * table's order, then each task's own tie-breaks, then the oldest first. One row per subject: a PR that is
 * red and has no reviewers is shown once, as its higher task, with the other as a chip.
 *
 * It decides and reads; it never writes. Snooze and Done are marks the page writes on a press.
 */

import { workClassOf, workspaceClass } from './work-class.mjs';
import { IDENTITY_DEFAULT_REPO as DEFAULT_REPO } from './workspace-identity.mjs';
import { stuckFix } from './components/home/next-up/next-up-views.mjs';

export { workClassOf, workspaceClass, DEV_REPOS, LIVE_WORKSPACE, isDevRepo } from './work-class.mjs';

/** Agents stopped longer ago than this are left out: an agent idle for days is not waiting on anyone. */
export const STOPPED_FOR_MS = 3 * 24 * 3600_000;

/**
 * Every task: what its row needs from the person, and its primary. A primary either STARTS an agent or a
 * workspace (`starts`: one press, behind requireSetup, and the row says "Started"), or IS a decision,
 * which opens the task's decision source with that decision's control inside it (`opens`), or answers an
 * agent in the card itself (`inline`: the four one-decision agent prompts, the designer's §6), or acts in
 * place (Done). Nothing here navigates: every view opens over My Work (DECISION_SOURCES).
 */
export const TASKS = {
  'agent-plan':        { label: 'Plan to approve', primary: { id: 'answer', label: 'Approve plan', inline: true } },
  'agent-permission':  { label: 'Permission to give', primary: { id: 'answer', label: 'Answer', inline: true } },
  'agent-question':    { label: 'Question for you', primary: { id: 'answer', label: 'Answer', inline: true } },
  'agent-stopped':     { label: 'Stopped, waiting for you', primary: { id: 'answer', label: 'Reply', inline: true } },
  'agent-stuck':       { label: 'Errored or stuck', primary: { id: 'open-source', label: 'See what happened', opens: true } },
  'review-post':       { label: 'Every finding is marked good', primary: { id: 'open-source', label: 'Post the review', opens: true } },
  'review-findings':   { label: 'Findings waiting for your pass', primary: { id: 'open-source', label: 'Go through findings', opens: true } },
  'review-response':   { label: 'New commits since your review', primary: { id: 'review-again', label: 'Review the new commits', starts: true } },
  'review-asked':      { label: 'Review requested', primary: { id: 'review', label: 'Start the review', starts: true } },
  'review-unstarted':  { label: 'Your review has not started', primary: { id: 'review', label: 'Start the review', starts: true } },
  'reply-drafts':      { label: 'Replies drafted, not sent', primary: { id: 'open-source', label: 'Send replies', opens: true } },
  'changes-requested': { label: 'Changes requested', primary: { id: 'address-feedback', label: 'Address feedback', starts: true } },
  'fix-feedback':      { label: 'Reviewers answered you', primary: { id: 'address-feedback', label: 'Address feedback', starts: true } },
  rerequest:           { label: 'Re-request review', primary: { id: 'open-source', label: 'Re-request review', opens: true } },
  'jira-urgent':       { label: 'Blocker or Critical Jira bug', primary: { id: 'jira-triage', label: 'Triage', starts: true } },
  stalled:             { label: 'Stalled', primary: { id: 'open-source', label: 'Reply', opens: true } },
  'issue-in-progress': { label: 'In progress, no workspace', primary: { id: 'fix', label: 'Start fix', starts: true } },
  'jira-bug':          { label: 'Jira bug needing a step', primary: { id: 'jira-triage', label: 'Triage', starts: true } },
  'issue-not-started': { label: 'Assigned, not started', primary: { id: 'fix', label: 'Start fix', starts: true } },
  'pick-up':           { label: 'Pick up unassigned work', primary: { id: 'open-source', label: 'Pick one', opens: true } },
  conflicts:           { label: 'Conflicts with the base branch', primary: { id: 'resolve-conflicts', label: 'Resolve conflicts', starts: true } },
  'pr-red':            { label: 'Your PR is red', primary: { id: 'fix-ci', label: 'Fix CI', starts: true } },
  'needs-reviewers':   { label: 'Needs reviewers', primary: { id: 'open-source', label: 'Request reviewers', opens: true } },
  'no-pr':             { label: 'Finished work with no PR', primary: { id: 'create-pr', label: 'Create the PR', starts: true } },
  'draft-to-read':     { label: 'The agent\'s draft PR to read', primary: { id: 'open-source', label: 'Mark ready', opens: true } },
  'draft-green':       { label: 'Draft is green', primary: { id: 'open-source', label: 'Mark ready', opens: true } },
  behind:              { label: 'Behind the base branch', primary: { id: 'open-source', label: 'Update branch', opens: true } },
  thin:                { label: 'PR says nothing about itself', primary: { id: 'describe', label: 'Describe it', starts: true } },
  dependabot:          { label: 'Dependabot', primary: { id: 'bot-review', label: 'Review', starts: true } },
  'my-task':           { label: 'Your task', primary: { id: 'done', label: 'Done' } },
  merge:               { label: 'Approved and green', primary: { id: 'open-source', label: 'Merge', opens: true } },
};

/**
 * Where each task's decision is made (the PM's A7, 2026-11-27): the view that holds what the person needs
 * to decide, opened over My Work, scrolled to and focused on `focus`. The row's title opens it, and so does
 * a primary that is itself the decision. Views: `chat` (InlineChat), `screen` (an errored agent's pane, read
 * only), `pr` (WorkspacePr, with or without a workspace), `change` (WorkspaceReview), `issue`, `jira`,
 * `reviewers` (the staged picker), `pool`, `bot` (a Dependabot row's detail), `task` (a Focus task's text).
 * `strip` adds the workspace's stage line above it.
 */
export const DECISION_SOURCES = {
  'agent-plan':        { view: 'chat', focus: 'question' },
  'agent-permission':  { view: 'chat', focus: 'question' },
  'agent-question':    { view: 'chat', focus: 'question' },
  'agent-stopped':     { view: 'chat', focus: 'composer', strip: true },
  'agent-stuck':       { view: 'screen', focus: 'error' },
  'review-post':       { view: 'pr', focus: 'verdict' },
  'review-findings':   { view: 'pr', focus: 'first:finding' },
  'review-response':   { view: 'pr', focus: 'since-review' },
  'review-asked':      { view: 'pr', focus: 'summary' },
  'review-unstarted':  { view: 'pr', focus: 'summary', strip: true },
  'reply-drafts':      { view: 'pr', focus: 'first:draft' },
  'changes-requested': { view: 'pr', focus: 'first:changes' },
  'fix-feedback':      { view: 'pr', focus: 'filter:unresolved' },
  rerequest:           { view: 'pr', focus: 'reviewers' },
  'jira-urgent':       { view: 'jira', focus: 'step' },
  stalled:             { view: 'chat', focus: 'composer', strip: true },
  'issue-in-progress': { view: 'issue', focus: 'body' },
  'jira-bug':          { view: 'jira', focus: 'step' },
  'issue-not-started': { view: 'issue', focus: 'body' },
  'pick-up':           { view: 'pool', focus: 'first' },
  conflicts:           { view: 'pr', focus: 'mergeability' },
  'pr-red':            { view: 'pr', focus: 'tab:checks' },
  'needs-reviewers':   { view: 'reviewers', focus: 'first' },
  'no-pr':             { view: 'change', focus: 'files' },
  'draft-to-read':     { view: 'change', focus: 'files' },
  'draft-green':       { view: 'pr', focus: 'checklist' },
  behind:              { view: 'pr', focus: 'mergeability' },
  thin:                { view: 'pr', focus: 'summary' },
  dependabot:          { view: 'bot', focus: 'verdict' },
  'my-task':           { view: 'task', focus: 'text' },
  merge:               { view: 'pr', focus: 'approvals' },
};

/**
 * What each decision needs beyond its target, one press away in its sheet (the PM's A7.2): each entry is a
 * view and a place in it, read only when pressed. `DECISION_SOURCES[task].context` lists them.
 */
const C = {
  turns:     { id: 'turns', label: 'The conversation', view: 'chat', focus: 'composer' },
  screen:    { id: 'screen', label: 'The screen', view: 'screen', focus: 'error' },
  change:    { id: 'change', label: 'The change', view: 'change', focus: 'files' },
  summary:   { id: 'summary', label: 'The PR', view: 'pr', focus: 'summary' },
  ci:        { id: 'ci', label: 'CI', view: 'pr', focus: 'tab:checks' },
  files:     { id: 'files', label: 'Files', view: 'pr', focus: 'tab:files' },
  since:     { id: 'since', label: 'Since your review', view: 'pr', focus: 'since-review' },
  comments:  { id: 'comments', label: 'Comments since', view: 'pr', focus: 'filter:since-review' },
  threads:   { id: 'threads', label: 'Unresolved threads', view: 'pr', focus: 'filter:unresolved' },
  drafts:    { id: 'drafts', label: 'Drafted replies', view: 'pr', focus: 'first:draft' },
  reviewers: { id: 'reviewers', label: 'Reviewers', view: 'pr', focus: 'reviewers' },
  approvals: { id: 'approvals', label: 'Approvals and checks', view: 'pr', focus: 'approvals' },
  findings:  { id: 'findings', label: 'Findings', view: 'pr', focus: 'first:finding' },
  issue:     { id: 'issue', label: 'The issue', view: 'issue', focus: 'body' },
  bug:       { id: 'bug', label: 'The bug', view: 'jira', focus: 'step' },
  picker:    { id: 'picker', label: 'Suggested reviewers', view: 'reviewers', focus: 'first' },
  pool:      { id: 'pool', label: 'The pool', view: 'pool', focus: 'first' },
  bot:       { id: 'bot', label: 'The bump', view: 'bot', focus: 'verdict' },
  task:      { id: 'task', label: 'The task', view: 'task', focus: 'text' },
};
const CONTEXT = {
  'agent-plan':        [C.turns, C.change],
  'agent-permission':  [C.turns, C.change],
  'agent-question':    [C.turns, C.summary],
  'agent-stopped':     [C.turns, C.change],
  'agent-stuck':       [C.screen, C.turns],
  'review-post':       [C.findings, C.comments, C.since, C.ci, C.files],
  'review-findings':   [C.findings, C.comments, C.since, C.ci, C.files],
  'review-response':   [C.since, C.comments, C.ci, C.files],
  'review-asked':      [C.summary, C.ci, C.files, C.reviewers],
  'review-unstarted':  [C.summary, C.ci, C.files, C.turns],
  'reply-drafts':      [C.drafts, C.threads, C.since, C.ci],
  'changes-requested': [C.threads, C.drafts, C.since, C.ci],
  'fix-feedback':      [C.threads, C.drafts, C.since, C.ci],
  rerequest:           [C.reviewers, C.threads, C.ci, C.since],
  'jira-urgent':       [C.bug],
  stalled:             [C.turns, C.change, C.issue],
  'issue-in-progress': [C.issue],
  'jira-bug':          [C.bug],
  'issue-not-started': [C.issue],
  'pick-up':           [C.pool],
  conflicts:           [C.summary, C.ci, C.files],
  'pr-red':            [C.ci, C.files, C.summary],
  'needs-reviewers':   [C.picker, C.summary],
  'no-pr':             [C.change, C.issue],
  'draft-to-read':     [C.change, C.summary, C.ci],
  'draft-green':       [C.summary, C.ci, C.reviewers],
  behind:              [C.summary, C.ci],
  thin:                [C.summary, C.files],
  dependabot:          [C.bot, C.ci, C.files],
  'my-task':           [C.task],
  merge:               [C.approvals, C.threads, C.summary],
};

for (const [task, list] of Object.entries(CONTEXT)) {
  DECISION_SOURCES[task].context = list;
}

/** The source an item opens: its task's, with what the row's data changes (a PR with no workspace has no change to show). */
export function sourceOf(item) {
  const source = DECISION_SOURCES[item?.task] || { view: 'pr', focus: 'summary' };

  if (source.view === 'change' && !item.workspace) {
    return { ...source, view: 'pr', focus: 'tab:files' };
  }
  if (source.view === 'chat' && !item.conversation && !item.workspace) {
    return { view: 'task', focus: 'text' };
  }

  return source;
}

const AGENT_TASKS = [['agent-plan', 'agent-permission', 'agent-question'], 'agent-stopped', 'agent-stuck'];

/**
 * The order: the groups top to bottom, each with its tasks in order (a nested list ranks together, by
 * age). Every item of a group ranks above every item of the next. `cls` is the class a group takes
 * (work-class.mjs): issue and review work in groups 1 to 5, everything else in the last group, which keeps
 * the same order inside it, agents first. The person's order is this table and nothing else.
 */
export const NEXT_UP_ORDER = [
  { id: 'agents', title: 'Agents waiting on you', empty: 'No agent is waiting on you on issue or review work.', cls: 'work', tasks: AGENT_TASKS },
  { id: 'reviews', title: 'Reviews for others', empty: 'No review is waiting on you.', cls: 'work', tasks: ['review-post', 'review-findings', 'review-response', 'review-asked', 'review-unstarted'] },
  { id: 'responding', title: 'Reviewers answered you', empty: 'No reviewer is waiting on an answer.', cls: 'work', tasks: ['reply-drafts', 'changes-requested', 'fix-feedback', 'rerequest'] },
  // Jira only on interrupt duty (the person's flag): Blocker and Critical first, the rest after the GitHub
  // issues in progress, by priority.
  { id: 'issues', title: 'Issues and bugs', empty: 'No issue or bug is waiting.', cls: 'work', tasks: ['jira-urgent', 'stalled', 'issue-in-progress', 'jira-bug', 'issue-not-started', 'pick-up'] },
  {
    id: 'smaller', title: 'Smaller tasks', empty: 'Nothing small is waiting.', cls: 'work',
    tasks: ['conflicts', 'pr-red', 'needs-reviewers', 'no-pr', 'draft-to-read', 'draft-green', 'behind', 'thin', 'dependabot', 'my-task', 'merge'],
  },
  {
    id: 'other', title: 'Other: Dev and drawer', note: 'Not about issues or reviews: the drawer, the live build, other workspaces.', empty: 'Nothing else is waiting.', cls: 'other',
    tasks: [...AGENT_TASKS, '*'],
  },
];

/** The Jira positions interrupt duty switches on (A6): off duty, no Jira queue item is listed. */
export const DUTY_TASKS = ['jira-urgent', 'jira-bug'];

/** The order with interrupt duty on or off: the same table, with or without its two Jira entries. */
export function orderFor({ interruptDuty = false, order = NEXT_UP_ORDER } = {}) {
  if (interruptDuty) {
    return order;
  }

  return order.map((g) => ({ ...g, tasks: g.tasks.filter((t) => !DUTY_TASKS.includes(t)) }));
}

/** The group an item is in: other-class items in the last group, work items in the group that lists their task. */
export function groupOf(item, order = NEXT_UP_ORDER) {
  if (item.cls === 'other') {
    return order[order.length - 1];
  }

  return order.find((g) => g.cls === 'work' && g.tasks.flat().includes(item.task)) || null;
}

/**
 * Where an item's task stands inside its group: a nested list is one place. The last group's `*` holds
 * whatever is not an agent, in the order the work groups give those tasks.
 */
export function tierOf(item, order = NEXT_UP_ORDER) {
  const group = groupOf(item, order);

  if (!group) {
    return Infinity;
  }
  const at = group.tasks.findIndex((t) => (Array.isArray(t) ? t.includes(item.task) : t === item.task));

  if (at >= 0) {
    return at;
  }
  const star = group.tasks.indexOf('*');
  const sequence = order.filter((g) => g.cls === 'work').flatMap((g) => g.tasks.flat());

  return star >= 0 ? star + (sequence.indexOf(item.task) + 1) / 1000 : Infinity;
}

/**
 * Markdown as one plain line, for a card's excerpt: links become their words, emphasis and code marks
 * go, and line breaks become spaces. The card clamps it to its lines with an ellipsis.
 */
export function plainLine(text) {
  return String(text || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__|\*|_|~~|`{1,3})(\S[^\n]*?)\1/g, '$2')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The tasks that are reviews of someone else's PR: their facts line names the author. */
const REVIEWS_OF_OTHERS = new Set(['review-post', 'review-findings', 'review-response', 'review-asked', 'review-unstarted', 'reviewing-open']);

/**
 * A row's facts after its state and age (desktop.md §2.3): `#n`, `in <workspace>` when there is one, the
 * author for a review of someone else's PR, and the repository only when it is not the default one. A bug
 * says its key and priority; anything else its place.
 */
export function factsOf(item) {
  if (item?.origin === 'bug') {
    return [item.data?.bug?.key, item.data?.bug?.priority].filter(Boolean).join(' · ');
  }
  if (!item?.number) {
    return item?.workspace ? `in ${ item.workspace }` : (item?.where || '');
  }
  const author = REVIEWS_OF_OTHERS.has(item.task) ? item.data?.pr?.author : '';

  return [
    `#${ item.number }`,
    item.workspace ? `in ${ item.workspace }` : '',
    author ? `@${ author }` : '',
    item.repo && lower(item.repo) !== lower(DEFAULT_REPO) ? item.repo : '',
  ].filter(Boolean).join(' · ');
}

const time = (when) => Date.parse(when || '') || 0;
const lower = (text) => String(text || '').trim().toLowerCase();
const prKey = (repo, number) => `${ lower(repo) }#${ Number(number) }`;
const ciGreen = (checks) => !!checks && !checks.failing && !checks.pending && Number(checks.total) > 0;
const FINISHED = new Set(['merged', 'approved', 'bug-done']);
const JIRA_PRIORITY = ['blocker', 'critical', 'major', 'normal', 'minor', 'trivial'];
const BOARD = ['ready', 'to do', 'todo', 'backlog'];

const jiraRank = (item) => {
  const at = JIRA_PRIORITY.indexOf(lower(item.data?.bug?.priority));

  return at < 0 ? JIRA_PRIORITY.length : at;
};
const boardRank = (item) => {
  const name = lower(item.data?.issue?.projectStatus?.name);
  const at = BOARD.findIndex((b) => name.includes(b));

  return name ? (at < 0 ? BOARD.length : at) : BOARD.length + 1;
};
const dueRank = (item) => time(item.data?.issue?.milestoneDue) || Infinity;

/** Each task's own tie-breaks, before the oldest first. */
const TIES = {
  'changes-requested': () => 0,
  'review-response':   (a, b) => Number(!!b.data.byName) - Number(!!a.data.byName),
  'review-asked':      (a, b) => Number(!!b.data.byName) - Number(!!a.data.byName) || Number(!!a.data.red) - Number(!!b.data.red),
  'pr-red':            (a, b) => Number(!!a.data.draft) - Number(!!b.data.draft),
  dependabot:          (a, b) => (a.data.rank ?? 9) - (b.data.rank ?? 9),
  'agent-stopped':     (a, b) => Number(!!a.data.seen) - Number(!!b.data.seen),
  'my-task':           (a, b) => (a.data.index ?? 0) - (b.data.index ?? 0),
  'jira-bug':          (a, b) => jiraRank(a) - jiraRank(b),
  'jira-urgent':       (a, b) => jiraRank(a) - jiraRank(b),
  'issue-not-started': (a, b) => boardRank(a) - boardRank(b) || dueRank(a) - dueRank(b),
};

/**
 * Rank items: their group, then their task's place in it, both from the order table and nothing else;
 * then the task's own tie-breaks, then the longest waiting first. A task the table does not list sorts last.
 */
export function rank(items, order = NEXT_UP_ORDER) {
  const at = (item) => {
    const g = groupOf(item, order);

    return g ? order.indexOf(g) : order.length;
  };

  return [...items].sort((a, b) => (
    at(a) - at(b) ||
    tierOf(a, order) - tierOf(b, order) ||
    (a.task === b.task && TIES[a.task] ? TIES[a.task](a, b) : 0) ||
    (time(a.at) || Infinity) - (time(b.at) || Infinity)
  ));
}

// ── Building the items ──────────────────────────────────────────────────────────────────────────────

/** The registrar row of a workspace by name, for its class. */
const rowsByName = (workspaces) => new Map((workspaces || []).map((w) => [w.name, w]));

// ── Resolve in the card: stopped-agent titles (resolve-in-card.md, the person 2026-11-27) ──
/** A workspace's own name is not a subject: `lte-issue-19530`, `issue-18062`, `lte-pr-1107`. */
const WORKSPACE_NAME = /^lte-[\w-]+$|^(issue|pr|bug)-\d+[\w-]*$/i;

/**
 * An agent card's title: the work's subject (the conversation's, the workspace status's or the registrar
 * row's title), never the workspace's name. With no subject known, the agent's last question, then the
 * first line of its last words; then what the workspace's name says it is for ("Issue #19530").
 */
export function agentTitle(c, { status = null, row = null, drawer = false } = {}) {
  const ws = String(c?.workspace || '');
  const subject = [c?.title, status?.title, row?.title].map((t) => String(t || '').trim())
    .find((t) => t && t !== ws && !WORKSPACE_NAME.test(t));

  if (subject) {
    return subject;
  }
  const q = c?.question || {};
  const asked = plainLine(q.questions?.[0]?.question || q.question || q.text || q.header || '');

  if (asked) {
    return asked.slice(0, 160);
  }
  const said = plainLine(String(c?.said || '').split('\n').find((line) => line.trim()) || '');

  if (said) {
    return said.slice(0, 160);
  }
  const named = /(issue|pr)-(\d+)/i.exec(ws);

  if (named) {
    return `${ named[1].toLowerCase() === 'pr' ? 'Pull request' : 'Issue' } #${ named[2] }`;
  }

  return drawer ? 'A drawer conversation' : 'An agent waiting on you';
}
// ── end: stopped-agent titles ──

/**
 * Agents, per conversation, in any workspace or the drawer: a plan, a permission or input, a question, a
 * stop or a failure. Each takes its workspace's class, so the drawer and the live build land in the last
 * group, asking or not.
 */
export function agentItems(conversations = [], { statuses = {}, workspaces = [], now = Date.now() } = {}) {
  const out = [];
  const rows = rowsByName(workspaces);

  for (const c of conversations || []) {
    if (!c?.id || c.resting || ['working', 'none'].includes(c.state)) {
      continue;
    }
    const stage = statuses[c.workspace]?.stage || '';
    const tool = c.question?.tool || '';
    const note = String(c.notification || c.note || '');
    let task = '';

    if (tool === 'ExitPlanMode') {
      task = 'agent-plan';
    } else if (tool === 'AskUserQuestion') {
      task = 'agent-question';
    } else if (c.state === 'input') {
      task = 'agent-permission';
    } else if (c.event === 'StopFailure' || /quota|sign.?in|log.?in|auth/i.test(note) || (c.state === 'gone' && c.workspace && stage && !FINISHED.has(stage))) {
      task = 'agent-stuck';
    } else if (['idle', 'finished'].includes(c.state) && c.alive !== false && (note === 'idle_prompt' || !c.workspace || c.state === 'finished') && !FINISHED.has(stage) && now - time(c.changedAt) < STOPPED_FOR_MS) {
      task = 'agent-stopped';
    }
    if (!task) {
      continue;
    }
    const drawer = c.kind === 'drawer' || !c.workspace;

    out.push({
      key:          `conv:${ c.id }`,
      subject:      `conv:${ c.id }`,
      task,
      cls:          workClassOf({ conversation: c.id, kind: c.kind, workspace: c.workspace, row: rows.get(c.workspace) }),
      conversation: c.id,
      workspace:    c.workspace || '',
      origin:       drawer ? 'drawer' : 'workspace',
      // The work's subject, never the workspace's name (agentTitle).
      title:        agentTitle(c, { status: statuses[c.workspace], row: rows.get(c.workspace), drawer }),
      where:        drawer ? 'drawer' : `in ${ c.workspace }`,
      needs:        TASKS[task].label,
      why:          c.said ? String(c.said).slice(0, 300) : '',
      at:           c.changedAt || c.at || '',
      changedAt:    c.changedAt || c.at || '',
      url:          '',
      // `event` and `state` say a crash from a sign-in wall (next-up-views.mjs stuckFix).
      data:         {
        question: c.question || null, said: c.said || '', seen: !!c.seen, notification: note, event: c.event || '', state: c.state || '',
      },
    });
  }

  // A workspace's stopped conversations are one row, its newest: the others are older turns of the same wait.
  const newest = new Map();

  for (const item of out) {
    if (item.task === 'agent-stopped' && item.workspace && time(item.at) > time(newest.get(item.workspace)?.at)) {
      newest.set(item.workspace, item);
    }
  }

  return out.filter((item) => item.task !== 'agent-stopped' || !item.workspace || newest.get(item.workspace) === item);
}

/**
 * The workspaces' stages: a review to post or go through, new commits, a review not started, feedback and
 * drafted replies, a draft to read, work with no PR, a stalled fix or bug. `context` holds what was read
 * for the rows on show: `{ findingsPending, findingsGood, drafts }` by subject.
 */
export function workspaceItems({
  statuses = {}, workspaces = [], conversations = [], context = {},
} = {}) {
  const out = [];
  const busy = new Set((conversations || []).filter((c) => c.workspace && ['working', 'input'].includes(c.state)).map((c) => c.workspace));

  for (const w of workspaces || []) {
    const s = statuses[w.name];

    if (!s) {
      continue;
    }
    const repo = w.repo || 'rancher/dashboard';
    const subject = s.pr ? prKey(repo, s.pr) : `ws:${ w.name }`;
    const at = new Date(s.othersAt || s.readAt || 0).getTime() ? new Date(s.othersAt || s.readAt).toISOString() : (w.createdAt || '');
    const base = {
      workspace: w.name, repo, number: s.pr || 0, subject, key: subject, title: s.title || w.title || w.name, where: `in ${ w.name }`,
      at, changedAt: at, url: s.links?.find((l) => /^PR/.test(l.label))?.url || '', origin: 'workspace', cls: workspaceClass(w), data: { label: s.label || '', status: s },
    };
    const push = (task, extra = {}) => out.push({ ...base, task, needs: TASKS[task].label, why: s.label || '', ...extra, data: { ...base.data, ...(extra.data || {}) } });
    const ctx = context[subject] || {};
    // Nobody is moving it: no conversation in it working or asking, and the status's agent is not.
    const idle = !busy.has(w.name) && ['idle', 'finished', 'none', ''].includes(s.agent || '');

    if (s.kind === 'review') {
      if (s.stage === 'findings') {
        if (ctx.findingsPending === 0 && ctx.findingsGood > 0) {
          push('review-post', { needs: `Post your review: ${ ctx.findingsGood } finding${ ctx.findingsGood === 1 ? '' : 's' } marked good` });
        } else {
          push('review-findings', ctx.findingsPending === 0 ? { needs: 'Finish the review', data: { empty: true } } : { data: { pending: ctx.findingsPending } });
        }
      } else if (s.stage === 'response') {
        push('review-response');
      } else if (s.stage === 'agent' && !s.reviewed && idle) {
        push('review-unstarted');
      }
    } else if (s.kind === 'fix') {
      if ((ctx.drafts || []).length) {
        push('reply-drafts', { data: { drafts: ctx.drafts } });
      }
      if (s.stage === 'feedback') {
        push('fix-feedback');
      } else if (s.stage === 'draft') {
        push('draft-to-read');
      } else if (s.stage === 'code' && !s.pr && idle) {
        push('no-pr');
      } else if (['assess', 'code'].includes(s.stage) && idle) {
        push('stalled', { why: s.label || 'The agent stopped here and nothing is running.' });
      }
    } else if (s.kind === 'jira' && ['bug-new', 'bug-triage', 'bug-prioritized'].includes(s.stage) && idle && s.agent && s.agent !== 'none') {
      push('stalled', { why: s.label || 'The agent stopped here and nothing is running.' });
    }
  }

  return out;
}

/** The person's own PRs: drafted replies, changes requested, re-request, conflicts, red, reviewers, a green draft, behind, thin, merge. */
export function mineItems(mine = [], { workspaceOf = () => '', context = {} } = {}) {
  const out = [];

  for (const pr of mine || []) {
    const subject = prKey(pr.repo, pr.number);
    const base = {
      subject, key: subject, repo: pr.repo, number: pr.number, title: `#${ pr.number } ${ pr.title }`, url: pr.url, workspace: workspaceOf(pr), where: pr.repo,
      at: pr.updatedAt || pr.createdAt || '', changedAt: pr.pushedAt || pr.updatedAt || '', origin: 'pr', cls: workClassOf({ repo: pr.repo }), data: { pr, draft: !!pr.draft },
    };
    const push = (task, extra = {}) => out.push({ ...base, task, needs: TASKS[task].label, why: '', ...extra, data: { ...base.data, ...(extra.data || {}) } });
    const changes = pr.reviewDecision === 'CHANGES_REQUESTED';
    const asked = (pr.reviewers || []).length > 0;
    const drafts = context[subject]?.drafts || [];

    if (drafts.length) {
      push('reply-drafts', { data: { drafts } });
    }
    if (changes && !asked && time(pr.pushedAt) > time(pr.commentedAt)) {
      push('rerequest', { why: 'You pushed since the changes were asked for, and nobody is asked to look again.' });
    } else if (changes) {
      push('changes-requested', { why: 'Changes were requested.', data: { changes: true } });
    }
    if (pr.mergeState === 'DIRTY') {
      push('conflicts', { why: 'CI means nothing until it merges.' });
    }
    if (pr.checks?.failing) {
      push('pr-red', { why: `${ pr.checks.failing } check${ pr.checks.failing === 1 ? '' : 's' } failing`, data: { verdict: context[subject]?.verdict || null } });
    }
    if (!pr.draft && !asked && !changes && pr.reviewDecision !== 'APPROVED') {
      push('needs-reviewers', { why: 'Open, and nobody is asked to look at it.' });
    }
    if (pr.draft && ciGreen(pr.checks)) {
      push('draft-green', { why: 'The draft\'s checks are green.' });
    }
    if (pr.approved && !pr.draft && ciGreen(pr.checks) && pr.mergeState !== 'DIRTY') {
      push('merge', { why: 'Approved, and every check is green.' });
    }
    if (pr.mergeState === 'BEHIND') {
      push('behind', { why: 'The base branch has moved on.' });
    }
    if (!pr.draft && String(pr.body || '').trim().length < 40) {
      push('thin', { why: 'A reviewer has to read the diff to find out what it is for.' });
    }
  }

  return out;
}

/** PRs waiting on the person's review: new commits since their review, a request, or (last) nothing new. */
export function reviewingItems(reviewing = [], assignedPrs = []) {
  const out = [];
  const assigned = new Set((assignedPrs || []).map((pr) => prKey(pr.repo, pr.number)));
  const rows = [...(reviewing || []), ...(assignedPrs || []).filter((pr) => !(reviewing || []).some((r) => prKey(r.repo, r.number) === prKey(pr.repo, pr.number)))];

  for (const pr of rows) {
    const subject = prKey(pr.repo, pr.number);
    const byName = !!pr.reviewRequested || assigned.has(subject);
    const base = {
      subject, key: subject, repo: pr.repo, number: pr.number, title: `#${ pr.number } ${ pr.title }`, url: pr.url, workspace: '', where: pr.repo,
      at: pr.updatedAt || pr.createdAt || '', changedAt: pr.pushedAt || pr.updatedAt || '', origin: 'pr', cls: workClassOf({ repo: pr.repo }), data: { pr, byName, red: !!pr.checks?.failing },
    };
    let task;

    if (pr.reviewedAt && time(pr.pushedAt) > time(pr.reviewedAt)) {
      task = 'review-response';
      base.at = pr.pushedAt;
    } else if (byName || !pr.reviewedAt) {
      task = 'review-asked';
    } else {
      // A PR you reviewed, still open, with nothing new: it asks nothing, so it is not in Next up
      // (resolve-in-card.md §3; the person can put it back as one line in NEXT_UP_ORDER and here).
      continue;
    }
    out.push({ ...base, task, needs: TASKS[task].label, why: pr.author ? `by @${ pr.author }` : '' });
  }

  return out;
}

/** Assigned issues (in progress with no workspace, or not started), the person's Focus tasks, the pool. */
export function otherItems({
  issues = [], hasWorkspace = () => false, tasks = [], unassigned = [], poolRepo = 'rancher/dashboard',
} = {}) {
  const out = [];

  for (const issue of issues || []) {
    if (hasWorkspace(issue)) {
      continue;
    }
    const started = /progress|working/i.test(issue.projectStatus?.name || '');
    const task = started ? 'issue-in-progress' : 'issue-not-started';
    const subject = `issue:${ prKey(issue.repo, issue.number) }`;

    out.push({
      subject, key: subject, task, repo: issue.repo, number: issue.number, title: `#${ issue.number } ${ issue.title }`, url: issue.url, workspace: '', where: issue.repo,
      needs: TASKS[task].label, why: issue.projectStatus ? `The board says ${ issue.projectStatus.name }.` : '', at: issue.assignedAt || issue.createdAt || '', changedAt: issue.createdAt || '',
      origin: 'issue', cls: workClassOf({ repo: issue.repo }), data: { issue },
    });
  }
  (tasks || []).forEach((task, index) => {
    out.push({
      subject: `manual:${ task.id }`, key: `manual:${ task.id }`, task: 'my-task', title: task.title || 'A task', needs: TASKS['my-task'].label, why: task.why || '', url: '', workspace: '', where: '',
      at: task.createdAt || '', changedAt: task.createdAt || '', origin: 'task', cls: 'work', data: { task, index },
    });
  });
  if ((unassigned || []).length) {
    out.push({
      subject: `pool:${ lower(poolRepo) }`, key: `pool:${ lower(poolRepo) }`, task: 'pick-up', title: `${ unassigned.length } unassigned issues in ${ poolRepo }`, needs: TASKS['pick-up'].label, why: 'For when nothing else is waiting.',
      url: `https://github.com/${ poolRepo }/issues?q=${ encodeURIComponent('is:open is:issue no:assignee') }`, workspace: '', where: poolRepo, at: '', changedAt: '', origin: 'pool', cls: 'work', data: {},
    });
  }

  return out;
}

/**
 * Dependabot: a critical advisory, a bump its review cleared, a high advisory, a bump that said stop, then
 * the rest. A verdict is matched without case (it is stored lowercase), and a red or stopped bump never
 * leads with Merge.
 */
export function dependabotItems({ groups = [], prs = [], reviews = {}, repo = '' } = {}) {
  const out = [];
  const sevRank = { critical: 0, high: 2, medium: 5, low: 6 };
  const cls = workClassOf({ repo });

  for (const g of groups || []) {
    const sev = lower(g.severity);

    out.push({
      subject: `alert:${ g.slug || g.ghsaId }`, key: `alert:${ g.slug || g.ghsaId }`, task: 'dependabot', title: g.title || g.summary || g.ghsaId, url: g.url, workspace: '', where: repo, repo,
      needs: `A ${ sev } advisory`, why: (g.packages || []).join(', '), at: g.createdAt || '', changedAt: g.updatedAt || g.createdAt || '', origin: 'alert', cls, data: { kind: 'advisory', rank: sevRank[sev] ?? 7, group: g },
    });
  }
  for (const pr of prs || []) {
    const review = reviews?.[String(pr.number)] || null;
    const verdict = lower(review?.verdict);
    const green = ciGreen(pr.ci);
    const kind = verdict === 'merge' ? 'cleared' : (verdict === 'stop' ? 'stopped' : (green ? 'green' : 'red'));

    out.push({
      subject: prKey(repo, pr.number), key: `bot:${ pr.number }`, task: 'dependabot', repo, number: pr.number, title: `#${ pr.number } ${ pr.packageName || pr.title }`, url: pr.url, workspace: review?.workspace || '', where: repo,
      needs: { cleared: 'A bump your review cleared', stopped: 'A bump the review stopped', green: 'A green bump, not reviewed', red: 'A red bump, not reviewed' }[kind],
      why: review?.reason || (pr.fromVersion ? `${ pr.fromVersion } → ${ pr.toVersion }` : ''), at: pr.updatedAt || '', changedAt: pr.updatedAt || '', origin: 'bot', cls, data: {
        kind, rank: { cleared: 1, stopped: 3, green: 4, red: 8 }[kind], pr, review, green,
      },
    });
  }

  return out;
}

/** Whether a Jira bug is nobody's turn: waiting on its reporter. */
const waitingOnReporter = (bug, cat) => cat?.id === 'waiting' || /waiting for reporter/i.test(bug?.status || '');

/**
 * SURE bugs needing a triage, reproduce or fix step, only while the person is on interrupt duty: Blocker and
 * Critical lead the issue group, the rest follow the GitHub issues in progress. None at all off duty.
 */
export function jiraItems(queue, { triageOf = () => '', interruptDuty = false } = {}) {
  const out = [];
  const seen = new Set();

  if (!interruptDuty) {
    return out;
  }
  for (const cat of queue?.categories || []) {
    for (const bug of cat.bugs || []) {
      const step = triageOf(bug, cat);

      if (!step || seen.has(bug.key) || waitingOnReporter(bug, cat)) {
        continue;
      }
      seen.add(bug.key);
      const urgent = ['blocker', 'critical'].includes(lower(bug.priority));
      const task = urgent ? 'jira-urgent' : 'jira-bug';

      out.push({
        subject: `bug:${ bug.key }`, key: `bug:${ bug.key }`, task, title: `${ bug.key } ${ bug.summary }`, url: bug.url, workspace: '', where: 'Jira',
        needs: `${ step } it`, why: [bug.priority, bug.status].filter(Boolean).join(' · '), at: bug.created || '', changedAt: bug.updated || '', origin: 'bug', cls: 'work', data: { bug, cat, step },
      });
    }
  }

  return out;
}

/**
 * One row per subject: the highest-ranked task wins, and the others ride along as chips. A subject's key
 * carries its repository, so two PRs with the same number in two repositories stay two rows.
 */
export function oneRowPerSubject(items, order = NEXT_UP_ORDER) {
  const best = new Map();

  for (const item of rank(items, order)) {
    const held = best.get(item.subject);

    if (!held) {
      best.set(item.subject, { ...item, chips: [] });
    } else if (held.task !== item.task && !held.chips.includes(TASKS[item.task].label)) {
      held.chips.push(TASKS[item.task].label);
      // What the lower task knew is kept for the row's perform (drafts, a CI verdict).
      held.data = { ...item.data, ...held.data, drafts: held.data.drafts || item.data.drafts, verdict: held.data.verdict || item.data.verdict };
    }
  }

  return [...best.values()];
}

const n = (count, one, many) => `${ count } ${ count === 1 ? one : many }`;
const firstSentence = (text) => (plainLine(text).match(/^.*?[.!?](\s|$)/) || [plainLine(text)])[0].trim();
/**
 * An agent's last words for its prep line: the first sentence, or, when the title already is its words
 * (agentTitle), the sentence after the one the title holds; nothing when there is none (the line is dropped).
 */
const wordsAfterTitle = (item, said) => {
  const words = plainLine(said);
  const title = plainLine(item?.title || '');

  if (!title || !words.startsWith(title)) {
    return firstSentence(words);
  }
  const rest = words.slice(title.length);

  // A title that ends a sentence is followed by the next one; one cut mid-sentence skips to its end.
  if (/[.!?]$/.test(title)) {
    return firstSentence(rest);
  }
  const end = /[.!?](\s|$)/.exec(rest);

  return end ? firstSentence(rest.slice(end.index + 1)) : '';
};
const author = (item) => {
  const login = String(item.data?.pr?.author || '');

  return login ? { login, avatar: `https://github.com/${ encodeURIComponent(login) }.png?size=40` } : null;
};
const withAuthor = (item, rest = '') => {
  const who = author(item);

  return who ? { text: [`@${ who.login }`, rest].filter(Boolean).join(' · '), ...who } : (rest ? { text: rest } : null);
};
const size = (stat) => (stat && stat.files ? `${ n(stat.files, 'file', 'files') }, +${ Number(stat.added || 0).toLocaleString('en-US') } −${ Number(stat.removed || 0).toLocaleString('en-US') }` : '');
const text = (value) => (value ? { text: value } : null);
// Resolve in the card: small text helpers the prep lines and the card content share.
const atNames = (logins) => logins.map((who) => `@${ who }`).join(', ');
const clip = (value, max) => (value.length > max ? `${ value.slice(0, max - 1).trimEnd() }…` : value);
/** "6 commits · 3 replies since your review", from what readContext counted ('' until it has). */
const sinceLine = (since) => {
  if (!since) {
    return '';
  }
  const parts = [since.commits ? n(since.commits, 'commit', 'commits') : '', since.replies ? n(since.replies, 'reply', 'replies') : ''].filter(Boolean);

  return parts.length ? `${ parts.join(' · ') } since your review` : 'nothing new since your review';
};

/**
 * The one line a card shows besides its title, per task (decision-sources.md §1.1): the fact to have in
 * mind as the button is pressed. A count that sizes the work goes in the button's label instead
 * (nextUpRowActions). The table as written is a default pending the person: moving a fact between the card
 * and the label is one line here. Each builder takes the item and what next-up-data read for it (`ctx`:
 * threads, approvals, the CI verdict), and answers `{ text, avatar?, login? }` or null.
 */
export const PREP_LINE = {
  'agent-question':    (item) => text(plainLine(item.data?.question?.header && item.data?.said ? item.data.said : (item.data?.said || item.data?.question?.header || ''))),
  'agent-plan':        (item) => text(plainLine(String(item.data?.said || '').split('\n')[0])),
  'agent-permission':  (item) => text(plainLine(item.data?.said || item.data?.question?.header || '')),
  'agent-stopped':     (item) => text(wordsAfterTitle(item, item.data?.said || '')),
  stalled:             (item) => text(wordsAfterTitle(item, item.data?.said || item.why || '')),
  // The cause in words (resolve-in-card.md §3); the error line itself is the card's content (cardContent).
  'agent-stuck':       (item) => text(/quota|usage/i.test(item.data?.notification || '') ? 'It hit its usage limit.' : (/sign.?in|log.?in|auth/i.test(item.data?.notification || '') ? 'Its sign-in expired.' : (item.data?.event === 'StopFailure' || item.data?.state === 'gone' ? 'It stopped on an error.' : wordsAfterTitle(item, item.data?.said || '')))),
  'review-findings':   (item) => withAuthor(item),
  'review-post':       (item) => withAuthor(item),
  'review-response':   (item, ctx) => withAuthor(item, sinceLine(ctx?.since)),
  'review-asked':      (item) => withAuthor(item, size(item.data?.pr?.stat)),
  'review-unstarted':  (item) => withAuthor(item, size(item.data?.pr?.stat)),
  'reply-drafts':      (item, ctx) => {
    // A15's line (pm-mywork, 2026-11-27): the drafts and how many are marked; who said what is in each draft's quote.
    const drafts = ctx?.drafts || item.data?.drafts || [];
    const good = drafts.filter((d) => d.status === 'approved').length;

    return drafts.length ? text(`${ n(drafts.length, 'reply', 'replies') } drafted · ${ good } marked good`) : text('Replies to your reviewers');
  },
  'changes-requested': (item, ctx) => {
    const t = (ctx?.threads || []).find((x) => !x.resolved);

    return t ? text(`${ t.lastAuthor ? `@${ t.lastAuthor }: ` : '' }“${ firstSentence(t.body).slice(0, 140) }”`) : text('Changes were requested');
  },
  'fix-feedback':      (item, ctx) => PREP_LINE['changes-requested'](item, ctx),
  rerequest:           (item, ctx) => text(ctx?.again?.length ? `${ atNames(ctx.again) } · every thread answered` : 'Every thread is answered'),
  'jira-urgent':       (item) => text([item.data?.bug?.priority, item.data?.bug?.status].filter(Boolean).join(' · ')),
  'jira-bug':          (item) => text([item.data?.bug?.priority, item.data?.bug?.status].filter(Boolean).join(' · ')),
  'issue-in-progress': (item) => text([(item.data?.issue?.labels || [])[0], item.data?.issue?.milestone].filter(Boolean).join(' · ')),
  'issue-not-started': (item) => text([(item.data?.issue?.labels || [])[0], item.data?.issue?.milestone].filter(Boolean).join(' · ')),
  'pick-up':           () => null,
  conflicts:           () => text('Conflicts with the base branch'),
  'pr-red':            (item, ctx) => {
    // The checks themselves, each flaky or real, are the card's content (cardContent).
    const failing = ctx?.verdict?.failing || [];
    const flaky = failing.filter((f) => f.flake).length;

    return failing.length ? text(`${ n(failing.length, 'check', 'checks') } failing${ flaky ? ` · ${ flaky === failing.length ? 'all known flakes' : `${ flaky } known flake${ flaky === 1 ? '' : 's' }` }` : '' }`) : text(item.why || '');
  },
  'needs-reviewers':   () => text('Nobody is asked to review it'),
  'no-pr':             () => null,
  'draft-to-read':     (item) => text(item.data?.status?.label || 'The agent’s draft'),
  'draft-green':       (item) => text(Number(item.data?.pr?.checks?.total) ? `CI green · ${ n(Number(item.data.pr.checks.total), 'check passes', 'checks pass') }` : 'CI green'),
  behind:              () => text('Behind its base branch · no conflicts expected'),
  thin:                (item) => text(String(item.data?.pr?.body || '').trim() ? 'The description is short' : 'The description is empty'),
  dependabot:          (item) => {
    const pr = item.data?.pr || {};
    const bump = pr.fromVersion ? `${ pr.packageName || '' } ${ pr.fromVersion } → ${ pr.toVersion }`.trim() : '';
    const verdict = item.data?.review?.verdict ? `review says ${ String(item.data.review.verdict).toLowerCase() }` : '';

    return text([bump, verdict].filter(Boolean).join(' · ') || (item.data?.kind === 'advisory' ? item.why : ''));
  },
  'my-task':           (item) => text(item.why || ''),
  merge:               (item, ctx) => {
    const approval = (ctx?.approvals || [])[0];

    if (!approval?.author) {
      return null;
    }
    const said = plainLine(approval.body || '');

    return { text: said ? `Approved by @${ approval.author }: “${ clip(said, 140) }”` : `Approved by @${ approval.author }`, login: approval.author };
  },
};

/** A card's prep line (PREP_LINE), or null when its task has none or the data does not say. */
export function prepLineOf(item, context = {}) {
  const build = item && PREP_LINE[item.task];
  const line = build ? build(item, context || {}) : null;

  if (item?.task === 'dependabot' && item.data?.kind === 'cleared') {
    const approved = PREP_LINE.merge(item, context);

    if (approved) {
      return approved;
    }
  }

  return line && line.text ? line : null;
}

// ── Resolving from the card (resolve-in-card.md §2, §3) ──

/** Defaults the person can overrule, one line each. */
export const CONFIRM_IN_CARD = true; // an irreversible decision asks on the card itself, a second press, not a dialog
export const PRESELECT_TOP_REVIEWER = true; // the picker's top suggestion starts ticked (ticking writes nothing)
export const MARK_ALL_VISIBLE_DRAFTS = true; // "Mark N good" marks every draft the card shows

/**
 * The decisions that cannot be taken back: each asks on the card first (CONFIRM_IN_CARD). Requesting
 * reviewers and marking ready notify people on GitHub at once, so they are here too (pm-mywork's criterion
 * 133, over the designer's Undo).
 */
export const IRREVERSIBLE = new Set(['merge', 'bot-merge', 'send-replies', 'post-review', 'rerequest', 'update-branch', 'request-reviewers', 'mark-ready']);

/** The resolves with a true Undo: only these offer it (mark good and draft edits live in the sheet today). */
export const UNDOABLE = new Set(['mark-good', 'snooze', 'done', 'edit-draft']);

/**
 * The decision a card makes itself, without its sheet, for the tasks that have one wired: the runner's id
 * (home/next-up-run.ts decideNextUp), what it says, and whether it is irreversible. Null: the card's primary
 * starts work, answers in the card (agents), or opens the sheet.
 */
export function cardDecision(item) {
  const n = item?.number ? ` #${ item.number }` : '';
  const drafts = item?.data?.drafts || [];
  const decide = (id, label, how = {}) => ({
    id, label, how, irreversible: IRREVERSIBLE.has(id), confirm: id === 'mark-ready' ? `Confirm: Mark${ n } ready` : `Confirm: ${ label }${ n }`,
  });

  switch (item?.task) {
  case 'merge':
    return decide('merge', 'Merge');
  case 'dependabot':
    return item.data?.kind === 'cleared' && item.data.green ? decide('bot-merge', 'Approve & merge') : null;
  case 'reply-drafts':
    return drafts.length && drafts.every((d) => d.status === 'approved') ? decide('send-replies', `Send ${ drafts.length } repl${ drafts.length === 1 ? 'y' : 'ies' }`, { count: drafts.length }) : null;
  case 'review-post':
    return decide('post-review', 'Post the review', { event: 'COMMENT' });
  case 'rerequest':
    return decide('rerequest', 'Re-request review');
  case 'draft-green':
    return decide('mark-ready', 'Mark ready');
  case 'draft-to-read':
    // The agent's draft is marked ready from the card, as a green draft is (pm-mywork, criterion 117).
    return item.number ? decide('mark-ready', 'Mark ready') : null;
  case 'pr-red':
    return item.data?.verdict?.flakesOnly ? decide('rerun', 'Rerun flaky checks', { flakesOnly: true }) : null;
  default:
    return null;
  }
}

/**
 * A card's secondary that only the card has (resolve-in-card.md §3), read beside cardSecondary, which the
 * sheets' footers read too: "Ask for changes" on the agent's draft opens its conversation at the box, where
 * the person says what to change (the sheet keeps its own "Ask for changes").
 */
export function cardOnlySecondary(item) {
  if (item?.task === 'draft-to-read' && item.workspace) {
    return {
      id: 'ask-changes', label: 'Ask for changes', irreversible: false, opens: true, source: { view: 'chat', focus: 'composer', strip: true },
    };
  }

  return null;
}

/** The one secondary a card may carry beside its primary (resolve-in-card.md §3). */
export function cardSecondary(item) {
  if (item?.task === 'pr-red' && !item.data?.verdict?.flakesOnly) {
    return { id: 'rerun', label: 'Rerun failed jobs', how: { flakesOnly: false }, irreversible: false };
  }

  return null;
}

// ── Resolve in the card: each type's minimal content and its decisions (resolve-in-card.md §3) ──

/** Drafted replies a card shows before "N more" (in place), by width, and once expanded (beyond: Look closer). */
export const CARD_DRAFTS = { wide: 2, narrow: 1, expanded: 5 };
/** Suggested reviewers a card offers as chips (on a phone, the first two: each chip is 44 tall there). */
export const CARD_PEOPLE = 4;
export const CARD_PEOPLE_NARROW = 2;
/** Failing checks a card names (on a phone, the first: the prep line counts the rest). */
export const CARD_CHECKS = { wide: 2, narrow: 1 };

/**
 * The drafted replies a card shows: the first `shown`, or on a phone (`advance`) the first one not yet
 * marked good, one at a time, so Mark good moves the card on to the next in place (as a finding does).
 */
export function visibleDrafts(drafts = [], shown = Infinity, advance = false) {
  if (advance) {
    const next = drafts.find((d) => !d.good) || drafts[0];

    return next ? [next] : [];
  }

  return drafts.slice(0, shown);
}

/** A PR template's own lines, which say nothing about the change: skipped for the description's lead. */
const TEMPLATE_LINE = /^(summary|occurred changes and\/or fixed issues|technical notes( summary)?|areas or cases that should be tested|areas which could experience regressions|screenshot\/video|checklist|what this pr does.*|original pr body:?|original text redacted.*|this is an automated request.*|(fixes|closes|resolves|part of)\b.*)$/i;

/** A description's first sentence that says something, past the template's headings and its "Fixes #n". */
export function descriptionLead(body) {
  for (const line of String(body || '').split('\n')) {
    const said = plainLine(line);

    // A heading ("Description", "Note") or a lead-in to a list ("Merge after the backend PR:") says nothing yet.
    if (said && !TEMPLATE_LINE.test(said) && !/^\[( |x|X)\]/.test(said) && !/:$/.test(said) && said.split(/\s+/).length >= 4) {
      return clip(firstSentence(said), 200);
    }
  }

  return '';
}

/** "39 checks pass · no conflicts", what a merge card says of its PR as it stands. */
export function mergeLine(pr = {}) {
  const total = Number(pr.checks?.total) || 0;
  const state = String(pr.mergeState || '').toUpperCase();

  return [
    total ? n(total, 'check passes', 'checks pass') : 'Checks pass',
    state === 'DIRTY' ? 'conflicts with its base' : 'no conflicts',
    state === 'BEHIND' ? 'behind its base' : '',
    state === 'BLOCKED' ? 'GitHub says merging is blocked' : '',
  ].filter(Boolean).join(' · ');
}

/**
 * The reviewers a card suggests for a PR nobody is asked on (needs-reviewers): who the person asked on
 * their other open PRs, then who they ask most (`frequent`, github.ts topReviewers), each once, never the
 * author or a bot. Read only from what the page holds; the sheet's picker adds the repository's pool.
 */
export function suggestedReviewers(item, { mine = [], frequent = [] } = {}) {
  const author = lower(item?.data?.pr?.author);
  const bot = (who) => /\[bot\]$/i.test(who) || /^(dependabot|renovate|github-actions|codecov)$/i.test(who);
  const seen = new Set();
  const out = [];
  const rows = [
    ...(mine || []).filter((pr) => Number(pr?.number) !== Number(item?.number)).flatMap((pr) => (pr?.reviewers || []).map((who) => ({ login: String(who || ''), why: `You asked them on #${ pr.number }` }))),
    ...(frequent || []).map((f) => ({ login: String(f?.who || ''), why: Number(f?.count) > 1 ? `Asked on ${ f.count } of your PRs` : 'You ask them often' })),
  ];

  for (const row of rows) {
    const key = lower(row.login);

    if (key && !key.includes('/') && !seen.has(key) && key !== author && !bot(row.login)) {
      seen.add(key);
      out.push(row);
    }
  }

  return out.slice(0, CARD_PEOPLE);
}

/**
 * What a card shows to resolve it, past its title and prep line, per type (resolve-in-card.md §3), or null
 * when the prep line is all of it. `ctx` is what next-up-data read for the subject; `marks` the drafts this
 * visit marked, by id, over what was read. Each part is small and plain:
 * - `summary` (a review's description lead) and `badge` (CI, only when failing);
 * - `quote` `{ who, text }` (the newest reply since your review);
 * - `drafts` `[{ id, who, said, reply, good }]` (reply-drafts, all of them; the card shows the first few);
 * - `line` (a merge's checks and conflicts);
 * - `checks` `[{ name, flaky, line }]` (pr-red, at most 2);
 * - `error` (a stuck agent's error line, when the title is not already it);
 * - `people` `[{ login, why }]` (needs-reviewers).
 */
export function cardContent(item, ctx = {}, { mine = [], marks = {} } = {}) {
  const pr = item?.data?.pr || {};

  switch (item?.task) {
  case 'review-asked':
  case 'review-unstarted': {
    const summary = descriptionLead(pr.body);
    const badge = Number(pr.checks?.failing) ? { label: `CI failing · ${ n(Number(pr.checks.failing), 'check', 'checks') }`, tone: 'error' } : null;

    return summary || badge ? { summary, badge } : null;
  }
  case 'review-response':
    return ctx?.since?.newest ? { quote: { who: ctx.since.newestBy || '', text: ctx.since.newest } } : null;
  case 'reply-drafts': {
    const drafts = (ctx?.drafts || item.data?.drafts || []).map((d) => ({
      id:    d.id,
      who:   d.who || '',
      said:  plainLine(d.said || ''),
      reply: plainLine(d.body || ''),
      good:  (marks[d.id] || d.status) === 'approved',
    }));

    return drafts.length ? { drafts } : null;
  }
  case 'merge':
    return { line: mergeLine(pr) };
  case 'agent-stuck': {
    // The error line, as code, unless the title already is it (agentTitle took the last words).
    const line = plainLine(String(item.data?.said || '').split('\n').find((l) => l.trim()) || '');

    return line && !plainLine(item.title || '').startsWith(line.slice(0, 60)) ? { error: clip(line, 200) } : null;
  }
  case 'pr-red': {
    const checks = (ctx?.verdict?.failing || []).slice(0, 2).map((f) => ({
      name: String(f.name || ''), flaky: !!f.flake, line: clip(plainLine(String(f.assertion || '').split('\n').find((l) => l.trim()) || ''), 200),
    }));

    return checks.length ? { checks } : null;
  }
  case 'needs-reviewers': {
    const people = suggestedReviewers(item, { mine, frequent: ctx?.frequent || [] });

    return people.length ? { people } : null;
  }
  default:
    return null;
  }
}

/** The drafts a card's "Mark N good" marks: every one it shows that is not marked yet (MARK_ALL_VISIBLE_DRAFTS). */
export function draftsToMark(drafts = [], shown = Infinity, advance = false) {
  const visible = visibleDrafts(drafts, MARK_ALL_VISIBLE_DRAFTS ? shown : 1, advance);

  return visible.filter((d) => !d.good).map((d) => d.id);
}

/**
 * The decision a card makes from what it shows, for the types resolved in place (resolve-in-card.md §3),
 * or null where its primary starts work, answers an agent or opens its sheet (nextUpRowActions). Beside
 * cardDecision, which the sheets' footers read too, so a choice made only on the card (the chips, the
 * visible drafts) never reaches a sheet. Each answers `{ id, label, how, irreversible, confirm, undo,
 * external }`:
 * - irreversible: asks on the card, "Confirm: <verb> <subject>", for 6 s (CONFIRM_IN_CARD);
 * - undo: whether its outcome row may offer Undo (UNDOABLE);
 * - external: opens GitHub in a new tab and writes nothing from here.
 * `content` is cardContent's answer, `picked` the chips chosen (needs-reviewers), `shown` how many drafts show,
 * `advance` a phone's one draft at a time (visibleDrafts).
 */
export function cardResolve(item, ctx = {}, {
  content = null, picked = null, shown = Infinity, advance = false,
} = {}) {
  const num = item?.number ? `#${ item.number }` : 'it';
  const make = (id, label, how = {}, confirm = '') => ({
    id, label, how, irreversible: IRREVERSIBLE.has(id), confirm: confirm || `Confirm: ${ label } ${ num }`, undo: UNDOABLE.has(id), external: false,
  });

  switch (item?.task) {
  case 'reply-drafts': {
    const drafts = content?.drafts || [];

    if (!drafts.length) {
      return null;
    }
    const unmarked = draftsToMark(drafts, shown, advance);

    if (drafts.some((d) => !d.good)) {
      // Marking is dev-api's draft mark only: nothing posts, and Undo takes it off again. With every shown
      // draft marked and more behind "N more", the next step is reading those, in place.
      return unmarked.length
        ? { ...make('mark-good', `Mark ${ unmarked.length } good`, { ids: unmarked }), irreversible: false }
        : { ...make('show-drafts', `Show ${ drafts.length - Math.min(shown, drafts.length) } more to mark`), irreversible: false, local: true };
    }
    const again = ctx?.again || [];
    const count = n(drafts.length, 'reply', 'replies');

    return make('send-replies', `Send ${ count }`, { count: drafts.length, rerequest: again.length > 0, reviewers: again }, `Confirm: Send ${ count } on ${ num }${ again.length ? `, ask ${ atNames(again) } again` : '' }`);
  }
  case 'needs-reviewers': {
    const logins = picked || [];

    if (!content?.people?.length) {
      return null;
    }

    return logins.length
      ? make('request-reviewers', logins.length === 1 ? `Request @${ logins[0] }` : `Request ${ logins.length } reviewers`, { logins }, `Confirm: Request ${ atNames(logins) } on ${ num }`)
      : { ...make('request-reviewers', 'Choose someone to ask', { logins: [] }), disabled: true };
  }
  case 'rerequest': {
    const again = ctx?.again || [];

    return make('rerequest', 'Re-request review', { reviewers: again }, `Confirm: Re-request ${ again.length ? atNames(again) : 'review' } on ${ num }`);
  }
  case 'behind':
    // dev-api has no route that updates a branch: the decision is GitHub's own button, said as such.
    return item.url ? {
      id: 'update-branch-github', label: 'Update branch on GitHub', how: {}, irreversible: false, confirm: '', undo: false, external: true, url: item.url,
    } : null;
  default: {
    const decision = cardDecision(item);

    return decision ? { ...decision, undo: UNDOABLE.has(decision.id), external: false } : null;
  }
  }
}
// ── end: resolve in the card ──

// ── The order is right from first paint (pm-mywork, criterion 137) ──
/** How long Next up holds its list as skeletons, at most, for what decides the order to arrive. */
export const ORDER_HOLD_MS = 6000;

/**
 * Whether Next up's order is settled enough to draw: the workspaces are listed, their statuses were read
 * after dev-api's status document landed (or it failed) and for exactly those names, and every card on
 * show that reads its PR has had that first read. Until then the list holds as skeletons, at most
 * ORDER_HOLD_MS (`timedOut`), so nothing re-ranks under the person once it is drawn.
 */
export function orderSettled({
  workspacesLoaded = false, names = [], readFor = null, docHeard = false, onShow = [], context = {}, timedOut = false,
} = {}) {
  if (timedOut) {
    return true;
  }
  if (!workspacesLoaded || !docHeard || readFor !== [...names].sort().join('\n')) {
    return false;
  }

  return onShow.every((row) => !!context[row.subject]);
}
// ── end: order settled ──

/** The agent prompts that wait on the person's one answer: never hidden behind "Show more". */
const WAITING_AGENT = new Set(['agent-plan', 'agent-permission', 'agent-question', 'agent-stopped']);

/**
 * How many of Next up's ranked items show before "Show N more" (the person, 2026-11-27: one ordered list,
 * no groups): the first two rows of the grid at `columns` across, extended until every agent waiting on an
 * answer shows, wherever the rank put it (group 6's drawer agents too).
 */
export function visibleCount(items, columns) {
  const two = 2 * Math.max(1, Number(columns) || 1);
  let last = -1;

  (items || []).forEach((item, index) => {
    // Every agent on issue or review work, and any agent asking anywhere; a drawer or live-build agent that
    // merely stopped does not stretch the list (90 idle drawer conversations did, 2026-11-27).
    if (WAITING_AGENT.has(item.task) && (item.cls !== 'other' || item.task !== 'agent-stopped')) {
      last = index;
    }
  });

  return Math.min((items || []).length, Math.max(two, last + 1));
}

/** Whether an item is an agent waiting: never done, never hidden by a rule or a repository scope, snoozed an hour at most. */
export function isAgent(item) {
  return String(item?.task || '').startsWith('agent-');
}

/**
 * Whether a Done mark still hides an item: only while its subject has not changed since. New commits, a new
 * question or a new review bring it back. Group 1 is never done.
 */
export function stillDone(item, doneAt) {
  if (!doneAt || isAgent(item)) {
    return false;
  }

  return time(doneAt) >= time(item.changedAt);
}

/** Whether a snooze still hides an item. */
export function stillSnoozed(until, now = Date.now()) {
  return !!until && time(until) > now;
}

/**
 * The whole list, from every source's items:
 * - off interrupt duty, no Jira queue item (the table's two Jira entries are off);
 * - scoped to the Focus repositories, and the hidden rules taken out, except agents, which are never
 *   filtered;
 * - one row per subject; Done and Snooze applied;
 * - ranked by the table, and split into its groups. `snoozed` is what a snooze hides, for "N snoozed".
 */
export function nextUp(items, {
  repos = [], without = [], hideRules = [], snoozed = {}, done = {}, now = Date.now(), interruptDuty = false, order = NEXT_UP_ORDER,
} = {}) {
  const table = orderFor({ interruptDuty, order });
  const only = new Set((repos || []).map(lower));
  const not = new Set((without || []).map(lower));
  const hidden = new Set(hideRules || []);
  const scoped = items.filter((item) => (interruptDuty || !DUTY_TASKS.includes(item.task)) && (isAgent(item) || (
    (!item.repo || ((!only.size || only.has(lower(item.repo))) && !not.has(lower(item.repo)))) && !hidden.has(item.task)
  )));
  const rows = rank(oneRowPerSubject(scoped, table), table);
  const shown = [];
  const asleep = [];

  for (const item of rows) {
    if (stillDone(item, done[item.key])) {
      continue;
    }
    (stillSnoozed(snoozed[item.key], now) ? asleep : shown).push(item);
  }

  return {
    items:  shown,
    groups: table.map((group) => ({
      id: group.id, title: group.title, note: group.note || '', empty: group.empty, items: shown.filter((item) => groupOf(item, table) === group), snoozed: asleep.filter((item) => groupOf(item, table) === group),
    })),
  };
}

// ── What a row offers ──────────────────────────────────────────────────────────────────────────────

/** Snooze lengths: an agent waiting on the person may be put off an hour at most. */
export function snoozeChoices(item, now = new Date()) {
  const hour = 3600_000;
  const tomorrow = new Date(now);

  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const all = [
    { id: 'snooze-1h', label: 'Snooze 1 hour', until: new Date(now.getTime() + hour).toISOString() },
    { id: 'snooze-4h', label: 'Snooze 4 hours', until: new Date(now.getTime() + 4 * hour).toISOString() },
    { id: 'snooze-tomorrow', label: 'Snooze until tomorrow 9:00', until: tomorrow.toISOString() },
    { id: 'snooze-week', label: 'Snooze a week', until: new Date(now.getTime() + 7 * 24 * hour).toISOString() },
  ];

  return isAgent(item) ? all.slice(0, 1) : all;
}

/** The caret's item for reading what a row is about, by task, where it is not the title's source. */
const READ = {
  'fix-feedback':      { label: 'Read the comments', source: { view: 'pr', focus: 'filter:unresolved' } },
  'changes-requested': { label: 'Read the comments', source: { view: 'pr', focus: 'first:changes' } },
  'pr-red':            { label: 'Read the failing check', source: { view: 'pr', focus: 'tab:checks' } },
  'review-response':   { label: 'See what changed since your review', source: { view: 'pr', focus: 'since-review' } },
};

/**
 * A row's actions, `{ primary, menu }`. The primary is the task's (or what its data says instead: Mark 1
 * good while a draft is unmarked, Rerun flaky checks, Finish the review, Approve & merge a cleared bump).
 * The menu: reading the source another way, Snooze, Done (never for an agent), GitHub or Jira in a new
 * tab, and last, labeled as such, the only way to leave My Work: "Go to the workspace page".
 */
export function nextUpRowActions(item, now = new Date()) {
  const task = TASKS[item.task] || TASKS['review-asked'];
  let primary = { ...task.primary };
  const drafts = item.data?.drafts || [];

  if (item.task === 'reply-drafts') {
    const unmarked = drafts.filter((d) => d.status !== 'approved').length;

    primary = unmarked
      ? { id: 'open-source', label: `Mark ${ unmarked } good`, opens: true }
      : { id: 'open-source', label: `Send ${ drafts.length } repl${ drafts.length === 1 ? 'y' : 'ies' }`, opens: true };
  }
  if (item.task === 'pr-red' && item.data?.verdict?.flakesOnly) {
    primary = { id: 'open-source', label: 'Rerun flaky checks', opens: true };
  }
  if (item.task === 'review-findings' && item.data?.empty) {
    primary = { ...primary, label: 'Finish the review' };
  } else if (item.task === 'review-findings' && Number(item.data?.pending) > 0) {
    // The count that sizes the work is in the label, not on the card (decision-sources.md §1.1).
    primary = { ...primary, label: `Go through ${ item.data.pending } finding${ Number(item.data.pending) === 1 ? '' : 's' }` };
  }
  if (item.task === 'dependabot') {
    primary = item.data?.kind === 'cleared' && item.data.green
      ? { id: 'open-source', label: 'Approve & merge', opens: true }
      : (item.data?.kind === 'advisory' ? { id: 'alert-fix', label: 'Start fix', starts: true } : { id: 'bot-review', label: item.data?.review ? 'Review again' : 'Review', starts: true });
  }
  if (item.task === 'agent-stuck') {
    // The fix for the cause (pm-mywork, 2026-11-27): Sign in, Restart the agent or Open the terminal.
    const fix = stuckFix(item);
    // A workspace's terminal is on its page: the one press here that leaves My Work, and it says so.
    const label = fix.id === 'terminal' && item.workspace ? 'Go to the workspace terminal' : fix.label;

    primary = { id: 'fix-stuck', label, fix: fix.id };
  }
  if (item.task === 'jira-bug' || item.task === 'jira-urgent') {
    primary = { id: 'jira-triage', label: item.data?.step || 'Triage', starts: true };
  }

  const read = READ[item.task];
  const menu = [
    ...(read ? [{ id: 'open-source', label: read.label, source: read.source }] : []),
    ...(primary.starts ? [{ id: 'open-source', label: 'Look first', source: sourceOf(item) }] : []),
    ...snoozeChoices(item, now),
    ...(isAgent(item) || primary.id === 'done' ? [] : [{ id: 'done', label: 'Done' }]),
    ...(item.url ? [{ id: 'url', label: item.origin === 'bug' ? 'Open in Jira' : 'Open on GitHub', external: true }] : []),
    ...(item.workspace ? [{ id: 'go-workspace', label: 'Go to the workspace page', leaves: true }] : []),
  ];

  return { primary, menu };
}

/**
 * The decisions that write or send, each of which is made in its source and asks first there, naming its
 * subject. A test holds each to `confirm` in row-actions.mjs too.
 */
export const CONFIRMED = ['merge', 'bot-merge', 'mark-ready', 'update-branch', 'rerequest', 'send-replies'];
