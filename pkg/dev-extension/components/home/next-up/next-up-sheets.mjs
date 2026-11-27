/**
 * Next up's decision sources as sheets (decision-sources.md, the PM's A15, criteria 115-125): which body each
 * task's sheet draws, how wide it is, what holds the keyboard when it opens, the subject its header names and
 * the decision its sticky footer carries, plus the pure halves of the slim PR views it draws. Pure, so
 * tests/next-up-sheets.test.mjs holds every task to it without a page.
 */
import {
  nextUpRowActions, cardDecision, cardSecondary, plainLine,
} from '../../../next-up.mjs';
import { stuckFix } from './next-up-views.mjs';

/** The three widths a sheet comes in, by what the decision reads (decision-sources.md §1). */
export const SHEET_WIDTHS = { S: 560, M: 720, L: 900 };

/** UiModal's `width` for each size. */
export const SHEET_WIDTH_PROP = { S: 'sm', M: 'md', L: 'lg' };

/**
 * How many rows of each list a sheet draws before "Show N more": each row is a control, and a sheet holds at
 * most 15 buttons (criterion 121).
 */
export const FILES_SHOWN = 6;
export const THREADS_SHOWN = 6;
export const CHECKS_SHOWN = 5;
export const POOL_SHOWN = 8;

/**
 * Per task, A15's table: `body` names the view the sheet draws (and `mode`, for the brief PR view), `size`
 * its width, and `focus` what holds the keyboard on open:
 * - `option`: the prompt's first option, else the composer;
 * - `composer`: the box an agent is answered in;
 * - `primary`: the footer's primary;
 * - `body`: the control the view marks with `data-next-up-focus`;
 * - `self`: the hosted view places it itself (the findings view).
 * `footer: false` is a sheet whose decision is not this host's footer: the pool (each row is one), and
 * the findings view, which draws its own.
 */
export const SHEETS = {
  'agent-question':    { body: 'agent', size: 'M', focus: 'option' },
  'agent-plan':        { body: 'agent', size: 'M', focus: 'option' },
  'agent-permission':  { body: 'agent', size: 'M', focus: 'option' },
  'agent-stopped':     { body: 'agent', size: 'M', focus: 'composer' },
  stalled:             { body: 'agent', size: 'M', focus: 'composer' },
  'agent-stuck':       { body: 'screen', size: 'L', focus: 'primary' },
  'review-post':       { body: 'findings', size: 'L', focus: 'self', footer: false },
  'review-findings':   { body: 'findings', size: 'L', focus: 'self', footer: false },
  'review-response':   { body: 'since', size: 'L', focus: 'body' },
  'review-asked':      { body: 'brief', mode: 'review', size: 'M', focus: 'primary' },
  'review-unstarted':  { body: 'brief', mode: 'review', size: 'M', focus: 'primary' },
  'reply-drafts':      { body: 'drafts', size: 'L', focus: 'body' },
  'changes-requested': { body: 'threads', size: 'L', focus: 'body' },
  'fix-feedback':      { body: 'threads', size: 'L', focus: 'body' },
  rerequest:           { body: 'brief', mode: 'rerequest', size: 'S', focus: 'primary' },
  'jira-urgent':       { body: 'jira', size: 'M', focus: 'primary' },
  'jira-bug':          { body: 'jira', size: 'M', focus: 'primary' },
  'issue-in-progress': { body: 'issue', size: 'M', focus: 'primary' },
  'issue-not-started': { body: 'issue', size: 'M', focus: 'primary' },
  'pick-up':           { body: 'pool', size: 'M', focus: 'body', footer: false },
  conflicts:           { body: 'brief', mode: 'conflicts', size: 'M', focus: 'primary' },
  'pr-red':            { body: 'checks', size: 'L', focus: 'body' },
  'needs-reviewers':   { body: 'reviewers', size: 'M', focus: 'body' },
  'no-pr':             { body: 'change', size: 'L', focus: 'primary' },
  'draft-to-read':     { body: 'brief', mode: 'draft', size: 'L', focus: 'body' },
  'draft-green':       { body: 'brief', mode: 'checklist', size: 'M', focus: 'body' },
  behind:              { body: 'brief', mode: 'behind', size: 'S', focus: 'primary' },
  thin:                { body: 'brief', mode: 'thin', size: 'M', focus: 'primary' },
  dependabot:          { body: 'bot', size: 'M', focus: 'primary' },
  'my-task':           { body: 'task', size: 'S', focus: 'primary' },
  merge:               { body: 'brief', mode: 'merge', size: 'S', focus: 'primary' },
};

/** The bodies drawn from a pull request. */
const PR_BODIES = new Set(['since', 'brief', 'threads', 'drafts', 'checks', 'reviewers', 'findings']);

/**
 * The sheet an item opens with the source it was given (next-up.mjs sourceOf): its task's, except a
 * conversation a start just began (the widget's "Open it"), an agent with nothing to answer in, and a row
 * of another widget whose task Next up does not list (WorkRow's `reviewing-open`), which reads and decides
 * nothing here.
 */
export function sheetOf(item, source = null) {
  const sheet = SHEETS[item?.task];

  if (source?.view === 'chat' && sheet?.body !== 'agent') {
    return { body: 'conversation', size: 'M', focus: 'composer', footer: false };
  }
  if (sheet?.body === 'agent' && source?.view === 'task') {
    return { body: 'task', size: 'S', focus: 'primary' };
  }
  if (sheet?.body === 'change' && !item?.workspace) {
    return { body: 'task', size: 'S', focus: 'primary' };
  }
  // The PR views read a pull request by its number: without one there is nothing for them to read.
  if (PR_BODIES.has(sheet?.body) && !Number(item?.number)) {
    return { body: 'task', size: 'S', focus: 'primary' };
  }
  if (sheet) {
    return sheet;
  }

  return item?.number ? { body: 'brief', mode: 'review', size: 'M', focus: 'body', footer: false } : { body: 'task', size: 'S', focus: 'body', footer: false };
}

const lower = (text) => String(text || '').trim().toLowerCase();
const time = (when) => Date.parse(when || '') || 0;

/**
 * The sheet's title: the subject, never the button's label or an id (criterion 116). The PR, issue or bug
 * title without "#123" or the bug's key, a task's own words, or a drawer agent's conversation name; a
 * workspace's name is not a subject, so an agent known only by its workspace is "The agent in <name>".
 */
export function subjectOf(item) {
  const data = item?.data || {};
  const strip = (text) => String(text || '').replace(/^#\d+\s+/, '').replace(/^[A-Z][A-Z0-9]+-\d+\s+/, '').trim();
  const named = [data.pr?.title, data.issue?.title, data.bug?.summary, data.task?.title, data.status?.title, data.group?.summary, item?.title]
    .map(strip)
    .find((text) => text && !/^lte-/.test(text) && !/^#\d/.test(text));

  return named || (item?.workspace ? `The agent in ${ item.workspace }` : 'This item');
}

/** The footer's second button, where the task's spec gives one and the card does not (cardSecondary). */
const SECONDARY = {
  'agent-question': { label: 'Chat about this', run: 'jump', to: 'composer' },
  'agent-plan':     { label: 'Tell Claude what to change', run: 'jump', to: 'composer' },
};

/** What a split primary's caret holds, by decision. */
const MORE = {
  'send-replies': [
    { id: 'send-rerequest', label: 'Send and re-request review', icon: 'icon-github' },
    { id: 'rerequest-only', label: 'Only re-request review', icon: 'icon-github' },
  ],
};

/** The step a sheet takes for a primary that opened it (`opens`): the view's own move toward the decision. */
const VIEW_STEP = {
  'reply-drafts':    'mark-all',
  'needs-reviewers': 'request',
  behind:            'github',
};

/**
 * The sticky footer: the decision, labeled exactly as the card's button (nextUpRowActions' primary, criterion
 * 117), and what it runs. The same runner the card's press would:
 * - `decide`: the card's own decision (cardDecision), with the confirmation that names the subject;
 * - `start`: the agent or workspace the card starts;
 * - `done`: the Done mark;
 * - `jump`: an agent's answer, which is made in the prompt itself, so the press puts the keyboard there;
 * - `view`: a primary that opened this sheet; the view takes its step (VIEW_STEP);
 * - `fix`: a stuck agent's fix for its cause (next-up-views.mjs stuckFix), read again with `seen.screen`.
 * Null where the sheet has no footer of its own. `more` is a split's caret; `secondary` at most one more.
 *
 * Two sheets carry the decision the doc gives them, which their cards carry too (next-up.mjs): the agent's
 * draft is Mark ready, with Ask for changes beside it, and reading the draft is its Code tab, not a button.
 */
export function sheetFooter(item, primary = null, sheet = sheetOf(item), seen = {}) {
  const p = primary || nextUpRowActions(item).primary;

  if (!sheet || sheet.footer === false || !p || p.id === 'open-started') {
    return null;
  }
  if (item.task === 'agent-stuck' && sheet.body === 'screen') {
    const fix = stuckFix(item, seen.screen || '');
    // The card's own words while the screen agrees with the card's cause; a workspace's terminal is on its
    // page, so its button says it leaves (the card says the same, next-up.mjs nextUpRowActions).
    const label = p.id === 'fix-stuck' && p.fix === fix.id ? p.label : (fix.id === 'terminal' && item.workspace ? 'Go to the workspace terminal' : fix.label);

    return {
      label, run: 'fix', id: fix.id, secondary: null,
    };
  }
  if (item.task === 'draft-to-read' && sheet.body === 'brief') {
    return {
      label: 'Mark ready', run: 'decide', id: 'mark-ready', how: {}, more: [], secondary: { label: 'Ask for changes', run: 'ask' },
    };
  }
  const decision = cardDecision(item);
  const second = cardSecondary(item);
  const secondary = second ? {
    label: second.label, run: 'decide', id: second.id, how: second.how || {},
  } : (SECONDARY[item.task] || null);
  const base = { label: p.label, secondary };

  if (decision) {
    return {
      ...base, run: 'decide', id: decision.id, how: decision.how || {}, more: MORE[decision.id] || [],
    };
  }
  if (sheet.body === 'agent') {
    return { ...base, run: 'jump', to: sheet.focus };
  }
  if (p.starts) {
    return { ...base, run: 'start', id: p.id };
  }
  if (p.id === 'done') {
    return { ...base, run: 'done' };
  }

  return { ...base, run: 'view', id: VIEW_STEP[item.task] || 'focus' };
}

/** The newest conversation in a workspace, for a stalled one whose item names none. */
export function latestConversation(conversations = [], workspace = '') {
  if (!workspace) {
    return '';
  }

  return [...(conversations || [])]
    .filter((c) => c?.workspace === workspace && c.id)
    .sort((a, b) => time(b.changedAt || b.at) - time(a.changedAt || a.at))[0]?.id || '';
}

/** Two quick replies for a stopped agent, from where its work stands; they fill the box and never send. */
const QUICK = {
  assess:   ['Go ahead with the fix', 'Explain the root cause first'],
  code:     ['Create the PR', 'Run the tests again'],
  draft:    ['Mark it ready for review', 'Tighten the description'],
  feedback: ['Address the feedback', 'Reply to the reviewers'],
  agent:    ['Start the review', 'Summarize the change first'],
  findings: ['Check the findings again', 'Summarize the findings'],
  response: ['Review the new commits', 'Summarize what changed'],
};

export function quickReplies(status) {
  const pair = QUICK[status?.stage] || ['Continue', 'What is left to do?'];

  return pair.map((label) => ({ label, prompt: label }));
}

/** The first `max` lines of a text and whether there was more. */
export function clampLines(text, max) {
  const lines = String(text || '').replace(/\s+$/, '').split('\n');

  return { text: lines.slice(0, max).join('\n'), more: lines.length > max };
}

/**
 * A description's first section (decision-sources.md §2.5, §2.16): from its top to the next heading, and on
 * into the next section while it has fewer than three lines of its own (a template's "Summary" that only
 * says "Fixes #123"), at most `max` lines. Comments are dropped.
 */
export function firstSection(body, max = 10) {
  const lines = String(body || '').replace(/<!--[\s\S]*?-->/g, '').replace(/\r/g, '').split('\n');
  let start = 0;

  while (start < lines.length && !lines[start].trim()) {
    start++;
  }
  let end = start;
  let said = 0;

  for (let i = start; i < lines.length; i++) {
    const heading = /^#{1,6}\s/.test(lines[i]);

    if (heading && i > start && said >= 3) {
      break;
    }
    if (!heading && lines[i].trim()) {
      said++;
    }
    end = i + 1;
  }
  const section = lines.slice(start, end);
  const kept = section.slice(0, max);

  return { text: kept.join('\n').trim(), more: end < lines.length || section.length > max };
}

/**
 * The commented code of a review comment: its hunk's last `rows` lines, the commented one (the last)
 * marked, as UiCodeLines rows.
 */
export function hunkTail(diffHunk, rows = 6) {
  const out = [];
  let oldN = 0;
  let newN = 0;

  for (const line of String(diffHunk || '').split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);

    if (m) {
      oldN = Number(m[1]);
      newN = Number(m[2]);
    } else if (line.startsWith('+')) {
      out.push({
        kind: 'add', old: null, new: newN++, text: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      out.push({
        kind: 'del', old: oldN++, new: null, text: line.slice(1),
      });
    } else if (!line.startsWith('\\') && (line || out.length)) {
      out.push({
        kind: 'ctx', old: oldN++, new: newN++, text: line.slice(1),
      });
    }
  }
  const tail = out.slice(-rows);

  if (tail.length) {
    tail[tail.length - 1] = { ...tail[tail.length - 1], marked: true };
  }

  return tail;
}

/** `path:line`, the path shortened from the front so its end shows. */
export function placeOf(path, line, max = 64) {
  const p = String(path || '');
  const short = p.length > max ? `…${ p.slice(p.length - max + 1) }` : p;

  return short ? `${ short }${ line ? `:${ line }` : '' }` : '';
}

/** A comment's first two lines, as plain text. */
const twoLines = (body) => clampLines(String(body || '').trim(), 2).text;

/**
 * The unresolved review threads as rows (decision-sources.md §2.6): where, who, the first two lines, and the
 * commented code's last six rows. `threads` is dev-api's `/threads` (prThreads); the code comes off the
 * pull request's review comments.
 */
export function threadRows(threads = [], detail = null) {
  const comments = new Map((detail?.reviewComments || []).map((c) => [Number(c.id), c]));

  return (threads || []).filter((t) => !t.resolved).map((t) => {
    const c = comments.get(Number(t.commentId)) || {};

    return {
      id:     String(t.commentId || t.threadId || ''),
      place:  placeOf(t.path || c.path, t.line || c.line || c.originalLine),
      author: t.author || c.author || '',
      text:   twoLines(t.body || c.body),
      code:   hunkTail(c.diffHunk, 6),
    };
  });
}

/**
 * The drafted replies with what each answers (§2.7): the reviewer's comment (three lines), where it is, its
 * code, and the draft as it will post. The reviewer's comment is the one the draft replies to.
 */
export function draftRows(detail = null) {
  const comments = new Map((detail?.reviewComments || []).map((c) => [Number(c.id), c]));

  return (detail?.replyDrafts || []).map((d) => {
    // dev-api keeps the draft as it was filed: `in_reply_to`, GitHub's own name for it.
    const c = comments.get(Number(d.inReplyTo ?? d.in_reply_to)) || {};
    const root = (c.inReplyTo && comments.get(Number(c.inReplyTo))) || c;

    return {
      id:     d.id,
      status: d.status === 'approved' ? 'approved' : 'pending',
      body:   String(d.body || ''),
      author: c.author || '',
      said:   clampLines(String(c.body || '').trim(), 3),
      place:  placeOf(c.path || root.path, c.line || c.originalLine || root.line),
      code:   hunkTail(c.diffHunk || root.diffHunk, 6),
    };
  });
}

/**
 * What changed since the person's last review (§2.4): the commits after it (first lines) and what the author
 * said after it, in threads and on the PR. With no review of theirs, everything counts.
 */
export function sinceYourReview(detail = null) {
  const viewer = lower(detail?.viewer);
  const mine = (detail?.reviews || [])
    .filter((r) => viewer && lower(r.author) === viewer && r.submittedAt)
    .sort((a, b) => time(a.submittedAt) - time(b.submittedAt))
    .pop();
  const at = mine ? time(mine.submittedAt) : 0;
  const author = lower(detail?.meta?.author);
  const when = (c) => time(c.createdAt || c.at || c.updatedAt);
  const commits = (detail?.commits || [])
    .filter((c) => !at || time(c.date) > at)
    .map((c) => ({ sha: String(c.sha || ''), short: String(c.sha || '').slice(0, 7), line: String(c.message || '').split('\n')[0] }));
  const replies = [
    ...(detail?.reviewComments || []).map((c) => ({ ...c, place: placeOf(c.path, c.line || c.originalLine, 48) })),
    ...(detail?.discussion || []).map((c) => ({ ...c, place: '' })),
  ]
    .filter((c) => author && lower(c.author) === author && (!at || when(c) > at))
    .sort((a, b) => when(a) - when(b))
    .map((c) => ({
      id: String(c.id), author: c.author, place: c.place, text: twoLines(c.body),
    }));

  return { since: mine?.submittedAt || '', commits, replies };
}

/** The reviewers a re-request goes to, each with how many of the author's answers came after their last review (§2.14). */
export function rerequestRows(detail = null) {
  const author = lower(detail?.meta?.author);
  const last = new Map();

  for (const r of detail?.reviews || []) {
    if (!r.author || lower(r.author) === author || /\[bot\]$/i.test(r.author)) {
      continue;
    }
    last.set(r.author, Math.max(last.get(r.author) || 0, time(r.submittedAt)));
  }
  const answers = [...(detail?.reviewComments || []), ...(detail?.discussion || [])]
    .filter((c) => lower(c.author) === author)
    .map((c) => time(c.createdAt || c.at || c.updatedAt));

  return [...last].map(([who, at]) => ({ who, answered: answers.filter((t) => t > at).length }));
}

/**
 * A description without its checklist: the template's "Checklist" section and any `- [ ]` line. The checklist
 * is Mark ready's business (draft-green ticks it), not what deciding to review, describe or read a draft needs.
 */
export function withoutChecklist(body) {
  const out = [];
  let skipping = false;

  for (const line of String(body || '').split('\n')) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);

    if (heading) {
      skipping = /checklist/i.test(heading[1]);
    }
    if (!skipping && !/^\s*[-*]\s+\[( |x|X)\]\s+/.test(line)) {
      out.push(line);
    }
  }

  return out.join('\n').trim();
}

/** A description's checklist, `- [ ]` and `- [x]`, as rows to tick (§2.12). */
export function checklistOf(body) {
  return String(body || '').split('\n')
    .map((line) => /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((m, i) => ({ id: i, text: plainLine(m[2]), done: m[1] !== ' ' }));
}

/**
 * Whether a PR may be merged, as three lines and the unresolved threads (§2.13): each `{ id, ok, text }`.
 * `approvals` is approvalsOf's, newest first; `pr` the queue's row; `detail` the composite, for threads.
 */
export function mergeLines({ pr = {}, detail = null, approvals = [] } = {}) {
  const by = approvals?.[0]?.author || (detail?.reviews || []).filter((r) => r.state === 'APPROVED').map((r) => r.author).pop() || '';
  const checks = pr?.checks || {};
  const total = Number(checks.total) || 0;
  const unresolved = (detail?.threads || []).filter((t) => !t.resolved).length;
  const checksText = checks.failing ? `${ checks.failing } of ${ total } checks failing` : (checks.pending ? `${ checks.pending } checks still running` : `${ total } check${ total === 1 ? '' : 's' } pass`);

  return [
    { id: 'approved', ok: !!by, text: by ? `Approved by @${ by }` : 'Not approved yet' },
    { id: 'checks', ok: !checks.failing && !checks.pending && total > 0, text: checksText },
    { id: 'conflicts', ok: pr?.mergeState !== 'DIRTY', text: pr?.mergeState === 'DIRTY' ? 'Conflicts with the base branch' : 'No conflicts' },
    ...(unresolved ? [{ id: 'threads', ok: false, text: `${ unresolved } unresolved thread${ unresolved === 1 ? '' : 's' }` }] : []),
  ];
}

/** What blocks a merge, as the primary says it ("Resolve 1 thread first"), or null when nothing does. */
export function mergeBlock(lines = []) {
  const failing = lines.find((line) => !line.ok);

  if (!failing) {
    return null;
  }
  const n = Number(/^(\d+)/.exec(failing.text)?.[1]) || 1;
  const label = {
    threads:   `Resolve ${ n } thread${ n === 1 ? '' : 's' } first`,
    conflicts: 'Resolve the conflicts first',
    checks:    'Wait for the checks',
    approved:  'Get an approval first',
  }[failing.id];

  return { id: failing.id, label };
}

/**
 * The failing assertion of a CI log (§2.8): at most `max` lines around its first hit, numbered as in the whole
 * log, with the hits marked. `log` is dev-api's excerpt: `{ text, hits (1-based), at (its first line's number) }`.
 */
export function ciExcerpt(log, max = 15) {
  const text = String(log?.text || '').replace(/\s+$/, '');

  if (!text) {
    return { at: -1, rows: [] };
  }
  const lines = text.split('\n');
  const hits = (log.hits || []).map(Number).filter((n) => n >= 1 && n <= lines.length);
  const hit = hits.length ? hits[0] - 1 : lines.length - 1;
  const start = Math.max(0, Math.min(hit - 4, lines.length - max));
  const first = Number(log.at) || 1;
  const marked = new Set(hits.map((n) => n - 1));

  return {
    at:   hit - start,
    rows: lines.slice(start, start + max).map((line, i) => ({
      kind: 'ctx', old: null, new: first + start + i, text: line, marked: marked.has(start + i),
    })),
  };
}

/** A diff's patch as UiCodeLines rows, at most `max` of them. */
export function patchRows(patch, max = 400) {
  const out = [];
  let oldN = 0;
  let newN = 0;

  for (const line of String(patch || '').split('\n')) {
    if (out.length >= max) {
      break;
    }
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);

    if (m) {
      oldN = Number(m[1]);
      newN = Number(m[2]);
      out.push({
        kind: 'hunk', old: null, new: null, text: line,
      });
    } else if (line.startsWith('+')) {
      out.push({
        kind: 'add', old: null, new: newN++, text: line.slice(1),
      });
    } else if (line.startsWith('-')) {
      out.push({
        kind: 'del', old: oldN++, new: null, text: line.slice(1),
      });
    } else if (!line.startsWith('\\') && out.length) {
      out.push({
        kind: 'ctx', old: oldN++, new: newN++, text: line.slice(1),
      });
    }
  }

  return out;
}

/** "+1,234 −56", for a file row or a facts line. */
export function churn(added, removed) {
  return `+${ Number(added || 0).toLocaleString('en-US') } −${ Number(removed || 0).toLocaleString('en-US') }`;
}
