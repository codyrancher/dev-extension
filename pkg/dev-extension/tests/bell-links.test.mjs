// Every row of the bell that goes to a page gets there. Open Members gave Rancher's router a whole address, which it takes
// as one inside /dashboard/, so it went to /dashboard/dashboard/dev/…, no page at all. And on a phone the panel is a sheet
// with a history entry of its own: a page gone to before that entry was taken away was undone by the Back that takes it.
// The router, the pages' names and addresses, the browser's history, the panel's presses and the store's are the real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';

import { Vue, compile, read, stub } from './sfc-mount-rig.mjs';
import { moduleOf } from './module-of.mjs';
import * as items from '../inbox-items.mjs';
import * as marks from '../inbox-state.mjs';
import * as record from '../me-record.mjs';
import * as entries from '../history-entry.mjs';

Object.assign(globalThis, { history: window.history, location: window.location });
const { createRouter, createWebHistory } = await import('vue-router');
const back = window.history.back.bind(window.history);

// A browser takes a Back a moment later, from the entry it is on by then; jsdom forgets one once an entry is pushed.
window.history.back = () => setTimeout(back, 10);
const none = () => undefined;
const BASE = '/dashboard/dev/c/_/';

const CONSTANTS = moduleOf('config/constants.ts', {}, [...read('config/constants.ts').matchAll(/^export const (\w+)/gm)].map(([, name]) => name));

/** The pages Workbench gives Rancher, each drawn as nothing. */
function pages() {
  const source = stripTypeScriptTypes(read('routing/index.ts'));
  const imported = [...source.matchAll(/^import (\w+) from '[^']+\.vue';$/gm)].map(([, name]) => name);
  const body = source.replace(/^import[\s\S]*?from '[^']+';$/gm, '').replace(/\(\) => import\(.*\)/g, '{}').replace('export default', 'return');

  return new Function(...imported, ...Object.keys(CONSTANTS), body)(...imported.map(() => ({})), ...Object.values(CONSTANTS)).map(({ route }) => route);
}

const router = createRouter({ history: createWebHistory('/dashboard/'), routes: pages() });

/** What the browser has when nothing is on its way any more: the address, and the page it is. */
async function at() {
  await new Promise((resolve) => setTimeout(resolve, 60));

  return [window.location.pathname + window.location.search + window.location.hash, router.currentRoute.value.name];
}

/** The bell's panel open over the notes, on a phone as its sheet, and what is pressed in it. */
async function bell(phone) {
  await router.push(`${ BASE.replace('/dashboard', '') }strata`);
  const store = moduleOf('inbox.ts', {
    ...items, ...marks, ...record, ...entries, ...CONSTANTS, reactive: Vue.reactive, vueWatch: none, storeScopeRun: none, scopedKey: (key) => key, readKept: none, writeKept: none,
    viewOf: items.inboxView, installState: {}, room: {}, updates: {}, ANNOUNCEMENTS: [], dashboardApp: () => ({ config: { globalProperties: { $router: router } } }),
  }, ['inboxState', 'inboxSheetShown', 'closeInbox', 'runInboxAction']);
  const versions = moduleOf('release-updates.ts', {
    ...CONSTANTS, reactive: Vue.reactive, dashboardApp: () => ({ config: { globalProperties: { $router: router } } }), scopedKey: (key) => key, readKept: none, ANNOUNCEMENTS: [], RELEASE_NOTES: [],
  }, ['runVersionAction']);
  const names = [...read('components/InboxPanel.vue').matchAll(/^ {2}(Box.*|inboxState.*),$/gm)].flatMap(([, line]) => line.split(', '));
  const Panel = compile('components/InboxPanel.vue', {
    ...Object.fromEntries(names.map((name) => [name, stub(name)])), ...items, ...CONSTANTS, ...store, ...versions, SetupAction: stub('SetupAction'), dismissInboxItem: none, restoreInboxItem: none, updatesView: none, updates: {}, openHooksWorkspaceFor: none, subscribeNow: none,
  });
  const panel = { ...Panel.methods, $router: router, $emit: store.closeInbox, errors: {}, sayDone: none };

  store.inboxState.open = true;
  if (phone) {
    store.inboxSheetShown();
    assert.equal(entries.historyEntryTop(window.history.state), 'devInboxSheet', 'the sheet is up');
  }

  return panel;
}

const ask = (url) => ({ id: 'session-ask', mode: 'route', url });
/** Where each action that goes to a page goes, by what else is in it. */
const GOES = {
  'open-members': [[{}, 'workspaces?open=members']],
  'open-shared':  [[{}, 'workspaces?tab=shared']],
  'open-hook':    [[{}, 'hooks']],
  'open-hooks':   [[{}, 'hooks']],
  'open-tools':   [[{}, 'tools']],
  setup:          [[{}, 'setup']],
  'room-open':    [
    [{ page: 'workspace', workspace: 'lte-issue-101' }, 'workspaces/lte-issue-101'], [{ page: 'automations', run: 'r-1' }, 'automations?run=r-1'],
    [{ page: 'tools' }, 'tools'], [{ page: 'workspaces' }, 'workspaces'],
  ],
  route:         [[{ route: CONSTANTS.SKILLS_ROUTE }, 'skills']],
  'session-ask': [[ask('/dashboard/dev/c/_/tools'), 'tools'], [ask('/dev/c/_/strata/note/n-1'), 'strata/note/n-1'], [ask('settings'), 'settings']],
};
/** What stays on the page: a sheet, a list over it, a new tab, or the row itself. */
const STAYS = [
  'read-transcripts', 'notes', 'retry', 'github', 'github-replace', 'connection-replace', 'connection-open', 'signin', 'renew', 'connect', 'vpn', 'github-signin', 'reload', 'room',
];

test('each action a row of the bell can have is known here, to go to a page or to stay', () => {
  const store = read('inbox.ts');
  const run = store.slice(store.indexOf('export async function runInboxAction'), store.indexOf('export async function answerAsk'));
  const ids = [
    ...[...read('components/InboxPanel.vue').matchAll(/item\.action\?\.id === '([\w-]+)'/g)], ...run.matchAll(/^ {2}case '([\w-]+)':/gm),
  ].map(([, id]) => id);

  assert.deepEqual([...new Set(ids)].sort(), [...Object.keys(GOES), ...STAYS].sort());
});

const ROWS = [
  ...Object.entries(GOES).flatMap(([id, ways]) => ways.map(([more, to]) => [`${ id } to ${ to }`, (panel) => panel.act({ id: 'one', action: { id, ...more } }), to])),
  ['a hook\'s Open the hook to hooks', (panel) => panel.pickHookUpgrade({ id: 'one' }, 'open-hook'), 'hooks'],
  ['the version\'s history to settings', (panel) => panel.pickVersion({ id: 'one' }, 'history'), 'settings#dev-version-history'],
];

for (const phone of [false, true]) {
  for (const [name, press, to] of ROWS) {
    test(`${ phone ? 'on a phone, ' : '' }${ name }`, async() => {
      await press(await bell(phone));
      const [address, page] = await at();

      assert.equal(address, BASE + to);
      assert.notEqual(page, CONSTANTS.HOOK_CATCHALL_ROUTE, 'a page of Workbench\'s own');
      assert.equal(page, router.resolve((BASE + to).replace('/dashboard', '')).name);
    });
  }
}
