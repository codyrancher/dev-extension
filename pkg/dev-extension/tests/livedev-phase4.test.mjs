// Live dev Phase 4: the Live tab in the drawer (docs/live-dev/plan.md §11, "Phase 4, as built").
//
// What is checked here, in node, with the page's own scripts run over stubs of their roads (as Phase 3b's test runs
// LiveMenu.vue): the tab's states, which are the Dev menu's (live-menu.mjs) as LiveMenu.vue says them, and what the
// drawer's header draws of them; Ask's request on the wire and its context line; admins only; no timer anywhere in the
// tab, and no read while it is hidden or not in front; the build log with the newest compile's first error marked; the
// branch's changes, read by a script run against a real git checkout; where it is drawn (the drawer's pinned tab and
// the phone list's row); and the browser's trap, no host function kept as a property.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { liveMenuView } from '../live-menu.mjs';
import {
  LIVE_TAB, LIVE_ASK_TITLE, LIVE_LOG_LINES, LIVE_DIFF_MAX, LIVE_VIEWS,
  liveAskContext, liveAskRequest, liveConversationOf, liveDiffOf, liveDiffScript, liveFirstError, liveLogView,
  liveRouteOf, liveSaveStamp, liveShipOnly, liveStamp,
} from '../live-panel.mjs';
import { parseWorkspaceDiff } from '../workspace-diff.mjs';
import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { shellStore } from './shell-store.mjs';
import { page, chromeTimers } from './live-page.mjs';
import { pageWriteSites } from './page-write-sites.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const PKG_JSON = JSON.parse(read('package.json'));
const WS = 'lte-dx-exp';
const DEV_API = '/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy';
const CONV = `p-${ WS }_live-1`;
const settle = () => new Promise((resolve) => setImmediate(resolve));
const scriptOf = (vue) => /<script>\n([\s\S]*?)<\/script>/.exec(vue)[1];

// ── The page's live code, run over stubs of its roads ───────────────────────────────────────────────

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p4-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
for (const file of ['live-tool.mjs', 'live-plugin.mjs', 'live-feed.mjs', 'live-menu.mjs', 'release-pin.mjs', 'live-panel.mjs', 'workspace-identity.mjs', 'versioned-store.mjs', 'conversation-pick.mjs', 'workspace-diff.mjs']) {
  fs.copyFileSync(path.join(PKG, file), path.join(scratch, file));
}
fs.writeFileSync(path.join(scratch, 'channel.mjs'), stripTypeScriptTypes(read('channel.ts')));

/** Replace each `from '<path>';` named in `map` with its stand-in, in code that is otherwise the page's own. */
function rewire(code, map) {
  return Object.entries(map).reduce((text, [from, to]) => text.replace(new RegExp(`from '${ from.replace(/[./@]/g, (c) => `\\${ c }`) }';`, 'g'), `from '${ to }';`), code);
}

/** A function of api.ts, cut out whole: from its `export` line to the brace that closes it. */
function apiFunction(name) {
  const api = read('api.ts');
  const at = api.search(new RegExp(`^export (?:async )?function ${ name }\\(`, 'm'));

  assert.ok(at >= 0, `api.ts has ${ name }`);

  return api.slice(at, api.indexOf('\n}\n', at) + 3);
}

const STUBS = {
  'stub-admin.mjs':     'export function isAdminUser(getters) { const s = getters[\'management/schemaFor\']; return [\'management.cattle.io.setting\'].every((t) => ((s(t) || {}).resourceMethods || []).includes(\'PUT\')); }',
  'stub-events.mjs':    'export function watch(path, fn, opts) { const w = { path, fn, opts, on: true }; globalThis.__p4.watches.push(w); return () => { w.on = false; }; }',
  'stub-tools.mjs':     [
    'export async function startTool(ws, kind, minutes) { globalThis.__p4.calls.push([\'start\', ws, kind, minutes]); return { kind, workspace: ws, running: true }; }',
    'export async function renewTool(ws, kind, minutes) { globalThis.__p4.calls.push([\'renew\', ws, kind, minutes]); return {}; }',
    'export async function stopTool(ws, kind) { globalThis.__p4.calls.push([\'stop\', ws, kind]); }',
  ].join('\n'),
  'stub-dashboard.mjs': 'export function dashboardStore() { return globalThis.__p4.store; }',
  // Phase 5c: the feed's install hand-off and the Ship view's pin, run for real in tests/livedev-phase5c.test.mjs.
  'stub-release-install.mjs': 'export function releaseHandOff() {} export async function readReleaseRecord() { return { configMap: null, record: null, pin: \'\', reason: \'\', at: \'\' }; } export async function clearReleasePin() { return \'\'; }',
  'stub-constants.mjs': 'export const DEFAULT_LEASE_MINUTES = 90; export const DEV_PRODUCT = \'dev\'; export const BLANK_CLUSTER = \'_\'; export const WORKSPACE_ROUTE = \'dev-c-cluster-workspaces-workspace\';',
  'stub-registrar.mjs': 'export const registrarState = { get list() { return { workspaces: globalThis.__p4.rows }; } }; export async function listAllWorkspaces() { globalThis.__p4.calls.push([\'registrar\']); return globalThis.__p4.rows; }' +
    // Phase 5a: the release pin as api.ts's one read a load answers it, null (nothing drawn) unless a test sets one.
    ' export const OUR_VERSION = \'0.3.809\'; export function releasePin() { return Promise.resolve(globalThis.__p4.pin || null); }',
  'stub-comp.mjs':      'export default { name: \'Stub\', render: () => null };',
  'stub-wstools.mjs':   'export async function readInWorkspace(ws, script) { globalThis.__p4.execs.push({ ws, script }); return globalThis.__p4.execAnswer; }',
  'stub-convs.mjs':     [
    'export async function listConversations(ws) { globalThis.__p4.calls.push([\'conversations\', ws]); return globalThis.__p4.conversations; }',
    'export function paneCommand(ws, id, mode) { return [\'/bin/sh\', \'/seed/shell.sh\', id, \'/workspaces/\' + ws + \'/dashboard\', \'/home\', mode, \'/workspaces/\' + ws + \'/bin/dev-shell\']; }',
  ].join('\n'),
  'stub-rows.mjs':      'export function fromDiffRows(rows) { return rows.map((r) => ({ kind: r.type, old: r.oldN, new: r.newN, text: r.text })); }',
  'stub-diff.mjs':      [
    'export function parseHunks(patch) { return patch ? [{ rows: patch.split(\'\\n\').map((text) => ({ type: text.startsWith(\'+\') ? \'add\' : text.startsWith(\'-\') ? \'del\' : text.startsWith(\'@@\') ? \'hunk\' : \'ctx\', oldN: null, newN: null, text })) }] : []; }',
    'export function highlightRows() {}',
    'export function hl(row) { return row.text; }',
  ].join('\n'),
  // api.ts's own createWorkspace and workspaceNameError, around a devFetch that records what goes on the wire.
  'api-real.mjs':       [
    `export const DEV_API = '${ DEV_API }';`,
    `export const OUR_VERSION = '${ PKG_JSON.version }';`,
    'const DEFAULT_CLUSTER = \'local\';',
    /^const NAME_PATTERN = .*$/m.exec(read('api.ts'))[0],
    /^const MAX_NAME_LENGTH = .*$/m.exec(read('api.ts'))[0],
    'export function clusterBase(c) { return \'/k8s/clusters/\' + c; }',
    [
      'export async function devFetch(url, init) {',
      '  globalThis.__p4.fetched.push({ url, init });',
      '  const a = globalThis.__p4.answer;',
      '  if (a && a.status) { throw Object.assign(new Error(a.message || (\'HTTP \' + a.status)), { status: a.status }); }',
      '  if (/\\/logs\\?tail=/.test(url)) { return { log: globalThis.__p4.log }; }',
      '  if (/\\/workspaces$/.test(url)) { const b = JSON.parse(init.body); return { name: b.name, created: false, app: b.app, repo: b.repo, conversation: b.message ? { id: globalThis.__p4.conversationId, title: \'Live dev\', reused: false, delivery: \'queued\' } : null, setup: null }; }',
      '  return {};',
      '}',
    ].join('\n'),
    stripTypeScriptTypes(apiFunction('workspaceNameError')),
    stripTypeScriptTypes(apiFunction('createWorkspace')).replace('import(\'./workspace-service\')', 'import(\'./ws.mjs\')'),
  ].join('\n'),
};

Object.entries(STUBS).forEach(([file, code]) => fs.writeFileSync(path.join(scratch, file), code));
fs.writeFileSync(path.join(scratch, 'ws.mjs'), rewire(stripTypeScriptTypes(read('workspace-service.ts')), {
  vue: pathToFileURL(path.join(ROOT, 'node_modules', '@vue', 'reactivity', 'index.js')).href, './api': './api-real.mjs', './events': './stub-events.mjs',
}));
fs.writeFileSync(path.join(scratch, 'feed.ts.mjs'), rewire(stripTypeScriptTypes(read('live-feed.ts')), {
  '@shell/store/type-map': './stub-admin.mjs', './channel': './channel.mjs', './events': './stub-events.mjs', './api': './api-real.mjs', './tools': './stub-tools.mjs', './dashboard-app': './stub-dashboard.mjs', './config/constants': './stub-constants.mjs', './release-install': './stub-release-install.mjs',
}));
fs.writeFileSync(path.join(scratch, 'live-tab.ts.mjs'), rewire(stripTypeScriptTypes(read('live-tab.ts')), {
  './api': './api-real.mjs', './workspace-service': './ws.mjs', './workspace-tools': './stub-wstools.mjs', './conversations': './stub-convs.mjs',
}));
fs.writeFileSync(path.join(scratch, 'menu.vue.mjs'), rewire(scriptOf(read('components/LiveMenu.vue')), {
  '@shell/store/type-map': './stub-admin.mjs', '../events': './stub-events.mjs', '../api': './stub-registrar.mjs', '../live-feed': './feed.ts.mjs', '../channel': './channel.mjs', '../live-menu.mjs': './live-menu.mjs', '../live-feed.mjs': './live-feed.mjs', '../config/constants': './stub-constants.mjs',
}));
fs.writeFileSync(path.join(scratch, 'panel.vue.mjs'), rewire(scriptOf(read('components/LivePanel.vue')), {
  './LiveMenu.vue': './stub-comp.mjs', './LiveChanges.vue': './stub-comp.mjs', './PodTerminal': './stub-comp.mjs', '../live-tab': './live-tab.ts.mjs', '../live-panel.mjs': './live-panel.mjs', '../live-menu.mjs': './live-menu.mjs', '../release-install': './stub-release-install.mjs',
}));
fs.writeFileSync(path.join(scratch, 'changes.vue.mjs'), rewire(scriptOf(read('components/LiveChanges.vue')), {
  './code/CodeView.vue': './stub-comp.mjs', './code/rows': './stub-rows.mjs', './pr/diff': './stub-diff.mjs', '../live-tab': './live-tab.ts.mjs', '../live-panel.mjs': './live-panel.mjs',
}));

let copies = 0;

/** A fresh copy of the menu, the panel and the changes view for one page, built for `channel`. */
async function bundleFor(channel) {
  const dir = path.join(scratch, `copy-${ ++copies }`);

  fs.mkdirSync(dir);
  for (const file of fs.readdirSync(scratch).filter((f) => f.endsWith('.mjs'))) {
    fs.copyFileSync(path.join(scratch, file), path.join(dir, file));
  }
  const before = process.env.DEV_CHANNEL;

  process.env.DEV_CHANNEL = channel;
  try {
    const load = async(file) => (await import(pathToFileURL(path.join(dir, file)).href)).default;

    return {
      menu: await load('menu.vue.mjs'), panel: await load('panel.vue.mjs'), changes: await load('changes.vue.mjs'), gate: await import(pathToFileURL(path.join(dir, 'channel.mjs')).href),
    };
  } finally {
    if (before === undefined) {
      delete process.env.DEV_CHANNEL;
    } else {
      process.env.DEV_CHANNEL = before;
    }
  }
}

/**
 * Put a page in place: the globals, Chrome's timers (and intervals, which nothing here may set), `require` for
 * package.json, and the stubs' record.
 */
function onPage(p, store, rows = []) {
  const timers = chromeTimers(p.log);
  const realInterval = globalThis.setInterval;

  p.log.intervals = [];
  globalThis.setInterval = function(fn, ms) {
    p.log.intervals.push(ms);

    return 0;
  };
  globalThis.window = p.window;
  globalThis.document = p.document;
  globalThis.require = (what) => {
    assert.equal(what, './package.json');

    return PKG_JSON;
  };
  globalThis.__p4 = {
    watches: [], fetched: [], calls: [], execs: [], store, rows, answer: null, log: '', conversations: [], conversationId: CONV, execAnswer: '',
  };

  return {
    stubs: globalThis.__p4,
    /** The roads the tab reads by, as the stubs saw them: dev-api GETs, workspace execs and conversation lists. */
    reads() {
      const s = globalThis.__p4;

      return s.fetched.filter((f) => !f.init?.method || f.init.method === 'GET').length + s.execs.length + s.calls.filter((c) => c[0] === 'conversations').length;
    },
    done() {
      timers.restore();
      globalThis.setInterval = realInterval;
      delete globalThis.window;
      delete globalThis.document;
      delete globalThis.require;
      delete globalThis.__p4;
    },
  };
}

/**
 * An Options API component's script as Vue would run it, as much as these need: props as fields, its data, its
 * computed values read live, its methods bound, its watchers (run by `$tick`, as Vue's scheduler would after a
 * change, until nothing moves), `mounted`, and `$emit`, `$nextTick`, `$refs`, `$store` and `$route`.
 */
function mount(options, props = {}, extra = {}) {
  const vm = {
    emitted: [], $refs: {}, $store: extra.$store, $route: extra.$route, ...props,
  };

  vm.$emit = extra.$emit || ((...args) => vm.emitted.push(args));
  vm.$nextTick = (fn) => Promise.resolve().then(fn);
  Object.assign(vm, options.data ? options.data.call(vm) : {});
  for (const [name, get] of Object.entries(options.computed || {})) {
    Object.defineProperty(vm, name, { get: () => get.call(vm), configurable: true });
  }
  for (const [name, fn] of Object.entries(options.methods || {})) {
    vm[name] = fn.bind(vm);
  }
  const key = (value) => JSON.stringify(value === undefined ? '<undefined>' : value);
  const watchers = Object.entries(options.watch || {}).map(([name, w]) => ({ name, handler: typeof w === 'function' ? w : w.handler, immediate: !!w?.immediate }));

  for (const w of watchers) {
    w.last = key(vm[w.name]);
    if (w.immediate) {
      w.handler.call(vm, vm[w.name]);
    }
  }
  vm.$tick = () => {
    for (let round = 0; round < 10; round++) {
      let moved = false;

      for (const w of watchers) {
        const now = key(vm[w.name]);

        if (now !== w.last) {
          w.last = now;
          moved = true;
          w.handler.call(vm, vm[w.name]);
        }
      }
      if (!moved) {
        return;
      }
    }
  };
  options.mounted?.call(vm);
  vm.$unmount = () => options.beforeUnmount?.call(vm);

  return vm;
}

/** The drawer's Live tab: LivePanel, and the LiveMenu inside it whose `view` and `record` it hears. */
function mountTab(bundle, store, { shown = true, route } = {}) {
  const panel = mount(bundle.panel, { shown }, { $store: store, $route: route });
  const menu = mount(bundle.menu, { inline: true }, {
    $store: store,
    $emit:  (name, payload) => {
      if (name === 'view') {
        panel.onView(payload);
      } else if (name === 'record') {
        panel.onRecord(payload);
      }
    },
  });
  /** dev-api's hub pushing a /live record: the menu hears it, says its view, and both run their watchers. */
  const push = async(r) => {
    globalThis.__p4.watches.find((w) => w.path === '/live' && w.on).fn(r);
    menu.$tick();
    panel.$tick();
    await settle();
    panel.$tick();
    await settle();
  };

  return { panel, menu, push };
}

/** A /live record: held by `ws`, serving `serving`, newest `build` in `state`; the plugin as dev-api read it. */
function record({
  ws = WS, serving = 1, build = serving, state = 'ok', plugin = 'present', removing = false, errors = [], why = '',
} = {}) {
  return {
    kind:  'extension-live',
    state,
    limit: 1,
    bound: {
      workspace: ws, namespace: `dev-${ ws }-extension-live`, since: '', expires: new Date(Date.now() + 80 * 60_000).toISOString(), removing,
    },
    tool:  { namespace: `dev-${ ws }-extension-live`, entry: `/k8s/clusters/local/api/v1/namespaces/dev-${ ws }-extension-live/services/http:dev-${ ws }-extension-live:80/proxy/entry.js` },
    build: {
      state, build, current: serving, serving, errors, why,
    },
    plugin,
  };
}
const OFF = {
  kind: 'extension-live', state: 'off', limit: 1, bound: null, tool: null, build: null, plugin: 'absent',
};
const ROWS = [{
  name: WS, repo: 'codyrancher/dev-extension-priv', app: 'lte-workspace', identity: { kind: 'other', leased: true },
}];
const lastState = (panel) => panel.emitted.filter((e) => e[0] === 'state').at(-1)?.[1];

// ── 1. The tab's states: the Dev menu's, as LiveMenu says them ───────────────────────────────────

test('the Live tab says what the Dev menu\'s Live section says, from live-menu.mjs, and its header draws the dot', async() => {
  const p = page({ url: '/dashboard/dev/c/_/focus' });
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store, ROWS);

  try {
    const bundle = await bundleFor('stable');
    const { panel, push } = mountTab(bundle, shell.store);
    const brief = () => {
      const s = lastState(panel);

      return {
        kind: panel.menu.kind, tone: s.tone, title: s.title, workspace: panel.workspace, ask: panel.menu.show && !!panel.workspace,
      };
    };
    const same = (r, rows = ROWS) => liveMenuView({
      admin: true, tab: { active: 'stable', build: 0 }, record: r, rows,
    });

    assert.deepEqual(brief(), {
      kind: 'reading', tone: 'off', title: 'Live dev', workspace: '', ask: false,
    }, 'before the first record: reading');
    for (const [r, want] of [
      [OFF, {
        kind: 'idle', tone: 'off', title: 'Start live dev', workspace: '', ask: false,
      }],
      [record({ serving: 0, build: 0, state: 'starting' }), {
        kind: 'starting', tone: 'busy', title: `Live · ${ WS }`, workspace: WS, ask: true,
      }],
      [record({ serving: 0, build: 1, state: 'building' }), {
        kind: 'building', tone: 'busy', title: `Live · ${ WS }`, workspace: WS, ask: true,
      }],
      [record({
        serving: 0, build: 1, state: 'failed', errors: [{ file: 'pkg/dev-extension/index.ts', message: 'Unexpected token' }],
      }), {
        kind: 'failed', tone: 'failed', title: `Live · ${ WS }`, workspace: WS, ask: true,
      }],
      [record({ serving: 3 }), {
        kind: 'serving', tone: 'live', title: `Live #3 · ${ WS }`, workspace: WS, ask: true,
      }],
      [record({ serving: 3, build: 4, state: 'failed' }), {
        kind: 'serving', tone: 'failed', title: `Live #3 · ${ WS }`, workspace: WS, ask: true,
      }],
      [record({ serving: 3, removing: true }), {
        kind: 'stopping', tone: 'busy', title: `Live · ${ WS }`, workspace: '', ask: false,
      }],
    ]) {
      await push(r);
      assert.deepEqual(brief(), want, `${ want.kind }`);
      // The very view the Dev menu draws for the same record, not one worked out again.
      const { kind, tone, title, detail } = same(r);

      assert.deepEqual({
        kind: panel.menu.kind, tone: panel.menu.tone, title: panel.menu.title, detail: panel.menu.detail,
      }, {
        kind, tone, title, detail,
      });
    }
  } finally {
    tab.done();
  }
});

test('in a live tab: Live #n, and "#m ready · reload" when a newer build is served; the header says it; nothing reloads by itself', async() => {
  const p = page({ url: '/dashboard/dev/c/_/my-work', storage: { 'dev.channel': 'live' } });
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store, ROWS);

  try {
    const bundle = await bundleFor('live');

    p.window.__devChannel = { active: 'live', wanted: 'live', build: 7 };
    const { panel, menu, push } = mountTab(bundle, shell.store);

    await push(record({ serving: 7 }));
    assert.deepEqual([lastState(panel).title, lastState(panel).ready, panel.menu.actions], ['Live #7', 0, ['stable']]);
    await push(record({ serving: 9 }));
    assert.deepEqual([lastState(panel).title, lastState(panel).detail, lastState(panel).ready, panel.menu.actions], ['Live #7', '#9 ready', 9, ['reload', 'stable']]);
    assert.equal(p.log.reloads, 0, 'decision 6: nothing reloads by itself');
    assert.equal(panel.contextLine, 'route /dev/c/_/my-work · this tab live #7 · the slot serves #9');
    // The prompt's button is the menu's own: one reload, through channel.ts.
    menu.reload();
    assert.equal(p.log.reloads, 1);
    const drawer = read('components/AgentPanel.vue');

    assert.match(drawer, /<span\n\s+v-if="live\.ready"\n\s+class="mc-agent__live-ready"\n\s+> · #\{\{ live\.ready \}\} ready<\/span>/, 'the header says "#n ready"');
    assert.match(read('components/LiveMenu.vue'), /<i class="icon icon-refresh" \/> #\{\{ view\.ready \}\} ready · reload/, 'and the section\'s button "#n ready · reload"');
  } finally {
    tab.done();
  }
});

// ── 2. Ask ──────────────────────────────────────────────────────────────────────────────────────

test('Ask: one POST /workspaces through the workspace service, the question to the experiment\'s conversation with the context line', async() => {
  const p = page({ url: '/dashboard/dev/c/_/focus?dev-channel=live&x=1' });
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store, ROWS);

  try {
    const bundle = await bundleFor('stable');
    const { panel, push } = mountTab(bundle, shell.store);

    await push(record({ serving: 4 }));
    const context = `route /dev/c/_/focus?x=1 · this tab stable ${ PKG_JSON.version } · the slot serves #4`;

    assert.equal(panel.contextLine, context, 'where the person is, this tab\'s channel and build, and what the slot serves');
    // Nothing to send, nothing sent.
    panel.question = '   ';
    await panel.ask();
    assert.equal(tab.stubs.fetched.filter((f) => f.init?.method === 'POST').length, 0);
    panel.question = '  Make the pills collapse when there are more than five  ';
    tab.stubs.conversations = [{ id: CONV, title: LIVE_ASK_TITLE, cli: '' }];
    await panel.ask();
    const posts = tab.stubs.fetched.filter((f) => f.init?.method === 'POST');

    assert.equal(posts.length, 1, 'one request');
    assert.equal(posts[0].url, `${ DEV_API }/workspaces`, 'dev-api\'s workspace service (api.ts sends it through ui-aggregator-api)');
    assert.deepEqual(JSON.parse(posts[0].init.body), {
      name:    WS,
      create:  false,
      message: {
        title:   'Live dev',
        prompt:  'Make the pills collapse when there are more than five',
        context: `Asked from the Live tab of the Dev extension's drawer, which sends this line with the question: ${ context }.`,
        from:    'live',
        find:    'any',
        open:    'send',
      },
    });
    assert.equal(uiAggDevApiAllowed('POST', '/workspaces'), true, 'a route the aggregator forwards already: no aggregator change');
    assert.deepEqual([panel.question, panel.askError, panel.askNote, panel.pane], ['', '', 'Sent to Live dev: its agent starts with it.', 'conversation']);
    assert.equal(panel.conversation.id, CONV, 'the conversation it went to is drawn under the box');
    assert.deepEqual(panel.conversation.command.slice(0, 3), ['/bin/sh', '/seed/shell.sh', CONV]);
    // A refusal is said, and the question kept to send again.
    tab.stubs.answer = { status: 409, message: 'Live dev is waiting on your answer, so nothing was typed into it.' };
    panel.question = 'and again';
    await panel.ask();
    assert.deepEqual([panel.question, panel.askError], ['and again', 'Live dev is waiting on your answer, so nothing was typed into it.']);
  } finally {
    tab.done();
  }
});

test('Ask\'s rules: the context line in a stable and a live tab, the request, and the conversation it reaches', () => {
  const r = record({ serving: 5 });

  assert.equal(liveRouteOf('/dashboard/c/local/explorer?dev-channel=stable#x'), '/c/local/explorer#x');
  assert.equal(liveRouteOf('/dev/c/_/focus'), '/dev/c/_/focus', 'the router\'s path as it is');
  assert.equal(liveAskContext({
    route: '/dev/c/_/focus', tab: { active: 'stable', build: 0 }, release: '0.3.809', record: r,
  }), 'route /dev/c/_/focus · this tab stable 0.3.809 · the slot serves #5');
  assert.equal(liveAskContext({ route: '/dev/c/_/focus', tab: { active: 'live', build: 5 }, record: r }), 'route /dev/c/_/focus · this tab live #5', 'a tab on the served build says it once');
  assert.equal(liveAskContext({ route: '/x', tab: { active: 'stable' }, release: '1.0.0', record: OFF }), 'route /x · this tab stable 1.0.0');
  assert.equal(liveAskRequest({ workspace: WS, question: '  ' }), null);
  assert.equal(liveAskRequest({ workspace: '', question: 'why' }), null);
  assert.equal(liveAskRequest({ workspace: WS, question: 'why' }).message.context, '', 'no context, none sent');
  assert.equal(liveAskRequest({ workspace: WS, question: 'x'.repeat(9000) }).message.prompt.length, 8000);
  // The conversation drawn before the first Ask: the one titled Live dev, else the newest of the workspace's own,
  // never a discussion; none at all is "Ask starts one".
  assert.equal(liveConversationOf([]), null);
  assert.equal(liveConversationOf([{ id: 'a', title: 'Fix #1' }, { id: 'b', title: 'Discuss index.ts L3' }]).id, 'a');
  assert.equal(liveConversationOf([{ id: 'a', title: 'Live dev' }, { id: 'b', title: 'Notes' }]).id, 'a');
  assert.equal(liveConversationOf([{ id: 'a', title: 'Notes' }, { id: 'b', title: 'More' }]).id, 'b');
});

// ── 3. Admins only ──────────────────────────────────────────────────────────────────────────────

test('admins only: a non-admin\'s tab draws nothing, follows nothing and reads nothing; the drawer and the phone list are an admin\'s', async() => {
  for (const [shell, why] of [[shellStore({ admin: false, ready: true }), 'not an admin'], [shellStore({ admin: false }), 'the store not loaded']]) {
    const p = page();
    const tab = onPage(p, shell.store, ROWS);

    try {
      const bundle = await bundleFor('stable');
      const { panel } = mountTab(bundle, shell.store);

      // A record arriving by another way (another component's watch) still opens nothing.
      panel.onRecord(record({ serving: 3 }));
      panel.$tick();
      await settle();
      assert.equal(panel.menu.show, false, why);
      assert.equal(lastState(panel).show, false, why);
      assert.equal(panel.active, false, `${ why }: never active`);
      assert.equal(tab.stubs.watches.length, 0, `${ why }: no /live watch`);
      assert.equal(tab.reads(), 0, `${ why }: no read`);
    } finally {
      tab.done();
    }
  }
  const panelVue = read('components/LivePanel.vue');

  assert.match(panelVue, /<template v-if="menu\.show && workspace">/, 'Ask and the views only for an admin, while a workspace holds the slot');
  assert.match(scriptOf(panelVue), /active\(\) \{\n\s+return this\.shown && this\.visible && this\.menu\.show;/);
  const drawer = read('components/AgentPanel.vue');

  assert.ok(drawer.indexOf('v-if="open && admin"') < drawer.indexOf('<LivePanel'), 'the Live tab is inside the drawer, which is an admin\'s');
  assert.match(read('components/DevSidebar.vue'), /label: 'Conversations', icon: 'icon-terminal', action: 'conversations', phone: true, admin: true/, 'and the phone list is too');
});

// ── 4. No timers; nothing read while hidden or not in front ─────────────────────────────────────

test('the tab keeps no timer, and reads only while it is in front of somebody: never while hidden, once on coming back', async() => {
  const p = page({ url: '/dashboard/dev/c/_/focus' });
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store, ROWS);

  try {
    const bundle = await bundleFor('stable');
    const { panel, push } = mountTab(bundle, shell.store, { shown: false });
    const logReads = () => tab.stubs.fetched.filter((f) => /\/logs\?tail=/.test(f.url)).length;

    tab.stubs.log = '[extension-live] #1 ok in 2.0 s';
    await push(record({ serving: 1 }));
    panel.choose('log');
    panel.$tick();
    await settle();
    assert.equal(tab.reads(), 0, 'not the drawer\'s tab in front: nothing read');
    // In front: the open view's read, once.
    panel.shown = true;
    panel.$tick();
    await settle();
    assert.equal(logReads(), 1, 'the log, once');
    assert.equal(tab.stubs.fetched.at(-1).url, `${ DEV_API }/tools/${ WS }/extension-live/logs?tail=${ LIVE_LOG_LINES }`);
    await push(record({ serving: 1 }));
    assert.equal(logReads(), 1, 'the same record again: nothing');
    await push(record({ serving: 1, build: 2, state: 'building' }));
    assert.equal(logReads(), 2, 'a new compile: once more');
    // The browser tab hidden: the slot moves twice, the view changes, and nothing is read.
    p.setVisible(false);
    panel.$tick();
    await push(record({ serving: 2 }));
    await push(record({ serving: 2, build: 3, state: 'failed' }));
    panel.choose('conversation');
    panel.$tick();
    panel.choose('log');
    panel.$tick();
    await settle();
    assert.equal(logReads(), 2, 'hidden: no read');
    assert.equal(tab.stubs.calls.filter((c) => c[0] === 'conversations').length, 0, 'hidden: no conversation list');
    // Seen again: what moved meanwhile, once.
    p.setVisible(true);
    panel.$tick();
    await settle();
    assert.equal(logReads(), 3, 'visible again: one read of what moved');
    // Behind another drawer tab, the same.
    panel.shown = false;
    panel.$tick();
    await push(record({ serving: 3 }));
    assert.equal(logReads(), 3);
    assert.deepEqual([p.log.timers, p.log.intervals], [[], []], 'no timeout and no interval, from first record to last');
    panel.$unmount();
    assert.equal((p.docListeners.visibilitychange || []).length, 0, 'its visibility listener goes with it');
  } finally {
    tab.done();
  }
  for (const file of ['components/LivePanel.vue', 'components/LiveChanges.vue', 'live-tab.ts', 'live-panel.mjs', 'workspace-diff.mjs']) {
    assert.doesNotMatch(read(file).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''), /setTimeout|setInterval|everyWhileShown|requestAnimationFrame/, `${ file } keeps no timer`);
  }
  // The drawer the tab lives in, and the phone list, keep their 12 s beat for the conversations' dots; it reads
  // nothing while the tab is hidden, so a hidden tab with the drawer open makes no request (the Chrome rig's
  // drawer-live holds the whole of it across that beat).
  assert.match(scriptOf(read('components/AgentPanel.vue')), /async pollStates\(\) \{\n(?:\s+\/\/[^\n]*\n)+\s+if \(!this\.open \|\| this\.loading \|\| document\.visibilityState === 'hidden'\) \{\n\s+return;/);
  assert.match(scriptOf(read('components/GlobalConversations.vue')), /async pollStates\(\) \{\n\s+\/\/[^\n]*\n\s+if \(this\.loading \|\| document\.visibilityState === 'hidden'\) \{\n\s+return;/);
});

test('Changes: read once when looked at, once per save the slot reports, never while out of sight', async() => {
  const p = page();
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store, ROWS);

  try {
    const { changes: options } = await bundleFor('stable');

    tab.stubs.execAnswer = ['@@BRANCH live/pills', '@@BASE abc1234', '@@AHEAD 2', '@@BEHIND 1', '@@GENERATED', 'pkg/dev-extension/dev-api.generated.ts', '@@DIFF',
      'diff --git a/pkg/dev-extension/index.ts b/pkg/dev-extension/index.ts', 'index 1..2 100644', '--- a/pkg/dev-extension/index.ts', '+++ b/pkg/dev-extension/index.ts', '@@ -1,1 +1,2 @@', ' a', '+b',
      'diff --git a/pkg/dev-extension/dev-api/server.mjs b/pkg/dev-extension/dev-api/server.mjs', 'index 1..2 100644', '--- a/pkg/dev-extension/dev-api/server.mjs', '+++ b/pkg/dev-extension/dev-api/server.mjs', '@@ -1 +1 @@', '-x', '+y', '', '@@END'].join('\n');
    const vm = mount(options, { workspace: WS, stamp: `${ WS }|4`, active: false });

    await settle();
    assert.equal(tab.stubs.execs.length, 0, 'out of sight: not read');
    vm.active = true;
    vm.$tick();
    await settle();
    assert.equal(tab.stubs.execs.length, 1, 'looked at: read once');
    assert.equal(tab.stubs.execs[0].ws, WS);
    assert.match(tab.stubs.execs[0].script, /git merge-base origin\/main HEAD/);
    assert.deepEqual(vm.files.map((f) => [f.path, f.additions, f.deletions]), [['pkg/dev-extension/dev-api/server.mjs', 1, 1], ['pkg/dev-extension/index.ts', 1, 0]]);
    assert.deepEqual(vm.shipOnly, ['pkg/dev-extension/dev-api/server.mjs', 'pkg/dev-extension/dev-api.generated.ts'], 'the ship-only banner names the service and its generated file');
    assert.deepEqual([vm.read.branch, vm.read.ahead, vm.read.behind], ['live/pills', 2, 1]);
    vm.$tick();
    await settle();
    assert.equal(tab.stubs.execs.length, 1, 'nothing new: not read again');
    vm.stamp = `${ WS }|5`;
    vm.$tick();
    await settle();
    assert.equal(tab.stubs.execs.length, 2, 'a save: read again');
    vm.active = false;
    vm.$tick();
    vm.stamp = `${ WS }|6`;
    vm.$tick();
    await settle();
    assert.equal(tab.stubs.execs.length, 2, 'out of sight: a save waits');
    vm.active = true;
    vm.$tick();
    await settle();
    assert.equal(tab.stubs.execs.length, 3, 'back in sight: read once');
    assert.deepEqual([p.log.timers, p.log.intervals], [[], []]);
  } finally {
    tab.done();
  }
  // One save is one read of the diff; the log moves with the compile's end as well.
  const a = record({ serving: 3, build: 4, state: 'building' });
  const b = record({ serving: 4, build: 4, state: 'ok' });

  assert.equal(liveSaveStamp(a), liveSaveStamp(b));
  assert.notEqual(liveStamp(a), liveStamp(b));
  assert.equal(liveStamp(record({ removing: true })), '');
  assert.equal(liveStamp(OFF), '');
});

// ── 5. The build log ────────────────────────────────────────────────────────────────────────────

test('the build log: the newest compile\'s first error marked, an older one fixed since left alone, colour taken out', () => {
  const failed = [
    '[extension-live] building /workspaces/x/dashboard/pkg/dev-extension, watching it for changes',
    '[extension-live] #1 ok in 21.6 s at 1234abcd',
    '[extension-live] #2 failed in 2.0 s; build #1 is still served',
    '\x1b[31mpkg/dev-extension/index.ts: [tsl] ERROR in index.ts(117,23) TS1109: Expression expected.\x1b[39m',
    'pkg/dev-extension/index.ts: SyntaxError: Unexpected token (117:23)',
    '',
  ].join('\n');
  const view = liveLogView(failed);

  assert.equal(view.lines.length, 5);
  assert.equal(view.first, 3);
  assert.equal(view.lines[3].text, 'pkg/dev-extension/index.ts: [tsl] ERROR in index.ts(117,23) TS1109: Expression expected.', 'colour codes out');
  assert.deepEqual(view.lines.map((l) => [l.error, l.first]), [[false, false], [false, false], [true, false], [true, true], [true, false]]);
  const fixed = liveLogView(`${ failed }[extension-live] #3 ok in 6.1 s\n`);

  assert.equal(fixed.first, -1, 'the newest compile is ok: nothing marked');
  assert.ok(fixed.lines.every((l) => !l.error));
  const crashed = liveLogView('[extension-live] building x\nError: Cannot find module \'vue\'\n  at y\n');

  assert.equal(crashed.first, 1, 'no outcome yet: the first line that reads as an error');
  const long = liveLogView(Array.from({ length: 1000 }, (_, i) => `line ${ i + 1 }`).join('\n'));

  assert.deepEqual([long.lines.length, long.lines[0].n, long.cut], [LIVE_LOG_LINES, 601, 600], 'the newest lines, numbered as in the whole log');
  assert.equal(liveFirstError(record({
    serving: 1, build: 2, state: 'failed', errors: [{ file: 'pkg/dev-extension/index.ts', message: 'Unexpected token\n  at 3' }],
  })), '#2 failed: pkg/dev-extension/index.ts: Unexpected token');
  assert.equal(liveFirstError(record({ serving: 2 })), '');
});

test('the build log\'s view: the log route as tools logs reads it, and /live\'s first error above it', async() => {
  const p = page();
  const shell = shellStore({ admin: true });
  const tab = onPage(p, shell.store, ROWS);

  try {
    const bundle = await bundleFor('stable');
    const { panel, push } = mountTab(bundle, shell.store);

    tab.stubs.log = '[extension-live] #2 failed in 2.0 s; build #1 is still served\npkg/dev-extension/index.ts: Unexpected token\n';
    panel.choose('log');
    await push(record({
      serving: 1, build: 2, state: 'failed', errors: [{ file: 'pkg/dev-extension/index.ts', message: 'Unexpected token' }],
    }));
    assert.equal(panel.firstError, '#2 failed: pkg/dev-extension/index.ts: Unexpected token');
    assert.deepEqual(panel.logView.lines.filter((l) => l.first).map((l) => l.text), ['pkg/dev-extension/index.ts: Unexpected token']);
  } finally {
    tab.done();
  }
  assert.match(read('components/LivePanel.vue'), /:data-first="line\.first \? 'true' : null"/);
});

// ── 6. Changes, against a real checkout ─────────────────────────────────────────────────────────

test('the changes script, run against a real git checkout: the branch since origin/main, uncommitted and untracked files, generated ones named and not drawn', (t) => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    execFileSync('bash', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('no git or bash here');

    return;
  }
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p4-ws-'));
  const repo = path.join(ws, 'dashboard');
  const git = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', '-c', 'init.defaultBranch=main', ...args], { cwd: repo, stdio: 'pipe' }).toString();
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  };

  try {
    fs.mkdirSync(repo);
    git('init', '-q');
    put('pkg/dev-extension/index.ts', 'one\ntwo\n');
    put('pkg/dev-extension/dev-api.generated.ts', 'export const X = 1;\n');
    put('pkg/dev-extension/dev-api/server.mjs', 'a\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-qb', 'live/pills');
    put('pkg/dev-extension/index.ts', 'one\ntwo\nthree\n');
    git('commit', '-qam', 'three');
    put('pkg/dev-extension/dev-api/server.mjs', 'b\n');
    put('pkg/dev-extension/dev-api.generated.ts', 'export const X = 2;\n');
    put('pkg/dev-extension/components/New Thing.vue', '<template />\n');
    // main moves on after the branch left it.
    git('checkout', '-q', 'main');
    put('README.md', 'later\n');
    git('add', 'README.md');
    git('commit', '-qm', 'later');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('checkout', '-q', 'live/pills');
    const out = execFileSync('bash', ['-c', `WS=${ ws }\n${ liveDiffScript() }`]).toString();
    const got = liveDiffOf(out);
    const files = parseWorkspaceDiff(got.diff);

    assert.deepEqual([got.missing, got.branch, got.ahead, got.behind, got.truncated], ['', 'live/pills', 1, 1, false]);
    assert.deepEqual(got.generated, ['pkg/dev-extension/dev-api.generated.ts']);
    assert.deepEqual(files.map((f) => [f.path, f.status, f.additions, f.deletions]), [
      ['pkg/dev-extension/components/New Thing.vue', 'added', 1, 0],
      ['pkg/dev-extension/dev-api/server.mjs', 'modified', 1, 1],
      ['pkg/dev-extension/index.ts', 'modified', 1, 0],
    ], 'committed, uncommitted and untracked (a name with a space too); README.md is main\'s, not the branch\'s');
    assert.deepEqual(liveShipOnly([...files.map((f) => f.path), ...got.generated]), ['pkg/dev-extension/dev-api/server.mjs', 'pkg/dev-extension/dev-api.generated.ts']);
    // No origin/main, no checkout.
    git('update-ref', '-d', 'refs/remotes/origin/main');
    assert.match(liveDiffOf(execFileSync('bash', ['-c', `WS=${ ws }\n${ liveDiffScript() }`]).toString()).missing, /no origin\/main/);
    assert.match(liveDiffOf(execFileSync('bash', ['-c', `WS=${ ws }/nowhere\n${ liveDiffScript() }`]).toString()).missing, /no checkout/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('changes: a diff past the bound is cut at a file, said so; the Review tab and the Live tab split diffs one way', () => {
  const file = (n) => `diff --git a/f${ n }.ts b/f${ n }.ts\nindex 1..2 100644\n--- a/f${ n }.ts\n+++ b/f${ n }.ts\n@@ -1 +1 @@\n-a\n+${ 'b'.repeat(400_000) }\n`;
  const big = `@@BRANCH b\n@@BASE x\n@@AHEAD 1\n@@BEHIND 0\n@@GENERATED\n@@DIFF\n${ [1, 2, 3, 4].map(file).join('') }\n@@END`;
  const cut = liveDiffOf(big);

  assert.equal(cut.truncated, true);
  assert.deepEqual(parseWorkspaceDiff(cut.diff).map((f) => f.path), ['f1.ts', 'f2.ts', 'f3.ts'], 'the file the cut fell in is left out whole');
  assert.ok(new TextEncoder().encode(cut.diff).length <= LIVE_DIFF_MAX);
  const review = read('components/WorkspaceReview.vue');

  assert.match(review, /import \{ parseWorkspaceDiff \} from '\.\.\/workspace-diff\.mjs';/);
  assert.match(review, /files\.value = parseWorkspaceDiff\(out\.slice\(diffStart, diffEnd >= 0 \? diffEnd : undefined\)\) as ChangedFile\[\];/);
  assert.doesNotMatch(review, /function parseDiff\(/, 'one copy');
  // The roads are the page's already: no new write site, no new dev-api route.
  const sites = pageWriteSites();

  assert.equal(Object.keys(sites).filter((s) => /^(components\/Live(Panel|Changes)\.vue|live-tab\.ts|live-panel\.mjs|workspace-diff\.mjs):/.test(s)).length, 0, 'Ask is requestWorkspace\'s write, the one site that makes it');
  assert.match(read('dev-api/server.mjs'), /\['GET', \/\^\\\/tools\\\/\(\[a-z0-9-\]\+\)\\\/\(\[a-z-\]\+\)\\\/logs\$\/, async\(m, url\) => toolLogs\(m\[1\], m\[2\], url\.searchParams\.get\('tail'\)\)\]/);
});

// ── 7. Where it is drawn ────────────────────────────────────────────────────────────────────────

test('the drawer: a pinned first tab, not closable, drawn once the conversations are read, and remembered like a conversation', () => {
  const drawer = read('components/AgentPanel.vue');
  const script = scriptOf(drawer);

  assert.equal(LIVE_TAB, 'dev-live');
  assert.match(drawer, /<Tab\n\s+v-if="liveReady"\n\s+:name="LIVE_TAB"\n\s+label="Live"\n\s+:weight="liveWeight"\n\s+>\n\s+<LivePanel\n\s+:shown="open && active === LIVE_TAB"\n\s+@state="onLiveState"\n\s+\/>/);
  assert.match(script, /liveWeight\(\) \{\n\s+return this\.sessions\.length \+ 1;/, 'before every conversation');
  assert.ok(drawer.indexOf('v-if="tab.name === LIVE_TAB"') < drawer.indexOf('<ConversationTab\n'), 'its own header, and no ConversationTab: no rename, fork or close');
  assert.match(drawer, /v-else-if="byId\(tab\.name\)"/);
  assert.match(script, /finally \{\n\s+this\.loading = false;\n[^\n]*\n\s+this\.liveReady = true;/);
  assert.match(script, /order\.find\(\(id\) => id && \(id === LIVE_TAB \|\| this\.sessions\.some/);
  // Its header's dot is the Live section's.
  assert.match(drawer, /&--live \{ background: #b5179e; \}/);
});

test('the phone list: a Live row that opens the same view as a layer, back closing it', () => {
  const list = read('components/GlobalConversations.vue');

  assert.match(list, /data-testid="phone-live-row"\n\s+@click="openLive"/);
  assert.match(list, /<DevModal\n\s+v-if="live"\n\s+size="large"\n\s+title="Live"\n\s+@close="back"\n\s+>\n\s+<LivePanel\n\s+class="global-convs__live-panel"\n\s+shown/);
  assert.match(list, /openLive\(\) \{\n\s+this\.renaming = '';\n\s+this\.live = true;\n\s+this\.push\(\);/);
  assert.match(list, /const layers = this\.chat \|\| this\.live \? 2 : 1;/);
  assert.match(list, /if \(this\.chat \|\| this\.live\) \{\n\s+this\.chat = '';\n\s+this\.live = false;/);
  assert.deepEqual(LIVE_VIEWS.map((v) => v.id), ['conversation', 'log', 'changes', 'ship']);
  const panelVue = read('components/LivePanel.vue');

  // Ship was a placeholder here until live dev's Phase 5b made it the button (tests/livedev-phase5b.test.mjs).
  assert.match(panelVue, /data-testid="live-ship"\n\s+>/, 'Ship has its view');
  // The section is LiveMenu itself, inline: the Dev menu's states and moves, not a copy of them.
  assert.match(panelVue, /<LiveMenu\n\s+class="live-panel__menu"\n\s+inline\n\s+@view="onView"\n\s+@record="onRecord"/);
  assert.doesNotMatch(scriptOf(panelVue).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ''), /liveMenuView|startLiveSlot|stopLiveSlot|switchToLive|backToStable|reloadPage|watch as watchApi/, 'no second copy of the section\'s rules or moves, and no second /live watch');
});

// ── 8. The browser's trap ───────────────────────────────────────────────────────────────────────

test('no browser host function is kept as a property or called off its object in the Live tab\'s code', () => {
  const HOST = 'setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame|fetch|queueMicrotask|addEventListener|removeEventListener|dispatchEvent|reload|replaceState|getItem|setItem|removeItem|getElementById|createElement|open';
  const files = {
    'components/LivePanel.vue':   scriptOf(read('components/LivePanel.vue')),
    'components/LiveChanges.vue': scriptOf(read('components/LiveChanges.vue')),
    'live-tab.ts':                read('live-tab.ts'),
    'live-panel.mjs':             read('live-panel.mjs'),
    'workspace-diff.mjs':         read('workspace-diff.mjs'),
  };

  for (const [file, text] of Object.entries(files)) {
    const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '\'\'');

    assert.doesNotMatch(code, new RegExp(`(?:[:=,(]|return)\\s*(?:window\\.|globalThis\\.|self\\.)?(?:${ HOST })\\s*[,;)}\\]]`), `${ file } keeps a host function as a value`);
    assert.doesNotMatch(code, /\.(setTimeout|clearTimeout|setInterval|clearInterval)\(/, `${ file } calls a timer as a method`);
    for (const m of code.matchAll(/([\w.$]*\.)?\b(addEventListener|removeEventListener)\(/g)) {
      assert.equal(m[1], 'document.', `${ file }: ${ m[2] } on the document`);
    }
    assert.doesNotMatch(code, /window\s*\[/, `${ file } reads no window[name]`);
  }
});
