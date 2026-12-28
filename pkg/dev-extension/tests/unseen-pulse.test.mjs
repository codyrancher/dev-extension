// What the person has not seen breathes (a tint and halo, design/tokens.css): never a dot, and steady under reduced
// motion.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const PKG = new URL('..', import.meta.url).pathname;
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const vueFiles = (dir) => fs.readdirSync(path.join(PKG, dir), { recursive: true }).filter((f) => f.endsWith('.vue')).map((f) => path.join(dir, f));

/** Rules that paint a small accent disc out of nothing: an unseen dot. */
const dots = (css) => [...css.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1])
  .filter((rule) => /content: +'';/.test(rule) && /border-radius: +50%;/.test(rule) && /background: +var\(--dev-accent\);/.test(rule));

test('no component marks what is unseen with a dot', () => {
  assert.equal(dots('.x::after { content: \'\'; width: 6px; border-radius: 50%; background: var(--dev-accent); }').length, 1, 'the check catches one');
  const found = ['ui', 'components', 'pages'].flatMap(vueFiles).filter((file) => dots(read(file)).length);

  assert.deepEqual(found, []);
});

test('an unread notice\'s icon and a new row\'s glyph breathe over a steady tint', () => {
  const breathing = /background-color: color-mix\(in srgb, var\(--dev-accent\) 12%, transparent\);\n\s+animation: +dev-unseen 2\.4s ease-in-out var\(--dev-unseen-cycles\);/;

  for (const [file, rule] of [['ui/base/UiNoticeRow.vue', '&--unread {'], ['ui/base/UiListRow.vue', '.ui-list-row--marker & {']]) {
    const src = read(file);
    const at = src.indexOf(rule);

    assert.ok(at > 0, file);
    assert.match(src.slice(at, src.indexOf('}', at)), breathing, file);
  }
});
