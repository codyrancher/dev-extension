// A plan's or a permission's record opens to what was approved or allowed (QH3; surprise 14 on 10025). UiDisclosure is
// controlled: its body is drawn only while `open` is bound true, and its head only asks for the change. So the record
// keeps its own open state, shut to begin with. ChatAskRecord is compiled from its .vue file and mounted in a DOM with
// the real UiDisclosure, and its head is pressed as a pointer presses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { parse, compileScript, compileTemplate } from '@vue/compiler-sfc';

import { read } from './chat-p1-page-rig.mjs';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const dom = new JSDOM('<!doctype html><html><body></body></html>');

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Element = dom.window.Element;
globalThis.SVGElement = dom.window.SVGElement;

const Vue = await import('vue');
const { h, createApp, nextTick } = Vue;

/** UiDisclosure.vue as the page builds it: its options and its compiled template. */
function disclosure() {
  const { descriptor } = parse(read('ui/base/UiDisclosure.vue'), { filename: 'UiDisclosure.vue' });
  // eslint-disable-next-line no-new-func
  const component = new Function(descriptor.script.content.replace('export default', 'return'))();
  const { code, errors } = compileTemplate({
    source: descriptor.template.content, filename: 'UiDisclosure.vue', id: 'ui-disclosure', compilerOptions: { mode: 'function' },
  });

  assert.deepEqual(errors, [], 'UiDisclosure.vue compiles');
  // eslint-disable-next-line no-new-func
  component.render = new Function('Vue', code)(Vue);

  return component;
}

/** A ui/ stand-in that draws its slots, keeping its test ids. */
const plain = (name) => ({
  name,
  inheritAttrs: false,
  render() {
    const attrs = { 'data-ui': name };

    for (const [key, value] of Object.entries(this.$attrs)) {
      if (/^data-/.test(key)) {
        attrs[key] = value;
      }
    }

    // UiRichText draws the HTML it is handed.
    if (typeof this.$attrs.html === 'string') {
      attrs.innerHTML = this.$attrs.html;
    }

    return h('div', attrs, Object.values(this.$slots).map((fn) => fn()).flat());
  },
});

/** `<script setup lang="ts">` ChatAskRecord as the build compiles it, its imports handed in. */
function record() {
  const file = 'components/chat/ChatAskRecord.vue';
  const { descriptor } = parse(read(file), { filename: path.basename(file), sourceMap: false });
  const script = compileScript(descriptor, {
    id: 'ask-record', inlineTemplate: true, isProd: true, genDefaultAs: '_sfc_main',
  });
  let code = ts.transpileModule(`${ script.content }\nexport default _sfc_main;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  code = code.replace(/^import\s+([\s\S]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, what, from) => `const ${ what.replace(/\s+as\s+/g, ': ') } = __dep(${ JSON.stringify(from) });`)
    .replace('export default _sfc_main;', 'return _sfc_main;');
  const UiDisclosure = disclosure();
  const deps = {
    vue:           Vue,
    '../../ui':    new Proxy({}, { get: (_, name) => (name === 'UiDisclosure' ? UiDisclosure : plain(String(name))) }),
    '../../chat':  { renderMarkdown: (t) => `<p>${ t }</p>` },
  };

  // eslint-disable-next-line no-new-func
  return new Function('__dep', code)((from) => {
    if (!(from in deps)) {
      throw new Error(`ChatAskRecord imports ${ from }`);
    }

    return deps[from];
  });
}

const ChatAskRecord = record();

function mount(records) {
  const host = document.createElement('div');

  document.body.appendChild(host);
  const app = createApp({ render: () => records.map((r) => h(ChatAskRecord, { record: r, key: r.key })) });

  app.mount(host);

  return { host, unmount: () => app.unmount() };
}

const plan = {
  kind: 'plan', key: 'plan-1', title: 'Plan approved', tone: 'success', plan: 'Write hello into the file',
};
const permission = {
  kind: 'permission', key: 'perm-1', title: 'Allowed', command: 'git push origin main',
};

test('a plan\'s record starts shut and opens to the plan when its head is pressed, and shuts again', async() => {
  const { host, unmount } = mount([plan]);
  const head = host.querySelector('button[aria-expanded]');

  assert.ok(head, 'the record has a head to press');
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(host.querySelector('.ui-disclosure__body'), null, 'nothing under it to begin with');
  head.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await nextTick();
  assert.equal(head.getAttribute('aria-expanded'), 'true');
  assert.match(host.querySelector('.ui-disclosure__body')?.textContent || '', /Write hello into the file/);
  head.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await nextTick();
  assert.equal(head.getAttribute('aria-expanded'), 'false');
  assert.equal(host.querySelector('.ui-disclosure__body'), null);
  unmount();
});

test('each record opens on its own: pressing a permission\'s head leaves the plan\'s shut', async() => {
  const { host, unmount } = mount([plan, permission]);
  const [planHead, permissionHead] = host.querySelectorAll('button[aria-expanded]');

  permissionHead.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await nextTick();
  assert.deepEqual([planHead.getAttribute('aria-expanded'), permissionHead.getAttribute('aria-expanded')], ['false', 'true']);
  const bodies = [...host.querySelectorAll('.ui-disclosure__body')].map((b) => b.textContent.trim());

  assert.deepEqual(bodies, ['git push origin main']);
  unmount();
});
