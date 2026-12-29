// Deleting the workspace is never the bright button of open work: it was, at every stage with nothing else to press
// (in review with its checks passing, for as long as the review lasted).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ACTION_CONTEXTS, actionButton } from '../action-registry.mjs';

/**
 * The rail's contexts, by whether the work in them is over: a merged fix or review. One the person approved is still
 * open: its button opens the pull request, as in every stage that asks for nothing.
 */
const RAIL = Object.values(ACTION_CONTEXTS).filter((c) => c.host === 'rail');
const OVER = ['fix-merged', 'review-merged'];

test('with only Delete to offer, an open stage has no face, and one whose work is over has Delete', () => {
  assert.ok(RAIL.length > OVER.length);
  for (const { id } of RAIL) {
    for (const face of ['', 'delete-workspace']) {
      const button = actionButton(id, { offered: ['delete-workspace'], face });

      assert.deepEqual(button.items.map((i) => i.id), ['delete-workspace'], `${ id }: it is always in the menu`);
      assert.equal(button.face?.id || '', OVER.includes(id) ? 'delete-workspace' : '', id);
    }
  }
});

test('a stage with a pull request offers opening it, which is the face when nothing else is there to press', () => {
  for (const id of ['fix-draft', 'fix-review', 'fix-feedback', 'fix-approved', 'review-findings', 'review-submitted', 'review-response', 'review-approved']) {
    const button = actionButton(id, { offered: ['delete-workspace', 'open-pr-view'], face: 'delete-workspace' });

    assert.deepEqual([button.face.id, button.items.map((i) => i.id)], ['open-pr-view', ['open-pr-view', 'delete-workspace']], id);
  }
});

test('a copy of Delete the person made, or their own order with Delete first, does not make it the face either', () => {
  const doc = { contexts: { 'fix-review': ['mine', 'delete-workspace', 'rerun-ci'] }, custom: { mine: { label: 'Clean up', kind: 'builtin', from: 'delete-workspace' } } };

  assert.equal(actionButton('fix-review', { offered: ['delete-workspace', 'rerun-ci'], doc }).face.id, 'rerun-ci');
  assert.equal(actionButton('fix-review', { offered: ['delete-workspace'], doc }).face, null);
});
