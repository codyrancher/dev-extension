// The menu of commands over a chat's box, in a dialog: Escape puts the menu away and leaves the dialog, and with no menu up
// it is the dialog's. The dialog's listener is on the window and heard it first, so the whole chat closed over a "/". A menu
// whose box is not the one typed in takes no key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as sfc from '@vue/compiler-sfc';
import ts from 'typescript';

import {
  Vue, compile, stub, mount, flush, key, read,
} from './sfc-mount-rig.mjs';

const { openLayer, openSuggestions } = await import('../components/layers.ts');

/** The drawer's chat: its own rules for the menu, over a box of the test's. */
function drawerChat() {
  const source = read('components/ChatPane.vue').replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const names = (source.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => [
    /^import\s+(\w+)/.exec(line)?.[1],
    ...(/\{([\s\S]*)\}/.exec(line)?.[1] || '').split(',').map((n) => n.trim().split(/\s+as\s+/).pop()),
  ]).filter(Boolean);
  const pane = compile('components/ChatPane.vue', { ...Object.fromEntries(names.map((n) => [n, {}])), openSuggestions }, source);

  return {
    data:          () => ({ text: '', slashDismissed: false, focused: false }),
    computed:      { slashSpot() { return this.text.startsWith('/') ? { start: 0 } : null; }, slashMatches: () => [{ name: '/clear' }], slashOpen: pane.computed.slashOpen, slashListens: pane.computed.slashListens },
    watch:         { slashListens: pane.watch.slashListens },
    beforeUnmount() { this.closeSlash?.(); },
    render() {
      return Vue.h('div', [this.slashOpen ? Vue.h('ul', { role: 'listbox' }) : null, Vue.h('textarea', {
        onFocus: () => { this.focused = true; }, onBlur: () => { this.focused = false; }, onInput: (e) => { this.text = e.target.value; },
      })]);
    },
  };
}

/** The box of the chats inside a card, whole. */
function cardChat() {
  const { descriptor } = sfc.parse(read('components/chat/ChatComposer.vue'));
  const script = sfc.compileScript(descriptor, { id: 'composer', inlineTemplate: true });
  const code = ts.transpileModule(script.content, { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
  const field = { props: ['modelValue'], setup: (_, { attrs }) => () => Vue.h('textarea', attrs), inheritAttrs: false };
  const deps = {
    vue:                        Vue,
    '../layers':                { openSuggestions },
    '../../draft-images.mjs':   { markImages: (t) => t, useImageFont: () => {} },
    '../icons/AppIcon.vue':     { default: stub('AppIcon') },
    '../media/MediaViewer.vue': { default: stub('MediaViewer') },
    '../../ui':                 { ...Object.fromEntries(['Box', 'Row', 'Stack', 'UiChip', 'UiMenuItem', 'UiText'].map((n) => [n, stub(n)])), UiTextarea: field },
  };
  const exports = {};

  new Function('require', 'exports', code)((name) => deps[name], exports);

  return {
    data:   () => ({ text: '' }),
    render() {
      return Vue.h(exports.default, { modelValue: this.text, typing: this.text.startsWith('/'), matches: [{ name: '/clear' }], 'onUpdate:modelValue': (text) => { this.text = text; } });
    },
  };
}

for (const [where, chat] of [['the drawer\'s', drawerChat], ['a card\'s', cardChat]]) {
  test(`${ where } chat: Escape closes the menu, then the dialog round it`, async() => {
    const closed = [];
    const dialog = openLayer({ onKey: (e) => e.key === 'Escape' && !!closed.push('dialog') });
    const page = mount(() => Vue.h(chat()));
    const box = document.querySelector('textarea');
    const menu = () => document.querySelector('[role="listbox"], [data-stub="UiMenuItem"]');
    const type = async(text) => {
      box.value = text;
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    };

    box.dispatchEvent(new window.Event('focus'));
    await type('/');
    assert.ok(menu(), 'the menu');
    key(box, 'Escape');
    await flush();
    assert.deepEqual([!!menu(), closed], [false, []]);
    key(box, 'Escape');
    assert.deepEqual(closed, ['dialog']);
    page.unmount();
    key(document.body, 'Escape');
    assert.deepEqual(closed, ['dialog', 'dialog'], 'gone, it takes no key');
    dialog();
  });
}

test('a menu over a box nobody types in leaves Escape to the dialog', async() => {
  const closed = [];
  const dialog = openLayer({ onKey: (e) => e.key === 'Escape' && !!closed.push('dialog') });
  const page = mount(() => Vue.h(drawerChat()));
  const box = document.querySelector('textarea');

  box.value = '/';
  box.dispatchEvent(new window.Event('input', { bubbles: true }));
  await flush();
  key(document.body, 'Escape');
  assert.deepEqual(closed, ['dialog']);
  page.unmount();
  dialog();
});
