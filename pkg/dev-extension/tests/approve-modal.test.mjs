// The Approve modal, without its Attach section (2026-11-20): the workspace's recordings listed for attaching, or
// a file from this machine, uploaded and embedded in the approval's message. Unused; taken out with what fed it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('Approve asks for the message and nothing else', () => {
  const rail = read('components/WorkspaceRail.vue');
  const modal = rail.slice(rail.indexOf(':title="`Approve PR #${ status.pr }`"'), rail.indexOf('</DevModal>', rail.indexOf(':title="`Approve PR #${ status.pr }`"')));

  assert.match(modal, /title="Your message"/);
  assert.doesNotMatch(modal, /title="Attach"|From this machine|approveFile/);
  assert.doesNotMatch(modal, /Goes on the PR as the approval's body/, 'nor the line under the box (2026-11-20)');
  assert.match(rail, /this\.approving = \{ message: '', error: '' \};/, 'nothing listed or read when it opens');
  assert.doesNotMatch(rail, /async attachFile\(|async attach\(file\)/);
  assert.doesNotMatch(read('reviews.ts'), /export async function attachToPr\(/);
});
