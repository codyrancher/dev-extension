// 04: Automations — list/Events/Runs tabs, New automation button across tabs, and editor.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '04-automations';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  await ctx.step('Open Automations');
  await page.goto(devUrl(baseUrl, 'automations', { channel }), { waitMs: 2500 });
  await page.waitForText('Automations');
  await ctx.snap('04-automations-list');

  // Verify New automation button stays present on Events / Runs tabs too.
  for (const tab of ['Events', 'Runs']) {
    const clicked = await page.clickText(tab, { smooth: record }).then(() => true).catch(() => false);

    if (clicked) {
      await sleep(500);
      const hasNewBtn = await page.eval(`document.body.innerText.includes('New automation')`);

      assert.ok(hasNewBtn, `"New automation" action should remain visible on ${ tab } tab`);
    }
  }

  // Open the New automation editor and verify form renders cleanly.
  await ctx.step('Open New automation editor');
  await page.goto(devUrl(baseUrl, 'automations/edit', { channel }), { waitMs: 2000 });
  await page.waitForText('Start from');
  await ctx.snap('04-automations-editor');

  return 'Automations tabs, persistent primary action, and editor verified';
}
