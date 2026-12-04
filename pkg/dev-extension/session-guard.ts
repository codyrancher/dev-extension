/**
 * The session guard in the page (session-guard.mjs has the rules): when the person's Rancher session has ended, the
 * page logs out the way Rancher does, onto its login page saying the session timed out, instead of carrying on with
 * refusals it reads as something else.
 *
 * It asks only through the shell's own store, with one request the shell itself logs out on, so the logout is the
 * shell's: its extensions unloaded, `POST /v1/logout`, then `auth/login?timed-out` with the page to come back to
 * (the shell's `auth/logout` and `onLogout`). What makes it ask: a Workbench request that Rancher refused
 * (`noteRancherAnswer`, from devFetch and the pod-state reads), the tab coming back into view or focus, and a slow
 * beat while it is in view. Nothing while nobody is signed in, on Rancher's `/auth/...` pages, or while the tab is
 * hidden and nothing was refused.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare.
 */
import { dashboardStore, whenDashboardStore } from './dashboard-app';
import {
  SESSION_GUARD_CHECK_URL, SESSION_GUARD_EVERY_MS, sessionGuard, sessionGuardActive, sessionGuardRefused,
} from './session-guard.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

let started = false;
/** The guard while somebody is signed in, else null, so a refusal heard on the login page asks nothing. */
let guard: Json = null;
let every: ReturnType<typeof setInterval> | null = null;
let unwatch: (() => void) | null = null;
let cancelWait: (() => void) | null = null;

/** The router's path, without Rancher's `/dashboard` base; the address's own before the router exists. */
function routePath(store: Json): string {
  const path = store?.state?.$router?.currentRoute?.value?.path;

  return typeof path === 'string' ? path : window.location.pathname.replace(/^\/dashboard(?=\/)/, '');
}

/**
 * The one request, through the shell's `rancher` store and without `redirectUnauthorized: false`: a 401 to it is
 * the shell's own logout (plugins/steve/actions.js), and nothing here logs out by itself.
 */
async function checkSession(): Promise<string> {
  const store = dashboardStore();

  if (!store) {
    return 'unknown';
  }
  try {
    await store.dispatch('rancher/request', { url: SESSION_GUARD_CHECK_URL });

    return 'ok';
  } catch (e) {
    return Number((e as Json)?._status || (e as Json)?.response?.status || (e as Json)?.status) === 401 ? 'ended' : 'unknown';
  }
}

function pageActive(): boolean {
  const store = dashboardStore();

  return sessionGuardActive({ loggedIn: !!store?.getters?.['auth/loggedIn'], path: routePath(store) });
}

function startEvery(): void {
  if (!every) {
    every = setInterval(onEvery, SESSION_GUARD_EVERY_MS);
  }
}

function stopEvery(): void {
  if (every) {
    clearInterval(every);
    every = null;
  }
}

function onEvery(): void {
  if (document.visibilityState === 'visible') {
    guard?.ask('every');
  } else {
    stopEvery();
  }
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') {
    guard?.ask('visible');
    startEvery();
  } else {
    stopEvery();
  }
}

function onFocus(): void {
  guard?.ask('focus');
}

/** Signed in: a guard of its own for this sign-in, so one that ended the last session does not stay ended. */
function arm(): void {
  if (guard) {
    return;
  }
  guard = sessionGuard({ now: () => Date.now(), active: pageActive, check: checkSession });
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('focus', onFocus);
  if (document.visibilityState === 'visible') {
    startEvery();
  }
}

function disarm(): void {
  guard = null;
  stopEvery();
  document.removeEventListener('visibilitychange', onVisibility);
  window.removeEventListener('focus', onFocus);
}

/**
 * Start once, from the product's start (main.ts). Armed while the shell says somebody is signed in: the bundle is
 * served to the login page too (`rancher.noAuth`), and a local login does not load it again.
 */
export function startSessionGuard(): void {
  if (started) {
    return;
  }
  started = true;
  cancelWait = whenDashboardStore((store) => {
    const loggedIn = (getters: Json) => !!getters['auth/loggedIn'];

    if (loggedIn(store.getters)) {
      arm();
    }
    unwatch = store.watch((_state: Json, getters: Json) => loggedIn(getters), (now: boolean) => (now ? arm() : disarm()));
  });
}

/** Stop listening and asking: the shell unloading the extension (its logout does) or the product going away. */
export function stopSessionGuard(): void {
  cancelWait?.();
  cancelWait = null;
  unwatch?.();
  unwatch = null;
  disarm();
  started = false;
}

/**
 * One answer a Workbench request had from Rancher: its status, Rancher's `X-Api-Cattle-Auth` and, for agents-api's,
 * the service's version. A 401 that is Rancher refusing this tab's session (sessionGuardRefused) makes the guard ask;
 * a credential refused behind Rancher, or a service's own token, is not the person's session and asks nothing.
 */
export function noteRancherAnswer(answer: { status: number; cattleAuth?: string | null; version?: number }): void {
  if (guard && sessionGuardRefused(answer)) {
    guard.ask('refused');
  }
}
