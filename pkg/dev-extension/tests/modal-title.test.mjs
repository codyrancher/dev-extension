// What a dialog's title shows when it is longer than its header (components/DevModal.vue). A phone cut "Delete the
// workspace “…”?" off in the middle of a word, with no ellipsis, so the question did not name what it deletes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileTemplate } from '@vue/compiler-sfc';

import { computed, read, styleOf } from './ui-cascade.mjs';

const Vue = await import('vue');
const SCOPE = 'data-v-modal';
const PHONE = { width: 390, reducedMotion: false, hover: false };
const DESKTOP = { width: 1440, reducedMotion: false, hover: false };

const style = document.createElement('style');

// Without the `@charset` its comments bring: jsdom reads that as part of the first selector.
style.textContent = styleOf('components/DevModal.vue', SCOPE).replace(/^@charset[^;]*;/, '');
document.head.appendChild(style);

/** The modal's own title markup, drawn in a dialog of `size` with `head`'s classes on its header: the box its words are in. */
function words(size, head = '') {
  const modal = read('components/DevModal.vue');
  const from = modal.lastIndexOf('<div', modal.indexOf('class="dev-modal__title"'));
  const { code } = compileTemplate({
    source: modal.slice(from, modal.indexOf('</div>', from) + '</div>'.length), filename: 'title.vue', id: 'modal', scoped: true, compilerOptions: { mode: 'function', scopeId: SCOPE },
  });
  const host = document.createElement('div');

  host.innerHTML = `<div class="dev-modal dev-modal--${ size }"><div class="dev-modal__panel"><div class="dev-modal__head ${ head }"></div></div></div>`;
  document.body.appendChild(host);
  // eslint-disable-next-line no-new-func
  const title = { render: new Function('Vue', code)(Vue), __scopeId: SCOPE, data: () => ({ owners: {}, title: 'Delete the workspace “Fix #88”?' }) };

  Vue.createApp({ render: () => Vue.h(title) }).mount(host.querySelector('.dev-modal__head'));
  host.querySelectorAll('*').forEach((el) => el.setAttribute(SCOPE, ''));
  const box = host.querySelector('.dev-modal__title').firstElementChild;

  assert.equal(box?.textContent, 'Delete the workspace “Fix #88”?', 'the title is in a box of its own, which an ellipsis can end');

  return box;
}

function shown(box, env) {
  const won = computed(box, style.sheet, env);

  return { wraps: won['white-space']?.value === 'normal', ends: won['text-overflow']?.value, clips: won.overflow?.value, shrinks: won['min-width']?.value };
}

test('a dialog as tall as its content says its whole title, on a phone and on a desktop', () => {
  for (const size of ['auto', 'medium']) {
    for (const env of [PHONE, DESKTOP]) {
      assert.equal(shown(words(size), env).wraps, true, `${ size } at ${ env.width }`);
    }
  }
});

test('any other dialog, and a sheet with a phone\'s header, keeps one line that ends in an ellipsis', () => {
  const line = { wraps: false, ends: 'ellipsis', clips: 'hidden' };

  for (const [size, head] of [['wide', ''], ['large', ''], ['page', ''], ['full', ''], ['auto', 'dev-modal__head--sheet'], ['medium', 'dev-modal__head--sheet']]) {
    for (const env of [PHONE, DESKTOP]) {
      const { shrinks, ...rest } = shown(words(size, head), env);

      assert.deepEqual(rest, line, `${ size } ${ head } at ${ env.width }`);
      assert.match(shrinks, /^0(px)?$/, 'it gives way to the header\'s controls');
    }
  }
});
