// Every automated action is one split button (the person, 2026-12-01): ActionButton draws it from the one table
// (action-registry.mjs), its menu ends with Edit actions…, and every place that offers automated actions uses it.
// A Discuss button is not an action button (the person, the same day): those stay plain buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(here, '..', rel), 'utf8');

test('the action button: the face, every other action offered now with no mark and no kind pill, then Edit actions… last', () => {
  const button = read('components/actions/ActionButton.vue');

  assert.match(button, /export const EDIT_ACTIONS_ROW = \{ id: '__edit', label: 'Edit actions…', icon: 'icon-edit', testid: 'edit-actions' \};/);
  assert.match(button, /id: `a:\$\{ item\.id \}`, label: item\.label, testid: `action-\$\{ item\.id \}`,/);
  assert.doesNotMatch(button, /kindLabel|ACTION_KIND_LABELS/, 'no kind in the face or the menu');
  assert.doesNotMatch(button, /note:|button\\'s face/, '"face" is our word, and means nothing beside a row');
  assert.equal((button.match(/\.danger \? \{ danger: true \} : \{\}/g) || []).length, 2, 'a delete is red in the menu and on a phone\'s sheet');
  assert.match(button, /const items = \(this\.button\?\.items \|\| \[\]\)\.filter\(\(item\) => !item\.isFace\);/, 'the face is on the button already');
  assert.match(button, /rows\.push\(\.\.\.\(rows\.length \? \[\{ id: '__last', divider: true \}\] : \[\]\), EDIT_ACTIONS_ROW\);/, 'always, last, after a rule');
  // An emptied button is Edit actions… alone; a phone's caret is a sheet of the same rows.
  assert.match(button, /: \[\{ id: EDIT_ACTIONS_ROW\.id, label: EDIT_ACTIONS_ROW\.label \}\];/);
  assert.match(button, /:more-sheet="useSheet"/);
  assert.match(button, /<EditActionsModal\n\s+v-if="editing && button\.context"/);
  assert.doesNotMatch(button, /<style|\stitle="/);
});

test('every place with automated actions draws its button from the table, with Edit actions… in its caret', () => {
  const places = {
    'components/WorkspaceRail.vue':                 [/<ActionButton\n\s+:button="railButton"/, /railContextId\(this\.status\.kind, this\.shown\)/],
    'components/home/WorkRow.vue':                  [/<ActionButton\n\s+v-else\n\s+:button="button"/, /actionButton\(`row-\$\{ this\.kind \}`/],
    'components/home/widgets/NextUpWidget.vue':     [/<ActionButton\n\s+:button="buttonOf\(item\)"/, /actionButton\(`next-\$\{ item\.task \}`/],
    'components/WorkspacePr.vue':                   [/<ActionButton\n\s+v-if="detail && !sheetNarrow"\n\s+:button="prButton"/, /<ActionButton\n\s+v-if="detail && sheetNarrow"\n\s+:button="prButton"/, /<ActionButton\n\s+v-if="detail\.meta\.ci\?\.failing && prButton\.face\?\.id !== 'fix-ci'"\n\s+:button="checksButton"/],
  };

  for (const [file, patterns] of Object.entries(places)) {
    const src = read(file);

    for (const pattern of patterns) {
      assert.match(src, pattern, `${ file }: ${ pattern }`);
    }
    assert.match(src, /import ActionButton from '(\.\.\/)*(\.\/)?actions\/ActionButton\.vue';/, file);
  }
  // The rail's own prompt editor went: Edit actions is the one place to change what a button sends.
  assert.ok(!read('components/WorkspaceRail.vue').includes('PromptEditor'));
});

test('a Discuss button stays a plain button: DiscussButton, one UiButton that says what its discussion is doing', () => {
  const button = read('components/DiscussButton.vue');

  assert.match(button, /<UiButton\n\s+:size="size"\n\s+variant="secondary"/);
  assert.match(read('components/pr/ThreadCard.vue'), /<DiscussButton\n\s+:session="sessions\[threadKey\] \|\| ''"\n\s+:open="!!discussing\[threadKey\] && !!discussShown\[threadKey\]"\n\s+data-testid="dev-thread-discuss"\n\s+@click="pressDiscuss\(threadKey\)"/);
  assert.match(read('components/JiraTriage.vue'), /<DiscussButton\n\s+v-if="workspace"\n\s+:session="session"\n\s+:open="talking"\n\s+data-testid="jira-conclusion-discuss"/);
  assert.match(read('components/review/FindingsSection.vue'), /data-testid="finding-discuss"\n\s+@click="pressDiscuss\(c\)"/);
  assert.match(read('components/WorkspacePr.vue'), /@click="discussComposer"\n\s+>\n\s+Discuss with AI\n\s+<\/UiButton>/);
  for (const file of ['components/pr/ThreadCard.vue', 'components/JiraTriage.vue', 'components/review/FindingsSection.vue', 'components/DiscussButton.vue']) {
    assert.doesNotMatch(read(file), /ActionButton/, file);
  }
});

test('a press runs what it ran before; the person\'s words reach every place that sends a shipped prompt', () => {
  const reviews = read('reviews.ts');

  // Each start reads the person's edit itself, so a press from anywhere (First steps, a pasted link) sends it.
  for (const id of ['full-review', 'fix-issue', 'alert-fix', 'bot-review']) {
    assert.match(reviews, new RegExp(`storedPrompt\\('${ id }'`), id);
  }
  assert.match(reviews, /storedPrompt\(`jira-\$\{ action \}`/);
  assert.match(reviews, /const words = template \|\| editedTemplate\('fix-ci', actionsDoc\(\)\);/);
  // Skills are named in prose: a leading slash typed into a running pane is swallowed.
  assert.doesNotMatch(reviews, /`\/my-dependabot-(fix|review) /);
  assert.match(reviews, /Use the my-dependabot-fix skill on \$\{ advisoryOf\(group\) \}/);
  assert.match(reviews, /Use the my-dependabot-review skill to review \$\{ repo \} PR #\$\{ pr\.number \}/);
  // The rail's own presses read the edits by their old keys; a press it does not make is sent into its conversation.
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /prompts\(\) \{\n\s+return legacyPromptsOf\(actionsDoc\(\)\);/);
  assert.match(rail, /if \(item\.own\) \{\n\s+return this\.pickSplit\(this\.actionLayout\.lead, item\.host\);/);
  assert.match(rail, /await this\.say\('', sent\.text, true, '', sent\.title\);/);
  // dev-api's own sends read the same document: since multi-user P2.11 that of the person the action is for.
  const server = read('dev-api/server.mjs');

  assert.match(server, /const edited = await actionsEditedBody\('address-feedback', person\) \|\| \(await defaultsOf\('prompts', person\)\)\?\.answerFeedback \|\| ANSWER_FEEDBACK_TEMPLATE;/);
  assert.match(server, /\['PUT', \/\^\\\/actions\$\/,/);
});
