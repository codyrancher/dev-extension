// lint-ui's rule that nothing is handed a prop or an event it does not have (eslint/part-attrs-rule.mjs). Vue drops
// one without a word: UiNoticeRow's `action` was given as `action-label`, and "Add back" was never drawn.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { partAttrIssues, takenBy } from '../eslint/part-attrs-rule.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What the rule says of a page with `template`, which takes `names` from the library: `UiThing prop`, `UiThing @event`. */
function said(template, names, file = 'pages/Planted.vue') {
  const src = `<script>\nimport { ${ names } } from '../ui';\n\nexport default {\n  components: { ${ names.replace(/\w+ as /g, '') } },\n};\n</script>\n\n<template>\n${ template }\n</template>\n`;

  return partAttrIssues(path.join(PKG, file), src).map((i) => i.message.replace(/^(\S+) has no (prop|event) "([^"]+)".*$/, (_, tag, kind, name) => `${ tag } ${ kind === 'event' ? '@' : '' }${ name }`));
}

test('a name a part does not have is refused, however it is written', () => {
  assert.deepEqual(said('<UiNoticeRow message="Gone" action-label="Add back" @action="back" />', 'UiNoticeRow'), ['UiNoticeRow action-label']);
  assert.deepEqual(said('<UiNoticeRow :actionLabel="words" />', 'UiNoticeRow'), ['UiNoticeRow actionLabel']);
  assert.deepEqual(said('<ui-notice-row action-label="Add back" />', 'UiNoticeRow'), ['ui-notice-row action-label']);
  assert.deepEqual(said('<Notice action-label="Add back" />', 'UiNoticeRow as Notice'), ['Notice action-label'], 'under another name');
  assert.deepEqual(said('<UiNoticeRow v-bind="{ action: words, actionLabel: words }" />', 'UiNoticeRow'), ['UiNoticeRow actionLabel'], 'in an object written in place');
  assert.deepEqual(said('<UiSkeleton v-for="i in 3" :key="i" height="2rem" />', 'UiSkeleton'), ['UiSkeleton height']);
  assert.deepEqual(said('<Stack gap="3"><template v-if="x"><Stack gutter="wide" /></template></Stack>', 'Stack'), ['Stack gutter'], 'however deep');
  assert.deepEqual(said('<UiSkeleton v-model="x" />', 'UiSkeleton'), ['UiSkeleton modelValue', 'UiSkeleton @update:modelValue']);
});

test('an event a part never says is refused, and so is one its root cannot hear', () => {
  assert.deepEqual(said('<UiSplitButton @run="go" @pick="go" @more="go" />', 'UiSplitButton'), ['UiSplitButton @run']);
  assert.deepEqual(said('<UiSkeleton @focus="go" @click="go" @keydown.enter="go" />', 'UiSkeleton'), ['UiSkeleton @focus'], 'a focus stays on its own element');
  assert.deepEqual(said('<UiButton @focus="go" @blur="go" @click.stop="go" @mouseenter="go" />', 'UiButton'), []);
  assert.deepEqual(said('<UiActionSheet title="x" @click="go" @pick="go" />', 'UiActionSheet'), ['UiActionSheet @click'], 'one drawn elsewhere on the page has no root to hear it');
});

test('a native attribute passes where the part\'s own element has it', () => {
  assert.deepEqual(said('<UiButton type="submit" name="go" autofocus role="link" tabindex="-1" id="x" />', 'UiButton'), []);
  assert.deepEqual(said('<UiText href="/x" disabled title="x" />', 'UiText'), ['UiText href', 'UiText disabled']);
  assert.deepEqual(said('<UiMedia autoplay loop muted @ended="go" />', 'UiMedia'), []);
  assert.deepEqual(said('<UiTextarea rows="3" maxlength="9" readonly />', 'UiTextarea'), []);
  assert.deepEqual(said('<Card as="button" type="button" :disabled="busy" />', 'Card'), [], 'the element the page chose');
  assert.deepEqual(said('<Card :as="press ? \'button\' : \'div\'" type="button" />', 'Card'), []);
  assert.deepEqual(said('<Card type="button" />', 'Card'), ['Card type'], 'a div has no type');
});

test('class, style, data-*, aria-*, key, ref, a directive and what is only known on the page are not asked about', () => {
  assert.deepEqual(said('<UiSkeleton ref="a" key="b" class="c" :style="d" data-testid="e" aria-label="f" v-clean-tooltip="g" v-bind="h" v-on="i" :[j]="k" @[l]="m" @vue:mounted="n" />', 'UiSkeleton'), []);
});

test('what a part hands on is asked of what takes it, Rancher\'s own too', () => {
  assert.deepEqual(said('<UiTable :rows="[]" :headers="[]" default-sort-by="name" :search="false" @selection="go" />', 'UiTable'), []);
  assert.deepEqual(said('<UiTable :rows="[]" :headers="[]" sorted-by="name" />', 'UiTable'), ['UiTable sorted-by']);
  assert.deepEqual(said('<UiTable :rows="[]" :headers="[]" has-advanced-filtering />', 'UiTable'), [], 'a prop its table has from a mixin');
  assert.deepEqual(said('<UiDialog title="x" size="medium" subtitle="y" headline="z" />', 'UiDialog'), ['UiDialog headline'], 'UiDialog is a UiModal');
});

test('a button\'s old props are its size and its variant, not the ones Rancher warns of', () => {
  assert.deepEqual(said('<UiButton small primary size="small" variant="primary" />', 'UiButton'), ['UiButton small', 'UiButton primary']);
});

test('the message names the place and what there is instead', () => {
  const [issue] = partAttrIssues(path.join(PKG, 'pages/Planted.vue'), '<script>\nimport { UiField } from \'../ui\';\n\nexport default { components: { UiField } };\n</script>\n\n<template>\n  <UiField\n    label="x"\n    field-id="y"\n  />\n</template>\n');

  assert.deepEqual([issue.line, issue.col, issue.rule], [10, 5, 'dev/part-prop']);
  assert.equal(issue.message, 'UiField has no prop "field-id"; it takes: error, hint, label, required, tooltip');
});

test('lint-ui runs the rule', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'part-attrs-'));
  const file = path.join(dir, 'Planted.vue');

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(file, `<script>\nimport { Stack } from '${ path.relative(fs.realpathSync(dir), path.join(PKG, 'ui')) }';\n\nexport default { components: { Stack } };\n</script>\n\n<template>\n  <Stack gutter="wide" />\n</template>\n`);
  const run = spawnSync(process.execPath, [path.join(PKG, '..', '..', 'scripts', 'lint-ui.mjs'), file], { encoding: 'utf8' });

  assert.equal(run.status, 1);
  assert.match(run.stderr, /Planted\.vue:8:10 {2}error {2}Stack has no prop "gutter"; it takes: align, fill, gap, justify {2}\(dev\/part-prop\)/);
});

test('every part can be read, so none is let through for want of knowing', () => {
  const walk = (dir) => fs.readdirSync(path.join(PKG, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${ dir }/${ e.name }`) : e.name.endsWith('.vue') ? [`${ dir }/${ e.name }`] : []));
  const parts = [...walk('ui'), ...walk('components/ui'), 'components/DevModal.vue', 'components/DevDialog.vue', 'components/DevPopover.vue', 'components/SplitButton.vue'];

  assert.ok(parts.length > 100);
  assert.deepEqual(parts.filter((file) => takenBy(path.join(PKG, file)).unread), []);
});
