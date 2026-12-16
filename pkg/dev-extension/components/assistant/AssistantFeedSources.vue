<script>
/**
 * The Feed list (quiet-runs spec v2, 3): from the dock's menu, every source that posted routine messages in the last week
 * and every one the person set - an automation, a conversation, a pull request or issue - with how it shows in the
 * Assistant's Today and Earlier, the same three choices as a row's menu, and Reset back to its default. It only shows:
 * the dock saves what is chosen (`mode`, with '' for Reset).
 */
import {
  Stack, UiButton, UiList, UiListRow, UiMenu, UiModal, UiText,
} from '../../ui';
import { feedModeMenu, FEED_MODE_SAY } from '../../assistant-feed.mjs';

const KIND_SAY = { automation: 'Automation', conversation: 'Conversation', ref: 'Pull request or issue' };

export default {
  name: 'AssistantFeedSources',

  components: {
    Stack, UiButton, UiList, UiListRow, UiMenu, UiModal, UiText,
  },

  props: {
    /** The sources (assistant-feed.mjs feedSources): `{ key, kind, name, mode, default, saved, week }` each. */
    sources: {
      type:    Array,
      default: () => [],
    },
    /** A refused save's words by source (assistant.ts modeErrors): `{ say }`, said on its row. */
    errors: {
      type:    Object,
      default: () => ({}),
    },
  },

  emits: ['mode', 'close'],

  methods: {
    feedModeMenu,
    /** "Automation · the default · 214 this week". */
    metaOf(s) {
      return [KIND_SAY[s.kind] || '', s.saved ? 'set by you' : 'the default', s.week ? `${ s.week } this week` : 'none this week'].filter(Boolean).join(' · ');
    },
    modeSay(mode) {
      return FEED_MODE_SAY[mode] || mode;
    },
    choose(s, id) {
      if (String(id).startsWith('mode:')) {
        this.$emit('mode', { key: s.key, mode: String(id).slice(5) });
      }
    },
  },
};
</script>

<template>
  <UiModal
    title="Feed"
    @close="$emit('close')"
  >
    <Stack
      gap="4"
      data-testid="assistant-feed-sources"
    >
      <UiText
        as="p"
        size="sm"
        tone="secondary"
      >
        How each source's routine messages show in the Assistant: every one, one row a day, or none. Failures, questions,
        review requests and anything in Needs you always show.
      </UiText>
      <UiList
        v-if="sources.length"
        boxed
        label="Sources"
      >
        <UiListRow
          v-for="s in sources"
          :key="s.key"
          data-testid="assistant-feed-source"
          :data-source="s.key"
        >
          <template #title>
            <UiText
              size="sm"
              weight="medium"
            >
              {{ s.name }}
            </UiText>
          </template>
          <template #meta>
            <UiText
              size="xs"
              tone="muted"
            >
              {{ metaOf(s) }}
            </UiText>
          </template>
          <template
            v-if="errors[s.key]"
            #detail
          >
            <UiText
              size="sm"
              tone="error"
              role="alert"
              data-testid="assistant-feed-source-error"
            >
              {{ errors[s.key].say }}
            </UiText>
          </template>
          <template #actions>
            <UiMenu
              :items="feedModeMenu(s)"
              :value="`mode:${ s.mode }`"
              @select="(id) => choose(s, id)"
            >
              <template #toggle="{ open, toggle }">
                <UiButton
                  variant="secondary"
                  size="small"
                  right-icon="chevron-down"
                  :aria-label="`${ s.name }: ${ modeSay(s.mode) }. Change how it shows`"
                  :aria-expanded="open ? 'true' : 'false'"
                  aria-haspopup="menu"
                  data-testid="assistant-feed-source-mode"
                  @click="toggle"
                >
                  {{ modeSay(s.mode) }}
                </UiButton>
              </template>
            </UiMenu>
            <UiButton
              v-if="s.saved"
              variant="link"
              size="small"
              muted
              :aria-label="`Reset ${ s.name } to its default`"
              data-testid="assistant-feed-source-reset"
              @click="$emit('mode', { key: s.key, mode: '' })"
            >
              Reset
            </UiButton>
          </template>
        </UiListRow>
      </UiList>
      <UiText
        v-else
        as="p"
        size="sm"
        tone="muted"
        data-testid="assistant-feed-sources-empty"
      >
        Nothing has posted routine messages in the last week.
      </UiText>
    </Stack>
    <template #footer>
      <UiButton
        variant="secondary"
        data-testid="assistant-feed-sources-close"
        @click="$emit('close')"
      >
        Close
      </UiButton>
    </template>
  </UiModal>
</template>
