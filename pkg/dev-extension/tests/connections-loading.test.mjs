// Settings' connections while they are read: as many rows stand in as this browser last drew, so what is under them
// does not jump when the answer lands (design DS-10: a phone's page moved by 0.44).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as connections from '../connections.mjs';
import * as messages from '../install-messages.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import { compile, flush, mount, read, stub, Vue } from './sfc-mount-rig.mjs';

const FILE = 'components/connect/ConnectionsSection.vue';
const slots = ['title', 'meta', 'actions', 'detail', 'summary'];
let answer = null;

/** Every name the page imports: the real rules, a stub for each component, and nothing for the rest. */
function deps() {
  const names = [...read(FILE).matchAll(/^import (?:(\w+)|\{([\s\S]*?)\}) from/gm)].flatMap((m) => (m[1] || m[2]).split(',').map((n) => n.trim()).filter(Boolean));
  const quiet = Object.fromEntries(names.map((name) => [name, /^(Ui|Stack|Row|Section|Vpn|Connection[A-Z]\w*$)/.test(name) ? stub(name, { slots }) : () => null]));

  return {
    ...quiet, ...connections, ...messages, readKept, writeKept,
    NarrowMixin:              { data: () => ({ narrow: false }) },
    connectContext:           () => ({ settings: {} }),
    watchSetupStatus:         () => () => {},
    onConnectionSaved:        () => () => {},
    devFetch:                 async() => null,
    readConnectionStates:     () => answer,
    readConnectionInlineInit: async() => ({}),
  };
}

function page() {
  const section = compile(FILE, { ...deps(), ConnectionRow: { props: ['row'], render: () => Vue.h('i', { 'data-row': '' }) } });

  return mount(() => Vue.h(section));
}

const held = (at) => at.querySelectorAll('[data-testid="connections-loading"] > *').length;

test('the rows that stand in are as many as were last drawn, and three on a first visit', async(t) => {
  let land;

  answer = new Promise((resolve) => (land = resolve));
  const first = page();

  t.after(first.unmount);
  await flush();
  assert.equal(held(first.host), 3, `a first visit: ${ first.host.textContent.slice(0, 200) }`);
  land({ github: { set: true }, agent: { set: true }, figma: { set: true }, jira: { set: true } });
  await flush(8);
  assert.equal(held(first.host), 0, `answered: ${ first.host.textContent.slice(0, 200) }`);
  const drawn = Number(readKept('connection-rows'));

  assert.ok(drawn > 0 && drawn !== 3, `drawn ${ drawn }`);

  answer = new Promise(() => {});
  const next = page();

  t.after(next.unmount);
  await flush();
  assert.equal(held(next.host), drawn, `kept ${ readKept('connection-rows') }`);
});
