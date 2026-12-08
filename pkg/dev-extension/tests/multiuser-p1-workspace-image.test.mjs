// Multi-user P1.12a: the workspace image's description (workspace-image.mjs) and its build script
// (scripts/workspace-image.sh). What is pinned here:
//   - every download is pinned by digest or sha256: the base, gh, kubectl, and crane;
//   - the packages are lte.ts's TOOLBELT plus tmux, kubectl is the version terminal-tools.sh installs, and the base is
//     the release runner's;
//   - the hash is stable and changes with anything that changes the layer;
//   - gh (at /usr/bin/gh), kubectl, git's three binaries and python3's real binary are root:root 0711, so every process that holds a credential is
//     non-dumpable (decision 9, spec S20);
//   - the script never pushes unless WORKSPACE_IMAGE_DECISION=8a (decision 8 is the person's), and refuses before it
//     downloads or installs anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  WORKSPACE_IMAGE_BASE, WORKSPACE_IMAGE_PACKAGES, WORKSPACE_IMAGE_GH, WORKSPACE_IMAGE_KUBECTL, WORKSPACE_IMAGE_CRANE,
  WORKSPACE_IMAGE_SECRET_BINARY_MODE, WORKSPACE_IMAGE_GIT_PATHS, WORKSPACE_IMAGE_PYTHON, WORKSPACE_IMAGE_ASSERTED, WORKSPACE_IMAGE_BASE_NODE, WORKSPACE_IMAGE_BASE_DEBIAN,
  workspaceImageSpec, workspaceImageHash, workspaceImageLocalRef,
} from '../workspace-image.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.join(here, '..');
const script = path.join(ext, '..', '..', 'scripts', 'workspace-image.sh');
const read = (f) => fs.readFileSync(path.join(ext, f), 'utf8');
const SHA256 = /^[0-9a-f]{64}$/;

test('the base is the release runner\'s node image, pinned by digest, and the build checks it is in that base', () => {
  assert.match(WORKSPACE_IMAGE_BASE, /^node:[0-9.]+-[a-z]+@sha256:[0-9a-f]{64}$/);
  const runner = /node:\s*'(node:[^']+)'/.exec(read('dev-api/release-runner.mjs'))?.[1];

  assert.equal(WORKSPACE_IMAGE_BASE, runner, 'the same base the release runner builds with');
  assert.equal(`v${ /^node:([0-9.]+)-/.exec(WORKSPACE_IMAGE_BASE)[1] }`, WORKSPACE_IMAGE_BASE_NODE);
  assert.equal(/-([a-z]+)@/.exec(WORKSPACE_IMAGE_BASE)[1], WORKSPACE_IMAGE_BASE_DEBIAN);
});

test('the packages are lte.ts TOOLBELT plus tmux, and python3 is asserted from the base', () => {
  const toolbelt = /const TOOLBELT = '([^']+)'/.exec(read('lte.ts'))?.[1];

  assert.ok(toolbelt, 'lte.ts still has TOOLBELT');
  assert.deepEqual(WORKSPACE_IMAGE_PACKAGES.filter((p) => p !== 'tmux'), toolbelt.split(/\s+/));
  assert.ok(WORKSPACE_IMAGE_PACKAGES.includes('tmux'));
  assert.deepEqual(WORKSPACE_IMAGE_ASSERTED, ['python3']);
  for (const p of WORKSPACE_IMAGE_PACKAGES) {
    assert.match(p, /^[a-z0-9][a-z0-9.+-]*$/, `${ p } is a plain package name`);
  }
});

test('gh, kubectl and crane are pinned by version and sha256, each URL naming its version', () => {
  for (const [what, pin] of Object.entries({ gh: WORKSPACE_IMAGE_GH, kubectl: WORKSPACE_IMAGE_KUBECTL, crane: WORKSPACE_IMAGE_CRANE })) {
    assert.match(pin.sha256, SHA256, `${ what }'s sha256`);
    assert.match(pin.url, /^https:\/\//, `${ what } over https`);
    assert.ok(pin.url.includes(pin.version), `${ what }'s URL names ${ pin.version }`);
  }
  assert.match(WORKSPACE_IMAGE_GH.url, /^https:\/\/cli\.github\.com\/packages\/pool\//, 'gh from GitHub\'s own apt pool');
  assert.match(WORKSPACE_IMAGE_KUBECTL.url, /^https:\/\/dl\.k8s\.io\/release\//);
  assert.match(WORKSPACE_IMAGE_CRANE.url, /^https:\/\/github\.com\/google\/go-containerregistry\/releases\/download\//);
  const tools = fs.readFileSync(path.join(ext, 'seed', 'terminal-tools.sh'), 'utf8');

  assert.ok(tools.includes(WORKSPACE_IMAGE_KUBECTL.url), 'the kubectl terminal-tools.sh would install, so a pod finds the same one');
});

test('gh and kubectl are installed root:root 0711, and the script checks it before packing', () => {
  assert.equal(WORKSPACE_IMAGE_SECRET_BINARY_MODE, '0711');
  const sh = fs.readFileSync(script, 'utf8');

  assert.match(sh, /install -o root -g root -m "\$MODE_SECRET" "\$WORK\/kubectl" "\$KUBECTL_PATH"/);
  assert.match(sh, /chown root:root "\$GH_PATH"/);
  assert.match(sh, /chmod "\$MODE_SECRET" "\$GH_PATH"/);
  assert.match(sh, /stat -c '%a %U %G' "\$GH_PATH"\)" = "\$\{MODE_SECRET#0\} root root"/);
  assert.match(sh, /stat -c '%a %U %G' "\$KUBECTL_PATH"\)" = "\$\{MODE_SECRET#0\} root root"/);
});

test('git joins them: its three real binaries are root:root 0711 too, set, checked and packed', () => {
  // git and git-core/git are two copies of one program, and git-remote-http is what sends the token over https; the
  // credential-store/-cache and -https names are symlinks to them and take their mode.
  assert.deepEqual(WORKSPACE_IMAGE_GIT_PATHS, ['/usr/bin/git', '/usr/lib/git-core/git', '/usr/lib/git-core/git-remote-http']);
  assert.deepEqual(workspaceImageSpec().git, WORKSPACE_IMAGE_GIT_PATHS);
  const sh = fs.readFileSync(script, 'utf8');

  assert.match(sh, /GIT_PATHS: s\.git\.join\(" "\)/, 'the script takes the paths from the module');
  const set = sh.indexOf('for g in $GIT_PATHS; do\n  [ -f "$g" ] && [ ! -L "$g" ]');
  const check = sh.indexOf(`[ "$(stat -c '%a %U %G' "$g")" = "\${MODE_SECRET#0} root root" ]`);
  const pack = sh.indexOf('for g in $GIT_PATHS; do echo "$g"; done');

  assert.ok(set > 0 && check > set && pack > check, 'set, then checked, then listed for the layer');
  assert.match(sh.slice(set, check), /chown root:root "\$g"\n {2}chmod "\$MODE_SECRET" "\$g"/);
});

test('python3 is execute-only by its real file, the name everyone calls kept, and uid 1000 can still run it', () => {
  assert.deepEqual(WORKSPACE_IMAGE_PYTHON, { name: '/usr/bin/python3', path: '/usr/bin/python3.11' });
  assert.deepEqual(workspaceImageSpec().python, WORKSPACE_IMAGE_PYTHON);
  const sh = fs.readFileSync(script, 'utf8');
  const resolved = sh.indexOf('[ "$(readlink -f "$PYTHON_NAME")" = "$PYTHON_PATH" ]');
  const set = sh.indexOf('chmod "$MODE_SECRET" "$PYTHON_PATH"');
  const check = sh.indexOf(`[ "$(stat -c '%a %U %G' "$PYTHON_PATH")" = "\${MODE_SECRET#0} root root" ]`);
  const runs = sh.indexOf('setpriv --reuid=1000 --regid=1000 --clear-groups env HOME=/tmp/uid1000 $run');
  const pack = sh.indexOf('  echo "$PYTHON_PATH"');

  assert.ok(resolved > 0 && set > resolved && check > set && runs > check && pack > runs, 'resolved, set, checked, run as uid 1000, packed');
  assert.match(sh, /chown root:root "\$PYTHON_PATH"/);
  assert.doesNotMatch(sh, /chmod [^\n]*"\$PYTHON_NAME"/, 'the symlink is left alone');
  assert.match(sh, /for run in "\$PYTHON_NAME -c pass" "\$GH_PATH --version" "\$KUBECTL_PATH version --client" "git --version"/);
});

test('gh is at /usr/bin/gh, execute-only', () => {
  assert.equal(WORKSPACE_IMAGE_GH.path, '/usr/bin/gh');
  assert.equal(workspaceImageSpec().gh.path, '/usr/bin/gh');
  assert.equal(workspaceImageSpec().mode, '0711');
});

test('the layer names each file once, by its real directory, so a merged-/usr name is not packed as a hardlink', () => {
  // On the test node the first build's /bin/ip and /usr/bin/ip, one inode, became a hardlink to itself in containerd.
  const sh = fs.readFileSync(script, 'utf8');
  const resolve = sh.indexOf('d=$(cd "$(dirname "$f")" && pwd -P)');
  const unique = sh.indexOf('done | sort -u | grep -v "^${MARK#/}$" > "$WORK/files"');

  assert.ok(resolve > 0 && unique > resolve, 'each path is resolved, then the list is made unique');
  assert.ok(unique < sh.indexOf('tar -C / --no-recursion'), 'before tar reads it');
});

test('every download in the script is checked by sha256 before it is used', () => {
  const sh = fs.readFileSync(script, 'utf8');

  for (const [file, sha] of [['gh.deb', 'GH_SHA'], ['kubectl', 'KUBECTL_SHA'], ['crane.tgz', 'CRANE_SHA']]) {
    const fetched = sh.indexOf(`-o "$WORK/${ file }"`);
    const checked = sh.indexOf(`echo "$${ sha }  $WORK/${ file }" | sha256sum -c`);

    assert.ok(fetched > 0 && checked > fetched, `${ file } is fetched, then checked`);
  }
  assert.equal((sh.match(/curl /g) || []).length, 3, 'nothing else is downloaded');
  assert.doesNotMatch(sh, /crane\S* (push|copy|cp) /, 'crane only appends');
});

test('the hash is stable, and changes with anything that changes the layer', async() => {
  const one = await workspaceImageHash();

  assert.match(one, SHA256);
  assert.equal(await workspaceImageHash(), one);
  assert.equal(await workspaceImageHash(workspaceImageSpec()), one);
  const changed = [
    (s) => ({ ...s, base: s.base.replace(/.$/, (c) => (c === '0' ? '1' : '0')) }),
    (s) => ({ ...s, packages: [...s.packages, 'vim'] }),
    (s) => ({ ...s, packages: s.packages.slice(1) }),
    (s) => ({ ...s, gh: { ...s.gh, version: '9.9.9' } }),
    (s) => ({ ...s, gh: { ...s.gh, sha256: '0'.repeat(64) } }),
    (s) => ({ ...s, kubectl: { ...s.kubectl, sha256: '0'.repeat(64) } }),
    (s) => ({ ...s, kubectl: { ...s.kubectl, path: '/usr/bin/kubectl' } }),
    (s) => ({ ...s, mode: '0755' }),
    (s) => ({ ...s, git: s.git.slice(1) }),
    (s) => ({ ...s, python: { ...s.python, path: '/usr/bin/python3.12' } }),
    (s) => ({ ...s, platform: 'linux/arm64' }),
    (s) => ({ ...s, asserted: [] }),
  ];
  const seen = new Set([one]);

  for (const change of changed) {
    const h = await workspaceImageHash(change(workspaceImageSpec()));

    assert.ok(!seen.has(h), `${ change } changes the hash`);
    seen.add(h);
  }
  assert.equal(workspaceImageLocalRef(one), `dev-extension.local/workspace:${ one.slice(0, 16) }`);
});

test('the module is page-importable: no import, no import.meta, no node globals', () => {
  const src = read('workspace-image.mjs');

  assert.doesNotMatch(src, /^\s*import\s/m);
  assert.doesNotMatch(src, /import\.meta|__dirname|__filename|process\.|require\(/);
  for (const name of src.matchAll(/^export (?:const|function|async function) (\w+)/gm)) {
    assert.match(name[1], /^(workspaceImage|WORKSPACE_IMAGE_)/, `${ name[1] } carries the prefix`);
  }
});

function run(args, env = {}) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-image-'));
  const marker = path.join(bin, 'called');

  // Anything the script could reach for to build or push records that it was called, and fails.
  for (const tool of ['curl', 'apt-get', 'crane', 'dpkg', 'tar', 'install']) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho ${ tool } >> '${ marker }'\nexit 97\n`, { mode: 0o755 });
  }
  const r = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env:      {
      PATH: `${ bin }:${ process.env.PATH }`, HOME: bin, WORK: path.join(bin, 'work'), ...env,
    },
  });
  const called = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim() : '';

  fs.rmSync(bin, { recursive: true, force: true });

  return { ...r, called };
}

test('--push refuses without WORKSPACE_IMAGE_DECISION=8a, before anything runs', () => {
  for (const env of [{}, { WORKSPACE_IMAGE_DECISION: '' }, { WORKSPACE_IMAGE_DECISION: '8b' }, { WORKSPACE_IMAGE_DECISION: 'yes' }]) {
    const r = run(['--push', 'registry.invalid/workspace:test'], env);

    assert.equal(r.status, 1, JSON.stringify(env));
    assert.match(r.stderr, /refused: pushing is decision 8 \(a\), the person's/);
    assert.equal(r.called, '', 'nothing downloaded, installed or pushed');
  }
});

test('no other mode, and no extra argument, is accepted', () => {
  for (const args of [[], ['--tarball'], ['--push'], ['--load', 'x'], ['--tarball', '/tmp/x.tar', 'extra']]) {
    const r = run(args, { WORKSPACE_IMAGE_DECISION: '8a' });

    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.called, '');
  }
});

test('the only push is behind the decision, and --tarball writes a file', () => {
  const sh = fs.readFileSync(script, 'utf8');
  const gate = sh.indexOf('[ "${WORKSPACE_IMAGE_DECISION:-}" = 8a ]');
  const appends = [...sh.matchAll(/"\$WORK\/crane" append [^\n]+/g)].map((m) => m[0]);

  assert.ok(gate > 0);
  assert.equal(appends.length, 2);
  assert.ok(appends.some((a) => a.includes(' -o "$OUT"')), 'the tarball mode writes to the file named');
  assert.equal(appends.filter((a) => !a.includes(' -o ')).length, 1, 'one append pushes, the --push branch\'s');
  assert.match(sh, /if \[ "\$MODE" = --tarball \]; then\n[^\n]*\n[^\n]*-o "\$OUT"/);
});

test('as non-root, --tarball refuses before anything runs', { skip: process.getuid?.() === 0 && 'running as root' }, () => {
  const r = run(['--tarball', path.join(os.tmpdir(), 'never.tar')]);

  assert.equal(r.status, 1);
  assert.match(r.stderr, /refused: run it as root/);
  assert.equal(r.called, '');
});
