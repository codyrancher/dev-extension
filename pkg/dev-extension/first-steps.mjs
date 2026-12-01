// First steps (onboarding P4, design section 1): the `setup` widget's state after GitHub connects, three rows that
// complete themselves and then leave. Pure, for node tests; FirstSteps.vue reads the sources and draws what this says.
//
// The record is one map in the person's preferences, `firstSteps` (prefs-patch.mjs), so a test can read and clear it
// as one object and it follows the person to every tab and device:
//   since    ISO time the list began. Made only when GitHub is connected by a person with no workspace (G-8): someone
//            who predates this release, or has any workspace, never gets one, and their My Work is unchanged.
//   fix      `{ repo, number, pr, at }` once Dev opened a pull request for them from a workspace.
//   review   `{ repo, number, at }` once a review of theirs was posted from a workspace.
//   ask      ISO time of their first message to the agent in the side panel.
//   hidden   ISO time they pressed Hide first steps. The agent brings the list back by deleting it.
//   closed   ISO time the list said "You're set up." for the visit in which the last row was done.
// A step is done because the thing happened, never because a button was pressed (G-3), and it stays done when its
// workspace is deleted, because it is the record that says so, not the workspace list (R8).
import { setupStageEstimate, SETUP_STAGE_USUAL } from './setup-stage.mjs';

/** The preference that holds the record. */
export const FIRST_STEPS_PREF = 'firstSteps';

/**
 * The agent review's estimate, in minutes (the setup's is setup-stage.mjs's measurement, shared with the stage). A
 * placeholder until a review has run on the mock repository with the public skills.
 */
export const FIRST_STEPS_MINUTES = { review: 6 };

/** The rows, in order (R1). */
export const FIRST_STEPS_ROWS = ['fix', 'review', 'ask'];

export const FIRST_STEPS_COPY = {
  heading:  'First steps',
  closing:  'You\'re set up. My Work shows what needs you next.',
  hide:     'Hide first steps',
  titles:   { fix: 'Fix your first issue', review: 'Review your first pull request', ask: 'Ask your agent' },
  sentences: {
    fix:    'Pick an issue. Workbench makes a workspace with a checkout, your agent fixes it, and you review the change before anything becomes a pull request.',
    review: 'Your agent reads the change and drafts findings. You keep, edit or delete each one, then post the review yourself.',
    ask:    'The agent in the side panel can see everything in Workbench. Ask it to create a workspace, change this page, or explain what something is.',
  },
  paste:     { fix: 'Paste an issue link', review: 'Paste a pull request link' },
  pasteFace: { fix: 'Start fix', review: 'Start the review' },
  empty:     'Paste the link first.',
};

function firstStepsObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** The record as stored, or null when there is none. */
export function firstStepsRecord(prefs) {
  const record = firstStepsObject(prefs?.[FIRST_STEPS_PREF]);

  return record && typeof record.since === 'string' && record.since ? record : null;
}

/**
 * Whether connecting GitHub now starts the list: no record yet, and no workspace of this person (G-8). `workspaces`
 * is null while unread, which never starts it.
 */
export function firstStepsShouldStart(prefs, workspaces) {
  return !firstStepsObject(prefs?.[FIRST_STEPS_PREF]) && Array.isArray(workspaces) && workspaces.length === 0;
}

/** The operation that starts the list (and that a test's reset writes to bring it back to "nothing started"). */
export function firstStepsStartOps(now = new Date()) {
  return [{ op: 'set', path: FIRST_STEPS_PREF, value: { since: new Date(now).toISOString() } }];
}

/** One mark on the record (`fix`, `review`, `ask`, `hidden`, `closed`). */
export function firstStepsMarkOps(key, value) {
  return [{ op: 'set', path: `${ FIRST_STEPS_PREF }.${ key }`, value }];
}

function firstStepsMinutes(n) {
  return n <= 1 ? 'about 1 min' : `about ${ n } min`;
}

function firstStepsAgo(at, now) {
  const ms = Number(now) - Date.parse(at || '');

  if (!Number.isFinite(ms)) {
    return '';
  }
  const min = Math.max(0, Math.round(ms / 60_000));

  return min < 1 ? 'started just now' : (min < 60 ? `started ${ min } min ago` : `started ${ Math.round(min / 60) } h ago`);
}

/** The newest workspace of `kind` made since the list began, with its status: the one a row follows. */
export function firstStepsWorkspace(kind, { workspaces = [], statuses = {}, since = '' } = {}) {
  const from = Date.parse(since || '') || 0;
  const list = (workspaces || [])
    .filter((w) => w && (w.identity?.kind === kind || statuses[w.name]?.kind === kind))
    .filter((w) => !from || !w.createdAt || Date.parse(w.createdAt) >= from - 60_000)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  return list[0] ? { workspace: list[0], status: statuses[list[0].name] || null } : null;
}

/**
 * What the record should gain from what is true now: the marks a page writes when it sees the thing happen. A pull
 * request on a fix workspace made since the list began, whose checkout has a commit made in it (`committed`), is the first
 * fix: a pull request alone was there before the workspace when the issue already had one, and the step said Done while
 * the agent had stopped on an error with nothing written (the fresh-install test, W1). A review of the person's on a
 * review workspace is the first review. Each is written once.
 */
export function firstStepsObserved(record, { workspaces = [], statuses = {}, now = new Date() } = {}) {
  if (!record) {
    return [];
  }
  const ops = [];
  const at = new Date(now).toISOString();
  const fix = firstStepsWorkspace('fix', { workspaces, statuses, since: record.since });
  const review = firstStepsWorkspace('review', { workspaces, statuses, since: record.since });

  if (!record.fix && fix?.status?.pr && fix.status.committed === true) {
    ops.push(...firstStepsMarkOps('fix', {
      repo: fix.workspace.repo || '', number: Number(fix.workspace.identity?.issue || 0), pr: Number(fix.status.pr), at,
    }));
  }
  if (!record.review && review?.status && (review.status.reviewed || ['submitted', 'response', 'approved', 'merged'].includes(review.status.stage))) {
    ops.push(...firstStepsMarkOps('review', { repo: review.workspace.repo || '', number: Number(review.status.pr || review.workspace.identity?.pr || 0), at }));
  }

  return ops;
}

function firstStepsItem(row) {
  return row ? {
    repo: row.repo || '', number: Number(row.number) || 0, title: row.title || '', url: row.url || (row.repo && row.number ? `https://github.com/${ row.repo }/${ /pull/.test(row.url || '') ? 'pull' : 'issues' }/${ row.number }` : ''),
  } : null;
}

function firstStepsDoneLink(repo, n, kind) {
  return repo && n ? `https://github.com/${ repo }/pull/${ n }${ kind === 'review' ? '#pullrequestreview' : '' }` : '';
}

/** The in-flight state of a row from its workspace: `setup`, `working`, `question`, `ready`, `stopped`, `failed`, or '' (none). */
export function firstStepsFlight(kind, found) {
  if (!found) {
    return '';
  }
  const { workspace, status } = found;

  if (['failed', 'error'].includes(workspace.state)) {
    return 'failed';
  }
  if (!status || workspace.state === 'creating' || workspace.state === 'pending') {
    return 'setup';
  }
  if (status.agent === 'input') {
    return 'question';
  }
  if (status.agent === 'working') {
    return 'working';
  }
  if (kind === 'review') {
    return status.stage === 'findings' ? 'ready' : 'working';
  }

  // A fix whose agent stopped with a change and no pull request yet: the change is the person's to read (F7). Stopped
  // while still assessing, it made no change (R29), which Next up calls stalled; and so is one that stopped with no
  // commit of its own beside a pull request that was already open (W1), when dev-api says so (`committed`).
  const stopped = ['idle', 'finished'].includes(status.agent);

  if (stopped && status.stage === 'code') {
    return 'ready';
  }

  return stopped && (status.stage === 'assess' || status.committed === false) ? 'stopped' : 'working';
}

/**
 * The list as it is drawn: null when it is not drawn at all; `{ closing: true }` for the one line after the last
 * row is done (for the visit in which that happened); else `{ done, total, rows, primary }`.
 *
 *   record       the stored record (firstStepsRecord), or null
 *   offers       `{ issue, review }`: the top assigned issue and the top review request (row-actions firstWork)
 *   workspaces   home.workspaces; statuses: name -> workspace status
 *   findings     how many findings the review workspace has, when known
 *   defaultRepo  where Browse looks, named by its caret row
 *   closedHere   the list closed during this visit: draw the closing line rather than nothing
 *   seen         rows whose ready state was opened this visit: they stop pulsing
 */
export function firstStepsView({
  record = null, offers = {}, workspaces = [], statuses = {}, findings = null, defaultRepo = '', now = Date.now(), closedHere = false, seen = {},
} = {}) {
  if (!record || record.hidden) {
    return null;
  }
  const doneOf = { fix: !!record.fix, review: !!record.review, ask: !!record.ask };
  const done = FIRST_STEPS_ROWS.filter((id) => doneOf[id]).length;

  if (done === FIRST_STEPS_ROWS.length) {
    return record.closed && !closedHere ? null : { closing: true, text: FIRST_STEPS_COPY.closing };
  }
  const rows = [
    firstStepsFixRow(record, { offers, workspaces, statuses, defaultRepo, now, seen }),
    firstStepsReviewRow(record, { offers, workspaces, statuses, findings, now, seen }),
    firstStepsAskRow(record),
  ];
  // One primary (R7 as amended): the first row waiting on the person, else the first row not started.
  const waiting = rows.find((r) => ['question', 'ready'].includes(r.state));
  const primary = (waiting || rows.find((r) => r.state === 'todo'))?.id || '';
  // Hide first steps: the last caret row of the last row that still has a button (R6 as amended).
  const last = [...rows].reverse().find((r) => r.face);

  for (const row of rows) {
    if (row.face) {
      row.face.variant = row.id === primary ? 'primary' : 'secondary';
    }
    // A row of its own after a divider (a row marked `divider` is drawn as the rule alone, never its label).
    if (last && row.id === last.id) {
      row.caret = [...row.caret, ...(row.caret.length ? [{ id: 'hide-divider', divider: true }] : []), { id: 'hide', label: FIRST_STEPS_COPY.hide }];
    }
  }

  return {
    closing: false, heading: FIRST_STEPS_COPY.heading, done, total: FIRST_STEPS_ROWS.length, count: `${ done } of ${ FIRST_STEPS_ROWS.length } done`, rows, primary,
  };
}

function firstStepsBase(id) {
  return {
    id, title: FIRST_STEPS_COPY.titles[id], state: 'todo', words: 'Not started', sentence: FIRST_STEPS_COPY.sentences[id], item: null, face: null, caret: [], done: null, workspace: '',
  };
}

function firstStepsFixRow(record, { offers, workspaces, statuses, defaultRepo, now, seen }) {
  const row = firstStepsBase('fix');

  if (record.fix) {
    return {
      ...row, state: 'done', words: `Done · Draft pull request #${ record.fix.pr }`, sentence: '', done: { label: `#${ record.fix.pr }`, url: firstStepsDoneLink(record.fix.repo, record.fix.pr) },
    };
  }
  const browse = { id: 'browse', label: `Browse open issues in ${ defaultRepo || 'the default repository' }` };
  const found = firstStepsWorkspace('fix', { workspaces, statuses, since: record.since });
  const flight = firstStepsFlight('fix', found);

  if (flight) {
    return firstStepsInFlight(row, 'fix', flight, found, { now, seen });
  }
  const issue = firstStepsItem(offers.issue);

  if (issue) {
    return {
      ...row, item: issue, face: { id: 'fix', label: `Start fix on #${ issue.number }` }, caret: [{ id: 'paste', label: FIRST_STEPS_COPY.paste.fix }, browse],
    };
  }

  return { ...row, face: { id: 'paste', label: FIRST_STEPS_COPY.paste.fix }, caret: [browse] };
}

function firstStepsReviewRow(record, { offers, workspaces, statuses, findings, now, seen }) {
  const row = firstStepsBase('review');

  if (record.review) {
    return {
      ...row, state: 'done', words: `Done · Review posted on #${ record.review.number }`, sentence: '', done: { label: `#${ record.review.number }`, url: firstStepsDoneLink(record.review.repo, record.review.number, 'review') },
    };
  }
  const found = firstStepsWorkspace('review', { workspaces, statuses, since: record.since });
  const flight = firstStepsFlight('review', found);

  if (flight) {
    return firstStepsInFlight(row, 'review', flight, found, { now, seen, findings });
  }
  const pr = firstStepsItem(offers.review);

  if (pr) {
    return {
      ...row, item: pr, face: { id: 'review', label: `Start the review of #${ pr.number }` }, caret: [{ id: 'paste', label: FIRST_STEPS_COPY.paste.review }],
    };
  }

  return { ...row, face: { id: 'paste', label: FIRST_STEPS_COPY.paste.review }, caret: [] };
}

function firstStepsAskRow(record) {
  const row = firstStepsBase('ask');

  if (record.ask) {
    return {
      ...row, state: 'done', words: 'Done · You asked the agent', sentence: '',
    };
  }

  return { ...row, face: { id: 'agent', label: 'Open the agent' } };
}

function firstStepsInFlight(row, kind, flight, found, { now, seen, findings = null }) {
  const { workspace, status } = found;
  const item = {
    repo: workspace.repo || '', number: Number(status?.pr || workspace.identity?.issue || workspace.identity?.pr || 0), title: status?.title || workspace.title || '', url: '',
  };
  const open = { id: 'open', label: 'Open' };
  const base = {
    ...row, sentence: '', item, workspace: workspace.name, caret: [],
  };

  if (flight === 'setup') {
    return {
      ...base, state: 'setup', words: `Setting up the workspace · ${ setupStageEstimate(Object.values(SETUP_STAGE_USUAL).reduce((a, b) => a + b, 0)).toLowerCase() }`, face: open,
    };
  }
  if (flight === 'failed') {
    return {
      ...base, state: 'failed', words: 'Setup stopped', sentence: 'Workbench could not set the workspace up. Open it to see the step that stopped and try again.', face: open,
    };
  }
  if (flight === 'stopped') {
    return {
      ...base, state: 'failed', words: 'Agent stopped', sentence: 'Your agent stopped without changing a file. Open it to read why.', face: open,
    };
  }
  if (flight === 'question') {
    return {
      ...base, state: 'question', words: 'Your agent has a question', face: { id: 'reply', label: 'Reply', pulse: true },
    };
  }
  if (flight === 'ready' && kind === 'fix') {
    return {
      ...base, state: 'ready', words: 'The fix is ready for you', face: { id: 'ready', label: 'Review the change', pulse: !seen.fix },
    };
  }
  if (flight === 'ready') {
    const n = Number.isFinite(findings) ? findings : null;
    const words = n === 0 ? 'Your agent found nothing to raise' : (n === null ? 'The findings are ready for you' : `${ n } finding${ n === 1 ? ' is' : 's are' } ready for you`);

    return {
      // Next up's own words for the same press ("Go through 4 findings"), so the two never disagree.
      ...base, state: 'ready', words, face: { id: 'ready', label: n === 0 ? 'Finish the review' : (n ? `Go through ${ n } finding${ n === 1 ? '' : 's' }` : 'Go through the findings'), pulse: !seen.review },
    };
  }

  return {
    ...base,
    state: 'working',
    words: kind === 'review' ? `Agent review · ${ firstStepsMinutes(FIRST_STEPS_MINUTES.review) }` : `Your agent is working · ${ firstStepsAgo(workspace.createdAt, now) || 'started just now' }`,
    face:  open,
  };
}

// ── Paste a link (design 1.4) ────────────────────────────────────────────────────────────────────

const FIRST_STEPS_LINK = /github\.com\/([^/\s]+\/[^/\s#?]+)\/(pull|issues)\/(\d+)/;

/** A pasted link: `{ kind: 'pr' | 'issue', repo, number }`, or null when it is not a GitHub issue or pull request link. */
export function firstStepsParse(text) {
  const found = FIRST_STEPS_LINK.exec(String(text || ''));

  return found ? { kind: found[2] === 'pull' ? 'pr' : 'issue', repo: found[1], number: Number(found[3]) } : null;
}

/**
 * Why a pasted link starts nothing, in one sentence, or '' when it may start. `want` is the row's kind (`issue` for
 * the fix row, `pr` for the review row); `answer` is GitHub's issue (or pull request) for it, `failure` the read's
 * error: `{ status }` for an answer GitHub gave, `{ network: true }` when github.com could not be reached.
 */
export function firstStepsRefusal(want, text, { answer = null, failure = null } = {}) {
  const link = firstStepsParse(text);
  const where = link ? `#${ link.number } in ${ link.repo }` : '';

  if (!String(text || '').trim()) {
    return FIRST_STEPS_COPY.empty;
  }
  if (!link) {
    return want === 'pr' ? 'That is not a GitHub pull request link. One looks like https://github.com/owner/repo/pull/123.' : 'That is not a GitHub issue link. One looks like https://github.com/owner/repo/issues/123.';
  }
  if (failure?.network) {
    return 'Could not reach github.com from this Rancher. Nothing was started.';
  }
  if (failure) {
    return `Your GitHub token cannot read ${ link.repo }, or it does not exist.`;
  }
  // GitHub's issues API answers a pull request too, with `pull_request` set: the kind is the answer's, not the link's.
  const isPr = answer ? !!answer.pull_request || link.kind === 'pr' : link.kind === 'pr';

  if (want === 'issue' && isPr) {
    return 'That is a pull request, not an issue. To review it, paste it under “Review your first pull request”.';
  }
  if (want === 'pr' && !isPr) {
    return 'That is an issue, not a pull request. To fix it, paste it under “Fix your first issue”.';
  }
  if (answer && answer.state === 'closed') {
    if (want === 'pr' && (answer.merged || answer.merged_at || answer.pull_request?.merged_at)) {
      return `${ where } is already merged.`;
    }

    return want === 'pr' ? `${ where } is closed. Paste an open pull request.` : `${ where } is closed. Paste an open issue.`;
  }

  return '';
}

/** What the result line says while a pasted link is checked. */
export function firstStepsChecking(text) {
  const link = firstStepsParse(text);

  return link ? `Checking #${ link.number } in ${ link.repo }…` : '';
}

// ── Previews (design section 9): every state drawn without GitHub, for captures and visual-parity ──────────────

/** The states `?first=<id>` draws, with example data that is nobody's. */
export const FIRST_STEPS_PREVIEWS = ['fresh', 'fresh-empty', 'setting-up', 'working', 'question', 'ready', 'findings', 'failed', 'two-done', 'closed'];

/** What `firstStepsView` is drawn from for preview `id`, or null for an id it does not know. Never written anywhere. */
export function firstStepsPreview(id, now = Date.now()) {
  if (!FIRST_STEPS_PREVIEWS.includes(id)) {
    return null;
  }
  const at = (min) => new Date(Number(now) - min * 60_000).toISOString();
  const repo = 'octocat/reading-list';
  const issue = {
    repo, number: 1, title: 'The last book never appears in the list', url: `https://github.com/${ repo }/issues/1`,
  };
  const pr = {
    repo, number: 3, title: 'Add search by title or author', url: `https://github.com/${ repo }/pull/3`,
  };
  const record = { since: at(30) };
  const fixWs = (state = 'running') => ({
    name: 'preview-fix', repo, identity: { kind: 'fix', issue: 1 }, createdAt: at(4), state, title: issue.title,
  });
  const reviewWs = {
    name: 'preview-review', repo, identity: { kind: 'review', pr: 3 }, createdAt: at(8), state: 'running', title: pr.title,
  };
  const base = {
    record, offers: { issue, review: pr }, workspaces: [], statuses: {}, defaultRepo: repo, now,
  };

  switch (id) {
  case 'fresh-empty':
    return { ...base, offers: {} };
  case 'setting-up':
    return { ...base, workspaces: [fixWs('creating')] };
  case 'working':
    return {
      ...base, workspaces: [fixWs(), reviewWs], statuses: { 'preview-fix': { kind: 'fix', stage: 'code', agent: 'working' }, 'preview-review': { kind: 'review', stage: 'agent', agent: 'working' } },
    };
  case 'question':
    return { ...base, workspaces: [fixWs()], statuses: { 'preview-fix': { kind: 'fix', stage: 'code', agent: 'input' } } };
  case 'ready':
    return { ...base, workspaces: [fixWs()], statuses: { 'preview-fix': { kind: 'fix', stage: 'code', agent: 'finished' } } };
  case 'findings':
    return {
      ...base, workspaces: [reviewWs], statuses: { 'preview-review': { kind: 'review', stage: 'findings', agent: 'finished', pr: 3 } }, findings: 4,
    };
  case 'failed':
    return { ...base, workspaces: [fixWs('failed')] };
  case 'two-done':
    return { ...base, record: { ...record, fix: { repo, number: 1, pr: 4, at: at(2) }, ask: at(20) } };
  case 'closed':
    return {
      ...base, record: {
        ...record, fix: { repo, number: 1, pr: 4 }, review: { repo, number: 3 }, ask: at(20),
      }, closedHere: true,
    };
  default:
    return base;
  }
}
