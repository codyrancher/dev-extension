// Architectural lint & hygiene tests for the Dev Extension UI component library (`pkg/dev-extension/ui/`).
//
// Enforces:
//   1. Outside `ui/`, migrated and new `.vue` files contain zero `<style>` blocks, zero inline
//      `style`/`:style`/`class`/`:class` attributes, and zero raw HTML elements (`<div>`, `<span>`, etc.).
//   2. Inside `ui/`, components are strictly general-purpose: zero domain imports, zero hardcoded
//      hex/rgb colors, every component exported from `ui/index.ts`, and every component documented
//      in `ui/catalog.json`.
//   3. `ui/legacy-allowlist.json` has no stale entries and never includes migrated pilot pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { checkAppVueFile, checkUiLibraryFile } = require(path.join(PKG, 'eslint', 'ui-library-rules.cjs'));

function walkVue(dir, out = []) {
  if (!fs.existsSync(dir)) {
    return out;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      walkVue(full, out);
    } else if (entry.name.endsWith('.vue')) {
      out.push(path.relative(PKG, full).replace(/\\/g, '/'));
    }
  }

  return out.sort();
}

const allowlistData = JSON.parse(fs.readFileSync(path.join(PKG, 'ui', 'legacy-allowlist.json'), 'utf8'));
const allowlist = new Set(allowlistData.files || []);
const catalog = JSON.parse(fs.readFileSync(path.join(PKG, 'ui', 'catalog.json'), 'utf8'));

test('migrated and new Vue files outside ui/ have zero raw HTML elements, zero <style> blocks, and zero inline style/class', () => {
  const appFiles = [
    ...walkVue(path.join(PKG, 'pages')),
    ...walkVue(path.join(PKG, 'components')),
  ];
  const checked = appFiles.filter((rel) => !allowlist.has(rel));

  assert.ok(checked.includes('pages/Automations.vue'), 'pilot page pages/Automations.vue is strictly enforced');
  assert.ok(checked.includes('pages/WorkspacesPage.vue'), 'pilot page pages/WorkspacesPage.vue is strictly enforced');

  const violations = [];

  for (const rel of checked) {
    const src = fs.readFileSync(path.join(PKG, rel), 'utf8');

    for (const v of checkAppVueFile(rel, src)) {
      violations.push(`${ rel }:${ v.line }:${ v.col } [${ v.rule }] ${ v.message }`);
    }
  }

  assert.deepEqual(violations, [], `UI architecture violations:\n${ violations.join('\n') }`);
});

test('every file inside ui/ has zero domain imports and zero hardcoded hex/rgb colors', () => {
  const uiFiles = [
    ...walkVue(path.join(PKG, 'ui', 'base')),
    ...walkVue(path.join(PKG, 'ui', 'layout')),
  ];

  assert.ok(uiFiles.length >= 20, `expected >= 20 library components in ui/, found ${ uiFiles.length }`);

  const violations = [];

  for (const rel of uiFiles) {
    const src = fs.readFileSync(path.join(PKG, rel), 'utf8');

    for (const v of checkUiLibraryFile(rel, src)) {
      violations.push(`${ rel }:${ v.line }:${ v.col } [${ v.rule }] ${ v.message }`);
    }
  }

  assert.deepEqual(violations, [], `UI library hygiene violations:\n${ violations.join('\n') }`);
});

test('every component in ui/base and ui/layout is exported from its barrel index and documented in ui/catalog.json', () => {
  const baseBarrel = fs.readFileSync(path.join(PKG, 'ui', 'base', 'index.ts'), 'utf8');
  const layoutBarrel = fs.readFileSync(path.join(PKG, 'ui', 'layout', 'index.ts'), 'utf8');

  for (const rel of walkVue(path.join(PKG, 'ui', 'base'))) {
    const name = path.basename(rel, '.vue');

    assert.ok(baseBarrel.includes(`as ${ name }`), `${ rel } must be exported from ui/base/index.ts`);
    assert.ok(catalog.base[name], `${ name } must be documented in ui/catalog.json under "base"`);
  }

  for (const rel of walkVue(path.join(PKG, 'ui', 'layout'))) {
    const name = path.basename(rel, '.vue');

    assert.ok(layoutBarrel.includes(`as ${ name }`), `${ rel } must be exported from ui/layout/index.ts`);
    assert.ok(catalog.layout[name], `${ name } must be documented in ui/catalog.json under "layout"`);
  }

  for (const [group, entries] of Object.entries(catalog)) {
    for (const [name, meta] of Object.entries(entries)) {
      assert.ok(fs.existsSync(path.join(PKG, meta.source)), `catalog.${ group }.${ name }.source (${ meta.source }) must exist`);
    }
  }
});

test('legacy-allowlist.json contains only existing files and no migrated pilot pages', () => {
  for (const rel of allowlist) {
    assert.ok(fs.existsSync(path.join(PKG, rel)), `stale entry in ui/legacy-allowlist.json: ${ rel }`);
  }
  assert.ok(!allowlist.has('pages/Automations.vue'));
  assert.ok(!allowlist.has('pages/WorkspacesPage.vue'));
});

test('rule engine catches raw HTML, <style>, inline style/class, domain imports, and hardcoded colors', () => {
  const badApp = [
    '<template><div class="foo" :style="{ color: red }"><span>hi</span></div></template>',
    '<style scoped>.foo { color: red; }</style>',
  ].join('\n');
  const appRules = new Set(checkAppVueFile('pages/Example.vue', badApp).map((v) => v.rule));

  assert.ok(appRules.has('dev-ui/no-raw-html-elements'));
  assert.ok(appRules.has('dev-ui/no-component-styles'));
  assert.ok(appRules.has('dev-ui/no-inline-style'));

  const badUi = [
    '<script>import { listAllWorkspaces } from "../api"; export default {};</script>',
    '<template><div /></template>',
    '<style scoped>.x { color: #ff0000; }</style>',
  ].join('\n');
  const uiIssues = checkUiLibraryFile('ui/base/Bad.vue', badUi);

  assert.equal(uiIssues.length, 2);
  assert.ok(uiIssues.every((v) => v.rule === 'dev-ui/no-domain-in-ui'));
});
