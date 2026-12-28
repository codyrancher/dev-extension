// UiTabs: Rancher's Tabbed keeps the panels and the URL hash, Workbench's own strip is the only one drawn over them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, stub, mount, flush, key,
} from './sfc-mount-rig.mjs';

const { h } = Vue;

/** The tabs a page's panels have registered. */
let registered = [];

/** Rancher's Tabbed as UiTabs uses it: its tabs by weight, `select` by name, and what it says of a choice. */
const Tabbed = {
  props: ['defaultTab'],
  emits: ['changed'],
  data() {
    return { sortedTabs: registered.map((tab, i) => ({ ...tab, active: this.defaultTab ? tab.name === this.defaultTab : !i })) };
  },
  methods: {
    select(name) {
      this.sortedTabs.forEach((tab) => {
        tab.active = tab.name === name;
      });
      this.$emit('changed', { selectedName: name });
    },
  },
  render() {
    return h('div', [h('ul', { class: 'tabs' }), h('p', this.sortedTabs.find((tab) => tab.active)?.name)]);
  },
};

const UiTabBar = compile('ui/base/UiTabBar.vue', {
  UiTabSwitcher: stub('UiTabSwitcher'), windowTabsMode: () => 'strip', onTabsModeChange: () => () => {},
});
const UiTabs = compile('ui/base/UiTabs.vue', { Tabbed, UiTabBar });
const TABS = [{ name: 'runs', labelDisplay: 'Runs', badge: 3 }, { name: 'events', labelDisplay: 'Events', badge: 0 }, { name: 'off', labelDisplay: 'Off', disabled: true }];

async function open(tabs, props = {}) {
  const chosen = [];

  registered = tabs;
  const page = mount(() => h(UiTabs, {
    label: 'Automations', ...props, onChanged: (e) => chosen.push(e.selectedName),
  }));

  await flush();

  return {
    ...page,
    chosen,
    tabs:  () => [...page.host.querySelectorAll('[role="tab"]')],
    panel: () => page.host.querySelector('p').textContent,
    own:   () => !!page.host.querySelector('.ui-tabs--own-strip'),
  };
}

test('one strip, named, lists Tabbed\'s own tabs; a press or an arrow key moves Tabbed\'s panel', async(t) => {
  const page = await open(TABS, { defaultTab: 'events' });

  t.after(() => page.unmount());
  assert.deepEqual(page.tabs().map((tab) => [tab.textContent.trim(), tab.getAttribute('aria-selected')]), [['Runs3', 'false'], ['Events', 'true']]);
  assert.equal(page.host.querySelector('[role="tablist"]').getAttribute('aria-label'), 'Automations');
  assert.ok(page.own(), 'Rancher\'s strip is not drawn as well');

  page.tabs()[0].click();
  await flush();
  assert.deepEqual([page.panel(), page.tabs()[0].getAttribute('aria-selected')], ['runs', 'true']);
  key(page.tabs()[0], 'ArrowRight');
  await flush();
  assert.deepEqual([page.panel(), page.chosen], ['events', ['runs', 'events']]);
});

test('with one tab there is nothing to choose, and Tabbed draws it as Rancher does', async(t) => {
  const page = await open(TABS.slice(0, 1));

  t.after(() => page.unmount());
  assert.deepEqual([page.tabs().length, page.own()], [0, false]);
});
