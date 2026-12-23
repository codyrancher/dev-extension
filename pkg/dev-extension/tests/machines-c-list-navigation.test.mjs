// W1 on a phone: an app link pressed in an answer moves the page, and the conversations list over it has to go, or the
// person sees nothing change. On 10048 it stayed: Rancher's blank template keys its router-view on the path
// (`<router-view :key="$route.path" />`), so the move draws a new DevShell, which opened the list again from its kept
// mark (`conversations-open`), and a close on the old shell never reached it. DevShell now takes the mark off as the move
// is made (closeListOnNavigation), before the new shell reads it.
//
// The rig is a real vue-router over a router-view keyed as Rancher's, drawing a shell made of DevShell's own pieces:
// its data's `conversations`, its watcher that keeps it, its closeListOnNavigation, and its mounted's and unmount's
// lines for it. The press is chat-links.mjs's appLinkPressed on an answer's link.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parse } from '@vue/compiler-sfc';

import {
  Vue, read, compile, flush,
} from './sfc-mount-rig.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import { appLinkPressed } from '../chat-links.mjs';

const { h } = Vue;
// After the rig, which makes the document the Vue that vue-router loads draws into; a router in a page reads the
// page's history for where it was scrolled to.
globalThis.history = window.history;
const { createRouter, createMemoryHistory, RouterView } = await import('vue-router');
const FILE = 'pages/DevShell.vue';
const SOURCE = read(FILE);

/** A component's options: its page memory the real one, its other imports stood in for by functions that answer nothing. */
function options(file) {
  const source = read(file).replace(/^(import [^\n]*';) \/\/[^\n]*$/gm, '$1');
  const { descriptor } = parse(source, { filename: path.basename(file) });
  const names = (descriptor.script.content.match(/^import[\s\S]*?from '[^']+';$/gm) || []).flatMap((line) => {
    const inner = /\{([\s\S]*)\}/.exec(line);
    const headName = /^import\s+(\w+)/.exec(line);

    return [...(headName && headName[1] !== 'type' ? [headName[1]] : []), ...(inner ? inner[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()).filter(Boolean) : [])];
  });
  const nothing = () => ({});

  return compile(file, {
    ...Object.fromEntries(names.map((n) => [n, Vue[n] || nothing])), readKept, writeKept, require: () => '',
  }, source);
}

const SHELL = options(FILE);
/** The conversation the list opens over itself as it is drawn (GlobalConversations' data). */
const listOpensOn = (resumeLast) => options('components/GlobalConversations.vue').data.call({ resumeLast }).chat;
/** A line of DevShell's mounted or beforeUnmount, by its start, as a function of the shell. */
const lineOf = (start) => {
  const at = SOURCE.indexOf(`\n      ${ start }`) >= 0 ? SOURCE.indexOf(`\n      ${ start }`) : SOURCE.indexOf(`\n    ${ start }`);

  assert.ok(at >= 0, `DevShell has ${ start }`);

  return new Function(`return function() { ${ SOURCE.slice(at, SOURCE.indexOf('\n', at + 1)).trim() } };`)();
};
let made = 0;
/** The shell as the router-view draws it, a new one for each page. */
const Shell = {
  data() {
    const { conversations, conversationsResume, drawer } = SHELL.data.call(this);

    return {
      conversations, conversationsResume, drawer, narrow: true, stopListOnMove: null, made: ++made,
    };
  },
  watch:   { conversations: SHELL.watch.conversations },
  methods: { closeListOnNavigation: SHELL.methods.closeListOnNavigation, askDev: SHELL.methods.askDev },
  mounted: lineOf('this.stopListOnMove = this.closeListOnNavigation();'),
  beforeUnmount: lineOf('this.stopListOnMove?.();'),
  render() {
    return h('div', { 'data-shell': this.made, 'data-list': this.conversations ? 'open' : 'closed' });
  },
};

/** A tab on `at`: a router, and Rancher's blank template, its router-view keyed on the path (or a view that is not). */
async function tab(at, { keyed = true } = {}) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:any(.*)*', component: Shell }] });
  let hooks = 0;
  const afterEach = router.afterEach.bind(router);

  // How many listeners are left on the router: a shell gone leaves none.
  router.afterEach = (fn) => {
    const stop = afterEach(fn);

    hooks++;

    return () => {
      hooks--;
      stop();
    };
  };
  // The last move asked for, for a test to wait on as the person waits on the page.
  let moving = Promise.resolve();
  const push = router.push.bind(router);

  router.push = (to) => {
    moving = push(to);

    return moving;
  };
  router.push(at);
  await router.isReady();
  const host = document.createElement('div');
  const app = Vue.createApp({ render: () => h(RouterView, keyed ? { key: router.currentRoute.value.path } : {}) });

  document.body.appendChild(host);
  app.use(router);
  app.mount(host);
  await flush();
  const shell = () => host.querySelector('[data-shell]');

  return {
    router,
    shell:  () => shell().dataset.shell,
    list:   () => shell().dataset.list,
    hooks:  () => hooks,
    moved:  async() => {
      await moving;
      await flush();
    },
    vm:     () => app._instance.subTree.component.subTree.component.proxy,
    close() {
      app.unmount();
      host.remove();
    },
  };
}

/** The answer's link, pressed as the drawer's log hears it. */
function pressLink(router, href) {
  const a = document.createElement('a');

  a.setAttribute('href', href);
  a.setAttribute('data-app-link', '');
  const event = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });

  Object.defineProperty(event, 'target', { value: a });

  return appLinkPressed(event, router);
}

test('an app link pressed with the list open: a new shell draws the page, its list closed, the conversation kept', async() => {
  sessionStorage.clear();
  const page = await tab('/dev/c/_/workspaces/one');

  assert.equal(page.list(), 'closed');
  // The Assistant button on a phone (askDev), and a conversation opened over the list, which it keeps.
  page.vm().askDev();
  writeKept('conversations-chat', 'p-ws-17', 'session');
  await flush();
  assert.deepEqual([page.list(), readKept('conversations-open', 'session')], ['open', '1']);
  const first = page.shell();

  assert.equal(pressLink(page.router, '/dashboard/dev/c/_/machine-workspaces/w1link'), true);
  await page.moved();
  assert.equal(page.router.currentRoute.value.path, '/dev/c/_/machine-workspaces/w1link');
  assert.notEqual(page.shell(), first, 'the keyed router-view drew a new shell, as Rancher\'s does');
  assert.equal(page.list(), 'closed');
  assert.equal(readKept('conversations-open', 'session'), '', 'nothing left for a reload to open it from');
  assert.equal(readKept('conversations-chat', 'session'), 'p-ws-17', 'the conversation is kept, for the Assistant button');
  assert.equal(page.hooks(), 1, 'the shell that went took its listener with it');

  // The Assistant button on the new page opens the list again, over the conversation it was on.
  page.vm().askDev();
  await flush();
  assert.deepEqual([page.list(), page.vm().conversationsResume, listOpensOn(page.vm().conversationsResume)], ['open', true, 'p-ws-17']);
  page.close();
  assert.equal(page.hooks(), 0);
});

test('a reload of a tab with the list open opens it again; a move that keeps the page keeps it', async() => {
  sessionStorage.clear();
  const before = await tab('/dev/c/_/workspaces/one');

  before.vm().conversations = true;
  await flush();
  before.close();

  // The reload: a new tab's router and shell, the session's mark still there.
  const page = await tab('/dev/c/_/workspaces/one');

  assert.equal(page.list(), 'open');
  const shell = page.shell();

  page.router.push({ path: '/dev/c/_/workspaces/one', query: { tab: 'files' } });
  await page.moved();
  assert.deepEqual([page.shell(), page.list(), readKept('conversations-open', 'session')], [shell, 'open', '1'], 'a query alone');

  // A move a guard turns down goes nowhere, and closes nothing.
  const stop = page.router.beforeEach((to) => (to.path === '/dev/c/_/refused' ? false : true));

  page.router.push('/dev/c/_/refused');
  await page.moved();
  stop();
  assert.deepEqual([page.shell(), page.list(), readKept('conversations-open', 'session')], [shell, 'open', '1'], 'a move turned down');
  page.close();
});

test('a shell that stays for the next page closes its list as well', async() => {
  sessionStorage.clear();
  const page = await tab('/dev/c/_/workspaces/one', { keyed: false });

  page.vm().askDev();
  await flush();
  const shell = page.shell();

  assert.equal(page.list(), 'open');
  pressLink(page.router, '/dashboard/dev/c/_/machine-workspaces/w1link');
  await page.moved();
  assert.deepEqual([page.shell(), page.list(), readKept('conversations-open', 'session')], [shell, 'closed', '']);
  page.close();
});
