// The queue's sets after a poll's searches (dev-api my-work-queue.mjs myWorkMembers): a search GitHub did not answer
// keeps its set, rather than emptying My Work until the next poll (2026-12-01).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { myWorkMembers, MY_WORK_SETS } from '../dev-api/my-work-queue.mjs';

const before = {
  assigned: ['I_1', 'I_2'], requested: ['P_1'], reviewed: ['P_2'], authored: ['P_3', 'P_4'],
};

test('every search answered: each set as its search gave it, an empty answer included', () => {
  assert.deepEqual(myWorkMembers(before, { order: { assigned: ['I_3'], requested: [], reviewed: ['P_2'], authored: ['P_3'] }, failed: [] }), {
    assigned: ['I_3'], requested: [], reviewed: ['P_2'], authored: ['P_3'],
  });
});

test('a search GitHub did not answer keeps its set; the others take their answers', () => {
  assert.deepEqual(myWorkMembers(before, { order: { assigned: [], requested: ['P_9'], reviewed: [], authored: [] }, failed: ['assigned', 'reviewed', 'authored'] }), {
    assigned: ['I_1', 'I_2'], requested: ['P_9'], reviewed: ['P_2'], authored: ['P_3', 'P_4'],
  });
});

test('nothing held yet (a first poll, another person\'s token): a failed search is an empty set; the four sets always', () => {
  assert.deepEqual(myWorkMembers(undefined, { order: {}, failed: ['assigned'] }), Object.fromEntries(MY_WORK_SETS.map((s) => [s, []])));
  assert.deepEqual(Object.keys(myWorkMembers(before, {})), MY_WORK_SETS);
});
