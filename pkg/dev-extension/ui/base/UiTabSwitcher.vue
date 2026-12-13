<script>
// A set of tabs on a phone: one full-width control naming the section shown, with its count in its tone, whose press
// opens a bottom sheet listing every section with its count. Choosing one switches to it and brings its top into
// view under the control.
//
// The person's PR page (2026-12-04) had more tabs than 390px holds, and a strip that scrolls sideways hides the
// ones it cannot fit. Accordions were the other idea, and two things decided against them: a long section (a diff,
// a long conversation) pushes every header after it off the screen, so the next section is a long scroll away; and
// the page would show several sections at once on a phone and one on a desktop, with different addresses. The
// switcher keeps the desktop's one section at a time, and the way to every other is one tap from anywhere.
//
// UiTabBar and UiTabs draw it instead of their strip at a phone's width (ui/tab-mode.mjs); it is not used alone.
import UiActionSheet from './UiActionSheet.vue';
import UiBadge from './UiBadge.vue';

export default {
  name: 'UiTabSwitcher',

  components: { UiActionSheet, UiBadge },

  props: {
    /** The section shown, by id. */
    modelValue: {
      type:    String,
      default: '',
    },

    /** `{ id, label, count?, countTone?, title?, pulse? }` per section, as UiTabBar's tabs; `title` is said under it in the sheet. */
    tabs: {
      type:    Array,
      default: () => [],
    },

    /** What the sections are ("Views of the pull request"): the sheet's title, and said with the control. */
    label: {
      type:    String,
      default: 'Sections',
    },
  },

  emits: ['update:modelValue'],

  data() {
    return {
      open: false,
      uid:  `ui-tab-switcher-${ Math.random().toString(36).slice(2, 9) }`,
    };
  },

  computed: {
    index() {
      return Math.max(0, this.tabs.findIndex((t) => t.id === this.modelValue));
    },

    current() {
      return this.tabs[this.index] || { id: '', label: '' };
    },

    /** Whether a non-current tab is pulsing for unseen content (G1). */
    hasPulse() {
      return this.tabs.some((t) => !!t.pulse && t.id !== this.modelValue);
    },

    /** The sheet's rows: each section, its count, its pulse state, and its title as the line under it. */
    items() {
      return this.tabs.map((t) => ({
        id:          t.id,
        label:       t.label,
        count:       this.hasCount(t) ? String(t.count) : '',
        countTone:   this.toneOf(t),
        description: t.title && t.title !== t.label ? t.title : '',
        pulse:       !!t.pulse && t.id !== this.modelValue,
      }));
    },

    /** What a screen reader hears after the control's name: where it is, what the count means, and what a press opens. */
    said() {
      const title = this.current.title && this.current.title !== this.current.label ? `: ${ this.current.title }` : '';

      return `${ this.label }, ${ this.index + 1 } of ${ this.tabs.length }${ title }. Opens the list of all ${ this.tabs.length } to switch.`;
    },
  },

  methods: {
    hasCount(tab) {
      return tab.count !== undefined && tab.count !== null && tab.count !== '';
    },

    /** The count's tone as UiBadge names it: a tab's '' is its default ground. */
    toneOf(tab) {
      const tone = tab.countTone || tab.tone || '';

      return tone && tone !== 'default' ? tone : 'default';
    },

    pick(id) {
      this.open = false;
      if (id !== this.modelValue) {
        this.$emit('update:modelValue', id);
      }
      // Once the parent has drawn the section chosen: its top under the control, and the cursor back on the control.
      this.$nextTick(() => requestAnimationFrame(() => {
        this.toSectionTop();
        this.$refs.button?.focus({ preventScroll: true });
      }));
    },

    close() {
      this.open = false;
      this.$nextTick(() => this.$refs.button?.focus({ preventScroll: true }));
    },

    /**
     * Bring the section's top in under the control. The control is sticky itself or inside a sticky bar, and the
     * section is what follows that bar; when the section's top has scrolled up under the bar, scroll back to it.
     * A section whose top is already in view below the bar stays where it is.
     */
    toSectionTop() {
      let host = this.$el;

      for (let el = this.$el; el && el !== document.body; el = el.parentElement) {
        if (getComputedStyle(el).position === 'sticky') {
          host = el;
          break;
        }
      }
      const next = host.nextElementSibling;
      let scroller = host.parentElement;

      while (scroller && scroller !== document.body && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) {
        scroller = scroller.parentElement;
      }
      if (!next) {
        return;
      }
      const by = next.getBoundingClientRect().top - host.getBoundingClientRect().bottom;

      if (by < 0) {
        (scroller && scroller !== document.body ? scroller : document.scrollingElement)?.scrollBy({ top: by });
      }
    },
  },
};
</script>

<template>
  <div class="ui-tab-switcher">
    <button
      ref="button"
      type="button"
      class="ui-tab-switcher__button"
      :class="{ 'ui-tab-switcher__button--pulse': hasPulse && !open }"
      aria-haspopup="dialog"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-describedby="`${ uid }-said`"
      data-testid="ui-tab-switcher"
      @click="open = true"
    >
      <span class="ui-tab-switcher__label">{{ current.label }}</span>
      <UiBadge
        v-if="hasCount(current)"
        size="sm"
        :tone="toneOf(current)"
      >
        {{ current.count }}
      </UiBadge>
      <i
        class="icon icon-chevron-down ui-tab-switcher__chevron"
        aria-hidden="true"
      />
    </button>
    <span
      :id="`${ uid }-said`"
      class="ui-tab-switcher__said"
    >{{ said }}</span>
    <UiActionSheet
      v-if="open"
      :title="label"
      :items="items"
      :current="modelValue"
      :rows-label="label"
      list
      @pick="pick"
      @close="close"
    />
  </div>
</template>

<style lang="scss" scoped>
.ui-tab-switcher {
  flex:      1 1 100%;
  min-width: 0;
}

.ui-tab-switcher__button {
  display:       flex;
  align-items:   center;
  gap:           var(--dev-space-2);
  box-sizing:    border-box;
  width:         100%;
  min-width:     0;
  min-height:    44px;
  padding:       0 var(--dev-card-pad);
  border:        1px solid var(--dev-control-border);
  border-radius: var(--r-md);
  background:    var(--body-bg);
  color:         var(--body-text);
  font:          inherit;
  font-size:     15px;
  font-weight:   600;
  line-height:   20px;
  text-align:    start;
  cursor:        pointer;

  &:hover { background: var(--dev-hover-bg, var(--box-bg)); }

  &:focus-visible {
    outline:        2px solid var(--dev-accent);
    outline-offset: 2px;
  }
}

// Unseen tab while closed (G1): breathes in the accent until opened or the pulsing tab is shown.
.ui-tab-switcher__button--pulse {
  border-color:     var(--dev-accent);
  background-color: color-mix(in srgb, var(--dev-accent) 8%, var(--body-bg));
  animation:        dev-unseen 2.4s ease-in-out var(--dev-unseen-cycles);

  &:hover,
  &:focus-visible {
    animation: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ui-tab-switcher__button--pulse {
    animation:        none;
    background-color: color-mix(in srgb, var(--dev-accent) 14%, transparent);
    box-shadow:       inset 0 0 0 1px var(--dev-accent);
  }
}

.ui-tab-switcher__label {
  min-width:     0;
  overflow:      hidden;
  white-space:   nowrap;
  text-overflow: ellipsis;
}

.ui-tab-switcher__chevron {
  flex:        0 0 auto;
  margin-left: auto;
  color:       var(--muted);
  font-size:   16px;
}

// Read with the control, never drawn.
.ui-tab-switcher__said {
  position:    absolute;
  width:       1px;
  height:      1px;
  overflow:    hidden;
  clip:        rect(0 0 0 0);
  white-space: nowrap;
}
</style>
