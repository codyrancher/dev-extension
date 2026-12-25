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

import { spawn as nodeSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import {
  ADAPTER_EVENT_TYPES,
  ProviderAdapter,
  truncateToolOutput,
  writeSessionId,
} from './provider-adapter.mjs';
import { AGY_CONTEXT, hydrateAgyTurns } from './adapter-history.mjs';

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
const DEFAULT_RPC_TIMEOUT_MS = 30_000;
/**
 * How long opening a session (resume, load or new, however many it takes) may take in all. agy answers it once its
 * backend has answered (loadCodeAssist first: 58 s on a machine of 10046, where the 30 s of an RPC lost the person's
 * Continue twice), not as it answers initialize, at once. About twice that, so a slow backend opens and a dead one
 * fails, as before, with the reopen's words.
 */
const OPEN_TIMEOUT_MS = 120_000;
const DEFAULT_CLOSE_RPC_TIMEOUT_MS = 2_000;
const DEFAULT_EXIT_GRACE_MS = 2_500;
const DEFAULT_KILL_GRACE_MS = 1_500;
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;
const DEFAULT_LOCK_POLL_MS = 50;

const PERMISSION_METHODS = new Set([
  'session/request_permission',
  'request_permission',
]);

const QUESTION_METHODS = new Set([
  'session/ask_question',
  'ask_question',
  'session/request_user_input',
  'request_user_input',
  'client/ask_question',
]);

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

export class AgyAcpAdapter extends ProviderAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.id Workbench conversation id
   * @param {string} [opts.sessionId] Existing agy session id to resume/load
   * @param {string} [opts.cwd] Working directory for the ACP session
   * @param {string} [opts.bin] Path to `agy` binary (defaults to `process.env.AGY_BIN || 'agy'`)
   * @param {Array<string>} [opts.extraArgs] Extra CLI flags for `agy acp`
   * @param {object} [opts.env] Environment variables for the child process
   * @param {boolean} [opts.dangerouslySkipPermissions]
   * @param {string} [opts.home] Home directory (for presence lock resolution)
   * @param {string} [opts.geminiDir] Gemini directory name (default `.gemini`)
   * @param {string} [opts.appDataDir] App data directory name (default `antigravity-cli`)
   * @param {string} [opts.lockPath] Explicit presence lock path (useful in tests)
   * @param {(lockPath: string) => boolean | Promise<boolean>} [opts.isLockHeld] Injectable lock check
   * @param {typeof nodeSpawn} [opts.spawn] Injectable child_process.spawn for deterministic tests
   * @param {object} [opts.transport] Injectable stdio transport `{ stdin, stdout, stderr, kill, on, pid }`
   * @param {number} [opts.rpcTimeoutMs] Timeout for control RPCs (default 30000ms)
   * @param {number} [opts.exitGraceMs] Grace period before SIGTERM (default 2500ms)
   * @param {number} [opts.killGraceMs] Grace period before SIGKILL (default 1500ms)
   * @param {number} [opts.lockTimeoutMs] Max wait for presence lock release (default 5000ms)
   * @param {number} [opts.lockPollMs] Poll interval for presence lock release (default 50ms)
   */
  constructor(opts = {}) {
    super({ ...opts, adapter: 'acp' });
    this.opts = opts;
    this.bin = opts.bin || process.env.AGY_BIN || 'agy';
    this.cwd = opts.cwd || process.cwd();
    this.spawnFn = opts.spawn || nodeSpawn;
    this.rpcTimeoutMs = Number.isFinite(opts.rpcTimeoutMs) ? opts.rpcTimeoutMs : DEFAULT_RPC_TIMEOUT_MS;
    this.exitGraceMs = Number.isFinite(opts.exitGraceMs) ? opts.exitGraceMs : DEFAULT_EXIT_GRACE_MS;
    this.killGraceMs = Number.isFinite(opts.killGraceMs) ? opts.killGraceMs : DEFAULT_KILL_GRACE_MS;
    this.lockTimeoutMs = Number.isFinite(opts.lockTimeoutMs) ? opts.lockTimeoutMs : DEFAULT_LOCK_TIMEOUT_MS;
    this.lockPollMs = Number.isFinite(opts.lockPollMs) ? opts.lockPollMs : DEFAULT_LOCK_POLL_MS;

    this.proc = null;
    this.capabilities = null;
    this.agentInfo = null;
    this.authMethods = [];
    this.stderrChunks = [];

    this._nextRpcId = 1;
    this._pendingRpc = new Map();
    this._activePrompt = null;
    this._currentTurn = null;
    this._lineBuf = '';
    this._decoder = new StringDecoder('utf8');
    this._shuttingDown = false;
    this._exited = false;
    this._exitPromise = null;
    this._resolveExit = null;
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
    if (this.proc && !this._exited && this.started && !this.paused) {
      return {
        sessionId:    this.state.sessionId,
        capabilities: this.capabilities,
        agentInfo:    this.agentInfo,
        state:        this.snapshot(),
      };
    }

    this._shuttingDown = false;
    this._exited = false;
    this.closed = false;
    this.paused = false;
    this._lineBuf = '';
    this._decoder = new StringDecoder('utf8');
    this._exitPromise = new Promise((resolve) => {
      this._resolveExit = resolve;
    });

    const cwd = opts.cwd || this.cwd;
    const args = this._buildArgs(opts);
    const transport = opts.transport || this.opts.transport;

    if (transport) {
      this.proc = transport;
    } else {
      const wrap = typeof opts.asPaneUser === 'function' ? opts.asPaneUser : (typeof this.opts.asPaneUser === 'function' ? this.opts.asPaneUser : null);
      const argv = wrap ? wrap([this.bin, ...args]) : [this.bin, ...args];

      this.proc = this.spawnFn(argv[0], argv.slice(1), {
        cwd,
        env:   opts.env || this.opts.env || process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }

    this._attachProcessListeners(this.proc);
    // What a machine's transport still holds of the person's messages (machine-transport.mjs, `held`).
    // Said when it changes: the lines of a start it holds say nothing new, and a state each would end the page's waking.
    this.proc.on?.('held', (texts) => JSON.stringify(texts) === JSON.stringify(this.state.machineHeld || []) || this.updateState({ machineHeld: texts }));
    this.proc.on?.('keep', (save) => save(this._kept({ rpc: this._nextRpcId, prompt: this._activePrompt?.rpc, init: this._init })));
    // A prompt agy was answering when the last agents-api let go (C9): its turn takes the frames after the kept byte, and
    // its answer ends it. Ids go on from the last one's, so none of its answers is taken for one of this one's.
    const { rpc, prompt } = this.opts.kept || {};

    rpc && (this._nextRpcId = rpc);
    if (prompt && this.state.turnId && !this._activePrompt) {
      const end = (r) => {
        const turn = this._currentTurn;
        const stopReason = r instanceof Error ? 'error' : r?.stopReason || 'end_turn';

        // An exit is agy gone mid-turn, as said for a turn it cancelled itself: the person did not stop it (10045).
        turn && (turn.status = stopReason === 'cancelled' || this._exited ? this._cancelled(this._activePrompt) : stopReason === 'error' ? 'error' : 'completed');
        this._activePrompt = this._currentTurn = null;
        this.updateState({ phase: this.state.activeRequests[0]?.kind || 'idle', turnId: null });
        this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, { turnId: turn?.id, stopReason, text: turn?.text });
        this._scheduleQueueFlush();
      };

      this._currentTurn = this.state.turns.findLast((t) => t.id === this.state.turnId);
      this._activePrompt = { turnId: this.state.turnId, handed: true, rpc: prompt };
      this._pendingRpc.set(prompt, { method: 'session/prompt', resolve: end, reject: end });
    }
    // Until the start is over, an exit is its failure (the catch below), not a chat that went.
    this._starting = true;
    this.stderrChunks = [];

    try {
      // That prompt's agy still running on the machine has its session open, and is asked nothing again: agy 1.6.1
      // cancels a prompt it is answering when asked to resume (a holder's frames on 0.3.10044: a second initialize and
      // session/resume answered, then the prompt `cancelled`). What it said at its initialize is kept with the prompt.
      // Waited for as an initialize's answer would be, so a machine out of reach fails the start as it did, in the same
      // words (the page's ER-4, chat-conversation.ts ADAPTER_OWN_WORDS), asking agy nothing.
      const live = this._activePrompt?.handed && await Promise.race([this.proc.live, new Promise((_, no) => setTimeout(no, this.rpcTimeoutMs, new Error(`ACP RPC "initialize" timed out after ${ this.rpcTimeoutMs }ms`)).unref?.())]);

      // A new agy in its place instead (the holder's ended while no agents-api had it): the prompt went with the old one.
      live === false && this._pendingRpc.get(this._activePrompt.rpc).resolve({ stopReason: 'cancelled' });
      const initResult = this._init = live ? this.opts.kept.init : await this._sendRpc('initialize', {
        protocolVersion:    ACP_PROTOCOL_VERSION,
        clientCapabilities: opts.clientCapabilities || {},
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
      let sessionResult = null;
      let resolvedSessionId = requestedSessionId;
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
      if (live) {
        // The session agy has open is this chat's: requestedSessionId, as the last agents-api had it.
      } else if (requestedSessionId) {
        const sessionCaps = this.capabilities.sessionCapabilities || this.capabilities.session_capabilities || {};
        const canResume = Boolean(sessionCaps.resume);
        const canLoad = Boolean(this.capabilities.loadSession || this.capabilities.load_session || sessionCaps.load);

        if (canResume && opts.preferLoad !== true) {
          try {
            sessionResult = await open('session/resume', { sessionId: requestedSessionId });
          } catch (resumeErr) {
            if (canLoad) {
              try {
                sessionResult = await open('session/load', { sessionId: requestedSessionId });
              } catch (loadErr) {
                if (mustReopen) {
                  throw notReopened(loadErr);
                }
                sessionResult = await open('session/new');
                resolvedSessionId = sessionResult?.sessionId || '';
              }
            } else if (mustReopen) {
              throw notReopened(resumeErr);
            } else {
              sessionResult = await open('session/new');
              resolvedSessionId = sessionResult?.sessionId || '';
            }
          }
        } else if (canLoad) {
          try {
            sessionResult = await open('session/load', { sessionId: requestedSessionId });
          } catch (loadErr) {
            if (mustReopen) {
              throw notReopened(loadErr);
            }
            sessionResult = await open('session/new');
            resolvedSessionId = sessionResult?.sessionId || '';
          }
        } else if (mustReopen) {
          throw notReopened();
        } else {
          sessionResult = await open('session/new');
          resolvedSessionId = sessionResult?.sessionId || '';
        }
      } else {
        sessionResult = await open('session/new');
        resolvedSessionId = sessionResult?.sessionId || '';
      }

      const sessionsDir = opts.sessionsDir || this.sessionsDir || this.opts.sessionsDir || '';

      if (resolvedSessionId && sessionsDir && this.id) {
        writeSessionId(sessionsDir, this.id, resolvedSessionId);
      }

      if (resolvedSessionId && this.state.turns.length === 0) {
        const hydrated = hydrateAgyTurns(resolvedSessionId, {
          home:       opts.home || this.opts.home,
          geminiDir:  opts.geminiDir || this.opts.geminiDir,
          appDataDir: opts.appDataDir || this.opts.appDataDir,
        });

        if (hydrated.length > 0) {
          this.state.turns = hydrated;
        }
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

      return {
        sessionId:    resolvedSessionId,
        capabilities: this.capabilities,
        agentInfo:    this.agentInfo,
        state:        this.snapshot(),
      };
    } catch (err) {
      this._starting = false;
      // agy's last words, if it said any; a session it cannot reopen says why in its answer (CC-2).
      const words = err?.code === RESUME_FAILED ? '' : this.stderrChunks.join('').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 400);
      const failed = err?.code === RESUME_FAILED ? err : Object.assign(new Error(words || err?.message || String(err)), { code: START_FAILED, cause: err });

      this.updateState({
        error: failed.message,
        phase: 'gone',
        ...(err?.code === RESUME_FAILED ? { closedReason: RESUME_FAILED } : {}),
      });
      // The exit that follows is this one's doing, not news: the reason the start failed stays the state's error.
      this._shuttingDown = true;
      await this._terminateProcess();
      throw failed;
    }
  }

  _attachProcessListeners(proc) {
    // A write to an agy that has closed its stdin fails with EPIPE. The write's own callback rejects the request
    // waiting on it (_sendRpc); unheard here, the stream's error would be thrown out of agents-api.
    if (typeof proc.stdin?.on === 'function') {
      proc.stdin.on('error', () => {});
    }
    if (proc.stdout) {
      proc.stdout.on('data', (chunk) => {
        this._onStdoutData(chunk);
      });
    }
    if (proc.stderr) {
      proc.stderr.on('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');

        this.stderrChunks.push(text);
        if (this.stderrChunks.length > 50) {
          this.stderrChunks.shift();
        }
      });
    }
    if (typeof proc.on === 'function') {
      proc.on('error', (err) => {
        this._handleProcessExit(null, null, err);
      });
      proc.on('exit', (code, signal) => {
        this._handleProcessExit(code, signal, null);
      });
      proc.on('close', (code, signal) => {
        this._handleProcessExit(code, signal, null);
      });
    }
  }

  _onStdoutData(chunk) {
    const str = typeof chunk === 'string' ? chunk : this._decoder.write(chunk);

    this._lineBuf += str;
    let nl = this._lineBuf.indexOf('\n');

    while (nl !== -1) {
      const line = this._lineBuf.slice(0, nl).replace(/\r$/, '').trim();

      this._lineBuf = this._lineBuf.slice(nl + 1);
      if (line) {
        this._handleLine(line);
      }
      nl = this._lineBuf.indexOf('\n');
    }
  }

  _handleLine(line) {
    let msg;

    try {
      msg = JSON.parse(line);
    } catch {
      // Ignore non-JSON diagnostic output on stdout.
      return;
    }
    if (!msg || typeof msg !== 'object') {
      return;
    }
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
    const requestId = String(rpcId);

    if (PERMISSION_METHODS.has(method)) {
      const toolCall = params.toolCall || null;
      const options = Array.isArray(params.options) ? params.options.map((o) => ({
        optionId:    o.optionId || o.id || '',
        name:        o.name || o.label || '',
        kind:        o.kind || '',
        description: o.description || '',
      })) : [];
      const req = {
        requestId,
        rpcId,
        kind:      'permission',
        method,
        title:     params.title || toolCall?.title || 'Permission requested',
        prompt:    params.prompt || params.message || toolCall?.title || '',
        options,
        questions: [],
        toolCall,
        createdAt: Date.now(),
      };

      this.state.activeRequests = [...this.state.activeRequests, req];
      this.updateState({ phase: 'permission' });
      this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_OPEN, { request: { ...req } });

      return;
    }

    if (QUESTION_METHODS.has(method)) {
      const questions = Array.isArray(params.questions) ? params.questions : [];
      const options = Array.isArray(params.options) ? params.options : (questions[0]?.options || []);
      const req = {
        requestId,
        rpcId,
        kind:      'question',
        method,
        title:     params.title || questions[0]?.header || 'Question',
        prompt:    params.prompt || params.question || questions[0]?.question || '',
        options,
        questions,
        toolCall:  null,
        createdAt: Date.now(),
      };

      this.state.activeRequests = [...this.state.activeRequests, req];
      this.updateState({ phase: 'question' });
      this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_OPEN, { request: { ...req } });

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

    if (kind === 'agent_message_chunk') {
      const text = extractChunkText(update.content ?? update.text);

      if (!text) {
        return;
      }
      const turn = this._ensureAssistantTurn();

      turn.text += text;
      this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, {
        turnId:  turn.id,
        channel: 'text',
        text,
      });

      return;
    }

    if (kind === 'agent_thought_chunk') {
      const text = extractChunkText(update.content ?? update.text);

      if (!text) {
        return;
      }
      const turn = this._ensureAssistantTurn();
      const prefix = turn._needsThoughtSeparator && turn.thought && !turn.thought.endsWith('\n') ? '\n\n' : '';

      turn._needsThoughtSeparator = false;
      const chunk = prefix + text;

      turn.thought = (turn.thought || '') + chunk;
      this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, {
        turnId:  turn.id,
        channel: 'thought',
        text:    chunk,
      });

      return;
    }

    if (kind === 'user_message_chunk') {
      const text = extractChunkText(update.content ?? update.text).replace(AGY_CONTEXT, '');

      if (text) {
        this.state.turns.push({
          id:        `replayed-${ this.state.turns.length + 1 }`,
          role:      'user',
          text,
          createdAt: Date.now(),
        });
      }

      return;
    }

    if (kind === 'tool_call') {
      const turn = this._ensureAssistantTurn();

      if (turn.thought) {
        turn._needsThoughtSeparator = true;
      }
      const call = {
        toolCallId: update.toolCallId || `tool-${ Date.now() }`,
        title:      update.title || update.name || '',
        kind:       update.kind || '',
        status:     update.status || 'in_progress',
        rawInput:   update.rawInput ?? update.input ?? null,
        rawOutput:  truncateToolOutput(update.rawOutput ?? update.output ?? null),
        textAt:     turn.text.length,
        startedAt:  Date.now(),
      };

      turn.toolCalls.push(call);
      this.emitEvent(ADAPTER_EVENT_TYPES.TOOL_CALL, {
        turnId:   turn.id,
        toolCall: { ...call },
      });

      return;
    }

    if (kind === 'tool_call_update') {
      const turn = this._ensureAssistantTurn();

      if (turn.thought) {
        turn._needsThoughtSeparator = true;
      }
      const callId = update.toolCallId || '';
      let call = turn.toolCalls.find((c) => c.toolCallId === callId);

      if (!call) {
        call = {
          toolCallId: callId || `tool-${ Date.now() }`,
          title:      update.title || '',
          kind:       update.kind || '',
          status:     update.status || 'completed',
          rawInput:   update.rawInput ?? null,
          rawOutput:  null,
          textAt:     turn.text.length,
        };
        turn.toolCalls.push(call);
      }
      if (update.title !== undefined) {
        call.title = update.title;
      }
      if (update.status !== undefined) {
        call.status = update.status;
      }
      if (update.rawOutput !== undefined) {
        call.rawOutput = truncateToolOutput(update.rawOutput);
      } else if (update.content !== undefined) {
        call.rawOutput = truncateToolOutput(extractChunkText(update.content));
      }
      this.emitEvent(ADAPTER_EVENT_TYPES.TOOL_RESULT, {
        turnId:   turn.id,
        toolCall: { ...call },
      });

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

  _ensureAssistantTurn() {
    if (this._currentTurn) {
      return this._currentTurn;
    }
    const turnId = this.state.turnId || `turn-${ crypto.randomBytes(6).toString('hex') }`;
    const turn = {
      id:        turnId,
      role:      'assistant',
      text:      '',
      thought:   '',
      toolCalls: [],
      status:    'working',
      createdAt: Date.now(),
    };

    this._currentTurn = turn;
    this.state.turns.push(turn);

    return turn;
  }

  /** One NDJSON line to agy's stdin. `written(err)`, when given, is the write's callback: err when it failed. */
  _writeJson(obj, written) {
    if (!this.proc?.stdin || this.proc.stdin.destroyed || this._exited) {
      throw new Error('ACP transport stdin is not writable');
    }
    this.proc.stdin.write(`${ JSON.stringify(obj) }\n`, written);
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
  async sendTurn(text, attachments = [], { handed } = {}) {
    if (!this.started || this.closed || this._exited) {
      throw new Error('ACP session is not active');
    }
    // A machine chat's pictures (state-api.mjs, machineImages): in the blocks, never in the turn the page is sent.
    const blocks = buildAcpPromptBlocks(text, [].concat(attachments || [], this.opts.images?.(text) || []));

    if (blocks.length === 0) {
      throw new Error('Cannot send an empty turn');
    }
    if (this._activePrompt) {
      return this.enqueueFollowUp(text, attachments);
    }
    // agy runs no hooks over ACP, so the context chat-hook.mjs hands a terminal's agy goes here, with whichever message
    // is sent first after it was staged; the turn drawn is the person's words.
    const context = takeContext(this.sessionsDir || this.opts?.sessionsDir, this.id);

    context.text && blocks.push({ type: 'resource', resource: { uri: CONTEXT_URI, mimeType: 'text/markdown', text: context.text } });

    const turnId = `turn-${ crypto.randomBytes(6).toString('hex') }`;
    const userTurn = {
      id:          `user-${ turnId }`,
      role:        'user',
      text:        String(text || ''),
      attachments: Array.isArray(attachments) ? attachments.map((a) => ({ ...a })) : [],
      createdAt:   Date.now(),
    };
    const assistantTurn = {
      id:        turnId,
      role:      'assistant',
      text:      '',
      thought:   '',
      toolCalls: [],
      status:    'working',
      createdAt: Date.now(),
    };

    this.state.turns.push(userTurn, assistantTurn);
    this._currentTurn = assistantTurn;
    this.updateState({ phase: 'working', turnId, error: '' });

    // Active before the write, so an answer read during it finds the turn it belongs to.
    const active = {
      turnId, userTurn, handed: false, onHanded: handed, rpc: this._nextRpcId,
    };

    this._activePrompt = active;
    // session/prompt can run for minutes; disable short control timeout (timeoutMs: 0).
    active.promise = this._sendRpc('session/prompt', {
      sessionId: this.state.sessionId,
      prompt:    blocks,
    }, { timeoutMs: 0, onWritten: () => this.turnHanded(active) });
    const promptPromise = active.promise;

    try {
      const result = await promptPromise;
      const stopReason = result?.stopReason || 'end_turn';

      assistantTurn.status = stopReason === 'cancelled' ? this._cancelled(active) : 'completed';
      assistantTurn.stopReason = stopReason;
      delete assistantTurn._needsThoughtSeparator;
      if (result?.usage || result?._meta?.usage) {
        this.state.usage = result.usage || result._meta.usage;
      }

      this._activePrompt = null;
      this._currentTurn = null;
      const nextPhase = this.state.activeRequests.length > 0
        ? this.state.activeRequests[0].kind
        : 'idle';

      this.updateState({ phase: nextPhase, turnId: null });
      this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, {
        turnId,
        stopReason,
        text:  assistantTurn.text,
        usage: this.state.usage,
      });

      this._scheduleQueueFlush();

      return {
        queued:     false,
        turnId,
        stopReason,
        text:       assistantTurn.text,
        state:      this.snapshot(),
      };
    } catch (err) {
      this._activePrompt = null;
      this._currentTurn = null;
      const cancelled = err?.code === -32800 || /cancel/i.test(err?.message || '');

      // agy gone mid-turn (its exit rejects the prompt, _handleProcessExit) is interrupted, not an error agy answered.
      assistantTurn.status = cancelled || this._exited ? this._cancelled(active) : 'error';
      delete assistantTurn._needsThoughtSeparator;
      if (cancelled) {
        this.updateState({ phase: this._exited ? 'gone' : 'idle', turnId: null });
        this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, {
          turnId,
          stopReason: 'cancelled',
          text:       assistantTurn.text,
        });

        return {
          queued:     false,
          turnId,
          stopReason: 'cancelled',
          text:       assistantTurn.text,
          state:      this.snapshot(),
        };
      }

      const message = err?.message || String(err);

      if (!this._exited && !this._retryingRollover && isInlineMediaLimitError(err)) {
        return this._rolloverSessionForMediaLimit(turnId, userTurn, assistantTurn, blocks);
      }
      // A prompt agy never got is no turn of the conversation's, and its context is still the next one's.
      if (!active.handed) {
        this.forgetTurns(userTurn, assistantTurn);
        context.back?.();
      }

      this.updateState({
        phase:  this._exited ? 'gone' : 'idle',
        turnId: null,
        error:  message,
      });
      this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { turnId, error: message });
      throw err;
    }
  }

  /**
   * Recover from Gemini's 24 MB inline media limit by opening a fresh ACP session with recent
   * text-only context (dropping accumulated binary media from history) and retrying the turn once.
   */
  async _rolloverSessionForMediaLimit(turnId, userTurn, assistantTurn, blocks) {
    let active;

    this._retryingRollover = true;
    try {
      const priorTurns = this.state.turns.filter((t) => t !== userTurn && t !== assistantTurn);
      const handoff = buildRolloverContext(priorTurns);
      const mcpServers = Array.isArray(this.opts.mcpServers) ? this.opts.mcpServers : [];
      const created = await this._sendRpc('session/new', { cwd: this.cwd, mcpServers });
      const nextSessionId = created?.sessionId || '';

      if (!nextSessionId) {
        throw new Error('Could not open a fresh session after hitting the 24 MB inline media limit');
      }
      this.updateState({ sessionId: nextSessionId, phase: 'working', turnId, error: '' });
      const sessionsDir = this.sessionsDir || this.opts?.sessionsDir || '';

      if (sessionsDir && this.id) {
        writeSessionId(sessionsDir, this.id, nextSessionId);
      }

      assistantTurn.status = 'working';
      assistantTurn.text = '';
      assistantTurn.thought = '';
      this._currentTurn = assistantTurn;

      const retryBlocks = handoff
        ? [{ type: 'text', text: handoff }, ...blocks]
        : blocks;
      // The turn started when its first prompt was handed over; this one is its retry, not another start. Active
      // before the write, as in sendTurn, so an answer read during it finds the turn.
      active = { turnId, userTurn, handed: true };
      this._activePrompt = active;
      active.promise = this._sendRpc('session/prompt', {
        sessionId: nextSessionId,
        prompt:    retryBlocks,
      }, { timeoutMs: 0 });
      const result = await active.promise;
      const stopReason = result?.stopReason || 'end_turn';

      assistantTurn.status = stopReason === 'cancelled' ? this._cancelled(active) : 'completed';
      assistantTurn.stopReason = stopReason;
      delete assistantTurn._needsThoughtSeparator;
      if (result?.usage || result?._meta?.usage) {
        this.state.usage = result.usage || result._meta.usage;
      }

      this._activePrompt = null;
      this._currentTurn = null;
      const nextPhase = this.state.activeRequests.length > 0
        ? this.state.activeRequests[0].kind
        : 'idle';

      this.updateState({ phase: nextPhase, turnId: null, error: '' });
      this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, {
        turnId,
        stopReason,
        text:       assistantTurn.text,
        usage:      this.state.usage,
        rolledOver: true,
      });

      this._scheduleQueueFlush();

      return {
        queued:     false,
        turnId,
        stopReason,
        text:       assistantTurn.text,
        rolledOver: true,
        state:      this.snapshot(),
      };
    } catch (retryErr) {
      this._activePrompt = null;
      this._currentTurn = null;
      // As sendTurn's: agy gone during the retry is interrupted.
      assistantTurn.status = this._exited ? this._cancelled(active) : 'error';
      const retryMessage = retryErr?.message || String(retryErr);

      this.updateState({
        phase:  this._exited ? 'gone' : 'idle',
        turnId: null,
        error:  retryMessage,
      });
      this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { turnId, error: retryMessage });
      throw retryErr;
    } finally {
      this._retryingRollover = false;
    }
  }

  turnRunning() {
    return Boolean(this._activePrompt);
  }

  /**
   * A cancelled turn's status: `cancelled` when Stop asked for it, else `interrupted`, a turn agy ended by itself, which
   * the page says (chat-conversation.ts normalizeAdapterTurn) rather than going quietly idle.
   */
  _cancelled(active) {
    return active?.stop ? 'cancelled' : 'interrupted';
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
    const open = [...this.state.activeRequests];

    if (open.length > 0) {
      this.state.activeRequests = [];
      for (const req of open) {
        try {
          this._writeJson({
            jsonrpc: '2.0',
            id:      req.rpcId,
            result:  { outcome: { outcome: 'cancelled' } },
          });
        } catch {
          // Ignore write failures if process already closed.
        }
        this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
          requestId: req.requestId,
          cancelled: true,
        });
      }
      this.updateState({ phase: this._activePrompt ? 'working' : 'idle' });
    }

    // A cancel this asked for is a Stop: any other is agy's own (_cancelled).
    this._activePrompt && (this._activePrompt.stop = true);
    try {
      this._sendNotification('session/cancel', { sessionId: this.state.sessionId });
    } catch {
      return { interrupted: false };
    }

    return { interrupted: true };
  }

  /**
   * Answer a pending permission request by its exact `requestId`.
   *
   * @param {string} requestId
   * @param {string | object} decision
   */
  async respondToRequest(requestId, decision) {
    const key = String(requestId);
    const idx = this.state.activeRequests.findIndex((r) => r.requestId === key);

    if (idx === -1) {
      throw new Error(`No active request with id "${ key }"`);
    }
    const req = this.state.activeRequests[idx];
    let result;

    if (decision === 'cancel' || decision === 'reject' || decision?.cancelled === true) {
      result = { outcome: { outcome: 'cancelled' } };
    } else if (typeof decision === 'string') {
      result = { outcome: { outcome: 'selected', optionId: decision } };
    } else if (decision && typeof decision === 'object' && decision.optionId) {
      result = { outcome: { outcome: 'selected', optionId: decision.optionId } };
    } else if (decision && typeof decision === 'object' && decision.outcome) {
      result = decision;
    } else {
      result = { outcome: { outcome: 'cancelled' } };
    }

    this._writeJson({
      jsonrpc: '2.0',
      id:      req.rpcId,
      result,
    });

    const remaining = this.state.activeRequests.filter((r) => r.requestId !== key);
    const nextPhase = remaining.length > 0
      ? remaining[0].kind
      : (this._activePrompt ? 'working' : 'idle');

    this.updateState({ activeRequests: remaining, phase: nextPhase });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
      requestId: key,
      kind:      req.kind,
      result,
    });

    return { requestId: key, result };
  }

  /**
   * Answer a pending structured user-input / ask_question request by its exact `requestId`.
   *
   * @param {string} requestId
   * @param {object} answers
   */
  async respondToUserInput(requestId, answers) {
    const key = String(requestId);
    const idx = this.state.activeRequests.findIndex((r) => r.requestId === key);

    if (idx === -1) {
      throw new Error(`No active user-input request with id "${ key }"`);
    }
    const req = this.state.activeRequests[idx];
    const result = answers && typeof answers === 'object' && ('answers' in answers || 'outcome' in answers)
      ? answers
      : { answers: answers ?? {} };

    this._writeJson({
      jsonrpc: '2.0',
      id:      req.rpcId,
      result,
    });

    const remaining = this.state.activeRequests.filter((r) => r.requestId !== key);
    const nextPhase = remaining.length > 0
      ? remaining[0].kind
      : (this._activePrompt ? 'working' : 'idle');

    this.updateState({ activeRequests: remaining, phase: nextPhase });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
      requestId: key,
      kind:      req.kind,
      result,
    });

    return { requestId: key, result };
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

  /**
   * Pause the ACP subprocess cleanly (for Chat -> Terminal tmux hand-off).
   * Closes the ACP session, terminates the subprocess, and waits for `presence/<id>.lock`
   * release so `agy --conversation <id>` never hits `already open in another CLI instance`.
   */
  async pause() {
    if (this.paused && this._exited) {
      return { paused: true, lockReleased: true };
    }
    const lockReleased = await this._shutdown({ pause: true });

    this.paused = true;
    this.updateState({ phase: 'idle', activeRequests: [], turnId: null });

    return { paused: true, lockReleased };
  }

  /**
   * Permanently close the ACP session, terminate the subprocess, and wait for lock release.
   */
  async close(reason) {
    if (this.closed && this._exited) {
      return { closed: true, lockReleased: true };
    }
    const lockReleased = await this._shutdown({ pause: false });

    this.closed = true;
    this.paused = false;
    this.closedAs(reason);

    return { closed: true, lockReleased };
  }

  async _shutdown({ pause }) {
    this._shuttingDown = true;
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

    return lockResult.released;
  }

  async _terminateProcess() {
    const proc = this.proc;

    if (!proc || this._exited) {
      return;
    }

    try {
      if (proc.stdin && !proc.stdin.destroyed && typeof proc.stdin.end === 'function') {
        proc.stdin.end();
      }
    } catch {
      // Ignore stdin close errors.
    }

    const waitWithTimeout = (ms) => Promise.race([
      this._exitPromise,
      new Promise((r) => setTimeout(() => r('timeout'), ms)),
    ]);

    let outcome = await waitWithTimeout(this.exitGraceMs);

    if (outcome === 'timeout' && !this._exited && typeof proc.kill === 'function') {
      try {
        proc.kill('SIGTERM');
      } catch {
        // Ignore kill error if already exited.
      }
      outcome = await waitWithTimeout(this.killGraceMs);
    }

    if (outcome === 'timeout' && !this._exited && typeof proc.kill === 'function') {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore kill error.
      }
      await waitWithTimeout(500);
    }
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
    if (this._resolveExit) {
      this._resolveExit({ code, signal, err });
      this._resolveExit = null;
    }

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
