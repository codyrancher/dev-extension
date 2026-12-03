// The inbox's Dismiss of 2026-12-03: the person dismissed "Your Confluence token stopped working" on a phone and it
// stayed. The mark was saved, in this browser and in their preferences, but nothing derived the list from it again. The
// inbox starts once per tab, the first time something asks, and the first to ask is the bell's `mounted`; Vue gives a
// watcher made while a component is current to that component and stops it when the component unmounts. So once the
// bell had left the page (any Rancher page, or signing in again after the session expired), the inbox's watchers were
// gone for good. These run that shape under Vue's own renderer, and hold every once-per-tab store to the tab's scope
// (store-scope.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createRenderer, h, nextTick, reactive, watch,
} from '@vue/runtime-core';
import { storeScopeRun } from '../store-scope.mjs';
import { inboxItems, inboxView } from '../inbox-items.mjs';
import { inboxStateMark } from '../inbox-state.mjs';
import { setupStatusOf } from '../setup-status.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const NOW = Date.parse('2026-12-03T06:15:00Z');

// A renderer with no DOM: the components only have to mount and unmount.
const { createApp } = createRenderer({
  insert:         () => {},
  remove:         () => {},
  createElement:  (tag) => ({ tag }),
  createText:     (text) => ({ text }),
  createComment:  (text) => ({ text }),
  setText:        () => {},
  setElementText: () => {},
  parentNode:     () => null,
  nextSibling:    () => null,
  patchProp:      () => {},
});

const install = { checked: true, phase: 'ready', devApiReachable: true, admin: true, steps: [] };
// The person's list that morning: Confluence's token marked refused, with no expiry (so its fingerprint is "undefined").
const ITEMS = inboxItems({
  install,
  setup:         setupStatusOf({
    install, keys: ['GH_TOKEN'], github: { fatal: false, login: 'octo', detail: '' }, prefs: { cli: 'claude' }, health: null, workspaces: [], owner: 'me', read: true,
  }),
  health:        null,
  update:        { ours: '0.3.881', installed: '0.3.881', release: null },
  credential:    null,
  asks:          [],
  connections:   { set: ['confluence'], meta: { confluence: { problem: 'refused' } } },
  liveDiff:      { differs: false },
  announcements: [],
  now:           NOW,
});
const CONFLUENCE = ITEMS.find((item) => item.id === 'connection-confluence');

/** inbox.ts's shape: marks as a source, the list derived from them by a watcher, started once by the first to ask. */
function inboxStore({ scoped }) {
  const src = reactive({ local: {} });
  const state = reactive({ view: { shown: [], dismissed: [] } });
  let started = false;
  const recompute = () => {
    state.view = inboxView(ITEMS, src.local, NOW);
  };
  const follow = () => {
    watch(src, recompute, { deep: true });
    recompute();
  };

  return {
    state,
    start() {
      if (!started) {
        started = true;
        scoped ? storeScopeRun(follow) : follow();
      }
    },
    // inbox.ts's mark(): the new mark into the source, which is all a dismissal writes.
    dismiss(item) {
      src.local = { ...src.local, [item.id]: inboxStateMark(src.local[item.id], item, 'dismissed', NOW) };
    },
  };
}

/** The shell with its bell, which starts the inbox as it mounts; `away` puts a Rancher page in its place. */
function page(store) {
  const where = reactive({ away: false });
  const Bell = {
    mounted() {
      store.start();
    },
    render: () => h('bell'),
  };

  createApp({ render: () => (where.away ? h('rancher-page') : h(Bell)) }).mount({ tag: 'body' });

  return {
    async leave() {
      where.away = true;
      await nextTick();
    },
    async back() {
      where.away = false;
      await nextTick();
    },
  };
}

const shown = (store) => store.state.view.shown.map((item) => item.id);

test('the morning\'s list has the Confluence item, dismissible', () => {
  assert.ok(CONFLUENCE, 'listed');
  assert.equal(CONFLUENCE.dismissible, true);
  assert.equal(CONFLUENCE.title, 'Your Confluence token stopped working (it was refused).');
});

test('a dismissal takes the item off the list while the bell that started the inbox is still up', async() => {
  const store = inboxStore({ scoped: true });

  page(store);
  await nextTick();
  assert.ok(shown(store).includes(CONFLUENCE.id));
  store.dismiss(CONFLUENCE);
  await nextTick();
  assert.ok(!shown(store).includes(CONFLUENCE.id));
  assert.deepEqual(store.state.view.dismissed.map((item) => item.id), [CONFLUENCE.id], 'listed under Show dismissed');
});

test('after leaving Workbench and coming back, a dismissal still takes the item off the list', async() => {
  const store = inboxStore({ scoped: true });
  const tab = page(store);

  await nextTick();
  await tab.leave();
  await tab.back();
  store.dismiss(CONFLUENCE);
  await nextTick();
  assert.ok(!shown(store).includes(CONFLUENCE.id));
});

test('the cause: started in the bell\'s scope, the mark is saved and the list never changes after the bell leaves', async() => {
  const store = inboxStore({ scoped: false });
  const tab = page(store);

  await nextTick();
  await tab.leave();
  await tab.back();
  store.dismiss(CONFLUENCE);
  await nextTick();
  assert.ok(shown(store).includes(CONFLUENCE.id), 'Vue stopped the watchers with the bell; if this fails, the scope is no longer needed');
});

test('every store that starts once per tab and makes Vue watchers makes them in the tab\'s scope', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(PKG, dir), { withFileTypes: true })) {
      const rel = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!['node_modules', 'tests', 'e2e', 'dist-pkg', 'ext-api', 'dev-api', 'scripts'].includes(entry.name)) {
          walk(rel);
        }
      } else if (/\.(ts|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
        files.push(rel);
      }
    }
  };

  walk('.');
  const stores = files.filter((file) => {
    const text = read(file);
    const vueWatch = text.match(/import \{[^}]*\bwatch(?: as (\w+))?[^}]*\} from 'vue';/);

    return vueWatch && /if \(started\)/.test(text) && new RegExp(`\\b${ vueWatch[1] || 'watch' }\\(`).test(text);
  });

  assert.deepEqual(stores.sort(), ['inbox.ts', 'setup-status.ts']);
  for (const file of stores) {
    const text = read(file);
    const start = text.slice(text.indexOf('function start(): void {'), text.indexOf('\nfunction follow(): void {'));

    assert.match(text, /import \{ storeScopeRun \} from '\.\/store-scope\.mjs';/, file);
    assert.match(start, /started = true;[\s\S]*storeScopeRun\(follow\);\n\}/, file);
    assert.doesNotMatch(start, /\b(vueWatch|watch)\(/, `${ file }: no watcher is made outside follow()`);
  }
});

test('the release item\'s caret sheet opens above the inbox\'s sheet it is opened from', () => {
  const sheet = read('ui/base/UiActionSheet.vue');
  const popover = read('components/DevPopover.vue');

  assert.match(popover, /calc\(var\(\$\{ this\.overToast \? '--dev-z-toast' : '--dev-z-popover' \}\) \+ \$\{ this\.depth/);
  assert.match(sheet, /zIndex: `calc\(var\(--dev-z-popover\) \+ \$\{ this\.depth \}\)`/);
  assert.match(sheet, /\.ui-action-sheet \{[^}]*z-index:\s+var\(--dev-z-popover\);/);
  assert.doesNotMatch(sheet, /--dev-z-modal/);
});
