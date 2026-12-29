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
  // In sections since 2026-12-01 (workbench-order.mjs): one grid per section, the same card in each.
  assert.match(next, /v-for="section in sections"[\s\S]*?<UiList\n\s+v-else\n\s+grid\n\s+:max-cols="1"\n\s+:label="section\.title"/);
  assert.match(next, /<UiItemCard\n\s+v-for="item in section\.shown"/);
  assert.doesNotMatch(next, /v-for="group in groups"/, 'no group is drawn');
  // Each widget's title opens its workspace (or its PR's view) over My Work, as Next up's faces do.
  assert.match(workRow, /<WorkspaceModal\n\s+v-if="open"/);
  assert.match(workRow, /@click="openRow"/);
  assert.doesNotMatch(workRow, /NextUpSource|sourceOf/);
});

test('a card at rest shows the title, the action and only the decision line', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');
  const card = next.slice(next.indexOf('v-for="item in section.shown"'), next.indexOf('</UiItemCard>', next.indexOf('v-for="item in section.shown"')));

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

test('what a card no longer draws is the title\'s hidden description, and never a menu row (nextup-cards-v3.md §0)', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');
  const row = read('components/home/WorkRow.vue');
  const card = next.slice(next.indexOf(':data-next-up-key="item.key"'), next.indexOf('</UiItemCard>', next.indexOf(':data-next-up-key="item.key"')));

  // The title is not a control (resolve-in-card.md §1): its facts are hidden text right after it. The one exception,
  // beside it and not in it (2026-12-01): the lead column's GitHub links, the card's issue over its pull request.
  const lead = card.match(/<template #lead>[\s\S]*?<\/template>/)?.[0] || '';
  // The second (2026-12-01): a docs card's code line under its title, its code pull requests linked to GitHub.
  const code = card.slice(card.indexOf('v-if="cardOf(item).code"\n'), card.indexOf('v-if="cardOf(item).review"\n'));

  assert.doesNotMatch(card.slice(0, card.indexOf('#figure')).replace(lead, '').replace(code, ''), /<UiButton|<UiLink/);
  assert.doesNotMatch(lead, /<UiButton|@click/, 'the lead column only links to GitHub');
  assert.doesNotMatch(code, /<UiButton|@click/, 'the code line only links to GitHub');
  assert.match(code, /<UiLink\n\s+v-if="c\.url"\n\s+:href="c\.url"\n\s+external/);
  assert.match(lead, /<UiLink\n\s+v-for="r in cardOf\(item\)\.refs"[\s\S]*?:href="r\.url"\n\s+external/);
  assert.match(next, /:id="`next-up-facts-\$\{ idOf\(item\) \}`"\n\s+sr-only\n\s+>\n\s+\{\{ hiddenFacts\(item, groupFor\(item\)\) \}\}/);
  // "The first menu item is ridiculous" (the person, 2026-11-27): no menu or sheet carries the facts or the why.
  assert.doesNotMatch(next, /__facts|factsLine|icon-info/);
  assert.doesNotMatch(next, /next-up-more|icon-actions|<UiMenu\b|<UiIconButton\b/, 'no ⋮ at any width');
  assert.doesNotMatch(next, /:description="sheetFor/, 'the phone\'s sheet has a title and actions only');
  assert.match(row, /:aria-describedby="factsId"/);
  assert.match(row, /:id="factsId"\n\s+sr-only/);
  assert.match(row, /\{ id: '__facts', label: this\.factsLine, icon: 'icon-info' \}/);
  // Only one filled button on the page, behind one flag.
  assert.match(next, /const HERO_FILLED = true;/);
  // While First steps is drawn its row holds the one primary (onboarding P4, R7), so the hero is secondary then.
  assert.match(next, /:variant="item === hero && HERO_FILLED && !firstStepsShown \? 'primary' : 'secondary'"/);
  assert.doesNotMatch(row, /variant="primary"/);
});

test('the facts name the repository only when it is not rancher/dashboard', () => {
  assert.equal(factsOf({ number: 5, repo: 'rancher/dashboard', task: 'pr-red' }), '#5');
  assert.equal(factsOf({ number: 5, repo: 'Rancher/Dashboard', task: 'pr-red' }), '#5');
  assert.equal(factsOf({ number: 7, repo: 'harvester/harvester-ui-extension', task: 'review-asked', data: { pr: { author: 'a' } } }), '#7 · @a · harvester/harvester-ui-extension');
  // Never the workspace object's name (onboarding P4, R24): the number says it, and with none the item's place does.
  assert.equal(factsOf({ number: 9, repo: 'rancher/dashboard', task: 'pr-red', workspace: 'lte-issue-9' }), '#9');
  assert.equal(factsOf({ workspace: 'lte-issue-9', place: 'Fix #9 · A title' }), 'in Fix #9 · A title');
  assert.equal(factsOf({ workspace: 'lte-issue-9' }), '');
});

test('the prep line, by type: a review\'s author, a merge\'s approval, an agent\'s words, nothing for the rest', async() => {
  const { prepLineOf } = await import('../next-up.mjs');

  for (const task of ['review-response', 'review-findings', 'review-post']) {
    assert.deepEqual(prepLineOf({ task, data: { pr: { author: 'reviewer-two' } } }), { text: '@reviewer-two', login: 'reviewer-two', avatar: 'https://github.com/reviewer-two.png?size=40' }, task);
  }
  // A first review: the author and the size (decision-sources.md §1.1).
  assert.equal(prepLineOf({ task: 'review-asked', data: { pr: { author: 'reviewer-three', stat: { files: 41, added: 3844, removed: 26 } } } }).text, '@reviewer-three · 41 files, +3,844 −26');
  assert.equal(prepLineOf({ task: 'merge' }), null, 'no approvals read yet: nothing');
  // Resolve in the card: what the approver said, truncated (the merge card's content); who approved is the card's
  // review row, so a bare approval says nothing more (the Workbench's design review, 2026-12-01).
  assert.equal(prepLineOf({ task: 'merge' }, { approvals: [{ author: 'reviewer-four', body: 'LGTM, **thanks** for [this](https://x)' }] }).text, '@reviewer-four: “LGTM, thanks for this”');
  assert.equal(prepLineOf({ task: 'merge' }, { approvals: [{ author: 'reviewer-four', body: '' }] }), null);
  assert.equal(prepLineOf({ task: 'dependabot', data: { kind: 'cleared' } }, { approvals: [{ author: 'a', body: 'Safe.' }] }).text, '@a: “Safe.”');
  assert.equal(prepLineOf({ task: 'dependabot', data: { kind: 'cleared', pr: { packageName: 'vite', fromVersion: '5.4.1', toVersion: '5.4.2' } } }, { approvals: [{ author: 'a', body: '' }] }).text, 'vite 5.4.1 → 5.4.2', 'a bare approval: the bump\'s own line');
  assert.equal(prepLineOf({ task: 'dependabot', data: { kind: 'red' } }, { approvals: [{ author: 'a' }] }), null);
  assert.equal(prepLineOf({ task: 'agent-question', data: { said: 'Which **base** branch?' } }).text, 'Which base branch?');
  assert.equal(prepLineOf({ task: 'agent-report', data: { said: 'Done; see [PR](https://x).' } }).text, 'Done; see PR.');
  // With nothing to say, nothing is drawn; an agent's card always has a line for its mark, its task's words.
  for (const task of ['pick-up', 'no-pr', 'issue-in-progress', 'jira-bug']) {
    assert.equal(prepLineOf({ task, data: {} }), null, task);
  }
  assert.deepEqual(prepLineOf({ task: 'agent-stuck', data: {} }), { text: 'Errored or stuck' });
  assert.deepEqual(prepLineOf({ task: 'agent-question', data: {} }), { text: 'Question for you' });
});

test('PREP_LINE has a builder for every task in the order, and nothing else', async() => {
  const { PREP_LINE, NEXT_UP_ORDER } = await import('../next-up.mjs');
  // A draft's red checks are the pr-red task in a place of their own.
  const tasks = [...new Set(NEXT_UP_ORDER.flatMap((g) => g.tasks.flat()).filter((t) => t !== '*').map((t) => (t === 'draft-red' ? 'pr-red' : t)))];

  assert.deepEqual(tasks.filter((t) => typeof PREP_LINE[t] !== 'function'), []);
  assert.deepEqual(Object.keys(PREP_LINE).filter((t) => !tasks.includes(t)), []);
  // Resolve in the card: the checks themselves, each flaky or real, are the card's content; the line counts them.
  assert.equal(PREP_LINE['pr-red']({ why: '' }, { verdict: { flakesOnly: true, failing: [{ name: 'e2e-test (admin)', flake: { id: 'f' } }] } }).text, '1 check failing · all known flakes');
  assert.equal(PREP_LINE['pr-red']({ why: '' }, { verdict: { failing: [{ name: 'a', flake: { id: 'f' } }, { name: 'b' }] } }).text, '2 checks failing · 1 known flake');
});

test('a count that sizes the work is in the button label, not on the card', async() => {
  const { nextUpRowActions } = await import('../next-up.mjs');
  const item = (task, data) => ({ task, key: task, data, cls: 'work' });

  assert.equal(nextUpRowActions(item('review-findings', { pending: 2 })).primary.label, 'Review 2 findings');
  assert.equal(nextUpRowActions(item('review-findings', { pending: 1 })).primary.label, 'Review 1 finding');
  // Replies: those still to go, as the PR view counts them, then Send once every one is marked good (the
  // coordinator, 2026-11-27, over nextup-workspace-modal.md §2.2's count of all of them).
  assert.equal(nextUpRowActions(item('reply-drafts', { drafts: [{ status: 'approved' }, {}, {}] })).primary.label, 'Review 2 replies');
  assert.equal(nextUpRowActions(item('reply-drafts', { drafts: [{ status: 'approved' }, { status: 'approved' }] })).primary.label, 'Send 2 replies…');
  assert.equal(nextUpRowActions(item('reply-drafts', { drafts: [{ status: 'pending' }] })).primary.label, 'Review 1 reply');
});

test('Next up: full-width cards, one split button each, and nothing resolved inside a card', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');

  assert.match(next, /grid\n\s+:max-cols="1"\n\s+:label="section\.title"/);
  // One action control (nextup-cards-v3.md §1): the split button, its caret everything else, and no link beside it.
  const footer = next.slice(next.indexOf('The card\'s one action control (nextup-cards-v3.md §1)'), next.indexOf('</UiItemCard>', next.indexOf('The card\'s one action control (nextup-cards-v3.md §1)')));

  // One action button (action-registry.mjs): the card's actions, then its own rows (menuOf), then Edit actions….
  assert.match(footer, /<ActionButton\n\s+:button="buttonOf\(item\)"[\s\S]*:extra="menuOf\(item\)"[\s\S]*block[\s\S]*testid="next-up-primary"[\s\S]*<\/ActionButton>/);
  assert.doesNotMatch(next, /next-up-look-closer|look-closer|next-up-secondary/, 'no Look closer, no secondary');
  // "I don't want inline resolutions right now" (the person, 2026-11-27): no card answers, replies, shows drafts,
  // confirms or chats inside itself, and nothing of the retired decision sheets is left.
  assert.doesNotMatch(next, /<InlineChat|<NextUpCardBody|NextUpSource|next-up-confirm|next-up-cancel|next-up-inline-close|expanded|confirming\[|decideNextUp|markDraftsNextUp|fixStuckNextUp|sourceOf/);
  // The face opens the workspace over My Work, starts and then opens it, opens a PR's view, or the drawer.
  assert.match(next, /case 'workspace':\n\s+this\.openWorkspace\(item, item\.workspace, primary\.link\);/);
  assert.match(next, /case 'pr':\n\s+this\.openPr\(item, primary\.pr, primary\.link\);/);
  assert.match(next, /case 'drawer':\n\s+await this\.openDrawer\(item\);/);
  assert.match(next, /if \(done\.workspace\) \{\n\s+this\.openWorkspace\(item, done\.workspace, workspaceLinkOf\(item, done\)\);/);
  assert.match(next, /<WorkspaceModal\n\s+v-if="modal"/);
  // A mark can be undone: Done or Snoozed, with Undo.
  assert.match(next, /this\.settle\(item, mark\.done \? '✓ Done: off your list until it changes' : `✓ Snoozed \$\{ mark\.label \|\| '' \}`\.trim\(\), \(press\) =>/);
});

test('no card confirms inside itself; the outcome row stays for Snooze, Done and Started', () => {
  const next = read('components/home/widgets/NextUpWidget.vue');

  // The person, 2026-11-27: "I don't want inline resolutions right now". Every write is the workspace's own control.
  assert.doesNotMatch(next, /next-up-confirm|confirmDecision|confirmed: |runDecision/);
  assert.match(next, /this\.settle\(item, `✓ Started in \$\{ done\.workspace \|\| 'its workspace' \}`, null, done\);/, 'the outcome row, with no Undo');
  assert.match(next, /const OUTCOME_MS = 6000;\nconst COLLAPSE_MS = 200;/, 'the outcome row collapses after six seconds, over 200ms');
  assert.match(next, /setTimeout\(\(\) => this\.collapseOutcome\(item\), OUTCOME_MS\)/);
});
