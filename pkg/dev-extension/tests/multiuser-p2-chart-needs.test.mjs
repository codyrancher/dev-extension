// Multi-user phase 2, R2's hold in a real release (the plan's 2.8, pm round 3 B2): the 0.3.10018 publish of R2 carried no
// `dev.rancher.io/needs-migration`, because the chart is scripts/chart-template's and Rancher's build-pkg replaces
// `rancher` in the built package.json. scripts/release-site.sh now writes the tree's package.json's list into the chart's
// annotations, so the index Rancher serves carries it and release-install.ts's releaseHeld reads it from there. A tree
// without it is laid out exactly as before, which is main's case.
//
// Run as livedev-phase5b runs it: the script itself over a scratch root, with a stand-in helm that does what helm's two
// commands do, the chart's annotations included in its index entry (helm copies the chart's metadata there), or a real
// helm with RELEASE_SITE_HELM.
// Mutation: drop the copy from release-site.sh, and R2's index entry names nothing, so R2 installs over a stopped Finish.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { compareSites, fakeBuild, siteHas } from './livedev-p5b-site.mjs';
import { finishUpdateHeld } from '../finish-update.mjs';
import { releaseUpdatesFromIndex } from '../release-updates.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release-site.sh');
const yaml = createRequire(path.join(ROOT, 'package.json'))('js-yaml');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-p2-chart-needs-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));

const R2 = '0.4.0';
const NEEDS = 'person-adopt,owners,secret-store,person-docs,automation-defs';
const TOOLS = ['bash', 'git', 'tar', 'gzip', 'sha256sum', 'find', 'sort', 'sed', 'awk'].every(siteHas);
const PHASE1 = ['tree-relink', 'grants', 'proof-keys', 'store-labels', 'prefs-labels', 'network'].map((name) => ({ name, applied: true }));
const STOPPED = [
  ...PHASE1, { name: 'person-adopt', applied: true }, { name: 'owners', applied: true }, { name: 'secret-store', applied: false, state: 'failed' },
  { name: 'person-docs', applied: false }, { name: 'automation-defs', applied: false },
];
const FINISHED = STOPPED.map((m) => ({ ...m, applied: true }));

/** helm's `package` and `repo index`, as far as the site reads them: the index entry carries the chart's annotations. */
const HELM = [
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
  '        echo "  - annotations:"',
  '        tar -xzOf "$dir/$f" dev-extension/Chart.yaml | awk \'/^annotations:/ { a = 1; next } a && /^  / { print "    " $0; next } { a = 0 }\'',
  '        echo "    created: \\"$(date -u +%FT%T.%NZ)\\""',
  '        echo "    digest: $(sha256sum "$dir/$f" | cut -d" " -f1)"',
  '        echo "    name: dev-extension"; echo "    urls:"; echo "    - $url/$f"; echo "    version: $v"',
  '      done',
  '      echo "generated: \\"$(date -u +%FT%T.%NZ)\\""',
  '    } > "$dir/index.yaml" ;;',
  '  *) echo "rig helm: $1 is not one of the two commands" >&2; exit 2 ;;',
  'esac',
  '',
].join('\n');
let runs = 0;

/**
 * release-site.sh (`script`, a path) for `version` over a fresh root whose package.json is `pkgJson` (an object, written
 * as the repository formats it; null for none), with `env` added. Answers its status, what it said, the chart's
 * Chart.yaml as packaged, the index and the site's directory.
 */
function layOut({
  script = SCRIPT, version = R2, pkgJson, env = {},
}) {
  const top = path.join(scratch, `run-${ ++runs }`);
  const root = path.join(top, 'root');
  const work = path.join(top, 'work');
  const bin = path.join(top, 'bin');
  const home = path.join(top, 'home');

  for (const dir of [path.join(root, 'scripts'), path.join(root, 'pkg', 'dev-extension'), work, bin, home]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.copyFileSync(script, path.join(root, 'scripts', 'release-site.sh'));
  fs.cpSync(path.join(ROOT, 'scripts', 'chart-template'), path.join(root, 'scripts', 'chart-template'), { recursive: true });
  if (pkgJson) {
    fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'package.json'), `${ JSON.stringify(pkgJson, null, 2) }\n`);
  }
  fakeBuild(path.join(root, 'dist-pkg', `dev-extension-${ version }`), version);
  const helm = process.env.RELEASE_SITE_HELM || path.join(bin, 'helm');

  if (!process.env.RELEASE_SITE_HELM) {
    fs.writeFileSync(helm, HELM, { mode: 0o755 });
  }
  const sealed = {
    ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), GIT_CONFIG_NOSYSTEM: '1', PATH: `${ bin }:${ process.env.PATH }`,
  };

  delete sealed.GIT_CONFIG_GLOBAL;
  delete sealed.NEEDS_MIGRATION;
  const r = spawnSync('bash', [path.join(root, 'scripts', 'release-site.sh'), work, root, version], {
    cwd: top, encoding: 'utf8', env: { ...sealed, HELM: helm, GIT_NAME: 'Rig', GIT_EMAIL: 'rig@example.invalid', ...env },
  });
  const tgz = path.join(work, 'site', 'assets', 'dev-extension', `dev-extension-${ version }.tgz`);
  const indexFile = path.join(work, 'site', 'index.yaml');

  return {
    status: r.status,
    said:   `${ r.stdout }${ r.stderr }`,
    chart:  fs.existsSync(tgz) ? execFileSync('tar', ['-xzOf', tgz, 'dev-extension/Chart.yaml'], { encoding: 'utf8' }) : '',
    index:  fs.existsSync(indexFile) ? yaml.load(fs.readFileSync(indexFile, 'utf8')) : null,
    site:   path.join(work, 'site'),
  };
}

/** package.json as each tree has it: R2's names the five, main's and R1's none. */
const tree = (version, needs) => ({
  name:    'dev-extension',
  version,
  rancher: { annotations: { 'catalog.cattle.io/rancher-version': '>= 2.10.0', ...(needs === undefined ? {} : { 'dev.rancher.io/needs-migration': needs }) } },
});

/** The entry the index lists for `version`. */
const entryOf = (index, version) => (index?.entries?.['dev-extension'] || []).find((e) => String(e.version) === version);

/**
 * release-install.ts's releaseHeld as it is (chartNeeds under it), over `index` as Rancher serves it and GET
 * /system/migrations answering `migrations`: what holds `version`.
 */
async function heldBy(index, version, migrations) {
  const install = fs.readFileSync(path.join(PKG, 'release-install.ts'), 'utf8');
  const fn = (head) => {
    const at = install.indexOf(head);

    assert.ok(at >= 0, head);

    return install.slice(at, install.indexOf('\n}\n', at) + 3);
  };
  const file = path.join(fs.mkdtempSync(path.join(scratch, 'held-')), 'held.ts');

  globalThis.muP2ChartNeeds = { index, migrations };
  fs.writeFileSync(file, [
    `import { finishUpdateHeld, finishUpdateNeedsOf } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'finish-update.mjs')).href) };`,
    `import { RELEASE_INSTALL_CHART } from ${ JSON.stringify(pathToFileURL(path.join(PKG, 'release-install.mjs')).href) };`,
    'type Json = any;',
    'const P = (globalThis as any).muP2ChartNeeds;',
    'const DEV_API = \'/dev-api\';',
    'const RELEASE_INSTALL_REFRESH_WAIT_MS = 0;',
    'const sleep = async(_ms: number) => undefined;',
    'const refreshChartRepo = async() => undefined;',
    'const readChartIndex = async(): Promise<Json> => P.index;',
    'const devFetch = async(url: string): Promise<Json> => { if (url === \'/dev-api/system/migrations\') { return { migrations: P.migrations }; } throw new Error(url); };',
    fn('async function chartNeeds('),
    fn('export async function releaseHeld('),
  ].join('\n'));

  return (await (await import(pathToFileURL(file).href)).releaseHeld({ version, purpose: 'release' })).held;
}

test('R2\'s tree: the chart and the index entry carry package.json\'s list, and the hold reads it from the index', { skip: !TOOLS && 'the tools node:24 has' }, async() => {
  const r2 = layOut({ pkgJson: tree(R2, NEEDS) });

  assert.equal(r2.status, 0, r2.said);
  assert.match(r2.chart, new RegExp(`^annotations:\\n {2}dev\\.rancher\\.io/needs-migration: '${ NEEDS }'\\n {2}catalog\\.cattle\\.io/certified: rancher\\n`), 'the packaged Chart.yaml');
  const entry = entryOf(r2.index, R2);

  assert.equal(entry?.annotations?.['dev.rancher.io/needs-migration'], NEEDS, 'the index entry Rancher serves');
  // What the page reads from it: the Update panel's model, and the one hold every install path asks.
  assert.deepEqual(releaseUpdatesFromIndex(r2.index).find((u) => u.version === R2)?.needs, NEEDS.split(','));
  assert.deepEqual(await heldBy(r2.index, R2, STOPPED), ['secret-store', 'person-docs', 'automation-defs'], 'a Finish that stopped holds R2');
  assert.deepEqual(await heldBy(r2.index, R2, FINISHED), [], 'every one applied: it installs');
});

test('main\'s tree (no list): laid out exactly as the script before this change lays it out, and nothing is held', { skip: !TOOLS && 'the tools node:24 has' }, async(t) => {
  const before = path.join(scratch, 'release-site.before.sh');
  // The script as it was at R1's last commit before this change; a checkout without that history (the release Job's
  // fetch of one sha) skips, as livedev-phase5b's comparison does.
  const head = spawnSync('git', ['-c', 'safe.directory=*', '-C', ROOT, 'show', '6648b743ec:scripts/release-site.sh'], { encoding: 'utf8' });

  if (head.status !== 0) {
    t.skip('no history to read release-site.sh at 6648b743ec from');

    return;
  }
  assert.doesNotMatch(head.stdout, /needs-migration/, 'the script as main has it');
  fs.writeFileSync(before, head.stdout, { mode: 0o755 });
  for (const pkgJson of [tree('0.3.902'), null]) {
    const a = layOut({ script: before, version: '0.3.902', pkgJson });
    const b = layOut({ version: '0.3.902', pkgJson });

    assert.equal(b.status, 0, b.said);
    assert.equal(b.chart, a.chart, 'the same Chart.yaml');
    assert.deepEqual(compareSites(a.site, b.site, '0.3.902'), [], 'the same site, but for the clock');
    assert.equal(entryOf(b.index, '0.3.902')?.annotations?.['dev.rancher.io/needs-migration'], undefined);
    assert.deepEqual(await heldBy(b.index, '0.3.902', STOPPED), [], 'a release that names none is never held');
  }
});

test('a caller\'s NEEDS_MIGRATION is the list; another version\'s tree, or a list that is not one, is refused', { skip: !TOOLS && 'the tools node:24 has' }, () => {
  // promote-release.mjs hands the release's own list, from its chart, whatever the checkout's package.json says.
  const given = layOut({ version: '0.4.1', pkgJson: tree('0.4.2', 'person-adopt'), env: { NEEDS_MIGRATION: 'owners, person-docs' } });

  assert.equal(given.status, 0, given.said);
  assert.equal(entryOf(given.index, '0.4.1').annotations['dev.rancher.io/needs-migration'], 'owners, person-docs');
  const none = layOut({ pkgJson: tree(R2, NEEDS), env: { NEEDS_MIGRATION: '' } });

  assert.equal(none.status, 0, none.said);
  assert.doesNotMatch(none.chart, /needs-migration/, 'set and empty: none, the tree not read');
  // The tree is another version's and names a list: not laid out without its hold, and not with another's list.
  const other = layOut({ version: '0.4.1', pkgJson: tree(R2, NEEDS) });

  assert.notEqual(other.status, 0);
  assert.match(other.said, /refused: .*package\.json is not 0\.4\.1's, and it names dev\.rancher\.io\/needs-migration: set NEEDS_MIGRATION/);
  assert.equal(other.index, null, 'no index written');
  for (const bad of ['Person-Adopt', 'a,,b', 'a;rm -rf /', 'a\nb']) {
    const refused = layOut({ pkgJson: tree(R2, NEEDS), env: { NEEDS_MIGRATION: bad } });

    assert.notEqual(refused.status, 0, JSON.stringify(bad));
    assert.match(refused.said, /refused: dev\.rancher\.io\/needs-migration is not one line of migration names/);
  }
});

test('promote-release.mjs hands release-site.sh the promoted release\'s own list, from its chart', () => {
  const promote = fs.readFileSync(path.join(ROOT, 'scripts', 'promote-release.mjs'), 'utf8');

  assert.match(promote, /const notes = chart\?\.annotations \|\| \{\};/);
  assert.match(promote, /\.\.\.\(chart \? \{ NEEDS_MIGRATION: String\(notes\['dev\.rancher\.io\/needs-migration'\] \|\| ''\) \} : \{\}\),/);
  assert.match(fs.readFileSync(SCRIPT, 'utf8'), /^#\s+NEEDS_MIGRATION\s+the migrations this version needs applied/m, 'the script\'s header says so');
});
