/**
 * Canonical ProviderAdapter contract, state projection, per-conversation adapter flag storage,
 * and ProviderAdapterManager registry for server-owned chat sessions in agents-api.
 *
 * Node builtins only: runs directly from the agent pod's /seed ConfigMap mount.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';

export const ADAPTER_MODES = Object.freeze(['tmux', 'acp', 'stream-json']);
export const DEFAULT_ADAPTER_MODE = 'tmux';

export const CANONICAL_PHASES = Object.freeze([
  'idle',
  'working',
  'question',
  'permission',
  'login',
  'gone',
]);

/** The phases a chat is in while a turn of its runs. */
const TURN_PHASES = new Set(['working', 'question', 'permission']);

export const ADAPTER_EVENT_TYPES = Object.freeze({
  STATE:            'state',
  TURN_START:       'turn_start',
  TURN_DELTA:       'turn_delta',
  TURN_END:         'turn_end',
  TOOL_CALL:        'tool_call',
  TOOL_RESULT:      'tool_result',
  REQUEST_OPEN:     'request_open',
  REQUEST_RESOLVED: 'request_resolved',
  QUEUE_UPDATED:    'queue_updated',
  MODEL_CHANGED:    'model_changed',
  ERROR:            'error',
  SESSION_CLOSED:   'session_closed',
  HANDOFF:          'handoff',
});

const SAFE_CONVERSATION_ID = /^[A-Za-z0-9._-]{1,160}$/;
export const STRUCTURED_ACTIVE_FILE = '.structured-active.json';

function chownLikeDir(file) {
  if (process.getuid?.() !== 0) {
    return;
  }
  try {
    const dirStat = fs.statSync(path.dirname(file));
    const fileStat = fs.statSync(file);

    if (fileStat.uid !== dirStat.uid || fileStat.gid !== dirStat.gid) {
      fs.chownSync(file, dirStat.uid, dirStat.gid);
    }
  } catch {
    // Best-effort ownership match.
  }
}

function writeFileAtomic(file, content, mode = 0o666) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${ file }.${ process.pid }.${ crypto.randomBytes(4).toString('hex') }.tmp`;

  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
  chownLikeDir(file);
}

/**
 * Normalize an adapter mode string to a supported value, defaulting to `'tmux'`.
 *
 * @param {unknown} value
 * @returns {'tmux' | 'acp' | 'stream-json'}
 */
export function normalizeAdapterMode(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';

  return ADAPTER_MODES.includes(raw) ? raw : DEFAULT_ADAPTER_MODE;
}

/**
 * True when the mode is a structured protocol adapter rather than legacy tmux scraping.
 *
 * @param {unknown} mode
 * @returns {boolean}
 */
export function isStructuredAdapter(mode) {
  const m = normalizeAdapterMode(mode);

  return m === 'acp' || m === 'stream-json';
}

/**
 * Resolve `${sessionsDir}/${id}.adapter` safely, rejecting path traversal.
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @returns {string}
 */
export function adapterFlagPath(sessionsDir, id) {
  if (!sessionsDir || typeof sessionsDir !== 'string') {
    throw new Error('sessionsDir is required');
  }
  if (!id || typeof id !== 'string' || !SAFE_CONVERSATION_ID.test(id) || id.includes('..')) {
    throw new Error(`Invalid conversation id for adapter flag: ${ String(id) }`);
  }

  return path.join(sessionsDir, `${ id }.adapter`);
}

/**
 * Read a conversation's persisted adapter mode from `${sessionsDir}/${id}.adapter`.
 * Defaults to `'tmux'` when the file is missing, unreadable, or contains an unknown value.
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @returns {'tmux' | 'acp' | 'stream-json'}
 */
export function readAdapterMode(sessionsDir, id) {
  try {
    const file = adapterFlagPath(sessionsDir, id);
    const raw = fs.readFileSync(file, 'utf8');

    return normalizeAdapterMode(raw);
  } catch {
    return DEFAULT_ADAPTER_MODE;
  }
}

/**
 * Persist a conversation's adapter mode to `${sessionsDir}/${id}.adapter` atomically.
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @param {string} mode
 * @returns {'tmux' | 'acp' | 'stream-json'}
 */
export function writeAdapterMode(sessionsDir, id, mode) {
  const raw = typeof mode === 'string' ? mode.trim().toLowerCase() : '';

  if (!ADAPTER_MODES.includes(raw)) {
    throw new Error(`Unsupported adapter mode: ${ String(mode) }`);
  }
  const file = adapterFlagPath(sessionsDir, id);

  writeFileAtomic(file, `${ raw }\n`);

  return raw;
}

/**
 * Resolve `${sessionsDir}/${id}.id` safely, rejecting path traversal.
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @returns {string}
 */
export function sessionIdFilePath(sessionsDir, id) {
  if (!sessionsDir || typeof sessionsDir !== 'string') {
    throw new Error('sessionsDir is required');
  }
  if (!id || typeof id !== 'string' || !SAFE_CONVERSATION_ID.test(id) || id.includes('..')) {
    throw new Error(`Invalid conversation id for session id file: ${ String(id) }`);
  }

  return path.join(sessionsDir, `${ id }.id`);
}

/**
 * Read a conversation's persisted CLI session id from `${sessionsDir}/${id}.id`.
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @returns {string}
 */
export function readSessionId(sessionsDir, id) {
  if (!sessionsDir || !id) {
    return '';
  }
  try {
    return fs.readFileSync(sessionIdFilePath(sessionsDir, id), 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * The state file a CLI's hook writes as it starts (`<sessions>/<id>.state.json`), written for an agent whose CLI fires
 * no hooks: agy, as agy-session.sh's mark_started writes it for a pane, in the same shape. The listing is keyed on state
 * files and claude's SessionStart hook writes one for stream-json, so without this an agy chat alone had no row: alive,
 * closed and resting all read as never opened (review I1).
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @param {{ cli?: string, sessionId?: string, cwd?: string, pid?: number }} [fields]
 */
export function writeStartedState(sessionsDir, id, {
  cli = 'agy', sessionId = '', cwd = '', pid = 0,
} = {}) {
  writeFileAtomic(path.join(path.dirname(sessionIdFilePath(sessionsDir, id)), `${ id }.state.json`), JSON.stringify({
    event: 'SessionStart', at: new Date().toISOString(), sessionId, transcript: '', cwd, pid: pid || 0, cli,
  }));
}

/**
 * Persist a conversation's CLI session id to `${sessionsDir}/${id}.id` atomically.
 *
 * @param {string} sessionsDir
 * @param {string} id
 * @param {string} sessionId
 * @returns {boolean}
 */
export function writeSessionId(sessionsDir, id, sessionId) {
  const clean = typeof sessionId === 'string' ? sessionId.trim() : '';

  if (!sessionsDir || !id || !clean) {
    return false;
  }
  try {
    const file = sessionIdFilePath(sessionsDir, id);

    writeFileAtomic(file, `${ clean }\n`);

    return true;
  } catch {
    return false;
  }
}

/**
 * Path to the persisted active structured sessions registry: `${sessionsDir}/.structured-active.json`.
 *
 * @param {string} sessionsDir
 * @returns {string}
 */
export function structuredActiveRegistryPath(sessionsDir) {
  if (!sessionsDir || typeof sessionsDir !== 'string') {
    throw new Error('sessionsDir is required');
  }

  return path.join(sessionsDir, STRUCTURED_ACTIVE_FILE);
}

/**
 * Read `${sessionsDir}/.structured-active.json`, failing soft to an empty v1 registry.
 *
 * @param {string} sessionsDir
 * @returns {{ version: 1, sessions: Record<string, object> }}
 */
export function readStructuredActiveRegistry(sessionsDir) {
  const empty = { version: 1, sessions: {} };

  if (!sessionsDir) {
    return empty;
  }
  try {
    const raw = fs.readFileSync(structuredActiveRegistryPath(sessionsDir), 'utf8');
    const parsed = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || !parsed.sessions || typeof parsed.sessions !== 'object') {
      return empty;
    }

    return {
      version:  1,
      sessions: { ...parsed.sessions },
    };
  } catch {
    return empty;
  }
}

/**
 * Atomically persist `${sessionsDir}/.structured-active.json`.
 *
 * @param {string} sessionsDir
 * @param {{ version?: number, sessions: Record<string, object> }} registry
 */
export function writeStructuredActiveRegistry(sessionsDir, registry) {
  if (!sessionsDir) {
    return;
  }
  const payload = {
    version:  1,
    sessions: registry && typeof registry.sessions === 'object' ? registry.sessions : {},
  };

  writeFileAtomic(structuredActiveRegistryPath(sessionsDir), `${ JSON.stringify(payload, null, 2) }\n`);
}

/**
 * The answers to a request's questions, by each question's text, as claude takes them. The page sends one answer keyed by
 * the request (chat-conversation.ts, adapterChoose); an answer keyed by a question's text is kept as it is, and any
 * other goes to the first question not yet answered.
 */
export function answersByQuestion(questions, answers) {
  const texts = (Array.isArray(questions) ? questions : []).map((q) => String(q?.question || '')).filter(Boolean);
  const given = answers && typeof answers === 'object' ? answers : {};
  const out = {};
  const rest = [];

  for (const [key, value] of Object.entries(given)) {
    if (texts.includes(key)) {
      out[key] = value;
    } else {
      rest.push(value);
    }
  }
  for (const text of texts) {
    if (!(text in out) && rest.length) {
      out[text] = rest.shift();
    }
  }

  return texts.length ? out : given;
}

/** The method of a request that is a form: agy's own questions, or an MCP server's to claude's person. */
export const FORM = 'form';

/**
 * A form as the questions of the page's card: a field each, of one or several choices, of yes and no, or of words. `own` is
 * the field that takes the person's own words for it, `q1_other` beside agy's `q1`; a choice without one is `closed`. A
 * field that may be left out has a choice for that where the card has no other way. [] for a form with any other field.
 */
function formQuestions(schema, header = '') {
  const properties = schema?.properties || {};
  const questions = Object.entries(properties).filter(([key]) => !(/_other$/.test(key) && key.slice(0, -6) in properties)).map(([key, field]) => {
    const named = (field.enum || field.items?.enum || []).map((value, i) => ({ const: value, title: field.enumNames?.[i] ?? value }));
    const choices = field.type === 'boolean' ? [{ const: true, title: 'Yes' }, { const: false, title: 'No' }] : field.oneOf || field.items?.anyOf || named;
    const own = [choices.length ? `${ key }_other` : key].find((k) => k in properties) || '';
    const multiSelect = field.type === 'array';
    const blank = multiSelect || own === `${ key }_other` || schema.required?.includes(key) ? [] : [{ title: 'Leave it blank' }];

    return (choices.length || /^(?:string|number|integer)$/.test(field.type)) && {
      key, own, closed: !own, header, number: /^(?:number|integer)$/.test(field.type), multiSelect,
      question: String(field.title || key),
      note:     String(field.description || ''),
      options:  [...choices, ...blank].map((o) => ({ label: String(o.title).trim(), value: o.const })),
    };
  });

  return questions.every(Boolean) ? questions : [];
}

/** The options whose labels, in their order and joined by ", ", are `words`, as the page sends several choices; null for words of one's own. */
function chosenOf(words, options) {
  for (const [i, o] of options.entries()) {
    const rest = words === o.label ? [] : words.startsWith(`${ o.label }, `) && chosenOf(words.slice(o.label.length + 2), options.slice(i + 1));

    if (rest) {
      return [o, ...rest];
    }
  }

  return null;
}

/**
 * Derive the canonical `dialog` summary from the active request list.
 * Guarantees that `dialog` is non-null if and only if an open request exists.
 *
 * @param {Array<object>} activeRequests
 * @returns {object | null}
 */
export function dialogFromActiveRequests(activeRequests) {
  if (!Array.isArray(activeRequests) || activeRequests.length === 0) {
    return null;
  }
  const first = activeRequests[0];

  return {
    requestId: first.requestId,
    kind:      first.kind,
    title:     first.title || '',
    prompt:    first.prompt || '',
    options:   Array.isArray(first.options) ? first.options.map((o) => ({ ...o })) : [],
    questions: Array.isArray(first.questions) ? first.questions.map((q) => ({ ...q })) : [],
    toolCall:  first.toolCall ? { ...first.toolCall } : null,
  };
}

/**
 * Construct a fresh canonical conversation state object.
 *
 * @param {object} [init]
 */
export function createCanonicalState(init = {}) {
  const activeRequests = Array.isArray(init.activeRequests) ? [...init.activeRequests] : [];
  const phase = CANONICAL_PHASES.includes(init.phase) ? init.phase : 'idle';

  return {
    id:              String(init.id || ''),
    adapter:         normalizeAdapterMode(init.adapter),
    phase,
    dialog:          init.dialog !== undefined ? init.dialog : dialogFromActiveRequests(activeRequests),
    turns:           Array.isArray(init.turns) ? [...init.turns] : [],
    activeRequests,
    queuedFollowUps: Array.isArray(init.queuedFollowUps) ? [...init.queuedFollowUps] : [],
    seq:             Number.isSafeInteger(init.seq) && init.seq >= 0 ? init.seq : 0,
    turnId:          init.turnId ?? null,
    error:           String(init.error || ''),
    model:           String(init.model || ''),
    effort:          String(init.effort || ''),
    mode:            String(init.mode || ''),
    usage:           init.usage ?? null,
    sessionId:       String(init.sessionId || ''),
  };
}

const MAX_TURNS_SNAPSHOT = 200;
const MAX_TOOL_OUTPUT_CHARS = 24_000;

/**
 * Bound a tool output payload so long-running sessions never bloat WebSocket `adapter_state` frames.
 *
 * @param {unknown} rawOutput
 * @param {number} [maxChars]
 */
export function truncateToolOutput(rawOutput, maxChars = MAX_TOOL_OUTPUT_CHARS) {
  if (rawOutput === null || rawOutput === undefined) {
    return rawOutput;
  }
  if (typeof rawOutput === 'string') {
    return rawOutput.length > maxChars ? `${ rawOutput.slice(0, maxChars) }\n… (truncated)` : rawOutput;
  }
  try {
    const text = JSON.stringify(rawOutput);

    if (text && text.length > maxChars) {
      return `${ text.slice(0, maxChars) }\n… (truncated)`;
    }
  } catch {
    return String(rawOutput).slice(0, maxChars);
  }

  return rawOutput;
}

/** How much of a chat's calls goes out in full, newest first: every state sent to the page carries all of it. */
const HISTORY_CALLS_CHARS = 1_000_000;
/** What is kept of each longer value of the calls before those. */
const HISTORY_OLD_CHARS = 500;
/**
 * Turns light enough to send whole on every change: every word and every call, the long inputs and outputs of the oldest
 * calls cut. In place. A history's as it is read, and a running chat's as each turn ends (emitEvent).
 */
export function lightened(turns) {
  const cut = (key, v) => (typeof v === 'string' && v.length > HISTORY_OLD_CHARS ? `${ v.slice(0, HISTORY_OLD_CHARS) }…` : v);
  let left = HISTORY_CALLS_CHARS;

  for (const call of turns.flatMap((t) => t.toolCalls || []).reverse()) {
    const size = JSON.stringify([call.rawInput, call.rawOutput])?.length || 0;

    left -= size;
    // What was asked of the person, or planned for them, is read again.
    if (left < 0 && size > HISTORY_OLD_CHARS && !['AskUserQuestion', 'ExitPlanMode'].includes(call.title)) {
      call.rawInput = JSON.parse(JSON.stringify(call.rawInput ?? null, cut));
      call.rawOutput = cut('', call.rawOutput);
    }
  }

  return turns;
}

/**
 * Deep-clone a canonical state object so subscribers cannot mutate server-owned state.
 *
 * @param {object} state
 */
export function cloneCanonicalState(state) {
  return JSON.parse(JSON.stringify(state));
}

/** What submitTurn answers for a turn the CLI has: its id, or its place behind the running turn. Never the turn's state. */
function submittedTurn(res) {
  if (res?.queued) {
    return {
      queued: true,
      ...(res.queueId ? { queueId: res.queueId } : {}),
      ...(Number.isInteger(res.position) ? { position: res.position } : {}),
    };
  }

  return { accepted: true, ...(res?.turnId ? { turnId: res.turnId } : {}) };
}

/**
 * Base class defining the uniform ProviderAdapter contract.
 * Subclasses: AgyAcpAdapter, ClaudeStreamAdapter, TmuxLegacyAdapter.
 */
export class ProviderAdapter extends EventEmitter {
  /**
   * @param {object} opts
   * @param {string} opts.id Conversation identifier
   * @param {'tmux' | 'acp' | 'stream-json'} opts.adapter Adapter mode
   */
  constructor(opts = {}) {
    super();
    this.id = String(opts.id || '');
    this.adapter = normalizeAdapterMode(opts.adapter);
    this.started = false;
    this.paused = false;
    this.closed = false;
    // When its state last changed, and its last event: activity times the idle pass (structured-idle.mjs) reads.
    this.updatedAt = Date.now();
    this.eventAt = this.updatedAt;
    // When a turn of its last began, asked for something or ended; 0 before the first (state-api.mjs adapterFactOverlay).
    this.turnedAt = 0;
    this.state = createCanonicalState({
      id:        this.id,
      adapter:   this.adapter,
      sessionId: opts.sessionId || '',
      model:     opts.model || '',
      effort:    opts.effort || '',
      mode:      opts.mode || '',
      // A machine chat's as an agents-api let go of it, a turn running included (C9).
      ...opts.kept,
    });
  }

  /** What a machine chat keeps for the next agents-api when this one lets go of it (machine-transport.mjs; C9). */
  _kept(more) {
    const {
      phase, turns, activeRequests, turnId, model, effort, mode, usage,
    } = this.state;

    return {
      phase, turns, activeRequests, turnId, model, effort, mode, usage, ...more,
    };
  }

  /**
   * Emit a canonical domain event, numbered by `state.seq`, to the listeners on `'event'`.
   *
   * @param {string} type
   * @param {object} [payload]
   */
  emitEvent(type, payload = {}) {
    // A long day's outputs made each state 22 MB (2026-12-27), sent whole to every open page on every change.
    if (type === ADAPTER_EVENT_TYPES.TURN_END) {
      lightened(this.state.turns || []);
    }
    this.state.seq += 1;
    const event = {
      seq:     this.state.seq,
      type,
      ts:      Date.now(),
      id:      this.id,
      adapter: this.adapter,
      ...payload,
    };

    this.eventAt = event.ts;
    this.emit('event', event);

    return event;
  }

  /**
   * Update canonical state fields and synchronize `dialog` from `activeRequests`.
   *
   * @param {object} patch
   * @param {boolean} [broadcast=true]
   */
  updateState(patch = {}, broadcast = true) {
    if (patch.phase !== undefined) {
      if (!CANONICAL_PHASES.includes(patch.phase)) {
        throw new Error(`Invalid canonical phase: ${ String(patch.phase) }`);
      }
      if (patch.phase !== this.state.phase && (TURN_PHASES.has(patch.phase) || TURN_PHASES.has(this.state.phase))) {
        this.turnedAt = Date.now();
      }
      this.state.phase = patch.phase;
    }
    for (const key of ['turnId', 'error', 'model', 'effort', 'mode', 'usage', 'sessionId', 'machineHeld']) {
      if (patch[key] !== undefined) {
        this.state[key] = patch[key];
      }
    }
    // A failure's code (claude's RESULT_CODES) goes with its words: set with them, and gone when they change.
    if (patch.error !== undefined) {
      if (patch.errorCode) {
        this.state.errorCode = String(patch.errorCode);
        // When: a page that signed the CLI in since knows the failure for an old one.
        this.state.erroredAt = Date.now();
      } else {
        delete this.state.errorCode;
        delete this.state.erroredAt;
      }
    }
    // Why a session that is gone went, by name (`resume-failed`): kept until a start opens it again, which takes it
    // off with null or ''. Absent from the state of one that never closed.
    if (patch.closedReason !== undefined) {
      if (patch.closedReason) {
        this.state.closedReason = patch.closedReason;
      } else {
        delete this.state.closedReason;
      }
    }
    // A conversation rested or closed idle (CC-1): the page shows it as resting, not as ended.
    if (patch.resting !== undefined) {
      if (patch.resting) {
        this.state.resting = true;
      } else {
        delete this.state.resting;
      }
    }
    if (patch.activeRequests !== undefined) {
      this.state.activeRequests = patch.activeRequests;
    }
    if (patch.queuedFollowUps !== undefined) {
      this.state.queuedFollowUps = patch.queuedFollowUps;
    }
    if (patch.turns !== undefined) {
      this.state.turns = patch.turns;
    }
    this.state.dialog = patch.dialog !== undefined ? patch.dialog : dialogFromActiveRequests(this.state.activeRequests);
    this.updatedAt = Date.now();

    if (broadcast) {
      this.emit('state', this.snapshot());
    }
  }

  /**
   * Return an immutable JSON-safe snapshot of the current canonical state.
   */
  snapshot() {
    if (Array.isArray(this.state.turns) && this.state.turns.length > MAX_TURNS_SNAPSHOT) {
      this.state.turns = this.state.turns.slice(-MAX_TURNS_SNAPSHOT);
    }

    return cloneCanonicalState(this.state);
  }

  /**
   * Enqueue a follow-up message while a turn is already running.
   *
   * @param {string} text
   * @param {Array<object>} [attachments]
   * @param {string} [messageId] the page's own name for it (submitTurn)
   */
  enqueueFollowUp(text, attachments = [], messageId = '') {
    const item = {
      id:          crypto.randomBytes(6).toString('hex'),
      ...(messageId ? { messageId } : {}),
      text:        String(text || ''),
      attachments: Array.isArray(attachments) ? attachments.map((a) => ({ ...a })) : [],
      queuedAt:    Date.now(),
    };

    this._queueIs([...this.state.queuedFollowUps, item]);
    this.emit('state', this.snapshot());

    return {
      queued:   true,
      queueId:  item.id,
      position: this.state.queuedFollowUps.length,
    };
  }

  /** Whether a turn runs now, which a follow-up waits for: each adapter's own. */
  turnRunning() {
    return false;
  }

  /**
   * The next queued follow-up, sent once no turn runs. Each turn's end calls this again, so the queue drains in order,
   * one at a time, until it is empty. No flag: sendTurn makes its turn the running one before it first waits, which is
   * what keeps a second call from sending another meanwhile. A flag held until the sent turn ended was still held when
   * that turn's own end called this, and the follow-up after it waited for some later turn to end.
   */
  _scheduleQueueFlush() {
    queueMicrotask(() => {
      // `given`: claude has it already, and starts on it by itself (claude-stream-adapter.mjs).
      if (this.paused || this.closed || this._exited || this._shuttingDown || this._starting || this.turnRunning() || this.state.queuedFollowUps.length === 0 || this.state.queuedFollowUps.some((q) => q.given)) {
        return;
      }
      const next = this.dequeueFollowUp();

      // A turn that fails is said on the state and as an ERROR event. One its CLI never got (`unsent`) is first in the
      // queue again, for the next start: its page has let go of the words.
      this.sendTurn(next.text, next.attachments).catch((e) => {
        if (e?.unsent) {
          this._queueIs([next, ...this.state.queuedFollowUps]);
          this.emit('state', this.snapshot());
        }
      });
    });
  }

  /**
   * Pop the next queued follow-up if any.
   */
  dequeueFollowUp() {
    const [next = null, ...rest] = this.state.queuedFollowUps;

    if (next) {
      this._queueIs(rest);
      this.emit('state', this.snapshot());
    }

    return next;
  }

  /** The queue as it is from now on, kept on disk and said to the chat. */
  _queueIs(queue) {
    this.state.queuedFollowUps = queue;
    this._keepFollowUps();
    this.emitEvent(ADAPTER_EVENT_TYPES.QUEUE_UPDATED, { queuedFollowUps: queue.map((q) => ({ ...q })) });
  }

  /** The queue on disk, for a chat that keeps one (CliAdapter). */
  _keepFollowUps() {}

  /**
   * The CLI has a turn: its write to the CLI went through, or the CLI has answered since. Said once per turn, as the
   * chat's TURN_START, and to the `handed` callback the turn was sent with (sendTurn's third argument), which is
   * what ProviderAdapterManager.submitTurn waits for. A turn is never started for the chat before its CLI has it:
   * the chat would show a message the CLI never got as said.
   *
   * @param {{ turnId: string, userTurn: { text: string }, handed?: boolean, onHanded?: Function }} active
   */
  turnHanded(active) {
    if (!active || active.handed) {
      return;
    }
    active.handed = true;
    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_START, { turnId: active.turnId, text: active.userTurn.text });
    active.onHanded?.({ accepted: true, turnId: active.turnId });
  }

  /**
   * A turn's records taken back out of the state: what a turn the CLI never got leaves, so that no snapshot shows
   * its message as said, and the page keeps it as unsent rather than matching it to a turn that never happened.
   */
  forgetTurns(...turns) {
    this.state.turns = this.state.turns.filter((t) => !turns.includes(t));
  }

  async startSession() {
    throw new Error(`${ this.constructor.name }.startSession() is not implemented`);
  }

  /**
   * Send a turn. `opts.handed`, when given, is called once the CLI has it (turnHanded); the returned promise settles
   * when the turn ends, or at once with its place for a follow-up queued behind the running turn.
   */
  async sendTurn() {
    throw new Error(`${ this.constructor.name }.sendTurn() is not implemented`);
  }

  async interruptTurn() {
    throw new Error(`${ this.constructor.name }.interruptTurn() is not implemented`);
  }

  async respondToRequest() {
    throw new Error(`${ this.constructor.name }.respondToRequest() is not implemented`);
  }

  async respondToUserInput() {
    throw new Error(`${ this.constructor.name }.respondToUserInput() is not implemented`);
  }

  async setModel(model, effort) {
    this.updateState({
      model:  model !== undefined ? String(model) : this.state.model,
      effort: effort !== undefined ? String(effort) : this.state.effort,
    });
    this.emitEvent(ADAPTER_EVENT_TYPES.MODEL_CHANGED, {
      model:  this.state.model,
      effort: this.state.effort,
      mode:   this.state.mode,
    });

    return { model: this.state.model, effort: this.state.effort };
  }

  async setMode(mode) {
    this.updateState({ mode: String(mode || '') });
    this.emitEvent(ADAPTER_EVENT_TYPES.MODEL_CHANGED, {
      model:  this.state.model,
      effort: this.state.effort,
      mode:   this.state.mode,
    });

    return { mode: this.state.mode };
  }

  async pause() {
    this.paused = true;
  }

  /**
   * The state and the SESSION_CLOSED event of a close (CC-1). With a reason (`idle`, `rest`) it is a rest: `resting`
   * and `closedReason` say so. Without one it is today's close, `reason: 'closed'`.
   */
  closedAs(reason) {
    this.updateState({
      phase: 'gone', activeRequests: [], turnId: null, ...(reason ? { resting: true, closedReason: reason } : {}),
    });
    this.emitEvent(ADAPTER_EVENT_TYPES.SESSION_CLOSED, { reason: reason || 'closed' });
  }

  async close(reason) {
    this.closed = true;
    this.closedAs(reason);
  }

  async stopSession() {
    return this.close();
  }
}

/** claude's or agy's turn, begun: what it says, thinks and runs is put on it as it comes. */
export function newTurn(id = `turn-${ crypto.randomBytes(6).toString('hex') }`, status = 'working') {
  return {
    id, role: 'assistant', text: '', thought: '', toolCalls: [], status, createdAt: Date.now(),
  };
}

/** A message and the CLI's turn after it, as the state holds them. */
export function newTurns(text, attachments) {
  const assistantTurn = newTurn();

  return {
    turnId:   assistantTurn.id,
    userTurn: {
      id:          `user-${ assistantTurn.id }`,
      role:        'user',
      text:        String(text || ''),
      attachments: Array.isArray(attachments) ? attachments.map((a) => ({ ...a })) : [],
      createdAt:   assistantTurn.createdAt,
    },
    assistantTurn,
  };
}

/** A turn that is over, as `status`, with none of the marks a running one keeps (CliAdapter `_say`, claude's `_streamed*`). */
export function endTurn(turn, status) {
  Object.keys(turn).filter((key) => key.startsWith('_')).forEach((key) => delete turn[key]);
  turn.status = status;
}

/**
 * What was said to a CLI after the last message `had` has, by `back`, its transcript's turns; null when `back` does not
 * have that message, as a machine's transcript copied here before it was sent.
 */
export function saidSince(had, back) {
  const last = had.findLast((t) => t.role === 'user')?.text;
  const at = back.findLastIndex((t) => t.role === 'user' && t.text === last);

  return at < 0 ? null : back.slice(at + 1).filter((t) => t.role === 'user').map((t) => t.text);
}

/** The turns a chat's CLI was cut off in, `[{ from, at, text, thought }]`, as CliAdapter `_keepCut` wrote them to `file`. */
export function cutTurnsIn(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}
/** How many of them are kept, the newest. */
const CUT_TURNS_KEPT = 20;

/** How long a message kept through a restart is still sent after it. */
const FOLLOW_UP_KEPT_MS = 24 * 60 * 60_000;
/** What a start fails with when its chat is closed meanwhile, in words the page knows (chat-adapter.ts ADAPTER_EXIT_WORDS). */
export const closedError = (mode) => new Error(mode === 'acp' ? 'ACP session closed' : 'Claude stream session closed');
/** How many submitted messages are remembered by name, over all chats: a page asks again within minutes. */
const SUBMITTED_KEPT = 1000;

/**
 * What AgyAcpAdapter and ClaudeStreamAdapter both are: a chat with a CLI running as a child process, spoken to in lines
 * of JSON over its stdin and stdout. A subclass says what a line means (`_message`), what an exit is
 * (`_handleProcessExit`) and what else stops with it (`_shutdown`).
 *
 * @param {object} opts
 * @param {string} [opts.cwd] Working directory of the CLI
 * @param {object} [opts.env] Its environment
 * @param {typeof nodeSpawn} [opts.spawn] Injectable `child_process.spawn` for deterministic tests
 * @param {object} [opts.transport] Injectable stdio transport `{ stdin, stdout, stderr, kill, on, pid }`
 * @param {(argv: string[]) => string[]} [opts.asPaneUser] Wraps the argv to run as the pane's user
 * @param {number} [opts.exitGraceMs] Grace period before SIGTERM (default 2500ms)
 * @param {number} [opts.killGraceMs] Grace period before SIGKILL (default 1500ms)
 */
export class CliAdapter extends ProviderAdapter {
  constructor(opts = {}, given = {}) {
    super({ ...opts, ...given });
    this.opts = opts;
    this.cwd = opts.cwd || process.cwd();
    this.sessionsDir = opts.sessionsDir || '';
    this.spawnFn = opts.spawn || nodeSpawn;
    this.exitGraceMs = Number.isFinite(opts.exitGraceMs) ? opts.exitGraceMs : 2_500;
    this.killGraceMs = Number.isFinite(opts.killGraceMs) ? opts.killGraceMs : 1_500;
    this.proc = null;
    this.stderrChunks = [];
    this._persistedSessionId = '';
    this._shuttingDown = false;
    this._exited = false;
  }

  /** Whether its CLI is up, so that a start has nothing to do. */
  _up() {
    return Boolean(this.proc && !this._exited && this.started && !this.paused);
  }

  /**
   * A CLI for this chat, in the place of the one before it: `opts.transport`, or `this.bin` run with `args`. None for a
   * chat closed while its start waited: nobody would hold it, or ever end it.
   */
  _launch(args, opts) {
    if (this.closed) {
      throw closedError(this.adapter);
    }
    this._shuttingDown = this._left = this._exited = this.paused = false;
    // This start's own words, if it fails.
    this.stderrChunks = [];
    this._exitPromise = new Promise((resolve) => {
      this._resolveExit = resolve;
    });
    const wrap = opts.asPaneUser || this.opts.asPaneUser || ((argv) => argv);
    const [bin, ...rest] = wrap([this.bin, ...args]);
    const proc = opts.transport || this.opts.transport || this.spawnFn(bin, rest, {
      cwd: opts.cwd || this.cwd, env: opts.env || this.opts.env || process.env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const decoder = new StringDecoder('utf8');
    let held = '';
    // Only the CLI this chat runs now: one it was started again after can still have a line or its `close` to say, which
    // would be read as the new one's, or end it.
    const on = (stream, event, fn) => stream?.on?.(event, (...a) => (proc === this.proc ? fn(...a) : undefined));

    this.proc = proc;
    // A write to a CLI that has closed its stdin fails with EPIPE. The write's own callback tells what waits on it;
    // unheard here, the stream's error would be thrown out of agents-api.
    proc.stdin?.on?.('error', () => {});
    on(proc.stdout, 'data', (chunk) => {
      const lines = decoder.write(chunk).split('\n');

      lines[0] = held + lines[0];
      held = lines.pop();
      lines.forEach((line) => this._line(line));
    });
    on(proc.stderr, 'data', (chunk) => {
      this.stderrChunks.push(String(chunk));
      this.stderrChunks.splice(0, this.stderrChunks.length - 50);
      this._complained(String(chunk));
    });
    on(proc, 'error', (err) => this._handleProcessExit(null, null, err));
    on(proc, 'exit', (code, signal) => this._handleProcessExit(code, signal, null));
    on(proc, 'close', (code, signal) => this._handleProcessExit(code, signal, null));
    // What a machine's transport still holds of the person's messages (machine-transport.mjs, `held`), kept as not there
    // yet. Said when it changes: the lines of a start it holds say nothing new, and a state each would end the page's waking.
    on(proc, 'held', (texts) => {
      if (JSON.stringify(texts) !== JSON.stringify(this.state.machineHeld || [])) {
        this.updateState({ machineHeld: texts });
        this._keepFollowUps();
      }
    });
    on(proc, 'keep', (save) => save(this._kept()));
    // Let go of, not gone: what it was sent is its own still, and is not sent again from here.
    on(proc, 'left', () => (this._shuttingDown = this._left = true));
  }

  _line(line) {
    let msg = null;

    try {
      msg = line.trim() && JSON.parse(line);
    } catch {
      // A diagnostic of its own on stdout.
    }
    msg && typeof msg === 'object' && this._message(msg);
  }

  /** What it said on stderr, for a subclass that reads something in it. */
  _complained() {}

  /** Its last words on stderr, which say why a start failed; '' when it said none. */
  _lastWords() {
    return this.stderrChunks.join('').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 400);
  }

  /** One NDJSON line to its stdin. `written(err)`, when given, is the write's callback: err when it failed. */
  _writeJson(obj, written) {
    if (!this.proc?.stdin || this.proc.stdin.destroyed || this._exited) {
      throw new Error(this.notWritable);
    }
    this.proc.stdin.write(`${ JSON.stringify(obj) }\n`, written);
  }

  _persistSessionId(sessionId) {
    const clean = String(sessionId || '').trim();

    if (clean && clean !== this._persistedSessionId && writeSessionId(this.sessionsDir, this.id, clean)) {
      this._persistedSessionId = clean;
    }
  }

  /** The next of its words or thoughts (`channel`), on `turn` and out to the chat; a blank line first after a step before it. */
  _say(turn, channel, words) {
    const flag = `_${ channel }Apart`;
    const before = turn[channel] || '';
    const text = `${ turn[flag] && before && !before.endsWith('\n') ? '\n\n' : '' }${ words }`;

    turn[flag] = false;
    turn[channel] = before + text;
    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, { turnId: turn.id, channel, text });
  }

  /** A tool call as it now is, out to the chat. */
  _sayCall(type, turn, call) {
    this.emitEvent(type, { turnId: turn.id, toolCall: { ...call } });
  }

  /** The turn that holds a call, the newest first. */
  _turnOfCall(toolCallId) {
    return this.state.turns.findLast((t) => t.role === 'assistant' && t.toolCalls?.some((c) => c.toolCallId === toolCallId));
  }

  /** A request of the CLI's the chat waits on now: a permission, or a question. */
  _ask(req) {
    this.updateState({ activeRequests: [...this.state.activeRequests, req], phase: req.kind });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_OPEN, { request: { ...req } });
  }

  /**
   * Ask the person what a form asks, as `req` with its questions. False for a form the card cannot draw, which the chat
   * then says: whoever sent it is told no at once rather than left waiting.
   */
  _askForm(req, schema, message, header) {
    const questions = formQuestions(schema, header);

    if (!questions.length) {
      this._say(this._ensureAssistantTurn(), 'text', `\n\n_Workbench can't show this form, so it was declined: ${ message || 'no message' }_\n\n`);

      return false;
    }
    const [{ question: prompt, options, closed }] = questions;

    this._ask({
      ...req,
      kind:      'question',
      method:    FORM,
      title:     header || 'Question',
      prompt,
      options:   [...options.map(({ label }) => ({ optionId: label, name: label })), ...(closed ? [] : [{ optionId: 'other', name: 'Other', input: true, action: 'other' }])],
      questions,
      createdAt: Date.now(),
    });

    return true;
  }

  /** The answers to a form: its `content`, by field, and the `words` for each question, '' for one left out. */
  _formAnswer({ questions }, answers) {
    const given = answersByQuestion(questions, answers);
    const words = questions.map((q) => String(given[q.question] || '').trim());
    const content = {};

    questions.forEach((q, i) => {
      const chosen = q.multiSelect ? chosenOf(words[i], q.options) : q.options.find((o) => o.label === words[i]);

      if (chosen) {
        content[q.key] = q.multiSelect ? chosen.map((o) => o.value) : chosen.value;
      } else if (words[i]) {
        content[q.own || q.key] = q.number && Number.isFinite(Number(words[i])) ? Number(words[i]) : words[i];
      }
    });

    return { content, words };
  }

  /** The open request with this exact id; throws when there is none. */
  _asked(requestId, input = false) {
    const key = String(requestId);
    const req = this.state.activeRequests.find((r) => r.requestId === key);

    if (!req) {
      throw new Error(input ? `No active user-input request with id "${ key }"` : `No active request with id "${ key }"`);
    }

    return req;
  }

  /** A request that is answered, or that its CLI took back (`cancelled`): the chat goes on to the next, or on with its turn. */
  _settle(req, said) {
    const activeRequests = this.state.activeRequests.filter((r) => r !== req);

    this.updateState({ activeRequests, phase: activeRequests[0]?.kind || (this.turnRunning() ? 'working' : 'idle') });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, { requestId: req.requestId, kind: req.kind, ...said });

    return { requestId: req.requestId, ...said };
  }

  /** Every open request answered with `line(req)`, a no, so that a CLI told to stop is not waiting on one. */
  _cancelRequests(line) {
    for (const req of [...this.state.activeRequests]) {
      try {
        this._writeJson(line(req));
      } catch {
        // Its CLI has gone, and the request with it.
      }
      this._settle(req, { cancelled: true });
    }
  }

  /**
   * The queue on disk, `<id>.followups`, as it is now: a message sent just before agents-api restarts is still sent. A
   * machine's CLI outlives agents-api, so what has reached it is still `given`, for the next one to wait on.
   */
  _keepFollowUps() {
    const file = this._followUpsFile();
    const has = (q) => q.given && this.opts.machine && !this.state.machineHeld?.includes(q.text);
    const kept = this.state.queuedFollowUps.map((q) => (has(q) ? q : { ...q, given: undefined }));

    try {
      if (file && kept.length) {
        writeFileAtomic(file, JSON.stringify(kept), 0o600);
      } else if (file) {
        fs.rmSync(file, { force: true });
      }
    } catch {
      // Kept in memory all the same.
    }
  }

  /**
   * The queue the last agents-api left, into an empty one, and the names of what it took (submitTurn). Not one from long
   * before: nobody is waiting for that.
   */
  _keptFollowUps() {
    if (this.state.queuedFollowUps.length) {
      return;
    }
    try {
      this.state.queuedFollowUps = JSON.parse(fs.readFileSync(this._followUpsFile(), 'utf8'))
        .filter((q) => typeof q?.text === 'string' && Date.now() - q.queuedAt < FOLLOW_UP_KEPT_MS);
      this.tookBefore = this.state.queuedFollowUps.map((q) => q.messageId).filter(Boolean);
    } catch {
      // None kept.
    }
  }

  /**
   * `active`, a turn its CLI is cut off in, kept as far as it had got (`<id>.cut`): the CLI writes a message to its
   * transcript only once it is complete, so the next start, which reads the chat back from there, would have nothing of
   * one it was in the middle of (adapter-history.mjs withCutTurns). Not a machine's: its CLI outlives agents-api.
   */
  _keepCut(active) {
    const file = this._cutFile();

    if (!file || !active?.handed || active.stopping || active.stop || this.opts.machine) {
      return;
    }
    const { createdAt: from, text, thought } = active.assistantTurn;
    const kept = [...cutTurnsIn(file).filter((c) => c.from !== from), { from, at: Date.now(), text, thought }];

    try {
      writeFileAtomic(file, JSON.stringify(kept.slice(-CUT_TURNS_KEPT)), 0o600);
    } catch {
      // The transcript has what it has.
    }
  }

  _cutFile() {
    return this._fileOf('cut');
  }

  _followUpsFile() {
    return this._fileOf('followups');
  }

  _fileOf(kind) {
    return this.sessionsDir && this.id ? path.join(this.sessionsDir, `${ this.id }.${ kind }`) : '';
  }

  /**
   * End the CLI cleanly for the Chat -> Terminal hand-off, so that the terminal's never finds the session still open.
   * Answers with what `_shutdown` says of it.
   */
  async pause() {
    if (!this.paused || !this._exited) {
      this._down = await this._shutdown({ pause: true });
      this.paused = true;
      this.updateState({ phase: 'idle', activeRequests: [], turnId: null });
    }

    return { paused: true, ...this._down };
  }

  /** End the CLI for good. */
  async close(reason) {
    if (!this.closed || !this._exited) {
      // First, so that nothing starts another CLI while this one goes (_launch).
      this.closed = true;
      this._down = await this._shutdown({ pause: false });
      this.paused = false;
      this.closedAs(reason);
    }

    return { closed: true, ...this._down };
  }

  /** Its stdin ended, then SIGTERM, then SIGKILL, each when the one before has not ended it in time. */
  async _terminateProcess() {
    const proc = this.proc;
    const gone = (ms) => Promise.race([this._exitPromise, new Promise((resolve) => setTimeout(resolve, ms))]);

    if (!proc || this._exited) {
      return;
    }
    try {
      proc.stdin?.destroyed || proc.stdin?.end?.();
    } catch {
      // Its stdin is closed already.
    }
    await gone(this.exitGraceMs);
    for (const [signal, ms] of [['SIGTERM', this.killGraceMs], ['SIGKILL', 500]]) {
      if (this._exited || !proc.kill) {
        return;
      }
      try {
        proc.kill(signal);
      } catch {
        // Gone meanwhile.
      }
      await gone(ms);
    }
  }
}

/**
 * Registry and session coordinator for ProviderAdapter instances in agents-api.
 *
 * Manages:
 *  - adapter factories per mode (`tmux`, `acp`, `stream-json`)
 *  - per-conversation persisted adapter mode (`${sessionsDir}/${id}.adapter`)
 *  - active adapter instances per conversation id
 *  - multi-tab subscriber fan-out for canonical state snapshots and live events
 *  - clean Adapter <-> Tmux hand-off
 */
export class ProviderAdapterManager {
  /**
   * @param {object} [opts]
   * @param {string} [opts.sessionsDir] Directory where `<id>.adapter` flags are stored
   */
  constructor(opts = {}) {
    this.sessionsDir = opts.sessionsDir || '';
    this.factories = new Map();
    // The closes under way, which a start waits for: two CLIs would have one session open.
    this._closing = new Map();
    this.sessions = new Map();
    this.restoring = new Set();
    this.subscribers = new Map();
    this._starting = new Map();
    // The messages submitted by name (submitTurn), each with what became of it.
    this._submitted = new Map();
  }

  isRestoring(id) {
    return this.restoring.has(id);
  }

  markRestoring(id) {
    if (id) {
      this.restoring.add(id);
    }
  }

  clearRestoring(id) {
    if (id) {
      this.restoring.delete(id);
    }
  }

  readActiveRegistry() {
    return readStructuredActiveRegistry(this.sessionsDir);
  }

  registerActiveSession(id, entry = {}) {
    if (!this.sessionsDir || !id || !isStructuredAdapter(entry.adapter)) {
      return;
    }
    try {
      const reg = readStructuredActiveRegistry(this.sessionsDir);
      const prev = reg.sessions[id] || {};

      reg.sessions[id] = {
        id,
        adapter:   normalizeAdapterMode(entry.adapter),
        cli:       String(entry.cli || prev.cli || (entry.adapter === 'acp' ? 'agy' : 'claude')),
        cwd:       String(entry.cwd || prev.cwd || ''),
        home:      String(entry.home || prev.home || ''),
        sessionId: String(entry.sessionId || prev.sessionId || ''),
        updatedAt: Date.now(),
      };
      writeStructuredActiveRegistry(this.sessionsDir, reg);
    } catch {
      // Best-effort registry persistence.
    }
  }

  updateActiveSessionId(id, sessionId) {
    const clean = typeof sessionId === 'string' ? sessionId.trim() : '';

    if (!this.sessionsDir || !id || !clean) {
      return;
    }
    writeSessionId(this.sessionsDir, id, clean);
    try {
      const reg = readStructuredActiveRegistry(this.sessionsDir);

      if (reg.sessions[id] && reg.sessions[id].sessionId !== clean) {
        reg.sessions[id] = {
          ...reg.sessions[id],
          sessionId: clean,
          updatedAt: Date.now(),
        };
        writeStructuredActiveRegistry(this.sessionsDir, reg);
      }
    } catch {
      // Best-effort registry update.
    }
  }

  unregisterActiveSession(id) {
    if (!this.sessionsDir || !id) {
      return;
    }
    try {
      const reg = readStructuredActiveRegistry(this.sessionsDir);

      if (Object.prototype.hasOwnProperty.call(reg.sessions, id)) {
        delete reg.sessions[id];
        writeStructuredActiveRegistry(this.sessionsDir, reg);
      }
    } catch {
      // Best-effort registry cleanup.
    }
  }

  /**
   * Register a factory function `(opts) => ProviderAdapter` for an adapter mode.
   *
   * @param {string} mode
   * @param {(opts: object) => ProviderAdapter} factory
   */
  register(mode, factory) {
    const normalized = normalizeAdapterMode(mode);

    if (typeof factory !== 'function') {
      throw new Error(`Factory for adapter "${ normalized }" must be a function`);
    }
    this.factories.set(normalized, factory);

    return this;
  }

  hasFactory(mode) {
    return this.factories.has(normalizeAdapterMode(mode));
  }

  registeredModes() {
    return Array.from(this.factories.keys());
  }

  /**
   * Read the persisted adapter mode for a conversation (defaults to `'tmux'`).
   *
   * @param {string} id
   * @returns {'tmux' | 'acp' | 'stream-json'}
   */
  getMode(id) {
    if (!this.sessionsDir) {
      return DEFAULT_ADAPTER_MODE;
    }

    return readAdapterMode(this.sessionsDir, id);
  }

  /**
   * Persist the adapter mode for a conversation.
   *
   * @param {string} id
   * @param {string} mode
   * @returns {'tmux' | 'acp' | 'stream-json'}
   */
  setMode(id, mode) {
    const normalized = normalizeAdapterMode(mode);

    if (normalized === 'tmux') {
      this.unregisterActiveSession(id);
    }
    if (!this.sessionsDir) {
      return normalized;
    }

    return writeAdapterMode(this.sessionsDir, id, mode);
  }

  get(id) {
    return this.sessions.get(id) || null;
  }

  /** The attach in flight for `id`, or null: its adapter is in `sessions` before its CLI is ready. */
  starting(id) {
    return this._starting.get(id) || null;
  }

  /** Whether it has an agent, or one on its way (a start, a restore), which a rest or an end has to close. */
  has(id) {
    return this.sessions.has(id) || this.restoring.has(id) || this._starting.has(id);
  }

  list() {
    return Array.from(this.sessions.entries()).map(([id, adapter]) => ({
      id,
      adapter: adapter.adapter,
      phase:   adapter.state.phase,
      seq:     adapter.state.seq,
    }));
  }

  /**
   * Subscribe a listener `({ kind: 'event' | 'state', ... }) => void` to a conversation's
   * canonical stream. Returns an unsubscribe function.
   *
   * @param {string} id
   * @param {(msg: object) => void} listener
   * @returns {() => void}
   */
  subscribe(id, listener) {
    let set = this.subscribers.get(id);

    if (!set) {
      set = new Set();
      this.subscribers.set(id, set);
    }
    set.add(listener);

    return () => {
      const current = this.subscribers.get(id);

      if (!current) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.subscribers.delete(id);
      }
    };
  }

  _fanOut(id, msg) {
    const set = this.subscribers.get(id);

    if (!set) {
      return;
    }
    for (const fn of set) {
      try {
        fn(msg);
      } catch {
        // One misbehaving socket listener must never disrupt other tabs or the adapter.
      }
    }
  }

  /**
   * What goes to one page of what `subscribe` hands it: a state without the turns that page has, as each turn carries
   * its calls and their outputs, megabytes in a long chat. `sent` is the page's, `{ turns: [], moved: false }`, kept by
   * its socket; emptied `turns` send them all. A page that `joins` them is sent those from the first that changed, and
   * `turnsKept`, how many come before. Any other keeps its turns when a state has none, so it is sent none while none
   * changed and no event `moved` its own.
   */
  unsentTurns(msg, sent) {
    if (msg.kind === 'adapter_event') {
      sent.moved ||= /^(turn|tool)_/.test(msg.event?.type);
    }
    const { turns, ...rest } = (msg.kind === 'adapter_state' && msg.state) || {};

    if (!turns) {
      return msg;
    }
    const now = turns.map((turn) => crypto.createHash('sha1').update(JSON.stringify(turn)).digest('base64'));
    const changed = now.findIndex((hash, i) => hash !== sent.turns[i]);
    const kept = changed < 0 ? now.length : changed;
    const same = kept === sent.turns.length && kept === now.length && kept > 0 && !sent.moved;

    Object.assign(sent, { turns: now, moved: false });
    if (sent.joins && kept) {
      return { ...msg, state: { ...rest, turnsKept: kept, turns: turns.slice(kept) } };
    }

    return same ? { ...msg, state: rest } : msg;
  }

  /**
   * Return the current canonical state snapshot for an active conversation, or null.
   *
   * @param {string} id
   */
  getSnapshot(id) {
    const adapter = this.sessions.get(id);

    return adapter ? adapter.snapshot() : null;
  }

  /**
   * Attach to (or create and start) a ProviderAdapter for conversation `id`.
   * Coalesces concurrent attach calls for the same conversation id.
   * `opts.prepare` is what only a start needs (A5: the credential and the guide, written first): it is asked for when
   * this starts or restarts the agent, never when the one running in that mode is handed back as it is.
   *
   * @param {string} id
   * @param {object} [given] `adapter` says the mode; `prepare()`, when given, answers the rest for a start
   * @returns {Promise<ProviderAdapter>}
   */
  async attach(id, given = {}) {
    if (this._starting.has(id)) {
      return this._starting.get(id);
    }
    const { prepare, ...told } = given;
    const desiredMode = told.adapter ? normalizeAdapterMode(told.adapter) : this.getMode(id);
    const existing = this.sessions.get(id);
    const startOpts = async() => ({ ...told, ...(prepare ? await prepare() : {}) });

    if (existing && !existing.closed && existing.adapter === desiredMode) {
      // One sending a message again on a start of its own (claude's _retryTurn) is not started beside it.
      return (existing.paused || existing._exited) && !existing._starting ? this._started(id, (async() => {
        const opts = await startOpts();

        await existing.startSession({
          ...(existing.opts || {}),
          ...opts,
          sessionId: opts.sessionId || existing.state?.sessionId || '',
        });
        existing.paused = false;

        return existing;
      })()) : existing;
    }

    const startPromise = (async() => {
      // A close since this start was asked for has taken it off `_starting`.
      const wanted = () => {
        if (this._starting.get(id) !== startPromise) {
          throw closedError(desiredMode);
        }
      };
      const opts = await startOpts();

      await this._closing.get(id)?.catch(() => {});
      wanted();
      if (existing && !existing.closed) {
        await existing.close();
        this.sessions.delete(id);
      }
      const factory = this.factories.get(desiredMode);

      if (!factory) {
        throw new Error(`No adapter factory registered for mode "${ desiredMode }"`);
      }
      const adapter = factory({ ...opts, id, adapter: desiredMode });
      let lastPersistedSessionId = '';

      adapter.on('event', (event) => {
        this._fanOut(id, { kind: 'adapter_event', id, event });
      });
      adapter.on('state', (state) => {
        if (isStructuredAdapter(desiredMode) && state?.sessionId && state.sessionId !== lastPersistedSessionId) {
          lastPersistedSessionId = state.sessionId;
          this.updateActiveSessionId(id, state.sessionId);
        }
        this._fanOut(id, { kind: 'adapter_state', id, state });
      });

      this.sessions.set(id, adapter);
      if (isStructuredAdapter(desiredMode) && this.sessionsDir) {
        try {
          // Before the start, which writes the session's id on its way: an id with no flag is a terminal's (state-api.mjs
          // startAdapterOf), which a tab opened meanwhile was given, and the chat itself when agents-api ended there.
          writeAdapterMode(this.sessionsDir, id, desiredMode);
        } catch {
          // Best-effort adapter flag persistence.
        }
      }
      try {
        await adapter.startSession(opts);
        wanted();
      } catch (err) {
        this.sessions.get(id) === adapter && this.sessions.delete(id);
        this.restoring.delete(id);
        throw err;
      }

      this.restoring.delete(id);
      if (isStructuredAdapter(desiredMode) && this.sessionsDir) {
        // Running again: no longer resting, as shell.sh takes the mark off a pane it starts.
        try {
          fs.rmSync(path.join(this.sessionsDir, `${ id }.resting`), { force: true });
        } catch {
          // The listing goes on saying resting; the next attach tries again.
        }
        const resolvedSessionId = adapter.state.sessionId || opts.sessionId || '';
        const cli = opts.cli || (desiredMode === 'acp' ? 'agy' : 'claude');

        if (resolvedSessionId) {
          lastPersistedSessionId = resolvedSessionId;
          writeSessionId(this.sessionsDir, id, resolvedSessionId);
        }
        // agy fires no hooks, so its state file is written here, as agy-session.sh writes a pane's.
        if (cli === 'agy') {
          try {
            writeStartedState(this.sessionsDir, id, {
              cli, sessionId: resolvedSessionId, cwd: opts.cwd || '', pid: adapter.proc?.pid,
            });
          } catch {
            // Best-effort, as the flag above: the listing has no row for it until the next start writes one.
          }
        }
        this.registerActiveSession(id, {
          id,
          adapter:   desiredMode,
          cli,
          cwd:       opts.cwd || '',
          home:      opts.home || '',
          sessionId: resolvedSessionId,
        });
      }

      return adapter;
    })();

    return this._started(id, startPromise);
  }

  /**
   * A start in flight, as `starting(id)`, a restart too: what comes meanwhile waits on it (attach, _live), as agy's open
   * of a session can take a minute, and a turn sent before agy has its session goes to none (10046).
   */
  async _started(id, start) {
    this._starting.set(id, start);
    try {
      return await start;
    } finally {
      this._starting.get(id) === start && this._starting.delete(id);
    }
  }

  /** A conversation's adapter, its CLI started again if it had exited on its own; throws when there is none. */
  async _live(id) {
    // A start in flight first: its failure is this turn's, never sent (10046).
    await this._starting.get(id);
    const adapter = this.sessions.get(id);

    if (!adapter) {
      throw new Error(`No active adapter session for conversation "${ id }"`);
    }
    if (adapter._exited && !adapter._starting && !adapter.closed && !adapter.paused) {
      const sessionId = adapter.state?.sessionId || '';

      // Its own session again, or a stop with the reason: never a new one in its place (L15).
      await this._started(id, adapter.startSession({
        ...(adapter.opts || {}),
        sessionId,
        ...(sessionId ? { createIfMissing: false } : {}),
      }).then(() => adapter));
    }

    return adapter;
  }

  /** A turn sent, settling when it ends: minutes, for a turn that works. See submitTurn for one that waits less. */
  async sendTurn(id, text, attachments = []) {
    const adapter = await this._live(id);

    this._titled(adapter, id, text);

    return adapter.sendTurn(text, attachments);
  }

  /**
   * A structured chat's first message, as its title (`<id>/.prompt-title`, read after a rename and the CLI's own):
   * claude names none in stream-json, and agy's names on a machine are there. Whitespace names nothing; the first that
   * names it stays. Only a first message: one with a message before it is named by what it has, since what it has read
   * back is its transcript's last 200 turns, which need not reach its first. `titled` is told once it is written.
   */
  _titled(adapter, id, text) {
    const words = String(text || '').replace(/\s+/g, ' ').trim();

    words && this.sessionsDir && !adapter.state.turns.some((t) => t.role === 'user') && fs.writeFile(`${ this.sessionsDir }/${ id }/.prompt-title`, words.length > 60 ? `${ words.slice(0, 60).replace(/ \S*$/, '') }…` : words, { flag: 'wx' }, () => this.titled?.());
  }

  /**
   * A turn handed to the conversation's CLI: resolves once the CLI has it (`{ accepted: true, turnId }`), or has it
   * queued behind the turn it is running (`{ queued: true, queueId, position }`), and rejects when the CLI never got
   * it. What `/conversations/type` answers SENT on, and what the chat socket acks `send_turn` with.
   *
   * Not the turn's end, minutes away, and not a fixed wait, which answered SENT for a turn whose write failed a
   * moment later (L3). A failure after the CLI has the turn is the turn's own: the adapter puts it on its state and
   * sends it as an ERROR event, where the chat shows it.
   *
   * `messageId`: the page's name for the message, the same when it sends it again because the ack never came. One
   * submitted before is not sent again: it answers what the first did, with `already`, unless the CLI never got it.
   */
  async submitTurn(id, text, attachments = [], messageId = '') {
    if (!messageId) {
      return this._submit(id, text, attachments);
    }
    const name = `${ id } ${ messageId }`;
    const before = this._submitted.get(name);

    if (before) {
      return { ...(await before), already: true };
    }
    const now = this._submit(id, text, attachments, messageId);

    this._submitted.set(name, now);
    now.catch(() => this._submitted.delete(name));
    if (this._submitted.size > SUBMITTED_KEPT) {
      this._submitted.delete(this._submitted.keys().next().value);
    }

    return now;
  }

  async _submit(id, text, attachments, messageId = '') {
    const adapter = await this._live(id);

    // Taken by the agents-api before this one, which left its queue.
    if (messageId && adapter.tookBefore?.includes(messageId)) {
      return { queued: true, already: true };
    }
    this._titled(adapter, id, text);

    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn, value) => {
        if (!settled) {
          settled = true;
          fn(value);
        }
      };

      Promise.resolve()
        .then(() => adapter.sendTurn(text, attachments, { messageId, handed: (info) => settle(resolve, submittedTurn(info)) }))
        // A follow-up queued behind the running turn answers with its place at once; an adapter that says nothing on
        // the way (the terminal's) has handed the turn by the time it answers.
        .then((res) => settle(resolve, submittedTurn(res)), (err) => settle(reject, err));
    });
  }

  async interrupt(id) {
    const adapter = this.sessions.get(id);

    if (!adapter) {
      return { interrupted: false };
    }

    return adapter.interruptTurn();
  }

  async respondToRequest(id, requestId, decision) {
    const adapter = this.sessions.get(id);

    if (!adapter) {
      throw new Error(`No active adapter session for conversation "${ id }"`);
    }

    return adapter.respondToRequest(requestId, decision);
  }

  async respondToUserInput(id, requestId, answers) {
    const adapter = this.sessions.get(id);

    if (!adapter) {
      throw new Error(`No active adapter session for conversation "${ id }"`);
    }

    return adapter.respondToUserInput(requestId, answers);
  }

  /**
   * Hand off a conversation from a structured adapter to tmux (e.g. when opening the Terminal tab).
   * Pauses/terminates the adapter and waits for lock release before returning.
   *
   * @param {string} id
   * @returns {Promise<{ handedOff: boolean, previousMode: string | null }>}
   */
  async handoffToTmux(id) {
    const pending = this._starting.get(id);

    if (pending) {
      try {
        await pending;
      } catch {
        // Ignore startup failure during handoff.
      }
    }
    const adapter = this.sessions.get(id);

    this.restoring.delete(id);
    this.unregisterActiveSession(id);

    if (!adapter || !isStructuredAdapter(adapter.adapter)) {
      return { handedOff: false, previousMode: adapter ? adapter.adapter : null };
    }
    const previousMode = adapter.adapter;

    await adapter.pause();
    this.sessions.delete(id);
    this._fanOut(id, {
      kind:  'adapter_event',
      id,
      event: {
        seq:     adapter.state.seq + 1,
        type:    ADAPTER_EVENT_TYPES.HANDOFF,
        ts:      Date.now(),
        id,
        adapter: previousMode,
        from:    previousMode,
        to:      'tmux',
      },
    });

    return { handedOff: true, previousMode };
  }

  /**
   * Hand off a conversation from tmux back to a structured adapter.
   *
   * @param {string} id
   * @param {object} [opts]
   * @param {() => Promise<void>} [opts.stopTmux] Optional hook to rest/stop the tmux CLI cleanly first
   * @param {string} [opts.adapter] Target structured adapter mode (defaults to saved flag or 'acp')
   */
  async handoffToAdapter(id, opts = {}) {
    if (typeof opts.stopTmux === 'function') {
      await opts.stopTmux();
    }
    const saved = this.getMode(id);
    const targetMode = opts.adapter
      ? normalizeAdapterMode(opts.adapter)
      : (isStructuredAdapter(saved) ? saved : 'acp');

    const adapter = await this.attach(id, { ...opts, adapter: targetMode });

    adapter.emitEvent(ADAPTER_EVENT_TYPES.HANDOFF, { from: 'tmux', to: targetMode });

    return adapter;
  }

  async close(id, opts = {}) {
    const adapter = this.sessions.get(id);

    this._starting.delete(id);
    this.restoring.delete(id);
    if (!opts.preserveRegistry) {
      this.unregisterActiveSession(id);
    }
    if (!adapter) {
      return;
    }
    this.sessions.delete(id);
    // `opts.reason` (`idle`, `rest`) closes it as a rest (CC-1).
    const closing = adapter.close(opts.reason).finally(() => this._closing.get(id) === closing && this._closing.delete(id));

    this._closing.set(id, closing);
    await closing;
  }

  async closeAll(opts = {}) {
    const ids = Array.from(this.sessions.keys());

    await Promise.allSettled(ids.map((id) => this.close(id, opts)));
  }
}
