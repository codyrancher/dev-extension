// The Workspaces page's groups are a table each: their columns line up whatever is in them, and a phone's menu and the
// question before a delete call a workspace what its row does.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flush, Vue, compile, mount, read } from './sfc-mount-rig.mjs';
import { page, mounted } from './workspaces-page-rig.mjs';

const at = '2026-01-02T12:00:00Z';
const line = { id: 'q-1', kind: 'workspace', workspace: 'lte-issue-1', place: 1, for: 'room', level: 'full', since: at, mine: true, mayTakeOut: true };
const list = [
  { name: 'lte-issue-1', title: 'Fix #1', state: 'starting', replicas: 0, ready: 0, createdAt: at, line },
  { name: 'lte-issue-2', title: 'Menu stays open', state: 'running', replicas: 1, ready: 1, createdAt: at },
];

async function drawn(over = {}) {
  const { Page } = page({ list, ...over });
  const it = mounted(Page);

  await flush(12);

  return it;
}

test('no column\'s width depends on what one group has in it', async() => {
  const it = await drawn();

  assert.equal(it.view.groups.length, 2, 'one in line, one not');
  assert.equal(it.view.columns.length, 6);
  assert.deepEqual(it.view.columns.filter((width) => /auto|content/.test(width)), []);
  // The line's button is SetupAction's, whose face has a least width; the last cell keeps 12px free at the row's edge.
  const face = Math.max(...read('components/setup/SetupAction.vue').match(/faceMin \|\| \(.*?\)/)[0].match(/\d+/g).map(Number));

  assert.ok(face > 100 && parseInt(it.view.columns.at(-1), 10) >= face + 12, `"Take it out" is ${ face }px and fits`);
  it.unmount();
});

test('a menu over a row says its bare title on a phone, and its caret says it in quotes', async() => {
  for (const narrow of [false, true]) {
    const it = await drawn({ narrow });
    const caret = it.host.querySelector('[data-testid="dev-workspaces-actions-lte-issue-2"]');

    assert.deepEqual([caret.getAttribute('menu-title'), caret.getAttribute('more-label')], ['Menu stays open', 'More for “Menu stays open”'], String(narrow));
    it.unmount();
  }
});

test('a delete asks by the title, and says by it that it could not', async() => {
  const it = await drawn();
  const row = it.view.rows.find((r) => r.name === 'lte-issue-2');
  const asked = [];

  await it.view.remove.call(Object.assign(Object.create(it.view), { askQuestion: async(question) => { asked.push(question.title); throw new Error('timed out'); } }), row);
  assert.deepEqual(asked, ['Delete the workspace “Menu stays open”?']);
  assert.equal(it.view.error, 'Could not delete “Menu stays open”: timed out');
  it.unmount();
});

test('the split button gives its menu that title, and its caret the spoken label', () => {
  const SMenu = { props: ['items', 'ariaLabel', 'sheetTitle'], render() { return Vue.h('div', { 'data-menu': this.sheetTitle, 'data-label': this.ariaLabel }, this.$slots.toggle({ open: false, toggle: () => {} })); } };
  const SplitButton = compile('components/SplitButton.vue', { SMenu, behindDialog: () => false, modalStack: [] });
  const it = mount(() => Vue.h(SplitButton, {
    options: [{ id: 'open', label: 'Open' }], menu: [{ id: 'delete', label: 'Delete' }], moreLabel: 'More for “Fix #1”', menuTitle: 'Fix #1',
  }));

  assert.deepEqual([it.host.querySelector('[data-menu]').dataset.menu, it.host.querySelector('.split-btn__more').getAttribute('aria-label')], ['Fix #1', 'More for “Fix #1”']);
  it.unmount();
});
