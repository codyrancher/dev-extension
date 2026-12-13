// Unit tests for Live Hooks Phase 3 Wave 1+2 Builder B (LH3.2–LH3.6).
// Covers:
// - LH3.2: Full /hooks manager (Navigation, Pages, Shared code), empty-state UiFeature tiles,
//   HookNewModal (W-10 parts vs stock-copy, zero "A tool", zero Cancel N4), HookVersionsModal
//   (savedBy, inline diff, Restore), kind-specific Delete dialogs (zero Cancel N4), P-7 collision.
// - LH3.3: Lazy /hooks/:id route chunk (`hooks-editor`) before `:hookPath(.*)*` (R-1), HookEditPage
//   (`UiCodeEditor`, 500 ms debounced unsaved preview W-8, `savedBy: 'editor'`, conflict banner, leave dialog).
// - LH3.4: `hooks/nav-yaml.mjs` + `HookNavEditor.vue` + `HookNavAddModal.vue` + `hooks/runtime.ts`
//   YAML `nav` execution (N-7 unmentioned stock entries appended, KEPT_MENU_IDS guard, code-to-list).
// - LH3.5: "Edit" primary face on HookFailureBar & HooksMenu (H2/H4 -> /hooks/:id), U-5 Inbox notices
//   (single + grouped >= 3, INBOX_GROUPS order), and all 3 Phase 2 polish items (`compactNarrow`,
//   `icon-tone="error"`, `document.title` P-10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  isNavYaml,
  parseNavYaml,
  serializeNavYaml,
  applyNavList,
  createNavYamlTransform,
  buildNavListFromRendered,
} from '../hooks/nav-yaml.mjs';
import {
  KEPT_MENU_IDS,
  buildStockBarEntries,
  buildStockMenuEntries,
  resolveNavBar,
  resolveWorkbenchMenu,
} from '../hooks/nav-surface.mjs';
import { detectStockCollision } from '../hooks/page-lookup.mjs';
import {
  hookFailureBarView,
  formatHookSavedBy,
  hookDeleteCopy,
  hookVersionDiffText,
  hookStarterTemplate,
  hookUpgradeInboxItems,
} from '../hooks/ui-state.mjs';
import { evaluateNavHook } from '../hooks/runtime.ts';
import { createHookApi } from '../hooks/api-adapter.ts';
import { INBOX_GROUPS } from '../inbox-items.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── LH3.2: /hooks manager, HookNewModal, HookVersionsModal, Delete dialogs, P-7 ─────────────────

test('LH3.2: HooksPage renders Navigation, Pages, Shared code sections, empty tiles, P-7 notice, and zero Phase 5 tool copy', () => {
  const src = read('pages/HooksPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i, 'HooksPage must have zero <style> blocks');
  assert.match(tpl, /title="Navigation"/);
  assert.match(tpl, /title="Pages"/);
  assert.match(tpl, /title="Shared code"/);
  assert.doesNotMatch(tpl, /or add a tool/i, 'Phase 5 "or add a tool" copy must be omitted');
  assert.doesNotMatch(tpl, /title="Tools"/, 'Phase 5 Tools section must be omitted');

  // Empty state with 3 interactive UiFeature tiles (no Tools tile)
  assert.match(tpl, /title="No hooks yet"/);
  assert.match(tpl, /title="Your own My Work"/);
  assert.match(tpl, /title="A page of your own"/);
  assert.match(tpl, /title="Your bar and menu"/);

  // UiSplitButton default slot + @pick, UiListRow named slots
  assert.doesNotMatch(src, /<UiSplitButton[^>]*\/>/);
  assert.match(src, /<UiSplitButton[\s\S]*?@pick="onPageAction"[\s\S]*?>\s*New hook\s*<\/UiSplitButton>/);
  assert.match(src, /<UiSplitButton[\s\S]*?@pick="\(id\) => onRowAction\(hook, id\)"[\s\S]*?>\s*Edit\s*<\/UiSplitButton>/);
  assert.match(tpl, /<template #title>/);
  assert.match(tpl, /<template #meta>/);
  assert.match(tpl, /<template #actions>/);
  assert.match(tpl, /#detail/);

  // P-7 collision notice copy
  assert.match(tpl, /added its own page at \/\{\{ rowCollision\(hook\)\.path \}\}\. Yours is still shown\./);

  // Zero Cancel button (N4)
  assert.doesNotMatch(tpl, />\s*Cancel\s*</);
});

test('LH3.2: detectStockCollision (P-7) flags originally-new page hooks that now match a stock route', () => {
  const stock = ['my-work', 'workspaces', 'workspaces/:workspace', 'reports'];

  assert.deepEqual(
    detectStockCollision({ id: 'reports', kind: 'page', path: 'reports', originallyNew: true }, stock),
    { path: 'reports' },
  );
  assert.equal(
    detectStockCollision({ id: 'reports', kind: 'page', path: 'reports', originallyNew: false }, stock),
    null,
    'intentional stock replacement does not trigger P-7 collision',
  );
  assert.equal(
    detectStockCollision({ id: 'custom', kind: 'page', path: 'custom-dash', originallyNew: true }, stock),
    null,
  );
  assert.equal(
    detectStockCollision({ id: 'nav', kind: 'nav', originallyNew: true }, stock),
    null,
  );
});

test('LH3.2: HookNewModal omits Phase 5 "A tool", has zero Cancel button (N4), and W-10 templates distinguish parts vs unstable stock copy', () => {
  const src = read('components/hooks/HookNewModal.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.doesNotMatch(tpl, /A tool|or add a tool/i, 'Phase 5 tool option omitted');
  assert.doesNotMatch(src, /value:\s*'tool'/, 'Phase 5 tool radio value omitted');
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'zero Cancel button per N4');
  assert.match(src, /Hooks and Setup are always Workbench\\'s own, so they cannot be replaced\./);
  assert.match(src, /A new page from Workbench\\'s parts \(keeps working across releases\)/);
  assert.match(src, /Open in the editor/);
  assert.match(src, /Ask your agent/);
  assert.match(tpl, /label="Add it to the bar as"/);

  // W-10 starter templates
  const partsTpl = hookStarterTemplate({ kind: 'page', id: 'my-work', title: 'My Work', path: 'my-work', replaces: true, startFrom: 'parts' });

  assert.match(partsTpl, /@workbench\/hooks/);
  assert.doesNotMatch(partsTpl, /@workbench\/hooks\/unstable\//, 'parts template is NOT unstable');

  const copyTpl = hookStarterTemplate({ kind: 'page', id: 'my-work', title: 'My Work', path: 'my-work', replaces: true, startFrom: 'stock-copy' });

  assert.match(copyTpl, /@workbench\/hooks\/unstable\//, 'stock-copy template is marked unstable');
});

test('LH3.2: HookVersionsModal shows savedBy, inline diff, Restore action, and zero Cancel button (N4)', () => {
  const src = read('components/hooks/HookVersionsModal.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'zero Cancel button per N4');
  assert.match(tpl, /The last ten saved versions of this hook\./);
  assert.match(tpl, /Make version \{\{ selectedRecord\.version \}\} current/);
  assert.match(src, /Open version \$\{ n \} in the editor/);
  assert.match(src, /restoreSingleHookVersion/);

  assert.equal(formatHookSavedBy('editor'), 'You');
  assert.equal(formatHookSavedBy('cli'), 'You');
  assert.equal(formatHookSavedBy('restore'), 'You');
  assert.equal(formatHookSavedBy('agent'), 'Your agent');

  const diff = hookVersionDiffText('line 1\nline 2', 'line 1\nline 2 updated');

  assert.match(diff, /- line 2/);
  assert.match(diff, /\+ line 2 updated/);
  assert.equal(hookVersionDiffText('same', 'same'), 'No differences from the current version.');
});

test('LH3.2: hookDeleteCopy produces exact kind-specific confirmation copy', () => {
  const rep = hookDeleteCopy({ id: 'my-work', kind: 'page', title: 'My Work', path: 'my-work', replaces: true });

  assert.equal(rep.title, 'Delete your My Work page?');
  assert.match(rep.message, /Workbench's original My Work shows in all your tabs/);
  assert.equal(rep.confirmLabel, 'Delete');

  const addedInBar = hookDeleteCopy({ id: 'reports', kind: 'page', title: 'Reports', path: 'reports', replaces: false }, { inBar: true });

  assert.match(addedInBar.message, /its entry in your bar\. \/reports shows nothing/);

  const nav = hookDeleteCopy({ id: 'nav', kind: 'nav' });

  assert.equal(nav.title, 'Delete your bar and menu changes?');

  const modInUse = hookDeleteCopy({ id: 'format', kind: 'module' }, { dependents: ['Reports', 'My Work'] });

  assert.equal(modInUse.title, 'Delete format?');
  assert.equal(modInUse.message, 'Reports, My Work use it, and fail until you change them.');
  assert.equal(modInUse.confirmLabel, 'Delete anyway');
});

// ── LH3.3: Lazy /hooks/:id route chunk & HookEditPage ───────────────────────────────────────────

test('LH3.3 (R-1): /hooks/:id is lazily chunked as hooks-editor before :hookPath(.*)* catch-all', () => {
  const routingSrc = read('routing/index.ts');
  const hooksPageSrc = read('pages/HooksPage.vue');
  const devShellSrc = read('pages/DevShell.vue');

  assert.match(
    routingSrc,
    /import\(\s*\/\* webpackChunkName: "hooks-editor" \*\/\s*'\.\.\/pages\/HookEditPage\.vue'\s*\)/,
    'HookEditPage must be dynamically imported in hooks-editor chunk',
  );
  const childrenBlock = routingSrc.slice(routingSrc.indexOf('children:'));
  const editIdx = childrenBlock.indexOf('hookEditRoute,');
  const catchAllIdx = childrenBlock.indexOf('HOOK_CATCHALL_ROUTE,');

  assert.ok(editIdx > 0 && catchAllIdx > editIdx, '/hooks/:id must be registered before :hookPath(.*)*');

  // R-1: zero static import of UiCodeEditor or hooks/preview in HooksPage or DevShell
  assert.doesNotMatch(hooksPageSrc, /UiCodeEditor|hooks\/preview/);
  assert.doesNotMatch(devShellSrc, /UiCodeEditor|hooks\/preview/);
});

test('LH3.3 (W-8): HookEditPage uses UiCodeEditor, 500 ms debounced preview, savedBy editor, and zero Cancel buttons', () => {
  const src = read('pages/HookEditPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'zero Cancel button per N4');
  assert.match(src, /const PREVIEW_DEBOUNCE_MS = 500;/);
  assert.match(src, /compileHookPreview\(/);
  assert.match(src, /savedBy:\s*'editor'/);
  assert.match(tpl, /<UiCodeEditor/);
  assert.match(tpl, /<HookNavEditor/);
  assert.match(src, /Not saved\. Presses here are real\./);
  assert.match(tpl, /Leave without saving\?/);
  assert.match(tpl, /Your agent saved version/);
  assert.match(tpl, /Hooks are not on for you yet\./);

  // preview.ts must never import putMyHook or mutate active registries
  const previewSrc = read('hooks/preview.ts');

  assert.doesNotMatch(previewSrc, /\b(?:putMyHook|registerHookPage|registerNavHook|reportMyHookStatus)\s*\(/);
});

// ── LH3.4: nav YAML list editor & runtime execution (N-7) ───────────────────────────────────────

test('LH3.4 (N-7): nav-yaml parses, serializes, appends unmentioned stock entries, and guards KEPT_MENU_IDS', () => {
  const yaml = [
    'kind: nav',
    'apiVersion: 1',
    'bar:',
    '  - id: settings',
    '  - id: notes',
    '    label: Notebook',
    '  - id: releases',
    '    hidden: true',
    '  - id: reports',
    '    label: Reports',
    '    to: reports',
    'menu:',
    '  - id: whats-new',
    '    hidden: true',
    '',
  ].join('\n');

  assert.equal(isNavYaml(yaml), true);
  assert.equal(isNavYaml('export function bar(e) { return e; }'), false);

  const parsed = parseNavYaml(yaml);

  assert.equal(parsed.ok, true);
  assert.equal(parsed.bar.length, 4);
  assert.equal(parsed.menu.length, 1);

  // Round-trip serialization
  const roundTripped = parseNavYaml(serializeNavYaml({ apiVersion: 1, bar: parsed.bar, menu: parsed.menu }));

  assert.equal(roundTripped.ok, true);
  assert.equal(roundTripped.bar[1].label, 'Notebook');
  assert.equal(roundTripped.bar[3].to, 'reports');

  // N-7: applyNavList puts listed entries first, hides releases, adds reports, and appends unmentioned stock entries (e.g. a future stock entry)
  const stockBar = [
    ...buildStockBarEntries({ narrow: false, record: true, workspaces: true, settings: { releasePlanning: '1' } }),
    { id: 'future-page', label: 'Future', visible: true, kind: 'route' },
  ];
  const transform = createNavYamlTransform(yaml);
  const renderedBar = applyNavList(stockBar, parsed.bar);

  assert.equal(renderedBar[0].id, 'settings');
  assert.equal(renderedBar[1].id, 'notes');
  assert.equal(renderedBar[1].label, 'Notebook');
  assert.equal(renderedBar.some((e) => e.id === 'releases'), false, 'hidden stock entry omitted');
  assert.equal(renderedBar[2].id, 'reports');
  assert.equal(renderedBar[renderedBar.length - 1].id, 'future-page', 'N-7 unmentioned future stock entry appended');

  // KEPT_MENU_IDS cannot be hidden
  for (const keptId of KEPT_MENU_IDS) {
    const bad = parseNavYaml(`menu:\n  - id: ${ keptId }\n    hidden: true\n`);

    assert.equal(bad.ok, false, `hiding kept entry ${ keptId } must fail`);
  }

  // Runtime execution of YAML nav hook via evaluateNavHook
  const api = createHookApi({ settings: {} });
  const navRes = evaluateNavHook({ id: 'nav', kind: 'nav', apiVersion: 1, source: yaml }, { vue: {}, api });

  assert.equal(navRes.unstable, false);
  const barOut = resolveNavBar({ narrow: false, record: true, workspaces: true, settings: {} }, navRes.transform.bar);

  assert.equal(barOut[0].id, 'settings');
  assert.ok(barOut.some((e) => e.id === 'reports' && e.to === 'reports'));

  const menuOut = resolveWorkbenchMenu({ admin: true, hooksShown: true, whatsNewShown: true, labShown: false, loginName: 'demo' }, navRes.transform.menu);

  assert.equal(menuOut.some((e) => e.id === 'whats-new'), false);
  assert.ok(menuOut.some((e) => e.id === 'hooks'));
  assert.ok(menuOut.some((e) => e.id === 'live'));
  assert.ok(menuOut.some((e) => e.id === 'back-to-rancher'));

  // Code-to-list conversion
  const stockMenu = buildStockMenuEntries({ admin: true, hooksShown: true, whatsNewShown: true, labShown: false, loginName: 'demo' });
  const model = buildNavListFromRendered(stockBar, renderedBar, stockMenu, menuOut);

  assert.ok(model.bar.some((e) => e.id === 'releases' && e.hidden === true));
  assert.ok(model.bar.some((e) => e.id === 'reports' && e.to === 'reports'));
  assert.ok(model.menu.some((e) => e.id === 'whats-new' && e.hidden === true));
  assert.equal(model.menu.some((e) => KEPT_MENU_IDS.includes(e.id) && e.hidden), false);

  // Check HookNavEditor & HookNavAddModal UI hygiene & zero Cancel
  const navEdSrc = read('components/hooks/HookNavEditor.vue');
  const navAddSrc = read('components/hooks/HookNavAddModal.vue');

  assert.doesNotMatch(navEdSrc, /<style\b/i);
  assert.doesNotMatch(navAddSrc, /<style\b/i);
  assert.doesNotMatch(navEdSrc.slice(navEdSrc.indexOf('<template>')), />\s*Cancel\s*</);
  assert.doesNotMatch(navAddSrc.slice(navAddSrc.indexOf('<template>')), />\s*Cancel\s*</);
  assert.match(navEdSrc, /reorderable/);
  assert.match(navEdSrc, /Edit as a list instead/);
  assert.match(navEdSrc, /Always in the menu, so you can always get back/);
});

// ── LH3.5: "Edit" primary face, U-5 Inbox notices, and 3 Phase 2 polish items ───────────────────

test('LH3.5: HookFailureBar primary face is "Edit" (with "Fix with your agent" for U-5) and HooksMenu routes H2/H4 to /hooks/:id', () => {
  const pageHook = { id: 'my-work', kind: 'page', title: 'My Work', path: 'my-work', version: 4, enabled: true, replaces: true };

  // Normal failure -> primary face "Edit", caret includes "Edit with your agent"
  const normal = hookFailureBarView(pageHook, { state: 'failed', version: 4, showingVersion: 3, error: 'Line 12: bad' });

  assert.equal(normal.faceId, 'edit');
  assert.equal(normal.faceLabel, 'Edit');
  assert.equal(normal.options[0].id, 'edit');
  assert.equal(normal.options[1].id, 'edit-agent');

  // U-5 upgrade-broken -> primary face stays "Fix with your agent", caret includes "Edit"
  const u5 = hookFailureBarView(pageHook, { state: 'failed', version: 4, reason: 'unstable-removed', workbenchVersion: '0.3.926', error: 'missing' });

  assert.equal(u5.faceId, 'edit-agent');
  assert.equal(u5.faceLabel, 'Fix with your agent');
  assert.equal(u5.options[0].label, 'Fix with your agent');
  assert.equal(u5.options[1].label, 'Edit');

  const barSrc = read('components/HookFailureBar.vue');
  const menuSrc = read('components/HooksMenu.vue');

  assert.match(barSrc, /HOOK_EDIT_ROUTE/);
  assert.match(barSrc, /view\.faceLabel \|\| 'Edit'/);
  assert.match(menuSrc, /HOOK_EDIT_ROUTE/);
  assert.doesNotMatch(menuSrc, /openHooksWorkspaceFor/);
});

test('LH3.5 (U-5): hookUpgradeInboxItems builds single (1-2) and grouped (>=3) Needs you items wired in InboxPanel', () => {
  const hooks = [
    { id: 'my-work', kind: 'page', title: 'My Work', path: 'my-work', enabled: true },
    { id: 'nav', kind: 'nav', enabled: true },
    { id: 'format', kind: 'module', enabled: true },
  ];
  const statuses2 = {
    'my-work': { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' },
    nav:       { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' },
  };
  const single2 = hookUpgradeInboxItems({ hooks: hooks.slice(0, 2), statuses: statuses2 }, '0.3.926');

  assert.equal(single2.length, 2);
  assert.equal(single2[0].group, 'needs');
  assert.match(single2[0].title, /^Your My Work page stopped working with Workbench 0\.3\.926\./);
  assert.equal(single2[0].action.label, 'Fix with your agent');
  assert.match(single2[1].title, /^Your bar and menu stopped working with Workbench 0\.3\.926\./);

  // Dismissing one filters it out
  const afterDismiss = hookUpgradeInboxItems({ hooks: hooks.slice(0, 2), statuses: statuses2 }, '0.3.926', new Set(['my-work@0.3.926']));

  assert.equal(afterDismiss.length, 1);
  assert.equal(afterDismiss[0].hookId, 'nav');

  // >= 3 hooks collapse into one grouped item
  const statuses3 = {
    ...statuses2,
    format: { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' },
  };
  const grouped = hookUpgradeInboxItems({ hooks, statuses: statuses3 }, '0.3.926');

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].group, 'needs');
  assert.equal(grouped[0].grouped, true);
  assert.equal(grouped[0].title, '3 of your hooks stopped working with Workbench 0.3.926. The originals are showing.');
  assert.equal(grouped[0].action.label, 'Open Hooks');

  // Verify InboxPanel.vue wires hookUpgradeItems and preserves INBOX_GROUPS sort
  const panelSrc = read('components/InboxPanel.vue');

  assert.match(panelSrc, /hookUpgradeInboxItems/);
  assert.match(panelSrc, /INBOX_GROUPS\.indexOf\(a\.group\) - INBOX_GROUPS\.indexOf\(b\.group\)/);
  assert.equal(INBOX_GROUPS.indexOf('needs'), 1);
});

test('LH3.5 (3 Phase 2 polish items): compactNarrow in DevShell (zero styles), icon-tone="error" in HooksMenu, document.title in DevShell', () => {
  const devShellSrc = read('pages/DevShell.vue');
  const hooksMenuSrc = read('components/HooksMenu.vue');
  const hostSrc = read('components/HookPageHost.vue');

  // Polish #1 (Guardrail #1): DevShell passes :compact-narrow to AppShell and UiBrandButton, zero <style>
  assert.doesNotMatch(devShellSrc, /<style\b/i, 'DevShell must have zero <style> blocks (Guardrail #1)');
  assert.match(devShellSrc, /<AppShell[\s\S]*?:compact-narrow="/);
  assert.match(devShellSrc, /<UiBrandButton[\s\S]*?:compact-narrow="/);

  // Polish #2: H4 failing UiMenuItem passes icon-tone="error"
  assert.match(hooksMenuSrc, /v-for="row in view\.failing"[\s\S]*?icon-tone="error"/);

  // Polish #3 (P-10): DevShell owns document.title (`${title} · Workbench`), guards unmounted ticks,
  // never snapshots another hook title as previousTitle, and restores only if still applied;
  // HookPageHost does not reset document.title on unmount.
  assert.match(devShellSrc, /activePageHookTitle\(\)/);
  assert.match(devShellSrc, /\$\{ title \} · Workbench/);
  assert.match(devShellSrc, /syncHookDocumentTitle\(/);
  assert.match(devShellSrc, /!this\.unmounted && this\.activePageHookTitle === nextTitle/);
  assert.match(devShellSrc, /!current\.endsWith\(' · Workbench'\)/);
  assert.match(devShellSrc, /applied && document\.title === applied/);
  assert.doesNotMatch(hostSrc, /document\.title\s*=/);
});
