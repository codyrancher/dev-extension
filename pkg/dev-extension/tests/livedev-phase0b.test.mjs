// Live dev, Phase 0b (agents/docs/live-dev/plan.md, "Phase 0, as built"): a workspace on a private repository
// clones, with no change to the workspace App, and a conversation in a dev-extension-priv checkout reads
// the package's CLAUDE.md from the start.
//
// What is pinned here:
//   - the two files dev-api writes into a new tree before the Installation exists - the credential
//     helper and the ~/.gitconfig naming it - by name, owner, mode and content, which is prepare's
//     byte for byte; only for the workspace Apps labelled for the helper; never into a tree that is
//     there already; taken away again when the Installation is refused;
//   - no token anywhere in what is written, and none read to write it;
//   - prepare afterwards: the same files and the same git configuration as on a tree it laid out alone,
//     however many times it runs;
//   - the workspace App unchanged: its render fingerprint for the Installations on the cluster is the
//     stamp they carry, so no workspace's Bundle is rendered again and no pod restarts;
//   - the helper's mint asked again through a RoleBinding the authorizer has not seen yet;
//   - the repository's root CLAUDE.md importing the package's, which nothing in a workspace writes over;
//   - dev-api's size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  credentialScript, credentialHelperSource, credentialEarlyWanted, credentialEarlyFiles, credentialGitconfig, credentialLayEarly,
  CREDENTIAL_EARLY_APPS, CREDENTIAL_TREE_UID, CREDENTIAL_HELPER_LABEL, CREDENTIAL_HELPER_VALUE, CREDENTIAL_HELPER_NAME,
} from '../workspace-credential.mjs';
import { nodeScript, checkoutScript, workspaceTree } from '../workspace-provision.mjs';
import { identityLabels } from '../workspace-identity.mjs';
import { renderFingerprint, RENDER_VERSION } from '../dev-api/render-bundles.mjs';
import { EXT_SERVICES_URL } from '../dev-api/external-services.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { livedevP0bShare, LIVEDEV_P0B_SCATTERED, LIVEDEV_P0A_DEV_API } from './livedev-p0b-share.mjs';
import { livedevP1Share, LIVEDEV_P1_SCATTERED } from './livedev-p1-share.mjs';
import { livedevP3Share, LIVEDEV_P3_SCATTERED } from './livedev-p3-share.mjs';
import { livedevP5aShare, LIVEDEV_P5A_SCATTERED } from './livedev-p5a-share.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { afterP5bShare, AFTER_P5B_SCATTERED } from './after-p5b-share.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const REPO = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const AS_ROOT = process.getuid?.() === 0;
const LABELLED = { [CREDENTIAL_HELPER_LABEL]: CREDENTIAL_HELPER_VALUE };
/** Spelled so a search finds it: a token the process could see while it wrote, which must be nowhere in what it wrote. */
const SEEN_TOKEN = 'ghp_PHASE0B_DO_NOT_WRITE_000001';

/** One top-level function of server.mjs, from its first line to the `}` that closes it. */
function slice(head) {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `server.mjs has ${ head }`);

  return server.slice(start, server.indexOf('\n}\n', start) + 2);
}

function built(stubs, code, name) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ name };`)(...names.map((n) => stubs[n]));
}

/** A command, its input given and a child that does not read it tolerated. */
function run(cmd, args, { input = '', env = {} } = {}) {
  return new Promise((resolve, reject) => {
    // Without the proof a dev-shell command carries (multi-user phase 1): with it, the helper asks that command's broker.
    const outer = { ...process.env };

    delete outer.DEV_PROOF;
    delete outer.DEV_PROOF_API;
    const child = spawn(cmd, args, { env: { ...outer, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];

    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Every path under `dir`, relative, directories ending in `/`, with its mode and owner. */
function listing(dir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const sub = rel ? `${ rel }/${ entry.name }` : entry.name;
      const st = fs.lstatSync(path.join(dir, sub));

      out.push({
        path: entry.isDirectory() ? `${ sub }/` : sub, mode: (st.mode & 0o7777).toString(8), uid: st.uid, gid: st.gid, link: entry.isSymbolicLink(),
      });
      if (entry.isDirectory()) {
        walk(sub);
      }
    }
  };

  walk('');

  return out;
}

const scratch = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `p0b-${ tag }-`));
/** credentialLayEarly, giving the files to this process's user where it may not give them to the pane's. */
const lay = (o) => credentialLayEarly({ ...o, ...(AS_ROOT ? {} : { uid: process.getuid(), gid: process.getgid() }) });

// ── What dev-api writes, and for whom ───────────────────────────────────────────────────────────

test('dev-api writes the helper and the config naming it into a new tree: two files, the pane\'s user\'s, prepare\'s modes', async() => {
  const root = scratch('root');

  try {
    assert.equal(await lay({
      fs, path, root, workspace: 'lte-dx-p0-check', service: EXT_SERVICES_URL,
    }), 'laid');
    const owner = AS_ROOT ? CREDENTIAL_TREE_UID : process.getuid();

    assert.deepEqual(listing(root).map(({ path: p, mode }) => [p, mode]), [
      ['lte-dx-p0-check/', '755'],
      ['lte-dx-p0-check/.home/', '755'],
      ['lte-dx-p0-check/.home/.gitconfig', '644'],
      ['lte-dx-p0-check/bin/', '755'],
      [`lte-dx-p0-check/bin/${ CREDENTIAL_HELPER_NAME }`, '755'],
    ], 'the tree, its two directories and its two files; nothing else');
    if (AS_ROOT) {
      for (const entry of listing(root)) {
        assert.deepEqual([entry.uid, entry.gid, entry.link], [owner, owner, false], `${ entry.path } is the pane's user's, and no link`);
      }
    }
    const tree = path.join(root, 'lte-dx-p0-check');

    // Where the pod sees it: /workspaces/<name>, which is not where dev-api mounts it.
    assert.equal(fs.readFileSync(path.join(tree, '.home', '.gitconfig'), 'utf8'),
      `[credential "https://github.com"]\n\thelper = \n\thelper = /workspaces/lte-dx-p0-check/bin/${ CREDENTIAL_HELPER_NAME }\n`);
    assert.equal(workspaceTree('lte-dx-p0-check'), '/workspaces/lte-dx-p0-check');
    assert.equal(fs.readFileSync(path.join(tree, 'bin', CREDENTIAL_HELPER_NAME), 'utf8'), `${ credentialHelperSource({ service: EXT_SERVICES_URL }) }\n`);
    assert.match(fs.readFileSync(path.join(tree, 'bin', CREDENTIAL_HELPER_NAME), 'utf8'), /\("http:\/\/external-services-api\.dev-system\.svc:8080", "", "\/var\/run\/secrets\/kubernetes\.io\/serviceaccount"\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('what dev-api writes is what prepare writes, byte for byte and mode for mode', async() => {
  const root = scratch('same');

  try {
    // prepare's own script, run for real on a tree it has to itself.
    const alone = path.join(root, 'alone');

    fs.mkdirSync(path.join(alone, '.home'), { recursive: true });
    const laid = await run('bash', ['-c', nodeScript(alone, credentialScript({ service: EXT_SERVICES_URL }))], { env: { PATH: process.env.PATH } });

    assert.equal(laid.code, 0, laid.stderr);
    assert.match(laid.stdout, /CREDENTIAL-OK/);
    // dev-api's, for a tree the pod would see at the same path.
    const files = credentialEarlyFiles({ tree: alone, service: EXT_SERVICES_URL });

    assert.deepEqual(files.map((f) => f.path), [`bin/${ CREDENTIAL_HELPER_NAME }`, '.home/.gitconfig']);
    for (const file of files) {
      const there = path.join(alone, file.path);

      assert.equal(fs.readFileSync(there, 'utf8'), file.text, `${ file.path }: the same bytes`);
      assert.equal(fs.statSync(there).mode & 0o7777, file.mode, `${ file.path }: the same mode`);
    }
    assert.equal(credentialGitconfig('/x/bin/h'), '[credential "https://github.com"]\n\thelper = \n\thelper = /x/bin/h\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('only a new tree: one that is there is left as it is, a name that is not a tree is refused, and a failure takes back what it made', async() => {
  const root = scratch('guard');

  try {
    fs.mkdirSync(path.join(root, 'lte-there', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(root, 'lte-there', 'bin', 'note'), 'mine\n');
    const before = JSON.stringify(listing(root));

    assert.equal(await lay({
      fs, path, root, workspace: 'lte-there', service: EXT_SERVICES_URL,
    }), 'exists');
    assert.equal(JSON.stringify(listing(root)), before, 'nothing written into a tree that was there');
    for (const workspace of ['', '.', '..', '.shared', 'a/b', '../escape']) {
      await assert.rejects(lay({
        fs, path, root, workspace, service: EXT_SERVICES_URL,
      }), /is not a workspace's tree/, JSON.stringify(workspace));
    }
    assert.equal(JSON.stringify(listing(root)), before);

    // The disk failing halfway: the error is said, and the half-made tree is gone.
    const failing = {
      promises: {
        ...fs.promises,
        chown: async() => {
          throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
        },
      },
    };

    await assert.rejects(lay({
      fs: failing, path, root, workspace: 'lte-half', service: EXT_SERVICES_URL,
    }), /EPERM/);
    assert.equal(fs.existsSync(path.join(root, 'lte-half')), false, 'what it made is taken back');
    // No disk at all: said, and nothing made.
    await assert.rejects(lay({
      fs, path, root: path.join(root, 'missing'), workspace: 'lte-x', service: EXT_SERVICES_URL,
    }), /ENOENT/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('who gets it: the two workspace Apps, labelled for the helper; a preview, a Rancher or an unlabelled workspace does not', () => {
  assert.deepEqual(CREDENTIAL_EARLY_APPS, ['lte-workspace', 'rancher-dev']);
  assert.equal(credentialEarlyWanted({ app: 'lte-workspace', labels: LABELLED }), true);
  assert.equal(credentialEarlyWanted({ app: 'rancher-dev', labels: LABELLED }), true);
  for (const app of ['dashboard-preview', 'rancher-single', 'rancher-share', 'rancher-master', '']) {
    assert.equal(credentialEarlyWanted({ app, labels: LABELLED }), false, app);
  }
  assert.equal(credentialEarlyWanted({ app: 'lte-workspace', labels: {} }), false, 'made before B3: no helper');
  assert.equal(credentialEarlyWanted({ app: 'lte-workspace', labels: null }), false);

  // Both Apps clone as that user with the HOME the config is written in, under /workspaces/<name>.
  for (const file of ['lte.ts', 'apps.ts']) {
    const text = read(file);

    assert.match(text, /'WS=\/workspaces\/\$\{install\}',\n\s+'SHARED=\/workspaces\/\.shared',\n\s+'export HOME=\$WS\/\.home',/, file);
    assert.match(text, /exec setpriv --reuid=1000 --regid=1000 --init-groups \/bin\/sh -c/, file);
    assert.match(text, /git ls-remote --symref origin HEAD/, file);
  }
});

/** wsMakeInstallation from server.mjs, with what it calls recorded in order. */
function making({ early = 'laid', refuse = null } = {}) {
  const calls = [];
  const stubs = {
    apps:                    async() => [{ id: 'lte-workspace' }, { id: 'rancher-dev' }, { id: 'dashboard-preview' }],
    ownWorkspaces:           () => [],
    identityLabels,
    LABEL_WORKSPACE:         'dev.rancher.io/workspace',
    LABEL_APP:               'dev.rancher.io/app',
    LABEL_CLUSTER:           'dev.rancher.io/cluster',
    LABEL_ROLE:              'dev.rancher.io/role',
    CREDENTIAL_HELPER_LABEL,
    CREDENTIAL_HELPER_VALUE,
    CLEANUP_FINALIZER:       'appsplus.io/cleanup',
    LTE_APP:                 'lte-workspace',
    DEFAULT_REPO:            'rancher/dashboard',
    INSTANCES:               '/apis/appsplus.io/v1alpha1/appinstances',
    WORKSPACES_ROOT:         '/dev-workspaces',
    housekeepingDeps:        { name: 'housekeeping' },
    credentialEarlyWanted,
    failure:                 (status, message) => Object.assign(new Error(message), { status }),
    wsCredentialsEarly:      async(name) => {
      calls.push(['early', name]);

      return early;
    },
    removeInside:            async(deps, root, name) => {
      calls.push(['remove', deps.name, root, name]);

      return true;
    },
    create:                  async(url, body) => {
      calls.push(['create', body]);
      if (refuse) {
        throw refuse;
      }
    },
    k8s:                     async(url) => ({ read: url }),
  };

  return { make: built(stubs, slice('async function wsMakeInstallation('), 'wsMakeInstallation'), calls };
}

test('dev-api lays it out before it makes the Installation, for those workspaces only, and takes it back when the Installation is refused', async() => {
  const fresh = making();

  await fresh.make('lte-dx-p0-check', { app: 'lte-workspace', repo: 'octo-org/dev-extension', name: 'lte-dx-p0-check', role: 'other' }, 'mona', []);
  assert.deepEqual(fresh.calls.map((c) => c[0]), ['early', 'create'], 'the files, then the Installation: nothing can render its pod before they are there');
  assert.equal(fresh.calls[0][1], 'lte-dx-p0-check');
  const made = fresh.calls[1][1];

  assert.equal(made.metadata.labels[CREDENTIAL_HELPER_LABEL], CREDENTIAL_HELPER_VALUE);
  assert.deepEqual(made.spec, {
    app: 'lte-workspace', namespace: 'dev-lte-dx-p0-check', targets: [{ clusterName: 'local' }], values: { repo: 'octo-org/dev-extension', hostCluster: 'local' }, provisionCluster: { enabled: false },
  }, 'the Installation itself is what it always was');
  assert.deepEqual(made.metadata.finalizers, ['appsplus.io/cleanup']);

  const dev = making();

  await dev.make('issue-4', { app: 'rancher-dev', name: 'issue-4' }, 'mona', []);
  assert.deepEqual(dev.calls.map((c) => c[0]), ['early', 'create']);

  const preview = making();

  await preview.make('preview-x', { app: 'dashboard-preview', name: 'preview-x' }, 'mona', []);
  assert.deepEqual(preview.calls.map((c) => c[0]), ['create'], 'a preview\'s tree is not a checkout\'s');

  // Refused: the tree it laid out goes; one that was there already, or one it could not lay out, stays.
  const refusal = Object.assign(new Error('the apiserver said no'), { status: 422 });
  const refused = making({ refuse: refusal });

  await assert.rejects(refused.make('lte-a', { app: 'lte-workspace', name: 'lte-a' }, 'mona', []), /the apiserver said no/);
  assert.deepEqual(refused.calls.map((c) => c[0]), ['early', 'create', 'remove']);
  assert.deepEqual(refused.calls[2], ['remove', 'housekeeping', '/dev-workspaces', 'lte-a']);
  for (const early of ['exists', '']) {
    const kept = making({ early, refuse: refusal });

    await assert.rejects(kept.make('lte-a', { app: 'lte-workspace', name: 'lte-a' }, 'mona', []));
    assert.deepEqual(kept.calls.map((c) => c[0]), ['early', 'create'], `${ early || 'failed' }: nothing of dev-api's to take back`);
  }
  // An unknown App is refused before anything is written.
  const unknown = making();

  await assert.rejects(unknown.make('lte-b', { app: 'no-such-app' }, 'mona', []), (e) => e.status === 400);
  assert.deepEqual(unknown.calls, []);
});

test('a layout that fails does not stop the workspace being made, and says why', async() => {
  const root = scratch('say');
  const said = [];
  const early = (where) => built({
    credentialLayEarly: lay, fs, path, WORKSPACES_ROOT: where, EXT_SERVICES_URL, console: { log: (line) => said.push(line) },
  }, slice('async function wsCredentialsEarly('), 'wsCredentialsEarly');

  try {
    assert.equal(await early(root)('lte-ok'), 'laid');
    assert.equal(await early(root)('lte-ok'), 'exists');
    assert.equal(await early(path.join(root, 'missing'))('lte-ok'), '');
    assert.deepEqual(said.map((line) => line.replace(/\(ENOENT[^)]*\)/, '(ENOENT)')), [
      '[dev-api] workspace lte-ok: its credential helper is laid out for its first clone',
      '[dev-api] workspace lte-ok: it has a tree already, so its credential helper waits for prepare',
      '[dev-api] workspace lte-ok: its credential helper could not be laid out before its pod (ENOENT); a private repository\'s clone will be refused',
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('no token anywhere: the files carry none, and writing them reads none', async() => {
  const root = scratch('token');
  const was = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN };

  process.env.GH_TOKEN = SEEN_TOKEN;
  process.env.GITHUB_TOKEN = SEEN_TOKEN;
  try {
    await lay({
      fs, path, root, workspace: 'lte-t', service: EXT_SERVICES_URL,
    });
    const files = listing(root).filter((e) => !e.path.endsWith('/'));

    assert.equal(files.length, 2);
    for (const { path: p } of files) {
      const text = fs.readFileSync(path.join(root, p), 'utf8');

      assert.ok(!text.includes(SEEN_TOKEN), `${ p } holds the token the process could see`);
      assert.doesNotMatch(text, /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{10,}|github_pat_|oauth_token|x-access-token:|https:\/\/[^\s/]+:[^\s/@]+@github\.com/, p);
    }
    // git's helpers for github.com are the cleared list and this one: no `store`, which would put a token on disk.
    const config = fs.readFileSync(path.join(root, 'lte-t', '.home', '.gitconfig'), 'utf8');

    assert.deepEqual(config.split('\n').filter((l) => /helper/.test(l)), ['\thelper = ', `\thelper = /workspaces/lte-t/bin/${ CREDENTIAL_HELPER_NAME }`]);
    assert.doesNotMatch(config, /store|cache|\.git-credentials/);
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
  // dev-api is given nothing to write but the service's address: no token store, no Secret, no environment.
  const early = slice('async function wsCredentialsEarly(');

  assert.match(early, /credentialLayEarly\(\{\n\s+fs, path, root: WORKSPACES_ROOT, workspace: name, service: EXT_SERVICES_URL,\n\s+\}\)/);
  assert.doesNotMatch(early, /secretFromStores|GH_TOKEN|GITHUB_TOKEN|githubToken|workspaceGithubToken|process\.env/);
  assert.doesNotMatch(read('workspace-credential.mjs').slice(read('workspace-credential.mjs').indexOf('export const CREDENTIAL_TREE_UID')), /process\.env|GH_TOKEN|secret/i);
});

// ── prepare, afterwards ───────────────────────────────────────────────────────────────────────

/** The seed step's one write to ~/.gitconfig (ai-skills-priv's layout.mjs: core.hooksPath), then prepare's credential step. */
async function prepareOver(tree) {
  const env = { PATH: process.env.PATH };
  const hooks = await run('bash', ['-c', nodeScript(tree, 'git config --global core.hooksPath $WS/.githooks')], { env });

  assert.equal(hooks.code, 0, hooks.stderr);
  const laid = await run('bash', ['-c', nodeScript(tree, credentialScript({ service: EXT_SERVICES_URL }))], { env });

  assert.equal(laid.code, 0, laid.stderr);
  assert.match(laid.stdout, /CREDENTIAL-OK/);
}

test('prepare afterwards: the same files and the same git configuration as on a tree it laid out alone, run once or three times', async() => {
  const root = scratch('prepare');

  try {
    // The same name under two roots, so both configs name a helper at the same depth; compared with the root taken out.
    const early = path.join(root, 'early');
    const alone = path.join(root, 'alone');

    fs.mkdirSync(early);
    fs.mkdirSync(alone);
    const ws = 'lte-p';

    assert.equal(await lay({
      fs, path, root: early, workspace: ws, service: EXT_SERVICES_URL, tree: path.join(early, ws),
    }), 'laid');
    fs.mkdirSync(path.join(alone, ws, '.home'), { recursive: true });
    const snapshot = (base) => {
      const tree = path.join(base, ws);
      const helper = path.join(tree, 'bin', CREDENTIAL_HELPER_NAME);

      return {
        helper:     fs.readFileSync(helper, 'utf8'),
        helperMode: (fs.statSync(helper).mode & 0o7777).toString(8),
        config:     fs.readFileSync(path.join(tree, '.home', '.gitconfig'), 'utf8').split(base).join('<root>'),
        configMode: (fs.statSync(path.join(tree, '.home', '.gitconfig')).mode & 0o7777).toString(8),
        files:      listing(tree).map((e) => e.path),
      };
    };

    await prepareOver(path.join(early, ws));
    await prepareOver(path.join(alone, ws));
    const once = snapshot(early);

    assert.deepEqual(once, snapshot(alone), 'prepare over dev-api\'s files leaves what prepare leaves alone');
    assert.equal(once.config, `[core]\n\thooksPath = <root>/${ ws }/.githooks\n[credential "https://github.com"]\n\thelper = \n\thelper = <root>/${ ws }/bin/${ CREDENTIAL_HELPER_NAME }\n`);
    await prepareOver(path.join(early, ws));
    await prepareOver(path.join(early, ws));
    assert.deepEqual(snapshot(early), once, 'and again, and again: nothing grows');
    const helpers = await run('git', ['config', '--global', '--get-all', 'credential.https://github.com.helper'], { env: { HOME: path.join(early, ws, '.home'), GIT_CONFIG_NOSYSTEM: '1' } });

    assert.deepEqual(helpers.stdout.split('\n'), ['', path.join(early, ws, 'bin', CREDENTIAL_HELPER_NAME), '']);
    // prepare's own choice reads the helper dev-api laid out, as the label already says.
    assert.match(slice('function wsCredentialHelper('), /hasHelper: fs\.existsSync\(path\.join\(tree, 'bin', CREDENTIAL_HELPER_NAME\)\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── The App, unchanged ──────────────────────────────────────────────────────────────────────────

/**
 * The `lte-workspace` App as the page writes it: lte.ts's lteWorkspaceApp, run with its types stripped
 * and the constants it imports read from their sources (constants.ts runs browser code at its top, so
 * the lines are read rather than the module run).
 */
function lteWorkspaceAppFromSource() {
  const constants = read('config/constants.ts');
  const one = (name, text = constants) => {
    const m = new RegExp(`^export const ${ name } = '([^']*)';$`, 'm').exec(text);

    assert.ok(m, name);

    return m[1];
  };
  const names = {
    ...Object.fromEntries(['LABEL_WORKSPACE', 'LABEL_APP', 'LABEL_CLUSTER', 'APP_KIND_LABEL', 'APP_KIND_WORKSPACE', 'LTE_APP', 'WORKSPACE_PORT_ANNOTATION', 'WORKSPACE_SCHEME_ANNOTATION', 'DEV_API_IN_CLUSTER'].map((n) => [n, one(n)])),
    GITHUB_BROWSER_CDP:   one('GITHUB_BROWSER_CDP', read('api.ts')),
    // Read only by the tool Apps' functions, never by the workspace App or at the module's top.
    LABEL_TOOL:           'unused-here',
    LABEL_TOOL_OF:        'unused-here',
    TOOL_APPS:            {},
    WORKSPACE_VUE_CONFIG: 'unused-here',
    // No image named, as every release before the image Job publishes one: the App renders exactly as it did.
    WORKSPACE_IMAGE_RELEASED: '',
  };
  const lte = read('lte.ts');
  const body = lte.slice(lte.indexOf("from './api';") + "from './api';".length);

  return built(names, stripTypeScriptTypes(body).replace(/^export /gm, ''), 'lteWorkspaceApp')();
}

test('the workspace App is unchanged: its render fingerprint for the cluster\'s Installations is the stamp they carry, so nothing is rendered again', () => {
  const app = lteWorkspaceAppFromSource();

  assert.equal(app.metadata.name, 'lte-workspace');
  assert.equal(RENDER_VERSION, 1);
  // Two of the 31 lte-workspace Installations on the cluster on 2026-11-15 (release 0.3.802), with the
  // `dev.rancher.io/rendered-inputs` stamp each carried; all 31 matched this computation then. Since 2026-11-28
  // their values here are placeholders (rancherUrl), so the Installation's half is the placeholders' while the
  // App's half is what every one of them carries: a different one renders all of them again and restarts every
  // workspace pod. It moved on purpose from 2b95de70 to cf6926f9 on 2026-11-30 (issue #138), and to d25e6c50 in
  // multi-user Phase 6 (S20 group-writable tree/fsGroup 1000 + S31 drop ClusterRole/edit & automountServiceAccountToken: false).
  const stamped = [
    {
      name: 'lte-pr-1253',
      spec: {
        app: 'lte-workspace', namespace: 'dev-lte-pr-1253', provisionCluster: { enabled: false }, targets: [{ clusterName: 'local' }], values: { hostCluster: 'local', rancherUrl: 'https://rancher.example.com', repo: 'harvester/harvester-ui-extension' },
      },
      stamp: '1.d25e6c50.b33667bb',
    },
    {
      name: 'lte-e2e-experiment',
      spec: {
        app: 'lte-workspace', namespace: 'dev-lte-e2e-experiment', provisionCluster: { enabled: false }, targets: [{ clusterName: 'local' }], values: { hostCluster: 'local', rancherUrl: 'https://rancher.example.com' },
      },
      stamp: '1.d25e6c50.d097087b',
    },
  ];

  for (const { name, spec, stamp } of stamped) {
    assert.equal(renderFingerprint(app, { metadata: { name, labels: { [CREDENTIAL_HELPER_LABEL]: 'ignored' } }, spec }), stamp, name);
  }
  // Nothing about the clone moved into the App: its init still clones as it did, and names no credential.
  const init = JSON.stringify(app.spec.templates);

  assert.match(init, /git ls-remote --symref origin HEAD/);
  assert.doesNotMatch(init, /credential|git-credential-dev|\.gitconfig/);
});

// ── The helper, through a RoleBinding the authorizer has not seen yet ───────────────────────────

/** A pod's projected token: a JWT whose claims name its namespace and account. */
function podToken(namespace, name = 'dev-workspace') {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

  return `${ part({ alg: 'RS256' }) }.${ part({ 'kubernetes.io': { namespace, serviceaccount: { name, uid: 'u' } } }) }.sig`;
}

/** An apiserver that answers each mint with the next of `statuses` (201 mints), then keeps answering the last. */
async function apiserverAnswering(statuses) {
  const asked = [];
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const status = statuses[Math.min(asked.length, statuses.length - 1)];

      asked.push({ url: req.url, status, at: Date.now() });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(status === 201 ? JSON.stringify({ kind: 'TokenRequest', status: { token: 'minted-audience-token' } }) : '{"message":"serviceaccounts \\"dev-workspace\\" is forbidden"}');
    });
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, asked, close: () => new Promise((resolve) => srv.close(resolve)) };
}

/** external-services-api, as far as `token` needs it: the owner's token for the minted one. */
async function serviceAnswering() {
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const ok = req.headers.authorization === 'Bearer minted-audience-token';

      res.writeHead(ok ? 200 : 401, { 'x-external-services-api': '5' });
      res.end(ok ? `${ SEEN_TOKEN }\n` : '{"error":"no"}');
    });
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));

  return { url: `http://127.0.0.1:${ srv.address().port }`, close: () => new Promise((resolve) => srv.close(resolve)) };
}

test('the helper asks the apiserver again through a refusal or no answer, twice, and then says why with no token in it', async() => {
  const dir = scratch('retry');
  const sa = path.join(dir, 'sa');
  const service = await serviceAnswering();
  const helperFor = (apiserver) => {
    const file = path.join(dir, `helper-${ Math.random().toString(36).slice(2) }`);

    fs.writeFileSync(file, credentialHelperSource({ service: service.url, apiserver, sa }), { mode: 0o755 });

    return file;
  };
  const said = [];

  fs.mkdirSync(sa);
  fs.writeFileSync(path.join(sa, 'token'), podToken('dev-lte-new'));
  try {
    // The binding not seen yet: refused twice, then minted.
    const late = await apiserverAnswering([403, 403, 201]);
    const got = await run(process.execPath, [helperFor(late.url), 'token']);

    said.push(got.stderr);
    assert.equal(got.code, 0, got.stderr);
    assert.equal(got.stdout, `${ SEEN_TOKEN }\n`);
    assert.equal(got.stderr, '');
    assert.deepEqual(late.asked.map((a) => a.status), [403, 403, 201]);
    assert.ok(late.asked[1].at - late.asked[0].at >= 900 && late.asked[2].at - late.asked[1].at >= 1900, 'a second, then two');
    assert.equal(late.asked[0].url, '/api/v1/namespaces/dev-lte-new/serviceaccounts/dev-workspace/token');
    await late.close();

    // Refused for good: three asks, then said, as before.
    const never = await apiserverAnswering([403]);
    const refused = await run(process.execPath, [helperFor(never.url), 'token']);

    said.push(refused.stderr);
    assert.equal(refused.code, 1);
    assert.equal(never.asked.length, 3);
    assert.equal(refused.stderr, 'git-credential-dev: the apiserver would not mint a token for dev-lte-new/dev-workspace (403).\n');
    await never.close();

    // A token the apiserver does not take is not asked about again: nothing changes in three seconds.
    const unknown = await apiserverAnswering([401]);
    const once = await run(process.execPath, [helperFor(unknown.url), 'token']);

    said.push(once.stderr);
    assert.equal(once.code, 1);
    assert.equal(unknown.asked.length, 1);
    await unknown.close();

    // No apiserver: asked three times, then said as before.
    const gone = await apiserverAnswering([201]);
    const url = gone.url;

    await gone.close();
    const started = Date.now();
    const none = await run(process.execPath, [helperFor(url), 'token']);

    said.push(none.stderr);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /^git-credential-dev: the apiserver could not be asked for a token: .*ECONNREFUSED/);
    assert.ok(Date.now() - started >= 2900, 'waited out twice');

    // git's own `get`, through the same path.
    const git = await apiserverAnswering([503, 201]);
    const fill = await run(process.execPath, [helperFor(git.url), 'get'], { input: 'protocol=https\nhost=github.com\n\n' });

    assert.equal(fill.code, 0, fill.stderr);
    assert.deepEqual(git.asked.map((a) => a.status), [503, 201]);
    await git.close();
  } finally {
    await service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const text of said) {
    assert.ok(!text.includes(SEEN_TOKEN) && !text.includes('minted-audience-token'), `a credential in: ${ text.slice(0, 80) }`);
  }
});

// ── The repository's CLAUDE.md ─────────────────────────────────────────────────────────────────

test('the repository\'s root CLAUDE.md imports the package\'s, and nothing in a workspace writes over it', () => {
  const root = fs.readFileSync(path.join(REPO, 'CLAUDE.md'), 'utf8');
  const lines = root.split('\n').filter(Boolean);

  assert.equal(lines.length, 2, 'one line saying what this is, and the import');
  assert.match(lines[0], /^This repository: the dev-extension Rancher UI extension/, 'what it is, naming no owner');
  assert.equal(lines[1], '@pkg/dev-extension/CLAUDE.md', 'Claude Code\'s import, relative to this file');
  assert.ok(fs.existsSync(path.join(REPO, 'pkg', 'dev-extension', 'CLAUDE.md')));
  // The layout writes CLAUDE.md at the tree's root, one directory up, never in the checkout; a workspace's
  // pane leaves the checkout's alone (shell.sh, with the tunnel as its fifth argument); and prepare keeps
  // only its own files out of git, so this one is tracked like any other.
  const shell = read('seed/shell.sh');

  assert.match(shell, /if \[ -n "\$SHELL_PREFIX" \]; then\n(\s+#.*\n)*\s+REFRESH_CLAUDE_MD=no\n/);
  assert.doesNotMatch(checkoutScript({}), /CLAUDE\.md/);
});

// ── The size ────────────────────────────────────────────────────────────────────────────────────

test('dev-api stays under its budget, grown by Phase 0b\'s pieces and little else, and ships the layout', () => {
  const devSource = devApiSource();
  const share = livedevP0bShare(devSource);

  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  // About 412,700 since P1 put the settings, a tool's own password and the aggregator's names in (2026-11-28).
  // About 420,000 since Next up's links, milestones and board rule (2026-12-01): its line moved to 425,000.
  // About 438,400 since the Releases page's route (2026-12-04): its line moved to 445,000.
  // About 452,700 since multi-user's route guard (phase 1's P1.1, 2026-12-08): its line moved to 460,000.
  // About 483,000 since multi-user phase 1's second wave (the migrations, the proof's wiring, the tree links; 2026-12-08): its line moved to 495,000.
  // About 499,000 since multi-user phase 1's third wave (the NetworkPolicies, the grants migration, the workspace image's publication; 2026-12-08): its line moved to 515,000.
  // About 515,700 with main's workspace start merged in (2026-12-10): main's own growth (about 4,850, for which main
  // moved its line from 445,000 to 450,000) took it past 515,000, so its line moved by main's same 5,000, to 520,000.
  // About 515,700 before multi-user phase 2, whose plan adds about 65,000 as sent (about 581,000 after it): its line
  // moved to 590,000 (coordinator decision 5, 2026-12-09).
  // Multi-user phase 3 (its decision 11, 2026-12-11): about 593,200 as sent in R1's wave 3, about 607,000 after R1 by its
  // plan's estimate: its line moved to 640,000.
  // Multi-user phase 5 (Q1, 2026-12-12): about 622,100 before phase 5, whose People, projects, PV/PVC, admission, and
  // downstream proof additions put R1 near 653,000 as sent: its line moved to 700,000.
  // Live hooks phase 2 (LH2.0, 2026-12-13): about 669,800 before live hooks phase 2, whose hook store, versioning,
  // validator, rate limiter, private hooks workspace, and guide put dev-api near 710,000 as sent: its line moved to 760,000.
  // The budget is 900,000.
  assert.ok(devApiAsSent() < 760_000, 'about 320,000, about 332,600 since Phase 5a, about 348,400 since Phase 5b, about 358,600 since Phase 5c, about 376,300 since the browser contexts and the GitHub sign-in (2026-11-19), about 392,400 since the CLI launch options (2026-11-20), and about 400,100 since the workspace ordering & needs-reviewer stage (2026-11-24), and about 430,000 since the Assistant, its feed and its suggested work (2026-12-02), and about 438,400 since the Releases page (2026-12-04), and about 447,300 since a workspace\'s start (2026-12-09), about 515,700 before multi-user phase 2, about 581,000 after it');
  assert.ok(share > 2_000 && share < 4_000, `Phase 0b's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - LIVEDEV_P0B_SCATTERED - livedevP1Share(devSource) - LIVEDEV_P1_SCATTERED - livedevP3Share(devSource) - LIVEDEV_P3_SCATTERED - livedevP5aShare(devSource) - LIVEDEV_P5A_SCATTERED - livedevP5bShare(devSource) - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED - afterP5bShare(devSource) - AFTER_P5B_SCATTERED <= LIVEDEV_P0A_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it Phase 0b's`);
  for (const name of ['async function credentialLayEarly(', 'function credentialEarlyWanted(', 'async function wsCredentialsEarly(', 'function credentialGitconfig(']) {
    assert.ok(devSource.includes(name), name);
  }
});
