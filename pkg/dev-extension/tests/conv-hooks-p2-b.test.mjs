import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { HOOK_EXAMPLE_PROMPTS, HOOK_PROMPT_KINDS, hookPromptHelp } from '../hooks/prompt-help.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');

function readPkg(rel) {
  return fs.readFileSync(path.join(pkgDir, rel), 'utf8');
}

test('P2-B: HooksPage is agent-first with example prompts, Chat blocks section, sigil chip, budget warning, and HookPromptHelp', () => {
  const src = readPkg('pages/HooksPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i, 'HooksPage has zero <style> blocks');
  assert.doesNotMatch(tpl, />\s*Cancel\s*</, 'HooksPage has zero Cancel buttons (N4)');

  assert.match(tpl, /add a tool, or add a chat block/);
  assert.match(tpl, /data-testid="dev-hooks-example-prompts"/);
  assert.match(tpl, /data-testid="dev-hooks-section-chat"/);
  assert.ok(tpl.indexOf('title="Pages"') < tpl.indexOf('title="Chat blocks"'), 'Chat blocks appears after Pages');
  assert.ok(tpl.indexOf('title="Chat blocks"') < tpl.indexOf('title="Tools"'), 'Chat blocks appears before Tools');

  assert.match(tpl, /<HookPromptHelp[\s\S]*?kind="chat"[\s\S]*?mode="create"/);
  assert.match(tpl, /data-testid="dev-hooks-chat-budget-badge"/);
  assert.match(tpl, /data-testid="dev-hooks-chat-budget-notice"/);
  assert.match(tpl, /Context over budget/);
  assert.match(tpl, /chatSigilChip\(hook\)/);
  assert.match(tpl, /data-testid="dev-hooks-chat-empty"/);
  assert.match(tpl, /Edit with an agent/);

  for (const token of [
    'getMyHooksContext',
    'chatContextBudgetNotice',
    'hookAgentMetaParts',
    'chatHookSigilChip',
    'HOOK_EXAMPLE_PROMPTS',
    'promptAgentWith',
    "hook.kind === 'chat'",
  ]) {
    assert.ok(src.includes(token), `HooksPage includes ${ token }`);
  }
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

test('P2-B: prompt-help supports kind="chat" and exposes HOOK_EXAMPLE_PROMPTS including mock-review', () => {
  assert.ok(HOOK_PROMPT_KINDS.includes('chat'), 'HOOK_PROMPT_KINDS includes chat');
  assert.ok(HOOK_EXAMPLE_PROMPTS.some((p) => p.id === 'mock-review'), 'HOOK_EXAMPLE_PROMPTS includes mock-review');

  const create = hookPromptHelp({ kind: 'chat', mode: 'create' });

  assert.equal(create.label, 'Ask an agent to create a chat block');
  assert.equal(create.tag, 'new-hook-chat');
  assert.match(create.prompt, /chat block/i);

  const edit = hookPromptHelp({ kind: 'chat', mode: 'edit', hookId: 'mock-review' });

  assert.equal(edit.label, 'Ask an agent to edit this chat block');
  assert.equal(edit.tag, 'edit-hook-mock-review');
  assert.match(edit.prompt, /mock-review/);
});
