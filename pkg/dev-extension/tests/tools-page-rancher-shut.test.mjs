// A workspace's Rancher runs in a privileged pod, so its page answers administrators only. Everybody else was offered
// Open on their own and got a 403. The page draws before it is known who is an administrator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

import {
  Vue, compile, flush, mount, read, stub,
} from './sfc-mount-rig.mjs';

const ts = createRequire(import.meta.url)('typescript');
const SHUT = 'Only an administrator can open it for now.';
const origin = globalThis.window?.location?.origin || '';
const tool = (kind) => ({ kind, workspace: 'lte-issue-14', running: true, ready: true, proxy: `/proxy/${ kind }/` });

/** tools.ts as it ships, with this answer to who is an administrator. */
function toolsFor(installState) {
  const code = ts.transpileModule(read('tools.ts'), { compilerOptions: { module: 'commonjs', target: 'es2022' } }).outputText;
  const exports = {};
  const given = {
    './http': {}, './config/constants': { DEFAULT_LEASE_MINUTES: 90, TOOL_KINDS: [] }, './browser-session.mjs': {}, './room-words.mjs': {}, './install-state': { installState },
  };

  new Function('require', 'exports', code)((name) => given[name], exports);

  return exports;
}

/** The Tools page with `running`; nothing on it is read. */
function toolsPage(admin, running) {
  const install = Vue.reactive({ admin });
  const tools = toolsFor(install);
  const names = [...read('pages/Tools.vue').matchAll(/^import ([\s\S]*?) from '[^']+';$/gm)].flatMap((m) => m[1].match(/\w+/g)).filter((n) => n !== 'as');
  const Page = compile('pages/Tools.vue', {
    ...Object.fromEntries(names.map((name) => [name, /^[A-Z][a-z]/.test(name) ? stub(name) : () => ''])),
    ...tools,
    Section:        { props: ['title'], render() { return Vue.h('section', { 'data-card': this.title }, this.$slots.default?.()); } },
    UiLink:         stub('UiLink', { tag: 'a' }),
    UiTable:        { props: ['rows', 'headers'], render() { return Vue.h('div', this.rows.map((row) => Vue.h('div', this.$slots['cell:workspace']({ row })))); } },
    installState:   install,
    meNow:          Vue.reactive({ record: null }),
    meRecordKeeps:  () => true,
    registrarState: Vue.reactive({ list: { workspaces: [] } }),
    hooksState:     Vue.reactive({ hooks: [], adminNotices: [] }),
    settingsSource: Vue.reactive({}),
    CONNECTIONS:    { vpn: {} },
    toolLimit:      () => 0,
    identityQuoted: (w) => w.name,
    knownStatus:    () => null,
    inject:         () => ({}),
  });
  const page = mount(() => Vue.h({
    ...Page,
    watch: {},
    beforeCreate() { this.$route = { hash: '' }; },
    data() { return { ...Page.data.call(this), waited: true, running }; },
    mounted() {},
    beforeUnmount() {},
  }));
  const card = (title) => page.host.querySelector(`[data-card="${ title }"]`);

  return {
    install, page,
    said:  () => [...page.host.querySelectorAll('[data-testid="dev-tools-shut"]')].map((el) => [el.closest('[data-card]').dataset.card, el.textContent.trim()]),
    opens: (title) => [...card(title).querySelectorAll('a')].filter((a) => a.textContent.trim() === 'Open').map((a) => a.getAttribute('href')),
  };
}

test('who is no administrator has no Open on a Rancher, and is told on its card', async(t) => {
  const it = toolsPage(false, [tool('rancher'), tool('firefox')]);

  t.after(() => it.page.unmount());
  await flush();
  assert.deepEqual(it.opens('Rancher'), []);
  assert.deepEqual(it.said(), [['Rancher', SHUT]]);
  assert.deepEqual(it.opens('Firefox'), [`${ origin }/proxy/firefox/`], 'any other tool opens');
});

test('it is said before one is started, too', async(t) => {
  const it = toolsPage(false, []);

  t.after(() => it.page.unmount());
  await flush();
  assert.deepEqual(it.said(), [['Rancher', SHUT]]);
});

test('an administrator opens it, and hears nothing about it', async(t) => {
  const it = toolsPage(true, [tool('rancher')]);

  t.after(() => it.page.unmount());
  await flush();
  assert.deepEqual([it.opens('Rancher'), it.said()], [[`${ origin }/proxy/rancher/`], []]);
});

test('Open goes when the answer comes after the page was drawn', async(t) => {
  const it = toolsPage(null, [tool('rancher')]);

  t.after(() => it.page.unmount());
  await flush();
  assert.deepEqual([it.opens('Rancher').length, it.said()], [1, []], 'nobody is refused on a guess');
  it.install.admin = false;
  await flush();
  assert.deepEqual([it.opens('Rancher'), it.said()], [[], [['Rancher', SHUT]]]);
});
