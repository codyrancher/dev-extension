// A picture in a message being written is one character, drawn as its thumbnail and sent as its
// path (draft-images.mjs, chat-conversation.ts's attachImage and send, the layers in ChatPane.vue
// and components/chat/ChatComposer.vue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  IMAGE_FIRST, IMAGE_SLOTS, isImageChar, freeImageChar, expandImages, markImages, imageFontBytes,
} from '../draft-images.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const A = String.fromCharCode(IMAGE_FIRST);
const B = String.fromCharCode(IMAGE_FIRST + 1);

test('a picture is one character of the Private Use Area, the first one free', () => {
  assert.equal(isImageChar(A), true);
  assert.equal(isImageChar(String.fromCharCode(IMAGE_FIRST + IMAGE_SLOTS)), false);
  assert.equal(isImageChar('a'), false);
  assert.equal(isImageChar(`${ A }${ A }`), false);

  assert.equal(freeImageChar('', {}), A);
  assert.equal(freeImageChar(`look ${ A } here`, {}), B, 'one in the draft is taken');
  assert.equal(freeImageChar('', { [A]: { path: '/x.png', url: '' } }), B, 'and so is one held for an undo');
  const full = Object.fromEntries(Array.from({ length: IMAGE_SLOTS }, (_, i) => [String.fromCharCode(IMAGE_FIRST + i), { path: 'p', url: '' }]));

  assert.equal(freeImageChar('', full), '', 'all taken: the caller writes the path instead');
});

test('the draft is sent with each picture written out as its path, and a stray character dropped', () => {
  const images = { [A]: { path: '/workspace/.images/agent-3/a.png', url: 'blob:x' }, [B]: { path: '/workspace/.images/agent-3/b.jpg', url: '' } };

  assert.equal(expandImages(`see ${ A } and ${ B } `, images), 'see /workspace/.images/agent-3/a.png and /workspace/.images/agent-3/b.jpg ');
  assert.equal(expandImages(`pasted from elsewhere ${ String.fromCharCode(IMAGE_FIRST + 9) }`, images), 'pasted from elsewhere ');
  assert.equal(expandImages('no pictures', images), 'no pictures');
});

test('the layer keeps the character where it is and lays the thumbnail over it', () => {
  const html = markImages(`a &lt;b&gt; ${ A } c`, { [A]: { path: '/p.png', url: 'blob:https://h/"x' } });

  assert.equal(html, `a &lt;b&gt; <span class="mc-chat__draft-img">${ A }<img src="blob:https://h/&quot;x" alt=""></span> c`);
  assert.equal(markImages(`${ B }`, {}), B, 'a character with no picture is left as it is');
});

test('the font: an sfnt whose tables are in order, checked, and map every picture to the blank glyph', () => {
  const font = imageFontBytes();
  const view = new DataView(font.buffer);
  const count = view.getUint16(4);
  const tables = {};

  assert.equal(view.getUint32(0), 0x00010000);
  for (let i = 0; i < count; i++) {
    const at = 12 + 16 * i;
    const tag = String.fromCharCode(...font.slice(at, at + 4));

    tables[tag] = { offset: view.getUint32(at + 8), length: view.getUint32(at + 12) };
    assert.equal(tables[tag].offset % 4, 0, `${ tag } starts on four bytes`);
  }
  assert.deepEqual(Object.keys(tables), ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']);

  // The whole font sums to the constant the format names.
  let sum = 0;

  for (let i = 0; i < font.length; i += 4) {
    sum = (sum + view.getUint32(i)) >>> 0;
  }
  assert.equal(sum, 0xB1B0AFBA);

  // The cmap's format 4 subtable: two segments, the pictures through the glyph array to glyph 1.
  const cmap = tables.cmap.offset + 12;

  assert.equal(view.getUint16(cmap), 4);
  assert.equal(view.getUint16(cmap + 6), 4, 'two segments');
  assert.equal(view.getUint16(cmap + 14), IMAGE_FIRST + IMAGE_SLOTS - 1);
  assert.equal(view.getUint16(cmap + 20), IMAGE_FIRST);
  const array = cmap + 32;

  for (let i = 0; i < IMAGE_SLOTS; i++) {
    assert.equal(view.getUint16(array + 2 * i), 1);
  }
  // The blank glyph is 1.6 em wide; the maximum advance says so too.
  assert.equal(view.getUint16(tables.hmtx.offset + 4), 1600);
  assert.equal(view.getUint16(tables.hhea.offset + 10), 1600);
});

test('the conversation: a pasted picture goes in as its character, and send writes the paths after the uploads', () => {
  const chat = read('chat-conversation.ts');

  assert.match(chat, /const mark = freeImageChar\(draft\.value, draftImages\.value\);/);
  assert.match(chat, /draft\.value = `\$\{ draft\.value \}\$\{ draft\.value && !draft\.value\.endsWith\(' '\) \? ' ' : '' \}\$\{ mark \|\| path \} `;/);
  // A path that moves (a JPEG that came out PNG, agents-api's own directory) moves the entry, not the text.
  assert.match(chat, /rename\(path\.replace\(\/\\\.\[\^\.\]\+\$\/, `\.\$\{ extension \}`\)\);/);
  assert.match(chat, /if \(written !== path\) \{\n\s+rename\(written\);/);
  // Read after the uploads, so a path an upload moved is the one sent.
  assert.match(chat, /await Promise\.all\(uploads\.value\);\n\s+\}\n(\s+\/\/[^\n]*\n)+\s+const text = expandImages\(draft\.value, draftImages\.value\)\.trim\(\);/);
  // Out of the box when Enter is pressed, the pictures kept until the send is known to have gone (2026-11-20).
  assert.match(chat, /draft\.value = '';\n\s+draftImages\.value = \{\};/);
  assert.match(chat, /releaseImages\(held\.images\);\n\s+error\.value = '';\n(\s+\/\/[^\n]*\n)?(\s+if \(!isCommand\) \{\n\s+taskDone\([^\n]*\n\s+\}\n)?\s+\} catch \(e: any\) \{\n\s+unsent\(\);/);
  assert.match(chat, /return `\$\{ markImages\(escape\(draft\.value\)/);
});

test('the boxes: both take the picture face and draw the thumbnails on a layer over themselves', () => {
  const pane = read('components/ChatPane.vue');

  assert.match(pane, /useImageFont\(this\.\$refs\.box\);\n\s+useImageFont\(this\.\$refs\.ghost\);/);
  assert.match(pane, /<UiRichText\n\s+ref="ghost"[\s\S]{0,80}:html="draftMarked"/);
  assert.match(read('ui/base/UiRichText.vue'), /:deep\(\.mc-chat__draft-img\) \{/);

  const composer = read('components/chat/ChatComposer.vue');

  assert.match(composer, /onMounted\(\(\) => useImageFont\(elOf\(box\.value\)\)\);/);
  assert.match(composer, /v-if="pictured"\n\s+ref="layer"\n\s+aria-hidden="true"\n\s+v-html="pictured"/);
  for (const host of ['components/focus/FocusChatBar.vue', 'components/focus/InlineChat.vue']) {
    assert.match(read(host), /:images="draftImages"/, host);
  }
});
