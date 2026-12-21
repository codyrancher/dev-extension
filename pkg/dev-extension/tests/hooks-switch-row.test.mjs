// Hooks are switched next to Live, and the bar has no hooks pill (the person, 2026-12-20: "Hooks should be togglable
// next to live. We don't need that button in the header of pages"). The Workbench menu has a Hooks switch under Live,
// for everyone, and a phone's drawer draws the same row in the same place. What the pill said beyond on and off is said
// with the switch: why it cannot be switched, a load that hung or a page a hook draws, under its label and read with it
// (its description); then the hooks failing, which open Tools at Hooks. A failure or a hang not seen yet pulses the
// menu button until the menu is opened. The model is hooksSwitchView's, the row is HooksSwitchRow mounted from its .vue
// file with the real UiSwitch in it, and DevShell's wiring is its own code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse, compileScript } from '@vue/compiler-sfc';

import { primitive as uiPrimitive } from './ui-cascade.mjs';

import { hooksSwitchView } from '../hooks/ui-state.mjs';
import { workbenchMenuLabel } from '../whats-new.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const require = createRequire(import.meta.url);
const ts = require('typescript');

const pageHook = { id: 'my-work', kind: 'page', title: 'My Work', path: 'my-work', enabled: true, replaces: true };
const navHook = { id: 'my-nav', kind: 'nav', title: 'My nav', enabled: true };
const on = (more = {}) => ({ hooks: [pageHook, navHook], tabState: 'on', clusterEnabled: true, statuses: {}, ...more });

/* ── The model ────────────────────────────────────────────────────────────────────────────────────────────────── */

test('the switch is there when there is something to switch: hooks, or hooks off in this tab', () => {
  assert.equal(hooksSwitchView({ hooks: [], tabState: 'on', clusterEnabled: true }), null, 'no hooks and on: nothing to switch');
  assert.deepEqual(hooksSwitchView({ hooks: [], tabState: 'off', tabSource: 'api', clusterEnabled: true }), {
    on: false, disabled: false, note: null, failing: null, pulse: false, why: '',
  }, 'off in this tab with none: it can be turned back on');
  assert.deepEqual(hooksSwitchView(on()), {
    on: true, disabled: false, note: null, failing: null, pulse: false, why: '',
  }, 'on, and nothing to say');
  assert.deepEqual(hooksSwitchView(on({ tabState: 'off', tabSource: 'query' })), {
    on: false, disabled: false, note: null, failing: null, pulse: false, why: '',
  }, 'off in this tab: the switch says Off and nothing more');
});

test('disabled when hooks cannot be switched here, with one muted line saying why, in the Hooks page\'s words', () => {
  const why = (state, opts) => {
    const row = hooksSwitchView(state, null, opts);

    return [row.on, row.disabled, row.note?.tone, row.note?.text, row.failing, row.pulse];
  };
  const failed = { statuses: { 'my-work': { state: 'failed' } } };

  assert.deepEqual(why(on({ clusterEnabled: false, ...failed }), { admin: false }), [false, true, 'muted', 'An administrator turned hooks off on this Rancher.', null, false]);
  assert.deepEqual(why(on({ clusterEnabled: false }), { admin: true }), [false, true, 'muted', 'Hooks are off on this Rancher.', null, false]);
  assert.deepEqual(why(on({ adminOffBy: 'An admin', ...failed })), [false, true, 'muted', 'An admin turned your hooks off.', null, false]);
  assert.deepEqual(why(on({ cannotRun: 'csp' })), [false, true, 'muted', 'Hooks cannot run on this Rancher: its security policy blocks them.', null, false]);
  assert.deepEqual(why(on({ cannotRun: 'no-compiler', tabState: 'off', tabSource: 'hung' })), [false, true, 'muted', 'Hooks cannot run on this Rancher: it cannot build pages in the browser.', null, false], 'blocked says why before a hang');
  assert.equal(hooksSwitchView({ hooks: [], tabState: 'off', clusterEnabled: false }).disabled, true, 'off in this tab with none, and off for everyone');
});

test('a load that hung: off, said in the attention tone, and pulsing until seen', () => {
  const hung = hooksSwitchView(on({ tabState: 'off', tabSource: 'hung' }));

  assert.deepEqual(hung, {
    on:       false,
    disabled: false,
    note:     { tone: 'attention', text: 'Off in this tab: the last load stopped while they were starting.' },
    failing:  null,
    pulse:    true,
    why:      'Hooks off in this tab: the last load stopped while they were starting',
  });
  assert.equal(hooksSwitchView(on({ tabState: 'off', tabSource: 'hung', seenHung: true })).pulse, false, 'seen: still said, no longer pulsing');
});

test('the hooks failing: counted while hooks are on, in the error tone\'s words, pulsing until seen', () => {
  const one = hooksSwitchView(on({ statuses: { 'my-work': { state: 'failed' } } }));

  assert.deepEqual([one.on, one.failing, one.pulse, one.why], [true, { count: 1, label: '1 hook failing' }, true, '1 hook failing']);
  const two = hooksSwitchView(on({ statuses: { 'my-work': { state: 'failed', seenFailure: true }, 'my-nav': { state: 'runtime-error' } } }));

  assert.deepEqual([two.failing, two.pulse, two.why], [{ count: 2, label: '2 hooks failing' }, true, '2 hooks failing'], 'a runtime error counts, and one not seen pulses');
  const seen = hooksSwitchView(on({ statuses: { 'my-work': { state: 'failed', seenFailure: true }, 'my-nav': { state: 'runtime-error', seenFailure: true } } }));

  assert.deepEqual([seen.failing?.label, seen.pulse], ['2 hooks failing', false], 'seen: still said, no longer pulsing');
  assert.equal(hooksSwitchView(on({ statuses: { 'my-nav': { state: 'runtime-error', dismissed: true } } })).failing, null, 'a dismissed error is not failing');
  assert.equal(hooksSwitchView(on({ hooks: [{ ...pageHook, enabled: false }, navHook], statuses: { 'my-work': { state: 'failed' } } })).failing, null, 'a hook turned off is not failing');
  const off = hooksSwitchView(on({ tabState: 'off', tabSource: 'api', statuses: { 'my-work': { state: 'failed' } } }));

  assert.deepEqual([off.failing, off.pulse], [null, false], 'off in this tab: none are running, so none fail');
});

test('a page a hook draws is said under the switch, and Workbench\'s own page in its place', () => {
  const page = (showingOriginal, hook = pageHook, state = on()) => hooksSwitchView(state, { hook, showingOriginal, replaces: true }).note;

  assert.deepEqual(page(false), { tone: 'muted', text: 'This page is your hook.' });
  assert.deepEqual(page(true), { tone: 'muted', text: 'This page is Workbench\'s own here, not your hook.' });
  assert.equal(page(false, { ...pageHook, adminDisabled: true }), null, 'a page an administrator turned off is not drawn by it');
  assert.equal(page(false, pageHook, on({ tabState: 'off', tabSource: 'api' })), null, 'off in this tab, it draws nothing');
  assert.equal(hooksSwitchView(on(), null).note, null, 'a page no hook draws');
  const both = hooksSwitchView(on({ statuses: { 'my-nav': { state: 'failed' } } }), { hook: pageHook, showingOriginal: false, replaces: true });

  assert.deepEqual([both.note?.text, both.failing?.label], ['This page is your hook.', '1 hook failing'], 'both are said');
});

/* ── The row ──────────────────────────────────────────────────────────────────────────────────────────────────── */

// ui-cascade.mjs has made the document, and the one Vue that binds to it.
const Vue = await import('vue');
const { h, createApp, nextTick } = Vue;

const TONES = JSON.parse(read('ui/tokens/index.ts').match(/export const TONES = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
const UiSwitch = uiPrimitive('ui/base/UiSwitch.vue', 'switch', { './UiText.vue': uiPrimitive('ui/base/UiText.vue', 'text', { '../tokens': { TONES } }).component }).component;

/** A ui/ stand-in: its slots in order, its DOM attributes, and the props the row sets, as `data-` marks. */
function primitive(name) {
  return {
    name,
    inheritAttrs: false,
    render() {
      const attrs = { 'data-ui': name };

      for (const [key, value] of Object.entries(this.$attrs)) {
        if (/^(data-|on[A-Z])/.test(key)) {
          attrs[key] = value;
        }
      }
      // A stand-in declares no props, so they come as written: `model-value`, `icon-tone`.
      const prop = (key) => this.$attrs[key] ?? this.$attrs[key.replace(/[A-Z]/g, (c) => `-${ c.toLowerCase() }`)];

      for (const [key, mark] of [['label', 'data-label'], ['modelValue', 'data-on'], ['busy', 'data-busy'], ['disabled', 'data-disabled'], ['tone', 'data-tone'], ['iconTone', 'data-icon-tone'], ['size', 'data-size']]) {
        if (prop(key) !== undefined) {
          attrs[mark] = String(prop(key));
        }
      }
      return h(name === 'UiMenuItem' ? 'button' : 'div', attrs, Object.values(this.$slots).map((fn) => fn()).flat());
    },
  };
}

const HooksSwitchRow = (() => {
  const { descriptor } = parse(read('components/HooksSwitchRow.vue'), { filename: 'HooksSwitchRow.vue', sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'hooks-row', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  const { compileTemplate } = require('@vue/compiler-sfc');
  const template = compileTemplate({
    source: descriptor.template.content, filename: 'HooksSwitchRow.vue', id: 'hooks-row', compilerOptions: { mode: 'function' },
  });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');
  const deps = { '../ui': new Proxy({}, { get: (_, name) => (name === 'UiSwitch' ? UiSwitch : primitive(String(name))) }) };
  // eslint-disable-next-line no-new-func
  const component = new Function('__dep', code)((from) => {
    if (!(from in deps)) {
      throw new Error(`HooksSwitchRow imports ${ from }`);
    }

    return deps[from];
  });

  // eslint-disable-next-line no-new-func
  component.render = new Function('Vue', template.code)(Vue);

  return component;
})();

/** The row mounted on `row` (hooksSwitchView's model), with what it emits. */
async function mount(row, busy = false) {
  const host = document.createElement('div');
  const emitted = [];

  document.body.appendChild(host);
  const app = createApp({ render: () => h(HooksSwitchRow, { row, busy, onToggle: (v) => emitted.push(['toggle', v]), onOpen: () => emitted.push(['open']) }) });

  app.mount(host);
  await nextTick();

  return { host, emitted, unmount: () => app.unmount() };
}

/**
 * What the row draws, in order: each item's kind, its words and its marks. The switch is what a screen reader is given:
 * its name, state, and the line its aria-describedby names, in that line's tone.
 */
function drawn(host) {
  return [...host.querySelectorAll('[role="switch"], [data-ui="UiText"]:not([data-ui="UiMenuItem"] *), [data-ui="UiMenuItem"]')].map((el) => {
    const d = el.dataset;

    if (el.getAttribute('role') === 'switch') {
      const line = document.getElementById(el.getAttribute('aria-describedby') || '-');
      const said = line ? ` | ${ line.firstElementChild.className.match(/ui-text--tone-(\w+)/)[1] } "${ line.textContent.trim() }"` : '';

      return `switch ${ el.querySelector('.ui-switch__label').textContent.trim() } on=${ el.getAttribute('aria-checked') } busy=${ el.getAttribute('aria-busy') === 'true' } disabled=${ el.disabled }${ said }`;
    }
    if (d.ui === 'UiMenuItem') {
      const words = el.querySelector('[data-ui="UiText"]');
      const icon = el.querySelector('[data-ui="UiIcon"]');

      return `item ${ d.iconTone } ${ icon?.dataset.tone } "${ words.textContent.trim() }" ${ words.dataset.tone }`;
    }

    return `text ${ d.tone } ${ d.size } "${ el.textContent.trim() }"`;
  });
}

test('the row: a Hooks switch with its one line under its label, then the hooks failing in the error tone, which open Tools', async() => {
  const plain = await mount(hooksSwitchView(on()));

  assert.deepEqual(drawn(plain.host), ['switch Hooks on=true busy=false disabled=false']);
  plain.host.querySelector('[data-testid="dev-hooks-switch"]').click();
  assert.deepEqual(plain.emitted, [['toggle', false]], 'the switch asks for off');
  plain.unmount();

  const busy = await mount(hooksSwitchView(on()), true);

  assert.deepEqual(drawn(busy.host), ['switch Hooks on=true busy=true disabled=false'], 'switching: busy');
  busy.unmount();

  const failing = await mount(hooksSwitchView(on({ statuses: { 'my-work': { state: 'failed' }, 'my-nav': { state: 'failed' } } }), { hook: pageHook, showingOriginal: false, replaces: true }));

  assert.deepEqual(drawn(failing.host), [
    'switch Hooks on=true busy=false disabled=false | muted "This page is your hook."',
    'item error error "2 hooks failing" error',
  ]);
  failing.host.querySelector('[data-testid="dev-hooks-failing"]').click();
  assert.deepEqual(failing.emitted, [['open']], 'the hooks failing open Tools at Hooks');
  failing.unmount();

  const blocked = await mount(hooksSwitchView(on({ clusterEnabled: false }), null, { admin: false }));

  assert.deepEqual(drawn(blocked.host), ['switch Hooks on=false busy=false disabled=true | muted "An administrator turned hooks off on this Rancher."']);
  blocked.host.querySelector('[data-testid="dev-hooks-switch"]').click();
  assert.deepEqual(blocked.emitted, [], 'disabled: it asks for nothing');
  blocked.unmount();

  const hung = await mount(hooksSwitchView(on({ tabState: 'off', tabSource: 'hung' })));

  assert.deepEqual(drawn(hung.host), ['switch Hooks on=false busy=false disabled=false | attention "Off in this tab: the last load stopped while they were starting."']);
  hung.host.querySelector('[data-testid="dev-hooks-switch"]').click();
  assert.deepEqual(hung.emitted, [['toggle', true]], 'off: the switch asks for on');
  hung.unmount();
});

/* ── DevShell's wiring ────────────────────────────────────────────────────────────────────────────────────────── */

const shell = read('pages/DevShell.vue');

/** One of DevShell's own members (a computed, watcher or method, from `head` in `section`), with `names` given to it. */
function member(section, head, names = {}) {
  const from = shell.indexOf(section);
  const at = shell.indexOf(`\n    ${ head }`, from);

  assert.ok(from >= 0 && at >= 0, `DevShell has ${ head } in ${ section }`);
  const body = shell.slice(at + 5, shell.indexOf('\n    },', at) + 6);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(names), `return function ${ body.replace(/^async /, '') }`)(...Object.values(names));
}

test('DevShell\'s Hooks row is the model of its hooks, the page it is on and whether the person is an administrator', () => {
  const hooksRow = member('  computed: {', 'hooksRow() {', { hooksSwitchView });
  const hooksState = on({ statuses: { 'my-work': { state: 'failed' } } });

  assert.deepEqual(hooksRow.call({ hooksState, activePageHook: { hook: pageHook, showingOriginal: true, replaces: true }, install: { admin: false } }), hooksSwitchView(hooksState, { hook: pageHook, showingOriginal: true, replaces: true }));
  assert.equal(hooksRow.call({ hooksState, activePageHook: { hook: null }, install: { admin: false } }).note, null, 'no page hook here');
  assert.equal(hooksRow.call({ hooksState: on({ clusterEnabled: false }), activePageHook: { hook: null }, install: { admin: true } }).note.text, 'Hooks are off on this Rancher.', 'an administrator\'s words');
  assert.equal(hooksRow.call({ hooksState: on({ clusterEnabled: false }), activePageHook: { hook: null }, install: {} }).note.text, 'An administrator turned hooks off on this Rancher.', 'anyone else\'s');
});

test('the menu button pulses for a hook failing or a hang, says why in its name, and opening the menu or the drawer sees it', () => {
  const brandPulse = member('  computed: {', 'brandPulse() {');

  assert.equal(brandPulse.call({ pulse: false, whatsNewPulse: false, hooksRow: { pulse: true } }), true);
  assert.equal(brandPulse.call({ pulse: false, whatsNewPulse: false, hooksRow: { pulse: false } }), false);
  assert.equal(brandPulse.call({ pulse: false, whatsNewPulse: false, hooksRow: null }), false, 'no hooks row');
  assert.equal(brandPulse.call({ pulse: true, whatsNewPulse: false, hooksRow: null }), true, 'Live\'s rule as before');

  const switcherLabel = member('  computed: {', 'switcherLabel() {', { workbenchMenuLabel });
  const label = (more) => switcherLabel.call({
    liveTab: false, pulse: false, liveDiff: { why: '' }, whatsNewPulse: false, hooksRow: null, ...more,
  });

  assert.equal(label({ hooksRow: { pulse: true, why: '2 hooks failing' } }), 'Workbench menu. 2 hooks failing');
  assert.equal(label({ liveTab: true, hooksRow: { pulse: true, why: '1 hook failing' } }), 'Workbench menu, Live build. 1 hook failing');
  assert.equal(label({ hooksRow: { pulse: false, why: '1 hook failing' } }), undefined, 'seen: named by its words, as before');
  assert.equal(label({ liveTab: true }), 'Workbench menu, Live build');
  // Live's reason ends in a period; the hooks' words follow after one, never two (N=10035, 2026-12-21).
  const live = label({ pulse: true, liveDiff: { why: 'Live is 2 commits ahead, with uncommitted changes.' }, hooksRow: { pulse: true, why: '1 hook failing' } });

  assert.doesNotMatch(live, /\.\./, live);
  assert.match(live, /uncommitted changes\. 1 hook failing$/);

  for (const [watcher, open] of [['menu(open) {', 'menu'], ['drawer(open) {', 'drawer']]) {
    const seen = [];
    const run = member('  watch: {', watcher, {
      markHookFailuresSeen: () => seen.push('seen'), writeKept: () => undefined, SWITCHER_SEEN_MS: 0, setTimeout: () => 0, clearTimeout: () => undefined,
    });
    const self = {
      readLab: () => undefined, drawerMoved: () => undefined, liveTab: true, [open]: true,
    };

    run.call(self, true);
    assert.deepEqual(seen, ['seen'], `opening the ${ open } sees what the button pulsed for`);
    run.call(self, false);
    assert.deepEqual(seen, ['seen'], `closing the ${ open } sees nothing`);
  }
});

test('the switch and the hooks failing go through DevShell: on or off in this tab, and Tools at Hooks', async() => {
  const asked = [];
  const toggleHooks = member('  methods: {', 'toggleHooks(on) {', { toggleHooksInTab: async(v) => asked.push(v) });

  toggleHooks.call({}, false);
  toggleHooks.call({}, 1);
  assert.deepEqual(asked, [false, true]);
  const pushed = [];
  const seen = [];
  const openHooksTools = member('  methods: {', 'openHooksTools() {', { markHookFailuresSeen: () => seen.push('seen'), DEV_PRODUCT: 'dev', BLANK_CLUSTER: '_' });

  openHooksTools.call({ $router: { push: (to) => pushed.push(to) } });
  assert.deepEqual([pushed, seen], [[{ path: '/dev/c/_/tools', hash: '#hooks' }], ['seen']]);
});

test('the bar has no hooks pill; the menu has the Hooks row under Live, for everyone, and a phone\'s drawer the same row in the same place', () => {
  assert.doesNotMatch(shell, /hooksPill|hooksBarPillView|dev-hooks-indicator|dev-drawer-hooks-status|openHooksMenu/, 'nothing of the pill is left');
  const header = shell.slice(shell.indexOf('<template #header>'), shell.indexOf('<template\n      v-if="narrow"\n      #nav'));

  assert.ok(header.length > 0);
  assert.doesNotMatch(header.slice(header.indexOf('</UiPopover>')), /Hooks|hooks/, 'nothing about hooks in the bar after the menu');

  const rows = [...shell.matchAll(/<template v-if="entry\.id === firstFooterMenuId">\n(\s+)<HooksSwitchRow\n([\s\S]*?)\/>\n\s+<Divider \/>\n\s+<\/template>/g)];

  assert.equal(rows.length, 2, 'the menu and the drawer each draw it, last before the footer\'s divider');
  const attrs = rows.map(([, , body]) => body.split('\n').map((line) => line.trim()).filter(Boolean));

  assert.deepEqual(attrs[0], ['v-if="hooksRow"', ':row="hooksRow"', ':busy="hooksState.switching"', 'data-testid="dev-menu-hooks"', '@toggle="toggleHooks"', '@open="menu = false; openHooksTools()"']);
  assert.deepEqual(attrs[1], ['v-if="hooksRow"', ':row="hooksRow"', ':busy="hooksState.switching"', 'data-testid="dev-drawer-hooks"', '@toggle="toggleHooks"', '@open="drawer = false; openHooksTools()"']);
  assert.ok(shell.indexOf('data-testid="dev-menu-hooks"') < shell.indexOf('data-testid="dev-drawer-hooks"') && shell.indexOf('data-testid="dev-menu-hooks"') > shell.indexOf('data-testid="dev-menu"'), 'the first is the menu\'s');

  // Live is the main section's last entry before the footer's (Back to Rancher), so the row is under it; an entry
  // the person's own menu hook can move or hide it is not.
  const nav = read('hooks/nav-surface.mjs');

  assert.doesNotMatch(nav.slice(nav.indexOf('export function buildStockMenuEntries'), nav.indexOf('export function resolveNavEntries')), /hooks/i);
});
