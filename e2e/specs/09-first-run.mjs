// 09: First-run onboarding & on-demand asks: the GitHub connect sheet, Notes backup opt-in, one connection's ask at a
// time (Jira, Figma), and Settings → Connections. Nothing is typed or saved: the sheets are opened by address only.
import assert from 'node:assert/strict';
import { devUrl } from '../lib/rancher-auth.mjs';
import { sleep } from '../lib/cdp-driver.mjs';

export const name = '09-first-run';

/** The open connect sheet's secret field: masked, marked for the recordings' censoring, never prefilled. */
const SECRET_FIELD = `(() => {
  const f = document.querySelector('[data-secret]');
  const input = f && (f.matches('input') ? f : f.querySelector('input'));

  return input ? { type: input.type, empty: !input.value, autocomplete: input.getAttribute('autocomplete') || '' } : null;
})()`;

export async function run(ctx) {
  const { page, baseUrl, channel, record } = ctx;

  // 1. The GitHub ask (onboarding P3): one sheet, why + what it unlocks, the pre-filled token link, one masked field,
  // and nothing saved until a check passes. `?setup=1` opens it by address.
  await ctx.step('Connect GitHub sheet');
  await page.goto(devUrl(baseUrl, 'my-work?setup=1', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="connect-ask-github"]');
  await page.waitFor('[data-testid="connect-create-link"]');
  const github = await page.eval(SECRET_FIELD);

  assert.ok(github, 'the GitHub sheet has a secret field');
  assert.equal(github.type, 'password', 'the token field is masked');
  assert.equal(github.empty, true, 'the token field starts empty');
  const link = await page.eval(`document.querySelector('[data-testid="connect-create-link"]')?.href || ''`);

  assert.match(link, /github\.com\/settings\/tokens/, 'the create-a-token link goes to GitHub');
  await sleep(500);
  await ctx.snap('09-first-run-connect-github');

  // 2. Notes first-visit backup opt-in modal.
  await ctx.step('Notes first-visit backup prompt');
  await page.goto(devUrl(baseUrl, 'strata?notes-backup-prompt=1', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="notes-backup-prompt"]');
  const backupCopy = await page.eval(`document.body.innerText || ''`);

  assert.ok(backupCopy.includes('Back up your notes?'), 'Notes backup modal should ask whether to back up notes');
  await sleep(800);
  await ctx.snap('09-first-run-notes-backup');

  // 3. One connection's ask at a time, opened where it's needed (here by address).
  for (const [id, where] of [['jira', 'my-work'], ['figma', 'tools']]) {
    await ctx.step(`On-demand ask: ${ id }`);
    await page.goto(devUrl(baseUrl, `${ where }?prompt-secret=${ id }`, { channel }), { waitMs: 2200 });
    await page.waitFor(`[data-testid="connect-ask-${ id }"]`);
    await sleep(800);
    await ctx.snap(`09-first-run-${ id }-ask`);
  }

  // 4. Settings → Connections: every connection's status in words, and no credential inputs on the page itself.
  await ctx.step('Settings → Connections');
  await page.goto(devUrl(baseUrl, 'settings', { channel }), { waitMs: 2200 });
  await page.waitFor('[data-testid="settings-connections"]');
  const inputs = await page.eval(`document.querySelectorAll('[data-testid="settings-connections"] input').length`);

  assert.equal(inputs, 0, 'Connections has no inputs: every change goes through the connect sheet');
  await sleep(500);
  await ctx.snap('09-first-run-connections');
  void record;

  return 'Connect GitHub sheet (masked, empty, token link), Notes backup opt-in, Jira/Figma asks, Connections without inputs verified';
}
