// Open workspace on every card (open-workspace-brief spec v1 and its review round 1, 2026-12-07): every Next up card
// about an issue or a pull request, Dependabot's bumps aside, has "Open workspace" first in its caret, opening its
// workspace, or making it first with no agent. Pure where next-up.mjs decides; the runner run as Chrome runs it, with
// its imports stubbed; the widget's own methods run over a `this` of the test's; the rest read from the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  TASKS, nextUpRowActions, faceRuleOf, otherItems, workspaceItems, oneRowPerSubject, reviewingItems, orderSettled, readyToAskAgain,
} from '../next-up.mjs';
import { withReasonRows } from '../snooze-reasons.mjs';
import { ACTIONS, needsOf } from '../row-actions.mjs';
import * as docsWork from '../docs-work.mjs';
import * as roomWords from '../room-words.mjs';
import { ANSWER_FEEDBACK_TEMPLATE } from '../review-prompt.mjs';
import { editedTemplate } from '../action-registry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, '..', file), 'utf8');
const now = new Date('2026-12-07T10:00:00Z');
const REPO = 'rancher/ui-configurable-views';
const card = (task, extra = {}) => ({
  key: `${ task }:k`, subject: `${ REPO }#8`, task, cls: 'work', repo: REPO, number: 8, url: `https://github.com/${ REPO }/pull/8`, at: '', changedAt: '', data: {}, ...extra,
});
const openRow = (item) => nextUpRowActions(item, now).menu.find((m) => m.id === 'open-workspace') || null;
const MAKES = 'None yet: makes one, starts no agent';

// ── Which cards have it ──

test('every card about a pull request or an issue has Open workspace, whatever its state', () => {
  const cards = {
    'the approved own pull request ("Ready to wrap up", Merge…)': card('merge'),
    'a red one':                                                   card('pr-red'),
    'one waiting on its review':                                   card('pr-ongoing', { data: { state: 'review' } }),
    'a draft':                                                     card('draft-green', { data: { draft: true } }),
    'changes requested':                                           card('changes-requested'),
    'a review requested':                                          card('review-asked'),
    'new commits since a review, with no workspace':               card('review-response'),
    'an issue not started':                                        card('issue-not-started', { subject: `issue:${ REPO }#8`, origin: 'issue', url: `https://github.com/${ REPO }/issues/8` }),
    'an issue in progress':                                        card('issue-in-progress', { subject: `issue:${ REPO }#8`, origin: 'issue' }),
    'a docs card whose docs repository is known':                  card('docs-not-started', { subject: `docs:${ REPO }#8`, origin: 'docs', data: { docsRepo: 'harvester/docs' } }),
    'a docs pull request':                                         card('docs-in-progress', { repo: 'harvester/docs', subject: 'harvester/docs#30', origin: 'docs' }),
  };

  for (const [what, item] of Object.entries(cards)) {
    const row = openRow(item);

    assert.ok(row, `${ what } offers Open workspace`);
    assert.equal(row.label, 'Open workspace', what);
    assert.equal(row.makes, true, `${ what }: with no workspace, the press makes it`);
    assert.equal(row.description, MAKES, `${ what }: and says so under its label`);
    assert.equal(row.workspace, undefined, what);
  }
});

test('not on a Dependabot bump, nor where nothing could be made: a drawer conversation, the pool, a Jira bug, an advisory, docs with no docs repository', () => {
  const none = {
    // Its `pr-<n>` would be read as a review, whose card would take the bump's place (review round 1, its blocker).
    'a Dependabot bump':                   card('dependabot', { key: 'bot:8', origin: 'bot', data: { kind: 'red' } }),
    'a Dependabot bump with a workspace':  card('dependabot', { key: 'bot:8', origin: 'bot', workspace: 'lte-pr-8', data: { kind: 'red' } }),
    'a drawer conversation':               { key: 'conv:c', subject: 'conv:c', task: 'agent-question', cls: 'other', conversation: 'c', data: {} },
    'the pick-up pool':                    { key: 'pool:x', subject: 'pool:x', task: 'pick-up', url: 'https://github.com/x', data: {} },
    'a Jira bug':                          { key: 'bug:SURE-1', subject: 'bug:SURE-1', task: 'jira-bug', origin: 'bug', url: 'https://jira/SURE-1', data: { step: 'Review' } },
    'a Dependabot advisory':               { key: 'alert:a', subject: 'alert:a', task: 'dependabot', repo: REPO, origin: 'alert', data: { kind: 'advisory' } },
    'a docs card with no docs repository': card('docs-not-started', { subject: `docs:${ REPO }#8`, origin: 'docs', data: { docsRepo: '' } }),
  };

  for (const [what, item] of Object.entries(none)) {
    assert.equal(openRow(item), null, what);
  }
});

test('with a workspace it opens that one, where the badge lands, also where the face opens it too (always there)', () => {
  for (const task of ['review-asked', 'review-unstarted', 'issue-not-started', 'issue-in-progress', 'merge', 'pr-red', 'changes-requested', 'review-findings', 'pr-ongoing', 'stalled', 'agent-question']) {
    const item = card(task, { workspace: 'lte-pr-8', conversation: 'c', data: { pending: 1 } });
    const { primary } = nextUpRowActions(item, now);
    const row = openRow(item);

    assert.ok(row, `${ task } (${ primary.rule }) offers it`);
    assert.equal(row.workspace, 'lte-pr-8', task);
    assert.deepEqual(row.link, primary.link, `${ task }: where the face and the badge land`);
    assert.equal(row.makes, undefined, task);
    assert.equal(row.description, undefined, `${ task }: no second line, it makes nothing`);
  }
  assert.equal(faceRuleOf(card('changes-requested', { workspace: 'lte-pr-8' })), 'workspace', 'the face opens the same workspace, and the row stays');
});

test('every task: Open workspace at most once, never leaving My Work, never in a new tab', () => {
  for (const task of Object.keys(TASKS)) {
    for (const extra of [{}, { workspace: 'lte-pr-8' }]) {
      const { menu } = nextUpRowActions(card(task, extra), now);
      const rows = menu.filter((m) => m.id === 'open-workspace');

      assert.ok(rows.length <= 1, `${ task } ${ JSON.stringify(extra) }`);
      assert.ok(rows.every((m) => !m.leaves && !m.external), task);
      assert.ok(task !== 'dependabot' || !rows.length, 'never on a bump');
    }
  }
});

// ── Where it is ──

test('first in the caret, in a group of its own, so it is always in the same place', () => {
  for (const item of [card('merge'), card('merge', { workspace: 'lte-x' }), card('review-asked'), card('issue-not-started', { subject: `issue:${ REPO }#8` }), card('review-unstarted', { workspace: 'lte-pr-8' })]) {
    const { menu, groups } = nextUpRowActions(item, now);

    assert.equal(menu[0].id, 'open-workspace', item.task);
    assert.equal(menu[0].group, 'workspace', item.task);
    assert.deepEqual(groups[0], [menu[0]], `${ item.task }: alone in its group, a divider under it`);
    assert.ok(groups.length > 1, item.task);
  }
  // With the reasons' rows put in (snooze-reasons.mjs), still first.
  const reasons = [{ id: 'r1', name: 'Waiting on backend', color: '#000', usedAt: '2026-12-06T00:00:00Z' }];
  const withReasons = withReasonRows(nextUpRowActions(card('merge'), now), card('merge'), reasons);

  assert.equal(withReasons.menu[0].id, 'open-workspace');
  assert.deepEqual(withReasons.groups[0].map((m) => m.id), ['open-workspace']);
});

test('Look first never points at a workspace now; it keeps pointing at the pull request when there is none', () => {
  const look = (item) => nextUpRowActions(item, now).menu.filter((m) => m.id === 'look-first');

  assert.deepEqual(look(card('review-asked')).map((m) => m.pr), [{ repo: REPO, number: 8 }]);
  assert.deepEqual(look(card('review-asked', { workspace: 'lte-pr-8' })), [], 'Open workspace is the look');
  assert.deepEqual(look(card('review-unstarted', { workspace: 'lte-pr-8' })), []);
  assert.ok(look(card('review-asked')).every((m) => !m.workspace));
});

// ── The issue's card stays where it was (Decided 1), and one card for one issue (review round 1) ──

const issue = (n, extra = {}) => ({
  repo: REPO, number: n, title: `Issue ${ n }`, url: `https://github.com/${ REPO }/issues/${ n }`, createdAt: '2026-12-01T00:00:00Z', ...extra,
});

test('an issue whose workspace is not its card yet keeps its card, its face and its state, with the workspace on it', () => {
  const [kept] = otherItems({ issues: [issue(5)], hasWorkspace: () => false, workspaceOf: () => 'lte-issue-5' });
  const [plain] = otherItems({ issues: [issue(5)] });

  assert.equal(kept.task, 'issue-not-started');
  assert.equal(kept.workspace, 'lte-issue-5');
  assert.equal(kept.needs, plain.needs, 'its state reads the same');
  assert.equal(nextUpRowActions(kept, now).primary.label, nextUpRowActions(plain, now).primary.label, 'Start fix, as before');
  assert.equal(nextUpRowActions(kept, now).primary.rule, 'start');
  assert.equal(openRow(kept).workspace, 'lte-issue-5', 'Open workspace opens it now');
  assert.deepEqual(otherItems({ issues: [issue(5)], hasWorkspace: () => true, workspaceOf: () => 'lte-issue-5' }), [], 'its workspace\'s card is the one');
  // "In progress, no workspace" is not true of it: it lacks the agent.
  const [progress] = otherItems({ issues: [issue(6, { projectStatus: { name: 'In Progress' } })], workspaceOf: () => 'lte-issue-6' });

  assert.equal(progress.task, 'issue-in-progress');
  assert.equal(progress.needs, 'In progress, no agent started');
  assert.equal(otherItems({ issues: [issue(6, { projectStatus: { name: 'In Progress' } })] })[0].needs, TASKS['issue-in-progress'].label);
});

test('a docs card whose docs workspace is not its card yet keeps its card, with the workspace on it', () => {
  const tracksOf = () => ({ code: { state: 'merged', prs: [] }, docs: { state: 'new', prs: [] } });
  const docs = (opts) => otherItems({ issues: [issue(9513, { repo: 'harvester/harvester' })], tracksOf, ...opts }).filter((c) => c.task === 'docs-not-started');

  assert.equal(docs({ docsWorkspaceOf: () => 'lte-doc-9513' })[0].workspace, 'lte-doc-9513');
  assert.equal(docs({})[0].workspace, '');
  assert.deepEqual(docs({ hasDocsWorkspace: () => true, docsWorkspaceOf: () => 'lte-doc-9513' }), [], 'given way: the workspace is its card');
});

test('no "Stalled" card and no "agent\'s draft" card for a workspace no agent is known to have run in', () => {
  const at = (stage, extra = {}) => ({
    'lte-issue-5': {
      kind: 'fix', stage, agent: 'none', pr: 0, title: 'Issue 5', label: '', ...extra,
    },
  });
  const workspaces = [{ name: 'lte-issue-5', repo: REPO, createdAt: '2026-12-07T09:00:00Z' }];
  const tasks = (statuses, agentStarted) => workspaceItems({ statuses, workspaces, ...(agentStarted ? { agentStarted } : {}) }).map((i) => i.task);

  assert.deepEqual(tasks(at('assess')), ['stalled'], 'an agent that stopped there, as before');
  assert.deepEqual(tasks(at('assess'), () => false), [], 'nothing stopped where nothing ran');
  // An own draft pull request in a workspace made with no agent is the pull request's card, by its face rule (Decided 2).
  assert.deepEqual(tasks(at('draft', { pr: 8 })), ['draft-to-read'], 'the agent\'s draft, as before');
  assert.deepEqual(tasks(at('draft', { pr: 8 }), () => false), [], 'the person\'s own draft is not "the agent\'s draft"');
  // Work done by hand with no PR: the workspace's own card, and the issue's gives way to it (the widget's workspaceTaken).
  assert.deepEqual(tasks(at('code'), () => false), ['no-pr']);
});

// ── A review keeps its workspace after a reload (review round 1) ──

test('a review card carries its review workspace, read for its pull request whatever its stage', () => {
  const pr = {
    repo: REPO, number: 8, title: 'T', url: '', author: 'ana', pushedAt: '2026-12-06T00:00:00Z', reviewRequested: true, fresh: true,
  };
  const context = { [`${ REPO }#8`]: { mine: { at: '2026-12-05T00:00:00Z' } } };
  const [one] = reviewingItems([pr], [], { context, workspaceOf: (p) => (p.number === 8 ? 'lte-pr-8' : '') });

  assert.equal(one.task, 'review-response');
  assert.equal(one.workspace, 'lte-pr-8', 'not "No workspace yet" after a reload');
  assert.equal(openRow(one).workspace, 'lte-pr-8', 'Open workspace opens it, and makes nothing again');
  assert.equal(reviewingItems([pr], [], { context })[0].workspace, '', 'none found: none');
});

test('a subject\'s workspace stays on its card whichever of its tasks ranks first', () => {
  const [one] = oneRowPerSubject([card('review-asked', { workspace: '' }), card('review-unstarted', { workspace: 'lte-pr-8', origin: 'workspace' })]);

  assert.equal(one.task, 'review-asked', 'the request is still its card');
  assert.equal(one.workspace, 'lte-pr-8', 'its badge shows the workspace made for it');
  assert.deepEqual(one.chips, [TASKS['review-unstarted'].label]);
  assert.equal(nextUpRowActions(one, now).primary.label, 'Start the review', 'the face is the same press');
  assert.equal(oneRowPerSubject([card('review-response'), card('review-response', { workspace: 'lte-pr-8' })])[0].workspace, 'lte-pr-8');
  // The card that ranks first keeps a workspace of its own (draft-to-read ranks above draft-green).
  const [own] = oneRowPerSubject([card('draft-green', { workspace: 'lte-b' }), card('draft-to-read', { workspace: 'lte-a' })]);

  assert.deepEqual([own.task, own.workspace], ['draft-to-read', 'lte-a']);
});

test('the board is not drawn before the conversations are heard: nothing is decided for an agentless workspace on a cold load', () => {
  const base = {
    workspacesLoaded: true, names: ['lte-a'], readFor: 'lte-a', docHeard: true, onShow: [], context: {},
  };

  assert.equal(orderSettled({ ...base, conversationsHeard: true }), true);
  assert.equal(orderSettled({ ...base, conversationsHeard: false }), false, 'held as skeletons until heard');
  assert.equal(orderSettled({ ...base, conversationsHeard: false, timedOut: true }), true, 'at most ORDER_HOLD_MS');
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /timedOut: {9}this\.orderWaited,\n(\s+\/\/[^\n]*\n)*\s+conversationsHeard: this\.data\.heard,/);
});

// ── The runner, run as Chrome runs it: its imports stubbed, its own code in its own order ──

const ts = createRequire(import.meta.url)('typescript');

/** home/next-up-run.ts transpiled, each import taken from `stubs` by the path it names (start-doc.test.mjs's way). */
async function pageModule(file, stubs) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^(import|export)\s*\{([^}]*)\}\s*from\s*'([^']+)';$/gm, (whole, verb, names, from) => {
      assert.ok(from in stubs, `${ file } imports ${ from }, which the test does not give it`);

      return `${ verb === 'export' ? 'export ' : '' }const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis.__openWorkspaceStubs[${ JSON.stringify(from) }];`;
    });

  assert.doesNotMatch(js, /^import\b/m, `${ file }: every import is given`);
  globalThis.__openWorkspaceStubs = stubs;
  pageModule.loads = (pageModule.loads || 0) + 1;

  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ pageModule.loads }\n`).toString('base64') }`);
}

/** The runner with every outside call recorded in `log`: a start of any kind, a workspace asked for, the gates. */
async function runner({
  own = null, gate = true, refusal = '', fail = null,
} = {}) {
  const log = [];
  const start = (name) => async(...args) => {
    log.push([name, ...args.slice(1)]);

    return { workspace: 'lte-started', conversation: { id: 'c1' } };
  };
  const mod = await pageModule('home/next-up-run.ts', {
    '../row-actions.mjs':  { ACTIONS, needsOf },
    './next-up-press.mjs': { pressed: (e) => !!e, NOT_PRESSED: { ok: false, cancelled: true, error: 'Nothing runs without a press.' } },
    '../setup-status':     { requireSetup: async(needs) => log.push(['setup', needs]) && gate },
    '../connect':          { requireAuthor: async() => log.push(['author']) > 0 },
    '../reviews':          {
      startPrReview:         start('startPrReview'),
      startIssueFix:         start('startIssueFix'),
      startIssueDocs:        start('startIssueDocs'),
      startAlertFix:         start('startAlertFix'),
      startDependabotReview: start('startDependabotReview'),
      startCiTriage:         start('startCiTriage'),
      startJiraTriage:       start('startJiraTriage'),
      startDiscussion:       async(workspace) => log.push(['startDiscussion', workspace]) && { id: 'c1' },
      ownPrRequest:          async(pr, repo) => log.push(['ownPrRequest', pr.number, repo]) && own,
      ensureWorkspace:       async(store, ...args) => {
        // But for the last, which hears whether it waits in line (work-in-line.test.mjs).
        log.push(['ensureWorkspace', ...args.filter((arg) => typeof arg !== 'function')]);
        if (fail) {
          throw fail;
        }

        return `lte-${ args[0] }`;
      },
      alertWorkspaceName: (group) => `alert-${ group.slug }`,
    },
    '../jira-steps.mjs':      { jiraWorkspaceName: (k) => `bug-${ String(k).toLowerCase() }` },
    '../prefs':               { patchPrefs: () => {} },
    '../jira':                { actionForBug: () => '', TRIAGE_ACTIONS: {} },
    '../review-prompt.mjs':   { ANSWER_FEEDBACK_TEMPLATE },
    '../docs-work.mjs':       docsWork,
    '../room-words.mjs':      roomWords,
    './home-data':            { homeStore: () => ({}), homeRepo: () => 'rancher/dashboard', noteWorkspace: (row) => log.push(['noteWorkspace', row.name, row.identity]) },
    './run-action':           { editedPrompt: () => '', startFailure: (e) => ({ ok: false, error: e.message }) },
    '../action-registry.mjs': { editedTemplate },
    '../actions-store':       { actionsDoc: () => null },
    '../skills-gate':         { skillsGateCheck: async() => refusal },
  });

  return { ...mod, log };
}

const press = { type: 'click', isTrusted: true };
const STARTS = /^start/;

test('it makes the workspace each card\'s own start would make, under the same name, and starts nothing', async() => {
  const issueCard = card('issue-not-started', {
    subject: `issue:${ REPO }#5`, number: 5, title: '#5 Issue five', data: { issue: { title: 'Issue five' } },
  });
  const docsCard = card('docs-not-started', {
    repo: 'harvester/harvester', subject: 'docs:harvester/harvester#9513', number: 9513, title: '#9513 Docs: Paging', data: { issue: { title: 'Paging' }, docsRepo: 'harvester/docs' },
  });
  const reviewCard = card('review-asked', { title: '#8 Show pages', data: { pr: { title: 'Show pages' } } });
  const ownCard = card('merge', { title: '#8 Show pages', data: { pr: { title: 'Show pages' } }, origin: 'pr' });
  const branch = {
    name: 'stock-pages-own', context: {}, role: 'developer', branch: 'stock-pages-own', branchRepo: 'octo/ui-configurable-views',
  };
  const fixBranch = {
    name: 'issue-14142', context: { issue: 14142 }, branch: 'issue-14142', branchRepo: 'octo/dashboard',
  };
  const cases = [
    ['an issue: Start fix\'s fix workspace', issueCard, null, ['issue-5', 'Issue five', REPO, true, { issue: 5 }, {}], { kind: 'fix', issue: 5 }],
    ['docs: Start doc\'s workspace on the docs repository', docsCard, null, ['doc-9513', 'Paging', 'harvester/docs', true, undefined, { role: 'developer' }], { kind: 'other' }],
    ['a review: its review workspace', reviewCard, null, ['pr-8', 'Show pages', REPO, true, { pr: 8 }, {}], { kind: 'review', pr: 8 }],
    ['the person\'s own pull request: a workspace on its branch', ownCard, branch, ['stock-pages-own', 'Show pages', REPO, true, {}, { role: 'developer', branch: 'stock-pages-own', branchRepo: 'octo/ui-configurable-views' }], { kind: 'other' }],
    ['the person\'s own pull request from a fix: its fix workspace', ownCard, fixBranch, ['issue-14142', 'Show pages', REPO, true, { issue: 14142 }, { branch: 'issue-14142', branchRepo: 'octo/dashboard' }], { kind: 'fix', issue: 14142 }],
  ];

  for (const [what, item, own, asked, identity] of cases) {
    const { makeNextUpWorkspace, log } = await runner({ own });
    const named = [];
    const done = await makeNextUpWorkspace(item, press, (name) => named.push([name, log.filter((l) => l[0] === 'ensureWorkspace').length]));

    assert.deepEqual(done, { ok: true, workspace: `lte-${ asked[0] }`, message: `Workspace lte-${ asked[0] } is being made, with no agent started.` }, what);
    assert.deepEqual(log.filter((l) => l[0] === 'ensureWorkspace'), [['ensureWorkspace', ...asked]], `${ what }: one workspace, asked for as its start asks`);
    assert.deepEqual(log.find((l) => l[0] === 'noteWorkspace'), ['noteWorkspace', `lte-${ asked[0] }`, identity], `${ what }: on its card at once`);
    assert.deepEqual(named, [[asked[0], 0]], `${ what }: its name said before it is made`);
    assert.deepEqual(log.filter((l) => STARTS.test(l[0])), [], `${ what }: no agent and no message`);
    assert.deepEqual(log[0], ['setup', ['github']], `${ what }: GitHub asked for first`);
  }
  // A review is never read as the person's own: it asks GitHub nothing.
  const { makeNextUpWorkspace: forReview, log: reviewLog } = await runner({ own: branch });

  await forReview(reviewCard, press);
  assert.ok(!reviewLog.some((l) => l[0] === 'ownPrRequest'));
});

test('the person\'s own pull request whose branch cannot be read gets no workspace, and says why; a start still falls back as before', async() => {
  for (const item of [card('merge', { origin: 'pr' }), card('docs-in-progress', { repo: 'harvester/docs', number: 30, origin: 'docs' })]) {
    const { makeNextUpWorkspace, log } = await runner({ own: null });
    const named = [];
    const done = await makeNextUpWorkspace(item, press, (name) => named.push(name));

    assert.equal(done.ok, false, item.task);
    assert.match(done.error, /^Workbench made no workspace for #\d+: GitHub did not say it is your pull request, or its branch could not be read\. Try again in a moment\.$/);
    assert.deepEqual(log.filter((l) => ['ensureWorkspace', 'noteWorkspace'].includes(l[0])), [], `${ item.task }: not a review workspace of the wrong kind`);
    assert.deepEqual(named, []);
  }
  // A start's own road is unchanged (reviews.ts ownPrRequest: "the caller keeps its review workspace then").
  const { startNextUp, log } = await runner({ own: null });

  await startNextUp('address-feedback', card('changes-requested', { origin: 'pr' }), {});
  assert.deepEqual(log.find((l) => l[0] === 'ensureWorkspace')?.slice(1, 2), ['pr-8']);
});

// The Rancher picker closed without a choice is start-picker-closed.test.mjs's, with every other press that opens it.
test('without a press or past a refused gate it makes nothing and says nothing went wrong', async() => {
  const item = card('issue-not-started', { subject: `issue:${ REPO }#5`, number: 5 });
  let made = await runner();

  assert.deepEqual(await made.makeNextUpWorkspace(item, null), { ok: false, cancelled: true, error: 'Nothing runs without a press.' });
  assert.deepEqual(made.log, []);
  made = await runner({ gate: false });
  assert.deepEqual(await made.makeNextUpWorkspace(item, press), { ok: false, cancelled: true });
  assert.ok(!made.log.some((l) => l[0] === 'ensureWorkspace'));
  made = await runner({ refusal: 'Your skills repository is missing.' });
  assert.deepEqual(await made.makeNextUpWorkspace(item, press), { ok: false, error: 'Your skills repository is missing.' });
  made = await runner({ fail: new Error('dev-api said no') });
  assert.equal((await made.makeNextUpWorkspace(item, press)).error, 'dev-api said no');
  // A card that has one is answered with it.
  made = await runner();
  assert.deepEqual(await made.makeNextUpWorkspace({ ...item, workspace: 'lte-issue-5' }, press), { ok: true, workspace: 'lte-issue-5' });
  assert.deepEqual(made.log, []);
});

// ── The widget's own methods, over a `this` of the test's ──

/** A method of NextUpWidget, as a function over a `this` of the test's own; `globals` are the module names it reads. */
function method(signature, globals = {}) {
  const widget = read('components/home/widgets/NextUpWidget.vue');
  const start = widget.indexOf(`    ${ signature } {\n`);

  assert.ok(start > 0, `NextUpWidget has ${ signature }`);
  const body = widget.slice(start + signature.length + 7, widget.indexOf('\n    },\n', start));
  const params = /\(([^)]*)\)/.exec(signature)[1].split(',').map((p) => p.trim());
  const Fn = signature.startsWith('async ') ? Object.getPrototypeOf(async() => {}).constructor : Function;
  // eslint-disable-next-line no-new-func
  const fn = new Fn(...Object.keys(globals), ...params, body);

  return function(...args) {
    return fn.call(this, ...Object.values(globals), ...args);
  };
}

const agentStartedIn = method('agentStartedIn(name)');
const workspaceTaken = method('workspaceTaken(name)');
const withMade = method('withMade(actions, item)');
const actionsOf = method('actionsOf(item)', { withReasonRows, nextUpRowActions, readyToAskAgain });
const askContextOf = method('askContextOf(item)');
const board = (made = {}, context = {}) => ({
  made, started: {}, reasons: [], data: { context }, work: { login: 'me' }, withMade, askContextOf, prOf: () => null, stepsOf: () => null,
});

test('an agent counts as started in a workspace only once the conversations say so', () => {
  const self = (heard, conversations = [], statuses = {}) => ({
    data: { heard, conversations, statuses }, agentStartedIn,
  });

  assert.equal(agentStartedIn.call(self(true, [{ id: 'c1', workspace: 'lte-issue-5' }]), 'lte-issue-5'), true);
  assert.equal(agentStartedIn.call(self(true, [{ id: 'c1', workspace: 'lte-other' }]), 'lte-issue-5'), false, 'none of its own: not started');
  assert.equal(agentStartedIn.call(self(false), 'lte-issue-5'), null, 'not heard: not known');
  assert.equal(agentStartedIn.call(self(true), ''), false);

  // Whether the issue's card gives way to its workspace's: never both, and nothing decided before the conversations.
  const taken = (heard, conversations, status) => workspaceTaken.call(self(heard, conversations, { 'lte-issue-5': status }), 'lte-issue-5');
  const made = { kind: 'fix', stage: 'assess', pr: 0 };

  assert.equal(taken(true, [], made), false, 'made, no agent, nothing in it: the issue keeps its card');
  assert.equal(taken(true, [], undefined), false, 'its status not read: as made');
  assert.equal(taken(true, [{ workspace: 'lte-issue-5' }], made), true, 'an agent started there');
  assert.equal(taken(false, [], made), false, 'not known yet: the issue keeps its card, only the work decides');
  assert.equal(taken(false, [], { ...made, stage: 'code' }), true, 'not known yet, but it shows work: its own card is the one');
  assert.equal(taken(true, [], { ...made, stage: 'code' }), true, 'commits by hand: its "Finished work with no PR" card is the one');
  assert.equal(taken(true, [], { ...made, stage: 'review', pr: 12 }), true, 'a pull request');
  assert.equal(workspaceTaken.call(self(true), ''), false, 'no workspace');
});

test('conversations never answer: the issue keeps its card, and its idle workspace no card of its own (never none, never two)', () => {
  // The board as the widget builds it: the issue's card asks workspaceTaken, the workspace's asks agentStartedIn === true.
  const boardOf = ({ heard, conversations = [], stage }) => {
    const self = {
      data: {
        heard, conversations, statuses: { 'lte-issue-5': { kind: 'fix', stage, agent: 'none', pr: 0, title: 'Issue 5', label: '' } },
      },
      agentStartedIn,
    };
    const issues = otherItems({
      issues:       [issue(5)],
      hasWorkspace: () => workspaceTaken.call(self, 'lte-issue-5'),
      workspaceOf:  () => 'lte-issue-5',
    });
    const work = workspaceItems({
      statuses: self.data.statuses, workspaces: [{ name: 'lte-issue-5', repo: REPO, createdAt: '2026-12-07T09:00:00Z' }], agentStarted: (name) => agentStartedIn.call(self, name) === true,
    });

    return [...issues, ...work].map((c) => c.task);
  };

  assert.deepEqual(boardOf({ heard: false, stage: 'assess' }), ['issue-not-started'], 'an idle fix workspace while the conversations never answer: the issue\'s card');
  assert.deepEqual(boardOf({ heard: false, stage: 'code' }), ['no-pr'], 'it shows work: the workspace\'s card alone');
  assert.deepEqual(boardOf({ heard: true, stage: 'assess' }), ['issue-not-started'], 'heard, no agent: the issue\'s card');
  assert.deepEqual(boardOf({ heard: true, conversations: [{ workspace: 'lte-issue-5' }], stage: 'assess' }), ['stalled'], 'heard, an agent stopped there: the workspace\'s');
});

test('the issue and docs cards ask workspaceTaken; stalled and the agent\'s draft ask for an agent known to have run', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /hasWorkspace: \(issue\) => this\.workspaceTaken\(workspaceOf\(\{ issue: issue\.number \}, issue\.repo\)\),/);
  assert.match(widget, /hasDocsWorkspace: \(issue\) => this\.workspaceTaken\(docsWorkspaceOf\(home\.workspaces, issue\)\?\.name\),/);
  assert.match(widget, /agentStarted: \(name\) => this\.agentStartedIn\(name\) === true,/);
  assert.match(widget, /reviewingItems\(this\.work\.reviewing, this\.work\.assignedPrs, \{\n\s+context, workspaceOf: workspaceOfReview, started: startedReviews\(workspaceCards\), statusesRead: this\.statusesRead,\n\s+\}\)/);
  assert.match(widget, /const workspaceOfReview = \(pr\) => workspaceOf\(\{ pr: pr\.number \}, pr\.repo\) \|\| Object\.keys\(statuses \|\| \{\}\)\.find\(\(ws\) => Number\(statuses\[ws\]\?\.pr\) === Number\(pr\.number\) && statuses\[ws\]\?\.kind === 'review'/);
});

test('a press makes it with the face still, the line under it saying so, a second press ignored, and focus back on the badge', async() => {
  const calls = [];
  let finish;
  let named;
  const self = {
    making: {}, made: {}, errors: {}, busy: '', notice: (m) => calls.push(['notice', m]), openCardWorkspace: (...args) => calls.push(['open', ...args]),
  };
  const openWorkspaceRow = method('async openWorkspaceRow(item, m)', {
    statusesChanged:     () => {},
    makeNextUpWorkspace: (item, pressEvent, onName) => {
      calls.push(['make', item.key, !!pressEvent]);
      named = onName;

      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    pressNow: () => press,
  });
  const item = { key: 'issue:k' };
  const pressing = openWorkspaceRow.call(self, item, { id: 'open-workspace', makes: true });
  const makingOf = method('makingOf(item)');

  // Before the name is known (the setup gate, the skills check, the own pull request's read): said all the same.
  assert.equal(makingOf.call(self, item), 'a workspace', 'the badge says "Making a workspace…"');
  named('lte-issue-5');
  assert.equal(self.making['issue:k'], 'lte-issue-5', 'the badge says "Making issue-5…"');
  assert.equal(makingOf.call(self, item), 'issue-5');
  assert.equal(makingOf.call(self, { key: 'other' }), '', 'not on another card');
  assert.equal(self.busy, '', 'the face does not spin: it is not merging or starting anything');
  await openWorkspaceRow.call(self, item, { id: 'open-workspace', makes: true });
  assert.equal(calls.filter((c) => c[0] === 'make').length, 1, 'a second press while it is made does nothing');
  finish({ ok: true, workspace: 'lte-issue-5', message: 'Workspace lte-issue-5 is being made, with no agent started.' });
  await pressing;
  assert.deepEqual(self.making, {}, 'done making');
  assert.equal(makingOf.call(self, item), '', 'and the line is gone');
  assert.deepEqual(self.made, { 'issue:k': 'lte-issue-5' });
  assert.deepEqual(calls.slice(1), [['notice', 'Workspace lte-issue-5 is being made, with no agent started.'], ['open', item]], 'opened the badge\'s way, focus back on the badge');

  // Refused: said on the card; cancelled: nothing said.
  const failed = { ...self, making: {}, made: {}, errors: {} };

  await method('async openWorkspaceRow(item, m)', { makeNextUpWorkspace: async() => ({ ok: false, error: 'No.' }), pressNow: () => press }).call(failed, item, { makes: true });
  assert.deepEqual([failed.errors, failed.made, failed.making], [{ 'issue:k': 'No.' }, {}, {}]);
  const cancelled = { ...self, making: {}, made: {}, errors: {} };

  await method('async openWorkspaceRow(item, m)', { makeNextUpWorkspace: async() => ({ ok: false, cancelled: true }), pressNow: () => press }).call(cancelled, item, { makes: true });
  assert.deepEqual(cancelled.errors, { 'issue:k': '' });
  // With a workspace it only opens, the badge's way.
  const opened = [];

  await method('async openWorkspaceRow(item, m)', { makeNextUpWorkspace: () => assert.fail('makes nothing'), pressNow: () => press }).call({ ...self, openCardWorkspace: (...a) => opened.push(a) }, item, { workspace: 'lte-x' });
  assert.deepEqual(opened, [[item]]);
});

test('the badge\'s press, and Open workspace\'s, give focus back to the badge when the modal closes', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /return this\.openWorkspace\(item, this\.workspaceNameOf\(item\), primary\.link, 'next-up-workspace-open'\);/);
  assert.doesNotMatch(widget, /openCardWorkspace\(item, /, 'never another focus target');
});

test('once made this visit, the row opens that workspace with no second line, also where all threads are answered', () => {
  const item = card('merge', { key: 'k' });

  assert.deepEqual(actionsOf.call(board(), item).menu[0], {
    id: 'open-workspace', label: 'Open workspace', makes: true, description: MAKES, group: 'workspace',
  });
  assert.deepEqual(actionsOf.call(board({ k: 'lte-stock-pages-own' }), item).menu[0], {
    id: 'open-workspace', label: 'Open workspace', group: 'workspace', workspace: 'lte-stock-pages-own',
  });
  // Every thread answered: the face asks for a re-review, the address moves into the menu, after Open workspace.
  const { menu } = actionsOf.call(board({}, { [`${ REPO }#8`]: { threads: [{ resolved: false, lastAuthor: 'me' }] } }), card('changes-requested', { key: 'k' }));

  assert.deepEqual(menu.slice(0, 2).map((m) => m.id), ['open-workspace', 'run-primary']);
});

test('the row that would make a workspace is first but not where the menu\'s focus starts; one that only opens may be', () => {
  const leadOf = method('leadOf(item)');
  const lead = (made, item) => leadOf.call({ actionsOf: (one) => actionsOf.call(board(made), one) }, item);

  assert.deepEqual(lead({}, card('merge', { key: 'k' })), [{
    id: 'm0', label: 'Open workspace', description: MAKES, noFirstFocus: true, testid: 'next-up-menu-open-workspace',
  }]);
  assert.deepEqual(lead({}, card('merge', { key: 'k', workspace: 'lte-a' })), [{ id: 'm0', label: 'Open workspace', testid: 'next-up-menu-open-workspace' }]);
  assert.deepEqual(lead({ k: 'lte-a' }, card('merge', { key: 'k' })), [{ id: 'm0', label: 'Open workspace', testid: 'next-up-menu-open-workspace' }], 'made: it only opens');
  // The two menus take first focus past such a row, on the desktop and on the phone's sheet.
  const menu = read('components/ui/SMenu.vue');
  const sheet = read('ui/base/UiActionSheet.vue');

  assert.match(menu, /\(rows\.find\(\(row\) => !row\.hasAttribute\('data-no-first-focus'\)\) \|\| rows\[0\]\)\?\.focus\(\{ preventScroll: true \}\);/);
  assert.match(menu, /:data-no-first-focus="item\.noFirstFocus \? 'true' : null"/);
  // The sheet's current row (a picker's) still comes first; past that, the first row not kept out of it.
  assert.match(sheet, /const stops = all\.filter\(\(stop\) => !stop\.hasAttribute\('data-no-first-focus'\)\);\n\n\s+\(stops\.find\(\(b\) => b\.getAttribute\('aria-current'\) === 'true'\) \|\| stops\[0\] \|\| all\[0\]\)\?\.focus\(\{ preventScroll: true \}\);/);
  assert.match(sheet, /:data-no-first-focus="row\.noFirstFocus \? 'true' : null"/);
  // The action button hands its leading rows on whole, first, with a divider under them.
  const button = read('components/actions/ActionButton.vue');

  assert.match(button, /return \(this\.lead \|\| \[\]\)\.map\(\(row\) => \(\{ \.\.\.row, id: `x:\$\{ row\.id \}` \}\)\);/);
  assert.match(button, /const rows = \[\.\.\.this\.leadRows, \.\.\.\(this\.leadRows\.length && actions\.length \? \[\{ id: '__lead', divider: true \}\] : \[\]\), \.\.\.actions\];/);
  assert.match(button, /return \[\n\s+\.\.\.this\.leadRows,\n\s+\.\.\.\(this\.leadRows\.length && actions\.length \? \[\{ id: '__lead', divider: true \}\] : \[\]\),\n\s+\.\.\.actions,/);
});

test('the card routes Open workspace to its press, and draws its rows above the actions', () => {
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /\} else if \(m\.id === 'open-workspace'\) \{\n\s+await this\.openWorkspaceRow\(item, m\);/);
  assert.match(widget, /const opens = steps \? menu\.filter\(\(m\) => \['workspace', 'leave'\]\.includes\(m\.group\)\)\.map\(\(m\) => \(\{ m, group: 'leave' \}\)\) : \[\];/);
  assert.match(widget, /menu\.filter\(\(m\) => !\['look', 'workspace', \.\.\.\(steps \? \['leave'\] : \[\]\)\]\.includes\(m\.group\) && !snoozing\(m\)\)/);
  assert.match(widget, /:lead="leadOf\(item\)"/);
  assert.match(widget, /workspaceNameOf\(item\) \{\n\s+return String\(item\.workspace \|\| this\.made\[item\.key\] \|\| ''\);/);
});
