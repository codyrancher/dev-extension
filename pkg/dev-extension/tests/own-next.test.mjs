// The person, 2026-12-29: "The actions we see on the pull request modal should be consistent with what we see on the
// workspace modal itself." One pull request, asked in the three places that say what is next on it: the workspace
// window's button (WorkspaceRail), the pull request window's (WorkspacePr) and its card in My Work (NextUpWidget), each
// through its own code. Approved, the three have the same face and the same rows in the same order; an approval that only
// says "LGTM" is no feedback to answer; and none of them ever offers to merge what can't be merged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import {
  actionButton, railActionId, railContextId, prActionId, placeActionId, defaultSelection, SHIPPED_ACTIONS, OWN_PR_TASKS,
} from '../action-registry.mjs';
import { actionApplies, applicableAction, withDelete } from '../action-applies.mjs';
import { ownNext, goesTo, OWN_WORDS } from '../own-next.mjs';
import { mergeRows } from '../merge-ways.mjs';
import { stageFacts, queueFacts, feedbackCount } from '../stage-facts.mjs';
import { praiseOf } from '../stage-derive.mjs';
import {
  prFace, prMenu, viewFacts, reviewerStates, rerequestEligible, timeline,
} from '../components/pr/pr-view.mjs';
import { walkThreads, walkBoxes, reviewCardOf } from '../components/review/walk.mjs';
import { PART_FROM } from '../ext-api/github-store.mjs';
import { nextUpDataRig } from './home-data-rig.mjs';
import { nextUpRowActions, stepPress, mineItems, oneRowPerSubject, dependabotItems, faceDoes } from '../next-up.mjs';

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
  author: 'dev', approved: true, draft: false, merged: false, state: 'OPEN', merge: 'clean', ci: GREEN, reviewers: [], reviews: [LGTM], threads: [], drafts: [], allowed: {}, ...over,
});

/** A review as GitHub's store keeps it: that it said something, not what. */
const stored = (pr) => PART_FROM.reviews(pr.reviews.map((r) => ({ id: r.id, user: { login: r.author }, state: r.state, submitted_at: r.submittedAt, body: r.body })));

const detailOf = (pr) => ({
  meta: {
    number: 7, title: 'Menu stays open', author: pr.author, state: pr.state, merged: pr.merged, draft: pr.draft, approved: pr.approved, mergeableState: pr.merge, ci: pr.ci, reviewers: pr.reviewers, url: 'https://github.com/o/r/pull/7', headSha: 'abc',
  },
  reviews: stored(pr), threads: pr.threads.map((t) => ({ resolved: t.resolved, lastAuthor: t.lastAuthor })), discussion: [], reviewComments: [], replyDrafts: pr.drafts, commits: [],
});
const tally = (pr) => (pr.drafts.length ? { all: pr.drafts.length, good: pr.drafts.filter((d) => d.status === 'approved').length } : null);

/** A button as compared: its face and the rows under it, in words; what only one place has is left out. */
const EXTRA = ['open-pr-view', 'open-github', 'delete-workspace', 'open-at-item', 'finish-github'];
const drawn = (button) => ({
  face: EXTRA.includes(button.face?.id) || !button.face ? '' : button.face.label.replace(/…$/, ''),
  rows: button.items.filter((i) => !i.isFace && !EXTRA.includes(i.id)).map((i) => `${ i.label.replace(/…$/, '') }${ i.disabled ? ' (waits)' : '' }`),
});

function rail(pr, { stage = 'approved' } = {}) {
  const status = { kind: 'fix', stage, pr: 7 };
  const actionFacts = stageFacts({ status, detail: detailOf(pr), viewer: 'dev', drafted: tally(pr), repo: 'o/r' });
  const own = { status, shown: stage, lookingBack: false, actionFacts, repo: 'o/r' };
  const step = withDelete(applicableAction(stageAction(status, stage, 0, null, false, actionFacts), actionFacts));
  const actions = [step.primary, ...step.tools].filter(Boolean).map((b) => ({ ...b, key: `you:${ b.label }` }));

  return member(RAIL, 'railButton()', {
    actionButton, railActionId, railContextId, goesTo, OPEN_PR: 'open-pr-view', OPEN_GITHUB: 'open-github', STEP: 'step:', MEMBERS: 'members', actionsDoc: () => null,
  }).call({
    ...own, ownSteps: member(RAIL, 'ownSteps()', { ownNext, allowedMerges: () => pr.allowed }).call(own), railVars: { repo: 'o/r', pr: '#7', prNumber: '7', prUrl: 'https://github.com/o/r/pull/7', context: 'c', failures: 'f' }, canShare: false, actionLayout: { lead: { chosen: actions[0], actions } },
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
  const threads = pr.threads.map((t) => ({ ...t, drafts: pr.drafts }));
  const items = timeline({ threads, reviews: pr.reviews, author: pr.author });
  const reviewCards = new Map(items.filter((i) => i.kind === 'review').map((i) => [Number(i.review.id), reviewCardOf(i)]).filter(([, card]) => card));
  const { attention } = walkThreads({
    items, states: Object.fromEntries(pr.threads.map((t) => [t.id, { resolved: t.resolved }])), viewer, own, reviewCards,
  });
  const ref = (value) => ({ value });

  return viewComputed('viewState', {
    repo: ref('o/r'), ownPr: ref(own), hosted: ref(hosted), detail: ref(detail), viewerLogin: () => viewer, reviewerRows: ref(reviewerStates(detail.meta, detail.reviews)), events: ref([]), repliesCount: ref(tally(pr)), walkBoxList: ref(walkBoxes(attention)), openComments: ref([]), localComments: ref([]), sinceReview: ref(null), props: {},
    tab: ref('conversation'), rerequestEligible, feedbackCount, praiseOf, allowedMerges: () => pr.allowed,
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
  repo: 'o/r', number: 7, title: 'Menu stays open', author: pr.author, url: 'https://github.com/o/r/pull/7', state: pr.state, merged: pr.merged, draft: pr.draft, approved: pr.approved, reviewDecision: pr.approved ? 'APPROVED' : 'REVIEW_REQUIRED', mergeState: pr.merge.toUpperCase(), checks: pr.ci, reviewers: pr.reviewers, body: 'x'.repeat(80), updatedAt: at(20), createdAt: at(0), reviews: pr.reviews.map((r) => ({ login: r.author, state: r.state, at: r.submittedAt })), changesBy: [],
});
/** What the card has read of it: the widget's own list of reads, through next-up-data.ts, answered as dev-api does, with the fields it asked for and no others. */
async function contextOf(pr, item) {
  const reads = member(WIDGET, 'contextReadsOf(items)', { OWN_PR_TASKS }).call({ prOf: () => queued(pr) }, [item]);
  const whole = { ...detailOf(pr), viewer: 'dev', localComments: [] };
  const { nextUpData, readContext } = await nextUpDataRig({
    pr: async(at) => Object.fromEntries((new URL(at, 'http://dev-api').searchParams.get('fields') || '').split(',').map((field) => [field, whole[field]])),
  });

  await readContext(reads);

  return nextUpData.context['o/r#7'] || {};
}

async function card(pr, { workspace = 'lte-issue-7' } = {}) {
  const row = queued(pr);
  const drawnWith = (context) => oneRowPerSubject(mineItems([row], { workspaceOf: () => workspace, context: { 'o/r#7': context } }))[0];
  const context = await contextOf(pr, drawnWith({}));
  const item = drawnWith(context);
  const deps = {
    actionButton, placeActionId, ownNext, goesTo, mergeRows, stepPress, nextUpRowActions, queueFacts, OWN_PR_TASKS, STEP: '__step', allowedMerges: () => pr.allowed, OWN_TASKS: new Set(), REVIEW_TASKS: new Set(), actionsDoc: () => null, withReasonRows: (actions) => actions, readyToAskAgain: () => false,
  };
  const at = {
    started: {}, reasons: [], work: { login: 'dev' }, withMade: (actions) => actions, prOf: () => row, askContextOf: () => context, varsOf: () => ({ repo: 'o/r', pr: '#7', prNumber: '7', prUrl: row.url, context: 'c', failures: 'f' }),
  };

  for (const name of ['readFactsOf', 'factsFor', 'stepsOf', 'actionsOf', 'buttonOf']) {
    at[name] = member(WIDGET, `${ name }(item)`, deps);
  }

  return { item, button: at.buttonOf(item), actions: at.actionsOf(item) };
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

for (const [name, over, face, rows] of APPROVED) {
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
    'a draft':                  { stage: 'draft', approved: false, draft: true, reviews: [] },
    'an approved draft':        { stage: 'draft', draft: true },
    'changes asked for':        { stage: 'feedback', approved: false, merge: 'blocked', reviews: [review('a-reviewer', 'CHANGES_REQUESTED', 'No')] },
    'waiting for its reviewer': { stage: 'review', approved: false, merge: 'blocked', reviewers: ['a-reviewer'], reviews: [] },
    'nobody asked':             { stage: 'review', approved: false, merge: 'blocked', reviews: [] },
    'merged':                   { stage: 'merged', merged: true, state: 'MERGED' },
    'closed':                   { state: 'CLOSED' },
    'checks failing':           { ci: { total: 3, failing: 1, pending: 0 } },
    'checks running':           { ci: { total: 3, failing: 0, pending: 1 } },
  };
  const merges = (button) => button.items.filter((i) => /^merge/.test(i.id)).map((i) => i.id);

  for (const [name, { stage, ...over }] of Object.entries(states)) {
    const pr = pull(over);

    assert.deepEqual(merges(rail(pr, { stage })), [], `${ name }: the workspace window`);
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

test('a bump its review cleared is approved and merged from its card, either way', () => {
  const [item] = dependabotItems({
    repo: 'o/r', prs: [{ number: 8, title: 'Bump a', url: 'u', ci: GREEN, branch: 'b' }], reviews: { 8: { verdict: 'MERGE', workspace: 'lte-pr-8' } },
  });
  const stepsOf = member(WIDGET, 'stepsOf(item)', { mergeRows, OWN_PR_TASKS, allowedMerges: () => ({}) });

  assert.deepEqual([nextUpRowActions(item).primary.rule, nextUpRowActions(item).primary.label], ['merge', 'Approve, squash and merge']);
  assert.deepEqual(stepsOf(item).rows.map((r) => r.label), ['Approve, squash and merge', 'Approve and merge', 'Review again']);
  assert.equal(faceDoes(item), 'asks, then approves and merges it on GitHub');
  assert.equal(stepsOf({ ...item, data: { ...item.data, kind: 'stopped' } }), null);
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
