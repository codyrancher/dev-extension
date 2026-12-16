/**
 * How a structured chat's claude connects (spec v2, 2026-12-15): the rules claude-session.sh keeps for a pane, kept
 * for ClaudeStreamAdapter (stream-json), which runs claude with no pane and no session script around it.
 *
 * Each conversation keeps the connection it started on. Its record is `<sessions>/<id>.connection`, beside its `.id`,
 * and claude-platform-env.mjs reads it, or the cluster's choice at a fresh start, exactly as it does for the pane
 * loop: run as a process of its own, `node claude-platform-env.mjs <record> <fresh>`, as the pane's user, and its
 * answer read through a pipe, so the key is an argument of nothing and is written nowhere. The three variables reach
 * claude in its own process environment alone; a login conversation is given none of them, inherited ones included.
 * An AWS conversation whose key or settings are gone does not start, and says why in the pane loop's words; it never
 * falls back to the login. Nothing here writes settings.json, which every conversation shares.
 *
 * The adapter also keeps claude's session id in `<id>.id`, where the pane loop keeps it, so a structured chat that has
 * begun is begun for both: the Terminal resumes its transcript on its connection, a fork finds the transcript to
 * copy, and a later start of either kind is a resume rather than a fresh start that would read the choice again.
 *
 * Node builtins only: runs from the agent pod's /seed, beside claude-stream-adapter.mjs and claude-platform-env.mjs.
 * tests/claude-stream-connection.test.mjs runs it with the real adapter and helper against stand-ins.
 */
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTER_EVENT_TYPES } from './provider-adapter.mjs';

/** What claude-session.sh exports around claude for an AWS conversation, and takes away for every other. */
export const CONNECTION_VARS = Object.freeze(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']);

/** claude-session.sh's words for an AWS conversation whose helper said nothing it could use. */
export const CONNECTION_UNREAD = 'it started on Claude Platform on AWS, and its connection could not be read';

/** Longer than the helper's two kubectl reads at their 20 s each; past it the helper has said nothing. */
const HELPER_MS = 60_000;
/** Its answer is four short lines; anything longer is not one. */
const HELPER_OUT_MAX = 16 * 1024;

/** The sentence a stopped conversation says, as the chat repeats the pane loop's `[claude cannot connect: ...]`. */
export function connectionStopText(why) {
  return `Claude cannot connect: ${ why }`;
}

/** `<sessions>/<id>.connection`, beside the conversation's `.id`, as claude-session.sh names it. */
export function connectionRecordPath(sessionsDir, id) {
  return path.join(sessionsDir, `${ id }.connection`);
}

/**
 * The helper's lines, read as claude-session.sh's resolve_connection reads them: `{ via: 'login' }`,
 * `{ via: 'aws', base, headers, token }` or `{ via: 'stop', why }`. A helper that said nothing leaves a login
 * conversation on the login and stops one recorded `aws` (`record` is the record's text, '' for none).
 */
export function connectionFromLines(lines, record = '') {
  const said = Array.isArray(lines) ? lines : [];

  switch (said[0] || '') {
  case 'aws': {
    const [, base = '', headers = '', token = ''] = said;

    return base && headers && token ? {
      via: 'aws', base, headers, token,
    } : { via: 'stop', why: CONNECTION_UNREAD };
  }
  case 'stop':
    return { via: 'stop', why: said[1] || '' };
  case 'login':
    return { via: 'login' };
  default:
    return record === 'aws' ? { via: 'stop', why: CONNECTION_UNREAD } : { via: 'login' };
  }
}

/** The environment claude starts with: `base` less the three variables, and for an AWS conversation with them. */
export function connectionEnv(base, conn) {
  const env = { ...(base || {}) };

  for (const name of CONNECTION_VARS) {
    delete env[name];
  }
  if (conn?.via === 'aws') {
    env.ANTHROPIC_BASE_URL = conn.base;
    env.ANTHROPIC_AUTH_TOKEN = conn.token;
    env.ANTHROPIC_CUSTOM_HEADERS = conn.headers;
  }

  return env;
}

/** The helper run and its stdout read through a pipe, and never logged; '' when it could not run or said too much. */
export function runConnectionHelper(argv, { env, timeoutMs = HELPER_MS, spawn = nodeSpawn } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child = null;
    let timer = null;
    const finish = (value) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(value);
      }
    };

    try {
      child = spawn(argv[0], argv.slice(1), { env, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return finish('');
    }
    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      finish('');
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.length > HELPER_OUT_MAX) {
        out = '';
        try {
          child.kill('SIGKILL');
        } catch {}
        finish('');
      }
    });
    child.on('error', () => finish(''));
    child.on('close', () => finish(out));
  });
}

function readTrimmed(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

/**
 * How conversation `id` connects now: claude-platform-env.mjs asked as the pane loop asks it, `fresh` when nothing of
 * the conversation has begun. `asPaneUser` wraps the helper's argv as the adapter's claude is wrapped; `env` is the
 * one claude would start with, which the helper runs in less the three variables.
 */
export async function streamConnection({
  sessionsDir, id, fresh, helper, node = process.execPath, asPaneUser = (argv) => argv, env = process.env, run = runConnectionHelper,
}) {
  if (!sessionsDir || !helper) {
    return { via: 'login' };
  }
  const record = connectionRecordPath(sessionsDir, id);
  const out = await run(asPaneUser([node, helper, record, fresh ? '1' : '0']), { env: connectionEnv(env, null) });
  let recorded = '';

  try {
    // As `$(cat record)` reads it: trailing newlines go, anything else is kept.
    recorded = fs.readFileSync(record, 'utf8').replace(/\n+$/, '');
  } catch {}

  return connectionFromLines(String(out || '').split('\n'), recorded);
}

/**
 * ClaudeStreamAdapter, connected as the pane loop connects claude. Every start, a first one, one after the Terminal
 * had it, or one after a pause, asks the helper again and spawns claude with the environment it says; a stop is the
 * start refused with its reason, in the snapshot's `status` and `error` and as the start's error, and claude is never
 * run. `deps`: `sessionsDir` when the attach gives none, `helper` (claude-platform-env.mjs's path), `node`,
 * `asPaneUser` when the attach gives none, `owner` ({ uid, gid } for the `.id` it writes as root) and `run`.
 */
export function claudeStreamConnected(Base, deps = {}) {
  return class ConnectedClaudeStreamAdapter extends Base {
    _connectionSessions(opts = {}) {
      return opts.sessionsDir || this.opts?.sessionsDir || deps.sessionsDir || '';
    }

    async startSession(opts = {}) {
      // Already running: the base answers with what it has, and nothing is asked again.
      if (this.proc && !this._exited && this.started && !this.paused) {
        return super.startSession(opts);
      }
      const sessionsDir = this._connectionSessions(opts);
      const base = opts.env || this.opts?.env || process.env;
      // claude-session.sh's `[ -s "$ID_FILE" ]`, and what this adapter already holds of the conversation.
      const begun = (sessionsDir && readTrimmed(path.join(sessionsDir, `${ this.id }.id`))) || opts.sessionId || this.opts?.sessionId || this.state.sessionId;
      const conn = await streamConnection({
        sessionsDir,
        id:         this.id,
        fresh:      !begun,
        helper:     deps.helper,
        node:       deps.node,
        asPaneUser: opts.asPaneUser || this.opts?.asPaneUser || deps.asPaneUser,
        env:        base,
        run:        deps.run,
      });

      if (conn.via === 'stop') {
        const why = connectionStopText(conn.why);

        this.state.status = why;
        this.updateState({
          phase: 'gone', error: why, activeRequests: [], turnId: null,
        });
        this.emitEvent(ADAPTER_EVENT_TYPES.ERROR, { error: why });
        throw new Error(why);
      }
      delete this.state.status;

      return super.startSession({ ...opts, env: connectionEnv(base, conn) });
    }

    updateState(patch = {}, broadcast = true) {
      super.updateState(patch, broadcast);
      if (patch.sessionId) {
        this._keepSessionId(String(patch.sessionId));
      }
    }

    /** claude's session id into `<id>.id`, as the pane loop records its transcript; once per id, never while it stops. */
    _keepSessionId(sessionId) {
      const sessionsDir = this._connectionSessions();

      if (!sessionsDir || this.closed || this._shuttingDown || !/^[A-Za-z0-9-]{8,80}$/.test(sessionId) || this._keptSessionId === sessionId) {
        return;
      }
      const file = path.join(sessionsDir, `${ this.id }.id`);

      if (readTrimmed(file) === sessionId) {
        this._keptSessionId = sessionId;

        return;
      }
      const tmp = `${ file }.${ process.pid }.tmp`;

      try {
        fs.writeFileSync(tmp, `${ sessionId }\n`);
        if (deps.owner) {
          try {
            fs.chownSync(tmp, deps.owner.uid, deps.owner.gid);
          } catch {}
        }
        fs.renameSync(tmp, file);
        this._keptSessionId = sessionId;
      } catch {
        try {
          fs.unlinkSync(tmp);
        } catch {}
      }
    }
  };
}
