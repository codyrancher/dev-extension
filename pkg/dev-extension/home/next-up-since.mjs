// What changed on a pull request since the person's last review, counted for a Next up card's prep line
// ("6 commits · 3 replies since your review", next-up.mjs PREP_LINE). Pure; moved here from the retired decision
// sheets (next-up-sheets.mjs) when Next up stopped resolving anything on a card (nextup-workspace-modal.md §0).
const lower = (text) => String(text || '').trim().toLowerCase();
const time = (when) => Date.parse(when || '') || 0;

/** The first `max` lines of a text and whether there was more. */
function clampLines(text, max) {
  const lines = String(text || '').replace(/\s+$/, '').split('\n');

  return { text: lines.slice(0, max).join('\n'), more: lines.length > max };
}

/** `path:line`, the path shortened from the front so its end shows. */
function placeOf(path, line, max = 64) {
  const p = String(path || '');
  const short = p.length > max ? `…${ p.slice(p.length - max + 1) }` : p;

  return short ? `${ short }${ line ? `:${ line }` : '' }` : '';
}

/** A comment's first two lines, as plain text. */
const twoLines = (body) => clampLines(String(body || '').trim(), 2).text;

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
