<script setup lang="ts">
/**
 * Focus: everything waiting on you, one card at a time.
 *
 * The same queue My Work's Priority tab draws as a table (priority.ts), dealt out as a deck:
 * the top of the queue nearly fills the screen, you deal with it, and the next one comes up.
 * Which is a different claim from "here is a list" - a list is read, a deck is worked through -
 * and it is the reason this view exists beside that one rather than instead of it.
 *
 * Four things on the page, and each is a part of that claim:
 *
 *   - the **deck**, which is the queue in order. Turned with the wheel, the arrow keys or a
 *     drag; the card on top is the thing to do now.
 *   - the **pinned rail** down the left, which is what you have taken out of the queue to keep
 *     in view. Pinned things leave the deck: you are already dealing with them.
 *   - the **panels**: everything waiting as a list, the weights that decide the order, and the
 *     cards themselves - all three editable, because what gets your attention and what it looks
 *     like when it does are the two things a queue like this gets wrong first.
 *   - the **agent**, along the bottom, which is the product's own conversation rather than one
 *     of this view's: asking about the card in front of you is the same act as asking anywhere
 *     else, and the answer should be in the same place afterwards.
 *
 * What is configured lives in a ConfigMap (focus.ts, dev-api /focus) so an agent can be asked to
 * change it. What is personal - pins, snoozes, what you have dealt with - lives in your prefs.
 */
import {
  computed, getCurrentInstance, nextTick, onMounted, onBeforeUnmount, ref, watch
} from 'vue';
import FocusDeck from '../components/focus/FocusDeck.vue';
import DeckSkeleton from '../components/focus/DeckSkeleton.vue';
import FocusModal from '../components/focus/FocusModal.vue';
import KindChip from '../components/focus/KindChip.vue';
import AppIcon from '../components/focus/AppIcon.vue';
import IconButton from '../components/focus/IconButton.vue';
import AppButton from '../components/focus/AppButton.vue';
import WeightsChart from '../components/focus/WeightsChart.vue';
import MiniCard from '../components/focus/MiniCard.vue';
import CardFlight from '../components/focus/CardFlight.vue';
import FileModal from '../components/code/FileModal.vue';
import FocusDock from '../components/focus/FocusDock.vue';
import type { DockRow, DockSection } from '../components/focus/dock';
import CardGallery from '../components/focus/CardGallery.vue';
import FocusChatBar from '../components/focus/FocusChatBar.vue';
import { runtimeFacts } from '../components/focus/card-runtime';
import { followCards, loadedCards, cardsWatch, cardsSettled } from '../focus-cards';
import {
  readFocusConfig, saveFocusConfig, readFocusState, saveFocusOps, focusApplied, focusDeck, manualItem,
  weightRows, actionPrompt, cardOf, KINDS, awaitingAgent
} from '../focus';
import { onPrefs } from '../prefs';
import type { PrefsOp } from '../prefs';
import { HANDOVER_GRACE_MS } from '../agent-await.mjs';
import { readPrompts, savePromptTemplate, resetPromptTemplate } from '../skills';
import type {
  FocusConfig, FocusState, FocusTask, CardAction, ManualTask, FocusKind, WeightRow
} from '../focus';
import { useStore } from 'vuex';
import { priorityQueue, rankInputs } from '../priority';
import type { PriorityItem } from '../priority';
import { listAllWorkspaces, currentOwner, workspaceProxyUrl } from '../api';
import type { DevWorkspace } from '../api';
import { listRanchers, deleteRancherInstance } from '../ranchers';
import {
  WORKSPACE_ROUTE, SETTINGS_ROUTE, DEV_PRODUCT, BLANK_CLUSTER
} from '../config/constants';
import type { RancherTarget } from '../ranchers';
import { tickAllTasks } from '../pr-body.mjs';
import { closingRefs } from '../linked-refs.mjs';
import {
  readMyWorkQueue, watchMyWorkQueue, scopedWork, assignToMe, requestReviewers, describePr, markReadyForReview, setIssueStatus, prBodyNow
} from '../github';
import type { GithubQueue } from '../github';
import { cardRow, stagePrompt, sayInWorkspace } from '../stage-actions';
import { holdPlace } from '../deck-place.mjs';
import type { StageRowItem } from '../stage-actions';
import { identityOf } from '../workspace-identity.mjs';
import { deleteWorkspace } from '../api';
import type { WorkspaceStatus } from '../workspace-status';
import type { GithubWork } from '../github';
import { startDevServer, stopDevServer } from '../workspace-tools';
import { dependabotData, dependabotReviews, DEFAULT_REPO } from '../reviews';
import { workspaceStatuses, readStatusNow, agentOf } from '../workspace-status';
import { conversationFor, panelConversation, queueForLater } from '../focus-agent';
import { sendToPane, paneCommand, conversationSnapshot, snapshotFromAnswer, refreshConversations } from '../conversations';
import { watch as watchPath, nudge } from '../events';
import type { ConversationSnapshot } from '../conversations';
import { reviewNotes } from '../focus-review';
import type { ReviewNote } from '../focus-review';
import { readArtifacts, NO_ARTIFACTS, subjectOf, cardContext, keepArtifacts, keptArtifacts, haveArtifacts, keptKeys } from '../focus-artifacts';
import type { CardArtifacts, CardComment, PoolIssue } from '../focus-artifacts';
import {
  startPrReview, startIssueFix, submitReview, approveWithNothing, approveAndMerge, mergePr, prDetail, prFile, linesPrompt
} from '../reviews';
import { movedNote } from '../review-anchors.mjs';
import { previewState } from '../previews';
import { updateComment, deleteComment } from '../reviews';
import '../design/focus.css';

/**
 * How long the deck will wait for the top card's detail before drawing it without. See load.
 *
 * Was three seconds, to avoid drawing a review pass before its findings arrived and replacing it
 * under somebody who had started reading. Measured: the first card is always cold, a card's read
 * is 0-4000ms, and the whole of load() finished at 13.1s with the deck, the first card, its body
 * and its settled state all appearing in the same frame - so the three seconds were spent at the
 * end of a chain nobody could see, and the race was lost about as often as it was won. A lost race
 * drew exactly the half-filled card the wait existed to prevent.
 *
 * A quarter of a second instead, which is long enough for the one case the wait is really for: a
 * return to a card already in `seen`, which resolves in a tick and draws complete. Everything
 * else draws the card's chrome now and fills its surface in, which is what `card__reading` and the
 * reserved facts band are for.
 */
const FIRST_PAINT_WAIT = 250;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const loading = ref(true);
/*
 * Reads still in flight that can put a card on an empty deck.
 *
 * `loading` means "the queue is being gathered", and it is turned off as soon as the queue is
 * ranked - correctly, because that is when the cards can be drawn. But some of what fills the
 * deck lands *after* that: the per-workspace statuses below are read behind the drawn deck and
 * call `reRank` when they arrive, and an item only becomes claimable once its status is in. On
 * a deck whose first ranking claims nothing, that left a window with the queue "loaded" and no
 * card in it, which is the one state the empty state reads as finished work - the green tick
 * and "Nothing is waiting on you", for the second before the cards appeared.
 *
 * So the empty state waits for these too. Only the empty state: the deck draws a card the
 * moment it has one, and this is read nowhere else.
 */
const filling = ref(0);

/*
 * The prompts somebody has edited, by key, shared with the workspace rail.
 *
 * Middle-clicking a button that sets an agent working opens what it sends; saving there writes
 * here and to the same store the rail reads, so a prompt is edited once and both places send
 * it. Read once for the page rather than per card: the deck mounts several cards at a time and
 * every one of them has these buttons.
 */
const promptEdits = ref<Record<string, string>>({});

onMounted(() => {
  readPrompts().then((found) => {
    promptEdits.value = found || {};
  }).catch(() => undefined);
});

/** Save what a button sends from now on, and keep sending it here without a reload. */
async function savePromptFor({ key, text }: { key: string; text: string }) {
  await savePromptTemplate(key, text);
  promptEdits.value = { ...promptEdits.value, [key]: text };
  say('Saved — that is what the button sends from now on.');
}

/** Put a button back on the prompt it shipped with. */
async function resetPromptFor(key: string) {
  await resetPromptTemplate(key);
  const { [key]: gone, ...rest } = promptEdits.value;

  promptEdits.value = rest;
  say('Back to the shipped prompt.');
}

/*
 * Not finished yet - the whole of it, not just the queue.
 *
 * `loading` is the queue alone, and it goes off the moment the queue is ranked. The deck can
 * still be empty after that: the per-workspace statuses are read behind it and an item is not
 * claimable until its status is in, and the card ConfigMaps may still be listing. One name for
 * all three, so the skeleton and the deck's empty state agree about when the page has an
 * answer. Read by both and nowhere else.
 */
const settling = computed(() => loading.value || filling.value > 0 || !cardsSettled.value);
const busy = ref(false);
const notice = ref('');
const error = ref('');

const items = ref<PriorityItem[]>([]);
const config = ref<FocusConfig>({
  cards: [], weights: {}, tasks: [], repos: [],
});

/**
 * The cards, from the modules that are loaded.
 *
 * The one source. `loadedCards` is seeded synchronously from the cards this extension ships and
 * then overridden per id by the ConfigMap watch, so this is correct on the first paint and
 * recomputes when a card is edited - which is what moves an edit through to the queue, since a
 * card's `rules` decide what work it draws.
 */
const cards = computed(() => Object.values(loadedCards.value)
  .filter((card) => card.module)
  .map((card) => cardOf(card.id, card.module)));
const state = ref<FocusState>({ pinned: [], snoozed: {}, done: {} });

const index = ref(0);
const direction = ref<1 | -1>(1);
const deckRef = ref<{ topRect(): DOMRect | null } | null>(null);

/** A rectangle, kept rather than held: a DOMRect read now is not a DOMRect read after a render. */
interface Box { top: number; left: number; width: number; height: number }

function boxOf(rect: DOMRect | null | undefined): Box | null {
  return rect && rect.width ? {
    top: rect.top, left: rect.left, width: rect.width, height: rect.height,
  } : null;
}

/**
 * The card in the air between the deck and the rail, if one is. See CardFlight.
 *
 * Both ends hide their own copy while this is set - `flyingPin` for the rail, `dropping` for the
 * deck - so the flying one is the only card on the screen.
 */
const flight = ref<{ task: FocusTask; from: Box; to: Box; mode: 'drop' | 'dock' } | null>(null);
const flyingPin = ref('');
const dropping = ref(false);

/**
 * Set before the state changes, not after: the deck re-renders on the assignment, and if it is
 * still allowed to turn at that moment it animates its own half of a movement the flight is
 * already drawing - the pinned card thrown off the bottom of the screen while its copy flies to
 * the dock.
 */
const quiet = ref(false);

function flightDone() {
  flight.value = null;
  flyingPin.value = '';
  dropping.value = false;
  quiet.value = false;
}

/** Where a pin sits in the rail, once it is there to measure. */
function slotOf(key: string): Box | null {
  const found = document.querySelector(`.focus__pins .pin[data-key="${ CSS.escape(key) }"]`);

  return boxOf(found?.getBoundingClientRect());
}

/**
 * The agent's comments for the card on top, when there are any.
 *
 * Read for the top card and nothing else: a pass is a dozen comments and each one carries a
 * hunk, so reading them for a deck of thirty would be thirty pull requests fetched to draw one.
 */
const notes = ref<ReviewNote[]>([]);

/*
 * Whether the last read of them failed, as opposed to finding nothing.
 *
 * `reviewNotes` is caught below and a failure becomes `[]`, which is byte-for-byte what a
 * pull request with no line findings returns - so the card had no way to tell a dev-api that
 * is restarting from an agent that left none, and said the same wrong thing about both. The
 * two want opposite words: one is "try again in a moment", the other is "there is nothing
 * here, go and look at the review".
 */
const notesFailed = ref(false);

const notesFor = ref('');

const store = useStore();

/**
 * The host's router, off this component's own instance.
 *
 * Not `useRouter()`. An extension is loaded as a UMD bundle with its own copy of vue-router, so
 * the composition helpers look for a router in *that* module's injection context and find
 * nothing - `replace` threw, the catch swallowed it, and the card never reached the URL. It
 * worked on the dev server, where the extension is compiled into the dashboard and there is only
 * one vue-router, which is the worst way for this to fail: right in development, silent in
 * production. `$router` on the instance proxy is the host's, always.
 */
const self = getCurrentInstance();
const router = computed(() => (self?.proxy as unknown as { $router?: Json })?.$router || null);

/**
 * Which card you are on, in the address bar.
 *
 * The deck is a place you come back to - you open a pull request from a card, read it, and come
 * back - and coming back to the top of the queue rather than to the card you left is the deck
 * losing your place. The queue key goes in the URL, so a reload, a new tab, or a link to
 * somebody else lands on the same card.
 *
 * The key, not the index: the queue is re-ranked on every load, and position 4 is a different
 * card tomorrow. `replace` rather than `push`, so turning the deck does not fill the back button
 * with thirty entries.
 */
const CARD_PARAM = 'card';

/** What the address bar says now, read from the window rather than through the router. */
function cardInUrl(): string {
  try {
    return new URLSearchParams(window.location.search).get(CARD_PARAM) || '';
  } catch {
    return '';
  }
}

/**
 * Written with `history.replaceState` rather than through the router.
 *
 * The router is the host's and a `replace` through it is a navigation the dashboard can decline;
 * this is the same URL by the end and cannot be declined, which is what makes it survive. Proven
 * on the installed plugin rather than assumed: a query set this way is still there sixteen
 * seconds and a deck turn later.
 */
function rememberInUrl(key: string) {
  if (loading.value || cardInUrl() === key) {
    return;
  }
  try {
    const url = new URL(window.location.href);

    if (key) {
      url.searchParams.set(CARD_PARAM, key);
    } else {
      url.searchParams.delete(CARD_PARAM);
    }
    window.history.replaceState(window.history.state, '', url);
  } catch {
    // A URL this browser will not parse is not worth failing a render over.
  }
}

/**
 * Everything else the card on top has to show, and which card it belongs to.
 *
 * Read for one card at a time, for the reason the notes are: every artifact is a network call or
 * several, and a deck of thirty would be thirty pull requests fetched to draw one. What is read
 * is the card's own `wants` - see focus-artifacts.ts.
 */
const artifacts = ref<CardArtifacts>(NO_ARTIFACTS);
const artifactsFor = ref('');

/** A read is in flight for the card on top, so it can say so instead of filling in. */
const readingNow = ref(false);

/**
 * Why the deck is empty, when the reason is that nothing is connected.
 *
 * Empty for a new install and empty for somebody who is finished look identical from here, and
 * the wrong one of those is a screen telling a person who has not started that they are done.
 * The queue is built from GitHub, so no token means nothing was ever read.
 */
const setupNeeded = ref('');

/**
 * Why the GitHub half of the deck cannot be had, when it cannot: a dev-api older than this page, a
 * poll that has never answered (my-work-standing.mjs). An empty deck then says this rather than that
 * the work is finished.
 */
const queueUnavailable = ref('');

/**
 * To Settings, where the token goes.
 *
 * Through `self.proxy.$router` and not `useRouter()`: a UMD-loaded extension gets its own copy of
 * vue-router, so the composable's injection never reaches the host's instance and resolves to
 * `undefined` - which works on the dev server and is silently dead in the installed plugin. The
 * card-in-URL was lost that way once already.
 */
function toSettings() {
  (self?.proxy as any)?.$router?.push({ name: SETTINGS_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } });
}

/** The advisories and the bot's pull requests the queue was built from; see readArtifacts. */
const alsoFrom = ref<{ alerts: Json[]; botPrs: Json[]; botReviews: Json }>({ alerts: [], botPrs: [], botReviews: null });

/** What every conversation in the agent pod is doing, from the watcher. Null until it answers. */
const agents = ref<ConversationSnapshot | null>(null);

/**
 * The read in flight, handed back to every caller.
 *
 * Two things ask for the top card's comments: the watcher below, when the card on top changes,
 * and the first load, which will not draw anything until they are in. Returning the same promise
 * means the second of those waits on the fetch the first started rather than racing it.
 */
let reading: Promise<void> = Promise.resolve();

function readNotes(): Promise<void> {
  const task = current.value;
  const pr = Number(/#(\d+)/.exec(task?.what || '')?.[1] || 0);

  /*
   * Whether the card on top asked for them, which is the question.
   *
   * It was `task.rule === 'review-findings'` - one of the three rules the review-pass card claims,
   * alongside `review-response` and `review-agent`. On either of the other two `notes` stayed
   * empty, the surface ladder fell through (that card's wants are notes/stat/checks/media: no
   * files, no comments, no reviewers), and what was left was the facts strip under a two-press
   * confirm that posts a review to GitHub you were never shown. The live deck only holds
   * review-findings items, so it never reproduced - it was a latent GitHub write.
   *
   * Not the pull request number alone, which was the first fix and is worse: `reviewNotes` keys off
   * the number, so every card with a `#` in it would read them - and a review-asked card that
   * happened to have stored findings would draw the agent's pass, because `notes` is the top rung
   * of the surface ladder. The card says what it wants (`wants` on CardDef); this asks it.
   */
  if (!task || !pr || !(task.card.wants || []).includes('notes')) {
    notes.value = [];
    notesFailed.value = false;
    notesFor.value = '';
    reading = Promise.resolve();

    return reading;
  }

  if (notesFor.value === task.key) {
    return reading;
  }

  notesFor.value = task.key;
  /*
   * The second answer, when each finding has its code.
   *
   * `reviewNotes` hands back the findings as soon as they are readable and calls this once the
   * pull request's diff has arrived, so the pass draws its list at comment latency and fills in
   * the code under each one. Guarded on the key for the same reason the `then` below is: the deck
   * may have been turned while the diff was in the air.
   */
  const alsoWithCode = (found: ReviewNote[]) => {
    if (notesFor.value === task.key) {
      notes.value = found;
    }
  };

  notesFailed.value = false;
  reading = reviewNotes(pr, undefined, alsoWithCode)
    .catch(() => {
      // Recorded rather than swallowed. The empty list still goes to the card, because a card
      // with stale findings on it is worse than one that says it could not read them.
      if (notesFor.value === task.key) {
        notesFailed.value = true;
      }

      return [] as ReviewNote[];
    })
    .then((found) => {
      // Turned again while this was in the air. A pull request with a lot of comments can take
      // long enough that two cards are in flight at once, and the slower one landing last would
      // put its comments on whatever card is now on top.
      if (notesFor.value === task.key) {
        notes.value = found;
      }
    });

  return reading;
}

/** Who you are, for telling your own comments from everybody else's. */
const me = ref('');

/*
 * ── What else is running ──────────────────────────────────────────────────────────────────────
 *
 * The deck shows one card. These two corners are what is behind it: the workspaces, and the
 * Ranchers they are pointed at. Read once with everything else and not polled - a dock that
 * re-read the cluster every few seconds to draw two dots would cost more than the deck does.
 */
const spaces = ref<DevWorkspace[]>([]);
const ranchers = ref<RancherTarget[]>([]);
/** What each workspace needs, as the sidebar's own rows read it. See workspace-status.ts. */
const spaceStatus = ref<Record<string, Json>>({});

/**
 * The issue a workspace is the fix of, 0 for none: what its row says it is for (step 17, its
 * Installation's labels), not the number its name spells. A workspace this page has not listed is
 * read by its name.
 */
function issueOf(name: string): number {
  return identityOf(spaces.value.find((ws) => ws.name === name) || { name }).issue || 0;
}

/**
 * The workspaces, saying what the sidebar's rows say about them.
 *
 * Its state is whether the pod is up, which is not the useful half: what a workspace row is read
 * for is what the work in it needs - "needs you", "working", "stopped" - and that is the status
 * the queue was already built from, so it costs nothing to put it here.
 */
const workspaceRows = computed<DockRow[]>(() => spaces.value
  .filter((ws) => !ws.preview)
  .map((ws) => {
    const status = spaceStatus.value[ws.name];

    return {
      id:    ws.name,
      name:  ws.name,
      state: status?.label || ws.state,
      up:    ws.state === 'running',
      bad:   ws.state === 'failed',
      tone:  status?.tone || 'muted',
      note:  status?.title || '',
      actions: [
        { id: 'server', label: ws.state === 'running' ? 'Stop the dev server' : 'Start the dev server', icon: 'server' },
        { id: 'app', label: 'Open the app', icon: 'expand' },
      ],
    };
  }));

const rancherRows = computed<DockRow[]>(() => ranchers.value.map((target) => ({
  id:    target.url || target.id,
  name:  target.name,
  state: target.phase,
  up:    target.phase === 'ready' || target.phase === 'host',
  bad:   target.phase === 'error',
  tone:  target.phase === 'error' ? 'bad' : target.phase === 'ready' || target.phase === 'host' ? 'good' : 'busy',
  // What it is doing, while it is doing something; once it is up its address is the useful half.
  note:  target.detail || (target.url ? host(target.url) : ''),
  // The three the sidebar's own Rancher rows offer. The host is this dashboard's own Rancher and
  // is not something to delete from a popover in the corner of a deck.
  actions: [
    ...(target.url ? [{ id: 'copy', label: 'Copy the address', icon: 'copy' }] : []),
    ...(target.url && target.kind !== 'host' ? [{ id: 'open', label: 'Open it', icon: 'expand' }] : []),
    ...(target.kind !== 'host' ? [{ id: 'delete', label: 'Delete this Rancher, with its cluster and node', icon: 'trash', danger: true }] : []),
  ],
})));

/** The status badge's lists, in the order they are read: the work, then where it runs. */
const statusSections = computed<DockSection[]>(() => [
  {
    key: 'workspaces', label: 'Workspaces', rows: workspaceRows.value, here: current.value?.workspace || '', empty: 'No workspaces. A card that needs one offers to make it.',
  },
  {
    key: 'ranchers', label: 'Ranchers', rows: rancherRows.value, empty: 'No Rancher instances.',
  },
]);

/**
 * A row pressed in the status card: a workspace opens its page, a Rancher opens its address.
 *
 * In the script rather than the template, because a template cannot see `window`: the Rancher
 * corner's handler was `window.open(...)` written inline, which is `undefined.open` there, so
 * pressing a Rancher did nothing but throw.
 */
function openFromStatus({ id, section }: { id: string; section: string }) {
  if (section === 'workspaces') {
    openWorkspace(id);
  } else if (id) {
    window.open(id, '_blank', 'noopener');
  }
}

/** Just the host, for a dock row: a full URL in a 340px card is a line of ellipsis. */
function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * What a dock row's own controls do.
 *
 * The same acts the sidebar's rows offer, so the two places agree: a workspace's dev server and
 * its running app, and a Rancher's address, its page and its removal. Which row it was comes back
 * with the press, so this needs no state of its own.
 */
async function actOnRow(row: DockRow, action: string) {
  busy.value = true;
  try {
    if (action === 'server') {
      const ws = spaces.value.find((entry) => entry.name === row.id);
      const running = ws?.state === 'running';

      await (running ? stopDevServer(row.id) : startDevServer(row.id));
      say(running ? `Stopping the dev server in ${ row.id }.` : `Starting the dev server in ${ row.id }.`);
      spaces.value = await listAllWorkspaces().catch(() => spaces.value);
    } else if (action === 'app') {
      const ws = spaces.value.find((entry) => entry.name === row.id);

      if (ws?.state !== 'running') {
        say('Start the dev server first; then this opens the running build.');
      } else {
        window.open(workspaceProxyUrl(ws.name, ws.port, ws.scheme), '_blank', 'noopener');
      }
    } else if (action === 'copy') {
      await navigator.clipboard.writeText(row.id).catch(() => undefined);
      say('Address copied.');
    } else if (action === 'open') {
      window.open(row.id, '_blank', 'noopener');
    } else if (action === 'delete') {
      const target = ranchers.value.find((entry) => (entry.url || entry.id) === row.id);

      if (!target) {
        return;
      }
      await deleteRancherInstance(store, target.name);
      say(`${ target.name } is being removed.`);
      ranchers.value = await listRanchers(store).catch(() => ranchers.value);
    }
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/** Open a workspace in the product's own page for it. */
function openWorkspace(name: string) {
  // The host's router when there is one; its own URL when there is not.
  const go = router.value;

  if (go) {
    go.push({ name: WORKSPACE_ROUTE, params: { cluster: '_', workspace: name } }).catch(() => undefined);
  } else {
    window.location.href = `${ window.location.pathname.replace(/\/focus$/, '') }/workspaces/${ encodeURIComponent(name) }`;
  }
}

let readingArtifacts: Promise<void> = Promise.resolve();


/**
 * Read the cards either side of this one, quietly.
 *
 * The next card is the one you are most likely to ask for, and its artifacts take as long to
 * arrive as this card's did. Doing it now costs nothing you can see - the card on top is already
 * drawn - and turns the next turn into a redraw rather than a fetch. `prDetail` keeps its own TTL
 * cache, so this warms that too and the saving outlives the map above.
 *
 * Deliberately after the current card has settled, and never for a card already held: a prefetch
 * that races the thing you are looking at is a prefetch that makes the page slower.
 */
function prefetchNeighbours() {
  const around = [deck.value[index.value + 1], deck.value[index.value - 1]].filter(Boolean);

  for (const task of around) {
    const wants = task.card.wants || [];

    if (!wants.length || haveArtifacts(task.key)) {
      continue;
    }
    readArtifacts(task, wants, store, me.value, work.value, { ...alsoFrom.value, agents: agents.value })
      .then((found) => keepArtifacts(task.key, found))
      .catch(() => undefined);
  }
}

function readTheArtifacts(): Promise<void> {
  const task = current.value;
  const wants = task?.card.wants || [];

  if (!task || !wants.length) {
    artifacts.value = NO_ARTIFACTS;
    artifactsFor.value = '';
    readingNow.value = false;
    readingArtifacts = Promise.resolve();

    return readingArtifacts;
  }

  if (artifactsFor.value === task.key) {
    return readingArtifacts;
  }

  /*
   * Already read: draw it now, with no spinner and no fetch.
   *
   * This is what makes turning back instant, and what the prefetch above is for.
   */
  const held = keptArtifacts(task.key);

  if (held) {
    artifactsFor.value = task.key;
    artifacts.value = held;
    readingNow.value = false;
    readingArtifacts = Promise.resolve();
    prefetchNeighbours();

    return readingArtifacts;
  }

  artifactsFor.value = task.key;
  // Cleared first: the card is about to draw, and last card's evidence under this card's title
  // is worse than a card with nothing under it for a second.
  artifacts.value = NO_ARTIFACTS;
  readingNow.value = true;
  readingArtifacts = readArtifacts(task, wants, store, me.value, work.value, { ...alsoFrom.value, agents: agents.value })
    .catch(() => NO_ARTIFACTS)
    .then((found) => {
      keepArtifacts(task.key, found);
      // Turned again while this was in the air; see readNotes for the same guard.
      if (artifactsFor.value === task.key) {
        artifacts.value = found;
        readingNow.value = false;
        // Only once this card is drawn: the neighbours are never worth a slower card on top.
        prefetchNeighbours();
      }
    });

  return readingArtifacts;
}

/**
 * One sheet, four sections.
 *
 * It was four buttons in the header opening four sheets, which is four things to learn about a
 * page whose whole claim is that it shows you one thing at a time. Everything that is not the
 * deck is behind the one control the bar already had.
 */
const settings = ref(false);
const section = ref<'queue' | 'weights' | 'cards' | 'new' | 'repos'>('queue');

/** The four, with what each one is for: the dialog draws the rail and the heading from this. */
const sections = computed(() => [
  {
    id: 'queue', label: 'Waiting', count: deck.value.length, about: 'Everything in the deck, in the order it will be dealt. Picking one brings it to the top.',
  },
  {
    id: 'weights', label: 'Order', count: rows.value.filter((row) => row.count).length, about: 'What decides that order: every rule that can put something in the queue, and what it is worth.',
  },
  {
    id: 'cards', label: 'Cards', count: cards.value.length, about: 'What a kind of waiting work looks like when it reaches the top, and what its buttons do.',
  },
  {
    id: 'new', label: 'Yours', count: (config.value.tasks || []).length, about: 'Anything no system knows about. It is ranked with everything else, which is the point.',
  },
  {
    id:    'repos',
    label: 'Data Sources',
    /*
     * Named for what it is rather than for its one section. Everything the deck knows comes
     * from somewhere, and today that somewhere is GitHub repositories; a page called Repos
     * could only ever hold repositories, and the next source would have had nowhere to go.
     */
    count: (config.value.repos || []).length + (config.value.without || []).length,
    about: 'Where the deck looks. The searches behind the queue are personal - work assigned to you, authored by you, waiting on your review - and those mean something across the whole of GitHub, so with nothing set here the deck carries every repository you have ever touched.',
  },
]);

/* ── Which repositories the queue may look in ─────────────────────────────────────────────── */

const repoDraft = ref('');

/** `owner/name`, which is the only thing GitHub will take as a `repo:` qualifier. */
const repoOk = computed(() => /^[\w.-]+\/[\w.-]+$/.test(repoDraft.value.trim()));

async function saveRepos(repos: string[], without = config.value.without || []) {
  busy.value = true;
  try {
    await saveFocusConfig({ repos, without });
    config.value = { ...config.value, repos, without };
    // Re-read, because this changes what the queue is allowed to contain rather than how it is
    // drawn: leaving the old items up under a new scope would be the wrong deck with a right
    // setting.
    await load();
    say(repos.length ? `Looking in ${ repos.length } ${ repos.length === 1 ? 'repository' : 'repositories' }.` : 'Looking everywhere again.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

function addRepo() {
  const repo = repoDraft.value.trim();

  if (!repoOk.value || (config.value.repos || []).includes(repo)) {
    return;
  }
  repoDraft.value = '';
  saveRepos([...(config.value.repos || []), repo]);
}

const dropRepo = (repo: string) => saveRepos((config.value.repos || []).filter((one) => one !== repo));

/**
 * Keep this one out, whatever the searches find.
 *
 * The other half of scoping, and the half the page was missing: naming every repository you do
 * want is fine for one or two and useless when the deck draws from five and one of them is
 * noise. This says "not that one" - `-repo:` in the query, so it never arrives rather than
 * arriving and being thinned.
 */
const excludeRepo = (repo: string) => saveRepos(
  (config.value.repos || []).filter((one) => one !== repo),
  [...new Set([...(config.value.without || []), repo])],
);

/** Let it back in. */
const allowRepo = (repo: string) => saveRepos(
  config.value.repos || [],
  (config.value.without || []).filter((one) => one !== repo),
);

/*
 * The repositories the deck is actually drawing from, and how much from each.
 *
 * Not the same list as `config.repos`, and that is the point. With nothing configured the
 * searches are personal rather than repository-scoped - `author:@me` means something across
 * the whole of GitHub - so the panel said "Looking everywhere" and listed nothing, which is
 * true and useless: "everywhere" is the one answer that does not tell you where. The deck in
 * front of you has already answered it, so this counts the work that came back.
 *
 * Read off `work` and not off the deck. The deck is filtered - pinned held back, snoozed gone,
 * anything no card claims dropped - and a repository you are being asked to scope the search to
 * is one the *search* reached, not one that survived the ranking afterwards.
 */
const reposSeen = computed<{ repo: string; count: number }[]>(() => {
  const found = work.value;
  const tally = new Map<string, number>();

  for (const group of [found?.reviewing, found?.mine, found?.issues, found?.unassigned]) {
    for (const item of group || []) {
      const repo = String((item as { repo?: string }).repo || '');

      if (repo) {
        tally.set(repo, (tally.get(repo) || 0) + 1);
      }
    }
  }

  return [...tally.entries()]
    .map(([repo, count]) => ({ repo, count }))
    // An excluded one is not reaching the deck, whatever the last read said.
    .filter((row) => !(config.value.without || []).includes(row.repo))
    .sort((a, b) => b.count - a.count || a.repo.localeCompare(b.repo));
});

/** Scope the search to one of the repositories it already reached, in a press. */
const onlyRepo = (repo: string) => saveRepos([...(config.value.repos || []), repo]);

/** The conversation the bar *is*, made the first time somebody opens, types or asks. */
const chatOpen = ref(false);
const conversation = ref('');

/**
 * The bar, so a card can put a question into it.
 *
 * A template ref rather than `provide`/`inject`: a UMD-loaded extension gets its own copy of
 * vue, so an injection that crosses the extension boundary resolves to `undefined` - it works
 * on the dev server and is dead in the installed plugin. Explicit, down one level, cannot break
 * that way.
 */
const bar = ref<InstanceType<typeof FocusChatBar> | null>(null);

/**
 * The workspace that conversation belongs to, when it belongs to one.
 *
 * A workspace's conversation runs in that workspace's own pod, so the pane needs the argv rather
 * than the Studio's default - the shape WorkspaceReview.vue uses. Empty for the panel's own.
 */
const chatWorkspace = ref('');

/**
 * Ask, in the bar, where the person is already looking.
 *
 * This used to end in `openAgentPanel` - the shell's terminal drawer - so every one of the ten
 * asks on these cards threw you out of the deck and covered the card you had asked about. Then
 * it queued the prompt through the agent API and pointed the bar at the conversation, which put
 * the answer in the right place but sent the question behind the chat's back: the bar could not
 * show it as yours, could not say when claude had not recorded it, and could not put it in the
 * log with everything else you had asked.
 *
 * So the card's question goes through the bar's own send - the same path as something typed into
 * it, see chat-conversation.ts. The one thing that cannot go that way is a conversation whose
 * pane will not take a paste yet (a workspace still coming up), and that falls back to the
 * queue, which is read when the conversation finally starts.
 */
/** Open the bar on this card's conversation, saying nothing yet: the rail's "Ask the agent". */
async function openChatOn(task: FocusTask | null): Promise<string> {
  const where = await conversationFor(task).catch(() => ({ id: '', workspace: '' }));

  if (!where.id) {
    say('Nothing here can hold a conversation yet.');

    return '';
  }

  conversation.value = where.id;
  chatWorkspace.value = where.workspace;
  chatOpen.value = true;
  // The bar's conversation is derived from these two props; it has to see them before it sends.
  await nextTick();

  return where.id;
}

async function askHere(task: FocusTask | null, prompt: string): Promise<string> {
  const id = await openChatOn(task);

  if (!id) {
    return '';
  }

  const said = await bar.value?.ask(prompt);

  if (!said) {
    await queueForLater(task, prompt).catch(() => {});
    say('Queued \u2014 it runs when the conversation starts.');
  }

  return id;
}

/**
 * Moved when a hand-off's grace window runs out (see `handToAgent`). Nothing else announces that
 * moment - the snapshot only moves when a conversation does - so a card whose prompt was never
 * picked up stayed aside until something unrelated happened to change.
 */
const graceEnds = ref(0);

/** Everything the queue has, drawn: pinned ones are marked and then held back from the deck. */
const all = computed<FocusTask[]>(() => {
  void graceEnds.value; // a dependency only: the deck is judged at the time it is drawn

  return focusDeck(items.value, { ...config.value, cards: cards.value }, state.value, agents.value);
});
const pinned = computed(() => all.value.filter((task) => task.pinned));

/*
 * Whether the pins have a column: only when something is pinned. While the queue is still being
 * read it goes by the prefs instead, so a deck drawn before the pinned cards have arrived is not
 * drawn wide and then pushed sideways when they land - the reason the column used to be there
 * whether or not anything was in it.
 */
const pinLane = computed(() => pinned.value.length > 0 || (loading.value && state.value.pinned.length > 0));

/*
 * The status badge's width, so the chat bar keeps clear of it (`--bar-side`). Measured rather
 * than assumed, because what it says - "28 running", "3 need you" - is what sets it.
 */
const statusMark = ref<{ $el?: Element } | null>(null);
const statusW = ref(0);
let statusSeen: ResizeObserver | null = null;

onMounted(() => {
  const el = statusMark.value?.$el;

  if (!(el instanceof Element) || typeof ResizeObserver === 'undefined') {
    return;
  }
  statusSeen = new ResizeObserver(() => {
    statusW.value = Math.ceil(el.getBoundingClientRect().width);
  });
  statusSeen.observe(el);
});
onBeforeUnmount(() => statusSeen?.disconnect());
const deck = computed(() => all.value.filter((task) => !task.pinned));
const current = computed(() => deck.value[index.value] || null);

/**
 * The top card's stage actions, where its work is a workspace at a stage: what the standard view
 * offers there, computed the same way (stage-actions.ts), plus the one a card needs and the rail
 * does not - "Request a change", see `cardRow`. Null for anything else - a card with no workspace,
 * or one whose kind has no stages - which keeps the card's own.
 */
const stageNow = computed<StageRowItem[] | null>(() => {
  const name = current.value?.workspace || '';
  const status = (name ? spaceStatus.value[name] : null) as WorkspaceStatus | null;

  if (!status || !status.stage || (status.kind !== 'fix' && status.kind !== 'review')) {
    return null;
  }
  const row = cardRow(status, status.stage, issueOf(name));

  return row.length ? row : null;
});

/*
 * The card being read stays the card being read when the deck changes under it.
 *
 * The place was only an index, so a card leaving or arriving above it moved the reader without a
 * turn: a card handed to an agent that went after somebody had moved on took the next one with it,
 * and an agent finishing put its card back above and stepped them back one. See `holdPlace`.
 *
 * `sync`, so the index is still the one into the deck as it was when the change lands. Not while
 * loading: until the first draw the better ranking simply wins, as `reRank` has it, and `askedFor`
 * puts the card the URL names on top. A card that leaves from under the reader is dealt forward,
 * the way the deck turns, whichever way it was last turned.
 */
watch(deck, (now, before) => {
  if (loading.value || !before?.length) {
    return;
  }
  const place = holdPlace(before, now, index.value);

  if (place.left) {
    direction.value = 1;
  }
  if (place.index !== index.value) {
    index.value = place.index;
  }
}, { flush: 'sync' });

/*
 * A card coming back from its agent is read again before it is believed.
 *
 * The deck ranks from the statuses read when the page loaded, and the agent the card went to has
 * usually changed the work under it: put up for review, a branch with no PR is now a draft. So the
 * card came back as it went - "Put it up for review" again, over a pull request that existed. Read
 * again as it returns, it comes back as what the work is now. `load` does the same for the ones an
 * agent handed back while the page was shut.
 */
const heldNow = computed(() => {
  void graceEnds.value;

  return Object.keys(state.value.awaiting || {}).filter((key) => awaitingAgent(key, state.value, agents.value));
});

watch(heldNow, (now, before) => {
  if (loading.value) {
    return;
  }
  for (const key of before || []) {
    const name = now.includes(key) ? '' : (items.value.find((item) => item.key === key)?.workspace || '');

    if (name) {
      void rereadWorkspace(name);
    }
  }
});

/** Set by each `load`: one workspace read again, and the queue ranked again with it. */
let rereadOne: ((name: string) => Promise<void>) | null = null;

/** Set by each `load`: dev-api's GitHub queue as pushed, ranked again with what that load read. */
let queuePushed: ((queue: GithubQueue) => void) | null = null;

/** What a queue says about the deck: the setup it needs, or why it cannot be had. */
function heardQueue(queue: GithubQueue) {
  setupNeeded.value = queue.standing.state === 'setup' ? queue.standing.note : '';
  queueUnavailable.value = queue.standing.state === 'unavailable' ? queue.standing.note : '';
}

async function rereadWorkspace(name: string) {
  if (rereadOne) {
    await rereadOne(name).catch(() => undefined);

    return;
  }
  // Before the first ranking has its GitHub reads there is nothing to rank again with: the
  // status alone, for the card's own stage row.
  const next = await readStatusNow(name).catch(() => null);

  if (next) {
    spaceStatus.value = { ...spaceStatus.value, [name]: next as unknown as Json };
  }
}

/** How many are behind the ones this column names. The row that says so opens the whole queue. */

const rows = computed<WeightRow[]>(() => weightRows(items.value, config.value.weights));
const snoozedCount = computed(() => Object.keys(state.value.snoozed).length);

/** Rule id to how many things it is holding, which is what makes a card definition legible. */
const counts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {};

  for (const row of rows.value) {
    out[row.id] = row.count;
  }

  return out;
});

/** The first few of the deck, for the weights panel to show what the ranking is doing. */
const top = computed(() => deck.value.slice(0, 5).map((task) => ({
  what: task.what, title: task.title, needs: task.needs, score: task.score, kind: task.card.kind,
})));

/* ── Loading ──────────────────────────────────────────────────────────────────────────────── */

/*
 * The snapshot, re-read on a timer and on coming back to the tab.
 *
 * Ten seconds, and a GET rather than an exec - which is why this can exist at all. The deck had no
 * interval of any kind: every card on it was as of the moment the page loaded, so an agent that
 * finished while you were reading the card above it stayed finished and invisible. Assigning the
 * ref is enough; `all` is a computed over it, so the card returns without a re-rank.
 *
 * `document.hidden` is checked because a background tab moving cards is a background tab moving
 * them under somebody who will come back to it, and because there is no reason to pay for it.
 */
const SNAPSHOT_POLL_MS = 10_000;

onMounted(() => {
  /*
   * `watch` rather than the interval this used to be: the snapshot arrives on the page's one
   * socket, pushed when it actually changes, and `SNAPSHOT_POLL_MS` is now only the floor the hub
   * reads at and the cadence this falls back to while the socket is down. The visibility listener
   * stays: a tab coming back wants the snapshot *now* rather than at the next push, and the hub
   * holds the last value, so `nudge` answers from cache without a round trip to the pod.
   */
  const stop = watchPath('/conversations', (answer) => {
    /*
     * `document.hidden` still gates this, and the reason is the one in the comment above: a
     * background tab moving cards is a background tab moving them under somebody who will come
     * back to it. What changed is only that a hidden tab now declines a value it was *given*
     * rather than declining to go and ask for one.
     *
     * Which is why coming back forces the read. Declining a push consumes it - the hub has
     * already recorded that text as delivered - so an unforced re-read on return compares equal
     * to a change nothing acted on and notifies nobody. `force` forgets that text, so the value
     * that arrived while nobody was looking lands exactly once, on return.
     */
    if (document.hidden) {
      return;
    }

    const seen = snapshotFromAnswer(answer);

    if (seen) {
      agents.value = seen;
    }
  }, { every: SNAPSHOT_POLL_MS });
  const wake = () => {
    if (!document.hidden) {
      nudge('/conversations', { force: true });
    }
  };

  document.addEventListener('visibilitychange', wake);
  /*
   * Pins, snoozes and set-aside cards made in another tab or on another device, as they are made
   * (step 13): the preferences' push carries the whole stored Focus state, with this tab's own changes
   * still on their way laid over it. Taken only when it differs, so a seen mark elsewhere does not
   * re-rank the deck.
   */
  const stopPrefs = onPrefs((prefs) => {
    if (JSON.stringify(prefs.focus) !== JSON.stringify(state.value)) {
      state.value = prefs.focus;
    }
  });

  onBeforeUnmount(() => {
    stop();
    stopPrefs();
    document.removeEventListener('visibilitychange', wake);
  });
});

/**
 * Put the card aside until the agent it has just set working has something to say.
 *
 * Every agentic verb ends the same way - an agent is now working and the card is not yours to move
 * - and the deck's own answer to that was nothing: the card stayed on top, with a primary button
 * that would have started a second conversation in the same workspace.
 *
 * What is stored is the counters, not a time. See `awaitingAgent` in focus.ts.
 */
async function handToAgent(task: FocusTask, conversation: string) {
  if (!conversation) {
    return;
  }

  const seen = agents.value?.conversations?.[conversation];

  await remember([{
    op:    'set',
    path:  `focus.awaiting.${ task.key }`,
    value: {
      conversation,
      epoch:  agents.value?.epoch || '',
      bornAt: seen?.bornAt || '',
      stops:  seen?.stops ?? 0,
      asks:   seen?.asks ?? 0,
      at:     new Date().toISOString(),
    },
  }]);
  // The listing runs every thirty seconds and the pane has just been typed into, so ask it to look
  // now: without this the deck is comparing against counters the agent is about to leave behind.
  void refreshConversations().then(() => conversationSnapshot()).then((fresh) => {
    agents.value = fresh || agents.value;
  });
  // And judged again when the grace window ends, whether or not anything has moved by then.
  setTimeout(() => {
    graceEnds.value += 1;
  }, HANDOVER_GRACE_MS + 1000);
  say('Put aside until the agent stops.');
}

async function load() {
  error.value = '';
  try {
    /*
     * Four reads that need nothing from each other, together.
     *
     * These were a `Promise.all` of two, then an awaited `currentOwner`, then an awaited
     * `listAllWorkspaces` - three round trips deep before the queue's own reads could start, and
     * none of the later ones used a result of the earlier ones. Serial by accident, which is the
     * cheapest kind of slow to fix.
     */
    const [cfg, st, who, workspaces, seen] = await Promise.all([
      readFocusConfig(),
      readFocusState(),
      currentOwner().catch(() => ''),
      listAllWorkspaces().catch(() => []),
      // One GET, not an exec, so it rides with the rest of the load rather than behind the
      // fifteen-second throttle an exec had to have.
      conversationSnapshot().catch(() => null),
    ]);

    agents.value = seen;

    config.value = cfg;
    state.value = st;
    me.value = who;

    // The same reads My Work's Priority tab makes, for the same reasons - see refreshPriority
    // there. `workspaceStatuses` hands back what has been read so far and starts a read for the
    // rest; the second pass over the ones it had nothing for is below, behind the drawn deck.
    spaces.value = workspaces;
    // The Ranchers are the one read here that nothing else needs, so it is allowed to be slow and
    // allowed to fail: a corner with no dots in it is not a reason for the deck not to draw.
    listRanchers(store).then((found) => {
      ranchers.value = found;
    }).catch(() => undefined);

    /*
     * The three reads the queue is built from besides the workspaces', started and deliberately not
     * waited for: nothing local needs them, so they run while the rest of this happens.
     *
     * The queue is dev-api's since step B4b (GET /my-work/queue), the events poll's searches: one
     * in-cluster read where the page's own searches were this load's slowest (364KB in 7.7s), and
     * pushed when it moves (below). A queue that cannot be had is not "nothing waiting": no token is
     * the setup the deck asks for, and anything else - a dev-api older than this page - is said where
     * the empty state would be.
     */
    const workSoon = readMyWorkQueue().then((queue) => {
      heardQueue(queue);

      return scopedWork(queue, cfg.repos, cfg.without);
    });
    const dependSoon = dependabotData(DEFAULT_REPO).catch(() => null);
    const botReviewsSoon = dependabotReviews().catch(() => ({}));

    // The cheap one, and the only one the first draw needs: what the workspaces have already said.
    const cached = await workspaceStatuses(workspaces).catch(() => ({}));
    const statuses: Record<string, Json> = { ...cached };

    spaceStatus.value = statuses as Record<string, Json>;

    /*
     * The ranking, from whatever is known at the time it is called: rankInputs, which My Work's Priority tab ranks with too (priority.ts), with this
     * deck's config. The agent is read at ranking time (`agentOf`), not the one that came with the
     * status: `statuses` is a copy taken once, an agent moves far more often than the work it is on,
     * and the rules that read it are the loudest here - a question outranks everything.
     */
    const rank = (known: Record<string, Json>, found: Json, dependabot: Json, botReviews: Json) => priorityQueue(rankInputs({
      work:       found,
      statuses:   known as Record<string, WorkspaceStatus>,
      // As listed, so the queue reads what each is for from its labels (step 17), not its name.
      workspaces,
      dependabot,
      botReviews,
      repo:       DEFAULT_REPO,
      agentOf,
      weights:    cfg.weights,
      tasks:      cfg.tasks,
      repos:      cfg.repos,
      without:    cfg.without,
    }));

    /* Put the card the URL asked for on top, if it is in the queue we have. */
    const askedFor = () => {
      const asked = cardInUrl();
      const at = asked ? deck.value.findIndex((task) => task.key === asked) : -1;

      if (at >= 0) {
        index.value = at;
      }

      return at >= 0;
    };

    /*
     * Drawn from what is local, before GitHub has answered - but only if there is anything to draw.
     *
     * An empty queue drawn early is worse than a skeleton: the deck's empty state says the work is
     * finished, and saying that for eight seconds to somebody with twenty-six things waiting is a
     * wrong answer rather than a slow one. Most of this queue does come from GitHub, so this is
     * the honest version of "draw early": it happens when the local reads alone have something.
     */
    items.value = rank(statuses, null, null, {});

    /*
     * `deck`, not `items` - the difference between "something was read" and "there is a card on
     * screen".
     *
     * The queue is filtered on its way to the deck: pinned ones are held back, snoozed ones are
     * gone, an item whose agent is being waited on is dropped, and an item no card claims draws
     * nothing. So a local read could answer with twenty items and still leave the deck empty,
     * which cleared the flag and let the empty state announce that the work was finished - the
     * exact thing the note above guards against, measured against the wrong number.
     */
    const drewEarly = deck.value.length > 0;

    if (drewEarly) {
      askedFor();
      loading.value = false;
    }

    /*
     * The ranking the page is really for, and the card being read held across it.
     *
     * Held by key rather than by position, and only once the person has moved the deck themselves
     * or asked for a card by URL: before that there is nothing to disturb, and the better ranking
     * should simply win. After it, a card that moves out from under somebody is the thing this
     * guards against.
     */
    /* What the last ranking was built from, so a later one can be built from the same thing. */
    let lastWork: Json = null;
    let lastDepend: Json = null;
    let lastBotReviews: Json = {};

    const reRank = () => {
      const held = index.value > 0 || cardInUrl() ? current.value?.key : '';

      items.value = rank(statuses, lastWork, lastDepend, lastBotReviews);

      if (!held) {
        return;
      }

      const moved = deck.value.findIndex((task) => task.key === held);

      if (moved >= 0 && moved !== index.value) {
        index.value = moved;
      }
    };

    const [found, dependabot, botReviews] = await Promise.all([workSoon, dependSoon, botReviewsSoon]);

    lastWork = found;
    lastDepend = dependabot;
    lastBotReviews = botReviews;

    // A card back from its agent, read again and ranked again: see `heldNow`. With this load's
    // GitHub reads, not new ones - what changed is the one workspace.
    rereadOne = async(name: string) => {
      statuses[name] = await readStatusNow(name).catch(() => statuses[name]);
      spaceStatus.value = { ...statuses } as Record<string, Json>;
      reRank();
    };
    // The queue as dev-api pushes it when its poll moves it: ranked again now, with this load's other
    // reads. One that cannot be had leaves the deck as it was, under the reason.
    queuePushed = (queue: GithubQueue) => {
      heardQueue(queue);
      const scoped = scopedWork(queue, cfg.repos, cfg.without);

      if (scoped) {
        lastWork = scoped;
        work.value = scoped;
        reRank();
      }
    };

    work.value = found;
    alsoFrom.value = {
      alerts: (dependabot?.groups || []) as Json[],
      botPrs: ((dependabot?.prs || []) as Json[]).map((pr: Json) => ({ ...pr, number: pr.number })),
      // The bumps card lists the ones nobody has reviewed, which is what the queue collapsed.
      botReviews,
    };

    if (drewEarly) {
      reRank();
    } else {
      items.value = rank(statuses, found, dependabot, botReviews);
      askedFor();
      loading.value = false;
    }

    /*
     * The rest of what the workspaces know, read behind the drawn deck.
     *
     * This was awaited before the queue was built, and it is the heaviest thing here after the
     * search: a read per unread workspace, each around a dozen GitHub calls server-side. Measured
     * on the live deck: ten of them, 868KB, all of it before the first card. Only the card on top
     * can be read, and the ranking it affects is a refinement - without it a review workspace is
     * ranked by what GitHub alone can see, and the findings its agent has already left are missed.
     */
    /*
     * And the ones an agent handed back while the page was shut, where the status was read before
     * the agent stopped: the card comes back as what the work is now. See `heldNow`.
     */
    const handedBack = Object.entries(st.awaiting || {})
      .filter(([key]) => key.startsWith('ws:') && !awaitingAgent(key, st, seen))
      .filter(([key, held]) => {
        const status = statuses[key.slice(3)] as Json;
        const stopped = Date.parse(seen?.conversations?.[held.conversation]?.changedAt || held.at) || 0;

        return status && (status.readAt || 0) < stopped;
      })
      .map(([key]) => key.slice(3));
    const unread = [...new Set([
      ...Object.entries(statuses).filter(([, status]) => !(status as Json).readAt).map(([name]) => name),
      ...handedBack,
    ])];

    if (unread.length) {
      filling.value += 1;
      Promise.all(unread.map(async(name) => {
        statuses[name] = await readStatusNow(name).catch(() => statuses[name]);
      })).then(() => {
        spaceStatus.value = { ...statuses } as Record<string, Json>;
        reRank();
      }).catch(() => undefined).finally(() => {
        filling.value -= 1;
      });
    }

    // The top card's own detail, briefly, so a card already read draws complete.
    //
    // The first card is usually a review pass, and a review pass is a different card once its
    // comments are in - a column of findings with the code around each one, rather than a title
    // and a line. Flipping `loading` here would draw the plain one, hold it for as long as that
    // fetch takes, and then replace it under somebody who had started reading. Cards change
    // because you turned the deck, not because the page is still catching up.
    //
    // Capped, because this is a pull request being read over the network and the deck is the
    // page. Waiting is better than flickering; waiting forever is not, and a card that fills in
    // three seconds late is a card nobody had started reading yet.
    await Promise.race([
      Promise.all([readNotes(), readTheArtifacts()]),
      new Promise((done) => setTimeout(done, FIRST_PAINT_WAIT)),
    ]);
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    loading.value = false;
  }
}

onMounted(load);

/*
 * What the card loader can prove about this page, where anyone can read it.
 *
 * Put here rather than behind a flag because the three facts it reports are the ones that decide
 * whether a card held in a ConfigMap can be drawn at all, and two of them are properties of
 * Rancher rather than of our code - which is exactly the shape of the `useRouter()` fault, where
 * something worked on the dev server and was silently dead in the installed plugin.
 */
let unfollow: (() => void) | null = null;

onMounted(() => {
  (window as any).__focusRuntime = runtimeFacts();

  /*
   * Follow the cards held outside the bundle.
   *
   * The request goes through the store rather than `fetch`, because `management/request` carries
   * the dashboard's own credentials and error handling; the *watch* cannot, since that dispatch
   * parses a whole JSON body and a watch never ends - so `followCards` streams that one with
   * `fetch`, same-origin against the same proxy path.
   */
  unfollow = followCards((url) => store.dispatch('management/request', { url }));

  // Where a probe can see what the watch is doing. See focus-cards.ts.
  (window as any).__focusCards = {
    cards: loadedCards, watch: cardsWatch, settled: cardsSettled, store,
  };

  /* The reading state, so a stuck spinner can be told from a slow fetch. */
  (window as any).__focusRead = {
    now: readingNow, forKey: artifactsFor, current: () => current.value?.key || '', held: () => keptKeys(),
  };
});

onBeforeUnmount(() => {
  unfollow?.();
  unfollow = null;
});

/* dev-api's GitHub queue, pushed whenever its poll moves it: the deck is ranked again then. */
let unwatchQueue: (() => void) | null = null;

onMounted(() => {
  unwatchQueue = watchMyWorkQueue((queue) => queuePushed?.(queue));
});

onBeforeUnmount(() => {
  unwatchQueue?.();
  unwatchQueue = null;
  queuePushed = null;
});

/* ── Turning the deck ─────────────────────────────────────────────────────────────────────── */

watch(current, () => {
  readNotes();
  readTheArtifacts();
  rememberInUrl(current.value?.key || '');
}, { immediate: true });

// The first card is settled by the time loading ends, and `rememberInUrl` holds its tongue until
// then - so this is what puts the opening card in the URL when nothing asked for one.
watch(loading, (busyNow) => {
  if (!busyNow) {
    rememberInUrl(current.value?.key || '');
  }
});

function go(step: 1 | -1) {
  if (!deck.value.length) {
    return;
  }
  direction.value = step;
  index.value = (index.value + step + deck.value.length) % deck.value.length;
}

function jumpTo(target: number) {
  if (target === index.value || target < 0 || target >= deck.value.length) {
    return;
  }
  direction.value = target > index.value ? 1 : -1;
  index.value = target;
}

/** Keep the index on something after the deck has shrunk under it. */
function settle() {
  if (index.value >= deck.value.length) {
    index.value = Math.max(0, deck.value.length - 1);
  }
}

/* ── What a card's buttons do ─────────────────────────────────────────────────────────────── */

/**
 * Take the change now; write it down in the background.
 *
 * The assignment is synchronous, so the deck and the rail have already re-rendered by the time
 * this returns a promise - which is what lets an animation start on the frame after the click
 * rather than after a round trip to the API server.
 *
 * Since step 13 what is written is the change itself, by key (a pin added, a snooze set), never this
 * tab's whole Focus state, so another tab's pins and snoozes made meanwhile are not undone; and every
 * tab's change arrives here by the preferences' push (onPrefs, below). A write that fails is taken
 * back by that same push of what is stored, and said.
 */
function remember(ops: PrefsOp[]): Promise<void> {
  const next = focusApplied(state.value, ops);

  state.value = next;

  return saveFocusOps(next, ops).catch((e) => {
    error.value = (e as Error)?.message || String(e);
  });
}

function say(message: string) {
  notice.value = message;
  setTimeout(() => {
    if (notice.value === message) {
      notice.value = '';
    }
  }, 3200);
}

/**
 * Pin, or put it back.
 *
 * One movement with two directions, and in both of them the card travels: it is the same card
 * before and after, in a different place, and the only honest way to draw that is to move it.
 * Neither direction is a turn of the deck - nothing is being dealt - so neither is drawn by the
 * deck's transition. See CardFlight for what replaced it and why.
 */
function pin(task: FocusTask, from?: DOMRect) {
  const on = state.value.pinned.includes(task.key);

  say(on ? `${ task.what } is back in the deck.` : `${ task.what } is pinned.`);

  return on ? putBack(task, from) : putAway(task);
}

/**
 * Off the deck and into the rail: it shrinks along the way into the miniature it becomes.
 *
 * Measured before anything moves, because the card is about to stop being the card on top. The
 * rail's own copy is held back until it lands, so the dock does not fill before the card
 * arrives in it.
 */
async function putAway(task: FocusTask) {
  const from = boxOf(deckRef.value?.topRect());

  quiet.value = true;
  flyingPin.value = task.key;
  void remember([{ op: 'add', path: 'focus.pinned', value: task.key }]);
  settle();
  await nextTick();

  const to = slotOf(task.key);

  if (from && to) {
    flight.value = {
      task, from, to, mode: 'dock',
    };
  } else {
    flyingPin.value = '';
    quiet.value = false;
  }
}

/**
 * Out of the rail and back onto the deck: it grows from the dock and is laid on top.
 *
 * `from` is the pin's own rectangle, measured in the click before any of this runs. The deck is
 * put on the card first, silently - `dropping` suppresses its turn and hides the card it would
 * have drawn - so that what lands is the only one there was.
 */
async function putBack(task: FocusTask, from?: DOMRect) {
  const start = boxOf(from);

  quiet.value = true;
  void remember([{ op: 'remove', path: 'focus.pinned', value: task.key }]);
  settle();
  await nextTick();

  const at = deck.value.findIndex((entry) => entry.key === task.key);

  if (at < 0) {
    quiet.value = false;

    return;
  }

  dropping.value = true;
  index.value = at;
  await nextTick();

  const to = boxOf(deckRef.value?.topRect());

  if (start && to) {
    flight.value = {
      task, from: start, to, mode: 'drop',
    };
  } else {
    dropping.value = false;
    quiet.value = false;
  }
}

/** The prompts edited in the standard view's editor (middle click on a stage action), read once. */
let railPrompts: Promise<Record<string, string>> | null = null;

/**
 * One of the stage's actions, run from its card: the same calls the standard view makes for it.
 *
 * Where the rail opens something only it has - the Jira triage panel - the workspace's own page is
 * opened instead, where that is the press. Prompts are the rail's, edited ones included, and go
 * where the rail sends them (sayInWorkspace): the conversation on show there, else the one the
 * action is about, else the newest of the workspace's own.
 */
async function runStage(task: FocusTask, action: CardAction) {
  const name = task.workspace;
  const status = (name ? spaceStatus.value[name] : null) as WorkspaceStatus | null;

  if (!name || !status) {
    say('This card has no workspace at a stage to act on.');

    return;
  }
  const issue = issueOf(name);
  const pr = status.pr || subjectOf(task).pr;
  const repo = spaces.value.find((ws) => ws.name === name)?.repo || cardRepo();

  railPrompts = railPrompts || readPrompts().catch(() => ({}));
  const edited = await railPrompts;
  /*
   * Said to the agent, and then the card is the agent's: put aside until it stops, which is what
   * takes it off the deck and brings the next card up. It comes back when the agent stops - with
   * the stage moved on, as a different card, when the work did what it was asked.
   */
  const tell = async(title: string, text: string, reuse = !title) => {
    say(`${ action.label }: sending it to the agent…`);
    const sent = await sayInWorkspace(name, title, text, { reuse, from: title, pr });

    await handToAgent(task, sent.conversation.id);
    say(`${ action.label }: ${ sent.started ? `started as ${ title || 'a new conversation' }` : `sent to ${ sent.conversation.title || 'the workspace conversation' }${ sent.running ? '' : ', which is starting again to read it' }` }. The card is put aside until the agent stops.`);
  };

  if (action.skill) {
    const title = action.skill.fresh ? `${ action.skill.label } #${ pr || issue }` : '';

    await tell(title, stagePrompt({ run: '', skill: action.skill }, status, issue, name, repo, edited), !action.skill.fresh);

    return;
  }
  switch (action.run) {
  case 'startFix':
    if (edited.startFix) {
      setIssueStatus(repo, issue).catch(() => null);
      await tell(`Fix #${ issue }`, stagePrompt({ run: 'startFix' }, status, issue, name, repo, edited), true);
    } else {
      await handToAgent(task, await pickUpTheIssue(task));
    }
    break;
  case 'startReview':
    if (edited.startReview) {
      await tell(`Review #${ pr }`, stagePrompt({ run: 'startReview' }, status, issue, name, repo, edited), true);
    } else {
      await handToAgent(task, await pickUpTheReview(task));
    }
    break;
  case 'openPr':
    await tell('', stagePrompt({ run: 'openPr' }, status, issue, name, repo, edited), true);
    say('Putting it up for review: the agent pushes the branch, uploads the recordings and opens a draft PR. The card is put aside until it stops; the draft comes back as a card of its own.');
    break;
  case 'requestChange': {
    // Typed on the card (FocusCard's request box) and sent as it was typed, to the conversation
    // the rail would send it to: the one the work was done in, started again if it had stopped.
    const request = String(action.prompt || '').trim();

    if (!request) {
      say('Say what should change first.');
      break;
    }
    await tell('', request, true);
    break;
  }
  case 'answerFeedback':
    await tell(`Feedback on #${ pr }`, stagePrompt({ run: 'answerFeedback' }, status, issue, name, repo, edited), true);
    break;
  case 'reviewAgain':
    await tell('', stagePrompt({ run: action.run }, status, issue, name, repo, edited), true);
    break;
  case 'markReady': {
    const body = await prBodyNow(repo, pr);
    const checked = tickAllTasks(body);

    if (checked !== body) {
      await describePr(repo, pr, { body: checked });
    }
    await markReadyForReview(repo, pr);
    const issueRef = issue ? { repo, number: issue } : closingRefs(body, repo)[0] || null;

    if (issueRef) {
      await setIssueStatus(issueRef.repo, issueRef.number, ['review', 'in review']).catch(() => null);
    }
    say(`PR #${ pr } checklist checked and marked ready for review.`);
    await load();
    break;
  }
  case 'merge':
    await mergePr(pr, repo);
    say(`PR #${ pr } merged.`);
    await load();
    break;
  case 'requestChanges':
    await finishReview(task, { ...action, event: 'REQUEST_CHANGES', withComments: true });
    break;
  case 'shipWithComments':
    await finishReview(task, { ...action, event: 'APPROVE', withComments: true });
    break;
  case 'postComments':
    await finishReview(task, { ...action, event: 'COMMENT', withComments: true });
    break;
  case 'openApprove':
    await finishReview(task, { ...action, event: 'APPROVE', withComments: false });
    break;
  case 'focusAsk':
  case 'openTab':
    // The conversation, which here is the bar: opened on this workspace's, ready to be typed into.
    await openChatOn(task);
    break;
  case 'remove':
    await deleteWorkspace(store, name);
    say(`Deleting ${ name }. Its PR and the conversations' transcripts stay.`);
    await load();
    break;
  default:
    openWorkspace(name);
  }
}

/** From the rail: the same act, with where it was on the way in. */
function unpin(task: FocusTask, event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement)?.getBoundingClientRect();

  return pin(task, rect);
}

async function snooze(task: FocusTask, hours: number) {
  const until = new Date(Date.now() + hours * 3600 * 1000);

  await remember([{ op: 'set', path: `focus.snoozed.${ task.key }`, value: until.toISOString() }]);
  settle();
  say(`${ task.what } comes back ${ hours >= 24 ? `in ${ Math.round(hours / 24) } day${ hours >= 48 ? 's' : '' }` : `in ${ hours } hours` }.`);
}

async function done(task: FocusTask) {
  await remember([{ op: 'set', path: `focus.done.${ task.key }`, value: new Date().toISOString() }]);
  settle();
  say(`${ task.what } is off the deck.`);
}

async function act({ task, action }: { task: FocusTask; action: CardAction }) {
  busy.value = true;
  error.value = '';
  try {
    if (action.verb === 'stage') {
      await runStage(task, action);
    } else if (action.verb === 'snooze') {
      await snooze(task, action.hours || 8);
    } else if (action.verb === 'done') {
      await done(task);
    } else if (action.verb === 'url' && task.url) {
      window.open(task.url, '_blank', 'noopener');
    } else if (action.verb === 'open') {
      /*
       * It opens the thing. It used to post a prompt.
       *
       * `open` dispatched to `askHere(task, 'Open … and tell me where it stands')`, so
       * answer-agent's primary button - on the one card that exists because an agent has stopped
       * and is waiting on you - started a second conversation asking where things stand instead of
       * taking you to the conversation. Four other cards carried the same mislabelled button, each
       * beside an `ask` that is also a prompt: two of a card's four controls did the same kind of
       * thing and one of them was dressed as navigation. The prompt behaviour is the card's `ask`;
       * this is `openWorkspace`, which is what the label says and what the header's workspace chip
       * has always called.
       */
      if (task.workspace) {
        openWorkspace(task.workspace);
      } else if (task.url) {
        window.open(task.url, '_blank', 'noopener');
      } else {
        say('There is nowhere to open this: it has no workspace and no link.');
      }
    } else if (action.verb === 'ask') {
      // `askHere` answers with the conversation it put the prompt in, which is the one this card
      // is now waiting on. Nothing about the card can move until that agent stops, so it goes.
      await handToAgent(task, await askHere(task, actionPrompt(action, task, promptEdits.value)));
    } else if (action.verb === 'share') {
      await openTheBuild(task, action.kind || 'dashboard');
    } else if (action.verb === 'review') {
      // Makes a workspace and starts an agent in it, so the card is the agent's until it stops.
      await handToAgent(task, await pickUpTheReview(task));
    } else if (action.verb === 'fix') {
      // Makes a workspace and starts an agent in it, so the card is the agent's until it stops.
      await handToAgent(task, await pickUpTheIssue(task));
    } else if (action.verb === 'post') {
      await postTheReview(task);
    } else if (action.verb === 'finish') {
      await finishReview(task, action);
    } else if (action.verb === 'merge') {
      await mergeIt(task);
    } else if (action.verb === 'merge-green') {
      await mergeTheGreenOnes(task);
    } else if (action.verb === 'ask-all') {
      await askReviewer(task, (artifacts.value?.reviewers?.suggested || []).map((one) => one.who));
    } else if (action.verb === 'ready') {
      await readyForReview(task);
    } else if (action.verb === 'create-pr') {
      await openThePr(task);
    } else if (action.verb === 'describe') {
      await describeIt(task);
    }
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/**
 * The file somebody asked to see all of, and where in it they were.
 *
 * Every code view on a card offers this - a hunk, a comment's lines, a file in the change - and
 * all three hand over the same two things: which file, and which lines were on screen. Reading it
 * is the page's job rather than theirs, because only the page knows that these lines came from a
 * pull request and which commit to read them at.
 */
const whole = ref<{ path: string; mark: [number, number]; pr: number } | null>(null);

function openWholeFile(task: FocusTask, value: { path: string; mark: [number, number] }) {
  const { pr } = subjectOf(task);

  if (!pr || !value.path) {
    say('There is no file behind this one to open.');

    return;
  }
  whole.value = { path: value.path, mark: value.mark, pr };
}

/**
 * The file at the commit the review is of - not at the branch's tip, which has moved on - and the
 * patch that goes with it, so the whole file keeps this change's colours.
 *
 * The patch used to be taken from `artifacts.files`, which is empty on the card that opens this
 * most: a review pass asks for `notes`, not `files`, because its subject is the agent's comments
 * and each one already carries its own hunk. So the lookup found nothing, the modal fell back to
 * plain text, and the one thing you opened the file to put in context - the changed lines - was
 * the one thing drawn like everything else. Both come off the same `prDetail`, which is already
 * cached from reading the comments.
 */
async function readWholeFile(): Promise<{ text: string; patch: string }> {
  const at = whole.value;

  if (!at) {
    return { text: '', patch: '' };
  }
  const detail = await prDetail(at.pr, cardRepo()).catch(() => null);
  const file = (detail?.files || []).find((entry: Json) => entry.path === at.path);
  const text = await prFile(at.pr, at.path, detail?.meta?.headSha || detail?.meta?.headRef || 'HEAD', cardRepo());

  return { text, patch: file?.patch || '' };
}

/* ── The verbs that are typical of one kind of work ───────────────────────────────────────── */

/** What the queue was built from, kept so the pool artifact does not ask GitHub a second time. */
const work = ref<GithubWork | null>(null);

/** Out of draft: the one act at that stage GitHub's own UI was otherwise needed for. */
/*
 * Putting a draft up for review, with the one thing that stops it.
 *
 * The draft card's own evidence row read "1 failing, 35 passed" while its primary offered
 * ready-for-review without qualification - one step milder than the mismatch the my-pr/red-pr
 * split was made to fix, and the same shape. The check state is already on the card, so the
 * button can read it: a red draft is not ready, and saying so beats letting it go up and be
 * bounced. It names the way round, as the merge does, rather than simply refusing.
 */
async function readyForReview(task: FocusTask) {
  const { pr } = subjectOf(task);

  if (!pr) {
    return;
  }

  // `ci.failing`, not the length of the list: the list is at most six failures by name, so a
  // pull request with nine of them used to be told it had six. See CardCi in focus-artifacts.
  const red = artifacts.value.ci?.failing || 0;

  if (red) {
    error.value = `${ task.what } has ${ red } check${ red > 1 ? 's' : '' } failing. Fix the build, or mark it ready on GitHub if you mean to.`;

    return;
  }
  const prRepo = cardRepo();
  const body = await prBodyNow(prRepo, pr);
  const checked = tickAllTasks(body);

  if (checked !== body) {
    await describePr(prRepo, pr, { body: checked });
  }
  await markReadyForReview(prRepo, pr);
  const issueRef = closingRefs(body, prRepo)[0] || null;

  if (issueRef) {
    await setIssueStatus(issueRef.repo, issueRef.number, ['review', 'in review']).catch(() => null);
  }
  say(`${ task.what } checklist checked and marked ready for review.`);
  await done(task);
}

/**
 * Open the pull request for a branch that has the work on it.
 *
 * The branch and the base come from the workspace, and the title from the issue it is for, so
 * this is one press rather than a form. The description is deliberately left for the agent to
 * draft - see the `describe-pr` card - because a pull request opened with an empty body is the
 * state that card exists to catch, and writing it here from the commit messages would be worse
 * than either.
 */
async function openThePr(task: FocusTask) {
  const name = task.workspace;

  if (!name) {
    error.value = 'There is no workspace behind this card to put up for review.';

    return;
  }
  /*
   * Through the agent, as the stage's own "Put it up for review" goes (see runStage): the branch
   * is usually not on GitHub yet, and the API cannot open a pull request from a branch it cannot
   * see - so this created nothing, and said so in an error drawn behind the chat bar.
   */
  const status = (spaceStatus.value[name] || null) as WorkspaceStatus | null;
  const issue = issueOf(name);
  const repo = spaces.value.find((ws) => ws.name === name)?.repo || DEFAULT_REPO;

  railPrompts = railPrompts || readPrompts().catch(() => ({}));
  say('Putting it up for review: sending it to the agent…');
  const sent = await sayInWorkspace(name, '', stagePrompt({ run: 'openPr' }, status, issue, name, repo, await railPrompts), { reuse: true });

  await handToAgent(task, sent.conversation.id);
  say('Putting it up for review: the agent pushes the branch, uploads the recordings and opens a draft PR. The card is put aside until it stops; the draft comes back as a card of its own.');
}

/**
 * Say what it does.
 *
 * The agent drafts it into the conversation first - that is the `ask` action on the same card -
 * and this is the one that writes. It refuses rather than inventing: a description written from
 * the diff by this page, with no reading of the issue behind it, is the thin description it is
 * supposed to be replacing.
 */
async function describeIt(task: FocusTask) {
  const { pr } = subjectOf(task);
  const drafted = artifacts.value.body.trim();

  if (!pr) {
    return;
  }
  if (!drafted) {
    await askHere(task, `For ${ task.what }: read the diff, the commits and the issue it closes, then rewrite the pull request description on GitHub - what it changes, why, and what a reviewer should check.`);
    say('Asked the agent to write it, since there was nothing to post.');

    return;
  }
  await describePr(cardRepo(), pr, { body: drafted });
  say(`${ task.what } now says what it does.`);
}

/** Take an issue out of the pool: assign it, then start the fix the way the Create page would. */
async function takeIssue(task: FocusTask, issue: PoolIssue) {
  busy.value = true;
  try {
    await assignToMe(issue.repo || DEFAULT_REPO, issue.number, me.value);
    const started = await startIssueFix(store, { number: issue.number, title: issue.title }, issue.repo || DEFAULT_REPO);

    say(`#${ issue.number } is yours; the fix is starting in ${ started.workspace }.${ started.boardError ? ` Its board status could not be set to Working: ${ started.boardError }` : '' }`);
    await load();
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/**
 * Ask for a review, from the card that noticed nobody had been asked.
 *
 * One name from a candidate row, or every name the card found from the footer's primary - which is
 * the act that card is named for and was its smallest control. `requestReviewers` always took a
 * list; this was the only caller and it only ever passed one.
 */
async function askReviewer(task: FocusTask, who: string | string[]) {
  const { pr } = subjectOf(task);
  const whom = (Array.isArray(who) ? who : [who]).filter(Boolean);

  if (!pr || !whom.length) {
    return;
  }
  busy.value = true;
  try {
    const { asked, refused } = await requestReviewers(cardRepo(), pr, whom);

    if (asked.length) {
      say(`Asked ${ asked.join(', ') } to review ${ task.what }.`);
      artifactsFor.value = '';
      readTheArtifacts();
    } else {
      error.value = `GitHub would not ask ${ whom.join(', ') }: ${ Object.values(refused)[0] || 'refused' }`;
    }
  } finally {
    busy.value = false;
  }
}

/**
 * Open what is already running.
 *
 * The card knows there is one because the evidence band drew it, so this is the same link - the
 * point of the button is that it is under your thumb rather than two tabs away.
 */
async function openTheBuild(task: FocusTask, kind: 'dashboard' | 'storybook') {
  // The one asked for, else whatever is up: an agent that shared a whole Rancher rather than a
  // static build put up the more useful thing, and a button that refused it on a technicality
  // would be refusing the answer to the question it was pressed to ask.
  const live = artifacts.value.live.find((entry) => entry.kind === kind)
    || artifacts.value.live.find((entry) => entry.url);
  const url = live?.url || (task.workspace
    ? (await previewState(store, task.workspace, 'local', kind).catch(() => null))?.url
    : '');

  if (url) {
    window.open(url, '_blank', 'noopener');

    return;
  }
  say(`Nothing is serving ${ kind === 'storybook' ? 'Storybook' : 'a build' } for this yet.`);
}

/** Pick up a review: the workspace, the checkout and the agent, as the Create page would. */
async function pickUpTheReview(task: FocusTask): Promise<string> {
  const { pr, repo } = subjectOf(task);

  if (!pr) {
    say('Nothing here to review.');

    return '';
  }
  const started = await startPrReview(store, { number: pr, title: task.title }, repo);

  say(`Review started in ${ started.workspace }.`);

  // The conversation it started, so the card can be put aside until that agent stops.
  return started.conversation?.id || '';
}

/** The same for an issue: a fix workspace, on a branch, with the issue in front of it. */
async function pickUpTheIssue(task: FocusTask): Promise<string> {
  const { issue, repo } = subjectOf(task);

  if (!issue) {
    say('Nothing here to fix.');

    return '';
  }
  const started = await startIssueFix(store, { number: issue, title: task.title }, repo);

  say(`Fix started in ${ started.workspace }.${ started.boardError ? ` Its board status could not be set to Working: ${ started.boardError }` : '' }`);

  return started.conversation?.id || '';
}

/**
 * Post what the agent wrote, as a review on GitHub.
 *
 * Only the comments that survived the pass: ReviewPass has already dropped the ones you threw
 * out, so what goes up is what is left. The card asked before getting here - see `confirm`.
 */
async function postTheReview(task: FocusTask) {
  const { pr } = subjectOf(task);

  if (!pr) {
    return;
  }
  const { posted, url, moved } = await submitReview(pr, cardRepo());

  say(posted ? `Posted ${ posted } comment${ posted === 1 ? '' : 's' } on ${ task.what }.${ movedNote(moved) }` : 'Nothing was left to post.');
  if (url) {
    window.open(url, '_blank', 'noopener');
  }
  await done(task);
}

/**
 * End the review: the verdict, and whether the findings go with it.
 *
 * These four were `ask` prompts - "use the my-pr-review-submit skill … approve it" - which is a
 * conversation, a model and a skill lookup standing between a button and one POST to GitHub.
 * The call was always right here: `submitReview` already resolves each finding's evidence,
 * posts the review with its event and stamps what it sent. An agent was being asked to decide
 * nothing and could fail at it.
 *
 * It also means the button can say what happened. A prompt's answer arrives in a transcript as
 * prose; this returns a count and a URL, so the card can report "approved, 3 comments posted"
 * and open the review.
 */
async function finishReview(task: FocusTask, action: CardAction) {
  const { pr } = subjectOf(task);

  if (!pr) {
    return;
  }
  const event = action.event || 'COMMENT';

  if (!action.withComments) {
    const { url, unsent } = await approveWithNothing(pr, cardRepo());

    say(unsent
      ? `Approved ${ task.what } with nothing said. ${ unsent } finding${ unsent === 1 ? '' : 's' } stayed in the workspace unsent.`
      : `Approved ${ task.what }.`);
    if (url) {
      window.open(url, '_blank', 'noopener');
    }
    await done(task);

    return;
  }

  const { posted, url, moved } = await submitReview(pr, cardRepo(), event);
  const verdict = { APPROVE: 'Approved', REQUEST_CHANGES: 'Asked for changes on', COMMENT: 'Commented on' }[event];

  say(`${ verdict } ${ task.what } with ${ posted } comment${ posted === 1 ? '' : 's' }.${ movedNote(moved) }`);
  if (url) {
    window.open(url, '_blank', 'noopener');
  }
  await done(task);
}

/**
 * Merge it.
 *
 * Two things this has to get right that the button cannot say.
 *
 * Whose it is. `approveAndMerge` approves first, which is what a dependabot bump wants and what
 * GitHub refuses on your own pull request - "can not approve your own" - so a merge of your own
 * would have thrown before it ever merged. So: yours is merged, somebody else's is approved and
 * merged.
 *
 * Whether it is green. A red pull request is one of the two things that puts a card of your own
 * in this deck at all, so the button is right there under a card that says it is failing. This
 * does not merge it; GitHub will, for anyone who means it, and saying so is better than either
 * doing it quietly or hiding the button.
 */
/**
 * The repository the card on screen is about.
 *
 * Every action below acted on rancher/dashboard by name, so a card for a pull request anywhere
 * else - a harvester one, say - approved, merged, marked ready or asked for reviewers against
 * whatever number that is in the dashboard, and was told 404 when there was nothing there. The
 * PR summary has carried `repo` all along (focus-artifacts, PrSummary).
 */
function cardRepo(): string {
  return artifacts.value?.pr?.repo || DEFAULT_REPO;
}

async function mergeOne(pr: number): Promise<string> {
  const detail = await prDetail(pr, cardRepo()).catch(() => null);
  const mine = String(detail?.meta?.author || '').toLowerCase() === me.value.toLowerCase();

  if (mine) {
    await mergePr(pr, cardRepo());

    return '';
  }

  const { steps } = await approveAndMerge(pr, cardRepo());
  const failed = steps.find((step) => !step.ok);

  return failed ? `${ failed.step }: ${ failed.note || 'failed' }` : '';
}

async function mergeIt(task: FocusTask) {
  const { pr } = subjectOf(task);

  if (!pr) {
    return;
  }

  if (artifacts.value.ci?.failing) {
    error.value = `${ task.what } is red. Merge it on GitHub if you mean to.`;

    return;
  }

  const trouble = await mergeOne(pr);

  if (trouble) {
    error.value = trouble;

    return;
  }
  say(`${ task.what } is merged.`);
  await done(task);
}

/**
 * One bump off the list, from its own row.
 *
 * The row offers the press only where the bot's own list says the build is green - `Merge` on a
 * red bump is the mistake the my-pr/red-pr split was made to stop - and the list is read again
 * afterwards, so a merged bump leaves the card rather than sitting there merged.
 */
async function mergeBump(row: { number: number; package: string; state: string }) {
  if (row.state !== 'green') {
    error.value = `${ row.package } is not green. Merge it on GitHub if you mean to.`;

    return;
  }
  busy.value = true;
  error.value = '';
  try {
    const trouble = await mergeOne(row.number);

    if (trouble) {
      error.value = trouble;

      return;
    }
    say(`${ row.package } is merged.`);
    await load();
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/**
 * Every green bump on the card, one after the other.
 *
 * The whole reason the bumps are one card: nine identical green bumps are one decision made once,
 * not nine turns of the deck. Sequential and stopping at the first refusal, because the
 * interesting outcome of a bulk merge is the one that did not go through - and it says how far it
 * got, which a silent partial failure does not.
 */
async function mergeTheGreenOnes(task: FocusTask) {
  const green = (artifacts.value.bumps || []).filter((row) => row.state === 'green');
  /*
   * Green is not the same as safe.
   *
   * The single bump's own card says it in as many words - "crosses a major: a major version can
   * change or remove what this repository uses, worth reading the changelog before it goes in" -
   * and on the live pile the one green row was `ts-node 8.10.2 → 10.9.2`, which is a major, and
   * was exactly what this merged. A bulk press is for the formalities; a major is the case the
   * other card exists for, so it stays behind its own row's `Merge` where it can be seen first.
   */
  const major = green.filter((row) => row.major);
  const take = green.filter((row) => !row.major);

  if (!take.length) {
    error.value = green.length
      ? `${ green.length === 1 ? 'The only green one crosses' : `All ${ green.length } green ones cross` } a major. Merge those from their own row, after reading the changelog.`
      : 'None of them is green.';

    return;
  }

  let merged = 0;

  for (const row of take) {
    const trouble = await mergeOne(row.number).catch((e: Error) => e?.message || String(e));

    if (trouble) {
      error.value = `${ row.package }: ${ trouble }${ merged ? ` (${ merged } merged first)` : '' }`;
      break;
    }
    merged += 1;
  }

  if (merged) {
    say(`${ merged } bump${ merged > 1 ? 's' : '' } merged.${ major.length ? ` ${ major.length } crossing a major left for you to read.` : '' }`);
  }
  await load();
  if (merged === take.length && !major.length) {
    await done(task);
  }
}

/**
 * A question about a run of code in the change, sent where every other question goes.
 *
 * `linesPrompt` is the same wording the pull request page uses, so the agent is answering the
 * question it already knows how to answer rather than a second phrasing of it.
 */
async function askAboutCode(task: FocusTask, value: { path: string; label: string; code: string; text: string }) {
  const { pr } = subjectOf(task);
  const line = Number(/(\d+)/.exec(value.label)?.[1] || 0);

  busy.value = true;
  try {
    await askHere(task, pr
      ? linesPrompt(pr, {
        path: value.path, line, startLine: null, side: 'RIGHT', code: value.code,
      }, value.text)
      : `About ${ value.path } ${ value.label }:\n\n\`\`\`\n${ value.code }\n\`\`\`\n\n${ value.text }`);
    say('Asked — the reply arrives in the bar.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/**
 * Make the workspace this card has none of.
 *
 * Which kind depends on what the card is: a pull request gets a review workspace, an issue gets a
 * fix. The card already declares which through its own actions - that is what `review` and `fix`
 * mean - so this reads the answer off the definition rather than guessing from the task.
 */
async function makeWorkspaceFor(task: FocusTask) {
  const verbs = task.card.actions.map((action) => action.verb);

  if (verbs.includes('review')) {
    await pickUpTheReview(task);
  } else if (verbs.includes('fix')) {
    await pickUpTheIssue(task);
  } else {
    say('There is nothing here to make a workspace from.');
  }
}

/**
 * Answer the agent, with the key it listed.
 *
 * The whole of what answering a claude dialog means: the pane is a terminal, and its numbered
 * list wants the number. Nothing is interpreted here - the key sent is the one the pane printed
 * beside the label that was pressed - because guessing at a dialog this view cannot see the rest
 * of is how you answer the wrong question.
 */
async function answerTheAgent(task: FocusTask, value: { key: string; label: string }) {
  const turn = artifacts.value.agent;

  if (!turn?.conversation) {
    error.value = 'That conversation is no longer there to answer.';

    return;
  }
  busy.value = true;
  try {
    await sendToPane(turn.conversation, value.key);
    say(`Answered "${ value.label }".`);
    // It is going to do something now, so what was on the card is already out of date.
    artifactsFor.value = '';
    setTimeout(() => readTheArtifacts(), 1500);
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/** Answer one of the comments waiting on this change, with the comment in front of the agent. */
async function replyTo(task: FocusTask, value: { comment: CardComment }) {
  const { comment } = value;

  busy.value = true;
  try {
    await askHere(task, [
      `On ${ task.what }, ${ comment.author } said this${ comment.path ? ` about ${ comment.path }${ comment.line ? `:${ comment.line }` : '' }` : '' }:`,
      '',
      comment.body,
      '',
      'Draft a reply, and say whether it needs a change to the code. Do not push anything.',
    ].join('\n'));
    say('Asked — the reply arrives in the bar.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

async function ask(task: FocusTask) {
  busy.value = true;
  try {
    await askHere(task, `About ${ task.what }${ task.title ? ` (${ task.title })` : '' }: ${ task.needs }. What should I know before I start?`);
    say('Asked — the reply arrives in the bar.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

/* ── The pass over the agent's comments ───────────────────────────────────────────────────── */

/**
 * What you decided about one of the agent's comments, written back to the comment.
 *
 * Keeping one approves it - which is what makes it go out when the review is submitted -
 * rewording it writes the new text, and dropping it deletes it. The card is where the
 * judgement happens; this is where it lands.
 */
async function resolveNote({ note, verdict, body }: { note: ReviewNote; verdict: string; body?: string }) {
  try {
    if (verdict === 'dropped') {
      await deleteComment(note.pr, note.commentId, cardRepo());
      notes.value = notes.value.filter((entry) => entry.id !== note.id);
    } else if (verdict === 'edited' && body) {
      await updateComment(note.pr, note.commentId, { body, status: 'approved' }, cardRepo());
    } else if (verdict === 'good') {
      await updateComment(note.pr, note.commentId, { status: 'approved' }, cardRepo());
    }
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  }
}


/* ── The weights ──────────────────────────────────────────────────────────────────────────── */

async function setWeight(id: string, value: number) {
  const weights = { ...config.value.weights, [id]: value };

  config.value = { ...config.value, weights };
  // Re-ranked here rather than on the next load, so the bar you are dragging moves the queue
  // beside it. The save is what makes it last.
  items.value = items.value
    .map((item) => (item.rule === id ? { ...item, score: value } : item))
    .sort((a, b) => b.score - a.score || a.what.localeCompare(b.what));
}

async function saveWeights() {
  busy.value = true;
  try {
    await saveFocusConfig({ weights: config.value.weights });
    say('The weights are saved.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

async function resetWeights() {
  config.value = { ...config.value, weights: {} };
  await saveFocusConfig({ weights: {} }).catch(() => {});
  await load();
  say('Back to the weights that shipped.');
}

/* ── Tasks somebody wrote down ────────────────────────────────────────────────────────────── */

const draft = ref<ManualTask>({
  id: '', title: '', needs: '', why: '', score: 60, kind: 'issue', url: '', workspace: '', created: '',
});

function blankDraft() {
  draft.value = {
    id: '', title: '', needs: '', why: '', score: 60, kind: 'issue', url: '', workspace: '', created: '',
  };
}

async function addTask() {
  if (!draft.value.title.trim()) {
    return;
  }
  busy.value = true;
  try {
    const task: ManualTask = {
      ...draft.value,
      id:      `t${ Date.now().toString(36) }`,
      title:   draft.value.title.trim(),
      needs:   draft.value.needs.trim() || 'Deal with it',
      why:     draft.value.why.trim() || 'you added it',
      created: new Date().toISOString(),
    };
    const tasks = [...(config.value.tasks || []), task];

    await saveFocusConfig({ tasks });
    config.value = { ...config.value, tasks };
    items.value = [...items.value, manualItem(task, config.value.weights)].sort((a, b) => b.score - a.score);
    blankDraft();
    panel.value = '';
    say('Added to the queue.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

async function dropTask(id: string) {
  const tasks = (config.value.tasks || []).filter((task) => task.id !== id);

  await saveFocusConfig({ tasks }).catch(() => {});
  config.value = { ...config.value, tasks };
  items.value = items.value.filter((item) => item.key !== `manual:${ id }`);
  settle();
}

/* ── The cards themselves, which the agent edits ──────────────────────────────────────────── */

/**
 * Hand a card's definition to the agent, with what it is and how to save it.
 *
 * Editing JSON in a textarea is a thing nobody does twice; describing the change is. The prompt
 * carries the definition as it stands, the shape it has to keep and the one call that writes it,
 * so the answer is the edit rather than a suggestion of one.
 */
async function editCard(id: string) {
  const card = cards.value.find((entry) => entry.id === id);

  if (!card) {
    return;
  }
  busy.value = true;
  try {
    await askHere(null, [
      `This is the Focus card "${ card.id }" as it stands:`,
      '',
      '```json',
      JSON.stringify(card, null, 2),
      '```',
      '',
      'A card is what one kind of waiting work looks like when it is in front of me. `rules` are',
      `the priority-queue rules it draws (the ones in use right now: ${ rows.value.filter((row) => row.count).map((row) => row.id).join(', ') || 'none at the moment' }).`,
      '`kind` is one of review, issue, agent, question, signal and only decides the colour.',
      '`summary` and each action\'s `prompt` may use {what} {title} {needs} {why} {workspace}.',
      'Each action\'s `verb` is open, url, ask, snooze or done.',
      '',
      'Ask me what I want changed, then write the whole set back with:',
      '',
      '```bash',
      `curl -fsS -X PUT "$CLAUDE_HARNESS_API/focus" -H 'content-type: application/json' -d '{"cards": [ ...every card, with this one changed... ]}'`,
      '```',
      '',
      'The current set is readable at `curl -fsS "$CLAUDE_HARNESS_API/focus"`. Send every card back, not just this one.',
    ].join('\n'));
    say('The card is in the conversation.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

async function newCard() {
  busy.value = true;
  try {
    await askHere(null, [
      'I want a new card in the Focus view: a kind of waiting work that should look like something of its own when it reaches the top of my queue.',
      '',
      `The rules the queue has right now, with how many things each is holding: ${ rows.value.map((row) => `${ row.id } (${ row.count })`).join(', ') }.`,
      '',
      'Ask me what the card is for and what its buttons should do, then add it with a PUT to `$CLAUDE_HARNESS_API/focus` carrying the whole `cards` array - read the current one first with `curl -fsS "$CLAUDE_HARNESS_API/focus"`.',
      'A card is `{ id, label, kind, rules, summary, actions: [{ label, verb, prompt?, hours? }] }`; verbs are open, url, ask, snooze, done.',
    ].join('\n'));
    say('Ask away — the bar is open below.');
  } catch (e) {
    error.value = (e as Error)?.message || String(e);
  } finally {
    busy.value = false;
  }
}

async function resetCards() {
  /*
   * Nothing to reset. A card is a module now: the shipped one is in the bundle and an edited one
   * is its own ConfigMap, so putting a card back is deleting that ConfigMap - which the watch
   * sees, and which restores the bundled card in place. See `forget` in focus-cards.ts.
   */
  say('Back to the cards that shipped.');
}

/* ── The settings dialog, which holds the deck's keys while it is open (it is a DevModal) ─── */

function openSettings(which: typeof section.value = 'queue') {
  section.value = which;
  settings.value = true;
}

function closeSettings() {
  settings.value = false;
}

/* ── The conversation along the bottom ────────────────────────────────────────────────────── */

/**
 * Made on the way in, not on load: arriving at this page should not start a conversation, and
 * the first thing anybody does with the bar is open it or type in it.
 */
let waking: Promise<void> | null = null;

async function wakeChat(): Promise<void> {
  if (conversation.value) {
    return;
  }
  /*
   * Once, however many times it is asked for.
   *
   * The bar asks on open and again on the first keystroke, and `waitForSession` asks while it
   * waits - so without this guard three callers inside one second each reach
   * `panelConversation`, each finds no session, and each starts one. The panel would grow three
   * conversations from one keypress and the bar would end up reading whichever answered last.
   */
  waking = waking || (async() => {
    conversation.value = await panelConversation().catch(() => '');
    chatWorkspace.value = '';
    waking = null;
  })();

  return waking;
}

async function onChatOpen(open: boolean) {
  chatOpen.value = open;
  if (open) {
    await wakeChat();
  }
}
</script>

<template>
  <div class="dev-focus" :class="{ 'dev-focus--pins': pinLane }" :style="{ '--status-w': `${ statusW }px` }">
    <header class="focus__top">
      <div class="focus__brand">
        <span class="focus__mark"><AppIcon name="sparkle" :size="16" /></span>
        <span class="focus__name">Focus</span>
      </div>

      <!--
        No position in the deck. "8 of 26 waiting" counted the queue at you on every card, and a
        number that large is discouraging rather than informative: the deck is one card at a
        time by design, and how many are behind it is not a thing to act on. What is left is
        the two states that are worth a sentence - still gathering, and nothing to do.
      -->
      <p class="focus__count">
        <template v-if="loading">Gathering what needs you…</template>
        <template v-else-if="queueUnavailable && deck.length">GitHub's half is not available</template>
        <template v-else-if="!deck.length">Nothing in the deck</template>
        <template v-else-if="snoozedCount">{{ snoozedCount }} put off</template>
      </p>

      <!--
        What is running behind the one card on screen - the workspaces, and the Ranchers they are
        pointed at - as one status badge: one dot says whether anything wants a look, and the lists
        are behind it. See FocusDock.

        In the markup here, in the header, and drawn in the bottom-left corner on the chat bar's
        line (`.focus__status`): the other end of the row the queue's button ends. It was two
        badges in that corner once, where they crowded the bar's first words; the bar keeps clear
        of it now (`--bar-side`, from its measured width). On a phone it stays up here.
      -->
      <FocusDock
        ref="statusMark"
        label="What is running"
        :sections="statusSections"
        class="focus__status"
        @open="openFromStatus"
        @act="({ row, action }) => actOnRow(row, action)"
      />
    </header>

    <div class="focus__main">
      <!--
        The column: what you have pinned, and then what is coming.

        Pinned first - taken out of the queue because you are dealing with them. They keep their
        hue and their title and nothing else: a pinned thing is a reminder, and a reminder that
        needs reading is a card, which is what the deck is for.

        Only while something is pinned: an empty lane was 196px of nothing that kept the card
        off-centre. It once came and went with the first pin while the queue was still being read,
        which moved the deck sideways the moment the page finished loading; `pinLane` decides it
        from the prefs until the queue is in, so that does not come back.
      -->
      <aside v-if="pinLane" class="focus__pins">
        <template v-if="pinned.length">
          <h2 class="focus__pins-head">Pinned</h2>
          <button
            v-for="task in pinned"
            :key="task.key"
            type="button"
            class="pin"
            :class="{ 'pin--flying': task.key === flyingPin }"
            :data-key="task.key"
            :title="`${ task.needs } — click to put it back in the deck`"
            @click="unpin(task, $event)"
          >
            <MiniCard :task="task" blur />
          </button>
          <hr class="focus__pins-rule">
        </template>

        <!--
          Nothing here about what is next.

          There was a column of the next seven cards, with their kind and their age. The rail of
          dots down the right already carries that - one dot per card in its kind's hue, the
          current one marked, each with its title on the pointer - and the settings sheet lists
          the whole queue. A second list of the same thing in the other margin is a second place
          to keep in step and one more thing between you and the card you are reading.
        -->
      </aside>

      <main class="focus__deck">
        <!--
          Only while there is nothing better to show.

          Gated on the deck as well as on `settling`, because `settling` now outlasts the first
          card: without the second half the skeleton stayed up underneath a drawn card and the
          two were on screen together.
        -->
        <DeckSkeleton v-if="settling && !deck.length" />
        <!--
          A watcher that cannot read the pod says so here rather than in a log nobody reads.

          `ok: false` is not `stale`: the loop is still running and every state stands as the
          previous listing left them - old rather than wrong. So this is a note and not a warning,
          and the cards it is holding stay held: a busy cluster is exactly when an exec times out,
          which is the worst moment to release everything somebody set working.
        -->
        <div v-if="agents && !agents.ok" class="deck__watch">
          The agent watcher could not read the pod, so what each one is doing may be out of date.
          <span v-if="agents.detail" class="deck__watch-why">{{ agents.detail }}</span>
        </div>

        <FocusDeck
          v-else
          ref="deckRef"
          :cards="deck"
          :index="index"
          :direction="direction"
          :busy="busy"
          :quiet="quiet"
          :landing="dropping"
          :notes="notes"
          :prompts="promptEdits"
          :notes-failed="notesFailed"
          :artifacts="artifacts"
          :stage="stageNow"
          :reading="readingNow"
          :loading="settling"
          :setup="setupNeeded"
          :unavailable="queueUnavailable"
          @settings="toSettings"
          @prompt-save="savePromptFor($event)"
          @prompt-reset="resetPromptFor($event)"
          @go="go"
          @jump="jumpTo"
          @act="act"
          @ask="ask"
          @pin="pin"
          @resolve="resolveNote"
          @ask-code="current && askAboutCode(current, $event)"
          @reply="current && replyTo(current, $event)"
          @expand="current && openWholeFile(current, $event)"
          @take="current && takeIssue(current, $event)"
          @merge-bump="mergeBump($event)"
          @about-bump="current && askHere(current, `For dependency bump #${ $event.number } (${ $event.package } ${ $event.from } → ${ $event.to }): read the changelog between the two versions and the failing checks, and tell me whether anything here uses what changed and whether you would merge it.`)"
          @about-issue="current && askHere(current, `About issue #${ $event.number } (${ $event.title }): read it and tell me whether it is specified well enough to start, roughly where in the codebase it lives, and how big it looks.`).then(() => say('Asked — the reply arrives in the bar.'))"
          @ask-reviewer="current && askReviewer(current, $event)"
          @answer="current && answerTheAgent(current, $event)"
          @make-workspace="current && makeWorkspaceFor(current)"
        />
      </main>
    </div>

    <!--
      The card between the two places, while it is between them. Keyed on the flight so every one
      of them is a new component with its own animation - the old version reused one mechanism and
      depended on it being reset afterwards, which is why it played once and then stopped.
    -->
    <CardFlight
      v-if="flight"
      :key="`${ flight.task.key }:${ flight.mode }`"
      :task="flight.task"
      :from="flight.from"
      :to="flight.to"
      :mode="flight.mode"
      @done="flightDone"
    />

    <!-- The whole of a file somebody was reading six lines of. See components/code/FileModal. -->
    <FileModal
      v-if="whole"
      :key="`${ whole.path }:${ whole.mark[0] }`"
      :path="whole.path"
      :mark="whole.mark"
      :at="`PR #${ whole.pr }`"
      :load="readWholeFile"
      @close="whole = null"
    />

    <p v-if="error" class="focus__error">{{ error }}</p>
    <Transition name="notice">
      <p v-if="notice" class="focus__notice">{{ notice }}</p>
    </Transition>

    <!--
      The conversation, which is the bar rather than something the bar opens.

      It is handed the two things that say *which* conversation - the id, and the argv when it is
      a workspace's rather than the panel's - and it reads and writes that conversation itself,
      through chat-conversation.ts. No slot and no embedded pane: the bar and the drawer's
      ChatPane are two skins over one conversation, which is the only arrangement in which the
      bar can be typed into and still be the same chat as everywhere else. `wake` is the bar
      asking for a conversation because somebody started typing into it before there was one.
      See components/focus/FocusChatBar.vue.
    -->
    <!--
      Everything waiting, in the right-hand corner.

      It was the last thing inside the bar, which is the width of a card - so it sat at the
      card's right edge with a strip of empty page beyond it, while the workspace marks were
      out at the true left edge. Two corners, one row: the marks at one end and this at the
      other, neither of them bounded by the cards between them.
    -->
    <IconButton
      name="tasks"
      label="Everything waiting"
      class="focus__corner"
      @click="openSettings('queue')"
    />

    <FocusChatBar
      ref="bar"
      :open="chatOpen"
      :about="current?.title"
      :context="current ? cardContext(current) : ''"
      :session="conversation"
      :command="chatWorkspace ? paneCommand(chatWorkspace, conversation) : null"
      @update:open="onChatOpen"
      @wake="wakeChat"
    />

    <FocusModal
      v-if="settings"
      title="Focus"
      :sections="sections"
      :current="section"
      @close="closeSettings"
      @select="(id) => section = (id as typeof section)"
    >
      <!-- ── Everything waiting ─────────────────────────────────────────────────────────────── -->
      <template v-if="section === 'queue'">
        <ol class="queue">
          <li
            v-for="(task, n) in deck"
            :key="task.key"
            class="queue__item"
            :class="[`queue__item--${ task.card.kind }`, { 'queue__item--on': n === index }]"
          >
            <button
              type="button"
              class="queue__row"
              @click="jumpTo(n); closeSettings()"
            >
              <span class="queue__rank">{{ n + 1 }}</span>
              <!-- The card's own word, as on the card: the queue and the deck name a thing alike. -->
              <KindChip :kind="task.card.kind" :word="task.card.chip" size="sm" />
              <span class="queue__text">
                <span class="queue__title">{{ task.title || task.what }}</span>
                <span class="queue__needs">{{ task.needs }}</span>
              </span>
              <span class="queue__score">{{ task.score }}</span>
            </button>
          </li>
        </ol>
        <p v-if="!deck.length" class="focus__empty-note">Nothing is waiting on you.</p>

        <template v-if="snoozedCount">
          <h4 class="focus__subhead">Put off</h4>
          <ul class="queue queue--quiet">
            <li v-for="(until, key) in state.snoozed" :key="key" class="queue__item">
              <div class="queue__row queue__row--static">
                <span class="queue__text">
                  <span class="queue__title">{{ key }}</span>
                  <span class="queue__needs">back {{ new Date(until).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</span>
                </span>
                <AppButton
                  size="sm"
                  variant="ghost"
                  @click="remember([{ op: 'delete', path: 'focus.snoozed.' + key }])"
                >Bring it back</AppButton>
              </div>
            </li>
          </ul>
        </template>
      </template>

      <!-- ── What decides the order ─────────────────────────────────────────────────────────── -->
      <WeightsChart
        v-else-if="section === 'weights'"
        :rows="rows"
        :cards="cards"
        :top="top"
        @set="({ id, score }) => setWeight(id, score)"
      />

      <!-- ── What a card looks like ─────────────────────────────────────────────────────────── -->
      <CardGallery
        v-else-if="section === 'cards'"
        :cards="cards"
        :counts="counts"
        @edit="editCard"
        @add="newCard"
      />

      <!-- ── Where to look ──────────────────────────────────────────────────────────────────── -->
      <template v-else-if="section === 'repos'">
        <!-- One section today. The page is named for the question, not for its only answer. -->
        <h4 class="repo__head">Repos</h4>

        <div class="form">
          <label class="field field--wide">
            <span class="field__label">Add a repository</span>
            <span class="repo__add">
              <input
                v-model="repoDraft"
                class="field__input"
                type="text"
                placeholder="rancher/dashboard"
                @keydown.enter.prevent="addRepo"
              >
              <AppButton variant="kind" size="md" :disabled="!repoOk" @click="addRepo">Add</AppButton>
            </span>
          </label>
        </div>

        <template v-if="!(config.repos || []).length">
          <p class="repo__all">
            Looking everywhere. Every repository you have an issue or a pull request in can reach the
            deck, which is usually more than you want.
          </p>

          <!--
            Where "everywhere" actually reached, which is the thing the sentence above cannot say.
            Each one is a press away from being the scope, so narrowing the search does not mean
            typing out a name the page already knows.
          -->
          <p v-if="reposSeen.length" class="repo__seen-head">
            {{ reposSeen.length }} {{ reposSeen.length === 1 ? 'repository is' : 'repositories are' }} reaching the deck right now:
          </p>

          <ul v-if="reposSeen.length" class="repo__list">
            <li v-for="seen in reposSeen" :key="seen.repo" class="repo">
              <code class="repo__name">{{ seen.repo }}</code>
              <span class="repo__count">{{ seen.count }}</span>
              <button type="button" class="repo__drop" :disabled="busy" @click="onlyRepo(seen.repo)">Only this one</button>
              <!-- The other way round: everything except this. See `excludeRepo`. -->
              <button type="button" class="repo__drop" :disabled="busy" @click="excludeRepo(seen.repo)">Remove</button>
            </li>
          </ul>
        </template>

        <ul v-else class="repo__list">
          <li v-for="repo in config.repos" :key="repo" class="repo">
            <code class="repo__name">{{ repo }}</code>
            <button type="button" class="repo__drop" :disabled="busy" @click="dropRepo(repo)">Remove</button>
          </li>
        </ul>

        <!--
          Kept out, shown whichever way the scope is set: an exclusion applies to a named list
          as much as to "everywhere", and a repository that has silently stopped appearing is
          one somebody will come here to look for.
        -->
        <template v-if="(config.without || []).length">
          <p class="repo__seen-head">
            {{ config.without.length }} kept out, whatever the searches find:
          </p>
          <ul class="repo__list">
            <li v-for="repo in config.without" :key="repo" class="repo repo--out">
              <code class="repo__name">{{ repo }}</code>
              <button type="button" class="repo__drop" :disabled="busy" @click="allowRepo(repo)">Let it back in</button>
            </li>
          </ul>
        </template>
      </template>

      <!-- ── Something of your own ──────────────────────────────────────────────────────────── -->
      <template v-else>
        <div class="form">
          <label class="field field--wide">
            <span class="field__label">What it is</span>
            <input v-model="draft.title" class="field__input" type="text" placeholder="Write the release notes">
          </label>
          <label class="field">
            <span class="field__label">What it wants from you</span>
            <input v-model="draft.needs" class="field__input" type="text" placeholder="Draft them and send them round">
          </label>
          <label class="field">
            <span class="field__label">Why it matters</span>
            <input v-model="draft.why" class="field__input" type="text" placeholder="the release is on Thursday">
          </label>
          <label class="field">
            <span class="field__label">Where to look (optional)</span>
            <input v-model="draft.url" class="field__input" type="text" placeholder="https://…">
          </label>
          <label class="field">
            <span class="field__label">How much it matters — {{ draft.score }}</span>
            <input v-model.number="draft.score" class="field__range" type="range" min="0" max="100">
          </label>
          <div class="field field--wide">
            <span class="field__label">What it looks like</span>
            <div class="field__kinds">
              <button
                v-for="kind in KINDS"
                :key="kind"
                type="button"
                class="field__kind"
                :class="{ 'field__kind--on': draft.kind === kind }"
                @click="draft.kind = kind as FocusKind"
              >
                <KindChip :kind="kind" size="sm" />
              </button>
            </div>
          </div>
        </div>

        <template v-if="config.tasks?.length">
          <h4 class="focus__subhead">Already yours</h4>
          <ul class="queue queue--quiet">
            <li v-for="task in config.tasks" :key="task.id" class="queue__item" :class="`queue__item--${ task.kind }`">
              <div class="queue__row queue__row--static">
                <KindChip :kind="task.kind" size="sm" />
                <span class="queue__text">
                  <span class="queue__title">{{ task.title }}</span>
                  <span class="queue__needs">{{ task.needs }}</span>
                </span>
                <span class="queue__score">{{ task.score }}</span>
                <AppButton size="sm" variant="ghost" @click="dropTask(task.id)">Remove</AppButton>
              </div>
            </li>
          </ul>
        </template>
      </template>

      <!-- Whatever the open section can be acted on with, on one footer rather than four. -->
      <template #actions>
        <template v-if="section === 'weights'">
          <AppButton variant="kind" :busy="busy" @click="saveWeights">Save the order</AppButton>
          <AppButton variant="ghost" @click="resetWeights">Back to shipped</AppButton>
        </template>
        <template v-else-if="section === 'cards'">
          <AppButton variant="kind" icon="sparkle" :busy="busy" @click="newCard">Make a new card</AppButton>
          <AppButton variant="ghost" @click="resetCards">Back to the cards that shipped</AppButton>
        </template>
        <template v-else-if="section === 'new'">
          <AppButton variant="kind" :busy="busy" :disabled="!draft.title.trim()" @click="addTask">Add it to the queue</AppButton>
        </template>
        <template v-else>
          <span class="focus__foot-note">{{ deck.length }} waiting · {{ pinned.length }} pinned · {{ snoozedCount }} put off</span>
        </template>
      </template>
    </FocusModal>

  </div>
</template>

<style scoped>
.deck__watch {
  display: flex;
  align-items: baseline;
  gap: var(--s2);
  flex-wrap: wrap;
  margin-bottom: var(--s3);
  padding: var(--s2) var(--s3);
  border: 1px solid var(--warning);
  border-radius: var(--r-sm);
  background: var(--warning-wash, transparent);
  color: var(--text-dim);
  font-size: var(--t-sm);
}

.deck__watch-why { color: var(--text-faint); font-size: var(--t-xs); }

/*
 * The page is the prototype's: a ground with two soft lights on it, a row across the top, and
 * the deck taking everything that is left. What it does not have is the prototype's chat bar -
 * the product has one conversation and it is already on every page, so asking about a card goes
 * there (focus-agent.ts) rather than into a second one that would forget.
 */
.dev-focus {
  display: grid;
  grid-template-rows: auto 1fr;
  height: 100%;
  min-height: 0;
  /*
   * Nothing here scrolls the page. A card on its way out travels past the bottom edge, and a
   * container that grows to fit it hands the window a scrollbar for the length of the
   * animation - which shifts everything sideways as it appears and again as it goes. The
   * prototype made the document itself `overflow: hidden`; in here the page is a pane of a
   * dashboard, so it is this element and the shell's main area (see DevShell, dev-root--bare).
   */
  overflow: hidden;
  /*
   * Room for the bar, which floats over the deck: its height plus the gap it sits in.
   *
   * It was `clamp(96px, 11vh, 118px)`, which at the measured 1024x678 resolved to 96px for a bar
   * that measures 54px tall at a 16px inset - so 26px of the page was held for nothing, below a
   * card whose own surface was 173px. The bar's height is a number this view knows; it does not
   * need to be guessed at with a viewport unit.
   */
  /*
   * The bar's height, how far it floats off the floor, and a gap between the two. Reserving
   * only the height left the bottom card sitting against the top of the bar, because the
   * offset is space the bar occupies too.
   */
  padding-bottom: calc(var(--bar-h) + var(--bar-bottom) + var(--s4));
  background:
    radial-gradient(1200px 680px at 12% -8%, rgba(91, 140, 255, 0.10), transparent 62%),
    radial-gradient(900px 560px at 92% 4%, rgba(184, 166, 255, 0.07), transparent 58%),
    var(--ground);
  color: var(--text);
  font-family: var(--font);
  font-size: var(--t-md);
  line-height: 1.5;
}

.focus__top {
  display: flex;
  align-items: center;
  gap: var(--s4);
  padding: var(--s3) clamp(var(--s4), 3vw, var(--s6));
}

.focus__brand { display: flex; align-items: center; gap: var(--s2); }

.focus__mark {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--r-sm);
  background: var(--accent-wash);
  color: var(--accent);
}

.focus__name { font-weight: 650; letter-spacing: -0.02em; }
.focus__count { margin: 0 auto 0 var(--s4); color: var(--text-muted); font-size: var(--t-sm); }
.focus__count strong { color: var(--text); font-variant-numeric: tabular-nums; }
.focus__aside { color: var(--text-faint); }

.focus__tools { display: flex; align-items: center; gap: var(--s2); }

.focus__tool {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  /* The smallest control in this view is 30px; see AppButton's own sizes. */
  height: 30px;
  min-height: 0;
  padding: 0 var(--s4);
  border: 1px solid var(--border);
  border-radius: var(--r-pill);
  background: transparent;
  color: var(--text-muted);
  font-size: var(--t-xs);
  cursor: pointer;
  transition: color var(--fast), border-color var(--fast);
}

.focus__tool:hover { color: var(--text); border-color: var(--border-strong); }
.focus__tool--on { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 45%, transparent); }

/*
 * One spine, not four.
 *
 * Measured: `.focus__top` at x=0, the chat bar at x=22 running 980px wide to x=1002, the deck
 * region at x=196, the card at x=216 and its content at x=250. So the bar was 234px wider than the
 * 746px card it is about and began underneath the pins column, which put the sentence `Ask about
 * "<this card's title>"` centred on the window rather than on the card it names.
 *
 * The column's width is a token now, so the bar can be inset by it and by the deck's own padding
 * and land on the card's left edge. See `.bar` in FocusChatBar, which reads both, and the phone
 * branch at the bottom of this file, which zeroes the first when the column goes away.
 */
.dev-focus {
  /*
   * No column until something is pinned, and the deck's two gutters the same: the card is centred
   * on the window and as wide as it goes. The column was always there, empty or not - 196px of
   * nothing on the left that put the card off-centre and narrower than the screen had room for.
   * See `pinLane` for why it is decided from the pins rather than drawn from the first one.
   */
  --pins-w: 0px;
  /*
   * The bar's own height and how far off the floor it sits, named here because three things in
   * two components have to agree on them: the bar, the marks in the corner beside it, and the
   * marks' own buttons. They were 34px against the bar's 40 and sitting lower, so the corner
   * read as a different row of furniture rather than the other end of the same one.
   */
  --bar-h: 40px;
  --bar-bottom: clamp(var(--s3), 2.4vh, var(--s5));
  /*
   * The shut bar's real height: the composer's `--bar-h`, the line's `--s1` above and below it and
   * the frame's hairline. Measured at 50px. What sits on the bar's line centres on this, not on
   * `--bar-h`, which is the composer alone - the corners sat 4 and 5px under the bar's middle.
   */
  --bar-shut-h: calc(var(--bar-h) + 2 * var(--s1) + 2px);
  --deck-pad-l: 62px;
  --deck-pad-r: 62px;
  /*
   * How far in the bar keeps from both edges so the corners are clear: the status badge on the
   * left (`--status-w`, measured, since what it says changes its width) and the queue's button on
   * the right. Both sides alike, so the bar stays centred under the card. See `.bar`.
   */
  --bar-side: calc(var(--s3) + var(--status-w, 0px) + var(--s3));
}

/* Something pinned: its column, and the deck's own left gutter beside it. */
.dev-focus--pins {
  --pins-w: 196px;
  --deck-pad-l: clamp(var(--s3), 2vw, var(--s6));
}

/* The deck, with whatever has been pinned beside it. */
.focus__main {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  /*
   * One row, the height of this element, for the reason the deck's own grid has one: an implicit
   * `auto` row is sized to its tallest item, so a tall card grew the row past the bounded height
   * it was supposed to sit in. Every box between the view and the card's scrolling body has to be
   * pinned, or the card is not a fixed object - this one, the deck's, and the card's own column.
   */
  grid-template-rows: minmax(0, 1fr);
  min-height: 0;
}

.dev-focus--pins .focus__main { grid-template-columns: auto minmax(0, 1fr); }

.focus__deck { min-height: 0; min-width: 0; }

.focus__pins {
  display: flex;
  flex-direction: column;
  gap: var(--s2);
  /* Wide enough that a parked card's own words are readable at this scale, narrow enough that
     the deck still has the room: the prototype's card is 90% of its window, and this keeps the
     deck near that. The bar lines up with the card by subtracting it; see `--pins-w`. */
  width: var(--pins-w);
  padding: var(--s2) var(--s4) var(--s5);
  overflow-y: auto;
}

.focus__pins-empty {
  color: var(--text-faint);
  font-size: var(--t-xs);
  line-height: 1.4;
}

.focus__pins-rule {
  margin: var(--s2) 0;
  border: 0;
  border-top: 1px solid var(--border);
}

.focus__pins-head {
  color: var(--text-muted);
  font-size: var(--t-xs);
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

/*
 * A pinned card is the card, parked: the real component scaled into the lane and blurred, with
 * what it is and what it wants drawn over the top. See MiniCard - the blur is the point, not a
 * decoration: a miniature that had to stay true would mean re-reading the pull request to
 * redraw something this small.
 */
.pin {
  display: block;
  padding: 0;
  border: 0;
  background: none;
  cursor: pointer;
  transition: transform var(--fast) var(--ease-spring);
}

/* Its place is held, but the card is still in the air on its way here. See CardFlight. */
.pin--flying { visibility: hidden; }

.pin:hover { transform: translateX(2px) scale(1.015); }

/*
 * The other end of the chat bar's row: fixed to the window, not to the card's box.
 *
 * Centred on the bar's middle, whatever its own height: its bottom at the bar's middle and then
 * half itself back down. It sat on the bar's floor instead, and the bar is 50px against this
 * button's 42, so it was 4px low. `translate` rather than `transform`, which the button animates.
 */
.focus__corner {
  position: fixed;
  right: var(--s3, 16px);
  bottom: calc(var(--bar-bottom) + var(--bar-shut-h) / 2);
  translate: 0 50%;
  height: var(--bar-h);
  width: var(--bar-h);
  z-index: 30;
  box-shadow: var(--shadow-2);
}

.focus__status { flex: 0 0 auto; }

/*
 * The status badge, in the bottom-left corner on the chat bar's line: the other end of the row the
 * queue's button ends on the right, centred on the bar's middle the same way. Fixed to the window,
 * like that button, so the card between them is centred on the page. A phone has no room beside
 * the bar, so there it stays in the header (see the phone branch).
 */
@media (min-width: 901px) {
  /* Under `.dev-focus`, so it outranks the dock's own `position: relative` whichever loads last. */
  .dev-focus .focus__status {
    position: fixed;
    left: var(--s3, 16px);
    bottom: calc(var(--bar-bottom) + var(--bar-shut-h) / 2);
    translate: 0 50%;
    z-index: 30;
  }
}

/* ── What the page says to you ────────────────────────────────────────────────────────────── */
.focus__notice,

.focus__error {
  position: fixed;
  left: 50%;
  /*
   * Above the chat bar, on top of it. These were at the bottom of the window under the bar's own
   * line and a layer below it, so every message this view sends - "Opened PR #n", every error - was
   * drawn behind the bar, and a press that worked or failed looked the same: like nothing.
   */
  bottom: calc(var(--bar-bottom, var(--s5)) + var(--bar-shut-h, 50px) + var(--s3));
  /* The toast band: an error said while a dialog is up is said over it, not behind its veil. */
  z-index: var(--dev-z-toast);
  max-width: min(720px, calc(100vw - 2 * var(--s4)));
  margin: 0;
  padding: var(--s2) var(--s4);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-pill);
  background: var(--surface-raised);
  color: var(--text-dim);
  font-size: var(--t-sm);
  transform: translateX(-50%);
  box-shadow: var(--shadow-2);
}

.focus__error { border-color: var(--danger); color: var(--danger); }

.notice-enter-active { transition: opacity var(--base) var(--ease-out), transform var(--base) var(--ease-spring); }
.notice-leave-active { transition: opacity var(--fast) linear, transform var(--fast) var(--ease-in-out); }
.notice-enter-from,
.notice-leave-to { opacity: 0; transform: translate(-50%, 10px); }

/* ── What is in the dialog ────────────────────────────────────────────────────────────────── */

.focus__empty-note { color: var(--text-muted); font-size: var(--t-sm); }
.focus__foot-note { color: var(--text-faint); font-size: var(--t-xs); }

.focus__subhead {
  margin: var(--s6) 0 var(--s3);
  color: var(--text-muted);
  font-size: var(--t-xs);
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

/*
 * The queue, in the deck's own colours.
 *
 * A row is the card it stands for, so it carries that card's hue on its edge and its chip in
 * the hue's own colour - which is what makes thirty rows readable as four kinds of work rather
 * than as thirty titles. Two columns where there is room: a queue is a list to scan, and a
 * single column of thirty in a dialog this wide is a lot of white space beside a lot of
 * scrolling.
 */
.queue {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(340px, 1fr));
  gap: var(--s2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.queue--quiet { grid-template-columns: minmax(0, 1fr); }

.queue__item { --kind-c: var(--kind-signal); }
.queue__item--review   { --kind-c: var(--kind-review); }
.queue__item--issue    { --kind-c: var(--kind-issue); }
.queue__item--agent    { --kind-c: var(--kind-agent); }
.queue__item--question { --kind-c: var(--kind-question); }
.queue__item--signal   { --kind-c: var(--kind-signal); }

.queue__row {
  display: flex;
  align-items: center;
  gap: var(--s3);
  width: 100%;
  min-height: 52px;
  padding: var(--s2) var(--s3);
  overflow: hidden;
  border: 1px solid var(--border);
  border-left: 3px solid color-mix(in srgb, var(--kind-c) 70%, transparent);
  border-radius: var(--r-md);
  background: var(--surface-sunk);
  text-align: left;
  transition: border-color var(--fast), background var(--fast), transform var(--fast) var(--ease-spring);
}

.queue__row:hover { border-color: var(--kind-c); transform: translateX(2px); }
.queue__row--static { cursor: default; }
.queue__row--static:hover { transform: none; border-color: var(--border); border-left-color: color-mix(in srgb, var(--kind-c) 70%, transparent); }
.queue__item--on .queue__row { background: color-mix(in srgb, var(--kind-c) 10%, var(--surface-sunk)); border-color: var(--kind-c); }

.queue__rank {
  flex: 0 0 auto;
  width: 20px;
  color: var(--text-faint);
  font-size: var(--t-xs);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.queue__text { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; }
.queue__title { color: var(--text); font-size: var(--t-sm); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.queue__needs { color: var(--text-faint); font-size: var(--t-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.queue__score {
  flex: 0 0 auto;
  color: var(--kind-c);
  font-size: var(--t-sm);
  font-weight: 650;
  font-variant-numeric: tabular-nums;
}

/* ── The form ─────────────────────────────────────────────────────────────────────────────── */
.form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: var(--s4);
}

.field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.field--wide { grid-column: 1 / -1; }
.field__label { color: var(--text-muted); font-size: var(--t-xs); letter-spacing: 0.04em; text-transform: uppercase; }

.field__input {
  width: 100%;
  height: 34px;
  padding: 0 var(--s3);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface-sunk);
  color: var(--text);
  font-size: var(--t-sm);
}

.field__input:focus { outline: none; border-color: var(--accent); }
.field__kinds { display: flex; flex-wrap: wrap; gap: var(--s2); }

.field__kind {
  display: inline-flex;
  align-items: center;
  height: 32px;
  padding: 0 var(--s2);
  border: 1px solid transparent;
  border-radius: var(--r-pill);
  opacity: 0.5;
  transition: opacity var(--fast), border-color var(--fast);
}

.field__kind--on { opacity: 1; border-color: var(--border-strong); }

/* How much a task of your own is worth: the one plain slider left. */
.field__range {
  width: 100%;
  height: 30px;
  appearance: none;
  background: none;
  cursor: ew-resize;
}

.field__range::-webkit-slider-runnable-track { height: 6px; border-radius: var(--r-pill); background: var(--surface-raised); }
.field__range::-moz-range-track { height: 6px; border-radius: var(--r-pill); background: var(--surface-raised); }

.field__range::-webkit-slider-thumb {
  appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -4px;
  border: 2px solid var(--ground);
  border-radius: var(--r-pill);
  background: var(--accent);
}

.field__range::-moz-range-thumb {
  width: 14px;
  height: 14px;
  border: 2px solid var(--ground);
  border-radius: var(--r-pill);
  background: var(--accent);
}

@media (max-width: 900px) {
  /* No column, so nothing for the bar to be inset by, and no badge beside it. See `--pins-w`. */
  .dev-focus,
  .dev-focus--pins { --pins-w: 0px; --deck-pad-l: var(--s3); --deck-pad-r: var(--s3); --bar-side: 0px; }
  .focus__main,
  .dev-focus--pins .focus__main { grid-template-columns: minmax(0, 1fr); }
  .dev-focus { padding-bottom: 96px; }
  .focus__pins { display: none; }
  .focus__name { display: none; }
}

/* ── Where to look ────────────────────────────────────────────────────────── */
.repo__add {
  display: flex;
  align-items: center;
  gap: var(--s2);
}

.repo__all {
  margin: 0;
  color: var(--text-muted);
  font-size: var(--t-sm);
  line-height: 1.6;
  max-width: 72ch;
}

/* The page's one section today, so its heading reads as a heading and not as a sentence. */
.repo__head {
  margin: 0 0 var(--s3);
  color: var(--text);
  font-size: var(--t-md);
  font-weight: 600;
}

/* Kept out: still legible, visibly not in play. */
.repo--out { opacity: 0.72; }
.repo--out .repo__name { text-decoration: line-through; }

/* The answer "everywhere" cannot give, so it reads as a list and not as a second paragraph. */
.repo__seen-head {
  margin: var(--s4) 0 var(--s2);
  color: var(--text-muted);
  font-size: var(--t-sm);
}

/* The tally, pushed to the far end so the column lines up down the list. */
.repo__count {
  margin-left: auto;
  color: var(--text-faint);
  font-family: var(--mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.repo__list {
  display: flex;
  flex-direction: column;
  gap: var(--s2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.repo {
  display: flex;
  align-items: center;
  gap: var(--s3);
  /* Never squeezed: a list of these scrolls, and a flex child shrinks by default. */
  flex: 0 0 auto;
  min-height: var(--control-h);
  padding: 0 var(--s3);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface-sunk);
}

.repo__name {
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-family: var(--mono);
  font-size: var(--t-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.repo__drop {
  display: inline-flex;
  align-items: center;
  min-height: 30px;
  margin-left: auto;
  padding: 0 var(--s2);
  border: 0;
  border-radius: var(--r-sm);
  background: none;
  color: var(--text-muted);
  font: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
}

.repo__drop:hover:not(:disabled) { color: var(--danger); }
.repo__drop:disabled { opacity: 0.5; cursor: default; }
</style>
