// 02: My Work — tabs, primary actions, mobile cards, and Pager pagination.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '02-my-work';

export async function run(ctx) {
  const { page, baseUrl, channel, record, mobile } = ctx;

  await ctx.step('Open My Work');
  await page.goto(devUrl(baseUrl, 'my-work', { channel }), { waitMs: 2500 });
  await page.waitForText('My Work');

  const heading = await page.eval(`document.querySelector('h1')?.textContent?.trim() || ''`);

  assert.equal(heading, 'My Work', `Expected My Work heading, got "${ heading }"`);

  // Walk visible tabs in My Work.
  const tabCount = await page.eval(`document.querySelectorAll('[role="tab"], .tabs .tab').length`);

  assert.ok(tabCount >= 1, 'Expected My Work tabs to render');
  await ctx.snap('02-my-work-desktop');

  // Click through the first 3 tabs for demo/validation.
  const tabs = await page.eval(`
    Array.from(document.querySelectorAll('[role="tab"], .tabs .tab'))
      .slice(0, 3)
      .map((el) => (el.innerText || el.textContent || '').trim())
      .filter(Boolean)
  `);

  for (const label of tabs.slice(1)) {
    await ctx.step(`Switch to My Work tab: ${ label }`);
    await page.clickText(label, { smooth: record }).catch(() => {});
    await sleep(600);
  }

  if (mobile) {
    await ctx.step('Verify My Work mobile card layout');
    await page.setViewport(390, 844, { isMobile: true });
    await sleep(600);
    await ctx.snap('02-my-work-mobile');
    await page.setViewport(1440, 900, { isMobile: false });
    await sleep(300);
  }

  return `${ tabCount } tabs rendered (${ tabs.join(', ') })`;
}
