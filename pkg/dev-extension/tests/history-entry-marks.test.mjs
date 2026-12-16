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
  const shell = sfc('pages/DevShell.vue', (name) => (name === 'closeConversationModal' ? modal.closeConversationModal : () => undefined), { template: false });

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
      toggleDrawer:      shell.default.methods.toggleDrawer,
      askDev:            shell.default.methods.askDev,
      openConversations: shell.default.methods.openConversations,
    },
    // eslint-disable-next-line no-new-func
    render: new Function('Vue', code)(Vue),
  };
  const el = document.createElement('div');

  document.body.appendChild(el);
  const app = createApp(host);
  const vm = app.mount(el);

  await tab.settle();

  return {
    vm,
    dialogs,
    lists,
    memory,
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

  assert.deepEqual(state, { position: 3, [LIST]: 'conversations:a', [CONVERSATION]: 'conversation:b' });
  assert.deepEqual(under, { position: 3, [LIST]: 'conversations:a' }, 'the state under it is not changed');
  assert.deepEqual(historyEntryState(null, LIST, 'm'), { [LIST]: 'm' });
});

test('only the mark an entry was pushed with is its own: not a copy of another, and not a kind', () => {
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:b' }, CONVERSATION, 'conversation:b'), true);
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:a' }, CONVERSATION, 'conversation:b'), false);
  assert.equal(historyEntryIs({ [CONVERSATION]: true }, CONVERSATION, 'conversation:b'), false);
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:b' }, CONVERSATION, ''), false, 'no mark is no entry');
  assert.equal(historyEntryIs(null, CONVERSATION, 'conversation:b'), false);
});

test('☰ with a conversation open over the list goes back once for each of their two entries, and stays on the page', async() => {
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
  await tab.settle();
  heldPage(tab, '☰');
  assert.deepEqual(asked, [], 'the list takes its own conversation with it: nothing closes it a second way');
  assert.equal(tab.above, 0, 'both entries are gone, and only they');
  assert.equal(tab.calls.back, 2);
  assert.equal(page.vm.drawer, true);
  assert.equal(page.list, null);
  assert.equal(page.dialog, null);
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
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 1);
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
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 1);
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
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 2);
  page.unload();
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
  assert.equal(tab.above, 0);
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
  assert.match(source('components/WorkspaceModal.vue'), /window\.history\.pushState\(\{ \.\.\.\(window\.history\.state \|\| \{\}\), workspaceModal: this\.token, workspaceLayer: 0 \}, ''\);/);
});
