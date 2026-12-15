// How a file's path is cut where there is no room for it, for UiPath: at its words, from the front,
// keeping the last word of the name and its extension.
//
// Only the real extension is kept whole: the last suffix, and before it a part that belongs with
// it - `.test.ts`, `.po.ts`, `.d.ts`, `.json.br` - up to EXT_MAX characters. Everything after
// the first dot was the extension before, and Rancher names its models after the API group, so
// `management.cattle.io.globalrole.test.ts` kept `.cattle.io.globalrole.te` and lost the name.
// What gives way is whole words from the front, the directory's first (fitPath): never half a word,
// and the name's last word and its extension last of all - `…io.globalrole.test.ts`,
// `…DetailEdit.test.ts`, `…nav/Group.vue` - and a place's line number never. (pathParts' head and
// tail split is the name cut in two at its last word, which pathWords splits further.)
//
// Pure and import-free, so node tests load it as it is (tests/path-parts.test.mjs).

/** The longest extension kept whole. */
export const EXT_MAX = 12;

/** The part before the last suffix that belongs with it: what a test, a page object or a declaration is. */
const COMPOUND = new Set(['test', 'spec', 'po', 'd', 'stories', 'story', 'e2e', 'min', 'module']);

/** Suffixes of a compressed file, which keep the format they compress: `.json.br`. */
const COMPRESSED = new Set(['br', 'gz', 'zst', 'bz2', 'xz']);

/** The name's end, kept beside the extension when the name is long enough to cut. */
const TAIL_MIN = 3;
const TAIL_MAX = 16;
const CUT_FROM = 14;
const HEAD_MIN = 3;

/**
 * `{ dir, head, tail, ext }` of `path`: `dir` with its trailing slash ('' with `nameOnly`), the
 * name's beginning and end, and the extension.
 *
 * @param {string} path
 * @param {{ nameOnly?: boolean }} [options]
 */
export function pathParts(path, { nameOnly = false } = {}) {
  const text = String(path || '');
  const cut = text.lastIndexOf('/');
  const name = cut < 0 ? text : text.slice(cut + 1);
  const dir = nameOnly || cut < 0 ? '' : text.slice(0, cut + 1);
  const pieces = name.split('.');
  let ext = '';

  // A leading dot is a name (`.gitignore`), not an extension.
  if (pieces.length > 1 && pieces[pieces.length - 1] && !(pieces.length === 2 && !pieces[0])) {
    const last = pieces[pieces.length - 1];
    const before = pieces.length > 2 ? pieces[pieces.length - 2] : '';
    const compound = before && (COMPOUND.has(before) || (COMPRESSED.has(last) && before.length <= 5));

    ext = compound && before.length + last.length + 2 <= EXT_MAX ? `.${ before }.${ last }` : `.${ last }`;
    if (ext.length > EXT_MAX) {
      ext = '';
    }
  }
  const stem = ext ? name.slice(0, name.length - ext.length) : name;
  let head = stem;
  let tail = '';

  if (stem.length >= CUT_FROM) {
    // At the last separator, when what follows it is a word worth keeping; else its last letters.
    const at = Math.max(stem.lastIndexOf('-'), stem.lastIndexOf('.'), stem.lastIndexOf('_')) + 1;
    const word = at > 0 ? stem.slice(at) : '';
    const keep = word.length >= TAIL_MIN && word.length <= TAIL_MAX ? word.length : Math.min(10, Math.floor(stem.length / 2));

    head = stem.slice(0, stem.length - keep);
    tail = stem.slice(stem.length - keep);
    // A beginning of a letter or two is not worth an ellipsis of its own: it stays with the end.
    if (head.length < HEAD_MIN) {
      head = stem;
      tail = '';
    }
  }

  return {
    dir, head, tail, ext,
  };
}

// ── Cutting at words ──

/**
 * A file name's stem as the words it is read as: split after a dot, a dash or an underscore, and
 * before a capital that follows a small letter or a digit (camelCase), each separator staying with
 * the word before it. `RoleDetailEdit` is Role, Detail, Edit; `management.cattle.io.roletemplate`
 * is management., cattle., io., roletemplate. A leading dot stays with the word after it.
 */
export function nameWords(stem) {
  const words = [];
  let word = '';

  for (let i = 0; i < stem.length; i++) {
    const c = stem[i];
    const hump = /[A-Z]/.test(c) && i > 0 && /[a-z0-9]/.test(stem[i - 1]);

    if (hump && word) {
      words.push(word);
      word = '';
    }
    word += c;
    if (/[._-]/.test(c) && /[^._-]/.test(word)) {
      words.push(word);
      word = '';
    }
  }
  if (word) {
    words.push(word);
  }

  return words;
}

/** A place's line, or lines, after its path: `:169`, `:12-20`. */
const LINE = /:\d+(?:[-–]\d+)?$/;

/**
 * `path` as what can be left out and what cannot: `dir` (its segments, each with its slash) and
 * `head` (the name's words but the last) can go, from the front; `tail` (the last word) and `ext`
 * (pathParts' extension) are what a reader needs to tell the file from its neighbours, and `line`
 * (a place's `:169`, '' for a plain path) what tells one place in it from another, kept last of all.
 */
export function pathWords(path, { nameOnly = false } = {}) {
  const whole = String(path || '');
  const line = (whole.match(LINE) || [''])[0];
  const text = whole.slice(0, whole.length - line.length);
  const { dir, ext } = pathParts(text, { nameOnly });
  const name = text.slice(text.lastIndexOf('/') + 1);
  const words = nameWords(ext ? name.slice(0, name.length - ext.length) : name);
  const tail = words.pop() || '';

  return {
    dir: dir ? dir.split('/').filter(Boolean).map((segment) => `${ segment }/`) : [], head: words, tail, ext, line,
  };
}

/**
 * What of `words` is shown in `room`, by `measure` (text to width): whole words dropped from the
 * front - the directory first, then the name's leading words - behind one ellipsis, until the
 * rest fits. The last word and the extension are kept whole while they fit at all; past that they
 * are cut from the front too, a character at a time (`over`), and the line never: `…test.ts:169`,
 * and in the narrowest room `…:169`, which the drawing clips rather than lose the number.
 *
 * @returns {{ text: string, cut: boolean, over: boolean }}
 */
export function fitPath(words, room, measure) {
  const lead = [...words.dir, ...words.head];
  const line = words.line || '';
  const keep = `${ words.tail }${ words.ext }`;

  for (let k = 0; k <= lead.length; k++) {
    const text = `${ k ? '…' : '' }${ lead.slice(k).join('') }${ keep }${ line }`;

    if (measure(text) <= room) {
      return { text, cut: k > 0, over: false };
    }
  }
  // All of `keep` was the words' last try, so the characters start at one.
  let k = 1;

  while (k < keep.length && measure(`…${ keep.slice(k) }${ line }`) > room) {
    k++;
  }

  return { text: `…${ keep.slice(k) }${ line }`, cut: true, over: true };
}
