<script>
/**
 * The Assistant's feed (spec step 2a): what dev-api says to the person - a review asked of them, an automation's run,
 * an agent stopped on a question - as cards in sections (assistant-feed.mjs): Needs you, Today, Earlier. Each card says
 * what it is about, why it is here and when, and has its own button and a dismiss; one done elsewhere says so. It only
 * shows: the dock (AgentPanel) does what a button says.
 */
import {
  Box, Row, Spacer, Stack, UiButton, UiChip, UiItemCard, UiLink, UiText,
} from '../../ui';
import { actionsOf, agoOf } from '../../assistant-feed.mjs';

const TONES = {
  asking: 'asking', needs: 'attention', fyi: 'muted', idea: 'muted',
};

export default {
  name: 'AssistantFeed',

  components: {
    Box, Row, Spacer, Stack, UiButton, UiChip, UiItemCard, UiLink, UiText,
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
    /** A pick's own button (the Workbench card's, step 2b): `{ label, starts, does }`, or null when My Work is not drawn. */
    pickButton: {
      type:    Function,
      default: () => null,
    },
  },

  emits: ['act', 'dismiss', 'pick', 'ask-about', 'followup'],

  data() {
    return { confirming: '' };
  },

  methods: {
    actionsOf,
    agoOf,
    toneOf(m) {
      return m.resolvedAt ? 'done' : (TONES[m.level] || 'muted');
    },
    /** A pick pressed: a start asks first, on the pick itself; anything else goes at once. */
    press(m, p) {
      const button = this.pickButton(p.ref);

      if (button?.starts && this.confirming !== `${ m.key }|${ p.ref }`) {
        this.confirming = `${ m.key }|${ p.ref }`;

        return;
      }
      this.confirming = '';
      this.$emit('pick', { message: m, pick: p });
    },
    /** Why it is here, and when: "Nancy asked you by name · 3 min ago". */
    metaOf(m) {
      return [m.why, agoOf(m.updatedAt || m.at, this.now)].filter(Boolean).join(' · ');
    },
  },
};
</script>

<template>
  <Stack
    gap="4"
    data-testid="assistant-feed"
  >
    <Stack
      v-for="section in sections"
      :key="section.id"
      gap="2"
      :data-testid="`assistant-feed-${ section.id }`"
    >
      <UiText
        size="xs"
        weight="semibold"
        tone="muted"
      >
        {{ section.title }} · {{ section.items.length }}
      </UiText>
      <!-- The Workbench's own card (its decision layout, stacked for the dock's width, the tone's edge down its side). -->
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
            :weight="m.unseen && !m.resolvedAt ? 'bold' : 'semibold'"
          >
            {{ m.title }}
          </UiText>
        </template>
        <template #meta>
          <UiText
            size="xs"
            tone="muted"
          >
            {{ metaOf(m) }}
          </UiText>
        </template>
        <!-- An ask's picks (step 2b): each the Workbench card's own button, Ask about this, and its link. -->
        <template
          v-if="m.kind === 'suggestion' && (m.picks || []).length"
          #detail
        >
          <Stack gap="2">
            <Box
              v-for="(p, i) in m.picks"
              :key="p.ref"
              pad="2"
              bordered
              radius="ctl"
              :data-testid="`assistant-pick-${ i + 1 }`"
            >
              <Stack gap="1">
                <Row
                  gap="1"
                  wrap
                >
                  <UiText
                    size="sm"
                    weight="semibold"
                  >
                    {{ i + 1 }}.
                  </UiText>
                  <UiLink
                    :href="p.url"
                    external
                  >
                    {{ p.ref }}
                  </UiLink>
                </Row>
                <UiText
                  size="sm"
                  weight="semibold"
                >
                  {{ p.title }}
                </UiText>
                <UiText
                  v-if="p.why"
                  size="sm"
                >
                  {{ p.why }}
                </UiText>
                <UiText
                  size="xs"
                  tone="muted"
                >
                  {{ [p.effort && `Effort: ${ p.effort }`, p.next && !pickButton(p.ref) && `Next on its card: ${ p.next }`].filter(Boolean).join(' · ') }}
                </UiText>
                <!-- A start says what it does first, here on the pick (nothing else asks first in the dock). -->
                <Row
                  v-if="confirming === `${ m.key }|${ p.ref }`"
                  gap="2"
                  wrap
                  role="group"
                  :aria-label="`${ pickButton(p.ref) && pickButton(p.ref).label } on ${ p.ref }?`"
                >
                  <UiText size="xs">
                    {{ pickButton(p.ref) && pickButton(p.ref).label }} on {{ p.ref }}? It {{ pickButton(p.ref) && pickButton(p.ref).does }}.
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
                  gap="2"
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
                    variant="secondary"
                    size="small"
                    data-testid="assistant-pick-ask"
                    @click="$emit('ask-about', { message: m, pick: p })"
                  >
                    Ask about this
                  </UiButton>
                </Row>
              </Stack>
            </Box>
            <!-- The agent's follow-ups: a press asks it, in the same conversation. -->
            <Row
              v-if="(m.followups || []).length"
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
        </template>
        <template
          v-if="m.text || m.result || m.resolvedAt"
          #excerpt
        >
          <Stack gap="1">
            <UiText
              v-if="m.text"
              size="sm"
            >
              {{ m.text }}
            </UiText>
            <UiText
              v-if="m.result"
              size="sm"
              tone="secondary"
            >
              {{ m.result }}
            </UiText>
            <UiText
              v-if="m.resolvedAt"
              size="xs"
              tone="muted"
            >
              Done · {{ m.resolvedWhy || 'handled elsewhere' }}
            </UiText>
          </Stack>
        </template>
        <template
          v-if="actionsOf(m).length || !m.live"
          #footer
        >
          <Row
            gap="2"
            wrap
          >
            <UiButton
              v-for="a in actionsOf(m)"
              :key="a.id"
              :variant="a.primary ? 'primary' : 'secondary'"
              size="small"
              :right-icon="a.external ? 'external-link' : ''"
              :data-testid="`assistant-message-${ a.id }`"
              @click="$emit('act', { message: m, action: a })"
            >
              {{ a.label }}
            </UiButton>
            <Spacer />
            <!-- Put away until it says something new; an agent asking now is not put away, it is answered. -->
            <UiButton
              v-if="!m.live"
              variant="link"
              size="small"
              :aria-label="`Dismiss “${ m.title }”`"
              data-testid="assistant-message-dismiss"
              @click="$emit('dismiss', m)"
            >
              Dismiss
            </UiButton>
          </Row>
        </template>
      </UiItemCard>
    </Stack>
  </Stack>
</template>
