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
 * anchor's file at the head, for lines and a file. `born` is when the discussion's conversation began, when known: a
 * finding filed after it holds a deleted finding's number (dev-api hands it to the next one filed), and is not this one.
 *
 * @param {any} want
 * @param {{ repo?: string, pr?: number, detail?: any, threads?: any[], file?: string | null, born?: number }} [from]
 */
export function anchorLookup(want, {
  repo = '', pr = 0, detail = null, threads = [], file = null, born = 0,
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

    if (!c || (born && (Date.parse(c.created_at || '') || 0) > born)) {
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
 * it), 'pr' (the workspace has a pull request: its view's Conversation tab, at the discussion's place, or at the tab's
 * top with what it was about when the tab has no place for it, discussionSpot and awayOf), or 'window' (no pull
 * request: the conversation on its own, with the context block at its top). The pull request is not read to decide:
 * that read gave up after four seconds and sent a finding still on the page to the window, and a discussion in a pull
 * request is never a window of its own (the person, 2026-12-22: "not a separate modal ... when it's in a pr").
 */
export function anchorReach({ inColumn = false, want = null, pr = false } = {}) {
  if (inColumn) {
    return 'column';
  }

  return want && pr ? 'pr' : 'window';
}

/**
 * Where the pull request view draws a discussion's place (`discussion:<key>`), as its walk keys it: `l:<id>` for a
 * finding not yet posted, `t:<card>` for the thread card holding a reply, a draft or a thread. '' when the tab has no
 * place for it (posted, deleted, its card gone, or a key that is a conversation's): the view draws it at the tab's top
 * instead (awayOf), rather than landing on the first thing that needs the person with the discussion unopened.
 * `local` is the review's findings (`localComments`), `cards` its thread cards.
 *
 * @param {any} key
 * @param {{ local?: any[], cards?: any[] }} [from]
 */
export function discussionSpot(key, { local = [], cards = [] } = {}) {
  const text = String(key || '');

  if (/^\d+$/.test(text)) {
    const finding = (Array.isArray(local) ? local : []).find((c) => Number(c?.id) === Number(text));

    return finding && !finding.submitted_at ? `l:${ text }` : '';
  }
  // Any other key is NaN here, and names no card.
  const [, kind, number] = /^(rd|gh)(\d+)$/.exec(text) || [];
  const id = Number(number);
  const card = (Array.isArray(cards) ? cards : []).find((c) => (kind === 'rd'
    ? (c?.drafts || []).some((d) => Number(d?.id) === id)
    : Number(c?.id) === id || (c?.thread || []).some((m) => Number(m?.id) === id)));

  return card ? `t:${ card.id }` : '';
}

/**
 * A `discussion:` link's key and the conversation it names: `<key>@<conversation>` (Next up's and the workspace
 * page's since 2026-12-22), or `<key>` alone, as links made before and the workspace page's sections still send, which
 * names none. A conversation's id never holds an `@` (conversation-id.mjs).
 */
export function discussionRef(text) {
  const ref = String(text ?? '');
  const at = ref.indexOf('@');

  return at < 0 ? { key: ref, conversation: '' } : { key: ref.slice(0, at), conversation: ref.slice(at + 1) };
}

/** The key prefix of each comment kind's discussion, as discussionKey reads it from a title. */
const KIND_KEY = {
  finding: '', draft: 'rd', reply: 'gh', thread: 'gh',
};

/**
 * The key a conversation is a comment's discussion under (`19`, `rd7`, `gh55`), for a link that names only the
 * conversation (`?open=conversation&focus=<id>`: older Next up cards, the bell, the Assistant, the workspace page's own
 * links), so it lands as `discussion:<key>@<id>` does. Its title says it (`Discuss comment #19`); else the person's
 * `<repo>#<pr>:<key>` entry (`discussions`, their preferences) whose session it is, on this pull request when
 * `repo` and `pr` are given; else the snapshot kept when it started (`anchor:<id>`). '' for a conversation that is
 * no comment's discussion.
 *
 * @param {any} id
 * @param {{ title?: string, discussions?: Record<string, any>, repo?: string, pr?: number }} [from]
 */
export function discussionKeyOf(id, {
  title = '', discussions = {}, repo = '', pr = 0,
} = {}) {
  const titled = discussionKey(title);
  const conversation = String(id || '');

  if (titled || !conversation) {
    return titled;
  }
  const all = discussions && typeof discussions === 'object' ? discussions : {};

  for (const [key, d] of Object.entries(all)) {
    const at = /^(.+)#(\d+):((?:rd|gh)?\d+)$/.exec(key);

    if (at && String(d?.session || '') === conversation && (!repo || at[1] === repo) && (!pr || Number(at[2]) === Number(pr))) {
      return at[3];
    }
  }
  const kept = anchorSnapshot(all[anchorPrefKey(conversation)]?.anchor || null);
  const prefix = kept ? KIND_KEY[kept.kind] : undefined;

  return prefix !== undefined && /^\d+$/.test(kept.commentId) ? `${ prefix }${ kept.commentId }` : '';
}

/**
 * Whether a link lands at its place on the tab (`spot`, discussionSpot's) rather than at the tab's top (awayOf). A link
 * naming a conversation lands in place only on that conversation's place: one whose discussion (`session`) is that
 * conversation, or that has none yet. A place made (`made`) after the conversation began (`born`) is another finding
 * with a deleted one's number, whatever its session says: dev-api hands the number to the next one filed. A link naming
 * no conversation lands on its key, as it always did.
 */
export function landsInPlace({
  spot = '', conversation = '', session = '', born = 0, made = 0,
} = {}) {
  if (!spot) {
    return false;
  }
  if (!conversation) {
    return true;
  }
  if (born && made > born) {
    return false;
  }

  return !session || session === conversation;
}

/**
 * Whether the person's entry for an open discussion under a finding's number (`<repo>#<pr>:<n>`, open-discussions.ts)
 * is that finding's. dev-api hands a deleted finding's number to the next one filed, and the entry stays under the
 * number, so it is the finding's only when it was written (`at`) or its conversation began (`born`) no earlier than
 * the finding was made (`made`). A finding whose making is not known keeps it, as every finding did.
 *
 * @param {{ at?: any, born?: any, made?: any }} [when] each an ISO time or milliseconds
 */
export function entryBelongs({ at = '', born = '', made = '' } = {}) {
  const ms = (/** @type {any} */ t) => (typeof t === 'number' ? t : Date.parse(String(t || ''))) || 0;

  return Math.max(ms(at), ms(born)) >= ms(made);
}

/** The title a comment's discussion has, from its key alone: a reply and a thread are both `gh`, read as a thread. */
const KEY_TITLE = { '': 'comment', rd: 'draft', gh: 'thread' };

/**
 * The discussion the pull request view draws at the top of its Conversation tab when a link names one the tab has no
 * place for (discussionSpot ''): a comment's that was posted, deleted or lost its card, or one of lines, a file, the
 * change or a bug, which the tab never draws in place. `key` is a comment's (`19`, `rd7`, `gh55`) or, for the
 * others, the conversation's id. Its conversation is the one the link named (`conversation`), while it is still in
 * `conversations`; for a link naming none, the view's for that key (`sessions`), else the last of `conversations`
 * (`{ id, title }`, as listConversations answers) with that key in its title. Answers `{ key, session, title, want }`,
 * `want` as anchorOfTitle reads the title, or null when there is no conversation to open: a discussion drawn
 * without one would start another.
 *
 * @param {any} key
 * @param {{ sessions?: Record<string, string>, conversations?: any[], conversation?: string }} [from]
 */
export function awayOf(key, { sessions = {}, conversations = [], conversation = '' } = {}) {
  const text = String(key || '');
  const rows = (Array.isArray(conversations) ? conversations : []).filter((c) => c?.id);
  const [comment, prefix = '', id] = /^(rd|gh)?(\d+)$/.exec(text) || [];
  const listed = (one) => (one && rows.some((c) => String(c.id) === one) ? one : '');
  let session = listed(String(conversation || ''));

  if (!conversation) {
    session = comment ? String(sessions?.[text] || [...rows].reverse().find((c) => discussionKey(c.title) === text)?.id || '') : listed(text);
  }

  if (!session) {
    return null;
  }
  const title = String(rows.find((c) => String(c.id) === session)?.title || '');
  const want = anchorOfTitle(title) || (comment ? anchorOfTitle(`Discuss ${ KEY_TITLE[prefix] } #${ id }`) : null);

  return {
    key: text, session, title: title || (comment ? `Discuss ${ KEY_TITLE[prefix] } #${ id }` : ''), want,
  };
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
 *
 * @param {any} kept
 * @param {any} lookup
 * @param {any} [want]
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
