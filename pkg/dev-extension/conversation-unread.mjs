/**
 * Which conversations need the person (conversation-unread.md, 2026-11-27): a workspace's conversation tabs, a
 * discussion on a finding, a thread, a line, a file, a change or a Jira conclusion, alike. Pure, so the workspace
 * page and Next up read the same answer: `tests/workspace-link.test.mjs`.
 *
 * - **question**: the agent is waiting on the person (a question, a permission, a dialog). It stays so until it is
 *   answered; a click does not clear it.
 * - **results**: the agent's turn is the last one and it changed after the person's read mark for that
 *   conversation. A click on it, or typing in it, is reading it; being on screen is not.
 *
 * Read marks are the person's preferences, beside the open discussions: `discussions["conv:<id>"].seenAt` is the
 * conversation's `changedAt` when it was read, so a new agent turn makes it unread again.
 *
 * How far back unread goes depends on what the conversation is. A plain workspace conversation (a tab) almost always
 * ends on the agent's turn, so only what changed after `seenSince` (when this person's marks began) is unread, or
 * every workspace would be. A discussion anchored to something (a finding, a thread, a line, a file, the change, a
 * Jira conclusion) is one the person started to hear an answer: it is unread from its last agent turn until they
 * click on it, looking back DISCUSSION_LOOKBACK_MS. A question waiting on the person counts whatever its age.
 */

/** How far back an anchored discussion's unread answer is still news. */
export const DISCUSSION_LOOKBACK_MS = 14 * 24 * 3600_000;

/**
 * Whether a conversation is a discussion anchored to something: its title (`Discuss comment #12`, `Discuss
 * <path>:<lines>`, `Discuss the change`, `Discuss SURE-1234`), else one the person has open under a comment, else
 * an id whose location is a line (`…-l102`) or a conclusion, for a row that came without its title.
 */
export function isAnchored(row, discussions = {}) {
  if (/^Discuss\b/.test(String(row?.title || ''))) {
    return true;
  }
  if (Object.values(discussions || {}).some((d) => d?.session && d.session === row?.id)) {
    return true;
  }
  const location = (/^p-[^_]+_(.+)-\d+$/.exec(String(row?.id || '')) || [])[1] || '';

  return /-l\d+$/.test(location) || /conclusion$/.test(location);
}

/** The preference key a conversation's read mark is kept under, in `discussions`. */
export const CONV_READ_PREFIX = 'conv:';

/** When the person last read a conversation (its changedAt then), or ''. */
export function conversationReadAt(discussions, id) {
  return String(discussions?.[`${ CONV_READ_PREFIX }${ id }`]?.seenAt || '');
}

/**
 * What a conversation (a row of the conversations document: `{ id, state, event, question, changedAt }`) needs
 * from the person: 'question', 'results' or ''.
 */
export function conversationUnread(row, discussions = {}, since = 0, now = Date.now()) {
  if (!row?.id) {
    return '';
  }
  if (row.state === 'input' || row.question) {
    return 'question';
  }
  if (row.state === 'working' || !row.changedAt) {
    return '';
  }
  // The agent's turn is the last one: it stopped, or stopped and said so (Notification); a session that only
  // started, or the person's message still on its way, is not the agent's answer.
  if (!(['Stop', 'SubagentStop', 'Notification'].includes(row.event) || row.state === 'finished')) {
    return '';
  }
  const changed = Date.parse(row.changedAt) || 0;
  const read = Date.parse(conversationReadAt(discussions, row.id)) || 0;

  const from = isAnchored(row, discussions) ? now - DISCUSSION_LOOKBACK_MS : Number(since) || 0;

  return changed > Math.max(read, from) ? 'results' : '';
}

/**
 * Per workspace, what is waiting: `{ [workspace]: { questions, results, first } }`, each a list of
 * `{ id, title, kind, discussion }` (`discussion` the finding or thread key a discussion is about, from its title),
 * and `first` the one to land on, questions before results, with its `link` (`{ open: 'conversation', focus: id }`,
 * which the page takes to the conversation itself, workspace-link.mjs).
 */
export function unreadByWorkspace(rows, discussions = {}, since = 0, keyOf = () => '', now = Date.now()) {
  const out = {};

  for (const row of Array.isArray(rows) ? rows : []) {
    const kind = conversationUnread(row, discussions, since, now);

    if (!kind || !row.workspace) {
      continue;
    }
    const entry = out[row.workspace] || (out[row.workspace] = { questions: [], results: [], first: null });
    const item = {
      id: row.id, title: row.title || '', kind, discussion: keyOf(row.title || ''),
    };

    (kind === 'question' ? entry.questions : entry.results).push(item);
  }
  for (const entry of Object.values(out)) {
    const first = entry.questions[0] || entry.results[0];

    entry.first = first ? { ...first, link: { open: 'conversation', focus: first.id } } : null;
  }

  return out;
}
