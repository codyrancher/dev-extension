// ── workspace design (2026-11-27) ── No feature file goes round the component library by import: Rancher's
// RcButton and Banner, and the library's SplitButton.vue and DevModal.vue by path, are taken from '../ui'
// (eslint/ui-library-rules.cjs checkLibraryImports, run by scripts/lint-ui.mjs). PrButton is retired, and
// UiButton's heights come from the tokens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { checkLibraryImports } = require(path.join(PKG, 'eslint', 'ui-library-rules.cjs'));
const catalog = JSON.parse(fs.readFileSync(path.join(PKG, 'ui', 'catalog.json'), 'utf8'));
const librarySources = new Set(Object.values({ ...catalog.layout, ...catalog.base }).map((entry) => entry.source));

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walk(full, out);
    } else if (/\.(vue|ts)$/.test(entry.name) && !entry.name.endsWith('.generated.ts')) {
      out.push(path.relative(PKG, full).replace(/\\/g, '/'));
    }
  }

  return out;
}

test('a planted import round the library fails the rule, each kind of it', () => {
  const planted = [
    "import { RcButton } from '@components/RcButton';",
    "import { Banner } from '@components/Banner';",
    "import SplitButton from './SplitButton.vue';",
    "import DevModal from '../DevModal.vue';",
  ].join('\n');
  const found = checkLibraryImports('components/Planted.vue', `<script>\n${ planted }\n</script>`);

  assert.equal(found.length, 4);
  assert.ok(found.every((v) => v.rule === 'dev-ui/import-from-ui'));
  assert.deepEqual(found.map((v) => v.line), [2, 3, 4, 5]);
  assert.match(found[0].message, /UiButton/);
  assert.match(found[3].message, /UiModal/);
});

test('the library itself, its catalog sources and a shim that says why are not feature files', () => {
  const src = "import { RcButton } from '@components/RcButton';";

  assert.deepEqual(checkLibraryImports('ui/base/UiButton.vue', src), []);
  assert.deepEqual(checkLibraryImports('components/DevModal.vue', src, librarySources), []);
  assert.deepEqual(checkLibraryImports('components/focus/card-modules.ts', `${ src } // ui-lint-allow: a card asks for it by name`), []);
  assert.deepEqual(checkLibraryImports('components/Fine.vue', "import { UiModal as DevModal, UiButton } from '../ui';"), []);
});

test('no feature file in the package imports round the library', () => {
  const files = ['components', 'pages', 'edit', 'list', 'detail'].flatMap((dir) => walk(path.join(PKG, dir)));
  const violations = files.flatMap((rel) => checkLibraryImports(rel, fs.readFileSync(path.join(PKG, rel), 'utf8'), librarySources)
    .map((v) => `${ rel }:${ v.line } ${ v.message }`));

  assert.ok(files.length > 100);
  assert.deepEqual(violations, []);
});

test('PrButton is retired, and UiButton takes its heights from the tokens', () => {
  assert.equal(fs.existsSync(path.join(PKG, 'components', 'pr', 'PrButton.vue')), false);
  const button = fs.readFileSync(path.join(PKG, 'ui', 'base', 'UiButton.vue'), 'utf8');

  assert.doesNotMatch(button, /height:\s*36px/);
  assert.match(button, /var\(--dev-control-row/);
  assert.match(button, /var\(--dev-control-sm/);
  assert.match(button, /var\(--dev-control,/);
  assert.match(button, /'danger'/);
  assert.match(fs.readFileSync(path.join(PKG, 'design', 'tokens.css'), 'utf8'), /--dev-control-row: 24px;/);
});
