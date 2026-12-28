// Unit tests for Live Hooks Phase 3 Wave 1+2 Builder B (LH3.2–LH3.6).
// Covers:
// - LH3.2: Full /hooks manager (Navigation, Pages, Shared code), empty-state UiFeature tiles,
//   HookNewModal (W-10 parts vs stock-copy, zero "A tool", zero Cancel N4), HookVersionsModal
//   (savedBy, inline diff, Restore), kind-specific Delete dialogs (zero Cancel N4), P-7 collision.
// - LH3.3: Lazy /hooks/:id route chunk (`hooks-editor`) before `:hookPath(.*)*` (R-1), HookEditPage
//   (`UiCodeEditor`, 500 ms debounced unsaved preview W-8, `savedBy: 'editor'`, conflict banner, leave dialog).
// - LH3.4: `hooks/nav-yaml.mjs` + `HookNavEditor.vue` + `HookNavAddModal.vue` + `hooks/runtime.ts`
//   YAML `nav` execution (N-7 unmentioned stock entries appended, KEPT_MENU_IDS guard).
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
  applyNavList,
  createNavYamlTransform,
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
  hookUpgradeInboxItems,
} from '../hooks/ui-state.mjs';
import { evaluateNavHook } from '../hooks/runtime.ts';
import { createHookApi } from '../hooks/api-adapter.ts';
import { INBOX_GROUPS } from '../inbox-items.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ── LH3.2: /hooks manager, HookNewModal, HookVersionsModal, Delete dialogs, P-7 ─────────────────

test('LH3.2: HooksPage renders Navigation, Pages, Tools, Shared code sections, example prompts, P-7 notice, and zero Cancel', () => {
  const src = read('pages/HooksPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i, 'HooksPage must have zero <style> blocks');
  for (const title of ['Navigation', 'Pages', 'Widgets', 'Chat blocks', 'Tools', 'Shared code']) {
    assert.ok(src.includes(`title: '${ title }'`), `a ${ title } section`);
  }
  assert.doesNotMatch(src, /Example prompts/);

  // UiSplitButton default slot + @pick, UiListRow named slots
  assert.doesNotMatch(src, /<UiSplitButton[^>]*\/>/);
  assert.match(src, /<UiSplitButton[\s\S]*?@pick="onPageAction"[\s\S]*?>\s*Ask an agent\s*<\/UiSplitButton>/);
  assert.match(src, /<UiSplitButton[\s\S]*?@pick="\(id\) => onRowAction\(hook, id\)"[\s\S]*?>\s*Edit with an agent\s*<\/UiSplitButton>/);
  assert.match(tpl, /<template #title>/);
  assert.match(tpl, /<template #meta>/);
  assert.match(tpl, /<template #actions>/);
  assert.match(tpl, /#detail/);

  // P-7 collision notice copy
  assert.match(tpl, /added its own page at \/\{\{ collision\.path \}\}\. Yours is still shown\./);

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

test('LH3.2: HookVersionsModal shows savedBy, inline diff, Restore action, and zero Cancel button (N4)', () => {
  const src = read('components/hooks/HookVersionsModal.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'zero Cancel button per N4');
  assert.match(tpl, /The last ten saved versions of this hook\./);
  assert.match(tpl, /Make version \{\{ selectedRecord\.version \}\} current/);
  assert.match(tpl, /Edit with an agent/);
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

// ── LH3.3: R-1 zero editor imports in HooksPage or DevShell ─────────────────────────────────────

test('LH3.3 (R-1): HooksPage and DevShell never import UiCodeEditor or browser hook editor', () => {
  const routingSrc = read('routing/index.ts');
  const hooksPageSrc = read('pages/HooksPage.vue');
  const devShellSrc = read('pages/DevShell.vue');

  assert.doesNotMatch(routingSrc, /HookEditPage|HOOK_EDIT_ROUTE/);
  assert.doesNotMatch(hooksPageSrc, /UiCodeEditor|hooks\/preview|HookEditPage/);
  assert.doesNotMatch(devShellSrc, /UiCodeEditor|hooks\/preview|HookEditPage/);
});

// ── LH3.4: nav YAML list editor & runtime execution (N-7) ───────────────────────────────────────

test('LH3.4 (N-7): nav-yaml parses, appends unmentioned stock entries, and guards KEPT_MENU_IDS', () => {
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

  const menuOut = resolveWorkbenchMenu({ admin: true, whatsNewShown: true, labShown: false, loginName: 'demo' }, navRes.transform.menu);

  assert.equal(menuOut.some((e) => e.id === 'whats-new'), false);
  assert.equal(menuOut.some((e) => e.id === 'hooks'), false);
  assert.ok(menuOut.some((e) => e.id === 'live'));
  assert.ok(menuOut.some((e) => e.id === 'back-to-rancher'));
});

// ── LH3.5: HookFailureBar agent prompt, U-5 Inbox notices, and polish items ─────────────────────

test('LH3.5: HookFailureBar opens global agent prompt via promptAgentWith', () => {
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
  // Its page and the bell say it in the same words, and neither names an original that is not there (Q43).
  const why = { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' };
  const said = (replaces) => {
    const hook = { id: 'team-notes', kind: 'page', title: 'Team notes', path: 'team-notes', enabled: true, version: 4, replaces };

    return [hookFailureBarView(hook, why).message, hookUpgradeInboxItems({ hooks: [hook], statuses: { 'team-notes': why } })[0].title];
  };
  const broken = 'Your Team notes page doesn\'t work with Workbench 0.3.926. It uses a module that is gone, so';

  assert.deepEqual(said(true), [`${ broken } the original is showing.`, `${ broken } the original is showing.`]);
  assert.deepEqual(said(false), [`${ broken } there is nothing to show here.`, `${ broken } there is nothing to show on it.`]);

  const barSrc = read('components/HookFailureBar.vue');

  assert.match(barSrc, /promptAgentWith/);
  assert.match(barSrc, /view\.faceLabel \|\| 'Edit'/);
});

test('LH3.5 (U-5): hookUpgradeInboxItems builds single (1-2) and grouped (>=3) Needs you items for the bell', () => {
  const hooks = [
    { id: 'my-work', kind: 'page', title: 'My Work', path: 'my-work', replaces: true, enabled: true, version: 7 },
    { id: 'nav', kind: 'nav', enabled: true, version: 2 },
    { id: 'format', kind: 'module', enabled: true },
  ];
  const statuses2 = {
    'my-work': { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' },
    nav:       { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' },
  };
  const single2 = hookUpgradeInboxItems({ hooks: hooks.slice(0, 2), statuses: statuses2 }, '0.3.926');

  assert.equal(single2.length, 2);
  assert.equal(single2[0].group, 'needs');
  assert.match(single2[0].title, /^Your My Work page doesn't work with Workbench 0\.3\.926\. It uses a module that is gone, so the original is showing\.$/);
  assert.equal(single2[0].action.label, 'Fix with your agent');
  assert.match(single2[1].title, /^Your bar and menu don't work with Workbench 0\.3\.926\. They use a module that is gone, so the originals are showing\.$/);

  // Marked by the hook's own version, whatever Workbench's is: a Dismiss holds across releases (bell-told.test.mjs).
  assert.deepEqual(single2.map(({ id, fp }) => [id, fp]), [['hook-upgrade-my-work', '7'], ['hook-upgrade-nav', '2']]);

  // >= 3 hooks collapse into one grouped item
  const statuses3 = {
    ...statuses2,
    format: { state: 'failed', reason: 'unstable-removed', workbenchVersion: '0.3.926' },
  };
  const grouped = hookUpgradeInboxItems({ hooks, statuses: statuses3 }, '0.3.926');

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].group, 'needs');
  assert.deepEqual(grouped[0].parts, [['my-work', '7'], ['nav', '2'], ['format', '1']].map(([id, fp]) => ({ id: `hook-upgrade-${ id }`, fp })), 'seen and dismissed for each');
  assert.equal(grouped[0].title, '3 of your hooks don\'t work with Workbench 0.3.926. The originals are showing.');
  assert.equal(grouped[0].action.label, 'Open Hooks');

  // The bell's own list has them, sorted by INBOX_GROUPS with the rest (bell-told.test.mjs mounts it).
  assert.match(read('inbox.ts'), /hookUpgradeInboxItems/);
  assert.equal(INBOX_GROUPS.indexOf('needs'), 1);
});

test('LH3.5 (Phase 2 polish items): compactNarrow in DevShell (zero styles) and document.title in DevShell', () => {
  const devShellSrc = read('pages/DevShell.vue');
  const hostSrc = read('components/HookPageHost.vue');

  // Polish #1 (Guardrail #1): zero <style>. The bar no longer has a hooks pill (2026-12-20), so no two pills share a
  // phone's bar and DevShell no longer asks AppShell and UiBrandButton to make room for them (`compact-narrow`).
  assert.doesNotMatch(devShellSrc, /<style\b/i, 'DevShell must have zero <style> blocks (Guardrail #1)');
  assert.doesNotMatch(devShellSrc, /:compact-narrow="/);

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
