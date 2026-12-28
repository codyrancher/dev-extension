// The code editor's Tab indents, and Escape gives Tab back to the page, so a keyboard can leave the editor.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, compile, mount, flush, key } from './sfc-mount-rig.mjs';

const UiCodeEditor = compile('ui/base/UiCodeEditor.vue', {});

test('Tab indents; after Escape, Tab and Shift+Tab leave the editor; any other key makes Tab indent again', async() => {
  const text = Vue.ref('a');
  const page = mount(() => Vue.h(UiCodeEditor, { modelValue: text.value, 'onUpdate:modelValue': (value) => { text.value = value; } }));
  const input = document.querySelector('textarea');
  /** Whether the editor kept the key for itself. */
  const kept = (name, init) => key(input, name, init).defaultPrevented;

  assert.equal(kept('Tab'), true);
  await flush();
  assert.equal(text.value.length, 3);

  kept('Escape');
  assert.equal(kept('Tab'), false);
  kept('Escape');
  kept('Shift', { shiftKey: true });
  assert.equal(kept('Tab', { shiftKey: true }), false, 'pressing Shift on the way does not take it back');
  assert.equal(text.value.length, 3, 'nothing typed by leaving');

  kept('Escape');
  kept('b');
  assert.equal(kept('Tab'), true);
  page.unmount?.();
});
