<script>
// My Work: the page Dev opens on. A column of widgets (home/widgets.ts) whose order and settings are a
// YAML layout in a ConfigMap (home-layout.mjs, MY_WORK_LAYOUT) that an agent changes when asked: the page
// reads it every few seconds while it is seen, so a change shows without a reload. Nothing here edits the
// layout. Customize is a card, like the nav headings', suggesting what to ask an agent and opening a
// conversation with that prompt and the layout's schema in its box.
//
// The old tabs' addresses (`#reviewing`, `#dependabot`, ...) scroll to the widget that replaced them. The
// queue is the cluster default owner's GitHub work, one person per cluster as dev-api has always read it,
// so the header says whose it is when that is not the viewer's.
import { NarrowMixin } from '../design/narrow';
import {
  Page, Stack, Row, Tiles, Tile, UiButton, UiIconButton, UiMenu, UiText, UiDialog, UiSplitButton,
  UiSkeleton, UiEmptyState, UiModal,
} from '../ui';
import HoverCard from '../components/HoverCard.vue';
import hoverCard from '../components/hover-card';
import HomeFrame from '../components/home/HomeFrame.vue';
import LayoutPrompts from '../components/home/LayoutPrompts.vue';
import {
  layoutOf, widgetForHash, defaultLayout, LAYOUT_PROMPTS, LAYOUT_HINT, layoutPrompt, MY_WORK_LAYOUT,
} from '../home-layout.mjs';
import {
  home, useSources, setHomeStore, refreshHome, serviceState,
} from '../home/home-data';
import { layoutSource, watchLayout, layoutYaml } from '../home/layout-source';
import { requireSetup } from '../home/setup-gate';
import { WIDGETS } from '../home/widgets';
import { startAgentConversationWith } from '../overlay';
import { ago } from '../chat-state.mjs';


/** How long an old tab's link keeps its widget in view while the widgets above it fill in. */
const HOLD_MS = 10000;

/** What an empty layout suggests asking for. */
const EMPTY_PROMPT = 'On My Work, put back the default widgets';

/** The sources the page itself reads, whatever its widgets are. */
const PAGE_SOURCES = ['prefs', 'setup', 'queue', 'workspaces'];

export default {
  name: 'DevMyWork',

  mixins: [NarrowMixin, hoverCard],

  components: {
    Page, Stack, Row, Tiles, Tile, UiButton, UiIconButton, UiMenu, UiText, UiDialog, UiSplitButton, UiSkeleton, UiEmptyState, UiModal, HoverCard, HomeFrame, LayoutPrompts,
  },

  data() {
    return {
      home,
      layoutSource,
      /** Widgets opened or closed on this visit: the layout says how each starts. */
      opened:       {},
      /** Get set up, hidden on this visit after it said "You're set up". */
      dismissed:    {},
      /** Setup had a required step open during this visit: it stays to say "You're set up". */
      setupWasOpen: false,
      prompts:      LAYOUT_PROMPTS,
      hint:         LAYOUT_HINT,
      emptyPrompt:  EMPTY_PROMPT,
      cardError:    '',
      /** The prompts' dialog, a phone's Customize. */
      customizeOpen: false,
    };
  },

  computed: {
    setupReady() {
      const status = home.setup;

      if (!status || !status.checked) {
        return true;
      }
      if (status.untracked) {
        return serviceState('github') !== 'todo' && serviceState('github') !== 'failed';
      }

      return !!status.ready;
    },

    jiraConnected() {
      const step = home.setup?.steps?.find((one) => one.id === 'jira');

      return step ? step.state === 'done' : !!home.jira.queue?.configured;
    },

    layout() {
      return layoutOf(layoutSource.doc, {
        setupReady: this.setupReady, setupJustDone: this.setupWasOpen && this.setupReady, jiraConnected: this.jiraConnected,
      });
    },

    widgets() {
      // Dependabot is not drawn before GitHub is connected (onboarding P3, the design's 2.2): it has nothing to say.
      const github = serviceState('github');
      const connected = github !== 'todo' && github !== 'failed';

      return this.layout.widgets.filter((w) => !this.dismissed[w.id] && (connected || w.type !== 'dependabot'));
    },

    /** What is wrong with the layout, for one quiet line: the first problem, and how many more. */
    problems() {
      return [layoutSource.error, ...this.layout.problems].filter(Boolean);
    },

    /** What an empty layout says: where it is, and what to ask. */
    emptyDescription() {
      return `${ LAYOUT_HINT } Ask an agent to add some, for example: "${ EMPTY_PROMPT }".`;
    },

    problemLine() {
      const [first, ...rest] = this.problems;

      return first ? `My Work's layout (ConfigMap ${ MY_WORK_LAYOUT.namespace }/${ MY_WORK_LAYOUT.name }): ${ first }${ rest.length ? ` (and ${ rest.length } more)` : '' }.` : '';
    },

    sources() {
      return [...new Set([...PAGE_SOURCES, ...this.widgets.flatMap((w) => WIDGETS[w.type]?.sources || [])])].sort().join(',');
    },

    login() {
      return home.queue.work?.login || home.setup?.queueLogin || '';
    },

    /** Whose GitHub the queue is read as, when it is not the viewer's own (one person per cluster). */
    whose() {
      const queue = home.setup?.queueLogin || home.queue.work?.login || '';
      const viewer = home.setup?.viewerLogin || '';

      return queue && viewer && queue.toLowerCase() !== viewer.toLowerCase() ? queue : '';
    },

    conflict() {
      return !!home.setup?.sharedStoreConflict;
    },

    /** The queue's standing, when it is worth a line: late, or failing. No token is the widgets' to say. */
    queueNote() {
      const standing = home.queue.standing;

      if (!standing || !['stale', 'unavailable'].includes(standing.state) || (standing.state === 'unavailable' && !home.queue.work)) {
        return '';
      }

      return `${ standing.note }${ standing.state === 'unavailable' ? ' What is shown was read before.' : '' }`;
    },

    updated() {
      return home.queue.checkedAt ? ago(home.queue.checkedAt) : '';
    },

    /** The phone's page menu: what the header's split and Customize hold on a desktop. */
    pageMenu() {
      return [
        { id: 'github', label: 'Read GitHub now', icon: 'icon-git' },
        { id: 'customize', label: 'Customize', icon: 'icon-edit' },
      ];
    },

    refreshOptions() {
      return [
        { id: 'refresh', label: 'Refresh', icon: 'icon-refresh' },
        { id: 'github', label: 'Read GitHub now (can take a minute)', icon: 'icon-git' },
      ];
    },
  },

  watch: {
    sources: {
      immediate: true,
      handler(now) {
        const release = this.releaseSources;

        this.releaseSources = useSources(now.split(','));
        release?.();
      },
    },

    // Setup that was open during this visit stays to say "You're set up" once it is done. The status is
    // only read once it is checked (every source read once), so a person already set up never sees it.
    setupReady: {
      immediate: true,
      handler(ready) {
        if (!ready) {
          this.setupWasOpen = true;
        }
      },
    },

    '$route.hash'() {
      this.focusHash();
    },

    // The widgets are drawn once the layout has been read (found, none, or not readable), so an old
    // tab's address or one of the layout's own ids is looked for in the layout that will stay.
    'layoutSource.read'(read) {
      if (read) {
        this.$nextTick(() => this.focusHash());
      }
    },

  },

  created() {
    setHomeStore(this.$store);
  },

  mounted() {
    this.stopLayout = watchLayout();
    if (layoutSource.read) {
      this.focusHash();
    }
  },

  beforeUnmount() {
    this.releaseSources?.();
    this.stopLayout?.();
    this.stopHold?.();
  },

  methods: {
    isOpen(widget) {
      return this.opened[widget.id] ?? !widget.collapsed;
    },

    setOpen(widget, open) {
      this.opened = { ...this.opened, [widget.id]: open };
    },

    frame(id) {
      const found = this.$refs[`frame-${ id }`];

      return Array.isArray(found) ? found[0] : found;
    },

    refresh(id) {
      refreshHome(id === 'github');
    },

    /**
     * An old tab's address, or a widget's: open it for this visit, focus it, and keep it in view while
     * the widgets above it fill in and push it down, until the person scrolls or presses something.
     */
    focusHash() {
      const id = widgetForHash(this.layout, this.$route?.hash);

      if (!id) {
        return;
      }
      this.opened = { ...this.opened, [id]: true };
      this.$nextTick(() => {
        const frame = this.frame(id);
        const el = frame?.$el;

        if (!el?.scrollIntoView) {
          return;
        }
        const align = () => el.scrollIntoView({ block: 'start' });

        align();
        frame.focusFrame();
        this.holdInView(align);
      });
    },

    /** Run `align` whenever the page's size changes, until the person takes over or HOLD_MS pass. */
    holdInView(align) {
      this.stopHold?.();
      if (typeof ResizeObserver === 'undefined' || !(this.$refs.tiles?.$el || this.$el)?.nodeType) {
        return;
      }
      const watcher = new ResizeObserver(() => align());
      const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
      const stop = () => {
        watcher.disconnect();
        clearTimeout(timer);
        events.forEach((name) => window.removeEventListener(name, stop, true));
        this.stopHold = null;
      };
      const timer = setTimeout(stop, HOLD_MS);

      // The widgets' run, which grows as each one fills in; the page's frame keeps its own height.
      watcher.observe(this.$refs.tiles?.$el || this.$el);
      events.forEach((name) => window.addEventListener(name, stop, true));
      this.stopHold = stop;
    },

    // ── Customize: a card of prompts, as the nav headings have ──

    pageMenuPick(id) {
      if (id === 'customize') {
        this.customizeOpen = true;
      } else {
        this.refresh(id);
      }
    },

    showCustomize(event) {
      this.openCard({ id: 'my-work-layout' }, event, { label: 'Change My Work' });
    },

    /** A tap has no hover: it opens the card at once. Escape or a press elsewhere closes it. */
    toggleCustomize(event) {
      const anchor = event?.currentTarget;

      if (!this.card && anchor?.getBoundingClientRect) {
        this.cardHover.cancel();
        this.card = { item: { id: 'my-work-layout' }, label: 'Change My Work', anchor };
      }
    },

    /**
     * "prompting an agent": a new conversation in the drawer with the prompt in its box, and the layout's
     * schema and the layout drawn now under it, so the agent can write it even with no ConfigMap yet.
     * The agent is the one thing this needs, so the setup gate asks for it first.
     */
    async promptAgent(prompt) {
      this.dropCard();
      this.cardError = '';
      if (!await requireSetup(['agent'], 'An agent changes My Work\'s layout for you.')) {
        return;
      }
      try {
        await startAgentConversationWith(layoutPrompt(prompt, layoutYaml(layoutSource.doc || defaultLayout())), 'my-work-layout');
      } catch (e) {
        this.cardError = e?.message || String(e);
      }
    },
  },
};
</script>

<template>
  <!--
    Every section the page's full width, left-aligned beside the sidebar (the person, 2026-11-27: "all of
    the accordion should be the full page"); on a phone the page's 10px inset is the only side inset.
  -->
  <Page
    title="My Work"
    cards
    data-testid="my-work"
  >
    <!-- A phone has no room for it (the designer's §2.1): Next up's header says how old GitHub's data is. -->
    <template
      v-if="!narrow"
      #lede
    >
      <UiText v-if="login">
        @{{ login }}<template v-if="updated">
          &middot; updated {{ updated }}
        </template>
      </UiText>
      <UiText v-else>
        What needs you, and the one thing to press for each.
      </UiText>
    </template>
    <template #actions>
      <Row
        gap="2"
        align="center"
      >
        <!-- A phone: two 44px icons, Refresh and a page menu (the designer's §2.1), so Next up's first card fits the first screen. -->
        <template v-if="narrow">
          <UiIconButton
            icon="icon-refresh"
            :aria-label="home.queue.reading ? 'Reading…' : 'Refresh'"
            :aria-busy="home.queue.reading ? 'true' : undefined"
            data-testid="my-work-refresh"
            @click="refresh('refresh')"
          />
          <UiMenu
            :items="pageMenu"
            value=""
            @select="pageMenuPick"
          >
            <template #toggle="{ open, toggle }">
              <UiIconButton
                icon="icon-actions"
                aria-label="More for My Work"
                aria-haspopup="menu"
                :aria-expanded="open ? 'true' : 'false'"
                data-testid="my-work-page-menu"
                @click="toggle"
              />
            </template>
          </UiMenu>
        </template>
        <UiSplitButton
          v-else
          variant="secondary"
          :options="refreshOptions"
          :disabled="home.queue.reading"
          label="Refresh"
          testid="my-work-refresh"
          @pick="refresh"
        >
          {{ home.queue.reading ? 'Reading…' : 'Refresh' }}
        </UiSplitButton>
        <UiButton
          v-if="!narrow"
          variant="secondary"
          left-icon="edit"
          aria-haspopup="dialog"
          :aria-expanded="String(!!card)"
          data-testid="my-work-customize"
          @click="toggleCustomize"
          @mouseenter="showCustomize"
          @mouseleave="hideCard"
          @focus="showCustomize"
          @blur="hideCard"
        >
          Customize
        </UiButton>
      </Row>
    </template>

    <Stack gap="4">
      <!--
        Whose GitHub this is, when it is not the viewer's. Two tokens and no default is the inbox's
        (`github-default`, 2026-11-27): one place for one fact, so the page says nothing of it here.
      -->
      <UiText
        v-if="whose && !conflict"
        size="sm"
        tone="muted"
        data-testid="my-work-whose"
      >
        Showing @{{ whose }}'s GitHub work. This cluster reads one person's GitHub.
      </UiText>

      <UiText
        v-if="problemLine"
        size="sm"
        tone="muted"
        :title="problems.join('\n')"
        data-testid="my-work-layout-problem"
      >
        {{ problemLine }}
      </UiText>
      <UiText
        v-if="cardError"
        size="sm"
        tone="error"
      >
        {{ cardError }}
      </UiText>

      <!-- How old what is shown is: context for the page, so a quiet line, not a notice. -->
      <UiText
        v-if="queueNote"
        size="sm"
        tone="muted"
        data-testid="my-work-queue-standing"
      >
        {{ queueNote }}
      </UiText>

      <Stack
        v-if="!layoutSource.read"
        gap="4"
        aria-busy="true"
        data-testid="my-work-layout-reading"
      >
        <UiSkeleton
          v-for="n in 3"
          :key="n"
          size="control"
          width="100%"
        />
      </Stack>
      <UiEmptyState
        v-else-if="!widgets.length"
        icon="icon-list-flat"
        title="This layout has no widgets"
        :description="emptyDescription"
        data-testid="my-work-layout-empty"
      >
        <template #actions>
          <UiButton
            variant="secondary"
            @click="promptAgent(emptyPrompt)"
          >
            Ask an agent
          </UiButton>
        </template>
      </UiEmptyState>
      <Tiles
        v-else
        ref="tiles"
        gap="4"
      >
        <Tile
          v-for="widget in widgets"
          :key="widget.id"
          :size="widget.size"
        >
          <HomeFrame
            :ref="`frame-${ widget.id }`"
            :widget="widget"
            :open="isOpen(widget)"
            @update:open="setOpen(widget, $event)"
            @hide="dismissed = { ...dismissed, [widget.id]: true }"
          />
        </Tile>
      </Tiles>
    </Stack>

    <HoverCard
      v-if="card"
      :card="card"
      @keep="keepCard"
      @hide="hideCard"
      @drop="dropCard"
    >
      <template #body>
        <LayoutPrompts
          :prompts="prompts"
          :hint="hint"
          @ask="promptAgent"
        />
      </template>
    </HoverCard>

    <!-- A phone has no hover, and a card beside the button has no room: the same prompts in a dialog. -->
    <UiModal
      v-if="customizeOpen"
      title="Change My Work"
      testid="my-work-customize-dialog"
      @close="customizeOpen = false"
    >
      <LayoutPrompts
        :prompts="prompts"
        :hint="hint"
        @ask="customizeOpen = false; promptAgent($event)"
      />
    </UiModal>

    <!-- No toast (the notifications rules, 2026-11-27): a row says what its press did, on its own button. -->
    <UiDialog
      v-if="home.asking"
      :title="home.asking.title"
      :message="home.asking.message"
      :confirm-label="home.asking.confirmLabel"
      @confirm="home.asking.answer(true)"
      @cancel="home.asking.answer(false)"
    />
  </Page>
</template>
