/**
 * How much room this Rancher has, who starts next when there is none, and which workspaces are slowed.
 *
 * Thirteen workspaces started in five minutes on a machine with twelve cores: each press looked harmless, since what
 * was started a minute ago had cost nothing yet, and Workbench itself stopped answering. So three rules live here:
 *
 *   - the level, `ok`, `busy` or `full`, counts what was just started at what its kind usually comes to;
 *   - what cannot start waits in one line, in turns between people, and never as an error to try again after;
 *   - the governor lowers the processor limit of the largest workspaces and tools while the machine is full.
 *
 * Pure and import-free: dev-api inlines it (scripts/gen-dev-api.mjs), the page reads the same words and node --test
 * loads it. Reading the machine, writing limits and keeping the line are dev-api/capacity.mjs's.
 */

export const CAPACITY_GIB = 1024 ** 3;

/** From roomy to full; a level's rank is its place here. */
export const CAPACITY_LEVELS = ['ok', 'busy', 'full'];

/** The settings when `dev-settings` says nothing. Percentages are of what is there less the reserve. */
export const CAPACITY_DEFAULTS = {
  guard: 'on', governor: 'on', reserveCores: 2, reservePercent: 15, busyAt: 75, fullAt: 90, memoryBusyAt: 80, memoryFullAt: 90, setupsAtOnce: 2,
};

/** The numbers each setting may be; anything else falls back to the default. */
const CAPACITY_RANGES = {
  reserveCores: [0, 256], reservePercent: [0, 75], busyAt: [10, 200], fullAt: [10, 200], memoryBusyAt: [10, 99], memoryFullAt: [10, 99], setupsAtOnce: [1, 20],
};

/**
 * What each kind of start usually comes to, in cores and GiB, measured on a twelve core node with the templates'
 * limits in mind. The one table: a start is counted at this until its real use is seen, or its time below has gone.
 */
export const CAPACITY_COSTS = {
  workspace:        { cores: 3, memory: 2 },
  start:            { cores: 0.5, memory: 0.5 },
  agent:            { cores: 1.5, memory: 1.5 },
  run:              { cores: 1.5, memory: 1.5 },
  'dev-server':     { cores: 2, memory: 3 },
  'extension-live': { cores: 2, memory: 3 },
  storybook:        { cores: 2, memory: 2 },
  rancher:          { cores: 2, memory: 3 },
  e2e:              { cores: 2, memory: 3 },
  firefox:          { cores: 0.5, memory: 1 },
  tool:             { cores: 1, memory: 1 },
};

/** How long a start is counted at its usual cost: an install or a build may take minutes to come to it. */
export const CAPACITY_COMING_MS = 5 * 60_000;
/**
 * The same for an agent, which costs what it will as soon as its CLI is up: the CLI has 30 s for that (`READY_MS` in
 * claude-stream-adapter.mjs), the rate it is read by covers 75 s, and the next reading is at most 15 s away.
 */
export const CAPACITY_AGENT_COMING_MS = 2 * 60_000;
/** How long a lower level has to last before it is said, so that a sign does not blink. */
export const CAPACITY_SETTLE_MS = 60_000;
/** How far under a threshold the level has to fall before it is left, in points. */
const CAPACITY_GAP = 10;
/** Waiting longer than this is said in the bell. */
export const CAPACITY_LATE_MS = 30 * 60_000;
/** How long somebody's last start counts against them in the turns between people. */
export const CAPACITY_SERVED_MS = 10 * 60_000;

/** How many conversations people may start on one full node within the time an agent takes to cost what it will. */
export const CAPACITY_PASSES = 3;

/** Pods left on a node that make it busy, and full. */
const CAPACITY_PODS_BUSY = 10;
const CAPACITY_PODS_FULL = 5;

export function capacityRank(level) {
  return Math.max(0, CAPACITY_LEVELS.indexOf(level));
}

/** `dev-settings`' `capacity`, a JSON string or an object, with the default for every part missing or invalid. */
export function capacitySettingsFrom(raw) {
  const out = { ...CAPACITY_DEFAULTS };
  let parsed = raw;

  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw || 'null');
    } catch {
      parsed = null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return out;
  }
  for (const [key, [low, high]] of Object.entries(CAPACITY_RANGES)) {
    const n = typeof parsed[key] === 'number' ? parsed[key] : NaN;

    if (n >= low && n <= high) {
      out[key] = key === 'setupsAtOnce' ? Math.floor(n) : n;
    }
  }
  for (const key of ['guard', 'governor']) {
    if (parsed[key] === 'off' || parsed[key] === false) {
      out[key] = 'off';
    }
  }
  // Busy above full would never be said, so the pair falls back together.
  for (const [busy, full] of [['busyAt', 'fullAt'], ['memoryBusyAt', 'memoryFullAt']]) {
    if (out[busy] >= out[full]) {
      out[busy] = CAPACITY_DEFAULTS[busy];
      out[full] = CAPACITY_DEFAULTS[full];
    }
  }

  return out;
}

/** The cores kept for Workbench and Rancher: at most a quarter, or a small machine would have no room at all. */
export function capacityReserve(cores, settings = CAPACITY_DEFAULTS) {
  return Math.min(Math.max(settings.reserveCores, cores * settings.reservePercent / 100), cores / 4);
}

/** What a kind of start usually comes to, in cores and bytes. */
export function capacityCost(kind, tool = '') {
  const cost = (kind === 'tool' && CAPACITY_COSTS[tool]) || CAPACITY_COSTS[kind] || CAPACITY_COSTS.tool;

  return { cores: cost.cores, memory: cost.memory * CAPACITY_GIB };
}

/** Whether a start still counts. An earlier dev-api kept a setup's start once it had ended, marked `over`, beside its agent's. */
export function capacityStillComing(start, now) {
  const agent = start.kind === 'agent' || start.kind === 'run';

  return !start.over && now - start.at < (agent ? CAPACITY_AGENT_COMING_MS : CAPACITY_COMING_MS);
}

/**
 * What was started lately and is still to come: each start's usual cost less what it was seen to use.
 *
 * One start counts for half the room at most, or a small machine would be full after a single one.
 *
 * @param starts `[{ kind, tool, at, cores, memory, limit }]`, `at` in ms, `cores` and `memory` the most it was seen to use,
 *   `limit` the cores it is held under, if it is: it comes to no more than that.
 */
export function capacityComing(starts, node, settings = CAPACITY_DEFAULTS, now = Date.now()) {
  const most = { cores: (node.cores - capacityReserve(node.cores, settings)) / 2, memory: node.memory / 4 };
  const out = { cores: 0, memory: 0, count: 0 };

  for (const start of starts || []) {
    if (!capacityStillComing(start, now)) {
      continue;
    }
    const usual = capacityCost(start.kind, start.tool);

    out.cores += Math.max(0, Math.min(usual.cores, most.cores, start.limit ?? Infinity) - (start.cores || 0));
    out.memory += Math.max(0, Math.min(usual.memory, most.memory) - (start.memory || 0));
    out.count += 1;
  }

  return out;
}

/**
 * The rank each measure gives, with every threshold lowered by `gap` points. Pressure is none of them: what is held by a
 * container's own limit counts as waiting for a core, so one that the governor slows would make an idle machine busy.
 */
function capacityMeasures(node, coming, settings, gap) {
  const room = node.cores - capacityReserve(node.cores, settings);
  const rank = (share, busy, full) => (share >= full - gap ? 2 : (share >= busy - gap ? 1 : 0));
  const cpu = (cores) => rank(100 * cores / room, settings.busyAt, settings.fullAt);
  const memory = (bytes) => (node.memory > 0 ? rank(100 * bytes / node.memory, settings.memoryBusyAt, settings.memoryFullAt) : 0);
  const left = node.podsOf > 0 ? node.podsOf - (node.pods || 0) : Infinity;

  return [
    ['processor', cpu(node.used)],
    ['memory', node.memoryPressure ? 2 : memory(node.memoryUsed)],
    ['pods', left < CAPACITY_PODS_FULL ? 2 : (left < CAPACITY_PODS_BUSY ? 1 : 0)],
    ['started', Math.max(cpu(node.used + coming.cores), memory(node.memoryUsed + coming.memory))],
  ];
}

/**
 * One node's level, and what is short.
 *
 * It goes up at once, and comes down only after the measures have been well under it for a minute.
 *
 * @param node `{ cores, used, memory, memoryUsed, pods, podsOf, memoryPressure }`, `used` over a minute.
 * @param held What this answered last for the node, or null.
 * @returns `{ level, reason, since, lowSince }`, to hand back next time.
 */
export function capacityLevel(node, coming, settings = CAPACITY_DEFAULTS, held = null, now = Date.now()) {
  const up = capacityMeasures(node, coming, settings, 0);
  const down = capacityMeasures(node, coming, settings, CAPACITY_GAP);
  const top = (measures) => Math.max(...measures.map(([, rank]) => rank));
  const first = (measures, rank) => (rank ? measures.find(([, r]) => r >= rank)?.[0] || '' : '');
  const was = held ? capacityRank(held.level) : 0;
  const say = (rank, reason, lowSince = 0) => ({
    level: CAPACITY_LEVELS[rank], reason, since: held && rank === was ? held.since : now, lowSince,
  });

  if (!held || top(up) > was) {
    return say(top(up), first(up, top(up)));
  }
  if (top(down) >= was) {
    return say(was, first(up, was) || first(down, was));
  }
  const lowSince = held.lowSince || now;

  if (now - lowSince < CAPACITY_SETTLE_MS) {
    return say(was, held.reason, lowSince);
  }

  return say(top(down), first(up, top(down)) || first(down, top(down)));
}

/** Whether a full node is short of memory or pods, and not of the processor alone. `said` is `capacityLevel`'s of it. */
export function capacityShort(node, coming, settings, said) {
  const beside = capacityMeasures({ ...node, used: 0 }, { cores: 0, memory: coming.memory }, settings, 0);

  return said.level === 'full' && (['memory', 'pods'].includes(said.reason) || beside.some(([, rank]) => rank === 2));
}

/** The node new work goes to: the one with the least asked for of those that take pods, as the scheduler prefers. */
export function capacityNodeForNew(nodes) {
  const open = (nodes || []).filter((node) => node.schedulable !== false);

  return open.sort((a, b) => (a.requested || 0) - (b.requested || 0) || a.name.localeCompare(b.name))[0] || null;
}

/**
 * The level a start is judged by. With the guard off there is always room; and when nothing of Workbench's uses the
 * machine, waiting for it would be waiting for ever, so one start goes at a time.
 */
export function capacityEffective(level, { settings = CAPACITY_DEFAULTS, ours = null, coming = 0, reason = '' } = {}) {
  const alone = !!ours && !coming && (reason === 'memory' ? ours.memory < CAPACITY_GIB : ours.cores < 0.5);

  return settings.guard === 'off' || alone ? 'ok' : level;
}

// -- The line --------------------------------------------------------------------------------

/**
 * Who is before whom: what was sent to the front first, then one of each person's in turn, the person served longest
 * ago first and each person's own in the order they asked. A message that wakes a chat comes from something that runs by
 * itself, seventeen in two minutes once, so it is behind all that the same person has started.
 *
 * @param entries `[{ id, owner, at, front, wake }]`, `front` the ms it was sent to the front, or 0.
 * @param served When each person's last one started, in ms.
 */
export function capacityOrder(entries, served = {}, now = Date.now()) {
  const byAge = (a, b) => !!a.wake - !!b.wake || a.at - b.at || String(a.id).localeCompare(String(b.id));
  const out = (entries || []).filter((e) => e.front).sort((a, b) => a.front - b.front || byAge(a, b));
  const waiting = new Map();

  for (const entry of (entries || []).filter((e) => !e.front).sort(byAge)) {
    waiting.set(entry.owner, [...(waiting.get(entry.owner) || []), entry]);
  }
  const last = new Map([...waiting.keys()].map((owner) => {
    const at = Number(served?.[owner]) || 0;

    return [owner, now - at < CAPACITY_SERVED_MS ? at : 0];
  }));
  let turn = now;

  while (waiting.size) {
    const [owner, own] = [...waiting].sort(([a, mine], [b, theirs]) => last.get(a) - last.get(b) || byAge(mine[0], theirs[0]))[0];

    out.push(own.shift());
    turn += 1;
    last.set(owner, turn);
    if (!own.length) {
      waiting.delete(owner);
    }
  }

  return out;
}

/** A conversation a person starts from the page: it is what they came for, so it does not wait for the processor. */
export function capacityByPerson(entry) {
  return entry.kind === 'agent' && entry.from === 'page';
}

/**
 * Each entry's place, what it waits for, and whether it may start now.
 *
 * Nobody passes somebody who waits for room. What waits only for its turn at being set up holds back nothing but the
 * other workspaces to set up. A person's own conversation passes them all while only the processor is short; at `full`
 * no more than its node's `passes` do, so that many started at once still take turns, and `past` says that it did.
 *
 * @param entries In `capacityOrder`'s order: `[{ kind, from, needs, forced, short, passes }]`, `needs` the highest level
 *   it starts at. On a cluster with several nodes each carries its own `node` and `level`, and holds back only what goes
 *   to the same node.
 */
export function capacityLine(entries, { level = 'ok', settingUp = 0, most = CAPACITY_DEFAULTS.setupsAtOnce } = {}) {
  const blocked = new Set();
  const passed = new Map();
  let turns = most - settingUp;

  return (entries || []).map((entry, i) => {
    const at = { entry, place: i + 1, of: entries.length };

    if (!entry.forced && capacityByPerson(entry)) {
      const past = (entry.level || level) === 'full';
      const before = passed.get(entry.node) || 0;
      const go = !past || (!entry.short && before < (entry.passes ?? CAPACITY_PASSES));

      if (past) {
        passed.set(entry.node, before + 1);
      }

      return { ...at, for: 'room', go, past: past && go };
    }
    if (!entry.forced && (blocked.has(entry.node) || capacityRank(entry.level || level) > capacityRank(entry.needs))) {
      blocked.add(entry.node);

      return { ...at, for: 'room', go: false };
    }
    if (entry.kind !== 'workspace') {
      return { ...at, for: 'room', go: true };
    }
    turns -= 1;

    return { ...at, for: 'turn', go: turns >= 0 };
  });
}

/**
 * How a start's `room` is read: the highest level it starts at, and whether it goes past the line. Whoever asks, it
 * waits only while this Rancher is full: at `busy` there are cores idle, which nobody's work should stand in line for.
 */
export function capacityAsk(room, { level = 'ok', admin = false } = {}) {
  const forced = room === 'now' && (level !== 'full' || !!admin);

  return { needs: forced ? 'full' : 'busy', forced };
}

/** Whether somebody may start an entry now: its owner while busy, an administrator while full. */
export function capacityMayStart(at, { level, mine, admin }) {
  return at.for === 'room' && !at.entry.forced && (level === 'full' ? !!admin : !!(mine || admin));
}

// -- The words -------------------------------------------------------------------------------

const CAPACITY_NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const CAPACITY_TOOL_NAMES = {
  'dev-server': 'dev server', 'extension-live': 'live build', storybook: 'Storybook', rancher: 'Rancher', e2e: 'e2e runner', firefox: 'Firefox',
};

/** `next`, `2nd`, `3rd`, `11th`, `21st`. */
export function capacityPlace(n) {
  if (n <= 1) {
    return 'next';
  }
  const tens = n % 100;
  const end = tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');

  return `${ n }${ end }`;
}

/** What a tool's kind is called in a sentence. */
export function capacityToolName(kind) {
  return CAPACITY_TOOL_NAMES[kind] || String(kind || 'tool');
}

function capacityWhy(at, level, most) {
  if (at.for === 'turn') {
    return `Waiting for its turn: ${ CAPACITY_NUMBERS[most] || most } ${ most === 1 ? 'workspace is' : 'workspaces are' } set up at a time.`;
  }

  return level === 'ok' ? 'Waiting for room: others are ahead in line.' : `Waiting for room: this Rancher is ${ level }.`;
}

/**
 * What a waiting start says on a command line, and on a page that does not know the line.
 * It always says that nothing has to be tried again, since an agent told only "no" tries in a loop.
 */
export function capacityText(at, { level = 'ok', most = CAPACITY_DEFAULTS.setupsAtOnce } = {}) {
  const { entry } = at;

  if (entry.wake) {
    // Read by another chat's agent as often as not, so "that chat" is the one that was written to.
    return `${ level === 'ok' ? 'Others are ahead in line' : `This Rancher is ${ level }` }, so that chat's agent has not started. Your message is kept and is delivered by itself when there is room: that chat is ${ capacityPlace(at.place) } in line. Do not send it again.`;
  }
  const place = `is ${ capacityPlace(at.place) } in line`;
  const said = {
    workspace: `${ entry.workspace } ${ place } and is made by itself. There is nothing more to do for it.`,
    start:     `${ entry.workspace } ${ place } and starts by itself. There is nothing more to do for it.`,
    // A person's own tool is known by the label it was given, never by its kind.
    tool:      `${ /^u-/.test(entry.tool) && entry.what ? entry.what : `The ${ capacityToolName(entry.tool) }` } ${ place } and starts by itself. Do other work, then check with: tools status`,
    agent:     `The conversation ${ place } and starts by itself, with its first message. There is nothing more to do for it.`,
    run:       `The run ${ place } and starts by itself.`,
  };

  return `${ capacityWhy(at, level, most) } ${ said[entry.kind] || said.start }`;
}

/** The setup's note, which a page draws after "Setting up: ". */
export function capacitySetupNote(at, { level = 'ok', most = CAPACITY_DEFAULTS.setupsAtOnce } = {}) {
  const why = at.for === 'turn'
    ? `${ CAPACITY_NUMBERS[most] || most } ${ most === 1 ? 'is' : 'are' } set up at a time`
    : (level === 'ok' ? 'others are ahead of it' : `this Rancher is ${ level }`);

  return `${ capacityPlace(at.place) } in line, as ${ why }`;
}

/** What `tools status` says in a workspace whose limit is lowered. */
export const CAPACITY_SLOWED_NOTE = 'This workspace is slower for now, to make room for other work on this Rancher. Give builds and tests longer before you call them failed.';

// -- What pausing would lose -----------------------------------------------------------------

/** What a workspace can be doing, the greater loss first. */
export const CAPACITY_DOING = ['rancher', 'own-tool', 'tests', 'command', 'working', 'asked', 'server', 'server-idle'];

/** A workspace using this much with no agent at work in it is running a command. */
export const CAPACITY_COMMAND_CORES = 0.25;

/**
 * What a workspace is doing, the greater loss first; an empty list is idle.
 *
 * `frozen` is a container that used exactly nothing over a minute, which even an idle one does not manage: somebody
 * stopped its processes by hand. What it was doing is still in its memory, so it is never called idle.
 *
 * @param about `{ cores, frozen, commandSince, agents: [{ state, since }], tools: [{ kind, own, label, since, idle }] }`,
 *   an agent's `state` being `working` or `asked`, and `idle` a server nobody has open.
 */
export function capacityDoing(about) {
  const out = [];
  const add = (kind, since, extra = {}) => out.push({ kind, since: since || '', ...extra });
  const agents = about.agents || [];
  const working = agents.filter((a) => a.state === 'working');

  for (const tool of about.tools || []) {
    if (tool.kind === 'rancher') {
      add('rancher', tool.since);
    } else if (tool.own) {
      add('own-tool', tool.since, { tool: tool.kind, what: tool.label || tool.kind });
    } else if (tool.kind === 'e2e' && !tool.idle) {
      add('tests', tool.since);
    } else if (['dev-server', 'storybook', 'extension-live'].includes(tool.kind)) {
      add(tool.idle ? 'server-idle' : 'server', tool.since, { tool: tool.kind });
    }
  }
  if (about.frozen || (!working.length && (about.cores || 0) >= CAPACITY_COMMAND_CORES)) {
    add('command', about.commandSince);
  }
  for (const [kind, some] of [['working', working], ['asked', agents.filter((a) => a.state === 'asked')]]) {
    if (some.length) {
      add(kind, some.map((a) => a.since || '').filter(Boolean).sort()[0]);
    }
  }

  return out.sort((a, b) => CAPACITY_DOING.indexOf(a.kind) - CAPACITY_DOING.indexOf(b.kind));
}

/** Whether pausing has to be asked about first: anything is lost but a server nobody has open. */
export function capacityAsksFirst(doing) {
  return (doing || []).some((d) => d.kind !== 'server-idle');
}

// -- The governor ----------------------------------------------------------------------------

/** No workspace or tool is lowered under this many cores, nor one that uses less. */
export const CAPACITY_FLOOR = 0.5;
/** The shortest time between two writes to one pod. */
export const CAPACITY_WRITE_MS = 30_000;
/** Shares of the node's cores: tighten from the first (or the second under pressure), let go from the third. */
const CAPACITY_TIGHT = 0.9;
/** Processor pressure: the share of a minute in which something waited for a core. */
const CAPACITY_PRESSURE = 40;
const CAPACITY_TIGHT_PRESSED = 0.8;
const CAPACITY_LOOSE = 0.75;
/** At this share the node is quiet, and every limit goes back. */
const CAPACITY_QUIET = 0.5;
/** A container at this share of its limit is held by it, so what it would use is not known. */
const CAPACITY_HELD = 0.9;
/** A change smaller than this share is not worth a write. */
const CAPACITY_STEP = 0.1;
/** Room is made to this many points under where a full node stops being full, and only once it is this far off. */
const CAPACITY_ROOM_UNDER = 5;
const CAPACITY_ROOM_BAND = 3;
/** How long after somebody last waited for the processor what was slowed stays slowed, or the two would take turns. */
export const CAPACITY_ROOM_MS = 5 * 60_000;
/**
 * The most a limit goes up by in one write, while at least the same part of it is used: given back whole, twenty of them
 * would fill the machine again before the next look. Not by CAPACITY_HELD, as use is a mean over a minute, and one whose
 * limit went up half a minute ago looks held by nothing.
 */
const CAPACITY_BACK = 2;
/** An answer of the apiserver that took this long was slow; this many in a row, and the machine is starving it. */
const CAPACITY_SLOW_MS = 1000;
const CAPACITY_SLOW_ROW = 2;

/**
 * Whether the apiserver is slow, from how long it took to answer (`ms`) and what this said before: from two slow answers
 * in a row until it has been quick for a minute. It is what a full machine takes down first, and Workbench asks it
 * every 15 s anyway, while the machine's own use is a mean over a minute.
 */
export function capacitySlow(ms, was = null, now = Date.now()) {
  const row = ms > CAPACITY_SLOW_MS ? (was?.row || 0) + 1 : 0;
  const slow = row >= CAPACITY_SLOW_ROW;
  const at = slow || (was?.slow && row) ? now : was?.at || 0;

  return { ms, row, at, slow: slow || (!!was?.slow && now - at < CAPACITY_SETTLE_MS) };
}

/** `250m`, `2`, `1500000000n`, or a number, in cores; null when there is none. */
export function capacityCores(quantity) {
  const m = /^(\d+(?:\.\d+)?)(n|u|m|k)?$/.exec(String(quantity ?? ''));

  return m ? Number(m[1]) * ({
    n: 1e-9, u: 1e-6, m: 1e-3, k: 1e3,
  }[m[2]] || 1) : null;
}

/** Cores as Kubernetes writes them, to the nearest 50m. */
export function capacityQuantity(cores) {
  return `${ Math.round(cores * 20) * 50 }m`;
}

/** Split `total` between what each asks for, so that nobody gets less than somebody who asked for more. */
function capacityShares(asks, total) {
  const out = asks.map(() => 0);
  let open = asks.map((_, i) => i);
  let left = total;

  while (open.length) {
    const each = Math.max(0, left) / open.length;
    const small = open.filter((i) => asks[i] <= each);

    if (!small.length) {
      open.forEach((i) => {
        out[i] = each;
      });
      break;
    }
    small.forEach((i) => {
      out[i] = asks[i];
      left -= asks[i];
    });
    open = open.filter((i) => !small.includes(i));
  }

  return out;
}

/** What works by itself, and is slowed before any workspace: tests, browsers and builds, but no Rancher. */
const capacityBackground = (c) => !!c.tool && c.tool !== 'rancher';

/**
 * The limits that make room for somebody who waits for the processor: the background tools' first and then the
 * workspaces', the largest brought down to the next largest, and only as far as it takes for the node to stop being full.
 *
 * What was lowered a moment ago still shows its old use, since a rate covers a minute: it is counted at its limit.
 *
 * @param mine  Those of `containers` that may be lowered.
 * @param floor `(container) => ` the least one may be given.
 * @returns `[{ key, limit, back }]`, as `capacityGovern`.
 */
function capacityMakeRoom(node, containers, mine, settings, floor) {
  const room = node.cores - capacityReserve(node.cores, settings);
  const aim = room * (settings.fullAt - CAPACITY_GAP - CAPACITY_ROOM_UNDER) / 100;
  const held = (c) => Math.min(c.use, c.limit ?? c.use);
  const sum = (some, of) => some.reduce((total, c) => total + of(c), 0);
  let used = node.used - sum(containers, (c) => c.use - held(c));
  const out = [];

  for (const some of [mine.filter(capacityBackground), mine.filter((c) => !capacityBackground(c))]) {
    if (used - aim > room * CAPACITY_ROOM_BAND / 100) {
      const at = (top) => (c) => Math.min(held(c), Math.max(floor(c), top));
      const left = sum(some, held) - (used - aim);
      let [low, high] = [0, Math.max(0, ...some.map(held))];

      // The most any of them may use, so that together they use what is `left`, or stand at their floors.
      for (let i = 0; i < 20; i++) {
        const top = (low + high) / 2;

        [low, high] = sum(some, at(top)) > left ? [low, top] : [top, high];
      }
      out.push(...some.filter((c) => held(c) - at(low)(c) >= 0.05).map((c) => ({ key: c.key, limit: at(low)(c), back: false })));
      used -= sum(some, held) - sum(some, at(low));
    }
  }

  return out;
}

/**
 * The limits to write on one node now, so that workspaces and tools together leave room for Workbench and Rancher, and
 * for whoever waits for the processor.
 *
 * The template's limit is the truth: `limit` below it is ours only when `ours` says so (the field's manager), and a
 * limit somebody else changed is left alone. Nothing here is remembered, so a restart changes nothing.
 *
 * While the apiserver is slow (capacitySlow) there is no time for steps: everything that is hungry goes to its floor at
 * once, and nothing is given back. On a machine less than half in use they are not what slows it, and are left alone.
 *
 * @param node `{ cores, used, pressure }`, `used` over a minute.
 * @param containers `[{ key, tool, template, request, limit, ours, use }]` in cores; `template` null for no limit.
 * @param when `slow` while the apiserver is; `wanted` while somebody waits for the processor there, or was just let past
 *   it on a full node; `lately` until nobody has for `CAPACITY_ROOM_MS`.
 * @returns `[{ key, limit, back }]`, `back` when it is the template's limit again.
 */
export function capacityGovern(node, containers, settings = CAPACITY_DEFAULTS, { slow = false, wanted = false, lately = false } = {}) {
  const share = node.used / node.cores;
  const full = (c) => c.template ?? node.cores;
  const lowered = (c) => c.ours && c.limit !== null && c.limit < full(c);
  const held = (c) => c.limit !== null && c.use >= CAPACITY_HELD * c.limit;
  const upTo = (c, limit) => {
    const next = c.use * CAPACITY_BACK >= c.limit ? Math.min(limit, CAPACITY_BACK * c.limit) : limit;

    return next >= full(c) ? { key: c.key, limit: full(c), back: true } : { key: c.key, limit: next, back: false };
  };

  if (settings.governor === 'off') {
    return containers.filter(lowered).map((c) => ({ key: c.key, limit: full(c), back: true }));
  }
  if (share <= CAPACITY_QUIET && (slow || (!wanted && !lately))) {
    return slow ? [] : containers.filter(lowered).map((c) => upTo(c, full(c)));
  }
  const floor = (c) => Math.max(CAPACITY_FLOOR, c.request || 0);
  const mine = containers.filter((c) => (lowered(c) || (c.limit ?? null) === c.template) && floor(c) < full(c) && (lowered(c) || c.use >= CAPACITY_FLOOR));

  if (slow) {
    return mine.filter((c) => (c.limit ?? node.cores) - floor(c) >= CAPACITY_STEP * (c.limit ?? node.cores)).map((c) => ({ key: c.key, limit: floor(c), back: false }));
  }
  if (wanted) {
    return capacityMakeRoom(node, containers, mine, settings, floor);
  }
  const tight = share >= CAPACITY_TIGHT || (share >= CAPACITY_TIGHT_PRESSED && (node.pressure || 0) >= CAPACITY_PRESSURE);
  const loose = share <= CAPACITY_LOOSE && !lately;

  if (!tight && !loose) {
    return [];
  }
  const reserve = capacityReserve(node.cores, settings);
  const others = Math.max(0, node.used - mine.reduce((sum, c) => sum + c.use, 0));
  const total = Math.max(node.cores / 2, node.cores - Math.max(reserve, others + reserve / 2));
  const asks = mine.map((c) => (held(c) ? full(c) : c.use));
  const shares = capacityShares(asks, total);
  const out = [];

  mine.forEach((c, i) => {
    const fits = shares[i] >= asks[i];
    const now = c.limit ?? node.cores;
    const next = fits ? full(c) : Math.min(full(c), Math.max(floor(c), shares[i]));

    if (next < now ? tight && now - next >= CAPACITY_STEP * now : loose && next > now && (fits || next - now >= CAPACITY_STEP * now)) {
      out.push(next < now ? { key: c.key, limit: next, back: false } : upTo(c, next));
    }
  });

  return out;
}

/** The governor's line in /system/health. */
export function capacityHealth({ settings = CAPACITY_DEFAULTS, supported = true, read = true, slowed = 0, refused = 0 } = {}) {
  if (settings.governor === 'off') {
    return { state: 'off', detail: 'Workspaces are not slowed when this Rancher is full: it is turned off in the settings.' };
  }
  if (supported === false) {
    return { state: 'unsupported', detail: 'Workspaces cannot be slowed when this Rancher is full: that needs Kubernetes 1.33 or newer.' };
  }
  if (!read) {
    return { state: 'unknown', detail: 'How much of this Rancher is in use could not be read, so nothing waits and nothing is slowed.' };
  }

  return {
    state:  'ready',
    detail: [slowed && `${ slowed } slowed for now, to make room for other work.`, refused && `${ refused } could not be slowed: Kubernetes refused the change.`].filter(Boolean).join(' '),
  };
}
