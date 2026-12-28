// The Review tab (WorkspaceReview.vue): a read of the checkout is a command in its pod that takes seconds, so an answer
// can come after the reader picked another range or closed the dialog, and must do nothing then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const review = fs.readFileSync(path.join(here, '../components/WorkspaceReview.vue'), 'utf8');
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ref = (value) => ({ value });

function fn(name) {
  const at = review.search(new RegExp(`\\n(async )?function ${ name }\\(`));

  assert.ok(at >= 0, name);

  return review.slice(at + 1, review.indexOf('\n}\n', at) + 3);
}

/** The functions named, over `deps`. */
function run(names, deps) {
  return new Function(...Object.keys(deps), `let lastRead = ''; let deepenedHere = false;\n${ stripTypeScriptTypes(names.map(fn).join('\n')) }\nreturn { ${ names.join(', ') } };`)(...Object.values(deps));
}

function reader() {
  const asked = [];
  const page = {
    rangeKey: ref('|'), missing: ref(''), error: ref(''), files: ref([]), loading: ref(true), branch: ref(''), headSha: ref(''), defaultBase: ref(''), resolvedBase: ref(''), commits: ref([]), baseRef: ref(''), noBase: ref(null), untracked: ref(0), shallow: ref(''), fromId: ref('start'), toId: ref('tree'),
  };
  const { refresh } = run(['readChanges', 'refresh'], {
    ...page, props: { workspace: { name: 'w' } }, repo: ref('o/r'), dir: ref('/w'), baseSel: ref(''), headSel: ref(''), BRANCH_START: 'start', WORKING_TREE: 'tree', range: ref({ from: [], to: [] }),
    readInWorkspace: () => new Promise((resolve, reject) => asked.push({ resolve, reject })), changeScript: () => '', parseChange: (out) => ({ files: [{ path: out }], diffText: out }), fetchHistory() {}, forgetStale() {}, nextTick() {}, restoreScroll() {}, loadConversations: async() => {},
  });

  return { ...page, asked, refresh };
}

test('the change of a range the reader has left is not drawn under the one they picked, whichever answers last', async() => {
  const view = reader();

  view.refresh();
  view.rangeKey.value = 'abc|';
  view.refresh();
  view.asked[0].resolve('old');
  await tick();
  assert.deepEqual([view.files.value, view.loading.value], [[], true], 'still reading theirs');
  view.asked[1].resolve('new');
  await tick();
  assert.deepEqual([view.files.value, view.loading.value], [[{ path: 'new' }], false]);

  view.refresh();
  view.rangeKey.value = 'def|';
  view.asked[2].reject(new Error('the pod went away'));
  await tick();
  assert.equal(view.missing.value, '', 'nor its failure');
});

test('what a press could not do is said until it is closed, not until the next poll', async() => {
  const view = reader();

  view.error.value = 'Could not send';
  view.refresh();
  view.asked[0].resolve('x');
  await tick();
  assert.equal(view.error.value, 'Could not send');
  assert.match(review, /v-if="error"\n\s+color="error"\n\s+:label="error"\n\s+:closable="true"\n\s+@close="error = ''"/);
});

test('hidden lines read for a range or a patch that has moved on are not put among the new ones', async() => {
  for (const moved of ['range', 'patch', '']) {
    const rangeKey = ref('|');
    const contents = new Map();
    const file = { path: 'a.ts', patch: 'one' };
    let answer;
    const { expandGap } = run(['expandGap'], {
      rangeKey, contents, expanded: new Map(), GAP_CHUNK: 20, toast() {}, readFile: () => new Promise((resolve) => {
        answer = resolve;
      }), viewOf: () => ({ file: moved === 'patch' ? { ...file, patch: 'two' } : file }),
    });
    const done = expandGap({ file, rows: [{ gapId: 'a.ts@1' }] }, 0);

    if (moved === 'range') {
      rangeKey.value = 'abc|';
    }
    answer('line');
    await done;
    assert.equal(contents.has('a.ts'), !moved, moved || 'neither');
  }
});

test('closing the dialog while it is first read leaves no poll of the pod behind', async() => {
  const at = review.indexOf('onMounted(async() => {');
  const mounted = review.slice(at, review.indexOf('\n});\n', at) + 5);
  const unmount = review.slice(review.indexOf('onBeforeUnmount(() => {'), review.indexOf('\n});\n', review.indexOf('onBeforeUnmount(() => {')) + 5);
  let mount;
  let leave;
  let beats = 0;
  let answer;

  new Function('onMounted', 'onBeforeUnmount', 'nextTick', 'openLayer', 'onKey', 'window', 'saveView', 'repo', 'workspaceRepo', 'store', 'props', 'refresh', 'everyWhileShown', 'REFRESH_MS', 'updateActive', 'viewSaver', `let closeLayer = () => {}; let stopBeat = null; let gone = false; let searchTimer = null; let spyFrame = 0;\n${ mounted }\n${ unmount }`)(
    (run) => (mount = run), (run) => (leave = run), async() => {}, () => () => {}, () => {}, { addEventListener() {}, removeEventListener() {} }, () => {}, ref(''), async() => 'o/r', {}, { workspace: {} }, () => new Promise((resolve) => {
      answer = resolve;
    }), () => {
      beats += 1;

      return () => {
        beats -= 1;
      };
    }, 1, () => {}, { cancel() {} },
  );
  const done = mount();

  await tick();
  leave();
  answer();
  await done;
  assert.equal(beats, 0);
});
