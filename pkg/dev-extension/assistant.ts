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
import { readPrefs, patchPrefs } from './prefs';
import { inboxStateMerge, inboxStateMark } from './inbox-state.mjs';
import { feedOf, markKey } from './assistant-feed.mjs';
import { meNow } from './api';
import { meRecordAgentOwn } from './me-record.mjs';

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
   * A Workbench card's own button by its issue or pull request (`owner/repo#n`), while the widget is drawn (step 2b):
   * `{ label, starts, does, press }`, or null for a card it does not have. What a pick's button does is the card's.
   */
  card: null | ((ref: string) => null | { label: string; starts: boolean; does: string; press: () => void });
}>({
  snapshot: null, view: '', counts: null, intent: '', opened: 0, wantsOptions: false, card: null,
});

/** The widget lends its cards' own buttons while it is drawn; the answer takes them back. */
export function provideWorkbenchCard(fn: (ref: string) => null | { label: string; starts: boolean; does: string; press: () => void }): () => void {
  assistantLive.card = fn;

  return () => {
    if (assistantLive.card === fn) {
      assistantLive.card = null;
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
export const assistantFeed = reactive<{ messages: Json[]; prefsMarks: Record<string, Json>; localMarks: Record<string, Json>; ready: boolean; now: number }>({
  messages: [], prefsMarks: {}, localMarks: readLocalMarks(), ready: false, now: Date.now(),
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
  readPrefs().then((prefs: Json) => {
    assistantFeed.prefsMarks = Object.fromEntries(Object.entries(prefs?.inbox || {}).filter(([id]) => id.startsWith('ai:'))) as Record<string, Json>;
  }).catch(() => undefined);
}

function assistantMarks(): Record<string, Json> {
  return inboxStateMerge(assistantFeed.prefsMarks, assistantFeed.localMarks) as Record<string, Json>;
}

/**
 * The feed as drawn: sections, every message shown, and the badge of the header's Assistant button and the panel's
 * Assistant tab (assistant-feed.mjs). Neither counts while the panel has no feed (design review W4): someone without an
 * agent of their own, or GET /me not answered yet, as the panel draws its feed (design review R2-S1).
 */
export function assistantView(): Json {
  return feedOf(assistantFeed.messages, assistantMarks(), assistantFeed.now, { feed: meRecordAgentOwn(meNow.record, meNow.known) === true });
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

/** One message put away, until it says something new. */
export function dismissAssistant(message: Json): void {
  keepMarks({ [markKey(message)]: inboxStateMark(assistantMarks()[markKey(message)], message, 'dismissed', Date.now()) });
}
