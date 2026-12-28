// Unit tests for Live Hooks Phase 4 Builder B (LH4.2–LH4.6).
// Covers:
// - LH4.2: Standard-user HooksMenu, DevShell, startHooksLoader, /hooks & /hooks/:id access;
//   live `/settings` hub reaction (S-11); `"Live extension"` label (E-3) while keeping `live` admin-only.
// - LH4.3: Settings → Hooks (`HooksSettingsSection.vue`, design.md §8.1, zero Phase 5 tool controls,
//   off-confirmation UiDialog with zero Cancel button N4, loading/error/singular-plural);
//   Settings → People (`PersonSheet.vue` Hooks disclosure, S-6 zero source/error, required-reason
//   dialogs N4, footerFace fallback promotion, loading/error/singular-plural).
// - LH4.4: User-facing admin-off states (`HookFailureBar` proportional quote, `HooksPage` / `HookEditPage`
//   D10 edit-allowed & turn-on-omitted, `HooksMenu` H7 admin vs non-admin & H8, `InboxPanel` / `InboxBell`
//   "For your information" notices).
// - LH4.5: Three Phase 3 designer polish items (`HookEditPage` eyebrow + UiFacts strip, `UiCode` block
//   single full-width border, `HookNavAddModal` full-width Add button on phone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildStockMenuEntries, resolveWorkbenchMenu } from '../hooks/nav-surface.mjs';
import {
  hooksMenuView,
  hooksSwitchView,
  hookFailureBarView,
  hookAdminInboxItems,
} from '../hooks/ui-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

// ── LH4.2: Standard-user enablement, live /settings reaction, "Live extension" ──────────────────

test('LH4.2: buildStockMenuEntries removes Hooks from Workbench dropdown and keeps Live admin-only (E-3)', () => {
  const stdMenu = resolveWorkbenchMenu({ admin: false, loginName: 'mu-b' });
  const adminMenu = resolveWorkbenchMenu({ admin: true, loginName: 'mu-a' });

  assert.equal(stdMenu.some((e) => e.id === 'hooks'), false, 'Hooks is removed from Workbench menu');
  assert.ok(!stdMenu.some((e) => e.id === 'live'), 'standard user never sees Live (E-3)');
  assert.equal(adminMenu.some((e) => e.id === 'hooks'), false, 'Hooks is removed from Workbench menu for admins too');
  assert.ok(adminMenu.some((e) => e.id === 'live' && e.label === 'Live'), 'admin sees Live toggle label');

  const raw = buildStockMenuEntries({ admin: true });
  const live = raw.find((e) => e.id === 'live');

  assert.equal(live.label, 'Live');
  assert.equal(live.kept, true);
});

test('LH4.2: DevShell, startHooksLoader, HooksPage, and Settings Hooks link are open to standard users', () => {
  const devShellSrc = read('pages/DevShell.vue');
  const loaderSrc = read('hooks/loader.ts');
  const hooksPageSrc = read('pages/HooksPage.vue');
  const toolsSrc = read('pages/Tools.vue');

  assert.doesNotMatch(devShellSrc, /<HooksMenu\b|import HooksMenu/, 'DevShell no longer mounts HooksMenu in Workbench dropdown');
  assert.match(devShellSrc, /<HooksSwitchRow\n\s+v-if="hooksRow"/, 'the menu\'s Hooks switch is shown for standard users');
  assert.doesNotMatch(loaderSrc, /if \(!opts\.admin\)/, 'startHooksLoader runs for standard users');
  assert.match(loaderSrc, /watchApi\('\/settings'/, 'startHooksLoader watches /settings for live cluster toggle (S-11)');

  assert.doesNotMatch(hooksPageSrc, /Hooks are not on for you yet\./, 'HooksPage removes Phase 2/3 non-admin gate');
  assert.match(toolsSrc, /<HooksPage\s+embedded\s*\/>/, 'Tools embeds HooksPage tab for all users');
});

test('LH4.2: hooksMenuView H7 distinguishes admin vs standard user copy and action', () => {
  const adminH7 = hooksMenuView({ clusterEnabled: false, hooks: [{ id: 'a', kind: 'page', enabled: true }] }, null, { admin: true });
  const userH7 = hooksMenuView({ clusterEnabled: false, hooks: [{ id: 'a', kind: 'page', enabled: true }] }, null, { admin: false });

  assert.equal(adminH7.code, 'H7');
  assert.equal(adminH7.statusLine.text, 'Hooks are off on this Rancher.');
  assert.equal(adminH7.showTurnOnForAll, true);

  assert.equal(userH7.code, 'H7');
  assert.equal(userH7.statusLine.text, 'An administrator turned hooks off on this Rancher.');
  assert.equal(userH7.showTurnOnForAll, false);
});

// ── LH4.3: Settings → Hooks & Settings → People PersonSheet ────────────────────────────────────

test('LH4.3: HooksSettingsSection implements design.md §8.1 with zero Cancel button (N4)', () => {
  const src = read('components/settings/HooksSettingsSection.vue');
  const settingsSrc = read('pages/Settings.vue');

  assert.match(settingsSrc, /<PeopleSection v-if="isAdmin" \/>\s*<HooksSettingsSection/);
  assert.match(settingsSrc, /hooks:\s*\{\s*id:\s*'hooks'/);

  for (const required of [
    'id="hooks"',
    'title="Hooks"',
    'icon="icon-code"',
    'Hooks for everyone',
    'On for everyone',
    'Off for everyone',
    '1 person has hooks',
    'people have hooks',
    'Turn hooks off for everyone?',
    'Turn them off',
    'Could not read the hooks settings.',
    'Try again',
    'UiSkeleton',
    'UiNoticeRow',
    'UiDialog',
  ]) {
    assert.ok(src.includes(required), `HooksSettingsSection contains ${ required }`);
  }

  for (const forbidden of [
    'cancel-label',
    '<style',
  ]) {
    assert.ok(!src.includes(forbidden), `HooksSettingsSection omits ${ forbidden }`);
  }
});

test('LH4.3: PersonSheet implements design.md §8.2 Hooks disclosure, S-6 privacy, required-reason dialogs, and footer fallback', () => {
  const src = read('components/settings/PersonSheet.vue');

  for (const required of [
    "k: 'Hooks'",
    'getPersonHooks',
    'adminSetPersonHookEnabled',
    'adminSetPersonAllHooksEnabled',
    'person-hooks-loading',
    'person-hooks-error',
    'Could not read.',
    'person-hooks-none',
    'person-hooks-disclosure',
    '1 hook',
    'Turn off…',
    'Turn back on…',
    "Turn all of ${ this.firstName }'s hooks off…",
    "Turn ${ this.firstName }'s hooks back on…",
    'Turn it off',
    'Turn them off',
    'Turn it on',
    'Turn them on',
    "inputLabel:   'Why'",
    "placeholder:  `${ this.firstName } sees this`",
    'if (this.hooksAllAction)',
  ]) {
    assert.ok(src.includes(required), `PersonSheet contains ${ required }`);
  }

  for (const forbidden of [
    'hook.source',
    'hook.error',
    'hook.versions',
    'cancel-label',
    '<style',
  ]) {
    assert.ok(!src.includes(forbidden), `PersonSheet omits ${ forbidden }`);
  }
});

// ── LH4.4: User-facing Admin-Off UX & Inbox notices ────────────────────────────────────────────

test('LH4.4: hookFailureBarView renders idle admin-off bar and HookFailureBar uses proportional text for idle quotes', () => {
  const hook = {
    id:                  'my-work',
    kind:                'page',
    title:               'My Work',
    replaces:            true,
    enabled:             false,
    adminDisabled:       true,
    adminDisabledBy:     'Dana Shah',
    adminDisabledReason: 'High API polling',
  };
  const view = hookFailureBarView(hook, null);

  assert.equal(view.state, 'idle');
  assert.equal(view.faceId, 'edit');
  assert.equal(view.faceLabel, 'Edit');
  assert.equal(view.message, 'Dana Shah turned your My Work page off, so the original is showing. Only an administrator can turn it back on.');
  assert.equal(view.quote, 'High API polling');
  assert.deepEqual(view.options, [{ id: 'edit', label: 'Edit' }]);

  const barSrc = read('components/HookFailureBar.vue');

  assert.match(barSrc, /:mono="view\.state !== 'idle'"/, 'HookFailureBar renders admin reason in proportional text');

  // Admin-disabled page hook must not trigger the Hooks switch's "This page is your hook." or H2 menu state.
  const row = hooksSwitchView({ hooks: [hook], clusterEnabled: true, tabState: 'on' }, { hook, showingOriginal: false, replaces: true });

  assert.equal(row.note, null);
  const menu = hooksMenuView({ hooks: [hook], clusterEnabled: true, tabState: 'on' }, { hook, showingOriginal: false, replaces: true });

  assert.equal(menu.code, 'H1');
});

test('LH4.4: hookAdminInboxItems formats design.md §7.6 "For your information" notices and honors dismissals', () => {
  const notices = [
    { id: 'n1', action: 'disable-one', hookId: 'my-work', hookTitle: 'My Work', by: 'Dana Shah', reason: 'High API polling', at: '2026-12-13T10:00:00Z' },
    { id: 'n2', action: 'disable-all', by: 'Dana Shah', reason: 'Maintenance', at: '2026-12-13T10:01:00Z' },
    { id: 'n3', action: 'enable-one', hookId: 'my-work', hookTitle: 'My Work', by: 'Dana Shah', reason: 'Fixed', at: '2026-12-13T10:02:00Z' },
    { id: 'n4', action: 'enable-all', by: 'Dana Shah', reason: 'Done', at: '2026-12-13T10:03:00Z' },
  ];

  const items = hookAdminInboxItems(notices, new Set(['n2']));

  assert.equal(items.length, 3);
  assert.equal(items[0].group, 'fyi');
  assert.equal(items[0].title, 'Dana Shah turned off your hook My Work: “High API polling” Only an administrator can turn it back on.');
  assert.deepEqual(items[0].action, { id: 'open-hook', label: 'Open the hook' });
  assert.equal(items[1].title, 'Dana Shah turned your hook My Work back on: “Fixed”.');
  assert.deepEqual(items[1].action, { id: 'open-hook', label: 'Open the hook' });
  assert.equal(items[2].title, 'Dana Shah turned your hooks back on: “Done”.');
  assert.deepEqual(items[2].action, { id: 'open-hooks', label: 'Open Hooks' });

  const allItems = hookAdminInboxItems([notices[1]]);

  assert.equal(allItems[0].title, 'Dana Shah turned your hooks off: “Maintenance” Only an administrator can turn them back on.');
  assert.deepEqual(allItems[0].action, { id: 'open-hooks', label: 'Open Hooks' });

  const panelSrc = read('components/InboxPanel.vue');
  const bellSrc = read('components/InboxBell.vue');

  assert.match(panelSrc, /hookAdminInboxItems/);
  assert.match(bellSrc, /hookAdminInboxItems/);
});

test('LH4.4: HooksPage enforces D10 (no Turn on while admin-off)', () => {
  const hooksPageSrc = read('pages/HooksPage.vue');

  assert.match(hooksPageSrc, /Only an administrator can turn it back on\./);
  assert.match(hooksPageSrc, /if \(!hook\.adminDisabled && !\(hook\.enabled === false && this\.hooksState\.adminOffBy\)\)/);
});

// ── LH4.5: Designer polish items ───────────────────────────────────────────────────────────────

test('LH4.5: PageHeader eyebrow slot, UiCode single full-width border, and UiButton block prop', () => {
  const pageHeaderSrc = read('ui/layout/PageHeader.vue');
  const pageSrc = read('ui/layout/Page.vue');
  const uiCodeSrc = read('ui/base/UiCode.vue');
  const uiButtonSrc = read('ui/base/UiButton.vue');

  assert.match(pageHeaderSrc, /<slot name="eyebrow">/);
  assert.match(pageSrc, /#eyebrow/);
  assert.match(uiCodeSrc, /> code \{[\s\S]*border:\s*0;[\s\S]*background:\s*none;/);
  assert.match(uiCodeSrc, /width:\s*100%;/);
  assert.match(uiButtonSrc, /\bblock:\s*\{\s*type:\s*Boolean,\s*default:\s*false,/);
  assert.match(uiButtonSrc, /'ui-button--block':\s*block/);
  assert.match(uiButtonSrc, /\.ui-button--block\s*\{[\s\S]*?width:\s*100%;/);
});

test('N=70 Blocker 1 & Note B: DevShell boots hooks loader for standard users (not noAccess) and mounts HookFailureBar for admin-disabled pages without runtime status', () => {
  const devShellSrc = read('pages/DevShell.vue');
  const barSrc = read('components/HookFailureBar.vue');

  // Blocker 1: standard users (!admin) start hooks loader; noAccess users still start nothing.
  assert.match(
    devShellSrc,
    /if \(this\.install\.noAccess \|\| this\.unmounted\) \{[\s\S]{0,200}?return;\s*\}\s*this\.startForEveryone\(\);\s*if \(!admin\) \{\s*this\.startHooksForSession\(\);/,
  );
  assert.match(devShellSrc, /startHooksForSession\(\) \{[\s\S]{0,400}?startHooksLoader\(/);

  // Note B: DevShell mounts HookFailureBar for adminDisabled / adminOffBy even when status is null.
  assert.match(
    devShellSrc,
    /<HookFailureBar\s+v-if="!blockingSetup && activePageHook\.hook && \(activePageHook\.status \|\| activePageHook\.hook\.adminDisabled \|\| hooksState\.adminOffBy\)"/,
  );
  assert.match(barSrc, /adminOffBy:\s*\{/);
  assert.match(barSrc, /adminOffReason:\s*\{/);

  const allOffView = hookFailureBarView(
    { id: 'my-work', kind: 'page', title: 'My Work', replaces: true, enabled: true },
    null,
    { by: 'Test A', reason: 'Maintenance' },
  );

  assert.equal(allOffView.state, 'idle');
  assert.equal(allOffView.message, 'Test A turned your My Work page off, so the original is showing. Only an administrator can turn it back on.');
  assert.equal(allOffView.quote, 'Maintenance');
  assert.deepEqual(allOffView.options, [{ id: 'edit', label: 'Edit' }]);
});
