<script setup lang="ts">
/**
 * The settings, as a dialog over the deck.
 */
import {
  Box, Row, Spacer, SplitLayout, Stack, UiBadge, UiButton, UiHeading, UiText,
} from '../../ui';
import { UiModal as DevModal } from '../../ui'; // ── workspace design ── the library's components from its index, never by file or from Rancher.

export interface ModalSection {
  id: string;
  label: string;
  /** How many things are in it, when that is a number worth seeing from outside. */
  count?: number;
  /** One line about what the section is for, under the title. */
  about?: string;
}

const props = defineProps<{
  title: string;
  sections: ModalSection[];
  current: string;
}>();

const emit = defineEmits<{ (e: 'close'): void; (e: 'select', id: string): void }>();

const here = () => props.sections.find((section) => section.id === props.current) || props.sections[0];
</script>

<template>
  <DevModal
    focus
    size="wide"
    :title="title"
    @close="emit('close')"
  >
    <SplitLayout side-width="196px" gap="0" fill>
      <template #side>
        <Box as="nav" tone="sunk" pad="3" fill>
          <Stack gap="1">
            <UiButton
              v-for="section in sections"
              :key="section.id"
              :variant="section.id === current ? 'primary' : 'tertiary'"
              size="small"
              @click="emit('select', section.id)"
            >
              <Row gap="2" align="center" fill>
                <UiText size="sm" truncate>{{ section.label }}</UiText>
                <Spacer />
                <UiBadge
                  v-if="section.count !== undefined"
                  size="xs"
                  :tone="section.id === current ? 'accent' : 'muted'"
                >{{ section.count }}</UiBadge>
              </Row>
            </UiButton>
          </Stack>
        </Box>
      </template>

      <Stack gap="4" fill>
        <Box pad="4">
          <Stack gap="1">
            <UiHeading :level="3">{{ here()?.label }}</UiHeading>
            <UiText v-if="here()?.about" as="p" size="sm" tone="muted">{{ here()?.about }}</UiText>
          </Stack>
        </Box>

        <Box pad="5" fill scroll="y">
          <slot />
        </Box>
      </Stack>
    </SplitLayout>

    <template
      v-if="$slots.actions"
      #footer
    >
      <slot name="actions" />
    </template>
  </DevModal>
</template>
