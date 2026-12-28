// Multi-user P1.12b's publication (decision 8 a, D13; spec N5): the release runner publishes the workspace image to
// one public ghcr.io package, tagged by its hash, before the release Job, from a Job in dev-system that alone reads
// the packages token; a hash that has an image already pushes nothing; and the release Job writes the image, by
// digest, into the sha's workspace-image.mjs before build-pkg. The image Job's script runs here over a fake curl and
// a fake workspace-image.sh; server.mjs's image phase over stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  releaseRunnerImageRepo, releaseRunnerImageJob, releaseRunnerImageJobName, releaseRunnerImageOf, releaseRunnerJob,
  RELEASE_RUNNER_IMAGE, RELEASE_RUNNER_IMAGE_SECRET, RELEASE_RUNNER_IMAGE_FILES, RELEASE_RUNNER_IMAGE_NAMESPACE, RELEASE_RUNNER_IMAGES, RELEASE_RUNNER_BUILD,
} from '../dev-api/release-runner.mjs';
import { workspaceImageHash, WORKSPACE_IMAGE_BASE } from '../workspace-image.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.join(here, '..');
const server = fs.readFileSync(path.join(pkg, 'dev-api', 'server.mjs'), 'utf8');
const SHA = 'a'.repeat(40);
const DIGEST = `sha256:${ 'd'.repeat(64) }`;
const TOKEN = 'packages-token-for-the-test';
const failure = (status, message) => Object.assign(new Error(message), { status });

test('the package is the extension repository owner\'s, in lower case; an image is named by digest only', () => {
  assert.equal(releaseRunnerImageRepo('Acme-Co/dev-extension-priv'), 'ghcr.io/acme-co/dev-workspace');
  assert.equal(releaseRunnerImageRepo(''), '');
  assert.equal(releaseRunnerImageRepo('-bad/x'), '');
  const ref = `ghcr.io/acme-co/dev-workspace@${ DIGEST }`;

  assert.deepEqual(releaseRunnerImageOf(`[release] image: ghcr.io/acme-co/dev-workspace:abc describes it\n[release] image: ${ ref } (pushed)\n`), { ref, pushed: true });
  assert.deepEqual(releaseRunnerImageOf(`[release] image: ${ ref } (its hash had an image already: nothing pushed)`), { ref, pushed: false });
  assert.equal(releaseRunnerImageOf('[release] image: ghcr.io/acme-co/dev-workspace:latest (pushed)'), null, 'a tag is not an image the release may name');
  assert.equal(releaseRunnerImageOf('[release] FAILED: no'), null);
});

test('the image Job: dev-system, the base as root and no more, the token from its Secret alone, no account token', () => {
  const job = releaseRunnerImageJob({
    version: '0.3.900', sha: SHA, namespace: 'dev-system', image: 'ghcr.io/acme-co/dev-workspace',
  });
  const pod = job.spec.template.spec;
  const [c] = pod.containers;

  assert.equal(job.metadata.name, releaseRunnerImageJobName('0.3.900'));
  assert.equal(job.metadata.name, 'dev-release-image-0-3-900');
  assert.equal(job.metadata.namespace, 'dev-system', 'not the workspace\'s, whose account reads its own Secrets');
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.serviceAccountName, undefined);
  assert.equal(c.image, RELEASE_RUNNER_IMAGES.node);
  assert.equal(c.image, WORKSPACE_IMAGE_BASE, 'a fresh container of the image\'s own base, as workspace-image.sh asks');
  assert.deepEqual(c.securityContext, { runAsUser: 0, runAsNonRoot: false, allowPrivilegeEscalation: false });
  assert.ok(!c.securityContext.privileged && !c.securityContext.capabilities);
  assert.ok(!pod.volumes.some((v) => v.hostPath), 'nothing of the node');
  const secretRefs = c.env.filter((e) => e.valueFrom);

  assert.deepEqual(secretRefs, [{ name: 'PACKAGES_TOKEN', valueFrom: { secretKeyRef: { name: RELEASE_RUNNER_IMAGE_SECRET, key: 'token' } } }]);
  assert.equal(RELEASE_RUNNER_IMAGE_SECRET, 'dev-release-packages');
  assert.deepEqual(pod.volumes.find((v) => v.name === 'src').configMap.items, [
    { key: 'workspace-image.mjs', path: 'pkg/dev-extension/workspace-image.mjs' }, { key: 'workspace-image.sh', path: 'scripts/workspace-image.sh' },
  ]);
  assert.deepEqual(Object.values(RELEASE_RUNNER_IMAGE_FILES), ['pkg/dev-extension/workspace-image.mjs', 'scripts/workspace-image.sh']);
  assert.doesNotMatch(JSON.stringify(job), /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_/);
});

/** The image Job's script in a scratch directory, over a fake curl and a fake workspace-image.sh. */
function imageRun({ present = false, token = TOKEN, anonPull = true } = {}) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-image-'));
  const src = path.join(top, 'src');
  const bin = path.join(top, 'bin');
  const state = path.join(top, 'state');

  fs.mkdirSync(path.join(src, 'pkg', 'dev-extension'), { recursive: true });
  fs.mkdirSync(path.join(src, 'scripts'), { recursive: true });
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  fs.copyFileSync(path.join(pkg, 'workspace-image.mjs'), path.join(src, 'pkg', 'dev-extension', 'workspace-image.mjs'));
  if (present) {
    fs.writeFileSync(path.join(state, 'present'), '');
  }
  // The registry: a bearer for a Basic login, and a manifest's digest once something is present.
  fs.writeFileSync(path.join(bin, 'curl'), `#!/bin/bash
echo "$*" >> "${ state }/curl.args"
for a in "$@"; do case "$a" in
  *"/token?"*"pull,push"*) echo '{"token":"bearer-from-the-test"}'; exit 0 ;;
  *"/token?"*) ${ anonPull ? `echo '{"token":"anon-from-the-test"}'; exit 0` : 'exit 22' } ;;
  *"/manifests/"*) [ -f "${ state }/present" ] || exit 22; printf 'HTTP/2 200\\r\\ndocker-content-digest: ${ DIGEST }\\r\\n\\r\\n'; exit 0 ;;
esac; done
exit 2
`, { mode: 0o755 });
  fs.writeFileSync(path.join(src, 'scripts', 'workspace-image.sh'), `#!/bin/bash
echo "decision=$WORKSPACE_IMAGE_DECISION args=$* token=\${PACKAGES_TOKEN:-unset} config=$(cat "$HOME/.docker/config.json")" > "${ state }/script"
touch "${ state }/present"
`, { mode: 0o755 });
  const run = spawnSync('bash', ['-c', RELEASE_RUNNER_IMAGE], {
    encoding: 'utf8',
    env:      {
      PATH: `${ bin }:${ process.env.PATH }`, SHA, VERSION: '0.3.900', PKG: 'dev-extension', IMAGE: 'ghcr.io/acme-co/dev-workspace', PACKAGES_TOKEN: token, IMAGE_SRC: src, IMAGE_WORK: path.join(top, 'work'),
    },
  });
  const read = (f) => (fs.existsSync(path.join(state, f)) ? fs.readFileSync(path.join(state, f), 'utf8') : '');

  return {
    ...run, script: read('script'), curl: read('curl.args'), top,
  };
}

test('a hash with an image already pushes nothing, and names that image by digest', async() => {
  const run = imageRun({ present: true });
  const hash = await workspaceImageHash();

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(run.script, '', 'workspace-image.sh never ran');
  assert.match(run.stdout, new RegExp(`\\[release\\] image: \\S+ describes ghcr.io/acme-co/dev-workspace:${ hash }`));
  assert.deepEqual(releaseRunnerImageOf(run.stdout), { ref: `ghcr.io/acme-co/dev-workspace@${ DIGEST }`, pushed: false });
  assert.match(run.curl, new RegExp(`/v2/acme-co/dev-workspace/manifests/${ hash }`));
  const basic = Buffer.from(`release:${ TOKEN }`).toString('base64');

  for (const secret of [TOKEN, basic, 'bearer-from-the-test']) {
    assert.ok(!run.stdout.includes(secret) && !run.stderr.includes(secret) && !run.curl.includes(secret), 'no credential is printed or put on a command line');
  }
  assert.match(run.curl, /-H @\S+\/\.bearer /, 'curl reads the bearer from a file');
});

test('a new hash is built and pushed once, under its hash, with the token in crane\'s config and nowhere else', async() => {
  const run = imageRun();
  const hash = await workspaceImageHash();

  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.script, new RegExp(`^decision=8a args=--push ghcr.io/acme-co/dev-workspace:${ hash } token=unset config=\\{"auths":\\{"ghcr.io":\\{"auth":"${ Buffer.from(`release:${ TOKEN }`).toString('base64') }"\\}\\}\\}`));
  assert.deepEqual(releaseRunnerImageOf(run.stdout), { ref: `ghcr.io/acme-co/dev-workspace@${ DIGEST }`, pushed: true });
  assert.ok(!run.stdout.includes(TOKEN) && !run.curl.includes(TOKEN));
});

test('a private ghcr.io package (anonymous pull refused) fails the image job before a release can bake an unpullable digest', () => {
  const run = imageRun({ present: true, anonPull: false });

  assert.notEqual(run.status, 0);
  assert.match(run.stdout + run.stderr, /not anonymously pullable on ghcr\.io \(package is private\)/);
  assert.equal(releaseRunnerImageOf(run.stdout), null);
});

test('no token, no push: the Job fails and says so', () => {
  const run = imageRun({ token: '' });

  assert.equal(run.status, 1);
  assert.match(run.stdout, /\[release\] FAILED: the packages token is empty; nothing was published/);
  assert.equal(run.script, '');
});

test('the release Job is handed the image by digest alone, and writes it into the sha\'s workspace-image.mjs before build-pkg', () => {
  const ref = `ghcr.io/acme-co/dev-workspace@${ DIGEST }`;
  const env = (image) => releaseRunnerJob({
    version: '0.3.900', sha: SHA, workspace: 'lte-x', helper: 'helper', image,
  }).spec.template.spec.initContainers.find((c) => c.name === 'build').env;

  assert.deepEqual(env(ref).find((e) => e.name === 'WORKSPACE_IMAGE_REF'), { name: 'WORKSPACE_IMAGE_REF', value: ref });
  assert.equal(env('ghcr.io/acme-co/dev-workspace:latest').find((e) => e.name === 'WORKSPACE_IMAGE_REF'), undefined);
  assert.equal(env('').find((e) => e.name === 'WORKSPACE_IMAGE_REF'), undefined);

  const at = RELEASE_RUNNER_BUILD.indexOf('if [ -n "${WORKSPACE_IMAGE_REF:-}" ]; then');
  const block = RELEASE_RUNNER_BUILD.slice(at, RELEASE_RUNNER_BUILD.indexOf('\nfi\n', at) + 3);

  assert.ok(at > RELEASE_RUNNER_BUILD.indexOf('tests: node --test') && at < RELEASE_RUNNER_BUILD.indexOf('$RUN yarn build-pkg'), 'after the tests, before the build');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'mu-image-build-'));
  const file = path.join(top, 'pkg', 'dev-extension', 'workspace-image.mjs');
  const run = (text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);

    return spawnSync('bash', ['-c', `say() { echo "[release] $*"; }\nfail() { echo "[release] FAILED: $*"; exit 1; }\n${ block }\necho "logs=$L"`], {
      cwd: top, encoding: 'utf8', env: { PATH: process.env.PATH, PKG: 'dev-extension', WORKSPACE_IMAGE_REF: ref, L: '/release/logs' },
    });
  };
  const named = run("// head\nexport const WORKSPACE_IMAGE_RELEASED = '';\nexport const OTHER = 1;\n");

  assert.equal(named.status, 0, named.stdout + named.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), `// head\nexport const WORKSPACE_IMAGE_RELEASED = '${ ref }';\nexport const OTHER = 1;\n`);
  assert.match(named.stdout, /image: this release names ghcr\.io\/acme-co\/dev-workspace@sha256:d{64}/);
  assert.match(named.stdout, /^logs=\/release\/logs$/m, 'the step leaves L, the logs folder the build writes into, as it was');
  const older = run('export const OTHER = 1;\n');

  assert.equal(older.status, 0);
  assert.match(older.stdout, /has no line for the released image, so this release names none/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'export const OTHER = 1;\n');
});

/** server.mjs's image phase (releaseRunnerImageStart and releaseRunnerImageFollow) over stubs. */
function imageRig({
  secret = true, compare = 'behind', files = true, job = null, log = '', makes = true,
} = {}) {
  const block = server.slice(server.indexOf('function releaseRunnerFailed('), server.indexOf('\n}\n', server.indexOf('async function jobDeleted(')) + 2) + server.slice(server.indexOf('async function releaseRunnerImageStart('), server.indexOf('\n}\n', server.indexOf('async function releaseRunnerImageFollow(')) + 2);
  const it = {
    calls: [], made: [], locks: [], kicks: [], removed: false, logs: [],
  };
  const deps = {
    RELEASE_RUNNER_IMAGE_NAMESPACE,
    RELEASE_RUNNER_IMAGE_SECRET,
    RELEASE_RUNNER_IMAGE_FILES,
    RELEASE_RUNNER_LOCK_FILE:    '/lock',
    RELEASE_RUNNER_FOLLOW_MS:    3000,
    releaseRunnerRepo:           () => 'Acme-Co/dev-extension-priv',
    releaseRunnerImageRepo,
    releaseRunnerImageJob,
    releaseRunnerImageOf,
    failure,
    console:                     { log: (line) => it.logs.push(line) },
    fs:                          { rmSync: () => { it.removed = true; } },
    releaseRunnerLockWrite:      (lock) => it.locks.push(lock),
    releaseRunnerMakeJob:        async(state, lock, image) => (makes ? it.made.push([lock.job, image]) : Promise.reject(new Error('no room for it'))),
    releaseRunnerKick:           (ms) => it.kicks.push(ms),
    githubRaw:                   async(p) => {
      it.calls.push(`github ${ p }`);
      if (p.includes('/compare/')) {
        return new Response(JSON.stringify({ status: compare }));
      }
      if (!files) {
        throw failure(404, 'Not Found');
      }

      return new Response(`text of ${ p.split('/contents/')[1] }`);
    },
    k8sText:                     async() => log,
    k8s:                         async(p, init = {}) => {
      it.calls.push(`${ init.method || 'GET' } ${ p }${ init.headers?.accept ? ' (metadata)' : '' }`);
      if (p.endsWith(`/secrets/${ RELEASE_RUNNER_IMAGE_SECRET }`)) {
        if (!secret) {
          throw failure(404, 'not found');
        }

        return { metadata: { name: RELEASE_RUNNER_IMAGE_SECRET } };
      }
      if (p.includes('/pods?labelSelector=')) {
        return { items: [{ metadata: { name: 'image-pod' } }] };
      }
      if (init.method === 'POST' && p.endsWith('/jobs')) {
        return { metadata: { uid: 'job-uid' } };
      }
      if (init.method === 'POST') {
        it.configMap = JSON.parse(init.body);

        return {};
      }
      if (p.includes('/jobs/') && init.method === 'DELETE') {
        job = null;
      }
      if (p.includes('/jobs/') && !init.method) {
        if (job === null) {
          throw failure(404, 'no job');
        }

        return job;
      }

      return {};
    },
  };
  const names = Object.keys(deps);
  const fns = new Function(...names, `${ block }\nreturn { releaseRunnerImageStart, releaseRunnerImageFollow };`)(...names.map((n) => deps[n]));

  return { ...fns, it };
}

const LOCK = {
  version: '0.3.900', sha: SHA, workspace: 'lte-x', namespace: 'dev-lte-x', job: 'dev-release-0-3-900', at: '2026-12-08T12:00:00.000Z',
};

test('server.mjs: the image Job is made only with a packages token, for a sha on main, from the sha\'s own two files', async() => {
  const none = imageRig({ secret: false });

  assert.equal(await none.releaseRunnerImageStart(LOCK), '');
  assert.match(none.it.logs[0], /no workspace image is published: dev-system has no dev-release-packages Secret/);
  assert.deepEqual(none.it.calls, ['GET /api/v1/namespaces/dev-system/secrets/dev-release-packages (metadata)'], 'the token itself is never read');
  const branch = imageRig({ compare: 'diverged' });

  assert.equal(await branch.releaseRunnerImageStart(LOCK), '');
  assert.match(branch.it.logs[0], /is not on main \(diverged\)/);
  const old = imageRig({ files: false });

  assert.equal(await old.releaseRunnerImageStart(LOCK), '');
  assert.match(old.it.logs[0], /has no pkg\/dev-extension\/workspace-image\.mjs/);

  const rig = imageRig();

  assert.equal(await rig.releaseRunnerImageStart(LOCK), 'dev-release-image-0-3-900');
  assert.ok(rig.it.calls.includes(`github /repos/Acme-Co/dev-extension-priv/contents/scripts/workspace-image.sh?ref=${ SHA }`));
  assert.deepEqual(rig.it.configMap.data, {
    'workspace-image.mjs': 'text of pkg/dev-extension/workspace-image.mjs?ref=' + SHA, 'workspace-image.sh': 'text of scripts/workspace-image.sh?ref=' + SHA,
  });
  assert.deepEqual(rig.it.configMap.metadata.ownerReferences, [{ apiVersion: 'batch/v1', kind: 'Job', name: 'dev-release-image-0-3-900', uid: 'job-uid' }]);
  assert.ok(rig.it.calls.indexOf('POST /apis/batch/v1/namespaces/dev-system/jobs') < rig.it.calls.indexOf('POST /api/v1/namespaces/dev-system/configmaps'));

  // One of that name from before: a finished one is deleted and its name waited for, a running one is not touched.
  const at = '/apis/batch/v1/namespaces/dev-system/jobs';
  const again = imageRig({ job: { status: { succeeded: 1 } } });

  assert.equal(await again.releaseRunnerImageStart(LOCK), 'dev-release-image-0-3-900');
  assert.deepEqual(again.it.calls.filter((c) => c.includes('/jobs')), [`GET ${ at }/dev-release-image-0-3-900`, `DELETE ${ at }/dev-release-image-0-3-900?propagationPolicy=Background`, `GET ${ at }/dev-release-image-0-3-900`, `POST ${ at }`]);
  await assert.rejects(imageRig({ job: { status: { active: 1 } } }).releaseRunnerImageStart(LOCK), { status: 409 });
});

test('server.mjs: the image Job followed: running waits, failed fails the release, done makes the release Job with the image', async() => {
  const lock = { ...LOCK, image: { job: 'dev-release-image-0-3-900', state: 'publishing' } };
  const running = imageRig({ job: { status: { active: 1 } } });
  const state = { release: {} };

  await running.releaseRunnerImageFollow(state, lock);
  assert.deepEqual(running.it.kicks, [5000]);
  assert.equal(state.release.step, 'image');
  assert.equal(running.it.made.length, 0);

  const failed = imageRig({ job: { status: { failed: 1 } }, log: '[release] image: x\n[release] FAILED: scripts/workspace-image.sh did not build and push it; nothing was published\n' });
  const failedState = { release: {} };

  await failed.releaseRunnerImageFollow(failedState, lock);
  assert.equal(failedState.release.state, 'failed');
  assert.match(failedState.release.why, /^The workspace image could not be published: scripts\/workspace-image\.sh did not build and push it/);
  assert.ok(failed.it.removed, 'the lock is let go');
  assert.equal(failed.it.made.length, 0);

  const ref = `ghcr.io/acme-co/dev-workspace@${ DIGEST }`;
  const done = imageRig({ job: { status: { succeeded: 1 } }, log: `[release] image: ${ ref } (pushed)\n` });
  const doneState = { release: {} };

  await done.releaseRunnerImageFollow(doneState, lock);
  assert.deepEqual(done.it.made, [['dev-release-0-3-900', ref]]);
  assert.equal(done.it.locks[0].image.state, 'published');
  assert.equal(done.it.locks[0].image.ref, ref);
  assert.deepEqual(doneState.release.image, { ref, pushed: true });

  // The image is published and the release's own Job is refused: failed, and the lock let go.
  const refused = imageRig({ job: { status: { succeeded: 1 } }, log: `[release] image: ${ ref } (pushed)\n`, makes: false });
  const refusedState = { release: {} };

  await refused.releaseRunnerImageFollow(refusedState, lock);
  assert.deepEqual([refusedState.release.state, refusedState.release.why], ['failed', 'The Job could not be made: no room for it. Nothing was published.']);
  assert.ok(refused.it.removed && !refused.it.kicks.length);
});
