// What UiAttentionStrip's boxes say, kept apart from the component so the node tests can hold it: each state's glyph,
// its word and its tone on the canonical --status-* palette, a box's accessible name, and the condensed bar's line.

/**
 * Each box state: a glyph as well as a color, so the state reads without the color. The last five are what happened to
 * a thread of the person's since their review (the walk's Yours view): replied to, mentions them, its code changed,
 * resolved, or nothing yet.
 */
export const STRIP_STATES = {
  todo:      { glyph: '○', word: 'to go', tone: 'attention' },
  good:      { glyph: '✓', word: 'marked good', tone: 'done' },
  new:       { glyph: '●', word: 'new comments', tone: 'info' },
  reply:     { glyph: '↩', word: 'needs a reply', tone: 'attention' },
  skipped:   { glyph: '–', word: 'skipped', tone: 'idle' },
  replied:   { glyph: '●', word: 'replied to', tone: 'info' },
  mentioned: { glyph: '@', word: 'mentions you', tone: 'info' },
  changed:   { glyph: '±', word: 'code changed', tone: 'waiting' },
  resolved:  { glyph: '✓', word: 'resolved', tone: 'done' },
  untouched: { glyph: '–', word: 'nothing new', tone: 'idle' },
};

/** A state's look; an unknown one reads as to go, which never hides something that needs the person. */
export function stripState(state = '') {
  return STRIP_STATES[state] || STRIP_STATES.todo;
}

/** What a box is, in one word: a finding, a reply, a thread. */
export function kindWord(kind = '') {
  return { finding: 'finding', reply: 'reply', thread: 'thread' }[kind] || 'item';
}

/**
 * "Finding 2 of 9, to go, on a.vue:12, the agent asks you something, new comments in its thread, current"; a box in a
 * thread the person is in (`own`) says "your thread" after its state.
 */
export function boxName(item = {}, i = 0, total = 0, current = -1) {
  const kind = kindWord(item.kind);
  const Kind = `${ kind.charAt(0).toUpperCase() }${ kind.slice(1) }`;

  return [
    `${ Kind } ${ i + 1 } of ${ total }`,
    stripState(item.state).word,
    item.own ? 'your thread' : '',
    item.name ? `on ${ item.name }` : '',
    item.asking ? 'the agent asks you something' : '',
    item.fresh ? 'new comments in its thread' : '',
    i === current ? 'current' : '',
  ].filter(Boolean).join(', ');
}

/** Where the current item is, in a line: "1 of 9 · finding · to go"; the count alone with nothing current. */
export function stripPosition(items = [], current = -1) {
  const item = items[current];

  if (!item) {
    return `${ items.length } item${ items.length === 1 ? '' : 's' }`;
  }

  return `${ current + 1 } of ${ items.length } · ${ kindWord(item.kind) } · ${ stripState(item.state).word }`;
}

/**
 * The condensed bar's name for a screen reader, which draws no words of its own (the person, 2026-12-05: "just have
 * the pagination fill the row"): the view when it is not the default ("Your threads"), "Item 10 of 20, thread, new
 * comments", the summary, and that it opens all of them.
 */
export function stripBarName(items = [], current = -1, summary = '', view = '') {
  const item = items[current];
  const where = item ? `Item ${ current + 1 } of ${ items.length }, ${ kindWord(item.kind) }, ${ stripState(item.state).word }` : `${ items.length } item${ items.length === 1 ? '' : 's' }`;

  return [view, where, summary, `Show all ${ items.length }`].filter(Boolean).join('. ');
}
