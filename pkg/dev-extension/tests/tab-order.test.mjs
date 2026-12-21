// Conversation tabs dragged into an order of somebody's choosing, kept per strip in this browser (2026-11-23).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { orderedBy, movedTabOrder, steppedTabOrder } from '../tab-order.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('a drop puts the tab beside the one it landed on, and a drop in place is no reorder', () => {
  const names = ['a', 'b', 'c', 'd'];

  assert.deepEqual(movedTabOrder(names, 'd', 'a', false), ['d', 'a', 'b', 'c'], 'before the first');
  assert.deepEqual(movedTabOrder(names, 'a', 'c', true), ['b', 'c', 'a', 'd'], 'after the third');
  assert.deepEqual(movedTabOrder(names, 'b', 'c', true), ['a', 'c', 'b', 'd']);
  assert.equal(movedTabOrder(names, 'b', 'c', false), null, 'b is already before c');
  assert.equal(movedTabOrder(names, 'b', 'b', true), null);
  assert.equal(movedTabOrder(names, 'x', 'a', true), null, 'nothing that is not a tab');
});

test('Alt+Shift+Arrow steps the tab one place, and not off either end', () => {
  assert.deepEqual(steppedTabOrder(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(steppedTabOrder(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b']);
  assert.equal(steppedTabOrder(['a', 'b', 'c'], 'a', -1), null);
  assert.equal(steppedTabOrder(['a', 'b', 'c'], 'c', 1), null);
});

test('the kept order first, then any conversation it has not met, in its own order - a new tab at the end', () => {
  const items = ['p-ws-1', 'p-ws-2', 'p-ws-3', 'p-ws-4'].map((id) => ({ id }));

  assert.deepEqual(orderedBy(items, ['p-ws-3', 'p-ws-1']).map((c) => c.id), ['p-ws-3', 'p-ws-1', 'p-ws-2', 'p-ws-4']);
  assert.deepEqual(orderedBy(items, ['gone', 'p-ws-2']).map((c) => c.id), ['p-ws-2', 'p-ws-1', 'p-ws-3', 'p-ws-4'], 'an ended one is skipped');
  assert.deepEqual(orderedBy(items, []).map((c) => c.id), ['p-ws-1', 'p-ws-2', 'p-ws-3', 'p-ws-4']);
});

test('the strip drags only where it is asked to, and the rail and the agent panel ask and keep the order', () => {
  const strip = read('components/tabbed/ConversationTabbed.vue');
  const rail = read('components/WorkspaceRail.vue');
  const panel = read('components/AgentPanel.vue');

  assert.match(strip, /:draggable="reorderable \? 'true' : null"/, 'off unless asked for: every other strip is the shell\'s');
  assert.match(strip, /:aria-keyshortcuts="reorderable \? 'Alt\+Shift\+ArrowLeft Alt\+Shift\+ArrowRight' : null"/);
  assert.match(strip, /@keydown\.left\.prevent="\(e\) => \(reorderable && e\.altKey && e\.shiftKey \? moveActive\(-1\) : selectNext\(-1\)\)"/);
  for (const [file, src, key] of [['WorkspaceRail', rail, '`rail:${ this.workspace?.name || \'\' }`'], ['AgentPanel', panel, '\'agent-panel\'']]) {
    assert.match(src, /reorderable\n\s+@changed="on\w+"\n\s+@reorder="reorderTabs"/, `${ file } asks`);
    assert.ok(src.includes(`writeTabOrder(${ key }, order);`), `${ file } keeps it`);
  }
  assert.match(rail, /return closedOf\(orderedBy\(this\.mine\(this\.conversations\), this\.tabOrder\), this\.closedMarks, \{ preview: this\.closedPreview, rows: this\.convRows \}\)\.open/, 'in the dragged order, less the ones closed from their tab (W6)');
  assert.match(panel, /v-for="\(session, i\) in orderedSessions"/);
});
