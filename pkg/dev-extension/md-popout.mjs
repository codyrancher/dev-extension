// A way out of a comment, for the parts of one that do not fit in it.
//
// A review comment is a column a few hundred pixels wide and the things people put in them are
// not: a fifteen-row table of "comment" against "what changed", a stack trace, a diff pasted
// into a fence. Those get a horizontal scrollbar at the bottom of the comment and are read a
// third of a screen at a time, scrolling back and forth to keep a row's two halves together -
// which is the one reading posture a table is meant to prevent.
//
// So anything inside a comment that does not fit gets a button in its corner, and the button
// opens it over the page at full width.
//
// WHY THIS IS DOM RATHER THAN A COMPONENT. The bodies are `v-html` - markdown rendered to a
// string and handed to the browser - so there is no component tree inside one to put a button
// in. A directive would mean registering it on each of the dozen components that render a
// comment; this is one call per page instead (see `watchPopouts`), and it re-scans when the
// page changes, so a comment loaded later is covered without anybody remembering to say so.
//
// What it opens is a DevModal all the same, mounted on its own because a module function has no
// parent to render one from. It was a dialog built here by hand at a z-index under the dialogs
// these comments are usually read in, so it opened behind the pull request it came from, and its
// Escape closed that instead and left this one stranded on the page.
import { createApp, h } from 'vue';
import DevModal from './components/DevModal.vue';

/** What inside a comment is worth opening larger. Everything else wraps. */
const CANDIDATES = '.md-body table, .md-body pre, .comment-body table, .comment-body pre';

/** Marks a node this has already dealt with, so a re-scan is idempotent. */
const DONE = 'data-popout';

/** The one stylesheet, made on first use. */
const SHEET_ID = 'dev-md-popout';

const CSS = `
.md-pop {
  position:   relative;
  overflow-x: auto;
  max-width:  100%;
}
/* Room for the button, so it never sits on the first row's text. */
.md-pop--wide { padding-top: 22px; }
.md-pop__btn {
  position:      absolute;
  top:           0;
  right:         0;
  z-index:       2;
  display:       inline-flex;
  align-items:   center;
  gap:           4px;
  min-height:    0;
  padding:       2px 6px;
  border:        1px solid var(--border, #444);
  border-radius: var(--dev-r-xs, 4px);
  background:    var(--box-bg, #222);
  color:         var(--body-text, #eee);
  font-size:     10px;
  font-weight:   600;
  letter-spacing: .04em;
  text-transform: uppercase;
  cursor:        pointer;
  opacity:       .65;
}
.md-pop__btn:hover,
.md-pop__btn:focus-visible { opacity: 1; border-color: var(--link, #3d98d3); color: var(--link, #3d98d3); }

/* The thing itself, at whatever width it wants now that it has the page. */
.md-popover__body table { border-collapse: collapse; }
.md-popover__body th,
.md-popover__body td {
  border:  1px solid var(--border, #444);
  padding: 4px 10px;
}
.md-popover__body pre {
  margin:      0;
  white-space: pre;
}
`;

function sheet() {
  if (document.getElementById(SHEET_ID)) {
    return;
  }
  const el = document.createElement('style');

  el.id = SHEET_ID;
  el.textContent = CSS;
  document.head.appendChild(el);
}

/**
 * Whether this is wider than the room it has.
 *
 * Measured against the comment's own width rather than the node's parent: by the time this
 * runs the node may already be in a scroller of its own, where the parent is as wide as the
 * content and nothing ever looks too big.
 */
function overflows(node, within) {
  const room = within?.clientWidth || node.parentElement?.clientWidth || 0;

  return room > 0 && node.scrollWidth > room + 4;
}

/**
 * The thing, over the page: a DevModal of its own, taken down when it closes.
 *
 * In the Focus view's look when the comment was in that view, the way the view's own dialogs are.
 */
function openOver(html, label, focus) {
  sheet();

  const host = document.createElement('div');
  const app = createApp({
    render: () => h(DevModal, {
      title: label, size: 'large', padded: true, focus, onClose: shut,
    }, {
      // Already rendered markdown that was sanitised on the way in, handed over as it is.
      default: () => h('div', { class: 'md-popover__body', innerHTML: html }),
    }),
  });

  function shut() {
    app.unmount();
  }

  app.mount(host);
}

/** One pass: give everything that does not fit a way out, and take it back from what now does. */
export function scanPopouts(root) {
  if (!root?.querySelectorAll) {
    return;
  }
  sheet();

  for (const node of root.querySelectorAll(CANDIDATES)) {
    const body = node.closest('.md-body, .comment-body');
    const already = node.parentElement?.classList?.contains('md-pop');

    if (!overflows(node, body)) {
      continue;
    }
    if (already) {
      node.parentElement.classList.add('md-pop--wide');
      continue;
    }

    const wrap = document.createElement('div');

    wrap.className = 'md-pop md-pop--wide';
    wrap.setAttribute(DONE, node.tagName.toLowerCase());
    node.parentElement.insertBefore(wrap, node);
    wrap.appendChild(node);

    const button = document.createElement('button');

    button.type = 'button';
    button.className = 'md-pop__btn';
    button.title = 'Open this over the page';
    button.textContent = '⤢ Open';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openOver(node.outerHTML, node.tagName === 'TABLE' ? 'Table' : 'Block', !!wrap.closest('.dev-focus'));
    });
    wrap.appendChild(button);
  }
}

/**
 * Keep a page's comments covered, including the ones that arrive later.
 *
 * Called once from a page's `mounted` with its own element. Scanning costs a `querySelectorAll`
 * and a width read per candidate, so it is held to one pass per frame however many mutations
 * land in it - a comment list redrawing row by row would otherwise scan once per row.
 *
 * Returns the stop, for `beforeUnmount`.
 */
export function watchPopouts(root) {
  if (!root || typeof MutationObserver === 'undefined') {
    return () => {};
  }
  let queued = false;
  const pass = () => {
    queued = false;
    try {
      scanPopouts(root);
    } catch { /* a scan that throws must not take the page with it */ }
  };
  const soon = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(pass);
    }
  };

  const watcher = new MutationObserver(soon);

  watcher.observe(root, { childList: true, subtree: true });
  soon();

  return () => watcher.disconnect();
}
