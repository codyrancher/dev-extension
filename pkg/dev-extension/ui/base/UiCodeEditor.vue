<script>
// Accessible monospace code editor primitive with line numbers, Tab indent handling, error line
// gutter markers, Ctrl/Cmd+S save event, and `focusLine(n)` navigation on design tokens.
const SUPPORTED_LANGUAGES = new Set(['', 'vue', 'yaml', 'javascript', 'shell', 'json', 'markdown', 'text']);

export default {
  name: 'UiCodeEditor',

  props: {
    modelValue: {
      type:    String,
      default: '',
    },

    readonly: {
      type:    Boolean,
      default: false,
    },

    disabled: {
      type:    Boolean,
      default: false,
    },

    ariaLabel: {
      type:    String,
      default: 'Code editor',
    },

    placeholder: {
      type:    String,
      default: '',
    },

    /** Minimum height of the editor viewport (CSS length, e.g. `320px`). */
    minHeight: {
      type:    String,
      default: '320px',
    },

    /** Optional syntax language hint (`vue`, `yaml`, `javascript`, `shell`, `json`, `markdown`, `text`). */
    language: {
      type:      String,
      default:   '',
      validator: (v) => SUPPORTED_LANGUAGES.has(String(v || '').trim().toLowerCase()),
    },

    /** Optional list of `{ line: number, message?: string }` items highlighted in the gutter. */
    errors: {
      type:    Array,
      default: () => [],
    },

    /** Stretch to fill a flex parent container instead of resizing vertically. */
    fill: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:modelValue', 'save'],

  computed: {
    lineCount() {
      const text = String(this.modelValue ?? '');

      return Math.max(1, text.split('\n').length);
    },

    errorLines() {
      const map = new Map();

      for (const err of (this.errors || [])) {
        const line = Number(err?.line);

        if (Number.isInteger(line) && line >= 1 && !map.has(line)) {
          map.set(line, String(err?.message || 'Error'));
        }
      }

      return map;
    },

    editorStyle() {
      return this.minHeight ? { '--ui-code-editor-min-h': this.minHeight } : undefined;
    },

    normalizedLanguage() {
      return String(this.language || '').trim().toLowerCase();
    },
  },

  methods: {
    focus(opts) {
      this.$refs.textarea?.focus?.(opts);
    },

    /** Focus the editor and select the 1-based line `lineNumber` (e.g. from a Problems list). */
    focusLine(lineNumber) {
      const ta = this.$refs.textarea;
      const n = Math.max(1, Math.min(this.lineCount, Number(lineNumber) || 1));

      if (!ta) {
        return;
      }
      const lines = String(this.modelValue ?? '').split('\n');
      let start = 0;

      for (let i = 0; i < n - 1; i++) {
        start += lines[i].length + 1;
      }
      const end = start + (lines[n - 1]?.length || 0);

      ta.focus();
      ta.setSelectionRange(start, end);
      const lineHeight = 20;

      ta.scrollTop = Math.max(0, (n - 3) * lineHeight);
      this.syncScroll();
    },

    syncScroll() {
      const ta = this.$refs.textarea;
      const gutter = this.$refs.gutter;

      if (ta && gutter) {
        gutter.scrollTop = ta.scrollTop;
      }
    },

    onInput(event) {
      this.$emit('update:modelValue', event.target.value);
    },

    onKeydown(event) {
      // Tab indents, so without a key that lets go of it a keyboard could never leave the editor.
      const leaving = this.leaving;

      this.leaving = event.key === 'Escape' || (leaving && event.key === 'Shift');
      if ((event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 's') {
        event.preventDefault();
        this.$emit('save');

        return;
      }
      if (event.key !== 'Tab' || leaving || this.readonly || this.disabled) {
        return;
      }
      event.preventDefault();
      const ta = event.target;
      const val = String(this.modelValue ?? '');
      const start = ta.selectionStart ?? 0;
      const end = ta.selectionEnd ?? start;
      const indent = '  ';

      if (event.shiftKey) {
        const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
        const selected = val.slice(lineStart, end);
        const lines = selected.split('\n');
        let removedFirst = 0;
        let removedTotal = 0;
        const nextLines = lines.map((line, i) => {
          const m = /^( {1,2}|\t)/.exec(line);

          if (!m) {
            return line;
          }
          const cut = m[1].length;

          if (i === 0) {
            removedFirst = cut;
          }
          removedTotal += cut;

          return line.slice(cut);
        });
        const next = val.slice(0, lineStart) + nextLines.join('\n') + val.slice(end);
        const nextStart = Math.max(lineStart, start - removedFirst);
        const nextEnd = Math.max(nextStart, end - removedTotal);

        this.$emit('update:modelValue', next);
        this.$nextTick(() => ta.setSelectionRange(nextStart, nextEnd));

        return;
      }

      if (start === end) {
        const next = val.slice(0, start) + indent + val.slice(end);
        const pos = start + indent.length;

        this.$emit('update:modelValue', next);
        this.$nextTick(() => ta.setSelectionRange(pos, pos));

        return;
      }

      const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
      const selected = val.slice(lineStart, end);
      const lines = selected.split('\n');
      const nextSelected = lines.map((line) => indent + line).join('\n');
      const next = val.slice(0, lineStart) + nextSelected + val.slice(end);
      const nextStart = start + indent.length;
      const nextEnd = end + indent.length * lines.length;

      this.$emit('update:modelValue', next);
      this.$nextTick(() => ta.setSelectionRange(nextStart, nextEnd));
    },
  },
};
</script>

<template>
  <div
    class="ui-code-editor"
    :class="{
      'ui-code-editor--readonly': readonly,
      'ui-code-editor--disabled': disabled,
      'ui-code-editor--fill':     fill,
    }"
    :style="editorStyle"
    :data-language="normalizedLanguage || undefined"
  >
    <div
      ref="gutter"
      class="ui-code-editor__gutter"
      aria-hidden="true"
    >
      <div
        v-for="n in lineCount"
        :key="n"
        class="ui-code-editor__ln"
        :class="{ 'ui-code-editor__ln--error': errorLines.has(n) }"
        :data-line="n"
        :data-error="errorLines.has(n) ? 'true' : undefined"
        v-clean-tooltip="errorLines.get(n) || undefined"
      >
        {{ n }}
      </div>
    </div>
    <textarea
      ref="textarea"
      class="ui-code-editor__input"
      :value="modelValue"
      :readonly="readonly"
      :disabled="disabled"
      :placeholder="placeholder"
      :aria-label="ariaLabel"
      :aria-description="readonly ? undefined : 'Tab indents. Press Escape, then Tab, to leave.'"
      :aria-readonly="readonly ? 'true' : undefined"
      :aria-invalid="errorLines.size > 0 ? 'true' : undefined"
      spellcheck="false"
      autocomplete="off"
      autocapitalize="off"
      autocorrect="off"
      wrap="off"
      @input="onInput"
      @keydown="onKeydown"
      @scroll="syncScroll"
    />
  </div>
</template>

<style lang="scss" scoped>
.ui-code-editor {
  display:       flex;
  align-items:   stretch;
  width:         100%;
  min-width:     0;
  min-height:    var(--ui-code-editor-min-h, 320px);
  border:        1px solid var(--dev-control-border);
  border-radius: var(--dev-r-ctl);
  background:    var(--input-bg, var(--body-bg));
  overflow:      hidden;
  box-sizing:    border-box;

  &:focus-within {
    outline:        var(--dev-focus-ring);
    outline-offset: var(--dev-focus-offset);
  }

  &--fill {
    flex:       1 1 auto;
    min-height: var(--ui-code-editor-min-h, 0);
  }

  &--disabled {
    opacity: 0.6;
  }

  &__gutter {
    flex:          0 0 auto;
    min-width:     42px;
    padding:       var(--dev-space-3) var(--dev-space-2);
    border-right:  1px solid var(--dev-card-border, var(--border));
    background:    var(--sortable-table-header-bg);
    color:         var(--muted);
    font-family:   var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:     12px;
    line-height:   20px;
    text-align:    right;
    user-select:   none;
    overflow:      hidden;
    box-sizing:    border-box;
  }

  &__ln {
    height:      20px;
    padding:     0 var(--dev-space-1);
    line-height: 20px;
    white-space: nowrap;

    &--error {
      color:         var(--status-error);
      font-weight:   700;
      background:    color-mix(in srgb, var(--status-error) 14%, transparent);
      border-radius: var(--dev-r-xs);
    }
  }

  &__input {
    flex:          1 1 auto;
    width:         100%;
    min-width:     0;
    min-height:    var(--ui-code-editor-min-h, 320px);
    margin:        0;
    padding:       var(--dev-space-3);
    border:        0;
    background:    transparent;
    color:         var(--body-text);
    font-family:   var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size:     12px;
    line-height:   20px;
    tab-size:      2;
    resize:        vertical;
    outline:       none;
    overflow:      auto;
    box-sizing:    border-box;
  }

  &--fill &__input {
    min-height: 0;
    resize:     none;
  }

  &--readonly &__input {
    color: var(--muted);
  }
}
</style>
