// The keyboard's place around what opens over the page (components/focus.ts): dialogs, a phone's action sheet and
// popovers, as they ship, mounted together. Tab never leaves the top one; closing it, however it closes, puts the focus
// on what opened it, or on the nearest thing still there, and never on the page's body.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, stub, mount, flush, key,
} from './sfc-mount-rig.mjs';
import { modalStack } from '../components/modal-stack.ts';
import { shown } from '../components/dialog-stack.mjs';

const { openLayer, depthOf, pressBegan } = await import('../components/layers.ts');
const focus = await import('../components/focus.ts');
const { h, reactive } = Vue;
const noTeleport = { placeMenu: () => ({ left: 0, top: 0 }) };

// jsdom lays nothing out: an element is drawn when it is in the document.
Object.defineProperty(window.HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.isConnected ? this.parentElement : null; } });

// Nor does it refuse a disabled button the focus, as a browser does.
const { focus: take } = window.HTMLElement.prototype;

window.HTMLElement.prototype.focus = function(...args) {
  return this.disabled ? undefined : take.apply(this, args);
};

const DevModal = compile('components/DevModal.vue', {
  RcButton: stub('RcButton', { tag: 'button' }), markRaw: Vue.markRaw, ...focus, depthOf, openLayer, pressBegan, modalStack, isNarrow: () => false, visibleInsets: () => ({ top: 0, bottom: 0 }), dialogHistory: () => null, shown, SMenu: stub('SMenu'),
});
const UiActionSheet = compile('ui/base/UiActionSheet.vue', {
  ...focus, depthOf, openLayer, pressBegan, CliMark: stub('CliMark'), UiBadge: stub('UiBadge'),
});
const DevPopover = compile('components/DevPopover.vue', {
  ...noTeleport, ...focus, depthOf, openLayer, hoverOpen: () => ({ enter() {}, leave() {}, cancel() {} }), aimAt: () => () => {},
});

let up;
let it;

/** A page with a button per name; `draw(up)` is what is over it. */
function page(draw, buttons = ['open']) {
  it = mount(() => h('main', { id: 'main' }, [
    up.page ? h('section', { id: 'section', key: 'section' }, buttons.filter((id) => !up.gone.includes(id)).map((id) => h('button', { id, disabled: up.disabled === id }))) : h('section', { id: 'next', key: 'next' }),
    draw(up),
  ]));
}
const at = () => document.activeElement.id || document.activeElement.tagName;
const by = (id) => document.getElementById(id);
const tab = (shiftKey = false) => key(document.activeElement, 'Tab', { shiftKey });

afterEach(() => it.unmount());
beforeEach(() => {
  up = reactive({
    page: true, one: false, two: false, gone: [], disabled: '',
  });
});

test('a dialog\'s Tab goes round inside it, Shift+Tab from where it opens too', async() => {
  page((up) => up.one && h(DevModal, { title: 'One' }, () => [
    h('button', { id: 'a' }), h('input', { type: 'radio', name: 'r', id: 'r1', checked: true }), h('input', { type: 'radio', name: 'r', id: 'r2' }),
    h('button', { id: 'reached-by-arrows', tabindex: -1 }),
  ]));

  by('open').focus();
  up.one = true;
  await flush();
  const close = document.querySelector('.dev-modal__close');

  assert.equal(document.activeElement.className.includes('dev-modal__panel'), true, 'on the panel, no button lit');
  assert.equal(tab(true).defaultPrevented, true);
  assert.equal(at(), 'r1', 'the last stop: the set\'s chosen radio, not its last');
  assert.equal(tab().defaultPrevented, true);
  assert.equal(document.activeElement, close);
  assert.equal(tab(true).defaultPrevented, true);
  assert.equal(at(), 'r1');
  by('a').focus();
  assert.equal(tab().defaultPrevented, false, 'in the middle the browser moves it');
});

test('a closed dialog gives the focus back; when what opened it is gone or cannot take it, to what it was in', async() => {
  page((up) => up.one && h(DevModal, { title: 'One' }), ['open', 'approve']);
  const openFrom = async(id) => {
    by(id).focus();
    up.one = true;
    await flush();
  };

  await openFrom('open');
  up.one = false;
  await flush();
  assert.equal(at(), 'open');
  await openFrom('approve');
  up.gone = ['approve'];
  up.one = false;
  await flush();
  assert.equal(at(), 'section');
  by('open').focus();
  assert.equal(by('section').hasAttribute('tabindex'), false, 'not left as a stop of its own');
  await openFrom('open');
  up.disabled = 'open';
  up.one = false;
  await flush();
  assert.equal(at(), 'section');
});

test('a page left with a dialog open over it: the focus is on what is there now', async() => {
  page((up) => up.page && up.one && h(DevModal, { title: 'One' }));

  by('open').focus();
  up.one = true;
  await flush();
  up.page = false;
  await flush();
  assert.equal(at(), 'main');
});

test('two dialogs closed at once give the focus back to what opened the first, whichever goes first', async() => {
  for (const nested of [true, false]) {
    const inner = () => up.two && h(DevModal, { title: 'Two' }, () => h('button', { id: 'yes' }));
    page((up) => up.one && [
      h(DevModal, { title: 'One' }, () => [h('button', { id: 'ask' }), nested && inner()]),
      !nested && inner(),
    ]);

    up.two = false;
    by('open').focus();
    up.one = true;
    await flush();
    by('ask').focus();
    up.two = true;
    await flush();
    by('yes').focus();
    up.one = false;
    await flush();
    assert.equal(at(), 'open', nested ? 'one in the other' : 'side by side');
    it.unmount();
  }
});

test('a dialog that opens another and goes leaves the focus in it, and it comes back to what opened the first', async() => {
  page((up) => [
    up.one && h(DevModal, { title: 'One' }, () => h('button', { id: 'next-step', onClick: () => { up.two = true; } })),
    up.two && h(DevModal, { title: 'Two' }, () => h('button', { id: 'yes', autofocus: true })),
  ]);

  by('open').focus();
  up.one = true;
  await flush();
  by('next-step').focus();
  up.two = true;
  await flush();
  up.one = false;
  await flush();
  assert.equal(at(), 'yes');
  up.two = false;
  await flush();
  assert.equal(at(), 'open');
});

test('Escape closes the top one of two, and the focus is in the one left', async() => {
  page((up) => [
    up.one && h(DevModal, { title: 'One', onClose: () => { up.one = false; } }, () => h('button', { id: 'ask' })),
    up.two && h(DevModal, { title: 'Two', onClose: () => { up.two = false; } }),
  ]);

  by('open').focus();
  up.one = true;
  await flush();
  by('ask').focus();
  up.two = true;
  await flush();
  key(document.activeElement, 'Escape');
  await flush();
  assert.deepEqual([up.one, up.two, at()], [true, false, 'ask']);
  key(document.activeElement, 'Escape');
  await flush();
  assert.deepEqual([up.one, at()], [false, 'open']);
});

test('a phone\'s action sheet gives the focus back, and a dialog its row opens gives it back to the same place', async() => {
  page((up) => [
    up.one && h(UiActionSheet, {
      title: 'More', items: [{ id: 'remove', label: 'Remove' }], onClose: () => { up.one = false; }, onPick: () => { up.one = false; up.two = true; },
    }),
    up.two && h(DevModal, { title: 'Remove?', onClose: () => { up.two = false; } }),
  ]);

  by('open').focus();
  up.one = true;
  await flush();
  key(document.activeElement, 'Escape');
  await flush();
  assert.equal(at(), 'open');
  up.one = true;
  await flush();
  document.activeElement.click();
  await flush();
  assert.equal(up.two, true);
  key(document.activeElement, 'Escape');
  await flush();
  assert.equal(at(), 'open');
});

test('a popover something was chosen in gives the focus back; one the focus was never in leaves it alone', async() => {
  page((up) => h(DevPopover, { open: up.one, anchor: by('open') }, () => h('button', { id: 'row', onClick: () => { up.one = false; } })), ['open', 'elsewhere']);

  by('open').focus();
  up.one = true;
  await flush();
  by('row').focus();
  by('row').click();
  await flush();
  assert.equal(at(), 'open');
  up.one = true;
  await flush();
  by('elsewhere').focus();
  up.one = false;
  await flush();
  assert.equal(at(), 'elsewhere');
});
