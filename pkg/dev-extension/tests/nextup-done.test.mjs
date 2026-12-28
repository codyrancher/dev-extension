// A finished task leaves Next up at once (nextup-done-removal.md), and conversation cards have Snooze and Done like
// every card (the person, 2026-11-27: "Conversation activities should also have a mark done snooze etc").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  agentItems, discussionItems, workspaceItems, nextUp, nextUpRowActions, finishedHides, doneMatches, snoozeKeyOf, stillDone, stillSnoozed, prepLineOf,
} from '../next-up.mjs';
import { taskDoneFollower, TASK_DONE_REREAD_MS } from '../home/task-done-follow.mjs';

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const NOW = Date.now();
const t = (min) => new Date(NOW - min * 60_000).toISOString();
const labels = (item) => nextUpRowActions(item).groups.map((g) => g.map((m) => m.label));
const CARET = ['Snooze 1 hour', 'Snooze 4 hours', 'Snooze until tomorrow 9:00', 'Snooze a week', 'Done'];

// ── Conversation cards: the same caret as every card ──

test('every conversation card has Open workspace first when it has one, the four Snooze lengths and Done, Open on GitHub with a PR, then its workspace or the drawer', () => {
  const statuses = { 'lte-issue-1': { pr: 19929, links: [{ label: 'PR #19929', url: 'https://github.com/rancher/dashboard/pull/19929' }] } };
  const rows = [
    { id: 'stopped', workspace: 'lte-issue-1', state: 'idle', notification: 'idle_prompt', alive: true, changedAt: t(10), said: 'Done.' },
    { id: 'asking', workspace: 'lte-issue-1', state: 'idle', question: { tool: 'AskUserQuestion', questions: [{ question: 'Which?' }] }, changedAt: t(9) },
    { id: 'stuck', workspace: 'lte-issue-1', state: 'gone', event: 'StopFailure', changedAt: t(8) },
    { id: 'drawer', state: 'idle', notification: 'idle_prompt', alive: true, changedAt: t(7), said: 'Hi.' },
  ];
  const items = agentItems(rows, { statuses: { ...statuses, 'lte-issue-1': { ...statuses['lte-issue-1'], stage: 'code' } } });
  const by = Object.fromEntries(items.map((i) => [i.conversation, i]));

  for (const id of ['stopped', 'asking', 'stuck']) {
    assert.deepEqual(labels(by[id]), [['Open workspace'], CARET, ['Open on GitHub', 'Go to the workspace page']], id);
  }
  assert.deepEqual(labels(by.drawer), [CARET, ['Open in the agent drawer']], 'the drawer conversation\'s equivalent');
  const discussions = { 'rancher/dashboard#5:11': { session: 's1' }, 'rancher/dashboard#6:12': { session: 's2' } };
  const cards = discussionItems([
    { id: 's1', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Found it.', changedAt: t(5) },
    { id: 's2', workspace: 'lte-pr-6', state: 'input', question: { header: 'Allow?' }, changedAt: t(4) },
  ], { discussions, seenSince: NOW - 3600_000 });

  for (const card of cards) {
    assert.deepEqual(labels(card), [['Open workspace'], CARET, ['Open on GitHub', 'Go to the workspace page']], card.task);
  }
  const widget = read('components/home/widgets/NextUpWidget.vue');

  // The phone's sheet has the same rows: "Snooze…" with the four lengths, then Done and the rest.
  assert.match(widget, /\.\.\.\(snoozes\.length > 1 \? \[\{ id: 'snooze', label: 'Snooze…'/);
  assert.match(widget, /\} else if \(m\.id === 'open-drawer'\) \{\n\s+await this\.openDrawer\(item\);/);
});

test('Done on a pull request\'s card holds until its agent finishes another turn, whatever GitHub last said', () => {
  const doneAt = t(60);
  const cardOf = (conversation) => workspaceItems({
    statuses:      { 'lte-issue-8': { kind: 'fix', stage: 'feedback', pr: 8, othersAt: Date.parse(t(120)) } },
    workspaces:    [{ name: 'lte-issue-8', repo: 'rancher/dashboard', createdAt: t(500) }],
    conversations: [{ id: 'c', workspace: 'lte-issue-8', state: 'idle', event: 'Stop', ...conversation }],
  }).find((item) => item.task === 'fix-feedback');

  assert.equal(stillDone(cardOf({ hookAt: t(90) }), doneAt), true, 'nothing since');
  assert.equal(stillDone(cardOf({ hookAt: t(30) }), doneAt), false, 'the agent finished a turn');
  assert.equal(cardOf({ hookAt: t(30) }).at, t(120), 'its age is still GitHub\'s');
  assert.equal(stillDone(cardOf({ hookAt: t(59.5), event: 'Notification', notification: 'idle_prompt' }), doneAt), true, 'the idle notice is about the turn before Done');
  assert.equal(stillDone(cardOf({ hookAt: t(30), state: 'working', event: 'UserPromptSubmit' }), doneAt), true, 'a turn under way has finished nothing');
  const started = [{ detail: { task: 'agent-started', workspace: 'lte-issue-8' }, at: Date.parse(doneAt) }];

  assert.equal(finishedHides(cardOf({ hookAt: t(59), state: 'working', event: 'UserPromptSubmit' }), started), true, 'the press that started it does not bring it back');
});

test('Done on a conversation card hides it as of its last agent turn; a newer turn or a new question brings it back', () => {
  const card = { key: 'conv:c', task: 'agent-report', conversation: 'c', changedAt: t(10) };
  const doneAt = t(5);

  assert.equal(stillDone(card, doneAt), true);
  assert.equal(stillDone({ ...card, changedAt: t(1) }, doneAt), false, 'the agent said something new');
  assert.equal(stillDone({ ...card, task: 'agent-question', changedAt: t(1) }, doneAt), false, 'a new question');
  assert.deepEqual(nextUp([card], { done: { 'conv:c': doneAt } }).items, []);
  assert.equal(nextUp([{ ...card, changedAt: t(1) }], { done: { 'conv:c': doneAt } }).items.length, 1);
});

test('Snooze on a conversation card holds until its time, or ends early when a new question arrives', () => {
  const until = new Date(NOW + 7 * 24 * 3600_000).toISOString();
  const stopped = { key: 'conv:c', task: 'agent-report', conversation: 'c', changedAt: t(10) };
  const asked = { ...stopped, task: 'agent-question', changedAt: t(1) };
  const snoozed = { [snoozeKeyOf(stopped)]: until };

  assert.equal(nextUp([stopped], { snoozed }).items.length, 0, 'snoozed');
  assert.equal(nextUp([asked], { snoozed }).items.length, 1, 'a question arrived: it shows at once');
  // A snooze made on a question is that question's: the same question stays snoozed, the next one does not.
  const onQuestion = { [snoozeKeyOf(asked)]: until };

  assert.equal(nextUp([asked], { snoozed: onQuestion }).items.length, 0);
  assert.equal(nextUp([{ ...asked, changedAt: t(0) }], { snoozed: onQuestion }).items.length, 1, 'a new question');
  assert.equal(stillSnoozed(new Date(NOW - 1000).toISOString(), NOW), false, 'its time passed');
});

test('Done on a discussion\'s card writes its read marks, as of what the agent last said', () => {
  const [card] = discussionItems([
    { id: 's1', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Found it.', changedAt: t(5) },
    { id: 's3', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Also this.', changedAt: t(3) },
  ], { discussions: { 'rancher/dashboard#5:11': { session: 's1' }, 'rancher/dashboard#5:13': { session: 's3' } }, seenSince: NOW - 3600_000 });

  assert.deepEqual(card.data.discussion.results, [{ id: 's1', at: t(5) }, { id: 's3', at: t(3) }]);
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /if \(mark\.done\) \{\n\s+for \(const result of item\.data\?\.discussion\?\.results \|\| \[\]\) \{\n\s+markConversationRead\(result\.id, result\.at\);/);
  // Once the mark is written (here or by the prefs push from another tab), the card is gone on that push.
  assert.deepEqual(discussionItems([
    { id: 's1', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Found it.', changedAt: t(5) },
  ], { discussions: { 'rancher/dashboard#5:11': { session: 's1' }, 'conv:s1': { seenAt: t(5) } }, seenSince: NOW - 3600_000 }), []);
});

// ── A finished task (nextup-done-removal.md §6) ──

test('1: each completion drops its card at once and it stays away on the next reads; 4: a follow-up still shows', () => {
  const at = NOW;
  const findings = {
    key: 'rancher/dashboard#7', task: 'review-findings', repo: 'rancher/dashboard', number: 7, workspace: 'lte-pr-7', changedAt: t(30),
  };
  const rows = [
    [{ task: 'findings-posted', repo: 'rancher/dashboard', number: 7 }, findings],
    [{ task: 'replies-sent', workspace: 'lte-issue-8' }, { key: 'r', task: 'reply-drafts', workspace: 'lte-issue-8', changedAt: t(30) }],
    [{ task: 'review-submitted', number: 9, repo: 'r/d' }, { key: 's', task: 'review-response', number: 9, repo: 'r/d', changedAt: t(30) }],
    [{ task: 'merged', number: 10, repo: 'r/d' }, { key: 'm', task: 'merge', number: 10, repo: 'r/d', changedAt: t(30) }],
    [{ task: 'marked-ready', number: 11, repo: 'r/d' }, { key: 'g', task: 'draft-green', number: 11, repo: 'r/d', changedAt: t(30) }],
    [{ task: 'reviewers-requested', number: 12, repo: 'r/d' }, { key: 'n', task: 'needs-reviewers', number: 12, repo: 'r/d', changedAt: t(30) }],
    [{ task: 'ci-rerun', number: 13, repo: 'r/d' }, { key: 'p', task: 'pr-red', number: 13, repo: 'r/d', changedAt: t(30) }],
    [{ task: 'agent-started', number: 14, repo: 'r/d' }, { key: 'a', task: 'review-asked', number: 14, repo: 'r/d', changedAt: t(30) }],
    [{ task: 'read', conversation: 'd1' }, { key: 'discussion:lte-pr-5', task: 'discussion-done', conversation: 'd1', changedAt: t(30), data: { discussion: { conversation: 'd1' } } }],
    [{ task: 'answered', conversation: 'q1' }, { key: 'discussion:lte-pr-6', task: 'discussion-question', conversation: 'q1', changedAt: t(30), data: { discussion: { conversation: 'q1' } } }],
    [{ task: 'replied', conversation: 'c1' }, { key: 'conv:c1', task: 'agent-report', conversation: 'c1', changedAt: t(30) }],
  ];

  for (const [detail, card] of rows) {
    const finished = [{ detail, at }];

    assert.ok(doneMatches(card, detail), `${ detail.task } is ${ card.task }'s`);
    assert.deepEqual(nextUp([card], { finished }).items, [], `${ card.task } is gone at once`);
    // The next read brings the same card, its reason no newer: it stays away.
    assert.deepEqual(nextUp([{ ...card }], { finished }).items, [], `${ card.task } stays away on the next read`);
  }
  // 4: a follow-up for the same PR (another task, or a second question) still shows after the re-read.
  const finished = [{ detail: { task: 'findings-posted', repo: 'rancher/dashboard', number: 7 }, at }];

  assert.equal(nextUp([{ ...findings, key: 'f2', task: 'review-response' }], { finished }).items.length, 1, 'another task on the PR');
  const answered = [{ detail: { task: 'answered', conversation: 'q1' }, at }];

  assert.equal(finishedHides({ key: 'q', task: 'discussion-question', conversation: 'q1', changedAt: new Date(at + 5000).toISOString() }, answered), false, 'a second question');
  assert.equal(finishedHides({ key: 'q', task: 'discussion-question', conversation: 'q2', changedAt: t(30) }, answered), false, 'a question in another conversation');
  // A re-read that says the task still needs the person, with a newer reason, brings the card back.
  assert.equal(nextUp([{ ...findings, changedAt: new Date(at + 1000).toISOString() }], { finished }).items.length, 1);
});

test('2: a failed write sends no event, and the card stays', () => {
  const card = { key: 'm', task: 'merge', number: 10, repo: 'r/d', changedAt: t(30) };
  const reads = [];
  const follower = taskDoneFollower({
    finish: () => reads.push('finish'), reread: () => reads.push('reread'), later: (fn) => fn(),
  });

  follower.heard(undefined);
  assert.deepEqual(reads, []);
  assert.equal(nextUp([card], { finished: [] }).items.length, 1);
  assert.match(read('task-done.ts'), /export const TASK_DONE_EVENT = 'dev:task-done';/);
  assert.match(read('home/next-up-data.ts'), /import \{ TASK_DONE_EVENT \} from '\.\.\/task-done';/);
});

test('3: one immediate re-read of that subject when the modal closes, or 2 s after the event with no modal', () => {
  let open = true;
  const rereads = [];
  const timers = [];
  const finished = [];
  const follower = taskDoneFollower({
    finish:    (detail, at) => finished.push({ detail, at }),
    reread:    (details) => rereads.push(details.map((d) => d.number)),
    modalOpen: () => open,
    later:     (fn, ms) => timers.push({ fn, ms }),
  });

  follower.heard({ task: 'findings-posted', repo: 'r/d', number: 7 });
  follower.heard({ task: 'replies-sent', repo: 'r/d', number: 7 });
  assert.equal(finished.length, 2, 'each card drops at once');
  assert.deepEqual([rereads, timers], [[], []], 'nothing read while the modal is open');
  open = false;
  follower.modalClosed();
  assert.deepEqual(rereads, [[7, 7]], 'one re-read, of that subject, on close');
  follower.modalClosed();
  assert.equal(rereads.length, 1, 'and only one');
  // No modal: 2 s after the event.
  follower.heard({ task: 'merge', repo: 'r/d', number: 10 });
  assert.equal(timers[0].ms, TASK_DONE_REREAD_MS);
  assert.equal(TASK_DONE_REREAD_MS, 2000);
  timers[0].fn();
  assert.deepEqual(rereads[1], [10]);
  // The page wires it: the event, the modal's close, and the subject's PR read past its throttle.
  const data = read('home/next-up-data.ts');

  assert.match(data, /window\.addEventListener\(TASK_DONE_EVENT, onTaskDone\);/);
  assert.match(data, /watch\(\(\) => modalStack\.pages, \(pages, was\) => \{\n\s+if \(was > 0 && pages === 0\) \{\n\s+taskDone\.modalClosed\(\);/);
  assert.match(data, /readContext\(rows, Date\.now\(\), \{ force: true \}\)/);
  assert.match(data, /\(force \|\| now - \(contextAt\.get\(readKey\(r\)\) \|\| 0\) > CONTEXT_EVERY_MS\)/);
});

test('5: a read mark from a click in the modal removes the "Read the discussion" card on that prefs push, before the modal closes', () => {
  const rows = [{ id: 's1', workspace: 'lte-pr-5', state: 'idle', event: 'Stop', said: 'Found it.', changedAt: t(5) }];
  const before = { 'rancher/dashboard#5:11': { session: 's1' } };

  assert.equal(discussionItems(rows, { discussions: before, seenSince: NOW - 3600_000 }).length, 1);
  // The click's write (conversation-reads.ts) comes back through the prefs listeners at once; the card is computed from them.
  assert.equal(discussionItems(rows, { discussions: { ...before, 'conv:s1': { session: 's1', seenAt: t(5) } }, seenSince: NOW - 3600_000 }).length, 0);
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /discussions, seenSince: home\.prefs\?\.seenSince \|\| 0, statuses, workspaces: home\.workspaces/);
  // And a card finished behind the modal says so for its six seconds.
  assert.match(widget, /'data\.finished'\(now, before\) \{[\s\S]{0,500}this\.settle\(item, '✓ Done', null, null, index\);/);
  assert.match(widget, /visible: \{\n\s+immediate: true,\n\s+handler\(now, before\) \{\n\s+this\.shownBefore = before \|\| now;/);
});

test('a start from a card says so like every finished task: agent-started, through the workspace\'s helper', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /import \{ taskDone \} from '\.\.\/\.\.\/\.\.\/task-done';/);
  assert.match(widget, /this\.started = \{ \.\.\.this\.started, \[item\.key\]: done \};\n[\s\S]{0,300}taskDone\(\{\n\s+task: 'agent-started',/);
  assert.ok(doneMatches({ key: 'a', task: 'review-asked', repo: 'r/d', number: 14 }, { task: 'agent-started', repo: 'r/d', number: 14, workspace: 'lte-pr-14' }));
});

// ── "Reply should only trigger if the agent needs me" (the person, 2026-11-27) ──

test('a finished turn alone (Claude Code\'s idle_prompt) is never Reply: it is the agent\'s report; a question, permission, plan or failure is', () => {
  const statuses = { 'lte-issue-1': { title: 'Require a cluster to register', stage: 'code' } };
  const base = {
    id: 'c', workspace: 'lte-issue-1', state: 'idle', alive: true, event: 'Notification', notification: 'idle_prompt', hookAt: t(60), changedAt: t(1),
    said: 'I opened draft PR rancher/dashboard#19929 and all 22 required CI checks pass. Assigning a reviewer and marking it ready are left for you.',
  };
  const task = (c) => agentItems([c], { statuses, now: NOW }).map((i) => i.task);

  assert.deepEqual(task(base), ['agent-report'], 'idle_prompt alone: a report, never Reply');
  const [report] = agentItems([base], { statuses, now: NOW });

  assert.equal(nextUpRowActions(report).primary.label, 'Review the agent\'s report', 'it hands work over: "left for you"');
  assert.equal(nextUpRowActions({ ...report, data: { ...report.data, said: 'I ran the tests. All pass.' } }).primary.label, 'View the agent\'s report');
  assert.match(prepLineOf(report).text, /^I opened draft PR rancher\/dashboard#19929/, 'the agent\'s words');
  assert.deepEqual(labels(report), [['Open workspace'], CARET, ['Go to the workspace page']], 'the full caret');
  assert.deepEqual(task({ ...base, question: { tool: 'AskUserQuestion' } }), ['agent-question']);
  assert.deepEqual(task({ ...base, state: 'input' }), ['agent-permission']);
  assert.deepEqual(task({ ...base, question: { tool: 'ExitPlanMode' } }), ['agent-plan']);
  assert.deepEqual(task({ ...base, event: 'StopFailure' }), ['agent-stuck']);
  assert.deepEqual(task({ ...base, notification: 'Please sign in again' }), ['agent-stuck']);
});

test('a report ages from the agent\'s last turn, never changedAt; viewing it clears it; a newer turn brings it back', () => {
  const base = {
    id: 'c', workspace: 'lte-issue-1', state: 'idle', alive: true, event: 'Notification', notification: 'idle_prompt', said: 'Done.',
  };
  const reports = (c, discussions = {}) => agentItems([c], { now: NOW, discussions }).map((i) => [i.task, i.changedAt]);

  // lte-issue-14099's case: a 7-day-old report whose changedAt something unrelated moved today.
  assert.deepEqual(reports({ ...base, hookAt: t(7 * 24 * 60), changedAt: t(1) }), [], 'its last turn is a week old');
  assert.deepEqual(reports({ ...base, hookAt: t(60), changedAt: t(1) }), [['agent-report', t(60)]], 'aged and timed by its turn');
  // Viewed: the press (or a click in the workspace) wrote the read mark as of the conversation's changedAt.
  assert.deepEqual(reports({ ...base, hookAt: t(60), changedAt: t(1) }, { 'conv:c': { seenAt: t(1) } }), [], 'viewed: gone');
  assert.deepEqual(reports({ ...base, hookAt: t(0.5), changedAt: t(0.5) }, { 'conv:c': { seenAt: t(1) } }), [['agent-report', t(0.5)]], 'a newer turn: back');
  // The press writes it, on a person's visit only, and the card leaves at once.
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /if \(primary\.views\) \{\n\s+this\.viewed\(item\);/);
  assert.match(widget, /markConversationRead\(id, String\(item\.data\?\.convChangedAt \|\| item\.changedAt \|\| ''\)\)\.then\(\(written\) => \{\n\s+if \(written\) \{\n\s+taskDone\(\{ task: 'read', conversation: id \}\);/);
  assert.ok(nextUpRowActions({ key: 'conv:c', task: 'agent-report', conversation: 'c', workspace: 'w', data: {} }).primary.views);
  assert.ok(doneMatches({ key: 'conv:c', task: 'agent-report', conversation: 'c' }, { task: 'read', conversation: 'c' }));
  // A workspace's own tab is never a "Read the discussion" card: only the person's discussions are.
  assert.deepEqual(discussionItems([{ ...base, hookAt: t(5), changedAt: t(1), event: 'Stop' }], { discussions: {}, seenSince: NOW - 3600_000 }), []);
});

// ── Shipped without comments (2026-11-28): skipped findings are neither pending nor to post ──

test('skipped findings are not counted: "Review 9 findings" never follows "Ship it without comments", and an all-skipped review has no card', async() => {
  const { findingsCounts, workspaceItems: items } = await import('../next-up.mjs');
  const comments = [
    { id: 1, status: 'skipped' }, { id: 2, status: 'skipped' }, { id: 3, status: 'approved' }, { id: 4 }, { id: 5, status: 'skipped', submitted_at: '2026-11-28T00:00:00Z' },
  ];

  assert.deepEqual(findingsCounts(comments), { pending: 1, good: 1, skipped: 2 }, 'a submitted one is none of them');
  assert.deepEqual(findingsCounts(Array.from({ length: 9 }, (_, id) => ({ id, status: 'skipped' }))), { pending: 0, good: 0, skipped: 9 });
  const statuses = { 'lte-pr-1': { kind: 'review', stage: 'findings', pr: 1, title: 'A PR' } };
  const workspaces = [{ name: 'lte-pr-1', repo: 'rancher/dashboard' }];
  const card = (ctx) => items({ statuses, workspaces, context: { 'rancher/dashboard#1': ctx } }).map((i) => [i.task, i.data?.pending ?? null]);

  assert.deepEqual(card({ findingsPending: 0, findingsGood: 0, findingsSkipped: 9 }), [], 'all skipped: no card');
  assert.deepEqual(card({ findingsPending: 0, findingsGood: 0, findingsSkipped: 0 }), [['review-findings', null]], 'no findings at all: still "Finish the review"');
  assert.deepEqual(card({ findingsPending: 2, findingsGood: 0, findingsSkipped: 7 }), [['review-findings', 2]], 'only the ones still to go are counted');
  // The page counts through it, wherever it reads findings.
  assert.match(fs.readFileSync(new URL('../home/next-up-data.ts', import.meta.url), 'utf8'), /const counts = findingsCounts\(d\.localComments \|\| \[\]\);/);
  assert.doesNotMatch(fs.readFileSync(new URL('../home/next-up-data.ts', import.meta.url), 'utf8'), /c\.status !== 'approved'/);
});

test('Done on a workspace card nobody on GitHub moved stands through the next read of GitHub, and a newer agent turn ends it', () => {
  const workspaces = [{ name: 'lte-issue-7', repo: 'acme/widgets', createdAt: t(600) }];
  const read = (min, turn) => nextUp(workspaceItems({
    workspaces, statuses: { 'lte-issue-7': { kind: 'fix', stage: 'code', pr: 0, agent: 'idle', othersAt: 0, readAt: NOW - min * 60_000 } }, conversations: [{ id: 'c', workspace: 'lte-issue-7', state: 'idle', hookAt: t(turn) }],
  }), { done: { 'ws:lte-issue-7': t(20) } }).items.map((i) => i.task);

  assert.deepEqual(read(30, 40), [], 'pressed Done after the read');
  assert.deepEqual(read(1, 40), [], 'read again since: nothing in it changed');
  assert.deepEqual(read(1, 5), ['no-pr'], 'its agent spoke since');
});

test('a workspace card says how long it waited from its agent\'s last turn, else from when it was made, never from the last read', () => {
  const at = (conversations) => workspaceItems({
    workspaces: [{ name: 'lte-issue-7', createdAt: t(600) }], statuses: { 'lte-issue-7': { kind: 'fix', stage: 'code', pr: 0, agent: 'idle', readAt: NOW } }, conversations,
  })[0].at;

  assert.equal(at([{ id: 'a', workspace: 'lte-issue-7', state: 'idle', hookAt: t(90) }, { id: 'b', workspace: 'lte-issue-7', state: 'idle', hookAt: t(40) }]), t(40));
  assert.equal(at([]), t(600));
});
