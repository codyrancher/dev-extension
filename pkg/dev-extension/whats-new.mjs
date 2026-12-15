/**
 * What's new (the person, 2026-12-03: "On the normal tab you should see Whats New, which should be the latest live. On a
 * live tab, it should have a tour of Current Live changes ... the Whats new shows on both tabs since it is always
 * relevant, and the Current Live Changes only shows on the Live tab"): the tour the Workbench menu's What's new lists,
 * in every tab and for everyone: the installed version's, `release-<version>`, the Live tour of the build that was
 * released, moved over at the release and playable in any tab. The Live build's own tour is Current Live changes, in a
 * Live tab only (live-tour.mjs, components/LiveTourRow.vue). Any other tour on the Rancher is not listed: an older
 * release's, an older Live build's, or one not about a change shows a version this one may no longer be.
 *
 * Pure, for tests/whats-new.test.mjs.
 */

import { tourPlaysIn } from './tour-format.mjs';

/** The id of a released version's tour: `release-` and the version with dashes ("0.3.87607" → `release-0-3-87607`). */
export function releaseTourId(version) {
  const v = String(version || '').trim();

  return /^\d+(\.\d+)*$/.test(v) ? `release-${ v.replace(/\./g, '-') }` : '';
}

/** The tours What's new lists: the installed version's, when it has one. */
export function whatsNewTours(tours, { installed = '' } = {}) {
  const release = releaseTourId(installed);

  return (Array.isArray(tours) ? tours : []).filter((t) => release && t?.id === release);
}

/**
 * Whether the Workbench menu offers What's new (lap 6 of the fresh-install test, T3): the installed version has a tour
 * that plays in this tab (`channel`, channel.ts's). A fresh install has none, and the empty sheet it opened told a new
 * person about a Live tab and a menu item they do not have.
 */
export function whatsNewShown(tours, { installed = '', channel = 'stable' } = {}) {
  return whatsNewTours(tours, { installed }).some((t) => tourPlaysIn(t, channel));
}

/**
 * The tours this browser has played, kept in localStorage under this key as a JSON list of tour ids, newest last. It
 * is what makes What's new say "New" for a tour until the person has played it here.
 */
export const PLAYED_KEY = 'dev.whatsNew.played';

/** The most played ids kept: one tour a release, so the last few releases' are plenty and the key stays small. */
export const PLAYED_MAX = 20;

/** The played ids in what the key holds; anything it cannot read (nothing, bad JSON, not a list) is none played. */
export function readPlayed(text) {
  try {
    const list = JSON.parse(text || '[]');

    return Array.isArray(list) ? list.filter((id) => typeof id === 'string' && id) : [];
  } catch (e) {
    return [];
  }
}

/** The played ids with `id` added as the newest, once, and only the newest PLAYED_MAX kept. */
export function withPlayed(played, id) {
  const list = (Array.isArray(played) ? played : []).filter((p) => p !== id);

  return (id ? [...list, id] : list).slice(-PLAYED_MAX);
}

/** The id of the tour What's new lists that this browser has not played yet, or '' when there is none. */
export function unplayedWhatsNew(tours, { installed = '', played = [] } = {}) {
  const tour = whatsNewTours(tours, { installed }).find((t) => !(played || []).includes(t.id));

  return tour ? tour.id : '';
}

/** Why the Workbench menu's button pulses while What's new has a tour this browser has not played. */
export const WHATS_NEW_WHY = 'What\'s new has a tour of this version you have not played yet.';

/**
 * The Workbench menu button's accessible name (pages/DevShell.vue): what it is, which build, and why it pulses. Two
 * reasons sit side by side and each is said while it applies, Live's first: `liveWhy` while the Live switcher pulses
 * (live-differs.mjs switcherPulses, with liveDiffers's `why`), and `whatsNew` while What's new has a tour not played
 * here (unplayedWhatsNew). A stable tab with neither is undefined, so the button is named by its own words.
 */
export function workbenchMenuLabel({ liveTab = false, liveWhy = '', whatsNew = false } = {}) {
  const name = liveTab ? 'Workbench menu, Live build' : 'Workbench menu';
  const why = [liveWhy, whatsNew ? WHATS_NEW_WHY : ''].filter(Boolean).join(' ');

  if (why) {
    return `${ name }. New: ${ why }`;
  }

  return liveTab ? name : undefined;
}
