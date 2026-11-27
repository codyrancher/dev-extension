/**
 * The pure halves of Next up's decision-source views (components/home/next-up/*.vue): what a stuck
 * agent's screen points at, the stage strip's line, the staged reviewer picker's rows, the pool, a
 * Jira bug's recommended step and an issue's linked pull requests. Here so tests/next-up-views.test.mjs
 * can reach them without a page.
 */
import { STAGE_LABELS } from '../../../stage-derive.mjs';

const lower = (text) => String(text || '').trim().toLowerCase();

/** A line that says what went wrong: what an errored pane is opened at. */
const TROUBLE = /error|fail|denied|quota|sign.?in|log.?in|unauthori[sz]ed|forbidden|exception|traceback|rate.?limit/i;

/** Where to open a pane's screen: the last line that names a problem, else the last line with anything on it, else -1. */
export function errorLineAt(lines = []) {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (TROUBLE.test(lines[i] || '')) {
      return i;
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (String(lines[i] || '').trim()) {
      return i;
    }
  }

  return -1;
}

/** A screen's text as UiCodeLines rows, with the line to open at marked, and where it is. */
export function screenRows(text = '') {
  const lines = String(text || '').replace(/\s+$/, '').split('\n');
  const at = errorLineAt(lines);

  return {
    at,
    rows: String(text || '').trim() ? lines.map((line, i) => ({
      kind: 'ctx', old: null, new: i + 1, text: line, marked: i === at,
    })) : [],
  };
}

/** What each stage waits on next, said as the next step: the strip's second half. */
export const STAGE_NEXT = {
  assess:            'the agent works out the fix',
  code:              'create the PR when the work is done',
  draft:             'read the draft and mark it ready',
  review:            'waiting on reviewers',
  feedback:          'address the feedback',
  approved:          'merge it',
  merged:            'nothing: it is merged',
  agent:             'start the review',
  findings:          'go through the findings and post the review',
  submitted:         'waiting on the author',
  response:          'review the new commits',
  'bug-new':         'review the report',
  'bug-triage':      'reproduce it',
  'bug-waiting':     'waiting on the reporter',
  'bug-prioritized': 'fix it',
  'bug-done':        'nothing: it is done',
};

/** The strip's line: "Code · create the PR when the work is done", with the status's own label when it says more. */
export function stageStrip(status) {
  if (!status?.stage) {
    return null;
  }
  const stage = status.stageLabel || STAGE_LABELS[status.stage] || status.stage;
  const label = String(status.label || '').trim();
  const next = STAGE_NEXT[status.stage] || '';

  return {
    stage,
    next,
    note: label && lower(label) !== lower(stage) ? label : '',
  };
}

/** "@a", "@a and @b", "@a, @b and @c". */
export function namesList(logins = []) {
  const at = logins.map((who) => `@${ who }`);

  return at.length < 2 ? (at[0] || '') : `${ at.slice(0, -1).join(', ') } and ${ at[at.length - 1] }`;
}

/** What the picker's toast says once they are asked. */
export function askedSentence(logins, number) {
  return `Asked ${ namesList(logins) } to review #${ number }`;
}

const isBotLogin = (who) => /\[bot\]$/i.test(who || '') || /^(dependabot|renovate|github-actions|codecov)$/i.test(who || '');

/** GitHub takes at most this many reviewers on a pull request. */
export const MAX_REVIEWERS = 15;

/**
 * The staged picker's rows, best first: who already knows the change (commented on the diff, on the
 * PR, reviewed it before), then who the person asked on their other open PRs (the ask-reviewers
 * card's sources), then who they ask most (topReviewers), then every collaborator by name. Each
 * person once, with the first reason that names them; the author, bots and anyone already asked or
 * already approving are left out of the choices and listed apart.
 */
export function reviewerChoices({
  detail = null, mine = [], number = 0, frequent = [], pool = [], author = '', asked = [], me = '',
} = {}) {
  const approved = (detail?.meta?.approvedBy || []).map(String);
  const writer = String(author || detail?.meta?.author || '');
  const taken = new Set([...asked, ...approved].map(lower));
  const named = (rows, why) => (rows || []).map((row) => ({ who: String(row?.author || ''), why, recommended: true }));
  const elsewhere = (mine || [])
    .filter((pr) => Number(pr?.number) !== Number(number) && (pr?.reviewers || []).length)
    .flatMap((pr) => (pr.reviewers || []).map((who) => ({ who: String(who || ''), why: `you asked them on #${ pr.number }`, recommended: true })));
  const often = (frequent || []).map((f) => ({ who: String(f?.who || ''), why: f?.count > 1 ? `asked on ${ f.count } PRs` : 'frequently asked', recommended: true }));
  const everyone = [...(pool || [])].map(String).sort((a, b) => a.localeCompare(b)).map((who) => ({ who, why: '', recommended: false }));
  const seen = new Set();
  const choices = [];

  for (const row of [...named(detail?.reviewComments, 'already commented on the diff'), ...named(detail?.discussion, 'already commented on it'), ...named(detail?.reviews, 'has reviewed it before'), ...elsewhere, ...often, ...everyone]) {
    const key = lower(row.who);

    if (!key || seen.has(key) || taken.has(key) || key === lower(writer) || key === lower(me) || isBotLogin(row.who)) {
      continue;
    }
    seen.add(key);
    choices.push(row);
  }

  return { choices, asked: [...asked], approved, room: Math.max(0, MAX_REVIEWERS - asked.length) };
}

/** The pool's rows for one repository, as the queue hands them over (newest first). */
export function poolRows(unassigned = [], repo = '') {
  return (unassigned || []).filter((issue) => issue?.number && (!repo || !issue.repo || lower(issue.repo) === lower(repo)));
}

/** The triage steps by the status they are taken from: jira-steps.mjs's TRIAGE_ACTIONS, read by id. */
export function recommendedStep(detail, proposal, actions = {}) {
  const status = String(detail?.status || proposal?.current?.status || '');
  const id = Object.keys(actions).find((key) => (actions[key]?.states || []).includes(status)) || '';
  const rec = proposal?.recommendation || null;
  const pending = !!rec && !rec.appliedAt && !rec.dismissedAt;

  return {
    id,
    label:    actions[id]?.label || '',
    status,
    pending,
    reason:   pending ? String(rec.reason || '') : '',
    comment:  pending ? String(rec.comment || '') : '',
    toStatus: pending ? String(rec.toStatus || '') : '',
    action:   pending ? String(rec.action || '') : '',
  };
}

/** The person's own open PRs that close this issue, from the queue's copy (each `mine` row names its issue). */
export function linkedPrs(mine = [], repo = '', number = 0) {
  return (mine || []).filter((pr) => Number(pr?.issue?.number) === Number(number) && (!repo || lower(pr.repo) === lower(repo)));
}

// ── An errored or stuck agent's fix (decision-sources.md §2.3) ──

/** A sign-in wall, in what the conversation says or its screen shows. */
const SIGNIN_WALL = /sign.?in|log.?in\b|\/login|\bauth|unauthori[sz]ed|\b401\b|(auth|token|session|credential)\S*\s+(has\s+)?(expired|invalid|revoked)|please (re)?authenticate|not (signed|logged) in/i;
/** A crash: the agent's process died or threw. */
const CRASH = /traceback|uncaught|unhandled|exception|panic|segmentation fault|\bkilled\b|exited with|exit code [1-9]|fatal|crashed/i;

/**
 * What stopped an agent, from its conversation (`notification`, `event`, `state`, `said`) and, once read,
 * its screen: `signin` (a sign-in wall), `crash` (it died: StopFailure, gone, or a crash on screen), or
 * `unknown`. A sign-in wall wins: restarting an agent that is signed out only stops it at the wall again.
 */
export function stuckCause({ notification = '', event = '', state = '', said = '' } = {}, screen = '') {
  if (SIGNIN_WALL.test(`${ notification }\n${ said }`) || SIGNIN_WALL.test(screen)) {
    return 'signin';
  }
  if (event === 'StopFailure' || state === 'gone' || CRASH.test(screen)) {
    return 'crash';
  }

  return 'unknown';
}

/**
 * The fix each cause offers, as the card's primary and the sheet's footer: `sign-in` opens the agent
 * step of the setup prompt (the same sign-in the setup page offers), `restart` starts the conversation's
 * pane again after a confirmation naming the agent, `terminal` opens the conversation's terminal (the
 * drawer's, or its workspace page's conversation window).
 */
export const STUCK_FIXES = {
  signin:  { id: 'sign-in', label: 'Sign in' },
  crash:   { id: 'restart', label: 'Restart the agent' },
  unknown: { id: 'terminal', label: 'Open the terminal' },
};

/** An item's fix: its conversation's words from `item.data`, and the screen once the sheet has read it. */
export function stuckFix(item, screen = '') {
  const data = item?.data || {};

  return STUCK_FIXES[stuckCause({
    notification: data.notification || '', event: data.event || '', state: data.state || '', said: data.said || '',
  }, screen)];
}
