// Finding text in lines of code that are already highlighted, and marking where it is.
//
// The lines of a diff arrive as syntax-highlighted HTML (components/pr/diff.ts), so a match has to
// be found in the plain text and then marked in the HTML without breaking the spans the
// highlighter put around keywords and strings. A `<mark>` that opened inside one span and closed
// inside the next would be mended by the browser into something else entirely, so a mark is
// closed before every tag it meets and opened again after it.
//
// Pure and import-free, so node tests load it as it is (tests/code-search.test.mjs).

/**
 * Every place `query` occurs in each row's text, in row order.
 *
 * Smart case, the way an editor's search is: all lower case matches any case, and a capital in the
 * query means the case matters. Matches in one row do not overlap.
 *
 * @param {{ text?: string }[]} rows
 * @param {string} query
 * @returns {{ row: number, start: number, end: number }[]}
 */
export function findInRows(rows, query) {
  const needle = String(query || '');

  if (!needle.trim()) {
    return [];
  }
  const exact = needle !== needle.toLowerCase();
  const want = exact ? needle : needle.toLowerCase();
  const out = [];

  (rows || []).forEach((row, i) => {
    const text = String(row?.text ?? '');
    const hay = exact ? text : text.toLowerCase();
    let from = 0;

    while (from <= hay.length - want.length) {
      const at = hay.indexOf(want, from);

      if (at < 0) {
        break;
      }
      out.push({ row: i, start: at, end: at + want.length });
      from = at + want.length;
    }
  });

  return out;
}

const TOKEN = /<[^>]*>|&(?:#\d+|#x[0-9a-f]+|[a-z]+);|[^<&]|&/gi;

/**
 * `html` with each of `ranges` wrapped in a `<mark>`, the one at `current` marked `class="is-current"`.
 *
 * Ranges are offsets into the line's plain text, as `findInRows` gives them, and an entity
 * (`&lt;`) is one character of it. Tags are passed through untouched and never counted.
 *
 * @param {string} html Escaped and highlighted, as highlightLines makes it.
 * @param {{ start: number, end: number }[]} ranges In order, not overlapping.
 * @param {number} [current] The index into `ranges` of the match that is the current one.
 * @returns {string}
 */
export function markHtml(html, ranges, current = -1) {
  const marks = (ranges || []).filter((r) => r && r.end > r.start);

  if (!marks.length) {
    return String(html ?? '');
  }
  const open = (n) => (n === current ? '<mark class="is-current">' : '<mark>');
  let out = '';
  let pos = 0;
  let at = 0;
  let marking = false;
  let token;

  TOKEN.lastIndex = 0;
  while ((token = TOKEN.exec(String(html ?? ''))) !== null) {
    const t = token[0];

    if (t.startsWith('<')) {
      // Never across a tag: shut it, pass the tag, open it again.
      out += marking ? `</mark>${ t }${ open(at) }` : t;
      continue;
    }
    while (at < marks.length && marks[at].end <= pos) {
      at++;
    }
    if (!marking && at < marks.length && pos >= marks[at].start) {
      out += open(at);
      marking = true;
    }
    out += t;
    pos++;
    if (marking && pos >= marks[at].end) {
      out += '</mark>';
      marking = false;
      at++;
    }
  }
  if (marking) {
    out += '</mark>';
  }

  // An empty mark is what closing round a tag at a match's edge leaves; it marks nothing.
  return out.replace(/<mark(?: class="is-current")?><\/mark>/g, '');
}
