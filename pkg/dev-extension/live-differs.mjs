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
 * `{ differs, why }`: the live build serves something and its checkout has uncommitted changes, or its commit is
 * not the installed release's. A release whose commit is not known says nothing; neither does a build not serving.
 */
export function liveDiffers(record, installed) {
  const build = record?.build || {};

  if (!(Number(build.serving) > 0)) {
    return { differs: false, why: '' };
  }
  if (build.dirty) {
    return { differs: true, why: 'Live has changes not in stable: its checkout has uncommitted changes.' };
  }
  const releaseSha = liveReleaseSha(record?.release, installed);

  if (build.sha && releaseSha && String(build.sha) !== releaseSha) {
    return { differs: true, why: `Live has changes not in stable: it is built from commits after ${ installed }.` };
  }

  return { differs: false, why: '' };
}
