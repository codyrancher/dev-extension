// Two primitives from the designer's review of 0.3.10040.
// B4, UiToast: at 1440 a toast that waits to be closed sat over the footer's Mem and Disk meters, because no bottom
// counted the footer, and on a phone a centered toast was half the screen wide (placed at 50% with no width, it shrank
// to the half right of its left edge): five words on four lines. Every bottom now stands on --dev-footer-h, which
// AppShell keeps on the document while it draws a footer, and a centered toast is as wide as its words.
// B5, DevPopover: the footer's list of six machines turning unreachable while it was open grew its rows and ran down
// over the item that opened it, because it was placed on open and again only on a scroll or a resize of the window.
// It is placed again whenever its panel changes size, and stops watching when it closes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, mount, flush, read,
} from './sfc-mount-rig.mjs';

const { placeMenu } = await import('../menu-place.mjs');
const { openLayer, depthOf } = await import('../components/layers.ts');
const { hoverOpen } = await import('../components/hover-open.ts');

const { h, reactive } = Vue;

test('every toast stands on the footer, and a centered one is as wide as its words within the window (B4)', () => {
  const css = read('ui/base/UiToast.vue').split('<style')[1];
  const bottoms = [...css.matchAll(/\bbottom:\s+([^;]+);/g)].map((m) => m[1]);
  const base = /\n\.ui-toast \{([\s\S]*?)\n {2}&--offset-bar/.exec(css)?.[1] || '';

  assert.equal(bottoms.length, 4, 'the centered toast, above a bar, at the end, and at the end on a phone');
  for (const bottom of bottoms) {
    assert.match(bottom, /^calc\(.*\+ var\(--dev-footer-h, 0px\) \+ env\(safe-area-inset-bottom, 0px\)\)$/, bottom);
  }
  assert.match(base, /\n {2}width:\s+max-content;/);
  assert.match(base, /\n {2}max-width:\s+min\(720px, calc\(100vw - 2 \* var\(--dev-space-4, 16px\)\)\);/);
  assert.match(base, /\n {2}left:\s+50%;/);
  assert.match(base, /transform:\s+translateX\(-50%\);/);
});

const Pop = compile('components/DevPopover.vue', {
  placeMenu, depthOf, openLayer, hoverOpen,
});

/** ResizeObservers as the popover makes them: what each watches, and whether it was let go. */
function observers(t) {
  const made = [];
  const was = globalThis.ResizeObserver;

  globalThis.ResizeObserver = class {
    constructor(cb) {
      this.cb = cb;
      this.watched = [];
      this.gone = false;
      made.push(this);
    }

    observe(el) {
      this.watched.push(el);
    }

    disconnect() {
      this.gone = true;
    }
  };
  t.after(() => {
    globalThis.ResizeObserver = was;
  });

  return made;
}

/** A list over an item at the window's foot, whose panel measures `size.height`. */
function list(t, size) {
  const rect = HTMLElement.prototype.getBoundingClientRect;

  HTMLElement.prototype.getBoundingClientRect = function() {
    if (this.id === 'item') {
      return {
        top: 700, bottom: 724, left: 900, right: 1000, width: 100, height: 24,
      };
    }
    if (this.classList.contains('dev-popover')) {
      return {
        top: 0, bottom: size.height, left: 0, right: 300, width: 300, height: size.height,
      };
    }

    return rect.call(this);
  };
  t.after(() => {
    HTMLElement.prototype.getBoundingClientRect = rect;
  });
  const state = reactive({ open: false });
  const item = document.createElement('button');

  item.id = 'item';
  document.body.appendChild(item);
  const shown = mount(() => h(Pop, {
    open: state.open, anchor: item, side: 'above', role: 'group', 'aria-label': 'Machines', onClose: () => (state.open = false),
  }, { default: () => [h('div', 'rows')] }));

  t.after(() => {
    shown.unmount?.();
    item.remove();
  });

  return { state, panel: () => document.querySelector('[role="group"].dev-popover') };
}

test('a list whose rows grow while it is open is placed again, still above its item (B5)', async(t) => {
  const made = observers(t);
  const size = { height: 120 };
  const ui = list(t, size);

  ui.state.open = true;
  await flush();
  const top = () => parseFloat(ui.panel().style.top);
  const opened = top();

  assert.ok(opened + 120 <= 700, `above the item: ${ opened }`);
  assert.equal(made.length, 1, 'it watches its size');
  assert.deepEqual(made[0].watched, [ui.panel()]);
  // Six rows each take a line more.
  size.height = 166;
  made[0].cb([]);
  await flush();
  assert.equal(top(), opened - 46, 'moved up by what it grew');
  assert.ok(top() + 166 <= 700, 'and still clear of its item');
  ui.state.open = false;
  await flush();
  assert.equal(made[0].gone, true, 'closed: no longer watched');
  ui.state.open = true;
  await flush();
  assert.equal(made.length, 2, 'opened again: watched again');
  assert.equal(made[0].gone, true);
  assert.equal(made[1].gone, false);
});
