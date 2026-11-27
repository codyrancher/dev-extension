// A section title as a review link (rail-links.mjs): the name as text, the count as a badge of at most
// four words, the badge's tone from the title's coloured pieces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkLabelOf } from '../rail-links.mjs';
import { threadsTitle } from '../rail-titles.mjs';

const words = (s) => s.split(/\s+/).filter(Boolean).length;

test('a plain title is all label', () => {
  assert.deepEqual(linkLabelOf('Pull request'), { label: 'Pull request', badge: '', tone: 'default' });
  assert.deepEqual(linkLabelOf('The change'), { label: 'The change', badge: '', tone: 'default' });
});

test('a short count is the badge as it is', () => {
  assert.deepEqual(linkLabelOf('Findings (1 to go through)'), { label: 'Findings', badge: '1 to go through', tone: 'default' });
  assert.deepEqual(linkLabelOf('Since you last spoke (6 commits)').badge, '6 commits');
  assert.deepEqual(linkLabelOf('Artifacts (12+)').badge, '12+');
});

test('a long count keeps each clause\'s number and word, never more than four words', () => {
  const { title, parts } = threadsTitle(4, 1);
  const link = linkLabelOf(title, parts);

  assert.equal(link.label, 'Your threads');
  assert.equal(link.badge, '4 answered, 1 waiting');
  assert.equal(link.tone, 'attention');
  const later = threadsTitle(2, 1, 3);
  const three = linkLabelOf(later.title, later.parts);

  assert.ok(words(three.badge) <= 4, three.badge);
});

test('every badge the rail can make is at most four words', () => {
  for (const title of ['The ticket\'s own fields (3 to put right)', 'On the ticket (5)', 'Findings so far (2)', 'Since you last spoke (6 commits, 2 replies)', threadsTitle(9, 9, 9).title]) {
    assert.ok(words(linkLabelOf(title).badge) <= 4, title);
  }
});
