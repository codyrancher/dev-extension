<script>
// A verbatim fork of @shell/components/Tabbed with one addition: a `tab-header` scoped slot in
// each tab's header `<a>`, defaulting to the shell's own label markup.
//
// The shell strip renders a tab header from `labelDisplay`/`labelIcon`/`badge` and has no slot
// for anything else, so a conversation tab could only carry its title - the agent's state, the
// open-larger and the close all had to live in a second ConversationHeader bar below the strip,
// nesting one set of tabs inside another. The slot lets the conversation pages put those
// controls in the tab itself and drop that bar.
//
// And a second, `reorderable` (2026-11-23): its tabs can be dragged into another order, or moved with
// Alt+Shift+Left/Right, and the strip says the new order (`reorder`) for its owner to keep and draw in
// (tab-order.mjs). Off unless asked for.
//
// And a third (2026-12-03): a horizontal strip is one row that scrolls sideways, with the open tab kept on
// screen (tab-scroll.mjs). A strip with more conversations than fit cut off the ones past its edge, the open one
// included. The `tab-row-extras` slot sits after the scrolling tabs rather than inside them, so what a page puts
// there (New, the closed conversations, the drawer's own close) stays put while the tabs scroll. When the tabs
// fit, it looks as it did.
//
// And a fourth (2026-12-21): every tab says aria-selected true or false. The shell's Tab starts `active: null` and
// the strip sets it only when one is chosen, so a tab that arrived afterward said neither until a reload.
//
// And a fifth, `tabFacts` (2026-12-27): the tabs past the strip's edges in a "{n} more" menu after it (tab-scroll.mjs).
// With the scrollbar hidden, nothing but a fade said they were there.
// Everything else here is the shell's, unchanged. Keep it that way.
import head from 'lodash/head';
import isEmpty from 'lodash/isEmpty';
import { sortBy } from '@shell/utils/sort';
import findIndex from 'lodash/findIndex';
import { movedTabOrder, steppedTabOrder } from '../../tab-order.mjs';
import {
  hiddenEdges, hiddenTabs, moreTabs, scrollToShow, wheelSideways
} from '../../tab-scroll.mjs';
import { UiBadge, UiButton, UiMenu } from '../../ui';

// addObject/removeObject/findBy are the shell's own array helpers, inlined here rather than
// imported from `@shell/utils/array`: that is a `.ts` file, and importing it pulls it into this
// extension's type-check, where its untyped `lodash/xor` import fails (no `@types/lodash` here).
// Same behaviour, no new dependency dragged in.
function addObject(ary, obj) {
  if (ary.indexOf(obj) === -1) {
    ary.push(obj);
  }
}

function removeObject(ary, obj) {
  const idx = ary.indexOf(obj);

  if (idx >= 0) {
    ary.splice(idx, 1);
  }

  return ary;
}

function findBy(ary, key, val) {
  return (ary || []).find((x) => x?.[key] === val);
}
import { ExtensionPoint, TabLocation } from '@shell/core/types';
import { getApplicableExtensionEnhancements } from '@shell/core/plugin-helpers';
import Tab from '@shell/components/Tabbed/Tab';
import { ref } from 'vue';
import { useIsInResourceDetailDrawer } from '@shell/components/Drawer/ResourceDetailDrawer/composables';
import { useIsInResourceDetailPage } from '@shell/composables/resourceDetail';
import { useIsInResourceCreatePage, useIsInResourceEditPage } from '@shell/composables/cruResource';

export default {
  name: 'ConversationTabbed',

  components: {
    Tab, UiBadge, UiButton, UiMenu,
  },

  emits: ['changed', 'addTab', 'removeTab', 'reorder'],

  props: {
    /** What is known of a tab by its name, for the "{n} more" menu (tab-scroll.mjs moreTabs). Without it there is none. */
    tabFacts: {
      type:    Function,
      default: null,
    },

    /** Tabs that can be dragged into another order, or moved with Alt+Shift+Left/Right: `reorder` says the order. */
    reorderable: {
      type:    Boolean,
      default: false,
    },

    defaultTab: {
      type:    String,
      default: null,
    },

    sideTabs: {
      type:    Boolean,
      default: false
    },

    hideSingleTab: {
      type:    Boolean,
      default: false
    },

    showTabsAddRemove: {
      type:    Boolean,
      default: false
    },

    // whether or not to scroll to the top of the new tab on tab change. This is particularly ugly with side tabs
    scrollOnChange: {
      type:    Boolean,
      default: false
    },

    /*
     * Off unless asked for. Rancher's Tabbed, which this was lifted from, defaults it on, and that
     * default came along: the drawer and the workspace rail both left it unset, so the drawer
     * wrote `#agent-1` into the address of whatever page it was open over - landing conversation
     * ids in Rancher's history and overwriting the hash a page keeps its own tab in (Automations
     * opened on Events whatever was asked for). Neither wants it; AgentPanel says so.
     */
    useHash: {
      type:    Boolean,
      default: false,
    },

    noContent: {
      type:    Boolean,
      default: false,
    },

    // Remove padding and box-shadow
    flat: {
      type:    Boolean,
      default: false,
    },

    tabsOnly: {
      type:    Boolean,
      default: false,
    },

    resource: {
      type:    Object,
      default: () => {}
    },

    showExtensionTabs: {
      type:    Boolean,
      default: true,
    },

    extensionParams: {
      type:    Object,
      default: null,
    },

    /**
     * Inherited global identifier prefix for tests
     * Define a term based on the parent component to avoid conflicts on multiple components
     */
    componentTestid: {
      type:    String,
      default: 'tabbed'
    },

    removeBorders: {
      type:    Boolean,
      default: false,
    }
  },

  provide() {
    const tabs = this.tabs;

    return {
      sideTabs: this.sideTabs,

      addTab(tab) {
        const existing = findBy(tabs, 'name', tab.name);

        if ( existing ) {
          removeObject(tabs, existing);
        }

        addObject(tabs, tab);
      },

      removeTab(tab) {
        removeObject(tabs, tab);
      }
    };
  },

  data() {
    const location = this.getInitialTabLocation();
    let extensionTabs = this.showExtensionTabs ? getApplicableExtensionEnhancements(this, ExtensionPoint.TAB, location, this.$route, this, this.extensionParams) || [] : [];
    const legacyExtensionTabs = this.showExtensionTabs ? getApplicableExtensionEnhancements(this, ExtensionPoint.TAB, TabLocation.RESOURCE_DETAIL, this.$route, this, this.extensionParams) || [] : [];

    if (!extensionTabs.length) {
      // Support legacy tabs for RESOURCE_DETAIL location
      extensionTabs = legacyExtensionTabs;
    }

    const parsedExtTabs = extensionTabs.map((item) => {
      return {
        ...item,
        active: false
      };
    });

    return {
      tabs:          [...parsedExtTabs],
      extensionTabs: parsedExtTabs,
      activeTabName: null,
      tabRefs:       {},
      /** The tab being dragged, the one it is over, and which side of it it would land (reorderable). */
      dragging:      '',
      dropOn:        '',
      dropAfter:     false,
      /** Whether tabs are scrolled past the strip's start and end, so that edge fades. */
      edgeStart:     false,
      edgeEnd:       false,
      /** The tabs not wholly in view, by name (tabFacts). */
      hidden:        [],
      /** The tabs' names in order when the open one was last brought into view for a change of them. */
      stripOrder:    '',
    };
  },

  mounted() {
    // The strip's own width (a drawer dragged narrower) and each tab's (a title that arrives) can change with
    // no tab being chosen, so the open tab is kept in view on those too.
    if (typeof ResizeObserver !== 'undefined') {
      this.stripObserver = new ResizeObserver((entries) => {
        const active = this.$refs.tablist?.querySelector(':scope > li.tab.active');

        if (entries.some((e) => e.target === this.$refs.tablist || e.target === active)) {
          this.showActive();
        } else {
          this.noteEdges();
        }
      });
    }
    this.$nextTick(() => {
      this.observeStrip();
      this.showActive();
    });
  },

  beforeUnmount() {
    this.stripObserver?.disconnect();
  },

  computed: {
    // keep the tabs list ordered for dynamic tabs
    sortedTabs() {
      return sortBy(this.tabs, ['weight:desc', 'labelDisplay', 'name']);
    },

    // hide tabs based on tab count IF flag is active
    hideTabs() {
      return this.hideSingleTab && this.sortedTabs.length === 1;
    },

    more() {
      return this.tabFacts ? moreTabs(this.hidden, this.tabFacts) : null;
    },
  },

  setup() {
    const isInResourceDetailDrawer = ref(useIsInResourceDetailDrawer());
    const isInResourceDetailPage = ref(useIsInResourceDetailPage());
    const isInResourceEditPage = ref(useIsInResourceEditPage());
    const isInResourceCreatePage = ref(useIsInResourceCreatePage());

    return {
      isInResourceDetailDrawer, isInResourceDetailPage, isInResourceEditPage, isInResourceCreatePage
    };
  },

  watch: {
    defaultTab(val) {
      if (val && this.tabs.some((t) => t.name === val && !t.active)) {
        this.select(val);
      }
    },
    sortedTabs(tabs) {
      const {
        defaultTab,
        useHash
      } = this;
      const activeTab = tabs.find((t) => t.active);

      const hash = useHash ? this.$route.hash : undefined;
      const windowHash = useHash ? hash.slice(1) : undefined;
      const windowHashTabMatch = tabs.find((t) => t.name === windowHash && !t.active);
      const firstTab = head(tabs) || null;

      if (!isEmpty(defaultTab) && !isEmpty(tabs.find((t) => t.name === defaultTab && !t.active))) {
        this.select(defaultTab);
      } else if (isEmpty(activeTab)) {
        if (useHash && !isEmpty(windowHashTabMatch)) {
          this.select(windowHashTabMatch.name);
        } else if (!isEmpty(defaultTab) && !isEmpty(tabs.find((t) => t.name === defaultTab))) {
          this.select(defaultTab);
        } else if (firstTab?.name) {
          this.select(firstTab.name);
        }
      } else if (useHash && activeTab?.name === windowHash) {
        this.select(activeTab.name);
      }

      // A tab added, closed or moved: the open one can have been pushed out of view. A tab whose label alone
      // changed (an unread reply) is none of those, and a strip scrolled along to look at it is left there.
      const order = tabs.map((t) => t.name).join('\n');

      if (order !== this.stripOrder) {
        this.stripOrder = order;
        this.$nextTick(() => {
          this.observeStrip();
          this.showActive();
        });
      }
    },
    activeTabName() {
      this.$nextTick(() => this.showActive(true));
    },
    '$route.hash'() {
      if ( this.useHash ) {
        this.hashChange();
      }
    }
  },

  methods: {
    getInitialTabLocation() {
      if (this.isInResourceEditPage) {
        return TabLocation.RESOURCE_EDIT_PAGE;
      } else if (this.isInResourceDetailDrawer) {
        return TabLocation.RESOURCE_SHOW_CONFIGURATION;
      } else if (this.isInResourceDetailPage) {
        return TabLocation.RESOURCE_DETAIL_PAGE;
      } else if (this.isInResourceCreatePage) {
        return TabLocation.RESOURCE_CREATE_PAGE;
      } else {
        return TabLocation.OTHER;
      }
    },
    hasErrorIcon(tab) {
      return tab.displayAlertIcon || (tab.error && !tab.active);
    },
    hashChange() {
      if (this.scrollOnChange) {
        const scrollable = document.getElementsByTagName('main')[0];

        if (scrollable) {
          scrollable.scrollTop = 0;
        }
      }

      this.select(this.$route.hash);
    },

    find(name) {
      return this.sortedTabs.find((x) => x.name === name );
    },

    select(name/* , event */) {
      const { sortedTabs } = this;

      const cleanName = name.replace('#', '');
      const selected = this.find(cleanName);
      const hashName = `#${ cleanName }`;

      if ( !selected || selected.disabled) {
        return;
      }
      /**
       * Exclude logic with URL anchor (hash) for projects without routing logic (vue-router)
       */
      if ( this.useHash ) {
        const currentRoute = this.$router.currentRoute._value;
        const routeHash = currentRoute.hash;

        if (this.useHash && routeHash !== hashName) {
          const kurrentRoute = { ...currentRoute };

          kurrentRoute.hash = hashName;

          this.$router.replace(kurrentRoute);
        }
      }

      for ( const tab of sortedTabs ) {
        tab.active = (tab.name === selected.name);
      }

      this.$emit('changed', { tab: selected, selectedName: selected.name });
      this.activeTabName = selected.name;
    },

    /* ── Reordering (reorderable) ─────────────────────────────────────────────────────────────── */

    onDragStart(name, event) {
      if (!this.reorderable) {
        return;
      }
      this.dragging = name;
      event.dataTransfer.effectAllowed = 'move';
      // Firefox starts no drag without data.
      event.dataTransfer.setData('text/plain', name);
    },

    /** Over a tab: which half says which side of it the dragged one lands. */
    onDragOver(name, event) {
      if (!this.reorderable || !this.dragging) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      const box = event.currentTarget.getBoundingClientRect();

      this.dropOn = name;
      this.dropAfter = this.sideTabs ? event.clientY > box.top + (box.height / 2) : event.clientX > box.left + (box.width / 2);
    },

    onDragLeave(name) {
      if (this.dropOn === name) {
        this.dropOn = '';
      }
    },

    onDrop(name, event) {
      if (!this.reorderable || !this.dragging) {
        return;
      }
      event.preventDefault();
      const order = movedTabOrder(this.sortedTabs.map((t) => t.name), this.dragging, name, this.dropAfter);

      this.onDragEnd();
      if (order) {
        this.$emit('reorder', order);
      }
    },

    onDragEnd() {
      this.dragging = '';
      this.dropOn = '';
    },

    /** The active tab one place left or right, and still the one with the cursor once the owner redraws. */
    moveActive(by) {
      const active = this.sortedTabs.find((t) => t.active);
      const order = active && steppedTabOrder(this.sortedTabs.map((t) => t.name), active.name, by);

      if (!order) {
        return;
      }
      this.$emit('reorder', order);
      this.$nextTick(() => this.tabRefs[active.name]?.focus());
    },

    /* ── Scrolling (a horizontal strip is one row that scrolls) ──────────────────────────────────── */

    /** The open tab wholly on screen, clear of the faded edges: smoothly when the person chose it. */
    showActive(smooth = false) {
      const strip = this.$refs.tablist;
      const tab = strip?.querySelector(':scope > li.tab.active');

      if (!strip || this.sideTabs) {
        return;
      }
      if (tab) {
        const box = strip.getBoundingClientRect();
        const at = tab.getBoundingClientRect();
        const left = scrollToShow({
          scrollLeft: strip.scrollLeft,
          stripLeft:  box.left,
          stripRight: box.right,
          tabLeft:    at.left,
          tabRight:   at.right,
          inset:      parseFloat(getComputedStyle(strip).getPropertyValue('--strip-fade')) || 0,
        });
        const still = !smooth || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

        if (Math.abs(left - strip.scrollLeft) >= 1) {
          strip.scrollTo({ left, behavior: still ? 'auto' : 'smooth' });
        }
      }
      this.noteEdges();
    },

    noteEdges() {
      const strip = this.$refs.tablist;

      if (strip && !this.sideTabs) {
        const { start, end } = hiddenEdges(strip);

        this.edgeStart = start;
        this.edgeEnd = end;
        const hidden = this.tabFacts ? hiddenTabs(strip, [...strip.querySelectorAll(':scope > li.tab')]) : [];

        // Every scroll event comes here, and the menu is drawn again only when what is out of view changed.
        if (hidden.join('\n') !== this.hidden.join('\n')) {
          this.hidden = hidden;
        }
      }
    },

    /** A tab chosen from the "{n} more" menu, which may be the open one, scrolled along out of view. */
    openHidden(name) {
      this.select(name);
      this.$nextTick(() => {
        this.showActive(true);
        this.tabRefs[name]?.focus({ preventScroll: true });
      });
    },

    /** The strip and every tab in it, watched for a change of width. */
    observeStrip() {
      const strip = this.$refs.tablist;

      if (!this.stripObserver || !strip || this.sideTabs) {
        return;
      }
      this.stripObserver.disconnect();
      this.stripObserver.observe(strip);
      strip.querySelectorAll(':scope > li.tab').forEach((tab) => this.stripObserver.observe(tab));
    },

    /** An up-and-down wheel over the strip moves it sideways, until it is at that end; then the page has it. */
    onStripWheel(event) {
      const strip = this.$refs.tablist;
      const by = strip && !this.sideTabs ? wheelSideways(event, strip.clientWidth) : 0;

      if (!by) {
        return;
      }
      const edges = hiddenEdges(strip);

      if (by < 0 ? edges.start : edges.end) {
        event.preventDefault();
        strip.scrollBy({ left: by, behavior: 'instant' });
      }
    },

    selectNext(direction) {
      const { sortedTabs } = this;
      const currentIdx = sortedTabs.findIndex((x) => x.active);
      const nextIdx = getCyclicalIdx(currentIdx, direction, sortedTabs.length);
      const nextName = sortedTabs[nextIdx].name;

      this.select(nextName);

      this.$nextTick(() => {
        this.$refs.tablist.removeAttribute('tabindex');
        if (this.tabRefs[nextName]) {
          this.tabRefs[nextName].focus();
        }
      });

      function getCyclicalIdx(currentIdx, direction, tabsLength) {
        const nxt = currentIdx + direction;

        if (nxt >= tabsLength) {
          return 0;
        } else if (nxt < 0) {
          return tabsLength - 1;
        } else {
          return nxt;
        }
      }
    },

    tabAddClicked() {
      const activeTabIndex = findIndex(this.tabs, (tab) => tab.active);

      this.$emit('addTab', activeTabIndex);
    },

    tabRemoveClicked() {
      const activeTabIndex = findIndex(this.tabs, (tab) => tab.active);

      this.$emit('removeTab', activeTabIndex);
    },
  },
};
</script>

<template>
  <div
    class="tabbed-container"
    :class="{
      'side-tabs': !!sideTabs,
      'tabs-only': tabsOnly,
      'remove-borders': removeBorders,
      'tabbed-container--filled': flat && !!tabs.length,
      'tabbed-container--flat-empty': flat && !tabs.length,
    }"
    :data-testid="componentTestid"
  >
    <!-- The row: the tabs, which scroll sideways, then the page's extras, which do not. -->
    <div
      v-if="!hideTabs"
      class="tab-strip"
      :class="{ 'tab-strip--side': sideTabs }"
    >
      <ul
        ref="tablist"
        role="tablist"
        class="tabs"
        :class="{'clearfix':!sideTabs, 'vertical': sideTabs, 'horizontal': !sideTabs, 'remove-borders': removeBorders, 'fade-start': edgeStart, 'fade-end': edgeEnd}"
        :data-testid="`${componentTestid}-block`"
        tabindex="0"
        @keydown.right.prevent="(e) => (reorderable && e.altKey && e.shiftKey ? moveActive(1) : selectNext(1))"
        @keydown.left.prevent="(e) => (reorderable && e.altKey && e.shiftKey ? moveActive(-1) : selectNext(-1))"
        @keydown.down.prevent="selectNext(1)"
        @keydown.up.prevent="selectNext(-1)"
        @scroll.passive="noteEdges"
        @wheel="onStripWheel"
      >
        <!-- This is the tabs link... tabs appear here because they are injected from the "Tab" component -->
        <li
          v-for="tab in sortedTabs"
          :id="tab.name"
          :key="tab.name"
          :data-testid="tab.name"
          :class="{tab: true, active: tab.active, disabled: tab.disabled, error: (tab.error), dragging: dragging === tab.name, 'drop-before': dropOn === tab.name && !dropAfter, 'drop-after': dropOn === tab.name && dropAfter}"
          :draggable="reorderable ? 'true' : null"
          @dragstart="onDragStart(tab.name, $event)"
          @dragover="onDragOver(tab.name, $event)"
          @dragleave="onDragLeave(tab.name)"
          @drop="onDrop(tab.name, $event)"
          @dragend="onDragEnd"
        >
          <a
            :id="`tab-${tab.name}`"
            :ref="(el) => { if (el) tabRefs[tab.name] = el; }"
            :data-testid="`btn-${tab.name}`"
            :aria-controls="tab.name"
            :aria-selected="tab.active ? 'true' : 'false'"
            :aria-label="tab.labelDisplay || ''"
            role="tab"
            :aria-keyshortcuts="reorderable ? 'Alt+Shift+ArrowLeft Alt+Shift+ArrowRight' : null"
            :tabindex="tab.active ? '0' : '-1'"
            @click.prevent="select(tab.name, $event)"
            @keyup.enter.space="select(tab.name, $event)"
          >
            <!-- The tab header, overridable per tab; the default is the shell's own label markup. -->
            <slot
              name="tab-header"
              :tab="tab"
            >
              <i
                v-if="tab.labelIcon"
                :class="`tab-label-icon icon ${tab.labelIcon}`"
              />
              <span>
                {{ tab.labelDisplay }}
              </span>
              <span
                v-if="tab.badge"
                class="tab-badge"
              >{{ tab.badge }}</span>
            </slot>
            <i
              v-if="hasErrorIcon(tab)"
              v-clean-tooltip="tab.errorIconTooltip || t('validation.tab')"
              class="conditions-alert-icon icon-error"
            />
          </a>
        </li>
        <li
          v-if="sideTabs && !sortedTabs.length"
          class="tab disabled"
        >
          <a
            href="#"
            @click.prevent
          >(None)</a>
        </li>
        <ul
          v-if="sideTabs && showTabsAddRemove"
          class="tab-list-footer"
        >
          <li>
            <button
              type="button"
              class="btn bg-transparent"
              data-testid="tab-list-add"
              :aria-label="t('tabs.addItem')"
              @click="tabAddClicked"
            >
              <i class="icon icon-plus" />
            </button>
            <button
              type="button"
              class="btn bg-transparent"
              :disabled="!sortedTabs.length"
              data-testid="tab-list-remove"
              :aria-label="t('tabs.removeItem')"
              @click="tabRemoveClicked"
            >
              <i class="icon icon-minus" />
            </button>
          </li>
        </ul>
        <slot
          v-if="sideTabs"
          name="tab-row-extras"
        />
      </ul>
      <div
        v-if="!sideTabs && more"
        class="tab-more"
      >
        <UiMenu
          :items="more.rows"
          align="left"
          max-width="320px"
          aria-label="More tabs"
          @select="openHidden"
        >
          <template #toggle="{ open, toggle }">
            <UiButton
              size="small"
              right-icon="icon-chevron-down"
              :pulse="more.pulse"
              :aria-label="more.ariaLabel"
              :aria-expanded="open ? 'true' : 'false'"
              aria-haspopup="menu"
              data-testid="tab-more"
              @click.stop="toggle"
            >
              {{ more.label }}
              <UiBadge
                v-if="more.asking"
                size="xs"
                tone="asking"
              >
                {{ more.asking }}
              </UiBadge>
            </UiButton>
          </template>
        </UiMenu>
      </div>
      <div
        v-if="!sideTabs && $slots['tab-row-extras']"
        class="tab-row-extras"
      >
        <slot name="tab-row-extras" />
      </div>
    </div>
    <div
      :class="{
        'tab-container': !!tabs.length || !!sideTabs,
        'no-content': noContent,
        'tab-container--flat': !!flat,
      }"
    >
      <!-- This is where "normal" tab content goes... -->
      <slot />
      <!-- Extension tabs content goes here... -->
      <Tab
        v-for="tab, i in extensionTabs"
        :key="`${tab.name}${i}`"
        :name="tab.name"
        :label="tab.label"
        :label-key="tab.labelKey"
        :label-icon="tab.labelIcon"
        :weight="tab.weight"
        :tooltip="tab.tooltip"
        :show-header="tab.showHeader"
        :display-alert-icon="tab.displayAlertIcon"
        :error="tab.error"
        :error-icon-tooltip="tab.errorIconTooltip"
        :badge="tab.badge"
      >
        <component
          :is="tab.component"
          :resource="resource"
        />
      </Tab>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.tabbed-container {
  min-width: fit-content;
  // A flat strip's rule, drawn by its row under the tabs and the extras alike (`.tab-strip`), not by the tab list:
  // the list scrolls, so it clips whatever reaches past it, and the open tab's bar used to reach 1px over the list's
  // own border. Drawn under the row, the bar lies over it as before. The list's border is turned off with
  // !important, which is what it takes to beat design/tokens.css's.
  --strip-rule: linear-gradient(var(--dev-card-border, var(--border)), var(--dev-card-border, var(--border))) left bottom / 100% 1px no-repeat;

  &--filled {
    display:        flex;
    flex-direction: column;
    flex:           1 1 0%;
    min-height:     0;
    min-width:      0;
    max-width:      100%;

    .tab-strip {
      background: var(--strip-rule);
    }

    .tabs.horizontal {
      border: none !important;
      gap:    0;
    }

    .tab-container--flat {
      display:        flex;
      flex-direction: column;
      flex:           1 1 0%;
      min-height:     0;
      min-width:      0;
      max-width:      100%;
      overflow:       hidden;
      border:         none;
      padding:        0;

      :deep([role='tabpanel']) {
        display:        flex;
        flex-direction: column;
        flex:           1 1 0%;
        min-height:     0;
        min-width:      0;
        max-width:      100%;
        overflow:       hidden;
      }
    }
  }

  &--flat-empty {
    flex:      0 0 auto;
    min-width: 0;
    max-width: 100%;

    .tab-strip {
      background: var(--strip-rule);
    }

    .tabs.horizontal {
      border: none !important;
      gap:    0;
    }

    .tab-container--flat {
      display: none;
    }
  }
}

/*
 * The row (2026-12-03): the tabs scroll sideways in a box of their own, as wide as they are until the row is full,
 * and the extras after them take what is left (a Spacer in them still pushes the drawer's controls to its end) and
 * never scroll. The scrollbar is hidden, as a phone's strip already had it: the edge with tabs past it fades, a wheel
 * over the strip moves it, and the keyboard's arrows bring each tab into view as they choose it.
 */
.tab-strip {
  display:     flex;
  align-items: stretch;
  min-width:   0;

  &--side {
    display: contents;
  }

  > .tabs.horizontal {
    // How far an edge with tabs past it fades; the open tab is kept this far clear of it (showActive reads it).
    --strip-fade: 32px;

    flex:            0 1 auto;
    flex-wrap:       nowrap;
    min-width:       0;
    overflow-x:      auto;
    overflow-y:      hidden;
    scrollbar-width: none;

    &::-webkit-scrollbar {
      display: none;
    }

    li.tab {
      flex:          0 0 auto;
      margin-bottom: 0;
    }

    &.fade-start {
      mask-image: linear-gradient(to right, transparent, currentColor var(--strip-fade));
    }

    &.fade-end {
      mask-image: linear-gradient(to left, transparent, currentColor var(--strip-fade));
    }

    &.fade-start.fade-end {
      mask-image: linear-gradient(to right, transparent, currentColor var(--strip-fade), currentColor calc(100% - var(--strip-fade)), transparent);
    }
  }
}

.tab-row-extras {
  display:     flex;
  flex:        1 0 auto;
  align-items: center;
}

.tab-more {
  display:      flex;
  flex:         0 0 auto;
  align-items:  center;
  padding-left: var(--dev-space-2);
}

/* Reorderable: the tab in hand fades, and a bar on the side of the tab it would land beside. */
.tab[draggable="true"] {
  &.dragging {
    opacity: 0.45;
  }

  &.drop-before {
    box-shadow: inset 2px 0 0 var(--primary);
  }

  &.drop-after {
    box-shadow: inset -2px 0 0 var(--primary);
  }
}

.vertical .tab[draggable="true"] {
  &.drop-before {
    box-shadow: inset 0 2px 0 var(--primary);
  }

  &.drop-after {
    box-shadow: inset 0 -2px 0 var(--primary);
  }
}

.tabs {
  list-style-type: none;
  margin: 0;
  padding: 0;

  &:focus-visible {
    outline: none;

    .tab.active {
      @include focus-outline;
      outline-offset: -2px;
    }
  }

  &.horizontal {
    border: solid thin var(--border);
    border-bottom: 0;
    display: flex;
    flex-direction: row;

    &.remove-borders {
      border: none;

      + .tab-container {
        border: none;
        border-top: 1px solid var(--border);
        padding: 0;
        padding-top: 24px;
      }
    }

    + .tab-container {
      border: solid thin var(--border);
    }

    .tab {
      border-radius: 0;
    }

    .tab.active {
      border-bottom: solid 2px var(--active, var(--primary));
    }
  }

  &:focus .tab.active a span {
    text-decoration: underline;
  }

  .tab {
    position: relative;
    float: left;
    padding: 0 4px 0 4px;
    cursor: pointer;

    A {
      display: flex;
      align-items: center;

      &:hover {
        text-decoration: none;
        span {
          text-decoration: underline;
        }
      }
    }

    .conditions-alert-icon {
      color: var(--status-error);
      padding-left: 4px;
      margin-left: auto;
    }

    &:last-child {
      padding-right: 0;
    }

    &.active {
      > A {
        color: var(--active, var(--primary));
        text-decoration: none;
      }
    }

    &.error {
      & A > .icon-error {
        color: var(--status-error);
      }
    }

    .tab-label-icon {
      margin-right: 8px;
    }

    .tab-badge {
      margin-left: 5px;
      background-color: var(--link);
      color: var(--dev-on-accent);
      border-radius: var(--r-sm);
      padding: 1px 7px;
      font-size: 11px;
    }
  }
}

.tab-container {
  padding: 20px;

  &.no-content {
    padding: 0 0 3px 0;
  }

  // Example case: Tabbed component within a tabbed component
  &--flat {
    padding: 0;

    .side-tabs {
      box-shadow: unset;
    }
  }
}

.tabs-only {
  margin-bottom: 20px;

  .tab-container {
    display: none;
  }

  .tabs {
    border: 0;
    border-bottom: 2px solid var(--border);
  }
}

.side-tabs {
  display: flex;
  box-shadow: 0 0 20px var(--shadow);
  border-radius: var(--r-sm);
  background-color: var(--tabbed-sidebar-bg);

  .tab-container {
    padding: 20px;
  }

  & .tabs {
    width: $sideways-tabs-width;
    min-width: $sideways-tabs-width;
    display: flex;
    flex: 1 0;
    flex-direction: column;

    // &.vertical {
    //   .tab.active {
    //     background-color: var(--tabbed-container-bg);
    //   }
    // }

    & .tab {
      width: 100%;
      border-left: solid 5px transparent;

      &.toggle A {
        color: var(--active, var(--primary));
      }

      A {
        color: var(--link, var(--primary));
      }

      &.active {
        background-color: var(--body-bg);
        border-left: solid 5px var(--active, var(--primary));

        & A {
          color: var(--input-label);
        }
      }

      &.disabled {
        background-color: var(--disabled-bg);

        & A {
          color: var(--disabled-text);
          text-decoration: none;
        }
      }
    }
    .tab-list-footer {
      list-style: none;
      padding: 0;
      margin-top: auto;
      z-index: z-index('default');

      li {
        display: flex;
        flex: 1;

        .btn {
          flex: 1 1;
          display: flex;
          justify-content: center;

          &:focus-visible {
            @include focus-outline;
          }
        }

        button:first-of-type {
          border-top: solid 1px var(--border);
          border-right: solid 1px var(--border);
          border-top-left-radius: 0;
          border-top-right-radius: 0;
          border-bottom-right-radius: 0;
        }
        button:last-of-type {
          border-top: solid 1px var(--border);
          border-top-right-radius: 0;
          border-top-left-radius: 0;
          border-bottom-left-radius: 0;
          border-bottom-right-radius: 0;
        }
      }
    }
  }

  &

  .tab-container {
    width: calc(100% - #{$sideways-tabs-width});
    flex-grow: 1;
    background-color: var(--body-bg);
  }
}

.tabs.horizontal {
  align-items: center;
}

// The extras are drawn after the tab list now, not in it: the same sizes reach them there.
.tabs.horizontal,
.tab-strip .tab-row-extras {
  // ── workspace design ── a tab's menu and the New split are 24 and 28, never under 24 (WCAG 2.5.8).
  :deep(.s-menu__trigger) {
    width:           24px;
    height:          24px;
    min-height:      0;
    padding:         0;
    justify-content: center;
    border-radius:   var(--dev-r-xs);
  }

  :deep(.split-btn) {
    align-self:  center;
    margin-left: var(--dev-space-1);
  }

  :deep(.split-btn__main),
  :deep(.split-btn__more) {
    height:        var(--dev-control-sm);
    min-height:    0;
    border:        none;
    background:    none;
    border-radius: var(--dev-r-xs);
    color:         var(--body-text);
    opacity:       0.7;

    &:hover:not(:disabled) {
      opacity:    1;
      background: var(--default-hover-bg, var(--body-bg));
    }
  }

  :deep(.split-btn__main) {
    gap:       var(--dev-space-3);
    padding:   0 var(--dev-space-3);
    font-size: var(--dev-font-md);
  }

  :deep(.split-btn__more) {
    width:     24px;
    padding:   0;
    font-size: var(--dev-font-xs);
  }
}

/*
 * The conversation strip is a row of cells, 42 tall, each 16 in from its edges (the person asked for the tabs'
 * spacing back, 2026-11-27), so 32 separate one tab's caret from the next tab's mark. The first cell starts at the
 * box's edge: the conversation's inset is for what is under the strip, not the tabs ("Tabs should still be left
 * aligned without the padding"). Written from the container down, so it outranks design/tokens.css's padding for
 * every Rancher tab.
 */
/* A conversation with a reply the person has not read, or a question for them: the tab tinted, never a dot. */
.tabbed-container .tabs.horizontal li.tab:not(.active) a:has([data-unread]) {
  background-color: color-mix(in srgb, var(--dev-accent) 12%, transparent);
}

.tabbed-container .tabs.horizontal li.tab a {
  border-radius: 0;
  min-height: var(--dev-conversation-tab-row);
  height:     var(--dev-conversation-tab-row);
  padding:    0 var(--dev-conversation-tab-pad);
}
</style>
