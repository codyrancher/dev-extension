// A comment on a line of some commits' own diff is posted by its number in the pull request's, so only a pick that
// counts as the pull request does opens a composer: any other put the comment, in public, on a line nobody picked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

import { rangeCountsAsWhole } from '../review-anchors.mjs';

const source = fs.readFileSync(new URL('../components/WorkspacePr.vue', import.meta.url), 'utf8');
const fnOf = (head) => source.slice(source.indexOf(head), source.indexOf('\n}\n', source.indexOf(head)) + 2);
const commits = [{ sha: 'one' }, { sha: 'two' }, { sha: 'three' }];

/** The view's own onPick and lineClick over a range of commits: what they open, and what they say instead. */
function view(shas, combined = true) {
  const said = [];
  const composer = { value: null };
  const code = ts.transpileModule(`${ fnOf('function onPick(') }\n${ fnOf('function lineClick(') }`, { compilerOptions: { target: 'esnext' } }).outputText;
  const onPick = new Function('composer', 'detail', 'rangeFiles', 'combinedDiff', 'rangeShas', 'rangeCountsAsWhole', 'toast', `${ code }\nreturn onPick;`)(
    composer, { value: { commits, meta: { headSha: 'three' } } }, { value: shas && [] }, { value: combined }, shas || [], rangeCountsAsWhole, (text) => said.push(text),
  );

  return {
    composer, said, pick: (rows, range = [0, rows.length - 1], extend = false) => onPick('a.js', { rows: rows.map((row) => ({ row })) }, range, { extend }),
  };
}

const removed = { oldN: 4, newN: null };
const added = { oldN: null, newN: 9 };

test('a removed line of the last commits alone opens no composer, and says where to comment on it', () => {
  const since = view(['two', 'three']);

  since.pick([removed]);
  assert.deepEqual([since.composer.value, since.said], [null, ['Choose All commits to comment on this line.']]);
  since.pick([removed, removed], [0, 1], true);
  assert.equal(since.said.length, 2, 'said once for a run of lines');
  since.pick([added]);
  assert.deepEqual(since.composer.value, { path: 'a.js', side: 'RIGHT', line: 9, startLine: null }, 'they end at the head');
});

test('the first commits take a comment on a removed line alone', () => {
  const early = view(['one', 'two']);

  early.pick([added]);
  assert.equal(early.composer.value, null);
  early.pick([removed]);
  assert.equal(early.composer.value.line, 4);
});

test('commits drawn one patch after another take none, and the whole pull request takes both', () => {
  const apart = view(['one', 'three'], false);

  apart.pick([added]);
  apart.pick([removed]);
  assert.deepEqual([apart.composer.value, apart.said.length], [null, 2]);

  const all = view(null);

  all.pick([removed]);
  assert.equal(all.composer.value.side, 'LEFT');
  all.pick([added]);
  assert.equal(all.composer.value.side, 'RIGHT');
  assert.deepEqual(all.said, []);
});
