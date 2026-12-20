// The one way a Workbench layer goes back through history (history-entry.mjs): historyEntryBack, which never goes below
// the entry of the page the layers are over, and historyEntryWhenStill, which holds a layer's push until the Backs on
// their way have landed.
//
// Under Workbench's first entry is the Rancher login page a GitHub sign-in leaves, and a Back that reached it read as
// being logged out (2026-12-16 and 2026-12-17). history.back() is a task and history.state the entry it leaves until it
// lands, so the layers counted wrong whenever two closed in one tick; the guard counts the layer entries each entry
// stands on (`devLayers`) against the Backs already on their way, and where the browser can say (the Navigation API),
// refuses a Back onto another page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HISTORY_ENTRY_BACK_MS, historyEntryBack, historyEntryBacksAway, historyEntryDepth, historyEntryIs,
  historyEntryLandsHere, historyEntryMark, historyEntryOnlyOwn, historyEntryOwner, historyEntryState, historyEntryStepOff,
  historyEntryTop, historyEntryWhenStill,
} from '../history-entry.mjs';

/** A window: listeners in the order a browser calls them at the target (capture first), and its popstate. */
function fakeWindow(navigation = null) {
  const listeners = [];

  return {
    navigation,
    addEventListener(type, fn, capture = false) {
      listeners.push({ type, fn, capture: !!capture });
    },
    removeEventListener(type, fn) {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn);

      if (at >= 0) {
        listeners.splice(at, 1);
      }
    },
    /** How many listeners of `type` it has. */
    count(type) {
      return listeners.filter((l) => l.type === type).length;
    },
    pop() {
      for (const l of [...listeners.filter((x) => x.capture), ...listeners.filter((x) => !x.capture)]) {
        if (l.type === 'popstate') {
          l.fn();
        }
      }
    },
  };
}

/** A tab's history over the login page: pushState at once, each Back a task from wherever the one before landed. */
function fakeHistory(win) {
  const entries = [{ doc: 'login', state: null }, { doc: 'page', state: { position: 1 } }];
  let at = 1;
  const tab = {
    left: false,
    backs: 0,
    get state() {
      return tab.left ? null : entries[at].state;
    },
    get above() {
      return at - 1;
    },
    pushState(state) {
      entries.splice(at + 1);
      entries.push({ doc: 'page', state });
      at += 1;
    },
    back() {
      tab.backs += 1;
      setTimeout(() => {
        if (tab.left) {
          return;
        }
        at -= 1;
        if (entries[at].doc !== 'page') {
          tab.left = true;

          return;
        }
        win.pop();
      }, 0);
    },
  };

  return tab;
}

const task = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page with `layers` layer entries pushed over it, each by the guard's own state. */
function page(layers = 0, navigation = null) {
  const win = fakeWindow(navigation);
  const history = fakeHistory(win);
  const env = { win, history };

  for (let n = 0; n < layers; n++) {
    history.pushState(historyEntryState(history.state, `layer${ n }`, historyEntryMark()));
  }

  return { win, history, env };
}

test('an entry counts the layer entries it stands on, and says whose it is', () => {
  const one = historyEntryState({ position: 2 }, 'a', 'a:1');
  const two = historyEntryState(one, 'b', 'b:1');

  assert.equal(historyEntryDepth({ position: 2 }), 0, 'a page\'s own entry, as vue-router pushes it');
  assert.equal(historyEntryDepth(one), 1);
  assert.equal(historyEntryDepth(two), 2);
  assert.equal(historyEntryTop(two), 'b');
  assert.equal(historyEntryTop(one), 'a');
  assert.equal(historyEntryTop({ devLayerTop: 'a' }), '', 'no count, no layer');
  assert.equal(historyEntryDepth(null), 0);
  assert.equal(historyEntryDepth({ devLayers: -1 }), 0);
  assert.equal(historyEntryDepth({ devLayers: 1.5 }), 0);
  assert.equal(historyEntryDepth({ devLayers: '2' }), 2, 'as history keeps it');
  assert.ok(historyEntryIs(two, 'a', 'a:1'), 'the marks under it come along');
});

test('a Back from a page\'s own entry is refused: nothing under it is Workbench\'s to go to', async() => {
  const { history, env } = page(0);

  assert.equal(historyEntryBack(env), false);
  await task();
  assert.equal(history.backs, 0);
  assert.equal(history.left, false);
});

test('Backs asked for in one tick are counted against the entries under them: two layers, two Backs, never a third', async() => {
  const { history, env } = page(2);

  assert.equal(historyEntryBack(env), true);
  assert.equal(historyEntryBack(env), true, 'history.state is still the top entry, and one Back is on its way');
  assert.equal(historyEntryBack(env), false, 'the third would leave the page');
  assert.equal(historyEntryBacksAway(env), 2);
  await task();
  await task();
  assert.equal(history.backs, 2);
  assert.equal(history.above, 0);
  assert.equal(history.left, false);
  assert.equal(historyEntryBacksAway(env), 0, 'each landing counted off');
  assert.equal(historyEntryBack(env), false, 'and from the page\'s own entry, none');
});

test('a Back that never lands stops counting after a while', async() => {
  const win = fakeWindow();
  const history = {
    state: historyEntryState(historyEntryState(null, 'a', 'a:1'), 'b', 'b:1'),
    backs: 0,
    back() {
      this.backs += 1;
    },
  };
  const env = { win, history };

  assert.equal(historyEntryBack(env), true);
  assert.equal(historyEntryBack(env), true);
  assert.equal(historyEntryBack(env), false);
  await task(HISTORY_ENTRY_BACK_MS + 50);
  assert.equal(historyEntryBacksAway(env), 0);
  assert.equal(historyEntryBack(env), true, 'counted again from what history says');
});

/** The Navigation API's view of the tab: the login page, then `pages`, the last of them current. */
function navigation(pages) {
  const entries = [{ url: 'https://rancher.test/dashboard/auth/login', sameDocument: false }, ...pages]
    .map((e, index) => ({ ...e, index }));

  return { entries: () => entries, currentEntry: entries[entries.length - 1] };
}

const HERE = 'https://rancher.test/dashboard/dev/c/_/my-work';

test('where the browser can say, a Back onto another page is refused even when the count would allow it', () => {
  // An entry that says it stands on a layer entry, with the login page under it (a layer's state copied onto a page's
  // own entry, say): the count allows a Back, the browser does not.
  const win = fakeWindow(navigation([{ url: HERE, sameDocument: true }]));
  const history = {
    state: historyEntryState(null, 'a', 'a:1'),
    backs: 0,
    back() {
      this.backs += 1;
    },
  };

  assert.equal(historyEntryLandsHere(win, 0), false, 'the login page is under it');
  assert.equal(historyEntryBack({ win, history }), false);
  assert.equal(history.backs, 0);
});

test('the Navigation API allows this page, or this address loaded again, and nothing else', () => {
  const same = fakeWindow(navigation([{ url: HERE, sameDocument: true }, { url: HERE, sameDocument: true }]));
  const reloaded = fakeWindow(navigation([{ url: HERE, sameDocument: false }, { url: HERE, sameDocument: true }]));
  const other = fakeWindow(navigation([{ url: 'https://rancher.test/dashboard/home', sameDocument: false }, { url: HERE, sameDocument: true }]));
  const first = fakeWindow(navigation([{ url: HERE, sameDocument: true }]));

  assert.equal(historyEntryLandsHere(same, 0), true);
  assert.equal(historyEntryLandsHere(reloaded, 0), true, 'a reload keeps a layer\'s entry and the page\'s under it');
  assert.equal(historyEntryLandsHere(other, 0), false, 'another page of Rancher\'s');
  assert.equal(historyEntryLandsHere(first, 0), false, 'the login page');
  assert.equal(historyEntryLandsHere(same, 1), false, 'one Back already on its way: the next lands on the login page');
  assert.equal(historyEntryLandsHere(fakeWindow(null), 3), true, 'a browser that cannot say is left to the count');
  assert.equal(historyEntryLandsHere(fakeWindow({ entries: () => [], currentEntry: { index: 0 } }), 0), false, 'nothing under it');
});

test('a layer that opens while Backs are on their way pushes once they have landed, after the pop\'s own listeners', async() => {
  const { win, history, env } = page(2);
  const order = [];

  assert.equal(historyEntryWhenStill(() => order.push('now'), env), true, 'nothing on its way: at once');
  historyEntryBack(env);
  historyEntryBack(env);
  win.addEventListener('popstate', () => order.push(`pop ${ history.above }`));
  assert.equal(historyEntryWhenStill(() => {
    order.push(`push ${ history.above }`);
    history.pushState(historyEntryState(history.state, 'drawer', 'drawer:1'));
  }, env), false);
  await task();
  await task();
  await task();
  assert.deepEqual(order, ['now', 'pop 1', 'pop 0', 'push 0']);
  assert.equal(history.above, 1, 'its entry stands on the page, not on an entry the Backs took');
  assert.equal(historyEntryDepth(history.state), 1);
});

test('what waits for a Back waits for one a pop\'s own listener starts as well (a step off an entry nobody owns)', async() => {
  const { win, history, env } = page(3);
  const order = [];
  let stepped = false;

  historyEntryBack(env);
  win.addEventListener('popstate', () => {
    order.push(`pop ${ history.above }`);
    if (!stepped) {
      stepped = true;
      historyEntryBack(env);
    }
  });
  assert.equal(historyEntryWhenStill(() => {
    order.push(`push ${ history.above }`);
    history.pushState(historyEntryState(history.state, 'drawer', 'drawer:2'));
  }, env), false);
  for (let i = 0; i < 6; i++) {
    await task();
  }
  assert.deepEqual(order, ['pop 2', 'pop 1', 'push 1'], 'after the step off has landed too');
  assert.equal(history.above, 2);
});

test('no Workbench code goes back through history but through the guard, and every entry it pushes is counted', async() => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', 'tests', 'e2e', 'dist', 'dist-pkg', '.shelf'].includes(entry.name)) {
        continue;
      }
      const at = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(at);
      } else if (/\.(vue|ts|mjs|js)$/.test(entry.name) && !/\.generated\./.test(entry.name)) {
        files.push(at);
      }
    }
  };

  walk(root);
  assert.ok(files.length > 100, 'the package\'s sources');
  const backs = [];
  const pushes = [];

  for (const file of files) {
    const rel = path.relative(root, file);
    const text = fs.readFileSync(file, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '');

    if (rel === 'history-entry.mjs') {
      continue;
    }
    for (const m of text.matchAll(/\b(?:history|\$router|router\(\)\??)\.(?:back|go|forward)\s*\(/g)) {
      backs.push(`${ rel }: ${ m[0] }`);
    }
    for (const m of text.matchAll(/\bhistory\.pushState\(([^;]*)\)/g)) {
      if (!/historyEntryState\(/.test(m[1])) {
        pushes.push(`${ rel }: ${ m[0].slice(0, 80) }`);
      }
    }
  }
  assert.deepEqual(backs, [], 'every Back is historyEntryBack');
  assert.deepEqual(pushes, [], 'every entry is historyEntryState\'s, so it counts the layer entries under it');
});

test('an entry only its own layer takes: another layer\'s Back through it is refused, and its own is taken', async() => {
  // The phone's nav goes in on the press over the layers the press closes; one of those going back through the nav's
  // entry took it, and the nav with it.
  historyEntryOnlyOwn('guardNav');
  const { history, env } = page(1);

  history.pushState(historyEntryState(history.state, 'guardNav', historyEntryMark('nav')));
  assert.equal(historyEntryBack(env), false, 'the layer under it closes without a Back');
  assert.equal(historyEntryBack({ ...env, key: 'layer0' }), false, 'whichever layer asks');
  await task();
  assert.equal(history.backs, 0);
  assert.equal(history.above, 2, 'its entry is left under the nav\'s');
  assert.equal(historyEntryBack({ ...env, key: 'guardNav' }), true, 'the nav\'s own Back');
  await task();
  assert.equal(history.above, 1);
  assert.equal(historyEntryBack(env), true, 'and an entry that is not the nav\'s, as before');
  await task();
  assert.equal(history.above, 0);
  assert.equal(history.left, false);
});

test('a pop that lands on a layer\'s entry nobody up holds steps off it; one held, or of a key with no owner, stays', async() => {
  const { win, history, env } = page(0);
  const held = new Set();

  historyEntryOwner('guardList', (m) => held.has(m), env);
  const listening = win.count('popstate');

  historyEntryOwner('guardList', (m) => held.has(m), env);
  historyEntryOwner('guardOwnerless', () => false, env);
  assert.equal(win.count('popstate'), listening, 'pops heard once for the history, however many owners');
  const list = historyEntryMark('list');

  history.pushState(historyEntryState(history.state, 'guardList', list));
  held.add(list);
  history.pushState(historyEntryState(history.state, 'guardOther', historyEntryMark('other')));
  history.pushState(historyEntryState(history.state, 'guardList', historyEntryMark('list')));
  history.pushState(historyEntryState(history.state, 'guardOther', historyEntryMark('other')));
  assert.equal(history.above, 4);
  assert.equal(historyEntryStepOff(env), false, 'a key no layer owns is left to its own step off');

  // Back lands on a list entry nobody holds: off it, once, onto the next.
  history.back();
  await task();
  await task();
  assert.equal(history.above, 2, 'stepped off the one nobody holds');
  assert.equal(history.backs, 2, 'the Back, and one step off');
  // Back again lands on the held one: it stays.
  history.back();
  await task();
  await task();
  assert.equal(history.above, 1);
  assert.equal(history.backs, 3, 'nothing more: the list is up');
  assert.equal(historyEntryStepOff(env), false);
  held.delete(list);
  assert.equal(historyEntryStepOff(env), true, 'and once its list has gone, off it');
  await task();
  assert.equal(history.above, 0);
  assert.equal(history.left, false);
});

test('a step off waits for a Back on its way, and is taken from where it lands', async() => {
  const { history, env } = page(0);
  const held = new Set();
  const list = historyEntryMark('held');

  historyEntryOwner('guardHeld', (m) => held.has(m), env);
  history.pushState(historyEntryState(history.state, 'guardHeld', list));
  held.add(list);
  history.pushState(historyEntryState(history.state, 'guardHeld', historyEntryMark('stale')));
  history.pushState(historyEntryState(history.state, 'guardHeld', historyEntryMark('stale')));
  // Two Backs of a layer's in one tick: the first lands on an entry nobody holds, the second goes on to the held one. A
  // step off from the first landing would have gone on past it too.
  assert.equal(historyEntryBack(env), true);
  assert.equal(historyEntryBack(env), true);
  for (let i = 0; i < 6; i++) {
    await task();
  }
  assert.equal(history.backs, 2, 'the two Backs, and no step off: they landed on the held one');
  assert.equal(history.above, 1);
  assert.equal(history.left, false);
});

