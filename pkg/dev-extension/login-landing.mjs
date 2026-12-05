/**
 * Where a phone lands after it logs in (login-landing.ts runs it in the page).
 *
 * Rancher's after-login dispatcher is its `index` route: a local user's login form pushes it, GitHub's bounce through
 * `/auth/verify` replaces onto it, and so does opening `/dashboard/`. It sends the tab to the account's "Login landing
 * page" preference, usually last-visited, which every browser signed in as the person moves, and so does every agent
 * that drives a dashboard as them. A phone that the session guard logged out of a Workbench page (onto
 * `auth/login?timed-out`, a full reload that keeps nothing of the page) came back on whichever Rancher page had been
 * visited last anywhere: Rancher's desktop layout, which has no phone layout (the person, 2026-12-05: "when logging in
 * on mobile the app automatically switches to desktop mode").
 *
 * So on a phone the dispatcher's answer is replaced, in this order: the page the person opened before they were asked
 * to sign in (Rancher's own `authRedirect`), the Workbench page this tab was on, Rancher's answer when it is a
 * Workbench page, else Workbench's landing (pages/Home.vue, which follows My Work's `landing`).
 * On a wider screen, including a phone asking for desktop sites, nothing changes. Nothing here writes a preference:
 * the account's landing page stays as the person set it. Plain functions and no browser, so node tests can reach them.
 */

/** This tab's last Workbench page, in sessionStorage: it survives the reload onto the login page and GitHub's bounce. */
export const LOGIN_LANDING_BACK_KEY = 'dev.login.back';

/** Rancher's after-login dispatcher (`shell/pages/index.vue`). */
export const LOGIN_LANDING_DISPATCHER = 'index';

/** The path without its query or hash. */
export function landingPathOf(path) {
  return String(path || '').split(/[?#]/)[0];
}

/** Whether a router path (without Rancher's `/dashboard` base) is one of Workbench's pages: `/<product>/c/<cluster>...`. */
export function workbenchPath(path, product = 'dev') {
  return new RegExp(`^/${ product }/c/[^/?#]+(?:[/?#]|$)`).test(String(path || ''));
}

/** Whether a page is one to come back to: a Workbench page other than its landing, which only decides and moves on. */
export function pageToRemember(path, { product = 'dev', home = 'home' } = {}) {
  return workbenchPath(path, product) && !new RegExp(`^/${ product }/c/[^/]+/${ home }/?$`).test(landingPathOf(path));
}

/**
 * Where a navigation goes instead, or null to let it go.
 *
 * - `narrow`: the window is phone-width (design/narrow.ts). Nothing changes otherwise.
 * - `toName`/`toPath`, `fromName`: the navigation. Going to the dispatcher is where the tab's own page wins, before
 *   Rancher loads anything for the page it would pick; leaving it is where Rancher's pick is checked, and a Rancher
 *   page becomes the tab's own page or Workbench's landing.
 * - `asked`: the page the person opened before they were asked to sign in (Rancher's `authRedirect`), or ''.
 * - `back`: this tab's last Workbench page, or '' (unknown to the router counts as none).
 *
 * Answers `{ path }` (go there) or `{ landing: true }` (Workbench's landing).
 *
 * @param {{ narrow?: boolean, fromName?: string, toName?: string, toPath?: string, asked?: string, back?: string, product?: string, home?: string }} nav
 * @returns {null | { path: string } | { landing: true }}
 */
export function loginLanding({
  narrow = false, fromName = '', toName = '', toPath = '', asked = '', back = '', product = 'dev', home = 'home',
} = {}) {
  if (!narrow) {
    return null;
  }
  if (toName === LOGIN_LANDING_DISPATCHER) {
    // A page asked for is the person's latest word: a Workbench one is gone to at once, any other is Rancher's to honor.
    if (asked) {
      return workbenchPath(asked, product) ? { path: asked } : null;
    }

    return pageToRemember(back, { product, home }) ? { path: back } : null;
  }
  if (fromName !== LOGIN_LANDING_DISPATCHER || workbenchPath(toPath, product)) {
    return null;
  }
  if (asked && landingPathOf(asked) === landingPathOf(toPath)) {
    return null;
  }

  // The tab's page again: a bundle that started after the first navigation (the live build in a tab opened at
  // `/dashboard/`) sees only this second one.
  return pageToRemember(back, { product, home }) ? { path: back } : { landing: true };
}
