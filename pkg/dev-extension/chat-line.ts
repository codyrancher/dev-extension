// A new conversation that waits in line for room (designs/capacity), for the chat that shows it: whether it waits, and
// the messages typed into it meanwhile.
//
// While it waits the chat opens no socket, as agents-api starts the agent for the first one that opens. Each message goes
// to dev-api with its own id (startConversationPane), which keeps it in the agent pod with the first and takes an id once:
// one whose answer was lost, or that a reload finds here, is asked for again. What waits there is read back, so that
// another browser shows what was typed in the first. Who starts the conversation, and when, is dev-api's; with a dev-api
// from before the line, or none of this read, a chat is as it always was.
//
// useChatKept is the other half: a chat that has run and rests, which something in the cluster sent a message to while
// there was no room to start its agent.
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import type { ComputedRef, Ref } from 'vue';

import { conversationProject } from './conversation-id.mjs';
import { readKept, writeKept } from './page-memory.mjs';
import { lineLeft, room, startAnswered, wakeLine, watchRoom, workspaceLine } from './room';
import type { RoomLine } from './room';
import { roomKeptWords, roomWakeWords } from './room-words.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** How a conversation left the line without starting: taken out by a person, or `failed` with why. */
export interface ChatOut { how: 'taken-out' | 'failed'; why: string }

/** Where a conversation is: its place, how it left it without starting, or not known yet and to be waited for. */
export interface ChatPlace { line: RoomLine | null; out: ChatOut | null; unread: boolean }

/** What this browser was told of a conversation's last `entry` in the line; `over`: a start since answered that it waits no more. */
interface Told { entry: string; line?: RoomLine; out?: ChatOut; over?: boolean }

/** What the list calls one that has run. `none` never has, and '' is not known: then only its own place holds it. */
const RAN = ['working', 'input', 'idle', 'finished', 'gone'];
const KEPT = 'chat-lines';
const KEPT_MOST = 50;
const AGAIN_MS = 5000;
const WAKE_LOOK_MS = 5000;
const NOWHERE: ChatPlace = { line: null, out: null, unread: false };

let told: Record<string, Told> | null = null;

function toldOf(): Record<string, Told> {
  if (!told) {
    let kept: Json = null;

    try {
      kept = JSON.parse(readKept(KEPT) || '{}');
    } catch { /* As good as nothing kept. */ }
    told = reactive(kept && typeof kept === 'object' ? kept : {});
  }

  return told as Record<string, Told>;
}

function tell(id: string, what: Told | null): void {
  const all = toldOf();

  if (what) {
    all[id] = what;
  } else if (all[id]) {
    delete all[id];
  } else {
    return;
  }
  writeKept(KEPT, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-KEPT_MOST))));
}

/** How `id` last left the line, as the reading has it. */
function leftOf(id: string): Json {
  const was = toldOf()[id];

  return (room.capacity?.ended || []).filter((entry: Json) => (entry.id === was?.entry ? !was?.over : !!entry.conversation && entry.conversation === id)).pop() || null;
}

/** What dev-api answered to a start of the conversation `id`: the place it gave it, or that it waits for nothing. */
export function noteChatStart(id: string, answer: Json): RoomLine | null {
  const line: RoomLine | null = answer?.line || null;
  const was = lineOf(id)?.id || leftOf(id)?.id || toldOf()[id]?.entry;

  startAnswered(answer, { press: false });
  tell(id, line ? { entry: line.id, line } : (was ? { entry: was, over: true } : null));

  return line;
}

/** The place of `id` itself, from the reading or, until one that is newer, from the answer that gave it. */
function lineOf(id: string): RoomLine | null {
  const was = toldOf()[id];
  const read = (room.capacity?.line || []).find((line: RoomLine) => line.conversation === id);

  if (read) {
    return (was?.over && read.id === was.entry) || lineLeft(read) ? null : read;
  }
  if (!was?.line || lineLeft(was.line)) {
    return null;
  }

  return room.state === 'read' && Date.parse(room.capacity.checkedAt) > Date.parse(was.line.since) ? null : was.line;
}

/** Where the conversation `id` is, for one that has never run; `listed` is whether dev-api's list says it has not. */
export function chatPlace(id: string, listed: boolean): ChatPlace {
  const workspace = conversationProject(id);

  if (!workspace || room.state === 'none') {
    return NOWHERE;
  }
  const line = lineOf(id) || (listed ? workspaceLine(workspace) : null);

  if (line) {
    return { ...NOWHERE, line };
  }
  const was = toldOf()[id];
  const left = leftOf(id);

  if (left?.how === 'started') {
    return NOWHERE;
  }
  if (left || (was?.line && lineLeft(was.line))) {
    return { ...NOWHERE, out: { how: left?.how === 'failed' ? 'failed' : 'taken-out', why: String(left?.why || '') } };
  }

  return { ...NOWHERE, out: was?.out || null, unread: listed && room.state === 'unread' };
}

/** For a place that draws a chat only while its agent runs: the chat of one in line is drawn too, to be typed in. */
export function chatInLine(id: string): boolean {
  const { line, out } = chatPlace(id, false);

  return !!(line || out);
}

/** What a chat hands over: its conversation, its row in dev-api's list, its messages on their way, and its two roads. */
export interface ChatLineOf {
  id: Ref<string>;
  /** Null until the list has it. */
  row: ComputedRef<Json>;
  /** A conversation of the agent pod's, which this person may type in. */
  own: ComputedRef<boolean>;
  pending: Ref<Json[]>;
  /** startConversationPane: its answer. */
  start: (id: string, ask: { text?: string; messageId?: string }) => Promise<Json>;
  /** What waits for the conversation in the agent pod, QUEUED_BETWEEN one message and the next. */
  queued: (id: string) => Promise<string>;
  /** A message dev-api does not have, of a conversation that runs: sent as any other. */
  send: (copy: Json) => Promise<void> | void;
  refused: (error: Json) => string;
}

/** Between two messages in the queue: sessions.sh's QUEUE_SEPARATOR, as its `queue` writes it. */
export const QUEUED_BETWEEN = '\n\n--- Another message, sent before this conversation started: ---\n\n';
const sameWords = (text: Json) => String(text || '').replace(/\s+/g, ' ').trim();

export function useChatLine({
  id, row, own, pending, start, queued, send, refused,
}: ChatLineOf) {
  /** It has run, whatever else is said of it: it is never held back again. */
  const ran = computed(() => !!row.value && (!!row.value.alive || !!row.value.resting || RAN.includes(row.value.state)));
  const place = computed(() => (own.value && !ran.value ? chatPlace(id.value, row.value?.state === 'none') : NOWHERE));
  const line = computed(() => place.value.line);
  const out = computed(() => place.value.out);
  /** Nothing is opened and nothing read: its agent has not been started, and opening it would start it. */
  const waits = computed(() => !!(place.value.line || place.value.out || place.value.unread));

  let gone = false;
  let handing = false;
  let recalling = false;
  let again: ReturnType<typeof setTimeout> | null = null;

  const change = (key: string, what: Json) => {
    pending.value = pending.value.map((p) => (p.key === key ? { ...p, ...what } : p));
  };

  /** The messages dev-api has not said it has, one after another in the order they were typed. */
  async function hand(): Promise<void> {
    const at = id.value;

    if (handing) {
      return;
    }
    handing = true;
    try {
      while (!gone && id.value === at) {
        const copy = pending.value.find((p) => p.lined === 'ask' && !p.failed);

        if (!copy) {
          return;
        }
        let answer: Json = null;

        try {
          answer = await start(at, copy.elsewhere ? {} : { text: copy.text, messageId: copy.key });
        } catch (e) {
          if (gone || id.value !== at) {
            return;
          }
          if ((e as Json)?.status >= 400 && (e as Json).status < 500) {
            change(copy.key, { failed: true, refused: refused(e) });
            continue;
          }
          clearTimeout(again as ReturnType<typeof setTimeout>);
          again = setTimeout(hand, AGAIN_MS);

          return;
        }
        if (gone || id.value !== at) {
          return;
        }
        if (waits.value && !answer?.line && !answer?.taken && !copy.elsewhere) {
          // Not in line by this answer and in line by the reading: asked again once that has caught up.
          again = setTimeout(hand, AGAIN_MS);

          return;
        }
        if (answer?.line || answer?.taken || copy.elsewhere) {
          // Behind its workspace's own place, whose setup starts the conversation with what was kept for it.
          change(copy.key, { lined: 'kept', behind: !!answer?.line && !answer.line.conversation });
        } else {
          await send(copy);
        }
      }
    } finally {
      handing = false;
    }
  }

  /** A message typed while it waits, or Send again on one it left the line with: every one of them goes. */
  function say(): void {
    pending.value = pending.value.map((p) => (p.lined && p.failed ? { ...p, lined: 'ask', failed: false, refused: '' } : p));
    hand();
  }

  /**
   * Off the log once the conversation has said something: what waited is handed to the agent whole, as its first turn, in
   * which several messages are one.
   */
  function settle(messages: Json[]): void {
    if (!waits.value && pending.value.some((p) => p.lined === 'kept') && messages.some((m) => m?.role === 'user' || m?.role === 'assistant')) {
      pending.value = pending.value.filter((p) => p.lined !== 'kept');
    }
  }

  /**
   * What waits for it in the agent pod, drawn as this browser's own messages are: typed in another browser, it is nowhere
   * else to be seen until the conversation starts. In the queue's order, each of this browser's own found by its words.
   */
  async function recall(): Promise<void> {
    const at = id.value;

    if (recalling || !waits.value || place.value.unread || document.visibilityState === 'hidden') {
      return;
    }
    recalling = true;
    // A dev-api or an agents-api from before this read refuses it, and the chat is as it was.
    const text = await queued(at).catch(() => '');

    recalling = false;
    if (gone || id.value !== at || !waits.value) {
      return;
    }
    const mine = [...pending.value];
    const waiting = text.split(QUEUED_BETWEEN).filter((words) => words.trim()).map((words, i) => {
      const found = mine.findIndex((p) => p.lined && sameWords(p.text) === sameWords(words));

      return found >= 0 ? mine.splice(found, 1)[0] : {
        key: `queued-${ at }-${ i }-${ Date.now().toString(36) }`, role: 'user', text: words.trim(), tools: [], thinking: '', images: [], at: '', queued: true, structured: true, lined: 'kept', elsewhere: true, behind: !!line.value && !line.value.conversation,
      };
    });

    if (waiting.some((p) => !pending.value.includes(p))) {
      pending.value = [...waiting, ...mine];
    }
  }

  /** What to do about where it is now: tell the browser, and see to the messages that are here. */
  function look(): void {
    const at = id.value;

    if (!own.value || !at || place.value.unread) {
      return;
    }
    if (line.value) {
      if (line.value.conversation === at) {
        tell(at, { entry: line.value.id, line: line.value });
      }
    } else if (out.value) {
      tell(at, { entry: leftOf(at)?.id || toldOf()[at]?.entry || '', out: out.value });
      if (pending.value.some((p) => p.lined && !p.failed)) {
        pending.value = pending.value.map((p) => (p.lined ? { ...p, failed: true } : p));
      }
    } else {
      if (ran.value || toldOf()[at]?.line || toldOf()[at]?.out) {
        tell(at, null);
      }
      // Kept with a conversation nobody says is waiting: started, or lost from the line, and then this starts it.
      if (pending.value.some((p) => p.lined === 'kept' && !p.behind)) {
        start(at, {}).catch(() => {});
      }
    }
    hand();
  }

  let stopRoom: (() => void) | null = null;

  onMounted(() => {
    stopRoom = conversationProject(id.value) ? watchRoom() : null;
  });
  watch(id, (now) => {
    stopRoom?.();
    stopRoom = conversationProject(now) ? watchRoom() : null;
  });
  // After the render: a view moved to another conversation has that one's messages by then, never the last one's.
  watch([
    id, own, ran, () => place.value.unread, () => line.value?.id || '', () => !!out.value,
    () => pending.value.filter((p) => p.lined && !p.failed).length,
  ], look, { immediate: true, flush: 'post' });
  // Its place, first known or changed, and the tab come back to: something may have been typed in another meanwhile.
  watch([id, () => line.value?.id || '', () => !!out.value], recall, { immediate: true, flush: 'post' });
  document.addEventListener('visibilitychange', recall);
  onBeforeUnmount(() => {
    gone = true;
    document.removeEventListener('visibilitychange', recall);
    clearTimeout(again as ReturnType<typeof setTimeout>);
    stopRoom?.();
  });

  return {
    line, out, waits, say, settle,
  };
}

/**
 * The workspace of a conversation a message has just gone to: started for it when it is paused, first in line when there
 * is no room. The message is never held for it. `words` is what the chat says until it runs, '' otherwise.
 */
export function useWorkspaceWake(id: Ref<string>) {
  const waking = ref('');
  const answered = ref<RoomLine | null>(null);
  const words = computed(() => (waking.value && waking.value === conversationProject(id.value) ? roomWakeWords(workspaceLine(waking.value, answered.value)) : ''));
  let gone = false;
  let looking: ReturnType<typeof setTimeout> | null = null;

  async function look(name: string): Promise<Json> {
    const { workspaceStart } = await import('./workspace-service');

    return workspaceStart(name).catch(() => null);
  }

  function follow(name: string): void {
    looking = setTimeout(async() => {
      const start = await look(name);

      if (gone || waking.value !== name) {
        return;
      }
      if (start && !start.line && !['starting', 'slow'].includes(start.state)) {
        waking.value = '';

        return;
      }
      follow(name);
    }, WAKE_LOOK_MS);
  }

  async function sent(): Promise<void> {
    const name = conversationProject(id.value);

    if (!name || room.state !== 'read' || waking.value === name) {
      return;
    }
    const start = await look(name);

    if (gone || (start?.state !== 'stopped' && !start?.line)) {
      return;
    }
    clearTimeout(looking as ReturnType<typeof setTimeout>);
    answered.value = start.line || null;
    waking.value = name;
    try {
      const { setWorkspaceRunningVia } = await import('./workspace-service');
      const answer = await setWorkspaceRunningVia(name, true, { front: true });

      startAnswered(answer, { press: false });
      answered.value = answer?.line || null;
      follow(name);
    } catch {
      // The workspace's own page says why it does not start, and offers it.
      waking.value = '';
    }
  }

  onBeforeUnmount(() => {
    gone = true;
    clearTimeout(looking as ReturnType<typeof setTimeout>);
  });

  return { words, sent };
}

/** What useChatKept is told of a chat. */
export interface ChatKeptOf {
  id: Ref<string>;
  /** Its row in dev-api's list, which has its place in line. */
  row: ComputedRef<Json>;
  /** A conversation of the agent pod's, which this person may type in. */
  own: ComputedRef<boolean>;
  /** Its agent does not run, and is not on its way. */
  atRest: ComputedRef<boolean>;
  /** agents-api says that something is kept for it. */
  said: ComputedRef<boolean>;
  /** What is kept for it, QUEUED_BETWEEN one message and the next. */
  queued: (id: string) => Promise<string>;
  agentWord: () => string;
}

/** A message was kept before the agent got it, so its turn is later than the reading of it, but for two clocks. */
const CLOCKS_MS = 60_000;

/**
 * What waits for a chat at rest: messages from another chat, an automation or a hook, which came while there was no room
 * to start its agent (designs/capacity, G2). dev-api starts it once there is, and the person's own message at once, with
 * these first. `holds` is for whoever would start the agent for less than that: it would have them delivered.
 */
export function useChatKept({
  id, row, own, atRest, said, queued, agentWord,
}: ChatKeptOf) {
  /** What was read of it, and the conversation as it stands. */
  const queue = ref<Json[]>([]);
  const messages = shallowRef<Json[]>([]);
  /**
   * Drawn as turns after the last, and off the log once the conversation has them: they are handed over whole, as one
   * turn. The queue lets go of them only seconds later on a full machine, and is read again before that.
   */
  const kept = computed(() => {
    const turns = queue.value.length ? messages.value.filter((m) => m?.role === 'user').map((m) => ({ at: Date.parse(m.at), words: sameWords(m.text) })) : [];

    return queue.value.filter((k) => !turns.some((turn) => turn.at > k.readAt - CLOCKS_MS && turn.words.includes(sameWords(k.text))));
  });
  /** Read since agents-api last spoke of it, which knows more. */
  const read = ref(false);
  /** It would not start the agent for less than a message, and said that this is why. */
  const refused = ref(false);
  const line = computed(() => (atRest.value ? wakeLine(id.value, row.value?.line) : null));
  const some = computed(() => (read.value ? !!kept.value.length : said.value || refused.value));
  const holds = computed(() => !!line.value || some.value);
  const left = computed(() => (atRest.value && !line.value ? (room.capacity?.ended || []).filter((e: Json) => e.wake && e.conversation === id.value).pop() || null : null));
  const words = computed(() => (atRest.value && holds.value ? roomKeptWords({
    line: line.value, left: left.value, agent: agentWord(), mine: own.value,
  }) : ''));

  let gone = false;
  let reading = false;
  let again: ReturnType<typeof setTimeout> | null = null;

  async function recall(): Promise<void> {
    const at = id.value;

    clearTimeout(again as ReturnType<typeof setTimeout>);
    if (reading || !own.value || !(line.value || some.value || queue.value.length) || document.visibilityState === 'hidden') {
      return;
    }
    reading = true;
    // Refused by a dev-api or an agents-api from before this read: the row says that something waits all the same.
    const text = await queued(at).catch(() => null);

    reading = false;
    if (gone) {
      return;
    }
    if (id.value !== at) {
      recall();

      return;
    }
    if (text !== null) {
      const had = [...queue.value];

      queue.value = text.split(QUEUED_BETWEEN).filter((message) => message.trim()).map((message, i) => {
        const same = had.findIndex((m) => m.text === message.trim());

        return same >= 0 ? had.splice(same, 1)[0] : {
          key: `kept-${ at }-${ i }-${ Date.now().toString(36) }`, role: 'user', text: message.trim(), tools: [], thinking: '', images: [], at: '', queued: true, structured: true, lined: 'kept', readAt: Date.now(),
        };
      });
      read.value = true;
    }
    if (!atRest.value && queue.value.length) {
      // Its agent is up and is being given them: read until the queue has let go of them.
      again = setTimeout(recall, AGAIN_MS);
    }
  }

  /** The conversation has moved on. */
  function settle(list: Json[]): void {
    messages.value = list;
  }

  /** agents-api would not start the agent for less than a message: something is kept, whatever was read before. */
  function heard(): void {
    refused.value = true;
    read.value = false;
    recall();
  }

  let stopRoom: (() => void) | null = null;

  watch([id, said], ([now], [was]) => {
    read.value = false;
    refused.value = false;
    if (now !== was) {
      queue.value = [];
      messages.value = [];
    }
  }, { flush: 'sync' });
  watch([id, own, () => line.value?.id || '', said, atRest], recall, { immediate: true, flush: 'post' });
  // Its place and how it left the line are the reading's, which a page without a workspace may not keep.
  watch(holds, (waits) => {
    stopRoom?.();
    stopRoom = waits ? watchRoom() : null;
  }, { immediate: true });
  document.addEventListener('visibilitychange', recall);
  onBeforeUnmount(() => {
    gone = true;
    document.removeEventListener('visibilitychange', recall);
    clearTimeout(again as ReturnType<typeof setTimeout>);
    stopRoom?.();
  });

  return {
    kept, line, words, holds, settle, heard,
  };
}
