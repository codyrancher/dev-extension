import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CHAT_BLOCK_MAX_BYTES,
  CHAT_BLOCK_MAX_PER_TURN,
  HOOK_ATTACHMENT_MAX_BYTES,
  HOOK_ATTACHMENT_MAX_COUNT,
  createHookConversationContext,
  hasWorkbenchFence,
  parseChatBlocks,
  sanitizeAttachmentFilename,
  validateHookAttachment,
  validateHookAttachments,
} from '../chat-blocks.mjs';
import {
  HOOK_API_MAJOR,
  HOOK_API_MINOR,
  HOOK_API_SURFACE_V1,
  HOOK_API_VERSION,
  createHookApi,
} from '../hooks/api-adapter.ts';
import {
  compileHookChat,
  createHookErrorBoundary,
} from '../hooks/runtime.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgDir = path.resolve(here, '..');

function readPkg(rel) {
  return fs.readFileSync(path.join(pkgDir, rel), 'utf8');
}

function fakeVue() {
  const errorHandlers = [];

  return {
    errorHandlers,
    h(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    ref(value) {
      return { value };
    },
    onErrorCaptured(cb) {
      errorHandlers.push(cb);
    },
    openBlock() {},
    createElementBlock(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    createElementVNode(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    createVNode(tag, props, children) {
      return { tag, props: props || {}, children };
    },
    resolveComponent(name) {
      return name;
    },
    toDisplayString(v) {
      return String(v ?? '');
    },
  };
}

// ── 1. Streaming block parser (`chat-blocks.mjs`) ────────────────────────────────────────────

test('chat-blocks: fast-path bypass when no workbench fence is present', () => {
  let renderCalls = 0;
  const render = (s) => {
    renderCalls++;

    return `<md>${ s }</md>`;
  };

  assert.equal(hasWorkbenchFence('Hello world\n```json\n{"a":1}\n```'), false);
  assert.equal(hasWorkbenchFence('```workbench:mock-review\n{}\n```'), true);
  assert.equal(hasWorkbenchFence('````workbench:mock-review\n{}\n````'), true);

  const empty = parseChatBlocks('', render);

  assert.deepEqual(empty, []);
  assert.equal(renderCalls, 0);

  const segs = parseChatBlocks('Plain markdown with ```js\nconst x = 1;\n```', render, { turnKey: 't1' });

  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'markdown');
  assert.equal(segs[0].key, 't1:md:0');
  assert.equal(renderCalls, 1);
});

test('chat-blocks: parses single and multiple workbench:<sigil> blocks with surrounding markdown', () => {
  const md = [
    'Before text.',
    '',
    '```workbench:mock-review',
    '{"title":"Header","mocks":[{"id":"a","label":"Option A"}]}',
    '```',
    '',
    'Middle text.',
    '',
    '```workbench:diff-card',
    '{"files":3}',
    '```',
    '',
    'After text.',
  ].join('\n');

  const segs = parseChatBlocks(md, (s) => `<p>${ s }</p>`, { turnKey: 'turn-42' });

  assert.equal(segs.length, 5);
  assert.equal(segs[0].kind, 'markdown');
  assert.equal(segs[0].key, 'turn-42:md:0');
  assert.equal(segs[1].kind, 'hook');
  assert.equal(segs[1].key, 'turn-42:hook:1:mock-review');
  assert.equal(segs[1].sigil, 'mock-review');
  assert.equal(segs[1].complete, true);
  assert.deepEqual(segs[1].args, { title: 'Header', mocks: [{ id: 'a', label: 'Option A' }] });
  assert.equal(segs[1].parseError, undefined);
  assert.equal(segs[2].kind, 'markdown');
  assert.equal(segs[3].kind, 'hook');
  assert.equal(segs[3].sigil, 'diff-card');
  assert.deepEqual(segs[3].args, { files: 3 });
  assert.equal(segs[4].kind, 'markdown');
});

test('chat-blocks: supports 4+ backtick fences containing triple-backtick code payloads', () => {
  const md = [
    '````workbench:code-card',
    '{"snippet":"```js\\nconsole.log(1);\\n```"}',
    '````',
  ].join('\n');

  const segs = parseChatBlocks(md, (s) => s, { turnKey: 't4' });

  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'hook');
  assert.equal(segs[0].sigil, 'code-card');
  assert.equal(segs[0].complete, true);
  assert.equal(segs[0].args.snippet, '```js\nconsole.log(1);\n```');
});

test('chat-blocks: ignores workbench:<sigil> examples nested inside a regular fenced code block', () => {
  const md = [
    'Here is an example:',
    '````markdown',
    '```workbench:mock-review',
    '{"title":"Example"}',
    '```',
    '````',
  ].join('\n');

  const segs = parseChatBlocks(md, (s) => s, { turnKey: 'tnest' });

  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'markdown');
  assert.ok(segs[0].markdown.includes('workbench:mock-review'));
});

test('chat-blocks: marks unclosed streaming fence complete:false without JSON.parse error', () => {
  const md = [
    'Generating mocks...',
    '```workbench:mock-review',
    '{"title":"In progress", "mocks": [{"id": "a"',
  ].join('\n');

  const segs = parseChatBlocks(md, (s) => s, { turnKey: 'tstream' });

  assert.equal(segs.length, 2);
  assert.equal(segs[1].kind, 'hook');
  assert.equal(segs[1].complete, false);
  assert.equal(segs[1].args, null);
  assert.equal(segs[1].parseError, undefined);
});

test('chat-blocks: captures parseError on closed fence with invalid JSON', () => {
  const md = [
    '```workbench:mock-review',
    '{not valid json}',
    '```',
  ].join('\n');

  const segs = parseChatBlocks(md, (s) => `<pre>${ s }</pre>`, { turnKey: 'tbad' });

  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'hook');
  assert.equal(segs[0].complete, true);
  assert.equal(segs[0].args, null);
  assert.ok(typeof segs[0].parseError === 'string' && segs[0].parseError.length > 0);
  assert.ok(segs[0].rawHtml.includes('{not valid json}'));
});

test('chat-blocks: enforces 128 KiB payload cap without parsing oversized JSON', () => {
  const big = JSON.stringify({ data: 'x'.repeat(CHAT_BLOCK_MAX_BYTES + 100) });
  const md = `\`\`\`workbench:mock-review\n${ big }\n\`\`\``;
  const segs = parseChatBlocks(md, (s) => s, { turnKey: 'tbig' });

  assert.equal(segs.length, 1);
  assert.equal(segs[0].kind, 'hook');
  assert.equal(segs[0].oversized, true);
  assert.equal(segs[0].args, null);
  assert.ok(segs[0].bytes > CHAT_BLOCK_MAX_BYTES);
});

test('chat-blocks: enforces max 10 hook blocks per turn', () => {
  const blocks = [];

  for (let i = 0; i < CHAT_BLOCK_MAX_PER_TURN + 3; i++) {
    blocks.push(`\`\`\`workbench:card-item\n{"n":${ i }}\n\`\`\``);
  }
  const segs = parseChatBlocks(blocks.join('\n\n'), (s) => s, { turnKey: 'tlim' });
  const active = segs.filter((s) => s.kind === 'hook' && !s.limitExceeded);
  const skipped = segs.filter((s) => s.kind === 'hook' && s.limitExceeded);

  assert.equal(active.length, CHAT_BLOCK_MAX_PER_TURN);
  assert.equal(skipped.length, 3);
  assert.equal(skipped[0].args, null);
});

// ── 2. Runtime & @workbench/hooks v1.1 contract ──────────────────────────────────────────────

test('hooks v1.1: api-adapter bumps version to 1.1 and surface.d.ts exports conversation types', () => {
  assert.equal(HOOK_API_MAJOR, 1);
  assert.equal(HOOK_API_MINOR, 1);
  assert.equal(HOOK_API_VERSION, '1.1');
  assert.equal(HOOK_API_SURFACE_V1.version, '1.1');
  assert.equal(createHookApi().version, '1.1');

  const dts = readPkg('hooks/surface.d.ts');

  for (const typeName of [
    'HookConversationContext',
    'HookConversationAttachment',
    'HookConversationSendOptions',
    'HookConversationModalOptions',
    'HookChatTurnMeta',
    'HookChatProps',
    'HookChatDescriptor',
  ]) {
    assert.ok(dts.includes(`interface ${ typeName }`), `surface.d.ts missing ${ typeName }`);
  }
});

test('hooks runtime: compileHookChat auto-registers api.ui, scopes CSS, and honors supportsStreaming', () => {
  const vue = fakeVue();
  const FakeUiCard = { name: 'FakeUiCard' };
  const CustomBtn = { name: 'CustomBtn' };
  const api = createHookApi({
    vue,
    ui: { Card: FakeUiCard, UiButton: { name: 'StockBtn' } },
  });

  const compiled = compileHookChat({
    id:     'mock-review',
    kind:   'chat',
    sigil:  'mock-review',
    title:  'Mock Review',
    source: [
      '<template><Card><div>{{ args.title }}</div></Card></template>',
      '<script>',
      'export default {',
      '  name: "MockReview",',
      '  supportsStreaming: true,',
      '  props: ["args", "conversation"],',
      '  components: { UiButton: { name: "CustomBtn" } },',
      '};',
      '</script>',
      '<style>.grid { display: grid; }</style>',
    ].join('\n'),
  }, { vue, api });

  assert.equal(compiled.supportsStreaming, true);
  assert.equal(compiled.unstable, false);
  assert.ok(compiled.scopedCss.includes('[data-hook-scope="mock-review"] .grid'));
  assert.equal(compiled.rawComponent.components.Card, FakeUiCard);
  assert.equal(compiled.rawComponent.components.UiButton.name, CustomBtn.name);
  assert.equal(typeof compiled.rawComponent.render, 'function');
});

test('hooks runtime: createHookErrorBoundary isolates runtime throws and invokes onBlockError', () => {
  const vue = fakeVue();
  const hookErrors = [];
  const blockErrors = [];
  const inner = { name: 'BrokenBlock' };

  const boundary = createHookErrorBoundary(inner, {
    hookId:  'broken-chat',
    vue,
    onError: (err, info) => hookErrors.push({ message: err.message, info }),
  });

  const renderFn = boundary.setup({}, {
    attrs: {
      args:         { a: 1 },
      onBlockError: (err, info) => blockErrors.push({ message: err.message, info }),
    },
  });

  const beforeThrow = renderFn();

  assert.equal(beforeThrow.props['data-hook-scope'], 'broken-chat');
  assert.equal(beforeThrow.children[0].tag, inner);
  assert.equal('onBlockError' in beforeThrow.children[0].props, false);

  assert.equal(vue.errorHandlers.length, 1);
  const stopProp = vue.errorHandlers[0](new Error('boom in render'), null, 'render');

  assert.equal(stopProp, false);
  assert.equal(hookErrors.length, 1);
  assert.equal(hookErrors[0].message, 'boom in render');
  assert.equal(blockErrors.length, 1);
  assert.equal(blockErrors[0].message, 'boom in render');

  const afterThrow = renderFn();

  assert.equal(afterThrow.children[0], null);
});

// ── 3. Conversation context & attachment guardrails ──────────────────────────────────────────

test('conversation handle: send() throws without direct user gesture or visit gate', async() => {
  let sentCount = 0;
  const ctxNoGesture = createHookConversationContext({
    id:           'p-ws-1',
    workspace:    'ws',
    cli:          'claude',
    isBusy:       () => false,
    isUserActive: () => false,
    visitGate:    { visited: () => true },
    sendMessage:  async() => {
      sentCount++;

      return true;
    },
  });

  await assert.rejects(
    () => ctxNoGesture.send('hello'),
    /requires a direct user action/,
  );
  assert.equal(sentCount, 0);

  const ctxNoVisit = createHookConversationContext({
    id:           'p-ws-1',
    workspace:    'ws',
    cli:          'claude',
    isUserActive: () => true,
    visitGate:    { visited: () => false },
    sendMessage:  async() => {
      sentCount++;

      return true;
    },
  });

  await assert.rejects(
    () => ctxNoVisit.send('hello'),
    /requires a direct user action/,
  );
  assert.equal(sentCount, 0);
});

test('conversation handle: validates attachment count, 5 MiB limit, MIME allowlist, and filename sanitization', () => {
  const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const json = new Blob(['{"ok":true}'], { type: 'application/json' });
  const svg = new Blob(['<svg/>'], { type: 'image/svg+xml' });
  const inferredYaml = new Blob(['a: 1\n'], { type: '' });

  assert.equal(validateHookAttachment(png, 'mock.png').isImage, true);
  assert.equal(validateHookAttachment(json, 'data.json').isImage, false);
  assert.equal(validateHookAttachment(svg, 'diagram.svg').mime, 'image/svg+xml');
  assert.equal(validateHookAttachment(inferredYaml, 'config.yaml').mime, 'application/yaml');

  // > 4 attachments rejected
  assert.throws(
    () => validateHookAttachments(Array.from({ length: HOOK_ATTACHMENT_MAX_COUNT + 1 }, () => ({ blob: png }))),
    /At most 4 attachments/,
  );

  // > 5 MiB rejected
  assert.throws(
    () => validateHookAttachment({ size: HOOK_ATTACHMENT_MAX_BYTES + 1, type: 'text/plain' }, 'huge.txt'),
    /5 MiB limit/,
  );

  // Empty rejected
  assert.throws(
    () => validateHookAttachment({ size: 0, type: 'image/png' }, 'empty.png'),
    /empty/i,
  );

  // Disallowed MIME rejected
  assert.throws(
    () => validateHookAttachment({ size: 64, type: 'text/html' }, 'evil.html'),
    /not supported/,
  );

  const safe = sanitizeAttachmentFilename('../../my weird file (1).png', 'image/png', new Date('2026-12-13T10:00:00.000Z'));

  assert.match(safe, /^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.[a-z0-9]{1,10}$/);
  assert.ok(safe.endsWith('.png'));
});

test('conversation handle: send() uploads attachments, appends paths, supports draftOnly, and exposes reactive busy', async() => {
  let busy = false;
  const uploaded = [];
  const sent = [];

  const ctx = createHookConversationContext({
    getId:            () => 'p-demo-1',
    getWorkspace:     () => 'demo',
    getCli:           () => 'claude',
    isBusy:           () => busy,
    isUserActive:     () => true,
    visitGate:        { visited: () => true },
    uploadAttachment: async(_blob, safeName, meta) => {
      uploaded.push({ safeName, isImage: meta.isImage });

      return { path: `/workspace/.images/p-demo-1/${ safeName }`, url: 'blob:test' };
    },
    sendMessage: async(text, opts) => {
      sent.push({ text, opts });

      return true;
    },
    readFileUrl: async(p) => `data:image/png;base64,${ p }`,
    openModal:   async(opts) => ({ closedTitle: opts.title }),
  });

  assert.equal(ctx.id, 'p-demo-1');
  assert.equal(ctx.workspace, 'demo');
  assert.equal(ctx.cli, 'claude');
  assert.equal(ctx.busy, false);
  busy = true;
  assert.equal(ctx.busy, true);

  const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
  const res = await ctx.send('Feedback on Option B', {
    attachments: [{ blob: png, filename: 'annotated-b.png' }],
    draftOnly:   true,
  });

  assert.equal(res.ok, true);
  assert.equal(res.paths.length, 1);
  assert.ok(res.paths[0].startsWith('/workspace/.images/p-demo-1/'));
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0].isImage, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].opts.draftOnly, true);
  assert.ok(sent[0].text.includes('Feedback on Option B'));
  assert.ok(sent[0].text.includes(res.paths[0]));

  assert.equal(await ctx.readFileUrl('/workspace/artifacts/a.png'), 'data:image/png;base64,/workspace/artifacts/a.png');
  assert.deepEqual(await ctx.openModal({ title: 'Annotate', component: {} }), { closedTitle: 'Annotate' });
});

// ── 4. Wiring, lazy loading (R-1), chunked upload, and UI architecture checks ────────────────

test('loader, conversations, and chat host wiring preserve R-1 lazy loading and N4 modal contract', () => {
  const loaderSrc = readPkg('hooks/loader.ts');

  assert.ok(loaderSrc.includes('import(/* webpackChunkName: "hooks-runtime" */ \'./runtime\')'), 'hooks/loader.ts must keep runtime dynamically imported');
  assert.ok(loaderSrc.includes('export function resolveChatHookBySigil'), 'hooks/loader.ts must export resolveChatHookBySigil');
  assert.ok(loaderSrc.includes('export function activeChatHooks'), 'hooks/loader.ts must export activeChatHooks');
  assert.ok(loaderSrc.includes('chatHookRenderKeys'), 'hooks/loader.ts must track per-sigil render keys for targeted remount');
  assert.ok(loaderSrc.includes('lastWorkingChatHooks'), 'hooks/loader.ts must keep last-working chat hook fallback');

  const convsSrc = readPkg('conversations.ts');

  assert.ok(convsSrc.includes('export async function writeConversationAttachment'), 'conversations.ts must export writeConversationAttachment');
  assert.ok(convsSrc.includes('offset: String(chunk.offset), final: chunk.final ? \'1\' : \'0\''), 'writeConversationImage/Attachment must chunk with offset and final params');

  const chatConvSrc = readPkg('chat-conversation.ts');

  assert.ok(chatConvSrc.includes('function hookContext('), 'chat-conversation.ts must expose hookContext');
  assert.ok(chatConvSrc.includes('connectionLooksSecret'), 'chat-conversation.ts must keep connectionLooksSecret protection');

  const blockSrc = readPkg('components/chat/ChatHookBlock.vue');

  assert.equal(/<style\b/i.test(blockSrc), false, 'ChatHookBlock.vue must not contain any style block');
  assert.ok(blockSrc.includes('Loading {{ hookTitle }}…'));
  assert.ok(blockSrc.includes('Show raw block'));
  assert.ok(blockSrc.includes('UiSplitButton'));
  assert.ok(blockSrc.includes('UiStatusLine'));

  const modalSrc = readPkg('components/chat/ChatHookModalHost.vue');
  const modalTpl = modalSrc.slice(modalSrc.indexOf('<template>'));

  assert.equal(/<style\b/i.test(modalSrc), false, 'ChatHookModalHost.vue must not contain any style block');
  assert.equal(/\bCancel\b/i.test(modalTpl), false, 'ChatHookModalHost.vue template must have zero Cancel buttons (N4)');
  assert.ok(modalSrc.includes("sm:   'auto'"));
  assert.ok(modalSrc.includes("md:   'medium'"));
  assert.ok(modalSrc.includes("lg:   'wide'"));
  assert.ok(modalSrc.includes("full: 'large'"));
  assert.ok(modalSrc.includes('wrapHookModalComponent'));

  const paneSrc = readPkg('components/ChatPane.vue');

  assert.ok(paneSrc.includes('ChatHookBlock'), 'ChatPane.vue must wire ChatHookBlock');
  assert.ok(paneSrc.includes('ChatHookModalHost'), 'ChatPane.vue must host ChatHookModalHost');
  assert.ok(paneSrc.includes('hasActiveChatHooks()') && paneSrc.includes('hasWorkbenchFence('), 'ChatPane.vue must fast-path when no chat hooks or fences are present');

  const turnSrc = readPkg('components/chat/ChatTurn.vue');

  assert.ok(turnSrc.includes('ChatHookBlock'), 'ChatTurn.vue must wire ChatHookBlock');
  assert.ok(turnSrc.includes('hasActiveChatHooks()') && turnSrc.includes('hasWorkbenchFence('), 'ChatTurn.vue must fast-path when no chat hooks or fences are present');
});
