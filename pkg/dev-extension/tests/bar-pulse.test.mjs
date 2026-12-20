// A phone's ☰ (dev-drawer-toggle) is the Workbench menu button there, and it did not breathe when a hook failed
// (10030's surprise 16): DevShell asked it to pulse and named why, but UiIconButton stills every pulse at
// `size="bar"`, since the bar's buttons have no box, and that had stilled the bell and the Assistant too. All three
// now ask to breathe (`barPulse`) as the desktop's menu button does (the person, 2026-12-20: "Both pulse again"), each
// still once what it opens is open, and the bell's and the Assistant's 800ms "seen" rules end it. The rules are read
// as the cascade has them: UiIconButton's own scoped SCSS, compiled, applied to the button it renders for each of the
// bar's call sites, at a phone's and a desktop's width, with and without reduced motion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript, compileStyle, compileTemplate } from '@vue/compiler-sfc';

import { inboxView } from '../inbox-items.mjs';
import { inboxStateMark } from '../inbox-state.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');
const require = createRequire(import.meta.url);
const ts = require('typescript');
const SCOPE = 'data-v-bar';

/** A component's own `<style lang="scss" scoped>`, compiled as the build compiles it. */
function styleOf(file) {
  const { descriptor } = parse(read(file), { filename: path.basename(file) });
  const out = compileStyle({
    source: descriptor.styles[0].content, filename: path.basename(file), id: SCOPE, scoped: true, preprocessLang: 'scss',
  });

  assert.deepEqual(out.errors, [], `${ file }'s style compiles`);

  return out.code;
}

const dom = new JSDOM(`<!doctype html><html><head><style>${ styleOf('ui/base/UiIconButton.vue') }</style></head><body></body></html>`);

Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, SVGElement: dom.window.SVGElement });

const Vue = await import('vue');

/** UiIconButton, compiled from its .vue file with its template. */
const UiIconButton = (() => {
  const { descriptor } = parse(read('ui/base/UiIconButton.vue'), { filename: 'UiIconButton.vue' });
  const script = compileScript(descriptor, { id: 'bar', genDefaultAs: '_sfc_main' });
  const code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText.replace('export default _sfc_main;', 'return _sfc_main;');
  // eslint-disable-next-line no-new-func
  const component = new Function(code)();
  const template = compileTemplate({
    source: descriptor.template.content, filename: 'UiIconButton.vue', id: 'bar', compilerOptions: { mode: 'function' },
  });

  // eslint-disable-next-line no-new-func
  component.render = new Function('Vue', template.code)(Vue);

  return component;
})();

/** The button UiIconButton renders for `props`, in the page that has its style, with its scope mark. */
function rendered(props) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = Vue.createApp({ render: () => Vue.h(UiIconButton, props) });

  app.directive('clean-tooltip', {});
  app.mount(host);
  const button = host.querySelector('button');

  button.setAttribute(SCOPE, '');

  return button;
}

/** How specific a compiled selector is: ids, then classes, attributes and pseudo-classes (`:not` counts its own), then types. */
function specificity(selector) {
  const flat = selector.replace(/:not\(([^()]*)\)/g, ' $1');

  return [
    (flat.match(/#[\w-]+/g) || []).length,
    (flat.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) || []).length,
    (flat.replace(/\[[^\]]*\]|\([^)]*\)/g, '').match(/(?:^|[\s>+~])[a-z][\w-]*/gi) || []).length,
  ];
}

/** Whether a media query holds for `env` (`width`, `reducedMotion`, `hover`); one it does not know is a failure here. */
function holds(media, env) {
  return media.split(/\s+and\s+/).every((part) => {
    const [, feature, value] = part.match(/^\(([\w-]+):\s*([\w-]+)\)$/) || [];

    if (feature === 'max-width') {
      return env.width <= parseInt(value, 10);
    }
    if (feature === 'min-width') {
      return env.width >= parseInt(value, 10);
    }
    if (feature === 'prefers-reduced-motion') {
      return env.reducedMotion === (value === 'reduce');
    }
    if (feature === 'hover') {
      return env.hover === (value === 'hover');
    }
    throw new Error(`a media query this test does not read: ${ media }`);
  });
}

/** Whether declaration `a` beats `b`: important first, then specificity, then the later one. */
function outranks(a, b) {
  return ((Number(a.important) - Number(b.important)) || (a.specific[0] - b.specific[0]) || (a.specific[1] - b.specific[1]) || (a.specific[2] - b.specific[2]) || (a.order - b.order)) > 0;
}

/**
 * What wins for each property on `el`, as the cascade decides: important first, then the most specific selector,
 * then the later rule. `background` counts as `background-color`, since a shorthand sets it.
 */
function computed(el, env) {
  const won = {};
  let order = 0;
  const visit = (rules) => {
    for (const rule of rules) {
      if (rule.media) {
        if (holds(rule.media.mediaText, env)) {
          visit(rule.cssRules);
        }
        continue;
      }
      if (!rule.selectorText || !rule.style) {
        continue;
      }
      const specific = rule.selectorText.split(/,\s*/).filter((sel) => {
        try {
          return el.matches(sel);
        } catch {
          return false; // a state jsdom cannot have (focus-visible): the button is not in it
        }
      }).map(specificity).sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2])[0];

      order++;
      if (!specific) {
        continue;
      }
      for (let i = 0; i < rule.style.length; i++) {
        const name = rule.style[i] === 'background' ? 'background-color' : rule.style[i];
        const entry = {
          value: rule.style.getPropertyValue(rule.style[i]).trim(), important: rule.style.getPropertyPriority(rule.style[i]) === 'important', specific, order,
        };
        const was = won[name];

        if (!was || outranks(entry, was)) {
          won[name] = entry;
        }
      }
    }
  };

  visit(document.styleSheets[0].cssRules);

  return won;
}

/**
 * What a person sees of the button's pulse: the animation that wins, whether its tint can show (an animation never
 * beats an important background), and its glyph's color.
 */
function pulseOf(el, env) {
  const won = computed(el, env);

  return { animation: won.animation?.value || 'none', tint: !won['background-color']?.important, color: won.color?.value || '' };
}

const PHONE = { width: 390, reducedMotion: false, hover: false };
const BREATHES = 'dev-unseen-bar 2.4s ease-in-out var(--dev-unseen-cycles)';

/** Every `size="bar"` UiIconButton that passes `pulse`, with its testid and whether it asks to breathe there. */
function barPulsers() {
  const out = [];

  for (const dir of ['components', 'pages']) {
    for (const file of fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => f.endsWith('.vue'))) {
      for (const [, attrs] of read(`${ dir }/${ file }`).matchAll(/<UiIconButton\b([^>]*?)\/?>/g)) {
        if (/\ssize="bar"/.test(attrs) && /\s:?pulse="/.test(attrs)) {
          out.push([attrs.match(/data-testid="([^"]+)"/)?.[1], /\sbar-pulse(?:[\s=]|$)/.test(attrs)]);
        }
      }
    }
  }

  return out.sort();
}

test('the bar\'s pulsing buttons are the bell, Ask and a phone\'s ☰, and each asks to breathe there', () => {
  assert.deepEqual(barPulsers(), [['dev-ask', true], ['dev-drawer-toggle', true], ['dev-inbox-bell', true]]);
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /<UiIconButton\n\s+:icon="drawer \? 'icon-close' : 'icon-menu'"\n\s+size="bar"\n\s+:pulse="brandPulse && !drawer"\n\s+bar-pulse\n/, 'while what the menu holds is unseen, until the drawer is opened');
  assert.match(shell, /\s+:pulse="!narrow && assistantBadge\.pulse"\n\s+bar-pulse\n[\s\S]{0,200}:aria-expanded="\(narrow \? conversations : drawerLive\.open\) \? 'true' : 'false'"[\s\S]{0,120}data-testid="dev-ask"/, 'the Assistant, on a desktop, while a message is unseen');
  assert.match(read('components/InboxBell.vue'), /\s+:pulse="pulse"\n\s+bar-pulse\n[\s\S]{0,120}:aria-expanded="inbox\.open \? 'true' : 'false'"[\s\S]{0,80}data-testid="dev-inbox-bell"/, 'the bell, while an item is unseen');
});

test('a phone\'s ☰ breathes as the desktop\'s menu button does: the tint and halo, its glyph in the accent', () => {
  const toggle = rendered({ icon: 'icon-menu', size: 'bar', pulse: true, barPulse: true, 'aria-expanded': 'false' });

  assert.deepEqual(pulseOf(toggle, PHONE), { animation: BREATHES, tint: true, color: 'var(--dev-accent)' });
  const brand = styleOf('ui/base/UiBrandButton.vue');

  assert.match(brand, new RegExp(`\\.ui-brand-button--pulse\\[${ SCOPE }\\] \\{\\s+animation: ${ BREATHES.replace(/[()]/g, '\\$&') };`), 'the same breath as the desktop\'s');
  const tokens = read('design/tokens.css');
  const frames = tokens.slice(tokens.indexOf('@keyframes dev-unseen-bar'), tokens.indexOf('@keyframes dev-halo'));

  assert.match(frames, /50% \{\n\s+background-color: color-mix\(in srgb, var\(--dev-accent\) 18%, transparent\);\n\s+box-shadow:\s+0 0 0 3px/, 'whose tint is a background the bar does not hide');

  const open = rendered({ icon: 'icon-close', size: 'bar', pulse: true, barPulse: true, 'aria-expanded': 'true' });

  assert.equal(pulseOf(open, PHONE).animation, 'none', 'open, it is a button in its normal state');
  const quiet = rendered({ icon: 'icon-menu', size: 'bar', pulse: false, barPulse: true, 'aria-expanded': 'false' });

  assert.deepEqual(pulseOf(quiet, PHONE), { animation: 'none', tint: true, color: 'var(--muted)' }, 'with nothing unseen, nothing behind it');
});

test('under reduced motion the ☰ is a still tint with an accent edge, as the desktop\'s is', () => {
  const toggle = rendered({ icon: 'icon-menu', size: 'bar', pulse: true, barPulse: true, 'aria-expanded': 'false' });
  const won = computed(toggle, { ...PHONE, reducedMotion: true });

  assert.equal(won.animation.value, 'none');
  assert.equal(won['background-color'].important, false);
  assert.equal(won['background-color'].value, 'color-mix(in srgb, var(--dev-accent) 14%, transparent)');
  assert.equal(won['box-shadow'].value, 'inset 0 0 0 1px var(--dev-accent)');
});

test('the bell and Ask breathe as the ☰ does, each still once what it opens is open; a bar button that does not ask stays still', () => {
  const DESKTOP = { ...PHONE, width: 1440 };

  for (const [name, props] of [['the bell', { icon: 'icon-notify-bell', badge: 2 }], ['Ask', { tone: 'muted' }]]) {
    const closed = rendered({
      ...props, size: 'bar', pulse: true, barPulse: true, active: false, 'aria-expanded': 'false',
    });

    assert.deepEqual(pulseOf(closed, DESKTOP), { animation: BREATHES, tint: true, color: 'var(--dev-accent)' }, `${ name } breathes`);
    const open = rendered({
      ...props, size: 'bar', pulse: true, barPulse: true, active: true, 'aria-expanded': 'true',
    });

    assert.equal(pulseOf(open, DESKTOP).animation, 'none', `${ name } open is a button in its normal state`);
  }
  assert.deepEqual(pulseOf(rendered({ icon: 'icon-x', size: 'bar', pulse: true, 'aria-expanded': 'false' }), DESKTOP), { animation: 'none', tint: false, color: 'var(--muted)' }, 'one that does not ask');
  assert.equal(pulseOf(rendered({ icon: 'icon-x', size: 'md', pulse: true }), PHONE).animation, BREATHES, 'a pulse off the bar breathes, as ever');
});

/** One of a component's own members (a computed, watcher or method from `head`), with `names` given to it. */
function member(file, head, names = {}) {
  const src = read(file);
  const at = src.indexOf(`\n    ${ head }`);

  assert.ok(at >= 0, `${ file } has ${ head }`);
  const body = src.slice(src.indexOf('(', at), src.indexOf('\n    },', at) + 6);

  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(names), `return function ${ body }`)(...Object.values(names));
}

test('the bell breathes until its panel has been open 800ms; open, it is still, and a stray press leaves it breathing', () => {
  const items = [{ id: 'credential', group: 'needs', fp: 'a', title: 'Renew' }, { id: 'announcement-x', group: 'fyi', fp: 'x:1', title: 'News' }];
  let marks = {};
  const timers = [];
  const names = {
    setTimeout: (fn, ms) => timers.push([fn, ms]), clearTimeout: () => undefined, inboxSheetShown: () => undefined, document: { activeElement: null },
    // What markInboxRead keeps for what the open panel shows (inbox.ts): each item seen at its fingerprint.
    markInboxRead: () => {
      marks = Object.fromEntries(items.map((item) => [item.id, inboxStateMark(marks[item.id], item, 'seen', 1)]));
    },
  };
  const pulse = member('components/InboxBell.vue', 'pulse() {');
  const opened = member('components/InboxBell.vue', '\'inbox.open\'(open) {', names);
  const bell = {
    inbox: { ready: true, open: false }, get view() { return inboxView(items, marks); }, narrow: false, measureGap: () => undefined, $refs: {},
  };
  const drawn = () => pulseOf(rendered({
    icon: 'icon-notify-bell', size: 'bar', pulse: pulse.call(bell), barPulse: true, active: bell.inbox.open, 'aria-expanded': bell.inbox.open ? 'true' : 'false',
  }), { ...PHONE, width: 1440 }).animation;

  assert.equal(drawn(), BREATHES, 'two unseen');
  // A stray press: open and shut before 800ms, so nothing is seen.
  bell.inbox.open = true;
  opened.call(bell, true);
  assert.equal(drawn(), 'none', 'open, still');
  bell.inbox.open = false;
  opened.call(bell, false);
  timers.filter(([, ms]) => ms === 800).forEach(([fn]) => fn());
  assert.equal(drawn(), BREATHES, 'shut too soon: still unseen');
  timers.length = 0;
  // Open 800ms: seen, and it does not breathe again once closed.
  bell.inbox.open = true;
  opened.call(bell, true);
  assert.deepEqual(timers.map(([, ms]) => ms), [800]);
  timers[0][0]();
  bell.inbox.open = false;
  opened.call(bell, false);
  assert.equal(drawn(), 'none', 'seen');
  items.push({ id: 'vpn', group: 'needs', fp: 'v', title: 'Sign in' });
  assert.equal(drawn(), BREATHES, 'something new');
});

test('the Assistant\'s feed is seen once it has been in front of the person 800ms, which ends its pulse', () => {
  const timers = [];
  const seen = [];
  const feedSeen = member('components/AgentPanel.vue', 'feedSeen(now) {', {
    setTimeout: (fn, ms) => timers.push([fn, ms]), clearTimeout: () => undefined, markAssistantSeen: (shown) => seen.push(shown),
  });
  const panel = { freshKeys: {}, feedView: { shown: ['m1'] } };

  feedSeen.call(panel, 'm1');
  assert.deepEqual(timers.map(([, ms]) => ms), [800]);
  timers[0][0]();
  assert.deepEqual(seen, [['m1']]);
  assert.match(read('assistant-feed.mjs'), /pulse: visible\.some\(\(m\) => m\.unseen && !m\.resolvedAt\)/, 'and the badge pulses only while one is unseen');
});

test('the catalog says what barPulse is for, as it says of every prop', () => {
  const entry = JSON.parse(read('ui/catalog.json')).base.UiIconButton;

  assert.ok(entry.props.includes('barPulse'));
  assert.match(entry.purpose, /still at `size="bar"` unless `barPulse` \(the bell, the Assistant, a phone's Workbench menu button\)/);
});
