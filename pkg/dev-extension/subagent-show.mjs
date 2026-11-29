/**
 * The status line's words for the work running beside a conversation (workspace-roomier.md §4), kept out of
 * subagents.mjs, which the agent seed carries.
 *
 * The line itself says one state word and nothing else, so it is the same length whatever is running and
 * nothing beside it moves while the person scrolls on a phone (the person, 2026-11-28). The counts are in
 * what Show opens and in Show's name.
 */
import { elapsedText, isLive } from './subagents.mjs';

/** The longest word the line says: its slot keeps this width, so Show never moves when the word changes. */
export const STRIP_STATE_RESERVE = 'Working';

/**
 * The one working indicator's label for the conversation and all of its subagents:
 * `Working for 2m 04s` when a start timestamp is known, else `Working`.
 *
 * @param {object} [opts]
 * @param {string} [opts.since] When the main turn began (ISO string).
 * @param {{ state?: string, runFrom?: string, startedAt?: string }[]} [opts.rows] Subagent/task rows.
 * @param {number} [opts.now] Current epoch ms.
 * @returns {string}
 */
export function workingLabel({ since = '', rows = [], now = Date.now() } = {}) {
  let startMs = since ? Date.parse(since) || 0 : 0;

  if (!startMs && Array.isArray(rows)) {
    for (const r of rows) {
      if (r && isLive(r)) {
        const at = Date.parse(r.runFrom || r.startedAt || '') || 0;

        if (at && (!startMs || at < startMs)) {
          startMs = at;
        }
      }
    }
  }

  return startMs > 0 && now >= startMs ? `Working for ${ elapsedText(now - startMs) }` : 'Working';
}

/** "subagents" while every row is one, else "tasks": background shells and Monitors are among them. */
function stripNoun(list, n) {
  return `${ list.every((r) => r?.kind === 'agent') ? 'subagent' : 'task' }${ n === 1 ? '' : 's' }`;
}

/** What each state counts, in the order a person wants them: going, asking for them, broken, finished. */
function stripCountParts(list) {
  const n = (...states) => list.filter((r) => states.includes(r?.state)).length;
  const working = n('working', 'starting');
  const waiting = n('waiting');
  const failed = n('failed');
  const done = n('done');
  const stopped = n('stopped');

  if (list.length && done === list.length) {
    return ['all done'];
  }

  return [
    working && `${ working } working`,
    waiting && `${ waiting } ${ waiting === 1 ? 'needs' : 'need' } you`,
    failed && `${ failed } failed`,
    done && `${ done } done`,
    stopped && `${ stopped } stopped`,
  ].filter(Boolean);
}

/**
 * The line's one word: "Working" while any of it is still going (a subagent asking for the person is still
 * going), else "Done". With the icon and tone the list's rows use for the same states.
 *
 * @param {{ state?: string }[]} rows
 * @returns {{ word: string, live: boolean, icon: string, tone: string, spin: boolean }}
 */
export function stripState(rows) {
  const list = Array.isArray(rows) ? rows : [];

  return list.some((r) => r && isLive(r)) ? { word: 'Working', live: true, icon: 'icon-spinner', tone: 'working', spin: true } : { word: 'Done', live: false, icon: 'icon-checkmark', tone: 'muted', spin: false };
}

/**
 * The counts the line leaves to its list, as the list's first line: "6 tasks · 2 working · 1 needs you · 3 done",
 * or "4 subagents · all done".
 *
 * @param {{ kind?: string, state?: string }[]} rows
 * @returns {string}
 */
export function stripCounts(rows) {
  const list = Array.isArray(rows) ? rows : [];

  return [`${ list.length } ${ stripNoun(list, list.length) }`, ...stripCountParts(list)].join(' · ');
}

/**
 * Show's name, for what it opens and what the line no longer says: "Show the 6 tasks, 2 working, 3 done", or
 * "Show the 2 subagents, all done"; "Hide the subagents" once open.
 *
 * @param {{ kind?: string, state?: string }[]} rows
 * @param {boolean} open
 * @returns {string}
 */
export function showLabel(rows, open) {
  const list = Array.isArray(rows) ? rows : [];

  if (open) {
    return `Hide the ${ stripNoun(list, 2) }`;
  }

  return [`Show the ${ list.length } ${ stripNoun(list, list.length) }`, ...stripCountParts(list)].join(', ');
}
