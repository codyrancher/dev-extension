<script setup lang="ts">
/**
 * The agent's review, for you to pass over.
 *
 * The agent has already read the pull request and written its comments; none of them have been
 * posted. This is the surface where you go through them one at a time and decide - keep it,
 * reword it, argue with it, or drop it - and what leaves the card is only what you agreed with.
 *
 * A comment carries the lines it is about, so the judgement can be made here rather than in a
 * diff somewhere else: the file and the run of lines, the agent's comment, and what it based
 * that on. Marking one good moves to the next one that still needs you, because the job is to
 * get to the end of the list, not to admire it.
 */
import { computed, ref, watch } from 'vue';
import type { DiffLine, ReviewNote } from '../../focus-review';
import AppButton from './AppButton.vue';
import CodeView from '../code/CodeView.vue';
import { fromDiffLines, highlighted } from '../code/rows';
import CommentBody from './CommentBody.vue';
import TextModal from './TextModal.vue';
import MediaViewer from '../media/MediaViewer.vue';
import {
  ghAssetUrl, discussPrompt, startDiscussion, quietContext
} from '../../reviews';
import type { NoteMedia } from '../../focus-review';
import InlineChat from '../chat/InlineChat.vue';
import { paneCommand } from '../../conversations';
import { startAgentSession, stageSessionContext } from '../../agent';
import type { ConversationOrigin } from '../../agent';
import { requireSetup } from '../../setup-status';
import {
  Box, Card, Divider, Row, Spacer, SplitLayout, Stack, UiBadge, UiChip, UiText, UiTextarea,
} from '../../ui';

/** What you decided about one comment. The prototype's word for it, and its four states. */
type NoteVerdict = 'pending' | 'good' | 'edited' | 'dropped';

const props = withDefaults(defineProps<{
  notes: ReviewNote[];
  /** Where a conversation about a finding is opened. Empty is allowed; see `conversationFor`. */
  workspace?: string;
  /** The pull request these findings are on, for the prompt that offers to reword one. */
  pr?: number;
  /** Only the card on top polls. See InlineChat. */
  live?: boolean;
}>(), {
  workspace: '', pr: 0, live: true,
});

/**
 * What the pass asks of the page it is on.
 *
 * It settles nothing itself: keeping, rewording and dropping are changes to a real pending
 * comment on a real pull request, and the page is what has the API for that. The prototype
 * called a mock from in here; this asks.
 */
const emit = defineEmits<{
  (e: 'resolve', value: { note: ReviewNote; verdict: NoteVerdict; body?: string }): void;
  /** Which one you are on, so the card can show that comment's evidence and not the workspace's. */
  (e: 'select', note: ReviewNote): void;
  /** Open the whole file on the lines this comment is about. See FileModal. */
  (e: 'expand', value: { path: string; mark: [number, number] }): void;
  /**
   * How many of them you are keeping, for the card's own `Post the review`.
   *
   * Nothing has been written to GitHub - the verdicts are this component's state - so the footer
   * had no way to know whether its primary would post anything. It arrived live on every one of
   * these cards, every one of which starts at `0 of 2 decided`, and pressing it said "Nothing was
   * left to post." and then marked the card done. See `anyKept` in focus.ts.
   *
   * A count rather than a boolean, because the next thing to want it is a label. `progress` used
   * to be emitted from here so the footer could *print* two numbers this surface already prints;
   * this one is read and not drawn.
   */
  (e: 'kept', count: number): void;
  /** How many are still undecided; see `undecided`. Gates the submission buttons. */
  (e: 'undecided', count: number): void;
}>();

/** The comment's lines, syntax-highlighted, in the shape every code view in here takes. */
const rowsFor = (note: ReviewNote) => highlighted(fromDiffLines(note.hunk), note.path);

/** The evidence of the comment you are on, opened full size. See MediaViewer. */
const viewer = ref<{ items: NoteMedia[]; at: number } | null>(null);

const verdicts = ref<Record<string, NoteVerdict>>({});
const bodies = ref<Record<string, string>>({});
const selectedId = ref(props.notes[0]?.id ?? '');
const editingId = ref('');
const draft = ref('');
const discussingId = ref('');
const saving = ref('');

const selected = computed(() => props.notes.find((note) => note.id === selectedId.value) ?? props.notes[0]);
/*
 * What has been decided about a finding: this session's answer, or the stored one.
 *
 * The local map wins because it is newer - you just pressed the button - but it is empty on a
 * fresh mount, and `approved` in the store is a decision somebody already made. Reading only
 * the map is what made a reload look like nothing had been judged.
 *
 * `approved` maps to `good` and not to `edited`: the store keeps one state for both, and the
 * difference between them is whether the wording was changed, which the card cannot tell after
 * the fact. `good` is the one that does not claim something untrue.
 */
const verdictOf = (note: ReviewNote): NoteVerdict => verdicts.value[note.id]
  ?? (note.status === 'approved' ? 'good' : 'pending');
const bodyOf = (note: ReviewNote) => bodies.value[note.id] ?? note.body;

/*
 * `settled` lived here: how many findings had been decided, for the header's "N of M decided".
 * That header is gone - see the note in the template - and `keeping` stays, because the shell's
 * primary button is gated on it.
 */
const keeping = computed(() => props.notes.filter((note) => ['good', 'edited'].includes(verdictOf(note))).length);

watch(keeping, (count) => emit('kept', count), { immediate: true });

/*
 * How many findings are still undecided, which is a different question from how many are kept.
 *
 * A dropped finding is decided and not kept, so "kept === all" would never come true once one
 * was dropped - the submission buttons would stay hidden with nothing left to do. This counts
 * what is still pending, which is also the rule `submitReview` enforces at the other end: it
 * refuses while any comment is pending, naming the number. The buttons now appear exactly when
 * they would succeed.
 */
const undecided = computed(() => props.notes.filter((note) => verdictOf(note) === 'pending').length);

watch(undecided, (count) => emit('undecided', count), { immediate: true });

/** The agent's words, read over the card, when three lines of them are not the argument. */
const sayAll = ref(false);

watch(selectedId, () => { sayAll.value = false; });

/*
 * `progress` used to be emitted from here so the card's footer could print "3 of 11 kept · 8
 * still to decide" - beside this surface, which prints the same two numbers in its own meter.
 * The card said the same thing twice about a list that could not be read at all, so the footer's
 * copy is gone and this is the one place that counts.
 */

const verdictWord: Record<NoteVerdict, string> = {
  pending: 'needs you',
  good: 'keeping',
  edited: 'reworded',
  dropped: 'dropped',
};

const verdictTone: Record<NoteVerdict, string> = {
  pending: 'muted',
  good:    'done',
  edited:  'done',
  dropped: 'muted',
};

/**
 * What to call one.
 *
 * `finding` is the one with no word: the agent did not say how bad it is, so neither does this.
 * See severityOf - labelling every unlabelled comment `nit` was worse than labelling none.
 */
const severityWord: Record<ReviewNote['severity'], string> = {
  blocker:  'blocker',
  nit:      'nit',
  praise:   'praise',
  question: 'question',
  finding:  'finding',
};

const severityTone: Record<ReviewNote['severity'], string> = {
  blocker:  'error',
  nit:      'muted',
  praise:   'done',
  question: 'attention',
  finding:  'default',
};

function select(note: ReviewNote) {
  selectedId.value = note.id;
  editingId.value = '';
  discussingId.value = '';
  emit('select', note);
}

/**
 * One along, decided or not.
 *
 * `advance` goes to the next thing that still needs you, which is what a verdict should do. This
 * is the plain walk, for the layout where the list of notes is not on the card at all and the
 * only other way between them is the meter.
 */
function step(by: number) {
  const at = props.notes.findIndex((note) => note.id === selected.value?.id);
  const next = props.notes[(at + by + props.notes.length) % props.notes.length];

  if (next) {
    select(next);
  }
}

/** The next one that still wants a decision, so a pass runs forward on its own. */
function advance(from: ReviewNote) {
  const order = props.notes;
  const start = order.findIndex((note) => note.id === from.id);
  const next = order.slice(start + 1).find((note) => verdictOf(note) === 'pending')
    ?? order.find((note) => verdictOf(note) === 'pending');

  if (next) {
    select(next);
  }
}

async function settle(note: ReviewNote, verdict: NoteVerdict) {
  const undo = verdictOf(note) === verdict;

  saving.value = note.id;
  verdicts.value = { ...verdicts.value, [note.id]: undo ? 'pending' : verdict };
  emit('resolve', { note, verdict: verdicts.value[note.id] });
  saving.value = '';
  if (!undo && verdict !== 'dropped') {
    advance(note);
  }
}

function startEdit(note: ReviewNote) {
  editingId.value = note.id;
  draft.value = bodyOf(note);
  discussingId.value = '';
}

async function saveEdit(note: ReviewNote) {
  const text = draft.value.trim();

  if (!text) {
    return;
  }
  bodies.value = { ...bodies.value, [note.id]: text };
  editingId.value = '';
  saving.value = note.id;
  verdicts.value = { ...verdicts.value, [note.id]: 'edited' };
  emit('resolve', { note, verdict: 'edited', body: bodies.value[note.id] });
  saving.value = '';
}

/**
 * Open or close the conversation about this finding. Nothing is sent.
 *
 * It used to be a gate: Discuss showed a box of its own, and the first thing typed into it was
 * sent as one message with the context stapled in front. Three things were wrong with that. You
 * could not see what was being sent on your behalf; the box was a second place to type, beside
 * the one the chat already has; and because the conversation did not exist until you sent
 * something, closing and reopening started a new one.
 *
 * So the press does what the label says. The conversation is made on the first open and kept,
 * so reopening returns to it.
 *
 * The context is QUEUED with the conversation, not left in the chat's box as a draft, and that
 * is the difference between this working and not. A queued prompt is written beside the
 * conversation in the agent pod and read by the pane's runner on claude's first start; a draft
 * has to be typed into a terminal that is already up, and the chat refuses to type into one
 * showing something it cannot answer - which a claude that has just started and is asking about
 * trust, or a plan, always is. What that looked like was the whole prompt sitting in the card
 * under "not recorded / send again", with "your message was not delivered" beneath it, and no
 * way to start a discussion at all. The rail has always queued it (CommentDiscussion,
 * startDiscussion); this is the same call.
 */
async function discuss(note: ReviewNote) {
  const id = String(note.id);

  editingId.value = '';
  if (discussingId.value === note.id) {
    discussingId.value = '';

    return;
  }
  discussingId.value = note.id;
  if (talking.value[id]) {
    return;
  }

  talking.value = { ...talking.value, [id]: { session: '', opening: true, error: '' } };

  const set = (fields: Partial<{ session: string; opening: boolean; error: string }>) => {
    talking.value = { ...talking.value, [id]: { ...talking.value[id], ...fields } };
  };

  try {
    const where = note.path ? `${ note.path.split('/').pop() }${ note.line ? ` line ${ note.line }` : '' }` : 'the change as a whole';
    // The finding's own file and line go into the id, so the pane is findable from the review
    // later and not only from this card. See conversation-id.mjs.
    const conversation = await conversationFor(`${ where } · ${ note.severity }`, {
      path: note.path || '', line: note.line || 0, label: `review-${ note.severity || 'note' }`,
    }, contextFor(note));

    set({ session: conversation.id });
  } catch (e) {
    set({ error: (e as Error)?.message || String(e) });
  } finally {
    set({ opening: false });
  }
}

/**
 * What the agent is told about the finding, and what it may do about it - quietly.
 *
 * Given as hidden context (stageSessionContext), so the chat opens empty and the first thing in
 * it is what the person asks. `discussPrompt` tells it how to reword or drop this comment, which
 * is only right because a finding is the agent's own; without a pull request number there is
 * nothing to reword against, so that falls back to a plain reading of it.
 */
function contextFor(note: ReviewNote): string {
  if (props.pr) {
    return discussPrompt(props.pr, {
      id: note.commentId, body: note.body, path: note.path, line: note.line,
    }, '', undefined, 'local', true);
  }

  return quietContext([
    'The user wants to talk about this review finding',
    note.path ? `on ${ note.path }${ note.line ? ` line ${ note.line }` : '' }` : 'about the change as a whole',
    `:\n\n"${ String(note.body).replace(/\s+/g, ' ').slice(0, 600) }"\n\n`,
    'Whether it holds up and what it would take to address it is what they will be asking; answer what they say.',
  ].join(' '));
}

/**
 * The conversation open about each finding, by note id.
 *
 * Keyed rather than single, because the point is that several can be open at once: a pass is a
 * list of findings and judging one often means asking about the one before it. They are
 * separate conversations, so the answers do not arrive interleaved in one transcript.
 */
const talking = ref<Record<string, { session: string; opening: boolean; error: string }>>({});

/**
 * Where a conversation about a finding goes.
 *
 * Titled per finding and reused, so pressing Discuss twice on the same one returns to what was
 * already said rather than starting again. A card with no workspace - a review somebody asked
 * for before anybody made a checkout - still gets an agent: the pod has conversations of its
 * own, which is the same fallback the deck's bar uses. Those have no title to find them by, so
 * there it is one per press.
 */
async function conversationFor(title: string, from: ConversationOrigin = '', context = ''): Promise<{ id: string; attach: unknown }> {
  if (!props.workspace) {
    // ── onboarding: the coding agent, asked for here if it is not set up ──
    if (!await requireSetup(['agent'], 'Discussing this finding starts your coding agent.')) {
      throw new Error('Not started: your coding agent is not set up yet.');
    }
    // ── end onboarding ──
    const id = await startAgentSession('panel', from);

    // The same quiet context, for a conversation with no workspace behind it: it waits beside the
    // conversation in the agent pod and goes to claude with the first thing the person says.
    if (context) {
      await stageSessionContext(id, context).catch(() => undefined);
    }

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
   */
  /*
   * `startDiscussion` and not `startConversation`, because only one of them delivers the prompt.
   * `startConversation`'s own `prompt` argument is dead - it passes '' to `startInProject` - and
   * the queueing is done by `openWith`, which is what `startDiscussion` calls. Asking the wrong
   * one is how the context ended up as something a person had to send by hand.
   */
  return startDiscussion(props.workspace, title, context, from);
}


/**
 * The comment's own selection, as indexes into the hunk.
 *
 * The note says which lines it is about in the file's numbering; the lines are drawn from a
 * list, so the two have to be matched up once here rather than per row.
 */
function pickedRun(note: ReviewNote): [number, number] | null {
  const [from, to] = note.selects ?? [note.line, note.line];
  const inside = (line: DiffLine) => (line.new ?? -1) >= from && (line.new ?? -1) <= to;
  const first = note.hunk.findIndex(inside);

  if (first === -1) {
    return null;
  }
  let last = first;

  note.hunk.forEach((line, i) => { if (inside(line)) { last = i; } });

  return [first, last];
}
</script>

<template>
  <!-- `pass--few` is gone with the strip that needed it: there is one list, and it is the meter. -->
  <Box v-if="selected" as="section" fill>
    <SplitLayout side-width="260px" gap="5" fill>
      <!-- The list: what the agent found, and where each one stands. -->
      <template #side>
        <Box fill scroll="y">
          <Stack gap="2">
            <Card
              v-for="note in notes"
              :key="note.id"
              as="button"
              type="button"
              interactive
              :selected="note.id === selected.id"
              pad="3"
              gap="1"
              @click="select(note)"
            >
              <Row gap="2" align="center">
                <UiBadge :tone="severityTone[note.severity]" size="xs">{{ severityWord[note.severity] }}</UiBadge>
                <Spacer />
                <UiText size="xs" nowrap :tone="verdictTone[verdictOf(note)]">{{ verdictWord[verdictOf(note)] }}</UiText>
              </Row>
              <UiText size="sm" weight="medium" :tone="verdictOf(note) === 'dropped' ? 'muted' : 'default'">{{ note.title }}</UiText>
              <UiText size="xs" tone="muted" mono truncate>{{ note.path ? `${ note.path.split('/').pop() }:${ note.line }` : 'the change as a whole' }}</UiText>
            </Card>
          </Stack>
        </Box>
      </template>

      <!-- The one you are on: the lines, the comment, and the four things you can do to it. -->
      <Box as="article" fill>
        <Stack gap="3" fill>
          <!--
            The code and the comment in one scroller, not two.

            They were separate tracks with a scrollbar each: the hunk capped at half the pane, the
            comment taking the rest, and a finding whose code was long and whose argument was longer
            gave you two short windows to read it through instead of one body. They are one thing -
            the claim and the lines it is about - so they scroll as one, and only the verdict row is
            pinned.
          -->
          <Box fill scroll="y">
            <Stack gap="3">
              <CodeView
                v-if="selected.path"
                :rows="rowsFor(selected)"
                :picked="pickedRun(selected)"
                :label="selected.path"
                expandable
                expand-label="See the whole file"
                @expand="emit('expand', { path: selected.path, mark: selected.selects || [selected.line, selected.line] })"
              >
                <!--
                  Which file, which lines, how bad, and whether it is settled - on the panel's own bar.

                  This was `.detail__head`, a row of its own above the panel saying the same four
                  things, which on a narrow card was 26px of a 142px pane spent on a label the panel
                  was able to carry. One bar per surface, the way the panel already draws one for a
                  whole file in FileModal.
                -->
                <template #head>
                  <Row gap="2" align="center">
                    <UiText size="xs" tone="muted" mono>
                      {{ selected.selects && selected.selects[0] !== selected.selects[1]
                        ? `${ selected.selects[0] }–${ selected.selects[1] }`
                        : selected.line }}
                    </UiText>
                    <UiBadge :tone="severityTone[selected.severity]" size="xs">{{ severityWord[selected.severity] }}</UiBadge>
                    <UiBadge v-if="verdictOf(selected) !== 'pending'" :tone="verdictTone[verdictOf(selected)]" size="xs">
                      {{ verdictWord[verdictOf(selected)] }}
                    </UiBadge>
                  </Row>
                </template>
              </CodeView>

              <!--
                One wrapper either way, so the grid keeps four children whichever state this is in - the
                rewording textarea takes this slot whole.
              -->
              <Stack v-if="editingId === selected.id" gap="2">
                <UiTextarea
                  v-model="draft"
                  :rows="5"
                  placeholder="Reword the comment. Markdown, and [[attach:name.mp4]] to place a recording."
                  aria-label="Reword the comment"
                  @keydown.esc.prevent="editingId = ''"
                />
                <Row gap="2">
                  <AppButton variant="kind" size="sm" @click="saveEdit(selected)">Save the wording</AppButton>
                  <AppButton variant="ghost" size="sm" @click="editingId = ''">Cancel</AppButton>
                </Row>
              </Stack>

              <CommentBody
                v-else
                :body="bodyOf(selected)"
                :media="selected.media"
                :asset-url="ghAssetUrl"
                @open="viewer = $event"
              />
            </Stack>
          </Box>

          <Divider />

          <Row gap="2" align="center" wrap>
            <AppButton
              :variant="verdictOf(selected) === 'good' ? 'kind' : 'ghost'"
              size="sm"
              icon="check"
              :busy="saving === selected.id"
              @click="settle(selected, 'good')"
            >{{ verdictOf(selected) === 'good' ? 'Keeping it' : 'Mark good' }}</AppButton>

            <AppButton variant="ghost" size="sm" icon="pencil" @click="startEdit(selected)">Edit</AppButton>

            <AppButton
              :variant="discussingId === selected.id ? 'kind' : 'ghost'"
              size="sm"
              icon="sparkle"
              @click="discuss(selected)"
            >{{ discussingId === selected.id ? 'Discussing' : 'Discuss' }}</AppButton>

            <AppButton variant="quiet" size="sm" icon="cross" @click="settle(selected, 'dropped')">
              {{ verdictOf(selected) === 'dropped' ? 'Dropped' : 'Drop it' }}
            </AppButton>

            <!-- The whole of what is being judged, over the card: the same answer a description gets,
                 through the same dialog. A comment has no natural size either. -->
            <AppButton variant="quiet" size="sm" icon="expand" @click="sayAll = true">Read it all</AppButton>

            <Spacer />

            <!--
              Step, because below 1100px there is no list to click: the meter above is clickable but a
              pass runs in order, and `Mark good` only advances to the next *undecided* one.
            -->
            <Row gap="1" align="center">
              <UiChip size="xs" icon-only title="The one before" aria-label="Previous finding" @click="step(-1)">‹</UiChip>
              <UiChip size="xs" icon-only title="The next one" aria-label="Next finding" @click="step(1)">›</UiChip>
            </Row>
          </Row>

          <!--
            The agent, under the comment it wrote, about that comment only - and here rather than
            in the bar at the bottom of the page.

            The ask box is only there until there is a conversation: once there is, `InlineChat` has
            one of its own and a second box above it would be two places to type the same thing.
            Keyed on the note so each finding gets its own component and its own poll; several can
            be open at once, which is the point - judging one finding often means asking about the
            one before it, and those answers should not arrive interleaved in one transcript.
          -->
          <Box v-if="discussingId === selected.id" pad="2" tone="sunk" bordered radius="ctl">
            <Row v-if="talking[String(selected.id)]?.opening" gap="2" align="baseline">
              <UiBadge tone="accent" size="xs">Agent</UiBadge>
              <UiText size="sm" tone="muted">Opening a conversation about this finding…</UiText>
            </Row>
            <Row v-else-if="talking[String(selected.id)]?.error" gap="2" align="baseline">
              <UiBadge tone="error" size="xs">Agent</UiBadge>
              <UiText size="sm" tone="error">{{ talking[String(selected.id)].error }}</UiText>
            </Row>
            <!--
              The conversation. The context was queued with it, so the agent is already reading the
              finding by the time this appears and the box is for what you want to ask about it.

              No second input beside it: this has one, and a box of our own above it was a second
              place to type the same thing - and the one that sent before you could read what it was
              sending. Keyed on the note, so a different finding is a different chat rather than
              this one reused with somebody else's transcript in it.
            -->
            <InlineChat
              v-else-if="talking[String(selected.id)]?.session"
              :key="String(selected.id)"
              :session="talking[String(selected.id)].session"
              :command="workspace ? paneCommand(workspace, talking[String(selected.id)].session) : null"
              :live="live"
            />
          </Box>
        </Stack>
      </Box>
    </SplitLayout>

    <!-- The whole of the agent's argument, over the card. TextModal teleports itself. -->
    <TextModal
      v-if="sayAll"
      :title="`${ severityWord[selected.severity] } · ${ selected.title }`"
      :text="selected.because ? `${ bodyOf(selected) }\n\n---\n\n${ selected.because }` : bodyOf(selected)"
      :at="selected.path ? `${ selected.path }:${ selected.line }` : 'the change as a whole'"
      @close="sayAll = false"
    />

    <!-- A DevModal: it takes itself out of the deck's transformed, clipped card. -->
    <MediaViewer
      v-if="viewer"
      :items="viewer.items"
      :start="viewer.at"
      @close="viewer = null"
    />
  </Box>
</template>
