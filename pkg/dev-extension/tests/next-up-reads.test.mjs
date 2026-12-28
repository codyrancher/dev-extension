// What the Workbench's cards read (home/next-up-data.ts) is held by whichever board is up, My Work's or the
// Assistant's, and handed from one to the next: it keeps following what it follows after the first of them goes, and two
// reads of one pull request at once both land.
import test from 'node:test';
import assert from 'node:assert/strict';

import { nextUpDataRig } from './home-data-rig.mjs';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('the board that started the reads goes while the next one holds them: a workspace\'s new status is still taken as it lands', async(t) => {
  const { it, vue, watchNextUp, nextUpData } = await nextUpDataRig({ statuses: { 'lte-one': { stage: 'assess' } } });
  // A component's hooks run in its scope, which stops with it.
  const first = vue.effectScope();
  const leave = first.run(() => watchNextUp());

  t.after(watchNextUp());
  await settle();
  leave();
  first.stop();
  it.statuses = { 'lte-one': { stage: 'review' } };
  it.statusDoc.at = 1;
  await settle();
  assert.equal(nextUpData.statuses['lte-one'].stage, 'review');
});

test('two reads of one pull request that overlap: what each was for is kept, whichever lands last', async() => {
  const answers = [];
  const { nextUpData, readContext } = await nextUpDataRig({ pr: () => new Promise((resolve) => answers.push(resolve)) });
  const row = { subject: 'example/app#7', repo: 'example/app', number: 7, author: 'one' };
  const findings = readContext([{ ...row, need: ['findings'] }]);
  const reviews = readContext([{ ...row, need: ['reviews'] }]);

  answers[1]({ viewer: 'me', reviews: [{ author: 'me', state: 'APPROVED', submittedAt: '2026-01-02T00:00:00Z' }] });
  await reviews;
  assert.equal(nextUpData.context[row.subject].mine.state, 'APPROVED');
  answers[0]({ localComments: [{ id: 'a', status: 'pending' }] });
  await findings;
  assert.equal(nextUpData.context[row.subject].findingsPending, 1);
  assert.equal(nextUpData.context[row.subject].mine?.state, 'APPROVED', 'the review is still known');
});
