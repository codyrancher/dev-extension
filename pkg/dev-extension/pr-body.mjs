/**
 * A pull request's description, as something you can act on rather than read.
 *
 * The column already counted the boxes - "7 of 9 boxes ticked" - and then drew the list with
 * every box greyed out, because that is what a markdown renderer does with a task list: an
 * `<input type="checkbox" disabled>`. So the one piece of a pull request that is a form, and
 * the thing a draft is usually waiting on, was the one piece you had to go to GitHub to touch.
 *
 * Ticking a box means rewriting the description, so the hard part is not the click: it is
 * knowing which `[ ]` in the markdown the box you pressed corresponds to. The renderer's boxes
 * and the source's brackets have to be counted the same way, and the places they can disagree
 * are the interesting ones:
 *
 *   - a fenced code block or an HTML comment (a template's instructions) holding `- [ ]` draws no
 *     box, so it must not be counted;
 *   - a bracket that is not a task item (`[ ]` mid-sentence, `- [x](link)`, a bare `- [ ]`) is not
 *     a box either;
 *   - `- [X]`, `* [ ]`, `+ [x]`, `> - [ ]` and an indented sub-item are all task items.
 *
 * So the source is scanned here with those rules, and the renderer's boxes are numbered in the
 * same order - see `numberTaskBoxes`, which leaves every box dead when the two still disagree. The
 * Nth box the person pressed is then the Nth position this found, and nothing else in the
 * description is touched: the rewrite replaces one character, which is what makes it safe to PUT
 * back a description somebody else may be editing.
 *
 * Plain JavaScript and no imports, so `node --test` loads it directly - see tests/pr-body.test.mjs.
 */

/** A task item, quoted or not: its list markers, a bracket holding a space or an x, and the item's words. */
const TASK = /^((?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])\s+)+\[)([ xX])\]\s+(\S.*)/;
/** A code block's fence, which may open on a list item's own line. */
const FENCE = /^(?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])\s+)*(```+|~~~+)/;

/**
 * Where each task box is in the source, in the order a renderer would draw them.
 *
 * One entry per box: the index of the character inside the brackets, whether it is ticked, and the
 * item's words. Lines the renderer draws as code, or not at all, are skipped.
 */
export function taskPositions(body) {
  const found = [];
  let at = 0;
  let fence = '';
  let comment = false;

  for (const line of String(body || '').split('\n')) {
    const open = FENCE.exec(line);

    if (comment) {
      comment = !line.includes('-->');
    } else if (fence) {
      // Closed by a fence of the same kind, at least as long as the one that opened it.
      if (open && open[1][0] === fence[0] && open[1].length >= fence.length) {
        fence = '';
      }
    } else if (open) {
      fence = open[1];
    } else {
      const task = TASK.exec(line);

      if (task) {
        found.push({ at: at + task[1].length, done: task[2] !== ' ', label: task[3].trim() });
      }
      comment = line.lastIndexOf('<!--') > line.lastIndexOf('-->');
    }
    at += line.length + 1;
  }

  return found;
}

/**
 * The description with its Nth box set to a state, or unchanged when there is no Nth box or it is
 * already so. One character replaced: a rewrite that re-rendered the markdown would also reformat
 * whatever the author wrote.
 *
 * A state rather than a flip, because the description it is written into is read fresh at the
 * moment of writing: somebody else - an agent working the checklist - may have ticked the same box
 * in between, and flipping it then would untick what both of them meant ticked. For the same
 * reason `label`, the words of the box that was pressed, has to be what the Nth box still says:
 * a box added above it since would have the press land on another one, so that throws.
 *
 * @param {string} body
 * @param {number} n
 * @param {boolean} done
 * @param {string} [label]
 * @returns {string}
 */
export function setTask(body, n, done, label = undefined) {
  const text = String(body || '');
  const box = taskPositions(text)[n];

  if (label !== undefined && box?.label !== label) {
    throw new Error('the description has changed on GitHub since it was read here');
  }

  return box && box.done !== !!done ? text.slice(0, box.at) + (done ? 'x' : ' ') + text.slice(box.at + 1) : text;
}

/**
 * The rendered task boxes, numbered and live.
 *
 * A markdown renderer writes `<input type="checkbox" disabled>` for a task item. They are
 * numbered here in document order - the same order `taskPositions` counts - and the `disabled`
 * is dropped, so the column can hand a press back as "box 4". All of them stay `disabled` when they
 * are not, box for box, the ones found in `body`: a press would rewrite some other line on GitHub.
 *
 * Only the boxes a task list produced: the attribute is added to inputs this finds in the
 * rendered HTML, and a description cannot put an `<input>` of its own in, because the renderer
 * escapes raw HTML it does not trust.
 */
export function numberTaskBoxes(html, body) {
  const text = String(html || '');
  const BOX = /<input([^>]*?type="checkbox"[^>]*?)>/g;
  const drawn = [...text.matchAll(BOX)].map((m) => /\schecked\b/.test(m[1]));
  const boxes = taskPositions(body);
  let n = 0;

  if (drawn.length !== boxes.length || drawn.some((done, i) => done !== boxes[i].done)) {
    return text;
  }

  return text.replace(BOX, (whole, attrs) => `<input${ attrs.replace(/\s*disabled(?:="[^"]*")?/g, '') } data-task="${ n++ }">`);
}
