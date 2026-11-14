// Step 2 of the data-model refactor: a hidden tab does no timed work (docs/data-model/refactor-plan.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');

test('a pushed frame in a hidden tab is kept, not acted on, and handed over newest-only on coming back', () => {
  const events = source('events.ts');
  const deliver = events.slice(events.indexOf('function deliver(watch: Watch, value: Json) {'), events.indexOf('\n}\n', events.indexOf('function deliver(watch: Watch, value: Json) {')));

  // Held only after the first value: a page opened in the background still has something to draw.
  assert.match(deliver, /if \(watch\.seen && !visible\(\)\) \{\n\s*watch\.held = true;\n\s*\n?\s*return;\n\s*\}/);
  assert.ok(deliver.indexOf('watch.last = value;') < deliver.indexOf('watch.held = true;'), 'the latest is kept even while held');
  assert.match(events, /if \(visible\(\)\) \{\n\s*for \(const watch of watches\.values\(\)\) \{\n\s*if \(watch\.held\) \{\n\s*deliver\(watch, watch\.last\);/);
});

test('the timers that ran in every tab run only while the tab is seen', () => {
  for (const file of ['components/DevSidebar.vue', 'components/WorkspaceRail.vue', 'pages/MyWork.vue', 'components/WorkspacePreview.vue', 'components/automations/AutomationsTab.vue']) {
    const text = source(file);

    assert.doesNotMatch(text, /setInterval\(/, `${ file } has no ungated interval`);
    assert.match(text, /everyWhileShown\(/, `${ file } beats with everyWhileShown`);
    assert.doesNotMatch(text, /clearInterval\(this\.(refreshTimer|timer)\)/, `${ file } stops what it started`);
  }
  assert.match(source('components/WorkspaceRail.vue'), /this\.timers\.forEach\(\(stop\) => stop\(\)\);/);
});
