// 06: Tools — catalog, leases, browser contexts, and Rancher instances.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';

export const name = '06-tools';

export async function run(ctx) {
  const { page, baseUrl, channel } = ctx;

  await ctx.step('Open Tools page');
  await page.goto(devUrl(baseUrl, 'tools', { channel }), { waitMs: 2500 });
  await page.waitForText('Tools');

  const heading = await page.eval(`document.querySelector('h1')?.textContent?.trim() || ''`);

  assert.equal(heading, 'Tools', `Expected Tools heading, got "${ heading }"`);
  await ctx.snap('06-tools');

  return 'Tools page rendered cleanly';
}
