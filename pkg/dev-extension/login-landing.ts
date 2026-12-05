/**
 * Where a phone lands after it logs in, in the page (login-landing.mjs has the rules and why).
 *
 * Two hooks on the shell's router, made from the product's init (product.ts), which runs before the shell's first
 * navigation and on the login page too, since the bundle is served to it: every Workbench page this tab arrives at is
 * kept in sessionStorage, and on a phone a navigation into or out of Rancher's after-login dispatcher is sent on to that
 * page, or to Workbench's landing, instead of whichever Rancher page the account's landing preference names. Made once
 * the app had mounted, they missed both a Workbench page opened cold and the dispatcher of a cold `/dashboard/`, which
 * is where GitHub's sign-in and a bookmark of Rancher land. It reads and redirects only: no preference is written.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare.
 */
import { isNarrow } from './design/narrow';
import {
  BLANK_CLUSTER, DEV_PRODUCT, HOME_PAGE, HOME_ROUTE,
} from './config/constants';
import { LOGIN_LANDING_BACK_KEY, loginLanding, pageToRemember } from './login-landing.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let started = false;
let unhook: Array<() => void> = [];

function tabStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch (e) {
    return null;
  }
}

/** The full path of a route the router knows, or '' (a page of a release that no longer has it, or no route at all). */
function knownPath(router: Json, where: Json): string {
  if (!where) {
    return '';
  }
  try {
    const resolved = router.resolve(where);

    return resolved?.matched?.length ? String(resolved.fullPath || '') : '';
  } catch (e) {
    return '';
  }
}

function backPage(router: Json): string {
  try {
    return knownPath(router, tabStore()?.getItem(LOGIN_LANDING_BACK_KEY) || '');
  } catch (e) {
    return '';
  }
}

/** Keep this tab's page when it is a Workbench page to come back to. */
function remember(page: Json): void {
  if (pageToRemember(page?.path, { product: DEV_PRODUCT, home: HOME_PAGE })) {
    try {
      tabStore()?.setItem(LOGIN_LANDING_BACK_KEY, String(page.fullPath || page.path));
    } catch (e) {
      // A browser that will not keep it lands on Workbench's landing instead.
    }
  }
}

/** Start once, from the product's init with the shell's store, whose `$router` the shell sets before any extension loads. */
export function startLoginLanding(store: Json): void {
  const router = store?.$router;

  if (started || !router || typeof router.beforeEach !== 'function' || typeof router.afterEach !== 'function') {
    return;
  }
  started = true;

  // A bundle that starts after the first navigation, the live build after a sign-in, still keeps the page it is on.
  remember(router.currentRoute?.value);

  unhook.push(router.afterEach((to: Json, _from: Json, failure: Json) => {
    if (!failure) {
      remember(to);
    }
  }));

  // Two parameters, so the router reads the answer rather than waiting for a `next` that is never called.
  unhook.push(router.beforeEach((to: Json, from: Json) => {
    const where = loginLanding({
      narrow:   isNarrow(),
      fromName: String(from?.name || ''),
      toName:   String(to?.name || ''),
      toPath:   String(to?.path || ''),
      asked:    knownPath(router, store?.state?.prefs?.authRedirect),
      back:     backPage(router),
      product:  DEV_PRODUCT,
      home:     HOME_PAGE,
    });

    if (!where) {
      return true;
    }
    if ('path' in where) {
      const page = router.resolve(where.path);

      return {
        path: page.path, query: page.query, hash: page.hash, replace: true
      };
    }

    return router.hasRoute?.(HOME_ROUTE) ? {
      name: HOME_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER }, replace: true
    } : true;
  }));
}

/** Take both hooks off the router: the shell unloading the extension (its logout does) or the product going away. */
export function stopLoginLanding(): void {
  for (const off of unhook) {
    if (typeof off === 'function') {
      off();
    }
  }
  unhook = [];
  started = false;
}
