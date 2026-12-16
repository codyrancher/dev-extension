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

/**
 * Deep-clone a canonical state object so subscribers cannot mutate server-owned state.
 *
 * @param {object} state
 */
export function cloneCanonicalState(state) {
  return JSON.parse(JSON.stringify(state));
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
    this.state = createCanonicalState({
      id:        this.id,
      adapter:   this.adapter,
      sessionId: opts.sessionId || '',
      model:     opts.model || '',
      effort:    opts.effort || '',
      mode:      opts.mode || '',
    });
  }

  /**
   * Emit a canonical domain event, increment `state.seq`, append to `state.events`,
   * and broadcast to listeners on `'event'` (and `'state'` for snapshots).
   *
   * @param {string} type
   * @param {object} [payload]
   */
  emitEvent(type, payload = {}) {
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
    for (const key of ['turnId', 'error', 'model', 'effort', 'mode', 'usage', 'sessionId']) {
      if (patch[key] !== undefined) {
        this.state[key] = patch[key];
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

  async startSession() {
    throw new Error(`${ this.constructor.name }.startSession() is not implemented`);
  }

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

  async close() {
    this.closed = true;
    this.updateState({ phase: 'gone', activeRequests: [], turnId: null });
    this.emitEvent(ADAPTER_EVENT_TYPES.SESSION_CLOSED, { reason: 'closed' });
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
   *
   * @param {string} id
   * @param {object} [opts]
   * @returns {Promise<ProviderAdapter>}
   */
  async attach(id, opts = {}) {
    if (this._starting.has(id)) {
      return this._starting.get(id);
    }
    const desiredMode = opts.adapter ? normalizeAdapterMode(opts.adapter) : this.getMode(id);
    const existing = this.sessions.get(id);

    if (existing && !existing.closed && existing.adapter === desiredMode) {
      if (existing.paused || existing._exited) {
        await existing.startSession({
          ...(existing.opts || {}),
          ...opts,
          sessionId: opts.sessionId || existing.state?.sessionId || '',
        });
        existing.paused = false;
      }

      return existing;
    }

    const startPromise = (async() => {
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
        const resolvedSessionId = adapter.state.sessionId || opts.sessionId || '';

        if (resolvedSessionId) {
          lastPersistedSessionId = resolvedSessionId;
          writeSessionId(this.sessionsDir, id, resolvedSessionId);
        }
        this.registerActiveSession(id, {
          id,
          adapter:   desiredMode,
          cli:       opts.cli || (desiredMode === 'acp' ? 'agy' : 'claude'),
          cwd:       opts.cwd || '',
          home:      opts.home || '',
          sessionId: resolvedSessionId,
        });
      }

      return adapter;
    })();

    this._starting.set(id, startPromise);
    try {
      return await startPromise;
    } finally {
      this._starting.delete(id);
    }
  }

  async sendTurn(id, text, attachments = []) {
    const adapter = this.sessions.get(id);

    if (!adapter) {
      throw new Error(`No active adapter session for conversation "${ id }"`);
    }
    if (adapter._exited && !adapter.closed && !adapter.paused) {
      await adapter.startSession({
        ...(adapter.opts || {}),
        sessionId: adapter.state?.sessionId || '',
      });
    }

    return adapter.sendTurn(text, attachments);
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
    await adapter.close();
  }

  async closeAll(opts = {}) {
    const ids = Array.from(this.sessions.keys());

    await Promise.allSettled(ids.map((id) => this.close(id, opts)));
  }
}
