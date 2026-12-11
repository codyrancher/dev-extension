// What the setup gate draws in place of Workbench's pages, if anything: one rule for DevShell (it holds the pages exactly
// when this is not '') and for ClusterSetup (which card). Two copies of it drifted once, and a page held with nothing to
// draw is a blank page (phase2-checks.md N=21, C's page), so there is one.

/**
 * The gate's view, '' for none (the pages draw):
 * - `no-access`: GET /me refused as well as /live, someone with no road to Workbench (design review R4-M1). DevShell
 *   draws it on every route; it is an end.
 * - `drawer`: GET /me answered a record and the person is not an administrator (decision 17, design review §12): the
 *   drawer is theirs and the pages are not yet, so every route draws one state that opens it.
 * - `blocked`: dev-api not answering a page that is not an administrator's (`needs-admin`).
 * - `finish`: waiting on Finish (multi-user P2.13 part 3).
 * - `consent`, `progress`, `ready`, `removing`, `removed`: setup and removal (P2's design 1.2 to 2.5).
 * - `checking`: a page that is not an administrator's, before dev-api has said whether it may open Workbench. Its
 *   pages are not drawn on a guess, so nothing of theirs is read or shown first (R4-M1's "Checking").
 * - `notice`, `remove-review`: previews only.
 *
 * `preview` is `?setup-gate=` (install-previews.mjs): a known one draws its state; an unknown one changes nothing.
 * `page` is ClusterSetup drawn at the top of the setup page, where an administrator sees the rows.
 */
export function gateView({
  preview = '', noAccess = false, drawerOnly = false, phase = '', admin = null, checked = false, readyCard = false, setupStartedAt = 0, setupDoneAt = 0, removalActive = false, removalDone = false, page = false,
} = {}) {
  const p = String(preview || '');

  if (p === 'notice' || p === 'remove-review' || p === 'no-access' || p === 'drawer') {
    return p;
  }
  if (p === 'down') {
    return 'blocked';
  }
  if (p.startsWith('finish')) {
    return 'finish';
  }
  if (p === 'consent' || p.startsWith('checks-')) {
    return 'consent';
  }
  for (const view of ['progress', 'ready', 'removing', 'removed']) {
    if (p.startsWith(view)) {
      return view;
    }
  }
  if (noAccess) {
    return 'no-access';
  }
  if (drawerOnly) {
    return 'drawer';
  }
  if (removalDone) {
    return 'removed';
  }
  if (removalActive) {
    return 'removing';
  }
  if (readyCard) {
    return 'ready';
  }
  if (phase === 'needs-admin') {
    return 'blocked';
  }
  if (phase === 'needs-finish') {
    return 'finish';
  }
  if (phase === 'needs-consent') {
    return 'consent';
  }
  // While setup this page started (or follows) is under way, the rows stay up even once dev-api answers.
  if (phase === 'bootstrapping' || (setupStartedAt && !setupDoneAt) || (page && admin)) {
    return 'progress';
  }
  if (admin === false && !checked) {
    return 'checking';
  }

  return '';
}
