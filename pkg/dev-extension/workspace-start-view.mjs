// What the workspace page says while a workspace starts (designs/workspace-start, 2026-12-09): the copy, the rows,
// the action and the prompt it leaves in a drawer conversation, for every state, as plain data that
// components/WorkspaceStart.vue draws. Pure, so each state's words are tested without Vue.
//
//   A  starting      four rows, the current one running with its time in the trail
//   B  slow          the current row warns; dev-api restarts it (or, with no dev-api route, the person may)
//   C  restarted     an info line above the rows, with the 12-hour clock time
//   D  cannot        a cause, the stuck row failed with the cluster's words, and "Ask the agent to fix it"; with no room
//                    for it only that, and Make room
//   E  server        one line above the rail while the dev server or the dependencies come up, and when stuck
//   F  waiting       the page cannot read the workspace
//   G  paused        "Start it"
//   H  no room       in line, or paused and not started because this Rancher is busy or full (room-words.mjs)
//
// The row's time is the status line's `trail`, which is aria-hidden, so a screen reader hears a row when its state
// changes and not every second.
import { startReading, startVerdict } from './workspace-start.mjs';
import { formatSpacedDuration } from './time-format.mjs';
import { roomSince, roomWorkspaceView } from './room-words.mjs';
import { identityQuoted } from './workspace-identity.mjs';
import { workspacePausedWords } from './workspace-paused.mjs';

/**
 * The four rows, in order. A label never changes with the state, so nothing jumps as the rows tick over. `cluster` is the
 * step as the cluster has it, for the agent that is asked to fix it.
 */
export const START_VIEW_ROWS = [
  { step: 'pod', label: 'Getting it ready', words: 'getting it ready', cluster: 'it has no pod yet' },
  { step: 'schedule', label: 'Finding a place for it', words: 'finding a place for it', cluster: 'its pod is on no node' },
  { step: 'images', label: 'Downloading what it needs', words: 'downloading what it needs', cluster: 'an image of its pod is not pulled' },
  { step: 'containers', label: 'Starting it', words: 'starting it', cluster: 'its containers do not run' },
];

/** Why it can't start, as the line under the heading says it. */
export const START_VIEW_CAUSES = {
  'stuck-twice': 'It got stuck twice, so Workbench stopped trying.',
  unplaced:      'This Rancher refused to run it.',
  image:         'Something it needs can\'t be downloaded.',
  crash:         'It keeps stopping as it starts.',
};

/**
 * The page reads every 2 s for the first 3 minutes of a start, then every 5 s, so a step shows within 5 s of the pod
 * reaching it (W1). Can't start, the dev server's wait and an unanswered read go on every 10 s.
 */
export const START_POLL_QUICK_MS = 2000;
export const START_POLL_SLOW_MS = 5000;
export const START_POLL_WAIT_MS = 10_000;
export const START_POLL_QUICK_FOR_MS = 3 * 60_000;

/** A start the page did not ask for counts as a first start this long after the workspace was made. */
const START_VIEW_FIRST_MS = 15 * 60_000;

/** The dev server's wait (E) is stuck past these, while the log's last line has stood still this long. */
export const START_SERVER_STUCK_MS = { devServer: 10 * 60_000, deps: 5 * 60_000, quiet: 2 * 60_000 };

/** F turns to a warning after this long with no answer. */
export const START_WAITING_LATE_MS = 5 * 60_000;

const ASK = { id: 'ask', label: 'Ask the agent to fix it' };

/** "4 s", "1 min 10 s", "12 min". */
export function startViewDuration(ms) {
  return formatSpacedDuration(ms);
}

/** "11:22 PM", in the browser's own time zone. Not toLocaleTimeString, whose space before PM differs between ICU versions. */
export function startViewClock(at) {
  const d = new Date(at);

  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const h = d.getHours();

  return `${ h % 12 || 12 }:${ String(d.getMinutes()).padStart(2, '0') } ${ h < 12 ? 'AM' : 'PM' }`;
}

/** A time dev-api answered as milliseconds or as an ISO string, in milliseconds; 0 for none. */
export function startViewMs(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const t = value ? Date.parse(value) : NaN;

  return Number.isFinite(t) ? t : 0;
}

/** The quote as one clause of a prompt: trimmed, and without the full stop the prompt adds. */
function clause(text) {
  return String(text || '').trim().replace(/[.\s]+$/, '');
}

/**
 * Whether the start card stands in for the rail: no pod yet, or (a roll: `rollout restart`, a template change) a pod
 * the page still remembers while the workspace isn't ready and the start reads `starting`, `slow` or `cannot`. The
 * remembered name is the old pod's, terminating, while the new one is in its init container; a `running` answer is
 * the dev server still compiling, which is E's line over the rail.
 */
export function startStandsIn({ pod = '', ready = 0, verdict = null } = {}) {
  if (!pod) {
    return true;
  }

  return !(ready > 0) && ['starting', 'slow', 'cannot'].includes(verdict?.state);
}

/** How long to wait before the next read of a start. */
export function startPollDelay({ from = 0, now = Date.now(), state = '' } = {}) {
  if (state === 'cannot' || state === 'server' || state === 'waiting') {
    return START_POLL_WAIT_MS;
  }

  return now - from < START_POLL_QUICK_FOR_MS ? START_POLL_QUICK_MS : START_POLL_SLOW_MS;
}

/**
 * The start as dev-api reads it (`ask`: GET /workspaces/<name>/start), or, when this dev-api has no such route (`ask`
 * answers null) or does not start this workspace (state 'unknown', a downstream one), from the pod and its events read
 * as the person (`pieces`: `{ pod, events, logTail }`), with no record: no automatic restart happens there, so the view
 * is told `fallback` and never says one does.
 */
export async function startRead({
  ask, pieces, replicas = 1, startedAt = 0, now = Date.now(),
}) {
  // A dev-api that failed to answer is read around, as one without the route is.
  const answer = await Promise.resolve().then(ask).catch(() => null);

  if (answer && answer.state && answer.state !== 'unknown') {
    const restarted = answer.restarted ? { at: startViewMs(answer.restarted.at), step: answer.restarted.step } : null;

    return {
      ...answer, since: startViewMs(answer.since), runningSince: startViewMs(answer.runningSince), restarted, fallback: false,
    };
  }
  const { pod = null, events = [], logTail = '' } = (await pieces()) || {};
  const reading = startReading({
    replicas, pod, events, startedAt, logTail, now,
  });

  return { ...startVerdict(reading, {}, now), fallback: true };
}

/**
 * The A line: why it is starting, the first that is true. `waitedAt` is when this page first saw it wait for room, 0 if
 * it never did; a page opened later cannot know, so the last line is true of every start.
 */
function startLine({ autoStarted, createdAt, waitedAt, now }) {
  const made = startViewMs(createdAt);
  // By when the wait began: one made a moment before has never run, however long it then waited.
  const first = made && (waitedAt || now) - made < START_VIEW_FIRST_MS ? 'Its first start downloads what it needs, so it can take a few minutes.' : '';

  if (waitedAt) {
    return ['There is room for it now.', autoStarted ? '' : first].filter(Boolean).join(' ');
  }
  if (autoStarted) {
    return 'It was paused. Opening it starts it again.';
  }

  return first || 'It wasn\'t running, so it\'s starting again.';
}

/** The four rows for a start at `step`, the current one in `current` with what goes under it. */
function startRows(step, current, { trail = '', quote = '', fix = '', images = null } = {}) {
  const at = Math.max(0, START_VIEW_ROWS.findIndex((r) => r.step === step));

  return START_VIEW_ROWS.map((row, i) => {
    if (i < at) {
      return { step: row.step, state: 'ok', label: row.label };
    }
    if (i > at) {
      return { step: row.step, state: 'idle', label: row.label };
    }
    const pulling = row.step === 'images' && current === 'running' && images?.pulling && images.total > 0;

    return {
      step:  row.step,
      state: current,
      label: pulling ? `${ row.label } · ${ Math.min(images.pulled, images.total) } of ${ images.total }` : row.label,
      trail,
      quote: current === 'warn' || current === 'error' ? quote : '',
      fix,
    };
  });
}

/**
 * The view of a start (A to D): `verdict` is startRead's; `refused` is `{ message }` when the start request itself
 * was refused. Answers `{ kind, heading, line, notice, rows, action, prompt }`; `action` is null when there is nothing
 * to do, else `{ face, menu, about }` for SetupAction. `canMake`: something here can be paused for it (roomCanPause).
 *
 * In all of these `title` is what the workspace is called in front of a person, and `name` what an agent looks it up by.
 */
export function startViewOfStart({
  name, title = name, verdict, refused = null, autoStarted = false, createdAt = '', waitedAt = 0, canMake = false, viewOnly = false, now = Date.now(),
}) {
  if (refused) {
    const message = clause(refused.message) || 'no reason given';

    return {
      kind:    'cannot',
      heading: `${ identityQuoted(title) } can't start`,
      line:    'Workbench couldn\'t start it.',
      notice:  '',
      rows:    startRows('pod', 'error', { quote: String(refused.message || '').trim() }),
      action:  { face: { id: 'retry', label: 'Try again' }, menu: [ASK], about: title },
      prompt:  `Workbench couldn't start workspace ${ name }: ${ message }. Find out why, fix it, and start it again.`,
    };
  }
  const v = verdict && ['starting', 'slow', 'cannot'].includes(verdict.state) ? verdict : { state: 'starting', step: 'pod', since: 0 };
  const since = startViewMs(v.since);
  const trail = since ? `· ${ startViewDuration(now - since) }` : '';
  const fallback = !!verdict?.fallback;
  const restarted = !fallback && v.restarted ? v.restarted : null;
  const stepWords = (step) => START_VIEW_ROWS.find((r) => r.step === step)?.words || 'a step';
  const notice = restarted && !(v.state === 'cannot' && v.cause === 'stuck-twice') ? `Workbench started it again at ${ startViewClock(startViewMs(restarted.at)) } because ${ stepWords(restarted.step) } took too long.` : '';

  // The cluster tries it again by itself, so there is nothing to find out and no step to look at.
  if (v.state === 'cannot' && v.cause === 'no-room') {
    const pause = { id: 'pause', label: 'Pause it' };

    return {
      kind:    'cannot',
      heading: `${ identityQuoted(title) } is waiting for room`,
      line:    'It starts by itself as soon as there is enough.',
      notice:  '',
      rows:    [],
      action:  { ...(canMake ? { face: { id: 'make-room', label: 'Make room' }, menu: [pause] } : { face: pause, menu: [] }), about: title },
      prompt:  '',
    };
  }
  // With no dev-api record there is no automatic restart, so "stuck twice" can't be known: it is only slow.
  const slow = v.state === 'slow' || (fallback && v.state === 'cannot' && v.cause === 'stuck-twice');

  if (v.state === 'cannot' && !slow) {
    const at = START_VIEW_ROWS.find((r) => r.step === v.step) || START_VIEW_ROWS[0];
    const quote = String(v.quote || '').trim();

    return {
      kind:    'cannot',
      heading: `${ identityQuoted(title) } can't start`,
      line:    `${ START_VIEW_CAUSES[v.cause] || START_VIEW_CAUSES['stuck-twice'] }${ viewOnly ? '' : ' The agent can find out why and fix it.' }`,
      notice,
      rows:    startRows(v.step, 'error', { quote }),
      action:  { face: ASK, menu: [{ id: 'restart', label: 'Restart it' }, { id: 'pause', label: 'Pause it' }], about: title },
      prompt:  `Workspace ${ name } can't start. It is stuck at "${ at.label }" (${ at.cluster })${ quote ? `, and the cluster says: ${ clause(quote) }` : '' }. Find out why, fix it, and start it again.`,
    };
  }
  const base = {
    kind: 'start', heading: `Starting ${ identityQuoted(title) }`, line: startLine({ autoStarted, createdAt, waitedAt, now }), notice, prompt: '',
  };

  if (slow) {
    return {
      ...base,
      rows:   startRows(v.step, 'warn', { trail, quote: String(v.quote || '').trim(), fix: fallback ? 'It\'s taking longer than it should.' : 'Workbench is starting it again.' }),
      action: fallback ? { face: { id: 'restart', label: 'Restart it' }, menu: [], about: title } : null,
    };
  }

  return { ...base, rows: startRows(v.step, 'running', { trail, images: v.images }), action: null };
}

/**
 * E: the line above the rail once the pod runs and the last part is still to come. `leased` picks dependencies over
 * the dev server; `since` is when the pod started running; `logLine` the log's last line and `logSince` when it last
 * changed. Stuck past 10 minutes (5 leased) with the log still for 2: a warning, the line quoted, and an action.
 */
export function startViewOfServer({
  name, title = name, leased = false, since = 0, logLine = '', logSince = 0, now = Date.now(),
}) {
  const from = startViewMs(since) || now;
  const took = startViewDuration(now - from);
  const limit = leased ? START_SERVER_STUCK_MS.deps : START_SERVER_STUCK_MS.devServer;
  const line = String(logLine || '').trim();
  const stuck = now - from > limit && now - (startViewMs(logSince) || from) >= START_SERVER_STUCK_MS.quiet;

  if (!stuck) {
    return {
      kind: 'server', stuck: false, row: { state: 'running', label: leased ? 'Getting its dependencies ready' : 'Starting the dev server', trail: `· ${ took }` }, action: null, prompt: '',
    };
  }
  const what = leased ? 'its dependencies aren\'t ready' : 'the dev server hasn\'t answered';

  return {
    kind:   'server',
    stuck:  true,
    row:    {
      state: 'warn', label: leased ? 'Its dependencies aren\'t ready' : 'The dev server hasn\'t answered', trail: `· ${ took }`, quote: line,
    },
    action: { face: ASK, menu: [leased ? { id: 'restart', label: 'Restart it' } : { id: 'restart-dev', label: 'Restart the dev server' }], about: title },
    prompt: `In workspace ${ name }, ${ what } after ${ took }.${ line ? ` Its log ends: ${ clause(line) }.` : '' } Find out why and fix it.`,
  };
}

/** F: the page can't read the workspace. After 5 minutes the row warns. There is nothing to press. */
export function startViewOfWaiting({ name, title = name, since = 0, now = Date.now() }) {
  const from = startViewMs(since) || now;
  const late = now - from >= START_WAITING_LATE_MS;

  return {
    kind:    'waiting',
    heading: `Waiting for ${ identityQuoted(title) } to answer`,
    line:    'It isn\'t answering right now. This page keeps asking.',
    notice:  '',
    rows:    [late
      ? {
        step: 'answer', state: 'warn', label: 'No answer yet', trail: `· ${ startViewDuration(now - from) }`, fix: 'If Rancher itself is restarting, this page catches up once it\'s back.',
      }
      : {
        step: 'answer', state: 'running', label: 'Asking again', trail: `· ${ startViewDuration(now - from) }`,
      }],
    action: null,
    prompt: '',
  };
}

/** Why a viewer has no Start: who can, or that nobody can while its owner has no access. */
function startsIt(owner, ownerRemoved) {
  return ownerRemoved ? `It can't be started while ${ owner || 'its owner' } has no access to Workbench.` : `${ owner || 'Its owner' } or a collaborator can start it.`;
}

/** Members in a workspace's caret, for its owner: the sheet is about every workspace they have, so the row says that. */
export const MEMBERS_ROW = Object.freeze({
  id: 'members', label: 'Members', description: 'Who can see your workspaces, and adding someone', testid: 'action-members',
});

/** What a paused workspace's owner can do besides starting it. Once it runs, the rail's own caret holds these. */
const PAUSED_ROWS = Object.freeze([MEMBERS_ROW, Object.freeze({
  id: 'delete-workspace', label: 'Delete the workspace', danger: true, testid: 'action-delete-workspace',
})]);

/** A paused workspace's view with its owner's rows behind the caret, under what else is there. */
function withPausedRows(view) {
  const { menu = [] } = view.action;

  return { ...view, action: { ...view.action, menu: [...menu, ...(menu.length ? [{ id: 'paused', divider: true }] : []), ...PAUSED_ROWS] } };
}

/** G: paused, with room for it. `pausedBy`: an administrator did, and why (workspace-paused.mjs). */
export function startViewOfStopped({
  name, title = name, viewOnly = false, owner = '', ownerRemoved = false, pausedBy = null,
}) {
  return {
    kind:    'stopped',
    heading: `${ identityQuoted(title) } is paused`,
    line:    viewOnly ? startsIt(owner, ownerRemoved) : (pausedBy ? workspacePausedWords(pausedBy) : 'Start it to work in it.'),
    notice:  '',
    rows:    [],
    action:  { face: { id: 'start', label: 'Start it' }, menu: [], about: title },
    prompt:  '',
  };
}

/** H: it waits in line, was not started because there is no room, or was taken out before it was made (roomWorkspaceView). */
export function startViewOfRoom({ name, title = name, now = Date.now(), ...of }) {
  const { heading, line, row, action } = roomWorkspaceView({ ...of, title });
  const waited = roomSince(of.line?.since, now);

  return {
    kind:   'room',
    heading,
    line,
    notice: '',
    rows:   row ? [{
      step: 'room', state: 'waiting', label: row, trail: waited ? `· ${ waited }` : '',
    }] : [],
    action: action ? { ...action, about: title } : null,
    prompt: '',
  };
}

/** startView, before a viewer's is left without its action. */
function viewOf(input, now) {
  if (input.kind === 'waiting') {
    return startViewOfWaiting({ ...input, now });
  }
  if (input.kind === 'stopped') {
    return startViewOfStopped(input);
  }
  if (input.kind === 'room') {
    return startViewOfRoom({ ...input, now });
  }
  if (input.kind === 'server') {
    return startViewOfServer({ ...input, now });
  }

  return startViewOfStart({ ...input, now });
}

/**
 * The view for what the page knows, one of: `{ kind: 'waiting', since }`, `{ kind: 'stopped' }`, `{ kind: 'room', line,
 * held, takenOut, withAgent, canMake }`, `{ kind: 'server', leased, since, logLine, logSince }`, or `{ kind: 'start',
 * verdict, refused, autoStarted, createdAt, waitedAt, canMake }`; `name` on all, and its `title` where it has one.
 * `viewOnly`, with `owner` and `ownerRemoved`: for a viewer, whom dev-api refuses every action here, so none is offered.
 * `owns`: for its owner, whose paused workspace has Members and Delete the workspace behind its caret.
 */
export function startView(input, now = Date.now()) {
  if (!input) {
    return null;
  }
  const view = viewOf(input, now);

  if (input.viewOnly) {
    return { ...view, action: null };
  }

  return input.owns && view.action && (input.kind === 'stopped' || input.held) ? withPausedRows(view) : view;
}

/** `?start-preview=` names: each draws a fixture, and nothing on the page writes while one is shown. */
export const START_PREVIEWS = ['pod', 'schedule', 'images', 'containers', 'slow', 'restarted', 'no-room', 'unplaced', 'image', 'crash', 'stuck-twice', 'refused', 'e-dev', 'e-dev-stuck', 'e-deps', 'e-deps-stuck', 'f', 'f-late', 'g', 'roll'];

/**
 * A fixture input for `?start-preview=<state>`, timed from `at` (when the page loaded) so its trail ticks; null for a
 * name that is not one. `kind` 'server' is drawn above the rail, every other in place of it.
 */
export function startPreviewInput(state, { name, at = Date.now() } = {}) {
  const start = (verdict, extra = {}) => ({
    kind: 'start', name, verdict, autoStarted: true, ...extra,
  });
  const ago = (ms) => at - ms;
  const restarted = { at: ago(140_000), step: 'containers' };

  switch (state) {
  case 'pod': return start({ state: 'starting', step: 'pod', since: ago(4000) });
  case 'schedule': return start({ state: 'starting', step: 'schedule', since: ago(2000) });
  case 'images': return start({
    state: 'starting', step: 'images', since: ago(20_000), images: { pulled: 1, total: 2, pulling: true },
  });
  case 'containers': return start({ state: 'starting', step: 'containers', since: ago(6000) });
  case 'slow': return start({
    state: 'slow', step: 'containers', since: ago(125_000), quote: 'Container image "node:24" already present on machine',
  });
  case 'restarted': return start({
    state: 'starting', step: 'schedule', since: ago(2000), restarted,
  });
  case 'no-room': return start({
    state: 'cannot', cause: 'no-room', step: 'schedule', since: ago(8000), quote: '0/1 nodes are available: 1 Insufficient memory. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.',
  });
  case 'unplaced': return start({
    state: 'cannot', cause: 'unplaced', step: 'schedule', since: ago(8000), quote: '0/1 nodes are available: 1 node(s) had untolerated taint {maintenance: true}.',
  });
  case 'image': return start({
    state: 'cannot', cause: 'image', step: 'images', since: ago(30_000), quote: 'lscr.io/linuxserver/chromium:latest: Back-off pulling image "lscr.io/linuxserver/chromium:latest"',
  });
  case 'crash': return start({
    state: 'cannot', cause: 'crash', step: 'containers', since: ago(50_000), quote: '[setup] laying out the tree\n[setup] node: cannot find module \'/workspace/bin/setup.mjs\'\n[setup] exited with code 1',
  });
  case 'stuck-twice': return start({
    state: 'cannot', cause: 'stuck-twice', step: 'containers', since: ago(125_000), quote: '', restarted,
  });
  case 'refused': return start(null, { refused: { message: 'deployments.apps "dev-workspace" is forbidden: the workspace is being deleted' } });
  case 'e-dev': return {
    kind: 'server', name, leased: false, since: ago(40_000), logLine: '', logSince: ago(1000),
  };
  case 'e-dev-stuck': return {
    kind: 'server', name, leased: false, since: ago(12 * 60_000), logLine: '<s> [webpack.Progress] 69% building 2380/2391 modules 11 active', logSince: ago(3 * 60_000),
  };
  case 'e-deps': return {
    kind: 'server', name, leased: true, since: ago(12_000), logLine: '', logSince: ago(1000),
  };
  case 'e-deps-stuck': return {
    kind: 'server', name, leased: true, since: ago(6 * 60_000), logLine: '[4/5] Linking dependencies...', logSince: ago(3 * 60_000),
  };
  case 'f': return { kind: 'waiting', name, since: ago(40_000) };
  case 'f-late': return { kind: 'waiting', name, since: ago(5 * 60_000) };
  case 'g': return { kind: 'stopped', name };
  // A roll of a workspace made long ago, nobody having asked: the new pod in its init container (`setup`).
  case 'roll': return {
    kind: 'start', name, verdict: { state: 'starting', step: 'containers', setup: true, since: ago(25_000) }, autoStarted: false, createdAt: ago(3 * 24 * 3600_000),
  };
  default: return null;
  }
}
