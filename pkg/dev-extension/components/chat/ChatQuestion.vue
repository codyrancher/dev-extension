<script setup lang="ts">
/**
 * What the pane is asking, when it is asking something a text box cannot answer.
 *
 * Every dialog either CLI puts up, in one shape (ConversationDialog, written down for both CLIs'
 * readers in chat-dialog.mjs): a question with its answers, a review of them, a plan, a permission
 * with the command or the change it is about, the folder trust dialog, the login method select,
 * the rate-limit menu, a survey, the login flow. What goes back is keystrokes into the same pane,
 * which is why the options carry a `key`; the conversation decides which keys (choose), so a host
 * only passes a choice on. Rows that want words - an answer of one's own, "No, and tell Claude what
 * to do instead" - have a field of their own here and send their words with the choice.
 *
 * Its host draws it as the last of the history (a compact inline chat, which has none, above its
 * box), so the history is the one thing that scrolls: a long command or plan is drawn in full
 * rather than in a scroller of its own. The host follows it at the bottom and, read back, says a
 * question is waiting rather than moving the log.
 *
 * The drawer's ChatPane draws its card with this too, so there is one renderer for the dialog.
 */
import {
  computed, onBeforeUnmount, onMounted, ref, watch,
} from 'vue';
import { useNow } from '../../now';
import {
  Card, Row, Stack, StickyBar, UiButton, UiChip, UiCode, UiDisclosure, UiInput, UiLink, UiRichText, UiSplitButton, UiText,
} from '../../ui';
import { renderMarkdown } from '../../chat';
import { removalExtract, removalNotice } from '../../chat-dialog.mjs';
import type { ConversationDialog, DialogOption } from '../../chat-conversation';
import { askState, askedByItself } from '../../connect';
import { askAgentSignin, signinAsk } from '../../agent-signin';
import { signinCli, signinCopy } from '../../agent-signin.mjs';

const props = withDefaults(defineProps<{
  dialog: ConversationDialog;
  /** Who is asking, for the sentences here: "Claude", "Antigravity". */
  agent?: string;
  /** Who answers it, when this person only reads the conversation: the question is shown, with nothing to press. */
  waitsOn?: string;
}>(), { agent: 'the agent', waitsOn: '' });

const emit = defineEmits<{
  (e: 'choose', option: DialogOption | { key: string; action?: string; text?: string }): void;
  (e: 'next'): void;
  (e: 'code', text: string): void;
}>();

/** What each row that wants words starts with: nothing, or on a question gone back to, what it was answered with. */
const given = () => Object.fromEntries(props.dialog.options.filter((o) => o.input && o.text).map((o) => [o.key, String(o.text)]));
/** What has been typed into each row that wants words, by the row's key. */
const words = ref<Record<string, string>>(given());
const openPreview = ref('');
const wholeOpen = ref(false);
const now = useNow(1000);

const detail = computed(() => props.dialog.detail || null);
const safetyNotice = computed(() => (props.dialog.type === 'permission' && props.dialog.warning ? removalNotice(props.dialog.warning) : null));
const isSafetyCheck = computed(() => !!safetyNotice.value);
const safetyRemoval = computed(() => {
  if (!isSafetyCheck.value || !detail.value?.command) {
    return null;
  }
  if (detail.value.removalShort !== undefined || detail.value.removalNone !== undefined || detail.value.removalMore !== undefined || detail.value.removal) {
    return {
      short: Boolean(detail.value.removalShort),
      lines: String(detail.value.removal || ''),
      more:  Number(detail.value.removalMore || 0),
      none:  Boolean(detail.value.removalNone),
    };
  }

  return removalExtract(detail.value.command, props.dialog.warning || '');
});
const wholeCharCount = computed(() => {
  const cmd = detail.value?.command || '';
  const total = cmd.length + Number(detail.value?.truncatedChars || 0);

  return total.toLocaleString('en-US');
});

// A different question starts with what it was answered with, else nothing typed for it.
watch(() => `${ props.dialog.id || '' }:${ props.dialog.prompt }:${ props.dialog.warning || '' }`, () => {
  words.value = given();
  openPreview.value = '';
  wholeOpen.value = Boolean(safetyRemoval.value?.none);
}, { immediate: true });

const chips = computed(() => props.dialog.options.filter((o) => !(o.input && o.action)));
/** The answer that lets the agent go on, a permission's Allow or a plan's Approve: the likely press, and drawn so. */
const lead = computed(() => (['permission', 'plan'].includes(String(props.dialog.type)) && /^(allow|approve|yes)\b/i.test(chips.value[0]?.label || '') ? chips.value[0] : null));
/**
 * A question's answers, and any choices that come with what they mean, are rows of their own: a chip
 * with its description beside it ran off a phone's screen, and a question's own words are a sentence
 * to read, not a terminal's text.
 */
const listed = computed(() => props.dialog.kind !== 'review' && (props.dialog.type === 'question' || chips.value.some((o) => o.description)));

/**
 * A row's number, which its digit key picks while focus is in the card: the terminal's own digit, else, on a socket's
 * card (whose rows are keyed by their names), its place among the rows, as the terminal numbers them.
 */
function numberOf(option: DialogOption): string {
  if (['review', 'login', 'code', 'picker'].includes(props.dialog.kind)) {
    return '';
  }
  if (props.dialog.requestId) {
    const at = props.dialog.options.indexOf(option);

    return at >= 0 && at < 9 ? String(at + 1) : '';
  }

  return /^\d+$/.test(option.key) ? option.key : '';
}

/** What leads a row: its box in a multi-select, else its number. */
function mark(option: DialogOption): string {
  if (props.dialog.kind === 'review') {
    return '';
  }
  // A multi-select's box, whatever its rows are keyed by: a structured question keys them by their labels.
  if (props.dialog.press === 'toggle') {
    return option.selected ? '☑' : '☐';
  }

  return numberOf(option);
}

/**
 * A digit picks its row, as in the terminal, while focus is in the card and not in a box being typed into. A row that
 * wants words takes the focus into its box instead, where Enter sends them.
 */
function onKey(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;

  if (props.waitsOn || !/^[1-9]$/.test(event.key) || event.ctrlKey || event.metaKey || event.altKey || event.isComposing
    || (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable))) {
    return;
  }
  const option = props.dialog.options.find((o) => numberOf(o) === event.key);

  if (!option) {
    return;
  }
  event.preventDefault();
  if (option.input && option.action) {
    (event.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>(`[data-field="${ CSS.escape(option.key) }"] input`)?.focus();

    return;
  }
  emit('choose', option);
}

/** The card's name for a screen reader: who asks, and what it asks, or which tool it asks to run. */
const cardName = computed(() => {
  const d = props.dialog;
  const who = `${ props.agent.charAt(0).toUpperCase() }${ props.agent.slice(1) }`;

  if (d.type === 'permission') {
    if (safetyNotice.value?.isDelete) {
      return `${ who } asks to delete files`;
    }
    const tool = String(d.detail?.tool || (d.header && !/^(Permission|Safety check)$/.test(d.header) ? d.header : ''));

    return tool ? `${ who } asks to run ${ tool }` : `${ who } asks for permission`;
  }
  if (d.type === 'plan') {
    return `${ who } asks you to approve a plan`;
  }
  const what = String((d.kind === 'review' ? d.header : d.prompt || d.header) || '').replace(/\s+/g, ' ').trim();

  return what ? `${ who } asks: ${ what.length > 140 ? `${ what.slice(0, 139) }…` : what }` : `${ who } asks`;
});
const fields = computed(() => props.dialog.options.filter((o) => o.input && o.action));
/**
 * A structured review's answers, drawn as a step's bar is, Back then Submit answers (the face, where focus lands). The
 * terminal's review keeps its chips, in the order its own screen lists them.
 */
const reviewBar = computed(() => (props.dialog.kind === 'review' && props.dialog.stepped
  ? ['back', 'submit'].map((key) => chips.value.find((o) => o.key === key)).filter((o): o is DialogOption => !!o)
  : []));
/** The review's head: all of them only when every question has an answer. */
const reviewHead = computed(() => {
  const of = props.dialog.step?.of || 0;

  return props.dialog.unanswered ? `${ (props.dialog.answers || []).filter((a) => a.answer).length } of ${ of } answered` : `All ${ of } answered`;
});
const previews = computed(() => props.dialog.options.filter((o) => o.preview));
/** The card's tone, which its answer row's ground is too while that row is stuck. */
const tone = computed(() => (props.dialog.type === 'permission' && props.dialog.warning ? 'warning' : 'accent'));
/** Whether there is an answer row to hold at the bottom: what the template under it draws, any of it. */
const answering = computed(() => !props.waitsOn && !!(props.dialog.next || fields.value.length || props.dialog.kind === 'picker'
  || (!listed.value && chips.value.length) || (!chips.value.length && props.dialog.kind === 'options')));

/** The countdown the CLI is running, counted down here from when it was read. */
const left = computed(() => {
  const c = props.dialog.countdown;

  if (!c) {
    return '';
  }
  const seconds = Math.max(0, Math.round(c.seconds - (now.value - c.readAt) / 1000));

  return seconds ? `${ Math.floor(seconds / 60) }:${ String(seconds % 60).padStart(2, '0') }` : 'any moment';
});

/** A plan from claude's own record is its markdown, drawn as a reply is; one read off the terminal's screen is its text. */
const planHtml = computed(() => (props.dialog.type === 'plan' && !props.dialog.fromPane && props.dialog.prompt ? renderMarkdown(props.dialog.prompt) : ''));

/** What a row's box asks for: a No's words, or an answer of one's own. */
function placeholder(option: DialogOption): string {
  if (option.action !== 'deny') {
    return 'Your answer';
  }

  return props.dialog.type === 'plan' ? 'What should change? (optional)' : 'What should it do instead? (optional)';
}

const hint = computed(() => {
  if (props.waitsOn) {
    return props.waitsOn === 'nobody' ? '' : `Waiting for ${ props.waitsOn } to answer.`;
  }
  switch (props.dialog.reply) {
  case 'feedback': return 'Or type below what should change and send it.';
  case 'clarify': return props.dialog.press === 'toggle'
    ? `Tick every answer that applies, then ${ props.dialog.next || 'Submit' }. Or type below to talk it over instead: the question closes and ${ props.agent } gets your message.`
    : `Or type below to talk it over instead: the question closes and ${ props.agent } gets your message.`;
  case 'other': return 'Or type below: what you send is your answer.';
  case 'dismiss': return 'Sending a message dismisses this first.';
  default:
    if (props.dialog.kind === 'login' || props.dialog.kind === 'code') {
      return '';
    }
    // A structured chat has no terminal behind its card: a message waits on the socket until the answer goes.
    if (props.dialog.requestId) {
      const waits = props.dialog.type === 'permission' ? 'A message typed below waits until you allow or deny this.'
        : props.dialog.type === 'plan' ? 'A message typed below waits until you approve or keep planning.' : 'A message typed below waits until you answer this.';

      return props.dialog.press === 'toggle' ? `Tick every answer that applies, then ${ props.dialog.next || 'Submit' }. ${ waits }` : waits;
    }

    return 'A message typed below waits until this is answered: Enter in the terminal would answer it.';
  }
});

function chooseWith(option: DialogOption): void {
  const text = String(words.value[option.key] || '').trim();

  if (!text && option.action === 'other') {
    return;
  }
  emit('choose', { ...option, text });
  words.value = { ...words.value, [option.key]: '' };
}

/** How long the CLI gets to take a code before the sheet says it was not accepted. */
const SIGNIN_WAIT_MS = 30_000;
/** Settled when the CLI's sign-in prompt goes away (signed in), or is still there after a code was sent. */
let signinWaiter: ((state: string) => void) | null = null;

watch(() => props.dialog.kind, (kind) => {
  if (kind !== 'login' && kind !== 'code') {
    signinWaiter?.('ok');
  }
});

/** Antigravity was asked for its sign-in page, which is not up yet. */
const bringing = ref(false);
/** The CLI this login or code prompt belongs to ('claude' or 'agy'), or '' for any other dialog. */
const loginCli = computed(() => (!props.waitsOn && (props.dialog.kind === 'login' || props.dialog.kind === 'code') ? signinCli(props.dialog.cli) : ''));
const loginTitle = computed(() => signinCopy(loginCli.value).title);

/*
 * The first agent start that meets Claude Code's sign-in opens the sheet by itself (onboarding P3, 3.2), for whoever is
 * looking at the conversation, administrator or not: the sign-in is the CLI's own exchange in this pane. Once per
 * prompt, and never over another ask, nor for Antigravity before its page is up (its `authenticating` state passes by
 * itself on a wake); the card's button stays for a second try.
 */
function signInByItself(): void {
  const key = props.dialog.url || `${ props.dialog.id || '' }:${ props.dialog.kind }`;

  if (loginCli.value && (loginCli.value === 'claude' || props.dialog.url) && !askedByItself.has(key) && !askState.open && !signinAsk.open) {
    askedByItself.add(key);
    signIn();
  }
}
onMounted(signInByItself);
/** Antigravity's page comes up on a press of its select, in the card that is already drawn. */
watch(() => props.dialog.url, (url) => {
  if (url && loginCli.value === 'agy') {
    bringing.value = false;
    signInByItself();
  }
});
onBeforeUnmount(() => {
  // The card goes when the prompt does: the CLI took the code.
  signinWaiter?.('ok');
});

/**
 * The CLI's sign-in, asked in the one sheet (agent-signin.ts): the code goes into a masked field there, never into
 * a message, and the sheet hands it to this pane's waiting CLI and waits for its prompt to go away. A prompt whose
 * page could not be read gets a sign-in of the sheet's own.
 */
async function signIn(): Promise<void> {
  if (loginCli.value === 'agy' && !props.dialog.url) {
    // At its login select: its page first, which opens the sheet on this pane (the watch above).
    bringing.value = true;
    setTimeout(() => {
      bringing.value = false;
    }, SIGNIN_WAIT_MS);
    emit('choose', { key: 'signin', action: 'signin' });

    return;
  }
  await askAgentSignin({
    url:    props.dialog.url || '',
    submit: (text: string) => new Promise((resolve) => {
      const timer = setTimeout(() => {
        signinWaiter = null;
        resolve({ state: 'refused' });
      }, SIGNIN_WAIT_MS);

      signinWaiter = (state: string) => {
        clearTimeout(timer);
        signinWaiter = null;
        resolve({ state });
      };
      emit('code', text);
    }),
  }, { cli: loginCli.value });
}
</script>

<template>
  <Card
    as="section"
    :tone="tone"
    pad="3"
    gap="2"
    role="group"
    :aria-label="cardName"
    data-testid="chat-dialog"
    :data-dialog-type="dialog.type || dialog.kind"
    @keydown="onKey"
  >
    <UiText
      v-if="dialog.asker"
      size="xs"
      tone="muted"
      data-testid="chat-dialog-asker"
    >
      The “{{ dialog.asker }}” server asks
    </UiText>
    <template v-if="isSafetyCheck && safetyNotice">
      <UiText
        size="sm"
        weight="semibold"
        data-testid="chat-dialog-safety-heading"
      >
        {{ safetyNotice.heading }}
      </UiText>
      <UiText
        v-if="detail && detail.agent"
        size="xs"
        tone="muted"
        data-testid="chat-dialog-subagent"
      >
        Asked by a subagent: {{ detail.agent }}
      </UiText>
      <UiText
        as="p"
        size="sm"
        tone="attention"
        data-testid="chat-dialog-safety-reason"
      >
        {{ safetyNotice.sentence }}
      </UiText>
      <UiCode
        v-if="detail && detail.command && safetyRemoval && safetyRemoval.short"
        block
        wrap
        :copy="detail.command"
        copy-label="Copy command"
        max-height="260px"
        data-testid="chat-dialog-removal"
      >
        {{ detail.command }}
      </UiCode>
      <UiCode
        v-else-if="safetyRemoval && safetyRemoval.lines"
        block
        wrap
        max-height="260px"
        data-testid="chat-dialog-removal"
      >
        {{ safetyRemoval.lines }}
      </UiCode>
      <UiText
        v-if="safetyRemoval && safetyRemoval.more > 0"
        size="xs"
        tone="attention"
        data-testid="chat-dialog-removal-more"
      >
        {{ safetyRemoval.more }} more {{ safetyRemoval.more === 1 ? 'delete is' : 'deletes are' }} in the whole command.
      </UiText>
      <UiText
        v-if="safetyRemoval && safetyRemoval.none"
        size="xs"
        tone="attention"
        data-testid="chat-dialog-removal-none"
      >
        The delete couldn't be picked out. Read the whole command.
      </UiText>
      <UiText
        v-if="detail && detail.description"
        size="xs"
        tone="muted"
        data-testid="chat-dialog-description"
      >
        {{ detail.description }}
      </UiText>
      <UiDisclosure
        v-if="detail && detail.command && (!safetyRemoval || !safetyRemoval.short)"
        row
        :open="wholeOpen"
        data-testid="chat-dialog-whole"
        @toggle="wholeOpen = !wholeOpen"
      >
        <template #summary>
          <UiText
            size="xs"
            tone="muted"
          >
            The whole command, {{ wholeCharCount }} characters
          </UiText>
        </template>
        <Stack gap="1">
          <UiCode
            block
            wrap
            :copy="detail.command"
            copy-label="Copy command"
            max-height="260px"
            data-testid="chat-dialog-detail"
          >
            {{ detail.command }}
          </UiCode>
          <UiText
            v-if="detail.truncatedChars && detail.truncatedChars > 0"
            size="xs"
            tone="attention"
            data-testid="chat-dialog-truncated"
          >
            The last {{ detail.truncatedChars.toLocaleString('en-US') }} characters are not here.
          </UiText>
          <UiText
            size="xs"
            tone="muted"
            data-testid="chat-dialog-claude-says"
          >
            Claude Code says: {{ safetyNotice.raw }}
          </UiText>
        </Stack>
      </UiDisclosure>
    </template>

    <template v-else>
      <Row
        v-if="dialog.header || dialog.step"
        gap="2"
        align="baseline"
        wrap
      >
        <UiText
          v-if="dialog.step"
          size="sm"
          tone="muted"
        >
          {{ dialog.kind === 'review' ? reviewHead : `Question ${ dialog.step.at } of ${ dialog.step.of }` }}
        </UiText>
        <UiText
          v-if="dialog.header"
          size="sm"
          weight="semibold"
        >
          {{ dialog.header }}
        </UiText>
      </Row>

      <UiText
        v-if="dialog.warning"
        as="p"
        size="sm"
        tone="attention"
      >
        {{ dialog.warning }}
      </UiText>

      <!-- What a permission is about: the command, the change, the address - read from claude's own record. -->
      <Stack
        v-if="detail && (detail.command || detail.diff || detail.url || detail.path || detail.agent)"
        gap="1"
        data-testid="chat-dialog-detail"
      >
        <UiText
          v-if="detail.agent"
          size="xs"
          tone="muted"
        >
          Asked by a subagent: {{ detail.agent }}
        </UiText>
        <UiText
          v-if="detail.path"
          size="sm"
          mono
        >
          {{ detail.path }}
        </UiText>
        <UiLink
          v-if="detail.url"
          :href="detail.url"
          external
        >
          {{ detail.url }}
        </UiLink>
        <UiCode
          v-if="detail.command"
          block
          wrap
          :copy="detail.command"
          copy-label="Copy command"
        >
          {{ detail.command }}
        </UiCode>
        <UiCode
          v-if="detail.diff"
          block
          wrap
        >
          {{ detail.diff }}
        </UiCode>
        <UiText
          v-if="detail.description"
          size="xs"
          tone="muted"
        >
          {{ detail.description }}
        </UiText>
        <UiText
          v-if="detail.scrolled"
          size="xs"
          tone="attention"
        >
          Only the end of this is on the terminal's screen; open the terminal to read all of it.
        </UiText>
      </Stack>
    </template>

    <UiText
      v-if="dialog.type === 'plan' && dialog.detail && dialog.detail.scrolled"
      as="p"
      size="xs"
      tone="attention"
    >
      Only the end of the plan is on the terminal's screen; open the terminal to read all of it.
    </UiText>
    <UiText
      v-if="dialog.countdown"
      as="p"
      size="xs"
      tone="attention"
      data-testid="chat-dialog-countdown"
    >
      {{ dialog.countdown.text }}: {{ left }}
    </UiText>

    <UiText
      v-if="dialog.prompt && dialog.type === 'permission' && !isSafetyCheck"
      size="sm"
      weight="semibold"
    >
      {{ dialog.prompt }}
    </UiText>
    <UiText
      v-else-if="dialog.prompt && dialog.type === 'question'"
      as="p"
      size="sm"
      data-testid="chat-dialog-prompt"
    >
      {{ dialog.prompt }}
    </UiText>
    <UiRichText
      v-else-if="planHtml"
      :html="planHtml"
      transcript
      data-testid="chat-dialog-plan"
    />
    <UiCode
      v-else-if="dialog.prompt && !isSafetyCheck"
      block
      wrap
    >
      {{ dialog.prompt }}
    </UiCode>

    <UiText
      v-if="dialog.note"
      as="p"
      size="xs"
      tone="muted"
      data-testid="chat-dialog-note"
    >
      {{ dialog.note }}
    </UiText>

    <!-- The review screen after the last of several questions: what goes back, then Submit. -->
    <Stack
      v-if="dialog.kind === 'review'"
      gap="2"
    >
      <Stack
        v-for="(a, i) in dialog.answers"
        :key="i"
        gap="1"
      >
        <UiText
          size="sm"
          tone="muted"
        >
          {{ a.question }}
        </UiText>
        <UiText
          size="sm"
          weight="semibold"
        >
          {{ a.answer || (dialog.requestId ? 'Not answered.' : 'answered in the terminal') }}
        </UiText>
      </Stack>
    </Stack>

    <Stack
      v-if="listed && chips.length"
      gap="2"
      role="group"
      :aria-label="dialog.press === 'toggle' ? 'Answers: tick any that apply' : 'Answers'"
    >
      <Card
        v-for="option in chips"
        :key="option.key"
        as="button"
        type="button"
        row
        interactive
        tone="raised"
        pad="2"
        gap="2"
        :selected="!!option.selected"
        :disabled="!!waitsOn"
        :aria-pressed="dialog.press === 'toggle' ? String(!!option.selected) : undefined"
        :aria-current="dialog.stepped && dialog.press !== 'toggle' && option.selected ? 'true' : undefined"
        :aria-keyshortcuts="numberOf(option) || undefined"
        data-testid="chat-dialog-option"
        @click="emit('choose', option)"
      >
        <UiText
          v-if="mark(option)"
          size="sm"
          tone="muted"
          mono
        >
          {{ mark(option) }}
        </UiText>
        <Stack gap="1">
          <UiText
            size="sm"
            weight="semibold"
          >
            {{ option.label }}
          </UiText>
          <UiText
            v-if="option.description"
            size="xs"
            tone="muted"
          >
            {{ option.description }}
          </UiText>
        </Stack>
      </Card>
    </Stack>
    <!-- Each answer's preview, which is what a preview question is asking about: read above its answers, not held with them. -->
    <Stack
      v-if="previews.length"
      gap="1"
    >
      <UiDisclosure
        v-for="option in previews"
        :key="`preview-${ option.key }`"
        :open="openPreview === option.key"
        @toggle="openPreview = openPreview === option.key ? '' : option.key"
      >
        <template #summary>
          <UiText
            size="xs"
            tone="muted"
          >
            Preview: {{ option.label }}
          </UiText>
        </template>
        <UiCode
          block
          wrap
        >
          {{ option.preview }}
        </UiCode>
      </UiDisclosure>
    </Stack>
    <!--
      The answers, held at the bottom of the view while the card is in it: a card taller than the view is shown from
      its top, and its long command or plan scrolls under them (spec QH2). Its own scroller is the history's.
    -->
    <StickyBar
      v-if="answering"
      edge="bottom"
      :tone="tone"
      data-testid="chat-dialog-answers"
    >
      <Stack gap="2">
        <Row
          v-if="!listed && !reviewBar.length && (chips.length || dialog.next)"
          gap="2"
          wrap
        >
          <UiChip
            v-for="option in chips"
            :key="option.key"
            size="md"
            :solid="option === lead"
            :selected="!!option.selected"
            :title="option.description || ''"
            :aria-pressed="dialog.press === 'toggle' ? String(option.selected) : undefined"
            :aria-keyshortcuts="numberOf(option) || undefined"
            data-testid="chat-dialog-option"
            @click="emit('choose', option)"
          >
            <UiText
              v-if="mark(option)"
              size="xs"
              :tone="option === lead ? 'default' : 'muted'"
              mono
            >
              {{ mark(option) }}
            </UiText>
            <UiText size="sm">
              {{ option.label }}
            </UiText>
            <UiText
              v-if="option.description"
              size="xs"
              :tone="option === lead ? 'default' : 'muted'"
            >
              {{ option.description }}
            </UiText>
          </UiChip>
          <UiChip
            v-if="dialog.next"
            size="md"
            tone="accent"
            @click="emit('next')"
          >
            {{ dialog.next }} →
          </UiChip>
        </Row>
        <UiText
          v-else-if="!chips.length && !dialog.next && dialog.kind === 'options' && !fields.length"
          as="p"
          size="xs"
          tone="muted"
        >
          The choices are in the terminal; they show here once they are on its screen.
        </UiText>

        <!-- Rows that want words: an answer of one's own, a "no" with what to do instead. Wrapped, the button is at the right. -->
        <Row
          v-for="option in fields"
          :key="`field-${ option.key }`"
          gap="2"
          align="center"
          justify="end"
          wrap
          :data-field="option.key"
        >
          <!-- The number and its box on one line, as a row's number is with its answer: the box alone fills a line. -->
          <Row
            gap="2"
            fill
          >
            <UiText
              v-if="numberOf(option)"
              size="xs"
              tone="muted"
              mono
            >
              {{ numberOf(option) }}
            </UiText>
            <UiInput
              v-model="words[option.key]"
              type="text"
              :placeholder="placeholder(option)"
              :aria-label="option.label"
              @keydown.enter.prevent="chooseWith(option)"
            />
          </Row>
          <UiChip
            size="md"
            :solid="option.action !== 'deny'"
            :disabled="option.action === 'other' && !String(words[option.key] || '').trim()"
            data-testid="chat-dialog-field"
            @click="chooseWith(option)"
          >
            {{ option.action === 'other' ? 'Answer' : option.label }}
          </UiChip>
        </Row>

        <!-- What moves the card on, after its answers: Back, then Next, or on a structured review Back, then Submit answers. -->
        <Row
          v-if="reviewBar.length || (listed && (dialog.next || dialog.back))"
          justify="end"
          gap="2"
        >
          <UiButton
            v-for="option in reviewBar"
            :key="option.key"
            :variant="option.key === 'submit' ? 'primary' : 'secondary'"
            size="small"
            data-testid="chat-dialog-option"
            :data-card-face="option.key === 'submit' ? '' : undefined"
            @click="emit('choose', option)"
          >
            {{ option.label }}
          </UiButton>
          <!-- The question before this one, with what it was answered with. -->
          <UiButton
            v-if="dialog.back"
            variant="secondary"
            size="small"
            data-testid="chat-dialog-back"
            @click="emit('choose', { key: 'back', action: 'back' })"
          >
            Back
          </UiButton>
          <UiButton
            v-if="dialog.next"
            variant="primary"
            size="small"
            data-testid="chat-dialog-next"
            @click="emit('next')"
          >
            {{ dialog.next }}
          </UiButton>
        </Row>

        <Row
          v-if="dialog.kind === 'picker'"
          gap="2"
          align="center"
        >
          <UiChip
            size="md"
            title="Send Escape to close it"
            @click="emit('choose', { key: 'escape', action: 'escape' })"
          >
            Escape
          </UiChip>
        </Row>
      </Stack>
    </StickyBar>

    <UiText
      v-if="hint"
      as="p"
      size="xs"
      tone="muted"
    >
      {{ hint }}
    </UiText>

    <Row
      v-if="loginCli"
      gap="2"
      align="center"
      wrap
    >
      <!-- The code is pasted into the sign-in sheet's masked field, never typed here as text (P3, S-3). -->
      <UiSplitButton
        variant="primary"
        :options="[{ id: 'signin', label: loginTitle }]"
        value="signin"
        :label="loginTitle"
        :busy="bringing"
        testid="chat-signin"
        @pick="signIn"
      >
        {{ loginTitle }}
      </UiSplitButton>
    </Row>
  </Card>
</template>
