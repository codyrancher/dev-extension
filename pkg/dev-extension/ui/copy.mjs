// One way to copy, for every copy control (UiCopyButton, UiCopyText, the corners UiRichText puts on code and quotes):
// the clipboard first, and where it refuses (a page not served over https, a denied permission, a browser without the
// API), the content selected so the person can copy it themselves. Pure DOM, no Vue, so node tests run it in jsdom.

/** What a person presses to copy a selection, on the machine `platform` (navigator.platform) names. */
export function copyKeys(platform = '') {
  return /Mac|iPhone|iPad|iPod/i.test(platform) ? '⌘C' : 'Ctrl+C';
}

/**
 * What a copy control says for a moment after a press, and a screen reader with it. A screen that cannot hover has no
 * copy key to name: its selection's own menu copies, opened by a long press.
 */
export function copyStatus(outcome, platform = '', touch = false) {
  switch (outcome) {
  case 'copied': return 'Copied';
  case 'selected': return touch ? 'Selected: long-press it to copy' : `Selected: press ${ copyKeys(platform) } to copy`;
  case 'failed': return 'Could not copy';
  default: return '';
  }
}

/** Select everything inside `el`. False when there is no element, or no selection to make. */
export function selectContents(el) {
  const doc = el?.ownerDocument;
  const selection = doc?.getSelection?.();

  if (!selection) {
    return false;
  }
  const range = doc.createRange();

  range.selectNodeContents(el);
  selection.removeAllRanges();
  selection.addRange(range);

  return true;
}

/**
 * Put `text` on the clipboard: 'copied'. Where the clipboard refuses, `focus` takes the focus first (a key press then
 * copies the page's selection, not a composer's empty one) and `select`'s contents are selected: 'selected', or
 * 'failed' with nothing to select.
 */
export async function copyOrSelect(text, { select = null, focus = null, clipboard = globalThis.navigator?.clipboard } = {}) {
  try {
    await clipboard.writeText(text);

    return 'copied';
  } catch {
    focus?.focus?.({ preventScroll: true });

    return select && selectContents(select) ? 'selected' : 'failed';
  }
}

/**
 * What a block copies: the source its markup carries in `data-copy` (a fenced block's code without its fences and
 * language, a quote without its `>` markers), else its text as drawn.
 */
export function blockCopyText(el) {
  const source = el?.getAttribute?.('data-copy');

  if (typeof source === 'string') {
    return source;
  }
  if (el?.tagName !== 'PRE' && typeof el?.innerText === 'string') {
    return el.innerText;
  }

  return el?.textContent || '';
}

/**
 * Put a corner copy control on every code block and every quote not inside another quote under `root`: each is
 * wrapped in a `[data-copy-block]` box (positioned, so the control stays in the corner while a long line scrolls),
 * with an empty slot ahead of it, and `mount(slot, { kind, label, text, select })` draws the control there. A block
 * already wrapped is left as it is. Answers the slots made.
 */
export function decorateCopyBlocks(root, mount) {
  const made = [];

  if (!root?.querySelectorAll) {
    return made;
  }
  for (const el of [...root.querySelectorAll('pre, blockquote')]) {
    const outer = el.parentElement?.closest('blockquote');

    if (el.parentElement?.hasAttribute('data-copy-block') || (el.tagName === 'BLOCKQUOTE' && outer && root.contains(outer))) {
      continue;
    }
    const kind = el.tagName === 'PRE' ? 'code' : 'quote';
    const doc = el.ownerDocument;
    const box = doc.createElement('div');
    const slot = doc.createElement('span');

    box.className = 'ui-copy-block';
    box.setAttribute('data-copy-block', kind);
    slot.className = 'ui-copy-slot';
    el.replaceWith(box);
    box.append(slot, el);
    mount(slot, {
      kind,
      label:  kind === 'code' ? 'Copy code' : 'Copy quote',
      text:   () => blockCopyText(el),
      select: () => el,
    });
    made.push(slot);
  }

  return made;
}
