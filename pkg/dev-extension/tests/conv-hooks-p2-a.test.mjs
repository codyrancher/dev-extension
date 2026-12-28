import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  chatContextBudgetNotice,
  chatHookInjectLabel,
  chatHookSigilChip,
  hookDeleteCopy,
  hookKindLabel,
} from '../hooks/ui-state.mjs';
import {
  hooksValidateHook,
} from '../dev-api/hooks-validate.mjs';
import {
  createHookApi,
} from '../hooks/api-adapter.ts';
import {
  compileHook,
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

test('P2-A: ui-state helpers say a chat hook\'s sigil, its sharing, the budget notice and its delete copy', () => {
  assert.equal(hookKindLabel('chat'), 'Chat block');
  assert.equal(chatHookSigilChip('mock-review'), 'workbench:mock-review');
  assert.equal(chatHookInjectLabel('auto'), 'Shared with agents');
  assert.equal(chatHookInjectLabel('manual'), 'Manual only');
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
