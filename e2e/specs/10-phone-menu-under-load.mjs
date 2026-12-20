// 10: The phone's ☰, then Back, under load. A slow phone (its CPU throttled 4x to 20x) on a slow network, round after
// round over each kind of layer, and on a page still loading. The nav is drawn on the press, and its history entry has
// to be in by then too: without it, the Back that closes the nav leaves Workbench for the page under its first entry,
// which after a GitHub sign-in is Rancher's login page ("Log in again to continue."). On 2026-12-18 a capture under load
// pressed ☰ while the page was still loading: the nav opened with no entry, and Back left Workbench.
//
// Each round presses ☰, waits a while once the nav is drawn (or not at all: Back pressed with ☰), presses the browser's
// Back, and checks that the tab is still on Workbench, where it should be in history, with the nav closed and only what
// stays under the nav still up. The network is DevTools' Slow 4G throughout. The design review's own recipe is a kind of
// its own: CPU 6x, ☰ within 2 s of the page's load, ten tries at least. E2E_LOAD_ROUNDS (rounds a kind, default 8),
// E2E_LOAD_RATES (the CPU throttling rates, default 4,8,12,20) and E2E_LOAD_KINDS (a pattern for the kinds' names) scale
// it.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';
import { LAYERS, MOVING, OPEN_CONNECT } from './01-shell-nav.mjs';

export const name = '10-phone-menu-under-load';

const ROUNDS = Math.max(1, Number(process.env.E2E_LOAD_ROUNDS || 8));
const RATES = String(process.env.E2E_LOAD_RATES || '4,8,12,20').split(',').map(Number).filter((n) => n >= 1);
const ONLY = process.env.E2E_LOAD_KINDS ? new RegExp(process.env.E2E_LOAD_KINDS, 'i') : null;
// How long after the nav is drawn Back is pressed: -1 is with ☰, before the nav is drawn.
const WAITS = process.env.E2E_LOAD_WAITS ? String(process.env.E2E_LOAD_WAITS).split(',').map(Number) : [-1, 0, 80, 300, 900];
// DevTools' Slow 4G: 562.5 ms of latency, 1.44 Mbit/s down, 675 kbit/s up.
const SLOW = {
  offline: false, latency: 562.5, downloadThroughput: 180_000, uploadThroughput: 84_375,
};
const FAST = {
  offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
};
const TOKEN = 'ghp_exampleNotARealToken0000000000000';
const TRACE = `(() => {
  const log = window.__e2eHistory = [];
  const t0 = performance.now();
  const top = () => String(history.state?.devLayerTop || '-');
  const from = () => String(new Error().stack || '').split('\\n').slice(3, 5).map((l) => l.trim().replace(/^at /, '').replace(/https?:[^ )]*\\//, '')).join(' < ');
  const note = (what) => { log.push(Math.round(performance.now() - t0) + ' ' + what + ' -> ' + top() + ' @ ' + from()); if (log.length > 80) log.shift(); if (location.pathname.startsWith('/dashboard/')) { try { sessionStorage.setItem('e2eHistory', JSON.stringify(log)); } catch {} } };
  for (const name of ['pushState', 'replaceState', 'back', 'go', 'forward']) {
    const real = History.prototype[name];
    History.prototype[name] = function(...args) { const out = real.apply(this, args); note(name + (name === 'go' ? '(' + args[0] + ')' : '')); return out; };
  }
  addEventListener('popstate', () => note('popstate'), true);
  // Presses on ☰ the page has handled: a capture listener runs in the press's own task, before ☰'s own handler.
  window.__e2eToggles = 0;
  addEventListener('click', (e) => { if (e.target?.closest?.('[data-testid="dev-drawer-toggle"]')) window.__e2eToggles += 1; }, true);
  const what = (e) => (e.target?.closest?.('[data-testid]')?.getAttribute('data-testid') || e.target?.tagName || '?');
  addEventListener('pointerdown', (e) => note('pointerdown ' + what(e)), true);
  addEventListener('click', (e) => note('click ' + what(e) + (document.querySelector('[data-testid="dev-drawer-toggle"]') ? '' : ' (no ☰)')), true);
  addEventListener('pageshow', (e) => note('pageshow ' + location.pathname + (e.persisted ? ' (bfcache)' : '')), true);
})();`;

export async function run(ctx) {
  const { page, baseUrl, channel } = ctx;
  const origin = new URL(baseUrl).origin;
  let skippable = 0;

  page.on('Audits.issueAdded', (p) => {
    if (p.issue?.details?.genericIssueDetails?.errorType === 'NavigationEntryMarkedSkippable') {
      skippable += 1;
    }
  });
  await page.send('Audits.enable');
  await page.send('Network.setBlockedURLs', { urls: ['*/exec?*', '*/attach?*'] });
  // What the page did to its history, last first, for a failed round: each push, replace, Back and pop, the layer on top
  // after it, and where in the bundle it was called from.
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: TRACE });

  const nav = async(tries = 10) => {
    try {
      const h = await page.send('Page.getNavigationHistory');

      return { index: h.currentIndex, url: String(h.entries[h.currentIndex]?.url || '') };
    } catch (e) {
      if (tries <= 0) {
        throw e;
      }
      await sleep(300);

      return nav(tries - 1);
    }
  };
  const hold = (urlPattern) => page.send('Fetch.enable', { patterns: [{ urlPattern, requestStage: 'Request' }] });
  const pressEval = async(expression) => (await page.send('Runtime.evaluate', {
    expression, userGesture: true, awaitPromise: true, returnByValue: true,
  })).result?.value;
  const load = async(rate = 0) => {
    await page.send('Emulation.setCPUThrottlingRate', { rate: rate || 1 });
    await page.send('Network.emulateNetworkConditions', rate ? SLOW : FAST);
  };
  // History, still for a moment: whatever the page's layers asked for has landed.
  const settled = async() => {
    let last = (await nav()).index;

    for (let still = 0, i = 0; still < 5 && i < 60; i++) {
      await sleep(300);
      const now = (await nav()).index;

      still = now === last ? still + 1 : 0;
      last = now;
    }

    return nav();
  };
  // The browser's own Back, as the phone's back gesture is.
  const gesture = async() => {
    const h = await page.send('Page.getNavigationHistory');

    await page.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
  };
  // What is up, once nothing is moving: a window not in front draws a frame only when asked to.
  const layers = async() => {
    for (let i = 0; i < 10 && await page.eval(MOVING); i++) {
      await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 10 }).catch(() => {});
      await sleep(150);
    }

    return page.eval(LAYERS);
  };
  const toggleShown = () => page.eval('(() => { const t = document.querySelector(\'[data-testid="dev-drawer-toggle"]\'); return !!t && t.getBoundingClientRect().width > 0; })()').catch(() => false);
  const navOpen = () => page.eval('document.querySelector(\'[data-testid="dev-drawer-toggle"]\')?.getAttribute("aria-expanded") === "true"').catch(() => false);
  const entryTop = () => page.eval('String(history.state?.devLayerTop || "")').catch(() => '?');
  const typed = () => page.eval('(document.querySelector(\'[data-testid="connect-sheet-github"] input\') || {}).value?.length ?? -1').catch(() => -1);
  // A page of Rancher's public API, then Workbench as a new document on a phone. `rate`: the load is a slow phone's,
  // and the answer is as soon as ☰ is there, before the page has finished loading, or (`afterLoad`, in ms) that long
  // after the page's load event.
  const fresh = async(rate = 0, afterLoad = -1) => {
    await load();
    await hold('*userpreferences*');
    await page.setViewport(390, 844, { isMobile: true });
    await page.send('Page.resetNavigationHistory').catch(() => {});
    await page.goto(`${ origin }/v3-public/authProviders?e2e=under-workbench`, { waitMs: 300 });
    await page.eval('(localStorage.clear(), sessionStorage.clear(), true)').catch(() => {});
    await load(rate);
    await page.send('Page.navigate', { url: devUrl(baseUrl, 'my-work', { channel }) });
    const t0 = Date.now();

    if (afterLoad >= 0) {
      while (!await page.eval('location.pathname.startsWith("/dashboard/dev/") && document.readyState === "complete"').catch(() => false) && Date.now() - t0 < 180_000) {
        await sleep(25);
      }
      await sleep(afterLoad);
    }
    while (!await toggleShown() && Date.now() - t0 < 180_000) {
      await sleep(rate ? 25 : 100);
    }
    assert.ok(await toggleShown(), 'Workbench did not load');
    if (!rate) {
      await sleep(2500);
      await hold('*');
    }

    return (await nav()).index;
  };
  // A press of the control, once the page has drawn it (a loaded page draws My Work's cards a while after ☰).
  const tapFirst = async(selector) => {
    if (!await page.waitFor(selector, { timeoutMs: 30_000 }).then(() => true, () => false)) {
      return false;
    }
    await page.click(selector);

    return true;
  };

  // Each kind opens its layer (answering false where this page has none) and says what stays under the nav. `kept`: the
  // layer stays up from one round to the next, so it is opened once.
  const kinds = [
    {
      name: 'the design review\'s recipe: CPU 6x, ☰ within 2 s of the page\'s load', loading: true, rate: 6, afterLoad: (r) => (r * 230) % 2000, waits: [0, 80, 300], rounds: Math.max(10, ROUNDS),
    },
    { name: 'a page still loading, ☰ as soon as it is there', loading: true },
    { name: 'the page alone', open: async() => true },
    {
      name: 'a dialog (How it works)',
      open: async() => {
        if (!await tapFirst('[data-testid="my-work-trust-open"]')) {
          return false;
        }
        await page.waitFor('[data-testid="trust-sheet"]');

        return true;
      },
    },
    {
      name:  'Connect GitHub with a token typed',
      stays: ['Connect GitHub'],
      kept:  true,
      open:  async() => {
        let said = '';

        for (let i = 0; i < 20 && (said = await pressEval(OPEN_CONNECT)) === 'no askState'; i++) {
          await sleep(500);
        }
        assert.equal(said, 'opened github', 'Connect GitHub did not open');
        await page.waitFor('[data-testid="connect-sheet-github"]');
        await settled();
        await page.click('[data-testid="connect-sheet-github"] input');
        await page.send('Input.insertText', { text: TOKEN });
        await sleep(600);

        return true;
      },
      check: async() => (await typed() === TOKEN.length ? '' : 'the token typed is not kept'),
    },
    {
      // Back over a typed sheet asks; ☰ closes the ask and keeps the sheet, and Back then closes the nav alone.
      name:      'the discard ask over a typed sheet',
      stays:     ['Connect GitHub'],
      freshEach: true,
      open:      async() => {
        let said = '';

        for (let i = 0; i < 20 && (said = await pressEval(OPEN_CONNECT)) === 'no askState'; i++) {
          await sleep(500);
        }
        assert.equal(said, 'opened github', 'Connect GitHub did not open');
        await page.waitFor('[data-testid="connect-sheet-github"]');
        await settled();
        await page.click('[data-testid="connect-sheet-github"] input');
        await page.send('Input.insertText', { text: TOKEN });
        await sleep(600);
        await gesture();
        let up = [];

        for (let i = 0; i < 40 && !(up = (await layers()).up.map((d) => d.name)).includes('Discard what you typed?'); i++) {
          await sleep(250);
        }
        assert.deepEqual(up, ['Connect GitHub', 'Discard what you typed?'], 'Back over the typed sheet did not ask');
        await settled();

        return true;
      },
      check: async() => (await typed() === TOKEN.length ? '' : 'the token typed is not kept'),
    },
    {
      name: 'the conversations (the list, and the conversation it resumes)',
      open: async() => {
        await page.click('[data-testid="dev-ask"]');
        for (let i = 0; i < 40 && !await page.eval('!!document.querySelector(\'[data-testid="conversation-modal-title"]\')'); i++) {
          await sleep(400);
        }

        return true;
      },
    },
    {
      name: 'the inbox',
      open: async() => {
        if (!await tapFirst('[data-testid="dev-inbox-bell"]')) {
          return false;
        }
        await page.waitFor('.dev-popover');

        return true;
      },
    },
    {
      name: 'a workspace over the page',
      open: async() => {
        let found = false;

        for (let i = 0; i < 60 && !found; i++) {
          found = await page.eval(`(() => {
            const el = [...document.querySelectorAll('button')].find((one) => { const r = one.getBoundingClientRect(); return r.width > 0 && /^Review \\d+ finding/.test(one.textContent.trim()); });
            if (!el) return false;
            el.setAttribute('data-e2e-tap', '1');
            return true;
          })()`).catch(() => false);
          if (!found) {
            await sleep(500);
          }
        }

        if (!found) {
          return false;
        }
        await page.click('[data-e2e-tap="1"]');
        await page.waitFor('.dev-modal--page', { timeoutMs: 30_000 });
        await sleep(3000);

        return true;
      },
    },
    {
      name: 'a popover (Views)',
      open: async() => {
        if (!await tapFirst('[data-testid="workbench-views-button"]')) {
          return false;
        }
        await page.waitFor('.dev-popover');

        return true;
      },
    },
    {
      name: 'an action sheet (a card\'s other actions)',
      open: async() => {
        if (!await tapFirst('[data-testid="next-up-primary-more"]')) {
          return false;
        }
        await page.waitFor('.ui-action-sheet');

        return true;
      },
    },
  ].filter((kind) => !ONLY || ONLY.test(kind.name));

  const failures = [];
  const ran = [];

  try {
    for (const kind of kinds) {
      await ctx.step(`☰, then Back, under load: ${ kind.name }`);
      const stays = kind.stays || [];
      const stats = {
        rounds: 0, failed: 0, atPress: 0, drawnMax: 0,
      };
      let first = kind.loading ? -1 : await fresh();
      let opened = false;

      for (let r = 0; r < (kind.rounds || ROUNDS); r++) {
        const rate = kind.rate || RATES[r % RATES.length];
        const waits = kind.waits || WAITS;
        const wait = waits[(kind.rate ? r : Math.floor(r / RATES.length)) % waits.length];
        const marked = skippable;

        if (kind.loading) {
          // A slow phone's load that never draws ☰ in three minutes is not a round: it is counted, and the next one starts.
          first = await fresh(rate, kind.afterLoad ? kind.afterLoad(r) : -1).catch(() => null);
          if (first === null) {
            stats.unloaded = (stats.unloaded || 0) + 1;
            console.log(`  [${ name }] ${ kind.name }, round ${ r + 1 }: Workbench did not load in three minutes; not counted`);
            await load();
            continue;
          }
        } else if (!kind.kept || !opened) {
          if (kind.freshEach && r > 0) {
            first = await fresh();
          }
          await load();
          // A page that has not drawn it yet (a fresh one after a failed round) is tried again, twice, on a new page.
          let up = null;

          for (let tries = 0; tries < 3 && up === null; tries++) {
            if (tries) {
              first = await fresh();
            }
            up = await kind.open().catch((e) => {
              console.log(`  [${ name }] ${ kind.name }: it did not open (${ String(e?.message || e).split('\n')[0] })`);

              return null;
            });
          }
          if (!up) {
            stats.skipped = `${ up === false ? 'none on this page' : 'it would not open' } at round ${ r + 1 }`;
            break;
          }
          opened = true;
          await settled();
        }
        const before = (await nav()).index;

        await load(rate);
        const t0 = Date.now();

        const toggles = () => page.eval('window.__e2eToggles || 0').catch(() => -1);
        const pressed = await toggles();

        if (kind.loading) {
          // A page still loading at 6x often never got a CDP mouse press (no pointerdown in 6 of 20 rounds, 2026-12-19):
          // ☰'s own click, with the page's activation as a tap gives it, is the press reaching the page as it loads.
          await pressEval('(document.querySelector(\'[data-testid="dev-drawer-toggle"]\').click(), true)');
        } else {
          await page.click('[data-testid="dev-drawer-toggle"]');
        }
        // The press, once the page has handled it: CDP answers the click before a busy page has run it, and a Back the
        // browser takes before then is a Back from a page with nothing open, which leaves it as it should.
        let handled = false;

        while (!(handled = await toggles() > pressed) && Date.now() - t0 < 60_000) {
          await sleep(5);
        }
        const top = await entryTop();

        if (!handled) {
          stats.unanswered = (stats.unanswered || 0) + 1;
          console.log(`  [${ name }] ${ kind.name }, round ${ r + 1 }: the page did not handle ☰ in a minute; not counted`);
          if (process.env.E2E_LOAD_TRACE) {
            const at = await page.eval('(() => { const t = document.querySelector(\'[data-testid="dev-drawer-toggle"]\'); const b = t && t.getBoundingClientRect(); const hit = b && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return JSON.stringify({ box: b && [Math.round(b.left), Math.round(b.top), Math.round(b.width)], hit: hit && (hit.closest(\'[data-testid]\')?.getAttribute(\'data-testid\') || hit.className || hit.tagName), ready: document.readyState }); })()').catch((e) => e.message);
            const trace = await page.eval('JSON.stringify((window.__e2eHistory || []).slice(-12))').catch(() => 'null');

            console.log(`  [${ name }] ☰ now ${ at }; the page's last moves:\n    ${ (JSON.parse(trace) || []).join('\n    ') }`);
          }
          await load();
          if (kind.loading) {
            continue;
          }
          first = await fresh();
          opened = false;
          continue;
        }

        let drawn = null;

        if (wait >= 0) {
          drawn = false;
          for (let i = 0; i < 800 && !(drawn = await navOpen()); i++) {
            await sleep(25);
          }
          stats.drawnMax = Math.max(stats.drawnMax, Date.now() - t0);
          await sleep(wait);
        }
        await gesture();
        await settled();
        await load();
        if (kind.loading) {
          await hold('*');
        }
        // And still once the load is off: at 12x a page can sit on a step off for longer than the first wait, and where
        // history ends up is what counts (first 2, then 3, then 2 again, 2026-12-19).
        const now = await settled();
        const problems = [];

        if (drawn === false) {
          // Not a history problem: a press the page never answered, and Back from its first entry leaves, as it should.
          problems.push(`☰ did nothing in 20 s${ !now.url.includes('/dashboard/dev/') || now.index < first ? ', and Back left Workbench' : '' }`);
        } else if (!now.url.includes('/dashboard/dev/') || now.index < first) {
          problems.push(`left Workbench for ${ now.url.replace(origin, '') }`);
        } else {
          const s = await layers();
          const at = stays.length ? before : first;
          const up = s.up.map((d) => d.name);

          if (s.open) {
            problems.push('the nav is still open');
          }
          if (now.index !== at) {
            problems.push(`history is ${ now.index - at } entries from where it should be`);
          }
          if (JSON.stringify(up) !== JSON.stringify(stays)) {
            problems.push(`up: ${ up.join(', ') || 'nothing' }`);
          }
          const said = await kind.check?.();

          if (said) {
            problems.push(said);
          }
        }
        if (skippable > marked) {
          problems.push('Chrome marked an entry skippable for Back');
        }
        stats.rounds += 1;
        stats.atPress += top === 'devDrawer' ? 1 : 0;
        if (stats.rounds % 25 === 0) {
          console.log(`  [${ name }] ${ kind.name }: ${ stats.rounds } rounds, ${ stats.failed + (problems.length ? 1 : 0) } failed so far`);
        }
        if (problems.length) {
          stats.failed += 1;
          failures.push(`${ kind.name }, round ${ r + 1 } (CPU ${ rate }x${ kind.afterLoad ? `, ☰ ${ kind.afterLoad(r) } ms after the load` : '' }, Back ${ wait < 0 ? 'with ☰' : `${ wait } ms after the nav` }, entry at the press: ${ top || 'none' }): ${ problems.join('; ') }`);
          console.log(`  [${ name }] ${ failures[failures.length - 1] }`);
          if (process.env.E2E_LOAD_TRACE) {
            const h = await page.send('Page.getNavigationHistory').catch(() => null);
            const later = (await settled()).index;

            console.log(`  [${ name }] first ${ first }, before ${ before }, then ${ now.index }, ${ later } once settled again; entries: ${ (h?.entries || []).map((e, i) => `${ i === h.currentIndex ? '*' : '' }${ i }:${ e.url.replace(origin, '').slice(0, 48) }`).join(' | ') }`);
            // Kept in the tab's session too, for a round that left Workbench: the page under it is another document.
            const trace = await page.eval('location.pathname.startsWith("/dashboard/dev/") ? JSON.stringify(window.__e2eHistory || null) : sessionStorage.getItem("e2eHistory")').catch(() => 'null');

            console.log(`  [${ name }] its history, from the page's load:\n    ${ (JSON.parse(trace) || ['(the page that did it is gone)']).join('\n    ') }`);
          }
          if (!kind.loading) {
            first = await fresh();
            opened = false;
          }
        }
      }
      ran.push(`${ kind.name }: ${ stats.rounds } rounds, ${ stats.failed } failed, the nav's entry in at the press ${ stats.atPress }/${ stats.rounds }, drawn within ${ stats.drawnMax } ms${ stats.unanswered ? `, ${ stats.unanswered } more where the page never handled ☰` : '' }${ stats.unloaded ? `, ${ stats.unloaded } more where Workbench never loaded` : '' }${ stats.skipped ? ` (stopped: ${ stats.skipped })` : '' }`);
    }
  } finally {
    await load().catch(() => {});
    await page.send('Network.setBlockedURLs', { urls: [] }).catch(() => {});
    await hold('*userpreferences*').catch(() => {});
    await page.setViewport(1440, 900, { isMobile: false }).catch(() => {});
  }
  const summary = ran.join('; ');

  assert.deepEqual(failures, [], `☰ then Back under load left Workbench or left a layer behind (${ summary }):\n  ${ failures.join('\n  ') }`);
  assert.equal(skippable, 0, `Chrome marked ${ skippable } of Workbench's entries skippable for Back`);

  return summary;
}
