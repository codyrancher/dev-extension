import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { LIVE_DONE_PLUGIN, LIVE_LIBRARY, LIVE_SERVE } from '../live-tool.mjs';
import { liveReloadStep } from '../live-reload.mjs';

test('liveReloadStep returns act: "css" when jsHash is unchanged and only cssHash changed', () => {
  const rec = (build) => ({ bound: { workspace: 'lte-live', removing: false }, plugin: 'present', build });

  const cssStep = liveReloadStep({
    active:         'live',
    wanted:         'live',
    running:        10,
    tried:          10,
    runningJsHash:  'aaaa1111aaaa1111',
    runningCssHash: 'bbbb2222bbbb2222',
    record:         rec({
      state: 'ok', build: 11, serving: 11, jsHash: 'aaaa1111aaaa1111', cssHash: 'cccc3333cccc3333', css: 'styles.cccc3333cccc3333.css',
    }),
  });

  assert.deepEqual(cssStep, {
    act: 'css', build: 11, building: false, css: 'styles.cccc3333cccc3333.css', cssHash: 'cccc3333cccc3333',
  });

  const jsStep = liveReloadStep({
    active:         'live',
    wanted:         'live',
    running:        10,
    tried:          10,
    runningJsHash:  'aaaa1111aaaa1111',
    runningCssHash: 'bbbb2222bbbb2222',
    record:         rec({
      state: 'ok', build: 11, serving: 11, jsHash: 'dddd4444dddd4444', cssHash: 'cccc3333cccc3333', css: 'styles.cccc3333cccc3333.css',
    }),
  });

  assert.deepEqual(jsStep, { act: 'reload', build: 11, building: false });

  // Missing hashes (older extension-live pod) safely fall back to full reload.
  const legacyStep = liveReloadStep({
    active:  'live',
    wanted:  'live',
    running: 10,
    tried:   10,
    record:  rec({ state: 'ok', build: 11, serving: 11 }),
  });

  assert.deepEqual(legacyStep, { act: 'reload', build: 11, building: false });
});

test('LiveDonePlugin hashes JS and CSS separately and writes content-hashed styles.<hash>.css', (t) => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'live-css-hmr-'));
  const dir = path.join(top, '.live');
  const mod = path.join(top, 'live-done-plugin.js');

  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(mod, LIVE_DONE_PLUGIN);

  const Plugin = createRequire(import.meta.url)(mod);
  const plugin = new Plugin({ dir, root: '' });
  const entryBuf = Buffer.from(`window["${ LIVE_LIBRARY }"] = { default: function () {} };\n`);

  const runBuild = (cssText, jsSuffix = '') => {
    const buf = Buffer.from(entryBuf.toString('utf8') + jsSuffix);
    const hooks = {};
    const comp = {
      options: { output: {} },
      webpack: { Compilation: { PROCESS_ASSETS_STAGE_REPORT: 0 } },
      hooks:   {
        watchRun:        { tap: (_, fn) => { hooks.start = fn; } },
        run:             { tap: () => {} },
        thisCompilation: { tap: (_, fn) => { hooks.compile = fn; } },
        done:            { tap: (_, fn) => { hooks.done = fn; } },
        failed:          { tap: () => {} },
      },
    };

    plugin.apply(comp);
    hooks.start();
    hooks.compile({
      hooks:     { processAssets: { tap: (_, fn) => fn() } },
      getAssets: () => [
        { name: `${ LIVE_LIBRARY }.umd.js`, source: { buffer: () => buf } },
        { name: `${ LIVE_LIBRARY }.css`, source: { buffer: () => Buffer.from(cssText) } },
      ],
    });
    hooks.done({ hasErrors: () => false, compilation: { warnings: [] } });

    return JSON.parse(fs.readFileSync(path.join(dir, 'current.json'), 'utf8'));
  };

  const b1 = runBuild('.a { color: red; }\n');
  const b2 = runBuild('.a { color: blue; }\n');
  const b3 = runBuild('.a { color: blue; }\n', '/* js edit */\n');

  assert.equal(b1.jsHash, b2.jsHash, 'CSS-only edit keeps jsHash identical');
  assert.notEqual(b1.cssHash, b2.cssHash, 'CSS edit changes cssHash');
  assert.match(b2.css, /^styles\.[0-9a-f]{16}\.css$/);
  assert.equal(fs.readFileSync(path.join(dir, 'files', b2.css), 'utf8'), '.a { color: blue; }\n');
  assert.notEqual(b2.jsHash, b3.jsHash, 'JS edit changes jsHash');
  assert.equal(b2.cssHash, b3.cssHash, 'JS-only edit keeps cssHash identical');
});

test('LIVE_SERVE wrapper exposes swapCss and swaps #dev-live-css without FOUC in live tabs only', () => {
  assert.doesNotMatch(LIVE_SERVE, /`|\$\{/, 'no backtick or template placeholder');
  // Evaluate HEAD directly in a minimal browser stub to verify live vs stable CSS behavior.
  const headStart = LIVE_SERVE.indexOf('const HEAD = [');
  const headEnd = LIVE_SERVE.indexOf("].join('\\n');", headStart) + "].join('\\n');".length;
  const LIBRARY = LIVE_LIBRARY;
  const HEAD = vm.runInNewContext(`${ LIVE_SERVE.slice(headStart, headEnd) }; HEAD;`, { LIBRARY });

  const makeDom = (wantLive) => {
    const links = [];
    const head = {
      appendChild(el) { el.parentNode = head; links.push(el); },
      insertBefore(el, ref) {
        el.parentNode = head;
        const i = links.indexOf(ref);

        if (i >= 0) {
          links.splice(i, 0, el);
        } else {
          links.push(el);
        }
      },
      removeChild(el) {
        const i = links.indexOf(el);

        if (i >= 0) {
          links.splice(i, 1);
        }
      },
    };
    const ctx = {
      location:       { search: wantLive ? '?dev-channel=live' : '' },
      sessionStorage: { getItem: () => null },
      document:       {
        currentScript: { src: 'https://rancher.test/proxy/entry.js' },
        head,
        getElementById: (id) => links.find((l) => l.id === id) || null,
        createElement:  (tag) => ({
          tag,
          id: '',
          rel: '',
          href: '',
          parentNode: null,
          getAttribute(k) { return this[k]; },
        }),
      },
      window: null,
    };

    ctx.window = ctx;
    ctx.__devLiveConfig = {
      build: 1, jsHash: 'aaaa1111aaaa1111', cssHash: 'bbbb2222bbbb2222', css: 'styles.bbbb2222bbbb2222.css',
    };
    vm.runInNewContext(`${ HEAD }\n})();`, ctx);

    return { ctx, links };
  };

  // Stable tab injects no stylesheet.
  const stable = makeDom(false);

  assert.equal(stable.links.length, 0);

  // Live tab injects initial stylesheet and swaps seamlessly on onload.
  const live = makeDom(true);

  assert.equal(live.links.length, 1);
  assert.equal(live.links[0].href, 'https://rancher.test/proxy/styles.bbbb2222bbbb2222.css');
  live.links[0].onload();
  assert.equal(live.links[0].id, 'dev-live-css');

  let swapped = false;

  live.ctx.__devLiveConfig.swapCss('styles.cccc3333cccc3333.css', () => { swapped = true; });
  assert.equal(live.links.length, 2, 'old stylesheet stays mounted until new one finishes loading');
  assert.equal(live.links[1].href, 'https://rancher.test/proxy/styles.cccc3333cccc3333.css');
  live.links[1].onload();
  assert.equal(swapped, true);
  assert.equal(live.links.length, 1, 'old stylesheet removed after new one loads');
  assert.equal(live.links[0].id, 'dev-live-css');
  assert.equal(live.links[0].href, 'https://rancher.test/proxy/styles.cccc3333cccc3333.css');
});
