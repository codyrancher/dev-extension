/**
 * Current Live changes (the person, 2026-12-03: "a button to request the creation of it comparing DEV LIVE changes to
 * the default DEV"; then "On a live tab, it should have a tour of Current Live changes, which should be the current live
 * changes that are still not on stable ... only shows on the Live tab"): the Workbench menu's item in a Live tab, for an
 * admin, while Live differs from the installed version (live-differs.mjs). Make a tour of the current Live changes asks
 * the Live workspace's agent for one with the my-guided-tour skill; once it is saved (GET /tours, tour-format.mjs) the
 * item plays it. A tour per Live build, named after its commit, so a new build asks for a new one; at the release it
 * becomes What's new (whats-new.mjs).
 *
 * Pure, for tests/live-tour.test.mjs.
 */

export const LIVE_TOUR_SKILL = 'my-guided-tour';

const short = (sha) => String(sha || '').slice(0, 8).toLowerCase();

/** The id of the tour of a Live build: `live-` and its commit's first eight; '' for no commit. */
export function liveTourId(sha) {
  const s = short(sha);

  return /^[0-9a-f]{7,8}$/.test(s) ? `live-${ s }` : '';
}

/** The Live workspace the ask goes to: the one /live's slot is bound to, '' while none is (or it is being removed). */
export function liveTourWorkspace(record) {
  const bound = record?.bound;

  return bound && !bound.removing ? String(bound.workspace || '') : '';
}

/** The conversation the ask goes to in the Live workspace, one per build. */
export function liveTourTitle(sha) {
  return `Tour of what's new in Live ${ short(sha) }`;
}

/**
 * Whether a tour of what Live changed is worth asking for: Live differs from the installed version (live-differs.mjs),
 * or that cannot be told because the installed release's commit is not known (a release built outside dev-api's runner
 * leaves its record empty) while a Live build serves. The ask then says how to find that commit.
 */
export function liveTourWorthAsking({ differs = false, installedSha = '', build = null } = {}) {
  return !!differs || (!installedSha && Number(build?.serving) > 0);
}

/**
 * The Live section's tour row: `{ state, id, label, detail }`, state '' (no row: Live is the installed version, or its
 * build is not known), 'make', 'asked' (this browser asked for this build's tour) or 'play' (it is saved).
 */
export function liveTourRow({ differs = false, build = null, tours = [], asked = null } = {}) {
  const id = liveTourId(build?.sha);

  if (!differs || !id) {
    return {
      state: '', id: '', label: '', detail: '',
    };
  }
  const saved = (Array.isArray(tours) ? tours : []).find((t) => t?.id === id);

  if (saved) {
    return {
      state: 'play', id, label: 'Current Live changes', detail: `A tour of what this Live build has that the installed version does not: ${ saved.steps } step${ saved.steps === 1 ? '' : 's' }`,
    };
  }
  if (asked?.id === id) {
    return {
      state: 'asked', id, label: 'Making the tour of the current Live changes…', detail: 'The Live workspace\'s agent is on it. It shows here, ready to play, when it is saved.',
    };
  }

  return {
    state: 'make', id, label: 'Make a tour of the current Live changes', detail: 'The Live workspace\'s agent makes a guided tour of what this Live build has that the installed version does not.',
  };
}

/**
 * What the Live workspace's agent is asked: the two commits to compare, whether Live has uncommitted changes, and the
 * tour's id, channel and `about`. When the installed release's commit is not known, how to find it.
 */
export function liveTourPrompt({ installed = '', installedSha = '', build = {} } = {}) {
  const id = liveTourId(build.sha);
  const from = installedSha ? `${ installed } (${ short(installedSha) })` : installed;

  return [
    `Make a guided tour of what Workbench Live changed compared with the installed version, with the ${ LIVE_TOUR_SKILL } skill and its "A tour of what Live changed".`,
    '',
    `- The installed version: Workbench ${ installed }${ installedSha ? `, built from commit ${ installedSha }` : `. Its commit is not known here: it is the one whose subject starts "dev-extension ${ installed }:" (or "Release ${ installed }") in this workspace's checkout` }.`,
    `- Live: commit ${ build.sha }${ build.dirty ? ', with uncommitted changes in the checkout (Live serves the working tree, so they are in it)' : '' }.`,
    '',
    `The tour: id \`${ id }\`, channel \`live\`, title "What's new in Live", about from "${ from }" to "Live ${ short(build.sha) }". Tour only what a person can see and use. Check it with --live, look at every picture, and save it with --live --save: Current Live changes, in the Workbench menu of a Live tab, then plays it, and at the release it becomes What's new for everyone.`,
  ].join('\n');
}
