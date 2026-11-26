// The lines a diff hides between its hunks: folded into expand rows, opened whole or a chunk at a
// time, with both sides numbered (components/code/diff-gaps.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  withGaps, gapLabel, gapAllLabel, GAP_CHUNK,
} from '../components/code/diff-gaps.mjs';

// One hunk at lines 30-32 of a 100-line file, adding a line after 30.
const hunks = [{
  oldStart: 30, newStart: 30, oldNext: 32, newNext: 33, rows: [
    {
      type: 'hunk', oldN: null, newN: null, text: '@@',
    },
    {
      type: 'ctx', oldN: 30, newN: 30, text: 'c',
    },
    {
      type: 'add', oldN: null, newN: 31, text: 'X',
    },
    {
      type: 'ctx', oldN: 31, newN: 32, text: 'd',
    },
  ],
}];
const content = [...Array.from({ length: 100 }, (_, i) => `line ${ i + 1 }`), ''];
const numbers = (rows) => rows.filter((r) => r.type === 'ctx').map((r) => `${ r.oldN }/${ r.newN }`);

test('the lines between hunks fold into expand rows; the end of the file is unknown until it is read', () => {
  const folded = withGaps(hunks, { path: 'f' });

  assert.deepEqual(folded.map((r) => r.type), ['expand', 'hunk', 'ctx', 'add', 'ctx', 'expand']);
  assert.equal(folded[0].count, 29);
  assert.equal(folded[5].count, null);
  assert.equal(gapLabel(folded[0]), `Show ${ GAP_CHUNK } more lines`);
  assert.equal(gapAllLabel(folded[0]), 'Show all 29');
  assert.equal(gapLabel(folded[5]), 'Show the rest of the file');
  assert.equal(gapAllLabel(folded[5]), '');
  assert.equal(gapLabel({ count: 1 }), 'Show 1 hidden line');
  assert.equal(gapAllLabel({ count: 5 }), '', 'one press opens it all');
});

test('a gap opened whole (a Set, as the pull request tab keeps them) is every line, both sides numbered', () => {
  const open = withGaps(hunks, { path: 'f', content, expanded: new Set(['f@1', 'f@33']) });

  assert.equal(open.filter((r) => r.type === 'expand').length, 0);
  assert.deepEqual(numbers(open).slice(0, 2), ['1/1', '2/2']);
  assert.deepEqual(numbers(open).slice(-2), ['98/99', '99/100'], 'after the added line the old side is one behind');
});

test('a chunk opens the lines nearest the change: upwards before a hunk, downwards after the last', () => {
  const some = withGaps(hunks, { path: 'f', content, expanded: new Map([['f@1', GAP_CHUNK], ['f@33', 5]]) });
  const types = some.map((r) => r.type);

  assert.equal(types[0], 'expand');
  assert.equal(some[0].count, 29 - GAP_CHUNK, 'what is left of the gap');
  assert.deepEqual(numbers(some).slice(0, 2), ['10/10', '11/11'], 'the twenty lines just above the hunk');
  assert.equal(types[types.length - 1], 'expand');
  assert.equal(some[some.length - 1].count, 68 - 5);
  assert.deepEqual(numbers(some).slice(-1), ['36/37'], 'five lines down from the hunk');
  assert.equal(withGaps(hunks, { path: 'f', content, expanded: new Map([['f@1', Infinity]]) })[0].type, 'ctx');
});

test('a file with nothing more to read has no expand rows, and no hunks are no rows', () => {
  assert.deepEqual(withGaps(hunks, { path: 'f', expandable: false }).map((r) => r.type), ['hunk', 'ctx', 'add', 'ctx']);
  assert.deepEqual(withGaps([], { path: 'f' }), []);
});
