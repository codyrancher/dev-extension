// Promoting a release whose bundle names the workspace image (0.3.1014 was the first): the release Job writes the image
// the image Job published into the bundle by digest, `ghcr.io/<owner>/dev-workspace@sha256:<hex>`, and the owner's
// login in it is personal data to the publish guard. Promotion excuses exactly that package by digest, the owner being
// the --github repository's, in the built package only; anything else naming the person is still refused. The owner
// here is a made-up login the guard is told about through a scratch digests file, never a real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  publishGuard, publishGuardUnimage, PUBLISH_ALLOW_IMAGE, PUBLISH_IMAGE_PACKAGE,
} from '../../../scripts/publish-guard.mjs';
import { releaseRunnerImageRepo, RELEASE_RUNNER_IMAGE_PACKAGE, RELEASE_RUNNER_IMAGE_REF } from '../dev-api/release-runner.mjs';
import { entryFor } from './personal-data-guard.mjs';

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(PKG, '..', '..');
const LOGIN = 'zqvorblatt';
const FIRST = 'zqvor';
const REPO = 'Zqvorblatt/dev-extension';
const IMAGE = `ghcr.io/${ LOGIN }/dev-workspace`;
const DIGEST = `sha256:${ '0123456789abcdef'.repeat(4) }`;
// The line 0.3.1014's bundle carries, minified.
const RELEASED = `var WORKSPACE_IMAGE_RELEASED="${ IMAGE }@${ DIGEST }";`;
const BUNDLE = 'dev-extension-9.9.9.umd.min.js';
const HITS = [`dist: ${ BUNDLE }:1: github login`, `dist: ${ BUNDLE }:1: first name`];

/**
 * A checkout's shape in scratch: the guard's script (a copy, with an empty allowlist) beside a package whose guard knows
 * only the made-up login and first name, and a tree, a dist and a chart to check.
 */
function rig() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-image-'));
  const pkg = path.join(scratch, 'pkg', 'dev-extension');
  const salt = 'promote-release-image-test';

  fs.mkdirSync(path.join(scratch, 'scripts'));
  fs.copyFileSync(path.join(ROOT, 'scripts', 'publish-guard.mjs'), path.join(scratch, 'scripts', 'publish-guard.mjs'));
  fs.writeFileSync(path.join(scratch, 'scripts', 'publish-guard-allowlist.json'), '[]\n');
  fs.mkdirSync(path.join(pkg, 'tests'), { recursive: true });
  fs.mkdirSync(path.join(pkg, 'ui-aggregator-api'), { recursive: true });
  fs.symlinkSync(path.join(PKG, 'tests', 'personal-data-guard.mjs'), path.join(pkg, 'tests', 'personal-data-guard.mjs'));
  fs.symlinkSync(path.join(PKG, 'ui-aggregator-api', 'names.mjs'), path.join(pkg, 'ui-aggregator-api', 'names.mjs'));
  fs.writeFileSync(path.join(pkg, 'tests', 'personal-data-digests.json'), JSON.stringify({
    salt, identifiers: [entryFor(LOGIN, salt, { label: 'github login' }), entryFor(FIRST, salt, { label: 'first name' })],
  }));
  const tree = path.join(scratch, 'tree');
  const dist = path.join(scratch, 'dist');
  const chart = path.join(scratch, 'chart', 'dev-extension');
  const archive = path.join(scratch, 'dev-extension-9.9.9.tgz');

  for (const dir of [tree, dist, chart]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(tree, 'a.mjs'), 'export const a = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: tree });
  execFileSync('git', ['add', '-A'], { cwd: tree });
  const write = ({ bundle = RELEASED, values = 'plugin: {}', source = 'export const a = 1;' } = {}) => {
    fs.writeFileSync(path.join(dist, BUNDLE), `${ bundle }\n`);
    fs.writeFileSync(path.join(chart, 'values.yaml'), `${ values }\n`);
    fs.writeFileSync(path.join(tree, 'a.mjs'), `${ source }\n`);
    execFileSync('tar', ['-czf', archive, '-C', path.dirname(chart), 'dev-extension']);
  };
  const run = async(files, allowImage) => {
    write(files);

    return (await publishGuard({
      tree, dist, archives: [archive], pkg, allowlist: [], treeAllowlist: [], vendor: new Set(), allowImage,
    })).lines;
  };

  const cli = (files, ...args) => {
    write(files);

    return spawnSync(process.execPath, [path.join(scratch, 'scripts', 'publish-guard.mjs'), '--dist', dist, ...args], { encoding: 'utf8' });
  };

  return { run, cli, done: () => fs.rmSync(scratch, { recursive: true, force: true }) };
}

test('the image\'s package is the --github owner\'s as the release runner names it, and the guard takes exactly that shape', () => {
  // promote-release.mjs asks the release runner, which names the package the image Job publishes to.
  assert.equal(releaseRunnerImageRepo(REPO), IMAGE, 'lower case, as ghcr.io names it');
  assert.equal(releaseRunnerImageRepo('acme-co/x'), 'ghcr.io/acme-co/dev-workspace');
  assert.equal(RELEASE_RUNNER_IMAGE_PACKAGE, PUBLISH_IMAGE_PACKAGE);
  assert.ok(RELEASE_RUNNER_IMAGE_REF.test(`${ IMAGE }@${ DIGEST }`), 'the line below is the shape the release Job writes');
  for (const owner of ['a', 'acme-co', 'a'.repeat(39), '0x']) {
    assert.ok(PUBLISH_ALLOW_IMAGE.test(releaseRunnerImageRepo(`${ owner }/x`)), owner);
  }
  assert.ok(PUBLISH_ALLOW_IMAGE.test(IMAGE));
  for (const not of [`${ IMAGE }:latest`, `${ IMAGE }@${ DIGEST }`, `ghcr.io/${ LOGIN }/other`, `docker.io/${ LOGIN }/dev-workspace`, `ghcr.io/Zqvorblatt/dev-workspace`]) {
    assert.ok(!PUBLISH_ALLOW_IMAGE.test(not), not);
  }
});

test('0.3.1014\'s line: refused without the image, and passes with exactly its package', async() => {
  const { run, done } = rig();

  try {
    assert.deepEqual(await run({}, ''), HITS, 'the refusal 0.3.1014 met');
    assert.deepEqual(await run({}, releaseRunnerImageRepo(REPO)), [], 'the released image, by digest, is excused');
    assert.deepEqual(await run({ bundle: `${ RELEASED }\nvar b=1;` }, IMAGE), []);
  } finally {
    done();
  }
});

test('another owner\'s package, or the login anywhere else, is still refused', async() => {
  const { run, done } = rig();
  const at = (line) => HITS.map((h) => h.replace(':1:', `:${ line }:`));

  try {
    assert.deepEqual(await run({}, 'ghcr.io/acme-co/dev-workspace'), HITS, 'a different owner excuses nothing of this one');
    assert.deepEqual(await run({ bundle: `${ RELEASED }\nvar who="${ LOGIN }";` }, IMAGE), at(2), 'the login on another line');
    assert.deepEqual(await run({ bundle: `${ RELEASED }var who="${ LOGIN }";` }, IMAGE), HITS, 'the login on the same line');
    assert.deepEqual(await run({ bundle: `var me="${ FIRST }";${ RELEASED }` }, IMAGE), [HITS[1]], 'the first name beside it');
    for (const bundle of [
      `var t="${ IMAGE }:latest";`, // a tag, not the digest
      `var o="ghcr.io/${ LOGIN }/other@${ DIGEST }";`, // another of the owner's packages
      `var u="https://example.org/${ IMAGE }@${ DIGEST }";`, // inside a longer address
      `var p="xghcr.io/${ LOGIN }/dev-workspace@${ DIGEST }";`, // inside a longer name
      `var l="${ IMAGE }@${ DIGEST }0";`, // a longer digest
      `var c="${ IMAGE }@${ DIGEST.toUpperCase().replace('SHA256', 'sha256') }";`, // not a ghcr.io digest
    ]) {
      assert.deepEqual(await run({ bundle }, IMAGE), HITS, bundle);
    }
  } finally {
    done();
  }
});

test('the image is excused in the built package only: in the chart or the tree it is still a hit', async() => {
  const { run, done } = rig();

  try {
    const chart = await run({ bundle: 'var a=1;', values: `image: ${ IMAGE }@${ DIGEST }` }, IMAGE);

    assert.deepEqual(chart, ['archive dev-extension-9.9.9.tgz: dev-extension-<v>.tgz:dev-extension/values.yaml:1: github login', 'archive dev-extension-9.9.9.tgz: dev-extension-<v>.tgz:dev-extension/values.yaml:1: first name']);
    const tree = await run({ bundle: 'var a=1;', source: `export const WORKSPACE_IMAGE_RELEASED = '${ IMAGE }@${ DIGEST }';` }, IMAGE);

    assert.ok(tree.length > 0 && tree.every((l) => l.startsWith('tree: a.mjs:1:')), tree.join('\n'));
  } finally {
    done();
  }
});

test('the blanking keeps lines and lengths, and does nothing for a value of any other shape', () => {
  const text = `a\n${ RELEASED }\nb`;
  const out = publishGuardUnimage(text, IMAGE);

  assert.equal(out.length, text.length);
  assert.equal(out.split('\n').length, 3);
  assert.equal(out, `a\nvar WORKSPACE_IMAGE_RELEASED="${ '#'.repeat(`${ IMAGE }@${ DIGEST }`.length) }";\nb`);
  assert.equal(publishGuardUnimage(text, ''), text);
  const other = `x="ghcr.io/${ LOGIN }/other@${ DIGEST }"`;

  assert.equal(publishGuardUnimage(other, `ghcr.io/${ LOGIN }/other`), other, 'only the dev-workspace package');
});

test('the command line takes --allow-image only in its one shape, and excuses what it names', () => {
  const { cli, done } = rig();

  try {
    const refused = cli({});

    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, `${ HITS.join('\n') }\npublish guard: 2 hit(s); nothing may be published\n`);
    const taken = cli({}, '--allow-image', IMAGE);

    assert.equal(taken.status, 0, taken.stdout + taken.stderr);
    assert.equal(taken.stdout, 'publish guard: no hits\n');
    assert.equal(cli({}, '--allow-image', 'ghcr.io/acme-co/dev-workspace').status, 1, 'another owner\'s');
    for (const bad of ['ghcr.io/Zqvorblatt/dev-workspace', `ghcr.io/${ LOGIN }/other`, `${ IMAGE }@${ DIGEST }`, `ghcr.io/${ LOGIN }`, '']) {
      const out = cli({}, '--allow-image', bad);

      assert.equal(out.status, 2, bad);
      assert.match(out.stderr, /publish-guard: unknown argument --allow-image/);
    }
  } finally {
    done();
  }
});

/** release-site.sh's first guard step, run with a stand-in `node` that records its arguments and answers `status`. */
function guardStep(env, status = 0) {
  const site = fs.readFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), 'utf8');
  const from = site.indexOf('case "$REPO_URL" in\n  https://*)\n    command -v node');
  const step = site.slice(from, site.indexOf('\nesac\n', from) + 6);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'promote-image-site-'));
  const args = path.join(scratch, 'args');

  try {
    fs.mkdirSync(path.join(scratch, 'bin'));
    fs.writeFileSync(path.join(scratch, 'bin', 'node'), `#!/bin/sh\nprintf '%s\\n' "$@" > ${ JSON.stringify(args) }\nexit ${ status }\n`, { mode: 0o755 });
    const out = spawnSync('bash', ['-c', `set -euo pipefail\n${ step }\necho laid out`], {
      encoding: 'utf8',
      env:      {
        PATH: `${ path.join(scratch, 'bin') }:/usr/bin:/bin`, REPO_URL: 'https://charts.example.org', PLUGIN_URL: 'https://plugin.example.org', ROOT: '/r', PKG: 'dev-extension', V: '9.9.9', SITE: path.join(scratch, 'site'), EXT: path.join(scratch, 'ext'), ...env,
      },
    });

    return { ...out, args: fs.existsSync(args) ? fs.readFileSync(args, 'utf8').split('\n').filter(Boolean) : [] };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

test('release-site.sh hands ALLOW_IMAGE to the guard\'s tree, build and chart step, and still stops when the guard refuses', () => {
  const given = guardStep({ ALLOW_IMAGE: IMAGE, DEFAULT_SKILLS_REPO: 'acme-co/skills' });

  assert.equal(given.status, 0, given.stderr);
  assert.match(given.stdout, /laid out/);
  assert.equal(given.args[given.args.indexOf('--allow-image') + 1], IMAGE);
  assert.equal(given.args.filter((a) => a === '--allow-image').length, 1);
  assert.equal(given.args[given.args.indexOf('--allow-value') + 1], 'acme-co/skills');
  assert.ok(given.args.includes('--dist'));
  const unset = guardStep({});

  assert.equal(unset.status, 0, unset.stderr);
  assert.ok(!unset.args.includes('--allow-image') && !unset.args.includes(''), 'unset: no flag and no empty argument');
  const refused = guardStep({ ALLOW_IMAGE: IMAGE }, 1);

  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /refused: the publish guard found hits; 9\.9\.9 is not laid out/);
  assert.doesNotMatch(refused.stdout, /laid out/);
});

test('promote-release.mjs names the image from --github, and nothing from --url', () => {
  const script = fs.readFileSync(path.join(ROOT, 'scripts', 'promote-release.mjs'), 'utf8');
  const env = script.slice(script.indexOf('GUARD_TREE: ROOT'), script.indexOf('CHART_README: readme'));

  assert.match(script, /^import \{ releaseRunnerImageRepo \} from '\.\.\/pkg\/dev-extension\/dev-api\/release-runner\.mjs';$/m);
  assert.match(env, /\n\s+ALLOW_IMAGE: github \? releaseRunnerImageRepo\(github\) : '',\n/);
  assert.match(script, /const github = String\(args\.github === true \? '' : \(args\.github \|\| ''\)\);/);
  // What the guide's block reads to know the promotion went through.
  assert.match(script, /fs\.writeFileSync\(path\.join\(path\.dirname\(site\), 'promotion\.json'\), JSON\.stringify\(\{ version, state, why, at: new Date\(\)\.toISOString\(\) \}, null, 1\)\);/);
  assert.ok(JSON.stringify({ version: 'v', state: 'promoted', why: '', at: 't' }, null, 1).includes('"state": "promoted"'));
});

test('the guide\'s promotion block stops at its first failure, and pushes nothing unless the promotion went through', () => {
  const guide = fs.readFileSync(path.join(PKG, 'CLAUDE.md'), 'utf8');
  const block = /\n```bash\ncd \/workspaces\/lte-live\/dashboard && \/workspaces\/lte-live\/bin\/dev-shell '\nset -e\nV=<version>\n[\s\S]*?\n'\n```/.exec(guide)?.[0] || '';
  const at = (s) => block.indexOf(s);
  const promote = 'node scripts/promote-release.mjs --version "$V" --site "$SITE" --plugin-site "$PSITE" --github "$PUB" ';
  const check = 'grep -q "\\"state\\": \\"promoted\\"" "$W/promotion.json"\n';

  assert.ok(block, 'the promotion block');
  assert.ok(at('\nset -o pipefail\n') > 0 && at('\nset -o pipefail\n') < at(' | '), 'pipefail before the first pipe');
  assert.ok(block.includes('W=$(mktemp -d); SITE=$W/charts; PSITE=$W/plugin\n'), 'promotion.json is written beside --site: $W');
  assert.ok(at(promote) > 0);
  assert.equal(at(check), block.indexOf('\n', at(promote)) + 1, 'checked on the line after the promotion');
  assert.ok(at(check) < at('plugin:plugin\n') && at(check) < at('charts:charts\n'));
  assert.doesNotMatch(block, /\|\s*(tail|head)\b/, 'nothing piped through tail or head, which hides a failure');
  assert.match(guide, /piped through `tail` or `head`, a refused promotion once went on to\nboth pushes/);
});
