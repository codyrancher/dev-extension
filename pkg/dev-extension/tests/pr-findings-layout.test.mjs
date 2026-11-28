// WorkspacePr's findings layout (Next up's findings sheet, 2026-11-27) is gone: findings are the workspace's own
// FindingsSection, in the page and in the workspace modal My Work opens, so WorkspacePr is only the full view the
// workspace rail opens, and nothing of the sheet should creep back into it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const pr = read('../components/WorkspacePr.vue');

test('WorkspacePr has no findings layout: no prop, no sheet tabs, no finding view or footer', () => {
  assert.doesNotMatch(pr, /findingsLayout/);
  assert.doesNotMatch(pr, /layout === 'findings'|layout\?: 'full' \| 'findings'/);
  assert.doesNotMatch(pr, /pr-finding-view|pr-findings-footer|pr-sheet-/);
  assert.doesNotMatch(pr, /sheetTab|defineExpose/);
});

test('FindingsSection is the rail\'s alone: it reads nothing itself and holds no page or discussions of its own', () => {
  const section = read('../components/review/FindingsSection.vue');

  assert.doesNotMatch(section, /gatherEvidence|recomposeEvidence|holdPr|knownStatus|openDiscussions|rememberDiscussion|Look closer/);
  // Whose pull request it is comes from the host (`own`, for "Ship it without comments"); the section works out none.
  assert.match(section, /own: \{\n\s+type: {4}Boolean,\n\s+default: false,/);
  assert.doesNotMatch(section, /viewerLogin|githubLogin|meta\.author/);
  assert.match(section, /section: \{\n\s+type: {5}Object,\n\s+required: true,/);
});
