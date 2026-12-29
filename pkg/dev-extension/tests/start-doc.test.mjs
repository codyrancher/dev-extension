// Start doc (docs-work.mjs, 2026-12-04): a harvester/harvester issue's "Docs to write" card starts a workspace on
// harvester/docs whose agent writes the docs and opens them as a draft pull request; Open the issue moves to the caret.
// Every other project keeps Open the issue on the face. The card, its button, the gate, the start and dev-api's `doc`
// message, each held here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import * as docsWork from '../docs-work.mjs';
import * as roomWords from '../room-words.mjs';
import {
  DOCS_WORK_REPOS, DOCS_WORK_PROMPT, docsWorkRepoFor, docsWorkCodeRepoOf, docsWorkName, docsWorkspaceOf, docsWorkPrompt, docsWorkIssueOf,
  docsWorkForkFound, docsWorkPressPrompt, docsWorkSkillFor,
} from '../docs-work.mjs';
import { isDocsRepo, issueTracks, openPrsByIssue } from '../link-rules.mjs';
import { ANSWER_FEEDBACK_TEMPLATE } from '../review-prompt.mjs';
import {
  otherItems, faceRuleOf, nextUpRowActions, faceDoes, TASKS,
} from '../next-up.mjs';
import {
  actionButton, actionPrompt, placeActionId, defaultSelection, fillTemplate, editedTemplate, LEGACY_PROMPT_KEYS, railActionId, railContextId, ACTION_CONTEXTS,
} from '../action-registry.mjs';
import { actionApplies, applicableAction, withDelete } from '../action-applies.mjs';
import { goesTo } from '../own-next.mjs';
import { ACTIONS, needsOf, rowActions } from '../row-actions.mjs';
import {
  SKILLS_GATE_NEEDS, SKILLS_GATE_ALL, skillsGateRefusal, skillsGateNeed,
} from '../skills-gate.mjs';
import { stageFacts, queueFacts } from '../stage-facts.mjs';
import { branchWorkspaceName } from '../own-pr-workspace.mjs';
import { identityLeasedName } from '../workspace-identity.mjs';
import { viewFacts, prFace, prMenu } from '../components/pr/pr-view.mjs';
import { MESSAGE_TEMPLATES, setupRequest } from '../dev-api/workspace-setup.mjs';
import { myWorkShow } from '../dev-api/my-work-queue.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';

devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension-priv', skillsRepo: 'octo-org/skills-priv' }));

const read = (file) => fs.readFileSync(new URL(`../${ file }`, import.meta.url), 'utf8');
const server = read('dev-api/server.mjs');

function slice(name) {
  const start = server.search(new RegExp(`^(async )?function ${ name }\\(`, 'm'));
  const end = server.indexOf('\n}\n', start);

  assert.ok(start >= 0 && end > start, `server.mjs has no ${ name }`);

  return server.slice(start, end + 2);
}

function built(stubs, code, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

const ts = createRequire(import.meta.url)('typescript');

/**
 * A page module as Chrome runs it, in node: transpiled by TypeScript, with each import taken from `stubs` by the path
 * it names, so a test runs the module's own code in its own order.
 */
async function pageModule(file, stubs) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^(import|export)\s*\{([^}]*)\}\s*from\s*'([^']+)';$/gm, (whole, verb, names, from) => {
      assert.ok(from in stubs, `${ file } imports ${ from }, which the test does not give it`);

      return `${ verb === 'export' ? 'export ' : '' }const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis.__startDocStubs[${ JSON.stringify(from) }];`;
    });

  assert.doesNotMatch(js, /^import\b/m, `${ file }: every import is given`);
  globalThis.__startDocStubs = stubs;
  pageModule.loads = (pageModule.loads || 0) + 1;

  // A copy of its own each time: the same text at the same data: URL is the module already loaded, with its first stubs.
  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ pageModule.loads }\n`).toString('base64') }`);
}

// harvester/harvester#9513: its code PR open in the UI extension, require/doc, no docs PR yet.
const issue = (extra = {}) => ({
  repo: 'harvester/harvester', number: 9513, title: '[FEATURE] Harvester resource page should support pagination', url: 'https://github.com/harvester/harvester/issues/9513', labels: ['require/doc'], prs: [{ repo: 'harvester/harvester-ui-extension', number: 640, state: 'OPEN', merged: false, related: true }], ...extra,
});
const cardsOf = (issues, more = {}) => otherItems({ issues, tracksOf: (i) => issueTracks(i), ...more });
const docsCard = (extra = {}) => cardsOf([issue(extra)]).find((c) => c.task === 'docs-not-started');

// The placeholders and facts NextUpWidget gives a docs card (varsOf, factsFor).
const varsOf = (card) => ({
  repo: card.repo, title: card.title, workspace: '', step: nextUpRowActions(card).primary.label, issue: `#${ card.number }`, issueNumber: String(card.number), issueUrl: card.url, subject: `${ card.repo } issue #${ card.number }`, docsSkill: docsWorkSkillFor(card.repo),
});
const factsOf = (card) => ({
  pr: 0, open: true, docs: true, docsRepo: card.data?.docsRepo || '', responded: false, feedback: 0,
});
const buttonOf = (card) => {
  const primary = nextUpRowActions(card).primary;
  const face = placeActionId(primary.id);

  return actionButton(`next-${ card.task }`, {
    vars: varsOf(card), facts: factsOf(card), offered: face ? [{ id: face, host: '__primary', label: primary.label }] : [], face,
  });
};

/* ── Where docs are written ──────────────────────────────────────────────────────────────────────────────────────── */

test('Start doc knows Harvester\'s and Longhorn\'s docs repositories and no other project\'s', () => {
  assert.deepEqual(DOCS_WORK_REPOS, [
    {
      code: 'harvester/harvester', docs: 'harvester/docs', name: 'doc', write: 'my-harvester-docs', review: 'my-harvester-docs-review',
    },
    {
      code: 'longhorn/longhorn', docs: 'longhorn/website', name: 'doc-longhorn', write: 'my-longhorn-docs', review: 'my-longhorn-docs-review',
    },
  ]);
  assert.ok(DOCS_WORK_REPOS.every((r) => isDocsRepo(r.docs)), 'each docs repository is one the docs track counts');
  assert.equal(docsWorkRepoFor('Harvester/Harvester'), 'harvester/docs');
  assert.equal(docsWorkRepoFor('harvester/harvester-ui-extension'), '', 'the UI extension\'s issues are not Harvester\'s');
  assert.equal(docsWorkRepoFor('rancher/dashboard'), '');
  assert.equal(docsWorkRepoFor(''), '');
  assert.equal(docsWorkCodeRepoOf('harvester/docs'), 'harvester/harvester');
  assert.equal(docsWorkCodeRepoOf('rancher/dashboard'), '');
  assert.equal(docsWorkName(9513, 'harvester/docs'), 'doc-9513', 'Harvester\'s names are the ones it had');
  assert.equal(docsWorkRepoFor('Longhorn/Longhorn'), 'longhorn/website');
  assert.equal(docsWorkRepoFor('longhorn/longhorn-ui'), '', 'the UI\'s issues are not Longhorn\'s own');
  assert.equal(docsWorkCodeRepoOf('longhorn/website'), 'longhorn/longhorn');
  assert.equal(docsWorkName(14543, 'longhorn/website'), 'doc-longhorn-14543');
  assert.deepEqual([docsWorkSkillFor('harvester/harvester'), docsWorkSkillFor('longhorn/longhorn'), docsWorkSkillFor('octo/proj')], ['my-harvester-docs', 'my-longhorn-docs', '']);
  // An issue number can be in both projects: their docs workspaces never share a name.
  const names = DOCS_WORK_REPOS.map((r) => docsWorkName(9513, r.docs));

  assert.equal(new Set(names).size, names.length, names.join(' '));
});

test('the docs workspace is found by its name, as dev-api leases it, in the docs repository only', () => {
  const ws = (name, repo) => ({ name, repo });
  const of = (rows) => docsWorkspaceOf(rows, { repo: 'harvester/harvester', number: 9513 })?.name || null;

  assert.equal(of([ws('lte-doc-9513', 'harvester/docs')]), 'lte-doc-9513');
  assert.equal(of([ws('doc-9513', 'harvester/docs')]), 'doc-9513');
  assert.equal(of([ws('lte-doc-9513', 'rancher/dashboard')]), null, 'another repository\'s doc-9513 is not this one');
  assert.equal(of([ws('lte-issue-9513', 'harvester/harvester'), ws('lte-doc-951', 'harvester/docs')]), null, 'the fix and another issue\'s docs are not');
  assert.equal(docsWorkspaceOf([ws('lte-doc-9513', 'harvester/docs')], { repo: 'octo/proj', number: 9513 }), null, 'a project with no docs repository has none');
  assert.equal(docsWorkspaceOf(null, { repo: 'harvester/harvester', number: 9513 }), null);
});

test('the first message names the skill, the issue and its link, asks for a draft, and has no em dash', () => {
  const words = docsWorkPrompt(9513, 'harvester/harvester');

  assert.equal(words, 'Use the my-harvester-docs skill to write the docs for harvester/harvester issue #9513 (https://github.com/harvester/harvester/issues/9513) in this workspace\'s checkout of its docs repository, and open them as a draft pull request.');
  assert.doesNotMatch(DOCS_WORK_PROMPT, /\u2014/, 'no em dash');
  assert.doesNotMatch(words, /\{\{/);
  assert.doesNotMatch(words, /^\//, 'prose, never a slash command');
});

/* ── The card ────────────────────────────────────────────────────────────────────────────────────────────────────── */

test('a Harvester issue\'s Docs to write card leads with Start doc and keeps Open the issue in the caret', () => {
  const card = docsCard();

  assert.equal(card.data.docsRepo, 'harvester/docs');
  assert.equal(card.subject, 'docs:harvester/harvester#9513');
  assert.equal(TASKS['docs-not-started'].label, 'Docs to write');
  assert.equal(faceRuleOf(card), 'start');
  const { primary, menu } = nextUpRowActions(card);

  assert.deepEqual([primary.id, primary.label, primary.starts, primary.external], ['doc', 'Start doc', true, undefined]);
  assert.ok(faceDoes(card, primary), 'the face says what it does');
  const rows = menu.flatMap((g) => g.items || g).map((m) => m.id);

  assert.ok(!rows.includes('look-first'), 'an issue has no pull request to look at first');
  const open = menu.flatMap((g) => g.items || g).filter((m) => m.id === 'url');

  assert.deepEqual(open.map((m) => [m.label, m.external]), [['Open the issue', true]], 'the issue, once, in the caret');
});

test('a project whose docs repository is not known keeps Open the issue on the face, and nothing in the caret repeats it', () => {
  const card = docsCard({ repo: 'octo/proj', url: 'https://github.com/octo/proj/issues/9513' });

  assert.equal(card.data.docsRepo, '');
  assert.equal(faceRuleOf(card), 'place');
  const { primary, menu } = nextUpRowActions(card);

  assert.deepEqual([primary.id, primary.label, primary.external, primary.url], ['open-issue', 'Open the issue', true, 'https://github.com/octo/proj/issues/9513']);
  assert.ok(!menu.flatMap((g) => g.items || g).some((m) => m.id === 'url'));
});

test('the card leaves once Start doc has made its workspace, and the issue\'s other cards stay as they were', () => {
  assert.ok(docsCard());
  const made = cardsOf([issue()], { hasDocsWorkspace: (i) => !!docsWorkspaceOf([{ name: 'lte-doc-9513', repo: 'harvester/docs' }], i) });

  assert.ok(!made.some((c) => c.task === 'docs-not-started'));
  assert.deepEqual(made, cardsOf([issue()]).filter((c) => c.task !== 'docs-not-started'));
});

test('a draft docs pull request that names the issue under Related Issue(s) makes the card Docs in progress', () => {
  const body = 'Problem:\nThe pagination is not described.\nSolution:\nDescribe it.\nRelated Issue(s):\nIssue https://github.com/harvester/harvester/issues/9513\nTest plan:\nRead the preview.';
  const show = myWorkShow({
    url:        'https://github.com/harvester/harvester/issues/9513',
    myWorkRefs: {
      nodes: [{
        willCloseTarget: false,
        source:          {
          number: 1200, url: 'https://github.com/harvester/docs/pull/1200', state: 'OPEN', isDraft: true, merged: false, author: { login: 'octocat' }, repository: { nameWithOwner: 'harvester/docs' }, bodyText: body,
        },
      }],
    },
  }, 'octocat');
  const docsPr = show.prs.find((p) => p.repo === 'harvester/docs');

  assert.deepEqual([docsPr.state, docsPr.related, docsPr.closes], ['OPEN', true, false], 'a draft is open, and named, not closed by it');
  const cards = cardsOf([issue({ prs: [...issue().prs, docsPr] })]);

  assert.deepEqual(cards.map((c) => [c.task, c.subject]), [['docs-in-progress', 'harvester/docs#1200']]);
});

/* ── Its button ──────────────────────────────────────────────────────────────────────────────────────────────────── */

test('the button\'s face is Start doc, run by the card\'s own press; a fix and a review are not offered for an issue\'s docs', () => {
  const card = docsCard();
  const button = buttonOf(card);

  assert.equal(placeActionId('doc'), 'doc-issue');
  assert.deepEqual([button.face.id, button.face.label, button.face.own, button.face.host], ['doc-issue', 'Start doc', true, '__primary']);
  assert.ok(defaultSelection('next-docs-not-started').includes('fix-issue'), 'a fix fits an issue\'s placeholders');
  const ids = button.items.map((i) => i.id);

  assert.ok(!ids.includes('fix-issue'), 'but an issue\'s docs are not its code');
  assert.ok(!ids.includes('full-review'), 'and an issue is no pull request to review');
  assert.ok(!ids.includes('open-issue'), 'the issue is the caret\'s, once');
});

test('the docs prompt is offered only where Start doc knows the docs repository', () => {
  const card = docsCard({ repo: 'octo/proj', url: 'https://github.com/octo/proj/issues/9513' });
  const button = buttonOf(card);

  assert.equal(button.face.id, 'open-issue');
  assert.ok(!button.items.some((i) => i.id === 'doc-issue'));
  assert.equal(actionApplies('start-doc', { pr: 0, docsRepo: 'harvester/docs' }), true);
  assert.equal(actionApplies('start-doc', { pr: 0, docsRepo: '' }), false);
  assert.equal(actionApplies('start-doc', { pr: 7, docsRepo: 'harvester/docs' }), false, 'not on a pull request');
  assert.equal(actionApplies('startFix', { pr: 0, docs: true }), false);
  assert.equal(actionApplies('startFix', { pr: 0 }), true, 'an issue\'s own card still offers its fix');
});

test('the docs prompt, as Edit actions shows it, fills to the words Start doc sends', () => {
  const card = docsCard();

  assert.equal(actionPrompt('doc-issue', varsOf(card)).text, docsWorkPrompt(9513, 'harvester/harvester'));
  assert.equal(fillTemplate(DOCS_WORK_PROMPT, varsOf(card)), docsWorkPrompt(9513, 'harvester/harvester'));
});

/* ── Pressing it ─────────────────────────────────────────────────────────────────────────────────────────────────── */

test('Start doc needs GitHub and the agent, and stops on a skills repository without the Harvester docs skill', () => {
  assert.deepEqual([ACTIONS.doc.label, ACTIONS.doc.starts], ['Start doc', true]);
  assert.deepEqual(needsOf('doc'), ['github', 'agent']);
  assert.deepEqual(SKILLS_GATE_NEEDS.doc, {
    skill: 'my-harvester-docs', press: 'Start doc', work: 'write an issue\'s docs', optional: true,
  });
  assert.match(skillsGateRefusal('doc', { answer: { repo: 'octo-org/skills-priv', skills: [{ name: 'my-issue-fix' }] } }), /do not include my-harvester-docs, which Start doc runs/);
  assert.equal(skillsGateRefusal('doc', { answer: { repo: 'octo-org/skills-priv', skills: [{ name: 'my-harvester-docs' }] } }), '');
  assert.ok(!SKILLS_GATE_ALL.includes('my-harvester-docs'), 'a repository without it is still fit for everything else');
  assert.ok(SKILLS_GATE_ALL.includes('my-issue-fix'));
});

test('Start doc makes a docs workspace for no issue of its own repository, and never opens a pull request itself', () => {
  const reviews = read('reviews.ts');
  const start = reviews.slice(reviews.indexOf('export async function startIssueDocs('), reviews.indexOf('\n}\n', reviews.indexOf('export async function startIssueDocs(')));

  assert.match(start, /name: +docsWorkName\(issue\.number, docsRepo\)/);
  assert.match(start, /repo: +docsRepo,/);
  assert.match(start, /role: +'developer'/, 'its stage follows the pull request its branch opens');
  assert.doesNotMatch(start, /context:/, 'its identity is other: the issue is another repository\'s');
  assert.doesNotMatch(start, /setIssueStatus|ghWrite|pulls/, 'nothing but the agent writes anywhere');
  assert.match(start, /title: +`Docs #\$\{ issue\.number \}`/);
  assert.match(start, /from: `issue-\$\{ issue\.number \}-doc`/);

  const run = read('home/next-up-run.ts');

  assert.match(run, /if \(id === 'doc' && !docsRepo\) \{\n\s+return \{ ok: false, error:/, 'a card with no docs repository starts nothing');
  assert.match(run, /\['fix', 'fix-ci', 'alert-fix', 'doc'\]\.includes\(id\) && !\(await requireAuthor\(id === 'doc' \? docsRepo : repo\)\)/, 'the fork it pushes to is the docs repository\'s');
  assert.match(run, /case 'doc':\n\s+started = await startIssueDocs\(store, \{[^}]+\}, repo, docsRepo, editedPrompt\('doc-issue', vars\)\);/);

  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /'doc-issue': 'doc'/);
  // The docs card leaves once Start doc's workspace is its own card: an agent started there or it shows work; made with
  // no agent and nothing in it, the card keeps it (open-workspace-brief spec v1 and review round 1).
  assert.match(widget, /hasDocsWorkspace: \(issue\) => this\.workspaceTaken\(docsWorkspaceOf\(home\.workspaces, issue\)\?\.name\)/);
  assert.match(widget, /docsWorkspaceOf: {2}\(issue\) => docsWorkspaceOf\(home\.workspaces, issue\)\?\.name \|\| ''/);
  assert.match(widget, /item\.task === 'docs-not-started' \|\| \(item\.origin === 'issue' && n\)/, 'its placeholders are its issue\'s');
  assert.match(widget, /task === 'docs-not-started' \? \{ pr: 0, docs: true, docsRepo: item\.data\?\.docsRepo \|\| '' \}/);
});

/* ── dev-api's `doc` message ─────────────────────────────────────────────────────────────────────────────────────── */

const failure = (status, message) => Object.assign(new Error(message), { status });
const docMessageCheck = built({ failure, docsWorkCodeRepoOf }, slice('docMessageCheck'), 'docMessageCheck');

test('dev-api writes a `doc` message for an issue of the repository whose docs the workspace holds, and refuses the rest', async() => {
  const stubs = {
    failure,
    reviewPrompt:             () => assert.fail('a doc is not a review'),
    reviewAgainPrompt:        () => assert.fail('a doc is not a review'),
    fixPrompt:                () => assert.fail('a doc is not a fix'),
    docsWorkCodeRepoOf,
    docsWorkPrompt,
    docsWorkPressPrompt,
    docsWorkSkillFor,
    docMessageCheck,
    promptOverrides:          async() => ({}),
    // Multi-user P2.11: the person the action is for, here nobody's, who has the cluster's documents.
    defaultsOf:               async(kind) => (kind === 'prompts' ? ({}) : {}),
    workspaceOwnerOf:         () => '',
    workspacePersonOf:        async() => null,
    defaultsPerson:           () => null,
    actionsEditedBody:        async() => '',
    ANSWER_FEEDBACK_TEMPLATE: '',
    expandTemplate:           (t, v) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => v[k] ?? ''),
  };
  const templatePrompt = built(stubs, slice('templatePrompt'), 'templatePrompt');

  assert.ok(MESSAGE_TEMPLATES.includes('doc'));
  assert.equal(await templatePrompt('doc', { repo: 'harvester/docs', issue: 9513, workspace: 'lte-doc-9513' }), docsWorkPrompt(9513, 'harvester/harvester'), 'the issue\'s repository, not the checkout\'s');
  await assert.rejects(templatePrompt('doc', { repo: 'rancher/dashboard', issue: 9513, workspace: 'lte-issue-9513' }), (e) => e.status === 400 && /docs repository Start doc knows/.test(e.message));
  await assert.rejects(templatePrompt('doc', { repo: 'harvester/docs', issue: null, workspace: 'lte-doc-9513' }), (e) => e.status === 400 && /send "issue"/.test(e.message));

  stubs.actionsEditedBody = async(id) => (id === 'doc-issue' ? 'Docs for {{ repo }} {{ issue }}: {{ issueUrl }}' : '');
  assert.equal(await built(stubs, slice('templatePrompt'), 'templatePrompt')('doc', { repo: 'harvester/docs', issue: 9513, workspace: 'lte-doc-9513' }), 'Docs for harvester/harvester #9513: https://github.com/harvester/harvester/issues/9513', 'the person\'s edit, from Edit actions');

  const asked = setupRequest({
    name: 'doc-9513', repo: 'harvester/docs', role: 'developer', message: {
      title: 'Docs #9513', template: 'doc', issue: '9513', from: 'issue-9513-doc',
    },
  });

  assert.deepEqual([asked.message.template, asked.message.issue], ['doc', 9513]);
});

test('a `doc` never moves the issue\'s board: its code moved it, and the issue is not the workspace\'s repository\'s', () => {
  assert.match(slice('workspaceRequest'), /if \(issue > 0 && message\?\.template !== 'doc' && \(created \|\| message\?\.template === 'fix'\)\) \{\n\s+ghWrite\(\{ action: 'set-issue-status'/);
});

/* ── The fork the docs are pushed to ─────────────────────────────────────────────────────────────────────────────── */

test('a docs fork counts only as a fork of the docs repository, never by its name alone', () => {
  const docsOf = (extra) => ({ full_name: 'octocat/docs', ...extra });

  assert.equal(docsWorkForkFound(docsOf({ fork: true, parent: { full_name: 'rancher/docs' }, source: { full_name: 'rancher/docs' } }), 'harvester/docs'), false, 'a fork of another project\'s docs');
  assert.equal(docsWorkForkFound(docsOf({ fork: false }), 'harvester/docs'), false, 'their own site called docs');
  assert.equal(docsWorkForkFound(docsOf({ fork: true, parent: { full_name: 'Harvester/Docs' } }), 'harvester/docs'), true);
  assert.equal(docsWorkForkFound(docsOf({ fork: true, parent: { full_name: 'someone/docs' }, source: { full_name: 'harvester/docs' } }), 'harvester/docs'), true, 'a fork of a fork');
  assert.equal(docsWorkForkFound(null, 'harvester/docs'), false);
  assert.equal(docsWorkForkFound({ full_name: 'octocat/dashboard' }, 'rancher/dashboard'), true, 'any other repository keeps its name check');

  const connect = read('connect.ts');
  const need = connect.slice(connect.indexOf('export async function authorNeed('), connect.indexOf('\n}\n', connect.indexOf('export async function authorNeed(')));

  assert.match(need, /const found = await docsForkByName\(githubReadNow, profile\.login, repo\);\n\n\s+fork = found === null \? null : !!found;/, 'authorNeed asks it, so a press makes the fork');
});

/* ── The person's own docs pull request ──────────────────────────────────────────────────────────────────────────── */

const docsPr = {
  repo: 'harvester/docs', number: 1200, url: 'https://github.com/harvester/docs/pull/1200', state: 'OPEN', merged: false, related: true,
};
const mineByIssue = () => openPrsByIssue([{
  repo: 'harvester/docs', number: 1200, url: docsPr.url, relatedIssue: { number: 9513, url: 'https://github.com/harvester/harvester/issues/9513' },
}]);
const prVars = (repo, n, workspace = '') => ({
  repo, pr: `#${ n }`, prNumber: String(n), prUrl: `https://github.com/${ repo }/pull/${ n }`, subject: `${ repo } PR #${ n }`, context: `$CLAUDE_HARNESS_API/my-work/pr/${ n }`, contextClause: '.', title: 'Docs', workspace, step: '',
});

test('the person\'s own docs pull request is theirs on its card, so it never offers to review it', () => {
  assert.deepEqual(mineByIssue().get('harvester/harvester#9513').map((p) => p.mine), [true], 'their open pull requests are theirs');
  // The issue's links name it first; their open pull requests still say it is theirs.
  const tracks = issueTracks(issue({ prs: [...issue().prs, docsPr] }), mineByIssue());

  assert.deepEqual(tracks.docs.prs.map((p) => [p.number, p.mine]), [[1200, true]]);
  assert.equal(issueTracks(issue({ prs: [...issue().prs, docsPr] })).docs.prs[0].mine, undefined, 'somebody else\'s is not');

  const card = otherItems({ issues: [issue({ prs: [...issue().prs, docsPr] })], tracksOf: (i) => issueTracks(i, mineByIssue()) }).find((c) => c.task === 'docs-in-progress');

  assert.equal(card.data.docsPr.mine, true);
  const widget = read('components/home/widgets/NextUpWidget.vue');

  assert.match(widget, /task === 'docs-in-progress' \? \{ own: !!item\.data\?\.docsPr\?\.mine \} : \{\}/, 'factsFor says so');
  const offered = (own) => actionButton('next-docs-in-progress', { vars: prVars('harvester/docs', 1200), facts: { pr: 1200, open: true, own } }).items.map((i) => i.id);

  assert.ok(!offered(true).includes('full-review'), 'not on their own');
  assert.ok(offered(false).includes('full-review'), 'somebody else\'s they may review');
});

/* ── Reviews and feedback on a docs pull request ─────────────────────────────────────────────────────────────────── */

test('a review, its new commits, the feedback and the draft press on docs work send the docs skills\' words', () => {
  const words = (id, extra = {}) => docsWorkPressPrompt(id, { repo: 'harvester/docs', pr: 1200, ...extra });

  assert.match(words('full-review'), /^Use the my-harvester-docs-review skill in mode B to review harvester\/docs PR #1200: .*\$CLAUDE_HARNESS_API\/my-work\/pr\/harvester\/docs\/1200\/comments and leave the review for me to submit\.$/);
  assert.match(words('review-new-commits'), /^Use the my-harvester-docs-review skill in mode B on harvester\/docs PR #1200 again, on what changed since your last review/);
  assert.match(words('address-feedback'), /^Use the my-harvester-docs-review skill in mode C to address the review feedback on harvester\/docs PR #1200: .*push to my fork, and draft the replies/);
  assert.equal(words('create-pr', { pr: 0, workspace: { name: 'lte-doc-9513', repo: 'harvester/docs' } }), 'Use the my-harvester-docs skill to open the docs in this workspace for harvester/harvester issue #9513 as a draft pull request on harvester/docs, from its checks before pushing to the Deploy Preview.');
  assert.equal(words('create-pr', { workspace: { name: 'lte-pr-1200', repo: 'harvester/docs' } }), '', 'only a docs workspace has docs of its own to open');
  assert.equal(words('fix-ci'), '', 'the rest keep their words');
  assert.equal(words('full-review', { pr: 0 }), '', 'no pull request, nothing to review');
  assert.equal(docsWorkPressPrompt('full-review', { repo: 'rancher/dashboard', pr: 1200 }), '', 'the code keeps the code\'s skills');
  for (const text of ['full-review', 'review-new-commits', 'address-feedback'].map((id) => words(id))) {
    assert.doesNotMatch(text, /—|my-pr-/, 'no em dash, and none of the code\'s skills');
  }

  // The prompts a place sends that are not its own press (Edit actions' ids), for a docs pull request and the code's.
  assert.equal(actionPrompt('address-feedback', prVars('harvester/docs', 1200)).text, words('address-feedback'));
  assert.equal(actionPrompt('full-review', prVars('harvester/docs', 1200)).text, words('full-review'));
  assert.equal(actionPrompt('review-new-commits', prVars('harvester/docs', 1200)).text, words('review-new-commits'));
  assert.equal(actionPrompt('create-pr', { ...prVars('harvester/docs', 0), workspace: 'lte-doc-9513' }).text, words('create-pr', { pr: 0, workspace: { name: 'lte-doc-9513', repo: 'harvester/docs' } }));
  assert.match(actionPrompt('address-feedback', prVars('rancher/dashboard', 1200)).text, /^Use the my-pr-address-feedback skill/);
  assert.match(actionPrompt('create-pr', { ...prVars('rancher/dashboard', 0), workspace: 'lte-issue-1' }).text, /^Use the my-pr-create skill/);
  const scripted = { v: 1, edited: { 'address-feedback': { kind: 'script', body: 'echo answered' } } };

  assert.match(actionPrompt('address-feedback', prVars('harvester/docs', 1200), scripted).text, /echo answered/, 'a script of the person\'s stays theirs');

  // The rail's own presses, by their old names.
  assert.deepEqual(['startReview', 'reviewAgain', 'answerFeedback', 'openPr'].map((k) => LEGACY_PROMPT_KEYS[k]), ['full-review', 'review-new-commits', 'address-feedback', 'create-pr']);
  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /promptOf\(run\) \{\n.*\n\s+const docs = docsWorkPressPrompt\(LEGACY_PROMPT_KEYS\[run\], \{ repo: this\.repo, pr: this\.status\?\.pr \|\| this\.pr, workspace: this\.workspace \}\);\n\n\s+if \(docs\) \{\n\s+return docs;/, 'the rail\'s feedback, new commits and draft');
  assert.match(rail, /const editedReview = docsWorkPressPrompt\('full-review', \{ repo: this\.repo, pr: this\.pr \}\) \? '' : this\.prompts\.startReview;/, 'its review goes to startPrReview');
  assert.match(read('reviews.ts'), /prompt: docsWorkPressPrompt\('full-review', \{ repo, pr: pr\.number \}\) \|\| prompt \|\| storedPrompt\('full-review'/, 'every review start: Next up, the rail, the pull request view, a row');
});

test('dev-api sends the docs review skill\'s words for a docs pull request\'s review, new commits and feedback', async() => {
  const stubs = {
    failure,
    reviewPrompt:             (pr, repo) => `review ${ repo }#${ pr }`,
    reviewAgainPrompt:        (pr, repo) => `again ${ repo }#${ pr }`,
    fixPrompt:                () => assert.fail('no fix here'),
    docsWorkCodeRepoOf,
    docsWorkPrompt,
    docsWorkPressPrompt,
    docsWorkSkillFor,
    docMessageCheck,
    promptOverrides:          async() => ({}),
    // Multi-user P2.11: the person the action is for, here nobody's, who has the cluster's documents.
    defaultsOf:               async(kind) => (kind === 'prompts' ? ({}) : {}),
    workspaceOwnerOf:         () => '',
    workspacePersonOf:        async() => null,
    defaultsPerson:           () => null,
    actionsEditedBody:        async() => '',
    ANSWER_FEEDBACK_TEMPLATE,
    expandTemplate:           (t, v) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => v[k] ?? ''),
  };
  const templatePrompt = () => built(stubs, slice('templatePrompt'), 'templatePrompt');
  const docs = { repo: 'harvester/docs', pr: 1200, workspace: 'lte-pr-1200' };

  for (const [template, id] of [['review', 'full-review'], ['review-again', 'review-new-commits'], ['address-feedback', 'address-feedback']]) {
    assert.equal(await templatePrompt()(template, docs), docsWorkPressPrompt(id, docs), template);
  }
  assert.equal(await templatePrompt()('review', { ...docs, repo: 'rancher/dashboard' }), 'review rancher/dashboard#1200', 'the code\'s review is as it was');
  assert.match(await templatePrompt()('address-feedback', { ...docs, repo: 'rancher/dashboard' }), /^Use the my-pr-address-feedback skill/);
  stubs.actionsEditedBody = async() => 'my own words for {{ repo }} {{ pr }}';
  assert.equal(await templatePrompt()('address-feedback', docs), docsWorkPressPrompt('address-feedback', docs), 'the code\'s edited words are not the docs\'');
  assert.equal(await templatePrompt()('address-feedback', { ...docs, repo: 'rancher/dashboard' }), 'my own words for rancher/dashboard #1200');
});

/* ── The docs workspace's page ───────────────────────────────────────────────────────────────────────────────────── */

test('a docs workspace says whose docs it writes, and its draft press opens them with the docs skill', async() => {
  const { stageAction } = await pageModule('stage-actions.ts', {
    './workspace-rail': { skillsFor: () => [], ACTION_TEMPLATES: {} }, './conversation-pick.mjs': {}, './conversation-id.mjs': {}, './conversations': {}, './workspace-service': {}, './action-applies.mjs': { actionApplies },
  });
  const docs = docsWorkIssueOf({ name: 'lte-doc-9513', repo: 'harvester/docs' });

  assert.deepEqual(docs, { repo: 'harvester/harvester', number: 9513 });
  assert.deepEqual(docsWorkIssueOf({ name: 'doc-9513', repo: 'harvester/docs' }), docs, 'as asked, before the lease prefix');
  assert.equal(docsWorkIssueOf({ name: 'lte-doc-9513', repo: 'rancher/dashboard' }), null, 'only in a docs repository');
  assert.equal(docsWorkIssueOf({ name: 'lte-pr-1200', repo: 'harvester/docs' }), null, 'a review of a docs pull request writes none');
  assert.equal(docsWorkIssueOf({ name: 'lte-doc-09513', repo: 'harvester/docs' }), null, 'only the name Start doc makes');

  const before = stageAction({ kind: 'fix', agent: 'none' }, 'assess', 0, docs);

  assert.equal(before.detail, 'This workspace writes the docs for harvester/harvester issue #9513. Its agent writes them and opens them as a draft pull request.');
  assert.match(stageAction({ kind: 'fix', agent: 'none' }, 'assess', 0).detail, /not for an issue/, 'any other workspace with no issue');
  const ready = stageAction({ kind: 'fix', agent: 'none' }, 'code', 0, docs);

  assert.deepEqual([ready.headline, ready.primary], ['The docs are ready for you', { label: 'Open draft pull request', run: 'openPr' }]);
  assert.match(ready.detail, /pushes the branch to your fork/);
  assert.doesNotMatch(ready.detail, /recordings/);
  assert.equal(stageAction({ kind: 'fix', agent: 'none' }, 'code', 12).headline, 'The fix is ready for you', 'a fix is as it was');

  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /applicableAction\(stageAction\(s, stage, this\.issue, docsWorkIssueOf\(this\.workspace\), this\.actionFacts\.docsPr, this\.prDetail \? this\.actionFacts : null\), this\.actionFacts\)/);
  assert.match(rail, /async openPr\(\) \{\n\s+const docs = docsWorkIssueOf\(this\.workspace\);\n\n\s+await this\.say\('', this\.promptOf\('openPr'\)/, 'its press sends promptOf\'s words, the docs skill\'s there');
});

/* ── What happens first ──────────────────────────────────────────────────────────────────────────────────────────── */

test('dev-api refuses a `doc` message it cannot write before it makes a workspace for it', async() => {
  const made = [];
  const workspaceRequest = built({
    setupRequest,
    failure,
    docMessageCheck,
    DEFAULT_REPO:       'rancher/dashboard',
    LTE_APP:            'lte',
    LABEL_WORKSPACE:    'workspace',
    INSTANCES:          '/instances',
    wsOnceRead:         () => ({}),
    installations:      async() => ({ items: [] }),
    workspaceDirs:      () => [],
    resolveName:        (n) => `lte-${ n }`,
    setupPlace:         (asked, name) => ({ name, why: 'asked' }),
    workspacePlaces:    () => new Map(),
    wsLocked:           (name, work) => work(),
    wsSetupLoad:        () => {},
    k8s:                () => Promise.reject(Object.assign(new Error('not found'), { status: 404 })),
    wsDeletingNames:    () => new Set(),
    identityOf:         () => ({ kind: 'other', issue: 0, pr: 0 }),
    // A person's page (multi-user P2.4 refuses to make a workspace for nobody).
    secretOwnerOf:      async() => 'local---u-a',
    wsMakeInstallation: async(name) => {
      made.push(name);
      throw new Error('made');
    },
  }, slice('workspaceRequest'), 'workspaceRequest');
  const ask = (repo, issue) => workspaceRequest({
    name: 'doc-9513', repo, role: 'developer', message: {
      title: 'Docs #9513', template: 'doc', from: 'issue-9513-doc', ...(issue ? { issue } : {}),
    },
  }, {});

  await assert.rejects(ask('rancher/dashboard', 9513), (e) => e.status === 400 && /docs repository Start doc knows/.test(e.message));
  await assert.rejects(ask('harvester/docs', 0), (e) => e.status === 400 && /send "issue"/.test(e.message));
  assert.deepEqual(made, [], 'nothing made for a message it refuses');
  await assert.rejects(ask('harvester/docs', 9513), /made/);
  assert.deepEqual(made, ['lte-doc-9513'], 'a message it can write makes its workspace');
});

test('Start doc asks the skills gate before the author and the fork, and makes nothing when the gate refuses', async() => {
  const log = [];
  let refusal = '';
  const { startNextUp } = await pageModule('home/next-up-run.ts', {
    '../row-actions.mjs':   { ACTIONS, needsOf },
    './next-up-press.mjs':  { pressed: () => true, NOT_PRESSED: { ok: false, error: 'not pressed' } },
    '../setup-status':      { requireSetup: async() => log.push('setup') > 0 },
    '../connect':           { requireAuthor: async(repo) => log.push(`author ${ repo }`) > 0 },
    '../reviews':           {
      startIssueDocs:  async(store, i, repo, docsRepo) => log.push(`start ${ docsRepo }`) && { workspace: 'lte-doc-9513' },
      startPrReview:   async(store, pr, repo) => log.push(`review ${ repo }`) && { workspace: 'lte-pr-1200' },
      startDiscussion: async(workspace, title, x, origin, prompt) => log.push(`${ workspace }: ${ prompt }`) && { id: 'c1' },
    },
    '../jira-steps.mjs':      { jiraWorkspaceName: (k) => `bug-${ String(k).toLowerCase() }` },
    '../prefs':               { patchPrefs: () => {} },
    '../jira':                { actionForBug: () => '', TRIAGE_ACTIONS: {} },
    '../review-prompt.mjs':   { ANSWER_FEEDBACK_TEMPLATE },
    '../docs-work.mjs':       docsWork,
    '../room-words.mjs':      roomWords,
    './home-data':            { homeStore: () => ({}), homeRepo: () => 'rancher/dashboard', noteWorkspace: () => {} },
    './run-action':           { editedPrompt: () => '' },
    '../action-registry.mjs': { editedTemplate },
    '../actions-store':       { actionsDoc: () => null },
    '../skills-gate':         { skillsGateCheck: async(id, repo) => log.push(`gate ${ id } ${ repo }`) && refusal },
  });

  refusal = 'Your skills repository does not include my-harvester-docs.';
  assert.deepEqual(await startNextUp('doc', docsCard(), {}), { ok: false, error: refusal });
  assert.deepEqual(log, ['setup', 'gate doc harvester/harvester'], 'no author saved and no fork made for a press the gate stops');

  log.length = 0;
  refusal = '';
  assert.equal((await startNextUp('doc', docsCard(), {})).ok, true);
  assert.deepEqual(log, ['setup', 'gate doc harvester/harvester', 'author harvester/docs', 'start harvester/docs'], 'the gate, then the fork, then the workspace');

  // The other presses on docs work, from Next up's cards.
  const docsPrCard = { task: 'changes-requested', repo: 'harvester/docs', number: 1200, workspace: 'lte-pr-1200', title: 'Docs' };

  log.length = 0;
  await startNextUp('address-feedback', docsPrCard, {});
  assert.equal(log.at(-1), `lte-pr-1200: ${ docsWorkPressPrompt('address-feedback', { repo: 'harvester/docs', pr: 1200 }) }`);
  await startNextUp('review-again', { ...docsPrCard, task: 'review-response' }, {});
  assert.equal(log.at(-1), `lte-pr-1200: ${ docsWorkPressPrompt('review-new-commits', { repo: 'harvester/docs', pr: 1200 }) }`);
  await startNextUp('create-pr', {
    task: 'no-pr', repo: 'harvester/docs', number: 0, workspace: 'lte-doc-9513', title: 'Docs',
  }, {});
  assert.equal(log.at(-1), `lte-doc-9513: ${ docsWorkPressPrompt('create-pr', { repo: 'harvester/docs', workspace: { name: 'lte-doc-9513', repo: 'harvester/docs' } }) }`);
  await startNextUp('address-feedback', { ...docsPrCard, repo: 'rancher/dashboard' }, {});
  assert.match(log.at(-1), /^lte-pr-1200: Use the my-pr-address-feedback skill/, 'the code\'s feedback is as it was');
  // The gate is asked about the repository each press works in, which says which skill it needs (skillsGateNeed).
  assert.deepEqual(log.filter((l) => l.startsWith('gate ')), [
    'gate address-feedback harvester/docs', 'gate review-again harvester/docs', 'gate create-pr harvester/docs', 'gate address-feedback rancher/dashboard',
  ]);
});

/* ── Review round 2 ──────────────────────────────────────────────────────────────────────────────────────────────── */

test('the docs workspace\'s Feedback button, pressed the way the rail presses it, sends the docs review skill\'s mode C', async() => {
  const rail = await pageModule('workspace-rail.ts', {
    './reviews':                   { DEFAULT_REPO: 'rancher/dashboard' },
    './http':                      { devApiUrl: (p) => p },
    './review-findings':           { FINDINGS_SECTIONS: ['findings', 'findings-so-far'] },
    './components/pr/pr-view.mjs': {},
    './github':                    {},
    './workspace-tools':           {},
    './read-pacing.mjs':           await import('../read-pacing.mjs'),
    './components/pr/diff':        {},
    './conversations':             {},
    './api':                       {},
    './workspace-status':          { repoOf: () => 'rancher/dashboard', isBot: () => false, STAGE_LABELS: {} },
    './artifact-kind':             {},
    './jira':                      {},
    './jira-steps.mjs':            {},
    './chat-state.mjs':            { ago: () => '' },
    './rail-titles.mjs':           {},
    './review-prompt.mjs':         { ANSWER_FEEDBACK_TEMPLATE },
  });
  // The Feedback stage's only button, as the rail draws it (actionRow): the skill, pressed through runSkill.
  const [button] = rail.skillsFor('fix', 'feedback');

  assert.equal(button.skill, 'my-pr-address-feedback');
  const vue = read('components/WorkspaceRail.vue');
  const member = (name) => {
    const start = vue.search(new RegExp(`^    (async )?${ name }\\(`, 'm'));
    const end = vue.indexOf('\n    },\n', start);

    assert.ok(start >= 0 && end > start, `WorkspaceRail.vue has no ${ name }`);

    return vue.slice(start, end + 6);
  };
  const methods = built({
    docsWorkPressPrompt, railActionId, railContextId, actionButton, actionPrompt, OPEN_PR: 'open-pr-view', OPEN_GITHUB: 'open-github', STEP: 'step:', goesTo, MEMBERS_ROW: { id: 'members' }, actionsDoc: () => null, skillPrompt: rail.skillPrompt, skillTemplate: rail.skillTemplate, ACTION_TEMPLATES: rail.ACTION_TEMPLATES,
  }, `const methods = { ${ ['railButton', 'runRailAction', 'pickSplit', 'runSkill', 'keyOf', 'templateOf'].map(member).join(',\n') } };`, 'methods');
  const press = async(repo, name) => {
    const sent = [];
    const entry = {
      key: `skill:${ button.skill }`, label: button.label, skill: button.skill, button, ai: true,
    };
    const status = { kind: 'fix', stage: 'feedback', pr: 1200 };
    const self = {
      busy: '', error: '', notice: '', done: null, issue: 0, pr: 0, prompts: {}, status, repo, shown: 'feedback', workspace: { name, repo }, railVars: {}, ownSteps: null,
      actionFacts: stageFacts({ status, repo }), actionLayout: { lead: { chosen: entry, actions: [entry] } },
      say: async(title, text) => sent.push(text), finished: () => {}, run: () => assert.fail('not the skill'), sendPrompt: () => assert.fail('not the skill'),
    };

    Object.defineProperty(self, 'railButton', { get: () => methods.railButton.call(self) });
    for (const name of ['runRailAction', 'pickSplit', 'runSkill', 'keyOf', 'templateOf']) {
      self[name] = methods[name].bind(self);
    }
    assert.equal(self.railButton.face.id, 'address-feedback', 'the stage\'s face is the feedback button');
    await self.runRailAction(self.railButton.face.id);
    assert.equal(self.error, '');

    return sent;
  };

  assert.deepEqual(await press('harvester/docs', 'lte-doc-9513'), [docsWorkPressPrompt('address-feedback', { repo: 'harvester/docs', pr: 1200 })]);
  assert.match((await press('harvester/docs', 'lte-doc-9513'))[0], /^Use the my-harvester-docs-review skill in mode C .* draft the replies for me to send/);
  assert.match((await press('rancher/dashboard', 'lte-issue-12'))[0], /^Use the my-pr-address-feedback skill\. /, 'the code\'s feedback is as it was');
  assert.deepEqual(await press('longhorn/website', 'lte-doc-longhorn-14543'), [docsWorkPressPrompt('address-feedback', { repo: 'longhorn/website', pr: 1200 })]);
  assert.match((await press('longhorn/website', 'lte-doc-longhorn-14543'))[0], /^Use the my-longhorn-docs-review skill in mode C /, 'Longhorn\'s, with its own review skill');
});

test('the Feedback stage says the agent drafts the replies wherever the button sends mode C: by repository, not by name', async() => {
  const { stageAction } = await pageModule('stage-actions.ts', {
    './workspace-rail': { skillsFor: () => [], ACTION_TEMPLATES: {} }, './conversation-pick.mjs': {}, './conversation-id.mjs': {}, './conversations': {}, './workspace-service': {}, './action-applies.mjs': { actionApplies },
  });
  // The rail's own `action` computed, as WorkspaceRail.vue writes it, over the real rule and facts.
  const vue = read('components/WorkspaceRail.vue');
  const start = vue.search(/^    action\(\) \{/m);
  const end = vue.indexOf('\n    },\n', start);

  assert.ok(start >= 0 && end > start, 'WorkspaceRail.vue has its action computed');
  const methods = built({
    stageAction, applicableAction, withDelete, docsWorkIssueOf,
  }, `const methods = { ${ vue.slice(start, end + 6) } };`, 'methods');
  const stageOf = (name, repo) => {
    // A red CI, so Re-run failed checks applies.
    const status = {
      kind: 'fix', stage: 'feedback', agent: 'none', pr: 1200, label: 'CI 1 failing',
    };
    const self = {
      status, shown: 'feedback', issue: 0, workspace: { name, repo }, repo, actionFacts: stageFacts({ status, repo }),
    };

    return methods.action.call(self);
  };
  const DOCS = /applies the reviewers' suggestions, fixes the same pattern across the page, pushes to your fork and drafts the replies for you to send/;
  const CODE = 'The agent reads each comment, answers or changes the code, re-verifies and pushes. You read its report before anything else happens.';
  // A branch workspace for one of the person's own docs pull requests (own-pr-workspace.mjs): no `doc-<n>` name.
  const branch = identityLeasedName(branchWorkspaceName('docs-vnc-console-toolbar'));

  assert.equal(docsWorkIssueOf({ name: branch, repo: 'harvester/docs' }), null, 'its name ties it to no issue');
  for (const [name, repo] of [['lte-doc-9513', 'harvester/docs'], [branch, 'harvester/docs'], ['lte-doc-longhorn-14543', 'longhorn/website'], [branch, 'longhorn/website']]) {
    const feedback = stageOf(name, repo);

    assert.match(feedback.detail, DOCS, name);
    assert.equal(feedback.headline, 'Reviewers left comments after your last push');
    assert.deepEqual(feedback.tools.map((t) => t.run), ['rerunCi', 'remove'], 'Re-run failed checks stays, and Delete the workspace is last');
    assert.match(docsWorkPressPrompt('address-feedback', { repo, pr: 1200 }), /in mode C .* draft the replies for me to send/, 'the button sends mode C there');
  }
  assert.equal(stageOf('lte-issue-12', 'rancher/dashboard').detail, CODE, 'a fix is as it was');
  assert.equal(stageAction({ kind: 'fix', agent: 'none' }, 'feedback', 0, docsWorkIssueOf({ name: 'lte-doc-9513', repo: 'harvester/docs' })).detail, CODE, 'the name alone does not choose it');
});


test('on a docs pull request the skills gate asks for the docs skills its presses run', () => {
  const answer = (...names) => ({ repo: 'octo-org/skills-priv', skills: names.map((name) => ({ name })) });
  const code = answer(...SKILLS_GATE_ALL);
  const refused = (id, workRepo, skills) => skillsGateRefusal(id, { answer: skills, workRepo });

  for (const id of ['review', 'review-again', 'address-feedback']) {
    assert.equal(skillsGateNeed(id, 'Harvester/Docs').skill, 'my-harvester-docs-review', id);
    assert.equal(skillsGateNeed(id, 'rancher/dashboard').skill, SKILLS_GATE_NEEDS[id].skill, `${ id } on code is as it was`);
    assert.match(refused(id, 'harvester/docs', code), new RegExp(`do not include my-harvester-docs-review, which ${ SKILLS_GATE_NEEDS[id].press } runs`));
    assert.equal(refused(id, 'harvester/docs', answer('my-harvester-docs-review')), '', `${ id }: the docs review skill is all it needs there`);
    assert.equal(refused(id, 'rancher/dashboard', code), '');
  }
  assert.equal(skillsGateNeed('create-pr', 'harvester/docs').skill, 'my-harvester-docs');
  assert.match(refused('create-pr', 'harvester/docs', code), /do not include my-harvester-docs, which Create the PR runs/);
  assert.equal(refused('create-pr', 'harvester/docs', answer('my-harvester-docs')), '');
  assert.equal(skillsGateNeed('create-pr', 'rancher/dashboard').skill, 'my-pr-create');
  assert.equal(skillsGateNeed('doc', 'harvester/harvester').skill, 'my-harvester-docs', 'Start doc is asked with the issue\'s repository');
  assert.equal(skillsGateNeed('fix', 'harvester/docs').skill, 'my-issue-fix', 'a press with no docs words keeps its skill');
  assert.equal(skillsGateNeed('open-github', 'harvester/docs'), null, 'a press that starts no agent needs nothing');

  // Both ways a press starts work give the gate the repository the press works in.
  assert.match(read('home/run-action.ts'), /const repo = row\?\.repo \|\| homeRepo\(\);[\s\S]*await skillsGateCheck\(id, repo\)/);
  assert.match(read('skills-gate.ts'), /export async function skillsGateCheck\(id: string, workRepo = ''\)[\s\S]*skillsGateRefusal\(id, \{ \.\.\.held, repo: [^}]*, workRepo \}\)/);
});

test('a docs pull request offers no Fix checks anywhere, and Re-run failed checks stays', () => {
  const red = { open: true, ci: 'failing' };

  assert.equal(actionApplies('fix-ci', red), true);
  assert.equal(actionApplies('fix-ci', { ...red, docsPr: true }), false);
  assert.equal(actionApplies('rerun-ci', { ...red, docsPr: true }), true);

  // The facts each place reads know a docs pull request by its repository.
  const checks = { total: 3, failing: 1, pending: 0 };

  assert.equal(queueFacts({ repo: 'harvester/docs', number: 1200, checks }).docsPr, true);
  assert.equal(queueFacts({ repo: 'rancher/dashboard', number: 1200, checks }).docsPr, false);
  assert.equal(stageFacts({ status: { pr: 1200 }, repo: 'harvester/docs' }).docsPr, true);
  assert.equal(stageFacts({ status: { pr: 1200 }, repo: 'rancher/dashboard' }).docsPr, false);
  assert.equal(viewFacts({ repo: 'harvester/docs' }).docsPr, true);
  assert.equal(viewFacts({ repo: 'rancher/dashboard' }).docsPr, false);

  // My Work's row of the person's own pull request.
  const row = (repo) => ({
    repo, number: 1200, state: 'OPEN', checks, url: `https://github.com/${ repo }/pull/1200`,
  });
  const rowIds = (repo) => [rowActions('mine', row(repo)).primary, ...rowActions('mine', row(repo)).menu].map((a) => a?.id);

  assert.ok(rowIds('rancher/dashboard').includes('fix-ci'));
  assert.ok(!rowIds('harvester/docs').includes('fix-ci'));

  // The pull request view's menu, its header button, and its checks' button as WorkspacePr.vue builds it.
  const state = (repo) => ({
    repo, own: true, hosted: true, meta: { state: 'OPEN', ci: checks, url: `https://github.com/${ repo }/pull/1200` }, reviewers: [],
  });

  const offers = (repo) => [prFace(state(repo)), ...prMenu(state(repo))].some((r) => r.id === 'fix-ci');

  assert.ok(offers('rancher/dashboard'));
  assert.ok(!offers('harvester/docs'));
  assert.ok(!actionButton('pr-view', { vars: prVars('harvester/docs', 1200), facts: viewFacts(state('harvester/docs')) }).items.some((i) => i.id === 'fix-ci'));
  const pr = read('components/WorkspacePr.vue');

  assert.match(pr, /const viewState = computed\(\(\) => \(\{\n\s+repo:\s+repo\.value,/, 'the view\'s state carries its repository');
  assert.match(pr, /const fix = !facts\.docsPr;[\s\S]*offered: \[\.\.\.\(fix \? \[\{ id: 'fix-ci'[^\]]*\] : \[\]\), \{ id: 'rerun-ci', host: 'rerun-failed' \}\],\n\s+face:\s+fix \? 'fix-ci' : 'rerun-ci',/);
  const checksOf = (repo) => {
    const fix = !viewFacts(state(repo)).docsPr;

    return actionButton('pr-checks', {
      vars: prVars(repo, 1200), facts: viewFacts(state(repo)), offered: [...(fix ? [{ id: 'fix-ci', host: 'fix-ci' }] : []), { id: 'rerun-ci', host: 'rerun-failed' }], face: fix ? 'fix-ci' : 'rerun-ci',
    });
  };

  assert.deepEqual([checksOf('harvester/docs').face.id, checksOf('harvester/docs').items.map((i) => i.id)], ['rerun-ci', ['rerun-ci']]);
  assert.equal(checksOf('rancher/dashboard').face.id, 'fix-ci');

  // The workspace's rail.
  assert.match(read('components/WorkspaceRail.vue'), /findings: this\.findingCount, drafted: this\.draftedReplies, repo: this\.repo,/);
});

test('a docs pull request\'s Checks failing card opens its checks instead of fixing them, and the fix refuses one anyway', () => {
  const card = (repo, workspace = '') => ({
    key: `${ repo }#1200`, subject: `${ repo }#1200`, task: 'pr-red', repo, number: 1200, url: `https://github.com/${ repo }/pull/1200`, title: 'Docs', workspace, data: {},
  });

  assert.equal(nextUpRowActions(card('rancher/dashboard')).primary.id, 'fix-ci', 'a code pull request\'s card is as it was');
  assert.deepEqual([faceRuleOf(card('harvester/docs')), nextUpRowActions(card('harvester/docs')).primary.label], ['pr', 'See the failing checks']);
  assert.deepEqual([faceRuleOf(card('harvester/docs', 'lte-doc-9513')), nextUpRowActions(card('harvester/docs', 'lte-doc-9513')).primary.label], ['workspace', 'See the failing checks']);
  // Its button as NextUpWidget builds it (buttonOf), with the facts factsFor gives it: its repository when the row has
  // none. Its face lands on the view's checks, where Re-run failed checks is (the checks' button, above).
  const buttonFor = (repo) => {
    const primary = nextUpRowActions(card(repo)).primary;
    const face = placeActionId(primary.id);
    const facts = { ...queueFacts({ repo, number: 1200, state: 'OPEN', checks: { total: 3, failing: 1, pending: 0 } }), own: true };

    return actionButton('next-pr-red', {
      vars: prVars(repo, 1200), facts, offered: [{ id: face, host: '__primary', label: primary.label }], face,
    });
  };

  assert.deepEqual([buttonFor('harvester/docs').face.id, buttonFor('harvester/docs').items.map((i) => i.id)], ['open-pr-view', ['open-pr-view']]);
  assert.equal(buttonFor('rancher/dashboard').face.id, 'fix-ci');
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /queueFacts\(\{ repo: item\.repo, \.\.\.\(this\.prOf\(item\) \|\| \{\}\) \}\)/);
  // The card is still made: its checks are failing whether or not the agent may fix them.
  assert.match(read('next-up.mjs'), /if \(facts\.open && facts\.ci === 'failing'\) \{\n\s+push\('pr-red'/);
  // Whatever press reaches it, the agent's fix stops on a docs pull request before it makes anything.
  assert.match(read('reviews.ts'), /export async function startCiTriage\([^\n]*\n(\s*\/\/[^\n]*\n)*\s+if \(docsWorkCodeRepoOf\(repo\)\) \{\n\s+throw new Error/);
});

/* ── Longhorn ────────────────────────────────────────────────────────────────────────────────────────────────────── */

// longhorn/longhorn#14543 and #14272 as My Work had them on 2026-12-04: require/doc, milestone v1.14.0, their code in
// longhorn-ui (#1107 open, #1099 a draft), no docs pull request yet.
const longhorn = (number, ui, extra = {}) => issue({
  repo: 'longhorn/longhorn', number, title: `[UI][FEATURE] issue ${ number }`, url: `https://github.com/longhorn/longhorn/issues/${ number }`, prs: [{ repo: 'longhorn/longhorn-ui', number: ui, state: 'OPEN', merged: false, related: true }], ...extra,
});
const longhornCard = (number = 14543, ui = 1107, extra = {}) => cardsOf([longhorn(number, ui, extra)]).find((c) => c.task === 'docs-not-started');
const LONGHORN_WS = { name: 'lte-doc-longhorn-14543', repo: 'longhorn/website' };

test('Longhorn\'s two Docs to write cards lead with Start doc and keep Open the issue in the caret; Harvester\'s is as it was', () => {
  const cards = cardsOf([longhorn(14543, 1107), longhorn(14272, 1099), issue()]).filter((c) => c.task === 'docs-not-started');

  assert.deepEqual(cards.map((c) => [c.subject, c.data.docsRepo]), [
    ['docs:longhorn/longhorn#14543', 'longhorn/website'], ['docs:longhorn/longhorn#14272', 'longhorn/website'], ['docs:harvester/harvester#9513', 'harvester/docs'],
  ]);
  for (const card of cards) {
    const { primary, menu } = nextUpRowActions(card);
    const items = menu.flatMap((g) => g.items || g);

    assert.equal(faceRuleOf(card), 'start', card.subject);
    assert.deepEqual([primary.id, primary.label], ['doc', 'Start doc'], card.subject);
    assert.deepEqual(items.filter((m) => m.id === 'url').map((m) => [m.label, m.external]), [['Open the issue', true]], card.subject);
    assert.ok(!items.some((m) => m.id === 'look-first'), card.subject);
    // The button as NextUpWidget builds it, and the words it sends.
    const button = buttonOf(card);

    assert.deepEqual([button.face.id, button.face.label], ['doc-issue', 'Start doc'], card.subject);
    assert.equal(actionPrompt('doc-issue', varsOf(card)).text, docsWorkPrompt(card.number, card.repo), card.subject);
  }
  assert.match(actionPrompt('doc-issue', varsOf(cards[0])).text, /^Use the my-longhorn-docs skill to write the docs for longhorn\/longhorn issue #14543 \(https:\/\/github\.com\/longhorn\/longhorn\/issues\/14543\)/);
  assert.match(actionPrompt('doc-issue', varsOf(cards[2])).text, /^Use the my-harvester-docs skill to write the docs for harvester\/harvester issue #9513 /);
  // Edit actions lists the new placeholder for this card's prompt, and only there; NextUpWidget fills it.
  assert.ok(ACTION_CONTEXTS['next-docs-not-started'].vars.includes('docsSkill'));
  assert.ok(!ACTION_CONTEXTS['next-docs-in-progress'].vars.includes('docsSkill') && !ACTION_CONTEXTS['next-issue-not-started'].vars.includes('docsSkill'));
  assert.match(read('components/home/widgets/NextUpWidget.vue'), /if \(item\.task === 'docs-not-started'\) \{\n\s+vars\.docsSkill = docsWorkSkillFor\(repo\);/);
  // Its UI repository's issues are not Longhorn's own: no docs repository, so Open the issue.
  const ui = cardsOf([longhorn(14543, 1107, { repo: 'longhorn/longhorn-ui', url: 'https://github.com/longhorn/longhorn-ui/issues/14543' })]).find((c) => c.task === 'docs-not-started');

  assert.equal(ui.data.docsRepo, '');
  assert.equal(nextUpRowActions(ui).primary.id, 'open-issue');
});

test('a Longhorn docs workspace has a name of its own, never Harvester\'s, and the card leaves once it is made', () => {
  const ws = (name, repo) => ({ name, repo });
  const of = (rows, number = 14543) => docsWorkspaceOf(rows, { repo: 'longhorn/longhorn', number })?.name || null;

  assert.equal(of([LONGHORN_WS]), 'lte-doc-longhorn-14543');
  assert.equal(of([ws('doc-longhorn-14543', 'longhorn/website')]), 'doc-longhorn-14543');
  assert.equal(of([ws('lte-doc-14543', 'longhorn/website')]), null, 'Harvester\'s name is not Longhorn\'s');
  assert.equal(of([ws('lte-doc-longhorn-14543', 'harvester/docs')]), null, 'only in longhorn/website');
  assert.equal(docsWorkspaceOf([ws('lte-doc-longhorn-9513', 'longhorn/website')], { repo: 'harvester/harvester', number: 9513 }), null, 'nor Longhorn\'s Harvester\'s');
  assert.deepEqual(docsWorkIssueOf(LONGHORN_WS), { repo: 'longhorn/longhorn', number: 14543 });
  assert.deepEqual(docsWorkIssueOf({ name: 'doc-longhorn-14543', repo: 'Longhorn/Website' }), { repo: 'longhorn/longhorn', number: 14543 });
  for (const name of ['lte-doc-14543', 'lte-doc-longhorn-014543', 'lte-pr-1490', 'lte-doc-longhorn-x-14543', 'lte-old-doc-longhorn-14543']) {
    assert.equal(docsWorkIssueOf({ name, repo: 'longhorn/website' }), null, name);
  }
  assert.equal(docsWorkIssueOf({ name: 'lte-doc-9513', repo: 'harvester/docs' }).repo, 'harvester/harvester', 'Harvester\'s still are');
  assert.equal(docsWorkIssueOf({ name: 'lte-redo-doc-9513', repo: 'harvester/docs' }), null, 'a name that only ends like it is not');

  const made = cardsOf([longhorn(14543, 1107)], { hasDocsWorkspace: (i) => !!docsWorkspaceOf([LONGHORN_WS], i) });

  assert.ok(!made.some((c) => c.task === 'docs-not-started'));
  assert.ok(cardsOf([longhorn(14272, 1099)], { hasDocsWorkspace: (i) => !!docsWorkspaceOf([LONGHORN_WS], i) }).some((c) => c.task === 'docs-not-started'), 'another issue\'s card stays');
  assert.match(read('reviews.ts'), /name: +docsWorkName\(issue\.number, docsRepo\),/);
});

test('a longhorn/website draft that lists the issue as its template asks makes the card Docs in progress, and a merged one finishes its docs', () => {
  const body = 'Which issue(s) this PR fixes:\nIssue longhorn/longhorn#14543\nWhat this PR does / why we need it:\nDocuments the v2 RWX Block volume.\nSpecial notes for your reviewer:\nNone.';
  const show = myWorkShow({
    url:        'https://github.com/longhorn/longhorn/issues/14543',
    myWorkRefs: {
      nodes: [{
        willCloseTarget: false,
        source:          {
          number: 1490, url: 'https://github.com/longhorn/website/pull/1490', state: 'OPEN', isDraft: true, merged: false, author: { login: 'octocat' }, repository: { nameWithOwner: 'longhorn/website' }, bodyText: body,
        },
      }],
    },
  }, 'octocat');
  const docsPr = show.prs.find((p) => p.repo === 'longhorn/website');

  assert.deepEqual([docsPr.state, docsPr.related, docsPr.closes], ['OPEN', true, false]);
  assert.ok(isDocsRepo('longhorn/website') && isDocsRepo('harvester/docs'));
  assert.ok(!isDocsRepo('longhorn/longhorn-ui'), 'its UI is code');
  assert.deepEqual(cardsOf([longhorn(14543, 1107, { prs: [...longhorn(14543, 1107).prs, docsPr] })]).map((c) => [c.task, c.subject]), [['docs-in-progress', 'longhorn/website#1490']]);
  const tracks = issueTracks(longhorn(14543, 1107, { prs: [{ ...longhorn(14543, 1107).prs[0], state: 'MERGED', merged: true }, { ...docsPr, state: 'MERGED', merged: true }] }));

  assert.deepEqual([tracks.code.state, tracks.docs.state], ['done', 'done'], 'a merged longhorn/website pull request is the docs, its UI one the code');
  assert.deepEqual([tracks.code.prs.map((p) => p.repo), tracks.docs.prs.map((p) => p.repo)], [['longhorn/longhorn-ui'], ['longhorn/website']]);
});

test('Start doc on a Longhorn card asks the gate for the Longhorn skill, then the author on longhorn/website, then makes its workspace', async() => {
  assert.equal(skillsGateNeed('doc', 'longhorn/longhorn').skill, 'my-longhorn-docs');
  assert.equal(skillsGateNeed('doc', 'harvester/harvester').skill, 'my-harvester-docs');
  assert.equal(skillsGateNeed('doc', 'octo/proj').skill, 'my-harvester-docs', 'any other caller is as it was');
  const skills = (...names) => ({ repo: 'octo-org/skills-priv', skills: names.map((name) => ({ name })) });

  assert.match(skillsGateRefusal('doc', { answer: skills('my-harvester-docs'), workRepo: 'longhorn/longhorn' }), /do not include my-longhorn-docs, which Start doc runs/);
  assert.equal(skillsGateRefusal('doc', { answer: skills('my-longhorn-docs'), workRepo: 'longhorn/longhorn' }), '');
  assert.ok(!SKILLS_GATE_ALL.includes('my-longhorn-docs') && !SKILLS_GATE_ALL.includes('my-longhorn-docs-review'), 'a repository without them is still fit for everything else');

  const log = [];
  const { startNextUp } = await pageModule('home/next-up-run.ts', {
    '../row-actions.mjs':   { ACTIONS, needsOf },
    './next-up-press.mjs':  { pressed: () => true, NOT_PRESSED: { ok: false, error: 'not pressed' } },
    '../setup-status':      { requireSetup: async() => log.push('setup') > 0 },
    '../connect':           { requireAuthor: async(repo) => log.push(`author ${ repo }`) > 0 },
    '../reviews':           {
      startIssueDocs:  async(store, i, repo, docsRepo) => log.push(`start ${ repo }#${ i.number } in ${ docsRepo }`) && { workspace: LONGHORN_WS.name },
      startPrReview:   async(store, pr, repo) => log.push(`review ${ repo }`) && { workspace: 'lte-pr-1490' },
      startDiscussion: async(workspace, title, x, origin, prompt) => log.push(`${ workspace }: ${ prompt }`) && { id: 'c1' },
    },
    '../jira-steps.mjs':      { jiraWorkspaceName: (k) => `bug-${ String(k).toLowerCase() }` },
    '../prefs':               { patchPrefs: () => {} },
    '../jira':                { actionForBug: () => '', TRIAGE_ACTIONS: {} },
    '../review-prompt.mjs':   { ANSWER_FEEDBACK_TEMPLATE },
    '../docs-work.mjs':       docsWork,
    '../room-words.mjs':      roomWords,
    './home-data':            { homeStore: () => ({}), homeRepo: () => 'rancher/dashboard', noteWorkspace: () => {} },
    './run-action':           { editedPrompt: () => '' },
    '../action-registry.mjs': { editedTemplate },
    '../actions-store':       { actionsDoc: () => null },
    '../skills-gate':         { skillsGateCheck: async(id, repo) => log.push(`gate ${ id } ${ repo } ${ skillsGateNeed(id, repo)?.skill }`) && '' },
  });

  assert.equal((await startNextUp('doc', longhornCard(), {})).ok, true);
  assert.deepEqual(log, ['setup', 'gate doc longhorn/longhorn my-longhorn-docs', 'author longhorn/website', 'start longhorn/longhorn#14543 in longhorn/website']);

  // The other presses on Longhorn's docs work, from Next up's cards, and the skill the gate asks for each.
  const prCard = { task: 'changes-requested', repo: 'longhorn/website', number: 1490, workspace: 'lte-pr-1490', title: 'Docs' };

  log.length = 0;
  await startNextUp('address-feedback', prCard, {});
  await startNextUp('review-again', { ...prCard, task: 'review-response' }, {});
  await startNextUp('create-pr', {
    task: 'no-pr', repo: 'longhorn/website', number: 0, workspace: LONGHORN_WS.name, title: 'Docs',
  }, {});
  assert.deepEqual(log.filter((l) => l !== 'setup'), [
    'gate address-feedback longhorn/website my-longhorn-docs-review', `lte-pr-1490: ${ docsWorkPressPrompt('address-feedback', { repo: 'longhorn/website', pr: 1490 }) }`,
    'gate review-again longhorn/website my-longhorn-docs-review', `lte-pr-1490: ${ docsWorkPressPrompt('review-new-commits', { repo: 'longhorn/website', pr: 1490 }) }`,
    'gate create-pr longhorn/website my-longhorn-docs', `${ LONGHORN_WS.name }: ${ docsWorkPressPrompt('create-pr', { repo: 'longhorn/website', workspace: LONGHORN_WS }) }`,
  ]);
  for (const id of ['review', 'review-again', 'address-feedback']) {
    assert.equal(skillsGateNeed(id, 'longhorn/website').skill, 'my-longhorn-docs-review', id);
    assert.equal(skillsGateNeed(id, 'harvester/docs').skill, 'my-harvester-docs-review', `${ id }: Harvester's is its own`);
  }
  assert.equal(skillsGateNeed('create-pr', 'longhorn/website').skill, 'my-longhorn-docs');
  assert.equal(skillsGateNeed('create-pr', 'harvester/docs').skill, 'my-harvester-docs');
});

test('a review, its new commits, the feedback and the draft on longhorn/website send the Longhorn skills\' words, and dev-api sends the same', async() => {
  const words = (id, extra = {}) => docsWorkPressPrompt(id, { repo: 'longhorn/website', pr: 1490, ...extra });

  assert.match(words('full-review'), /^Use the my-longhorn-docs-review skill in mode B to review longhorn\/website PR #1490: .*\$CLAUDE_HARNESS_API\/my-work\/pr\/longhorn\/website\/1490\/comments and leave the review for me to submit\.$/);
  assert.match(words('review-new-commits'), /^Use the my-longhorn-docs-review skill in mode B on longhorn\/website PR #1490 again/);
  assert.match(words('address-feedback'), /^Use the my-longhorn-docs-review skill in mode C to address the review feedback on longhorn\/website PR #1490: .*push to my fork, and draft the replies for me to send/);
  assert.equal(words('create-pr', { pr: 0, workspace: LONGHORN_WS }), 'Use the my-longhorn-docs skill to open the docs in this workspace for longhorn/longhorn issue #14543 as a draft pull request on longhorn/website, from its checks before pushing to the Deploy Preview.');
  assert.equal(words('create-pr', { pr: 0, workspace: { name: 'lte-doc-14543', repo: 'longhorn/website' } }), '', 'Harvester\'s name opens nothing here');
  for (const id of ['full-review', 'review-new-commits', 'address-feedback']) {
    assert.doesNotMatch(words(id), /harvester|my-pr-|—/, id);
    assert.equal(actionPrompt(id, prVars('longhorn/website', 1490)).text, words(id), `${ id }: Edit actions' words`);
  }
  assert.equal(actionPrompt('create-pr', { ...prVars('longhorn/website', 0), workspace: LONGHORN_WS.name }).text, words('create-pr', { pr: 0, workspace: LONGHORN_WS }));

  const stubs = {
    failure,
    reviewPrompt:             () => assert.fail('a docs review'),
    reviewAgainPrompt:        () => assert.fail('a docs review'),
    fixPrompt:                () => assert.fail('no fix here'),
    docsWorkCodeRepoOf,
    docsWorkPrompt,
    docsWorkPressPrompt,
    docsWorkSkillFor,
    docMessageCheck,
    promptOverrides:          async() => ({}),
    // Multi-user P2.11: the person the action is for, here nobody's, who has the cluster's documents.
    defaultsOf:               async(kind) => (kind === 'prompts' ? ({}) : {}),
    workspaceOwnerOf:         () => '',
    workspacePersonOf:        async() => null,
    defaultsPerson:           () => null,
    actionsEditedBody:        async() => '',
    ANSWER_FEEDBACK_TEMPLATE,
    expandTemplate:           (t, v) => t.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => v[k] ?? ''),
  };
  const templatePrompt = () => built(stubs, slice('templatePrompt'), 'templatePrompt');
  const docs = { repo: 'longhorn/website', pr: 1490, workspace: 'lte-pr-1490' };

  for (const [template, id] of [['review', 'full-review'], ['review-again', 'review-new-commits'], ['address-feedback', 'address-feedback']]) {
    assert.equal(await templatePrompt()(template, docs), docsWorkPressPrompt(id, docs), template);
  }
  // Its `doc` message: the issue's repository and Longhorn's skill, the default and the person's edit alike.
  assert.equal(await templatePrompt()('doc', { repo: 'longhorn/website', issue: 14543, workspace: LONGHORN_WS.name }), docsWorkPrompt(14543, 'longhorn/longhorn'));
  stubs.actionsEditedBody = async(id) => (id === 'doc-issue' ? DOCS_WORK_PROMPT.replace('Use the', 'Please use the') : '');
  assert.match(await templatePrompt()('doc', { repo: 'longhorn/website', issue: 14543, workspace: LONGHORN_WS.name }), /^Please use the my-longhorn-docs skill to write the docs for longhorn\/longhorn issue #14543 \(https:\/\/github\.com\/longhorn\/longhorn\/issues\/14543\)/);
  assert.match(await templatePrompt()('doc', { repo: 'harvester/docs', issue: 9513, workspace: 'lte-doc-9513' }), /^Please use the my-harvester-docs skill /, 'Harvester\'s edit names Harvester\'s skill');
  await assert.rejects(templatePrompt()('doc', { repo: 'longhorn/longhorn-ui', issue: 14543, workspace: 'lte-issue-14543' }), (e) => e.status === 400 && /docs repository Start doc knows/.test(e.message));
});

test('dev-api makes a Longhorn `doc` message\'s workspace under Longhorn\'s name, and refuses one it cannot write first', async() => {
  const made = [];
  const workspaceRequest = built({
    setupRequest,
    failure,
    docMessageCheck,
    DEFAULT_REPO:       'rancher/dashboard',
    LTE_APP:            'lte',
    LABEL_WORKSPACE:    'workspace',
    INSTANCES:          '/instances',
    wsOnceRead:         () => ({}),
    installations:      async() => ({ items: [] }),
    workspaceDirs:      () => [],
    resolveName:        (n) => `lte-${ n }`,
    setupPlace:         (asked, name) => ({ name, why: 'asked' }),
    workspacePlaces:    () => new Map(),
    wsLocked:           (name, work) => work(),
    wsSetupLoad:        () => {},
    k8s:                () => Promise.reject(Object.assign(new Error('not found'), { status: 404 })),
    wsDeletingNames:    () => new Set(),
    identityOf:         () => ({ kind: 'other', issue: 0, pr: 0 }),
    // A person's page (multi-user P2.4 refuses to make a workspace for nobody).
    secretOwnerOf:      async() => 'local---u-a',
    wsMakeInstallation: async(name) => {
      made.push(name);
      throw new Error('made');
    },
  }, slice('workspaceRequest'), 'workspaceRequest');
  const ask = (repo, issue) => workspaceRequest({
    name: docsWorkName(14543, 'longhorn/website'), repo, role: 'developer', message: {
      title: 'Docs #14543', template: 'doc', from: 'issue-14543-doc', ...(issue ? { issue } : {}),
    },
  }, {});

  await assert.rejects(ask('longhorn/longhorn', 14543), (e) => e.status === 400 && /docs repository Start doc knows/.test(e.message), 'the issue\'s own repository is no docs one');
  await assert.rejects(ask('longhorn/website', 0), (e) => e.status === 400 && /about an issue of longhorn\/longhorn: send "issue"/.test(e.message));
  assert.deepEqual(made, []);
  await assert.rejects(ask('longhorn/website', 14543), /made/);
  assert.deepEqual(made, ['lte-doc-longhorn-14543']);
});

test('a Longhorn docs workspace\'s page: whose docs it writes, its draft press, its Feedback text and button by repository', async() => {
  const { stageAction } = await pageModule('stage-actions.ts', {
    './workspace-rail': { skillsFor: () => [], ACTION_TEMPLATES: {} }, './conversation-pick.mjs': {}, './conversation-id.mjs': {}, './conversations': {}, './workspace-service': {}, './action-applies.mjs': { actionApplies },
  });
  const docs = docsWorkIssueOf(LONGHORN_WS);
  const before = stageAction({ kind: 'fix', agent: 'none' }, 'assess', 0, docs);

  assert.equal(before.detail, 'This workspace writes the docs for longhorn/longhorn issue #14543. Its agent writes them and opens them as a draft pull request.');
  const ready = stageAction({ kind: 'fix', agent: 'none' }, 'code', 0, docs);

  assert.deepEqual([ready.headline, ready.primary], ['The docs are ready for you', { label: 'Open draft pull request', run: 'openPr' }]);
  assert.match(ready.detail, /pushes the branch to your fork/);
  const feedback = (docsPr) => stageAction({ kind: 'fix', agent: 'none', pr: 1490 }, 'feedback', 0, null, docsPr).detail;

  assert.equal(feedback(stageFacts({ status: { pr: 1490 }, repo: 'longhorn/website' }).docsPr), feedback(true), 'longhorn/website is a docs pull request\'s repository');
  assert.match(feedback(true), /drafts the replies for you to send/);
  assert.doesNotMatch(feedback(false), /drafts the replies/);
  // The rail's draft press and its Feedback button send promptOf's and runSkill's words, docsWorkPressPrompt's there.
  assert.match(docsWorkPressPrompt(LEGACY_PROMPT_KEYS.openPr, { repo: 'longhorn/website', workspace: LONGHORN_WS }), /^Use the my-longhorn-docs skill to open the docs/);
  assert.match(docsWorkPressPrompt(railActionId({ skill: 'my-pr-address-feedback' }), { repo: 'longhorn/website', pr: 1490 }), /^Use the my-longhorn-docs-review skill in mode C/);
});

test('a longhorn/website pull request offers no Fix checks anywhere, its red card opens its checks, and the fix refuses it', () => {
  const checks = { total: 3, failing: 1, pending: 0 };

  assert.equal(queueFacts({ repo: 'longhorn/website', number: 1490, checks }).docsPr, true);
  assert.equal(stageFacts({ status: { pr: 1490 }, repo: 'Longhorn/Website' }).docsPr, true);
  assert.equal(viewFacts({ repo: 'longhorn/website' }).docsPr, true);
  assert.equal(viewFacts({ repo: 'longhorn/longhorn-ui' }).docsPr, false, 'its UI\'s checks are code');
  const row = {
    repo: 'longhorn/website', number: 1490, state: 'OPEN', checks, url: 'https://github.com/longhorn/website/pull/1490',
  };

  assert.ok(![rowActions('mine', row).primary, ...rowActions('mine', row).menu].some((a) => a?.id === 'fix-ci'));
  const state = {
    repo: 'longhorn/website', own: true, hosted: true, meta: { state: 'OPEN', ci: checks, url: row.url }, reviewers: [],
  };

  assert.ok(!prMenu(state).some((r) => r.id === 'fix-ci'));
  assert.ok(!actionButton('pr-view', { vars: prVars('longhorn/website', 1490), facts: viewFacts(state) }).items.some((i) => i.id === 'fix-ci'));
  assert.ok(actionApplies('rerun-ci', { open: true, ci: 'failing', docsPr: viewFacts(state).docsPr }), 'Re-run failed checks stays');
  const card = {
    key: 'longhorn/website#1490', subject: 'longhorn/website#1490', task: 'pr-red', repo: 'longhorn/website', number: 1490, url: row.url, title: 'Docs', workspace: '', data: {},
  };

  assert.deepEqual([faceRuleOf(card), nextUpRowActions(card).primary.label], ['pr', 'See the failing checks']);
  assert.deepEqual([faceRuleOf({ ...card, workspace: LONGHORN_WS.name }), nextUpRowActions({ ...card, workspace: LONGHORN_WS.name }).primary.label], ['workspace', 'See the failing checks']);
});

test('a fork named website counts only as a fork of longhorn/website, by its parent or its source', () => {
  const websiteOf = (extra) => ({ full_name: 'octocat/website', ...extra });

  assert.equal(docsWorkForkFound(websiteOf({ fork: false }), 'longhorn/website'), false, 'their own site called website');
  assert.equal(docsWorkForkFound(websiteOf({ fork: true, parent: { full_name: 'gohugoio/website' }, source: { full_name: 'gohugoio/website' } }), 'longhorn/website'), false, 'another project\'s website');
  assert.equal(docsWorkForkFound(websiteOf({ fork: true, parent: { full_name: 'Longhorn/Website' } }), 'longhorn/website'), true);
  assert.equal(docsWorkForkFound(websiteOf({ fork: true, parent: { full_name: 'someone/website' }, source: { full_name: 'longhorn/website' } }), 'longhorn/website'), true, 'a fork of a fork');
  assert.equal(docsWorkForkFound(websiteOf({ fork: true, parent: { full_name: 'harvester/docs' } }), 'longhorn/website'), false, 'Harvester\'s docs are not Longhorn\'s');
});

test('an unrelated website of the person\'s does not hide their fork, which GitHub named website-1', async() => {
  const { docsForkByName } = await import('../docs-fork.mjs');
  const repos = (map) => async(path) => {
    if (!(path in map)) {
      throw Object.assign(new Error('Not Found'), { status: 404 });
    }

    return map[path];
  };
  const own = { full_name: 'octocat/website', fork: false };
  const fork = { full_name: 'octocat/website-1', fork: true, parent: { full_name: 'longhorn/website' } };

  assert.equal(await docsForkByName(repos({ '/repos/octocat/website': own, '/repos/octocat/website-1': fork }), 'octocat', 'longhorn/website'), 'website-1');
  assert.equal(await docsForkByName(repos({ '/repos/octocat/website': own }), 'octocat', 'longhorn/website'), '', 'none: the sheet asks to make it');
  assert.equal(await docsForkByName(repos({ '/repos/octocat/website': { ...fork, full_name: 'octocat/website' } }), 'octocat', 'longhorn/website'), 'website');
  assert.equal(await docsForkByName(repos({ '/repos/octocat/docs': { full_name: 'octocat/docs' }, '/repos/octocat/docs-1': { full_name: 'octocat/docs-1', parent: { full_name: 'harvester/docs' } } }), 'octocat', 'harvester/docs'), 'docs-1');
  assert.equal(await docsForkByName(async() => { throw Object.assign(new Error('rate'), { status: 403 }); }, 'octocat', 'longhorn/website'), null, 'unread is not none');
  assert.equal(await docsForkByName(repos({ '/repos/octocat/dashboard': { full_name: 'octocat/dashboard' } }), 'octocat', 'rancher/dashboard'), 'dashboard', 'any other repository by its name');
  assert.equal(await docsForkByName(repos({ '/repos/octocat/dashboard-1': { full_name: 'octocat/dashboard-1' } }), 'octocat', 'rancher/dashboard'), '', 'and only its name');
});
