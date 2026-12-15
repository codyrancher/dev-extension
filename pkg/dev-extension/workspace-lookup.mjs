// Whether a failed lookup of a workspace's Installation still answered (multi-user phase 1, S4; phase1-design.md 5.1).
//
// The workspace page says "<name> is restarting" and keeps asking only when nobody answered: a timeout, a dropped
// connection, a 5xx. Someone Rancher refuses (403), or who cannot see Workbench's Installations at all (no schema for
// the type, or a 404 for it), was answered, and asking again every five seconds would say "restarting" to them
// forever. Their page says it can't open the workspace instead, in the same words as a name that is not there, so
// it tells nobody whether a workspace they may not open exists.
//
// Plain JavaScript, so the tests run it as it ships.

/** The HTTP status a failed request carries: Rancher's store puts it in `_status`, devFetch in `status`. 0 for none. */
export function workspaceLookupStatus(error) {
  return Number(error?._status || error?.response?.status || error?.status) || 0;
}

/**
 * True when the failed lookup was a refusal, so the page can't open the workspace; false when nothing answered, so
 * the page waits. `canSeeInstallations` is whether this person's Rancher has the Installation type at all.
 *
 * 401 is not a refusal of the workspace: the session ended, and the shell sends the person to sign in again.
 */
export function workspaceLookupRefused(error, { canSeeInstallations = true } = {}) {
  if (!canSeeInstallations) {
    return true;
  }

  return [403, 404].includes(workspaceLookupStatus(error));
}
