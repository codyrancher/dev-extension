// Phase 4 (C4.2): design/narrow.ts — covers isNarrow(), onNarrowChange() subscribe/unsubscribe,
// useNarrow() reactive lifecycle cleanup, and component migration invariants.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRenderer, defineComponent, h } from 'vue';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function createFakeMedia(initial = false) {
  const listeners = new Set();
  const mql = {
    matches: initial,
    addEventListener(type, fn) {
      if (type === 'change') {
        listeners.add(fn);
      }
    },
    removeEventListener(type, fn) {
      if (type === 'change') {
        listeners.delete(fn);
      }
    },
    emit(matches) {
      mql.matches = matches;
      for (const fn of [...listeners]) {
        fn({ matches });
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };

  return mql;
}

async function importNarrowWithMedia(mql, tag) {
  const prevWindow = globalThis.window;

  globalThis.window = mql ? { matchMedia: () => mql } : undefined;
  try {
    const url = `${ pathToFileURL(path.join(PKG, 'design', 'narrow.ts')).href }?case=${ tag }`;

    return await import(url);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
}

function createNoopRenderer() {
  const noop = () => {};

  return createRenderer({
    patchProp:       noop,
    insert:          noop,
    remove:          noop,
    createElement:   (tag) => ({ tag }),
    createText:      (text) => ({ text }),
    createComment:   (text) => ({ comment: text }),
    setText:         noop,
    setElementText:  noop,
    parentNode:      () => null,
    nextSibling:     () => null,
  });
}

test('isNarrow() and onNarrowChange() reflect matchMedia state and unsubscribe cleanly', async() => {
  const mql = createFakeMedia(true);
  const { isNarrow, onNarrowChange } = await importNarrowWithMedia(mql, 'basic');

  assert.equal(isNarrow(), true);

  const seen = [];
  const stop = onNarrowChange((now) => seen.push(now));

  assert.equal(mql.listenerCount(), 1);

  mql.emit(false);
  assert.equal(isNarrow(), false);
  assert.deepEqual(seen, [false]);

  mql.emit(true);
  assert.equal(isNarrow(), true);
  assert.deepEqual(seen, [false, true]);

  stop();
  assert.equal(mql.listenerCount(), 0);

  mql.emit(false);
  assert.deepEqual(seen, [false, true], 'no notifications after unsubscribe');
});

test('isNarrow() safely returns false when window.matchMedia is absent', async() => {
  const { isNarrow, onNarrowChange } = await importNarrowWithMedia(null, 'no-window');

  assert.equal(isNarrow(), false);
  const stop = onNarrowChange(() => {
    throw new Error('should not fire');
  });

  assert.equal(typeof stop, 'function');
  stop();
});

test('useNarrow() initializes synchronously, tracks changes while mounted, and cleans up on unmount', async() => {
  const mql = createFakeMedia(true);
  const { useNarrow } = await importNarrowWithMedia(mql, 'composable');
  const renderer = createNoopRenderer();

  let exposed = null;
  let initialInSetup = null;

  const Host = defineComponent({
    setup() {
      const narrow = useNarrow();

      initialInSetup = narrow.value;
      exposed = narrow;

      return () => h('div', String(narrow.value));
    },
  });

  const app = renderer.createApp(Host);

  app.mount({ tag: 'root' });

  assert.equal(initialInSetup, true, 'initial value decided synchronously in setup() before first frame');
  assert.equal(exposed.value, true);
  assert.equal(mql.listenerCount(), 1, 'listener attached on mount');

  mql.emit(false);
  assert.equal(exposed.value, false, 'updates reactively when viewport widens');

  mql.emit(true);
  assert.equal(exposed.value, true, 'updates reactively when viewport narrows');

  app.unmount();
  assert.equal(mql.listenerCount(), 0, 'listener removed on unmount');

  mql.emit(false);
  assert.equal(exposed.value, true, 'no further updates after unmount');
});

test('C4.2 migration invariants: <script setup> callers use useNarrow() and HomeFrame avoids dual import', () => {
  for (const file of [
    'components/WorkspaceReview.vue',
    'components/pr/ThreadCard.vue',
    'components/code/CodeDiscussion.vue',
    'components/WorkspacePr.vue',
  ]) {
    const src = read(file);

    assert.match(src, /\buseNarrow\b/, `${ file } uses useNarrow()`);
    assert.doesNotMatch(src, /\bonNarrowChange\b/, `${ file } has no manual onNarrowChange boilerplate`);
  }

  const homeFrame = read('components/home/HomeFrame.vue');

  assert.match(homeFrame, /import \{ NarrowMixin \} from '\.\.\/\.\.\/design\/narrow';/);
  assert.doesNotMatch(homeFrame, /\bisNarrow\b/, 'HomeFrame does not import isNarrow alongside NarrowMixin');
  assert.match(homeFrame, /created\(\)\s*\{[\s\S]*?this\.reserve\s*=[\s\S]*?this\.narrow/, 'HomeFrame initializes reserve in created() after NarrowMixin data merges');
});
