// What the pull request view reads beside its push: each piece when the part of the push it follows moves, one at a time,
// and again after a failure (keyed-read.mjs); and the reads a person starts, whose late answer never lands under what
// they picked next: a range of commits, a failing check, a file's hidden lines after a push.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { keyedRead } from '../components/pr/keyed-read.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pr = fs.readFileSync(path.join(here, '../components/WorkspacePr.vue'), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Reads answered by hand, in whatever order a test wants. */
function answers() {
  const asked = [];

  return { asked, read: (...args) => new Promise((resolve, reject) => asked.push({ args, resolve, reject })) };
}

/** Top-level functions of the view, run over stubs of what they name. */
function viewWith(names, deps, lets = '') {
  const source = names.map((name) => {
    const at = pr.search(new RegExp(`\\n(async )?function ${ name }\\(`));

    assert.ok(at >= 0, name);

    return pr.slice(at + 1, pr.indexOf('\n}\n', at) + 3);
  }).join('\n');

  return new Function(...Object.keys(deps), `${ lets }\n${ stripTypeScriptTypes(source) }\nreturn { ${ names.join(', ') } };`)(...Object.values(deps));
}
const ref = (value) => ({ value });

test('a piece is read when its key moves, and not on a push that moved something else', async() => {
  const { asked, read } = answers();
  const taken = [];
  const follow = keyedRead(read, (got) => taken.push(got));

  follow('');
  assert.equal(asked.length, 0, 'an empty key has nothing to read');
  follow('a');
  asked[0].resolve('A');
  await tick();
  follow('a');
  assert.equal(asked.length, 1);
  follow('b');
  asked[1].resolve('B');
  await tick();
  assert.deepEqual(taken, ['A', 'B']);
});

test('pushes that come while one read is on its way are one read after it, so nothing lands out of order', async() => {
  const { asked, read } = answers();
  const taken = [];
  const follow = keyedRead(read, (got) => taken.push(got));

  follow('a');
  follow('b');
  follow('c');
  assert.equal(asked.length, 1);
  asked[0].resolve('A');
  await tick();
  assert.equal(asked.length, 2);
  asked[1].resolve('C');
  await tick();
  assert.deepEqual([taken, asked.length], [['A', 'C'], 2]);
});

test('a read that failed is made again on the next push, with the same key', async() => {
  const { asked, read } = answers();
  const taken = [];
  let failed = 0;
  const follow = keyedRead(read, (got) => taken.push(got), () => {
    failed += 1;
  });

  follow('a');
  asked[0].reject(new Error('503'));
  await tick();
  assert.deepEqual([failed, asked.length], [1, 1], 'not in a loop of its own');
  follow('a');
  asked[1].resolve('A');
  await tick();
  assert.deepEqual(taken, ['A']);
});

test('checks that went green and red again are other checks, read again though the count is the same', async() => {
  const { asked, read } = answers();
  const follow = keyedRead(read, () => {});

  follow('head:1');
  asked[0].resolve();
  await tick();
  follow('');
  assert.equal(asked.length, 1, 'nothing failing is nothing to read');
  follow('head:1');
  assert.equal(asked.length, 2);
});

/** The view's commit picker. */
function picker(read) {
  const page = {
    detail: ref({ commits: [{ sha: 'a' }, { sha: 'b' }, { sha: 'c' }] }), selectedShas: ref(new Set()), lastPicked: ref(null), rangeFiles: ref(null), combinedDiff: ref(true), rangeLoading: ref(false), number: ref(1), repo: ref('o/r'), said: [],
  };
  const { applySelection, selectAllCommits } = viewWith(['applySelection', 'drawRange', 'selectAllCommits'], {
    detail: page.detail, selectedShas: page.selectedShas, lastPicked: page.lastPicked, rangeFiles: page.rangeFiles, combinedDiff: page.combinedDiff, rangeLoading: page.rangeLoading, number: page.number, repo: page.repo, commitsDiff: read, toast: (text) => page.said.push(text),
  }, 'let rangeSeq = 0; let rangeShas = [];');

  return {
    ...page, selectAllCommits, pick(...shas) {
      page.selectedShas.value = new Set(shas);

      return applySelection();
    },
  };
}

test('of two picks of commits, the last is the diff on show, whichever answers last', async() => {
  const { asked, read } = answers();
  const view = picker(read);

  view.pick('a');
  view.pick('b');
  asked[1].resolve({ files: ['of b'], combined: true });
  await tick();
  asked[0].resolve({ files: ['of a'], combined: true });
  await tick();
  assert.deepEqual([view.rangeFiles.value, view.rangeLoading.value], [['of b'], false]);
});

test('All commits pressed while a range is read stays all commits', async() => {
  const { asked, read } = answers();
  const view = picker(read);

  view.pick('a');
  view.selectAllCommits();
  assert.equal(view.rangeLoading.value, false);
  asked[0].resolve({ files: ['of a'], combined: true });
  await tick();
  assert.equal(view.rangeFiles.value, null);
});

test('a range that could not be read leaves the last one drawn, and named', async() => {
  const { asked, read } = answers();
  const view = picker(read);

  view.pick('a');
  asked[0].resolve({ files: ['of a'], combined: true });
  await tick();
  view.pick('b');
  asked[1].reject(new Error('502'));
  await tick();
  assert.deepEqual([view.rangeFiles.value, [...view.selectedShas.value], view.rangeLoading.value], [['of a'], ['a'], false]);
  assert.match(view.said[0], /Could not load those commits: 502/);
});

test('a failing check\'s log is drawn under that check only', async() => {
  const { asked, read } = answers();
  const failureOpen = ref(null);
  const failureDetail = ref(null);
  const { openFailure } = viewWith(['openFailure'], {
    failureOpen, failureDetail, number: ref(1), repo: ref('o/r'), ciFailureDetail: read,
  });

  openFailure({ id: 1 });
  openFailure({ id: 2 });
  asked[1].resolve({ log: 'two' });
  await tick();
  asked[0].resolve({ log: 'one' });
  await tick();
  assert.deepEqual(failureDetail.value, { log: 'two' });
});

test('a file\'s hidden lines are read again at the head a push brought', async() => {
  const { asked, read } = answers();
  const head = ref('h1');
  const page = {
    number: ref(1), repo: ref('o/r'), contentRef: head, contentKey: (file) => `${ head.value }:${ file }`, fileContents: new Map(), expandedGaps: new Map(), GAP_CHUNK: 20, prFile: read, toast() {},
  };
  const { expandGap } = viewWith(['expandGap'], page);
  const press = async(text) => {
    const done = expandGap({ path: 'a.ts' }, { gapId: 'a.ts@1', count: 5 });

    asked[asked.length - 1]?.resolve(text);
    await done;
  };

  await press('old');
  await press('unused');
  assert.equal(asked.length, 1, 'read once a head');
  head.value = 'h2';
  await press('new');
  assert.deepEqual(asked.map((a) => a.args[2]), ['h1', 'h2']);
  assert.deepEqual(page.fileContents.get('h2:a.ts'), ['new']);
  assert.match(pr, /const contentRef = computed\(\(\) => \(rangeFiles\.value && rangeShas\[rangeShas\.length - 1\]\) \|\| detail\.value\?\.meta\?\.headSha \|\| ''\);/);
});

test('approving with no findings sends the words typed in its box', async() => {
  const sent = [];
  const { shipWithout } = viewWith(['shipWithout'], {
    approving: ref(false), ownPr: ref(false), number: ref(1), repo: ref('o/r'), findingsCount: ref(null), walkRef: ref(null), tab: ref('overview'), nextTick: async() => {}, requireSetup: async() => true,
    shipWithoutQuestion: () => ({}), askText: async() => 'Thanks', ask: async() => true, approveWithNothing: async(...args) => {
      sent.push(args);

      return { url: '' };
    }, finished() {}, toast() {}, shippedLine: () => '', load: async() => {},
  });

  await shipWithout();
  assert.deepEqual(sent, [[1, 'o/r', 'Thanks']]);
});

test('asking another reviewer leaves the person asked too, where the strip was not given their name', () => {
  const askedNow = ref(null);
  const amended = [];
  // On somebody else's pull request the sentence says "Your review is requested", so the strip leaves the person out.
  const { reviewersChanged } = viewWith(['reviewersChanged'], {
    askedNow, detail: ref({ meta: { reviewers: ['me', 'a'] } }), reviewerProps: ref({ asked: ['a'] }), reviewerError: ref('x'), number: ref(1), repo: ref('o/r'), amendPrReviewers: (...args) => amended.push(args),
  });

  reviewersChanged(['a', 'b']);
  assert.deepEqual(askedNow.value, ['a', 'b', 'me']);
  assert.deepEqual(amended, [[1, ['a', 'b', 'me'], 'o/r']]);
});
