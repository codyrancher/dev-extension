/**
 * Where a phone lands when it comes into Rancher (login-landing.ts runs it in the page).
 *
 * Rancher's after-login dispatcher is its `index` route: a local user's login form pushes it, GitHub's bounce through
 * `/auth/verify` replaces onto it, and so does opening `/` or `/dashboard/`. It sends the tab to the account's "Login
 * landing page" preference, usually last-visited, which every browser signed in as the person moves, and so does every
 * agent that drives a dashboard as them. Rancher's Home (`home`) is the dispatcher's own fallback, and where a tab,
 * a bookmark or a home-screen icon saved on it opens. A phone that came in either way landed on Rancher's desktop
 * layout, which has no phone layout (the person, 2026-12-05: "when logging in on mobile the app automatically switches
 * to desktop mode"; 2026-12-06: "it seems we still start in desktop mode when first logging in").
 *
 * So on a phone an entry is replaced, in this order: the Workbench page the person opened before they were asked to
 * sign in (Rancher's own `authRedirect`), the Workbench page this tab was on, the dispatcher's pick when it is a
 * Workbench page, else Workbench's landing (pages/Home.vue, which follows My Work's `landing`). An entry is a
 * navigation into the dispatcher, a load or a sign-in that opens Rancher's Home, or the dispatcher's own pick. Rancher
 * never records either page as last visited (its record-last-route guard: "the default pages on login"), so neither
 * counts as a page somebody asked for. Any other Rancher page named in the address, or asked for before signing in, is
 * left to Rancher, and so is every page the person goes to once the tab is open. On a wider screen, including a phone
 * asking for desktop sites, nothing changes. Nothing here writes a preference: the account's landing page stays as the
 * person set it. Plain functions and no browser, so node tests can reach them.
 */

/** This tab's last Workbench page, kept by the tab: it survives the reload onto the login page and GitHub's bounce. */
export const LOGIN_LANDING_BACK_KEY = 'dev.login.back';

/** Rancher's after-login dispatcher (`shell/pages/index.vue`). */
export const LOGIN_LANDING_DISPATCHER = 'index';

/** Rancher's Home (`shell/pages/home.vue`): the dispatcher's fallback, and the page a saved Rancher tab opens on. */
export const LOGIN_LANDING_RANCHER_HOME = 'home';

/** The two Rancher routes that are ways in rather than pages anybody asks for. */
const LOGIN_LANDING_ENTRIES = [LOGIN_LANDING_DISPATCHER, LOGIN_LANDING_RANCHER_HOME];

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
 * - `first`: the tab's first navigation since its page loaded (from the router's start, which matches no route).
 * - `toName`/`toPath`, `fromName`: the navigation. Going to the dispatcher is where the tab's own page wins, before
 *   Rancher loads anything for the page it would pick; leaving it is where Rancher's pick is checked, and a Rancher
 *   page becomes the tab's own page or Workbench's landing. Rancher's Home opened by a load or a sign-in is the same.
 * - `asked`/`askedName`: the page the person opened before they were asked to sign in (Rancher's `authRedirect`) and
 *   its route name, or ''. The dispatcher or Rancher's Home asked for that way is no page in particular.
 * - `back`: this tab's last Workbench page, or '' (unknown to the router counts as none).
 *
 * Answers `{ path }` (go there) or `{ landing: true }` (Workbench's landing).
 *
 * @param {{ narrow?: boolean, first?: boolean, fromName?: string, toName?: string, toPath?: string, asked?: string, askedName?: string, back?: string, product?: string, home?: string }} nav
 * @returns {null | { path: string } | { landing: true }}
 */
export function loginLanding({
  narrow = false, first = false, fromName = '', toName = '', toPath = '', asked = '', askedName = '', back = '', product = 'dev', home = 'home',
} = {}) {
  if (!narrow || workbenchPath(toPath, product)) {
    return null;
  }
  const named = asked && !LOGIN_LANDING_ENTRIES.includes(askedName) ? asked : '';
  const mine = pageToRemember(back, { product, home }) ? { path: back } : null;

  if (toName === LOGIN_LANDING_DISPATCHER) {
    // A page asked for is the person's latest word: a Workbench one is gone to at once, any other is Rancher's to honor.
    if (named) {
      return workbenchPath(named, product) ? { path: named } : null;
    }

    // With no page of its own the dispatcher picks, and its pick is checked as it leaves (below).
    return mine;
  }
  const fromDispatcher = fromName === LOGIN_LANDING_DISPATCHER;
  const signingIn = /^auth(?:-|$)/.test(fromName);

  if (!fromDispatcher && !(toName === LOGIN_LANDING_RANCHER_HOME && (first || signingIn))) {
    return null;
  }
  if (named && landingPathOf(named) === landingPathOf(toPath)) {
    return null;
  }

  // The tab's page again: a bundle that started after the first navigation (the live build after a sign-in) sees only
  // the dispatcher's pick.
  return mine || { landing: true };
}

/**
 * Put the two hooks on the shell's router, and answer how to take them off.
 *
 * - An `afterEach` keeps every Workbench page the tab arrives at (`keep`), and the page it is on now, which a bundle
 *   started after the first navigation arrived at before its hooks did.
 * - The redirect is a `beforeResolve`, not a `beforeEach`. The product's init that installs it runs inside the shell's
 *   own `products` beforeEach of the tab's first navigation, and vue-router has already taken that navigation's list
 *   of beforeEach guards by then: a beforeEach added there sees only the next navigation, which is why a cold
 *   `/dashboard/home` stayed on Rancher's Home. The router reads its beforeResolve guards only once every beforeEach has
 *   passed, so one added there sees the first navigation too. It runs after the shell's own guards, so a tab that is
 *   not signed in has already been sent to the login page, and it answers with a value (two parameters, no `next`).
 *
 * `env`: `narrow()`, `asked()` (the route Rancher keeps as `authRedirect`), `back()` (the kept page), `keep(fullPath)`,
 * `landing` (Workbench's landing route), `product`, `home`.
 */
export function installLoginLanding(router, env) {
  const product = env.product || 'dev';
  const home = env.home || 'home';
  const known = (where) => {
    if (!where) {
      return null;
    }
    try {
      const resolved = router.resolve(where);

      return resolved?.matched?.length ? { path: String(resolved.fullPath || ''), name: String(resolved.name || '') } : null;
    } catch (e) {
      return null;
    }
  };
  const keepPage = (page) => {
    if (pageToRemember(page?.path, { product, home })) {
      env.keep(String(page.fullPath || page.path));
    }
  };

  keepPage(router.currentRoute?.value);

  const offAfter = router.afterEach((to, _from, failure) => {
    if (!failure) {
      keepPage(to);
    }
  });
  const offGuard = router.beforeResolve((to, from) => {
    const asked = known(env.asked());
    const where = loginLanding({
      narrow:    !!env.narrow(),
      first:     !from?.matched?.length,
      fromName:  String(from?.name || ''),
      toName:    String(to?.name || ''),
      toPath:    String(to?.path || ''),
      asked:     asked?.path || '',
      askedName: asked?.name || '',
      back:      known(env.back())?.path || '',
      product,
      home,
    });

    if (!where) {
      return true;
    }
    // `replace`: Back never returns to the entry, which would send it on again.
    if ('path' in where) {
      const page = router.resolve(where.path);

      return {
        path: page.path, query: page.query, hash: page.hash, replace: true
      };
    }

    return router.hasRoute?.(env.landing.name) ? { ...env.landing, replace: true } : true;
  });

  return [offAfter, offGuard];
}
