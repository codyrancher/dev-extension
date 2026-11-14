<script>
/**
 * The frame every page of this product sits in: the column's inset, its own scrolling, and the
 * PageHeader at the top.
 *
 * The older pages each wrote this out - a root with `padding: var(--dev-inset)` and
 * `overflow-y: auto`, then a header - and the pages that came later wrote their own and got it
 * wrong in the one way that is immediately visible: their content sat flush against the left
 * edge while every older page was inset. So the frame is a component rather than a convention.
 *
 * The inset is `--dev-inset`, which the mobile stylesheet narrows (design/mobile.css), and on a
 * phone the page stops scrolling itself and lets `main` do it, so a page built on this is
 * responsive without knowing that.
 */
import PageHeader from './PageHeader.vue';

export default {
  name: 'Page',

  components: { PageHeader },

  props: {
    /** The h1. */
    title: {
      type:     String,
      required: true,
    },

    /** The line beside it. `#lede` for one with markup in it. */
    lede: {
      type:    String,
      default: '',
    },
  },
};
</script>

<template>
  <div class="dev-page">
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
.dev-page {
  padding:    var(--dev-inset);
  overflow-y: auto;
}
</style>
