/**
 * What's new (the person, 2026-12-03: "WE want the tour to be a feature for now that only shows the new changes"; the
 * Hack Week's tours stay on their own page): the tours the Workbench menu's What's new lists.
 *
 *   - The installed version's tour, for everyone: `release-<version>`, the Live tour of the build that was released,
 *     moved to stable at the release (its channel `stable`, checked in a normal tab before it was saved).
 *   - The Live build's tour, for an admin, as the Live section is: `live-<first 8 of /live's build commit>`.
 *
 * Any other tour on the Rancher is not listed: an older release's, an older Live build's, or one not about a change
 * shows a version this one may no longer be.
 *
 * Pure, for tests/whats-new.test.mjs.
 */
import { liveTourId } from './live-tour.mjs';

/** The id of a released version's tour: `release-` and the version with dashes ("0.3.87607" → `release-0-3-87607`). */
export function releaseTourId(version) {
  const v = String(version || '').trim();

  return /^\d+(\.\d+)*$/.test(v) ? `release-${ v.replace(/\./g, '-') }` : '';
}

/** The tours What's new lists, the installed version's first. */
export function whatsNewTours(tours, { installed = '', liveSha = '', admin = false } = {}) {
  const list = Array.isArray(tours) ? tours.filter((t) => t?.id) : [];
  const release = releaseTourId(installed);
  const live = admin ? liveTourId(liveSha) : '';

  return [
    ...list.filter((t) => release && t.id === release),
    ...list.filter((t) => live && t.id === live),
  ];
}
