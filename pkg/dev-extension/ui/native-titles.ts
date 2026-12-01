// Workbench draws every hover text itself (the person, 2026-12-01: replace the browser's tooltips with our own).
// Our own templates never write a `title` (tests/no-native-tooltips.test.mjs); this takes the ones that arrive in
// markup we do not write - a Rancher component's (vue-select's "Clear Selected"), HTML rendered from GitHub or Jira,
// an SVG's `<title>` - inside Workbench's pages and dialogs, and draws each with the tooltip directive instead.
import { tipOn } from './tips';

/** Workbench's own surfaces: the shell (AppShell) and what it teleports to the body, dialogs and popovers. */
const OURS = '.ui-shell, .dev-modal, .dev-popover';

function tip(el: Element, text: string): void {
  // The name it had from the title, kept for an element with nothing else to be called by.
  if (!el.getAttribute('aria-label') && !el.textContent?.trim()) {
    el.setAttribute('aria-label', text);
  }
  tipOn(el, text);
}

function adopt(el: Element): void {
  if (el.tagName === 'IFRAME' || !el.closest(OURS)) {
    return; // An iframe's title is its name, not a tooltip; outside Workbench is Rancher's own page.
  }
  if (el.tagName.toLowerCase() === 'title' && el.parentElement?.tagName.toLowerCase() === 'svg') {
    const svg = el.parentElement;
    const text = el.textContent?.trim() || '';

    el.remove();
    if (text) {
      tip(svg, text);
    }

    return;
  }
  const text = el.getAttribute('title');

  if (text === null) {
    return;
  }
  el.removeAttribute('title');
  if (text.trim()) {
    tip(el, text);
  }
}

function sweep(node: Node): void {
  if (node instanceof Element) {
    if (node.hasAttribute('title') || node.tagName.toLowerCase() === 'title') {
      adopt(node);
    }
    node.querySelectorAll('[title], svg > title').forEach(adopt);
  }
}

/** From now until the stop: every native tooltip inside Workbench, present or to come, becomes Workbench's own. */
export function adoptNativeTitles(): () => void {
  if (typeof MutationObserver === 'undefined' || !document.body) {
    return () => undefined;
  }
  sweep(document.body);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        sweep(record.target);
      } else {
        record.addedNodes.forEach(sweep);
      }
    }
  });

  observer.observe(document.body, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['title'],
  });

  return () => observer.disconnect();
}
