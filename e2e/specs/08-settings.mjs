// 08: Settings — credentials, team, CLI defaults, and comment style.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';

export const name = '08-settings';

export async function run(ctx) {
  const { page, baseUrl, channel } = ctx;

  await ctx.step('Open Settings page');
  await page.goto(devUrl(baseUrl, 'settings', { channel }), { waitMs: 2500 });
  await page.waitForText('Settings');

  const heading = await page.eval(`document.querySelector('h1')?.textContent?.trim() || ''`);

  assert.equal(heading, 'Settings', `Expected Settings heading, got "${ heading }"`);
  await ctx.snap('08-settings');

  return 'Settings page rendered cleanly';
}
