// Remember last-focused conversation tab per workspace in this browser (WorkspaceRail.vue & MachineWorkspace.vue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function memoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));

  return {
    map,
    readKept:  (key) => map.get(key) || '',
    writeKept: (key, value) => {
      if (value) {
        map.set(key, String(value));
      } else {
        map.delete(key);
      }
    },
  };
}

/** Extract a method or watcher body from a Vue SFC. */
function extractBlock(src, signature) {
  const start = src.indexOf(signature);

  assert.ok(start >= 0, `expected "${ signature }"`);
  const open = start + signature.lastIndexOf('{');
  let depth = 0;

  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') {
      depth++;
    } else if (src[i] === '}') {
      depth--;
      if (depth === 0) {
        return src.slice(open + 1, i);
      }
    }
  }
  assert.fail(`unclosed block for "${ signature }"`);
}

test('AC-1 & AC-2: WorkspaceRail initializes liveShown from readKept, restores open tab, honors deep-links, and falls back when closed', async() => {
  const rail = read('components/WorkspaceRail.vue');

  // 1. data() initializes liveShown from readKept so ConversationTabbed never flashes to the latest tab.
  assert.match(rail, /liveShown:\s*this\.workspace\?\.name \? readKept\(`conversation\.\$\{ this\.workspace\.name \}`\) : ''/);

  // 2. workspace.name watcher resets & restores liveShown if the rail instance switches workspaces.
  assert.match(rail, /'workspace\.name'\(name\) \{\n\s+this\.liveShown = name \? readKept\(`conversation\.\$\{ name \}`\) : '';\n\s+this\.currentConversation = '';\n\s+\}/);

  // 3. Drive the real loadConversations() logic against an in-memory store.
  const body = extractBlock(rail, 'async loadConversations({ wake = false } = {}) {');
  const shownBody = extractBlock(rail, 'shownConversation() {');
  const store = memoryStore({ 'conversation.lte-demo': 'p-lte-demo-1' });
  const list = [
    { id: 'p-lte-demo-1', title: 'First' },
    { id: 'p-lte-demo-2', title: 'Second' },
    { id: 'p-lte-demo-3', title: 'Closed' },
  ];

  // eslint-disable-next-line no-new-func
  const readConversations = new Function(
    'listConversations', 'readKept', 'writeKept',
    `return async function loadConversations({ wake = false } = {}) {${ body }}`,
  )(async() => list, store.readKept, store.writeKept);
  // eslint-disable-next-line no-new-func
  const shownConversation = new Function(`return function shownConversation() {${ shownBody }}`)();

  const makeVm = (overrides = {}) => {
    const vm = {
      workspace:           { name: 'lte-demo' },
      conversations:       [],
      conversationsRead:   '',
      currentConversation: '',
      liveShown:           store.readKept('conversation.lte-demo'),
      linkWant:            null,
      phoneRestored:       true,
      narrow:              false,
      phoneChat:           null,
      mine:                (all) => all,
      get railConversations() {
        // p-lte-demo-3 is closed/archived so only 1 & 2 are open in the strip.
        return this.conversations.filter((c) => c.id !== 'p-lte-demo-3');
      },
      ...overrides,
    };

    return vm;
  };

  // (a) Returning to workspace restores p-lte-demo-1 (NOT latest p-lte-demo-2).
  const vm1 = makeVm();

  await readConversations.call(vm1);
  assert.equal(vm1.liveShown, 'p-lte-demo-1');
  assert.equal(vm1.currentConversation, 'p-lte-demo-1');
  assert.equal(shownConversation.call(vm1)?.id, 'p-lte-demo-1');

  // (b) Explicit deep-link (linkWant) is never overridden by kept tab.
  const vmLink = makeVm({ liveShown: 'p-lte-demo-2', linkWant: { open: 'conversation', focus: 'p-lte-demo-2' } });

  await readConversations.call(vmLink);
  assert.equal(vmLink.liveShown, 'p-lte-demo-2');

  // (c) If remembered tab is closed/deleted (not in railConversations), falls back to latest open tab (p-lte-demo-2).
  store.writeKept('conversation.lte-demo', 'p-lte-demo-3');
  const vmClosed = makeVm({ liveShown: 'p-lte-demo-3' });

  await readConversations.call(vmClosed);
  assert.equal(vmClosed.liveShown, 'p-lte-demo-2', 'closed kept tab falls back to latest open tab');
  assert.equal(vmClosed.currentConversation, 'p-lte-demo-2');

  // (d) Closing the active tab updates both liveShown and currentConversation (triggering writeKept).
  assert.match(rail, /if \(this\.liveShown === conversation\.id\) \{\n\s+const next = this\.railConversations\[this\.railConversations\.length - 1\]\?\.id \|\| '';\n\n\s+this\.liveShown = next;\n\s+if \(next\) \{\n\s+this\.currentConversation = next;\n\s+\}\n\s+\}/);
});

test('AC-3: MachineWorkspace persists and restores machine-tab.<name>, honors deep-link focus, and falls back when gone', () => {
  const machine = read('pages/MachineWorkspace.vue');

  assert.match(machine, /import \{ readKept, writeKept \} from '\.\.\/page-memory\.mjs';/);

  const watchSection = machine.slice(machine.indexOf('  watch: {'));
  const tabsBody = extractBlock(watchSection, 'tabs(list, old) {');
  const shownBody = extractBlock(watchSection, 'shown(key) {');
  const nameBody = extractBlock(watchSection, 'name() {');

  const store = memoryStore({ 'machine-tab.dev-box': 'chat:2' });

  // eslint-disable-next-line no-new-func
  const watchTabs = new Function('readKept', `return function tabs(list, old) {${ tabsBody }}`)(store.readKept);
  // eslint-disable-next-line no-new-func
  const watchShown = new Function('writeKept', `return function shown(key) {${ shownBody }}`)(store.writeKept);
  // eslint-disable-next-line no-new-func
  const watchName = new Function('readKept', `return function name() {${ nameBody }}`)(store.readKept);

  const tabs = [{ key: 'term:0' }, { key: 'chat:1' }, { key: 'chat:2' }];

  // (a) Initial load restores kept tab 'chat:2' instead of list[0] ('term:0').
  const vm = {
    name: 'dev-box', focus: '', focused: '', shown: '', phoneTab: '',
    open(k) {
      this.shown = k;
    },
    see() {},
    read() {},
    watchDoc() {},
  };

  watchTabs.call(vm, tabs, []);
  assert.equal(vm.shown, 'chat:2', 'restores remembered tab on initial load');

  // (b) Switching tabs persists to machine-tab.<name>.
  vm.shown = 'chat:1';
  watchShown.call(vm, 'chat:1');
  assert.equal(store.readKept('machine-tab.dev-box'), 'chat:1');

  // (c) Explicit deep-link focus wins over kept tab.
  const vmFocus = { ...vm, focus: 'term:0', focused: '', shown: 'chat:1' };

  watchTabs.call(vmFocus, tabs, []);
  assert.equal(vmFocus.shown, 'term:0', 'explicit ?open=conversation&focus wins');

  // (d) Remembered tab gone on load falls back to list[0].
  store.writeKept('machine-tab.dev-box', 'chat:deleted');
  const vmMissing = { ...vm, focus: '', focused: '', shown: 'chat:deleted' };

  watchTabs.call(vmMissing, tabs, []);
  assert.equal(vmMissing.shown, 'term:0', 'falls back to list[0] when remembered tab is gone');

  // (e) Switching workspace name refreshes shown from the new workspace's kept tab.
  store.writeKept('machine-tab.other-box', 'chat:9');
  vm.name = 'other-box';
  watchName.call(vm);
  assert.equal(vm.shown, 'chat:9');
});
