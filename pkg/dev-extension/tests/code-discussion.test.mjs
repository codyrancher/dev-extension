// The one discussion panel (components/code/CodeDiscussion.vue): what every discussion of code does
// the same way, whichever view it is opened from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'components/code/CodeDiscussion.vue'), 'utf8');

test('on a phone a discussion opens in the conversation dialog: up when it was opened by a press, folded when it was put back; back closes it', () => {
  assert.match(source, /if \(narrow\.value && props\.sheetOnMount\) \{\n\s+nextTick\(openSheet\);/);
  // The one dialog every conversation opens in, which keeps the history entry: none of the discussion's own.
  assert.match(source, /<ConversationModal\n\s+v-if="narrow && sheet"\n\s+:title="heading\.title"\n\s+:about="heading\.about"\n\s+@close="closeSheet"/);
  assert.match(source, /const heading = computed\(\(\) => conversationModalDiscussionHeading\(props\.where\)\);/, '"Discussing: <file>:<line>"');
  assert.doesNotMatch(source, /history\.pushState|popstate|devDiscussionSheet/);
  // Its dialog going closes the discussion, as its Discuss does on a desktop; the conversation keeps running.
  assert.match(source, /function closeSheet\(\) \{\n\s+if \(!sheet\.value\) \{\n\s+return;\n\s+\}\n\s+sheet\.value = false;\n\s+emit\('close'\);/);
});

test('a phone\'s discussion dialog draws no code: the header names the place, the conversation keeps the screen', () => {
  const modal = source.slice(source.indexOf('<ConversationModal'), source.indexOf('</ConversationModal>'));

  assert.ok(modal.length > 100);
  assert.doesNotMatch(source, /DiscussionContext|sheetAnchor|readSheetAnchor/, 'no comment or code over the conversation');
  assert.doesNotMatch(modal, /CodeView|UiCodeLines|DiscussionContext|:anchor=/);
  assert.match(modal, /data-testid="discussion-sheet"/);
});

test('a discussion with nothing said waits for its question, and starts with it', () => {
  assert.match(source, /const waiting = computed\(\(\) => !current\.value && props\.opener && !props\.initialMessage/);
  assert.match(source, /\} else if \(!props\.opener \|\| props\.initialMessage\) \{\n\s+start\(\);/, 'only a discussion with something to say starts as it opens');
  assert.match(source, /const title = props\.titleFor \? props\.titleFor\(message\) : props\.title;/, 'named by its question when the caller asks');
});

test('it reattaches rather than starting a second conversation for the same thing', () => {
  assert.match(source, /if \(current\.value\) \{\n\s+if \(pressed\) \{\n\s+focusConversation\(current\.value\);/, 'a known conversation is reattached, never started again');
  // The agent is started before the list is read, and one that did not come up is said: a list it could not answer read
  // as "no such discussion", and a second one was made beside it.
  assert.match(source, /const existing = props\.reuse \? \(await listConversations\(props\.workspace, \{ wake: true, again: true \}\)\.catch\(\(e\) => \{\n\s+if \(e\?\.agentDown\) \{\n\s+throw e;\n\s+\}\n\n\s+return \[\];\n\s+\}\)\)\.find\(\(c\) => c\.title === title\) : undefined;/);
  assert.match(source, /emit\('session', conversation\.id, title\);/);
});

test('no row: folded or with its phone dialog down it draws nothing, and the item\'s Discuss shows it', () => {
  assert.match(source, /const asRow = ref\(props\.collapsed\);/);
  assert.match(source, /const drawn = computed\(\(\) => !narrow\.value && !asRow\.value\);/);
  assert.match(source, /const shown = computed\(\(\) => \(narrow\.value \? sheet\.value : !asRow\.value\)\);/);
  assert.match(source, /const capped = computed\(\(\) => !props\.fill && drawn\.value\);/, 'folded, no fixed height and no Taller');
  assert.match(source, /<Stack\n\s+v-if="drawn"/, 'nothing drawn, not even a header, when it is folded or on a phone');
  assert.doesNotMatch(source, /discussion-sheet-open|openRow/, 'the row and its Open are gone');
  assert.match(source, /if \(!asRow\.value\) \{\n\s+wake\(true\);\n\s+\}/, 'a collapsed one neither reattaches nor starts as it mounts');
  // Its Discuss shows it: the dialog on a phone, the box on a desktop, the cursor in it.
  assert.match(source, /function show\(pressed = true\) \{\n\s+if \(narrow\.value\) \{\n\s+sheet\.value = true;\n\s+\}\n\s+if \(asRow\.value\) \{\n\s+asRow\.value = false;\n\s+wake\(pressed\);/);
  assert.match(source, /defineExpose\(\{ show \}\);/);
  assert.match(source, /watch\(shown, \(on\) => emit\('shown', on\)\);/, 'its Discuss hears whether it is on screen');
  // A landing shows it without taking the cursor.
  assert.match(source, /function raise\(\) \{\n\s+show\(false\);/);
  // An answer arriving unread draws it whole, without taking the cursor; going collapsed again never folds it under the person.
  assert.match(source, /watch\(\(\) => props\.collapsed, \(now\) => \{\n\s+if \(!now && asRow\.value\) \{\n\s+asRow\.value = false;\n\s+wake\(false\);/);
  assert.match(source, /function wake\(pressed: boolean\) \{\n\s+if \(current\.value\) \{\n\s+if \(pressed\) \{\n\s+focusConversation\(current\.value\);/);
});

test('a desktop discussion\'s header has its pane\'s Terminal/Chat switch, not the transcript', () => {
  assert.match(source, /provide\(CONVERSATION_HEAD, head\);/);
  assert.match(source, /<ConversationViewSwitch\n\s+:head="head"\n\s+:session="current"\n\s+\/>/);
});
