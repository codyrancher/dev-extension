/**
 * Where a phone lands when it comes into Rancher, in the page (login-landing.mjs has the rules, the hooks and why).
 *
 * Made from the product's init (product.ts), which the shell runs inside its own `products` guard of the tab's first
 * navigation, on the login page too, since the bundle is served to it: every Workbench page this tab arrives at is kept
 * in sessionStorage, and on a phone an entry (Rancher's after-login dispatcher, its pick, or its Home opened by a load
 * or a sign-in) is sent on to that page, or to Workbench's landing, instead of whichever Rancher page the account's
 * landing preference names. It reads and redirects only: no preference is written.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare.
 */
import { isNarrow } from './design/narrow';
import {
  BLANK_CLUSTER, DEV_PRODUCT, HOME_PAGE, HOME_ROUTE,
} from './config/constants';
import { LOGIN_LANDING_BACK_KEY, installLoginLanding } from './login-landing.mjs';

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
