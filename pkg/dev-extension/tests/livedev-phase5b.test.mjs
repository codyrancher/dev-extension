// Live dev Phase 5b: the release runner and Job (docs/live-dev/plan.md §8, "Phase 5b, as built").
//
// What is checked here, in node:
//   - scripts/release-site.sh is publish-local.sh's middle: publish-local.sh as it was before this phase and as it is
//     now, each run whole over the same `charts` branch in a throwaway checkout whose origin is a local bare
//     repository, push included, publish the same site, commit and output (helm's clock aside). With
//     RELEASE_SITE_CHARTS (a clone of the real `charts` branch), RELEASE_SITE_HELM (the alpine/helm image's own helm)
//     and RELEASE_SITE_VERSION / RELEASE_SITE_DIST / RELEASE_SITE_KEEP, the same over the real branch;
//   - the `ship` message template's words;
//   - POST /live/shipped: forwarded to the holder, taken from the slot's own workspace only;
//   - the runner, run from server.mjs over a fake cluster: newer than the index or nothing, the lock, only what an
//     experiment shipped, one release at a time, the backstop, the Job followed to its end, and GET /live's `release`;
//   - the Job's spec, and its four steps' scripts run as they are against local repositories: fetch, build (with
//     stand-ins for yarn and the tests), site (the real release-site.sh) and push (only a sha on main, only over the
//     `charts` fetch saw);
//   - the Live tab's Ship: its request on the wire, the view of the release, admins only;
//   - the sizes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as runner from '../dev-api/release-runner.mjs';
import {
  RELEASE_RUNNER_IMAGES, RELEASE_RUNNER_RESOURCES, RELEASE_RUNNER_STEPS, RELEASE_RUNNER_FETCH, RELEASE_RUNNER_BUILD, RELEASE_RUNNER_SITE, RELEASE_RUNNER_PUSH,
  RELEASE_RUNNER_PENDING_MS, RELEASE_RUNNER_STALE_LOCK_MS, RELEASE_RUNNER_BACKSTOP_MS, RELEASE_RUNNER_YARN_CACHE,
  releaseRunnerVersions, releaseRunnerNext, releaseRunnerJobName, releaseRunnerShipPrompt, releaseRunnerShippedRefusal, releaseRunnerTake, releaseRunnerDecide,
  releaseRunnerJob, releaseRunnerSteps, releaseRunnerOutcome, releaseRunnerLog, releaseRunnerView, releaseRunnerNote,
} from '../dev-api/release-runner.mjs';
import { MESSAGE_TEMPLATES, setupRequest } from '../dev-api/workspace-setup.mjs';
import { writeForwardWanted } from '../dev-api/write-forward.mjs';
import { credentialHelperSource } from '../workspace-credential.mjs';
import { EXT_SERVICES_URL } from '../dev-api/external-services.mjs';
import { liveShipRequest, liveReleaseView, LIVE_ASK_TITLE } from '../live-panel.mjs';
import { devApiSource, devApiAsSent } from './dev-api-shipped.mjs';
import { livedevP5bShare, LIVEDEV_P5B_SCATTERED, LIVEDEV_P5A_DEV_API } from './livedev-p5b-share.mjs';
import { livedevP5cShare, LIVEDEV_P5C_SCATTERED } from './livedev-p5c-share.mjs';
import { siteRig, compareSites, siteFiles, siteHas } from './livedev-p5b-site.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const ROOT = path.join(PKG, '..', '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const server = read('dev-api/server.mjs');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'livedev-p5b-'));

process.on('exit', () => fs.rmSync(scratch, { recursive: true, force: true }));
let dirs = 0;
const freshDir = (name = 'd') => {
  const dir = path.join(scratch, `${ name }-${ ++dirs }`);

  fs.mkdirSync(dir, { recursive: true });

  return dir;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));
const scriptOf = (vue) => /<script>\n([\s\S]*?)<\/script>/.exec(vue)[1];
/** The commit before Phase 5b: publish-local.sh as it was, read from git where the checkout has its history. */
const BEFORE = '33c6c0e1';
const WS = 'lte-dx-exp';
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

/** One top-level declaration of server.mjs, from its first line to the line that closes it. */
function slice(head, close = '\n}\n') {
  const start = server.indexOf(head);

  assert.ok(start >= 0, `server.mjs has ${ head }`);

  return server.slice(start, server.indexOf(close, start) + close.length);
}

function built(stubs, code, expression) {
  const names = Object.keys(stubs);

  // eslint-disable-next-line no-new-func
  return new Function(...names, `${ code }\nreturn ${ expression };`)(...names.map((n) => stubs[n]));
}

function gitShow(rev, file) {
  try {
    return execFileSync('git', ['-c', 'safe.directory=*', '-C', ROOT, 'show', `${ rev }:${ file }`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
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
  return spawnSync('bash', ['-c', script], {
    cwd, env: gitSealed(env), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

function must(cwd, script, env = {}) {
  const r = sh(cwd, script, env);

  assert.equal(r.status, 0, `${ script.split('\n')[0] }: ${ r.stderr || r.stdout }`);

  return r.stdout;
}

const TOOLS = ['bash', 'git', 'tar', 'gzip', 'sha256sum', 'find', 'sort', 'sed'].every(siteHas);

// ── 1. release-site.sh is publish-local.sh's middle ─────────────────────────────────────────────────

test('release-site.sh: publish-local.sh publishes, byte for byte but for helm\'s clock, what it did before Phase 5b, over the same charts branch', { timeout: 600_000 }, (t) => {
  const old = gitShow(BEFORE, 'scripts/publish-local.sh');

  if (!old || !TOOLS) {
    t.skip(!old ? `no history to read publish-local.sh at ${ BEFORE } from` : 'this machine lacks the tools node:24 has');

    return;
  }
  const now = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-local.sh'), 'utf8');
  const top = freshDir('site');
  const rig = siteRig({
    top, chartTemplate: path.join(ROOT, 'scripts', 'chart-template'), releaseSite: fs.readFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), 'utf8'), helm: process.env.RELEASE_SITE_HELM || '',
  });
  const real = process.env.RELEASE_SITE_CHARTS || '';
  const keep = Number(process.env.RELEASE_SITE_KEEP) || (real ? 10 : 3);
  let seedTree = real;

  // With no real branch, one made by the script as it was: three versions, then a fourth that drops the first.
  if (!seedTree) {
    const seed = rig.remote('');

    for (const v of ['0.0.1', '0.0.2', '0.0.3']) {
      seedTree = rig.publish({
        script: old, bare: seed, version: v, keep,
      }).tree;
    }
  }
  const cases = process.env.RELEASE_SITE_VERSION
    ? [{ version: process.env.RELEASE_SITE_VERSION, dist: process.env.RELEASE_SITE_DIST || '' }]
    : [{ version: '0.0.4', dist: '' }, { version: '0.0.3', dist: '' }];
  const before = siteFiles(seedTree);

  for (const { version, dist } of cases) {
    const a = rig.publish({
      script: old, bare: rig.remote(seedTree), version, dist, keep,
    });
    const b = rig.publish({
      script: now, bare: rig.remote(seedTree), version, dist, keep,
    });

    assert.deepEqual(compareSites(a.tree, b.tree, version), [], `${ version }: the two sites differ`);
    assert.equal(b.printed, a.printed, `${ version }: what the two printed`);
    assert.equal(b.commit, a.commit, `${ version }: the commit (no parent, the author, the message)`);
    assert.match(b.commit, new RegExp(`^\\|Rig Publisher\\|rig@example\\.invalid\\|dev-extension ${ version.replace(/\./g, '\\.') } \\(keeps ${ keep } versions\\)$`));
    assert.equal(b.count, 1, 'charts is one commit');
    const listed = fs.readFileSync(path.join(b.tree, 'index.yaml'), 'utf8').match(/^ {4}version: .*$/gm).map((l) => l.slice(13));

    assert.ok(listed.includes(version), `${ version } is listed`);
    assert.ok(listed.length <= keep, `${ keep } versions at most (${ listed.length })`);
    console.log(`# release-site.sh, ${ version } over ${ real ? 'the real charts branch' : 'a branch the old script made' } (${ before.length } files) with ${ process.env.RELEASE_SITE_HELM ? 'the image\'s helm' : 'a stand-in helm' }: the same ${ siteFiles(b.tree).length } files; ${ b.printed.trim().split('\n')[1] }`);
  }
});

test('release-site.sh is publish-local.sh\'s middle: the workstation runs it with its own docker helm, and nothing of the middle is left behind', () => {
  const now = fs.readFileSync(path.join(ROOT, 'scripts', 'publish-local.sh'), 'utf8');
  const site = fs.readFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), 'utf8');

  assert.match(now, /^DOCKER=\/usr\/bin\/docker$/m);
  assert.match(now, /HELM="\$DOCKER run --rm --user \$\(id -u\):\$\(id -g\) -v \$WORK:\/w -w \/w alpine\/helm:3\.16\.3" PKG=\$PKG REPO_URL=\$REPO_URL KEEP=\$KEEP \\\n {2}GIT_NAME="\$\(git -C "\$ROOT" config user\.name\)" GIT_EMAIL="\$\(git -C "\$ROOT" config user\.email\)" "\$ROOT\/scripts\/release-site\.sh" "\$WORK" "\$ROOT" "\$V"\n/);
  // Still the workstation's: the build, the fetch of charts, and the push.
  assert.match(now, /yarn build-pkg \$PKG/);
  assert.match(now, /git -C "\$ROOT" fetch -q origin charts 2>\/dev\/null/);
  assert.match(now, /git -C "\$SITE" push -q -f "\$\(git -C "\$ROOT" remote get-url origin\)" charts:charts/);
  for (const moved of ['package "chart/$PKG"', 'repo index', 'head -n -"$KEEP"', 'files.txt', 'commit -q']) {
    assert.ok(!now.includes(moved), `publish-local.sh no longer has ${ moved }`);
    assert.ok(site.includes(moved), `release-site.sh has ${ moved }`);
  }
  // Nothing in it reaches the network: the callers fetch and push their own ways.
  assert.doesNotMatch(site.replace(/^#.*$/gm, ''), /\bgit\b[^\n]*\b(push|fetch|clone|pull|ls-remote)\b|\bcurl\b|\bwget\b/);
  assert.ok(fs.statSync(path.join(ROOT, 'scripts', 'release-site.sh')).mode & 0o100, 'executable');
});

// ── 2. The ship template ─────────────────────────────────────────────────────────────────────────────

test('the ship template: named in MESSAGE_TEMPLATES, accepted on POST /workspaces, written by dev-api with the checklist in order', () => {
  assert.deepEqual(MESSAGE_TEMPLATES, ['review', 'review-again', 'address-feedback', 'fix', 'ship']);
  assert.equal(setupRequest({ name: WS, create: false, message: { template: 'ship', title: 'Live dev', find: 'any' } }).message.template, 'ship');
  const words = releaseRunnerShipPrompt({ workspace: WS, main: '0.3.811', newest: '0.3.812' });
  const order = [
    'commit any work that is not committed yet',
    'git fetch origin main && git rebase origin/main',
    'for g in scripts/gen-*.mjs; do node "$g" >/dev/null || exit 1; done',
    'git status --porcelain` must print nothing',
    'node --test pkg/dev-extension/tests/*.test.mjs',
    'one patch above the higher of main\'s version',
    'release.index.newest',
    'no Co-Authored-By line',
    'git push origin HEAD:main',
    '"$CLAUDE_HARNESS_API/live/shipped"',
  ];
  let at = 0;

  for (const step of order) {
    const found = words.indexOf(step, at);

    assert.ok(found >= at, `"${ step }" comes next in the template`);
    at = found;
  }
  assert.match(words, /^Ship this experiment \(lte-dx-exp\): the owner pressed Ship in the Live tab\./);
  assert.match(words, /When this was sent, main said 0\.3\.811 and the index's newest was 0\.3\.812, so 0\.3\.813; read both again after the rebase\./);
  assert.match(words, /\{\\"sha\\":\\"\$\(git rev-parse HEAD\)\\"\}/, 'the sha pushed, from the checkout');
  assert.match(words, /Stop at the first step that fails, say which and why, and push nothing\./);
  assert.match(words, /Never run scripts\/publish-local\.sh or scripts\/install-local\.sh/);
  assert.ok(words.length < 4000, `short enough to type into a pane: ${ words.length }`);
  assert.doesNotMatch(releaseRunnerShipPrompt({ workspace: WS }), /When this was sent/, 'no numbers when none were read');
  // The rule it states: one patch above the higher of the two.
  assert.equal(releaseRunnerNext('0.3.811', '0.3.812'), '0.3.813');
  assert.equal(releaseRunnerNext('0.3.99', '0.3.100'), '0.3.101');
  assert.equal(releaseRunnerNext('', ''), '0.0.1');
  // dev-api writes it for an experiment only, with the two versions read as it is sent.
  const branch = slice('async function templatePrompt(');

  assert.match(branch, /if \(template === 'ship'\) \{\n[^\n]*\n {4}if \(repo !== RELEASE_RUNNER_REPO\) \{\n {6}throw failure\(400,/);
  assert.match(branch, /const \[main, index\] = await Promise\.all\(\[releaseRunnerVersionAt\('main'\)\.catch\(\(\) => ''\), releaseRunnerIndex\(\{ fresh: true \}\)\]\);\n\n {4}return releaseRunnerShipPrompt\(\{ workspace, main, newest: index\.newest \}\);/);
  assert.ok(branch.indexOf("template === 'ship'") < branch.indexOf('pr > 0'), 'before the pull-request check: a ship is about no pull request');
});

// ── 3. POST /live/shipped ────────────────────────────────────────────────────────────────────────────

test('POST /live/shipped: an agent\'s route, forwarded to the holder like /live/hold, taken from the slot\'s own workspace only', () => {
  assert.equal(writeForwardWanted('POST', '/live/shipped'), true, 'made by the holder');
  assert.match(server, /\['POST', \/\^\\\/live\\\/shipped\$\/, async\(m, url, body, req\) => releaseRunnerShipped\(body, req\)\],/);
  assert.match(server, /'\/live\/shipped': \{\n {6}post: \{\n {8}operationId: 'liveShipped',/);
  const binding = { workspace: WS, namespace: `dev-${ WS }-extension-live`, removing: false };

  assert.equal(releaseRunnerShippedRefusal({ sha: SHA, binding, callerWorkspace: WS }), null);
  assert.equal(releaseRunnerShippedRefusal({ sha: 'abc123', binding, callerWorkspace: WS }).status, 400);
  assert.equal(releaseRunnerShippedRefusal({ sha: SHA.toUpperCase(), binding, callerWorkspace: WS }).status, 400, 'the route lowers it first');
  assert.match(releaseRunnerShippedRefusal({ sha: SHA, binding, callerWorkspace: '' }).message, /from no workspace/);
  assert.equal(releaseRunnerShippedRefusal({ sha: SHA, binding, callerWorkspace: '' }).status, 403);
  assert.equal(releaseRunnerShippedRefusal({ sha: SHA, binding: null, callerWorkspace: WS }).status, 409);
  assert.equal(releaseRunnerShippedRefusal({ sha: SHA, binding: { ...binding, removing: true }, callerWorkspace: WS }).status, 409);
  const other = releaseRunnerShippedRefusal({ sha: SHA, binding, callerWorkspace: 'lte-pr-1' });

  assert.equal(other.status, 403);
  assert.match(other.message, /The live slot is lte-dx-exp's; only its Ship is published, and this came from lte-pr-1\./);
  // A page's write through the aggregator is nobody's workspace: refused, as the service-proxy road is.
  assert.match(slice('async function releaseRunnerShipped('), /const workspace = req\?\.devCaller \? '' : \(await callerOf\(req\)\)\.workspace;\n {2}const refused = releaseRunnerShippedRefusal\(\{ sha, binding: await liveSlotBound\(\), callerWorkspace: workspace \}\);\n\n {2}if \(refused\) \{\n {4}throw failure\(refused\.status, refused\.message\);/);
});

// ── 4. The runner, from server.mjs, over a fake cluster ──────────────────────────────────────────────

/**
 * The runner's block of server.mjs, run: its own fs under a scratch RELEASE_ROOT, and stand-ins for GitHub (a commit's
 * package.json, main's head), dev-extension-repo's index, the apiserver (Jobs, their pods and logs), the clock's
 * timers (kept, and run when the test says), the hub, the Lease and the caller.
 */
function runnerRig({ holder = true } = {}) {
  const root = freshDir('release');
  const cluster = {
    jobs: new Map(), pods: new Map(), logs: new Map(), posted: [], deleted: [], down: false,
  };
  const github = {
    versions: { [SHA]: '0.3.812', [SHA2]: '0.3.813', main: '0.3.811' }, head: SHA, reads: [], refuse: new Set(),
  };
  const index = { versions: ['0.3.811', '0.3.809'], fail: '' };
  const timers = [];
  const published = [];
  const said = [];
  const binding = { value: { workspace: WS, namespace: `dev-${ WS }-extension-live`, removing: false } };
  const caller = { workspace: WS };
  const stubs = {
    ...runner,
    path,
    fs,
    RELEASE_ROOT:          root,
    AUTO_HOST:             'dev-api-test-1',
    EXT_SERVICES_URL,
    credentialHelperSource,
    auto:                  { holder },
    console:               { log: (...a) => said.push(a.join(' ')), error: (...a) => said.push(a.join(' ')) },
    hubPublish:            (fn) => published.push(fn('/live')),
    setTimeout:            (fn, ms) => {
      // The runner's own looks, told from the shipped route's bound on its wait.
      const timer = {
        fn, ms, on: true, look: /releaseRunnerPass/.test(String(fn)),
      };

      timers.push(timer);

      return timer;
    },
    clearTimeout:          (timer) => {
      if (timer) {
        timer.on = false;
      }
    },
    failure:               (status, message) => Object.assign(new Error(message), { status }),
    // Phase 5c's look after the runner's own (the install, the checks, the rollback): run for real in
    // tests/livedev-phase5c.test.mjs; here the runner's Job alone.
    releaseVerifyLook:     async() => {},
    releaseVerifyKick:     () => {},
    secretFromStores:      async(key) => ({ GIT_NAME: 'Owner', GIT_EMAIL: 'owner@example.invalid' })[key] || '',
    liveSlotBound:         async() => binding.value,
    callerOf:              async() => caller,
    githubRaw:             async(apiPath) => {
      github.reads.push(apiPath);
      const ref = /[?&]ref=([^&]+)/.exec(apiPath)?.[1];

      if (apiPath.includes('/commits/main')) {
        return { text: async() => `${ github.head }\n` };
      }
      if (github.refuse.has(ref) || !(ref in github.versions)) {
        throw Object.assign(new Error('external-services-api answered 404'), { github: 404 });
      }

      return { text: async() => JSON.stringify({ name: 'dev-extension', version: github.versions[ref] }) };
    },
    fetch:                 async(url) => {
      assert.equal(url, runner.RELEASE_RUNNER_INDEX);
      if (index.fail) {
        throw new Error(index.fail);
      }

      return { ok: true, status: 200, text: async() => `apiVersion: v1\nentries:\n  dev-extension:\n${ index.versions.map((v) => `  - name: dev-extension\n    version: ${ v }\n`).join('') }` };
    },
    k8s:                   async(apiPath, init = {}) => {
      if (cluster.down) {
        throw Object.assign(new Error('the apiserver did not answer'), { status: 0 });
      }
      const jobAt = /^\/apis\/batch\/v1\/namespaces\/([^/]+)\/jobs(?:\/([^/?]+))?(\?.*)?$/.exec(apiPath);

      if (jobAt && init.method === 'POST') {
        const job = JSON.parse(init.body);

        cluster.posted.push(job);
        if (cluster.jobs.has(job.metadata.name)) {
          throw Object.assign(new Error('exists'), { status: 409 });
        }
        cluster.jobs.set(job.metadata.name, { ...job, status: {} });

        return job;
      }
      if (jobAt && init.method === 'DELETE') {
        cluster.deleted.push(jobAt[2]);
        cluster.jobs.delete(jobAt[2]);

        return {};
      }
      if (jobAt && jobAt[2]) {
        if (!cluster.jobs.has(jobAt[2])) {
          throw Object.assign(new Error('not found'), { status: 404 });
        }

        return cluster.jobs.get(jobAt[2]);
      }
      const podsAt = /^\/api\/v1\/namespaces\/([^/]+)\/pods\?labelSelector=(.*)$/.exec(apiPath);

      if (podsAt) {
        const job = decodeURIComponent(podsAt[2]).replace('job-name=', '');

        return { items: cluster.pods.has(job) ? [cluster.pods.get(job)] : [] };
      }
      throw Object.assign(new Error(`the rig has no ${ apiPath }`), { status: 404 });
    },
    k8sText:               async(apiPath) => {
      const m = /pods\/([^/]+)\/log\?container=([a-z]+)&tailLines=400$/.exec(apiPath);

      return cluster.logs.get(`${ m[1] }/${ m[2] }`) || '';
    },
  };
  const code = slice('const RELEASE_RUNNER_LOCK_FILE = ', '\n// -- HTTP ');
  const api = built(stubs, code, '{ releaseRunnerPass, releaseRunnerShipped, releaseRunnerAnswer, releaseRunnerHeld, releaseRunnerKick }');
  const lockFile = path.join(root, runner.RELEASE_RUNNER_LOCK);
  const stateFile = path.join(root, runner.RELEASE_RUNNER_STATE);

  return {
    ...api,
    root,
    cluster,
    github,
    index,
    timers,
    published,
    said,
    binding,
    caller,
    stubs,
    lock:  () => (fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, 'utf8')) : null),
    state: () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : null),
    /** The timers the runner set and has not cancelled, run once each, in order, as the clock would. */
    async tick() {
      const due = timers.filter((tm) => tm.on);

      timers.length = 0;
      for (const tm of due) {
        tm.on = false;
        await tm.fn();
        await settle();
      }
      await api.releaseRunnerHeld.running;
      await settle();
    },
    /** The Job's pod: each step's state, and its log. */
    pod(job, steps, logs = {}) {
      const status = (state) => (state === 'running' ? { running: { startedAt: '2026-11-16T20:00:00Z' } }
        : state === 'waiting' ? { waiting: { reason: 'PodInitializing' } }
          : { terminated: { exitCode: state === 'ok' ? 0 : (state.exit ?? 1), reason: state === 'ok' ? 'Completed' : (state.reason || 'Error'), startedAt: '2026-11-16T20:00:00Z', finishedAt: '2026-11-16T20:01:00Z' } });
      const name = `${ job }-x7k2p`;

      cluster.pods.set(job, {
        metadata: { name, creationTimestamp: '2026-11-16T20:00:00Z' },
        status:   {
          initContainerStatuses: ['fetch', 'build', 'site'].map((n) => ({ name: n, state: status(steps[n] || 'waiting') })),
          containerStatuses:     [{ name: 'push', state: status(steps.push || 'waiting') }],
        },
      });
      for (const [step, text] of Object.entries(logs)) {
        cluster.logs.set(`${ name }/${ step }`, text);
      }
    },
    finish(job, how) {
      const j = cluster.jobs.get(job);

      j.status = how === 'ok' ? { succeeded: 1, conditions: [{ type: 'Complete', status: 'True' }] } : { failed: 1, conditions: [{ type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded' }] };
    },
  };
}

const shipped = (rig, sha = SHA, req = {}) => rig.releaseRunnerShipped({ sha }, req);

test('the runner: a shipped sha newer than the index takes the lock and makes Job dev-release-<v> in the experiment\'s namespace, followed to ready', async() => {
  const rig = runnerRig();
  const answer = await shipped(rig);
  const job = rig.cluster.posted[0];

  assert.equal(rig.cluster.posted.length, 1, 'one Job');
  assert.equal(job.metadata.name, 'dev-release-0-3-812');
  assert.equal(job.metadata.namespace, `dev-${ WS }`);
  assert.equal(job.spec.template.spec.serviceAccountName, 'dev-workspace');
  assert.equal(job.spec.template.spec.initContainers[0].env.find((e) => e.name === 'SHA').value, SHA);
  assert.equal(job.spec.template.spec.initContainers[0].env.find((e) => e.name === 'RELEASE_GIT_HELPER').value, credentialHelperSource({ service: EXT_SERVICES_URL }));
  assert.deepEqual(job.spec.template.spec.initContainers[2].env.filter((e) => /^GIT_/.test(e.name)).map((e) => e.value), ['Owner', 'owner@example.invalid'], 'the charts commit\'s author is the owner\'s GIT_NAME and GIT_EMAIL');
  assert.deepEqual(rig.lock(), {
    version: '0.3.812', sha: SHA, workspace: WS, namespace: `dev-${ WS }`, job: 'dev-release-0-3-812', by: 'dev-api-test-1', at: rig.lock().at,
  });
  assert.equal(answer.release.state, 'building');
  assert.equal(answer.release.job, 'dev-release-0-3-812');
  assert.match(answer.note, /^Building 0\.3\.812 from aaaaaaaaaaaa in Job dev-release-0-3-812 \(dev-lte-dx-exp\)\./);
  assert.deepEqual(rig.github.reads.filter((p) => p.includes('contents')), [`/repos/codyrancher/dev-extension-priv/contents/pkg/dev-extension/package.json?ref=${ SHA }`]);
  assert.equal(rig.state().main.sha, SHA, 'main\'s head as the backstop read it, beside the shipped sha');

  // Its pod, step by step: the log streams into the record, and every change is pushed on /live.
  rig.pod('dev-release-0-3-812', { fetch: 'ok', build: 'running' }, { fetch: '[release] fetch: ok\n', build: '[release] install: yarn install --frozen-lockfile, from the shared cache\n' });
  const pushedBefore = rig.published.filter(Boolean).length;

  await rig.tick();
  let view = await rig.releaseRunnerAnswer();

  assert.equal(view.state, 'building');
  assert.equal(view.step, 'build');
  assert.deepEqual(view.steps.map((s) => `${ s.name }:${ s.state }`), ['fetch:ok', 'build:running', 'site:waiting', 'push:waiting']);
  assert.equal(view.log, '== fetch ==\n[release] fetch: ok\n== build ==\n[release] install: yarn install --frozen-lockfile, from the shared cache');
  assert.ok(rig.published.filter(Boolean).length > pushedBefore, 'pushed on /live');
  // Nothing moved: nothing written, nothing pushed.
  const quiet = rig.published.length;

  await rig.tick();
  assert.equal(rig.published.length, quiet, 'a look that changed nothing pushes nothing');

  rig.pod('dev-release-0-3-812', {
    fetch: 'ok', build: 'ok', site: 'ok', push: 'ok',
  }, { push: '[release] pushed charts: dev-extension 0.3.812; dev-extension-repo serves it within ~15 s\n' });
  rig.finish('dev-release-0-3-812', 'ok');
  await rig.tick();
  view = await rig.releaseRunnerAnswer();
  assert.equal(view.state, 'published');
  assert.equal(rig.lock(), null, 'the lock let go when the Job finished');
  assert.match(view.log, /\[release\] pushed charts: dev-extension 0\.3\.812/);
  // dev-extension-repo lists it a little later.
  rig.index.versions = ['0.3.812', '0.3.811'];
  await rig.tick();
  view = await rig.releaseRunnerAnswer();
  assert.equal(view.state, 'ready');
  // Since Phase 5c an open admin page installs it as the person (tests/livedev-phase5c.test.mjs).
  assert.match(view.why, /dev-extension-repo lists 0\.3\.812\. It needs an admin page: an open one installs it as you, else the next one to load\./);
  assert.ok(view.listedAt);
  assert.equal(rig.cluster.posted.length, 1, 'still one Job: the Job installs nothing and nothing else is made');
});

test('the runner: a failing step publishes nothing, the lock goes, and the log\'s FAILED line is the why', async() => {
  const rig = runnerRig();

  await shipped(rig);
  rig.pod('dev-release-0-3-812', { fetch: 'ok', build: { exit: 1 } }, {
    build: '[release] tests: node --test pkg/dev-extension/tests/*.test.mjs\nℹ tests 1800\nℹ pass 1799\nℹ fail 1\n✖ failing tests:\n✖ the thing\n[release] FAILED: the tests failed (exit 1); nothing was published\n',
  });
  rig.finish('dev-release-0-3-812', 'failed');
  await rig.tick();
  const view = await rig.releaseRunnerAnswer();

  assert.equal(view.state, 'failed');
  assert.equal(view.why, 'the tests failed (exit 1): nothing was published.');
  assert.match(view.log, /✖ failing tests:\n✖ the thing\n\[release\] FAILED: the tests failed/);
  assert.deepEqual(view.steps.map((s) => s.state), ['ok', 'failed', 'waiting', 'waiting']);
  assert.equal(rig.lock(), null);
  // Without a line of its own (killed for memory), the step says how it ended.
  assert.equal(releaseRunnerOutcome({ status: { failed: 1 } }, [{ name: 'build', state: 'failed', exitCode: 137, reason: 'OOMKilled' }], '').why, 'The build step ended out of memory: nothing was published.');
  assert.equal(releaseRunnerOutcome({ status: { failed: 1, conditions: [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded', message: 'Job was active longer than specified deadline' }] } }, [], '').why, 'The Job failed (DeadlineExceeded: Job was active longer than specified deadline): nothing was published.');
});

test('the runner: only a sha an experiment shipped is ever built; a newer main from the workstation is not, the backstop included', async() => {
  const rig = runnerRig();

  // main moved to a newer version from the workstation, and nothing was shipped.
  rig.github.versions.main = '0.3.820';
  rig.github.head = 'c'.repeat(40);
  await rig.releaseRunnerPass();
  for (let i = 0; i < 3; i++) {
    rig.releaseRunnerKick();
    await rig.tick();
  }
  assert.equal(rig.cluster.posted.length, 0, 'no Job');
  assert.equal(rig.github.reads.length, 0, 'not even a read of GitHub: the backstop reads main only while a shipped sha waits');
  assert.equal((await rig.releaseRunnerAnswer()).state, 'idle');
  // And the decision has no way to be told about main: it reads what was shipped.
  assert.deepEqual(releaseRunnerDecide({ state: { shipped: [] }, index: { versions: ['0.3.811'], newest: '0.3.811' } }), { act: 'idle' });
  // From a workspace that does not hold the slot: refused, and nothing taken.
  rig.caller.workspace = 'lte-pr-1';
  await assert.rejects(shipped(rig), (e) => e.status === 403);
  assert.equal(rig.state(), null, 'nothing kept');
  // From a page through the aggregator: nobody's workspace, refused.
  rig.caller.workspace = WS;
  await assert.rejects(shipped(rig, SHA, { devCaller: { username: 'admin' } }), (e) => e.status === 403);
  // Not the holder: it is taken (the route is forwarded there anyway), and nothing is run here.
  const follower = runnerRig({ holder: false });

  await shipped(follower);
  assert.equal(follower.cluster.posted.length, 0);
  assert.equal(follower.state().shipped[0].state, 'pending');
});

test('the runner: not newer than the index publishes nothing, said; an index it cannot read waits; GitHub not showing the sha yet is asked again, then dropped', async() => {
  const rig = runnerRig();

  rig.index.versions = ['0.3.812', '0.3.811'];
  const same = await shipped(rig);

  assert.equal(rig.cluster.posted.length, 0);
  assert.equal(same.release.state, 'skipped');
  assert.equal(same.note, 'Nothing is built for aaaaaaaaaaaa: The charts index lists 0.3.812 already: there is nothing to publish.');
  rig.github.versions[SHA2] = '0.3.810';
  assert.match((await shipped(rig, SHA2)).note, /0\.3\.810 is not newer than 0\.3\.812, the newest the charts index lists/);

  const blind = runnerRig();

  blind.index.fail = 'connect ECONNREFUSED';
  const waits = await shipped(blind);

  assert.equal(waits.release.state, 'waiting');
  assert.match(waits.release.pending.why, /The charts index could not be read \(connect ECONNREFUSED\)/);
  assert.equal(blind.cluster.posted.length, 0);
  blind.index.fail = '';
  await blind.tick();
  assert.equal(blind.cluster.posted.length, 1, 'built once the index answers');

  // GitHub has not caught up with the push: asked again in 15 s, then on the backstop.
  const lag = runnerRig();

  lag.github.refuse.add(SHA);
  const queued = await shipped(lag);

  assert.equal(queued.release.state, 'queued');
  assert.match(queued.note, /^Taken: the runner reads aaaaaaaaaaaa's version from GitHub \(GitHub did not give its package\.json/);
  assert.deepEqual(lag.timers.filter((tm) => tm.on && tm.look).map((tm) => tm.ms), [15_000]);
  lag.github.refuse.delete(SHA);
  await lag.tick();
  await lag.tick();
  assert.equal(lag.cluster.posted.length, 1, 'built once GitHub has it');
  // Past RELEASE_RUNNER_PENDING_MS it is dropped: the push it stood for did not happen.
  const at = new Date(Date.now() - RELEASE_RUNNER_PENDING_MS - 1000).toISOString();

  assert.equal(releaseRunnerDecide({ state: { shipped: [{ sha: SHA, at, state: 'pending' }] }, index: { versions: [], newest: '' } }).act, 'drop');
  assert.equal(releaseRunnerDecide({ state: { shipped: [{ sha: SHA, at: new Date().toISOString(), state: 'pending' }] }, index: { versions: [], newest: '' } }).act, 'read');
  assert.equal(releaseRunnerDecide({ state: { shipped: [{ sha: SHA, at, version: 'next', state: 'pending' }] }, index: { versions: [], newest: '' } }).act, 'drop');
  // The backstop's clock: every RELEASE_RUNNER_BACKSTOP_MS, and once a little after start for a release a restart left.
  assert.equal(RELEASE_RUNNER_BACKSTOP_MS, 180_000);
  assert.match(server, /\n {2}setTimeout\(releaseRunnerKick, 20_000\);\n {2}setInterval\(releaseRunnerKick, RELEASE_RUNNER_BACKSTOP_MS\);\n/);
});

test('the runner: one release at a time, ever: a second Ship waits for the lock, and only the newest waiting one is built after it', async() => {
  const rig = runnerRig();

  await shipped(rig);
  rig.github.versions['d'.repeat(40)] = '0.3.814';
  const second = await shipped(rig, SHA2);

  assert.equal(rig.cluster.posted.length, 1, 'no second Job while the first holds the lock');
  assert.equal(second.release.state, 'building', 'the lock is the first\'s');
  assert.equal(second.release.pending.sha, SHA2);
  await shipped(rig, 'd'.repeat(40));
  assert.deepEqual(rig.state().shipped.map((e) => e.state), ['started', 'superseded', 'pending'], 'the newer Ship supersedes the one still waiting');
  // A second look while one runs runs after it, never beside it.
  const a = rig.releaseRunnerPass();
  const b = rig.releaseRunnerPass();

  assert.equal(a, b, 'the same look');
  await a;
  // The lock itself is an exclusive create: a process that finds it is never a second holder of it.
  assert.match(slice('function releaseRunnerLockTake('), /fs\.writeFileSync\(RELEASE_RUNNER_LOCK_FILE, JSON\.stringify\(lock\), \{ flag: 'wx' \}\);/);
  assert.deepEqual(releaseRunnerDecide({ state: { shipped: [{ sha: SHA2, at: new Date().toISOString(), version: '0.3.813', state: 'pending' }] }, lock: { job: 'x' }, index: { versions: [], newest: '' } }), { act: 'follow' });
  // The first ends; the newest waiting one is built next, and the superseded one never.
  rig.pod('dev-release-0-3-812', {
    fetch: 'ok', build: 'ok', site: 'ok', push: 'ok',
  });
  rig.finish('dev-release-0-3-812', 'ok');
  // The Job read finished, the version of the one waiting read, then its Job: a look each.
  for (let i = 0; i < 6 && rig.cluster.posted.length < 2; i++) {
    await rig.tick();
  }
  assert.deepEqual(rig.cluster.posted.map((j) => j.metadata.name), ['dev-release-0-3-812', 'dev-release-0-3-814']);
  assert.equal(rig.lock().version, '0.3.814');
  assert.deepEqual(rig.state().history.map((h) => `${ h.version }:${ h.state }`), ['0.3.812:published']);
});

test('the runner: a Job gone from under its lock is said once the lock is old enough; one of the same name from before is replaced; the apiserver away is waited out', async() => {
  const rig = runnerRig();

  await shipped(rig);
  rig.cluster.jobs.delete('dev-release-0-3-812');
  await rig.tick();
  assert.ok(rig.lock(), 'a fresh lock is a Job still being made: kept');
  const lock = rig.lock();

  fs.writeFileSync(path.join(rig.root, 'lock.json'), JSON.stringify({ ...lock, at: new Date(Date.now() - RELEASE_RUNNER_STALE_LOCK_MS - 1000).toISOString() }));
  await rig.tick();
  const view = await rig.releaseRunnerAnswer();

  assert.equal(rig.lock(), null);
  assert.equal(view.state, 'failed');
  assert.equal(view.why, 'Job dev-release-0-3-812 is gone from dev-lte-dx-exp (the workspace deleted, or the Job by hand): nothing was published.');

  // A finished Job of the name (a branch's test of the same version) is deleted, then the Job made.
  const again = runnerRig();

  again.cluster.jobs.set('dev-release-0-3-812', { metadata: { name: 'dev-release-0-3-812' }, status: { failed: 1 } });
  await shipped(again);
  assert.deepEqual(again.cluster.deleted, ['dev-release-0-3-812']);
  assert.equal(again.cluster.jobs.get('dev-release-0-3-812').spec.template.spec.serviceAccountName, 'dev-workspace');
  // One still running with no lock is nobody's to stop: the release fails, said, and the lock goes.
  const busy = runnerRig();

  busy.cluster.jobs.set('dev-release-0-3-812', { metadata: { name: 'dev-release-0-3-812' }, status: { active: 1 } });
  const refused = await shipped(busy);

  assert.equal(refused.release.state, 'failed');
  assert.match(refused.release.why, /^The Job could not be made: dev-release-0-3-812 is still running in dev-lte-dx-exp, and no lock says whose\. Nothing was published\.$/);
  assert.equal(busy.lock(), null);
  // The apiserver away: the Job is read again later, the lock kept.
  const away = runnerRig();

  await shipped(away);
  away.cluster.down = true;
  await away.tick();
  assert.ok(away.lock());
  assert.deepEqual(away.timers.filter((tm) => tm.on && tm.look).map((tm) => tm.ms), [9_000]);
});

// ── 5. The Job's spec ────────────────────────────────────────────────────────────────────────────────

test('the Job: in the experiment\'s namespace as dev-workspace, no token in it, images pinned, measured limits, nice 19 behind the load gate', () => {
  const helper = credentialHelperSource({ service: EXT_SERVICES_URL });
  const job = releaseRunnerJob({
    version: '0.3.812', sha: SHA, workspace: WS, helper, gitName: 'Owner', gitEmail: 'owner@example.invalid',
  });
  const pod = job.spec.template.spec;
  const all = [...pod.initContainers, ...pod.containers];

  assert.equal(releaseRunnerJobName('0.3.812'), 'dev-release-0-3-812');
  assert.equal(job.metadata.namespace, 'dev-lte-dx-exp');
  assert.deepEqual(job.metadata.labels, { app: 'dev-release', 'dev.rancher.io/release': '0.3.812', 'dev.rancher.io/workspace': WS });
  assert.equal(pod.serviceAccountName, 'dev-workspace');
  assert.equal(pod.automountServiceAccountToken, false, 'no token by default');
  assert.equal(pod.restartPolicy, 'Never');
  assert.equal(job.spec.backoffLimit, 0);
  assert.equal(job.spec.activeDeadlineSeconds, 45 * 60);
  assert.deepEqual(pod.securityContext, {
    runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, runAsNonRoot: true,
  });
  assert.deepEqual(all.map((c) => c.name), RELEASE_RUNNER_STEPS);
  assert.deepEqual(pod.initContainers.map((c) => c.name), ['fetch', 'build', 'site']);
  // The account's token only where the credential service is asked: never where the branch's code runs.
  const tokenIn = all.filter((c) => (c.volumeMounts || []).some((m) => m.name === 'account')).map((c) => c.name);

  assert.deepEqual(tokenIn, ['fetch', 'push']);
  assert.deepEqual(pod.volumes.find((v) => v.name === 'account').projected.sources.map((s) => Object.keys(s)[0]), ['serviceAccountToken', 'configMap', 'downwardAPI']);
  assert.ok(all.filter((c) => c.name === 'fetch' || c.name === 'push').every((c) => c.volumeMounts.find((m) => m.name === 'account').mountPath === '/var/run/secrets/kubernetes.io/serviceaccount'), 'where B3\'s helper reads it');
  // No token anywhere in the Job: the helper is code, and every variable is named.
  assert.equal(all.find((c) => c.name === 'fetch').env.find((e) => e.name === 'RELEASE_GIT_HELPER').value, helper);
  assert.deepEqual([...new Set(all.flatMap((c) => c.env.map((e) => e.name)))].sort(), ['GATE_SECONDS', 'GIT_EMAIL', 'GIT_NAME', 'KEEP', 'PKG', 'RELEASE_GIT_HELPER', 'REMOTE', 'REPO', 'REPO_URL', 'SHA', 'VERSION', 'YARN_CACHE_FOLDER']);
  assert.ok(all.every((c) => !(c.envFrom || []).length), 'no secret mounted as environment');
  assert.ok(!pod.volumes.some((v) => v.secret), 'no secret volume');
  assert.doesNotMatch(JSON.stringify(job), /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|x-access-token:|Bearer [A-Za-z0-9]/, 'no token\'s shape anywhere');
  // Images: pinned by digest, at least two weeks old (their dates are in RELEASE_RUNNER_IMAGES's comment).
  assert.deepEqual(RELEASE_RUNNER_IMAGES, {
    node: 'node:24.21.0-bookworm@sha256:64af3819f9275802414d7cdc38c27e9d82bd564dec4d4da87d008255d36c63b4',
    helm: 'alpine/helm:3.16.3@sha256:ed9dfc49d43d034df3f9880eb777caf0183e5156508672478b80412c63f3db4f',
  });
  assert.deepEqual(all.map((c) => c.image), [RELEASE_RUNNER_IMAGES.node, RELEASE_RUNNER_IMAGES.node, RELEASE_RUNNER_IMAGES.helm, RELEASE_RUNNER_IMAGES.node]);
  assert.ok(all.every((c) => /@sha256:[0-9a-f]{64}$/.test(c.image)));
  // Limits from the measurement, every step with requests and limits.
  assert.ok(all.every((c) => c.resources === RELEASE_RUNNER_RESOURCES[c.name] && c.resources.requests.cpu && c.resources.limits.memory));
  assert.deepEqual(RELEASE_RUNNER_RESOURCES.build, { requests: { cpu: '1', memory: '2Gi' }, limits: { cpu: '3', memory: '10Gi' } });
  // The build: the shared yarn cache, nice 19 and idle I/O, behind the load gate.
  const build = pod.initContainers[1];

  assert.deepEqual(build.volumeMounts.find((m) => m.name === 'yarn-cache'), { name: 'yarn-cache', mountPath: '/yarn-cache' });
  assert.deepEqual(pod.volumes.find((v) => v.name === 'yarn-cache'), { name: 'yarn-cache', hostPath: { path: RELEASE_RUNNER_YARN_CACHE, type: 'Directory' } });
  assert.equal(RELEASE_RUNNER_YARN_CACHE, '/var/lib/rancher/dev-workspaces/.shared/yarn');
  assert.deepEqual(build.command, ['/bin/bash', '-c', RELEASE_RUNNER_BUILD]);
  assert.match(RELEASE_RUNNER_BUILD, /RUN="nice -n 19"\ncommand -v ionice >\/dev\/null 2>&1 && RUN="\$RUN ionice -c 3"/);
  for (const step of ['yarn install --frozen-lockfile', 'node --test pkg/$PKG/tests/*.test.mjs', 'yarn build-pkg "$PKG"']) {
    assert.ok(RELEASE_RUNNER_BUILD.includes(`$RUN ${ step }`), `${ step }, niced`);
  }
  assert.match(RELEASE_RUNNER_BUILD, /gate\(\) \{ load=\$\(cut -d\. -f1 "\$LOADAVG" 2>\/dev\/null \|\| echo 0\); \[ "\$load" -le \$\(\(CORES \* 3 \/ 2\)\) \]; \}/);
  assert.ok(RELEASE_RUNNER_BUILD.indexOf('while ! gate; do') < RELEASE_RUNNER_BUILD.indexOf('$RUN yarn install'), 'the gate first');
  assert.equal(build.env.find((e) => e.name === 'GATE_SECONDS').value, '600');
  // The site step is the commit's own release-site.sh in alpine/helm; the push step the only one that writes GitHub.
  assert.match(RELEASE_RUNNER_SITE, /bash "\$R\/src\/scripts\/release-site\.sh" "\$R\/work" "\$R\/src" "\$VERSION"/);
  assert.deepEqual(pod.initContainers[2].env.filter((e) => ['KEEP', 'REPO_URL'].includes(e.name)).map((e) => e.value), ['10', 'http://10.43.200.80']);
  assert.ok([RELEASE_RUNNER_FETCH, RELEASE_RUNNER_BUILD, RELEASE_RUNNER_SITE].every((s) => !/\bpush\b[^\n]*charts/.test(s)), 'only push pushes');
  assert.match(RELEASE_RUNNER_PUSH, /git merge-base --is-ancestor "\$SHA" "\$MAIN"/);
  assert.match(RELEASE_RUNNER_PUSH, /push -q --force-with-lease="charts:\$EXPECT" "\$REMOTE" charts:charts/);
  // Nothing installs: no Rancher, no catalog, no kubectl anywhere in the Job.
  assert.doesNotMatch(JSON.stringify(job), /clusterrepo|uiplugin|action=upgrade|kubectl|catalog\.cattle\.io/i);
  assert.equal(job.spec.ttlSecondsAfterFinished, 24 * 60 * 60);
});

// ── 6. The Job's steps, run ─────────────────────────────────────────────────────────────────────────

/**
 * A local stand-in for dev-extension-priv on GitHub: `main` with two releases, a branch `exp` not on main, and a
 * `charts` branch laid out by release-site.sh itself. Bare, and answering a fetch of any sha, as GitHub does.
 */
function stepRepos() {
  const top = freshDir('job');
  const work = path.join(top, 'work');
  const bin = path.join(top, 'bin');
  const id = '-c user.name=t -c user.email=t@example.invalid';

  fs.mkdirSync(path.join(work, 'pkg', 'dev-extension'), { recursive: true });
  fs.mkdirSync(path.join(work, 'scripts'), { recursive: true });
  fs.mkdirSync(bin);
  fs.copyFileSync(path.join(ROOT, 'scripts', 'release-site.sh'), path.join(work, 'scripts', 'release-site.sh'));
  must(top, `cp -R ${ JSON.stringify(path.join(ROOT, 'scripts', 'chart-template')) } ${ JSON.stringify(path.join(work, 'scripts', 'chart-template')) }`);
  const version = (v) => fs.writeFileSync(path.join(work, 'pkg', 'dev-extension', 'package.json'), `{\n  "name": "dev-extension",\n  "version": "${ v }"\n}\n`);
  // The stand-in helm (livedev-p5b-site.mjs's), for the site step; and a yarn and node --test for the build.
  siteRig({ top: path.join(top, 'helm'), chartTemplate: '', releaseSite: '' });
  fs.copyFileSync(path.join(top, 'helm', 'bin', 'helm'), path.join(bin, 'helm'));
  fs.chmodSync(path.join(bin, 'helm'), 0o755);
  fs.writeFileSync(path.join(bin, 'yarn'), [
    '#!/bin/bash',
    'echo "$(nice)" >> "$RELEASE_DIR/nice.txt"',
    'case "$1" in',
    '  install) echo "Done in 0.4s." ;;',
    '  build-pkg) d="dist-pkg/$2-$VERSION"; mkdir -p "$d"; echo built > "$d/$2-$VERSION.umd.min.js"; echo chunk > "$d/$2-$VERSION.umd.min.1.js"; echo "Done in 1.0s." ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'node'), [
    '#!/bin/bash',
    '[ "$1" = --test ] || exec "$REAL_NODE" "$@"',
    'echo "$(nice)" >> "$RELEASE_DIR/nice.txt"',
    'if [ -n "${TESTS_FAIL:-}" ]; then printf "✔ one\\n✖ two (3ms)\\nℹ tests 2\\nℹ pass 1\\nℹ fail 1\\n\\n✖ failing tests:\\n\\ntest at pkg/dev-extension/tests/x.test.mjs:1:1\\n✖ two (3ms)\\n  AssertionError: 1 !== 2\\n"; exit 1; fi',
    'printf "✔ one\\nℹ tests 1\\nℹ pass 1\\nℹ fail 0\\n"',
    '',
  ].join('\n'), { mode: 0o755 });
  version('0.3.811');
  must(work, `git init -q -b main && git add -A && git ${ id } commit -q -m "Release 0.3.811"`);
  version('0.3.812');
  must(work, `git ${ id } commit -q -am "Release 0.3.812"`);
  const onMain = must(work, 'git rev-parse HEAD').trim();

  must(work, 'git checkout -q -b exp');
  version('0.3.813');
  must(work, `git ${ id } commit -q -am "A branch's test of a failing release"`);
  const onBranch = must(work, 'git rev-parse HEAD').trim();

  must(work, 'git checkout -q main');
  // charts, as the workstation would have left it: 0.3.811, laid out by release-site.sh with the stand-in helm.
  const site = path.join(top, 'seed');
  const dist = path.join(work, 'dist-pkg', 'dev-extension-0.3.811');

  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'dev-extension-0.3.811.umd.min.js'), 'old\n');
  must(top, `PATH=${ bin }:$PATH GIT_NAME=w GIT_EMAIL=w@example.invalid bash ${ JSON.stringify(path.join(work, 'scripts', 'release-site.sh')) } ${ JSON.stringify(site) } ${ JSON.stringify(work) } 0.3.811`);
  fs.rmSync(path.join(work, 'dist-pkg'), { recursive: true, force: true });
  const remote = path.join(top, 'remote.git');

  must(top, `git clone -q --bare ${ JSON.stringify(work) } ${ JSON.stringify(remote) } && git -C ${ JSON.stringify(remote) } config uploadpack.allowAnySHA1InWant true && git -C ${ JSON.stringify(remote) } config uploadpack.allowFilter true`);
  must(top, `git -C ${ JSON.stringify(path.join(site, 'site')) } push -q ${ JSON.stringify(remote) } charts:charts`);
  const charts = () => must(top, `git -C ${ JSON.stringify(remote) } rev-parse charts`).trim();

  /** One step's script as the Job runs it, with the scratch emptyDir as R and the stand-ins first on the PATH. */
  const run = (script, env) => sh(top, script, {
    PATH: `${ bin }:${ process.env.PATH }`, REAL_NODE: process.execPath, REPO: 'codyrancher/dev-extension-priv', REMOTE: remote, PKG: 'dev-extension', KEEP: '10', REPO_URL: 'http://10.43.200.80', GIT_NAME: 'Owner', GIT_EMAIL: 'owner@example.invalid', ...env,
  });

  return {
    top, remote, onMain, onBranch, charts, run, bin,
  };
}

const failedLine = (out) => (/^\[release\] FAILED: .*$/m.exec(out) || [''])[0];

test('the Job\'s steps, run: fetch the exact sha and charts, build it niced, lay the site out with release-site.sh, push charts over what fetch saw', { timeout: 120_000 }, (t) => {
  if (!TOOLS) {
    t.skip('this machine lacks the tools node:24 has');

    return;
  }
  const repos = stepRepos();
  const R = path.join(repos.top, 'release-ok');
  const env = { RELEASE_DIR: R, SHA: repos.onMain, VERSION: '0.3.812' };
  const before = repos.charts();
  const fetch = repos.run(RELEASE_RUNNER_FETCH, env);

  assert.equal(fetch.status, 0, fetch.stdout + fetch.stderr);
  assert.equal(must(R, 'git -C src rev-parse HEAD').trim(), repos.onMain);
  assert.match(fetch.stdout, /^\[release\] checked out [0-9a-f]{40}: t: Release 0\.3\.812$/m);
  assert.equal(fs.readFileSync(path.join(R, 'charts.sha'), 'utf8').trim(), before);
  assert.match(fetch.stdout, new RegExp(`^\\[release\\] charts is at ${ before.slice(0, 12) }, listing 0\\.3\\.811 $`, 'm'));
  assert.ok(fs.existsSync(path.join(R, 'work', 'site', 'index.yaml')));
  assert.equal(fs.readFileSync(path.join(R, 'fetch', 'home', '.gitconfig'), 'utf8').includes(`helper = ${ R }/fetch/bin/git-credential-dev`), true, 'git asks B3\'s helper for github.com, in this step\'s HOME');

  const build = repos.run(RELEASE_RUNNER_BUILD, { ...env, LOADAVG: path.join(repos.top, 'loadavg'), GATE_SECONDS: '0' });

  assert.equal(build.status, 0, build.stdout + build.stderr);
  assert.deepEqual(build.stdout.split('\n').filter((l) => l.startsWith('[release] ')), [
    '[release] install: yarn install --frozen-lockfile, from the shared cache',
    '[release] tests: node --test pkg/dev-extension/tests/*.test.mjs',
    '[release] build: yarn build-pkg dev-extension',
    '[release] built dist-pkg/dev-extension-0.3.812: 2 files',
  ]);
  assert.match(build.stdout, /^ℹ tests 1\nℹ pass 1\nℹ fail 0$/m);
  const ours = os.getPriority();

  assert.deepEqual(fs.readFileSync(path.join(R, 'nice.txt'), 'utf8').trim().split('\n').map(Number), [1, 2, 3].map(() => Math.min(ours + 19, 19)), 'the install, the tests and the build at nice 19');

  const site = repos.run(RELEASE_RUNNER_SITE, env);

  assert.equal(site.status, 0, site.stdout + site.stderr);
  assert.match(site.stdout, /^\[release\] site: committed [0-9a-f]+, "dev-extension 0\.3\.812 \(keeps 10 versions\)"$/m);
  assert.match(site.stdout, /^index lists 2 version\(s\): 0\.3\.811 0\.3\.812 $/m);

  const push = repos.run(RELEASE_RUNNER_PUSH, env);

  assert.equal(push.status, 0, push.stdout + push.stderr);
  assert.match(push.stdout, new RegExp(`^\\[release\\] push: ${ repos.onMain } is on main \\(main is at ${ repos.onMain.slice(0, 12) }\\)$`, 'm'));
  assert.match(push.stdout, /^\[release\] pushed charts: dev-extension 0\.3\.812; dev-extension-repo serves it within ~15 s$/m);
  assert.notEqual(repos.charts(), before);
  assert.equal(must(repos.top, `git -C ${ JSON.stringify(repos.remote) } rev-list --count charts`).trim(), '1', 'charts is still one commit');
  const listed = must(repos.top, `git -C ${ JSON.stringify(repos.remote) } show charts:index.yaml`).match(/^ {4}version: .*$/gm).map((l) => l.trim());

  assert.deepEqual(listed.sort(), ['version: 0.3.811', 'version: 0.3.812']);
  assert.equal(fs.readFileSync(path.join(R, 'work', 'site', '.git', 'objects', 'info', 'alternates'), 'utf8').trim(), `${ R }/charts/.git/objects`, 'only what is new travels');
});

test('the Job\'s steps, run: a sha not on main, a failing test, a moved charts, a wrong version or an unknown sha publishes nothing, and says why', { timeout: 120_000 }, (t) => {
  if (!TOOLS) {
    t.skip('this machine lacks the tools node:24 has');

    return;
  }
  const repos = stepRepos();
  const before = repos.charts();
  // A branch's commit (the live check's safe negative) goes all the way to the push, which refuses it.
  const R1 = path.join(repos.top, 'release-branch');
  const branch = { RELEASE_DIR: R1, SHA: repos.onBranch, VERSION: '0.3.813' };

  for (const script of [RELEASE_RUNNER_FETCH, RELEASE_RUNNER_BUILD, RELEASE_RUNNER_SITE]) {
    assert.equal(repos.run(script, { ...branch, LOADAVG: path.join(repos.top, 'loadavg'), GATE_SECONDS: '0' }).status, 0);
  }
  const refused = repos.run(RELEASE_RUNNER_PUSH, branch);

  assert.equal(refused.status, 1);
  assert.equal(failedLine(refused.stdout), `[release] FAILED: ${ repos.onBranch } is not on main (main is at ${ repos.onMain.slice(0, 12) }): the runner publishes only what Ship pushed to main; nothing was published`);
  assert.equal(repos.charts(), before, 'charts untouched');

  // A failing test: the report's failures in the log, no build, nothing to lay out.
  const R2 = path.join(repos.top, 'release-tests');
  const env = { RELEASE_DIR: R2, SHA: repos.onMain, VERSION: '0.3.812' };

  assert.equal(repos.run(RELEASE_RUNNER_FETCH, env).status, 0);
  fs.writeFileSync(path.join(repos.top, 'loadavg'), '99.00 50.00 20.00 9/999 1\n');
  const failing = repos.run(RELEASE_RUNNER_BUILD, {
    ...env, TESTS_FAIL: '1', LOADAVG: path.join(repos.top, 'loadavg'), GATE_SECONDS: '0',
  });

  assert.equal(failing.status, 1);
  assert.match(failing.stdout, /^\[release\] the node is still busy after 0 minutes: building anyway, at the lowest priority$/m, 'the gate, and what happens past its wait');
  assert.match(failing.stdout, /ℹ fail 1\n✖ failing tests:\n\ntest at pkg\/dev-extension\/tests\/x\.test\.mjs:1:1\n✖ two \(3ms\)\n {2}AssertionError: 1 !== 2\n/);
  assert.equal(failedLine(failing.stdout), '[release] FAILED: the tests failed (exit 1); nothing was published');
  assert.equal(releaseRunnerOutcome({ status: { failed: 1 } }, [{ name: 'build', state: 'failed', exitCode: 1 }], failing.stdout).why, 'the tests failed (exit 1): nothing was published.');
  assert.ok(!fs.existsSync(path.join(R2, 'src', 'dist-pkg')), 'nothing built');

  // charts moved between the fetch and the push (a publish from the workstation): the push refuses rather than drop it.
  const R3 = path.join(repos.top, 'release-moved');
  const moved = { RELEASE_DIR: R3, SHA: repos.onMain, VERSION: '0.3.812' };

  fs.writeFileSync(path.join(repos.top, 'loadavg'), '0.10 0.10 0.10 1/100 1\n');
  for (const script of [RELEASE_RUNNER_FETCH, RELEASE_RUNNER_BUILD, RELEASE_RUNNER_SITE]) {
    assert.equal(repos.run(script, { ...moved, LOADAVG: path.join(repos.top, 'loadavg') }).status, 0);
  }
  must(repos.top, `git -C ${ JSON.stringify(path.join(R1, 'work', 'site')) } push -q -f ${ JSON.stringify(repos.remote) } charts:charts`);
  const workstation = repos.charts();
  const lease = repos.run(RELEASE_RUNNER_PUSH, moved);

  assert.equal(lease.status, 1);
  assert.match(failedLine(lease.stdout), new RegExp(`^\\[release\\] FAILED: charts was not pushed: it moved since ${ before.slice(0, 12) }, or the push was refused; nothing was published$`));
  assert.equal(repos.charts(), workstation, 'the other publish kept');

  // The runner was told another version than the commit names; and a sha GitHub does not have.
  const wrong = repos.run(RELEASE_RUNNER_FETCH, { RELEASE_DIR: path.join(repos.top, 'release-wrong'), SHA: repos.onMain, VERSION: '0.3.899' });

  assert.equal(wrong.status, 1);
  assert.equal(failedLine(wrong.stdout), `[release] FAILED: ${ repos.onMain }'s pkg/dev-extension/package.json says 0.3.812, and the runner read 0.3.899; nothing was published`);
  const unknown = repos.run(RELEASE_RUNNER_FETCH, { RELEASE_DIR: path.join(repos.top, 'release-unknown'), SHA: 'e'.repeat(40), VERSION: '0.3.812' });

  assert.equal(unknown.status, 1);
  assert.equal(failedLine(unknown.stdout), `[release] FAILED: ${ 'e'.repeat(40) } could not be fetched from codyrancher/dev-extension-priv: is it pushed?; nothing was published`);
});

// ── 7. /live's release field ────────────────────────────────────────────────────────────────────────

test('/live\'s release field: every state, bounded, and what the Ship view draws of each', () => {
  const at = '2026-11-16T20:00:00.000Z';
  const steps = (states) => RELEASE_RUNNER_STEPS.map((name, i) => ({ name, state: states[i] || 'waiting' }));
  const views = {
    idle:      releaseRunnerView({}),
    queued:    releaseRunnerView({ state: { shipped: [{ sha: SHA, workspace: WS, at, state: 'pending' }] } }),
    waiting:   releaseRunnerView({ state: { shipped: [{ sha: SHA, workspace: WS, at, state: 'pending', version: '0.3.812', why: 'The charts index could not be read (x).' }] } }),
    building:  releaseRunnerView({ state: { shipped: [], release: { state: 'building', version: '0.3.812', sha: SHA, job: 'dev-release-0-3-812', namespace: `dev-${ WS }`, step: 'build', steps: steps(['ok', 'running']), log: 'a\nb' } }, lock: { version: '0.3.812', sha: SHA, job: 'dev-release-0-3-812', at } }),
    published: releaseRunnerView({ state: { shipped: [], release: { state: 'published', version: '0.3.812', sha: SHA, steps: steps(['ok', 'ok', 'ok', 'ok']) } } }),
    ready:     releaseRunnerView({ state: { shipped: [], release: { state: 'ready', version: '0.3.812', sha: SHA, listedAt: at } }, index: { versions: ['0.3.812', '0.3.811'], newest: '0.3.812', error: '' } }),
    failed:    releaseRunnerView({ state: { shipped: [], release: { state: 'failed', version: '0.3.812', sha: SHA, why: 'the tests failed (exit 1): nothing was published.', log: '[release] FAILED: x' } } }),
    skipped:   releaseRunnerView({ state: { shipped: [], release: { state: 'skipped', version: '0.3.811', sha: SHA, why: 'The charts index lists 0.3.811 already: there is nothing to publish.' } } }),
    dropped:   releaseRunnerView({ state: { shipped: [], release: { state: 'dropped', sha: SHA, why: 'GitHub has not shown it.' } } }),
  };

  assert.deepEqual(Object.entries(views).map(([k, v]) => [k, v.state]), Object.keys(views).map((k) => [k, k]));
  // Phase 5c's states after `ready` follow these (tests/livedev-phase5c.test.mjs).
  assert.deepEqual(runner.RELEASE_RUNNER_STATES.slice(0, 9), ['idle', 'queued', 'waiting', 'building', 'published', 'ready', 'failed', 'skipped', 'dropped']);
  assert.equal(views.queued.pending.sha, SHA);
  assert.equal(views.waiting.pending.why, 'The charts index could not be read (x).');
  assert.equal(views.building.lock.job, 'dev-release-0-3-812');
  assert.deepEqual(views.ready.index, { newest: '0.3.812', versions: ['0.3.812', '0.3.811'], error: '' });
  assert.ok(!('at' in views.ready.index), 'no time in it, so a read of the index that found the same versions pushes nothing');
  // What the page draws of each.
  const page = Object.fromEntries(Object.entries(views).map(([k, v]) => [k, liveReleaseView(v)]));

  assert.deepEqual(Object.fromEntries(Object.entries(page).map(([k, v]) => [k, [v.title, v.tone, v.busy]])), {
    idle:      ['Nothing shipped yet', 'off', false],
    queued:    ['Shipped aaaaaaaaaaaa: reading its version', 'busy', true],
    waiting:   ['0.3.812 from aaaaaaaaaaaa waits', 'busy', true],
    building:  ['Building 0.3.812 · install, test, build', 'busy', true],
    // Since Phase 5c a published release is on its way until it is installed and checked: an admin page installs it.
    published: ['0.3.812 published', 'busy', true],
    ready:     ['0.3.812 ready: an admin page installs it', 'busy', true],
    failed:    ['0.3.812 failed: nothing was published', 'failed', false],
    skipped:   ['Nothing published for 0.3.811', 'off', false],
    dropped:   ['Nothing published', 'off', false],
  });
  assert.equal(page.waiting.detail, 'The charts index could not be read (x).');
  assert.equal(page.failed.detail, 'the tests failed (exit 1): nothing was published.');
  assert.equal(page.failed.log, '[release] FAILED: x');
  assert.deepEqual(page.building.steps.map((s) => `${ s.label }:${ s.state }`), ['fetch the commit:ok', 'install, test, build:running', 'lay out the charts site:waiting', 'push charts:waiting']);
  assert.equal(page.building.where, 'dev-release-0-3-812 in dev-lte-dx-exp');
  // The log is bounded where it is kept and where it is drawn.
  const long = releaseRunnerLog({ build: Array.from({ length: 500 }, (_, i) => `line ${ i }`).join('\n') });

  assert.equal(long.cut, true);
  assert.equal(long.text.split('\n').length, runner.RELEASE_RUNNER_LOG_LINES);
  assert.ok(long.text.endsWith('line 499'));
  assert.ok(releaseRunnerLog({ build: 'x'.repeat(100_000) }).text.length <= runner.RELEASE_RUNNER_LOG_BYTES);
  assert.equal(liveReleaseView({ state: 'failed', log: Array.from({ length: 200 }, (_, i) => `l${ i }`).join('\n') }).log.split('\n').length, 60);
  // GET /live carries it, in every process: read off the disk the holder writes.
  assert.match(slice('async function liveSlotAnswer('), /\n {4}release: await releaseRunnerAnswer\(\),\n/);
  assert.equal(releaseRunnerSteps(null).every((s) => s.state === 'waiting'), true);
  assert.equal(releaseRunnerVersions('entries:\n  x:\n  - version: 9.9.9\n    version: 0.3.809\n    version: 0.3.811\n    version: nope\n    version: 0.3.811\n').join(' '), '0.3.811 0.3.809');
  assert.match(releaseRunnerNote(views.building, SHA), /^Building 0\.3\.812/);
  assert.equal(releaseRunnerNote(views.failed, SHA), '0.3.812 from aaaaaaaaaaaa failed: the tests failed (exit 1): nothing was published.');
  assert.equal(releaseRunnerNote(views.ready, SHA), '0.3.812 from aaaaaaaaaaaa is published, and dev-extension-repo lists it.');
});

test('releaseRunnerTake: the newest Ship last, the same sha once, an older one still waiting superseded, ten remembered', () => {
  let state = { shipped: [] };

  for (let i = 0; i < 12; i++) {
    state = releaseRunnerTake(state, { sha: String(i).padStart(40, '0'), workspace: WS, at: `t${ i }` }).state;
  }
  assert.equal(state.shipped.length, 10);
  assert.deepEqual(state.shipped.map((e) => e.state), [...Array(9).fill('superseded'), 'pending']);
  const again = releaseRunnerTake(state, { sha: '11'.padStart(40, '0'), workspace: WS, at: 'later' });

  assert.equal(again.added, false);
  assert.equal(again.state.shipped.length, 10);
});

// ── 8. The Live tab's Ship ──────────────────────────────────────────────────────────────────────────

test('Ship on the wire: the `ship` template to the experiment\'s conversation through POST /workspaces, Ask\'s road', async() => {
  assert.deepEqual(liveShipRequest({ workspace: WS }), {
    name: WS, create: false, message: {
      title: LIVE_ASK_TITLE, template: 'ship', from: 'live', find: 'any', open: 'send',
    },
  });
  assert.equal(liveShipRequest({ workspace: '' }), null);
  // live-tab.ts's shipLive, with workspace-service.ts's requestWorkspace as a stand-in that keeps what it was given.
  const dir = freshDir('tab');
  const sent = [];

  globalThis.__p5b = { sent };
  fs.copyFileSync(path.join(PKG, 'live-panel.mjs'), path.join(dir, 'live-panel.mjs'));
  fs.copyFileSync(path.join(PKG, 'conversation-pick.mjs'), path.join(dir, 'conversation-pick.mjs'));
  fs.copyFileSync(path.join(PKG, 'workspace-diff.mjs'), path.join(dir, 'workspace-diff.mjs'));
  fs.writeFileSync(path.join(dir, 'live-tool.mjs'), 'export const LIVE_TOOL_KIND = \'extension-live\';');
  fs.writeFileSync(path.join(dir, 'api.mjs'), 'export const DEV_API = \'/dev-api\'; export const OUR_VERSION = \'0.3.812\'; export async function devFetch() { throw new Error(\'no read here\'); }');
  fs.writeFileSync(path.join(dir, 'ws.mjs'), 'export async function requestWorkspace(r) { globalThis.__p5b.sent.push(r); return { name: r.name, conversation: { id: \'p-lte-dx-exp_live-1\', title: \'Live dev\', delivery: \'typed\' } }; }');
  fs.writeFileSync(path.join(dir, 'stub.mjs'), 'export async function readInWorkspace() {} export async function listConversations() { return []; } export function paneCommand() { return []; }');
  const tab = stripTypeScriptTypes(read('live-tab.ts'))
    .replace('from \'./api\';', 'from \'./api.mjs\';').replace('from \'./workspace-service\';', 'from \'./ws.mjs\';')
    .replace('from \'./workspace-tools\';', 'from \'./stub.mjs\';').replace('from \'./conversations\';', 'from \'./stub.mjs\';');

  fs.writeFileSync(path.join(dir, 'live-tab.mjs'), tab);
  const { shipLive } = await import(pathToFileURL(path.join(dir, 'live-tab.mjs')).href);
  const answer = await shipLive(WS);

  assert.deepEqual(sent, [liveShipRequest({ workspace: WS })]);
  assert.equal(answer.conversation.id, 'p-lte-dx-exp_live-1');
  await assert.rejects(shipLive(''), /Nothing holds the live slot/);
  delete globalThis.__p5b;
});

test('the Ship view: one press sends once, says where it went, and is not offered again while a release is on its way; admins only, inside the Live tab\'s section', async() => {
  const vue = read('components/LivePanel.vue');
  const dir = freshDir('panel');
  const calls = [];

  globalThis.__p5b = { calls };
  fs.copyFileSync(path.join(PKG, 'live-panel.mjs'), path.join(dir, 'live-panel.mjs'));
  fs.copyFileSync(path.join(PKG, 'conversation-pick.mjs'), path.join(dir, 'conversation-pick.mjs'));
  fs.writeFileSync(path.join(dir, 'live-menu.mjs'), 'export function liveTabOf() { return { active: \'stable\', build: 0 }; }');
  fs.writeFileSync(path.join(dir, 'comp.mjs'), 'export default {};');
  fs.writeFileSync(path.join(dir, 'tab.mjs'), [
    'export const LIVE_RELEASE = \'0.3.812\';',
    'export async function shipLive(ws) { globalThis.__p5b.calls.push([\'ship\', ws]); if (globalThis.__p5b.refuse) { throw new Error(globalThis.__p5b.refuse); } return { conversation: { id: \'p-lte-dx-exp_live-1\', title: \'Live dev\', delivery: \'queued\' } }; }',
    'export async function askLive() { throw new Error(\'not here\'); }',
    'export async function readLiveLog() { return \'\'; }',
    'export async function liveConversations(ws) { globalThis.__p5b.calls.push([\'conversations\', ws]); return []; }',
    'export function liveConversationCommand() { return []; }',
  ].join('\n'));
  const code = scriptOf(vue)
    .replace('from \'./LiveMenu.vue\';', 'from \'./comp.mjs\';').replace('from \'./LiveChanges.vue\';', 'from \'./comp.mjs\';').replace('from \'./PodTerminal\';', 'from \'./comp.mjs\';')
    .replace('from \'../live-tab\';', 'from \'./tab.mjs\';').replace('from \'../live-panel.mjs\';', 'from \'./live-panel.mjs\';').replace('from \'../live-menu.mjs\';', 'from \'./live-menu.mjs\';')
    // Phase 5c's pin line in the Ship view, run for real in tests/livedev-phase5c.test.mjs.
    .replace('from \'../release-install\';', 'from \'./release-install.mjs\';');

  fs.writeFileSync(path.join(dir, 'release-install.mjs'), 'export async function readReleaseRecord() { return { pin: \'\', reason: \'\', at: \'\' }; } export async function clearReleasePin() { return \'\'; }');
  fs.writeFileSync(path.join(dir, 'panel.mjs'), code);
  globalThis.window = { location: { pathname: '/dashboard/x', search: '' } };
  globalThis.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} };
  try {
    const options = (await import(pathToFileURL(path.join(dir, 'panel.mjs')).href)).default;
    const vm = { $emit() {}, $nextTick: (fn) => Promise.resolve().then(fn), $refs: {}, shown: true };

    Object.assign(vm, options.data.call(vm));
    for (const [name, get] of Object.entries(options.computed)) {
      Object.defineProperty(vm, name, { get: () => get.call(vm) });
    }
    for (const [name, fn] of Object.entries(options.methods)) {
      vm[name] = fn.bind(vm);
    }
    vm.menu = { ...vm.menu, show: true };
    vm.record = { bound: { workspace: WS, removing: false }, release: { state: 'idle' } };
    await Promise.all([vm.ship(), vm.ship()]);
    assert.deepEqual(calls.filter((c) => c[0] === 'ship'), [['ship', WS]], 'one press, one send');
    assert.equal(vm.shipNote, 'Sent the ship checklist to Live dev: its agent starts with it. The release below follows what its agent pushes.');
    assert.equal(vm.conversationId, 'p-lte-dx-exp_live-1', 'the conversation it went to is the one drawn');
    // While a release is on its way, Ship is not offered.
    for (const state of ['queued', 'waiting', 'building']) {
      vm.record = { ...vm.record, release: { state, pending: { sha: SHA } } };
      assert.equal(vm.release.busy, true);
      await vm.ship();
    }
    assert.equal(calls.filter((c) => c[0] === 'ship').length, 1);
    // A refusal is said under the button.
    vm.record = { ...vm.record, release: { state: 'failed', version: '0.3.812' } };
    globalThis.__p5b.refuse = 'A "ship" message is for a checkout of codyrancher/dev-extension-priv.';
    await vm.ship();
    assert.equal(vm.shipError, globalThis.__p5b.refuse);
  } finally {
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.__p5b;
  }
  // Drawn only inside the section's own `menu.show && workspace` block, which is the admin's (Phase 4): no second gate to drift.
  const template = vue.slice(vue.indexOf('<template>'));
  const gate = template.indexOf('<template v-if="menu.show && workspace">');

  assert.ok(gate > 0 && template.indexOf('data-testid="live-ship-send"') > gate && template.indexOf('data-testid="live-ship-send"') < template.indexOf('</template>', gate));
  assert.match(template, /:disabled="shipping \|\| release\.busy"/);
  assert.match(template, /data-testid="live-ship-release"\n\s+:data-state="release\.state"/);
});

// ── 9. Sizes ────────────────────────────────────────────────────────────────────────────────────────

test('the sizes: dev-api as sent under its budget and grown by Phase 5b\'s pieces alone; the aggregator untouched', () => {
  const generated = read('ui-aggregator-api.generated.ts');
  const shipped = JSON.parse(generated.slice(generated.indexOf('= "') + 2, generated.lastIndexOf('";') + 1));

  assert.equal(JSON.stringify({ 'server.mjs': shipped, version: '0.0.0' }).length, 91_420, 'ui-aggregator-api as the PUT carries it: 580 bytes left of 92,000, untouched');
  assert.ok(devApiAsSent() < 900_000, `dev-api is ${ devApiAsSent() } as the PUT carries it`);
  assert.ok(devApiAsSent() < 370_000, `about 348,400, and about 358,600 since Phase 5c (${ devApiAsSent() })`);
  const devSource = devApiSource();
  const share = livedevP5bShare(devSource);

  assert.ok(share > 30_000 && share < 46_000, `Phase 5b's pieces of dev-api: ${ share } bytes`);
  assert.ok(devSource.length - share - LIVEDEV_P5B_SCATTERED - livedevP5cShare(devSource) - LIVEDEV_P5C_SCATTERED <= LIVEDEV_P5A_DEV_API, `dev-api ships at ${ devSource.length }, ${ share } of it Phase 5b's`);
  for (const name of ['function releaseRunnerDecide(', 'function releaseRunnerJob(', 'async function releaseRunnerLook(', 'async function releaseRunnerFollow(', 'async function releaseRunnerShipped(']) {
    assert.ok(devSource.includes(name), name);
  }
  // The helper is the bundle's one copy of B3's: the Job's is credentialHelperSource's text, not a second program.
  assert.equal(devSource.split('async function credentialHelperMain(').length, 2);
});
