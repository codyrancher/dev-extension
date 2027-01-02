/**
 * AgyAcpAdapter: drives `agy acp --stdio` over JSON-RPC 2.0 NDJSON stdio.
 *
 * Implements the canonical ProviderAdapter contract:
 *  - initialize (protocolVersion: 1)
 *  - session/resume / session/load / session/new
 *  - session/prompt (text + image/resource blocks) with streaming session/update deltas
 *  - session/cancel (interrupt)
 *  - structured incoming permission & ask_question RPCs tracked by requestId (zero keystrokes)
 *  - server-owned queuedFollowUps auto-flushed on turn completion
 *  - clean pause() / close() with session/close, child exit wait, and presence/<id>.lock release wait
 *
 * Node builtins only: runs directly from the agent pod's /seed ConfigMap mount.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ADAPTER_EVENT_TYPES, CliAdapter, FORM, endTurn, newTurn, newTurns, truncateToolOutput,
} from './provider-adapter.mjs';
import { AGY_CONTEXT, agyTitle, answeredText, hydrateAgyTurns } from './adapter-history.mjs';

export const ACP_PROTOCOL_VERSION = 1;
/** What a discussion's context is sent as (sendTurn): agy reads an embedded resource as part of the message (AGY_CONTEXT). */
export const CONTEXT_URI = 'workbench://context';

/**
 * The context staged for a conversation's next message (agent.ts, stageSessionContext), or ''. Moved to
 * `<id>.context.sent.md` before it is read, as chat-hook.mjs moves it for a terminal: whichever moves it first sends it,
 * so it goes once. `back()` returns it for a message agy never got.
 */
function takeContext(dir, id) {
  const staged = dir && id ? path.join(dir, `${ id }.context.md`) : '';
  const sent = staged.replace(/md$/, 'sent.md');

  try {
    fs.renameSync(staged, sent);

    return { text: fs.readFileSync(sent, 'utf8').trim(), back: () => !fs.existsSync(staged) && fs.renameSync(sent, staged) };
  } catch {
    return { text: '' };
  }
}
/**
 * Why a conversation's agy stopped when it could not reopen the session the conversation is: the state's
 * `closedReason`, and the error's `code`, which agents-api passes on as `code` wherever the failure is answered.
 */
export const RESUME_FAILED = 'resume-failed';
/** A start agy did not answer (it exited, or an RPC of the start failed): agents-api acks a warm with it (ST-9). */
export const START_FAILED = 'start-failed';
/** An agy that is not signed in, as claude's turns say it: the failure's `code` and the state's `errorCode`. */
export const SIGNED_OUT = 'signed-out';

/** Whether agy refused an RPC because nobody is signed in: ACP's `auth_required`, -32000, whose words are agy's own. */
export function agySignedOut(err) {
  return /authentication required|not (?:signed|logged) in|invalid_grant/i.test(String(err?.message || ''));
}

/**
 * Whether a turn is agy's own warning that its sign-in stopped working while it ran, and nothing else: it ends such a
 * turn as any other, with "⚠ …" for its answer. Never an answer that talks about one.
 */
export function agyTurnSignedOut(text) {
  return /^\s*⚠/.test(String(text || '')) && String(text).length < 1000 && agySignedOut({ message: text });
}
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
/**
 * How long opening a session (resume, load or new, however many it takes) may take in all. agy answers it once its
 * backend has answered (loadCodeAssist first: 58 s on a machine of 10046, where the 30 s of an RPC lost the person's
 * Continue twice), not as it answers initialize, at once. About twice that, so a slow backend opens and a dead one
 * fails, as before, with the reopen's words.
 */
const OPEN_TIMEOUT_MS = 120_000;
const DEFAULT_CLOSE_RPC_TIMEOUT_MS = 2_000;
/** How long agy has to answer a Stop: it ends what its turn runs first. */
const STOP_GRACE_MS = 15_000;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_POLL_MS = 50;

/** What agy asks the person with, by what each is: `kind` in the chat. */
const ASKS = {
  'session/request_permission': 'permission',
  request_permission:           'permission',
  'session/ask_question':       'question',
  ask_question:                 'question',
  'session/request_user_input': 'question',
  request_user_input:           'question',
  'client/ask_question':        'question',
};
/** What the page can do for agy, said at its start. Not told of forms, agy writes its question into the chat and ends the turn. */
const CAPABILITIES = { elicitation: { form: {} } };
/** The answer to a request nobody will answer; `action` is a form's: `decline` is the person's, `cancel` a Stop's. */
const refusal = (req, action) => (req.method === FORM ? { action } : { outcome: { outcome: 'cancelled' } });

/**
 * Compute the expected agy presence lock file path for a conversation/session id.
 * Matches `seed/agy-session.sh` (`<home>/.gemini/antigravity-cli/presence/<id>.lock`).
 *
 * @param {string} sessionId
 * @param {object} [opts]
 * @returns {string}
 */
export function agyPresenceLockPath(sessionId, opts = {}) {
  if (opts.lockPath) {
    return opts.lockPath;
  }
  if (!sessionId) {
    return '';
  }
  const home = opts.home || process.env.HOME || os.homedir();
  const geminiDir = opts.geminiDir || '.gemini';
  const appDataDir = opts.appDataDir || 'antigravity-cli';

  return path.join(home, geminiDir, appDataDir, 'presence', `${ sessionId }.lock`);
}

/**
 * Check whether any live Linux process currently holds an open fd to `lockPath`.
 * Falls back to checking file existence on non-Linux or if `/proc` is inaccessible.
 *
 * @param {string} lockPath
 * @returns {boolean}
 */
export function isPresenceLockHeld(lockPath) {
  if (!lockPath) {
    return false;
  }
  if (!fs.existsSync(lockPath)) {
    return false;
  }
  if (process.platform !== 'linux') {
    return true;
  }
  try {
    const resolved = fs.realpathSync(lockPath);
    const procs = fs.readdirSync('/proc');

    for (const pid of procs) {
      if (!/^\d+$/.test(pid)) {
        continue;
      }
      let fds;

      try {
        fds = fs.readdirSync(`/proc/${ pid }/fd`);
      } catch {
        continue;
      }
      for (const fd of fds) {
        try {
          const target = fs.readlinkSync(`/proc/${ pid }/fd/${ fd }`);

          if (target === lockPath || target === resolved) {
            return true;
          }
        } catch {
          // fd closed between readdir and readlink
        }
      }
    }

    return false;
  } catch {
    return fs.existsSync(lockPath);
  }
}

/**
 * Poll until `presence/<id>.lock` is released or `timeoutMs` elapses.
 *
 * @param {string} lockPath
 * @param {object} [opts]
 * @returns {Promise<{ released: boolean, elapsedMs: number }>}
 */
export async function waitForPresenceLockRelease(lockPath, opts = {}) {
  const start = Date.now();

  if (!lockPath) {
    return { released: true, elapsedMs: 0 };
  }
  const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : DEFAULT_LOCK_TIMEOUT_MS;
  const pollMs = Number.isFinite(opts.pollMs) && opts.pollMs > 0 ? opts.pollMs : DEFAULT_LOCK_POLL_MS;
  const check = typeof opts.isLockHeld === 'function' ? opts.isLockHeld : isPresenceLockHeld;

  while (true) {
    const held = await check(lockPath);

    if (!held) {
      return { released: true, elapsedMs: Date.now() - start };
    }
    if (Date.now() - start >= timeoutMs) {
      return { released: false, elapsedMs: Date.now() - start };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

/**
 * Build ACP `session/prompt` content blocks from text and optional attachments.
 *
 * @param {string} text
 * @param {Array<object>} [attachments]
 * @returns {Array<object>}
 */
export function buildAcpPromptBlocks(text, attachments = []) {
  const blocks = [];
  const str = typeof text === 'string' ? text : '';

  if (str.length > 0) {
    blocks.push({ type: 'text', text: str });
  }
  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att || typeof att !== 'object') {
        continue;
      }
      if (att.type === 'resource' || att.uri) {
        blocks.push({
          type:     'resource',
          resource: att.resource || {
            uri:      att.uri,
            mimeType: att.mimeType || 'text/plain',
            text:     att.text || '',
          },
        });
      } else if (att.data) {
        blocks.push({
          type:     'image',
          data:     String(att.data),
          mimeType: att.mimeType || 'image/png',
        });
      }
    }
  }

  return blocks;
}

/**
 * Extract displayable text from an ACP content block or array of blocks.
 *
 * @param {unknown} content
 * @returns {string}
 */
function extractChunkText(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content.map(extractChunkText).join('');
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') {
      return content.text;
    }
    if (content.content !== undefined) {
      return extractChunkText(content.content);
    }
  }

  return '';
}

/**
 * Fold an Antigravity effort level into a model id when the model id carries an effort suffix
 * (matching `seed/agy-session.sh`: `--model=<id>` and `--effort=<lvl>` cancel each other on `agy`).
 *
 * @param {string} model
 * @param {string} effort
 * @returns {string}
 */
export function resolveAgyModel(model, effort) {
  const m = typeof model === 'string' ? model.trim() : '';
  const e = typeof effort === 'string' ? effort.trim() : '';

  if (m && e && /-(low|medium|high|xhigh|max)$/.test(m)) {
    return m.replace(/-(low|medium|high|xhigh|max)$/, `-${ e }`);
  }

  return m;
}

/** Whether a `session/prompt` error indicates Gemini's 24 MB inline media / request payload limit was exceeded. */
export function isInlineMediaLimitError(err) {
  const msg = `${ err?.message || '' } ${ typeof err?.data === 'string' ? err.data : JSON.stringify(err?.data || '') }`;

  return /modelapicpa\.ModelAwareError/i.test(msg) ||
    /25165824|inline\s*media|media.*limit|request\s*size.*exceed|payload\s*too\s*large/i.test(msg);
}

/** Build a compact text-only handoff summary from recent turns so a rolled-over session keeps context without binary media. */
export function buildRolloverContext(turns, maxTurns = 12, maxChars = 12_000) {
  const relevant = (Array.isArray(turns) ? turns : [])
    .filter((t) => (t?.role === 'user' || t?.role === 'assistant') && typeof t?.text === 'string' && t.text.trim())
    .slice(-maxTurns);

  if (!relevant.length) {
    return '';
  }
  const lines = [
    '[Conversation history rolled over to a fresh session after hitting the 24 MB inline media limit. Recent text turns:]',
  ];
  let used = lines[0].length;

  for (const t of relevant) {
    const label = t.role === 'user' ? 'User' : 'Assistant';
    const body = t.text.trim().slice(0, 1800);
    const entry = `${ label }: ${ body }`;

    if (used + entry.length + 2 > maxChars) {
      break;
    }
    lines.push(entry);
    used += entry.length + 2;
  }

  return lines.join('\n\n');
}

export class AgyAcpAdapter extends CliAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.id Workbench conversation id
   * @param {string} [opts.sessionId] Existing agy session id to resume/load
   * @param {string} [opts.bin] Path to `agy` binary (defaults to `process.env.AGY_BIN || 'agy'`)
   * @param {Array<string>} [opts.extraArgs] Extra CLI flags for `agy acp`
   * @param {boolean} [opts.dangerouslySkipPermissions]
   * @param {string} [opts.home] Home directory (for presence lock resolution)
   * @param {string} [opts.geminiDir] Gemini directory name (default `.gemini`)
   * @param {string} [opts.appDataDir] App data directory name (default `antigravity-cli`)
   * @param {string} [opts.lockPath] Explicit presence lock path (useful in tests)
   * @param {(lockPath: string) => boolean | Promise<boolean>} [opts.isLockHeld] Injectable lock check
   * @param {number} [opts.rpcTimeoutMs] Timeout for control RPCs (default 30000ms)
   * @param {number} [opts.lockTimeoutMs] Max wait for presence lock release (default 5000ms)
   * @param {number} [opts.lockPollMs] Poll interval for presence lock release (default 50ms)
   */
  constructor(opts = {}) {
    super(opts, { adapter: 'acp' });
    this.bin = opts.bin || process.env.AGY_BIN || 'agy';
    this.notWritable = 'ACP transport stdin is not writable';
    this.rpcTimeoutMs = Number.isFinite(opts.rpcTimeoutMs) ? opts.rpcTimeoutMs : DEFAULT_RPC_TIMEOUT_MS;
    this.lockTimeoutMs = Number.isFinite(opts.lockTimeoutMs) ? opts.lockTimeoutMs : DEFAULT_LOCK_TIMEOUT_MS;
    this.lockPollMs = Number.isFinite(opts.lockPollMs) ? opts.lockPollMs : DEFAULT_LOCK_POLL_MS;
    this.stopGraceMs = Number.isFinite(opts.stopGraceMs) ? opts.stopGraceMs : STOP_GRACE_MS;

    this.capabilities = null;
    this.agentInfo = null;
    this.authMethods = [];

    this._nextRpcId = 1;
    this._pendingRpc = new Map();
    this._activePrompt = null;
    this._currentTurn = null;
  }

  /** With what a prompt it is answering needs to be taken up by the next agents-api (startSession). */
  _kept() {
    return super._kept({ rpc: this._nextRpcId, prompt: this._activePrompt?.rpc, init: this._init });
  }

  _buildArgs(opts = {}) {
    const args = ['acp', '--stdio'];
    const merged = { ...this.opts, ...opts };

    if (merged.dangerouslySkipPermissions) {
      args.push('--dangerously-skip-permissions');
    }
    if (merged.sandbox) {
      args.push('--sandbox');
    }
    if (merged.agent) {
      args.push('--agent', String(merged.agent));
    }
    if (merged.appDataDir) {
      args.push('--app-data-dir', String(merged.appDataDir));
    }
    if (merged.geminiDir) {
      args.push('--gemini-dir', String(merged.geminiDir));
    }
    if (merged.logFile) {
      args.push('--log-file', String(merged.logFile));
    }
    if (Array.isArray(merged.addDirs)) {
      for (const dir of merged.addDirs) {
        if (dir) {
          args.push('--add-dir', String(dir));
        }
      }
    }
    if (Array.isArray(merged.extraArgs)) {
      args.push(...merged.extraArgs.map(String));
    }

    return args;
  }

  /**
   * Spawn `agy acp --stdio`, run `initialize`, and open or resume the ACP session.
   *
   * @param {object} [opts]
   */
  async startSession(opts = {}) {
    const opened = () => ({
      sessionId:    this.state.sessionId,
      capabilities: this.capabilities,
      agentInfo:    this.agentInfo,
    });

    if (this._up()) {
      return opened();
    }
    this.sessionsDir = opts.sessionsDir || this.sessionsDir;
    this._keptFollowUps();
    const cwd = opts.cwd || this.cwd;

    this._launch(this._buildArgs(opts), opts);
    // A prompt agy was answering when the last agents-api let go (C9): its turn takes the frames after the kept byte, and
    // its answer ends it. Ids go on from the last one's, so none of its answers is taken for one of this one's.
    const { rpc, prompt } = this.opts.kept || {};

    rpc && (this._nextRpcId = rpc);
    if (prompt && this.state.turnId && !this._activePrompt) {
      const assistantTurn = this.state.turns.findLast((t) => t.id === this.state.turnId) || this._ensureAssistantTurn();
      const active = {
        turnId: this.state.turnId, assistantTurn, handed: true, rpc: prompt,
      };

      this._currentTurn = assistantTurn;
      this._activePrompt = active;
      this._pendingRpc.set(prompt, {
        method: 'session/prompt', resolve: (r) => this._promptEnded(active, r), reject: (e) => this._promptFailed(active, e).catch(() => {}),
      });
    }
    // Until the start is over, an exit is its failure (the catch below), not a chat that went.
    this._starting = true;

    try {
      // That prompt's agy still running on the machine has its session open, and is asked nothing again: agy 1.6.1
      // cancels a prompt it is answering when asked to resume (a holder's frames on 0.3.10044: a second initialize and
      // session/resume answered, then the prompt `cancelled`). What it said at its initialize is kept with the prompt.
      // Waited for as an initialize's answer would be, so a machine out of reach fails the start as it did, in the same
      // words (the page's ER-4, chat-adapter.ts ADAPTER_OWN_WORDS), asking agy nothing.
      const live = this._activePrompt?.handed && await Promise.race([this.proc.live, new Promise((_, no) => setTimeout(no, this.rpcTimeoutMs, new Error(`ACP RPC "initialize" timed out after ${ this.rpcTimeoutMs }ms`)).unref?.())]);

      // A new agy in its place instead (the holder's ended while no agents-api had it): the prompt went with the old one.
      // What it asked went with it too: the new one would take no answer to it.
      if (live === false) {
        this.updateState({ activeRequests: [] });
        this._pendingRpc.get(this._activePrompt.rpc).resolve({ stopReason: 'cancelled' });
      }
      const initResult = this._init = live ? this.opts.kept.init : await this._sendRpc('initialize', {
        protocolVersion:    ACP_PROTOCOL_VERSION,
        clientCapabilities: CAPABILITIES,
        clientInfo:         opts.clientInfo || { name: 'workbench', version: '1.0.0' },
      });

      this.capabilities = initResult?.agentCapabilities || {};
      this.agentInfo = initResult?.agentInfo || null;
      this.authMethods = Array.isArray(initResult?.authMethods) ? initResult.authMethods : [];

      const requestedSessionId = opts.sessionId || this.state.sessionId || this.opts.sessionId || '';
      const mcpServers = Array.isArray(opts.mcpServers) ? opts.mcpServers : [];
      const at = (more) => Object.assign(more, { cwd, mcpServers });
      const by = Date.now() + OPEN_TIMEOUT_MS;
      // Each with what is left of the open's time; one asked past it says the open's.
      const open = (method, more = {}) => this._sendRpc(method, at(more), { timeoutMs: Math.max(1, by - Date.now()) }).catch((e) => {
        throw Date.now() < by ? e : new Error(`ACP RPC "${ method }" timed out after ${ OPEN_TIMEOUT_MS }ms`);
      });
      /*
       * `createIfMissing: false` is a conversation that already has a session: it is that session, or it stops,
       * `closedReason: 'resume-failed'` with agy's own words as the error. A new, empty one in its place would be
       * written over `<id>.id` and read as the conversation from then on, its history gone from view (L15).
       */
      const mustReopen = opts.createIfMissing === false;
      const notReopened = (err) => {
        const why = err?.message || (requestedSessionId
          ? `Antigravity can neither resume nor load session ${ requestedSessionId }.`
          : 'Antigravity was asked to reopen a session and was given none.');

        // agents-api answers with the code, and the catch below puts it on the state as `closedReason`.
        return Object.assign(new Error(why), { code: RESUME_FAILED, sessionId: requestedSessionId });
      };

      if (mustReopen && !requestedSessionId) {
        throw notReopened();
      }
      const sessionCaps = this.capabilities.sessionCapabilities || this.capabilities.session_capabilities || {};
      const ways = requestedSessionId ? [
        sessionCaps.resume && opts.preferLoad !== true && 'session/resume',
        (this.capabilities.loadSession || this.capabilities.load_session || sessionCaps.load) && 'session/load',
      ].filter(Boolean) : [];
      let sessionResult = null;
      let refused = null;

      // The session a live agy has open is this chat's: requestedSessionId, as the last agents-api had it.
      for (const method of live ? [] : ways) {
        try {
          sessionResult = await open(method, { sessionId: requestedSessionId });
          refused = null;
          break;
        } catch (err) {
          // Signed out, its session is still there: not a reopen that failed, and not a reason for a new one.
          if (agySignedOut(err)) {
            throw err;
          }
          refused = err;
        }
      }
      const isNew = !live && (refused || !ways.length);

      if (isNew && mustReopen) {
        throw notReopened(refused);
      }
      if (isNew) {
        sessionResult = await open('session/new');
      }
      const resolvedSessionId = isNew ? sessionResult?.sessionId || '' : requestedSessionId;

      this._persistSessionId(resolvedSessionId);
      if (resolvedSessionId && this.state.turns.length === 0) {
        this.state.turns = hydrateAgyTurns(resolvedSessionId, {
          home:       opts.home || this.opts.home,
          geminiDir:  opts.geminiDir || this.opts.geminiDir,
          appDataDir: opts.appDataDir || this.opts.appDataDir,
          cut:        this._cutFile(),
        });
      }

      const patch = {
        sessionId: resolvedSessionId,
        phase:     this._activePrompt ? this.state.phase : 'idle',
        error:     '',
      };

      if (sessionResult?.models?.currentModelId) {
        patch.model = sessionResult.models.currentModelId;
      } else if (typeof sessionResult?.model === 'string') {
        patch.model = sessionResult.model;
      }
      if (sessionResult?.modes?.currentModeId) {
        patch.mode = sessionResult.modes.currentModeId;
      } else if (typeof sessionResult?.mode === 'string') {
        patch.mode = sessionResult.mode;
      }

      this.started = true;
      this._starting = false;
      // Open again: whatever closed it last is over.
      patch.closedReason = null;
      this.updateState(patch);

      const desiredModel = resolveAgyModel(opts.model || this.opts.model || '', opts.effort || this.opts.effort || '');
      const desiredEffort = opts.effort || this.opts.effort || '';
      const desiredMode = opts.mode || this.opts.mode || '';

      // Nothing is set mid-prompt either: the kept state's model and mode are those agy runs.
      if (!live && desiredModel && desiredModel !== this.state.model) {
        await this.setModel(desiredModel, desiredEffort || undefined).catch(() => {});
      }
      if (!live && desiredMode && desiredMode !== this.state.mode) {
        await this.setMode(desiredMode).catch(() => {});
      }

      // What was queued when the last agy went, or the last agents-api did.
      this._scheduleQueueFlush();

      return opened();
    } catch (err) {
      this._starting = false;
      // agy's last words, if it said any; a session it cannot reopen says why in its answer (CC-2).
      const words = err?.code === RESUME_FAILED ? '' : this._lastWords();
      const signedOut = agySignedOut(err);
      const failed = err?.code === RESUME_FAILED ? err : Object.assign(new Error((!signedOut && words) || err?.message || String(err)), { code: signedOut ? SIGNED_OUT : START_FAILED, cause: err });

      this.updateState({
        error: failed.message,
        phase: 'gone',
        ...(signedOut ? { errorCode: SIGNED_OUT } : {}),
        ...(err?.code === RESUME_FAILED ? { closedReason: RESUME_FAILED } : {}),
      });
      // The exit that follows is this one's doing, not news: the reason the start failed stays the state's error.
      this._shuttingDown = true;
      await this._terminateProcess();
      throw failed;
    }
  }

  _message(msg) {
    // agy answering after the prompt was written has it, even when its line is read before the write's callback.
    if (this._activePrompt && !this._activePrompt.handed) {
      this.turnHanded(this._activePrompt);
    }

    // 1. Response to an outbound request we sent.
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this._pendingRpc.get(msg.id);

      if (!pending) {
        return;
      }
      this._pendingRpc.delete(msg.id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      if (msg.error) {
        const err = new Error(msg.error.message || `ACP RPC error (${ msg.error.code })`);

        err.code = msg.error.code;
        err.data = msg.error.data;
        pending.reject(err);
      } else {
        pending.resolve(msg.result);
      }

      return;
    }

    // 2. Incoming server -> client request (expects JSON-RPC response with same id).
    if (msg.id !== undefined && typeof msg.method === 'string') {
      this._handleIncomingRequest(msg);

      return;
    }

    // 3. Incoming server -> client notification (no id).
    if (typeof msg.method === 'string') {
      this._handleNotification(msg.method, msg.params || {});
    }
  }

  _handleIncomingRequest(msg) {
    const { id: rpcId, method, params = {} } = msg;
    const kind = ASKS[method];

    if (method === 'elicitation/create') {
      // With its call's id: agy numbers its requests from 1 each time it starts, and the page keeps its steps by this.
      const req = { requestId: [params.toolCallId, rpcId].filter(Boolean).join('-'), rpcId, toolCall: { toolCallId: params.toolCallId || '' } };

      if (!this._askForm(req, params.requestedSchema, params.message)) {
        this._writeJson({ jsonrpc: '2.0', id: rpcId, result: { action: 'decline' } });
      }

      return;
    }
    if (kind) {
      const asks = kind === 'question';
      const questions = asks && Array.isArray(params.questions) ? params.questions : [];
      const toolCall = (!asks && params.toolCall) || null;
      const options = Array.isArray(params.options) ? params.options : (questions[0]?.options || []);

      this._ask({
        requestId: String(rpcId),
        rpcId,
        kind,
        method,
        title:     params.title || (asks ? questions[0]?.header || 'Question' : toolCall?.title || 'Permission requested'),
        prompt:    params.prompt || (asks ? params.question || questions[0]?.question : params.message || toolCall?.title) || '',
        options:   asks ? options : options.map((o) => ({
          optionId: o.optionId || o.id || '', name: o.name || o.label || '', kind: o.kind || '', description: o.description || '',
        })),
        questions,
        toolCall,
        createdAt: Date.now(),
      });

      return;
    }

    // Unknown server->client request: answer with standard JSON-RPC Method not found so server never hangs.
    this._writeJson({
      jsonrpc: '2.0',
      id:      rpcId,
      error:   { code: -32601, message: `Method not found: ${ method }` },
    });
  }

  _handleNotification(method, params) {
    if (method !== 'session/update') {
      return;
    }
    const update = params.update || params;
    const kind = update.sessionUpdate || update.type || '';

    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const text = extractChunkText(update.content ?? update.text);

      text && this._say(this._ensureAssistantTurn(), kind === 'agent_message_chunk' ? 'text' : 'thought', text);

      return;
    }

    if (kind === 'user_message_chunk') {
      const text = extractChunkText(update.content ?? update.text).replace(AGY_CONTEXT, '');

      if (text) {
        // A session being loaded says its turns again: what agy says next answers this one.
        this._activePrompt || (this._currentTurn = null);
        this.state.turns.push({
          id:        `replayed-${ this.state.turns.length + 1 }`,
          role:      'user',
          text,
          createdAt: Date.now(),
        });
      }

      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      // A late word on a call goes to the turn that made it, which may be over.
      const turn = (kind === 'tool_call_update' && this._turnOfCall(update.toolCallId)) || this._ensureAssistantTurn();
      let call = kind === 'tool_call_update' && turn.toolCalls.find((c) => c.toolCallId === update.toolCallId);

      turn._thoughtApart = Boolean(turn.thought);
      if (!call) {
        call = {
          toolCallId: update.toolCallId || `tool-${ Date.now() }`,
          title:      agyTitle(update.name, update.title || update.name || ''),
          kind:       update.kind || '',
          status:     update.status || (kind === 'tool_call' ? 'in_progress' : 'completed'),
          rawInput:   update.rawInput ?? update.input ?? null,
          rawOutput:  null,
          textAt:     turn.text.length,
          startedAt:  Date.now(),
        };
        turn.toolCalls.push(call);
      }
      if (kind === 'tool_call') {
        call.rawOutput = truncateToolOutput(update.rawOutput ?? update.output ?? null);
        this._sayCall(ADAPTER_EVENT_TYPES.TOOL_CALL, turn, call);

        return;
      }
      call.title = agyTitle(update.name, update.title ?? call.title);
      call.status = update.status ?? call.status;
      if (update.rawOutput !== undefined || update.content !== undefined) {
        call.rawOutput = truncateToolOutput(update.rawOutput !== undefined ? update.rawOutput : extractChunkText(update.content));
      }
      this._sayCall(ADAPTER_EVENT_TYPES.TOOL_RESULT, turn, call);

      return;
    }

    if (kind === 'current_mode_update') {
      const mode = update.currentModeId || update.modeId || update.mode || '';

      this.updateState({ mode });
      this.emitEvent(ADAPTER_EVENT_TYPES.MODEL_CHANGED, {
        model:  this.state.model,
        effort: this.state.effort,
        mode:   this.state.mode,
      });

      return;
    }

    if (kind === 'usage_update') {
      this.updateState({ usage: update.usage || update });
    }
  }

  /** The turn what agy says now belongs to. Said with no prompt running (a session loaded, a word after its turn), it is of one that is over. */
  _ensureAssistantTurn() {
    if (!this._currentTurn) {
      this._currentTurn = newTurn(this.state.turnId || undefined, this._activePrompt || this.state.turnId ? 'working' : 'completed');
      this.state.turns.push(this._currentTurn);
    }

    return this._currentTurn;
  }

  /**
   * One JSON-RPC request, settling with agy's answer. A request whose write fails is rejected then, rather than
   * waiting for an answer that cannot come: a prompt has no timeout. `onWritten` is called once it is on agy's stdin.
   */
  _sendRpc(method, params, { timeoutMs = this.rpcTimeoutMs, onWritten } = {}) {
    return new Promise((resolve, reject) => {
      if (!this.proc?.stdin || this.proc.stdin.destroyed || this._exited) {
        return reject(new Error(`Cannot send ACP RPC "${ method }": process is not running`));
      }
      const id = this._nextRpcId++;
      let timer = null;
      const unsent = (err) => {
        if (timer) {
          clearTimeout(timer);
        }
        if (this._pendingRpc.delete(id)) {
          reject(err);
        }
      };

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this._pendingRpc.delete(id);
          reject(new Error(`ACP RPC "${ method }" timed out after ${ timeoutMs }ms`));
        }, timeoutMs);
        if (typeof timer.unref === 'function') {
          timer.unref();
        }
      }
      this._pendingRpc.set(id, {
        resolve, reject, timer, method,
      });
      try {
        this._writeJson({
          jsonrpc: '2.0', id, method, params,
        }, (err) => (err ? unsent(err) : onWritten?.()));
      } catch (err) {
        unsent(err);
      }
    });
  }

  _sendNotification(method, params) {
    this._writeJson({ jsonrpc: '2.0', method, params });
  }

  /**
   * Send a user turn (text + optional image/resource attachments) via `session/prompt`.
   * If a turn is already in flight, enqueues the message in `state.queuedFollowUps`
   * for automatic sequential execution when the active turn finishes.
   *
   * The turn starts (TURN_START, and `opts.handed`) once its `session/prompt` is on agy's stdin: the write's
   * callback said so, or agy has answered since. A prompt whose write fails takes the turn back out of the state.
   *
   * @param {string} text
   * @param {Array<object>} [attachments]
   * @param {{ handed?: (info: object) => void }} [opts]
   */
  async sendTurn(text, attachments = [], { handed, messageId = '' } = {}) {
    if (!this.started || this.closed || this._exited) {
      throw new Error('ACP session is not active');
    }
    // A machine chat's pictures (state-api.mjs, machineImages): in the blocks, never in the turn the page is sent.
    const blocks = buildAcpPromptBlocks(text, [].concat(attachments || [], this.opts.images?.(text) || []));

    if (blocks.length === 0) {
      throw new Error('Cannot send an empty turn');
    }
    // A start here is one of its own (_stopHere): the manager waits for any other.
    if (this._activePrompt || this._starting) {
      return this.enqueueFollowUp(text, attachments, messageId);
    }
    // agy runs no hooks over ACP, so the context chat-hook.mjs hands a terminal's agy goes here, with whichever message
    // is sent first after it was staged; the turn drawn is the person's words.
    const context = takeContext(this.sessionsDir, this.id);

    context.text && blocks.push({ type: 'resource', resource: { uri: CONTEXT_URI, mimeType: 'text/markdown', text: context.text } });

    const { turnId, userTurn, assistantTurn } = newTurns(text, attachments);
    const active = {
      turnId, userTurn, assistantTurn, handed: false, onHanded: handed, context,
    };

    this.state.turns.push(userTurn, assistantTurn);
    this.updateState({ phase: 'working', turnId, error: '' });
    try {
      return this._promptEnded(active, await this._prompt(active, blocks));
    } catch (err) {
      if (this._exited || !isInlineMediaLimitError(err)) {
        return this._promptFailed(active, err);
      }
    }
    try {
      return this._promptEnded(active, await this._rollOver(active, blocks), { rolledOver: true });
    } catch (err) {
      return this._promptFailed(active, err);
    }
  }

  /** `active`'s session/prompt, the running one until agy answers it: minutes, so it has no timeout. */
  _prompt(active, blocks) {
    // Active before the write, so an answer read during it finds the turn it belongs to.
    this._activePrompt = Object.assign(active, { rpc: this._nextRpcId });
    this._currentTurn = active.assistantTurn;

    return this._sendRpc('session/prompt', { sessionId: this.state.sessionId, prompt: blocks }, { timeoutMs: 0, onWritten: () => this.turnHanded(active) });
  }

  /** A turn agy has answered: over, and the next queued message goes. */
  _promptEnded(active, result, more = {}) {
    const { turnId, assistantTurn: turn } = active;
    const stopReason = result?.stopReason || 'end_turn';

    if (stopReason !== 'cancelled' && agyTurnSignedOut(turn.text)) {
      return this._promptFailed(active, new Error(turn.text.trim()));
    }
    // `cancelled` when Stop asked for it, else `interrupted`: a turn agy ended by itself, which the page says
    // (chat-adapter.ts normalizeAdapterTurn) rather than going quietly idle.
    endTurn(turn, stopReason !== 'cancelled' ? 'completed' : (active.stop ? 'cancelled' : 'interrupted'));
    turn.stopReason = stopReason;
    this.state.usage = result?.usage || result?._meta?.usage || this.state.usage;
    this._activePrompt = this._currentTurn = null;
    this.updateState({ phase: this._exited ? 'gone' : this.state.activeRequests[0]?.kind || 'idle', turnId: null });
    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, {
      turnId, stopReason, text: turn.text, usage: this.state.usage, ...more,
    });
    this._scheduleQueueFlush();

    return {
      queued: false, turnId, stopReason, text: turn.text, ...more,
    };
  }

  /** A prompt that failed: agy's answer to a Stop, or the turn's error, thrown. The next queued message goes all the same. */
  async _promptFailed(active, err) {
    const error = err?.message || String(err);

    if (err?.code === -32800 || /cancel/i.test(error)) {
      return this._promptEnded(active, { stopReason: 'cancelled' });
    }
    this._exited && this._keepCut(active);
    // agy gone mid-turn (its exit rejects the prompt, _handleProcessExit) is interrupted, not an error agy answered.
    endTurn(active.assistantTurn, !this._exited ? 'error' : (active.stop ? 'cancelled' : 'interrupted'));
    this._activePrompt = this._currentTurn = null;
    // A prompt agy never got is no turn of the conversation's, and its context is still the next one's.
    if (!active.handed) {
      this.forgetTurns(active.userTurn, active.assistantTurn);
      active.context?.back?.();
      err.unsent = true;
    }
    const signedOut = !this._exited && agySignedOut(err);

    this.updateState({
      phase: this._exited || signedOut ? 'gone' : 'idle', turnId: null, error, ...(signedOut ? { errorCode: SIGNED_OUT } : {}),
    });
    this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { turnId: active.turnId, error, ...(signedOut ? { code: SIGNED_OUT } : {}) });
    if (signedOut) {
      // agy reads its sign-in when it starts: this one ends, so the next message starts one that has the new sign-in.
      err.code = SIGNED_OUT;
      this._shuttingDown = true;
      await this._terminateProcess();
      throw err;
    }
    // An agy that cannot be written to takes no other message either: they wait for the next one.
    active.handed && this._scheduleQueueFlush();
    throw err;
  }

  /**
   * Recover from Gemini's 24 MB inline media limit: the turn asked once more of a fresh ACP session, with the recent
   * turns' words before it and none of the pictures the old one had gathered.
   */
  async _rollOver(active, blocks) {
    const { turnId, userTurn, assistantTurn } = active;
    const handoff = buildRolloverContext(this.state.turns.filter((t) => t !== userTurn && t !== assistantTurn));
    const mcpServers = Array.isArray(this.opts.mcpServers) ? this.opts.mcpServers : [];
    const opened = await this._sendRpc('session/new', { cwd: this.cwd, mcpServers });
    const sessionId = opened?.sessionId || '';

    if (!sessionId) {
      throw new Error('Could not open a fresh session after hitting the 24 MB inline media limit');
    }
    Object.assign(assistantTurn, { status: 'working', text: '', thought: '' });
    this.updateState({ sessionId, phase: 'working', turnId, error: '' });
    this._persistSessionId(sessionId);

    return this._prompt(active, handoff ? [{ type: 'text', text: handoff }, ...blocks] : blocks);
  }

  turnRunning() {
    return Boolean(this._activePrompt);
  }

  /**
   * Interrupt the active turn via `session/cancel` notification.
   * Also cancels any open permission/question RPCs so the server cannot deadlock.
   */
  async interruptTurn() {
    if (!this.started || this.closed || this._exited) {
      return { interrupted: false };
    }
    // Cancel any open server->client requests first so the server unblocks cleanly.
    this._cancelRequests((req) => ({ jsonrpc: '2.0', id: req.rpcId, result: refusal(req, 'cancel') }));

    // A cancel this asked for is a Stop: any other is agy's own (_promptEnded).
    const active = this._activePrompt;

    active && (active.stop = true);
    try {
      this._sendNotification('session/cancel', { sessionId: this.state.sessionId });
    } catch {
      return { interrupted: false };
    }
    active && setTimeout(() => this._stopHere(active).catch(() => {}), this.stopGraceMs).unref?.();

    return { interrupted: true };
  }

  /**
   * A Stop agy did not answer: its turn would run for good, so agy is ended, which ends the turn as stopped. What was
   * sent meanwhile waits in the queue, and starts the next agy.
   */
  async _stopHere(active) {
    if (this._activePrompt !== active) {
      return;
    }
    await this._terminateProcess();
    if (this._exited && this.state.queuedFollowUps.length && !this.closed && !this.paused && !this._shuttingDown) {
      await this.startSession({ ...this.opts, sessionId: this.state.sessionId, createIfMissing: false });
    }
  }

  /**
   * Answer a pending permission request by its exact `requestId`.
   *
   * @param {string} requestId
   * @param {string | object} decision
   */
  async respondToRequest(requestId, decision) {
    const req = this._asked(requestId);
    const optionId = typeof decision === 'string' ? decision : decision?.optionId;
    let result = refusal(req, 'decline');

    if (req.method !== FORM && decision !== 'cancel' && decision !== 'reject' && decision?.cancelled !== true) {
      result = optionId ? { outcome: { outcome: 'selected', optionId } } : (decision?.outcome ? decision : result);
    }

    return this._answer(req, result);
  }

  /** agy's request answered, and the chat past it. */
  _answer(req, result) {
    this._writeJson({ jsonrpc: '2.0', id: req.rpcId, result });

    return this._settle(req, { result });
  }

  /**
   * Answer a pending structured user-input / ask_question request by its exact `requestId`. A form's goes back by its
   * fields, a question left out as agy's "User Skipped"; agy says nothing of the answer, so its call's row is given it here.
   *
   * @param {string} requestId
   * @param {object} answers by each question's text
   */
  async respondToUserInput(requestId, answers) {
    const req = this._asked(requestId, true);

    if (req.method === FORM) {
      const { content, words } = this._formAnswer(req, answers);
      const call = this._turnOfCall(req.toolCall.toolCallId)?.toolCalls.find((c) => c.toolCallId === req.toolCall.toolCallId);

      call && (call.rawOutput = answeredText(req.questions, words));

      return this._answer(req, { action: 'accept', content });
    }

    return this._answer(req, answers && typeof answers === 'object' && ('answers' in answers || 'outcome' in answers) ? answers : { answers: answers ?? {} });
  }

  async setModel(model, effort) {
    if (this.started && !this.closed && !this._exited && this.state.sessionId && model) {
      try {
        await this._sendRpc('session/set_model', {
          sessionId: this.state.sessionId,
          modelId:   String(model),
        });
      } catch {
        // Some ACP server builds do not expose session/set_model; keep local state in sync.
      }
    }

    return super.setModel(model, effort);
  }

  async setMode(mode) {
    if (this.started && !this.closed && !this._exited && this.state.sessionId && mode) {
      try {
        await this._sendRpc('session/set_mode', {
          sessionId: this.state.sessionId,
          modeId:    String(mode),
        });
      } catch {
        // Keep local state in sync even if server rejects unknown mode.
      }
    }

    return super.setMode(mode);
  }

  /** With the presence lock's release waited for: `agy --conversation <id>` refuses a session another agy has open. */
  async _shutdown({ pause }) {
    this._shuttingDown = true;
    this._keepCut(this._activePrompt);
    const sessionId = this.state.sessionId;

    // 1. Best-effort session/close RPC so agy releases its session & presence lock cleanly.
    if (sessionId && this.proc && !this._exited) {
      try {
        await this._sendRpc('session/close', { sessionId }, { timeoutMs: DEFAULT_CLOSE_RPC_TIMEOUT_MS });
      } catch {
        // Proceed to terminate process even if session/close is unsupported or times out.
      }
    }

    // 2. Reject any remaining pending outbound RPCs.
    this._rejectAllPending(new Error(pause ? 'ACP session paused' : 'ACP session closed'));

    // 3. End stdin and wait for child exit (with SIGTERM -> SIGKILL fallback).
    await this._terminateProcess();

    // 4. Wait for presence/<sessionId>.lock release before returning to caller.
    const lockPath = agyPresenceLockPath(sessionId, this.opts);
    const lockResult = await waitForPresenceLockRelease(lockPath, {
      timeoutMs:  this.lockTimeoutMs,
      pollMs:     this.lockPollMs,
      isLockHeld: this.opts.isLockHeld,
    });

    this._activePrompt = null;
    this._currentTurn = null;
    this.proc = null;

    return { lockReleased: lockResult.released };
  }

  _rejectAllPending(err) {
    for (const [id, pending] of this._pendingRpc.entries()) {
      this._pendingRpc.delete(id);
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      pending.reject(err);
    }
  }

  _handleProcessExit(code, signal, err) {
    if (this._exited) {
      return;
    }
    this._exited = true;
    this._resolveExit();

    const reason = err
      ? `ACP process error: ${ err.message }`
      : `ACP process exited (code=${ code ?? 'null' }, signal=${ signal ?? 'null' })`;

    this._rejectAllPending(new Error(reason));

    if (!this._shuttingDown && !this._starting) {
      this._activePrompt = null;
      this._currentTurn = null;
      this.updateState({
        phase:          'gone',
        activeRequests: [],
        turnId:         null,
        error:          reason,
      });
      this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { error: reason, code, signal });
      this.emitEvent(ADAPTER_EVENT_TYPES.SESSION_CLOSED, { reason, code, signal });
    }
  }
}
