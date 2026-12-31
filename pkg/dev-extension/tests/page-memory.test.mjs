// What is typed and what is open, kept across a refresh (2026-11-19): a conversation's box held its draft in
// memory only, so a refresh, a phone reloading a tab, or the view being drawn again took what had been typed;
// and a phone's open conversation list, the conversation open over it, and a workspace's picked conversation
// came back closed. page-memory.mjs keeps them; every conversation's box (chat-conversation.ts) - the drawer,
// a workspace, the phone's list, a discussion, an inline chat - keeps its draft through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  readDraft, writeDraft, draftSaver, readKept, writeKept, DRAFT_KEY, DRAFT_KEEP_MS, DRAFT_MAX,
} from '../page-memory.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');

function memoryStore() {
  const map = new Map();

  return {
    map,
    getItem:    (k) => (map.has(k) ? map.get(k) : null),
    setItem:    (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('a draft is kept by conversation, forgotten when emptied, and dropped after two weeks', () => {
  const store = memoryStore();
  const now = Date.parse('2026-11-19T12:00:00Z');

  writeDraft('p-lte-pr-1261', 'half a thought', { store, now });
  writeDraft('p-other', 'another', { store, now });
  assert.equal(readDraft('p-lte-pr-1261', { store, now }), 'half a thought');
  assert.equal(readDraft('p-other', { store, now }), 'another', 'each conversation its own');

  writeDraft('p-lte-pr-1261', '   \n', { store, now });
  assert.equal(readDraft('p-lte-pr-1261', { store, now }), '', 'a sent or cleared box is not brought back');
  assert.ok(!JSON.parse(store.getItem(DRAFT_KEY))['p-lte-pr-1261']);

  assert.equal(readDraft('p-other', { store, now: now + DRAFT_KEEP_MS }), '', 'too old to be what was meant');
  writeDraft('p-new', 'x', { store, now: now + DRAFT_KEEP_MS });
  assert.deepEqual(Object.keys(JSON.parse(store.getItem(DRAFT_KEY))), ['p-new'], 'old ones go on the next write');

  writeDraft('p-long', 'y'.repeat(DRAFT_MAX + 10), { store, now });
  assert.equal(readDraft('p-long', { store, now }).length, DRAFT_MAX);
});

test('a browser that will not store is a box that works as before', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };

  assert.equal(readDraft('p', { store: broken }), '');
  assert.doesNotThrow(() => writeDraft('p', 'x', { store: broken }));
  assert.equal(readDraft('', { store: memoryStore() }), '', 'no conversation, nothing kept');
  assert.equal(readKept('anything'), '', 'no window at all');
  assert.doesNotThrow(() => writeKept('anything', 'x'));
});

test('written a moment after the typing stops, at once when flushed, and never when cancelled', async() => {
  const saved = [];
  const saver = draftSaver(() => saved.push(Date.now()), 30);

  saver.schedule();
  saver.schedule();
  saver.schedule();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(saved.length, 1, 'one write for a burst of typing');

  saver.schedule();
  saver.flush();
  assert.equal(saved.length, 2, 'flushed when the page is put away');
  saver.flush();
  assert.equal(saved.length, 2, 'nothing pending, nothing written');

  saver.schedule();
  saver.cancel();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(saved.length, 2);
});

test('open state: this tab\'s for a dialog, this browser\'s for a pick', () => {
  const local = memoryStore();
  const session = memoryStore();

  globalThis.window = { localStorage: local, sessionStorage: session };
  try {
    writeKept('conversation.lte-pr-1', 'p-1');
    writeKept('conversations-open', '1', 'session');
    assert.equal(readKept('conversation.lte-pr-1'), 'p-1');
    assert.equal(local.getItem('dev-extension.conversation.lte-pr-1'), 'p-1');
    assert.equal(readKept('conversations-open', 'session'), '1');
    assert.equal(readKept('conversations-open'), '', 'not this browser\'s');
    writeKept('conversations-open', '', 'session');
    assert.equal(session.getItem('dev-extension.conversations-open'), null);
  } finally {
    delete globalThis.window;
  }
});

test('every conversation\'s box keeps its draft: read back, written as typed, swapped by conversation, flushed when put away', () => {
  const chat = read('chat-conversation.ts');

  assert.match(chat, /const draft = ref\(readDraft\(paneId\.value\)\);/);
  assert.match(chat, /watch\(draft, \(text\) => \{\n\s+if \(text\.trim\(\)\) \{\n\s+draftSaving\.schedule\(\);\n\s+\} else \{\n\s+draftSaving\.cancel\(\);\n\s+writeDraft\(paneId\.value, ''\);/);
  assert.match(chat, /const keepDraft = \(pane: string\) => writeDraft\(pane, expandImages\(draft\.value, draftImages\.value\)\);/, 'pictures kept as the paths they are sent as');
  assert.match(chat, /draftSaving\.cancel\(\);\n\s+if \(before\) \{\n\s+keepDraft\(before\);\n\s+draft\.value = readDraft\(now\);/, 'the one left keeps its draft; from no conversation, the text stays');
  assert.match(chat, /window\.addEventListener\('pagehide', flushDraft\);/);
  assert.match(chat, /if \(document\.visibilityState === 'hidden'\) \{\n\s+flushDraft\(\);/, 'and when a phone puts the tab away');
  assert.match(chat, /document\.addEventListener\('visibilitychange', flushDraftHidden\);/);
  assert.match(chat, /onBeforeUnmount\(\(\) => \{[\s\S]*?flushDraft\(\);/);
});

test('what was open comes back: the phone\'s list and its conversation, a workspace\'s picked conversation and its sheet', () => {
  const shell = read('pages/DevShell.vue');

  assert.match(shell, /conversations: readKept\('conversations-open', 'session'\) === '1',/);
  assert.match(shell, /conversations\(open\) \{\n\s+writeKept\('conversations-open', open \? '1' : '', 'session'\);/);

  const list = read('components/GlobalConversations.vue');

  assert.match(list, /const kept = readKept\('conversations-chat', 'session'\);\n\n\s+if \(kept && !this\.chat && this\.sessions\.some\(\(s\) => s\.id === kept\)\) \{\n\s+this\.open\(\{ id: kept \}\);/);
  assert.match(list, /this\.chat = '';\n\s+writeKept\('conversations-chat', '', 'session'\);/);

  const rail = read('components/WorkspaceRail.vue');

  assert.match(rail, /writeKept\(`conversation\.\$\{ this\.workspace\.name \}`, id\);/);
  assert.match(rail, /liveShown: this\.workspace\?\.name \? readKept\(`conversation\.\$\{ this\.workspace\.name \}`\) : '',/);
  assert.match(rail, /this\.liveShown = hasOpen\(kept\) \? kept : open\[open\.length - 1\]\?\.id \|\| '';/);
  assert.match(rail, /this\.currentConversation = hasOpen\(kept\) \? kept : \(hasOpen\(this\.liveShown\) \? this\.liveShown : own\[own\.length - 1\]\?\.id \|\| ''\);/);
  assert.match(rail, /const open = sheet && this\.narrow && !this\.phoneChat && this\.railConversations\.find\(\(c\) => c\.id === sheet\);/);
  // Its dialog going (back, ×, Escape: ConversationModal's one way out) forgets it.
  assert.match(rail, /closePhoneChat\(\) \{\n\s+this\.phoneChat = '';\n\s+writeKept\(`phone-chat\.\$\{ this\.workspace\.name \}`, '', 'session'\);/);
});

test('"Approved by" opens the approvals: each one\'s words or "No message", and a link to it on GitHub', () => {
  const rail = read('components/WorkspaceRail.vue');

  // ── workspace design (2026-11-27) ── one of the review links (WorkspaceLinks), which says it to the rail.
  assert.match(read('components/WorkspaceLinks.vue'), /<UiLinkAction\n\s+v-if="approval"[\s\S]*?data-testid="dev-for-review-approval"[\s\S]*?@click="\$emit\('approval'\)"/);
  assert.match(rail, /:approval="approvalChip"[\s\S]*?@approval="openApproval"/);
  assert.match(rail, /const notes = await approvalsOf\(pr, this\.repo\);/);
  assert.match(rail, /error: `The approvals could not be read from GitHub: \$\{ e\?\.message \|\| e \}`/);

  const modal = read('components/ApprovalDetails.vue');

  // The whole review since 2026-11-26: its words drawn as every body is (recordings as players), and each
  // thread it left drawn by the same card as everywhere else.
  assert.match(modal, /:html="bodyHtml\(approval\.body\)"/);
  assert.match(modal, /No message\./);
  assert.match(modal, /:href="approval\.url"[\s\S]*?Open the \{\{ approval\.state === 'APPROVED' \? 'approval' : 'review' \}\} on GitHub/);
  assert.match(modal, /<ThreadCard\s+v-for="t in approval\.threads"/);
  assert.match(rail, /<ApprovalDetails[\s\S]{0,600}:pr="\(status && status\.pr\) \|\| 0"/);
  assert.match(read('reviews.ts'), /at: String\(r\.submitted_at \|\| ''\),/);
});
