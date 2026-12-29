/**
 * The pull request view's layout (the pr-modal design, 2026-11-27), as its source says it: one scroller, the status
 * block, the tabs, a Conversation tab that is one walk drawn by the workspace's own FindingsSection (2026-12-05), and
 * one split button in the header. What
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
import { issueFilers, refKey } from '../linked-refs.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const pr = read('components/WorkspacePr.vue');
const template = pr.slice(pr.indexOf('<template>'));

test('one component: the Conversation tab\'s walk is FindingsSection, and LocalComment and PrIndex are gone', () => {
  assert.equal(fs.existsSync(path.join(PKG, 'components/pr/LocalComment.vue')), false);
  assert.equal(fs.existsSync(path.join(PKG, 'components/pr/PrIndex.vue')), false);
  assert.doesNotMatch(pr, /LocalComment\.vue|PrIndex/);
  assert.match(pr, /import FindingsSection from '\.\/review\/FindingsSection\.vue';/);
  // One section for the findings and the drafted replies together (the walk, 2026-12-05), deciding through the header.
  assert.equal((template.match(/<FindingsSection\b/g) || []).length, 1, 'one section, not one per kind');
  assert.match(template, /<FindingsSection\n\s+v-if="walkItem"\n\s+ref="walkRef"\n\s+walk\n/);
  assert.doesNotMatch(template, /decision="host"/, 'the walk has only one host since the findings sheet went (2026-12-06)');
  assert.match(template, /:section="\{ id: 'pr-conversation', title: 'Conversation' \}"/);
  // A discussion the tab has no place for is drawn at its top, right before the walk (WorkspacePr showAway).
  assert.match(template, /v-if="detail && tab === 'conversation'"\n\s+id="pr-view-conversation"\n\s+role="tabpanel"[\s\S]{0,2000}<Card\n\s+v-if="topDiscussion"[\s\S]{0,2600}<\/Card>\n\s+<FindingsSection/);
  assert.doesNotMatch(template, /data-pr-tracker-box|tab === 'findings'|tab === 'replies'/, 'no tracker over the tabs, no Findings or Replies tab');
  // Findings come from the rail's own builder, so the view draws what the rail counts.
  assert.match(pr, /findingsItem\(\{ \.\.\.detail\.value, localComments: localComments\.value \}, \{ pr: number\.value, repo: repo\.value, kinds: kinds\.value \}\)/);
});

test('nothing unsent, nothing drawn: no "Your review" box, no PR-level composer, no index column', () => {
  for (const gone of [/Your review/, /data-anchor="your-review"/, /Nothing of yours/, /Add a comment for the whole PR/, /Comments index/, /No reviewers assigned yet/, /Merging is blocked/, /Ship it/, /Mark all good/, /pr-state-line/]) {
    assert.doesNotMatch(template, gone, String(gone));
  }
  assert.match(pr, /const walkUnsent = computed\(\(\) => walkSaid\.value\.staged > 0 \|\| pendingOnGithub\.value > 0\);/);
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
  // The sentence is the page's one line of summary, over the tabs (2026-12-04); the reviewers are Overview's.
  assert.ok(at('data-testid="pr-status"') < at('<StickyBar'), 'the summary\'s sentence, then the tabs');
  assert.ok(at('<StickyBar') < at('<Reviewers'), 'the tabs, then the reviewers in Overview');
  assert.ok(at('<StickyBar') < at('id="pr-view-conversation"'), 'the tabs, then the conversation');
  // Drawn while the pull request is read too (PrViewLoading under it), so the tabs are where they will be from the first frame.
  assert.match(template, /<StickyBar\n\s+v-if="detail \|\| !error"\n\s+controls\n\s+>[\s\S]{0,200}<Row[\s\S]{0,200}<UiTabBar[\s\S]{0,100}size="sm"/);
  // On a phone the row is the bar's width, so the section switcher UiTabBar draws there is (the person, 2026-12-04).
  assert.match(template, /<Row\n\s+gap="2"\n\s+align="center"\n\s+:fill="sheetNarrow"\n\s+>\n\s+<UiTabBar/);
  assert.match(template, /:min-height="`\$\{ filesHeight \}px`"\n\s+:max-height="`\$\{ filesHeight \}px`"/);
  assert.match(pr, /filesHeight\.value = Math\.max\(240, el\.clientHeight - 32 - 10\);/);
});

test('the sentence over the tabs as a status row; Overview: the reviewers strip with every review state, the facts, the description, the activity', () => {
  assert.doesNotMatch(template, /e\.kind === 'summary'/, 'no Summary row in the conversation');
  assert.match(template, /<Row\n\s+v-if="detail"\n\s+role="status"[\s\S]{0,200}data-testid="pr-status"\n\s+data-pr-focus="status"/);
  assert.match(template, /v-else-if="detail && tab === 'overview'"\n\s+id="pr-view-overview"\n\s+role="tabpanel"\n\s+aria-labelledby="pr-view-tab-overview"\n\s+gap="4"\n\s+data-testid="pr-status-block"\n\s+>\n\s+<Reviewers/);
  assert.match(template, /<Reviewers\n\s+:ref="setReviewersRef"\n[\s\S]{0,500}:viewer="viewerLogin\(\)"/);
  assert.equal((template.match(/<Reviewers\b/g) || []).length, 1, 'one reviewers strip, in Overview');
  assert.match(template, /aria-label="Activity"\n\s+data-testid="pr-activity"[\s\S]{0,800}v-for="e in activity"[\s\S]{0,600}:data-anchor="e\.key"/);
  assert.match(pr, /const activity = computed<Json\[\]>\(\(\) => feed\.value\.filter\(\(e\) => entryTab\(e\) === 'overview'\)/);
  // Every non-author review's state, DISMISSED included: #19667 said "No reviewers assigned yet" because it was dropped.
  assert.match(pr, /reviewed: reviewerRows\.value\.filter\(\(r: Json\) => r\.state !== 'REQUESTED' && keep\(r\.login\)\)/);
  assert.match(pr, /reviewerSuggestions\(detail\.value, /);
  assert.match(template, /<UiFacts\n\s+layout="strip"\n\s+:rows="detailFacts"/);
  assert.match(template, /aria-label="Description"/);
});

test('Overview says who filed the issue it closes, asking GitHub about each once and again only after a failure', async() => {
  const from = pr.indexOf('const filed = ref');
  const code = pr.slice(from, pr.indexOf('}, { immediate: true });', from) + 24)
    .replace(/ref<.*>\(/, 'ref(').replace(/ as Json\[\]/, '');
  const linkedIssues = { value: [{ repo: 'acme/lab', number: 1 }] };
  const asked = [];
  let fail = true;
  let heard;
  const issueFiler = async(...a) => {
    asked.push(a);
    if (fail) {
      throw new Error('502');
    }

    return { login: 'ada', url: 'https://github.com/ada' };
  };
  const filers = new Function('ref', 'computed', 'watch', 'issueFilers', 'refKey', 'linkedIssues', 'issueFiler', `${ code }\nreturn filers;`)(
    (value) => ({ value }), (get) => ({ get value() { return get(); } }), (of, then) => { heard = then; then(of.value); }, issueFilers, refKey, linkedIssues, issueFiler,
  );
  const again = async() => {
    heard(linkedIssues.value);
    await new Promise((r) => setImmediate(r));

    return [asked.length, filers.value.map((by) => by.login)];
  };

  heard(linkedIssues.value);
  assert.deepEqual(asked, [[1, 'acme/lab']], 'once while it is read');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(filers.value, [], 'it failed');
  fail = false;
  assert.deepEqual(await again(), [2, ['ada']]);
  assert.deepEqual(await again(), [2, ['ada']]);
  assert.match(pr, /if \(filers\.value\.length\) \{\n\s+rows\.push\(\{ k: 'Filed by', .* slot: 'filed' \}\);/);
  assert.match(template, /<template #value:filed>\n\s+<UiLink\n\s+v-for="by in filers"\n\s+:key="by\.login"\n\s+:href="by\.url"\n\s+external/);
});

test('the conversation: one walk with no sections or filters, the ⓘ popover beside the tabs, the boxes condensed into the tab bar', () => {
  // The walk's own Needs you / Yours / All switch is FindingsSection's (pr-walk-ownership.test.mjs), not the host's.
  assert.doesNotMatch(template, /aria-label="Which comments to show"/, 'no Needs you / Waiting / Everything picker');
  assert.doesNotMatch(template, /v-for="sec in sections"|v-for="k in sec\.kinds"|setKinds\(|partOn\(/, 'the sections and their filters went (2026-12-05)');
  assert.doesNotMatch(pr, /feedSections|sectionShown|setSectionKinds|chipCounts|filterEntries/);
  assert.match(template, /icon="icon-info"\n\s+size="md"\n\s+aria-label="Keyboard shortcuts"/);
  assert.doesNotMatch(template, /J and K go to/);
  // The description is drawn whole, always (the person, 2026-12-06: "show the full summary without clicking on an
  // expand link"): no clamp, no link, and no state for one.
  assert.match(template, /<UiRichText\n\s+:html="description\.html"\n\s+@click="emit\('body-click', \$event, description\)"/);
  assert.doesNotMatch(template, /:clamp=|clamp-label=|Show the whole description/);
  assert.doesNotMatch(pr, /descOpen|descWhole/);
  // Once the grid has scrolled away the boxes go on in the tab bar's StickyBar, condensed to one row.
  // They are the boxes of the walk's view on show (Yours's in Yours).
  assert.match(template, /v-if="tab === 'conversation' && viewBoxes\.length && !walkGrid"[\s\S]{0,200}<UiAttentionStrip\n\s+condensed\n\s+:items="viewBoxes"\n\s+:current="walkAt"/);
  // The bar fills the rest of the row (the person, 2026-12-05: "just have the pagination fill the row").
  // Its own row under the tabs at every width, never beside them (the person, 2026-12-21).
  assert.match(template, /v-if="tab === 'conversation' && viewBoxes\.length && !walkGrid"\n\s+fill\n\s+min-width="100%"/);
  assert.ok(template.indexOf('<UiAttentionStrip') < template.indexOf('</StickyBar>'), 'inside the tab bar');
  assert.match(template, /@walk="onWalk"/);
  // Overview's activity is still rows opened in place.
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
  assert.match(pr, /if \(walkRef\.value && findingsCount\.value\) \{\n\s+await walkRef\.value\.shipWithout\(\);\n\n\s+return;\n\s+\}\n\s+const note = await askText\(shipWithoutQuestion\(number\.value, 0\)\);\n\n\s+if \(note === null\) \{\n\s+return;/);
  assert.doesNotMatch(template, /v-if="approveOpen"/, 'no second approve dialog, and none that deletes the findings');
  assert.match(template, /<UiModal\n\s+v-if="summaryOpen"[\s\S]{0,600}:rows="6"/);
  assert.match(pr, /title: `Re-run the failed checks on #\$\{ number\.value \}\?`/);
  assert.match(pr, /title: `Mark #\$\{ number\.value \} ready for review\?`/);
  assert.match(pr, /if \(!await ask\(mergeQuestion\(way, \{ number: number\.value, title: detail\.value\.meta\.title, replies: repliesCount\.value\?\.all \|\| 0 \}\)\)\) \{\n\s+return;/);
});

test('the phone action sheet keeps the caret menu\'s group dividers', () => {
  const view = fs.readFileSync(new URL('../components/WorkspacePr.vue', import.meta.url), 'utf8');
  const sheet = fs.readFileSync(new URL('../ui/base/UiActionSheet.vue', import.meta.url), 'utf8');

  const button = fs.readFileSync(new URL('../components/actions/ActionButton.vue', import.meta.url), 'utf8');

  assert.match(view, /<ActionButton\n\s+v-if="detail && sheetNarrow"/);
  // The sheet is the action button's: its actions, a rule, the place's own rows, a rule, Edit actions….
  assert.match(button, /\.\.\.\(own\.length \? \[\.\.\.\(this\.leadRows\.length \|\| actions\.length \? \[\{ id: '__own', divider: true \}\] : \[\]\), \.\.\.own\] : \[\]\),\n\s+\.\.\.\(this\.leadRows\.length \|\| actions\.length \|\| own\.length \? \[\{ id: '__last', divider: true \}\] : \[\]\),/);
  assert.match(sheet, /<div\n\s+v-if="row\.divider"\n\s+role="separator"\n\s+class="ui-action-sheet__divider"\n\s+\/>\n\s+<div\n\s+v-else\n\s+class="ui-action-sheet__item"[\s\S]{0,120}<button/);
});

test('a finding and a drafted reply show the lines they are on at every width, a phone\'s too (the person, 2026-12-01)', () => {
  const view = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'components', 'WorkspacePr.vue'), 'utf8');

  // The cards' `code` defaults on; the PR view used to turn it off under a phone's width, leaving a path and no code.
  assert.doesNotMatch(view, /:code="!sheetNarrow"/);
});
