// Promotion to the public chart site (onboarding P5, U15, U16, U34): only a release that reached `verified` on the
// owner's cluster is copied there, after the fact, by a step of its own (scripts/promote-release.mjs) that runs where
// the publish guard can run. It reads what the in-cluster repository already serves and lays the version out on the
// public site's files with scripts/release-site.sh (the guard over the tree, the plugin and the chart archive; the
// newest 20 versions kept); pushing or uploading those files is its caller's. It never touches the `charts` branch,
// the release record, the runner or the installed release, so a refused or failed promotion changes nothing about the
// release already installed, and nothing about the owner's release waits for it.
//
// Why not dev-api's runner: dev-api is within about a kilobyte of the size its page carries it at
// (tests/livedev-phase5c.test.mjs holds it under 420,000 bytes), and a Job of its own would not fit; the step runs from
// the owner's checkout instead, as the Ship checklist's last step.
//
// Plain JavaScript; every top-level name starts with `releasePromote` or `RELEASE_PROMOTE_`.

/** How many versions the public site keeps (D3): a Rancher that needs to go back finds the version it ran. */
export const RELEASE_PROMOTE_KEEP = 20;

const RELEASE_PROMOTE_VERSION = /^\d+\.\d+\.\d+$/;

/**
 * Why `version` may not be promoted now, or '' when it may: /live's `release` (the runner's record) must say that very
 * version is `verified`, or its history must. `staging` (a staging site, never the public one) skips the check, for
 * builds that never ran on the owner's cluster.
 */
export function releasePromoteRefusal({ release = null, version = '', staging = false } = {}) {
  if (!RELEASE_PROMOTE_VERSION.test(String(version))) {
    return `"${ version }" is not a version.`;
  }
  if (staging) {
    return '';
  }
  const r = release || {};
  const verified = (r.version === version && r.state === 'verified') || (r.history || []).some((h) => h.version === version && h.state === 'verified');

  if (verified) {
    return '';
  }
  if (r.version === version) {
    return `${ version } is ${ r.state || 'not settled' } on this cluster, not verified: only a release that passed its checks here is promoted.`;
  }

  return `${ version } has not been verified on this cluster: only a release that passed its checks here is promoted.`;
}
