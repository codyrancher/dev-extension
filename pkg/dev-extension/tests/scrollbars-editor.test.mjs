// The scrollbars that show only while something scrolls (scrollbars.ts, design/scrollbars.css) mark the element being
// scrolled with a class. Inside an editor that is a change to the editor's DOM: ProseMirror drew a Strata table again
// the moment it began to scroll, so a swipe on a phone stopped after its first move and the table snapped back to its
// left edge (2026-11-19). Nothing inside an editor is marked; its scrollers show their thumb on hover instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('nothing inside an editor is marked while it scrolls', () => {
  assert.match(read('scrollbars.ts'), /if \(!el\?\.classList \|\| el\.closest\('\[contenteditable="true"\]'\)\) \{\n\s+return;\n\s+\}\n\s+el\.classList\.add\('dev-scrolling'\);/);
});

test('an editor\'s scrollers show their thumb on hover, and a Strata table scrolls inside the note', () => {
  assert.match(read('design/scrollbars.css'), /\.dev-root \[contenteditable="true"\] \*:hover, \.dev-modal \[contenteditable="true"\] \*:hover \{\n\s+scrollbar-color: var\(--scrollbar-thumb\) transparent;/);
  const css = read('strata/strata.css');
  const table = css.slice(css.indexOf('.strata-rich table {'), css.indexOf('}', css.indexOf('.strata-rich table {')));

  assert.match(table, /display: {13}block;/);
  assert.match(table, /width: {15}max-content;/);
  assert.match(table, /max-width: {11}100%;/);
  assert.match(table, /overflow-x: {10}auto;/);
  assert.match(css, /\.strata-rich td \{[\s\S]*?overflow-wrap: {2}normal;/);
});
