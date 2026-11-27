// 02: My Work: widgets rather than tabs, one button per row, old tab links landing on their widget,
// Customize as a card of prompts for an agent (the layout is a ConfigMap an agent edits, never the page),
// and a phone page no wider than the phone. Presses nothing that starts work or writes.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '02-my-work';

export async function run(ctx) {
  const { page, baseUrl, channel, mobile } = ctx;

  await ctx.step('Open My Work');
  await page.goto(devUrl(baseUrl, 'my-work', { channel }), { waitMs: 2500 });
  await page.waitForText('My Work');

  const heading = await page.eval(`document.querySelector('h1')?.textContent?.trim() || ''`);

  assert.equal(heading, 'My Work', `Expected My Work heading, got "${ heading }"`);
  await page.waitFor('[data-testid^="home-widget-"]');

  const shape = await page.eval(`(() => {
    const main = document.querySelector('main .dev-page') || document.querySelector('main');
    const widgets = [...document.querySelectorAll('[data-testid^="home-widget-"][id]')].map((el) => el.getAttribute('data-testid').slice('home-widget-'.length));
    const rows = [...document.querySelectorAll('.ui-list-row')];
    const buttons = rows.map((row) => row.querySelectorAll('[data-testid^="home-row-"]:not([data-testid$="-more"]):not([data-testid="home-row-error"])').length);

    return { tabs: main.querySelectorAll('[role="tab"]').length, widgets, rows: rows.length, overButton: buttons.filter((n) => n > 1).length };
  })()`);

  assert.equal(shape.tabs, 0, 'My Work draws no tabs');
  assert.ok(shape.widgets.length >= 5, `Expected the default widgets, saw ${ shape.widgets.join(', ') }`);
  assert.deepEqual(shape.widgets.filter((type) => type !== 'setup').slice(0, 2), ['next-up', 'pr-list'], 'Next up leads, then the pull requests waiting on you');
  assert.equal(shape.overButton, 0, 'no row has more than one primary button');
  await ctx.snap('02-my-work-desktop');

  await ctx.step('Customize suggests prompts for an agent');
  await page.eval(`document.querySelector('[data-testid="my-work-customize"]').dispatchEvent(new FocusEvent('focus'))`);
  await page.waitFor('[data-testid="my-work-customize-card"]');
  const prompts = await page.eval(`[...document.querySelectorAll('[data-testid="my-work-prompt"]')].map((el) => el.textContent.trim())`);
  const card = await page.eval(`document.querySelector('[data-testid="my-work-customize-card"]').textContent`);

  assert.ok(prompts.length >= 2, `the card suggests prompts (${ prompts.length })`);
  assert.equal((card.match(/dev-system\/dev-my-work/g) || []).length, 1, 'where the layout is, said once under the prompts');
  await ctx.snap('02-my-work-customize');
  await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

  await ctx.step('An old tab link lands on its widget');
  await page.goto(devUrl(baseUrl, 'my-work#dependabot', { channel }), { waitMs: 2500 });
  await page.waitFor('[data-testid="home-widget-dependabot"]');
  await sleep(600);
  const landed = await page.eval(`document.activeElement?.getAttribute('data-testid') || ''`);

  assert.equal(landed, 'home-widget-dependabot', `#dependabot focused ${ landed || 'nothing' }`);

  if (mobile) {
    await ctx.step('My Work at phone width');
    await page.setViewport(390, 844, { isMobile: true });
    await sleep(800);
    const width = await page.eval('document.documentElement.scrollWidth');

    assert.ok(width <= 390, `the page is ${ width }px wide in a 390px phone`);
    await ctx.snap('02-my-work-mobile');
    await page.setViewport(1440, 900, { isMobile: false });
    await sleep(300);
  }

  return `${ shape.widgets.length } widgets (${ shape.widgets.join(', ') }), ${ shape.rows } rows`;
}
