<script>
// My Work: the page Dev opens on. A column of widgets (home/widgets.ts) whose order and settings are a
// YAML layout, the person's own, else this Rancher's default, else the built-in one (home-layout.mjs), that an
// agent changes when asked. The page follows dev-api's topic for it (home/layout-source.ts, multi-user phase 2),
// so a change shows without a reload. Nothing here edits the layout. Customize is a card at the end of the column
// (onboarding P4, R14), drawn only for someone with an agent of their own: its button opens the agent with a change
// naming widgets on the page in its box, unsent.
//
// The old tabs' addresses (`#reviewing`, `#dependabot`, ...) scroll to the widget that replaced them. The header
// names the viewer's GitHub login; until R2 a cluster whose queue is read as someone else's says whose it is.
import { NarrowMixin } from '../design/narrow';
import {
  Page, Stack, Row, Tiles, Tile, Card, UiButton, UiHeading, UiText, UiDialog, UiSplitButton,
  UiLoading, UiEmptyState,
} from '../ui';
import HomeFrame from '../components/home/HomeFrame.vue';
import TrustSheet from '../components/trust/TrustSheet.vue';
import {
  layoutOf, widgetForHash, layoutLines, layoutSourceOf, layoutEmptyDescription, layoutPreview,
} from '../home-layout.mjs';
import { customizePrompts, FIRST_RUN_CUSTOMIZE } from '../first-run-copy.mjs';
import { firstStepsShown, firstStepsRecordNow } from '../home/first-steps';
import {
  home, useSources, setHomeStore, refreshHome, serviceState,
} from '../home/home-data';
import { layoutSource, watchLayout } from '../home/layout-source';
import { requireSetup } from '../home/setup-gate';
import { WIDGETS } from '../home/widgets';
import { startAgentConversationWith } from '../overlay';
import { meNow, readMe } from '../api';
import { meRecordAgentOwn } from '../me-record.mjs';
import { ago } from '../chat-state.mjs';
import { readKept, writeKept } from '../page-memory.mjs';
import {
  FACTS_KEPT, FACTS_WAIT_MS, factsFromKept, keptFacts, factsToDraw,
} from '../my-work-cache.mjs';


/** How long an old tab's link keeps its widget in view while the widgets above it fill in. */
const HOLD_MS = 10000;

/** What an empty layout suggests asking for. */
const EMPTY_PROMPT = 'On My Work, put back the default widgets';

/** The sources the page itself reads, whatever its widgets are. */
const PAGE_SOURCES = ['prefs', 'setup', 'queue', 'workspaces'];

/** `?layout-preview=<id>` (home-layout.mjs LAYOUT_PREVIEWS): the layout's lines drawn in one of their states, for captures. */
const LAYOUT_PREVIEW = layoutPreview(typeof window === 'undefined' ? '' : window.location.search);

export default {
  name: 'DevMyWork',

  mixins: [NarrowMixin],

  components: {
    Page, Stack, Row, Tiles, Tile, Card, UiButton, UiHeading, UiText, UiDialog, UiSplitButton, UiLoading, UiEmptyState, HomeFrame, TrustSheet,
  },

  data() {
    return {
      home,
      layoutSource,
      /** Why you can trust it (components/trust/TrustSheet.vue): how a fix and a review are made here. */
      trustOpen:    false,
      /** Widgets opened or closed on this visit: the layout says how each starts. */
      opened:       {},
      /** Get set up, hidden on this visit after it said "You're set up". */
      dismissed:    {},
      /** Setup had a required step open during this visit: it stays to say "You're set up". */
      setupWasOpen: false,
      emptyPrompt:  EMPTY_PROMPT,
      cardError:    '',
      customize:    FIRST_RUN_CUSTOMIZE,
      /** Which widgets the layout drew on this browser's last visit hung on these (my-work-cache.mjs). */
      keptFacts:    factsFromKept(readKept(FACTS_KEPT)),
      /** Setup's first read has been waited for long enough (FACTS_WAIT_MS): draw with what is known. */
      factsWaited:  false,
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

    /** First steps is drawn (onboarding P4): the setup widget stays first, open, whatever the layout says. */
    firstSteps() {
      return firstStepsShown();
    },

    /** Whether the facts below are read yet: setup's sources (checked, or not followed) and the person's prefs. */
    factsKnown() {
      return !!home.setup && (!!home.setup.checked || !!home.setup.untracked) && home.prefs !== null;
    },

    /** What decides which of the layout's widgets are drawn, as read now. */
    liveFacts() {
      const github = serviceState('github');

      return {
        setupReady: this.setupReady && !this.firstSteps, jiraConnected: this.jiraConnected, github: github !== 'todo' && github !== 'failed',
      };
    },

    /**
     * The facts the widgets are drawn with (my-work-cache.mjs factsToDraw): as read, once they are; until then as they
     * were on this browser's last visit, so Get set up or SURE bugs does not appear a second after the page; with
     * nothing kept, none, and the page waits for them (at most FACTS_WAIT_MS) rather than draw a list that changes.
     */
    facts() {
      return factsToDraw({
        live: this.liveFacts, liveKnown: this.factsKnown, kept: this.keptFacts, waited: this.factsWaited,
      });
    },

    /** The layout is known (read, or kept from the last visit) and so is what decides its widgets: draw them. */
    drawable() {
      return !LAYOUT_PREVIEW?.unknown && layoutSource.known && !!this.facts;
    },

    layout() {
      const facts = this.facts || this.liveFacts;

      return layoutOf(layoutSource.doc, {
        setupReady: facts.setupReady, setupJustDone: this.setupWasOpen && this.setupReady, jiraConnected: facts.jiraConnected,
      });
    },

    /** Customize's prompts, naming widgets on the page: the face's first, then the caret's (first-run-copy.mjs). */
    customizePrompts() {
      return customizePrompts(this.widgets);
    },

    customizeCaret() {
      return this.customizePrompts.slice(1).map((prompt, i) => ({ id: `prompt-${ i + 1 }`, label: prompt }));
    },

    widgets() {
      if (LAYOUT_PREVIEW?.empty) {
        return [];
      }
      // Dependabot is not drawn before GitHub is connected (onboarding P3, the design's 2.2): it has nothing to say.
      const connected = (this.facts || this.liveFacts).github;

      return this.layout.widgets.filter((w) => !this.dismissed[w.id] && (connected || w.type !== 'dependabot'));
    },

    /**
     * What the page says about the layout (home-layout.mjs layoutLines, design review B6): its mistakes in one quiet line,
     * blamed on whose layout it is, and a read that failed in a line of its own. Neither says where a layout is kept.
     */
    layoutLines() {
      const said = LAYOUT_PREVIEW || {
        source: layoutSourceOf(layoutSource), error: layoutSource.error, problems: this.layout.problems,
      };

      return layoutLines(said);
    },

    /** Every mistake, for the problem line's hover text. */
    problems() {
      return this.layoutLines.all;
    },

    problemLine() {
      return this.layoutLines.problem;
    },

    /** A read of the layout that failed: not a mistake in it, so not said as one. */
    unreadLine() {
      return this.layoutLines.unread;
    },

    /** What an empty layout says, and what to ask. */
    emptyDescription() {
      return layoutEmptyDescription(EMPTY_PROMPT);
    },

    /**
     * Whether the person has an agent of their own (me-record.mjs meRecordAgentOwn, design B3): Customize asks it, so the
     * card is drawn only once GET /me says so. null until it answers, which draws nothing, so the card never flashes.
     */
    agentOwn() {
      return meRecordAgentOwn(meNow.record, meNow.known);
    },

    sources() {
      return [...new Set([...PAGE_SOURCES, ...this.widgets.flatMap((w) => WIDGETS[w.type]?.sources || [])])].sort().join(',');
    },

    /** The viewer's own GitHub login (multi-user phase 2): their queue's, else the one their setup read. */
    login() {
      return home.queue.work?.login || home.setup?.viewerLogin || '';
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

    /** Sample prompt for the Refresh split button's Edit My Work option. */
    editSamplePrompts() {
      return [
        this.customizePrompts[0] || 'On My Work, move My pull requests above Next up',
      ];
    },

    refreshOptions() {
      const items = [
        { id: 'refresh', label: 'Refresh', icon: 'icon-refresh' },
        { id: 'github', label: 'Read GitHub now (can take a minute)', icon: 'icon-git' },
      ];

      if (this.layout.editOption !== false) {
        items.push(
          { id: 'divider-edit', divider: true },
          {
            id:          'edit-0',
            label:       'Edit My Work',
            description: 'Edit the page using an agent',
            icon:        'icon-edit',
          },
        );
      }

      return items;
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

    // The widgets are drawn once the layout is known (kept, found, or none) and so is what decides them, so an old
    // tab's address or one of the layout's own ids is looked for in the layout that will stay.
    drawable(now) {
      if (now) {
        this.$nextTick(() => this.focusHash());
      }
    },

    // Kept for the next visit once read: the widgets it draws then are these.
    liveFacts: {
      handler(now) {
        if (this.factsKnown) {
          writeKept(FACTS_KEPT, keptFacts(now));
        }
      },
      deep: true,
    },
    factsKnown(known) {
      if (known) {
        writeKept(FACTS_KEPT, keptFacts(this.liveFacts));
      }
    },

  },

  created() {
    setHomeStore(this.$store);
  },

  mounted() {
    this.stopLayout = watchLayout();
    readMe().catch(() => undefined);
    this.factsTimer = setTimeout(() => {
      this.factsWaited = true;
    }, FACTS_WAIT_MS);
    if (this.drawable) {
      this.focusHash();
    }
  },

  beforeUnmount() {
    clearTimeout(this.factsTimer);
    this.releaseSources?.();
    this.stopLayout?.();
    this.stopHold?.();
  },

  methods: {
    isOpen(widget) {
      return this.opened[widget.id] ?? (!widget.collapsed || this.openForFirstReview(widget));
    },

    /** "PRs assigned to me" is drawn open until the person's first review is posted (onboarding P4, R25). */
    openForFirstReview(widget) {
      const record = firstStepsRecordNow();

      return !!record && !record.review && widget.type === 'pr-list' && widget.config?.source === 'review';
    },

    setOpen(widget, open) {
      this.opened = { ...this.opened, [widget.id]: open };
    },

    frame(id) {
      const found = this.$refs[`frame-${ id }`];

      return Array.isArray(found) ? found[0] : found;
    },

    refresh(id) {
      if (typeof id === 'string' && id.startsWith('edit-')) {
        const idx = Number(id.slice('edit-'.length)) || 0;

        this.promptAgent(this.editSamplePrompts[idx] || this.editSamplePrompts[0]);

        return;
      }
      refreshHome(id === 'github', true);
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

    // ── Customize: one card at the end of the column ──

    customizePick(id) {
      const n = id === 'face' ? 0 : Number(String(id).replace('prompt-', ''));

      this.promptAgent(this.customizePrompts[n] || this.customizePrompts[0]);
    },

    /**
     * A new conversation in the drawer with the prompt in its box, unsent: the agent's own guide carries the layout's
     * reference and how to read the layout drawn now (seed/agent/session-claude.md, "Changing My Work"). The agent
     * is the one thing this needs, so the setup gate asks for it first.
     */
    async promptAgent(prompt) {
      this.cardError = '';
      if (!await requireSetup(['agent'], 'An agent changes My Work\'s layout for you.')) {
        return;
      }
      try {
        await startAgentConversationWith(prompt, 'my-work-layout');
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
        <UiButton
          variant="link"
          left-icon="icon-info"
          data-testid="my-work-trust-open"
          @click="trustOpen = true"
        >
          How it works
        </UiButton>
        <UiSplitButton
          variant="secondary"
          :options="refreshOptions"
          :disabled="home.queue.reading"
          label="Refresh"
          testid="my-work-refresh"
          @pick="refresh"
        >
          {{ home.queue.reading ? 'Reading…' : 'Refresh' }}
        </UiSplitButton>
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
        v-if="unreadLine"
        size="sm"
        tone="muted"
        data-testid="my-work-layout-unread"
      >
        {{ unreadLine }}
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

      <!--
        Nothing drawn that is about to be replaced (the person, 2026-12-06): until the layout and what decides its
        widgets are known - kept from this browser's last visit, or read - a neutral loader holds the page, never the
        built-in default, which is drawn only when the cluster says there is no layout of its own.
      -->
      <UiLoading
        v-if="!drawable"
        inline
        min-height="60vh"
        label="Reading My Work…"
        data-testid="my-work-layout-reading"
      />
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

      <!--
        Customize (onboarding P4, R14): what can change, how, and that the layout is the person's own. Only for someone
        with an agent of their own (design B3): it is the agent that changes it.
      -->
      <Card
        v-if="drawable && widgets.length && agentOwn === true"
        data-testid="my-work-customize-card"
      >
        <Row
          gap="4"
          align="center"
          justify="between"
          wrap
        >
          <Stack
            gap="1"
            fill
          >
            <UiHeading :level="3">
              {{ customize.heading }}
            </UiHeading>
            <UiText
              as="p"
              size="md"
              tone="secondary"
            >
              {{ customize.text }}
            </UiText>
          </Stack>
          <UiSplitButton
            variant="secondary"
            :options="[{ id: 'face', label: customize.face }]"
            :menu="customizeCaret"
            value="face"
            :label="customize.face"
            :block="narrow"
            menu-max="360px"
            more-label="More ways to customize My Work"
            testid="my-work-customize"
            @pick="customizePick"
          >
            {{ customize.face }}
          </UiSplitButton>
        </Row>
      </Card>
    </Stack>


    <!-- No toast (the notifications rules, 2026-11-27): a row says what its press did, on its own button. -->
    <UiDialog
      v-if="home.asking"
      :title="home.asking.title"
      :message="home.asking.message"
      :confirm-label="home.asking.confirmLabel"
      @confirm="home.asking.answer(true)"
      @cancel="home.asking.answer(false)"
    />
    <TrustSheet
      v-if="trustOpen"
      back-label="Back to My Work"
      @close="trustOpen = false"
    />
  </Page>
</template>
