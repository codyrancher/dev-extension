// Live dev Phase 5b: the harness that proves scripts/release-site.sh changed nothing publish-local.sh publishes. Not a
// test file: tests/livedev-phase5b.test.mjs runs it, and it runs on its own too, to compare two sites laid out some
// other way (the release Job's site step in alpine/helm, against the workstation's):
//
//   node livedev-p5b-site.mjs compare <site-a> <site-b> <version> [--files-as-set]
//
// It runs publish-local.sh itself, as it is in a commit and as it is now, each in a throwaway checkout whose `origin`
// is a bare repository on the local disk seeded with a `charts` branch: so the script fetches, lays out, commits and
// pushes exactly as it does on the workstation, and what it pushes lands in that local repository and nowhere else.
// Two things in a copy of the script are pointed elsewhere, the same in both copies: its `DOCKER`, at a stand-in
// that runs helm here (the image's own helm binary when one is given, else a small stand-in), and nothing else.
//
// Two sites are the same when every file is the same, but for what helm and tar write from the clock: the index's
// `generated` and `created` times, the digest of the version just packaged (helm stamps its tarball with the time),
// and the times inside a tarball, whose entries are compared by name, type, mode and content instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The entries of a tar archive: `{ name, type, mode, size, sha }`, sorted by name; times and owners left out. */
export function tarEntries(bytes) {
  const out = [];
  let at = 0;
  let longName = '';
  let paxPath = '';

  while (at + 512 <= bytes.length) {
    const head = bytes.subarray(at, at + 512);

    if (head.every((b) => b === 0)) {
      break;
    }
    const field = (from, len) => head.subarray(from, from + len).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(field(124, 12).trim() || '0', 8);
    const type = field(156, 1) || '0';
    const body = bytes.subarray(at + 512, at + 512 + size);
    const prefix = field(345, 155);
    let name = prefix ? `${ prefix }/${ field(0, 100) }` : field(0, 100);

    at += 512 + Math.ceil(size / 512) * 512;
    // GNU's long name and pax's extended header name the entry that follows them.
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/s, '');
      continue;
    }
    if (type === 'x') {
      paxPath = (/(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8')) || [])[1] || '';
      continue;
    }
    if (type === 'g') {
      continue;
    }
    name = paxPath || longName || name;
    longName = '';
    paxPath = '';
    out.push({
      name: name.replace(/^\.\//, '').replace(/\/$/, ''), type: type === '\0' ? '0' : type, mode: parseInt(field(100, 8).trim() || '0', 8) & 0o777, size, sha: type === '0' || type === '\0' ? sha(body) : '',
    });
  }

  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** The index with what helm writes from the clock masked: every time, and the digest of `version`'s chart. */
export function maskIndex(text, version) {
  const lines = String(text).split('\n');
  let entry = [];
  const out = [];
  const flush = () => {
    const isIt = entry.some((l) => l === `    version: ${ version }`);

    out.push(...entry.map((l) => (isIt && /^    digest: /.test(l) ? '    digest: <the version packaged now>' : l)));
    entry = [];
  };

  for (const line of lines) {
    const masked = line.replace(/^(\s*(?:- )?)created: .*$/, '$1created: <time>').replace(/^generated: .*$/, 'generated: <time>');

    if (/^ {2}- /.test(masked) || /^\S/.test(masked)) {
      flush();
    }
    entry.push(masked);
  }
  flush();

  return out.join('\n');
}

/** Every file under `dir` (not .git), by its path relative to it. */
export function siteFiles(dir) {
  const files = [];
  const walk = (at) => {
    for (const d of fs.readdirSync(at, { withFileTypes: true })) {
      if (d.name === '.git' && at === dir) {
        continue;
      }
      const full = path.join(at, d.name);

      if (d.isDirectory()) {
        walk(full);
      } else {
        files.push(path.relative(dir, full));
      }
    }
  };

  walk(dir);

  return files.sort();
}

/**
 * How two laid-out sites differ, as sentences; none when they are the same but for the clock. `filesAsSet` compares
 * each files.txt as the set of files it lists, for a site laid out with another `sort` (busybox's bytewise, against
 * GNU's in the workstation's locale): Rancher reads it as a list of files to fetch, in any order.
 */
export function compareSites(a, b, version, { filesAsSet = false } = {}) {
  const diffs = [];
  const left = siteFiles(a);
  const right = siteFiles(b);
  const onlyLeft = left.filter((f) => !right.includes(f));
  const onlyRight = right.filter((f) => !left.includes(f));

  if (onlyLeft.length || onlyRight.length) {
    diffs.push(`files only in the first: ${ onlyLeft.slice(0, 10).join(', ') || 'none' }; only in the second: ${ onlyRight.slice(0, 10).join(', ') || 'none' }`);
  }
  for (const file of left.filter((f) => right.includes(f))) {
    const x = fs.readFileSync(path.join(a, file));
    const y = fs.readFileSync(path.join(b, file));

    if (x.equals(y)) {
      continue;
    }
    if (file.endsWith('.tgz')) {
      const ex = JSON.stringify(tarEntries(zlib.gunzipSync(x)));
      const ey = JSON.stringify(tarEntries(zlib.gunzipSync(y)));

      if (ex !== ey) {
        diffs.push(`${ file }: its entries differ`);
      }
    } else if (file === 'index.yaml') {
      if (maskIndex(x.toString('utf8'), version) !== maskIndex(y.toString('utf8'), version)) {
        diffs.push('index.yaml differs beyond its times and the new chart\'s digest');
      }
    } else if (filesAsSet && path.basename(file) === 'files.txt') {
      const set = (buf) => JSON.stringify(buf.toString('utf8').split('\n').filter(Boolean).sort());

      if (set(x) !== set(y)) {
        diffs.push(`${ file } lists other files`);
      }
    } else {
      diffs.push(`${ file } differs`);
    }
  }

  return diffs;
}

/** Whether a command is on this machine's PATH. */
export function siteHas(cmd) {
  return spawnSync('sh', ['-c', `command -v ${ cmd }`]).status === 0;
}

/** A stand-in for `docker run ... alpine/helm:3.16.3 <args>` in publish-local.sh: helm, run in the mounted directory. */
function dockerShim(helm) {
  return [
    '#!/bin/bash',
    '# The rig\'s docker: it runs only alpine/helm, as helm in the directory publish-local.sh mounts as /w.',
    '[ "$1" = run ] || { echo "rig docker: only run" >&2; exit 2; }',
    'shift',
    'work=',
    'while [ $# -gt 0 ]; do',
    '  case "$1" in',
    '    --rm) shift ;;',
    '    --user|-w) shift 2 ;;',
    '    -v) work=${2%%:*}; shift 2 ;;',
    '    *) break ;;',
    '  esac',
    'done',
    '[ "$1" = alpine/helm:3.16.3 ] || { echo "rig docker: $1 is not run here" >&2; exit 2; }',
    'shift',
    `cd "$work" && exec ${ JSON.stringify(helm) } "$@"`,
    '',
  ].join('\n');
}

/**
 * A stand-in for helm's two commands publish-local.sh runs, for a machine with no helm: `package` tars the chart, and
 * `repo index` lists every chart tarball with its digest, in helm's layout as far as the scripts read it.
 */
const FAKE_HELM = [
  '#!/bin/bash',
  'set -eu',
  'case "$1" in',
  '  package)',
  '    chart=$2; dest=$4',
  '    name=$(sed -n "s/^name: //p" "$chart/Chart.yaml"); version=$(sed -n "s/^version: //p" "$chart/Chart.yaml")',
  '    mkdir -p "$dest"; tar -czf "$dest/$name-$version.tgz" -C "$(dirname "$chart")" "$(basename "$chart")"',
  '    echo "Successfully packaged chart and saved it to: $dest/$name-$version.tgz" ;;',
  '  repo)',
  '    dir=$3; url=$5',
  '    {',
  '      echo "apiVersion: v1"; echo "entries:"; echo "  dev-extension:"',
  '      for f in $(ls "$dir" | grep "\\.tgz$" | sort -rV); do',
  '        v=${f#dev-extension-}; v=${v%.tgz}',
  '        echo "  - created: \\"$(date -u +%FT%T.%NZ)\\""',
  '        echo "    digest: $(sha256sum "$dir/$f" | cut -d" " -f1)"',
  '        echo "    name: dev-extension"; echo "    urls:"; echo "    - $url/$f"; echo "    version: $v"',
  '      done',
  '      echo "generated: \\"$(date -u +%FT%T.%NZ)\\""',
  '    } > "$dir/index.yaml" ;;',
  '  *) echo "rig helm: $1 is not one of the two commands" >&2; exit 2 ;;',
  'esac',
  '',
].join('\n');

/** A build of `version` as `yarn build-pkg` leaves one, small: the names a real one has, a report.html to be left out. */
export function fakeBuild(dir, version) {
  const files = {
    [`dev-extension-${ version }.umd.min.js`]: `/* ${ version } */ window.x = 1;\n`,
    [`dev-extension-${ version }.umd.min.161.js`]: 'chunk 161\n',
    [`dev-extension-${ version }.umd.min.161.js.map`]: '{}\n',
    [`dev-extension-${ version }.umd.min.strata.js`]: 'strata\n',
    'report.html': '<html>report</html>\n',
    'package.json': `{"name":"dev-extension","version":"${ version }"}\n`,
    'fonts/harness-terminal-400.534b4469.woff2': 'font\n',
    'img/aliyun.d05bff3f.svg': '<svg/>\n',
    'img/aliyun-black.a9967561.svg': '<svg/>\n',
    'img/aliyunecs.b57b715b.svg': '<svg/>\n',
    'img/Zeta.0000.svg': '<svg/>\n',
  };

  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

/**
 * git with none of the machine's own configuration: an experiment workspace sets a global `core.hooksPath` whose
 * commit-msg hook is `#!/usr/bin/env node`, which found these tests' stand-in node first on the PATH and failed every
 * commit (the first Ship's step 4, 2026-11-16). So a scratch HOME (its own empty ~/.gitconfig, which the Job's steps
 * still write with `git config --global`, as in the Job), no inherited GIT_CONFIG_GLOBAL, and no system file. Every
 * repository here is a scratch one, configured by its test.
 */
function gitSealed(env) {
  const sealed = {
    ...process.env, HOME: GIT_HOME, XDG_CONFIG_HOME: path.join(GIT_HOME, '.config'), GIT_CONFIG_NOSYSTEM: '1',
  };

  delete sealed.GIT_CONFIG_GLOBAL;

  return { ...sealed, ...env };
}
const GIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p5b-home-'));

function sh(cwd, script, env = {}) {
  const r = spawnSync('bash', ['-c', script], {
    cwd, env: gitSealed(env), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });

  if (r.status !== 0) {
    throw new Error(`${ script.split('\n')[0] } failed (${ r.status }): ${ (r.stderr || r.stdout || '').slice(-1500) }`);
  }

  return r.stdout;
}

/**
 * A rig: a directory with the stand-ins, and `seed(dir)`, `publish({ script, version, dist, keep })` which runs one
 * copy of publish-local.sh in a throwaway checkout against a bare `origin` holding `charts`, and answers what it
 * printed, the pushed tree (checked out) and the pushed commit.
 */
export function siteRig({ top, chartTemplate, releaseSite, helm = '' }) {
  const bin = path.join(top, 'bin');

  fs.mkdirSync(bin, { recursive: true });
  const helmPath = helm || path.join(bin, 'helm');

  if (!helm) {
    fs.writeFileSync(helmPath, FAKE_HELM, { mode: 0o755 });
  }
  fs.writeFileSync(path.join(bin, 'docker'), dockerShim(helmPath), { mode: 0o755 });
  let n = 0;

  /** A bare repository whose `charts` holds the tree in `from` as one commit (none when `from` is empty). */
  function remote(from) {
    const bare = path.join(top, `remote-${ ++n }.git`);

    sh(top, `git init -q --bare ${ JSON.stringify(bare) }`);
    if (from) {
      const work = path.join(top, `seed-${ n }`);

      fs.mkdirSync(work);
      sh(top, `cp -R ${ JSON.stringify(`${ from }/.`) } ${ JSON.stringify(work) } && rm -rf ${ JSON.stringify(`${ work }/.git`) }`);
      sh(work, [
        'git init -q && git checkout -q -b charts && git add -A',
        'git -c user.name=seed -c user.email=seed@example.invalid commit -q -m seed',
        `git push -q ${ JSON.stringify(bare) } charts:charts`,
      ].join(' && '));
      fs.rmSync(work, { recursive: true, force: true });
    }

    return bare;
  }

  /** publish-local.sh (`script`'s text) for `version`, against `bare`. */
  function publish({
    script, bare, version, dist = '', keep = '',
  }) {
    const root = path.join(top, `root-${ ++n }`);

    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(root, 'pkg', 'dev-extension'), { recursive: true });
    // The one line changed in the copy, the same in every copy: where its docker is.
    const pointed = script.replace(/^DOCKER=\/usr\/bin\/docker$/m, `DOCKER=${ path.join(bin, 'docker') }`);

    if (pointed === script) {
      throw new Error('publish-local.sh no longer sets DOCKER=/usr/bin/docker on a line of its own');
    }
    fs.writeFileSync(path.join(root, 'scripts', 'publish-local.sh'), pointed, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'scripts', 'release-site.sh'), releaseSite, { mode: 0o755 });
    sh(top, `cp -R ${ JSON.stringify(chartTemplate) } ${ JSON.stringify(path.join(root, 'scripts', 'chart-template')) }`);
    fs.writeFileSync(path.join(root, 'pkg', 'dev-extension', 'package.json'), `{\n  "name": "dev-extension",\n  "version": "${ version }"\n}\n`);
    const built = path.join(root, 'dist-pkg', `dev-extension-${ version }`);

    if (dist) {
      sh(top, `mkdir -p ${ JSON.stringify(path.dirname(built)) } && cp -R ${ JSON.stringify(dist) } ${ JSON.stringify(built) }`);
    } else {
      fakeBuild(built, version);
    }
    sh(root, [
      'git init -q',
      'git config user.name "Rig Publisher"',
      'git config user.email rig@example.invalid',
      `git remote add origin ${ JSON.stringify(bare) }`,
    ].join(' && '));
    const printed = sh(root, 'scripts/publish-local.sh', keep ? { KEEP: String(keep) } : {});
    const tree = path.join(top, `pushed-${ n }`);

    fs.mkdirSync(tree);
    sh(top, `git --git-dir=${ JSON.stringify(bare) } archive charts | tar -x -C ${ JSON.stringify(tree) }`);
    const commit = sh(top, `git --git-dir=${ JSON.stringify(bare) } log -1 --format='%P|%an|%ae|%s' charts`).trim();
    const count = Number(sh(top, `git --git-dir=${ JSON.stringify(bare) } rev-list --count charts`).trim());

    fs.rmSync(root, { recursive: true, force: true });

    return {
      printed, tree, commit, count,
    };
  }

  return { remote, publish };
}

// As a program: compare two sites.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'compare') {
  const [, , , a, b, version] = process.argv;
  const diffs = compareSites(a, b, version, { filesAsSet: process.argv.includes('--files-as-set') });

  console.log(diffs.length ? diffs.join('\n') : `the same: ${ siteFiles(a).length } files${ process.argv.includes('--files-as-set') ? ' (each files.txt as a set)' : '' }`);
  process.exit(diffs.length ? 1 : 0);
}

export const SITE_TMP = os.tmpdir();
