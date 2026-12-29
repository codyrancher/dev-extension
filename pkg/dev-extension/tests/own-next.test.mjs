// The person, 2026-12-29: "The actions we see on the pull request modal should be consistent with what we see on the
// workspace modal itself." One pull request, asked in the three places that say what is next on it: the workspace
// window's button (WorkspaceRail), the pull request window's (WorkspacePr) and its card in My Work (NextUpWidget), each
// through its own code. In every state the three have the same face and the same rows in the same order; an approval that
// only says "LGTM" is no feedback to answer; and none of them ever offers to merge what can't be merged. The same goes
// for somebody else's pull request, which nobody merges from here, and for a bot's bump.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import {
  actionButton, railActionId, railContextId, prActionId, placeActionId, defaultSelection, SHIPPED_ACTIONS, OWN_PR_TASKS, REVIEW_PR_TASKS,
} from '../action-registry.mjs';
import { actionApplies, applicableAction, withDelete } from '../action-applies.mjs';
import { ownNext, goesTo, OWN_WORDS } from '../own-next.mjs';
import { reviewNext, bumpNext, reviewGoesTo } from '../review-next.mjs';
import {
  stageFacts, queueFacts, bumpFacts, feedbackFacts, reviewFacts,
} from '../stage-facts.mjs';
import { fixWork, reviewWork } from '../stage-derive.mjs';
import { rowActions } from '../row-actions.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import {
  prFace, prMenu, prStatusLine, viewFacts, reviewerStates, rerequestEligible, timeline,
} from '../components/pr/pr-view.mjs';
import { walkThreads, walkBoxes, reviewCardOf } from '../components/review/walk.mjs';
import { PART_FROM } from '../ext-api/github-store.mjs';
import { prCompose } from '../pr-frames.mjs';
import { nextUpDataRig } from './home-data-rig.mjs';
import {
  nextUpRowActions, stepPress, mineItems, oneRowPerSubject, dependabotItems, faceDoes, prepLineOf, ownFactsOf, workspaceItems, reviewingItems,
} from '../next-up.mjs';

const read = (file) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', file), 'utf8');
const RAIL = read('components/WorkspaceRail.vue');
const WIDGET = read('components/home/widgets/NextUpWidget.vue');
const VIEW = read('components/WorkspacePr.vue');

/** One member of an options-API component, as a function to call on a stand-in `this`. */
function member(source, head, deps = {}) {
  const at = source.indexOf(`\n    ${ head } {\n`);

  assert.ok(at >= 0, head);
  const body = source.slice(at + 5, source.indexOf('\n    },\n', at) + 6);

  return new Function(...Object.keys(deps), `return ({ ${ body } })["${ /(\w+)\(/.exec(head)[1] }"];`)(...Object.values(deps));
}

/** An object kept beside a component, by its name. */
const constant = (source, name) => new Function(`return ${ new RegExp(`\nconst ${ name } = (\\{[^]*?\n\\});`).exec(source)[1] };`)();

/** What a `<script setup>` computed of the view answers, over `scope`; a name it does not have reads as an unset ref. */
function viewComputed(name, scope) {
  const at = VIEW.indexOf(`\nconst ${ name } = computed(`);
  const code = stripTypeScriptTypes(VIEW.slice(at + 1, VIEW.indexOf(name === 'viewState' ? '\n}));\n' : '\n});\n', at) + 5));
  const all = new Proxy(scope, { has: (_, key) => typeof key === 'string' && !(key in globalThis), get: (it, key) => (key in it ? it[key] : (key === Symbol.unscopables ? undefined : { value: undefined })) });

  return new Function('scope', `with (scope) { const computed = (get) => get(); ${ code.replace('const ', 'var ') } return ${ name }; }`)(all);
}

const AT = Date.parse('2026-12-29T08:00:00Z');
const at = (min) => new Date(AT + (min * 60_000)).toISOString();
const GREEN = { total: 3, failing: 0, pending: 0 };
const review = (author, state, body = '', min = 10) => ({ id: min, author, state, body, said: !!body, submittedAt: at(min) });
const LGTM = review('a-reviewer', 'APPROVED', 'LGTM');
const thread = (author = 'a-reviewer', resolved = false) => ({
  id: 900, who: author, where: 'src/a.ts:4', path: 'src/a.ts', line: 4, resolved, lastAuthor: author, thread: [{ id: 900, who: author, body: 'Why this?', at: at(12) }],
});
const draft = (status) => ({ id: status === 'approved' ? 31 : 32, in_reply_to: 900, body: 'Because.', status });

/** One pull request of the person's, as GitHub has it, before each place reads it its own way. */
const pull = (over = {}) => ({
  author: 'dev', approved: true, draft: false, merged: false, state: 'OPEN', merge: 'clean', ci: GREEN, reviewers: [], reviews: [LGTM], threads: [], drafts: [], allowed: {}, pushed: 5, answers: [], comments: [], run: null, bump: null, ...over,
});

/** A review as GitHub's store keeps it: that it said something, not what. */
const stored = (pr) => PART_FROM.reviews(pr.reviews.map((r) => ({ id: r.id, user: { login: r.author }, state: r.state, submitted_at: r.submittedAt, body: r.body })));

const detailOf = (pr) => ({
  meta: {
    number: 7, title: 'Menu stays open', author: pr.author, state: pr.state, merged: pr.merged, draft: pr.draft, approved: pr.approved, mergeableState: pr.merge, ci: pr.ci, reviewers: pr.reviewers, url: 'https://github.com/o/r/pull/7', headSha: 'abc',
  },
  reviews: stored(pr), threads: pr.threads.map((t) => ({ resolved: t.resolved, lastAuthor: t.lastAuthor })), discussion: [], reviewComments: pr.answers.map((min) => ({ id: 1000 + min, author: pr.author, createdAt: at(min) })), localComments: pr.comments, run: pr.run, replyDrafts: pr.drafts, commits: [{ sha: 'abc', date: at(pr.pushed) }],
});
const tally = (pr) => (pr.drafts.length ? { all: pr.drafts.length, good: pr.drafts.filter((d) => d.status === 'approved').length } : null);

/** A button as compared: its face and the rows under it, in words; what only one place has is left out. */
const EXTRA = ['open-pr-view', 'open-github', 'delete-workspace', 'open-at-item', 'finish-github', 'show-agent', 'stop-agent'];
const drawn = (button) => ({
  face: EXTRA.includes(button.face?.id) || !button.face ? '' : button.face.label.replace(/…$/, ''),
  rows: button.items.filter((i) => !i.isFace && !EXTRA.includes(i.id)).map((i) => `${ i.label.replace(/…$/, '') }${ i.disabled ? ' (waits)' : '' }`),
});

/** Its workspace's status, as dev-api works it out: a fix's for the person's own, else a review's. */
function statusOf(pr) {
  const agent = pr.agent || 'idle';
  const kind = pr.author === 'dev' ? 'fix' : 'review';

  return { kind, pr: 7, agent, ...(kind === 'fix' ? fixWork(detailOf(pr), agent) : reviewWork({ ...detailOf(pr), viewer: 'dev' }, agent)) };
}

/**
 * What the workspace holds of its pull request: GitHub's item, from the store every page reads, which knows no finding,
 * drafted reply or run; and with `whole` the review document too, as holdPr hands both over.
 */
function heldBy(pr, { whole = true } = {}) {
  const { localComments: comments, replyDrafts, run, ...detail } = detailOf(pr);
  const item = { kind: 'pr', detail };
  const it = { status: statusOf(pr), repo: 'o/r', prWhole: null, prPushed() {} };

  member(RAIL, 'holdPrFrames()', { holdPr: (repo, number, heard) => whole && heard(prCompose(item, { comments, replyDrafts, run }, 'dev'), 'held') }).call(it);

  return { ...it, prDetail: member(RAIL, 'prDetail()', { githubStore: { items: { 'o/r#7': item } } }).call(it) };
}

function rail(pr, held = heldBy(pr)) {
  const { status } = held;
  const { stage } = status;
  const actionFacts = member(RAIL, 'actionFacts()', { stageFacts }).call({ ...held, ghLogin: 'dev', findingCount: 0, draftedReplies: tally(pr) });
  const own = { ...held, shown: stage, lookingBack: false, actionFacts, bump: pr.bump, findingVerdict: 'requestChanges' };
  const step = withDelete(applicableAction(stageAction(status, stage, 0, null, false, actionFacts), actionFacts));
  const actions = [step.primary, ...step.tools].filter(Boolean).map((b) => ({ ...b, key: `you:${ b.label }` }));

  return member(RAIL, 'railButton()', {
    actionButton, railActionId, railContextId, goesTo, STEP_RUNS: constant(RAIL, 'STEP_RUNS'), OPEN_PR: 'open-pr-view', OPEN_GITHUB: 'open-github', STEP: 'step:', MEMBERS: 'members', actionsDoc: () => null,
  }).call({
    ...own, prSteps: member(RAIL, 'prSteps()', { ownNext, reviewNext, bumpNext, reviewGoesTo, prActionId, allowedMerges: () => pr.allowed }).call(own), railVars: { repo: 'o/r', pr: '#7', prNumber: '7', prUrl: 'https://github.com/o/r/pull/7', context: 'c', failures: 'f' }, canShare: false, actionLayout: { lead: { chosen: actions[0], actions } },
  });
}

/** The stage's own presses, from stage-actions.ts itself. */
const stageAction = (() => {
  const exports = {};

  new Function('require', 'exports', ts.transpileModule(read('stage-actions.ts'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText)((name) => (name === './action-applies.mjs' ? { actionApplies } : {}), exports);

  return exports.stageAction;
})();

/** The pull request window's state, from its own `viewState`, over what its walk finds that needs the person. */
function viewOf(pr, { hosted = true, viewer = 'dev' } = {}) {
  const detail = detailOf(pr);
  const own = viewer === pr.author;
  const findings = pr.comments.filter((c) => !c.submitted_at && c.status !== 'skipped');
  const threads = pr.threads.map((t) => ({ ...t, drafts: pr.drafts }));
  const items = timeline({ threads, reviews: pr.reviews, author: pr.author });
  const reviewCards = new Map(items.filter((i) => i.kind === 'review').map((i) => [Number(i.review.id), reviewCardOf(i)]).filter(([, card]) => card));
  const { attention } = walkThreads({
    items, states: Object.fromEntries(pr.threads.map((t) => [t.id, { resolved: t.resolved }])), viewer, own, reviewCards,
  });
  const ref = (value) => ({ value });

  return viewComputed('viewState', {
    repo: ref('o/r'), ownPr: ref(own), hosted: ref(hosted), detail: ref(detail), viewerLogin: () => viewer, reviewerRows: ref(reviewerStates(detail.meta, detail.reviews)), events: ref([]), repliesCount: ref(tally(pr)), walkBoxList: ref(walkBoxes(attention)), openComments: ref(pr.comments.filter((c) => !c.submitted_at)), localComments: ref(pr.comments), run: ref(pr.run), runActive: ref(pr.run?.state === 'running'), findingsCount: ref(findings.length ? { all: findings.length, good: findings.filter((c) => c.status === 'approved').length, skipped: 0 } : null), sinceReview: ref(null), props: { workspace: { name: 'lte-pr-7' } },
    rerequestEligible, feedbackFacts, reviewFacts, knownStatus: () => statusOf(pr), bumpOf: () => pr.bump, allowedMerges: () => pr.allowed,
  });
}

function view(pr, options) {
  const state = viewOf(pr, options);
  const ref = (value) => ({ value });
  const rows = /const AGENT_ROWS = (\[[^\]]+\]);/.exec(VIEW)[1];

  return viewComputed('prButton', {
    face: ref(prFace(state)), menuRows: ref(prMenu(state)), prActionId, viewState: ref(state), viewFacts, actionButton, actionsDoc: () => null, AGENT_ROWS: new Function(`return ${ rows };`)(),
    prVars: ref({ repo: 'o/r', pr: '#7', prNumber: '7', prUrl: 'https://github.com/o/r/pull/7', context: 'c', failures: 'f' }),
  });
}

/** My Work's queue row for it, and what the read of it adds (home/next-up-data.ts). */
const queued = (pr) => ({
  repo: 'o/r', number: 7, title: 'Menu stays open', author: pr.author, url: 'https://github.com/o/r/pull/7', state: pr.state, merged: pr.merged, draft: pr.draft, approved: pr.approved, reviewDecision: pr.approved ? 'APPROVED' : (changesBy(pr).length ? 'CHANGES_REQUESTED' : 'REVIEW_REQUIRED'), pushedAt: at(pr.pushed), mergeState: pr.merge.toUpperCase(), checks: pr.ci, reviewers: pr.reviewers, body: 'x'.repeat(80), updatedAt: at(20), createdAt: at(0), reviews: pr.reviews.map((r) => ({ login: r.author, state: r.state, at: r.submittedAt })), changesBy: changesBy(pr),
});
/** Whose change request stands, as dev-api reads it from the reviews. */
function changesBy(pr) {
  return [...new Map(pr.reviews.filter((r) => ['APPROVED', 'CHANGES_REQUESTED'].includes(r.state)).map((r) => [r.author, r.state]))].filter(([, state]) => state === 'CHANGES_REQUESTED').map(([who]) => who);
}

/** What the card has read of it: the widget's own list of reads, through next-up-data.ts, answered as dev-api does, with the fields it asked for and no others. */
async function contextOf(pr, item) {
  const reads = member(WIDGET, 'contextReadsOf(items)', { OWN_PR_TASKS, REVIEW_PR_TASKS, knownStatus: () => statusOf(pr) }).call({ prOf: () => queued(pr) }, [item]);
  const whole = { ...detailOf(pr), viewer: 'dev' };
  const { nextUpData, readContext } = await nextUpDataRig({
    pr: async(at) => Object.fromEntries((new URL(at, 'http://dev-api').searchParams.get('fields') || '').split(',').map((field) => [field, whole[field]])),
  });

  await readContext(reads);

  return nextUpData.context['o/r#7'] || {};
}

/** The widget's own answers about a card, over what it has read. */
function widget(pr, item, context) {
  const deps = {
    actionButton, placeActionId, prActionId, ownNext, goesTo, reviewNext, bumpNext, reviewGoesTo, stepPress, nextUpRowActions, queueFacts, bumpFacts, OWN_PR_TASKS, REVIEW_PR_TASKS, STEP: '__step', allowedMerges: () => pr.allowed, OWN_TASKS: new Set(), REVIEW_TASKS: new Set(REVIEW_PR_TASKS), actionsDoc: () => null, withReasonRows: (actions) => actions, ownFactsOf,
  };
  const at = {
    started: {}, reasons: [], work: { login: 'dev' }, withMade: (actions) => actions, prOf: () => queued(pr), askContextOf: () => context, varsOf: () => ({ repo: 'o/r', pr: '#7', prNumber: '7', prUrl: 'https://github.com/o/r/pull/7', context: 'c', failures: 'f' }),
  };

  for (const name of ['ownFactsOf', 'factsFor', 'stepsOf', 'actionsOf', 'buttonOf']) {
    at[name] = member(WIDGET, `${ name }(item)`, deps);
  }

  return { item, button: at.buttonOf(item), actions: at.actionsOf(item), steps: at.stepsOf(item) };
}

async function card(pr, { workspace = 'lte-issue-7' } = {}) {
  const drawnWith = (context) => oneRowPerSubject(mineItems([queued(pr)], { workspaceOf: () => workspace, context: { 'o/r#7': context } }))[0];
  const context = await contextOf(pr, drawnWith({}));

  return widget(pr, drawnWith(context), context);
}

/** Somebody else's: its card from its review workspace's status and the queue's row, or null when nothing waits on the person. */
async function reviewCard(pr) {
  const status = statusOf(pr);
  const row = {
    ...queued(pr), fresh: true, reviewRequested: pr.reviewers.includes('dev'), ...(pr.reviews.some((r) => r.author === 'dev') ? { reviewedAt: pr.reviews.filter((r) => r.author === 'dev').pop().submittedAt } : {}),
  };
  const drawnWith = (context) => oneRowPerSubject([
    ...workspaceItems({ statuses: { 'lte-pr-7': status }, workspaces: [{ name: 'lte-pr-7', repo: 'o/r', createdAt: at(0) }], context: { 'o/r#7': context }, reviewed: new Set(row.reviewedAt ? ['o/r#7'] : []) }),
    ...reviewingItems([row], [], { context: { 'o/r#7': context }, workspaceOf: () => 'lte-pr-7' }),
  ])[0];
  const first = drawnWith({});
  const context = first ? await contextOf(pr, first) : {};
  const item = drawnWith(context);

  return item ? widget(pr, item, context) : null;
}

const COMMENTED = review('b-reviewer', 'COMMENTED', '', 5);
/** `[name, the pull request, the face, the rows under it]`: '' for the place's own way on, since nothing is to be done. */
const APPROVED = [
  ['approved with "LGTM"', {}, 'Squash and merge', ['Merge', 'Read the feedback']],
  ['approved without a word', { reviews: [review('a-reviewer', 'APPROVED')] }, 'Squash and merge', ['Merge']],
  ['approved, and a thread of the reviewer open', { threads: [thread()] }, 'Squash and merge', ['Merge', 'Read the feedback', 'Address the feedback']],
  ['approved, two replies drafted and marked good', { threads: [thread()], drafts: [draft('approved'), draft('approved')] }, 'Squash and merge', ['Merge', 'Send 2 replies', 'Read the feedback', 'Address the feedback']],
  ['approved, one of two replies still to go', { threads: [thread()], drafts: [draft('approved'), draft('pending')] }, 'Squash and merge', ['Merge', 'Review 1 reply', 'Send 2 replies (waits)', 'Read the feedback', 'Address the feedback']],
  ['approved, and somebody else only commented', { reviews: [COMMENTED, LGTM] }, 'Squash and merge', ['Merge', 'Read the feedback', 'Re-request review']],
  ['approved, checks running', { ci: { total: 3, failing: 0, pending: 1 } }, '', ['Read the feedback']],
  ['approved, a check fails', { ci: { total: 3, failing: 1, pending: 0 } }, 'Fix checks with the agent', ['See the failing checks', 'Re-run failed checks', 'Read the feedback']],
  ['approved, with conflicts', { merge: 'dirty' }, 'Resolve conflicts', ['Resolve conflicts on GitHub', 'Read the feedback']],
  ['approved, behind its base', { merge: 'behind' }, 'Update branch on GitHub', ['Read the feedback']],
  ['approved, blocked, a thread open', { merge: 'blocked', threads: [thread()] }, 'Address the feedback', ['Read the feedback']],
  ['approved, blocked for another reason', { merge: 'blocked' }, '', ['Read the feedback']],
  ['approved, only squashing allowed', { allowed: { squash: true, merge: false } }, 'Squash and merge', ['Read the feedback']],
  ['approved, only merge commits allowed', { allowed: { squash: false, merge: true } }, 'Merge', ['Read the feedback']],
  ['approved, neither allowed', { allowed: { squash: false, merge: false } }, 'Merge on GitHub', ['Read the feedback']],
];

/** The same before the approval. The pull request is blocked until then, as GitHub has it. */
const CHANGES = review('a-reviewer', 'CHANGES_REQUESTED', 'Please cover the other case.');
const RUNNING = { total: 3, failing: 0, pending: 1 };
const RED = { total: 3, failing: 1, pending: 0 };
const asked = { approved: false, merge: 'blocked', reviews: [], reviewers: ['a-reviewer'] };
const nobody = { ...asked, reviewers: [] };
const changes = { ...nobody, reviews: [CHANGES] };
const BEFORE = [
  ['nobody was ever asked', nobody, 'Request reviewers', []],
  ['it waits for its reviewer', asked, '', []],
  ['it waits for its reviewer, who looked before', { ...asked, reviews: [review('a-reviewer', 'COMMENTED')], reviewers: ['b-reviewer'] }, '', ['Re-request review']],
  ['two replies drafted, one still to go', { ...changes, threads: [thread()], drafts: [draft('approved'), draft('pending')] }, 'Review 1 reply', ['Send 2 replies (waits)', 'Send and re-request review (waits)', 'Re-request review only', 'Read the feedback', 'Address the feedback']],
  ['two replies drafted, all good', { ...changes, threads: [thread()], drafts: [draft('approved'), draft('approved')] }, 'Send 2 replies', ['Send and re-request review', 'Re-request review only', 'Read the feedback', 'Address the feedback']],
  ['replies drafted, and a check fails', { ...changes, threads: [thread()], ci: RED, drafts: [draft('approved')] }, 'Send 1 reply', ['Send and re-request review', 'Re-request review only', 'See the failing checks', 'Re-run failed checks', 'Read the feedback', 'Address the feedback', 'Fix checks with the agent']],
  ['conflicts', { ...asked, merge: 'dirty' }, 'Resolve conflicts', ['Resolve conflicts on GitHub']],
  ['conflicts, and a check fails', { ...asked, merge: 'dirty', ci: RED }, 'Resolve conflicts', ['Resolve conflicts on GitHub', 'See the failing checks', 'Re-run failed checks', 'Fix checks with the agent']],
  ['a check fails', { ...asked, ci: RED }, 'Fix checks with the agent', ['See the failing checks', 'Re-run failed checks']],
  ['a check fails, and changes are asked for', { ...changes, ci: RED }, 'Fix checks with the agent', ['See the failing checks', 'Re-run failed checks', 'Read the feedback', 'Re-request review', 'Address the feedback']],
  ['changes asked for', changes, 'Address the feedback', ['Read the feedback', 'Re-request review']],
  ['changes asked for, and checks run', { ...changes, ci: RUNNING }, 'Address the feedback', ['Read the feedback', 'Re-request review']],
  ['a thread of a comment waits', { ...nobody, reviews: [review('a-reviewer', 'COMMENTED')], threads: [thread()] }, 'Address the feedback', ['Read the feedback', 'Re-request review']],
  ['changes asked for, and pushed since', { ...changes, pushed: 30 }, 'Re-request review', ['Read the feedback', 'Request reviewers', 'Address the feedback']],
  ['changes asked for, every thread answered', { ...changes, threads: [thread('dev')], answers: [15] }, 'Re-request review', ['Read the feedback', 'Request reviewers', 'Address the feedback']],
  ['changes asked for and pushed since, and a thread still waits', { ...changes, pushed: 30, threads: [thread()] }, 'Address the feedback', ['Read the feedback', 'Re-request review']],
  ['pushed since, and its checks still run', { ...changes, pushed: 30, ci: RUNNING }, '', ['Read the feedback', 'Re-request review', 'Request reviewers', 'Address the feedback']],
  ['reviewed, and nobody is asked again', { ...nobody, reviews: [review('a-reviewer', 'COMMENTED')] }, 'Re-request review', ['Request reviewers']],
  ['a draft whose checks pass', { ...nobody, draft: true }, 'Mark ready for review', ['Request reviewers']],
  ['a draft whose checks run', { ...nobody, draft: true, ci: RUNNING }, '', ['Request reviewers']],
  ['a draft with a failing check', { ...nobody, draft: true, ci: RED }, 'Fix checks with the agent', ['See the failing checks', 'Re-run failed checks']],
  ['behind its base, with nobody to approve it', { ...asked, merge: 'behind' }, 'Update branch on GitHub', []],
];

for (const [name, over, face, rows] of [...APPROVED, ...BEFORE]) {
  test(`${ name }: the workspace window, the pull request window and the card say the same`, async() => {
    const pr = pull(over);
    const want = { face, rows };

    assert.deepEqual(drawn(rail(pr)), want, 'the workspace window');
    assert.deepEqual(drawn(view(pr)), want, 'the pull request window');
    const mine = drawn((await card(pr)).button);

    // With nothing to do the card keeps the face it has for its place in the list.
    assert.deepEqual(face ? mine : { ...mine, face: '' }, want, 'the card');
  });
}

test('a pull request window with no workspace has no agent to start: going to look is its face', () => {
  assert.equal(drawn(view(pull({ ci: { total: 3, failing: 1, pending: 0 } }), { hosted: false })).face, 'See the failing checks');
  assert.equal(drawn(view(pull({ merge: 'dirty' }), { hosted: false })).face, 'Resolve conflicts on GitHub');
  assert.deepEqual(drawn(view(pull(), { hosted: false })), { face: 'Squash and merge', rows: ['Merge', 'Read the feedback'] });
});

test('none of the three offers a merge that can\'t be made, nor one of somebody else\'s', async() => {
  const states = {
    'a draft':                  { approved: false, draft: true, reviews: [] },
    'an approved draft':        { draft: true },
    'changes asked for':        { approved: false, merge: 'blocked', reviews: [review('a-reviewer', 'CHANGES_REQUESTED', 'No')] },
    'waiting for its reviewer': asked,
    'nobody asked':             nobody,
    'merged':                   { merged: true, state: 'MERGED' },
    'closed':                   { state: 'CLOSED' },
    'checks failing':           { ci: { total: 3, failing: 1, pending: 0 } },
    'checks running':           { ci: { total: 3, failing: 0, pending: 1 } },
  };
  const merges = (button) => button.items.filter((i) => /^merge/.test(i.id)).map((i) => i.id);

  for (const [name, over] of Object.entries(states)) {
    const pr = pull(over);

    assert.deepEqual(merges(rail(pr)), [], `${ name }: the workspace window`);
    assert.deepEqual(merges(view(pr)), [], `${ name }: the pull request window`);
    if (!pr.merged && pr.state === 'OPEN') {
      assert.deepEqual(merges((await card(pr)).button), [], `${ name }: the card`);
    }
  }
  assert.deepEqual(merges(view(pull(), { viewer: 'someone-else' })), [], 'theirs is theirs to merge');
  assert.equal(actionApplies('merge-commit', { open: true, approved: false }), false, 'neither way applies before the approval');
});

test('an approval\'s own words are to read, not to answer; a thread of the same reviewer still is', () => {
  assert.equal(viewOf(pull()).needsYou, 0, '"LGTM" was "1 to answer"');
  assert.equal(viewOf(pull({ threads: [thread()] })).needsYou, 1);
  assert.equal(viewOf(pull({ threads: [thread('a-reviewer', true)] })).needsYou, 0);
  assert.equal(viewOf(pull({ approved: false, reviews: [review('a-reviewer', 'COMMENTED', 'What about the other case?')] })).needsYou, 1, 'a comment is still an answer owed');
});

test('what can be merged is the merge card, whatever else waits on the pull request', async() => {
  const drafted = await card(pull({ threads: [thread()], drafts: [draft('approved')] }));

  assert.equal(drafted.item.task, 'merge');
  assert.ok(drafted.item.chips.includes('Replies drafted, not sent'));
  const [thin] = oneRowPerSubject(mineItems([{ ...queued(pull()), body: '' }]));

  assert.equal(thin.task, 'merge', 'a short description does not come before merging');
  assert.equal((await card(pull({ ci: { total: 3, failing: 1, pending: 0 } }))).item.task, 'pr-red');
});

test('the card merges from My Work, and its other steps go where they are done', async() => {
  const press = async(over) => (await card(pull(over))).actions.primary;
  const { item, actions } = await card(pull());
  const behind = await press({ merge: 'behind' });

  assert.deepEqual([actions.primary.rule, actions.primary.id, actions.primary.label], ['merge', 'merge', 'Squash and merge'], 'no dots: the press asks and merges');
  assert.equal(faceDoes(item, actions.primary), 'asks, then merges it on GitHub');
  assert.deepEqual([behind.rule, behind.url], ['place', 'https://github.com/o/r/pull/7']);
  assert.equal((await press({ merge: 'dirty' })).rule, 'start');
  const at = (id, one = item) => stepPress(one, { id, label: id });

  assert.deepEqual([at('see-checks').rule, at('see-checks').link], ['workspace', { open: 'pr', focus: 'tab:checks' }]);
  assert.deepEqual([at('read-feedback', { ...item, workspace: '' }).rule, at('read-feedback', { ...item, workspace: '' }).pr], ['pr', { repo: 'o/r', number: 7 }]);
  assert.equal(at('send-replies').label, 'send-replies…', 'the card goes to Send, it does not send');
  assert.equal(at('rerun-ci').rule, 'rerun');
});

/** Somebody else's pull request, which the person ('dev') was asked to review. */
const theirs = (over = {}) => pull({
  author: 'a-writer', approved: false, merge: 'blocked', reviews: [], reviewers: ['dev'], ...over,
});
const finding = (id, status = 'pending', min = 20) => ({ id, status, path: 'src/a.ts', created_at: at(min) });
const three = (status) => [finding(1, status), finding(2, status), finding(3, status)];
const DONE = { state: 'complete', updatedAt: at(8) };
const said = { ...theirs(), reviews: [review('dev', 'COMMENTED', 'See inside')], reviewers: [] };
const SHIP = 'Ship it without comments';
const REVIEWS = [
  ['nobody has looked yet', {}, 'Start the review', [SHIP]],
  ['the agent reviews it, nothing to read yet', { run: { state: 'running', updatedAt: at(8) }, agent: 'working' }, '', [SHIP]],
  ['the agent still reviews it, and all it found so far is good', { run: { state: 'running', updatedAt: at(8) }, agent: 'working', comments: three('approved') }, '', ['Post and ask for changes', 'Post and approve', 'Post as comments only', 'Add a summary', SHIP]],
  ['every finding set aside, of a pass that was stopped', { run: { state: 'idle', updatedAt: at(8) }, comments: three('skipped') }, SHIP, []],
  ['shipped without comments, every finding skipped by it', { run: DONE, comments: three('skipped'), reviews: [review('dev', 'APPROVED')], reviewers: [] }, '', []],
  ['three findings to go through, and two replies', { run: DONE, comments: three('pending'), drafts: [draft('pending'), { ...draft('pending'), id: 33 }] }, 'Review 3 findings and 2 replies', ['Send 2 replies (waits)', 'Mark all 3 good', 'Add a summary', SHIP]],
  ['every finding good', { run: DONE, comments: three('approved') }, 'Post 3 findings and ask for changes', ['Post and approve', 'Post as comments only', 'Add a summary', SHIP]],
  ['every finding and reply good', { run: DONE, comments: three('approved'), drafts: [draft('approved')] }, 'Post 3 findings and ask for changes', ['Send 1 reply', 'Post 3 findings and approve', 'Post 3 findings as comments only', 'Post 3 findings and 1 reply as comments only', 'Add a summary', SHIP]],
  ['the agent found nothing', { run: DONE }, SHIP, []],
  ['new commits since the review', { ...said, pushed: 30 }, 'See the new commits', [SHIP]],
  ['new commits, and the agent has been over them', { ...said, pushed: 30, comments: [finding(1, 'pending', 40)] }, 'Review 1 finding', ['Add a summary', SHIP, 'See the new commits']],
  ['the author answered', { ...said, answers: [30] }, 'Read the replies', [SHIP]],
  ['asked to look again, with nothing new', { ...said, reviewers: ['dev'] }, 'Look again', [SHIP]],
  ['it waits for its author', { ...said, reviewers: [] }, '', [SHIP]],
  ['approved by the person', { ...said, reviews: [review('dev', 'APPROVED')] }, '', []],
];

/** `button` drawn is `want`; what it was instead is in the message, which is all a run of many files keeps. */
const says = (button, want, where) => assert.deepEqual(drawn(button), want, `${ where }: ${ JSON.stringify(drawn(button)) }`);

for (const [name, over, face, rows] of REVIEWS) {
  test(`somebody else's, ${ name }: the three places say the same`, async() => {
    const pr = theirs(over);
    const want = { face, rows };

    // Marking them all good is a press of the window's own: the other two could only go there, which the face does.
    const elsewhere = { face, rows: rows.filter((row) => !/^Mark all/.test(row)) };

    says(rail(pr), elsewhere, 'the workspace window');
    says(view(pr), want, 'the pull request window');
    const card = await reviewCard(pr);

    // Nothing waits on the person: no card, or the agent's own.
    if (face) {
      says(card.button, elsewhere, `the card (${ card.item.task })`);
      assert.equal(card.actions.menu.some((m) => m.id === 'url' && m.label === 'Open on GitHub'), true, 'its way to GitHub, whatever its workspace says of links');
    } else {
      assert.ok(!card || !REVIEW_PR_TASKS.includes(card.item.task), `${ card?.item.task }: ${ JSON.stringify(drawn(card?.button || { items: [] })) }`);
    }
  });
}

test('the workspace waits for a review\'s findings: GitHub\'s item alone never says that none was made', () => {
  const pr = theirs({ run: DONE, comments: three('pending') });
  const waits = (held) => member(RAIL, 'railReading()').call({ isViewer: false, columnRead: false, provisional: null, ...held });
  const early = heldBy(pr, { whole: false });

  assert.deepEqual([!!early.prDetail, waits(early)], [true, true], 'the pull request is here, its findings are not');
  assert.doesNotMatch(drawn(rail(pr, early)).face, /Start the review/, 'and a read that never comes does not say so either');
  const steps = (held) => member(RAIL, 'prSteps()', { ownNext, reviewNext, bumpNext, reviewGoesTo, prActionId, allowedMerges: () => ({}) }).call({ ...held, lookingBack: false, bump: null, findingVerdict: 'requestChanges', actionFacts: { open: true, findings: 1, findingsToGo: 1 } });

  assert.equal(steps(early), null, 'nor counts what it has not read');
  assert.equal(steps(heldBy(pr)).face, prActionId('go-findings'));
  assert.deepEqual([waits(heldBy(pr)), drawn(rail(pr)).face], [false, 'Review 3 findings']);

  const mine = heldBy(pull(), { whole: false });

  assert.equal(waits(mine), false, 'the person\'s own needs GitHub\'s item only');
});

test('no row is a dead press: the workspace runs it or knows where it is, the window has a case for it, and the card does what its words say', async() => {
  const runs = constant(RAIL, 'STEP_RUNS');
  const places = constant(RAIL, 'STEP_AT');
  const pages = ['merge-github', 'update-branch', 'conflicts-github', 'open-github'];
  const presses = new Map();

  for (const pr of [...[...APPROVED, ...BEFORE].map(([, over]) => pull(over)), ...REVIEWS.map(([, over]) => theirs(over)), ...BUMPS.map(([, bot]) => bot)]) {
    for (const id of rail(pr).items.filter((i) => i.own && String(i.host).startsWith('step:')).map((i) => i.host.slice(5))) {
      assert.ok(id === 'post-findings' || runs[id] || places[id] || pages.includes(id), `the workspace: ${ id }`);
      assert.ok(!runs[id] || new RegExp(`\\n    (async )?${ runs[id] }\\(`).test(RAIL), `the workspace: ${ id } runs ${ runs[id] }`);
    }
    for (const row of [prFace(viewOf(pr)), ...prMenu(viewOf(pr))].filter((r) => !r.divider && !r.href && !r.id.startsWith('post:') && r.id !== 'resolve-conflicts')) {
      // Resolving conflicts is a prompt, which goes to the workspace's conversation (pressAction).
      assert.match(VIEW, new RegExp(`\\n  case '${ row.id }':`), `the window: ${ row.id }`);
    }
    if (pr.bump) {
      continue;
    }
    const its = pr.author === 'dev' ? await card(pr) : await reviewCard(pr);

    for (const row of its?.actions.steps || []) {
      presses.set(row.step || row.id, stepPress(its.item, row).rule);
    }
  }
  const rules = Object.fromEntries(presses);

  // What starts an agent, what writes on GitHub after a question, and what only goes to where it is done.
  assert.deepEqual(Object.keys(rules).filter((id) => rules[id] === 'start').sort(), ['address-feedback', 'fix-ci', 'resolve-conflicts', 'start-review'], JSON.stringify(rules));
  assert.deepEqual([rules.merge, rules['merge-commit'], rules['mark-ready'], rules['rerun-ci']], ['merge', 'merge', 'ready', 'rerun']);
  for (const id of ['go-findings', 'post-findings', 'post:shipWithComments', 'send-replies', 'read-replies', 'look-again', 'add-summary', 'ship-without', 'see-checks', 'read-feedback']) {
    assert.ok(['workspace', 'pr'].includes(rules[id]), `${ id }: ${ rules[id] }`);
  }
});

/** A bot's bump, reviewed by the agent or not yet. */
const bump = (verdict, over = {}) => pull({
  author: 'dependabot[bot]', approved: false, merge: 'blocked', reviews: [], reviewers: [], bump: { verdict: verdict || '', reviewed: verdict !== null }, ...over,
});
const BUMPS = [
  ['the agent says merge, and its checks passed', bump('merge'), 'Approve, squash and merge', ['Approve and merge', 'Review again', 'Forget review']],
  ['the same where only merge commits are allowed', bump('merge', { allowed: { squash: false, merge: true } }), 'Approve and merge', ['Review again', 'Forget review']],
  ['the agent says merge, and a check fails', bump('merge', { ci: RED }), 'Review again', ['Forget review']],
  ['the agent says merge, and its checks run', bump('merge', { ci: RUNNING }), '', ['Review again', 'Forget review'], 'checks are running'],
  ['the agent says merge, and there are no checks', bump('merge', { ci: null }), '', ['Review again', 'Forget review'], 'no checks'],
  ['the agent says merge, and it conflicts', bump('merge', { merge: 'dirty' }), '', ['Review again', 'Forget review'], 'conflicts'],
  ['the agent says merge, and it is behind', bump('merge', { merge: 'behind' }), '', ['Review again', 'Forget review'], 'behind its base branch'],
  ['the agent says merge, and it is a draft', bump('merge', { draft: true }), '', ['Review again', 'Forget review'], 'still a draft'],
  ['the agent says stop', bump('stop'), 'Review again', ['Forget review']],
  ['not reviewed', bump(null), 'Review the bump', []],
];

/** Its row on Dependabot's list, as dev-api answers it (ext-api/github-service.mjs openDependabotPrs). */
const botRow = (pr) => ({
  repo: 'o/r', number: 7, title: 'Bump table from 4.1.0 to 4.2.0', packageName: 'table', fromVersion: '4.1.0', toVersion: '4.2.0', url: 'https://github.com/o/r/pull/7', draft: pr.draft, approved: false, mergeable: pr.merge !== 'dirty', mergeState: pr.merge.toUpperCase(), ci: pr.ci, updatedAt: at(9),
});

for (const [name, pr, face, rows, waits = ''] of BUMPS) {
  test(`a bump, ${ name }: its windows, its card and its row say the same`, () => {
    const want = { face, rows };
    const reviews = pr.bump.reviewed ? { 7: { verdict: pr.bump.verdict.toUpperCase(), workspace: 'lte-pr-7' } } : {};
    const [item] = dependabotItems({ repo: 'o/r', prs: [botRow(pr)], reviews });
    const card = widget(pr, item, {});

    says(rail(pr), want, 'the workspace window');
    says(view(pr), want, 'the pull request window');
    says(card.button, want, 'the card, which has no "Start the review"');
    const row = rowActions('bot', botRow(pr), { review: reviews[7] || null, merges: pr.allowed });

    assert.deepEqual([row.primary, ...row.menu].map((r) => r.label), face ? [face, ...rows, 'Open on GitHub'] : ['Open on GitHub', ...rows], 'the row');
    const said = pr.bump.verdict ? ` · review says ${ pr.bump.verdict }` : '';

    assert.equal(prepLineOf(item).text, `table 4.1.0 → 4.2.0${ said }${ waits ? ` · ${ waits }` : '' }`, 'the card says what it waits for');
    if (!face) {
      assert.deepEqual([rail(pr), view(pr), card.button].map((b) => b.face.label), ['Open the pull request', 'Open on GitHub', 'Open on GitHub'], 'each place its own way on');
      assert.deepEqual([card.actions.primary.rule, card.actions.primary.url], ['place', 'https://github.com/o/r/pull/7']);
      assert.equal(nextUpTone(item).tone, 'waiting', 'nothing of it is the person\'s to do');
    }
    // About the agent's review, both: no line between them.
    for (const button of [rail(pr), view(pr), card.button].filter(() => rows.includes('Forget review'))) {
      const groups = button.items.filter((i) => ['bot-review', 'bot-forget'].includes(i.id)).map((i) => i.group);

      assert.equal(new Set(groups).size, 1, JSON.stringify(button.items.map((i) => [i.id, i.group])));
    }
    if (/merge$/.test(face)) {
      assert.equal(faceDoes(item, card.actions.primary), 'asks, then approves and merges it on GitHub');
    }
  });
}

test('a bump\'s conflicts are read from the server before this one too, and a check that fails after "merge" is the bump\'s fault', () => {
  const { mergeState, ...before } = botRow(bump('merge', { merge: 'dirty' }));
  const itemOf = (row) => dependabotItems({ repo: 'o/r', prs: [row], reviews: { 7: { verdict: 'MERGE', workspace: 'lte-pr-7' } } })[0];

  assert.equal(mergeState, 'DIRTY');
  assert.equal(itemOf(before).data.waits, 'conflicts');
  const red = itemOf(botRow(bump('merge', { ci: RED })));

  assert.deepEqual([red.data.waits, nextUpTone(red).tone], ['', 'error']);
  // Its workspace is there to open, and none is made for a bump without one.
  const opens = (item) => nextUpRowActions(item).menu.filter((m) => m.id === 'open-workspace').map((m) => m.workspace);

  assert.deepEqual([opens(red), opens({ ...red, workspace: '' })], [['lte-pr-7'], []]);
});

test('"Ship it without comments" says why it comes first: on the card, and after the window\'s headline', async() => {
  const saidOf = async(over) => {
    const pr = theirs(over);
    const { item, steps } = await reviewCard(pr);

    return [prepLineOf({ ...item, data: { ...item.data, pr: queued(pr) } }, { why: steps.why }).text, prStatusLine(viewOf(pr)).clauses[0]];
  };
  const clause = (text) => ({ text, tone: 'muted', to: '' });

  // The usual way back to it: approved with the findings skipped, they pushed, and the agent has been over that.
  const again = { reviews: [review('dev', 'APPROVED', '')], pushed: 30, run: { state: 'complete', updatedAt: at(40) } };

  for (const [over, why] of [
    [{}, 'your agent found nothing to raise'],
    [{ comments: three('skipped') }, 'you skipped all 3 findings'],
    [{ comments: [finding(1, 'skipped')] }, 'you skipped the one finding'],
    [{ ...again, comments: three('skipped') }, 'your agent found nothing new to raise'],
    [again, 'your agent found nothing new to raise'],
  ]) {
    const [card, window] = await saidOf({ run: DONE, ...over });

    assert.equal(card, `@a-writer · ${ why }`, `the card: ${ card }`);
    assert.deepEqual(window, clause(`${ why[0].toUpperCase() }${ why.slice(1) }.`), `the window: ${ JSON.stringify(window) }`);
  }
  // Two clauses: the view ends the first one itself, and "to raise.. 3 checks running" is no sentence.
  assert.match(VIEW, /\{\{ c\.text \}\}\{\{ i < statusLine\.clauses\.length - 1 \? '\.' : '' \}\}/);
  assert.deepEqual(prStatusLine(viewOf(theirs({ run: DONE, ci: RUNNING }))).clauses.map((c) => c.text), ['Your agent found nothing to raise', `${ RUNNING.pending } check${ RUNNING.pending === 1 ? '' : 's' } running`]);
  // Nothing to say where the face speaks for itself.
  assert.doesNotMatch(JSON.stringify(await saidOf({ run: DONE, comments: three('approved') })), /nothing (new )?to raise|skipped/);
  assert.match(WIDGET, /return prepLineOf\(this\.withPr\(item\), \{ [^\n]+ why: this\.stepsOf\(item\)\?\.why \|\| '' \}\);/);
});

test('the agent\'s icon is on what starts the agent, in all three places, and never on what only looks', async() => {
  const starts = (button, actions, item) => member(WIDGET, 'faceStarts(item)', { STEP: '__step', stepPress }).call({ buttonOf: () => button, actionsOf: () => actions, primaryOf: () => actions.primary }, item);
  const onCard = async(pr) => {
    const { button, actions, item } = pr.author === 'dev' ? await card(pr) : await reviewCard(pr);

    return [button.face.label, starts(button, actions, item)];
  };

  assert.deepEqual(await onCard(theirs()), ['Start the review', true]);
  assert.deepEqual(await onCard(pull({ ci: RED })), ['Fix checks with the agent', true]);
  assert.deepEqual(await onCard(theirs({ run: DONE, comments: three('pending') })), ['Review 3 findings', false]);
  assert.deepEqual(await onCard(theirs({ ...said, pushed: 30 })), ['See the new commits', false], 'the card goes to them in its workspace');
  assert.deepEqual(await onCard(pull()), ['Squash and merge', false]);
  // The two windows' presses are the action's own, so its kind says it.
  for (const pr of [theirs(), pull({ ci: RED })]) {
    assert.deepEqual([rail(pr), view(pr)].map((b) => b.face.kind), ['prompt', 'prompt']);
  }
  assert.deepEqual([rail(pull()), view(pull())].map((b) => b.face.kind), ['builtin', 'builtin']);
  assert.match(RAIL, /\n        agent: {5}!!this\.railButton\.face && this\.railButton\.face\.kind !== 'builtin',\n/);
  assert.equal(VIEW.split(':agent="!!prButton.face && prButton.face.kind !== \'builtin\'"').length, 3, 'the window\'s header, and its phone\'s bar');
  assert.match(WIDGET, /:agent="faceStarts\(item\)"/);
  assert.match(read('components/actions/ActionButton.vue'), /:left-icon="agent && face \? 'icon-ai' : ''"/);
  // Beside the label's own box: inside it, a card's one-line label left the icon no gap.
  assert.match(read('components/SplitButton.vue'), /split-btn__left-icon`"\n\s+aria-hidden="true"\n\s+\/>\n\s+<span class="split-btn__text">/);
});

test('a bump the agent has reviewed is one card, not its workspace\'s "Start the review" as well', () => {
  const pr = bump('merge');
  const { kind, stage, label, tone } = statusOf(pr);
  const ours = workspaceItems({ statuses: { 'lte-pr-7': { kind, stage, label, tone, pr: 7, agent: 'idle' } }, workspaces: [{ name: 'lte-pr-7', repo: 'o/r', createdAt: at(0) }] });
  const listed = dependabotItems({ repo: 'o/r', prs: [{ ...queued(pr), ci: pr.ci }], reviews: { 7: { verdict: 'MERGE' } } });

  assert.deepEqual(ours.map((i) => i.task), ['review-unstarted'], 'what its workspace alone would say');
  const cards = oneRowPerSubject([...ours, ...listed]);

  assert.deepEqual(cards.map((i) => [i.task, i.workspace, i.chips]), [['dependabot', 'lte-pr-7', []]]);
  // Findings that wait there are still told, and an agent at work on it is its own card.
  const posts = { ...ours[0], task: 'review-post' };

  assert.deepEqual(oneRowPerSubject([posts, ...listed]).map((i) => [i.task, i.chips.length]), [['dependabot', 1]]);
  assert.equal(oneRowPerSubject([{ ...ours[0], task: 'review-running' }, ...listed])[0].task, 'review-running');
});

test('the words of a step are the same in Edit actions, and every place lists the steps in the same order', () => {
  for (const [id, label] of Object.entries(OWN_WORDS)) {
    assert.equal(SHIPPED_ACTIONS[id].label, label, id);
  }
  const steps = (id) => defaultSelection(id).filter((one) => one in OWN_WORDS || /^merge/.test(one));

  assert.deepEqual(steps('fix-approved').slice(0, 3), ['merge', 'merge-commit', 'merge-github']);
  for (const id of ['pr-view', 'next-merge', 'next-behind', 'next-pr-red', 'next-conflicts', 'next-pr-ongoing']) {
    assert.deepEqual(steps(id), steps('fix-approved'), id);
  }
});
