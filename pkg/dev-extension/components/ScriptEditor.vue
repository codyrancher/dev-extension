<script>
/**
 * Code, edited as code: the dashboard's own CodeMirror (Rancher's theme, keymap and font) with line
 * numbers - a script in shell mode, or a few lines of JavaScript (an automation's constraints, a
 * resource filter) in `mode="javascript"`, `compact`.
 *
 * The shell mode is not one the shared CodeMirror loads, so it is defined on the editor's own
 * CodeMirror when the editor is ready (codemirror-shell-mode.mjs says why it cannot simply be
 * imported), and the editor is told its mode again so the first paint already uses it. JavaScript
 * is one the shared CodeMirror already has.
 */
import CodeMirror from '@shell/components/CodeMirror';
import { defineShellMode } from '../codemirror-shell-mode.mjs';

export default {
  name: 'ScriptEditor',

  components: { CodeMirror },

  props: {
    value: {
      type:    String,
      default: '',
    },

    /** `shell`, or `javascript`. */
    mode: {
      type:    String,
      default: 'shell',
    },

    /** A few lines rather than a script's dozen: it starts at four and grows to about a dozen. */
    compact: {
      type:    Boolean,
      default: false,
    },

    /** What it holds does not parse: the border says so, beside the message that says why. */
    invalid: {
      type:    Boolean,
      default: false,
    },
  },

  emits: ['update:value'],

  computed: {
    options() {
      return {
        mode:           this.mode,
        lineNumbers:    true,
        lint:           false,
        foldGutter:     false,
        gutters:        ['CodeMirror-linenumbers'],
        tabSize:        2,
        indentUnit:     2,
        indentWithTabs: false,
        // Code keeps its lines; a long one scrolls rather than folding under itself.
        lineWrapping:   false,
      };
    },
  },

  methods: {
    ready(cm) {
      const CM = (cm && cm.constructor && cm.constructor.defineMode) ? cm.constructor : window.CodeMirror;

      if (this.mode === 'shell') {
        defineShellMode(CM);
      }
      cm?.setOption?.('mode', this.mode);
    },
  },
};
</script>

<template>
  <div
    class="script-editor"
    :class="{ 'script-editor--compact': compact, 'script-editor--invalid': invalid }"
    data-testid="script-editor"
  >
    <CodeMirror
      :value="value || ''"
      :options="options"
      @onInput="$emit('update:value', $event)"
      @onReady="ready"
    />
  </div>
</template>

<style lang="scss" scoped>
.script-editor {
  border:        1px solid var(--input-border);
  border-radius: var(--border-radius);
  overflow:      hidden;

  // Grows with the script from a dozen lines, then scrolls inside itself.
  :deep(.CodeMirror) {
    height:      auto;
    font-size:   13px;
    line-height: 1.5;
  }

  :deep(.CodeMirror-scroll) {
    min-height: 240px;
    max-height: 560px;
  }

  &--compact :deep(.CodeMirror-scroll) {
    min-height: 84px;
    max-height: 280px;
  }

  &--invalid { border-color: var(--error); }
}
</style>
