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
  Divider, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiHeading, UiItemCard, UiLink, UiList, UiListRow, UiText,
} from '../../ui';
import {
  actionsOf, agoOf, faceOf, rowStateOf, shortRef, pressedSay, resolvedSay, alongsideSay,
} from '../../assistant-feed.mjs';

const TONES = {
  asking: 'asking', needs: 'attention', fyi: 'muted', idea: 'accent',
};

export default {
  name: 'AssistantFeed',

  components: {
    Divider, Row, Spacer, Stack, UiBadge, UiButton, UiChip, UiHeading, UiItemCard, UiLink, UiList, UiListRow, UiText,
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
    /** A Workbench card's own button by its reference (step 2b): `{ label, starts, does }`, or null when My Work is not drawn. */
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
  },

  emits: ['act', 'dismiss', 'pick', 'ask-about', 'followup'],

  data() {
    return {
      /** The pick or card button asking first (`<message key>|<ref>`). */
      confirming:  '',
      /** What was pressed on a pick, by `<message key>|<ref>`: its button's words, said in its place. */
      pressed:     {},
      /** Earlier, opened or folded by the person; until then open while it holds something new (round 3: news folded away was marked seen unread). */
      earlierOpen: null,
    };
  },

  computed: {
    /** How many in Earlier are new. */
    earlierNew() {
      const earlier = this.sections.find((s) => s.id === 'earlier');

      return earlier ? earlier.items.filter((m) => this.isNew(m)).length : 0;
    },
  },

  watch: {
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
    /** New to the person: unseen, or unseen when the feed came in front; never once it is done. */
    isNew(m) {
      return !m.resolvedAt && (m.unseen || !!this.fresh[`${ m.key }|${ m.fp }`]);
    },
    toneOf(m) {
      return m.resolvedAt ? 'done' : (TONES[m.level] || 'muted');
    },
    ago(m) {
      return agoOf(m.updatedAt || m.at, this.now);
    },
    /** A message's one button: the Workbench card's own, for a review whose card the Workbench has. */
    buttonOf(m) {
      const a = actionsOf(m)[0];
      const card = a?.ref ? this.pickButton(a.ref) : null;

      return a && card ? {
        ...a, id: 'card', label: card.label, external: false, starts: card.starts,
      } : a || null;
    },
    /** A message's button pressed: the card's (asking first for a start, on the card), else what the action says. */
    act(m) {
      const a = this.buttonOf(m);

      if (a?.id === 'card') {
        this.press(m, { ref: a.ref, url: m.url, title: faceOf(m).title });
      } else if (a) {
        this.$emit('act', { message: m, action: a });
      }
    },
    /** A pick (or a card's button) pressed: a start asks first, in its place; anything else goes at once. */
    press(m, p) {
      const button = this.pickButton(p.ref);
      const key = `${ m.key }|${ p.ref }`;

      if (button?.starts && this.confirming !== key) {
        this.confirming = key;

        return;
      }
      this.confirming = '';
      if (button) {
        this.pressed = { ...this.pressed, [key]: button.label };
      }
      this.$emit('pick', { message: m, pick: p });
    },
    /** What a start asks first; beside an automation already on the same item, that too (round 3). */
    confirmOf(ref, m = null) {
      const button = this.pickButton(ref);
      const busy = (m?.alongside || []).find((a) => alongsideSay(a).running);

      return button ? `${ button.label } on ${ shortRef(ref) }? It ${ button.does }.${ busy ? ` ${ alongsideSay(busy).words } already.` : '' }` : '';
    },
  },
};
</script>

<template>
  <Stack
    gap="5"
    data-testid="assistant-feed"
  >
    <Stack
      v-for="section in sections"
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

      <!-- Today and Earlier: one row each, its state glyph, its one button and Dismiss at the end. -->
      <UiList
        v-if="section.compact && (section.id !== 'earlier' || earlierShown(section))"
        boxed
        :label="section.title"
      >
        <UiListRow
          v-for="m in section.items"
          :key="m.key"
          :state="rowStateOf(m)"
          :marker="isNew(m)"
          :data-testid="`assistant-message-${ m.kind }`"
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
              <template v-else-if="faceOf(m).note">
                · {{ faceOf(m).note }}
              </template>
            </UiText>
          </template>
          <template
            v-if="buttonOf(m) || !m.live"
            #actions
          >
            <UiButton
              v-if="buttonOf(m)"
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
            <Row
              gap="2"
              align="center"
              wrap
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
              <!-- Nothing to press but Dismiss (the picks): it ends the line rather than a row of its own. -->
              <template v-if="!buttonOf(m) && !m.live">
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
            v-if="faceOf(m).note || (m.alongside || []).length"
            #excerpt
          >
            <Stack gap="1">
              <UiText
                v-if="faceOf(m).note"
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
                  {{ alongsideSay(a).words }}<template v-if="a.conversation">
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
                    v-if="p.next && !pickButton(p.ref)"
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
                  <!-- A start says what it does first, here on the pick (nothing else asks first in the dock). -->
                  <Row
                    v-else-if="confirming === `${ m.key }|${ p.ref }`"
                    gap="2"
                    align="center"
                    wrap
                    role="group"
                    :aria-label="confirmOf(p.ref)"
                  >
                    <UiText size="sm">
                      {{ confirmOf(p.ref) }}
                    </UiText>
                    <UiButton
                      variant="primary"
                      size="small"
                      data-testid="assistant-pick-confirm"
                      @click="press(m, p)"
                    >
                      {{ pickButton(p.ref) && pickButton(p.ref).label }}
                    </UiButton>
                    <UiButton
                      variant="link"
                      size="small"
                      flush
                      @click="confirming = ''"
                    >
                      Not now
                    </UiButton>
                  </Row>
                  <Row
                    v-else
                    gap="3"
                    align="center"
                    wrap
                  >
                    <UiButton
                      :variant="i === 0 ? 'primary' : 'secondary'"
                      size="small"
                      :right-icon="pickButton(p.ref) ? '' : 'external-link'"
                      data-testid="assistant-pick-press"
                      @click="pickButton(p.ref) ? press(m, p) : $emit('pick', { message: m, pick: p })"
                    >
                      {{ pickButton(p.ref) ? pickButton(p.ref).label : 'Open on GitHub' }}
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
            <!-- The Workbench card's start asks first, here, as a pick's does. -->
            <Row
              v-if="buttonOf(m) && confirming === `${ m.key }|${ buttonOf(m).ref }`"
              gap="2"
              align="center"
              wrap
              role="group"
              :aria-label="confirmOf(buttonOf(m).ref, m)"
            >
              <UiText size="sm">
                {{ confirmOf(buttonOf(m).ref, m) }}
              </UiText>
              <UiButton
                variant="primary"
                size="small"
                data-testid="assistant-message-confirm"
                @click="act(m)"
              >
                {{ buttonOf(m).label }}
              </UiButton>
              <UiButton
                variant="link"
                size="small"
                flush
                @click="confirming = ''"
              >
                Not now
              </UiButton>
            </Row>
            <Row
              v-else
              gap="2"
              align="center"
              wrap
            >
              <UiButton
                v-if="buttonOf(m)"
                :variant="buttonOf(m).primary ? 'primary' : 'secondary'"
                size="small"
                :right-icon="buttonOf(m).external ? 'external-link' : ''"
                :data-testid="`assistant-message-${ buttonOf(m).id }`"
                @click="act(m)"
              >
                {{ buttonOf(m).label }}
              </UiButton>
              <Spacer />
              <!-- Put away until it says something new; an agent asking now is not put away, it is answered. -->
              <UiButton
                v-if="!m.live"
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
            </Row>
          </template>
        </UiItemCard>
      </template>
    </Stack>
  </Stack>
</template>
