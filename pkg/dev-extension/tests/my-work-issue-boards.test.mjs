// A pull request's issue's board status (dev-api my-work-queue.mjs myWorkIssueBoards), and the headings Longhorn's
// pull requests name their issue under (myWorkRelatedIssue), 2026-12-01.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { myWorkIssueBoards, myWorkBoardOf, myWorkRelatedIssue } from '../dev-api/my-work-queue.mjs';

const conn = (nodes) => ({ nodes });
const item = (status, project = 'Harvester Sprint', url = 'https://github.com/orgs/harvester/projects/7', color = 'GREEN') => ({ project: { title: project, url }, fieldValueByName: status ? { name: status, color } : null });

test('a board status: the first board with one, and every board with its color and link', () => {
  assert.deepEqual(myWorkBoardOf(conn([item(null, 'A'), item('Triaged', 'Triage', 't', 'GRAY'), item('Ready For Testing')])), {
    project: 'Triage', name: 'Triaged', color: 'GRAY', url: 't',
    boards: [{ project: 'Triage', name: 'Triaged', color: 'GRAY', url: 't' }, { project: 'Harvester Sprint', name: 'Ready For Testing', color: 'GREEN', url: 'https://github.com/orgs/harvester/projects/7' }],
  });
  assert.equal(myWorkBoardOf(conn([item(null)])), null);
});

test('the issues of the pull requests read now, by url, each once; their boards put on issue and relatedIssue', async() => {
  const url = (n) => `https://github.com/harvester/harvester/issues/${ n }`;
  const items = {
    a: { show: { issue: null, relatedIssue: { number: 1, url: url(1) } } },
    b: { show: { issue: { number: 2, url: url(2) }, relatedIssue: { number: 1, url: url(1) } } },
    c: { show: { issue: { number: 9, url: url(9) } } },
  };
  const asked = [];

  await myWorkIssueBoards(items, ['a', 'b'], async(q) => {
    asked.push(q);

    return { data: { b0: { projectItems: conn([item('Review', 'Harvester Sprint', 'u', 'ORANGE')]) }, b1: { projectItems: conn([]) } } };
  });
  assert.equal(asked.length, 1);
  assert.equal((asked[0].match(/resource\(url:/g) || []).length, 2);
  assert.ok(!asked[0].includes('issues/9'), 'only the pull requests read now');
  assert.equal(items.a.show.relatedIssue.board.name, 'Review');
  assert.equal(items.b.show.relatedIssue.board.name, 'Review');
  assert.equal(items.b.show.issue.board, null, 'read, on no board');
  assert.equal(items.c.show.issue.board, undefined);
  await myWorkIssueBoards(items, ['c'], async() => {
    throw new Error('Your token has not been granted the required scopes');
  });
  assert.equal(items.c.show.issue.board, undefined, 'a token without read:project: as it was');
});

test('Longhorn\'s "### Issue" and "Which issue(s) this PR fixes" name the issue, as Harvester\'s "Related Issue" does', () => {
  const longhorn = '### Summary\nShows the type.\n\n### Issue\nhttps://github.com/longhorn/longhorn/issues/14272\n\n### Notes\n';

  assert.deepEqual(myWorkRelatedIssue(longhorn, 'longhorn/longhorn-ui'), { number: 14272, url: 'https://github.com/longhorn/longhorn/issues/14272' });
  assert.deepEqual(myWorkRelatedIssue('#### Which issue(s) this PR fixes:\nlonghorn/longhorn#14543\n', 'longhorn/longhorn-ui'), { number: 14543, url: 'https://github.com/longhorn/longhorn/issues/14543' });
  assert.deepEqual(myWorkRelatedIssue('#### Related Issue\nhttps://github.com/harvester/harvester/issues/12118', 'x/y'), { number: 12118, url: 'https://github.com/harvester/harvester/issues/12118' });
  assert.deepEqual(myWorkRelatedIssue('Shows the type.\nIssue\nhttps://github.com/longhorn/longhorn/issues/14543\nNotes', 'longhorn/longhorn-ui'), { number: 14543, url: 'https://github.com/longhorn/longhorn/issues/14543' }, 'as bodyText has it, the #s gone');
  assert.equal(myWorkRelatedIssue('Issues found while testing: none.\n#5 is unrelated', 'x/y'), null, 'not a heading: nothing read');
});
