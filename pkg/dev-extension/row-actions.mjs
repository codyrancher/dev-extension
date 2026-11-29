/**
 * My Work's rows: which rows a list shows, in what order, and the one button each row offers with the
 * rest behind its caret. Pure, so tests/row-actions.test.mjs pins every state.
 *
 * One primary action per row, chosen from the row's state, and never a disabled one: a row whose
 * usual action cannot run now (Merge on a red pull request) offers the next thing that can. The caret
 * holds everything else that applies. "Start a workspace without an agent" is one of those, said in
 * words, rather than a second button beside the one that starts an agent.
 */
import { actionApplies } from './action-applies.mjs';
import { queueFacts } from './stage-facts.mjs';

/**
 * Every action a row can offer. `starts` marks the ones that start work (a workspace, an agent), which
 * ask the setup gate first for what they `need`; `confirm` asks before anything is sent.
 */
export const ACTIONS = {
  review:            { label: 'Start the review', icon: 'icon-show', starts: true, needs: ['github', 'agent'] },
  'go-findings':     { label: 'Go through findings', icon: 'icon-comment' },
  'open-review':     { label: 'Open review', icon: 'icon-folder' },
  'open-workspace':  { label: 'Open workspace', icon: 'icon-folder' },
  'open-checks':     { label: 'See the failing checks', icon: 'icon-error' },
  'start-workspace': { label: 'Start a workspace without an agent', icon: 'icon-folder', starts: true, needs: ['github'] },
  rerun:             { label: 'Rerun failed jobs', icon: 'icon-refresh', needs: ['github'] },
  'fix-ci':          { label: 'Fix CI', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  merge:             { label: 'Merge', icon: 'icon-checkmark', confirm: true, needs: ['github'] },
  'mark-ready':      { label: 'Mark ready for review', icon: 'icon-checkmark', confirm: true, needs: ['github'] },
  // ── Next up's (2026-11-27): the starts and the decisions its rows add ──
  'address-feedback':  { label: 'Address feedback', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  'review-again':      { label: 'See the new commits', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  'create-pr':         { label: 'Create the PR', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  'resolve-conflicts': { label: 'Resolve conflicts', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  describe:            { label: 'Describe it', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  'update-branch':     { label: 'Update branch', icon: 'icon-refresh', confirm: true, needs: ['github'] },
  rerequest:           { label: 'Re-request review', icon: 'icon-refresh', confirm: true, needs: ['github'] },
  'send-replies':      { label: 'Send replies', icon: 'icon-comment', confirm: true, needs: ['github'] },
  'request-reviewers': { label: 'Request reviewers', icon: 'icon-user', confirm: true, needs: ['github'] },
  // ── end of Next up's ──
  'open-github':     { label: 'Open on GitHub', icon: 'icon-external-link' },
  'copy-link':       { label: 'Copy link', icon: 'icon-copy' },
  fix:               { label: 'Start fix', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  unfollow:          { label: 'Unfollow', icon: 'icon-close' },
  'alert-fix':       { label: 'Start fix', icon: 'icon-ai', starts: true, needs: ['github', 'agent'] },
  'open-advisory':   { label: 'Open advisory', icon: 'icon-external-link' },
  'bot-merge':       { label: 'Approve & merge', icon: 'icon-checkmark', confirm: true, needs: ['github'] },
  'bot-review':      { label: 'Review', icon: 'icon-show', starts: true, needs: ['github', 'agent'] },
  'bot-forget':      { label: 'Forget review', icon: 'icon-close' },
  'jira-triage':     { label: 'Triage', icon: 'icon-ai', starts: true, needs: ['jira', 'agent'] },
  'open-jira':       { label: 'Open in Jira', icon: 'icon-external-link' },
  'alert-workspace': { label: 'Open workspace', icon: 'icon-folder' },
  url:               { label: 'Open', icon: 'icon-external-link' },
  snooze:            { label: 'Snooze 1 day', icon: 'icon-pause' },
  done:              { label: 'Done', icon: 'icon-checkmark' },
};

/** What the gate is asked for before an action runs, or [] when the action starts nothing. */
export function needsOf(id) {
  return ACTIONS[id]?.starts || ACTIONS[id]?.needs ? [...(ACTIONS[id].needs || [])] : [];
}

const act = (id, extra = {}) => ({ id, label: ACTIONS[id]?.label || id, icon: ACTIONS[id]?.icon || '', ...extra });

/** Whether CI has nothing red and nothing still running. */
export function ciGreen(checks) {
  return !!checks && !checks.failing && !checks.pending;
}

/**
 * A row's actions, `{ primary, menu }`: the one to press, then the rest. `shown` is the list of action
 * ids the widget offers (Configure's "Actions offered"); an action not in it is never offered, except
 * the kind's last resort, which always is.
 *
 * `ctx`: `workspace` (the row's workspace's name, or ''), `findings` (its review agent left findings),
 * `review` (a Dependabot review: `{ verdict }`), `triage` (the Jira step's label), `followed`.
 */
export function rowActions(kind, row, ctx = {}, shown = null) {
  const offer = (id) => !shown || shown.includes(id);
  // A pull request's actions only when they make sense now, by the rule the workspace and the pull request view use
  // (action-applies.mjs): no Mark ready on a red or running draft, no rerun on a green one.
  const can = (id) => actionApplies(id, queueFacts(row));
  const ws = ctx.workspace || '';
  let chain = [];
  let rest = [];

  if (kind === 'review') {
    chain = [
      ws && ctx.findings && act('go-findings', { view: { open: 'section:findings' } }),
      ws && act('open-review', { view: { open: 'pr' } }),
      offer('review') && can('review') && act('review'),
    ];
    rest = [
      !ws && offer('start-workspace') && act('start-workspace'),
      row.runs?.length && can('rerun') && offer('rerun') && act('rerun'),
      act('open-github'),
      offer('copy-link') && act('copy-link'),
    ];
  } else if (kind === 'mine') {
    const failing = can('fix-ci');

    chain = [
      failing && offer('fix-ci') && act('fix-ci'),
      can('merge') && offer('merge') && act('merge'),
      ws && offer('open-workspace') && act('open-workspace'),
    ];
    rest = [
      failing && ws && act('open-checks', { view: { open: 'pr', focus: 'tab:checks' } }),
      row.runs?.length && can('rerun') && offer('rerun') && act('rerun'),
      can('mark-ready') && offer('mark-ready') && act('mark-ready'),
      !ws && offer('start-workspace') && act('start-workspace'),
      ws && offer('open-workspace') && act('open-workspace'),
      act('open-github'),
      offer('copy-link') && act('copy-link'),
    ];
  } else if (kind === 'issue') {
    chain = [
      ws && offer('open-workspace') && act('open-workspace'),
      offer('fix') && act('fix'),
    ];
    rest = [
      ws && offer('fix') && act('fix'),
      !ws && offer('start-workspace') && act('start-workspace'),
      (row.followed || ctx.followed) && offer('unfollow') && act('unfollow'),
      act('open-github'),
      offer('copy-link') && act('copy-link'),
    ];
  } else if (kind === 'advisory') {
    chain = [ws && act('alert-workspace'), act('alert-fix')];
    rest = [ws && act('alert-fix'), row.url && act('open-advisory')];
  } else if (kind === 'bot') {
    const review = ctx.review || null;

    chain = [
      review?.verdict === 'merge' && ciGreen(row.ci) && act('bot-merge'),
      act('bot-review', { label: review ? 'Review again' : 'Review' }),
    ];
    rest = [
      act('bot-review', { label: review ? 'Review again' : 'Review' }),
      review && act('bot-forget', { label: `Forget review for #${ row.number }` }),
      act('open-github'),
    ];
  } else if (kind === 'jira') {
    chain = [ctx.triage && act('jira-triage', { label: ctx.triage }), act('open-jira')];
    rest = [act('open-jira')];
  }

  // The last resort: every row can at least be opened where it lives.
  const fallback = kind === 'jira' ? act('open-jira') : act('open-github');
  const primary = chain.find(Boolean) || fallback;
  const menu = [];

  for (const one of [primary, ...rest]) {
    if (one && !menu.some((m) => m.id === one.id && m.label === one.label)) {
      menu.push(one);
    }
  }

  return { primary, menu: menu.slice(1) };
}

// ── Lists ───────────────────────────────────────────────────────────────────────────────────────────

const lower = (text) => String(text || '').trim().toLowerCase();

/** Rows in the repositories a widget is told to show: `repos` an allow-list (empty is all), `without` out. */
export function inRepos(rows, repos = [], without = []) {
  const only = new Set((repos || []).map(lower).filter(Boolean));
  const not = new Set((without || []).map(lower).filter(Boolean));

  return (rows || []).filter((row) => (!only.size || only.has(lower(row.repo))) && !not.has(lower(row.repo)));
}

const time = (when) => Date.parse(when || '') || 0;

/**
 * A pull request waiting on you, as how much it is on your desk.
 *
 * 1. Approved sinks: it is off your desk whatever else is true.
 * 2. On your desk first: asked for by name (a review request, or assigned), changed since you reviewed,
 *    or never reviewed, ahead of one you reviewed and are only waiting on.
 * 3. Asked by name beats the rest, then changed since your review.
 * 4. Green before red: reviewing a branch that does not build gets asked for again.
 * 5. Most recently active first, then oldest opened, so nothing waits for ever.
 */
export function sortReviewing(rows) {
  const changedSince = (pr) => !!pr.reviewedAt && time(pr.pushedAt || pr.updatedAt) > time(pr.reviewedAt);
  const asked = (pr) => !!(pr.reviewRequested || pr.assigned);
  const onDesk = (pr) => !pr.approved && (asked(pr) || changedSince(pr) || !pr.reviewedAt);
  const recency = (pr) => time(pr.updatedAt || pr.createdAt);

  return [...(rows || [])].sort((a, b) => (
    Number(!!a.approved) - Number(!!b.approved) ||
    Number(onDesk(b)) - Number(onDesk(a)) ||
    Number(asked(b)) - Number(asked(a)) ||
    Number(changedSince(b)) - Number(changedSince(a)) ||
    Number(!!a.checks?.failing) - Number(!!b.checks?.failing) ||
    recency(b) - recency(a) ||
    time(a.createdAt) - time(b.createdAt)
  ));
}

/** Your own, most urgent first: red, then not yet approved, then drafts, then recently touched. */
export function sortMine(rows) {
  const recency = (pr) => time(pr.updatedAt || pr.createdAt);

  return [...(rows || [])].sort((a, b) => (
    Number(!!b.checks?.failing) - Number(!!a.checks?.failing) ||
    Number(!!a.approved) - Number(!!b.approved) ||
    Number(!!a.draft) - Number(!!b.draft) ||
    recency(b) - recency(a)
  ));
}

/**
 * The pull requests waiting on the person: the ones they are asked to review or reviewed, and the ones
 * assigned to them, each once, marked `assigned` where it is.
 */
export function waitingOnMe(work) {
  const assigned = new Map((work?.assignedPrs || []).map((pr) => [pr.key, pr]));
  const rows = (work?.reviewing || []).map((pr) => (assigned.has(pr.key) ? { ...pr, assigned: true } : pr));
  const listed = new Set(rows.map((pr) => pr.key));

  return [...rows, ...[...assigned.values()].filter((pr) => !listed.has(pr.key))];
}

/**
 * The rows a pull request widget shows, before paging: its source, narrowed by its config, in its
 * order. `work` is the queue's sections (`reviewing`, `mine`).
 */
export function prRows(work, config = {}) {
  const mine = config.source === 'mine';
  let rows = mine ? [...(work?.mine || [])] : waitingOnMe(work);

  if (!mine && Array.isArray(config.include)) {
    const include = new Set(config.include);

    rows = rows.filter((pr) => (include.has('requested') && pr.reviewRequested) ||
      (include.has('assigned') && pr.assigned) ||
      (include.has('reviewed') && !pr.reviewRequested && !pr.assigned));
  }
  if (config.hideDrafts) {
    rows = rows.filter((pr) => !pr.draft);
  }
  if (config.hideApproved) {
    rows = rows.filter((pr) => !pr.approved);
  }
  rows = inRepos(rows, config.repos, config.without);

  if (config.sort === 'updated') {
    return rows.sort((a, b) => time(b.updatedAt) - time(a.updatedAt));
  }
  if (config.sort === 'oldest') {
    return rows.sort((a, b) => time(a.createdAt) - time(b.createdAt));
  }

  return mine ? sortMine(rows) : sortReviewing(rows);
}

/** A board status's place: in progress before review before ready before backlog, as boards read. */
function boardRank(issue) {
  const name = lower(issue.projectStatus?.name);
  const order = ['working', 'in progress', 'review', 'in review', 'to test', 'ready', 'to do', 'todo', 'backlog', 'triage'];
  const at = order.findIndex((one) => name.includes(one));

  return name ? (at < 0 ? order.length : at) : order.length + 1;
}

/**
 * The rows an issue widget shows: assigned, followed, both, or the unassigned pool, narrowed by board
 * status and milestone. A followed issue that is also assigned is listed once, as assigned.
 */
export function issueRows(work, followed = [], config = {}) {
  const assigned = work?.issues || [];
  const keys = new Set(assigned.map((issue) => issue.key));
  const extra = (followed || []).filter((issue) => !keys.has(issue.key)).map((issue) => ({ ...issue, followed: true }));
  let rows;

  if (config.source === 'unassigned') {
    rows = [...(work?.unassigned || [])];
  } else if (config.source === 'assigned') {
    rows = [...assigned];
  } else if (config.source === 'followed') {
    rows = [...assigned.filter((issue) => (followed || []).some((one) => one.key === issue.key)).map((issue) => ({ ...issue, followed: true })), ...extra];
  } else {
    rows = [...assigned, ...extra];
  }
  if (config.status) {
    rows = rows.filter((issue) => lower(issue.projectStatus?.name) === lower(config.status));
  }
  if (config.milestone) {
    rows = rows.filter((issue) => lower(issue.milestone) === lower(config.milestone));
  }

  return rows.sort((a, b) => boardRank(a) - boardRank(b) || time(b.createdAt) - time(a.createdAt));
}

/** GitHub's severities, most severe first: a string sort put "low" above "medium". */
export const SEVERITIES = ['critical', 'high', 'medium', 'low'];

const severityAt = (severity) => {
  const at = SEVERITIES.indexOf(lower(severity));

  return at < 0 ? SEVERITIES.length : at;
};

/** Advisories most severe first, down to `minSeverity`, a patch available before none. */
export function alertRows(groups, minSeverity = 'low') {
  const floor = severityAt(minSeverity);

  return [...(groups || [])]
    .filter((group) => severityAt(group.severity) <= floor)
    .sort((a, b) => severityAt(a.severity) - severityAt(b.severity) || Number(!!b.patchedVersion) - Number(!!a.patchedVersion) || String(a.title || '').localeCompare(String(b.title || '')));
}

// ── Next up ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Next up's button for each rule of the queue (priority.ts RULES), taken from the first action of the
 * Focus card that owns the rule (cards/*.js) where that action is one of the six this page can run:
 * review, fix, open workspace, merge, fix CI and open a link. A card whose first action is something
 * else (an agent prompt, a review pass) opens the workspace the work is in, or its link.
 */
export const NEXT_UP = {
  'agent-question':    { verb: 'open-workspace', label: 'Answer the agent', view: { open: 'conversation', focus: 'asking' } },
  'agent-stopped':     { verb: 'open-workspace', label: 'See what it did', view: { open: 'conversation', focus: 'stopped' } },
  'review-findings':   { verb: 'open-workspace', label: 'Go through findings', view: { open: 'section:findings' } },
  'fix-feedback':      { verb: 'address-feedback', label: 'Address feedback', view: { open: 'pr', focus: 'filter:unresolved' } },
  'review-response':   { verb: 'open-workspace', label: 'See the new commits', view: { open: 'section:since-review' } },
  'fix-draft':         { verb: 'open-workspace', label: 'Read the draft', view: { open: 'pr' } },
  'mine-approved':     { verb: 'merge', label: 'Merge it' },
  'bot-cleared':       { verb: 'merge', label: 'Merge it' },
  'mine-red':          { verb: 'fix-ci', label: 'Fix CI', checks: true },
  'mine-unasked':      { verb: 'url', label: 'Open it on GitHub' },
  'mine-thin':         { verb: 'url', label: 'Open it on GitHub' },
  'fix-no-pr':         { verb: 'open-workspace', label: 'Open the workspace' },
  'pick-up':           { verb: 'url', label: 'Open the search on GitHub' },
  'reviewing-pushed':  { verb: 'review', label: 'Start the review' },
  'reviewing-asked':   { verb: 'review', label: 'Start the review' },
  'review-agent':      { verb: 'review', label: 'Start the review' },
  'reviewing-open':    { verb: 'review', label: 'Start the review' },
  'issue-started':     { verb: 'fix', label: 'Start the fix' },
  stalled:             { verb: 'open-workspace', label: 'See what happened', view: { open: 'conversation', focus: 'stopped' } },
  'bot-stopped':       { verb: 'open-workspace', label: 'Read why it stopped', view: { open: 'conversation', focus: 'stopped' } },
  'mine-draft-green':  { verb: 'open-workspace', label: 'Read the draft', view: { open: 'pr' } },
  'advisory-critical': { verb: 'fix', label: 'Take the patch' },
  'advisory-high':     { verb: 'fix', label: 'Take the patch' },
  'advisory-medium':   { verb: 'fix', label: 'Take the patch' },
  'advisory-low':      { verb: 'fix', label: 'Take the patch' },
  'bot-pile':          { verb: 'url', label: 'Open them on GitHub' },
  'bot-green':         { verb: 'url', label: 'Open the pull request' },
  'bot-red':           { verb: 'url', label: 'Open the pull request' },
  manual:              { verb: 'done', label: 'Done' },
};

/** The verbs Next up runs in phase 1, plus Done for a task somebody wrote themselves. */
export const NEXT_UP_VERBS = ['review', 'fix', 'open-workspace', 'merge', 'fix-ci', 'url', 'done', 'address-feedback'];

/**
 * What an item is about, from its link and its `what`: `{ repo, pr, issue, alert }`. A link names the
 * repository; `PR #n` and `Issue #n` name the number when there is no link.
 */
export function subjectOf(item) {
  const url = String(item?.url || '');
  const link = /github\.com\/([^/\s]+\/[^/\s#?]+)\/(pull|issues)\/(\d+)/.exec(url);
  const what = String(item?.what || '');
  const pr = link?.[2] === 'pull' ? Number(link[3]) : (/^PR #(\d+)/.exec(what) ? Number(/^PR #(\d+)/.exec(what)[1]) : 0);
  const issue = link?.[2] === 'issues' ? Number(link[3]) : (/^Issue #(\d+)/.exec(what) ? Number(/^Issue #(\d+)/.exec(what)[1]) : 0);
  const alert = String(item?.key || '').startsWith('alert:') ? String(item.key).slice('alert:'.length) : '';

  return { repo: link?.[1] || '', pr, issue, alert };
}

/**
 * A Next up item's actions. The rule's verb, when what it needs is there (a merge needs a pull request,
 * opening a workspace needs one), else the workspace, else the link, else Done. Snooze and Done are
 * always behind the caret, since they are what the deck offers on every card.
 */
export function nextUpActions(item) {
  const rule = NEXT_UP[item?.rule] || { verb: 'open-workspace', label: 'Open workspace' };
  const subject = subjectOf(item);
  const can = {
    review:           !!subject.pr,
    fix:              !!(subject.issue || subject.alert),
    'fix-ci':         !!subject.pr,
    merge:            !!subject.pr,
    'open-workspace': !!item?.workspace,
    url:              !!item?.url,
    done:             true,
  };
  // The rule's own button, landing in the dialog its work is in (workspace-link.mjs) when it has one.
  const primary = can[rule.verb]
    ? act(rule.verb === 'url' ? 'url' : rule.verb, { label: rule.label, ...(rule.view && item?.workspace ? { view: rule.view } : {}) })
    : (item?.workspace ? act('open-workspace') : (item?.url ? act('url') : act('done')));
  const checks = rule.checks && (item?.workspace
    ? act('open-checks', { view: { open: 'pr', focus: 'tab:checks' } })
    : (item?.url && act('url', { label: 'See the checks on GitHub', href: `${ item.url }/checks` })));
  const menu = [
    checks,
    item?.workspace && primary.id !== 'open-workspace' && act('open-workspace'),
    item?.url && primary.id !== 'url' && !(checks && checks.id === 'url') && act('url', { label: 'Open on GitHub' }),
    act('snooze'),
    primary.id !== 'done' && act('done'),
  ].filter(Boolean);

  return { primary, menu };
}

/**
 * Where a row's action goes on the workspace page: the route's query for its view (workspace-link.mjs),
 * or {} for the page itself.
 */
export function viewOf(action) {
  return action?.view?.open ? { open: action.view.open, ...(action.view.focus ? { focus: action.view.focus } : {}) } : {};
}

// ── What people type ────────────────────────────────────────────────────────────────────────────────

/**
 * An issue key from what was typed: `19152`, `#19152`, a GitHub link, or `owner/repo#19152`. A bare
 * number is in `defaultRepo`. Null when there is no number in it.
 */
export function parseIssueKey(text, defaultRepo) {
  const raw = String(text || '').trim();
  const url = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/.exec(raw);

  if (url) {
    return `${ url[1] }#${ Number(url[2]) }`;
  }
  const qualified = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(raw);

  if (qualified) {
    return `${ qualified[1] }#${ Number(qualified[2]) }`;
  }
  const bare = /^#?(\d+)$/.exec(raw);

  return bare && defaultRepo ? `${ defaultRepo }#${ Number(bare[1]) }` : null;
}

/** A pasted pull request or issue link: `{ kind: 'pr' | 'issue', repo, number }`, or null. */
export function parseWorkLink(text) {
  const found = /github\.com\/([^/\s]+\/[^/\s#?]+)\/(pull|issues)\/(\d+)/.exec(String(text || ''));

  return found ? { kind: found[2] === 'pull' ? 'pr' : 'issue', repo: found[1], number: Number(found[3]) } : null;
}

/**
 * "Start your first piece of work": the top review request and the top assigned issue, as one-press
 * offers, from what the lists would put first. Empty when the queue has neither.
 */
export function firstWork(work) {
  const review = sortReviewing(waitingOnMe(work).filter((pr) => pr.reviewRequested || pr.assigned))[0] || null;
  const issue = issueRows(work, [], { source: 'assigned' })[0] || null;

  return [
    review && { kind: 'review', row: review, label: `Review #${ review.number }: ${ review.title }` },
    issue && { kind: 'issue', row: issue, label: `Fix #${ issue.number }: ${ issue.title }` },
  ].filter(Boolean);
}
