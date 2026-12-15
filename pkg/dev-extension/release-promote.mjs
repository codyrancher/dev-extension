// Promotion to the public chart site (onboarding P5, U15, U16, U34): only a release that reached `verified` on the
// owner's cluster is copied there, after the fact, by a step of its own (scripts/promote-release.mjs) that runs where
// the publish guard can run. It reads what the in-cluster repository already serves and lays the version out on the
// public site's two trees, the catalog and the plugin bundles, with scripts/release-site.sh (the guard over the tree,
// the plugin and the chart archive; the newest 20 versions kept on both); pushing or uploading them is its caller's. It never touches the `charts` branch,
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

/** An `owner/name` GitHub repository. */
const RELEASE_PROMOTE_REPO = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** The public repository's branch Rancher installs from (B1, B2): replaced by each promotion, never a mirror. */
export const RELEASE_PROMOTE_BRANCH = 'charts';

/**
 * The public repository's branch the plugin bundles are served from, beside `charts` (2026-12-03): Rancher fetches
 * them file by file from its raw URL and never clones it, so a clone of `charts` stays a few hundred KB however many
 * versions are kept, instead of about 14 MB a version.
 */
export const RELEASE_PROMOTE_PLUGIN_BRANCH = 'plugin';

/**
 * Why a promotion to the GitHub repository `repo` may not go out while it advertises `tags`, or '' when it advertises
 * none (`tags` null: they could not be listed). Rancher v2.16 clones a Git repository with go-git under a two-minute
 * limit for the whole clone, and go-git's default tag mode fetches every tag the repository advertises, with its
 * history, whatever the branch and depth: with 367 old release tags that clone was 2.8 GB (2026-12-03, measured with
 * go-git as Rancher calls it), and the repository stayed "Downloading". The public repository carries no tags.
 */
export function releasePromoteTagsRefusal({ repo = '', tags = [] } = {}) {
  if (!tags) {
    return `Could not list the tags of ${ repo }: a promotion goes out only once it is known to advertise none.`;
  }
  if (!tags.length) {
    return '';
  }

  return `${ repo } advertises ${ tags.length } tag(s) (${ tags.slice(0, 2).join(', ') }${ tags.length > 2 ? ', ...' : '' }), and Rancher v2.16's clone of it fetches every tag with its history: delete them first (pkg/dev-extension/CLAUDE.md, "Promotion to the public site").`;
}

/**
 * The catalog's base URL when it is a GitHub repository's branch, or '' for anything that is not `owner/name` and a
 * branch name: the branch's raw files on raw.githubusercontent.com, which Rancher reads anonymously over https as a
 * Helm index (server side, so the content type does not matter). The chart's icon is under it. With
 * promote-release.mjs's `--plugin-raw` the plugin's endpoints are too, as they were before releasePromotePagesBase.
 */
export function releasePromoteGithubBase(repo = '', branch = RELEASE_PROMOTE_BRANCH) {
  if (!RELEASE_PROMOTE_REPO.test(String(repo)) || !/^[A-Za-z0-9._-]+$/.test(String(branch))) {
    return '';
  }

  return `https://raw.githubusercontent.com/${ repo }/${ branch }`;
}

/**
 * Where GitHub Pages serves a repository's site, the plugin bundles' base (lap 5's R1): `https://<owner>.github.io/<name>`,
 * the owner lowercased as Pages names its host (a repository named `<owner>.github.io` is served at the host's root), or ''
 * for anything that is not `owner/name`. Until Rancher has cached a UIPlugin it proxies the plugin's files from the
 * chart's endpoint, and raw.githubusercontent.com answers a `.js` as text/plain with `x-content-type-options: nosniff`,
 * which Chromium refuses to run: a Reload pressed a few seconds after the install, over a slow link, loaded no
 * Workbench. Pages answers it as application/javascript. Pages builds the site from the `plugin` branch's root (set once
 * in the repository's settings), so the branch is not part of the address.
 */
export function releasePromotePagesBase(repo = '') {
  if (!RELEASE_PROMOTE_REPO.test(String(repo))) {
    return '';
  }
  const [owner, name] = String(repo).split('/');
  const host = `${ owner.toLowerCase() }.github.io`;

  return name.toLowerCase() === host ? `https://${ host }` : `https://${ host }/${ name }`;
}

/**
 * An address as a block of its own that never wraps and scrolls sideways when the panel is narrower. Rancher's DETAIL
 * (ChartReadme.vue) gives every pre and code `white-space: break-spaces; word-break: break-word`, which broke the raw
 * index address after "dev-" at 1440 wide (lap 3b's P6); its sanitizer limits the tags, not the attributes, so the
 * block's own style wins. Never a soft hyphen or zero-width space, which would be copied with the address.
 */
export const RELEASE_PROMOTE_ADDRESS_STYLE = 'white-space: pre; overflow-x: auto; overflow-wrap: normal; word-break: normal';

/**
 * The chart's README (Rancher's DETAIL section, L1) from scripts/chart-readme.md: its `__REPOSITORY_STEP__` becomes the
 * Add Repository step for this site. The route is always the Helm index URL, which Rancher reads over https without
 * cloning anything (`url`, or for GitHub (`repo`) the branch's raw address); a GitHub site adds the Git repository and
 * branch as the other route, now that the branch holds the charts alone.
 *
 * Each value is a line of its own, out of the numbered list, and each address is a block alone that does not wrap
 * (RELEASE_PROMOTE_ADDRESS_STYLE): Rancher's DETAIL is a narrow panel, and "Git Repo URL:" beside the address, indented
 * by the list, broke it after "dev-" (the fresh-install test, N17). The form's button is Add Repository on v2.15 and
 * later (N9).
 */
export function releasePromoteReadme(template = '', { repo = '', branch = RELEASE_PROMOTE_BRANCH, url = '' } = {}) {
  const html = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const address = (label, value) => [`**${ label }:**`, '', `<pre style="${ RELEASE_PROMOTE_ADDRESS_STYLE }"><code style="${ RELEASE_PROMOTE_ADDRESS_STYLE }">${ html(value) }</code></pre>`, ''];
  const index = repo ? releasePromoteGithubBase(repo, branch) : url;
  const step = [
    '2. For **Target**, choose **Helm Repository** (on v2.10 to v2.13, *http(s) URL to an index generated by Helm*), fill in these fields and click **Add Repository** (**Create** on v2.10 to v2.14):',
    '',
    '**Name:** `workbench`',
    '',
    ...address('Index URL', index),
    ...(repo ? [
      'Or, for **Target**, choose **Git Repository** (on v2.10 to v2.13, *Git repository containing Helm chart or cluster template definitions*) and fill in these instead:',
      '',
      ...address('Git Repo URL', `https://github.com/${ repo }`),
      `**Git Branch:** \`${ branch }\``,
      '',
    ] : []),
  ];

  return String(template).replace('__REPOSITORY_STEP__', step.slice(0, -1).join('\n'));
}

/**
 * Why a promotion may not go out with the default skills repository it names, or '' when it may. The public site's
 * chart is how a new installation learns which skills its agents follow (`dev.rancher.io/default-skills-repo`,
 * release-site.sh's DEFAULT_SKILLS_REPO); a promotion that forgot it published a chart whose new installations said
 * "No skills repository is set" at their first agent. So it is named every time (`skills`), or left out on purpose
 * (`without`).
 */
export function releasePromoteSkillsRefusal({ skills = '', without = false } = {}) {
  const repo = String(skills || '').trim();

  if (without) {
    return repo ? 'Name a default skills repository or say to publish without one, not both.' : '';
  }
  if (!repo) {
    return 'Name the skills repository new installations follow (--skills-repo owner/name, or DEFAULT_SKILLS_REPO), or --no-skills-repo to publish without one.';
  }

  return RELEASE_PROMOTE_REPO.test(repo) ? '' : `"${ repo }" is not an owner/name repository.`;
}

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
