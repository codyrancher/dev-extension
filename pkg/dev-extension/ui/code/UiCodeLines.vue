<script>
// Lines of code with their gutters: a diff hunk, a whole file, a run of a log.
//
// Each row is a line number on either side, a sign and the code, and the code keeps its
// indentation (`pre-wrap`): code without its leading whitespace is not code anyone can read. A
// long line wraps with its gutter at the top of the row rather than scrolling on its own. Added
// and removed lines get a wash behind them, and the highlighter's spans (highlight.js classes) are
// coloured here from the theme's own tokens, so they follow light and dark.
//
// Rows can be picked: a click or Enter picks one, a shift-click or Shift+arrow extends the run.
// Only one row of the set is a tab stop and the arrow keys move between them, so a diff of four
// hundred lines is one stop on the way through the page rather than four hundred. `expand` rows
// are buttons of their own, for the caller to open whatever they stand for. Text that is being
// selected with the pointer is not a pick, so a line can still be copied.
//
// Search matches are `<mark>` elements in a row's html (the caller puts them there), and are
// drawn here; the one with `class="is-current"` is drawn stronger. A row with `flag` (a word about
// it, such as "has a discussion") is marked in its gutter and says so to a screen reader. An
// expand row with `all` has a second action that opens everything it stands for.
export default {
  name: 'UiCodeLines',

  props: {
    /** `{ kind: 'add'|'del'|'ctx'|'hunk'|'expand', old, new, text, html?, marked?, flag?, all? }` per row. */
    rows: {
      type:    Array,
      default: () => [],
    },

    selectable: {
      type:    Boolean,
      default: false,
    },

    /** First and last index of the picked run, inclusive. */
    picked: {
      type:    Array,
      default: null,
    },

    /** Wrap long lines (the default) rather than scroll them. */
    wrap: {
      type:    Boolean,
      default: true,
    },

    /** The accessible name of the set, e.g. the file's path. */
    label: {
      type:    String,
      default: '',
    },
  },

  emits: ['pick', 'expand'],

  data() {
    return { focusAt: -1 };
  },

  computed: {
    /**
     * Whether the old side's numbers are worth a column. A whole file has one set of numbers and
     * a diff has two; drawing both regardless is an empty column down the side of every file.
     */
    twoSided() {
      return this.rows.some((row) => (row.old != null && row.new != null && row.old !== row.new) || ((row.old == null) !== (row.new == null)));
    },

    /** The row that is the set's one tab stop: the one last focused, else the picked run's start, else the first line. */
    stop() {
      if (this.isLine(this.focusAt)) {
        return this.focusAt;
      }
      if (this.picked && this.isLine(this.picked[0])) {
        return this.picked[0];
      }

      return this.rows.findIndex((row, i) => this.isLine(i));
    },
  },

  watch: {
    rows() {
      if (!this.isLine(this.focusAt)) {
        this.focusAt = -1;
      }
    },
  },

  methods: {
    isLine(i) {
      const kind = this.rows[i]?.kind;

      return !!kind && kind !== 'hunk' && kind !== 'expand';
    },

    inPick(i) {
      return Boolean(this.rows[i]?.marked) || Boolean(this.picked && i >= this.picked[0] && i <= this.picked[1]);
    },

    sign(row) {
      return row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' ';
    },

    /**
     * The line's own indentation, in characters, for the hanging indent: a line that wraps goes on
     * under its own code rather than back at the left edge. Capped, so a deeply nested line still
     * has room for its words.
     */
    hang(row) {
      const lead = /^[ \t]*/.exec(String(row.text || ''))[0];
      const width = [...lead].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);

      return { '--ui-cl-indent': `${ Math.min(width, 40) }ch` };
    },

    /**
     * The line's html with its leading whitespace in a span that never wraps. Otherwise a deeply
     * indented line that does not fit wraps straight after its indentation, leaving a first row of
     * nothing but spaces; the whitespace stays real spaces, so a copied line keeps them.
     */
    leadHtml(html) {
      return String(html || '').replace(/^((?:<span[^>]*>)*)([ \t]+)/, '$1<span class="ui-cl__lead">$2</span>');
    },

    lead(text) {
      return /^[ \t]*/.exec(String(text || ''))[0];
    },

    kindWord(row) {
      return row.kind === 'add' ? 'added' : row.kind === 'del' ? 'removed' : '';
    },

    rowLabel(row) {
      const n = row.new ?? row.old;
      const kind = this.kindWord(row);

      return `${ kind ? `${ kind } ` : '' }line ${ n ?? '' }${ row.flag ? ` (${ row.flag })` : '' }: ${ String(row.text || '').trim().slice(0, 160) || '(blank)' }`;
    },

    /**
     * Pick `i`, or stretch the run to it. The second argument of `pick` says how: `extend` for a
     * run stretched, `pointer` for a press rather than a key, which a caller uses to decide whether
     * to move the cursor somewhere else (a question box) or leave it on the lines.
     */
    pick(i, extend, pointer = false) {
      if (!this.selectable || !this.isLine(i)) {
        return;
      }
      if (extend && this.picked) {
        // From the end of the run that is not being moved.
        const anchor = i < this.picked[0] ? this.picked[1] : this.picked[0];

        this.$emit('pick', [Math.min(anchor, i), Math.max(anchor, i)], { extend: true, pointer });

        return;
      }
      this.$emit('pick', [i, i], { extend: false, pointer });
    },

    onClick(event, i) {
      // Text being selected with the pointer is somebody copying a line, not picking it.
      if (typeof window !== 'undefined' && String(window.getSelection?.() || '').length) {
        return;
      }
      this.focusAt = i;
      this.pick(i, event.shiftKey, true);
    },

    /** The next line row from `i` in `step`'s direction, or -1. */
    nextLine(i, step) {
      for (let j = i + step; j >= 0 && j < this.rows.length; j += step) {
        if (this.isLine(j)) {
          return j;
        }
      }

      return -1;
    },

    focusRow(i) {
      if (i < 0) {
        return;
      }
      this.focusAt = i;
      this.$nextTick(() => {
        this.$el?.querySelector?.(`[data-row="${ i }"]`)?.focus?.({ preventScroll: false });
      });
    },

    onKey(event, i) {
      if (!this.selectable) {
        return;
      }
      const key = event.key;

      if (key === 'Enter' || key === ' ') {
        event.preventDefault();
        this.pick(i, event.shiftKey);

        return;
      }
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        const to = this.nextLine(i, key === 'ArrowDown' ? 1 : -1);

        if (to < 0) {
          return;
        }
        event.preventDefault();
        this.focusRow(to);
        if (event.shiftKey) {
          // Shift+arrow grows the run from the line it started on, the way an editor selects.
          if (!this.picked) {
            this.$emit('pick', [Math.min(i, to), Math.max(i, to)], { extend: true, pointer: false });
          } else {
            this.pick(to, true);
          }
        }

        return;
      }
      if (key === 'Home' || key === 'End') {
        event.preventDefault();
        this.focusRow(key === 'Home' ? this.nextLine(-1, 1) : this.nextLine(this.rows.length, -1));
      }
    },

    /** Put the keyboard on row `i`: what a caller does after jumping to a line. */
    focusLine(i) {
      this.focusRow(this.isLine(i) ? i : this.nextLine(i, 1));
    },
  },
};
</script>

<template>
  <div
    class="ui-cl"
    :class="{ 'ui-cl--pickable': selectable, 'ui-cl--wrap': wrap, 'ui-cl--one-side': !twoSided }"
    role="group"
    :aria-label="label || undefined"
  >
    <template
      v-for="(row, i) in rows"
      :key="i"
    >
      <div
        v-if="row.kind === 'expand'"
        class="ui-cl__row ui-cl__row--expand"
        :data-row="i"
        data-kind="expand"
      >
        <span class="ui-cl__span">
          <button
            type="button"
            class="ui-cl__more"
            data-expand="more"
            @click="$emit('expand', i, row, 'more')"
          ><span
            class="ui-cl__dots"
            aria-hidden="true"
          >⋯</span> {{ row.text }}</button>
          <button
            v-if="row.all"
            type="button"
            class="ui-cl__more"
            data-expand="all"
            @click="$emit('expand', i, row, 'all')"
          >{{ row.all }}</button>
        </span>
      </div>
      <div
        v-else-if="row.kind === 'hunk'"
        class="ui-cl__row ui-cl__row--hunk"
        :data-row="i"
        data-kind="hunk"
      >
        <!-- eslint-disable-next-line vue/no-v-html -- escaped by whoever highlighted it. -->
        <span
          v-if="row.html"
          class="ui-cl__span"
          v-html="row.html"
        />
        <span
          v-else
          class="ui-cl__span"
        >{{ row.text }}</span>
      </div>
      <div
        v-else
        class="ui-cl__row"
        :class="[`ui-cl__row--${ row.kind }`, { 'ui-cl__row--picked': inPick(i), 'ui-cl__row--first': inPick(i) && !inPick(i - 1), 'ui-cl__row--last': inPick(i) && !inPick(i + 1), 'ui-cl__row--flagged': !!row.flag }]"
        :data-row="i"
        :data-kind="row.kind"
        :data-cv-first="inPick(i) && !inPick(i - 1) ? 'true' : undefined"
        :role="selectable ? 'button' : undefined"
        :aria-pressed="selectable ? String(inPick(i)) : undefined"
        :aria-label="selectable ? rowLabel(row) : undefined"
        :tabindex="selectable ? (i === stop ? 0 : -1) : undefined"
        @click="onClick($event, i)"
        @keydown="onKey($event, i)"
        @focus="focusAt = i"
      >
        <span
          v-if="twoSided"
          class="ui-cl__no"
          aria-hidden="true"
          :title="row.flag || undefined"
        >{{ row.old ?? '' }}</span>
        <span
          class="ui-cl__no"
          aria-hidden="true"
        >{{ twoSided ? (row.new ?? '') : (row.new ?? row.old ?? '') }}</span>
        <span
          class="ui-cl__sign"
          aria-hidden="true"
        >{{ sign(row) }}</span>
        <span
          v-if="(kindWord(row) || row.flag) && !selectable"
          class="ui-cl__sr"
        >{{ [kindWord(row), row.flag].filter(Boolean).join(', ') }}: </span>
        <!-- eslint-disable-next-line vue/no-v-html -- highlightLines escapes before it marks up. -->
        <code
          v-if="row.html"
          class="ui-cl__text"
          :style="hang(row)"
          v-html="leadHtml(row.html)"
        />
        <code
          v-else
          class="ui-cl__text"
          :style="hang(row)"
        ><span class="ui-cl__lead">{{ lead(row.text) }}</span>{{ String(row.text || '').slice(lead(row.text).length) }}</code>
      </div>

      <!-- Anything anchored to this line: a question asked about it, a composer, an answer. -->
      <slot
        name="after"
        :row="row"
        :index="i"
      />
    </template>
  </div>
</template>

<style lang="scss" scoped>
.ui-cl {
  // The highlighter's colours, mixed from the theme's own so they follow light and dark. A theme
  // that wants its own sets these.
  --ui-cl-accent:  var(--kind, var(--dev-accent));
  --ui-cl-keyword: var(--ui-code-keyword, color-mix(in srgb, var(--error) 45%, var(--link)));
  --ui-cl-string:  var(--ui-code-string, color-mix(in srgb, var(--success) 70%, var(--body-text)));
  --ui-cl-number:  var(--ui-code-number, color-mix(in srgb, var(--warning) 62%, var(--body-text)));
  --ui-cl-title:   var(--ui-code-title, var(--link));
  --ui-cl-attr:    var(--ui-code-attr, color-mix(in srgb, var(--error) 62%, var(--body-text)));
  --ui-cl-add:     color-mix(in srgb, var(--success) 15%, transparent);
  --ui-cl-del:     color-mix(in srgb, var(--error) 15%, transparent);

  color:     var(--body-text);
  min-width: 0;
}

// The code's type on the rows only: what a caller anchors under a line (a question box, an
// answer) is prose, in the page's own type.
.ui-cl__row {
  font-family:           var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size:             12px;
  line-height:           1.6;
  tab-size:              4;
  display:               grid;
  // Old gutter, new gutter, sign, code. The first is dropped for a file, which has one set.
  grid-template-columns: 44px 44px 18px minmax(0, 1fr);
  // The gutters sit at the top of the row they number: a wrapped line is several rows tall and a
  // number floating in its middle belongs to nothing.
  align-items:           start;
  width:                 100%;
  margin:                0;
  padding:               0;
  border:                0;
  background:            none;
  color:                 inherit;
  font-weight:           400;
  text-align:            left;
}

.ui-cl--one-side .ui-cl__row { grid-template-columns: 44px 18px minmax(0, 1fr); }

.ui-cl__no {
  // A line's height even with no number in it: an added line's old-side gutter is where a mark on
  // the line is drawn (see `--flagged`), and an empty span is no height at all.
  min-height:    calc(1em * 1.6);
  padding-right: var(--dev-space-4);
  color:         var(--muted);
  text-align:    right;
  user-select:   none;
}

.ui-cl__sign {
  color:       var(--muted);
  text-align:  center;
  user-select: none;
}

/*
 * The line is a `<code>`, and Rancher styles every `code` as an inline chip: a border, a fill and
 * padding. A view teleported to `<body>` inside a dialog gets that, so it is reset here, where it
 * holds wherever the lines are drawn.
 */
.ui-cl__text {
  display:       block;
  margin:        0;
  padding:       0 var(--dev-space-4) 0 0;
  border:        0;
  border-radius: 0;
  background:    none;
  font:          inherit;
  color:         inherit;
  // Wrapped, with the indentation kept: `pre-wrap` keeps the leading whitespace, and `anywhere`
  // lets a long string with no spaces in it break rather than push the column wider than the view.
  white-space:   pre-wrap;
  overflow-wrap: anywhere;
  // A hanging indent: the first line starts at the left edge with its own whitespace, and the
  // lines it wraps onto start two characters in from that indentation (see `hang`).
  padding-left:  calc(var(--ui-cl-indent, 0ch) + 2ch);
  text-indent:   calc(-1 * (var(--ui-cl-indent, 0ch) + 2ch));
}

.ui-cl:not(.ui-cl--wrap) .ui-cl__text {
  white-space:  pre;
  overflow-x:   auto;
  padding-left: 0;
  text-indent:  0;
}

// A line's indentation is not somewhere it may wrap (see `leadHtml`).
.ui-cl__text :deep(.ui-cl__lead),
.ui-cl__lead { white-space: pre; }

// A line something is said about: a dot at the start of its gutter.
.ui-cl__row--flagged > .ui-cl__no:first-child {
  background-image:    radial-gradient(circle, var(--ui-cl-accent) 0 3px, transparent 3.5px);
  background-repeat:   no-repeat;
  background-position: 5px 0.8em;
  background-size:     8px 8px;
}

.ui-cl__sr {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}

.ui-cl__row--add { background: var(--ui-cl-add); }
.ui-cl__row--add .ui-cl__sign { color: var(--success); }
.ui-cl__row--add .ui-cl__no { background: var(--ui-cl-add); }
.ui-cl__row--del { background: var(--ui-cl-del); }
.ui-cl__row--del .ui-cl__sign { color: var(--error); }
.ui-cl__row--del .ui-cl__no { background: var(--ui-cl-del); }

// A `@@` header or an expand control: the whole width, no numbers.
.ui-cl__span {
  grid-column: 1 / -1;
  padding:     2px var(--dev-space-4);
  color:       var(--muted);
  font-size:   11px;
}

.ui-cl__row--hunk {
  background: color-mix(in srgb, var(--ui-cl-accent) 7%, transparent);
}

.ui-cl__row--expand {
  background: color-mix(in srgb, var(--ui-cl-accent) 7%, transparent);

  .ui-cl__span {
    display:     flex;
    align-items: center;
    gap:         var(--dev-space-4);
    padding-block: 0;
  }
}

// One action of an expand row: link-coloured text, as tall as a row.
.ui-cl__more {
  // Rancher sizes every bare button as a 40px control; this one is a line of the code.
  min-height:  24px;
  height:      auto;
  margin:      0;
  padding:     0 var(--dev-space-2);
  border:      0;
  border-radius: var(--dev-r-xs);
  background:  none;
  color:       var(--link);
  font:        inherit;
  line-height: inherit;
  cursor:      pointer;

  &:hover { background: color-mix(in srgb, var(--ui-cl-accent) 14%, transparent); }

  &:focus-visible {
    outline:        2px solid var(--ui-cl-accent);
    outline-offset: -2px;
  }
}

.ui-cl__dots { letter-spacing: 1px; }

/*
 * A line you can press is a control; a line you only read is text. Only rows that can be picked
 * answer the pointer, and the focus ring is drawn inside the row so it is never clipped by the
 * frame round the code.
 */
.ui-cl--pickable .ui-cl__row:not(.ui-cl__row--hunk):not(.ui-cl__row--expand) {
  cursor: pointer;

  &:hover { box-shadow: inset 3px 0 0 color-mix(in srgb, var(--ui-cl-accent) 45%, transparent); }

  &:focus-visible {
    outline:        2px solid var(--ui-cl-accent);
    outline-offset: -2px;
  }
}

// The run being pointed at, marked down its edge the way a selection is.
.ui-cl .ui-cl__row--picked {
  background: color-mix(in srgb, var(--ui-cl-accent) 16%, transparent);
  box-shadow: inset 3px 0 0 var(--ui-cl-accent);

  .ui-cl__no { color: color-mix(in srgb, var(--ui-cl-accent) 60%, var(--body-text)); }
}

// Search matches, put into a row's html by the caller.
.ui-cl :deep(mark) {
  padding:       0;
  border-radius: 2px;
  background:    color-mix(in srgb, var(--warning) 30%, transparent);
  color:         inherit;
}

// The current one by its ring rather than a heavier fill, which made the text in it hard to read.
.ui-cl :deep(mark.is-current) {
  background: color-mix(in srgb, var(--warning) 40%, transparent);
  box-shadow: 0 0 0 2px var(--warning);
}

// highlight.js, in the theme's colours.
.ui-cl :deep(.hljs-comment),
.ui-cl :deep(.hljs-quote) { color: var(--muted); font-style: italic; }
.ui-cl :deep(.hljs-keyword),
.ui-cl :deep(.hljs-selector-tag),
.ui-cl :deep(.hljs-meta),
.ui-cl :deep(.hljs-doctag),
.ui-cl :deep(.hljs-section) { color: var(--ui-cl-keyword); }
.ui-cl :deep(.hljs-string),
.ui-cl :deep(.hljs-regexp),
.ui-cl :deep(.hljs-template-variable) { color: var(--ui-cl-string); }
.ui-cl :deep(.hljs-number),
.ui-cl :deep(.hljs-literal),
.ui-cl :deep(.hljs-symbol),
.ui-cl :deep(.hljs-bullet),
.ui-cl :deep(.hljs-link) { color: var(--ui-cl-number); }
.ui-cl :deep(.hljs-title),
.ui-cl :deep(.hljs-name),
.ui-cl :deep(.hljs-selector-id),
.ui-cl :deep(.hljs-selector-class),
.ui-cl :deep(.hljs-type),
.ui-cl :deep(.hljs-built_in) { color: var(--ui-cl-title); }
.ui-cl :deep(.hljs-attr),
.ui-cl :deep(.hljs-variable),
.ui-cl :deep(.hljs-attribute),
.ui-cl :deep(.hljs-property),
.ui-cl :deep(.hljs-params) { color: var(--ui-cl-attr); }
.ui-cl :deep(.hljs-emphasis) { font-style: italic; }
.ui-cl :deep(.hljs-strong) { font-weight: 700; }
</style>
