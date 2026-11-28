// The Approve modal, without its Attach section (2026-11-20): the workspace's recordings listed for attaching, or
// a file from this machine, uploaded and embedded in the approval's message. Unused; taken out with what fed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('Approve is "Ship it without comments": a question naming the PR and the count, no message box, no attachments', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /title="Your message"|Approve PR #/, 'no dialog of its own (2026-11-28)');
  assert.match(rail, /if \(!await this\.askQuestion\(shipWithoutQuestion\(pr, live\.length\)\)\) \{/);
  assert.doesNotMatch(rail, /async attachFile\(|async attach\(file\)/);
  assert.doesNotMatch(read('reviews.ts'), /export async function attachToPr\(/);
});
