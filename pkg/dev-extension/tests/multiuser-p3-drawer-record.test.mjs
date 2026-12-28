// D's N=43 (multi-user phase 3, review 5.1): the drawer is for everyone GET /me answers a record, Workbench's user role
// included. overlay.ts built the panel for a record (P3.11), but AgentPanel.vue still drew only for a Rancher
// administrator: a non-administrator's drawer held `<!---->`, agentWake never ran and their pod never started.
//
// Run here as the page runs it: AgentPanel.vue's own script, its imports stubbed, on a small stand-in for the instance
// (its data, its computed values as getters, its methods), and me-record.mjs as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

import * as meRecord from '../me-record.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const panelVue = read('components/AgentPanel.vue');
const script = /<script>\n([\s\S]*?)\n<\/script>/.exec(panelVue)[1];
const template = panelVue.slice(panelVue.indexOf('<template>'));

/** Any import nobody stubbed: each name a function answering a settled promise, or a component. */
const loose = new Proxy({}, { get: (target, name) => (name === 'default' ? {} : () => Promise.resolve()) });
let loads = 0;

/** AgentPanel.vue's options, each import taken from `stubs` by the path it names, or `loose`. */
async function panelOptions(stubs) {
  const js = script
    .replace(/^import '[^']+';[^\n]*$/gm, '')
    .replace(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';[^\n]*$/gm, (whole, names, from) => `const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis.__panelStub(${ JSON.stringify(from) });`)
    .replace(/^import\s+(\w+)\s+from\s*'([^']+)';[^\n]*$/gm, (whole, name, from) => `const ${ name } = globalThis.__panelStub(${ JSON.stringify(from) }).default;`);

  assert.doesNotMatch(js, /^import\b/m, 'every import is given');
  globalThis.__panelStub = (from) => stubs[from] || loose;
  loads++;

  return (await import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ loads }\n`).toString('base64') }`)).default;
}

/** One instance: data, computed values as getters, methods bound; `$store` answers the shell's admin test. */
function instanceOf(options) {
  const vm = {
    $store: { getters: {} }, $refs: {}, $emit: () => {}, $nextTick: (fn) => Promise.resolve().then(fn),
  };

  Object.assign(vm, options.data.call(vm));
  for (const [name, fn] of Object.entries(options.computed || {})) {
    Object.defineProperty(vm, name, { get: () => (typeof fn === 'function' ? fn : fn.get).call(vm), configurable: true });
  }
  for (const [name, fn] of Object.entries(options.methods || {})) {
    vm[name] = fn.bind(vm);
  }
  // What opening does beyond the gate and the agent's start, which this test is not about.
  for (const name of ['remember', 'followSignin', 'refresh', 'startPolling', 'stopPolling', 'watchToken']) {
    vm[name] = () => Promise.resolve();
  }

  return vm;
}

const RECORD = {
  owner: 'local---u-g2f2f', userId: 'u-g2f2f', name: 'Workbench user', agentPod: 'dev-u-u-g2f2f/agent', adopted: false, moved: [],
};

/**
 * A page for someone: `record` what GET /me answers (null: none), `known` whether this page has read it yet, `admin`
 * the shell's answer (isAdminUser, and installState as install-gate.ts marks it). Answers the panel and what it asked of the agent.
 */
async function page({ record, known = true, admin = false, down = false, finish = '' }) {
  const woken = [];
  const meNow = { record: known ? record : null, known, finish: '' };
  const api = { down, finish };
  const options = await panelOptions({
    '@shell/store/type-map': { isAdminUser: () => admin },
    '../api':                {
      meNow,
      readMe: async() => {
        meNow.finish = api.finish;
        if (api.down || api.finish) {
          return null;
        }
        meNow.record = record;
        meNow.known = true;

        return record;
      },
    },
    '../me-record.mjs':      meRecord,
    '../install-state':      { installState: { noAccess: false, admin } },
    '../agent-now':          {
      agentNow: {
        agent: null, known: false, preview: '', pressing: '', pressed: '', downstream: {}, now: 0,
      },
      agentWake: async() => {
        woken.push('wake');
      },
      readAgent:  async() => null,
      agentPress: async() => undefined,
    },
    '../drawer':             {
      readDrawerState: () => ({ open: false }), writeDrawerState: () => {}, drawerLive: { open: false }, arrange: (list) => list, PLACEMENTS: ['right'], DEFAULT_PLACEMENT: 'right', MIN_SIZE: 200, VIEWPORT_MARGIN: 0,
    },
    '../agent-signin.mjs':   { SIGNIN_DRAWER: {}, signinNeeded: () => false },
    '../tab-order.mjs':      { readTabOrder: () => [], writeTabOrder: () => {}, orderedBy: (list) => list },
    '../conversation-head':  { CONVERSATION_HEAD: 'head', createConversationHead: () => ({}) },
    '../drawer-prompts':     { panelPrompts: async() => [] },
  });

  return { panel: instanceOf(options), woken, api };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('N=43: someone with a record who is not an administrator gets the drawer, and their agent is woken', async() => {
  const { panel, woken } = await page({ record: RECORD, admin: false });

  assert.equal(panel.mayOpen, true);
  panel.setOpen(true);
  assert.equal(panel.open, true, 'opened');
  assert.equal(panel.whose.state, 'own');
  assert.deepEqual(woken, ['wake'], 'agentWake ran: a stopped pod is started');
  // The root draws for exactly that: open, and the record.
  assert.match(template, /<DockPanel\n\s+v-if="\(open && mayOpen\) \|\| unanswered"/);
  assert.doesNotMatch(template, /v-if="open && admin"/);
});

test('N=43: opened before the page read GET /me (Ask, a page\'s link), it asks, and opens for a record', async() => {
  const { panel, woken } = await page({ record: RECORD, known: false });

  panel.setOpen(true);
  assert.equal(panel.open, false, 'not before GET /me answered');
  await settle();
  assert.equal(panel.open, true);
  assert.deepEqual(woken, ['wake']);
});

test('N=43: someone GET /me answers no record gets nothing, administrator or not, and no agent is woken', async() => {
  for (const [admin, known] of [[false, true], [true, true], [false, false], [true, false]]) {
    const { panel, woken } = await page({ record: null, admin, known });

    panel.setOpen(true);
    await settle();
    assert.equal(panel.open, false, JSON.stringify({ admin, known }));
    assert.equal(panel.mayOpen, false);
    assert.deepEqual(woken, []);
    // Nor through a toggle or the Assistant.
    panel.toggle();
    panel.showAssistant?.('');
    await settle();
    assert.equal(panel.open, false);
  }
});

test('N=43: the start line\'s quote of the pod\'s own words stays an administrator\'s, and Suggested work follows the record', () => {
  assert.match(script, /agentStartView\(this\.agentNow\.agent, \{ now: this\.agentNow\.now, admin: this\.admin, pressed: this\.agentNow\.pressed \}\)/);
  // The shell's answer as installState keeps it: isAdminUser throws until the schemas load (N=45's page rig).
  assert.match(script, /admin\(\) \{\n\s+return this\.install\.admin === true;\n\s+\},/);
  assert.equal((script.match(/this\.admin\b/g) || []).length, 1, 'the quote is its only use');
  const frame = read('components/home/HomeFrame.vue');

  assert.match(frame, /suggests\(\) \{\n\s+return this\.connected && this\.widget\.type === 'next-up' && !!meNow\.record\?\.owner;\n\s+\},/);
  assert.doesNotMatch(frame, /isAdminUser/);
  assert.match(read('overlay.ts'), /return !!\(await readMe\(\)\.catch\(\(\) => null\)\)\?\.owner;/, 'the same signal the chord asks');
});

test('a press that GET /me did not answer says so, and opens on the next one that does', async() => {
  const { panel, api } = await page({ record: RECORD, known: false, down: true });

  panel.setOpen(true, { restored: true });
  await settle();
  assert.equal(panel.unanswered, false, 'a drawer coming back with the page says nothing');
  panel.toggle();
  await settle();
  assert.deepEqual([panel.open, panel.unanswered, panel.whoseCopy.tone, panel.agentOwn], [false, true, 'warn', false]);
  panel.toggle();
  await settle();
  assert.equal(panel.unanswered, false, 'pressed again, it closes');
  api.down = false;
  panel.toggle();
  await settle();
  assert.deepEqual([panel.open, panel.unanswered, panel.whoseCopy], [true, false, null]);
});

test('a press before setup is finished says that, not that Workbench did not answer', async() => {
  const { panel } = await page({ record: RECORD, known: false, finish: 'setup' });

  panel.toggle();
  await settle();
  assert.deepEqual([panel.unanswered, panel.agentOwn], [true, false], 'the panel is there to say it');
  assert.equal(panel.whoseCopy.line, 'The agent is waiting for Workbench\'s setup to be finished.');
});

/** overlay.ts's own answer to the chord: `press` answers whether it kept the key from the browser, `toggled` counts the panel's. */
function chord({ meNow, removalState = { active: false } }) {
  const source = read('overlay.ts');
  const cut = (from) => source.slice(source.indexOf(from), source.indexOf('\n}\n', source.indexOf(from)) + 2);
  const it = { toggled: 0 };
  const onKeyDown = new Function('meNow', 'removalState', 'readMe', 'panelInstance', 'isTyping', 'CHORD_CODE', `${ stripTypeScriptTypes(`${ cut('async function hasRecord(') }\n${ cut('function onKeyDown(') }`) }\nreturn onKeyDown;`)(
    meNow, removalState, async() => meNow.record, () => ({ toggle: () => it.toggled++ }), () => false, 'Backquote',
  );

  it.press = async() => {
    let taken = false;

    onKeyDown({
      ctrlKey: true, shiftKey: true, code: 'Backquote', preventDefault() {
        taken = true;
      }
    });
    await settle();

    return taken;
  };

  return it;
}

test('the chord opens the drawer for a record that setup made after this page was first told there was none', async() => {
  const meNow = { record: null, known: true };
  const keys = chord({ meNow });

  assert.equal(await keys.press(), false, 'nobody\'s: the key is left to the browser');
  assert.equal(keys.toggled, 0);
  meNow.record = RECORD;
  assert.equal(await keys.press(), true);
  assert.equal(keys.toggled, 1);
});

test('the chord does nothing while Workbench is being removed, or once it was: opening mints a token the removal deleted', async() => {
  const removalState = { active: false, done: false };
  const keys = chord({ meNow: { record: RECORD, known: true }, removalState });

  assert.equal(await keys.press(), true);
  assert.equal(keys.toggled, 1);
  for (const done of [false, true]) {
    Object.assign(removalState, { active: true, done });
    assert.equal(await keys.press(), false, 'the key is left to the browser');
  }
  assert.equal(keys.toggled, 1);
  assert.match(read('install-remove.ts'), /removalState\.done = true;/);
  assert.doesNotMatch(read('install-remove.ts'), /removalState\.active = false/, 'one that has ended is still `active`');
});
