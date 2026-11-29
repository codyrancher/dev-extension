<script setup lang="ts">
/**
 * What changed, as a thing you can read rather than a number you have to trust.
 *
 * A tree of the files on the left - folded the way a project folds, with what each file gained
 * and lost - and that file's diff on the right.
 *
 * The lines are the point: pick one, or shift-pick a run of them, and ask about exactly that.
 * The question stays anchored under the code it is about, so a file you come back to still shows
 * what you already asked - which is the difference between a review you can do in passes and one
 * you have to do in one sitting.
 *
 * Where the answer goes is the one thing this does differently from the prototype it comes from.
 * There, the agent replied inline. Here the question goes to the conversation along the bottom of
 * the view, because that is this product's one conversation and an answer that landed inside a
 * card would be an answer you could not find again once the card was dealt. What stays under the
 * lines is the question and the fact that it was asked.
 */
import { computed, nextTick, ref, watch, onBeforeUnmount, onMounted } from 'vue';
import type { CardFile, CardComment } from '../../focus-artifacts';
import type { DiffLine } from '../../focus-review';
import {
  Box, Card, Divider, Row, Spacer, SplitLayout, Stack, UiBadge, UiButton, UiChip, UiInput, UiText,
} from '../../ui';
import AppButton from './AppButton.vue';
import AppIcon from '../icons/AppIcon.vue';
import CodeView from '../code/CodeView.vue';
import { fromDiffLines, highlighted } from '../code/rows';
import InlineChat from '../chat/InlineChat.vue';
import Markdown from './Markdown.vue';
import { isNarrow, onNarrowChange } from '../../design/narrow';
import { listConversations, conversationHandle, paneCommand } from '../../conversations';
import { requestWorkspace } from '../../workspace-service';
import { startAgentSession, queueSessionPrompt, stageSessionContext } from '../../agent';
import { focusConversation } from '../../chat-focus';
import type { ConversationOrigin } from '../../agent';
import { requireSetup } from '../../setup-status';
import { linesPrompt, discussPrompt, quietContext } from '../../reviews';

const props = withDefaults(defineProps<{
  files: CardFile[];
  /** The workspace whose agent answers questions about this change. */
  workspace?: string;
  /** The pull request, when there is one, so the question names it. */
  pr?: number;
  /** False on a card that is not on top: its conversations read nothing. */
  live?: boolean;
  /**
   * Every comment on this change: the ones already on the pull request and the agent's own,
   * still waiting for your pass. Both, because while reading a diff the question is "has
   * anything been said about this line", and who said it is the second question.
   */
  comments?: CardComment[];
  busy?: boolean;
}>(), { busy: false, workspace: '', pr: 0, live: true, comments: () => [] });

const emit = defineEmits<{
  (e: 'ask', value: { path: string; label: string; code: string; text: string }): void;
  (e: 'expand', value: { path: string; mark: [number, number] }): void;
}>();

/** A question that has been sent, kept under the lines it was about. */
interface CodeThread {
  id: string;
  path: string;
  hunk: number;
  from: number;
  to: number;
  label: string;
  text: string;
  /**
   * The conversation this question has, which is its own.
   *
   * Asking used to hand the question to whatever thread the deck's bar was on, and leave a note
   * under the lines saying "sent to the conversation below" - so the answer was somewhere else
   * on the page, mixed in with whatever had been asked about the card before it. A question
   * about four lines of a diff is its own subject; it gets its own thread, named for the lines,
   * and the thread is drawn where the question was asked.
   */
  session: string;
  /** While the conversation is being found or made. */
  opening: boolean;
  error: string;
}

/**
 * The file this opens on: the one with the most changed lines in it.
 *
 * It opened on whichever file GitHub happened to send first, which on a 66-file pull request is
 * a lockfile or a snapshot about half the time - so the first thing a reviewer saw was the one
 * file nobody reads, and the first thing they did was go and find the big one. Churn is the
 * closest thing there is to "where the change actually is", and it costs a sort.
 */
const biggest = (files: CardFile[]) => [...files]
  .sort((a, b) => (b.added + b.removed) - (a.added + a.removed))[0]?.path ?? '';

const openPath = ref(biggest(props.files));

// A different task's files, so the file that was open is not a file any more.
watch(() => props.files, (files) => {
  if (!files.some((entry) => entry.path === openPath.value)) {
    openPath.value = biggest(files);
    phoneLines.value = PHONE_LINES;
    pick.value = null;
    threads.value = [];
  }
});
const folded = ref<Record<string, boolean>>({});
const pick = ref<{ hunk: number; range: [number, number] } | null>(null);
const question = ref('');
const threads = ref<CodeThread[]>([]);

/* ── What has been said about this change ─────────────────────────────────────────────────── */

/** Comments by the file they are on, newest-line last, so the tree can mark a file at a glance. */
const commentsByPath = computed(() => {
  const out = new Map<string, CardComment[]>();

  for (const comment of props.comments || []) {
    if (!comment.path) {
      continue;
    }
    const list = out.get(comment.path) || [];

    list.push(comment);
    out.set(comment.path, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => (a.line || 0) - (b.line || 0));
  }

  return out;
});

const commentsOn = (path: string) => commentsByPath.value.get(path) || [];

/*
 * The conversations already started about this change, by file.
 *
 * Starting a new one each time is right for asking; it would be wrong for *finding*, and this
 * is the other half of that trade. Every conversation a card opened about a file carries the
 * file's name at the front of its title - that is the one convention `discuss` and `ask` have
 * always followed - so the workspace's own list is enough to say which belong where, with no
 * second store to keep in step.
 *
 * Matched on the base name, because that is what the title holds: two files called `index.ts`
 * in different directories would share a bubble. Worth it against carrying a path through a
 * title that has eighty characters to live in, and the conversation names itself when opened.
 */
const priorTalks = ref<{ id: string; title: string }[]>([]);

async function readPriorTalks(): Promise<void> {
  if (!props.workspace) {
    priorTalks.value = [];

    return;
  }
  priorTalks.value = (await listConversations(props.workspace).catch(() => [])) as { id: string; title: string }[];
}

const talksOn = (path: string) => {
  const name = path.split('/').pop() || '';

  return name ? priorTalks.value.filter((one) => String(one.title || '').startsWith(name)) : [];
};

/** A conversation reopened from the tree, read rather than restarted. */
const reading = ref<{ id: string; title: string } | null>(null);
const elOf = (v: unknown): HTMLElement | null => ((v as { $el?: HTMLElement } | null)?.$el ?? (v as HTMLElement | null)) || null;
const readBox = ref<HTMLElement | null>(null);

/**
 * Open a conversation started here, and go to it.
 *
 * Setting the ref was the whole of this, which opened it and left you where you were. It is
 * inserted above the hunks - that is where it belongs, because the reason to go back to it is to
 * check it against the code it was about - so on a diff scrolled anywhere at all it opened off
 * the top of the pane and nothing appeared to happen. Pressing the row again closes it, as
 * before. At the top rather than centred: a conversation is taller than half the pane.
 */
function readTalk(talk: { id: string; title: string }): void {
  reading.value = reading.value?.id === talk.id ? null : talk;

  if (reading.value) {
    nextTick(() => showInPane(elOf(readBox.value), 'top'));
  }
}

onMounted(readPriorTalks);
/* Re-read when a conversation is started here, so the bubble counts it without a reload. */
watch(() => props.workspace, readPriorTalks);

/** The open file's comments, listed under its row in the tree. */
const hereComments = computed(() => commentsOn(openPath.value));

/**
 * The comments anchored to one drawn row.
 *
 * A review comment names a line in the file; a row knows which line it is (`new` on the diff
 * line). Anything whose line is not in a hunk that was loaded has nowhere to sit - it is still
 * listed in the tree, where it can at least be read.
 */
function commentsAt(hunkIndex: number, rowIndex: number): CardComment[] {
  const line = file.value?.hunks?.[hunkIndex]?.lines?.[rowIndex]?.new;

  if (!line) {
    return [];
  }

  return hereComments.value.filter((comment) => comment.line === line);
}

/**
 * The comments on one line, as the exchange they are.
 *
 * Two people on line 636 is a reply, not two remarks that happen to share a number - and drawn
 * as siblings that is exactly what it looked like. The first is the thread; everything after it
 * answers it, which is worth showing with an indent and a line rather than leaving to be
 * inferred from the order and the names.
 */
const threadsOn = (hunkIndex: number, rowIndex: number) => {
  const list = commentsAt(hunkIndex, rowIndex);

  return list.length ? [{ line: list[0].line, comments: list }] : [];
};

/** The open file's comments as threads, one per line, for the list in the tree. */
const hereThreads = computed(() => {
  const byLine = new Map<number, CardComment[]>();

  for (const comment of hereComments.value) {
    const line = comment.line || 0;

    byLine.set(line, [...(byLine.get(line) || []), comment]);
  }

  return [...byLine.entries()].sort((a, b) => a[0] - b[0]).map(([line, comments]) => ({ line, comments }));
});

/**
 * Talking about one comment, in a conversation of its own.
 *
 * Keyed by the comment rather than by the lines, because that is the subject: two comments on
 * the same line are two conversations, and coming back to either opens what was said about it.
 */
const talking = ref<Record<string, { session: string; opening: boolean; error: string }>>({});

async function discuss(comment: CardComment): Promise<void> {
  const id = String(comment.id);

  if (talking.value[id]) {
    return;
  }
  talking.value = { ...talking.value, [id]: { session: '', opening: true, error: '' } };
  const set = (fields: Partial<{ session: string; opening: boolean; error: string }>) => {
    talking.value = { ...talking.value, [id]: { ...talking.value[id], ...fields } };
  };

  try {
    const who = comment.pending ? 'your note' : comment.author;
    const title = `${ comment.path.split('/').pop() }${ comment.line ? ` line ${ comment.line }` : '' } · ${ who }`;
    const conversation = await conversationFor(title);
    /*
     * Two prompts, because the comment is not always yours to change. `discussPrompt` tells the
     * agent how to reword or drop the comment, which is right for one of your own that has not
     * been sent and quite wrong for somebody else's: nobody wants an agent helpfully editing a
     * reviewer's words.
     */
    /*
     * Given quietly (stageSessionContext): the chat opens on nothing, the first thing in it is
     * what the person asks, and this goes to the agent with that.
     */
    const context = comment.pending && props.pr
      ? discussPrompt(props.pr, {
        id: comment.id, body: comment.body, path: comment.path, line: comment.line,
      }, '', undefined, 'local', true)
      : quietContext([
        `The user is reading ${ props.pr ? `${ DEFAULT_REPO } PR #${ props.pr }` : 'a change' } and wants to talk about a review comment`,
        `${ comment.mine ? 'they' : comment.author } left on ${ comment.path }${ comment.line ? ` line ${ comment.line }` : '' }:`,
        `\n\n"${ String(comment.body).replace(/\s+/g, ' ').slice(0, 600) }"\n\n`,
        'Read that part of the change when they ask: whether the comment holds up, what it would take to address it, and anything it misses.',
        'This is somebody else\'s comment: discuss it, do not edit or resolve it.',
        'Answer what they say.',
      ].join(' '));

    // By id, not through `attach`: the no-workspace branch of `conversationFor` returns
    // `{ session: id }` with no `id` on it.
    await stageSessionContext(conversation.id, context).catch(() => queueSessionPrompt(conversation.id, context)).catch(() => {});
    set({ session: conversation.id });
    focusConversation(conversation.id);
  } catch (e) {
    set({ error: (e as Error)?.message || String(e) });
  } finally {
    set({ opening: false });
  }
}

/**
 * Every line this file's loaded hunks actually draw.
 *
 * A pull request's patch is hunks, not the file - so a comment on line 1528 of a file whose
 * diff touches 205-213 has no row to sit on. It was listed in the tree and drawn nowhere, and
 * pressing it scrolled to nothing at all, which is worse than not offering the press.
 */
const drawnLines = computed(() => {
  const out = new Set<number>();

  for (const hunk of file.value?.hunks || []) {
    for (const line of hunk.lines || []) {
      if (line.new) {
        out.add(line.new);
      }
    }
  }

  return out;
});

/** The threads with nowhere in the diff to go, drawn under it rather than lost. */
const elsewhere = computed(() => hereThreads.value.filter((t) => !t.line || !drawnLines.value.has(t.line)));

/**
 * Scroll one thing into view *inside the diff*, and nowhere else.
 *
 * `scrollIntoView` walks every scrollable ancestor, so asking for a comment moved the diff pane,
 * the card body and the page itself - which on a deck that is a fixed stack of cards left the
 * viewport somewhere it cannot scroll back from. This finds the first scrollable box between
 * the element and this component and moves only that one.
 */
function showInPane(el: HTMLElement | null | undefined, place: 'middle' | 'top' = 'middle'): void {
  if (!el) {
    return;
  }
  let box: HTMLElement | null = el.parentElement;
  // On a phone the diff does not scroll by itself; the card around it does. See design/mobile.css.
  const end = isNarrow() ? null : elOf(root.value);

  while (box && box !== end) {
    const scrolls = box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY);

    if (scrolls) {
      break;
    }
    box = box.parentElement;
  }
  if (!box || box === elOf(root.value)) {
    return;
  }
  // Its offset within that box, less half the box, so it lands in the middle of what is visible.
  const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  /*
   * Centred for a comment, which is a line or two; at the top for a conversation, which is not.
   *
   * Centring something taller than half the pane puts its own first line above the fold, so the
   * thing you asked to read opens scrolled past its beginning.
   */
  const offset = place === 'top' ? 8 : (box.clientHeight / 2) - (el.clientHeight / 2);

  box.scrollTo({ top: Math.max(0, top - offset), behavior: 'smooth' });
}

/** Bring one into view, from the list in the tree. */
function showComment(comment: CardComment): void {
  if (comment.path !== openPath.value) {
    open(comment.path);
  }
  phoneLines.value = Infinity;
  nextTick(() => {
    showInPane(elOf(root.value)?.querySelector(`[data-comment="${ comment.id }"]`) as HTMLElement | null);
  });
}

/** The question people ask of a run of lines most often, as a button. */
const SUMMARISE = 'In one or two lines, what do these lines do?';

/** Offered inside a thread that is already open, for the next question rather than the first. */
const SHORTCUTS = [
  { label: 'Summarise', prompt: SUMMARISE },
  { label: 'Why?', prompt: 'Why is this written this way rather than the obvious alternative?' },
  { label: 'Risks', prompt: 'What could go wrong with this, and what is not covered by a test?' },
];

const root = ref<HTMLElement>();

const file = computed(() => props.files.find((f) => f.path === openPath.value) ?? props.files[0]);

/**
 * The diff in steps, on a phone.
 *
 * It is part of the card's one scroll there, and the file this opens on is the biggest by
 * definition, so one generated file was a card 30,000px tall. Prefixes of the real hunks, so a
 * hunk's and a row's index still mean what they mean to the threads and the picked lines.
 */
const PHONE_LINES = 120;
const phoneLines = ref(PHONE_LINES);

// A ref because `shownHunks` caches: a plain `isNarrow()` in there would not see a phone turned.
const narrow = ref(isNarrow());
let stopNarrow = () => {};

onMounted(() => {
  stopNarrow = onNarrowChange((now) => {
    narrow.value = now;
  });
});
onBeforeUnmount(() => stopNarrow());

const shownHunks = computed(() => {
  const hunks = file.value?.hunks || [];

  if (!narrow.value) {
    return hunks;
  }
  let left = phoneLines.value;
  const shown: typeof hunks = [];

  for (const hunk of hunks) {
    if (left <= 0) {
      break;
    }
    shown.push(hunk.lines.length > left ? { ...hunk, lines: hunk.lines.slice(0, left) } : hunk);
    left -= hunk.lines.length;
  }

  return shown;
});

const linesNotShown = computed(() => {
  const count = (hunks: { lines: unknown[] }[]) => hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);

  return count(file.value?.hunks || []) - count(shownHunks.value);
});

/** The tree: one entry per directory, biggest change first, for the reason `biggest` gives. */
const tree = computed(() => {
  const dirs: { dir: string; files: CardFile[] }[] = [];
  const byChurn = [...props.files].sort((a, b) => (b.added + b.removed) - (a.added + a.removed));

  for (const entry of byChurn) {
    const cut = entry.path.lastIndexOf('/');
    const dir = cut === -1 ? '' : entry.path.slice(0, cut);
    const found = dirs.find((d) => d.dir === dir);

    if (found) {
      found.files.push(entry);
    } else {
      dirs.push({ dir, files: [entry] });
    }
  }

  return dirs;
});

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** The first and last numbered line of a hunk, for opening the file on it. */
function lineSpan(lines: DiffLine[]): [number, number] {
  const numbers = lines.map((line) => line.new ?? line.old).filter((n): n is number => typeof n === 'number');

  return numbers.length ? [numbers[0], numbers[numbers.length - 1]] : [1, 1];
}

function open(path: string) {
  openPath.value = path;
  phoneLines.value = PHONE_LINES;
  pick.value = null;
}

const toggle = (dir: string) => { folded.value = { ...folded.value, [dir]: !folded.value[dir] }; };

function onPick(hunk: number, range: [number, number]) {
  pick.value = { hunk, range };
  question.value = '';
}

/** "line 42", or "lines 42–47", from whichever side of the diff the run has numbers on. */
function labelFor(lines: DiffLine[], range: [number, number]) {
  const at = (line: DiffLine) => line.new ?? line.old;
  const from = at(lines[range[0]]);
  const to = at(lines[range[1]]);

  return from === to ? `line ${ from }` : `lines ${ from }–${ to }`;
}

const picked = computed(() => {
  if (!pick.value || !file.value) {
    return null;
  }
  const lines = file.value.hunks[pick.value.hunk].lines;

  return {
    label: labelFor(lines, pick.value.range),
    code: lines.slice(pick.value.range[0], pick.value.range[1] + 1).map((l) => l.text).join('\n'),
    count: pick.value.range[1] - pick.value.range[0] + 1,
  };
});

/** Threads belonging to the open file, keyed by the line they end on. */
function threadAt(hunk: number, index: number) {
  return threads.value.filter((t) => t.path === openPath.value && t.hunk === hunk && t.to === index);
}

/**
 * The conversation for one run of lines: the one already named for them, or a new one.
 *
 * Named rather than found by position, so coming back to the same lines tomorrow opens what was
 * said about them yesterday. `openConversation` is not used because its fallback is "any
 * conversation in this workspace", which is right for "talk to the agent" and wrong here: a
 * question about these four lines must not land in the thread about the last four.
 */
async function conversationFor(title: string, from: ConversationOrigin = ''): Promise<{ id: string; attach: unknown }> {
  /*
   * No workspace, no checkout - but still an agent.
   *
   * A review-asked card has no workspace until somebody makes one, and that is exactly the card
   * with other people's comments on it. Gating "Discuss" on a workspace meant the button was
   * missing from the one place it was asked for. The agent pod has conversations of its own,
   * which is what the deck's bar falls back to; this uses the same thing. They have no title to
   * find them by, so this is one per press rather than one per comment for ever.
   */
  if (!props.workspace) {
    // ── onboarding: the coding agent, asked for here if it is not set up ──
    if (!await requireSetup(['agent'], 'Discussing these lines starts your coding agent.')) {
      throw new Error('Not started: your coding agent is not set up yet.');
    }
    // ── end onboarding ──
    const id = await startAgentSession('panel', from);

    return { id, attach: { session: id } };
  }
  /*
   * A new one, not the last one with this name.
   *
   * It found a conversation by title and returned to it, which reads as thrift and is a
   * mistake: the question is about the code as it is now - a branch that has moved, comments
   * that have arrived since - so the second asking is a second question. Returning to the
   * first also hands the agent its own earlier context to be steered by, invisibly.
   *
   * The ones worth going back to are not lost: they are the workspace's conversations, and the
   * file tree lists the ones started on each file so they can be opened and read. See
   * `talksOn`.
   *
   * Registered by dev-api, the one place a workspace's conversations are started.
   */
  const answer = await requestWorkspace({
    name: props.workspace, create: false, message: {
      title, prompt: '', from, find: 'none',
    },
  });

  return conversationHandle(answer.name, answer.conversation?.id || '', title);
}

/**
 * Update a thread through the array, not through the object that was pushed into it.
 *
 * `threads` is a deep ref, so what the template renders is a proxy of the object - and the
 * local `thread` handed around here is the raw one. Writing `thread.session` on the raw object
 * changes the data and tells Vue nothing, which is why the first version of this sat on
 * "Opening a conversation about these lines…" for ever while the conversation behind it was
 * perfectly ready.
 */
function patch(id: string, fields: Partial<CodeThread>): void {
  const found = threads.value.find((t) => t.id === id);

  if (found) {
    Object.assign(found, fields);
  }
}

async function openThread(thread: CodeThread, code: string): Promise<void> {
  const title = `${ thread.path.split('/').pop() } ${ thread.label }`;

  try {
    // The file and the first line of the run go into the id as well as into the title, which
    // is what makes the pane findable later - a question about shell/dialog/AddAuthProviderDialog.vue
    // line 193 is held in `p-<ws>_shell-dialog-add-auth-provider-dialog-vue-l193-<n>`, not in
    // one of nine identical names. See conversation-id.mjs.
    // The lines and the routes, quietly; the person's question, as theirs. If the context cannot
    // be staged it is said, ahead of the question, the way these always opened.
    const context = props.pr
      ? linesPrompt(props.pr, {
        path: thread.path, line: thread.to, startLine: thread.from === thread.to ? null : thread.from, side: 'RIGHT', code,
      }, '', undefined, true)
      : quietContext(`The user is asking about ${ thread.path } ${ thread.label }:\n\n\`\`\`\n${ code }\n\`\`\`\n\nAnswer what they say.`);

    if (props.workspace) {
      // The question as the conversation's first message, said by dev-api: the pane started and
      // the question seen taken whether or not this page is still open by then.
      const answer = await requestWorkspace({
        name: props.workspace, create: false, message: {
          title, prompt: thread.text, context, from: { path: thread.path, line: thread.from }, find: 'none',
        },
      });

      patch(thread.id, { session: answer.conversation?.id || '' });

      return;
    }
    const conversation = await conversationFor(title, { path: thread.path, line: thread.from });
    const staged = await stageSessionContext(conversation.id, context).then(() => true, () => false);

    // By id, not through `attach`: the no-workspace branch of `conversationFor` returns
    // `{ session: id }` with no `id` on it.
    await queueSessionPrompt(conversation.id, staged ? thread.text : `${ context }\n\n${ thread.text }`).catch(() => {});
    patch(thread.id, { session: conversation.id });
    focusConversation(conversation.id);
  } catch (e) {
    patch(thread.id, { error: (e as Error)?.message || String(e) });
  } finally {
    patch(thread.id, { opening: false });
  }
}

function ask(text = question.value.trim()) {
  if (!text || !pick.value || !picked.value || !file.value) {
    return;
  }
  const thread: CodeThread = {
    id:      `c-${ Date.now().toString(36) }`,
    path:    file.value.path,
    hunk:    pick.value.hunk,
    from:    pick.value.range[0],
    to:      pick.value.range[1],
    label:   picked.value.label,
    text,
    session: '',
    opening: true,
    error:   '',
  };

  threads.value = [...threads.value, thread];
  if (props.workspace) {
    openThread(thread, picked.value.code);
  } else {
    // No workspace, no agent: the question goes where it used to, so a card without one is no
    // worse off than before.
    patch(thread.id, { opening: false });
    emit('ask', {
      path: thread.path, label: thread.label, code: picked.value.code, text,
    });
  }
  question.value = '';

  // The mark lands under the lines it is about, which can be off the bottom of a short pane.
  nextTick(() => showInPane(elOf(root.value)?.querySelector(`[data-thread="${ thread.id }"]`) as HTMLElement | null));
}

</script>

<template>
  <Box v-if="file" ref="root" as="section" fill>
    <SplitLayout side-width="180px" gap="4" fill>
      <template #side>
        <Box as="nav" fill scroll="y" aria-label="Files the agent changed">
          <Stack gap="1">
            <template v-for="group in tree" :key="group.dir">
              <UiButton
                v-if="group.dir"
                variant="tertiary"
                size="small"
                :aria-expanded="!folded[group.dir]"
                @click="toggle(group.dir)"
              >
                <Row gap="1" align="center" fill>
                  <AppIcon :name="folded[group.dir] ? 'chevron-right' : 'chevron-down'" :size="13" />
                  <UiText size="xs" tone="muted" mono truncate dir="rtl">{{ group.dir }}</UiText>
                </Row>
              </UiButton>

              <template v-if="!folded[group.dir]">
                <template v-for="entry in group.files" :key="entry.path">
                  <Card
                    as="button"
                    type="button"
                    row
                    interactive
                    pad="1"
                    gap="1"
                    :selected="entry.path === openPath"
                    @click="open(entry.path)"
                  >
                    <Row gap="1" align="center" fill>
                      <UiText
                        size="xs"
                        mono
                        truncate
                        dir="rtl"
                        :tone="entry.status === 'added' ? 'done' : (entry.status === 'deleted' ? 'muted' : 'default')"
                      >{{ nameOf(entry.path) }}</UiText>
                      <Spacer />
                      <UiBadge
                        v-if="commentsOn(entry.path).length"
                        size="xs"
                        tone="accent"
                        :title="`${ commentsOn(entry.path).length } comment${ commentsOn(entry.path).length === 1 ? '' : 's' } on this file`"
                      >
                        <AppIcon name="comment" :size="11" />
                        {{ commentsOn(entry.path).length }}
                      </UiBadge>
                      <UiBadge
                        v-if="talksOn(entry.path).length"
                        size="xs"
                        tone="accent"
                        :title="`${ talksOn(entry.path).length } conversation${ talksOn(entry.path).length === 1 ? '' : 's' } about this file`"
                      >
                        <AppIcon name="sparkle" :size="11" />
                        {{ talksOn(entry.path).length }}
                      </UiBadge>
                      <UiText size="xs" tone="done" mono>+{{ entry.added }}</UiText>
                      <UiText size="xs" tone="error" mono>−{{ entry.removed }}</UiText>
                    </Row>
                  </Card>

                  <Stack v-if="entry.path === openPath && talksOn(entry.path).length" gap="1">
                    <UiChip
                      v-for="talk in talksOn(entry.path)"
                      :key="talk.id"
                      size="xs"
                      :selected="Boolean(reading && reading.id === talk.id)"
                      @click="readTalk(talk)"
                    >
                      <AppIcon name="sparkle" :size="10" />
                      <UiText size="xs" truncate>{{ talk.title }}</UiText>
                    </UiChip>
                  </Stack>

                  <Stack v-if="entry.path === openPath && hereComments.length" gap="1">
                    <UiButton
                      v-for="thread in hereThreads"
                      :key="thread.line"
                      variant="tertiary"
                      size="small"
                      @click="showComment(thread.comments[0])"
                    >
                      <Row gap="2" align="center" fill>
                        <UiText size="xs" tone="muted">{{ thread.line ? `line ${ thread.line }` : 'on the file' }}</UiText>
                        <UiText v-if="thread.comments.length > 1" size="xs" tone="accent">{{ thread.comments.length }} replies</UiText>
                        <UiText v-else-if="thread.comments[0].pending" size="xs" tone="accent">yours, unsent</UiText>
                        <UiText v-else-if="thread.comments[0].mine" size="xs" tone="accent">yours</UiText>
                        <UiText v-else size="xs" tone="muted" truncate>{{ thread.comments[0].author }}</UiText>
                      </Row>
                    </UiButton>
                  </Stack>
                </template>
              </template>
            </template>
          </Stack>
        </Box>
      </template>

      <Box as="article" fill scroll="y">
        <Stack gap="3">
          <Card v-if="reading" ref="readBox" pad="3" gap="2" tone="raised">
            <Row gap="2" align="center">
              <UiText size="xs" weight="semibold">{{ reading.title }}</UiText>
              <Spacer />
              <UiButton variant="tertiary" size="small" @click="reading = null">Close</UiButton>
            </Row>
            <Divider />
            <InlineChat
              :key="reading.id"
              :session="reading.id"
              :command="workspace ? paneCommand(workspace, reading.id) : null"
              :live="live !== false"
            />
          </Card>

          <Stack v-for="(hunk, h) in shownHunks" :key="h" gap="2">
            <CodeView
              :rows="highlighted(fromDiffLines(hunk.lines), file.path)"
              :label="hunk.header"
              selectable
              :picked="pick && pick.hunk === h ? pick.range : null"
              :expandable="h === 0"
              expand-label="See the whole file"
              @pick="onPick(h, $event)"
              @expand="emit('expand', { path: file.path, mark: lineSpan(hunk.lines) })"
            >
              <template #after="{ index }">
                <Card v-if="pick && pick.hunk === h && pick.range[1] === index" pad="2" tone="accent">
                  <Box as="form" @submit.prevent="ask()">
                    <Row gap="2" align="center" wrap>
                      <Row fill>
                        <UiInput
                          v-model="question"
                          placeholder="Ask the agent about this code…"
                          aria-label="Ask the agent about the selected lines"
                        />
                      </Row>
                      <AppButton variant="quiet" size="sm" :busy="busy" title="Ask what these lines do" @click="ask(SUMMARISE)">Summarise</AppButton>
                      <AppButton variant="kind" size="sm" icon="sparkle" :busy="busy" @click="ask()">Ask</AppButton>
                      <AppButton variant="quiet" size="sm" @click="pick = null">Clear</AppButton>
                    </Row>
                  </Box>
                </Card>

                <Stack
                  v-for="thread in threadsOn(h, index)"
                  :key="`k-${ thread.comments[0].id }`"
                  gap="2"
                >
                  <Card
                    v-for="(comment, n) in thread.comments"
                    :key="comment.id"
                    :data-comment="comment.id"
                    pad="3"
                    gap="2"
                    :tone="comment.mine || comment.pending ? 'accent' : (n > 0 ? 'plain' : 'raised')"
                  >
                    <Row gap="2" align="center">
                      <AppIcon :name="n > 0 ? 'chevron-right' : 'comment'" :size="11" />
                      <UiText size="xs" weight="semibold">{{ comment.pending ? 'Yours, not sent yet' : comment.mine ? 'You' : comment.author }}</UiText>
                      <UiText v-if="n === 0 && comment.line" size="xs" tone="muted">line {{ comment.line }}</UiText>
                      <UiText v-else-if="n > 0" size="xs" tone="muted">replied</UiText>
                      <Spacer />
                      <UiChip
                        v-if="!talking[String(comment.id)]"
                        size="xs"
                        title="Talk about this comment with the agent"
                        @click="discuss(comment)"
                      >
                        <AppIcon name="sparkle" :size="11" />
                        Discuss
                      </UiChip>
                    </Row>
                    <Markdown :text="comment.body" />

                    <UiText v-if="talking[String(comment.id)]?.opening" as="p" size="xs" tone="muted">Opening a conversation about this comment…</UiText>
                    <UiText v-else-if="talking[String(comment.id)]?.error" as="p" size="xs" tone="error">{{ talking[String(comment.id)].error }}</UiText>
                    <template v-else-if="talking[String(comment.id)]?.session">
                      <Divider />
                      <InlineChat
                        :session="talking[String(comment.id)].session"
                        :command="workspace ? paneCommand(workspace, talking[String(comment.id)].session) : null"
                        :live="live !== false"
                      />
                    </template>
                  </Card>
                </Stack>

                <Card
                  v-for="thread in threadAt(h, index)"
                  :key="thread.id"
                  :data-thread="thread.id"
                  pad="3"
                  gap="2"
                  tone="raised"
                >
                  <UiText as="p" size="xs" tone="muted" mono>{{ thread.label }}</UiText>
                  <Row gap="2" align="baseline" wrap>
                    <UiText size="sm" tone="accent" weight="medium">You asked</UiText>
                    <UiText size="sm">{{ thread.text }}</UiText>
                  </Row>
                  <Row v-if="thread.opening" gap="1" align="center">
                    <AppIcon name="spinner" :size="11" />
                    <UiText size="xs" tone="muted">Opening a conversation about these lines…</UiText>
                  </Row>
                  <UiText v-else-if="thread.error" as="p" size="xs" tone="error">{{ thread.error }}</UiText>
                  <template v-else-if="thread.session">
                    <Divider />
                    <InlineChat
                      :session="thread.session"
                      :command="paneCommand(workspace, thread.session)"
                      :live="live !== false"
                      :shortcuts="SHORTCUTS"
                    />
                  </template>
                  <Row v-else gap="1" align="center">
                    <AppIcon name="send" :size="11" />
                    <UiText size="xs" tone="muted">Sent to the conversation below.</UiText>
                  </Row>
                </Card>
              </template>
            </CodeView>
          </Stack>

          <AppButton
            v-if="linesNotShown"
            variant="quiet"
            size="md"
            @click="phoneLines += PHONE_LINES"
          >Show {{ Math.min(PHONE_LINES, linesNotShown) }} more of {{ linesNotShown }} lines</AppButton>

          <Stack v-if="elsewhere.length" gap="2">
            <UiText as="p" size="xs" tone="muted">
              Said about lines this diff does not show
            </UiText>
            <Stack v-for="thread in elsewhere" :key="`e-${ thread.comments[0].id }`" gap="2">
              <Card
                v-for="(comment, n) in thread.comments"
                :key="comment.id"
                :data-comment="comment.id"
                pad="3"
                gap="2"
                :tone="comment.mine || comment.pending ? 'accent' : (n > 0 ? 'plain' : 'raised')"
              >
                <Row gap="2" align="center">
                  <AppIcon :name="n > 0 ? 'chevron-right' : 'comment'" :size="11" />
                  <UiText size="xs" weight="semibold">{{ comment.pending ? 'Yours, not sent yet' : comment.mine ? 'You' : comment.author }}</UiText>
                  <UiText v-if="n === 0 && comment.line" size="xs" tone="muted">line {{ comment.line }}</UiText>
                  <UiText v-else-if="n > 0" size="xs" tone="muted">replied</UiText>
                  <Spacer />
                  <UiChip
                    v-if="!talking[String(comment.id)]"
                    size="xs"
                    title="Talk about this comment with the agent"
                    @click="discuss(comment)"
                  >
                    <AppIcon name="sparkle" :size="11" />
                    Discuss
                  </UiChip>
                </Row>
                <Markdown :text="comment.body" />

                <UiText v-if="talking[String(comment.id)]?.opening" as="p" size="xs" tone="muted">Opening a conversation about this comment…</UiText>
                <UiText v-else-if="talking[String(comment.id)]?.error" as="p" size="xs" tone="error">{{ talking[String(comment.id)].error }}</UiText>
                <template v-else-if="talking[String(comment.id)]?.session">
                  <Divider />
                  <InlineChat
                    :session="talking[String(comment.id)].session"
                    :command="workspace ? paneCommand(workspace, talking[String(comment.id)].session) : null"
                    :live="live !== false"
                  />
                </template>
              </Card>
            </Stack>
          </Stack>
        </Stack>
      </Box>
    </SplitLayout>
  </Box>
</template>
