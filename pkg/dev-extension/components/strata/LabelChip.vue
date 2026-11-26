<script setup lang="ts">
/**
 * A label, as a chip: on a note, in search, in the pinned bar, in the filters.
 *
 * Tinted with the label's own colour, mixed toward the page's text so a yellow label still reads
 * on Rancher's white. On a touch screen the × is a long press with a confirmation, as in Strata,
 * because a small × beside a tappable chip is a mis-tap waiting to happen.
 */
import { computed, ref } from 'vue';
import { LONG_PRESS_MS } from '../../strata/colors';
import {
  UiChip, UiDialog, UiIcon, UiIconButton, UiText
} from '../../ui';

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  name: string;
  color?: string;
  removable?: boolean;
  variant?: 'default' | 'include' | 'exclude' | 'unlabeled';
}>();

const emit = defineEmits<{ (e: 'click'): void; (e: 'remove'): void }>();

const touch = typeof window !== 'undefined' && 'ontouchstart' in window;
const showConfirm = ref(false);
let longPressTimer: ReturnType<typeof setTimeout> | null = null;

const tint = computed(() => (!props.variant || props.variant === 'default') && props.color ? { '--chip': props.color } : undefined);

const chipTone = computed(() => {
  if (props.variant === 'include') {
    return 'done';
  }
  if (props.variant === 'exclude') {
    return 'error';
  }
  if (props.variant === 'unlabeled') {
    return 'muted';
  }

  return 'accent';
});

function onTouchStart() {
  if (!props.removable) {
    return;
  }
  longPressTimer = setTimeout(() => {
    window.getSelection()?.removeAllRanges();
    showConfirm.value = true;
    longPressTimer = null;
  }, LONG_PRESS_MS);
}

function onTouchEnd() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

function confirmRemove() {
  showConfirm.value = false;
  emit('remove');
}

void tint;
</script>

<template>
  <UiChip
    size="xs"
    :tone="chipTone === 'muted' ? 'default' : chipTone"
    :color="(!variant || variant === 'default') ? (color || '') : ''"
    data-testid="strata-chip"
    v-bind="$attrs"
    @click.stop="emit('click')"
    @keydown.enter.prevent="emit('click')"
    @touchstart.passive="onTouchStart"
    @touchend="onTouchEnd"
    @touchmove="onTouchEnd"
    @contextmenu.prevent
  >
    <UiIcon
      name="icon-tag"
      size="xs"
    />
    <UiText
      v-if="variant === 'include'"
      size="xs"
      weight="medium"
    >
      +
    </UiText>
    <UiText
      v-if="variant === 'exclude'"
      size="xs"
      weight="medium"
    >
      &minus;
    </UiText>
    <UiText
      size="xs"
      weight="medium"
      truncate
    >
      {{ name }}
    </UiText>
    <UiIconButton
      v-if="removable && !touch"
      icon="icon-close"
      size="sm"
      :aria-label="`Remove ${ name }`"
      data-testid="strata-chip-remove"
      @click.stop="emit('remove')"
    />
    <slot name="after" />
  </UiChip>
  <UiDialog
    v-if="showConfirm"
    :title="`Remove ${ name }?`"
    confirm-label="Remove"
    danger
    @confirm="confirmRemove"
    @cancel="showConfirm = false"
  />
</template>
