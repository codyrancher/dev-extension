// Onboarding P4, First steps (first-steps.mjs): when the list starts, what each row says and offers, the one primary,
// where Hide first steps lives, what a page writes when it sees a step happen, and the paste refusals.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_STEPS_PREF, FIRST_STEPS_COPY, firstStepsRecord, firstStepsShouldStart, firstStepsStartOps, firstStepsMarkOps,
  firstStepsView, firstStepsObserved, firstStepsFlight, firstStepsRefusal, firstStepsParse, firstStepsChecking,
} from '../first-steps.mjs';
import { PREFS_PATCH_FIELDS, prefsPatchCheck, prefsPatchApply } from '../prefs-patch.mjs';
import { prefsFromStored } from '../prefs-of.mjs';

const SINCE = '2026-11-29T10:00:00.000Z';
const NOW = Date.parse('2026-11-29T10:20:00.000Z');
const record = (extra = {}) => ({ since: SINCE, ...extra });
const ISSUE = {
  repo: 'octocat/reading-list', number: 1, title: 'The last book never appears in the list', url: 'https://github.com/octocat/reading-list/issues/1',
};
const PR = {
  repo: 'octocat/reading-list', number: 3, title: 'Add search by title or author', url: 'https://github.com/octocat/reading-list/pull/3',
};

test('the record is one map in the person\'s preferences, written and read through the same paths', () => {
  assert.equal(PREFS_PATCH_FIELDS[FIRST_STEPS_PREF], 'map');
  const start = firstStepsStartOps(new Date(SINCE));

  assert.equal(prefsPatchCheck(start), '');
  let prefs = prefsPatchApply({}, start);

  assert.deepEqual(firstStepsRecord(prefs), { since: SINCE });
  const mark = firstStepsMarkOps('ask', SINCE);

  assert.equal(prefsPatchCheck(mark), '');
  prefs = prefsPatchApply(prefs, mark);
  assert.deepEqual(prefsFromStored(prefs).firstSteps, { since: SINCE, ask: SINCE }, 'read back as stored');
  assert.equal('firstSteps' in prefsFromStored({ firstSteps: 'x' }), false, 'a wrong shape reads as none');
  assert.equal(firstStepsRecord({ firstSteps: {} }), null, 'no since, no list');
});

test('G-8: the list starts only for a person with no workspace and no record', () => {
  assert.equal(firstStepsShouldStart({}, []), true);
  assert.equal(firstStepsShouldStart({}, [{ name: 'lte-issue-1' }]), false, 'any workspace: never');
  assert.equal(firstStepsShouldStart({}, null), false, 'workspaces unread: never');
  assert.equal(firstStepsShouldStart({ firstSteps: { since: SINCE, hidden: SINCE } }, []), false, 'a record already there');
  assert.equal(firstStepsView({ record: null }), null, 'no record (the owner, anyone who predates the release): absent');
  assert.equal(firstStepsView({ record: record({ hidden: SINCE }) }), null, 'hidden: absent');
});

test('three rows in order, the seeded faces name the items, and exactly one primary', () => {
  const view = firstStepsView({ record: record(), offers: { issue: ISSUE, review: PR }, defaultRepo: 'octocat/reading-list' });

  assert.deepEqual(view.rows.map((r) => r.title), ['Fix your first issue', 'Review your first pull request', 'Ask your agent']);
  assert.equal(view.count, '0 of 3 done');
  assert.equal(view.rows[0].face.label, 'Start fix on #1');
  assert.deepEqual(view.rows[0].item, { ...ISSUE });
  assert.equal(view.rows[1].face.label, 'Start the review of #3');
  assert.equal(view.rows[2].face.label, 'Open the agent');
  assert.deepEqual(view.rows.map((r) => r.face.variant), ['primary', 'secondary', 'secondary']);
  assert.deepEqual(view.rows[0].caret.map((c) => c.label), ['Paste an issue link', 'Browse open issues in octocat/reading-list']);
  assert.deepEqual(view.rows[2].caret.map((c) => c.label), ['Hide first steps'], 'Hide is the last row\'s caret');
  for (const row of view.rows) {
    assert.equal(row.words, 'Not started');
    assert.ok(row.sentence, 'a sentence while not started');
  }
});

test('with nothing assigned each row offers its paste action', () => {
  const view = firstStepsView({ record: record(), offers: {}, defaultRepo: 'octocat/reading-list' });

  assert.equal(view.rows[0].face.label, 'Paste an issue link');
  assert.deepEqual(view.rows[0].caret.map((c) => c.id), ['browse']);
  assert.equal(view.rows[1].face.label, 'Paste a pull request link');
  assert.deepEqual(view.rows[1].caret, []);
});

const ws = (name, kind, extra = {}) => ({
  name, repo: 'octocat/reading-list', identity: { kind, ...(kind === 'fix' ? { issue: 1 } : { pr: 3 }) }, createdAt: '2026-11-29T10:05:00.000Z', state: 'running', title: '', ...extra,
});

test('in flight: each state says where things are, and the face moves to the next thing to do', () => {
  const at = (status, wsExtra = {}) => firstStepsView({
    record: record(), offers: { issue: ISSUE, review: PR }, workspaces: [ws('lte-issue-1', 'fix', wsExtra)], statuses: status ? { 'lte-issue-1': status } : {}, now: NOW,
  }).rows[0];

  assert.equal(at(null, { state: 'creating' }).words, 'Setting up the workspace · about 3 minutes', 'the measured estimate the setup stage shows too');
  assert.equal(at(null, { state: 'creating' }).face.label, 'Open');
  assert.equal(at({ kind: 'fix', stage: 'assess', agent: 'working' }).words, 'Your agent is working · started 15 min ago');
  const asked = at({ kind: 'fix', stage: 'code', agent: 'input' });

  assert.equal(asked.words, 'Your agent has a question');
  assert.deepEqual([asked.face.label, asked.face.pulse], ['Reply', true]);
  const ready = at({ kind: 'fix', stage: 'code', agent: 'finished' });

  assert.equal(ready.words, 'The fix is ready for you');
  assert.deepEqual([ready.face.label, ready.face.pulse], ['Review the change', true]);
  assert.equal(at({ kind: 'fix', stage: 'assess', agent: 'idle' }).words, 'Agent stopped');
  assert.equal(at(null, { state: 'failed' }).words, 'Setup stopped');
  assert.equal(ready.sentence, '', 'the not-started sentence is dropped once started');
});

test('the primary goes first to a row waiting on the person', () => {
  const view = firstStepsView({
    record: record(), offers: { issue: ISSUE, review: PR }, workspaces: [ws('lte-pr-3', 'review')], statuses: { 'lte-pr-3': { kind: 'review', stage: 'findings', agent: 'finished' } }, findings: 4,
  });

  assert.equal(view.rows[1].words, '4 findings are ready for you');
  assert.equal(view.rows[1].face.label, 'Review 4 findings', 'Next up\'s words for the same press');
  assert.deepEqual(view.rows.map((r) => r.face.variant), ['secondary', 'primary', 'secondary']);
  assert.equal(firstStepsView({
    record: record(), workspaces: [ws('lte-pr-3', 'review')], statuses: { 'lte-pr-3': { kind: 'review', stage: 'findings', agent: 'finished' } }, findings: 0,
  }).rows[1].words, 'Your agent found nothing to raise');
  assert.equal(firstStepsView({
    record: record(), workspaces: [ws('lte-pr-3', 'review')], statuses: { 'lte-pr-3': { kind: 'review', stage: 'findings', agent: 'finished' } }, findings: 4, seen: { review: true },
  }).rows[1].face.pulse, false, 'opened this visit: it stops pulsing');
});

test('a workspace made before the list began is not followed', () => {
  const view = firstStepsView({
    record: record(), offers: { issue: ISSUE }, workspaces: [ws('lte-issue-9', 'fix', { createdAt: '2026-11-01T00:00:00Z' })], statuses: { 'lte-issue-9': { kind: 'fix', stage: 'code', agent: 'finished' } },
  });

  assert.equal(view.rows[0].state, 'todo');
});

test('done rows say so, link the number, and have no button; Hide moves to the last row with one', () => {
  const view = firstStepsView({ record: record({ fix: { repo: 'octocat/reading-list', number: 1, pr: 4, at: SINCE }, ask: SINCE }), offers: { review: PR } });

  assert.equal(view.rows[0].words, 'Done · Draft pull request #4');
  assert.deepEqual(view.rows[0].done, { label: '#4', url: 'https://github.com/octocat/reading-list/pull/4' });
  assert.equal(view.rows[0].face, null);
  assert.equal(view.rows[2].words, 'Done · You asked the agent');
  assert.equal(view.count, '2 of 3 done');
  assert.deepEqual(view.rows[1].caret.map((c) => c.id), ['paste', 'hide-divider', 'hide'], 'the review row is now the last with a button');
  assert.equal(view.rows[1].caret[2].divider, undefined, 'Hide is a row of its own, drawn with its label');
  assert.equal(view.rows[1].face.variant, 'primary');
});

test('all three done: the closing line for that visit, then nothing', () => {
  const all = record({ fix: { repo: 'a/b', number: 1, pr: 4 }, review: { repo: 'a/b', number: 3 }, ask: SINCE });

  assert.deepEqual(firstStepsView({ record: all }), { closing: true, text: FIRST_STEPS_COPY.closing });
  assert.equal(firstStepsView({ record: { ...all, closed: SINCE } }), null, 'the next load');
  assert.equal(firstStepsView({ record: { ...all, closed: SINCE }, closedHere: true }).closing, true, 'the visit in which it closed');
});

test('what a page writes when it sees the thing happen, once', () => {
  const workspaces = [ws('lte-issue-1', 'fix'), ws('lte-pr-3', 'review')];
  const ops = firstStepsObserved(record(), {
    workspaces, statuses: { 'lte-issue-1': { kind: 'fix', stage: 'draft', pr: 4, committed: true }, 'lte-pr-3': { kind: 'review', stage: 'submitted', pr: 3, reviewed: true } }, now: new Date(NOW),
  });

  assert.deepEqual(ops.map((o) => o.path), ['firstSteps.fix', 'firstSteps.review']);
  assert.deepEqual(ops[0].value, {
    repo: 'octocat/reading-list', number: 1, pr: 4, at: new Date(NOW).toISOString(),
  });
  assert.equal(prefsPatchCheck(ops), '');
  assert.deepEqual(firstStepsObserved(record({ fix: {}, review: {} }), { workspaces, statuses: {} }), [], 'already marked');
  assert.deepEqual(firstStepsObserved(record(), { workspaces, statuses: { 'lte-issue-1': { kind: 'fix', stage: 'code', pr: 0 } } }), [], 'no pull request yet');
  // The fresh-install test, W1: a pull request that was open before the workspace, and no commit made in it, is not a fix.
  assert.deepEqual(firstStepsObserved(record(), { workspaces, statuses: { 'lte-issue-1': { kind: 'fix', stage: 'draft', pr: 19953, committed: false } } }), [], 'the agent made no commit');
  assert.deepEqual(firstStepsObserved(record(), { workspaces, statuses: { 'lte-issue-1': { kind: 'fix', stage: 'draft', pr: 19953 } } }), [], 'a dev-api that does not say');
  assert.deepEqual(firstStepsObserved(null, { workspaces }), [], 'no record, nothing written');
});

test('flight states of a review', () => {
  const found = (status, state = 'running') => ({ workspace: ws('lte-pr-3', 'review', { state }), status });

  assert.equal(firstStepsFlight('review', null), '');
  assert.equal(firstStepsFlight('review', found(null, 'creating')), 'setup');
  assert.equal(firstStepsFlight('review', found({ stage: 'agent', agent: 'working' })), 'working');
  assert.equal(firstStepsFlight('review', found({ stage: 'findings', agent: 'finished' })), 'ready');
});

test('paste refusals: a different sentence for each cause, and none for a good link', () => {
  const issue = 'https://github.com/octocat/reading-list/issues/2';
  const pr = 'https://github.com/octocat/reading-list/pull/3';
  const sentences = [
    firstStepsRefusal('issue', ''),
    firstStepsRefusal('issue', 'not a link'),
    firstStepsRefusal('issue', pr, { answer: { state: 'open', pull_request: {} } }),
    firstStepsRefusal('issue', issue, { answer: { state: 'closed' } }),
    firstStepsRefusal('issue', 'https://github.com/someone/private-notes/issues/1', { failure: { status: 404 } }),
    firstStepsRefusal('issue', issue, { failure: { network: true } }),
  ];

  assert.equal(new Set(sentences).size, sentences.length, sentences.join('\n'));
  assert.equal(sentences[0], 'Paste the link first.');
  assert.equal(sentences[3], '#2 in octocat/reading-list is closed. Paste an open issue.');
  assert.equal(sentences[4], 'Your GitHub token cannot read someone/private-notes, or it does not exist.');
  assert.equal(firstStepsRefusal('issue', issue, { answer: { state: 'open' } }), '');
  assert.equal(firstStepsRefusal('pr', pr, { answer: { state: 'open', pull_request: {} } }), '');
  assert.equal(firstStepsRefusal('pr', issue, { answer: { state: 'open' } }), 'That is an issue, not a pull request. To fix it, paste it under “Fix your first issue”.');
  assert.equal(firstStepsRefusal('pr', pr, { answer: { state: 'closed', pull_request: { merged_at: SINCE } } }), '#3 in octocat/reading-list is already merged.');
  assert.equal(firstStepsRefusal('pr', 'https://example.com/x'), 'That is not a GitHub pull request link. One looks like https://github.com/owner/repo/pull/123.');
  assert.deepEqual(firstStepsParse(pr), { kind: 'pr', repo: 'octocat/reading-list', number: 3 });
  assert.equal(firstStepsChecking(issue), 'Checking #2 in octocat/reading-list…');
});

test('no sentence on the list is an error or names a setting', () => {
  const words = JSON.stringify(FIRST_STEPS_COPY);

  assert.doesNotMatch(words, /Settings|Couldn't|error|failed|missing|kubectl|ConfigMap|lte-/i);
});

test('R19: a repository under the person\'s own login is pushed to a branch of it, with no fork named or made', async () => {
  const { connectionAuthorSentence, connectionAuthorWhy, connectionOwnRepo } = await import('../connections.mjs');
  const own = connectionAuthorSentence({
    name: 'Mona Lisa', email: 'mona@example.com', login: 'octocat', repo: 'OctoCat/reading-list',
  });

  assert.equal(connectionOwnRepo('octocat', 'OctoCat/reading-list'), true, 'case does not matter');
  assert.equal(`${ own.lead }${ own.who }${ own.mid }${ own.fork }${ own.tail }`, 'Commits from your workspaces will be authored as Mona Lisa <mona@example.com> and pushed to a branch of OctoCat/reading-list.');
  assert.equal(own.noFork, '');
  assert.equal(connectionAuthorWhy(true), 'The name and email on your commits, and the branch your fix is pushed to.');
  const fork = connectionAuthorSentence({
    name: 'Mona Lisa', email: 'mona@example.com', login: 'octocat', repo: 'example-org/app',
  });

  assert.equal(fork.mid, ' and pushed to your fork ');
  assert.equal(fork.fork, 'octocat/app');
  assert.match(connectionAuthorWhy(false), /your fork/);
});

test('R10, R11, R14, R24: the words My Work says about itself', async () => {
  const {
    emptySentence, widgetDescription, customizePrompts, workspaceItemName, FIRST_RUN_EMPTY,
  } = await import('../first-run-copy.mjs');

  for (const [key, text] of Object.entries(FIRST_RUN_EMPTY)) {
    assert.doesNotMatch(text, /Settings|Couldn't|failed|error|missing/i, key);
  }
  assert.match(emptySentence({ type: 'next-up' }), /Nothing is waiting on you right now\.$/, 'the explanation first, the fact last');
  assert.equal(emptySentence({ type: 'pr-list', config: { source: 'mine' } }), 'Pull requests you opened appear here with their checks. A fix made in Workbench lands here as a draft.');
  assert.equal(emptySentence({ type: 'jira' }), '', 'a widget not drawn on day one keeps its own');
  assert.ok(widgetDescription({ type: 'workspaces' }));
  const widgets = [
    { type: 'setup', title: 'Get set up' }, { type: 'next-up', title: 'Next up' }, { type: 'pr-list', title: 'PRs assigned to me', config: { source: 'review' } },
    { type: 'pr-list', title: 'My pull requests', config: { source: 'mine' } }, { type: 'issue-list', title: 'Assigned to me' }, { type: 'workspaces', title: 'Recent workspaces' },
  ];

  assert.deepEqual(customizePrompts(widgets), [
    'On My Work, move My pull requests above Next up', 'On My Work, show 10 rows in PRs assigned to me', 'On My Work, hide Recent workspaces',
  ]);
  assert.equal(workspaceItemName({ name: 'lte-issue-1', identity: { kind: 'fix', issue: 1 }, title: 'The last book never appears in the list' }), 'Fix #1 · The last book never appears in the list');
  assert.equal(workspaceItemName({ name: 'lte-pr-3', identity: { kind: 'review', pr: 3 } }), 'Review #3');
  // V54: a workspace of nobody's item is called what the Workspaces page calls it.
  assert.equal(workspaceItemName({ name: 'lte-render-test', identity: null }), 'render-test');
  assert.equal(workspaceItemName({ name: 'notes', title: 'Keep the footer' }), 'Keep the footer');
  // R12: a card whose press makes a workspace says so, now on every card from what its face does (next-up.mjs
  // faceDoes, held for every task in fresh-install-lap1.test.mjs).
  const { faceDoes } = await import('../next-up.mjs');

  assert.equal(faceDoes({ task: 'issue-not-started', key: 'k', number: 1, repo: 'o/r' }), 'makes a workspace and starts your agent on it');
});

test('every preview state draws, and none of them is a record anybody has', async () => {
  const { FIRST_STEPS_PREVIEWS, firstStepsPreview } = await import('../first-steps.mjs');
  const states = {};

  for (const id of FIRST_STEPS_PREVIEWS) {
    const view = firstStepsView(firstStepsPreview(id, NOW));

    assert.ok(view, id);
    states[id] = view.closing ? 'closing' : view.rows.map((r) => r.state).join(',');
  }
  assert.deepEqual(states, {
    fresh: 'todo,todo,todo', 'fresh-empty': 'todo,todo,todo', 'setting-up': 'setup,todo,todo', working: 'working,working,todo', question: 'question,todo,todo', ready: 'ready,todo,todo', findings: 'todo,ready,todo', failed: 'failed,todo,todo', 'two-done': 'done,todo,done', closed: 'closing',
  });
  assert.equal(firstStepsPreview('nope'), null);
});

test('9: the setup stage lists its steps, marks the current one, shows the measured estimate, and says when a step is slow', async () => {
  const {
    setupStageView, setupStageEstimate, setupStageUsual, SETUP_STAGE_USUAL,
  } = await import('../setup-stage.mjs');
  const t0 = Date.parse('2026-11-29T10:00:00.000Z');
  const iso = (s) => new Date(t0 + s * 1000).toISOString();
  const record = {
    repo: 'octocat/reading-list', step: 'pod', state: 'working', requestedAt: iso(0), done: { bundle: iso(1), namespace: iso(3) },
  };
  const view = setupStageView(record, { now: t0 + 13_000 });

  assert.equal(view.heading, 'Setting up the workspace');
  assert.equal(view.line, 'About 3 minutes. You can close this. Next up shows it when your agent needs you or when the fix is ready.');
  assert.deepEqual(view.rows.map((r) => `${ r.state }:${ r.label }:${ r.time }`), [
    'ok:Make the workspace:3 s', 'running:Check out octocat/reading-list and install its dependencies:10 s', 'idle:Prepare the agent:', 'idle:Start the agent:',
  ]);
  assert.equal(view.retry, false, 'no button while healthy');
  const total = Object.values(SETUP_STAGE_USUAL).reduce((a, b) => a + b, 0);

  // The measurement it ships: a first checkout of rancher/dashboard on a fresh node, 177 s from request to the agent's
  // first message (the fresh-install test, W4); the estimate is within 25% of it, and no Retry is offered at 44 s.
  assert.ok(Math.abs(total - 177) / 177 <= 0.25, `${ total } s against 177 s measured`);
  assert.equal(setupStageView(record, { now: t0 + 44_000 }).retry, false, 'a normal checkout at 44 s is not slow');
  assert.equal(setupStageView(record, { now: t0 + 170_000 }).rows[1].state, 'running', 'nor at 2 min 50 s');
  assert.equal(setupStageEstimate(38), 'About 40 seconds');
  assert.equal(setupStageEstimate(70), 'About 1 minute');
  assert.equal(setupStageEstimate(150), 'About 3 minutes');
  const slow = setupStageView(record, { now: t0 + 3_000 + 2 * SETUP_STAGE_USUAL.checkout * 1000 + 5_000 });

  assert.match(slow.rows[1].time, /^Taking longer than usual · \d+ min( \d+ s)?$/);
  assert.equal(slow.rows[1].state, 'warn');
  assert.match(slow.line, /^This is taking longer than usual\. You can close this\./);
  assert.equal(slow.retry, true);
  // dev-api's sentence for a person is the problem's fix, in words; its raw `error` is for logs (10011's surprise 5).
  const failed = setupStageView({
    ...record, state: 'failed', error: 'ImagePullBackOff', said: 'The workspace image could not be pulled.', finishedAt: iso(20),
  }, { now: t0 + 9 * 3600_000 });

  assert.equal(failed.problem.sentence, 'Workbench could not check out octocat/reading-list and install its dependencies.');
  assert.equal(failed.problem.fix, 'The workspace image could not be pulled.');
  assert.equal(failed.rows[1].time, '17 s', 'a failed setup freezes its clock at finishedAt instead of ticking up for hours');
  assert.equal(failed.elapsed, 20);
  assert.equal(setupStageView({ ...record, state: 'done' }), null);
  assert.match(setupStageView(record, { kind: 'review', now: t0 }).line, /when the findings are ready\.$/);
  // This Rancher's own history wins once it has finished setups of the same repository.
  const history = [1, 2, 3].map((n) => ({
    repo: 'octocat/reading-list', state: 'done', requestedAt: iso(0), finishedAt: iso(100 + n), done: {
      bundle: iso(2), namespace: iso(4), pod: iso(80), prepare: iso(95), conversation: iso(98), delivered: iso(100 + n),
    },
  }));

  assert.equal(setupStageUsual(history, 'octocat/reading-list').total, 102);
  assert.equal(setupStageView(record, { history, now: t0 }).estimate, 'About 2 minutes');
});

test('19: every way to post says what GitHub records; on the person\'s own PR only comments; zero findings is an outcome', async () => {
  const { postEffect, postEffectLine } = await import('../review-post.mjs');
  const fs = await import('node:fs');
  const read = (f) => fs.readFileSync(new URL(`../${ f }`, import.meta.url), 'utf8');

  assert.equal(postEffect('requestChanges', 3), 'Requests changes on GitHub with 3 comments');
  assert.equal(postEffect('shipWithComments', 1), 'Approves on GitHub with 1 comment');
  assert.equal(postEffect('postComments', 2), 'Comments on GitHub with 2 comments, without a verdict');
  assert.equal(postEffect('ship', 4), 'Approves on GitHub. Your 4 findings are not posted');
  assert.equal(postEffect('ship', 0), 'Approves on GitHub');
  assert.equal(postEffectLine('requestChanges', 3, 12), 'Requests changes on #12 on GitHub with 3 comments.');
  // The pull request view's caret, where the findings go out since their sheet went (2026-12-06): each way to post with
  // its second line, and on the person's own pull request only comments.
  const { prFace, prMenu } = await import('../components/pr/pr-view.mjs');
  const waysToPost = (own) => {
    const state = {
      own, hosted: true, viewer: 'me', reviewers: [], filed: true, findings: { all: 3, good: 3, ready: true }, meta: { author: own ? 'me' : 'dev', state: 'OPEN', url: 'u', ci: {} },
    };

    return [prFace(state), ...prMenu(state)].filter((r) => /^post/.test(r.id)).map((r) => r.description);
  };

  assert.deepEqual(waysToPost(true), [postEffect('postComments', 3)], 'own: comments only');
  assert.deepEqual(waysToPost(false), ['requestChanges', 'shipWithComments', 'postComments'].map((verdict) => postEffect(verdict, 3)), 'each option\'s second line');
  const findings = read('components/review/FindingsSection.vue');

  assert.match(findings, /message: {6}`\$\{ postEffectLine\(verdict, n, this\.prNumber\) \} There's no unposting\. \$\{ REVIEW_NOTE_LINE \}`/, 'the confirmation says it too, then where the box\'s words go');
  assert.match(read('components/WorkspaceRail.vue'), /description: verdictEffect\(a\.run, this\.findingCount\)/, 'the Actions row\'s verdicts too');
  assert.match(read('components/ui/SMenu.vue'), /class="s-menu__item-description"/);
  assert.match(read('ui/base/UiActionSheet.vue'), /class="ui-action-sheet__description"/);
  assert.match(read('stage-actions.ts'), /Your agent found nothing to raise, or every finding was set aside\. Read the change yourself, then post\./);
});

test('Next up: a deleted workspace\'s conversations make no cards, and no line names a workspace object', async () => {
  const { agentItems, workspaceItems, factsOf } = await import('../next-up.mjs');
  const gone = {
    id: 'p-lte-issue-1_issue-1-fix-1', workspace: 'lte-issue-1', state: 'gone', changedAt: '2026-11-29T03:22:21.337Z',
  };
  const statuses = { 'lte-issue-1': { kind: 'fix', stage: 'code', title: 'The last book never appears in the list' } };
  const row = {
    name: 'lte-issue-1', repo: 'octocat/reading-list', identity: { kind: 'fix', issue: 1 }, title: 'The last book never appears in the list',
  };

  assert.equal(agentItems([gone], { statuses, workspaces: [], workspacesLoaded: true }).length, 0, 'deleted: no "Errored or stuck" card');
  assert.equal(agentItems([gone], { statuses, workspaces: [], workspacesLoaded: false }).length, 1, 'the list not read yet: nothing is dropped on a guess');
  assert.equal(agentItems([gone], { statuses, workspaces: [{ ...row, app: '', state: 'stopped' }], workspacesLoaded: true }).length, 0, 'deleted with its tree kept ("on disk; nothing running"): no card either');
  const [stuck] = agentItems([gone], { statuses, workspaces: [row], workspacesLoaded: true });

  assert.equal(stuck.task, 'agent-stuck');
  assert.equal(stuck.where, 'in Fix #1 · The last book never appears in the list');
  assert.doesNotMatch(JSON.stringify({ where: stuck.where, place: stuck.place, facts: factsOf(stuck) }), /lte-/);
  const [item] = workspaceItems({
    statuses: { 'lte-issue-1': { ...statuses['lte-issue-1'], agent: 'idle', stage: 'assess' } }, workspaces: [row], conversations: [],
  });

  assert.doesNotMatch(`${ item.where } ${ factsOf(item) }`, /lte-/);
});

test('no row, menu or Next up line says "[object Object]"', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { rowActions } = await import('../row-actions.mjs');
  const { nextUpRowActions, factsOf, TASKS } = await import('../next-up.mjs');
  const root = new URL('..', import.meta.url).pathname;

  // A prop named `state` is shadowed in script by the shell's fetch mixin (`data() { state: { pending, ... } }`), so a
  // component with one reads it as `this.$props.state` (templates are compiled to the prop and are safe).
  const vue = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && !['node_modules', 'tests', 'dist-pkg'].includes(e.name) && !e.name.startsWith('.')) {
        walk(path.join(dir, e.name));
      } else if (e.name.endsWith('.vue')) {
        vue.push(path.join(dir, e.name));
      }
    }
  };

  walk(root);
  for (const file of vue) {
    const text = fs.readFileSync(file, 'utf8');
    const script = text.slice(0, text.indexOf('<template>') > 0 ? text.indexOf('<template>') : text.length);
    const props = /\n {2}props: \{[\s\S]*?\n {2}\},/.exec(script)?.[0] || '';

    if (/\n {4}state: \{/.test(props)) {
      assert.doesNotMatch(script.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''), /this\.state\b/, `${ path.relative(root, file) } reads its state prop as this.state`);
    }
  }

  // The lines the row and Next up helpers build, over rows shaped as the queue sends them (objects inside).
  const pr = {
    key: 'rancher/dashboard#16169', number: 16169, url: 'https://github.com/rancher/dashboard/pull/16169', title: 'Fix it', repo: 'rancher/dashboard', author: 'someone', stat: { files: 2, added: 53, removed: 2 }, issue: { number: 16171, url: 'u' }, checks: null, runs: {}, reviewers: {}, reviewRequested: true,
  };
  const lines = [
    ...['review', 'mine'].flatMap((kind) => {
      const a = rowActions(kind, pr, { workspace: '' });

      return [a.primary, ...a.menu].map((x) => x.label);
    }),
    ...Object.keys(TASKS).flatMap((task) => {
      const item = {
        task, key: `k:${ task }`, number: 7, repo: 'octocat/reading-list', workspace: 'lte-pr-7', place: 'Review #7 · A title', data: { pr, issue: { number: 7 }, pending: 2 },
      };
      const a = nextUpRowActions(item);

      return [factsOf(item), a.primary?.label, ...(a.menu || []).map((x) => x.label)];
    }),
  ];

  assert.ok(lines.length > 20);
  for (const line of lines) {
    assert.doesNotMatch(String(line ?? ''), /\[object Object\]/, line);
  }
  assert.match(fs.readFileSync(new URL('../components/home/WorkRow.vue', import.meta.url), 'utf8'), /this\.\$props\.state\]\.filter\(\(part\) => typeof part === 'string' && part\)\.join\(' · '\)/);
});
