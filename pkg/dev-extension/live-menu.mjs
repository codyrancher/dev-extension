// The Dev menu's Live section (agents/docs/live-dev/plan.md, "Phase 3b" and "Always on"): what it says and what it offers, as
// plain rules the tests run without a page. components/LiveMenu.vue draws it and channel.ts moves the tab, so nothing
// here does anything.
//
// The section is the owner's (decision 5: admins only) and a convenience. It is drawn by whichever product runs in
// the tab, which in a live tab is the branch's own code, so the stable gate's Live badge stays the guaranteed way back.
// The build is always on (the owner's word, 2026-11-16): dev-api keeps it running on lte-live, so the section starts,
// stops and makes nothing; it says how the build is and moves this tab.
//
// Pure: it imports only rules that are import-free themselves.
import { releasePinShort, releasePinStops } from './release-pin.mjs';

/** The longest first error the section repeats. */
const LIVE_MENU_ERROR_MAX = 160;

/**
 * This tab's channel, from the page's `__devChannel` view: `{ active, build }`. Read by name, never through the live
 * library's UMD global, which a page answers with the script element of that id before the script has run.
 */
export function liveTabOf(win) {
  try {
    const channel = win?.__devChannel;

    return { active: channel?.active === 'live' ? 'live' : 'stable', build: Number(channel?.build) || 0 };
  } catch (e) {
    return { active: 'stable', build: 0 };
  }
}

/** The first error of the newest compile, in a line. */
function liveMenuError(build) {
  const first = Array.isArray(build?.errors) ? build.errors[0] : null;

  if (!first) {
    return '';
  }
  const text = `${ first.file ? `${ first.file }: ` : '' }${ String(first.message || '').split('\n')[0] }`;

  return text.length > LIVE_MENU_ERROR_MAX ? `${ text.slice(0, LIVE_MENU_ERROR_MAX - 1) }…` : text;
}

/**
 * What the section shows: `{ show, kind, tone, title, detail, workspace, serving, ready, actions, pin, pinStops }`.
 *
 * - `admin`: whether the shell says this person is an admin; nobody else sees the section (decision 5).
 * - `tab`: this tab's channel (liveTabOf).
 * - `record`: dev-api's `GET /live`, as its hub pushes it; undefined until the first one arrives.
 * - `pin` and `release`: the release pin as this load read it, and this tab's release (Phase 5a). `pin` is the line
 *   that says it, '' with no pin, whatever the build is doing; `pinStops` whether it keeps this tab from installing.
 *
 * The kinds: `reading` (no record yet), `starting` (dev-api is bringing the build up: nothing holds the slot yet, or
 * it is moving), `building` and `failed` (no build served yet), `serving` (a build served), and `live-tab` (this tab
 * runs the live build). The actions, in the order they are drawn: `switch` (this tab goes live), `open` (a new live
 * tab), `reload` (a newer build is ready: the tab reloads itself once the person is free, live-reload.ts, and this goes
 * now), `stable` (this tab goes back), and
 * `workspace` (open lte-live's page). `tone` is the status dot's: `live`, `busy` (on its way), `failed` (the newest
 * compile failed) or `off`.
 */
export function liveMenuView({
  admin = false, tab = null, record = undefined, pin = null, release = '', off = false,
} = {}) {
  const view = {
    show: false, kind: 'none', tone: 'off', title: '', detail: '', workspace: '', serving: 0, ready: 0, actions: [], pin: '', pinStops: false,
  };

  // `off`: the cluster names no repository of its own (the `extensionRepo` setting), so there is no live build.
  if (!admin || off) {
    return view;
  }
  view.show = true;
  // The pin is said whatever the build is doing: it is about the release, and the section is where the owner looks.
  view.pin = releasePinShort(pin, release, tab?.active === 'live');
  view.pinStops = tab?.active !== 'live' && releasePinStops(pin, release);
  const bound = record?.bound || null;
  const held = !!(bound && !bound.removing);
  const build = record?.build || {};
  const serving = Number(build.serving) || 0;
  const newest = Number(build.build) || 0;
  const state = String(build.state || record?.state || '');
  const error = liveMenuError(build);

  view.workspace = bound ? String(bound.workspace || '') : '';
  view.serving = serving;

  // A live tab: the build it runs and the way back. Switching other tabs is a stable tab's.
  if (tab?.active === 'live') {
    const running = Number(tab.build) || 0;

    view.kind = 'live-tab';
    view.tone = 'live';
    view.title = running ? `Live #${ running }` : 'Live';
    view.actions = ['stable'];
    if (record === undefined) {
      return view;
    }
    if (!held) {
      view.detail = 'the live build is restarting';

      return view;
    }
    if (running && serving > running) {
      view.ready = serving;
      view.detail = `#${ serving } ready`;
      view.actions = ['reload', 'stable'];
    } else if (running && newest > running && state === 'failed') {
      view.detail = `#${ newest } failed${ error ? `: ${ error }` : '' }`;
    } else if (running && newest > running && state === 'building') {
      view.detail = `#${ newest } building`;
    }

    return view;
  }

  if (record === undefined) {
    view.kind = 'reading';
    view.title = 'Live dev';
    view.detail = 'reading the live build';

    return view;
  }
  // Nothing holds the slot, or it is moving: dev-api brings it up on lte-live within a minute, whatever any page does.
  if (!held) {
    const why = String(record?.always?.error || record?.always?.why || '').slice(0, LIVE_MENU_ERROR_MAX);

    view.kind = 'starting';
    view.tone = record?.always?.error ? 'failed' : 'busy';
    view.title = 'Live dev';
    view.detail = why || 'dev-api is starting the live build';

    return view;
  }
  if (!serving) {
    view.title = `Live · ${ view.workspace }`;
    view.actions = ['workspace'];
    view.tone = state === 'failed' ? 'failed' : 'busy';
    if (state === 'failed') {
      view.kind = 'failed';
      view.detail = `#${ newest || 1 } failed${ error ? `: ${ error }` : '' }`;
    } else if (state === 'building') {
      view.kind = 'building';
      view.detail = `building #${ newest || 1 }`;
    } else {
      view.kind = 'starting';
      view.detail = state === 'waiting' ? `waiting${ build.why ? `: ${ String(build.why).slice(0, LIVE_MENU_ERROR_MAX) }` : '' }` : 'starting';
    }

    return view;
  }
  view.kind = 'serving';
  view.tone = newest > serving && state === 'failed' ? 'failed' : 'live';
  view.title = `Live #${ serving } · ${ view.workspace }`;
  if (newest > serving && state === 'building') {
    view.detail = `ok #${ serving } · building #${ newest }`;
  } else if (newest > serving && state === 'failed') {
    view.detail = `ok #${ serving } · #${ newest } failed${ error ? `: ${ error }` : '' }`;
  } else if (state === 'waiting' && build.why) {
    view.detail = `ok #${ serving } · waiting: ${ String(build.why).slice(0, LIVE_MENU_ERROR_MAX) }`;
  } else if (record.plugin === 'absent') {
    view.detail = `ok #${ serving } · making the live UIPlugin`;
  } else {
    view.detail = `ok #${ serving }`;
  }
  // Until the live UIPlugin is there, a tab switched to live would only fall back to "not running": the page that
  // follows the build makes it within moments of the first one, and the switch comes back with the next push.
  view.actions = record.plugin === 'absent' ? ['workspace'] : ['switch', 'open', 'workspace'];

  return view;
}
