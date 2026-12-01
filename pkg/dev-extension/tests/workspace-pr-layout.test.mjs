/**
 * The pull request view's layout (the pr-modal design, 2026-11-27), as its source says it: one scroller, the status
 * block, a tracker that is the workspace's own FindingsSection, the tabs, and one split button in the header. What
 * the sentence, the face and the feed say is pr-view.mjs's, tested in pr-view.test.mjs; this holds the view to
 * drawing them, and to what went (the "Your review" box, the index column, LocalComment, Ship it).
 *
 * `node --test pkg/dev-extension/tests/*.test.mjs`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const pr = read('components/WorkspacePr.vue');
const template = pr.slice(pr.indexOf('<template>'));

test('one component: the tracker is FindingsSection, and LocalComment and PrIndex are gone', () => {
  assert.equal(fs.existsSync(path.join(PKG, 'components/pr/LocalComment.vue')), false);
  assert.equal(fs.existsSync(path.join(PKG, 'components/pr/PrIndex.vue')), false);
  assert.doesNotMatch(pr, /LocalComment\.vue|PrIndex/);
  assert.match(pr, /import FindingsSection from '\.\/review\/FindingsSection\.vue';/);
  // Findings, then replies, each deciding through the header (`decision="host"`), with the hooks §5.3 names.
  assert.match(template, /ref="findingsRef"[\s\S]{0,700}decision="host"\n\s+:position-attrs="\{ 'data-pr-tracker': 'findings' \}"/);
  assert.match(template, /ref="repliesRef"[\s\S]{0,700}decision="host"\n\s+:position-attrs="\{ 'data-pr-tracker': 'replies' \}"/);
  assert.match(template, /:section="\{ id: 'pr-replies', title: repliesHeading \}"/);
  assert.match(template, /v-if="detail && trackerShown && \(tab === 'findings' \|\| tab === 'replies' \|\| \(!findingsBox && !repliesBox && pendingOnGithub\)\)"[\s\S]{0,300}data-pr-tracker-box/);
  // Findings come from the rail's own builder, so both hosts draw the same objects.
  assert.match(pr, /findingsItem\(\{ \.\.\.detail\.value, localComments: localComments\.value \}, \{ pr: number\.value, repo: repo\.value, kinds: kinds\.value \}\)/);
});

test('nothing unsent, nothing drawn: no "Your review" box, no PR-level composer, no index column', () => {
  for (const gone of [/Your review/, /data-anchor="your-review"/, /Nothing of yours/, /Add a comment for the whole PR/, /Comments index/, /No reviewers assigned yet/, /Merging is blocked/, /Ship it/, /Mark all good/, /pr-state-line/]) {
    assert.doesNotMatch(template, gone, String(gone));
  }
  assert.match(pr, /const trackerShown = computed\(\(\) => !!findingsBox\.value \|\| !!repliesBox\.value \|\| pendingOnGithub\.value > 0\);/);
});

test('the header: the number as a link, the author, the title, one state badge, one split button before ×; on a phone the face in the footer', () => {
  const head = template.slice(template.indexOf('<template #head>'), template.indexOf('</template>', template.indexOf('<template #head>')));

  // One action button (action-registry.mjs): prFace and prMenu as the view's own presses, and Edit actions….
  assert.equal((head.match(/<ActionButton\b/g) || []).length, 1);
  assert.doesNotMatch(head, /<UiButton|<UiLink|<UiLinkAction/);
  assert.match(head, /:button="prButton"[\s\S]{0,600}menu-min="220px"\n\s+menu-max="320px"/);
  assert.match(template, /<template #footer>\n\s+<ActionButton\n\s+v-if="detail && sheetNarrow"[\s\S]{0,700}block\n\s+:sheet="true"\n\s+:sheet-title="detail\.meta\.title"/);
  assert.match(pr, /const offered = \[face\.value, \.\.\.menuRows\.value\.filter\(\(r: Json\) => !r\.divider\)\]/);
  // The number links to GitHub and the author to their profile, then the title and one state badge (the second
  // "approved" badge went, the sentence says it); no "N items need you" (the second design, 2026-11-30).
  const title = template.slice(template.indexOf('<template #title>'), template.indexOf('<template #head>'));

  assert.match(title, /<UiLink\n\s+v-if="detail && !sheetNarrow"\n\s+:href="detail\.meta\.url"\n\s+external\n\s+data-testid="pr-number"/);
  assert.match(title, /data-testid="pr-author"/);
  assert.equal((title.match(/:tone="stateTone"/g) || []).length, 1);
  assert.doesNotMatch(title, /need you|needs you/);
});

test('one scroller, the bands in order, the tab bar in a StickyBar, Files as tall as the scroller under it', () => {
  const at = (needle) => template.indexOf(needle);

  assert.match(template, /<Box\n\s+ref="scrollEl"\n\s+scroll="y"\n\s+fill\n\s+scroll-pad-top="42"/);
  // The sentence and the reviewers are the conversation's Summary row now, not a band over the tabs.
  assert.ok(at('<StickyBar') < at('data-testid="pr-status"'), 'the tabs, then the summary\'s sentence');
  assert.ok(at('data-testid="pr-status"') < at('layout="strip"'), 'the sentence, then the reviewers');
  assert.ok(at('<StickyBar') < at('data-pr-tracker-box'), 'the tabs before the tracker');
  assert.match(template, /<StickyBar\n\s+v-if="detail"\n\s+controls\n\s+>\n\s+<Row[\s\S]{0,200}<UiTabBar[\s\S]{0,100}size="sm"/);
  assert.match(template, /:min-height="`\$\{ filesHeight \}px`"\n\s+:max-height="`\$\{ filesHeight \}px`"/);
  assert.match(pr, /filesHeight\.value = Math\.max\(240, el\.clientHeight - 32 - 10\);/);
});

test('the summary row: the sentence as a status row, the reviewers strip with every review state, the facts, the description', () => {
  assert.match(template, /v-if="e\.kind === 'summary'"\n\s+gap="3"\n\s+data-testid="pr-status-block"/);
  assert.match(template, /<Row\n\s+role="status"[\s\S]{0,200}data-testid="pr-status"\n\s+data-pr-focus="status"/);
  assert.match(template, /<Reviewers\n\s+:ref="setReviewersRef"\n\s+layout="strip"[\s\S]{0,500}:viewer="viewerLogin\(\)"/);
  assert.equal((template.match(/<Reviewers\b/g) || []).length, 1, 'one reviewers strip, in the summary');
  // Every non-author review's state, DISMISSED included: #19667 said "No reviewers assigned yet" because it was dropped.
  assert.match(pr, /reviewed: reviewerRows\.value\.filter\(\(r: Json\) => r\.state !== 'REQUESTED' && keep\(r\.login\)\)/);
  assert.match(pr, /reviewerSuggestions\(detail\.value, /);
  assert.match(template, /<UiFacts\n\s+layout="strip"\n\s+:rows="detailFacts"/);
  assert.match(template, /aria-label="Description"/);
});

test('the conversation: one view of everything, the ⓘ popover beside the tabs, sections with their own filters, every entry a row opened in place', () => {
  assert.doesNotMatch(template, /aria-label="Which comments to show"/, 'no Needs you / Waiting / Everything picker: it always shows everything');
  assert.match(pr, /const filterNow = computed\(\(\) => 'all'\);/);
  assert.match(template, /icon="icon-info"\n\s+size="md"\n\s+aria-label="Keyboard shortcuts"/);
  assert.doesNotMatch(template, /J and K go to/);
  assert.match(template, /:clamp="descWhole \? '' : '160px'"\n\s+clamp-label="Show the whole description"/);
  assert.match(template, /clamp="72px"\n\s+clamp-label="Show the whole review"/);
  assert.match(template, /v-for="sec in sections"[\s\S]{0,200}as="section"/);
  assert.match(template, /role="group"\n\s+:aria-label="`Show in \$\{ sec\.label \}`"/);
  assert.match(template, /<UiChip\n\s+v-for="k in sec\.kinds"[\s\S]{0,200}:hue="k\.on \? k\.hue : ''"/);
  assert.match(template, /@click="setKinds\(sec\.id, sec\.keys, true\)"[\s\S]{0,80}All/);
  assert.match(template, /@click="setKinds\(sec\.id, sec\.keys, false\)"[\s\S]{0,80}Clear/);
  assert.match(template, /<UiFeedRow\n\s+v-for="e in sec\.rows"\n\s+:key="e\.key"\n\s+:open="rowOpen\(e\)"/);
  assert.match(template, /:code="partOn\(sec\.id, 'code'\)"\n\s+:latest="!partOn\(sec\.id, 'earlier'\)"/);
  assert.match(template, /:data-anchor="e\.key"/);
});

test('the props and emits the rail binds: `verdict`, and `action` for the skills the host runs', () => {
  assert.match(pr, /verdict\?: string;/);
  assert.match(pr, /\(e: 'action', id: string\): void;/);
  assert.match(pr, /emit\('action', 'review-new-commits'\);/);
  assert.match(pr, /emit\('action', 'address-feedback'\);/);
  // Hosted in a workspace means a workspace name: WorkspaceModal passes `{ name: '', repo }`.
  assert.match(pr, /const hosted = computed\(\(\) => !!props\.workspace\?\.name\);/);
});

test('every write asks first: approve, the summary, re-run, ready, merge', () => {
  // "Ship it without comments" asks through the findings section's shipWithout(), or with no findings, here.
  assert.match(pr, /if \(findingsRef\.value\) \{\n\s+await findingsRef\.value\.shipWithout\(\);\n\n\s+return;\n\s+\}\n\s+if \(!await ask\(shipWithoutQuestion\(number\.value, 0\)\)\) \{/);
  assert.doesNotMatch(template, /v-if="approveOpen"/, 'no second approve dialog, and none that deletes the findings');
  assert.match(template, /<UiModal\n\s+v-if="summaryOpen"[\s\S]{0,600}:rows="6"/);
  assert.match(pr, /title: `Re-run the failed checks on #\$\{ number\.value \}\?`/);
  assert.match(pr, /title: `Mark #\$\{ number\.value \} ready for review\?`/);
  assert.match(pr, /title: `Squash and merge #\$\{ number\.value \}\?`/);
});

test('the phone action sheet keeps the caret menu\'s group dividers', () => {
  const view = fs.readFileSync(new URL('../components/WorkspacePr.vue', import.meta.url), 'utf8');
  const sheet = fs.readFileSync(new URL('../ui/base/UiActionSheet.vue', import.meta.url), 'utf8');

  const button = fs.readFileSync(new URL('../components/actions/ActionButton.vue', import.meta.url), 'utf8');

  assert.match(view, /<ActionButton\n\s+v-if="detail && sheetNarrow"/);
  // The sheet is the action button's: its actions, a rule, the place's own rows, a rule, Edit actions….
  assert.match(button, /\.\.\.\(own\.length \? \[\{ id: '__own', divider: true \}, \.\.\.own\] : \[\]\),\n\s+\{ id: '__last', divider: true \},/);
  assert.match(sheet, /<div\n\s+v-if="row\.divider"\n\s+role="separator"\n\s+class="ui-action-sheet__divider"\n\s+\/>\n\s+<button\n\s+v-else/);
});

test('a finding and a drafted reply show the lines they are on at every width, a phone\'s too (the person, 2026-12-01)', () => {
  const view = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'components', 'WorkspacePr.vue'), 'utf8');

  // The cards' `code` defaults on; the PR view used to turn it off under a phone's width, leaving a path and no code.
  assert.doesNotMatch(view, /:code="!sheetNarrow"/);
});
