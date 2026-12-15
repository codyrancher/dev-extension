import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

async function loadNowModule(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-ext-now-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const unmounts = [];
  const watchers = [];

  fs.writeFileSync(path.join(dir, 'vue.mjs'), `
    export function ref(initial) {
      let val = initial;
      const subs = new Set();
      return {
        get value() { return val; },
        set value(v) { val = v; for (const fn of subs) fn(v); },
        __subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      };
    }
    export function onBeforeUnmount(fn) {
      globalThis.__nowVue.unmounts.push(fn);
    }
    export function watch(source, cb, opts = {}) {
      const read = typeof source === 'function' ? source : () => source.value;
      if (opts.immediate) cb(read());
      if (source && typeof source.__subscribe === 'function') {
        source.__subscribe((v) => cb(v));
      } else {
        globalThis.__nowVue.watchers.push({ read, cb });
      }
    }
  `);

  const src = stripTypeScriptTypes(read('now.ts')).replace("'vue'", "'./vue.mjs'");

  fs.writeFileSync(path.join(dir, 'now.mjs'), src);

  globalThis.__nowVue = { unmounts, watchers };
  t.after(() => {
    delete globalThis.__nowVue;
  });

  const timers = new Map();
  let nextId = 1;
  const created = [];
  const cleared = [];

  const origSet = globalThis.setInterval;
  const origClear = globalThis.clearInterval;

  globalThis.setInterval = (fn, ms) => {
    const id = nextId++;

    timers.set(id, { fn, ms });
    created.push({ id, ms });

    return id;
  };
  globalThis.clearInterval = (id) => {
    cleared.push(id);
    timers.delete(id);
  };

  t.after(() => {
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
  });

  const mod = await import(`${ pathToFileURL(path.join(dir, 'now.mjs')).href }?t=${ Date.now() }-${ Math.random() }`);
  const vue = await import(pathToFileURL(path.join(dir, 'vue.mjs')).href);

  return {
    mod,
    vue,
    timers,
    created,
    cleared,
    unmounts,
    watchers,
    tickAll: () => {
      for (const { fn } of [...timers.values()]) {
        fn();
      }
    },
  };
}

test('now.ts shares one interval per bucket and clears it when refcount hits zero', async(t) => {
  const { mod, timers, created, cleared, tickAll } = await loadNowModule(t);

  const a = mod.acquireNow(1000);
  const b = mod.acquireNow(1000);
  const ticks = [];
  const stopC = mod.subscribeNow(1000, (ts) => ticks.push(ts));

  // All three 1000ms consumers share one interval.
  assert.equal(created.length, 1);
  assert.equal(created[0].ms, 1000);
  assert.equal(a.now, b.now);

  // Different interval creates a separate bucket.
  const slow = mod.acquireNow(30_000);

  assert.equal(created.length, 2);
  assert.equal(created[1].ms, 30_000);

  tickAll();
  assert.equal(ticks.length, 1);

  // Releasing a (twice — idempotent) and b still leaves stopC active.
  a.release();
  a.release();
  b.release();
  assert.equal(cleared.length, 0);
  assert.equal(timers.size, 2);

  // Releasing the last 1000ms consumer clears the 1000ms interval.
  stopC();
  stopC();
  assert.deepEqual(cleared, [created[0].id]);
  assert.equal(timers.size, 1);

  // Releasing the 30s consumer clears the 30s interval.
  slow.release();
  assert.deepEqual(cleared, [created[0].id, created[1].id]);
  assert.equal(timers.size, 0);
});

test('now.ts useNow() gates interval acquisition on active ref and cleans up on unmount', async(t) => {
  const { mod, vue, timers, created, cleared, unmounts, tickAll } = await loadNowModule(t);

  const active = vue.ref(false);
  const now = mod.useNow(1000, active);

  // Starts inactive -> no interval created.
  assert.equal(created.length, 0);
  assert.equal(typeof now.value, 'number');

  // Flipping active to true starts the interval.
  active.value = true;
  assert.equal(created.length, 1);
  assert.equal(timers.size, 1);

  tickAll();
  assert.equal(typeof now.value, 'number');

  // Flipping active to false releases the interval.
  active.value = false;
  assert.equal(cleared.length, 1);
  assert.equal(timers.size, 0);

  // Flipping back to true acquires a fresh interval, and unmount clears it.
  active.value = true;
  assert.equal(created.length, 2);
  assert.equal(timers.size, 1);

  for (const fn of unmounts) {
    fn();
  }
  assert.equal(cleared.length, 2);
  assert.equal(timers.size, 0);
});

test('now.ts calls setInterval and clearInterval directly (Chrome host-function rule)', () => {
  const src = read('now.ts');

  assert.doesNotMatch(src, /\.\s*(setInterval|clearInterval)\b/, 'must not call setInterval/clearInterval as object properties');
  assert.match(src, /\bsetInterval\s*\(/);
  assert.match(src, /\bclearInterval\s*\(/);
});
