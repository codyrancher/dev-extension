// The chat's "mine" buttons read earlier pages until a message of yours is there to step to
// (components/ChatPane.vue, stepMine): the log holds only the last stretch of a long conversation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pane = fs.readFileSync(path.join(PKG, 'components/ChatPane.vue'), 'utf8');
const step = pane.slice(pane.indexOf('    async stepMine(direction) {'), pane.indexOf('    toggleSummary(key) {'));

test('with none of yours held, or going up from the earliest, it reads earlier until one more is there', () => {
  assert.ok(step.length > 0, 'stepMine is where it was');
  assert.match(step, /if \(!mine\.length \|\| \(direction < 0 && this\.mineIndex === 0\)\) \{/);
  assert.match(step, /for \(let page = 0; page < MINE_SEEK_PAGES && !this\.atStart && held\(\)\.length === before; page\+\+\) \{\n\s+await this\.readEarlier\(\);/);
  assert.match(pane, /const MINE_SEEK_PAGES = 24;/);
  // The latest of yours when there was none; the one just above the earliest otherwise.
  assert.match(step, /next = !before \? mine\.length - 1 : Math\.max\(0, came - 1\);/);
  // Said, not silent, when a bounded search found nothing short of the beginning.
  assert.match(step, /if \(mine\.length === before && !this\.atStart\) \{\n\s+this\.sayMine\(/);
});

test('one search at a time: the buttons wait while it reads', () => {
  assert.match(step, /if \(this\.seekingMine\) \{\n\s+return;/);
  assert.equal((pane.match(/:disabled="seekingMine"/g) || []).length, 2);
});
