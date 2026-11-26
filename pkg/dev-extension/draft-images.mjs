// Pictures in a message being written, each one character of the draft.
//
// An attached image used to put its path in the box, `/workspace/.images/<pane>/2026-…png `, a
// line of text to read past and to delete a character at a time. Now it is one character from the
// Private Use Area, so the cursor steps over it, one Backspace takes it out, and it is drawn as the
// picture: the box's own font is given a face for those characters that is blank and as wide as a
// thumbnail (imageFontBytes), and a layer over the box draws the thumbnail where the character is
// (markImages). What is sent is the draft with each character back as its path (expandImages).
//
// A textarea, kept, rather than an editable element: everything the boxes do - the caret, the
// commands typed after a slash, the keys - is written against a textarea's value.

/** The first character a picture can be, and how many there are. */
export const IMAGE_FIRST = 0xE000;
export const IMAGE_SLOTS = 256;
/** The font face that gives those characters their width. */
export const IMAGE_FONT = 'mc-chat-img';
/** How wide one is, in thousandths of the type size, and how high the face's line reaches. */
const IMAGE_ADVANCE = 1600;
const IMAGE_ASCENT = 900;
const IMAGE_DESCENT = 150;

const IMAGE_CHARS = /[-]/g;

/** Whether a character is one a picture can be. */
export function isImageChar(ch) {
  const code = String(ch || '').charCodeAt(0);

  return String(ch || '').length === 1 && code >= IMAGE_FIRST && code < IMAGE_FIRST + IMAGE_SLOTS;
}

/**
 * A character for a new picture: the first that is neither in the draft nor holding one, or ''
 * when all of them are (256 pictures in one message).
 */
export function freeImageChar(draft, images) {
  for (let i = 0; i < IMAGE_SLOTS; i++) {
    const ch = String.fromCharCode(IMAGE_FIRST + i);

    if (!String(draft || '').includes(ch) && !images?.[ch]) {
      return ch;
    }
  }

  return '';
}

/**
 * The draft as it is sent: each picture's character replaced by its path. One whose picture is not
 * held - typed from somewhere else - is dropped, since there is nothing it could name.
 */
export function expandImages(text, images) {
  return String(text || '').replace(IMAGE_CHARS, (ch) => images?.[ch]?.path || '');
}

const escapeAttr = (text) => String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Already-escaped draft HTML with each picture's character wrapped where it sits, for the layer over
 * the box. The character stays inside the wrapper, so the layer keeps the box's exact text and
 * wrapping; the thumbnail is laid over it.
 */
export function markImages(html, images) {
  return String(html || '').replace(IMAGE_CHARS, (ch) => {
    const held = images?.[ch];

    return held ? `<span class="mc-chat__draft-img">${ ch }<img src="${ escapeAttr(held.url || '') }" alt=""></span>` : ch;
  });
}

/* ── The font ──────────────────────────────────────────────────────────────────────────────────── */

function table(size, write) {
  const view = new DataView(new ArrayBuffer(size));
  let at = 0;
  const w = {
    u8:  (v) => { view.setUint8(at, v); at += 1; },
    u16: (v) => { view.setUint16(at, v & 0xFFFF); at += 2; },
    i16: (v) => { view.setInt16(at, v); at += 2; },
    u32: (v) => { view.setUint32(at, v >>> 0); at += 4; },
    tag: (s) => { for (const c of s) { view.setUint8(at, c.charCodeAt(0)); at += 1; } },
  };

  write(w);
  if (at !== size) {
    throw new Error(`a font table wrote ${ at } bytes of ${ size }`);
  }

  return new Uint8Array(view.buffer);
}

function checksum(bytes) {
  const padded = new Uint8Array((bytes.length + 3) & ~3);

  padded.set(bytes);
  const view = new DataView(padded.buffer);
  let sum = 0;

  for (let i = 0; i < padded.length; i += 4) {
    sum = (sum + view.getUint32(i)) >>> 0;
  }

  return sum;
}

/**
 * A TrueType font of two glyphs: the `.notdef` every font has, and one with no outline and the
 * width of a thumbnail, which every picture character maps to. Built here rather than shipped as a
 * file, being a few hundred bytes, and every table Chrome's font sanitizer asks for is present.
 */
export function imageFontBytes() {
  const name = 'McChatImg';
  const strings = [[1, name], [2, 'Regular'], [3, `${ name } 1.0`], [4, name], [5, 'Version 1.0'], [6, name]];
  const utf16 = strings.map(([, s]) => [...s].flatMap((c) => [0, c.charCodeAt(0)]));
  const nameSize = 6 + 12 * strings.length + utf16.reduce((n, s) => n + s.length, 0);

  const tables = {
    'OS/2': table(96, (w) => {
      w.u16(4); w.i16(IMAGE_ADVANCE); w.u16(400); w.u16(5); w.u16(0);
      [650, 600, 0, 75, 650, 600, 0, 350, 50, 300].forEach(w.i16);
      w.i16(0);
      for (let i = 0; i < 10; i++) {
        w.u8(0);
      }
      // The Private Use Area is bit 60 of the Unicode ranges.
      w.u32(0); w.u32(1 << 28); w.u32(0); w.u32(0);
      w.tag('NONE');
      w.u16(0x0040); w.u16(IMAGE_FIRST); w.u16(IMAGE_FIRST + IMAGE_SLOTS - 1);
      w.i16(IMAGE_ASCENT); w.i16(-IMAGE_DESCENT); w.i16(0);
      w.u16(IMAGE_ASCENT); w.u16(IMAGE_DESCENT);
      w.u32(1); w.u32(0);
      w.i16(500); w.i16(700);
      w.u16(0); w.u16(32); w.u16(0);
    }),
    /*
     * Format 4, two segments: the pictures, and the 0xFFFF every table ends with. Every picture
     * names glyph 1 through the glyph array, since a segment's delta alone would give each
     * character the next glyph along.
     */
    cmap: table(12 + 32 + 2 * IMAGE_SLOTS, (w) => {
      w.u16(0); w.u16(1);
      w.u16(3); w.u16(1); w.u32(12);
      w.u16(4); w.u16(32 + 2 * IMAGE_SLOTS); w.u16(0); w.u16(4); w.u16(4); w.u16(1); w.u16(0);
      w.u16(IMAGE_FIRST + IMAGE_SLOTS - 1); w.u16(0xFFFF);
      w.u16(0);
      w.u16(IMAGE_FIRST); w.u16(0xFFFF);
      w.u16(0); w.u16(1);
      // From this segment's own offset to the array: past the one offset after it.
      w.u16(4); w.u16(0);
      for (let i = 0; i < IMAGE_SLOTS; i++) {
        w.u16(1);
      }
    }),
    // `.notdef` a rectangle (34 bytes, padded to 36); the picture glyph empty, as a space's is.
    glyf: table(36, (w) => {
      w.i16(1); w.i16(50); w.i16(0); w.i16(450); w.i16(700);
      w.u16(3); w.u16(0);
      for (let i = 0; i < 4; i++) {
        w.u8(1);
      }
      [50, 400, 0, -400].forEach(w.i16);
      [0, 0, 700, 0].forEach(w.i16);
      w.u16(0);
    }),
    head: table(54, (w) => {
      w.u32(0x00010000); w.u32(0x00010000); w.u32(0); w.u32(0x5F0F3CF5);
      w.u16(0x000B); w.u16(1000);
      w.u32(0); w.u32(0); w.u32(0); w.u32(0);
      w.i16(50); w.i16(0); w.i16(450); w.i16(700);
      w.u16(0); w.u16(8); w.i16(2); w.i16(0); w.i16(0);
    }),
    hhea: table(36, (w) => {
      w.u16(1); w.u16(0); w.i16(IMAGE_ASCENT); w.i16(-IMAGE_DESCENT); w.i16(0);
      w.u16(IMAGE_ADVANCE); w.i16(0); w.i16(0); w.i16(450);
      w.i16(1); w.i16(0); w.i16(0);
      w.i16(0); w.i16(0); w.i16(0); w.i16(0);
      w.i16(0); w.u16(2);
    }),
    hmtx: table(8, (w) => {
      w.u16(500); w.i16(50);
      w.u16(IMAGE_ADVANCE); w.i16(0);
    }),
    loca: table(6, (w) => {
      w.u16(0); w.u16(18); w.u16(18);
    }),
    maxp: table(32, (w) => {
      w.u32(0x00010000); w.u16(2); w.u16(4); w.u16(1); w.u16(0); w.u16(0); w.u16(2);
      for (let i = 0; i < 8; i++) {
        w.u16(0);
      }
    }),
    name: table(nameSize, (w) => {
      w.u16(0); w.u16(strings.length); w.u16(6 + 12 * strings.length);
      let offset = 0;

      strings.forEach(([id], i) => {
        w.u16(3); w.u16(1); w.u16(0x0409); w.u16(id); w.u16(utf16[i].length); w.u16(offset);
        offset += utf16[i].length;
      });
      utf16.flat().forEach(w.u8);
    }),
    post: table(32, (w) => {
      w.u32(0x00030000); w.u32(0); w.i16(-100); w.i16(50);
      for (let i = 0; i < 5; i++) {
        w.u32(0);
      }
    }),
  };

  const tags = Object.keys(tables).sort();
  const header = 12 + 16 * tags.length;
  const offsets = [];
  let size = header;

  for (const tag of tags) {
    offsets.push(size);
    size += (tables[tag].length + 3) & ~3;
  }
  const font = new Uint8Array(size);
  const view = new DataView(font.buffer);
  const pow = 2 ** Math.floor(Math.log2(tags.length));

  view.setUint32(0, 0x00010000);
  view.setUint16(4, tags.length);
  view.setUint16(6, pow * 16);
  view.setUint16(8, Math.log2(pow));
  view.setUint16(10, tags.length * 16 - pow * 16);
  tags.forEach((tag, i) => {
    const record = 12 + 16 * i;

    [...tag].forEach((c, j) => view.setUint8(record + j, c.charCodeAt(0)));
    view.setUint32(record + 4, checksum(tables[tag]));
    view.setUint32(record + 8, offsets[i]);
    view.setUint32(record + 12, tables[tag].length);
    font.set(tables[tag], offsets[i]);
  });
  // The whole font's checksum, made to come out at the constant the format names.
  view.setUint32(offsets[tags.indexOf('head')] + 8, (0xB1B0AFBA - checksum(font)) >>> 0);

  return font;
}

let imageFontAdded = false;

/** Give the page the font, once. Nothing where there is no page or no font loading to use. */
export function ensureImageFont() {
  if (imageFontAdded || typeof document === 'undefined' || !document.fonts || typeof FontFace === 'undefined') {
    return;
  }
  imageFontAdded = true;
  try {
    const face = new FontFace(IMAGE_FONT, imageFontBytes().buffer, { unicodeRange: `U+${ IMAGE_FIRST.toString(16).toUpperCase() }-${ (IMAGE_FIRST + IMAGE_SLOTS - 1).toString(16).toUpperCase() }` });

    document.fonts.add(face);
    face.load().catch(() => undefined);
  } catch {
    // A font the browser will not take leaves the characters as whatever its fallback draws.
  }
}

/**
 * Put the picture face in front of an element's own fonts, so its picture characters take a
 * thumbnail's width and nothing else changes. For the box and the layer over it alike: the two
 * must agree about every pixel of type.
 */
export function useImageFont(el) {
  const node = el?.$el || el;

  if (!node || typeof getComputedStyle !== 'function') {
    return;
  }
  ensureImageFont();
  const family = getComputedStyle(node).fontFamily || '';

  if (!family.includes(IMAGE_FONT)) {
    node.style.fontFamily = `'${ IMAGE_FONT }', ${ family || 'sans-serif' }`;
  }
}
