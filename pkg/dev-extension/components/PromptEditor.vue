<script setup lang="ts">
/**
 * What a button sends, shown and editable, for every button that sets an agent working.
 *
 * Middle-clicking one of those buttons opens this. It was written for the workspace rail and
 * lived inside it; Focus has the same buttons and had no way to see what they send, so it is a
 * component now and the two places differ only in what they hand it.
 *
 * Deliberately knows nothing about *how* a prompt is stored or expanded. The two callers do not
 * agree on either: the rail writes `{{ name }}` and expands against a workspace, the deck writes
 * `{name}` and expands against the card's own item. So the dialect arrives as `token`, and
 * saving is the host's - this owns the draft and the warnings, which is the part that was worth
 * not writing twice.
 */
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import {
  Box, Row, Stack, UiBadge, UiBanner, UiButton, UiChip, UiHeading, UiText, UiTextarea,
} from '../ui';

export interface EditorVar { name: string; value: string; about: string }

const props = withDefaults(defineProps<{
  /** What it sends now: the shipped prompt, or the saved one if this button has been edited. */
  template: string;
  /** What it shipped with, so "edited" is a fact rather than a guess and reset has a target. */
  shipped: string;
  vars: EditorVar[];
  /** How this caller writes a variable - `{{ name }}` in the rail, `{name}` in the deck. */
  token: (name: string) => string;
  /** The skill the prompt invokes, when it invokes one. */
  skill?: string;
  skillContent?: string;
  skillOverridden?: boolean;
  /** '', 'send', 'save' or 'reset' while one is in flight. */
  busy?: string;
  error?: string;
}>(), {
  skill: '', skillContent: '', skillOverridden: false, busy: '', error: '',
});

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'send', text: string): void;
  (e: 'save', text: string): void;
  (e: 'reset'): void;
  (e: 'save-skill', text: string, commit: boolean): void;
}>();

const draft = ref(props.template);
const skillDraft = ref(props.skillContent);
const boxEl = ref<{ $el?: HTMLTextAreaElement } | HTMLTextAreaElement | null>(null);

watch(() => props.template, (next) => { draft.value = next; });
watch(() => props.skillContent, (next) => { skillDraft.value = next; });

const edited = computed(() => draft.value !== props.shipped);
const changed = computed(() => draft.value !== props.template);

/** Which variables this prompt actually uses, so the table says which of them matter. */
const used = computed(() => new Set(props.vars.filter((v) => draft.value.includes(props.token(v.name))).map((v) => v.name)));

/**
 * Tokens written in this dialect that name nothing.
 *
 * The failure this catches is silent and total: `{worksapce}` is not an error anywhere, it is
 * simply never substituted, and the agent is handed the word `{worksapce}` to make sense of.
 * Nothing between writing it and reading the transcript would tell you. The preview below shows
 * it too, but only if you read the preview looking for it; this says it.
 *
 * Built from the dialect rather than from a regex of our own: `token` is the only thing here
 * that knows what one looks like, so the names are the known ones and the shape is whatever is
 * left matching that shape once they are taken out.
 */
const unknown = computed(() => {
  const shape = props.token('\u0000').split('\u0000');

  if (shape.length !== 2 || !shape[0]) {
    return [];
  }
  const pattern = new RegExp(`${ shape[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }\\s*(\\w+)\\s*${ shape[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }`, 'g');
  const known = new Set(props.vars.map((v) => v.name));

  return [...new Set([...draft.value.matchAll(pattern)].map((m) => m[1]).filter((name) => !known.has(name)))];
});

/**
 * The draft cut into what is literal and what is a variable, scanned once.
 *
 * Two things read it. The box shows where a token *is*; the preview shows what it *became*. They
 * were a plain string each, so the one question this dialog exists to answer - which words got
 * replaced - had to be answered by eye, comparing two blocks of text line by line.
 *
 * Built from `token`, which is the only thing here that knows the dialect, so it marks exactly
 * the names the host will substitute and nothing that merely looks like one.
 */
const segments = computed<{ text: string; name: string; value: string }[]>(() => {
  const shape = props.token('\u0000').split('\u0000');
  const text = draft.value;

  if (shape.length !== 2) {
    return [{ text, name: '', value: '' }];
  }
  const out: { text: string; name: string; value: string }[] = [];
  let at = 0;

  while (at < text.length) {
    // The earliest known token from here, so `{what}` before `{workspace}` whatever order the
    // list is in.
    let best = -1;
    let found: { name: string; value: string } | null = null;

    for (const v of props.vars) {
      const i = text.indexOf(props.token(v.name), at);

      if (i >= 0 && (best < 0 || i < best)) {
        best = i;
        found = { name: v.name, value: v.value };
      }
    }
    if (best < 0 || !found) {
      out.push({ text: text.slice(at), name: '', value: '' });
      break;
    }
    if (best > at) {
      out.push({ text: text.slice(at, best), name: '', value: '' });
    }
    out.push({ text: props.token(found.name), name: found.name, value: found.value });
    at = best + props.token(found.name).length;
  }

  return out;
});

/* The box and its ghost scroll as one; the ghost is what paints the token's background. */
const ghost = ref<HTMLElement | null>(null);

function textareaEl(): HTMLTextAreaElement | null {
  const raw = boxEl.value;

  return raw instanceof HTMLTextAreaElement ? raw : (raw?.$el || null);
}

function syncGhost(): void {
  const box = textareaEl();

  if (box && ghost.value) {
    ghost.value.scrollTop = box.scrollTop;
    ghost.value.scrollLeft = box.scrollLeft;
  }
}

/** Put a variable where the cursor is, rather than at the end of whatever was typed. */
function insert(name: string) {
  const el = textareaEl();
  const text = props.token(name);

  if (!el) {
    draft.value += text;

    return;
  }
  const at = el.selectionStart ?? draft.value.length;
  const to = el.selectionEnd ?? at;

  draft.value = draft.value.slice(0, at) + text + draft.value.slice(to);
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(at + text.length, at + text.length);
  });
}

/*
 * Escape closes and Cmd/Ctrl+Enter sends, because this is a box you type in and both are what
 * a box you type in does. On the window: the modal around this is the host's, and the two
 * callers do not use the same one.
 */
function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    emit('close');
  }
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && draft.value.trim()) {
    emit('send', draft.value);
  }
}

onMounted(() => window.addEventListener('keydown', onKey));
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<template>
  <Stack gap="4">
    <UiBanner
      v-if="error"
      color="error"
      :label="error"
    />

    <Stack gap="2">
      <Row
        gap="2"
        align="center"
      >
        <UiHeading :level="4">
          The prompt
        </UiHeading>
        <UiBadge
          v-if="edited"
          tone="accent"
          size="xs"
        >
          edited here
        </UiBadge>
      </Row>
      <UiTextarea
        ref="boxEl"
        v-model="draft"
        mono
        :rows="6"
        :spellcheck="false"
        @scroll="syncGhost"
        @input="syncGhost"
      />

      <!-- The one mistake this editor can catch: a name that will never be filled in. -->
      <UiBanner
        v-if="unknown.length"
        color="warning"
      >
        {{ unknown.map((name) => token(name)).join(', ') }}
        {{ unknown.length === 1 ? 'matches no variable' : 'match no variables' }}, so
        {{ unknown.length === 1 ? 'it is' : 'they are' }} sent as written.
      </UiBanner>

      <UiHeading :level="4">
        What goes in
      </UiHeading>
      <Stack gap="1">
        <Row
          v-for="v in vars"
          :key="v.name"
          gap="2"
          align="center"
          wrap
        >
          <UiChip
            :selected="used.has(v.name)"
            size="xs"
            title="Put this where the cursor is"
            @click="insert(v.name)"
          >
            {{ token(v.name) }}
          </UiChip>
          <UiText size="sm">
            {{ v.value || '—' }}
          </UiText>
          <UiText
            size="sm"
            tone="muted"
          >
            {{ v.about }}
          </UiText>
        </Row>
      </Stack>

      <UiHeading :level="4">
        As it will be sent
      </UiHeading>
      <!-- The same marking, on the other side of the substitution: what each token became. -->
      <Box
        pad="2"
        bordered
        tone="sunk"
        radius="ctl"
        scroll="both"
      >
        <UiText
          as="div"
          size="sm"
          mono
        >
          <template
            v-for="(part, n) in segments"
            :key="n"
          ><UiBadge
            v-if="part.name"
            tone="accent"
            size="xs"
          >{{ part.value || '—' }}</UiBadge><template v-else>{{ part.text }}</template></template>
        </UiText>
      </Box>

      <Row
        gap="2"
        wrap
      >
        <UiButton
          variant="primary"
          size="small"
          :disabled="!!busy || !draft.trim()"
          @click="emit('send', draft)"
        >
          {{ busy === 'send' ? 'Sending…' : 'Send this now' }}
        </UiButton>
        <UiButton
          variant="secondary"
          size="small"
          :disabled="!!busy || !changed"
          @click="emit('save', draft)"
        >
          {{ busy === 'save' ? 'Saving…' : 'Save as what this button sends' }}
        </UiButton>
        <UiButton
          v-if="template !== shipped"
          variant="tertiary"
          size="small"
          :disabled="!!busy"
          @click="emit('reset')"
        >
          {{ busy === 'reset' ? 'Resetting…' : 'Back to the shipped prompt' }}
        </UiButton>
      </Row>
      <UiText
        as="p"
        size="xs"
        tone="muted"
      >
        Cmd/Ctrl + Enter sends. Escape closes. Saving holds for every workspace and everyone who opens one.
      </UiText>
    </Stack>

    <Stack
      v-if="skill"
      gap="2"
    >
      <Row
        gap="2"
        align="center"
      >
        <UiHeading :level="4">
          {{ skill }}/SKILL.md
        </UiHeading>
        <UiBadge
          v-if="skillOverridden"
          tone="accent"
          size="xs"
        >
          edited here
        </UiBadge>
      </Row>
      <UiTextarea
        v-model="skillDraft"
        mono
        :rows="10"
        :spellcheck="false"
      />
      <Row
        gap="2"
        wrap
      >
        <UiButton
          variant="secondary"
          size="small"
          :disabled="!!busy || skillDraft === skillContent"
          @click="emit('save-skill', skillDraft, false)"
        >
          Save to all workspaces
        </UiButton>
        <UiButton
          variant="primary"
          size="small"
          :disabled="!!busy || skillDraft === skillContent"
          @click="emit('save-skill', skillDraft, true)"
        >
          Save and commit
        </UiButton>
      </Row>
    </Stack>
  </Stack>
</template>
