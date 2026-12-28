import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  hookAgentMetaParts,
} from '../hooks/ui-state.mjs';
import { KEPT_MENU_IDS, buildStockMenuEntries, resolveWorkbenchMenu } from '../hooks/nav-surface.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('Hook skills UI state: hookAgentMetaParts works across all 5 hook kinds', () => {
  // Chat hooks always show sharing state, plus Skill when populated
  assert.deepEqual(hookAgentMetaParts({ kind: 'chat', injectContext: 'auto' }), ['Shared with agents']);
  assert.deepEqual(hookAgentMetaParts({ kind: 'chat', injectContext: 'manual', skill: '# Steps' }), ['Manual only', 'Skill']);

  // Non-chat hooks stay quiet when no context/skill, and show tags when populated
  for (const kind of ['page', 'nav', 'tool', 'module']) {
    assert.deepEqual(hookAgentMetaParts({ kind }), []);
    assert.deepEqual(hookAgentMetaParts({ kind, context: 'Use this hook' }), ['Shared with agents']);
    assert.deepEqual(hookAgentMetaParts({ kind, context: 'Use this hook', injectContext: 'manual' }), ['Manual only']);
    assert.deepEqual(hookAgentMetaParts({ kind, skill: '# Guide' }), ['Shared with agents', 'Skill']);
    assert.deepEqual(hookAgentMetaParts({ kind, skill: '# Guide', injectContext: 'manual' }), ['Manual only', 'Skill']);
  }
});

test('Agent-first HooksPage: browser hook editor removed, example prompts open global conversation, Settings links to /hooks', () => {
  for (const removed of [
    'pages/HookEditPage.vue',
    'components/hooks/HookNewModal.vue',
    'components/hooks/HookNavEditor.vue',
    'components/hooks/HookNavAddModal.vue',
    'components/hooks/HookToolEditor.vue',
    'components/hooks/HookAgentInstructions.vue',
    'components/HooksMenu.vue',
    'hooks/preview.ts',
  ]) {
    assert.equal(exists(removed), false, `${ removed } must be deleted`);
  }

  assert.equal(exists('pages/HooksPage.vue'), true, 'HooksPage.vue is kept');

  const hooksPage = read('pages/HooksPage.vue');

  assert.doesNotMatch(hooksPage, /<style\b/i);
  assert.match(hooksPage, /promptAgentWith\(/);
  assert.doesNotMatch(hooksPage, /data-testid="dev-hooks-example-prompts"/);
  assert.match(hooksPage, /Edit with an agent/);
  assert.match(hooksPage, /hookAgentMetaParts\(hook\)/);

  const settings = read('pages/Settings.vue');
  const tools = read('pages/Tools.vue');

  assert.doesNotMatch(settings, /data-testid="settings-my-hooks"/);
  assert.match(tools, /name="workspace-tools"/);
  assert.match(tools, /label="Workspace tools"/);
  assert.match(tools, /name="hooks"/);
  assert.match(tools, /label="Hooks"/);
  assert.match(tools, /<HooksPage\s+embedded\s*\/>/);

  for (const file of ['components/HookFailureBar.vue', 'components/chat/ChatHookBlock.vue', 'components/chat/ChatHookModalHost.vue']) {
    const src = read(file);

    assert.match(src, /promptAgentWith\(/, `${ file } routes edit/fix to global conversation`);
    assert.doesNotMatch(src, /HOOK_EDIT_ROUTE/, `${ file } does not reference removed HOOK_EDIT_ROUTE`);
  }
});

test('Workbench dropdown cleanup: Hooks removed, Live is a compact UiSwitch toggle, Interrupt duty helper trimmed', () => {
  assert.equal(buildStockMenuEntries({}).some((e) => e.id === 'hooks'), false);
  assert.equal(KEPT_MENU_IDS.includes('hooks'), false);
  assert.deepEqual([...KEPT_MENU_IDS], ['live', 'back-to-rancher']);

  const entries = buildStockMenuEntries({ admin: true, labShown: true, loginName: 'alex' });

  assert.equal(entries.some((e) => e.id === 'hooks'), false);
  assert.equal(entries.find((e) => e.id === 'live')?.label, 'Live');

  const resolved = resolveWorkbenchMenu({ admin: true, labShown: true, loginName: 'alex' });

  assert.equal(resolved.some((e) => e.id === 'hooks'), false);

  const devShell = read('pages/DevShell.vue');

  assert.doesNotMatch(devShell, /<HooksMenu\b|import HooksMenu/);
  assert.doesNotMatch(devShell, /dev-menu-duty-what/);
  assert.doesNotMatch(devShell, /DUTY_WHAT/);

  const liveMenu = read('components/LiveMenu.vue');

  assert.doesNotMatch(liveMenu, /<style\b/i);
  assert.match(liveMenu, /<UiSwitch[\s\S]*?label="Live"[\s\S]*?data-testid="dev-menu-live-switch"/);
  assert.match(liveMenu, /switchToLive\(\)/);
  assert.match(liveMenu, /backToStable\(\)/);
  assert.match(liveMenu, /data-testid="dev-menu-live-error"/);
  assert.doesNotMatch(liveMenu, /Switch this tab to Workbench Live/);
  assert.doesNotMatch(liveMenu, /Open Workbench Live in a new tab/);
  assert.doesNotMatch(liveMenu, /dev-menu-live-state/);
});
