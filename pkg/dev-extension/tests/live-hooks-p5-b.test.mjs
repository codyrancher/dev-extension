// Unit tests for Live Hooks Phase 5 Wave 1+2 Builder B (`LH5.2`–`LH5.5`).
// Covers:
// - `hooks/tool-yaml.mjs` (image prefix check, user tool access, YAML round-trip, singular/plural copy)
// - `LH5.2`: `HooksPage.vue` Tools section & empty-state tile, `HookNewModal.vue` "A tool",
//            lazy `HookToolEditor.vue` (Form | YAML, `"Not for secrets"` T-12, enabled workspace storage Guardrail #2,
//            Limits dock / phone disclosure, 422 field errors) & `HookEditPage.vue` wiring
// - `LH5.3`: `Tools.vue` "Your tools" (hidden at 0 tools Guardrail #3, singular/plural, admin-stop status line),
//            `ToolStartModal.vue` (N4 zero Cancel), `WorkspaceTools.vue` (owner / D11 Viewer Guardrail #1 / admin stop)
// - `LH5.4`: `HooksSettingsSection.vue` "Tools of people's own", `PersonSheet.vue` metadata-only `runningInstances` (S-6)
//            & `"Stop it in <ws>…"`, `InboxPanel.vue` `stop-tool` notice, and Phase 4 `:mono="false"` polish.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TOOL_IMAGES,
  checkToolImageAllowed,
  checkUserToolsAccess,
  formatRunningWorkspacesMeta,
  formatYourToolsSummary,
  parseToolYamlToModel,
  serializeToolModelToYaml,
  toolStarterYaml,
} from '../hooks/tool-yaml.mjs';
import { hooksValidateToolYaml } from '../dev-api/hooks-validate.mjs';
import { hookAdminInboxItems, hookDeleteCopy, hookStarterTemplate } from '../hooks/ui-state.mjs';
import { HOOK_PROMPT_KINDS, hookPromptHelp } from '../hooks/prompt-help.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(PKG, rel), 'utf8');

// ── Pure helpers: hooks/tool-yaml.mjs & hooks/ui-state.mjs ───────────────────────────────────────

test('LH5.2: checkToolImageAllowed enforces strict prefix boundary (D4)', () => {
  const ok = checkToolImageAllowed('quay.io/jupyter/base-notebook:latest', DEFAULT_TOOL_IMAGES);

  assert.equal(ok.allowed, true);
  assert.equal(ok.matchedPrefix, 'quay.io');

  const evil = checkToolImageAllowed('quay.io.evil.com/jupyter/base-notebook:latest', DEFAULT_TOOL_IMAGES);

  assert.equal(evil.allowed, false);
  assert.equal(evil.registry, 'quay.io.evil.com');

  const docker = checkToolImageAllowed('docker.io/evil/img:latest', DEFAULT_TOOL_IMAGES);

  assert.equal(docker.allowed, false);
  assert.equal(docker.registry, 'docker.io');

  const lib = checkToolImageAllowed('docker.io/library/nginx:latest', DEFAULT_TOOL_IMAGES);

  assert.equal(lib.allowed, true);
  assert.equal(lib.matchedPrefix, 'docker.io/library');
});

test('LH5.2: checkUserToolsAccess enforces D3 grants and T-11 cluster switch', () => {
  // Cluster switch off refuses everyone including admins (T-11)
  assert.equal(checkUserToolsAccess({ hooksToolsEnabled: false }, { admin: true, userId: 'u-admin' }).allowed, false);
  assert.equal(checkUserToolsAccess({ hooksToolsEnabled: false }, { admin: true, userId: 'u-admin' }).clusterOff, true);

  // Enabled: admin allowed, ungranted user refused, granted user allowed
  assert.equal(checkUserToolsAccess({ hooksToolsEnabled: true, hooksToolsUsers: [] }, { admin: true, userId: 'u-admin' }).allowed, true);
  assert.equal(checkUserToolsAccess({ hooksToolsEnabled: true, hooksToolsUsers: [] }, { admin: false, userId: 'u-b' }).allowed, false);
  assert.equal(
    checkUserToolsAccess(
      { hooksToolsEnabled: true, hooksToolsUsers: [{ id: 'u-b', login: 'mu-b', name: 'Bo Park' }] },
      { admin: false, userId: 'u-b' },
    ).allowed,
    true,
  );
});

test('LH5.2: tool YAML round-trips through parseToolYamlToModel / serializeToolModelToYaml and passes hooksValidateToolYaml', () => {
  const starter = toolStarterYaml({ name: 'notebook', label: 'Notebook server' });
  const validated = hooksValidateToolYaml(starter);

  assert.equal(validated.ok, true, validated.errors.join('; '));
  assert.equal(validated.spec.toolKind, 'u-notebook');
  assert.deepEqual(validated.spec.mounts, ['scratch']);

  const parsed = parseToolYamlToModel(starter, 'notebook');

  assert.equal(parsed.name, 'notebook');
  assert.equal(parsed.label, 'Notebook server');
  assert.equal(parsed.storage, 'scratch');

  // Switch storage to workspace (Designer Guardrail #2) + add env + ready path
  parsed.storage = 'workspace';
  parsed.envText = 'FOO=bar\nHELLO=world';
  parsed.ready = '/healthz';
  const updatedYaml = serializeToolModelToYaml(parsed);
  const revalidated = hooksValidateToolYaml(updatedYaml);

  assert.equal(revalidated.ok, true, revalidated.errors.join('; '));
  assert.deepEqual(revalidated.spec.mounts, ['workspace']);
  assert.equal(revalidated.spec.env.FOO, 'bar');
  assert.equal(revalidated.spec.ready, '/healthz');

  // hookStarterTemplate supports kind: 'tool'
  const fromTemplate = hookStarterTemplate({ kind: 'tool', id: 'demo', title: 'Demo Tool' });

  assert.equal(hooksValidateToolYaml(fromTemplate).ok, true);
});

test('LH5.2/LH5.3: singular/plural copy helpers follow Designer Guardrail #3', () => {
  assert.equal(formatRunningWorkspacesMeta(0), '');
  assert.equal(formatRunningWorkspacesMeta(1), 'running for 1 workspace');
  assert.equal(formatRunningWorkspacesMeta(3), 'running for 3 workspaces');

  assert.equal(
    formatYourToolsSummary({ runningCount: 0, maxRunning: 2, clusterOff: false, allowed: true }).text,
    'Defined in your hooks. You can run 2 at once; 0 are running.',
  );
  assert.equal(
    formatYourToolsSummary({ runningCount: 1, maxRunning: 2, clusterOff: false, allowed: true }).text,
    'Defined in your hooks. You can run 2 at once; 1 is running.',
  );
  const atCap = formatYourToolsSummary({ runningCount: 2, maxRunning: 2, clusterOff: false, allowed: true });

  assert.equal(atCap.tone, 'attention');
  assert.equal(atCap.text, 'You can run 2 at once, and 2 are running. Stop one to start another.');
  assert.match(formatYourToolsSummary({ clusterOff: true }).text, /turned off people's own tools/);
  assert.match(formatYourToolsSummary({ allowed: false }).text, /not let you run tools of your own/);
});

test('LH5.2/LH5.4: hookDeleteCopy handles tool hooks and hookAdminInboxItems handles stop-tool notices', () => {
  const delNone = hookDeleteCopy({ id: 'notebook', kind: 'tool', title: 'Notebook server' });

  assert.equal(delNone.title, 'Delete your Notebook server tool?');
  assert.equal(delNone.message, 'Deletes it and its versions.');

  const delOne = hookDeleteCopy({ id: 'notebook', kind: 'tool', title: 'Notebook server' }, { runningWorkspaces: ['lte-pr-222'] });

  assert.equal(delOne.message, 'Deletes it and its versions. The one running for lte-pr-222 stops now.');

  const items = hookAdminInboxItems([{
    id:        'hn-1',
    action:    'stop-tool',
    toolKind:  'u-notebook',
    toolLabel: 'Notebook server',
    workspace: 'lte-pr-222',
    by:        'Dana Shah',
    reason:    'Node is low on memory.',
    at:        '2026-12-13T14:00:00Z',
  }]);

  assert.equal(items.length, 1);
  assert.equal(items[0].group, 'fyi');
  assert.equal(items[0].title, 'Dana Shah stopped your Notebook server in lte-pr-222: “Node is low on memory.”');
  assert.deepEqual(items[0].action, { id: 'open-tools', label: 'Open Tools' });
});

// ── LH5.2: HooksPage, HookNewModal, HookToolEditor, HookEditPage ────────────────────────────────

test('LH5.2: HooksPage adds Tools section, empty-state A tool tile, and :mono="false" admin-off polish', () => {
  const src = read('pages/HooksPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.match(tpl, /add a tool/);
  assert.match(tpl, /title="A tool"/);
  assert.match(tpl, /hue="orange"/);
  assert.match(tpl, /title="Tools"/);
  assert.ok(tpl.indexOf('title="Pages"') < tpl.indexOf('title="Tools"'));
  assert.ok(tpl.indexOf('title="Tools"') < tpl.indexOf('title="Shared code"'));
  assert.match(src, /Open on the Tools page/);
  assert.match(src, /Image not allowed/);
  assert.match(src, /Not allowed for you/);
  assert.match(src, /formatRunningWorkspacesMeta/);
  assert.doesNotMatch(tpl, /<UiQuote\s+mono\s*>/, 'Pages section must not hardcode mono on admin-off UiQuote');
  assert.match(tpl, /<UiQuote>/);
});

test('LH5.2: HookNewModal adds "A tool" option with N4 zero Cancel button', () => {
  const src = read('components/hooks/HookNewModal.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.match(src, /value:\s*'tool'/);
  assert.match(src, /A tool \(an administrator has not let you add tools\)/);
  assert.match(tpl, /dev-hook-new-tool-name/);
  assert.doesNotMatch(tpl, />\s*Cancel\s*</);
});

test('LH5.2: HookToolEditor implements Form | YAML, T-12 Not for secrets, enabled workspace storage (Guardrail #2), and Limits dock', () => {
  const src = read('components/hooks/HookToolEditor.vue');
  const editSrc = read('pages/HookEditPage.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  assert.match(editSrc, /import HookToolEditor from '\.\.\/components\/hooks\/HookToolEditor\.vue'/);
  assert.match(editSrc, /\{ id: 'form', label: 'Form' \}/);
  assert.match(editSrc, /\{ id: 'yaml', label: 'YAML' \}/);
  assert.match(editSrc, /fieldErrors/);

  // T-12: always-visible secrets hints in both Form and YAML views
  assert.match(tpl, /One NAME=value a line\. Not for secrets\./);
  assert.match(tpl, /env is not for secrets\./);

  // Designer Guardrail #2: workspace storage option enabled alongside scratch default
  assert.match(src, /Scratch space: empty at each start, up to 10 GiB/);
  assert.match(src, /value:\s*'workspace',\s*label:\s*'This workspace\\'s files'/);
  assert.doesNotMatch(src, /not on this Rancher yet/i);

  // Limits dock + phone disclosure
  assert.match(tpl, /Limits on this Rancher/);
  assert.match(tpl, /dev-hook-tool-limits-mobile/);
  assert.match(tpl, /dev-hook-tool-image-check/);
});

// ── LH5.3: Tools.vue, ToolStartModal.vue, WorkspaceTools.vue ────────────────────────────────────

test('LH5.3: Tools.vue adds "Your tools" (hidden at 0 tools, Guardrail #3) and ToolStartModal has zero Cancel (N4)', () => {
  const toolsSrc = read('pages/Tools.vue');
  const modalSrc = read('components/hooks/ToolStartModal.vue');
  const modalTpl = modalSrc.slice(modalSrc.indexOf('<template>'));

  assert.doesNotMatch(toolsSrc, /<style\b/i);
  assert.doesNotMatch(modalSrc, /<style\b/i);
  assert.match(toolsSrc, /v-if="userToolHooks\.length > 0"/);
  assert.match(toolsSrc, /Divider label="Your tools"/);
  assert.match(toolsSrc, /formatYourToolsSummary/);
  assert.match(toolsSrc, /latestAdminStopFor/);
  assert.match(toolsSrc, /Add 90 minutes/);

  assert.match(modalSrc, /The people you share \$\{ this\.workspace \} with can open it\./);
  assert.doesNotMatch(modalTpl, />\s*Cancel\s*</, 'ToolStartModal must have zero Cancel button per N4');
});

test('LH5.3: WorkspaceTools allows Viewers to open running u-* tools (D11, Guardrail #1) and admins to stop with reason', () => {
  const src = read('components/WorkspaceTools.vue');
  const tpl = src.slice(src.indexOf('<template>'));

  assert.doesNotMatch(src, /<style\b/i);
  // Designer Guardrail #1: Viewer gate checks runningUserTools when !ownerRemoved
  assert.match(src, /if \(this\.role === 'viewer'\)\s*\{\s*return this\.runningUserTools\.length > 0;/);
  assert.match(tpl, /workspace-tools-viewer-user-tools/);
  assert.match(tpl, /Running · \{\{ memberToolOwner\(ut\) \}\}'s tool/);
  assert.match(tpl, /Stop \{\{ memberToolTitle\(ut\) \}\}…/);
  assert.match(src, /adminStopUserTool/);
  assert.match(tpl, /confirm-label="Stop it"/);
  assert.doesNotMatch(tpl, /cancel-label/);
});

// ── LH5.4: Settings → Hooks, PersonSheet, InboxPanel, HooksMenu polish ──────────────────────────

test('LH5.4: HooksSettingsSection adds "Tools of people\'s own" controls matching design.md §8.1', () => {
  const src = read('components/settings/HooksSettingsSection.vue');

  assert.doesNotMatch(src, /<style\b/i);
  for (const required of [
    "Tools of people's own",
    'People can add tools',
    'Who may add them',
    'Nobody may add tools yet.',
    'Add someone',
    'Images tools may use',
    'Save images',
    'CPUs per tool',
    'Memory per tool',
    'Running at once, per person',
    'Longest run, in hours',
    'Save limits',
    'hooksToolsEnabled',
    'hooksToolsUsers',
    'hooksToolsImages',
    'hooksToolsLimits',
  ]) {
    assert.ok(src.includes(required), `HooksSettingsSection contains ${ required }`);
  }
  assert.ok(!src.includes('cancel-label'));
});

test('LH5.4: PersonSheet shows metadata-only runningInstances (S-6) and Stop it in <ws>… required-reason dialog', () => {
  const src = read('components/settings/PersonSheet.vue');

  assert.doesNotMatch(src, /<style\b/i);
  assert.match(src, /if \(kind === 'tool'\)\s*\{\s*return 'Tool';/);
  assert.match(src, /running for \$\{ running\.join\(', '\) \}/);
  assert.match(src, /Stop it in \$\{ ws \}…/);
  assert.match(src, /adminStopUserTool/);
  assert.match(src, /Stop \$\{ this\.personName \}'s \$\{ label \}\?/);
  assert.match(src, /confirmLabel:\s*'Stop it'/);
  assert.ok(!src.includes('hook.source'));
  assert.ok(!src.includes('hook.env'));
  assert.ok(!src.includes('hook.error'));
});

test('LH5.4: InboxPanel routes stop-tool open-tools action and HooksMenu H8 uses :mono="false" polish', () => {
  const inboxSrc = read('components/InboxPanel.vue');
  const menuSrc = read('components/HooksMenu.vue');

  assert.match(inboxSrc, /item\.action\?\.id === 'open-tools'/);
  assert.match(inboxSrc, /TOOLS_ROUTE/);
  assert.match(menuSrc, /<UiQuote>/);
});

// ── Hooks Agent-Prompt Tooltips (`hooks-prompt-tooltips.md`) ─────────────────────────────────────

test('LH5.5: hookPromptHelp returns exact copy for all 5 create kinds, all 4 edit kinds (with/without hookId), and fallbacks', () => {
  assert.deepEqual(HOOK_PROMPT_KINDS, ['hook', 'nav', 'page', 'chat', 'tool', 'module']);

  const createExpected = {
    hook: {
      label:  'Ask an agent to create a hook',
      intro:  'To create a new hook you can try',
      prompt: 'Create a hook that adds a release notes page at /notes and puts it in the bar',
      tag:    'new-hook',
    },
    nav: {
      label:  'Ask an agent about navigation',
      intro:  'To change your bar and menu you can try',
      prompt: 'Update my navigation hook to put Tools first in the bar and hide Dependabot',
      tag:    'hook-nav',
    },
    page: {
      label:  'Ask an agent to create a page hook',
      intro:  'To create a new page hook you can try',
      prompt: 'Create a page hook at /standup showing my open pull requests and recent workspaces',
      tag:    'new-hook-page',
    },
    chat: {
      label:  'Ask an agent to create a chat block',
      intro:  'To create a new chat block you can try',
      prompt: 'Create a chat block called diff-summary that renders a card of changed files with an Approve button',
      tag:    'new-hook-chat',
    },
    tool: {
      label:  'Ask an agent to create a tool hook',
      intro:  'To create a new tool hook you can try',
      prompt: 'Create a tool hook called docs using docker.io/library/nginx:alpine on port 80 that serves workspace files',
      tag:    'new-hook-tool',
    },
    module: {
      label:  'Ask an agent to create shared code',
      intro:  'To create shared code for your hooks you can try',
      prompt: 'Create a shared code hook called formatters that formats dates and badge labels for my pages',
      tag:    'new-hook-module',
    },
  };

  for (const kind of HOOK_PROMPT_KINDS) {
    const spec = hookPromptHelp({ kind, mode: 'create' });

    assert.equal(spec.label, createExpected[kind].label, `create ${ kind } label`);
    assert.equal(spec.intro, createExpected[kind].intro, `create ${ kind } intro`);
    assert.equal(spec.prompt, createExpected[kind].prompt, `create ${ kind } prompt`);
    assert.equal(spec.tag, createExpected[kind].tag, `create ${ kind } tag`);
    assert.ok(spec.what && typeof spec.what === 'string', `create ${ kind } what`);
  }

  // Fallback on unknown kind in create mode
  assert.deepEqual(hookPromptHelp({ kind: 'unknown', mode: 'create' }), hookPromptHelp({ kind: 'hook', mode: 'create' }));
  assert.deepEqual(hookPromptHelp(), hookPromptHelp({ kind: 'hook', mode: 'create' }));

  const editExpected = {
    nav: {
      label:  'Ask an agent to edit this navigation hook',
      intro:  'To edit this navigation hook you can try',
      prompt: 'Edit my navigation hook nav-main to rename or reorder entries in the bar',
    },
    page: {
      label:  'Ask an agent to edit this page hook',
      intro:  'To edit this page hook you can try',
      prompt: 'Edit my page hook standup to add a filter bar and refresh button',
    },
    tool: {
      label:  'Ask an agent to edit this tool hook',
      intro:  'To edit this tool hook you can try',
      prompt: 'Edit my tool hook docs to update its image or port settings',
    },
    module: {
      label:  'Ask an agent to edit this shared code hook',
      intro:  'To edit this shared code hook you can try',
      prompt: 'Edit my shared code hook formatters to add a helper function',
    },
  };
  const ids = { nav: 'nav-main', page: 'standup', tool: 'docs', module: 'formatters' };

  for (const kind of ['nav', 'page', 'tool', 'module']) {
    const withId = hookPromptHelp({ kind, mode: 'edit', hookId: `  ${ ids[kind] }  ` });

    assert.equal(withId.label, editExpected[kind].label, `edit ${ kind } label`);
    assert.equal(withId.intro, editExpected[kind].intro, `edit ${ kind } intro`);
    assert.equal(withId.prompt, editExpected[kind].prompt, `edit ${ kind } prompt`);
    assert.equal(withId.tag, `edit-hook-${ ids[kind] }`, `edit ${ kind } tag`);

    const withoutId = hookPromptHelp({ kind, mode: 'edit', hookId: '   ' });

    assert.equal(withoutId.tag, 'edit-hook', `edit ${ kind } empty hookId tag`);
    assert.ok(withoutId.prompt.includes('this hook'), `edit ${ kind } empty hookId prompt mentions this hook`);
    assert.ok(!withoutId.prompt.includes('this-hook'), `edit ${ kind } empty hookId prompt does not leak slug`);
  }

  // Fallback on unknown kind in edit mode
  const fallbackEdit = hookPromptHelp({ kind: 'unknown', mode: 'edit', hookId: 'custom' });

  assert.equal(fallbackEdit.tag, 'edit-hook-custom');
  assert.ok(fallbackEdit.label.includes('edit this hook'));
});

test('LH5.5: HookPromptHelp.vue uses HoverCard + UiIconButton + UiCopyText with zero <style>, zero raw HTML, and requireSetup guard', () => {
  const src = read('components/hooks/HookPromptHelp.vue');

  assert.doesNotMatch(src, /<style\b/i);
  assert.doesNotMatch(src, /<(?:div|span|button|a|p|input)\b/i);
  assert.doesNotMatch(src, /\btitle=/);
  assert.match(src, /<UiIconButton\b[\s\S]*?icon="icon-info"[\s\S]*?size="sm"/);
  assert.match(src, /:aria-expanded="card \? 'true' : 'false'"/);
  assert.match(src, /<HoverCard\b[\s\S]*?v-if="card"/);
  assert.match(src, /mixins:\s*\[hoverCard\]/);
  assert.match(src, /prompting an agent/);
  assert.match(src, /promptAgentWith\(this\.spec\.prompt,\s*this\.spec\.tag,\s*'Prompting an agent starts your coding agent\.'\)/);
  assert.match(read('overlay.ts'), /export async function promptAgentWith\([\s\S]*?requireSetup\(\['agent'\], why\)/);
  assert.match(src, /<UiCopyText\b[\s\S]*?mono[\s\S]*?label="Copy the prompt"/);
});

test('LH5.5: HookPromptHelp is wired in HooksPage, HookEditPage, and Tools with exact gating and testids', () => {
  const hooksPage = read('pages/HooksPage.vue');

  assert.match(hooksPage, /<HookPromptHelp[\s\S]*?kind="hook"[\s\S]*?testid="dev-hooks-empty-help"/);
  assert.match(hooksPage, /<HookPromptHelp[\s\S]*?kind="nav"[\s\S]*?testid="dev-hooks-help-nav"/);
  assert.match(hooksPage, /<HookPromptHelp[\s\S]*?kind="page"[\s\S]*?testid="dev-hooks-help-page"/);
  assert.match(hooksPage, /v-if="canAddTools"[\s\S]*?#badges[\s\S]*?<HookPromptHelp[\s\S]*?kind="tool"[\s\S]*?testid="dev-hooks-help-tool"/);
  assert.match(hooksPage, /<HookPromptHelp[\s\S]*?kind="module"[\s\S]*?testid="dev-hooks-help-module"/);

  const editPage = read('pages/HookEditPage.vue');

  assert.match(editPage, /<HookPromptHelp[\s\S]*?:kind="hook\.kind"[\s\S]*?mode="edit"[\s\S]*?:hook-id="hook\.id"[\s\S]*?testid="dev-hook-edit-help"/);

  const toolsPage = read('pages/Tools.vue');

  assert.match(toolsPage, /<Divider label="Your tools" \/>[\s\S]*?yourToolsSummary\.text[\s\S]*?<HookPromptHelp[\s\S]*?v-if="userToolsAccess\.allowed"[\s\S]*?kind="tool"[\s\S]*?mode="create"[\s\S]*?testid="dev-tools-your-help"/);
});

test('LH5.5: session-claude.md includes concise Live Hooks guidance for global agent prompts', () => {
  const src = read('seed/agent/session-claude.md');

  assert.match(src, /^## Live Hooks$/m);
  assert.ok(src.includes('$API/hooks/guide'));
  assert.ok(src.includes('/seed/hooks-cli.mjs'));
  assert.ok(src.includes('$API/me/hooks/'));
});
