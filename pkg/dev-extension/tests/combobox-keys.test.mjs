// A field with suggestions under it, in a dialog: Escape puts the list away and leaves the dialog, and the arrow keys
// name the option they are on to a screen reader and keep it in sight.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, compile, mount, flush, key } from './sfc-mount-rig.mjs';

const { openLayer, openSuggestions } = await import('../components/layers.ts');
const UiCombobox = compile('ui/base/UiCombobox.vue', { openSuggestions });

test('Escape closes the open list first and the dialog under it second; the arrows name the option and scroll to it', async() => {
  const closed = [];
  const scrolled = [];
  const dialog = openLayer({ onKey: (e) => e.key === 'Escape' && !!closed.push('dialog') });

  window.HTMLElement.prototype.scrollIntoView = function() {
    scrolled.push(this.textContent);
  };
  const page = mount(() => Vue.h(UiCombobox, { options: ['one', 'two', 'three'], ariaLabel: 'Pick' }));
  const input = document.querySelector('input');
  const list = () => document.querySelector('[role="listbox"]');

  input.focus();
  input.dispatchEvent(new window.FocusEvent('focus'));
  await flush();
  assert.equal(input.getAttribute('aria-controls'), list().id);
  assert.equal(input.getAttribute('aria-activedescendant'), null, 'nothing highlighted yet');

  key(input, 'ArrowUp');
  await flush();
  assert.equal(document.getElementById(input.getAttribute('aria-activedescendant')).textContent, 'three');
  assert.deepEqual(scrolled, ['three']);

  key(input, 'Escape');
  await flush();
  assert.deepEqual([list(), closed], [null, []], 'the list alone');
  assert.equal(input.getAttribute('aria-controls'), null);
  key(input, 'Escape');
  assert.deepEqual(closed, ['dialog']);

  // Gone with its list open, it leaves nothing on the pile to take the dialog's Escape.
  key(input, 'ArrowDown');
  await flush();
  assert.ok(list());
  page.unmount();
  key(document.body, 'Escape');
  assert.deepEqual(closed, ['dialog', 'dialog']);
  dialog();
});

test('the attention strip\'s open grid takes Escape before the dialog it is in, and a list that got shorter keeps a tab stop', async() => {
  const strip = await import('../ui/attention-strip.mjs');
  const UiIconButton = { render() { return Vue.h('button', { type: 'button' }); } };
  const UiAttentionStrip = compile('ui/base/UiAttentionStrip.vue', { ...strip, UiIconButton, openSuggestions });
  const props = Vue.reactive({ condensed: true, current: 2, items: ['a', 'b', 'c'].map((k) => ({ key: k, state: 'todo', kind: 'finding' })) });
  const closed = [];
  const dialog = openLayer({ onKey: (e) => e.key === 'Escape' && !!closed.push('dialog') });
  const page = mount(() => Vue.h(UiAttentionStrip, props));
  const bar = () => document.querySelector('[data-testid="attention-strip-bar"]');
  const boxes = () => [...document.querySelectorAll('[data-testid="attention-strip-box"]')];

  bar().click();
  await flush();
  assert.equal(document.activeElement, boxes()[2]);
  props.items = props.items.slice(0, 2);
  await flush();
  assert.deepEqual(boxes().map((b) => b.tabIndex), [-1, 0]);
  key(boxes()[1], 'Escape');
  await flush();
  assert.deepEqual([boxes().length, closed, document.activeElement], [0, [], bar()]);
  page.unmount();
  dialog();
});
