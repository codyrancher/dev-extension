// What a conversation draws of its transcript: each turn as something to draw, and the rows of what runs beside it.
//
// A part of chat-conversation.ts that only reads: it writes none of the refs it is given. Typing speed rests on it
// (0.3.1067): a turn is worked out by a computed of its own, kept by its message, so a message that is the same object
// is the same turn, which the page's `v-memo` leaves alone. So a message is never changed in place, and a turn reads
// nothing that changes with every letter or word (tests/chat-turns-kept.test.mjs).
import { computed } from 'vue';
import type { ComputedRef, Ref } from 'vue';

import {
  agentsFrom, linkPaths, noteFrom, renderMarkdown, renderPlain,
} from './chat';
import type { ChatAgent, ChatMessage, ChatToolCall } from './chat';
import {
  ASKING_TOOLS, askRecord, looseRecord, permissionMark, planKey,
} from './chat-ask-record.mjs';
import type {
  AskMemo, AskRecord, ChatAgentRow, ConversationBlock, ConversationDialog, ConversationTurn,
} from './chat-conversation';
import { canonicalTool, turnBlocks } from './chat-format.mjs';
import { callEnded } from './chat-interrupted.mjs';
import {
  isCliText, machineHeldTurn, matchesPromptKey, promptKey, unwrapPasted,
} from './chat-state.mjs';
import {
  agySubs, foldLine, isLive, ledgerLine, newFold, newLedger, subagentRows,
} from './subagents.mjs';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** One subagent's file as the last read had it: when it was written, its last line, and its name. */
interface AgentTail { at: number; last: string; name: string; raw?: string }

/** The refs of one conversation that its parts share: made once by useConversation, and handed to each part. */
export interface ChatRefs {
  cli: ComputedRef<'claude' | 'agy'>;
  messages: Ref<ChatMessage[]>;
  state: Ref<any>;
  pane: Ref<{ dialog: ConversationDialog | null }>;
  clock: Ref<number>;
  /** What was sent from the box and is not in the transcript yet. */
  pending: Ref<any[]>;
  /** The full words of what was sent here, for a line the CLI shows cut short. */
  sentTexts: Ref<string[]>;
  /** What the terminal printed for a command the transcript does not record. */
  echoes: Ref<any[]>;
  asks: Ref<Record<string, AskMemo>>;
  thumbs: Ref<Record<string, string>>;
  entries: Ref<any[]>;
  hook: Ref<any>;
  tails: Ref<Record<string, AgentTail>>;
  sentSubagents: Ref<{ rows: any[]; turnAt: string } | null>;
  /** `main`, or the subagent whose own transcript is shown, which `sub` holds. */
  view: Ref<string>;
  sub: Ref<{ messages: ChatMessage[] }>;
}

/** What the turns ask of the rest of the conversation. */
export interface ChatTurnsAsk {
  /** Its place in the line for room, or null when it waits for none. */
  line: Ref<unknown>;
  /** Messages kept for it while it rests, which its agent gets before anything sent from here (chat-line.ts useChatKept). */
  kept: Ref<any[]>;
  agentWord: () => string;
  when: (iso: string) => string;
  /** A message on its way that the transcript or the queue already shows. */
  hiddenByTurn: (message: any) => boolean;
  waitsOnWake: (message: any) => boolean;
}

function escapeText(text: unknown): string {
  return String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * agy's rows with what only a subagent's own transcript can say, from agents-api's: when it started, what it is doing,
 * what it has cost. Whether it is still going is agy's own status and notes, which the rows are made from.
 */
function withSent(rows: any[], sent: any[]): any[] {
  const byId = new Map(sent.map((r) => [r.id, r]));

  return byId.size ? rows.map((r) => {
    const s = byId.get(r.id);

    return s ? {
      ...r,
      startedAt:    s.startedAt || r.startedAt,
      runFrom:      s.runFrom || r.runFrom,
      tokens:       s.tokens,
      usd:          s.usd,
      usdEstimated: s.usdEstimated,
      toolUses:     s.toolUses,
      activity:     isLive(r) ? s.activity || r.activity : r.activity,
      endedAt:      r.endedAt || (isLive(r) ? '' : s.lastAt),
    } : r;
  }) : rows;
}

/** One of claude's subagents by the last line of its file alone, as subagentRows reads one. */
function subOfTail(id: string, t: AgentTail | undefined): any {
  const fold: any = newFold();

  if (t?.raw) {
    foldLine(fold, t.raw);
  }
  const wrote = t?.at ? new Date(t.at * 1000).toISOString() : '';

  fold.lastAt = wrote > fold.lastAt ? wrote : fold.lastAt;
  // A line cut short has lost its timestamp: what it is doing has gone on since the file was last written.
  if (fold.activity && !fold.activity.since) {
    fold.activity.since = wrote;
  }

  return {
    id, meta: { description: t?.name || '' }, fold, exists: !!t, tailOnly: true,
  };
}

/**
 * agy's subagents by when their parent started them: the invoke_subagent call's step, by the id its
 * result names and by its role. `call` is the call's id by the same keys, for a note to point at.
 */
function agyLaunchesIn(messages: ChatMessage[]): { at: Record<string, string>; call: Record<string, string> } {
  const at: Record<string, string> = {};
  const call: Record<string, string> = {};

  for (const m of messages) {
    for (const t of m.tools || []) {
      if (t.name !== 'invoke_subagent') {
        continue;
      }
      const id = /"conversationId":\s*"([^"]+)"/.exec(String(t.result || ''))?.[1];
      const role = String((t.input as any)?.Role || '');

      for (const k of [id, role].filter(Boolean) as string[]) {
        at[k] = at[k] || m.at || '';
        call[k] = t.id;
      }
    }
  }

  return { at, call };
}

/**
 * The CLI's own queue as turns, each line cut short given back its full words from `typed`.
 *
 * What is drawn is what the PERSON is waiting on the agent to read. The CLI queues its own lines the same way - a
 * background task finishing, a system reminder, a slash command, another agent's message - and drawn as notes those
 * were the whole bottom of the log of a review with a dozen background agents. Each appears in the history where the
 * agent reads it, once, as the note it is.
 */
function queuedByPerson(queue: string[], typed: string[]): any[] {
  const used = new Set<number>();

  return queue.map((raw, i) => {
    let text = unwrapPasted(raw);

    if (/(?:\.{3}|…)\s*$/.test(text) && !isCliText(text) && noteFrom(text) === null) {
      const rawKey = promptKey(text);
      const rawPrefix = text.replace(/(?:\.{3}|…)\s*$/, '').replace(/\s+/g, ' ').trim();
      const hit = typed.findIndex((cand, idx) => {
        if (used.has(idx)) {
          return false;
        }
        const candFlat = cand.replace(/\s+/g, ' ').trim();

        return (rawPrefix.length >= 16 && candFlat.startsWith(rawPrefix)) || matchesPromptKey(rawKey, promptKey(cand));
      });

      if (hit >= 0) {
        used.add(hit);
        text = typed[hit];
      }
    }

    return isCliText(text) || noteFrom(text) !== null ? null : {
      key: `queue-${ i }-${ text.slice(0, 24) }`, role: 'user', text, tools: [], thinking: '', images: [], at: '', queued: true, inQueue: true,
    };
  }).filter((m: any) => m?.text);
}

/**
 * The turn with its words among its steps, where they came. A turn that spoke only after its steps is drawn as it
 * always was: its rows in one block, its records after them, its text at the end.
 */
function inOrder(turn: ConversationTurn, recordOf: (call: ChatToolCall) => AskRecord | null): ConversationTurn {
  if (turn.role === 'user') {
    return turn;
  }
  const draw = (text: string) => linkPaths(renderMarkdown(text));
  const { blocks, tail } = turnBlocks(turn.text, turn.tools);
  const mixed = blocks.some((block: any) => block.text);
  const rows = new Map(turn.toolRows.map((row) => [row.id, row]));
  const placed = new Set<AskRecord>();
  const out = (mixed ? blocks : [{ key: 0, text: '', items: turn.tools }]).map((block: any): ConversationBlock => {
    const records = mixed ? block.items.map((call: ChatToolCall) => recordOf(call)).filter(Boolean) as AskRecord[] : [];

    records.forEach((record) => placed.add(record));

    return {
      // The first block's fold keeps the turn's own key: what was opened before the turn spoke again stays open.
      key:  block.key ? `${ turn.key }:${ block.key }` : turn.key,
      text: block.text,
      html: block.text ? draw(block.text) : '',
      rows: block.items.map((call: ChatToolCall) => rows.get(call.id)).filter(Boolean),
      records,
    };
  }).filter((block: ConversationBlock) => block.text || block.rows.length || block.records.length);
  const said = mixed ? tail : turn.text;
  const keys = new Set([...placed].map((record) => record.key));

  return {
    ...turn, blocks: out, said, html: draw(said), records: (turn.records || []).filter((record) => !keys.has(record.key)),
  };
}

/** What a turn takes from its place in the list: `asking`, `past` and the calls of the loose records drawn under it. */
interface TurnPlace { asking: boolean; past: boolean; loose: string[] }

/** The turns of a conversation as drawn, and the rows of what runs beside it. */
export function useChatTurns(chat: ChatRefs, ask: ChatTurnsAsk) {
  const {
    cli, messages, state, pane, clock, pending, sentTexts, echoes, asks, thumbs, entries, hook, tails, sentSubagents, view, sub,
  } = chat;

  /**
   * The subagents this conversation launched, for the tabs.
   *
   * Two CLIs say it in two places. claude names one in the `Agent` call that started it and
   * answers with its id, so the transcript holds the whole list - `agentsFrom`. agy writes a
   * file per subagent instead (`<brain>/<session>/.system_generated/subagents/<id>.json`,
   * carrying `subagentDescriptor.role`), and its transcript says nothing about them at all; the
   * frame lists that directory and sends each one's name beside its mtime, so here they come
   * off the tails. Which is also why an agy subagent appears a poll later than a claude one -
   * it appears when the directory does.
   */
  const agents = computed<ChatAgent[]>(() => {
    // For claude, also the ones the read found on disk whose launch is before the part of the transcript held,
    // named by their own `.meta.json` (chat-read.mjs).
    const found = cli.value === 'agy' ? [] : agentsFrom(messages.value);
    const known = new Set(found.map((a) => a.id));

    return [...found, ...Object.entries(tails.value).filter(([id]) => !known.has(id)).map(([id, t]) => ({ id, description: t.name || id.slice(0, 8) }))];
  });

  /** The main transcript's launches, notifications and stops, as the view holds it: for rows made here. */
  const ledger = computed(() => {
    const held = newLedger();

    for (const e of entries.value) {
      ledgerLine(held, e);
    }

    return held;
  });

  /** Subagent ids a hook names as asking: the permission prompt or question a subagent put up. */
  const asking = computed<Record<string, boolean>>(() => {
    const h = hook.value;
    const id = h?.permission?.agentId || h?.agentId || '';

    return id && (h.event === 'PermissionRequest' || h.event === 'Elicitation' || h.notification === 'worker_permission_prompt' || h.notification === 'permission_prompt') ? { [id]: true } : {};
  });

  const agyLaunches = computed(() => agyLaunchesIn(cli.value === 'agy' ? messages.value : []));

  /**
   * Everything running beside the conversation, as rows (subagents.mjs): its subagents, background
   * shells and Monitors, each with its state, what it is doing, how long it has run and what it cost.
   *
   * agents-api's rows when its read carries them: it follows every subagent's file and the main
   * transcript from offsets it keeps. Otherwise the same rules over what the view has - the main
   * transcript it holds and each subagent's last line - which know less (no names from `.meta.json`,
   * no nesting) and say the same states. agy's are always made here, from its files' roles, its
   * title status and its notes.
   */
  const subagents = computed<any[]>(() => {
    const now = clock.value;

    if (cli.value === 'agy') {
      const list = Object.entries(tails.value).map(([id, t]) => ({ id, name: t.name, at: t.at, last: t.last }));
      const notes = messages.value.filter((m) => m.role === 'note').map((m) => ({ text: m.text, detail: m.detail, at: m.at }));
      const rows = subagentRows({ cli: 'agy', subs: agySubs(list, state.value.agySubagents || [], notes, agyLaunches.value.at), ledger: ledger.value }, now);

      return withSent(rows, sentSubagents.value?.rows || []);
    }
    if (sentSubagents.value) {
      return sentSubagents.value.rows.map((r) => (asking.value[r.id] && isLive(r) ? { ...r, state: 'waiting' } : r));
    }
    const ids = new Set([
      ...Object.values(ledger.value.launches).filter((l: any) => l.kind === 'agent' && l.id).map((l: any) => l.id),
      ...Object.keys(tails.value),
    ]);

    return subagentRows({
      cli: 'claude', subs: [...ids].map((id) => subOfTail(id, tails.value[id])), ledger: ledger.value, waits: asking.value,
    }, now);
  });

  /** When the person's current turn began, for the panel's Earlier group: agy's, its last prompt. */
  const turnAt = computed(() => {
    if (cli.value === 'agy') {
      return [...messages.value].reverse().find((m) => m.role === 'user')?.at || '';
    }

    return sentSubagents.value?.turnAt || ledger.value.turnAt || '';
  });

  /**
   * The subagents in the older shape - id, description, working, last line, when - for what still
   * reads it, the ones still going first. Made from the rows above, so both say the same.
   */
  const agentRows = computed<ChatAgentRow[]>(() => subagents.value.filter((r) => r.kind === 'agent').map((r) => ({
    id: r.id, description: r.name, working: isLive(r), last: r.activity?.label || r.result?.summary || r.error || '', when: r.lastAt ? ask.when(r.lastAt) : '',
  })).sort((x, y) => Number(y.working) - Number(x.working)));

  const workingAgents = computed(() => agentRows.value.filter((a) => a.working).length);

  /** The newest message, when the machine has not taken it yet: drawn queued, not sent (C8, chat-state.mjs). */
  const heldOnMachine = computed(() => machineHeldTurn(messages.value, state.value.machineHeld));

  /** The messages drawn. What waits is only on the main conversation: what is typed goes to it, never to a subagent. */
  const shown = computed<any[]>(() => {
    if (view.value !== 'main') {
      return sub.value.messages;
    }
    const typed = [...pending.value.map((p: any) => String(p?.text || '')), ...sentTexts.value].filter(Boolean);
    const queued = queuedByPerson(state.value.queue || [], typed);
    const queuedKeys = queued.map((q: any) => promptKey(q.text)).filter(Boolean);
    const remainingPending = pending.value.filter((p: any) => {
      const pk = promptKey(p?.text || '');

      return !ask.hiddenByTurn(p) && (!pk || !queuedKeys.some((qk: string) => matchesPromptKey(qk, pk)));
    });

    const extra = [...echoes.value, ...queued, ...ask.kept.value, ...remainingPending];
    const held = heldOnMachine.value;
    const said = held ? messages.value.map((m) => (m.key === held ? { ...m, structured: true, queued: true, machineHeld: true } : m)) : messages.value;

    return extra.length ? [...said, ...extra] : said;
  });

  /**
   * An agy subagent's "Report from <role>" (or "<role> went idle" with its words): one line that points
   * at where it was started, whose row holds the report, rather than the report said a second time.
   */
  function agyReportNote(m: ChatMessage): Partial<ChatMessage> {
    const role = cli.value === 'agy' && m.role === 'note' ? (/^Report from (.+)$/.exec(m.text) || /^(?:Subagent )?(.+?) went idle$/.exec(m.text))?.[1] : '';
    const launch = role ? agyLaunches.value.call[role] : '';

    return launch ? {
      text: `${ role } reported`, tone: 'quiet', detail: undefined, launch,
    } : {};
  }

  /** The calls drawn in this transcript, so a remembered permission with none of its own is drawn where it was answered. */
  const drawnCalls = computed(() => new Set(shown.value.flatMap((m) => (m.tools || []).map((t: ChatToolCall) => t.id))));

  /**
   * The turn whose call the open card is: a question's or a plan's, which is hidden while it asks. The card is drawn in
   * that turn, where its record goes once answered, so the turn is not an empty bubble over the card and the answer
   * does not jump into it. Only the newest of claude's turns: a call an older turn left unanswered is not this card's.
   * And only a turn with no words: they are drawn under its tool rows, and the card is the last of the chat.
   */
  const askingTurn = computed(() => {
    const dialog = pane.value.dialog;
    const tool = dialog?.type === 'question' ? 'AskUserQuestion' : (dialog?.type === 'plan' ? 'ExitPlanMode' : '');
    // The card's own call, by its id when the card has one (a socket's card does; the terminal's does not).
    const mine = (t: ChatToolCall) => t?.name === tool && t.result === undefined && (!dialog?.callId || t.id === dialog.callId);
    const last = shown.value.filter((m) => m.role === 'assistant').at(-1);

    return tool && last && !String(last.text || '').trim() && (last.tools || []).some(mine) ? last.key : '';
  });

  /** The agent's last turn: one before it has ended whatever its adapter says, as the agent speaks again only once a turn's calls are done. */
  const lastSaid = computed(() => shown.value.map((m) => m.role).lastIndexOf('assistant'));

  /** The remembered permissions with no call in this transcript, by the turn each is drawn under: its own, else the last. */
  const looseCalls = computed(() => {
    const under: Record<string, string[]> = {};
    const calls = Object.entries(asks.value).filter(([call]) => !call.startsWith('plan:') && !drawnCalls.value.has(call));

    for (const [call, memo] of calls) {
      const key = shown.value.some((m) => m.key === memo.turnKey) ? memo.turnKey : shown.value.at(-1)?.key;

      (under[key || ''] ||= []).push(call);
    }

    return under;
  });

  /** The record a question or plan call has once answered, with what this page chose for it when it did. */
  function recordOf(t: ChatToolCall): AskRecord | null {
    if (!ASKING_TOOLS.has(t?.name)) {
      return null;
    }
    const memo = asks.value[t.id] || (t.name === 'ExitPlanMode' ? asks.value[planKey((t.input as any)?.plan)] : undefined);

    return askRecord(t, ask.agentWord(), memo || null) as AskRecord | null;
  }

  /**
   * A call as its row: through the canonical layer, as it arrives in whatever vocabulary its CLI writes and leaves with
   * the badge and the one-line summary the view draws, keyed on what the call DID (chat-format.mjs).
   */
  function toolRow(t: ChatToolCall, m: any, past: boolean): ConversationTurn['toolRows'][number] {
    const call = canonicalTool(t);
    // The images a tool read in agy's transcript are named (`media`), not carried: drawn once read.
    const read = (Array.isArray((t as any).media) ? (t as any).media : []).map((one: any) => thumbs.value[one?.path]).filter((d: string) => d && d.startsWith('data:'));

    // A backgrounded command's output file (agy's `outputFile`), as a path the log opens like any other.
    const output = typeof (t as any).outputFile === 'string' && (t as any).outputFile ? ` · output ${ escapeText((t as any).outputFile) }` : '';
    const decided = permissionMark(t, asks.value[t.id] || null, ask.agentWord());

    // Turned down, or stopped while it asked, is the person's doing: muted, never in the error tone of a call that failed.
    const quiet = decided && (decided.word === 'Denied' || !decided.word) ? { resultIsError: false } : {};
    const end = m.ended || (past ? 'completed' : '');
    const ended = callEnded(t.result, decided, end);

    return {
      ...call,
      ...(read.length && !call.images?.length ? { images: read } : {}),
      summaryHtml: linkPaths(`${ escapeText(call.summary) }${ output }`),
      ...(decided ? { decided, ...quiet } : {}),
      ...(ended ? { ended } : {}),
      ...(end && !ended && t.result === undefined ? { over: true } : {}),
    };
  }

  /** The one place a message becomes HTML. */
  function drawnTurn(m: any, { asking, past, loose }: TurnPlace): ConversationTurn {
    return inOrder({
      ...m,
      ...agyReportNote(m),
      ...(asking ? { asking: true } : {}),
      html:     m.role === 'user' ? renderPlain(m.text, m.parts) : '',
      queued:   !!m.queued,
      inQueue:  !!m.inQueue,
      failed:   !!m.failed,
      // Refused because its terminal had the chat: said only while that is so, as its button is there no longer.
      ...(m.code === 'in-terminal' && !state.value.terminal ? { refused: '' } : {}),
      waking:   ask.waitsOnWake(m),
      ...(m.lined && !m.failed && ask.line.value ? { inLine: true } : {}),
      unconfirmed: !!m.unconfirmed && !m.failed,
      // A question or a plan answered is its record, in place of its row; still waiting, it is the card at the end.
      toolRows: m.tools.filter((t: ChatToolCall) => !recordOf(t) && !(ASKING_TOOLS.has(t.name) && t.result === undefined && pane.value.dialog)).map((t: ChatToolCall) => toolRow(t, m, past)),
      records:  [
        ...m.tools.map((t: ChatToolCall) => recordOf(t)).filter(Boolean),
        ...loose.map((call) => looseRecord(asks.value[call], call)).filter(Boolean),
      ] as AskRecord[],
    } as ConversationTurn, recordOf);
  }

  /**
   * Each turn worked out once, and again only when something it reads changes: a computed of its own, kept by its message.
   * One list worked every turn out for each word that streamed in, 400 ms of a desktop's page at 200 turns and 4,000 calls
   * (2026-12-27). What a turn takes from its place in the list is `place`, so another turn's news is not its own.
   */
  const drawnTurns = new WeakMap<object, { place: string; turn: ComputedRef<ConversationTurn> }>();
  /** Every turn as something to draw. */
  const turns = computed<ConversationTurn[]>(() => shown.value.map((m, at) => {
    const asking = !!askingTurn.value && m.key === askingTurn.value;
    const past = at < lastSaid.value;
    const loose = looseCalls.value[m.key] || [];
    const place = JSON.stringify([asking, past, loose]);
    let kept = drawnTurns.get(m);

    if (kept?.place !== place) {
      kept = { place, turn: computed(() => drawnTurn(m, { asking, past, loose })) };
      drawnTurns.set(m, kept);
    }

    return kept!.turn.value;
  }));

  return {
    agents, agentRows, heldOnMachine, subagents, turnAt, turns, workingAgents,
  };
}
