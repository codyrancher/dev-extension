// An icon button's tooltip waits for the pointer to move over it (the designer's review of 10043, observation 4).
// Opening the Assistant moved its gear under the pointer that had just pressed. The browser sent the gear a mouseenter,
// and the gear's tooltip ("Feed: how each source shows in the Assistant") covered Change and Ask though the mouse
// never moved. Here UiIconButton is mounted with the tooltip directive Rancher registers (its own source, calmed as
// Workbench calms it), with only floating-vue's popper stood in for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  Vue, read, compile, flush,
} from './sfc-mount-rig.mjs';
import { tipAfterMove } from '../ui/tip-after-move.mjs';
import { calmTooltips } from '../ui/tooltip-calm.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

// ── Rancher's clean-tooltip, compiled from the shell, its popper recorded ──
const shown = [];
const popper = {
  createTooltip: (el, options) => ({ show: () => shown.push({ el, content: options.content }) }),
  destroyTooltip: (el) => shown.push({ el, gone: true }),
};
const shellFile = path.join(path.dirname(require.resolve('@rancher/shell/package.json')), 'directives/clean-tooltip.ts');
const shellCode = ts.transpileModule(fs.readFileSync(shellFile, 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const shellModule = { exports: {} };

// eslint-disable-next-line no-new-func
new Function('require', 'module', 'exports', shellCode)((from) => {
  if (from === 'floating-vue') {
    return popper;
  }
  if (from === '@shell/plugins/clean-html') {
    return { purifyHTML: (text) => text };
  }
  throw new Error(`clean-tooltip imports ${ from }`);
}, shellModule, shellModule.exports);
const cleanTooltip = calmTooltips(shellModule.exports.default, () => false);

/** A mouse event as the browser sends it (`isTrusted`), which script cannot make: jsdom's own dispatch, as for its own. */
const { fireAnEvent } = require('jsdom/lib/jsdom/living/helpers/events.js');
const { implForWrapper } = require('jsdom/lib/jsdom/living/generated/utils.js');
const MouseEventInterface = require('jsdom/lib/jsdom/living/generated/MouseEvent.js');

function browser(el, type, x = 10, y = 10) {
  fireAnEvent(type, implForWrapper(el), MouseEventInterface, { clientX: x, clientY: y });
}

/** A script's (a tour's "point to it" dispatches a mouseenter and nothing else). */
function script(el, type, x = 10, y = 10) {
  el.dispatchEvent(new window.MouseEvent(type, { clientX: x, clientY: y }));
}

/** A mousemove at (x, y) that moved (dx, dy) to get there; jsdom's mouse events carry no movement of their own. */
function moveBy(el, x, y, dx, dy) {
  const event = new window.MouseEvent('mousemove', { clientX: x, clientY: y });

  Object.defineProperties(event, { movementX: { value: dx }, movementY: { value: dy } });
  el.dispatchEvent(event);
}

const IconButton = compile('ui/base/UiIconButton.vue', { tipAfterMove });

/** `render` mounted with Rancher's tooltip directive registered, as the app has it. */
function mount(render) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render });

  app.directive('clean-tooltip', cleanTooltip);
  app.mount(host);

  return {
    el: host.firstElementChild,
    unmount() {
      app.unmount();
      host.remove();
    },
  };
}

const tips = (el) => shown.filter((s) => s.el === el && !s.gone).map((s) => s.content);

test('a gear that arrives under a still pointer shows no tooltip until the pointer moves over it', async() => {
  const entered = [];
  const gear = mount(() => Vue.h(IconButton, {
    icon: 'icon-gear', ariaLabel: 'Feed', hint: 'Feed: how each source shows in the Assistant', onMouseenter: (e) => entered.push(e.isTrusted),
  }));

  try {
    await flush();
    // The browser says the pointer entered: nothing, but the button's own listeners hear it as ever.
    browser(gear.el, 'mouseenter');
    assert.deepEqual(tips(gear.el), []);
    assert.deepEqual(entered, [true], 'its own mouseenter listeners still get it');
    // A mousemove where the pointer already was is the browser checking what is under it, not a move.
    browser(gear.el, 'mousemove');
    assert.deepEqual(tips(gear.el), []);
    // The first move over it shows the tooltip, once.
    browser(gear.el, 'mousemove', 12, 10);
    assert.deepEqual(tips(gear.el), ['Feed: how each source shows in the Assistant']);
    browser(gear.el, 'mousemove', 14, 11);
    assert.deepEqual(tips(gear.el), ['Feed: how each source shows in the Assistant']);
    // It leaves as ever, and an entry after that waits for a move again.
    browser(gear.el, 'mouseleave');
    assert.ok(shown.some((s) => s.el === gear.el && s.gone), 'hidden on leaving');
    browser(gear.el, 'mouseenter', 30, 30);
    browser(gear.el, 'mousemove', 30, 30);
    assert.equal(tips(gear.el).length, 1);
    browser(gear.el, 'mousemove', 30, 32);
    assert.equal(tips(gear.el).length, 2);
  } finally {
    gear.unmount();
  }
});

test('a pointer that moves onto a button shows its tooltip as it always did; a tour pointing at it, at once', async() => {
  const button = mount(() => Vue.h(IconButton, { icon: 'icon-close', ariaLabel: 'Close' }));

  try {
    await flush();
    // A real entry: the browser's first mousemove is where it said the pointer entered, but it moved to get there.
    browser(button.el, 'mouseenter', 1, 5);
    moveBy(button.el, 1, 5, 0, 0);
    assert.deepEqual(tips(button.el), [], 'no movement, no move');
    moveBy(button.el, 1, 5, 0, 2);
    assert.deepEqual(tips(button.el), ['Close']);
  } finally {
    button.unmount();
  }
  const across = mount(() => Vue.h(IconButton, { icon: 'icon-close', ariaLabel: 'Close' }));

  try {
    await flush();
    browser(across.el, 'mouseenter', 1, 5);
    moveBy(across.el, 1, 5, 3, 0);
    assert.deepEqual(tips(across.el), ['Close']);
  } finally {
    across.unmount();
  }
  const pointed = mount(() => Vue.h(IconButton, { icon: 'icon-close', ariaLabel: 'Close', title: 'Close the panel' }));

  try {
    await flush();
    script(pointed.el, 'mouseenter');
    assert.deepEqual(tips(pointed.el), ['Close the panel'], 'a script\'s mouseenter is not held back');
  } finally {
    pointed.unmount();
  }
  // Open, the button keeps its tooltip to itself as before (its panel is under it).
  const open = mount(() => Vue.h(IconButton, { icon: 'icon-bell', ariaLabel: 'Notifications', 'aria-expanded': 'true' }));

  try {
    await flush();
    browser(open.el, 'mouseenter');
    browser(open.el, 'mousemove', 12, 10);
    assert.deepEqual(tips(open.el), []);
  } finally {
    open.unmount();
  }
});

test('focus is not held back: a tooltip that shows on focus shows on focus, the pointer still or not', async() => {
  // UiIconButton's tooltip is a string, which Rancher's directive shows on hover only; with or without the hold, focus
  // alone shows nothing on it, as before.
  const button = mount(() => Vue.h(IconButton, { icon: 'icon-gear', ariaLabel: 'Feed' }));

  try {
    await flush();
    button.el.dispatchEvent(new window.FocusEvent('focus'));
    assert.deepEqual(tips(button.el), []);
  } finally {
    button.unmount();
  }
  const bare = mount(() => Vue.withDirectives(Vue.h('button'), [[cleanTooltip, 'Feed']]));

  try {
    bare.el.dispatchEvent(new window.FocusEvent('focus'));
    assert.deepEqual(tips(bare.el), [], 'nor does the directive by itself');
  } finally {
    bare.unmount();
  }
  // One that shows on focus too (`triggers`), held for the pointer: keyboard focus shows it with no move at all.
  const focusing = mount(() => Vue.withDirectives(Vue.h('button'), [[tipAfterMove], [cleanTooltip, { content: 'Feed', triggers: ['hover', 'focus'] }]]));

  try {
    browser(focusing.el, 'mouseenter');
    assert.deepEqual(tips(focusing.el), []);
    focusing.el.dispatchEvent(new window.FocusEvent('focus'));
    assert.deepEqual(tips(focusing.el), ['Feed']);
  } finally {
    focusing.unmount();
  }
});

test('the hold is listed before the tooltip, so it hears the mouseenter first; unmounted, it lets go', async() => {
  const source = read('ui/base/UiIconButton.vue');

  assert.match(source, /directives: \{ tipAfterMove \},/);
  assert.match(source, /\n\s+v-tip-after-move\n\s+v-clean-tooltip="tip\(\)"\n/);
  // Gone with its button: a move over the element afterwards hands nothing a mouseenter.
  const button = mount(() => Vue.h(IconButton, { icon: 'icon-gear', ariaLabel: 'Feed' }));

  await flush();
  const { el } = button;
  const after = [];

  button.unmount();
  el.addEventListener('mouseenter', () => after.push('mouseenter'));
  browser(el, 'mouseenter');
  browser(el, 'mousemove', 40, 40);
  assert.deepEqual(after, ['mouseenter'], 'only the browser\'s own');
});
