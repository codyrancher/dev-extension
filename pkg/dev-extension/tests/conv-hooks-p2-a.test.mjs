import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHAT_HOOK_TEMPLATES,
  createPreviewConversation,
  getChatHookTemplate,
} from '../hooks/chat-templates.mjs';
import {
  CHAT_HOOK_CONTEXT_BUDGET_BYTES,
  CHAT_HOOK_CONTEXT_MAX_BYTES,
  chatContextBudgetNotice,
  chatContextBudgetStatus,
  chatHookAgentsFact,
  chatHookInjectLabel,
  chatHookSigilChip,
  chatHookStarter,
  groupHooksBySection,
  hookDeleteCopy,
  hookKindLabel,
  hookStarterTemplate,
  utf8ByteLength,
} from '../hooks/ui-state.mjs';
import {
  hooksValidateHook,
} from '../dev-api/hooks-validate.mjs';
import {
  createHookApi,
} from '../hooks/api-adapter.ts';
import {
  compileHookChat,
} from '../hooks/runtime.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');

function readPkg(rel) {
  return fs.readFileSync(path.join(pkgDir, rel), 'utf8');
}

function fakeVue() {
  return {
    h(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    ref(value) {
      return { value };
    },
    onErrorCaptured() {},
    openBlock() {},
    createElementBlock(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    createBlock(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    createVNode(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    createElementVNode(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    createTextVNode(text) {
      return { text };
    },
    createCommentVNode(text) {
      return { comment: text };
    },
    resolveComponent(name) {
      return name;
    },
    withCtx(fn) {
      return fn;
    },
    renderList(list, fn) {
      return Array.isArray(list) ? list.map(fn) : [];
    },
    toDisplayString(v) {
      return String(v ?? '');
    },
    Fragment: Symbol('Fragment'),
  };
}

const fakeUi = {
  Card:          { name: 'Card' },
  Stack:         { name: 'Stack' },
  Row:           { name: 'Row' },
  Grid:          { name: 'Grid' },
  Box:           { name: 'Box' },
  Spacer:        { name: 'Spacer' },
  UiHeading:     { name: 'UiHeading' },
  UiText:        { name: 'UiText' },
  UiBadge:       { name: 'UiBadge' },
  UiButton:      { name: 'UiButton' },
  UiSplitButton: { name: 'UiSplitButton' },
  UiImage:       { name: 'UiImage' },
  UiSkeleton:    { name: 'UiSkeleton' },
  UiStatusLine:  { name: 'UiStatusLine' },
  UiSegmented:   { name: 'UiSegmented' },
  UiField:       { name: 'UiField' },
  UiTextarea:    { name: 'UiTextarea' },
};

test('P2-A: chat-templates exports basic-card and mock-review with valid schemas and lookup', () => {
  assert.equal(CHAT_HOOK_TEMPLATES.length, 2);
  const basic = getChatHookTemplate('basic-card');
  const blankAlias = getChatHookTemplate('blank');
  const fallback = getChatHookTemplate('nonexistent');
  const mock = getChatHookTemplate('mock-review');

  assert.equal(basic.id, 'basic-card');
  assert.equal(basic.label, 'Blank chat block');
  assert.equal(blankAlias.id, 'basic-card');
  assert.equal(fallback.id, 'basic-card');
  assert.equal(mock.id, 'mock-review');
  assert.equal(mock.label, 'Mock review & annotate');

  for (const tpl of CHAT_HOOK_TEMPLATES) {
    assert.ok(tpl.defaultSigil, `${ tpl.id } has defaultSigil`);
    assert.ok(tpl.defaultTitle, `${ tpl.id } has defaultTitle`);
    assert.ok(tpl.defaultContext.includes(`workbench:${ tpl.defaultSigil }`), `${ tpl.id } context mentions workbench:${ tpl.defaultSigil }`);
    assert.ok(utf8ByteLength(tpl.defaultContext) <= CHAT_HOOK_CONTEXT_MAX_BYTES, `${ tpl.id } context <= 4 KiB`);
    assert.ok(tpl.sampleArgs && typeof tpl.sampleArgs === 'object', `${ tpl.id } has sampleArgs object`);
    assert.doesNotThrow(() => JSON.stringify(tpl.sampleArgs), `${ tpl.id } sampleArgs is JSON-serializable`);

    const validation = hooksValidateHook({
      id:            tpl.defaultSigil,
      kind:          'chat',
      sigil:         tpl.defaultSigil,
      title:         tpl.defaultTitle,
      description:   tpl.defaultDescription,
      context:       tpl.defaultContext,
      injectContext: 'auto',
      source:        tpl.source,
    });

    assert.equal(validation.ok, true, `${ tpl.id } passes hooksValidateHook: ${ (validation.errors || []).join('; ') }`);
  }
});

test('P2-A: both basic-card and mock-review compile cleanly through compileHookChat', () => {
  const vue = fakeVue();
  const api = createHookApi({ vue, ui: fakeUi });

  for (const tpl of CHAT_HOOK_TEMPLATES) {
    const compiled = compileHookChat(
      {
        id:            tpl.defaultSigil,
        kind:          'chat',
        sigil:         tpl.defaultSigil,
        title:         tpl.defaultTitle,
        description:   tpl.defaultDescription,
        context:       tpl.defaultContext,
        injectContext: 'auto',
        source:        tpl.source,
      },
      { vue, api },
    );

    assert.ok(compiled.component, `${ tpl.id } produces wrapped component`);
    assert.equal(typeof compiled.rawComponent.render, 'function', `${ tpl.id } compiles template render fn`);
    assert.equal(compiled.unstable, false, `${ tpl.id } is not unstable`);
    assert.ok(compiled.rawComponent.components?.Card, `${ tpl.id } auto-registers api.ui components`);
  }
});

test('P2-A: mock-review flagship template includes canvas annotation, split button, and zero Cancel button', () => {
  const mock = getChatHookTemplate('mock-review');

  assert.ok(Array.isArray(mock.sampleArgs.mocks) && mock.sampleArgs.mocks.length >= 2);
  for (const m of mock.sampleArgs.mocks) {
    assert.match(m.src, /^data:image\/svg\+xml/, 'sampleArgs uses inline SVG data URI for immediate preview');
  }
  for (const token of [
    'UiSplitButton',
    'Annotate',
    'Approve this option',
    'conversation.openModal',
    'conversation.readFileUrl',
    'conversation.send',
    'canvas.toBlob',
    'Red',
    'Blue',
    'Yellow',
    'Green',
    'Undo',
    'Clear',
    'Feedback',
    'Send feedback',
    'touch-action: none',
  ]) {
    assert.ok(mock.source.includes(token), `mock-review source includes ${ token }`);
  }
  assert.doesNotMatch(mock.source, /['"]Cancel['"]/, 'mock-review modal has zero Cancel button (N4)');
});

test('P2-A: ui-state helpers support chat section grouping, budget readouts, starters, and delete copy', () => {
  const grouped = groupHooksBySection([
    { id: 'nav', kind: 'nav' },
    { id: 'home', kind: 'page', title: 'Home' },
    { id: 'mock-review', kind: 'chat', sigil: 'mock-review', title: 'Mock review & annotate' },
    { id: 'helper', kind: 'module' },
    { id: 'nb', kind: 'tool', title: 'Notebook' },
  ]);

  assert.equal(grouped.nav?.id, 'nav');
  assert.equal(grouped.pages.length, 1);
  assert.equal(grouped.chat.length, 1);
  assert.equal(grouped.chat[0].sigil, 'mock-review');
  assert.equal(grouped.tools.length, 1);
  assert.equal(grouped.modules.length, 1);

  assert.equal(hookKindLabel('chat'), 'Chat block');
  assert.equal(chatHookSigilChip('mock-review'), 'workbench:mock-review');
  assert.equal(chatHookInjectLabel('auto'), 'Shared with agents');
  assert.equal(chatHookInjectLabel('manual'), 'Manual only');
  assert.equal(chatHookAgentsFact('auto'), 'Shared');
  assert.equal(chatHookAgentsFact('manual'), 'Manual');

  // Positional and object-form hookStarterTemplate
  const bundle = hookStarterTemplate('chat', 'mock-review');

  assert.equal(bundle.sigil, 'mock-review');
  assert.equal(bundle.title, 'Mock review & annotate');
  assert.ok(bundle.source.includes('MockReviewBlock'));
  assert.ok(bundle.sampleArgs && Array.isArray(bundle.sampleArgs.mocks));

  const bundle2 = chatHookStarter('basic-card');

  assert.equal(bundle2.sigil, 'status-card');

  const sourceOnly = hookStarterTemplate({ kind: 'chat', templateId: 'mock-review' });

  assert.equal(typeof sourceOnly, 'string');
  assert.equal(sourceOnly, bundle.source);

  // Budget status (4 KiB per hook, 16 KiB combined)
  const okBudget = chatContextBudgetStatus({ context: 'a'.repeat(1024), totalBytes: 2048 });

  assert.equal(okBudget.overHookLimit, false);
  assert.equal(okBudget.overTotalBudget, false);
  assert.equal(okBudget.hookErrorText, '');
  assert.equal(okBudget.totalWarnText, '');
  assert.match(okBudget.summaryText, /1 KiB \/ 4 KiB/);
  assert.match(okBudget.summaryText, /2 \/ 16 KiB/);

  const overBudget = chatContextBudgetStatus({
    context:    'x'.repeat(CHAT_HOOK_CONTEXT_MAX_BYTES + 10),
    totalBytes: CHAT_HOOK_CONTEXT_BUDGET_BYTES + 1024,
  });

  assert.equal(overBudget.overHookLimit, true);
  assert.equal(overBudget.overTotalBudget, true);
  assert.match(overBudget.hookErrorText, /4 KiB limit/);
  assert.match(overBudget.totalWarnText, /16 KiB limit/);

  assert.deepEqual(chatContextBudgetNotice({ truncated: false, bytes: 1000, budget: 16384 }), { warn: false, text: '' });
  const notice = chatContextBudgetNotice({ truncated: true, bytes: 18000, budget: 16384 });

  assert.equal(notice.warn, true);
  assert.match(notice.text, /16 KiB/);

  // Kind-specific delete copy
  const del = hookDeleteCopy({ id: 'mock-review', kind: 'chat', sigil: 'mock-review', title: 'Mock review & annotate' });

  assert.equal(del.title, 'Delete Mock review & annotate?');
  assert.match(del.message, /workbench:mock-review/);
  assert.match(del.message, /plain code blocks/);
  assert.equal(del.confirmLabel, 'Delete');
});

test('P2-A: preview.ts wires compileHookChat and createPreviewConversation safely', async () => {
  const previewSrc = readPkg('hooks/preview.ts');

  for (const token of [
    'compileHookChat',
    'createPreviewConversation',
    "draft.kind === 'chat'",
    'previewConversation',
    'sampleArgs',
    'onPreviewAction',
    'onPreviewModal',
    'preview-${ draft.id }',
  ]) {
    assert.ok(previewSrc.includes(token), `hooks/preview.ts includes ${ token }`);
  }

  // Test preview-safe conversation methods directly
  const events = [];
  const conv = createPreviewConversation({
    workspace:       'ws-1',
    hookId:          'preview-mock-review',
    hookTitle:       'Mock review & annotate',
    onPreviewAction: (a) => events.push(a),
    onPreviewModal:  async (m) => ({ opened: m.title, hookId: m.hookId }),
  });

  assert.equal(conv.id, 'preview');
  assert.equal(conv.busy, false);

  const blob = new Blob(['png-bytes'], { type: 'image/png' });
  const sendRes = await conv.send('Feedback on Option A', {
    attachments: [{ blob, filename: 'annotated-compact.png' }],
  });

  assert.equal(sendRes.ok, true);
  assert.deepEqual(sendRes.paths, ['/workspace/.images/preview/annotated-compact.png']);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'send');
  assert.equal(events[0].text, 'Feedback on Option A');
  assert.equal(events[0].attachments[0].filename, 'annotated-compact.png');
  assert.equal(events[0].attachments[0].size, 9);

  const upRes = await conv.uploadAttachment(blob, 'sketch.png');

  assert.equal(upRes.path, '/workspace/.images/preview/sketch.png');
  assert.equal(events.length, 2);
  assert.equal(events[1].kind, 'upload');

  assert.equal(await conv.readFileUrl('data:image/png;base64,AA=='), 'data:image/png;base64,AA==');
  assert.equal(await conv.readFileUrl('https://example.com/a.png'), 'https://example.com/a.png');
  const podPlaceholder = await conv.readFileUrl('/workspace/artifacts/mock-a.png');

  assert.match(podPlaceholder, /^data:image\/svg\+xml/);
  assert.ok(decodeURIComponent(podPlaceholder).includes('mock-a.png'));

  const modalRes = await conv.openModal({ title: 'Annotate: Option A', size: 'lg', component: { name: 'Dummy' } });

  assert.deepEqual(modalRes, { opened: 'Annotate: Option A', hookId: 'preview-mock-review' });
});

test('P2-A: UiCodeEditor accepts language="json" and api.ts exposes getMyHooksContext & chat fields', () => {
  const editorSrc = readPkg('ui/base/UiCodeEditor.vue');

  assert.match(editorSrc, /'json'/);
  assert.match(editorSrc, /validator:/);
  assert.match(editorSrc, /normalizedLanguage/);

  const apiSrc = readPkg('api-hooks.ts');

  assert.match(apiSrc, /export async function getMyHooksContext\(/);
  assert.match(apiSrc, /\/me\/hooks\/context/);
  assert.match(apiSrc, /sigil\?:/);
  assert.match(apiSrc, /description\?:/);
  assert.match(apiSrc, /context\?:/);
  assert.match(apiSrc, /injectContext\?:/);
});
