// The workspace page, roomier and full width (/tmp/design-consult/workspace-roomier.md, 2026-11-27), and the
// workspace's findings section as both the page and My Work draw it (findings-reuse.md, findings-header.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the workspace page fills the container: no 1200 column, 10 between its rows, and no identity line by the title', () => {
  const rail = read('components/WorkspaceRail.vue');
  const column = rail.slice(rail.indexOf('<Box\n      :fill="!narrow"\n      data-ws-column'), rail.indexOf('<UiBanner', rail.indexOf('data-ws-column')));

  assert.doesNotMatch(column, /max-width/, 'the column is the inset box\'s width');
  assert.match(column, /<Stack\n\s+gap="4"\n\s+:fill="!narrow"/);
  assert.doesNotMatch(rail, /identityLine|dev-workspace-identity/, 'the stepper, the PR link and the sidebar already say it');
  // The cap stays the default everywhere else.
  assert.match(read('design/tokens.css'), /--dev-content-max: 1200px;/);
  assert.match(read('design/tokens.css'), /--dev-prose-max: 720px;/);
});

test('the tight stepper is 36 with 24px nodes, 8 to the label and 10 around each connector; the phone keeps 20', () => {
  const stepper = read('ui/base/UiStepper.vue');
  const tokens = read('design/tokens.css');

  assert.match(tokens, /--dev-stepper-row: 36px;\n\s+--dev-stepper-dot: 24px;/);
  assert.match(stepper, /min-height: {2}var\(--dev-stepper-row\);/);
  assert.match(stepper, /width: {5}var\(--dev-stepper-dot\);\n\s+height: {4}var\(--dev-stepper-dot\);/);
  assert.match(stepper, /gap: {12}calc\(var\(--dev-space-2\) \* 2\);/);
  assert.match(stepper, /margin: {4}0 var\(--dev-space-4\);/);
  assert.match(stepper, /@media \(max-width: 760px\)[\s\S]*\.ui-stepper--tight \.ui-stepper__dot \{\n\s+width: {5}20px;/);
});

test('the conversation tabs are cells again: 42 tall, 16 a side, flush with the box\'s left edge', () => {
  const tabbed = read('components/tabbed/ConversationTabbed.vue');

  assert.match(tabbed, /padding: {4}0 var\(--dev-conversation-tab-pad\);/);
  assert.doesNotMatch(tabbed, /padding-inline: var\(--dev-transcript-inset/, 'the person: "Tabs should still be left aligned without the padding"');
});

test('the status row: the line as wide as its words with Show after it, the cost leading the controls, Show named for what it opens', async() => {
  const { showLabel } = await import(path.join(PKG, 'subagent-show.mjs'));

  assert.equal(showLabel([{ kind: 'agent' }, { kind: 'agent' }], false), 'Show the 2 subagents');
  assert.equal(showLabel([{ kind: 'agent' }, { kind: 'bash' }], false), 'Show the 2 tasks');
  assert.equal(showLabel([{ kind: 'agent' }], true), 'Hide the subagents');
  const pane = read('components/ChatPane.vue');
  const left = pane.slice(pane.indexOf('v-if="statusLeft"'), pane.indexOf('&#8593; mine'));

  assert.match(left, /data-testid="chat-status-row"[\s\S]*data-testid="chat-status-work"\n\s+@press="toggleStrip"\n\s+\/>\n\s+<UiButton\n\s+v-if="view === 'main' && working && !machineWaiting"/, 'the unified working indicator, a link when subagents are working, Stop after it');
  assert.match(pane, /<!-- What this conversation has cost so far, beside the model that is costing it \(2026-11-27\)\. -->\n\s+<UiText\n\s+v-if="sessionCost"/);
  assert.match(read('ui/base/UiText.vue'), /&--tabular \{\n\s+font-variant-numeric: tabular-nums;/);
});

test('an embedded discussion is one fixed height, only its transcript scrolls, and Taller makes it most of the screen', () => {
  const discussion = read('components/code/CodeDiscussion.vue');
  const tokens = read('design/tokens.css');

  assert.match(tokens, /--dev-discussion-height: clamp\(360px, 60vh, 640px\);/);
  assert.match(tokens, /--dev-discussion-height-tall: max\(var\(--dev-discussion-height\), calc\(100dvh - 160px\)\);/);
  assert.match(discussion, /const drawn = computed\(\(\) => !narrow\.value && !asRow\.value\);/);
  assert.match(discussion, /const capped = computed\(\(\) => !props\.fill && drawn\.value\);/, 'a desktop discussion the host gives no height, drawn whole rather than folded');
  assert.match(discussion, /:min-height="height"\n\s+:max-height="height"\n\s+:clip="drawn"/, 'exactly that tall, not a maximum it grows into');
  assert.match(discussion, /v-if="capped"\n\s+variant="link"\n\s+size="small"\n\s+data-testid="discussion-taller"/);
  assert.match(discussion, /\{\{ tall \? 'Shorter ▴' : 'Taller ▾' \}\}/);
  assert.match(discussion, /scrollIntoView\?\.\(\{ block: 'start' \}\)/, 'the whole discussion on screen after Taller');
  assert.doesNotMatch(discussion, /'360px'/, 'no minimum it grows past');
});

test('a dialog keeps the latest claimant per slot, so a findings footer leaves a view\'s title where it is', () => {
  const modal = read('components/DevModal.vue');

  assert.match(modal, /this\.heads = \[\.\.\.this\.heads\.filter\(\(h\) => h\.uid !== uid\), markRaw\(\{ uid, slots, props \}\)\];/);
  assert.match(modal, /footer: {3}last\(\(h\) => h\.slots\.footer && h\.props\.footer\),/);
  assert.doesNotMatch(modal, /headOwner/);
});

test('one findings section, the pull request view\'s walk: the rail draws none since the sheet went (2026-12-06)', () => {
  const section = read('components/review/FindingsSection.vue');
  const rail = read('components/WorkspaceRail.vue');
  const pr = read('components/WorkspacePr.vue');

  assert.doesNotMatch(rail, /FindingsSection/, 'the rail draws no findings sheet');
  assert.doesNotMatch(pr, /findingsLayout|layout === 'findings'/, 'no second findings component');
  assert.doesNotMatch(rail, /<ThreadCard|<Pager|postAllFindings|findingsToPost/, 'the rail draws no second copy');
  // One finding's actions with Delete behind ⋯ and asking first.
  assert.match(section, /:items="\[\{ id: 'delete', label: 'Delete finding', icon: 'icon-delete', danger: true, testid: 'finding-delete' \}\]"/);
  assert.match(section, /title: {8}'Delete this finding\?',\n\s+message: {6}'It hasn\\'t been posted, and deleting it can\\'t be undone\.',/);
  assert.match(section, /\{\{ c\.status === 'approved' \? 'Marked good' : 'Mark good' \}\}/);
  assert.match(section, /:aria-pressed="c\.status === 'approved' \? 'true' : 'false'"/);
  assert.doesNotMatch(section, />\s*Approved\s*</, '"Approved" is GitHub\'s word for something else');
  // A phone: Delete is in sight beside Edit and Discuss (the person, 2026-11-28), a 44 target in the error color on
  // the secondary's shape; a desktop keeps it behind ⋯.
  assert.match(section, /<UiButton\n\s+v-if="narrow"\n\s+size="large"\n\s+variant="danger"\n\s+:disabled="busy === c\.id"\n\s+data-testid="finding-delete"\n\s+@click="deleteFinding\(c\)"\n\s+>\n\s+Delete\n\s+<\/UiButton>\n\s+<UiMenu\n\s+v-else/);
  assert.equal((section.match(/variant="danger"/g) || []).length, 1, 'nothing else destructive in sight');
  // Mark good goes on to the next one to go, with Undo.
  assert.match(section, /this\.undo = \{ c \};\n\s+this\.toNextToGo\(\);/);
  assert.match(section, /return u\?\.list && u\.list\.length > 1 \? `Marked \$\{ u\.list\.length \} good` : 'Marked good';/);
  assert.match(section, /\{\{ undoSaid \}\}\n\s+<\/UiText>\n\s+<UiButton\n\s+variant="link"\n\s+size="xs"\n\s+data-testid="finding-undo"/);
  // J, K and N are the view's, in its Conversation tab, never while typing.
  assert.match(pr, /if \(event\.defaultPrevented \|\| event\.altKey \|\| event\.ctrlKey \|\| event\.metaKey \|\| !el \|\| el\.isContentEditable \|\| \/\^\(INPUT\|TEXTAREA\|SELECT\)\$\/\.test\(el\.tagName\)\) \{/);
  assert.match(pr, /if \(event\.key === 'n'\) \{\n\s+walkRef\.value\.next\(\);\n\s+\} else \{\n\s+walkRef\.value\.step\(event\.key === 'j' \? 1 : -1\);/);
});

test('the stage\'s actions are one split button at the right end of the row, the links on the left', () => {
  const rail = read('components/WorkspaceRail.vue');
  const row = rail.slice(rail.indexOf('data-testid="dev-stage-row"'), rail.indexOf('</Row>', rail.indexOf('data-testid="dev-stage-row"')));
  const phoneBar = rail.slice(rail.indexOf('data-testid="dev-stage-phone-bar"'), rail.indexOf('</StickyBar>', rail.indexOf('data-testid="dev-stage-phone-bar"')));

  assert.ok(row.indexOf('<WorkspaceLinks') < row.indexOf('data-testid="dev-stage-primary"'), 'the links first, the action last');
  assert.match(rail, /justify="between"\n\s+wrap\n\s+data-testid="dev-stage-row"/);
  assert.equal((row.match(/<ActionButton/g) || []).length, 1, 'one split button');
  assert.doesNotMatch(row, /actionLayout\.rest|<UiButton/, 'no second button beside it');
  assert.match(rail, /const actions = \[\.\.\.asActions\(lead\), \.\.\.others\.flatMap\(asActions\)\];/, 'every other action in its caret, in the row\'s order');
  // Every action of the stage in its caret, the face among them marked (the person, 2026-12-01: nothing hidden).
  assert.match(row, /:button="railButton"/, 'the stage\'s action button, from the one table');
  assert.match(phoneBar, /\bblock\b/, 'the full width on a phone (StickyBar, F18.8)');
});
