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
 * It decides and reads; it never writes. Snooze and Done are marks the page writes on a press. Nothing is
 * resolved on a card (the person, 2026-11-27): a card's face opens its workspace in a modal at the item that needs
 * the person (nextup-workspace-modal.md, workspaceLinkOf), starts the work, or opens its pull request.
 */

import { workClassOf, workspaceClass } from './work-class.mjs';
import { IDENTITY_DEFAULT_REPO as DEFAULT_REPO } from './workspace-identity.mjs';
import { unreadByWorkspace, conversationReadAt } from './conversation-unread.mjs';
import { actionApplies } from './action-applies.mjs';
import { queueFacts, bumpFacts } from './stage-facts.mjs';
import { workspaceItemName } from './first-run-copy.mjs';
import { wokeBy, reasonSnoozable } from './snooze-reasons.mjs';
import { docsWorkRepoFor, docsWorkCodeRepoOf } from './docs-work.mjs';
import { STAGE_LABELS, askableAgain, isBot } from './stage-derive.mjs';
import { meRecordKeeps } from './me-record.mjs';
import { conversationPrivate } from './conversation-id.mjs';
import { conversationPermission, conversationQuestion } from './ask-chips.mjs';
import { plural } from './format.mjs';
import { changesStand } from './next-up-refs.mjs';
import { mergeWay, MERGE_ON_GITHUB } from './merge-ways.mjs';
import { ownNext, goesTo } from './own-next.mjs';
import { reviewGoesTo, bumpWaits } from './review-next.mjs';

export { workClassOf, workspaceClass, devRepos, LIVE_WORKSPACE, isDevRepo } from './work-class.mjs';

/** Agents stopped longer ago than this are left out: an agent idle for days is not waiting on anyone. */
export const STOPPED_FOR_MS = 3 * 24 * 3600_000;

/** Every task: what its row needs from the person. Its face's words and what it does are nextUpRowActions'. */
export const TASKS = {
  'agent-plan':        { label: 'Plan to approve' },
  'agent-permission':  { label: 'Permission to give' },
  'agent-question':    { label: 'Question for you' },
  'agent-stuck':       { label: 'Errored or stuck' },
  'agent-report':      { label: 'The agent reported back' },
  'discussion-done':   { label: 'A discussion finished' },
  'discussion-question': { label: 'An agent in a discussion asks you' },
  'review-post':       { label: 'Every finding is marked good' },
  'review-findings':   { label: 'Findings waiting for your pass' },
  'review-response':   { label: 'New commits since your review' },
  'review-look-again': { label: 'Asked to look again' },
  'review-asked':      { label: 'Review requested' },
  'review-unstarted':  { label: 'Your review has not started' },
  // A review whose agent is at it (assistant-cards-brief spec v1, 4): never a start again, its workspace at that conversation.
  'review-running':    { label: 'Your review is running' },
  // A fix whose agent is at it with no pull request yet (working-fix-brief spec v1): its issue's card while it works.
  'fix-running':       { label: 'The agent is working on it' },
  'reply-drafts':      { label: 'Replies drafted, not sent' },
  'changes-requested': { label: 'Changes requested' },
  'fix-feedback':      { label: 'Reviewers answered you' },
  rerequest:           { label: 'Re-request review' },
  'jira-urgent':       { label: 'Blocker or Critical Jira bug' },
  stalled:             { label: 'Stalled' },
  'issue-in-progress': { label: 'In progress, no workspace' },
  'jira-bug':          { label: 'Jira bug needing a step' },
  'issue-not-started': { label: 'Assigned, not started' },
  'pick-up':           { label: 'Pick up unassigned work' },
  // An issue's docs track (link-rules.mjs, require/doc): not started, Start doc where its docs repository is known
  // (docs-work.mjs), else its issue on GitHub; started, its docs PR in Dev.
  'docs-not-started':  { label: 'Docs to write' },
  'docs-in-progress':  { label: 'Docs in review' },
  // The person's own pull request with nothing to do on it now (2026-12-01, the Workbench): still on the list, as the
  // workspaces are, so ongoing work is seen - waiting on its review, its checks, or a draft to finish.
  'pr-ongoing':        { label: 'In progress' },
  conflicts:           { label: 'Conflicts with the base branch' },
  'pr-red':            { label: 'Checks failing' },
  'needs-reviewers':   { label: 'Needs reviewers' },
  'no-pr':             { label: 'Finished work with no PR' },
  'draft-to-read':     { label: 'The agent\'s draft PR to read' },
  'draft-green':       { label: 'Draft checks passing' },
  behind:              { label: 'Behind the base branch' },
  thin:                { label: 'PR says nothing about itself' },
  dependabot:          { label: 'Dependabot' },
  merge:               { label: 'Approved and checks passing' },
  // A workspace whose work is over (WORK_OVER): what is left of it is memory and disk (the person, 2026-12-24).
  'workspace-merged':  { label: 'Merged, its workspace still here' },
};

/**
 * The stages whose workspace My Work suggests deleting. Merged alone for now; the person may add the reviews they
 * approved later (2026-12-24), which is `approved` for a review.
 */
const WORK_OVER = { fix: ['merged'], review: ['merged'] };

/** Whether a workspace's work is over: at one of those stages, and not a pull request closed unmerged (stageLabel Closed). */
export function workOver(status) {
  return !!status?.pr && (WORK_OVER[status.kind] || []).includes(status.stage) && status.stageLabel !== 'Closed';
}

/** A discussion's place in its pull request's sheets, from its key's comment (`<repo>#<pr>:<comment>`). */
export function discussionRef(comment) {
  const ref = String(comment || '');

  if (/^rd/i.test(ref)) {
    return { kind: 'draft', ref, section: 'your-threads' };
  }
  if (/^gh/i.test(ref)) {
    return { kind: 'reply', ref, section: 'your-threads' };
  }

  return { kind: 'comment', ref, section: 'findings' };
}

/**
 * Where a discussion's card lands (Read the discussion, Answer the agent's question, and a findings, post or replies card
 * a discussion folded into). A discussion of a pull request's comment (a finding, a drafted reply, a reply or a thread:
 * its `<repo>#<pr>:<ref>` entry) lands on its place in the pull request view's Conversation tab, with the discussion open
 * under it (`discussion:<ref>@<conversation>`, WorkspacePr). The conversation is named because dev-api hands a deleted
 * finding's number to the next one filed: the view lands in place only on that conversation's place, and draws the
 * discussion at the tab's top, with what it was about, when the place is gone or another's. The conversation's own link
 * left the place to the workspace page, which
 * decided after it opened. It read the pull request again for that and gave up after four seconds, or did not read it
 * at all while the workspace's status was still on its way. Either way a finding still on the page opened in a window
 * of its own (the person, 2026-12-22: "not a separate modal with the discussion and no context"). Any other
 * discussion, of lines, a file, the change or a bug, has no place on that tab and keeps its conversation's link, which
 * the workspace page lands (WorkspaceRail landAway).
 */
export function discussionLinkOf(item) {
  const discussion = item?.data?.discussion || {};
  const ref = String(discussion.ref || '');

  if (Number(item?.number) > 0 && /^(\d+|rd\d+|gh\d+)$/.test(ref)) {
    const conversation = String(discussion.conversation || '');

    return { open: 'pr', focus: `discussion:${ ref }${ conversation ? `@${ conversation }` : '' }` };
  }

  return discussion.link || { open: 'conversation', focus: String(discussion.conversation || '') };
}

/**
 * Where a card's face lands in its workspace (nextup-workspace-modal.md §3.2): `{ open, focus }`, the shape
 * workspaceRoute and the workspace modal take (workspace-link.mjs). One vocabulary for the page and the modal:
 * "Go to the workspace page" carries the same link. `started` is a start's result, whose conversation it opens.
 */
export function workspaceLinkOf(item, started = null) {
  const discussion = item?.data?.discussion;

  if (started?.conversation) {
    return { open: 'conversation', focus: String(started.conversation) };
  }
  if (discussion) {
    return discussionLinkOf(item);
  }
  switch (item?.task) {
  // The findings are the pull request view's Conversation tab since 2026-12-06 (their sheet is gone): the first still to
  // go, and the face's Post once every one is marked good.
  case 'review-findings':
    return { open: 'pr', focus: 'first:finding' };
  case 'review-post':
    return { open: 'pr', focus: 'post' };
  case 'review-response':
    // With no workspace, the pull request's own view filtered to what came since the person's review.
    return item.workspace ? { open: 'section:since-review' } : { open: 'pr', focus: 'commits:since-review' };
  case 'review-look-again':
    // Asked again with nothing pushed: the conversation since the person's review, where the ask is.
    return { open: 'pr', focus: 'filter:since-review' };
  case 'reply-drafts':
    // Replies to reviewers on the person's own PR: the pull request view's first unsent draft, at every stage.
    // The rail's sections that list them exist only at Feedback, so at "In review" a section link opened
    // nothing (pr-modal design §10.1). Every one marked good: the view's Send, focused.
    return { open: 'pr', focus: draftsToGo(item?.data?.drafts) === 0 && (item?.data?.drafts || []).length ? 'send' : 'first:draft' };
  case 'changes-requested':
  case 'fix-feedback':
    return { open: 'pr', focus: 'first:needs-you' };
  case 'pr-red':
    return { open: 'pr', focus: 'tab:checks' };
  case 'conflicts':
  case 'behind':
  case 'merge':
  case 'dependabot':
    return { open: 'pr', focus: 'merge' };
  case 'draft-green':
    return { open: 'pr', focus: 'ready' };
  case 'rerequest':
    return { open: 'pr', focus: 'reviewers' };
  case 'needs-reviewers':
    // The pull request view's reviewers strip, whose picker is the one editor of reviewers (§4.4).
    return { open: 'pr', focus: 'reviewers' };
  case 'thin':
    return { open: 'pr', focus: 'description' };
  case 'draft-to-read':
  case 'no-pr':
    return { open: 'review' };
  default:
    // An agent: its conversation, or the last one that stopped in its workspace (a stalled fix has no id).
    return { open: 'conversation', focus: item?.conversation ? String(item.conversation) : 'stopped' };
  }
}

// A finished discussion with no card of its own PR to fold into ranks with a stopped agent, oldest first (§4).
// A discussion waiting on an answer ranks with the agents asking (conversation-unread.md §5).
const AGENT_TASKS = [['agent-plan', 'agent-permission', 'agent-question', 'discussion-question'], ['agent-report', 'discussion-done'], 'agent-stuck'];

/**
 * The order: the groups top to bottom, each with its tasks in order (a nested list ranks together, by
 * age). Every item of a group ranks above every item of the next. `cls` is the class a group takes
 * (work-class.mjs): issue and review work in groups 1 to 5, everything else in the last group, which keeps
 * the same order inside it, agents first. The person's order is this table and nothing else.
 */
export const NEXT_UP_ORDER = [
  // First, since each one frees what it holds (the person, 2026-12-24: "those should probably be highest priority").
  { id: 'cleanup', title: 'Ready to delete', empty: 'No workspace is ready to delete.', cls: 'work', tasks: ['workspace-merged'] },
  { id: 'agents', title: 'Agents waiting on you', empty: 'No agent is waiting on you on issue or review work.', cls: 'work', tasks: AGENT_TASKS },
  { id: 'reviews', title: 'Reviews for others', empty: 'No review is waiting on you.', cls: 'work', tasks: ['review-post', 'review-findings', 'review-response', 'review-look-again', 'review-running', 'review-asked', 'review-unstarted'] },
  // The person's open pull requests that stand still until they act (the person, 2026-12-28: "if it has failing CI we should
  // see it in my work after reviews in priority", then the one nobody is asked to review again).
  { id: 'own-pr', title: 'Your open pull requests', empty: 'None of your open pull requests has failing checks or a review to ask for again.', cls: 'work', tasks: ['pr-red', 'rerequest'] },
  { id: 'responding', title: 'Reviewers answered you', empty: 'No reviewer is waiting on an answer.', cls: 'work', tasks: ['reply-drafts', 'changes-requested', 'fix-feedback'] },
  // Jira only on interrupt duty (the person's flag): Blocker and Critical first, the rest after the GitHub
  // issues in progress, by priority.
  { id: 'issues', title: 'Issues and bugs', empty: 'No issue or bug is waiting.', cls: 'work', tasks: ['jira-urgent', 'stalled', 'fix-running', 'issue-in-progress', 'jira-bug', 'issue-not-started', 'docs-not-started', 'pick-up'] },
  {
    // Dependabot last: the person's own work, from a branch with no PR to one waiting on a merge, comes before any bump or
    // advisory (the person, 2026-12-23: "I should see my workspaces that are already in code or draft pr to come before
    // dependabot"). Reviews for others stay above, in their own group.
    id: 'smaller', title: 'Smaller tasks', empty: 'Nothing small is waiting.', cls: 'work',
    tasks: ['conflicts', 'draft-red', 'needs-reviewers', 'no-pr', 'draft-to-read', 'draft-green', 'behind', 'thin', 'docs-in-progress', 'pr-ongoing', 'merge', 'dependabot'],
  },
  {
    id: 'other', title: 'Other: Workbench and drawer', note: 'Not about issues or reviews: the drawer, the live build, other workspaces.', empty: 'Nothing else is waiting.', cls: 'other',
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

/**
 * The task a card is placed by, in this table and the Workbench's (workbench-order.mjs WORKBENCH_KIND): a draft's red checks
 * wait for nobody, so they keep their own place; a feedback card with everything answered stands with the re-requests (`step`).
 * An own open pull request whose checks fail has its place right after the reviews (the person, 2026-12-28), also when its
 * next step is another one, as sending the replies that are drafted.
 */
export function placedAs(item) {
  if (item?.data?.checksFail && OWN_CARDS.has(item.task)) {
    return 'pr-red';
  }

  return item?.task === 'pr-red' && item.data?.draft ? 'draft-red' : item?.step || item?.task || '';
}

/** The group an item is in: other-class items in the last group, work items in the group that lists their task. */
export function groupOf(item, order = NEXT_UP_ORDER) {
  if (item.cls === 'other') {
    return order[order.length - 1];
  }

  return order.find((g) => g.cls === 'work' && g.tasks.flat().includes(placedAs(item))) || null;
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
  const task = placedAs(item);
  const at = group.tasks.findIndex((t) => (Array.isArray(t) ? t.includes(task) : t === task));

  if (at >= 0) {
    return at;
  }
  const star = group.tasks.indexOf('*');
  const sequence = order.filter((g) => g.cls === 'work').flatMap((g) => g.tasks.flat());

  return star >= 0 ? star + (sequence.indexOf(task) + 1) / 1000 : Infinity;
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
const REVIEWS_OF_OTHERS = new Set(['review-post', 'review-findings', 'review-response', 'review-look-again', 'review-running', 'review-asked', 'review-unstarted']);

/**
 * A row's facts after its state and age (desktop.md §2.3): `#n`, the author for a review of someone else's PR, and
 * the repository only when it is not the default one; with no number, `in <its workspace's item>` (never the
 * workspace object's name, onboarding P4). A bug
 * says its key and priority; anything else its place.
 */
export function factsOf(item) {
  if (item?.origin === 'bug') {
    return [item.data?.bug?.key, item.data?.bug?.priority].filter(Boolean).join(' · ');
  }
  // Where it is, as a person names it (`place`, "Fix #1 · <title>"), never the workspace object's name (P4, R24).
  if (!item?.number) {
    return item?.place ? `in ${ item.place }` : (item?.workspace ? '' : (item?.where || ''));
  }
  const author = REVIEWS_OF_OTHERS.has(item.task) ? item.data?.pr?.author : '';

  return [
    `#${ item.number }`,

    author ? `@${ author }` : '',
    item.repo && lower(item.repo) !== lower(DEFAULT_REPO) ? item.repo : '',
  ].filter(Boolean).join(' · ');
}

const time = (when) => Date.parse(when || '') || 0;
const lower = (text) => String(text || '').trim().toLowerCase();
/** The latest of some dates, as it was given. */
const latest = (...dates) => dates.reduce((a, b) => (time(b) > time(a) ? b : a), '');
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
  dependabot:          (a, b) => (a.data.rank ?? 9) - (b.data.rank ?? 9),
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

/**
 * Whether a workspace or a conversation is the viewer's, so Next up builds only from their own (multi-user P2.13 part
 * 2): `viewer` is their GET /me record (api.ts meNow.record), and the rule is meRecordKeeps, every row until that record
 * is finished. A conversation's owner is its own, else its workspace's, as dev-api's conversationOwner reads it.
 */
function viewersOwn(viewer, row, rows = null) {
  return meRecordKeeps(viewer, row?.owner || (rows && row?.workspace ? rows.get(row.workspace)?.owner : '') || '');
}

/**
 * Where an item is, in a person's words (onboarding P4, R24): its workspace named by its item ("Fix #1 · <title>"),
 * never the workspace object's name.
 */
function placeOf(workspace, row = null, status = null) {
  return workspace ? workspaceItemName({ ...(row || {}), name: workspace, title: status?.title || row?.title || '' }) : '';
}

// ── Stopped-agent titles (resolve-in-card.md, the person 2026-11-27) ──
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
  // What it asks (ask-chips.mjs, which the ask chip names it by too): a structured chat's open question included.
  const asked = plainLine(conversationQuestion(c));

  if (asked) {
    return asked.slice(0, 160);
  }
  // A background subagent asks after claude's turn ended, so claude's last line is about something else ("started"):
  // the row says who asks to run what, as its chip does (verifier's run, 2026-12-20). claude's own permission keeps
  // its words before the call, which are about it.
  const permission = c?.ask?.subagent === true ? conversationPermission(c) : '';

  if (permission) {
    return permission;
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
/** A workspace's pull request on GitHub, from its status: the PR link it lists, else its number in its repository. */
function prUrlOf(status, row) {
  const link = (status?.links || []).find((l) => /^PR/.test(String(l?.label || '')))?.url;

  return link || (status?.pr ? `https://github.com/${ row?.repo || DEFAULT_REPO }/pull/${ Number(status.pr) }` : '');
}

/** When an agent last spoke: its last hook (a Stop, or the idle notice a minute after one), else when it was last seen. */
function lastTurnOf(c) {
  return c?.hookAt || c?.at || c?.changedAt || '';
}

/** How long after a turn Claude Code's idle notice about it comes. */
const IDLE_NOTICE_MS = 60_000;

/** When an agent's last turn ended; 0 while one runs. The idle notice is about that turn and is not another. */
function turnEndOf(c) {
  if (c.state === 'working') {
    return 0;
  }
  const at = time(lastTurnOf(c));

  return at && c.event === 'Notification' && c.notification === 'idle_prompt' ? at - IDLE_NOTICE_MS : at;
}

/** Whether an agent's last turn hands work to the person ("… are left for you"): its report is to review, not just view. */
const HANDS_OVER = /\b(left (for|to) you|over to you|up to you|for you to|your (review|call|turn|decision)|ready for (your )?review|you can (now )?(review|merge|mark|send|test))\b/i;

export function agentItems(conversations = [], {
  statuses = {}, workspaces = [], now = Date.now(), discussions = {}, workspacesLoaded = false, viewer = null,
} = {}) {
  const out = [];
  const rows = rowsByName(workspaces);
  // A discussion is never an agent's card of its own here: discussionItems makes one card per workspace of them.
  // Only a discussion's own entry (`<repo>#<pr>:<comment>`), not a read mark (`conv:<id>`), which every conversation has.
  const discussing = new Set(Object.entries(discussions || {}).filter(([key]) => /#\d+:/.test(key)).map(([, d]) => String(d?.session || '')).filter(Boolean));

  for (const c of conversations || []) {
    if (!c?.id || c.resting || ['working', 'none'].includes(c.state) || discussing.has(c.id) || !viewersOwn(viewer, c, rows)) {
      continue;
    }
    // An ask of the Assistant's (its id says where it began: `agent_assistant-<n>`) is answered in the Assistant, as
    // cards of its own: never "The agent reported back" here too (spec step 2b).
    if (/_assistant-\d+$/.test(c.id)) {
      continue;
    }
    // A workspace's conversation outlives its workspace in the listing (an ended one stays as news for a while): once
    // the workspace list is read and the workspace is not on it, it was deleted, and its cards go with it.
    // A tree left on disk after its workspace was deleted (its row says no app) is not a workspace with work in it either.
    if (c.workspace && ((workspacesLoaded && !rows.has(c.workspace)) || rows.get(c.workspace)?.app === '')) {
      continue;
    }
    const stage = statuses[c.workspace]?.stage || '';
    // A structured chat's open request first: it is what it waits on now, where `question` was read when it began
    // waiting and may be the request before it (a plan approved, then claude's Write asks).
    const tool = c.ask?.tool || c.question?.tool || '';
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
    } else if (['idle', 'finished'].includes(c.state) && c.alive !== false && (note === 'idle_prompt' || !c.workspace || c.state === 'finished') && !FINISHED.has(stage)) {
      // A finished turn is the agent's report, not a request (the person, 2026-11-27: "reply should only trigger if
      // the agent needs me"): Claude Code's idle_prompt fires after any finished turn sits a minute. It is aged by the
      // agent's last turn, never by changedAt, which unrelated things (a pane reattached) move, and gone once the
      // person has viewed the conversation since that turn.
      const turn = lastTurnOf(c);

      if (now - time(turn) < STOPPED_FOR_MS && !(time(conversationReadAt(discussions, c.id)) >= time(turn))) {
        task = 'agent-report';
      }
    }
    if (!task) {
      continue;
    }
    // A private workspace's conversation (multi-user phase 3, `h-<name>-<n>`) has no workspace and is not the drawer's:
    // its own origin, in its private workspace.
    const privateName = conversationPrivate(c.id) || String(c.private || '');
    const own = c.kind === 'private' || privateName ? privateName || 'a private workspace' : '';
    // Nor is a machine workspace's chat (designs/machines/spec.md, `m-<name>-<n>`): it opens on its machine workspace's page.
    const machine = c.kind === 'machine' ? String(c.machineWorkspace || '') || 'a machine workspace' : '';
    const drawer = !own && !machine && (c.kind === 'drawer' || !c.workspace);

    out.push({
      key:          `conv:${ c.id }`,
      subject:      `conv:${ c.id }`,
      task,
      cls:          workClassOf({ conversation: c.id, kind: c.kind, workspace: c.workspace, row: rows.get(c.workspace) }),
      conversation: c.id,
      workspace:    c.workspace || '',
      ...(c.kind === 'machine' && c.machineWorkspace ? { machineWorkspace: String(c.machineWorkspace) } : {}),
      origin:       drawer ? 'drawer' : own ? 'private' : machine ? 'machine' : 'workspace',
      // The work's subject, never the workspace's name (agentTitle).
      title:        agentTitle(c, { status: statuses[c.workspace], row: rows.get(c.workspace), drawer }),
      where:        drawer ? 'drawer' : `in ${ own || machine || placeOf(c.workspace, rows.get(c.workspace), statuses[c.workspace]) }`,
      place:        drawer ? '' : own || machine || placeOf(c.workspace, rows.get(c.workspace), statuses[c.workspace]),
      needs:        TASKS[task].label,
      why:          c.said ? String(c.said).slice(0, 300) : '',
      // A report's time is its agent's last turn: what Done holds it to, and what a newer turn moves.
      at:           task === 'agent-report' ? lastTurnOf(c) : (c.changedAt || c.at || ''),
      changedAt:    task === 'agent-report' ? lastTurnOf(c) : (c.changedAt || c.at || ''),
      // Its workspace's pull request, for "Open on GitHub" in the caret, as every card with a PR has.
      url:          prUrlOf(statuses[c.workspace], rows.get(c.workspace)),
      // `event` and `state` say a crash from a sign-in wall.
      data:         {
        question: c.question || null, said: c.said || '', notification: note, event: c.event || '', state: c.state || '',
        // What a structured chat's open request asks, in the row's words (agent-conversations.mjs adapterAsk).
        ask:      c.ask || null,
        // What a view's read mark is written as of (conversation-reads.ts), as the workspace writes it.
        convChangedAt: c.changedAt || '',
      },
    });
  }

  // A workspace's reports are one row, its newest: the others are older turns of the same work.
  const newest = new Map();

  for (const item of out) {
    if (item.task === 'agent-report' && item.workspace && time(item.at) > time(newest.get(item.workspace)?.at)) {
      newest.set(item.workspace, item);
    }
  }

  return out.filter((item) => item.task !== 'agent-report' || !item.workspace || newest.get(item.workspace) === item);
}

/** What an agent asks, when it is waiting on the person: the question, else its last words. */
const askedIn = (c) => String(c?.question?.questions?.[0]?.question || c?.question?.header || c?.said || '');

/**
 * Conversations that need the person and have no agent card of their own, one card per workspace
 * (conversation-unread.md §2, §5), from the workspace's own unread state (conversation-unread.mjs
 * unreadByWorkspace): a conversation waiting on an answer (a question, a permission) stays until it is answered; one
 * whose agent spoke last after the person's read mark (`discussions["conv:<id>"].seenAt`, written when they click it)
 * is unread until read, and a new agent turn makes it unread again. Nothing from before `seenSince` is unread.
 * - `covered`: the conversations an agent card already shows (agentItems), left out so nothing is listed twice;
 *   a discussion's own conversation never has one, so it is always here.
 * - A workspace with one waiting is a `discussion-question` card ("Answer the agent's question"), else a
 *   `discussion-done` card ("Read the discussion"), which nextUp folds into its PR's findings, post or replies card.
 * The card keeps the unread state's link, the conversation itself, and lands where discussionLinkOf says: on its place
 * in the pull request view, for a comment's. Its second line is the agent's words.
 */
export function discussionItems(conversations = [], {
  discussions = {}, seenSince = 0, statuses = {}, workspaces = [], covered = new Set(), viewer = null,
} = {}) {
  // Discussions only (the person's `<repo>#<pr>:<comment>` entries): a workspace's own tabs are agentItems' reports and
  // questions, which age by the agent's turn rather than by changedAt.
  const discussionSessions = new Set(Object.entries(discussions || {}).filter(([key]) => /#\d+:/.test(key)).map(([, d]) => String(d?.session || '')));
  const byName = rowsByName(workspaces);
  const rows = (conversations || []).filter((c) => c?.id && c.workspace && !c.resting && c.state !== 'gone' && !covered.has(c.id) && discussionSessions.has(String(c.id)) && viewersOwn(viewer, c, byName));
  const byId = new Map(rows.map((c) => [String(c.id), c]));
  const prOfSession = new Map(Object.entries(discussions || {})
    .map(([key, d]) => [String(d?.session || ''), /^(.+)#(\d+):(.+)$/.exec(key)])
    .filter(([session, at]) => session && at));
  const out = [];

  for (const [workspace, state] of Object.entries(unreadByWorkspace(rows, discussions, seenSince))) {
    const first = state.first;
    const c = first && byId.get(String(first.id));

    if (!c) {
      continue;
    }
    const asking = first.kind === 'question';
    const task = asking ? 'discussion-question' : 'discussion-done';
    const row = byName.get(workspace);
    const at = prOfSession.get(String(c.id));
    const repo = at ? at[1] : (row?.repo || DEFAULT_REPO);
    const number = at ? Number(at[2]) : Number(statuses[workspace]?.pr || 0);

    out.push({
      key:          `discussion:${ workspace }`,
      subject:      number ? prKey(repo, number) : `ws:${ workspace }`,
      task,
      repo,
      number,
      conversation: c.id,
      workspace,
      origin:       'workspace',
      cls:          workClassOf({ conversation: c.id, kind: c.kind, workspace, row }),
      title:        statuses[workspace]?.title || row?.title || (number ? `#${ number }` : workspace),
      where:        `in ${ placeOf(workspace, row, statuses[workspace]) }`,
      place:        placeOf(workspace, row, statuses[workspace]),
      needs:        TASKS[task].label,
      why:          '',
      at:           c.changedAt || '',
      changedAt:    c.changedAt || '',
      url:          number ? `https://github.com/${ repo }/pull/${ number }` : '',
      data:         {
        discussion: {
          ...(at ? discussionRef(at[3]) : { kind: 'conversation', ref: '', section: '' }),
          conversation: c.id,
          link:         first.link,
          asking,
          count:        state.questions.length + state.results.length,
          // Every unread result the card stands for, with when it was said: Done marks each read as of then.
          results:      state.results.map((r) => ({ id: r.id, at: String(byId.get(String(r.id))?.changedAt || '') })),
          said:         asking ? askedIn(c) : String(c.said || ''),
        },
      },
    });
  }

  return out;
}

/** The cards a finished discussion folds into: its PR's findings, post or replies card (§4). */
const FOLDS_DISCUSSION = new Set(['review-findings', 'review-post', 'reply-drafts']);

/**
 * Each finished discussion folded into its PR's findings, post or replies card when one is listed: that card then
 * reads "Read the discussion", speaks with the agent's words and lands on the discussion, keeping its own rank.
 * A discussion with no such card stays a `discussion-done` card of its own.
 */
export function foldDiscussions(items = []) {
  const hosts = (items || []).filter((i) => FOLDS_DISCUSSION.has(i.task));
  const into = new Map();
  const folded = new Set();

  for (const d of (items || []).filter((i) => i.task === 'discussion-done')) {
    const host = hosts.find((h) => h.subject === d.subject && (h.task === 'reply-drafts') === (d.data.discussion.section === 'your-threads'))
      || hosts.find((h) => h.subject === d.subject);

    if (host) {
      folded.add(d);
      if (!into.has(host) || time(d.changedAt) > time(into.get(host).changedAt)) {
        into.set(host, d);
      }
    }
  }

  return (items || []).filter((i) => !folded.has(i)).map((i) => (into.has(i) ? { ...i, data: { ...i.data, discussion: into.get(i).data.discussion } } : i));
}

/**
 * The workspaces' stages: a review to post or go through, new commits, a review not started, feedback and
 * drafted replies, a draft to read, work with no PR, a stalled fix or bug. `context` holds what was read
 * for the rows on show: `{ findingsPending, findingsGood, drafts }` by subject.
 */
export function workspaceItems({
  statuses = {}, workspaces = [], conversations = [], context = {}, reviewed = new Set(), issueDone = () => false, agentStarted = () => true, issueOf = () => null, viewer = null,
} = {}) {
  const out = [];
  const busy = new Set((conversations || []).filter((c) => c.workspace && ['working', 'input'].includes(c.state)).map((c) => c.workspace));
  // The conversation at work in each workspace, where a running review's Open it lands.
  const busyIn = new Map((conversations || []).filter((c) => c.workspace && ['working', 'input'].includes(c.state)).map((c) => [c.workspace, c.id]));
  // When an agent last spoke in each. A card nobody on GitHub moved is as old as that, never as the last read of GitHub
  // (`readAt`): that moves on its own every few minutes, and brought a card back after its Done.
  const spoke = new Map();
  // When its last turn ended: what brings a card back after its Done, though nobody on GitHub moved.
  const ended = new Map();

  for (const c of (conversations || []).filter((one) => one.workspace)) {
    spoke.set(c.workspace, Math.max(spoke.get(c.workspace) || 0, time(lastTurnOf(c))));
    ended.set(c.workspace, Math.max(ended.get(c.workspace) || 0, turnEndOf(c)));
  }

  for (const w of workspaces || []) {
    const s = statuses[w.name];

    if (!s || !viewersOwn(viewer, w)) {
      continue;
    }
    const repo = w.repo || 'rancher/dashboard';
    const subject = s.pr ? prKey(repo, s.pr) : `ws:${ w.name }`;
    const last = s.othersAt || Math.max(spoke.get(w.name) || 0, time(w.createdAt));
    const at = last ? new Date(last).toISOString() : '';
    const moved = Math.max(s.othersAt || 0, ended.get(w.name) || 0, time(w.createdAt));
    const base = {
      workspace: w.name, repo, number: s.pr || 0, subject, key: subject, title: s.title || w.title || w.name, where: `in ${ placeOf(w.name, w, s) }`, place: placeOf(w.name, w, s),
      at, changedAt: moved ? new Date(moved).toISOString() : '', url: s.links?.find((l) => /^PR/.test(l.label))?.url || (s.pr ? `https://github.com/${ repo }/pull/${ s.pr }` : ''), origin: 'workspace', cls: workspaceClass(w), data: { label: s.label || '', status: s },
    };
    const push = (task, extra = {}) => out.push({ ...base, task, needs: TASKS[task].label, why: s.label || '', ...extra, data: { ...base.data, ...(extra.data || {}) } });
    const ctx = context[subject] || {};
    // Nobody is moving it: no conversation in it working or asking, and the status's agent is not.
    const idle = !busy.has(w.name) && ['idle', 'finished', 'none', ''].includes(s.agent || '');

    if (workOver(s) && idle && w.state !== 'removing') {
      // Its own subject: a card about the pull request itself (a discussion to read) keeps its place beside it.
      const over = s.othersAt ? at : (w.createdAt || '');

      push('workspace-merged', {
        key: `delete:${ w.name }`, subject: `delete:${ w.name }`, at: over, changedAt: over,
      });
    }

    if (s.kind === 'review') {
      if (s.stage === 'findings') {
        if (ctx.findingsPending === 0 && !ctx.findingsGood && ctx.findingsSkipped > 0) {
          // Shipped without comments: every finding left is skipped, so nothing is left to go through or post.
        } else if (ctx.findingsPending === 0 && ctx.findingsGood > 0) {
          push('review-post', { needs: `Post your review: ${ ctx.findingsGood } finding${ ctx.findingsGood === 1 ? '' : 's' } marked good` });
        } else {
          // Until its PR is read the count is unknown: the face waits for it (`counting`), never a countless label.
          push('review-findings', ctx.findingsPending === 0 ? { needs: 'Finish the review', data: { empty: true } } : (Number.isFinite(ctx.findingsPending) ? { data: { pending: ctx.findingsPending } } : { data: { counting: true } }));
        }
      } else if (s.stage === 'response' && !idle) {
        // A re-review whose agent is at it is In progress too, never "See the new commits" (review round 1, 15).
        push('review-running', { conversation: busyIn.get(w.name) || '', data: { review: true } });
      } else if (s.stage === 'response') {
        push('review-response');
      } else if (s.stage === 'agent' && !idle) {
        // Its agent, or what that agent left running in the background, is at it: In progress, never a start again
        // (assistant-cards-brief spec v1, 4). reviewingItems gives way to it (startedReviews).
        push('review-running', { conversation: busyIn.get(w.name) || '', data: { review: true } });
      } else if (s.stage === 'agent' && !s.reviewed && !reviewed.has(subject)) {
        // Never a start on a PR the person already reviewed themselves (`reviewed`: subjects, reviewingItems' myReviewOf),
        // nor on one whose review has begun: a conversation started in it, or a finding written. One that stopped part
        // way is Stalled, with what it found so far, and opens its workspace.
        const found = reviewFindingsSoFar(s, ctx);

        if ((conversations || []).some((c) => c.workspace === w.name) || found > 0) {
          push('stalled', { why: `The agent stopped here and nothing is running.${ found ? ` ${ plural(found, 'finding', 'findings') } so far.` : '' }`, data: { review: true, findings: found } });
        } else {
          push('review-unstarted');
        }
      }
    } else if (s.kind === 'fix') {
      const before = out.length;
      // Its issue's code is done without a PR of its own (`issueDone`: a teammate's or a bot's merged PR closes it,
      // or QA has it), or its issue is closed, whatever closed it (the status's `issueState`: a closed issue leaves the
      // queue `issueDone` reads): nothing is left in it, as once its own PR merged (rancher/dashboard#20010).
      const doneElsewhere = !s.pr && (s.issueState === 'closed' || issueDone(w, s));

      if ((ctx.drafts || []).length) {
        push('reply-drafts', { data: { drafts: ctx.drafts, draftsIn: ctx.draftsIn || '' } });
      }
      if (s.stage === 'feedback') {
        push('fix-feedback');
      } else if (s.stage === 'draft' && agentStarted(w.name)) {
        // The agent's draft only where an agent ran: the person's own draft in a workspace made with no agent is their
        // pull request's card, which follows its face rule (open-workspace-brief, Decided 2).
        push('draft-to-read');
      } else if (s.stage === 'draft') {
        // No card: the pull request's own is the one.
      } else if (doneElsewhere) {
        // No card.
      } else if (s.stage === 'code' && !s.pr && idle) {
        push('no-pr');
      } else if (['assess', 'code'].includes(s.stage) && idle && agentStarted(w.name)) {
        // Only where an agent is known to have run (`agentStarted`): a workspace made with no agent has nothing that
        // stopped, and its issue keeps its own card (otherItems).
        push('stalled', { why: s.label || 'The agent stopped here and nothing is running.' });
      }
      // Its agent at work with no pull request yet and no other card here: the issue's card while it works, In progress
      // (working-fix-brief spec v1). Only where an agent is known to have started, as the issue's own card gives way
      // only then (otherItems), and never beside an agent asking, whose card is the one.
      const asking = s.agent === 'input' || (conversations || []).some((c) => c.workspace === w.name && (c.state === 'input' || (c.question && !['working', 'none'].includes(c.state))));

      if (out.length === before && !s.pr && !doneElsewhere && !idle && !asking && agentStarted(w.name)) {
        const issue = issueOf(w, s);

        // Its issue's row from the queue, so its labels, milestone and board column are the issue's, as a view reads them.
        push('fix-running', { conversation: busyIn.get(w.name) || '', data: issue ? { issue } : {} });
      }
    } else if (s.kind === 'jira' && ['bug-new', 'bug-triage', 'bug-prioritized'].includes(s.stage) && idle && s.agent && s.agent !== 'none') {
      push('stalled', { why: s.label || 'The agent stopped here and nothing is running.' });
    }
  }

  return out;
}

/**
 * How many findings a review's pass has written so far: the PR's own count where the board has read it (`ctx`), else
 * the count its status says while the pass runs (stage-derive.mjs: "3 findings so far").
 */
export function reviewFindingsSoFar(s, ctx = {}) {
  const counted = [ctx?.findingsPending, ctx?.findingsGood].filter((n) => Number.isFinite(n));

  if (counted.length) {
    return counted.reduce((a, b) => a + b, 0);
  }
  const said = /^(\d+) findings? so far$/.exec(String(s?.label || ''));

  return said ? Number(said[1]) : 0;
}

/**
 * The pull requests whose review a workspace card speaks for once it has begun (workspaceItems' running and stalled
 * review cards): reviewingItems gives way to them, so a started review is never "Start the review" again.
 */
export function startedReviews(items = []) {
  return new Set((items || []).filter((i) => i?.origin === 'workspace' && i.data?.review && ['review-running', 'stalled'].includes(i.task)).map((i) => i.subject));
}

/**
 * A review's findings as Next up counts them, from the PR's local comments: `pending` (not marked good), `good`
 * (marked good, to post) and `skipped` (left out when the review shipped without comments: never posted, never
 * pending). A comment already submitted is none of them.
 */
export function findingsCounts(comments = []) {
  const open = (comments || []).filter((c) => c && !c.submitted_at);

  return {
    pending: open.filter((c) => !['approved', 'skipped'].includes(c.status)).length,
    good:    open.filter((c) => c.status === 'approved').length,
    skipped: open.filter((c) => c.status === 'skipped').length,
  };
}

/** Drafted replies still to go: not marked good, as the pull request view's tracker counts them (review-findings.ts repliesTally). */
export function draftsToGo(drafts = []) {
  return (drafts || []).filter((d) => d?.status !== 'approved').length;
}

/**
 * What an own pull request with nothing to do on it is waiting on, in words, and its state: `{ why, data: { state } }`.
 * A draft is the person's to finish; otherwise it waits on its checks, or on its reviewers - named - or approval.
 */
function ongoingOf(pr) {
  const checks = pr.checks?.pending ? `${ plural(pr.checks.pending, 'check', 'checks') } running` : '';
  // The reviewers are the card's review row (the design review, 2026-12-01), so the line does not name them again.
  // Its draft or approval are its chips, and how long it waited is the references' "Updated": only checks running is new.
  if (pr.draft) {
    return { why: checks, data: { state: 'draft' } };
  }
  if (pr.reviewDecision === 'APPROVED') {
    return { why: checks, data: { state: 'approved' } };
  }

  return { why: checks, data: { state: checks ? 'checks' : 'review' } };
}

/** Who can be asked again on an own pull request: its last read's answer (`again`), unless the queue's row has a newer review. */
function againOn(pr, ctx) {
  const newest = Math.max(0, ...(pr.reviews || []).map((r) => time(r.at)));
  const asked = (pr.reviewers || []).map(lower);

  return Array.isArray(ctx.again) && !(ctx.againAt && newest > ctx.againAt)
    ? ctx.again.filter((who) => !asked.includes(lower(who)))
    : askableAgain(pr.reviews, asked, [pr.author]);
}

/**
 * What an own pull request's reviews leave to do now, `{ task, why, data }`, or null: answer them, or ask for them again.
 * Asking again is the step once it is open, not approved, with no check failing or still running, nobody asked now, and
 * nothing of theirs unanswered. `data.answered`: nothing is, by its threads as read, so a feedback card asks again too.
 */
function reviewStep(pr, { ctx, facts, again, changes }) {
  const nobody = !(pr.reviewers || []).length;
  const canAsk = facts.open && !pr.draft && nobody && pr.reviewDecision !== 'APPROVED' && !['failing', 'running'].includes(facts.ci) && (again.length > 0 || changes);
  const open = (ctx.threads || []).filter((t) => !t.resolved);
  const unanswered = open.some((t) => lower(t.lastAuthor) !== lower(pr.author) && !isBot(t.lastAuthor));
  const by = (pr.changesBy || []).map(lower);
  const asked = (pr.reviews || []).filter((r) => by.includes(lower(r.login))).map((r) => time(r.at));
  // The person's own comment is not news to them: any last comment counts only on a row that does not say whose it is.
  const pushedSince = nobody && time(pr.pushedAt) > Math.max(0, ...asked, time(pr.heardAt ?? pr.commentedAt));
  const comment = !!pr.heardAt && time(pr.heardAt) >= time(pr.commentedAt);
  const answered = !!ctx.threads && canAsk && !unanswered && !comment && (open.length > 0 || pushedSince);

  if (changes && pushedSince && !unanswered) {
    if (canAsk) {
      return { task: 'rerequest', why: 'You pushed since the changes were asked for, and nobody is asked to look again.', data: { answered } };
    }
    if (facts.ci === 'running') {
      return null;
    }
  }
  if (changes) {
    return { task: 'changes-requested', why: 'Changes were requested.', data: { changes: true, answered } };
  }
  if (canAsk) {
    // rancher/dashboard#19667: a review dismissed and nobody asked since. Asking them again, not new reviewers.
    return unanswered ? { task: 'fix-feedback', why: 'A thread waits for your answer.' } : { task: 'rerequest', why: 'Reviewed before, and nobody is asked to look again.', data: { reviewedBefore: true, again } };
  }

  return null;
}

/** The card each step of an own pull request (own-next.mjs) is, so its card's words are about what its face does. */
const STEP_TASKS = {
  merge: 'merge', 'merge-commit': 'merge', [MERGE_ON_GITHUB.id]: 'merge', 'go-replies': 'reply-drafts', 'send-replies': 'reply-drafts', 'resolve-conflicts': 'conflicts', 'fix-ci': 'pr-red', 'see-checks': 'pr-red', 'address-feedback': 'fix-feedback', 'mark-ready': 'draft-green', rerequest: 'rerequest', 'request-reviewers': 'needs-reviewers', 'update-branch': 'behind',
};
/** Every card that is about an own pull request itself, and not about an agent at work on it. */
const OWN_CARDS = new Set([...Object.values(STEP_TASKS), 'changes-requested', 'draft-to-read', 'thin', 'pr-ongoing']);

/**
 * An own pull request's facts for own-next.mjs: its queue row's, and what the last read of it said (`ctx`,
 * home/next-up-data.ts). Until it is read, its reviews leave what the row says of them (reviewStep).
 */
export function ownFactsOf(pr, ctx = {}) {
  const facts = queueFacts(pr);
  const again = againOn(pr, ctx);
  const changes = changesStand(pr);
  const said = reviewStep(pr, { ctx, facts, again, changes });
  const drafts = ctx.drafts || [];
  // Changes stand and there is no step for them: pushed since, and only the checks are waited for.
  const asksAgain = said ? said.task === 'rerequest' || !!said.data?.answered : changes;
  // A review newer than the read says more than the read does.
  const read = ctx.feedback !== undefined && !(ctx.againAt && Math.max(0, ...(pr.reviews || []).map((r) => time(r.at))) > ctx.againAt);

  return {
    ...facts,
    own:         true,
    again:       again.length || Number(asksAgain),
    replies:     drafts.length,
    repliesToGo: draftsToGo(drafts),
    feedback:    read ? ctx.feedback : Number(changes || said?.task === 'fix-feedback'),
    answered:    read ? !!ctx.answered : asksAgain,
    praise:      ctx.praise || 0,
  };
}

/** The person's own PRs: drafted replies, changes requested, re-request, conflicts, red, reviewers, a green draft, behind, thin, merge. */
export function mineItems(mine = [], { workspaceOf = () => '', context = {} } = {}) {
  const out = [];

  for (const pr of (mine || []).filter((one) => !one.merged)) {
    const subject = prKey(pr.repo, pr.number);
    const base = {
      subject, key: subject, repo: pr.repo, number: pr.number, title: `#${ pr.number } ${ pr.title }`, url: pr.url, workspace: workspaceOf(pr), where: pr.repo,
      at: pr.updatedAt || pr.createdAt || '', changedAt: pr.pushedAt || pr.updatedAt || '', origin: 'pr', cls: workClassOf({ repo: pr.repo }), data: { pr, draft: !!pr.draft, checksFail: !pr.draft && !!pr.checks?.failing, read: context[subject]?.feedback !== undefined },
    };
    const push = (task, extra = {}) => out.push({ ...base, task, needs: TASKS[task].label, why: '', ...extra, data: { ...base.data, ...(extra.data || {}) } });
    // Not once whoever asked for them is asked to look again: then it waits on them (rancher/dashboard#20199).
    const changes = changesStand(pr);
    const asked = (pr.reviewers || []).length > 0;
    const ctx = context[subject] || {};
    const drafts = ctx.drafts || [];
    // What the pull request view and the workspace's button put first, by the same rule (own-next.mjs).
    const facts = ownFactsOf(pr, ctx);
    const step = ownNext(facts)?.face || '';

    if (drafts.length) {
      push('reply-drafts', { data: { drafts, draftsIn: ctx.draftsIn || '' } });
    }
    const again = againOn(pr, ctx);
    const said = reviewStep(pr, { ctx, facts, again, changes });
    // With something still to answer nobody is asked again, whatever the row alone says.
    const next = said?.task === 'rerequest' && step === 'address-feedback' ? null : said;

    if (next) {
      push(next.task, { ...next, changedAt: latest(base.changedAt, ...(pr.reviews || []).map((r) => r.at)) });
    }
    if (actionApplies('resolve-conflicts', facts)) {
      push('conflicts', { why: 'Checks mean nothing until it merges.' });
    }
    // Its checks are failing, whether or not the agent may fix them: a docs pull request's are run again (faceRuleOf).
    if (facts.open && facts.ci === 'failing') {
      push('pr-red', { why: `${ pr.checks.failing } check${ pr.checks.failing === 1 ? '' : 's' } failing`, data: { verdict: ctx.verdict || null } });
    }
    if (!pr.draft && !asked && !changes && pr.reviewDecision !== 'APPROVED' && !again.length) {
      push('needs-reviewers', { why: 'Open, and nobody is asked to look at it.' });
    }
    if (actionApplies('mark-ready', facts)) {
      push('draft-green', { why: 'The draft\'s checks are passing.' });
    }
    if (actionApplies('merge', facts)) {
      push('merge', { why: 'Approved, and every check is passing.' });
    }
    if (actionApplies('update-branch', facts)) {
      push('behind', { why: 'The base branch has moved on.' });
    }
    if (!pr.draft && String(pr.body || '').trim().length < 40) {
      push('thin', { why: 'A reviewer has to read the diff to find out what it is for.' });
    }
    const its = out.filter((item) => item.subject === subject);
    const task = step === 'address-feedback' && changes ? 'changes-requested' : STEP_TASKS[step];
    const first = its.find((item) => item.task === task) || (step === 'rerequest' && its.find((item) => FEEDBACK_TASKS.includes(item.task) && item.data.answered));

    // Its card is its next step (oneRowPerSubject), whatever else it could be: the face and the words say one thing.
    if (first) {
      first.next = true;
    } else if (task) {
      push(task, { next: true, why: { 'fix-feedback': 'Somebody waits for your answer.', rerequest: 'Reviewed before, and nobody is asked to look again.' }[task] || '', data: task === 'rerequest' ? { reviewedBefore: true, again } : {} });
    } else if (!its.length) {
      // Nothing to do on it now: still drawn, so the person's ongoing work is on the list (the Workbench, 2026-12-01).
      push('pr-ongoing', ongoingOf(pr));
    }
  }

  return out;
}

/** PRs waiting on the person's review: new commits since their review, a request, or (last) nothing new. */
/**
 * The person's own submitted review of a pull request, `{ at, state }`, or null when they never submitted one:
 * the queue's `reviewedAt`/`myReviewState` (dev-api reads them from their reviews), else what the PR's context
 * read found (`ctx.mine`, home/next-up-data.ts), else - for a row from the "reviewed by me" search - a review
 * whose time is not known yet (`at: ''`).
 */
export function myReviewOf(pr, ctx = {}) {
  if (pr?.reviewedAt || pr?.myReviewState) {
    return { at: pr.reviewedAt || ctx?.mine?.at || '', state: pr.myReviewState || ctx?.mine?.state || '' };
  }
  if (ctx?.mine?.at) {
    return ctx.mine;
  }
  if (pr && pr.reviewRequested === false && !pr.assigned) {
    return { at: '', state: '' };
  }

  return null;
}

/**
 * Reviews for others. "Start the review" only on a PR the person never reviewed (rancher/security-ui-exts#867: an
 * approval, a push, a re-request, and it offered a new agent review). Once they have: commits since their review
 * are a re-look (review-response); asked again with nothing pushed is a light "Look again"; nothing new, no card.
 * A review whose time is not read yet waits for the PR's context, never a start. `context` is the PR reads by
 * subject (`mine`, `since`); `workspaceOf(pr)` its review workspace's name, '' for none, so a card keeps the
 * workspace made for it after a reload.
 */
export function reviewingItems(reviewing = [], assignedPrs = [], {
  context = {}, workspaceOf = () => '', started = new Set(), statusesRead = true,
} = {}) {
  const out = [];
  const assigned = new Set((assignedPrs || []).map((pr) => prKey(pr.repo, pr.number)));
  const rows = [...(reviewing || []), ...(assignedPrs || []).filter((pr) => !(reviewing || []).some((r) => prKey(r.repo, r.number) === prKey(pr.repo, pr.number)))];

  for (const pr of rows.filter((one) => !one.merged)) {
    const subject = prKey(pr.repo, pr.number);

    // Its review has begun in a workspace, whose card speaks for it (`started`: startedReviews).
    if (started.has(subject)) {
      continue;
    }
    const byName = !!pr.reviewRequested || assigned.has(subject);
    const base = {
      subject, key: subject, repo: pr.repo, number: pr.number, title: `#${ pr.number } ${ pr.title }`, url: pr.url, workspace: workspaceOf(pr) || '', where: pr.repo,
      at: pr.updatedAt || pr.createdAt || '', changedAt: pr.pushedAt || pr.updatedAt || '', origin: 'pr', cls: workClassOf({ repo: pr.repo }), data: { pr, byName, red: !!pr.checks?.failing },
    };
    const mine = myReviewOf(pr, context?.[subject]);
    let task;

    if (mine && !mine.at) {
      if (context?.[subject] && 'mine' in context[subject]) {
        // The search says reviewed and the PR's reviews show none submitted: not a review to start.
        continue;
      }
      // Reviewed, when not known yet (the PR's context read says): a placeholder face that starts nothing.
      task = 'review-asked';
      base.data.checking = true;
    } else if (mine && time(pr.pushedAt) > time(mine.at)) {
      task = 'review-response';
      base.at = pr.pushedAt;
      base.data.again = !!pr.reviewRequested;
    } else if (mine && pr.reviewRequested) {
      task = 'review-look-again';
      base.changedAt = mine.at;
    } else if (mine) {
      // A PR you reviewed, still open, with nothing new: it asks nothing, so it is not in Next up
      // (resolve-in-card.md §3; the person can put it back as one line in NEXT_UP_ORDER and here).
      continue;
    } else {
      task = 'review-asked';
      // "Never reviewed" is the queue's word only from a row read with the current shape (`fresh`, dev-api 0.3.866):
      // 0.3.865's rows kept an older show, whose empty review offered a start on an approved PR (#867). And on a PR
      // anyone has reviewed (a decision), the PR's own reviews confirm it first. Until then a placeholder, no start.
      const known = !!context?.[subject] && 'mine' in context[subject];

      base.data.checking = !known && (pr.fresh !== true || !!pr.reviewDecision || !!pr.approved);
    }
    if (task === 'review-asked' && base.workspace && !statusesRead) {
      // Its workspace's status is not read yet, so whether a review began in it is not known (`started` cannot say):
      // a placeholder that starts nothing, never a second start (assistant-cards-brief spec v1, 4).
      base.data.checking = true;
    }
    out.push({
      ...base, task, needs: task === 'review-response' && base.data.again ? 'Asked again: new commits since your review' : TASKS[task].label, why: pr.author ? `by @${ pr.author }` : '',
    });
  }

  return out;
}

/**
 * Assigned issues (in progress with no workspace, or not started), and the pool. An issue with a workspace is that
 * workspace's card, and one an open pull request of the person's closes ("Fixes #n", `hasPr`) is that pull request's:
 * its card says what the work needs (conflicts, checks, reviews), and when it needs nothing, neither does the issue.
 *
 * With `tracksOf` (link-rules.mjs issueTracks: `{ code, docs }`, each `{ state, prs }`) the tracks decide instead:
 * the issue's own card while its code is `new`; and for an issue that needs docs (require/doc), a "Docs:" card while
 * they are `new` once its code PR is open or merged (docs-not-started, Start doc or its issue: the docs follow the code),
 * or while its docs pull request is open (docs-in-progress, keyed as that pull request so its own card, when it has
 * one, is the same row). Merged is done: no card. A docs card carries the repository its docs are written in
 * (`data.docsRepo`, docs-work.mjs; '' where none is known), and like the issue's own card it leaves once
 * `hasDocsWorkspace` says Start doc made the workspace that writes them.
 *
 * `hasWorkspace` and `hasDocsWorkspace` mean the workspace is the work's own card now: an agent was started in it, or
 * it shows work (commits, a pull request). One made with no agent and nothing in it yet (Open workspace,
 * open-workspace-brief spec v1) leaves the card where it was, carrying that workspace (`workspaceOf`,
 * `docsWorkspaceOf`, its name or ''), so its badge shows it and Start fix or Start doc starts there. Never both: one
 * card for one issue.
 */
export function otherItems({
  issues = [], hasWorkspace = () => false, hasDocsWorkspace = () => false, workspaceOf = () => '', docsWorkspaceOf = () => '', hasPr = () => false, tracksOf = null, unassigned = [], poolRepo = 'rancher/dashboard',
} = {}) {
  const out = [];

  for (const issue of issues || []) {
    const tracks = tracksOf ? tracksOf(issue) : null;
    const codeTaken = tracks ? tracks.code?.state !== 'new' : hasPr(issue);
    const base = {
      repo: issue.repo, number: issue.number, url: issue.url, workspace: '', where: issue.repo, at: issue.assignedAt || issue.createdAt || '', changedAt: issue.createdAt || '', cls: workClassOf({ repo: issue.repo }),
    };

    if (tracks?.docs && tracks.docs.state !== 'done') {
      const open = tracks.docs.prs.find((p) => String(p.state).toUpperCase() === 'OPEN');

      if (open) {
        out.push({
          ...base, subject: prKey(open.repo, open.number), key: `docs:${ prKey(issue.repo, issue.number) }`, task: 'docs-in-progress', repo: open.repo, number: open.number, url: open.url || `https://github.com/${ open.repo }/pull/${ open.number }`,
          title: `#${ issue.number } Docs: ${ issue.title }`, needs: TASKS['docs-in-progress'].label, why: `Docs PR ${ open.repo }#${ open.number } is open.`, origin: 'docs', cls: workClassOf({ repo: open.repo }), data: { issue, docsPr: open },
        });
      } else if (tracks.code?.state !== 'new' && !hasDocsWorkspace(issue)) {
        // The docs wait for the code: a New doc card only once its code PR is open or merged (the person, 2026-12-01).
        out.push({
          ...base, workspace: docsWorkspaceOf(issue) || '', subject: `docs:${ prKey(issue.repo, issue.number) }`, key: `docs:${ prKey(issue.repo, issue.number) }`, task: 'docs-not-started', title: `#${ issue.number } Docs: ${ issue.title }`,
          needs: TASKS['docs-not-started'].label, why: 'It needs its docs as well (require/doc), and no docs PR is open or merged.', origin: 'docs', data: { issue, docsRepo: docsWorkRepoFor(issue.repo) },
        });
      }
    }
    if (hasWorkspace(issue) || codeTaken) {
      continue;
    }
    const started = /progress|working/i.test(issue.projectStatus?.name || '');
    const task = started ? 'issue-in-progress' : 'issue-not-started';
    const subject = `issue:${ prKey(issue.repo, issue.number) }`;
    const workspace = workspaceOf(issue) || '';

    out.push({
      // "In progress, no workspace" is not true of one made with no agent: what it lacks then is the agent.
      ...base, workspace, subject, key: subject, task, title: `#${ issue.number } ${ issue.title }`, needs: workspace && task === 'issue-in-progress' ? 'In progress, no agent started' : TASKS[task].label, why: issue.projectStatus ? `The board says ${ issue.projectStatus.name }.` : '', origin: 'issue', data: { issue },
    });
  }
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
  for (const pr of (prs || []).filter((one) => !one.merged)) {
    const review = reviews?.[String(pr.number)] || null;
    const verdict = lower(review?.verdict);
    const green = ciGreen(pr.ci);
    const kind = verdict === 'merge' ? 'cleared' : (verdict === 'stop' ? 'stopped' : (green ? 'green' : 'red'));

    out.push({
      subject: prKey(repo, pr.number), key: `bot:${ pr.number }`, task: 'dependabot', repo, number: pr.number, title: `#${ pr.number } ${ pr.packageName || pr.title }`, url: pr.url, workspace: review?.workspace || '', where: repo,
      needs: { cleared: 'A bump your review cleared', stopped: 'A bump the review stopped', green: 'A green bump, not reviewed', red: 'A red bump, not reviewed' }[kind],
      why: review?.reason || (pr.fromVersion ? `${ pr.fromVersion } → ${ pr.toVersion }` : ''), at: pr.updatedAt || '', changedAt: pr.updatedAt || '', origin: 'bot', cls, data: {
        kind, rank: { cleared: 1, stopped: 3, green: 4, red: 8 }[kind], pr, review, green, waits: bumpWaits(bumpFacts(pr, review)),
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

/** The tasks a reviewer's word makes, whose card asks for the review again once all of it is answered (`step`). */
const FEEDBACK_TASKS = ['changes-requested', 'fix-feedback'];

/**
 * Which of one pull request's tasks is its card: its next step, which is the list's order but for two. Red checks come
 * before everything but an agent that asks, a finished discussion too; and asking again comes after what the reviewers
 * said and after conflicts, since it is no step while either waits. One that can be merged now is its merge card before
 * anything else it could be, drafted replies included (the person, 2026-12-29), but for an agent that asks.
 */
function nextStepOrder(order) {
  return order.map((g) => {
    const tasks = g.tasks.filter((t) => !['pr-red', 'rerequest', 'merge'].includes(t));

    if (tasks[0] === AGENT_TASKS[0]) {
      tasks.splice(1, 0, 'pr-red', 'merge');
    }

    if (tasks.includes('conflicts')) {
      tasks.splice(tasks.indexOf('conflicts') + 1, 0, 'rerequest');
    }

    return { ...g, tasks };
  });
}

/**
 * One row per subject: its next step wins (nextStepOrder), and the others ride along as chips. A subject's key
 * carries its repository, so two PRs with the same number in two repositories stay two rows.
 */
export function oneRowPerSubject(items, order = NEXT_UP_ORDER) {
  const best = new Map();
  const ranked = rank(items, nextStepOrder(order));
  const steps = new Map(ranked.filter((item) => item.next).map((item) => [item.subject, item]));
  // A bump's card is the one on Dependabot's list: to the workspace it was reviewed in, a person's review has not started.
  const bumps = new Map(ranked.filter((item) => item.task === 'dependabot' && item.data?.pr).map((item) => [item.subject, item]));
  const asReview = (item) => bumps.has(item.subject) && REVIEWS_OF_OTHERS.has(item.task) && item.task !== 'review-running';
  // An own pull request's card is its next step (mineItems `next`). One made from what its workspace had read
  // gives way once the pull request itself is read.
  const lead = (item) => {
    if (asReview(item)) {
      return bumps.get(item.subject);
    }
    const step = steps.get(item.subject);

    return step && OWN_CARDS.has(item.task) && (item.origin === 'pr' || step.data.read) ? step : item;
  };

  for (const item of ranked) {
    if (!best.has(item.subject)) {
      best.set(item.subject, { ...lead(item), chips: [] });
    }
    const held = best.get(item.subject);

    // The subject's workspace, wherever it was read: a review requested with its `pr-<n>` made and nothing started in it
    // is the request's card, with that workspace on it (open-workspace-brief spec v1).
    held.workspace = held.workspace || item.workspace || '';
    if (held.task !== item.task && !held.chips.includes(TASKS[item.task].label) && !(asReview(item) && ['review-asked', 'review-unstarted'].includes(item.task))) {
      held.chips.push(TASKS[item.task].label);
      // What the lower task knew is kept for the row's perform (drafts, a CI verdict).
      held.data = { ...item.data, ...held.data, drafts: held.data.drafts || item.data.drafts, verdict: held.data.verdict || item.data.verdict };
    }
  }

  return [...best.values()].map((item) => (FEEDBACK_TASKS.includes(item.task) && item.data.answered ? { ...item, step: 'rerequest' } : item));
}

const n = (count, one, many) => `${ count } ${ count === 1 ? one : many }`;
const firstSentence = (text) => (plainLine(text).match(/^.*?[.!?](\s|$)/) || [plainLine(text)])[0].trim();
/** What an agent said after the title, when the title already holds its first words (agentTitle); all of it otherwise. */
const saidAfterTitle = (item, said) => {
  const words = plainLine(said);
  const title = plainLine(item?.title || '');

  if (!title || !words.startsWith(title)) {
    return words;
  }
  const rest = words.slice(title.length);

  // A title that ends a sentence is followed by the next one; one cut mid-sentence skips to its end.
  if (/[.!?]$/.test(title)) {
    return rest.trim();
  }
  const end = /[.!?](\s|$)/.exec(rest);

  return end ? rest.slice(end.index + 1).trim() : '';
};
/** Plain text in sentences, each with its own end mark (the last may have none). */
const sentencesOf = (words) => {
  const out = [];
  let rest = String(words || '').trim();

  while (rest) {
    const end = /^.*?[.!?](\s|$)/.exec(rest);
    const one = (end ? end[0] : rest).trim();

    if (one) {
      out.push(one);
    }
    rest = end ? rest.slice(end[0].length).trim() : '';
  }

  return out;
};
/** At most `max` characters, cut at a word with "…". */
const capAtWord = (value, max) => {
  if (value.length <= max) {
    return value;
  }
  const cut = value.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');

  return `${ (space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:–—-]+$/, '') }…`;
};
/** Whether a sentence speaks to the person: "you", "your", or a question. */
const ADDRESSES_YOU = /\byou(r)?\b/i;

/** The most an agent's prep line carries before CSS clamps it to its lines (nextup-cards-v3.md §1.3). */
export const AGENT_LINE_MAX = 240;

/**
 * An agent's status in the words the person needs to act on it (nextup-cards-v3.md §1.3): what it said
 * after the title, its first sentence, then the first later sentence that speaks to the person (joined by a
 * space when it is the second, by " … " when later), else the second sentence; at most AGENT_LINE_MAX
 * characters, cut at a word. The whole text is in the conversation, where the card's face lands.
 */
export function agentLine(item, said = item?.data?.said || '') {
  const [first, ...later] = sentencesOf(saidAfterTitle(item, said));

  if (!first) {
    return '';
  }
  const asks = later.findIndex((one) => ADDRESSES_YOU.test(one) || /\?$/.test(one));
  let line = first;

  if (asks === 0 || (asks < 0 && later.length)) {
    line = `${ first } ${ later[0] }`;
  } else if (asks > 0) {
    line = `${ first } … ${ later[asks] }`;
  }

  return capAtWord(line, AGENT_LINE_MAX);
}

/** The tasks whose card carries the agent mark, and what the mark says (nextup-cards-v3.md §3). */
const AGENT_FIGURES = {
  'agent-plan':       { tone: 'asking', label: 'Agent waiting on you' },
  'agent-permission': { tone: 'asking', label: 'Agent waiting on you' },
  'agent-question':   { tone: 'asking', label: 'Agent waiting on you' },
  stalled:            { tone: 'asking', label: 'Agent waiting on you' },
  'discussion-done':  { tone: 'asking', label: 'Agent waiting on you' },
  'agent-report':     { tone: 'asking', label: 'The agent\'s report' },
  'discussion-question': { tone: 'asking', label: 'Agent waiting on you' },
  'agent-stuck':      { tone: 'error', label: 'Agent stopped on an error' },
};

/**
 * The agent mark a card draws before its prep line, `{ icon, tone, label }`, or null: every agent waiting on
 * the person, a workspace agent stopped mid-work (`stalled`) included, and not the agent's draft PR, whose
 * decision is about the PR (nextup-cards-v3.md §3).
 */
export function agentFigure(item) {
  // A PR's card with a finished discussion folded into it speaks with the agent's words, and carries its mark.
  const figure = AGENT_FIGURES[item?.task] || (item?.data?.discussion ? AGENT_FIGURES['discussion-done'] : null);

  return figure ? { icon: 'dev-agent', ...figure } : null;
}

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
  // A structured chat's open request first (data.ask): the question's text, the call's command or description, or
  // "Plan ready". Its last words before the request are what it said, not what it asks.
  'agent-question':    (item) => text(plainLine(item.data?.ask?.text || (item.data?.question?.header && item.data?.said ? item.data.said : (item.data?.said || item.data?.question?.header || '')))),
  'agent-plan':        (item) => text(plainLine(item.data?.ask?.text || String(item.data?.said || '').split('\n')[0])),
  'agent-permission':  (item) => text(plainLine(item.data?.ask?.text || item.data?.said || item.data?.question?.header || '')),
  'agent-report':      (item) => text(agentLine(item)),
  'discussion-done':   (item) => text(agentLine(item, item.data?.discussion?.said || '')),
  'discussion-question': (item) => text(plainLine(item.data?.discussion?.said || '')),
  stalled:             (item) => text(agentLine(item, item.data?.said || item.why || '')),
  // The cause in words (resolve-in-card.md §3); the error itself is in its conversation, where the face lands.
  'agent-stuck':       (item) => text(/quota|usage/i.test(item.data?.notification || '') ? 'It hit its usage limit.' : (/sign.?in|log.?in|auth/i.test(item.data?.notification || '') ? 'Its sign-in expired.' : (item.data?.event === 'StopFailure' || item.data?.state === 'gone' ? 'It stopped on an error.' : agentLine(item)))),
  'review-findings':   (item) => withAuthor(item),
  'review-post':       (item) => withAuthor(item),
  'review-response':   (item, ctx) => withAuthor(item, sinceLine(ctx?.since)),
  'review-look-again': (item, ctx) => withAuthor(item, sinceLine(ctx?.since)),
  // What the running pass has said so far ("3 findings so far"), from its workspace's status.
  'review-running':    (item) => withAuthor(item, plainLine(item.why || '')),
  // Where its status says the fix is: the stage, then its label ("Code · 2 commits").
  'fix-running':       (item) => text([item.data?.status?.stageLabel || STAGE_LABELS[item.data?.status?.stage] || '', plainLine(item.why || '')].filter(Boolean).join(' · ')),
  'review-asked':      (item) => withAuthor(item, size(item.data?.pr?.stat)),
  'review-unstarted':  (item) => withAuthor(item, size(item.data?.pr?.stat)),
  'reply-drafts':      (item, ctx) => {
    // A15's line (pm-mywork, 2026-11-27): the drafts and how many are marked; who said what is in each draft's quote.
    const drafts = ctx?.drafts || item.data?.drafts || [];
    const good = drafts.filter((d) => d.status === 'approved').length;

    return drafts.length ? text(`${ n(drafts.length, 'reply', 'replies') } drafted · ${ good } marked good`) : text('Replies to your reviewers');
  },
  'changes-requested': (item, ctx) => {
    // The first open thread a reviewer spoke last in, with words to quote (the design review, 2026-12-01: the person's
    // own reply, or a suggestion block with no sentence, was quoted as `@you: “”`); else how many are open.
    const me = lower(ctx?.me);
    const open = (ctx?.threads || []).filter((x) => !x.resolved);
    const theirs = open.filter((x) => !me || lower(x.lastAuthor) !== me);

    if (readyToAskAgain(ctx, ctx?.me)) {
      // Its button asks them again (own-next.mjs): the line says why, and whom.
      const again = ctx?.again?.length ? atNames(ctx.again) : 'the reviewer';

      return text(`You answered ${ open.length === 1 ? 'the open thread' : `all ${ open.length } open threads` } · ask ${ again } to look again`);
    }
    // What was said in words: a suggestion's code block is not a sentence.
    const said = (body) => firstSentence(String(body || '').replace(/```[\s\S]*?(?:```|$)/g, ' ')).trim();
    const t = theirs.find((x) => said(x.body));

    if (t) {
      return text(`${ t.lastAuthor ? `@${ t.lastAuthor }: ` : '' }“${ said(t.body).slice(0, 140) }”`);
    }

    if (open.length && !theirs.length) {
      // Answered, and whoever would be asked is asked already: what else waits, as its workspace says it.
      return text(plainLine(item.why || '') || 'Changes were requested');
    }

    if (!open.length && item.task === 'fix-feedback' && item.why) {
      return text(plainLine(item.why));
    }

    return text(open.length ? `${ n(open.length, 'open thread', 'open threads') } · changes requested` : 'Changes were requested');
  },
  'fix-feedback':      (item, ctx) => PREP_LINE['changes-requested'](item, ctx),
  rerequest:           (item, ctx) => (item.data?.reviewedBefore
    ? text(`${ atNames(ctx?.again || item.data.again || []) } reviewed it · nobody is asked now`)
    : text(item.data?.answered ? `${ ctx?.again?.length ? `${ atNames(ctx.again) } · e` : 'E' }very thread is answered` : 'You pushed since the changes were asked for · nobody is asked now')),
  'jira-urgent':       (item) => text([item.data?.bug?.priority, item.data?.bug?.status].filter(Boolean).join(' · ')),
  'jira-bug':          (item) => text([item.data?.bug?.priority, item.data?.bug?.status].filter(Boolean).join(' · ')),
  // None: an issue card's labels and board are its own line under the title (next-up-labels.mjs), and its milestone
  // is on its left column, as every card's is.
  'issue-in-progress': () => null,
  'issue-not-started': () => null,
  'pick-up':           () => null,
  // An issue's docs track (link-rules.mjs): what the code did, and what the docs wait for.
  'docs-not-started':  () => text('Its code is done or under way; its docs are not started (require/doc)'),
  // None: its docs pull request is the references' "PR #n" and its review the card's state column (the second round).
  'docs-in-progress':  () => null,
  'pr-ongoing':        (item) => text(item.why || ''),
  conflicts:           () => text('Conflicts with the base branch'),
  'pr-red':            (item, ctx) => {
    // The checks themselves, each flaky or real, are the PR view's Checks tab, where the face lands.
    const failing = ctx?.verdict?.failing || [];
    const flaky = failing.filter((f) => f.flake).length;

    return failing.length ? text(`${ n(failing.length, 'check', 'checks') } failing${ flaky ? ` · ${ flaky === failing.length ? 'all known flakes' : `${ flaky } known flake${ flaky === 1 ? '' : 's' }` }` : '' }`) : text(item.why || '');
  },
  'needs-reviewers':   () => text('Nobody is asked to review it'),
  'no-pr':             () => null,
  'draft-to-read':     (item) => text(item.data?.status?.label || 'The agent’s draft'),
  'draft-green':       (item) => text(Number(item.data?.pr?.checks?.total) ? (Number(item.data.pr.checks.total) === 1 ? 'Its check passes' : `All ${ Number(item.data.pr.checks.total) } checks pass`) : 'Checks passing'),
  behind:              () => text('Behind its base branch · no conflicts expected'),
  thin:                (item) => text(String(item.data?.pr?.body || '').trim() ? 'The description is short' : 'The description is empty'),
  dependabot:          (item) => {
    const pr = item.data?.pr || {};
    const bump = pr.fromVersion ? `${ pr.packageName || '' } ${ pr.fromVersion } → ${ pr.toVersion }`.trim() : '';
    const verdict = item.data?.review?.verdict ? `review says ${ String(item.data.review.verdict).toLowerCase() }` : '';

    return text([bump, verdict, item.data?.waits].filter(Boolean).join(' · ') || (item.data?.kind === 'advisory' ? item.why : ''));
  },
  // None: its Merged badge says it, and the section why.
  'workspace-merged':  () => null,
  merge:               (item, ctx) => {
    const approval = (ctx?.approvals || [])[0];

    if (!approval?.author) {
      return null;
    }
    const said = plainLine(approval.body || '');

    // Who approved is the review row; what they said with it is not (the design review's second round, 2026-12-01).
    return said ? { text: `@${ approval.author }: “${ clip(said, 140) }”`, login: approval.author } : null;
  },
};

/**
 * Whether the person answered every open thread of their pull request (the design review's second round,
 * 2026-12-01): then a feedback card's next step is asking the reviewer to look again, not addressing feedback.
 */
export function allThreadsAnswered(threads = [], me = '') {
  const who = lower(me);
  const open = (threads || []).filter((t) => !t.resolved);

  return !!who && open.length > 0 && open.every((t) => lower(t.lastAuthor) === who);
}

/** Whether asking the reviewers again is a feedback card's next step: every thread answered, and somebody not asked already (`again`, once read). */
export function readyToAskAgain(ctx, me = '') {
  return allThreadsAnswered(ctx?.threads, me) && (!Array.isArray(ctx.again) || ctx.again.length > 0);
}

/**
 * A card's prep line (PREP_LINE), or null when its task has none or the data does not say. An agent's card
 * always has one, for its mark to stand before: with no words, what the task is ("Question for you").
 */
export function prepLineOf(item, context = {}) {
  // Why the card's face is what it is (review-next.mjs), which its own line does not say.
  if (context?.why && !item?.data?.discussion) {
    return withAuthor(item, context.why);
  }
  if (item?.data?.discussion) {
    const said = agentLine(item, item.data.discussion.said || '');

    if (said) {
      return { text: said };
    }
  }
  const build = item && PREP_LINE[item.task];
  const line = build ? build(item, context || {}) : null;

  // What it waits for comes before who approved it.
  if (item?.task === 'dependabot' && item.data?.kind === 'cleared' && !item.data.waits) {
    const approved = PREP_LINE.merge(item, context);

    if (approved) {
      return approved;
    }
  }
  if (line && line.text) {
    return line;
  }

  return agentFigure(item) && TASKS[item.task] ? { text: TASKS[item.task].label } : null;
}

// ── The order is right from first paint (pm-mywork, criterion 137) ──
/** How long Next up holds its list as skeletons, at most, for what decides the order to arrive. */
export const ORDER_HOLD_MS = 6000;

/**
 * Whether Next up's order is settled enough to draw: the workspaces are listed, their statuses were read
 * after dev-api's status document landed (or it failed) and for exactly those names, the conversations were
 * heard (`conversationsHeard`: whether an agent was started in a workspace decides an issue's card and a
 * stalled one), and every card on show that reads its PR has had that first read. Until then the list holds as
 * skeletons, at most ORDER_HOLD_MS (`timedOut`), so nothing re-ranks under the person once it is drawn.
 */
export function orderSettled({
  workspacesLoaded = false, names = [], readFor = null, docHeard = false, onShow = [], context = {}, timedOut = false, conversationsHeard = true,
} = {}) {
  if (timedOut) {
    return true;
  }
  if (!workspacesLoaded || !docHeard || !conversationsHeard || readFor !== [...names].sort().join('\n')) {
    return false;
  }

  return onShow.every((row) => !!context[row.subject]);
}
// ── end: order settled ──

/** The cards that are an agent waiting on the person's answer: a new one ends a snooze early. */
const QUESTIONS = new Set(['agent-plan', 'agent-permission', 'agent-question', 'discussion-question']);

/** Whether an item is an agent waiting: never done, never hidden by a rule or a repository scope, snoozed an hour at most. */
export function isAgent(item) {
  return String(item?.task || '').startsWith('agent-');
}

/**
 * Whether a Done mark still hides an item: only while its subject has not changed since. New commits, a new
 * question or a new review bring it back. Group 1 is never done.
 */
export function stillDone(item, doneAt) {
  if (!doneAt) {
    return false;
  }

  // A conversation's card too (the person, 2026-11-27): handled as of its last agent turn, back on a newer one.
  return time(doneAt) >= time(item.changedAt);
}

/**
 * The key a card's snooze is kept under (`focus.snoozed`). A question's is that question's (its key and when it
 * was asked), so a NEW question, which needs the person, is not hidden by a snooze made before it; any other card's
 * is its own key, so a question arriving on a snoozed conversation shows at once too.
 */
export function snoozeKeyOf(item) {
  return QUESTIONS.has(item?.task) ? `${ item.key }?${ time(item.changedAt) }` : item?.key;
}

/**
 * What the workspace says it finished (a `dev:task-done` event's detail, task-done.ts `TaskDone`: `{ task, workspace?,
 * repo?, number?, conversation? }`, nextup-done-removal.md), by the Next up tasks each kind finishes. A kind not here
 * is taken as a Next up task itself; none finishes every card of its PR or workspace. `answered` and `replied` carry
 * only their conversation, and match by it.
 */
const DONE_TASKS = {
  read:                  ['discussion-done', 'agent-report', 'stalled'],
  answered:              ['discussion-question', 'agent-question', 'agent-plan', 'agent-permission'],
  replied:               ['agent-report', 'stalled', 'discussion-done', 'discussion-question'],
  'findings-posted':     ['review-findings', 'review-post'],
  'replies-sent':        ['reply-drafts'],
  'review-submitted':    ['review-response', 'review-look-again', 'review-asked', 'review-unstarted', 'review-findings', 'review-post'],
  merged:                ['merge', 'dependabot', 'conflicts', 'behind', 'reply-drafts', 'thin', 'pr-ongoing'],
  'marked-ready':        ['draft-green', 'draft-to-read'],
  'reviewers-requested': ['needs-reviewers', 'rerequest'],
  'ci-rerun':            ['pr-red'],
  'workspace-deleted':   ['workspace-merged'],
  'agent-started':       ['review-asked', 'review-unstarted', 'issue-not-started', 'issue-in-progress', 'jira-bug', 'jira-urgent', 'changes-requested', 'fix-feedback', 'pr-red', 'dependabot'],
};

/** Whether a finished task (`detail`) is this card's: its conversation, or its PR or workspace and its task. */
export function doneMatches(item, detail) {
  if (!item || !detail) {
    return false;
  }
  const conversation = String(detail.conversation || '');

  if (conversation && (item.conversation === conversation || item.data?.discussion?.conversation === conversation)) {
    return true;
  }
  const tasks = DONE_TASKS[detail.task] || (detail.task ? [detail.task] : null);

  if (conversation && !detail.task) {
    return false;
  }
  if (tasks && !tasks.includes(item.task) && !tasks.includes(item.step)) {
    return false;
  }
  const samePr = !!detail.number && Number(item.number) === Number(detail.number) && (!detail.repo || !item.repo || lower(detail.repo) === lower(item.repo));
  const sameWorkspace = !!detail.workspace && item.workspace === detail.workspace;

  return samePr || sameWorkspace;
}

/**
 * Whether a finished task still hides a card: `finished` is `[{ detail, at }]`, each when the workspace said it was
 * done. The card stays away until a read shows a newer reason for it (its `changedAt` after the mark), so a slow read
 * cannot bring it back for a moment, while a new question or a new agent turn does. Two things have no newer reason to
 * show: checks that fail again after a rerun (RED_AWAY_MS), and feedback read before its review was asked for again, by its
 * workspace (`readAt`) or the queue, whose row then still has nobody asked.
 */
export function finishedHides(item, finished = [], now = Date.now()) {
  return (finished || []).some(({ detail, at = 0 }) => {
    const before = { 'fix-feedback': Number(item.data?.status?.readAt) <= at, 'changes-requested': item.data?.pr?.reviewers?.length === 0 };
    const stale = detail?.task === 'reviewers-requested' && !!before[item.task];

    return !(item.task === 'pr-red' && now - at > RED_AWAY_MS) && doneMatches(item, stale ? { ...detail, task: item.task } : detail) && time(item.changedAt) <= at;
  });
}

/** How long a rerun, or a fix just started, keeps a red card away: longer than a slow read, for checks that fail again with no push. */
const RED_AWAY_MS = 10 * 60_000;

/** Whether a snooze still hides an item. */
export function stillSnoozed(until, now = Date.now()) {
  return !!until && time(until) > now;
}

/**
 * The whole list, from every source's items:
 * - off interrupt duty, no Jira queue item (the table's two Jira entries are off);
 * - scoped to the widget's repositories, and the hidden rules taken out, except agents, which are never
 *   filtered;
 * - one row per subject; Done and Snooze applied;
 * - ranked by the table, and split into its groups. `snoozed` is what a snooze hides, for the Snoozed section: a timed
 *   snooze (`snoozed`, key → until) or one for a reason (`snoozedFor`, key → `{ reason, at, was }`) until the card
 *   changes from what it was (snooze-reasons.mjs wokeBy; `me` is the person, whose own comments and reviews are not news).
 */
export function nextUp(items, {
  repos = [], without = [], hideRules = [], snoozed = {}, snoozedFor = {}, me = '', done = {}, finished = [], now = Date.now(), interruptDuty = false, order = NEXT_UP_ORDER,
} = {}) {
  const table = orderFor({ interruptDuty, order });
  const only = new Set((repos || []).map(lower));
  const not = new Set((without || []).map(lower));
  const hidden = new Set(hideRules || []);
  const scoped = foldDiscussions(items).filter((item) => (interruptDuty || !DUTY_TASKS.includes(item.task)) && (isAgent(item) || (
    (!item.repo || ((!only.size || only.has(lower(item.repo))) && !not.has(lower(item.repo)))) && !hidden.has(item.task)
  )));
  const rows = rank(oneRowPerSubject(scoped, table), table);
  const shown = [];
  const asleep = [];

  for (const item of rows) {
    if (stillDone(item, done[item.key]) || finishedHides(item, finished, now)) {
      continue;
    }
    const forReason = reasonSnoozable(item) && snoozedFor?.[item.key];

    (stillSnoozed(snoozed[snoozeKeyOf(item)], now) || (forReason?.reason && !wokeBy(item, forReason, me).length) ? asleep : shown).push(item);
  }

  return {
    items:  shown,
    groups: table.map((group) => ({
      id: group.id, title: group.title, note: group.note || '', empty: group.empty, items: shown.filter((item) => groupOf(item, table) === group), snoozed: asleep.filter((item) => groupOf(item, table) === group),
    })),
  };
}

// ── What a row offers ──────────────────────────────────────────────────────────────────────────────

/** Snooze lengths, the same for every card, a conversation's too (the person, 2026-11-27). */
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

  return all;
}

/** A card about an agent waiting on the person: it carries the agent mark, and with no workspace opens the drawer. */
export function isAgentCard(item) {
  return isAgent(item) || !!agentFigure(item);
}

/** What a start starts, by task, when its work has no workspace yet (nextup-workspace-modal.md §2.1 rule 2). */
const STARTS = {
  'review-asked': 'review', 'review-unstarted': 'review', 'review-response': 'review-again', 'issue-not-started': 'fix', 'issue-in-progress': 'fix', 'jira-bug': 'jira-triage', 'jira-urgent': 'jira-triage', 'changes-requested': 'address-feedback', 'fix-feedback': 'address-feedback', 'pr-red': 'fix-ci', conflicts: 'resolve-conflicts', thin: 'describe',
  'docs-not-started': 'doc',
};

/** Tasks a start always begins, workspace or not: a review not started, an issue, a Jira step. */
const ALWAYS_STARTS = new Set(['review-asked', 'review-unstarted', 'issue-not-started', 'issue-in-progress', 'jira-bug', 'jira-urgent']);

/**
 * Which press a card's face is (nextup-workspace-modal.md §2.1):
 * - `workspace` (1): its workspace in the modal, at the item (workspaceLinkOf); nothing is written;
 * - `start` (2): starts the work in one press, then opens the modal on the started conversation;
 * - `pr` (3): a decision on a PR with no workspace: the workspace page's PR view in the modal;
 * - `drawer` (4): a drawer agent: the agent drawer at its conversation;
 * - `place` (5): GitHub in a new tab (Pick one, the issue of a docs card whose docs repository is not known, and a bump
 *   the agent cleared that can't be merged yet);
 * - `delete`: its workspace deleted, after a check for work GitHub does not have and a question (DeleteWorkspace.vue);
 * - `merge`: merged from the card, after the question over My Work; nothing opens (the person, 2026-12-29);
 * - `machine-workspace`: a machine workspace's conversation, on its page.
 */
export function faceRuleOf(item) {
  const task = item?.task;

  if (task === 'workspace-merged') {
    return 'delete';
  }
  if (task === 'merge') {
    return 'merge';
  }
  if (task === 'docs-not-started') {
    // Start doc where the docs repository is known (docs-work.mjs); else the issue on GitHub, as before Start doc.
    return item.data?.docsRepo ? 'start' : 'place';
  }
  if (task === 'pick-up') {
    return 'place';
  }
  if (task === 'pr-red' && docsWorkCodeRepoOf(item.repo)) {
    // A docs pull request's checks are never the agent's to fix (action-applies.mjs fix-ci): they open, to run again.
    return item.workspace ? 'workspace' : 'pr';
  }
  // A machine workspace's chat (designs/machines/spec.md C11): its workspace's page at its tab, never the drawer.
  if (String(item?.conversation || '').startsWith('m-')) {
    return 'machine-workspace';
  }
  if (isAgentCard(item) && !item.workspace) {
    return 'drawer';
  }
  if (task === 'dependabot') {
    if (item.data?.waits) {
      return 'place';
    }

    return item.data?.kind === 'cleared' && item.data.green ? 'merge' : 'start';
  }
  if (ALWAYS_STARTS.has(task)) {
    return 'start';
  }
  if (item.workspace) {
    return 'workspace';
  }
  if (STARTS[task]) {
    return 'start';
  }

  return item.number ? 'pr' : 'workspace';
}

/** The face's words (§2.2): what the person does on arrival, ending in "…" where the press does not make the write it names. */
function faceLabel(item, rule) {
  const task = item?.task;
  const drafts = item?.data?.drafts || [];

  if (item?.data?.discussion && ['review-findings', 'review-post', 'reply-drafts'].includes(task)) {
    return 'Read the discussion';
  }
  switch (task) {
  case 'review-findings':
    if (item.data?.empty) {
      return 'Finish the review';
    }

    // No count yet: no words (the card draws its face as a placeholder until the count is read).
    return Number(item.data?.pending) > 0 ? `Review ${ plural(Number(item.data.pending), 'finding', 'findings') }` : '';
  case 'review-post':
    return 'Finish the review';
  case 'review-response':
    return 'See the new commits';
  case 'review-look-again':
    return 'Look again';
  case 'review-asked':
  case 'review-unstarted':
    // Not known yet whether the person reviewed it: no words, and no start, until the PR is read.
    return item.data?.checking ? '' : 'Start the review';
  case 'reply-drafts':
    // The pull request view's count: its drafts not marked good ("3 to go"), then Send once every one is.
    if (!drafts.length) {
      return 'Review replies';
    }

    return draftsToGo(drafts) ? `Review ${ plural(draftsToGo(drafts), 'reply', 'replies') }` : `Send ${ plural(drafts.length, 'reply', 'replies') }…`;
  case 'changes-requested':
  case 'fix-feedback':
    return rule === 'start' ? 'Address the feedback' : 'Read the feedback';
  case 'pr-red':
    return rule === 'start' ? 'Fix checks with the agent' : 'See the failing checks';
  case 'conflicts':
    return rule === 'start' ? 'Resolve conflicts' : 'See the conflicts';
  case 'behind':
    return 'Update branch…';
  case 'merge':
    return mergeWay('merge').label;
  case 'draft-green':
    return 'Mark ready for review…';
  case 'rerequest':
    return 'Re-request review…';
  case 'needs-reviewers':
    return 'Request reviewers…';
  case 'thin':
    return rule === 'start' ? 'Describe it' : 'See the description';
  case 'draft-to-read':
    return 'Read the draft';
  case 'no-pr':
    return 'Read the change';
  case 'agent-plan':
    return 'Read the plan';
  case 'agent-question':
  case 'agent-permission':
    return 'Answer';
  case 'stalled':
    return 'Reply';
  case 'agent-stuck':
    return 'See what happened';
  case 'agent-report':
    return HANDS_OVER.test(plainLine(item.data?.said || '')) ? 'Review the agent\'s report' : 'View the agent\'s report';
  case 'discussion-done':
    return 'Read the discussion';
  case 'discussion-question':
    return 'Answer the agent\'s question';
  case 'issue-not-started':
  case 'issue-in-progress':
    return 'Start fix';
  case 'docs-not-started':
    return rule === 'start' ? 'Start doc' : 'Open the issue';
  case 'jira-bug':
  case 'jira-urgent':
    return item.data?.step || 'Triage';
  case 'dependabot':
    if (rule === 'place') {
      return 'Open on GitHub';
    }
    if (rule !== 'start') {
      return mergeWay('bot-merge').label;
    }
    if (item.data?.kind === 'advisory') {
      return 'Start fix';
    }

    return item.data?.review ? 'Review again' : 'Review the bump';
  case 'pick-up':
    return 'Pick one';
  case 'workspace-merged':
    return 'Delete workspace…';
  case 'docs-in-progress':
    return 'See the docs PR';
  default:
    return 'Open it';
  }
}

/** What a start runs (home/next-up-run.ts startNextUp), by task: a Dependabot card's is its kind's. */
function startOf(item) {
  if (item?.task === 'dependabot') {
    return item.data?.kind === 'advisory' ? 'alert-fix' : 'bot-review';
  }

  return STARTS[item?.task] || 'review';
}

/**
 * Whether a card offers Open workspace (open-workspace-brief spec v1): one with a workspace, whatever its face does
 * (review round 1: always there), or one about something a workspace can be made for the way a start would make it
 * (home/next-up-run.ts workspacePlanOf): a pull request or an issue in a repository, or an issue's docs where its docs
 * repository is known. Not a drawer conversation, the pick-up pool, a Jira bug (which carries no repository) or an
 * advisory (which is about neither). A Dependabot bump's is opened, never made: the agent's review makes it.
 */
function openWorkspaceOffered(item, rule) {
  if (item?.workspace) {
    return true;
  }
  if (item?.task === 'dependabot') {
    return false;
  }
  if (rule === 'drawer' || item?.task === 'pick-up' || !item?.repo || !(Number(item?.number) > 0)) {
    return false;
  }

  return item.task !== 'docs-not-started' || !!item.data?.docsRepo;
}

/**
 * A row's actions, `{ primary, menu, groups }` (nextup-workspace-modal.md §2). The primary is the split button's
 * face: `{ id, label, rule, link, starts?, pr?, external?, url? }`, `rule` as faceRuleOf says, `link` where it
 * lands (workspaceLinkOf). The menu is its caret, in groups, each row carrying its `group`:
 * - `workspace`: "Open workspace", first on every card about an issue or a pull request (open-workspace-brief spec
 *   v1), a Dependabot bump's once it has one: its workspace in the modal where the badge lands (`workspace`), also where the face
 *   opens it too, or, with none, made first with no agent (`makes`, said in its second line);
 * - `look`: "Look first", only on a card whose face starts an agent, has no workspace and has a pull request to look
 *   at first; nothing starts. Its workspace, when it has one, is Open workspace's. Issues and Jira bugs have none:
 *   Open on GitHub is that;
 * - `later`: Snooze, then Done, the same on every card, a conversation's too (the person, 2026-11-27);
 * - `leave`: GitHub or Jira in a new tab, and last, labeled as such, the only way to leave My Work: "Go to the
 *   workspace page", with the face's link; for a drawer conversation, "Open in the agent drawer".
 * `groups` is the same rows by group, the empty ones left out, for the dividers between them. No facts, no Look
 * closer (the face is that press), no secondary and no reading row: those were in-card resolution.
 */
export function nextUpRowActions(item, now = new Date()) {
  const rule = faceRuleOf(item);
  const link = workspaceLinkOf(item);
  // A docs card not started is about an issue, whatever its number: it has no pull request to look at.
  const pr = item?.number && item?.repo && !/^(issue|docs):/.test(String(item.subject || '')) ? { repo: item.repo, number: Number(item.number) } : null;
  const primary = {
    // A docs card that cannot start opens its issue (action-registry.mjs open-issue), not the pool's "Pick one".
    id: item?.task === 'docs-not-started' && rule === 'place' ? 'open-issue' : item?.task === 'dependabot' && rule === 'place' ? 'open-github' : {
      workspace: 'open', 'machine-workspace': 'open-machine-workspace', start: startOf(item), pr: 'open-pr', drawer: 'open-drawer', place: 'open-url', delete: 'delete-workspace', merge: item?.task === 'dependabot' ? 'bot-merge' : 'merge',
    }[rule],
    label: faceLabel(item, rule),
    rule,
    link,
    ...(rule === 'start' ? { starts: true } : {}),
    ...(rule === 'pr' ? { pr } : {}),
    ...(rule === 'place' ? { external: true, url: item.url } : {}),
    // Opening a report is viewing it: the press writes the conversation's read mark (conversation-reads.ts).
    ...(item?.task === 'agent-report' ? { views: true } : {}),
    // Whether the person reviewed it is not read yet: the face starts nothing until it is.
    ...(item?.data?.checking ? { disabled: true } : {}),
  };
  const openWorkspace = openWorkspaceOffered(item, rule);
  const lookFirst = rule === 'start' && !item.workspace && pr && !/^(issue|bug|alert):/.test(String(item.subject || ''));
  const groups = [
    (openWorkspace ? [{
      id: 'open-workspace', label: 'Open workspace', ...(item.workspace ? { workspace: item.workspace, description: String(item.workspace).replace(/^lte-/, '') } : { makes: true, description: 'None yet: makes one, starts no agent' }),
    }] : []).map((row) => ({ ...row, group: 'workspace' })),
    (lookFirst ? [{ id: 'look-first', label: 'Look first', pr }] : []).map((row) => ({ ...row, group: 'look' })),
    [
      ...snoozeChoices(item, now),
      { id: 'done', label: 'Done' },
    ].map((row) => ({ ...row, group: 'later' })),
    [
      // Not when the face is the same link. A docs card that starts its docs keeps its issue here, in its own words.
      ...(item.url && rule !== 'place' ? [{ id: 'url', label: item.task === 'docs-not-started' ? 'Open the issue' : item.origin === 'bug' ? 'Open in Jira' : 'Open on GitHub', external: true }] : []),
      ...(item.workspace ? [{
        id: 'go-workspace', label: 'Go to the workspace page', leaves: true, link,
      }] : []),
      // A drawer conversation's equivalent: the drawer, at it. A machine chat's is its face, so it has none here.
      ...(!item.workspace && item.conversation && rule !== 'machine-workspace' ? [{ id: 'open-drawer', label: 'Open in the agent drawer' }] : []),
    ].map((row) => ({ ...row, group: 'leave' })),
  ].filter((rows) => rows.length);

  return { primary, menu: groups.flat(), groups };
}

/** Where a step of the person's own pull request is done in its view (`focus`, workspace-link.mjs). */
const STEP_AT = {
  'go-replies': 'first:draft', 'send-replies': 'send', 'send-rerequest': 'send', 'rerequest-only': 'reviewers', 'see-checks': 'tab:checks', 'read-feedback': 'first:needs-you', rerequest: 'reviewers', 'request-reviewers': 'reviewers',
  // Somebody else's (review-next.mjs), where the findings and the drafts are gone through, posted and sent.
  'go-findings': 'first:finding', 'read-replies': 'first:needs-you', 'look-again': 'filter:since-review', 'post-findings': 'post', 'post:requestChanges': 'post', 'post:shipWithComments': 'post', 'post:postComments': 'post', 'post-all-comments': 'post', 'add-summary': 'add-summary', 'ship-without': 'ship-without',
};
/** The cards whose face is a step of somebody else's pull request, which is pressed as theirs is. */
const STEP_CARDS = { 'start-review': 'review-asked', 'new-commits': 'review-response' };

/**
 * The press of one step of a card's pull request (own-next.mjs and review-next.mjs `rows`), in the shape of a face (nextUpRowActions
 * `primary`): merged, marked ready or run again from the card, started with the agent, done on GitHub in a new tab, or gone to in the
 * pull request's view, in its workspace when it has one.
 */
export function stepPress(item, row) {
  // `step` is review-next.mjs's own name, where the row carries the action's.
  const id = row.step || row.id;

  if (STEP_CARDS[id]) {
    return { ...nextUpRowActions({ ...item, task: STEP_CARDS[id], data: { ...item.data, checking: false } }).primary, id: row.id, label: row.label };
  }
  const press = (rule, extra = {}) => ({ id: row.id, label: row.step ? reviewGoesTo({ ...row, id }) : goesTo(row), rule, link: workspaceLinkOf(item), ...extra });
  const pages = { 'merge-github': '', 'update-branch': '', 'conflicts-github': '/conflicts' };

  if (mergeWay(id)) {
    return press('merge');
  }
  if (id in pages) {
    return press('place', { external: true, url: `${ item.url }${ pages[id] }` });
  }
  if (id === 'rerun-ci') {
    return press('rerun');
  }
  if (id === 'mark-ready') {
    return press('ready');
  }
  if (id === 'bot-forget') {
    return press('forget');
  }
  if (!STEP_AT[id]) {
    return press('start', { starts: true });
  }

  return press(item.workspace ? 'workspace' : 'pr', { link: { open: 'pr', focus: STEP_AT[id] }, ...(item.workspace ? {} : { pr: { repo: item.repo, number: Number(item.number) } }) });
}

/** Where the pull request view opens, by the face's link (`focus`), in the words a screen reader says after "opens the pull request". */
const FACE_PR_AT = {
  'commits:since-review': 'at its new commits',
  'filter:since-review':  'at what was said since your review',
  'first:draft':          'at your first unsent reply',
  send:                   'at Send',
  'first:needs-you':      'at the first comment that needs you',
  'tab:checks':           'at its checks',
  merge:                  'at its merge box',
  ready:                  'at Mark ready',
  reviewers:              'at its reviewers',
  description:            'at its description',
};

/** Where a workspace opens, by the face's link (`open`), likewise. */
const FACE_WORKSPACE_AT = {
  conversation:           'at the conversation',
  'section:since-review': 'at the new commits',
  pr:                     'at the pull request',
  review:                 'at the change',
};

/** Where a workspace opens when its face's link is the pull request view at its findings (`focus`), likewise. */
const FACE_WORKSPACE_PR_AT = {
  'first:finding': 'at the first finding to go',
  post:            'at the post button',
};

/**
 * What a press of a card's face does, as a clause for a screen reader ("opens the pull request at its new commits"):
 * read from the face itself (nextUpRowActions' primary, or Next up's own "Open it" once a start ran), so the words
 * cannot say one thing while the press does another. The fresh-install loop's P2: every "New commits since your
 * review" card said it made a workspace and started the agent, while its face opened the pull request. '' for a face
 * that does nothing yet (its count or its review state not read).
 */
export function faceDoes(item, primary = nextUpRowActions(item).primary) {
  if (!primary || primary.disabled) {
    return '';
  }
  if (primary.id === 'open-started') {
    return 'opens its workspace at the conversation it started';
  }
  const at = (table, key) => (table[key] ? ` ${ table[key] }` : '');

  switch (primary.rule) {
  case 'start':
    return item?.workspace ? 'starts your agent in its workspace' : 'makes a workspace and starts your agent on it';
  case 'pr':
    return `opens the pull request${ at(FACE_PR_AT, primary.link?.focus) }`;
  case 'workspace':
    if (String(primary.link?.focus || '').startsWith('discussion:')) {
      return 'opens its workspace at the discussion, in the pull request';
    }

    return `opens its workspace${ primary.link?.open === 'pr' && FACE_WORKSPACE_PR_AT[primary.link.focus] ? ` ${ FACE_WORKSPACE_PR_AT[primary.link.focus] }` : at(FACE_WORKSPACE_AT, primary.link?.open) }`;
  case 'drawer':
    return 'opens its conversation in the agent drawer';
  case 'machine-workspace':
    return 'opens its machine workspace at the conversation';
  case 'place':
    return 'opens GitHub in a new tab';
  case 'merge':
    return mergeWay(primary.id)?.bot ? 'asks, then approves and merges it on GitHub' : 'asks, then merges it on GitHub';
  case 'rerun':
    return 'runs its failed checks again on GitHub';
  case 'ready':
    return 'takes it out of draft on GitHub, which tells its reviewers';
  case 'forget':
    return 'forgets the agent\'s review of it';
  case 'delete':
    return 'checks its workspace for work GitHub does not have, then asks before deleting it';
  default:
    return '';
  }
}
