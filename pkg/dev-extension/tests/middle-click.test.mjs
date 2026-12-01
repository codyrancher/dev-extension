/**
 * A stage button's middle click shows what it sends and the skill behind it, as its tooltip says ("middle click to see
 * the prompt and the skill"). The buttons became a split button and the click went nowhere: the rail's handler was
 * never bound to anything. The split button now says a middle click on its face or on a row of its menu, and every
 * action button (components/actions/ActionButton.vue, 2026-12-01) opens Edit actions on that action: one place to edit.
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, '..', rel), 'utf8');

test('the split button says a middle click on its face and on its menu\'s rows, without the browser\'s autoscroll', () => {
  const split = read('components/SplitButton.vue');
  const menu = read('components/ui/SMenu.vue');

  assert.match(split, /emits: \['pick', 'more', 'middle'\]/);
  assert.match(split, /@click="pressFace"\n\s+@mousedown\.middle\.prevent\n\s+@auxclick\.middle\.stop\.prevent="middle\(chosen\.id, \$event\)"/);
  assert.match(split, /@select="pick"\n\s+@aux="middle"/);
  assert.match(menu, /emits: \['select', 'aux'\]/);
  assert.match(menu, /@click\.stop="choose\(item\)"\n\s+@mousedown\.middle\.prevent\n\s+@auxclick\.middle\.stop\.prevent="aux\(item, \$event\)"/);
});

test('a middle click on an action button\'s face or one of its actions opens Edit actions with that action in the editor', () => {
  const button = read('components/actions/ActionButton.vue');
  const modal = read('components/actions/EditActionsModal.vue');
  const rail = read('components/WorkspaceRail.vue');

  assert.match(button, /@pick="pick"\n\s+@middle="middle"/);
  assert.match(button, /middle\(id\) \{\n\s+const at = String\(id \|\| ''\);\n\n\s+if \(at\.startsWith\('f:'\) \|\| at\.startsWith\('a:'\)\) \{\n\s+this\.openEditor\(at\.slice\(2\)\);/);
  assert.match(button, /:initial="editId"/);
  assert.match(modal, /mounted\(\) \{\n\s+if \(this\.initial\) \{\n\s+this\.edit\(this\.initial\);/);
  // The rail's own prompt editor is gone: Edit actions is the one place.
  assert.doesNotMatch(rail, /PromptEditor|inspect\(|middleSplit/);
  assert.match(rail, /<ActionButton\n\s+:button="railButton"/);
  assert.doesNotMatch(rail, /onAux\(/, 'no handler left that nothing calls');
});
