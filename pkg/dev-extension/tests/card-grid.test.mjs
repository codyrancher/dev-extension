// My Work as one wrapping grid of one card (the person, 2026-11-27; cards-grid.md): every work list draws
// its items through UiItemCard in UiList's grid, a card shows only the title, the action and (for the four
// agent prompts) the decision line, and what it no longer draws is the title's hidden description.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { factsOf } from '../next-up.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

test('UiList has a wrapping card grid: as many columns as fit at minCard (280px), at most maxCols, one on a phone', () => {
  const list = read('ui/base/UiList.vue');

  assert.match(list, /grid: \{\n\s+type:\s+Boolean,/);
  assert.match(list, /minCard: \{\n\s+type:\s+String,\n\s+default: '280px',/);
  assert.match(list, /grid-template-columns: repeat\(auto-fill, minmax\(min\(var\(--ui-list-min-card, 320px\), 100%\), 1fr\)\);/);
  assert.match(list, /gap:\s+var\(--dev-space-4\);/);
  assert.match(list, /role="list"/, 'still a list to a screen reader');
  // At most three across, however wide: the cards grow instead (the person, 2026-11-27).
  assert.match(list, /calc\(\(100% - \(var\(--ui-list-max-cols\) - 1\) \* var\(--dev-space-4\)\) \/ var\(--ui-list-max-cols\)\)/);
  assert.match(read('components/home/WorkList.vue'), /min-card="280px"\n\s+:max-cols="3"/);

});

test('every work list draws its items as the same card in the same grid', () => {
  const workList = read('components/home/WorkList.vue');
  const workRow = read('components/home/WorkRow.vue');

  assert.match(workList, /<UiList\n\s+grid\n\s+min-card="280px"/);
  assert.match(workRow, /<UiItemCard\n/);
  assert.doesNotMatch(workRow, /<UiListRow/);
  for (const widget of ['PrListWidget', 'IssueListWidget', 'DependabotWidget', 'JiraWidget']) {
    assert.match(read(`components/home/widgets/${ widget }.vue`), /<WorkRow\n/, `${ widget } draws through WorkRow`);
  }
  assert.match(read('components/home/widgets/WorkspacesWidget.vue'), /<UiItemCard tone="working">/);
  const next = read('components/home/widgets/NextUpWidget.vue');

  // Next up: one ordered list, no groups (the person, 2026-11-27).
  // Next up: one full-width card per row (the person, 2026-11-27); the other widgets keep three across.
  assert.match(next, /<UiList\n\s+v-if="!loading && flat\.length"\n\s+grid\n\s+:max-cols="1"\n\s+label="Next up, in order"/);
  assert.match(next, /<UiItemCard\n\s+v-for="item in visible"/);
  assert.doesNotMatch(next, /v-for="group in groups"/, 'no group is drawn');
  // Each widget's title opens the decision source over My Work, as Next up's do.
  assert.match(workRow, /<NextUpSource\n\s+v-if="open"/);
  assert.match(workRow, /@click="open = true"/);
});

test('a card at rest shows the title, the action and only the decision line', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');
  const card = next.slice(next.indexOf('v-for="item in visible"'), next.indexOf('</UiItemCard>', next.indexOf('v-for="item in visible"')));

  for (const slot of ['#eyebrow', '#context', '#state', '#age', '#chips']) {
    assert.ok(!card.includes(slot), `no ${ slot } on a Next up card`);
  }
  assert.ok(!next.includes('Do this next'));
  // The one line besides the title is the type's prep line (prepLineOf), nothing else (the person, 2026-11-27).
  assert.match(next, /v-if="prepOf\(item\)"\n\s+#excerpt/);
  assert.doesNotMatch(card, /excerptOf\(item\)/);
  const row = read('components/home/WorkRow.vue');

  for (const slot of ['#context', '#state']) {
    assert.ok(!row.includes(slot), `no visible ${ slot } on a list card`);
  }
});

test('what a card no longer draws is the title\'s hidden description and the caret\'s first line', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');
  const row = read('components/home/WorkRow.vue');

  // The title is not a control (resolve-in-card.md §1): its facts are hidden text right after it.
  assert.doesNotMatch(next.slice(next.indexOf('layout="decision"'), next.indexOf('#menu>')), /<UiButton|<UiLink/);
  assert.match(next, /:id="`next-up-facts-\$\{ idOf\(item\) \}`"\n\s+sr-only\n\s+>\n\s+\{\{ hiddenFacts\(item, groupFor\(item\)\) \}\}/);
  assert.match(next, /\{ id: '__facts', label: this\.factsLine\(item\), icon: 'icon-info' \}/);
  assert.match(row, /:aria-describedby="factsId"/);
  assert.match(row, /:id="factsId"\n\s+sr-only/);
  assert.match(row, /\{ id: '__facts', label: this\.factsLine, icon: 'icon-info' \}/);
  // Only one filled button on the page, behind one flag.
  assert.match(next, /const HERO_FILLED = true;/);
  assert.match(next, /:variant="item === hero && HERO_FILLED \? 'primary' : 'secondary'"/);
  // The facts' first line lives in the ⋯ menu now.
  assert.match(next, /menuOf\(item\) \{\n\s+return this\.optionsOf\(item\)\.filter\(\(o\) => o\.id !== '__primary'\);/);
  assert.doesNotMatch(row, /variant="primary"/);
});

test('the facts name the repository only when it is not rancher/dashboard', () => {
  assert.equal(factsOf({ number: 5, repo: 'rancher/dashboard', task: 'pr-red' }), '#5');
  assert.equal(factsOf({ number: 5, repo: 'Rancher/Dashboard', task: 'pr-red' }), '#5');
  assert.equal(factsOf({ number: 7, repo: 'harvester/harvester-ui-extension', task: 'review-asked', data: { pr: { author: 'a' } } }), '#7 · @a · harvester/harvester-ui-extension');
  assert.equal(factsOf({ number: 9, repo: 'rancher/dashboard', task: 'pr-red', workspace: 'lte-issue-9' }), '#9 · in lte-issue-9');
});

test('the prep line, by type: a review\'s author, a merge\'s approval, an agent\'s words, nothing for the rest', async() => {
  const { prepLineOf } = await import('../next-up.mjs');

  for (const task of ['review-response', 'review-findings', 'review-post']) {
    assert.deepEqual(prepLineOf({ task, data: { pr: { author: 'rak-phillip' } } }), { text: '@rak-phillip', login: 'rak-phillip', avatar: 'https://github.com/rak-phillip.png?size=40' }, task);
  }
  // A first review: the author and the size (decision-sources.md §1.1).
  assert.equal(prepLineOf({ task: 'review-asked', data: { pr: { author: 'aalves08', stat: { files: 41, added: 3844, removed: 26 } } } }).text, '@aalves08 · 41 files, +3,844 −26');
  assert.equal(prepLineOf({ task: 'merge' }), null, 'no approvals read yet: nothing');
  // Resolve in the card: "Approved by @x: '<message>'", truncated (the merge card's content).
  assert.equal(prepLineOf({ task: 'merge' }, { approvals: [{ author: 'nwmac', body: 'LGTM, **thanks** for [this](https://x)' }] }).text, 'Approved by @nwmac: “LGTM, thanks for this”');
  assert.equal(prepLineOf({ task: 'dependabot', data: { kind: 'cleared' } }, { approvals: [{ author: 'a', body: '' }] }).text, 'Approved by @a');
  assert.equal(prepLineOf({ task: 'dependabot', data: { kind: 'red' } }, { approvals: [{ author: 'a' }] }), null);
  assert.equal(prepLineOf({ task: 'agent-question', data: { said: 'Which **base** branch?' } }).text, 'Which base branch?');
  assert.equal(prepLineOf({ task: 'agent-stopped', data: { said: 'Done; see [PR](https://x).' } }).text, 'Done; see PR.');
  // With nothing to say, nothing is drawn.
  for (const task of ['pick-up', 'no-pr', 'issue-in-progress', 'jira-bug', 'my-task', 'agent-stuck']) {
    assert.equal(prepLineOf({ task, data: {} }), null, task);
  }
});

test('PREP_LINE has a builder for every task in the order, and nothing else', async() => {
  const { PREP_LINE, NEXT_UP_ORDER } = await import('../next-up.mjs');
  const tasks = [...new Set(NEXT_UP_ORDER.flatMap((g) => g.tasks.flat()).filter((t) => t !== '*'))];

  assert.deepEqual(tasks.filter((t) => typeof PREP_LINE[t] !== 'function'), []);
  assert.deepEqual(Object.keys(PREP_LINE).filter((t) => !tasks.includes(t)), []);
  // Resolve in the card: the checks themselves, each flaky or real, are the card's content; the line counts them.
  assert.equal(PREP_LINE['pr-red']({ why: '' }, { verdict: { flakesOnly: true, failing: [{ name: 'e2e-test (admin)', flake: { id: 'f' } }] } }).text, '1 check failing · all known flakes');
  assert.equal(PREP_LINE['pr-red']({ why: '' }, { verdict: { failing: [{ name: 'a', flake: { id: 'f' } }, { name: 'b' }] } }).text, '2 checks failing · 1 known flake');
});

test('a count that sizes the work is in the button label, not on the card', async() => {
  const { nextUpRowActions } = await import('../next-up.mjs');
  const item = (task, data) => ({ task, key: task, data, cls: 'work' });

  assert.equal(nextUpRowActions(item('review-findings', { pending: 2 })).primary.label, 'Go through 2 findings');
  assert.equal(nextUpRowActions(item('review-findings', { pending: 1 })).primary.label, 'Go through 1 finding');
  assert.equal(nextUpRowActions(item('reply-drafts', { drafts: [{ status: 'approved' }, { status: 'approved' }] })).primary.label, 'Send 2 replies');
  assert.equal(nextUpRowActions(item('reply-drafts', { drafts: [{ status: 'approved' }, { status: 'pending' }] })).primary.label, 'Mark 1 good');
});

test('Next up: full-width cards, Look closer on every card, and answers in the card only for the four agent prompts', async() => {
  const next = read('components/home/widgets/NextUpWidget.vue');
  const { TASKS } = await import('../next-up.mjs');

  assert.match(next, /grid\n\s+:max-cols="1"\n\s+label="Next up, in order"/);
  assert.match(next, /data-testid="next-up-look-closer"\n\s+@click="openTitle\(item\)"/);
  // The decision column: the primary first, at most one secondary, Look closer last, on every unresolved card.
  const footer = next.slice(next.indexOf('The decision column (resolve-in-card.md §1)'), next.indexOf('</UiItemCard>', next.indexOf('The decision column (resolve-in-card.md §1)')));

  assert.match(footer, /data-testid="next-up-primary"[\s\S]*data-testid="next-up-secondary"[\s\S]*data-testid="next-up-look-closer"/);
  assert.equal((footer.match(/next-up-look-closer/g) || []).length, 1, 'exactly one way in');
  assert.deepEqual(Object.entries(TASKS).filter(([, t]) => t.primary.inline).map(([id]) => id).sort(), ['agent-permission', 'agent-plan', 'agent-question', 'agent-stopped']);
  assert.match(next, /<InlineChat\n\s+v-if="expanded === item\.key"\n\s+compact/);
  // An answer cannot be unsent: Sent, no Undo; a mark can: Done or Snoozed, with Undo.
  assert.match(next, /this\.settle\(item, '✓ Answer sent'\);/);
  assert.match(next, /this\.settle\(item, mark\.done \? '✓ Done: off your list until it changes' : `✓ Snoozed \$\{ mark\.label \|\| '' \}`\.trim\(\), \(press\) =>/);
});

test('resolving from the card: which tasks decide there, which ask first, and Undo only where it is true', async() => {
  const {
    cardDecision, cardSecondary, IRREVERSIBLE, UNDOABLE, CONFIRM_IN_CARD,
  } = await import('../next-up.mjs');

  assert.equal(CONFIRM_IN_CARD, true);
  // Every decision that notifies or merges asks first, on the card (criterion 133 included).
  for (const id of ['merge', 'send-replies', 'post-review', 'update-branch', 'rerequest', 'request-reviewers', 'mark-ready', 'bot-merge']) {
    assert.ok(IRREVERSIBLE.has(id), id);
  }
  assert.deepEqual([...UNDOABLE].sort(), ['done', 'edit-draft', 'mark-good', 'snooze']);
  for (const id of IRREVERSIBLE) {
    assert.ok(!UNDOABLE.has(id), `${ id } has no Undo`);
  }
  assert.deepEqual(cardDecision({ task: 'merge', number: 19988 }), {
    id: 'merge', label: 'Merge', how: {}, irreversible: true, confirm: 'Confirm: Merge #19988',
  });
  assert.equal(cardDecision({ task: 'draft-green', number: 4 }).confirm, 'Confirm: Mark #4 ready');
  assert.equal(cardDecision({ task: 'reply-drafts', number: 2, data: { drafts: [{ status: 'approved' }, { status: 'approved' }] } }).label, 'Send 2 replies');
  assert.equal(cardDecision({ task: 'reply-drafts', data: { drafts: [{ status: 'pending' }] } }), null, 'unmarked drafts are marked in the sheet');
  assert.equal(cardDecision({ task: 'pr-red', data: { verdict: { flakesOnly: true } } }).irreversible, false);
  assert.equal(cardSecondary({ task: 'pr-red', data: { verdict: { flakesOnly: false } } }).label, 'Rerun failed jobs');
  for (const task of ['agent-question', 'review-asked', 'fix-feedback', 'issue-in-progress', 'no-pr']) {
    assert.equal(cardDecision({ task, data: {} }), null, `${ task } starts, answers in the card, or opens its sheet`);
  }
});

test('the card\'s confirm is a second press on the card, then a 6-second outcome row; no dialog after it', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');
  const run = read('home/next-up-run.ts');

  assert.match(next, /if \(decision\.irreversible && CONFIRM_IN_CARD\) \{\n\s+this\.confirming = \{ \.\.\.this\.confirming, \[item\.key\]: decision \};/);
  assert.match(next, /data-testid="next-up-confirm"\n\s+@click="confirmDecision\(item\)"/);
  assert.match(next, /decideNextUp\(decision\.id, item, pressNow\(\), \{ \.\.\.\(decision\.how \|\| \{\}\), confirmed: CONFIRM_IN_CARD \}\)/);
  assert.match(run, /how\.confirmed \? Promise\.resolve\(true\) : confirmAction\(/, 'the card\'s second press stands for the dialog');
  assert.match(next, /this\.settle\(item, `✓ \$\{ done\.message \|\| decision\.label \}`\);/, 'the outcome row, with no Undo');
  assert.match(next, /const OUTCOME_MS = 6000;\nconst COLLAPSE_MS = 200;/, 'the outcome row collapses after six seconds, over 200ms');
  assert.match(next, /setTimeout\(\(\) => this\.collapseOutcome\(item\), OUTCOME_MS\)/);
});
