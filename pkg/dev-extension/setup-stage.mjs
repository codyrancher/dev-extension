// A workspace's setup stage (onboarding P4, design 4.3, R21): its steps in a person's words, the one being done, a
// measured estimate for the whole, and that the person can close it; a step past twice its usual time says so. From
// dev-api's setup record (dev-api/workspace-setup.mjs: `step`, `state`, `done` step -> ISO, `requestedAt`,
// `finishedAt`, `error`). Pure, for node tests; components/WorkspaceSetupStage.vue draws it.

import { formatSpacedDuration } from './time-format.mjs';
import { updateWords, RAW_WORDS } from './chat-state.mjs';

/**
 * Words written for logs and agents, never for the page (CC-5): dev-api's UP-0 (`Workbench is updating. … until 14:05
 * UTC at the latest.`), and any error with a clock time in UTC, which is not the person's time and is drawn as a quote.
 */
const NOT_FOR_THE_PAGE = /^Workbench is updating\b|\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:UTC|GMT|Z)\b/i;

/**
 * The setup note while a first message waits on agents-api with no known end (UP-3n): a rollout, a refused connection.
 * W5 keeps the message on the setup (`pending`), which sends it by itself; a hold has its own words (UP-3). The agent is
 * the message's, else the CLI the caller says is the person's default.
 */
export function firstWaitsWords(setup, cli = '') {
  const pending = Array.isArray(setup?.pending) ? setup.pending : [];
  const which = pending.find((p) => p?.cli)?.cli || cli;

  return `waiting for ${ which === 'agy' ? 'Antigravity' : 'Claude' } to be ready, then the first message sends by itself`;
}

/** dev-api's steps, grouped into the four a person is shown. */
export const SETUP_STAGE_ROWS = [
  { id: 'make', steps: ['bundle', 'namespace'] },
  { id: 'checkout', steps: ['pod'] },
  { id: 'prepare', steps: ['prepare'] },
  { id: 'start', steps: ['conversation', 'delivered'] },
];

/**
 * What each row usually takes, in seconds, until this Rancher has finished setups of its own: a first checkout of
 * rancher/dashboard on a fresh node, which is what a new Rancher's first fix is (the fresh-install test, 2026-12-01:
 * made in 3 s, checked out with its dependencies installed in 2 min 50 s, request to first message 2 min 57 s). The
 * agent's two rows are the mock repository's (2026-11-29). The whole is their sum, about 3 minutes; the mock
 * repository's 40 seconds promised a fresh node's first setup a quarter of its time and offered Retry at 44 s (W4).
 */
export const SETUP_STAGE_USUAL = {
  make: 3, checkout: 170, prepare: 9, start: 6,
};

/** How many finished setups of the same repository the estimate is the median of. */
export const SETUP_STAGE_HISTORY = 5;

const SETUP_STAGE_ALL = SETUP_STAGE_ROWS.flatMap((r) => r.steps);

function setupStageMedian(list) {
  const sorted = [...list].sort((a, b) => a - b);

  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : 0;
}

/** "About 40 seconds", "About 1 minute", "About 3 minutes": what the stage and First steps both say. */
export function setupStageEstimate(seconds) {
  const s = Math.max(1, Number(seconds) || 0);

  if (s < 55) {
    return `About ${ Math.max(10, Math.round(s / 10) * 10) } seconds`;
  }
  const min = Math.round(s / 60);

  return min <= 1 ? 'About 1 minute' : `About ${ min } minutes`;
}

/** "1 min 40 s", "35 s". */
export function setupStageDuration(seconds) {
  return formatSpacedDuration((Number(seconds) || 0) * 1000, { capMinutes: Infinity });
}

/** When each row ended in a finished setup, in seconds from its start, or null for a row it has no time for. */
function setupStageRowTimes(record) {
  const t0 = Date.parse(record?.requestedAt || '');
  const done = record?.done || {};

  if (!Number.isFinite(t0)) {
    return null;
  }
  let from = t0;

  return SETUP_STAGE_ROWS.map((row) => {
    const end = Math.max(...row.steps.map((s) => Date.parse(done[s] || '') || 0));

    if (!end) {
      return null;
    }
    const took = (end - from) / 1000;

    from = end;

    return took;
  });
}

/**
 * What each row and the whole usually take on this Rancher: the median of the last SETUP_STAGE_HISTORY finished
 * setups of `repo`, row by row; the shipped measurement for anything with no history.
 */
export function setupStageUsual(history = [], repo = '') {
  const same = (history || [])
    .filter((r) => r && r.state === 'done' && r.finishedAt && (!repo || String(r.repo || '').toLowerCase() === String(repo).toLowerCase()))
    .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))
    .slice(0, SETUP_STAGE_HISTORY)
    .map(setupStageRowTimes)
    .filter(Boolean);
  const usual = {};

  SETUP_STAGE_ROWS.forEach((row, i) => {
    const times = same.map((t) => t[i]).filter((t) => Number.isFinite(t) && t >= 0);

    usual[row.id] = times.length ? Math.max(1, setupStageMedian(times)) : SETUP_STAGE_USUAL[row.id];
  });

  return { rows: usual, total: Object.values(usual).reduce((a, b) => a + b, 0), measured: same.length };
}

function setupStageLabel(id, repo) {
  return {
    make:     'Make the workspace',
    checkout: `Check out ${ repo || 'the repository' } and install its dependencies`,
    prepare:  'Prepare the agent',
    start:    'Start the agent',
  }[id];
}

/** What a failed step could not do, after "Dev could not". */
function setupStageFailed(id, repo) {
  return {
    make:     'make the workspace',
    checkout: `check out ${ repo || 'the repository' } and install its dependencies`,
    prepare:  'prepare the agent',
    start:    'start the agent',
  }[id];
}

/**
 * The stage: `{ heading, line, rows: [{ id, label, state, time }], estimate, slow, problem, retry }`, or null once
 * setup is done. `kind` is the work (`fix`, `review`), for what Next up will show; `history` every setup the page
 * knows, for the estimate.
 */
export function setupStageView(record, {
  repo = '', kind = 'fix', history = [], now = Date.now(), cli = '',
} = {}) {
  if (!record || record.state === 'done') {
    return null;
  }
  const usual = setupStageUsual(history, repo || record.repo);
  const t0 = Date.parse(record.requestedAt || '') || Number(now);
  const done = record.done || {};
  const current = SETUP_STAGE_ROWS.findIndex((row) => row.steps.includes(record.step));
  const failed = record.state === 'failed';
  const waiting = record.state === 'waiting';
  // A step waiting on a held restart (CC-5): it goes on by itself, by `until` at the latest. Said in the person's own
  // time (UP-2 waiting, UP-3 working) from `busy` and `until` alone, never as slow, and never dev-api's words.
  const held = record.held && typeof record.held === 'object' ? record.held : null;
  const quote = NOT_FOR_THE_PAGE.test(String(record.error || '')) ? '' : String(record.error || '').slice(0, 400);
  // First messages the setup keeps for agents-api (W5). Their wait is timed from when the first was kept: a finished
  // workspace's setup taken back to its conversation step would otherwise be slow from the moment it opens.
  const pending = Array.isArray(record.pending) ? record.pending : [];
  const keptAt = Math.min(...pending.map((p) => Date.parse(p?.at || '')));
  // While dev-api is still giving one (its `until`, the give's own patience), the step is not slow: it is trying by itself.
  const patient = Number(now) < Math.max(...pending.map((p) => Date.parse(p?.until || '')).filter(Number.isFinite));
  // A stopped setup's clock freezes where it stopped rather than ticking up for hours after it failed.
  const endAt = failed ? (Date.parse(record.finishedAt || record.updatedAt || '') || Number(now)) : Number(now);
  let from = t0;
  let slow = false;
  const rows = SETUP_STAGE_ROWS.map((row, i) => {
    const end = Math.max(...row.steps.map((s) => Date.parse(done[s] || '') || 0));
    const label = setupStageLabel(row.id, repo || record.repo);

    if (i < current || (end && i !== current)) {
      const took = end ? (end - from) / 1000 : 0;

      from = end || from;

      return {
        id: row.id, label, state: 'ok', time: end ? setupStageDuration(took) : '',
      };
    }
    if (i === current) {
      const elapsed = Math.max(0, (endAt - (Number.isFinite(keptAt) ? Math.max(from, keptAt) : from)) / 1000);

      slow = !failed && !waiting && !held && !patient && elapsed > 2 * usual.rows[row.id];

      return {
        id:    row.id,
        label,
        state: failed ? 'error' : (waiting || slow ? 'warn' : 'running'),
        time:  slow ? `Taking longer than usual · ${ setupStageDuration(elapsed) }` : setupStageDuration(elapsed),
      };
    }

    return {
      id: row.id, label, state: 'idle', time: '',
    };
  });
  const after = kind === 'review' ? 'when the findings are ready' : 'when your agent needs you or when the fix is ready';
  const estimate = setupStageEstimate(usual.total);
  const at = SETUP_STAGE_ROWS[current] || SETUP_STAGE_ROWS[0];
  // UP-3n: nothing gone wrong, and nothing to press; past twice the usual it is slow, with a Retry, as any step is. A hold
  // and a failure are said before it.
  const firstWaits = pending.length > 0 && !waiting && !slow;
  let problem = null;

  if (failed) {
    problem = { sentence: `Workbench could not ${ setupStageFailed(at.id, repo || record.repo) }.`, quote };
  } else if (waiting && (held || NOT_FOR_THE_PAGE.test(String(record.error || '')))) {
    problem = { sentence: updateWords('banner', held || {}), quote: '' };
  } else if (waiting) {
    problem = { sentence: 'Setup is waiting on something before it can go on.', quote };
  } else if (quote && !held && !firstWaits && !RAW_WORDS.some((re) => re.test(quote))) {
    // A step that failed and is tried again stays working. dev-api's sentence says why (D20: a first message the agent
    // did not get) when it is written for a person; anything raw is left out, as the chat leaves it out (M6).
    problem = { sentence: quote, quote: '' };
  }
  let line = `${ slow ? 'This is taking longer than usual.' : `${ estimate }.` } You can close this. Next up shows it ${ after }.`;

  if (failed) {
    line = 'Setup stopped. Retry it, or open a terminal to look.';
  } else if (held && !waiting) {
    line = `Setting up: ${ updateWords('note', held) }. You can close this. Next up shows it ${ after }.`;
  } else if (firstWaits) {
    line = `Setting up: ${ firstWaitsWords(record, cli) }. You can close this. Next up shows it ${ after }.`;
  }

  return {
    heading:  'Setting up the workspace',
    line,
    rows,
    estimate,
    slow,
    problem,
    // Held is a wait with an end UP-2 says, not a step that went wrong: nothing to retry until it is over.
    retry:    failed || (waiting && !held) || slow,
    measured: usual.measured,
    elapsed:  Math.max(0, Math.round((endAt - t0) / 1000)),
    all:      SETUP_STAGE_ALL,
  };
}
