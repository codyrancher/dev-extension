// Whether the live build has something the installed release does not (the person, 2026-11-27: "We should
// highlight the switcher/live entry whenever live differs from stable"). The Dev menu's switcher and its Live
// entries get an accent dot then, in a stable tab (there is something newer to try) and in a live tab alike.
//
// From what /live already says: the live build's commit and whether its checkout has uncommitted changes
// (`build.sha`, `build.dirty`), and the commits of the releases dev-api's runner made (`release.sha` for the newest,
// `release.history` for the ones before). The installed release is Rancher's (its UIPlugin's version, or this tab's
// own when that is unread). Pure, for node tests.

/** The commit a release was built from, from /live's release record; '' when the record does not say. */
export function liveReleaseSha(release, version) {
  if (!release || !version) {
    return '';
  }
  if (release.version === version && release.sha) {
    return String(release.sha);
  }
  const past = (Array.isArray(release.history) ? release.history : []).filter((h) => h?.version === version && h?.sha);

  return past.length ? String(past[past.length - 1].sha) : '';
}

/**
 * `{ differs, why, fp }`: the live build serves something and its checkout has uncommitted changes, or its commit is
 * not the installed release's. A release whose commit is not known says nothing; neither does a build not serving.
 * `fp` is what the difference is, `<build.sha>|dirty` or `<build.sha>|clean`: the Dev switcher pulses until the person
 * has seen this one (nextup-cards-v3.md §4.2), so a new commit or a clean checkout turning dirty is new again, and
 * another save into a checkout already dirty is not.
 */
export function liveDiffers(record, installed) {
  const build = record?.build || {};

  if (!(Number(build.serving) > 0)) {
    return { differs: false, why: '', fp: '' };
  }
  const fp = `${ String(build.sha || '') }|${ build.dirty ? 'dirty' : 'clean' }`;

  if (build.dirty) {
    return { differs: true, why: 'Live has changes not in stable: its checkout has uncommitted changes.', fp };
  }
  const releaseSha = liveReleaseSha(record?.release, installed);

  if (build.sha && releaseSha && String(build.sha) !== releaseSha) {
    return { differs: true, why: `Live has changes not in stable: it is built from commits after ${ installed }.`, fp };
  }

  return { differs: false, why: '', fp: '' };
}

/** How long the Dev menu stays open before what the switcher pulses for counts as seen: the inbox's 800ms. */
export const SWITCHER_SEEN_MS = 800;

/**
 * Whether the stable tab's Dev switcher pulses (nextup-cards-v3.md §4.2): live differs, the person has not seen this
 * difference (`seenFp`), and the menu is closed. A live tab never pulses: its "↻" or "⚠" is the cue there.
 */
export function switcherPulses(diff, { liveTab = false, seenFp = '', menuOpen = false } = {}) {
  return !liveTab && !menuOpen && !!diff?.differs && !!diff.fp && diff.fp !== seenFp;
}
