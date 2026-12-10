// The Approve modal, without its Attach section (2026-11-20): the workspace's recordings listed for attaching, or
// a file from this machine, uploaded and embedded in the approval's message. Unused; taken out with what fed it.
// Its message box went with it on 2026-11-28 and came back on 2026-12-09, at the person's asking: every review action
// asks with the same optional box, whose words go at the top of the review (review-post.mjs REVIEW_NOTE_BOX).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('Approve is "Ship it without comments": a question naming the PR and the count, with the box, no attachments', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.doesNotMatch(rail, /title="Your message"|Approve PR #/, 'no dialog of its own (2026-11-28)');
  assert.match(rail, /const note = await this\.askText\(shipWithoutQuestion\(pr, live\.length\)\);/);
  assert.doesNotMatch(rail, /async attachFile\(|async attach\(file\)/);
  assert.doesNotMatch(read('reviews.ts'), /export async function attachToPr\(/);
});

test('every review action asks with the same optional box, and its words reach GitHub as the review\'s body', () => {
  const section = read('components/review/FindingsSection.vue');
  const pr = read('components/WorkspacePr.vue');
  const post = read('review-post.mjs');
  const findings = read('review-findings.ts');
  const reviews = read('reviews.ts');

  assert.match(post, /export const REVIEW_NOTE_BOX = \{ input: true, optional: true, placeholder: '[^']+' \};/, 'optional: an empty box is an answer');
  // Ask for changes, Ship it with comments and Post comments: the walk's post.
  assert.match(section, /const note = await this\.askText\(\{\n\s+title: {8}`Post \$\{ n \} finding[\s\S]{0,260}\.\.\.REVIEW_NOTE_BOX,\n\s+\}\);\n\n\s+if \(note === null\) \{\n\s+return;\n\s+\}\n\s+await this\.post\(verdict, note\);/);
  assert.match(section, /await postFindings\(this\.prNumber, this\.repo, event, note\)/);
  // Approve without the findings, from the walk and the rail: the note to the approval.
  assert.match(findings, /const \{ url \} = await approve\(pr, repo, note\);/);
  assert.match(reviews, /note \? \{ event: 'APPROVE', body: note \} : \{ event: 'APPROVE' \}/);
  // The replies' send, and the view's joint post (the findings' review carries it).
  assert.match(section, /note\.trim\(\) \? \{ \.\.\.opts, body: note\.trim\(\) \} : opts/);
  assert.match(pr, /const note = await askText\(bothQuestion\(number\.value, f\.all, r\.all\)\);/);
  // A cancel is never a post: every caller returns on null before it writes.
  for (const src of [section, pr, read('components/WorkspaceRail.vue')]) {
    assert.doesNotMatch(src, /await (this\.)?askQuestion\((shipWithoutQuestion|bothQuestion)\(/, 'no review action asks without its box');
  }
});

