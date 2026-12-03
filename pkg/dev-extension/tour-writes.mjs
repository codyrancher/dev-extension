/**
 * Which of the page's requests a guided tour lets out (tour-guard.ts holds the page to it while a tour plays): reads,
 * always; Rancher's who-am-I (a POST that reads) and its own preference saves, which it makes by itself as a person
 * moves between pages; a workspace page's own visit writes, which it makes by itself once a person is there (POST
 * prepare, presence and status/refresh on /workspaces/<name>/, held by visit-gate.mjs until then), by either road, and
 * prepare only unforced, since `?force=1` comes from a button; the Workbench's preferences answered as saved and never
 * sent; every other write refused, a workspace's other writes included.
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
