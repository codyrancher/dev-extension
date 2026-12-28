<script>
/**
 * The Workbench's filter (workbench-views.mjs, 2026-12-02): the one field every choice lives in, GitHub's project
 * syntax, the repository and milestone pickers writing their terms into it. Applied once typing rests, at once on Enter
 * or when focus leaves it; emptied (its × or by hand), everything is let go of at once, the view in use too. Apart from
 * the Views button (WorkbenchViews) so the filter's line can put it where the width says: beside the buttons, or a line
 * of its own on a phone. The widget keeps the choice (NextUpWidget); this only asks for it.
 */
import { Box, UiInput } from '../../ui';
import { NarrowMixin } from '../../design/narrow';

/** How long typing rests before the filter is applied: each letter re-reading every card would stutter. */
const TYPE_REST_MS = 300;

export default {
  name: 'WorkbenchFilterField',

  components: { Box, UiInput },

  mixins: [NarrowMixin],

  props: {
    /** The filter in use (GitHub's project syntax), '' for none. */
    search: {
      type:    String,
      default: '',
    },
    /** A toolbar's height beside medium buttons (UiInput `sm`), else a form field's. */
    size: {
      type:    String,
      default: 'sm',
    },
  },

  emits: ['search', 'clear'],

  data() {
    return { draft: this.search };
  },

  watch: {
    /** A choice made elsewhere (a view picked, a picker's term, the filter cleared) shows in the field. */
    search(now) {
      if (now !== this.draft) {
        this.draft = now;
      }
    },
  },

  beforeUnmount() {
    clearTimeout(this.typing);
  },

  methods: {
    typed(text) {
      this.draft = text;
      clearTimeout(this.typing);
      if (!String(text || '').trim()) {
        this.draft = '';
        if (this.search) {
          this.$emit('clear');
        }

        return;
      }
      this.typing = setTimeout(() => this.apply(), TYPE_REST_MS);
    },
    apply() {
      clearTimeout(this.typing);
      if (this.draft.trim() && this.draft !== this.search) {
        this.$emit('search', this.draft);
      }
    },
  },
};
</script>

<template>
  <Box
    fill
    min-width="0"
    data-testid="workbench-filter-field"
    @focusout="apply"
  >
    <UiInput
      :model-value="draft"
      type="search"
      icon="icon-search"
      clearable
      :size="size"
      :placeholder="narrow ? 'Filter' : 'Filter: label:area/fleet repo:rancher/dashboard -status:Done'"
      aria-label="Filter the Workbench, as a GitHub project view does"
      data-testid="workbench-views-search"
      @update:model-value="typed"
      @keydown.enter="apply"
    />
  </Box>
</template>
