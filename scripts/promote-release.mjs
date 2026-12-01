// Promote a release the owner's cluster verified to the public chart site (onboarding P5, U15, U16, U34; the rules
// are pkg/dev-extension/release-promote.mjs's). Run from the owner's checkout once /live says the release is verified,
// as the Ship checklist's last step (pkg/dev-extension/CLAUDE.md, "Ship"):
//
//   node scripts/promote-release.mjs --version <v> --site <dir> --github <owner/name> --skills-repo <owner/name>
//        [--branch charts] [--fresh] [--from <in-cluster repository>] [--live <dev-api>] [--dist <dist-pkg/dev-extension-<v>>]
//        [--staging]
//   node scripts/promote-release.mjs --version <v> --site <dir> --url <https://public-site> --skills-repo <owner/name> [...]
//
//   --github owner/name   the public repository Rancher installs from as a Git repository (B1, B2, 2026-12-01): the site
//            is its `charts` branch (--branch), and every URL in the chart (the plugin's endpoint and compressedEndpoint,
//            the icon) is that branch's raw file on raw.githubusercontent.com, which Rancher fetches anonymously over
//            https. The chart's README (Rancher's DETAIL section) names the repository and the branch to add.
//   --url    any other https site instead, added to Rancher as a Helm index URL
//   --site   the public site's files as they are now (a checkout of its branch, or a copy): the version is laid out
//            there with scripts/release-site.sh (the publish guard over this tree, the plugin and the chart archive,
//            then over the whole site; the newest 20 kept) and committed as one commit, ready for the caller to publish
//   --fresh  lay the site out from nothing instead of over what --site holds: for the first promotion to a branch that
//            held a copy of the private `charts`, whose versions name this cluster's address and fail the site guard
//   --from   where the verified release's plugin is read from: the in-cluster repository the runner published to
//            (default http://dev-extension-repo.dev-system.svc); --dist a built plugin instead
//   --live   dev-api, whose /live says what is verified (default $CLAUDE_HARNESS_API)
//   --staging  a staging site, never the public one: skips the verified check, for builds that never ran here
//   --skills-repo owner/name   the skills repository a new installation's agents follow, written into the chart
//            (DEFAULT_SKILLS_REPO does the same); required, or --no-skills-repo to publish a chart without one
//
// helm is $HELM, else `helm` on the PATH, else helm v3.16.3 (the release Job's alpine/helm) downloaded for this run and
// checked against its published sha256. It writes nothing but --site and a promotion.json beside it, and never touches
// `charts` of this repository, dev-release or the cluster. --site ends as a repository of one commit on the branch.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  releasePromoteRefusal, releasePromoteSkillsRefusal, releasePromoteGithubBase, releasePromoteReadme, RELEASE_PROMOTE_KEEP, RELEASE_PROMOTE_BRANCH,
} from '../pkg/dev-extension/release-promote.mjs';
import { releaseNotesTsvLine } from '../pkg/dev-extension/release-notes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const yaml = createRequire(path.join(ROOT, 'package.json'))('js-yaml');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : acc), []));
const version = String(args.version || '');
const site = path.resolve(String(args.site || ''));
const github = String(args.github === true ? '' : (args.github || ''));
const branch = String(args.branch === true ? '' : (args.branch || RELEASE_PROMOTE_BRANCH));
const url = String((github ? releasePromoteGithubBase(github, branch) : args.url) || '').replace(/\/+$/, '');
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

if (!args.site || !/^https:\/\//.test(url) || (args.github && args.url)) {
  console.error('usage: promote-release.mjs --version <v> --site <dir> (--github <owner/name> [--branch charts] | --url <https://site>) --skills-repo <owner/name> [--fresh] [--from <repo>] [--dist <dir>] [--live <dev-api>] [--staging]');
  process.exit(2);
}
const skills = String(args['skills-repo'] === true ? '' : (args['skills-repo'] || process.env.DEFAULT_SKILLS_REPO || '')).trim();
const release = args.staging ? null : await fetch(`${ live }/live`).then((r) => r.json()).then((l) => l.release).catch(() => null);
const refusal = releasePromoteRefusal({ release, version, staging: !!args.staging }) || releasePromoteSkillsRefusal({ skills, without: !!args['no-skills-repo'] });

if (refusal) {
  said('refused', refusal);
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
  // The site as it is now, without its history: release-site.sh adds the version and keeps the newest 20. --fresh
  // starts it empty, which is how the copy of the private site the public branch once held is replaced.
  if (fs.existsSync(site) && !args.fresh) {
    fs.cpSync(site, path.join(work, 'site'), { recursive: true, filter: (src) => !/(^|\/)\.git(\/|$)/.test(path.relative(site, src)) });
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
      CHART_README: readme,
    },
  });
  // release-site.sh names its branch `charts`; the site's commit goes on the branch it was promoted for.
  if (branch !== 'charts') {
    execFileSync('git', ['-C', path.join(work, 'site'), 'branch', '-m', 'charts', branch]);
  }
  fs.rmSync(site, { recursive: true, force: true });
  fs.cpSync(path.join(work, 'site'), site, { recursive: true });
  const listed = (yaml.load(fs.readFileSync(path.join(site, 'index.yaml'), 'utf8'))?.entries?.['dev-extension'] || []).map((e) => e.version);
  const sha = execFileSync('git', ['-C', site, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  console.log(`${ site }: branch ${ branch }, one commit ${ sha }, ${ listed.length } version(s): ${ listed.join(' ') }`);
  console.log(`plugin: ${ url }/extensions/dev-extension/${ version }`);
  said('promoted', '');
} catch (e) {
  said('failed', String(e?.message || e).slice(0, 400));
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
