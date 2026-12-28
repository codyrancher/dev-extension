// Every dialog on a phone (UiModal, components/DevModal.vue) keeps an entry in history while it is up, so Android's
// back gesture closes the top dialog and stays on the page, as the platform's own dialogs do (dialog-history.mjs).
//
// Before, a dialog had no entry, so Back left the page from under it: from Workbench's first entry onto the page under
// it, the Rancher login page a GitHub sign-in leaves there. These mount the real DevModal, compiled from its .vue file,
// over a browser's history: pushState at once, every Back a task of its own from wherever the one before landed, and
// vue-router's navigations in the microtasks and tasks after a press, as a page's are.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileTemplate } from '@vue/compiler-sfc';
import * as historyEntry from '../history-entry.mjs';
import * as viewportInsets from '../viewport-insets.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://rancher.test/dashboard/dev/c/_/my-work' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;
globalThis.KeyboardEvent = dom.window.KeyboardEvent;

const Vue = await import('vue');
const { h, createApp } = Vue;
const layers = await import('../components/layers.ts');
const focus = await import('../components/focus.ts');
const modalStackModule = await import('../components/modal-stack.ts');
const dialogHistoryModule = await import('../dialog-history.mjs');
const dialogStack = await import('../components/dialog-stack.mjs');
const drawerHistoryModule = await import('../drawer-history.mjs');
const { DIALOG_MENU_WAIT_MS } = dialogStack;
const { DIALOG_HISTORY_KEY, dialogHistoryMarks, dialogHistoryStart } = dialogHistoryModule;
const { HISTORY_ENTRY_BACK_MS, historyEntryBack, historyEntryDepth, historyEntryMark, historyEntryState, historyEntryTop } = historyEntry;

const task = () => new Promise((resolve) => setTimeout(resolve, 0));
const PAGE = 'https://rancher.test/dashboard/dev/c/_/my-work';

/** The phone's width, and whether the last press gave the page its activation, as the test sets them. */
const screen = Vue.reactive({ narrow: true, active: true });
/** NarrowMixin over that width. */
const NarrowMixin = { computed: { narrow: () => screen.narrow } };

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value:        {
    userActivation: {
      get isActive() {
        return screen.active;
      },
    },
  },
});

/**
 * A tab's session history as a browser keeps it, with each entry's address. pushState and replaceState change it at
 * once; back() and go() are a task each, from wherever the one before landed, and `state` stays the entry they leave
 * until then. The entry under Workbench's first is the login page a sign-in leaves: a Back that reaches it leaves.
 */
function tabHistory({ drops = false, slow = 0 } = {}) {
  const entries = [{ doc: 'login', state: null, url: 'https://rancher.test/dashboard/auth/login' }, { doc: 'page', state: { position: 1, current: '/my-work' }, url: PAGE }];
  const first = 1;
  const calls = {
    back: 0, forwards: 0, gestures: 0, pushes: 0, replaces: 0,
  };
  let at = first;
  let pending = 0;
  let left = false;
  // A Forward the browser drops (counted, never lands), while its Backs still land.
  let dropsForward = false;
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
    if (drops) {
      return;
    }
    pending += 1;
    // `slow`: a Back that takes a few tasks to land, as one does while the page is busy.
    const after = (n) => setTimeout(() => (n > 0 ? after(n - 1) : land(delta)), 0);

    after(slow);
  };

  return {
    get state() {
      return left ? null : copy(entries[at].state);
    },
    get url() {
      return entries[at].url;
    },
    pushState(state, _title, url) {
      calls.pushes += 1;
      entries.splice(at + 1);
      entries.push({ doc: 'page', state: copy(state), url: url ? new URL(url, entries[at].url).href : entries[at].url });
      at += 1;
    },
    replaceState(state, _title, url) {
      calls.replaces += 1;
      entries[at] = { ...entries[at], state: copy(state), url: url ? new URL(url, entries[at].url).href : entries[at].url };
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
    /** history.forward(), and the browser's own Forward. */
    forward() {
      calls.forwards += 1;
      if (!dropsForward) {
        traverse(1);
      }
    },
    set dropsForward(value) {
      dropsForward = value;
    },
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
 * vue-router as far as a dialog sees it: its guards in the microtasks after the press, the page's code `load` tasks
 * later, then the entry (pushed, a fresh state; or replaced, the state kept and the address changed), then afterEach.
 */
function fakeRouter(tab) {
  const before = [];
  const after = [];
  const errors = [];
  // `fails`: a navigation that throws, which ends in onError and not afterEach; `stuck`: one that never ends.
  const go = async({
    to, load = 0, replace = false, fails = false, stuck = false,
  }) => {
    await Promise.resolve();
    await Promise.resolve();
    before.forEach((fn) => fn());
    if (stuck) {
      return new Promise(() => undefined);
    }
    for (let i = 0; i < load; i++) {
      await task();
    }
    if (fails) {
      errors.forEach((fn) => fn(new Error('the page\'s code did not load')));

      return;
    }
    if (replace) {
      tab.replaceState({ ...tab.state, current: to }, '', to);
    } else {
      tab.pushState({ position: (tab.state?.position || 1) + 1, current: to }, '', to);
    }
    after.forEach((fn) => fn());
  };

  return {
    beforeEach(fn) {
      before.push(fn);

      return () => before.splice(before.indexOf(fn), 1);
    },
    afterEach(fn) {
      after.push(fn);

      return () => after.splice(after.indexOf(fn), 1);
    },
    onError(fn) {
      errors.push(fn);

      return () => errors.splice(errors.indexOf(fn), 1);
    },
    isReady: () => Promise.resolve(),
    push: (to, options = {}) => go({ ...options, to }),
    replace: (to, options = {}) => go({ ...options, to, replace: true }),
  };
}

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

/**
 * A .vue file as the page builds it: its script, its imports handed in by `provide`, and its compiled template (none
 * with `template: false`, for a component whose methods alone are under test).
 */
function sfc(rel, provide, { template = true } = {}) {
  const { descriptor } = parse(source(rel), { filename: path.basename(rel) });
  const names = [];
  const values = [];
  let script = descriptor.script.content.replace(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';[^\n]*$/gm, (_, what, from) => {
    for (const { local, from: name } of importNames(what)) {
      names.push(local);
      values.push(provide(name, from));
    }

    return '';
  });

  script = script.replace('export default', 'const __default =');
  // Its named exports (DevModal's closeDialogs), as the module's.
  const exported = [];

  script = script.replace(/^export (function|const|let) (\w+)/gm, (_, kind, name) => {
    exported.push(name);

    return `${ kind } ${ name }`;
  });
  // eslint-disable-next-line no-new-func
  const mod = new Function(...names, `${ script }\nreturn { default: __default, ${ exported.join(', ') } };`)(...values);

  if (!template) {
    return mod.default;
  }
  const { code, errors } = compileTemplate({
    source: descriptor.template.content, filename: path.basename(rel), id: rel, compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, [], `${ rel } compiles`);
  // eslint-disable-next-line no-new-func
  mod.default.render = new Function('Vue', code)(Vue);
  Object.assign(mod.default, { exported: mod });

  return mod.default;
}

/** Rancher's button: a button, its slot, its attributes (the click). */
const RcButton = {
  name:         'RcButton',
  inheritAttrs: false,
  render() {
    return h('button', { ...this.$attrs, type: 'button' }, this.$slots.default?.());
  },
};

/** DevModal as the page has it, evaluated anew (its own list of the dialogs up starts empty, as a load's does). */
function devModal() {
  return sfc('components/DevModal.vue', (name, from) => (name === 'default' && from === './ui/SMenu.vue' ? { name: 'SMenu', render: () => null } : {
    RcButton,
    markRaw:          Vue.markRaw,
    depthOf:          layers.depthOf,
    openLayer:        layers.openLayer,
    pressBegan:       layers.pressBegan,
    ...focus,
    modalStack:       modalStackModule.modalStack,
    isNarrow:         () => screen.narrow,
    visibleInsets:    viewportInsets.visibleInsets,
    dialogHistory:    dialogHistoryModule.dialogHistory,
    shown:            dialogStack.shown,
  }[name]) ?? assert.fail(`DevModal imports ${ name } from ${ from }, which this test does not hand in`));
}

/**
 * A page with dialogs on it, over `tab`: `dialogs` are the ones up, by name, each with the props it is given. A host's
 * close takes the dialog away unless `keep` says to keep it up; `closes` is every close it heard, with why. `asks`
 * names a dialog's discard ask (something typed in it): its host keeps it on Back and Escape and puts the ask over it
 * (ConnectSheet's "Discard what you typed?"), whose own close is Keep editing, and keeps it with no ask on ☰ ('menu');
 * `discard(name)` takes both away.
 */
const pagesUp = new Set();

afterEach(async() => {
  for (const page of [...pagesUp]) {
    await page.unload();
  }
});

async function openPage(tab, { router = true } = {}) {
  globalThis.history = tab;
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    get:          () => ({ href: tab.url }),
  });
  const DevModal = devModal();
  const fake = router ? fakeRouter(tab) : null;
  const closes = [];
  const host = {
    data: () => ({
      dialogs: [], keep: false, asks: {}, askOn: ['back', 'escape'],
    }),
    methods: {
      shut(name, why) {
        closes.push(`${ name }:${ why }`);
        const ask = this.asks[name];

        // Something typed in it: ☰ leaves it up (ConnectSheet, ArtifactViewer), unless this host asks on ☰ as well.
        if (ask && why === 'menu' && !this.askOn.includes('menu')) {
          return;
        }
        if (ask && this.askOn.includes(why)) {
          if (!this.dialogs.some((one) => one.name === ask)) {
            this.dialogs = [...this.dialogs, { name: ask, props: {} }];
          }

          return;
        }
        if (!this.keep) {
          this.dialogs = this.dialogs.filter((one) => one.name !== name);
        }
      },
    },
    render() {
      return h('div', this.dialogs.map((one) => h(DevModal, {
        key:     one.name,
        title:   one.name,
        testid:  one.name,
        ...one.props,
        onClose: (why) => this.shut(one.name, why),
      }, { default: () => h('p', `${ one.name }'s content`) })));
    },
  };
  const el = document.createElement('div');

  document.body.appendChild(el);
  const app = createApp(host);

  app.directive('clean-tooltip', {});
  if (fake) {
    app.config.globalProperties.$router = fake;
  }
  const vm = app.mount(el);

  await tab.settle();
  const page = {
    vm,
    router: fake,
    closes,
    closeDialogs: dialogStack.closeDialogs,
    /** The ask's Discard: the dialog and its ask go, by their host. */
    discard(name) {
      vm.dialogs = vm.dialogs.filter((one) => one.name !== name && one.name !== vm.asks[name]);
    },
    /** Open a dialog, as a press does (the release of a touch, which gives the page its activation). */
    async open(name, props = {}) {
      window.dispatchEvent(new window.Event('pointerup'));
      vm.dialogs = [...vm.dialogs, { name, props }];
      await tab.settle();
    },
    /** Its host takes it away: a button inside it, a route change. */
    take(name) {
      vm.dialogs = vm.dialogs.filter((one) => one.name !== name);
    },
    up: () => vm.dialogs.map((one) => one.name),
    panel: (name) => document.querySelector(`[data-testid="${ name }"]`),
    /** A reload: this page goes and its entries stay, as nothing of the page runs on its way out or after. */
    async unload() {
      if (!pagesUp.delete(page)) {
        return;
      }
      globalThis.history = {
        state: tab.state, pushState() {}, replaceState() {}, back() {}, go() {},
      };
      try {
        app.unmount();
        for (let i = 0; i < 5; i++) {
          await task();
        }
      } finally {
        globalThis.history = tab;
      }
      el.remove();
    },
  };

  pagesUp.add(page);

  return page;
}

/** A press: the events a tap sends, at the window (where the dialogs listen for one, in the capture phase). */
async function press(tab) {
  for (const type of ['pointerdown', 'pointerup', 'click']) {
    window.dispatchEvent(new window.Event(type));
  }
  await tab.settle();
}

/** The rule every way out keeps: Workbench never goes back past its own first entry. */
function heldPage(tab, what) {
  assert.equal(tab.left, false, `${ what }: went back past Workbench's first entry, onto the login page under it`);
}

/** History is on the dialog's own entry, `n` dialog entries over the page's. */
function dialogOver(tab, n, what) {
  assert.equal(tab.above, n, `${ what }: ${ n } entr${ n === 1 ? 'y' : 'ies' } over the page`);
  assert.equal(historyEntryTop(tab.state), DIALOG_HISTORY_KEY, `${ what }: a dialog's`);
  assert.equal(historyEntryDepth(tab.state), n, `${ what }: standing on the page's own entry`);
  assert.equal(dialogHistoryMarks(tab.state).length, n, `${ what }: one mark a dialog`);
}

function reset() {
  screen.narrow = true;
  screen.active = true;
  // A press: no browser Back since, from a test before.
  window.dispatchEvent(new window.Event('pointerup'));
}

test('on a phone a dialog takes one entry over the page\'s, marked as its own', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  dialogOver(tab, 1, 'a dialog up');
  assert.equal(tab.state.position, 1, 'over vue-router\'s state, its position kept');
  assert.match(dialogHistoryMarks(tab.state)[0], /^dialog:/);
  assert.equal(tab.calls.back, 0);
  await page.unload();
});

test('the back gesture closes the dialog, with why \'back\', and stays on the page', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back');
  assert.deepEqual(page.closes, ['one:back']);
  assert.deepEqual(page.up(), []);
  assert.equal(tab.above, 0, 'on the page\'s own entry');
  assert.equal(tab.calls.back, 0, 'the gesture took the entry: nothing more is taken');
  await page.unload();
});

test('×, ‹, Escape and the veil go back through the entry, and close once that Back has landed', async() => {
  for (const [way, why, act] of [
    ['×', 'button', (page) => page.panel('one').querySelector('[data-testid="one-close"]').click()],
    ['‹', 'back', (page) => page.panel('one').querySelector('[data-testid="one-back"]').click()],
    ['Escape', 'escape', () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))],
    ['the veil', 'veil', (page) => {
      const veil = page.panel('one');

      veil.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
      veil.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    }],
  ]) {
    reset();
    const tab = tabHistory();
    const page = await openPage(tab);

    await page.open('one', way === '‹' ? { sheetHeader: true } : {});
    act(page);
    assert.deepEqual(page.closes, [], `${ way }: no close before its Back lands`);
    assert.equal(tab.calls.back, 1, `${ way }: one Back, through its entry`);
    await tab.settle();
    heldPage(tab, way);
    assert.deepEqual(page.closes, [`one:${ why }`], `${ way }: closes once, with its own why`);
    assert.equal(tab.above, 0, `${ way }: on the page's own entry`);
    assert.equal(tab.calls.back, 1, `${ way }: and no other Back`);
    await page.unload();
  }
});

test('× pressed again before its Back lands asks for nothing more', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  const close = page.panel('one').querySelector('[data-testid="one-close"]');

  close.click();
  close.click();
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tab.settle();
  heldPage(tab, '× ×, Escape');
  assert.equal(tab.calls.back, 1);
  assert.deepEqual(page.closes, ['one:button']);
  assert.equal(tab.above, 0);
  await page.unload();
});

test('a Back the browser drops still closes the dialog, after a while', async() => {
  reset();
  const tab = tabHistory({ drops: true });
  const page = await openPage(tab);

  await page.open('one');
  page.panel('one').querySelector('[data-testid="one-close"]').click();
  await tab.settle();
  assert.deepEqual(page.closes, [], 'waiting for its Back');
  await new Promise((resolve) => setTimeout(resolve, HISTORY_ENTRY_BACK_MS + 200));
  assert.deepEqual(page.closes, ['one:button']);
  assert.deepEqual(page.up(), []);
  await page.unload();
});

test('a dialog its host takes away while its own Back is on its way leaves that Back to take the entry', async() => {
  reset();
  const tab = tabHistory({ slow: 3 });
  const page = await openPage(tab);

  await page.open('one');
  page.panel('one').querySelector('[data-testid="one-close"]').click();
  page.take('one');
  await tab.settle();
  heldPage(tab, '× and taken away');
  assert.equal(tab.calls.back, 1);
  assert.equal(tab.calls.replaces, 0, 'nothing else done to its entry');
  assert.equal(tab.above, 0);
  await page.unload();
});

test('another layer\'s entry over the dialog\'s: its × closes it without taking that layer\'s entry', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  // The drawer, opened over it: an entry that copies the dialog's mark.
  tab.pushState(historyEntryState(tab.state, 'devDrawer', historyEntryMark('drawer')), '');
  page.panel('one').querySelector('[data-testid="one-close"]').click();
  assert.deepEqual(page.closes, ['one:button'], 'closes at once');
  await tab.settle();
  assert.equal(tab.calls.back, 0, 'the drawer\'s entry is the drawer\'s');
  assert.equal(tab.above, 2);
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back');
  assert.equal(tab.above, 0, 'Back from the drawer\'s entry, and off the closed dialog\'s');
  await page.unload();
});

test('a dialog its host takes away (a button inside it) takes its entry with it, once', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  page.take('one');
  await tab.settle();
  heldPage(tab, 'taken away');
  assert.equal(tab.calls.back, 1);
  assert.equal(tab.above, 0);
  assert.deepEqual(page.closes, [], 'its host closed it: it says nothing');
  await page.unload();
});

test('a page a dialog opened is not undone by its entry, and Back from it lands on the page it was opened over', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  // A link inside: the route starts, the dialog goes in the same tick, and the page's code takes two tasks to come.
  const going = page.router.push('/workspaces', { load: 2 });

  page.take('one');
  await going;
  await tab.settle();
  assert.equal(tab.url, 'https://rancher.test/workspaces', 'the page it opened stays');
  assert.equal(tab.calls.back, 0, 'nothing went back through it');
  assert.equal(tab.above, 2, 'the dialog\'s entry is under the new page\'s');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back from the page it opened');
  assert.equal(tab.above, 0, 'stepped off the dialog\'s entry it landed on, to the page\'s own');
  assert.equal(tab.url, PAGE);
  assert.equal(tab.calls.back, 1, 'one step off');
  await page.unload();
});

test('a dialog opened from the address, which the page then takes off, has its entry over the new address', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  // AutomationsTab's ?runs=, WorkspaceRail's ?open=: the dialog opens, and router.replace takes the ask off the address.
  page.vm.dialogs = [{ name: 'runs', props: {} }];
  page.router.replace('/my-work?tab=automations');
  await tab.settle();
  dialogOver(tab, 1, 'opened from the address');
  assert.equal(tab.url, 'https://rancher.test/my-work?tab=automations');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back');
  assert.deepEqual(page.closes, ['runs:back']);
  assert.equal(tab.url, 'https://rancher.test/my-work?tab=automations', 'on the page at the address without the ask, so it does not open again');
  assert.equal(tab.calls.replaces, 1, 'the replace was the page\'s entry, not the dialog\'s');
  await page.unload();
});

test('a host that changes the address under the dialog and takes it away: no Back to the old address', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  const under = tab.state;

  await page.router.replace('/my-work?focus=two');
  page.take('one');
  await tab.settle();
  assert.equal(tab.calls.back, 0, 'a Back would bring the old address back');
  assert.equal(tab.url, 'https://rancher.test/my-work?focus=two');
  assert.equal(historyEntryTop(tab.state), '', 'the entry is the page\'s again');
  assert.equal(historyEntryDepth(tab.state), historyEntryDepth(under) - 1);
  assert.deepEqual(dialogHistoryMarks(tab.state), []);
  assert.equal(tab.state.current, '/my-work?focus=two', 'vue-router\'s own state, as the replace left it');
  await page.unload();
});

test('a dialog over a dialog: Back closes the top one only, then the one under it, and never more', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  await page.open('two');
  dialogOver(tab, 2, 'two dialogs up');
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.closes, ['two:back']);
  assert.deepEqual(page.up(), ['one']);
  dialogOver(tab, 1, 'the one under it');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back, Back');
  assert.deepEqual(page.closes, ['two:back', 'one:back']);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 0);
  await page.unload();
});

test('both dialogs taken away in one tick go back once for each entry, and stay on the page', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  await page.open('two');
  page.vm.dialogs = [];
  await tab.settle();
  heldPage(tab, 'both taken away');
  assert.equal(tab.calls.back, 2);
  assert.equal(tab.above, 0);
  await page.unload();
});

test('the one under it taken away first: Back closes the top one, and history steps off the entry under it', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  await page.open('two');
  page.take('one');
  await tab.settle();
  assert.equal(tab.calls.back, 0, 'its entry is under the top dialog\'s: not taken from there');
  dialogOver(tab, 2, 'the top dialog\'s entry still on top');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back');
  assert.deepEqual(page.closes, ['two:back']);
  assert.equal(tab.above, 0, 'and off the closed one\'s entry');
  assert.equal(tab.calls.back, 1);
  await page.unload();
});

test('a dialog that opened with no press takes its entry at the next one, and a host that keeps it up does too', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  screen.active = false;
  await page.open('one');
  assert.equal(tab.above, 0, 'no entry pushed without the person\'s activation');
  screen.active = true;
  await press(tab);
  dialogOver(tab, 1, 'after a press');
  page.vm.keep = true;
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.closes, ['one:back'], 'asked to close');
  assert.deepEqual(page.up(), ['one'], 'its host kept it');
  assert.equal(tab.above, 0, 'no entry of its own again until the next press');
  await press(tab);
  dialogOver(tab, 1, 'the next press');
  page.vm.keep = false;
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back');
  assert.deepEqual(page.up(), []);
  assert.equal(tab.above, 0);
  assert.equal(tab.calls.back, 0);
  await page.unload();
});

test('a press while another dialog is over it waits until that one has gone', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  screen.active = false;
  await page.open('one');
  screen.active = true;
  await page.open('two');
  dialogOver(tab, 1, 'the top dialog\'s entry');
  await press(tab);
  dialogOver(tab, 1, 'the one under it waits');
  const pushes = tab.calls.pushes;

  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.up(), ['one']);
  // The entry the Back left goes to the dialog now on top, by a Forward: no press, and no push.
  dialogOver(tab, 1, 'now the top one, on the entry the Back left');
  assert.equal(tab.calls.forwards, 1);
  assert.equal(tab.calls.pushes, pushes);
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back again');
  assert.deepEqual(page.up(), []);
  assert.equal(tab.above, 0);
  await page.unload();
});

test('a dialog opened while a Back is on its way pushes its entry once it lands, and stays up', async() => {
  reset();
  // A Back that takes a few tasks to land: the dialog's own wait for the render is over before it has.
  const tab = tabHistory({ slow: 3 });
  const page = await openPage(tab);

  // Another layer's entry, closed in the same tick the dialog opens (the drawer, as a tap in it opens a dialog).
  tab.pushState(historyEntryState(tab.state, 'devDrawer', historyEntryMark('drawer')), '');
  // The drawer's own Back: only the drawer takes its entry (historyEntryOnlyOwn).
  historyEntryBack({ key: 'devDrawer' });
  await page.open('one');
  heldPage(tab, 'opened as a Back was on its way');
  dialogOver(tab, 1, 'its entry over the page\'s, not taken by the Back');
  assert.deepEqual(page.up(), ['one']);
  await page.unload();
});

test('a dialog taken away before its entry went in pushes nothing', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.dialogs = [{ name: 'one', props: {} }];
  await Promise.resolve();
  await Promise.resolve();
  page.take('one');
  await tab.settle();
  assert.equal(tab.calls.pushes, 0);
  assert.equal(tab.above, 0);
  await page.unload();
});

test('a dialog opened while a page is on its way pushes its entry over that page\'s', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  const going = page.router.push('/workspaces', { load: 3 });

  page.vm.dialogs = [{ name: 'one', props: {} }];
  await going;
  await tab.settle();
  assert.equal(tab.url, 'https://rancher.test/workspaces');
  assert.equal(tab.above, 2, 'the new page\'s entry, and the dialog\'s over it');
  assert.equal(historyEntryTop(tab.state), DIALOG_HISTORY_KEY);
  assert.equal(historyEntryDepth(tab.state), 1, 'standing on the new page\'s own entry');
  assert.equal(tab.state.position, 2);
  await page.unload();
});

test('a navigation that fails, or never ends, holds a dialog\'s entry back no longer than it has to', async() => {
  reset();
  let tab = tabHistory();
  let page = await openPage(tab);

  const going = page.router.push('/workspaces', { load: 2, fails: true });

  page.vm.dialogs = [{ name: 'one', props: {} }];
  await going;
  await tab.settle();
  dialogOver(tab, 1, 'after a navigation that threw');
  await page.unload();

  tab = tabHistory();
  page = await openPage(tab);
  page.router.push('/workspaces', { stuck: true });
  page.vm.dialogs = [{ name: 'one', props: {} }];
  await tab.settle();
  assert.equal(tab.above, 0, 'waiting for the navigation');
  await new Promise((resolve) => setTimeout(resolve, dialogHistoryModule.DIALOG_ROUTE_WAIT_MS + 200));
  await tab.settle();
  dialogOver(tab, 1, 'once it has waited long enough');
  await page.unload();
});

test('the activation run out while it waited for a page: its entry at the next press', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  const going = page.router.push('/workspaces', { load: 3 });

  page.vm.dialogs = [{ name: 'one', props: {} }];
  await Promise.resolve();
  screen.active = false;
  await going;
  await tab.settle();
  assert.equal(historyEntryTop(tab.state), '', 'no entry pushed without the activation');
  screen.active = true;
  await press(tab);
  assert.equal(historyEntryTop(tab.state), DIALOG_HISTORY_KEY);
  await page.unload();
});

test('turned to a desktop\'s width, a dialog its host kept up after Back takes no entry at the next press', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  page.vm.keep = true;
  screen.narrow = false;
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.up(), ['one']);
  await press(tab);
  assert.equal(tab.above, 0, 'not on a phone: no entry');
  await page.unload();
});

test('a dialog still up while a page is pushed over its entry is not closed by a Back on that page', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  await page.router.push('/workspaces');
  // Another layer on the new page, and Back from it.
  tab.pushState(historyEntryState(tab.state, 'devDrawer', historyEntryMark('drawer')), '');
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.closes, [], 'its entry is under the page\'s');
  assert.deepEqual(page.up(), ['one']);
  await page.unload();
});

test('a reload on a dialog\'s entry steps off it, and so does Forward onto one Back closed', async() => {
  reset();
  let tab = tabHistory();
  let page = await openPage(tab);

  await page.open('one');
  await page.unload();
  // The page that comes up: nothing of the old one runs, its entries stay.
  page = await openPage(tab);
  dialogHistoryStart(page.router);
  await tab.settle();
  heldPage(tab, 'reload');
  assert.equal(tab.above, 0, 'off the closed dialog\'s entry');
  assert.equal(tab.calls.back, 1);
  await page.unload();

  tab = tabHistory();
  page = await openPage(tab);
  await page.open('one');
  tab.gesture();
  await tab.settle();
  tab.forward();
  await tab.settle();
  heldPage(tab, 'Forward');
  assert.equal(tab.above, 0, 'stepped off again');
  assert.deepEqual(page.up(), []);
  await page.unload();
});

test('on a desktop, opted out, not closable, or over a workspace: no entry, and its ways out close at once', async() => {
  for (const [what, props, wide] of [
    ['a desktop', {}, true],
    ['opted out (a layer with an entry of its own)', { historyEntry: false }, false],
    ['not closable', { closable: false }, false],
  ]) {
    reset();
    screen.narrow = !wide;
    const tab = tabHistory();
    const page = await openPage(tab);

    await page.open('one', props);
    assert.equal(tab.calls.pushes, 0, `${ what }: no entry`);
    if (props.closable !== false) {
      page.panel('one').querySelector('[data-testid="one-close"]').click();
      assert.deepEqual(page.closes, ['one:button'], `${ what }: closes at once`);
    }
    await tab.settle();
    assert.equal(tab.calls.back, 0, `${ what }: no Back`);
    await page.unload();
  }

  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  // A workspace over the page (WorkspaceModal: size page, its own entry), and a dialog opened in it, which it gives one.
  await page.open('workspace', { size: 'page', historyEntry: false });
  await page.open('findings');
  assert.equal(tab.calls.pushes, 0, 'over a workspace: the workspace gives the entry');
  await page.unload();
});

test('a dialog with no router (an app of its own) still takes and gives back its entry', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab, { router: false });

  await page.open('one');
  dialogOver(tab, 1, 'no router');
  page.take('one');
  await tab.settle();
  assert.equal(tab.above, 0);
  await page.unload();
});

/** A pointer's press or release, of a touch or a mouse: only some of them give the page its activation. */
async function pointer(tab, type, pointerType) {
  const e = new window.Event(type);

  Object.defineProperty(e, 'pointerType', { value: pointerType });
  window.dispatchEvent(e);
  await tab.settle();
}

test('Back on a dialog whose host asks first: the ask takes the entry Back left, by a Forward and no push, Back on the ask is Keep editing, and the page stays', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.asks = { sheet: 'ask' };
  await page.open('sheet');
  dialogOver(tab, 1, 'the sheet');
  // The back gesture gives the page no activation, and the press before it has run out.
  screen.active = false;
  const pushes = tab.calls.pushes;

  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back with something typed');
  assert.deepEqual(page.up(), ['sheet', 'ask']);
  assert.deepEqual(page.closes, ['sheet:back']);
  dialogOver(tab, 1, 'the ask, on the entry the Back left');
  assert.equal(tab.calls.forwards, 1);
  assert.equal(tab.calls.pushes, pushes, 'nothing pushed: a push after the browser\'s Back has Chrome skip the whole page on the next one');
  await pointer(tab, 'pointerup', 'touch');
  dialogOver(tab, 1, 'a press once it has the entry pushes no second one');
  assert.equal(tab.calls.pushes, pushes);
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back with the ask up');
  assert.deepEqual(page.up(), ['sheet'], 'Keep editing');
  assert.deepEqual(page.closes, ['sheet:back', 'ask:back']);
  dialogOver(tab, 1, 'the sheet, on its entry again');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'a third Back');
  assert.deepEqual(page.up(), ['sheet', 'ask'], 'it asks again');
  dialogOver(tab, 1, 'the ask again');
  const backs = tab.calls.back;

  page.discard('sheet');
  await tab.settle();
  heldPage(tab, 'Discard');
  assert.deepEqual(page.up(), []);
  assert.equal(tab.above, 0, 'its entry gone with it');
  assert.equal(tab.calls.back, backs + 1, 'one Back for the one entry');
  assert.equal(tab.calls.pushes, pushes);
  assert.equal(tab.calls.gestures, 3);
  await page.unload();
});

test('a host that asks on × and Escape too: the ask takes the entry the ×\'s Back left, and its own × gives it back', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.asks = { viewer: 'ask' };
  page.vm.askOn = ['back', 'escape', 'button'];
  await page.open('viewer');
  const pushes = tab.calls.pushes;

  page.panel('viewer').querySelector('[data-testid="viewer-close"]').click();
  await tab.settle();
  assert.deepEqual(page.up(), ['viewer', 'ask']);
  dialogOver(tab, 1, 'the ask, on the entry the ×\'s Back left');
  assert.equal(tab.calls.pushes, pushes, 'taken over, not pushed again');
  page.panel('ask').querySelector('[data-testid="ask-close"]').click();
  await tab.settle();
  heldPage(tab, 'Keep editing by ×');
  assert.deepEqual(page.up(), ['viewer']);
  dialogOver(tab, 1, 'the viewer, on its entry again');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await tab.settle();
  assert.deepEqual(page.up(), ['viewer', 'ask'], 'Escape asks as well');
  dialogOver(tab, 1, 'the ask once more');
  assert.equal(tab.calls.pushes, pushes);
  await page.unload();
});

test('two Backs before the page answers the first: the ask takes the entry the second left, so its × gives it back and Back asks again', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.asks = { sheet: 'ask' };
  await page.open('under');
  await page.open('sheet');
  dialogOver(tab, 2, 'a dialog and the sheet over it');
  screen.active = false;
  tab.gesture();
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'two Backs');
  assert.deepEqual(page.closes, ['sheet:back', 'under:back']);
  assert.deepEqual(page.up(), ['sheet', 'ask']);
  dialogOver(tab, 1, 'the ask, on the entry the second Back left');
  assert.equal(tab.calls.forwards, 1);
  page.panel('ask').querySelector('[data-testid="ask-close"]').click();
  await tab.settle();
  heldPage(tab, 'Keep editing by ×');
  assert.deepEqual(page.up(), ['sheet']);
  dialogOver(tab, 1, 'the sheet, on that entry');
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back once more');
  assert.deepEqual(page.up(), ['sheet', 'ask'], 'it asks again, rather than a Back that does nothing');
  await page.unload();
});

test('Back past the dialog onto another address (a long press on Back): the ask takes no entry there, and pushes its own at the next press', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.router.push('/workspaces');
  await tab.settle();
  page.vm.asks = { sheet: 'ask' };
  await page.open('sheet');
  assert.equal(tab.above, 2);
  screen.active = false;
  const pushes = tab.calls.pushes;

  tab.go(-2);
  await tab.settle();
  heldPage(tab, 'two entries back');
  assert.equal(tab.url, PAGE);
  assert.deepEqual(page.up(), ['sheet', 'ask']);
  assert.equal(tab.calls.forwards, 0, 'a Forward from here goes to the other address');
  assert.equal(tab.above, 0);
  screen.active = true;
  await pointer(tab, 'pointerup', 'touch');
  dialogOver(tab, 1, 'the ask\'s own entry, at the press');
  assert.equal(tab.calls.pushes, pushes + 1);
  assert.equal(tab.url, PAGE);
  await page.unload();
});

test('a Forward the browser drops: the ask has no entry after all, and takes one at the next press once that Forward has had its time', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  page.vm.asks = { sheet: 'ask' };
  await page.open('sheet');
  screen.active = false;
  const pushes = tab.calls.pushes;

  tab.dropsForward = true;
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.up(), ['sheet', 'ask']);
  assert.equal(tab.calls.forwards, 1);
  assert.equal(tab.above, 0, 'the Forward never landed');
  await new Promise((resolve) => setTimeout(resolve, HISTORY_ENTRY_BACK_MS + 200));
  screen.active = true;
  await pointer(tab, 'pointerup', 'touch');
  dialogOver(tab, 1, 'the ask\'s own entry, at the press');
  assert.equal(tab.calls.pushes, pushes + 1);
  tab.dropsForward = false;
  tab.gesture();
  await tab.settle();
  heldPage(tab, 'Back on it');
  assert.deepEqual(page.up(), ['sheet'], 'Keep editing');
  await page.unload();
});

test('after the browser\'s Back, no entry is pushed until a press gives the page its activation again, however long the last one lasts', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  tab.gesture();
  await tab.settle();
  assert.equal(tab.above, 0);
  // Opened by the page (its address, a reply), with the activation from before the Back still there.
  screen.active = true;
  page.vm.dialogs = [{ name: 'two', props: {} }];
  await tab.settle();
  assert.equal(tab.above, 0, 'not pushed: Chrome would mark every entry of the page skippable');
  window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  await tab.settle();
  assert.deepEqual(page.up(), [], 'Escape closes it');
  page.vm.dialogs = [{ name: 'two', props: {} }];
  await tab.settle();
  await pointer(tab, 'pointerdown', 'touch');
  assert.equal(tab.above, 0, 'a touch gives its activation at the release, not the press');
  await pointer(tab, 'pointerup', 'mouse');
  assert.equal(tab.above, 0, 'nor a mouse\'s release');
  await pointer(tab, 'pointerup', 'touch');
  dialogOver(tab, 1, 'a touch released');
  page.panel('two').querySelector('[data-testid="two-close"]').click();
  await tab.settle();
  assert.equal(tab.above, 0);
  // The dialog's own Back (its ×) is not the browser's: a dialog opened after it takes its entry at once.
  page.vm.dialogs = [{ name: 'three', props: {} }];
  await tab.settle();
  dialogOver(tab, 1, 'after a Back of its own');
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.up(), []);
  // Each press that gives the page its activation, after a back gesture closed a dialog and another opened by itself.
  for (const [type, pointerType, act] of [
    ['pointerdown', 'mouse'], ['mousedown', ''], ['touchend', ''], ['keydown', 'a', () => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a' }))],
  ]) {
    await page.open('four');
    tab.gesture();
    await tab.settle();
    page.vm.dialogs = [{ name: 'four', props: {} }];
    await tab.settle();
    assert.equal(tab.above, 0, `${ type } ${ pointerType }: none before it`);
    await (act ? Promise.resolve(act()).then(() => tab.settle()) : pointer(tab, type, pointerType));
    dialogOver(tab, 1, `${ type } ${ pointerType }`);
    page.panel('four').querySelector('[data-testid="four-close"]').click();
    await tab.settle();
    assert.equal(tab.above, 0);
  }
  heldPage(tab, 'the whole way');
  await page.unload();
});

test('☰\'s closeDialogs: the top one first, each through its host with why \'menu\'; none to close is null; one kept up stops it, and so does a conversation layer', async() => {
  reset();
  let tab = tabHistory();
  let page = await openPage(tab);

  assert.equal(page.closeDialogs(), null, 'none up');
  await page.open('one');
  await page.open('two');
  const closing = page.closeDialogs();

  assert.equal(page.closeDialogs(), closing, 'a second ☰ while they close is the same close');
  assert.equal(await closing, true);
  await tab.settle();
  heldPage(tab, '☰ over two dialogs');
  assert.deepEqual(page.closes, ['two:menu', 'one:menu'], 'the top one first, each asked by its host');
  assert.equal(tab.calls.back, 2, 'each takes its own entry as it goes');
  assert.equal(tab.above, 0);
  assert.deepEqual(page.up(), []);

  // Something typed in the top one: no ask, and it and the one under it stay, each on its own entry.
  page.vm.asks = { sheet: 'ask' };
  await page.open('one');
  await page.open('sheet');
  const backs = tab.calls.back;
  const started = Date.now();

  assert.equal(await page.closeDialogs(), false);
  assert.ok(Date.now() - started < DIALOG_MENU_WAIT_MS + 300, 'a dialog that stays is not waited on for long');
  await tab.settle();
  assert.deepEqual(page.up(), ['one', 'sheet'], 'no ask opened');
  assert.deepEqual(page.closes.slice(2), ['sheet:menu']);
  assert.equal(tab.calls.back, backs, 'its entry kept: Back is still its own');
  dialogOver(tab, 2, 'both entries kept');

  // A host that asks on ☰ anyway (nothing does): its ask is the answer at once, and the dialog under it stays.
  page.vm.askOn = ['back', 'escape', 'menu'];
  const asking = page.closeDialogs();

  await tab.settle();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(page.up(), ['one', 'sheet', 'ask']);
  page.discard('sheet');
  await tab.settle();
  assert.equal(await asking, false);
  assert.deepEqual(page.up(), ['one'], 'the dialog under it stays');
  await page.unload();

  // A host that keeps it with no ask (a busy ask): false once it has had its time, its entry kept.
  tab = tabHistory();
  page = await openPage(tab);
  await page.open('busy');
  page.vm.keep = true;
  assert.equal(await page.closeDialogs(), false);
  assert.deepEqual(page.up(), ['busy']);
  dialogOver(tab, 1, 'a busy ask keeps its entry');
  heldPage(tab, 'a busy ask');
  await page.unload();

  // One that cannot be closed (a step that must be finished): it stays, and nothing is gone back.
  tab = tabHistory();
  page = await openPage(tab);
  await page.open('fixed', { closable: false });
  await page.open('one');
  assert.equal(await page.closeDialogs(), false);
  await tab.settle();
  assert.deepEqual(page.up(), ['fixed']);
  assert.deepEqual(page.closes, ['one:menu']);
  await page.unload();

  // The conversation layers are DevShell's to close: the dialogs over one go, and it stays. A workspace is a dialog.
  tab = tabHistory();
  page = await openPage(tab);
  await page.open('chat', { historyEntry: false });
  assert.equal(page.closeDialogs(), null, 'a conversation on top: nothing for closeDialogs');
  await page.open('one');
  assert.equal(await page.closeDialogs(), true);
  await tab.settle();
  assert.deepEqual(page.up(), ['chat']);
  await page.unload();
  tab = tabHistory();
  page = await openPage(tab);
  await page.open('workspace', { historyEntry: false, size: 'page' });
  await page.open('one');
  assert.equal(await page.closeDialogs(), true);
  await tab.settle();
  assert.deepEqual(page.closes, ['one:menu', 'workspace:menu']);
  assert.deepEqual(page.up(), []);
  heldPage(tab, 'a workspace');
  await page.unload();

  // At a desktop's width, no entries: each closes at once.
  screen.narrow = false;
  tab = tabHistory();
  page = await openPage(tab);
  await page.open('one');
  await page.open('two');
  assert.equal(await page.closeDialogs(), true);
  assert.equal(tab.calls.back, 0);
  assert.deepEqual(page.up(), []);
  await page.unload();
});

test('☰ on a phone: the nav and its entry on the press, before anything else moves; what closes goes after, then the conversations', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const calls = [];
  const shell = sfc('pages/DevShell.vue', (name) => ({
    closeDialogs:           () => {
      calls.push('dialogs');

      return page.closeDialogs();
    },
    dismissLayers:          () => {
      calls.push('menus');

      return 0;
    },
    closeConversationModal: () => {
      calls.push('conversation');
    },
  }[name] || (() => undefined)), { template: false });
  const vm = createApp({
    data:    () => ({ drawer: false, conversations: false }),
    methods: {
      toggleDrawer: shell.methods.toggleDrawer, openDrawer: shell.methods.openDrawer, drawerMoved: shell.methods.drawerMoved, onKey: shell.methods.onKey,
    },
    render:  () => null,
  }).mount(document.createElement('div'));
  let waiting = null;

  vm.drawerEntry = {
    open: (show) => {
      calls.push('entry');
      if (waiting) {
        waiting.push(show);
      } else {
        show();
      }
    },
    get opening() {
      return !!waiting?.length;
    },
    cancel: () => {
      calls.push('cancel');
      waiting = null;
    },
    closed: () => calls.push('closed'),
  };

  vm.toggleDrawer();
  assert.equal(vm.drawer, true, 'nothing up: at once');
  assert.deepEqual(calls.slice(0, 3), ['entry', 'menus', 'dialogs'], 'its entry first, then menus and sheets, then the dialogs');
  await vm.drawerClosing;
  assert.deepEqual(calls.slice(3), ['conversation', 'dialogs'], 'a page\'s conversation, as before');
  calls.length = 0;
  vm.toggleDrawer();
  assert.equal(vm.drawer, false);
  assert.deepEqual(calls, ['closed'], '☰ again takes its entry at once, whatever the watcher sees');

  calls.length = 0;
  await page.open('one');
  vm.toggleDrawer();
  assert.equal(vm.drawer, true, 'on the press, with the dialog still going');
  assert.equal(calls[0], 'entry');
  assert.ok(dialogStack.shown.length > 0, 'the dialog has not gone yet');
  await vm.drawerClosing;
  await tab.settle();
  assert.deepEqual(page.up(), []);
  assert.deepEqual(calls, ['entry', 'menus', 'dialogs', 'conversation', 'dialogs'], 'the conversation once the dialogs have gone');
  vm.drawer = false;

  // Something typed: the sheet stays up under the drawer, and the conversations under it are left as they are.
  calls.length = 0;
  page.vm.asks = { sheet: 'ask' };
  vm.conversations = true;
  await page.open('sheet');
  vm.toggleDrawer();
  assert.equal(vm.drawer, true, 'the drawer opens over what stays');
  await vm.drawerClosing;
  await tab.settle();
  assert.deepEqual(page.up(), ['sheet'], 'no ask, and the sheet stays');
  assert.equal(vm.drawer, true, 'and the drawer stays open over it');
  assert.equal(vm.conversations, true, 'what is under the sheet stays');
  assert.deepEqual(calls, ['entry', 'menus', 'dialogs']);
  heldPage(tab, '☰ with something typed');
  vm.drawer = false;
  page.vm.asks = {};
  page.take('sheet');
  await tab.settle();

  // A dialog under the conversations (opened before them): closed once they have gone.
  calls.length = 0;
  await page.open('under');
  await page.open('chat', { historyEntry: false });
  vm.conversations = true;
  vm.toggleDrawer();
  // The list going takes its conversation with it.
  page.take('chat');
  await vm.drawerClosing;
  await tab.settle();
  assert.equal(vm.conversations, false);
  assert.deepEqual(page.up(), [], 'the dialog under the conversations went too');
  assert.deepEqual(calls, ['entry', 'menus', 'dialogs', 'conversation', 'dialogs']);
  vm.drawer = false;

  // An open still waiting for a Back on its way: not drawn yet, and ☰ again drops it, closing nothing.
  calls.length = 0;
  waiting = [];
  vm.toggleDrawer();
  assert.equal(vm.drawer, false, 'not drawn before its entry is in');
  vm.toggleDrawer();
  assert.deepEqual(calls.filter((c) => c === 'entry' || c === 'cancel'), ['entry', 'cancel']);
  assert.equal(vm.drawer, false);
  waiting = [];
  vm.toggleDrawer();
  calls.length = 0;
  vm.onKey({ key: 'Escape' });
  assert.deepEqual(calls, ['cancel'], 'and so does Escape');
  waiting = [];
  vm.toggleDrawer();
  waiting.splice(0).forEach((show) => show());
  assert.equal(vm.drawer, true, 'drawn with its entry once that Back has landed');
  await vm.drawerClosing;
  waiting = null;
  vm.drawer = false;
  await page.unload();
});

test('☰ over a dialog: the nav\'s entry goes in on the press, over the dialogs\' it closes and over what stays; Back steps off theirs', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const { drawerHistory, DRAWER_HISTORY_KEY } = drawerHistoryModule;
  let open = false;
  const drawer = drawerHistory({
    shut: () => {
      open = false;
    },
  });
  const onPop = () => drawer.onPop();
  const menu = () => {
    window.dispatchEvent(new window.Event('pointerup'));
    const backs = tab.calls.back;

    drawer.open(() => {
      open = true;
    });
    assert.equal(open, true, 'the nav, on the press');
    assert.equal(historyEntryTop(tab.state), DRAWER_HISTORY_KEY, 'and its entry, in the press\'s own task');

    return page.closeDialogs().then((clear) => {
      assert.equal(tab.calls.back, backs, 'nothing went back through the nav\'s entry');

      return clear;
    });
  };

  window.addEventListener('popstate', onPop);
  try {
    // Two that go: their entries are left under the nav's, and Back steps off both onto the page.
    await page.open('one');
    await page.open('two');
    assert.equal(await menu(), true);
    await tab.settle();
    await task();
    assert.deepEqual(page.up(), []);
    assert.equal(historyEntryTop(tab.state), DRAWER_HISTORY_KEY, 'the nav\'s entry is on top');
    assert.equal(tab.above, 3, 'over the two dialogs\' entries');
    tab.gesture();
    await tab.settle();
    assert.equal(open, false, 'Back closes the nav');
    assert.equal(tab.above, 0, 'and steps off what the nav closed');
    heldPage(tab, 'Back after ☰ over two dialogs');

    // One alone.
    await page.open('one');
    const pushes = tab.calls.pushes;

    assert.equal(await menu(), true);
    await tab.settle();
    await task();
    assert.equal(historyEntryTop(tab.state), DRAWER_HISTORY_KEY);
    assert.equal(tab.above, 2, 'the nav\'s entry over the dialog\'s');
    assert.equal(tab.calls.pushes, pushes + 1);
    tab.gesture();
    await tab.settle();
    assert.equal(open, false);
    assert.equal(tab.above, 0);
    heldPage(tab, 'Back after ☰ over one dialog');

    // One that stays (something typed): the nav's entry over its, Back closes the nav, and the next Back is its own.
    page.vm.asks = { sheet: 'ask' };
    await page.open('sheet');
    assert.equal(await menu(), false);
    await tab.settle();
    await task();
    assert.equal(historyEntryTop(tab.state), DRAWER_HISTORY_KEY);
    assert.equal(tab.above, 2, 'over the sheet\'s entry');
    tab.gesture();
    await tab.settle();
    assert.equal(open, false);
    assert.deepEqual(page.up(), ['sheet'], 'the sheet is there again, as it was');
    dialogOver(tab, 1, 'its entry');
    tab.gesture();
    await tab.settle();
    assert.deepEqual(page.up(), ['sheet', 'ask'], 'its own Back asks');
    assert.equal(tab.left, false);
  } finally {
    window.removeEventListener('popstate', onPop);
    drawer.off();
  }
  await page.unload();
});

test('☰ over the discard ask over a typed sheet: the ask gives the sheet its entry back under the nav\'s, nothing goes over the nav\'s, Back closes the nav onto the sheet, and the next Back asks again', async() => {
  const { drawerHistory, DRAWER_HISTORY_KEY } = drawerHistoryModule;
  const { modalStack } = modalStackModule;

  // `early`: Back lands on the sheet's entry before the ask has gone (a busy phone), then its host takes the ask away.
  for (const early of [false, true]) {
    reset();
    const tab = tabHistory();
    const page = await openPage(tab);
    let open = false;
    const drawer = drawerHistory({
      shut: () => {
        open = false;
        modalStack.navOpen = false;
      },
    });
    const onPop = () => drawer.onPop();

    window.addEventListener('popstate', onPop);
    try {
      page.vm.asks = { sheet: 'ask' };
      await page.open('sheet');
      screen.active = false;
      tab.gesture();
      await tab.settle();
      assert.deepEqual(page.up(), ['sheet', 'ask'], 'Back over the typed sheet asks');
      dialogOver(tab, 1, 'the ask, on the sheet\'s entry');
      const backs = tab.calls.back;
      const pushes = tab.calls.pushes;

      // ☰, a tap: the nav and its entry in the click's task (the shell covers the dialogs), then what closes.
      screen.active = true;
      window.dispatchEvent(new window.Event('pointerdown'));
      window.dispatchEvent(new window.Event('pointerup'));
      drawer.open(() => {
        open = true;
        modalStack.navOpen = true;
      });
      window.dispatchEvent(new window.Event('click'));
      if (early) {
        tab.gesture();
        await tab.settle();
        assert.equal(open, false, 'Back closed the nav');
        assert.deepEqual(page.up(), ['sheet', 'ask'], 'with the ask still up');
        page.take('ask');
      } else {
        assert.equal(await page.closeDialogs(), false, 'the sheet stays');
      }
      await tab.settle();
      await task();
      if (!early) {
        assert.deepEqual(page.up(), ['sheet'], 'the ask went, the sheet stayed');
        assert.equal(historyEntryTop(tab.state), DRAWER_HISTORY_KEY, 'the nav\'s entry is on top');
        assert.equal(tab.above, 2, 'over the sheet\'s');
        assert.equal(tab.calls.pushes, pushes + 1, 'the nav\'s alone went in: the sheet, under the nav, pushed nothing over it');
        tab.gesture();
        await tab.settle();
        assert.equal(open, false, 'Back closed the nav');
      }
      heldPage(tab, `Back after ☰ over the ask${ early ? ', before it went' : '' }`);
      assert.deepEqual(page.up(), ['sheet'], 'the sheet, as it was');
      dialogOver(tab, 1, 'on its own entry again');
      assert.equal(tab.calls.back, backs, 'nothing went back through the sheet\'s entry');
      tab.gesture();
      await tab.settle();
      heldPage(tab, 'the sheet\'s own Back');
      assert.deepEqual(page.up(), ['sheet', 'ask'], 'it asks again, rather than leaving Workbench');
      dialogOver(tab, 1, 'the ask once more');
    } finally {
      window.removeEventListener('popstate', onPop);
      drawer.off();
      modalStack.navOpen = false;
    }
    await page.unload();
  }
});

test('a dialog the nav covers pushes no entry over the nav\'s, at a press or once a wait is over, and takes one at the press after the nav', async() => {
  const { modalStack } = modalStackModule;

  // One that opened with no press: its entry would come at the next press, which is the one that opened the nav.
  reset();
  let tab = tabHistory();
  let page = await openPage(tab);

  screen.active = false;
  await page.open('one');
  assert.equal(tab.above, 0, 'no entry without a press');
  screen.active = true;
  tab.pushState(historyEntryState(tab.state, 'devDrawer', historyEntryMark('drawer')), '');
  modalStack.navOpen = true;
  try {
    await press(tab);
    assert.equal(tab.above, 1, 'the nav\'s entry alone: nothing went over it');
    assert.equal(historyEntryTop(tab.state), 'devDrawer');
  } finally {
    modalStack.navOpen = false;
  }
  historyEntryBack({ key: 'devDrawer' });
  await tab.settle();
  assert.equal(tab.above, 0, 'the nav gone with its entry');
  await press(tab);
  dialogOver(tab, 1, 'the press after the nav');
  await page.unload();

  // One whose entry waits for a Back on its way, and the nav opens over it meanwhile: it waits for the next press.
  reset();
  tab = tabHistory({ slow: 3 });
  page = await openPage(tab);
  tab.pushState(historyEntryState(tab.state, 'guardLayer', historyEntryMark('layer')), '');
  assert.equal(historyEntryBack(), true);
  window.dispatchEvent(new window.Event('pointerup'));
  page.vm.dialogs = [{ name: 'two', props: {} }];
  await task();
  modalStack.navOpen = true;
  try {
    await tab.settle();
    assert.equal(tab.above, 0, 'the Back landed, and nothing was pushed under the nav');
  } finally {
    modalStack.navOpen = false;
  }
  await press(tab);
  dialogOver(tab, 1, 'the press after the nav');
  heldPage(tab, 'a covered dialog');
  await page.unload();
});

test('a dialog takes an entry back only where it is: in history now, at its address, with none of its own', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const dialog = dialogHistoryModule.dialogHistory({ narrow: () => true });
  const here = { href: tab.url, position: NaN, depth: 0, top: '' };
  const m = historyEntryMark('dialog');

  assert.equal(dialog.takeBack(m, here), false, 'not in history');
  assert.equal(dialog.owns(m), false);
  tab.pushState(historyEntryState(tab.state, DIALOG_HISTORY_KEY, [m]), '');
  assert.equal(dialog.takeBack(m, { ...here, href: `${ tab.url }#elsewhere` }), false, 'another address');
  assert.equal(dialog.takeBack(m, here), true, 'there, here');
  assert.equal(dialog.owns(m), true);
  assert.equal(dialog.takeBack(historyEntryMark('dialog'), here), false, 'it has one already');
  dialog.close();
  await page.unload();
});

test('the nav waiting for a Back on its way opens nothing if the person\'s own Back comes first: it answered the ☰', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const { drawerHistory, DRAWER_HISTORY_KEY } = drawerHistoryModule;
  let open = false;
  const drawer = drawerHistory({
    shut: () => {
      open = false;
    },
  });
  const onPop = () => drawer.onPop();

  window.addEventListener('popstate', onPop);
  try {
    tab.pushState(historyEntryState(tab.state, 'devTestLayer', historyEntryMark('a')), '');
    tab.pushState(historyEntryState(tab.state, 'devTestLayer', historyEntryMark('b')), '');
    // A layer's Back on its way (closed just before ☰), then the person's own.
    assert.equal(historyEntryBack(), true);
    drawer.open(() => {
      open = true;
    });
    assert.equal(drawer.opening, true);
    assert.equal(open, false, 'not drawn before its entry is in');
    tab.gesture();
    await tab.settle();
    await task();
    heldPage(tab, 'a Back of the person\'s as the nav waited');
    assert.equal(open, false, 'nothing opened');
    assert.notEqual(historyEntryTop(tab.state), DRAWER_HISTORY_KEY, 'and no entry for it');
    assert.equal(tab.above, 0);
    assert.equal(drawer.opening, false);

    // Its own Back landing alone: the nav opens on its entry.
    tab.pushState(historyEntryState(tab.state, 'devTestLayer', historyEntryMark('c')), '');
    assert.equal(historyEntryBack(), true);
    drawer.open(() => {
      open = true;
    });
    await tab.settle();
    await task();
    assert.equal(open, true);
    assert.equal(historyEntryTop(tab.state), DRAWER_HISTORY_KEY);
    assert.equal(tab.above, 1);
  } finally {
    window.removeEventListener('popstate', onPop);
    drawer.off();
  }
  await page.unload();
});

test('a phone\'s open nav is drawn over every dialog up: the shell lifted, the dialogs under it inert, Escape the nav\'s, and one opened from the nav closes it', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const Shell = sfc('ui/layout/AppShell.vue', (name) => ({
    pageKeysScroller:   () => null,
    pageKeysTop:        () => 0,
    adoptNativeTitles:  () => () => undefined,
    calmAppTooltips:    () => undefined,
    NarrowMixin,
    openLayer:          layers.openLayer,
    modalStack:         modalStackModule.modalStack,
  }[name]) ?? assert.fail(`AppShell imports ${ name }, which this test does not hand in`));
  const { modalStack } = modalStackModule;
  const nav = Vue.reactive({ open: false });
  const el = document.createElement('div');

  document.body.appendChild(el);
  const app = createApp({
    render: () => h(Shell, { drawerOpen: nav.open, onCloseDrawer: () => { nav.open = false; } }, {
      header: () => h('span', 'Workbench'),
      nav:    () => h('button', { class: 'nav-row' }, 'Workspaces'),
      default: () => h('p', 'My Work'),
    }),
  });

  app.mount(el);
  const root = el.querySelector('.ui-shell');
  const inert = (name) => page.panel(name).hasAttribute('inert');
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  try {
    await page.open('one');
    page.panel('one').querySelector('.dev-modal__panel').focus();
    assert.equal(root.classList.contains('ui-shell--lifted'), false);
    nav.open = true;
    await tick();
    assert.equal(root.classList.contains('ui-shell--lifted'), true, 'the shell over the dialogs');
    assert.equal(modalStack.navOpen, true);
    assert.equal(inert('one'), true, 'the dialog under it is inert');
    assert.equal(el.querySelector('main').hasAttribute('inert'), true, 'and so is the page');
    el.querySelector('.nav-row').focus();
    // Tab moves through the page, not kept inside the dialog the nav covers.
    const tab1 = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });

    window.dispatchEvent(tab1);
    assert.equal(tab1.defaultPrevented, false, 'Tab is the page\'s while the nav is open');

    // Escape is the nav's first, then the dialog's under it.
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await tick();
    assert.equal(nav.open, false, 'Escape closes the nav');
    assert.deepEqual(page.up(), ['one'], 'and not the dialog under it');
    assert.equal(modalStack.navOpen, false);
    assert.equal(inert('one'), false, 'live again');
    assert.equal(document.activeElement, page.panel('one').querySelector('.dev-modal__panel'), 'its focus back');
    assert.equal(root.classList.contains('ui-shell--lifted'), true, 'still over it while the nav slides away');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(root.classList.contains('ui-shell--lifted'), false);

    // One opened from the nav closes it, and is live with the focus in it. One that closes under the nav leaves it open.
    await page.open('two');
    nav.open = true;
    await tick();
    page.take('two');
    await tab.settle();
    assert.equal(nav.open, true, 'one that closes under it leaves it open');
    el.querySelector('.nav-row').focus();
    await page.open('three');
    assert.equal(nav.open, false, 'nothing of the nav is left under it');
    assert.equal(inert('three'), false, 'live at once');
    assert.ok(page.panel('three').contains(document.activeElement));
    page.take('three');
    await tab.settle();
    assert.equal(nav.open, false, 'and closing it lands on the page');
    await new Promise((resolve) => setTimeout(resolve, 300));

    // At a desktop's width the nav is a column, never over a dialog.
    screen.narrow = false;
    nav.open = true;
    await tick();
    assert.equal(root.classList.contains('ui-shell--lifted'), false);
    assert.equal(modalStack.navOpen, false);
    assert.equal(inert('one'), false);
    nav.open = false;
    await tick();

    // The shell going with the nav open leaves nothing covered.
    screen.narrow = true;
    nav.open = true;
    await tick();
    assert.equal(inert('one'), true);
    app.unmount();
    await tick();
    assert.equal(modalStack.navOpen, false, 'nothing left covered once the shell goes');
    assert.equal(inert('one'), false);
  } finally {
    app.unmount();
    el.remove();
    screen.narrow = true;
  }
  // Lifted over the dialogs (the modal band) and under the toasts, on a phone only.
  const shellSource = source('ui/layout/AppShell.vue');
  const phone = shellSource.slice(shellSource.indexOf('@media (max-width: 760px)'));

  assert.match(phone, /\.ui-shell--lifted \{\n {4}z-index: calc\(var\(--dev-z-modal, 1200\) \+ 50\);\n {2}\}/);
  assert.match(source('design/tokens.css'), /--dev-z-modal:\s+1200;[\s\S]*--dev-z-toast:\s+2500;/);
  await page.unload();
});

test('a dialog opened from a phone\'s nav: the nav goes with its entry, and Back or × lands on the page, not in the nav', async() => {
  const { drawerHistory } = drawerHistoryModule;
  const Shell = sfc('ui/layout/AppShell.vue', (name) => ({
    pageKeysScroller: () => null, pageKeysTop: () => 0, adoptNativeTitles: () => () => undefined, calmAppTooltips: () => undefined, NarrowMixin, openLayer: layers.openLayer, modalStack: modalStackModule.modalStack,
  }[name]) ?? assert.fail(`AppShell imports ${ name }, which this test does not hand in`));
  const shell = sfc('pages/DevShell.vue', (name) => ({ dismissLayers: layers.dismissLayers }[name] || (() => undefined)), { template: false });

  // `slow`: the Back that takes the nav's entry lands after the dialog's own wait is over (a busy phone).
  for (const slow of [0, 3]) {
    for (const out of ['back', 'button']) {
      reset();
      const what = `${ out }, slow ${ slow }`;
      const tab = tabHistory({ slow });
      const page = await openPage(tab);
      const el = document.createElement('div');
      const app = createApp({
        data:    () => ({ drawer: false }),
        watch:   { drawer: shell.watch.drawer },
        methods: { drawerMoved: shell.methods.drawerMoved, openDrawer: shell.methods.openDrawer, menuShown: () => undefined },
        render() {
          return h(Shell, { drawerOpen: this.drawer, onCloseDrawer: () => { this.drawer = false; } }, { nav: () => h('button', 'Add a machine') });
        },
      });

      document.body.appendChild(el);
      const vm = app.mount(el);

      vm.drawerEntry = drawerHistory({ shut: () => { vm.drawer = false; } });
      window.addEventListener('popstate', vm.drawerEntry.onPop);
      try {
        vm.openDrawer();
        await tab.settle();
        assert.equal(vm.drawer, true);
        assert.equal(tab.above, 1, 'the nav, on its entry');

        await page.open('sheet');
        await tab.settle();
        assert.equal(vm.drawer, false, `${ what }: the nav went as the sheet came`);
        assert.deepEqual(page.up(), ['sheet']);
        dialogOver(tab, 1, `${ what }: the sheet's entry, and none of the nav's under it`);

        if (out === 'back') {
          tab.gesture();
        } else {
          page.panel('sheet').querySelector('[data-testid="sheet-close"]').click();
        }
        await tab.settle();
        await tab.settle();
        assert.deepEqual(page.up(), [], what);
        assert.equal(vm.drawer, false, `${ what }: on the page, not in the nav`);
        assert.equal(tab.above, 0, `${ what }: on the page's own entry`);
        heldPage(tab, what);
      } finally {
        window.removeEventListener('popstate', vm.drawerEntry.onPop);
        vm.drawerEntry.off();
        app.unmount();
        el.remove();
      }
      await page.unload();
    }
  }
});

test('a phone\'s closed nav is out of reach, and what had the focus in it gives it to ☰: closed by itself, or by a dialog opened from it', async() => {
  const Shell = sfc('ui/layout/AppShell.vue', (name) => ({
    pageKeysScroller: () => null, pageKeysTop: () => 0, adoptNativeTitles: () => () => undefined, calmAppTooltips: () => undefined, NarrowMixin, openLayer: layers.openLayer, modalStack: modalStackModule.modalStack,
  }[name]) ?? assert.fail(`AppShell imports ${ name }, which this test does not hand in`));

  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const at = Vue.reactive({ open: false, list: false });
  const el = document.createElement('div');
  const app = createApp({
    render: () => [
      h(Shell, { drawerOpen: at.open, onCloseDrawer: () => { at.open = false; at.list = false; } }, {
        'mobile-toggle': () => h('button', { class: 'toggle' }), header: () => h('button', { class: 'bell' }), nav: () => h('button', { class: 'row' }),
      }),
      // A list opened from a row, over the nav and not in it, as a popover is.
      at.list ? h('button', { class: 'of-the-list' }) : null,
    ],
  });
  const one = (name) => el.querySelector(`.${ name }`);
  const focused = () => document.activeElement?.className;
  const inert = () => el.querySelector('aside').hasAttribute('inert');
  const opened = async(from) => {
    at.open = true;
    at.list = from === 'of-the-list';
    await Vue.nextTick();
    assert.equal(inert(), false, 'open, its rows are live');
    one(from).focus();
  };

  document.body.appendChild(el);
  app.mount(el);
  try {
    assert.equal(inert(), true, 'closed, Tab goes past its rows');

    await opened('row');
    at.open = false;
    await Vue.nextTick();
    assert.deepEqual([focused(), inert()], ['toggle', true], 'closed with the focus on a row');

    await opened('bell');
    at.open = false;
    await Vue.nextTick();
    assert.equal(focused(), 'bell', 'a focus that is not in the nav stays where it is');

    for (const from of ['row', 'of-the-list']) {
      await opened(from);
      await page.open('sheet');
      await tab.settle();
      assert.equal(inert(), true, `${ from }: the nav went as the sheet came`);
      assert.ok(page.panel('sheet').contains(document.activeElement));
      page.panel('sheet').querySelector('[data-testid="sheet-close"]').click();
      await tab.settle();
      await tab.settle();
      assert.deepEqual(page.up(), []);
      assert.equal(focused(), 'toggle', `${ from }: the sheet closed`);
    }

    screen.narrow = false;
    await Vue.nextTick();
    assert.equal(inert(), false, 'at a desktop\'s width the nav is a column, always live');
  } finally {
    screen.narrow = true;
    app.unmount();
    el.remove();
  }
  await page.unload();
});

test('what waits for the closed dialogs\' entries runs once every one of them has been taken, not after the first', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);

  await page.open('one');
  await page.open('two');
  const backs = tab.calls.back;

  page.vm.dialogs = [];
  await Vue.nextTick();
  let seen = -1;

  dialogHistoryModule.dialogHistoryWhenLeft(() => {
    seen = tab.calls.back - backs;
  });
  assert.equal(seen, -1, 'not while they are leaving');
  await tab.settle();
  assert.equal(seen, 1, 'once the last has gone back through its entry');
  heldPage(tab, 'both taken away');
  let now = false;

  dialogHistoryModule.dialogHistoryWhenLeft(() => {
    now = true;
  });
  assert.equal(now, true, 'none leaving: at once');
  await page.unload();
});

test('historyEntryForward: onto the entry after this one only where it is this page, counted as a layer\'s own, and waited for', async() => {
  reset();
  const tab = tabHistory();
  const page = await openPage(tab);
  const { historyEntryForward, historyEntryPopWasOurs, historyEntryWhenStill } = historyEntry;
  const ours = [];
  const hear = () => ours.push(historyEntryPopWasOurs());

  window.addEventListener('popstate', hear);
  try {
    await page.open('one');
    tab.gesture();
    await tab.settle();
    assert.deepEqual(ours, [false], 'the back gesture is not a layer\'s own');
    await page.open('one');
    assert.equal(historyEntryBack(), true);
    await tab.settle();
    assert.deepEqual(page.up(), []);
    Object.defineProperty(window, 'navigation', {
      configurable: true,
      value:        { currentEntry: { index: 1, url: PAGE }, entries: () => [{ url: 'https://rancher.test/dashboard/auth/login' }, { url: PAGE }, { url: 'https://elsewhere.test/', sameDocument: false }] },
    });
    assert.equal(historyEntryForward(), false, 'the next entry is another page');
    assert.equal(tab.calls.forwards, 0);
    window.navigation.entries = () => [{ url: 'x' }, { url: PAGE }, { url: PAGE, sameDocument: true }];
    let ran = false;

    assert.equal(historyEntryForward(), true);
    delete window.navigation;
    assert.equal(historyEntryWhenStill(() => {
      ran = true;
    }), false, 'a push waits for a Forward on its way');
    await tab.settle();
    assert.equal(ran, true);
    // Back, Forward onto the dialog's entry, and the step off it (no dialog owns it): each a layer's own.
    assert.deepEqual(ours, [false, true, true, true]);
    assert.equal(tab.above, 0);

    // A Back of ours that lands with a Forward still on its way: what waits, waits for both; a Forward the browser
    // drops, no longer than a Back would be waited for.
    await page.open('one');
    tab.dropsForward = true;
    assert.equal(historyEntryBack(), true);
    assert.equal(historyEntryForward(), true);
    ran = false;
    assert.equal(historyEntryWhenStill(() => {
      ran = true;
    }), false);
    await tab.settle();
    assert.equal(tab.above, 0, 'the Back landed');
    assert.equal(ran, false, 'the Forward is still on its way');
    await new Promise((resolve) => setTimeout(resolve, HISTORY_ENTRY_BACK_MS + 100));
    assert.equal(ran, true, 'a Forward that never lands holds a push no longer');
    tab.dropsForward = false;
  } finally {
    window.removeEventListener('popstate', hear);
    delete window.navigation;
  }
  await page.unload();
});

test('in a workspace over the page: an ask opened in answer to Back takes the entry it left by a Forward, Back on it is Keep editing, and Discard takes one Back', async() => {
  reset();
  const tab = tabHistory();
  const was = Object.getOwnPropertyDescriptor(window, 'history');
  const events = [];
  let onEscape = () => undefined;
  const ws = sfc('components/WorkspaceModal.vue', (name, from) => {
    if (from === 'vue') {
      return Vue[name];
    }
    if (from.endsWith('history-entry.mjs')) {
      return historyEntry[name];
    }

    return name === 'modalStack' ? { inPage: 0, pages: 1, dialogs: 1 } : () => undefined;
  }, { template: false });
  const watcher = ws.watch['modalStack.inPage'];
  const self = {
    token: 'ws-test', layers: 0, closingByBack: 0, consuming: 0, sharing: 0, entry: true, popped: false, routed: false, $emit: (_, why) => events.push(why),
  };
  const pop = () => ws.methods.onPop.call(self);
  const key = (e) => e.key === 'Escape' && onEscape();
  /** A layer opening or closing: the watcher runs after the render that did it. */
  const layers = (now, then) => queueMicrotask(() => watcher.call(self, now, then));

  globalThis.history = tab;
  Object.defineProperty(window, 'history', { configurable: true, get: () => tab });
  window.addEventListener('popstate', pop);
  window.addEventListener('keydown', key);
  try {
    tab.pushState({ ...historyEntryState(tab.state, 'workspaceModal', 'ws-test'), workspaceLayer: 0 }, '');
    layers(1, 0);
    await tab.settle();
    assert.equal(tab.above, 2, 'the workspace\'s entry, and the sheet\'s inside it');
    const pushes = tab.calls.pushes;

    // Back reaches the sheet as Escape; something is typed, so it stays and asks.
    onEscape = () => layers(2, 1);
    tab.gesture();
    await tab.settle();
    heldPage(tab, 'Back on the sheet');
    assert.equal(tab.calls.pushes, pushes, 'nothing pushed after the browser\'s Back');
    assert.equal(tab.calls.forwards, 1);
    assert.equal(tab.above, 2, 'the ask on the entry the Back left');
    assert.equal(tab.state.workspaceLayer, 1);
    assert.deepEqual([self.layers, self.closingByBack, self.sharing], [1, 0, 1], 'the ask is not a layer of its own');
    // Back with the ask up: the ask goes (Keep editing), and the sheet takes the entry back the same way.
    onEscape = () => layers(1, 2);
    tab.gesture();
    await tab.settle();
    heldPage(tab, 'Back on the ask');
    assert.equal(tab.above, 2, 'the sheet on its entry again');
    assert.equal(tab.calls.forwards, 2);
    assert.equal(tab.state.workspaceLayer, 1);
    assert.deepEqual(events, [], 'the workspace stays');
    assert.deepEqual([self.layers, self.closingByBack, self.consuming, self.sharing], [1, 0, 0, 0]);

    // Back again asks again, rather than closing the workspace and what is typed in it; then Discard: the ask and the
    // sheet go together over one entry, which takes one Back.
    onEscape = () => layers(2, 1);
    tab.gesture();
    await tab.settle();
    heldPage(tab, 'a third Back');
    assert.deepEqual(events, []);
    assert.equal(tab.above, 2);
    assert.equal(tab.calls.pushes, pushes, 'never a push after the browser\'s Back');
    const backs = tab.calls.back;

    const forwards = tab.calls.forwards;

    layers(0, 2);
    await tab.settle();
    heldPage(tab, 'Discard');
    assert.equal(tab.calls.forwards, forwards, 'Discard goes no Forward: the entry was never left');
    assert.equal(tab.calls.back, backs + 1, 'one Back for the one entry');
    assert.equal(tab.above, 1);
    assert.deepEqual(events, [], 'not a second Back, which would have closed the workspace');
    assert.deepEqual([self.layers, self.closingByBack, self.sharing], [0, 0, 0]);

    // Over a layer with an entry of its own (the pull request): Discard takes the sheet's entry alone, and the layer
    // under it keeps its own.
    /** One ask for the Escapes of one Back, however many it sends; the rest go to the layer already asking. */
    const asksOnce = (now, then) => {
      let asked = false;

      return () => {
        if (!asked) {
          asked = true;
          layers(now, then);
        }
      };
    };

    layers(1, 0);
    await tab.settle();
    layers(2, 1);
    await tab.settle();
    assert.equal(tab.above, 3);
    onEscape = asksOnce(3, 2);
    tab.gesture();
    await tab.settle();
    assert.equal(tab.above, 3, 'the ask on the sheet\'s entry');
    assert.deepEqual([self.layers, self.sharing], [2, 1]);
    onEscape = asksOnce(1, 3);
    const before = tab.calls.back;

    layers(1, 3);
    await tab.settle();
    heldPage(tab, 'Discard over the pull request');
    assert.equal(tab.calls.back, before + 1, 'one Back, for the sheet\'s entry');
    assert.equal(tab.above, 2, 'the pull request\'s entry stays');
    assert.deepEqual([self.layers, self.sharing, self.consuming], [1, 0, 0]);
    onEscape = asksOnce(0, 1);
    tab.gesture();
    await tab.settle();
    assert.equal(tab.above, 1, 'Back closes the pull request, on the workspace\'s entry');
    assert.deepEqual(events, []);
    assert.deepEqual([self.layers, self.closingByBack], [0, 0]);

    // A layer counted with no entry of its own (a workspace opened at its pull request has the two on one entry): a
    // Back sends two Escapes, and the second, which went to the sheet that asked, closes nothing later.
    self.layers = 1;
    layers(2, 1);
    await tab.settle();
    assert.equal(tab.state.workspaceLayer, 2);
    onEscape = asksOnce(3, 2);
    tab.gesture();
    await tab.settle();
    heldPage(tab, 'Back over a layer with no entry');
    assert.deepEqual([self.layers, self.closingByBack, self.sharing], [2, 0, 1]);
    assert.equal(tab.above, 2);
    onEscape = asksOnce(2, 3);
    tab.gesture();
    await tab.settle();
    assert.deepEqual([self.layers, self.closingByBack, self.sharing], [2, 0, 0], 'Keep editing');
    assert.equal(tab.above, 2);
    onEscape = asksOnce(3, 2);
    tab.gesture();
    await tab.settle();
    const last = tab.calls.back;

    layers(1, 3);
    await tab.settle();
    heldPage(tab, 'Discard over a layer with no entry');
    assert.equal(tab.calls.back, last + 1, 'one Back');
    assert.equal(tab.above, 1);
    assert.deepEqual(events, []);
  } finally {
    window.removeEventListener('popstate', pop);
    window.removeEventListener('keydown', key);
    if (was) {
      Object.defineProperty(window, 'history', was);
    } else {
      delete window.history;
    }
  }
});

test('ConnectSheet asks before Back or Escape lose what is typed or being checked, ☰ leaves it up and never asks; ×, Not now and the veil close as they did', async() => {
  const sheet = sfc('components/connect/ConnectSheet.vue', () => () => undefined, { template: false });
  const asked = [];
  let answer = true;
  let closed = 0;
  const self = (over = {}) => ({
    typed:       true,
    checking:    false,
    asking:      null,
    askQuestion: (q) => {
      asked.push(q);

      return Promise.resolve(answer);
    },
    notNow: () => {
      closed += 1;
    },
    ...over,
  });
  const close = (why, over) => sheet.methods.onClose.call(self(over), why);

  await close('back');
  assert.deepEqual(asked, [{
    title: 'Discard what you typed?', message: 'It is not saved yet.', confirmLabel: 'Discard', danger: true, closeLabel: 'Keep editing',
  }]);
  assert.equal(closed, 1, 'Discard: closed, as Not now');
  answer = false;
  await close('escape');
  assert.equal(asked.length, 2);
  assert.equal(closed, 1, 'Keep editing: still up');
  await close('back', { typed: false, checking: true });
  assert.equal(asked.length, 3, 'a check running');
  assert.equal(closed, 1);
  for (const why of ['button', 'veil', 'route']) {
    await close(why);
  }
  assert.equal(asked.length, 3, '× and the rest: no ask');
  assert.equal(closed, 4);
  await close('back', { typed: false });
  assert.equal(asked.length, 3, 'nothing typed: no ask');
  assert.equal(closed, 5);
  await close('escape', { asking: { question: {} } });
  assert.equal(asked.length, 3, 'one ask at a time');
  assert.equal(closed, 5);
  await close('menu');
  await close('menu', { typed: false, checking: true });
  assert.equal(asked.length, 3, '☰ never asks');
  assert.equal(closed, 5, '☰ leaves it up, typing and all');
  await close('menu', { typed: false });
  assert.equal(closed, 6, 'nothing typed: ☰ closes it, as Not now');

  // ArtifactViewer: the same ask, and ☰ leaves changes up under the nav.
  const viewer = sfc('components/pr/ArtifactViewer.vue', () => () => undefined, { template: false });
  const emitted = [];
  const viewerSelf = (over = {}) => ({
    dirty:      true,
    baseName:   'notes.md',
    askDiscard: viewer.methods.askDiscard,
    askQuestion: (q) => {
      asked.push(q);

      return Promise.resolve(answer);
    },
    $emit: (event) => emitted.push(event),
    ...over,
  });

  await viewer.methods.close.call(viewerSelf(), 'menu');
  assert.deepEqual(emitted, [], '☰ leaves its changes up');
  assert.equal(asked.length, 3, 'and asks nothing');
  answer = true;
  await viewer.methods.close.call(viewerSelf(), 'back');
  assert.deepEqual(asked[3], {
    title: 'Discard your changes to notes.md?', message: 'It is not saved yet.', confirmLabel: 'Discard', danger: true, closeLabel: 'Keep editing',
  });
  assert.deepEqual(emitted, ['close']);
  await viewer.methods.close.call(viewerSelf({ dirty: false }), 'menu');
  assert.deepEqual(emitted, ['close', 'close'], 'no changes: ☰ closes it');

  const text = source('components/connect/ConnectSheet.vue');

  assert.match(text, /mixins: \[NarrowMixin, ask\],/);
  assert.match(text, /<UiDialog\n\s+v-if="asking"\n\s+v-bind="asking\.question"\n\s+@confirm="asking\.answer\(true, \$event\)"\n\s+@cancel="asking\.answer\(false\)"\n\s+\/>\n {2}<\/UiModal>/);
  assert.match(text, /:dismissible="!typed && !checking"/, 'the veil still does nothing while typed');
  // A danger confirm is outlined in the error color, as the library's danger button is, focused as well: RcButton's
  // primary :focus rule outranks a plain class rule.
  const dialog = source('components/DevDialog.vue');

  assert.match(dialog, /\.dev-dialog__ok--danger\.rc-button,\n\.dev-dialog__ok--danger\.rc-button:hover,\n\.dev-dialog__ok--danger\.rc-button:focus,\n\.dev-dialog__ok--danger\.rc-button\.focused,\n\.dev-dialog__ok--danger\.rc-button\._hover \{\n {2}background: transparent;\n {2}border: {5}solid 1px var\(--status-error, var\(--error\)\);\n {2}color: {6}var\(--status-error, var\(--error\)\);\n\}/);
  assert.match(dialog, /\.dev-dialog__ok--danger\.rc-button:hover,\n\.dev-dialog__ok--danger\.rc-button:focus,\n\.dev-dialog__ok--danger\.rc-button\.focused,\n\.dev-dialog__ok--danger\.rc-button\._hover \{\n {2}background: color-mix\(in srgb, var\(--status-error, var\(--error\)\) 10%, transparent\);\n\}/);
  assert.doesNotMatch(dialog, /--error-text|filter: brightness/, 'never filled');
});

test('ConnectSheet drawn again on the next page (☰, then a page) has what was typed, once, and only while its ask is open', async() => {
  const asking = { open: true, seq: 7 };
  const sheet = sfc('components/connect/ConnectSheet.vue', (name) => (name === 'askState' ? asking : () => undefined), { template: false });
  const drawn = () => {
    const vm = { ...sheet.data.call({}) };

    sheet.created.call(vm);

    return vm;
  };
  const typedIn = (vm) => {
    vm.values = { GITHUB_TOKEN: 'ghp_example' };
    vm.step = 1;
    vm.fileName = 'example.ovpn';
    vm.checking = true;

    return vm;
  };

  const first = typedIn(drawn());

  sheet.beforeUnmount.call(first);
  assert.deepEqual(first.values, {}, 'the sheet that went holds nothing');
  const next = drawn();

  assert.deepEqual(next.values, { GITHUB_TOKEN: 'ghp_example' }, 'the next page\'s sheet has the typing');
  assert.equal(next.step, 1);
  assert.equal(next.fileName, 'example.ovpn');
  assert.equal(next.checking, false, 'a check running is not carried');
  assert.deepEqual(drawn().values, {}, 'taken once');

  // Closed (Not now, saved), its ask closed, or another ask's: nothing carried.
  const closedOne = typedIn(drawn());

  closedOne.closed = true;
  sheet.beforeUnmount.call(closedOne);
  assert.deepEqual(drawn().values, {}, 'a sheet that closed');
  const askClosed = typedIn(drawn());

  asking.open = false;
  sheet.beforeUnmount.call(askClosed);
  asking.open = true;
  assert.deepEqual(drawn().values, {}, 'its ask closed');
  sheet.beforeUnmount.call(typedIn(drawn()));
  asking.seq = 8;
  assert.deepEqual(drawn().values, {}, 'another ask');

  // Not drawn again in the same render (Workbench left): dropped.
  sheet.beforeUnmount.call(typedIn(drawn()));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(drawn().values, {}, 'not taken by the next task');

  const text = source('components/connect/ConnectSheet.vue');

  assert.match(text, /const REDRAWN_KEEPS = \['step', 'githubCheck', 'values', 'outcome', 'hint', 'carried', 'profile', 'fileName', 'signin', 'author', 'attribution', 'aws', 'awsNetwork', 'awsReuse'\];/);
  // Why it is drawn again: the shell's blank template keys its router-view by path.
  const blank = fs.readFileSync(path.join(PKG, '../../node_modules/@rancher/shell/components/templates/blank.vue'), 'utf8');

  assert.match(blank, /<router-view :key="\$route\.path" \/>/);
});

test('DevModal sends every way out of its own through history, and the layers with an entry of their own opt out', () => {
  const modal = source('components/DevModal.vue');

  // The only close it emits directly is the one history said (`shut`), the one it cannot take back through an entry,
  // and ☰'s, which its host answers before any entry is gone.
  assert.deepEqual([...modal.matchAll(/\$emit\('close'/g)].length, 2);
  assert.match(modal, /shut:\s+\(why\) => this\.\$emit\('close', why\)/);
  assert.match(modal, /if \(why === 'menu' \|\| !this\.backEntry\?\.leave\(why\)\) \{\s+this\.\$emit\('close', why\);/);
  for (const why of ['escape', 'veil']) {
    assert.match(modal, new RegExp(`this\\.requestClose\\('${ why }'\\)`));
  }
  for (const why of ['back', 'button']) {
    assert.match(modal, new RegExp(`@click="requestClose\\('${ why }'\\)"`));
  }
  assert.match(modal, /this\.historyEntry && this\.closable && !this\.inPage && isNarrow\(\)/);
  for (const file of ['components/ConversationModal.vue', 'components/GlobalConversations.vue', 'components/WorkspaceModal.vue']) {
    const text = source(file);
    const at = text.indexOf('<UiModal\n');
    // Its opening tag: from `<UiModal` to the line that closes it.
    const tag = at < 0 ? '' : text.slice(at, text.indexOf('\n  >', at));

    assert.ok(tag.split('\n').some((line) => line.trim() === ':history-entry="false"'), `${ file } keeps its own entry`);
  }
  const shell = source('pages/DevShell.vue');

  assert.match(shell, /import \{ dialogHistoryStart \} from '\.\.\/dialog-history\.mjs';/);
  assert.match(shell, /dialogHistoryStart\(this\.\$router\);/);
  // ☰ closes the dialogs before it opens the drawer (closeDialogs, through the library as UiModal is).
  assert.match(shell, /UiToast,\n\s+closeDialogs, dismissLayers,\n\} from '\.\.\/ui';/);
  assert.match(source('ui/base/index.ts'), /export \{ closeDialogs \} from '\.\.\/\.\.\/components\/dialog-stack\.mjs';\nexport \{ dismissLayers \} from '\.\.\/\.\.\/components\/layers';/);
  assert.match(source('components/DevModal.vue'), /import \{ shown \} from '\.\/dialog-stack\.mjs';/);
});
