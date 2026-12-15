// The public chart on GitHub (fresh install test, 2026-12-01: B1, B2, L1). A Rancher outside the owner's cluster adds
// the public repository's `charts` branch, as a Helm index URL (its raw address) or as a Git repository, and every URL
// its chart names must be one Rancher can fetch anonymously over https: until then that branch was a copy of the
// private one, whose plugin endpoints and icon are the owner's in-cluster address, so the extension never loaded
// anywhere else. Since 2026-12-03 the public site is two branches: `charts` holds the catalog alone (index.yaml, the
// icon, the chart archives), so that Rancher v2.16's go-git clone, which has two minutes for the whole of it, stays
// small; the bundles are on `plugin`, which Rancher fetches file by file; and the repository carries no tags, which
// go-git would fetch with their history (2.8 GB with 367 of them). Since lap 5's R1 (2026-12-05) GitHub Pages serves
// `plugin`, with an empty .nojekyll, because raw.githubusercontent.com serves a script as text/plain behind nosniff.
//
// Checked here, in node:
//   - the public URL rules of scripts/publish-guard.mjs, one by one, and the site's own addresses excused only as whole
//     URLs in the chart;
//   - the catalog and plugin rules of the site pass: no bundle and nothing else in the catalog, its budget, each
//     chart's endpoints on the plugin site, and the plugin tree holding exactly the listed versions' bundles and an
//     empty .nojekyll, which a Pages base must have;
//   - release-promote.mjs's GitHub and Pages bases, the tag refusal and the chart README it renders;
//   - scripts/release-site.sh run whole for a public site with a stand-in helm: the endpoints, icon, README and default
//     skills repository in the chart, the bundles in a tree of their own, a clean site guard, a stray bundle dropped,
//     an https site without a plugin site refused, and a site still holding a version laid out for the in-cluster
//     repository refused with nothing committed; the in-cluster layout gets no README;
//   - promote-release.mjs's flags and what it hands release-site.sh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  publishUrlHits, publishGuardUnsite, publishGuardSiteUrls, publishPrivateV4, publishGuard, PUBLISH_URL_RULES, PUBLISH_CATALOG_BUDGET,
} from '../../../scripts/publish-guard.mjs';
import {
  releasePromoteGithubBase, releasePromotePagesBase, releasePromoteReadme, releasePromoteTagsRefusal, RELEASE_PROMOTE_ADDRESS_STYLE, RELEASE_PROMOTE_BRANCH, RELEASE_PROMOTE_PLUGIN_BRANCH,
} from '../release-promote.mjs';
import { fakeBuild } from './livedev-p5b-site.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.join(PKG, '..', '..');
const BASE = 'https://raw.githubusercontent.com/octo-org/dev-extension/charts';
/** The plugin site as promote-release.mjs derives it for octo-org/dev-extension: GitHub Pages. */
const PLUGIN_BASE = 'https://octo-org.github.io/dev-extension';
/** The `plugin` branch's raw files, the plugin site before lap 5 and with --plugin-raw. */
const RAW_PLUGIN_BASE = 'https://raw.githubusercontent.com/octo-org/dev-extension/plugin';
const rules = (text, opts) => publishUrlHits(text, opts).map((h) => h.rule);
// A public address, put together at run time so this file never holds one whole (the tree's guard would flag it).
const PUBLIC_V4 = ['93', '184', '216', '34'].join('.');

// ── The public URL rules ────────────────────────────────────────────────────────────────────────────

test('B1: a chart line that is not https, or names a private, internal or one-instance address, is a hit', () => {
  // The private chart's own lines, as the public branch served them until now.
  assert.deepEqual(rules('  endpoint: http://10.43.200.80/extensions/dev-extension/0.3.876', { base: BASE }), ['not-https', 'private-address', 'outside-site']);
  assert.deepEqual(rules('icon: http://10.43.200.80/icon.svg', { base: BASE }), ['not-https', 'private-address', 'outside-site']);
  for (const [line, want] of [
    ['see http://charts.example.org/x', ['not-https']],
    ['ftp://charts.example.org/x', ['not-https']],
    ['https://172.20.1.9/x', ['private-address']],
    ['https://192.168.1.20:8443/x', ['private-address']],
    ['https://127.0.0.1/x', ['private-address']],
    ['https://169.254.169.254/latest', ['private-address']],
    ['https://100.100.1.1/x', ['private-address']],
    ['https://[::1]/x', ['private-address']],
    ['https://[fd00::1]/x', ['private-address']],
    ['https://localhost:8080/x', ['private-address']],
    ['https://dev-extension-repo.dev-system.svc/x', ['internal-host']],
    ['https://dev-api.dev-system.svc.cluster.local:8080/x', ['internal-host']],
    ['https://registry.cluster.local/x', ['internal-host']],
    ['https://printer.local/x', ['internal-host']],
    ['https://build.corp.internal/x', ['internal-host']],
    ['https://203-0-113-7.sslip.io/x', ['instance-address']],
    ['https://10.1.2.3.nip.io/x', ['instance-address']],
    // An address written without a scheme is held to the same rules.
    ['endpointHost: 10.43.200.80', ['private-address']],
    ['proxy: dev-extension-repo.dev-system.svc.cluster.local', ['internal-host']],
    [`server: ${ PUBLIC_V4 }.sslip.io`, ['instance-address']],
  ]) {
    assert.deepEqual(rules(line), want, line);
  }
  assert.equal(Object.keys(PUBLISH_URL_RULES).length, 6);
});

test('B1: public https URLs, relative chart URLs, versions and Helm template lines pass', () => {
  for (const line of [
    `  endpoint: ${ BASE }/extensions/dev-extension/0.3.876`,
    `  compressedEndpoint: "${ BASE }/extensions/dev-extension/0.3.876.tgz"`,
    `icon: ${ BASE }/icon.svg`,
    '    - assets/dev-extension/dev-extension-0.3.876.tgz',
    "  catalog.cattle.io/rancher-version: '>= 2.10.0'",
    '  catalog.cattle.io/ui-extensions-version: ">= 3.0.0 < 5.0.0"',
    'appVersion: 0.3.876',
    '    endpoint: {{ .Values.plugin.endpoint | quote }}',
    'Git Repo URL:  https://github.com/octo-org/dev-extension',
    `a public address https://${ PUBLIC_V4 }/x is the personal-data guard's to judge`,
  ]) {
    assert.deepEqual(rules(line, { base: BASE }), [], line);
  }
  assert.ok(publishPrivateV4('10.0.0.1') && publishPrivateV4('172.31.255.255') && !publishPrivateV4(['172', '32', '0', '1'].join('.')) && !publishPrivateV4(PUBLIC_V4));
});

test('B1: with a base, a plugin endpoint or icon anywhere else is a hit, even on a public https host', () => {
  assert.deepEqual(rules('  endpoint: https://charts.example.org/extensions/dev-extension/1.0.0', { base: BASE }), ['outside-site']);
  assert.deepEqual(rules('icon: https://raw.githubusercontent.com/octo-org/dev-extension/main/icon.svg', { base: BASE }), ['outside-site'], 'another branch is outside the site');
  assert.deepEqual(rules('icon:', { base: BASE }), ['outside-site'], 'no icon at all');
  assert.deepEqual(rules('  endpoint: https://charts.example.org/x'), [], 'without a base only the address rules apply');
});

test('with a plugin base, the endpoints must be under it and the icon under the catalog\'s base', () => {
  const both = { base: BASE, pluginBase: PLUGIN_BASE };

  assert.deepEqual(rules(`  endpoint: ${ PLUGIN_BASE }/extensions/dev-extension/1.0.0`, both), []);
  assert.deepEqual(rules(`  compressedEndpoint: "${ PLUGIN_BASE }/extensions/dev-extension/1.0.0.tgz"`, both), []);
  assert.deepEqual(rules(`icon: ${ BASE }/icon.svg`, both), []);
  assert.deepEqual(rules(`  endpoint: ${ BASE }/extensions/dev-extension/1.0.0`, both), ['outside-plugin'], 'a bundle on the catalog\'s branch');
  assert.deepEqual(rules(`  compressedEndpoint: ${ BASE }/extensions/dev-extension/1.0.0.tgz`, both), ['outside-plugin']);
  assert.deepEqual(rules(`icon: ${ PLUGIN_BASE }/icon.svg`, both), ['outside-site'], 'the icon is the catalog\'s');
  assert.deepEqual(rules('  endpoint: http://10.43.200.80/extensions/dev-extension/1.0.0', both), ['not-https', 'private-address', 'outside-plugin']);
});

test('lap 5\'s R1: a plugin base on GitHub Pages passes the host rules, which still refuse everything they refused', () => {
  const pages = { base: BASE, pluginBase: PLUGIN_BASE };

  assert.deepEqual(rules(`  endpoint: ${ PLUGIN_BASE }/extensions/dev-extension/1.0.0`), [], 'a *.github.io host is a public one');
  assert.deepEqual(rules(`  endpoint: ${ PLUGIN_BASE }/extensions/dev-extension/1.0.0`, pages), []);
  assert.deepEqual(rules(`  compressedEndpoint: "${ PLUGIN_BASE }/extensions/dev-extension/1.0.0.tgz"`, pages), []);
  assert.deepEqual(rules(`  endpoint: ${ RAW_PLUGIN_BASE }/extensions/dev-extension/1.0.0`, pages), ['outside-plugin'], 'the raw branch where Pages is expected');
  assert.deepEqual(rules('  endpoint: https://other-org.github.io/dev-extension/extensions/dev-extension/1.0.0', pages), ['outside-plugin'], 'another owner\'s Pages');
  assert.deepEqual(rules('  endpoint: https://octo-org.github.io/dev-extension-priv/extensions/dev-extension/1.0.0', pages), ['outside-plugin'], 'another repository\'s Pages');
  for (const [line, want] of [
    ['http://octo-org.github.io/dev-extension/x', ['not-https']],
    ['https://octo-org.github.io.svc/x', ['internal-host']],
    ['https://octo-org.github.io.internal/x', ['internal-host']],
    ['https://octo-org.github.io.local/x', ['internal-host']],
    ['https://octo-org.github.io.nip.io/x', ['instance-address']],
    ['https://octo-org.github.io.sslip.io/x', ['instance-address']],
  ]) {
    assert.deepEqual(rules(line), want, line);
  }
  // Pages is excused as its whole base, never the host alone.
  assert.deepEqual(publishGuardSiteUrls(PLUGIN_BASE), [PLUGIN_BASE]);
  const blanked = publishGuardUnsite(`  endpoint: ${ PLUGIN_BASE }/extensions/dev-extension/1.0.0\nother: https://octo-org.github.io/elsewhere\n`, [BASE, PLUGIN_BASE]).split('\n');

  assert.match(blanked[0], /^ {2}endpoint: #+\/extensions\/dev-extension\/1\.0\.0$/);
  assert.equal(blanked[1], 'other: https://octo-org.github.io/elsewhere', 'another path on the same host is still scanned');
});

test('lap 5\'s R1: with a legacy plugin base, an endpoint may be under it or under the plugin base, and nothing else may', () => {
  const both = { base: BASE, pluginBase: PLUGIN_BASE, legacyPluginBase: RAW_PLUGIN_BASE };

  assert.deepEqual(rules(`  endpoint: ${ PLUGIN_BASE }/extensions/dev-extension/1.0.0`, both), []);
  assert.deepEqual(rules(`  endpoint: ${ RAW_PLUGIN_BASE }/extensions/dev-extension/1.0.0`, both), []);
  assert.deepEqual(rules(`  compressedEndpoint: ${ RAW_PLUGIN_BASE }/extensions/dev-extension/1.0.0.tgz`, both), []);
  assert.deepEqual(rules('  endpoint: https://bundles.example.org/dev/extensions/dev-extension/1.0.0', both), ['outside-plugin'], 'a third base');
  assert.deepEqual(rules(`  endpoint: ${ BASE }/extensions/dev-extension/1.0.0`, both), ['outside-plugin'], 'the catalog\'s branch');
  assert.deepEqual(rules(`icon: ${ RAW_PLUGIN_BASE }/icon.svg`, both), ['outside-site'], 'the legacy base is the bundles\' only');
  const guard = (...args) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'publish-guard.mjs'), ...args], { encoding: 'utf8' }).status;

  assert.equal(guard('--legacy-plugin-base', RAW_PLUGIN_BASE), 2, 'only with --site');
  assert.equal(guard('--site', '/nonexistent', '--base', BASE, '--plugin-site', '/nonexistent', '--plugin-base', PLUGIN_BASE, '--legacy-plugin-base', 'http://10.43.200.80'), 2, 'never an http one');
});

test('the site\'s own addresses are excused as whole URLs only: each raw base and the repository page, nothing else', () => {
  assert.deepEqual(publishGuardSiteUrls(BASE), [BASE, 'https://github.com/octo-org/dev-extension']);
  assert.deepEqual(publishGuardSiteUrls('https://charts.example.org/dev'), ['https://charts.example.org/dev']);
  assert.deepEqual(publishGuardSiteUrls('http://10.43.200.80'), [], 'never an http address');
  const text = [
    `  endpoint: ${ BASE }/extensions/dev-extension/0.3.876`,
    'Git Repo URL:  https://github.com/octo-org/dev-extension',
    'another: https://github.com/octo-org/dev-extension-priv',
    'owner: octo-org',
  ].join('\n');
  const out = publishGuardUnsite(text, BASE).split('\n');

  assert.match(out[0], /^ {2}endpoint: #+\/extensions\/dev-extension\/0\.3\.876$/);
  assert.match(out[1], /^Git Repo URL: {2}#+$/);
  assert.equal(out[2], 'another: https://github.com/octo-org/dev-extension-priv', 'a longer name is another repository');
  assert.equal(out[3], 'owner: octo-org', 'the owner alone is still scanned');
  assert.equal(publishGuardUnsite(text, ''), text);
  // Two sites, as release-site.sh passes them: the catalog's and the bundles'.
  const two = publishGuardUnsite(`icon: ${ BASE }/icon.svg\n  endpoint: ${ PLUGIN_BASE }/extensions/dev-extension/1.0.0\n`, [BASE, PLUGIN_BASE]).split('\n');

  assert.match(two[0], /^icon: #+\/icon\.svg$/);
  assert.match(two[1], /^ {2}endpoint: #+\/extensions\/dev-extension\/1\.0\.0$/);
  assert.match(publishGuardUnsite(`  endpoint: ${ PLUGIN_BASE }/x`, BASE), /octo-org\.github\.io\/dev-extension\/x$/, 'the plugin site only when it is given');
});

// ── The GitHub site and its README ──────────────────────────────────────────────────────────────────

test('the public site is the repository\'s `charts` branch on raw.githubusercontent.com and `plugin` on Pages, and its README leads with the Helm index URL', () => {
  assert.equal(RELEASE_PROMOTE_BRANCH, 'charts');
  assert.equal(RELEASE_PROMOTE_PLUGIN_BRANCH, 'plugin');
  assert.equal(releasePromoteGithubBase('octo-org/dev-extension'), BASE);
  assert.equal(releasePromoteGithubBase('octo-org/dev-extension', RELEASE_PROMOTE_PLUGIN_BRANCH), RAW_PLUGIN_BASE);
  assert.equal(releasePromotePagesBase('octo-org/dev-extension'), PLUGIN_BASE);
  for (const bad of ['', 'octo-org', 'https://github.com/octo-org/dev-extension', 'a/b/c', 'octo org/x']) {
    assert.equal(releasePromoteGithubBase(bad), '', bad);
  }
  assert.equal(releasePromoteGithubBase('octo-org/dev-extension', 'a b'), '');
  const template = fs.readFileSync(path.join(REPO, 'scripts', 'chart-readme.md'), 'utf8');
  const readme = releasePromoteReadme(template, { repo: 'octo-org/dev-extension' });

  assert.equal((template.match(/__REPOSITORY_STEP__/g) || []).length, 1);
  assert.doesNotMatch(readme, /__[A-Z_]+__/);
  assert.match(readme, /^# Workbench\n/);
  // The Helm index URL first, which Rancher reads over https without a clone; the Git route on the same branch after it.
  assert.match(readme, /2\. For \*\*Target\*\*, choose \*\*Helm Repository\*\* \(on v2\.10 to v2\.13, \*http\(s\) URL to an index generated by Helm\*\), fill in these fields and click \*\*Add Repository\*\* \(\*\*Create\*\* on v2\.10 to v2\.14\):/);
  // The fresh-install test's N17: each field on its own, and each address alone in its block, so Rancher's narrow DETAIL
  // never breaks a field into it; and N9: the form's button by its v2.15 and later name.
  // Lap 3b's P6: each address block never wraps and scrolls sideways (RELEASE_PROMOTE_ADDRESS_STYLE).
  const block = (address) => `<pre style="${ RELEASE_PROMOTE_ADDRESS_STYLE }"><code style="${ RELEASE_PROMOTE_ADDRESS_STYLE }">${ address }</code></pre>`;

  assert.ok(readme.includes(`\n\n**Name:** \`workbench\`\n\n**Index URL:**\n\n${ block(BASE) }\n\nOr, for **Target**, choose **Git Repository**`));
  assert.ok(readme.includes(`\n\n**Git Repo URL:**\n\n${ block('https://github.com/octo-org/dev-extension') }\n\n**Git Branch:** \`charts\`\n\n3. `));
  assert.doesNotMatch(readme, /click \*\*Create\*\*:|a minute or two|Downloading|three minutes/);
  assert.match(readme, /\*\*Active\*\*, which takes a few seconds/);
  assert.match(readme, /single-node Rancher/);
  assert.match(readme, /`agent-tls-mode` set to \*\*System Store\*\*/);
  assert.match(readme, /sets `noAuth`/);
  const other = releasePromoteReadme(template, { url: 'https://charts.example.org' });

  assert.ok(other.includes(`\n\n**Index URL:**\n\n${ block('https://charts.example.org') }\n\n3. `));
  assert.doesNotMatch(other, /Git Repo|Git Branch/, 'a site that is not GitHub has no Git route');
  assert.doesNotMatch(template, /http:\/\/|\bDev\b/, 'https only, and the product is Workbench');
});

test('lap 5\'s R1: the plugin site is the repository\'s GitHub Pages site, its owner lowercased as Pages names the host', () => {
  assert.equal(releasePromotePagesBase('Octo-Org/dev-extension'), PLUGIN_BASE);
  assert.equal(releasePromotePagesBase('OCTO-ORG/dev-extension'), PLUGIN_BASE);
  assert.equal(releasePromotePagesBase('octo-org/Dev-Extension'), 'https://octo-org.github.io/Dev-Extension', 'the path is the name as it is');
  assert.equal(releasePromotePagesBase('Octo-Org/octo-org.github.io'), 'https://octo-org.github.io', 'a user site is served at the host\'s root');
  for (const bad of ['', 'octo-org', 'https://github.com/octo-org/dev-extension', 'a/b/c', 'octo org/x', 'octo.org/x']) {
    assert.equal(releasePromotePagesBase(bad), '', bad);
  }
});

test('a promotion to GitHub is refused while the repository advertises any tag, or when its tags cannot be read', () => {
  assert.equal(releasePromoteTagsRefusal({ repo: 'octo-org/dev-extension', tags: [] }), '');
  assert.match(releasePromoteTagsRefusal({ repo: 'octo-org/dev-extension', tags: null }), /Could not list the tags of octo-org\/dev-extension/);
  const many = releasePromoteTagsRefusal({ repo: 'octo-org/dev-extension', tags: ['dev-extension-0.3.337', 'dev-extension-0.3.338', 'dev-extension-0.3.339'] });

  assert.match(many, /^octo-org\/dev-extension advertises 3 tag\(s\) \(dev-extension-0\.3\.337, dev-extension-0\.3\.338, \.\.\.\), .*delete them first/);
  assert.match(releasePromoteTagsRefusal({ repo: 'o/r', tags: ['v1'] }), /advertises 1 tag\(s\) \(v1\)/);
  const script = fs.readFileSync(path.join(REPO, 'scripts', 'promote-release.mjs'), 'utf8');

  // Read as Rancher reads it, anonymously and without a prompt, before anything is laid out.
  assert.match(script, /spawnSync\('git', \['ls-remote', '--tags', '--refs', `https:\/\/github\.com\/\$\{ repo \}\.git`\], \{ encoding: 'utf8', env: \{ \.\.\.process\.env, GIT_TERMINAL_PROMPT: '0' \} \}\)/);
  assert.match(script, /\(github \? releasePromoteTagsRefusal\(\{ repo: github, tags: publicTags\(github\) \}\) : ''\)/);
  assert.ok(script.indexOf('releasePromoteTagsRefusal({') < script.indexOf('release-site.sh\')'));
});

// ── release-site.sh, whole, for a public site ───────────────────────────────────────────────────────

/** helm's two commands as release-site.sh runs them, with the chart's icon in the index as helm writes it. */
const STAND_IN_HELM = [
  '#!/bin/bash',
  'set -eu',
  'case "$1" in',
  '  package)',
  '    chart=$2; dest=$4',
  '    name=$(sed -n "s/^name: //p" "$chart/Chart.yaml"); version=$(sed -n "s/^version: //p" "$chart/Chart.yaml")',
  '    mkdir -p "$dest"; tar -czf "$dest/$name-$version.tgz" -C "$(dirname "$chart")" "$(basename "$chart")" ;;',
  '  repo)',
  '    dir=$3; url=$5',
  '    {',
  '      echo "apiVersion: v1"; echo "entries:"; echo "  dev-extension:"',
  '      for f in $(ls "$dir" | grep "\\.tgz$" | sort -rV); do',
  '        v=${f#dev-extension-}; v=${v%.tgz}',
  '        icon=$(tar -xzOf "$dir/$f" dev-extension/Chart.yaml | sed -n "s/^icon: //p")',
  '        echo "  - icon: $icon"; echo "    name: dev-extension"; echo "    urls:"; echo "    - $url/$f"; echo "    version: $v"',
  '      done',
  '    } > "$dir/index.yaml" ;;',
  'esac',
  '',
].join('\n');

function siteRigFor(top) {
  const root = path.join(top, 'root');
  const scripts = path.join(root, 'scripts');

  fs.mkdirSync(scripts, { recursive: true });
  for (const f of ['chart-template', 'release-site.sh', 'publish-guard.mjs']) {
    fs.cpSync(path.join(REPO, 'scripts', f), path.join(scripts, f), { recursive: true });
  }
  // The built-output allowlist excuses hits of the real bundle; this one is a stand-in with none, so none is excused.
  fs.writeFileSync(path.join(scripts, 'publish-guard-allowlist.json'), '[]\n');
  fs.symlinkSync(path.join(REPO, 'pkg'), path.join(root, 'pkg'));
  fs.writeFileSync(path.join(scripts, 'release-notes.generated.tsv'), '9.9.8\taaaa\tAn older release.\n9.9.9\tbbbb\tA newer release.\n');
  fs.writeFileSync(path.join(top, 'helm'), STAND_IN_HELM, { mode: 0o755 });
  fs.writeFileSync(path.join(top, 'README.md'), releasePromoteReadme(fs.readFileSync(path.join(REPO, 'scripts', 'chart-readme.md'), 'utf8'), { repo: 'octo-org/dev-extension' }));
  for (const v of ['9.9.8', '9.9.9']) {
    fakeBuild(path.join(root, 'dist-pkg', `dev-extension-${ v }`), v);
  }
  const run = (version, repoUrl, { pluginUrl = PLUGIN_BASE, keep = '20', legacy = '' } = {}) => spawnSync('bash', [path.join(scripts, 'release-site.sh'), path.join(top, 'work'), root, version], {
    cwd:      path.join(top, 'work'),
    encoding: 'utf8',
    env:      {
      ...process.env,
      PKG:                 'dev-extension',
      REPO_URL:            repoUrl,
      PLUGIN_URL:          pluginUrl,
      LEGACY_PLUGIN_URL:   legacy,
      KEEP:                keep,
      HELM:                path.join(top, 'helm'),
      GUARD_TREE:          REPO,
      GIT_NAME:            'Rig',
      GIT_EMAIL:           'rig@example.invalid',
      GIT_CONFIG_GLOBAL:   '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      DEFAULT_SKILLS_REPO: 'octo-org/ai-skills',
      CHART_README:        path.join(top, 'README.md'),
      // The stand-in versions name no migrations; the real tree's package.json is another version's (release-site.sh).
      NEEDS_MIGRATION:     '',
    },
  });

  fs.mkdirSync(path.join(top, 'work'), { recursive: true });

  return { run, site: path.join(top, 'work', 'site'), plugin: path.join(top, 'work', 'plugin') };
}

const chartFile = (site, version, file) => execFileSync('tar', ['-xzOf', path.join(site, 'assets', 'dev-extension', `dev-extension-${ version }.tgz`), `dev-extension/${ file }`], { encoding: 'utf8' });
const NO_GIT_CONFIG = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const gitIn = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: NO_GIT_CONFIG }).trim();
/** A tree's files as served, without a checkout's own .git. */
const served = (dir) => (fs.existsSync(dir) ? execFileSync('find', ['.', '-type', 'f', '-not', '-path', './.git/*'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean).map((f) => f.slice(2)).sort() : []);
/** Each tree as release-site.sh finds it in a checkout copied without its history, as promote-release.mjs hands it. */
const unGit = (...dirs) => dirs.forEach((d) => fs.rmSync(path.join(d, '.git'), { recursive: true, force: true }));
const guardBoth = (site, plugin, more = {}) => publishGuard({
  site, base: BASE, pluginSite: plugin, pluginBase: PLUGIN_BASE, allowSite: [BASE, PLUGIN_BASE], allowValue: 'octo-org/ai-skills', ...more,
});

test('release-site.sh lays a public site out as two trees: the catalog alone on `charts`, the bundles on `plugin`, and the site guard passes', { timeout: 120_000 }, async() => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    const out = run('9.9.9', BASE);

    assert.equal(out.status, 0, out.stderr);
    const values = chartFile(site, '9.9.9', 'values.yaml');
    const esc = (u) => u.replace(/[./]/g, '\\$&');

    assert.match(values, new RegExp(`\\n {2}endpoint: ${ esc(PLUGIN_BASE) }/extensions/dev-extension/9\\.9\\.9\\n`));
    assert.match(values, new RegExp(`\\n {2}compressedEndpoint: ${ esc(PLUGIN_BASE) }/extensions/dev-extension/9\\.9\\.9\\.tgz\\n`));
    assert.match(values, /\n {4}dev\.rancher\.io\/default-skills-repo: "octo-org\/ai-skills"\n/);
    assert.match(values, /\n {2}noCache: false\n/, 'Rancher keeps its own copy: raw.githubusercontent.com serves scripts as text/plain');
    assert.match(chartFile(site, '9.9.9', 'Chart.yaml'), new RegExp(`\\nicon: ${ esc(BASE) }/icon\\.svg\\n`));
    assert.match(chartFile(site, '9.9.9', 'README.md'), /Index URL:\*\*\n\n<pre style="[^"]+"><code style="[^"]+">https:\/\/raw\.githubusercontent\.com\/octo-org\/dev-extension\/charts<\/code><\/pre>\n/);
    assert.match(fs.readFileSync(path.join(site, 'index.yaml'), 'utf8'), new RegExp(`icon: ${ esc(BASE) }/icon\\.svg\\n[\\s\\S]*- assets/dev-extension/dev-extension-9\\.9\\.9\\.tgz`));
    // The catalog is what Rancher reads or clones: its index, its icon and the chart archives, nothing else.
    assert.deepEqual(served(site), ['assets/dev-extension/dev-extension-9.9.9.tgz', 'icon.svg', 'index.yaml']);
    assert.deepEqual(served(plugin), [
      '.nojekyll',
      'extensions/dev-extension/9.9.9.tgz',
      'extensions/dev-extension/9.9.9/files.txt',
      ...fs.readFileSync(path.join(plugin, 'extensions/dev-extension/9.9.9/files.txt'), 'utf8').split('\n').filter(Boolean).map((f) => `extensions/dev-extension/9.9.9/${ f }`),
    ].sort());
    assert.ok(!served(plugin).some((f) => /report\.html$/.test(f)));
    assert.equal(fs.statSync(path.join(plugin, '.nojekyll')).size, 0, 'Pages serves the files as they are, without Jekyll');
    for (const [dir, branch] of [[site, 'charts'], [plugin, 'plugin']]) {
      assert.equal(gitIn(dir, 'rev-list', '--count', 'HEAD'), '1', `${ branch }: one commit, for the shipper to publish`);
      assert.equal(gitIn(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), branch);
    }
    assert.deepEqual((await guardBoth(site, plugin)).lines, []);
    // The personal-data and credential rules run over the same files: a key planted in the index is a hit, unprinted.
    const key = `AKIA${ 'Q7X2Z4WYTRU8PLMN' }`;

    fs.appendFileSync(path.join(site, 'index.yaml'), `# ${ key }\n`);
    const planted = await guardBoth(site, plugin);

    assert.ok(planted.lines.some((l) => /^site: index\.yaml:\d+: credential shape: AWS access key$/.test(l)), planted.lines.join('\n'));
    assert.ok(planted.lines.every((l) => !l.includes(key)));
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('the site guard refuses a bundle or a stray file in the catalog, a catalog over its budget, an endpoint not on the plugin site, and a plugin tree out of step with the index', { timeout: 120_000 }, async() => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    const out = run('9.9.9', BASE);

    assert.equal(out.status, 0, out.stderr);
    const lines = async(more) => (await guardBoth(site, plugin, more)).lines;
    const ext = (dir, ...p) => path.join(dir, 'extensions', 'dev-extension', ...p);

    // The catalog.
    fs.cpSync(path.join(plugin, 'extensions'), path.join(site, 'extensions'), { recursive: true });
    fs.writeFileSync(path.join(site, 'notes.txt'), 'x\n');
    assert.deepEqual(await lines(), [
      'site: notes.txt: a file the catalog does not serve',
      'site: extensions/dev-extension/9.9.9: a plugin bundle in the catalog, which Rancher clones',
    ]);
    fs.rmSync(path.join(site, 'extensions'), { recursive: true });
    fs.rmSync(path.join(site, 'notes.txt'));
    assert.ok(PUBLISH_CATALOG_BUDGET === 2 * 1024 * 1024);
    assert.match((await lines({ budget: 100 })).join('\n'), /^site: \d+ bytes, over the catalog's budget of 100$/);
    // A checkout's own .git is not served, and weighs nothing.
    fs.mkdirSync(path.join(site, '.git', 'objects'), { recursive: true });
    fs.writeFileSync(path.join(site, '.git', 'objects', 'big'), Buffer.alloc(PUBLISH_CATALOG_BUDGET + 1));
    assert.deepEqual(await lines(), []);
    // A chart whose endpoints name another version's bundle.
    const chart = path.join(top, 'chart');

    fs.mkdirSync(chart);
    execFileSync('tar', ['-xzf', path.join(site, 'assets/dev-extension/dev-extension-9.9.9.tgz'), '-C', chart]);
    const values = path.join(chart, 'dev-extension', 'values.yaml');

    fs.writeFileSync(values, fs.readFileSync(values, 'utf8').replace(/9\.9\.9/g, '9.9.8'));
    execFileSync('tar', ['-czf', path.join(site, 'assets/dev-extension/dev-extension-9.9.9.tgz'), '-C', chart, 'dev-extension']);
    assert.deepEqual(await lines(), ['site: assets/dev-extension/dev-extension-9.9.9.tgz: its plugin endpoints are not dev-extension 9.9.9\'s on the plugin site']);
    fs.writeFileSync(values, fs.readFileSync(values, 'utf8').replace(/9\.9\.8/g, '9.9.9'));
    execFileSync('tar', ['-czf', path.join(site, 'assets/dev-extension/dev-extension-9.9.9.tgz'), '-C', chart, 'dev-extension']);
    assert.deepEqual(await lines(), []);
    // The plugin tree: a stray file, a bundle no chart names, a files.txt that is wrong, a listed bundle missing.
    fs.writeFileSync(path.join(plugin, 'index.yaml'), 'apiVersion: v1\n');
    fs.mkdirSync(ext(plugin, '9.9.7', 'plugin'), { recursive: true });
    fs.writeFileSync(ext(plugin, '9.9.7', 'plugin', 'a.js'), 'x\n');
    fs.writeFileSync(ext(plugin, '9.9.7', 'files.txt'), 'plugin/a.js\n');
    fs.writeFileSync(ext(plugin, '9.9.7.tgz'), 'x');
    fs.appendFileSync(ext(plugin, '9.9.9', 'files.txt'), 'plugin/missing.js\n');
    assert.deepEqual(await lines(), [
      'plugin: index.yaml: a file outside the plugin bundles',
      'plugin: extensions/dev-extension/9.9.9/files.txt: does not list the plugin\'s files',
      'plugin: extensions/dev-extension/9.9.7: no chart in the catalog names it',
    ]);
    fs.rmSync(ext(plugin, '9.9.9.tgz'));
    assert.ok((await lines()).includes('plugin: extensions/dev-extension/9.9.9: the catalog lists it, and its bundle is incomplete'));
    fs.rmSync(ext(plugin, '9.9.9'), { recursive: true });
    assert.ok((await lines()).includes('plugin: extensions/dev-extension/9.9.9: the catalog lists it, and its bundle is not here'));
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('lap 5\'s R1: the plugin tree holds one file beside the bundles, an empty .nojekyll that a Pages base must have, and a raw plugin base is refused where Pages is expected', { timeout: 180_000 }, async() => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    const first = run('9.9.9', BASE);

    assert.equal(first.status, 0, first.stderr);
    const lines = async(more) => (await guardBoth(site, plugin, more)).lines;
    const nojekyll = path.join(plugin, '.nojekyll');

    assert.deepEqual(await lines(), []);
    fs.writeFileSync(nojekyll, 'x\n');
    assert.deepEqual(await lines(), ['plugin: .nojekyll: not empty']);
    fs.rmSync(nojekyll);
    assert.deepEqual(await lines(), ['plugin: .nojekyll: missing, so GitHub Pages would run Jekyll over the bundles']);
    fs.writeFileSync(nojekyll, '');
    // Anything else beside the bundles, a .nojekyll anywhere but the root included, is still refused.
    for (const extra of ['_config.yml', '.nojekyll.bak', 'index.html', 'extensions/.nojekyll', 'extensions/dev-extension/9.9.9/.nojekyll']) {
      fs.writeFileSync(path.join(plugin, extra), '');
      assert.deepEqual(await lines(), [`plugin: ${ extra }: a file outside the plugin bundles`], extra);
      fs.rmSync(path.join(plugin, extra));
    }
    // The version laid out for the raw `plugin` branch, as before lap 5 (--plugin-raw): refused against the Pages base.
    unGit(site, plugin);
    const raw = run('9.9.9', BASE, { pluginUrl: RAW_PLUGIN_BASE });

    assert.equal(raw.status, 0, raw.stderr);
    assert.match(chartFile(site, '9.9.9', 'values.yaml'), /\n {2}endpoint: https:\/\/raw\.githubusercontent\.com\/octo-org\/dev-extension\/plugin\/extensions\/dev-extension\/9\.9\.9\n/);
    const refused = await lines();

    assert.ok(refused.includes('site: assets/dev-extension/dev-extension-9.9.9.tgz: its plugin endpoints are not dev-extension 9.9.9\'s on the plugin site'), refused.join('\n'));
    assert.equal(refused.filter((l) => /^site: assets\/dev-extension\/dev-extension-9\.9\.9\.tgz:dev-extension\/values\.yaml:\d+: a plugin endpoint outside the plugin site$/.test(l)).length, 2, refused.join('\n'));
    // Against its own base it passes, where a .nojekyll is allowed and not required.
    const own = { pluginBase: RAW_PLUGIN_BASE, allowSite: [BASE, RAW_PLUGIN_BASE] };

    assert.deepEqual(await lines(own), []);
    fs.rmSync(nojekyll);
    assert.deepEqual(await lines(own), []);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

/** A chart archive on the site rewritten in place: `edit` takes its values.yaml and gives the new one. */
function rewriteValues(site, version, edit) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-chart-'));
  const archive = path.join(site, 'assets', 'dev-extension', `dev-extension-${ version }.tgz`);

  try {
    execFileSync('tar', ['-xzf', archive, '-C', scratch]);
    const values = path.join(scratch, 'dev-extension', 'values.yaml');

    fs.writeFileSync(values, edit(fs.readFileSync(values, 'utf8')));
    execFileSync('tar', ['-czf', archive, '-C', scratch, 'dev-extension']);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

test('lap 5\'s R1, the move to Pages: a chart promoted before it, on the raw `plugin` branch with its bundle there, stays listed beside a new Pages chart and ages out; anything else is refused', { timeout: 300_000 }, async() => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    const esc = (u) => u.replace(/[./]/g, '\\$&');
    const legacy = { legacyPluginBase: RAW_PLUGIN_BASE, allowSite: [BASE, PLUGIN_BASE, RAW_PLUGIN_BASE] };
    const lines = async(more = legacy) => (await guardBoth(site, plugin, more)).lines;
    const ext = (...p) => path.join(plugin, 'extensions', 'dev-extension', ...p);

    // 9.9.8 as it was promoted before Pages: its endpoints on the raw `plugin` branch.
    const old = run('9.9.8', BASE, { pluginUrl: RAW_PLUGIN_BASE });

    assert.equal(old.status, 0, old.stderr);
    unGit(site, plugin);
    // Without the legacy base, release-site.sh's own site guard refuses the old chart and commits nothing.
    const without = run('9.9.9', BASE);

    assert.notEqual(without.status, 0);
    assert.match(without.stderr, /site: assets\/dev-extension\/dev-extension-9\.9\.8\.tgz: its plugin endpoints are not dev-extension 9\.9\.8's on the plugin site/);
    assert.ok(!fs.existsSync(path.join(site, '.git')));
    // With it, 9.9.9 is laid out on Pages and 9.9.8 stays listed, its bundle kept: no --fresh.
    const next = run('9.9.9', BASE, { legacy: RAW_PLUGIN_BASE });

    assert.equal(next.status, 0, next.stderr);
    assert.match(chartFile(site, '9.9.8', 'values.yaml'), new RegExp(`\\n {2}endpoint: ${ esc(RAW_PLUGIN_BASE) }/extensions/dev-extension/9\\.9\\.8\\n`));
    assert.match(chartFile(site, '9.9.9', 'values.yaml'), new RegExp(`\\n {2}endpoint: ${ esc(PLUGIN_BASE) }/extensions/dev-extension/9\\.9\\.9\\n {2}compressedEndpoint: ${ esc(PLUGIN_BASE) }/extensions/dev-extension/9\\.9\\.9\\.tgz\\n`));
    assert.deepEqual(served(site), ['assets/dev-extension/dev-extension-9.9.8.tgz', 'assets/dev-extension/dev-extension-9.9.9.tgz', 'icon.svg', 'index.yaml']);
    assert.ok(fs.existsSync(ext('9.9.8', 'files.txt')) && fs.existsSync(ext('9.9.8.tgz')));
    assert.deepEqual(await lines(), []);
    // The same tree against the Pages base alone refuses the old chart, as before.
    assert.ok((await lines({})).includes('site: assets/dev-extension/dev-extension-9.9.8.tgz: its plugin endpoints are not dev-extension 9.9.8\'s on the plugin site'));

    // A raw chart whose bundle is not in the plugin tree.
    const saved = path.join(top, 'saved');

    fs.mkdirSync(saved);
    fs.renameSync(ext('9.9.8'), path.join(saved, '9.9.8'));
    fs.renameSync(ext('9.9.8.tgz'), path.join(saved, '9.9.8.tgz'));
    assert.deepEqual(await lines(), ['plugin: extensions/dev-extension/9.9.8: the catalog lists it, and its bundle is not here']);
    fs.renameSync(path.join(saved, '9.9.8'), ext('9.9.8'));
    fs.renameSync(path.join(saved, '9.9.8.tgz'), ext('9.9.8.tgz'));
    assert.deepEqual(await lines(), []);

    // Endpoints that are not the chart's own version's under one base: a third base, another version, or split.
    const original = chartFile(site, '9.9.8', 'values.yaml');
    const notOwn = 'site: assets/dev-extension/dev-extension-9.9.8.tgz: its plugin endpoints are not dev-extension 9.9.8\'s on the plugin site';

    rewriteValues(site, '9.9.8', (v) => v.split(RAW_PLUGIN_BASE).join('https://bundles.example.org/dev'));
    const third = await lines();

    assert.ok(third.includes(notOwn), third.join('\n'));
    assert.equal(third.filter((l) => /^site: assets\/dev-extension\/dev-extension-9\.9\.8\.tgz:dev-extension\/values\.yaml:\d+: a plugin endpoint outside the plugin site$/.test(l)).length, 2, third.join('\n'));
    rewriteValues(site, '9.9.8', () => original.replace(/9\.9\.8(\.tgz)?\n/g, '9.9.7$1\n'));
    assert.deepEqual(await lines(), [notOwn], 'another version\'s path');
    rewriteValues(site, '9.9.8', () => original.replace(`compressedEndpoint: ${ RAW_PLUGIN_BASE }`, `compressedEndpoint: ${ PLUGIN_BASE }`));
    assert.deepEqual(await lines(), [notOwn], 'its two endpoints on two bases');
    rewriteValues(site, '9.9.8', () => original);
    assert.deepEqual(await lines(), []);

    // A new chart never names the older address: the newest version must be on Pages.
    unGit(site, plugin);
    const rawNewest = run('9.9.9', BASE, { pluginUrl: RAW_PLUGIN_BASE, legacy: PLUGIN_BASE });

    assert.equal(rawNewest.status, 0, rawNewest.stderr);
    assert.deepEqual(await lines(), [`site: assets/dev-extension/dev-extension-9.9.9.tgz: the newest version names the plugin site's older address, not ${ PLUGIN_BASE }`]);

    // Retention as before: once KEEP passes it, the old chart and its bundle go, and the legacy base is not needed.
    unGit(site, plugin);
    const aged = run('9.9.9', BASE, { legacy: RAW_PLUGIN_BASE, keep: '1' });

    assert.equal(aged.status, 0, aged.stderr);
    assert.deepEqual(served(site), ['assets/dev-extension/dev-extension-9.9.9.tgz', 'icon.svg', 'index.yaml']);
    assert.ok(!fs.existsSync(ext('9.9.8')) && !fs.existsSync(ext('9.9.8.tgz')));
    assert.deepEqual(await lines({}), []);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('release-site.sh keeps the plugin tree in step with the catalog: a bundle no chart lists goes, and KEEP drops a version from both', { timeout: 180_000 }, async() => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    const versionsIn = (dir) => served(dir).map((f) => (/^extensions\/dev-extension\/(\d+\.\d+\.\d+)\.tgz$/.exec(f) || [])[1]).filter(Boolean);

    assert.equal(run('9.9.8', BASE).status, 0);
    unGit(site, plugin);
    // A bundle left on the plugin branch by a promotion whose catalog was never published.
    fs.mkdirSync(path.join(plugin, 'extensions/dev-extension/9.9.7/plugin'), { recursive: true });
    fs.writeFileSync(path.join(plugin, 'extensions/dev-extension/9.9.7.tgz'), 'x');
    const second = run('9.9.9', BASE);

    assert.equal(second.status, 0, second.stderr);
    assert.deepEqual(versionsIn(plugin), ['9.9.8', '9.9.9']);
    assert.ok(!fs.existsSync(path.join(plugin, 'extensions/dev-extension/9.9.7')));
    assert.deepEqual((await guardBoth(site, plugin)).lines, []);
    unGit(site, plugin);
    const third = run('9.9.9', BASE, { keep: '1' });

    assert.equal(third.status, 0, third.stderr);
    assert.deepEqual(versionsIn(plugin), ['9.9.9']);
    assert.deepEqual(served(site), ['assets/dev-extension/dev-extension-9.9.9.tgz', 'icon.svg', 'index.yaml']);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('release-site.sh refuses an https site without a plugin site of its own, before anything is laid out', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    const out = run('9.9.9', BASE, { pluginUrl: '' });

    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /refused: https:\/\/raw\.githubusercontent\.com\/octo-org\/dev-extension\/charts is an https site, whose plugin bundles are served from a site of their own: set PLUGIN_URL/);
    assert.deepEqual([...served(site), ...served(plugin)], []);
    assert.notEqual(run('9.9.9', BASE, { pluginUrl: 'http://10.43.200.80' }).status, 0, 'and an http one');
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('a public site still listing a version laid out for the in-cluster repository is refused, and nothing is committed', { timeout: 120_000 }, () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site, plugin } = siteRigFor(top);
    // The copy of the private site the public branch held: a version whose chart names the in-cluster address, with its
    // bundle beside the charts. PLUGIN_URL means nothing to an http site.
    const first = run('9.9.8', 'http://10.43.200.80');

    assert.equal(first.status, 0, first.stderr);
    assert.match(chartFile(site, '9.9.8', 'values.yaml'), /endpoint: http:\/\/10\.43\.200\.80\//);
    assert.ok(fs.existsSync(path.join(site, 'extensions/dev-extension/9.9.8/files.txt')), 'the in-cluster layout keeps its bundles beside its charts');
    assert.ok(!fs.existsSync(plugin));
    assert.throws(() => chartFile(site, '9.9.8', 'README.md'), 'the in-cluster layout gets no README, whatever CHART_README says');
    const head = gitIn(site, 'rev-parse', 'HEAD');

    unGit(site);
    const second = run('9.9.9', BASE);

    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /site: index\.yaml:\d+: a URL that is not https/);
    assert.match(second.stderr, /site: assets\/dev-extension\/dev-extension-9\.9\.8\.tgz:dev-extension\/values\.yaml:\d+: a private, loopback or link-local address/);
    assert.match(second.stderr, /site: extensions\/dev-extension\/9\.9\.8: a plugin bundle in the catalog, which Rancher clones/);
    assert.match(second.stderr, /plugin: extensions\/dev-extension\/9\.9\.8: the catalog lists it, and its bundle is not here/);
    assert.match(second.stderr, /refused: the public site would serve what the publish guard refuses .*promote with --fresh/);
    assert.doesNotMatch(second.stderr, /10\.43\.200\.80/, 'a hit never prints the matched text');
    assert.ok(!fs.existsSync(path.join(site, '.git')) && !fs.existsSync(path.join(plugin, '.git')), `nothing committed over ${ head.slice(0, 7) }`);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('release-site.sh: the public checks sit in the https branches only, so the in-cluster layout is the same as before', () => {
  const site = fs.readFileSync(path.join(REPO, 'scripts', 'release-site.sh'), 'utf8');

  assert.match(site, /case "\$REPO_URL" in\n {2}https:\/\/\*\) \[ -z "\$\{CHART_README:-\}" \] \|\| cp "\$CHART_README" "\$CHART\/README\.md" ;;\nesac\n/);
  assert.match(site, /--dist "\$ROOT\/dist-pkg\/\$PKG-\$V" --allow-site "\$REPO_URL" \\\n {6}--allow-site "\$PLUGIN_URL" --archive /);
  assert.match(site, /case "\$REPO_URL" in\n {2}https:\/\/\*\)\n {4}node "\$ROOT\/scripts\/publish-guard\.mjs" --site "\$SITE" --base "\$REPO_URL" --allow-site "\$REPO_URL" \\\n {6}--plugin-site "\$PLUGIN" --plugin-base "\$PLUGIN_URL" --allow-site "\$PLUGIN_URL" /);
  assert.match(site, /--allow-value "\$DEFAULT_SKILLS_REPO"\} \\\n {6}\$\{LEGACY_PLUGIN_URL:\+--legacy-plugin-base "\$LEGACY_PLUGIN_URL" --allow-site "\$LEGACY_PLUGIN_URL"\} >&2 \\\n/);
  assert.ok(site.indexOf('--site "$SITE"') > site.indexOf('$HELM repo index'), 'the whole site is checked once its index is written');
  assert.ok(site.indexOf('--site "$SITE"') < site.indexOf('git -C "$SITE" init'), 'and before anything is committed');
  // An http site lays its bundles out beside its charts, as it always did: PLUGIN is SITE and PLUGIN_URL is emptied.
  assert.match(site, /\nPLUGIN=\$SITE\n/);
  assert.match(site, /\n {2}\*\) PLUGIN_URL="" ;;\nesac\n/);
  assert.match(site, /\n\[ -z "\$PLUGIN_URL" \] \|\| sed -i "s#__REPO_URL__\/extensions\/#\$PLUGIN_URL\/extensions\/#g" "\$CHART\/values\.yaml"\nsed -i "s#__VERSION__#\$V#g; s#__REPO_URL__#\$REPO_URL#g" "\$CHART\/Chart\.yaml" "\$CHART\/values\.yaml"\n/);
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'scripts', 'chart-template', 'values.yaml'), 'utf8'), /raw\.githubusercontent|README|PLUGIN/, 'the template still names no site');
  assert.ok(!fs.existsSync(path.join(REPO, 'scripts', 'chart-template', 'README.md')), 'the private chart is laid out from the template as before');
});

// ── promote-release.mjs ──────────────────────────────────────────────────────────────────────────

test('promote-release.mjs: two sites, --fresh replaces both, and the guard runs with this checkout\'s rules', () => {
  const script = fs.readFileSync(path.join(REPO, 'scripts', 'promote-release.mjs'), 'utf8');

  assert.match(script, /const url = String\(\(github \? releasePromoteGithubBase\(github, branch\) : args\.url\) \|\| ''\)/);
  assert.match(script, /const pluginUrl = String\(\(github \? \(args\['plugin-raw'\] \? releasePromoteGithubBase\(github, pluginBranch\) : releasePromotePagesBase\(github\)\) : args\['plugin-url'\]\) \|\| ''\)/);
  assert.match(script, /for \(const \[from, to\] of \[\[site, 'site'\], \[pluginSite, 'plugin'\]\]\) \{\n\s+if \(fs\.existsSync\(from\) && !args\.fresh\) \{/);
  assert.match(script, /for \(const f of \['pkg', 'node_modules'\]\) \{\n\s+fs\.symlinkSync\(path\.join\(ROOT, f\), path\.join\(root, f\)\);/);
  assert.match(script, /CHART_README: readme,/);
  assert.match(script, /PLUGIN_URL: pluginUrl,/);
  // The charts promoted before Pages name the raw `plugin` branch; release-site.sh's site guard accepts them there.
  assert.match(script, /const legacyPluginUrl = github && !args\['plugin-raw'\] \? releasePromoteGithubBase\(github, pluginBranch\) : '';/);
  assert.match(script, /LEGACY_PLUGIN_URL: legacyPluginUrl,/);
  assert.match(script, /HELM: helm,/);
  assert.match(script, /amd64: 'f5355c79190951eed23c5432a3b920e071f4c00a64f75e077de0dd4cb7b294ea'/, 'helm v3.16.3, checked against its published sha256');
  const never = path.join(os.tmpdir(), 'never-written');
  const promote = (...args) => spawnSync(process.execPath, [path.join(REPO, 'scripts', 'promote-release.mjs'), '--version', '9.9.9', ...args], { encoding: 'utf8' }).status;

  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/b`, '--github', 'octo-org/dev-extension', '--url', 'https://x.example'), 2, 'one site, not two');
  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/b`, '--url', 'http://10.43.200.80', '--plugin-url', 'https://y.example'), 2, 'never an http site');
  assert.equal(promote('--site', `${ never }/a`, '--github', 'octo-org/dev-extension'), 2, 'the bundles\' tree is named');
  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/a`, '--github', 'octo-org/dev-extension'), 2, 'and is not the catalog\'s');
  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/b`, '--url', 'https://x.example'), 2, 'a site that is not GitHub names where its bundles are');
  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/b`, '--github', 'octo-org/dev-extension', '--branch', 'plugin'), 2, 'two branches, not one');
  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/b`, '--github', 'octo-org/dev-extension', '--branch', 'plugin', '--plugin-raw'), 2, 'and not one with --plugin-raw');
  assert.equal(promote('--site', `${ never }/a`, '--plugin-site', `${ never }/b`, '--url', 'https://x.example', '--plugin-url', 'https://y.example', '--plugin-raw'), 2, '--plugin-raw is for a GitHub site');
  assert.ok(!fs.existsSync(never));
});

test('promote-release.mjs lays both trees out from a build, each one commit on its branch that holds the commit it replaces', { timeout: 300_000 }, () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-promote-'));
  // A stand-in build in a checkout of its own: this one's scripts, a summary for the version, and a guard that passes
  // (the tests above run the real one through release-site.sh). --staging skips the verified check, and a site that is
  // not GitHub has no tags to read.
  const version = '9.9.9';
  const root = path.join(top, 'root');

  try {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    for (const f of ['promote-release.mjs', 'chart-template', 'chart-readme.md', 'release-site.sh', 'publish-guard-allowlist.json']) {
      fs.cpSync(path.join(REPO, 'scripts', f), path.join(root, 'scripts', f), { recursive: true });
    }
    fs.writeFileSync(path.join(root, 'scripts', 'publish-guard.mjs'), 'console.log(\'publish guard: no hits\');\n');
    fs.writeFileSync(path.join(root, 'scripts', 'release-notes.generated.tsv'), `${ version }\tbbbb\tA newer release.\n`);
    for (const f of ['pkg', 'node_modules']) {
      fs.symlinkSync(path.join(REPO, f), path.join(root, f));
    }
    fs.writeFileSync(path.join(top, 'helm'), STAND_IN_HELM, { mode: 0o755 });
    fakeBuild(path.join(top, 'dist'), version);
    const sites = { site: path.join(top, 'out', 'catalog'), plugin: path.join(top, 'out', 'bundles') };
    const promote = (...more) => spawnSync(process.execPath, [
      path.join(root, 'scripts', 'promote-release.mjs'), '--version', version, '--staging', '--dist', path.join(top, 'dist'),
      '--site', sites.site, '--plugin-site', sites.plugin, '--url', 'https://catalog.example.org/dev', '--plugin-url', 'https://bundles.example.org/dev',
      '--skills-repo', 'octo-org/ai-skills', ...more,
    ], {
      encoding: 'utf8',
      env:      {
        ...NO_GIT_CONFIG, HELM: path.join(top, 'helm'), GIT_NAME: 'Rig', GIT_EMAIL: 'rig@example.invalid', NEEDS_MIGRATION: '',
      },
    });
    const first = promote();

    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /catalog: https:\/\/catalog\.example\.org\/dev\/index\.yaml/);
    assert.match(first.stdout, new RegExp(`plugin: https://bundles\\.example\\.org/dev/extensions/dev-extension/${ version.replace(/\./g, '\\.') }`));
    assert.deepEqual(served(sites.site), [`assets/dev-extension/dev-extension-${ version }.tgz`, 'icon.svg', 'index.yaml']);
    assert.ok(served(sites.plugin).includes(`extensions/dev-extension/${ version }/files.txt`));
    const old = { site: gitIn(sites.site, 'rev-parse', 'HEAD'), plugin: gitIn(sites.plugin, 'rev-parse', 'HEAD') };
    const second = promote();

    assert.equal(second.status, 0, second.stderr);
    for (const [name, dir] of Object.entries(sites)) {
      assert.equal(gitIn(dir, 'rev-list', '--count', 'HEAD'), '1', `${ name }: one commit`);
      assert.equal(gitIn(dir, 'rev-parse', 'refs/published'), old[name], `${ name }: the commit it replaces is here, so a push sends only what is new`);
    }
    assert.equal(gitIn(sites.site, 'rev-parse', '--abbrev-ref', 'HEAD'), 'charts');
    assert.equal(gitIn(sites.plugin, 'rev-parse', '--abbrev-ref', 'HEAD'), 'plugin');
    assert.equal(JSON.parse(fs.readFileSync(path.join(top, 'out', 'promotion.json'), 'utf8')).state, 'promoted');
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});
