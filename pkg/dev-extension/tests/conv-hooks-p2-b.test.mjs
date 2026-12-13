import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOOK_PROMPT_KINDS, hookPromptHelp } from '../hooks/prompt-help.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');

function readPkg(rel) {
  return fs.readFileSync(path.join(pkgDir, rel), 'utf8');
}

test('P2-B: HooksPage adds "A chat block" tile, "Chat blocks" section, sigil chip, budget warning, and HookPromptHelp', () => {
  const src = readPkg('pages/HooksPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i, 'HooksPage has zero <style> blocks');
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'HooksPage has zero Cancel buttons (N4)');

  assert.match(tpl, /add a tool, or add a chat block/);
  assert.match(tpl, /title="A chat block"/);
  assert.match(tpl, /hue="teal"/);
  assert.match(tpl, /data-testid="dev-hooks-tile-chat"/);
  assert.match(tpl, /@select="openNewModal\('chat', '', ''\)"/);

  assert.match(tpl, /title="Chat blocks"/);
  assert.match(tpl, /data-testid="dev-hooks-section-chat"/);
  assert.ok(tpl.indexOf('title="Pages"') < tpl.indexOf('title="Chat blocks"'), 'Chat blocks appears after Pages');
  assert.ok(tpl.indexOf('title="Chat blocks"') < tpl.indexOf('title="Tools"'), 'Chat blocks appears before Tools');

  assert.match(tpl, /<HookPromptHelp[\s\S]*?kind="chat"[\s\S]*?mode="create"/);
  assert.match(tpl, /data-testid="dev-hooks-chat-budget-badge"/);
  assert.match(tpl, /data-testid="dev-hooks-chat-budget-notice"/);
  assert.match(tpl, /Context over budget/);
  assert.match(tpl, /chatSigilChip\(hook\)/);
  assert.match(tpl, /data-testid="dev-hooks-chat-empty"/);
  assert.match(tpl, /New chat block/);

  for (const token of [
    'getMyHooksContext',
    'chatContextBudgetNotice',
    'chatHookInjectLabel',
    'chatHookSigilChip',
    "hook.kind === 'chat'",
  ]) {
    assert.ok(src.includes(token), `HooksPage includes ${ token }`);
  }
});

test('P2-B: HookNewModal supports "A chat block", one-click mock-review starter, sigil validation, and N4 zero Cancel', () => {
  const src = readPkg('components/hooks/HookNewModal.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i, 'HookNewModal has zero <style> blocks');
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'HookNewModal has zero Cancel buttons (N4)');
  assert.doesNotMatch(src, /cancel-label/);

  for (const token of [
    "{ value: 'chat', label: 'A chat block' }",
    "{ value: 'basic-card', label: 'Blank chat block' }",
    "value: 'mock-review'",
    'Mock review & annotate',
    'CHAT_HOOK_SIGIL_RE',
    'chatHookStarter',
    'nextUniqueSigil',
    'injectContext',
    'dev-hook-new-chat-template',
    'dev-hook-new-chat-sigil',
    'dev-hook-new-chat-title',
    'dev-hook-new-chat-inject',
    'Tell my agents about this block automatically',
    'Start with a lowercase letter, then use lowercase letters, digits and dashes, up to 32.',
  ]) {
    assert.ok(src.includes(token), `HookNewModal includes ${ token }`);
  }

  assert.match(tpl, /label="Start from"/);
  assert.match(tpl, /label="Block name"/);
  assert.match(tpl, /label="Title"/);
  assert.match(tpl, /<UiSplitButton[\s\S]*?testid="dev-hook-new-submit"/);
});

test('P2-B: HookEditPage supports kind="chat" agent instructions, budget readout, JSON fixture preview, ChatHookModalHost, and capture log', () => {
  const src = readPkg('pages/HookEditPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i, 'HookEditPage has zero <style> blocks');
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'HookEditPage has zero Cancel buttons (N4)');

  for (const token of [
    'getMyHooksContext',
    'getChatHookTemplate',
    'chatContextBudgetStatus',
    'chatHookAgentsFact',
    'chatHookSigilChip',
    'ChatHookModalHost',
    'title="Agent instructions"',
    'dev-hook-edit-agent-instructions',
    'dev-hook-edit-chat-inject',
    'dev-hook-edit-chat-budget',
    'dev-hook-edit-chat-budget-error',
    'dev-hook-edit-chat-budget-warn',
    'dev-hook-edit-chat-description',
    'dev-hook-edit-chat-context',
    'Sample block data (JSON)',
    'language="json"',
    'dev-hook-edit-sample-json',
    'dev-hook-edit-sample-error',
    'Sample data is not valid JSON. Fix it to update the preview.',
    'dev-hook-edit-chat-preview',
    'dev-hook-edit-preview-capture',
    'Not saved. Test sends stay here.',
    'Preview captured a reply',
    '<ChatHookModalHost',
    'onPreviewAction',
    'onPreviewModal',
    'sampleArgs',
    'injectContext',
  ]) {
    assert.ok(src.includes(token), `HookEditPage includes ${ token }`);
  }

  // Persists chat metadata fields in saveHook
  assert.match(src, /sigil:\s*this\.hook\.sigil \|\| this\.hook\.id/);
  assert.match(src, /description:\s*this\.chatDescription/);
  assert.match(src, /context:\s*this\.chatContext/);
  assert.match(src, /injectContext:\s*this\.chatInjectAuto \? 'auto' : 'manual'/);
});

test('P2-B: PersonSheet displays chat hooks as metadata-only (S-6) with Chat block and workbench:<sigil>', () => {
  const src = readPkg('components/settings/PersonSheet.vue');

  assert.doesNotMatch(src, /<style\b/i, 'PersonSheet has zero <style> blocks');
  assert.match(src, /if \(kind === 'chat'\)\s*\{\s*return 'Chat block';/);
  assert.match(src, /hook\.kind === 'chat' && hook\.sigil \? ` · workbench:\$\{ hook\.sigil \}` : ''/);

  // Strict S-6: never reads or displays source, context, error, env, or versions
  for (const forbidden of [
    'hook.source',
    'hook.context',
    'hook.error',
    'hook.env',
    'hook.versions',
  ]) {
    assert.ok(!src.includes(forbidden), `PersonSheet strictly omits ${ forbidden } (S-6)`);
  }
});

test('P2-B: prompt-help supports kind="chat" for create and edit modes', () => {
  assert.ok(HOOK_PROMPT_KINDS.includes('chat'), 'HOOK_PROMPT_KINDS includes chat');

  const create = hookPromptHelp({ kind: 'chat', mode: 'create' });

  assert.equal(create.label, 'Ask an agent to create a chat block');
  assert.equal(create.tag, 'new-hook-chat');
  assert.match(create.prompt, /chat block/i);

  const edit = hookPromptHelp({ kind: 'chat', mode: 'edit', hookId: 'mock-review' });

  assert.equal(edit.label, 'Ask an agent to edit this chat block');
  assert.equal(edit.tag, 'edit-hook-mock-review');
  assert.match(edit.prompt, /mock-review/);
});
