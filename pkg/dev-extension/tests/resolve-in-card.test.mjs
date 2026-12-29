// What is left of resolve-in-card.md (A16, criteria 126-137) now that nothing is resolved on a card (the person,
// 2026-11-27; nextup-workspace-modal.md §0): the outcome row for Snooze, Done and Started, Undo only on the marks,
// the phone's frame, stopped-agent titles, the order settled before first paint, and no write without a press on
// the card's own control. Each type's in-card content, decisions and confirms are retired with their tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  agentTitle, agentItems, prepLineOf, orderSettled, nextUpRowActions, ORDER_HOLD_MS,
} from '../next-up.mjs';
import { pressed, NOT_PRESSED } from '../home/next-up-press.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');

// ── Undo and the outcome row (§2) ──

test('Undo only where it is true: Snooze and Done have it; a start has none', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const settles = [...widget.matchAll(/this\.settle\(item, ([^;]*)\);/g)].map((m) => m[1]);

  // A start settles with no Undo, and "Open it"; only Snooze and Done pass one, and since 2026-12-02 Snooze with a reason.
  assert.deepEqual(settles.filter((args) => /\(press\) =>/.test(args)).length, 2);
  assert.match(widget, /this\.settle\(item, `✓ Started in \$\{ done\.workspace \|\| 'its workspace' \}`, null, done\);/);
  // Nothing is answered or marked inside a card any more (the person, 2026-11-27).
  assert.doesNotMatch(widget, /Answer sent|markDrafts/);
  assert.match(widget, /v-if="resolved\[item\.key\]\.undo"[\s\S]*data-testid="next-up-undo"/);
  assert.match(widget, /v-if="outcomeOf\(item\)\.open"[\s\S]*data-testid="next-up-open-started"/);
});

test('the outcome row: 40 tall at once, focus on the next card\'s primary, its place kept 6 s, then collapsed over 200 ms', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const card = read('ui/base/UiItemCard.vue');

  assert.match(widget, /const OUTCOME_MS = 6000;\nconst COLLAPSE_MS = 200;/);
  assert.match(widget, /setTimeout\(\(\) => this\.collapseOutcome\(item\), OUTCOME_MS\)/);
  assert.match(widget, /\}, still \? 0 : COLLAPSE_MS\);/, 'at once under reduced motion');
  assert.match(widget, /:outcome="!!resolved\[item\.key\]"\n\s+:gone="!!resolved\[item\.key\]\?\.gone"/);
  // Focus goes to the next card that is still a card, and only then does anything move.
  assert.match(widget, /const open = \(key\) => key && key !== item\.key && !this\.resolved\[key\];/);
  // The card keeps the height it had, measured before it redraws as its row, until `gone`.
  assert.match(card, /outcome: \{\n\s+flush: 'pre',\n\s+handler\(on\) \{\n\s+this\.held = on \? Math\.round\(this\.\$el\?\.getBoundingClientRect\?\.\(\)\.height \|\| 0\) : 0;/);
  assert.match(card, /:style="held \? \{ height: gone \? '0px' : `\$\{ held \}px` \} : undefined"/);
  assert.match(card, /\.ui-item-card__outcome \{[\s\S]*?height:\s+40px;/);
  assert.match(card, /transition: height 200ms ease, opacity 200ms ease;/);
  assert.match(card, /@media \(prefers-reduced-motion: reduce\) \{\n\s+\.ui-item-card\.ui-item-card--outcome \{ transition: none; \}/);
  // The row is a polite live region.
  assert.match(widget, /role="status"\n\s+aria-live="polite"\n\s+:truncate="!narrow"\n\s+data-testid="next-up-resolved"/);
  // On a phone it is read whole, on two lines when it needs them (the designer, 2026-12-29).
  assert.match(card, /@media \(max-width: 760px\) \{\n\s+\.ui-item-card__outcome \{ height: auto; min-height: 44px;/);
});

// ── The phone (390): at most 260 at rest ──

test('a phone keeps a card small at rest: the split button across its foot, and the frame gives back', () => {
  const stack = read('ui/base/UiDecisionStack.vue');
  const card = read('ui/base/UiItemCard.vue');

  // The split button the card's width at 44 (a link under it a 44 row); the card's padding shrinks to 12 × 16.
  assert.match(stack, /@mixin phone \{[\s\S]*gap:\s+var\(--dev-space-2\);[\s\S]*--ui-button-flush-h: 44px;/);
  assert.match(stack, /@container ui-item-card \(max-width: 597\.98px\) \{\n\s+@include phone;/);
  assert.match(stack, /@media \(max-width: 760px\) \{\n\s+@include phone;/);
  assert.match(card, /@mixin decision-phone \{\n\s+\.ui-item-card--decision \.ui-item-card__frame[^{]*\{[\s\S]*?padding:\s+calc\(12px - 1px\) calc\(16px - 1px\);/);
});

// ── Stopped-agent titles ──

test('a stopped agent\'s title is the work\'s subject, never the workspace name; else its question, else its last words', () => {
  const c = { id: 'c1', workspace: 'lte-issue-19530', state: 'idle', notification: 'idle_prompt', alive: true, changedAt: new Date().toISOString() };

  assert.equal(agentTitle({ ...c, title: 'lte-issue-19530' }, { status: { title: 'AKS import enables Create too early' } }), 'AKS import enables Create too early');
  assert.equal(agentTitle(c, { row: { title: 'lte-issue-19530' } }), 'Issue #19530', 'a workspace name is no subject');
  assert.equal(agentTitle({ ...c, question: { questions: [{ question: 'Which **base** branch?', header: 'Base' }] } }), 'Which base branch?');
  assert.equal(agentTitle({ ...c, said: '\nI opened draft PR #19929 and all 22 checks pass.\nMore.' }), 'I opened draft PR #19929 and all 22 checks pass.');
  assert.equal(agentTitle({ ...c, workspace: '' }, { drawer: true }), 'A drawer conversation');
  assert.equal(agentTitle({ ...c, workspace: 'lte-e2e-experiment' }), 'An agent waiting on you');
  // Through agentItems, and the prep line never repeats the title: the next sentence, or none.
  const [item] = agentItems([{ ...c, workspace: 'lte-issue-77777', said: 'I opened draft PR #19929. The description says how to test it.' }]);

  assert.equal(item.title, 'I opened draft PR #19929. The description says how to test it.');
  const [long] = agentItems([{ ...c, workspace: 'lte-issue-77778', said: `${ 'word '.repeat(60) }end. Second sentence here.` }]);

  assert.equal(prepLineOf(long).text, 'Second sentence here.', 'a title cut at 160 characters still skips the sentence it holds');
  const [lines] = agentItems([{ ...c, workspace: 'lte-issue-77780', said: 'I opened draft PR #19929 and all 22 checks pass.\nThe description says how to test it.' }]);

  assert.equal(prepLineOf(lines).text, 'The description says how to test it.', 'a title that ends a sentence: the next one');
  const [only] = agentItems([{ ...c, workspace: 'lte-issue-77779', said: 'One line only.' }]);

  // Nothing more to say: an agent's card still has its line, for the agent mark, in its task's words (a finished
  // turn is the agent's report since 2026-11-27).
  assert.deepEqual(prepLineOf(only), { text: 'The agent reported back' });
});

// ── The order is right from first paint (criterion 137) ──

test('Next up holds its list until what ranks it has landed, six seconds at most, then never re-ranks under the pointer', () => {
  const base = {
    workspacesLoaded: true, names: ['b', 'a'], readFor: 'a\nb', docHeard: true, onShow: [{ subject: 'x' }], context: { x: {} },
  };

  assert.equal(orderSettled(base), true);
  assert.equal(orderSettled({ ...base, workspacesLoaded: false }), false, 'the workspaces are not listed yet');
  assert.equal(orderSettled({ ...base, docHeard: false }), false, 'statuses read before dev-api\'s document landed');
  assert.equal(orderSettled({ ...base, readFor: 'a' }), false, 'statuses read for other workspaces');
  assert.equal(orderSettled({ ...base, context: {} }), false, 'a card on show has not had its first read');
  assert.equal(orderSettled({ ...base, docHeard: false, timedOut: true }), true, 'never held past the hold');
  assert.equal(ORDER_HOLD_MS, 6000);
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const data = read('home/next-up-data.ts');

  // Latched: once drawn, only the outcome rule moves a card.
  assert.match(widget, /orderReady: \{\n\s+immediate: true,\n\s+handler\(ready\) \{\n\s+if \(ready\) \{\n\s+this\.drawn = true;/);
  assert.match(widget, /return \(!home\.queue\.work && !this\.data\.heard\) \|\| !this\.drawn;/);
  // The statuses are read again the moment the status document lands, not 30 seconds later.
  assert.match(data, /watch\(\(\) => statusDoc\.at \|\| statusDoc\.failed, \(\) => readStatuses\(\)\),/);
  assert.match(data, /nextUpData\.statusesDoc = !!statusDoc\.at \|\| !!statusDoc\.failed;/);
});

// ── Safety: a write only from a press on the card's own control ──

test('no runner runs without a press, and nothing reaches one on load', () => {
  assert.equal(pressed(null), false);
  assert.equal(pressed({ type: 'click', isTrusted: false }), false);
  assert.equal(pressed({ type: 'click', isTrusted: true }), true);
  assert.equal(NOT_PRESSED.ok, false);
  const run = read('home/next-up-run.ts');

  for (const name of ['startNextUp', 'markNextUp', 'undoDoneNextUp', 'unsnoozeNextUp']) {
    assert.match(run.slice(run.indexOf(`export async function ${ name }(`)).slice(0, 300), /\{\n\s+if \(!pressed\(press\)\) \{\n\s+return NOT_PRESSED;\n\s+\}/, name);
  }
  // No decision on a PR is made by these: sending and requesting are the workspace's controls, and merging is the lists'
  // own press with its question (home/run-action.ts; the person, 2026-12-29).
  assert.doesNotMatch(run, /decideNextUp|markDraftsNextUp|fixStuckNextUp|mergePr|sendReplyDrafts|requestReviewers/);
  const widget = read('components/home/widgets/NextUpWidget.vue');

  for (const call of widget.match(/(startNextUp|decideNextUp|markNextUp|unsnoozeNextUp|markDraftsNextUp|undoDoneNextUp)\([^)]*\)/g) || []) {
    assert.match(call, /pressNow\(\)|, press[,)]/, call);
  }
  // The card's prep line only reads: no runner, no write.
  const prep = widget.slice(widget.indexOf('    prepOf(item) {'), widget.indexOf('\n    },\n', widget.indexOf('    prepOf(item) {')));

  assert.doesNotMatch(prep, /NextUp\(|fetch\(|devApi/);
  // The order hold's timer only draws: it reaches no runner.
  assert.match(widget, /this\.orderTimer = setTimeout\(\(\) => \{\n\s+this\.orderWaited = true;\n\s+\}, ORDER_HOLD_MS\);/);
});

test('a stuck agent\'s face is "See what happened": its conversation, over My Work or in the drawer', () => {
  const stuck = (data, workspace = 'lte-issue-1') => nextUpRowActions({
    task: 'agent-stuck', workspace, conversation: 'c', data,
  }).primary;

  assert.deepEqual([stuck({ event: 'StopFailure' }).label, stuck({ event: 'StopFailure' }).rule], ['See what happened', 'workspace']);
  assert.deepEqual(stuck({}).link, { open: 'conversation', focus: 'c' });
  assert.equal(stuck({}, '').rule, 'drawer', 'a drawer conversation opens in the drawer');
  // agentItems carries what tells a crash from a sign-in wall, for the prep line's words.
  const [item] = agentItems([{ id: 'c', workspace: 'lte-issue-2', state: 'gone', event: 'StopFailure', changedAt: new Date().toISOString() }], { statuses: { 'lte-issue-2': { stage: 'code' } } });

  assert.deepEqual([item.task, item.data.event, item.data.state], ['agent-stuck', 'StopFailure', 'gone']);
});

test('a stuck agent\'s card says the cause in words', () => {
  const item = { task: 'agent-stuck', title: 'Fix the AKS import', data: { event: 'StopFailure', said: 'API Error: 500 internal\nmore' } };

  assert.equal(prepLineOf(item).text, 'It stopped on an error.');
  assert.equal(prepLineOf({ ...item, data: { notification: 'usage quota reached' } }).text, 'It hit its usage limit.');
});
