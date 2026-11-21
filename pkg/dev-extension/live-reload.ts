/**
 * Live reload in the page (the owner's word, 2026-11-17; live-reload.mjs has the rules). live-feed.ts hands this every
 * `/live` push it hears: a live tab reloads itself onto each build the tool serves, and a tab that wanted live and fell
 * back to stable goes live again on a build it has not tried. Each build is tried once per tab (channel.ts's
 * TRIED_KEY), so a build that cannot load, or throws, costs one reload.
 *
 * Never under the person: a reload waits while the tab is hidden, while a newer build compiles, on a Rancher form,
 * while text typed into a box is unsent, while focus is in a field with text, and for two seconds after any key or
 * click. A wait that lasts says so on the live badge (channel.ts's noteOnBadge), and the Dev menu's Reload goes now.
 *
 * Only a tab that is live, or wants live, listens for anything: in a stable tab this is nothing.
 *
 * Page code that Chrome runs: every browser function is called on its own object or bare, never kept as a property
 * of something else.
 */
import {
  CHANNEL, TRIED_KEY, storedChannel, reloadPage, switchToLive, backToStable, noteOnBadge,
} from './channel';
import { liveTabOf } from './live-menu.mjs';
import {
  liveReloadStep, liveReloadWait, liveReloadForm, LIVE_RELOAD_RECHECK_MS, LIVE_RELOAD_WAITS, LIVE_RELOAD_SAID,
} from './live-reload.mjs';

type Json = any;

/** The input types that hold no text a person typed. */
const NOT_TEXT = ['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'];

let started = false;
/** When the person last pressed a key or a pointer. */
let lastInput = 0;
/** The boxes the person has typed into, while they are on the page. */
const typed = new Set<Json>();
/** The reload waiting for its moment: `{ act, build, building }` (liveReloadStep), or null. */
let pending: Json = null;
let timer: ReturnType<typeof setTimeout> | null = null;
/** What the badge says now, so a wait does not write the same words every second. */
let said = '';
/** The build and asset hashes currently applied in this tab (updated on CSS HMR without a reload). */
let appliedBuild = 0;
let appliedCssHash = '';

/** The build this tab last reloaded for or fell back from (TRIED_KEY), 0 for none. */
function triedBuild(): number {
  try {
    return Number(window.sessionStorage.getItem(TRIED_KEY)) || 0;
  } catch (e) {
    return 0;
  }
}

function touched(): void {
  lastInput = Date.now();
}

function typedInto(event: Json): void {
  lastInput = Date.now();
  const el = event?.target;

  // xterm's own textarea takes every key of a terminal and keeps none of it: the shell holds what was typed.
  if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') && !String(el.className || '').includes('xterm-helper-textarea')) {
    typed.add(el);
  }
}

/**
 * Text the person typed and has not sent: in a textarea anywhere (a composer, a comment, a hidden drawer tab's), or in
 * an input in a dialog. An input elsewhere is a filter or a search, worth no wait unless focus is in it. A box gone
 * from the page is forgotten.
 */
function unsent(): boolean {
  for (const el of [...typed]) {
    if (!el.isConnected) {
      typed.delete(el);
    } else if (String(el.value || '').trim()) {
      if (el.tagName === 'TEXTAREA') {
        return true;
      }
      try {
        if (el.closest('dialog, [role="dialog"], [aria-modal="true"]')) {
          return true;
        }
      } catch (e) {
        // An element with no closest: not in a dialog.
      }
    }
  }

  return false;
}

/** Whether focus is in a field with text in it: an empty composer (after a send) is no reason to wait. */
function typing(): boolean {
  const el: Json = document.activeElement;

  if (!el) {
    return false;
  }
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    return !NOT_TEXT.includes(String(el.type || '').toLowerCase()) && !!String(el.value || '').trim();
  }

  return !!el.isContentEditable && !!String(el.textContent || '').trim();
}

function onForm(): boolean {
  try {
    return liveReloadForm(window.location.pathname, window.location.search);
  } catch (e) {
    return false;
  }
}

function say(note: string): void {
  if (note === said) {
    return;
  }
  said = note;
  noteOnBadge(note);
}

/** Note the build as tried, then reload, hot-swap CSS, or go live. Nothing when the note cannot be kept: it is what stops a loop. */
function go(step: Json): void {
  if (step.act === 'escape') {
    backToStable();

    return;
  }
  if (step.act === 'css') {
    const cfg = (window as Json).__devLiveConfig;

    if (typeof cfg?.swapCss === 'function') {
      cfg.swapCss(
        step.css,
        () => {
          appliedBuild = Number(step.build) || appliedBuild;
          appliedCssHash = String(step.cssHash || '');
          cfg.build = appliedBuild;
          cfg.cssHash = appliedCssHash;
          cfg.css = step.css;
          try {
            window.sessionStorage.setItem(TRIED_KEY, String(appliedBuild));
          } catch (e) {}
          say('');
        },
        () => reloadPage(),
      );

      return;
    }
  }
  const build = String(step.build);

  try {
    window.sessionStorage.setItem(TRIED_KEY, build);
    if (window.sessionStorage.getItem(TRIED_KEY) !== build) {
      return;
    }
  } catch (e) {
    return;
  }
  if (step.act === 'retry') {
    switchToLive();
  } else {
    reloadPage();
  }
}

/** Reload now if the person is free, else wait: for the tab to be shown, for the next push, or a second. */
function settle(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (!pending) {
    say('');

    return;
  }
  // CSS-only updates swap the stylesheet in place without touching DOM state, focus or unsent text,
  // so they only wait while a newer compile is actively running.
  if (pending.act === 'css') {
    if (!pending.building) {
      const step = pending;

      pending = null;
      go(step);
    }

    return;
  }
  const wait = liveReloadWait({
    hidden:   document.visibilityState === 'hidden',
    building: !!pending.building,
    form:     onForm(),
    unsent:   unsent(),
    typing:   typing(),
    idleMs:   Date.now() - lastInput,
  });

  if (!wait) {
    const step = pending;

    pending = null;
    go(step);

    return;
  }
  say(pending.act === 'reload' && LIVE_RELOAD_SAID.includes(wait) ? `#${ pending.build } is ready: this tab loads it ${ (LIVE_RELOAD_WAITS as Json)[wait] }.` : '');
  // Shown comes with visibilitychange, and a build's end with its push: only the person's own waits are looked at again.
  if (wait !== 'hidden' && wait !== 'building') {
    timer = setTimeout(settle, LIVE_RELOAD_RECHECK_MS);
  }
}

/** Whether this tab follows the build for a reload: a live tab, or one that wants live and fell back to stable. */
export function liveReloadWanted(): boolean {
  return CHANNEL === 'live' || storedChannel() === 'live';
}

/** Start listening, in a tab that follows the build (live-feed.ts calls this with its /live watch). */
export function startLiveReload(): void {
  if (started || !liveReloadWanted()) {
    return;
  }
  started = true;
  document.addEventListener('keydown', touched, true);
  document.addEventListener('pointerdown', touched, true);
  document.addEventListener('input', typedInto, true);
  document.addEventListener('visibilitychange', settle);
}

/** Every `/live` push live-feed.ts hears: what this tab does about the build served now. */
export function liveReloadSeen(record: Json): void {
  if (!started) {
    return;
  }
  const tab = liveTabOf(window);
  const cfg = (window as Json).__devLiveConfig || {};
  const running = appliedBuild || tab.build;
  const runningJsHash = String(cfg.jsHash || '');
  const runningCssHash = appliedCssHash || String(cfg.cssHash || '');
  const step = liveReloadStep({
    active: tab.active, wanted: storedChannel(), running, tried: triedBuild(), runningJsHash, runningCssHash, record,
  });

  pending = step.act === 'none' ? null : step;
  if (!pending && tab.active === 'live' && record?.build?.state === 'failed' && Number(record?.build?.build) > Number(running || 0)) {
    const err = record?.build?.errors?.[0]?.message ? `: ${ String(record.build.errors[0].message).split('\n')[0].slice(0, 120) }` : '';

    say(`#${ record.build.build } failed${ err }.`);

    return;
  }
  settle();
}
