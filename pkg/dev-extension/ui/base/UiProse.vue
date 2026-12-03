<script>
/**
 * Words written somewhere else, drawn without HTML: `blocks` of paragraphs (`{ kind: 'p', parts }`) and lists
 * (`{ kind: 'list', items: [parts] }`), each part `{ text, bold?, code? }`. For text whose author is not the page (a
 * guided tour an agent wrote), where UiRichText's trusted HTML would let the author put markup on the page.
 */
export default {
  name: 'UiProse',

  props: {
    blocks: {
      type:    Array,
      default: () => [],
    },
    /** 'sm' (13/18) or 'md' (14/20). */
    size: {
      type:    String,
      default: 'md',
      validator(v) {
        return ['sm', 'md'].includes(v);
      },
    },
  },
};
</script>

<template>
  <div
    class="ui-prose"
    :class="`ui-prose--${ size }`"
  >
    <template
      v-for="(block, i) in blocks"
      :key="i"
    >
      <p
        v-if="block.kind === 'p'"
        class="ui-prose__p"
      >
        <template
          v-for="(part, j) in block.parts"
          :key="j"
        >
          <strong
            v-if="part.bold"
            class="ui-prose__bold"
          >{{ part.text }}</strong><code
            v-else-if="part.code"
            class="ui-prose__code"
          >{{ part.text }}</code><template v-else>
            {{ part.text }}
          </template>
        </template>
      </p>
      <ul
        v-else-if="block.kind === 'list'"
        class="ui-prose__list"
      >
        <li
          v-for="(item, k) in block.items"
          :key="k"
          class="ui-prose__item"
        >
          <template
            v-for="(part, j) in item"
            :key="j"
          >
            <strong
              v-if="part.bold"
              class="ui-prose__bold"
            >{{ part.text }}</strong><code
              v-else-if="part.code"
              class="ui-prose__code"
            >{{ part.text }}</code><template v-else>
              {{ part.text }}
            </template>
          </template>
        </li>
      </ul>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.ui-prose {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-2);
  color:          var(--body-text);
  overflow-wrap:  anywhere;
}

.ui-prose--md {
  font-size:   var(--dev-font-md);
  line-height: var(--dev-font-md-lh);
}

.ui-prose--sm {
  font-size:   var(--dev-font-sm);
  line-height: var(--dev-font-sm-lh);
}

.ui-prose__p {
  margin: 0;
}

.ui-prose__bold {
  font-weight: 600;
}

.ui-prose__code {
  padding:       0 var(--dev-space-1);
  font-family:   var(--mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size:     0.92em;
  background:    var(--dev-card-bg);
  border:        1px solid var(--dev-card-border);
  border-radius: var(--r-sm);
}

.ui-prose__list {
  display:        flex;
  flex-direction: column;
  gap:            var(--dev-space-1);
  margin:         0;
  padding-left:   var(--dev-space-5);
}
</style>
