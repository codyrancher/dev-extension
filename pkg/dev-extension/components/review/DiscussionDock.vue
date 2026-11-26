<script setup lang="ts">
/**
 * The conversations about a branch's change, docked beside (or under) the diff.
 *
 * Every discussion the workspace has about this code is listed at the top - found by its title,
 * which carries the file and the lines (branch-review.mjs), so the list is the same after a
 * reload or in another tab - and pressing one opens it below, reattached to the same
 * conversation, while the diff goes to the lines it is about. "New question" is a conversation
 * about the whole change.
 *
 * Closing a discussion (×) leaves its conversation running and puts it back in the list. While
 * one is open the list folds to a single row, so the conversation keeps the dock's height however
 * many there are.
 */
import { ref, watch } from 'vue';
import {
  Box, Row, Spacer, Stack, UiBadge, UiDisclosure, UiEmptyState, UiIcon, UiIconButton, UiNavItem, UiText,
} from '../../ui';
import PrButton from '../pr/PrButton.vue';
import CodeDiscussion from '../code/CodeDiscussion.vue';
import type { DiscussionItem, OpenDiscussion } from './types';

const props = defineProps<{
  workspace: string;
  items: DiscussionItem[];
  active: OpenDiscussion | null;
}>();

const emit = defineEmits<{
  (e: 'open', item: DiscussionItem): void;
  (e: 'ask-change'): void;
  (e: 'close-active'): void;
  (e: 'close-dock'): void;
  (e: 'session', id: string, title: string): void;
}>();

/** The folded list, opened: it folds again when another discussion is opened from it. */
const listOpen = ref(false);

watch(() => props.active?.key, () => {
  listOpen.value = false;
});
</script>

<template>
  <Box
    as="aside"
    aria-label="Discussions"
    fill
    pad="3"
    data-review-dock
  >
    <Stack
      gap="2"
      fill
    >
      <Box :shrink="false">
        <Row
          gap="2"
          align="center"
        >
          <UiText
            weight="semibold"
            nowrap
            role="heading"
            aria-level="2"
          >
            Discussions
          </UiText>
          <UiBadge
            v-if="items.length"
            size="xs"
            tone="muted"
          >
            {{ items.length }}
          </UiBadge>
          <Spacer />
          <PrButton
            size="sm"
            title="Start a conversation about the whole change"
            @click="emit('ask-change')"
          >
            New question
          </PrButton>
          <UiIconButton
            icon="icon-close"
            size="sm"
            aria-label="Hide discussions (d)"
            aria-keyshortcuts="d"
            @click="emit('close-dock')"
          />
        </Row>
      </Box>

      <!-- The list: in full while nothing is open, one row that opens it while something is. -->
      <Box
        v-if="items.length && !active"
        max-height="168px"
        scroll="y"
        :shrink="false"
      >
        <Stack
          gap="0"
          role="list"
          aria-label="Discussions of this change"
        >
          <Box
            v-for="item in items"
            :key="item.id"
            role="listitem"
          >
            <UiNavItem
              as="button"
              compact
              :title="item.title"
              @click="emit('open', item)"
            >
              <template #glyph>
                <UiIcon
                  :name="item.at.kind === 'change' ? 'icon-git' : item.at.kind === 'file' ? 'icon-file' : 'icon-comment'"
                  size="sm"
                  tone="muted"
                />
              </template>
              <template #name>
                {{ item.where }}
              </template>
            </UiNavItem>
          </Box>
        </Stack>
      </Box>
      <Box
        v-else-if="items.length"
        :shrink="false"
      >
        <UiDisclosure
          :open="listOpen"
          @update:open="listOpen = $event"
        >
          <template #summary>
            {{ items.length }} discussion{{ items.length === 1 ? '' : 's' }} of this change
          </template>
          <Box
            max-height="132px"
            scroll="y"
          >
            <Stack
              gap="0"
              role="list"
              aria-label="Discussions of this change"
            >
              <Box
                v-for="item in items"
                :key="item.id"
                role="listitem"
              >
                <UiNavItem
                  as="button"
                  compact
                  :current="active.id === item.id"
                  :aria-current="active.id === item.id ? 'true' : undefined"
                  :title="item.title"
                  @click="emit('open', item)"
                >
                  <template #glyph>
                    <UiIcon
                      :name="item.at.kind === 'change' ? 'icon-git' : item.at.kind === 'file' ? 'icon-file' : 'icon-comment'"
                      size="sm"
                      tone="muted"
                    />
                  </template>
                  <template #name>
                    {{ item.where }}
                  </template>
                </UiNavItem>
              </Box>
            </Stack>
          </Box>
        </UiDisclosure>
      </Box>

      <CodeDiscussion
        v-if="active"
        :key="active.key"
        fill
        :workspace="workspace"
        :title="active.title"
        :where="active.where"
        :context="active.context"
        :from="active.from"
        :session="active.id"
        :initial-message="active.seed"
        :opener="!!active.opener"
        :title-for="active.titleFor || null"
        :placeholder="active.placeholder || 'What do you want to know?'"
        :sheet-on-mount="active.sheetOnMount !== false"
        @session="(id: string, title: string) => emit('session', id, title)"
        @close="emit('close-active')"
      />
      <UiEmptyState
        v-else
        icon="icon-comment"
        title="No discussion open"
        description="Select lines in the diff and ask about them, or press New question to ask about the whole change. Each question is a conversation with an agent in this workspace."
      />
    </Stack>
  </Box>
</template>
