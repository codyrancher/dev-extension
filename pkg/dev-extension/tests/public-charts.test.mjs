// The public chart on GitHub (fresh install test, 2026-12-01: B1, B2, L1). A Rancher outside the owner's cluster adds
// the public repository as a Git repository on its `charts` branch, and every URL its chart names must be one Rancher
// can fetch anonymously over https: until now that branch was a copy of the private one, whose plugin endpoints and
// icon are the owner's in-cluster address, so the extension never loaded anywhere else.
//
// Checked here, in node:
//   - the public URL rules of scripts/publish-guard.mjs, one by one, and the site's own address excused only as a whole
//     URL in the chart;
//   - release-promote.mjs's GitHub base and the chart README it renders;
//   - scripts/release-site.sh run whole for a public site with a stand-in helm: the endpoints, icon, README and default
//     skills repository in the chart, a clean site guard, and a site still holding a version laid out for the
//     in-cluster repository refused with nothing committed; the in-cluster layout gets no README;
//   - promote-release.mjs's flags and what it hands release-site.sh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  publishUrlHits, publishGuardUnsite, publishGuardSiteUrls, publishPrivateV4, publishGuard, PUBLISH_URL_RULES,
} from '../../../scripts/publish-guard.mjs';
import { releasePromoteGithubBase, releasePromoteReadme, RELEASE_PROMOTE_BRANCH } from '../release-promote.mjs';
import { fakeBuild } from './livedev-p5b-site.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.join(PKG, '..', '..');
const BASE = 'https://raw.githubusercontent.com/octo-org/dev-extension/charts';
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
  assert.equal(Object.keys(PUBLISH_URL_RULES).length, 5);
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

test('the site\'s own address is excused as a whole URL only: the raw base and the repository page, nothing else', () => {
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
});

// ── The GitHub site and its README ──────────────────────────────────────────────────────────────────

test('the public site is the repository\'s `charts` branch on raw.githubusercontent.com, and its README names the Git route', () => {
  assert.equal(RELEASE_PROMOTE_BRANCH, 'charts');
  assert.equal(releasePromoteGithubBase('octo-org/dev-extension'), BASE);
  assert.equal(releasePromoteGithubBase('octo-org/dev-extension', 'public'), 'https://raw.githubusercontent.com/octo-org/dev-extension/public');
  for (const bad of ['', 'octo-org', 'https://github.com/octo-org/dev-extension', 'a/b/c', 'octo org/x']) {
    assert.equal(releasePromoteGithubBase(bad), '', bad);
  }
  assert.equal(releasePromoteGithubBase('octo-org/dev-extension', 'a b'), '');
  const template = fs.readFileSync(path.join(REPO, 'scripts', 'chart-readme.md'), 'utf8');
  const readme = releasePromoteReadme(template, { repo: 'octo-org/dev-extension' });

  assert.equal((template.match(/__REPOSITORY_STEP__/g) || []).length, 1);
  assert.doesNotMatch(readme, /__[A-Z_]+__/);
  assert.match(readme, /^# Workbench\n/);
  assert.match(readme, /choose \*\*Git Repository\*\*/);
  // The fresh-install test's N17: each field on its own, and the address alone in its block, so Rancher's narrow DETAIL
  // never breaks it in a word; and N9: the form's button by its v2.15 and later name.
  assert.match(readme, /\n\n\*\*Name:\*\* `workbench`\n\n\*\*Git Repo URL:\*\*\n\n```text\nhttps:\/\/github\.com\/octo-org\/dev-extension\n```\n\n\*\*Git Branch:\*\* `charts`\n\n3\. /);
  assert.match(readme, /fill in these fields and click \*\*Add Repository\*\* \(\*\*Create\*\* on v2\.10 to v2\.14\):/);
  assert.doesNotMatch(readme, /click \*\*Create\*\*:|a minute or two/);
  assert.match(readme, /single-node Rancher/);
  assert.match(readme, /`agent-tls-mode` set to \*\*System Store\*\*/);
  assert.match(readme, /sets `noAuth`/);
  assert.match(releasePromoteReadme(template, { url: 'https://charts.example.org' }), /\n\n\*\*Index URL:\*\*\n\n```text\nhttps:\/\/charts\.example\.org\n```\n\n3\. /);
  assert.doesNotMatch(template, /http:\/\/|\bDev\b/, 'https only, and the product is Workbench');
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
  const run = (version, repoUrl) => spawnSync('bash', [path.join(scripts, 'release-site.sh'), path.join(top, 'work'), root, version], {
    cwd:      path.join(top, 'work'),
    encoding: 'utf8',
    env:      {
      ...process.env,
      PKG:                 'dev-extension',
      REPO_URL:            repoUrl,
      KEEP:                '20',
      HELM:                path.join(top, 'helm'),
      GUARD_TREE:          REPO,
      GIT_NAME:            'Rig',
      GIT_EMAIL:           'rig@example.invalid',
      GIT_CONFIG_GLOBAL:   '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      DEFAULT_SKILLS_REPO: 'octo-org/ai-skills',
      CHART_README:        path.join(top, 'README.md'),
    },
  });

  fs.mkdirSync(path.join(top, 'work'), { recursive: true });

  return { run, site: path.join(top, 'work', 'site') };
}

const chartFile = (site, version, file) => execFileSync('tar', ['-xzOf', path.join(site, 'assets', 'dev-extension', `dev-extension-${ version }.tgz`), `dev-extension/${ file }`], { encoding: 'utf8' });

test('release-site.sh lays a public site out with every URL under its GitHub base, the README and the default skills, and the site guard passes', { timeout: 120_000 }, async() => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site } = siteRigFor(top);
    const out = run('9.9.9', BASE);

    assert.equal(out.status, 0, out.stderr);
    const values = chartFile(site, '9.9.9', 'values.yaml');

    assert.match(values, new RegExp(`\\n {2}endpoint: ${ BASE.replace(/[./]/g, '\\$&') }/extensions/dev-extension/9\\.9\\.9\\n`));
    assert.match(values, new RegExp(`\\n {2}compressedEndpoint: ${ BASE.replace(/[./]/g, '\\$&') }/extensions/dev-extension/9\\.9\\.9\\.tgz\\n`));
    assert.match(values, /\n {4}dev\.rancher\.io\/default-skills-repo: "octo-org\/ai-skills"\n/);
    assert.match(values, /\n {2}noCache: false\n/, 'Rancher keeps its own copy: raw.githubusercontent.com serves scripts as text/plain');
    assert.match(chartFile(site, '9.9.9', 'Chart.yaml'), new RegExp(`\\nicon: ${ BASE.replace(/[./]/g, '\\$&') }/icon\\.svg\\n`));
    assert.match(chartFile(site, '9.9.9', 'README.md'), /Git Repo URL:\*\*\n\n```text\nhttps:\/\/github\.com\/octo-org\/dev-extension\n```\n/);
    assert.match(fs.readFileSync(path.join(site, 'index.yaml'), 'utf8'), new RegExp(`icon: ${ BASE.replace(/[./]/g, '\\$&') }/icon\\.svg\\n[\\s\\S]*- assets/dev-extension/dev-extension-9\\.9\\.9\\.tgz`));
    for (const f of ['icon.svg', 'extensions/dev-extension/9.9.9.tgz', 'extensions/dev-extension/9.9.9/files.txt', 'extensions/dev-extension/9.9.9/plugin/dev-extension-9.9.9.umd.min.js']) {
      assert.ok(fs.existsSync(path.join(site, f)), f);
    }
    assert.equal(execFileSync('git', ['-C', site, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim(), '1', 'one commit, for the shipper to publish');
    const guard = await publishGuard({
      site, base: BASE, allowSite: BASE, allowValue: 'octo-org/ai-skills',
    });

    assert.deepEqual(guard.lines, []);
    // The personal-data and credential rules run over the same files: a key planted in the index is a hit, unprinted.
    const key = `AKIA${ 'Q7X2Z4WYTRU8PLMN' }`;

    fs.appendFileSync(path.join(site, 'index.yaml'), `# ${ key }\n`);
    const planted = await publishGuard({
      site, base: BASE, allowSite: BASE, allowValue: 'octo-org/ai-skills',
    });

    assert.ok(planted.lines.some((l) => /^site: index\.yaml:\d+: credential shape: AWS access key$/.test(l)), planted.lines.join('\n'));
    assert.ok(planted.lines.every((l) => !l.includes(key)));
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('a public site still listing a version laid out for the in-cluster repository is refused, and nothing is committed', { timeout: 120_000 }, () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'public-charts-'));

  try {
    const { run, site } = siteRigFor(top);
    // The copy of the private site the public branch held: a version whose chart names the in-cluster address.
    const first = run('9.9.8', 'http://10.43.200.80');

    assert.equal(first.status, 0, first.stderr);
    assert.match(chartFile(site, '9.9.8', 'values.yaml'), /endpoint: http:\/\/10\.43\.200\.80\//);
    assert.throws(() => chartFile(site, '9.9.8', 'README.md'), 'the in-cluster layout gets no README, whatever CHART_README says');
    const head = execFileSync('git', ['-C', site, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } }).trim();

    fs.rmSync(path.join(site, '.git'), { recursive: true, force: true });
    const second = run('9.9.9', BASE);

    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /site: index\.yaml:\d+: a URL that is not https/);
    assert.match(second.stderr, /site: assets\/dev-extension\/dev-extension-9\.9\.8\.tgz:dev-extension\/values\.yaml:\d+: a private, loopback or link-local address/);
    assert.match(second.stderr, /refused: the public site would serve what the publish guard refuses .*promote with --fresh/);
    assert.doesNotMatch(second.stderr, /10\.43\.200\.80/, 'a hit never prints the matched text');
    assert.ok(!fs.existsSync(path.join(site, '.git')), `nothing committed over ${ head.slice(0, 7) }`);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('release-site.sh: the public checks sit in the https branches only, so the in-cluster layout is the same as before', () => {
  const site = fs.readFileSync(path.join(REPO, 'scripts', 'release-site.sh'), 'utf8');

  assert.match(site, /case "\$REPO_URL" in\n {2}https:\/\/\*\) \[ -z "\$\{CHART_README:-\}" \] \|\| cp "\$CHART_README" "\$CHART\/README\.md" ;;\nesac\n/);
  assert.match(site, /--dist "\$ROOT\/dist-pkg\/\$PKG-\$V" --allow-site "\$REPO_URL" \\\n/);
  assert.match(site, /case "\$REPO_URL" in\n {2}https:\/\/\*\)\n {4}node "\$ROOT\/scripts\/publish-guard\.mjs" --site "\$SITE" --base "\$REPO_URL" --allow-site "\$REPO_URL" \\\n/);
  assert.ok(site.indexOf('--site "$SITE"') > site.indexOf('$HELM repo index'), 'the whole site is checked once its index is written');
  assert.ok(site.indexOf('--site "$SITE"') < site.indexOf('git -C "$SITE" init'), 'and before anything is committed');
  assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'scripts', 'chart-template', 'values.yaml'), 'utf8'), /raw\.githubusercontent|README/, 'the template still names no site');
  assert.ok(!fs.existsSync(path.join(REPO, 'scripts', 'chart-template', 'README.md')), 'the private chart is laid out from the template as before');
});

// ── promote-release.mjs ──────────────────────────────────────────────────────────────────────────

test('promote-release.mjs: --github names the site, --fresh replaces it, and the guard runs with this checkout\'s rules', () => {
  const script = fs.readFileSync(path.join(REPO, 'scripts', 'promote-release.mjs'), 'utf8');

  assert.match(script, /const url = String\(\(github \? releasePromoteGithubBase\(github, branch\) : args\.url\) \|\| ''\)/);
  assert.match(script, /if \(fs\.existsSync\(site\) && !args\.fresh\) \{/);
  assert.match(script, /for \(const f of \['pkg', 'node_modules'\]\) \{\n\s+fs\.symlinkSync\(path\.join\(ROOT, f\), path\.join\(root, f\)\);/);
  assert.match(script, /CHART_README: readme,/);
  assert.match(script, /HELM: helm,/);
  assert.match(script, /amd64: 'f5355c79190951eed23c5432a3b920e071f4c00a64f75e077de0dd4cb7b294ea'/, 'helm v3.16.3, checked against its published sha256');
  const both = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'promote-release.mjs'), '--version', '9.9.9', '--site', path.join(os.tmpdir(), 'never-written'), '--github', 'octo-org/dev-extension', '--url', 'https://x.example'], { encoding: 'utf8' });

  assert.equal(both.status, 2, 'one site, not two');
  const http = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'promote-release.mjs'), '--version', '9.9.9', '--site', path.join(os.tmpdir(), 'never-written'), '--url', 'http://10.43.200.80'], { encoding: 'utf8' });

  assert.equal(http.status, 2, 'never an http site');
  assert.ok(!fs.existsSync(path.join(os.tmpdir(), 'never-written')));
});
