// 01: Standard-mode shell & navigation (desktop + mobile drawer, header menu, Conversations mark).
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '01-shell-nav';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  await ctx.step('Open Dev standard-mode shell');
  await page.goto(devUrl(baseUrl, 'my-work', { channel }), { waitMs: 2000 });
  await page.waitFor('[data-testid="dev-menu-toggle"]');

  // Verify global nav entries in the sidebar (Notes, not Strata).
  const navLabels = await page.eval(`
    Array.from(document.querySelectorAll('.dev-sidebar__globals a, .dev-sidebar__globals button'))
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

  return `Nav verified (${ navLabels.join(', ') }); mobile drawer & Conversations mark ok`;
}
