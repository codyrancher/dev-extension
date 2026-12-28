// What a hook is handed in a tab. The surface answered for every member the guide lists, but only half were connected:
// `router.push` went nowhere, `agent.ask` threw, `me()` was nobody, and `storage.set` was gone on the next load.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import './ui-cascade.mjs'; // the document, before config/constants.ts reads its address

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-host-api-'));
const calls = [];
const stored = {};
const route = { name: 'dev-c-cluster-my-work', path: '/dev/c/_/my-work', params: {}, query: {} };
const page = {
  currentOwner:    async() => 'local---u-abc',
  readMe:          async() => ({ owner: 'local---u-abc', userId: 'u-abc', name: 'Robin' }),
  devFetch:        async(url) => ({ url }),
  listWorkspaces:  async() => [{ name: 'one' }],
  dashboardApp:    () => ({ config: { globalProperties: { $route: route, $store: { state: {} }, $router: { push: (to) => calls.push(['push', to]), resolve: () => ({ href: '/there' }) } } } }),
  isNarrow:        () => true,
  readPath:        async(url) => ({ read: url }),
  watch:           () => () => undefined,
  devApi:          async(url, init) => {
    const { op, key, value } = JSON.parse(init?.body || '{}');

    calls.push([url, op]);
    if (op === 'set') {
      stored[key] = value;
    }

    return op === 'keys' ? { keys: Object.keys(stored) } : { value: stored[key] ?? null };
  },
  openAgentPanel:  async() => undefined,
  promptAgentWith: async(prompt, from) => {
    calls.push(['ask', prompt, from]);

    return 'conversation-1';
  },
  onPrefs:         () => () => undefined,
  patchPrefs:      async() => ({ pinned: [] }),
  readPrefs:       async() => ({ pinned: ['a'] }),
  pageVisit:       () => ({ whenVisited: async() => calls.push(['visited']) }),
  settingsSource:  { settings: { helpRepo: 'acme/help' } },
  requireSetup:    async(needs) => needs[0] === 'github',
  allTools:        async() => [],
  workspaceTools:  async() => [],
  startTool:       async(...asked) => ({ asked }),
  renewTool:       async() => ({}),
  stopTool:        async() => undefined,
  askWorkspace:    async(asked, _on, how) => ({ workspace: asked.name, line: { id: 'q-1' }, asked, how }),
};

globalThis.__hostPage = page;
fs.writeFileSync(path.join(dir, 'page.ts'), Object.keys(page).map((name) => `export const ${ name } = (globalThis as any).__hostPage.${ name };`).join('\n'));
const source = fs.readFileSync(path.join(PKG, 'hooks', 'host-api.ts'), 'utf8')
  .replace("from 'vue';", `from ${ JSON.stringify(import.meta.resolve('vue')) };`)
  .replace("from './api-adapter';", `from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'hooks/api-adapter.ts')).href) };`)
  .replace("from '../config/constants';", `from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'config/constants.ts')).href) };`)
  .replace(/^(import (?!type)[^;]*?) from '\.\.\/[^']+';/gm, "$1 from './page.ts';");

fs.writeFileSync(path.join(dir, 'host-api.ts'), source);
const { hostHookApi } = await import(pathToFileURL(path.join(dir, 'host-api.ts')).href);
const api = hostHookApi('notes', { UiCard: {} }, true);

test('a hook goes to a page, and reads where it is', () => {
  api.router.push('/dev/c/_/tools');
  api.workspaces.open('one');
  assert.deepEqual(calls.splice(0), [
    ['push', '/dev/c/_/tools'],
    ['push', { name: 'dev-c-cluster-workspaces-workspace', params: { product: 'dev', cluster: '_', workspace: 'one' } }],
  ]);
  assert.equal(api.router.resolve('x').href, '/there');
  assert.equal(api.route.value.name, 'dev-c-cluster-my-work');
  assert.equal(api.narrow.value, true);
});

test('what a hook stores is in dev-api under its id, written only once the person is here', async() => {
  await api.storage.set('draft', { a: 1 });
  assert.deepEqual(calls.splice(0), [['visited'], ['/me/hooks/notes/storage', 'set']]);
  assert.deepEqual(await api.storage.get('draft'), { a: 1 });
  assert.equal(await api.storage.get('nothing'), undefined);
  assert.deepEqual(await api.storage.keys(), ['draft']);
  calls.length = 0;
});

test('it knows the person, reads their workspaces and preferences, and asks their agent', async() => {
  assert.deepEqual(await api.me(), {
    owner: 'local---u-abc', principal: 'local://u-abc', name: 'Robin', admin: true,
  });
  assert.deepEqual(await api.workspaces.list(), [{ name: 'one' }]);
  assert.deepEqual(await api.prefs.get(), { pinned: ['a'] });
  assert.deepEqual(await api.read('/settings'), { read: '/settings' });
  assert.equal(await api.agent.ask('Look at this'), 'conversation-1');
  assert.ok(calls.some(([what, prompt, from]) => what === 'ask' && prompt === 'Look at this' && from === 'hooks-notes'));
  assert.equal(await api.connect('github'), true);
});

test('what a hook starts says nothing of room and opens no sheet: nobody pressed it. Its answer has the line', async() => {
  const made = await api.workspaces.create({ name: 'lte-issue-1' });

  assert.deepEqual([made.asked, made.how, made.line], [{ name: 'lte-issue-1', room: '' }, { press: false }, { id: 'q-1' }]);
  assert.deepEqual((await api.tools.start('lte-issue-1', 'storybook', 30)).asked, ['lte-issue-1', 'storybook', 30, undefined, '']);
  assert.deepEqual((await api.tools.startPersonal('u-notes', { a: 1 })).asked, ['me', 'u-notes', undefined, { a: 1 }, '']);
});
