// Live reload (the owner's word, 2026-11-17: "Can we get live reload working?", which turns decision 6's prompt into a
// reload): a live tab reloads itself onto each build the tool serves, and a tab that wanted live and fell back to
// stable goes live again on a build it has not tried. The rules, as plain functions the tests run without a page;
// live-reload.ts wires them to the page, from the `/live` pushes live-feed.ts follows.
//
// Pure and import-free.

/** How long after the person's last key or click a tab may reload under them. */
export const LIVE_RELOAD_IDLE_MS = 2_000;

/** How often a reload that waits on the person looks again: only while one waits. */
export const LIVE_RELOAD_RECHECK_MS = 1_000;

/** What a reload waits for, in words that finish "this tab loads it ...". */
export const LIVE_RELOAD_WAITS = {
  hidden:   'when this tab is shown',
  building: 'when the build after it is done',
  form:     'when you leave this form',
  unsent:   'when the text you typed is sent or cleared',
  typing:   'when you leave the field you are typing in',
  busy:     'a moment after your last key or click',
};

/** The waits the live badge says: the ones that last. The others are over in seconds, or nobody is looking. */
export const LIVE_RELOAD_SAID = ['form', 'unsent', 'typing'];

/**
 * What a tab does with dev-api's `/live` record: `{ act, build, building }`.
 *
 * - `reload`: a live tab whose build is not the one served loads it. Any other number, not only a higher one: the
 *   numbers start again at 1 when lte-live is made again.
 * - `retry`: a tab that wants live and runs stable (its live build threw, did not load, or was not there) goes live
 *   again, once the live UIPlugin is there.
 * - `none`: anything else, and a build this tab has already reloaded for or fell back from (`tried`). So a build
 *   the page cannot load, or that throws, costs one reload and no more, and the next build gets its own.
 *
 * `active` and `running` are this page's (live-menu.mjs's liveTabOf), `wanted` the tab's stored channel. `building`
 * says a newer build is compiling, which the reload waits for rather than loading one about to be replaced.
 */
export function liveReloadStep({
  active = 'stable', wanted = 'stable', running = 0, tried = 0, runningJsHash = '', runningCssHash = '', record = null,
} = {}) {
  const none = { act: 'none', build: 0, building: false };
  const bound = record?.bound;
  const build = record?.build || {};
  const serving = Number(build.serving) || 0;
  const attempt = Number(build.build) || 0;

  if (!bound || bound.removing) {
    return none;
  }
  // Escape to stable when a live tab has no good build served at all and the build attempt failed.
  if (active === 'live' && !serving && build.state === 'failed') {
    return { act: 'escape', build: attempt || 1, building: false };
  }
  if (!serving || serving === (Number(tried) || 0)) {
    return none;
  }
  const building = build.state === 'building';

  if (active === 'live') {
    const at = Number(running) || 0;

    if (!at || serving === at) {
      return none;
    }
    const nextJsHash = String(build.jsHash || '');
    const nextCssHash = String(build.cssHash || '');
    const nextCss = String(build.css || '');

    // When JS is byte-for-byte identical and only the extracted stylesheet changed, hot-swap CSS in place.
    if (runningJsHash && nextJsHash && runningJsHash === nextJsHash && nextCss && nextCssHash && nextCssHash !== runningCssHash) {
      return {
        act: 'css', build: serving, building, css: nextCss, cssHash: nextCssHash,
      };
    }

    return { act: 'reload', build: serving, building };
  }
  if (wanted === 'live' && record.plugin === 'present') {
    return { act: 'retry', build: serving, building };
  }

  return none;
}

/**
 * Why a reload waits now, a key of LIVE_RELOAD_WAITS, or '' when it may go: never under the person. The tab is hidden
 * (it reloads when shown, once for however many builds came); a newer build is compiling; the address is a Rancher
 * form (liveReloadForm); text typed into a box is not sent (a chat composer keeps no draft over a reload); focus is in
 * a field with text in it; or a key or a click came less than LIVE_RELOAD_IDLE_MS ago.
 */
export function liveReloadWait({
  hidden = false, building = false, form = false, unsent = false, typing = false, idleMs = Infinity,
} = {}) {
  if (hidden) {
    return 'hidden';
  }
  if (building) {
    return 'building';
  }
  if (form) {
    return 'form';
  }
  if (unsent) {
    return 'unsent';
  }
  if (typing) {
    return 'typing';
  }

  return idleMs < LIVE_RELOAD_IDLE_MS ? 'busy' : '';
}

/** Whether an address is a Rancher form being filled: a create page, or a resource in edit or clone mode. */
export function liveReloadForm(pathname, search) {
  return /\/create\/?$/.test(String(pathname || '')) || /[?&]mode=(edit|clone)(&|$)/.test(String(search || ''));
}
