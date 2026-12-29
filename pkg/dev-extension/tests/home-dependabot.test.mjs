// Which repository My Work reads Dependabot for: the default app's, known only once the apps are read, so the widget
// and Next up follow it when it changes, and start when GitHub is connected rather than at the next half minute.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, compile, flush, mount, stub,
} from './sfc-mount-rig.mjs';

const UI = ['Stack', 'Section', 'UiBadge', 'UiText', 'UiLink', 'ConnectGithub'];

/** The widget over a page whose repository and GitHub state the test sets; `reads` is what is being followed. */
function widgetRig(github = 'done') {
  const at = Vue.reactive({ repo: 'example/first', github });
  const reads = [];
  const deps = {
    ...Object.fromEntries(UI.map((name) => [name, stub(name)])),
    WorkList:       { render: () => null },
    WorkRow:        { render: () => null },
    alertRows:      () => [],
    rowActions:     () => [],
    allowedMerges:  () => ({}),
    home:           Vue.reactive({ botReviews: {} }),
    homeRepo:       () => at.repo,
    dependabotOf:   () => ({
      groups: [], prs: [], error: '', loaded: true,
    }),
    serviceState:   () => at.github,
    liveDependabot(repo) {
      reads.push(repo);

      return () => reads.splice(reads.indexOf(repo), 1);
    },
    checkBadges:    () => [],
    workspaceRoute: () => null,
    ago:            () => '',
  };
  const Widget = compile('components/home/widgets/DependabotWidget.vue', deps);
  const config = { repo: '', show: ['alerts', 'prs'], minSeverity: 'low', rows: 5 };

  return { at, reads, page: mount(() => Vue.h(Widget, { widget: { id: 'dependabot', config } })) };
}

test('the apps land and name another default repository: that one is followed, the first no longer', async() => {
  const { at, reads, page } = widgetRig();

  await flush();
  assert.deepEqual(reads, ['example/first']);
  at.repo = 'example/second';
  await flush();
  assert.deepEqual(reads, ['example/second']);
  page.unmount();
  assert.deepEqual(reads, []);
});

test('nothing is followed until GitHub is connected, and then at once', async() => {
  const { at, reads, page } = widgetRig('todo');

  await flush();
  assert.deepEqual(reads, []);
  at.github = 'done';
  await flush();
  assert.deepEqual(reads, ['example/first']);
  page.unmount();
});
