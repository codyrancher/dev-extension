/**
 * Which build a tab runs, stable or live: the entry gate's logic (docs/live-dev/plan.md §6.3 and §6.4).
 *
 * Rancher loads every listed extension on every page, the released `dev-extension` and, while an
 * experiment holds the live slot, `dev-extension-live`. Both are this package, so a page that let both
 * start would have two products, two drawers and two of every poll. index.ts asks this module which
 * one starts, before either has evaluated anything else: webpack evaluates a module only on its first
 * `require`, so a bundle that steps aside injects no stylesheet, starts no timer and installs nothing.
 *
 * Three rules:
 * - The channel is the tab's, for its life. It lives in sessionStorage (per tab, kept across reloads,
 *   route changes, cluster switches and sign-in), and `?dev-channel=live|stable` only sets it and is
 *   then taken off the URL. localStorage would switch every tab at once.
 * - One bundle per page: whichever claims the page first starts its product, and the other returns.
 * - The way back lives in the stable bundle: a live tab's pill is plain DOM drawn by the stable bundle's
 *   gate, so a live build that cannot start does not take its own escape hatch down with it.
 *
 * Page code that Chrome runs. Every browser function here is called as itself or on the object it
 * belongs to (`window.sessionStorage.getItem`, `window.location.reload`), never kept as a property of
 * something else: Chrome refuses that ("Illegal invocation") where node does not, which is how 0.3.798
 * broke every pull request view while every node test passed.
 */
import { LIVE_LIBRARY } from './live-tool.mjs';

export type Channel = 'stable' | 'live';

/**
 * The build's own channel, fixed when it was compiled. The release's vue.config.js defines it
 * `'stable'`; only the extension-live tool's config (live-tool.mjs) defines it `'live'`. Anything else
 * counts as stable, so a build that forgot to say is never taken for a live one.
 */
export const CHANNEL: Channel = process.env.DEV_CHANNEL === 'live' ? 'live' : 'stable';

/** This tab's channel, in sessionStorage. */
export const CHANNEL_KEY = 'dev.channel';

/**
 * Why a live tab is showing stable, in sessionStorage. Written when a live build on the page did not
 * start, or none came after a sign-in; the gate then starts stable on every load until the person asks
 * for live again, so a broken live build cannot make the tab wait, or reload, over and over.
 */
export const FALLBACK_KEY = 'dev.channel.fallback';

/** The query parameter that sets the channel: an Open live tab link carries `?dev-channel=live`. */
export const CHANNEL_PARAM = 'dev-channel';

/**
 * The live plugin's script, which is also its UMD global: Rancher gives a plugin's script the id
 * `${name}-${version}`, and the live UIPlugin is `dev-extension-live` at a fixed 1.0.0.
 */
export const LIVE_SCRIPT_ID = LIVE_LIBRARY;

/**
 * How long a live tab waits for a live build that is on the page but has not run yet.
 *
 * The entry is about 12.6 MB unminified, gzipped on the wire, and Rancher's proxy marks it no-store,
 * so every load downloads it whole (Phase 1, verified): a second or two on the LAN, several over a slow
 * link, and then about a second to evaluate. Twenty seconds leaves room for that, and is still short
 * enough that a tab whose live build hangs falls back while the person is still looking at it. When
 * nothing is on its way there is nothing to wait for: the gate decides at once (see stableStepsAside).
 */
export const LIVE_WAIT_MS = 20_000;

/** The pill's element. */
export const PILL_ID = 'dev-channel-pill';

/** What the pill and `__devChannel.fallback` say when no live build is on the page. */
export const NOT_RUNNING = 'the live build is not running';

/**
 * What both bundles share on the page: the channel that started its product, the one this tab wants,
 * why they differ, and what a live build that threw said. Kept under a registered symbol, which both
 * bundles reach.
 */
interface ChannelState {
  active?: Channel;
  wanted: Channel;
  fallback?: string;
  failed?: string;
}

/** What a check reads: `window.__devChannel`, a frozen copy. */
export type ChannelView = Readonly<ChannelState>;

const STATE = Symbol.for('dev-extension.channel');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Only when the window refused the shared state: this bundle's own, so its gate still decides. */
let fallbackState: ChannelState | null = null;

/**
 * The page's shared state, made by whichever bundle runs first.
 *
 * The two bundles are separate webpack runtimes with nothing in common but the window, so the state is
 * kept on the window under `Symbol.for`, which gives both the same key. `window.__devChannel` is only a
 * view of it: a getter that hands out a frozen copy, so a check can read it and nothing can switch a
 * tab by writing to it.
 */
function shared(): ChannelState {
  if (fallbackState) {
    return fallbackState;
  }
  const w = window as Any;
  let state: ChannelState | undefined = w[STATE];

  if (!state) {
    state = { wanted: 'stable' };
    const kept = state;

    try {
      Object.defineProperty(w, STATE, { value: kept });
      Object.defineProperty(w, '__devChannel', {
        enumerable: false,
        get:        () => channelView(kept),
      });
    } catch (e) {
      // Something else holds the name: the gate keeps working on this bundle's own copy.
      fallbackState = kept;

      return kept;
    }
  }

  return state;
}

function channelView(state: ChannelState): ChannelView {
  const view: ChannelState = { active: state.active, wanted: state.wanted };

  if (state.fallback) {
    view.fallback = state.fallback;
  }
  if (state.failed) {
    view.failed = state.failed;
  }

  return Object.freeze(view);
}

/**
 * The query string without `dev-channel`, every other parameter left as it was written.
 *
 * Split by hand rather than through URLSearchParams, which would write the rest back in its own
 * encoding (`%20` as `+`) and so change a URL it had no reason to touch.
 */
export function withoutChannelParam(search: string): string {
  if (!search || search === '?') {
    return search;
  }
  const kept = search.replace(/^\?/, '').split('&').filter((pair) => {
    const name = pair.split('=')[0];

    try {
      return decodeURIComponent(name.replace(/\+/g, ' ')) !== CHANNEL_PARAM;
    } catch (e) {
      return name !== CHANNEL_PARAM;
    }
  });

  return kept.length ? `?${ kept.join('&') }` : '';
}

/** The channel the URL asks for, if it asks: null when it does not, or asks for something unknown. */
export function channelParam(search: string): Channel | null {
  const pairs = (search || '').replace(/^\?/, '').split('&');
  let asked: string | null = null;

  for (const pair of pairs) {
    const at = pair.indexOf('=');
    const name = at < 0 ? pair : pair.slice(0, at);

    if (name === CHANNEL_PARAM) {
      asked = at < 0 ? '' : pair.slice(at + 1);
    }
  }

  return asked === 'live' || asked === 'stable' ? asked : null;
}

/** Take `?dev-channel=` off the address bar, leaving the page where it is. */
export function stripChannelParam(): void {
  try {
    const { pathname, search, hash } = window.location;
    const next = withoutChannelParam(search);

    if (next !== search) {
      window.history.replaceState(window.history.state, '', `${ pathname }${ next }${ hash }`);
    }
  } catch (e) {
    // A URL that cannot be rewritten keeps its parameter; the channel is already kept.
  }
}

/**
 * Read `?dev-channel=` once: save what it asks for, forget an old fallback (asking again is the retry),
 * and take it off the URL. Whatever it says, the parameter goes, so a reload of the page cannot repeat
 * an old request over what the tab has since been switched to.
 */
function takeChannelParam(): boolean {
  let search = '';

  try {
    search = window.location.search;
  } catch (e) {
    return false;
  }
  if (!new RegExp(`(^|[?&])${ CHANNEL_PARAM }(=|&|$)`).test(search)) {
    return false;
  }
  const asked = channelParam(search);

  if (asked) {
    try {
      window.sessionStorage.setItem(CHANNEL_KEY, asked);
      window.sessionStorage.removeItem(FALLBACK_KEY);
    } catch (e) {
      // Storage that refuses writes cannot hold a channel: the tab stays stable.
    }
  }
  stripChannelParam();

  return true;
}

/** The channel this tab keeps. Read from sessionStorage only: the URL just sets it. */
export function storedChannel(): Channel {
  try {
    return window.sessionStorage.getItem(CHANNEL_KEY) === 'live' ? 'live' : 'stable';
  } catch (e) {
    return 'stable';
  }
}

/** Why this live tab fell back to stable, or '' when it has not. */
export function storedFallback(): string {
  try {
    return window.sessionStorage.getItem(FALLBACK_KEY) || '';
  } catch (e) {
    return '';
  }
}

/**
 * The channel this tab wants: `?dev-channel=` first sets it, then it is read back from sessionStorage.
 * Both bundles ask; the first to ask takes the parameter off the URL, and the second reads the same.
 */
export function wantedChannel(internal?: Any): Channel {
  const state = shared();

  if (takeChannelParam()) {
    stripAfterRouter(internal);
  }
  state.wanted = storedChannel();

  return state.wanted;
}

/** Claim the page for one channel. The first claim wins; every later one is refused. */
export function claimPage(channel: Channel): boolean {
  const state = shared();

  if (state.active) {
    return false;
  }
  state.active = channel;

  return true;
}

/** Record why the live bundle could not start its product: the stable gate reads it, and so do checks. */
export function noteLiveFailure(error: unknown): void {
  const message = String((error as Any)?.message || error || 'it threw while starting').slice(0, 300);

  shared().failed = message;
}

/**
 * Whether somebody is signed in, as far as the shell knows when a plugin starts.
 *
 * At boot the shell has not yet marked anyone signed in (its router guard does that later), but it
 * has already listed the plugins through a request whose answer carries `X-Api-Cattle-Auth`, and its
 * store keeps that as `auth/fromHeader`: 'true' with a session, 'false' without one (read on Rancher
 * 2.15.1), 'none' when Rancher has no auth. After a local login the store says `auth/loggedIn`. With
 * no store, or no header, the answer is yes, so the gate decides now rather than waiting for a sign-in
 * that may never be announced.
 */
export function signedIn(internal: Any): boolean {
  const getters = internal?.store?.getters;

  if (!getters) {
    return true;
  }
  if (getters['auth/loggedIn']) {
    return true;
  }
  const header = getters['auth/fromHeader'];

  return header === undefined || header === null || `${ header }` !== 'false';
}

/**
 * Run `then` once the shell marks somebody signed in, watching its store rather than polling.
 *
 * After a local login the shell loads the plugins a second time and only then navigates; its router
 * guard marks the person signed in during that navigation (shell 3.0.11, pages/auth/login.vue and
 * the authentication guard). So when this fires, the second load has settled: a live plugin it listed
 * has either run or failed.
 */
function whenSignedIn(internal: Any, then: () => void): void {
  const store = internal?.store;

  if (!store || typeof store.watch !== 'function' || store.getters?.['auth/loggedIn']) {
    then();

    return;
  }
  const stop = store.watch((_state: Any, getters: Any) => !!getters['auth/loggedIn'], (now: boolean) => {
    if (now) {
      stop();
      then();
    }
  });
}

/**
 * Where the live plugin is on this page:
 * - `claimed`: it started its product;
 * - `broken`: it claimed the page and then threw while starting, so parts of it may be running;
 * - `declined`: it ran and did not claim, so nothing of it started;
 * - `pending`: its script is on the page and has not run;
 * - `absent`: there is no live script on the page.
 */
type LiveOutcome = 'claimed' | 'broken' | 'declined' | 'pending' | 'absent';

function liveOutcome(): LiveOutcome {
  const state = shared();

  if (state.active === 'live') {
    return state.failed ? 'broken' : 'claimed';
  }
  if (!document.getElementById(LIVE_SCRIPT_ID)) {
    return 'absent';
  }

  // A script runs and fires its load event in one task, and Rancher starts the plugin from that event,
  // so the live plugin's global with no claim means the live bundle has already run and did not start.
  // Its `default` is what tells that global from the script element: a page answers `window[id]` with
  // the element of that id until a script assigns the name (the rig found the gate taking a script still
  // downloading for one that had run).
  const global = (window as Any)[LIVE_SCRIPT_ID];

  return global && typeof global.default === 'function' ? 'declined' : 'pending';
}

function liveFailureReason(): string {
  const failed = shared().failed;

  return failed ? `the live build failed to start: ${ failed }` : 'the live build did not start';
}

/**
 * Reload the page as it is, without `?dev-channel=`: a parameter left in the URL would ask for the
 * channel again and undo the switch or the fallback the reload is for.
 */
export function reloadPage(): void {
  const { pathname, search, hash } = window.location;
  const next = withoutChannelParam(search);

  if (next === search) {
    window.location.reload();
  } else {
    window.location.replace(`${ pathname }${ next }${ hash }`);
  }
}

/** The pill's Stable ↩: this tab goes back to stable, for good, with one reload. */
function backToStable(): void {
  try {
    window.sessionStorage.setItem(CHANNEL_KEY, 'stable');
    window.sessionStorage.removeItem(FALLBACK_KEY);
  } catch (e) {
    // A tab whose storage refuses writes was never live: the reload shows stable either way.
  }
  reloadPage();
}

/** The pill's Retry live, after a fallback: forget why it fell back and load the page again. */
function retryLive(): void {
  try {
    window.sessionStorage.removeItem(FALLBACK_KEY);
  } catch (e) {
    // Nothing kept, nothing to forget.
  }
  reloadPage();
}

/**
 * Give the page to stable after the live build did not start. Stable cannot start in place: Rancher
 * applied this bundle's plugin when its gate returned, with nothing in it, so a reload is the only way
 * to start it. The note makes the next load start stable at once, and keeps it there until the person
 * asks for live again (Retry live, or `?dev-channel=live`).
 */
function fallBackByReload(why: string): void {
  const state = shared();
  let kept = false;

  state.fallback = why;
  try {
    window.sessionStorage.setItem(FALLBACK_KEY, why);
    kept = window.sessionStorage.getItem(FALLBACK_KEY) === why;
  } catch (e) {
    kept = false;
  }
  if (!kept) {
    // Without the note a reload would only wait for the same build again: the person decides instead,
    // and Stable ↩ is the way out (it sets the channel, which needs no note).
    drawPill('stuck', why);

    return;
  }
  drawPill('fallback', why);
  reloadPage();
}

/**
 * Wait for a live script that is on the page and has not run, at most LIVE_WAIT_MS.
 *
 * Listened for rather than polled: Rancher sets the script's `onload` before it adds the element, so
 * a listener added now runs after Rancher's own, which is where the live plugin starts. The one timer
 * is the bound, and it goes the moment the script answers.
 */
function awaitLive(): void {
  const script = document.getElementById(LIVE_SCRIPT_ID);

  if (!script) {
    settleLive();

    return;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  const finish = (ok: boolean, why: string) => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    script.removeEventListener('load', loaded);
    script.removeEventListener('error', refused);
    if (ok) {
      drawPill('live');
    } else {
      fallBackByReload(why);
    }
  };
  const loaded = () => finish(liveOutcome() === 'claimed', liveFailureReason());
  const refused = () => finish(false, 'the live build could not be loaded');

  script.addEventListener('load', loaded);
  script.addEventListener('error', refused);
  timer = setTimeout(() => finish(false, `the live build did not start within ${ LIVE_WAIT_MS / 1000 } s`), LIVE_WAIT_MS);
}

/**
 * Once signed in, after the stable gate stepped aside: the live plugin started, is on its way, or is
 * not coming. Not coming includes "not listed": the shell has finished its second load by now.
 */
function settleLive(): void {
  const outcome = liveOutcome();

  if (outcome === 'claimed') {
    drawPill('live');
  } else if (outcome === 'pending') {
    drawPill('waiting');
    awaitLive();
  } else {
    fallBackByReload(outcome === 'absent' ? NOT_RUNNING : liveFailureReason());
  }
}

/**
 * The stable bundle's gate in a tab whose channel is live: true when stable steps aside, false when it
 * should start now.
 *
 * - A fallback noted on an earlier load: stable starts, and the pill says why.
 * - Live started: stable steps aside, and the pill says LIVE.
 * - Live claimed the page and then threw: whatever part of it started is still running, so the page
 *   reloads and starts stable alone.
 * - Live ran and did not claim the page: nothing of it started, so stable starts now.
 * - Not signed in (the login page): nothing starts yet. The live plugin needs a session, and after a
 *   local login the shell loads it then (§4), so the gate waits for the sign-in and decides there.
 * - Live on its way: stable steps aside and waits for it, at most LIVE_WAIT_MS.
 * - No live plugin on the page: stable starts at once, and the pill says the live build is not running.
 */
export function stableStepsAside(internal: Any): boolean {
  const state = shared();
  const noted = storedFallback();

  if (noted) {
    state.fallback = noted;
    drawPill('fallback', noted);

    return false;
  }
  const outcome = liveOutcome();

  if (outcome === 'claimed') {
    drawPill('live');

    return true;
  }
  if (outcome === 'broken') {
    fallBackByReload(liveFailureReason());

    return true;
  }
  if (outcome === 'declined') {
    const why = liveFailureReason();

    // Kept, so the next load does not wait on the same build again.
    state.fallback = why;
    try {
      window.sessionStorage.setItem(FALLBACK_KEY, why);
    } catch (e) {
      // This load starts stable either way.
    }
    drawPill('fallback', why);

    return false;
  }
  if (!signedIn(internal)) {
    drawPill('signin');
    whenSignedIn(internal, settleLive);

    return true;
  }
  if (outcome === 'pending') {
    drawPill('waiting');
    awaitLive();

    return true;
  }
  state.fallback = NOT_RUNNING;
  drawPill('off', NOT_RUNNING);

  return false;
}

/**
 * The stable bundle's whole decision: whether its product starts on this page.
 *
 * A stable tab must never be left without its product by the gate itself, which is the one piece of
 * code every tab runs. So anything that goes wrong in here starts stable, unless the live bundle
 * already has the page.
 */
export function stableMayStart(internal?: Any): boolean {
  try {
    if (wantedChannel(internal) === 'live' && stableStepsAside(internal)) {
      return false;
    }

    return claimPage('stable');
  } catch (e) {
    try {
      const state = shared();

      if (state.active === 'live') {
        return false;
      }
      state.active = 'stable';
    } catch (ignored) {
      // No state at all: stable starts, as every tab did before the gate.
    }

    return true;
  }
}

/**
 * The live bundle's decision, the second line behind the served wrapper (§6.3, rule 2): it starts only
 * in a tab that wants live, has not fallen back, and whose page stable has not claimed. Anything that
 * goes wrong in here leaves the page to stable.
 */
export function liveMayStart(internal?: Any): boolean {
  try {
    return wantedChannel(internal) === 'live' && !storedFallback() && claimPage('live');
  } catch (e) {
    return false;
  }
}

// ── The pill ─────────────────────────────────────────────────────────────────────────────────────

type PillState = 'signin' | 'waiting' | 'live' | 'off' | 'fallback' | 'stuck';

const PILL_TEXT: Record<PillState, string> = {
  signin:   'LIVE · the live build starts after sign-in',
  waiting:  'LIVE · waiting for the live build',
  live:     'LIVE',
  off:      'STABLE · ',
  fallback: 'STABLE · ',
  stuck:    'LIVE failed · ',
};

/**
 * The pill, in the bottom-left corner of a live tab: what the tab runs, and the way back.
 *
 * Plain DOM with inline styles, no Vue and no stylesheet: it belongs to the stable bundle's gate, which
 * must draw it without starting the product, and without leaving a `<style>` on a page the live
 * bundle runs. Drawn again in place as the state moves.
 */
function drawPill(pill: PillState, why = ''): void {
  const host = document.body || document.documentElement;
  let el = document.getElementById(PILL_ID);

  if (!host) {
    return;
  }
  if (!el) {
    el = document.createElement('div');
    el.id = PILL_ID;
    el.setAttribute('role', 'status');
    el.style.cssText = [
      'position:fixed', 'left:8px', 'bottom:8px', 'z-index:2147483000', 'display:flex', 'gap:8px', 'align-items:center',
      'max-width:calc(100vw - 16px)', 'padding:4px 6px 4px 10px', 'border-radius:14px', 'font:12px/18px system-ui,sans-serif',
      'color:#fff', 'box-shadow:0 1px 4px rgba(0,0,0,.35)',
    ].join(';');
    host.appendChild(el);
  }
  const build = (window as Any).__devLiveConfig?.build;
  const text = pill === 'live' && build ? `LIVE #${ build }` : `${ PILL_TEXT[pill] }${ why }`;

  el.dataset.state = pill;
  el.style.background = pill === 'live' || pill === 'waiting' || pill === 'signin' ? '#b5179e' : '#5c5c70';
  el.textContent = '';
  const label = document.createElement('span');

  label.dataset.part = 'text';
  label.textContent = text;
  label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  el.appendChild(label);
  if (pill === 'fallback') {
    el.appendChild(pillButton('retry', 'Retry live', retryLive));
  }
  el.appendChild(pillButton('stable', 'Stable ↩', backToStable));
}

function pillButton(action: string, text: string, then: () => void): HTMLButtonElement {
  const button = document.createElement('button');

  button.type = 'button';
  button.dataset.action = action;
  button.textContent = text;
  button.style.cssText = 'all:unset;cursor:pointer;padding:0 8px;border-radius:10px;background:rgba(255,255,255,.22);white-space:nowrap';
  button.addEventListener('click', () => then());

  return button;
}

/**
 * After a live tab's page has settled, take `?dev-channel=` off the URL again.
 *
 * The shell's router reads the address when it is made, before any plugin runs, and its first
 * navigation writes that address back, parameter and all. So the gate strips it at once (for the
 * other bundle, which reads the same URL) and again when the router is ready.
 */
export function stripAfterRouter(internal: Any): void {
  const router = internal?.app?.router;

  if (!router || typeof router.isReady !== 'function') {
    return;
  }
  router.isReady().then(() => stripChannelParam(), () => undefined);
}
