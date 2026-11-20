// Workspaces whose PR merged, offered for deleting (2026-11-20): it was done by hand, three times in a day,
// by asking an agent to find and delete them. The sidebar says how many, a modal lists them with every one
// picked, and deletes the picked ones one after another; the offer can be put away until another merges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sidebar = fs.readFileSync(path.join(PKG, 'components/DevSidebar.vue'), 'utf8');

test('merged or closed, and not already being deleted, is what is offered', () => {
  assert.match(sidebar, /\.filter\(\(workspace\) => workspace\.state !== 'removing' && this\.statuses\[workspace\.name\]\?\.stage === 'merged'\)/);
  assert.match(sidebar, /closed: status\.stageLabel === 'Closed',/);
});

test('the offer under the heading, put away until another merges, kept in this browser', () => {
  assert.match(sidebar, /v-if="mergedOffer\.length"[\s\S]*?data-testid="dev-merged-offer"/);
  assert.match(sidebar, /return this\.mergedWorkspaces\.some\(\(w\) => !hidden\.has\(w\.name\)\) \? this\.mergedWorkspaces : \[\];/);
  assert.match(sidebar, /writeKept\('merged-offer-hidden', this\.cleanupHidden\.join\(','\)\);/);
});

test('every one picked to start with; deleted one after another; a failure is said on its row and kept picked', () => {
  assert.match(sidebar, /this\.cleanup = \{ picked: this\.mergedWorkspaces\.map\(\(w\) => w\.name\), busy: false, done: \[\], failed: \{\} \};/);
  assert.match(sidebar, /for \(const name of names\) \{\n\s+try \{\n\s+await deleteWorkspace\(this\.\$store, name\);/);
  assert.match(sidebar, /this\.cleanup = \{ \.\.\.this\.cleanup, busy: false, picked: names\.filter\(\(n\) => this\.cleanup\.failed\[n\]\) \};/);
  assert.match(sidebar, /@close="cleanup\.busy \|\| \(cleanup = null\)"/, 'not closed in the middle of deleting');
});
