/**
 * Where a phone lands when it comes into Rancher, in the page (login-landing.mjs has the rules, the hooks and why).
 *
 * Made from the product's init (product.ts), which the shell runs inside its own `products` guard of the tab's first
 * navigation, on the login page too, since the bundle is served to it: every Workbench page this tab arrives at is kept
 * in sessionStorage, and on a phone an entry (Rancher's after-login dispatcher, its pick, or its Home opened by a load
 * or a sign-in) is sent on to that page, or to Workbench's landing, instead of whichever Rancher page the account's
 * landing preference names. And on any width, Rancher's login page (any but an error's, in a tab Workbench was in; the
 * timed-out one in any tab) asks Rancher once whether the session is still live, and when it is goes back to this tab's
 * page: the login page left in history under the first page after a sign-in is what a Back landed on, and read as a
 * logout. It reads and redirects only: no preference is written.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare.
 */
import { isNarrow } from './design/narrow';
import {
  BLANK_CLUSTER, DEV_PRODUCT, HOME_PAGE, HOME_ROUTE,
} from './config/constants';
import {
  LOGIN_LANDING_BACK_KEY, LOGIN_STALE_KEY, installLoginLanding, installStaleLoginReturn,
} from './login-landing.mjs';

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

function backPage(): string {
  try {
    return tabStore()?.getItem(LOGIN_LANDING_BACK_KEY) || '';
  } catch (e) {
    return '';
  }
}

function keep(fullPath: string): void {
  try {
    tabStore()?.setItem(LOGIN_LANDING_BACK_KEY, fullPath);
  } catch (e) {
    // A browser that will not keep it lands on Workbench's landing instead.
  }
}

function lastStaleReturn(): number {
  try {
    return Number(tabStore()?.getItem(LOGIN_STALE_KEY) || 0);
  } catch (e) {
    return 0;
  }
}

function noteStaleReturn(at: number): void {
  try {
    tabStore()?.setItem(LOGIN_STALE_KEY, String(at));
  } catch (e) {
    // Not kept: the next stale login page in this tab asks Rancher again, and a refused session still stays on it.
  }
}

/**
 * Rancher's own answer to whether this tab's session is live, asked plainly rather than through the shell's store, which
 * logs out on a 401: on a login page a session that has ended just stays there.
 */
async function sessionAnswer(): Promise<{ status: number, cattleAuth: string }> {
  try {
    const res = await fetch('/v3/users?me=true', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });

    return { status: res.status, cattleAuth: String(res.headers.get('x-api-cattle-auth') || '') };
  } catch (e) {
    return { status: 0, cattleAuth: '' };
  }
}

/** A page restored from the back/forward cache runs no router, and comes back through `pageshow` alone. */
function onRestored(fn: () => void): () => void {
  const listener = (event: PageTransitionEvent) => {
    if (event.persisted) {
      fn();
    }
  };

  window.addEventListener('pageshow', listener);

  return () => window.removeEventListener('pageshow', listener);
}

/** Start once, from the product's init with the shell's store, whose `$router` the shell sets before any extension loads. */
export function startLoginLanding(store: Json): void {
  const router = store?.$router;

  if (started || !router || typeof router.beforeResolve !== 'function' || typeof router.afterEach !== 'function') {
    return;
  }
  started = true;

  unhook = installLoginLanding(router, {
    narrow:  isNarrow,
    asked:   () => store?.state?.prefs?.authRedirect,
    back:    backPage,
    keep,
    landing: { name: HOME_ROUTE, params: { product: DEV_PRODUCT, cluster: BLANK_CLUSTER } },
    product: DEV_PRODUCT,
    home:    HOME_PAGE,
  });
  unhook.push(...installStaleLoginReturn(router, {
    location: () => ({ pathname: window.location.pathname, search: window.location.search }),
    answer:   sessionAnswer,
    back:     backPage,
    last:     lastStaleReturn,
    note:     noteStaleReturn,
    now:      () => Date.now(),
    go:       (href: string) => window.location.replace(href),
    onShow:   onRestored,
    product:  DEV_PRODUCT,
    home:     HOME_PAGE,
  }));
}

/** Take the hooks off: the shell unloading the extension (its logout does) or the product going away. */
export function stopLoginLanding(): void {
  for (const off of unhook) {
    if (typeof off === 'function') {
      off();
    }
  }
  unhook = [];
  started = false;
}
