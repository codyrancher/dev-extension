/**
 * Which of the page's requests a guided tour lets out (tour-guard.ts holds the page to it while a tour plays): reads,
 * always; Rancher's who-am-I (a POST that reads) and its own preference saves, which it makes by itself as a person
 * moves between pages; the Workbench's preferences answered as saved and never sent; every other write refused.
 *
 * Pure, for tests/tour-writes.test.mjs.
 */

const READS = ['GET', 'HEAD', 'OPTIONS'];

/** Writes that pass: Rancher's who-am-I, and its own preference saves. */
export const TOUR_WRITES_PASS = [/\/v1\/ext\.cattle\.io\.selfuser(\/|$|\?)/, /\/v1\/userpreferences(\/|$|\?)/];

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
  if (TOUR_WRITES_PASS.some((re) => re.test(u))) {
    return 'pass';
  }
  if (TOUR_WRITES_ECHO.some((re) => re.test(u))) {
    return 'echo';
  }

  return 'refuse';
}
