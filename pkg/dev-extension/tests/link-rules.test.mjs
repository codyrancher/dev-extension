// The special rules that connect an issue to its pull requests (link-rules.mjs): links, and the code and docs tracks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LINK_RULES, TRACK_RULES, DOCS_REPOS, DOCS_LABEL, isDocsRepo, openPrsByIssue, trackState, issueTracks, QA_COLUMNS, withQa, linksIssue,
} from '../link-rules.mjs';
import { codePrs } from '../next-up-refs.mjs';
import { otherItems, mineItems } from '../next-up.mjs';
import { nextUpKindOf, NEXT_UP_FILTERS } from '../next-up-filter.mjs';
import { nextUpRefList } from '../next-up-refs.mjs';
import { nextUpTone } from '../next-up-tone.mjs';
import { devSettingsUse, devSettingsFrom } from '../dev-settings.mjs';


devSettingsUse(devSettingsFrom({ extensionRepo: 'octo-org/dev-extension-priv', skillsRepo: 'octo-org/skills-priv' }));

const issue = (extra = {}) => ({ repo: 'harvester/harvester', number: 9418, labels: [], prs: [], ...extra });
// A timeline PR that names the issue under its Related Issue heading, as Harvester's do (a mention would not count).
const pr = (repo, number, state, merged = false) => ({
  repo, number, state, merged, related: true,
});

test('the rules are named and said in one place', () => {
  assert.deepEqual(LINK_RULES.map((r) => r.id), ['closes', 'related-issue']);
  assert.deepEqual(TRACK_RULES.map((r) => r.id), ['code', 'docs']);
  assert.ok([...LINK_RULES, ...TRACK_RULES].every((r) => r.says));
  assert.deepEqual(DOCS_REPOS, ['harvester/docs', 'longhorn/website']);
  assert.equal(isDocsRepo('longhorn/website'), true);
  assert.equal(isDocsRepo('longhorn/longhorn-ui'), false);
  assert.equal(DOCS_LABEL, 'require/doc');
  assert.equal(isDocsRepo('Harvester/Docs'), true);
  assert.equal(isDocsRepo('harvester/harvester-ui-extension'), false);
});

test('a track is new, ongoing or done; a closed, unmerged pull request counts for nothing', () => {
  assert.equal(trackState([]), 'new');
  assert.equal(trackState([pr('o/r', 1, 'CLOSED')]), 'new');
  assert.equal(trackState([pr('o/r', 1, 'OPEN')]), 'ongoing');
  assert.equal(trackState([pr('o/r', 1, 'OPEN'), pr('o/r', 2, 'MERGED', true)]), 'done');
});

test('an issue without require/doc has its code track only', () => {
  assert.deepEqual(issueTracks(issue({ prs: [pr('harvester/harvester-ui-extension', 1263, 'MERGED', true)] })), {
    code: { state: 'done', prs: [pr('harvester/harvester-ui-extension', 1263, 'MERGED', true)] }, docs: null,
  });
});

test('require/doc adds the docs track: harvester#9418, its code merged and its docs open', () => {
  const tracks = issueTracks(issue({
    labels: ['require/doc', 'area/ui'],
    prs:    [pr('harvester/docs', 1161, 'OPEN'), pr('harvester/harvester-ui-extension', 1211, 'MERGED', true)],
  }));

  assert.equal(tracks.code.state, 'done');
  assert.equal(tracks.docs.state, 'ongoing');
  assert.deepEqual(tracks.docs.prs.map((p) => p.number), [1161]);
});

test('harvester#12135: its code merged, its docs PR closed unmerged, so its docs are not started', () => {
  const tracks = issueTracks(issue({
    number: 12135, labels: ['Require/Doc'], prs: [pr('harvester/docs', 1180, 'CLOSED'), pr('harvester/harvester-ui-extension', 1263, 'MERGED', true)],
  }));

  assert.deepEqual([tracks.code.state, tracks.docs.state], ['done', 'new']);
});

test('the open pull requests that close or name an issue count, once each, in the track their repository holds', () => {
  const mine = [
    { repo: 'rancher/dashboard', number: 20, url: 'u20', issue: { number: 7, url: 'https://github.com/rancher/dashboard/issues/7' } },
    { repo: 'harvester/docs', number: 1161, url: 'u', relatedIssue: { number: 9418, url: 'https://github.com/harvester/harvester/issues/9418' } },
    { repo: 'o/r', number: 3 },
  ];
  const open = openPrsByIssue(mine);

  assert.deepEqual([...open.keys()], ['rancher/dashboard#7', 'harvester/harvester#9418']);
  const tracks = issueTracks(issue({ labels: ['require/doc'], prs: [pr('harvester/docs', 1161, 'OPEN')] }), open);

  assert.equal(tracks.docs.prs.length, 1, 'the timeline\'s and the open ones, once');
  assert.equal(tracks.code.state, 'new');
  assert.equal(issueTracks({ repo: 'rancher/dashboard', number: 7 }, open).code.state, 'ongoing');
});

// ── The cards the tracks make (next-up.mjs otherItems), their tabs, references and edge ──

const assigned = (number, labels, prs) => ({
  repo: 'harvester/harvester', number, title: `Issue ${ number }`, url: `https://github.com/harvester/harvester/issues/${ number }`, labels, prs,
});
const cardsOf = (issues) => otherItems({ issues, tracksOf: (i) => issueTracks(i) });

test('the tabs: Documentation and New doc after New work', () => {
  assert.deepEqual(NEXT_UP_FILTERS.map((f) => f.label), ['All', 'Review', 'Development', 'New work', 'Documentation', 'New doc']);
});

test('harvester#9418 (code merged, docs PR open): one Documentation card, keyed as its docs PR, and no New work card', () => {
  const cards = cardsOf([assigned(9418, ['require/doc'], [pr('harvester/docs', 1161, 'OPEN'), pr('harvester/harvester-ui-extension', 1211, 'MERGED', true)])]);

  assert.deepEqual(cards.map((c) => [c.task, c.subject, nextUpKindOf(c)]), [['docs-in-progress', 'harvester/docs#1161', 'documentation']]);
  assert.deepEqual(nextUpRefList(cards[0]).map((r) => r.ref), ['harvester/harvester#9418', 'harvester/docs#1161']);
  assert.equal(cards[0].title, '#9418 Docs: Issue 9418');
  assert.equal(nextUpTone(cards[0]).tone, 'waiting');
});

test('harvester#12135 (code merged, docs PR closed): one New doc card that opens the issue, and no New work card', () => {
  const cards = cardsOf([assigned(12135, ['require/doc'], [pr('harvester/docs', 1180, 'CLOSED'), pr('harvester/harvester-ui-extension', 1263, 'MERGED', true)])]);

  assert.deepEqual(cards.map((c) => [c.task, nextUpKindOf(c)]), [['docs-not-started', 'newdoc']]);
  assert.deepEqual(nextUpRefList(cards[0]).map((r) => r.ref), ['harvester/harvester#12135']);
  assert.equal(nextUpTone(cards[0]).tone, 'attention');
});

test('the docs follow the code: with require/doc and nothing started, only New work; once the code PR is open, New doc too', () => {
  assert.deepEqual(cardsOf([assigned(7, ['require/doc'], [])]).map((c) => [c.task, nextUpKindOf(c)]), [['issue-not-started', 'new']]);
  const open = cardsOf([assigned(7, ['require/doc'], [pr('harvester/harvester-ui-extension', 9, 'OPEN')])]);

  assert.deepEqual(open.map((c) => [c.task, nextUpKindOf(c)]), [['docs-not-started', 'newdoc']], 'the code is the PR\'s own card');
  // A docs PR already open shows in Documentation whatever the code's state.
  assert.deepEqual(cardsOf([assigned(7, ['require/doc'], [pr('harvester/docs', 3, 'OPEN')])]).map((c) => c.task), ['docs-in-progress', 'issue-not-started']);
});

test('both tracks done: no card; an issue without require/doc: only its code card', () => {
  assert.deepEqual(cardsOf([assigned(8, ['require/doc'], [pr('harvester/docs', 1, 'MERGED', true), pr('harvester/harvester-ui-extension', 2, 'MERGED', true)])]), []);
  assert.deepEqual(cardsOf([assigned(9, ['area/ui'], [])]).map((c) => c.task), ['issue-not-started']);
});

test('the person\'s own docs PR is documentation, not development; reviewing one is still a review', () => {
  const [own] = mineItems([{ repo: 'harvester/docs', number: 1161, title: 'Docs', url: 'u', checks: { failing: 1, pending: 0, total: 2 }, reviewers: [], body: 'x'.repeat(80) }]);

  assert.equal(nextUpKindOf(own), 'documentation');
  assert.equal(nextUpKindOf({ origin: 'pr', repo: 'harvester/docs', task: 'review-asked', cls: 'work', data: { pr: { reviewRequested: true } } }), 'review');
});

// ── The board rule: with QA, the code is done whoever wrote it (2026-12-01) ──

const board = (name, project = 'Harvester Sprint', more = []) => ({ name, project, boards: [{ project, name }, ...more] });

test('harvester#11247: a teammate\'s fix and a bot\'s backport, Ready For Testing: no New work card', () => {
  const issue = { ...assigned(11247, ['kind/bug', 'area/ui'], []), projectStatus: board('Ready For Testing') };

  assert.deepEqual(issueTracks(issue).code, { state: 'done', prs: [], board: true });
  assert.deepEqual(cardsOf([issue]), []);
  assert.deepEqual(cardsOf([{ ...issue, projectStatus: board('Backlog') }]).map((c) => c.task), ['issue-not-started'], 'Backlog is still to start');
});

test('with QA on any of its boards, by column name, whatever the board', () => {
  assert.deepEqual(QA_COLUMNS, ['ready for testing', 'testing', 'qa blocked', 'to test', 'qa working', 'qa review', 'done']);
  assert.equal(withQa({ projectStatus: board('Triaged', 'Product Backlog Triage', [{ project: 'Harvester Sprint', name: 'Ready For Testing' }]) }), true, 'the sprint board, after a triage board');
  assert.equal(withQa({ projectStatus: board('QA Review', 'UI Project Board') }), true);
  assert.equal(withQa({ projectStatus: board('Testing', 'Longhorn Sprint') }), true);
  assert.equal(withQa({ projectStatus: { name: 'Ready For Testing', project: 'Harvester Sprint' } }), true, 'a status from before `boards`');
  assert.equal(withQa({ projectStatus: board('Review', 'UI Project Board') }), false);
  assert.equal(withQa({ projectStatus: null }), false);
});

test('the UI Project Board\'s columns after Review say QA has it or it is finished: rancher/dashboard#19860-19862 (2026-12-09)', () => {
  // Each column on its own, so a column left out fails by name.
  for (const name of ['QA Blocked', 'To Test', 'QA Working', 'QA Review', 'Done']) {
    const issue = { ...assigned(19862, ['kind/bug'], []), repo: 'rancher/dashboard', projectStatus: board(name, 'UI Project Board') };

    assert.equal(withQa(issue), true, name);
    assert.deepEqual(issueTracks(issue).code, { state: 'done', prs: [], board: true }, name);
    assert.deepEqual(cardsOf([issue]), [], `${ name }: no card`);
  }
  assert.equal(withQa({ projectStatus: board(' qa working ', 'UI Project Board') }), true, 'by name, case and spaces aside');
  // Before QA has it, the card stays.
  for (const name of ['Backlog', 'To Do', 'In Progress', 'Review']) {
    const issue = { ...assigned(1, ['kind/bug'], []), repo: 'rancher/dashboard', projectStatus: board(name, 'UI Project Board') };

    assert.equal(withQa(issue), false, name);
    assert.equal(cardsOf([issue]).length, 1, `${ name }: its card stays`);
  }
});

test('with QA and require/doc: the docs follow, its code line says With QA; an open PR of the person\'s stays its own card', () => {
  const issue = { ...assigned(12, ['require/doc'], []), projectStatus: board('Ready For Testing') };

  assert.deepEqual(cardsOf([issue]).map((c) => c.task), ['docs-not-started']);
  assert.deepEqual(codePrs(issueTracks(issue)).map((c) => c.badges.map((b) => b.label)), [['With QA']]);
  assert.equal(issueTracks({ ...issue, prs: [pr('harvester/harvester-ui-extension', 9, 'OPEN')] }).code.state, 'ongoing');
});

// ── Closed by anyone's merged pull request (rancher/dashboard#20010, 2026-12-01) ──

test('rancher/dashboard#20010: closed by a bot\'s merged backport, so its code is done, whoever wrote it', () => {
  const closing = { repo: 'rancher/dashboard', number: 20011, url: 'u', state: 'MERGED', merged: true };
  const issue = { ...assigned(20010, ['kind/bug'], []), repo: 'rancher/dashboard', closingPrs: [closing] };

  assert.equal(issueTracks(issue).code.state, 'done');
  assert.deepEqual(cardsOf([issue]), []);
  assert.equal(issueTracks({ ...issue, closingPrs: [{ ...closing, state: 'OPEN', merged: false }] }).code.state, 'ongoing', 'open: under way');
});

// ── Only "Fixes #n" and Related Issue link a PR to an issue (the person, 2026-12-01) ──

test('rancher/dashboard#13946: an epic a merged PR only mentions keeps its card; Fixes or Related Issue would be its code', () => {
  const mention = { repo: 'rancher/dashboard', number: 18624, state: 'MERGED', merged: true };
  const epic = { ...assigned(13946, ['Epic', 'area/fleet'], [mention]), repo: 'rancher/dashboard' };

  assert.equal(linksIssue(mention), false);
  assert.equal(issueTracks(epic).code.state, 'new');
  assert.deepEqual(issueTracks(epic).code.prs, []);
  assert.equal(cardsOf([epic]).length, 1, 'still on the list');
  assert.equal(issueTracks({ ...epic, prs: [{ ...mention, closes: true }] }).code.state, 'done', 'Fixes #13946');
  assert.equal(issueTracks({ ...epic, prs: [{ ...mention, related: true }] }).code.state, 'done', 'Related Issue: #13946');
});

test('a teammate\'s Related Issue PR is the issue\'s: open, under way (no New work card); merged, done', () => {
  const theirs = { repo: 'harvester/harvester-ui-extension', number: 1300, state: 'OPEN', merged: false, related: true, mine: false };
  const issue = assigned(12345, ['area/ui'], [theirs]);

  assert.equal(issueTracks(issue).code.state, 'ongoing');
  assert.deepEqual(cardsOf([issue]), []);
  assert.equal(issueTracks(assigned(12345, ['area/ui'], [{ ...theirs, state: 'MERGED', merged: true }])).code.state, 'done');
});
