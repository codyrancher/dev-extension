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
}>({
  snapshot: null, view: '', counts: null, intent: '', opened: 0,
});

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
