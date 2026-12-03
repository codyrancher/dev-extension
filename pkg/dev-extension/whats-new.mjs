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
