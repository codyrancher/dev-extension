// Promote a release the owner's cluster verified to the public chart site (onboarding P5, U15, U16, U34; the rules
// are pkg/dev-extension/release-promote.mjs's). Run from the owner's checkout once /live says the release is verified,
// as the Ship checklist's last step (pkg/dev-extension/CLAUDE.md, "Ship"):
//
//   node scripts/promote-release.mjs --version <v> --site <dir> --plugin-site <dir> --github <owner/name> --skills-repo <owner/name>
//        [--branch charts] [--plugin-branch plugin] [--plugin-raw] [--fresh] [--from <in-cluster repository>] [--live <dev-api>]
//        [--dist <dist-pkg/dev-extension-<v>>] [--staging]
//   node scripts/promote-release.mjs --version <v> --site <dir> --plugin-site <dir> --url <https://catalog>
//        --plugin-url <https://bundles> --skills-repo <owner/name> [...]
//
// The public site is two trees (2026-12-03): the catalog, which Rancher reads as a Helm index over https or clones as a
// Git repository, holds index.yaml, the icon and the chart archives alone (a few hundred KB); the plugin bundles, about
// 14 MB a version, are a site of their own that Rancher fetches file by file and never clones. Rancher v2.16 clones a
// Git repository with go-git under a two-minute limit for the whole clone, and go-git fetches every tag the repository
// advertises with it, so with --github a repository that advertises any tag is refused (releasePromoteTagsRefusal).
//
//   --github owner/name   the public repository (B1, B2, 2026-12-01): the catalog is its `charts` branch (--branch), read
//            as raw files on raw.githubusercontent.com, and the bundles its `plugin` branch (--plugin-branch), served by
//            GitHub Pages at https://<owner>.github.io/<name> (releasePromotePagesBase, lap 5's R1), which answers a `.js`
//            as JavaScript where raw.githubusercontent.com answers text/plain. The icon is on `charts`, the plugin's
//            endpoint and compressedEndpoint on Pages. The chart's README (Rancher's DETAIL section) names the catalog's
//            raw address as the Helm index URL to add, and the repository and branch as the Git route. The charts
//            promoted before Pages name the `plugin` branch's raw files, which serve the same tree: the site guard
//            accepts them there (its legacy plugin base), so a Rancher that installed one keeps loading it until it
//            ages out of the newest 20.
//   --plugin-raw  with --github, the endpoints on the `plugin` branch's raw files instead of Pages, as before lap 5
//   --url, --plugin-url   any other two https sites instead, the catalog added to Rancher as a Helm index URL
//   --site, --plugin-site  each tree's files as they are now (a checkout of its branch, a copy, or nothing yet): the
//            version is laid out over them with scripts/release-site.sh (the publish guard over this tree, the plugin
//            and the chart archive, then over both trees whole; the newest 20 kept on both), and each is left as a
//            repository of one commit on its branch, holding the published commit's objects when it was a checkout, so
//            that a push sends only what is new
//   --fresh  lay both trees out from nothing instead of over what they hold: for the first promotion over a catalog that
//            still holds a layout the guard refuses (a copy of the private `charts`, or the bundles beside the charts)
//   --from   where the verified release's plugin is read from: the in-cluster repository the runner published to
//            (default http://dev-extension-repo.dev-system.svc); --dist a built plugin instead
//   --live   dev-api, whose /live says what is verified (default $CLAUDE_HARNESS_API)
//   --staging  a staging site, never the public one: skips the verified check, for builds that never ran here
//   --skills-repo owner/name   the skills repository a new installation's agents follow, written into the chart
//            (DEFAULT_SKILLS_REPO does the same); required, or --no-skills-repo to publish a chart without one. Refused
//            when the workspaces it lays out would be refused by this release's services (release-seed.mjs)
//
// With --github, the bundle may name the workspace image the release published, `ghcr.io/<owner>/dev-workspace` by
// digest, `<owner>` being the public repository's (lower case, as ghcr.io names it, by the release runner's own
// releaseRunnerImageRepo): the publish guard excuses exactly that package (release-site.sh's ALLOW_IMAGE), as the
// public repository already names the login. Another owner's image, or the login anywhere else, is still refused;
// with --url, any image the bundle names is.
//
// helm is $HELM, else `helm` on the PATH, else helm v3.16.3 (the release Job's alpine/helm) downloaded for this run and
// checked against its published sha256. It writes nothing but the two trees and a promotion.json beside --site, and
// never touches `charts` of this repository, dev-release or the cluster.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  releasePromoteRefusal, releasePromoteSkillsRefusal, releasePromoteTagsRefusal, releasePromoteGithubBase, releasePromotePagesBase, releasePromoteReadme, RELEASE_PROMOTE_KEEP,
  RELEASE_PROMOTE_BRANCH, RELEASE_PROMOTE_PLUGIN_BRANCH,
} from '../pkg/dev-extension/release-promote.mjs';
import { releaseNotesTsvLine } from '../pkg/dev-extension/release-notes.mjs';
import { releaseSeedRepoProblem } from '../pkg/dev-extension/release-seed.mjs';
import { releaseRunnerImageRepo } from '../pkg/dev-extension/dev-api/release-runner.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const yaml = createRequire(path.join(ROOT, 'package.json'))('js-yaml');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : acc), []));
const version = String(args.version || '');
const site = path.resolve(String(args.site || ''));
const github = String(args.github === true ? '' : (args.github || ''));
const branch = String(args.branch === true ? '' : (args.branch || RELEASE_PROMOTE_BRANCH));
const url = String((github ? releasePromoteGithubBase(github, branch) : args.url) || '').replace(/\/+$/, '');
const pluginSite = path.resolve(String(args['plugin-site'] || ''));
const pluginBranch = String(args['plugin-branch'] === true ? '' : (args['plugin-branch'] || RELEASE_PROMOTE_PLUGIN_BRANCH));
const pluginUrl = String((github ? (args['plugin-raw'] ? releasePromoteGithubBase(github, pluginBranch) : releasePromotePagesBase(github)) : args['plugin-url']) || '').replace(/\/+$/, '');
const legacyPluginUrl = github && !args['plugin-raw'] ? releasePromoteGithubBase(github, pluginBranch) : '';
const from = String(args.from || 'http://dev-extension-repo.dev-system.svc').replace(/\/+$/, '');
const live = String(args.live || process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080');
const said = (state, why) => {
  fs.writeFileSync(path.join(path.dirname(site), 'promotion.json'), JSON.stringify({ version, state, why, at: new Date().toISOString() }, null, 1));
  console[state === 'promoted' ? 'log' : 'error'](`promotion of ${ version }: ${ state }${ why ? `: ${ why }` : '' }`);
};

/** helm v3.16.3, the release Job's own (alpine/helm:3.16.3), with the sha256 helm publishes beside each archive. */
const HELM_PINNED = {
  version: 'v3.16.3',
  sha256:  {
    amd64: 'f5355c79190951eed23c5432a3b920e071f4c00a64f75e077de0dd4cb7b294ea',
    arm64: '5bd34ed774df6914b323ff84a0a156ea6ff2ba1eaf0113962fa773f3f9def798',
  },
};

/** The helm command release-site.sh runs: $HELM, `helm` on the PATH, or the pinned one fetched into `work`. */
async function helmIn(work) {
  if (process.env.HELM) {
    return process.env.HELM;
  }
  if (spawnSync('helm', ['version', '--short'], { stdio: 'ignore' }).status === 0) {
    return 'helm';
  }
  const arch = { x64: 'amd64', arm64: 'arm64' }[os.arch()];

  if (process.platform !== 'linux' || !arch) {
    throw new Error('no helm here: set HELM to a helm 3 binary');
  }
  const name = `helm-${ HELM_PINNED.version }-linux-${ arch }.tar.gz`;
  const bytes = Buffer.from(await fetch(`https://get.helm.sh/${ name }`).then((r) => {
    if (!r.ok) {
      throw new Error(`no helm here, and get.helm.sh answered ${ r.status } for ${ name }: set HELM`);
    }

    return r.arrayBuffer();
  }));

  if (crypto.createHash('sha256').update(bytes).digest('hex') !== HELM_PINNED.sha256[arch]) {
    throw new Error(`${ name } does not match its published sha256: set HELM to a helm 3 binary`);
  }
  fs.mkdirSync(path.join(work, 'helm'), { recursive: true });
  fs.writeFileSync(path.join(work, 'helm', name), bytes);
  execFileSync('tar', ['-xzf', path.join(work, 'helm', name), '-C', path.join(work, 'helm')]);

  return path.join(work, 'helm', `linux-${ arch }`, 'helm');
}

if (!args.site || !args['plugin-site'] || site === pluginSite || !/^https:\/\//.test(url) || !/^https:\/\//.test(pluginUrl) || url === pluginUrl || (github && branch === pluginBranch) ||
  (args.github && (args.url || args['plugin-url'])) || (args['plugin-raw'] && !github)) {
  console.error('usage: promote-release.mjs --version <v> --site <dir> --plugin-site <dir> (--github <owner/name> [--branch charts] [--plugin-branch plugin] [--plugin-raw] | --url <https://catalog> --plugin-url <https://bundles>) --skills-repo <owner/name> [--fresh] [--from <repo>] [--dist <dir>] [--live <dev-api>] [--staging]');
  process.exit(2);
}
/** The tags a GitHub repository advertises, read anonymously as Rancher would, or null when they could not be read. */
function publicTags(repo) {
  const out = spawnSync('git', ['ls-remote', '--tags', '--refs', `https://github.com/${ repo }.git`], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });

  return out.status === 0 ? out.stdout.split('\n').map((l) => (l.split('\t')[1] || '').replace(/^refs\/tags\//, '')).filter(Boolean) : null;
}

const skills = String(args['skills-repo'] === true ? '' : (args['skills-repo'] || process.env.DEFAULT_SKILLS_REPO || '')).trim();
const release = args.staging ? null : await fetch(`${ live }/live`).then((r) => r.json()).then((l) => l.release).catch(() => null);
const refusal = releasePromoteRefusal({ release, version, staging: !!args.staging }) || releasePromoteSkillsRefusal({ skills, without: !!args['no-skills-repo'] }) ||
  (github ? releasePromoteTagsRefusal({ repo: github, tags: publicTags(github) }) : '');
const seedProblem = refusal || !skills || args.staging ? '' : releaseSeedRepoProblem(skills);

if (refusal || seedProblem) {
  said('refused', refusal || `the skills repository ${ skills } is behind this release: ${ seedProblem }. Bring its seed up to date first.`);
  process.exit(1);
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-'));

try {
  // A root release-site.sh reads: this tree's scripts, the verified plugin, and that release's own summary line. The
  // publish guard it runs from root/scripts loads its rules from pkg/ and Rancher's own assets from node_modules/, so
  // those two are this checkout's, linked in; without them the guard could not run and every promotion was refused.
  const root = path.join(work, 'root');
  const dist = path.join(root, 'dist-pkg', `dev-extension-${ version }`);

  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const f of ['chart-template', 'release-site.sh', 'publish-guard.mjs', 'publish-guard-allowlist.json']) {
    fs.cpSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f), { recursive: true });
  }
  for (const f of ['pkg', 'node_modules']) {
    fs.symlinkSync(path.join(ROOT, f), path.join(root, f));
  }
  const readme = path.join(work, 'chart-readme.md');

  fs.writeFileSync(readme, releasePromoteReadme(fs.readFileSync(path.join(ROOT, 'scripts', 'chart-readme.md'), 'utf8'), { repo: github, branch, url }));
  fs.mkdirSync(dist, { recursive: true });
  if (args.dist) {
    fs.cpSync(String(args.dist), dist, { recursive: true });
  } else {
    const tgz = path.join(work, 'plugin.tgz');

    fs.writeFileSync(tgz, Buffer.from(await fetch(`${ from }/extensions/dev-extension/${ version }.tgz`).then((r) => {
      if (!r.ok) {
        throw new Error(`${ from } has no plugin for ${ version } (${ r.status })`);
      }

      return r.arrayBuffer();
    })));
    execFileSync('tar', ['-xzf', tgz, '-C', work]);
    fs.cpSync(path.join(work, version, 'plugin'), dist, { recursive: true });
  }
  // The summary and agent boot hash the release was published with: its own chart in the repository's index.
  const index = args.dist ? null : yaml.load(await fetch(`${ from }/index.yaml`).then((r) => r.text()));
  const chart = (index?.entries?.['dev-extension'] || []).find((e) => e.version === version);
  const notes = chart?.annotations || {};
  const own = fs.readFileSync(path.join(ROOT, 'scripts', 'release-notes.generated.tsv'), 'utf8').split('\n').find((l) => l.startsWith(`${ version }\t`));
  const line = notes['dev.rancher.io/summary'] ? releaseNotesTsvLine({ version, summary: notes['dev.rancher.io/summary'] }, notes['dev.rancher.io/agent-boot'] || '') : own;

  if (!line) {
    throw new Error(`no summary for ${ version }: neither its chart nor this tree has one`);
  }
  fs.writeFileSync(path.join(root, 'scripts', 'release-notes.generated.tsv'), `${ line }\n`);
  // The two trees as they are now, without their history: release-site.sh adds the version and keeps the newest 20 on
  // both. --fresh starts them empty, which is how a catalog laid out some other way is replaced.
  for (const [from, to] of [[site, 'site'], [pluginSite, 'plugin']]) {
    if (fs.existsSync(from) && !args.fresh) {
      fs.cpSync(from, path.join(work, to), { recursive: true, filter: (src) => !/(^|\/)\.git(\/|$)/.test(path.relative(from, src)) });
    }
  }
  const helm = await helmIn(work);
  // The site's commit is the shipper's, as every commit of a release is: the checkout's own identity unless set.
  const gitConfig = (key) => {
    try {
      return execFileSync('git', ['-c', 'safe.directory=*', '-C', ROOT, 'config', key], { encoding: 'utf8' }).trim();
    } catch {
      return '';
    }
  };

  execFileSync('bash', [path.join(root, 'scripts', 'release-site.sh'), work, root, version], {
    cwd:   work,
    stdio: 'inherit',
    env:   {
      ...process.env, PKG: 'dev-extension', REPO_URL: url, KEEP: String(RELEASE_PROMOTE_KEEP), GUARD_TREE: ROOT, GIT_NAME: process.env.GIT_NAME || gitConfig('user.name') || 'promotion', GIT_EMAIL: process.env.GIT_EMAIL || gitConfig('user.email') || 'promotion@example.invalid',
      HELM: helm,
      DEFAULT_SKILLS_REPO: skills,
      ALLOW_IMAGE: github ? releaseRunnerImageRepo(github) : '',
      CHART_README: readme,
      PLUGIN_URL: pluginUrl,
      LEGACY_PLUGIN_URL: legacyPluginUrl,
      // The migrations the release needs first, from its own chart, as its summary is: this checkout may be another
      // version's. Without its chart (--dist), release-site.sh reads this tree's package.json if it is that version's.
      ...(chart ? { NEEDS_MIGRATION: String(notes['dev.rancher.io/needs-migration'] || '') } : {}),
    },
  });
  const listed = (yaml.load(fs.readFileSync(path.join(work, 'site', 'index.yaml'), 'utf8'))?.entries?.['dev-extension'] || []).map((e) => e.version);

  // release-site.sh names its branches `charts` and `plugin`; each commit goes on the branch it was promoted for. A tree
  // that was a checkout gives its published commit's objects to the new one, so that publishing the new commit sends
  // only what is new (one version's bundle, not twenty).
  for (const [dir, from, name, want] of [[site, 'site', 'charts', branch], [pluginSite, 'plugin', 'plugin', pluginBranch]]) {
    const laid = path.join(work, from);

    if (name !== want) {
      execFileSync('git', ['-C', laid, 'branch', '-m', name, want]);
    }
    if (fs.existsSync(path.join(dir, '.git'))) {
      execFileSync('git', ['-c', 'safe.directory=*', '-C', laid, 'fetch', '-q', '--no-tags', '--update-shallow', dir, '+HEAD:refs/published'], { stdio: ['ignore', 'ignore', 'pipe'] });
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(laid, dir, { recursive: true });
    const sha = execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

    console.log(`${ dir }: branch ${ want }, one commit ${ sha }${ from === 'site' ? `, ${ listed.length } version(s): ${ listed.join(' ') }` : '' }`);
  }
  console.log(`catalog: ${ url }/index.yaml`);
  console.log(`plugin: ${ pluginUrl }/extensions/dev-extension/${ version }`);
  said('promoted', '');
} catch (e) {
  said('failed', String(e?.message || e).slice(0, 400));
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
