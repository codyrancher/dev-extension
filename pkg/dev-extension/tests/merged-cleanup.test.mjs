// The sidebar no longer shows the merged-workspaces cleanup offer or the stale dev-api banner (2026-11-24).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sidebar = fs.readFileSync(path.join(PKG, 'components/DevSidebar.vue'), 'utf8');

test('the sidebar does not render the merged cleanup offer, modal, or stale dev-api banner', () => {
  assert.doesNotMatch(sidebar, /dev-merged-offer|dev-merged-cleanup|dev-merged-modal/);
  assert.doesNotMatch(sidebar, /dev-sidebar-as-of|dev-api is not answering/);
});
