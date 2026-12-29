// Made-up readings for `?room-preview=<state>` (designs/capacity/design.md, section 9): a busy or a full Rancher can be
// looked at without filling one. Each is what GET /capacity would answer, timed from when the page loaded, and nothing on
// a page writes while one is drawn (room.ts).

/** The states a reading is made for; the last four are the workspace's own page alone. */
export const ROOM_PREVIEWS = [
  'busy', 'busy-many', 'full', 'full-started', 'full-memory', 'full-admin', 'others', 'nothing-idle', 'unread', 'eased', 'line-13', 'turn', 'slowed',
  'held-busy', 'held-full', 'taken-out', 'viewer',
];

const roomPreviewGb = 1024 ** 3;

const roomPreviewTitles = [
  'Menu stays open after Escape', 'Paths are not saved', 'Badge contrast', 'The filter loses its focus', 'Wrong unit in the memory column', 'Two spinners on one button',
  'A long name pushes the actions out', 'The table jumps as it loads', 'Tooltip behind the dialog', 'Cannot clear the date', 'Sort order is lost on reload', 'Empty state has no action', 'Links open twice',
];

function roomPreviewLine(i, { at, level = 'full', reason = 'processor', wait = 'room', start = level !== 'full', out = true, mine = true }) {
  return {
    id: `q-${ i + 1 }`, kind: 'workspace', what: `Fix #${ 101 + i }`, about: roomPreviewTitles[i % roomPreviewTitles.length], workspace: `lte-issue-${ 101 + i }`, tool: '', conversation: '', automation: '', run: '',
    place: i + 1, of: 13, for: wait, level, reason, since: new Date(at - (12 * 60_000) + (i * 20_000)).toISOString(), late: false, from: 'page', mine, owner: mine ? '' : 'Alex', mayStartNow: start, mayTakeOut: out, text: '',
  };
}

function roomPreviewUsers(at) {
  const ago = (minutes) => new Date(at - (minutes * 60_000)).toISOString();
  const user = (over) => ({
    workspace: '', tool: '', what: '', share: 0, cores: 0, memory: 0, ask: true, doing: [], idleSince: '', mine: true, owner: '', mayPause: true, needsReason: false, ...over,
  });

  return {
    command:  user({ workspace: 'lte-render-test', what: 'Render test', share: 31, doing: [{ kind: 'command', since: ago(180) }, { kind: 'working', since: ago(20) }] }),
    working:  user({ workspace: 'lte-issue-95', what: 'Fix #95', share: 18, doing: [{ kind: 'working', since: ago(12) }] }),
    server:   user({ workspace: 'lte-issue-88', what: 'Fix #88', share: 9, ask: false, doing: [{ kind: 'server-idle', tool: 'dev-server', since: ago(120) }] }),
    rancher:  user({ workspace: 'lte-pr-77', what: 'Review #77', share: 7, doing: [{ kind: 'rancher', since: ago(600) }] }),
    asked:    user({ workspace: 'lte-issue-64', what: 'Fix #64', share: 4, doing: [{ kind: 'asked', since: ago(35) }] }),
    tests:    user({ workspace: 'lte-issue-52', what: 'Fix #52', share: 12, doing: [{ kind: 'tests', since: ago(8) }] }),
    idle:     user({ workspace: 'lte-pr-41', what: 'Review #41', share: 3, ask: false, idleSince: ago(180) }),
    readOnly: user({ workspace: 'lte-issue-30', what: 'Fix #30', share: 6, mine: false, owner: 'Alex', mayPause: false, doing: [{ kind: 'working', since: ago(3) }] }),
  };
}

/** The reading of one state, or null for a name that is not one. `unread` is a reading that failed: a null one. */
export function roomPreviewCapacity(state, at = Date.now()) {
  if (!ROOM_PREVIEWS.includes(state)) {
    return null;
  }
  const u = roomPreviewUsers(at);
  const full = ['full', 'full-started', 'full-memory', 'full-admin', 'others', 'line-13', 'slowed', 'held-full', 'viewer'].includes(state);
  const level = state === 'eased' || state === 'turn' || state === 'taken-out' ? 'ok' : full ? 'full' : 'busy';
  // Only a full one has something wait for room; on any other what waits is the third workspace to be set up.
  const line = (count, over = {}) => Array.from({ length: count }, (_, i) => roomPreviewLine(i, { at, level, wait: full ? 'room' : 'turn', ...over }));
  const share = full ? 96 : 84;
  const reading = {
    level,
    since:     new Date(at - (12 * 60_000)).toISOString(),
    reason:    level === 'ok' ? '' : 'processor',
    note:      '',
    processor: { used: (share * 12) / 100, of: 12, share, coming: 0 },
    memory:    { used: 27 * roomPreviewGb, of: 32 * roomPreviewGb, share: 84, coming: 0 },
    nodes:     [],
    users:     [u.command, u.working, u.tests, u.server, u.rancher, u.asked, u.idle],
    others:    null,
    rest:      { share: 18 },
    line:      line(3).slice(2),
    ahead:     2,
    settingUp: { now: 2, most: 2 },
    ended:     [],
    slowed:    [],
    people:    'one',
    checkedAt: new Date(at).toISOString(),
  };

  switch (state) {
  case 'busy-many':
  case 'line-13': return { ...reading, line: line(13), ahead: 0 };
  case 'full-started': return { ...reading, reason: 'started' };
  case 'full-memory': return { ...reading, reason: 'memory', memory: { ...reading.memory, used: 31 * roomPreviewGb, share: 97 } };
  // An administrator may start one on a full Rancher, and pauses somebody else's only with a reason.
  case 'full-admin': return {
    ...reading, people: 'many', line: line(3, { start: true }).slice(2), users: [u.command, { ...u.working, mine: false, owner: 'Alex', needsReason: true }, { ...u.idle, mine: false, owner: 'Alex', needsReason: true }],
  };
  case 'others': return {
    ...reading, people: 'many', users: [u.readOnly], others: { count: 3, share: 41 }, rest: { share: 45 },
  };
  case 'nothing-idle': return { ...reading, users: [u.command, u.working] };
  case 'unread': return null;
  case 'eased': return { ...reading, line: line(1, { wait: 'room' }) };
  case 'slowed': return { ...reading, slowed: [{ workspace: '*', tool: '', since: new Date(at - (5 * 60_000)).toISOString() }] };
  case 'viewer': return { ...reading, people: 'many', users: [], others: { count: 2, share: 60 }, line: [] };
  case 'taken-out': return { ...reading, line: [] };
  default: return reading;
  }
}

/**
 * The states whose sheet opens by itself, with what was pressed; the others show their own place first. On a busy Rancher
 * a press waits for nothing, so its sheet is the one that the sidebar's sign opens.
 */
export function roomPreviewSheet(state, at = Date.now()) {
  if (!['busy', 'busy-many', 'full', 'full-started', 'full-memory', 'full-admin', 'others', 'nothing-idle', 'unread', 'eased'].includes(state)) {
    return null;
  }
  const { level, line } = roomPreviewCapacity(state, at) || { level: 'full', line: [roomPreviewLine(2, { at })] };

  return { pressed: level === 'busy' ? [] : line, level, reason: 'processor' };
}

/** What `?room-preview=` says of the workspace on its own page, for room-words.mjs roomWorkspaceView, or null. */
export function roomPreviewWorkspace(state, at = Date.now()) {
  const line = roomPreviewCapacity(state, at)?.line?.[0];

  switch (state) {
  case 'busy':
  case 'full':
  case 'full-admin':
  case 'others':
  case 'turn': return { line, withAgent: true };
  case 'viewer': return { line: roomPreviewLine(2, { at, level: 'full', out: false, mine: false }) };
  case 'held-busy': return { held: { level: 'busy', reason: 'processor', mayStartNow: true } };
  case 'held-full': return { held: { level: 'full', reason: 'processor', mayStartNow: false } };
  case 'taken-out': return { takenOut: true };
  default: return null;
  }
}
