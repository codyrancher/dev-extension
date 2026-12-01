// A "Related Issue"'s milestone, read by the poll for the pull requests it read (dev-api my-work-queue.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { myWorkRelatedMilestones, MY_WORK_RELATED_MAX } from '../dev-api/my-work-queue.mjs';

const url = (n) => `https://github.com/harvester/harvester/issues/${ n }`;
const held = () => ({
  a: { show: { relatedIssue: { number: 1, url: url(1) } } },
  b: { show: { relatedIssue: { number: 1, url: url(1) } } },
  c: { show: { relatedIssue: { number: 2, url: url(2) } } },
  d: { show: { relatedIssue: null } },
  e: { show: { relatedIssue: { number: 3, url: url(3) } } },
});

test('one query by url, an alias each and each url once, for the pull requests read now; the milestone put on relatedIssue', async() => {
  const items = held();
  const asked = [];

  await myWorkRelatedMilestones(items, ['a', 'b', 'c', 'd'], async(query) => {
    asked.push(query);

    return { data: { r0: { milestone: { title: 'v1.11.0', url: 'https://github.com/harvester/harvester/milestone/9', dueOn: null } }, r1: { milestone: null } } };
  });
  assert.equal(asked.length, 1);
  assert.equal((asked[0].match(/resource\(url:/g) || []).length, 2);
  assert.ok(!asked[0].includes('issues/3'), 'not a pull request this poll did not read');
  assert.deepEqual(items.a.show.relatedIssue, {
    number: 1, url: url(1), milestone: 'v1.11.0', milestoneUrl: 'https://github.com/harvester/harvester/milestone/9', milestoneDue: '',
  });
  assert.equal(items.b.show.relatedIssue.milestone, 'v1.11.0');
  assert.equal(items.c.show.relatedIssue.milestone, '', 'read, with none');
  assert.equal(items.e.show.relatedIssue.milestone, undefined);
});

test('nothing to read asks nothing; a read that fails leaves the shows as they were; a bounded query', async() => {
  const items = held();
  let calls = 0;

  await myWorkRelatedMilestones(items, ['d'], async() => {
    calls++;
  });
  assert.equal(calls, 0);
  await myWorkRelatedMilestones(items, ['a'], async() => {
    throw new Error('GitHub 502');
  });
  assert.deepEqual(items.a.show.relatedIssue, { number: 1, url: url(1) });
  const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`p${ i }`, { show: { relatedIssue: { number: i + 1, url: url(i + 1) } } }]));
  let query = '';

  await myWorkRelatedMilestones(many, Object.keys(many), async(q) => {
    query = q;

    return { data: {} };
  });
  assert.equal((query.match(/resource\(url:/g) || []).length, MY_WORK_RELATED_MAX);
});
