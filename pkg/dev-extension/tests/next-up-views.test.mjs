// Next up's decision-source views (components/home/next-up): the pure halves, and the guarantees the
// components make that a test can read off their source - reads only on mount, a staged picker that
// asks nothing until Request is confirmed, and a pane screen that is never pressed in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  errorLineAt, screenRows, stageStrip, namesList, askedSentence, reviewerChoices, poolRows, recommendedStep, linkedPrs, MAX_REVIEWERS,
} from '../components/home/next-up/next-up-views.mjs';
import { TRIAGE_ACTIONS } from '../jira-steps.mjs';

const read = (file) => fs.readFileSync(new URL(`../components/home/next-up/${ file }`, import.meta.url), 'utf8');

test('a stuck pane opens at the line that names the problem, else its last line', () => {
  assert.equal(errorLineAt(['$ claude', 'Working…', 'API Error: 529 overloaded', '', '> ']), 2);
  assert.equal(errorLineAt(['Please sign in again', 'press Enter']), 0);
  assert.equal(errorLineAt(['one', 'two', '', '  ']), 1);
  assert.equal(errorLineAt([]), -1);
  const { at, rows } = screenRows('a\nQuota exceeded for today\nb\n\n');

  assert.equal(at, 1);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.marked), [false, true, false]);
  assert.deepEqual(screenRows('   ').rows, []);
});

test('the stage strip says the stage and what is next, and the label only when it says more', () => {
  assert.deepEqual(stageStrip({ stage: 'code', label: '' }), { stage: 'Code', next: 'create the PR when the work is done', note: '' });
  assert.deepEqual(stageStrip({ stage: 'feedback', label: '3 threads to answer' }), { stage: 'Feedback', next: 'address the feedback', note: '3 threads to answer' });
  assert.equal(stageStrip({ stage: 'findings', stageLabel: 'Your pass', label: 'your pass' }).note, '');
  assert.equal(stageStrip(null), null);
  assert.equal(stageStrip({ stage: '' }), null);
});

test('names are listed as a sentence', () => {
  assert.equal(namesList([]), '');
  assert.equal(namesList(['a']), '@a');
  assert.equal(namesList(['a', 'b']), '@a and @b');
  assert.equal(namesList(['a', 'b', 'c']), '@a, @b and @c');
  assert.equal(askedSentence(['a', 'b'], 12), 'Asked @a and @b to review #12');
});

test('reviewer choices: who knows the change first, each once, never the author, a bot or anyone asked', () => {
  const detail = {
    meta:           { author: 'writer', approvedBy: ['happy'] },
    reviewComments: [{ author: 'linecomment' }, { author: 'dependabot[bot]' }],
    discussion:     [{ author: 'writer' }, { author: 'talker' }, { author: 'linecomment' }],
    reviews:        [{ author: 'happy' }, { author: 'reviewedbefore' }],
  };
  const mine = [{ number: 12, reviewers: ['self'] }, { number: 30, reviewers: ['otherpr', 'Talker'] }];
  const { choices, asked, approved, room } = reviewerChoices({
    detail, mine, number: 12, frequent: [{ who: 'often', count: 4 }, { who: 'otherpr', count: 2 }], pool: ['zed', 'already', 'alpha', 'writer'], asked: ['already'], me: 'me',
  });

  assert.deepEqual(choices.map((c) => c.who), ['linecomment', 'talker', 'reviewedbefore', 'otherpr', 'often', 'alpha', 'zed']);
  assert.deepEqual(choices.map((c) => c.why).slice(0, 5), ['already commented on the diff', 'already commented on it', 'has reviewed it before', 'you asked them on #30', 'asked on 4 PRs']);
  assert.ok(choices.slice(0, 5).every((c) => c.recommended) && choices.slice(5).every((c) => !c.recommended));
  assert.deepEqual(asked, ['already']);
  assert.deepEqual(approved, ['happy']);
  assert.equal(room, MAX_REVIEWERS - 1);
});

test('the pool is one repository\'s, in the queue\'s order', () => {
  const rows = [{ number: 3, repo: 'rancher/dashboard' }, { number: 2, repo: 'other/repo' }, { number: 1 }, { title: 'no number' }];

  assert.deepEqual(poolRows(rows, 'Rancher/Dashboard').map((r) => r.number), [3, 1]);
  assert.deepEqual(poolRows(null, 'x'), []);
});

test('a Jira bug\'s step comes from its status, and a recommendation counts only while pending', () => {
  const pending = { recommendation: { action: 'review', toStatus: 'In Triage', reason: 'It is ours', comment: 'Thanks', appliedAt: null, dismissedAt: null } };
  const step = recommendedStep({ status: 'New' }, pending, TRIAGE_ACTIONS);

  assert.equal(step.id, 'review');
  assert.equal(step.label, 'Review');
  assert.equal(step.pending, true);
  assert.equal(step.toStatus, 'In Triage');
  assert.equal(recommendedStep({ status: 'In Triage' }, null, TRIAGE_ACTIONS).label, 'Reproduce');
  assert.equal(recommendedStep({ status: 'To Test' }, null, TRIAGE_ACTIONS).label, '');
  const applied = recommendedStep({ status: 'New' }, { recommendation: { ...pending.recommendation, appliedAt: '2026-11-27' } }, TRIAGE_ACTIONS);

  assert.equal(applied.pending, false);
  assert.equal(applied.reason, '');
});

test('an issue\'s linked PRs are the person\'s own that close it, in its repository', () => {
  const mine = [{ number: 5, repo: 'rancher/dashboard', issue: { number: 100 } }, { number: 6, repo: 'other/repo', issue: { number: 100 } }, { number: 7, repo: 'rancher/dashboard', issue: null }];

  assert.deepEqual(linkedPrs(mine, 'rancher/dashboard', 100).map((p) => p.number), [5]);
});

test('the views only read on mount; writes sit behind a press and a confirmation', () => {
  const picker = read('ReviewerPicker.vue');
  const toggle = picker.slice(picker.indexOf('toggle(who, on)'), picker.indexOf('async request()'));

  // A tick stages a name: no request, no gate, no question.
  assert.doesNotMatch(toggle, /requestReviewers|requireSetup|askQuestion/);
  // Request gates, then asks naming them, and only then requests, once per login.
  const request = picker.slice(picker.indexOf('async request()'));

  assert.ok(request.indexOf('requireSetup') < request.indexOf('askQuestion'));
  assert.ok(request.indexOf('askQuestion') < request.indexOf('requestReviewers'));
  assert.match(request, /for \(const login of logins\)[\s\S]*requestReviewers\(this\.repo, this\.number, \[login\]\)/);
  assert.match(picker, /\$emit\('done', askedSentence\(asked, this\.number\)\)/);

  // The screen is read, never typed into.
  const screen = read('ScreenView.vue');

  assert.match(screen, /readConversationPlace\(this\.session, 'screen'\)/);
  assert.doesNotMatch(screen, /pressConversationKeys|typeIntoConversation|\/keys|\/type/);

  // A Jira write is the triage form's own apply, after a confirmation naming the bug.
  const jira = read('JiraBugView.vue');
  const apply = jira.slice(jira.indexOf('async apply()'));

  assert.ok(apply.indexOf('askQuestion') < apply.indexOf('this.$refs.triage.apply'));
  assert.doesNotMatch(jira.slice(0, jira.indexOf('async apply()')), /jiraApply|dismissJiraRecommendation/);

  // None of them navigates: starts are handed to the host.
  for (const file of ['IssueView.vue', 'JiraBugView.vue', 'ScreenView.vue', 'StageStrip.vue', 'ReviewerPicker.vue', 'PoolView.vue']) {
    assert.doesNotMatch(read(file), /\$router|router\.push|window\.location/, file);
  }
  assert.match(read('PoolView.vue'), /\$emit\('start', \{ repo: issue\.repo \|\| this\.repo, number: issue\.number \}\)/);
  // The bug's step is started by the sheet's footer, as the card's button starts it (decision-sources.md
  // §2.15): the view itself starts nothing.
  assert.doesNotMatch(jira, /\$emit\('start'/);
});
