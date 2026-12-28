// Quiet repeats on the page (quiet-runs review, 2026-12-09): assistant.ts's wiring - the modes heard from the
// preferences, a refused save said under its source with the old mode back, a folded row's dismissal - and the
// Automations page's See its runs, pressed more than once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parse } from '@vue/compiler-sfc';
import * as feedLib from '../assistant-feed.mjs';
import * as prompts from '../assistant-prompts.mjs';
import * as inboxState from '../inbox-state.mjs';
import { prefsPatchApply } from '../prefs-patch.mjs';
import { prefsFromStored } from '../prefs-of.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const ts = createRequire(import.meta.url)('typescript');
const Vue = await import('vue');

/** A page module transpiled, each import taken from `stubs` by the path it names (open-workspace.test.mjs's way). */
async function pageModule(file, stubs) {
  const js = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    .replace(/^(import|export)\s*\{([^}]*)\}\s*from\s*'([^']+)';$/gm, (whole, verb, names, from) => {
      assert.ok(from in stubs, `${ file } imports ${ from }, which the test does not give it`);

      return `${ verb === 'export' ? 'export ' : '' }const {${ names.replace(/\s+as\s+/g, ': ') }} = globalThis.__quietRunsStubs[${ JSON.stringify(from) }];`;
    });

  assert.doesNotMatch(js, /^import\b/m, `${ file }: every import is given`);
  globalThis.__quietRunsStubs = stubs;
  pageModule.loads = (pageModule.loads || 0) + 1;

  return import(`data:text/javascript;base64,${ Buffer.from(`${ js }\n// load ${ pageModule.loads }\n`).toString('base64') }`);
}

/**
 * prefs.ts as the page has it: a change is shown from the moment it is asked for (every listener told), and taken back
 * if the write is refused, which the caller is told by the rejection. `refuse` makes the next writes fail.
 */
function fakePrefs(stored = {}) {
  const listeners = [];
  const sending = [];
  const sent = [];
  const state = { stored, refuse: null, release: null };
  const view = () => prefsFromStored(prefsPatchApply(state.stored, sending.flat()));
  const tell = () => listeners.forEach((l) => l(view()));

  return {
    state,
    sent,
    listeners,
    readPrefs:  async() => view(),
    onPrefs:    (l) => listeners.push(l),
    patchPrefs: async(ops) => {
      sent.push(ops);
      sending.push(ops);
      tell();
      try {
        await new Promise((resolve) => {
          state.release = resolve;
        });
        if (state.refuse) {
          throw state.refuse;
        }
        state.stored = prefsPatchApply(state.stored, ops);
      } finally {
        sending.splice(sending.indexOf(ops), 1);
        tell();
      }

      return view();
    },
  };
}

async function assistantPage(stored = {}) {
  const prefs = fakePrefs(stored);
  const watched = {};
  const mod = await pageModule('assistant.ts', {
    vue:                     { reactive: Vue.reactive },
    './page-memory.mjs':     { readKept: () => null, writeKept: () => {} },
    './assistant-prompts.mjs': prompts,
    './events':              { watch: (p, cb) => { watched[p] = cb; return () => {}; } },
    './prefs':               prefs,
    './inbox-state.mjs':     inboxState,
    './assistant-feed.mjs':  feedLib,
    './drawer':              { drawerLive: { open: false } },
    // Someone with an agent of their own, for whom the feed and its badge count (design review W4).
    './api':                 { meNow: { record: {}, known: true } },
    './me-record.mjs':       { meRecordAgentOwn: () => true },
    './now':                 { subscribeNow: (ms, cb) => { watched.clock = cb; return () => {}; } },
  });

  return { mod, prefs, watched };
}

const at = (d, h, min = 0) => new Date(2026, 11, d, h, min).toISOString();
const cost = (i) => ({
  key: `run:workspace-costs:r${ i }`, fp: 'done', kind: 'automation-run', level: 'fyi', title: 'workspace-costs finished on lte-live', subject: { ref: 'lte-live' }, source: { type: 'automation', name: 'workspace-costs', run: `r${ i }` }, state: 'done', result: `lte-live: $${ 400 + i }.17, row updated.`, updatedAt: at(9, 14, 30 - i),
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const KEY = 'automation:workspace-costs';

test('the feed\'s ages go on between dev-api\'s pushes', async() => {
  const { mod, watched } = await assistantPage();

  mod.followAssistant();
  watched['/assistant']({ messages: [cost(1)] });
  watched.clock(Date.parse(at(11, 9)));
  assert.equal(mod.assistantFeed.now, Date.parse(at(11, 9)));
  assert.deepEqual(mod.assistantView().sections.map((s) => s.id), ['earlier'], 'what came two days ago is not Today\'s');
});

test('assistant.ts hears the modes from the preferences: at load, and as they change in this tab or another', async() => {
  const { mod, prefs } = await assistantPage({ focus: { feedModes: { [KEY]: 'quiet', 'automation:x': 'loud' } } });

  mod.followAssistant();
  await settle();
  assert.deepEqual({ ...mod.assistantFeed.modes }, { [KEY]: 'quiet' }, 'read at load, anything that is no mode left out');
  prefs.listeners.forEach((l) => l(prefsFromStored({ focus: { feedModes: { [KEY]: 'each' } } })));
  assert.deepEqual({ ...mod.assistantFeed.modes }, { [KEY]: 'each' }, 'another tab\'s change, as it is pushed');
  mod.assistantFeed.messages = Array.from({ length: 8 }, (_, i) => cost(i));
  mod.assistantFeed.now = Date.parse(at(9, 15));
  assert.equal(mod.assistantView().sections.find((s) => s.id === 'today').items.length, 8, 'the view is drawn with them');
});

test('a refused save puts the old mode back and says so under its source, until it is chosen again', async() => {
  const { mod, prefs } = await assistantPage({});

  mod.followAssistant();
  await settle();
  mod.assistantFeed.messages = Array.from({ length: 8 }, (_, i) => cost(i));
  mod.assistantFeed.now = Date.parse(at(9, 15));
  const row = mod.assistantView().sections.find((s) => s.id === 'today').items[0];

  assert.equal(row.feed.mode, 'day', 'folded by its default');
  prefs.state.refuse = Object.assign(new Error('ops[0]: "focus.feedModes.automation:workspace-costs" is not a preference: one of defaultRancher'), { status: 400 });
  const saving = mod.setFeedMode(KEY, 'quiet', row.key);

  assert.deepEqual(prefs.sent.at(-1), [{ op: 'set', path: `focus.feedModes.${ KEY }`, value: 'quiet' }], 'one operation, by key');
  assert.equal(mod.assistantFeed.modes[KEY], 'quiet', 'shown from the moment it is asked for');
  assert.equal(mod.assistantView().sections.some((s) => s.id === 'today'), false);
  prefs.state.release();
  await saving;
  assert.deepEqual({ ...mod.assistantFeed.modes }, {}, 'the old mode back');
  assert.deepEqual({ ...mod.assistantFeed.modeErrors[KEY] }, { say: 'Couldn\'t save this: the Workbench service does not know this setting yet', row: row.key }, 'said under the source, on the row it was chosen on');
  assert.equal(mod.assistantView().sections.find((s) => s.id === 'today').items[0].key, row.key, 'and that row is back as it was');
  prefs.state.refuse = null;
  const again = mod.setFeedMode(KEY, 'each');

  assert.equal(mod.assistantFeed.modeErrors[KEY], undefined, 'chosen again: the line goes at once');
  prefs.state.release();
  await again;
  assert.deepEqual({ ...mod.assistantFeed.modes }, { [KEY]: 'each' }, 'and a save that is taken stays');
  assert.equal(mod.assistantFeed.modeErrors[KEY], undefined);
});

test('dismissing a folded row sends one write: a dismissed mark for every message in it', async() => {
  const { mod, prefs } = await assistantPage({});

  mod.followAssistant();
  await settle();
  mod.assistantFeed.messages = Array.from({ length: 8 }, (_, i) => cost(i));
  mod.assistantFeed.now = Date.parse(at(9, 15));
  const row = mod.assistantView().sections.find((s) => s.id === 'today').items[0];

  assert.equal(row.group.items.length, 8);
  const before = prefs.sent.length;

  mod.dismissAssistant(row);
  assert.equal(prefs.sent.length, before + 1, 'one write');
  const ops = prefs.sent.at(-1);

  assert.deepEqual(ops.map((o) => [o.op, o.path]), Array.from({ length: 8 }, (_, i) => ['set', `inbox.ai:run:workspace-costs:r${ i }`]));
  assert.ok(ops.every((o) => o.value.fp === 'done' && typeof o.value.dismissed === 'number'), 'each at its own fingerprint, dismissed');
  assert.equal(mod.assistantView().sections.some((s) => s.id === 'today'), false, 'and the row is gone');
});

/** AutomationsTab's options, its imports stood in for: only its watchers and methods are driven. */
function tabOptions() {
  const { descriptor } = parse(read('components/automations/AutomationsTab.vue'), { filename: 'AutomationsTab.vue' });
  const names = [];
  const script = descriptor.script.content
    .replace(/^import\s+'[^']+';$/gm, '')
    .replace(/^import\s+([\s\S]*?)\s+from\s+'([^']+)';$/gm, (_, what) => {
      names.push(...(what.startsWith('{') ? what.replace(/[{}]/g, '').split(',').map((n) => n.trim()).filter(Boolean) : [what.trim()]));

      return '';
    })
    .replace('export default', 'return');

  // eslint-disable-next-line no-new-func
  return new Function(...names, script)(...names.map(() => ({})));
}

/**
 * The page as vue-router drives it: a push to the address it is already at changes nothing and tells nobody (a
 * duplicated navigation), and every change of `?runs` reaches the watcher.
 */
function automationsPage() {
  const tab = tabOptions();
  const shown = [];
  const vm = {
    rows:   [{ name: 'workspace-costs' }, { name: 'review-new-commits' }],
    show:   (row) => shown.push(row.name),
    $route: { path: '/dashboard/dev/c/_/automations', query: {}, hash: '#automations' },
  };
  const runsChanged = () => tab.watch['$route.query.runs'].call(vm);
  const go = (to) => {
    if (JSON.stringify(to.query) === JSON.stringify(vm.$route.query) && to.hash === vm.$route.hash) {
      return;
    }
    vm.$route = { ...vm.$route, query: to.query, hash: to.hash };
    runsChanged();
  };

  vm.showAsked = tab.methods.showAsked.bind(vm);
  vm.$router = { replace: async(to) => go(to) };

  return {
    vm, tab, shown, press: (name) => go({ query: { runs: name }, hash: vm.$route.hash }),
  };
}

test('See its runs opens the runs on every press: after the panel closed, and after another automation\'s', () => {
  const { vm, shown, press } = automationsPage();

  press('workspace-costs');
  assert.deepEqual(shown, ['workspace-costs'], 'the runs open');
  assert.deepEqual(vm.$route.query, {}, 'and the address lets the ask go');
  assert.equal(vm.$route.hash, '#automations', 'keeping its tab');
  // The person closes the panel, and presses again.
  press('workspace-costs');
  assert.deepEqual(shown, ['workspace-costs', 'workspace-costs'], 'a second press opens them again');
  vm.show({ name: 'review-new-commits' });
  press('workspace-costs');
  assert.deepEqual(shown, ['workspace-costs', 'workspace-costs', 'review-new-commits', 'workspace-costs'], 'and after another automation\'s runs');
});

test('See its runs before the rows are here: the ask waits for them, then opens once', () => {
  const { vm, tab, shown, press } = automationsPage();
  const rows = vm.rows;

  vm.rows = [];
  press('workspace-costs');
  assert.deepEqual(shown, [], 'nothing to open yet');
  assert.deepEqual(vm.$route.query, { runs: 'workspace-costs' }, 'the ask is kept');
  vm.rows = rows;
  tab.watch.rows.call(vm);
  tab.watch.rows.call(vm);
  assert.deepEqual(shown, ['workspace-costs'], 'opened when its row came, once');
  press('nobody');
  assert.deepEqual(shown, ['workspace-costs'], 'an automation that is not here opens nothing');
});
