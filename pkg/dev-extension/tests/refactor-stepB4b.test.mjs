// Step B4b of the data-model refactor: My Work's queues from dev-api, and the browser stops calling
// GitHub (proposed-model.md §6, step 16; docs/data-model/refactor-plan.md, step B).
//
// What is pinned here:
//   - the grouping: the events poll's whole read of each item, with the fields a row draws, folded
//     into its snapshot (myWorkShow) and assembled into My Work's sections by the poll's own four
//     searches (myWorkQueue), against fixtures - the order, the request winning over the review, no
//     own pull request among the reviews, issues only among the assigned, the board statuses, the
//     checks deduplicated, the failing runs, what is missing said rather than dropped;
//   - the ranking: My Work and Focus build priorityQueue's input with one rankInputs, and the weights
//     are passed, not left in the module for the next caller;
//   - the routes against fakes: the side reads and the pickers with their caches, the live reads'
//     allowlist, the Jira queue's minute, a page's write pulling the poll forward, and an issue's board
//     status set by external-services-api (version 4; an older one is the 503 that says so);
//   - the push: a moved queue reaches a watching page, an unmoved one sends nothing;
//   - the browser's remaining GitHub call sites: none but Settings';
//   - the stale and unavailable states, so an unreadable queue is never an empty one;
//   - the versions, the hashed seed files, and both size budgets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  MY_WORK_QUEUE_SHAPE, MY_WORK_SHOW_VERSION, MY_WORK_SETS, MY_WORK_SIDE_MS, MY_WORK_SIDE_RETRY_MS, MY_WORK_LATE_MS, MY_WORK_PICKER_MS,
  MY_WORK_POOL_QUERY, MY_WORK_BOARDS_QUERY, myWorkTrackedQuery, myWorkChecks, myWorkRuns, myWorkShow, myWorkShowStale, myWorkIssueOf,
  myWorkBoardsOf, myWorkBoardsError, myWorkPollState, myWorkQueue, myWorkReads, myWorkReadPath,
} from '../dev-api/my-work-queue.mjs';
import {
  githubRound, itemsToRead, watchQueries, GITHUB_NODES_QUERY,
} from '../dev-api/automation-events.mjs';
import {
  JIRA_QUEUE_CATEGORIES, jiraQueueCategories, jiraQueueRead, jiraQueueFrom, jiraQueueSearchPath,
} from '../jira-queue.mjs';
import {
  MY_WORK_QUEUE_PATH, queueTrouble, queueStanding, workOfQueue, scopeWork,
} from '../my-work-standing.mjs';
import { newsOf } from '../dev-api/news.mjs';
import { HUB_LINGER_MS, hubReadIn } from '../dev-api/hub-pace.mjs';
import {
  githubService, ghIssueStatusMove, GH_ISSUE_STATUS_WANTED, GH_SERVICE_VERSION,
} from '../ext-api/github-service.mjs';
import { EXT_HTTP_VERSION } from '../ext-api/ext-http.mjs';
import { b4bShare, B4B_SCATTERED, B4A_DEV_API } from './b4b-share.mjs';
import { b4cShare, B4C_SCATTERED } from './b4c-share.mjs';
import { c3Share, C3_SCATTERED } from './c3-share.mjs';
import { c4Share, C4_SCATTERED } from './c4-share.mjs';
import { c4bShare, C4B_SCATTERED } from './c4b-share.mjs';
import { c5Share, C5_SCATTERED } from './c5-share.mjs';
import { step9Share, STEP9_SCATTERED } from './step9-share.mjs';
import { step10Share, STEP10_SCATTERED } from './step10-share.mjs';
import { step11Share, STEP11_SCATTERED } from './step11-share.mjs';
import { step12Share, STEP12_SCATTERED } from './step12-share.mjs';
import { step13Share, STEP13_SCATTERED } from './step13-share.mjs';
import { step14Share, STEP14_SCATTERED } from './step14-share.mjs';
import { step17Share, STEP17_SCATTERED } from './step17-share.mjs';
import { step21Share, STEP21_SCATTERED } from './step21-share.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { EXT_OPENAPI } from '../ext-api/ext-openapi.mjs';
import {
  extServicesClient, EXT_SERVICES_VERSION, EXT_SERVICES_SINCE,
} from '../dev-api/external-services.mjs';

// priority.ts is TypeScript whose imports are types and one .mjs, so Node strips its types and runs it.
const { priorityQueue, rankInputs, weightOf, manualTaskItem } = await import('../priority.ts');

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const server = read('dev-api/server.mjs');

/** Server source from `from` up to (not including) `to`. */
function between(from, to, source = server) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);

  assert.ok(start >= 0 && end > start, `${ from } .. ${ to }`);

  return source.slice(start, end);
}

/** One top-level function of a source, from its first line to the `}` that closes it. */
function slice(head, source = server) {
  const start = source.indexOf(head);

  assert.ok(start >= 0, `the source has ${ head }`);

  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}

/** Code from server.mjs, run with what it names handed in. */
function built(stubs, code, names) {
  const keys = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...keys, `${ code }\nreturn { ${ names.join(', ') } };`)(...keys.map((k) => stubs[k]));
}

const shipped = (file, name) => {
  const text = read(file);
  const line = text.split('\n').find((l) => l.startsWith(`export const ${ name } = `));

  return JSON.parse(line.slice(`export const ${ name } = `.length).replace(/;\s*$/, ''));
};

const failure = (status, message) => Object.assign(new Error(message), { status });
const flush = async() => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};
/** Until everything already started has run its course: a macrotask runs after every microtask queued. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

// ── Fixtures: the events poll's whole read of each item ────────────────────────────────────────
//
// One person, `me`. Pull requests #1-#4 and #7 in o/r, issues o/r#10 and x/y#5. What each search
// found is `MEMBERS`, in the order GitHub gave it; #2 is in both review sets (reviewed, then asked
// again), #4 is the person's own and turns up among the reviewed (a search's slip the queue must not
// repeat), and #7 is a pull request assigned to them, which is not an issue.

const ME = 'me';
const T0 = '2026-11-14T10:00:00Z';
const conn = (list) => ({ nodes: list });
const run = (name, conclusion, at, id = 0) => ({
  __typename: 'CheckRun', name, conclusion, startedAt: at, completedAt: conclusion ? at : null, checkSuite: { workflowRun: id ? { databaseId: id, url: `https://github.com/o/r/actions/runs/${ id }` } : null },
});
const head = (contexts, committedDate = '2026-11-12T00:00:00Z') => conn([{ commit: { committedDate, statusCheckRollup: { state: 'X', contexts: { totalCount: contexts.length, nodes: contexts } } } }]);

function prNode(n, over = {}) {
  return {
    __typename:              'PullRequest',
    id:                      `PR_${ n }`,
    number:                  n,
    title:                   `Pull ${ n }`,
    url:                     `https://github.com/o/r/pull/${ n }`,
    state:                   'OPEN',
    body:                    'b',
    bodyText:                'What it does, in a line.',
    lastEditedAt:            null,
    updatedAt:               `2026-11-13T0${ n }:00:00Z`,
    createdAt:               `2026-11-0${ n }T00:00:00Z`,
    repository:              { nameWithOwner: 'o/r' },
    author:                  { login: 'alice' },
    labels:                  conn([]),
    assignees:               conn([]),
    comments:                conn([{ id: `C${ n }`, url: '', body: 'hi', createdAt: '2026-11-10T00:00:00Z', author: { login: 'bob' } }]),
    isDraft:                 false,
    merged:                  false,
    headRefOid:              `head${ n }`,
    headRefName:             `b${ n }`,
    baseRefName:             'main',
    reviewRequests:          conn([]),
    reviews:                 conn([]),
    reviewThreads:           conn([]),
    commits:                 conn([{ commit: { oid: `head${ n }`, messageHeadline: 'x', committedDate: '2026-11-11T00:00:00Z', author: { name: 'a', user: { login: 'alice' } }, statusCheckRollup: { state: 'SUCCESS' } } }]),
    reviewDecision:          'REVIEW_REQUIRED',
    changedFiles:            3,
    additions:               10,
    deletions:               2,
    closingIssuesReferences: conn([]),
    latestReviews:           conn([]),
    myWorkHead:              head([]),
    ...over,
  };
}

function issueNode(n, repo = 'o/r', over = {}) {
  return {
    __typename:    'Issue',
    id:            `I_${ repo }_${ n }`,
    number:        n,
    title:         `Issue ${ n }`,
    url:           `https://github.com/${ repo }/issues/${ n }`,
    state:         'OPEN',
    body:          '',
    lastEditedAt:  null,
    updatedAt:     T0,
    createdAt:     '2026-10-01T00:00:00Z',
    repository:    { nameWithOwner: repo },
    author:        { login: 'carol' },
    labels:        conn([{ name: 'bug' }]),
    assignees:     conn([{ login: ME }]),
    comments:      conn([]),
    stateReason:   null,
    milestone:     null,
    timelineItems: conn([]),
    ...over,
  };
}

const NODES = [
  // Asked of the person and of a team; a check that went red and was re-run green; it closes #10.
  prNode(1, {
    reviewRequests:          conn([{ requestedReviewer: { __typename: 'User', login: ME } }, { requestedReviewer: { __typename: 'Team', name: 'ui' } }]),
    closingIssuesReferences: conn([{ number: 10, url: 'https://github.com/o/r/issues/10' }]),
    myWorkHead:              head([run('build', 'FAILURE', '2026-11-12T01:00:00Z', 900), run('build', 'SUCCESS', '2026-11-12T02:00:00Z', 901), { __typename: 'StatusContext', context: 'ci/x', state: 'SUCCESS', createdAt: '2026-11-12T01:00:00Z' }]),
  }),
  // Reviewed by the person, pushed since, and asked again.
  prNode(2, {
    reviewRequests: conn([{ requestedReviewer: { __typename: 'User', login: ME } }]),
    latestReviews:  conn([{ author: { login: ME }, submittedAt: '2026-11-11T12:00:00Z' }, { author: { login: 'zed' }, submittedAt: '2026-11-11T13:00:00Z' }]),
    reviewDecision: 'CHANGES_REQUESTED',
    myWorkHead:     head([run('unit', null, '2026-11-13T00:00:00Z')], '2026-11-13T00:00:00Z'),
  }),
  // Reviewed, red in two workflows, three failing jobs.
  prNode(3, {
    latestReviews: conn([{ author: { login: 'Me' }, submittedAt: '2026-11-12T12:00:00Z' }]),
    myWorkHead:    head([run('a', 'FAILURE', '2026-11-12T03:00:00Z', 700), run('b', 'TIMED_OUT', '2026-11-12T03:00:00Z', 700), run('c', 'CANCELLED', '2026-11-12T03:00:00Z', 701), run('d', 'SUCCESS', '2026-11-12T03:00:00Z', 702)]),
  }),
  // The person's own: a draft with no reviewer and a description of nothing.
  prNode(4, {
    author: { login: ME }, isDraft: true, bodyText: '', reviewDecision: '', changedFiles: null,
  }),
  // A pull request assigned to them: in `assigned`, and not an issue.
  prNode(7, { assignees: conn([{ login: ME }]) }),
  issueNode(10, 'o/r', {
    labels:        conn(Array.from({ length: 12 }, (_, i) => ({ name: `l${ i }` }))),
    milestone:     { title: '2.14', url: 'https://github.com/o/r/milestone/3', dueOn: '2026-12-01T00:00:00Z' },
    timelineItems: conn([
      { createdAt: '2026-10-02T00:00:00Z', assignee: { login: ME } },
      { createdAt: '2026-10-03T00:00:00Z', assignee: { login: 'other' } },
      { createdAt: '2026-10-05T00:00:00Z', assignee: { login: ME } },
    ]),
  }),
  issueNode(5, 'x/y'),
];

const MEMBERS = {
  assigned:  ['I_o/r_10', 'PR_7', 'I_x/y_5'],
  requested: ['PR_2', 'PR_1'],
  reviewed:  ['PR_2', 'PR_3', 'PR_4'],
  authored:  ['PR_4'],
};

/** What pollGithubEvents keeps: the snapshot githubRound makes, and the fields a row draws beside it. */
function polled(nodes = NODES, members = MEMBERS, before = null) {
  const hints = {};

  for (const [set, ids] of Object.entries(members)) {
    for (const id of ids) {
      hints[id] = { ...(hints[id] || {}), [set === 'reviewed' ? 'reviewed' : set]: true };
    }
  }
  const round = githubRound(before || { items: {}, baselined: false }, nodes, { me: ME, now: T0, hints });

  for (const node of nodes) {
    if (round.items[node.id]) {
      round.items[node.id] = { ...round.items[node.id], show: myWorkShow(node, ME) };
    }
  }

  return {
    items: round.items, baselined: true, sets: round.sets, polledAt: T0, login: ME, members,
  };
}

const STATUS_OK = {
  ok: true, error: '', at: T0, counts: { assigned: 3, requested: 2, reviewed: 3, authored: 1, workspaces: 0 }, login: ME,
};
const NOW = Date.parse(T0) + 60_000;
const BOARDS = { map: { 'x/y#5': { name: 'In Progress', color: 'YELLOW', project: 'Board', url: 'https://github.com/orgs/o/projects/1' } }, error: '' };
const POOL = { list: [myWorkIssueOf(issueNode(99, 'rancher/dashboard', { comments: { totalCount: 4 } }))], error: '' };

// ── The grouping ──────────────────────────────────────────────────────────────────────────────

test('the poll reads what a row draws: the display fields are in its whole read, and a team asked is named', () => {
  for (const field of ['reviewDecision', 'changedFiles', 'additions', 'deletions', 'bodyText', 'closingIssuesReferences(first: 1)', 'latestReviews(first: 20)', 'myWorkHead: commits(last: 1)', 'contexts(first: 100)', 'checkSuite { workflowRun { databaseId url } }']) {
    assert.ok(GITHUB_NODES_QUERY.includes(field), field);
  }
  assert.match(GITHUB_NODES_QUERY, /\.\.\. on Issue \{[\s\S]*milestone \{ title url dueOn \}[\s\S]*timelineItems\(last: 20, itemTypes: \[ASSIGNED_EVENT\]\)/);
  assert.match(GITHUB_NODES_QUERY, /requestedReviewer \{ __typename \.\.\. on User \{ login \} \.\.\. on Team \{ name \} \}/);
  // The four searches are the poll's, unchanged: My Work's sections are exactly these.
  assert.deepEqual(watchQueries(ME), {
    assigned:  'assignee:me is:open archived:false',
    requested: 'user-review-requested:me -author:me is:open is:pr archived:false',
    reviewed:  'reviewed-by:me -author:me is:open is:pr archived:false',
    authored:  'author:me is:open is:pr archived:false',
  });
  assert.deepEqual(MY_WORK_SETS, ['assigned', 'requested', 'reviewed', 'authored']);
});

test('the sections: asked then reviewed, each once, none of the person\'s own; theirs; their issues with board status; the pool', () => {
  const q = myWorkQueue({
    github: polled(), status: STATUS_OK, pool: POOL, boards: BOARDS, now: NOW,
  });

  assert.equal(q.shape, MY_WORK_QUEUE_SHAPE);
  assert.equal(q.login, ME);
  assert.deepEqual(q.poll, { state: 'ok', reason: '' });
  assert.equal(q.checkedAt, T0);
  assert.deepEqual(q.reviewing.map((r) => [r.number, r.reviewRequested]), [[2, true], [1, true], [3, false]], 'the request wins, in the searches\' order; #4 is theirs');
  assert.deepEqual(q.mine.map((r) => r.number), [4]);
  assert.deepEqual(q.issues.map((i) => i.key), ['o/r#10', 'x/y#5'], 'a pull request assigned is not an issue');
  assert.deepEqual(q.unassigned.map((i) => i.key), ['rancher/dashboard#99']);
  assert.deepEqual(q.counts, {
    assigned: 3, requested: 2, reviewed: 3, authored: 1,
  });
  assert.equal(q.missing, 0);
  assert.equal(q.projectStatusError, '');
  assert.equal(q.unassignedError, '');
});

test('a row draws what the page drew: the decision, the closing issue, the size, the checks, the runs, the review, the reviewers', () => {
  const q = myWorkQueue({
    github: polled(), status: STATUS_OK, pool: POOL, boards: BOARDS, now: NOW,
  });
  const byNumber = Object.fromEntries([...q.reviewing, ...q.mine].map((r) => [r.number, r]));

  assert.deepEqual(byNumber[1], {
    key:             'o/r#1',
    number:          1,
    url:             'https://github.com/o/r/pull/1',
    title:           'Pull 1',
    repo:            'o/r',
    author:          'alice',
    draft:           false,
    stat:            { files: 3, added: 10, removed: 2 },
    approved:        false,
    reviewDecision:  'REVIEW_REQUIRED',
    // Since 2026-11-27, for Next up's conflict and behind tasks; '' where the fixture's GitHub says nothing.
    mergeState:      '',
    issue:           { number: 10, url: 'https://github.com/o/r/issues/10' },
    // The red run was superseded by its green re-run, so it is not counted.
    checks:          {
      state: 'SUCCESS', failing: 0, pending: 0, total: 2,
    },
    runs:            [],
    createdAt:       '2026-11-01T00:00:00Z',
    updatedAt:       '2026-11-13T01:00:00Z',
    pushedAt:        '2026-11-12T00:00:00Z',
    reviewedAt:      '',
    // Since 2026-11-27: the person's own review's side, from their reviews (rancher/security-ui-exts#867).
    myReviewState:   '',
    // Since 2026-11-28: read with the current show, so its empty review is a "never reviewed".
    fresh:           true,
    reviewRequested: true,
    commentedAt:     '2026-11-10T00:00:00Z',
    reviewers:       [ME, 'ui'],
    body:            'What it does, in a line.',
  });
  assert.equal(byNumber[2].reviewedAt, '2026-11-11T12:00:00Z', 'their own latest review, not another\'s');
  assert.equal(byNumber[2].pushedAt, '2026-11-13T00:00:00Z');
  assert.deepEqual(byNumber[2].checks, {
    state: 'PENDING', failing: 0, pending: 1, total: 1,
  });
  assert.equal(byNumber[3].reviewedAt, '2026-11-12T12:00:00Z', 'a login compared without case');
  assert.deepEqual(byNumber[3].checks, {
    state: 'FAILURE', failing: 3, pending: 0, total: 4,
  });
  assert.deepEqual(byNumber[3].runs.map((r) => r.id), [700, 701], 'one rerun per workflow run');
  assert.equal(byNumber[4].stat, null, 'no size from GitHub is null, not zero');
  assert.equal(byNumber[4].draft, true);
  assert.equal(byNumber[4].body, '');

  const [ten, five] = q.issues;

  assert.deepEqual(ten, {
    key:           'o/r#10',
    number:        10,
    url:           'https://github.com/o/r/issues/10',
    title:         'Issue 10',
    repo:          'o/r',
    labels:        ['l0', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9'],
    createdAt:     '2026-10-01T00:00:00Z',
    milestone:     '2.14',
    milestoneUrl:  'https://github.com/o/r/milestone/3',
    milestoneDue:  '2026-12-01T00:00:00Z',
    assignedAt:    '2026-10-05T00:00:00Z',
    projectStatus: null,
  });
  assert.deepEqual(five.projectStatus, BOARDS.map['x/y#5']);
});

test('the checks and runs on their own: no rollup is null; a status is pending until it says otherwise', () => {
  assert.equal(myWorkChecks(null), null);
  assert.deepEqual(myWorkChecks({ contexts: conn([{ __typename: 'StatusContext', context: 's', state: 'PENDING', createdAt: 'a' }, { __typename: 'StatusContext', context: 't', state: 'ERROR', createdAt: 'a' }]) }), {
    state: 'FAILURE', failing: 1, pending: 1, total: 2,
  });
  assert.deepEqual(myWorkRuns({ contexts: conn([run('x', 'STARTUP_FAILURE', 'a', 5), run('y', 'FAILURE', 'a')]) }), [{ id: 5, url: 'https://github.com/o/r/actions/runs/5' }]);
});

test('what is missing is said: an item not read whole yet is drawn and counted, one not held at all is counted', () => {
  const github = polled();

  delete github.items.PR_3.show;
  github.members = { ...MEMBERS, reviewed: [...MEMBERS.reviewed, 'PR_GONE'], assigned: [...MEMBERS.assigned, 'I_GONE'] };
  const q = myWorkQueue({
    github, status: STATUS_OK, pool: POOL, boards: BOARDS, now: NOW,
  });

  assert.ok(q.reviewing.some((r) => r.number === 3 && r.title === 'Pull 3' && r.author === ''), 'drawn from what the snapshot has');
  assert.equal(q.missing, 3, 'one without its fields, two not held');
  assert.equal(myWorkShowStale(github.items.PR_3), true);
  assert.equal(myWorkShowStale(github.items.PR_1), false);
  assert.equal(github.items.PR_1.show.v, MY_WORK_SHOW_VERSION);
});

test('the poll reads whole, once, every item held without the fields; and that is not "moved"', () => {
  const held = polled().items;

  delete held.PR_1.show;
  const light = NODES.map((n) => ({
    id: n.id, updatedAt: held[n.id].updatedAt, headRefOid: n.headRefOid, commits: conn([{ commit: { statusCheckRollup: { state: held[n.id].checks } } }]),
  }));

  assert.deepEqual(itemsToRead(held, light), [], 'nothing moved');
  assert.deepEqual(itemsToRead(held, light, { reread: myWorkShowStale }), ['PR_1'], 'the one without its fields is read');
  const poll = slice('async function pollGithubEvents(');

  assert.match(poll, /const ids = itemsToRead\(held\.items, light\.nodes, \{ full, reread: myWorkShowStale \}\);/);
  assert.match(poll, /const moved = new Set\(itemsToRead\(held\.items, light\.nodes\)\);/, 'a fill-in read moves no workspace and marks nothing');
  assert.match(poll, /round\.items\[node\.id\] = \{ \.\.\.round\.items\[node\.id\], show: myWorkShow\(node, me\) \};/);
  assert.match(poll, /members: Object\.fromEntries\(MY_WORK_SETS\.map\(\(set\) => \[set, light\.order\?\.\[set\] \|\| \[\]\]\)\)/);
});

test('each set keeps its search\'s order, across pages, each item once', async() => {
  const page1 = {
    assigned:  { issueCount: 2, nodes: [{ id: 'B' }, { id: 'A' }], pageInfo: { hasNextPage: false } },
    requested: { issueCount: 3, nodes: [{ id: 'C' }, { id: 'B' }], pageInfo: { hasNextPage: true, endCursor: 'x' } },
    reviewed:  { issueCount: 0, nodes: [], pageInfo: { hasNextPage: false } },
    authored:  { issueCount: 1, nodes: [{ id: 'C' }], pageInfo: { hasNextPage: false } },
  };
  const { lightGithubRead } = built({
    watchQueries,
    GITHUB_LIGHT_QUERY:      'Q',
    GITHUB_LIGHT_PAGE_QUERY: 'P',
    GITHUB_LIGHT_FIELDS:     'F',
    graphqlPartial:          async(query) => (query === 'Q' ? { data: page1 } : { data: { page: { nodes: [{ id: 'D' }, { id: 'C' }], pageInfo: { hasNextPage: false } } } }),
    workspaceItems:          () => [],
  }, slice('async function lightGithubRead('), ['lightGithubRead']);
  const light = await lightGithubRead(ME);

  assert.deepEqual(light.order, {
    assigned: ['B', 'A'], requested: ['C', 'B', 'D'], reviewed: [], authored: ['C'],
  });
  assert.equal(light.counts.requested, 3);
});

test('where the poll stands: never, waiting, failing, late, ok - and no clock in the reason, so a frame is not news for time alone', () => {
  assert.equal(myWorkPollState({}, '', null, NOW).state, 'never');
  assert.match(myWorkPollState({ ok: false, error: 'No GitHub token, or GitHub would not say whose it is.' }, '', null, NOW).reason, /No GitHub token/);
  assert.deepEqual(myWorkPollState({ ok: true, waiting: 'external-services-api is not answering' }, T0, MEMBERS, NOW), { state: 'waiting', reason: 'external-services-api is not answering' });
  assert.deepEqual(myWorkPollState({ ok: false, error: 'GitHub 502', waiting: '' }, T0, MEMBERS, NOW), { state: 'failing', reason: 'GitHub 502' });
  assert.equal(myWorkPollState(STATUS_OK, T0, MEMBERS, Date.parse(T0) + MY_WORK_LATE_MS + 1).state, 'late');
  assert.deepEqual(myWorkPollState(STATUS_OK, T0, MEMBERS, NOW), { state: 'ok', reason: '' });
  // A failure clears the wait before it, so `waiting` is only ever the latest word.
  assert.match(slice('async function pollGithubEvents('), /ok: false, error: String\(e\?\.message \|\| e\)\.slice\(0, 300\), waiting: '', at:/);
  // checkedAt moves on every poll and is not news; the rest of a quiet poll's answer does not move.
  const a = myWorkQueue({
    github: polled(), status: STATUS_OK, pool: POOL, boards: BOARDS, now: NOW,
  });
  const b = myWorkQueue({
    github: { ...polled(), polledAt: '2026-11-14T10:03:00Z' }, status: { ...STATUS_OK, at: '2026-11-14T10:03:00Z' }, pool: POOL, boards: BOARDS, now: NOW + 180_000,
  });

  assert.notEqual(JSON.stringify(a), JSON.stringify(b));
  assert.equal(newsOf(a), newsOf(b));
});

test('the side reads\' answers: the pool as issues, the board statuses by key, a missing scope by name', () => {
  assert.match(MY_WORK_POOL_QUERY, /repo:rancher\/dashboard is:open is:issue no:assignee archived:false sort:created-desc/);
  assert.match(MY_WORK_BOARDS_QUERY, /is:open is:issue assignee:@me archived:false/);
  assert.deepEqual(myWorkBoardsOf({
    issues: conn([
      { number: 5, repository: { nameWithOwner: 'x/y' }, projectItems: conn([{ project: { title: 'A', url: 'u' }, fieldValueByName: null }, { project: { title: 'B', url: 'v' }, fieldValueByName: { name: 'Review', color: 'BLUE' } }]) },
      { number: 6, repository: { nameWithOwner: 'x/y' }, projectItems: conn([]) },
    ]),
  }), {
    'x/y#5': {
      name: 'Review', color: 'BLUE', project: 'B', url: 'v',
    },
  });
  assert.equal(myWorkBoardsError('Your token has not been granted the required scopes to execute this query. The \'projectItems\' field requires one of the following scopes: [\'read:project\']'), 'The GitHub token needs the read:project scope to show board status.');
  assert.match(myWorkBoardsError('boom'), /^Board status unavailable: boom/);
  assert.match(myWorkTrackedQuery([3, 12]), /i3: issue\(number: 3\) \{ \.\.\.tracked \}\n\s+i12: issue\(number: 12\)/);
});

// ── The ranking ───────────────────────────────────────────────────────────────────────────────

const STATUSES = {
  'lte-pr-3': {
    kind: 'review', stage: 'findings', pr: 3, round: 1, agent: 'idle', title: 'Pull 3', links: [{ label: 'PR #3', url: 'https://github.com/o/r/pull/3' }],
  },
  scratch: {
    kind: 'other', stage: '', pr: 0, round: 1, agent: 'none', title: 'Scratch', links: [],
  },
};

function sources(over = {}) {
  const q = myWorkQueue({
    github: polled(), status: STATUS_OK, pool: POOL, boards: BOARDS, now: NOW,
  });

  return {
    work:       workOfQueue(q),
    statuses:   STATUSES,
    workspaces: [{ name: 'lte-pr-3' }, 'scratch'],
    dependabot: { groups: [{ slug: 'ghsa-1', ghsaId: 'GHSA-1', severity: 'high', packages: ['x'], prs: [] }], prs: [{ number: 50, packageName: 'y', fromVersion: '1', toVersion: '2', ci: { failing: 0, pending: 0 } }] },
    botReviews: {},
    repo:       'rancher/dashboard',
    agentOf:    (name) => (name === 'scratch' ? 'input' : STATUSES[name]?.agent || 'none'),
    ...over,
  };
}

test('one ranking: rankInputs over the queue\'s work, the stages, the agents as they are now, the advisories and the bumps', () => {
  const ranked = priorityQueue(rankInputs(sources()));

  assert.deepEqual(ranked.map((i) => [i.key, i.rule, i.score]), [
    ['ws:scratch', 'agent-question', 100],
    ['ws:lte-pr-3', 'review-findings', 90],
    ['pr:o/r#2', 'reviewing-pushed', 58],
    ['pr:o/r#1', 'reviewing-asked', 56],
    ['issue:x/y#5', 'issue-started', 48],
    ['mine:o/r#4', 'mine-draft-green', 40],
    ['alert:ghsa-1', 'advisory-high', 32],
    ['pool:unassigned', 'pick-up', 20],
    ['bot:50', 'bot-green', 15],
  ]);
  const keys = ranked.map((i) => i.key);

  assert.equal(keys[0], 'ws:scratch', 'the agent read at ranking time: a question outranks everything');
  assert.ok(keys.includes('ws:lte-pr-3') && !keys.includes('pr:o/r#3'), 'a workspace speaks for its pull request, once');
  assert.ok(keys.indexOf('pr:o/r#1') < keys.indexOf('alert:ghsa-1'), 'asked by name before a high advisory');
  assert.ok(ranked.find((i) => i.key === 'pr:o/r#2')?.rule === 'reviewing-pushed', 'pushed since the review, and asked again');
  assert.ok(!keys.includes('pr:o/r#7'), 'an assigned pull request is not a review');
});

test('the weights are handed in, not left in the module: one ranking with them does not change the next without', () => {
  const heavy = priorityQueue(rankInputs(sources({ weights: { 'pick-up': 999 } })));

  assert.equal(heavy[0].key, 'pool:unassigned');
  const plain = priorityQueue(rankInputs(sources()));

  assert.equal(plain.find((i) => i.key === 'pool:unassigned').score, 20, 'the next caller is not told the last one\'s weights');
  assert.equal(weightOf('pick-up'), 20);
  assert.equal(weightOf('pick-up', { 'pick-up': 7 }), 7);
  assert.doesNotMatch(read('priority.ts'), /^let weights/m, 'no module state');
  // A manual task is worth what the weights say a manual task is, unless it says itself.
  const task = {
    id: 't1', title: 'Write it up', needs: 'Do it', why: 'you said so', score: Number.NaN, kind: 'signal', url: '', workspace: '', created: T0,
  };

  assert.equal(manualTaskItem(task, { manual: 61 }).score, 61);
  assert.equal(manualTaskItem({ ...task, score: 3 }, { manual: 61 }).score, 3);
  const withTask = priorityQueue(rankInputs(sources({ tasks: [task], weights: { manual: 61 } })));

  assert.ok(withTask.some((i) => i.key === 'manual:t1' && i.score === 61));
});

test('Focus\'s repositories narrow the queue, the pool aside; and both pages rank through rankInputs', () => {
  const only = rankInputs(sources({ repos: ['X/Y'] }));

  assert.deepEqual(only.work.issues.map((i) => i.key), ['x/y#5'], 'compared without case');
  assert.deepEqual(only.work.reviewing, []);
  assert.equal(only.work.unassigned.length, 1, 'the pool is one repository\'s and never scoped');
  const not = rankInputs(sources({ without: ['o/r'] }));

  assert.deepEqual(not.work.mine, []);
  assert.deepEqual(not.work.issues.map((i) => i.key), ['x/y#5']);
  assert.equal(scopeWork(null, ['a/b']), null);

  const focus = read('pages/Focus.vue');
  // My Work's Priority tab is the Next up widget since the editable home: Focus's weights and tasks, and
  // Focus's repositories unless the widget is set to its own.
  const page = read('components/home/widgets/NextUpWidget.vue');

  assert.match(focus, /priorityQueue\(rankInputs\(\{[\s\S]{0,400}agentOf,\n\s+weights:\s+cfg\.weights,\n\s+tasks:\s+cfg\.tasks,\n\s+repos:\s+cfg\.repos,\n\s+without:\s+cfg\.without,/);
  // Since Next up's Order v2 (2026-11-27) its order is next-up.mjs's one table, not Focus's weights (the spec's A4):
  // it keeps Focus's repositories and tasks, and the deck alone ranks through rankInputs.
  assert.match(page, /\.\.\.this\.scope, hideRules: this\.config\.hideRules \|\| \[\]/);
  assert.match(page, /\{ repos: focus\.repos \|\| \[\], without: focus\.without \|\| \[\] \}/);
  assert.match(page, /tasks: this\.data\.focus\?\.tasks \|\| \[\]/);
  assert.doesNotMatch(page, /priorityQueue\(|weights/);
  assert.equal((focus.match(/priorityQueue\(/g) || []).length, 1, 'one call, through rankInputs');
  assert.match(read('focus.ts'), /released\(item, state, agents, config\.weights\)/);
});

// ── The routes, against fakes ─────────────────────────────────────────────────────────────────

/** A clock that moves when told to. */
function clock(start = 1_000_000) {
  let t = start;

  return { now: () => t, advance: (ms) => { t += ms; } };
}

test('the side reads: read first, held five minutes, read again behind what is held, and a change said once', async() => {
  const c = clock();
  const asked = [];
  const changed = [];
  let pool = [issueNode(1, 'rancher/dashboard')];
  const reads = myWorkReads({
    now:     c.now,
    changed: (what) => changed.push(what),
    rest:    async() => [],
    graphql: async(query) => {
      asked.push(query === MY_WORK_POOL_QUERY ? 'pool' : 'boards');
      await flush();

      return query === MY_WORK_POOL_QUERY ? { data: { unassigned: conn(pool) } } : { data: { issues: conn([]) } };
    },
  });

  const [a, b] = await Promise.all([reads.sides(), reads.sides()]);

  assert.deepEqual(asked.sort(), ['boards', 'pool'], 'asked once for two callers');
  assert.deepEqual(a.pool.list.map((i) => i.key), ['rancher/dashboard#1']);
  assert.deepEqual(a, b);
  assert.deepEqual(changed.sort(), ['boards', 'pool']);

  c.advance(MY_WORK_SIDE_MS - 1);
  await reads.sides();
  assert.equal(asked.length, 2, 'held for five minutes');

  pool = [issueNode(2, 'rancher/dashboard'), ...pool];
  c.advance(2);
  const stale = await reads.sides();

  assert.deepEqual(stale.pool.list.map((i) => i.number), [1], 'what is held, at once');
  await settle();
  assert.equal(asked.length, 4, 'and read again behind it');
  assert.deepEqual(changed.filter((w) => w === 'pool').length, 2, 'the pool moved, so it is said');
  assert.equal(changed.filter((w) => w === 'boards').length, 1, 'the boards did not');
  const fresh = await reads.sides();

  assert.deepEqual(fresh.pool.list.map((i) => i.number), [2, 1]);
  await reads.sides({ force: true });
  assert.equal(asked.length, 6, 'a Refresh reads both again and waits');
});

test('a side read that fails is the reason, asked again after a minute; the boards\' scope is said by name', async() => {
  const c = clock();
  let fail = true;
  const reads = myWorkReads({
    now:     c.now,
    rest:    async() => [],
    graphql: async(query) => {
      if (fail) {
        if (query === MY_WORK_BOARDS_QUERY) {
          return { data: { issues: conn([]) }, errors: [{ message: 'requires one of the following scopes: [\'read:project\']' }] };
        }
        throw Object.assign(new Error('external-services-api is not answering'), { unavailable: true });
      }

      return { data: { unassigned: conn([]), issues: conn([]) } };
    },
  });
  const first = await reads.sides();

  assert.match(first.pool.error, /^The unassigned issues could not be read: external-services-api is not answering/);
  assert.equal(first.boards.error, 'The GitHub token needs the read:project scope to show board status.');
  fail = false;
  c.advance(MY_WORK_SIDE_RETRY_MS + 1);
  await reads.sides();
  await settle();
  const again = await reads.sides();

  assert.equal(again.pool.error, '');
  assert.equal(again.boards.error, '');
});

test('the pickers and the tracked issues: held as long as their use allows, asked once for callers together, a failure not held', async() => {
  const c = clock();
  const asked = [];
  let down = false;
  const reads = myWorkReads({
    now:     c.now,
    graphql: async(query, variables) => {
      asked.push(`graphql ${ variables.owner }/${ variables.name }`);

      return { data: { repository: { i3: issueNode(3, 'o/r'), i4: null } } };
    },
    rest: async(apiPath) => {
      asked.push(apiPath);
      if (down) {
        throw failure(502, 'GitHub GET -> 502');
      }
      if (apiPath.startsWith('/repos/o/r/collaborators')) {
        return [{ login: 'alice', avatar_url: 'https://a' }, { login: '' }];
      }
      if (apiPath.startsWith('/search/users')) {
        return { items: [{ login: 'bobby', avatar_url: 'https://b' }] };
      }

      return [{ tag_name: 'v2.13.0', prerelease: false, published_at: 'p' }, { tag_name: 'v2.14.0-rc1', prerelease: true, draft: true }];
    },
  });

  const [one, two] = await Promise.all([reads.collaborators('o/r'), reads.collaborators('o/r')]);

  assert.deepEqual(one, [{ login: 'alice', avatar: 'https://a', from: 'collaborator' }]);
  assert.equal(one, two);
  assert.deepEqual(asked, ['/repos/o/r/collaborators?permission=push&per_page=100']);
  assert.deepEqual(await reads.users('Bob', 8), [{ login: 'bobby', avatar: 'https://b', from: 'search' }]);
  assert.equal(asked[1], `/search/users?q=${ encodeURIComponent('Bob in:login') }&per_page=8`);
  assert.deepEqual(await reads.releases('rancher/rancher', 60), [{ tag: 'v2.13.0', prerelease: false, at: 'p' }], 'drafts left out');
  const tracked = await reads.tracked('o/r', [3, 4]);

  assert.deepEqual(tracked.map((i) => [i.key, i.state]), [['o/r#3', 'OPEN']], 'one that resolves to nothing is left out');
  c.advance(MY_WORK_PICKER_MS - 1);
  await reads.collaborators('o/r');
  assert.equal(asked.filter((a) => a.includes('collaborators')).length, 1, 'ten minutes');
  c.advance(2);
  down = true;
  await assert.rejects(reads.collaborators('o/r'), /502/);
  down = false;
  assert.deepEqual(await reads.collaborators('o/r'), one, 'the failure was not held');
});

test('the live reads a page may ask for, and nothing else', () => {
  for (const ok of ['/repos/o/r/pulls/5', '/repos/o/r/pulls/5/files?per_page=100', '/repos/o/r/commits/0123456789abcdef0123456789abcdef01234567/check-runs?per_page=100', '/repos/o/r/commits/abc1234/status',
    // The pull request view's (2026-11-26): its events, its review comments with their review, a later page of checks.
    '/repos/o/r/issues/5/events?per_page=100&page=2', '/repos/o/r/pulls/5/comments?per_page=100', '/repos/o/r/commits/abc1234/check-runs?per_page=100&page=2']) {
    assert.equal(myWorkReadPath(ok), ok, ok);
  }
  // Onboarding P3's first fix: the person's own profile (the author it proposes) and a repository by name (their fork).
  // Onboarding P4's pasted link: the issue or pull request itself, for its kind and whether it is open.
  for (const ok of ['/user', '/repos/octocat/dashboard', '/repos/o/r/issues/5']) {
    assert.equal(myWorkReadPath(ok), ok, ok);
  }
  for (const no of ['/users/octocat', '/user/emails', '/repos/o/r/pulls/5/merge', '/repos/o/r/issues/5/comments', '/repos/o/r/issues/5/events?per_page=100&page=2&x=1', '/repos/../x/pulls/5', '/repos/o/r/pulls/5/files?per_page=100&x=1', 'https://api.github.com/repos/o/r/pulls/5', '/repos/o/r/commits/main/status', '/repos/o/r/actions/runs/1/logs', '']) {
    assert.equal(myWorkReadPath(no), '', no);
  }
});

test('dev-api\'s routes: the queue from the snapshot, the live read refused off the list, the tracked issues by number', async() => {
  const auto = { state: { github: polled(), status: { github: STATUS_OK } }, holder: true, pollNext: 1e15, rate: null };
  const ghCalls = [];
  const side = {
    sides: async() => ({ pool: POOL, boards: BOARDS }), tracked: async(repo, numbers) => numbers.map((n) => ({ key: `${ repo }#${ n }` })),
  };
  const fns = built({
    autoFresh:        () => {},
    auto,
    myWorkSide:       side,
    myWorkQueue,
    myWorkReadPath,
    failure,
    REPO_NAME:        /^[\w.-]+\/[\w.-]+$/,
    ghRest:           async(method, apiPath) => {
      ghCalls.push(`${ method } ${ apiPath }`);

      return { body: 'now' };
    },
  }, [
    slice('async function myWorkQueueAnswer('),
    slice('function myWorkRepoParam('),
    slice('async function githubReadFor('),
    slice('async function githubIssuesFor('),
  ].join('\n'), ['myWorkQueueAnswer', 'githubReadFor', 'githubIssuesFor']);
  const answer = await fns.myWorkQueueAnswer();

  assert.deepEqual(answer.reviewing.map((r) => r.number), [2, 1, 3]);
  assert.deepEqual(answer.issues[1].projectStatus, BOARDS.map['x/y#5']);
  assert.deepEqual(await fns.githubReadFor(new URL('http://d/github/read?path=%2Frepos%2Fo%2Fr%2Fpulls%2F5')), { body: 'now' });
  assert.deepEqual(ghCalls, ['GET /repos/o/r/pulls/5'], 'live, as the caller');
  await assert.rejects(fns.githubReadFor(new URL('http://d/github/read?path=%2Fuser%2Femails')), (e) => e.status === 403);
  assert.deepEqual(await fns.githubIssuesFor(new URL('http://d/github/issues?repo=o/r&numbers=3,3,x,0,4')), { repo: 'o/r', issues: [{ key: 'o/r#3' }, { key: 'o/r#4' }] });
  await assert.rejects(fns.githubIssuesFor(new URL('http://d/github/issues?numbers=3')), (e) => e.status === 400);
});

test('a page\'s write pulls the poll forward, and a board status it set is on the queue at once', () => {
  const auto = { pollNext: Date.now() + 170_000, rate: { remaining: 4000 } };
  const moved = [];
  const { myWorkWritten } = built({ auto, myWorkSide: { boardMoved: (...a) => moved.push(a) } }, between('function myWorkWritten(', '/** The Jira queue, held a minute'), ['myWorkWritten']);

  myWorkWritten({ method: 'POST', path: '/repos/o/r/pulls/1/merge' }, { answer: {} });
  assert.ok(auto.pollNext <= Date.now() + 5_000, 'within seconds, not three minutes');
  auto.pollNext = 0;
  myWorkWritten({ action: 'set-issue-status', item: { repo: 'o/r', number: 10 } }, { answer: { name: 'Working' } });
  assert.equal(auto.pollNext, 0, 'a poll already due is not put off');
  assert.deepEqual(moved, [['o/r', 10, { name: 'Working' }]]);
  auto.pollNext = 1e15;
  auto.rate.remaining = 10;
  myWorkWritten({}, {});
  assert.equal(auto.pollNext, 1e15, 'nor brought forward while the rate limit is being waited out');
  // The write is what it was, as the caller, and asks for version 4 only for a board status.
  assert.match(slice('async function ghWrite('), /githubCall\('\/github\/write', \{ method: 'POST', body, timeoutMs: 125_000, \.\.\.\(body\?\.action === 'set-issue-status' \? \{ what: 'issueStatus' \} : \{\}\) \}\);\n\n\s+myWorkWritten\(body, answer\);/);
});

test('the Jira queue: myself and one search per filter, held a minute for every page, fresh on asking; a refusal of myself is "not configured"', async() => {
  const asked = [];
  let token = true;
  const jira = async(p) => {
    asked.push(p);
    await flush();
    if (p === '/rest/api/2/myself') {
      if (!token) {
        throw failure(400, 'No Jira token. Add JIRA_TOKEN in Settings.');
      }

      return { name: 'me' };
    }
    if (p.includes(encodeURIComponent('filter = 1003'))) {
      throw failure(400, 'The filter is gone');
    }

    return { total: 1, issues: [{ key: 'SURE-1', fields: { summary: 'Broken', status: { name: 'New' }, created: '2026-11-01T00:00:00.000+0000', versions: [{ name: '2.13' }] } }] };
  };
  // The team's saved filters and dashboard are the cluster's `jiraQueue` setting; placeholders here.
  const QUEUE = {
    filters: {
      new: 1001, review: 1002, waiting: 1003, todo: 1004, all: 1005,
    },
    dashboard: 2001,
    teamField: 'customfield_10001',
    team:      'UI',
  };
  const { myWorkJiraQueue } = built({
    jiraQueueRead, jiraFetch: jira, jiraBase: () => 'https://jira.example', devSettings: () => ({ jiraQueue: QUEUE }), businessDaysSince: () => 9,
  }, between('const JIRA_QUEUE_HOLD_MS', '/** `?repo=owner/name`'), ['myWorkJiraQueue']);
  const [a, b] = await Promise.all([myWorkJiraQueue(), myWorkJiraQueue()]);

  assert.equal(a, b);
  assert.equal(asked.length, 1 + JIRA_QUEUE_CATEGORIES.length, 'one read for both');
  assert.equal(a.configured, true);
  assert.equal(a.login, 'me');
  assert.equal(a.dashboardUrl, 'https://jira.example/secure/Dashboard.jspa?selectPageId=2001');
  assert.deepEqual(a.categories.map((cat) => [cat.id, cat.total, cat.error || '']), [['new', 1, ''], ['review', 1, ''], ['waiting', 0, 'The filter is gone'], ['todo', 1, ''], ['all', 1, '']]);
  assert.deepEqual(a.categories[0].bugs[0], {
    key: 'SURE-1', url: 'https://jira.example/browse/SURE-1', summary: 'Broken', status: 'New', priority: null, assignee: null, reporter: null, created: '2026-11-01T00:00:00.000+0000', updated: '', affectsVersions: ['2.13'], fixVersions: [], labels: [], ageDays: 9, overdue: true,
  });
  await myWorkJiraQueue();
  assert.equal(asked.length, 6, 'held');
  token = false;
  const fresh = await myWorkJiraQueue(true);

  assert.deepEqual(fresh, {
    login: null, dashboardUrl: 'https://jira.example/secure/Dashboard.jspa?selectPageId=2001', configured: false, categories: [],
  });
  // Not answering is thrown, so a page keeps what it drew and says why.
  await assert.rejects(jiraQueueRead({
    jira: async() => { throw Object.assign(new Error('not answering'), { status: 503, unavailable: true }); }, base: 'b', daysSince: () => 0, queue: QUEUE,
  }), /not answering/);
  assert.equal(jiraQueueSearchPath(jiraQueueCategories(QUEUE)[0]), `/rest/api/2/search?jql=${ encodeURIComponent('filter = 1001') }&maxResults=200&fields=summary,status,assignee,reporter,created,updated,priority,versions,fixVersions,labels`);
  assert.equal(jiraQueueFrom({ myself: null, base: 'b', daysSince: () => 0 }).configured, false);
  // No filter in code: every category's comes from the setting, and one it leaves out is not drawn.
  assert.ok(JIRA_QUEUE_CATEGORIES.every((cat) => cat.filterId === undefined));
  assert.deepEqual(jiraQueueCategories({ filters: { new: 7, todo: 9 } }).map((cat) => [cat.id, cat.filterId]), [['new', 7], ['todo', 9]]);
  // Unset, nothing is asked of Jira and the answer names the setting that is missing.
  let calls = 0;
  const unset = await jiraQueueRead({ jira: async() => { calls++; }, base: '', daysSince: () => 0, queue: QUEUE });

  assert.equal(unset.configured, false);
  assert.match(unset.reason, /jiraBase is not set/);
  const noQueue = await jiraQueueRead({ jira: async() => { calls++; }, base: 'https://jira.example', daysSince: () => 0, queue: null });

  assert.match(noQueue.reason, /jiraQueue is not set/);
  assert.equal(calls, 0);
});

// ── An issue's board status, set by external-services-api ─────────────────────────────────────

const TOKEN = 'ghp_b4b_DO_NOT_PRINT_000001';
const STORES = { items: [{ metadata: { name: 'dev-secrets-alice' }, data: { GH_TOKEN: Buffer.from(TOKEN).toString('base64') } }] };
const options = [{ id: 'o1', name: 'Backlog', color: 'GRAY' }, { id: 'o2', name: 'Working', color: 'YELLOW' }, { id: 'o3', name: 'Review', color: 'BLUE' }];
const boardItem = (now) => ({
  id: 'item1', fieldValueByName: now ? { optionId: now, name: options.find((o) => o.id === now).name, color: 'X' } : null, project: { id: 'proj1', title: 'Board', url: 'https://github.com/orgs/o/projects/1', field: { id: 'field1', options } },
});

test('where a board status goes: forward to the first wanted column the board has, never back, null on no such board', () => {
  assert.deepEqual(GH_ISSUE_STATUS_WANTED, ['working', 'in progress']);
  assert.deepEqual(ghIssueStatusMove([boardItem('o1')]), {
    status: {
      name: 'Working', color: 'YELLOW', project: 'Board', url: 'https://github.com/orgs/o/projects/1', changed: true,
    },
    write: {
      projectId: 'proj1', itemId: 'item1', fieldId: 'field1', optionId: 'o2',
    },
  });
  assert.equal(ghIssueStatusMove([boardItem(null)]).write.optionId, 'o2', 'no status is before every column');
  assert.deepEqual(ghIssueStatusMove([boardItem('o3')]), {
    status: {
      name: 'Review', color: 'X', project: 'Board', url: 'https://github.com/orgs/o/projects/1', changed: false,
    },
    write: null,
  }, 'already past it');
  assert.equal(ghIssueStatusMove([{ ...boardItem('o1'), project: { ...boardItem('o1').project, field: null } }]), null);
  assert.equal(ghIssueStatusMove([boardItem('o1')], ['qa']), null);
  assert.equal(ghIssueStatusMove([boardItem('o1')], ['WORKING']).write.optionId, 'o2', 'matched without case');
});

test('POST /github/write set-issue-status: read, moved, said; as the caller\'s token; no token is the 503; GitHub\'s refusal its words', async() => {
  const calls = [];
  let now = 'o1';
  let refuse = false;
  const fetch = async(url, init = {}) => {
    const { query, variables } = JSON.parse(init.body || '{}');

    calls.push({ url, auth: init.headers?.authorization === `Bearer ${ TOKEN }`, mutation: /^\s*mutation/.test(query), variables });
    if (refuse && /mutation/.test(query)) {
      return new Response(JSON.stringify({ errors: [{ message: 'Resource not accessible by personal access token' }] }), { status: 200 });
    }
    if (/mutation/.test(query)) {
      now = variables.optionId;

      return new Response(JSON.stringify({ data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: 'item1' } } } }), { status: 200 });
    }

    return new Response(JSON.stringify({ data: { repository: { issue: { projectItems: conn([boardItem(now)]) } } } }), { status: 200 });
  };
  const svc = githubService({
    fetch, secrets: async() => STORES, asking: () => ({}), fs, path, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'b4b-')),
  });

  svc.heard({ secretOwner: 'alice' });
  const moved = await svc.write({ action: 'set-issue-status', item: { repo: 'o/r', number: 10 } });

  assert.deepEqual(moved, {
    answer: {
      name: 'Working', color: 'YELLOW', project: 'Board', url: 'https://github.com/orgs/o/projects/1', changed: true,
    },
    item:   null,
  });
  assert.deepEqual(calls.map((c) => [c.url, c.auth, c.mutation]), [['https://api.github.com/graphql', true, false], ['https://api.github.com/graphql', true, true]]);
  assert.deepEqual(calls[0].variables, { owner: 'o', name: 'r', number: 10 });
  assert.equal((await svc.write({ action: 'set-issue-status', item: { repo: 'o/r', number: 10 } })).answer.changed, false, 'twice is a no-op the second time');
  assert.equal(calls.length, 3, 'and costs only the read');
  now = 'o1';
  refuse = true;
  await assert.rejects(svc.write({ action: 'set-issue-status', item: { repo: 'o/r', number: 10 } }), (e) => e.status === 502 && /would not set the board status of o\/r#10: Resource not accessible/.test(e.message));
  await assert.rejects(svc.write({ action: 'set-issue-status', item: { repo: 'nope', number: 0 } }), (e) => e.status === 400);
  const bare = githubService({
    fetch, secrets: async() => ({ items: [] }), asking: () => ({}), fs, path, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'b4b-')),
  });

  await assert.rejects(bare.write({ action: 'set-issue-status', item: { repo: 'o/r', number: 10 } }), (e) => e.status === 503 && /No GitHub token/.test(e.message));
});

test('dev-api asks version 4 for a board status: a B4a service is the 503 that says so, and still answers GitHub\'s other calls', async() => {
  const fake = async() => new Response(JSON.stringify({ answer: { ok: true }, item: null }), { status: 200, headers: { 'x-external-services-api': '3', 'content-type': 'application/json' } });
  const client = extServicesClient({ fetch: fake, mint: async() => ({ token: 'minted', expiresAt: Date.now() + 3_600_000 }) });

  await assert.rejects(client.call('/github/write', { method: 'POST', body: { action: 'set-issue-status' }, what: 'issueStatus' }), (e) => e.status === 503 && e.unavailable && /it speaks version 3, and an issue's board status is served from version 4/.test(e.message));
  assert.deepEqual(await client.call('/github/write', { method: 'POST', body: { method: 'POST', path: '/repos/o/r/pulls/1/reviews' } }), { answer: { ok: true }, item: null });
  // Step B4c moved the service to 5 for the events shadow's read of the store, and only for that.
  assert.ok(EXT_HTTP_VERSION >= 4);
  assert.equal(EXT_SERVICES_VERSION, EXT_HTTP_VERSION);
  assert.deepEqual({ ...EXT_SERVICES_SINCE, githubPeek: undefined, connections: undefined }, {
    github: 1, jira: 2, confluence: 2, credentials: 3, issueStatus: 4, githubPeek: undefined, connections: undefined,
  });
  assert.equal(EXT_OPENAPI.info.version, String(EXT_HTTP_VERSION));
  assert.match(EXT_OPENAPI.paths['/github/write'].post.summary, /set-issue-status/);
  assert.equal(GH_SERVICE_VERSION, 1, 'the stream\'s frames are as they were');
});

// ── The push ──────────────────────────────────────────────────────────────────────────────────

/** A clock and timers that move only when told to. */
function fakeClock() {
  let now = 1_000_000;
  let id = 0;
  const timers = new Map();

  return {
    Date:         { now: () => now },
    setTimeout:   (fn, ms = 0) => {
      timers.set(++id, { at: now + ms, fn });

      return id;
    },
    clearTimeout: (t) => timers.delete(t),
    setImmediate: (fn) => {
      timers.set(++id, { at: now, fn });

      return id;
    },
    async advance(ms) {
      const until = now + ms;

      for (;;) {
        await flush();
        const [next] = [...timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at);

        if (!next) {
          break;
        }
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = until;
      await flush();
    },
  };
}

test('the push: a page watching the queue hears it when the poll moves it, and nothing when it did not', async() => {
  const c = fakeClock();
  const auto = { state: { github: polled(), status: { github: STATUS_OK } } };
  let reads = 0;
  const { myWorkQueueAnswer } = built({
    autoFresh:  () => {},
    auto,
    myWorkSide: { sides: async() => ({ pool: POOL, boards: BOARDS }) },
    myWorkQueue,
  }, slice('async function myWorkQueueAnswer('), ['myWorkQueueAnswer']);
  const routes = [['GET', /^\/my-work\/queue$/, async() => {
    reads++;

    return myWorkQueueAnswer();
  }]];
  const watchable = [...server.matchAll(/^\s+\[\/\^\\\/my-work\\\/(jira\\\/)?queue\$\/, (\d+)_000\],$/gm)];

  assert.deepEqual(watchable.map((m) => [m[1] ? 'jira' : 'github', Number(m[2])]), [['github', 60], ['jira', 60]], 'both topics are watchable, on a minute\'s floor');
  const hub = built({
    WATCHABLE: [[/^\/my-work\/queue$/, 60_000]], routes, callerRequest: { run: (req, fn) => fn() }, outboundCalls: { count() {} }, shapeOf: (p) => p, newsOf, HUB_LINGER_MS, hubReadIn,
    Date: c.Date, setTimeout: c.setTimeout, clearTimeout: c.clearTimeout, setImmediate: c.setImmediate,
  }, between('/** How often a page may ask for the same path, at most', '/**\n * The same hub over a plain HTTP response'), ['join', 'leave', 'hubPublish', 'watches']);
  const { myWorkQueuePublish } = built({ hubPublish: hub.hubPublish }, slice('function myWorkQueuePublish('), ['myWorkQueuePublish']);
  const frames = [];
  const page = {
    req: {}, owner: '', topics: new Set(), send: (text) => frames.push(JSON.parse(text)),
  };

  hub.join(page, MY_WORK_QUEUE_PATH);
  await c.advance(0);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].d.reviewing.map((r) => r.number), [2, 1, 3]);

  // A poll that found nothing new: read, and nothing sent - not even for the time it read.
  auto.state.github = { ...auto.state.github, polledAt: '2026-11-14T10:03:00Z' };
  myWorkQueuePublish();
  await c.advance(0);
  assert.equal(reads, 2);
  assert.equal(frames.length, 1, 'nothing moved');

  // Somebody asks the person for a review: the next poll's sets have it, and the page is told at once.
  const asked = prNode(6, { reviewRequests: conn([{ requestedReviewer: { __typename: 'User', login: ME } }]) });

  auto.state.github = polled([...NODES, asked], { ...MEMBERS, requested: ['PR_6', ...MEMBERS.requested] });
  myWorkQueuePublish();
  await c.advance(0);
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[1].d.reviewing.map((r) => [r.number, r.reviewRequested]), [[6, true], [2, true], [1, true], [3, false]]);

  // The poll failing is news too: the page says the queue is stale rather than going on as if current.
  auto.state.status.github = { ...STATUS_OK, ok: false, error: 'GitHub 502' };
  myWorkQueuePublish();
  await c.advance(0);
  assert.equal(frames.at(-1).d.poll.state, 'failing');

  // Where the publishes come from: every poll, and a side read that brought something new.
  assert.match(slice('async function pollGithubEvents('), /autoSaveState\(\);\n\s+\/\/ [^\n]+\n\s+myWorkQueuePublish\(\);\n\s+\}\n\}/);
  assert.match(server, /const myWorkSide = myWorkReads\(\{\n[\s\S]{0,200}changed: \(\) => myWorkQueuePublish\(\),/);
  assert.match(slice('function myWorkQueuePublish('), /hubPublish\(\(pathname\) => pathname === '\/my-work\/queue'\);/);
});

// ── The browser's GitHub call sites ───────────────────────────────────────────────────────────

/** Every page source: the bundle's own files, not the services', the generated or the tests. */
function pageSources() {
  const root = path.join(here, '..');
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !['node_modules', 'dev-api', 'ext-api', 'tests', 'seed', 'agent-seed', 'builder', 'dist-pkg'].includes(entry.name)) {
          walk(full);
        }
      } else if (/\.(ts|vue|mjs|js)$/.test(entry.name) && !/\.generated\.ts$/.test(entry.name)) {
        out.push([path.relative(root, full), fs.readFileSync(full, 'utf8')]);
      }
    }
  };

  walk(root);

  return out;
}

/**
 * Where a source calls GitHub itself or reads the token: a GitHub API address in its code, a read of
 * GH_TOKEN, or the old token reader. Comments are taken out first (whole-line `//`, `/* *\/`, `<!-- -->`),
 * since a comment saying where a call used to go is not a call.
 */
function githubSites(file, text) {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/^[ \t]*\/\/.*$/gm, '');
  const sites = [];

  code.split('\n').forEach((line, at) => {
    for (const [what, re] of [
      ['GitHub\'s API', /(https?:)?\/\/api\.github\.com|['"`]api\.github\.com\//],
      ['GitHub\'s GraphQL', /github\.com\/graphql/],
      ['the token', /secretValue\(\s*['"`]GH_TOKEN['"`]\s*\)|\bgithubToken\(/],
    ]) {
      if (re.test(line)) {
        sites.push({ file, line: at + 1, what });
      }
    }
  });

  return sites;
}

test('the finder finds a direct call and a token read, and not a comment about one', () => {
  assert.deepEqual(githubSites('x.ts', [
    '// fetch(`https://api.github.com/user`)',
    '/* const ENDPOINT = \'https://api.github.com/graphql\'; */',
    'const response = await fetch(`https://api.github.com${ path }`, {',
    'const t = await secretValue(\'GH_TOKEN\');',
    'const token = await githubToken();',
    "if (u.hostname === 'api.github.com') {",
  ].join('\n')).map((s) => [s.line, s.what]), [[3, 'GitHub\'s API'], [4, 'the token'], [5, 'the token']]);
});

test('the browser calls GitHub nowhere and reads the token nowhere but Settings', () => {
  const sites = pageSources().flatMap(([file, text]) => githubSites(file, text));
  const api = read('api.ts');
  // Settings may hold the token to show it. Nothing else may: since C4b not even the migration that
  // folded the old `github-token` Secret into the store, which is gone with it (the plan's C4b).
  // Since the onboarding work, one exception, by the person's decision: the setup step checks a token with GitHub
  // before it is saved, and the saved one when setup is read, with two reads (GET /user, GET /user/orgs) and the
  // person's own token, so a refused token is said rather than saved (install-onboarding F14, F43). Nothing writes.
  // Onboarding P3 adds the connect sheet's read of a token being checked (githubTokenRead), in the same file and as
  // narrow: reads with the token the person is holding, before it is saved. Its profile and fork reads are dev-api's.
  const VERIFY = ['github-token-check.ts GitHub\'s API', 'github-token-check.ts GitHub\'s API', 'setup-status.ts the token'];
  const elsewhere = sites.filter((site) => site.file !== 'pages/Settings.vue' && !VERIFY.includes(`${ site.file } ${ site.what }`));

  assert.deepEqual(elsewhere, [], 'a direct GitHub call or token read outside Settings');
  assert.deepEqual(sites.map((s) => `${ s.file } ${ s.what }`), VERIFY, 'what is left: the setup step\'s check of a token');
  assert.doesNotMatch(read('github-token-check.ts'), /method:/, 'the check only reads');
  for (const [, text] of pageSources()) {
    assert.doesNotMatch(text, /\bmigrateGithubToken\b|\bGITHUB_SECRET\b/, 'nothing reads or migrates the old Secret');
  }
  assert.doesNotMatch(api, /export async function githubToken\(/, 'the page\'s token reader is gone');
  // The two files that called GitHub: every read is dev-api's now, every write already was.
  const github = read('github.ts');
  const reviews = read('reviews.ts');

  assert.doesNotMatch(github, /\bfetch\(/);
  assert.doesNotMatch(reviews.slice(reviews.indexOf('async function gh('), reviews.indexOf('\n}\n', reviews.indexOf('async function gh('))), /\bfetch\(/);
  assert.match(reviews, /return githubReadNow\(path\);/);
  for (const [fn, route] of [['reviewerPool', '/github/collaborators'], ['collaboratorIdentities', '/github/collaborators'], ['searchGithubUsers', '/github/users'], ['rancherReleases', '/github/releases'], ['githubLogin', '/github/viewer'], ['issuesByNumber', '/github/issues'], ['githubReadNow', '/github/read'], ['readMyWorkQueue', 'MY_WORK_QUEUE_PATH']]) {
    const at = github.indexOf(`function ${ fn }(`);

    assert.ok(at > 0, fn);
    assert.ok(github.slice(at, github.indexOf('\n}\n', at)).includes(route), `${ fn } reads ${ route }`);
  }
  assert.match(github, /export async function setIssueStatus\([^)]*\): Promise<GithubBoardStatus \| null> \{\n\s+return setBoardStatus\(repo, number, wanted\);/);
  assert.match(read('github-store.ts'), /body: JSON\.stringify\(\{ action: 'set-issue-status', item: \{ repo, number \}, wanted \}\)/);
});

// ── Stale or unavailable, never empty ─────────────────────────────────────────────────────────

test('why there is no queue: a dev-api older than the page, one not answering, or a refusal, each said', () => {
  assert.match(queueTrouble(failure(404, 'Not found')), /older than this page and does not serve the queue yet/);
  assert.match(queueTrouble(failure(503, 'no endpoints')), /could not be asked for the queue: no endpoints/);
  assert.match(queueTrouble(new Error('Failed to fetch')), /could not be asked for the queue: Failed to fetch/);
  assert.match(queueTrouble(failure(403, 'Forbidden')), /^The queue could not be read: Forbidden/);
});

test('how an answer stands: fresh, stale with what it last read, setup for no token, unavailable for never read or an unknown shape', () => {
  const good = myWorkQueue({
    github: polled(), status: STATUS_OK, pool: POOL, boards: BOARDS, now: NOW,
  });

  assert.deepEqual(queueStanding(good), { state: 'fresh', note: '' });
  const failing = myWorkQueue({
    github: polled(), status: { ...STATUS_OK, ok: false, error: 'GitHub 502' }, pool: POOL, boards: BOARDS, now: NOW,
  });
  const stale = queueStanding(failing);

  assert.equal(stale.state, 'stale');
  assert.match(stale.note, /^GitHub 502 What is shown is as of /);
  assert.equal(workOfQueue(failing).reviewing.length, 3, 'still drawn, under the note');
  const never = myWorkQueue({ github: {}, status: {}, now: NOW });

  assert.equal(queueStanding(never).state, 'unavailable');
  assert.match(queueStanding(never).note, /has not read your GitHub work yet/);
  const noToken = myWorkQueue({ github: {}, status: { ok: false, error: 'No GitHub token, or GitHub would not say whose it is.' }, now: NOW });

  assert.equal(queueStanding(noToken).state, 'setup');
  assert.equal(queueStanding({ ...good, shape: 2 }).state, 'unavailable');
  assert.equal(queueStanding(null).state, 'unavailable');
  assert.equal(MY_WORK_QUEUE_PATH, '/my-work/queue');
});

test('the pages: a queue that cannot be had is a reason over what was drawn, never an empty table or deck', () => {
  const github = read('github.ts');
  // My Work since the editable home: the page, its one store, and the widgets that draw the queue.
  const page = read('pages/MyWork.vue');
  const store = read('home/home-data.ts');
  const prs = read('components/home/widgets/PrListWidget.vue');
  const next = read('components/home/widgets/NextUpWidget.vue');
  const focus = read('pages/Focus.vue');
  const deck = read('components/focus/FocusDeck.vue');

  // The read never throws: a failure is `unavailable` with the reason.
  assert.match(slice('export async function readMyWorkQueue(', github), /try \{\n\s+return queueOf\(await devApi\(MY_WORK_QUEUE_PATH\)\);\n\s+\} catch \(e\) \{\n\s+return queueOf\(null, e\);/);
  assert.match(slice('function queueOf(', github), /const none = standing\.state === 'unavailable' \|\| \(standing\.state === 'setup' && !answer\?\.checkedAt\);\n\n\s+return \{\n\s+work:\s+none \? null : workOfQueue\(answer\)/);
  // My Work keeps what it drew, says why, and Next up does not call a missing half finished.
  const take = store.slice(store.indexOf('export function takeQueue('), store.indexOf('\n}\n', store.indexOf('export function takeQueue(')));

  assert.match(take, /home\.queue\.standing = queue\.standing;[\s\S]*if \(!queue\.work\) \{\n\s+return;\n\s+\}/);
  // Context for what is shown, so a quiet line, not a notice (the notifications rules, 2026-11-27).
  assert.match(page, /<UiText\n\s+v-if="queueNote"\n\s+size="sm"\n\s+tone="muted"\n\s+data-testid="my-work-queue-standing"/);
  // Next up's agents and workspaces are listed without GitHub (2026-11-27), so the reason is a line over them, not instead of them.
  // Since the cards (2026-11-27): an error card in the GitHub groups, over what was there, with Retry (the designer's §10).
  // One ordered list since 2026-11-27: the error card sits over it, agents still listed.
  assert.match(next, /v-if="queueMissing"[\s\S]{0,300}Couldn't read GitHub\.[\s\S]{0,200}Agents and workspaces are still listed\./);
  assert.match(prs, /v-else-if="unavailable"\n\s+icon="icon-warning"\n\s+title="GitHub could not be read"/);
  assert.match(store, /const unwatch = watchMyWorkQueue\(\(queue\) => \{\n\s+heard = true;\n\s+takeQueue\(queue\);/);
  for (const text of [page, store, prs, next]) {
    assert.doesNotMatch(text, /import \{[^}]*\bmyWork\b[^}]*\} from '[./]+\/github'/, 'the page\'s own searches are not read');
  }
  // Focus: no token is the setup it asks for; anything else is said where the empty state would be.
  assert.match(focus, /setupNeeded\.value = queue\.standing\.state === 'setup' \? queue\.standing\.note : '';\n\s+queueUnavailable\.value = queue\.standing\.state === 'unavailable' \? queue\.standing\.note : '';/);
  assert.match(focus, /:unavailable="queueUnavailable"/);
  assert.match(focus, /unwatchQueue = watchMyWorkQueue\(\(queue\) => queuePushed\?\.\(queue\)\);/);
  assert.match(deck, /<UiEmptyState\n\s+v-else-if="setup"[\s\S]*<UiEmptyState\n\s+v-else-if="unavailable"\n\s+:key="'unavailable'"\n\s+data-testid="focus-queue-unavailable"/);
  // The Jira tab: a dev-api older than its route still has one, assembled by the page as before.
  const jira = read('jira.ts');

  assert.match(slice('export async function jiraQueue(', jira), /if \(Number\(\(e as \{ status\?: number \}\)\?\.status\) !== 404\) \{\n\s+throw e;\n\s+\}[\s\S]*return jiraQueueRead\(\{\n\s+jira, base: jiraBase\(\), daysSince: businessDaysSince, queue: devSettings\(\)\.jiraQueue,\n\s+\}\)/);
});

test('an old page against this dev-api: every route and topic it uses is where it was', () => {
  for (const route of [
    "['GET', /^\\/github\\/items$/, async() => githubCall('/github/items')],",
    "['GET', /^\\/github\\/items\\/([\\w.-]+)\\/([\\w.-]+)\\/(\\d+)$/,",
    "['GET', /^\\/github\\/status$/, async() => githubCall('/github/status')],",
    "['POST', /^\\/github\\/write$/, async(m, url, body) => ghWrite(body)],",
    "['POST', /^\\/github\\/refresh$/,",
    // Since step 14 the composite's repository is prRepoOf's (an older page sends ?repo=, which it reads first).
    // Since 2026-11-20 it is prContext: with no `fields` or `since` it answers what prDetail did, and its `rev`.
    "['GET', /^\\/my-work\\/pr\\/(\\d+)$/, async(m, url) => prContext(await prRepoOf(url, m[1]), Number(m[1]), url.searchParams)],",
    "['GET', /^\\/rancher\\/versions$/, (m, url) => rancherVersions(url)],",
    "['GET', /^\\/my-work\\/jira\\/changes$/,",
  ]) {
    assert.ok(server.includes(route), route);
  }
  assert.match(server, /if \(url\.pathname\.startsWith\('\/jira\/'\) && \['GET', 'PUT', 'POST'\]\.includes\(req\.method\)\) \{/, 'the Jira passthrough an old page assembles its queue through');
  // The number-only composite /my-work/pr/{n} is no topic since step 14: no page, old or new, watched it.
  for (const topic of ['/^\\/github\\/items$/, 60_000', '/^\\/workspaces\\/status$/, 3_000']) {
    assert.ok(server.includes(topic), topic);
  }
  // The new routes are beside them, documented.
  for (const p of ['/my-work/queue', '/my-work/queue/refresh', '/my-work/jira/queue', '/github/viewer', '/github/read', '/github/collaborators', '/github/users', '/github/releases', '/github/issues']) {
    assert.ok(server.includes(`    '${ p }': {`), `${ p } is in the spec`);
  }
});

// ── What did not move, and the sizes ──────────────────────────────────────────────────────────

test('agents-api and the agent pod\'s hashed files are as they were', () => {
  assert.match(read('seed/agent/state-api.mjs'), /^const VERSION = 3;$/m);
  const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(path.join(here, '..', file))).digest('hex');

  assert.equal(sha('seed/agent/boot.sh'), '0111b73f26c4b9c0f379ff25d907ca7594803dd1eacdb4763dfd2e6618eaa111');
  assert.equal(sha('seed/terminal-tools.sh'), 'd7e12f1e6f9922fe5679d25cf8acb43db9d63ace8363e40350d6df8755d56ae1');
  assert.equal(sha('seed/tmux.conf'), '83dcb71db9ace93ae97854d30091623eb0c4de08c14509f7ad3013e350bc3d31');
});

test('both size budgets hold, and the queue\'s code is in dev-api\'s bundle and not in the page\'s GitHub client', () => {
  const devSource = devApiSource();
  const extSource = shipped('ext-api.generated.ts', 'EXT_API_SERVER');
  // Since dev-api went behind a loader, its PUT carries the loader and the gzipped server rather than
  // the server itself (tests/dev-api-size.test.mjs), and that is what the budget is about.
  const dev = devApiAsSent();
  const ext = JSON.stringify({ 'server.mjs': extSource }).length;

  assert.ok(dev < 900_000, `dev-api as the PUT carries it: ${ dev }`);
  assert.ok(ext < 350_000, `external-services-api as the PUT carries it: ${ ext }`);
  for (const name of ['function myWorkQueue(', 'function myWorkReads(', 'function myWorkShow(', 'async function jiraQueueRead(', 'async function myWorkQueueAnswer(']) {
    assert.ok(devSource.includes(name), name);
  }
  assert.ok(extSource.includes('function ghIssueStatusMove('));
  // B4b's share, and what it spread through code that was already there, within what it was built at.
  const share = b4bShare(devSource);

  assert.ok(share > 25_000 && share < 40_000, `B4b's pieces: ${ share } bytes`);
  // Step B4c's events shadow came after, then C3's caller gate, C4a's callers' writes and C4b's
  // automation writes, and each is measured out as B4b measured its own (tests/b4c-share.mjs,
  // tests/c3-share.mjs, tests/c4-share.mjs, tests/c4b-share.mjs).
  const b4c = b4cShare(devSource) + B4C_SCATTERED + c3Share(devSource) + C3_SCATTERED + c4Share(devSource) + C4_SCATTERED + c4bShare(devSource) + C4B_SCATTERED + c5Share(devSource) + C5_SCATTERED + step9Share(devSource) + STEP9_SCATTERED + step10Share(devSource) + STEP10_SCATTERED + step11Share(devSource) + STEP11_SCATTERED + step12Share(devSource) + STEP12_SCATTERED + step13Share(devSource) + STEP13_SCATTERED + step14Share(devSource) + STEP14_SCATTERED + step17Share(devSource) + STEP17_SCATTERED + step21Share(devSource) + STEP21_SCATTERED + livedevP0bShare(devSource) + LIVEDEV_P0B_SCATTERED + livedevP1Share(devSource) + LIVEDEV_P1_SCATTERED + livedevP3Share(devSource) + LIVEDEV_P3_SCATTERED + livedevP5aShare(devSource) + LIVEDEV_P5A_SCATTERED + livedevP5bShare(devSource) + LIVEDEV_P5B_SCATTERED + livedevP5cShare(devSource) + LIVEDEV_P5C_SCATTERED + afterP5bShare(devSource) + AFTER_P5B_SCATTERED;

  assert.ok(devSource.length - share - b4c < B4A_DEV_API + B4B_SCATTERED, `dev-api ships at ${ devSource.length }, ${ share } of it B4b's pieces and ${ b4c } B4c's`);
  assert.doesNotMatch(devSource, /https:\/\/api\.github\.com/, 'dev-api still calls no GitHub itself');
  assert.doesNotMatch(read('github.ts'), /PR_FRAGMENT|STATUS_QUERY_FOR|SET_ISSUE_STATUS_MUTATION|latestContexts/, 'the page\'s queries are gone');
});
