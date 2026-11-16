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
 *   gate, so a live build that cannot start does not take its own escape hatch down with it. The same
 *   pill offers an admin's stable tab the way in (Live, Open live tab) while the live plugin is on the page,
 *   and in a live tab says when a newer build is ready (the live product's news, tellPill); nothing
 *   reloads by itself (decision 6). The Dev menu's Live section (components/LiveMenu.vue) offers the same
 *   switches through the functions exported here; it is a convenience drawn by whichever product runs, so
 *   the pill stays the guaranteed way back.
 *
 * The parameter is taken out of the shell's first route as well as the address bar, and every reload the
 * gate makes is marked, so a parameter left in an address can never ask for live again on the reload that
 * was meant to leave it (Phase 3's first fix).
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
 * When the gate last reloaded this tab, in sessionStorage, for the load that follows: a `?dev-channel=` still in
 * the address then is a leftover of the load that reloaded, not a new ask, so it is taken off and not obeyed.
 * Without this, a live build that claims the page and throws would reload to stable and the leftover parameter
 * would ask for live again, and clear the fallback note, on every load (found in Phase 2's live check).
 */
export const RELOAD_KEY = 'dev.channel.reload';

/** How long the reload marker speaks for: a reload is seconds, so an older one belongs to a load the gate never reached. */
export const RELOAD_FRESH_MS = 60_000;

/** The event the live product sends the pill the slot's news on (live-feed.ts): a new build, a failed one, a stop. */
export const NEWS_EVENT = 'dev-extension:live-news';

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
  /** The live build this page runs, as the served wrapper numbered it: set when the live bundle claims the page. */
  build?: number;
  /** What the slot last said, for the pill (tellPill): kept here so a pill drawn after the news still has it. */
  news?: LiveNews;
}

/**
 * The slot's news, as the live product hands it to the pill: the build the tool serves now, the newest compile and
 * how it went, and whether the slot is still held at all. Nothing else of the slot's record reaches the pill.
 */
export interface LiveNews {
  serving: number;
  build: number;
  state: string;
  held: boolean;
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
  if (state.build) {
    view.build = state.build;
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

/** A path, query and hash (`/a/b?x=1#c`) without `dev-channel` in its query, the rest as it was. */
export function withoutChannelParamIn(fullPath: string): string {
  const text = String(fullPath || '');
  const hashAt = text.indexOf('#');
  const head = hashAt < 0 ? text : text.slice(0, hashAt);
  const hash = hashAt < 0 ? '' : text.slice(hashAt);
  const queryAt = head.indexOf('?');

  if (queryAt < 0) {
    return text;
  }

  return `${ head.slice(0, queryAt) }${ withoutChannelParam(head.slice(queryAt)) }${ hash }`;
}

/**
 * Take the parameter out of the route the shell is about to navigate to first.
 *
 * Shell 3.0.11 resolves the address before any plugin runs (initialize/app-extended.js: `context.route` is
 * `router.resolve()` of the location), waits for every plugin to load, and only then makes its first navigation,
 * a replace to that route's `fullPath`. So stripping the address bar alone did not last: that navigation wrote the
 * parameter back, and the router kept it in its current route for every later navigation that carries the query
 * (Phase 2's live check). Changed here, the router never holds the parameter at all. `internal.app` is the object
 * the shell keeps its router and that context on; the route is a plain copy the shell made for this.
 */
function stripPendingRoute(internal: Any): void {
  const context = internal?.app?.context;
  const route = context?.route;

  if (!route || typeof route !== 'object' || typeof route.fullPath !== 'string') {
    return;
  }
  route.fullPath = withoutChannelParamIn(route.fullPath);
  if (typeof route.href === 'string') {
    route.href = withoutChannelParamIn(route.href);
  }
  if (route.query && typeof route.query === 'object' && Object.prototype.hasOwnProperty.call(route.query, CHANNEL_PARAM)) {
    const query = { ...route.query };

    delete query[CHANNEL_PARAM];
    route.query = query;
    if (context.query && typeof context.query === 'object') {
      context.query = query;
    }
  }
}

/**
 * Whether the gate reloaded this tab within RELOAD_FRESH_MS, read once: the marker is removed as it is read, so it
 * speaks for exactly the load after the reload.
 */
function takeReloadMark(): boolean {
  try {
    const at = Number(window.sessionStorage.getItem(RELOAD_KEY)) || 0;

    if (at) {
      window.sessionStorage.removeItem(RELOAD_KEY);
    }

    return at > 0 && Date.now() - at < RELOAD_FRESH_MS;
  } catch (e) {
    return false;
  }
}

/** Mark the reload the gate is about to make (takeReloadMark reads it on the next load). */
function markReload(): void {
  try {
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch (e) {
    // Without storage there is no channel to undo either: the tab is stable.
  }
}

/**
 * Read `?dev-channel=` once: save what it asks for, forget an old fallback (asking again is the retry),
 * and take it off the URL and out of the route the shell will navigate to first. Whatever it says, the
 * parameter goes, so a reload of the page cannot repeat an old request over what the tab has since been
 * switched to. On the load right after the gate's own reload it is not obeyed either: it can only be a
 * leftover of the load that reloaded.
 */
function takeChannelParam(internal?: Any): boolean {
  let search = '';

  try {
    search = window.location.search;
  } catch (e) {
    return false;
  }
  const reloaded = takeReloadMark();

  if (!new RegExp(`(^|[?&])${ CHANNEL_PARAM }(=|&|$)`).test(search)) {
    return false;
  }
  const asked = channelParam(search);

  if (asked && !reloaded) {
    try {
      window.sessionStorage.setItem(CHANNEL_KEY, asked);
      window.sessionStorage.removeItem(FALLBACK_KEY);
    } catch (e) {
      // Storage that refuses writes cannot hold a channel: the tab stays stable.
    }
  }
  stripChannelParam();
  try {
    stripPendingRoute(internal);
  } catch (e) {
    // A shell that keeps its first route elsewhere: the strip after its first navigation still runs.
  }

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

  if (takeChannelParam(internal)) {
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
 * Run `then` once the shell marks somebody signed in, watching its store rather than polling. `auth/loggedIn`
 * is a value getter over the auth module's reactive state, so a watcher of it runs again when it moves (unlike
 * one through a function-valued getter: see whenManagementReady).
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
 * channel again and undo the switch or the fallback the reload is for. Every reload the gate makes comes
 * through here, and is marked first (markReload), so the next load does not obey a parameter that something
 * wrote back into the address after the gate had taken it off.
 */
export function reloadPage(): void {
  const { pathname, search, hash } = window.location;
  const next = withoutChannelParam(search);

  markReload();
  if (next === search) {
    window.location.reload();
  } else {
    window.location.replace(`${ pathname }${ next }${ hash }`);
  }
}

/**
 * The address of this page in a live tab: the URL as it is now, with `?dev-channel=live` (any other
 * `dev-channel` taken out first), the hash kept.
 */
export function liveTabUrl(): string {
  const { pathname, search, hash } = window.location;
  const rest = withoutChannelParam(search);

  return `${ pathname }${ rest ? `${ rest }&` : '?' }${ CHANNEL_PARAM }=live${ hash }`;
}

/**
 * The pill's Open live tab, and the Dev menu's: this page in a new tab, live. `noopener`, so the new tab starts
 * with storage of its own (Chrome copies sessionStorage into a tab its opener can reach), and the parameter is
 * what makes it live; this tab stays as it is.
 */
export function openLiveTab(): void {
  window.open(liveTabUrl(), '_blank', 'noopener');
}

/**
 * The pill's Live, and the Dev menu's "Switch this tab to live", in a stable tab: this tab goes live, with one
 * reload and no URL parameter (the channel is set here, in this tab's storage).
 */
export function switchToLive(): void {
  try {
    window.sessionStorage.setItem(CHANNEL_KEY, 'live');
    window.sessionStorage.removeItem(FALLBACK_KEY);
  } catch (e) {
    // Storage that refuses writes cannot hold a channel; the reload shows stable, and Open live tab still works.
  }
  reloadPage();
}

/** The pill's Stable ↩, and the Dev menu's "Back to stable": this tab goes back to stable, for good, with one reload. */
export function backToStable(): void {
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
 * Wait for a live script that is on the page and has not run, at most LIVE_WAIT_MS, and fall back to
 * stable by one reload if it does not start (plan §6.4's watchLiveOrFallBack).
 *
 * Listened for rather than polled: Rancher sets the script's `onload` before it adds the element, so
 * a listener added now runs after Rancher's own, which is where the live plugin starts. The one timer
 * is the bound, and it goes the moment the script answers.
 */
export function watchLiveOrFallBack(): void {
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
    watchLiveOrFallBack();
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
    watchLiveOrFallBack();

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
 * already has the page. A stable tab on a page the live plugin is on also gets the pill's offer to go
 * live (offerLive), once the shell says the person is an admin.
 */
export function stableMayStart(internal?: Any): boolean {
  try {
    if (wantedChannel(internal) === 'live' && stableStepsAside(internal)) {
      return false;
    }
    const mine = claimPage('stable');

    if (mine && shared().wanted === 'stable') {
      try {
        offerLive(internal);
      } catch (e) {
        // The offer is a convenience; the product starts without it.
      }
    }

    return mine;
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
 * goes wrong in here leaves the page to stable. On a claim the page records which build it runs, as the
 * wrapper numbered it, so a check reads `__devChannel.build` rather than trusting a URL.
 */
export function liveMayStart(internal?: Any): boolean {
  try {
    if (wantedChannel(internal) !== 'live' || storedFallback()) {
      return false;
    }
    // Read before the claim: nothing may throw between claiming the page and starting on it, or stable would
    // step aside for a live product that never started.
    let build = 0;

    try {
      build = Number((window as Any).__devLiveConfig?.build) || 0;
    } catch (e) {
      build = 0;
    }
    if (!claimPage('live')) {
      return false;
    }
    if (build > 0) {
      shared().build = build;
    }

    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Whether the shell says this person is a Rancher admin: shell 3.0.11's isAdminUser, the same five schemas
 * that can be PUT, read here without importing the shell (the gate imports nothing that runs). Asked only once
 * the shell has loaded them (whenManagementReady): before that its `schemaFor` throws "Schemas aren't loaded
 * yet", which is a no here too.
 */
const ADMIN_SCHEMAS = ['management.cattle.io.setting', 'management.cattle.io.feature', 'catalog.cattle.io.app', 'catalog.cattle.io.clusterrepo', 'catalog.cattle.io.operation'];

function adminNow(getters: Any): boolean {
  try {
    const schemaFor = getters?.['management/schemaFor'];

    if (typeof schemaFor !== 'function') {
      return false;
    }

    return ADMIN_SCHEMAS.every((type) => ((schemaFor(type)?.resourceMethods || []) as string[]).includes('PUT'));
  } catch (e) {
    return false;
  }
}

/**
 * Run `then` once, when the shell has loaded its management store: now if it has, else when it does.
 *
 * Watched on the shell's own reactive flag, the root state's `managementReady` (shell 3.0.11's store/index.js,
 * committed true by loadManagement once the schemas are in), and never on what the schemas say. Rancher's
 * `management/schemaFor` is a getter whose value is a function, and the gate runs before loadManagement: asked
 * then, it throws ("Schemas aren't loaded yet"). In 0.3.806 that throw left the pill's offer before its watcher
 * was set (stableMayStart swallowed it), so the real dashboard drew no offer, while the rig's stand-in, which
 * answered at once and re-ran every watcher on any change, passed. Whether a watcher through that getter would
 * run again when the schemas arrive depends on how the shell caches them, which nothing here should lean on;
 * the flag is the shell's own word that they are in. Whoever asks whether the person is an admin asks once,
 * here, after it. No timer.
 */
export function whenManagementReady(store: Any, then: () => void): void {
  if (!store) {
    return;
  }
  if (store.state?.managementReady) {
    then();

    return;
  }
  if (typeof store.watch !== 'function') {
    return;
  }
  const stop = store.watch((state: Any) => !!state?.managementReady, (ready: boolean) => {
    if (ready) {
      stop();
      then();
    }
  });
}

/**
 * In a stable tab, the pill's offer to go live: only on a page the live plugin is on (its script, or the config
 * the served wrapper set as it ran), and only for an admin (decision 5), which the shell knows once its
 * management store has loaded (whenManagementReady). A live script that fails to load takes the offer away with it.
 */
function offerLive(internal: Any): void {
  const script = document.getElementById(LIVE_SCRIPT_ID);

  if (!script && !(window as Any).__devLiveConfig) {
    return;
  }
  const store = internal?.store;
  const offer = () => {
    if (shared().active === 'stable' && !document.getElementById(PILL_ID)) {
      drawPill('stable');
    }
  };

  if (script) {
    // The offer names the live build once its script has run (the wrapper sets the config first thing), and goes
    // when the script does not load.
    script.addEventListener('load', () => {
      const el = document.getElementById(PILL_ID);

      if (el && el.dataset.state === 'stable') {
        drawPill('stable');
      }
    });
    script.addEventListener('error', () => {
      const el = document.getElementById(PILL_ID);

      if (el && el.dataset.state === 'stable') {
        el.remove();
      }
    });
  }
  whenManagementReady(store, () => {
    if (adminNow(store.getters)) {
      offer();
    }
  });
}

/**
 * The live product's news for the pill (live-feed.ts): what the slot serves now, its newest compile, and
 * whether it is still held. Kept on the page's shared state, so a pill drawn later still has it, and
 * announced, so the stable gate's pill (the way back lives in the stable bundle) draws it. The live product
 * never draws the pill itself: a branch that breaks this file must not take the way back down with it.
 */
export function tellPill(news: LiveNews): void {
  shared().news = {
    serving: Number(news?.serving) || 0, build: Number(news?.build) || 0, state: String(news?.state || ''), held: !!news?.held,
  };
  window.dispatchEvent(new CustomEvent(NEWS_EVENT));
}

// ── The pill ─────────────────────────────────────────────────────────────────────────────────────

type PillState = 'signin' | 'waiting' | 'live' | 'off' | 'fallback' | 'stuck' | 'stable';

const PILL_TEXT: Record<PillState, string> = {
  signin:   'LIVE · the live build starts after sign-in',
  waiting:  'LIVE · waiting for the live build',
  live:     'LIVE',
  off:      'STABLE · ',
  fallback: 'STABLE · ',
  stuck:    'LIVE failed · ',
  stable:   'STABLE',
};

/**
 * What a live tab's pill says, from the build it runs and the slot's news: `LIVE #44`; `LIVE #44 · #45 ready`
 * when the tool serves a newer build (decision 6: nothing reloads by itself, the pill offers it);
 * `LIVE #44 · #45 failed` when the newest compile failed and #44 is still what is served; `LIVE #44 · #45
 * building`; `LIVE #44 · the live slot stopped`. `ready` is the build a reload would get, or 0.
 */
export function liveLine(running: number, news?: LiveNews | null): { text: string; ready: number } {
  const head = running ? `LIVE #${ running }` : 'LIVE';

  if (!news) {
    return { text: head, ready: 0 };
  }
  if (!news.held) {
    return { text: `${ head } · the live slot stopped`, ready: 0 };
  }
  if (news.serving > running && running) {
    return { text: `${ head } · #${ news.serving } ready`, ready: news.serving };
  }
  if (news.build > running && running && news.state === 'failed') {
    return { text: `${ head } · #${ news.build } failed`, ready: 0 };
  }
  if (news.build > running && running && news.state === 'building') {
    return { text: `${ head } · #${ news.build } building`, ready: 0 };
  }

  return { text: head, ready: 0 };
}

/** Whether the pill listens for the live product's news yet: once per page. */
let hearing = false;

function hearNews(): void {
  if (hearing) {
    return;
  }
  hearing = true;
  try {
    window.addEventListener(NEWS_EVENT, () => {
      const el = document.getElementById(PILL_ID);

      if (el && el.dataset.state === 'live') {
        drawPill('live');
      }
    });
  } catch (e) {
    // A page that cannot listen still has its pill and the way back; it only misses the news.
  }
}

/**
 * The pill, in the bottom-left corner: in a live tab, what the tab runs and the way back; in an admin's
 * stable tab on a page the live plugin is on, the way to live.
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
  const running = Number(shared().build || (window as Any).__devLiveConfig?.build) || 0;
  const line = pill === 'live' ? liveLine(running, shared().news) : { text: `${ PILL_TEXT[pill] }${ pill === 'stable' && running ? ` · live #${ running }` : why }`, ready: 0 };

  el.dataset.state = pill;
  el.style.background = pill === 'live' || pill === 'waiting' || pill === 'signin' ? '#b5179e' : '#5c5c70';
  el.textContent = '';
  const label = document.createElement('span');

  label.dataset.part = 'text';
  label.textContent = line.text;
  label.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
  el.appendChild(label);
  if (pill === 'stable') {
    el.appendChild(pillButton('live', 'Live', switchToLive));
    el.appendChild(pillButton('open', 'Open live tab', openLiveTab));

    return;
  }
  if (pill === 'live') {
    hearNews();
    if (line.ready) {
      el.appendChild(pillButton('reload', 'Reload', reloadPage));
    }
  }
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
 * After the shell's router has made its first navigation, make sure the parameter is gone from both the
 * router and the address bar.
 *
 * stripPendingRoute normally keeps the router from ever taking it. Where it could not (a shell that keeps its
 * first route somewhere else, or a second load of the plugins after a local login, when the router has already
 * navigated), the router's current route still carries it, and any later navigation that keeps the query (a
 * list's filter, the shell's applyQuery) would write it back: so it is replaced through the router itself, which
 * moves its state and the address together. Otherwise only the address bar is put right.
 */
export function stripAfterRouter(internal: Any): void {
  const router = internal?.app?.router;

  if (!router || typeof router.isReady !== 'function') {
    return;
  }
  router.isReady().then(() => {
    const current = router.currentRoute?.value;

    if (current?.query && Object.prototype.hasOwnProperty.call(current.query, CHANNEL_PARAM)) {
      const query = { ...current.query };

      delete query[CHANNEL_PARAM];
      Promise.resolve(router.replace({ path: current.path, query, hash: current.hash })).catch(() => undefined);
    } else {
      stripChannelParam();
    }
  }, () => undefined);
}
