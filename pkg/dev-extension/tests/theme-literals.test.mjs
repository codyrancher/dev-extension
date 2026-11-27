/**
 * No colors of their own in components (2026-11-27): a hex, `rgb()` or `hsl()` literal in a component's
 * styles is a color that does not follow the theme, which is how a light page grew dark islands. Colors
 * are tokens, defined per theme in the token files below; a component uses `var(--…)`.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Where colors are defined, per theme. */
const TOKEN_FILES = new Set(['design/tokens.css', 'design/code-tokens.css', 'design/studio.css', 'design/focus.css', 'strata/strata.css']);

/**
 * Literals that are not colors anybody sees: a mask's gradient is an alpha ramp, and `#000` in it means
 * "opaque", whatever the theme.
 */
const ALLOWED = [
  { file: 'design/mobile.css', text: 'linear-gradient(to right, #000 calc(100% - 28px), transparent)' },
];

const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?)\(/gi;

/** The styles of a file with comments and entities taken out: a `.vue` file's `<style>` blocks, a stylesheet whole. */
function styles(rel, src) {
  let css = rel.endsWith('.vue')
    ? [...src.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
    : src;

  css = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  for (const { file, text } of ALLOWED) {
    if (file === rel) {
      css = css.split(text).join('');
    }
  }

  return css;
}

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    if (/^(node_modules|tests|\.shell|\.live|dist|dist-pkg)$/.test(name)) {
      continue;
    }
    const abs = path.join(dir, name);

    if (fs.statSync(abs).isDirectory()) {
      walk(abs, out);
    } else if (/\.(vue|scss|css)$/.test(name)) {
      out.push(abs);
    }
  }

  return out;
}

test('components draw in tokens: no hex, rgb() or hsl() outside the token files', () => {
  const found = [];

  for (const abs of walk(PKG)) {
    const rel = path.relative(PKG, abs).split(path.sep).join('/');

    if (TOKEN_FILES.has(rel)) {
      continue;
    }
    const css = styles(rel, fs.readFileSync(abs, 'utf8'));

    for (const m of css.matchAll(LITERAL)) {
      const line = css.slice(0, m.index).split('\n').length;

      found.push(`${ rel }: "${ css.slice(Math.max(0, m.index - 20), m.index + 24).replace(/\s+/g, ' ').trim() }" (style line ${ line })`);
    }
  }
  assert.deepEqual(found, []);
});

test('the check catches what it is for', () => {
  assert.match(styles('x.vue', '<style>.a { color: #fff; }</style>'), LITERAL);
  assert.match(styles('x.scss', '.a { box-shadow: 0 1px rgba(0, 0, 0, .3); }'), LITERAL);
  // Comments and markup are not styles.
  assert.doesNotMatch(styles('x.vue', '<template>#1202</template><style>/* #fff */ .a { color: var(--x); } // #000\n</style>'), LITERAL);
});
