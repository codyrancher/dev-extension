// Claude Code's update line in the chat, and restarting Claude onto the version it installed (2026-12-05).
//
// The CLI updates itself on disk and keeps running the version it started as, and says so by its composer:
// "✔ Update installed · /restart to apply" (chat-dialog.mjs, paneNotices). The chat drew that as one quiet sentence
// among the messages, and the person asked for it to stand out, with a way to restart from the chat. This module is
// the line's words, the restart's rules and its steps; chat-conversation.ts runs the restart and ChatPane draws it.
//
// The restart is Workbench's own, rest and start (sessions.sh rest, shell.sh start), and not the CLI's /restart.
// /restart (read in the 2.1.337 binary) saves the session and runs the installed CLI with `--resume <this session>`
// as a child of itself (spawnSync, the terminal inherited), and the old process stays in memory until that child
// exits, ignoring SIGTERM, SIGINT and SIGHUP. The session id survives, but the pane's direct child is then that
// parked parent: claude-credentials.mjs's reconnect, which puts a new login into a running conversation by
// signalling the pane's children, would signal it and nothing would happen. A rest ends the pane, and the start
// runs claude-session.sh again, which resumes the conversation it recorded (`<session>.id`) by id with whatever
// `claude` is now, so the same conversation comes back on the new version with its own launch options.
//
// Pure and importless: node tests load it as it is.

/** Every sentence and label the line can show, in one place. */
export const RESTART_WORDS = {
  installed:    'Claude Code updated. Restart to use the new version.',
  elsewhere:    'Claude Code updated. It runs the new version the next time it starts.',
  queued:       'Claude restarts on the new version when it\'s done.',
  restarting:   'Restarting Claude…',
  failed:       'Claude didn\'t restart.',
  notBack:      'Claude didn\'t come back within two minutes. Open the terminal to see why.',
  updateFailed: 'Claude Code couldn\'t update itself. It keeps running this version.',
};

export const RESTART_LABELS = {
  now:      'Restart Claude',
  whenDone: 'Restart when done',
  cancel:   'Cancel',
  again:    'Try again',
};

/** How long a restart may take, from the press to a read of the pane running again, before the line says it did not come back. */
export const RESTART_BACK_MS = 120_000;

/** How long a conversation has to have been idle, with nothing a restart would drop, before a restart asked for "when done" runs. */
export const RESTART_SETTLE_MS = 3_000;

/** No restart: what the step goes back to. */
export const RESTART_NONE = Object.freeze({
  step: '', at: 0, readyAt: 0, error: '',
});

/** The phases a restart would cut off: a turn running, or one waiting on an answer. */
export function inTurn(phase) {
  return phase === 'working' || phase === 'question' || phase === 'waiting';
}

/**
 * The update the line is about, from this read and the last.
 *
 * The CLI draws its update line beside its composer, so a dialog over the composer (a permission prompt, a question)
 * hides it for as long as it is up: what was seen is kept then, and the line does not come and go with every prompt.
 * A screen with its composer drawn and no update line says there is none, which is also how a restart made from the
 * terminal takes the line away. A pane that is not running has nothing to restart.
 *
 * @param {''|'installed'|'failed'} was
 * @param {{ update: string, composer: boolean, phase: string }} now
 * @returns {''|'installed'|'failed'}
 */
export function latchUpdate(was, { update, composer, phase }) {
  if (phase === 'absent' || phase === 'gone') {
    return '';
  }
  if (update === 'installed' || update === 'failed') {
    return update;
  }

  return composer ? '' : (was || '');
}

/**
 * What restarting now would drop, as phrases for a question: messages not yet in the conversation (the CLI's own
 * queue, and what the chat sent that the transcript has not recorded), background work still running, and words
 * typed into the terminal's own message box.
 *
 * @param {{ queued?: number, pending?: number, tasks?: number, draft?: string }} held
 * @returns {string[]}
 */
export function restartDrops({
  queued = 0, pending = 0, tasks = 0, draft = '',
} = {}) {
  const out = [];
  const messages = (Number(queued) || 0) + (Number(pending) || 0);
  const running = Number(tasks) || 0;

  if (messages) {
    out.push(messages === 1 ? 'a message that hasn\'t reached Claude yet' : `${ messages } messages that haven't reached Claude yet`);
  }
  if (running) {
    out.push(running === 1 ? 'a background task that is still running' : `${ running } background tasks that are still running`);
  }
  if (String(draft || '').trim()) {
    out.push('the text typed in the terminal\'s message box');
  }

  return out;
}

/**
 * The question asked before a restart that would drop something, in askQuestion's shape; null when nothing would be,
 * and the restart runs on the press.
 *
 * @param {string[]} drops
 */
export function restartQuestion(drops) {
  if (!drops?.length) {
    return null;
  }
  const list = drops.length === 1 ? drops[0] : `${ drops.slice(0, -1).join(', ') } and ${ drops[drops.length - 1] }`;

  return {
    title:        'Restart Claude now?',
    message:      `Restarting now drops ${ list }. The conversation itself is kept.`,
    confirmLabel: 'Restart now',
    cancelLabel:  'Not now',
    danger:       true,
  };
}

/**
 * Whether a restart asked for "when done" may run now: the conversation idle (not in a turn, not waiting on an answer,
 * not signing in, and running at all), no dialog on its screen, nothing a restart would drop, and all of that for
 * RESTART_SETTLE_MS, so the moment between a turn's end and the CLI sending the next queued message is not taken for
 * the end of the work.
 *
 * @param {{ phase: string, dialog: boolean, drops: string[], quietFor: number }} now
 */
export function restartMayRun({
  phase, dialog, drops, quietFor,
}) {
  return phase === 'idle' && !dialog && !drops?.length && (Number(quietFor) || 0) >= RESTART_SETTLE_MS;
}

/**
 * The restart's next step, from what the conversation is doing now.
 *
 *   queued      dropped when the pane stops running by itself: its next start runs the new version anyway
 *   restarting  over once a read lands after the pane said it was ready and shows it running; failed with
 *               RESTART_WORDS.notBack when that has not happened within RESTART_BACK_MS of the press
 *   failed      cleared once the pane is running with no update to restart for
 *
 * @param {{ step: string, at: number, readyAt: number, error: string }} restart
 * @param {{ phase: string, update: string, readAt: number, now: number }} seen
 */
export function restartAdvance(restart, {
  phase, update, readAt, now,
}) {
  const running = !!phase && phase !== 'absent' && phase !== 'gone';

  if (restart.step === 'queued' && !running && phase) {
    return RESTART_NONE;
  }
  if (restart.step === 'restarting') {
    if (restart.readyAt && readAt > restart.readyAt && running) {
      return RESTART_NONE;
    }
    if (now - restart.at > RESTART_BACK_MS) {
      return {
        step: 'failed', at: now, readyAt: 0, error: RESTART_WORDS.notBack,
      };
    }
  }
  if (restart.step === 'failed' && running && !update) {
    return RESTART_NONE;
  }

  return restart;
}

/**
 * One look at the conversation, on each read and tick: the update seen, the restart's next step, since when nothing a
 * queued restart waits on has been true (0 while something is), and whether that restart runs now, or when to look
 * again because it is quiet but not yet for RESTART_SETTLE_MS.
 *
 * @param {{ updateSeen: string, restart: object, quietSince: number }} held
 * @param {{ update: string, composer: boolean, phase: string, dialog: boolean, drops: string[], readAt: number, now: number }} seen
 * @returns {{ updateSeen: string, restart: object, quietSince: number, run: boolean, recheckIn: number }}
 */
export function restartLook({ updateSeen, restart, quietSince }, {
  update, composer, phase, dialog, drops, readAt, now,
}) {
  const latched = latchUpdate(updateSeen, { update, composer, phase });
  const next = restartAdvance(restart, {
    phase, update: latched, readAt, now,
  });

  if (next.step !== 'queued') {
    return {
      updateSeen: latched, restart: next, quietSince: 0, run: false, recheckIn: 0,
    };
  }
  const quiet = phase === 'idle' && !dialog && !drops?.length;
  const since = quiet ? (quietSince || now) : 0;
  const run = restartMayRun({
    phase, dialog, drops, quietFor: since ? now - since : 0,
  });

  return {
    updateSeen: latched, restart: next, quietSince: since, run, recheckIn: quiet && !run ? Math.max(250, RESTART_SETTLE_MS - (now - since)) : 0,
  };
}

/**
 * The line: null for none, else its tone (`info` or `attention`, the soft status palette's), its icon, its sentence
 * and its one action (`now`, `whenDone`, `cancel`, `again`, or '' for none) with that action's label.
 *
 * @param {{ update: string, step: string, error?: string, phase: string, canRestart: boolean }} now
 */
export function updateLine({
  update, step, error = '', phase, canRestart,
}) {
  const line = (tone, icon, text, action = '', spin = false) => ({
    tone, icon, spin, text, action, label: RESTART_LABELS[action] || '',
  });

  if (step === 'restarting') {
    return line('info', 'icon-spinner', RESTART_WORDS.restarting, '', true);
  }
  if (step === 'failed') {
    return line('attention', 'icon-warning', error || RESTART_WORDS.failed, canRestart ? 'again' : '');
  }
  if (step === 'queued') {
    return line('info', 'icon-info-circle', RESTART_WORDS.queued, 'cancel');
  }
  if (update === 'failed') {
    return line('attention', 'icon-warning', RESTART_WORDS.updateFailed);
  }
  if (update === 'installed') {
    return canRestart
      ? line('info', 'icon-info-circle', RESTART_WORDS.installed, inTurn(phase) ? 'whenDone' : 'now')
      : line('info', 'icon-info-circle', RESTART_WORDS.elsewhere);
  }

  return null;
}

/** A failed restart's sentence: what the call said, as the second half of one. */
export function restartFailure(message) {
  const why = String(message || '').replace(/\s+/g, ' ').trim().replace(/\.+$/, '');

  return why ? `${ RESTART_WORDS.failed.replace(/\.$/, '') }: ${ why.slice(0, 200) }.` : RESTART_WORDS.failed;
}
