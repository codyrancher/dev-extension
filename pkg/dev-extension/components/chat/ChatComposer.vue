<script setup lang="ts">
/**
 * The box you type into, in one of two shapes.
 *
 * `single` is one line - the Focus bar when it is shut, where the whole point is that you can
 * type into the thing that is already on screen instead of pressing it to reveal a chat. Open,
 * it is the same component grown to a few lines with the controls under it. Same keys, same
 * typeahead, same send: a second composer that only had half of those is the thing the deck's
 * bar used to draw, which is why the bar's own note said "two boxes, one of them worse".
 *
 * What it does *not* own is the draft or the sending. Those belong to the conversation (see
 * chat-conversation.ts), so what you type in the bar and what you type in the drawer go the
 * same way, are reconciled against the transcript the same way, and show up as the same turn.
 */
import {
  computed, nextTick, onMounted, ref, watch,
} from 'vue';
import type { ChatCommand } from '../../chat-conversation';
import { markImages, useImageFont } from '../../draft-images.mjs';
import AppIcon from '../focus/AppIcon.vue';

const props = defineProps<{
  modelValue: string;
  /** One line, no control row: the bar when it is shut. */
  single?: boolean;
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
  /** The one-line field wants to be the panel: somebody put the cursor in it, or sent. */
  (e: 'expand'): void;
}>();

const box = ref<HTMLTextAreaElement | null>(null);
const layer = ref<HTMLElement | null>(null);
const menuList = ref<HTMLElement | null>(null);
const index = ref(0);
const dismissed = ref(false);
const focused = ref(false);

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

/** The layer scrolled with the box, so a thumbnail stays on its character. */
function syncLayer(): void {
  if (layer.value && box.value) {
    layer.value.scrollTop = box.value.scrollTop;
  }
}

// A picture is one character a thumbnail wide, in the box and the layer alike.
onMounted(() => useImageFont(box.value));
watch(layer, (el) => {
  if (el) {
    useImageFont(el);
    syncLayer();
  }
});

/** The menu is open while a name is still being typed and there is something to offer. */
const menu = computed(() => !!props.typing && !dismissed.value && !!props.matches?.length);

/**
 * Size the box to what is in it, up to the maximum the stylesheet sets.
 *
 * Height to `auto` first, or scrollHeight only ever reports the height it already has and the
 * box grows and never shrinks. Driven by a watcher on the value rather than by the input
 * handler, so text put in from somewhere else - a card in the deck asking something, a pasted
 * path, the box cleared after a send - sizes it too.
 */
function autoGrow(): void {
  const el = box.value;

  if (!el || props.single) {
    return;
  }
  el.style.height = 'auto';
  el.style.height = `${ el.scrollHeight }px`;
}

function scrollSelected(): void {
  const list = menuList.value;
  const item = list?.querySelector?.('.box__item--on');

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

watch(() => props.single, () => nextTick(autoGrow));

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
    nextTick(() => box.value?.focus());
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
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissed.value = true;

      return;
    }
  }

  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    send();
  }
}

/**
 * Send, and - from the one-line shape - open, because the reply has to land somewhere you can
 * see it. Asking first and showing second is what the bar is for.
 */
function send(): void {
  if (props.single) {
    emit('expand');
  }
  emit('send');
}

function focus(): void {
  nextTick(() => box.value?.focus());
}

defineExpose({ focus, autoGrow });
</script>

<template>
  <div class="box" :class="{ 'box--single': single, 'box--focus': focused }">
    <!--
      The commands, while one is being typed. Above the box rather than below it, because the
      box is at the bottom of the page in both shapes and a menu under it would be off-screen.
    -->
    <ul v-if="menu" ref="menuList" class="box__menu">
      <li v-for="(command, i) in matches" :key="command.name">
        <button
          type="button"
          class="box__item"
          :class="{ 'box__item--on': i === index }"
          @mouseenter="index = i"
          @click="pick(command)"
        >
          <span class="box__name">{{ command.name }}</span>
          <span class="box__help">{{ command.help }}</span>
          <span class="box__source">{{ command.source }}</span>
        </button>
      </li>
    </ul>

    <div class="box__row">
      <div class="box__text">
        <textarea
          ref="box"
          class="box__field"
          data-testid="chat-bar-input"
          rows="1"
          :value="modelValue"
          :placeholder="placeholder || (busy ? 'Queue the next message…' : 'Message Claude — / for commands')"
          title="Enter to send, Shift+Enter for a new line, / for commands"
          @input="onInput"
          @keydown="onKeydown"
          @keyup="onCaret"
          @click="onCaret"
          @select="onCaret"
          @paste="emit('paste', $event)"
          @scroll="syncLayer"
          @focus="focused = true; emit('expand')"
          @blur="focused = false"
        />
        <!--
          The pictures in the message, drawn over the characters that stand for them: the box's own
          text and wrapping, invisible but for the thumbnails, and nothing a click can land on.
        -->
        <div
          v-if="pictured"
          ref="layer"
          class="box__field box__pictures"
          aria-hidden="true"
          v-html="pictured"
        />
      </div>

      <!--
        No chevron. Putting the cursor in the box is the whole of the intention it asked you to
        declare a second time, so focus opens the conversation and the button was one press
        between wanting to type and typing.
      -->
      <button
        type="button"
        class="box__send"
        data-testid="chat-bar-send"
        :disabled="!canSend"
        :title="canSend ? 'Send' : 'Nothing to send'"
        @click="send"
      >
        <!--
          The paper plane that was already in the icon set and never used here: this button drew
          a literal "↑", which is a character in whatever font the field happens to have rather
          than a mark that matches the rest of the view.
        -->
        <AppIcon :name="sending ? 'spinner' : 'send'" :size="15" :class="{ 'box__spin': sending }" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.box {
  position: relative;
  display: flex;
  flex-direction: column;
  /* Between a scroller above and the bar's edge below: it must not be squeezed by either. */
  flex: 0 0 auto;
  min-width: 0;
}

.box__row {
  display: flex;
  align-items: flex-end;
  gap: var(--s2);
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  padding: var(--s2);
  background: var(--surface-sunk);
  transition: border-color var(--fast) var(--ease-out);
}

.box--focus .box__row { border-color: var(--accent); }

/*
 * Shut, the bar is already a bordered, raised surface with a rounded end. A second border
 * inside it is a frame in a frame, which is what the prototype's own note objected to - so in
 * the one-line shape the field is just the field, and the bar is the box.
 */
.box--single .box__row {
  border-color: transparent;
  background: none;
  padding: var(--s1) var(--s2);
}

.box--single.box--focus .box__row { border-color: transparent; }

.box__field {
  flex: 1 1 auto;
  /*
   * A minimum of 30, which is the floor under anything in this view you can press, and a
   * maximum so a pasted essay does not push the deck off the top of the window. Resizing is
   * `autoGrow`'s job and `resize: none` is what stops the browser doing it differently.
   */
  min-height: 30px;
  max-height: 180px;
  min-width: 0;
  padding: var(--s1) var(--s2);
  overflow-y: auto;
  border: 0;
  background: none;
  color: var(--text);
  font-family: var(--font);
  font-size: var(--t-sm);
  line-height: 1.5;
  resize: none;
}

.box--single .box__field {
  /* One line, and one line only: the bar is 56px and the deck is measured against that. */
  max-height: 30px;
  overflow: hidden;
}

.box__field:focus { outline: none; }
.box__field::placeholder { color: var(--text-faint); }

/* The box's place in the row, with the picture layer laid exactly over the box. */
.box__text {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
}

/*
 * Every pixel of type the same as the box's, which `.box__field` gives it, or the thumbnails drift
 * off their characters; only the thumbnails paint.
 */
.box__pictures {
  position: absolute;
  inset: 0;
  max-height: none;
  overflow: hidden;
  color: transparent;
  white-space: pre-wrap;
  overflow-wrap: break-word;
  pointer-events: none;
}

/* A picture: its character is blank and a thumbnail wide in the box, and this is the thumbnail. */
.box__pictures :deep(.mc-chat__draft-img) { position: relative; }

.box__pictures :deep(.mc-chat__draft-img img) {
  position: absolute;
  left: 0.05em;
  top: 50%;
  width: 1.5em;
  height: 1.3em;
  transform: translateY(-50%);
  object-fit: cover;
  border-radius: var(--r-sm);
  box-shadow: 0 0 0 1px var(--border);
}

.box__send {
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  width: 30px;
  height: 30px;
  border-radius: var(--r-pill);
  cursor: pointer;
  transition: background var(--fast) var(--ease-out), color var(--fast) var(--ease-out);
}


.box__send {
  background: var(--accent);
  color: var(--ink-on-kind);
  font-size: var(--t-sm);
  font-weight: 700;
}

.box__send:hover:not(:disabled) { background: var(--accent-hover); }

/*
 * Nothing to send is quieter, not absent. At `text-faint` on `surface-raised` the mark had all
 * but gone, so an empty box read as a chat with no way to send at all.
 */
.box__send:disabled {
  background: color-mix(in srgb, var(--accent) 16%, var(--surface-raised));
  color: var(--text-muted);
  cursor: default;
}

.box__spin { animation: box-spin 0.9s linear infinite; }

@keyframes box-spin {
  to { transform: rotate(360deg); }
}

.box__menu {
  position: absolute;
  right: 0;
  bottom: 100%;
  left: 0;
  z-index: 2;
  max-height: 220px;
  margin: 0 0 var(--s2);
  overflow-y: auto;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface-raised);
  box-shadow: var(--shadow-2);
  padding: var(--s1);
  list-style: none;
}

.box__item {
  display: flex;
  align-items: center;
  gap: var(--s2);
  width: 100%;
  min-height: 30px;
  min-width: 0;
  border-radius: var(--r-sm);
  padding: 0 var(--s2);
  color: var(--text-dim);
  font-size: var(--t-xs);
  text-align: left;
  cursor: pointer;
}

.box__item--on,
.box__item:hover { background: var(--accent-wash); color: var(--text); }

.box__name {
  flex: 0 0 auto;
  color: var(--accent);
  font-family: var(--mono);
}

.box__help {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.box__source {
  flex: 0 0 auto;
  color: var(--text-faint);
  font-size: var(--t-2xs);
}
</style>
