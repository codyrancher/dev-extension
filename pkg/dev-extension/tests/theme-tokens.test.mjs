/**
 * The theme tokens, evaluated from the token files the way a browser computes them, against Rancher's own
 * light and dark base colors (2026-11-27). The palette is the design consult's (approved by the person):
 * every value it sets is asserted as set, and every pair in its tables is held to its contrast, so a
 * token edit that breaks either fails here before it reaches a page. e2e/theme-contrast.mjs measures the
 * pages themselves.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseColor, mix, over, contrast, hsl, toHex, declarationsFor, tokenResolver,
} from './theme-math.mjs';
import {
  TERMINAL_ANSI, TERMINAL_MIN_CONTRAST, terminalTheme, ANSI_NAMES,
} from '../terminal-theme.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

/**
 * Rancher's base colors as the shell computes them on `body.theme-light` and `body.theme-dark`
 * (node_modules/@rancher/shell/assets/styles/themes/_light.scss and _dark.scss, shell 3.0.11), read from
 * a page's computed style on 2026-11-27. A shell upgrade that moves them is a reason to read them again.
 */
const RANCHER = {
  light: {
    '--body-bg': '#ffffff', '--body-text': '#141419', '--box-bg': '#f4f5fa', '--muted': '#6f6f8b', '--border': '#dcdee7',
    '--input-border': '#dcdee7', '--link': '#3458a8', '--primary': '#2f68df', '--success': '#007032', '--warning': '#ffe47a',
    '--error': '#b13333', '--info': '#1f67db', '--terminal-bg': '#ffffff', '--terminal-text': '#141419',
    '--terminal-cursor': '#ffe47a', '--terminal-selection': 'rgba(61, 152, 211, .5)', '--nav-hover': '#eef0f4',
  },
  dark: {
    '--body-bg': '#25282f', '--body-text': '#fffafa', '--box-bg': '#171c22', '--muted': '#8f8f9c', '--border': '#38404b',
    '--input-border': '#627084', '--link': '#9bbffd', '--primary': '#2f68df', '--success': '#007032', '--warning': '#ffe47a',
    '--error': '#b13333', '--info': '#1f67db', '--terminal-bg': '#171c22', '--terminal-text': '#fffafa',
    '--terminal-cursor': '#ffe47a', '--terminal-selection': 'rgba(61, 152, 211, .5)', '--nav-hover': '#3b404c',
  },
};

/** The consult's values (its sections 1-4, 9 and 11). Dark statuses are its 3.2 table: today's formulas, resolved. */
const CONSULT = {
  light: {
    '--status-done': '#317652', '--status-working': '#4e6694', '--status-input': '#8a620c', '--status-attention': '#8a620c',
    '--status-asking': '#b63e03', '--status-waiting': '#795689', '--status-error': '#a14445', '--status-idle': '#646573',
    '--status-info': '#3b6998',
    '--dev-text-secondary': '#3f4050', '--dev-control-border': '#82838a', '--dev-row-hover': '#f2f3f7', '--dev-row-current': '#eef0f4',
    '--dev-tint-selected': '#ebeef6',
    '--dev-code-text': '#141419', '--dev-code-comment': '#61617a', '--dev-code-keyword': '#83349a', '--dev-code-string': '#2f6e1f',
    '--dev-code-number': '#925000', '--dev-code-title': '#145cb0', '--dev-code-attr': '#a12f35', '--dev-code-meta': '#006c76',
    '--dev-code-lineno': '#61617a', '--dev-code-add-bg': '#dce8e6', '--dev-code-del-bg': '#ede2e6', '--dev-code-hl-bg': '#dde2f0',
    muted: '#61617a',
  },
  dark: {
    '--status-done': '#73ae8c', '--status-working': '#c8dafc', '--status-input': '#ffeeb4', '--status-attention': '#ffeeb4',
    '--status-asking': '#f97316', '--status-waiting': '#c9a9d4', '--status-error': '#d48d8d', '--status-idle': '#c1bfc6',
    '--status-info': '#84a9e9',
    '--dev-text-secondary': '#d3d1d8', '--dev-control-border': '#747e8f', '--dev-row-hover': '#2b2f37', '--dev-row-current': '#2f333b',
    '--dev-tint-selected': '#363d4c',
    '--dev-code-text': '#fffafa', '--dev-code-comment': '#a0a0ad', '--dev-code-keyword': '#cb84e1', '--dev-code-string': '#98c379',
    '--dev-code-number': '#d19a66', '--dev-code-title': '#61afef', '--dev-code-attr': '#e88288', '--dev-code-meta': '#56b6c2',
    '--dev-code-lineno': '#a0a0ad', '--dev-code-add-bg': '#142924', '--dev-code-del-bg': '#2e1f25', '--dev-code-hl-bg': '#293341',
    muted: '#a0a0ad',
  },
};

const TOKENS = read('design/tokens.css');
const CODE = read('design/code-tokens.css');
const DEV_SCOPE = '.dev-root';

/** The custom properties on `body` in `theme`, as one element: Rancher's, then `body`'s, then the theme's (more specific). */
function bodyLayer(theme) {
  return {
    ...RANCHER[theme],
    ...declarationsFor(TOKENS, 'body'),
    ...declarationsFor(CODE, 'body'),
    ...declarationsFor(TOKENS, `body.theme-${ theme }`),
    ...declarationsFor(CODE, `body.theme-${ theme }`),
  };
}

/** A Dev surface (`.dev-root` and its siblings) in `theme`, under the body. */
function devLayer(theme) {
  return { ...declarationsFor(TOKENS, DEV_SCOPE), ...declarationsFor(TOKENS, `body.theme-${ theme } ${ DEV_SCOPE }`) };
}

/** Resolvers for the body and a Dev surface in each theme, and every ground the consult measures on. */
function theme(name) {
  const body = tokenResolver([bodyLayer(name)]);
  const dev = tokenResolver([bodyLayer(name), devLayer(name)]);
  const bg = body.token('--body-bg');
  const box = body.token('--box-bg');
  // A person's own chat turn: the accent at 12% (Box tone `accent`), over the page in light and the drawer's card in dark.
  const bubble = over(mix(body.token('--dev-accent'), 12, [0, 0, 0, 0], null), name === 'light' ? bg : box);

  return {
    name,
    body,
    dev,
    bg,
    box,
    grounds: {
      page: bg, box, 'current row': body.token('--dev-row-current'), 'hovered row': body.token('--dev-row-hover'), bubble,
    },
  };
}

const THEMES = { light: theme('light'), dark: theme('dark') };
const STATUS = ['--status-working', '--status-input', '--status-attention', '--status-info', '--status-done', '--status-idle', '--status-error', '--status-waiting', '--status-asking'];

/** Assert `fg` reaches `min` on every ground in `grounds`, naming the pair that does not. */
function reaches(label, fg, grounds, min) {
  for (const [where, ground] of Object.entries(grounds)) {
    const r = contrast(fg, ground);

    assert.ok(r >= min, `${ label } ${ toHex(over(fg, ground)) } on ${ where } ${ toHex(ground) } is ${ r.toFixed(2) }:1, under ${ min }:1`);
  }
}

test('the tokens are the consult\'s values, in both themes', () => {
  for (const t of Object.values(THEMES)) {
    for (const [name, want] of Object.entries(CONSULT[t.name])) {
      if (name === 'muted') {
        continue;
      }
      const got = t.body.token(name);

      assert.ok(got, `${ name } resolves in ${ t.name }`);
      assert.equal(toHex(got), want, `${ t.name } ${ name }`);
    }
    // Muted text is Dev's own inside Dev's surfaces; Rancher's pages keep Rancher's.
    assert.equal(toHex(t.dev.token('--muted')), CONSULT[t.name].muted, `${ t.name } --muted inside Dev`);
    assert.equal(toHex(t.body.token('--muted')), RANCHER[t.name]['--muted']);
    assert.equal(toHex(t.dev.token('--nav-hover')), CONSULT[t.name]['--dev-row-hover'], `${ t.name } --nav-hover inside Dev is the row hover`);
  }
});

test('dark statuses are today\'s formulas: each state color pulled toward the text', () => {
  const t = THEMES.dark;
  const text = t.body.token('--body-text');
  const was = {
    '--status-working': mix(t.body.token('--link'), null, text, 45),
    '--status-input':   mix(t.body.token('--warning'), null, text, 45),
    '--status-info':    mix(t.body.token('--info'), null, text, 45),
    '--status-done':    mix(t.body.token('--success'), null, text, 45),
    '--status-idle':    mix(t.body.token('--muted'), null, text, 45),
    '--status-error':   mix(t.body.token('--error'), null, text, 45),
    '--status-waiting': mix(parseColor('#a877bd'), null, text, 38),
    '--status-asking':  parseColor('#f97316'),
  };

  for (const [name, color] of Object.entries(was)) {
    assert.equal(toHex(t.body.token(name)), toHex(color), `${ name } changed in dark`);
  }
  // Formulas in dark, hex in light: the light block is what sets values.
  assert.match(declarationsFor(TOKENS, 'body')['--status-done'], /^color-mix\(/);
});

test('every status is 4.5:1 on the page, a card, the current and hovered rows and a chat turn of yours, and on its own badge', () => {
  for (const t of Object.values(THEMES)) {
    const fill = parseFloat({ ...declarationsFor(TOKENS, 'body'), ...declarationsFor(TOKENS, `body.theme-${ t.name }`) }['--dev-badge-fill']);

    assert.equal(fill, 10);
    for (const name of STATUS) {
      const c = t.body.token(name);

      reaches(`${ t.name } ${ name }`, c, { ...t.grounds, 'its badge': mix(c, fill, t.bg, null) }, 4.5);
    }
  }
});

test('no words are in Rancher\'s error color, too dark on a dark page to read: Delete and Remove in a menu are in --status-error', () => {
  const files = fs.readdirSync(PKG, { recursive: true }).filter((file) => /\.(vue|css)$/.test(file) && !/(^|\/)(node_modules|dist|tests)\//.test(file));
  const dark = files.filter((file) => /(?<![-\w])color:\s*var\(--error\)/.test(read(file)));

  assert.ok(files.length > 300, 'every component is read');
  assert.deepEqual(dark, []);
  for (const t of Object.values(THEMES)) {
    // A menu's hovered row is in Rancher's --accent-btn, its primary at 15%.
    reaches(`${ t.name } --status-error`, t.body.token('--status-error'), { menu: t.bg, 'hovered row': over(mix(t.body.token('--primary'), 15, [0, 0, 0, 0], null), t.bg) }, 4.5);
  }
  assert.ok(contrast(THEMES.dark.body.token('--error'), THEMES.dark.bg) < 3);
});

test('light statuses are one family of soft mid-tones: no near-black, the same lightness', () => {
  const lightness = STATUS.map((name) => hsl(THEMES.light.body.token(name)).l);

  for (const l of lightness) {
    assert.ok(l >= 25, `HSL lightness ${ l.toFixed(1) }% is near-black`);
  }
});

test('muted and secondary text are 4.5:1 on every ground, in both themes', () => {
  for (const t of Object.values(THEMES)) {
    reaches(`${ t.name } --muted (Dev)`, t.dev.token('--muted'), t.grounds, 4.5);
    reaches(`${ t.name } --dev-text-secondary`, t.body.token('--dev-text-secondary'), { ...t.grounds, 'selected tint': t.body.token('--dev-tint-selected') }, 4.5);
  }
  // A quiet word inside a selected chip is the secondary tier: dark's muted is 4.2:1 on the selected tint.
  assert.match(read('ui/base/UiChip.vue'), /&--selected \{\n\s+--muted:\s+var\(--dev-text-secondary\);/);
});

test('a control\'s boundary is 3:1 on the page, a card, the current row and a chat turn of yours, and Rancher\'s inputs take it inside Dev', () => {
  for (const t of Object.values(THEMES)) {
    const { page, box, bubble } = t.grounds;

    reaches(`${ t.name } --dev-control-border`, t.body.token('--dev-control-border'), {
      page, box, 'current row': t.grounds['current row'], bubble,
    }, 3);
    assert.equal(toHex(t.dev.token('--input-border')), toHex(t.body.token('--dev-control-border')));
  }
  for (const file of ['ui/base/UiChip.vue', 'ui/base/UiInput.vue', 'ui/base/UiTextarea.vue', 'ui/base/UiCombobox.vue']) {
    assert.match(read(file), /border(-bottom)?:\s+1px solid var\(--dev-control-border\)/, `${ file } draws its boundary in the control token`);
  }
  assert.match(read('ui/layout/Card.vue'), /button\.dev-card \{\n\s+border-color:\s+var\(--dev-control-border\);/, 'a card that is a button has a control\'s edge');
});

test('a filled button\'s label is 4.5:1 on its fill, and a selected chip\'s on the selected tint, in both themes', () => {
  for (const t of Object.values(THEMES)) {
    const ink = t.body.token('--dev-on-accent');

    for (const fill of ['--primary', '--primary-hover-bg', '--primary-active-bg']) {
      reaches(`${ t.name } --dev-on-accent on ${ fill }`, ink, { [fill]: t.dev.token(fill) }, 4.5);
    }
    reaches(`${ t.name } --dev-accent on the selected tint`, t.body.token('--dev-accent'), { selected: t.body.token('--dev-tint-selected') }, 4.5);
  }
  // The label of a filled button is a UiText more often than not: it takes the button's ink.
  assert.match(read('ui/base/UiText.vue'), /&--tone-default\s+\{ color: inherit; \}/);
});

test('badges and tab counts are an opaque fill of their color with the color as ink, and no per-theme patches', () => {
  for (const file of ['ui/base/UiBadge.vue', 'ui/base/UiTabBar.vue']) {
    assert.match(read(file), /var\(--dev-badge-fill\), var\(--body-bg\)\)/, `${ file } fills opaquely`);
  }
  assert.match(read('ui/base/UiBadge.vue'), /color:\s+var\(--ui-badge-tint\);/);
  assert.doesNotMatch(read('ui/base/UiBadge.vue'), /body\.theme-light/);
});

test('the current row: its ground, a 3px accent bar and a weight-600 name, in the nav and the file tree', () => {
  const nav = read('ui/base/UiNavItem.vue');

  assert.match(nav, /&--current \{\n\s+background: var\(--dev-row-current, var\(--nav-hover\)\);\n\s+box-shadow: inset 3px 0 0 var\(--dev-accent\);/);
  assert.match(nav, /\.ui-nav-item__name \{\n\s+font-weight: 600;/);
  assert.match(read('ui/code/UiTreeItem.vue'), /&--current \{\n\s+background:\s+var\(--dev-row-current\);[\s\S]{0,120}box-shadow:\s+inset 3px 0 0 var\(--dev-accent\);/);
});

test('a chip in any color of Strata\'s label palette reads at 4.5:1 and its edge at 3:1, in both themes', () => {
  const palette = read('strata/colors.ts').match(/#[0-9a-f]{6}/gi);

  assert.ok(palette.length >= 15);
  for (const t of Object.values(THEMES)) {
    const raw = { ...declarationsFor(TOKENS, 'body'), ...declarationsFor(TOKENS, `body.theme-${ t.name }`) };
    const inkMix = parseFloat(raw['--dev-tint-ink-mix']);
    const edge = parseFloat(raw['--dev-tint-edge']);

    for (const hexColor of palette) {
      const c = parseColor(hexColor);

      for (const [where, g] of Object.entries({ page: t.grounds.page, box: t.grounds.box })) {
        reaches(`${ t.name } ${ hexColor } chip text`, mix(c, null, t.body.token('--body-text'), inkMix), { [where]: over(mix(c, 16, [0, 0, 0, 0], null), g) }, 4.5);
        reaches(`${ t.name } ${ hexColor } chip edge`, mix(c, edge, t.body.token('--dev-control-border'), null), { [where]: g }, 3);
      }
    }
  }
});

test('a badge in any color GitHub gives a label reads at 4.5:1, its scope too, in both themes', () => {
  const badge = read('ui/base/UiBadge.vue');

  assert.match(badge, /color:\s+color-mix\(in srgb, var\(--ui-badge-color\), var\(--body-text\) var\(--dev-label-ink-mix\)\);/);
  const fills = [...badge.matchAll(/calc\(var\(--dev-badge-fill\) \* ([\d.]+)\)/g)].map((m) => Number(m[1]));

  assert.deepEqual(fills, [1.6, 3.5]);
  for (const t of Object.values(THEMES)) {
    const raw = { ...declarationsFor(TOKENS, 'body'), ...declarationsFor(TOKENS, `body.theme-${ t.name }`) };

    for (const hexColor of ['#000000', '#b60205', '#d73a4a', '#0e8a16', '#5319e7', '#8b008b', '#0052cc', '#fbca04', '#ededed', '#ffffff']) {
      const c = parseColor(hexColor);
      const ink = mix(c, null, t.body.token('--body-text'), parseFloat(raw['--dev-label-ink-mix']));

      for (const times of fills) {
        reaches(`${ t.name } ${ hexColor }`, ink, { [`a fill of ${ times }`]: mix(c, parseFloat(raw['--dev-badge-fill']) * times, t.bg, null) }, 4.5);
      }
    }
  }
});

test('Rancher\'s CodeMirror is in the one syntax palette inside Dev, past its own theme\'s rules', () => {
  const css = CODE.slice(CODE.indexOf('body .dev-root')).replace(/\/\*[\s\S]*?\*\//g, '');

  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i);
  assert.match(css, /body \.dev-root \.CodeMirror,/, 'or its own theme, loaded later, keeps the ground');
  for (const [cls, token] of [['CodeMirror-linenumber', 'lineno'], ['cm-comment', 'comment'], ['cm-keyword', 'keyword'], ['cm-string', 'string'], ['cm-atom', 'number'], ['cm-builtin', 'title'], ['cm-variable-2', 'attr'], ['cm-meta', 'meta']]) {
    assert.match(css, new RegExp(`\\.dev-root \\.CodeMirror [^{}]*\\.${ cls }\\b[^{}]*\\{ color: var\\(--dev-code-${ token }\\); \\}`), cls);
  }
});

test('a banner\'s words are the page\'s text inside Dev, in both themes', () => {
  const dev = declarationsFor(TOKENS, DEV_SCOPE);

  assert.equal(dev['--warning-banner-text'], 'var(--body-text)');
  assert.equal(dev['--error-banner-text'], 'var(--body-text)');
});

test('every syntax token is 4.5:1 over the code, the page, both diff rows and the highlighted line, in both themes', () => {
  const INKS = ['--dev-code-text', '--dev-code-comment', '--dev-code-keyword', '--dev-code-string', '--dev-code-number', '--dev-code-title',
    '--dev-code-attr', '--dev-code-meta', '--dev-code-add-ink', '--dev-code-del-ink', '--dev-code-lineno'];

  for (const t of Object.values(THEMES)) {
    const grounds = {
      code:        t.body.token('--dev-code-bg'),
      page:        t.bg,
      'added row':   t.body.token('--dev-code-add-bg'),
      'removed row': t.body.token('--dev-code-del-bg'),
      highlighted: t.body.token('--dev-code-hl-bg'),
    };

    for (const ink of INKS) {
      reaches(`${ t.name } ${ ink }`, t.body.token(ink), grounds, 4.5);
    }
  }
});

test('one syntax palette: UiCodeLines, highlight.js and Strata map the same classes to the same tokens, with no colors of their own', () => {
  /** `{ 'hljs-keyword': '--dev-code-keyword', ... }` from a stylesheet's rules. */
  const mapping = (css) => {
    const out = {};
    const rule = /([^{}]+)\{\s*color:\s*var\((--dev-code-[a-z-]+)\)/g;
    let m;

    while ((m = rule.exec(css.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')))) {
      for (const cls of m[1].match(/hljs-[a-z_-]+/g) || []) {
        out[cls] = m[2];
      }
    }

    return out;
  };
  const lines = mapping(read('ui/code/UiCodeLines.vue'));
  const hljs = mapping(read('components/hljs-theme.scss'));
  const strata = mapping(read('strata/strata.css'));

  for (const m of [hljs, strata]) {
    delete m['hljs-addition'];
    delete m['hljs-deletion'];
  }
  assert.equal(Object.keys(lines).length, 27);
  assert.deepEqual(hljs, lines);
  assert.deepEqual(strata, lines);
  // The consult's roles: keys in cyan, variables in red, names with the titles.
  assert.equal(lines['hljs-attr'], '--dev-code-meta');
  assert.equal(lines['hljs-variable'], '--dev-code-attr');
  assert.equal(lines['hljs-name'], '--dev-code-title');
  assert.equal(lines['hljs-literal'], '--dev-code-number');
  for (const file of ['components/hljs-theme.scss', 'strata/strata.css']) {
    const css = read(file).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');

    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `${ file } has a color of its own`);
  }
});

test('the terminal: the consult\'s palettes, its text and every ANSI color reading on its ground, and a 4.5:1 floor', () => {
  assert.deepEqual(TERMINAL_ANSI.light, ['#1f2328', '#b4262f', '#2f6e1f', '#7a5800', '#145cb0', '#83349a', '#006c76', '#5f6470',
    '#767b86', '#c9363f', '#3c8a2c', '#9a6c00', '#2f74d0', '#9d48b8', '#0b8794', '#8b909a']);
  assert.deepEqual(TERMINAL_ANSI.dark, ['#4b5263', '#e8848b', '#98c379', '#e5c07b', '#61afef', '#cf8ae3', '#56b6c2', '#d5d6db',
    '#7f8591', '#f0a0a5', '#b4d99a', '#f0d396', '#8fc6f5', '#dcaaeb', '#86d0d9', '#fffafa']);
  assert.equal(TERMINAL_MIN_CONTRAST, 4.5);
  for (const t of Object.values(THEMES)) {
    const xt = terminalTheme(t.name, (prop) => {
      const c = t.body.token(prop);

      return c ? (c[3] < 1 ? `rgba(${ c.slice(0, 3).map(Math.round).join(', ') }, ${ c[3] })` : toHex(c)) : '';
    });
    const ground = parseColor(xt.background);

    assert.equal(xt.background, t.name === 'light' ? '#ffffff' : '#171c22');
    reaches(`${ t.name } terminal text`, parseColor(xt.foreground), { terminal: ground }, 4.5);
    reaches(`${ t.name } terminal cursor`, parseColor(xt.cursor), { terminal: ground }, 3);
    assert.equal(xt.cursor, toHex(t.body.token('--dev-accent')));
    assert.equal(xt.selectionBackground, t.name === 'light' ? '#d6deee' : '#3c4a5f');
    assert.equal(ANSI_NAMES.filter((n) => xt[n]).length, 16);
    TERMINAL_ANSI[t.name].forEach((color, i) => {
      // Light: the normal eight at 4.5, the bright eight at 3. Dark: all but black, which is a background color, at 4.5.
      const min = t.name === 'light' ? (i < 8 ? 4.5 : 3) : (i === 0 ? 1 : 4.5);

      reaches(`${ t.name } ANSI ${ i } (${ ANSI_NAMES[i] })`, parseColor(color), { terminal: ground }, min);
    });
  }
});

test('the pod terminal follows the theme live, with the contrast floor, through terminal-theme.mjs', () => {
  const src = read('components/PodTerminal.vue');

  assert.match(src, /theme:\s+pageTerminalTheme\(\),/);
  assert.match(src, /terminal\.options\.minimumContrastRatio = TERMINAL_MIN_CONTRAST;/);
  assert.match(src, /this\.stopTheme = watchTerminalTheme\(\(theme\) => \{\n\s+terminal\.options\.theme = theme;/);
  assert.match(src, /this\.stopTheme\?\.\(\);/);
  assert.doesNotMatch(src, /color\('--terminal-bg'\)/);
});

test('shadows and the scrim are the consult\'s, per theme, and no component draws its own', () => {
  const dark = declarationsFor(TOKENS, 'body');
  const light = declarationsFor(TOKENS, 'body.theme-light');

  assert.equal(dark['--dev-shadow-card'], 'none');
  assert.equal(dark['--dev-shadow-popover'], '0 8px 24px rgba(0, 0, 0, .3)');
  assert.equal(dark['--dev-shadow-modal'], '0 10px 40px rgba(0, 0, 0, .4)');
  assert.equal(dark['--dev-shadow-toast'], '0 8px 24px rgba(0, 0, 0, .5)');
  assert.equal(dark['--dev-scrim'], 'rgba(0, 0, 0, .6)');
  assert.equal(light['--dev-shadow-card'], '0 1px 2px rgba(20, 20, 25, .06)');
  assert.equal(light['--dev-shadow-popover'], '0 8px 24px rgba(20, 20, 25, .12), 0 1px 3px rgba(20, 20, 25, .08)');
  assert.equal(light['--dev-shadow-modal'], '0 10px 40px rgba(20, 20, 25, .18), 0 2px 8px rgba(20, 20, 25, .06)');
  assert.equal(light['--dev-shadow-toast'], '0 8px 24px rgba(20, 20, 25, .16)');
  assert.equal(light['--dev-scrim'], 'rgba(20, 20, 25, .45)');
  for (const file of ['components/DevModal.vue', 'components/DevPopover.vue', 'ui/base/UiToast.vue']) {
    assert.doesNotMatch(read(file).replace(/\/\/[^\n]*/g, ''), /rgba\(\s*\d/, `${ file } has a literal rgba()`);
  }
  assert.match(read('ui/base/UiToast.vue'), /box-shadow:\s+var\(--dev-shadow-toast\);/);
  assert.match(read('components/DevModal.vue'), /--dm-veil:\s+var\(--dev-scrim\);/);
});

test('one focus ring, the accent offset 2px, and nothing in Dev rings with Rancher\'s --outline', () => {
  const body = declarationsFor(TOKENS, 'body');

  assert.equal(body['--dev-focus-ring'], '2px solid var(--dev-accent)');
  assert.equal(body['--dev-focus-offset'], '2px');
  assert.match(read('design/mobile.css'), /outline:\s+var\(--dev-focus-ring\);\n\s+outline-offset: var\(--dev-focus-offset\);/);
  // Rancher's components inside Dev ring in the accent too.
  for (const t of Object.values(THEMES)) {
    for (const name of ['--outline', '--primary-keyboard-focus']) {
      assert.equal(toHex(t.dev.token(name)), toHex(t.body.token('--dev-accent')), `${ t.name } ${ name } inside Dev`);
    }
  }
  const hits = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir)) {
      const abs = path.join(dir, name);

      if (/^(node_modules|tests|\.shell|\.live)$/.test(name)) {
        continue;
      }
      if (fs.statSync(abs).isDirectory()) {
        walk(abs);
      } else if (/\.(vue|css|scss)$/.test(name) && /var\(--outline\b/.test(fs.readFileSync(abs, 'utf8'))) {
        hits.push(path.relative(PKG, abs));
      }
    }
  };

  walk(PKG);
  assert.deepEqual(hits, []);
});

test('a row in a list that clips draws its focus ring inside itself, beside the current row\'s bar', () => {
  for (const file of ['ui/base/UiNavItem.vue', 'ui/base/UiMenuItem.vue']) {
    assert.match(read(file), /&:focus-visible \{\n\s+outline:\s+var\(--dev-focus-ring\);\n\s+outline-offset: -2px;/, `${ file } rings inside`);
  }
});

test('the unseen pulse breathes a tint and a halo until seen, never the words, and stills under reduced motion', () => {
  assert.equal(declarationsFor(TOKENS, 'body')['--dev-unseen-cycles'], 'infinite');
  const keyframes = (TOKENS.match(/@keyframes dev-(unseen|unseen-bar|halo) [\s\S]*?\n\}/g) || []).join('\n');

  assert.match(keyframes, /@keyframes dev-unseen \{/);
  assert.match(keyframes, /@keyframes dev-unseen-bar \{/);
  assert.match(keyframes, /@keyframes dev-halo \{/);
  assert.doesNotMatch(keyframes, /opacity|filter/);
  const brand = read('ui/base/UiBrandButton.vue');

  // A bar control breathes as a whole, never with a dot (nextup-cards-v3.md §4): the switcher and the bell.
  assert.match(brand, /&--pulse \{\n\s+animation: dev-unseen-bar 2\.4s ease-in-out var\(--dev-unseen-cycles\);/);
  assert.match(read('ui/base/UiIconButton.vue'), /&--pulse:not\(:disabled\) \{\n\s+color:\s+var\(--dev-accent\);\n\s+animation: dev-unseen-bar 2\.4s ease-in-out var\(--dev-unseen-cycles\);/);
  // No component keeps a pulse of its own that dims: the switcher, the nav row and the activity dot.
  for (const file of ['ui/base/UiBrandButton.vue', 'ui/base/UiIconButton.vue', 'ui/base/UiNavItem.vue', 'ui/base/UiMenuItem.vue', 'ui/base/UiDot.vue']) {
    const own = (read(file).match(/@keyframes[\s\S]*?\n\}/g) || []).join('\n');

    assert.doesNotMatch(own, /opacity/, `${ file } fades`);
    assert.doesNotMatch(read(file), /drop-shadow/, `${ file } glows its text`);
  }
  assert.match(read('ui/base/UiDot.vue'), /animation: dev-halo 1\.4s ease-out infinite;/);
});

test('a disabled outlined button keeps a control\'s edge inside Dev', () => {
  assert.match(TOKENS, /\.dev-root \.rc-button\.btn\.variant-secondary:disabled,[\s\S]{0,160}border-color: var\(--dev-control-border\);/);
});

test('the live note is said on "Dev Live": ↻ waiting, ⚠ in the error color failed, never a dot, and the badge fills are tokens', () => {
  const brand = read('ui/base/UiBrandButton.vue');

  assert.match(brand, /liveNote: \{\n\s+type:\s+String,/);
  assert.match(brand, /\/\\bfailed\\b\/i\.test\(this\.liveNote\) \? 'failed' : 'waiting'/);
  assert.match(brand, /'ui-brand-button--waiting': liveState === 'waiting'/);
  // "I still want this to pulse, I don't want to use the dot icon" (the person, 2026-11-27): no dot, pulsing or waiting.
  assert.doesNotMatch(brand, /::after|&__icon \{\n\s+position: relative;/);
  assert.match(brand, /&--failed &__label \{\n\s+color: var\(--status-error\);/);
  assert.match(brand, /\{\{ liveState === 'failed' \? '⚠' : '↻' \}\}/);
  assert.match(read('pages/DevShell.vue'), /:live-note="liveNote"/);
  const channel = read('channel.ts');

  assert.match(channel, /window\.dispatchEvent\(new CustomEvent\(LIVE_NOTE_EVENT, \{ detail: note \}\)\);/);
  assert.doesNotMatch(channel, /#b5179e|#d90429/);
  const body = declarationsFor(TOKENS, 'body');

  for (const [fill, ink] of [['--dev-live-fill', '--dev-on-fill'], ['--dev-failed-fill', '--dev-on-fill']]) {
    assert.ok(contrast(parseColor(body[ink]), parseColor(body[fill])) >= 4.5, `${ ink } on ${ fill }`);
  }
});
