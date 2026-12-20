// The larger view of a workspace's conversation (the coordinator's QH batch): "Open it larger" in a tab's menu opens
// that tab's conversation, not the one selected; and the window names the workspace by its title, as the phone's
// dialog and the page heading do, never by its internal name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parse } from '@vue/compiler-sfc';

import { read } from './chat-p1-page-rig.mjs';

const rail = read('components/WorkspaceRail.vue');

/** A rail option, from its source, on a stand-in `this`; `names` are what it reads from outside the component. */
function method(head, ...names) {
  const at = rail.indexOf(`    ${ head }`);

  assert.ok(at >= 0, `WorkspaceRail has ${ head }`);

  // eslint-disable-next-line no-new-func
  return (...values) => new Function(...names, `return function ${ rail.slice(at + 4, rail.indexOf('\n    },', at) + 6) }`)(...values);
}

test('"Open it larger" opens the tab whose menu was used; a press with no tab opens what the panel shows', () => {
  const popLive = method('popLive(conversation = null) {')();
  const self = { shownLive: { id: 'conv-shown' }, currentConversation: 'conv-shown', popped: false };

  popLive.call(self, { id: 'conv-other' });
  assert.deepEqual([self.currentConversation, self.popped], ['conv-other', true]);
  self.popped = false;
  popLive.call(self);
  assert.deepEqual([self.currentConversation, self.popped], ['conv-shown', true]);
  // The tab's own conversation is what its menu hands over.
  const { ast } = parse(rail, { filename: path.basename('WorkspaceRail.vue') }).descriptor.template;
  const tabs = [];
  const walk = (n) => {
    if (n.tag === 'ConversationTab') {
      tabs.push(n);
    }
    (n.children || []).forEach(walk);
  };

  walk(ast);
  const pops = tabs.map((t) => (t.props || []).find((p) => p.type === 7 && p.name === 'on' && p.arg?.content === 'popout')?.exp?.content).filter(Boolean);

  assert.deepEqual(pops, ['popLive(byTab(tab.name))']);
});

test('the larger view names the workspace by its title, beside a discussion\'s place too', () => {
  const heading = method('poppedHeading() {', 'conversationModalDiscussionHeading')((where) => ({ title: `Discussing: ${ where }` }));
  const self = {
    windowAnchor:        null,
    currentConversation: 'conv-1',
    conversations:       [{ id: 'conv-1', title: 'n2-route' }],
    workspace:           { name: 'lte-scratch-n2g' },
    title:               'Fix the route guard',
  };

  assert.deepEqual(heading.call(self), { title: 'n2-route', about: 'Fix the route guard' });
  self.windowAnchor = { id: 'conv-1', anchor: { path: 'shell/router.js', line: 40 } };
  assert.deepEqual(heading.call(self), { title: 'Discussing: shell/router.js:40', about: 'shell/router.js · Fix the route guard' });
  assert.doesNotMatch(rail.slice(rail.indexOf('    poppedHeading() {'), rail.indexOf('\n    },', rail.indexOf('    poppedHeading() {'))), /workspace\.name/);
  // The same title as the phone's dialog.
  assert.match(rail, /<ConversationModal\n\s+v-if="narrow && phoneChat"\n\s+:title="phoneChatName"\n\s+:about="title"/);
});
