// Next up's order, classification, rules and row actions (the PM's spec, Order v2 and its addenda,
// 2026-11-27). Pure: next-up.mjs and work-class.mjs, fed fixtures shaped like dev-api's answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NEXT_UP_ORDER, DECISION_SOURCES, DUTY_TASKS, TASKS, CONFIRMED, rank, groupOf, nextUp, orderFor, agentItems, workspaceItems, mineItems,
  reviewingItems, otherItems, dependabotItems, jiraItems, oneRowPerSubject, stillDone, snoozeChoices, nextUpRowActions, sourceOf,
} from '../next-up.mjs';
import { workClassOf, DEV_REPOS, isDevRepo } from '../work-class.mjs';
import { LIVE_PLUGIN_REPOS } from '../live-plugin.mjs';
import { ACTIONS } from '../row-actions.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const ids = (items) => items.map((i) => i.task);
const groupIds = (items) => items.map((i) => groupOf(i).id);
const allTasks = () => [...new Set(NEXT_UP_ORDER.flatMap((g) => g.tasks.flat()).filter((t) => t !== '*'))];
const item = (task, extra = {}) => ({
  key: `${ task }:${ extra.n || 0 }`, subject: `${ task }:${ extra.n || 0 }`, task, cls: 'work', at: ago(extra.age ?? 10), changedAt: ago(extra.age ?? 10), data: {}, ...extra,
});

// ── Order v2 (criteria 1, 2, 8, 41) ──

test('Order v2: one work item of every task and one other item of each kind come back in group order 1 to 6', () => {
  const work = allTasks().map((task, n) => item(task, { n, age: 1000 - n }));
  const other = ['agent-question', 'agent-stopped', 'review-asked', 'pr-red', 'merge'].map((task, n) => item(task, { n: 100 + n, cls: 'other', age: 5000 }));
  const ranked = rank([...other, ...work].sort(() => Math.random() - 0.5), orderFor({ interruptDuty: true }));
  const at = ranked.map((i) => NEXT_UP_ORDER.indexOf(groupOf(i)));

  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.equal(groupOf(ranked[ranked.length - 1]).id, 'other');
  assert.ok(ranked.slice(-other.length).every((i) => i.cls === 'other'));
});

test('Order v2, property: whatever the ages, Focus weights or scores, no item of group n+1 is above one of group n', () => {
  const tasks = allTasks();

  for (let round = 0; round < 200; round++) {
    const items = Array.from({ length: 30 }, (_, n) => item(tasks[Math.floor(Math.random() * tasks.length)], {
      n, age: Math.floor(Math.random() * 100000), cls: Math.random() < 0.2 ? 'other' : 'work', score: Math.random() * 100, weight: Math.random() * 10,
    }));
    const at = rank(items, orderFor({ interruptDuty: true })).map((i) => NEXT_UP_ORDER.indexOf(groupOf(i)));

    for (let k = 1; k < at.length; k++) {
      assert.ok(at[k - 1] <= at[k], `group ${ at[k] } above group ${ at[k - 1] } in round ${ round }`);
    }
  }
});

test('Order v2, inside group 1: one-decision prompts before stopped and errored, then longest waiting', () => {
  const got = rank([
    item('agent-stuck', { n: 1, age: 500 }), item('agent-stopped', { n: 2, age: 400 }), item('agent-question', { n: 3, age: 1 }),
    item('agent-plan', { n: 4, age: 30 }), item('agent-permission', { n: 5, age: 10 }),
  ]);

  assert.deepEqual(ids(got), ['agent-plan', 'agent-permission', 'agent-question', 'agent-stopped', 'agent-stuck']);
});

test('Order v2, inside group 2: post your review, findings, new commits, requested, not started', () => {
  const got = rank(['review-unstarted', 'review-asked', 'review-response', 'review-findings', 'review-post'].map((t, n) => item(t, { n, age: 100 - n })));

  assert.deepEqual(ids(got), ['review-post', 'review-findings', 'review-response', 'review-asked', 'review-unstarted']);
});

test('Order v2, inside group 3: drafted replies, changes requested, threads, re-request', () => {
  const got = rank(['rerequest', 'fix-feedback', 'changes-requested', 'reply-drafts'].map((t, n) => item(t, { n, age: 100 - n })));

  assert.deepEqual(ids(got), ['reply-drafts', 'changes-requested', 'fix-feedback', 'rerequest']);
});

test('Order v2, inside group 4 on interrupt duty: urgent Jira, stalled, in progress, other Jira, not started by board, pick-up last', () => {
  const items = [
    item('pick-up', { n: 1, age: 9999 }),
    item('issue-not-started', { n: 2, data: { issue: { projectStatus: { name: 'Backlog' } } } }),
    item('issue-not-started', { n: 3, data: { issue: { projectStatus: { name: 'Ready' } } } }),
    item('jira-bug', { n: 4, data: { bug: { priority: 'Minor' } } }),
    item('jira-bug', { n: 5, data: { bug: { priority: 'Major' } } }),
    item('issue-in-progress', { n: 6 }),
    item('stalled', { n: 7 }),
    item('jira-urgent', { n: 8, data: { bug: { priority: 'Critical' } } }),
    item('jira-urgent', { n: 9, data: { bug: { priority: 'Blocker' } } }),
  ];
  const got = rank(items, orderFor({ interruptDuty: true }));

  assert.deepEqual(got.map((i) => i.n), [9, 8, 7, 6, 5, 4, 3, 2, 1]);
  // Off duty: the same without the two Jira entries.
  const off = nextUp(items, { interruptDuty: false }).items;

  assert.deepEqual(off.map((i) => i.n), [7, 6, 3, 2, 1]);
});

test('Order v2, inside group 5: conflicts first, merge, then a reviewed PR still open, last (A2)', () => {
  const tasks = NEXT_UP_ORDER.find((g) => g.id === 'smaller').tasks;
  const got = rank([...tasks].reverse().map((t, n) => item(t, { n })));

  assert.equal(got[0].task, 'conflicts');
  // Merge last; the idle reviewed PR is out of Next up (resolve-in-card.md §3).
  assert.equal(ids(got)[ids(got).length - 1], 'merge');
  assert.ok(!tasks.includes('reviewing-open'));
});

test('Order v2, inside group 6: agents first, with group 1\'s order', () => {
  const got = rank([item('merge', { n: 1, cls: 'other', age: 9000 }), item('agent-stopped', { n: 2, cls: 'other' }), item('agent-question', { n: 3, cls: 'other', age: 1 })]);

  assert.deepEqual(ids(got), ['agent-question', 'agent-stopped', 'merge']);
  assert.ok(got.every((i) => groupOf(i).id === 'other'));
});

test('every task has a primary and a why line, reviewing-open is the last of group 5 and pick-up the last of group 4', () => {
  for (const task of allTasks()) {
    assert.ok(TASKS[task]?.primary?.label, `${ task } has no primary`);
    assert.ok(TASKS[task].label, `${ task } has no needs line`);
  }
  const smaller = NEXT_UP_ORDER.find((g) => g.id === 'smaller').tasks;
  const issues = NEXT_UP_ORDER.find((g) => g.id === 'issues').tasks;

  assert.equal(smaller[smaller.length - 1], 'merge');
  // A PR you reviewed, still open, with nothing new asks nothing: no item at all.
  assert.deepEqual(reviewingItems([{ repo: 'rancher/dashboard', number: 3, title: 't', reviewedAt: ago(60), pushedAt: ago(120) }]), []);
  assert.equal(issues[issues.length - 1], 'pick-up');
  // The builders give every item a why line (it may be empty only where the task has nothing to add).
  const built = [
    ...mineItems([{ repo: 'rancher/dashboard', number: 1, title: 't', checks: { failing: 2, total: 5 }, reviewers: [], body: '' }]),
    ...reviewingItems([{ repo: 'rancher/dashboard', number: 2, title: 't', author: 'a', reviewRequested: true }]),
  ];

  assert.ok(built.every((i) => typeof i.why === 'string' && i.why.length > 0));
});

test('the order is one table: moving jira-bug above issue-in-progress in a copy changes only that', () => {
  const items = [item('issue-in-progress', { n: 1, age: 10 }), item('jira-bug', { n: 2, age: 5 }), item('stalled', { n: 3 })];
  const copy = NEXT_UP_ORDER.map((g) => ({ ...g, tasks: [...g.tasks] }));
  const issues = copy.find((g) => g.id === 'issues').tasks;

  issues.splice(issues.indexOf('jira-bug'), 1);
  issues.splice(issues.indexOf('issue-in-progress'), 0, 'jira-bug');
  assert.deepEqual(ids(rank(items, NEXT_UP_ORDER)), ['stalled', 'issue-in-progress', 'jira-bug']);
  assert.deepEqual(ids(rank(items, copy)), ['stalled', 'jira-bug', 'issue-in-progress']);
});

test('no score or literal besides the table decides between two task ids', () => {
  const source = fs.readFileSync(path.join(here, '..', 'next-up.mjs'), 'utf8');
  const rankFn = source.slice(source.indexOf('export function rank('), source.indexOf('\n}\n', source.indexOf('export function rank(')));

  assert.doesNotMatch(rankFn, /score|weight/);
  // Ties compare inside one task only.
  assert.match(rankFn, /a\.task === b\.task && TIES\[a\.task\]/);
  // Two different tasks with equal ages and wildly different scores keep the table's order.
  assert.deepEqual(ids(rank([item('merge', { n: 1, score: 1000 }), item('conflicts', { n: 2, score: 0 })])), ['conflicts', 'merge']);
});

// ── Interrupt duty (criteria 4, 52, 53, 54) ──

const jiraQueue = {
  categories: [
    { id: 'triage', bugs: [{ key: 'SURE-1', summary: 'Blocker bug', priority: 'Blocker', status: 'New', created: ago(60) }, { key: 'SURE-2', summary: 'Major bug', priority: 'Major', status: 'New', created: ago(30) }] },
    { id: 'triage-2', bugs: [{ key: 'SURE-3', summary: 'Critical bug', priority: 'Critical', status: 'New', created: ago(20) }] },
    { id: 'waiting', bugs: [{ key: 'SURE-4', summary: 'Waiting', priority: 'Blocker', status: 'Waiting for Reporter', created: ago(90) }] },
  ],
};
const triageOf = () => 'Triage';

test('interrupt duty off: no Jira queue item at all', () => {
  assert.deepEqual(jiraItems(jiraQueue, { triageOf, interruptDuty: false }), []);
  const stalledBug = workspaceItems({
    statuses: { 'lte-sure-11251': { kind: 'jira', stage: 'bug-triage', agent: 'idle', label: 'Stopped' } },
    workspaces: [{ name: 'lte-sure-11251', identity: { kind: 'bug', bug: 'SURE-11251' } }],
  });
  const asking = agentItems([{ id: 'c1', workspace: 'lte-sure-11251', kind: 'workspace', state: 'input', question: { tool: 'AskUserQuestion' }, changedAt: ago(1) }], {
    workspaces: [{ name: 'lte-sure-11251', identity: { kind: 'bug', bug: 'SURE-11251' } }],
  });
  const got = nextUp([...stalledBug, ...asking], { interruptDuty: false });

  assert.deepEqual(got.items.map((i) => [i.task, groupOf(i).id]), [['agent-question', 'agents'], ['stalled', 'issues']]);
});

test('interrupt duty on: Blocker and Critical lead group 4, the Major bug follows in-progress issues, waiting-for-reporter is left out', () => {
  const bugs = jiraItems(jiraQueue, { triageOf, interruptDuty: true });

  assert.deepEqual(bugs.map((b) => b.key).sort(), ['bug:SURE-1', 'bug:SURE-2', 'bug:SURE-3']);
  const items = [
    ...bugs,
    item('stalled', { n: 1, age: 9000 }), item('issue-in-progress', { n: 2, age: 9000 }), item('issue-not-started', { n: 3, age: 9000 }),
    item('pr-red', { n: 4, age: 9000 }), item('dependabot', { n: 5, age: 9000, data: { rank: 0 } }),
  ];
  const got = nextUp(items, { interruptDuty: true }).items;

  assert.deepEqual(got.map((i) => i.key || i.task).slice(0, 7), ['bug:SURE-1', 'bug:SURE-3', 'stalled:1', 'issue-in-progress:2', 'bug:SURE-2', 'issue-not-started:3', 'pr-red:4']);
  assert.ok(got.findIndex((i) => i.task === 'dependabot') > got.findIndex((i) => i.key === 'bug:SURE-2'));
});

test('interrupt duty switches only the two Jira entries: every other relative order is unchanged', () => {
  assert.deepEqual(DUTY_TASKS, ['jira-urgent', 'jira-bug']);
  const on = orderFor({ interruptDuty: true });
  const off = orderFor({ interruptDuty: false });

  assert.deepEqual(on.map((g) => g.tasks.flat().filter((t) => !DUTY_TASKS.includes(t))), off.map((g) => g.tasks.flat()));
  const tasks = allTasks().filter((t) => !DUTY_TASKS.includes(t));
  const items = tasks.map((t, n) => item(t, { n, age: Math.floor(Math.random() * 1000) }));

  assert.deepEqual(ids(rank(items, on)), ids(rank(items, off)));
});

// ── Classification (criteria 5, 6) ──

const CLASSES = [
  [{ workspace: 'lte-issue-19530', row: { name: 'lte-issue-19530', identity: { kind: 'fix', issue: 19530 } } }, 'work'],
  [{ workspace: 'lte-pr-1220', row: { name: 'lte-pr-1220', repo: 'harvester/harvester-ui-extension', identity: { kind: 'review', pr: 1220 } } }, 'work'],
  [{ workspace: 'lte-sure-11251', row: { name: 'lte-sure-11251', identity: { kind: 'bug', bug: 'SURE-11251' } } }, 'work'],
  [{ workspace: 'lte-scratch', row: { name: 'lte-scratch', repo: 'rancher/dashboard', identity: { kind: 'other' } } }, 'other'],
  [{ workspace: 'lte-e2e-experiment', row: { name: 'lte-e2e-experiment', role: 'developer', identity: { kind: 'other' } } }, 'other'],
  [{ workspace: 'lte-live', row: { name: 'lte-live', repo: 'codyrancher/dev-extension-priv', identity: { kind: 'other' } } }, 'other'],
  [{ workspace: 'lte-issue-5', row: { name: 'lte-issue-5', repo: 'codyrancher/dev-extension-priv', identity: { kind: 'fix', issue: 5 } } }, 'other'],
  [{ workspace: 'lte-pr-12', row: { name: 'lte-pr-12', repo: 'codyrancher/dev-extension', identity: { kind: 'review', pr: 12 } } }, 'other'],
  [{ workspace: 'lte-issue-40', row: { name: 'lte-issue-40', repo: 'codyrancher/ai-skills-priv', identity: { kind: 'fix', issue: 40 } } }, 'other'],
  [{ repo: 'codyrancher/ai-skills' }, 'other'],
  [{ workspace: 'lte-x', row: { name: 'lte-x', identity: { kind: 'fix', issue: 0 } } }, 'other'],
  [{ workspace: 'share-19530', row: { name: 'share-19530', preview: true, identity: { kind: 'fix', issue: 19530 } } }, 'other'],
  [{ conversation: 'c1', kind: 'drawer', workspace: '' }, 'other'],
  [{ conversation: 'c2', kind: 'workspace', workspace: 'lte-issue-19530' }, 'work'],
  [{ conversation: 'c3', kind: 'workspace', workspace: 'lte-live' }, 'other'],
  [{ repo: 'codyrancher/dev-extension-priv' }, 'other'],
  [{ repo: 'rancher/dashboard' }, 'work'],
  [{ repo: 'CodyRancher/Dev-Extension' }, 'other'],
  [{ task: 'manual' }, 'work'],
];

for (const [subject, want] of CLASSES) {
  test(`workClassOf ${ JSON.stringify(subject) } is ${ want }`, () => {
    assert.equal(workClassOf(subject), want);
  });
}

test('an advisory in DEV_REPOS is other, a Focus task is work in group 5', () => {
  const [advisory] = dependabotItems({ groups: [{ slug: 'a', severity: 'critical', title: 'x' }], repo: 'codyrancher/dev-extension-priv' });

  assert.equal(advisory.cls, 'other');
  const [task] = otherItems({ tasks: [{ id: 't1', title: 'Write the notes' }] });

  assert.equal(task.cls, 'work');
  assert.equal(groupOf(task).id, 'smaller');
});

test('DEV_REPOS has one source and holds every LIVE_PLUGIN_REPOS entry and the skills repositories', () => {
  for (const repo of LIVE_PLUGIN_REPOS) {
    assert.ok(DEV_REPOS.includes(repo), `${ repo } is missing from DEV_REPOS`);
  }
  assert.ok(isDevRepo('codyrancher/ai-skills-priv') && isDevRepo('codyrancher/ai-skills'));
  const sources = fs.readdirSync(path.join(here, '..')).filter((f) => /\.(mjs|ts)$/.test(f) && !/generated/.test(f));
  const declaring = sources.filter((f) => /export const DEV_REPOS\b/.test(fs.readFileSync(path.join(here, '..', f), 'utf8')));

  assert.deepEqual(declaring, ['work-class.mjs']);
});

// ── Inventory and rules (criteria 9, 10, 23) ──

test('one row per subject: a red PR with no reviewers is one row, red, with "Needs reviewers" as a chip', () => {
  const rows = oneRowPerSubject(mineItems([{ repo: 'rancher/dashboard', number: 7, title: 't', checks: { failing: 1, total: 3 }, reviewers: [], body: 'x'.repeat(50) }]));

  assert.equal(rows.length, 1);
  assert.equal(rows[0].task, 'pr-red');
  assert.deepEqual(rows[0].chips, ['Needs reviewers']);
});

test('a working agent, an ended or rested conversation never appear', () => {
  const got = agentItems([
    { id: 'w', workspace: 'lte-issue-1', state: 'working', changedAt: ago(1) },
    { id: 'r', workspace: 'lte-issue-1', state: 'input', resting: true, question: { tool: 'AskUserQuestion' }, changedAt: ago(1) },
    { id: 'n', workspace: 'lte-issue-1', state: 'none', changedAt: ago(1) },
    { id: 'old', workspace: '', kind: 'drawer', state: 'idle', alive: true, changedAt: ago(5 * 24 * 60) },
  ]);

  assert.deepEqual(got, []);
});

test('defect 1: a stored lowercase merge verdict is a cleared bump, and leads with Approve & merge only when green', () => {
  const [cleared] = dependabotItems({ prs: [{ number: 3, ci: { failing: 0, pending: 0, total: 4 } }], reviews: { 3: { verdict: 'merge' } }, repo: 'rancher/dashboard' });

  assert.equal(cleared.data.kind, 'cleared');
  assert.equal(nextUpRowActions(cleared).primary.label, 'Approve & merge');
});

test('defect 2: two PRs with the same number in two repositories both appear', () => {
  const rows = oneRowPerSubject(reviewingItems([
    { repo: 'rancher/dashboard', number: 1220, title: 'a', reviewRequested: true },
    { repo: 'harvester/harvester-ui-extension', number: 1220, title: 'b', reviewRequested: true },
  ]));

  assert.equal(rows.length, 2);
});

test('defect 3: approved but red is not Merge', () => {
  const got = mineItems([{ repo: 'rancher/dashboard', number: 1, approved: true, reviewDecision: 'APPROVED', checks: { failing: 1, total: 3 }, reviewers: ['x'], body: 'x'.repeat(50) }]);

  assert.ok(!ids(got).includes('merge'));
  assert.ok(ids(got).includes('pr-red'));
});

test('defect 4: changes requested is group 3\'s changes-requested, not needs-reviewers', () => {
  const got = mineItems([{ repo: 'rancher/dashboard', number: 1, reviewDecision: 'CHANGES_REQUESTED', reviewers: ['x'], body: 'x'.repeat(50) }]);

  assert.deepEqual(ids(got), ['changes-requested']);
  assert.equal(groupOf(got[0]).id, 'responding');
});

test('defect 5: no "Start the review" while a pass is running or asking', () => {
  const ws = [{ name: 'lte-pr-9', identity: { kind: 'review', pr: 9 } }];
  const statuses = { 'lte-pr-9': { kind: 'review', stage: 'agent', agent: 'idle', reviewed: false, pr: 9 } };

  assert.deepEqual(ids(workspaceItems({ statuses, workspaces: ws })), ['review-unstarted']);
  assert.deepEqual(ids(workspaceItems({ statuses, workspaces: ws, conversations: [{ id: 'c', workspace: 'lte-pr-9', state: 'working' }] })), []);
  assert.deepEqual(ids(workspaceItems({ statuses, workspaces: ws, conversations: [{ id: 'c', workspace: 'lte-pr-9', state: 'input' }] })), []);
  assert.deepEqual(ids(workspaceItems({ statuses: { 'lte-pr-9': { ...statuses['lte-pr-9'], agent: 'working' } }, workspaces: ws })), []);
});

test('defect 6: an empty findings pass reads "Finish the review"; all marked good is "Post the review"', () => {
  const ws = [{ name: 'lte-pr-9', identity: { kind: 'review', pr: 9 } }];
  const statuses = { 'lte-pr-9': { kind: 'review', stage: 'findings', pr: 9 } };
  const [empty] = workspaceItems({ statuses, workspaces: ws, context: { 'rancher/dashboard#9': { findingsPending: 0, findingsGood: 0 } } });
  const [ready] = workspaceItems({ statuses, workspaces: ws, context: { 'rancher/dashboard#9': { findingsPending: 0, findingsGood: 3 } } });

  assert.equal(nextUpRowActions(empty).primary.label, 'Finish the review');
  assert.equal(ready.task, 'review-post');
  assert.equal(nextUpRowActions(ready).primary.label, 'Post the review');
});

test('defect 7: a green draft without a workspace offers Mark ready', () => {
  const [draft] = mineItems([{ repo: 'rancher/dashboard', number: 4, draft: true, checks: { failing: 0, pending: 0, total: 3 }, reviewers: [] }]);

  assert.equal(draft.task, 'draft-green');
  assert.equal(nextUpRowActions(draft).primary.label, 'Mark ready');
});

test('defect 8: a fix workspace\'s own red PR is listed as red', () => {
  const ws = [{ name: 'lte-issue-11', identity: { kind: 'fix', issue: 11 } }];
  const items = [
    ...workspaceItems({ statuses: { 'lte-issue-11': { kind: 'fix', stage: 'review', pr: 77, agent: 'idle' } }, workspaces: ws }),
    ...mineItems([{ repo: 'rancher/dashboard', number: 77, title: 't', checks: { failing: 2, total: 5 }, reviewers: ['x'], body: 'x'.repeat(50) }], { workspaceOf: () => 'lte-issue-11' }),
  ];
  const rows = nextUp(items).items;

  assert.equal(rows[0].task, 'pr-red');
  assert.equal(rows[0].workspace, 'lte-issue-11');
});

test('defect 11: a red or stopped bump never leads with Merge', () => {
  const [red, stopped] = dependabotItems({ prs: [{ number: 1, ci: { failing: 1, total: 2 } }, { number: 2, ci: { failing: 0, pending: 0, total: 2 } }], reviews: { 2: { verdict: 'STOP' } }, repo: 'rancher/dashboard' });

  assert.doesNotMatch(nextUpRowActions(red).primary.label, /merge/i);
  assert.doesNotMatch(nextUpRowActions(stopped).primary.label, /merge/i);
});

// ── Done and Snooze (criteria 27, 28) ──

test('Done on a review item holds until its PR changes: a new push brings it back', () => {
  const doneAt = ago(5);
  const [before] = reviewingItems([{ repo: 'rancher/dashboard', number: 5, title: 't', reviewRequested: true, pushedAt: ago(60), updatedAt: ago(60) }]);
  const [after] = reviewingItems([{ repo: 'rancher/dashboard', number: 5, title: 't', reviewRequested: true, pushedAt: ago(1), updatedAt: ago(1) }]);

  assert.equal(stillDone(before, doneAt), true);
  assert.equal(stillDone(after, doneAt), false);
  assert.equal(nextUp([before], { done: { [before.key]: doneAt } }).items.length, 0);
  assert.equal(nextUp([after], { done: { [after.key]: doneAt } }).items.length, 1);
});

test('agents, in group 1 and in group 6, offer Snooze of an hour at most and no Done', () => {
  for (const cls of ['work', 'other']) {
    const agent = item('agent-question', { cls, conversation: 'c' });
    const { menu } = nextUpRowActions(agent);

    assert.deepEqual(snoozeChoices(agent).map((s) => s.id), ['snooze-1h']);
    assert.ok(!menu.some((m) => m.id === 'done'));
    assert.equal(stillDone(agent, new Date().toISOString()), false);
  }
  assert.equal(snoozeChoices(item('merge')).length, 4);
});

// ── Actions and decision sources (criteria 17, 21, 43, 56, 58) ──

test('DECISION_SOURCES covers every task in NEXT_UP_ORDER, and holds nothing else', () => {
  const tasks = allTasks();

  assert.deepEqual(tasks.filter((t) => !DECISION_SOURCES[t]), []);
  assert.deepEqual(Object.keys(DECISION_SOURCES).filter((t) => !tasks.includes(t)), []);
  for (const [task, source] of Object.entries(DECISION_SOURCES)) {
    assert.ok(source.view && source.focus, `${ task } has no view or focus`);
  }
});

test('decisions open their source; starts stay one press; nothing but "Go to the workspace page" leaves My Work', () => {
  const decisions = ['reply-drafts', 'merge', 'needs-reviewers', 'draft-green', 'review-post', 'rerequest', 'behind'];

  // The four one-decision agent prompts answer in the card itself (the designer's §6); their title opens the conversation.
  for (const task of ['agent-question', 'agent-plan', 'agent-permission', 'agent-stopped']) {
    assert.equal(TASKS[task].primary.inline, true, `${ task } answers in place`);
    assert.equal(DECISION_SOURCES[task].view, 'chat');
  }
  const starts = ['review-asked', 'pr-red', 'fix-feedback', 'changes-requested', 'no-pr', 'issue-in-progress', 'jira-bug'];

  for (const task of decisions) {
    assert.equal(TASKS[task].primary.opens, true, `${ task } should open its source`);
  }
  for (const task of starts) {
    assert.equal(TASKS[task].primary.starts, true, `${ task } should start in one press`);
    assert.ok(ACTIONS[TASKS[task].primary.id]?.starts, `${ TASKS[task].primary.id } is not a start in row-actions.mjs`);
  }
  for (const task of allTasks()) {
    const { primary, menu } = nextUpRowActions(item(task, { workspace: 'lte-issue-1', url: 'https://github.com/x', conversation: task.startsWith('agent') ? 'c' : undefined }));
    const leaving = [primary, ...menu].filter((a) => a.leaves);

    assert.deepEqual(leaving.map((a) => a.label), ['Go to the workspace page']);
    assert.equal(menu[menu.length - 1].label, 'Go to the workspace page');
    assert.ok([primary, ...menu].filter((a) => a.id === 'url').every((a) => a.external));
  }
});

test('Address feedback is the one primary for reviewer feedback; reading the comments is in the caret', () => {
  for (const task of ['fix-feedback', 'changes-requested']) {
    const { primary, menu } = nextUpRowActions(item(task, { workspace: 'lte-issue-1' }));

    assert.equal(primary.label, 'Address feedback');
    assert.equal(primary.id, 'address-feedback');
    assert.ok(menu.some((m) => m.label === 'Read the comments'));
    assert.ok(![primary, ...menu].some((a) => /answer the (comments|questions)/i.test(a.label)));
  }
});

test('2.3 drafted replies: Mark 1 good while a draft is unmarked, then Send 2 replies', () => {
  const marked = { id: 1, status: 'approved' };
  const unmarked = { id: 2, status: 'pending' };

  assert.equal(nextUpRowActions(item('reply-drafts', { data: { drafts: [marked, unmarked] } })).primary.label, 'Mark 1 good');
  assert.equal(nextUpRowActions(item('reply-drafts', { data: { drafts: [marked, { ...unmarked, status: 'approved' }] } })).primary.label, 'Send 2 replies');
});

test('3.1 red: flakes only makes the primary "Rerun flaky checks"; otherwise "Fix CI" and the failing check in the caret', () => {
  assert.equal(nextUpRowActions(item('pr-red', { data: { verdict: { flakesOnly: true } } })).primary.label, 'Rerun flaky checks');
  const red = nextUpRowActions(item('pr-red', { data: { verdict: { flakesOnly: false } } }));

  assert.equal(red.primary.label, 'Fix CI');
  assert.ok(red.menu.some((m) => m.label === 'Read the failing check'));
});

test('every write a decision makes asks first (row-actions.mjs confirm)', () => {
  for (const id of CONFIRMED) {
    assert.equal(ACTIONS[id]?.confirm, true, `${ id } does not confirm`);
  }
});

test('a PR with no workspace opens its PR view for "the change"; a drawer agent opens its conversation', () => {
  const at = (source) => ({ view: source.view, focus: source.focus });

  assert.deepEqual(at(sourceOf(item('no-pr'))), { view: 'pr', focus: 'tab:files' });
  assert.deepEqual(at(sourceOf(item('no-pr', { workspace: 'lte-issue-1' }))), { view: 'change', focus: 'files' });
  assert.equal(sourceOf(item('agent-question', { conversation: 'c', cls: 'other' })).view, 'chat');
});

// ── Nothing runs without a press (criteria 15, 30, 31) ──

test('the press guard: only a press a person made counts; a timer or a watcher has none', async() => {
  const { pressed, NOT_PRESSED } = await import('../home/next-up-press.mjs');

  assert.equal(pressed({ type: 'click', isTrusted: true }), true);
  assert.equal(pressed({ type: 'keydown', isTrusted: true }), true);
  assert.equal(pressed({ type: 'click', isTrusted: false }), false, 'a click made by script');
  assert.equal(pressed(null), false, 'called from a timer or a watcher');
  assert.equal(pressed({ type: 'focus', isTrusted: true }), false);
  assert.equal(NOT_PRESSED.ok, false);
});

test('every Next up runner refuses without a press, and every start asks the setup gate before anything', () => {
  const run = fs.readFileSync(path.join(here, '..', 'home', 'next-up-run.ts'), 'utf8');
  const runners = [...run.matchAll(/export async function (\w+)\(([^)]*)\)/g)];

  assert.deepEqual(runners.map((m) => m[1]), ['startNextUp', 'decideNextUp', 'markDraftsNextUp', 'markNextUp', 'undoDoneNextUp', 'unsnoozeNextUp', 'fixStuckNextUp']);
  for (const [, name] of runners) {
    const body = run.slice(run.indexOf(`export async function ${ name }(`));

    assert.match(body.slice(0, 400), /\{\n\s+if \(!pressed\(press\)\) \{\n\s+return NOT_PRESSED;\n\s+\}/, `${ name } checks the press first`);
  }
  const start = run.slice(run.indexOf('export async function startNextUp('), run.indexOf('export async function decideNextUp('));

  assert.match(start, /if \(\(ACTIONS as Record<string, \{ starts\?: boolean \}>\)\[id\]\?\.starts && !\(await requireSetup\(needsOf\(id\) as never, whyOf\(id, item\)\)\)\) \{\n\s+return \{ ok: false, cancelled: true \};/);
  assert.ok(start.indexOf('requireSetup(') < start.indexOf('switch (id)'), 'the gate comes before any start');
  // The widget and the modal hand the runners the press they heard, never a stored one or none.
  for (const file of ['components/home/widgets/NextUpWidget.vue', 'components/home/next-up/NextUpSource.vue']) {
    const text = fs.readFileSync(path.join(here, '..', file), 'utf8');

    for (const call of text.match(/(startNextUp|decideNextUp|markNextUp|unsnoozeNextUp|markDraftsNextUp|fixStuckNextUp)\([^)]*\)/g) || []) {
      assert.match(call, /pressNow\(\)|, press[,)]/, `${ file }: ${ call }`);
    }
    assert.doesNotMatch(text, /setInterval\(|setTimeout\([^)]*(startNextUp|decideNextUp|markNextUp|markDraftsNextUp)/);
  }
  // Opening the list writes nothing: the data module only reads.
  const data = fs.readFileSync(path.join(here, '..', 'home', 'next-up-data.ts'), 'utf8');

  assert.doesNotMatch(data, /method: '(POST|PUT|PATCH|DELETE)'|patchPrefs|sendReplyDrafts|mergePr|startDiscussion/);
});

// ── Since your last review (criterion 63): the range preset and the comments filter ──

test('since your last review: the commits after its commit, else after its time; others\' words after it', async() => {
  const { sinceReviewOf, saidSinceReview, filterEntries } = await import('../components/pr/pr-view.mjs');
  const commits = ['W', 'X', 'A', 'B', 'C', 'D', 'E', 'F'].map((sha, i) => ({ sha, date: `2026-11-2${ i < 2 ? 0 : 2 }T0${ i }:00:00Z` }));
  const reviews = [{ author: 'Me', submittedAt: '2026-11-21T00:00:00Z', commitId: 'X' }, { author: 'other', submittedAt: '2026-11-26T00:00:00Z' }];
  const since = sinceReviewOf({ reviews, commits, viewer: 'me' });

  assert.deepEqual(since.shas, ['A', 'B', 'C', 'D', 'E', 'F'], 'exactly A to F: after the reviewed commit');
  // With no commit, the time is used.
  assert.deepEqual(sinceReviewOf({ reviews: [{ author: 'me', submittedAt: '2026-11-21T00:00:00Z' }], commits, viewer: 'me' }).shas, ['A', 'B', 'C', 'D', 'E', 'F']);
  const entries = [
    { key: 't:1', kind: 'thread', at: '2026-11-20T00:00:00Z', lastAt: '2026-11-22T00:00:00Z', lastWho: 'reviewer' },
    { key: 't:2', kind: 'thread', at: '2026-11-20T00:00:00Z', lastAt: '2026-11-20T05:00:00Z', lastWho: 'reviewer' },
    { key: 't:3', kind: 'discussion', at: '2026-11-22T00:00:00Z', lastAt: '2026-11-23T00:00:00Z', lastWho: 'me' },
    { key: 'l:4', kind: 'local', at: '2026-11-25T00:00:00Z' },
  ];

  assert.deepEqual(saidSinceReview(entries, since).map((e) => e.key), ['t:1'], 'only others\' comments after the review');
  assert.deepEqual(filterEntries(entries, 'since-review', since).map((e) => e.key), ['t:1']);
  assert.equal(sinceReviewOf({ reviews: [], commits, viewer: 'me' }), null);
});

test('every decision source lists the context A7.2 asks for, each a view and a place in it, and an agent\'s first is its conversation', () => {
  for (const [task, source] of Object.entries(DECISION_SOURCES)) {
    assert.ok(Array.isArray(source.context) && source.context.length, `${ task } has context`);
    for (const c of source.context) {
      assert.ok(c.id && c.label && c.view && c.focus, `${ task }: ${ JSON.stringify(c) }`);
    }
  }
  assert.deepEqual(DECISION_SOURCES['review-asked'].context.map((c) => c.id), ['summary', 'ci', 'files', 'reviewers']);
  assert.deepEqual(DECISION_SOURCES['fix-feedback'].context.map((c) => c.id).slice(0, 3), ['threads', 'drafts', 'since']);
  assert.deepEqual(DECISION_SOURCES['pr-red'].context.map((c) => c.id).slice(0, 2), ['ci', 'files']);
  assert.ok(DECISION_SOURCES.merge.context.some((c) => c.id === 'approvals'));
  assert.ok(DECISION_SOURCES['review-response'].context.some((c) => c.id === 'since') && DECISION_SOURCES['review-response'].context.some((c) => c.id === 'comments'));
  assert.equal(DECISION_SOURCES['agent-question'].context[0].view, 'chat');
});

test('a card\'s excerpt is plain text on one line: links become their words, emphasis goes', async() => {
  const { plainLine } = await import('../next-up.mjs');

  assert.equal(plainLine('I opened draft PR [rancher/dashboard#19929](https://github.com/x) and **Test:** posted\n- item `x`'), 'I opened draft PR rancher/dashboard#19929 and Test: posted item x');
});

test('one ordered list: the first two rows of the grid, extended until every waiting agent shows', async() => {
  const { visibleCount } = await import('../next-up.mjs');
  const make = (tasks) => tasks.map((task, n) => ({ task, key: `k${ n }` }));
  const work = make(['review-asked', 'pr-red', 'merge', 'thin', 'behind', 'dependabot', 'my-task', 'conflicts']);

  assert.equal(visibleCount(work, 3), 6, 'two rows at three across');
  assert.equal(visibleCount(work, 4), 8, 'two rows at four across, capped at what there is');
  assert.equal(visibleCount(work, 1), 2, 'a phone: two cards');
  assert.equal(visibleCount([], 3), 0);
  // A drawer agent asking, ranked last (group 6), still shows: the visible set grows to reach it.
  const withAgent = [...work, ...make(['merge', 'agent-question'])];

  assert.equal(visibleCount(withAgent, 3), withAgent.length);
  // An errored agent is not one answer away, so it does not extend the set.
  assert.equal(visibleCount([...work, ...make(['agent-stuck'])], 3), 6);
});

test('idle drawer agents do not stretch Next up; a drawer agent asking and every work agent do', async() => {
  const { visibleCount } = await import('../next-up.mjs');
  const idle = Array.from({ length: 20 }, (_, n) => ({ task: 'agent-stopped', cls: 'other', key: `d${ n }` }));
  const work = Array.from({ length: 10 }, (_, n) => ({ task: 'merge', cls: 'work', key: `w${ n }` }));

  assert.equal(visibleCount([...work, ...idle], 3), 6);
  assert.equal(visibleCount([...work, { task: 'agent-question', cls: 'other', key: 'ask' }], 3), 11);
  assert.equal(visibleCount([{ task: 'agent-stopped', cls: 'work' }, ...work.slice(0, 7), { task: 'agent-stopped', cls: 'work' }], 3), 9);
});
