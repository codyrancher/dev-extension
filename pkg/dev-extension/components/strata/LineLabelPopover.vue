<script setup lang="ts">
/**
 * "Label this line": at the pointer on a screen, a sheet along the bottom on a phone.
 *
 * A DevPopover, so it closes the way the product's other popovers do - Escape, or a press anywhere
 * else - and that press is not spent closing it: it was an invisible veil over the page that ate
 * the click on whatever was wanted next.
 */
import DevPopover from '../DevPopover.vue';
import LabelSearchInput from './LabelSearchInput.vue';

defineProps<{
  open: boolean;
  pos: { x: number; y: number } | null;
  isMobile: boolean;
  selectedIds: string[];
}>();

const emit = defineEmits<{ (e: 'toggle', labelId: string): void; (e: 'close'): void }>();
</script>

<template>
  <DevPopover
    align="start"
    role="dialog"
    aria-label="Label this line"
    data-testid="strata-line-popover"
    :open="open && !!pos"
    :anchor="pos"
    :sheet="isMobile"
    @close="emit('close')"
  >
    <div
      class="strata-line-pop"
      :class="{ 'strata-line-pop--sheet': isMobile }"
    >
      <div class="strata-line-pop__head">
        <span>Label this line</span>
        <button
          type="button"
          class="strata-line-pop__close"
          aria-label="Close"
          @click="emit('close')"
        >
          <i class="icon icon-close" />
        </button>
      </div>
      <LabelSearchInput
        :selected-ids="selectedIds"
        placeholder="Search or create label..."
        :direction="isMobile ? 'inline' : 'down'"
        autofocus
        @toggle="emit('toggle', $event)"
      />
    </div>
  </DevPopover>
</template>

<style lang="scss" scoped>
.strata-line-pop {
  width:   270px;
  padding: var(--dev-space-4);

  &--sheet {
    width:   auto;
    padding: var(--dev-space-5);
  }

  &__head {
    display:         flex;
    align-items:     center;
    justify-content: space-between;
    margin-bottom:   var(--dev-space-4);
    color:           var(--muted);
    font-size:       12px;
    font-weight:     600;
  }

  &__close {
    min-height:  0;
    padding:     2px;
    border:      0;
    background:  none;
    color:       var(--muted);
    line-height: 1;
    cursor:      pointer;

    &:hover { color: var(--body-text); }
  }
}
</style>
