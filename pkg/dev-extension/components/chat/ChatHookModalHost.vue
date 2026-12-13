<script setup lang="ts">
/**
 * Modal host for `conversation.openModal()` called from a chat hook (`conversation-hooks/design.md` §1.2).
 *
 * Maps `size` onto `UiModal` (`sm`→`auto`, `md`→`medium`, `lg`→`wide`, `full`→`large`), wraps the
 * modal body in `createHookErrorBoundary` (via `wrapHookModalComponent` so `hooks/runtime.ts`
 * remains lazily loaded), and has zero Cancel button (`N4`: closes via header ×, veil, or Escape).
 */
import { computed, onErrorCaptured, ref, watch } from 'vue';
import { DEV_PRODUCT, BLANK_CLUSTER, HOOK_EDIT_ROUTE } from '../../config/constants';
import { wrapHookModalComponent } from '../../hooks/loader';
import {
  Box, Row, Stack, UiLink, UiModal, UiQuote, UiStatusLine,
} from '../../ui';
import type { HookConversationContext, HookConversationModalOptions, WorkbenchHookApi } from '../../hooks/surface';

export interface ActiveChatHookModal extends HookConversationModalOptions {
  hookId?:       string;
  hookTitle?:    string;
  api?:          WorkbenchHookApi;
  conversation?: HookConversationContext | null;
}

const SIZE_MAP: Record<string, 'auto' | 'medium' | 'wide' | 'large'> = {
  sm:   'auto',
  md:   'medium',
  lg:   'wide',
  full: 'large',
};

const props = defineProps<{
  modal: ActiveChatHookModal | null;
}>();

const emit = defineEmits<{
  (e: 'close', result?: unknown): void;
}>();

const modalError = ref('');

watch(
  () => props.modal,
  () => {
    modalError.value = '';
  },
);

const modalSize = computed(() => SIZE_MAP[String(props.modal?.size || 'md')] || 'medium');

const editRoute = computed(() => (props.modal?.hookId ? {
  name:   HOOK_EDIT_ROUTE,
  params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER, id: props.modal.hookId },
} : null));

function onModalError(err: Error): void {
  modalError.value = err?.message || String(err);
}

onErrorCaptured((err: unknown) => {
  const normalized = err instanceof Error ? err : new Error(String(err));

  modalError.value = normalized.message || String(err);

  return false;
});

const wrappedComponent = computed(() => {
  const comp = props.modal?.component;

  if (!comp || typeof comp !== 'object') {
    return null;
  }

  return wrapHookModalComponent(comp as Record<string, unknown>, {
    hookId:  props.modal?.hookId || 'chat-hook',
    onError: onModalError,
  });
});

const bodyProps = computed(() => ({
  ...(props.modal?.props || {}),
  api:          props.modal?.api,
  conversation: props.modal?.conversation,
}));

function onDismiss(): void {
  emit('close', undefined);
}

function onCloseWithResult(result?: unknown): void {
  emit('close', result);
}
</script>

<template>
  <UiModal
    v-if="modal"
    :title="modal.title || 'Hook'"
    :size="modalSize"
    testid="chat-hook-modal"
    @close="onDismiss"
  >
    <Stack
      v-if="modalError"
      gap="3"
      data-testid="chat-hook-modal-error"
    >
      <UiStatusLine state="error">
        {{ modal.hookTitle || 'This hook' }} hit an error.
      </UiStatusLine>
      <UiQuote mono>
        {{ modalError }}
      </UiQuote>
      <Row
        v-if="editRoute"
        justify="end"
      >
        <UiLink
          :to="editRoute"
          @click="onDismiss"
        >
          Edit hook
        </UiLink>
      </Row>
    </Stack>
    <Box
      v-else-if="wrappedComponent"
      :data-hook-scope="modal.hookId || 'chat-hook'"
    >
      <component
        :is="wrappedComponent"
        v-bind="bodyProps"
        :close="onCloseWithResult"
        :on-block-error="onModalError"
        @close="onCloseWithResult"
      />
    </Box>
  </UiModal>
</template>
