// What design/mobile.css may say: Rancher's own markup and touch-target floors. A rule for one component is in that
// component, where the primitive's other rules are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const sheet = read('design/mobile.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of every rule whose selector list names `selector` exactly. */
const rulesFor = (selector) => [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join('\n');

test('a tab strip that fits is not faded at its end: only ConversationTabbed fades, and only an edge with tabs past it', () => {
  assert.ok(rulesFor('.dev-root .tabs'), 'the strip\'s phone rules are read');
  assert.doesNotMatch(sheet, /mask-image/);
  const tabbed = read('components/tabbed/ConversationTabbed.vue');

  assert.match(tabbed, /'fade-start': edgeStart, 'fade-end': edgeEnd/);
  assert.match(tabbed, /&\.fade-end \{\n\s+mask-image:/);
});

test('a color swatch is a circle on a phone, and a field\'s × a 32px target: both outrank the 44px floor', () => {
  assert.match(rulesFor('.dev-root button'), /min-height: 44px !important/);
  assert.match(rulesFor('.dev-root button:empty'), /min-width: 44px !important/, 'what an empty swatch button gets otherwise');
  // Two classes and the scope's attribute: over `.dev-root button:empty`, which one class only ties with.
  assert.match(read('ui/base/UiChip.vue'), /@media \(max-width: 760px\) \{\n\s+&\.ui-chip--swatch \{\n\s+min-width: {2}24px !important;\n\s+min-height: 24px !important;/);
  assert.match(read('ui/base/UiInput.vue'), /&__clear \{[\s\S]*?@media \(max-width: 760px\) \{\n\s+right: +1px;\n\s+min-width: {2}32px !important;\n\s+min-height: 32px !important;/);
});

test('a label\'s color is read by its name, not its hex', async() => {
  const { COLOR_NAMES, LABEL_COLORS } = await import('../strata/colors.ts');

  assert.equal(LABEL_COLORS.length, 15);
  assert.equal(new Set(Object.values(COLOR_NAMES)).size, 15, 'a name each');
  assert.match(read('components/strata/ColorPicker.vue'), /:aria-pressed="modelValue === c"\n\s+:aria-label="COLOR_NAMES\[c\]"/);
});
