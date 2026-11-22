// 09: First-run onboarding & on-demand prompts — Quick Setup, Notes backup opt-in, and tool secret modals.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '09-first-run';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  // 1. Mandatory 3-step Quick Start wizard (no close button, no skip).
  await ctx.step('Quick Start wizard — Step 1: Connect GitHub');
  await page.goto(devUrl(baseUrl, 'my-work?setup=1', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="quick-setup-step-1"]');
  await page.waitFor('[data-testid="quick-setup-gh-token"]');
  await page.waitFor('[data-testid="quick-setup-token-link"]');
  const hasCloseBtn = await page.eval(`!!document.querySelector('.dev-modal__close')`);

  assert.equal(hasCloseBtn, false, 'Quick Start wizard should not have a close button');
  await sleep(500);
  await ctx.snap('09-first-run-step-1-github');

  // Type a short demo token (<12 chars so live GitHub check stays idle) and advance to Step 2.
  await ctx.step('Quick Start wizard — Step 2: Choose coding agent');
  await page.type('[data-testid="quick-setup-gh-token"]', 'ghp_demo12');
  await sleep(300);
  await page.click('[data-testid="quick-setup-next"]', { smooth: record });
  await page.waitFor('[data-testid="quick-setup-step-2"]');
  await page.waitFor('[data-testid="quick-setup-save"]');
  await page.click('[data-testid="quick-setup-cli-agy"]', { smooth: record });
  await sleep(400);
  await page.click('[data-testid="quick-setup-cli-claude"]', { smooth: record });
  await sleep(400);
  await ctx.snap('09-first-run-step-2-agent');

  // 2. Notes first-visit backup opt-in modal.
  await ctx.step('Notes first-visit backup prompt');
  await page.goto(devUrl(baseUrl, 'strata?notes-backup-prompt=1', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="notes-backup-prompt"]');
  const backupCopy = await page.eval(`document.body.innerText || ''`);

  assert.ok(backupCopy.includes('Back up your notes?'), 'Notes backup modal should ask whether to back up notes');
  await sleep(800);
  await ctx.snap('09-first-run-notes-backup');

  // 3. On-demand tool credential modals (Jira & Figma).
  await ctx.step('On-demand credential modal: Connect Jira');
  await page.goto(devUrl(baseUrl, 'my-work?prompt-secret=jira', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="secret-prompt-modal"]');
  await page.waitFor('[data-testid="secret-prompt-input-JIRA_TOKEN"]');
  await sleep(800);
  await ctx.snap('09-first-run-jira-prompt');

  await ctx.step('On-demand credential modal: Connect Figma');
  await page.goto(devUrl(baseUrl, 'tools?prompt-secret=figma', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="secret-prompt-modal"]');
  await page.waitFor('[data-testid="secret-prompt-input-FIGMA_API_KEY"]');
  await sleep(800);
  await ctx.snap('09-first-run-figma-prompt');

  return 'Quick Setup, Notes backup opt-in, and on-demand Jira/Figma modals verified';
}
