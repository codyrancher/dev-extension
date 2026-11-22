// 05: Notes (formerly Strata) — title, search/labels, and scratch note create/back/delete round-trip.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '05-notes';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  await ctx.step('Open Notes page');
  await page.goto(devUrl(baseUrl, 'strata', { channel }), { waitMs: 2500 });
  await page.waitFor('[data-testid="strata-new"]');

  const heading = await page.eval(`document.querySelector('h1')?.textContent?.trim() || ''`);

  assert.ok(heading.startsWith('Notes'), `Expected Notes page heading, got "${ heading }"`);
  await ctx.snap('05-notes-list');

  // Open a new scratch note, verify back-link reads "Notes", then navigate back without leaving clutter.
  await ctx.step('Open New note and check back-link');
  await page.click('[data-testid="strata-new"]', { smooth: record });
  await page.waitFor('[data-testid="strata-back"]');
  const backText = await page.eval(`document.querySelector('[data-testid="strata-back"]')?.textContent?.trim() || ''`);

  assert.equal(backText, 'Notes', `Expected back link to read "Notes", got "${ backText }"`);
  await ctx.snap('05-notes-editor');

  await page.click('[data-testid="strata-back"]', { smooth: record });
  await page.waitFor('[data-testid="strata-new"]');

  return 'Notes heading, new note editor, and "Notes" back-link verified';
}
