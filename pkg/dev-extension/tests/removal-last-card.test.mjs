// The removal's last card: what it could not delete or end is a warning above what was left on purpose, on the card and in
// the summary it copies (the designer's Q37).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as messages from '../install-messages.mjs';
import * as previews from '../install-previews.mjs';
import * as removal from '../install-removal.mjs';
import { gateView } from '../gate-view.mjs';
import {
  compile, flush, mount, read, stub, Vue,
} from './sfc-mount-rig.mjs';

const FILE = 'components/setup/ClusterSetup.vue';

/** The card once a removal with these facts has ended; `copied` is what its summary put on the clipboard. */
async function lastCard(t, facts, props = {}) {
  const names = [...read(FILE).matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g));
  const copied = [];

  t.mock.method(globalThis, 'setTimeout', () => 0);
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async(text) => copied.push(text) } } });
  const Card = compile(FILE, {
    ...Object.fromEntries(names.map((name) => [name, /^[A-Z]/.test(name) ? stub(name) : () => undefined])),
    ...Object.fromEntries(Object.entries({ ...messages, ...previews, ...removal }).filter(([name]) => names.includes(name))),
    gateView,
    installState:   { admin: true, steps: [], phase: 'ready' },
    checksState:    { lines: [], running: false, at: 0 },
    releaseNotice:  { installed: '' },
    installCreates: () => [],
    removalState:   {
      active: true, done: true, startedAt: 1, finishedAt: 60_001, rows: [], choices: {}, facts, stays: ['Forks and branches on GitHub.'],
    },
    subscribeNow: () => () => {},
    UiStatusLine: stub('UiStatusLine', { slots: ['fix'] }),
    SetupAction:  { props: ['testid'], emits: ['pick'], render() {
      return Vue.h('button', { 'data-testid': this.testid, onClick: () => this.$emit('pick', 'copy-summary') });
    } },
  });
  const { host, unmount } = mount(() => Vue.h(Card, props));

  t.after(unmount);
  await flush();
  host.querySelector('[data-testid="dev-removed-face"]').click();
  await flush();

  return {
    copied: copied[0], text: host.textContent, warnings: [...host.querySelectorAll('[data-testid="dev-removed-unfinished"] [data-stub="UiStatusLine"]')].map((one) => one.getAttribute('state')),
  };
}

test('what could not be deleted or ended is a warning above what was left on purpose, also in the copied summary', async(t) => {
  const { copied, text, warnings } = await lastCard(t, { machineKeysLeft: ['/a/.machines', '/b/.machines'], machinesLeft: ['home-server'] });

  assert.deepEqual(warnings, ['warn', 'warn']);
  assert.ok(text.indexOf('may still be on the node') < text.indexOf('Left on purpose'), text);
  assert.equal(copied, [
    'Workbench is removed from this Rancher.',
    'Removed in 1 min. Reload to take Workbench out of the side menu.',
    '',
    '- Keys and passwords saved for machines may still be on the node. Workbench could not delete them. Delete /a/.machines and /b/.machines there.',
    '- Chats and terminals on home-server, which Workbench could not end. End them there.',
    '',
    'Left on purpose:',
    '- Forks and branches on GitHub.',
  ].join('\n'));
});

test('a removal that finished everything warns of nothing', async(t) => {
  const { copied, warnings } = await lastCard(t, {});

  assert.deepEqual(warnings, []);
  assert.match(copied, /side menu\.\n\nLeft on purpose:\n- Forks/);
});
