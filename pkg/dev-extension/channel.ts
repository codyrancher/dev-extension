/**
 * Which build a tab runs, stable or live: the entry gate's logic (agents/docs/live-dev/plan.md §6.3 and §6.4).
 *
 * Rancher loads every listed extension on every page, the released `dev-extension` and the always-on
 * live build on lte-live, `dev-extension-live`. Both are this package, so a page that let both
 * start would have two products, two drawers and two of every poll. index.ts asks this module which
 * one starts, before either has evaluated anything else: webpack evaluates a module only on its first
 * `require`, so a bundle that steps aside injects no stylesheet, starts no timer and installs nothing.
 *
 * Three rules:
 * - The channel is the tab's, for its life. It lives in sessionStorage (per tab, kept across reloads,
 *   route changes, cluster switches and sign-in), and `?dev-channel=live|stable` only sets it and is
 *   then taken off the URL. localStorage would switch every tab at once.
 * - One bundle per page: whichever claims the page first starts its product, and the other returns.
 * - The way back lives in the stable bundle: a live tab's badge is plain DOM drawn by the stable bundle's
 *   gate, so a live build that cannot start does not take its own escape hatch down with it. It says
 *   "Live" and nothing else, in the top-right corner, and only in a tab running the live build (the
 *   owner's word, 2026-11-16): a stable tab draws nothing. Clicking it goes back to stable. Going live,
 *   a new build being ready and why a tab fell back are the Dev menu's Live section's
 *   (components/LiveMenu.vue), through the functions exported here. A live tab reloads itself onto each
 *   new build (live-reload.ts, 2026-11-17), through the same functions; its only word on the badge is
 *   noteOnBadge's, while a reload waits for the person.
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

/**
 * The live build this tab last reloaded for, or fell back from, in sessionStorage (live reload, live-reload.mjs): a
 * tab never reloads twice for one build, so a build that cannot load, or throws, costs one reload and no more.
 */
export const TRIED_KEY = 'dev.channel.tried';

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

/** The live badge's element (the pill, before it said only "Live"). */
export const PILL_ID = 'dev-channel-pill';

// ── theme (2026-11-27): the live note as the Dev bar shows it ("Dev Live ↻", "Dev Live ⚠") ──
export const LIVE_NOTE_EVENT = 'dev-live-note';
let liveNote = '';

/** The note on the live badge now ('' for none): a newer build waiting, or the last one failed. */
export function liveNoteNow(): string {
  return liveNote;
}
// ── end theme ──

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
 * The Dev menu's Open a live tab: this page in a new tab, live. `noopener`, so the new tab starts
 * with storage of its own (Chrome copies sessionStorage into a tab its opener can reach), and the parameter is
 * what makes it live; this tab stays as it is.
 */
export function openLiveTab(): void {
  window.open(liveTabUrl(), '_blank', 'noopener');
}

/**
 * The Dev menu's "Switch this tab to live", in a stable tab: this tab goes live, with one reload and no URL
 * parameter (the channel is set here, in this tab's storage).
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

/** The live badge's click, and the Dev menu's "Back to stable": this tab goes back to stable, for good, with one reload. */
export function backToStable(): void {
  try {
    window.sessionStorage.setItem(CHANNEL_KEY, 'stable');
    window.sessionStorage.removeItem(FALLBACK_KEY);
  } catch (e) {
    // A tab whose storage refuses writes was never live: the reload shows stable either way.
  }
  reloadPage();
}

/**
 * Note the live build that did not start as this tab's tried one (TRIED_KEY), so live reload tries live again only on
 * another. Its number is the claim's, else the served wrapper's first line's; with neither (the entry never ran) the
 * note stays as it was: the build a retry went for, which is the one that failed.
 */
function noteTriedBuild(): void {
  try {
    const build = Number(shared().build) || Number((window as Any).__devLiveConfig?.build) || 0;

    if (build > 0) {
      window.sessionStorage.setItem(TRIED_KEY, String(build));
    }
  } catch (e) {
    // Without storage the tab cannot hold a channel either, and live reload does nothing in it.
  }
}

/**
 * Give the page to stable after the live build did not start. Stable cannot start in place: Rancher
 * applied this bundle's plugin when its gate returned, with nothing in it, so a reload is the only way
 * to start it. The note makes the next load start stable at once, and keeps it there until the person
 * asks for live again (the Dev menu's switch, or `?dev-channel=live`).
 */
function fallBackByReload(why: string): void {
  const state = shared();
  let kept = false;

  noteTriedBuild();
  state.fallback = why;
  try {
    window.sessionStorage.setItem(FALLBACK_KEY, why);
    kept = window.sessionStorage.getItem(FALLBACK_KEY) === why;
  } catch (e) {
    kept = false;
  }
  if (!kept) {
    // Without the note a reload would only wait for the same build again: the person decides instead,
    // and the live badge is the way out (it sets the channel, which needs no note).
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
    noteTriedBuild();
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
 * already has the page. A stable tab draws nothing: going live is the Dev menu's.
 */
export function stableMayStart(internal?: Any): boolean {
  try {
    followRoutesForPill(internal);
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
 * Run `then` once, when the shell has loaded its management store: now if it has, else when it does.
 *
 * Watched on the shell's own reactive flag, the root state's `managementReady` (shell 3.0.11's store/index.js,
 * committed true by loadManagement once the schemas are in), and never on what the schemas say. Rancher's
 * `management/schemaFor` is a getter whose value is a function, and the gate runs before loadManagement: asked
 * then, it throws ("Schemas aren't loaded yet"). In 0.3.806 that throw left the pill's old offer to go live before its
 * watcher was set (stableMayStart swallowed it), so the real dashboard drew no offer, while the rig's stand-in, which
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

// ── The live badge ───────────────────────────────────────────────────────────────────────────────

type PillState = 'signin' | 'waiting' | 'live' | 'off' | 'fallback' | 'stuck' | 'stable';

/**
 * The states in which this tab runs, or is waiting to run, the live build: the only ones that draw anything.
 * `stuck` is among them because the badge is that tab's only way out (fallBackByReload).
 */
const LIVE_STATES: PillState[] = ['live', 'waiting', 'signin', 'stuck'];

/** What the live badge's tooltip says, as the gate draws it. */
const LIVE_TITLE = 'This tab runs the live build. Click to go back to stable.';

/**
 * The badge's hover text. Not a `title`, which is the browser's own tooltip: the product draws it as Workbench's once
 * it starts (live-pill.ts, tipLivePill), reading it from here, since the gate evaluates nothing of the shell.
 */
function pillTip(el: HTMLElement, text: string): void {
  el.dataset.tip = text;
  const options = (el as Any).__tooltipOptions__;

  if (options) {
    options.content = text;
  }
}

/** The badge's height: its line, with no padding above or below it. */
const PILL_HEIGHT = 18;
/** The height of the header the badge sits in when there is none to measure: the Dev pages' own and the shell's. */
const PILL_HEADER = 55;

/**
 * How far down the badge sits: on the middle line of the page's header, which put it level with the title rather
 * than above it (the owner's word, 2026-11-17), and below any banner Rancher draws over the header. Before the
 * header is drawn, where a header at the top would put it.
 */
function pillTop(): number {
  const box = document.querySelector?.('header')?.getBoundingClientRect?.();

  return Math.floor(box?.height ? box.top + (box.height - PILL_HEIGHT) / 2 : (PILL_HEADER - PILL_HEIGHT) / 2);
}

/**
 * How far from the right the badge sits: just left of Rancher's own header controls (its right-hand group), so it
 * covers none of them (the notifications spec, criterion 39), and 8px in from the edge where there are none.
 */
function pillRight(): number {
  const controls = document.querySelector?.('header .rd-header-right')?.getBoundingClientRect?.();

  return controls?.width ? Math.ceil(window.innerWidth - controls.left + 8) : 8;
}

/** Whether a badge `width` wide at `right` and `top` covers nothing the header draws: a control, a logo, a word. */
function headerFree(right: number, top: number, width: number): boolean {
  const left = window.innerWidth - right - width;

  if (left < 0) {
    return false;
  }
  for (const x of [left + 1, left + width / 2, left + width - 1]) {
    const hit = document.elementsFromPoint?.(x, top + PILL_HEIGHT / 2)?.find((e) => e.id !== PILL_ID);

    if (hit && (hit.closest?.('img, svg, button, a, input, [role="button"]') || (hit.children.length === 0 && hit.textContent?.trim()))) {
      return false;
    }
  }

  return true;
}

/**
 * Where the badge goes: in the header just left of Rancher's controls when that spot is empty, and otherwise (a narrow
 * header, where the brand runs up to the controls) just under the header at the right edge: never over the header's
 * controls or its logo (criterion 39).
 */
function pillSpot(width = 40): { top: number; right: number } {
  const top = pillTop();
  const right = pillRight();

  if (right === 8 || headerFree(right, top, width)) {
    return { top, right };
  }
  const header = document.querySelector?.('header')?.getBoundingClientRect?.();

  return { top: Math.ceil((header?.bottom || PILL_HEADER) + 6), right: 8 };
}

/** The badge moved to its spot as the header now is. */
function placePill(): void {
  const el = document.getElementById(PILL_ID);

  if (!el) {
    return;
  }
  const spot = pillSpot(el.offsetWidth || 40);

  el.style.top = `${ spot.top }px`;
  el.style.right = `${ spot.right }px`;
}

/** Rancher's header controls the badge is kept beside, and the watches that keep it there. */
let pillBeside: Element | null = null;
let pillSizes: ResizeObserver | null = null;
let pillWaits: MutationObserver | null = null;

/**
 * Keep the badge beside Rancher's header controls as they change. They are drawn after the badge and grow after that
 * (the namespace filter comes last), which left the badge sitting on the filter (2026-11-27). The group's size is
 * watched once it is there; until then, and again when it is replaced, a watch of the body waits for it and stops as
 * soon as it comes, or as soon as there is no badge to place.
 */
function followHeaderForPill(): void {
  const controls = document.querySelector?.('header .rd-header-right') || null;

  if (controls && controls === pillBeside && controls.isConnected) {
    return;
  }
  pillSizes?.disconnect();
  pillSizes = null;
  pillBeside = null;
  if (controls && typeof ResizeObserver === 'function') {
    pillWaits?.disconnect();
    pillWaits = null;
    pillBeside = controls;
    pillSizes = new ResizeObserver(() => {
      if (!pillBeside?.isConnected) {
        followHeaderForPill();
      }
      placePill();
    });
    pillSizes.observe(controls);

    return;
  }
  if (!pillWaits && document.body && typeof MutationObserver === 'function') {
    pillWaits = new MutationObserver(() => {
      const badge = document.getElementById(PILL_ID);

      if (!badge || document.querySelector('header .rd-header-right')) {
        pillWaits?.disconnect();
        pillWaits = null;
        if (badge) {
          followHeaderForPill();
          placePill();
        }
      }
    });
    pillWaits.observe(document.body, { childList: true, subtree: true });
  }
}

/**
 * Dev's own pages, under the product's routes (`/dev/c/<cluster>/...`, after the dashboard's base): there the switcher
 * reads "Dev Live" in place of the badge (the person, 2026-11-27), so the badge is never drawn on one, not even for the
 * moment before the Dev bar mounts. Decided from the address the gate is drawing for, not from what is on screen.
 */
const DEV_PAGE = /(^|\/)dev\/c\/[^/]+(\/|$)/;

/** Whether the badge is drawn: a live state, on a page that is not one of Dev's. */
export function pillWanted(pill: string, path: string): boolean {
  return (LIVE_STATES as string[]).includes(pill) && !DEV_PAGE.test(String(path || ''));
}

function currentPath(): string {
  try {
    return window.location.pathname || '';
  } catch (e) {
    return '';
  }
}

/** The badge as the gate last drew it, so a move between pages can draw it again or take it away. */
let pillNow: { pill: PillState; why: string } | null = null;
let followingRoutes = false;

/**
 * Follow the shell's router: each navigation into Dev takes the badge away, and each one out of it draws the badge as
 * it was. By the route being moved to, since the address bar may not have moved yet when the hook runs.
 */
export function followRoutesForPill(internal: Any): void {
  const router = internal?.app?.router;

  if (followingRoutes || !router || typeof router.afterEach !== 'function') {
    return;
  }
  followingRoutes = true;
  try {
    router.afterEach((to: Any) => {
      if (pillNow) {
        drawPill(pillNow.pill, pillNow.why, `/dashboard${ to?.path || '' }`);
      }
    });
  } catch (e) {
    // No hook: the badge stays as the load drew it, which is how it always was.
  }
}

/**
 * The live badge: "Live" in the top-right corner of a tab that runs the live build, and nothing at all in a
 * stable tab (the owner's word, 2026-11-16: it was a status pill in the bottom-left that every tab drew, with
 * the build's number and news in it). Clicking it goes back to stable, which is why it is drawn by the stable
 * bundle's gate: a live build that breaks the page must not take its own way out down with it.
 *
 * Plain DOM with inline styles, no Vue and no stylesheet: it belongs to the gate, which must draw it without
 * starting the product, and without leaving a `<style>` on a page the live bundle runs.
 */
function drawPill(pill: PillState, why = '', path = ''): void {
  pillNow = { pill, why };
  const host = document.body || document.documentElement;
  let el = document.getElementById(PILL_ID);

  if (!pillWanted(pill, path || currentPath())) {
    el?.remove();

    return;
  }
  if (!host) {
    return;
  }
  if (!el) {
    el = document.createElement('button');
    el.id = PILL_ID;
    el.setAttribute('type', 'button');
    el.textContent = 'Live';
    // Its name says what the tab runs, not only the word on it; on a Dev page the switcher's "Dev Live" says it instead.
    el.setAttribute('aria-label', 'Live build: this tab runs the live build. Press to go back to stable.');
    el.style.cssText = [
      'all:unset', 'position:fixed', `top:${ pillSpot().top }px`, `right:${ pillSpot().right }px`, 'z-index:2147483000', 'cursor:pointer', 'padding:0 8px',
      // ── theme ── tokens, with the gate's own values for a page that has not loaded them
      'border-radius:9px', 'background:var(--dev-live-fill, #a21caf)', 'color:var(--dev-on-fill, #fff)', `font:600 11px/${ PILL_HEIGHT }px system-ui,sans-serif`, 'letter-spacing:.02em',
      'box-shadow:0 1px 3px rgba(0,0,0,.35)',
    ].join(';');
    el.addEventListener('click', () => backToStable());
    host.appendChild(el);
  } else {
    // Drawn first while the page is still starting, before its header is there to be measured.
    placePill();
  }
  followHeaderForPill();
  el.dataset.state = pill;
  pillTip(el, pill === 'stuck' ? `The live build did not start (${ why }). Click to go back to stable.` : LIVE_TITLE);
}

/**
 * A note on the live badge from the product in a live tab (live-reload.ts): a newer build waiting for the person to be
 * free, as "Live ↻" and the tooltip. The badge stays the gate's: this changes the words of one it drew as `live`,
 * draws none, and '' puts them back.
 */
export function noteOnBadge(note: string): void {
  // ── theme (2026-11-27): the Dev bar's "Dev Live" label says it too, ↻ or ⚠ (UiBrandButton `liveNote`) ──
  liveNote = note;
  try {
    window.dispatchEvent(new CustomEvent(LIVE_NOTE_EVENT, { detail: note }));
  } catch { /* no window: no Dev bar to tell */ }
  // ── end theme ──
  const el = document.getElementById(PILL_ID);

  if (!el || el.dataset.state !== 'live') {
    return;
  }
  const failed = /\bfailed\b/i.test(note);

  el.textContent = !note ? 'Live' : (failed ? 'Live ⚠' : 'Live ↻');
  el.style.background = failed ? 'var(--dev-failed-fill, #b13333)' : 'var(--dev-live-fill, #a21caf)'; // ── theme ── tokens
  pillTip(el, note ? `${ note } Click to go back to stable.` : LIVE_TITLE);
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
