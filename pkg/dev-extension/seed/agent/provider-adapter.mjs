/**
 * Canonical ProviderAdapter contract, state projection, per-conversation adapter flag storage,
 * and ProviderAdapterManager registry for server-owned chat sessions in agents-api.
 *
 * Node builtins only: runs directly from the agent pod's /seed ConfigMap mount.
 */

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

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
const MAX_EVENTS_LOG = 200;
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

function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${ file }.${ process.pid }.${ crypto.randomBytes(4).toString('hex') }.tmp`;

  fs.writeFileSync(tmp, content, 'utf8');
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
    events:          Array.isArray(init.events) ? [...init.events] : [],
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
   * @param {number} [opts.maxEvents] Maximum canonical events retained in state.events
   */
  constructor(opts = {}) {
    super();
    this.id = String(opts.id || '');
    this.adapter = normalizeAdapterMode(opts.adapter);
    this.maxEvents = Number.isInteger(opts.maxEvents) && opts.maxEvents > 0 ? opts.maxEvents : MAX_EVENTS_LOG;
    this.started = false;
    this.paused = false;
    this.closed = false;
    // When its state last changed: one of the activity times the idle pass (structured-idle.mjs) reads.
    this.updatedAt = Date.now();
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
   * Emit a canonical domain event, increment `state.seq`, append to `state.events`,
   * and broadcast to listeners on `'event'` (and `'state'` for snapshots).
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

    this.state.events.push(event);
    if (this.state.events.length > this.maxEvents) {
      this.state.events.splice(0, this.state.events.length - this.maxEvents);
    }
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
      } else {
        delete this.state.errorCode;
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
   */
  enqueueFollowUp(text, attachments = []) {
    const item = {
      id:          crypto.randomBytes(6).toString('hex'),
      text:        String(text || ''),
      attachments: Array.isArray(attachments) ? attachments.map((a) => ({ ...a })) : [],
      queuedAt:    Date.now(),
    };

    this.state.queuedFollowUps.push(item);
    this.emitEvent(ADAPTER_EVENT_TYPES.QUEUE_UPDATED, {
      queuedFollowUps: this.state.queuedFollowUps.map((q) => ({ ...q })),
    });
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
      if (this.paused || this.closed || this._exited || this.turnRunning() || this.state.queuedFollowUps.length === 0 || this.state.queuedFollowUps.some((q) => q.given)) {
        return;
      }
      const next = this.dequeueFollowUp();

      // A turn that fails is said on the state and as an ERROR event.
      this.sendTurn(next.text, next.attachments).catch(() => {});
    });
  }

  /**
   * Pop the next queued follow-up if any.
   */
  dequeueFollowUp() {
    if (this.state.queuedFollowUps.length === 0) {
      return null;
    }
    const next = this.state.queuedFollowUps.shift();

    this.emitEvent(ADAPTER_EVENT_TYPES.QUEUE_UPDATED, {
      queuedFollowUps: this.state.queuedFollowUps.map((q) => ({ ...q })),
    });
    this.emit('state', this.snapshot());

    return next;
  }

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
    this.sessions = new Map();
    this.restoring = new Set();
    this.subscribers = new Map();
    this._starting = new Map();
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

  has(id) {
    return this.sessions.has(id);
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
      return existing.paused || existing._exited ? this._started(id, (async() => {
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
      const opts = await startOpts();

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
      try {
        await adapter.startSession(opts);
      } catch (err) {
        this.sessions.delete(id);
        this.restoring.delete(id);
        throw err;
      }

      this.restoring.delete(id);
      if (isStructuredAdapter(desiredMode) && this.sessionsDir) {
        try {
          writeAdapterMode(this.sessionsDir, id, desiredMode);
        } catch {
          // Best-effort adapter flag persistence.
        }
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
      this._starting.delete(id);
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
    if (adapter._exited && !adapter.closed && !adapter.paused) {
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
   */
  async submitTurn(id, text, attachments = []) {
    const adapter = await this._live(id);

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
        .then(() => adapter.sendTurn(text, attachments, { handed: (info) => settle(resolve, submittedTurn(info)) }))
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

    this.restoring.delete(id);
    if (!opts.preserveRegistry) {
      this.unregisterActiveSession(id);
    }
    if (!adapter) {
      return;
    }
    this.sessions.delete(id);
    // `opts.reason` (`idle`, `rest`) closes it as a rest (CC-1).
    await adapter.close(opts.reason);
  }

  async closeAll(opts = {}) {
    const ids = Array.from(this.sessions.keys());

    await Promise.allSettled(ids.map((id) => this.close(id, opts)));
  }
}
