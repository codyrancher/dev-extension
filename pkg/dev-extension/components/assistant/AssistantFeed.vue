<script>
/**
 * The Assistant's feed (spec step 2a): what dev-api says to the person - a review asked of them, an automation's run,
 * an agent stopped on a question - as cards in sections (assistant-feed.mjs): Needs you, Today, Earlier. Each card says
 * what it is about, why it is here and when, and has its own button and a dismiss; one done elsewhere says so. It only
 * shows: the dock (AgentPanel) does what a button says.
 */
import {
  Row, Spacer, Stack, UiButton, UiItemCard, UiText,
} from '../../ui';
import { actionsOf, agoOf } from '../../assistant-feed.mjs';

const TONES = {
  asking: 'asking', needs: 'attention', fyi: 'muted', idea: 'muted',
};

export default {
  name: 'AssistantFeed',

  components: {
    Row, Spacer, Stack, UiButton, UiItemCard, UiText,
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
  },

  emits: ['act', 'dismiss'],

  methods: {
    actionsOf,
    agoOf,
    toneOf(m) {
      return m.resolvedAt ? 'done' : (TONES[m.level] || 'muted');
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
