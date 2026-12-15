<script>
/**
 * The Assistant's feed (spec step 2a): what dev-api says to the person - a review asked of them, an automation's run,
 * an agent stopped on a question, the picks of their own ask - in sections (assistant-feed.mjs): Needs you and Picks
 * for you as cards, Today and Earlier as one row each, Earlier folded.
 *
 * Design round 1 (2026-12-02): each reads by the words the person knows it by (the pull request's or the issue's
 * title, the agent's question) with who, where it stands, its reference and when in one muted line (faceOf); one button
 * a message - the Workbench card's own where the Workbench has that card - and a quiet Dismiss. It only shows: the dock
 * (AgentPanel) does what a button says.
 */
import {
  Divider, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiHeading, UiIconButton, UiItemCard, UiLink, UiList, UiListRow, UiMenu, UiText,
} from '../../ui';
import {
  actionsOf, agoOf, faceOf, rowStateOf, shortRef, pressedSay, resolvedSay, alongsideSay, feedModeMenu,
} from '../../assistant-feed.mjs';
import AssistantCardActions from './AssistantCardActions.vue';

const TONES = {
  asking: 'asking', needs: 'attention', fyi: 'muted', idea: 'accent',
};

/** The feed's sections, first to last: one that comes back while the order is held goes in its place. */
const SECTION_ORDER = ['now', 'suggested', 'today', 'earlier'];

export default {
  name: 'AssistantFeed',

  components: {
    AssistantCardActions, Divider, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiHeading, UiIconButton, UiItemCard, UiLink, UiList, UiListRow, UiMenu, UiText,
  },

  props: {
    /** The feed's sections (assistant-feed.mjs feedOf). */
    sections: {
      type:    Array,
      default: () => [],
    },
    /** Now, for "3 min ago". */
    now: {
      type:    Number,
      default: () => Date.now(),
    },
    /** A Workbench card by its reference (assistant.ts WorkbenchCard), on every page; null for one the board does not have. */
    pickButton: {
      type:    Function,
      default: () => null,
    },
    /** What was unseen when the feed came in front (`<key>|<fp>`): still New while it is. */
    fresh: {
      type:    Object,
      default: () => ({}),
    },
    /** The Automations page's address, for an automation's name in a run's line. */
    automationsHref: {
      type:    String,
      default: '',
    },
    /** How many messages wait for the board's answer before they are placed (assistant-feed.mjs feedOf `waiting`). */
    waiting: {
      type:    Number,
      default: 0,
    },
    /** A refused save of a source's mode (assistant.ts modeErrors): `{ say, row }` by source, said on the row it was chosen on. */
    modeErrors: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['act', 'dismiss', 'pick', 'open-workspace', 'ask-about', 'followup', 'mode'],

  data() {
    return {
      /** The pick or card button asking first (`<message key>|<ref>`). */
      confirming:  '',
      /** What was pressed on a pick, by `<message key>|<ref>`: its button's words, said in its place. */
      pressed:     {},
      /** Earlier, opened or folded by the person; until then open while it holds something new (round 3: news folded away was marked seen unread). */
      earlierOpen: null,
      /** Where the pointer and the focus are: in the feed, its order is held (`held`, the board's frozen order). */
      pointerIn: false, focusIn: false,
      /** The sections as they were when the pointer or the focus came in: `{ id, title, compact, keys }` each, or null. */
      held: null,
    };
  },

  computed: {
    /**
     * The sections as drawn: as they come, or, while the pointer or the focus is in the feed, each message where it was
     * then (review round 1, 9: Needs you moved under the pointer). One that arrived since joins its own section after
     * those; one gone is gone. Let go, everything takes its place.
     */
    drawn() {
      if (!this.held) {
        return this.sections;
      }
      const now = new Map(this.sections.flatMap((s) => s.items.map((m) => [m.key, m])));
      const placed = new Set();
      const out = this.held.map(({ keys, ...section }) => {
        const items = keys.map((key) => now.get(key)).filter(Boolean);

        items.forEach((m) => placed.add(m.key));

        return { ...section, items };
      });

      for (const section of this.sections) {
        const fresh = section.items.filter((m) => !placed.has(m.key));
        const at = out.find((s) => s.id === section.id);

        if (fresh.length && at) {
          at.items = [...at.items, ...fresh];
        } else if (fresh.length) {
          out.push({ ...section, items: fresh });
        }
      }

      return out.filter((s) => s.items.length).sort((a, b) => SECTION_ORDER.indexOf(a.id) - SECTION_ORDER.indexOf(b.id));
    },

    holding() {
      return this.pointerIn || this.focusIn;
    },

    /** How many in Earlier are new. */
    earlierNew() {
      const earlier = this.drawn.find((s) => s.id === 'earlier');

      return earlier ? earlier.items.filter((m) => this.isNew(m)).length : 0;
    },
  },

  watch: {
    holding(on) {
      this.held = on ? this.sections.map(({ items, ...section }) => ({ ...section, keys: items.map((m) => m.key) })) : null;
    },

    /** Something new in an Earlier the person folded: it opens again, rather than marking it seen unshown. */
    earlierNew(now, before) {
      if (now > before) {
        this.earlierOpen = null;
      }
    },
  },

  methods: {
    actionsOf,
    faceOf,
    rowStateOf,
    shortRef,
    pressedSay,
    resolvedSay,
    alongsideSay,
    feedModeMenu,
    /** A mode chosen on a row's menu (quiet-runs spec v2, 3): for the row's source, which the dock saves. */
    chooseMode(m, id) {
      if (String(id).startsWith('mode:') && m.feed?.key) {
        this.$emit('mode', { key: m.feed.key, mode: String(id).slice(5), row: m.key });
      }
    },
    /** "Couldn't save this: ...", on the row whose menu the refused mode was chosen from. */
    modeErrorOf(m) {
      const error = m.feed?.key && this.modeErrors[m.feed.key];

      return error && error.row === m.key ? error.say : '';
    },
    /**
     * New marks a difference (round 2: New on every card was noise): on a card only while its section also holds what
     * was seen; else the section's count says it ("3 new").
     */
    mixedIn(section) {
      return section.items.some((m) => this.isNew(m)) && section.items.some((m) => !this.isNew(m));
    },
    /** Earlier open: as the person left it, else while it holds something new. */
    earlierShown(section) {
      return this.earlierOpen ?? section.items.some((m) => this.isNew(m));
    },
    /** "3", "3 new", or "3 · 1 new". */
    countOf(section) {
      const n = section.items.length;
      const fresh = section.items.filter((m) => this.isNew(m)).length;

      if (!fresh) {
        return `${ n }`;
      }

      return fresh === n ? `${ n } new` : `${ n } · ${ fresh } new`;
    },
    /** New to the person: unseen, or unseen when the feed came in front; never once it is done. A folded row, any in it. */
    isNew(m) {
      if (m.group) {
        return !m.resolvedAt && m.group.items.some((item) => this.isNew(item));
      }

      return !m.resolvedAt && (m.unseen || !!this.fresh[`${ m.key }|${ m.fp }`]);
    },
    toneOf(m) {
      return m.resolvedAt ? 'done' : (TONES[m.level] || 'muted');
    },
    ago(m) {
      return agoOf(m.updatedAt || m.at, this.now);
    },
    /** The Workbench card by its reference, when it has a face to press or one being counted; null otherwise. */
    cardOf(ref) {
      const card = ref ? this.pickButton(ref) : null;

      return card?.label || card?.counting ? card : null;
    },
    /** A message's one button: the Workbench card's own, for a message whose card the Workbench has. */
    buttonOf(m) {
      const a = actionsOf(m)[0];
      const card = this.cardOf(a?.ref);

      return a && card ? {
        ...a, id: 'card', label: card.label, external: false, starts: card.starts,
      } : a || null;
    },
    /** The card a message's button is, or null for a button of its own (Answer, Watch, Open on GitHub). */
    cardFor(m) {
      return this.buttonOf(m)?.id === 'card' ? this.cardOf(this.buttonOf(m).ref) : null;
    },
    /** A message's button pressed: the card's (asking first for a start, in its place), else what the action says. */
    act(m) {
      const a = this.buttonOf(m);

      if (a?.id === 'card') {
        this.press(m, { ref: a.ref, url: m.url, title: faceOf(m).title });
      } else if (a) {
        this.$emit('act', { message: m, action: a });
      }
    },
    /**
     * A card's face pressed, on a message, a pick or a held row: a start asks first, in its place, every time and
     * everywhere (review round 1, 3); nothing while its start is under way; anything else goes at once.
     */
    press(m, p) {
      const button = this.cardOf(p.ref);
      const key = `${ m.key }|${ p.ref }`;

      if (button?.busy) {
        return;
      }
      if (button?.starts && this.confirming !== key) {
        this.confirming = key;

        return;
      }
      this.confirming = '';
      if (button && m.kind === 'suggestion') {
        this.pressed = { ...this.pressed, [key]: button.label };
      }
      this.$emit('pick', { message: m, pick: p });
    },
    /** What a card's start asks first, while it asks; '' otherwise. Beside an automation already on the same item, that too (round 3). */
    confirmFor(m, ref) {
      return this.confirming === `${ m.key }|${ ref }` ? this.confirmOf(ref, m) : '';
    },
    confirmOf(ref, m = null) {
      const button = this.cardOf(ref);
      const busy = (m?.alongside || []).find((a) => alongsideSay(a).running);

      return button ? `${ button.label } on ${ shortRef(ref) }? It ${ button.does }.${ busy ? ` ${ alongsideSay(busy).words } already.` : '' }` : '';
    },
    /** A held message's row: its state glyph says how its card stands, where the message's own says nothing. */
    rowState(m) {
      return rowStateOf(m) || (m.held === 'moving' ? 'running' : m.held ? 'idle' : '');
    },
    /** Why a held message is not in Needs you: its card's section, in the board's words ("In progress"). */
    heldSay(m) {
      return m.held ? this.cardOf(m.subject?.ref)?.sectionTitle || this.pickButton(m.subject?.ref)?.sectionTitle || '' : '';
    },
    /** The pointer or the focus leaving the feed: held until both are out. */
    focusOut(event) {
      this.focusIn = !!(event.relatedTarget && this.$el?.contains?.(event.relatedTarget));
    },
  },
};
</script>

<template>
  <Stack
    gap="5"
    data-testid="assistant-feed"
    @pointerenter="pointerIn = true"
    @pointerleave="pointerIn = false"
    @focusin="focusIn = true"
    @focusout="focusOut"
  >
    <!--
      The board's answer on its way: the messages about its cards wait for it rather than move (review round 1, 9). No
      count: it is every message about a card, Today's and Earlier's too, not what may need the person.
    -->
    <UiText
      v-if="waiting"
      size="sm"
      tone="muted"
      role="status"
      data-testid="assistant-feed-waiting"
    >
      Reading your Workbench…
    </UiText>
    <Stack
      v-for="section in drawn"
      :key="section.id"
      gap="2"
      :data-testid="`assistant-feed-${ section.id }`"
    >
      <Row
        gap="2"
        align="baseline"
      >
        <UiHeading :level="3">
          {{ section.title }}
        </UiHeading>
        <UiText
          size="sm"
          tone="muted"
          tabular
          :data-testid="`assistant-count-${ section.id }`"
        >
          {{ countOf(section) }}
        </UiText>
        <template v-if="section.id === 'earlier'">
          <Spacer />
          <UiButton
            variant="link"
            size="small"
            muted
            :aria-expanded="earlierShown(section) ? 'true' : 'false'"
            data-testid="assistant-earlier-toggle"
            @click="earlierOpen = !earlierShown(section)"
          >
            {{ earlierShown(section) ? 'Hide' : 'Show' }}
          </UiButton>
        </template>
      </Row>

      <!--
        Today and Earlier: one row each, its state glyph and Dismiss at the end. A row about a Workbench card has the
        card's buttons under it, asking first for a start as everywhere; a held one says where its card is (review
        round 1, 8).
      -->
      <UiList
        v-if="section.compact && (section.id !== 'earlier' || earlierShown(section))"
        boxed
        :label="section.title"
      >
        <UiListRow
          v-for="m in section.items"
          :key="m.key"
          :state="rowState(m)"
          :marker="isNew(m)"
          :data-testid="`assistant-message-${ m.group ? 'group' : m.kind }`"
          :data-held="m.held || undefined"
        >
          <template #title>
            <UiText
              size="sm"
              weight="medium"
            >
              <UiText
                v-if="isNew(m)"
                as="span"
                sr-only
              >
                New:
              </UiText>
              {{ faceOf(m).title }}
            </UiText>
          </template>
          <template #meta>
            <UiText
              size="xs"
              tone="muted"
            >
              <template v-if="heldSay(m)">
                <UiText
                  as="span"
                  weight="semibold"
                  data-testid="assistant-message-held"
                >{{ heldSay(m) }}</UiText> ·
              </template>
              <template v-if="faceOf(m).automation">
                Your
                <UiLink
                  :href="automationsHref || undefined"
                  data-testid="assistant-message-automations"
                  @click.prevent="$emit('act', { message: m, action: { id: 'automations' } })"
                >{{ faceOf(m).automation }}</UiLink>
                automation ·
              </template>
              {{ faceOf(m).lead }}
              <template v-if="faceOf(m).ref && faceOf(m).url">
                · <UiLink
                  :href="faceOf(m).url"
                  external
                  tone="muted"
                >{{ shortRef(faceOf(m).ref) }}</UiLink>
              </template>
              · {{ ago(m) }}
              <template v-if="m.resolvedAt">
                · {{ resolvedSay(m) }}
              </template>
              <template v-else-if="faceOf(m).note && !cardFor(m)">
                · {{ faceOf(m).note }}
              </template>
            </UiText>
          </template>
          <template
            v-if="(buttonOf(m) && !cardFor(m)) || !m.live || m.feed"
            #actions
          >
            <UiButton
              v-if="buttonOf(m) && !cardFor(m)"
              variant="secondary"
              size="small"
              :right-icon="buttonOf(m).external ? 'external-link' : ''"
              :data-testid="`assistant-message-${ buttonOf(m).id }`"
              @click="act(m)"
            >
              {{ buttonOf(m).label }}
            </UiButton>
            <UiButton
              v-if="!m.live"
              variant="link"
              size="small"
              muted
              :aria-label="`Dismiss “${ faceOf(m).title }”`"
              data-testid="assistant-message-dismiss"
              @click="$emit('dismiss', m)"
            >
              Dismiss
            </UiButton>
            <!-- How its source shows in the feed: every row, one a day, or only what needs the person. -->
            <UiMenu
              v-if="m.feed"
              :items="feedModeMenu(m.feed)"
              :value="`mode:${ m.feed.mode }`"
              data-testid="assistant-message-mode"
              @select="(id) => chooseMode(m, id)"
            >
              <template #toggle="{ open, toggle }">
                <UiIconButton
                  icon="icon-actions"
                  size="sm"
                  tone="default"
                  :aria-label="`How ${ m.feed.name } shows in your feed`"
                  :aria-expanded="open ? 'true' : 'false'"
                  aria-haspopup="menu"
                  data-testid="assistant-message-mode-toggle"
                  @click="toggle"
                />
              </template>
            </UiMenu>
          </template>
          <template
            v-if="cardFor(m) || (m.alongside || []).length || modeErrorOf(m)"
            #detail
          >
            <Stack gap="2">
              <UiText
                v-if="modeErrorOf(m)"
                size="sm"
                tone="error"
                role="alert"
                data-testid="assistant-message-mode-error"
              >
                {{ modeErrorOf(m) }}
              </UiText>
              <!-- An automation already on it: said here, as on a Needs-you card. -->
              <Row
                v-for="a in m.alongside || []"
                :key="a.key"
                gap="2"
                align="center"
                wrap
                data-testid="assistant-message-alongside"
              >
                <UiText
                  size="sm"
                  tone="secondary"
                >
                  {{ alongsideSay(a).words }}<template v-if="a.conversation || a.count">
                    ·
                  </template>
                </UiText>
                <UiButton
                  v-if="a.conversation"
                  variant="link"
                  size="small"
                  flush
                  @click="$emit('act', { message: { conversation: a.conversation, workspace: a.workspace }, action: { id: 'open-conversation' } })"
                >
                  {{ alongsideSay(a).action }}
                </UiButton>
                <UiButton
                  v-if="a.count"
                  variant="link"
                  size="small"
                  flush
                  data-testid="assistant-message-alongside-runs"
                  @click="$emit('act', { message: {}, action: { id: 'open-runs', automation: a.automation } })"
                >
                  {{ alongsideSay(a).action }}
                </UiButton>
              </Row>
              <AssistantCardActions
                v-if="cardFor(m)"
                :card="cardFor(m)"
                :confirm="confirmFor(m, buttonOf(m).ref)"
                :title="faceOf(m).title"
                @press="act(m)"
                @confirm="act(m)"
                @cancel="confirming = ''"
                @open-workspace="$emit('open-workspace', { message: m, pick: { ref: buttonOf(m).ref } })"
              />
            </Stack>
          </template>
        </UiListRow>
      </UiList>

      <!-- Needs you and the picks: the Workbench's own card (decision layout, stacked for the dock, its tone's edge). -->
      <template v-else-if="!section.compact">
        <UiItemCard
          v-for="m in section.items"
          :key="m.key"
          as="div"
          layout="decision"
          stacked
          edge
          :tone="toneOf(m)"
          :data-testid="`assistant-message-${ m.kind }`"
        >
          <template #title>
            <UiText
              size="sm"
              weight="semibold"
            >
              {{ faceOf(m).title }}
            </UiText>
          </template>
          <template #meta>
            <!-- Not wrapped: a long line wraps its own words, and Dismiss stays at the end of its first line (review round 1, 17). -->
            <Row
              gap="2"
              align="baseline"
              fill
            >
              <UiBadge
                v-if="mixedIn(section) && isNew(m)"
                tone="accent"
                size="xs"
                data-testid="assistant-message-new"
              >
                New
              </UiBadge>
              <UiText
                size="xs"
                tone="muted"
              >
                <template v-if="faceOf(m).automation">
                  Your
                  <UiLink
                    :href="automationsHref || undefined"
                    data-testid="assistant-message-automations"
                    @click.prevent="$emit('act', { message: m, action: { id: 'automations' } })"
                  >{{ faceOf(m).automation }}</UiLink>
                  automation ·
                </template>
                {{ m.kind === 'suggestion' ? m.why : faceOf(m).lead }}
                <template v-if="faceOf(m).ref && faceOf(m).url">
                  · <UiLink
                    :href="faceOf(m).url"
                    external
                    tone="muted"
                  >{{ shortRef(faceOf(m).ref) }}</UiLink>
                </template>
                · {{ ago(m) }}
              </UiText>
              <!-- Dismiss ends the line on every card, never a line of its own under the buttons. -->
              <template v-if="!m.live">
                <Spacer />
                <UiButton
                  variant="link"
                  size="small"
                  flush
                  muted
                  :aria-label="`Dismiss “${ faceOf(m).title }”`"
                  data-testid="assistant-message-dismiss"
                  @click="$emit('dismiss', m)"
                >
                  Dismiss
                </UiButton>
              </template>
            </Row>
          </template>

          <template
            v-if="(faceOf(m).note && !cardFor(m)) || (m.alongside || []).length"
            #excerpt
          >
            <Stack gap="1">
              <UiText
                v-if="faceOf(m).note && !cardFor(m)"
                size="sm"
                tone="secondary"
              >
                {{ faceOf(m).note }}
              </UiText>
              <!-- An automation already on it: said here, not as a row of its own under the same title. -->
              <Row
                v-for="a in m.alongside || []"
                :key="a.key"
                gap="2"
                align="center"
                wrap
                data-testid="assistant-message-alongside"
              >
                <UiText
                  size="sm"
                  tone="secondary"
                >
                  {{ alongsideSay(a).words }}<template v-if="a.conversation || a.count">
                    ·
                  </template>
                </UiText>
                <UiButton
                  v-if="a.conversation"
                  variant="link"
                  size="small"
                  flush
                  @click="$emit('act', { message: { conversation: a.conversation, workspace: a.workspace }, action: { id: 'open-conversation' } })"
                >
                  {{ alongsideSay(a).action }}
                </UiButton>
                <UiButton
                  v-if="a.count"
                  variant="link"
                  size="small"
                  flush
                  data-testid="assistant-message-alongside-runs"
                  @click="$emit('act', { message: {}, action: { id: 'open-runs', automation: a.automation } })"
                >
                  {{ alongsideSay(a).action }}
                </UiButton>
              </Row>
            </Stack>
          </template>

          <!-- An ask's picks (step 2b): the title first with its effort, the reference and why under it, the card's own button. -->
          <template
            v-if="m.kind === 'suggestion' && (m.picks || []).length"
            #detail
          >
            <Stack gap="3">
              <template
                v-for="(p, i) in m.picks"
                :key="p.ref"
              >
                <Divider v-if="i" />
                <Stack
                  gap="1"
                  :data-testid="`assistant-pick-${ i + 1 }`"
                >
                  <Row
                    gap="2"
                    align="start"
                  >
                    <UiText
                      size="sm"
                      weight="semibold"
                    >
                      {{ i + 1 }}. {{ p.title }}
                    </UiText>
                    <Spacer />
                    <UiBadge
                      v-if="p.effort"
                      size="xs"
                      data-testid="assistant-pick-effort"
                    >
                      {{ p.effort }}
                    </UiBadge>
                  </Row>
                  <UiText
                    size="sm"
                    tone="secondary"
                  >
                    <UiLink
                      :href="p.url"
                      external
                    >{{ shortRef(p.ref) }}</UiLink>
                    <template v-if="p.why">
                      · {{ p.why }}
                    </template>
                  </UiText>
                  <UiText
                    v-if="p.next && !cardOf(p.ref)"
                    size="xs"
                    tone="muted"
                  >
                    Next on its Workbench card: {{ p.next }}
                  </UiText>
                  <!-- Pressed: said in its place; the card is where it goes on. -->
                  <UiText
                    v-if="pressed[`${ m.key }|${ p.ref }`]"
                    size="sm"
                    tone="done"
                    role="status"
                    data-testid="assistant-pick-pressed"
                  >
                    {{ pressedSay(pressed[`${ m.key }|${ p.ref }`]) }}
                  </UiText>
                  <AssistantCardActions
                    v-else-if="cardOf(p.ref)"
                    :card="cardOf(p.ref)"
                    :confirm="confirmFor(m, p.ref)"
                    :title="p.title"
                    :primary="i === 0"
                    testid="assistant-pick"
                    face-id="press"
                    @press="press(m, p)"
                    @confirm="press(m, p)"
                    @cancel="confirming = ''"
                    @open-workspace="$emit('open-workspace', { message: m, pick: p })"
                  >
                    <UiButton
                      variant="link"
                      size="small"
                      flush
                      data-testid="assistant-pick-ask"
                      @click="$emit('ask-about', { message: m, pick: p })"
                    >
                      Ask about this
                    </UiButton>
                  </AssistantCardActions>
                  <Row
                    v-else
                    gap="3"
                    align="center"
                    wrap
                  >
                    <UiButton
                      :variant="i === 0 ? 'primary' : 'secondary'"
                      size="small"
                      right-icon="external-link"
                      data-testid="assistant-pick-press"
                      @click="$emit('pick', { message: m, pick: p })"
                    >
                      Open on GitHub
                    </UiButton>
                    <UiButton
                      variant="link"
                      size="small"
                      flush
                      data-testid="assistant-pick-ask"
                      @click="$emit('ask-about', { message: m, pick: p })"
                    >
                      Ask about this
                    </UiButton>
                  </Row>
                </Stack>
              </template>
              <!-- The agent's follow-ups: a press asks it, in the same conversation. -->
              <Stack
                v-if="(m.followups || []).length"
                gap="2"
              >
                <Divider />
                <UiText
                  size="xs"
                  weight="semibold"
                  tone="muted"
                >
                  Ask next
                </UiText>
                <Row
                  gap="2"
                  wrap
                  data-testid="assistant-followups"
                >
                  <UiChip
                    v-for="f in m.followups"
                    :key="f"
                    size="sm"
                    @click="$emit('followup', { message: m, text: f })"
                  >
                    {{ f }}
                  </UiChip>
                </Row>
              </Stack>
            </Stack>
          </template>

          <template
            v-if="buttonOf(m)"
            #footer
          >
            <!-- The Workbench card's buttons, asking first for a start, as a pick's do. -->
            <AssistantCardActions
              v-if="cardFor(m)"
              :card="cardFor(m)"
              :confirm="confirmFor(m, buttonOf(m).ref)"
              :title="faceOf(m).title"
              :primary="!!buttonOf(m).primary"
              @press="act(m)"
              @confirm="act(m)"
              @cancel="confirming = ''"
              @open-workspace="$emit('open-workspace', { message: m, pick: { ref: buttonOf(m).ref } })"
            />
            <Row
              v-else
              gap="3"
              align="center"
              wrap
            >
              <UiButton
                :variant="buttonOf(m).primary ? 'primary' : 'secondary'"
                size="small"
                :right-icon="buttonOf(m).external ? 'external-link' : ''"
                :data-testid="`assistant-message-${ buttonOf(m).id }`"
                @click="act(m)"
              >
                {{ buttonOf(m).label }}
              </UiButton>
            </Row>
          </template>
        </UiItemCard>
      </template>
    </Stack>
  </Stack>
</template>
