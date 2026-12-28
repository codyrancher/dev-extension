// A workspace's own page on a Rancher with no room for it (designs/capacity/design.md, section 4): opening a paused one
// never puts it in line, what it says about its place, and that a level nobody can read leaves it as it always was.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Vue, compile, stub, flush, click, read } from './sfc-mount-rig.mjs';
import { roomModule } from './room-rig.mjs';
import { roomPreviewCapacity } from '../room-previews.mjs';
import * as words from '../room-words.mjs';
import * as startView from '../workspace-start-view.mjs';
import { identityQuoted, identityTitle } from '../workspace-identity.mjs';

const NAME = 'lte-issue-101';
const AT = Date.now();
const paused = { name: NAME, state: 'stopped', replicas: 0, ready: 0 };
const running = { name: NAME, state: 'running', replicas: 1, ready: 1 };

const SetupAction = {
  props: ['face', 'menu', 'about', 'busy', 'variant', 'testid'],
  emits: ['pick'],
  render() {
    return Vue.h('div', [this.face, ...this.menu].map((row) => Vue.h('button', { 'data-id': row.id, onClick: () => this.$emit('pick', row.id) }, row.label)));
  },
};

/** Every name a component's script imports, each a stub that draws its slots, or a function that does nothing. */
const stubsOf = (source) => Object.fromEntries([...source.matchAll(/^import ([\s\S]*?) from/gm)]
  .flatMap((m) => m[1].replace(/[{}]/g, ',').split(',').map((n) => n.trim()).filter(Boolean))
  .map((name) => [name, /^[A-Z][a-z]/.test(name) ? stub(name, { slots: ['trail'] }) : () => {}]));

/** The page open on a workspace that reads as `workspace`, its starts answered by `answers` in turn. */
async function open({ workspace = paused, capacity = null, answers = [], setup = null, listed = null, query = {}, instance = null, status = null, server = () => ({}) } = {}) {
  const module = roomModule((path, init) => (path === '/capacity' ? capacity : server(path, init)));
  const starts = [];
  const source = read('pages/WorkspaceDetail.vue').replace(/^(import .*';) \/\/.*$/gm, '$1');
  const ask = {
    data:    () => ({ asking: null }),
    methods: {
      askText(question) {
        return new Promise((resolve) => {
          this.asking = { question, answer: (ok, text = '') => { this.asking = null; resolve(ok ? text : null); } };
        });
      },
    },
  };
  const state = { workspace };
  const deps = {
    ...stubsOf(source),
    ...words, ...module, ...startView, ask,
    WorkspaceStart: compile('components/WorkspaceStart.vue', {
      ...stubsOf(read('components/WorkspaceStart.vue')), ...startView, SetupAction, subscribeNow: () => () => {},
    }),
    getWorkspace:            async() => state.workspace,
    startWorkspaceVia:       async(name, room) => { starts.push([name, room]); const answer = answers.shift() || { running: true }; state.workspace = answer.running ? running : state.workspace; return answer; },
    setWorkspaceRunningVia:  async() => ({}),
    retrySetup:              async(...a) => { starts.push(['make', ...a]); return null; },
    readMe:                  async() => null,
    knownStatus:             () => status,
    workspaceTitle:          identityTitle,
    identityQuoted,
    meRecordKeeps:           () => true,
    meNow:                   { record: null },
    registrarState:          { list: listed ? { workspaces: [{ name: NAME, ...listed }] } : null },
    workspaceSetups:         Vue.reactive({ byName: setup ? { [NAME]: setup } : {} }),
    setupActive:             () => false,
    listSharedWorkspaces:    async() => [],
    missingCluster:          async() => false,
    workspaceInstance:       async() => instance,
    workspaceFromInstance:   () => ({ ...paused, state: 'starting', namespace: '' }),
    workspacePod:            async() => (state.workspace?.replicas ? 'pod-1' : ''),
    workspaceLogTail:        async() => '',
    devServerState:          async() => ({ paused: false }),
    identityOf:              () => ({ leased: true }),
    workspaceIdentity:       () => ({}),
    pageVisit:               () => ({ onVisit: (go) => { go(); return () => {}; }, visited: () => true }),
    readKept:                () => '',
    prTabs:                  () => [],
    subscribeNow:            () => () => {},
    watch:                   () => () => {},
  };
  const Page = compile('pages/WorkspaceDetail.vue', deps, source);
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(Page, { ref: 'page', name: NAME }) });

  app.config.globalProperties.$route = { query, params: {} };
  app.config.globalProperties.$store = {};
  app.config.globalProperties.$fetchState = { pending: false };
  app.directive('clean-tooltip', {});
  const root = app.mount(host);

  await flush(4);
  if (capacity) {
    module.push(capacity);
  }
  await Page.fetch.call(root.$refs.page);
  await flush(12);

  return {
    module, starts, page: root.$refs.page, text: () => host.textContent, at: (q) => host.querySelector(q), buttons: () => [...host.querySelectorAll('button')].map((b) => b.textContent.trim()),
    async press(id) {
      click(host.querySelector(`[data-id="${ id }"]`));
      await flush(12);
    },
    close: () => { app.unmount(); host.remove(); },
  };
}

test('it is called what the lists call it: its own title, else its issue\'s, else its name without the lease\'s mark', async() => {
  const held = { running: false, held: { level: 'busy', reason: 'processor' } };
  const heading = async(of) => {
    const it = await open({ capacity: roomPreviewCapacity('busy', AT), answers: [held], ...of });
    const text = it.text();

    it.close();

    return /(.*?) is paused/.exec(text)[1].trim();
  };

  assert.equal(await heading({ workspace: { ...paused, title: 'Menu stays open' }, status: { title: 'Another' } }), '“Menu stays open”');
  assert.equal(await heading({ status: { title: 'Menu stays open' } }), '“Menu stays open”');
  assert.equal(await heading({}), '“issue-101”');
  // And the question that pauses it names it as the page behind it does.
  const up = await open({ status: { title: 'Menu stays open' }, server: (path) => (path.endsWith('/pause') ? { ask: true, doing: [{ kind: 'working' }] } : {}) });

  up.page.pauseWorkspace();
  await flush(8);
  assert.equal(up.page.asking.question.title, 'Pause “Menu stays open”?');
  assert.match(up.page.clusterGoneWords, /^“Menu stays open” was made on cluster /);
  up.close();
  // Asked for and not made yet: only its setup knows what it is about.
  const line = { ...roomPreviewCapacity('busy', AT).line[0], workspace: NAME, kind: 'workspace', place: 2 };
  const it = await open({ workspace: null, instance: { metadata: { name: NAME } }, setup: { state: 'working', title: 'Menu stays open', line }, capacity: { ...roomPreviewCapacity('busy', AT), line: [line] } });

  assert.match(it.text(), /“Menu stays open” is 2nd in line/);
  it.close();
});

test('with room it starts by being opened; with a level nobody can read it does too', async() => {
  for (const capacity of [{ level: 'ok', note: '' }, null]) {
    const it = await open({ capacity });

    assert.deepEqual(it.starts, [[NAME, 'open']]);
    assert.doesNotMatch(it.text(), /is paused|in line/);
    assert.ok(it.at('[data-stub="WorkspaceRail"]'));
    it.close();
  }
});

test('opened while busy it stays paused, out of line; Wait in line puts it there and opens no sheet', async() => {
  const line = { ...roomPreviewCapacity('busy', AT).line[0], workspace: NAME, kind: 'start', place: 3 };
  const it = await open({ capacity: roomPreviewCapacity('busy', AT), answers: [{ running: false, held: { level: 'busy', reason: 'processor', mayStartNow: true } }, { running: false, line }] });

  assert.match(it.text(), /“issue-101” is paused\s*This Rancher is busy, so it did not start by itself\./);
  assert.deepEqual(it.buttons(), ['Wait in line', 'Start now', 'Make room']);
  assert.deepEqual(it.starts, [[NAME, 'open']]);
  await it.press('wait');
  assert.deepEqual(it.starts[1], [NAME, 'wait']);
  assert.match(it.text(), /“issue-101” is 3rd in line/);
  assert.equal(it.module.room.sheet.open, false);
  it.close();
});

test('Start now from there does not wait; and once there is room again it is only paused', async() => {
  const held = { running: false, held: { level: 'busy', reason: 'processor', mayStartNow: true } };
  const now = await open({ capacity: roomPreviewCapacity('busy', AT), answers: [held] });

  await now.press('start');
  assert.deepEqual(now.starts, [[NAME, 'open'], [NAME, 'now']]);
  now.close();

  const eased = await open({ capacity: roomPreviewCapacity('busy', AT), answers: [held] });

  eased.module.push({ level: 'ok', note: '' });
  await flush();
  assert.match(eased.text(), /“issue-101” is paused\s*Start it to work in it\./);
  assert.deepEqual(eased.buttons(), ['Start it']);
  // Not held back because the page could not read: only a reading says there is room again.
  eased.close();
});

test('in line already: opening it asks for nothing, and Take it out leaves it paused', async() => {
  const capacity = roomPreviewCapacity('full', AT);
  const line = { ...capacity.line[0], workspace: NAME, kind: 'start', mayStartNow: false };

  capacity.line = [line];
  const it = await open({ capacity, server: (path) => (path === '/capacity/line' ? { done: [line.id], refused: [], line: [] } : {}) });

  assert.deepEqual(it.starts, []);
  assert.match(it.text(), /This Rancher is full\. It starts by itself when there is room\./);
  await it.press('take-out');
  assert.deepEqual(it.module.asked.filter((c) => c.startsWith('POST')), [`POST /capacity/line {"do":"take-out","ids":["${ line.id }"]}`]);
  assert.deepEqual(it.starts, [], 'and it is not opened again by that');
  assert.match(it.text(), /“issue-101” is paused/);
  it.close();
});

test('asked for and not made yet: only its Installation is there, and the page says its place and not that it is missing', async() => {
  const line = { ...roomPreviewCapacity('busy', AT).line[0], workspace: NAME, kind: 'workspace', place: 2 };
  const it = await open({ workspace: null, instance: { metadata: { name: NAME } }, setup: { state: 'working', line }, capacity: { ...roomPreviewCapacity('busy', AT), line: [line] } });

  assert.equal(it.at('[data-testid="workspace-cant-open"]'), null);
  assert.match(it.text(), /“issue-101” is 2nd in line/);
  assert.deepEqual(it.starts, []);
  it.close();
});

test('taken out before it was made: Make it now', async() => {
  const it = await open({ workspace: { ...paused }, setup: { state: 'failed', takenOut: true }, answers: [{ running: false, held: { level: 'full' } }], capacity: { level: 'ok', note: '' } });

  assert.match(it.text(), /“issue-101” was not made\s*It was taken out of line\./);
  await it.press('make');
  assert.deepEqual(it.starts.at(-1), ['make', NAME, 'now']);
  it.close();
});

test('taken out before it was made, as dev-api lists it: starting, with the mark', async() => {
  const listed = { state: 'starting', detail: 'not made', takenOut: true };
  const it = await open({ workspace: { ...paused, ...listed }, listed, setup: { state: 'failed', takenOut: true }, capacity: { level: 'ok', note: '' } });

  assert.match(it.text(), /“issue-101” was not made\s*It was taken out of line\./);
  assert.doesNotMatch(it.text(), /to answer/);
  assert.deepEqual(it.starts, [], 'opening it starts nothing');
  it.close();
});

test('taken out of line, but made before: its setup says so and its row does not, so it is only paused', async() => {
  const it = await open({ listed: { state: 'stopped' }, setup: { state: 'failed', takenOut: true }, answers: [{ running: false, held: { level: 'full' } }], capacity: { level: 'ok', note: '' } });

  assert.match(it.text(), /“issue-101” is paused/);
  assert.doesNotMatch(it.text(), /was not made/);
  it.close();
});

test('slower for now: said after a minute of it, and until a minute after it ended', async() => {
  const it = await open({ workspace: running, capacity: { ...roomPreviewCapacity('slowed', AT), slowed: [{ workspace: NAME, tool: '', since: new Date(AT - 30_000).toISOString() }] } });
  const says = async(now) => {
    it.page.seeSlowed(now);
    await flush();

    return !!it.at('[data-testid="dev-workspace-slowed"]');
  };

  assert.equal(await says(AT), false);
  assert.equal(await says(AT + 31_000), true);
  it.module.push({ level: 'ok', note: '', slowed: [] });
  assert.equal(await says(AT + 60_000), true);
  assert.equal(await says(AT + 92_000), false);
  it.close();
});

test('what Create made is called what Workspaces calls it, in quotes', () => {
  const source = read('components/CreateWorkspaceModal.vue');
  const line = { kind: 'workspace', place: 2 };
  const said = (waits) => compile('components/CreateWorkspaceModal.vue', {
    ...stubsOf(source), ...words, identityQuoted, identityTitle, workspaceSetups: { byName: {} }, workspaceLine: () => waits,
  }).computed.madeWords.call({ made: NAME });

  assert.deepEqual([said(null), said(line)], ['“issue-101” is starting.', '“issue-101” is 2nd in line and starts by itself.']);
});
