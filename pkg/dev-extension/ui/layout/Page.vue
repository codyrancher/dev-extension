<script>
// Standard page frame with header, inset padding, and optional full-height flex fill.
import PageHeader from '../../design/PageHeader.vue';

export default {
  name: 'UiPage',

  components: { PageHeader },

  props: {
    title: {
      type:     String,
      required: true,
    },

    lede: {
      type:    String,
      default: '',
    },

    /** Fill available viewport height (for pages whose body is a tabbed/scrollable panel). */
    fill: {
      type:    Boolean,
      default: false,
    },
  },
};
</script>

<template>
  <div
    class="dev-page ui-page"
    :class="{ 'ui-page--fill': fill }"
  >
    <PageHeader
      :title="title"
      :lede="lede"
    >
      <template
        v-if="$slots.lede"
        #lede
      >
        <slot name="lede" />
      </template>
      <template
        v-if="$slots.actions"
        #actions
      >
        <slot name="actions" />
      </template>
    </PageHeader>

    <slot />
  </div>
</template>

<style lang="scss" scoped>
.ui-page {
  padding:    var(--dev-page-top, var(--dev-space-2)) var(--dev-inset) var(--dev-inset);
  overflow-y: auto;

  &--fill {
    height:     100%;
    min-height: 0;
  }
}

@media (max-width: 760px) {
  .ui-page {
    padding: var(--dev-inset) var(--dev-inset) var(--dev-space-6);
  }

  .ui-page--fill {
    height: auto;
  }
}
</style>
