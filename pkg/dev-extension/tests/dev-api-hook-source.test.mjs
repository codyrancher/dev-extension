// A save that passes runs in the tab: what the tab's `new Function` cannot compile is refused at save, with its line, and a
// nested <template> is the same block to both. Before, `import Vue, { ref }` and an `export { a }` were saved as valid.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hooksValidateHook, hooksValidateSfc, HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES } from '../dev-api/hooks-validate.mjs';
import { hooksGuideMarkdown } from '../dev-api/hooks-guide.mjs';
import { hookSourceBlocks, hookSourceTranspile } from '../hooks/hook-source.mjs';
import { inlineModules } from '../../../scripts/server-bundle.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const page = (script) => `<template>\n  <div>hi</div>\n</template>\n<script>\n${ script }\n</script>`;
const save = (kind, source) => hooksValidateHook({
  id: 'h', kind, source, title: 'H', path: 'h', sigil: 'h',
});
const FORMS = [
  'import Vue, { ref } from \'vue\';', 'import * as V from \'vue\';', 'import {\n  computed as c,\n  watch,\n} from \'vue\';', 'import \'./helpers\';',
  'const a = 1;\nexport { a, a as b };', 'export { fmt } from \'./helpers\';', 'export class Store {}', 'export async function two() { return 2; }',
  'export const three = 3;', 'export default { name: \'x\' };',
];

test('every ES module form the tab runs is saved, in a module, a page and a code nav', () => {
  for (const [kind, source] of [['module', FORMS.join('\n')], ['page', page(FORMS.join('\n'))], ['nav', FORMS.join('\n')]]) {
    assert.deepEqual(save(kind, source).errors, [], kind);
  }
  assert.deepEqual(save('page', '<template><div /></template>').errors, [], 'a page with no script has nothing to compile');
});

test('a script that would not compile in the tab is refused, with its line in the hook', () => {
  assert.match(save('module', 'export const a = 1;\nimport { ref } from \'vue\';\nconst b = ;').errors.join(), /^Line 3 does not compile, so this hook could not run: Unexpected token ';'\.$/);
  assert.match(save('page', page('import {\n  ref,\n} from \'vue\';\nexport default { data() { return { a: 1 } }')).errors.join(), /^Line \d+ does not compile/);
  assert.match(save('page', page('const a = 1;\nconst a = 2;')).errors.join(), /^Line 6 does not compile, so this hook could not run: Identifier 'a' has already been declared\.$/);
  assert.match(save('module', 'return await import(\'vue\');').errors.join(), /does not compile/, 'and nothing is ever run');
});

test('only the script the tab runs is compiled, and a refused SFC says its own reason alone', () => {
  assert.deepEqual(save('page', '<template><div /></template><script>export default {};</script><script>const = 1;</script>').errors, []);
  assert.equal(save('page', '<template><div /></template><script lang="ts">const a: number = 1;</script>').errors.length, 1);
});

test('a nested <template> is one block, whole', () => {
  const inner = '<div>\n    <template v-if="ready"><b>ready</b></template>\n    <p>after</p>\n  </div>';

  assert.equal(hooksValidateSfc(`<template>${ inner }</template>`).template, inner);
  assert.deepEqual(hooksValidateSfc('<template><p>a</p><script>export default {}</script>').errors, ['The <template> block is never closed.'], 'said where it is saved');
  assert.equal(save('page', '<template><div>').ok, false, 'one that never closes is nothing to draw');
});

test('a <template> named in a comment or a script is not one, and one that never closes says so', () => {
  const commented = '<div><!-- a <template> is one --><b>drawn</b></div>';
  const blocks = hookSourceBlocks(`<script>const s = '<template>';</script><template>${ commented }</template>`);

  assert.deepEqual([blocks.template, blocks.unclosed], [commented, false]);
  assert.deepEqual([hookSourceBlocks('<template><template v-if="a"><b /></template>').unclosed, hookSourceBlocks('<script>1</script>').unclosed], [true, false]);
});

/** What `code` exports, run as the tab runs it, with `modules` to import from. */
const run = (code, modules = {}) => {
  const module = { exports: {} };

  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', hookSourceTranspile(code))((name) => modules[name], module, module.exports);

  return module.exports;
};

test('a default import gives the module to a hook that reads a member only the module has', () => {
  const both = { default: { a: 1 }, fmt: (n) => `f${ n }` };

  assert.equal(run('import utils from "./utils";\nexport const said = utils.fmt(1);', { './utils': both }).said, 'f1');
  assert.equal(run('import utils from "./utils";\nexport const said = utils?.fmt?.(2);', { './utils': both }).said, 'f2');
  assert.equal(run('import utils from "./utils";\nexport const said = utils.default.a;', { './utils': both }).said, 1);
  assert.equal(run('import utils from "./utils";\nexport const said = utils.a;', { './utils': both }).said, 1, 'the default, for one that reads it');
});

test('an export in a comment or a template literal declares nothing, and does not stop the hook', () => {
  const said = run('/*\nexport const answer = 42;\n*/\nconst sample = `\nexport const other = 1;\n`;\nexport const real = sample.length;');

  assert.deepEqual(Object.keys(said), ['real']);
});

test('the packed dev-api has no file beside it to import from, the shared reader in hooks/ included', () => {
  const left = inlineModules(path.join(root, 'dev-api/server.mjs')).match(/^import\b[^;]*;/gm).filter((line) => !/from 'node:[\w/]+';$/.test(line));

  assert.deepEqual(left, []);
});

test('the guide says what a save cannot: whose session a hook has, and which images run', () => {
  const guide = hooksGuideMarkdown();

  assert.match(guide, /runs with your whole Rancher session/);
  assert.match(guide, /must run as one: its `USER` a number other than 0/);
  for (const image of HOOKS_VALIDATE_TOOL_DEFAULT_IMAGES) {
    assert.ok(guide.includes(`\`${ image }\``), image);
  }
});
