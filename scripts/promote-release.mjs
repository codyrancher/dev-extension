// Promote a release the owner's cluster verified to the public chart site (onboarding P5, U15, U16, U34; the rules
// are pkg/dev-extension/release-promote.mjs's). Run from the owner's checkout once /live says the release is verified,
// as the Ship checklist's last step:
//
//   node scripts/promote-release.mjs --version <v> --site <dir> --url <https://public-site>
//        [--from <in-cluster repository>] [--live <dev-api>] [--dist <dist-pkg/dev-extension-<v>>] [--staging]
//
//   --site   the public site's files as they are now (a checkout of its branch, or a copy): the version is laid out
//            there with scripts/release-site.sh (the publish guard over this tree, the plugin and the chart archive;
//            the newest 20 kept) and committed as one commit, ready for the caller to push or upload
//   --from   where the verified release's plugin is read from: the in-cluster repository the runner published to
//            (default http://dev-extension-repo.dev-system.svc); --dist a built plugin instead
//   --live   dev-api, whose /live says what is verified (default $CLAUDE_HARNESS_API)
//   --staging  a staging site, never the public one: skips the verified check, for builds that never ran here
//   --skills-repo owner/name   the skills repository a new installation's agents follow, written into the chart
//            (DEFAULT_SKILLS_REPO does the same); required, or --no-skills-repo to publish a chart without one
//
// It writes nothing but --site and a promotion.json beside it, and never touches `charts`, dev-release or the cluster.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { releasePromoteRefusal, releasePromoteSkillsRefusal, RELEASE_PROMOTE_KEEP } from '../pkg/dev-extension/release-promote.mjs';
import { releaseNotesTsvLine } from '../pkg/dev-extension/release-notes.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const yaml = createRequire(path.join(ROOT, 'package.json'))('js-yaml');
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : acc), []));
const version = String(args.version || '');
const site = path.resolve(String(args.site || ''));
const url = String(args.url || '').replace(/\/+$/, '');
const from = String(args.from || 'http://dev-extension-repo.dev-system.svc').replace(/\/+$/, '');
const live = String(args.live || process.env.CLAUDE_HARNESS_API || 'http://dev-api.dev-system.svc.cluster.local:8080');
const said = (state, why) => {
  fs.writeFileSync(path.join(path.dirname(site), 'promotion.json'), JSON.stringify({ version, state, why, at: new Date().toISOString() }, null, 1));
  console[state === 'promoted' ? 'log' : 'error'](`promotion of ${ version }: ${ state }${ why ? `: ${ why }` : '' }`);
};

if (!args.site || !/^https:\/\//.test(url)) {
  console.error('usage: promote-release.mjs --version <v> --site <dir> --url <https://site> [--from <repo>] [--dist <dir>] [--live <dev-api>] [--staging]');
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
  // A root release-site.sh reads: this tree's scripts, the verified plugin, and that release's own summary line.
  const root = path.join(work, 'root');
  const dist = path.join(root, 'dist-pkg', `dev-extension-${ version }`);

  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const f of ['chart-template', 'release-site.sh', 'publish-guard.mjs', 'publish-guard-allowlist.json']) {
    fs.cpSync(path.join(ROOT, 'scripts', f), path.join(root, 'scripts', f), { recursive: true });
  }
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
  // The site as it is now, without its history: release-site.sh adds the version and keeps the newest 20.
  if (fs.existsSync(site)) {
    fs.cpSync(site, path.join(work, 'site'), { recursive: true, filter: (src) => !/(^|\/)\.git(\/|$)/.test(path.relative(site, src)) });
  }
  execFileSync('bash', [path.join(root, 'scripts', 'release-site.sh'), work, root, version], {
    cwd:   work,
    stdio: 'inherit',
    env:   {
      ...process.env, PKG: 'dev-extension', REPO_URL: url, KEEP: String(RELEASE_PROMOTE_KEEP), GUARD_TREE: ROOT, GIT_NAME: process.env.GIT_NAME || 'promotion', GIT_EMAIL: process.env.GIT_EMAIL || 'promotion@example.invalid',
      HELM: process.env.HELM || 'helm',
      DEFAULT_SKILLS_REPO: skills,
    },
  });
  fs.rmSync(site, { recursive: true, force: true });
  fs.cpSync(path.join(work, 'site'), site, { recursive: true });
  said('promoted', '');
} catch (e) {
  said('failed', String(e?.message || e).slice(0, 400));
  process.exitCode = 1;
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
