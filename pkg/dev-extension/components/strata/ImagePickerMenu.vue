<script setup lang="ts">
/** On a phone, a picture is chosen from the library or taken now: forcing the camera is Android's default otherwise. */
import { S } from '../../strata/editor/icons';
import {
  Row, Stack, UiButton, UiModal, UiText
} from '../../ui';

const emit = defineEmits<{ (e: 'close'): void; (e: 'pick', capture?: 'environment'): void }>();

const gallerySvg = S('<rect x=\'3\' y=\'3\' width=\'18\' height=\'18\' rx=\'2\' ry=\'2\'/><circle cx=\'8.5\' cy=\'8.5\' r=\'1.5\'/><polyline points=\'21 15 16 10 5 21\'/>');
const cameraSvg = S('<path d=\'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z\'/><circle cx=\'12\' cy=\'13\' r=\'4\'/>');
</script>

<template>
  <UiModal
    title="Add a picture"
    @close="emit('close')"
  >
    <Stack gap="2">
      <UiButton
        variant="tertiary"
        data-testid="strata-pick-library"
        @click="emit('pick')"
      >
        <Row
          gap="3"
          align="center"
        >
          <UiText
            as="span"
            v-html="gallerySvg"
          />
          <UiText>Choose photo</UiText>
        </Row>
      </UiButton>
      <UiButton
        variant="tertiary"
        data-testid="strata-pick-camera"
        @click="emit('pick', 'environment')"
      >
        <Row
          gap="3"
          align="center"
        >
          <UiText
            as="span"
            v-html="cameraSvg"
          />
          <UiText>Take photo</UiText>
        </Row>
      </UiButton>
    </Stack>
  </UiModal>
</template>
