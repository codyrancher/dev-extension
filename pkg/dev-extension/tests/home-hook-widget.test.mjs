// My Work's widget hooks: turning one on or off that dev-api refuses says why, under the button that was pressed.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, click, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const UI = ['Row', 'Stack', 'UiButton', 'UiQuote', 'UiSkeleton', 'UiSplitButton', 'UiStatusLine', 'UiText'];

function widgetRig(hook, status = null) {
  const asked = [];
  const Widget = compile('components/home/widgets/HookWidget.vue', {
    ...Object.fromEntries(UI.map((name) => [name, stub(name, { tag: name === 'UiButton' ? 'button' : 'div' })])),
    DEV_PRODUCT:           'dev',
    BLANK_CLUSTER:         '_',
    HOOKS_ROUTE:           'hooks',
    home:                  Vue.reactive({ counts: {} }),
    hooksState:            Vue.reactive({ ready: true, loading: false, clusterEnabled: true, tabState: 'on' }),
    resolveWidgetHookById: () => ({ hook, entry: null, status }),
    toggleHooksInTab:      async() => {},
    toggleSingleHook:      async(id, on) => {
      asked.push([id, on]);
      throw new Error('An administrator holds this hook.');
    },
    hookDisplayTitle: () => 'Oncall',
    promptAgentWith:  async() => {},
  });

  return { asked, page: mount(() => Vue.h(Widget, { widget: { id: 'w', config: { hook: 'oncall' } } })) };
}

test('Turn on, refused: the reason is said and the button can be pressed again', async() => {
  const { asked, page } = widgetRig({ id: 'oncall', enabled: false });

  click(page.host.querySelector('[data-testid="home-hook-widget-turn-on"]'));
  await flush();
  assert.deepEqual(asked, [['oncall', true]]);
  assert.match(page.host.querySelector('[role="alert"]').textContent, /It could not be turned on: An administrator holds this hook\./);
  assert.notEqual(page.host.querySelector('[data-testid="home-hook-widget-turn-on"]').getAttribute('disabled'), 'true');
  page.unmount();
});

test('Turn off, refused, from a widget that failed: the same', async() => {
  const { page } = widgetRig({ id: 'oncall', enabled: true }, { state: 'failed', error: 'x' });
  const menu = page.vm.$.subTree.component;

  await menu.proxy.onErrorAction('turn-off');
  await flush();
  assert.match(page.host.querySelector('[role="alert"]').textContent, /It could not be turned off/);
  page.unmount();
});
