// The bell about room on this Rancher (designs/capacity, section 7): one item for all that waited long, one for what
// started when there was room again, said once in a spell of waiting and not to somebody who saw it happen, and one for
// each thing that could not start.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as Vue from '@vue/runtime-core';
import * as items from '../inbox-items.mjs';
import * as state from '../inbox-state.mjs';
import { scopedKey } from '../local-scope.mjs';

const { inboxItems, inboxRoomSpell } = items;
const ts = createRequire(import.meta.url)('typescript');
const NOW = Date.now();
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const waits = (n, minutes, over = {}) => ({
  id: `q-${ n }`, kind: 'workspace', what: `Fix #${ n }`, workspace: `lte-issue-${ n }`, since: ago(minutes), late: minutes > 30, mine: true, mayStartNow: false, ...over,
});
const over = (n, minutes, how = 'started', more = {}) => ({
  id: `q-${ n }`, kind: 'workspace', what: `Fix #${ n }`, workspace: `lte-issue-${ n }`, how, by: how === 'started' ? 'room' : '', why: '', at: ago(minutes), waited: 600, ...more,
});
const doc = (line, ended = [], more = {}) => ({ level: 'full', note: '', line, ended, users: [], checkedAt: new Date(NOW).toISOString(), ...more });
const bell = (capacity, room = {}) => inboxItems({
  now: NOW, room: { capacity, from: inboxRoomSpell(capacity, null, NOW)?.from || 0, watched: {}, ...room },
}).map((i) => [i.group, i.title, i.action?.label]);

test('one item for all of them, its count changing in place, and nothing for busy or full alone', () => {
  assert.deepEqual(bell(doc([])), []);
  assert.deepEqual(bell(doc([waits(1, 10)])), [], 'not long yet');
  assert.deepEqual(inboxItems({ now: NOW, room: null }), [], 'an older dev-api, or a reading that failed');
  assert.deepEqual(bell(doc([waits(101, 40), waits(2, 5)])), [['needs', '“Fix #101” has waited over 30 minutes for room on this Rancher.', 'See the line']]);
  const mayPause = { users: [{ workspace: 'lte-x', mayPause: true, doing: [] }] };

  assert.deepEqual(bell(doc(Array.from({ length: 13 }, (_, i) => waits(i, 40)), [], mayPause)), [['needs', '13 things have waited over 30 minutes for room on this Rancher.', 'Make room']]);
  assert.deepEqual(bell(doc([waits(1, 40, { mine: false })])), [], 'an administrator\'s reading has everybody\'s');
});

test('what started when there was room again is news; what waited for its turn or was started by hand is not', () => {
  assert.deepEqual(bell(doc([], [over(1, 5)])), [['fyi', 'There was room again: “Fix #1” started.', 'Open']]);
  assert.deepEqual(bell(doc([], [over(1, 5), over(2, 4)])), [['fyi', 'There was room again: 2 things started.', 'Open']]);
  assert.deepEqual(bell(doc([], [over(1, 5, 'started', { by: 'turn' }), over(2, 4, 'started', { by: 'person' }), over(3, 4, 'taken-out'), over(4, 4, 'started', { mine: false })])), []);
  assert.deepEqual(bell(doc([], [over(1, 5), over(2, 4)]), { watched: { 'q-2': 1 } }), [['fyi', 'There was room again: “Fix #1” started.', 'Open']], 'the other was seen to start');
});

test('a tool\'s workspace stays in its quotes when the bell cuts it short', () => {
  const what = 'Dev server for “The menu stays open after a choice is made in it”';

  assert.equal(bell(doc([], [over(1, 5, 'started', { kind: 'tool', what })]))[0][1], 'There was room again: Dev server for “The menu stays open after a cho…” started.');
});

test('what could not start says why, each on its own, and Open goes to its page', () => {
  const failed = (kind, workspace) => inboxItems({ now: NOW, room: { capacity: doc([], [over(7, 5, 'failed', { kind, workspace, why: 'the node is gone.' })]), from: 1 } })[0];

  assert.deepEqual(bell(doc([], [over(7, 5, 'failed', { why: 'the node is gone.' }), over(8, 5, 'failed')])).map((i) => i[1]), ['“Fix #7” did not start. The node is gone.', '“Fix #8” did not start. Workbench could not find out why.']);
  assert.equal(bell(doc([], [over(7, 5, 'failed', { why: 'Rancher did not answer. Start it again.' })]))[0][1], '“Fix #7” did not start. Rancher did not answer. Start it again.');
  assert.deepEqual([['workspace', 'lte-issue-7'], ['run', ''], ['tool', 'me'], ['tool', 'lte-issue-7']].map(([kind, ws]) => failed(kind, ws).action).map((a) => [a.page, a.workspace]), [['workspace', 'lte-issue-7'], ['automations', ''], ['tools', ''], ['workspace', 'lte-issue-7']]);
});

test('a spell lasts while things join before the last has left, and keeps its beginning after dev-api has let go of its first', () => {
  const at = (minutes) => NOW - minutes * 60_000;
  const first = inboxRoomSpell(doc([waits(2, 50)], [over(1, 40, 'started', { waited: 1800 })]), null, NOW);

  assert.deepEqual(first, { from: at(70), to: NOW });
  assert.equal(inboxRoomSpell(doc([waits(2, 50)]), first, NOW).from, at(70));
  assert.equal(inboxRoomSpell(doc([waits(3, 5)], [over(1, 40, 'started', { waited: 600 })]), null, NOW).from, at(5), 'a new one');
  assert.equal(inboxRoomSpell(doc([waits(3, 5)]), { from: at(90), to: at(60) }, NOW).from, at(5));
  assert.deepEqual(inboxRoomSpell(doc([]), first, NOW), first, 'over, and still what its news is read at');
  assert.equal(inboxRoomSpell(doc([]), null, NOW), null);
});

/** inbox.ts with real watchers over a made-up room, its imports from `given`, else a function that answers nothing. */
async function inbox(given) {
  const js = ts.transpileModule(fs.readFileSync(new URL('../inbox.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^import\s*\{([^}]*)\}\s*from\s*'[^']+';$/gm, (whole, names) => names.split(',').map((n) => n.trim()).filter(Boolean).map((n) => {
      const [name, local = name] = n.split(/\s+as\s+/);

      return `const ${ local } = globalThis.__roomBell.${ local } ?? globalThis.__roomBell.${ name } ?? (() => undefined);`;
    }).join('\n'));

  globalThis.__roomBell = given;

  return import(`data:text/javascript;base64,${ Buffer.from(js).toString('base64') }`);
}

test('the page says it once: seen as it happened it is no news, away it is, and its actions open the sheet and the page', async() => {
  const room = Vue.reactive({ state: 'none', capacity: null });
  const kept = {};
  const listeners = {};
  const went = [];

  const { setInterval } = globalThis;

  // What the bell reads again every ten minutes would hold the run open.
  globalThis.setInterval = () => 0;
  const heard = {};

  globalThis.window = { location: { search: '' }, history: { state: null }, addEventListener: (name, fn) => { heard[name] = fn; } };
  globalThis.document = { visibilityState: 'visible', addEventListener: (name, fn) => { listeners[name] = fn; } };
  const mod = await inbox({
    ...items, ...state, scopedKey: (key) => scopedKey(key, 'u-me'), reactive: Vue.reactive, vueWatch: Vue.watch, watchApi: () => () => {}, room,
    ROOM_PREVIEW: '', watchRoom: () => went.push('watch'), openRoom: () => went.push('sheet'),
    installState: { checked: true, phase: 'ready', devApiReachable: true, admin: false, steps: [] },
    releaseNotice: {}, meNow: { record: null }, updates: {}, updatesView: () => null, ANNOUNCEMENTS: [], OUR_VERSION: '0.0.1',
    storeScopeRun: (fn) => fn(), subscribeNow: () => () => {}, readPrefs: async() => ({}), currentOwner: async() => 'me', readMe: async() => null, readAgentCredential: async() => null, patchPrefs: async() => {},
    readKept: (key) => kept[key] || '', writeKept: (key, value) => { kept[key] = value; },
    dashboardApp: () => ({ config: { globalProperties: { $router: { push: async(to) => went.push(to) } } } }),
    AGENTS_ROUTE: 'automations', TOOLS_ROUTE: 'tools', WORKSPACE_ROUTE: 'workspace', WORKSPACES_ROUTE: 'workspaces', DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_',
  });
  const settle = async() => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  const said = () => mod.inboxState.view.shown.map((i) => i.title);
  const read = async(capacity) => {
    room.state = 'read';
    room.capacity = { ...capacity, checkedAt: new Date().toISOString() };
    await settle();
  };
  const startedNow = (n) => over(n, 0, 'started', { at: new Date().toISOString() });

  mod.inboxView();
  await settle();
  assert.deepEqual([went.splice(0), said()], [['watch'], []]);
  await read(doc([waits(1, 40), waits(2, 40)]));
  assert.deepEqual(said(), ['2 things have waited over 30 minutes for room on this Rancher.']);
  assert.equal(await mod.runInboxAction(mod.inboxState.view.shown[0]), false);
  assert.deepEqual(went.splice(0), ['sheet']);

  // Dismissed in another tab, which keeps it under the person's own key.
  const late = mod.inboxState.view.shown[0];
  const held = kept['inbox.me'];

  kept['inbox.me'] = JSON.stringify({ [late.id]: { fp: String(late.fp), dismissed: Date.now() } });
  heard.storage({ key: 'dev.u.u-other.dev-extension.inbox.me' });
  await settle();
  assert.equal(said().length, 1, 'somebody else\'s');
  heard.storage({ key: 'dev.u.u-me.dev-extension.inbox.me' });
  await settle();
  assert.deepEqual(said(), []);
  kept['inbox.me'] = held || '{}';
  heard.storage({ key: 'dev.u.u-me.dev-extension.inbox.me' });
  await settle();

  // In front of the person: no news. Then away.
  const one = startedNow(1);

  await read(doc([waits(2, 40)], [one]));
  assert.deepEqual(said(), ['“Fix #2” has waited over 30 minutes for room on this Rancher.']);
  globalThis.document.visibilityState = 'hidden';
  listeners.visibilitychange();
  const two = startedNow(2);

  await read(doc([], [one, two]));
  assert.deepEqual(said(), ['There was room again: “Fix #2” started.']);
  await mod.runInboxAction(mod.inboxState.view.shown[0]);
  assert.deepEqual(went.splice(0), [{ name: 'workspace', params: { product: 'dev', cluster: '_', workspace: 'lte-issue-2' } }]);
  // A reading that failed says nothing new and nothing of what it does not know.
  room.state = 'failed';
  await settle();
  assert.deepEqual(said(), []);
  assert.ok(JSON.parse(kept['inbox-room.me']).watched['q-1'], 'and another tab knows it was seen');
  delete globalThis.document;
  delete globalThis.window;
  globalThis.setInterval = setInterval;
});
