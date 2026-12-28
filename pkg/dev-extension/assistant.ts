/**
 * The Assistant's page side (assistant-prompts.mjs; spec step 1): what the Workbench widget hands it, and the
 * person's asks kept in this browser.
 *
 * The widget is the one place the cards exist as the person sees them (their tab, filter, sections), so while My
 * Work is drawn it offers a snapshot here (`provideWorkbenchSnapshot`), and an ask from the dock takes it. With no
 * widget on the page the ask tells the agent where to read the same list instead (askContext). Kept in a reactive
 * shared by the page's app and the dock's own app (overlay.ts mounts AgentPanel as a second Vue app).
 */
import { reactive } from 'vue';
import { readKept, writeKept } from './page-memory.mjs';
import {
  withRecent, withStar, withoutAsk, recentOrder,
} from './assistant-prompts.mjs';
import { watch as watchPath } from './events';
import { readPrefs, patchPrefs, onPrefs } from './prefs';
import { inboxStateMerge, inboxStateMark } from './inbox-state.mjs';
import {
  feedOf, markKey, feedModesOf, feedModeOps, feedSources, feedSaveSay,
} from './assistant-feed.mjs';
import { drawerLive } from './drawer';
import { meNow } from './api';
import { meRecordAgentOwn } from './me-record.mjs';
import { subscribeNow } from './now';

/** The Workbench as the agent is given it: the text, and the view it is narrowed to (its name, for the ask's sentence). */
export interface WorkbenchSnapshot {
  text: string;
  view: string;
  /** How many cards it holds. */
  count: number;
}

/** The Workbench's counts for the ask's choices, by scope: develop, review, attention (agents asking, your turn). */
export interface AssistantCounts {
  develop: number;
  review: number;
  attention: number;
  cards: number;
}

export interface AssistantAsk {
  text: string;
  intent?: string;
  scope?: string;
  time?: string;
  at?: string;
  uses?: number;
  starred?: boolean;
}

export const assistantLive = reactive<{
  /** The widget's snapshot, by scope ('view' or 'all'), while it is drawn; null elsewhere. */
  snapshot: null | ((scope: string) => WorkbenchSnapshot);
  /** The saved view the Workbench is narrowed to, by name ('' for none), for the ask's "This view · Fleet". */
  view: string;
  /** Its counts for each choice, in the view and in everything shown; null with no widget on the page. */
  counts: null | { view: AssistantCounts; all: AssistantCounts };
  /** The intent the dock was opened for (the widget's Suggested work says none: the person picks), and a beat per opening. */
  intent: string;
  opened: number;
  /** Suggested work pressed: the composer opens its options and takes the cursor, once, mounted or not (round 2). */
  wantsOptions: boolean;
  /**
   * A Workbench card by its issue or pull request (`owner/repo#n`), on every page (assistant-cards-brief spec v1):
   * see WorkbenchCard, or null for a card the board does not have. What a pick's button does is the card's.
   */
  card: null | ((ref: string) => WorkbenchCard | null);
  /** Whether My Work's board is drawn: then it lends the cards, and the one that draws nothing stands down (WorkbenchCards.vue). */
  boardDrawn: boolean;
  /** Whether the lending board has drawn its answer (its cards are known), and whether one is on its way to lend them. */
  cardReady: null | (() => boolean);
  cardsExpected: boolean;
}>({
  snapshot: null, view: '', counts: null, intent: '', opened: 0, wantsOptions: false, card: null, boardDrawn: false, cardReady: null, cardsExpected: false,
});

/**
 * One Workbench card as the Assistant takes it: its face (`label` '' while the board shows none, a count not read yet),
 * whether a press starts an agent, what it does, whether that start is under way (`busy`), the press; the board's
 * section it is in (workbench-order.mjs WORKBENCH_SECTIONS' ids, or `snoozed`) and its title there ("In progress",
 * "Snoozed until Tue 9:00"); the card's own line ("The agent stopped here..."); its Open workspace row, null where the
 * board offers none, with the board's words for one that makes a workspace (`hint`); the last error and the last
 * thing Open workspace said it did.
 */
export interface WorkbenchCard {
  label: string;
  /** Its face waits for a count not read yet: a placeholder, as on the board, never another button meanwhile. */
  counting?: boolean;
  starts: boolean;
  does: string;
  busy: boolean;
  press: () => void;
  section: string;
  sectionTitle: string;
  line: string;
  openWorkspace: null | { label: string; makes: boolean; hint: string; making: boolean; press: () => void };
  error: string;
  note: string;
}

type CardLender = { fn: (ref: string) => WorkbenchCard | null; drawn: boolean; ready: () => boolean };

/** Who lends the cards: My Work's board while it is drawn, else the one that draws nothing (the latest of either). */
const cardLenders: CardLender[] = [];

function lendCards(): void {
  const drawn = cardLenders.filter((l) => l.drawn);
  const lender = drawn[drawn.length - 1] || cardLenders[cardLenders.length - 1];

  assistantLive.card = lender?.fn || null;
  assistantLive.cardReady = lender?.ready || null;
  assistantLive.boardDrawn = drawn.length > 0;
}

/** The board lends its cards while it is mounted, drawn or not, and says when its answer is known; the answer takes them back. */
export function provideWorkbenchCard(fn: (ref: string) => WorkbenchCard | null, { drawn = true, ready = () => true }: { drawn?: boolean; ready?: () => boolean } = {}): () => void {
  const lender = { fn, drawn, ready };

  cardLenders.push(lender);
  lendCards();

  return () => {
    const at = cardLenders.indexOf(lender);

    if (at >= 0) {
      cardLenders.splice(at, 1);
      lendCards();
    }
  };
}

/** The widget offers its snapshot while it is drawn; the answer takes it back. */
export function provideWorkbenchSnapshot(fn: (scope: string) => WorkbenchSnapshot): () => void {
  assistantLive.snapshot = fn;

  return () => {
    if (assistantLive.snapshot === fn) {
      assistantLive.snapshot = null;
      assistantLive.view = '';
      assistantLive.counts = null;
    }
  };
}

/** The Workbench now, for an ask, or null with no widget on the page (or one that could not say). */
export function workbenchSnapshot(scope = 'view'): WorkbenchSnapshot | null {
  try {
    return assistantLive.snapshot ? assistantLive.snapshot(scope) : null;
  } catch {
    return null;
  }
}

const ASKS_KEY = 'assistant.asks';

/** The person's asks in this browser, starred first then the newest. */
export function readAsks(): AssistantAsk[] {
  try {
    const kept = JSON.parse(readKept(ASKS_KEY) || '[]');

    return Array.isArray(kept) ? recentOrder(kept) : [];
  } catch {
    return [];
  }
}

function keepAsks(list: AssistantAsk[]): AssistantAsk[] {
  writeKept(ASKS_KEY, JSON.stringify(list));

  return recentOrder(list);
}

/** An ask made: kept, or counted again when the same words were asked before. */
export function rememberAsk(ask: AssistantAsk): AssistantAsk[] {
  return keepAsks(withRecent(readAsks(), ask));
}

export function starAsk(text: string, starred: boolean): AssistantAsk[] {
  return keepAsks(withStar(readAsks(), text, starred));
}

export function forgetAsk(text: string): AssistantAsk[] {
  return keepAsks(withoutAsk(readAsks(), text));
}

// ── The feed (spec step 2a): what dev-api says to the person, and their marks ──────────────────────────────

type Json = Record<string, any>;

const MARKS_KEY = 'assistant.marks';

function readLocalMarks(): Record<string, Json> {
  try {
    const kept = JSON.parse(readKept(MARKS_KEY) || '{}');

    return kept && typeof kept === 'object' ? kept : {};
  } catch {
    return {};
  }
}

/**
 * dev-api's messages (GET /assistant, pushed as they move) and the person's marks on them - the inbox's (`prefs.inbox`,
 * `ai:<key>`), in their preferences and this browser, the newer winning (inbox-state.mjs). Shared by the page's app
 * (the header's badge) and the dock's (the feed).
 */
export const assistantFeed = reactive<{ messages: Json[]; prefsMarks: Record<string, Json>; localMarks: Record<string, Json>; modes: Record<string, string>; modeErrors: Record<string, { say: string; row: string }>; ready: boolean; now: number }>({
  messages: [], prefsMarks: {}, localMarks: readLocalMarks(), modes: {}, modeErrors: {}, ready: false, now: Date.now(),
});

let following = false;

/** Follow the feed, once per page: dev-api pushes it; the read every quarter minute is only a floor. */
export function followAssistant(): void {
  if (following) {
    return;
  }
  following = true;
  watchPath('/assistant', (answer: Json) => {
    assistantFeed.messages = Array.isArray(answer?.messages) ? answer.messages : [];
    assistantFeed.ready = true;
    assistantFeed.now = Date.now();
  }, { every: 15_000 });
  // Pushed only when it changes: without a clock "3 min ago", and Today, stood still until the next message.
  subscribeNow(60_000, (t) => {
    assistantFeed.now = t;
  });
  readPrefs().then((prefs: Json) => {
    assistantFeed.prefsMarks = Object.fromEntries(Object.entries(prefs?.inbox || {}).filter(([id]) => id.startsWith('ai:'))) as Record<string, Json>;
    assistantFeed.modes = feedModesOf(prefs);
  }).catch(() => undefined);
  // Each source's mode (quiet-runs spec v2): heard as it changes - here at once, from another tab, or taken back when the
  // write fails - so the preferences are the one place it is kept.
  onPrefs((prefs: Json) => {
    assistantFeed.modes = feedModesOf(prefs);
  });
}

function assistantMarks(): Record<string, Json> {
  return inboxStateMerge(assistantFeed.prefsMarks, assistantFeed.localMarks) as Record<string, Json>;
}

/**
 * Whether the board's answer for the Assistant's cards is still on its way: a board lends them but has not drawn yet, or
 * one is being started (WorkbenchCards.vue). Until then a message whose place and button are its card's waits, rather
 * than showing a button and a section that change under the person (review round 1, 9).
 */
export function cardsWaiting(): boolean {
  return assistantLive.cardReady ? !assistantLive.cardReady() : assistantLive.cardsExpected;
}

/**
 * The feed as drawn: sections, every message shown, and the badge of the header's Assistant button and the panel's
 * Assistant tab (assistant-feed.mjs). Neither counts while the panel has no feed (design review W4): someone without an
 * agent of their own, or GET /me not answered yet, as the panel draws its feed (design review R2-S1).
 */
export function assistantView(): Json {
  const card = assistantLive.card;

  // Needs you holds only what the board has on the person's turn (assistant-cards-brief spec v1, 5).
  return feedOf(assistantFeed.messages, assistantMarks(), assistantFeed.now, {
    sectionOf: (ref: string) => card?.(ref)?.section || '', waiting: cardsWaiting(), modes: assistantFeed.modes, feed: meRecordAgentOwn(meNow.record, meNow.known) === true,
  });
}

/** The Feed list: every source of the last week and every one the person set, each with its mode (assistant-feed.mjs). */
export function assistantSources(): Json[] {
  return feedSources(assistantFeed.messages, assistantFeed.modes, assistantFeed.now);
}

/**
 * A source's mode chosen ('' puts its default back), saved in the person's preferences as a snooze is. A refused save
 * puts the old mode back (patchPrefs) and is said under the source (`modeErrors`, by its key) until it is chosen again:
 * in the Feed list, and on the feed's row it was chosen from (`row`, the row's key).
 */
export function setFeedMode(key: string, mode: string, row = ''): Promise<unknown> {
  assistantFeed.modeErrors = Object.fromEntries(Object.entries(assistantFeed.modeErrors).filter(([k]) => k !== key));

  return patchPrefs(feedModeOps(key, mode) as any).catch((e: unknown) => {
    assistantFeed.modeErrors = { ...assistantFeed.modeErrors, [key]: { say: feedSaveSay(e), row } };
  });
}

/** At most this many of the Assistant's references are read for context. */
const ASSISTANT_REFS_MAX = 12;

/**
 * The pull requests and issues the Assistant shows (`owner/repo#n`, lower case): its open messages' and its picks'. The
 * board reads their context as it reads its own cards on show, so the dock's button is the card's whatever tab the
 * board is on (review round 1, 5). None while the dock is closed: it shows nothing then, and the badge's count needs
 * only the cards' places, not what is read for their faces (review round 1, 6).
 */
export function assistantRefs(): string[] {
  const refs = new Set<string>();

  if (!drawerLive.open) {
    return [];
  }

  for (const m of assistantFeed.messages || []) {
    if (!m?.resolvedAt) {
      [m?.subject?.ref, ...(m?.picks || []).map((p: Json) => p?.ref)].filter(Boolean).forEach((ref) => refs.add(String(ref).toLowerCase()));
    }
  }

  return [...refs].slice(0, ASSISTANT_REFS_MAX);
}

/** Marks kept here at once and in the person's preferences, in one write. */
function keepMarks(next: Record<string, Json>): void {
  assistantFeed.localMarks = { ...assistantFeed.localMarks, ...next };
  writeKept(MARKS_KEY, JSON.stringify(assistantFeed.localMarks));
  patchPrefs(Object.entries(next).map(([id, value]) => ({ op: 'set', path: `inbox.${ id }`, value })) as any).catch(() => undefined);
}

/** The messages the person has had in front of them: seen at their fingerprint, so the badge stops pulsing for them. */
export function markAssistantSeen(messages: Json[]): void {
  const merged = assistantMarks();
  const now = Date.now();
  const next: Record<string, Json> = {};

  for (const m of messages || []) {
    if (m?.unseen) {
      next[markKey(m)] = inboxStateMark(merged[markKey(m)], m, 'seen', now);
    }
  }
  if (Object.keys(next).length) {
    keepMarks(next);
  }
}

/** One message put away, until it says something new; a folded row, every message in it. */
export function dismissAssistant(message: Json): void {
  const marks = assistantMarks();

  keepMarks(Object.fromEntries((message?.group?.items || [message]).map((m: Json) => [markKey(m), inboxStateMark(marks[markKey(m)], m, 'dismissed', Date.now())])));
}
