// A diff's rows with the stretches of the file between its hunks, folded or opened.
//
// A hunk is three lines of context either side of a change, and the question a reviewer asks
// most is what the rest of the function looks like. The pull request tab answered it with an
// "Expand" row between hunks that loads the file and puts the hidden lines back; the review of a
// workspace's branch needs the same thing. So the rows are built here, once, for both: the tab
// keeps its hunks and its file contents, and asks this for the rows to draw.
//
// Pure and import-free, so node tests load it as it is (tests/diff-gaps.test.mjs).

/** How many hidden lines one "Show more" opens. */
export const GAP_CHUNK = 20;

/**
 * The rows of a diff, with an `expand` row wherever lines are hidden.
 *
 * `hunks` are components/pr/diff.ts's `parseHunks` output. `content` is the file on the new side,
 * one string per line, once it has been read; until then the stretch after the last hunk has no
 * known end and its row says so (`count: null`). Opened lines are context rows numbered on both
 * sides, the old side shifted by whatever the hunks before it added or removed.
 *
 * `expanded` says how much of each gap (by its `gapId`) is open: a Set opens a gap whole, a Map
 * opens that many lines of it - the ones next to the hunk below it, or for the stretch after the
 * last hunk the ones next to the hunk above - and Infinity is the whole gap. What is still hidden
 * stays an `expand` row with the count that is left.
 *
 * `expandable` is false for a file there is nothing more of to read: one that was removed, or one
 * that was added and so is all in its one hunk already.
 *
 * @param {{ oldStart: number, newStart: number, oldNext: number, newNext: number, rows: object[] }[]} hunks
 * @param {{ path: string, expandable?: boolean, content?: string[] | null, expanded?: Set<string> | Map<string, number> }} options
 * @returns {{ type: string, oldN: number | null, newN: number | null, text: string, gapId?: string, count?: number | null, deltaOld?: number }[]}
 */
export function withGaps(hunks, {
  path, expandable = true, content = null, expanded = new Set(),
}) {
  if (!hunks?.length) {
    return [];
  }
  const lines = Array.isArray(content) ? content : null;
  const opened = (gapId) => (expanded instanceof Map ? (expanded.get(gapId) || 0) : (expanded?.has?.(gapId) ? Infinity : 0));
  const rows = [];
  let nextOld = 1;
  let nextNew = 1;

  const context = (from, to, deltaOld) => {
    for (let n = from; n <= to; n++) {
      rows.push({
        type: 'ctx', oldN: n + deltaOld, newN: n, text: lines[n - 1] ?? '',
      });
    }
  };

  const pushGap = (endNew, deltaOld, { unknownEnd = false, last = false } = {}) => {
    if (!expandable) {
      return;
    }
    const startNew = nextNew;
    const count = unknownEnd ? null : endNew - startNew + 1;

    if (!unknownEnd && count <= 0) {
      return;
    }
    const gapId = `${ path }@${ startNew }`;
    const shown = unknownEnd || !lines ? 0 : Math.min(opened(gapId), count);
    const fold = (left) => rows.push({
      type: 'expand', oldN: null, newN: null, text: '', gapId, count: left, deltaOld,
    });

    if (!shown) {
      fold(count);
    } else if (shown >= count) {
      context(startNew, endNew, deltaOld);
    } else if (last) {
      // After the last hunk: open downwards from it.
      context(startNew, startNew + shown - 1, deltaOld);
      fold(count - shown);
    } else {
      // Before a hunk: open upwards from it, the lines nearest the change first.
      fold(count - shown);
      context(endNew - shown + 1, endNew, deltaOld);
    }
  };

  for (const h of hunks) {
    pushGap(h.newStart - 1, h.oldStart - h.newStart);
    rows.push(...h.rows);
    nextOld = h.oldNext;
    nextNew = h.newNext;
  }
  if (lines) {
    let len = lines.length;

    // A file that ends in a newline splits into one empty string more than it has lines.
    if (len && lines[len - 1] === '') {
      len--;
    }
    pushGap(len, nextOld - nextNew, { last: true });
  } else {
    pushGap(0, nextOld - nextNew, { unknownEnd: true, last: true });
  }

  return rows;
}

/** What an expand row says: how much it opens, or that it opens the rest of the file. */
export function gapLabel(row) {
  if (row?.count == null) {
    return 'Show the rest of the file';
  }
  if (row.count > GAP_CHUNK) {
    return `Show ${ GAP_CHUNK } more lines`;
  }

  return `Show ${ row.count } hidden line${ row.count === 1 ? '' : 's' }`;
}

/** The second action of an expand row, when one press would not open it all: '' when there is none. */
export function gapAllLabel(row) {
  return row?.count != null && row.count > GAP_CHUNK ? `Show all ${ row.count }` : '';
}
