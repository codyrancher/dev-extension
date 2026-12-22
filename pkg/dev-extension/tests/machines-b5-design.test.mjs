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
  depthOf: () => 0, openLayer: () => () => {}, pressBegan: () => false, UiBadge: stub('UiBadge'),
});

test('an action sheet draws a danger row in the error color, as a desktop menu does, and no other', async(t) => {
  const items = [{ id: 'check', label: 'Check again' }, { id: 'divider', divider: true }, { id: 'remove', label: 'Remove the workspace…', danger: true }];
  const view = mount(() => Vue.h(Sheet, { title: 'home-server', items }));

  t.after(() => view.unmount());
  await flush();
  const row = (id) => view.host.querySelector(`[data-testid="ui-action-sheet-${ id }"]`) || document.querySelector(`[data-testid="ui-action-sheet-${ id }"]`);

  assert.ok(row('remove').classList.contains('ui-action-sheet__row--danger'));
  assert.ok(!row('check').classList.contains('ui-action-sheet__row--danger'));
  assert.match(style('ui/base/UiActionSheet.vue'), /\.ui-action-sheet__row--danger, \.ui-action-sheet__row--danger \.ui-action-sheet__icon \{ color: var\(--error\); \}/);
});
