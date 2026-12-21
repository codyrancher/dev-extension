// A switch says why it is as it is under its own label: "This page is your hook." under Hooks, and "On this browser
// only until Workbench is updated" under Interrupt duty. The line used to be a UiText beside the switch, outside its
// inset: at 1440 it started left of the label, on a phone about 2px from the drawer's edge, and a screen reader heard
// "Hooks, switch, off" with no reason (reviews/hooks-switch-10030.md, item 1). UiSwitch's `description` draws it
// under the label at the label's inset and ties it to the switch through aria-describedby. UiSwitch and UiText are
// mounted from their .vue files, and the inset is what their compiled styles give (ui-cascade.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { read, primitive, computed } from './ui-cascade.mjs';
import * as liveMenu from '../live-menu.mjs';
import * as liveFeed from '../live-feed.mjs';

const Vue = await import('vue');
const { h, createApp, nextTick, reactive } = Vue;

const TONES = JSON.parse(read('ui/tokens/index.ts').match(/export const TONES = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
const text = primitive('ui/base/UiText.vue', 'text', { '../tokens': { TONES } });
const uiSwitch = primitive('ui/base/UiSwitch.vue', 'switch', { './UiText.vue': text.component });
const DESKTOP = { width: 1440, reducedMotion: false, hover: true };
const PHONE = { width: 390, reducedMotion: false, hover: false };

/** What a screen reader is given for the switch in `root`: its role, its state and the lines that describe it. */
function heard(root) {
  const sw = root.querySelector('[role="switch"]');
  const ids = (sw.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);

  return {
    checked: sw.getAttribute('aria-checked'),
    described: ids.map((id) => {
      const el = document.getElementById(id);

      assert.ok(el, `aria-describedby names ${ id }, which is in the page`);
      assert.ok(!sw.contains(el), 'the description is not inside the switch, so it is not part of its name');

      return [...el.children].map((line) => `${ line.className.match(/ui-text--tone-(\w+)/)?.[1] } ${ line.className.match(/ui-text--size-(\w+)/)?.[1] } ${ line.getAttribute('role') || '-' } "${ line.textContent.trim() }"`);
    }).flat(),
  };
}

test('the description is under the switch, tied to it by aria-describedby, in the tone the host sets', () => {
  const plain = uiSwitch.render({ label: 'Hooks', modelValue: false, description: 'This page is your hook.', 'data-testid': 'a-switch' });

  assert.deepEqual(heard(plain), { checked: 'false', described: ['muted xs - "This page is your hook."'] });
  assert.equal(plain.querySelector('[role="switch"]').dataset.testid, 'a-switch', 'what the caller sets lands on the switch, as before');
  assert.ok(plain.lastElementChild.classList.contains('ui-switch__description') && plain.firstElementChild.getAttribute('role') === 'switch', 'the switch, then the line under it');

  const hung = uiSwitch.render({ label: 'Hooks', description: { tone: 'attention', text: 'Off in this tab: the last load stopped while they were starting.' } });

  assert.deepEqual(heard(hung).described, ['attention xs - "Off in this tab: the last load stopped while they were starting."'], 'one line in its own tone');
  const duty = uiSwitch.render({ label: 'Interrupt duty', modelValue: true, description: [{ text: 'On this browser only' }, { text: 'Could not save it', tone: 'error' }] });

  assert.deepEqual(heard(duty), { checked: 'true', described: ['muted xs - "On this browser only"', 'error xs alert "Could not save it"'] }, 'two lines; the failure is announced');

  for (const none of [undefined, '', null, [], [null, { text: '' }]]) {
    const bare = uiSwitch.render({ label: 'Hooks', description: none });

    assert.deepEqual([bare.querySelector('[role="switch"]').hasAttribute('aria-describedby'), bare.querySelector('.ui-switch__description')], [false, null], `nothing to say (${ JSON.stringify(none) })`);
  }
  const ids = [plain, hung, duty].map((root) => root.querySelector('[role="switch"]').getAttribute('aria-describedby'));

  assert.equal(new Set(ids).size, 3, 'each switch names its own description');
});

test('a split switch (one with an action beside it) is described the same way, and its row keeps what the caller sets', () => {
  const split = uiSwitch.render({ label: 'Live', modelValue: true, description: 'Behind main by 2 commits', 'data-testid': 'a-row' }, { action: () => h('span', 'Make tour') });
  const sw = split.querySelector('[role="switch"]');

  assert.ok(sw.classList.contains('ui-switch--split'));
  assert.equal(split.querySelector('.ui-switch-row').dataset.testid, 'a-row', 'on the row, as before');
  assert.deepEqual(heard(split).described, ['muted xs - "Behind main by 2 commits"']);
  assert.ok(split.querySelector('.ui-switch-row').nextElementSibling.classList.contains('ui-switch__description'), 'under the whole row, action and all');
});

test('the line starts where the label starts, at every width, and sits under it', () => {
  for (const [form, root] of [
    ['plain', uiSwitch.render({ label: 'Hooks', description: 'This page is your hook.' })],
    ['split', uiSwitch.render({ label: 'Live', description: 'Behind main' }, { action: () => h('span', 'Make tour') })],
  ]) {
    const sw = root.querySelector('[role="switch"]');
    const line = root.querySelector('.ui-switch__description');

    for (const env of [DESKTOP, PHONE]) {
      const at = `${ form } at ${ env.width }`;
      const label = computed(sw.querySelector('.ui-switch__label'), uiSwitch.sheet, env);
      const inset = computed(sw, uiSwitch.sheet, env)['padding-inline-start'];

      assert.equal(inset?.value, 'var(--dev-space-4)', `${ at }: the label's inset`);
      assert.deepEqual([label['padding-inline-start'], label['margin-left']], [undefined, undefined], `${ at }: the label adds nothing to it`);
      assert.equal(computed(line, uiSwitch.sheet, env)['padding-inline-start']?.value, inset.value, `${ at }: the line's start is the label's`);
      assert.equal(computed(root, uiSwitch.sheet, env)['flex-direction']?.value, 'column', `${ at }: under the switch, not beside it`);
      assert.equal(computed(line, uiSwitch.sheet, env)['flex-direction']?.value, 'column', `${ at }: two lines stack`);
    }
  }
});

test('a description that appears, as a failure to save does, leaves the switch and its focus where they were', async() => {
  const host = document.createElement('div');
  const state = reactive({ description: '' });

  document.body.appendChild(host);
  createApp({ render: () => h(uiSwitch.component, { label: 'Interrupt duty', description: state.description }) }).mount(host);
  const sw = host.querySelector('[role="switch"]');

  sw.focus();
  state.description = { text: 'Could not save it', tone: 'error' };
  await nextTick();
  assert.equal(host.querySelector('[role="switch"]'), sw, 'the same switch');
  assert.equal(document.activeElement, sw, 'still focused');
  assert.deepEqual(heard(host).described, ['error xs alert "Could not save it"']);
});

test('the catalog lists description, and says what it is for', () => {
  const entry = JSON.parse(read('ui/catalog.json')).base.UiSwitch;

  assert.ok(entry.props.includes('description'));
  assert.match(entry.purpose, /`description` is a line or lines under the label, at its inset, that a screen reader hears with the switch/);
});

/* ── Its callers ───────────────────────────────────────────────────────────────────────────────────────────────── */

const shell = read('pages/DevShell.vue');

test('the duty switch, in the menu and in the drawer, says its two lines through description and nowhere beside it', () => {
  const blocks = [...shell.matchAll(/<template v-else-if="entry\.kind === 'interrupt-duty'">\n([\s\S]*?)\n\s+<\/template>/g)].map((m) => m[1]);

  assert.equal(blocks.length, 2, 'the menu and the drawer');
  for (const block of blocks) {
    assert.match(block, /^\s+<UiSwitch\n\s+ref="dutySwitch"\n\s+:label="entry\.label"\n\s+:model-value="duty\.on"\n\s+:busy="duty\.saving"\n\s+:description="dutyDescription"\n\s+data-testid="dev-menu-duty"\n\s+@update:model-value="toggleDuty"\n\s+\/>$/, 'the switch is the whole block');
  }
  const at = shell.indexOf('\n    dutyDescription() {');
  const body = shell.slice(shell.indexOf('(', at), shell.indexOf('\n    },', at) + 6);
  // eslint-disable-next-line no-new-func
  const dutyDescription = new Function(`return function ${ body }`)();
  const lines = (duty) => dutyDescription.call({ duty, dutyNote: 'On this browser only until Workbench is updated' });

  assert.deepEqual(lines({ local: false, error: '' }), []);
  assert.deepEqual(lines({ local: true, error: '' }), [{ text: 'On this browser only until Workbench is updated', tone: 'muted' }]);
  assert.deepEqual(lines({ local: true, error: 'Could not save interrupt duty' }), [
    { text: 'On this browser only until Workbench is updated', tone: 'muted' }, { text: 'Could not save interrupt duty', tone: 'error' },
  ]);
  assert.deepEqual(heard(uiSwitch.render({ label: 'Interrupt duty', description: lines({ local: false, error: 'Could not save interrupt duty' }) })).described, ['error xs alert "Could not save interrupt duty"'], 'a failure is announced, as its alert line was');
});

// The Live row, as the menu and the drawer draw it: LiveMenu with the real switch, for an administrator on a stable tab
// of a Rancher whose live build is serving.
const SERVING = { state: 'ok', bound: { workspace: 'lte-live', removing: false }, build: { state: 'ok', serving: 5, build: 5 } };
const standIn = (name, tag = 'div') => ({ name, render() { return h(tag, null, this.$slots.default?.()); } });
const LiveMenu = primitive('components/LiveMenu.vue', 'live-menu', {
  '@shell/store/type-map': { isAdminUser: () => true },
  '../settings-source': { settingsSource: { read: true, settings: { extensionRepo: 'owner/extension' } } },
  '../events': { watch: (_path, cb) => { cb(SERVING); return () => undefined; } },
  '../channel': { switchToLive: () => undefined, backToStable: () => undefined },
  '../live-menu.mjs': liveMenu,
  '../live-feed.mjs': liveFeed,
  '../ui': { Box: standIn('Box'), Stack: standIn('Stack'), UiDot: standIn('UiDot', 'span'), UiSwitch: uiSwitch.component, UiText: text.component },
}).component;

/** The Live row drawn for `liveDiff` in a stable or a live tab: what is heard of its switch, and whether its dot is drawn. */
function liveRow(liveDiff, active = 'stable') {
  const host = document.createElement('div');

  window.__devChannel = { active, build: active === 'live' ? 5 : 0 };
  document.body.appendChild(host);
  const app = createApp({ render: () => h(LiveMenu, { liveDiff }) });

  app.config.globalProperties.$store = { state: { managementReady: true }, getters: {} };
  app.directive('clean-tooltip', {});
  app.mount(host);
  const sw = host.querySelector('[role="switch"]');
  const row = { ...heard(host), name: sw.getAttribute('aria-label'), dot: Boolean(host.querySelector('[data-testid="dev-menu-live-available"]')) };

  app.unmount();
  delete window.__devChannel;

  return row;
}

test('the Live row says why Live is ahead under its switch, beside its dot, in the muted tone', () => {
  const ahead = { differs: true, why: 'Live has changes not in stable: its checkout has uncommitted changes.', fp: 'a' };

  assert.deepEqual(liveRow(ahead), {
    checked: 'false', described: ['muted xs - "Live has changes not in stable: its checkout has uncommitted changes."'], name: 'Live (changes ready)', dot: true,
  });
  assert.deepEqual(liveRow({ differs: true, why: 'Live has changes not in stable: it is built from commits after 0.3.1031.', fp: 'b' }).described, ['muted xs - "Live has changes not in stable: it is built from commits after 0.3.1031."']);
  assert.deepEqual(liveRow({ differs: false, why: '', fp: '' }), { checked: 'false', described: [], name: null, dot: false }, 'nothing ahead: no dot and no words');
  assert.deepEqual(liveRow(ahead, 'live'), { checked: 'true', described: [], name: null, dot: false }, 'in a live tab it is not news');
});

test('the Hooks row passes its note to the switch, and draws no line of its own beside it', () => {
  const row = read('components/HooksSwitchRow.vue');

  assert.match(row, /<UiSwitch\n\s+label="Hooks"\n\s+:model-value="row\.on"\n\s+:busy="busy"\n\s+:disabled="row\.disabled"\n\s+:description="row\.note"\n\s+data-testid="dev-hooks-switch"/);
  assert.doesNotMatch(row, /row\.note\.text|dev-hooks-note/);
});
