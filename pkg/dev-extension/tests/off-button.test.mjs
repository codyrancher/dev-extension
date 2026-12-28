// A button that is off, one that is busy or done, and a spinner beside its words, as the cascade draws them: UiButton,
// UiSpinner and UiText mounted from their .vue files, with Rancher's rules for its buttons and Workbench's tokens over them.
// The rule is the designer's: off is the button's own color at half strength, with nothing added; busy or done is not off.
//
// `node --test pkg/dev-extension/tests/*.test.mjs`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { read, primitive, computed, specificity, styleOf } from './ui-cascade.mjs';

const { h } = await import('vue');
const TONES = JSON.parse(read('ui/tokens/index.ts').match(/export const TONES = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
const ROOTS = ['dev-root', 'dev-modal', 'dev-popover'];
const env = { width: 1440, reducedMotion: false, hover: true };

/** Rancher's button as RcButton.vue draws it: its classes, its scope mark, and the `before` slot a mark goes in. */
const RcButton = {
  name:  'RcButton',
  props: ['variant', 'size', 'leftIcon', 'rightIcon'],
  render() {
    return h('button', { 'data-v-rc': '', class: ['rc-button', 'btn', `variant-${ this.variant }`, `btn-${ this.size }`] }, [this.$slots.before?.(), this.$slots.default?.()]);
  },
};
const button = primitive('ui/base/UiButton.vue', 'off-button', {
  '@components/RcButton': { RcButton }, '../../components/modal-stack': { modalStack: { dialogs: 0 }, behindDialog: () => false },
});

/**
 * Everything that colors a button, with Rancher's weights: RcButton.vue's looks and the older `role-` ones, its gray for
 * one that is off (assets/styles/global/_button.scss), then ours. `last` puts Rancher's after ours, as a page may load them.
 */
const RANCHER = `
  button.variant-primary[data-v-rc] { background: var(--primary); color: var(--primary-text); }
  button.variant-primary[data-v-rc]:hover { background: var(--primary-hover-bg); color: var(--primary-text); }
  button.variant-primary[data-v-rc]:disabled { background: var(--primary); color: var(--primary-text); opacity: 0.5; }
  button.variant-secondary[data-v-rc], .role-secondary.btn { background: var(--secondary, transparent); color: var(--on-secondary, var(--primary)); border-color: var(--secondary-border, var(--primary)); }
  button.variant-secondary[data-v-rc]:hover, .role-secondary.btn:hover { background: var(--secondary-hover, transparent); color: var(--on-secondary, var(--lightest)); }
  button.variant-tertiary[data-v-rc] { background: var(--tertiary, var(--accent-btn)); color: var(--on-tertiary, var(--primary)); border-color: var(--tertiary-border, var(--primary)); }
  button.variant-tertiary[data-v-rc]:hover { background: var(--tertiary-hover, var(--accent-btn)); color: var(--on-tertiary-hover, var(--lightest)); }
  button.variant-link[data-v-rc] { background: transparent; color: var(--link); }
  button.variant-link[data-v-rc]:hover { background: var(--accent-btn); color: var(--lightest); }
  .role-multi-action { background: var(--accent-btn); border-color: var(--primary); color: var(--primary); }
  .btn[disabled] { color: var(--disabled-text); }
  .btn[disabled]:not(.role-link) { background-color: var(--disabled-bg); border-color: var(--disabled-bg); }`;
const OURS = `${ read('design/tokens.css') }\n${ styleOf('ui/base/UiButton.vue', button.scope) }`;
const sheets = [[RANCHER, OURS], [OURS, RANCHER]].map((parts) => {
  const style = document.createElement('style');

  style.textContent = parts.join('\n');
  document.head.appendChild(style);

  return style.sheet;
});

/** `[fill, words, edge, opacity]` of an element inside `root`, whichever of the two came last. */
function look(el, root = 'dev-root', pseudo = []) {
  const at = document.createElement('div');

  at.className = root;
  document.body.appendChild(at).appendChild(el);
  const [first, last] = sheets.map((sheet) => {
    const won = computed(el, sheet, { ...env, pseudo });

    // Rancher's theme makes a borderless button's own fill and edge transparent, and Workbench sets `--on-secondary`.
    const value = (name) => won[name]?.value.replace(/^var\(--tertiary(-border)?,.*$/, 'transparent').replace(/^var\(--on-secondary,.*$/, 'var(--on-secondary)');

    return [value('background-color'), value('color'), value('border-color'), won.opacity?.value ?? '1'];
  });

  assert.deepEqual(last, first, `${ el.className }: the same whichever stylesheet is loaded last`);

  return first;
}
const draw = (props) => button.render(props, { default: () => 'Pause' });
const plain = (classes, disabled) => Object.assign(document.createElement('button'), { className: classes, disabled });
const OUTLINED = [{ variant: 'secondary' }, { variant: 'danger' }, { variant: 'success' }, ...['working', 'attention', 'error'].map((status) => ({ variant: 'secondary', status }))];
const BORDERLESS = [{ variant: 'tertiary' }, { variant: 'link' }, { variant: 'link', muted: true }];
const FILLED = [{ variant: 'primary' }];

/** Checks `off` in every root, and that a pointer over it changes nothing. */
function isOff(make, want, said) {
  for (const root of ROOTS) {
    assert.deepEqual(look(make(), root), want, `${ said } in .${ root }`);
    assert.deepEqual(look(make(), root, ['hover']), want, `${ said } in .${ root }, under a pointer`);
  }
}

test('an outlined button that is off has its own words, an edge in their color and no fill, at half strength', () => {
  for (const props of OUTLINED) {
    isOff(() => draw({ ...props, disabled: true }), ['transparent', look(draw(props))[1], 'currentColor', '.5'], JSON.stringify(props));
  }
  const words = look(plain('btn role-secondary', false))[1];

  isOff(() => plain('btn role-secondary', true), ['transparent', words, 'currentColor', '.5'], 'AsyncButton\'s outlined one');
});

test('a borderless one, a link and a muted link have no fill and no edge when they are off, and their own words', () => {
  for (const props of BORDERLESS) {
    const [, words] = look(draw(props));
    const [fill, off, edge, opacity] = look(draw({ ...props, disabled: true }));

    assert.deepEqual([fill, off, opacity], ['transparent', words, '.5'], JSON.stringify(props));
    // A link has no border to color.
    if (props.variant === 'tertiary') {
      assert.equal(edge, 'transparent');
    }
    isOff(() => draw({ ...props, disabled: true }), [fill, off, edge, opacity], JSON.stringify(props));
  }
});

test('a filled one and a pager\'s arrow keep their own fill when they are off', () => {
  for (const props of FILLED) {
    const own = look(draw(props));
    const off = look(draw({ ...props, disabled: true }));

    assert.deepEqual([off[0], off[1], Number(off[3])], [own[0], own[1], 0.5], JSON.stringify(props));
  }
  const arrow = 'btn btn-sm role-multi-action';

  isOff(() => plain(arrow, true), [...look(plain(arrow, false)).slice(0, 3), '.5'], 'an arrow');
});

test('busy or done is not off: the button keeps its full color, whichever button it is', () => {
  for (const props of [...OUTLINED, ...BORDERLESS, ...FILLED]) {
    const own = look(draw(props));

    for (const how of [{ busy: true }, { done: true, doneLabel: 'Saved', disabled: true }]) {
      const said = JSON.stringify({ ...props, ...how });
      const el = draw({ ...props, ...how });

      assert.equal(el.disabled, true, `${ said } cannot be pressed`);
      for (const root of ROOTS) {
        const now = look(draw({ ...props, ...how }), root);
        // Only an outlined or a borderless button has a border whose color shows.
        const edged = props.variant !== 'link' && props.variant !== 'primary';

        assert.deepEqual([now[0], now[1], now[3]], [own[0], own[1], '1'], `${ said } in .${ root }`);
        assert.equal(edged ? now[2] : '', edged ? own[2] : '', `${ said }'s edge in .${ root }`);
      }
    }
  }
});

test('the check of what is done is in the done color, and in the label\'s ink on a filled button', () => {
  const check = (variant) => {
    const el = draw({ variant, done: true });

    return computed(el.querySelector('.ui-button__state'), sheets[0], env).color?.value;
  };

  assert.equal(check('secondary'), 'var(--status-done, var(--success))');
  assert.equal(check('primary'), undefined);
});

test('a spinner has the color of words of the same tone, and the muted one when it is given none', () => {
  const tokens = { '../tokens': { TONES } };
  const spinner = primitive('ui/base/UiSpinner.vue', 'off-spinner', tokens);
  const text = primitive('ui/base/UiText.vue', 'off-text', tokens);
  const color = (part, props) => computed(part.render(props), part.sheet, env).color?.value;

  assert.equal(TONES.length, 12);
  for (const tone of TONES) {
    assert.ok(color(text, { tone }), `UiText colors ${ tone }`);
    assert.equal(color(spinner, { tone }), color(text, { tone }), tone);
  }
  assert.equal(color(spinner, {}), 'var(--muted)');
});

test('the cascade weighs :is, :not and :where as a browser does', () => {
  assert.deepEqual(specificity(':is(.a, #b) .btn:is(.c, .d):disabled:not([aria-busy="true"], .e)'), [1, 4, 0]);
  assert.deepEqual(specificity('body :where(.a, .b) button.btn.c:disabled:where([x], .d)'), [0, 3, 2]);
  assert.deepEqual(specificity('.a.b:hover:not(:disabled) > i'), [0, 4, 1]);
});
