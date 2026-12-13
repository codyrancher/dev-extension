// Live Hooks Phase 2 Builder B tests (LH2.3-LH2.7):
//   - LH2.3: ui-aggregator-api /me/hooks allowlist & <96,000 B budget, next-up.mjs faceRuleOf h-, api.ts helpers
//   - LH2.4: lazy @vue/compiler-dom runtime chunk, fixture nav/page/module compilation (U-1), CSS scoping (P-6),
//            import allowlist (A-4), apiVersion check (U-4), onErrorCaptured isolation (F-5)
//   - LH2.5: loader.ts lazy import (R-1), ?dev-hooks=off kill-switch (S-8)
//   - LH2.6: "Live extension" rename, HooksMenu H0-H9, UiBarPill precedence, HookFailureBar, UiToast, HooksPage gate
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { uiAggDevApiAllowed } from '../ui-aggregator-api/dev-api-writes.mjs';
import { faceRuleOf, nextUpRowActions } from '../next-up.mjs';
import { createHookApi } from '../hooks/api-adapter.ts';
import { resolveNavBar, resolveWorkbenchMenu } from '../hooks/nav-surface.mjs';
import {
  probeHookRuntime,
  parseSfc,
  scopeHookCss,
  compileHookPage,
  evaluateHookModule,
  evaluateNavHook,
  createHookErrorBoundary,
} from '../hooks/runtime.ts';
import {
  hooksMenuView,
  hooksBarPillView,
  hookFailureBarView,
  hookUpdateToastMessage,
} from '../hooks/ui-state.mjs';
import lh2bSize from './lh-p2-sizes/lh2-b.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('LH2.3: ui-aggregator-api allows /me/hooks write routes and stays strictly under 96,000 B', () => {
  const allowed = [
    ['POST', '/me/hooks/workspace'],
    ['PUT', '/me/hooks/my-work'],
    ['DELETE', '/me/hooks/my-work'],
    ['POST', '/me/hooks/my-work/enable'],
    ['POST', '/me/hooks/my-work/disable'],
    ['POST', '/me/hooks/my-work/restore'],
    ['POST', '/me/hooks/my-work/revert'],
    ['POST', '/me/hooks/my-work/state'],
    ['POST', '/me/hooks/my-work/status'],
    ['POST', '/me/hooks/my-work/storage'],
  ];

  for (const [method, route] of allowed) {
    assert.equal(uiAggDevApiAllowed(method, route), true, `expected ${ method } ${ route } to be allowed`);
  }

  assert.equal(uiAggDevApiAllowed('PATCH', '/me/hooks/my-work'), false);
  assert.equal(uiAggDevApiAllowed('POST', '/me/hooks/my-work/unknown'), false);

  const generated = fs.readFileSync(path.join(ROOT, 'ui-aggregator-api.generated.ts'), 'utf8');
  const source = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));
  const asSent = JSON.stringify({ 'server.mjs': source, version: '0.0.0' }).length;

  assert.ok(asSent < 96_000, `ui-aggregator-api asSent ${ asSent } must stay strictly under 96,000 B`);
  assert.ok(lh2bSize.aggregator > 0 && lh2bSize.aggregator < 500, 'lh2-b.mjs records compact aggregator delta');

  // Phase 4 opens /me/hooks to standard users while keeping admin /people/.../hooks routes out of PERSON_ROUTES.
  const adminHoldSrc = fs.readFileSync(path.join(ROOT, 'admin-hold.mjs'), 'utf8');

  assert.match(adminHoldSrc, /GET \/me\/hooks/, '/me/hooks is open to standard users in Phase 4');
  assert.doesNotMatch(adminHoldSrc, /\/people\/.*hooks/, 'admin per-person hook routes stay out of PERSON_ROUTES');

  const apiSrc = fs.readFileSync(path.join(ROOT, 'api.ts'), 'utf8');

  for (const fn of ['listMyHooks', 'putMyHook', 'deleteMyHook', 'setMyHookEnabled', 'restoreMyHookVersion', 'openMyHooksWorkspace']) {
    assert.match(apiSrc, new RegExp(`export async function ${ fn }\\(`), `api.ts exports ${ fn }`);
  }
});

test('LH2.3: faceRuleOf returns hooks-workspace for h- private workspace conversations without regressing p-/agent-', () => {
  const hookCard = { task: 'agent-question', conversation: 'h-hooks-1', cls: 'other' };

  assert.equal(faceRuleOf(hookCard), 'hooks-workspace');
  assert.equal(nextUpRowActions(hookCard).primary.id, 'open-hooks-workspace');

  const hookWsCard = { task: 'agent-report', workspace: 'h-hooks-2', data: { said: 'Done' } };

  assert.equal(faceRuleOf(hookWsCard), 'hooks-workspace');

  // Non-hook cards unchanged.
  assert.equal(faceRuleOf({ task: 'agent-question', conversation: 'agent-1', cls: 'other' }), 'drawer');
  assert.equal(faceRuleOf({ task: 'agent-question', conversation: 'p-ws-1', workspace: 'lte-pr-1' }), 'workspace');
});

test('LH2.4 / U-1: lazy @vue/compiler-dom compiles fixture module, nav, and page hooks with scoping and allowlist', () => {
  // R-1: loader.ts must NEVER statically import @vue/compiler-dom or ./runtime.
  const loaderSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'loader.ts'), 'utf8');

  assert.doesNotMatch(loaderSrc, /from\s+['"]@vue\/compiler-dom['"]/);
  assert.doesNotMatch(loaderSrc, /^import\s+(?!type\b).*from\s+['"]\.\/runtime['"]/m);
  assert.match(loaderSrc, /import\(\s*\/\* webpackChunkName: "hooks-runtime" \*\/\s*'\.\/runtime'\s*\)/);

  assert.deepEqual(probeHookRuntime(), { ok: true });

  const api = createHookApi({ settings: { releasePlanning: '' } });
  const fakeVue = {
    openBlock: () => {},
    createElementBlock: (tag, props, children) => ({ tag, props, children }),
    createElementVNode: (tag, props, children) => ({ tag, props, children }),
    toDisplayString: (v) => String(v ?? ''),
    h: (type, props, children) => ({ type, props, children }),
    ref: (v) => ({ value: v }),
    onErrorCaptured: () => {},
  };

  // Fixture module hook
  const formatModule = {
    id:         'format',
    kind:       'module',
    apiVersion: 1,
    source:     'export function shout(text) { return String(text).toUpperCase() + "!"; }',
  };
  const modRes = evaluateHookModule(formatModule, { vue: fakeVue, api });

  assert.equal(modRes.exports.shout('ready'), 'READY!');
  assert.equal(modRes.unstable, false);

  // Fixture nav hook
  const navHook = {
    id:         'nav',
    kind:       'nav',
    apiVersion: 1,
    source: `
      export default {
        bar(entries) {
          return [
            { id: 'reports', label: 'Reports', to: 'reports' },
            ...entries.map((e) => e.id === 'notes' ? { ...e, label: 'Notebook' } : e),
          ];
        },
        menu(entries) {
          return entries
            .filter((e) => e.id !== 'hooks' && e.id !== 'live' && e.id !== 'back-to-rancher')
            .concat([{ id: 'live', label: 'Hijacked' }]);
        },
      };
    `,
  };
  const navRes = evaluateNavHook(navHook, { vue: fakeVue, api });
  const bar = resolveNavBar({ narrow: false, record: true, workspaces: true, settings: {} }, navRes.transform.bar);

  assert.equal(bar[0].id, 'reports');
  assert.equal(bar.find((e) => e.id === 'notes')?.label, 'Notebook');

  const menu = resolveWorkbenchMenu({ admin: true, hooksShown: true, whatsNewShown: false, labShown: false, loginName: 'demo' }, navRes.transform.menu);

  assert.ok(menu.some((e) => e.id === 'hooks' && e.label === 'Hooks'), 'kept hooks entry cannot be removed');
  assert.ok(menu.some((e) => e.id === 'live' && e.label === 'Live extension'), 'kept live entry cannot be renamed');
  assert.ok(menu.some((e) => e.id === 'back-to-rancher' && e.label === 'Back to Rancher'), 'kept back-to-rancher cannot be removed');

  // Fixture page hook importing ./format and @workbench/hooks + scoped <style>
  const pageHook = {
    id:         'reports',
    kind:       'page',
    title:      'Reports',
    path:       'reports',
    apiVersion: 1,
    source: `
      <template>
        <section class="report-card">{{ heading }}</section>
      </template>
      <script>
        import { shout } from './format';
        import api from '@workbench/hooks';
        export default {
          computed: {
            heading() { return shout('reports ' + api.version); },
          },
        };
      </script>
      <style>
        .report-card { padding: 12px; }
        button, .btn { color: red; }
      </style>
    `,
  };

  const compiled = compileHookPage(pageHook, {
    vue:     fakeVue,
    api,
    modules: { format: formatModule },
  });

  assert.equal(typeof compiled.rawComponent.render, 'function');
  assert.equal(compiled.rawComponent.computed.heading(), 'REPORTS 1.0!');
  assert.match(compiled.scopedCss, /\[data-hook-scope="reports"\] \.report-card/);
  assert.match(compiled.scopedCss, /\[data-hook-scope="reports"\] button, \[data-hook-scope="reports"\] \.btn/);
  assert.equal(compiled.unstable, false);

  // Disallowed import (A-4), <script setup>, lang="ts", and apiVersion: 2 (U-4) refused
  assert.throws(() => evaluateHookModule({
    id: 'bad', kind: 'module', apiVersion: 1, source: 'import x from "lodash"; export default x;',
  }, { vue: fakeVue, api }), /not allowed/i);

  assert.throws(() => parseSfc('<script setup>const a = 1;</script>'), /script setup/i);
  assert.throws(() => parseSfc('<script lang="ts">export default {}</script>'), /TypeScript/i);

  assert.throws(() => compileHookPage({
    id: 'future', kind: 'page', apiVersion: 2, source: '<template><div/></template>',
  }, { vue: fakeVue, api }), (err) => err.apiVersionMismatch === true && err.requiredApiVersion === 2);

  assert.equal(scopeHookCss('.box { color: blue; }', 'my-page'), '[data-hook-scope="my-page"] .box { color: blue; }');
});

test('LH2.4 / F-5: onErrorCaptured boundary catches render and @click errors without crashing Workbench', () => {
  let capturedHandler = null;
  let reportedError = null;

  const mockVue = {
    h:               (type, props, children) => ({ type, props, children }),
    ref:             (v) => ({ value: v }),
    onErrorCaptured: (fn) => {
      capturedHandler = fn;
    },
  };

  const boundary = createHookErrorBoundary(
    { name: 'BrokenHook' },
    {
      hookId:  'my-work',
      vue:     mockVue,
      onError: (err) => {
        reportedError = err;
      },
    },
  );

  const renderFn = boundary.setup({}, { attrs: {} });

  assert.equal(typeof capturedHandler, 'function', 'registers onErrorCaptured');
  const before = renderFn();

  assert.equal(before.props['data-hook-scope'], 'my-work');
  assert.ok(before.children[0], 'renders child before error');

  // Simulate child @click throw caught by Vue 3 onErrorCaptured.
  const propagate = capturedHandler(new Error('click boom'), null, 'native event handler');

  assert.equal(propagate, false, 'onErrorCaptured returns false to isolate error from Workbench');
  assert.equal(reportedError?.message, 'click boom');

  const after = renderFn();

  assert.equal(after.children[0], null, 'unmounts failing child after error');
});

test('LH2.6: LiveMenu renames "Live dev" -> "Live extension" and keeps live-menu.mjs unchanged', () => {
  const liveMenuSrc = fs.readFileSync(path.join(ROOT, 'components', 'LiveMenu.vue'), 'utf8');

  assert.match(liveMenuSrc, />\s*Live extension\s*</);
  assert.doesNotMatch(liveMenuSrc, />\s*Live dev\s*</);
});

test('LH2.6: HooksMenu H0-H9, bar UiBarPill precedence, HookFailureBar, and UiToast copy match design verbatim', () => {
  // H0
  const h0 = hooksMenuView({ hooks: [], tabState: 'on', clusterEnabled: true });

  assert.equal(h0.code, 'H0');
  assert.equal(h0.note, 'Change your own pages, bar and menu.');

  // H1
  const pageHook = { id: 'my-work', kind: 'page', title: 'My Work', path: 'my-work', version: 4, enabled: true, replaces: true };
  const h1 = hooksMenuView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true });

  assert.equal(h1.code, 'H1');
  assert.equal(h1.trail.text, '1 on');

  // H2 (replaced page)
  const h2 = hooksMenuView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true }, { hook: pageHook, showingOriginal: false, replaces: true });

  assert.equal(h2.code, 'H2');
  assert.equal(h2.showEditThisPage, true);
  assert.equal(h2.showOriginalPage, true);

  // H3 (showing original)
  const h3 = hooksMenuView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true }, { hook: pageHook, showingOriginal: true, replaces: true });

  assert.equal(h3.code, 'H3');
  assert.equal(h3.showYourPage, true);

  // H4 (failing rows, capped at 3)
  const navHook = { id: 'nav', kind: 'nav', version: 2, enabled: true };
  const addedHook = { id: 'reports', kind: 'page', title: 'Reports', path: 'reports', version: 1, enabled: true, replaces: false };
  const h4 = hooksMenuView({
    hooks:          [pageHook, navHook, addedHook],
    tabState:       'on',
    clusterEnabled: true,
    statuses:       {
      'my-work': { state: 'failed', version: 4, showingVersion: 3, error: 'Line 12: bad' },
      nav:       { state: 'failed', version: 2, error: 'bad nav' },
      reports:   { state: 'runtime-error', version: 1, runtimeError: 'click err' },
    },
  });

  assert.equal(h4.code, 'H4');
  assert.equal(h4.failing[0].label, 'My Work: version 3 is showing');
  assert.equal(h4.failing[1].label, 'Bar and menu: the original is showing');
  assert.equal(h4.failing[2].label, 'Reports: an error after it opened');
  assert.equal(h4.trail.text, '3 failing');
  assert.equal(h4.trail.tone, 'error');

  // H5 (switch vs URL ?dev-hooks=off)
  const h5Switch = hooksMenuView({ hooks: [pageHook], tabState: 'off', tabSource: 'api', clusterEnabled: true });
  const h5Url = hooksMenuView({ hooks: [pageHook], tabState: 'off', tabSource: 'query', clusterEnabled: true });

  assert.equal(h5Switch.code, 'H5');
  assert.equal(h5Switch.note, 'Off in this tab only. Your other tabs still run your hooks.');
  assert.equal(h5Url.code, 'H5');
  assert.equal(h5Url.note, 'Off in this tab, from its address. Your other tabs still run your hooks.');

  // H6 (hung)
  const h6 = hooksMenuView({ hooks: [pageHook], tabState: 'off', tabSource: 'hung', clusterEnabled: true });

  assert.equal(h6.code, 'H6');
  assert.equal(h6.statusLine.state, 'warn');

  // H7 (cluster off)
  const h7 = hooksMenuView({ hooks: [pageHook], tabState: 'on', clusterEnabled: false });

  assert.equal(h7.code, 'H7');
  assert.equal(h7.statusLine.text, 'Hooks are off on this Rancher.');
  assert.equal(h7.showTurnOnForAll, true);

  // H8 (admin turned off)
  const h8 = hooksMenuView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true, adminOffBy: 'Alex', adminOffReason: 'High load' });

  assert.equal(h8.code, 'H8');
  assert.equal(h8.statusLine.text, 'Alex turned your hooks off.');

  // H9 (CSP / no compiler)
  const h9Csp = hooksMenuView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true, cannotRun: 'csp' });

  assert.equal(h9Csp.code, 'H9');
  assert.equal(h9Csp.statusLine.text, 'Hooks cannot run on this Rancher: its security policy blocks them.');

  // Bar pill precedence
  assert.equal(hooksBarPillView({ hooks: [] }), null);
  assert.equal(hooksBarPillView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true, statuses: { 'my-work': { state: 'failed', version: 4 } } })?.label, '1 hook failing');
  assert.equal(hooksBarPillView({ hooks: [pageHook], tabState: 'off', tabSource: 'hung', clusterEnabled: true })?.tone, 'attention');
  assert.equal(hooksBarPillView({ hooks: [pageHook], tabState: 'off', tabSource: 'query', clusterEnabled: true })?.label, 'Hooks off');
  assert.equal(hooksBarPillView({ hooks: [pageHook], tabState: 'on', clusterEnabled: false })?.tone, 'idle');
  assert.equal(hooksBarPillView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true }, { hook: pageHook, showingOriginal: true, replaces: true })?.label, 'Original page');
  assert.equal(hooksBarPillView({ hooks: [pageHook], tabState: 'on', clusterEnabled: true }, { hook: pageHook, showingOriginal: false, replaces: true })?.label, 'Custom page');

  // HookFailureBar (Phase 3 promotes "Edit" to primary face with "Edit with your agent" in caret)
  const fbOlder = hookFailureBarView(pageHook, { state: 'failed', version: 4, showingVersion: 3, error: 'Line 12: bad' });

  assert.equal(fbOlder.message, 'Your My Work page failed at version 4, so version 3 is showing.');
  assert.equal(fbOlder.options[0].label, 'Edit');
  assert.equal(fbOlder.options[1].label, 'Edit with your agent');
  assert.equal(fbOlder.options[2].label, 'Make version 3 current');

  const fbRuntime = hookFailureBarView(pageHook, { state: 'runtime-error', version: 4, runtimeError: 'TypeError' });

  assert.equal(fbRuntime.state, 'warn');
  assert.equal(fbRuntime.message, 'Your My Work page hit an error.');
  assert.equal(fbRuntime.options[2].label, 'Dismiss');

  // Update toast
  assert.equal(hookUpdateToastMessage({ kind: 'page', title: 'My Work', version: 6 }), 'My Work was updated to version 6.');
  assert.equal(hookUpdateToastMessage({ kind: 'nav', version: 4 }), 'Your bar and menu were updated to version 4.');
});

test('LH2.6: HooksPage non-admin gate, routing before catch-all, and zero forbidden terms in visible copy', () => {
  const pageSrc = fs.readFileSync(path.join(ROOT, 'pages', 'HooksPage.vue'), 'utf8');
  const routingSrc = fs.readFileSync(path.join(ROOT, 'routing', 'index.ts'), 'utf8');

  assert.match(pageSrc, /phone-actions="foot"/);
  assert.match(pageSrc, /Open your hooks workspace/);
  assert.doesNotMatch(pageSrc, /<style\b/i);

  // HooksPage mounted before :hookPath(.*)* catch-all
  const childrenBlock = routingSrc.slice(routingSrc.indexOf('children:'));
  const hooksIdx = childrenBlock.indexOf('hooksPageRoute,');
  const catchAllIdx = childrenBlock.indexOf('HOOK_CATCHALL_ROUTE,');

  assert.ok(hooksIdx > 0 && catchAllIdx > hooksIdx, '/hooks route must be mounted before :hookPath(.*)* catch-all');

  // Extract template block of HooksPage.vue and verify zero forbidden vocabulary words in visible copy.
  const tpl = pageSrc.slice(pageSrc.indexOf('<template>'));

  for (const forbidden of ['ConfigMap', 'UIPlugin', 'remount', 'sandbox']) {
    assert.doesNotMatch(tpl, new RegExp(`\\b${ forbidden }\\b`, 'i'), `HooksPage template must not show internal term "${ forbidden }"`);
  }
});

test('N=65 Blocker 2 & 3: UiSplitButton default slots, UiListRow #title/#meta, normalizeHooksList meta fallback, and HookPageHost versionBump reactivity', () => {
  const hooksPageSrc = fs.readFileSync(path.join(ROOT, 'pages', 'HooksPage.vue'), 'utf8');
  const failureBarSrc = fs.readFileSync(path.join(ROOT, 'components', 'HookFailureBar.vue'), 'utf8');
  const hooksMenuSrc = fs.readFileSync(path.join(ROOT, 'components', 'HooksMenu.vue'), 'utf8');
  const hostSrc = fs.readFileSync(path.join(ROOT, 'components', 'HookPageHost.vue'), 'utf8');
  const devShellSrc = fs.readFileSync(path.join(ROOT, 'pages', 'DevShell.vue'), 'utf8');
  const loaderSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'loader.ts'), 'utf8');

  // Every UiSplitButton in HooksPage / HookFailureBar / HooksMenu uses default slot text + @pick (never self-closing or @run).
  for (const [name, src] of [['HooksPage.vue', hooksPageSrc], ['HookFailureBar.vue', failureBarSrc], ['HooksMenu.vue', hooksMenuSrc]]) {
    assert.doesNotMatch(src, /<UiSplitButton[^>]*\/>/, `${ name } must not use self-closing <UiSplitButton />`);
    assert.doesNotMatch(src, /<UiSplitButton[^>]*@run=/, `${ name } must use @pick, not @run on UiSplitButton`);
  }

  assert.match(hooksPageSrc, /<UiSplitButton[\s\S]*?@pick="onPageAction"[\s\S]*?>\s*New hook\s*<\/UiSplitButton>/);
  assert.match(hooksPageSrc, /<UiSplitButton[\s\S]*?@pick="\(id\) => onRowAction\(hook, id\)"[\s\S]*?>\s*Edit\s*<\/UiSplitButton>/);
  assert.match(failureBarSrc, /<UiSplitButton[\s\S]*?@pick="onPick"[\s\S]*?>\s*\{\{ view\.faceLabel \|\| 'Edit' \}\}\s*<\/UiSplitButton>/);

  // UiListRow in HooksPage uses named #title, #meta, and #actions slots (no dropped default slot).
  const listRowBlock = hooksPageSrc.slice(hooksPageSrc.indexOf('<UiListRow'), hooksPageSrc.indexOf('</UiListRow>'));

  assert.match(listRowBlock, /<template\s+#title>/);
  assert.match(listRowBlock, /<template\s+#meta>/);
  assert.match(listRowBlock, /<template\s+#actions>/);

  // loader.ts normalizeHooksList handles both flat fields and nested item.meta fallback, and hydrates missing source via getMyHook.
  assert.match(loaderSrc, /item\.meta\s*&&\s*typeof item\.meta === 'object'/);
  assert.match(loaderSrc, /item\[key\] !== undefined \? item\[key\] : meta\[key\]/);
  assert.match(loaderSrc, /getMyHook\(hook\.id\)/);

  // HookPageHost.vue and DevShell.vue both read hooksState.versionBump so async hook loading mounts reactively.
  assert.match(hostSrc, /hooksState\.versionBump/);
  assert.match(devShellSrc, /pageOverride\(\)\s*\{\s*void this\.hooksState\.versionBump;/);
});
