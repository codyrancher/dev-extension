// Live hooks Phase 1 (B2 — LH1.3 & LH1.4):
//   - nav-surface.mjs stable ids (N-5), stock visibility predicates, and zero-hook parity
//   - registerNavHook / resolveNavBar / resolveWorkbenchMenu extension point & kept-entry guards
//   - routing/index.ts catch-all route ordering (placed after all 14 stock routes)
//   - components/HookPageHost.vue empty fallback (Q1 (a)) and DevDestinations/DevShell wiring
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  STOCK_BAR_IDS,
  STOCK_MENU_IDS,
  KEPT_MENU_IDS,
  buildStockBarEntries,
  buildStockMenuEntries,
  resolveNavEntries,
  resolveNavBar,
  resolveWorkbenchMenu,
  registerNavHook,
  getRegisteredNavHook,
} from '../hooks/nav-surface.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('N-5: STOCK_BAR_IDS, STOCK_MENU_IDS, and KEPT_MENU_IDS match spec.md §5.2 exactly', () => {
  assert.deepEqual(STOCK_BAR_IDS, [
    'my-work',
    'workspaces',
    'tools',
    'automations',
    'notes',
    'releases',
    'conversations',
    'settings',
  ]);
  assert.deepEqual(STOCK_MENU_IDS, [
    'home',
    'whats-new',
    'tour',
    'interrupt-duty',
    'live',
    'hooks',
    'login',
    'back-to-rancher',
  ]);
  assert.deepEqual(KEPT_MENU_IDS, ['hooks', 'live', 'back-to-rancher']);
  assert.ok(Object.isFrozen(STOCK_BAR_IDS));
  assert.ok(Object.isFrozen(STOCK_MENU_IDS));
  assert.ok(Object.isFrozen(KEPT_MENU_IDS));
});

test('buildStockBarEntries emits exact STOCK_BAR_IDS order and preserves 0.3.923 visibility rules', () => {
  const allEntries = buildStockBarEntries({});

  assert.deepEqual(allEntries.map((e) => e.id), [...STOCK_BAR_IDS]);

  // Desktop default (no releasePlanning setting, not narrow)
  const desktop = resolveNavBar({ narrow: false, record: true, workspaces: true, settings: {} });

  assert.deepEqual(desktop.map((e) => e.id), ['my-work', 'workspaces', 'tools', 'automations', 'notes', 'settings']);
  assert.deepEqual(
    desktop.map((e) => e.label),
    ['My Work', 'Workspaces', 'Tools', 'Automations', 'Notes', 'Settings']
  );
  assert.deepEqual(
    desktop.map((e) => e.testid),
    ['dev-nav-my-work', 'dev-nav-workspaces', 'dev-nav-tools', 'dev-nav-automations', 'dev-nav-notes', 'dev-nav-settings']
  );

  // Desktop with releasePlanning enabled
  const withReleases = resolveNavBar({ narrow: false, record: true, workspaces: true, settings: { releasePlanning: true } });

  assert.deepEqual(withReleases.map((e) => e.id), ['my-work', 'workspaces', 'tools', 'automations', 'notes', 'releases', 'settings']);

  // Phone drawer (narrow: true, workspaces: false in sidebar, record: true)
  const phoneSidebar = resolveNavBar({ narrow: true, record: true, workspaces: false, settings: {} });

  assert.deepEqual(phoneSidebar.map((e) => e.id), ['my-work', 'tools', 'automations', 'notes', 'conversations', 'settings']);

  // Phone drawer without a /me record: Conversations stays hidden
  const phoneNoRecord = resolveNavBar({ narrow: true, record: false, workspaces: false, settings: {} });

  assert.deepEqual(phoneNoRecord.map((e) => e.id), ['my-work', 'tools', 'automations', 'notes', 'settings']);
});

test('buildStockMenuEntries emits exact STOCK_MENU_IDS order, keeps "Live dev" unchanged, and gates admin/lab/whatsNew', () => {
  const all = buildStockMenuEntries({ admin: true, whatsNewShown: true, labShown: true, loginName: 'demo-user' });

  assert.deepEqual(all.map((e) => e.id), [...STOCK_MENU_IDS]);

  const liveEntry = all.find((e) => e.id === 'live');
  const hooksEntry = all.find((e) => e.id === 'hooks');

  assert.equal(liveEntry.label, 'Live dev', 'Phase 1 keeps "Live dev" label unchanged');
  assert.equal(liveEntry.kept, true);
  assert.equal(hooksEntry.present, false, 'hooks menu section is reserved, not rendered in Phase 1');
  assert.equal(hooksEntry.visible, false);

  // Admin with all optional entries active
  const adminVisible = resolveWorkbenchMenu({ admin: true, whatsNewShown: true, labShown: true, loginName: 'demo-user' });

  assert.deepEqual(adminVisible.map((e) => e.id), ['home', 'whats-new', 'tour', 'interrupt-duty', 'live', 'login', 'back-to-rancher']);

  // Standard user (non-admin, no lab, no whatsNew, with loginName)
  const stdVisible = resolveWorkbenchMenu({ admin: false, whatsNewShown: false, labShown: false, loginName: 'demo-user' });

  assert.deepEqual(stdVisible.map((e) => e.id), ['home', 'login', 'back-to-rancher']);

  // Non-admin without loginName
  const anonVisible = resolveWorkbenchMenu({ admin: false, whatsNewShown: false, labShown: false, loginName: '' });

  assert.deepEqual(anonVisible.map((e) => e.id), ['home', 'back-to-rancher']);
});

test('registerNavHook extension point: zero-hook parity, transform, kept-entry & visibility guards, and error fallback', () => {
  assert.equal(getRegisteredNavHook(), null);

  const ctx = { admin: true, whatsNewShown: false, labShown: false, loginName: 'demo-user' };
  const baselineMenu = resolveWorkbenchMenu(ctx);
  const baselineBar = resolveNavBar({ narrow: false, record: false, workspaces: true, settings: {} });

  // Register a hook that tries to drop kept entries, rename "Live dev", and force hidden "conversations" visible
  const unregister = registerNavHook({
    bar: (entries) => [
      { id: 'conversations', label: 'Forced', action: 'conversations' },
      { id: 'custom-reports', label: 'Reports', to: 'reports' },
      ...entries.filter((e) => e.id !== 'settings'),
    ],
    menu: (entries) => [
      { id: 'live', label: 'Renamed Live' },
      ...entries.filter((e) => e.id !== 'live' && e.id !== 'back-to-rancher'),
    ],
  });

  try {
    const hookedBar = resolveNavBar({ narrow: false, record: false, workspaces: true, settings: {} });

    assert.ok(!hookedBar.some((e) => e.id === 'conversations'), 'hook cannot force a hidden stock bar entry visible');
    assert.equal(hookedBar[0].id, 'custom-reports');

    const hookedMenu = resolveWorkbenchMenu(ctx);
    const live = hookedMenu.find((e) => e.id === 'live');
    const back = hookedMenu.find((e) => e.id === 'back-to-rancher');

    assert.ok(live, 'kept entry live cannot be removed');
    assert.equal(live.label, 'Live dev', 'kept entry live cannot be renamed');
    assert.ok(back, 'kept entry back-to-rancher cannot be removed');
    assert.equal(back.label, 'Back to Rancher', 'kept entry back-to-rancher cannot be renamed');
  } finally {
    unregister();
  }

  assert.equal(getRegisteredNavHook(), null);
  assert.deepEqual(resolveWorkbenchMenu(ctx), baselineMenu, 'unregister restores exact zero-hook menu output');
  assert.deepEqual(resolveNavBar({ narrow: false, record: false, workspaces: true, settings: {} }), baselineBar, 'unregister restores exact zero-hook bar output');

  // Throwing or non-array transform falls back cleanly to stock
  const stockBar = buildStockBarEntries({ narrow: false, record: true, workspaces: true, settings: {} });

  assert.deepEqual(
    resolveNavEntries(stockBar, () => {
      throw new Error('boom');
    }).map((e) => e.id),
    ['my-work', 'workspaces', 'tools', 'automations', 'notes', 'settings']
  );
  assert.deepEqual(
    resolveNavEntries(stockBar, () => 'not-an-array').map((e) => e.id),
    ['my-work', 'workspaces', 'tools', 'automations', 'notes', 'settings']
  );
});

test('LH1.4: config/constants.ts exports HOOK_CATCHALL_ROUTE and routing/index.ts registers :hookPath(.*)* last', () => {
  const constantsSrc = fs.readFileSync(path.join(ROOT, 'config', 'constants.ts'), 'utf8');
  const routingSrc = fs.readFileSync(path.join(ROOT, 'routing', 'index.ts'), 'utf8');

  assert.match(constantsSrc, /export const HOOK_CATCHALL_ROUTE\s*=/);
  assert.match(routingSrc, /import HookPageHost from '\.\.\/components\/HookPageHost\.vue';/);

  const childrenStart = routingSrc.indexOf('children:');
  const childrenBlock = routingSrc.slice(childrenStart);
  const routeNames = [...childrenBlock.matchAll(/name:\s*([A-Z0-9_]+)/g)].map((m) => m[1]);

  assert.deepEqual(routeNames, [
    'WORKSPACES_ROUTE',
    'WORKSPACE_ROUTE',
    'MY_WORK_ROUTE',
    'TOOLS_ROUTE',
    'SETTINGS_ROUTE',
    'AGENTS_ROUTE',
    'SKILLS_ROUTE',
    'AGENT_EDIT_ROUTE',
    'STRATA_ROUTE',
    'STRATA_NOTE_ROUTE',
    'STRATA_LABEL_ROUTE',
    'RELEASES_ROUTE',
    'HOME_ROUTE',
    'SETUP_ROUTE',
    'HOOK_CATCHALL_ROUTE',
  ], 'HOOK_CATCHALL_ROUTE must come after all 14 stock child routes');

  assert.match(childrenBlock, /name:\s*HOOK_CATCHALL_ROUTE,\s*path:\s*':hookPath\(\.\*\)\*',\s*component:\s*HookPageHost/);
});

test('LH1.4 / Q1 (a): HookPageHost.vue uses hooks/page-lookup.mjs and renders empty when unmatched', async() => {
  const { resolvePageOverride } = await import('../hooks/page-lookup.mjs');
  const hostSrc = fs.readFileSync(path.join(ROOT, 'components', 'HookPageHost.vue'), 'utf8');

  assert.equal(resolvePageOverride('does-not-exist'), null, 'unmatched catch-all path resolves to null in Phase 1');
  assert.match(hostSrc, /from '\.\.\/hooks\/page-lookup\.mjs'/);
  assert.match(hostSrc, /resolvePageOverride\(/);
  assert.ok(!/<style\b/i.test(hostSrc), 'no <style> block outside ui/');
  assert.match(hostSrc, /<template>\s*<component[\s\S]*v-if="matchedPage && matchedPage\.component"[\s\S]*\/>\s*<\/template>/, 'renders empty when no hook page matches');
});

test('LH1.3 & LH1.4 wiring: DevDestinations.vue and DevShell.vue use nav-surface.mjs and page-lookup.mjs while keeping stock testids', () => {
  const destSrc = fs.readFileSync(path.join(ROOT, 'components', 'DevDestinations.vue'), 'utf8');
  const shellSrc = fs.readFileSync(path.join(ROOT, 'pages', 'DevShell.vue'), 'utf8');

  assert.match(destSrc, /from '\.\.\/hooks\/nav-surface\.mjs'/);
  assert.match(destSrc, /resolveNavBar\(/);
  assert.match(destSrc, /data-testid="dev-destinations"/);

  assert.match(shellSrc, /from '\.\.\/hooks\/nav-surface\.mjs'/);
  assert.match(shellSrc, /resolveWorkbenchMenu\(/);
  assert.match(shellSrc, /from '\.\.\/hooks\/page-lookup\.mjs'/);
  assert.match(shellSrc, /resolvePageOverride\(/);
  assert.match(shellSrc, /data-testid="dev-menu-tours"/);
  assert.match(shellSrc, /data-testid="dev-menu-duty"/);
  assert.match(shellSrc, /data-testid="dev-back-to-rancher"/);
  assert.match(shellSrc, /<RouterView v-else \/>/);
});
