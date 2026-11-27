// Resolve in the card (resolve-in-card.md, A16, criteria 126-137): each Next up type's minimal content and
// decisions on the card itself, the in-card confirms, Undo only where it is true, the outcome row's timing,
// the phone's height budget, stopped-agent titles, the order settled before first paint, and no write
// without a press on the card's own control.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  agentTitle, agentItems, prepLineOf, cardContent, cardResolve, cardDecision, cardOnlySecondary, descriptionLead, mergeLine, suggestedReviewers,
  visibleDrafts, draftsToMark, orderSettled, nextUpRowActions, IRREVERSIBLE, UNDOABLE, CARD_DRAFTS, CARD_CHECKS, CARD_PEOPLE, CARD_PEOPLE_NARROW, ORDER_HOLD_MS,
} from '../next-up.mjs';
import { pressed, NOT_PRESSED } from '../home/next-up-press.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const pr = (extra = {}) => ({
  author: 'aalves08', body: 'Summary\nFixes #19905\n\nOccurred changes and/or fixed issues\n\nShell stops being one build for every Rancher. It ships per version.', checks: { total: 41, failing: 0 }, mergeState: 'CLEAN', ...extra,
});

// ── Per-type content (§3) ──

test('reviews of others: the author with an avatar, the description\'s lead, CI only when failing, and the re-review counts', () => {
  const asked = { task: 'review-asked', number: 7, data: { pr: pr({ stat: { files: 41, added: 3844, removed: 26 } }) } };

  assert.deepEqual(prepLineOf(asked), { text: '@aalves08 · 41 files, +3,844 −26', login: 'aalves08', avatar: 'https://github.com/aalves08.png?size=40' });
  assert.deepEqual(cardContent(asked), { summary: 'Shell stops being one build for every Rancher.', badge: null });
  assert.deepEqual(cardContent({ ...asked, data: { pr: pr({ body: '', checks: { total: 9, failing: 3 } }) } }).badge, { label: 'CI failing · 3 checks', tone: 'error' });
  assert.equal(cardContent({ ...asked, data: { pr: pr({ body: '' }) } }), null, 'nothing to add: the prep line is all of it');
  // A template heading, a lead-in to a list or a two-word note says nothing yet.
  assert.equal(descriptionLead('Description\nMerge after the backend PR:\n\nNote\nThe dashboard filters unschedulable nodes out.'), 'The dashboard filters unschedulable nodes out.');
  assert.equal(descriptionLead('This is an automated request to port PR #1\nOriginal text redacted by port-pr.yaml'), '');
  // Re-review: "N commits · M replies since your review", and the newest reply quoted.
  const again = { task: 'review-response', data: { pr: pr({ author: 'rak-phillip' }) } };

  assert.equal(prepLineOf(again, { since: { commits: 6, replies: 3 } }).text, '@rak-phillip · 6 commits · 3 replies since your review');
  assert.equal(prepLineOf(again, { since: { commits: 1, replies: 0 } }).text, '@rak-phillip · 1 commit since your review');
  assert.equal(prepLineOf(again).text, '@rak-phillip', 'until it is read, the author alone');
  assert.deepEqual(cardContent(again, { since: { newest: 'Pushed the fix.', newestBy: 'rak-phillip' } }), { quote: { who: 'rak-phillip', text: 'Pushed the fix.' } });
  // Their buttons start the work (behind the setup gate), named as the spec names them.
  assert.equal(nextUpRowActions({ task: 'review-asked', data: {} }).primary.label, 'Start the review');
  assert.equal(nextUpRowActions({ task: 'review-unstarted', data: {} }).primary.label, 'Start the review');
  assert.equal(nextUpRowActions({ task: 'review-response', data: {} }).primary.label, 'Review the new commits');
  for (const task of ['review-asked', 'review-unstarted', 'review-response']) {
    assert.equal(cardResolve({ task, data: {} }), null, `${ task } starts: no in-card decision`);
  }
});

test('drafted replies: each reply with the comment it answers and its ✓, "N replies drafted · M marked good", Mark N good, then Send', () => {
  const drafts = [
    { id: 1, who: 'marcelofukumoto', said: 'When I delete a key, the save drops it.', body: 'Fixed in **3f2a1c**.', status: 'pending' },
    { id: 2, who: 'marcelofukumoto', said: 'The default looks wrong.', body: 'It comes from the schema now.', status: 'approved' },
    { id: 3, who: 'nwmac', said: 'Nit.', body: 'Renamed.', status: 'pending' },
  ];
  const item = { task: 'reply-drafts', number: 19878, data: { drafts } };
  const content = cardContent(item, { drafts });

  assert.deepEqual(content.drafts[0], {
    id: 1, who: 'marcelofukumoto', said: 'When I delete a key, the save drops it.', reply: 'Fixed in 3f2a1c.', good: false,
  });
  assert.equal(prepLineOf(item, { drafts }).text, '3 replies drafted · 1 marked good');
  // This visit's marks lay over what was read.
  assert.equal(cardContent(item, { drafts }, { marks: { 1: 'approved' } }).drafts[0].good, true);
  // "Mark N good" marks every draft the card shows that is not marked (MARK_ALL_VISIBLE_DRAFTS), and nothing hidden.
  assert.deepEqual(draftsToMark(content.drafts, 2), [1]);
  const mark = cardResolve(item, { drafts }, { content, shown: 2 });

  assert.deepEqual([mark.id, mark.label, mark.irreversible, mark.undo, mark.how.ids], ['mark-good', 'Mark 1 good', false, true, [1]]);
  // Every shown draft marked, one more behind "1 more": the next step is reading it, in place.
  const shownMarked = cardContent(item, { drafts }, { marks: { 1: 'approved' } });

  assert.deepEqual([cardResolve(item, { drafts }, { content: shownMarked, shown: 2 }).id, cardResolve(item, { drafts }, { content: shownMarked, shown: 2 }).local], ['show-drafts', true]);
  // All marked: Send, confirmed on the card naming the PR, the count and who is asked again.
  const all = cardContent(item, { drafts }, { marks: { 1: 'approved', 3: 'approved' } });
  const send = cardResolve(item, { drafts, again: ['marcelofukumoto'] }, { content: all, shown: 2 });

  assert.equal(send.label, 'Send 3 replies');
  assert.equal(send.confirm, 'Confirm: Send 3 replies on #19878, ask @marcelofukumoto again');
  assert.deepEqual(send.how, { count: 3, rerequest: true, reviewers: ['marcelofukumoto'] });
  assert.equal(send.irreversible, true);
  assert.equal(send.undo, false);
  assert.equal(cardResolve(item, { drafts }, { content: all, shown: 2 }).confirm, 'Confirm: Send 3 replies on #19878', 'nobody to ask again: no re-request');
  // The sheet keeps its own: cardDecision still waits for every draft to be marked there.
  assert.equal(cardDecision({ task: 'reply-drafts', data: { drafts } }), null);
});

test('merge: "Approved by @x: <message>" truncated, the checks and conflicts, and Merge confirmed on the card', () => {
  const item = { task: 'merge', number: 19988, data: { pr: pr() } };
  const long = 'Looks good. '.repeat(20).trim();

  assert.equal(prepLineOf(item, { approvals: [{ author: 'rak-phillip', body: 'LGTM, thanks!' }] }).text, 'Approved by @rak-phillip: “LGTM, thanks!”');
  assert.ok(prepLineOf(item, { approvals: [{ author: 'rak-phillip', body: long }] }).text.endsWith('…”'), 'truncated');
  assert.deepEqual(cardContent(item), { line: '41 checks pass · no conflicts' });
  assert.equal(mergeLine({ checks: { total: 1 }, mergeState: 'BEHIND' }), '1 check passes · no conflicts · behind its base');
  assert.equal(mergeLine({ checks: { total: 3 }, mergeState: 'BLOCKED' }), '3 checks pass · no conflicts · GitHub says merging is blocked');
  const merge = cardResolve(item);

  assert.deepEqual([merge.id, merge.confirm, merge.irreversible, merge.undo], ['merge', 'Confirm: Merge #19988', true, false]);
});

test('red CI: the failing checks (two at most), each flaky or real with its first failing line; Rerun flaky checks or Fix CI with Rerun failed jobs', () => {
  const verdict = {
    flakesOnly: false,
    failing: [
      { name: 'e2e-test (admin, 2)', assertion: 'AssertionError: Timed out\n  at cy.get', flake: { id: 'f' } },
      { name: 'unit-test', assertion: 'expect(received).toBe(expected)', flake: null },
      { name: 'lint', assertion: 'x', flake: null },
    ],
  };
  const item = { task: 'pr-red', number: 5, data: { verdict } };

  assert.deepEqual(cardContent(item, { verdict }).checks, [
    { name: 'e2e-test (admin, 2)', flaky: true, line: 'AssertionError: Timed out' },
    { name: 'unit-test', flaky: false, line: 'expect(received).toBe(expected)' },
  ]);
  assert.equal(prepLineOf(item, { verdict }).text, '3 checks failing · 1 known flake');
  assert.equal(nextUpRowActions(item).primary.label, 'Fix CI');
  assert.equal(cardResolve(item, { verdict }), null, 'Fix CI starts');
  assert.equal(cardOnlySecondary(item), null);
  const flaky = { task: 'pr-red', number: 5, data: { verdict: { flakesOnly: true, failing: [verdict.failing[0]] } } };

  assert.deepEqual([cardResolve(flaky).id, cardResolve(flaky).label, cardResolve(flaky).irreversible], ['rerun', 'Rerun flaky checks', false]);
});

test('needs reviewers: up to four suggestions as chips, the top one chosen, Request naming them, confirmed on the card, no Undo', () => {
  const item = { task: 'needs-reviewers', number: 99004, data: { pr: { author: 'codyrancher' } } };
  const mine = [
    { number: 1, reviewers: ['nwmac', 'codyrancher', 'dependabot'] },
    { number: 99004, reviewers: ['self-pr'] },
    { number: 2, reviewers: ['rancher/ui-team', 'aalves08'] },
  ];
  const people = suggestedReviewers(item, { mine, frequent: [{ who: 'NWMAC', count: 4 }, { who: 'rak-phillip', count: 3 }, { who: 'mantis', count: 1 }, { who: 'x', count: 2 }] });

  assert.deepEqual(people.map((p) => p.login), ['nwmac', 'aalves08', 'rak-phillip', 'mantis'], 'not the author, a bot, a team or this PR\'s own; each once');
  assert.equal(people[0].why, 'You asked them on #1');
  assert.equal(people.length, CARD_PEOPLE);
  const content = cardContent(item, { frequent: [] }, { mine });

  assert.equal(cardResolve(item, {}, { content, picked: ['nwmac'] }).label, 'Request @nwmac');
  const two = cardResolve(item, {}, { content, picked: ['nwmac', 'aalves08'] });

  assert.deepEqual([two.label, two.confirm, two.irreversible, two.undo, two.how.logins], ['Request 2 reviewers', 'Confirm: Request @nwmac, @aalves08 on #99004', true, false, ['nwmac', 'aalves08']]);
  assert.equal(cardResolve(item, {}, { content, picked: [] }).disabled, true, 'nobody chosen: nothing to request');
  assert.equal(cardResolve(item, {}, { content: null, picked: [] }), null, 'no suggestion: the picker in the sheet');
  // Choosing a chip writes nothing: the widget's chip handler only keeps the choice.
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const chip = widget.slice(widget.indexOf('    pickReviewer(item, login) {'), widget.indexOf('    /** The decision the card makes itself'));

  assert.doesNotMatch(chip, /NextUp\(|requestReviewers|devApi|fetch\(/);
  assert.match(widget, /const picked = this\.picked\[item\.key\] \|\| \(PRESELECT_TOP_REVIEWER && top \? \[top\] : \[\]\);/);
});

test('mark ready, re-request and update branch: one line each; the first two confirm on the card, update branch opens GitHub and writes nothing', () => {
  const green = { task: 'draft-green', number: 4, data: { pr: { checks: { total: 38 } } } };

  assert.equal(prepLineOf(green).text, 'CI green · 38 checks pass');
  assert.deepEqual([cardResolve(green).confirm, cardResolve(green).undo], ['Confirm: Mark #4 ready', false]);
  const draft = { task: 'draft-to-read', number: 6, workspace: 'lte-issue-6', data: {} };

  assert.equal(nextUpRowActions(draft).primary.label, 'Mark ready');
  assert.deepEqual([cardDecision(draft).id, cardDecision(draft).confirm], ['mark-ready', 'Confirm: Mark #6 ready']);
  assert.deepEqual([cardOnlySecondary(draft).label, cardOnlySecondary(draft).opens], ['Ask for changes', true]);
  const again = { task: 'rerequest', number: 9, data: {} };

  assert.equal(prepLineOf(again, { again: ['aalves08'] }).text, '@aalves08 · every thread answered');
  assert.deepEqual([cardResolve(again, { again: ['aalves08'] }).confirm, cardResolve(again, { again: ['aalves08'] }).how.reviewers], ['Confirm: Re-request @aalves08 on #9', ['aalves08']]);
  const behind = { task: 'behind', number: 7, url: 'https://github.com/rancher/dashboard/pull/7', data: {} };

  assert.equal(prepLineOf(behind).text, 'Behind its base branch · no conflicts expected');
  assert.deepEqual(cardResolve(behind), {
    id: 'update-branch-github', label: 'Update branch on GitHub', how: {}, irreversible: false, confirm: '', undo: false, external: true, url: 'https://github.com/rancher/dashboard/pull/7',
  });
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /if \(decision\.external\) \{\n\s+\/\/ Written nowhere from here: GitHub's own page, in a new tab, says and does it\.\n\s+window\.open\(decision\.url, '_blank', 'noopener'\);\n\s+\n?\s+return;/);
});

// ── Confirms, Undo and the outcome row (§2) ──

test('every in-card decision that posts, merges or asks people is confirmed on the card, naming its subject; no dialog', () => {
  for (const id of ['merge', 'bot-merge', 'send-replies', 'post-review', 'rerequest', 'update-branch', 'request-reviewers', 'mark-ready']) {
    assert.ok(IRREVERSIBLE.has(id), id);
  }
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /if \(decision\.irreversible && CONFIRM_IN_CARD\) \{/);
  assert.doesNotMatch(widget.slice(widget.indexOf('<UiItemCard\n              v-for="item in visible"'), widget.indexOf('</UiItemCard>', widget.indexOf('v-for="item in visible"'))), /<UiDialog/);
  // The confirm replaces the primary, and Cancel sits beside Look closer, so the column does not grow.
  assert.match(widget, /v-if="confirming\[item\.key\]"\n\s+variant="primary"\n\s+:busy="busy === item\.key"\n\s+data-testid="next-up-confirm"/);
  assert.match(widget, /<template #link>[\s\S]*data-testid="next-up-cancel"[\s\S]*data-testid="next-up-look-closer"/);
  // The runner's own dialog is skipped only for the card's second press.
  assert.match(read('home/next-up-run.ts'), /case 'request-reviewers': \{[\s\S]*if \(!await ask\(`Request \$\{ names \} on \$\{ n \}\?`/);
});

test('Undo only where it is true: marks, snooze, done and draft edits; a send, merge, request, rerun or start has none', () => {
  assert.deepEqual([...UNDOABLE].sort(), ['done', 'edit-draft', 'mark-good', 'snooze']);
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const settles = [...widget.matchAll(/this\.settle\(item, ([^;]*)\);/g)].map((m) => m[1]);

  // Decisions and starts settle with no Undo (the start with "Open it"); only Snooze and Done pass one.
  assert.deepEqual(settles.filter((args) => /\(press\) =>/.test(args)).length, 1);
  assert.match(widget, /this\.settle\(item, `✓ \$\{ done\.message \|\| decision\.label \}`\);/);
  assert.match(widget, /this\.settle\(item, `✓ Started in \$\{ done\.workspace \|\| 'its workspace' \}`, null, done\);/);
  assert.match(widget, /this\.settle\(item, '✓ Answer sent'\);/);
  // Drafts marked from the card keep the card, with a note whose Undo takes the marks off on its own press.
  assert.match(widget, /await this\.markDrafts\(item, note\.ids, 'pending', \{ quiet: true \}\);/);
  assert.match(widget, /v-if="resolved\[item\.key\]\.undo"[\s\S]*data-testid="next-up-undo"/);
  assert.match(widget, /v-if="resolved\[item\.key\]\.open"[\s\S]*data-testid="next-up-open-started"/);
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
  assert.match(widget, /role="status"\n\s+aria-live="polite"\n\s+truncate\n\s+data-testid="next-up-resolved"/);
});

// ── The phone (390): at most 260 at rest ──

test('a phone keeps a card inside 260 at rest: one draft at a time, one check, two chips, one-line replies, and the frame gives back', () => {
  assert.deepEqual([CARD_DRAFTS.narrow, CARD_CHECKS.narrow, CARD_PEOPLE_NARROW], [1, 1, 2]);
  const drafts = [{ id: 1, good: true }, { id: 2, good: false }, { id: 3, good: false }];

  // A phone steps through them: the first not marked, and Mark good moves it on.
  assert.deepEqual(visibleDrafts(drafts, 1, true).map((d) => d.id), [2]);
  assert.deepEqual(draftsToMark(drafts, 1, true), [2]);
  assert.deepEqual(visibleDrafts(drafts.map((d) => ({ ...d, good: true })), 1, true).map((d) => d.id), [1]);
  assert.deepEqual(visibleDrafts(drafts, 2).map((d) => d.id), [1, 2]);
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const body = read('components/home/next-up/NextUpCardBody.vue');
  const stack = read('ui/base/UiDecisionStack.vue');
  const card = read('ui/base/UiItemCard.vue');

  assert.match(widget, /content = full && this\.narrow \? \{ \.\.\.full, checks: full\.checks\?\.slice\(0, CARD_CHECKS\.narrow\), people: full\.people\?\.slice\(0, CARD_PEOPLE_NARROW\) \} : full;/);
  assert.match(body, /return this\.narrow \|\| this\.hidden \? 1 : 2;/);
  // The secondary and Look closer share one 44 row; the card's padding and gaps shrink.
  assert.match(stack, /\.ui-decision-stack__foot--pair \{\n\s+flex-direction: row;/);
  assert.match(card, /\.ui-item-card--decision \{\n\s+row-gap: var\(--dev-space-4\);\n\s+padding: 12px 16px;/);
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

  assert.equal(prepLineOf(only), null, 'nothing more to say: the line is dropped');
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

test('no runner runs without a press: the draft marks and the reviewer request check it first, and nothing reaches one on load', () => {
  assert.equal(pressed(null), false);
  assert.equal(pressed({ type: 'click', isTrusted: false }), false);
  assert.equal(pressed({ type: 'click', isTrusted: true }), true);
  assert.equal(NOT_PRESSED.ok, false);
  const run = read('home/next-up-run.ts');
  const marks = run.slice(run.indexOf('export async function markDraftsNextUp('));

  assert.match(marks.slice(0, 300), /\{\n\s+if \(!pressed\(press\)\) \{\n\s+return NOT_PRESSED;\n\s+\}/);
  assert.ok(run.indexOf("case 'request-reviewers'") > run.indexOf('export async function decideNextUp('), 'requesting reviewers is decideNextUp\'s, behind its press check');
  const widget = read('components/home/widgets/NextUpWidget.vue');

  for (const call of widget.match(/(startNextUp|decideNextUp|markNextUp|unsnoozeNextUp|markDraftsNextUp|undoDoneNextUp)\([^)]*\)/g) || []) {
    assert.match(call, /pressNow\(\)|, press[,)]/, call);
  }
  // The card's state, its content and its body only read: no runner, no write.
  const states = widget.slice(widget.indexOf('    cardStates() {'), widget.indexOf('    /** A new agent asking, said once'));

  assert.doesNotMatch(states, /NextUp\(|fetch\(|devApi/);
  assert.doesNotMatch(read('components/home/next-up/NextUpCardBody.vue'), /import [^;]*(reviews|next-up-run|github|api)['"]/);
  // The order hold's timer only draws: it reaches no runner.
  assert.match(widget, /this\.orderTimer = setTimeout\(\(\) => \{\n\s+this\.orderWaited = true;\n\s+\}, ORDER_HOLD_MS\);/);
});

test('a stuck agent\'s primary is the fix for its cause, run on the card\'s press, ending in an outcome row with no Undo', () => {
  const stuck = (data, workspace = 'lte-issue-1') => nextUpRowActions({ task: 'agent-stuck', workspace, data }).primary;

  assert.deepEqual(stuck({ event: 'StopFailure' }), { id: 'fix-stuck', label: 'Restart the agent', fix: 'restart' });
  assert.equal(stuck({ notification: 'Please sign in again' }).label, 'Sign in');
  assert.equal(stuck({}).label, 'Go to the workspace terminal', 'the one way out of My Work says so');
  assert.equal(stuck({}, '').label, 'Open the terminal', 'a drawer conversation\'s terminal opens in place');
  // agentItems carries what tells a crash from a sign-in wall.
  const [item] = agentItems([{ id: 'c', workspace: 'lte-issue-2', state: 'gone', event: 'StopFailure', changedAt: new Date().toISOString() }], { statuses: { 'lte-issue-2': { stage: 'code' } } });

  assert.deepEqual([item.task, item.data.event, item.data.state], ['agent-stuck', 'StopFailure', 'gone']);
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const fix = widget.slice(widget.indexOf('    async fixStuck(item, primary) {'), widget.indexOf('    // ── end: resolve in the card ──'));

  assert.match(fix, /await fixStuckNextUp\(primary\.fix, item, pressNow\(\)\)/);
  assert.match(fix, /this\.settle\(item, `✓ \$\{ done\.message \|\| \{ 'sign-in': 'Signed in', restart: 'Restarted', terminal: 'Opened' \}\[primary\.fix\] \|\| 'Done' \}`\);/);
  assert.match(fix, /if \(done\.navigate\) \{\n\s+this\.\$router\.push\(done\.navigate\);/);
});

test('a stuck agent\'s card says the cause in words and shows its error line as code, never the title twice', () => {
  const item = { task: 'agent-stuck', title: 'Fix the AKS import', data: { event: 'StopFailure', said: 'API Error: 500 internal\nmore' } };

  assert.equal(prepLineOf(item).text, 'It stopped on an error.');
  assert.equal(prepLineOf({ ...item, data: { notification: 'usage quota reached' } }).text, 'It hit its usage limit.');
  assert.deepEqual(cardContent(item), { error: 'API Error: 500 internal' });
  assert.equal(cardContent({ ...item, title: 'API Error: 500 internal' }), null, 'the title already is the error line');
  assert.match(read('components/home/next-up/NextUpCardBody.vue'), /v-if="content\.error"\n\s+mono\n\s+:lines="1"/);
});
