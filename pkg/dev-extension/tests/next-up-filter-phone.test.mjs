// The Workbench's filter row on a phone (DS-23): one line of buttons over the cards, the filter behind the last of them,
// and what is typed there still applied when its line is shut a moment later.
import test from 'node:test';
import assert from 'node:assert/strict';

import * as filters from '../next-up-filter.mjs';
import * as refs from '../next-up-refs.mjs';
import * as views from '../workbench-views.mjs';
import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const stubs = (names) => Object.fromEntries(names.map((name) => [name, stub(name)]));
const UiInput = { props: ['modelValue', 'placeholder'], emits: ['update:modelValue'], render() { return Vue.h('input', { value: this.modelValue, placeholder: this.placeholder, onInput: (e) => this.$emit('update:modelValue', e.target.value) }); } };

function bar(narrow, search = '') {
  const NarrowMixin = { data: () => ({ narrow }) };
  const asked = [];
  const Field = compile('components/home/WorkbenchFilterField.vue', { Box: stub('Box'), UiInput, NarrowMixin });
  const Bar = compile('components/home/NextUpFilterBar.vue', {
    ...stubs(['Box', 'Divider', 'Row', 'Spacer', 'Stack', 'UiDot', 'UiIcon', 'UiIconButton', 'UiMenuItem', 'UiPopover', 'UiTabBar', 'UiText']),
    UiButton: stub('UiButton', { tag: 'button' }), UiInput, NarrowMixin, ...filters, ...refs, ...views,
  });

  return {
    asked,
    ...mount(() => Vue.h(Bar, { search }, { views: () => Vue.h('button', { 'data-testid': 'views' }, 'Views'), field: () => Vue.h(Field, { search, onSearch: (s) => asked.push(s) }) })),
  };
}
const shown = (el) => el.closest('[data-stub=Box][style*="display: none"]') === null;

test('on a phone the filter is a button in the one line, and its field opens under it with the keyboard', async() => {
  const page = bar(true);
  const button = page.host.querySelector('[data-testid=workbench-filter-button]');

  assert.equal(button.textContent.trim(), 'Filter');
  assert.equal(shown(page.host.querySelector('input')), false);
  click(button);
  await flush();
  const field = page.host.querySelector('input');

  assert.equal(shown(field), true);
  assert.equal(field.placeholder, 'Filter');
  assert.equal(document.activeElement, field);
  field.value = 'is:pr';
  field.dispatchEvent(new window.Event('input'));
  click(button);
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.deepEqual(page.asked, ['is:pr'], 'shut before typing rested');
  page.unmount();
});

test('on a desktop the field is in the line, with an example of what it takes', () => {
  const page = bar(false);

  assert.equal(page.host.querySelector('[data-testid=workbench-filter-button]'), null);
  assert.match(page.host.querySelector('input').placeholder, /^Filter: label:/);
  page.unmount();
});
