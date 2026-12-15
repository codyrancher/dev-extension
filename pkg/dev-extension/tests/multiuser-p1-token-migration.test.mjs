// Multi-user P1.6's two migrations (dev-api/migrate-p1-tokens.mjs), run against a temporary disk, a fake apiserver and a
// fake pod that runs each script for real with bash.
//
// What is pinned here (M1 to M7, phase1-plan.md):
//   - `plan` reads and writes nothing; its report names each object by uid and each file by path, says what it will
//     become, and holds no secret: a token is its name or a hash;
//   - `apply` acts on one planned item and only if it finds what the plan saw (M2): the person's newest token that
//     works is kept in their namespace, a tree is rewritten to ask the helper and checked in its pod, and a check that
//     fails puts the token back at once (which is what happens until the proof exists);
//   - a second `apply` answers `already` and writes nothing (M6); `restore` puts an item back (M7); nothing is deleted;
//   - `github-tokens` only for the six legacy workspaces, only when the label changes no render, the old copies emptied
//     only once the helper alone works.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import {
  MIGRATE_P1_TOKENS, MIGRATE_P1_TOKENS_RANCHER, MIGRATE_P1_TOKENS_GITHUB, MIGRATE_P1_TOKENS_LEGACY,
  migrateP1TokensVerifyScript, migrateP1TokensGithubVerifyScript,
} from '../dev-api/migrate-p1-tokens.mjs';
import { personNamespaceTokenRead } from '../dev-api/person-namespace.mjs';
import { RANCHER_ENV_NOTE, rancherKubeconfig, RANCHER_HELPER_NAME } from '../workspace-provision.mjs';
import {
  credentialHelperSource, CREDENTIAL_HELPER_LABEL, CREDENTIAL_HELPER_VALUE, CREDENTIAL_HELPER_NAME,
} from '../workspace-credential.mjs';

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const EXT = { namespace: 'dev-system', name: 'external-services-api' };
const SERVICE = 'http://external-services-api.dev-system.svc:8080';
const INSTANCES = '/apis/appsplus.io/v1alpha1/appinstances';
/** A tree's bin/dev-shell once the ai-skills-priv change is in it: it asks dev-api's /proofs for a ticket. */
const DEV_SHELL_MINTS = '#!/bin/sh\nT=$(curl -fsS -m 5 -X POST "$API/workspaces/x/proofs")\nexec kubectl exec -- /bin/bash -lc "$1"\n';

const T = {
  aliceNew: 'token-anew:aaaa1111', aliceOld: 'token-aold:aaaa0000', bob: 'token-bob:bbbb2222', gh: 'token-gh:gggg3333', gone: 'token-gone:xxxx4444', unowned: 'token-unowned:yyyy5555', nobody: 'token-nobody:zzzz6666',
};
const GH_TOKEN = 'ghp_legacyTokenValue0123456789';

function scratch(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `mu-p16m-${ name }-`));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

function write(file, text, { mode = 0o600, at = null } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode });
  if (at) {
    fs.utimesSync(file, at / 1000, at / 1000);
  }
}

/** Every file under `dir` and its sha256: what a plan must leave exactly as it was. */
function snapshot(dir) {
  const out = {};

  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const at = path.join(entry.parentPath ?? entry.path, entry.name);

    if (entry.isFile()) {
      out[path.relative(dir, at)] = sha(fs.readFileSync(at));
    }
  }

  return out;
}

/** The apiserver, as far as these migrations use it: objects by path, merge-patched labels, and what was asked. */
function fakeApiserver(seed = {}) {
  const objects = new Map(Object.entries(seed));
  const calls = [];
  let version = 1;

  async function k8s(at, init = {}) {
    const method = init.method || 'GET';

    calls.push(`${ method } ${ at }`);
    if (method === 'GET') {
      if (!objects.has(at)) {
        throw Object.assign(new Error('404'), { status: 404 });
      }

      return structuredClone(objects.get(at));
    }
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === 'POST') {
      const where = `${ at }/${ body.metadata.name }`;

      if (objects.has(where)) {
        throw Object.assign(new Error('409'), { status: 409 });
      }
      objects.set(where, { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } });

      return structuredClone(objects.get(where));
    }
    if (method === 'PUT') {
      objects.set(at, { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } });

      return structuredClone(objects.get(at));
    }
    if (method === 'PATCH') {
      const was = objects.get(at);

      if (!was) {
        throw Object.assign(new Error('404'), { status: 404 });
      }
      const labels = { ...was.metadata.labels };

      for (const [key, value] of Object.entries(body.metadata?.labels || {})) {
        if (value === null) {
          delete labels[key];
        } else {
          labels[key] = value;
        }
      }
      was.metadata = { ...was.metadata, labels };

      return structuredClone(was);
    }
    if (method === 'DELETE') {
      objects.delete(at);

      return {};
    }
    throw new Error(`${ method } is not faked`);
  }

  return { k8s, objects, calls };
}

function instance(name, owner, uid = `uid-${ name }`, extra = {}) {
  return {
    metadata: { name, uid, labels: owner ? { 'dev.rancher.io/owner': owner, ...(extra.labels || {}) } : { ...(extra.labels || {}) } },
    spec:     { app: extra.app || 'lte-workspace', namespace: `dev-${ name }` },
  };
}

function bash(script, env) {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-c', script], { env });
    let out = '';

    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      out += chunk;
    });
    child.on('close', () => resolve(out));
  });
}

/**
 * A workspace pod, faked: `/workspaces/<name>` is the tree on the temporary disk, the script runs as the pane's user would
 * (its home, its bin, its .env sourced), and the Rancher helper, kubectl and /seed/dev-proof are stand-ins. The helper
 * answers the kept token only in a script dev-api ran under the setup's proof (`{ proof: true }`) and when the service
 * takes it (`proof: 'passes'`); otherwise it is refused as a command with no proof is. `broker: false` is a pod from
 * before /seed/dev-proof.
 */
function fakePod(t, {
  root, api, proof = 'refused', running = () => true, broker = true,
}) {
  const stubs = scratch(t, 'stubs');
  const calls = [];
  const seedBroker = path.join(stubs, 'dev-proof');

  fs.writeFileSync(seedBroker, '#!/bin/sh\n[ "$1" = --self-test ] && echo DEV-PROOF-OK\n', { mode: 0o755 });

  async function inPod(workspace, script, { asNode, proof: proven = false } = {}) {
    calls.push({
      workspace, asNode, script, proof: proven,
    });
    if (!running(workspace)) {
      throw new Error(`no pod runs for ${ workspace }`);
    }
    const tree = path.join(root, workspace);
    const kept = Buffer.from(api.objects.get(`/api/v1/namespaces/dev-u-${ workspace.startsWith('lte-bob') ? 'user-bob22' : 'user-alice1' }/secrets/workspace-token`)?.data?.token || '', 'base64').toString();
    const helper = path.join(stubs, `helper-${ workspace }`);
    const kubectl = path.join(stubs, 'bin', 'kubectl');

    fs.writeFileSync(helper, proof === 'passes' && proven
      ? `#!/bin/sh\ncase "$1" in\ntoken) echo '${ kept }';;\nrancher-exec) echo '{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"${ kept }"}}';;\nesac\n`
      : `#!/bin/sh\necho "rancher-credential-dev: ${ proven ? 'external-services-api answered 403: refused' : 'this command carries no proof; run it through dev-shell.' }" >&2\nexit 1\n`, { mode: 0o755 });
    fs.mkdirSync(path.dirname(kubectl), { recursive: true });
    fs.writeFileSync(kubectl, [
      '#!/bin/bash',
      '[ -f "$KUBECONFIG" ] || exit 1',
      'grep -qE \'^\\s+token:\' "$KUBECONFIG" && exit 1',
      `C=$(awk '$1=="command:"{print $2}' "$KUBECONFIG" | sed 's|^/workspaces/${ workspace }/bin/${ RANCHER_HELPER_NAME }$|${ helper }|')`,
      '[ -n "$C" ] && "$C" rancher-exec | grep -q \'"ExecCredential"\'',
      '',
    ].join('\n'), { mode: 0o755 });

    return bash([
      `WS=${ tree }`,
      `export HOME=$WS/.home; export PATH=${ path.dirname(kubectl) }:$WS/bin:$WS/.home/.local/bin:$PATH`,
      `set -a; [ -f $WS/.env ] && . <(sed 's|/workspaces/${ workspace }/bin/${ RANCHER_HELPER_NAME }|${ helper }|g' $WS/.env); set +a`,
      // The self-test is asked of the stand-in broker; nothing else that names /seed/dev-proof (the helper's header) changes.
      script.includes('/seed/dev-proof --self-test') ? script.replaceAll('/seed/dev-proof', broker ? seedBroker : path.join(stubs, 'no-such-broker')) : script.replaceAll(`$WS/bin/${ RANCHER_HELPER_NAME } token`, `${ helper } token`),
    ].join('\n'), { PATH: process.env.PATH });
  }

  return { inPod, calls };
}

async function fakeRancher(t, works) {
  const srv = http.createServer((req, res) => {
    const ok = req.url === '/v3/users?me=true' && works().some((token) => req.headers.authorization === `Bearer ${ token }`);

    res.writeHead(ok ? 200 : 401);
    res.end();
  });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));

  return `http://127.0.0.1:${ srv.address().port }`;
}

/** The disk the plan reads: four trees to move, three it cannot, one already moved, and the disk's own folder. */
async function rancherDisk(t, { works = [T.aliceOld, T.bob, T.gh] } = {}) {
  const root = scratch(t, 'disk');
  const rancher = await fakeRancher(t, () => works);
  const now = Date.now();
  const tree = (name, token, at = now) => {
    write(path.join(root, name, '.env'), `HARNESS_PROJECT=${ name }\nRANCHER_URL=${ rancher }\nRANCHER_TOKEN=${ token }\nBROWSER_CDP=http://cdp\n`, { at });
    write(path.join(root, name, '.kube', 'config'), rancherKubeconfig({ server: `${ rancher }/k8s/clusters/local`, token }));
    write(path.join(root, name, 'bin', 'dev-shell'), DEV_SHELL_MINTS, { mode: 0o755 });
  };

  tree('lte-alice', T.aliceNew, now - 1_000);
  tree('lte-alice-old', T.aliceOld, now - 86_400_000);
  tree('lte-bob', T.bob);
  tree('lte-gh', T.gh);
  tree('lte-gone', T.gone);
  tree('lte-unowned', T.unowned);
  tree('lte-nobody', T.nobody);
  write(path.join(root, 'lte-new', '.env'), `RANCHER_URL=${ rancher }\n${ RANCHER_ENV_NOTE }\n`);
  write(path.join(root, 'lte-new', '.kube', 'config'), rancherKubeconfig({ server: `${ rancher }/k8s/clusters/local`, exec: `/workspaces/lte-new/bin/${ RANCHER_HELPER_NAME }` }));
  write(path.join(root, '.shared', 'x', '.env'), `RANCHER_TOKEN=${ T.gone }\n`);

  const api = fakeApiserver(Object.fromEntries([
    instance('lte-alice', 'local---user-alice1'),
    instance('lte-alice-old', 'local---user-alice1'),
    instance('lte-bob', 'local---user-bob22'),
    instance('lte-gh', 'github-user---4242'),
    instance('lte-unowned', ''),
    instance('lte-nobody', 'github-user---9999'),
    instance('lte-new', 'local---user-alice1'),
  ].map((i) => [`${ INSTANCES }/${ i.metadata.name }`, i])));
  const usersAsked = [];
  const worksAsked = [];
  const deps = {
    root,
    fs,
    path,
    k8s:       api.k8s,
    instances: async() => ({ items: [...api.objects.entries()].filter(([at]) => at.startsWith(`${ INSTANCES }/`)).map(([, i]) => structuredClone(i)) }),
    apps:      async() => ({ items: [] }),
    users:     async() => {
      usersAsked.push(1);

      return { items: [{ metadata: { name: 'u-ghabc' }, principalIds: ['github_user://4242'] }] };
    },
    hash:  sha,
    works: async({ token, rancher: at, workspace }) => {
      worksAsked.push(workspace);

      return at === rancher && works.includes(token);
    },
    reader:  EXT,
    service: SERVICE,
    now:     () => '2026-12-08T12:00:00.000Z',
  };

  return {
    root, rancher, api, deps, usersAsked, worksAsked,
  };
}

test('the registry\'s shape: two migrations, by name, each with plan, apply and restore, in the order they are applied', () => {
  assert.deepEqual(MIGRATE_P1_TOKENS.map((m) => m.name), ['rancher-tokens', 'github-tokens']);
  assert.deepEqual(MIGRATE_P1_TOKENS, [MIGRATE_P1_TOKENS_RANCHER, MIGRATE_P1_TOKENS_GITHUB]);
  for (const migration of MIGRATE_P1_TOKENS) {
    assert.equal(typeof migration.title, 'string');
    for (const fn of ['plan', 'apply', 'restore']) {
      assert.equal(typeof migration[fn], 'function', `${ migration.name }.${ fn }`);
    }
  }
  assert.deepEqual(MIGRATE_P1_TOKENS_LEGACY, ['issue-18062', 'lte-e2e-experiment', 'lte-issue-19512', 'lte-issue-7468', 'lte-pr-19601', 'lte-pr-19726']);
});

test('rancher-tokens plan: reads and writes nothing, names each tree by uid and path, and holds no secret', async(t) => {
  const disk = await rancherDisk(t);
  const before = snapshot(disk.root);
  const report = await MIGRATE_P1_TOKENS_RANCHER.plan(disk.deps);

  assert.deepEqual(snapshot(disk.root), before, 'no file changed');
  assert.deepEqual(disk.api.calls, [], 'the apiserver was not asked anything but the lists handed in');
  assert.deepEqual(disk.worksAsked, [], 'no token was tried');
  assert.equal(disk.usersAsked.length, 1, 'the users were read once, for the owners that are not local');

  const text = JSON.stringify(report);

  for (const token of Object.values(T)) {
    assert.ok(!text.includes(token.split(':')[1]), `the report holds no token's key (${ token.split(':')[0] })`);
  }
  assert.deepEqual(report.items.map((i) => i.id), ['secret:local---user-alice1', 'secret:local---user-bob22', 'secret:github-user---4242', 'tree:lte-alice', 'tree:lte-alice-old', 'tree:lte-bob', 'tree:lte-gh']);
  assert.deepEqual(report.counts, {
    trees: 7, owners: 3, rewritten: 4, left: 3, tokens: 7,
  });
  assert.deepEqual(report.notes.left.map((l) => l.workspace), ['lte-gone', 'lte-nobody', 'lte-unowned']);
  assert.match(report.notes.left[0].why, /no Installation/);
  assert.match(report.notes.left[1].why, /names no Rancher user/);
  assert.match(report.notes.left[2].why, /names no owner/);
  assert.deepEqual(report.notes.tokens.map((n) => n.name).sort(), Object.values(T).map((token) => token.split(':')[0]).sort(), 'every token found, by name, for the person to revoke later');

  const alice = report.items[0];

  assert.equal(alice.namespace, 'dev-u-user-alice1');
  assert.deepEqual(alice.candidates.map((c) => [c.workspace, c.name, c.hash]), [['lte-alice', 'token-anew', sha(T.aliceNew)], ['lte-alice-old', 'token-aold', sha(T.aliceOld)]], 'newest first');
  assert.equal(report.items[2].userId, 'u-ghabc', 'a GitHub owner, through the users\' principals');

  const tree = report.items.find((i) => i.id === 'tree:lte-bob');

  assert.equal(tree.uid, 'uid-lte-bob');
  assert.deepEqual(tree.files, { env: path.join(disk.root, 'lte-bob', '.env'), kube: path.join(disk.root, 'lte-bob', '.kube', 'config') });
  assert.deepEqual(tree.hashes, { env: sha(T.bob), kube: sha(T.bob) });
  assert.equal(tree.server, `${ disk.rancher }/k8s/clusters/local`);
  assert.match(tree.will, /loses its RANCHER_TOKEN line for a note, and .* runs rancher-credential-dev instead of holding a token/);
});

test('rancher-tokens apply: the newest token that works is kept; each tree asks the helper; again is already; restore puts it back', async(t) => {
  const disk = await rancherDisk(t);
  const pod = fakePod(t, { root: disk.root, api: disk.api, proof: 'passes' });
  const deps = { ...disk.deps, inPod: pod.inPod };
  const report = await MIGRATE_P1_TOKENS_RANCHER.plan(deps);
  const item = (id) => report.items.find((i) => i.id === id);

  // The Secret: the newest token does not answer any more, so the next one is kept.
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('secret:local---user-alice1'), deps), {
    id: 'secret:local---user-alice1', state: 'applied', kept: 'token-aold', from: 'lte-alice-old',
  });
  assert.deepEqual(disk.worksAsked, ['lte-alice', 'lte-alice-old']);
  assert.equal((await personNamespaceTokenRead({ k8s: disk.api.k8s, userId: 'user-alice1' })).token, T.aliceOld);
  assert.ok(disk.api.objects.has('/apis/rbac.authorization.k8s.io/v1/namespaces/dev-u-user-alice1/roles/workspace-token-reader'));

  disk.api.calls.length = 0;
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('secret:local---user-alice1'), deps), {
    id: 'secret:local---user-alice1', state: 'already', kept: 'token-aold',
  });
  assert.ok(disk.api.calls.every((c) => c.startsWith('GET ')), 'already: nothing written');

  // The tree: rewritten as the pane's user, checked in its pod, and holding no token.
  const envBefore = fs.readFileSync(path.join(disk.root, 'lte-alice', '.env'), 'utf8');

  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-alice'), deps), { id: 'tree:lte-alice', state: 'applied' });
  assert.ok(pod.calls.every((c) => c.asNode === true), 'every script as the pane\'s user');
  const env = fs.readFileSync(path.join(disk.root, 'lte-alice', '.env'), 'utf8');

  assert.equal(env, envBefore.replace(`RANCHER_TOKEN=${ T.aliceNew }`, RANCHER_ENV_NOTE), 'only the token\'s line changed, in its place');
  assert.equal(fs.readFileSync(path.join(disk.root, 'lte-alice', '.kube', 'config'), 'utf8'), rancherKubeconfig({ server: `${ disk.rancher }/k8s/clusters/local`, exec: `/workspaces/lte-alice/bin/${ RANCHER_HELPER_NAME }` }));
  for (const file of ['.env', '.kube/config']) {
    assert.equal(fs.statSync(path.join(disk.root, 'lte-alice', file)).mode & 0o777, 0o600, file);
  }
  assert.equal(fs.readFileSync(path.join(disk.root, 'lte-alice', 'bin', RANCHER_HELPER_NAME), 'utf8'), `${ credentialHelperSource({ service: SERVICE, rancher: true }) }\n`, 'the helper laid out');
  assert.ok(!fs.existsSync(path.join(disk.root, 'lte-alice', 'bin', CREDENTIAL_HELPER_NAME)), 'GitHub\'s half is left alone');
  for (const token of [T.aliceNew, T.aliceOld]) {
    assert.ok(!Object.keys(snapshot(path.join(disk.root, 'lte-alice'))).some((file) => fs.readFileSync(path.join(disk.root, 'lte-alice', file), 'utf8').includes(token)), 'no file of the tree holds a token');
  }
  assert.equal(pod.calls.at(-1).script, migrateP1TokensVerifyScript(), 'checked last');
  assert.equal(pod.calls.at(-1).proof, true, 'checked under the setup\'s proof, as a command the helper answers');
  assert.deepEqual(pod.calls.filter((c) => c.proof).length, 1, 'and only the check: the rewrite needs no token');
  assert.match(pod.calls[0].script, /\/seed\/dev-proof --self-test/, 'the pod\'s broker was asked first');

  pod.calls.length = 0;
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-alice'), deps), { id: 'tree:lte-alice', state: 'already' });
  assert.deepEqual(pod.calls, [], 'already: the pod is not asked');

  // Restore: the kept token back in both files, the helper line gone, the rest as it was.
  assert.equal((await MIGRATE_P1_TOKENS_RANCHER.restore(item('tree:lte-alice'), deps)).state, 'restored');
  assert.equal(fs.readFileSync(path.join(disk.root, 'lte-alice', '.env'), 'utf8'), envBefore.replace(T.aliceNew, T.aliceOld));
  assert.equal(fs.readFileSync(path.join(disk.root, 'lte-alice', '.kube', 'config'), 'utf8'), rancherKubeconfig({ server: `${ disk.rancher }/k8s/clusters/local`, token: T.aliceOld }));
  // The Secret is a copy and stays.
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.restore(item('secret:local---user-alice1'), deps), {
    id: 'secret:local---user-alice1', state: 'nothing', why: 'the Secret is a copy and is kept',
  });
  assert.ok(disk.api.objects.has('/api/v1/namespaces/dev-u-user-alice1/secrets/workspace-token'));
});

test('a check that fails (the service refuses the proof): the rewritten tree is put back with the kept token at once', async(t) => {
  const disk = await rancherDisk(t);
  const pod = fakePod(t, { root: disk.root, api: disk.api, proof: 'refused' });
  const deps = { ...disk.deps, inPod: pod.inPod };
  const report = await MIGRATE_P1_TOKENS_RANCHER.plan(deps);
  const item = (id) => report.items.find((i) => i.id === id);
  const envBefore = fs.readFileSync(path.join(disk.root, 'lte-bob', '.env'), 'utf8');
  const kubeBefore = fs.readFileSync(path.join(disk.root, 'lte-bob', '.kube', 'config'), 'utf8');

  assert.equal((await MIGRATE_P1_TOKENS_RANCHER.apply(item('secret:local---user-bob22'), deps)).state, 'applied');
  const result = await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-bob'), deps);

  assert.equal(result.state, 'failed');
  assert.equal(result.why, 'kubectl did not authenticate through the helper; the token was written back');
  assert.equal(fs.readFileSync(path.join(disk.root, 'lte-bob', '.env'), 'utf8'), envBefore, 'the .env as it was');
  assert.equal(fs.readFileSync(path.join(disk.root, 'lte-bob', '.kube', 'config'), 'utf8'), kubeBefore, 'the .kube/config as it was');
});

test('M2 and order: a tree whose token changed is skipped, a Secret takes only a token the plan saw, a tree waits for its Secret', async(t) => {
  const disk = await rancherDisk(t);
  let up = true;
  const pod = fakePod(t, {
    root: disk.root, api: disk.api, proof: 'passes', running: () => up,
  });
  const deps = { ...disk.deps, inPod: pod.inPod };
  const report = await MIGRATE_P1_TOKENS_RANCHER.plan(deps);
  const item = (id) => report.items.find((i) => i.id === id);

  // A tree before its person's Secret.
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-bob'), deps), { id: 'tree:lte-bob', state: 'failed', why: 'local---user-bob22\'s Secret holds no token yet: its secret item goes first' });
  assert.deepEqual(pod.calls, [], 'nothing was run');

  // Somebody's newer setup wrote another token after the plan.
  const env = path.join(disk.root, 'lte-bob', '.env');

  fs.writeFileSync(env, fs.readFileSync(env, 'utf8').replace(T.bob, 'token-bobnew:bbbb9999'));
  disk.api.calls.length = 0;
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('secret:local---user-bob22'), deps), { id: 'secret:local---user-bob22', state: 'failed', why: 'none of the planned tokens answers on its Rancher, or each has changed since the plan' });
  assert.ok(!disk.api.calls.some((c) => !c.startsWith('GET ')), 'nothing written');
  assert.deepEqual(disk.worksAsked, [], 'a token the plan did not see is not even tried');
  assert.deepEqual(await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-bob'), deps), { id: 'tree:lte-bob', state: 'skipped', why: 'its token has changed since the plan; plan again' });

  // A pod that is not running: skipped, and the tree untouched.
  assert.equal((await MIGRATE_P1_TOKENS_RANCHER.apply(item('secret:local---user-alice1'), deps)).state, 'applied');
  up = false;
  const treeBefore = snapshot(path.join(disk.root, 'lte-alice'));
  const stopped = await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-alice'), deps);

  assert.equal(stopped.state, 'skipped');
  assert.match(stopped.why, /its pod could not run the change \(no pod runs for lte-alice\): start the workspace and apply again/);
  assert.deepEqual(snapshot(path.join(disk.root, 'lte-alice')), treeBefore);
});

// ── github-tokens ───────────────────────────────────────────────────────────────────────────────

const APP = { metadata: { name: 'lte-workspace' }, spec: { templates: [{ name: 'pod.yaml', content: 'namespace: {{namespace}}\nname: {{install}}\n' }] } };

/** Two of the six legacy trees: one holding its token everywhere, one whose App cannot be read. The rest have no Installation. */
function githubDisk(t) {
  const root = scratch(t, 'gh-disk');
  const legacy = 'lte-pr-19601';
  const tree = path.join(root, legacy);

  write(path.join(tree, '.env'), `HARNESS_PROJECT=${ legacy }\nGH_TOKEN=${ GH_TOKEN }\nGITHUB_TOKEN=${ GH_TOKEN }\nRANCHER_URL=https://r.example\n`);
  write(path.join(tree, '.home', '.config', 'gh', 'hosts.yml'), `github.com:\n    oauth_token: ${ GH_TOKEN }\n    user: alice\n    git_protocol: https\n`);
  write(path.join(tree, '.git-credentials'), `https://alice:${ GH_TOKEN }@github.com\n`);
  fs.mkdirSync(path.join(tree, 'dashboard'), { recursive: true });
  execFileSync('git', ['init', '-q', path.join(tree, 'dashboard')], { env: { PATH: process.env.PATH, HOME: tree } });
  execFileSync('git', ['-C', path.join(tree, 'dashboard'), 'config', 'credential.helper', 'store'], { env: { PATH: process.env.PATH, HOME: tree } });
  write(path.join(root, 'issue-18062', '.env'), `GH_TOKEN=${ GH_TOKEN }\n`);
  for (const name of [legacy, 'issue-18062']) {
    write(path.join(root, name, 'bin', 'dev-shell'), DEV_SHELL_MINTS, { mode: 0o755 });
  }

  const api = fakeApiserver({
    [`${ INSTANCES }/${ legacy }`]:      instance(legacy, 'local---user-alice1'),
    [`${ INSTANCES }/issue-18062`]:      instance('issue-18062', 'local---user-alice1', 'uid-issue-18062', { app: 'gone-app' }),
    [`${ INSTANCES }/lte-somebody-new`]: instance('lte-somebody-new', 'local---user-alice1'),
  });
  const prepared = [];
  const deps = {
    root,
    fs,
    path,
    k8s:       api.k8s,
    instances: async() => ({ items: [...api.objects.entries()].filter(([at]) => at.startsWith(`${ INSTANCES }/`)).map(([, i]) => structuredClone(i)) }),
    apps:      async() => ({ items: [APP] }),
    users:     async() => ({ items: [] }),
    hash:      sha,
    // wsPrepare, faked: a labelled workspace gets the helper laid out; an unlabelled one gets its token written back.
    prepare:   async(workspace) => {
      const labelled = api.objects.get(`${ INSTANCES }/${ workspace }`)?.metadata?.labels?.[CREDENTIAL_HELPER_LABEL] === CREDENTIAL_HELPER_VALUE;

      prepared.push(`${ workspace }:${ labelled ? 'helper' : 'token' }`);
      if (labelled) {
        write(path.join(root, workspace, 'bin', CREDENTIAL_HELPER_NAME), '#!/bin/sh\n', { mode: 0o755 });
      }
    },
    reader:  EXT,
    service: SERVICE,
  };

  return {
    root, tree, legacy, api, deps, prepared,
  };
}

/**
 * The pod for the GitHub check: git, gh and the helper are answered as `works` says, and only under the setup's proof;
 * /seed/dev-proof answers its self-test unless `broker` is false; everything else runs for real.
 */
function githubPod(t, disk, works = ['FILL-OK', 'GIT-OK', 'GH-OK'], { broker = true } = {}) {
  const calls = [];

  async function inPod(workspace, script, { asNode, proof = false } = {}) {
    calls.push({
      workspace, asNode, script, proof,
    });
    if (script.includes('/seed/dev-proof --self-test')) {
      return broker ? 'DEV-PROOF-OK\n' : '';
    }
    if (script === migrateP1TokensGithubVerifyScript()) {
      return proof ? works.join('\n') : 'FILL-FAILED';
    }

    return bash([`WS=${ path.join(disk.root, workspace) }`, 'export HOME=$WS/.home', script].join('\n'), { PATH: process.env.PATH });
  }

  return { inPod, calls };
}

test('github-tokens plan: only the six legacy workspaces, what each holds by kind and path, whether the label changes a render; no token', async(t) => {
  const disk = githubDisk(t);
  const before = snapshot(disk.root);
  const report = await MIGRATE_P1_TOKENS_GITHUB.plan(disk.deps);

  assert.deepEqual(snapshot(disk.root), before);
  assert.deepEqual(disk.api.calls, []);
  assert.ok(!JSON.stringify(report).includes(GH_TOKEN), 'no token in the report');
  assert.deepEqual(report.items.map((i) => i.id), ['github:issue-18062', 'github:lte-pr-19601'], 'a workspace made since is not touched');
  assert.deepEqual(report.notes.left.map((l) => l.workspace), ['lte-e2e-experiment', 'lte-issue-19512', 'lte-issue-7468', 'lte-pr-19726']);
  assert.deepEqual(report.counts, {
    workspaces: 2, left: 4, holding: 2, renderChanges: 1,
  });
  const legacy = report.items[1];

  assert.equal(legacy.uid, 'uid-lte-pr-19601');
  assert.equal(legacy.renderSame, true, 'the label changes no render, so no Bundle is rewritten and no pod restarts');
  assert.equal(report.items[0].renderSame, null, 'its App could not be read');
  assert.deepEqual(legacy.found, {
    envLines: 2, hostsToken: true, gitCredentials: true, storeHelper: true, helper: false,
  });
  assert.equal(legacy.files.hosts, path.join(disk.tree, '.home/.config/gh/hosts.yml'));
});

test('github-tokens apply: labelled and prepared, checked through the helper alone, then the old copies emptied; again is already', async(t) => {
  const disk = githubDisk(t);
  const pod = githubPod(t, disk);
  const deps = { ...disk.deps, inPod: pod.inPod };
  const report = await MIGRATE_P1_TOKENS_GITHUB.plan(deps);
  const legacy = report.items.find((i) => i.workspace === disk.legacy);

  // Not checked, or would re-render: skipped, with nothing asked.
  disk.api.calls.length = 0;
  assert.equal((await MIGRATE_P1_TOKENS_GITHUB.apply(report.items[0], deps)).state, 'skipped');
  assert.deepEqual((await MIGRATE_P1_TOKENS_GITHUB.apply({ ...legacy, renderSame: false }, deps)), { id: legacy.id, state: 'skipped', why: 'the label would change what is rendered, which restarts the pod' });
  assert.deepEqual(disk.api.calls, []);
  // Not the Installation the plan saw.
  assert.deepEqual(await MIGRATE_P1_TOKENS_GITHUB.apply({ ...legacy, uid: 'uid-before-a-rebuild' }, deps), { id: legacy.id, state: 'skipped', why: 'its Installation is not the one the plan saw' });

  assert.deepEqual(await MIGRATE_P1_TOKENS_GITHUB.apply(legacy, deps), { id: legacy.id, state: 'applied' });
  assert.equal(disk.api.objects.get(`${ INSTANCES }/${ disk.legacy }`).metadata.labels[CREDENTIAL_HELPER_LABEL], CREDENTIAL_HELPER_VALUE);
  assert.deepEqual(disk.prepared, [`${ disk.legacy }:helper`]);
  assert.ok(pod.calls.every((c) => c.asNode === true));
  assert.deepEqual(pod.calls.filter((c) => c.proof).map((c) => c.script), [migrateP1TokensGithubVerifyScript()], 'checked under the setup\'s proof, as every command will be');
  assert.equal(fs.readFileSync(path.join(disk.tree, '.env'), 'utf8'), `HARNESS_PROJECT=${ disk.legacy }\nRANCHER_URL=https://r.example\n`);
  assert.equal(fs.readFileSync(path.join(disk.tree, '.home/.config/gh/hosts.yml'), 'utf8'), 'github.com:\n    user: alice\n    git_protocol: https\n');
  assert.equal(fs.readFileSync(path.join(disk.tree, '.git-credentials'), 'utf8'), '', 'emptied, not deleted');
  assert.doesNotMatch(fs.readFileSync(path.join(disk.tree, 'dashboard/.git/config'), 'utf8'), /helper\s*=\s*store/);
  // grep exits 1 when it finds nothing: the token is in no file of the tree.
  assert.equal(spawnSync('grep', ['-rlF', GH_TOKEN, disk.tree]).status, 1);

  pod.calls.length = 0;
  assert.deepEqual(await MIGRATE_P1_TOKENS_GITHUB.apply(legacy, deps), { id: legacy.id, state: 'already' });
  assert.deepEqual(pod.calls, []);
  assert.deepEqual(disk.prepared, [`${ disk.legacy }:helper`], 'not prepared again');
});

test('github-tokens: a check that fails puts it back with the old copies untouched, and restore undoes an applied one', async(t) => {
  const disk = githubDisk(t);
  const pod = githubPod(t, disk, ['FILL-OK', 'GIT-OK']);
  const deps = { ...disk.deps, inPod: pod.inPod };
  const report = await MIGRATE_P1_TOKENS_GITHUB.plan(deps);
  const legacy = report.items.find((i) => i.workspace === disk.legacy);
  const before = snapshot(disk.tree);

  assert.deepEqual(await MIGRATE_P1_TOKENS_GITHUB.apply(legacy, deps), { id: legacy.id, state: 'failed', why: 'GH did not work through the helper; it was put back' });
  assert.ok(!(CREDENTIAL_HELPER_LABEL in disk.api.objects.get(`${ INSTANCES }/${ disk.legacy }`).metadata.labels), 'the label is off');
  assert.deepEqual(disk.prepared, [`${ disk.legacy }:helper`, `${ disk.legacy }:token`], 'prepared again the old way');
  assert.ok(!fs.existsSync(path.join(disk.tree, 'bin', CREDENTIAL_HELPER_NAME)), 'the helper taken out');
  const after = snapshot(disk.tree);

  for (const file of ['.env', '.home/.config/gh/hosts.yml', '.git-credentials', 'dashboard/.git/config']) {
    assert.equal(after[file], before[file], `${ file } untouched`);
  }

  // An applied one, restored.
  const good = githubPod(t, disk);
  const okDeps = { ...disk.deps, inPod: good.inPod };

  assert.equal((await MIGRATE_P1_TOKENS_GITHUB.apply(legacy, okDeps)).state, 'applied');
  assert.deepEqual(await MIGRATE_P1_TOKENS_GITHUB.restore(legacy, okDeps), { id: legacy.id, state: 'restored', why: 'the label is off and the preparation wrote the token back as before B3' });
  assert.ok(!(CREDENTIAL_HELPER_LABEL in disk.api.objects.get(`${ INSTANCES }/${ disk.legacy }`).metadata.labels));
  assert.ok(!fs.existsSync(path.join(disk.tree, 'bin', CREDENTIAL_HELPER_NAME)));
  assert.equal(disk.prepared.at(-1), `${ disk.legacy }:token`);
});

// ── The precondition: a tree is moved only once its commands can carry the proof ─────────────────

test('neither migration moves a tree whose dev-shell mints no ticket, or whose pod has no broker: it waits, untouched', async(t) => {
  const disk = await rancherDisk(t);

  write(path.join(disk.root, 'lte-bob', 'bin', 'dev-shell'), '#!/bin/sh\nexec kubectl exec -- /bin/bash -lc "$1"\n', { mode: 0o755 });
  const report = await MIGRATE_P1_TOKENS_RANCHER.plan(disk.deps);
  const waiting = report.notes.left.find((l) => l.workspace === 'lte-bob');

  assert.match(waiting.why, /waits for the dev-shell change/);
  assert.ok(!report.items.some((i) => i.id === 'tree:lte-bob'), 'not an item: nothing will be done to it');
  assert.ok(report.items.some((i) => i.id === 'secret:local---user-bob22'), 'its person\'s token is still kept: that needs no proof');

  // A pod from before /seed/dev-proof: the tree waits, and nothing in it is rewritten.
  const old = fakePod(t, {
    root: disk.root, api: disk.api, proof: 'passes', broker: false,
  });
  const deps = { ...disk.deps, inPod: old.inPod };
  const item = (id) => report.items.find((i) => i.id === id);

  assert.equal((await MIGRATE_P1_TOKENS_RANCHER.apply(item('secret:local---user-alice1'), deps)).state, 'applied');
  const before = snapshot(path.join(disk.root, 'lte-alice'));
  const result = await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-alice'), deps);

  assert.equal(result.state, 'skipped');
  assert.match(result.why, /waits for \/seed\/dev-proof in its pod/);
  assert.deepEqual(snapshot(path.join(disk.root, 'lte-alice')), before);
  assert.equal(old.calls.length, 1, 'only the self-test was run');

  // A dev-shell put back to an older one after the plan: checked again at apply.
  write(path.join(disk.root, 'lte-alice', 'bin', 'dev-shell'), '#!/bin/sh\n', { mode: 0o755 });
  const fresh = fakePod(t, { root: disk.root, api: disk.api, proof: 'passes' });

  assert.match((await MIGRATE_P1_TOKENS_RANCHER.apply(item('tree:lte-alice'), { ...disk.deps, inPod: fresh.inPod })).why, /waits for the dev-shell change/);
  assert.deepEqual(fresh.calls, [], 'the pod is not even asked');

  // github-tokens, the same.
  const gh = githubDisk(t);

  write(path.join(gh.tree, 'bin', 'dev-shell'), '#!/bin/sh\n', { mode: 0o755 });
  const ghReport = await MIGRATE_P1_TOKENS_GITHUB.plan(gh.deps);

  assert.match(ghReport.notes.left.find((l) => l.workspace === gh.legacy).why, /waits for the dev-shell change/);
  write(path.join(gh.tree, 'bin', 'dev-shell'), DEV_SHELL_MINTS, { mode: 0o755 });
  const legacy = (await MIGRATE_P1_TOKENS_GITHUB.plan(gh.deps)).items.find((i) => i.workspace === gh.legacy);
  const noBroker = githubPod(t, gh, undefined, { broker: false });
  const ghBefore = snapshot(gh.tree);
  const skipped = await MIGRATE_P1_TOKENS_GITHUB.apply(legacy, { ...gh.deps, inPod: noBroker.inPod });

  assert.equal(skipped.state, 'skipped');
  assert.match(skipped.why, /waits for \/seed\/dev-proof/);
  assert.ok(!(CREDENTIAL_HELPER_LABEL in gh.api.objects.get(`${ INSTANCES }/${ gh.legacy }`).metadata.labels), 'not labelled');
  assert.deepEqual(gh.prepared, [], 'not prepared');
  assert.deepEqual(snapshot(gh.tree), ghBefore);
});
