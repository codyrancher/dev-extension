// The ui pieces Next up's phone cards use (the designer's guidance, 2026-11-27): the caret's action
// sheet (§8.2), the split button's sheet caret and its busy state (§4, criterion 22), and the sticky
// group header's stuck rule (§8.1). Source-level: the components are Vue SFCs the node tests do not mount.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(new URL(`../${ path }`, import.meta.url), 'utf8');
const sheet = read('ui/base/UiActionSheet.vue');
const split = read('components/SplitButton.vue');
const sticky = read('ui/layout/StickyBar.vue');

test('the action sheet is a modal dialog named by its title, described by the why, on the layer pile', () => {
  assert.match(sheet, /role="dialog"\n\s+aria-modal="true"\n\s+:aria-labelledby="`\$\{ uid \}-title`"/);
  assert.match(sheet, /:aria-describedby="description \? `\$\{ uid \}-why` : undefined"/);
  assert.match(sheet, /<Teleport to="body">/);
  assert.match(sheet, /this\.closeLayer = openLayer\(this\.layer\);/);
  assert.match(sheet, /beforeUnmount\(\) \{\n\s+this\.closeLayer\?\.\(\);/);
  assert.match(sheet, /emits: \['pick', 'close'\]/);
});

test('Escape, the scrim and Cancel close it; Escape inside a submenu goes back first', () => {
  assert.match(sheet, /if \(e\.key === 'Escape'\) \{[\s\S]{0,200}if \(this\.opened\) \{\n\s+this\.back\(\);\n\s+\} else \{\n\s+this\.\$emit\('close', 'escape'\);/);
  assert.match(sheet, /if \(e\.target === e\.currentTarget && pressBegan\(this\.layer\)\) \{\n\s+this\.\$emit\('close', 'scrim'\);/);
  assert.match(sheet, /data-testid="ui-action-sheet-cancel"\n\s+@click="\$emit\('close', 'cancel'\)"/);
});

test('a row with children swaps them in place with Back; focus goes to the first row, Tab stays inside, arrows walk the rows', () => {
  assert.match(sheet, /rows\(\) \{\n\s+return this\.opened \? \(this\.opened\.children \|\| \[\]\) : this\.items;/);
  assert.match(sheet, /if \(row\.children\?\.length\) \{\n\s+this\.opened = row;\n\s+this\.\$nextTick\(\(\) => this\.focusFirst\(\)\);/);
  assert.match(sheet, /v-if="opened"[\s\S]{0,200}data-testid="ui-action-sheet-back"\n\s+@click="back"/);
  assert.match(sheet, /this\.\$nextTick\(\(\) => this\.focusFirst\(\)\);\n\s+\},\n\n\s+beforeUnmount/);
  assert.match(sheet, /if \(e\.key === 'Tab'\) \{\n\s+keepTab\(e, this\.\$refs\.panel\);/);
  assert.match(sheet, /if \(e\.key === 'ArrowDown' \|\| e\.key === 'ArrowUp'\) \{/);
  // A leaf row picks; Cancel is not a pick.
  assert.match(sheet, /this\.\$emit\('pick', row\.id\);/);
  // 48px rows, safe area at the foot, never sideways.
  assert.match(sheet, /min-height:\s+48px;/);
  assert.match(sheet, /env\(safe-area-inset-bottom, 0\)/);
  assert.match(sheet, /overflow-x:\s+hidden;/);
});

test('the split button: moreSheet makes the caret emit more (with itself) instead of opening its menu', () => {
  assert.match(split, /emits: \['pick', 'more', 'middle'\]/);
  assert.match(split, /v-if="moreSheet && hasMore"[\s\S]{0,500}aria-haspopup="dialog"\n\s+@click="more"/);
  assert.match(split, /<SMenu\n\s+v-else-if="hasMore"/);
  // A caret with rows of its own (`menu`, a Next up card's), or more than one choice.
  assert.match(split, /hasMore\(\) \{\n\s+return this\.extra\.length > 0 \|\| this\.choices\.length > 1;/);
  assert.match(split, /this\.\$emit\('more', event\?\.currentTarget \|\| null\);/);
  assert.match(split, /:aria-label="moreLabel \|\| `\$\{ label \|\| 'More' \}: other options`"/);
});

test('the split button: busy is aria-disabled, never disabled, and ignores presses', () => {
  assert.doesNotMatch(split, /:disabled="disabled \|\| busy"/);
  assert.equal((split.match(/:aria-disabled="busy \? 'true' : undefined"/g) || []).length, 2, 'both carets');
  // The main half is aria-disabled while busy, and when only the face waits (`faceDisabled`); the caret still opens.
  assert.match(split, /:aria-disabled="busy \|\| faceDisabled \? 'true' : undefined"/);
  assert.match(split, /pressFace\(\) \{\n\s+if \(this\.faceDisabled\) \{\n\s+return;\n\s+\}\n\s+this\.pick\(this\.chosen\.id\);/);
  assert.match(split, /pick\(id\) \{[\s\S]{0,300}if \(this\.busy\) \{\n\s+return;\n\s+\}\n\s+this\.\$emit\('pick', id\);/);
  assert.match(split, /more\(event\) \{\n\s+if \(this\.busy\) \{\n\s+return;/);
  assert.match(split, /@click="!busy && toggle\(\)"/);
});

test("a page's own action bar on a phone: in the page's color, and down to the foot of the screen", () => {
  const page = read('ui/layout/Page.vue');

  // The page's bottom padding is taken back under the bar, in every page and none of a dialog, a card or a chat.
  assert.match(page, /@media \(max-width: 760px\) \{[\s\S]{0,200}--dev-page-foot: var\(--dev-space-6\);\n\n\s+padding:\s+var\(--dev-inset\) var\(--dev-inset\) var\(--dev-page-foot\);/);
  assert.match(sticky, /'sticky-bar__sentinel--foot': !tone/);
  assert.match(sticky, /&--foot \{ margin-bottom: calc\(-1 \* var\(--dev-page-foot, 0px\)\); \}/);
  assert.match(sticky, /\.sticky-bar--bottom \{[\s\S]*?&:not\(\.sticky-bar--raised\):not\(\.sticky-bar--accent\):not\(\.sticky-bar--warning\) \{\n\s+padding-bottom: var\(--dev-inset\);\n\s+background: {5}var\(--dm-bg, var\(--body-bg\)\);/);
});

test('the sticky header: a rule only while stuck, read off a sentinel above it; sticky=false is a plain row', () => {
  assert.match(sticky, /sticky: \{\n\s+type:\s+Boolean,\n\s+default: true,/);
  assert.match(sticky, /new IntersectionObserver\(/);
  assert.match(sticky, /rootMargin: bottom \? '0px 0px -1px 0px' : '-1px 0px 0px 0px'/);
  // P2: `edge="bottom"`, a card's action bar kept in view at the bottom of a phone's screen, its sentinel below it.
  assert.match(sticky, /validator: \(v\) => \['top', 'bottom'\]\.includes\(v\)/);
  assert.match(sticky, /v-if="edge === 'bottom'"\n\s+ref="sentinel"/);
  assert.match(sticky, /\.sticky-bar--bottom \{[^}]*bottom:\s+0;/);
  assert.match(sticky, /this\.observer\.observe\(this\.\$refs\.sentinel\);/);
  assert.match(sticky, /beforeUnmount\(\) \{\n\s+this\.observer\?\.disconnect\(\);/);
  assert.match(sticky, /'sticky-bar--stuck': sticky && stuck/);
  assert.match(sticky, /\.sticky-bar--stuck \{\n\s+border-bottom-color: var\(--border\);/);
  assert.match(sticky, /inheritAttrs: false/);
});
