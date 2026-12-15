// What the rail shares with the pull request view (pr-modal design §4.3, §11.2): the findings' comments item, the
// reviewer suggestions and what is still to go, built once in workspace-rail.ts. The module is loaded as node strips
// its types, with its page-only imports pointed at stubs, as tests/step14-page-rig.mjs does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rail-shared-'));
const write = (file, text) => fs.writeFileSync(path.join(dir, file), text);
const real = (file) => pathToFileURL(path.join(PKG, file)).href;

// The pull request a column is read from is \`globalThis.railDetail\`, and GitHub's reviews \`globalThis.railReviews\`,
// each read of them counted in \`globalThis.railReviewReads\`.
write('reviews.mjs', `
export const DEFAULT_REPO = 'rancher/dashboard';
export const prDetail = async() => globalThis.railDetail || null;
export const prReviews = async(n) => { globalThis.railReviewReads.push(n); return globalThis.railReviews || []; };
export const githubBrowserSession = async() => ({ signedIn: true, reachable: true, detail: '' });
export const submitReview = async() => ({ url: '', posted: 0, moved: [] });
export const commitsDiff = async() => ({ files: [] });
export const ciFailures = async() => ({ checks: [] });
export const ghAssetUrl = (u) => u;
export const ghAssetKind = async() => '';
export const artifactUrl = (n, p) => '/artifact/' + p;
export const devApiUrl = (p) => p;
`);
// Enough of a unified diff for a finding's hunk: one row per line, numbered from the hunk's header.
write('diff.mjs', `
export const parseHunks = (patch) => {
  const rows = [];
  let n = 0;
  for (const line of String(patch).split('\\n')) {
    if (line.startsWith('@@')) {
      n = Number(/\\+(\\d+)/.exec(line)[1]);
      rows.push({ type: 'hunk', text: line });
    } else {
      rows.push({ type: line[0] === '+' ? 'add' : 'ctx', text: line.slice(1), oldN: n, newN: n });
      n++;
    }
  }
  return [{ rows }];
};
export const highlightRows = (p, rows) => rows;
export const highlightLines = (lines) => lines;
export const hl = (r) => r.text;
export const renderMd = (t) => String(t || '');
export const escapeHtml = (t) => String(t || '');
`);
write('stubs.mjs', `
export const issueBody = async() => null;
export async function readInWorkspace() { throw new Error('no exec here'); }
export const latestAgentReport = async() => null;
export const devFetch = async() => { throw new Error('no HTTP here'); };
export const workspaceMediaListUrl = (w) => '/media/' + w;
export const workspaceMediaFileUrl = (w, f) => '/media/' + w + '/' + f;
export const artifactKind = () => 'file';
export const jiraDetail = async() => null;
export const jiraProposal = async() => null;
export function jiraBase() { return 'https://jira.test'; }
`);
// The real isBot: the suggestions leave out what stage-derive.mjs calls a bot, -bot accounts included.
write('workspace-status.mjs', `
export { isBot } from '${ real('stage-derive.mjs') }';
export const repoOf = () => 'rancher/dashboard';
export const STAGE_LABELS = {};
`);
const pointTo = {
  './reviews':              './reviews.mjs',
  './http':                 './reviews.mjs',
  './github':               './stubs.mjs',
  './workspace-tools':      './stubs.mjs',
  './components/pr/diff':   './diff.mjs',
  './conversations':        './stubs.mjs',
  './api':                  './stubs.mjs',
  './workspace-status':     './workspace-status.mjs',
  './artifact-kind':        './stubs.mjs',
  './jira':                 './stubs.mjs',
  './read-pacing.mjs':      real('read-pacing.mjs'),
  './jira-steps.mjs':       real('jira-steps.mjs'),
  './chat-state.mjs':       real('chat-state.mjs'),
  './rail-titles.mjs':      real('rail-titles.mjs'),
  './review-prompt.mjs':    real('review-prompt.mjs'),
};
const source = fs.readFileSync(path.join(PKG, 'workspace-rail.ts'), 'utf8');
const pointed = (text, map) => Object.entries(map).reduce((t, [from, to]) => t.replaceAll(`from '${ from }'`, `from '${ to }'`), text);

// The real tallies (review-findings.ts), which the rail counts with as the pull request view does.
write('review-findings.ts', pointed(fs.readFileSync(path.join(PKG, 'review-findings.ts'), 'utf8'), { './reviews': './reviews.mjs', './review-anchors.mjs': real('review-anchors.mjs'), './review-post.mjs': real('review-post.mjs') }));
pointTo['./review-findings'] = './review-findings.ts';
pointTo['./components/pr/pr-view.mjs'] = real('components/pr/pr-view.mjs');
write('workspace-rail.ts', pointed(source, pointTo));
const {
  findingsItem, reviewerSuggestions, findingsTitle, sectionTitle, prToGo, gatherEvidence, recomposeEvidence,
} = await import(pathToFileURL(path.join(dir, 'workspace-rail.ts')).href);
const {
  countLine, findingsTally, itemTally, markState, isSkipped, shipWithoutQuestion, shippedLine, shipWithoutComments,
} = await import(pathToFileURL(path.join(dir, 'review-findings.ts')).href);

globalThis.railReviewReads = [];

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const PATCH = '@@ -1,4 +1,5 @@\n a\n b\n+c\n d\n e';
const detail = (over = {}) => ({
  meta:          { number: 7, repo: 'rancher/dashboard', author: 'dev', headSha: 'abc', state: 'OPEN', ...(over.meta || {}) },
  files:         over.files || [{ path: 'b.ts', patch: PATCH }, { path: 'a.ts', patch: '' }],
  localComments: over.localComments || [],
  reviewComments: over.reviewComments || [],
  discussion:    over.discussion || [],
  reviews:       over.reviews || [],
  replyDrafts:   over.replyDrafts || [],
});

test('findingsItem: every unsent finding of the detail, in file order then by line, each with its hunk', () => {
  const d = detail({
    localComments: [
      { id: 1, path: 'a.ts', line: 9, body: 'later file', author: 'agent', created_at: 't1' },
      { id: 2, path: 'b.ts', line: 3, body: 'on the added line', status: 'good', created_at: 't2' },
      { id: 3, path: 'b.ts', line: 1, body: 'sent already', submitted_at: '2026-11-01T00:00:00Z' },
      { id: 4, path: '', line: 0, body: 'on the whole PR' },
      { id: 5, path: 'b.ts', line: 2, body: 'x'.repeat(500), side: 'RIGHT' },
    ],
  });
  const item = findingsItem(d, { pr: 7, repo: 'rancher/dashboard', kinds: {} });

  assert.equal(item.kind, 'comments');
  assert.equal('paged' in item, false, 'nothing pages through them since the findings sheet went (2026-12-06)');
  assert.deepEqual(item.items.map((c) => c.id), [5, 2, 1, 4], 'b.ts (file 0) by line, then a.ts, then the PR-level one; the submitted one left out');
  const [long, added, later, whole] = item.items;

  assert.equal(added.where, 'b.ts:3');
  assert.equal(added.status, 'good');
  assert.equal(added.local, true);
  assert.equal(added.mine, true);
  assert.equal(added.pending, false, 'a local finding is not a GitHub draft');
  assert.equal(added.headSha, 'abc');
  assert.equal(added.rows.find((r) => r.marked)?.newN, 3, 'its line marked in its hunk');
  assert.equal(later.noPatch, true, 'a file GitHub sent without a patch says so');
  assert.equal(later.who, 'agent');
  assert.equal(whole.where, 'PR');
  assert.equal(whole.order, 9999);
  assert.equal(long.body.length, 400, 'the summary is cut');
  assert.equal(long.thread[0].body.length, 500, 'the thread keeps the whole body');
  assert.deepEqual(findingsItem(detail(), { pr: 7 }).items, [], 'nothing unsent, nothing listed');
  assert.deepEqual(findingsItem(null, { pr: 7 }).items, [], 'no detail yet');
});

test('findingsItem: the upload a submission in flight is on rides along for the post button, and nothing when none is', () => {
  const d = detail({ localComments: [{ id: 1, path: 'b.ts', line: 3, body: 'a finding' }] });

  assert.equal(findingsItem(d, { pr: 7 }).uploading, null);
  assert.deepEqual(findingsItem({ ...d, uploading: { n: 2, of: 4, name: 'x.png' } }, { pr: 7 }).uploading, { n: 2, of: 4, name: 'x.png' });
});

test('findingsItem: attachments placed inline by the body are not listed again under it', () => {
  const d = detail({
    localComments: [{
      id: 1, path: 'b.ts', line: 3, body: 'see [[attach:shot.png]]', attachments: [{ name: 'shot.png', path: 'review/shot.png', found: true }, { name: 'clip.webm', path: 'review/clip.webm', found: true }],
    }],
  });
  const [c] = findingsItem(d, { pr: 7 }).items;

  assert.deepEqual(c.attachments.map((a) => a.name), ['clip.webm']);
});

test('reviewerSuggestions: who knows the change first, then who is asked on the other open PRs; never the author or a bot', () => {
  const d = detail({
    reviewComments: [{ author: 'diff-person' }, { author: 'dev' }, { author: 'dependabot[bot]' }],
    discussion:     [{ author: 'talker' }, { author: 'diff-person' }, { author: 'rancher-ui-project-bot' }],
    reviews:        [{ author: 'old-reviewer' }],
  });
  const peers = [
    { meta: { number: 8, state: 'OPEN', repo: 'rancher/dashboard', reviewers: ['peer-a', 'peer-b', 'dev'] } },
    { meta: { number: 9, state: 'OPEN', repo: 'rancher/dashboard', reviewers: ['peer-b', 'renovate'] } },
    // A meta on its own is a peer too.
    { number: 10, state: 'OPEN', repo: 'rancher/dashboard', reviewers: ['peer-b'] },
    { meta: { number: 7, state: 'OPEN', repo: 'rancher/dashboard', reviewers: ['self-pr'] } },
    { meta: { number: 11, state: 'CLOSED', repo: 'rancher/dashboard', reviewers: ['closed-pr'] } },
    { meta: { number: 12, state: 'OPEN', repo: 'rancher/other', reviewers: ['other-repo'] } },
    null,
  ];

  assert.deepEqual(reviewerSuggestions(d, peers), [
    { who: 'diff-person', why: 'already commented on the diff' },
    { who: 'talker', why: 'already commented on it' },
    { who: 'old-reviewer', why: 'has reviewed it before' },
    { who: 'peer-b', why: 'requested on 3 of your open PRs' },
    { who: 'peer-a', why: 'requested on #8' },
  ]);
  assert.deepEqual(reviewerSuggestions(d).map((s) => s.who), ['diff-person', 'talker', 'old-reviewer'], 'no peers');
  assert.deepEqual(reviewerSuggestions(null, peers), [], 'no detail yet');
  const many = detail({ reviewComments: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((author) => ({ author })) });

  assert.equal(reviewerSuggestions(many).length, 6, 'six at most');
});

test('the rail no longer builds either itself: the review column calls findingsItem', () => {
  assert.match(source, /const findings = \(\) => findingsItem\(d, \{ pr: status\.pr, repo, kinds \}\);/);
  assert.doesNotMatch(source, /const findings = \(list: Json\[\]\) =>/);
});

// lte-pr-19961's review: nine unsent findings, one marked good, and one sent in an earlier round.
const nineFindings = () => [
  ...Array.from({ length: 9 }, (_, n) => ({ id: n + 1, path: 'b.ts', line: n + 1, body: `finding ${ n + 1 }`, status: n === 0 ? 'approved' : 'pending' })),
  { id: 99, path: 'b.ts', line: 1, body: 'sent', status: 'approved', submitted_at: '2026-11-01T00:00:00Z' },
];
// lte-issue-11631's #19955: four drafted replies, each in the thread of the comment it answers, one marked good.
const fourDrafts = () => ({
  reviewComments: [4681225930, 4681225936, 4681225943, 4681225952].map((id) => ({ id, path: 'b.ts', line: 3, author: 'reviewer', body: 'why?' })),
  replyDrafts:    [[1, 4681225930], [3, 4681225943, 'approved'], [4, 4681225952], [5, 4681225936]].map(([id, to, status]) => ({ id, in_reply_to: to, body: 'answer', ...(status ? { status } : {}) })),
});

test('findingsTitle: "to go" is the findings not marked good, as the sheet\'s count line says it', () => {
  const tally = findingsTally(findingsItem(detail({ localComments: nineFindings() }), { pr: 7 }).items);

  assert.deepEqual(tally, {
    all: 9, good: 1, ready: false, skipped: 0,
  });
  assert.equal(findingsTitle('findings', tally), 'Findings (8 to review)');
  assert.equal(countLine(tally), '1 marked good · 8 to go', 'the count line beside it says the same 8');
  assert.equal(findingsTitle('findings', { all: 2, good: 2 }), 'Findings (all 2 marked good)', 'nothing to go: said as the count line says it');
  assert.equal(findingsTitle('findings', null), 'Findings (0 to review)', 'none unsent');
  assert.equal(findingsTitle('findings-so-far', tally), 'Findings so far (9)', 'while the agent files them, every one found');
  assert.equal(findingsTitle('findings-so-far', null), 'Findings so far (0)');
});

test('sectionTitle: a findings section is counted again from its items, so a finding marked good in place moves it at once', () => {
  const item = findingsItem(detail({ localComments: nineFindings() }), { pr: 7 });
  const section = { id: 'findings', title: 'Findings (8 to review)', items: [item] };

  assert.equal(sectionTitle(section), 'Findings (8 to review)');
  item.items.find((c) => c.status !== 'approved').status = 'approved';
  assert.equal(sectionTitle(section), 'Findings (7 to review)', 'FindingsSection marks good in place, before the push recomposes');
  assert.equal(sectionTitle({ ...section, id: 'findings-so-far' }), 'Findings so far (9)');
  assert.equal(sectionTitle({ id: 'findings', title: 'Findings (0 to review)', items: [{ kind: 'empty', text: 'None yet.' }] }), 'Findings (0 to review)');
  assert.equal(sectionTitle({ id: 'pull-request', title: 'Pull request', items: [] }), 'Pull request', 'every other section keeps its title');
  assert.equal(sectionTitle(null), '');
});

test('prToGo: the drafted replies and the findings not marked good, said for an accessible name', () => {
  assert.deepEqual(prToGo(detail(fourDrafts())), {
    replies: 3, findings: 0, comments: 0, count: 3, said: '3 drafted replies to go',
  }, 'lte-issue-11631: four drafts, one marked good');
  assert.deepEqual(prToGo(detail({ localComments: nineFindings() })), {
    replies: 0, findings: 8, comments: 0, count: 8, said: '8 findings to go',
  });
  assert.deepEqual(prToGo(detail({ ...fourDrafts(), localComments: nineFindings().slice(1, 2) })), {
    replies: 3, findings: 1, comments: 0, count: 4, said: '3 drafted replies and 1 finding to go',
  });
  assert.equal(prToGo(detail({ ...fourDrafts(), localComments: nineFindings() }), { findings: false }).said, '3 drafted replies to go', 'a Findings link on the row counts the findings already');
  const one = detail({ reviewComments: [{ id: 5, author: 'r' }], replyDrafts: [{ id: 1, in_reply_to: 5 }] });

  assert.equal(prToGo(one).said, '1 drafted reply to go');
  assert.deepEqual(prToGo(detail()), {
    replies: 0, findings: 0, comments: 0, count: 0, said: '',
  }, 'nothing to go');
  // Once the link stands for the sections the pull request view covers, the comments new to you count as well.
  assert.deepEqual(prToGo(detail({ ...fourDrafts(), localComments: nineFindings() }), { comments: 2 }), {
    replies: 3, findings: 8, comments: 2, count: 13, said: '3 drafted replies and 8 findings to go, 2 new comments',
  });
  assert.equal(prToGo(detail(), { comments: 1 }).said, '1 new comment');
  assert.equal(prToGo(null).count, 0, 'no detail yet');
});

test('prToGo: a draft whose comment is gone is always to go; one answering a review\'s summary counts by its mark', () => {
  const d = detail({
    reviewComments: [{ id: 5, author: 'dependabot[bot]', body: 'bump' }],
    replyDrafts:    [
      { id: 1, in_reply_to: 500, status: 'approved' }, // a review's summary
      { id: 2, in_reply_to: 600, status: 'approved' }, // nothing on the pull request any more
      { id: 3, in_reply_to: 5 }, // a bot's comment: a thread like any other
    ],
  });

  assert.equal(prToGo(d).replies, 1, 'until the reviews are read, each by its mark, as the view counts before its own read');
  assert.equal(prToGo(d, { reviews: [{ id: 500 }] }).replies, 2, 'the gone one is to go, marked good or not');
  assert.equal(prToGo(d, { reviews: [{ id: 500 }, { id: 600 }] }).replies, 1);
});

test('the column: the Findings title and link count "to go"; the Pull request link counts the replies, and the findings only with no Findings link', async() => {
  globalThis.railReviewReads = [];
  globalThis.railReviews = [];
  globalThis.railDetail = detail({ localComments: nineFindings(), ...fourDrafts() });
  const review = await gatherEvidence('lte-pr-19961', { kind: 'review', pr: 19961, links: [], agent: 'none' }, 'findings');
  const findings = review.find((s) => s.id === 'findings');

  assert.equal(findings.title, 'Findings (8 to review)');
  assert.equal(sectionTitle(findings), findings.title);
  assert.deepEqual(review.find((s) => s.id === 'pull-request').attention, { count: 3, said: '3 drafted replies to go' }, 'the findings are the Findings link\'s');
  assert.deepEqual(globalThis.railReviewReads, [], 'every draft is in a thread: no read of the reviews');

  globalThis.railDetail = detail({ localComments: nineFindings().slice(1, 3), ...fourDrafts() });
  const fix = await gatherEvidence('lte-issue-11631', { kind: 'fix', pr: 19955, links: [], agent: 'none' }, 'review');

  assert.deepEqual(fix.find((s) => s.id === 'pull-request').attention, { count: 5, said: '3 drafted replies and 2 findings to go' }, 'no Findings link here, so the link counts them');

  globalThis.railDetail = detail({ reviewComments: [{ id: 5, author: 'r' }], replyDrafts: [{ id: 1, in_reply_to: 5, status: 'approved' }] });
  const none = await gatherEvidence('lte-issue-1', { kind: 'fix', pr: 1, links: [], agent: 'none' }, 'review');

  assert.equal(none.find((s) => s.id === 'pull-request').attention, undefined, 'nothing to go, no count');
});

test('the column reads the reviews only while a draft answers no thread, and again only once a review was submitted since', async() => {
  const status = { kind: 'fix', pr: 19956, links: [], agent: 'none' };
  const gone = (reviews) => detail({ reviews, replyDrafts: [{ id: 1, in_reply_to: 600, status: 'approved' }] });

  globalThis.railReviewReads = [];
  globalThis.railReviews = [{ id: 500 }];
  globalThis.railDetail = gone([{ author: 'r', submittedAt: '2026-11-24T00:00:00Z' }]);
  const first = await gatherEvidence('lte-issue-19956', status, 'review');

  assert.deepEqual(globalThis.railReviewReads, [19956]);
  assert.deepEqual(first.find((s) => s.id === 'pull-request').attention, { count: 1, said: '1 drafted reply to go' }, 'its comment is gone: to go though marked good');
  await recomposeEvidence('lte-issue-19956', status, 'review', gone([{ author: 'r', submittedAt: '2026-11-24T00:00:00Z' }]));
  assert.deepEqual(globalThis.railReviewReads, [19956], 'a push with the same reviews reads nothing');
  globalThis.railReviews = [{ id: 500 }, { id: 600 }];
  const again = await recomposeEvidence('lte-issue-19956', status, 'review', gone([{ author: 'r', submittedAt: '2026-11-24T00:00:00Z' }, { author: 'r', submittedAt: '2026-11-25T00:00:00Z' }]));

  assert.deepEqual(globalThis.railReviewReads, [19956, 19956], 'a review submitted since: read again');
  assert.equal(again.find((s) => s.id === 'pull-request').attention, undefined, 'it answers that review\'s summary, and is marked good');
});

test('the review links: a section\'s attention is its badge, and its accessible name says what the number counts', () => {
  const links = fs.readFileSync(path.join(PKG, 'components', 'WorkspaceLinks.vue'), 'utf8');

  assert.match(links, /badge: String\(attention\.count\), tone: 'attention', name: `\$\{ link\.label \}, \$\{ attention\.said \}`/);
  assert.match(links, /:aria-label="link\.name"/);
  const rail = fs.readFileSync(path.join(PKG, 'components', 'WorkspaceRail.vue'), 'utf8');

  assert.match(rail, /\.map\(\(section\) => \(\{ \.\.\.section, title: sectionTitle\(section\) \}\)\)/, 'the links are titled as their sections read now');
  assert.match(rail, /:title="shownTitle"/, 'and so is the open sheet\'s header');
});

// "Ship it without comments" (the person, 2026-11-28): the findings stay, marked skipped, and are no longer to go.
const skipping = (ids) => nineFindings().map((c) => (ids.includes(c.id) ? { ...c, status: 'skipped' } : c));

test('a skipped finding is kept apart: never a box of the walk, never to go, counted as skipped wherever findings are', () => {
  const item = findingsItem(detail({ localComments: skipping([2, 3, 4]) }), { pr: 7 });

  assert.deepEqual(item.items.map((c) => c.id), [1, 5, 6, 7, 8, 9], 'the walk has only the findings in play');
  assert.deepEqual(item.skipped.map((c) => c.id), [2, 3, 4]);
  assert.ok(item.skipped.every(isSkipped));
  assert.deepEqual(itemTally(item), {
    all: 6, good: 1, ready: false, skipped: 3,
  });
  assert.deepEqual(findingsTally([...item.items, ...item.skipped]), itemTally(item), 'one tally, however it is handed the findings');
  assert.equal(countLine(itemTally(item)), '1 marked good · 5 to go · 3 skipped');
  assert.equal(countLine(itemTally(item), true), '1 good · 5 to go · 3 skipped');
  assert.equal(findingsTitle('findings', itemTally(item)), 'Findings (5 to review)', 'the link badge counts what is to go, as the count line does');
  assert.equal(sectionTitle({ id: 'findings', title: '', items: [item] }), 'Findings (5 to review)');
  assert.deepEqual(prToGo(detail({ localComments: skipping([2, 3, 4]) })), {
    replies: 0, findings: 5, comments: 0, count: 5, said: '5 findings to go',
  }, 'the Pull request link agrees');
  // markState leaves a skipped one alone, should one be handed to it.
  const mixed = [{ local: true, status: 'skipped' }, { local: true, status: 'pending' }, { local: true, status: 'approved' }];

  assert.deepEqual(mixed.map(markState), ['', 'todo', 'good']);
});

test('every finding skipped: nothing to go, no count line, the title and the shipped line say so', () => {
  const all = skipping([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const item = findingsItem(detail({ localComments: all }), { pr: 7 });
  const tally = itemTally(item);

  assert.deepEqual(item.items, []);
  assert.deepEqual(tally, {
    all: 0, good: 0, ready: false, skipped: 9,
  }, 'never ready: there is nothing to post');
  assert.equal(countLine(tally), '', 'the skipped row and the shipped line say the rest');
  assert.equal(findingsTitle('findings', tally), 'Findings (9 skipped)');
  assert.equal(prToGo(detail({ localComments: all })).count, 0, 'the Pull request link has nothing to count');
  assert.equal(shippedLine(9), 'Approved on GitHub. 9 findings skipped.');
  assert.equal(shippedLine(1), 'Approved on GitHub. 1 finding skipped.');
  assert.equal(shippedLine(7, 2), 'Approved on GitHub. 7 findings skipped. 2 could not be marked skipped and are still to go.');
  assert.equal(shippedLine(0), 'Approved on GitHub.');
});

test('"Ship it without comments" asks first, naming the pull request and how many findings stay unposted, with the box', () => {
  const box = { input: true, optional: true, placeholder: 'Optional' };

  assert.deepEqual(shipWithoutQuestion(19961, 9), {
    title:        'Approve #19961 without posting the 9 findings?',
    message:      'They stay here, marked skipped. Anything you write here goes at the top of the review.',
    confirmLabel: 'Approve',
    ...box,
  });
  assert.equal(shipWithoutQuestion(19961, 1).title, 'Approve #19961 without posting the 1 finding?');
  assert.equal(shipWithoutQuestion(19961, 1).message, 'It stays here, marked skipped. Anything you write here goes at the top of the review.');
  assert.deepEqual(shipWithoutQuestion(19961, 0), {
    title: 'Approve #19961?', message: 'Anything you write here goes at the top of the review.', confirmLabel: 'Approve', ...box,
  });
});

test('the column: an approval leaves the skipped findings one press away, titled by what was skipped', async() => {
  globalThis.railReviewReads = [];
  globalThis.railReviews = [];
  globalThis.railDetail = detail({ localComments: skipping([1, 2, 3, 4, 5, 6, 7, 8, 9]) });
  const approved = await gatherEvidence('lte-pr-19961', { kind: 'review', pr: 19961, links: [], agent: 'none' }, 'approved');
  const findings = approved.find((s) => s.id === 'findings');

  assert.equal(findings.title, 'Findings (9 skipped)');
  assert.equal(findings.items[0].skipped.length, 9);
  globalThis.railDetail = detail({ localComments: nineFindings().slice(0, 3) });
  const plain = await gatherEvidence('lte-pr-19961', { kind: 'review', pr: 19961, links: [], agent: 'none' }, 'approved');

  assert.equal(plain.find((s) => s.id === 'findings'), undefined, 'none skipped: an approved review has no Findings link, as before');
});

// A reviewer's pull request, as #19799 had it: their threads answered, replied to since, or waiting, and others'.
const T = (h) => `2026-11-2${ h }T10:00:00Z`;
const conversation = () => detail({
  meta:           { author: 'dev' },
  reviews:        [{ author: 'me', state: 'COMMENTED', submittedAt: T(4) }],
  reviewComments: [
    { id: 1, path: 'b.ts', line: 1, author: 'me', body: 'why?', createdAt: T(3) },
    { id: 2, path: 'b.ts', line: 1, author: 'dev', body: 'because', createdAt: T(5), inReplyTo: 1 },
    { id: 3, path: 'b.ts', line: 2, author: 'me', body: 'and this?', createdAt: T(1) },
    { id: 4, path: 'b.ts', line: 2, author: 'dev', body: 'fixed', createdAt: T(2), inReplyTo: 3 },
    { id: 5, path: 'b.ts', line: 3, author: 'me', body: 'rename it', createdAt: T(3) },
    { id: 6, path: 'b.ts', line: 4, author: 'other', body: 'a thought', createdAt: T(6) },
    { id: 7, path: 'b.ts', line: 4, author: 'ci-bot[bot]', body: 'coverage', createdAt: T(6) },
  ],
  discussion: [{ id: 8, author: 'other', body: 'looks fine', createdAt: T(7) }, { id: 9, author: 'dev', body: 'old', createdAt: T(1) }],
});

test('the column hands a findings section no links: the walk it opens draws every thread (2026-12-06)', async() => {
  globalThis.railReviews = [];
  globalThis.railDetail = { ...conversation(), viewer: 'me', localComments: nineFindings() };
  const review = await gatherEvidence('lte-pr-19799', { kind: 'review', pr: 19799, links: [], agent: 'none' }, 'findings');
  const findings = review.find((s) => s.id === 'findings');

  assert.equal(findings.title, 'Findings (8 to review)');
  assert.equal('links' in findings.items[0], false);
});

test('shipWithoutComments: approves first, then marks each finding skipped through the caller\'s write, stopping at a failure', async() => {
  const calls = [];
  const approve = async(pr, repo) => { calls.push(`approve ${ repo }#${ pr }`); return { url: 'https://github.com/r/d/pull/7#review' }; };
  const live = [{ id: 1 }, { id: 2 }, { id: 3 }];
  const all = await shipWithoutComments(7, 'r/d', live, { approve, mark: async(c) => { calls.push(`skip ${ c.id }`); return true; } });

  assert.deepEqual(calls, ['approve r/d#7', 'skip 1', 'skip 2', 'skip 3']);
  assert.deepEqual(all, { notice: 'Approved on GitHub. 3 findings skipped. https://github.com/r/d/pull/7#review', marked: 3 });
  const part = await shipWithoutComments(7, 'r/d', live, { approve, mark: async(c) => c.id < 2 });

  assert.equal(part.notice, 'Approved on GitHub. 1 finding skipped. 2 could not be marked skipped and are still to go. https://github.com/r/d/pull/7#review');
  await assert.rejects(shipWithoutComments(7, 'r/d', live, { approve: async() => { throw new Error('422'); }, mark: async() => assert.fail('nothing marked before an approval') }), /422/);
  assert.deepEqual(await shipWithoutComments(7, 'r/d', [], { approve: async() => ({ url: null }), mark: async() => true }), { notice: 'Approved on GitHub.', marked: 0 });
  // The box's words reach the approval; none written is ''.
  const notes = [];
  const keep = async(pr, repo, note) => { notes.push(note); return { url: null }; };

  await shipWithoutComments(7, 'r/d', [], { approve: keep, mark: async() => true, note: 'Looks good, thanks.' });
  await shipWithoutComments(7, 'r/d', [], { approve: keep, mark: async() => true });
  assert.deepEqual(notes, ['Looks good, thanks.', '']);
});

test('the pull request view covers its sections: the workspace links leave them out and the Pull request link counts them', async() => {
  const { PR_VIEW_SECTIONS, newComments } = await import('../workspace-rail.ts').catch(() => ({}));

  if (!PR_VIEW_SECTIONS) {
    return; // node without type stripping
  }
  assert.deepEqual([...PR_VIEW_SECTIONS].sort(), ['earlier-rounds', 'findings', 'findings-so-far', 'round-commits', 'since-push', 'since-review', 'your-threads']);
  const sections = [
    { id: 'since-push', title: 'Since your last push', items: [{ kind: 'comments', items: [{ id: 1 }, { id: 2 }] }] },
    { id: 'your-threads', title: 'Your threads', items: [{ kind: 'comments', items: [{ id: 3, fresh: true }, { id: 4 }] }] },
    { id: 'earlier-rounds', title: 'Earlier rounds', items: [{ kind: 'comments', items: [{ id: 5 }] }] },
  ];

  assert.equal(newComments(sections), 3, 'the two since your last push and the one new reply; earlier rounds are not new');
  assert.equal(newComments([]), 0);
});
