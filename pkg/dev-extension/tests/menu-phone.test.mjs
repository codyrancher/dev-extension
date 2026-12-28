// One menu on a phone: UiMenu's rows are the action sheet's, with a title and Cancel, and a menu a page opens along the
// bottom of the screen is framed the same way.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, stub, mount, flush, key,
} from './sfc-mount-rig.mjs';

const { openLayer, depthOf, pressBegan } = await import('../components/layers.ts');
const focus = await import('../components/focus.ts');
const { h } = Vue;

Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.isConnected ? this.parentElement : null; } });

const CliMark = { props: ['mark'], render() { return h('svg', { 'data-mark': this.mark.label }); } };
const DevPopover = compile('components/DevPopover.vue', {
  ...focus, depthOf, openLayer, placeMenu: () => ({ left: 0, top: 0 }), hoverOpen: () => ({ enter() {}, leave() {}, cancel() {} }), aimAt: () => () => {},
});
const UiActionSheet = compile('ui/base/UiActionSheet.vue', {
  ...focus, depthOf, openLayer, pressBegan, CliMark, UiBadge: stub('UiBadge'),
});
const menu = (narrow) => compile('components/ui/SMenu.vue', {
  NarrowMixin: { data: () => ({ narrow }) }, CliMark, UiActionSheet, DevPopover, UiIcon: { props: ['name'], render() { return h('i', { class: this.name }); } },
});

const ROWS = [
  { id: 'rename', label: 'Rename', icon: 'edit' },
  { id: 'fork', label: 'Fork', description: 'A copy of it', note: '2 left', noteTone: 'asking' },
  { divider: true },
  { id: 'group', caption: 'For good' },
  { id: 'cli', label: 'Another', mark: { label: 'Other', path: 'M0 0' } },
  { id: 'remove', label: 'Delete', icon: 'icon-trash', danger: true },
  { id: 'wait', label: 'Wait', disabled: true },
];
let page;

afterEach(() => page.unmount());

/** The menu for `ROWS`, opened from its own control; `picked` is what it said. */
async function opened(narrow, more = {}) {
  const Menu = menu(narrow);
  const picked = [];

  page = mount(() => h(Menu, { items: ROWS, ariaLabel: 'Actions for demo', value: 'fork', ...more, onSelect: (id) => picked.push(id) }));
  const control = page.host.querySelector('button');

  control.focus();
  control.click();
  await flush(20);

  return { control, picked };
}

const row = (id) => document.querySelector(`[data-testid="ui-action-sheet-${ id }"]`);

test('on a phone the rows are an action sheet, with everything the menu says of each', async() => {
  await opened(true);
  assert.equal(document.querySelector('.dev-popover'), null);
  assert.equal(document.querySelector('.ui-action-sheet h2').textContent.trim(), 'Actions for demo');
  assert.deepEqual([...document.querySelectorAll('.ui-action-sheet__row')].map((el) => el.textContent.trim()), ['Rename', 'ForkA copy of it2 left', 'Another', 'Delete', 'Wait', 'Cancel']);
  assert.equal(document.querySelectorAll('.ui-action-sheet [role="separator"]').length, 1);
  assert.equal(row('cli').closest('.ui-action-sheet__item').previousElementSibling.textContent.trim(), 'For good');
  assert.ok(row('cli').querySelector('[data-mark="Other"]'));
  assert.ok(row('rename').querySelector('.icon-edit'));
  assert.ok(row('fork').querySelector('i.ui-action-sheet__icon:not(.ui-action-sheet__check)'), 'no glyph of its own keeps the others\' column');
  assert.equal(row('fork').getAttribute('aria-current'), 'true');
  assert.ok(row('remove').className.includes('--danger'));
});

test('the sheet is headed by what the rows are about, and not by what its control is called', async() => {
  const { control } = await opened(true, { ariaLabel: 'More for demo', sheetTitle: 'demo' });

  assert.equal(document.querySelector('.ui-action-sheet h2').textContent.trim(), 'demo');
  assert.equal(control.getAttribute('aria-label'), 'More for demo');
});

test('a row picked says so once and gives the focus back; Cancel and Escape say nothing', async() => {
  const { control, picked } = await opened(true);

  row('wait').click();
  assert.deepEqual(picked, [], 'a row that waits on something');
  row('rename').click();
  await flush();
  assert.deepEqual([picked, document.querySelector('.ui-action-sheet'), document.activeElement === control], [['rename'], null, true]);
  for (const shut of [() => row('cancel').click(), () => key(document.activeElement, 'Escape')]) {
    control.click();
    await flush(20);
    assert.ok(row('cancel'));
    shut();
    await flush();
    assert.deepEqual([picked.length, row('cancel'), document.activeElement === control], [1, null, true]);
  }
});

test('on a desktop it is the menu it was, its glyphs named as the font names them', async() => {
  const { picked } = await opened(false);
  const rows = [...document.querySelectorAll('.dev-popover [role="menuitem"]')];

  assert.equal(document.querySelector('.ui-action-sheet'), null);
  assert.deepEqual(rows.map((el) => el.querySelector('i')?.className || ''), ['icon-edit', '', '', 'icon-trash', '']);
  rows[0].click();
  assert.deepEqual(picked, ['rename']);
});

test('a menu a page opens as a sheet has its name over it and Cancel under it; a dialog draws its own head', async() => {
  const closed = [];
  const at = Vue.reactive({ role: 'menu', sheet: true });

  page = mount(() => h(DevPopover, {
    open: true, anchor: document.body, ...at, 'aria-label': 'Choose a state', onClose: (why) => closed.push(why),
  }, () => h('button', { id: 'any' }, 'Any state')));
  await flush();
  const words = () => document.querySelector('.dev-popover').textContent.replace(/\s+/g, ' ').trim();

  assert.equal(words(), 'Choose a stateAny state Cancel');
  document.querySelector('[data-testid="dev-popover-cancel"]').click();
  assert.deepEqual(closed, ['cancel']);
  at.role = 'dialog';
  await flush();
  assert.equal(words(), 'Any state');
  Object.assign(at, { role: 'menu', sheet: false });
  await flush();
  assert.equal(words(), 'Any state', 'nor beside its control');
});
