// A resting conversation is read, not woken, by being looked at; sending a message wakes it.
//
// PodTerminal attached its terminal on mount, and attaching is what starts a pane (shell.sh's
// `new-session -A`): opening a resting conversation's tab, or its sheet on a phone, to read it
// resumed claude in it, and a resting one opened on a phone said "Nothing is running" over no
// history while it woke (2026-11-26). The chat reads the transcript with no pane at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

test('the terminal attaches only when it is on show or the chat has found the pane running', () => {
  const terminal = read('components/PodTerminal.vue');
  const mounted = terminal.slice(terminal.indexOf('async mounted()'), terminal.indexOf('beforeUnmount()'));

  assert.doesNotMatch(mounted, /^\s*this\.connectWhenPodIsUp\(\);/m, 'not on mount, whatever the view');
  assert.match(mounted, /if \(this\.view === 'terminal'\) \{\s+this\.attachTerminal\(\);/);
  assert.match(terminal, /onChatState\(state\) \{\s+if \(state === 'open'(?: && !this\.structuredAdapter\(\))?\) \{\s+this\.attachTerminal\(\);/);
  assert.match(terminal, /@state="onChatState"/);
  assert.match(terminal, /if \(view === 'terminal'\) \{[\s\S]{0,200}this\.attachTerminal\(\);/);
  // The chat says `open` only when the pane is there (ChatPane's `attached`).
  assert.match(read('components/ChatPane.vue'), /this\.\$emit\('state', this\.attached \? 'open' : 'waiting'\);/);
});

test('a resting conversation says so over its history, and how to wake it; the composer wakes it', () => {
  const chat = read('components/ChatPane.vue');

  assert.match(chat, /v-else-if="restingShown"[\s\S]{0,200}is resting\. Sending a message wakes it\./);
  // Once a read has landed: before it the history may be this browser's kept copy (chat-cache.mjs), and the state unread.
  // Not while a restart from the update line is between its rest and its start (chat-restart.mjs).
  assert.match(chat, /restingShown\(\) \{\n(?:\s*\/\/.*\n)?\s*return !!\(this\.polledAt && this\.cliKnown && this\.state\.phase === 'absent' && \(this\.messages\.length \|\| this\.structured\)\) && this\.restart\.step !== 'restarting' && !this\.endedWhy;/);
  assert.match(chat, /<template v-if="!attached && !polledAt(?: && !\(structured && madeHere\))?(?: && !lineWords)?">\s+Reading this conversation…/);
  // Sending is what wakes it (chat-conversation.ts, send): a read first, then the wake.
  assert.match(read('chat-conversation.ts'), /if \(!attached\.value\) \{\s+const onSocketNow = await wake\(\);/);
});
