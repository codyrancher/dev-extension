// 01: Standard-mode shell & navigation (desktop + mobile drawer, header menu, Conversations mark), and the phone's
// layers keeping the page: no way out of the conversation list, a conversation, the drawer or a dialog goes back past
// Workbench's first entry; and the phone's nav shows over every kind of layer, whatever else is open.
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
 * Opens Connect GitHub as connect.ts's ask('github') does, through the reactive askState DevShell draws ConnectSheet
 * from (a production build keeps no app._instance; the container's _vnode is the mounted tree).
 */
export const OPEN_CONNECT = `(() => {
  const seen = new Set();
  const walk = (vnode) => {
    if (!vnode || typeof vnode !== 'object' || seen.has(vnode)) return null;
    seen.add(vnode);
    const c = vnode.component;
    if (c) {
      if (c.proxy && c.proxy.connectAsk && 'seq' in c.proxy.connectAsk) return c.proxy.connectAsk;
      const f = walk(c.subTree);
      if (f) return f;
    }
    if (vnode.suspense) {
      const f = walk(vnode.suspense.activeBranch);
      if (f) return f;
    }
    for (const ch of Array.isArray(vnode.children) ? vnode.children : []) {
      const f = walk(ch);
      if (f) return f;
    }
    return null;
  };
  const a = [...document.querySelectorAll('*')].filter((el) => el.__vue_app__ && el._vnode).map((el) => walk(el._vnode)).find(Boolean);
  if (!a) return 'no askState';
  Object.assign(a, { resolve: () => {}, id: 'github', opts: {}, seq: a.seq + 1, open: true });
  return 'opened github';
})()`;

/**
 * A busy ask, as the Workspaces page's Delete puts one up: its own askQuestion, with work that takes six seconds and
 * deletes nothing (a workspace that does not exist, and no call made). Not awaited: the page answers once it is up.
 */
const BUSY_ASK = `(() => {
  const seen = new Set();
  const walk = (vnode) => {
    if (!vnode || typeof vnode !== 'object' || seen.has(vnode)) return null;
    seen.add(vnode);
    const c = vnode.component;
    if (c) {
      if (c.type?.name === 'DevWorkspacesPage' && c.proxy?.askQuestion) return c.proxy;
      const f = walk(c.subTree);
      if (f) return f;
    }
    if (vnode.suspense) {
      const f = walk(vnode.suspense.activeBranch);
      if (f) return f;
    }
    for (const ch of Array.isArray(vnode.children) ? vnode.children : []) {
      const f = walk(ch);
      if (f) return f;
    }
    return null;
  };
  const pageVm = [...document.querySelectorAll('*')].filter((el) => el.__vue_app__ && el._vnode).map((el) => walk(el._vnode)).find(Boolean);
  if (!pageVm) return 'no Workspaces page';
  pageVm.askQuestion({
    title: 'Delete the workspace lte-example?', message: "The PR and the conversations' transcripts stay.", confirmLabel: 'Delete', danger: true,
    work: () => new Promise((resolve) => setTimeout(resolve, 6000)),
  });
  return 'asked';
})()`;

/** How many of the nav's, a dialog's, a menu's or a sheet's transitions are running. */
export const MOVING = `document.getAnimations().filter((a) => a.playState === 'running' && a.constructor.name === 'CSSTransition' && !!(a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('.ui-shell__nav, .dev-modal, .dev-popover, .dev-popover-scrim, .ui-action-sheet'))).length`;

/**
 * What a phone's nav is over: whether it is open and settled, what is on top at the center of each of its rows in view
 * and of its toggle, the dialogs up with whether each is inert, and the menus and sheets still up or still leaving.
 */
export const LAYERS = `(() => {
  const nav = document.querySelector('.ui-shell__nav');
  const toggle = document.querySelector('[data-testid="dev-drawer-toggle"]');
  const top = (el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); };
  const rows = [...nav.querySelectorAll('a[href], button')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; });
  const t = getComputedStyle(nav).transform;
  const box = nav.getBoundingClientRect();
  return {
    open:    toggle.getAttribute('aria-expanded') === 'true',
    right:   Math.round(box.right * 10) / 10,
    bottom:  Math.round(box.bottom * 10) / 10,
    width:   innerWidth,
    rows:    rows.length,
    under:   rows.filter((el) => !nav.contains(top(el))).map((el) => el.textContent.trim().slice(0, 24)),
    toggle:  toggle.contains(top(toggle)),
    shown:   t === 'none' || t === 'matrix(1, 0, 0, 1, 0, 0)',
    hidden:  /^matrix\\(1, 0, 0, 1, -\\d/.test(t),
    moving:  ${ MOVING },
    up:      [...document.querySelectorAll('.dev-modal')].map((d) => ({ name: ((d.querySelector('[role="dialog"], [role="alertdialog"]') || d).getAttribute('aria-label') || '').slice(0, 60), inert: d.hasAttribute('inert') })),
    menus:   document.querySelectorAll('.dev-popover, .ui-action-sheet').length,
    leaving: document.querySelectorAll('[class*="-leave-active"]').length,
  };
})()`;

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
  // Chrome's history manipulation intervention, as DevTools reports it: an entry marked skippable for the browser's
  // Back, which then skips past it, out of Workbench.
  let skippable = 0;

  page.on('Audits.issueAdded', (p) => {
    if (p.issue?.details?.genericIssueDetails?.errorType === 'NavigationEntryMarkedSkippable') {
      skippable += 1;
    }
  });
  await page.send('Audits.enable');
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
  // Run as a press runs its handler, with the page's activation: a push without it is one Chrome marks every entry
  // before skippable for (NavigationEntryMarkedSkippable), which no press of the person's would be.
  const pressEval = async(expression) => (await page.send('Runtime.evaluate', {
    expression, userGesture: true, awaitPromise: true, returnByValue: true,
  })).result?.value;
  const router = (to) => pressEval(`[...document.querySelectorAll('#__nuxt, #app, [data-v-app]')].map((el) => el.__vue_app__?.config?.globalProperties?.$router).find(Boolean).push(${ JSON.stringify(to) }).then(() => true)`);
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
    // Chrome keeps 50 entries a tab, after which a push drops the oldest and the index stops moving: start the count
    // again, as a new tab would.
    await page.send('Page.resetNavigationHistory').catch(() => {});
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
    // Both go, and the drawer opens on an entry of its own, put in on the press over theirs (left under it for the step
    // off), so Back closes it too.
    ['☰ with them up', async({ before, layers }) => {
      await page.click('[data-testid="dev-drawer-toggle"]');
      await settled();

      return before + layers + 1;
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
      // ☰ over a dialog closes the dialog and opens the drawer, its entry put in on the press over the dialog's, which
      // is left under it. Back then closes the drawer, steps off the dialog's, and stays on the page (the design review
      // of Phase 5, ruling 1).
      ['a dialog, then ☰ and the back gesture', '', async(first) => {
        await sheet(first);
        await drawer();
        assert.equal(await sheetUp(), false, '☰ left the dialog up');
        assert.equal((await nav()).index, first + 2, 'the drawer\'s entry over the dialog\'s');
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

    // ☰ shows the nav whatever else is open (the person, 2026-12-17). Over each kind of layer a phone can have up, a real
    // press of ☰ (a layer over the button would take it) opens the nav at once: what closes without asking has gone, the
    // nav and its toggle are on top at every row, nothing is left half-open, and what stays (something typed, a busy
    // ask) is under it, inert, as it was. Back then closes the nav, and what stayed is there again and live.
    const kinds = await overEveryLayer(ctx, {
      fresh, settled, gesture, nav, router, open, sheet, pressEval, skips: () => skippable,
    });

    ran.push(...kinds.ran);
    failures.push(...kinds.failures);
  } finally {
    await page.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }).catch(() => {});
    await page.send('Network.setBlockedURLs', { urls: [] }).catch(() => {});
    await hold('*userpreferences*').catch(() => {});
    await desktop();
  }
  assert.deepEqual(failures, [], `the phone's layers went back past their own entries, or hid the nav:\n  ${ failures.join('\n  ') }`);
  assert.equal(skippable, 0, `Chrome marked ${ skippable } of Workbench's entries skippable for Back`);

  return `layers kept the page: ${ ran.join('; ') }; entries marked skippable: ${ skippable }`;
}

/** Every kind of layer, one at a time on a fresh phone page, with ☰ pressed over it (see layersKeepThePage). */
async function overEveryLayer(ctx, {
  fresh, settled, gesture, nav, router, open, sheet, pressEval, skips,
}) {
  const { page } = ctx;
  const failures = [];
  const ran = [];
  // A window of the shared browser that is not in front draws a frame only when asked to, and a slide that has started
  // waits for one: a screenshot asks for frames until nothing is moving, then the page is read.
  const layers = async() => {
    for (let i = 0; i < 10 && await page.eval(MOVING); i++) {
      await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 10 }).catch(() => {});
      await sleep(150);
    }

    return page.eval(LAYERS);
  };
  const names = (s) => s.up.map((d) => d.name);
  const type = async(text) => {
    for (const ch of text) {
      await page.send('Input.dispatchKeyEvent', {
        type: 'keyDown', text: ch, key: ch, unmodifiedText: ch,
      });
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(600);
  };
  const TOKEN = 'ghp_exampleNotARealToken0000000000000';
  const typed = () => page.eval('(document.querySelector(\'[data-testid="connect-sheet-github"] input\') || {}).value?.length ?? -1');
  // Opened once the shell is up to open it: a fresh page can answer 'no askState' for a moment after ☰ is drawn.
  const connect = async() => {
    let said = '';

    for (let i = 0; i < 20 && (said = await pressEval(OPEN_CONNECT)) === 'no askState'; i++) {
      await sleep(500);
    }
    assert.equal(said, 'opened github', 'Connect GitHub did not open');
    await page.waitFor('[data-testid="connect-sheet-github"]');
    await settled();
  };
  const token = async() => {
    await page.click('[data-testid="connect-sheet-github"] input');
    await type(TOKEN);
  };
  // A press of the first control in view whose text matches, as a person's tap.
  const tapMatching = async(selector, pattern) => {
    const found = await page.eval(`(() => {
      const el = [...document.querySelectorAll(${ JSON.stringify(selector) })].find((one) => { const r = one.getBoundingClientRect(); return r.width > 0 && r.height > 0 && ${ pattern }.test(one.textContent.trim()); });
      if (!el) return false;
      el.setAttribute('data-e2e-tap', '1');
      return true;
    })()`);

    if (!found) {
      return false;
    }
    await page.click('[data-e2e-tap="1"]');

    return true;
  };
  // A workspace over My Work: Next up's "Review N findings", which opens the pull request's workspace in a dialog.
  const workspace = async() => {
    const pressed = await tapMatching('button', '/^Review \\d+ finding/');

    if (!pressed) {
      return false;
    }
    await page.waitFor('.dev-modal--page', { timeoutMs: 30_000 });
    await sleep(4000);
    await settled();

    return true;
  };
  const up = async(selector, what) => {
    await page.waitFor(selector, { timeoutMs: 15_000 }).catch(() => assert.fail(`${ what } did not open`));
    await settled();
  };

  // Each case opens its layer and answers what ☰ leaves up under the nav (`stays`, by name), and optionally what is up
  // once Back has closed the nav (`after`), where history is then (`at`), and checks while the nav is open (`over`) and
  // after Back (`last`). `pick` closes the nav by a page picked in it instead of Back. Not `then`: an object with one
  // is awaited as a promise.
  const kinds = [
    ['a dialog (How it works)', async(first) => {
      await sheet(first);

      return { stays: [] };
    }],
    ['Connect GitHub with nothing typed', async() => {
      await connect();

      return { stays: [] };
    }],
    ['Connect GitHub with a token typed', async() => {
      await connect();
      await token();

      return {
        stays: ['Connect GitHub'],
        last:  async() => {
          assert.equal(await typed(), TOKEN.length, 'the token typed is not kept');
          await gesture();
          assert.deepEqual(names(await layers()), ['Connect GitHub', 'Discard what you typed?'], 'the next Back is not the sheet\'s own ask');
        },
      };
    }],
    // A page picked in the nav: Connect GitHub is the shell's, so it stays up over the new page with what was typed.
    ['Connect GitHub with a token typed, then a page from the nav', async(first) => {
      await connect();
      await token();

      return {
        stays: ['Connect GitHub'],
        pick:  () => page.click('[data-testid="dev-destinations"] a[href*="/dev/c/_/workspaces"]'),
        // The page's entry, and the sheet's own over it.
        at:    first + 4,
        last:  async() => {
          assert.ok((await nav()).url.includes('/dev/c/_/workspaces'), 'not on the page picked');
          assert.equal(await typed(), TOKEN.length, 'the token typed is not kept on the next page');
          await gesture();
          assert.deepEqual(names(await layers()), ['Connect GitHub', 'Discard what you typed?'], 'the next Back is not the sheet\'s own ask');
        },
      };
    }],
    ['the discard ask over a typed sheet', async() => {
      await connect();
      await token();
      await gesture();
      assert.deepEqual(names(await layers()), ['Connect GitHub', 'Discard what you typed?'], 'Back did not ask');

      return {
        stays: ['Connect GitHub'],
        last:  async() => assert.equal(await typed(), TOKEN.length, 'Keep editing lost the token'),
      };
    }],
    ['a busy ask (a delete that takes a while)', async(first) => {
      await router('/dev/c/_/workspaces');
      await settled();
      assert.equal(await pressEval(BUSY_ASK), 'asked');
      await up('.dev-dialog__ok', 'the ask');
      await page.click('.dev-dialog__ok');
      await sleep(400);

      return {
        stays: ['Delete the workspace lte-example?'],
        // The work ends under the nav: the ask goes, and the nav stays open on top.
        over:  async() => {
          for (let i = 0; i < 30 && (await layers()).up.length; i++) {
            await sleep(500);
          }
          const s = await layers();

          assert.deepEqual(s.up, [], 'the ask did not close when its work ended');
          assert.equal(s.open, true, 'the nav closed with it');
          assert.deepEqual(s.under, [], `the nav is under something at ${ s.under.join(', ') }`);
        },
        after: [],
        at:    first + 1,
      };
    }],
    ['a workspace over the page', async() => {
      if (!await workspace()) {
        return null;
      }

      return { stays: [] };
    }],
    ['Connect GitHub with a token typed, over a workspace', async() => {
      if (!await workspace()) {
        return null;
      }
      const under = names(await layers());

      await connect();
      await token();

      return { stays: [...under, 'Connect GitHub'], last: async() => assert.equal(await typed(), TOKEN.length) };
    }],
    ['the conversations (the list, and the conversation it resumes)', async() => {
      await open();
      assert.ok((await layers()).up.length >= 1, 'no conversation layer up');

      return { stays: [] };
    }],
    ['the inbox', async() => {
      await page.click('[data-testid="dev-inbox-bell"]');
      await up('.dev-popover', 'the inbox');

      return { stays: [] };
    }],
    ['a menu (Refresh\'s other options)', async() => {
      await page.click('[data-testid="my-work-refresh-more"]');
      await up('.dev-popover', 'the menu');

      return { stays: [] };
    }],
    ['a popover (Views)', async() => {
      await page.click('[data-testid="workbench-views-button"]');
      await up('.dev-popover', 'the popover');

      return { stays: [] };
    }],
    ['an action sheet (a card\'s other actions)', async() => {
      await page.click('[data-testid="next-up-primary-more"]');
      await up('.ui-action-sheet', 'the action sheet');

      return { stays: [] };
    }],
  ];

  for (const [name, openIt] of kinds) {
    try {
      await ctx.step(`☰ over ${ name }`);
      const marked = skips();
      const first = await fresh();
      const want = await openIt(first);

      if (!want) {
        ran.push(`☰ over ${ name }: skipped, none on this page`);
        continue;
      }
      const before = (await nav()).index;

      await page.click('[data-testid="dev-drawer-toggle"]');
      await settled();
      const s = await layers();

      assert.equal(s.open, true, '☰ did not open the nav');
      assert.ok(s.rows > 0, 'no row of the nav in view');
      assert.deepEqual(s.under, [], `the nav is under something at ${ s.under.join(', ') }`);
      assert.equal(s.toggle, true, 'the toggle is under something');
      assert.equal(s.shown, true, 'the nav is half-open');
      assert.equal(s.moving + s.leaving, 0, 'a layer is half-open or half-closed');
      assert.equal(s.menus, 0, 'a menu or sheet is still up');
      // The screen's size, whatever the layout viewport grew to under it (innerWidth 399 over the conversations).
      assert.ok(s.right <= 390 && s.bottom <= 844, `the nav runs off the screen: right ${ s.right }, bottom ${ s.bottom } (innerWidth ${ s.width })`);
      assert.deepEqual(names(s), want.stays, 'what stayed under the nav');
      assert.ok(s.up.every((d) => d.inert), 'a layer under the nav is live');
      await ctx.snap(`p7-over-${ name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() }`);
      await want.over?.();
      if (want.pick) {
        await want.pick();
        await settled();
      } else {
        await gesture();
      }
      const after = await layers();
      const stays = want.after || want.stays;

      assert.equal(after.open, false, want.pick ? 'the page picked left the nav open' : 'Back left the nav open');
      assert.equal(after.hidden, true, 'the nav is half-closed');
      assert.deepEqual(names(after), stays, 'what is up once the nav has gone');
      assert.ok(after.up.every((d) => !d.inert), 'a layer is still inert');
      const now = await nav();
      const at = want.at ?? (stays.length ? before : first);

      assert.ok(now.url.includes('/dashboard/dev/'), `left Workbench for ${ now.url }`);
      assert.equal(now.index, at, `history is ${ now.index - at } entries from where it should be`);
      await want.last?.();
      assert.equal(skips() - marked, 0, 'Chrome marked an entry skippable for Back');
      ran.push(`☰ over ${ name } (${ want.stays.length ? `${ want.stays.length } stayed` : 'closed' }; the nav's right edge ${ s.right }, bottom ${ s.bottom }, innerWidth ${ s.width })`);
      await ctx.step(`☰ over ${ name }: the nav's right edge ${ s.right }, bottom ${ s.bottom }, innerWidth ${ s.width }`);
    } catch (e) {
      failures.push(`☰ over ${ name }: ${ e.message.split('\n')[0] }`);
    }
  }

  return { ran, failures };
}
