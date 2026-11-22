// 07: Skills — loaded from ai-skills-priv, filterable, and readable.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '07-skills';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  await ctx.step('Open Skills page');
  await page.goto(devUrl(baseUrl, 'skills', { channel }), { waitMs: 2500 });
  await page.waitFor('.skills, [data-testid="skills-page"], .dev-root main');
  await sleep(600);
  await ctx.snap('07-skills-list');

  // Open the first skill if skills are loaded (clean install without GH token may show empty/token notice).
  const firstSkill = await page.eval(`(() => {
    const row = document.querySelector('.skills .nav-row, .skills-list button, main .nav-row');
    return row ? (row.innerText || row.textContent || '').trim().split('\\n')[0] : '';
  })()`);

  if (firstSkill) {
    await ctx.step(`Inspect skill: ${ firstSkill }`);
    await page.click('.skills .nav-row, .skills-list button, main .nav-row', { smooth: record }).catch(() => {});
    await sleep(800);
    await ctx.snap('07-skills-detail');
  }

  return firstSkill ? `Skills loaded; inspected ${ firstSkill }` : 'Skills page rendered (no GitHub token configured yet)';
}
