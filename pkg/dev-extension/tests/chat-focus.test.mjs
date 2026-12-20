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

test('the views take it: the chat\'s box (on a touch screen only for words to finish) and the terminal when it is the view', () => {
  const chat = read('components/ChatPane.vue');
  const term = read('components/PodTerminal.vue');

  assert.match(chat, /const asked = takeConversationAsk\(this\.paneId\);\n[\s\S]{0,120}if \(asked && \(!this\.coarse \|\| asked\.typing\)\) \{\n\s+this\.\$nextTick\(\(\) => focusUnlessBusy\(this\.boxEl\(\)\)\);/);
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
  assert.match(panel, /show\(id, \{ typing = false \} = \{\}\) \{\n\s+this\.select\(id\);\n\s+this\.\$nextTick\(\(\) => this\.\$refs\.tabs\?\.select\?\.\(id\)\);\n\s+focusConversation\(id, \{ typing \}\);/);
  assert.match(panel, /const id = await whenAgentUp\(\(\) => whileHeld\(\(\) => startAgentSession\('panel', '', \{ \.\.\.launch, cli: typeof cli === 'string' \? cli : '' \}\), \(held\) => \{\n\s+this\.startHeld = held \? updateWords\('start', held\) : '';\n\s+\}\)\);/, 'and Settings\' defaults for the CLI it was made with, once the agent is up');
  // The conversation dialog (ConversationModal) keeps its own history entry: the list does not push one for it.
  assert.match(drawer, /writeKept\('conversations-chat', session\.id, 'session'\);\n(\s+\/\/[^\n]*\n)+\s+focusConversation\(session\.id\);/);
  // CommentDiscussion is CodeDiscussion with a comment's title and context (2026-11-26): the reattach is there.
  assert.match(discussion, /<CodeDiscussion[\s\S]{0,200}:session="session"/);
  assert.match(read('components/code/CodeDiscussion.vue'), /if \(current\.value\) \{\n\s+if \(pressed\) \{\n\s+focusConversation\(current\.value\);/, 'a discussion opened again');
});

test('an ask carries whether the box holds words to finish, and is spent by whichever way it is taken', async() => {
  const { focusConversation, takeConversationAsk, takeConversationFocus } = await import(path.join(PKG, 'chat-focus.ts'));

  focusConversation('agent-6', { typing: true });
  assert.equal(takeConversationAsk('agent-7'), null, 'not another conversation');
  assert.deepEqual(takeConversationAsk('agent-6'), { typing: true });
  assert.equal(takeConversationAsk('agent-6'), null, 'spent');
  focusConversation('agent-6');
  assert.deepEqual(takeConversationAsk('agent-6'), { typing: false }, 'an ordinary ask types nothing');
  focusConversation('agent-6', { typing: true });
  focusConversation('agent-8');
  assert.equal(takeConversationAsk('agent-6'), null, 'a later ask replaces it');
  assert.deepEqual(takeConversationAsk('agent-8'), { typing: false }, 'and does not inherit its typing');
  focusConversation('agent-9', { typing: true });
  assert.equal(takeConversationFocus('agent-9'), true, 'the terminal takes it as before');
  assert.equal(takeConversationAsk('agent-9'), null, 'and that spends it too');
});

/**
 * ChatPane's own takeFocus and onBoxFocus, run on a stand-in for the pane: `coarse` a touch screen, `draft` what is in
 * the box. Answers the pane and what happened to the box.
 */
async function chatPane({ coarse, typing, asked = true, kept = '', draft = '' }) {
  const chat = read('components/ChatPane.vue');
  const methods = ['takeFocus', 'onBoxFocus'].map((name) => {
    const at = chat.indexOf(`    ${ name }() {`);
    const end = chat.indexOf('\n    },\n', at);

    assert.ok(at > 0 && end > at, `${ name } is a method of ChatPane`);

    return chat.slice(at, end + 7);
  }).join('\n');
  const frames = [];
  const box = {
    value: kept, focused: 0, range: null, setSelectionRange(a, b) {
      this.range = [a, b];
    },
  };
  const focusing = [];
  const asks = asked ? [{ typing }] : [];
  const scope = {
    readDraft:           () => kept,
    takeConversationAsk: () => asks.shift() || null,
    focusUnlessBusy:     (el) => focusing.push(el),
    requestAnimationFrame: (fn) => frames.push(fn),
  };
  const make = new Function(...Object.keys(scope), `return {\n${ methods }\n};`);
  const pane = Object.assign(make(...Object.values(scope)), {
    paneId: 'agent-6', coarse, draft, caretToEnd: false, atBottom: false, focused: false, caret: -1,
    boxEl: () => box,
    autoGrow() {},
    composerFocus() {},
    syncCaret() {
      this.caret = box.range ? box.range[0] : -1;
    },
    $nextTick: (fn) => fn?.(),
  });

  return { pane, box, focusing, frames };
}

test('the chat box takes the cursor for words to finish on a touch screen too, its caret after them', async() => {
  const words = 'Create a workspace to fix ';

  for (const coarse of [false, true]) {
    const { pane, box, focusing, frames } = await chatPane({ coarse, typing: true, kept: words });

    pane.takeFocus();
    assert.equal(pane.draft, words, 'the words, their trailing space kept');
    assert.deepEqual(focusing, [box], `the box asked for the cursor (${ coarse ? 'touch' : 'mouse' })`);
    // The focus is heard, and after the frame the caret goes after the space, wherever it landed.
    box.range = [3, 3];
    pane.onBoxFocus();
    assert.equal(frames.length, 1);
    frames.shift()();
    assert.deepEqual(box.range, [words.length, words.length]);
    assert.equal(pane.caret, words.length, 'the chat\'s own record of the caret follows');
    // Once: the person's next tap puts the caret where they tap.
    box.range = [5, 5];
    pane.onBoxFocus();
    assert.equal(frames.length, 0);
    assert.deepEqual(box.range, [5, 5]);
  }
});

test('on a touch screen an ordinary ask leaves the keyboard down; with a mouse it takes the cursor, the caret left be', async() => {
  const touch = await chatPane({ coarse: true, typing: false, kept: 'half a sentence' });

  touch.pane.takeFocus();
  assert.deepEqual(touch.focusing, [], 'no keyboard for a conversation opened to read');
  touch.pane.onBoxFocus();
  assert.equal(touch.frames.length, 0, 'and a tap puts the caret where it lands');

  const mouse = await chatPane({ coarse: false, typing: false });

  mouse.pane.takeFocus();
  assert.deepEqual(mouse.focusing, [mouse.box]);
  mouse.pane.onBoxFocus();
  assert.equal(mouse.frames.length, 0);

  const none = await chatPane({ coarse: true, typing: true, asked: false, kept: 'x' });

  none.pane.takeFocus();
  assert.deepEqual(none.focusing, [], 'nothing asked, nothing taken');
  none.pane.onBoxFocus();
  assert.equal(none.frames.length, 0);
});

test('a typing ask reaches the chat from the page: promptAgentWith, the panel\'s openAsked and show, chat-focus', () => {
  const overlay = read('overlay.ts');
  const panel = read('components/AgentPanel.vue');

  assert.match(overlay, /export async function promptAgentWith\(prompt: string, from: string, why: string, \{ typing = false \}: \{ typing\?: boolean \} = \{\}\)/);
  assert.match(overlay, /export async function startAgentConversationWith\(prompt: string, from = '', \{ typing = false \}: \{ typing\?: boolean \} = \{\}\)/);
  assert.match(overlay, /instance\.openAsked\?\.\(id, \{ wasOpen, focus: true, typing \}\);/);
  assert.match(panel, /openAsked\(id, \{ wasOpen = true, focus = false, typing = false \} = \{\}\) \{[\s\S]{0,120}if \(focus\) \{\n\s+this\.show\(id, \{ typing \}\);/);
});
