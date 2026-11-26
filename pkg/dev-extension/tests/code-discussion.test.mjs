// The one discussion panel (components/code/CodeDiscussion.vue): what every discussion of code does
// the same way, whichever view it is opened from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(PKG, 'components/code/CodeDiscussion.vue'), 'utf8');

test('on a phone a discussion is a full-screen sheet: up when it was opened by a press, a row when it was put back, and back takes it down', () => {
  assert.match(source, /if \(narrow\.value && props\.sheetOnMount\) \{\n\s+nextTick\(openSheet\);/);
  assert.match(source, /<UiModal\n\s+v-if="narrow && sheet"/);
  assert.match(source, /history\.pushState\(\{ \.\.\.\(history\.state \|\| \{\}\), devDiscussionSheet: true \}, ''\);/);
  assert.match(source, /window\.addEventListener\('popstate', onSheetPop\);/);
  assert.match(source, /data-testid="discussion-sheet-open"/, 'the row opens it again');
});

test('a discussion with nothing said waits for its question, and starts with it', () => {
  assert.match(source, /const waiting = computed\(\(\) => !current\.value && props\.opener && !props\.initialMessage/);
  assert.match(source, /\} else if \(!props\.opener \|\| props\.initialMessage\) \{\n\s+start\(\);/, 'only a discussion with something to say starts as it opens');
  assert.match(source, /const title = props\.titleFor \? props\.titleFor\(message\) : props\.title;/, 'named by its question when the caller asks');
});

test('it reattaches rather than starting a second conversation for the same thing', () => {
  assert.match(source, /if \(current\.value\) \{\n\s+focusConversation\(current\.value\);/);
  assert.match(source, /const existing = props\.reuse \? \(await listConversations\(props\.workspace\)\.catch\(\(\) => \[\]\)\)\.find\(\(c\) => c\.title === title\) : undefined;/);
  assert.match(source, /emit\('session', conversation\.id, title\);/);
});
