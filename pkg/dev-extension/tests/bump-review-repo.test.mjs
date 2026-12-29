// A bump's review is kept by its number. Its windows, opened from a link, had not read which repository My Work is about,
// so they offered "Review the bump" for one the agent had cleared, beside a card that said "Approve, squash and merge".
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { homeDataRig } from './home-data-rig.mjs';

test('a bump\'s review is of the repository its workspace is for, else of the one My Work is about', async() => {
  const { home, bumpOf } = await homeDataRig();
  const { noteRepo } = await import('../workspace-repos.mjs');
  const of = (repo, number = 7) => bumpOf('dependabot[bot]', repo, number);

  home.botReviews = { 7: { pr: 7, workspace: 'lte-pr-7', verdict: 'MERGE' } };
  assert.deepEqual([of('example/first').reviewed, of('example/second').reviewed], [true, false], 'nobody has said: My Work\'s own');
  noteRepo('lte-pr-7', 'example/second');
  assert.deepEqual(of('example/second'), { verdict: 'merge', reviewed: true });
  assert.deepEqual(of('example/first'), { verdict: '', reviewed: false }, 'another repository\'s #7 is not cleared by it');
  assert.equal(of('example/second', 8).reviewed, false);
  assert.equal(bumpOf('sam', 'example/second', 7), null);
});
