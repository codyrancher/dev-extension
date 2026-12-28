// A page left open over an update can no longer read a widget it had not drawn yet. Its skeleton stayed for good.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

import {
  Vue, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';

const PART_WORDS = { gone: 'Workbench was updated. Reload this page.', lost: 'This part of Workbench did not load. Check your connection and try again.' };

/** home/widgets.ts's `lazy`, as it ships, reading `load`. */
function lazyWidget(load, words, reloaded) {
  const source = /const lazy = [\s\S]*?\n?\}\);\n/.exec(stripTypeScriptTypes(read('home/widgets.ts')))[0];
  const WidgetUnread = compile('components/home/WidgetUnread.vue', {
    PART_WORDS,
    partWords:   () => words,
    reloadPart:  () => reloaded.push(true),
    UiNoticeRow: {
      props: ['message', 'action', 'actionTestid'],
      emits: ['action'],
      render() { return Vue.h('div', [Vue.h('p', this.message), Vue.h('button', { 'data-testid': this.actionTestid, onClick: () => this.$emit('action') }, this.action)]); },
    },
  });

  return new Function('defineAsyncComponent', 'WidgetSkeleton', 'WidgetUnread', `${ source }\nreturn lazy;`)(Vue.defineAsyncComponent, stub('WidgetSkeleton', { tag: 'i' }), WidgetUnread)(load);
}

/** The widget in My Work's own frame; `refuse(why)` and `land()` answer the read in progress. */
function framed(t, words) {
  const at = { reads: 0, reloaded: [] };
  const Widget = lazyWidget(() => new Promise((resolve, reject) => {
    at.reads++;
    at.refuse = () => reject(new Error('Loading chunk 12 failed.'));
    at.land = () => resolve({ render: () => Vue.h('b', 'Workbench') });
  }), words, at.reloaded);
  const names = [...read('components/home/HomeFrame.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
  const Frame = compile('components/home/HomeFrame.vue', {
    ...Object.fromEntries(names.map((name) => [name, /^[A-Z][a-z]/.test(name) ? stub(name) : () => ''])),
    NarrowMixin:  { data: () => ({ narrow: false }) },
    WIDGETS:      { 'next-up': { component: Widget, count: () => null } },
    WIDGET_TYPES: { 'next-up': {} },
    HEIGHTS_KEPT: 'heights',
    home:         { queue: {} },
    meNow:        { record: null },
    reserveFor:   () => 0,
  });

  ['warn', 'error'].forEach((level) => t.mock.method(console, level, () => {}));
  const page = mount(() => Vue.h(Frame, { widget: { id: 'next', type: 'next-up', title: 'Workbench' } }));

  t.after(() => page.unmount());

  return {
    at,
    find:  (what) => page.host.querySelector(what),
    said:  () => ['p', 'button'].map((el) => page.host.querySelector(`[data-testid="widget-unread"] ${ el }`)?.textContent),
    press: () => click(page.host.querySelector('[data-testid="widget-unread-action"]')),
  };
}

test('a widget whose file went with an update says so in its place, with Reload page', async(t) => {
  const it = framed(t, { words: PART_WORDS.gone, gone: true });

  await flush();
  assert.equal(it.find('[data-testid="widget-unread"]'), null);
  assert.ok(it.find('i'), 'its skeleton, while it is read');
  it.at.refuse();
  await flush(4);
  assert.deepEqual(it.said(), [PART_WORDS.gone, 'Reload page']);
  assert.equal(it.find('i'), null);
  it.press();
  assert.deepEqual([it.at.reloaded.length, it.at.reads], [1, 1]);
});

for (const [why, words] of [['the connection', { words: PART_WORDS.lost, gone: false }], ['anything else', null]]) {
  test(`a widget lost to ${ why } is read again by itself, and the page is not loaded again`, async(t) => {
    const it = framed(t, words);

    await flush();
    it.at.refuse();
    await flush(4);
    assert.deepEqual(it.said(), [PART_WORDS.lost, 'Try again']);
    it.press();
    await flush(4);
    assert.ok(it.find('i'), 'its skeleton again');
    it.at.refuse();
    await flush(4);
    assert.deepEqual([it.said()[1], it.at.reads], ['Try again', 2], 'still without a connection');
    it.press();
    await flush(4);
    it.at.land();
    await flush(4);
    assert.equal(it.find('b').textContent, 'Workbench');
    assert.deepEqual([it.at.reads, it.at.reloaded.length], [3, 0]);
  });
}
