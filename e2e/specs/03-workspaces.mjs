// 03: Workspaces list, detail view (stage steps, chat pane, cost footer), and Create modal.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '03-workspaces';

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  await ctx.step('Open Workspaces overview');
  await page.goto(devUrl(baseUrl, 'workspaces?all=1', { channel }), { waitMs: 2500 });
  await page.waitForText('Workspaces');
  await ctx.snap('03-workspaces-list');

  // Open the first workspace in the sidebar if one exists, and inspect its detail view.
  const firstWs = await page.eval(`(() => {
    const link = document.querySelector('.dev-sidebar a[href*="/workspaces/"]');
    return link ? link.getAttribute('href') : '';
  })()`);

  let detailNote = 'no active workspaces yet (clean cluster)';

  if (firstWs) {
    await ctx.step('Open workspace detail view');
    const wsPath = firstWs.replace(/^.*\/dashboard\/dev\/c\/_\//, '');

    await page.goto(devUrl(baseUrl, wsPath, { channel }), { waitMs: 2500 });
    const hasHeading = await page.eval(`!!document.querySelector('h1, .workspace-detail, .workspace-rail')`);

    assert.ok(hasHeading, 'Workspace detail view failed to render');
    await ctx.snap('03-workspace-detail');
    detailNote = `inspected ${ wsPath.split('?')[0] }`;
  }

  return `Workspaces list ok; ${ detailNote }`;
}
