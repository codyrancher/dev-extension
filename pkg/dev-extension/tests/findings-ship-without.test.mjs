// "Ship it without comments", a phone's Delete in sight, and the findings' links to Your threads and the comments
// outside them (the person, 2026-11-28). The pure rules run here; the components are held to them by their source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SHIP_WITHOUT, prMenu, feedEntries, chipCounts, filterEntries, filterName, isOutside,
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
  assert.ok(!labels(prMenu({ ...theirs, findings: { all: 0, good: 0, ready: false, skipped: 9 } })).includes('Ship it without comments'), 'every finding skipped: already shipped');
  assert.ok(!prMenu(toGo).some((r) => r.id === 'approve-without'), 'one row, not two ways to approve');
});

test('the findings footer\'s caret: the same row with the same words, after a divider, unless the pull request is the person\'s', () => {
  assert.match(section, /import \{ SHIP_WITHOUT, ageShort \} from '\.\.\/pr\/pr-view\.mjs';/);
  assert.match(section, /const ship = this\.ownPr \? \[\] : \[\{ id: 'ship-divider', divider: true \}, \{ \.\.\.SHIP_WITHOUT, description: postEffect\('ship', t\.all\) \}\];/);
  assert.match(section, /what: `Mark the other \$\{ left \} good first`, description: postEffect\(v\.id, t\.all\),\n\s+\}\)\), \.\.\.ship\];/, 'while findings are still to go');
  assert.match(section, /label: `Post \$\{ t\.all \} finding\$\{ t\.all === 1 \? '' : 's' \} · \$\{ verdictWords\(v\.id\) \}`, description: postEffect\(v\.id, t\.all\),\n\s+\}\)\), \.\.\.ship\];/, 'once every one is marked good');
  assert.match(section, /if \(id === SHIP_WITHOUT\.id\) \{\n\s+this\.shipWithout\(\);/, 'its press, from the menu or the phone\'s sheet');
  // The phone's sheet keeps the divider and the row.
  assert.match(section, /decideSheetRows\(\) \{\n\s+return this\.decideMenu\.map\(\(row\) => \(row\.divider \? \{ id: row\.id, divider: true \}/);
  assert.match(section, /:items="decideSheetRows"/);
  // Both hosts say whose pull request it is.
  assert.match(read('components/WorkspacePr.vue'), /:collapsed="trackerCollapsed"\n\s+:own="ownPr"\n\s+@walk="onWalk"/);
  assert.match(read('components/WorkspaceRail.vue'), /:sessions="discussSessionsShown"\n\s+:own="ownPr"/);
  assert.match(read('components/WorkspaceRail.vue'), /return !me \|\| !author \|\| me === author;/, 'the rail: own until both are known');
});

test('one implementation: an approval with nothing posted, then every finding in play marked skipped, one write each', () => {
  const ship = section.slice(section.indexOf('async shipWithout() {'), section.indexOf('async setSkipped('));
  const shared = /const \{ notice \} = await shipWithoutComments\((this\.prNumber|pr), this\.repo, live, \{\n\s+approve: approveWithNothing,/;

  assert.match(ship, /if \(this\.own \|\| this\.shipping \|\| this\.posting \|\| !this\.prNumber \|\| !\(this\.isFindings \|\| this\.walk\)\) \{/, 'the findings section, or the Conversation tab\'s walk');
  assert.match(ship, /if \(!await this\.askQuestion\(shipWithoutQuestion\(this\.prNumber, live\.length\)\)\) \{\n\s+return;/, 'asks first');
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
  assert.match(section, /<UiDisclosure\n\s+v-if="skippedItems\.length"\n\s+v-model:open="skippedOpen"\n\s+row\n\s+data-testid="findings-skipped"\n\s+>\n\s+<template #summary>\n\s+Skipped \(\{\{ skippedItems\.length \}\}\)/);
  assert.match(section, /data-testid="finding-restore"\n\s+@click="restore\(\[row\.c\]\)"/);
  assert.match(section, /data-testid="findings-restore-all"\n\s+@click="restore\(skippedItems\)"/);
  assert.match(section, /async restore\(list\) \{\n\s+const done = await this\.setSkipped\(list, 'pending'\);\n\n\s+if \(done\) \{\n\s+this\.undo = \{ restored: list\.slice\(0, done\), at: this\.at \};/, 'back to pending, one write each, then Undo');
  assert.match(section, /if \(was\.restored\) \{\n\s+this\.setSkipped\(was\.restored, 'skipped'\);/, 'Undo skips them again');
  assert.match(section, /return `Restored \$\{ u\.restored\.length \}`;/);
  // Once every finding is skipped: what was done, and no footer to decide with.
  assert.match(section, /data-testid="findings-shipped"/);
  assert.match(section, /return t && !t\.all && t\.skipped \? shippedLine\(t\.skipped\) : '';/);
});

test('a phone: Delete in sight as a 44 danger button beside Edit and Discuss, no ⋯; it still asks', () => {
  const actions = section.slice(section.indexOf('data-testid="finding-actions"'), section.indexOf('<CommentDiscussion'));

  assert.match(actions, /<UiButton\n\s+v-if="narrow"\n\s+size="large"\n\s+variant="danger"/);
  assert.match(actions, /<UiMenu\n\s+v-else\n/, '⋯ only on a desktop, where it holds Delete');
  assert.equal((actions.match(/variant="primary"/g) || []).length, 0, 'Mark good is the one filled button');
  assert.match(actions, /:variant="c\.status === 'approved' \? 'success' : 'primary'"/);
  assert.match(section, /async deleteFinding\(c\) \{\n\s+if \(!await this\.askQuestion\(\{\n\s+title: {8}'Delete this finding\?',\n\s+message: {6}'It hasn\\'t been posted, and deleting it can\\'t be undone\.',/);
});

test('"Not in your threads": others\' words since the review, outside the person\'s threads, never a bot or their draft', () => {
  const since = { at: '2026-11-24T10:00:00Z', shas: [] };
  const card = (id, msgs, extra = {}) => ({
    id, where: extra.where || 'b.ts:1', thread: msgs.map(([who, at]) => ({ who, at, body: 'x' })), drafts: extra.drafts || [],
  });
  const items = [
    { kind: 'thread', thread: card(1, [['me', '2026-11-23T10:00:00Z'], ['dev', '2026-11-25T10:00:00Z']]) },
    { kind: 'thread', thread: card(2, [['other', '2026-11-25T10:00:00Z']]) },
    { kind: 'thread', thread: card(3, [['ci[bot]', '2026-11-25T10:00:00Z']]) },
    { kind: 'thread', thread: card(4, [['other', '2026-11-22T10:00:00Z']]) },
    { kind: 'thread', thread: card(5, [['other', '2026-11-25T11:00:00Z']], { where: 'discussion' }) },
    { kind: 'thread', thread: card(6, [['other', '2026-11-25T12:00:00Z']], { drafts: [{ id: 1, status: 'pending' }] }) },
  ];
  const entries = feedEntries({
    items, viewer: 'me', own: false, since,
  });

  assert.deepEqual(entries.filter(isOutside).map((e) => e.key), ['t:2', 't:5']);
  assert.equal(chipCounts(entries, { own: false, since }).outside, 2);
  assert.equal(chipCounts(entries, { own: true, since: null }).outside, null, 'none on one\'s own');
  assert.equal(filterName('outside'), 'outside');
  assert.deepEqual(filterEntries(entries, 'outside', since).map((e) => e.key), ['t:2', 't:5']);
  // The pull request view has no views to pick since the walk (2026-12-05): a link to this one lands on the first thing that needs the person.
  assert.match(read('components/WorkspacePr.vue'), /if \(key\.startsWith\('filter:'\)\) \{\n\s+landNeedsYou\(\);/);
});

test('the links line: links at the end of the findings, the counts in their names, pressed through the host', () => {
  // The workspace's own links (WorkspaceLinks): UiLinkAction in a wrapping Row, the count a small badge.
  // The workspace's sheet: one pinned footer block, the links on its left (a phone's row above) and the decision on
  // its right, claimed while there are links even with nothing left to decide. A host's: the section's last row.
  assert.match(section, /linksInFoot\(\) \{\n\s+return !this\.host && this\.linkRows\.length > 0;/);
  assert.match(section, /<UiModalHead :footer="footerShown \|\| linksInFoot">/);
  assert.match(section, /data-testid="findings-foot"\n\s+>\n[\s\S]{0,200}<Box\n\s+v-if="linksInFoot"\n\s+:fill="!narrow"\n\s+:min-width="narrow \? '100%' : ''"\n\s+>\n\s+<Row\n\s+gap="4"[\s\S]{0,400}<UiLinkAction\n\s+v-for="row in linkRows"[\s\S]{0,600}<\/Row>\n\s+<\/Box>\n[\s\S]{0,500}?data-testid="findings-effect"[\s\S]{0,200}?<UiSplitButton\n\s+v-if="footerShown && replies && replies\.ready"/, 'then the effect line (onboarding P4, R27), then the decision');
  assert.match(section, /<UiSplitButton\n\s+v-else-if="footerShown"\n\s+ref="decide"/);
  assert.match(section, /<template v-if="linkRows\.length && !linksInFoot">\n\s+<Divider \/>\n\s+<Box :pad-inline="heading \? 4 : null">\n\s+<Row\n\s+gap="4"\n\s+row-gap="0"\n\s+align="center"\n\s+wrap/);
  assert.match(section, /import \{ findingsLinkRows \} from '\.\.\/\.\.\/rail-links\.mjs';/, 'the workspace links\' own words and pills');
  assert.match(section, /<UiLinkAction\n\s+v-for="row in linkRows"\n\s+:key="row\.id"\n\s+:badge="row\.badge"\n\s+:badge-tone="row\.tone"\n\s+:title="row\.name"\n\s+:aria-label="row\.name"/);
  assert.match(read('components/WorkspaceLinks.vue'), /<UiLinkAction\n\s+v-for="link in links"/, 'the same primitive the workspace\'s links are');
  assert.match(section, /@click="\$emit\('link', row\.target\)"/);
  // At the end of the content, after the finding and the skipped row, never between the position row and the finding.
  assert.ok(section.indexOf('data-testid="findings-links"') > section.indexOf('</ThreadCard>'), 'after the finding');
  assert.ok(section.indexOf('data-testid="findings-links"') > section.indexOf('</UiDisclosure>'), 'after the skipped row');
  assert.ok(section.indexOf('data-testid="findings-links"') < section.indexOf('<UiModalHead'), 'not in the pinned footer');
  // The rail lands on its own section; the pull request view goes to its feed, or hands a section to its workspace.
  const rail = read('components/WorkspaceRail.vue');
  const pr = read('components/WorkspacePr.vue');

  assert.match(rail, /@link="followFindingsLink"/);
  assert.match(rail, /this\.linkWant = \{ section: target\.section, focus: target\.focus \|\| '' \};/);
  assert.match(rail, /const section = \/\^section:\(\[a-z0-9-\]\{1,60\}\)/, 'and from the pull request view inside it');
  // The pull request view's walk has every thread in it, so it draws no links to them (2026-12-05).
  assert.doesNotMatch(pr, /:links=|@link=/);
  // The first thread with a reply since the review is a place a link can name.
  assert.deepEqual(sectionFocus('first-new'), { kind: 'first-new', id: '' });
  assert.equal(sectionFallback('your-threads', 'first-new'), 'first:needs-you');
  assert.match(rail, /\} else if \(want\.kind === 'first-new'\) \{\n\s+index = items\.findIndex\(\(c\) => c\.fresh\);/);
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

test('the Findings sheet: the pager pinned at the top, the links and the decision at the bottom, only the finding scrolls', () => {
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /<DevModal\n\s+v-if="shownSection"\n\s+size="large"\n\s+:padded="true"\n\s+:fill="findingsSheet"/, 'a sheet that never scrolls itself');
  assert.match(rail, /<Stack\n\s+gap="3"\n\s+:fill="findingsSheet"\n\s+>/);
  assert.match(rail, /return !!s && FINDINGS_SECTIONS\.includes\(s\.id\) && \(s\.items \|\| \[\]\)\.some\(\(i\) => i\.kind === 'comments'\);/);
  assert.match(rail, /:pinned="findingsSheet"/);
  assert.match(section, /<Stack\n\s+gap="3"\n\s+:fill="pinned"\n\s+data-testid="findings-section"/);
  assert.match(section, /<Box\n\s+:scroll="pinned \? 'y' : 'none'"\n\s+:fill="pinned"\n\s+data-testid="findings-scroller"\n\s+>/, 'the one scroller, which a landing scrolls');
  const scroller = section.indexOf('data-testid="findings-scroller"');

  assert.ok(section.indexOf('data-testid="findings-position"') < scroller, 'the pager above it');
  assert.ok(section.indexOf('<ThreadCard') > scroller && section.indexOf('<UiDisclosure') > scroller, 'the finding and the skipped row in it');
  assert.ok(section.indexOf('data-testid="findings-links"') > section.indexOf('</UiDisclosure>\n        </Stack>\n      </Box>'), 'the links below it');
  assert.ok(section.lastIndexOf('data-testid="findings-links"') > section.indexOf('<UiModalHead'), 'and in the sheet, in its pinned footer');
});

test('the rail\'s Actions-row Ship it and Approve run the same: asked first by the count, findings kept and skipped', () => {
  const rail = read('components/WorkspaceRail.vue');
  const approve = rail.slice(rail.indexOf('    async openApprove() {'), rail.indexOf('/** Restart CI', rail.indexOf('    async openApprove() {')));

  assert.match(approve, /const live = \(await listComments\(pr, this\.repo\)\)\.filter\(\(c\) => !c\.submitted_at && c\.status !== 'skipped'\);/, 'counted fresh, whether the sheet is open or not');
  assert.match(approve, /if \(!await this\.askQuestion\(shipWithoutQuestion\(pr, live\.length\)\)\) \{\n\s+return;/, 'the same question, "Approve #N without comments?" with none');
  assert.match(approve, /const \{ notice \} = await shipWithoutComments\(pr, this\.repo, live, \{\n\s+approve: approveWithNothing,\n\s+mark: {4}\(c\) => updateComment\(pr, c\.id, \{ status: 'skipped' \}, this\.repo\)/);
  assert.match(approve, /this\.taskFinished\('review-submitted'\);/);
  assert.doesNotMatch(approve, /approvePr|deleteComment/, 'nothing deleted');
  assert.doesNotMatch(rail, /v-if="approving"|approvePr\(/, 'the old dialog, which dropped the findings, is gone');
});
