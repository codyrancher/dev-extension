// Every glyph the page names is in Rancher's icon font: a name that is not draws an empty box, and nothing else says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FONT = path.join(PKG, '../../node_modules/@rancher/icons/style.css');
/** What the page is drawn from: not the services, the pods' own files, or what is generated from them. */
const NOT_PAGE = new Set(['node_modules', 'tests', 'dist', 'dev-api', 'agents-api', 'seed', 'e2e']);
/** Rancher's own helper class, which turns the glyph beside it. */
const NOT_A_GLYPH = new Set(['icon-spin']);

function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return NOT_PAGE.has(entry.name) ? [] : files(path.join(dir, entry.name));
    }

    return /\.(vue|ts|mjs|js)$/.test(entry.name) && !entry.name.includes('.generated.') ? [path.join(dir, entry.name)] : [];
  });
}

test('every icon the page names is one Rancher\'s font has', () => {
  const font = new Set([...fs.readFileSync(FONT, 'utf8').matchAll(/\.(icon-[a-z0-9_-]+):{1,2}before/g)].map((m) => m[1]));
  const missing = [];

  assert.ok(font.size > 100, 'the font was read');
  for (const file of files(PKG)) {
    const code = fs.readFileSync(file, 'utf8').replace(/<style[\s\S]*?<\/style>|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|^\s*\/\/.*$/gm, '');

    for (const [, name] of code.matchAll(/(?<![\w.-])(icon-[a-z0-9_-]+)(?=['" ])/g)) {
      if (!font.has(name) && !NOT_A_GLYPH.has(name)) {
        missing.push(`${ path.relative(PKG, file) }: ${ name }`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
