/**
 * What a discussion is about, kept with it (2026-11-28: "Read the discussion need to put me back in the context where
 * the discussion was initiated. I should see the code and or comment it's discussing.").
 *
 * A discussion is a conversation about one place: a finding, a drafted reply, a reply of the person's on GitHub, a
 * thread, a few lines, a file, the whole change or a Jira conclusion. A link to it lands on that place when the page
 * still draws it (the pull request view's Conversation tab); when it does not (the stage moved on, the finding was
 * posted or deleted, the thread was resolved), the conversation opens on its own with a context block at its top, drawn
 * from the snapshot taken when the discussion started, or from the pull request as it is now.
 *
 * The snapshot is kept in the person's preferences under `discussions["anchor:<conversation id>"]`, beside the read
 * marks. Not under the open discussion's own `<repo>#<pr>:<comment>` entry: that entry is deleted when the discussion
 * is closed and when its finding leaves the column (posted or deleted), which is exactly when the snapshot is needed,
 * and a discussion of lines has no such entry at all.
 *
 * Pure, for tests/discussion-anchor.test.mjs; discussion-anchor.ts reads and writes it.
 */
import { discussionKey } from './workspace-link.mjs';
import { parseDiscussionTitle } from './branch-review.mjs';

/** The preference key prefix a discussion's snapshot is kept under, in `discussions`. */
export const ANCHOR_PREFIX = 'anchor:';

/** Lines of code kept above and below the commented line, as the Conversation tab draws a finding's hunk. */
export const ANCHOR_CONTEXT = 3;

/** Caps, so a snapshot stays a few kilobytes in a preferences document every tab reads. */
const ANCHOR_BODY_MAX = 1500;
const ANCHOR_QUOTE_MAX = 500;
const ANCHOR_ROW_MAX = 200;
const ANCHOR_ROWS_MAX = (ANCHOR_CONTEXT * 2) + 2;

/** The kinds of place a discussion can be about. */
export const ANCHOR_KINDS = ['finding', 'draft', 'reply', 'thread', 'lines', 'file', 'change', 'conclusion'];

/** The kinds that are a comment: a link can land on them where the page draws them. */
const ANCHOR_COMMENTS = ['finding', 'draft', 'reply', 'thread'];

/** What the context block says changed since the discussion started. */
export const ANCHOR_SINCE_SAID = { posted: 'posted since', resolved: 'resolved since', deleted: 'deleted since' };

/** The preference key a conversation's snapshot is kept under. */
export function anchorPrefKey(conversation) {
  return `${ ANCHOR_PREFIX }${ conversation }`;
}

/**
 * What a discussion's title says it is about: `{ kind, key, id }` for a comment (`Discuss comment #12` is the finding
 * `12`, `Discuss draft #7` the drafted reply `rd7`), `{ kind: 'lines', path, line, startLine, side }`,
 * `{ kind: 'file', path }`, `{ kind: 'change', topic }`, `{ kind: 'conclusion', bug }`, or null for any other
 * conversation.
 */
export function anchorOfTitle(title) {
  const text = String(title || '').trim();
  const comment = /^Discuss (comment|reply|draft|thread) #(\d+)/.exec(text);

  if (comment) {
    return { kind: comment[1] === 'comment' ? 'finding' : comment[1], key: discussionKey(text), id: Number(comment[2]) };
  }
  const code = parseDiscussionTitle(text);

  if (code) {
    return { ...code };
  }
  const bug = /^Discuss ([A-Z][A-Z0-9]*-\d+)$/.exec(text);

  return bug ? { kind: 'conclusion', bug: bug[1] } : null;
}

function capText(value, max) {
  const text = String(value ?? '');

  return text.length > max ? `${ text.slice(0, max - 1) }…` : text;
}

function wholeNumber(value) {
  const n = Number(value);

  return Number.isInteger(n) && n > 0 ? n : 0;
}

function lineNumber(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const n = Number(value);

  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** Rows as a snapshot keeps them: `{ k, o, n, x, m? }`, at most a hunk header and seven lines, each line capped. */
function cleanRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((r) => r && typeof r === 'object' && ['add', 'del', 'ctx', 'hunk'].includes(r.k))
    .slice(0, ANCHOR_ROWS_MAX)
    .map((r) => ({
      k: r.k, o: lineNumber(r.o), n: lineNumber(r.n), x: capText(r.x, ANCHOR_ROW_MAX), ...(r.m ? { m: true } : {}),
    }));
}

/**
 * A snapshot of a discussion's anchor, cleaned and capped, or null when `input` names no place: `{ kind, repo, pr,
 * path, line, startLine, side, commentId, author, body, replyTo?, rows, title, bug, at }`. Also what a stored one is
 * read back through, so whatever the preferences hold comes out in this shape or not at all.
 */
export function anchorSnapshot(input, now = Date.now()) {
  if (!input || typeof input !== 'object' || !ANCHOR_KINDS.includes(input.kind)) {
    return null;
  }
  const quote = input.replyTo && typeof input.replyTo === 'object' && String(input.replyTo.body || '').trim()
    ? { author: capText(input.replyTo.author, 80), body: capText(input.replyTo.body, ANCHOR_QUOTE_MAX) }
    : null;
  const at = typeof input.at === 'string' && input.at ? input.at : new Date(now).toISOString();

  return {
    kind:      input.kind,
    repo:      capText(input.repo, 120),
    pr:        wholeNumber(input.pr),
    path:      capText(input.path, 300),
    line:      wholeNumber(input.line),
    startLine: wholeNumber(input.startLine),
    side:      input.side === 'LEFT' ? 'LEFT' : 'RIGHT',
    commentId: capText(input.commentId, 40),
    author:    capText(input.author, 80),
    body:      capText(input.body, ANCHOR_BODY_MAX),
    ...(quote ? { replyTo: quote } : {}),
    rows:      cleanRows(input.rows),
    title:     capText(input.title, 300),
    bug:       capText(input.bug, 40),
    at,
  };
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', '#39': '\'',
};

/** The text of highlighted, escaped HTML: what a rail row's `html` reads as. */
export function textOfHtml(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (all, name) => {
      if (/^#x/i.test(name)) {
        return String.fromCodePoint(parseInt(name.slice(2), 16));
      }
      if (/^#\d/.test(name) && name !== '#39') {
        return String.fromCodePoint(Number(name.slice(1)));
      }

      return ENTITIES[name.toLowerCase()] ?? all;
    });
}

const RAIL_KIND = {
  add: 'add', del: 'del', context: 'ctx', ctx: 'ctx', hunk: 'hunk',
};

/** The rail's rows (`{ type, oldN, newN, html, marked }`, workspace-rail.ts), as a snapshot keeps them. */
export function rowsOfRail(rows) {
  return cleanRows((Array.isArray(rows) ? rows : []).map((r) => ({
    k: RAIL_KIND[r?.type] || 'ctx', o: r?.oldN ?? null, n: r?.newN ?? null, x: textOfHtml(r?.html), m: !!r?.marked,
  })));
}

/** A unified diff as rows, every hunk's header and line, numbered. */
function rowsOfDiff(patch) {
  const out = [];
  let o = 0;
  let n = 0;

  for (const line of String(patch || '').split('\n')) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);

    if (head) {
      o = Number(head[1]);
      n = Number(head[2]);
      out.push({ k: 'hunk', o: null, n: null, x: line });
    } else if (!out.length || line.startsWith('\\')) {
      continue;
    } else if (line.startsWith('+')) {
      out.push({ k: 'add', o: null, n: n++, x: line.slice(1) });
    } else if (line.startsWith('-')) {
      out.push({ k: 'del', o: o++, n: null, x: line.slice(1) });
    } else {
      out.push({ k: 'ctx', o: o++, n: n++, x: line.slice(1) });
    }
  }

  return out;
}

/** The commented line and ANCHOR_CONTEXT lines each side of it, the line marked; [] when it is not in `rows`. */
function rowsAround(rows, line, side = 'RIGHT') {
  const at = rows.findIndex((r) => r.k !== 'hunk' && (side === 'LEFT' ? r.o : r.n) === line);

  if (!line || at < 0) {
    return [];
  }

  return rows.slice(Math.max(0, at - ANCHOR_CONTEXT), at + ANCHOR_CONTEXT + 1)
    .filter((r) => r.k !== 'hunk')
    .map((r) => ({ ...r, m: (side === 'LEFT' ? r.o : r.n) === line }));
}

/** A file's patch, around a line: what a discussion keeps of the code when nothing drew it. */
export function rowsOfPatch(patch, line, side = 'RIGHT') {
  return cleanRows(rowsAround(rowsOfDiff(patch), wholeNumber(line), side));
}

/** GitHub's own hunk for a comment (`diff_hunk`), which ends at the commented line: its last lines, that one marked. */
export function rowsOfHunk(diffHunk) {
  const rows = rowsOfDiff(diffHunk).filter((r) => r.k !== 'hunk');
  const last = rows.slice(-((ANCHOR_CONTEXT * 2) + 1));

  return cleanRows(last.map((r, i) => ({ ...r, m: i === last.length - 1 })));
}

/** Lines `from`..`to` of a file's text, numbered, with `mark` (inclusive, by number) marked. */
export function rowsOfFile(text, from, to, mark = null) {
  const lines = String(text ?? '').split('\n');
  const first = Math.max(1, wholeNumber(from) || 1);
  const last = Math.min(lines.length, wholeNumber(to) || first, first + ANCHOR_ROWS_MAX - 1);
  const out = [];

  for (let n = first; n <= last; n++) {
    out.push({
      k: 'ctx', o: null, n, x: lines[n - 1], m: !!mark && n >= mark[0] && n <= mark[1],
    });
  }

  return cleanRows(out);
}

/** The first comment of the thread a review comment is in, by following `inReplyTo`. */
function rootOf(comments, comment) {
  let root = comment;
  const seen = new Set();

  while (root?.inReplyTo && !seen.has(root.id)) {
    seen.add(root.id);
    root = comments.find((c) => Number(c.id) === Number(root.inReplyTo)) || root;
    if (seen.has(root.id)) {
      break;
    }
  }

  return root;
}

/** The code a review comment is on: from the file's patch, else GitHub's hunk for it. */
function rowsOfComment(files, c) {
  const patch = (files || []).find((f) => (f.path || f.filename) === c?.path)?.patch || '';
  const rows = rowsOfPatch(patch, c?.line, c?.side);

  return rows.length ? rows : rowsOfHunk(c?.diffHunk || '');
}

/**
 * What the pull request says of a discussion's anchor now: `{ anchor, since, present }`.
 *
 * - `anchor`: a snapshot of it as it is now, or null when it is gone or there is nothing to read.
 * - `since`: 'posted', 'resolved' or 'deleted' when that happened to it, else ''.
 * - `present`: whether the pull request view still draws it where a link can land with the discussion under it (an
 *   unsent finding, a draft or reply, an unresolved thread).
 *
 * `want` is anchorOfTitle's; `detail` prDetail's composite (`localComments`, `replyDrafts`, `reviewComments`,
 * `discussion`, `files`, `meta`); `threads` dev-api's `/threads` (`commentId`, `resolved`); `file` the text of the
 * anchor's file at the head, for lines and a file.
 *
 * @param {any} want
 * @param {{ repo?: string, pr?: number, detail?: any, threads?: any[], file?: string | null }} [from]
 */
export function anchorLookup(want, {
  repo = '', pr = 0, detail = null, threads = [], file = null,
} = {}) {
  const none = { anchor: null, since: '', present: false };

  if (!want || !detail) {
    return none;
  }
  const comments = Array.isArray(detail.reviewComments) ? detail.reviewComments : [];
  const files = Array.isArray(detail.files) ? detail.files : [];
  const resolvedOf = (c) => !!(Array.isArray(threads) ? threads : []).find((t) => Number(t?.commentId) === Number(rootOf(comments, c)?.id))?.resolved;
  const base = { repo, pr };

  if (want.kind === 'finding') {
    const c = (detail.localComments || []).find((x) => Number(x.id) === want.id);

    if (!c) {
      return { ...none, since: 'deleted' };
    }
    const posted = !!c.submitted_at;

    return {
      anchor: anchorSnapshot({
        ...base, kind: 'finding', path: c.path, line: c.line, startLine: c.start_line, side: c.side, commentId: c.id, author: c.author, body: c.body, rows: rowsOfComment(files, c),
      }),
      since:   posted ? 'posted' : '',
      present: !posted,
    };
  }
  if (want.kind === 'draft') {
    const r = (detail.replyDrafts || []).find((x) => Number(x.id) === want.id);

    if (!r) {
      return { ...none, since: 'deleted' };
    }
    const to = comments.find((c) => Number(c.id) === Number(r.in_reply_to ?? r.inReplyTo));
    const root = to ? rootOf(comments, to) : null;
    const resolved = !!to && resolvedOf(to);

    return {
      anchor: anchorSnapshot({
        ...base, kind: 'draft', path: root?.path, line: root?.line, side: root?.side, commentId: r.id, author: r.author, body: r.body, replyTo: root ? { author: root.author, body: root.body } : null, rows: root ? rowsOfComment(files, root) : [],
      }),
      since:   resolved ? 'resolved' : r.status === 'sent' ? 'posted' : '',
      present: !!to && !resolved,
    };
  }
  if (want.kind === 'reply' || want.kind === 'thread') {
    const c = comments.find((x) => Number(x.id) === want.id);

    if (!c) {
      // A thread under the pull request itself (an issue comment) has no code and nothing to resolve.
      const said = want.kind === 'thread' ? (detail.discussion || []).find((x) => Number(x.id) === want.id) : null;

      return said
        ? { anchor: anchorSnapshot({ ...base, kind: 'thread', commentId: said.id, author: said.author, body: said.body }), since: '', present: true }
        : { ...none, since: 'deleted' };
    }
    const root = rootOf(comments, c);
    const resolved = resolvedOf(c);

    return {
      anchor: anchorSnapshot({
        ...base, kind: want.kind, path: c.path, line: c.line, side: c.side, commentId: c.id, author: c.author, body: c.body, replyTo: root !== c ? { author: root.author, body: root.body } : null, rows: rowsOfComment(files, root),
      }),
      since:   resolved ? 'resolved' : want.kind === 'reply' && !c.pending ? 'posted' : '',
      present: !resolved,
    };
  }
  if (want.kind === 'lines' || want.kind === 'file') {
    const patch = files.find((f) => (f.path || f.filename) === want.path)?.patch || '';
    const first = want.startLine || want.line;
    let rows = want.kind === 'lines' ? rowsOfPatch(patch, want.line, want.side) : [];

    if (!rows.length && typeof file === 'string') {
      rows = want.kind === 'lines'
        ? rowsOfFile(file, first - ANCHOR_CONTEXT, want.line + ANCHOR_CONTEXT, [first, want.line])
        : rowsOfFile(file, 1, ANCHOR_ROWS_MAX);
    }
    const there = !!patch || typeof file === 'string';

    return {
      anchor: there ? anchorSnapshot({
        ...base, kind: want.kind, path: want.path, line: want.line, startLine: want.startLine, side: want.side, rows,
      }) : null,
      since:   there ? '' : 'deleted',
      present: false,
    };
  }
  if (want.kind === 'change') {
    const title = detail.meta?.title || '';

    return { anchor: title ? anchorSnapshot({ ...base, kind: 'change', title, body: want.topic || '' }) : null, since: '', present: false };
  }

  return none;
}

/**
 * Where a link to a discussion lands: 'column' (its finding or thread is on the page, the discussion opened under
 * it), 'pr' (the pull request view still draws it, and lands there with the discussion under it), or 'window' (the
 * conversation on its own, with the context block at its top).
 */
export function anchorReach({ inColumn = false, want = null, lookup = null } = {}) {
  if (inColumn) {
    return 'column';
  }
  if (want && ANCHOR_COMMENTS.includes(want.kind) && lookup?.present) {
    return 'pr';
  }

  return 'window';
}

/** Where an anchor is, as the context block's heading says it: `path:12-14`, a path, the change's title, the bug. */
export function anchorWhere(anchor) {
  if (!anchor) {
    return '';
  }
  if (anchor.kind === 'change') {
    return anchor.title || 'The whole change';
  }
  if (anchor.kind === 'conclusion') {
    return anchor.bug ? `${ anchor.bug } · the agent's conclusion` : 'The agent\'s conclusion';
  }
  if (!anchor.path) {
    return anchor.kind === 'thread' ? 'A comment on the pull request' : 'The pull request as a whole';
  }
  if (!anchor.line) {
    return anchor.path;
  }

  return `${ anchor.path }:${ anchor.startLine && anchor.startLine !== anchor.line ? `${ anchor.startLine }-${ anchor.line }` : anchor.line }`;
}

/**
 * What the context block shows: `{ anchor, since, missing }`. The snapshot wins over the pull request as it is now,
 * because it is the comment as it was when the discussion started; what happened to it since is the lookup's. With
 * neither, `missing` is the one muted line that says so.
 */
export function anchorShown(kept, lookup, want = null) {
  const anchor = kept || lookup?.anchor || null;
  const since = lookup?.since || '';

  if (anchor) {
    return { anchor, since, missing: '' };
  }
  const code = want && ['lines', 'file'].includes(want.kind);

  return {
    anchor:  null,
    since,
    missing: lookup
      ? code ? 'That code is not in the pull request any more.' : 'The comment this discussion was about is gone from the pull request.'
      : 'What this discussion was about could not be read just now.',
  };
}

/**
 * How far to scroll a scroller so a discussion's anchor is above it in view: `tops` are the tops of the anchor's
 * candidates (its card, its code, the comment it is under), and `until` the bottom of what has to be in view below
 * them (the "New" divider), all measured from the scroller's top edge. The outermost candidate that fits with the
 * divider goes to the top; when none does, the innermost, so the anchor's top is in view with the discussion right
 * below it. Null for no candidate.
 */
export function revealDelta(tops, until, height, pad = 8) {
  const sorted = (Array.isArray(tops) ? tops : []).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);

  if (!sorted.length || !(height > 0)) {
    return null;
  }
  const fit = sorted.find((t) => until - t + (pad * 2) <= height);

  return (fit ?? sorted[sorted.length - 1]) - pad;
}
