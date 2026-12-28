// My Work and what waits in line for room on this Rancher (designs/capacity): which cards' work that is, and how long what
// a press was answered is gone by. What is said of it is room-words.mjs's, and the reading is room.ts's. Pure, for
// tests/work-in-line.test.mjs.
//
// `capacity` is the last reading, or null while there is none to go by: then only a press's own answer is known, and
// nothing else on the page changes.
import { faceRuleOf } from '../next-up.mjs';

/** The kinds of entry a card's work can be. A tool and an automation's run have no card. */
const WORK = ['workspace', 'start', 'agent'];

/** A reading older than the press does not have it yet: this long, what the press was answered stands. */
export const PRESS_STANDS_MS = 60_000;

const endedOf = (held, capacity) => (capacity?.ended || []).find((entry) => entry.id === held?.line?.id) || null;

/** What a press put in line (`held`, `{ line, at }`), as it is now, or null once it has left the line. */
export function pressedLine(held, capacity, now = Date.now()) {
  if (!held?.line || !capacity) {
    return held?.line || null;
  }
  const line = (capacity.line || []).find((one) => one.id === held.line.id);

  if (line || endedOf(held, capacity)) {
    return line || null;
  }

  return now - held.at < PRESS_STANDS_MS ? held.line : null;
}

/** Whether what a press put in line has started. */
export function pressStarted(held, capacity) {
  return endedOf(held, capacity)?.how === 'started';
}

/** Whether it is over without having started, so that its card is offered again. */
export function pressUndone(held, capacity, now = Date.now()) {
  return !!held?.line && !pressedLine(held, capacity, now) && !pressStarted(held, capacity);
}

/** The work that waits, by its workspace: the workspace's own entry before a conversation's in it, then by place. */
export function waitingWork(lines) {
  const out = new Map();

  for (const line of [...(lines || [])].sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent'))) {
    if (WORK.includes(line.kind) && line.workspace && !out.has(line.workspace)) {
      out.set(line.workspace, line);
    }
  }

  return out;
}

/**
 * Whether a card gives way to its work's row in In line: one that would start the same work again, one that says its agent
 * stopped, and, while the workspace itself waits, one in In progress (`moving`). What is the person's to do meanwhile (a
 * review to finish, a pull request to merge, another agent's question) stays.
 */
export function givesWay(item, line, { moving = false } = {}) {
  if (!line || item.task === 'workspace-merged') {
    return false;
  }
  if (item.conversation && item.conversation === line.conversation) {
    return true;
  }
  // Only a paused workspace being started was asked for no work: its feedback can still be read.
  const offers = faceRuleOf(line.kind === 'start' ? item : { ...item, workspace: '' }) === 'start';

  return offers || item.task === 'stalled' || (moving && line.kind !== 'agent');
}

/** The workspaces lately taken out of line before anything of them began, by name: no agent has been in them. */
export function neverBegun(capacity) {
  const last = new Map();

  for (const entry of capacity?.ended || []) {
    if (WORK.includes(entry.kind) && entry.workspace) {
      last.set(entry.workspace, entry);
    }
  }

  return [...last.values()].filter((entry) => entry.kind === 'workspace' && entry.how === 'taken-out').map((entry) => entry.workspace);
}
