// A phone's drawer shows each plan's five-hour session as the footer does, and keeps the meters at its foot (the
// person, 2026-12-07: "Mobile needs the 5 hr and should be pinned to the bottom").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the stack layout draws the footer\'s groups: a 5 hr row over each plan\'s week', () => {
  const meters = read('components/UsageMeters.vue');
  const template = meters.slice(meters.indexOf('<template>'));
  // Or, with no plan to draw, the Workbench's line naming Claude Platform on AWS (`onAws`).
  const stack = template.slice(template.indexOf('v-else-if="groups.length || onAws"'));

  assert.match(template, /v-if="\(groups\.length \|\| onAws\) && layout === 'footer'"/);
  assert.ok(stack.length > 0, 'the stack draws `groups`, not the week-only meters');
  assert.match(stack, /v-for="group in groups"/);
  assert.match(stack, /v-for="row in group\.rows"/);
  assert.match(meters, /label: '5 hr', percent: pct\(s\)/, 'each plan group starts with its five-hour session');
  assert.doesNotMatch(meters, /\n {4}meters\(\) \{/, 'the week-only list is gone');
  assert.match(stack, /min-width="16px"/, 'one mark width, so every group\'s bars start in one column');
});

test('the drawer fills the screen and pushes the meters to its foot', () => {
  const sidebar = read('components/DevSidebar.vue');

  assert.match(sidebar, /:fill="mode === 'drawer'"/);
  assert.match(sidebar, /:compact="narrow && mode !== 'drawer'"/, 'compact is flex 0 0 auto, which would undo the fill');
  assert.match(sidebar, /:scroll="mode === 'drawer' \? 'y' : 'none'"/, 'a short screen scrolls rather than overlapping');
  assert.match(sidebar, /<Spacer \/>\s+(?:<slot name="drawer-extra" \/>\s+)?<Divider \/>[\s\S]*<Box\s+v-if="mode === 'drawer'"\s+gutter\s+pad="2"\s+:shrink="false"\s+>\s+<UsageMeters layout="stack" \/>/);
});
