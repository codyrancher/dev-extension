// "Ship it without comments" and a phone's Delete in sight (the person, 2026-11-28), in the pull request view's
// Conversation tab since the findings sheet went (2026-12-06), which took its links to Your threads and the comments
// outside them with it. The pure rules run here; the components are held to them by their source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SHIP_WITHOUT, prFace, prMenu,
} from '../components/pr/pr-view.mjs';
import { sectionFocus, sectionFallback } from '../workspace-link.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const section = read('components/review/FindingsSection.vue');
const labels = (rows) => rows.map((r) => (r.divider ? '┊' : r.label));

const theirs = {
  own: false, hosted: true, viewer: 'me', reviewers: [], filed: true, prLevelFinding: true,
  meta: { author: 'dev', state: 'OPEN', url: 'https://github.com/o/r/pull/19961', ci: {} },
};

test('the caret offers "Ship it without comments" at any time on someone else\'s pull request, never on the person\'s own', () => {
  assert.deepEqual(SHIP_WITHOUT, { id: 'ship-without', label: 'Ship it without comments' });
  const toGo = { ...theirs, findings: { all: 9, good: 0, ready: false, skipped: 0 } };
  const good = { ...theirs, findings: { all: 9, good: 9, ready: true, skipped: 0 } };
  const none = { ...theirs, findings: null, filed: false };

  for (const state of [toGo, good, none]) {
    assert.ok(labels(prMenu(state)).includes('Ship it without comments'), JSON.stringify(state.findings));
    assert.ok(!labels(prMenu({ ...state, own: true, meta: { ...state.meta, author: 'me' } })).includes('Ship it without comments'), 'own');
  }
  const aside = { ...theirs, findings: { all: 0, good: 0, ready: false, skipped: 9 } };

  assert.equal(prFace(aside).id, SHIP_WITHOUT.id, 'every finding set aside: nothing left but to approve');
  assert.ok(![prFace, prMenu].some((of) => JSON.stringify(of({ ...aside, myReview: { state: 'APPROVED' } })).includes(SHIP_WITHOUT.id)), 'and once approved it is shipped already');
  assert.ok(!prMenu(toGo).some((r) => r.id === 'approve-without'), 'one row, not two ways to approve');
});

test('the view\'s caret: the same row with what it records, unless the pull request is the person\'s', () => {
  assert.match(section, /import \{ SHIP_WITHOUT, ageShort \} from '\.\.\/pr\/pr-view\.mjs';/);
  const approved = { ...theirs, myReview: { state: 'APPROVED' } };

  assert.ok(!labels(prMenu(approved)).includes('Ship it without comments'), 'approved already');
  assert.ok(labels(prMenu({ ...approved, since: { shas: ['a'] } })).includes('Ship it without comments'), 'until there are new commits');
  assert.equal(prMenu({ ...theirs, findings: { all: 3, good: 1, ready: false, skipped: 0 } }).find((r) => r.id === SHIP_WITHOUT.id).description, 'Approves on GitHub. Your 3 findings are not posted');
  assert.match(section, /if \(id === SHIP_WITHOUT\.id\) \{\n\s+this\.shipWithout\(\);/, 'its press, through the walk\'s ref');
  // The view says whose pull request it is; the rail hosts no findings section to say it to any more.
  assert.match(read('components/WorkspacePr.vue'), /:collapsed="trackerCollapsed"\n\s+:own="ownPr"\n\s+:approved="[^"]+"\n\s+@walk="onWalk"/);
  assert.doesNotMatch(read('components/WorkspaceRail.vue'), /ownPr|discussSessionsShown/);
});

test('one implementation: an approval with nothing posted, then every finding in play marked skipped, one write each', () => {
  const ship = section.slice(section.indexOf('async shipWithout() {'), section.indexOf('async setSkipped('));
  const shared = /const \{ notice \} = await shipWithoutComments\((this\.prNumber|pr), this\.repo, live, \{\n\s+note,\n\s+approve: approveWithNothing,/;

  assert.match(ship, /if \(this\.own \|\| this\.shipping \|\| this\.posting \|\| !this\.prNumber \|\| !this\.walk\) \{/, 'the Conversation tab\'s walk');
  assert.match(ship, /const note = await this\.askText\(shipWithoutQuestion\(this\.prNumber, live\.length\)\);\n\n\s+if \(note === null\) \{\n\s+return;/, 'asks first, with the box for the review\'s top comment');
  assert.match(ship, shared, 'the one implementation (review-findings.ts shipWithoutComments)');
  assert.match(ship, /mark: {4}\(c\) => this\.change\(c, \(\) => updateComment\(this\.prNumber, c\.id, \{ status: 'skipped' \}, this\.repo\)\)/);
  assert.doesNotMatch(ship, /deleteComment|postFindings|submitReview/, 'nothing deleted, nothing posted');
  assert.match(section, /await this\.change\(c, \(\) => updateComment\(this\.prNumber, c\.id, \{ status \}, this\.repo\)\)/);
  // The pull request view's row runs the section's own, through its ref.
  const pr = read('components/WorkspacePr.vue');

  assert.match(pr, /case 'ship-without':\n\s+shipWithout\(\);/);
  assert.match(pr, /if \(walkRef\.value && findingsCount\.value\) \{\n\s+await walkRef\.value\.shipWithout\(\);/);
  assert.doesNotMatch(pr, /approvePr\(/, 'the approval that deleted the findings is gone from the view');
  // Next up hears a submitted review.
  assert.match(section, /'review-submitted'\);/);
  assert.match(pr, /@posted="findingsPosted"/);
});

test('dev-api keeps a finding skipped, and never posts one', () => {
  const server = read('dev-api/server.mjs');
  const submit = read('dev-api/review-submit.mjs');

  assert.match(server, /if \(body\.status === 'approved' \|\| body\.status === 'pending' \|\| body\.status === 'skipped'\) \{\n\s+existing\.status = body\.status;/);
  assert.match(submit, /\.filter\(\(c\) => !c\.submitted_at && c\.status !== 'skipped'\);/);
});

test('the skipped findings: a folded "Skipped (N)" row, each restorable, with Undo', () => {
  assert.match(section, /<UiDisclosure\n\s+v-if="skippedShown\.length"\n\s+v-model:open="skippedOpen"\n\s+row\n\s+data-testid="findings-skipped"\n\s+>\n\s+<template #summary>\n\s+Skipped \(\{\{ skippedItems\.length \}\}\)/);
  assert.match(section, /data-testid="finding-restore"\n\s+@click="restore\(\[row\.c\]\)"/);
  assert.match(section, /data-testid="findings-restore-all"\n\s+@click="restore\(skippedItems\)"/);
  assert.match(section, /async restore\(list\) \{\n\s+const done = await this\.setSkipped\(list, 'pending'\);\n\n\s+if \(done\) \{\n\s+this\.undo = \{ restored: list\.slice\(0, done\) \};/, 'back to pending, one write each, then Undo');
  assert.match(section, /if \(was\.restored\) \{\n\s+this\.setSkipped\(was\.restored, 'skipped'\);/, 'Undo skips them again');
  assert.match(section, /return `Restored \$\{ u\.restored\.length \}`;/);
  // Once every finding is skipped: what was done, and the view's face has nothing to post.
  assert.match(section, /data-testid="findings-shipped"/);
  // Set aside is not approved: "Approved on GitHub" stood here before the person had approved anything.
  const body = section.match(/\n    shippedSaid\(\) \{\n([\s\S]*?)\n    \},/)[1];
  const said = (approved, findings) => new Function('shippedLine', body).call({ approved, findings }, (n) => `Approved, ${ n } skipped`);

  assert.equal(said(false, { all: 0, skipped: 3 }), '');
  assert.equal(said(true, { all: 0, skipped: 3 }), 'Approved, 3 skipped');
  assert.equal(said(true, { all: 1, skipped: 2 }), '', 'one is still in play');
  assert.match(read('components/WorkspacePr.vue'), /:approved="myReview\?\.state === 'APPROVED'"/);
});

test('Delete in sight as a danger button beside Edit and Discuss at every size (44 on a phone), no ⋯; it still asks', () => {
  const actions = section.slice(section.indexOf('data-testid="finding-actions"'), section.indexOf('<CommentDiscussion'));

  assert.match(actions, /<UiButton\n\s+:size="narrow \? 'large' : 'small'"\n\s+variant="danger"/);
  assert.doesNotMatch(actions, /<UiMenu|v-if="narrow"\n\s+size="large"\n\s+variant="danger"/, 'no ⋯ for a lone Delete, on a desktop either');
  assert.equal((actions.match(/variant="primary"/g) || []).length, 0, 'Mark good is the one filled button');
  assert.match(actions, /:variant="c\.status === 'approved' \? 'success' : 'primary'"/);
  assert.match(section, /async deleteFinding\(c\) \{\n\s+if \(!await this\.askQuestion\(\{\n\s+title: {8}'Delete this finding\?',\n\s+message: {6}'It hasn\\'t been posted, and deleting it can\\'t be undone\.',/);
});

test('a link to a view the walk replaced (2026-12-05) lands on the first thing that needs the person', () => {
  assert.match(read('components/WorkspacePr.vue'), /if \(key\.startsWith\('filter:'\)\) \{\n\s+landNeedsYou\(\);/);
});

test('no links line and no sheet: the walk draws every thread, so the findings link to nothing of their own', () => {
  const rail = read('components/WorkspaceRail.vue');
  const pr = read('components/WorkspacePr.vue');

  assert.doesNotMatch(section, /findingsLinkRows|linkRows|linksInFoot|data-testid="findings-links"|data-testid="findings-foot"|\$emit\('link'/);
  assert.doesNotMatch(read('rail-links.mjs'), /findingsLinkRows/);
  assert.doesNotMatch(read('workspace-rail.ts'), /findingsLinks|FindingsLinks/);
  assert.doesNotMatch(rail, /followFindingsLink|:pinned=|findingsSheet/);
  assert.doesNotMatch(pr, /:links=|@link=/);
  // The rail's dialog still takes a section of its own, scrolled as a whole (its other sections: artifacts, the change).
  assert.match(rail, /<DevModal\n\s+v-if="shownSection"\n\s+size="large"\n\s+:padded="true"\n/);
  // The first thread with a reply since the review is still a place a link can name: the first that needs the person.
  assert.deepEqual(sectionFocus('first-new'), { kind: 'first-new', id: '' });
  assert.equal(sectionFallback('your-threads', 'first-new'), 'first:needs-you');
});

test('a destructive button is drawn in the error color, never filled, over the secondary\'s own colors', () => {
  const button = read('ui/base/UiButton.vue');

  assert.match(button, /\.ui-button\.ui-button--danger\.variant-secondary,\n\.ui-button\.ui-button--danger\.variant-secondary:hover:not\(:disabled\),\n\.ui-button\.ui-button--danger\.variant-secondary:active:not\(:disabled\) \{\n\s+border-color: var\(--status-error, var\(--error\)\);\n\s+color: {8}var\(--status-error, var\(--error\)\);/, 'outranks RcButton\'s .btn.variant-secondary, which drew it in the accent');
  assert.match(button, /:hover:not\(:disabled\) \{\n\s+background: color-mix\(in srgb, var\(--status-error, var\(--error\)\) 10%, transparent\);/);
  assert.match(button, /:active:not\(:disabled\) \{\n\s+background: color-mix\(in srgb, var\(--status-error, var\(--error\)\) 18%, transparent\);/);
  assert.match(button, /\.ui-button\.ui-button--danger\.variant-secondary:focus-visible \{\n\s+outline: {8}var\(--dev-focus-ring\);/);
  assert.match(button, /:variant="variant === 'danger' \|\| variant === 'success' \? 'secondary' : variant"/, 'the secondary\'s shape, not filled');
  assert.match(read('ui/catalog.json'), /`variant=\\"danger\\"` for a destructive action: the error color on the secondary's shape, never filled/);
});

test('the rail\'s Actions-row Ship it and Approve run the same: asked first by the count, findings kept and skipped', () => {
  const rail = read('components/WorkspaceRail.vue');
  const approve = rail.slice(rail.indexOf('    async openApprove() {'), rail.indexOf('/** Restart CI', rail.indexOf('    async openApprove() {')));

  assert.match(approve, /const live = \(await listComments\(pr, this\.repo\)\)\.filter\(\(c\) => !c\.submitted_at && c\.status !== 'skipped'\);/, 'counted fresh, whether the sheet is open or not');
  assert.match(approve, /const note = await this\.askText\(shipWithoutQuestion\(pr, live\.length\)\);\n\n\s+if \(note === null\) \{\n\s+return false;/, 'the same question, "Approve #N?" with none, and the same box');
  assert.match(approve, /const \{ notice \} = await shipWithoutComments\(pr, this\.repo, live, \{\n\s+note,\n\s+approve: approveWithNothing,\n\s+mark: {4}\(c\) => updateComment\(pr, c\.id, \{ status: 'skipped' \}, this\.repo\)/);
  assert.match(approve, /this\.taskFinished\('review-submitted'\);/);
  assert.doesNotMatch(approve, /approvePr|deleteComment/, 'nothing deleted');
  assert.doesNotMatch(rail, /v-if="approving"|approvePr\(/, 'the old dialog, which dropped the findings, is gone');
});
