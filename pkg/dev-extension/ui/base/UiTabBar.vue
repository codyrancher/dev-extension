<script>
// A row of tabs that switches what is shown under it, and does nothing else.
//
// UiTabs is Rancher's Tabbed, which owns its panels and writes the selected one into the page's URL
// hash. Inside a dialog that is wrong twice: the dialog is not the page, so the hash names a tab the
// page does not have, and the panels are the dialog's to lay out (one fills, one scrolls). This is
// only the strip: the caller keeps which tab is selected (`v-model`) and draws the panel itself.
//
// It is a WAI-ARIA tablist: one tab is the tab stop, the arrow keys, Home and End move between them
// and select as they go, and each tab can carry a count and a tone for what is waiting in it.
export default {
  name: 'UiTabBar',

  props: {
    /** The selected tab's id. */
    modelValue: {
      type:    String,
      default: '',
    },

    /**
     * `{ id, label, short?, count?, countTone?, title? }` per tab. A count may be a number or words ("1 failing", "6 new").
     * `countTone` (or the older `tone`) colors it: '' or 'default', 'attention', 'error', 'done' or 'accent'.
     */
    tabs: {
      type:    Array,
      default: () => [],
    },

    /** What the tabs choose between, for assistive technology. */
    ariaLabel: {
      type:    String,
      default: '',
    },

    /** The id prefix tying each tab to the panel it controls: `<idPrefix>-<id>` is the panel's id. */
    idPrefix: {
      type:    String,
      default: '',
    },

    /**
     * `sm` draws the tabs 32 tall, on the desktop control scale (24, 28, 32) that a sheet's controls keep
     * (decision-sources.md §3.8); the default stays 36. A phone's tabs are 44 either way.
     */
    size: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'sm'].includes(v),
    },

    /**
     * `segmented`: the tabs as one sunk control with the selected one raised (a view switch: Timeline, Calendar, List),
     * rather than a strip over a panel.
     */
    variant: {
      type:      String,
      default:   '',
      validator: (v) => ['', 'segmented'].includes(v),
    },
  },

  emits: ['update:modelValue'],

  data() {
    return { moreStart: false, moreEnd: false };
  },

  watch: {
    tabs() {
      this.$nextTick(() => this.measure());
    },
  },

  mounted() {
    this.measure();
    this.resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.measure());
    this.resized?.observe(this.$el);
  },

  beforeUnmount() {
    this.resized?.disconnect();
  },

  methods: {
    /**
     * Whether tabs are hidden past either end of a strip that scrolls (the design review's third round, 2026-12-01: on
     * a phone the strip ended mid-word at "Docu" and nothing said there were more): that end then fades out.
     */
    measure() {
      const el = this.$el;

      if (!el?.scrollWidth) {
        return;
      }
      this.moreStart = el.scrollLeft > 1;
      this.moreEnd = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    },

    /** The count's tone class, '' for the default ground. */
    countClass(tab) {
      const tone = tab.countTone || tab.tone || '';

      return tone && tone !== 'default' ? `ui-tab-bar__count--${ tone }` : '';
    },

    pick(id) {
      if (id !== this.modelValue) {
        this.$emit('update:modelValue', id);
      }
    },

    onKey(event, index) {
      const last = this.tabs.length - 1;
      const to = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: last }[event.key];

      if (to === undefined) {
        return;
      }
      event.preventDefault();
      const next = to < 0 ? last : to > last ? 0 : to;

      this.pick(this.tabs[next].id);
      this.$nextTick(() => this.$el.querySelectorAll('[role="tab"]')[next]?.focus());
    },
  },
};
</script>

<template>
  <div
    class="ui-tab-bar"
    :class="[size ? `ui-tab-bar--${ size }` : '', variant ? `ui-tab-bar--${ variant }` : '', { 'ui-tab-bar--more-start': moreStart, 'ui-tab-bar--more-end': moreEnd }]"
    role="tablist"
    :aria-label="ariaLabel || undefined"
    @scroll.passive="measure"
  >
    <button
      v-for="(tab, i) in tabs"
      :id="idPrefix ? `${ idPrefix }-tab-${ tab.id }` : undefined"
      :key="tab.id"
      type="button"
      role="tab"
      class="ui-tab-bar__tab"
      :class="{ 'ui-tab-bar__tab--selected': tab.id === modelValue }"
      :aria-selected="tab.id === modelValue ? 'true' : 'false'"
      :aria-controls="idPrefix ? `${ idPrefix }-${ tab.id }` : undefined"
      :tabindex="tab.id === modelValue ? 0 : -1"
      v-clean-tooltip="tab.title || undefined"
      :data-testid="`tab-${ tab.id }`"
      @click="pick(tab.id)"
      @keydown="onKey($event, i)"
    >
      <!-- ── workspace design ── a tab's `short` label is a phone's, where the strip is one row that scrolls. -->
      <span :class="tab.short ? 'ui-tab-bar__label--long' : ''">{{ tab.label }}</span>
      <span
        v-if="tab.short"
        class="ui-tab-bar__label--short"
      >{{ tab.short }}</span>
      <span
        v-if="tab.count !== undefined && tab.count !== null && tab.count !== ''"
        class="ui-tab-bar__count"
        :class="countClass(tab)"
      >{{ tab.count }}</span>
    </button>
  </div>
</template>

<style lang="scss" scoped>
.ui-tab-bar {
  display:       flex;
  flex:          0 0 auto;
  gap:           var(--dev-space-2);
  min-width:     0;
  overflow-x:    auto;
  border-bottom: 1px solid var(--border);
  scrollbar-width: none;
}

/* The end with more tabs past it fades out over 32px, so a cut tab reads as "more this way". */
.ui-tab-bar--more-end {
  mask-image: linear-gradient(to right, currentColor calc(100% - 32px), transparent);
}

.ui-tab-bar--more-start {
  mask-image: linear-gradient(to left, currentColor calc(100% - 32px), transparent);
}

.ui-tab-bar--more-start.ui-tab-bar--more-end {
  mask-image: linear-gradient(to right, transparent, currentColor 32px, currentColor calc(100% - 32px), transparent);
}

.ui-tab-bar__tab {
  display:       inline-flex;
  flex:          0 0 auto;
  align-items:   center;
  gap:           var(--dev-space-2);
  /* ── workspace design ── 36 tall, 13/18: a tab strip is a control row, not a 32px one. */
  min-height:    36px;
  margin-bottom: -1px;
  padding:       0 var(--dev-space-4);
  line-height:   18px;
  border:        0;
  border-bottom: 2px solid transparent;
  background:    transparent;
  color:         var(--muted);
  font:          inherit;
  font-size:     13px;
  font-weight:   500;
  white-space:   nowrap;
  cursor:        pointer;

  &:hover { color: var(--body-text); }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: -2px;
  }

  &--selected {
    border-bottom-color: var(--dev-accent);
    color:               var(--body-text);
    font-weight:         600;
  }
}

.ui-tab-bar__count {
  min-width:     18px;
  padding:       0 var(--dev-space-2);
  border-radius: 9px;
  background:    color-mix(in srgb, var(--body-text) 9%, transparent);
  color:         var(--body-text);
  font-size:     11px;
  font-weight:   600;
  line-height:   18px;
  text-align:    center;

  // A status color on an opaque fill of itself, as a badge is drawn (design/tokens.css).
  &--error,
  &--attention,
  &--done,
  &--accent {
    background: color-mix(in srgb, var(--ui-tab-bar-tint) var(--dev-badge-fill), var(--body-bg));
    color:      var(--ui-tab-bar-tint);
  }

  &--error     { --ui-tab-bar-tint: var(--status-error); }
  &--attention { --ui-tab-bar-tint: var(--status-attention); }
  &--done      { --ui-tab-bar-tint: var(--status-done); }
  // Something new rather than something wrong: "6 new" commits since your review.
  &--accent    { --ui-tab-bar-tint: var(--dev-accent); }
}

.ui-tab-bar__label--short { display: none; }

// `size="sm"`: 32 tall on a desktop (the media rule below makes every tab 44 on a phone).
.ui-tab-bar--sm .ui-tab-bar__tab { min-height: 32px; }

// `variant="segmented"`: one sunk control, 32 tall, the selected tab raised on the page's ground.
.ui-tab-bar--segmented {
  display:       inline-flex;
  gap:           0;
  padding:       2px;
  border:        1px solid var(--border);
  border-radius: var(--dev-r-ctl);
  background:    var(--sortable-table-header-bg);

  .ui-tab-bar__tab {
    min-height:    26px;
    margin:        0;
    padding:       0 var(--dev-space-5);
    border:        0;
    border-radius: calc(var(--dev-r-ctl) - 1px);
    font-size:     var(--dev-font-sm);
  }

  .ui-tab-bar__tab--selected {
    background: var(--body-bg);
    box-shadow: 0 0 0 1px var(--border);
  }
}

@media (max-width: 760px) {
  // ── workspace design ── On a phone the strip is one row that scrolls inside itself, with the short
  // labels ("Files", not "Files changed"), so tabs fit 390px and none wraps to a second row alone.
  .ui-tab-bar { flex-wrap: nowrap; overflow-x: auto; gap: var(--dev-space-1); }

  .ui-tab-bar__label--long { display: none; }
  .ui-tab-bar__label--short { display: inline; }

  // A tab is a finger's width tall on a phone.
  .ui-tab-bar__tab { min-height: 44px; padding: 0 var(--dev-space-2); gap: var(--dev-space-1); }
  .ui-tab-bar--sm .ui-tab-bar__tab { min-height: 44px; }
  .ui-tab-bar--segmented .ui-tab-bar__tab { min-height: 44px; padding: 0 var(--dev-space-4); }
}
</style>
