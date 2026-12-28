// A new person's first open of My Work: until GitHub is connected it asks for that, once, and offers nothing that
// cannot work yet. It had asked for it in every open widget, under gray boxes that looked like loading, beside
// Suggested work.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  Vue, click, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';
import * as homeLayout from '../home-layout.mjs';
import * as cache from '../my-work-cache.mjs';

const names = (file) => [...read(file).matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g)).filter((n) => n !== 'as');
/** Every name a file imports, a component as a stub that draws its slots and anything else as an empty function. */
const stubs = (file) => Object.fromEntries(names(file).map((name) => [name, /^[A-Z][a-z]/.test(name) ? stub(name) : () => '']));
const NarrowMixin = { data: () => ({ narrow: false }) };
const steps = (github) => [{ id: 'cluster', state: 'done', required: true }, { id: 'github', state: github, required: true }];
const setupOf = (github) => ({ checked: true, ready: github === 'done', steps: steps(github) });

function myWork({ github = 'todo', workspaces = 0, doc = null } = {}) {
  const home = Vue.reactive({ setup: setupOf(github), prefs: {}, queue: { work: null }, jira: {}, asking: null });
  const Page = compile('pages/MyWork.vue', {
    ...stubs('pages/MyWork.vue'), ...homeLayout, ...cache, home, NarrowMixin,
    Page:              stub('Page', { slots: ['lede', 'actions'] }),
    HomeFrame:         {
      props: ['widget', 'open', 'connected'],
      emits: ['update:open'],
      render() {
        return Vue.h('button', { 'data-widget': this.widget.id, 'data-open': String(this.open), 'data-connected': String(this.connected), onClick: () => this.$emit('update:open', !this.open) });
      },
    },
    UiSplitButton:     { props: ['options', 'testid'], render() { return Vue.h('div', { 'data-testid': this.testid }, this.options.map((o) => o.id).filter(Boolean).join(' ')); } },
    layoutSource:      { known: true, doc },
    layoutPreview:     () => null,
    layoutLines:       () => ({ problem: '', unread: '', all: [] }),
    serviceState:      (id) => home.setup.steps.find((s) => s.id === id)?.state || 'unknown',
    firstStepsShown:   () => false,
    firstStepsRecordNow: () => ({ review: null }),
    WIDGETS:           { workspaces: { count: () => workspaces } },
    meNow:             { record: { owner: 'u-1' }, known: true },
    meRecordAgentOwn:  () => true,
    readMe:            async() => ({}),
    useSources:        () => () => {},
    watchLayout:       () => () => {},
    readKept:          () => '',
    customizePrompts:  () => ['On My Work, move My pull requests above Workbench'],
    FIRST_RUN_CUSTOMIZE: { heading: 'Customize My Work', text: '', face: 'Ask the agent' },
    useNow:            () => 0,
  });
  const page = mount(() => Vue.h({ ...Page, beforeCreate() { this.$route = { hash: '' }; this.$store = {}; } }));

  return {
    home, page,
    open:  () => [...page.host.querySelectorAll('[data-open=true]')].map((el) => el.dataset.widget),
    shown: () => [...page.host.querySelectorAll('[data-widget]')].map((el) => el.dataset.widget),
    has:   (id) => !!page.host.querySelector(`[data-testid="${ id }"]`),
    text:  (id) => page.host.querySelector(`[data-testid="${ id }"]`)?.textContent || '',
    press: (id) => click(page.host.querySelector(`[data-widget="${ id }"]`)),
  };
}

test('before GitHub is connected: the first card, closed headings, and nothing else to press', async(t) => {
  const it = myWork();

  t.after(() => it.page.unmount());
  await flush();
  assert.deepEqual(it.shown(), ['setup', 'next', 'review', 'mine', 'issues', 'workspaces']);
  assert.deepEqual(it.open(), ['setup'], 'one step at a time, the open first review with it');
  assert.equal(it.has('my-work-customize-card'), false, 'nothing on the page to arrange yet');
  assert.doesNotMatch(it.text('my-work-refresh'), /github/, 'there is no GitHub to read');
  assert.match(it.text('my-work-refresh'), /refresh .*edit-0/);

  it.press('issues');
  await flush();
  assert.deepEqual(it.open(), ['setup', 'issues'], 'a heading still opens for whoever presses it');

  it.home.setup = setupOf('done');
  await flush();
  assert.deepEqual(it.open(), ['setup', 'next', 'review', 'issues', 'workspaces'], 'connected, the page opens by itself, as its layout says');
  assert.equal(it.has('my-work-customize-card'), true);
  assert.match(it.text('my-work-refresh'), /github/);
});

test('a token that stopped working closes only what GitHub fills: the person\'s workspaces stay', async(t) => {
  const it = myWork({ github: 'failed', workspaces: 3 });

  t.after(() => it.page.unmount());
  await flush();
  assert.deepEqual(it.open(), ['setup', 'workspaces']);
});

test('what a layout holds that needs no GitHub starts as the layout says', () => {
  const start = (type, over = {}, on = {}) => homeLayout.widgetStartsOpen({ type, collapsed: false, config: {}, ...over }, { connected: false, ...on });

  assert.deepEqual(['jira', 'hook-widget', 'setup'].map((type) => start(type)), [true, true, true]);
  assert.equal(start('jira', { collapsed: true }), false);
  assert.deepEqual(['next-up', 'pr-list', 'issue-list', 'dependabot'].map((type) => start(type)), [false, false, false, false]);
  assert.equal(start('pr-list', { config: { source: 'review' } }, { reviewed: false }), false, 'nor for a first review, which needs GitHub too');
  assert.equal(start('pr-list', { collapsed: true, config: { source: 'review' } }, { connected: true, reviewed: false }), true);
  assert.equal(start('pr-list', { collapsed: true, config: { source: 'mine' } }, { connected: true, reviewed: false }), false);
});

test('a widget\'s heading offers Suggested work and counts GitHub\'s work only once GitHub is connected', async(t) => {
  const Frame = compile('components/home/HomeFrame.vue', {
    ...stubs('components/home/HomeFrame.vue'), ...homeLayout, ...cache, NarrowMixin,
    Section: { props: ['count', 'title'], render() { return Vue.h('section', { 'data-count': String(this.count) }, [this.$slots.actions?.(), this.$slots.default?.()]); } },
    WIDGETS: Object.fromEntries(['next-up', 'issue-list', 'workspaces'].map((type) => [type, { component: { render: () => null }, count: () => 4 }])),
    home:    { queue: { checkedAt: '2026-05-06T10:00:00Z' } },
    meNow:   { record: { owner: 'u-1' } },
    useNow:  () => Date.parse('2026-05-06T12:00:00Z'),
    agoWords: () => '2 hours ago',
    readKept: () => '',
  });
  const props = Vue.reactive({ widget: { id: 'next', type: 'next-up', title: 'Workbench' }, open: false, connected: false });
  const page = mount(() => Vue.h(Frame, props));
  const said = () => [!!page.host.querySelector('[data-testid="workbench-suggested-work"]'), !!page.host.querySelector('[data-testid="next-up-github-age"]'), page.host.querySelector('section').dataset.count];

  t.after(() => page.unmount());
  await flush();
  assert.deepEqual(said(), [false, false, 'null']);
  props.connected = true;
  await flush();
  assert.deepEqual(said(), [true, true, '4']);
  Object.assign(props, { widget: { id: 'workspaces', type: 'workspaces', title: 'Recent workspaces' }, connected: false });
  await flush();
  assert.equal(said()[2], '4', 'workspaces are counted without GitHub');
});

test('opened without GitHub, Workbench draws no gray boxes for a filter bar that is not coming', () => {
  const template = read('components/home/widgets/NextUpWidget.vue');
  const at = template.indexOf('part="filters"');
  const shown = /v-else-if="([^"]+)"/.exec(template.slice(template.lastIndexOf('<NextUpSkeleton', at), at))[1];
  const drawn = (scope) => !!new Function(...Object.keys(scope), `return ${ shown };`)(...Object.values(scope));

  assert.equal(drawn({ loading: true, syncing: false, githubLine: 'Connect GitHub to see this.' }), false);
  assert.equal(drawn({ loading: true, syncing: false, githubLine: '' }), true, 'they stand in for the bar while it loads');
});

test('an issue is followed by reading it from GitHub, so that is offered once GitHub is connected', async(t) => {
  const state = Vue.ref('todo');
  const Widget = compile('components/home/widgets/IssueListWidget.vue', {
    ...stubs('components/home/widgets/IssueListWidget.vue'),
    WorkList:          { render() { return Vue.h('div', this.$slots.empty()); } },
    ConnectGithub:     { props: ['github'], render() { return Vue.h('p', { 'data-connect': this.github }); } },
    UiDisclosure:      { render() { return Vue.h('div', { 'data-follow': '' }); } },
    UiEmptyState:      { props: ['title'], render() { return Vue.h('p', this.title); } },
    home:              Vue.reactive({ queue: { work: null }, followed: [] }),
    serviceState:      () => state.value,
    issueRows:         () => [],
    stepsFor:          () => [],
  });

  for (const source of ['assigned-followed', 'followed']) {
    const page = mount(() => Vue.h(Widget, { widget: { id: 'issues', type: 'issue-list', config: { source, showStages: false, rows: 5, columns: [] } } }));
    const said = () => [page.host.querySelector('[data-connect]')?.dataset.connect || '', !!page.host.querySelector('[data-follow]')];

    t.after(() => page.unmount());
    state.value = 'todo';
    await flush();
    assert.deepEqual(said(), ['todo', false], source);
    state.value = 'done';
    await flush();
    assert.deepEqual(said(), ['', true], source);
  }
});
