// A dialog that Back closes keeps a history entry of its own, and its × goes back through it: the conversation dialog
// and the conversation list. Each marked its entry with what kind it was (`true`, a count), and every entry pushed over
// it copies the marks under it, so after a reload (a Live tab reloads onto each build) the entry a × went back to
// still had the mark, and the × did nothing the first time or two. The person, 2026-12-05: "The close button on
// modals appears to only be working sometimes now."
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { historyEntryIs, historyEntryMark, historyEntryState } from '../history-entry.mjs';
import { CONVERSATION_MODAL_HISTORY_KEY as CONVERSATION, conversationModalRegistry } from '../conversation-modal.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const LIST = 'devConversations';

/** A tab's session history, as much of it as these dialogs use. A reload stays on its entry, state and all. */
function tabHistory() {
  const entries = [{ position: 0 }];
  let at = 0;
  let listeners = [];

  return {
    get state() {
      return entries[at];
    },
    peek(offset) {
      return entries[at + offset];
    },
    pushState(state) {
      entries.splice(at + 1);
      entries.push(JSON.parse(JSON.stringify(state)));
      at += 1;
    },
    back() {
      if (at > 0) {
        at -= 1;
        listeners.forEach((fn) => fn());
      }
    },
    onPop(fn) {
      listeners.push(fn);
    },
    reload() {
      listeners = [];
    },
  };
}

/** The conversation list (GlobalConversations): its entry, and its × going back through it. */
function list(history) {
  const mark = historyEntryMark('conversations');
  const layer = { open: true, mark };

  history.pushState(historyEntryState(history.state, LIST, mark));
  history.onPop(() => {
    if (layer.open && !historyEntryIs(history.state, LIST, mark)) {
      layer.open = false;
    }
  });
  layer.close = () => history.back();

  return layer;
}

/** The conversation dialog (ConversationModal), on the page-wide registry it shares with every other one. */
function conversation(history, registry, token) {
  const layer = { open: true };
  const own = () => historyEntryIs(history.state, CONVERSATION, registry.mark);
  const { push } = registry.open(token);

  if (push) {
    const mark = historyEntryMark('conversation');

    history.pushState(historyEntryState(history.state, CONVERSATION, mark));
    registry.pushed(mark);
  }
  history.onPop(() => {
    if (!own() && registry.popped(token)) {
      layer.open = false;
    }
  });
  layer.close = () => {
    if (registry.shown === token && registry.entry && own()) {
      history.back();
    } else {
      layer.open = false;
    }
  };

  return layer;
}

test('a mark is never given to two entries, in one page or across a reload of it', async() => {
  const again = await import(`../history-entry.mjs?reload=${ Date.now() }`);
  const marks = new Set();

  for (let i = 0; i < 500; i++) {
    marks.add(historyEntryMark('conversation'));
    marks.add(again.historyEntryMark('conversation'));
  }
  assert.equal(marks.size, 1000);
  assert.match(historyEntryMark('conversations'), /^conversations:/);
});

test('an entry keeps the state under it, vue-router\'s position and the marks of the layers under it', () => {
  const under = { position: 3, [LIST]: 'conversations:a' };
  const state = historyEntryState(under, CONVERSATION, 'conversation:b');

  assert.deepEqual(state, { position: 3, [LIST]: 'conversations:a', [CONVERSATION]: 'conversation:b' });
  assert.deepEqual(under, { position: 3, [LIST]: 'conversations:a' }, 'the state under it is not changed');
  assert.deepEqual(historyEntryState(null, LIST, 'm'), { [LIST]: 'm' });
});

test('only the mark an entry was pushed with is its own: not a copy of another, and not a kind', () => {
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:b' }, CONVERSATION, 'conversation:b'), true);
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:a' }, CONVERSATION, 'conversation:b'), false);
  assert.equal(historyEntryIs({ [CONVERSATION]: true }, CONVERSATION, 'conversation:b'), false);
  assert.equal(historyEntryIs({ [CONVERSATION]: 'conversation:b' }, CONVERSATION, ''), false, 'no mark is no entry');
  assert.equal(historyEntryIs(null, CONVERSATION, 'conversation:b'), false);
});

test('the conversation\'s × and the list\'s × each close at the first press, fresh and after a reload', () => {
  const history = tabHistory();

  // Fresh: the list, a conversation over it, and the conversation's entry carrying the list's mark under it.
  let registry = conversationModalRegistry();
  let shown = list(history);
  let chat = conversation(history, registry, 1);

  assert.equal(historyEntryIs(history.state, LIST, shown.mark), true, 'a pop onto the conversation still has the list up');
  chat.close();
  assert.equal(chat.open, false, 'the conversation closes at the first ×');
  assert.equal(shown.open, true, 'and the list under it stays');

  // A Live tab reloads onto a new build with both up: it stays on the conversation's entry, and the page that comes
  // up opens both again (page-memory.mjs), each pushing over the old entry and copying its marks.
  conversation(history, registry, 2);
  history.reload();
  registry = conversationModalRegistry();
  shown = list(history);
  chat = conversation(history, registry, 1);

  // What a test for the kind alone took for the dialog's own entry: the ones under it carry copies of both kinds.
  assert.ok(history.peek(-1)[CONVERSATION] && history.peek(-1)[LIST], 'the list\'s new entry copies the old conversation\'s mark');
  assert.ok(history.peek(-2)[LIST], 'and the entry the reload stayed on has the old list\'s');
  chat.close();
  assert.equal(chat.open, false, 'the conversation closes at the first × after a reload');
  assert.equal(shown.open, true);
  shown.close();
  assert.equal(shown.open, false, 'the list closes at the first × after a reload');
});

test('a conversation that takes another\'s place takes its entry, and its × still closes', () => {
  const history = tabHistory();
  const registry = conversationModalRegistry();

  conversation(history, registry, 1);
  const second = conversation(history, registry, 2);

  second.close();
  assert.equal(second.open, false);
  assert.equal(history.state[CONVERSATION], undefined, 'back on the page under it');
});

test('the conversation dialog and the list mark their entries with an id of the entry, and test for that id', () => {
  const modal = source('components/ConversationModal.vue');
  const listSource = source('components/GlobalConversations.vue');

  assert.match(modal, /history\.pushState\(historyEntryState\(history\.state, CONVERSATION_MODAL_HISTORY_KEY, mark\), ''\);\n\s+registry\.pushed\(mark\);/);
  assert.match(modal, /return historyEntryIs\(history\.state, CONVERSATION_MODAL_HISTORY_KEY, mark\);/);
  assert.match(modal, /const mark = registry\.mark;\n\s+const \{ pop \} = registry\.closed\(this\.token\);/, 'the mark is read before closed() forgets it');
  assert.match(modal, /if \(pop && ownEntry\(mark\)\) \{/);
  assert.doesNotMatch(modal, /\[CONVERSATION_MODAL_HISTORY_KEY\]: true/);
  assert.doesNotMatch(modal, /!!history\.state\?\.\[CONVERSATION_MODAL_HISTORY_KEY\]/);

  assert.match(listSource, /history\.pushState\(historyEntryState\(history\.state, HISTORY_KEY, mark\), ''\);/);
  assert.match(listSource, /if \(historyEntryIs\(history\.state, HISTORY_KEY, this\.entryMark\)\) \{\n\s+return;\n\s+\}/);
  assert.doesNotMatch(listSource, /history\.state\?\.\[HISTORY_KEY\]/);
  assert.doesNotMatch(listSource, /\[HISTORY_KEY\]: this\.entries \+ 1/);
});

test('the registry keeps the mark of the entry it pushed until back or closing takes the entry', () => {
  const registry = conversationModalRegistry();

  registry.open(1);
  registry.pushed('conversation:a');
  assert.equal(registry.mark, 'conversation:a');
  assert.equal(registry.entry, true);
  assert.deepEqual(registry.open(2), { replaced: 1, push: false });
  assert.equal(registry.mark, 'conversation:a', 'the one that takes the place takes the entry and its mark');
  assert.equal(registry.popped(2), true);
  assert.equal(registry.mark, '');
  registry.open(3);
  registry.pushed('conversation:b');
  assert.deepEqual(registry.closed(3), { pop: true });
  assert.equal(registry.mark, '');
  assert.equal(registry.entry, false);
});

test('the workspace modal\'s own entry is at layer 0, whatever layer the entry under it was at', () => {
  // A reload with a dialog open inside the workspace modal stays on that dialog's entry, `workspaceLayer: 1`; copied
  // into the next modal's own entry, a Back onto it read as one layer still open, and closed nothing.
  assert.match(source('components/WorkspaceModal.vue'), /window\.history\.pushState\(\{ \.\.\.\(window\.history\.state \|\| \{\}\), workspaceModal: this\.token, workspaceLayer: 0 \}, ''\);/);
});
