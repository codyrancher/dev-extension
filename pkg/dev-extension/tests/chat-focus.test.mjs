// A conversation just opened is on its tab with the cursor in its box (2026-11-23): every opener asks for it
// (chat-focus.ts), the view that draws the conversation takes it, and the strips are told which tab to show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('an ask is taken once, by the conversation asked for, within its minute', async() => {
  const { focusConversation, takeConversationFocus, onConversationFocus } = await import(path.join(PKG, 'chat-focus.ts'));
  const heard = [];
  const stop = onConversationFocus((id) => heard.push(id));

  focusConversation('agent-3');
  assert.deepEqual(heard, ['agent-3'], 'a view already drawn hears it');
  assert.equal(takeConversationFocus('agent-4'), false, 'not another conversation');
  assert.equal(takeConversationFocus('agent-3'), true);
  assert.equal(takeConversationFocus('agent-3'), false, 'spent: one view takes it');
  stop();
  focusConversation('agent-5');
  assert.deepEqual(heard, ['agent-3'], 'a listener stopped hears nothing');
  assert.equal(takeConversationFocus(''), false);
});

test('the views take it: the chat\'s box (not on a touch screen) and the terminal when it is the view', () => {
  const chat = read('components/ChatPane.vue');
  const term = read('components/PodTerminal.vue');

  assert.match(chat, /if \(takeConversationFocus\(this\.paneId\) && !this\.coarse\) \{\n\s+this\.\$nextTick\(\(\) => focusUnlessBusy\(this\.boxEl\(\)\)\);/);
  assert.match(chat, /this\.stopFocus = onConversationFocus\(\(id\) => \{\n\s+if \(id === this\.paneId\) \{/);
  assert.match(term, /if \(this\.view === 'terminal' && takeConversationFocus\(this\.agentConversation\(\)\)\) \{/);
});

test('every opener shows the conversation on its tab and asks for the cursor', () => {
  const rail = read('components/WorkspaceRail.vue');
  const panel = read('components/AgentPanel.vue');
  const drawer = read('components/GlobalConversations.vue');
  const discussion = read('components/pr/CommentDiscussion.vue');

  // The rail's +, its fork and its "Open conversation": the strip told, which `liveShown` alone never did.
  assert.equal((rail.match(/this\.showConversation\((started|forked|conversation)\.id\);\n\s+focusConversation\(\1\.id\);/g) || []).length, 3);
  // The agent panel's strip takes its default tab only when none is active: `show` tells it.
  assert.match(panel, /show\(id\) \{\n\s+this\.select\(id\);\n\s+this\.\$nextTick\(\(\) => this\.\$refs\.tabs\?\.select\?\.\(id\)\);\n\s+focusConversation\(id\);/);
  assert.match(panel, /const id = await whenAgentUp\(\(\) => whileHeld\(\(\) => startAgentSession\('panel', '', \{ \.\.\.launch, cli: typeof cli === 'string' \? cli : '' \}\), \(held\) => \{\n\s+this\.startHeld = held \? updateWords\('start', held\) : '';\n\s+\}\)\);/, 'and Settings\' defaults for the CLI it was made with, once the agent is up');
  // The conversation dialog (ConversationModal) keeps its own history entry: the list does not push one for it.
  assert.match(drawer, /writeKept\('conversations-chat', session\.id, 'session'\);\n(\s+\/\/[^\n]*\n)+\s+focusConversation\(session\.id\);/);
  // CommentDiscussion is CodeDiscussion with a comment's title and context (2026-11-26): the reattach is there.
  assert.match(discussion, /<CodeDiscussion[\s\S]{0,200}:session="session"/);
  assert.match(read('components/code/CodeDiscussion.vue'), /if \(current\.value\) \{\n\s+if \(pressed\) \{\n\s+focusConversation\(current\.value\);/, 'a discussion opened again');
});
