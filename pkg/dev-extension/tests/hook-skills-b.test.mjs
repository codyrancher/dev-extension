import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  HOOK_SKILL_MAX_BYTES,
  CHAT_HOOK_CONTEXT_MAX_BYTES,
  CHAT_HOOK_CONTEXT_BUDGET_BYTES,
  chatContextBudgetStatus,
  chatContextBudgetNotice,
  chatHookStarter,
  hookAgentMetaParts,
} from '../hooks/ui-state.mjs';
import { HOOK_EXAMPLE_PROMPTS } from '../hooks/prompt-help.mjs';
import { STOCK_MENU_IDS, KEPT_MENU_IDS, buildStockMenuEntries, resolveWorkbenchMenu } from '../hooks/nav-surface.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));

test('Hook skills UI state: chatContextBudgetStatus tracks 4 KiB context, 16 KiB skill, and 16 KiB total', () => {
  assert.equal(HOOK_SKILL_MAX_BYTES, 16 * 1024);

  const ok = chatContextBudgetStatus({
    context:    'a'.repeat(1024),
    skill:      'b'.repeat(2048),
    totalBytes: 4096,
  });

  assert.equal(ok.overHookLimit, false);
  assert.equal(ok.overSkillLimit, false);
  assert.equal(ok.overTotalBudget, false);
  assert.equal(ok.skillBytes, 2048);
  assert.equal(ok.skillSummaryText, '2 KiB / 16 KiB');
  assert.equal(ok.skillErrorText, '');
  assert.match(ok.summaryText, /All hooks: 4 \/ 16 KiB/);

  const over = chatContextBudgetStatus({
    context:    'a'.repeat(CHAT_HOOK_CONTEXT_MAX_BYTES + 1),
    skill:      'b'.repeat(HOOK_SKILL_MAX_BYTES + 1),
    totalBytes: CHAT_HOOK_CONTEXT_BUDGET_BYTES + 512,
  });

  assert.equal(over.overHookLimit, true);
  assert.equal(over.overSkillLimit, true);
  assert.equal(over.overTotalBudget, true);
  assert.match(over.skillErrorText, /16 KiB limit for one skill/);
  assert.match(over.totalWarnText, /All active hooks/);

  const notice = chatContextBudgetNotice({ truncated: true, bytes: 20_000, budget: 16_384 });

  assert.equal(notice.warn, true);
  assert.match(notice.text, /Your active hooks use more than 16 KiB/);
});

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

test('Mock review starter template includes defaultSkill and chatHookStarter forwards it', () => {
  const mockStarter = chatHookStarter('mock-review');
  const basicStarter = chatHookStarter('basic-card');

  assert.ok(mockStarter.skill.length > 100, 'mock-review includes crisp starter skill');
  assert.match(mockStarter.skill, /workbench:mock-review/);
  assert.match(mockStarter.skill, /annotated-<id>\.png/);
  assert.equal(basicStarter.skill, '');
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

  const ids = HOOK_EXAMPLE_PROMPTS.map((p) => p.id);

  assert.deepEqual(ids, ['mock-review', 'page', 'widget', 'nav', 'chat', 'tool', 'module']);
  for (const p of HOOK_EXAMPLE_PROMPTS) {
    assert.ok(p.prompt && p.tag.startsWith('hooks-'), `example ${ p.id } has prompt and hooks-* tag`);
  }

  const hooksPage = read('pages/HooksPage.vue');

  assert.doesNotMatch(hooksPage, /<style\b/i);
  assert.match(hooksPage, /promptAgentWith\(/);
  assert.doesNotMatch(hooksPage, /data-testid="dev-hooks-example-prompts"/);
  assert.match(hooksPage, /data-testid="dev-hooks-section-nav"/);
  assert.match(hooksPage, /data-testid="dev-hooks-section-pages"/);
  assert.match(hooksPage, /data-testid="dev-hooks-section-widgets"/);
  assert.match(hooksPage, /data-testid="dev-hooks-section-chat"/);
  assert.match(hooksPage, /data-testid="dev-hooks-section-tools"/);
  assert.match(hooksPage, /data-testid="dev-hooks-section-modules"/);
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
  assert.equal(STOCK_MENU_IDS.includes('hooks'), false);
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
