// Every dialog on a phone (UiModal, components/DevModal.vue) keeps an entry in history while it is up, so Android's
// back gesture closes the top dialog and stays on the page, as the platform's own dialogs do (dialog-history.mjs).
//
// Before, a dialog had no entry, so Back left the page from under it: from Workbench's first entry onto the page under
// it, the Rancher login page a GitHub sign-in leaves there. These mount the real DevModal, compiled from its .vue file,
// over a browser's history: pushState at once, every Back a task of its own from wherever the one before landed, and
// vue-router's navigations in the microtasks and tasks after a press, as a page's are.
import { test } from 'node:test';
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
const modalStackModule = await import('../components/modal-stack.ts');
const dialogHistoryModule = await import('../dialog-history.mjs');
const { DIALOG_HISTORY_KEY, dialogHistoryMarks, dialogHistoryStart } = dialogHistoryModule;
const { HISTORY_ENTRY_BACK_MS, historyEntryBack, historyEntryDepth, historyEntryMark, historyEntryState, historyEntryTop } = historyEntry;

const task = () => new Promise((resolve) => setTimeout(resolve, 0));
const PAGE = 'https://rancher.test/dashboard/dev/c/_/my-work';

/** The phone's width, and whether the last press gave the page its activation, as the test sets them. */
const screen = { narrow: true, active: true };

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
  const calls = { back: 0, gestures: 0, pushes: 0, replaces: 0 };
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
    /** The browser's own Forward. */
    forward() {
      traverse(1);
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

/** A .vue file as the page builds it: its script, its imports handed in by `provide`, and its compiled template. */
function sfc(rel, provide) {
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
  // eslint-disable-next-line no-new-func
  const mod = new Function(...names, `${ script }\nreturn { default: __default };`)(...values);
  const { code, errors } = compileTemplate({
    source: descriptor.template.content, filename: path.basename(rel), id: rel, compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, [], `${ rel } compiles`);
  // eslint-disable-next-line no-new-func
  mod.default.render = new Function('Vue', code)(Vue);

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
    modalStack:       modalStackModule.modalStack,
    isNarrow:         () => screen.narrow,
    visibleInsets:    viewportInsets.visibleInsets,
    dialogHistory:    dialogHistoryModule.dialogHistory,
  }[name]) ?? assert.fail(`DevModal imports ${ name } from ${ from }, which this test does not hand in`));
}

/**
 * A page with dialogs on it, over `tab`: `dialogs` are the ones up, by name, each with the props it is given. A host's
 * close takes the dialog away unless `keep` says to keep it up; `closes` is every close it heard, with why.
 */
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
    data: () => ({ dialogs: [], keep: false }),
    methods: {
      shut(name, why) {
        closes.push(`${ name }:${ why }`);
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

  return {
    vm,
    router: fake,
    closes,
    /** Open a dialog, as a press does. */
    async open(name, props = {}) {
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
  tab.gesture();
  await tab.settle();
  assert.deepEqual(page.up(), ['one']);
  assert.equal(tab.above, 0);
  await press(tab);
  dialogOver(tab, 1, 'now the top one, at the next press');
  await page.unload();
});

test('a dialog opened while a Back is on its way pushes its entry once it lands, and stays up', async() => {
  reset();
  // A Back that takes a few tasks to land: the dialog's own wait for the render is over before it has.
  const tab = tabHistory({ slow: 3 });
  const page = await openPage(tab);

  // Another layer's entry, closed in the same tick the dialog opens (the drawer, as a tap in it opens a dialog).
  tab.pushState(historyEntryState(tab.state, 'devDrawer', historyEntryMark('drawer')), '');
  historyEntryBack();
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

test('DevModal sends every way out of its own through history, and the layers with an entry of their own opt out', () => {
  const modal = source('components/DevModal.vue');

  // The only close it emits directly is the one history said (`shut`) and the one it cannot take back through an entry.
  assert.deepEqual([...modal.matchAll(/\$emit\('close'/g)].length, 2);
  assert.match(modal, /shut:\s+\(why\) => this\.\$emit\('close', why\)/);
  assert.match(modal, /if \(!this\.backEntry\?\.leave\(why\)\) \{\s+this\.\$emit\('close', why\);/);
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
});
