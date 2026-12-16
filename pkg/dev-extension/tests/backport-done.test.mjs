// Merged backports leave My Work (backport-done spec v1, 2026-12-09). GitHub links "Fixes #n" only for a pull request into
// the default branch, so the bot's backports into a release branch closed nothing by the link rules: rancher/dashboard#19862
// kept "Start fix" with #19992 merged. The closes rule reads the description's own words too (dev-api my-work-queue.mjs
// myWorkClosingIssues), and a fix workspace knows its issue's state (dev-api's status tick, the issue's `issueState`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  myWorkClosingIssues, myWorkShow, myWorkIssuePrs, MY_WORK_SHOW_VERSION, myWorkShowStale, myWorkIntoRelease, myWorkPortOf, myWorkIssueBoards,
  MY_WORK_RELATED_MAX, MY_WORK_BOARD_READS,
} from '../dev-api/my-work-queue.mjs';
import { issueTracks, openPrsByIssue, linksIssue } from '../link-rules.mjs';
import { otherItems, workspaceItems } from '../next-up.mjs';
import { issueHasMyPr } from '../next-up-filter.mjs';
import { fingerprintOf, wokeBy } from '../snooze-reasons.mjs';
import {
  isFixWorkspace, reviewWork, fixWork, toDerived, displayOf, activityTimes, reconcileRecord,
} from '../stage-derive.mjs';
import { identityOf } from '../workspace-identity.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = fs.readFileSync(path.join(here, '../dev-api/server.mjs'), 'utf8');

/** A top-level function of a source, from its head to the brace that closes it at the start of a line. */
function fnOf(text, head) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } is there`);

  return text.slice(start, text.indexOf('\n}\n', start) + 2);
}

const numbers = (text, repo = 'rancher/dashboard') => myWorkClosingIssues(text, repo).map((i) => i.url.replace('https://github.com/', ''));

// rancher/dashboard#19992's description as GitHub's bodyText has it: the port bot's, the original's Fixes line redacted
// ("Original text redacted by port-pr.yaml"), its last line the backport issue's own. Shortened; the lines kept are
// GitHub's, the original author's login aside.
const BACKPORT_19992 = [
  'This is an automated request to port PR #19987 by @octocat',
  'Original PR body:',
  'Summary',
  'Original text redacted by port-pr.yaml',
  'Export As on selected rows, and from a row\'s menu, wrote the default columns of the resource\'s type instead of the table\'s.',
  'Occurred changes and/or fixed issues',
  '',
  'Export As follows the table\'s columns: the ones turned on or off, their order, labels shown as columns.',
  'Checklist',
  '',
  ' The PR is linked to an issue and the linked issue has a Milestone, or no issue is needed',
  '',
  'Fixes #19862',
].join('\n');

test('a closing keyword in each of GitHub\'s forms, any case, an optional colon; #n is the pull request\'s own repository', () => {
  for (const word of ['close', 'closes', 'closed', 'fix', 'fixes', 'fixed', 'resolve', 'resolves', 'resolved']) {
    assert.deepEqual(numbers(`${ word } #7`), ['rancher/dashboard/issues/7'], word);
    assert.deepEqual(numbers(`${ word.toUpperCase() }: #7`), ['rancher/dashboard/issues/7'], `${ word.toUpperCase() }:`);
  }
  assert.deepEqual(numbers('Fixes #7', 'harvester/harvester-ui-extension'), ['harvester/harvester-ui-extension/issues/7'], 'the repository asked');
  assert.deepEqual(numbers('Resolves harvester/harvester#12118'), ['harvester/harvester/issues/12118'], 'owner/name#n');
  assert.deepEqual(numbers('Closes https://github.com/rancher/rancher/issues/57691'), ['rancher/rancher/issues/57691'], 'the issue\'s link');
  assert.deepEqual(numbers('Fixes #7\nAlso fixes #8, and fixes #7 again'), ['rancher/dashboard/issues/7', 'rancher/dashboard/issues/8'], 'each once, in order');
  assert.deepEqual(numbers('Fixes #7', ''), [], 'no repository, so #n names nothing');
  assert.deepEqual(myWorkClosingIssues('Fixes #7', 'rancher/dashboard'), [{ number: 7, url: 'https://github.com/rancher/dashboard/issues/7' }]);
});

test('a reference without its keyword closes nothing: a mention, a list after one keyword, a word that ends in fix', () => {
  assert.deepEqual(numbers('See #7. Related to #8. Part of #9'), []);
  assert.deepEqual(numbers('Fixes #7, #8'), ['rancher/dashboard/issues/7'], 'GitHub\'s words: each issue its own keyword');
  assert.deepEqual(numbers('This is an automated request to port PR #19987 by @octocat'), [], 'the port bot\'s first line names the master PR');
  assert.deepEqual(numbers('prefixes #7, hotfix #8, unresolved #9'), [], 'inside a word');
  assert.deepEqual(numbers('Fixes#7'), [], 'no space after the keyword');
  assert.deepEqual(numbers('Occurred changes and/or fixed issues\n#7'), [], 'a heading, then a reference on the next line');
  assert.deepEqual(numbers('Fixes\n#7'), [], 'the reference on the keyword\'s own line');
  // rancher/dashboard#14517: "Fixes #https://github.com/rancher/qa-tasks/issues/1796", which GitHub did not link either.
  assert.deepEqual(numbers('Fixes #rancher/qa-tasks#1796'), []);
  assert.deepEqual(numbers('Fixes https://github.com/rancher/dashboard/pull/7'), [], 'a pull request is no issue');
  assert.deepEqual(numbers(''), []);
  assert.deepEqual(numbers(null), []);
});

test('rancher/dashboard#19992\'s description closes #19862, never #19858, the issue of the master PR it ports', () => {
  assert.deepEqual(numbers(BACKPORT_19992), ['rancher/dashboard/issues/19862']);
});

/** An issue's timeline, as MY_WORK_ISSUE_FIELDS' `myWorkRefs` reads it: into master unless `base` says otherwise. */
const ref = (number, login, bodyText, {
  willCloseTarget = false, merged = true, typename = 'User', base = 'master', repo = 'rancher/dashboard', closedAt = merged ? '2026-12-08T10:00:00Z' : '',
} = {}) => ({
  willCloseTarget,
  source: {
    number, url: `https://github.com/${ repo }/pull/${ number }`, state: merged ? 'MERGED' : 'OPEN', merged, closedAt, baseRefName: base, author: { login, __typename: typename }, repository: { nameWithOwner: repo, defaultBranchRef: { name: 'master' } }, bodyText,
  },
});
// #19862's timeline on 2026-12-09: the person's master PR, there only as a mention (a /backport comment), and the bot's
// backport into release-2.16, which GitHub does not link (willCloseTarget false, closedByPullRequestsReferences empty).
const TIMELINE_19862 = [
  ref(19987, 'octocat', 'Summary\nExport As follows the table.\nFixes #19858'),
  ref(19992, 'rancher-ui-project-bot', BACKPORT_19992, { typename: 'Bot', base: 'release-2.16' }),
];
const issueNode = (number, refs) => ({ url: `https://github.com/rancher/dashboard/issues/${ number }`, myWorkRefs: { nodes: refs } });

test('rancher/dashboard#19862: the bot\'s merged backport closes it by its description; the person\'s master PR is a mention', () => {
  const prs = myWorkIssuePrs(issueNode(19862, TIMELINE_19862), 'octocat');

  assert.deepEqual(prs.map((p) => p.closedAt), ['2026-12-08T10:00:00Z', '2026-12-08T10:00:00Z'], 'when each closed, for the snooze');

  assert.deepEqual(prs.map((p) => [p.number, p.closes, p.related, p.mine, p.merged]), [
    [19987, false, false, true, true],
    [19992, true, false, false, true],
  ]);
  assert.equal(linksIssue(prs[0]), false, 'a mention is not its');
  assert.equal(linksIssue(prs[1]), true);
});

test('the same backport is not #19858\'s: on that timeline it closes nothing and, being the bot\'s, is not kept', () => {
  const prs = myWorkIssuePrs(issueNode(19858, [ref(19992, 'rancher-ui-project-bot', BACKPORT_19992, { typename: 'Bot', base: 'release-2.16' })]), 'octocat');

  assert.deepEqual(prs, []);
});

test('a description that names the issue without a keyword does not close it, whoever wrote it', () => {
  const mention = [
    ref(20100, 'teammate', 'Backport of #19862 to release-2.16.\nSee #19862', { base: 'release-2.16' }),
    ref(20101, 'octocat', 'Ports the fix for #19862', { base: 'release-2.16' }),
  ];
  const prs = myWorkIssuePrs(issueNode(19862, mention), 'octocat');

  assert.deepEqual(prs.map((p) => [p.number, p.closes, p.mine]), [[20101, false, true]], 'only the person\'s own is kept, as a mention');
});

/** The queue's row of an assigned issue, as dev-api myWorkQueue makes it from the issue's show. */
const row = (number, show, extra = {}) => ({
  key: `rancher/dashboard#${ number }`, number, repo: 'rancher/dashboard', title: `[backport v2.16.1] Issue ${ number }`, url: `https://github.com/rancher/dashboard/issues/${ number }`, labels: [], closingPrs: show.closingPrs, prs: show.prs, projectStatus: null, ...extra,
});

test('rancher/dashboard#19862 has no card once its backport merged; while the backport is open it is under way; before, Start fix', () => {
  const show = myWorkShow(issueNode(19862, TIMELINE_19862), 'octocat');
  const done = row(19862, show, { projectStatus: { name: 'In Progress', project: 'UI Project Board' } });

  assert.equal(issueTracks(done).code.state, 'done');
  assert.deepEqual(otherItems({ issues: [done], tracksOf: (i) => issueTracks(i) }), []);
  const open = row(19862, myWorkShow(issueNode(19862, [TIMELINE_19862[0], ref(19992, 'rancher-ui-project-bot', BACKPORT_19992, { merged: false, typename: 'Bot', base: 'release-2.16' })]), 'octocat'), { projectStatus: done.projectStatus });

  assert.equal(issueTracks(open).code.state, 'ongoing', 'the backport open');
  assert.deepEqual(otherItems({ issues: [open], tracksOf: (i) => issueTracks(i) }), [], 'its pull request is the work, not Start fix');
  const none = row(19862, myWorkShow(issueNode(19862, [TIMELINE_19862[0]]), 'octocat'), { projectStatus: done.projectStatus });

  assert.deepEqual(otherItems({ issues: [none], tracksOf: (i) => issueTracks(i) }).map((c) => c.task), ['issue-in-progress'], 'no backport yet: its card');
  assert.equal(issueHasMyPr(done), false, 'the bot\'s is not the person\'s pull request');
});

/** A pull request as the poll reads it whole: into release-2.16 unless `baseRefName` says otherwise. */
const prNode = (extra = {}) => ({
  __typename: 'PullRequest', author: { login: 'octocat' }, baseRefName: 'release-2.16', repository: { nameWithOwner: 'rancher/dashboard', defaultBranchRef: { name: 'master' } }, closingIssuesReferences: { nodes: [] }, bodyText: '', ...extra,
});

test('the person\'s own PR into a release branch names its issue from its description; GitHub\'s link wins; nobody else\'s', () => {
  const own = myWorkShow(prNode({ bodyText: 'Port of the fix.\nFixes #19862' }), 'octocat');

  assert.deepEqual(own.issue, {
    number: 19862, url: 'https://github.com/rancher/dashboard/issues/19862', described: true, milestone: '', milestoneUrl: '', milestoneDue: '',
  });
  assert.deepEqual([...openPrsByIssue([{ ...own, repo: 'rancher/dashboard', number: 20200, url: 'u' }]).keys()], ['rancher/dashboard#19862'], 'its card is the issue\'s work');
  const linked = myWorkShow(prNode({
    bodyText: 'Fixes #19862', closingIssuesReferences: { nodes: [{ number: 19858, url: 'https://github.com/rancher/dashboard/issues/19858', milestone: { title: 'v2.17.0' } }] },
  }), 'octocat');

  assert.equal(linked.issue.number, 19858, 'GitHub linked one: that one');
  assert.equal(linked.issue.milestone, 'v2.17.0');
  assert.equal(myWorkShow(prNode({ author: { login: 'teammate' }, bodyText: 'Fixes #19862' }), 'octocat').issue, null, 'a teammate\'s');
  assert.equal(myWorkShow(prNode({ bodyText: 'Fixes #19862' }), '').issue, null, 'nobody asked as');
  assert.equal(myWorkShow(prNode({ bodyText: 'See #19862' }), 'octocat').issue, null, 'a mention');
  assert.equal(myWorkShow(prNode({ bodyText: 'Fixes #19862\nFixes #19861' }), 'octocat').issue.number, 19862, 'the first it closes, as GitHub\'s first link would be');
});

test('shows built before are read again, so held issues have their backports linked', () => {
  assert.ok(MY_WORK_SHOW_VERSION >= 24);
  assert.equal(myWorkShowStale({ show: { v: 23 } }), true, 'linked by any description before the base branch and port rules');
});

// ── A fix workspace's issue state, from the status tick's read of its issue (dev-api server.mjs) ──

test('the status tick asks a fix workspace\'s issue for its state with the read it already makes, and keeps the last one', async() => {
  const query = /const LINKED_PR_QUERY = `([\s\S]*?)`;/.exec(server)?.[1] || '';

  assert.match(query, /issue\(number: \$number\) \{\s+title state\s/);
  const answers = [];
  const linkedPullRequestOf = new Function('graphqlPartial', 'LINKED_PR_QUERY', `${ fnOf(server, 'async function linkedPullRequestOf(') }\nreturn linkedPullRequestOf;`)(
    async() => answers.shift(), query,
  );

  answers.push({ data: { repository: { issue: { title: 'T', state: 'CLOSED', timelineItems: { nodes: [] } } } } });
  assert.deepEqual(await linkedPullRequestOf('rancher/dashboard', 20010), { pr: 0, title: 'T', state: 'closed' });
  answers.push({ data: null });
  assert.deepEqual(await linkedPullRequestOf('rancher/dashboard', 20010), { pr: 0, title: '', state: '' });

  const linked = [];
  const readWorkspaceGithub = new Function('identityOf', 'linkedPullRequestOf', 'branchPullRequestOf', 'STATUS_GITHUB_EVERY_MS', 'stageInputs', 'prDetail', 'workspaceMadeFor', `${ fnOf(server, 'async function readWorkspaceGithub(') }\nreturn readWorkspaceGithub;`)(
    identityOf, async() => linked.shift(), async() => 0, 60_000, (d) => d, async() => null, (name, title) => (title === 'Unknown' ? null : name === 'lte-issue-20010' && title === 'T'),
  );
  const i = {};
  const w = { name: 'lte-issue-20010', repo: 'rancher/dashboard' };

  linked.push({ pr: 0, title: 'T', state: 'open' });
  await readWorkspaceGithub(w, i);
  assert.equal(i.issueState, 'open');
  linked.push({ pr: 0, title: 'T', state: 'closed' });
  i.linkAt = 0;
  await readWorkspaceGithub(w, i);
  assert.equal(i.issueState, 'closed');
  linked.push({ pr: 0, title: '', state: '' });
  i.linkAt = 0;
  await readWorkspaceGithub(w, i);
  assert.equal(i.issueState, 'closed', 'a read that answered nothing keeps what was read');
  linked.push({ pr: 0, title: 'Another issue of that number', state: 'closed' });
  i.linkAt = 0;
  await readWorkspaceGithub(w, i);
  assert.equal(i.issueState, '', 'not the issue it was made for: its state is not taken');
  linked.push({ pr: 0, title: 'T', state: 'closed' });
  i.linkAt = 0;
  await readWorkspaceGithub(w, i);
  linked.push({ pr: 0, title: 'Unknown', state: 'open' });
  i.linkAt = 0;
  await readWorkspaceGithub(w, i);
  assert.equal(i.issueState, 'closed', 'whose it is cannot be told (the informer\'s namespaces not vouched for): the last state, not cleared');
});

test('a fix workspace is the issue\'s when it carries that issue\'s title, as Start fix names it; else its state is not known', () => {
  let namespaces = [
    { metadata: { labels: { 'dev.rancher.io/workspace': 'lte-issue-20010' }, annotations: { 'dev.rancher.io/title': '[backport v2.16.1] Some cluster badges are incorrectly shown as subtle' } } },
    { metadata: { labels: { 'dev.rancher.io/workspace': 'lte-issue-7' }, annotations: { 'dev.rancher.io/title': 'A long title '.repeat(12).slice(0, 120).replace(/\s+/g, ' ').trim() } } },
    { metadata: { labels: { 'dev.rancher.io/workspace': 'lte-issue-8' }, annotations: {} } },
  ];
  const workspaceMadeFor = new Function('kubeList', 'LABEL_WORKSPACE', 'TITLE_ANNOTATION', `${ fnOf(server, 'function workspaceMadeFor(') }\nreturn workspaceMadeFor;`)(
    (kind) => (kind === 'wsNamespaces' && namespaces ? { items: namespaces } : null), 'dev.rancher.io/workspace', 'dev.rancher.io/title',
  );

  assert.equal(workspaceMadeFor('lte-issue-20010', '[backport v2.16.1] Some cluster badges are incorrectly shown as subtle'), true);
  assert.equal(workspaceMadeFor('lte-issue-20010', '[backport v2.16.1]  Some cluster badges are incorrectly shown as subtle '), true, 'its spaces as the title was kept');
  assert.equal(workspaceMadeFor('lte-issue-7', 'A long title '.repeat(12)), true, 'past 120 characters, the part kept');
  assert.equal(workspaceMadeFor('lte-issue-20010', 'Bump terser'), false, 'a pull request\'s title: another repository\'s issue, maybe');
  assert.equal(workspaceMadeFor('lte-issue-8', 'Anything'), false, 'no title kept');
  assert.equal(workspaceMadeFor('lte-issue-8', ''), false);
  assert.equal(workspaceMadeFor('lte-issue-9', 'Anything'), false, 'no namespace');
  namespaces = null;
  assert.equal(workspaceMadeFor('lte-issue-20010', '[backport v2.16.1] Some cluster badges are incorrectly shown as subtle'), null, 'the informer cannot vouch for its copy: not known, not "no"');
  namespaces = [];
  assert.equal(workspaceMadeFor('lte-issue-20010', '[backport v2.16.1] Some cluster badges are incorrectly shown as subtle'), false, 'a list it vouches for, without it');
});

/** dev-api's deriveWorkspaceStatus, with the real stage derivation and identity under it. */
const workspaceWork = new Function('identityOf', 'reviewWork', 'fixWork', 'toDerived', `${ fnOf(server, 'function workspaceWork(') }\nreturn workspaceWork;`)(identityOf, reviewWork, fixWork, toDerived);
const deriveWorkspaceStatus = new Function(
  'identityOf', 'deriveBugStatus', 'isFixWorkspace', 'workspaceWork', 'reconcileRecord', 'DEFAULT_REPO', 'displayOf', 'activityTimes',
  `${ fnOf(server, 'function deriveWorkspaceStatus(') }\nreturn deriveWorkspaceStatus;`,
)(identityOf, () => null, isFixWorkspace, workspaceWork, reconcileRecord, 'rancher/dashboard', displayOf, activityTimes);

test('a fix workspace\'s status says its issue\'s state; a review workspace\'s has none', () => {
  const now = '2026-12-09T10:00:00.000Z';
  const fix = deriveWorkspaceStatus({ name: 'lte-issue-20010', repo: 'rancher/dashboard' }, { issueState: 'closed', issueTitle: 'T' }, 'finished', {}, now).status;

  assert.equal(fix.kind, 'fix');
  assert.equal(fix.issueState, 'closed');
  assert.equal(deriveWorkspaceStatus({ name: 'lte-issue-20010', repo: 'rancher/dashboard' }, {}, 'finished', {}, now).status.issueState, '', 'not read yet');
  const review = deriveWorkspaceStatus({ name: 'lte-pr-20011', repo: 'rancher/dashboard' }, { detail: { meta: { title: 'T' } }, issueState: 'closed' }, 'none', {}, now)?.status;

  assert.ok(review && !('issueState' in review), 'a review workspace is for no issue');
});

test('the page takes the issue\'s state with the rest of dev-api\'s status, so a closed issue\'s workspace has no card', async() => {
  // workspace-status.ts's fromServer, run as the page runs it: the one place the page picks dev-api's fields.
  const page = fs.readFileSync(path.join(here, '../workspace-status.ts'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backport-done-'));
  const file = path.join(dir, 'from-server.ts');
  let fromServer;

  fs.writeFileSync(file, ['type Json = any; type WorkspaceStatus = any; type AgentState = string;', fnOf(page, 'function fromServer('), 'export { fromServer };'].join('\n'));
  try {
    ({ fromServer } = await import(pathToFileURL(file).href));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const workspaces = [{ name: 'lte-issue-20010', repo: 'rancher/dashboard' }];
  const tasks = (issueState) => {
    const { status } = deriveWorkspaceStatus(workspaces[0], { issueState, issueTitle: 'T', coded: true }, 'finished', {}, '2026-12-09T10:00:00.000Z');

    return workspaceItems({ workspaces, statuses: { 'lte-issue-20010': fromServer(status) }, issueDone: () => false }).map((i) => i.task);
  };

  assert.equal(fromServer({ issueState: 'closed' }).issueState, 'closed');
  assert.equal(fromServer({}).issueState, '', 'not read yet');
  assert.deepEqual(tasks('closed'), []);
  assert.deepEqual(tasks('open'), ['no-pr']);
});

// ── Review round 1 (2026-12-09): the base branch, the ported original, Related Issue first, every board, the snooze ──

const issueAt = (url, refs) => ({ url, myWorkRefs: { nodes: refs } });
const closes = (node) => myWorkIssuePrs(node, 'octocat').map((p) => [p.number, p.closes]);

test('a description links its issue only for a pull request into a branch other than its repository\'s default', () => {
  const at = (base, extra = {}) => ref(19992, 'rancher-ui-project-bot', BACKPORT_19992, { typename: 'Bot', base, ...extra });
  const unknown = (source) => ({ ...at('release-2.16'), source: { ...at('release-2.16').source, ...source } });

  assert.deepEqual(closes(issueNode(19862, [at('release-2.16')])), [[19992, true]]);
  assert.deepEqual(closes(issueNode(19862, [at('master')])), [], 'into the default branch GitHub left it unlinked on purpose');
  assert.deepEqual(closes(issueNode(19862, [unknown({ baseRefName: '' })])), [], 'its base not read');
  assert.deepEqual(closes(issueNode(19862, [unknown({ repository: { nameWithOwner: 'rancher/dashboard' } })])), [], 'its default branch not read');
  assert.equal(myWorkIntoRelease({ baseRefName: 'v1.9', repository: { defaultBranchRef: { name: 'master' } } }), true);
  assert.equal(myWorkIntoRelease({ baseRefName: 'main', repository: { defaultBranchRef: { name: 'main' } } }), false);
  // The person's own pull request too.
  assert.equal(myWorkShow(prNode({ baseRefName: 'master', bodyText: 'Fixes #19862' }), 'octocat').issue, null, 'into the default branch');
  assert.equal(myWorkShow(prNode({ baseRefName: '', bodyText: 'Fixes #19862' }), 'octocat').issue, null, 'its base not read');
  assert.equal(myWorkShow(prNode({ repository: { nameWithOwner: 'rancher/dashboard' }, bodyText: 'Fixes #19862' }), 'octocat').issue, null, 'its default branch not read');
});

test('#n in a timeline PR\'s description is its own repository\'s issue, never the timeline issue\'s repository\'s', () => {
  const url = 'https://github.com/harvester/harvester/issues/11668';
  const from = (repo) => ref(1263, 'octocat', 'Fixes #11668', { repo, base: 'release-1.9' });

  assert.deepEqual(closes(issueAt(url, [from('harvester/harvester')])), [[1263, true]]);
  assert.deepEqual(closes(issueAt(url, [from('harvester/harvester-ui-extension')])), [[1263, false]], 'harvester-ui-extension#11668 is another issue');
});

test('a port\'s copy of the original\'s closing line does not link the original\'s issue; its own line does', () => {
  // rancher/dashboard#15104, the bot's port of #14858, repeats "Fixes #14857" (bodyText shows a link as #n too).
  const original = ref(14858, 'teammate', 'Fixes https://github.com/rancher/dashboard/issues/14857');
  const port = (body) => ref(15104, 'github-actions', `This is an automated request to port PR #14858 by @teammate\n${ body }`, { typename: 'Bot', base: 'release-2.11' });

  assert.deepEqual(closes(issueNode(14857, [original, port('Fixes #14857')])), [], 'neither is kept: the original\'s line, and a teammate\'s master PR GitHub links (closingPrs)');
  assert.deepEqual(closes(issueNode(14857, [original, port('Fixes https://github.com/rancher/dashboard/issues/14857')])), [], 'the link form port-pr.yaml leaves');
  assert.deepEqual(closes(issueNode(14857, [port('Fixes #14857')])), [[15104, true]], 'the original not on the timeline read: the port\'s words stand');
  // rancher/dashboard#14059, the port of #14046: "Fixes #14055" is its own backport issue, "Fixes #14043" the original's.
  const own = ref(14059, 'github-actions', 'Fixes #14055\nThis is an automated request to port PR #14046 by @teammate\nFixes #14043', { typename: 'Bot', base: 'release-2.11' });
  const was = (willCloseTarget) => ref(14046, 'teammate', 'Fixes #14043', { willCloseTarget });

  assert.deepEqual(closes(issueNode(14055, [was(false), own])), [[14059, true]], 'its own backport issue');
  assert.deepEqual(closes(issueNode(14043, [was(true), own])), [[14046, true]], 'the original\'s issue is the original\'s');
  // harvester/harvester#11817, Mergify's backport of #11669, copies "Fixes #11668" whole.
  const url = 'https://github.com/harvester/harvester/issues/11668';
  const mergify = ref(11817, 'mergify', 'Fixes #11668\nThis is an automatic backport of pull request #11669 done by [Mergify](https://mergify.com).', { typename: 'Bot', base: 'v1.9', repo: 'harvester/harvester' });
  const harvester = ref(11669, 'teammate', 'Fixes #11668', { repo: 'harvester/harvester' });

  assert.deepEqual(closes(issueAt(url, [harvester, mergify])), []);
  // An original linked from the issue's Development box, its description naming nothing: the port's copy is still its.
  const connected = { subject: { ...ref(14858, 'teammate', 'Summary only').source } };

  assert.deepEqual(closes(issueNode(14857, [connected, port('Fixes #14857')])), [[14858, true]]);
  // An original that does not close this issue leaves the port's line standing: rancher/dashboard#19992 on #19862.
  assert.deepEqual(closes(issueNode(19862, TIMELINE_19862)), [[19987, false], [19992, true]]);
  assert.deepEqual(myWorkPortOf('This is an automated request to port PR rancher/rancher#5 by @a\nport PR #6', 'rancher/dashboard'), ['rancher/rancher#5', 'rancher/dashboard#6']);
  assert.deepEqual(myWorkPortOf('Ports #6 to release-2.16\nA report of pull request #7', 'rancher/dashboard'), [], 'only the bots\' own words');
});

test('the person\'s own PR: a Related Issue names its issue before its description does; GitHub\'s link before both', () => {
  const body = 'Problem:\nThe pools.\nRelated Issue:\nhttps://github.com/rancher/dashboard/issues/19861\nTest plan:\nFixes #19862';
  const show = myWorkShow(prNode({ bodyText: body }), 'octocat');

  assert.equal(show.issue, null);
  assert.equal(show.relatedIssue.number, 19861);
  assert.deepEqual([...openPrsByIssue([{ ...show, repo: 'rancher/dashboard', number: 20200, url: 'u' }]).keys()], ['rancher/dashboard#19861']);
  const linked = myWorkShow(prNode({ bodyText: body, closingIssuesReferences: { nodes: [{ number: 19858, url: 'https://github.com/rancher/dashboard/issues/19858' }] } }), 'octocat');

  assert.deepEqual([...openPrsByIssue([{ ...linked, repo: 'rancher/dashboard', number: 20200, url: 'u' }]).keys()], ['rancher/dashboard#19858']);
});

test('every pull request\'s issue gets its board, past 40: GitHub\'s and Related Issue\'s first, a description\'s after', async() => {
  const url = (n) => `https://github.com/rancher/dashboard/issues/${ n }`;
  const items = {};
  const ids = [];
  const add = (id, show) => {
    items[id] = { show };
    ids.push(id);
  };

  // The person's fork PRs come first in the poll's order, their issues named only by their descriptions.
  for (let n = 0; n < 41; n++) {
    add(`fork${ n }`, { issue: { number: 400 + n, url: url(400 + n), described: true }, relatedIssue: null });
  }
  for (let n = 0; n < 45; n++) {
    add(`up${ n }`, { issue: { number: 1000 + n, url: url(1000 + n) }, relatedIssue: n < 2 ? { number: 2000 + n, url: url(2000 + n) } : null });
  }
  const queries = [];
  const read = async(q) => {
    const asked = [...q.matchAll(/b(\d+): resource\(url: "([^"]+)"\)/g)].map((m) => [m[1], m[2]]);

    queries.push(asked.map(([, u]) => Number(u.split('/').pop())));

    return { data: Object.fromEntries(asked.map(([i, u]) => [`b${ i }`, { labels: { nodes: [{ name: `l${ u.split('/').pop() }` }] }, projectItems: { nodes: [{ project: { title: 'UI Project Board' }, fieldValueByName: { name: 'To Test' } }] } }])) };
  };

  await myWorkIssueBoards(items, ids, read);
  assert.deepEqual(queries.map((q) => q.length), [MY_WORK_RELATED_MAX, MY_WORK_RELATED_MAX, 8]);
  assert.ok(queries[0].every((n) => n >= 1000), 'the first query is the linked issues\'');
  assert.ok(queries[1].slice(0, 7).every((n) => n >= 1000) && queries[1].slice(7).every((n) => n < 1000), 'then the descriptions\'');
  assert.ok(ids.every((id) => items[id].show.issue.board?.name === 'To Test'), 'every issue has its board');
  assert.equal(items.up0.show.relatedIssue.board.name, 'To Test');
  assert.deepEqual(items.fork3.show.issue.labels, ['l403']);

  // At most MY_WORK_BOARD_READS queries: past them, the descriptions' issues go without, never a link's.
  const many = {};
  const manyIds = [];

  for (let n = 0; n < 200; n++) {
    many[`p${ n }`] = { show: { issue: { number: 5000 + n, url: url(5000 + n), described: n < 60 }, relatedIssue: null } };
    manyIds.push(`p${ n }`);
  }
  queries.length = 0;
  await myWorkIssueBoards(many, manyIds, read);
  assert.equal(queries.length, MY_WORK_BOARD_READS);
  assert.deepEqual(manyIds.filter((id) => !many[id].show.issue.board).map((id) => many[id].show.issue.number), Array.from({ length: 40 }, (_, n) => 5020 + n));

  // A query that fails leaves its issues as they were; the others still land.
  const failing = {};

  for (let n = 0; n < 50; n++) {
    failing[`f${ n }`] = { show: { issue: { number: 6000 + n, url: url(6000 + n) }, relatedIssue: null } };
  }
  let asked = 0;

  await myWorkIssueBoards(failing, Object.keys(failing), async(q) => {
    if (asked++ === 0) {
      throw new Error('cut off');
    }

    return read(q);
  });
  assert.equal(Object.values(failing).filter((i) => i.show.issue.board).length, 10);
});

test('a snoozed issue does not wake for a pull request first linked already closed or merged before the snooze', () => {
  const at = '2026-12-05T10:00:00Z';
  const issueRow = (prs) => ({ key: 'rancher/dashboard#7897', number: 7897, repo: 'rancher/dashboard', prs, closingPrs: [] });
  const pr = (number, state, closedAt) => ({
    repo: 'rancher/dashboard', number, state, merged: state === 'MERGED', closedAt, closes: true,
  });
  const item = (prs) => ({ data: { issue: issueRow(prs) } });
  const mark = (prs) => ({ reason: 'waiting', at, was: fingerprintOf(item(prs)) });
  const before = mark([]);

  assert.deepEqual(wokeBy(item([pr(8329, 'CLOSED', '2023-03-01T10:00:00Z')]), before), [], '#8329, closed in 2023, linked for the first time now');
  assert.deepEqual(wokeBy(item([pr(19989, 'MERGED', '2026-12-04T10:00:00Z')]), before), [], 'merged the day before the snooze');
  assert.deepEqual(wokeBy(item([pr(19989, 'MERGED', '2026-12-06T10:00:00Z')]), before).map((w) => w.text), ['dashboard#19989 was merged'], 'merged while it slept');
  assert.deepEqual(wokeBy(item([pr(19989, 'MERGED', '')]), before).map((w) => w.text), ['dashboard#19989 was merged'], 'when it closed is not known: news, as before');
  assert.deepEqual(wokeBy(item([pr(20200, 'OPEN', '')]), before).map((w) => w.text), ['dashboard#20200 was opened']);
  assert.deepEqual(wokeBy(item([pr(20200, 'OPEN', '2023-03-01T10:00:00Z')]), before).map((w) => w.text), ['dashboard#20200 was opened'], 'open now, whenever it closed before');
  assert.deepEqual(wokeBy(item([pr(20200, 'MERGED', '2026-12-04T10:00:00Z')]), mark([pr(20200, 'OPEN', '')])).map((w) => w.text), ['dashboard#20200 was merged'], 'one it knew open: its merge is news');
  assert.deepEqual(wokeBy({ data: { issue: { ...issueRow([]), closingPrs: [pr(8329, 'CLOSED', '2023-03-01T10:00:00Z')] } } }, before), [], 'GitHub\'s own link, the same');
});
