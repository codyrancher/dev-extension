// The Dev menu's Live section (docs/live-dev/plan.md, "Phase 3b"): what it says and what it offers, as plain rules the
// tests run without a page. components/LiveMenu.vue draws it; live-feed.ts starts, stops and makes an experiment, and
// channel.ts moves the tab, so nothing here does anything.
//
// The section is the owner's (decision 5: admins only) and a convenience. It is drawn by whichever product runs in
// the tab, which in a live tab is the branch's own code, so the stable gate's pill stays the guaranteed way back.
//
// Pure: it imports only rules that are import-free themselves.
import { LIVE_PLUGIN_REPOS } from './live-plugin.mjs';
import { IDENTITY_LEASED_APP, identityLeasedName, identitySameRepo } from './workspace-identity.mjs';
import { releasePinShort, releasePinStops } from './release-pin.mjs';

/** The repository a new experiment is a checkout of: the one whose pkg/dev-extension the slot builds. */
export const LIVE_MENU_REPO = LIVE_PLUGIN_REPOS[0];

/** The longest first error the section repeats; the Tools strip's Live build entry has the whole of it. */
const LIVE_MENU_ERROR_MAX = 160;

/**
 * The workspaces the slot can be started on, by name, from the registrar's rows: leased checkouts of this
 * extension's repository. Leased only, because the tool builds the checkout a leased workspace keeps on the node's
 * disk, and the Tools strip offers the live build only there.
 */
export function liveExperiments(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row && row.name && !row.preview && LIVE_PLUGIN_REPOS.some((repo) => identitySameRepo(repo, row.repo))
      && (row.app === IDENTITY_LEASED_APP || !!row.identity?.leased))
    .map((row) => String(row.name))
    .sort();
}

/**
 * What New experiment asks dev-api for: a leased workspace of this extension's repository, named the way the Create
 * Workspace dialog names one (`lte-` in front, identityLeasedName), so the page never guesses a name dev-api would
 * not make.
 */
export function liveExperimentRequest(typed) {
  return { name: identityLeasedName(String(typed || '').trim(), IDENTITY_LEASED_APP), app: IDENTITY_LEASED_APP, repo: LIVE_MENU_REPO };
}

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
 * What the section shows: `{ show, kind, tone, title, detail, workspace, serving, ready, actions, experiments, pin,
 * pinStops }`.
 *
 * - `admin`: whether the shell says this person is an admin; nobody else sees the section (decision 5).
 * - `tab`: this tab's channel (liveTabOf).
 * - `record`: dev-api's `GET /live`, as its hub pushes it; undefined until the first one arrives.
 * - `rows`: the registrar's workspaces, for the experiments the slot can start on.
 * - `starting`: the workspace this tab has asked to start, until `/live` says who holds the slot.
 * - `pin` and `release`: the release pin as this load read it, and this tab's release (Phase 5a). `pin` is the line
 *   that says it, '' with no pin, whatever the slot is doing; `pinStops` whether it keeps this tab from installing.
 *
 * The kinds: `reading` (no record yet), `idle` (nobody holds the slot), `starting`, `building` and `failed` (held, no
 * build served yet), `serving` (held, a build served), `stopping`, and `live-tab` (this tab runs the live build).
 * The actions, in the order they are drawn: `switch` (this tab goes live), `open` (a new live tab), `reload` (a
 * newer build is ready: decision 6, nothing reloads by itself), `stable` (this tab goes back), `workspace` (open the
 * experiment's page), `stop`, and `new` (New experiment); `idle` also lists `experiments` to start on. `tone` is the
 * status dot's: `live`, `busy` (on its way), `failed` (the newest compile failed) or `off`.
 */
export function liveMenuView({
  admin = false, tab = null, record = undefined, rows = [], starting = '', pin = null, release = '',
} = {}) {
  const view = {
    show: false, kind: 'none', tone: 'off', title: '', detail: '', workspace: '', serving: 0, ready: 0, actions: [], experiments: [], pin: '', pinStops: false,
  };

  if (!admin) {
    return view;
  }
  view.show = true;
  // The pin is said whatever the slot is doing: it is about the release, and the section is where the owner looks.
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

  // A live tab: the build it runs and the way back. Starting, stopping and switching other tabs are a stable tab's.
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
      view.detail = 'the live slot stopped';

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
    view.detail = 'reading the live slot';

    return view;
  }
  if (!bound) {
    if (starting) {
      view.kind = 'starting';
      view.tone = 'busy';
      view.title = `Live · ${ starting }`;
      view.detail = 'starting';
      view.workspace = starting;

      return view;
    }
    view.kind = 'idle';
    view.title = 'Start live dev';
    view.experiments = liveExperiments(rows);
    view.detail = view.experiments.length ? 'on an experiment workspace' : 'no experiment workspace yet: make one';
    view.actions = ['new'];

    return view;
  }
  if (!held) {
    view.kind = 'stopping';
    view.tone = 'busy';
    view.title = `Live · ${ view.workspace }`;
    view.detail = 'stopping';

    return view;
  }
  if (!serving) {
    view.title = `Live · ${ view.workspace }`;
    view.actions = ['workspace', 'stop'];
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
  } else if (record.plugin === 'absent') {
    view.detail = `ok #${ serving } · making the live UIPlugin`;
  } else {
    view.detail = `ok #${ serving }`;
  }
  // Until the live UIPlugin is there, a tab switched to live would only fall back to "not running": the page that
  // follows the slot makes it within moments of the first build, and the switch comes back with the next push.
  view.actions = record.plugin === 'absent' ? ['workspace', 'stop'] : ['switch', 'open', 'workspace', 'stop'];

  return view;
}
