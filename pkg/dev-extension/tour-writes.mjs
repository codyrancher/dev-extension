/**
 * Which of the page's requests a guided tour lets out (tour-guard.ts holds the page to it while a tour plays): reads,
 * always; Rancher's who-am-I (a POST that reads) and its own preference saves, which it makes by itself as a person
 * moves between pages; a workspace page's own visit writes, which it makes by itself once a person is there (POST
 * prepare, presence and status/refresh on /workspaces/<name>/, held by visit-gate.mjs until then), by either road, and
 * prepare only unforced, since `?force=1` comes from a button; the Workbench's preferences answered as saved and never
 * sent, but for the player's own note that the tour was played; every other write refused, a workspace's other writes
 * included.
 *
 * Pure, for tests/tour-writes.test.mjs.
 */

const READS = ['GET', 'HEAD', 'OPTIONS'];

/** Writes that pass: Rancher's who-am-I, and its own preference saves. */
export const TOUR_WRITES_PASS = [/\/v1\/ext\.cattle\.io\.selfuser(\/|$|\?)/, /\/v1\/userpreferences(\/|$|\?)/];

/**
 * A workspace page's visit writes, by the aggregator's devapis/workspaces/proxy or dev-api's service proxy: the name in
 * dev-api's own shape for a workspace, and the query kept for the forced-prepare check.
 */
const TOUR_WRITES_VISIT = /\/(?:devapis\/workspaces\/proxy|proxy\/workspaces)\/[a-z0-9][a-z0-9-]*\/(prepare|presence|status\/refresh)(?:\?([^#]*))?$/;

/** Whether a write is one of those: a forced prepare is not, read the way dev-api reads `force`. */
function tourVisitWrite(method, url) {
  const match = method === 'POST' ? TOUR_WRITES_VISIT.exec(url) : null;

  return !!match && !(match[1] === 'prepare' && new URLSearchParams(match[2] || '').get('force') === '1');
}

/**
 * Writes answered as saved without being sent: the Workbench's preferences, by either of their roads (the aggregator's
 * devapis/prefs/proxy, or dev-api's service proxy, whose address api.ts alone spells out).
 */
export const TOUR_WRITES_ECHO = [/\/devapis\/prefs\/proxy\//, /\/proxy\/prefs\//];

/** 'read', 'pass', 'echo' or 'refuse', for a request's method and URL. */
export function tourWriteRule(method, url) {
  const m = String(method || 'GET').toUpperCase();
  const u = String(url || '');

  if (READS.includes(m)) {
    return 'read';
  }
  if (TOUR_WRITES_PASS.some((re) => re.test(u)) || tourVisitWrite(m, u)) {
    return 'pass';
  }
  if (TOUR_WRITES_ECHO.some((re) => re.test(u))) {
    return 'echo';
  }

  return 'refuse';
}

/** The preferences a write's body `{ ops }` names, or null when it is not operations. */
function tourPrefsPaths(body) {
  try {
    const { ops } = JSON.parse(String(body || ''));

    return Array.isArray(ops) ? ops.map((o) => String(o?.path || '')) : null;
  } catch (e) {
    return null;
  }
}

/** Whether a preferences write is the player's note that the person played the tour, sent as the tour starts. */
export function tourWriteIsPlayed(body) {
  const paths = tourPrefsPaths(body);

  return !!paths?.length && paths.every((path) => path === 'playedTours');
}

/**
 * Whether a preferences write the guard answers (TOUR_WRITES_ECHO), by its body `{ ops }`, changes one of the person's
 * choices: any operation but the inbox's marks (`inbox.<id>`), which say what the person has seen, not how they set
 * the page up, and which the page makes on its own as items arrive. A body that is not operations counts as a choice.
 */
export function tourWriteIsChoice(body) {
  const paths = tourPrefsPaths(body);

  return !paths || paths.some((path) => !path.startsWith('inbox.'));
}

/**
 * The localStorage keys that copy a person's preferences in this browser, which the page reads before the preferences
 * land: My Work's board (its tab, filter and view; NextUpWidget.vue) and interrupt duty (home/interrupt-duty.ts). A
 * tour's writes to the preferences are answered and never sent (TOUR_WRITES_ECHO), so these copies are the one place
 * a tour that picks a tab would leave it (the person, 2026-12-09: a tour's end puts the person's tab and filter back as
 * they were). The page's caches (the nav, the inbox's first-seen marks, the usage meters) are not choices, and are
 * left as the page keeps them.
 */
export const TOUR_STORAGE_COPIES = ['dev.nextUp.filter', 'dev.interruptDuty'];

/**
 * While a tour plays, each of those keys the page writes is noted with what it held before the tour's first write of
 * it and what the tour's page wrote last. When the tour ends, a key that still holds what the tour wrote goes back to
 * what it held; a key another tab wrote since is that tab's, and stays.
 *
 * Notes are `{ [key]: { before, wrote } }`, null for a key that was not there.
 */
export function tourStorageNote(notes, key, before, wrote) {
  const had = notes?.[key];

  return { ...notes, [key]: { before: had ? had.before : before, wrote } };
}

/** What to put back when the tour ends, `[{ key, value }]`, a null value taking the key out. `read(key)` is its value now. */
export function tourStoragePutBack(notes, read) {
  return Object.entries(notes || {})
    .filter(([key, n]) => n.before !== n.wrote && read(key) === n.wrote)
    .map(([key, n]) => ({ key, value: n.before }));
}

/** Notes as kept for a reload (a tab's sessionStorage, read back as JSON): only well-formed ones, anything else none. */
export function tourStorageNotes(raw) {
  const value = (v) => v === null || typeof v === 'string';

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  return Object.fromEntries(Object.entries(raw).filter(([, n]) => n && typeof n === 'object' && value(n.before) && value(n.wrote)).map(([key, n]) => [key, { before: n.before, wrote: n.wrote }]));
}
