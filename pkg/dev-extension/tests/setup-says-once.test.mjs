// While Workbench is set up, each thing is said in one place (R22): a row names its object in Rancher only when there is
// something to look at there, and the heading says setup for as long as install-state.ts does, which the footer asks too
// (footer-status.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import * as messages from '../install-messages.mjs';
import { compile, mount, read, stub, Vue } from './sfc-mount-rig.mjs';

const NOW = Date.parse('2026-12-28T10:00:00Z');
const row = (id, more = {}) => ({
  id, label: `The ${ id }`, status: 'running', startedAt: NOW - 20_000, typicalMs: 90_000, tookMs: 0, href: `/${ id }`, resourceLabel: `deployment/${ id }`, ...more,
});

test('a row on time has no object\'s name; a slow or failed one links it, under what happened', (t) => {
  const Rows = compile('components/setup/SetupRows.vue', {
    ...messages,
    ...Object.fromEntries(['Row', 'Stack', 'UiButton', 'UiIcon', 'UiList', 'UiText'].map((name) => [name, stub(name)])),
    UiLink:       stub('UiLink', { tag: 'a' }),
    UiListRow:    stub('UiListRow', { slots: ['title', 'meta', 'actions', 'detail'] }),
    UiStatusLine: stub('UiStatusLine', { slots: ['quote', 'fix'] }),
  });
  const { host, unmount } = mount(() => Vue.h(Rows, {
    now:  NOW,
    rows: [
      row('ready', { status: 'ready', tookMs: 5_000 }), row('starting'), row('waiting', { status: 'pending', startedAt: 0 }),
      row('slow', { startedAt: NOW - 20 * 60_000, reason: 'Back-off restarting failed container' }), row('failed', { status: 'failed', failure: { what: 'It did not start.', quote: '', fix: 'Press Retry setup.' } }),
    ],
  }));

  t.after(unmount);
  assert.deepEqual([...host.querySelectorAll('a')].map((a) => a.textContent.trim()), ['deployment/slow', 'deployment/failed']);
  assert.equal(host.querySelectorAll('[data-testid="dev-setup-row-failure"]').length, 1);
  // That it is slow stands beside its name; under it is why, and what to do.
  const slow = host.querySelector('[data-stub="Stack"][data-testid="dev-setup-row-slow"]');

  assert.match(slow.textContent, /^\s*Back-off restarting failed container\s*It may still finish\. Open deployment\/slow to see what it is waiting for, or press Retry setup\.\s*$/);
  assert.equal(host.querySelector('[data-testid="dev-setup-row-slow"] [data-stub="UiStatusLine"]'), null);
  assert.equal(host.textContent.match(/longer than usual/gi).length, 1);
});

test('the heading is a setup\'s from its first step until it is done, on the setup page too, and then a report', () => {
  const source = read('install-state.ts');
  const at = source.indexOf('export function setupRunning()');
  const installState = { phase: 'ready', setupStartedAt: 0, setupDoneAt: 0 };
  const settingUpNow = new Function('installState', `${ stripTypeScriptTypes(source.slice(at)).replaceAll('export function', 'function') }\nreturn settingUpNow;`)(installState);
  const heading = /\n {4}heading\(\) \{\n([\s\S]*?)\n {4}\},/.exec(read('components/setup/ClusterSetup.vue'))[1];
  const title = () => new Function('settingUpNow', 'installHeading', heading).call({ page: true, preview: '', blocking: { failed: false, slow: false } }, settingUpNow, messages.installHeading).title;
  const seen = [
    { phase: 'bootstrapping' }, { phase: 'ready', setupStartedAt: 5 }, { phase: 'ready', setupStartedAt: 5, setupDoneAt: 9 },
  ].map((now) => {
    Object.assign(installState, now);

    return [settingUpNow(), title()];
  });
  const setup = messages.installHeading({ failed: false, slow: false }).title;

  assert.deepEqual(seen, [[true, setup], [true, setup], [false, 'Workbench\'s services']]);
});
