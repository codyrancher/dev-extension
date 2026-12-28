// The desktop footer's one status item and the list it opens (the person, 2026-12-20: "collapse this into a tooltip";
// reviews/footer-status-design.md): the shared browser, the Ranchers, any setup stuck on its Rancher token and the
// person's machines (designs/machines/screens-s1.md, section 2), said as the first of four states that applies. Pure,
// for node tests; DevSidebar draws it.
import { sharedBrowserOf } from './shared-browser-status.mjs';
import { machineLabel, machineStatus } from './machine-words.mjs';

/**
 * How long a setup may wait on a Rancher token before the footer calls it stuck. Until then the hand-off is this page's
 * own chore, which usually finishes in seconds, and saying anything would be a problem that solves itself.
 */
export const TOKEN_GRACE_MS = 60_000;

/** The states, worst first: the item shows the first that applies, and the rest are only in the list. */
export const FOOTER_LEVELS = ['problem', 'low', 'working', 'up'];

const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

/**
 * One Rancher's row: its glyph and tone, the word beside it (none when it is up: its soft green disc says so), and,
 * when it is not up, what the item says of it (`says`) and a stable `code` for which problem it is.
 *
 * `clustersKnown` is whether the cluster list was read at all (it always holds this Rancher's own cluster): a ready
 * Rancher missing from a list that never came is unknown, not "not connected".
 */
export function rancherStatus(rancher, { clustersKnown = true, steps = 4 } = {}) {
  const name = rancher.name;
  const row = {
    kind: 'rancher', id: `rancher:${ rancher.id }`, rancher, name, glyph: 'dot', tone: 'done', word: '', detail: '', level: 'up', says: '', code: '',
  };

  if (rancher.phase === 'removing') {
    return {
      ...row, glyph: 'spinner', tone: 'waiting', word: 'Removing', level: 'working', says: `Removing ${ name }`,
    };
  }
  if (rancher.phase === 'error') {
    return {
      ...row, tone: 'error', word: 'Failed', detail: rancher.detail || '', level: 'problem', says: `${ name } failed`, code: 'failed',
    };
  }
  if (rancher.room) {
    const health = rancher.room.health;
    // A cluster from a cache written before `tight` existed says only how bad, until the first read replaces it.
    const worst = (rancher.room.tight || []).find((short) => short.health === health);
    const what = worst?.what || 'room';
    const free = worst ? `: ${ worst.free } free` : '';

    if (health === 'error') {
      return {
        ...row, tone: 'error', word: `Nearly out of ${ what }${ free }`, level: 'problem', says: `${ name } is nearly out of ${ what }`, code: what,
      };
    }
    if (health === 'warn') {
      return {
        ...row, tone: 'attention', word: `Low on ${ what }${ free }`, level: 'low', says: `${ name } is low on ${ what }`, code: what,
      };
    }

    return row;
  }
  // Made directly on EC2: up, and never one of this Rancher's clusters.
  if (rancher.direct && rancher.phase === 'ready') {
    return row;
  }
  // Up, and its cluster not among the clusters: it used to draw a spinner, as if it were still being made.
  if (rancher.phase === 'ready' && clustersKnown) {
    return {
      ...row, tone: 'error', word: 'Not connected', level: 'problem', says: `${ name } is not connected`, code: 'disconnected',
    };
  }
  if (rancher.kind === 'host' || rancher.phase === 'ready') {
    return { ...row, tone: 'muted', level: 'unknown' };
  }

  return {
    ...row, glyph: 'spinner', tone: 'waiting', word: `Creating · ${ Math.min(steps, (Number(rancher.step) || 0) + 1) } of ${ steps }`, level: 'working', says: `Creating ${ name }`,
  };
}

/**
 * The shared browser's row, from GET /system/health (an administrator's read), or null while nothing is known of it. While
 * Workbench is being set up (`settingUp`), one that does not answer is still being made.
 */
export function browserStatus(health, { settingUp = false } = {}) {
  const service = sharedBrowserOf(health);

  if (!service) {
    return null;
  }
  const row = {
    kind: 'browser', id: 'browser', name: 'Shared browser', glyph: 'dot', tone: 'done', word: '', detail: '', level: 'up', says: '', code: '',
  };

  if (service.state === 'starting' || (settingUp && service.state === 'down')) {
    return {
      ...row, tone: 'waiting', word: 'Starting', level: 'working', says: 'Shared browser starting',
    };
  }
  if (service.state === 'down') {
    return {
      ...row, tone: 'error', word: 'Not answering', detail: service.reason || '', level: 'problem', says: 'Shared browser not answering', code: 'down',
    };
  }

  return row;
}

/** A setup stuck on its Rancher token: a row that opens its workspace at its setup. */
export function setupStatus(wait) {
  const name = wait.title || wait.name;

  return {
    kind: 'setup', id: `setup:${ wait.name }`, workspace: wait.name, name, glyph: 'dot', tone: 'error', word: 'Setup is stuck', detail: '', level: 'problem', says: `${ name } setup is stuck`, code: 'stuck',
  };
}

/**
 * The setups that wait on a Rancher token, by workspace, from a setups frame: when this page first saw each wait (kept
 * from `before`), and whether this page's hand-off failed.
 */
export function tokenWaits(before, setups, now) {
  const out = {};

  for (const setup of setups || []) {
    if (setup?.state === 'waiting' && setup.needs === 'rancher-token' && setup.name) {
      const was = before?.[setup.name];

      out[setup.name] = {
        name: setup.name, title: setup.title || setup.name, since: was ? was.since : now, failed: !!was?.failed,
      };
    }
  }

  return out;
}

/** The waits the footer says are stuck: this page's hand-off failed, or the wait outlasted TOKEN_GRACE_MS. */
export function stuckSetups(waits, now) {
  return Object.values(waits || {}).filter((wait) => wait.failed || now - wait.since >= TOKEN_GRACE_MS);
}

/** When the next wait turns stuck, or null when none will: the page re-reads the footer then. */
export function nextStuckAt(waits) {
  const due = Object.values(waits || {}).filter((wait) => !wait.failed).map((wait) => wait.since + TOKEN_GRACE_MS);

  return due.length ? Math.min(...due) : null;
}

/**
 * One of the person's machines: its row in machine-words.mjs's words, and its problem's `code` its state, so the
 * problemKey names it as `machine:<id>:<state>` and a machine moving from one refusal to another is a new problem.
 */
export function machineRow(machine) {
  const status = machineStatus(machine);

  return {
    kind: 'machine', id: `machine:${ machine.id }`, machine, name: machine.name, ...status, code: status.level === 'problem' ? machine.state : '', label: machineLabel(machine),
  };
}

/** A row's accessible name: its name, with its word and detail when it is not up ("demo, low on disk: 3 GiB free"). */
function labeled(row) {
  return row.label ? row : { ...row, label: row.word ? `${ row.name }, ${ lower(row.word) }${ row.detail ? `, ${ row.detail }` : '' }` : row.name };
}

/**
 * The item and its list, or null when nothing is known yet (no item, as before).
 *
 * `admin`: the shared browser is the cluster's, and only an administrator's page reads it; everyone else's list is
 * their Ranchers and machines, and the item's name says so. `machines` are the person's own, in the order they were
 * added, after the Ranchers; the list ends with Add a machine, which is DevSidebar's and no row here. `settingUp`: Workbench
 * itself is being set up on this Rancher, which its page counts step by step, so nothing here says that all is up.
 */
export function footerStatus({
  ranchers = [], health = null, admin = false, stuck = [], clustersKnown = true, steps = 4, machines = [], settingUp = false,
} = {}) {
  const browser = admin ? browserStatus(health, { settingUp }) : null;
  const rows = [
    ...(browser ? [browser] : []),
    ...ranchers.map((rancher) => rancherStatus(rancher, { clustersKnown, steps })),
    ...stuck.map(setupStatus),
    ...machines.map(machineRow),
  ].map(labeled);

  if (!rows.length) {
    return null;
  }
  const group = admin ? 'Ranchers, machines and the shared browser' : 'Ranchers and machines';
  const at = (level) => rows.filter((row) => row.level === level);
  const problems = at('problem');
  const one = (list, many) => (list.length === 1 ? list[0].says : `${ list.length } ${ many }`);
  let said;

  if (problems.length) {
    said = {
      state: 'problem', glyph: 'dot', tone: 'error', words: one(problems, 'problems'),
    };
  } else if (settingUp) {
    said = {
      state: 'working', glyph: 'spinner', tone: 'waiting', words: 'Setting up',
    };
  } else if (at('low').length) {
    // A machine not set up or not answering is no shortage of room: the plural says so once one is among them.
    said = {
      state: 'low', glyph: 'dot', tone: 'attention', words: one(at('low'), at('low').some((row) => row.kind === 'machine') ? 'need a look' : 'low on room'),
    };
  } else if (at('working').length) {
    said = {
      state: 'working', glyph: 'spinner', tone: 'waiting', words: one(at('working'), 'in progress'),
    };
  } else {
    said = {
      state: 'up', glyph: 'dot', tone: 'done', words: 'All up',
    };
  }

  return {
    ...said,
    group,
    label:      `${ group }: ${ said.words }`,
    // Which problems, not how bad each is today: a disk's free figure moving is not a new problem.
    problemKey: problems.map((row) => `${ row.id }:${ row.code }`).join(' '),
    rows,
    browser:    !!browser,
  };
}

/** Whether a problem is up that the list has not been opened on since it appeared: what the item's disc pulses for. */
export function unseenProblems(problemKey, seenKey) {
  const seen = new Set(String(seenKey || '').split(' '));

  return String(problemKey || '').split(' ').filter(Boolean).some((id) => !seen.has(id));
}
