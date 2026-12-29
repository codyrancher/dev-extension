// What the pages say about a Rancher that is busy or full, and about what waits in line for room on it: every sentence of
// designs/capacity/design.md, and which actions one waiting thing has. Pure, with no copy of any of it anywhere else.
//
// The shapes are dev-api's (designs/capacity/api.md): `line` is one waiting thing, wherever it appears; `capacity` is what
// GET /capacity answers, null while it is not known. A reading that failed is never "full": the level is then `ok`.
//
// The levels are "busy" and "full", the queue is "in line", and what is missing is "room". A person's own computers are
// Workbench's "machines", so this is always "this Rancher". Every top-level name starts with `room`, so that a service
// can take the file whole.
import { identityQuoted } from './workspace-identity.mjs';

const roomMinute = 60_000;
const roomGigabyte = 1024 ** 3;

/** "12 min", "3 h", "2 days", or '' under a minute and for a time nobody knows. */
export function roomSpan(ms) {
  const minutes = Math.floor(Number(ms) / roomMinute);

  if (!(minutes >= 1)) {
    return '';
  }
  if (minutes < 60) {
    return `${ minutes } min`;
  }
  const hours = Math.floor(minutes / 60);

  return hours < 48 ? `${ hours } h` : `${ Math.floor(hours / 24) } days`;
}

/** How long ago `iso` was, as roomSpan says it. */
export function roomSince(iso, now = Date.now()) {
  return iso ? roomSpan(now - Date.parse(iso)) : '';
}

/** "2nd", "13th", "21st". */
function roomOrdinal(n) {
  const tail = n % 100 > 10 && n % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th';

  return `${ n }${ tail }`;
}

/** A place on its own, as a row starts with it: "Next", "2nd", "13th". */
export function roomPlace(line) {
  const place = Number(line?.place) || 1;

  return place > 1 ? roomOrdinal(place) : 'Next';
}

/** A place as a state, "3rd in line"; `inside` a sentence the first is "next in line". */
export function roomInLine(line, { inside = false } = {}) {
  const place = roomPlace(line);

  return `${ inside && place === 'Next' ? 'next' : place } in line`;
}

/** The hint on a place, for more than one person: places are counted over everybody and people take turns. */
export function roomPlaceHint(capacity) {
  return capacity?.people === 'many' ? 'People take turns, so a place can change.' : '';
}

/** `busy`, `full`, or `ok`, which is also what an unread, failed or missing reading is. */
export function roomLevel(capacity) {
  return capacity && !capacity.note && ['busy', 'full'].includes(capacity.level) ? capacity.level : 'ok';
}

/** Whose somebody else's work is: "Dana's", or '' for one's own and for a name nobody gave. */
export function roomWhose(it) {
  return it && !it.mine && it.owner ? `${ it.owner }'s` : '';
}

// ── What a workspace is doing (design section 5) ──

/** How much is lost, the greatest first, which is the order they are said in. */
const roomLosses = ['rancher', 'own-tool', 'command', 'tests', 'working', 'asked', 'server'];

/** Kinds that run by themselves, which the row says with the moving mark: a question waits, and a Rancher only is. */
const roomRunning = ['command', 'tests', 'working', 'server'];

function roomServer(entry) {
  return entry?.tool === 'storybook' ? 'Storybook' : 'dev server';
}

/** One thing it is doing: said first with its time (`first`), said second without one, and what a pause loses of it. */
function roomDoing(entry, { now, mine, opens }) {
  const time = roomSince(entry?.since, now);
  const comma = time ? `, ${ time }` : '';

  switch (entry?.kind) {
  case 'rancher': return {
    first: 'Its own Rancher is on', second: 'its own Rancher is on', loses: 'Its own Rancher is deleted, with everything in it.',
  };
  case 'own-tool': return {
    first:  `Its own ${ entry.what || 'tool' } is on`,
    second: `its own ${ entry.what || 'tool' } is on`,
    loses:  `Its own ${ entry.what || 'tool' } is deleted, with everything in it.`,
  };
  case 'command': return {
    first:  time ? `A command has been running for ${ time }` : 'A command is running',
    second: 'a command is running',
    loses:  'The command ends. What it already saved to files stays.',
  };
  case 'tests': return { first: `Tests are running${ comma }`, second: 'tests are running', loses: 'The test run ends and has to be started again.' };
  case 'working': return {
    first: `An agent is working${ comma }`, second: 'an agent is working', loses: `Its agent stops half way. It goes on when ${ opens }.`,
  };
  case 'asked': return {
    first:  `Its agent is waiting for ${ mine ? 'your' : 'an' } answer`,
    second: `its agent is waiting for ${ mine ? 'your' : 'an' } answer`,
    loses:  'Its question may have to be asked again.',
  };
  case 'server': return {
    first: `Its ${ roomServer(entry) } is in use`, second: `its ${ roomServer(entry) } is in use`, loses: 'Whoever has it open loses the page until it is started again.',
  };
  case 'server-idle': return {
    first: `Its ${ roomServer(entry) } is on${ time ? `, unused for ${ time }` : '' }`, second: `its ${ roomServer(entry) } is on`, loses: '',
  };
  default: return null;
  }
}

function roomDoings(user, now) {
  const rank = (entry) => (roomLosses.includes(entry?.kind) ? roomLosses.indexOf(entry.kind) : roomLosses.length);
  // Only its owner's opening starts somebody else's work again, so the person who pauses it is not told to.
  const opens = user?.mine === false || user?.needsReason ? `${ user.owner || 'its owner' } opens the workspace and asks it to` : 'you open the workspace and ask it to';

  return [...(user?.doing || [])].sort((a, b) => rank(a) - rank(b)).map((entry) => roomDoing(entry, { now, mine: user.mine !== false, opens })).filter(Boolean);
}

/** What a workspace is doing, two things at most: "A command has been running for 3 h, and an agent is working". */
export function roomDoingWords(user, now = Date.now()) {
  const [first, second] = roomDoings(user, now);

  if (!first) {
    const time = roomSince(user?.idleSince, now);

    return time ? `Idle for ${ time }` : 'Idle';
  }

  return second ? `${ first.first }, and ${ second.second }` : first.first;
}

/** Whether something runs in it, for the moving mark before its title. */
export function roomRuns(user) {
  return (user?.doing || []).some((entry) => roomRunning.includes(entry.kind));
}

/**
 * What a pause loses of a workspace that could not be measured: what it has of its own is known from its tools, and is
 * deleted. When dev-api did not answer at all (`unasked`, or no `doing`), a Rancher nobody knows of may be there.
 */
function roomUnreadLoses(about, now) {
  const own = (about.doing || []).filter((entry) => ['rancher', 'own-tool'].includes(entry?.kind));
  const unsure = (about.unasked || !about.doing) && !own.some((entry) => entry.kind === 'rancher');

  return [
    ...roomDoings({ ...about, doing: own }, now).map((d) => d.loses),
    'Its commands and agents stop.',
    ...(unsure ? ['If it has its own Rancher, that is deleted.'] : []),
  ];
}

/**
 * The question before a pause, for AskQuestion (components/ask.ts), or null when nothing is lost and one press will do.
 * `about` is a largest user or what GET /workspaces/<name>/pause answers; `what` its title. One of the person's own
 * tools belongs to no workspace, so it is stopped and nothing of it is kept.
 */
export function roomPauseQuestion(about, { what = about?.what || about?.name || '', now = Date.now() } = {}) {
  const reason = !!about?.needsReason;

  if (!about?.ask && !about?.unread && !reason) {
    return null;
  }
  const owner = about.owner || 'Its owner';
  const tool = !!about.tool && !about.workspace;
  const loses = about.unread ? roomUnreadLoses(about, now) : roomDoings(about, now).map((d) => d.loses).filter(Boolean);
  const verb = tool ? 'stopped' : 'paused';

  return {
    title:   `${ tool ? 'Stop' : 'Pause' } ${ !what ? 'it' : tool ? what : identityQuoted(what) }?`,
    message: [
      ...(tool ? ['Everything in it is deleted, its sign-in too. It starts empty next time.'] : [...new Set(loses), 'Its files and conversations are kept.']),
      ...(reason ? [`${ owner } sees that you ${ verb } it, and why.`] : []),
    ].join(' '),
    confirmLabel: tool ? 'Stop it' : 'Pause it',
    danger:       true,
    ...(reason ? { input: true, inputLabel: 'Why', placeholder: `${ owner } sees this` } : {}),
  };
}

/** Pause, wherever a menu offers it, and its opposite. */
export const ROOM_PAUSE = { id: 'pause', label: 'Pause the workspace', description: 'Frees its memory. Opening it starts it again.' };
export const ROOM_UNPAUSE = { id: 'start', label: 'Start the workspace' };
export const ROOM_PAUSING = 'Pausing…';
export const ROOM_PAUSED = 'Paused';

/** A reason as a sentence of its own, whatever was sent; `none` when nothing was. */
function roomReason(why, none) {
  const said = String(why || '').trim().replace(/[.\s]+$/, '') || none;

  return `${ said.charAt(0).toUpperCase() }${ said.slice(1) }.`;
}

/** Why a pause did not happen, as its row says it; `named` is what a sentence calls it where there is no row beside it. */
export function roomRefused(why, { verb = 'paused', named = 'It' } = {}) {
  return `${ named } was not ${ verb }. ${ roomReason(why, 'It did not answer') }`;
}

/** What a row says of its pause, `pausing`, `paused` or `refused`: one of the person's own tools (`tool`) is stopped. */
export function roomPausingWords({ state, why = '' }, { tool = false } = {}) {
  return {
    pausing: tool ? 'Stopping…' : ROOM_PAUSING,
    paused:  tool ? 'Stopped' : ROOM_PAUSED,
    refused: roomRefused(why, { verb: tool ? 'stopped' : 'paused' }),
  }[state] || '';
}

// ── The sheet (design sections 2, 3 and 5) ──

/** The sheet's rows before "Show 4 more", over both captions. */
export const ROOM_ROWS = 5;

/** Why it is busy, by what is short, and why it is full: the rows under it can be small beside either. */
const roomWhatIsShort = {
  busy: {
    processor: 'Most of its processor is in use.',
    memory:    'Most of its memory is in use.',
    started:   'A lot was started here in the last few minutes and is still coming up.',
    pods:      'It is running almost as many things as it can.',
  },
  full: {
    processor: 'Almost all of its processor is in use.',
    memory:    'Almost all of its memory is in use.',
    started:   'What was just started is still coming up, so there is no room for anything else yet.',
  },
};

/** Whether this person may pause something here, which is what makes Make room worth offering. */
export function roomCanPause(capacity) {
  return (capacity?.users || []).some((user) => user.mayPause);
}

/** Whether Make room is offered: it is busy or full, and something may be paused. */
export function roomCanMake(capacity) {
  return roomLevel(capacity) !== 'ok' && roomCanPause(capacity);
}

/**
 * The sheet's words. `level` and `reason` are the answer's until a reading is there, so they are never waited for;
 * `eased` is a sheet that was open while the room came back. `none` is what was started and has no room, as a sentence
 * calls it: all of this Rancher is then promised to what runs, however little of it is in use. `making` is while a pause
 * for it is freeing its room.
 */
export function roomSheetWords({ level, reason = '', capacity = null, eased = false, none = '', making = false }) {
  if (none) {
    const itself = `${ none } starts by itself as soon as there is enough.`;

    return eased ? { title: `There is room for ${ none } now`, what: '', next: 'It is starting.' } : {
      title: `There is no room for ${ none }`,
      what:  'Everything that runs keeps room for itself, even while it is idle. Too little is left.',
      next:  making ? `Making room. ${ itself }` : roomCanPause(capacity) ? `Pause something to make room. ${ itself }` : itself,
    };
  }
  if (eased) {
    return { title: 'This Rancher has room again', what: '', next: 'What was in line is starting.' };
  }
  const full = level === 'full';
  // A busy one still starts everything. On a full one a new chat passes the line, unless memory or pods are short.
  const started = !full ? 'You can still start work, but it may run slower.' :
    `${ ['memory', 'pods'].includes(reason) ? 'What' : 'A workspace or a tool' } you start waits in line and starts by itself when there is room.`;
  const others = (capacity?.others?.count || 0) > 0 || (capacity?.users || []).some((user) => !user.mine);
  const last = !capacity || roomCanPause(capacity) ? ` Pause something to make room${ full ? ' sooner' : '' }.` : others ? ' Most of what is in use is other people\'s work.' : '';

  return {
    title: full ? 'This Rancher is full' : 'This Rancher is busy',
    what:  full ? roomWhatIsShort.full[reason] || 'It has no room to start anything else right now.' : roomWhatIsShort.busy[reason] || roomWhatIsShort.busy.processor,
    next:  `${ started }${ last }`,
  };
}

/** The bar of what is short, for UiProgressBar, or null when it is neither the processor nor the memory. */
export function roomBar(capacity) {
  const tone = roomLevel(capacity) === 'full' ? 'error' : 'attention';

  if (capacity?.reason === 'processor' && capacity.processor) {
    const share = Math.round(capacity.processor.share || 0);

    return { label: 'Processor', value: share, max: 100, valueText: `${ share }%`, tone };
  }
  if (capacity?.reason === 'memory' && capacity.memory?.of) {
    const { used, of } = capacity.memory;

    return { label: 'Memory', value: used, max: of, valueText: `${ Math.round(used / roomGigabyte) } of ${ Math.round(of / roomGigabyte) } GB`, tone };
  }

  return null;
}

/** What identifies a largest user from one reading to the next. */
export function roomUserKey(user) {
  return user.workspace ? `w:${ user.workspace }` : `t:${ user.tool }`;
}

/**
 * One row of "Using the most": what it is, what it is doing and how it is paused. `press` is 'pause' for one press,
 * 'ask' for a question first, '' for no button. A `gone` one uses too little to be in the reading: pausing it would make
 * no room, so its button is `off`, and still drawn, because nothing moves under a press.
 */
export function roomUserRow(user, now = Date.now()) {
  const tool = !!user.tool && !user.workspace;
  const asks = !!user.ask || !!user.needsReason;
  const readOnly = !user.mine && !user.mayPause;
  const named = {
    key:   roomUserKey(user),
    tool,
    title: user.what || user.workspace || user.tool,
    whose: roomWhose(user),
    label: `${ tool ? 'Stop' : 'Pause' }${ asks ? '…' : '' }`,
  };

  if (user.gone) {
    return {
      ...named, idle: false, working: false, words: 'Uses next to nothing now.', share: '', press: '', off: !!user.mayPause,
    };
  }

  return {
    ...named,
    idle:    !user.ask,
    working: !!user.ask && roomRuns(user),
    words:   readOnly ? `Ask ${ user.owner || 'its owner' } to pause it.` : roomDoingWords(user, now),
    share:   `${ Math.round(user.share || 0) }%`,
    press:   !user.mayPause ? '' : asks ? 'ask' : 'pause',
    off:     false,
  };
}

/**
 * The part of the sheet called "Using the most …". `order` is the keys as they were first drawn, with the caption each
 * was under: a row keeps its place while the sheet is open, so nothing moves under a press, and a new one goes to the
 * end. Answers the rows under each caption, the first ROOM_ROWS unless `all`. What is said over them goes by what they
 * are now: `paused` is the keys paused here, or on their way, which are neither idle nor in use. With `none` (the sheet
 * for one thing that has no room) no share is said: pausing one that uses nothing helps as much. While a pause is `making`
 * room, nobody is told what else there is to stop.
 */
export function roomUsers(capacity, { order = [], all = false, paused = [], none = '', making = false, now = Date.now() } = {}) {
  const at = new Map(order.map(({ key }, i) => [key, i]));
  const was = new Map(order.map(({ key, idle }) => [key, idle]));
  const rows = (capacity?.users || []).map((user) => ({ ...roomUserRow(user, now), ...(none ? { share: '' } : {}), user }))
    .map((row) => ({ ...row, under: was.get(row.key) ?? row.idle }))
    .sort((a, b) => (at.get(a.key) ?? order.length) - (at.get(b.key) ?? order.length));
  const sorted = [...rows.filter((row) => row.under), ...rows.filter((row) => !row.under)];
  const shown = all ? sorted : sorted.slice(0, ROOM_ROWS);
  const left = rows.filter((row) => !paused.includes(row.key));
  const largest = Math.max(0, capacity?.others?.share || 0, ...(capacity?.users || []).map((user) => user.share || 0));
  const { others, rest } = capacity || {};

  return {
    heading: none ? 'Running here' : capacity?.reason === 'memory' ? 'Using the most memory' : 'Using the most processor',
    idle:    shown.filter((row) => row.under),
    busy:    shown.filter((row) => !row.under),
    more:    sorted.length - shown.length,
    note:    !making && !left.some((row) => row.idle) && left.some((row) => row.press) ? `${ none ? 'Nothing here is idle' : 'Nothing idle is using much' }. Pausing one of these stops what it is doing.` : '',
    others:  others?.count ? { text: `Other people's workspaces, ${ others.count }`, share: none ? '' : `${ Math.round(others.share || 0) }%` } : null,
    rest:    !none && rest?.share > largest ? { text: 'Rancher, Workbench and open chats', share: `${ Math.round(rest.share) }%` } : null,
  };
}

/** Whether one that was first drawn as idle is in use by now, or the other way round: its caption is no longer true. */
export function roomUsersTurned(capacity, { order = [], paused = [] } = {}) {
  const now = new Map((capacity?.users || []).map((user) => [roomUserKey(user), !user.ask]));

  return order.some(({ key, idle }) => now.has(key) && !paused.includes(key) && now.get(key) !== idle);
}

export const ROOM_USERS_UNREAD = 'What is using this Rancher could not be read.';

/**
 * What one waiting thing, or one that left the line, is called inside a sentence. A tool's words have its workspace's
 * title in quotes already (dev-api's `called`); the bell cuts them short, and a cut title is closed again.
 */
export function roomNamed({ kind, what }) {
  return kind !== 'tool' ? identityQuoted(what) : what.replace(/( for “[^”]*…)$/, '$1”');
}

/**
 * What was pressed, over the largest users: "“Fix #101” is 3rd in line.", or "13 of yours are in line.". What waits only
 * for its turn at being set up says so: pausing something, which the sheet is for, brings that no nearer.
 */
export function roomPressedWords(lines) {
  const turn = lines.every((line) => line.for === 'turn');

  if (lines.length === 1) {
    return `${ roomNamed(lines[0]) } is ${ roomInLine(lines[0], { inside: true }) }${ turn ? ' and waits for its turn' : '' }.`;
  }

  return lines.length ? `${ lines.length } of yours ${ turn ? 'wait for their turn' : 'are in line' }.` : '';
}

/** The sheet's one action for what was pressed (`lines`), or null when nothing was just asked. */
export function roomSheetAction(lines, level) {
  if (!lines.length) {
    return null;
  }
  const [one] = lines;
  const start = lines.length === 1 && level !== 'full' && one.mayStartNow && one.for !== 'turn';
  const out = lines.some((line) => line.mayTakeOut);

  return {
    face: { id: 'wait', label: 'Wait in line' },
    menu: [
      ...(start ? [{ id: 'start', label: 'Start now', description: 'Everything on this Rancher gets slower.' }] : []),
      ...(out ? [{ id: 'take-out', label: lines.length === 1 ? 'Take it out of line' : `Take all ${ lines.length } out of line` }] : []),
    ],
  };
}

// ── One waiting thing (design sections 1 and 4) ──

const roomStartNow = { id: 'start', label: 'Start now' };
const roomTakeOut = { id: 'take-out', label: 'Take it out' };
const roomTakeOutOfLine = { id: 'take-out', label: 'Take it out of line' };
const roomStartAnyway = { id: 'start-anyway', label: 'Start now anyway…' };
const roomMakeRoom = { id: 'make-room', label: 'Make room' };

/** The face and the caret's rows of one waiting thing, or null for somebody who may only look. */
export function roomEntryAction(line) {
  const out = !!line?.mayTakeOut;

  if (!line || (!out && !line.mayStartNow)) {
    return null;
  }
  if (line.for !== 'turn' && line.level !== 'full' && line.mayStartNow) {
    return { face: roomStartNow, menu: out ? [line.wake ? { ...roomTakeOutOfLine, description: 'What was sent to it goes with your next message' } : roomTakeOutOfLine] : [] };
  }
  // On a full Rancher only an administrator may start it, and is asked first.
  const anyway = line.for !== 'turn' && line.level === 'full' && line.mayStartNow;

  if (!out) {
    return anyway ? { face: roomStartAnyway, menu: [] } : null;
  }

  return { face: roomTakeOut, menu: anyway ? [roomStartAnyway] : [] };
}

/** The question before starting a waiting thing on a full Rancher, for AskQuestion. */
export function roomStartQuestion(line) {
  return {
    title:        `Start ${ line?.what ? roomNamed(line) : 'it' } on a full Rancher?`,
    message:      'Everything on it gets slower. Pages and chats may stop answering until something ends.',
    confirmLabel: 'Start it',
    danger:       true,
  };
}

/** What a pressed card or row says at once: "3rd in line. It starts by itself." */
export function roomOutcomeWords(line) {
  return `${ roomInLine(line) }. It starts by itself.`;
}

/** What was taken out of line, by whoever did: an administrator may as well. */
export const ROOM_TAKEN_OUT = 'It was taken out of line.';

/** The line and its count, over a list of what waits. */
export const ROOM_LINE = { title: 'In line', about: 'Each starts by itself' };

/**
 * The workspace's own page while it waits, or was not started because there is no room: `{ heading, line, row, action }`.
 * One of `line` (it waits; `withAgent` when it has a first message kept), `held` (a paused one that opening did not
 * start) or `takenOut` (taken out before it was ever made; `mayMake` when this person may start it). `canMake` is
 * roomCanMake's.
 */
export function roomWorkspaceView({
  title, line = null, held = null, takenOut = false, withAgent = false, canMake = false, mayMake = true,
}) {
  const called = identityQuoted(title);

  if (takenOut) {
    return { heading: `${ called } was not made`, line: ROOM_TAKEN_OUT, row: '', action: mayMake ? { face: { id: 'make', label: 'Make it now' }, menu: [] } : null };
  }
  if (held) {
    const busy = held.level !== 'full';

    return {
      heading: `${ called } is paused`,
      line:    `This Rancher is ${ busy ? 'busy' : 'full' }, so it did not start by itself.`,
      row:     '',
      // On a busy one a start does not wait, so none is offered.
      action:  { face: busy ? roomStartNow : { id: 'wait', label: 'Wait in line' }, menu: canMake ? [roomMakeRoom] : [] },
    };
  }
  const turn = line.for === 'turn';
  const heading = `${ called } is ${ roomInLine(line, { inside: true }) }`;
  const row = turn ? 'Waiting for its turn' : 'Waiting for room';
  const own = roomEntryAction(line);

  if (turn) {
    return { heading, line: 'Two workspaces are being set up. It starts by itself after them.', row, action: own };
  }
  if (!own) {
    return { heading, line: 'It starts by itself when there is room.', row, action: null };
  }
  const level = { busy: 'This Rancher is busy.', full: 'This Rancher is full.' }[line.level] || 'This Rancher has room again.';
  const said = `${ level } It starts by itself${ level.endsWith('again.') ? '' : ' when there is room' }${ withAgent ? ', and its agent with it' : '' }.`;
  // Make room comes second to starting it now, and first where that is not offered.
  const offered = [
    ...(own.face.id === 'start' ? [roomStartNow] : []),
    ...(canMake ? [roomMakeRoom] : []),
    ...(line.mayTakeOut ? [roomTakeOutOfLine] : []),
    ...(line.level === 'full' && line.mayStartNow ? [roomStartAnyway] : []),
  ];
  const [face, ...menu] = offered;

  return { heading, line: said, row, action: { face: face.id === 'take-out' ? roomTakeOut : face, menu } };
}

/** The one line over a workspace that is held below its usual speed, which goes on for minutes after it stops being full. */
export const ROOM_SLOWED = 'Slower for now, to make room for other work. It speeds up by itself.';

/** What a tool that was started and finds no room says of itself: it starts by itself once there is. */
export const ROOM_NONE = 'There is no room for it right now.';

/** The notice after starting what waits: "Storybook is 2nd in line and starts by itself.", or a workspace by its title. */
export function roomToolNotice(label, line) {
  return `${ roomNamed({ kind: line.kind, what: label }) } is ${ roomInLine(line, { inside: true }) } and starts by itself.`;
}

// ── A conversation, an automation, the sign and the bell ──

/** A new conversation that waits: "2nd in line. Your message goes when there is room.". */
export function roomChatWords(line) {
  return `${ roomInLine(line) }. Your message goes when ${ line?.for === 'turn' ? 'its turn comes' : 'there is room' }.`;
}

/**
 * A chat at rest that was sent something from inside the cluster, which is kept until its agent runs: its place while it
 * waits for room, then how it left the line (`left`, one of the reading's `ended`), else that it rests. `mine` is false
 * for somebody who only reads it: they have no next message to send, and are told only that it goes once there is room.
 *
 * @param {{ line?: any, left?: any, agent?: string, mine?: boolean }} at
 * @returns {string}
 */
export function roomKeptWords({ line = null, left = null, agent = 'Claude', mine = true }) {
  if (line) {
    return `${ roomInLine(line) }. What was sent here goes when there is room${ mine ? ', or with your next message' : '' }.`;
  }
  const why = left?.how === 'failed' ? roomReason(left.why, `${ agent } did not start`) : left ? 'Taken out of line.' : `${ agent } is resting.`;

  return mine ? `${ why } What was sent here goes with your next message.` : '';
}

/** What waits in line under a chat's title: not the chat, but a message to it. '' for anything else. */
export function roomAboutWords(line) {
  return line?.wake ? 'A message to this chat' : '';
}

/** A chat in line, where only a mark says it: its title there, and the words beside it on a phone (ROOM_RUN). */
export function roomChatTitle(line) {
  return `${ ROOM_RUN }, ${ roomInLine(line, { inside: true }) }`;
}

/** The one link after roomChatWords or roomKeptWords, `{ id, label }` ('start' or 'make-room'), or null. */
export function roomChatAction(line, capacity) {
  if (line?.for === 'turn') {
    return null;
  }
  if (line?.level !== 'full') {
    return line?.mayStartNow ? roomStartNow : null;
  }

  return roomCanMake(capacity) ? roomMakeRoom : null;
}

/** A message to a conversation whose workspace is paused: it always goes, and its workspace starts for it first. */
export function roomWakeWords(line) {
  return line ? `Its workspace is ${ roomInLine(line, { inside: true }) }.` : 'Starting its workspace…';
}

/** An automation's run that waits: its word in a list, and what the run itself says. */
export const ROOM_RUN = 'Waiting for room';
export const ROOM_RUN_TAKEN_OUT = ROOM_TAKEN_OUT;
export function roomRunWords(line) {
  return `${ ROOM_RUN }, ${ roomInLine(line, { inside: true }) }. It runs by itself.`;
}

/** The person's own waiting things: an administrator's reading has everybody's. */
export function roomMine(capacity) {
  return (capacity?.line || []).filter((line) => line.mine !== false);
}

/** The sidebar's sign, `{ level, tone, text, count, word }`, or null when there is room or nobody knows. */
export function roomSign(capacity) {
  const level = roomLevel(capacity);

  if (level === 'ok') {
    return null;
  }
  const waiting = roomMine(capacity).length;

  return {
    level,
    tone:  level === 'full' ? 'error' : 'attention',
    text:  `This Rancher is ${ level }`,
    count: waiting ? `${ waiting } in line` : '',
    // Beside This Rancher in the footer's list.
    word:  level === 'full' ? 'Full' : 'Busy',
  };
}

/** The bell's three (design section 7), each about one thing by name or about several by their number. */
export function roomLateWords(lines) {
  return lines.length === 1 ? `${ lines[0].wake ? 'A message to ' : '' }${ roomNamed(lines[0]) } has waited over 30 minutes for room on this Rancher.` : `${ lines.length } things have waited over 30 minutes for room on this Rancher.`;
}

export function roomEasedWords(ended) {
  return `There was room again: ${ ended.length === 1 ? roomNamed(ended[0]) : `${ ended.length } things` } started.`;
}

export function roomFailedWords(ended) {
  return `${ roomNamed(ended) } did not start. ${ roomReason(ended.why, 'Workbench could not find out why') }`;
}

/** What the bell's item about a long wait does: both open the sheet. */
export function roomLateAction(capacity) {
  return { id: 'room', label: roomCanMake(capacity) ? 'Make room' : 'See the line' };
}
