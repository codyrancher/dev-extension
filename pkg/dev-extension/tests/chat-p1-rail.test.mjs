// P1, C4 (M2): the workspace rail keeps a structured chat on screen when its agent rests on its own, for the owner and
// a collaborator, saying it rests until the next message wakes it. A viewer keeps the resting screen and mounts no chat,
// a terminal's conversation keeps the 8 s grace it had, and a rest this page made is not kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const rail = fs.readFileSync(path.join(PKG, 'components/WorkspaceRail.vue'), 'utf8');

function cut(text, head, end) {
  const start = text.indexOf(head);

  assert.ok(start >= 0, `${ head } not found`);

  return text.slice(start, text.indexOf(end, start) + end.length);
}

/** The rail's watcher and the methods it and the mounts use, run against a page given as `this`. */
function railPage({ viewer = false, inLine = () => false } = {}) {
  const members = [
    cut(rail, '    conversations(list) {', '\n    },\n'),
    cut(rail, '    clearRecentLive(id) {', '\n    },\n'),
    cut(rail, '    keepsChat(c) {', '\n    },\n'),
    cut(rail, '    chatMounted(c) {', '\n    },\n'),
  ].map((m) => m.trim().replace(/,$/, '')).join(',\n');
  const grace = /const REATTACH_GRACE_MS = ([\d_]+);/.exec(rail)[1];
  const methods = new Function('chatInLine', `const REATTACH_GRACE_MS = ${ grace }; return ({ ${ members } });`)(inLine);
  const page = {
    recentLive: {}, keptChats: {}, resting: {}, stopping: '', isViewer: viewer, ...methods,
  };

  page.see = (list) => methods.conversations.call(page, list);

  return page;
}

const row = (extra) => ({
  id: 'p-fake-1', owner: 'fake-owner', adapter: 'acp', alive: true, ...extra,
});

/** The conversation alive, then at rest, then 8 s on: whether its chat is still mounted. */
function restsOnItsOwn(page, extra = {}) {
  page.see([row(extra)]);
  page.see([row({ ...extra, alive: false })]);
}

test('a new conversation in line is drawn, to be typed in, and is not offered as one to open', () => {
  assert.equal(railPage({ inLine: (id) => id === 'p-fake-1' }).chatMounted(row({ alive: false })), true);
  assert.equal(railPage().chatMounted(row({ alive: false })), false);
});

test('an owner\'s structured chat that goes from running to resting stays mounted past 8 s', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = railPage();

  restsOnItsOwn(page);
  t.mock.timers.tick(8_000);
  assert.equal(page.recentLive['p-fake-1'], undefined, 'the 8 s grace is over');
  assert.equal(page.chatMounted(row({ alive: false })), true, 'kept: it says it rests, and the next message wakes it');
  t.mock.timers.tick(60_000);
  assert.equal(page.chatMounted(row({ alive: false })), true);
});

test('the same for a collaborator: another owner\'s row, readOnly, on a workspace they can write to', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = railPage();
  const theirs = { owner: 'fake-other', readOnly: true };

  restsOnItsOwn(page, theirs);
  t.mock.timers.tick(8_000);
  assert.equal(page.chatMounted(row({ ...theirs, alive: false })), true);
});

test('a viewer gets the resting screen and no StudioTerminal: nothing is kept, so no socket wakes the owner\'s agent', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = railPage({ viewer: true });

  restsOnItsOwn(page, { owner: 'fake-other', readOnly: true });
  t.mock.timers.tick(8_000);
  assert.deepEqual(page.keptChats, {});
  assert.equal(page.chatMounted(row({ alive: false })), false);
  assert.match(rail, /v-else-if="shownConversation && shownConversation\.id === c\.id && !chatMounted\(c\) && isViewer"\n\s+:description="`\$\{ ownerFirstName \}'s conversation is resting\. It wakes when \$\{ ownerFirstName \} opens it\.`"/);
});

test('a terminal\'s conversation that goes resting unmounts after 8 s, as before', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const adapter of ['tmux', '', undefined]) {
    const page = railPage();

    restsOnItsOwn(page, { adapter });
    assert.equal(page.chatMounted(row({ adapter, alive: false })), true, 'the grace');
    t.mock.timers.tick(8_000);
    assert.equal(page.chatMounted(row({ adapter, alive: false })), false, `${ adapter }: gone after 8 s`);
  }
});

test('a conversation this page rested (Stop the agent, Close) does not stay mounted', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = railPage();

  page.see([row()]);
  page.stopping = 'p-fake-1';
  page.clearRecentLive('p-fake-1');
  page.see([row({ alive: false })]);
  page.stopping = '';
  t.mock.timers.tick(8_000);
  assert.equal(page.chatMounted(row({ alive: false })), false);

  // Kept, then rested here: forgotten.
  const kept = railPage();

  restsOnItsOwn(kept);
  kept.clearRecentLive('p-fake-1');
  assert.equal(kept.chatMounted(row({ alive: false })), false);
  for (const action of ['    async stopLive(conversation) {', '    async closeLive(conversation) {']) {
    assert.match(cut(rail, action, '\n    },\n'), /this\.clearRecentLive\(conversation\.id\);/, `${ action.trim() } forgets it`);
  }
});

test('one rule for every mount: the desktop chat, its three resting screens, and the phone\'s chat', () => {
  assert.match(rail, /<StudioTerminal\n\s+v-else-if="shownConversation && shownConversation\.id === c\.id && chatMounted\(c\) && !popped"/);
  assert.match(rail, /<StudioTerminal\n\s+v-else-if="phoneChatConversation && chatMounted\(phoneChatConversation\)"/);
  assert.equal((rail.match(/!chatMounted\(c\)/g) || []).length, 2, 'viewer and Open conversation');
  assert.match(rail, /setupTabWords\(c\) \{\n\s+if \(!c \|\| this\.chatMounted\(c\) \|\| !this\.setupBanner\) \{/, 'and setup, for the tab and the phone');
  assert.doesNotMatch(rail, /c\.alive \|\| recentLive\[c\.id\]|!c\.alive && !recentLive\[c\.id\]|phoneChatConversation\.alive \|\| recentLive/, 'no mount left on the old rule');
});

test('one already resting when the page opened is not mounted: it was not seen running on this visit, so Open conversation shows', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const page = railPage();

  page.see([row({ alive: false })]);
  page.see([row({ alive: false })]);
  t.mock.timers.tick(8_000);
  assert.deepEqual(page.keptChats, {});
  assert.equal(page.chatMounted(row({ alive: false })), false);
});
