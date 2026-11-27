// 09: First-run onboarding & on-demand prompts — Quick Setup, Notes backup opt-in, and tool secret modals.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '09-first-run';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  // 1. Quick Start, for ?setup=1 only: GitHub, then the coding agent. It can be closed at any point, and a token is
  // checked with GitHub before Save is offered, so nothing is saved here (install-onboarding F13, F14).
  await ctx.step('Quick Start — Step 1: Connect GitHub');
  await page.goto(devUrl(baseUrl, 'my-work?setup=1', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="quick-setup-step-1"]');
  await page.waitFor('[data-testid="setup-github-token"]');
  await page.waitFor('[data-testid="setup-github-token-link"]');
  const hasCloseBtn = await page.eval(`!!document.querySelector('.dev-modal__close')`);

  assert.equal(hasCloseBtn, true, 'Quick Start can be closed');
  const saveEnabled = await page.eval(`!document.querySelector('[data-testid="setup-github-save"]')?.disabled`);

  assert.equal(saveEnabled, false, 'Save waits for GitHub to answer for the token');
  await sleep(500);
  await ctx.snap('09-first-run-step-1-github');

  await ctx.step('Quick Start — Step 2: Choose coding agent');
  await page.click('[data-testid="quick-setup-next"]', { smooth: record });
  await page.waitFor('[data-testid="quick-setup-step-2"]');
  await page.waitFor('[data-testid="setup-agent-save"]');
  await page.click('[data-testid="setup-agent-cli-agy"]', { smooth: record });
  await sleep(400);
  await page.click('[data-testid="setup-agent-cli-claude"]', { smooth: record });
  await sleep(400);
  const shared = await page.eval(`document.querySelector('[data-testid="setup-agent-shared"]')?.innerText || ''`);

  assert.match(shared, /shared/, 'the step says the CLI login is shared');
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

  return 'Quick Start (closable, checks before saving), Notes backup opt-in, and on-demand Jira/Figma modals verified';
}
