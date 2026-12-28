// The primitives the 0.3.10040 design review grew (reviews/p1a-10040-designer.md): UiCode's `balance` for a key or a
// fingerprint (B2), a dialog's message that wraps anywhere (B2, W6), a facts strip whose wrapped line never starts
// with its separator (W2), and an action sheet's danger row in the error color (W4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Vue, compile, mount, flush, read, stub,
} from './sfc-mount-rig.mjs';

const FP = 'SHA256:9fK2bQ7nT0yLmZpW4sXa71mZcVq1Wq1c';

/** The SFC's style block, whitespace folded, for the rules a jsdom mount cannot lay out. */
function style(file) {
  return read(file).split('<style')[1].replace(/\s+/g, ' ');
}

const Code = compile('ui/base/UiCode.vue', { UiCopyButton: stub('UiCopyButton') });

function code(props) {
  const view = mount(() => Vue.h(Code, props, () => FP));

  return { ...view, el: () => view.host.querySelector('.ui-code') };
}

test('UiCode balance: a wrapped block breaks anywhere in even lines, with or without its copy control', async(t) => {
  for (const props of [{ block: true, wrap: true, balance: true }, { block: true, wrap: true, balance: true, copy: FP }]) {
    const c = code(props);

    t.after(() => c.unmount());
    await flush();
    assert.deepEqual([...c.el().classList].sort(), ['ui-code', 'ui-code--balance', 'ui-code--block', 'ui-code--wrap'], JSON.stringify(props));
  }
  for (const props of [{ block: true, wrap: true }, { block: true, balance: true }, { block: true, balance: true, copy: FP }, { balance: true }]) {
    const c = code(props);

    t.after(() => c.unmount());
    await flush();
    assert.ok(!c.el().classList.contains('ui-code--balance'), `${ JSON.stringify(props) }: only a block that wraps balances`);
  }
  assert.match(style('ui/base/UiCode.vue'), /&--balance \{ word-break: break-all; text-wrap: balance; \}/);
  const catalog = JSON.parse(read('ui/catalog.json'));

  assert.ok(Object.values(catalog).some((group) => group?.UiCode?.props?.includes('balance')), 'the catalog lists it');
});

test('a dialog\'s message wraps anywhere, so a long name or key never runs past its edge', () => {
  assert.match(style('components/DevDialog.vue'), /&__message \{[^}]*overflow-wrap: anywhere;[^}]*\}/);
});

test('a facts strip: every fact has its separator before it, and the one that would start a line is clipped off', () => {
  const css = style('components/ui/Facts.vue');
  const strip = css.slice(css.indexOf('&--strip {'), css.indexOf('&--boxed'));

  assert.match(strip, /--dev-facts-sep: 19px;/);
  assert.match(strip, /margin-left: calc\(-1 \* \(var\(--dev-facts-sep\) \+ 4px\)\);/, 'starts a separator and the fact\'s 4px gap to the left');
  assert.match(strip, /clip-path: inset\(-4px -4px -4px var\(--dev-facts-sep\)\);/, 'and clips the separator, not the gap a focus ring draws in');
  assert.match(strip, /> :deep\(div\)::before \{ content: '·'; flex: none; width: var\(--dev-facts-sep\); text-align: center; color: var\(--muted\); \}/, 'on every fact, the first too');
  assert.match(strip, /> :deep\(div\) \{ display: inline-flex; align-items: center; gap: 4px;/, 'the gap the margin counts');
  assert.ok(!strip.includes('div + div'), 'not only between two');
});

const Sheet = compile('ui/base/UiActionSheet.vue', {
  depthOf: () => 0, openLayer: () => () => {}, pressBegan: () => false, focusPath: () => [], focusBack() {}, keepTab() {}, CliMark: stub('CliMark'), UiBadge: stub('UiBadge'),
});

test('an action sheet draws a danger row in the error color, as a desktop menu does, and no other', async(t) => {
  const items = [{ id: 'check', label: 'Check again' }, { id: 'divider', divider: true }, { id: 'remove', label: 'Remove the workspace…', danger: true }];
  const view = mount(() => Vue.h(Sheet, { title: 'home-server', items }));

  t.after(() => view.unmount());
  await flush();
  const row = (id) => view.host.querySelector(`[data-testid="ui-action-sheet-${ id }"]`) || document.querySelector(`[data-testid="ui-action-sheet-${ id }"]`);

  assert.ok(row('remove').classList.contains('ui-action-sheet__row--danger'));
  assert.ok(!row('check').classList.contains('ui-action-sheet__row--danger'));
  assert.match(style('ui/base/UiActionSheet.vue'), /\.ui-action-sheet__row--danger, \.ui-action-sheet__row--danger \.ui-action-sheet__icon \{ color: var\(--status-error\); \}/);
});

// ── The 0.3.10042 review (reviews/p1a-10042-designer.md) ───────────────────────────────────────────────────────────

test('a block with a copy control keeps room at its end for it, so no text is ever under the control (a)', async(t) => {
  const c = code({ block: true, wrap: true, copy: FP });

  t.after(() => c.unmount());
  await flush();
  assert.equal(c.el().parentElement.classList.contains('ui-code-copy'), true, 'the block is the copy box\'s own child');
  const css = style('ui/base/UiCode.vue');
  const button = style('ui/base/UiCopyButton.vue');
  const px = (text, pattern) => Number(pattern.exec(text)?.[1]);
  const desk = /\.ui-code-copy \{[^}]*?> \.ui-code--block \{ box-sizing: border-box; min-height: (\d+)px; padding-inline-end: (\d+)px; \}/.exec(css);
  const phone = /@media \(max-width: 760px\) \{ \.ui-code-copy > \.ui-code--block \{ min-height: (\d+)px; padding-inline-end: (\d+)px; \} \}/.exec(css);

  assert.ok(desk && phone, 'both sizes');
  // The control's own measures: 24 at 4 from the corner on a desktop, a 28 face at 5 in the phone's 44 target.
  const deskEdge = px(button, /&--corner \{[^}]*right: (\d+)px;/) + px(button, /\.ui-copy-btn__button \{[^}]*width: (\d+)px;/);
  const phoneEdge = px(button, /\.ui-copy-btn--corner \.ui-copy-btn__button \{[^}]*padding: (\d+)px;/) + px(button, /\.ui-copy-btn__face \{ width: (\d+)px;/);

  assert.deepEqual([deskEdge, phoneEdge], [28, 33]);
  assert.deepEqual([Number(desk[2]), Number(phone[2])], [32, 40], 'about 32 at 1440 and 40 on a phone');
  assert.ok(Number(desk[2]) >= deskEdge + 4 && Number(phone[2]) >= phoneEdge + 4, 'clear of the control by a gap');
  assert.ok(Number(desk[1]) >= deskEdge && Number(phone[1]) >= phoneEdge, 'a one-line block is as tall as the control');
});

test('a block without a copy control keeps its own padding', async(t) => {
  const c = code({ block: true, wrap: true });

  t.after(() => c.unmount());
  await flush();
  assert.equal(c.host.querySelector('.ui-code-copy'), null);
  assert.doesNotMatch(style('ui/base/UiCode.vue').split('.ui-code-copy')[0], /padding-inline-end/, 'the room is the copy box\'s rule only');
});

test('a hover card is inset by the fourth step, the Rancher card\'s too (f)', async(t) => {
  const { placeMenu } = await import('../menu-place.mjs');
  const { openLayer, depthOf } = await import('../components/layers.ts');
  const focus = await import('../components/focus.ts');
  const { aimAt, hoverOpen } = await import('../components/hover-open.ts');
  const UiPopover = compile('components/DevPopover.vue', {
    placeMenu, depthOf, openLayer, hoverOpen, aimAt, ...focus,
  });
  const Box = { name: 'Box', props: ['pad'], render() {
    return Vue.h('div', { 'data-stub': 'Box', 'data-pad': this.pad }, this.$slots.default?.());
  } };
  const Card = compile('components/HoverCard.vue', {
    ...Object.fromEntries(['Row', 'Stack', 'UiIcon', 'UiLink', 'UiText'].map((n) => [n, stub(n)])), Box, UiPopover, NarrowMixin: { data: () => ({ narrow: false }) },
  });
  const anchor = document.createElement('button');

  document.body.appendChild(anchor);
  t.after(() => anchor.remove());
  const view = mount(() => Vue.h(Card, { card: { title: 'home', anchor } }, { body: () => Vue.h('p') }));

  t.after(() => view.unmount());
  await flush();
  assert.deepEqual([...document.querySelectorAll('[data-stub="Box"]')].map((el) => el.dataset.pad), ['4']);
});
