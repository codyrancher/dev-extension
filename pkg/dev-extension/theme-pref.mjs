/**
 * Rancher's theme preference, which is the person's, and the one write to it this product refuses.
 *
 * The theme is a *user* preference in Rancher: `shell/store/prefs.ts` declares it with `asCookie` AND
 * `asUserPreference`, so a change writes a `R_THEME` cookie in the browser it was made in and `theme:
 * ui-light` into the `userpreferences` document attached to the account. On the way back in,
 * `loadCookies` reads the cookie and `loadServer` commits the account's copy over it, so the account
 * decides. Which theme a page is drawn in is the shell's `prefs/theme` getter: the global `ui-theme`
 * setting when there is one, then this pref, and for `auto` the operating system's light or dark scheme. This
 * product follows that answer and nothing else: every color it draws is a token under `body.theme-*`.
 *
 * Until 2026-11-27 the pref was re-registered with `asUserPreference: false` (theme-local.ts), so a change
 * stopped at the cookie and the account's copy was never written again. That was there for agents: every
 * agent drives a dashboard signed in as the person it works for - the shared browser is their session,
 * and so is each workspace's dev server - and an agent reproducing "the text is invisible in light mode"
 * switched the theme, which landed on the account and turned the person's own dashboard light, in
 * another browser, with nothing to point at. The cost was that the person's own change in Preferences
 * stopped reaching their account, their other browsers and their phone, which is not "respecting the
 * Rancher setting" (the person, 2026-11-27).
 *
 * So the account is the person's again, and what is refused is the write nobody made by hand. A theme
 * write reaches the account only from an interactive session: a real click or key press in this document
 * moments before (`navigator.userActivation`, which script cannot fake), in a visible tab, in a browser
 * that is not under automation (`navigator.webdriver`) and in a tab no capture tool has marked as its own
 * (Dev's automation marker, visit-gate.mjs). Rancher's Preferences page and Shift+T are both a press, so
 * they behave exactly as Rancher's own. An agent's write - `prefs/set`, `prefs/toggleTheme` or
 * `prefs/setTheme` from page script, which is how agents switch - changes that tab and its cookie and
 * stops there; the account's copy comes back at the next preference read, and no other browser sees it.
 * Switching for a test is `prefs/load`, which writes nothing anywhere.
 *
 * Plain JavaScript and no imports, so `node --test` loads it directly: tests/theme-pref.test.mjs.
 */

/** What the pref may be set to, as Rancher's own `options` list has it. */
export const THEMES = ['light', 'dark', 'auto'];

/** One spelling for the two that exist: the account's copy is written `ui-dark`, the cookie `dark`. */
export function normalTheme(value) {
  return String(value ?? '').trim().replace(/^ui-/, '');
}

/**
 * Whether a theme write now is the person's own, from what the page can see.
 *
 * - `automated`: the tab carries Dev's automation marker (visit-gate.mjs `automationOf`: `window.__devAutomation`,
 *   `sessionStorage['dev.automation']`, `?dev-automation=1`). A capture tool presses real keys and clicks over CDP,
 *   which a press cannot tell from a person's, so the marker is what refuses it (2026-11-27: a scripted click in a
 *   marked tab saved a theme to the account).
 * - `webdriver`: `navigator.webdriver`, true in a browser under automation.
 * - `active`: `navigator.userActivation.isActive`, true for a few seconds after a real click or key
 *   press in this document; script cannot set it. Undefined in a browser without the API, which is
 *   taken as yes, so such a browser keeps Rancher's behavior rather than losing the account.
 * - `visible`: whether the tab is in front of somebody (`document.visibilityState === 'visible'`).
 */
/** @param {{ automated?: boolean, webdriver?: boolean, active?: boolean, visible?: boolean }} [state] */
export function themeWriteAllowed({
  automated = false, webdriver = false, active = undefined, visible = true,
} = {}) {
  if (automated || webdriver === true || visible === false) {
    return false;
  }

  return active !== false;
}

/** Set on a definition this module has guarded, so a second evaluation of the bundle leaves it alone. */
export const GUARDED = '__devThemeGuarded';

/**
 * Rancher's own definition of the pref, with the account write made conditional, or null when there is
 * nothing to do.
 *
 * Everything else is Rancher's, spread rather than rebuilt: `parseJSON`, `asCookie`, `options`,
 * `mangleRead` and `mangleWrite` are read by the cookie, the account and the Preferences page. Only
 * `asUserPreference` changes, from a value into a question asked at the moment of the write: the
 * shell's `set` is the only reader of it (`loadServer` reads every key whatever it says), so the
 * account's value still loads on every boot and in every other preference write, as in Rancher.
 *
 * A definition that already says no account write (`asUserPreference: false`, which is what
 * theme-local.ts made it until 2026-11-27) is Rancher's default again, `true`, guarded: the
 * definition this replaces is not left behind by a page that loaded the older bundle first.
 */
export function guardedThemeDefinition(definition, allowed) {
  if (!definition || definition[GUARDED]) {
    return null;
  }
  const guarded = { ...definition };

  Object.defineProperty(guarded, 'asUserPreference', {
    enumerable: true,
    get:        () => !!allowed(),
  });
  Object.defineProperty(guarded, GUARDED, { value: true });

  return guarded;
}
