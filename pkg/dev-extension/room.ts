// The room there is on this Rancher, as the pages know it: the one reading of GET /capacity and its stream, and the calls
// that follow from it (designs/capacity). What is said about it is room-words.mjs's; what it is drawn in is
// components/room's. A page that starts something makes one call here, startAnswered, with what dev-api answered.
//
// Nothing is ever held back because the page could not read: a reading that failed, or a dev-api from before this one
// (which answers 404), leaves the level at `ok`, draws nothing, and every start goes as it always did.
import { reactive } from 'vue';

import { nudge, watch } from './events';
import { devApi } from './http';
import { roomCanMake, roomCanPause, roomLevel, roomMine, roomPauseQuestion, roomStartQuestion } from './room-words.mjs';
import { ROOM_PREVIEWS, roomPreviewCapacity, roomPreviewSheet, roomPreviewWorkspace } from './room-previews.mjs';
import type { AskQuestion } from './components/ask';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** One waiting thing, as dev-api answers it everywhere it appears (designs/capacity/api.md, section 1). */
export interface RoomLine {
  id: string;
  kind: 'workspace' | 'start' | 'tool' | 'agent' | 'run';
  what: string;
  /** The title of its issue or pull request, '' until it is read. */
  about?: string;
  workspace: string;
  tool: string;
  conversation: string;
  automation: string;
  run: string;
  place: number;
  for: 'room' | 'turn';
  level: 'ok' | 'busy' | 'full';
  reason: string;
  since: string;
  late: boolean;
  mine: boolean;
  owner: string;
  mayStartNow: boolean;
  mayTakeOut: boolean;
  /** A message to a chat that has run waits, and the chat rests: its agent is what starts. */
  wake?: boolean;
}

/** What a start sends as `room`: wait in line when there is none, start whatever it costs, or only open what is paused. */
export type RoomAsk = 'wait' | 'now' | 'open';

/** How often the reading is asked for with no socket to hear it on. */
const ROOM_EVERY_MS = 15_000;
/** How long a dev-api that has no such route is left alone: a tab finds it soon after an update. */
const ROOM_MISSING_MS = 2 * 60_000;
/** A burst of presses is spoken for once, this long after the last. */
const ROOM_SHEET_AFTER_MS = 1000;
/** In this tab's session: the sheet has been open since there was last room. */
const ROOM_TOLD = 'dev-room-told';

/** `?room-preview=<state>`: a made-up reading, and nothing on the page writes while it is drawn. */
const PREVIEW_AT = Date.now();

export const ROOM_PREVIEW: string = (() => {
  const asked = typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('room-preview') || '';

  return ROOM_PREVIEWS.includes(asked) ? asked : '';
})();

export const room = reactive({
  /** The last reading, or null while there is none to go by. */
  capacity: (ROOM_PREVIEW ? roomPreviewCapacity(ROOM_PREVIEW, PREVIEW_AT) : null) as Json,
  /** `unread` until the first answer, `failed` when the last could not be had, `none` for a dev-api without it. */
  state:    (ROOM_PREVIEW ? (ROOM_PREVIEW === 'unread' ? 'failed' : 'read') : 'unread') as 'unread' | 'read' | 'failed' | 'none',
  /** The ids this tab took out, which a page's own list has until its next frame. */
  out:      [] as string[],
  /**
   * The one sheet: what was just pressed, as it was answered, and the level it was answered at. `none` is one started
   * thing that has no room, as a sentence calls it, which the sheet is then about; `found` once it has.
   */
  sheet:    {
    open: false, pressed: [] as RoomLine[], level: 'busy', reason: '', none: '', found: false,
  },
});

/** `busy` or `full`; `ok` with room, and whenever nobody can tell. */
export function levelNow(): 'ok' | 'busy' | 'full' {
  return room.state === 'read' ? roomLevel(room.capacity) as 'ok' | 'busy' | 'full' : 'ok';
}

/** Whether Make room is offered now: this Rancher is busy or full, and something on it may be paused. */
export function canMakeRoom(): boolean {
  return room.state === 'read' && roomCanMake(room.capacity);
}

/** Whether something here may be paused, whatever the level: that is what helps a start the cluster finds no room for. */
export function canPauseHere(): boolean {
  return room.state === 'read' && roomCanPause(room.capacity);
}

// ── The reading ──

let missingUntil = 0;
let watching = 0;
let stopWatch: (() => void) | null = null;

let toldHere = false;

/** Whether the sheet has been open since there was last room; `is` says so, or that there was room. */
function told(is?: boolean): boolean {
  toldHere = is ?? toldHere;
  try {
    if (is === true) {
      window.sessionStorage.setItem(ROOM_TOLD, '1');
    } else if (is === false) {
      window.sessionStorage.removeItem(ROOM_TOLD);
    }

    return toldHere || window.sessionStorage.getItem(ROOM_TOLD) === '1';
  } catch {
    return toldHere;
  }
}

function take(doc: Json) {
  if (!doc) {
    room.capacity = null;
    room.state = 'none';

    return;
  }
  room.capacity = doc;
  room.state = 'read';
  // There was room: the next busy spell is a new one, and may be spoken of. A reading that failed says nothing.
  if (doc.level === 'ok' && !doc.note) {
    told(false);
  }
}

async function readRoom(): Promise<Json> {
  if (Date.now() < missingUntil) {
    return null;
  }
  try {
    return await devApi('/capacity', { timeoutMs: 10_000 });
  } catch (e) {
    if ((e as Json)?.status === 404) {
      missingUntil = Date.now() + ROOM_MISSING_MS;

      return null;
    }
    room.state = 'failed';
    throw e;
  }
}

/** Keep the reading current while something draws it. Answers the way to let go of it, for `beforeUnmount`. */
export function watchRoom(): () => void {
  let held = true;

  watching += 1;
  if (watching === 1 && !ROOM_PREVIEW) {
    stopWatch = watch('/capacity', take, { every: ROOM_EVERY_MS, read: readRoom });
  }

  return () => {
    if (!held) {
      return;
    }
    held = false;
    watching -= 1;
    if (!watching) {
      stopWatch?.();
      stopWatch = null;
    }
  };
}

/** Read it again now: Try again in the sheet, and after anything that changes it. */
export async function readRoomAgain(): Promise<void> {
  if (ROOM_PREVIEW) {
    return;
  }
  try {
    take(await readRoom());
  } catch { /* `state` says so. */ }
}

/** A waiting thing as it is now: its place moves as others start, so what a page was answered goes out of date. */
export function lineNow<T extends { id: string } | null | undefined>(line: T): T {
  return ((line && (room.capacity?.line || []).find((l: RoomLine) => l.id === line.id)) || line) as T;
}

/** Whether a waiting thing has left the line: it started, was taken out, or could not start. */
export function lineLeft(line: { id: string }): boolean {
  return room.out.includes(line.id) || (room.capacity?.ended || []).some((entry: Json) => entry.id === line.id);
}

/**
 * A workspace's own place in line, being made or started again (not a tool's or an agent's in it): from the reading,
 * or from what else a page `knows` of it, a list's row or an answer. Null when it is not in line.
 */
export function workspaceLine(name: string, ...known: (RoomLine | null | undefined)[]): RoomLine | null {
  const read: RoomLine[] = room.state === 'read' ? room.capacity?.line || [] : [];
  const line = [...read, ...known].find((it) => it?.workspace === name && (it.kind === 'workspace' || it.kind === 'start') && !lineLeft(it));

  return line ? lineNow(line) : null;
}

/** The place in line of a message kept for the resting chat `id`: from the reading, or a list's row that is newer. */
export function wakeLine(id: string, known?: RoomLine | null): RoomLine | null {
  const read: RoomLine[] = room.state === 'read' ? room.capacity?.line || [] : [];
  const newer = known && (room.state !== 'read' || Date.parse(known.since) > Date.parse(room.capacity?.checkedAt)) ? [known] : [];

  return [...read, ...newer].find((it) => it.wake && it.conversation === id && !lineLeft(it)) || null;
}

/** The place in line of the conversation `id` itself: a new one's, or a message's to one that rests. */
export function conversationLine(id: string | undefined): RoomLine | null {
  const read: RoomLine[] = room.state === 'read' ? room.capacity?.line || [] : [];

  return (id && read.find((it) => it.kind === 'agent' && it.conversation === id && !lineLeft(it))) || null;
}

/** The person's own waiting things, in place order. */
export function linesNow(): RoomLine[] {
  return room.state === 'read' ? roomMine(room.capacity) as RoomLine[] : [];
}

// ── The sheet ──

let sheetTimer: ReturnType<typeof setTimeout> | null = null;
const pressed = new Map<string, RoomLine>();

function openWith(lines: RoomLine[], level: string, reason: string) {
  told(true);
  room.sheet = {
    open: true, pressed: lines, level, reason, none: '', found: false,
  };
}

/** Make room, the sidebar's sign and the bell: the sheet with nothing just asked, so with no footer. */
export function openRoom(): void {
  openWith([], levelNow() === 'full' ? 'full' : 'busy', room.capacity?.reason || '');
}

/** Make room for one thing that was started and has none: `named` is what a sentence calls it (roomNamed). */
export function openRoomFor(named: string): void {
  room.sheet = {
    open: true, pressed: [], level: 'full', reason: '', none: named, found: false,
  };
}

/** It no longer wants for room: a sheet that is open for it says that it is `starting`, and closes when it is not. */
export function roomFound(named: string, starting: boolean): void {
  if (room.sheet.none !== named) {
    return;
  }
  if (starting) {
    room.sheet.found = true;
  } else {
    closeRoom();
  }
}

export function closeRoom(): void {
  room.sheet.open = false;
}

/** The sheet of a `?room-preview=` that is about it, opened as a press would. */
export function openRoomPreview(): void {
  const sheet = ROOM_PREVIEW ? roomPreviewSheet(ROOM_PREVIEW, PREVIEW_AT) : null;

  if (sheet) {
    openWith(sheet.pressed as RoomLine[], sheet.level, sheet.reason);
  }
}

/** What `?room-preview=` says of the workspace on its own page, or null. */
export function roomPreviewOf(): Json {
  return ROOM_PREVIEW ? roomPreviewWorkspace(ROOM_PREVIEW, PREVIEW_AT) : null;
}

function speak() {
  sheetTimer = null;
  const lines = [...pressed.values()].filter((line) => !lineLeft(line)).map(lineNow);

  pressed.clear();
  const last = lines[lines.length - 1];

  if (last && !told() && !room.sheet.open) {
    openWith(lines, last.level === 'full' ? 'full' : 'busy', last.reason);
  }
}

/**
 * What dev-api answered to a start, said once here for every place that starts something: `started`, `in-line` or, for a
 * paused workspace that was only opened, `held`. What waits for room after a `press` opens the one sheet, a second after
 * the last press and once in a busy spell; a chat, an agent, an automation or a hook passes `press: false`.
 */
export function startAnswered(answer: Json, { press = true }: { press?: boolean } = {}): 'started' | 'in-line' | 'held' {
  if (answer?.held) {
    return 'held';
  }
  const line: RoomLine | null = answer?.line || null;

  if (!line) {
    return 'started';
  }
  nudge('/capacity');
  if (press && line.for === 'room') {
    pressed.set(line.id, line);
    clearTimeout(sheetTimer as ReturnType<typeof setTimeout>);
    sheetTimer = setTimeout(speak, ROOM_SHEET_AFTER_MS);
  }

  return 'in-line';
}

// ── What can be done about it ──

async function changeLine(what: 'start' | 'take-out', ids: string[]): Promise<void> {
  if (ROOM_PREVIEW) {
    room.capacity.line = room.capacity.line.filter((line: RoomLine) => !ids.includes(line.id));

    return;
  }
  const answer = await devApi('/capacity/line', { method: 'POST', body: JSON.stringify({ do: what, ids }) });

  if (room.capacity && Array.isArray(answer?.line)) {
    room.capacity.line = answer.line;
  }
  if (what === 'take-out') {
    room.out = [...room.out, ...(answer?.done || [])];
  }
  nudge('/capacity');
  if (answer?.refused?.length) {
    throw new Error(answer.refused[0].why || 'It was refused.');
  }
}

/** Start one now, before the others and without waiting for room. At full, dev-api takes it from an administrator alone. */
export function startNow(id: string): Promise<void> {
  return changeLine('start', [id]);
}

/** Take waiting things out of line. What was refused is thrown, with dev-api's reason; the rest is out. */
export function takeOut(ids: string[]): Promise<void> {
  return changeLine('take-out', ids);
}

/**
 * One of room-words.mjs's actions on a waiting thing, by its id: every place that draws them does them here. `ask` is
 * the asking component's askText (components/ask.ts). Answers whether the line changed, and throws why it did not.
 */
export async function roomAct(id: string, line: { id: string; kind?: string; what?: string }, ask: (q: AskQuestion) => Promise<string | null>): Promise<boolean> {
  if (id === 'make-room') {
    openRoom();

    return false;
  }
  if (id === 'take-out') {
    await takeOut([line.id]);

    return true;
  }
  if (id === 'start-anyway' && await ask(roomStartQuestion(line) as AskQuestion) === null) {
    return false;
  }
  await startNow(line.id);

  return true;
}

/** A largest user, or any workspace by its name: what a pause is about. */
export interface RoomPauseTarget { workspace?: string; tool?: string; what?: string; mine?: boolean; owner?: string; needsReason?: boolean }

/**
 * What a pause would lose, asked of dev-api as it is pressed: what the row was drawn from can be a minute old, and
 * nothing that works is paused with one press. What could not be read is asked about too.
 */
async function pauseLoses(target: RoomPauseTarget): Promise<Json> {
  if (ROOM_PREVIEW) {
    return target;
  }
  try {
    const path = target.workspace ? `/workspaces/${ encodeURIComponent(target.workspace) }/pause` : `/workspaces/me/pause?tool=${ encodeURIComponent(target.tool || '') }`;

    return { ...target, ...await devApi(path, { timeoutMs: 10_000 }) };
  } catch {
    return { ...target, ask: true, unread: true, unasked: true };
  }
}

/**
 * Pause a workspace (or stop one of the person's own tools), asking first when something of it would be lost. `ask` is
 * the asking component's askText (components/ask.ts); `started` is called once nothing more is asked. Answers false when
 * the person said no, and throws why it was not paused.
 */
export async function pause(target: RoomPauseTarget, ask: (q: AskQuestion) => Promise<string | null>, started: () => void = () => {}): Promise<boolean> {
  const question = roomPauseQuestion(await pauseLoses(target), { what: target.what || target.workspace });
  const reason = question ? await ask(question as AskQuestion) : '';

  if (reason === null) {
    return false;
  }
  started();
  if (ROOM_PREVIEW) {
    await new Promise((resolve) => setTimeout(resolve, 900));

    return true;
  }
  // Imported as it is needed: workspace-service imports this file. One of the person's own tools belongs to `me`.
  const { setWorkspaceRunningVia } = await import('./workspace-service');

  await setWorkspaceRunningVia(target.workspace || 'me', false, { pause: true, reason, tool: target.workspace ? '' : target.tool });
  nudge('/capacity');

  return true;
}
