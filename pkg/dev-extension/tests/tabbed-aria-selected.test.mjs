// Every tab in ConversationTabbed's strip says whether it is the open one, from the moment it is drawn. The shell's Tab
// starts with `active: null` and the strip sets it only when a tab is chosen, so a tab that arrived after that (a
// machine workspace's tab pushed by the hub, a conversation made in another browser tab) had role=tab and no
// aria-selected until a reload. The strip and the shell's Tab are the real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

import { compile, flush, Vue } from './sfc-mount-rig.mjs';

const require = createRequire(import.meta.url);
const { h } = Vue;

// The strip keeps the open tab in view (tab-scroll.mjs), which reads the window's styles.
globalThis.getComputedStyle ??= window.getComputedStyle.bind(window);
const SHELL_TAB = fs.readFileSync(require.resolve('@rancher/shell/components/Tabbed/Tab.vue'), 'utf8');

const Tab = compile('Tab.vue', {
  useTabCountWatcher: () => ({ count: Vue.ref(0), isCountVisible: Vue.ref(false) }),
}, SHELL_TAB);
const order = (key) => (t) => (key === 'weight:desc' ? -(t.weight || 0) : String(t[key] ?? ''));
const ConversationTabbed = compile('components/tabbed/ConversationTabbed.vue', {
  head:                               (list) => list[0],
  isEmpty:                            (value) => value == null || (typeof value === 'object' && !Object.keys(value).length) || value === '',
  sortBy:                             (list, keys) => [...list].sort((a, b) => {
    for (const key of keys) {
      const [x, y] = [order(key)(a), order(key)(b)];

      if (x !== y) {
        return x < y ? -1 : 1;
      }
    }

    return 0;
  }),
  findIndex:                          (list, test) => list.findIndex(test),
  ...await import('../tab-order.mjs'),
  ...await import('../tab-scroll.mjs'),
  ...Object.fromEntries(['UiBadge', 'UiButton', 'UiMenu'].map((name) => [name, { render: () => null }])), // The tabs menu: tab-more.test.mjs's.
  ExtensionPoint:                     { TAB: 'Tab' },
  TabLocation:                        { OTHER: 'other' },
  getApplicableExtensionEnhancements: () => [],
  Tab,
  ref:                                Vue.ref,
  useIsInResourceDetailDrawer:        () => false,
  useIsInResourceDetailPage:          () => false,
  useIsInResourceCreatePage:          () => false,
  useIsInResourceEditPage:            () => false,
});

function strip(names) {
  const tabs = Vue.reactive([...names]);
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({
    render: () => h(ConversationTabbed, { useHash: false, showExtensionTabs: false }, {
      default: () => tabs.map((name) => h(Tab, { key: name, name, label: `Tab ${ name }` }, { default: () => name })),
    }),
  });

  app.directive('clean-tooltip', {});
  app.config.globalProperties.$route = Vue.reactive({ hash: '' });
  app.mount(host);

  return {
    tabs,
    said:    () => [...host.querySelectorAll('[role="tab"]')].map((a) => [a.id, a.getAttribute('aria-selected')]),
    unmount: () => {
      app.unmount();
      host.remove();
    },
  };
}

test('a tab that arrives after the strip chose one says it is not selected, and every tab says one or the other', async(t) => {
  const s = strip(['a', 'b']);

  t.after(s.unmount);
  await flush();
  assert.deepEqual(s.said(), [['tab-a', 'true'], ['tab-b', 'false']], 'the first tab is chosen as the strip opens');
  s.tabs.push('c');
  await flush();
  assert.deepEqual(s.said(), [['tab-a', 'true'], ['tab-b', 'false'], ['tab-c', 'false']], 'pushed: drawn not selected');
  s.tabs.splice(0, 1);
  await flush();
  assert.deepEqual(s.said(), [['tab-b', 'true'], ['tab-c', 'false']], 'the open one closed: the next is chosen');
});
