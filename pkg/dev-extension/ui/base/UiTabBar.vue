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

    /** `{ id, label, count?, tone?, title? }` per tab; `tone` is a status token name (`error`, `attention`, `done`). */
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
  },

  emits: ['update:modelValue'],

  methods: {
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
    role="tablist"
    :aria-label="ariaLabel || undefined"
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
      :title="tab.title || undefined"
      :data-testid="`tab-${ tab.id }`"
      @click="pick(tab.id)"
      @keydown="onKey($event, i)"
    >
      {{ tab.label }}
      <span
        v-if="tab.count !== undefined && tab.count !== null && tab.count !== ''"
        class="ui-tab-bar__count"
        :class="tab.tone ? `ui-tab-bar__count--${ tab.tone }` : ''"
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

.ui-tab-bar__tab {
  display:       inline-flex;
  flex:          0 0 auto;
  align-items:   center;
  gap:           var(--dev-space-2);
  min-height:    0;
  margin-bottom: -1px;
  padding:       var(--dev-space-3) var(--dev-space-4);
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

  &--error     { background: color-mix(in srgb, var(--status-error) 22%, transparent); color: var(--status-error); }
  &--attention { background: color-mix(in srgb, var(--status-attention) 22%, transparent); color: var(--status-attention); }
  &--done      { background: color-mix(in srgb, var(--status-done) 22%, transparent); color: var(--status-done); }
}

@media (max-width: 760px) {
  // On a phone the tabs wrap rather than scroll: a strip that scrolled sideways put the last tab off
  // the screen with nothing to say it was there.
  .ui-tab-bar { flex-wrap: wrap; overflow-x: visible; }

  // A tab is a finger's width tall on a phone.
  .ui-tab-bar__tab { min-height: 40px; }
}
</style>
