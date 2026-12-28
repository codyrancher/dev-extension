<script setup lang="ts">
/**
 * The box you type into: it grows to a few lines, with the send beside it.
 *
 * What it does *not* own is the draft or the sending. Those belong to the conversation (see
 * chat-conversation.ts), so what you type here and what you type in the drawer go the same way,
 * are reconciled against the transcript the same way, and show up as the same turn.
 */
import {
  computed, nextTick, onBeforeUnmount, onMounted, ref, watch,
} from 'vue';
import type { ChatCommand } from '../../chat-conversation';
import { markImages, useImageFont } from '../../draft-images.mjs';
import AppIcon from '../icons/AppIcon.vue';
import { openSuggestions } from '../layers';
import MediaViewer from '../media/MediaViewer.vue';
import {
  Box, Row, Stack, UiChip, UiMenuItem, UiText, UiTextarea,
} from '../../ui';

const props = defineProps<{
  modelValue: string;
  placeholder?: string;
  /** claude is mid-turn: what is typed now joins its input queue, and the box says so. */
  busy?: boolean;
  sending?: boolean;
  canSend?: boolean;
  /** The commands matching what is being typed, from the conversation. */
  matches?: ChatCommand[];
  /** How far through a command name the cursor is, so the menu closes when it is done. */
  typing?: boolean;
  /** The pictures in the draft, by the character each one is (the conversation's `draftImages`). */
  images?: Record<string, { path: string; url: string }>;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', text: string): void;
  (e: 'send'): void;
  (e: 'caret', at: number): void;
  (e: 'pick', command: ChatCommand): void;
  (e: 'paste', event: ClipboardEvent): void;
}>();

const box = ref<HTMLTextAreaElement | { $el?: HTMLTextAreaElement } | null>(null);
const layer = ref<HTMLElement | { $el?: HTMLElement } | null>(null);
const menuList = ref<HTMLElement | { $el?: HTMLElement } | null>(null);
const index = ref(0);
const dismissed = ref(false);
const focused = ref(false);
/** The pictures in the draft, open large at the one pressed. */
const shots = ref<{ items: any[]; start: number } | null>(null);

function elOf<T extends HTMLElement>(v: T | { $el?: T } | null): T | null {
  return v && '$el' in v ? (v.$el ?? null) : v;
}

/**
 * The draft as the layer over the box draws it: the same text, invisible, with each picture's
 * thumbnail over the character that stands for it (draft-images.mjs). Nothing at all, and no
 * layer, while the draft has no picture in it.
 */
const pictured = computed(() => {
  const text = props.modelValue || '';

  if (!props.images || !/[-]/.test(text)) {
    return '';
  }

  return `${ markImages(text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'), props.images) }\n`;
});

/** A press on a thumbnail: every picture in the draft, large, at the one pressed (the chat's own viewer). */
function openShot(event: MouseEvent): void {
  const shot = (event.target as HTMLElement | null)?.closest?.('.mc-chat__draft-img img');
  const l = elOf(layer.value);

  if (!shot || !l) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const all = Array.from(l.querySelectorAll('.mc-chat__draft-img img'));

  shots.value = {
    items: all.map((img, n) => ({
      kind: 'image', src: img.getAttribute('src') || '', label: `Screenshot ${ n + 1 }`, caption: '', at: '',
    })),
    start: Math.max(0, all.indexOf(shot)),
  };
}

/** The layer scrolled with the box, so a thumbnail stays on its character. */
function syncLayer(): void {
  const l = elOf(layer.value);
  const b = elOf(box.value);

  if (l && b) {
    l.scrollTop = b.scrollTop;
  }
}

// A picture is one character a thumbnail wide, in the box and the layer alike.
onMounted(() => useImageFont(elOf(box.value)));
watch(layer, (val) => {
  const el = elOf(val);

  if (el) {
    useImageFont(el);
    syncLayer();
  }
});

/** The menu is open while a name is still being typed and there is something to offer. */
const menu = computed(() => !!props.typing && !dismissed.value && !!props.matches?.length);

/** Escape puts the menu away while the box is typed in, before a dialog round the chat hears it (layers.ts). */
let closeMenu: (() => void) | null = null;

watch(() => menu.value && focused.value, (up) => {
  closeMenu?.();
  closeMenu = up ? openSuggestions(() => {
    dismissed.value = true;
  }) : null;
});
onBeforeUnmount(() => closeMenu?.());

/**
 * Size the box to what is in it, up to the maximum the stylesheet sets.
 *
 * Height to `auto` first, or scrollHeight only ever reports the height it already has and the
 * box grows and never shrinks. Driven by a watcher on the value rather than by the input
 * handler, so text put in from somewhere else - a shortcut's question, a pasted path, the box
 * cleared after a send - sizes it too.
 */
function autoGrow(): void {
  const el = elOf(box.value);

  if (!el) {
    return;
  }
  el.style.height = 'auto';
  el.style.height = `${ el.scrollHeight }px`;
}

function scrollSelected(): void {
  const list = elOf(menuList.value);
  const item = list?.querySelector?.('[data-selected="true"]');

  if (!list || !item) {
    return;
  }
  if (index.value === 0) {
    list.scrollTop = 0;

    return;
  }
  item.scrollIntoView?.({ block: 'nearest' });
}

watch(() => props.modelValue, (now, before) => {
  index.value = 0;
  if (!now.startsWith('/') || now.slice(0, 1) !== before.slice(0, 1)) {
    dismissed.value = false;
  }
  nextTick(() => {
    autoGrow();
    syncLayer();
    scrollSelected();
  });
});

function onInput(event: Event): void {
  const el = event.target as HTMLTextAreaElement;

  emit('update:modelValue', el.value);
  emit('caret', el.selectionStart ?? el.value.length);
}

function onCaret(event: Event): void {
  const el = event.target as HTMLTextAreaElement;

  emit('caret', el.selectionStart ?? el.value.length);
}

function move(by: number): void {
  const n = props.matches?.length || 0;

  index.value = n ? (index.value + by + n) % n : 0;
  nextTick(scrollSelected);
}

function pick(command: ChatCommand | undefined): void {
  if (command) {
    emit('pick', command);
    index.value = 0;
    nextTick(() => elOf(box.value)?.focus());
  }
}

function onKeydown(event: KeyboardEvent): void {
  // While the typeahead is open it owns the keys that move and choose. Enter picks the
  // highlighted command rather than sending, which is the one place this changes what a key
  // already did - and only while a menu is visibly open beside the box.
  if (menu.value) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);

      return;
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey && !event.isComposing)) {
      event.preventDefault();
      pick(props.matches?.[index.value] || props.matches?.[0]);

      return;
    }
  }

  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
  }
}

function send(): void {
  emit('send');
}

function focus(): void {
  nextTick(() => elOf(box.value)?.focus());
}

defineExpose({ focus, autoGrow });
</script>

<template>
  <Box
    position="relative"
    fill
  >
    <!--
      The commands, while one is being typed. Floating above the box rather than pushing the log,
      because the box is at the bottom of the page and a menu under it would be off-screen.
    -->
    <Box
      v-if="menu"
      ref="menuList"
      anchor="above"
      pad="1"
      tone="raised"
      bordered
      radius="card"
      scroll="y"
      max-height="220px"
    >
      <Stack gap="1">
        <UiMenuItem
          v-for="(command, i) in matches"
          :key="command.name"
          :selected="i === index"
          @mouseenter="index = i"
          @click="pick(command)"
        >
          <UiText size="xs" tone="accent" mono>{{ command.name }}</UiText>
          <UiText size="xs" tone="muted" truncate>{{ command.help }}</UiText>
          <UiText size="xs" tone="muted">{{ command.source }}</UiText>
        </UiMenuItem>
      </Stack>
    </Box>

    <Box
      bordered
      :focus-ring="focused"
      tone="sunk"
      radius="ctl"
      pad="1"
    >
      <Row gap="2" align="end">
        <Box
          position="relative"
          fill
        >
          <UiTextarea
            ref="box"
            borderless
            data-testid="chat-bar-input"
            data-draft-kept
            :rows="1"
            :model-value="modelValue"
            :placeholder="placeholder || (busy ? 'Queue the next message…' : 'Message Claude — / for commands')"
            @input="onInput"
            @keydown="onKeydown"
            @keyup="onCaret"
            @click="onCaret"
            @select="onCaret"
            @paste="emit('paste', $event)"
            @scroll="syncLayer"
            @focus="focused = true"
            @blur="focused = false"
          />
          <!--
            The pictures in the message, drawn over the characters that stand for them: the box's own
            text and wrapping, invisible but for the thumbnails, which a click opens large.
          -->
          <Box
            v-if="pictured"
            ref="layer"
            aria-hidden="true"
            v-html="pictured"
            overlay
            @click="openShot"
          />
        </Box>

        <!--
          No chevron. Putting the cursor in the box is the whole of the intention it asked you to
          declare a second time, so focus opens the conversation and the button was one press
          between wanting to type and typing.
        -->
        <UiChip
          size="xs"
          square
          solid
          data-testid="chat-bar-send"
          :disabled="!canSend"
          :title="canSend ? 'Send' : 'Nothing to send'"
          @click="send"
        >
          <AppIcon :name="sending ? 'spinner' : 'send'" :size="15" />
        </UiChip>
      </Row>
    </Box>
    <MediaViewer
      v-if="shots"
      :items="shots.items"
      :start="shots.start"
      @close="shots = null"
    />
  </Box>
</template>
