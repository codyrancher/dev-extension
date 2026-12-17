// 01: Standard-mode shell & navigation (desktop + mobile drawer, header menu, Conversations mark), and the phone's
// layers keeping the page: no way out of the conversation list, a conversation, the drawer or a dialog goes back past
// Workbench's first entry.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '01-shell-nav';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  await ctx.step('Open Dev standard-mode shell');
  await page.goto(devUrl(baseUrl, 'my-work', { channel }), { waitMs: 2000 });
  await page.waitFor('[data-testid="dev-menu-toggle"]');

  // Verify global nav entries (Notes, not Strata): the top bar's links (role="navigation") are named by their text.
  const navLabels = await page.eval(`
    Array.from(document.querySelectorAll('nav a, nav button, [role="navigation"] a, [role="navigation"] button'))
      .map((el) => el.getAttribute('aria-label') || el.textContent.trim())
  `);

  for (const expected of ['My Work', 'Tools', 'Automations', 'Notes', 'Settings']) {
    assert.ok(navLabels.includes(expected), `Sidebar missing "${ expected }" (saw: ${ navLabels.join(', ') })`);
  }
  assert.ok(!navLabels.includes('Strata'), 'Sidebar should rename Strata to Notes');

  // Verify Dev brand popover opens & lists Back to Rancher.
  await ctx.step('Open Dev top-bar menu');
  await page.click('[data-testid="dev-menu-toggle"]', { smooth: record });
  await page.waitFor('[data-testid="dev-back-to-rancher"]');
  await ctx.snap('01-shell-desktop-menu');
  await page.click('[data-testid="dev-menu-toggle"]', { smooth: record });
  await sleep(300);

  // Switch to mobile viewport: verify no lowercase route header title & Conversations SVG mark renders.
  await ctx.step('Verify mobile drawer & Conversations icon');
  await page.setViewport(390, 844, { isMobile: true });
  await sleep(500);

  const hasLowercaseTitle = await page.eval('!!document.querySelector(".dev-top__where")');

  assert.equal(hasLowercaseTitle, false, 'Header bar should not render lowercase .dev-top__where title');

  await page.click('[data-testid="dev-drawer-toggle"]', { smooth: record });
  await sleep(400);
  const convSvg = await page.eval(`(() => {
    const btn = document.querySelector('[data-testid="dev-nav-conversations"]');
    if (!btn) return { present: false };
    const svg = btn.querySelector('svg');
    const r = svg ? svg.getBoundingClientRect() : null;
    return { present: true, hasSvg: !!svg, width: r?.width || 0, height: r?.height || 0 };
  })()`);

  if (convSvg.present) {
    assert.ok(convSvg.hasSvg && convSvg.width > 0 && convSvg.height > 0, `Conversations mark should render a visible SVG (${ JSON.stringify(convSvg) })`);
  }
  await ctx.snap('01-shell-mobile-drawer');

  // Restore desktop viewport.
  await page.setViewport(1440, 900, { isMobile: false });
  await sleep(300);

  await ctx.step('Close the phone\'s layers every way, and stay on the page');
  const layers = await layersKeepThePage(ctx);

  return `Nav verified (${ navLabels.join(', ') }); mobile drawer & Conversations mark ok; ${ layers }`;
}

/** Counts the page's own Backs in the tab's session storage, which the page under Workbench (the same origin) reads too. */
const COUNT_BACKS = `(() => {
  const H = window.History.prototype;
  const back = H.back;
  const go = H.go;
  const add = (n) => { try { sessionStorage.setItem('e2e.backs', String(Number(sessionStorage.getItem('e2e.backs') || 0) + n)); } catch (e) {} };
  H.back = function() { add(1); return back.call(this); };
  H.go = function(delta) { add(Math.max(0, -Number(delta || 0))); return go.call(this, delta); };
})();`;

/**
 * The conversation list and the conversation over it each keep a history entry on a phone, so Back closes them. On
 * 2026-12-16 the menu button (☰) with a conversation open went back three times for those two entries, and the third
 * left Workbench for the entry under its first: after a GitHub sign-in that is Rancher's login page, which says "Log in
 * again to continue.", so it read as being logged out, five times in four hours. Here the entry under Workbench's first
 * is a page of Rancher's public API, and every way out of the layers must leave the tab on Workbench, at or above its
 * first entry and where the layers opened: ☰, the back gesture, Escape, the Conversations button, a page gone to with
 * them up, and a phone turned to a desktop's width. Once Workbench is up every write is answered in the tab (run.mjs's
 * preference hold answers whatever is paused), and the terminal's sockets stay shut: the list wakes the agent and
 * resumes a conversation, as the person whose token this is.
 */
async function layersKeepThePage(ctx) {
  const { page, baseUrl, channel } = ctx;
  const origin = new URL(baseUrl).origin;
  const failures = [];
  const ran = [];
  // Asked again while a Back that left the document is still committing, which CDP answers with an error.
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
  const backs = () => page.eval('Number(sessionStorage.getItem("e2e.backs") || 0)').catch(() => '?');
  const phone = () => page.setViewport(390, 844, { isMobile: true });
  const desktop = () => page.setViewport(1440, 900, { isMobile: false });
  const dialogUp = () => page.eval('!!document.querySelector(\'[role="dialog"]\')').catch(() => false);
  const conversationUp = () => page.eval('!!document.querySelector(\'[data-testid="conversation-modal-title"]\')').catch(() => false);
  const router = (to) => page.eval(`[...document.querySelectorAll('#__nuxt, #app, [data-v-app]')].map((el) => el.__vue_app__?.config?.globalProperties?.$router).find(Boolean).push(${ JSON.stringify(to) })`);
  // While a page loads, only its preference writes are answered in the tab (the shell's own read of who is signed in
  // is a POST); once it is up, every write is.
  const hold = (urlPattern) => page.send('Fetch.enable', { patterns: [{ urlPattern, requestStage: 'Request' }] });
  // History, still for a moment: whatever the layers asked for has landed.
  const settled = async() => {
    let last = (await nav()).index;

    for (let still = 0, i = 0; still < 4 && i < 40; i++) {
      await sleep(400);
      const now = (await nav()).index;

      still = now === last ? still + 1 : 0;
      last = now;
    }

    return nav();
  };
  const escape = async() => {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', {
        type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27,
      });
    }
    await settled();
  };
  const gesture = async() => {
    const h = await page.send('Page.getNavigationHistory');

    await page.send('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
    await settled();
  };
  // The page the Backs ended on, once it has loaded: Workbench, or the page under it.
  const landed = async() => {
    const now = await settled();

    await page.waitForLoad().catch(() => {});

    return now;
  };
  // A page of Rancher's public API, then Workbench as a new document on a phone: the entry under Workbench's first.
  const fresh = async(under = '') => {
    await hold('*userpreferences*');
    await phone();
    await page.goto(`${ origin }/v3-public/authProviders?e2e=under-workbench`, { waitMs: 500 });
    // As a new tab: no layers kept open from the last scenario, and no conversation closed in it to keep from resuming;
    // and no page of Workbench's kept, so a login page under it is one this tab has not been back to Workbench from.
    await page.eval('(localStorage.clear(), sessionStorage.clear(), true)').catch(() => {});
    if (under) {
      await page.goto(`${ origin }${ under }`, { waitMs: 1500 });
    }
    await page.goto(devUrl(baseUrl, 'my-work', { channel }), { waitMs: 2500 });
    await page.waitFor('[data-testid="dev-drawer-toggle"]', { timeoutMs: 30_000 });
    await sleep(1500);
    await hold('*');

    return (await nav()).index;
  };
  // Conversations, from the phone's header: the list, and the conversation it resumes over it.
  const open = async() => {
    const before = (await nav()).index;

    await page.click('[data-testid="dev-ask"]');
    for (let i = 0; i < 40 && !(await conversationUp()); i++) {
      await sleep(400);
    }

    return { before, layers: (await settled()).index - before };
  };
  const times = async(n, fn) => {
    for (let i = 0; i < n; i++) {
      await fn();
    }
  };
  const scenarios = [
    // Both go, and the drawer opens on an entry of its own over the page's, so Back closes it too.
    ['☰ with them up', async({ before }) => {
      await page.click('[data-testid="dev-drawer-toggle"]');
      await settled();

      return before + 1;
    }],
    ['the back gesture, one per layer', ({ layers }) => times(layers, gesture)],
    ['Escape, one per layer', ({ layers }) => times(layers, escape)],
    ['the Conversations button again', async() => {
      await page.click('[data-testid="dev-ask"]');
      await settled();
    }],
    // The page's entry is pushed over the layers', and they put entries of their own over it again as they come back
    // up on it: every way out ends on the page gone to's entry, and no Back undoes going there.
    ['a page gone to with them up, then Escape, one per layer', async({ before, layers }) => {
      await router('/dev/c/_/tools');
      await settled();
      await times(layers, escape);
      const now = await nav();

      assert.ok(now.url.includes('/dev/c/_/tools'), `the page gone to stays (now ${ now.url.replace(origin, '') })`);

      return before + layers + 1;
    }],
    ['turned to a desktop\'s width, then Escape, one per layer', async({ layers }) => {
      await desktop();
      await settled();
      await times(layers, escape);
    }],
    ['turned to a desktop\'s width, then the back gesture, one per layer', async({ layers }) => {
      await desktop();
      await settled();
      await times(layers, gesture);
    }],
  ];

  await page.send('Network.setBlockedURLs', { urls: ['*/exec?*', '*/attach?*'] });
  const { identifier } = await page.send('Page.addScriptToEvaluateOnNewDocument', { source: COUNT_BACKS });

  try {
    for (const [name, close] of scenarios) {
      try {
        const first = await fresh();
        const opened = await open();

        assert.ok(opened.layers >= 1, 'Conversations put no entry in history');
        const before = (await close(opened)) ?? opened.before;
        const now = await landed();
        const asked = await backs();

        assert.ok(now.index >= first && now.url.includes('/dashboard/dev/'), `left Workbench for ${ now.url.replace(origin, '') }: its first entry is ${ first }, now ${ now.index }; ${ opened.layers } layers, ${ asked } Backs of the page's own`);
        assert.equal(now.index, before, `${ opened.layers } layers closed, and history is ${ now.index - before } entries from where they opened (${ asked } Backs of the page's own)`);
        assert.equal(await dialogUp(), false, 'a layer is still up');
        ran.push(`${ name } (${ opened.layers } layers, ${ asked } Backs)`);
      } catch (e) {
        failures.push(`${ name }: ${ e.message.split('\n')[0] }`);
      }
    }
    // The phone's drawer and a dialog, with nothing else up: Back closes them (neither had an entry, and Back left
    // Workbench, 2026-12-17).
    const drawerUp = () => page.eval('!!document.querySelector(\'[data-testid="dev-drawer-toggle"][aria-expanded="true"]\')').catch(() => false);
    const drawer = async() => {
      await page.click('[data-testid="dev-drawer-toggle"]');
      await settled();
      assert.equal(await drawerUp(), true, 'the drawer did not open');
    };
    const sheetUp = () => page.eval('!!document.querySelector(\'[data-testid="trust-sheet"]\')').catch(() => false);
    // My Work's How it works, by a press: its entry over the page's.
    const sheet = async(first) => {
      await page.click('[data-testid="my-work-trust-open"]');
      await page.waitFor('[data-testid="trust-sheet"]');
      await settled();
      assert.equal((await nav()).index, first + 1, 'the dialog put no entry in history');
    };
    const alone = [
      ['the drawer, then the back gesture', '', async(first) => {
        await drawer();
        assert.equal((await nav()).index, first + 1, 'the drawer put no entry in history');
        await gesture();
        assert.equal(await drawerUp(), false, 'Back left the drawer up');

        return first;
      }],
      ['the drawer, then ☰ and Escape', '', async(first) => {
        await drawer();
        await page.click('[data-testid="dev-drawer-toggle"]');
        await settled();
        await drawer();
        await escape();
        assert.equal(await drawerUp(), false);

        return first;
      }],
      // A link in the drawer: its page is not undone by the drawer's entry going, and Back from it is the page under it.
      ['a page from the drawer, then the back gesture', '', async(first) => {
        await drawer();
        await page.click('[data-testid="dev-destinations"] a[href*="/dev/c/_/tools"]');
        await settled();
        const there = await nav();

        assert.ok(there.url.includes('/dev/c/_/tools'), `the page the drawer opened was undone (now ${ there.url.replace(origin, '') })`);
        await gesture();
        assert.ok((await nav()).url.includes('/dev/c/_/my-work'), 'Back from it is the page under it');

        return first;
      }],
      // A dialog (UiModal) has an entry of its own on a phone, so Back closes it and stays on the page; its × and Escape
      // go back through that entry. My Work's How it works is one any page has: it only reads.
      ['a dialog, then the back gesture', '', async(first) => {
        await sheet(first);
        await ctx.snap('p5-dialog-phone-open');
        await gesture();
        assert.equal(await sheetUp(), false, 'Back left the dialog up');
        await ctx.snap('p5-dialog-phone-after-back');

        return first;
      }],
      ['a dialog, then ×', '', async(first) => {
        await sheet(first);
        await page.click('[data-testid="trust-sheet-close"]');
        await settled();
        assert.equal(await sheetUp(), false);

        return first;
      }],
      ['a dialog, then Escape', '', async(first) => {
        await sheet(first);
        await escape();
        assert.equal(await sheetUp(), false);

        return first;
      }],
      // ☰ over a dialog closes the dialog first, as Back does, and then opens the drawer: its entry where the dialog's
      // was. Back then closes the drawer and stays on the page (the design review of Phase 5, ruling 1).
      ['a dialog, then ☰ and the back gesture', '', async(first) => {
        await sheet(first);
        await drawer();
        assert.equal(await sheetUp(), false, '☰ left the dialog up');
        assert.equal((await nav()).index, first + 1, 'the drawer\'s entry where the dialog\'s was');
        await ctx.snap('p6-dialog-phone-menu');
        await gesture();
        assert.equal(await drawerUp(), false, 'Back left the drawer up');
        assert.equal((await nav()).index, first);

        return first;
      }],
      // At a desktop's width a dialog has no entry, as before: its × closes it where it is.
      ['a dialog at a desktop\'s width, then ×', '', async(first) => {
        await desktop();
        await settled();
        await page.click('[data-testid="my-work-trust-open"]');
        await page.waitFor('[data-testid="trust-sheet"]');
        await settled();
        assert.equal((await nav()).index, first, 'a desktop\'s dialog put an entry in history');
        await ctx.snap('p5-dialog-desktop-open');
        await page.click('[data-testid="trust-sheet-close"]');
        await settled();
        assert.equal(await sheetUp(), false);

        return first;
      }],
      // The plain login page a tab opened at Rancher's root is sent to, under Workbench's first entry with the session
      // live: Back from Workbench lands on it, and it goes back into Workbench in its place.
      ['the plain login page under Workbench, then the back gesture', '/dashboard/auth/login', async(first) => {
        await gesture();
        for (let i = 0; i < 40 && !(await nav()).url.includes('/dashboard/dev/'); i++) {
          await sleep(500);
        }

        return first - 1;
      }],
    ];

    for (const [name, under, run] of alone) {
      try {
        const first = await fresh(under || undefined);
        const expected = await run(first);
        const now = await landed();
        const asked = await backs();

        assert.ok(now.index >= expected && now.url.includes('/dashboard/dev/'), `left Workbench for ${ now.url.replace(origin, '') }: its first entry is ${ first }, now ${ now.index }; ${ asked } Backs of the page's own`);
        assert.equal(now.index, expected, `history is ${ now.index - expected } entries from where it should be (${ asked } Backs of the page's own)`);
        ran.push(`${ name } (${ asked } Backs)`);
      } catch (e) {
        failures.push(`${ name }: ${ e.message.split('\n')[0] }`);
      }
    }
  } finally {
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
    await page.send('Network.setBlockedURLs', { urls: [] }).catch(() => {});
    await hold('*userpreferences*').catch(() => {});
    await desktop();
  }
  assert.deepEqual(failures, [], `the phone's layers went back past their own entries:\n  ${ failures.join('\n  ') }`);

  return `layers kept the page: ${ ran.join('; ') }`;
}
