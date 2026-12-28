// The footer's machine cards (M12, M=2's finding on 0.3.10038): Escape on a card's More menu closed the menu, and the
// focus it handed back to the card kept the card up wherever the pointer went; the next row's card then opened on top,
// and the stale one stayed after the pointer left both. One card at a time, and Escape on its menu leaves a card as the
// pointer leaving would. DevPopover itself, compiled and mounted, in the footer's shape: rows whose cards each hold a
// caret with its menu, as MachineCard's split button does.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, mount, flush, key, pointer, click,
} from './sfc-mount-rig.mjs';

const { placeMenu } = await import('../menu-place.mjs');
const { openLayer, depthOf } = await import('../components/layers.ts');
const focus = await import('../components/focus.ts');
const { aimAt, hoverOpen } = await import('../components/hover-open.ts');

const Pop = compile('components/DevPopover.vue', {
  placeMenu, depthOf, openLayer, hoverOpen, aimAt, ...focus,
});
const { h, reactive } = Vue;

mock.timers.enable({ apis: ['setTimeout'] });

/** The list off the footer's item, two machine rows, and each row's card with its caret's menu. */
function footer() {
  const menus = reactive({ alpha: false, beta: false });
  const closes = [];
  const row = (name) => h(Pop, {
    hover: 'cascade', side: 'left', role: 'dialog', 'aria-label': name,
  }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: `row-${ name }` }, name),
    default: () => [
      h('button', { id: `face-${ name }` }, 'Check again'),
      h('button', { id: `caret-${ name }`, onClick: () => (menus[name] = !menus[name]) }, 'More'),
      h(Pop, {
        open: menus[name], anchor: document.getElementById(`caret-${ name }`), onClose: (why) => {
          menus[name] = false;
          closes.push([name, why]);
        },
      }, { default: () => [h('button', { id: `menu-${ name }` }, 'Remove')] }),
    ],
  });
  const shown = mount(() => h(Pop, {
    hover: true, side: 'above', role: 'group', 'aria-label': 'Machines',
  }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: 'item' }, 'All up'),
    default: () => [row('alpha'), row('beta')],
  }));

  return {
    ...shown, menus, closes, $: (id) => document.getElementById(id),
  };
}

const cards = () => [...document.querySelectorAll('[role="dialog"].dev-popover')].map((c) => c.getAttribute('aria-label'));
const cardOf = (name) => document.querySelector(`[role="dialog"][aria-label="${ name }"].dev-popover`);
const menu = () => document.querySelector('[role="menu"].dev-popover');
const list = () => document.querySelector('[role="group"].dev-popover');
const tick = async(ms) => {
  mock.timers.tick(ms);
  await flush();
};

/** The list pinned open and alpha's card up by the pointer, which then rests on the card. */
async function alphaByPointer(ui) {
  click(ui.$('item'));
  await flush();
  pointer(ui.$('row-alpha'), 'pointerenter');
  await tick(300);
  pointer(ui.$('row-alpha'), 'pointerleave');
  pointer(cardOf('alpha'), 'pointerenter');
  await flush();
  assert.deepEqual(cards(), ['alpha']);
}

/** alpha's More, pressed by the pointer: the caret has the focus, the menu is open and the pointer goes into it. */
async function alphaMenu(ui) {
  ui.$('caret-alpha').focus();
  click(ui.$('caret-alpha'));
  await flush();
  assert.ok(menu(), 'its menu');
  pointer(cardOf('alpha'), 'pointerleave');
  ui.$('menu-alpha').focus();
  await tick(1000);
  assert.deepEqual(cards(), ['alpha'], 'the card stays while its menu is open');
}

test('Escape on a card\'s menu leaves the card as the pointer leaving would: it goes once the pointer is not on it', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  await alphaByPointer(ui);
  await alphaMenu(ui);
  key(document.activeElement, 'Escape');
  await flush();
  assert.equal(menu(), null, 'the menu closes');
  assert.deepEqual(ui.closes, [['alpha', 'escape']]);
  assert.equal(document.activeElement, ui.$('caret-alpha'), 'the focus back on its caret');
  await tick(250);
  assert.deepEqual(cards(), [], 'and the card goes, as on a mouse-out');
  assert.ok(list(), 'the list, pinned, stays');
});

test('Escape on the menu with the pointer back on the card keeps it until the pointer leaves', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  await alphaByPointer(ui);
  await alphaMenu(ui);
  pointer(cardOf('alpha'), 'pointerenter');
  key(document.activeElement, 'Escape');
  await tick(1000);
  assert.deepEqual(cards(), ['alpha']);
  pointer(cardOf('alpha'), 'pointerleave');
  await tick(250);
  assert.deepEqual(cards(), []);
});

test('a card opened from the keyboard stays after Escape on its menu, with the focus on its caret', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  click(ui.$('item'));
  await flush();
  ui.$('row-alpha').focus();
  key(ui.$('row-alpha'), 'ArrowLeft');
  await flush();
  assert.equal(document.activeElement, ui.$('face-alpha'));
  ui.$('caret-alpha').focus();
  click(ui.$('caret-alpha'), 0);
  await flush();
  ui.$('menu-alpha').focus();
  key(document.activeElement, 'Escape');
  await tick(1000);
  assert.equal(menu(), null);
  assert.deepEqual(cards(), ['alpha'], 'pinned by the key');
  assert.equal(document.activeElement, ui.$('caret-alpha'));
});

test('one card at a time: the next row\'s card takes the place of one its focus held', async(t) => {
  const ui = footer();

  t.after(() => ui.unmount());
  await alphaByPointer(ui);
  ui.$('caret-alpha').focus();
  pointer(cardOf('alpha'), 'pointerleave');
  await tick(1000);
  assert.deepEqual(cards(), ['alpha'], 'held by the focus on its caret, as a keyboard user\'s is');
  pointer(ui.$('row-beta'), 'pointerenter');
  await tick(300);
  assert.deepEqual(cards(), ['beta'], 'never two');
  pointer(ui.$('row-beta'), 'pointerleave');
  await tick(250);
  assert.deepEqual(cards(), [], 'and nothing left once the pointer goes');
  assert.ok(list());
  // The row whose card went opens it again when the pointer comes back.
  pointer(ui.$('row-alpha'), 'pointerenter');
  await tick(300);
  assert.deepEqual(cards(), ['alpha']);
});

test('Escape on a menu in the list itself, not in a card, leaves the list the focus opened', async(t) => {
  const open = Vue.ref(false);
  const shown = mount(() => h(Pop, { hover: true, side: 'above', role: 'group' }, {
    trigger: ({ attrs }) => h('button', { ...attrs, id: 'list-item' }, 'All up'),
    default: () => [
      h('button', { id: 'list-caret', onClick: () => (open.value = !open.value) }, 'More'),
      h(Pop, {
        open: open.value, anchor: document.getElementById('list-caret'), onClose: () => (open.value = false),
      }, { default: () => [h('button', { id: 'list-menu-row' }, 'Remove')] }),
    ],
  }));

  t.after(() => shown.unmount());
  document.getElementById('list-item').focus();
  await tick(300);
  assert.ok(list(), 'a preview, on focus');
  document.getElementById('list-caret').focus();
  click(document.getElementById('list-caret'));
  await flush();
  document.getElementById('list-menu-row').focus();
  key(document.activeElement, 'Escape');
  await tick(1000);
  assert.equal(menu(), null);
  assert.equal(document.activeElement, document.getElementById('list-caret'));
  assert.ok(list(), 'the focus on its caret still holds it');
});
