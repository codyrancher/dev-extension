/**
 * ClaudeStreamAdapter: drives `claude --print --input-format stream-json --output-format stream-json
 * --include-partial-messages --verbose` over bidirectional NDJSON stdio.
 *
 * Implements the canonical ProviderAdapter contract with full parity alongside AgyAcpAdapter:
 *  - spawns persistent `claude` stream-json process (with `--resume <sessionId>` when resuming)
 *  - emits user turns as NDJSON `{"type":"user","message":{"role":"user","content":...}}` (text + images)
 *  - parses NDJSON stdout (`system`/`init`, `stream_event`/`content_block_delta`, `assistant` tool_use,
 *    `user` tool_result, `control_request` permissions/questions, `result` usage/cost/errors) into
 *    canonical ProviderAdapter state and events
 *  - supports `interruptTurn()` (SIGINT + clean cancel), `queuedFollowUps` auto-flush, and clean
 *    `pause()` / `close()` that ends stdin and waits for child exit so `claude --resume <id>` in tmux
 *    never collides
 *
 * Node builtins only: runs directly from the agent pod's /seed ConfigMap mount.
 */

import { spawn as nodeSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import {
  ADAPTER_EVENT_TYPES,
  ProviderAdapter,
  truncateToolOutput,
  writeSessionId,
} from './provider-adapter.mjs';
import {
  beyondTail, claudeHistory, claudeTranscriptPath, hydrateClaudeTurns, readTailLines, richerToolInput,
} from './adapter-history.mjs';

/*
 * A chat's subagent rows are made as the tmux road makes them (subagents.mjs, which the page and agents-api share): /seed
 * holds it flat beside this file, the repository two directories up. Without it a chat lists no subagents, as before.
 */
const rowsLib = await import('./subagents.mjs').catch(() => import('../../subagents.mjs')).catch(() => null);

/** The statuses claude ends a task with (task_notification). */
const TASK_ENDED = /^(?:completed|failed|killed|stopped)$/;

/** What is known of the subagents a claude runs: its ledger (launches, notes), each one's task and its own frames. */
function newAgents() {
  return {
    ledger: rowsLib ? rowsLib.newLedger() : null, tasks: {}, folds: {}, said: '',
  };
}

const DEFAULT_EXIT_GRACE_MS = 2_500;
const DEFAULT_KILL_GRACE_MS = 1_500;

/**
 * Why claude refused a start, which decides how the next one names the session. claude writes no transcript until
 * the first message, refuses `--resume` of a session it has none of (answering that first message with a `result`
 * whose `startup_failure_reason` is this, and exiting 1), and refuses `--session-id` of one it has.
 */
export const RESUME_NOT_FOUND = 'resume_target_not_found';
export const SESSION_IN_USE = 'session_id_in_use';
/**
 * The `code` of a turn claude never took, on a start and on the start after it: the send's failure and the ack's
 * `code`, and the ERROR event's `failure`. Never acked SENT.
 */
export const NOT_SENT = 'not-sent';
/** The ERROR event's `failure` when claude exits with nothing left untaken: the chat says so in words. */
export const CLI_EXITED = 'cli-exited';
/**
 * The `code` of a turn claude ended in error, by its result's subtype, on the ERROR event and the state's `errorCode`:
 * the page says each in its own words. claude's `errors[]` is its diagnostics, never shown (the event's `detail`, for the
 * log). Any other failure is 'failed'.
 */
export const RESULT_CODES = {
  error_max_turns:                     'max-turns',
  error_max_budget_usd:                'max-budget',
  error_max_structured_output_retries: 'output-retries',
  error_during_execution:              'execution',
};
/** How long a Stop waits for claude's own end of the turn before it ends it here, with SIGINT (a claude that hangs). */
const STOP_GRACE_MS = 5_000;
/**
 * A start claude never answered: it exited first, or said nothing for READY_MS. The start's failure `code`, which
 * agents-api acks a warm with (the page's ST-9). Its message is claude's own last words on stderr.
 */
export const START_FAILED = 'start-failed';
/** How long a start waits for claude's answer: under the 60 s the page waits for a warm's ack. */
const READY_MS = 30_000;
/** How long the chat stays working between a turn's end and claude beginning the next message it has: milliseconds. */
const TAKE_MS = 10_000;
/** How long a message kept through a restart is still sent after it. */
const FOLLOW_UP_KEPT_MS = 24 * 60 * 60_000;
/** The message claude goes on from once it has summed up a conversation too long for it. */
const COMPACTED = /^This session is being continued from a previous conversation/;

/** A message and claude's turn after it, as the state holds them. */
function newTurns(text, attachments) {
  const turnId = `turn-${ crypto.randomBytes(6).toString('hex') }`;

  return {
    turnId,
    userTurn: {
      id:          `user-${ turnId }`,
      role:        'user',
      text:        String(text || ''),
      attachments: Array.isArray(attachments) ? attachments.map((a) => ({ ...a })) : [],
      createdAt:   Date.now(),
    },
    assistantTurn: {
      id:        turnId,
      role:      'assistant',
      text:      '',
      thought:   '',
      toolCalls: [],
      status:    'working',
      createdAt: Date.now(),
    },
  };
}

/** A turn's tool calls still running, ended as `status`: a turn that is over leaves none spinning. */
function settleToolCalls(turn, status) {
  for (const call of turn?.toolCalls || []) {
    if (call.status === 'in_progress' || call.status === 'pending') {
      call.status = status;
    }
  }
}

/**
 * Build Claude Messages API content blocks from text and optional attachments.
 *
 * @param {string} text
 * @param {Array<object>} [attachments]
 * @returns {Array<object>}
 */
export function buildClaudeContentBlocks(text, attachments = []) {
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
      if (att.data) {
        blocks.push({
          type:   'image',
          source: {
            type:       'base64',
            media_type: att.mimeType || att.mediaType || 'image/png',
            data:       String(att.data),
          },
        });
      } else if (att.text && att.type === 'resource') {
        blocks.push({
          type: 'text',
          text: String(att.text),
        });
      }
    }
  }

  return blocks;
}

/**
 * Extract plain text from a Claude `tool_result` content field (string or array of text blocks).
 *
 * @param {unknown} content
 * @returns {string}
 */
function extractToolResultText(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === 'string' ? item : (typeof item?.text === 'string' ? item.text : '')))
      .filter(Boolean)
      .join('\n');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') {
    return content.text;
  }

  return '';
}

/**
 * The answers to an AskUserQuestion as claude takes them: by each question's text. The page sends one answer keyed by
 * the request (chat-conversation.ts, adapterChoose); an answer keyed by a question's text is kept as it is, and any
 * other goes to the first question not yet answered.
 */
export function claudeAnswers(questions, answers) {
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

export class ClaudeStreamAdapter extends ProviderAdapter {
  /**
   * @param {object} opts
   * @param {string} opts.id Workbench conversation id
   * @param {string} [opts.sessionId] Existing Claude session id to pass to `--resume`
   * @param {string} [opts.cwd] Working directory for `claude`
   * @param {string} [opts.bin] Path to `claude` binary (defaults to `process.env.CLAUDE_BIN || 'claude'`)
   * @param {string} [opts.model] Model name (`--model`)
   * @param {string} [opts.effort] Effort level (`--effort`)
   * @param {string} [opts.permissionMode] Permission mode (`--permission-mode`)
   * @param {string} [opts.permissionPrompts] Permission prompt target (`--permission-prompts`, e.g. `'host'`)
   * @param {boolean} [opts.dangerouslySkipPermissions]
   * @param {boolean} [opts.allowDangerouslySkipPermissions]
   * @param {string} [opts.agent] Agent name (`--agent`)
   * @param {Array<string>} [opts.extraArgs] Additional CLI arguments
   * @param {object} [opts.env] Environment variables for the child process
   * @param {typeof nodeSpawn} [opts.spawn] Injectable `child_process.spawn` for deterministic tests
   * @param {object} [opts.transport] Injectable stdio transport `{ stdin, stdout, stderr, kill, on, pid }`
   * @param {number} [opts.exitGraceMs] Grace period before SIGTERM (default 2500ms)
   * @param {number} [opts.killGraceMs] Grace period before SIGKILL (default 1500ms)
   */
  constructor(opts = {}) {
    super({
      ...opts,
      adapter: 'stream-json',
      mode:    opts.permissionMode || opts.mode || '',
    });
    this.opts = opts;
    this.bin = opts.bin || process.env.CLAUDE_BIN || 'claude';
    this.cwd = opts.cwd || process.cwd();
    this.sessionsDir = opts.sessionsDir || '';
    this.spawnFn = opts.spawn || nodeSpawn;
    this._persistedSessionId = '';
    this.exitGraceMs = Number.isFinite(opts.exitGraceMs) ? opts.exitGraceMs : DEFAULT_EXIT_GRACE_MS;
    this.killGraceMs = Number.isFinite(opts.killGraceMs) ? opts.killGraceMs : DEFAULT_KILL_GRACE_MS;
    this.stopGraceMs = Number.isFinite(opts.stopGraceMs) ? opts.stopGraceMs : STOP_GRACE_MS;
    this.readyMs = Number.isFinite(opts.readyMs) ? opts.readyMs : READY_MS;
    // The start waiting on claude's answer (_answered): its request's id and how it ends.
    this._ready = null;

    this.proc = null;
    this.spawnArgs = [];
    this.stderrChunks = [];

    this._activeTurn = null;
    this._lineBuf = '';
    this._decoder = new StringDecoder('utf8');
    this._shuttingDown = false;
    this._exited = false;
    this._exitPromise = null;
    this._resolveExit = null;
    // What claude refused the last start for (RESUME_NOT_FOUND, SESSION_IN_USE), for the start after it.
    this._startFailure = '';
    // claude's init with no turn of ours going: it is starting one by itself (a background subagent's notification).
    this._ownTurnNext = false;
    // Whether this claude says what it does with each message it is sent (command_lifecycle), and so can be given one
    // while its turn runs: said with its first message. One that does not is given the next only once its turn ends.
    this._saysTaken = false;
    this._takeTimer = null;
    // Its subagents, for state.subagents; and the clock their rows are read at.
    this._agents = newAgents();
    this._now = typeof opts.now === 'function' ? opts.now : Date.now;
  }

  /**
   * How a start names its session. `--resume` for one claude has a transcript of; the same id as `--session-id` for
   * one it has never written (a chat that never got a message), which `--resume` would refuse. A start claude refused
   * decides the next, whatever the transcript says: its folder is a guess at claude's own.
   */
  _sessionArgs(sessionId, merged) {
    if (this._startFailure === RESUME_NOT_FOUND) {
      return ['--session-id', sessionId];
    }
    if (this._startFailure === SESSION_IN_USE) {
      return ['--resume', sessionId];
    }
    const transcript = claudeTranscriptPath(sessionId, { home: merged.home, cwd: merged.cwd || this.cwd });

    return !transcript || fs.existsSync(transcript) ? ['--resume', sessionId] : ['--session-id', sessionId];
  }

  _buildArgs(opts = {}) {
    const merged = { ...this.opts, ...opts };
    const args = [
      '--print',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--include-partial-messages',
      '--verbose',
      // claude says each message back once it has read it: what hands a turn (_handleLine).
      '--replay-user-messages',
    ];

    const sessionId = merged.sessionId || this.state.sessionId;

    if (sessionId) {
      args.push(...this._sessionArgs(String(sessionId), merged));
    }
    const model = merged.model || this.state.model;

    if (model) {
      args.push('--model', String(model));
    }
    const effort = merged.effort || this.state.effort;

    if (effort) {
      args.push('--effort', String(effort));
    }
    const rawPermissionMode = merged.permissionMode || merged.mode || this.state.mode || '';
    const explicitNonBypassMode = rawPermissionMode && rawPermissionMode !== 'bypassPermissions'
      ? String(rawPermissionMode)
      : '';

    if (explicitNonBypassMode) {
      if (merged.allowDangerouslySkipPermissions) {
        args.push('--allow-dangerously-skip-permissions');
      }
      args.push('--permission-mode', explicitNonBypassMode);
    } else if (merged.dangerouslySkipPermissions) {
      args.push('--dangerously-skip-permissions');
    } else if (merged.allowDangerouslySkipPermissions) {
      args.push('--allow-dangerously-skip-permissions');
    }
    // The page is where claude's asks are answered, as the terminal is a pane's. With --print, claude (2.1.353) asks
    // only a host it is told of: this is how the Agent SDK's own transport says it is one. Without it, anything that
    // would ask is refused ("needs approval") and AskUserQuestion and ExitPlanMode are not offered at all. In bypass
    // mode claude asks no permission, so this changes nothing there but its questions, which reach the page as the
    // terminal's do.
    args.push('--permission-prompt-tool', 'stdio');
    if (merged.permissionPrompts) {
      args.push('--permission-prompts', String(merged.permissionPrompts));
    }
    if (merged.agent) {
      args.push('--agent', String(merged.agent));
    }
    if (Array.isArray(merged.extraArgs)) {
      args.push(...merged.extraArgs.map(String));
    }

    return args;
  }

  /**
   * Spawn the `claude` stream-json process and prepare it for bidirectional turns.
   * Note: `claude --print --input-format stream-json` emits `system/init` once the first
   * user message arrives (or immediately depending on CLI build), so `startSession` returns
   * immediately once the process is attached and ready to accept stdin.
   *
   * @param {object} [opts]
   */
  async startSession(opts = {}) {
    if (this.proc && !this._exited && this.started && !this.paused) {
      return {
        sessionId: this.state.sessionId,
        args:      [...this.spawnArgs],
        state:     this.snapshot(),
      };
    }

    this._shuttingDown = false;
    this._exited = false;
    this.closed = false;
    this.paused = false;
    this._saysTaken = false;
    this._lineBuf = '';
    this._decoder = new StringDecoder('utf8');
    this._exitPromise = new Promise((resolve) => {
      this._resolveExit = resolve;
    });

    const cwd = opts.cwd || this.cwd;

    // This start's own words, if it fails.
    this.stderrChunks = [];
    if (opts.sessionsDir) {
      this.sessionsDir = opts.sessionsDir;
    }
    const resumeSessionId = opts.sessionId || this.state.sessionId || this.opts.sessionId || '';
    let ran;

    if (resumeSessionId && this.state.turns.length === 0) {
      const transcript = claudeTranscriptPath(resumeSessionId, { home: opts.home || this.opts.home, cwd });
      const hydrated = hydrateClaudeTurns(resumeSessionId, { filePath: transcript });

      if (hydrated.length > 0) {
        this.state.turns = [...hydrated];
        ran = hydrated.findLast((t) => t.model)?.model;
      }
      this._hydrateAgents(transcript);
      this.historyRead = this._readHistory(transcript, hydrated);
    }
    this._keptFollowUps();
    if (resumeSessionId) {
      this._persistSessionId(resumeSessionId);
    }

    const args = this._buildArgs(opts);
    const transport = opts.transport || this.opts.transport;

    // What its last reply ran on, for the chip, as its init said it: claude says it again only with its next turn. After
    // the argv, which it does not decide: an alias, or a [1m] the transcript does not keep, still does.
    ran && (this.state.model = ran);

    this._startFailure = '';

    this.spawnArgs = args;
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
    this.proc.on?.('held', (texts) => this.updateState({ machineHeld: texts }));
    this.proc.on?.('keep', (save) => save(this._kept()));
    // A turn running when the last agents-api let go (C9): the frames after the kept byte are its. With none kept, they
    // gather in one of claude's own, ended by its result, not a turn each.
    this.opts.machine && (this.state.turnId
      ? this._activeTurn ||= {
        turnId: this.state.turnId, assistantTurn: this.state.turns.findLast((t) => t.id === this.state.turnId), handed: true, own: true, resolve() {}, reject() {},
      }
      : this._ownTurnNext = true);

    this.started = true;
    // Idle once claude has answered, and not before: a claude that exits at its start was said to be up, and a warm
    // acked as woken, before it went (ST-9).
    try {
      await this._answered();
    } catch (err) {
      return this._startFailed(err, opts);
    }
    this.updateState({
      sessionId: opts.sessionId || this.state.sessionId || '',
      phase:     this._activeTurn?.own ? this.state.phase : 'idle',
      error:     '',
    });
    // What the last claude was sent and never took goes to this one, after a turn that is itself sent again.
    opts.sentAgain || this._scheduleQueueFlush();

    return {
      sessionId: this.state.sessionId,
      args:      [...this.spawnArgs],
      state:     this.snapshot(),
    };
  }

  /**
   * The chat's turns from the whole transcript, in the place of `tail`, the ones a start reads at once from its end.
   * The turns since are kept after them. Nothing waits for it: a day's transcript takes about a second.
   */
  async _readHistory(transcript, tail) {
    const whole = await claudeHistory(transcript, { upTo: beyondTail(transcript) });

    if (whole.length > tail.length && !this.closed) {
      const had = new Set(tail);

      this.updateState({ turns: [...whole, ...this.state.turns.filter((t) => !had.has(t))] });
    }
  }

  /**
   * claude up: its answer to `initialize`, the request the Agent SDK opens with. Until its first message claude says
   * nothing else (system/init comes with that message), so this is the one sign that it started. Measured on 2.1.353:
   * answered 260-300 ms after the spawn; a `--resume` claude has no session of, or a flag it does not know, exits 1
   * without answering.
   */
  _answered() {
    const requestId = `init-${ crypto.randomBytes(4).toString('hex') }`;

    return new Promise((resolve, reject) => {
      const done = (err) => {
        if (this._ready?.requestId !== requestId) {
          return;
        }
        clearTimeout(timer);
        this._ready = null;
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };
      const timer = setTimeout(() => done(new Error(`Claude stream process error: no answer within ${ Math.round(this.readyMs / 1000) } s of its start`)), this.readyMs);

      timer.unref?.();
      this._ready = { requestId, done };
      try {
        this._writeJson({ type: 'control_request', request_id: requestId, request: { subtype: 'initialize' } }, (err) => (err ? done(err) : null));
      } catch (err) {
        done(err);
      }
    });
  }

  /**
   * A start claude did not answer. One it refused for a reason the next start's arguments answer (`--session-id` for a
   * session it cannot find to resume, _sessionArgs) is made again, once. Otherwise claude is ended and the start fails
   * with START_FAILED and claude's last words, the state gone before it, so the chat's last state is not a start.
   */
  async _startFailed(err, opts) {
    const words = this.stderrChunks.join('').trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 400) || err?.message || String(err);
    const again = [RESUME_NOT_FOUND, SESSION_IN_USE].includes(this._startFailure) && !opts.startedAgain;

    this._shuttingDown = true;
    await this._terminateProcess();
    this.proc = null;
    if (again) {
      return this.startSession({ ...opts, startedAgain: true });
    }
    this.started = false;
    this.updateState({ phase: 'gone', error: words });

    throw Object.assign(new Error(words), { code: START_FAILED });
  }

  _attachProcessListeners(proc) {
    // A write to a CLI that has closed its stdin fails with EPIPE. The write's own callback tells the turn waiting on
    // it (sendTurn); unheard here, the stream's error would be thrown out of agents-api.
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
        // claude refusing `--session-id` of a session it has a transcript of.
        if (/Session ID \S+ is already in use/.test(text)) {
          this._startFailure = SESSION_IN_USE;
        }
        if (this.stderrChunks.length > 50) {
          this.stderrChunks.shift();
        }
      });
    }
    if (typeof proc.on === 'function') {
      // Only the claude this adapter runs now: one it started again after (a turn sent again) has ended already, and
      // its `close` after its `exit` would end the new one.
      const ours = (fn) => (...args) => (proc === this.proc ? fn(...args) : undefined);

      proc.on('error', ours((err) => {
        this._handleProcessExit(null, null, err);
      }));
      proc.on('exit', ours((code, signal) => {
        this._handleProcessExit(code, signal, null);
      }));
      proc.on('close', ours((code, signal) => {
        this._handleProcessExit(code, signal, null);
      }));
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

  _persistSessionId(sessionId) {
    const clean = typeof sessionId === 'string' ? sessionId.trim() : '';

    if (!clean || clean === this._persistedSessionId) {
      return;
    }
    const sessionsDir = this.sessionsDir || this.opts.sessionsDir || '';

    if (sessionsDir && this.id && writeSessionId(sessionsDir, this.id, clean)) {
      this._persistedSessionId = clean;
    }
  }

  _handleLine(line) {
    let msg;

    try {
      msg = JSON.parse(line);
    } catch {
      // Ignore non-JSON diagnostic lines on stdout.
      return;
    }
    if (!msg || typeof msg !== 'object') {
      return;
    }
    if (msg.type === 'control_response' && this._ready && msg.response?.request_id === this._ready.requestId) {
      this._ready.done(null);

      return;
    }
    // A start claude refused: its answer to the first message, which it never took. The exit after it sends it again.
    if (msg.type === 'result' && msg.startup_failure_reason) {
      this._startFailure = String(msg.startup_failure_reason);

      return;
    }
    // claude has the turn once it says something after the write: the message said back (--replay-user-messages) as
    // it reads it. Not a `system` line, which claude also says as it starts, before it has read anything.
    if (this._activeTurn && !this._activeTurn.handed && msg.type !== 'system') {
      this.turnHanded(this._activeTurn);
    }
    if (msg.type === 'command_lifecycle') {
      this._lifecycle(msg);

      return;
    }

    if (msg.session_id && typeof msg.session_id === 'string') {
      this._persistSessionId(msg.session_id);
      if (msg.session_id !== this.state.sessionId) {
        this.updateState({ sessionId: msg.session_id }, false);
      }
    }

    // A subagent's own frames (parent_tool_use_id names its Agent or Task call) are its row's, never the main turn's.
    if (msg.parent_tool_use_id && /^(?:assistant|user|stream_event)$/.test(msg.type) && this._isAgentCall(msg.parent_tool_use_id)) {
      this._subagentFrame(msg);

      return;
    }

    switch (msg.type) {
    case 'system':
      this._handleSystemEvent(msg);
      break;
    case 'stream_event':
      this._handleStreamEvent(msg.event || msg);
      break;
    case 'assistant':
      this._handleAssistantMessage(msg);
      break;
    case 'user':
      this._handleUserMessage(msg);
      break;
    case 'result':
      this._handleResultEvent(msg);
      break;
    case 'control_request':
      this._handleControlRequest(msg);
      break;
    default:
      break;
    }
  }

  _handleSystemEvent(msg) {
    if (/^task_/.test(String(msg.subtype || ''))) {
      this._taskEvent(msg);

      return;
    }
    if (msg.subtype !== 'init') {
      // claude says its mode as it changes (system/status: a plan approved, set_permission_mode), and only then: its
      // next init would say it a turn later. The chat follows at once, said as setMode says it.
      if (msg.permissionMode && String(msg.permissionMode) !== this.state.mode) {
        this.updateState({ mode: String(msg.permissionMode) });
        this.emitEvent(ADAPTER_EVENT_TYPES.MODEL_CHANGED, { model: this.state.model, effort: this.state.effort, mode: this.state.mode });
      }

      return;
    }
    const patch = {};

    if (!this._activeTurn && this.proc && !this._exited && !this._shuttingDown) {
      this._ownTurnNext = true;
    }
    if (msg.session_id) {
      patch.sessionId = String(msg.session_id);
      this._persistSessionId(patch.sessionId);
    }
    if (msg.model) {
      patch.model = String(msg.model);
    }
    if (msg.permissionMode) {
      patch.mode = String(msg.permissionMode);
    }
    if (Object.keys(patch).length > 0) {
      this.updateState(patch);
    }
  }

  _handleStreamEvent(ev) {
    if (!ev || typeof ev !== 'object') {
      return;
    }

    if (ev.type === 'message_start') {
      const turn = this._ensureAssistantTurn();

      turn._streamedText = false;
      turn._streamedThought = false;
      turn._needsSeparator = Boolean(turn.text);
      turn._needsThoughtSeparator = Boolean(turn.thought);

      return;
    }

    if (ev.type === 'content_block_delta' && ev.delta) {
      const turn = this._ensureAssistantTurn();

      if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string' && ev.delta.text.length > 0) {
        const prefix = turn._needsSeparator && !turn.text.endsWith('\n') ? '\n\n' : '';

        turn._needsSeparator = false;
        const chunk = prefix + ev.delta.text;

        turn.text += chunk;
        turn._streamedText = true;
        this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, {
          turnId:  turn.id,
          channel: 'text',
          text:    chunk,
        });
      } else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string' && ev.delta.thinking.length > 0) {
        const prefix = turn._needsThoughtSeparator && turn.thought && !turn.thought.endsWith('\n') ? '\n\n' : '';

        turn._needsThoughtSeparator = false;
        const chunk = prefix + ev.delta.thinking;

        turn.thought = (turn.thought || '') + chunk;
        turn._streamedThought = true;
        this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, {
          turnId:  turn.id,
          channel: 'thought',
          text:    chunk,
        });
      }

      return;
    }

    if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
      const block = ev.content_block;
      const turn = this._ensureAssistantTurn();
      const toolCallId = block.id || `tool-${ Date.now() }`;

      if (!turn.toolCalls.some((c) => c.toolCallId === toolCallId)) {
        const call = {
          toolCallId,
          name:      block.name || '',
          title:     block.name || '',
          kind:      'tool_use',
          status:    'in_progress',
          rawInput:  block.input ?? null,
          rawOutput: null,
          textAt:    turn.text.length,
          startedAt: Date.now(),
        };

        turn.toolCalls.push(call);
        this.emitEvent(ADAPTER_EVENT_TYPES.TOOL_CALL, {
          turnId:   turn.id,
          toolCall: { ...call },
        });
      }
    }
  }

  _handleAssistantMessage(msg) {
    const content = msg.message?.content;

    if (!Array.isArray(content)) {
      return;
    }
    const turn = this._ensureAssistantTurn();

    this._ledgerFrame(msg);

    // On a machine, claude's own words for not being signed in there are the machine's line's, not the turn's (C3).
    if (this.opts.machine && msg.api_error === 'no_credential') {
      return;
    }
    for (const block of content) {
      if (!block || typeof block !== 'object') {
        continue;
      }
      if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
        if (!turn._streamedText) {
          const prefix = turn._needsSeparator && turn.text && !turn.text.endsWith('\n') ? '\n\n' : '';

          turn._needsSeparator = false;
          const chunk = prefix + block.text;

          turn.text += chunk;
          this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, {
            turnId:  turn.id,
            channel: 'text',
            text:    chunk,
          });
        }
      } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
        if (!turn._streamedThought) {
          const prefix = turn._needsThoughtSeparator && turn.thought && !turn.thought.endsWith('\n') ? '\n\n' : '';

          turn._needsThoughtSeparator = false;
          const chunk = prefix + block.thinking;

          turn.thought = (turn.thought || '') + chunk;
          this.emitEvent(ADAPTER_EVENT_TYPES.TURN_DELTA, {
            turnId:  turn.id,
            channel: 'thought',
            text:    chunk,
          });
        }
      } else if (block.type === 'tool_use') {
        const toolCallId = block.id || `tool-${ Date.now() }`;
        const existing = turn.toolCalls.find((c) => c.toolCallId === toolCallId);

        if (existing) {
          let changed = false;

          if (block.input !== undefined) {
            // A repeat that says less (ExitPlanMode's `{}` after its result) keeps what the call already had.
            const next = richerToolInput(existing.rawInput, block.input);
            const prevJson = existing.rawInput === null || existing.rawInput === undefined ? '' : JSON.stringify(existing.rawInput);
            const nextJson = next === null ? '' : JSON.stringify(next);

            if (nextJson !== prevJson) {
              existing.rawInput = next;
              changed = true;
            }
          }
          if (block.name && (block.name !== existing.title || block.name !== existing.name)) {
            existing.name = block.name;
            existing.title = block.name;
            changed = true;
          }
          if (changed) {
            this.emitEvent(ADAPTER_EVENT_TYPES.TOOL_CALL, {
              turnId:   turn.id,
              toolCall: { ...existing },
            });
          }
        } else {
          const call = {
            toolCallId,
            name:      block.name || '',
            title:     block.name || '',
            kind:      'tool_use',
            status:    'in_progress',
            rawInput:  block.input ?? null,
            rawOutput: null,
            textAt:    turn.text.length,
            startedAt: Date.now(),
          };

          turn.toolCalls.push(call);
          this.emitEvent(ADAPTER_EVENT_TYPES.TOOL_CALL, {
            turnId:   turn.id,
            toolCall: { ...call },
          });
        }
      }
    }
  }

  _handleUserMessage(msg) {
    const content = msg.message?.content;

    if (msg.isReplay && msg.uuid) {
      this._taken(String(msg.uuid));
      this._takenThere(extractToolResultText(content));
    }
    // What claude goes on from once it has summed up the conversation: said in its place, as its transcript has it.
    if (msg.isSynthetic && COMPACTED.test(extractToolResultText(content))) {
      this._interject({ text: extractToolResultText(content) });

      return;
    }
    if (!Array.isArray(content)) {
      return;
    }
    this._ledgerFrame(msg);

    for (const block of content) {
      if (!block || block.type !== 'tool_result') {
        continue;
      }
      const toolCallId = block.tool_use_id || '';
      // To the turn that holds its call: one before a message claude took meanwhile, or one that ended (claude's answer
      // to a Stop ended here). One with none is the running turn's, or dropped: never a new empty turn (D's phantom turns).
      const turn = this.state.turns.findLast((t) => t.role === 'assistant' && t.toolCalls?.some((c) => c.toolCallId === toolCallId)) ||
        (this._activeTurn ? this._ensureAssistantTurn() : null);

      if (!turn) {
        continue;
      }
      let call = turn.toolCalls.find((c) => c.toolCallId === toolCallId);

      if (!call) {
        call = {
          toolCallId: toolCallId || `tool-${ Date.now() }`,
          name:       '',
          title:      '',
          kind:       'tool_use',
          status:     block.is_error ? 'error' : 'completed',
          rawInput:   null,
          rawOutput:  null,
          textAt:     turn.text.length,
        };
        turn.toolCalls.push(call);
      }
      // A tool a Stop cut off is stopped, not failed: claude answers it as a rejected (error) result.
      call.status = !block.is_error ? 'completed' : (this._activeTurn?.stopping || turn.status === 'cancelled' ? 'cancelled' : 'error');
      call.rawOutput = truncateToolOutput(extractToolResultText(block.content));
      this.emitEvent(ADAPTER_EVENT_TYPES.TOOL_RESULT, {
        turnId:   turn.id,
        toolCall: { ...call },
      });
    }
  }

  _handleControlRequest(msg) {
    const requestId = String(msg.request_id || msg.id || crypto.randomBytes(6).toString('hex'));
    const body = msg.request || {};
    const subtype = body.subtype || '';
    const isQuestion = subtype === 'ask_user_question' || body.tool_name === 'AskUserQuestion';
    const questions = Array.isArray(body.questions) ? body.questions : (Array.isArray(body.input?.questions) ? body.input.questions : []);
    // AskUserQuestion comes as can_use_tool, the tool and its input: the card is its first question, with that
    // question's answers and one in the person's own words, as the terminal offers. Its answer is respondToUserInput's.
    const asked = isQuestion && !Array.isArray(body.options) && Array.isArray(questions[0]?.options) ? questions[0] : null;

    const req = {
      requestId,
      kind:      isQuestion ? 'question' : 'permission',
      method:    subtype || 'control_request',
      title:     body.title || asked?.header || body.tool_name || (isQuestion ? 'Question' : 'Permission requested'),
      prompt:    body.prompt || body.message || asked?.question || body.description || body.tool_name || '',
      options:   Array.isArray(body.options) ? body.options : (asked ? [
        ...asked.options.map((o) => ({ optionId: String(o.label), name: String(o.label), ...(o.description ? { description: String(o.description) } : {}) })),
        { optionId: 'other', name: 'Other', input: true, action: 'other' },
      ] : [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
      ]),
      questions,
      toolCall:  body.tool_name ? { toolCallId: body.tool_use_id || requestId, title: body.tool_name, rawInput: body.input ?? null } : null,
      // A subagent's ask names it: its row is waiting on this.
      ...(body.agent_id ? { agentId: String(body.agent_id) } : {}),
      createdAt: Date.now(),
    };

    this.state.activeRequests = [...this.state.activeRequests, req];
    this.updateState({ phase: req.kind });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_OPEN, { request: { ...req } });
  }

  _handleResultEvent(msg) {
    const active = this._activeTurn;
    const turn = active?.assistantTurn;
    // A Stop's, claude's or ours: `aborted_tools` (or `aborted_streaming`) is how claude ends a turn it was told to stop.
    const stopped = Boolean(active?.stopping) || /^aborted_/.test(String(msg.terminal_reason || ''));
    const isError = !stopped && (Boolean(msg.is_error) || /^error/.test(String(msg.subtype || '')));
    // Not signed in (`signed-out`, the ERROR event's `code`), or a turn that went through: a machine chat's `signedIn`
    // tells the machine, whose line says it once (C3).
    const out = msg.api_error === 'no_credential';

    (out || !isError) && this.opts.signedIn?.(!out);
    const usage = msg.usage || msg.total_cost_usd !== undefined
      ? {
        ...(msg.usage || {}),
        ...(msg.total_cost_usd !== undefined ? { totalCostUsd: msg.total_cost_usd } : {}),
        ...(msg.duration_ms !== undefined ? { durationMs: msg.duration_ms } : {}),
      }
      : null;

    if (usage) {
      this.state.usage = usage;
    }
    // One for a turn that already ended (a Stop ended here): its end has been said, and no turn is made for it.
    if (!turn) {
      this._ownTurnNext = false;

      return;
    }
    if (stopped) {
      this._endStopped(active);

      return;
    }

    // Strip internal tracking flags before publishing snapshots
    delete turn._streamedText;
    delete turn._streamedThought;
    delete turn._needsSeparator;
    delete turn._needsThoughtSeparator;

    this._activeTurn = null;

    if (isError) {
      const code = out ? 'signed-out' : RESULT_CODES[msg.subtype] || 'failed';
      // claude's own words when its result has them (an API error, a rate limit), which the page shows or not (M6).
      const errMsg = (typeof msg.result === 'string' && msg.result ? msg.result : 'Claude stream turn failed');
      const detail = Array.isArray(msg.errors) && msg.errors.length ? String(msg.errors[0]) : '';

      turn.status = 'error';
      settleToolCalls(turn, 'error');
      this.updateState({
        phase:     this._exited ? 'gone' : this._betweenTurns(),
        turnId:    null,
        error:     errMsg,
        errorCode: code,
      });
      this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, {
        turnId: turn.id, error: errMsg, code, ...(detail ? { detail } : {}),
      });

      if (active) {
        active.reject(new Error(errMsg));
      }

      return;
    }

    if (typeof msg.result === 'string' && msg.result.length > 0 && !turn.text) {
      turn.text = msg.result;
    }
    const stopReason = msg.stop_reason || (msg.subtype === 'interrupted' ? 'cancelled' : 'end_turn');

    turn.status = stopReason === 'cancelled' ? 'cancelled' : 'completed';
    turn.stopReason = stopReason;

    const nextPhase = this.state.activeRequests.length > 0
      ? this.state.activeRequests[0].kind
      : this._betweenTurns();

    this.updateState({ phase: nextPhase, turnId: null });
    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, {
      turnId: turn.id,
      stopReason,
      text:   turn.text,
      usage:  this.state.usage,
    });

    if (active) {
      active.resolve({
        queued:     false,
        turnId:     turn.id,
        stopReason,
        text:       turn.text,
        usage:      this.state.usage,
        state:      this.snapshot(),
      });
    }

    this._scheduleQueueFlush();
  }

  /**
   * A turn claude starts by itself: its answer to a background subagent's notification, after the turn that started the
   * subagent ended. Working as any turn is, with no message of the person's; what they send meanwhile waits for it.
   */
  _startOwnTurn() {
    this._ownTurnNext = false;
    const turnId = `turn-${ crypto.randomBytes(6).toString('hex') }`;
    const assistantTurn = {
      id:        turnId,
      role:      'assistant',
      text:      '',
      thought:   '',
      toolCalls: [],
      status:    'working',
      createdAt: Date.now(),
    };

    this.state.turns.push(assistantTurn);
    this._activeTurn = {
      turnId, assistantTurn, handed: true, own: true, resolve: () => {}, reject: () => {},
    };
    // A subagent's ask still open is what the chat waits on.
    this.updateState({ phase: this.state.activeRequests[0]?.kind || 'working', turnId, error: '' });
  }

  /** State changes carry the subagent rows as they are then: a request opened or answered moves a row in or out of waiting. */
  updateState(patch = {}, broadcast = true) {
    this._refreshAgents(patch.activeRequests);
    super.updateState(patch, broadcast);
  }

  /** The rows again, said when they changed. */
  _agentsChanged() {
    if (this._refreshAgents()) {
      super.updateState({});
    }
  }

  /**
   * `state.subagents` as agents-api sends a tmux read's (`{ rows, turnAt }`), once there is a row; whether it changed.
   * `requests` are the ones open as of the state being made: a patch's, before they are the state's.
   */
  _refreshAgents(requests = this.state?.activeRequests) {
    const a = this._agents;

    if (!rowsLib || !a?.ledger) {
      return false;
    }
    const subs = Object.entries(a.tasks).map(([id, t]) => ({
      id,
      meta:   {
        toolUseId: t.toolUseId, description: t.description, agentType: t.agentType, spawnDepth: t.spawnDepth, parentAgentId: t.parentAgentId,
      },
      fold:   a.folds[t.toolUseId] || null,
      killed: t.killed,
    }));
    const waits = {};

    for (const req of requests || []) {
      const callId = req.toolCall?.toolCallId;
      const id = req.agentId || Object.keys(a.tasks).find((k) => callId && a.folds[a.tasks[k].toolUseId]?.pending[callId]);

      if (id) {
        waits[id] = true;
      }
    }
    const rows = rowsLib.subagentRows({
      cli: 'claude', subs, ledger: a.ledger, waits,
    }, this._now()).map(rowsLib.wireRow);

    if (!rows.length) {
      return false;
    }
    const block = { rows, turnAt: a.ledger.turnAt };
    const said = JSON.stringify(block);

    if (said === a.said) {
      return false;
    }
    a.said = said;
    this.state.subagents = block;

    return true;
  }

  /** A frame's time: claude's own, else now. */
  _at(msg) {
    return typeof msg.timestamp === 'string' && msg.timestamp ? msg.timestamp : new Date(this._now()).toISOString();
  }

  /** Whether a call is a subagent's: an Agent or Task call the ledger has, or one a task started for. */
  _isAgentCall(id) {
    const a = this._agents;

    return a.ledger?.launches[id]?.kind === 'agent' || Object.values(a.tasks).some((t) => t.toolUseId === id);
  }

  /** A main-thread frame, for the calls that start work (Agent, Task, a background Bash, a Monitor) and their answers. */
  _ledgerFrame(msg) {
    if (!this._agents.ledger) {
      return;
    }
    rowsLib.ledgerLine(this._agents.ledger, { ...msg, timestamp: this._at(msg) });
    this._agentsChanged();
  }

  /** One of a subagent's own frames, folded into its row: what it is doing, its tools, its tokens, its last words. */
  _subagentFrame(msg) {
    if (msg.type !== 'assistant' && msg.type !== 'user') {
      return;
    }
    const a = this._agents;
    const id = String(msg.parent_tool_use_id);
    const fold = a.folds[id] || (a.folds[id] = rowsLib.newFold());

    rowsLib.foldLine(fold, { ...msg, timestamp: this._at(msg) });
    this._agentsChanged();
  }

  /**
   * claude's word on a task: a subagent started, or a task ended (task_notification, with its usage). A subagent's is
   * its row's; a background command's ends the ledger's row for it, as a tmux read's notification does.
   */
  _taskEvent(msg) {
    const a = this._agents;
    const taskId = String(msg.task_id || '');

    if (!a.ledger || !taskId) {
      return;
    }
    const at = typeof msg.written_at === 'string' && msg.written_at ? msg.written_at : new Date(this._now()).toISOString();
    const toolUseId = String(msg.tool_use_id || a.ledger.byAgent[taskId] || '');
    const launch = a.ledger.launches[toolUseId] || null;
    const status = String(msg.status || '');

    // A background command's id comes in claude's answer to its call, which the ledger reads (_ledgerFrame).
    if (msg.subtype === 'task_started') {
      if (launch?.kind === 'agent' || msg.task_type === 'local_agent') {
        a.tasks[taskId] = {
          toolUseId,
          description:   String(msg.description || launch?.description || ''),
          agentType:     String(msg.subagent_type || launch?.type || ''),
          spawnDepth:    Number(msg.spawn_depth) || 1,
          // One a subagent started: its call is in that subagent's own frames, not the ledger's.
          parentAgentId: Object.keys(a.tasks).find((k) => a.folds[a.tasks[k].toolUseId]?.pending[toolUseId]) || '',
          killed:        false,
        };
      }
    } else if (msg.subtype === 'task_notification' && TASK_ENDED.test(status)) {
      const usage = msg.usage || {};

      a.ledger.notes[taskId] = {
        id:         taskId,
        toolUseId,
        status,
        summary:    String(msg.summary || ''),
        // A subagent's summary is its report, its last words whole: what a tmux notification says as <result>.
        result:     a.tasks[taskId] ? String(msg.summary || '') : '',
        outputFile: String(msg.output_file || ''),
        tokens:     Number(usage.total_tokens) || 0,
        toolUses:   Number(usage.tool_uses) || 0,
        durationMs: Number(usage.duration_ms || msg.duration_ms) || 0,
        at,
        count:      (a.ledger.notes[taskId]?.count || 0) + 1,
      };
    } else if (msg.subtype === 'task_notification' && !status) {
      // A Monitor's event: still going, as of now.
      a.ledger.events[taskId] = at;
    } else {
      return;
    }
    this._agentsChanged();
  }

  /** When the person asked, for turnAt: a later one stands. */
  _promptAt(ms) {
    const at = new Date(ms).toISOString();

    if (this._agents.ledger && at > this._agents.ledger.turnAt) {
      this._agents.ledger.turnAt = at;
    }
  }

  /** claude gone: nothing it ran in the background outlives it. A subagent with no end is stopped, as a command is. */
  _agentsGone() {
    const a = this._agents;

    if (!a.ledger) {
      return;
    }
    const now = new Date(this._now()).toISOString();

    for (const [id, t] of Object.entries(a.tasks)) {
      t.killed = t.killed || !a.ledger.notes[id];
    }
    for (const launch of Object.values(a.ledger.launches)) {
      if (launch.kind !== 'agent' && launch.id && !a.ledger.notes[launch.id] && !a.ledger.stops[launch.id]) {
        a.ledger.stops[launch.id] = now;
      }
    }
    this._agentsChanged();
  }

  /**
   * A chat opened again on a fresh adapter: its transcript's subagents (and background commands), every one of them
   * ended with the claude that ran it, and when the person last asked, which a page reload or a restart keeps.
   */
  _hydrateAgents(transcript) {
    const a = newAgents();

    if (!a.ledger || !transcript) {
      return;
    }
    for (const line of readTailLines(transcript)) {
      rowsLib.ledgerLine(a.ledger, line);
    }
    for (const launch of Object.values(a.ledger.launches)) {
      if (launch.kind === 'agent' && launch.id) {
        a.tasks[launch.id] = {
          toolUseId: launch.toolUseId, description: launch.description, agentType: launch.type, spawnDepth: 1, parentAgentId: '', killed: false,
        };
      }
    }
    this._agents = a;
    this._agentsGone();
  }

  _ensureAssistantTurn() {
    if (!this._activeTurn && this._ownTurnNext) {
      this._startOwnTurn();
    }
    if (this._activeTurn?.assistantTurn) {
      return this._activeTurn.assistantTurn;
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

    this.state.turns.push(turn);
    if (this._activeTurn) {
      this._activeTurn.assistantTurn = turn;
    }

    return turn;
  }

  /** One NDJSON line to claude's stdin. `written(err)`, when given, is the write's callback: err when it failed. */
  _writeJson(obj, written) {
    if (!this.proc?.stdin || this.proc.stdin.destroyed || this._exited) {
      throw new Error('Claude stream-json stdin is not writable');
    }
    this.proc.stdin.write(`${ JSON.stringify(obj) }\n`, written);
  }

  /**
   * Send a user turn (text + optional image/resource attachments) as NDJSON.
   * If a turn is already in flight, enqueues in `state.queuedFollowUps` for sequential auto-flush.
   *
   * The turn starts (TURN_START, and `opts.handed`) once claude has it: it says the message back as it reads it, or
   * answers. A write that fails takes the turn back out of the state and rejects; a claude that exits before taking
   * it gets it again on one more start (_retryTurn), and the send is rejected as not sent if that one does not take it.
   *
   * @param {string} text
   * @param {Array<object>} [attachments]
   * @param {{ handed?: (info: object) => void }} [opts]
   */
  async sendTurn(text, attachments = [], { handed, retried = false } = {}) {
    if (!this.started || this.closed || this._exited) {
      throw new Error('Claude stream-json session is not active');
    }
    // A machine chat's pictures (state-api.mjs, machineImages): in the blocks, never in the turn the page is sent.
    const blocks = buildClaudeContentBlocks(text, [].concat(attachments || [], this.opts.images?.(text) || []));

    if (blocks.length === 0) {
      throw new Error('Cannot send an empty turn');
    }
    // Behind the running turn, or behind a message claude has and has not begun.
    if (this._activeTurn || this.state.queuedFollowUps.some((q) => q.given)) {
      const queued = this.enqueueFollowUp(text, attachments);

      this._giveFollowUps();

      return queued;
    }

    const { turnId, userTurn, assistantTurn } = newTurns(text, attachments);

    this.state.turns.push(userTurn, assistantTurn);
    this._ownTurnNext = false;
    // When the person last asked: the subagent rows' turnAt, as a tmux read's is the last prompt's.
    this._promptAt(userTurn.createdAt);
    this.updateState({ phase: 'working', turnId, error: '' });

    return new Promise((resolve, reject) => {
      const active = {
        turnId,
        userTurn,
        assistantTurn,
        resolve,
        reject,
        handed:   false,
        onHanded: handed,
        retried,
      };

      this._activeTurn = active;
      try {
        // A written turn is not yet taken: claude can exit without reading it (a start it refuses fails on the first
        // message, and a crash can come at any time). It is handed once claude says it back, in _handleLine.
        this._writeJson({
          type:    'user',
          uuid:    crypto.randomUUID(),
          message: {
            role:    'user',
            content: blocks,
          },
        }, (err) => (err ? this._turnFailed(active, err) : null));
      } catch (err) {
        this._turnFailed(active, err);
      }
    });
  }

  /**
   * The queued messages claude does not have yet, given to it while its turn runs. It keeps them in its own queue and
   * reads them at its next step, as the terminal and the VS Code extension have it, where one held here until the turn
   * ended waited for the whole of it (2026-12-25). Each stays queued for the chat until claude says it took it (_taken).
   */
  _giveFollowUps() {
    if (!this._saysTaken || !this.proc || this._exited || this._shuttingDown) {
      return;
    }
    for (const item of this.state.queuedFollowUps) {
      if (item.given) {
        continue;
      }
      item.given = crypto.randomUUID();
      try {
        this._writeJson({
          type:    'user',
          uuid:    item.given,
          message: { role: 'user', content: buildClaudeContentBlocks(item.text, [].concat(item.attachments || [], this.opts.images?.(item.text) || [])) },
        });
      } catch {
        // claude is going: its exit leaves this queued for the next one.
        delete item.given;

        return;
      }
    }
    this._keepFollowUps();
  }

  /** claude's word on a message it was sent: `queued`, `started` once it reads it, then `completed` or `cancelled`. */
  _lifecycle(msg) {
    if (!this._saysTaken) {
      this._saysTaken = true;
      this._giveFollowUps();
    }
    if (msg.state !== 'queued') {
      this._taken(String(msg.command_uuid || ''), msg.state === 'cancelled');
    }
  }

  /** claude has read a queued message: it is said now, in the running turn or as the start of the next. */
  _taken(uuid, cancelled = false) {
    const item = uuid && this.state.queuedFollowUps.find((q) => q.given === uuid);

    if (!item) {
      return;
    }
    clearTimeout(this._takeTimer);
    this.state.queuedFollowUps = this.state.queuedFollowUps.filter((q) => q !== item);
    this._keepFollowUps();
    this.emitEvent(ADAPTER_EVENT_TYPES.QUEUE_UPDATED, { queuedFollowUps: this.state.queuedFollowUps.map((q) => ({ ...q })) });
    if (cancelled) {
      this.updateState({ phase: this._activeTurn ? this.state.phase : (this.state.activeRequests[0]?.kind || this._betweenTurns()) });
    } else if (this._activeTurn) {
      this._interject(item);
    } else {
      const { turnId, userTurn, assistantTurn } = newTurns(item.text, item.attachments);

      this.state.turns.push(userTurn, assistantTurn);
      this._ownTurnNext = false;
      this._activeTurn = {
        turnId, userTurn, assistantTurn, resolve() {}, reject() {}, handed: false,
      };
      this._promptAt(userTurn.createdAt);
      this.updateState({ phase: this.state.activeRequests[0]?.kind || 'working', turnId, error: '' });
      this.turnHanded(this._activeTurn);
    }
  }

  /** On a machine: a message the last agents-api gave its claude, read after this one attached, which has no record of it. */
  _takenThere(text) {
    if (this.opts.machine && text && !/^\s*</.test(text) && !this.state.turns.slice(-6).some((t) => t.role === 'user' && text.startsWith(t.text))) {
      this._interject({ text });
    }
  }

  /**
   * Words said to claude in the middle of its turn, placed where it had got to: the turn so far, the words, and the
   * rest of the same turn after them. Before the turn when it has said nothing yet.
   */
  _interject({ text, attachments }) {
    const active = this._activeTurn;
    const { turnId, userTurn, assistantTurn } = newTurns(text, attachments);
    const soFar = active?.assistantTurn;

    if (!soFar) {
      this.state.turns.push(userTurn);
    } else if (!soFar.text && !soFar.thought && !soFar.toolCalls.length) {
      this.state.turns.splice(this.state.turns.indexOf(soFar), 0, userTurn);
    } else {
      for (const flag of ['_streamedText', '_streamedThought', '_needsSeparator', '_needsThoughtSeparator']) {
        delete soFar[flag];
      }
      soFar.status = 'completed';
      // The time the whole turn has run, for "Working for".
      assistantTurn.since = soFar.since || soFar.createdAt;
      this.state.turns.push(userTurn, assistantTurn);
      Object.assign(active, { turnId, assistantTurn });
    }
    this.updateState(active ? { turnId: active.turnId } : {});
  }

  /** The phase between two turns: still working while claude has a message to begin, for as long as that can take it. */
  _betweenTurns() {
    clearTimeout(this._takeTimer);
    if (this._exited || !this.state.queuedFollowUps.some((q) => q.given)) {
      return 'idle';
    }
    this._takeTimer = setTimeout(() => {
      !this._activeTurn && !this._exited && this.updateState({ phase: this.state.activeRequests[0]?.kind || 'idle' });
    }, TAKE_MS);
    this._takeTimer.unref?.();

    return 'working';
  }

  /** claude gone with messages it never read: they are not given any more, and the next claude is sent them. */
  _notTaken() {
    clearTimeout(this._takeTimer);
    this.state.queuedFollowUps.forEach((q) => delete q.given);
  }

  enqueueFollowUp(text, attachments = []) {
    const queued = super.enqueueFollowUp(text, attachments);

    this._keepFollowUps();

    return queued;
  }

  dequeueFollowUp() {
    const next = super.dequeueFollowUp();

    this._keepFollowUps();

    return next;
  }

  /** The queue on disk, `<id>.followups`, as it is now: a message sent just before agents-api restarts is still sent. */
  _keepFollowUps() {
    const file = this._followUpsFile();

    try {
      if (file && this.state.queuedFollowUps.length) {
        fs.writeFileSync(file, JSON.stringify(this.state.queuedFollowUps.map(({ given, ...q }) => q)), { mode: 0o600 });
      } else if (file) {
        fs.rmSync(file, { force: true });
      }
    } catch {
      // Kept in memory all the same.
    }
  }

  /** The queue the last agents-api left, into an empty one. Not one from long before: nobody is waiting for that. */
  _keptFollowUps() {
    if (this.state.queuedFollowUps.length || this.opts.machine) {
      return;
    }
    try {
      this.state.queuedFollowUps = JSON.parse(fs.readFileSync(this._followUpsFile(), 'utf8'))
        .filter((q) => typeof q?.text === 'string' && Date.now() - q.queuedAt < FOLLOW_UP_KEPT_MS);
    } catch {
      // None kept.
    }
  }

  _followUpsFile() {
    const dir = this.sessionsDir || this.opts.sessionsDir || '';

    return dir && this.id && !this.opts.machine ? path.join(dir, `${ this.id }.followups`) : '';
  }

  /** A turn whose write failed: rejected with why, and gone from the state unless claude had answered it already. */
  _turnFailed(active, err) {
    if (this._activeTurn !== active) {
      return;
    }
    // A claude that cannot be written to is gone or going, before it had the turn: ended, so that its exit sends the
    // turn again on a new start (or says it was not sent), as for any claude that exits before taking a turn.
    if (!active.handed && !this._shuttingDown && !this.closed && !this._exited && this.proc) {
      try {
        this.proc?.kill?.('SIGKILL');
      } catch {
        // Already gone: its exit is on the way.
      }

      return;
    }
    this._activeTurn = null;
    active.assistantTurn.status = 'error';
    if (!active.handed) {
      this.forgetTurns(active.userTurn, active.assistantTurn);
    }
    const message = err?.message || String(err);

    this.updateState({
      phase:  this._exited ? 'gone' : 'idle',
      turnId: null,
      error:  message,
    });
    this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { turnId: active.turnId, error: message });
    active.reject(err instanceof Error ? err : new Error(message));
  }

  turnRunning() {
    return Boolean(this._activeTurn);
  }


  /**
   * Stop the active turn as the Agent SDK does, with claude's `interrupt` control request: claude ends the turn itself
   * (its tool's result rejected, then a result with `terminal_reason: aborted_tools`) and stays up for the next
   * message. SIGINT, which this sent before, ends claude too. Open permission and question requests are denied first,
   * so it is not waiting on them. Answered once the request is written; the turn's end comes with claude's result, or
   * after stopGraceMs here, with SIGINT, from a claude that does not answer it.
   */
  async interruptTurn() {
    if (!this.started || this.closed || this._exited) {
      return { interrupted: false };
    }

    // Cancel any open control requests so the CLI does not block waiting for stdin.
    const open = [...this.state.activeRequests];

    if (open.length > 0) {
      this.state.activeRequests = [];
      for (const req of open) {
        try {
          this._writeJson({
            type:     'control_response',
            response: {
              subtype:    'success',
              request_id: req.requestId,
              response:   { behavior: 'deny', message: 'Interrupted by user' },
            },
          });
        } catch {
          // Ignore write failures if process already closed.
        }
        this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
          requestId: req.requestId,
          cancelled: true,
        });
      }
    }

    const active = this._activeTurn;

    if (active && !active.stopping) {
      // Stopped while its write was still on the way: it was sent, so its start comes before its end.
      this.turnHanded(active);
      active.stopping = true;
      try {
        this._writeJson({ type: 'control_request', request_id: `stop-${ crypto.randomBytes(4).toString('hex') }`, request: { subtype: 'interrupt' } });
        active.stopTimer = setTimeout(() => this._stopHere(active), this.stopGraceMs);
        active.stopTimer.unref?.();
      } catch {
        this._stopHere(active);
      }
    } else if (!active && open.length > 0) {
      this.updateState({ phase: 'idle' });
    }

    return { interrupted: true };
  }

  /** A Stop claude did not answer: SIGINT, and the turn ended here. What claude says after it lands on this turn. */
  _stopHere(active) {
    if (this._activeTurn !== active) {
      return;
    }
    try {
      this.proc?.kill?.('SIGINT');
    } catch {
      // Already gone: its exit is on the way.
    }
    this._endStopped(active);
  }

  /** The stopped turn's end: cancelled, its running tools with it, and the chat idle (or on its next open request). */
  _endStopped(active) {
    clearTimeout(active.stopTimer);
    if (this._activeTurn === active) {
      this._activeTurn = null;
    }
    const turn = active.assistantTurn;

    settleToolCalls(turn, 'cancelled');
    turn.status = 'cancelled';
    turn.stopReason = 'cancelled';
    delete turn._streamedText;
    delete turn._streamedThought;
    delete turn._needsSeparator;
    delete turn._needsThoughtSeparator;

    this.updateState({ phase: this._exited ? 'gone' : (this.state.activeRequests[0]?.kind || this._betweenTurns()), turnId: null });
    this.emitEvent(ADAPTER_EVENT_TYPES.TURN_END, {
      turnId:     active.turnId,
      stopReason: 'cancelled',
      text:       turn.text,
    });
    active.resolve({
      queued:     false,
      turnId:     active.turnId,
      stopReason: 'cancelled',
      text:       turn.text,
      state:      this.snapshot(),
    });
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
    const denied = decision === 'deny' || decision === 'cancel' || decision === 'reject' || decision?.cancelled === true || decision?.behavior === 'deny';
    const payload = denied
      ? { behavior: 'deny', message: decision?.message || 'Denied by user' }
      : {
        behavior:     'allow',
        ...(decision?.updatedInput ? { updatedInput: decision.updatedInput } : {}),
        ...(typeof decision === 'string' ? { optionId: decision } : (decision?.optionId ? { optionId: decision.optionId } : {})),
      };

    this._writeJson({
      type:     'control_response',
      response: {
        subtype:    'success',
        request_id: key,
        response:   payload,
      },
    });

    const remaining = this.state.activeRequests.filter((r) => r.requestId !== key);
    const nextPhase = remaining.length > 0
      ? remaining[0].kind
      : (this._activeTurn ? 'working' : 'idle');

    this.updateState({ activeRequests: remaining, phase: nextPhase });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
      requestId: key,
      kind:      req.kind,
      result:    payload,
    });

    return { requestId: key, result: payload };
  }

  /**
   * Answer a pending structured user-input request by its exact `requestId`.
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
    const byQuestion = claudeAnswers(req.questions, answers);
    // claude checks the input it is given back against the tool's own: the questions as asked, with the answers.
    const input = req.toolCall?.rawInput && typeof req.toolCall.rawInput === 'object' ? req.toolCall.rawInput : {};
    const payload = {
      behavior:     'allow',
      updatedInput: { ...(Array.isArray(req.questions) && req.questions.length ? { questions: req.questions } : {}), ...input, answers: byQuestion },
      answers:      byQuestion,
    };

    this._writeJson({
      type:     'control_response',
      response: {
        subtype:    'success',
        request_id: key,
        response:   payload,
      },
    });

    const remaining = this.state.activeRequests.filter((r) => r.requestId !== key);
    const nextPhase = remaining.length > 0
      ? remaining[0].kind
      : (this._activeTurn ? 'working' : 'idle');

    this.updateState({ activeRequests: remaining, phase: nextPhase });
    this.emitEvent(ADAPTER_EVENT_TYPES.REQUEST_RESOLVED, {
      requestId: key,
      kind:      req.kind,
      result:    payload,
    });

    return { requestId: key, result: payload };
  }

  /**
   * Pause the Claude stream-json subprocess cleanly for Chat -> Terminal tmux hand-off.
   * Ends stdin and waits for child exit so `claude --resume <sessionId>` in tmux never collides.
   */
  async pause() {
    if (this.paused && this._exited) {
      return { paused: true, sessionId: this.state.sessionId };
    }
    await this._shutdown({ pause: true });
    this.paused = true;
    this.updateState({ phase: 'idle', activeRequests: [], turnId: null });

    return { paused: true, sessionId: this.state.sessionId };
  }

  /**
   * Permanently close the Claude stream-json subprocess and wait for clean exit.
   */
  async close(reason) {
    if (this.closed && this._exited) {
      return { closed: true, sessionId: this.state.sessionId };
    }
    await this._shutdown({ pause: false });
    this.closed = true;
    this.paused = false;
    this.closedAs(reason);

    return { closed: true, sessionId: this.state.sessionId };
  }

  async _shutdown({ pause }) {
    this._shuttingDown = true;
    this._notTaken();

    if (this._activeTurn) {
      const active = this._activeTurn;

      clearTimeout(active.stopTimer);
      this._activeTurn = null;
      if (!active.handed) {
        this.forgetTurns(active.userTurn, active.assistantTurn);
      }
      active.reject(new Error(pause ? 'Claude stream session paused' : 'Claude stream session closed'));
    }

    await this._terminateProcess();
    this.proc = null;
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
        // Ignore if already exited.
      }
      outcome = await waitWithTimeout(this.killGraceMs);
    }

    if (outcome === 'timeout' && !this._exited && typeof proc.kill === 'function') {
      try {
        proc.kill('SIGKILL');
      } catch {
        // Ignore if already exited.
      }
      await waitWithTimeout(500);
    }
  }

  _handleProcessExit(code, signal, err) {
    if (this._exited) {
      return;
    }
    this._exited = true;
    this._notTaken();
    this._agentsGone();
    if (this._resolveExit) {
      this._resolveExit({ code, signal, err });
      this._resolveExit = null;
    }

    const reason = err
      ? `Claude stream process error: ${ err.message }`
      : `Claude stream process exited (code=${ code ?? 'null' }, signal=${ signal ?? 'null' })`;

    // Gone before it answered: the start's to say (_startFailed), not a chat that went.
    if (this._ready) {
      this._ready.done(new Error(reason));

      return;
    }

    let notSent = null;

    if (this._activeTurn?.stopping) {
      // Gone while it was being stopped: stopped, and the chat is gone, said below.
      this._endStopped(this._activeTurn);
    } else if (this._activeTurn) {
      const active = this._activeTurn;

      this._activeTurn = null;
      // Gone mid-turn without a Stop (that is _endStopped's): said as a turn claude ended itself, with Continue (10045).
      active.assistantTurn.status = 'interrupted';
      // A crash mid-tool: its tool is over too (D's `kill`), cut off and not failed: no result and no error, which the
      // page draws "Interrupted" (chat-interrupted.mjs callEnded), as agy's. An error result keeps its red.
      settleToolCalls(active.assistantTurn, 'interrupted');
      // A claude that went before it had the turn never had it: the turn goes, as one whose write failed does.
      if (!active.handed) {
        this.forgetTurns(active.userTurn, active.assistantTurn);
      }
      if (active.handed || this._shuttingDown) {
        active.reject(new Error(reason));
      } else if (!active.retried) {
        // Once more, on a start of its own: still being sent, so nothing says the chat is gone.
        this._retryTurn(active, reason);

        return;
      } else {
        notSent = active;
      }
    }

    if (!this._shuttingDown) {
      const said = notSent ? this._notSent(notSent, reason) : reason;

      this.updateState({
        phase:          'gone',
        activeRequests: [],
        turnId:         null,
        error:          said,
      });
      if (!notSent) {
        this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, {
          error: reason, code, signal, failure: CLI_EXITED,
        });
      }
      this.emitEvent(ADAPTER_EVENT_TYPES.SESSION_CLOSED, { reason, code, signal });
    }
  }

  /** A turn claude exited before taking, sent again on a new start; not sent if that start does not take it either. */
  async _retryTurn(active, reason) {
    this.updateState({ phase: 'working', turnId: null });
    // Done with the claude that went: its `close`, still to come, is not the next one's, even when no next one starts.
    this.proc = null;
    let took = false;
    let result;

    try {
      await this.startSession({ ...this.opts, sessionId: this.state.sessionId || this.opts.sessionId || '', sentAgain: true });
      result = await this.sendTurn(active.userTurn.text, active.userTurn.attachments, {
        retried: true,
        handed:  (info) => {
          took = true;
          active.onHanded?.(info);
        },
      });
    } catch (err) {
      // Taken and then failed, or already said as not sent: as it is. Otherwise the new start never had it either.
      if (took || err?.code === NOT_SENT) {
        active.reject(err);

        return;
      }
      const said = this._notSent(active, err?.message || reason);

      // Gone until something starts it again, whether or not a claude came up.
      this._exited = true;
      this.updateState({ phase: 'gone', turnId: null, error: said });

      return;
    }
    active.resolve(result);
  }

  /** A turn claude never took, twice: rejected with NOT_SENT, said on the chat as not sent. Returns what it says. */
  _notSent(active, why) {
    const said = `The message was not sent: Claude exited before taking it (${ why }).`;

    this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { turnId: active.turnId, error: said, failure: NOT_SENT });
    active.reject(Object.assign(new Error(said), { code: NOT_SENT }));

    return said;
  }
}
