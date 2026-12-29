// The layers that Back closes on a phone - the conversation list (GlobalConversations) and the conversation dialog
// (ConversationModal) - and how often each way out of them goes back through history.
//
// Each keeps an entry in history while it is up, marked with an id of that entry, and every entry pushed over it copies
// the marks under it. A mark that said only what kind of layer it was (`true`, a count) was then found on entries that
// were not the layer's own, so after a reload a × went back, landed on a copy and did nothing (2026-12-05: "The close
// button on modals appears to only be working sometimes now").
//
// And history.back() is a task. Until it lands, history.state is still the entry it leaves, so two ways out in one tick
// both read the same entry and both went back for it. The phone's ☰ did that with a conversation open over the list:
// three Backs for two entries, the third past Workbench's first entry, onto the Rancher login page a GitHub sign-in leaves
// under it, which says "Log in again to continue." (2026-12-16: five sign-ins in four hours, no session ended). The old
// fake history here went back at once, so a second Back in a tick saw the new state and these tests could not see it.
// This one is a browser's: pushState at once, every Back a task of its own, from wherever the one before landed. And
// the dialog, the list and the shell's menu button are the real ones, compiled from their .vue files and mounted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import * as historyEntry from '../history-entry.mjs';
import * as conversationModal from '../conversation-modal.mjs';
import * as drawerHistoryModule from '../drawer-history.mjs';

const { historyEntryIs, historyEntryMark, historyEntryState } = historyEntry;
const { CONVERSATION_MODAL_HISTORY_KEY: CONVERSATION, conversationModalRegistry } = conversationModal;

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const LIST = 'devConversations';

// Vue's DOM runtime looks for a document when it loads, so the DOM comes first.
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://rancher.test/dashboard/dev/c/_/my-work' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;

const Vue = await import('vue');
const { h, createApp, reactive } = Vue;

const task = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A tab's session history as a browser keeps it. pushState and replaceState change it at once; back() and go() are a
 * task each, run after the microtasks Vue unmounts in, each from wherever the one before landed, and `state` stays the
 * entry they leave until then. The entry under Workbench's first is another document, the login page a sign-in leaves:
 * a Back that reaches it leaves Workbench, with no popstate.
 */
function tabHistory() {
  const entries = [{ doc: 'login', state: null }, { doc: 'page', state: { position: 1 } }];
  const first = 1;
  const calls = { back: 0, gestures: 0 };
  let at = first;
  let pending = 0;
  let left = false;
  const copy = (state) => (state === null || state === undefined ? null : JSON.parse(JSON.stringify(state)));
  const land = (delta) => {
    pending -= 1;
    const to = at + delta;

    if (left || to < 0 || to >= entries.length) {
      return;
    }
    at = to;
    if (entries[at].doc !== 'page') {
      left = true;

      return;
    }
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: copy(entries[at].state) }));
  };
  const traverse = (delta) => {
    pending += 1;
    setTimeout(() => land(delta), 0);
  };

  return {
    get state() {
      return left ? null : copy(entries[at].state);
    },
    pushState(state) {
      entries.splice(at + 1);
      entries.push({ doc: 'page', state: copy(state) });
      at += 1;
    },
    replaceState(state) {
      entries[at] = { ...entries[at], state: copy(state) };
    },
    back() {
      calls.back += 1;
      traverse(-1);
    },
    go(delta = 0) {
      calls.back += Math.max(0, -delta);
      traverse(delta);
    },
    /** The browser's own Back: a phone's back gesture. */
    gesture() {
      calls.gestures += 1;
      traverse(-1);
    },
    /** A page the person went to: vue-router pushes an entry of its own, a fresh state. */
    route() {
      this.pushState({ position: at + 1 });
    },
    /** Whether a Back went past Workbench's first entry, onto the page under it. */
    get left() {
      return left;
    },
    /** How many entries history is above Workbench's first. */
    get above() {
      return at - first;
    },
    get calls() {
      return calls;
    },
    /** Let every Back asked for land, and Vue finish what the pops started. */
    async settle() {
      for (let i = 0; i < 40; i++) {
        await task();
        if (!pending) {
          await task();
          if (!pending) {
            return;
          }
        }
      }
      throw new Error('history never settled');
    },
  };
}

/**
 * vue-router as far as the drawer uses it: its guards, and a navigation the way a link starts one. The guards run in the
 * microtasks after the click, the entry is pushed when the page's code is in (`load` tasks later: a lazy page), and
 * afterEach runs then.
 */
function fakeRouter(tab) {
  const before = [];
  const after = [];

  return {
    beforeEach(fn) {
      before.push(fn);

      return () => before.splice(before.indexOf(fn), 1);
    },
    afterEach(fn) {
      after.push(fn);

      return () => after.splice(after.indexOf(fn), 1);
    },
    isReady: () => Promise.resolve(),
    /**
     * A link pressed: `same` for the page it is on, which pushes nothing. `guards`: the tasks Rancher's own guards, which
     * run before the drawer's, wait on the store.
     */
    async push({ load = 0, same = false, guards = 0 } = {}) {
      await Promise.resolve();
      await Promise.resolve();
      for (let i = 0; i < guards; i++) {
        await task();
      }
      before.forEach((fn) => fn());
      for (let i = 0; i < load; i++) {
        await task();
      }
      if (!same) {
        tab.route();
      }
      after.forEach((fn) => fn());
    },
  };
}

/** A ui/ primitive's stand-in: its slots, in order. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      return h('div', { 'data-ui': name }, Object.values(this.$slots).map((slot) => slot()).flat());
    },
  };
}

const blank = (name) => ({ name, render: () => null });

/** The local names an import line binds, and the names they have where they come from. */
function importNames(what) {
  const out = [];
  const braces = /\{([\s\S]*)\}/.exec(what);
  const lead = what.replace(/\{[\s\S]*\}/, '').replace(/,/g, ' ').trim();

  if (lead) {
    out.push({ local: lead, from: 'default' });
  }
  for (const part of (braces ? braces[1].split(',') : [])) {
    const [name, alias] = part.trim().split(/\s+as\s+/);

    if (name) {
      out.push({ local: (alias || name).trim(), from: name.trim() });
    }
  }

  return out;
}

/** A .vue file as the page builds it: its script, its imports handed in by `provide`, and its compiled template. */
function sfc(rel, provide, { template = true } = {}) {
  const { descriptor } = parse(source(rel), { filename: path.basename(rel) });
  const names = [];
  const values = [];
  // An import line may end in a comment after its semicolon.
  let script = descriptor.script.content.replace(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';[^\n]*$/gm, (_, what, from) => {
    for (const { local, from: name } of importNames(what)) {
      names.push(local);
      values.push(provide(name, from));
    }

    return '';
  });
  const exported = [...script.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]);

  script = script.replace(/^export (async )?function/gm, '$1function').replace('export default', 'const __default =');
  // eslint-disable-next-line no-new-func
  const mod = new Function(...names, `${ script }\nreturn { default: __default, ${ exported.join(', ') } };`)(...values);

  if (template) {
    const { code, errors } = compileTemplate({
      source: descriptor.template.content, filename: path.basename(rel), id: rel, compilerOptions: { mode: 'function' },
    });

    assert.deepEqual(errors, [], `${ rel } compiles`);
    // eslint-disable-next-line no-new-func
    mod.default.render = new Function('Vue', code)(Vue);
  }

  return mod;
}

/** Keep each mounted instance of `component` in `into`, for as long as it is mounted. */
function watchInstances(component, into) {
  const mounted = component.mounted;
  const beforeUnmount = component.beforeUnmount;

  component.mounted = function() {
    into.push(this);

    return mounted?.call(this);
  };
  component.beforeUnmount = function() {
    into.splice(into.indexOf(this), 1);

    return beforeUnmount?.call(this);
  };
}

/** DevShell's own lines that put the conversation list on the page, as its template has them. */
const SHELL_LIST = /<GlobalConversations\n(?:\s+[^\n]*\n)*?\s+\/>/.exec(source('pages/DevShell.vue'))?.[0] || '';

/**
 * A page of Workbench on a fresh load: the dialog and list modules evaluated anew (a reload starts them again), the
 * shell's real menu, Conversations and nav methods, and a page's own conversation (`pageChat`, as a workspace's rail
 * opens one). `sessions` are the drawer's conversations; `kept` is what the tab kept (page-memory.mjs).
 */
async function openPage(tab, { sessions = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }], narrow = true, kept = {}, conversations = false } = {}) {
  globalThis.history = tab;
  const memory = new Map(Object.entries(kept));
  const dialogs = [];
  const lists = [];
  const ui = (name, from) => (/\/ui$/.test(from) ? primitive(name) : undefined);
  const modal = sfc('components/ConversationModal.vue', (name, from) => {
    if (from.endsWith('conversation-modal.mjs')) {
      return conversationModal[name];
    }
    if (from.endsWith('history-entry.mjs')) {
      return historyEntry[name];
    }
    if (from.endsWith('conversation-head')) {
      return { CONVERSATION_HEAD: 'conversationHead', createConversationHead: () => ({}) }[name];
    }

    return ui(name, from) || blank(name);
  });
  const stubs = {
    installState:    reactive({ admin: true }),
    agentNow:        reactive({ agent: { state: 'up' }, now: 0, pressed: '' }),
    agentStartView:  () => null,
    agentStartBody:  () => null,
    CLI_CHOICES:     [],
    NEW_CONVERSATION_CHOICES: [],
    readPrefs:       () => Promise.resolve({}),
    panelSessions:   () => Promise.resolve(sessions),
    agentSessions:   () => Promise.resolve(sessions),
    onConversations: () => () => {},
    whenAgentUp:     (make) => make(),
    conversationLabel: (id) => id,
    arrange:         (list) => list,
    readDrawerState: () => ({ order: [] }),
    readKept:        (key) => memory.get(key) || '',
    writeKept:       (key, value) => memory.set(key, value),
  };
  const list = sfc('components/GlobalConversations.vue', (name, from) => {
    if (from.endsWith('history-entry.mjs')) {
      return historyEntry[name];
    }
    if (from === './ConversationModal.vue') {
      return modal.default;
    }
    if (name in stubs) {
      return stubs[name];
    }
    if (/\.vue$|PodTerminal$/.test(from)) {
      return blank(name);
    }

    return ui(name, from) || (() => Promise.resolve({}));
  });
  const shell = sfc('pages/DevShell.vue', (name, from) => {
    if (name === 'closeConversationModal') {
      return modal.closeConversationModal;
    }

    return from.endsWith('drawer-history.mjs') ? drawerHistoryModule[name] : () => undefined;
  }, { template: false });
  const router = fakeRouter(tab);

  watchInstances(modal.default, dialogs);
  watchInstances(list.default, lists);
  assert.ok(SHELL_LIST, 'DevShell puts GlobalConversations on the page');
  const { code, errors } = compileTemplate({
    source:          `<div>${ SHELL_LIST }<ConversationModal v-if="pageChat" :title="pageChat" @close="pageChat = ''" /></div>`,
    filename:        'Host.vue',
    id:              'host',
    compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, []);
  const host = {
    components: { GlobalConversations: list.default, ConversationModal: modal.default },
    data:       () => ({
      narrow, drawer: false, conversations, conversationsResume: false, pageChat: '',
    }),
    methods: {
      toggleDrawer:       shell.default.methods.toggleDrawer,
      openDrawer:         shell.default.methods.openDrawer,
      askDev:             shell.default.methods.askDev,
      openConversations:  shell.default.methods.openConversations,
      onKey:              shell.default.methods.onKey,
      startDrawerHistory: shell.default.methods.startDrawerHistory,
      stopDrawerHistory:  shell.default.methods.stopDrawerHistory,
      drawerMoved:        shell.default.methods.drawerMoved,
      onNavigate:         shell.default.methods.onNavigate,
    },
    // DevShell's: its drawer watcher hands each move to drawerMoved, and its mount and unmount start and stop the rest.
    watch: {
      drawer(open) {
        this.drawerMoved(open);
      },
    },
    mounted() {
      this.startDrawerHistory();
    },
    beforeUnmount() {
      this.stopDrawerHistory();
    },
    // eslint-disable-next-line no-new-func
    render: new Function('Vue', code)(Vue),
  };
  const el = document.createElement('div');

  document.body.appendChild(el);
  const app = createApp(host);

  app.config.globalProperties.$router = router;
  const vm = app.mount(el);

  await tab.settle();

  return {
    vm,
    dialogs,
    lists,
    memory,
    router,
    closeConversationModal: modal.closeConversationModal,
    get dialog() {
      return dialogs[dialogs.length - 1] || null;
    },
    get list() {
      return lists[lists.length - 1] || null;
    },
    /** A reload: this page goes and its entries stay, as nothing of the page runs on its way out. */
    unload() {
      const tab = globalThis.history;

      globalThis.history = {
        state: tab.state, pushState() {}, replaceState() {}, back() {}, go() {},
      };
      try {
        app.unmount();
      } finally {
        globalThis.history = tab;
      }
      el.remove();
    },
  };
}

/** The rule every way out keeps: Workbench never goes back past its own first entry. */
function heldPage(tab, what) {
  assert.equal(tab.left, false, `${ what }: went back past Workbench's first entry, onto the login page under it`);
}

/**
 * The phone's nav is up on its own entry, put in on the press over the entries of the `stale` layers the press closed,
 * which went without a Back of their own; Back closes the nav, and history steps off each of theirs onto the page.
 */
async function navOverThenBack(tab, page, stale, what) {
  assert.equal(historyEntry.historyEntryTop(tab.state), drawerHistoryModule.DRAWER_HISTORY_KEY, `${ what }: the nav's entry is on top`);
  assert.equal(tab.above, stale + 1, `${ what }: over the entries of the ${ stale } layers it closed`);
  const backs = tab.calls.back;

  tab.gesture();
  await tab.settle();
  heldPage(tab, `${ what }, then Back`);
  assert.equal(page.vm.drawer, false, `${ what }: Back closes the nav`);
  assert.equal(tab.above, 0, `${ what }: and history steps off what the nav closed, onto the page`);
  assert.equal(tab.calls.back - backs, stale, `${ what }: one step off each`);
}

/** The phone's drawer is up on its own entry, right over the page's, and nothing else is. */
function drawerOver(tab, what) {
  assert.equal(tab.above, 1, `${ what }: one entry over the page`);
  assert.equal(historyEntry.historyEntryTop(tab.state), drawerHistoryModule.DRAWER_HISTORY_KEY, `${ what }: the drawer's`);
  assert.equal(historyEntry.historyEntryDepth(tab.state), 1, `${ what }: standing on the page's own entry`);
}

test('the fake history is a browser\'s: a Back is a task, and history.state is the entry it leaves until it lands', async() => {
  const tab = tabHistory();

  tab.pushState({ a: 1 });
  tab.back();
  assert.deepEqual(tab.state, { a: 1 }, 'still the entry the Back leaves');
  tab.back();
  tab.back();
  await tab.settle();
  assert.equal(tab.left, true, 'three Backs from one entry over the page go past it');
});

test('a mark is never given to two entries, in one page or across a reload of it', async() => {
  const again = await import(`../history-entry.mjs?reload=${ Date.now() }`);
  const marks = new Set();

  for (let i = 0; i < 500; i++) {
    marks.add(historyEntryMark('conversation'));
    marks.add(again.historyEntryMark('conversation'));
  }
  assert.equal(marks.size, 1000);
  assert.match(historyEntryMark('conversations'), /^conversations:/);
});

test('an entry keeps the state under it, vue-router\'s position and the marks of the layers under it', () => {
  const under = { position: 3, [LIST]: 'conversations:a' };
  const state = historyEntryState(under, CONVERSATION, 'conversation:b');

  // And one more layer entry than the entry under it (the list's, which a test's state leaves uncounted), and whose it is.
  assert.deepEqual(state, {
    position: 3, [LIST]: 'conversations:a', [CONVERSATION]: 'conversation:b', devLayers: 1, devLayerTop: CONVERSATION,
  });
  assert.deepEqual(under, { position: 3, [LIST]: 'conversations:a' }, 'the state under it is not changed');
  assert.deepEqual(historyEntryState(null, LIST, 'm'), { [LIST]: 'm', devLayers: 1, devLayerTop: LIST });
  assert.equal(historyEntryState(state, LIST, 'n').devLayers, 2);
});

test('only the mark an entry was pushed with is its own: not a copy of another, and not a kind', () => {
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:b' }, CONVERSATION, 'conversation:b'), true);
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:a' }, CONVERSATION, 'conversation:b'), false);
  assert.equal(historyEntryIs({ [CONVERSATION]: true }, CONVERSATION, 'conversation:b'), false);
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:b' }, CONVERSATION, ''), false, 'no mark is no entry');
  assert.equal(historyEntryIs(null, CONVERSATION, 'conversation:b'), false);
});

test('☰ with a conversation open over the list: the nav\'s entry on the press, theirs left under it, and Back steps off both', async() => {
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.askDev();
  await tab.settle();
  assert.equal(page.dialog?.title, 'One', 'Conversations opens the last conversation over the list');
  assert.equal(tab.above, 2, 'the list\'s entry and the conversation\'s');

  const asked = [];
  const requestClose = page.dialog.requestClose;

  page.dialog.requestClose = function(...args) {
    asked.push(args[0]);

    return requestClose.apply(this, args);
  };
  page.vm.toggleDrawer();
  assert.equal(page.vm.drawer, true, 'the nav, on the press');
  assert.equal(historyEntry.historyEntryTop(tab.state), drawerHistoryModule.DRAWER_HISTORY_KEY, 'and its entry, in the press\'s own task');
  await tab.settle();
  heldPage(tab, '☰');
  assert.deepEqual(asked, [], 'the list takes its own conversation with it: nothing closes it a second way');
  assert.equal(tab.calls.back, 0, 'neither goes back through the nav\'s entry');
  assert.equal(page.vm.drawer, true);
  assert.equal(page.list, null);
  assert.equal(page.dialog, null);
  await navOverThenBack(tab, page, 2, '☰ over the list and its conversation');
  page.unload();
});

test('☰ with the list alone, with a page\'s conversation alone, and with the list over a page\'s conversation', async() => {
  let tab = tabHistory();
  let page = await openPage(tab, { sessions: [] });

  page.vm.askDev();
  await tab.settle();
  assert.equal(tab.above, 1, 'the list alone: no conversation to resume');
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, '☰ over the list');
  assert.equal(tab.calls.back, 0);
  await navOverThenBack(tab, page, 1, '☰ over the list');
  page.unload();

  tab = tabHistory();
  page = await openPage(tab);
  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  assert.equal(tab.above, 1);
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, '☰ over a page\'s conversation');
  assert.equal(page.vm.pageChat, '', 'the page\'s conversation closes, so the drawer is not under it');
  assert.equal(tab.calls.back, 0);
  await navOverThenBack(tab, page, 1, '☰ over a page\'s conversation');
  page.unload();

  tab = tabHistory();
  page = await openPage(tab, { sessions: [] });
  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  page.vm.openConversations();
  await tab.settle();
  assert.equal(tab.above, 2, 'the page\'s conversation, and the list over it');
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, '☰ over the list over a page\'s conversation');
  assert.equal(page.list, null);
  assert.equal(page.vm.pageChat, '', 'the page\'s conversation under the list closes too, once the list has gone');
  assert.equal(tab.calls.back, 0);
  await navOverThenBack(tab, page, 2, '☰ over the list over a page\'s conversation');
  page.unload();
});

test('Back with the phone\'s drawer open closes the drawer and stays on the page', async() => {
  // 2026-12-17: the drawer had no entry, so the back gesture that closes it went back from Workbench's first entry onto
  // the login page under it, which said "Log in again to continue." with the session live.
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.toggleDrawer();
  await tab.settle();
  drawerOver(tab, '☰');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back with the drawer open');
  assert.equal(page.vm.drawer, false);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 0, 'the gesture took the entry: nothing more was asked for');
  page.unload();
});

test('☰, the veil and Escape close the drawer back through its entry, once each, and a quick ☰☰ takes back the one it put in', async() => {
  const veil = (vm) => {
    vm.drawer = false;
  };
  const escape = (vm) => vm.onKey({ key: 'Escape' });

  for (const close of [(vm) => vm.toggleDrawer(), veil, escape, (vm) => {
    veil(vm);
    escape(vm);
  }]) {
    const tab = tabHistory();
    const page = await openPage(tab);

    page.vm.toggleDrawer();
    await tab.settle();
    drawerOver(tab, 'open');
    close(page.vm);
    await tab.settle();
    heldPage(tab, 'closed');
    assert.equal(page.vm.drawer, false);
    assert.equal(tab.above, 0);
    assert.equal(tab.calls.back, 1, 'its entry, and only it');
    page.unload();
  }
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.toggleDrawer();
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, '☰☰');
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 1, 'the entry the first press put in, and only it');
  page.unload();
});

test('Conversations from the open drawer: the list over it, and one Back closes the list on the page', async() => {
  for (const open of ['askDev', 'openConversations']) {
    const tab = tabHistory();
    const page = await openPage(tab, { sessions: [] });

    page.vm.toggleDrawer();
    await tab.settle();
    page.vm[open]();
    await tab.settle();
    heldPage(tab, open);
    assert.ok(page.list, `${ open }: the list is up`);
    assert.equal(page.vm.drawer, false);
    assert.equal(historyEntry.historyEntryTop(tab.state), LIST, `${ open }: on the list's entry`);
    assert.equal(tab.calls.back, 0, 'the drawer\'s entry is left under the list, not taken from under it');
    tab.gesture();
    await tab.settle();
    heldPage(tab, `${ open }, Back`);
    assert.equal(page.list, null);
    assert.equal(tab.above, 0, 'and stepped off once the list has gone: the next Back leaves the page');
    page.unload();
  }
});

test('a page opened from the drawer is not undone by its entry, and Back from it lands on the page it was opened over', async() => {
  // A link closes the drawer as vue-router starts the navigation; a Back for the drawer's entry asked for then lands
  // after the new page's entry is pushed, and goes back off it. So the drawer's close waits for the router.
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.toggleDrawer();
  await tab.settle();
  const went = page.router.push({ load: 3 });

  page.vm.drawer = false;
  await went;
  await tab.settle();
  heldPage(tab, 'a link in the drawer');
  assert.equal(tab.calls.back, 0, 'nothing went back over the new page');
  assert.equal(tab.above, 2, 'the new page, over the drawer\'s entry');
  assert.equal(historyEntry.historyEntryDepth(tab.state), 0, 'on the new page\'s own entry');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back from the page the drawer opened');
  assert.equal(tab.above, 0, 'stepped off the drawer\'s entry onto the page\'s own: one Back, one page');
  assert.equal(tab.calls.back, 1);
  page.unload();

  // A link to the page it is on pushes nothing: the drawer's entry goes once the router has said so.
  const again = tabHistory();
  const same = await openPage(again);

  same.vm.toggleDrawer();
  await again.settle();
  const stayed = same.router.push({ same: true, load: 2 });

  same.vm.drawer = false;
  await stayed;
  await again.settle();
  heldPage(again, 'a link to the page it is on');
  assert.equal(again.above, 0);
  assert.equal(again.calls.back, 1);
  same.unload();
});

test('a page picked while Rancher\'s own guards still wait on the store is not undone by the drawer\'s entry', async() => {
  // The router runs Rancher's guards (authentication, clusters) before the drawer's beforeEach, and they await the store:
  // the close came first, saw no navigation started, and its Back went back off the new page as it landed (2026-12-19).
  for (const guards of [1, 3]) {
    const tab = tabHistory();
    const page = await openPage(tab);

    page.vm.toggleDrawer();
    await tab.settle();
    const went = page.router.push({ guards, load: 1 });

    page.vm.onNavigate();
    assert.equal(page.vm.drawer, false, 'the drawer closes on the press');
    await went;
    await tab.settle();
    heldPage(tab, `a link in the drawer, past ${ guards } task(s) of Rancher's guards`);
    assert.equal(tab.calls.back, 0, 'nothing went back while the page was on its way');
    assert.equal(tab.above, 2, 'the new page, over the drawer\'s entry');
    tab.gesture();
    await tab.settle();
    assert.equal(tab.above, 0, 'Back from it steps off the drawer\'s entry onto the page\'s own');
    page.unload();
  }
  // A link to the page it is on, past the guards too: the entry goes once the router has said so.
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.toggleDrawer();
  await tab.settle();
  const stayed = page.router.push({ same: true, guards: 2 });

  page.vm.onNavigate();
  await stayed;
  await tab.settle();
  heldPage(tab, 'a link to the page it is on, past the guards');
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 1);
  page.unload();
  // DevShell's nav says a page was picked before it closes the drawer.
  assert.match(source('pages/DevShell.vue'), /@navigate="onNavigate"/);
});

test('a reload with the drawer up steps off its entry, and on a desktop the drawer has none', async() => {
  const tab = tabHistory();
  let page = await openPage(tab);

  page.vm.toggleDrawer();
  await tab.settle();
  drawerOver(tab, 'before the reload');
  page.unload();
  page = await openPage(tab);
  await tab.settle();
  heldPage(tab, 'reload');
  assert.equal(tab.above, 0, 'the next Back leaves the page, as it should');
  assert.equal(tab.calls.back, 1);
  page.unload();

  const wide = tabHistory();
  const desk = await openPage(wide, { narrow: false });

  desk.vm.toggleDrawer();
  await wide.settle();
  assert.equal(wide.above, 0);
  desk.vm.toggleDrawer();
  await wide.settle();
  assert.equal(wide.calls.back, 0);
  desk.unload();
});

test('a conversation closed and taken away in one tick goes back once for its entry', async() => {
  // What the menu button did until 2026-12-16, and what any caller that closes a conversation and then takes it away
  // still does: its close asks for a Back, and its unmount, before that Back lands, read the same entry.
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.askDev();
  await tab.settle();
  assert.equal(tab.above, 2);
  page.closeConversationModal();
  page.vm.conversations = false;
  await tab.settle();
  heldPage(tab, 'close and unmount in one tick');
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2, 'one Back for the conversation\'s entry, one for the list\'s');
  page.unload();
});

test('a second press before the first Back lands asks for nothing more', async() => {
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.askDev();
  await tab.settle();
  page.dialog.requestClose();
  page.dialog.requestClose();
  await tab.settle();
  heldPage(tab, 'two presses of ×');
  assert.equal(page.dialog, null);
  assert.equal(tab.above, 1, 'the conversation\'s entry went, and the list is up on its own');
  assert.equal(tab.calls.back, 1);

  page.list.back();
  page.list.back();
  await tab.settle();
  heldPage(tab, 'two Escapes on the list');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();
});

test('the list closed by its Escape and taken away in one tick goes back once', async() => {
  const tab = tabHistory();
  const page = await openPage(tab, { sessions: [] });

  page.vm.askDev();
  await tab.settle();
  assert.equal(tab.above, 1);
  page.list.back();
  page.vm.conversations = false;
  await tab.settle();
  heldPage(tab, 'Escape and unmount in one tick');
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 1);
  page.unload();
});

test('Back, ×, Escape and the Conversations button each close one layer at a time, or both, and stay on the page', async() => {
  // The phone's back gesture, a layer at a time.
  let tab = tabHistory();
  let page = await openPage(tab);

  page.vm.askDev();
  await tab.settle();
  tab.gesture();
  await tab.settle();
  assert.equal(page.dialog, null, 'Back closes the conversation');
  assert.ok(page.list, 'and leaves the list');
  assert.equal(tab.above, 1);
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back, Back');
  assert.equal(page.list, null, 'the second Back closes the list');
  assert.equal(page.vm.conversations, false);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 0, 'no Back of the page\'s own');
  page.unload();

  // ×, then the list's Escape.
  tab = tabHistory();
  page = await openPage(tab);
  page.vm.askDev();
  await tab.settle();
  page.dialog.requestClose();
  await tab.settle();
  assert.equal(page.dialog, null);
  assert.equal(tab.above, 1);
  page.list.back();
  await tab.settle();
  heldPage(tab, '×, Escape');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();

  // The Conversations button again: both at once.
  tab = tabHistory();
  page = await openPage(tab);
  page.vm.askDev();
  await tab.settle();
  page.vm.askDev();
  await tab.settle();
  heldPage(tab, 'Conversations, Conversations');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();
});

test('a page gone to with the layers up stays: closing them after does not go back through it', async() => {
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.askDev();
  await tab.settle();
  tab.route();
  await tab.settle();
  assert.equal(tab.above, 3);
  page.dialog.requestClose();
  await tab.settle();
  assert.equal(page.dialog, null);
  page.list.back();
  await tab.settle();
  heldPage(tab, 'a route change, then ×, Escape');
  assert.equal(page.list, null, 'the list closes');
  assert.equal(tab.above, 3, 'on the page gone to, which no Back undid');
  assert.equal(tab.calls.back, 0);
  page.unload();

  // A page's own conversation, taken away by its page when the route changes.
  const tab2 = tabHistory();
  const page2 = await openPage(tab2);

  page2.vm.pageChat = 'A workspace\'s';
  await tab2.settle();
  tab2.route();
  page2.vm.pageChat = '';
  await tab2.settle();
  heldPage(tab2, 'a route change taking a page\'s conversation away');
  assert.equal(tab2.above, 2);
  assert.equal(tab2.calls.back, 0);
  page2.unload();
});

test('a conversation opened over another takes its entry, and every way out still goes back once', async() => {
  let tab = tabHistory();
  let page = await openPage(tab);

  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  page.vm.askDev();
  await tab.settle();
  assert.equal(page.vm.pageChat, '', 'the page\'s conversation gave its place to the list\'s');
  assert.equal(page.dialogs.length, 1);
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, '☰ after one conversation took another\'s place');
  await navOverThenBack(tab, page, 2, '☰ after one conversation took another\'s place');
  page.unload();

  // Another row picked from the list over the one that was open.
  tab = tabHistory();
  page = await openPage(tab);
  page.vm.openConversations();
  await tab.settle();
  page.list.open({ id: 'one', title: 'One' });
  await tab.settle();
  page.list.open({ id: 'two', title: 'Two' });
  await tab.settle();
  assert.equal(page.dialog?.title, 'Two');
  assert.equal(tab.above, 2, 'one entry for the conversation, whichever it is');
  tab.gesture();
  await tab.settle();
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'two rows, Back, Back');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  page.unload();
});

test('an entry pushed over the conversation\'s by another layer: its × goes back through both, one press each', async() => {
  // A workspace modal pushes an entry for a dialog opened inside it, after the dialog pushed its own. The first Back
  // takes the workspace's; the conversation is still on its own entry, and its next close must go back through it.
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  tab.pushState({ ...tab.state, workspaceModal: 'ws-1', workspaceLayer: 1 });
  page.dialog.requestClose();
  await tab.settle();
  assert.ok(page.dialog, 'the Back took the workspace\'s entry, and the conversation\'s own is still there');
  assert.equal(tab.above, 1);
  page.dialog.requestClose();
  await tab.settle();
  heldPage(tab, 'a layer\'s entry over the conversation\'s');
  assert.equal(page.dialog, null);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();
});

test('an entry pushed over the list\'s by another layer: its Escape goes back through both, one press each', async() => {
  const tab = tabHistory();
  const page = await openPage(tab, { sessions: [] });

  page.vm.askDev();
  await tab.settle();
  assert.equal(tab.above, 1);
  tab.pushState({ ...tab.state, workspaceModal: 'ws-1', workspaceLayer: 0 });
  page.list.back();
  await tab.settle();
  assert.ok(page.list, 'the Back took the other layer\'s entry, and the list\'s own is still there');
  assert.equal(tab.above, 1);
  page.list.back();
  await tab.settle();
  heldPage(tab, 'a layer\'s entry over the list\'s');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();
});

test('after a reload with both up, the × and the list\'s Escape close at the first press, and ☰ stays on the page', async() => {
  const tab = tabHistory();
  let page = await openPage(tab);

  page.vm.askDev();
  await tab.settle();
  assert.equal(tab.above, 2);
  // A Live tab reloads onto a new build: it stays on the conversation's entry, and the page that comes up opens both
  // again from what the tab kept, pushing over the old entries and copying their marks.
  const kept = Object.fromEntries(page.memory);

  page.unload();
  page = await openPage(tab, { kept, conversations: true });
  assert.equal(page.dialog?.title, 'One', 'the conversation is open again');
  assert.ok(tab.state[CONVERSATION] && tab.state[LIST], 'over entries that carry the old page\'s marks');
  page.dialog.requestClose();
  await tab.settle();
  assert.equal(page.dialog, null, 'the × closes at the first press after a reload');
  assert.ok(page.list, 'and the list under it stays');
  page.list.back();
  await tab.settle();
  assert.equal(page.list, null, 'the list\'s Escape closes it at the first press after a reload');
  heldPage(tab, 'a reload, ×, Escape');

  page.unload();
  page = await openPage(tab, { kept, conversations: true });
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, 'a reload, ☰');
  assert.equal(page.list, null);
  assert.equal(page.dialog, null);
  page.unload();
});

test('on a desktop: the list from the nav, a row, then Escape twice or Back twice, and nothing past the page', async() => {
  let tab = tabHistory();
  let page = await openPage(tab, { narrow: false });

  page.vm.openConversations();
  await tab.settle();
  assert.equal(page.dialog, null, 'the nav opens the list, not the last conversation');
  page.list.open({ id: 'one', title: 'One' });
  await tab.settle();
  assert.equal(tab.above, 2);
  page.dialog.requestClose();
  await tab.settle();
  page.list.back();
  await tab.settle();
  heldPage(tab, 'desktop: Escape, Escape');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();

  tab = tabHistory();
  page = await openPage(tab, { narrow: false });
  page.vm.openConversations();
  await tab.settle();
  page.list.open({ id: 'two', title: 'Two' });
  await tab.settle();
  tab.gesture();
  await tab.settle();
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'desktop: Back, Back');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  page.unload();
});

test('the conversation dialog and the list mark their entries with an id of the entry, and test for that id', () => {
  const modal = source('components/ConversationModal.vue');
  const listSource = source('components/GlobalConversations.vue');

  assert.match(modal, /history\.pushState\(historyEntryState\(history\.state, CONVERSATION_MODAL_HISTORY_KEY, mark\), ''\);\n\s+registry\.pushed\(mark\);/);
  assert.match(modal, /return historyEntryIs\(history\.state, CONVERSATION_MODAL_HISTORY_KEY, mark\);/);
  assert.match(modal, /const mark = registry\.mark;\n\s+const \{ pop \} = registry\.closed\(this\.token\);/, 'the mark is read before closed() forgets it');
  assert.match(modal, /if \(pop && ownEntry\(mark\) && leaving !== mark\) \{/);
  assert.doesNotMatch(modal, /\[CONVERSATION_MODAL_HISTORY_KEY\]: true/);
  assert.doesNotMatch(modal, /!!history\.state\?\.\[CONVERSATION_MODAL_HISTORY_KEY\]/);

  assert.match(listSource, /history\.pushState\(historyEntryState\(history\.state, HISTORY_KEY, mark\), ''\);/);
  assert.match(listSource, /if \(historyEntryIs\(history\.state, HISTORY_KEY, this\.entryMark\)\) \{\n(\s+\/\/[^\n]*\n)*\s+this\.leaving = false;\n\n\s+return;\n\s+\}/);
  assert.doesNotMatch(listSource, /history\.state\?\.\[HISTORY_KEY\]/);
  assert.doesNotMatch(listSource, /\[HISTORY_KEY\]: this\.entries \+ 1/);
});

test('the registry keeps the mark of the entry it pushed until back or closing takes the entry', () => {
  const registry = conversationModalRegistry();

  registry.open(1);
  registry.pushed('conversation:a');
  assert.equal(registry.mark, 'conversation:a');
  assert.equal(registry.entry, true);
  assert.deepEqual(registry.open(2), { replaced: 1, push: false });
  assert.equal(registry.mark, 'conversation:a', 'the one that takes the place takes the entry and its mark');
  assert.equal(registry.popped(2), true);
  assert.equal(registry.mark, '');
  registry.open(3);
  registry.pushed('conversation:b');
  assert.deepEqual(registry.closed(3), { pop: true });
  assert.equal(registry.mark, '');
  assert.equal(registry.entry, false);
});

test('the workspace modal\'s own entry is at layer 0, whatever layer the entry under it was at', () => {
  // A reload with a dialog open inside the workspace modal stays on that dialog's entry, `workspaceLayer: 1`; copied
  // into the next modal's own entry, a Back onto it read as one layer still open, and closed nothing.
  assert.match(source('components/WorkspaceModal.vue'), /window\.history\.pushState\(\{ \.\.\.historyEntryState\(window\.history\.state, 'workspaceModal', this\.token\), workspaceLayer: 0 \}, ''\);/);
});

/** The real WorkspaceModal, as My Work's rows open it, over the page: `open` is its parent's v-if. */
async function openWorkspaceModal(tab, { route = reactive({ fullPath: '/dev/c/_/my-work' }) } = {}) {
  globalThis.history = tab;
  // It reads `window.history`, which a browser's `history` is.
  Object.defineProperty(window, 'history', { configurable: true, get: () => globalThis.history });
  const modals = [];
  const ws = sfc('components/WorkspaceModal.vue', (name, from) => {
    if (from === 'vue') {
      return name === 'defineAsyncComponent' ? () => blank('Async') : Vue[name];
    }
    if (from.endsWith('history-entry.mjs')) {
      return historyEntry[name];
    }
    if (from.endsWith('modal-stack')) {
      return reactive({ inPage: 0 });
    }
    if (/\/ui$/.test(from)) {
      return primitive(name);
    }

    return /\.vue$/.test(from) ? blank(name) : () => [];
  });

  watchInstances(ws.default, modals);
  const host = {
    data: () => ({ open: true, closes: [] }),
    render() {
      return this.open ? h(ws.default, {
        name:    'lte-issue-1',
        onClose: (why) => {
          this.closes.push(why);
          this.open = false;
        },
      }) : null;
    },
  };
  const el = document.createElement('div');

  document.body.appendChild(el);
  const app = createApp(host);

  app.config.globalProperties.$route = route;
  const vm = app.mount(el);

  return {
    vm,
    route,
    get modal() {
      return modals[modals.length - 1] || null;
    },
    unmount() {
      app.unmount();
      el.remove();
    },
  };
}

test('the workspace modal: × and Back each take its one entry, and nothing more', async() => {
  let tab = tabHistory();
  let page = await openWorkspaceModal(tab);

  await tab.settle();
  assert.equal(tab.above, 1);
  assert.equal(historyEntry.historyEntryTop(tab.state), 'workspaceModal');
  page.modal.close('button');
  page.modal?.close('escape');
  await tab.settle();
  heldPage(tab, 'the workspace modal\'s ×');
  assert.equal(page.vm.open, false);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 1);
  page.unmount();

  tab = tabHistory();
  page = await openWorkspaceModal(tab);
  await tab.settle();
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back over the workspace modal');
  assert.deepEqual(page.vm.closes, ['back']);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 0);
  page.unmount();
});

test('the workspace modal opened while a Back is on its way pushes its entry after it lands, and stays open', async() => {
  // A sheet closing as the modal opens (the bell's sheet, a dialog's ×): pushed at once, its entry was the one the Back
  // took, and the modal closed as it opened.
  const tab = tabHistory();

  globalThis.history = tab;
  tab.pushState(historyEntryState(tab.state, 'devInboxSheet', historyEntryMark('inbox')));
  assert.equal(historyEntry.historyEntryBack(), true);
  const page = await openWorkspaceModal(tab);

  await tab.settle();
  heldPage(tab, 'opened as a sheet closed');
  assert.equal(page.vm.open, true, 'still open');
  assert.equal(tab.above, 1, 'its entry over the page\'s own');
  assert.equal(historyEntry.historyEntryTop(tab.state), 'workspaceModal');
  page.modal.close('button');
  await tab.settle();
  heldPage(tab, 'its × after');
  assert.equal(tab.above, 0);
  page.unmount();
});

test('a layer opened while a Back is on its way pushes its entry once it lands, and stays open', async() => {
  // The list, as a page's conversation closes in the same tick (its × then Conversations): pushed at once, its entry was
  // the one the conversation's Back took, and the list closed as it opened.
  let tab = tabHistory();
  let page = await openPage(tab, { sessions: [] });

  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  assert.equal(tab.above, 1);
  page.dialog.requestClose('button');
  page.vm.openConversations();
  await tab.settle();
  heldPage(tab, 'the list as a conversation closed');
  assert.equal(page.vm.pageChat, '');
  assert.ok(page.list, 'the list stayed open');
  assert.equal(tab.above, 1, 'its entry over the page\'s own, not over the conversation\'s');
  assert.equal(historyEntry.historyEntryTop(tab.state), LIST);
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'its Back');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0);
  page.unload();

  // A conversation, as the list closes in the same tick.
  tab = tabHistory();
  page = await openPage(tab, { sessions: [] });
  page.vm.openConversations();
  await tab.settle();
  page.list.back();
  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  heldPage(tab, 'a conversation as the list closed');
  assert.equal(page.list, null);
  assert.equal(page.vm.pageChat, 'A workspace\'s', 'the conversation stayed open');
  assert.equal(tab.above, 1);
  assert.equal(historyEntry.historyEntryTop(tab.state), CONVERSATION);
  page.unload();
});

test('a layer closed before its waiting entry went in pushes nothing', async() => {
  // The drawer: ☰ over the list puts its entry in at once, over the list's, and ☰ again as the list goes takes it; the
  // list's, left under it, is stepped off.
  let tab = tabHistory();
  let page = await openPage(tab, { sessions: [] });

  page.vm.askDev();
  await tab.settle();
  page.vm.toggleDrawer();
  await Vue.nextTick();
  await Promise.resolve();
  page.vm.toggleDrawer();
  await tab.settle();
  heldPage(tab, '☰☰ over the list');
  assert.equal(page.vm.drawer, false);
  assert.equal(tab.above, 0, 'no entry left for a drawer that had closed, or for the list');
  assert.equal(tab.calls.back, 2, 'the drawer\'s own, and the step off the list\'s');
  page.unload();

  // A Back on its way at the press (a conversation's × just before ☰): the nav waits for it, and is drawn with its
  // entry once it lands; ☰ again before then drops it, and nothing is pushed.
  for (const again of [false, true]) {
    tab = tabHistory();
    page = await openPage(tab);
    page.vm.pageChat = 'A workspace\'s';
    await tab.settle();
    page.dialog.requestClose('button');
    page.vm.toggleDrawer();
    assert.equal(page.vm.drawer, false, 'not drawn before its entry can go in');
    if (again) {
      page.vm.toggleDrawer();
    }
    await tab.settle();
    heldPage(tab, again ? '× then ☰☰' : '× then ☰');
    assert.equal(page.vm.drawer, !again);
    assert.equal(tab.above, again ? 0 : 1);
    if (!again) {
      drawerOver(tab, '× then ☰');
    }
    page.unload();
  }

  // The list, closed while its entry waited for a conversation's Back.
  tab = tabHistory();
  page = await openPage(tab, { sessions: [] });
  page.vm.pageChat = 'A workspace\'s';
  await tab.settle();
  page.dialog.requestClose('button');
  page.vm.openConversations();
  await Vue.nextTick();
  page.vm.conversations = false;
  await tab.settle();
  heldPage(tab, 'the list closed as it waited');
  assert.equal(page.list, null);
  assert.equal(tab.above, 0, 'no entry for a list that had gone');
  page.unload();
});

test('DevShell hands every move of its drawer to the drawer\'s history, from its mount to its unmount', () => {
  const shell = source('pages/DevShell.vue');

  assert.match(shell, /^import \{ drawerHistory \} from '\.\.\/drawer-history\.mjs';$/m);
  assert.match(shell, /\n {4}drawer\(open\) \{\n {6}this\.drawerMoved\(open\);/, 'the drawer watcher, first thing');
  const mounted = shell.slice(shell.indexOf('  async mounted() {'), shell.indexOf('  beforeUnmount() {'));
  const beforeAwait = mounted.slice(0, mounted.indexOf('await '));

  // Before anything is awaited, for everybody: ☰ is pressed on a page still loading, and an administrator's answer comes
  // after the page is drawn, a non-administrator's never gets this far down.
  assert.match(beforeAwait, /\n {4}this\.startDrawerHistory\(\);\n {4}dialogHistoryStart\(this\.\$router\);\n/, 'mounted, before any await');
  assert.equal(mounted.match(/this\.startDrawerHistory\(\)/g).length, 1, 'once');
  assert.equal(mounted.match(/dialogHistoryStart\(/g).length, 1, 'once');
  assert.match(shell, /document\.removeEventListener\('keydown', this\.onKey\);\n\s+this\.stopDrawerHistory\(\);\n {2}\},/, 'beforeUnmount');
  assert.match(shell, /narrow: \(\) => this\.narrow,\n\s+router: this\.\$router,/);
  assert.match(shell, /\.then\(\(\) => setTimeout\(\(\) => this\.drawerEntry\?\.stepOff\(\), 0\)\);/, 'off a reload\'s stale entry once the router is up');
});

test('every layer the nav can close under its entry holds its own, so one left there is stepped off when Back lands on it', () => {
  assert.match(source('components/ConversationModal.vue'), /historyEntryOwner\(CONVERSATION_MODAL_HISTORY_KEY, \(m\) => registry\.entry && registry\.mark === m\);/);
  const list = source('components/GlobalConversations.vue');

  assert.match(list, /historyEntryOwner\(HISTORY_KEY, \(m\) => held\.has\(m\)\);/);
  assert.match(list, /this\.entryMark = mark;\n\s+held\.add\(mark\);/, 'held from its push');
  assert.match(list, /this\.gone = true;\n\s+held\.delete\(this\.entryMark\);/, 'until it goes');
  const workspace = source('components/WorkspaceModal.vue');

  assert.match(workspace, /held\.add\(this\.token\);\n\s+historyEntryOwner\('workspaceModal', \(token\) => held\.has\(token\)\);/);
  assert.match(workspace, /this\.gone = true;\n\s+held\.delete\(this\.token\);/);
  // The dialogs, the inbox's sheet and the nav step off their own entries.
  assert.match(source('inbox.ts'), /window\.addEventListener\('popstate', onStaleSheetEntry\);/);
  assert.match(source('drawer-history.mjs'), /^historyEntryOnlyOwn\(DRAWER_HISTORY_KEY\);$/m, 'and only the nav takes its entry');
});
