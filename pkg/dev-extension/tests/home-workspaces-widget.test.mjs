// My Work's Workspaces widget draws two lists as one, the person's own and those shared with them, and each lands when it
// lands: nothing is said to be empty until both have.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

function widgetRig() {
  const home = Vue.reactive({
    workspaces: [], workspacesLoaded: false, prefs: {}, counts: {},
  });
  let land;
  const lists = [];
  const WorkList = {
    props: ['rows', 'loading'],
    render() {
      lists.push(this.loading && !this.rows.length ? 'loading' : this.rows.map((r) => r.name).join(',') || 'empty');

      return null;
    },
  };
  const Widget = compile('components/home/widgets/WorkspacesWidget.vue', {
    ...Object.fromEntries(['Row', 'UiIcon', 'UiText', 'UiLink', 'UiNoticeRow', 'UiItemCard', 'UiSplitButton'].map((name) => [name, stub(name)])),
    WorkList,
    home,
    readKept:             () => '',
    writeKept:            () => {},
    onPrefs:              () => () => {},
    readPrefs:            async() => ({}),
    emptySentence:        () => '',
    workspaceItemName:    (w) => w.name,
    workspaceRoute:       () => null,
    knownStatus:          () => null,
    statusLine:           () => '',
    listSharedWorkspaces: () => new Promise((resolve) => {
      land = resolve;
    }),
    markWorkspaceSeen: async() => {},
    ago:               () => '',
  });
  const page = mount(() => Vue.h(Widget, { widget: { id: 'workspaces', config: { rows: 5, includeStopped: true } } }));

  return {
    home, lists, page, land: (list) => land(list),
  };
}

test('the shared list lands first, with nothing in it: still loading, and no count, until the person\'s own is read', async() => {
  const { home, lists, page, land } = widgetRig();

  land([]);
  await flush();
  assert.deepEqual([...new Set(lists)], ['loading']);
  assert.deepEqual(home.counts, {});
  home.workspaces = [{ name: 'lte-one', state: 'running', createdAt: '2026-01-01T00:00:00Z' }];
  home.workspacesLoaded = true;
  await flush();
  assert.equal(lists.at(-1), 'lte-one');
  assert.equal(home.counts.workspaces, 1);
  page.unmount();
});

test('the person\'s own are drawn as soon as they are read, and counted once the shared ones are too', async() => {
  const { home, lists, page, land } = widgetRig();

  home.workspaces = [{ name: 'lte-one', state: 'running', createdAt: '2026-01-01T00:00:00Z' }];
  home.workspacesLoaded = true;
  await flush();
  assert.equal(lists.at(-1), 'lte-one');
  land([{ name: 'lte-two', state: 'running', createdAt: '2025-01-01T00:00:00Z', owner: 'them' }]);
  await flush();
  assert.equal(lists.at(-1), 'lte-one,lte-two');
  assert.equal(home.counts.workspaces, 2);
  page.unmount();
});
