// The tabs a conversation strip has no room for, by name in a "{n} more" menu after it (2026-12-27). Its scrollbar is
// hidden, so a conversation past the edge, one asking a question included, had only a fade to say it was there.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

import { click, compile, flush, stub, Vue } from './sfc-mount-rig.mjs';
import { hiddenTabs, moreTabs } from '../tab-scroll.mjs';

const require = createRequire(import.meta.url);
const { h } = Vue;

// The strip keeps the open tab in view (tab-scroll.mjs), which reads the window's styles.
globalThis.getComputedStyle ??= window.getComputedStyle.bind(window);
const SHELL_TAB = fs.readFileSync(require.resolve('@rancher/shell/components/Tabbed/Tab.vue'), 'utf8');

// The menu's rows as buttons; SMenu's own drawing of a row is read from its source below.
const Menu = {
  props:  ['items'],
  emits:  ['select'],
  render() {
    return h('div', { 'data-menu': '' }, [
      this.$slots.toggle({ open: false, toggle: () => {} }),
      ...this.items.map((item) => h('button', { 'data-row': item.id, onClick: () => this.$emit('select', item.id) }, item.label)),
    ]);
  },
};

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
  ExtensionPoint:                     { TAB: 'Tab' },
  TabLocation:                        { OTHER: 'other' },
  getApplicableExtensionEnhancements: () => [],
  Tab,
  UiBadge:                            stub('UiBadge', { tag: 'span' }),
  UiButton:                           stub('UiButton', { tag: 'button' }),
  UiMenu:                             Menu,
  ref:                                Vue.ref,
  useIsInResourceDetailDrawer:        () => false,
  useIsInResourceDetailPage:          () => false,
  useIsInResourceCreatePage:          () => false,
  useIsInResourceEditPage:            () => false,
});


// A strip 300 wide with tabs of 100: three fit, and the rest are past the end until it is scrolled.
let scrolled = 0;
const at = (left, width) => ({ left, right: left + width, width });

window.HTMLElement.prototype.getBoundingClientRect = function box() {
  if (this.matches('ul[role="tablist"]')) {
    return at(0, 300);
  }
  const tabs = [...(this.parentElement?.children || [])].filter((el) => el.matches('li.tab'));

  return at((tabs.indexOf(this) * 100) - scrolled, 100);
};
window.HTMLElement.prototype.scrollTo = function scrollTo({ left }) {
  scrolled = Math.max(0, left);
  this.dispatchEvent(new window.Event('scroll'));
};
Object.defineProperty(window.HTMLElement.prototype, 'scrollLeft', { configurable: true, get: () => scrolled });

let shown = null;

function strip(names, facts) {
  scrolled = 0;
  const host = document.body.appendChild(document.createElement('div'));
  const app = Vue.createApp({
    render: () => h(ConversationTabbed, { useHash: false, showExtensionTabs: false, ...(facts ? { tabFacts: facts } : {}) }, {
      default: () => names.map((name, i) => h(Tab, {
        key: name, name, label: `Tab ${ name }`, weight: names.length - i,
      }, { default: () => name })),
    }),
  });

  app.directive('clean-tooltip', {});
  app.config.globalProperties.$route = { hash: '' };
  app.mount(host);
  shown = {
    host,
    unmount: () => {
      app.unmount();
      host.remove();
      shown = null;
    },
  };

  return {
    more:   () => shown.host.querySelector('[data-testid="tab-more"]'),
    rows:   () => [...shown.host.querySelectorAll('[data-row]')].map((el) => el.dataset.row),
    choose: (id) => click(shown.host.querySelector(`[data-row="${ id }"]`)),
    active: () => shown.host.querySelector('li.tab.active').id,
  };
}

afterEach(() => shown?.unmount());

const facts = (over = {}) => (name) => ({ title: `Conversation ${ name }`, ...over[name] });

test('the tabs past the edge are listed by name, and the ones in view are not', async() => {
  const s = strip(['a', 'b', 'c', 'd', 'e'], facts());

  await flush();
  assert.deepEqual(s.rows(), ['d', 'e']);
  assert.match(s.more().textContent, /2 more/);
  assert.equal(s.more().getAttribute('aria-label'), '2 more conversations');
});

test('choosing one opens it, brings it into view and puts the cursor on its tab, and the menu lists what is now out of view', async() => {
  const s = strip(['a', 'b', 'c', 'd', 'e'], facts());

  await flush();
  s.choose('e');
  await flush();
  assert.equal(s.active(), 'e');
  assert.deepEqual(s.rows(), ['a', 'b']);
  assert.equal(document.activeElement.id, 'tab-e');
});

test('the open tab, scrolled along out of view, is listed too and comes back when chosen', async() => {
  const s = strip(['a', 'b', 'c', 'd', 'e'], facts());

  await flush();
  shown.host.querySelector('ul').scrollTo({ left: 200 });
  await flush();
  assert.deepEqual(s.rows(), ['a', 'b']);
  s.choose('a');
  await flush();
  assert.equal(scrolled, 0);
  assert.deepEqual(s.rows(), ['d', 'e']);
});

test('no menu when every tab fits, nor in a strip whose owner says nothing of its tabs', async() => {
  const fits = strip(['a', 'b', 'c'], facts());

  await flush();
  assert.equal(fits.more(), null);
  shown.unmount();
  const silent = strip(['a', 'b', 'c', 'd']);

  await flush();
  assert.equal(silent.more(), null);
});

test('a question or an unread reply out of view pulses the control, and is said in words', async() => {
  const s = strip(['a', 'b', 'c', 'd', 'e'], facts({ d: { asking: true, unread: true }, e: { unread: true } }));

  await flush();
  assert.equal(s.more().getAttribute('pulse'), 'true');
  assert.equal(s.more().getAttribute('aria-label'), '2 more conversations, 1 asking you a question, 1 with an unread reply');
  assert.equal(s.more().querySelector('[data-stub="UiBadge"]').textContent.trim(), '1', 'how many are asking');
  shown.unmount();
  const quiet = strip(['a', 'b', 'c', 'd'], facts({ a: { asking: true } }));

  await flush();
  assert.equal(quiet.more().getAttribute('pulse'), 'false', 'the one asking is in view, and says so itself');
});

test('a row says what its conversation wants of the person, else its own note; one that is gone has no row', () => {
  const told = moreTabs(['q', 'r', 'n', 'gone'], (name) => ({
    q: { title: 'Q', asking: true, note: 'x' }, r: { title: 'R', unread: true, note: 'x' }, n: { title: 'N', note: '3' },
  }[name]));

  assert.deepEqual(told.rows.map((r) => [r.id, r.note, r.noteTone, r.pulse]), [
    ['q', 'asking you', 'asking', true], ['r', 'new reply', '', true], ['n', '3', '', false],
  ]);
  assert.equal(told.label, '3 more');
  assert.equal(moreTabs(['gone'], () => null), null);
});

test('a tab cut by the edge is out of view, and one a fraction of a pixel over it is not', () => {
  const box = (id, left, right) => ({ id, getBoundingClientRect: () => ({ left, right }) });

  assert.deepEqual(hiddenTabs(box('', 100, 400), [
    box('cut', 60, 200), box('in', 99.4, 250), box('end', 250, 400.6), box('past', 380, 420),
  ]), ['cut', 'past']);
});
