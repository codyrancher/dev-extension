// The release runner (agents/docs/live-dev/plan.md §8, "Phase 5b"): what an experiment's Ship becomes once its agent has
// pushed `main` with a version bump. dev-api's Lease holder builds and publishes it in the cluster, in a Job in the
// experiment workspace's namespace, as that workspace's own account (decision D); installing it stays the owner's:
// since Phase 5c an open admin tab installs it as the person (release-install.mjs), and release-verify.mjs checks it.
//
// The rules, all here so the tests run them without a cluster:
//   - **Only what an experiment's Ship reported** (decision E): a sha comes in by `POST /live/shipped` from the
//     workspace that holds the live slot, and nothing else is ever built. A push to `main` from the workstation is
//     published from the workstation, as before; the backstop reads `main`'s head only while a shipped sha waits.
//   - **Newer than the charts index**: the version the sha's `pkg/dev-extension/package.json` names must be above the
//     newest the index lists, or there is nothing to publish.
//   - **One at a time, ever** (two overlapping publishes once installed 0.3.126 over 0.3.127): the release lock,
//     `/dev-workspaces/.release/lock.json`, made with an exclusive create, held until the Job has finished and its
//     outcome is recorded.
//   - **On main, or not published**: the Job builds and tests the sha whatever branch it is on, but its last step
//     pushes `charts` only when the sha is `main`'s or an ancestor of it, read from GitHub at that moment. A failing
//     test, a failing build, or a sha that is not on main publishes nothing, and the log says which.
//   - **The Job's account and nothing more**: no token is written into the Job. Its `fetch` and `push` steps run B3's
//     credential helper (workspace-credential.mjs, dev-api's own copy, from the Job's spec) on the workspace's own
//     ServiceAccount token, projected into those two containers alone; the steps that run the branch's code (the
//     install, the tests, the build, the site's layout) have no token at all.
//   - **The workspace image first, outside the workspace** (multi-user P1.12b; decision 8 a, D13; spec N5): when
//     dev-system holds a packages token (RELEASE_RUNNER_IMAGE_SECRET), a Job in dev-system, not in the workspace whose
//     account can read its own namespace's Secrets, publishes the sha's workspace image to one public ghcr.io package
//     under the extension repository's owner, tagged by its hash, and pushes only when that hash has no image yet.
//     The release Job then writes the digest into the sha's workspace-image.mjs before build-pkg, so the release
//     names the image it pushed. Only the image Job reads the token, from that Secret; dev-api never does.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `releaseRunner` or
// `RELEASE_RUNNER_`, and nothing is imported but local modules: fs and the clock come in from the caller.
import { liveSlotRepos } from './live-slot.mjs';
import { devSettingsMissing } from '../dev-settings.mjs';
import { NODE_BUSY_SH } from '../node-busy.mjs';
import { RELEASE_COPY_VERSION, releaseCopyCompare } from './release-copies.mjs';
import { RELEASE_VERIFY_SETTLING } from './release-verify.mjs';

/**
 * The repository the experiments are checkouts of, and the one the release is built from and published to: the
 * cluster's `extensionRepo` setting, '' while it is unset (and the runner refuses, releaseRunnerRefusal).
 */
export function releaseRunnerRepo() {
  return liveSlotRepos()[0] || '';
}
/** The package a release is. */
export const RELEASE_RUNNER_PKG = 'dev-extension';
/** Beside the source copies in `/dev-workspaces/.release/` (release-copies.mjs sweeps only version-named directories). */
export const RELEASE_RUNNER_LOCK = 'lock.json';
export const RELEASE_RUNNER_STATE = 'runner.json';
/** The charts repository as the cluster serves it (scripts/chart-repo.yaml), read for the versions it lists. */
export const RELEASE_RUNNER_INDEX = 'http://dev-extension-repo.dev-system.svc/index.yaml';
/** What the chart's endpoints name, as publish-local.sh's default: Rancher's process reaches this cluster IP and no DNS name. */
export const RELEASE_RUNNER_REPO_URL = 'http://10.43.200.80';

/**
 * Where a release's chart points Rancher for the plugin (onboarding P5, moved from P2): the in-cluster repository's
 * address as its own Service says (`service`, the `dev-extension-repo` Service read now), so a cluster whose service
 * range is not k3s's still gets a chart Rancher can fetch; `override` (dev-api's DEV_RELEASE_REPO_URL) when the owner
 * sets one. Only with neither is it publish-local.sh's default above, which is what the owner's cluster's Service
 * names anyway. Only the owner's release runner asks: a Rancher that installed Dev from a chart site has no runner,
 * and nothing it runs reads this.
 */
export function releaseRunnerRepoUrlOf(service, override = '') {
  if (/^https?:\/\/[^\s'"]+$/.test(String(override || ''))) {
    return String(override).replace(/\/+$/, '');
  }
  const ip = String(service?.spec?.clusterIP || '');

  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return `http://${ ip }`;
  }
  if (/^[0-9a-f:]+$/i.test(ip) && ip.includes(':')) {
    return `http://[${ ip }]`;
  }

  return RELEASE_RUNNER_REPO_URL;
}
/** How many versions `charts` keeps, as publish-local.sh does. */
export const RELEASE_RUNNER_KEEP = 10;
/** The experiment workspace's own account (lte.ts's rbac.yaml binds it to `edit` in its namespace). */
export const RELEASE_RUNNER_ACCOUNT = 'dev-workspace';
/**
 * Pinned, each at least two weeks old: node 24.21.0 on bookworm (built 2026-09-19; its git runs the steps that talk to
 * GitHub, since B3's helper is a node program and alpine/git has no node), and the alpine/helm publish-local.sh runs
 * (built 2024-12-08; it has bash, git and busybox's tar, sort and head).
 */
export const RELEASE_RUNNER_IMAGES = {
  node: 'node:24.21.0-bookworm@sha256:64af3819f9275802414d7cdc38c27e9d82bd564dec4d4da87d008255d36c63b4',
  helm: 'alpine/helm:3.16.3@sha256:ed9dfc49d43d034df3f9880eb777caf0183e5156508672478b80412c63f3db4f',
};
/** The Job's steps, in the order they run: three init containers, then the push. */
export const RELEASE_RUNNER_STEPS = ['fetch', 'build', 'site', 'push'];
/**
 * What each step may use. `build` from a measurement of this repository's own install, tests and build-pkg in
 * node:24 at nice 19 under a three-core quota (agents/docs/live-dev/plan.md, "Phase 5b, as built"): install 18 s and 0.8 GiB
 * of working set with the cache warm (37 s and 1.0 GiB cold); the tests 93 s and 0.4 GiB; build-pkg 44 to 62 s and
 * 4.0 to 6.9 GiB, its thread-loader and terser workers one per core the node has, whatever the quota. So three cores
 * (it held about 2.2 on average and touched the quota), and 10Gi, half again over the worst build seen. The others
 * move a git pack or a tarball of the site (about 400 MB with ten versions).
 */
export const RELEASE_RUNNER_RESOURCES = {
  fetch: { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '1', memory: '2Gi' } },
  build: { requests: { cpu: '1', memory: '2Gi' }, limits: { cpu: '3', memory: '10Gi' } },
  site:  { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '1', memory: '1Gi' } },
  push:  { requests: { cpu: '100m', memory: '256Mi' }, limits: { cpu: '1', memory: '2Gi' } },
};
/** The shared yarn cache every workspace installs from (`/workspaces/.shared/yarn`), as the node has it. */
export const RELEASE_RUNNER_YARN_CACHE = '/var/lib/rancher/dev-workspaces/.shared/yarn';
/** How long the build waits for a busy node before it goes anyway, at the lowest priority. */
export const RELEASE_RUNNER_GATE_SECONDS = 600;

/**
 * The file a cached node_modules gets last, once the whole copy is in (.shared/yarn/.release-cache/<yarn.lock>/): a
 * folder without it is a copy that stopped partway and is made again, never read.
 */
export const RELEASE_CACHE_DONE = '.release-cache-complete';
/** The Job's whole life, the gate's ten minutes included; the measured run takes about five. */
export const RELEASE_RUNNER_DEADLINE_SECONDS = 45 * 60;
/** How long a finished Job and its pod's log are kept for somebody to read; the runner keeps the log's end itself. */
export const RELEASE_RUNNER_JOB_KEEP_SECONDS = 24 * 60 * 60;
/** The backstop: a shipped sha still waiting (GitHub not showing it yet, a release running) is looked at again. */
export const RELEASE_RUNNER_BACKSTOP_MS = 3 * 60_000;
/** How often a running Job is read. */
export const RELEASE_RUNNER_FOLLOW_MS = 3_000;
/** A shipped sha GitHub has not shown in this long is dropped: the push it stood for did not happen. */
export const RELEASE_RUNNER_PENDING_MS = 30 * 60_000;
/** A lock with no Job behind it this long after it was taken is a runner that stopped between the two. */
export const RELEASE_RUNNER_STALE_LOCK_MS = 2 * 60_000;
/** How long after the push the runner waits for dev-extension-repo's index to list the version. */
export const RELEASE_RUNNER_LISTED_MS = 3 * 60_000;
/** The end of the Job's log the record carries, which /live pushes to every page that follows it. */
export const RELEASE_RUNNER_LOG_LINES = 160;
export const RELEASE_RUNNER_LOG_BYTES = 24_000;
/** Shipped shas and finished releases remembered. */
export const RELEASE_RUNNER_SHIPPED_MAX = 10;
export const RELEASE_RUNNER_HISTORY_MAX = 8;
/**
 * What the release's record says it is doing: one word a page draws. Since Phase 5c a release goes on from `ready`:
 * installing, verifying, then verified; or rolling-back and rolled-back; or install-failed, unverified (failed with
 * nothing to go back to), rollback-failed, superseded (a later release went in on top).
 */
export const RELEASE_RUNNER_STATES = ['idle', 'queued', 'waiting', 'building', 'published', 'ready', 'failed', 'skipped', 'dropped', 'installing', 'verifying', 'verified', 'rolling-back', 'rolled-back', 'unverified', 'install-failed', 'rollback-failed', 'superseded'];
/**
 * The `charts` commit's author when the owner's secret stores do not name both GIT_NAME and GIT_EMAIL: the runner's own
 * name and address together, never the owner's name beside the runner's address.
 */
export const RELEASE_RUNNER_AUTHOR = { name: 'Dev extension release runner', email: 'dev-api@dev-system.invalid' };

const RELEASE_RUNNER_SHA = /^[0-9a-f]{40}$/;

/** The versions an index.yaml lists, newest first: the lines publish-local.sh and install-local.sh read too. */
export function releaseRunnerVersions(indexYaml) {
  const seen = new Set();

  for (const m of String(indexYaml || '').matchAll(/^ {4}version: (\S+)$/gm)) {
    if (RELEASE_COPY_VERSION.test(m[1])) {
      seen.add(m[1]);
    }
  }

  return [...seen].sort((a, b) => releaseCopyCompare(b, a));
}

/** One patch above the higher of two versions: what Ship bumps to. */
export function releaseRunnerNext(...versions) {
  const top = versions.filter((v) => RELEASE_COPY_VERSION.test(String(v || ''))).sort((a, b) => releaseCopyCompare(b, a))[0] || '0.0.0';
  const [major, minor, patch] = top.split('.').map(Number);

  return `${ major }.${ minor }.${ patch + 1 }`;
}

/**
 * The Job's name: `dev-release-` and the version with its dots as dashes. A Job's name may hold dots, but its pods are
 * named from it and a pod's name is its hostname, which Kubernetes asks to be a DNS label.
 */
export function releaseRunnerJobName(version) {
  return `dev-release-${ String(version).replace(/\./g, '-') }`;
}

/**
 * The `ship` message template (workspace-setup.mjs MESSAGE_TEMPLATES): what the Live tab's Ship sends the experiment's
 * conversation. Prose with the commands in it, so it reads typed into a running pane as well as a first message.
 * `main` and `newest` are what dev-api read as it was sent; the agent reads both again after its rebase.
 */
export function releaseRunnerShipPrompt({ workspace = '', main = '', newest = '' } = {}) {
  const seen = main || newest ? ` When this was sent, main said ${ main || '?' } and the index's newest was ${ newest || '?' }, so ${ releaseRunnerNext(main, newest) }; read both again after the rebase.` : '';

  return [
    `Ship this experiment${ workspace ? ` (${ workspace })` : '' }: the owner pressed Ship in the Live tab. Push it to ${ releaseRunnerRepo() }'s main as a release, then tell dev-api, which builds and publishes it in the cluster. Stop at the first step that fails, say which and why, and push nothing.`,
    '',
    '1. In the checkout ($WS/dashboard), commit any work that is not committed yet, with a message that says what it changes.',
    '2. `git fetch origin main && git rebase origin/main`. A conflict: stop and say where.',
    '3. Run every generator: `for g in scripts/gen-*.mjs; do node "$g" >/dev/null || exit 1; done`. Then `git status --porcelain` must print nothing: a file it names was stale, so stop and name it.',
    '4. `node --test pkg/dev-extension/tests/*.test.mjs`: every test passes.',
    `5. Set "version" in pkg/dev-extension/package.json to one patch above the higher of main's version (\`git show origin/main:pkg/dev-extension/package.json\`) and the newest version the charts index lists (\`release.index.newest\` in \`curl -s "$CLAUDE_HARNESS_API/live"\`).${ seen }`,
    '6. Commit that change alone, "Release <version>", with the checkout\'s own git identity and no Co-Authored-By line. Then `git push origin HEAD:main`. Refused because main moved: `git reset --hard HEAD~1` and start again at 2.',
    '7. Tell dev-api, from this workspace: `curl -s -X POST -H "content-type: application/json" -d "{\\"sha\\":\\"$(git rev-parse HEAD)\\"}" "$CLAUDE_HARNESS_API/live/shipped"`. Report the version, the sha, and what its answer says the runner will do.',
    '8. When `state` in `curl -s "$CLAUDE_HARNESS_API/live"` is no longer `building`, read `release.live` there: empty, or why the live build of this commit failed. The release goes out either way; report it and fix it in the next one.',
    '',
    'Never run scripts/publish-local.sh or scripts/install-local.sh: dev-api publishes the release, and installing it is the owner\'s.',
  ].join('\n');
}

/**
 * Why a `POST /live/shipped` is refused, as `{ status, message }`, or null when it may be taken. An agent's route:
 * from the pod of the workspace that holds the live slot, which is the experiment the owner pressed Ship on.
 */
export function releaseRunnerShippedRefusal({ sha = '', binding = null, callerWorkspace = '' } = {}) {
  if (!releaseRunnerRepo()) {
    return { status: 409, message: `Nothing is released from here: ${ devSettingsMissing('extensionRepo') }` };
  }
  if (!RELEASE_RUNNER_SHA.test(String(sha || ''))) {
    return { status: 400, message: 'Send the commit you pushed to main, whole: {"sha": "<40 hex characters>"} (git rev-parse HEAD).' };
  }
  if (!callerWorkspace) {
    return { status: 403, message: 'POST /live/shipped is an agent\'s, from the experiment\'s own workspace after Ship pushed main; this request came from no workspace.' };
  }
  if (!binding || binding.removing) {
    return { status: 409, message: 'Nothing holds the live slot, so nothing was shipped: Ship is pressed on the experiment that holds it.' };
  }
  if (binding.workspace !== callerWorkspace) {
    return { status: 403, message: `The live slot is ${ binding.workspace }'s; only its Ship is published, and this came from ${ callerWorkspace }.` };
  }

  return null;
}

/**
 * The runner's state with a shipped sha taken in: newest last, the same sha not twice, older ones still waiting
 * superseded by it (only the newest Ship is built), and no more than RELEASE_RUNNER_SHIPPED_MAX remembered.
 */
export function releaseRunnerTake(state, { sha, workspace, at }) {
  const shipped = (state?.shipped || []).map((e) => ({ ...e }));
  const already = shipped.find((e) => e.sha === sha);

  if (already) {
    return { state: { ...state, shipped }, entry: already, added: false };
  }
  for (const e of shipped) {
    if (e.state === 'pending') {
      Object.assign(e, { state: 'superseded', why: `${ sha.slice(0, 12) } was shipped after it` });
    }
  }
  const entry = {
    sha, workspace, at, state: 'pending', version: '', why: '', tries: 0,
  };

  shipped.push(entry);

  return { state: { ...state, shipped: shipped.slice(-RELEASE_RUNNER_SHIPPED_MAX) }, entry, added: true };
}

/**
 * What the runner does next, from its state, the lock and the index (`{ versions, newest, error }`):
 *   follow   a release holds the lock: read its Job;
 *   idle     nothing shipped is waiting;
 *   read     the newest waiting sha's version is not known yet: read it from GitHub;
 *   drop     GitHub never showed it, or it names no version;
 *   wait     the index cannot be read, so whether it is newer cannot be told;
 *   skip     it is not newer than what the index lists: there is nothing to publish;
 *   start    take the lock and make its Job.
 * Only the newest waiting sha is looked at: an older one was superseded when the newer came (releaseRunnerTake).
 */
export function releaseRunnerDecide({
  state, lock = null, index = null, now = Date.now(),
}) {
  if (lock) {
    return { act: 'follow' };
  }
  const waiting = (state?.shipped || []).filter((e) => e.state === 'pending');
  const entry = waiting[waiting.length - 1];

  if (!entry) {
    return { act: 'idle' };
  }
  if (!entry.version) {
    return now - (Date.parse(entry.at) || 0) > RELEASE_RUNNER_PENDING_MS
      ? { act: 'drop', entry, why: `GitHub has not shown ${ entry.sha.slice(0, 12) } in ${ RELEASE_RUNNER_PENDING_MS / 60_000 } minutes, so the push it stood for did not happen.` }
      : { act: 'read', entry };
  }
  if (!RELEASE_COPY_VERSION.test(entry.version)) {
    return { act: 'drop', entry, why: `${ entry.sha.slice(0, 12) }'s pkg/dev-extension/package.json names "${ String(entry.version).slice(0, 40) }", which is not a version.` };
  }
  if (!index || index.error) {
    return { act: 'wait', entry, why: `The charts index could not be read (${ index?.error || 'not read yet' }), so whether ${ entry.version } is newer cannot be told yet.` };
  }
  if (index.newest && releaseCopyCompare(entry.version, index.newest) <= 0) {
    return {
      act: 'skip', entry, why: (index.versions || []).includes(entry.version) ? `The charts index lists ${ entry.version } already: there is nothing to publish.` : `${ entry.version } is not newer than ${ index.newest }, the newest the charts index lists: there is nothing to publish.`,
    };
  }
  // Phase 5c: one release in the cluster at a time, its install and checks included, so a rollback has one release to undo.
  if (RELEASE_VERIFY_SETTLING.includes(state?.release?.state)) {
    return { act: 'wait', entry, why: `${ state.release.version } is still being installed and checked (${ state.release.state }): ${ entry.version } waits for it.` };
  }

  return { act: 'start', entry };
}

/** Whether a lock with no Job behind it has been held long enough to call it a runner that stopped in between. */
export function releaseRunnerLockStale(lock, now = Date.now()) {
  return now - (Date.parse(lock?.at || '') || 0) > RELEASE_RUNNER_STALE_LOCK_MS;
}

// -- The Job's steps -------------------------------------------------------------------------------------------
//
// Each is a bash script of its own, static text: what varies comes in the container's environment (SHA, VERSION,
// REPO, REMOTE, PKG, KEEP, REPO_URL, the commit's author and the helper's source). `R` is the shared emptyDir,
// /release in the Job; the tests point it, REMOTE and the load average elsewhere and run the scripts as they are.
// Every line the runner reads as an outcome starts `[release] `, and a failure says FAILED, why, and that nothing
// was published.

const RELEASE_RUNNER_SAY = [
  'say() { echo "[release] $*"; }',
  'fail() { echo "[release] FAILED: $*; nothing was published"; exit 1; }',
  'R=${RELEASE_DIR:-/release}',
];

/** B3's helper laid out for one step's git, under `<dir>`, and named for github.com in that step's HOME alone. */
const RELEASE_RUNNER_HELPER = [
  'helper() {',
  '  mkdir -p "$1/bin" "$1/home"',
  '  printf "%s\\n" "${RELEASE_GIT_HELPER:-}" > "$1/bin/git-credential-dev"',
  '  chmod 755 "$1/bin/git-credential-dev"',
  '  export HOME="$1/home"',
  '  git config --global credential.https://github.com.helper ""',
  '  git config --global --add credential.https://github.com.helper "$1/bin/git-credential-dev"',
  '  git config --global advice.detachedHead false',
  '}',
];

/** `fetch` (node): the exact sha, its version checked, and the `charts` branch as it is now. */
export const RELEASE_RUNNER_FETCH = [
  'set -uo pipefail',
  ...RELEASE_RUNNER_SAY,
  ...RELEASE_RUNNER_HELPER,
  'helper "$R/fetch"',
  'say "fetch: $REPO at $SHA, for $PKG $VERSION"',
  // Who the credential service takes this Job for, and no token: a refusal here is the clearest place to see it.
  '[ -z "${RELEASE_GIT_HELPER:-}" ] || say "credentials: $("$R/fetch/bin/git-credential-dev" whoami 2>&1 | head -c 300)"',
  'mkdir -p "$R/src" "$R/work/site" "$R/charts"',
  'cd "$R/src" && git init -q && git remote add origin "$REMOTE" || fail "the checkout could not be made"',
  'git fetch -q --depth 1 origin "$SHA" || fail "$SHA could not be fetched from $REPO: is it pushed?"',
  'git checkout -q FETCH_HEAD || fail "$SHA could not be checked out"',
  '[ "$(git rev-parse HEAD)" = "$SHA" ] || fail "the checkout is at $(git rev-parse HEAD), not $SHA"',
  'v=$(node -p "require(\'./pkg/$PKG/package.json\').version" 2>/dev/null)',
  '[ "$v" = "$VERSION" ] || fail "$SHA\'s pkg/$PKG/package.json says ${v:-nothing}, and the runner read $VERSION"',
  'say "checked out $SHA: $(git log -1 --format=\'%an: %s\')"',
  // The branch's head now: where the site starts, and what the push expects still to find there.
  'cd "$R/charts" && git init -q && git remote add origin "$REMOTE"',
  'git ls-remote --exit-code -q origin refs/heads/charts >/dev/null; rc=$?',
  'if [ "$rc" -eq 0 ]; then',
  '  git fetch -q --depth 1 origin charts || fail "charts could not be fetched"',
  '  git rev-parse FETCH_HEAD > "$R/charts.sha"',
  '  git archive FETCH_HEAD | tar -x -C "$R/work/site" || fail "charts could not be unpacked"',
  '  say "charts is at $(cut -c1-12 "$R/charts.sha"), listing $(sed -n "s/^    version: //p" "$R/work/site/index.yaml" 2>/dev/null | sort -V | tr "\\n" " ")"',
  'elif [ "$rc" -eq 2 ]; then',
  '  : > "$R/charts.sha"',
  '  say "there is no charts branch yet: this is its first commit"',
  'else',
  '  fail "charts could not be read from $REPO"',
  'fi',
].join('\n');

/** The line of the sha's workspace-image.mjs the release build writes the pushed image into. */
export const RELEASE_RUNNER_IMAGE_CONSTANT = 'WORKSPACE_IMAGE_RELEASED';

/**
 * `build` (node): not while the node is busy (node-busy.mjs, as apps.ts and the live tool wait), then at nice 19 and
 * idle I/O, the install from the shared cache, every test, and build-pkg, minified, which fails on errors. The branch's
 * code runs here, with no token.
 */
export const RELEASE_RUNNER_BUILD = [
  'set -uo pipefail',
  ...RELEASE_RUNNER_SAY,
  'export HOME=/tmp',
  // Each command's whole output beside the emptyDir, not in /tmp: the tests this runs run these scripts too.
  'L="$R/logs"',
  'mkdir -p "$L"',
  'cd "$R/src" || fail "there is no checkout"',
  NODE_BUSY_SH,
  'GATE_SECONDS=${GATE_SECONDS:-600}',
  'FAST_JOB=""',
  '[ "${YARN_CACHE_FOLDER:-}" = /yarn-cache ] && [ -d /yarn-cache ] && FAST_JOB=1',
  '[ -n "$FAST_JOB" ] && [ "$GATE_SECONDS" = 600 ] && GATE_SECONDS=15',
  'waited=0',
  'while cpu_busy; do',
  '  if [ "$waited" -ge "$GATE_SECONDS" ]; then say "the node is still busy after $((waited / 60)) minutes: building anyway, at the lowest priority"; break; fi',
  '  [ "$waited" -eq 0 ] && say "the node is busy ($used% of its processors\' time is in use): waiting up to $((GATE_SECONDS / 60)) minutes"',
  '  sleep 8',
  '  waited=$((waited + 10))',
  'done',
  'RUN="nice -n 19"',
  'command -v ionice >/dev/null 2>&1 && RUN="$RUN ionice -c 3"',
  '[ -n "$FAST_JOB" ] && RUN="nice -n 10"',
  'say "install: yarn install --frozen-lockfile, from the shared cache"',
  'CACHE_NM="/yarn-cache/.release-cache/$(sha1sum yarn.lock 2>/dev/null | cut -c1-12)/node_modules"',
  // Only a copy marked whole is used (RELEASE_CACHE_DONE): 0.3.891's first build found the skeleton a copy across
  // filesystems had left, 1182 folders and no files, and 18 tests could not load a package.
  'if [ -n "$FAST_JOB" ] && [ -f "$CACHE_NM/' + RELEASE_CACHE_DONE + '" ]; then',
  '  node -e \'const fs=require("fs"),s=process.argv[1];fs.mkdirSync("node_modules",{recursive:true});for(const n of fs.readdirSync(s))if(n!=="' + RELEASE_CACHE_DONE + '")fs.symlinkSync(s+"/"+n,"node_modules/"+n)\' "$CACHE_NM" > "$L/install.log" 2>&1 && echo "Done in 0.02s (cached node_modules)." >> "$L/install.log" || { rm -rf node_modules; $RUN yarn install --frozen-lockfile --non-interactive --network-timeout 600000 > "$L/install.log" 2>&1 || { tail -n 40 "$L/install.log"; fail "yarn install --frozen-lockfile failed"; }; }',
  'else',
  '  $RUN yarn install --frozen-lockfile --non-interactive --network-timeout 600000 > "$L/install.log" 2>&1 || { tail -n 40 "$L/install.log"; fail "yarn install --frozen-lockfile failed"; }',
  // The Job's tree (an emptyDir) and the cache (a hostPath) can be on different filesystems, where every hard link
  // fails: a copy then. Made beside the cache, marked whole, and renamed into place, so nothing reads half of one.
  '  if [ -n "$FAST_JOB" ] && [ ! -f "$CACHE_NM/' + RELEASE_CACHE_DONE + '" ]; then',
  '    T="$CACHE_NM.part-$$"; rm -rf "$T"; mkdir -p "$(dirname "$CACHE_NM")"',
  '    { cp -al node_modules "$T" 2>/dev/null || { rm -rf "$T"; cp -a node_modules "$T"; }; } && touch "$T/' + RELEASE_CACHE_DONE + '" && rm -rf "$CACHE_NM" && mv "$T" "$CACHE_NM" || rm -rf "$T"',
  '  fi',
  'fi',
  'tail -n 1 "$L/install.log"',
  'say "tests: node --test pkg/$PKG/tests/*.test.mjs"',
  // Five minutes a test: one that hung stood until the Job's own limit, and nothing was released for 25 minutes.
  'if [ -n "$FAST_JOB" ] && [ -f "/yarn-cache/.release-cache/tested-$SHA" ]; then',
  '  $RUN node --test --test-timeout=300000 pkg/$PKG/tests/*-size.test.mjs > "$L/tests.log" 2>&1',
  'elif [ -n "$FAST_JOB" ]; then',
  '  $RUN node --test --test-timeout=300000 --test-concurrency=6 pkg/$PKG/tests/*.test.mjs > "$L/tests.log" 2>&1',
  'else',
  '  $RUN node --test --test-timeout=300000 pkg/$PKG/tests/*.test.mjs > "$L/tests.log" 2>&1',
  'fi',
  'rc=$?',
  'grep -E "^ℹ (tests|pass|fail|cancelled|skipped|todo|duration_ms) " "$L/tests.log"',
  'if [ "$rc" -ne 0 ]; then',
  '  sed -n "/^✖ failing tests:/,\\$p" "$L/tests.log" | head -n 150',
  '  fail "the tests failed (exit $rc)"',
  'fi',
  // The workspace image the image Job published (WORKSPACE_IMAGE_REF, by digest), written into the sha's
  // workspace-image.mjs after its tests and before the build, so the release names it. A source from before that
  // line existed names none, and says so. Its own variable, IL: L is the logs folder the build below writes into, and
  // reusing it sent the build's log to a path made of this line (0.3.904 and 0.3.905 published nothing).
  'if [ -n "${WORKSPACE_IMAGE_REF:-}" ]; then',
  `  F="pkg/$PKG/workspace-image.mjs"; IL="export const ${ RELEASE_RUNNER_IMAGE_CONSTANT } = "`,
  '  if grep -q "^$IL\'[^\']*\';\\$" "$F" 2>/dev/null; then',
  '    sed -i "s#^$IL\'[^\']*\';\\$#$IL\'$WORKSPACE_IMAGE_REF\';#" "$F"',
  '    grep -qxF "$IL\'$WORKSPACE_IMAGE_REF\';" "$F" || fail "$F does not name $WORKSPACE_IMAGE_REF after it was written"',
  '    say "image: this release names $WORKSPACE_IMAGE_REF"',
  '  else',
  '    say "image: $F has no line for the released image, so this release names none ($WORKSPACE_IMAGE_REF is published)"',
  '  fi',
  'fi',
  'say "build: yarn build-pkg $PKG"',
  '[ -n "$FAST_JOB" ] && export RELEASE_FAST_BUILD=1 RELEASE_WEBPACK_CACHE="/yarn-cache/.release-cache/webpack"',
  '$RUN yarn build-pkg "$PKG" > "$L/build.log" 2>&1 || { tail -n 60 "$L/build.log"; fail "yarn build-pkg $PKG failed"; }',
  'tail -n 2 "$L/build.log"',
  '[ -f "dist-pkg/$PKG-$VERSION/$PKG-$VERSION.umd.min.js" ] || fail "the build left no dist-pkg/$PKG-$VERSION/$PKG-$VERSION.umd.min.js"',
  'say "built dist-pkg/$PKG-$VERSION: $(find "dist-pkg/$PKG-$VERSION" -type f | wc -l) files"',
  // The publish guard over the built page, reported and no more: this site is this Rancher's own, and only the public
  // promotion refuses a hit. The tests hold the tree to it, and the page can still fail it (V39, found by hand).
  'if [ -f scripts/publish-guard.mjs ]; then',
  '  if node scripts/publish-guard.mjs --dist "dist-pkg/$PKG-$VERSION" ${WORKSPACE_IMAGE_REF:+--allow-image "${WORKSPACE_IMAGE_REF%@*}"} > "$L/guard.log" 2>&1; then',
  '    say "guard: the public site would take this page"',
  '  else',
  '    say "guard: the public site would refuse this page; this release goes on"',
  '    head -n 20 "$L/guard.log"',
  '  fi',
  'fi',
].join('\n');

/** `site` (alpine/helm): the commit's own scripts/release-site.sh, which the workstation's publish-local.sh runs too. */
export const RELEASE_RUNNER_SITE = [
  'set -uo pipefail',
  ...RELEASE_RUNNER_SAY,
  'export HOME=/tmp',
  '[ -f "$R/src/scripts/release-site.sh" ] || fail "$SHA has no scripts/release-site.sh"',
  'say "site: $PKG $VERSION over charts, keeping $KEEP versions"',
  'PKG=$PKG REPO_URL=$REPO_URL KEEP=$KEEP HELM=helm GIT_NAME="$GIT_NAME" GIT_EMAIL="$GIT_EMAIL" bash "$R/src/scripts/release-site.sh" "$R/work" "$R/src" "$VERSION" || fail "release-site.sh failed"',
  'say "site: committed $(git -C "$R/work/site" rev-parse --short HEAD), \\"$(git -C "$R/work/site" log -1 --format=%s)\\""',
].join('\n');

/**
 * `push` (node): only a sha on main is published (decision E), read from GitHub now, commits alone; then the site's
 * commit force-pushed over `charts`, but only while `charts` is still the commit `fetch` read, so a publish from the
 * workstation in between is never dropped. The fetched branch's objects are the site's alternates, so only what is new
 * travels.
 */
export const RELEASE_RUNNER_PUSH = [
  'set -uo pipefail',
  ...RELEASE_RUNNER_SAY,
  ...RELEASE_RUNNER_HELPER,
  'helper "$R/push"',
  'mkdir -p "$R/push/main" && cd "$R/push/main" && git init -q && git remote add origin "$REMOTE" || fail "the check of main could not be set up"',
  'git fetch -q --filter=tree:0 origin main || fail "main could not be read from $REPO"',
  'MAIN=$(git rev-parse FETCH_HEAD)',
  'if ! git merge-base --is-ancestor "$SHA" "$MAIN" 2>/dev/null; then',
  '  fail "$SHA is not on main (main is at ${MAIN:0:12}): the runner publishes only what Ship pushed to main"',
  'fi',
  'say "push: $SHA is on main (main is at ${MAIN:0:12})"',
  'EXPECT=$(cat "$R/charts.sha")',
  '[ -z "$EXPECT" ] || echo "$R/charts/.git/objects" >> "$R/work/site/.git/objects/info/alternates"',
  'git -C "$R/work/site" -c core.hooksPath=/dev/null push -q --force-with-lease="charts:$EXPECT" "$REMOTE" charts:charts || fail "charts was not pushed: it moved since ${EXPECT:0:12}, or the push was refused"',
  'say "pushed charts: $PKG $VERSION; dev-extension-repo serves it within ~15 s"',
].join('\n');

/**
 * The Job, as dev-api makes it in the experiment workspace's namespace. `helper` is B3's credential helper as text
 * (workspace-credential.mjs credentialHelperSource), `remote` where git fetches and pushes (GitHub's https URL).
 * `proof` is the Job's release proof (workspace-proof.mjs proofReleaseMint): `fetch` and `push` alone carry it, with
 * their pod's name and uid, which the helper binds its token to, since external-services-api enforces the proof on git
 * and takes this one only from the Job's own pod (R1).
 */
export function releaseRunnerJob({
  version, sha, workspace, helper, remote = `https://github.com/${ releaseRunnerRepo() }.git`, gitName = '', gitEmail = '', repoUrl = RELEASE_RUNNER_REPO_URL, image = '', proof = '',
}) {
  const name = releaseRunnerJobName(version);
  const labels = { app: 'dev-release', 'dev.rancher.io/release': version, 'dev.rancher.io/workspace': workspace };
  const author = gitName && gitEmail ? { name: gitName, email: gitEmail } : RELEASE_RUNNER_AUTHOR;
  const env = (more = []) => [
    { name: 'SHA', value: sha },
    { name: 'VERSION', value: version },
    { name: 'REPO', value: releaseRunnerRepo() },
    { name: 'REMOTE', value: remote },
    { name: 'PKG', value: RELEASE_RUNNER_PKG },
    ...more,
  ];
  const release = { name: 'release', mountPath: '/release' };
  // What the two steps that ask the credential service carry besides the helper (R1).
  const git = [
    { name: 'RELEASE_GIT_HELPER', value: helper },
    ...(proof ? [
      { name: 'RELEASE_GIT_PROOF', value: proof },
      { name: 'RELEASE_POD_NAME', valueFrom: { fieldRef: { apiVersion: 'v1', fieldPath: 'metadata.name' } } },
      { name: 'RELEASE_POD_UID', valueFrom: { fieldRef: { apiVersion: 'v1', fieldPath: 'metadata.uid' } } },
    ] : []),
  ];
  // The workspace account's token, where a pod has it by default, in the two steps that ask the credential service.
  const account = { name: 'account', mountPath: '/var/run/secrets/kubernetes.io/serviceaccount', readOnly: true };
  const extApiToken = { name: 'ext-api-token', mountPath: '/var/run/secrets/external-services-api', readOnly: true };
  const step = (stepName, image, script, more = {}) => ({
    name:      stepName,
    image,
    command:   ['/bin/bash', '-c', script],
    resources: RELEASE_RUNNER_RESOURCES[stepName],
    ...more,
  });

  return {
    apiVersion: 'batch/v1',
    kind:       'Job',
    metadata:   {
      name, namespace: `dev-${ workspace }`, labels, annotations: { 'dev.rancher.io/release-sha': sha },
    },
    spec: {
      backoffLimit:            0,
      activeDeadlineSeconds:   RELEASE_RUNNER_DEADLINE_SECONDS,
      ttlSecondsAfterFinished: RELEASE_RUNNER_JOB_KEEP_SECONDS,
      template:                {
        metadata: { labels },
        spec:     {
          serviceAccountName:           RELEASE_RUNNER_ACCOUNT,
          // Projected below into `fetch` and `push` alone, so the steps that run the branch's code carry no token.
          automountServiceAccountToken: false,
          enableServiceLinks:           false,
          restartPolicy:                'Never',
          securityContext:              {
            runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, runAsNonRoot: true,
          },
          initContainers: [
            step('fetch', RELEASE_RUNNER_IMAGES.node, RELEASE_RUNNER_FETCH, { env: env(git), volumeMounts: [release, account, extApiToken] }),
            step('build', RELEASE_RUNNER_IMAGES.node, RELEASE_RUNNER_BUILD, {
              env: env([
                { name: 'YARN_CACHE_FOLDER', value: '/yarn-cache' }, { name: 'GATE_SECONDS', value: String(RELEASE_RUNNER_GATE_SECONDS) },
                // The image Job's, by digest (RELEASE_RUNNER_IMAGE_REF); anything else is not passed on.
                ...(RELEASE_RUNNER_IMAGE_REF.test(String(image || '')) ? [{ name: 'WORKSPACE_IMAGE_REF', value: image }] : []),
              ]),
              volumeMounts: [release, { name: 'yarn-cache', mountPath: '/yarn-cache' }],
            }),
            step('site', RELEASE_RUNNER_IMAGES.helm, RELEASE_RUNNER_SITE, {
              env: env([
                { name: 'KEEP', value: String(RELEASE_RUNNER_KEEP) }, { name: 'REPO_URL', value: repoUrl },
                { name: 'GIT_NAME', value: author.name }, { name: 'GIT_EMAIL', value: author.email },
              ]),
              volumeMounts: [release],
            }),
          ],
          containers: [
            step('push', RELEASE_RUNNER_IMAGES.node, RELEASE_RUNNER_PUSH, { env: env(git), volumeMounts: [release, account, extApiToken] }),
          ],
          volumes: [
            { name: 'release', emptyDir: { sizeLimit: '6Gi' } },
            { name: 'yarn-cache', hostPath: { path: RELEASE_RUNNER_YARN_CACHE, type: 'Directory' } },
            {
              name:      'account',
              projected: {
                sources: [
                  { serviceAccountToken: { path: 'token', expirationSeconds: 3607 } },
                  { configMap: { name: 'kube-root-ca.crt', items: [{ key: 'ca.crt', path: 'ca.crt' }] } },
                  { downwardAPI: { items: [{ path: 'namespace', fieldRef: { apiVersion: 'v1', fieldPath: 'metadata.namespace' } }] } },
                ],
              },
            },
            {
              name:      'ext-api-token',
              projected: {
                sources: [
                  { serviceAccountToken: { audience: 'external-services-api', path: 'token', expirationSeconds: 3607 } },
                ],
              },
            },
          ],
        },
      },
    },
  };
}

// -- Reading the Job -------------------------------------------------------------------------------------------

/** Each step's state from the Job's pod: waiting, running, ok or failed, with its exit code and when. */
export function releaseRunnerSteps(pod) {
  const statuses = [...(pod?.status?.initContainerStatuses || []), ...(pod?.status?.containerStatuses || [])];

  return RELEASE_RUNNER_STEPS.map((name) => {
    const s = statuses.find((c) => c?.name === name);
    const done = s?.state?.terminated;
    const running = s?.state?.running;

    if (done) {
      return {
        name, state: done.exitCode === 0 ? 'ok' : 'failed', exitCode: Number(done.exitCode), reason: String(done.reason || ''), startedAt: String(done.startedAt || ''), finishedAt: String(done.finishedAt || ''),
      };
    }

    return {
      name, state: running ? 'running' : 'waiting', exitCode: null, reason: String(s?.state?.waiting?.reason || ''), startedAt: String(running?.startedAt || ''), finishedAt: '',
    };
  });
}

/**
 * Where the Job is: `running`, `succeeded`, or `failed` with why, in a sentence. The log's own FAILED line is the
 * best why, then the step that failed and how, then the Job's condition (its deadline, say).
 */
export function releaseRunnerOutcome(job, steps, log = '') {
  const conditions = job?.status?.conditions || [];
  const complete = conditions.some((c) => c.type === 'Complete' && c.status === 'True') || Number(job?.status?.succeeded) > 0;
  const failedCondition = conditions.find((c) => c.type === 'Failed' && c.status === 'True');
  const failedStep = (steps || []).find((s) => s.state === 'failed');

  if (complete && !failedStep) {
    return { outcome: 'succeeded', why: '' };
  }
  if (!failedStep && !failedCondition && !(Number(job?.status?.failed) > 0)) {
    return { outcome: 'running', why: '' };
  }
  const said = [...String(log).matchAll(/^\[release\] FAILED: (.*)$/gm)].pop()?.[1];

  if (said) {
    return { outcome: 'failed', why: `${ said.replace(/; nothing was published$/, '') }: nothing was published.` };
  }
  if (failedStep) {
    return { outcome: 'failed', why: `The ${ failedStep.name } step ended ${ failedStep.reason === 'OOMKilled' ? 'out of memory' : `with exit ${ failedStep.exitCode }${ failedStep.reason ? ` (${ failedStep.reason })` : '' }` }: nothing was published.` };
  }

  return { outcome: 'failed', why: `The Job failed${ failedCondition?.reason ? ` (${ failedCondition.reason }${ failedCondition.message ? `: ${ String(failedCondition.message).slice(0, 200) }` : '' })` : '' }: nothing was published.` };
}

/** The steps' logs as one, `== step ==` before each, the end kept: RELEASE_RUNNER_LOG_LINES lines, RELEASE_RUNNER_LOG_BYTES at most. */
export function releaseRunnerLog(parts) {
  const text = RELEASE_RUNNER_STEPS.filter((name) => parts?.[name]).map((name) => `== ${ name } ==\n${ String(parts[name]).replace(/\r/g, '').replace(/\n+$/, '') }`).join('\n');
  let lines = text.split('\n');
  let cut = false;

  if (lines.length > RELEASE_RUNNER_LOG_LINES) {
    lines = lines.slice(-RELEASE_RUNNER_LOG_LINES);
    cut = true;
  }
  let joined = lines.join('\n');

  if (joined.length > RELEASE_RUNNER_LOG_BYTES) {
    joined = joined.slice(-RELEASE_RUNNER_LOG_BYTES).replace(/^[^\n]*\n/, '');
    cut = true;
  }

  return { text: joined, cut };
}

/**
 * The states in which the release the runner took up last is still on its way to the pages: being listed, waiting for
 * an admin page to install it, installing, being checked, or being rolled back. A sha shipped meanwhile waits behind
 * it, and saying `waiting` over it left the pages - which install on `ready` (release-install.mjs) - nothing to do,
 * so each waited on the other: 0.3.822, shipped while 0.3.821 was `ready`, held 0.3.821 out of every install until it
 * was dropped (2026-11-18). The one behind is still said, in `pending`.
 */
const RELEASE_RUNNER_IN_HAND = ['published', 'ready', 'installing', 'verifying', 'rolling-back'];

/**
 * Why the live build of the commit last shipped failed, '' when it did not. The release's Job builds from nothing and
 * passes all the same, and a live tab goes on showing the last build that worked (LB1: two and a half hours, and
 * nobody was told).
 */
export function releaseRunnerLive(state, build) {
  const shipped = (state?.shipped || []).at(-1) || state?.release;

  if (!shipped?.sha || build?.state !== 'failed' || build.sha !== shipped.sha) {
    return '';
  }
  const error = String(build.errors?.[0]?.message || build.why || '').split('\n')[0].slice(0, 200);
  const what = `The live build of ${ shipped.version || shipped.sha.slice(0, 12) }${ build.dirty ? ', with uncommitted changes on top,' : '' } failed`;

  return `${ what }${ error ? `: ${ error }` : '' }. ${ build.serving ? `Live tabs stay on #${ build.serving }` : 'Live tabs have no build' } until it builds.`;
}

/**
 * The release field of GET /live, from what the runner keeps (`state`), the lock and the index as last read. `state`
 * is one of RELEASE_RUNNER_STATES: what the runner is doing now. While a shipped sha waits its turn it is `queued`
 * (its version not read yet) or `waiting` (read; why in `pending.why`), unless the release before it is still in hand
 * (RELEASE_RUNNER_IN_HAND), and `pending` names it; the rest is the newest release the runner took up, running or
 * finished, and what became of it. Bounded: pushed to every page that follows /live.
 */
export function releaseRunnerView({
  state = null, lock = null, index = null, build = null,
} = {}) {
  const release = state?.release || null;
  const waiting = (state?.shipped || []).filter((e) => e.state === 'pending');
  const next = waiting[waiting.length - 1] || null;
  let word = release?.state || 'idle';

  if (lock) {
    word = 'building';
  } else if (next && !RELEASE_RUNNER_IN_HAND.includes(release?.state)) {
    word = next.version ? 'waiting' : 'queued';
  }

  return {
    state:      RELEASE_RUNNER_STATES.includes(word) ? word : 'idle',
    version:    String(release?.version || ''),
    sha:        String(release?.sha || ''),
    workspace:  String(release?.workspace || ''),
    namespace:  String(release?.namespace || ''),
    job:        String(release?.job || ''),
    step:       String(release?.step || ''),
    steps:      Array.isArray(release?.steps) ? release.steps : [],
    outcome:    String(release?.state || ''),
    why:        String(release?.why || ''),
    startedAt:  String(release?.startedAt || ''),
    finishedAt: String(release?.finishedAt || ''),
    listedAt:   String(release?.listedAt || ''),
    log:        String(release?.log || ''),
    logCut:     !!release?.logCut,
    pending:    next ? {
      sha: next.sha, workspace: next.workspace, at: next.at, version: next.version || '', why: next.why || '',
    } : null,
    shipped: (state?.shipped || []).slice(-5).map((e) => ({
      sha: e.sha, workspace: e.workspace, at: e.at, version: e.version || '', state: e.state, why: e.why || '',
    })),
    lock: lock ? {
      version: String(lock.version || ''), sha: String(lock.sha || ''), job: String(lock.job || ''), at: String(lock.at || ''), by: String(lock.by || ''),
    } : null,
    // No time in it: a read of the index that found what the last one did changes nothing a page is pushed.
    index: index ? { newest: String(index.newest || ''), versions: (index.versions || []).slice(0, RELEASE_RUNNER_KEEP), error: String(index.error || '') } : null,
    main:    state?.main ? { sha: String(state.main.sha || ''), at: String(state.main.at || '') } : null,
    history: (state?.history || []).slice(-RELEASE_RUNNER_HISTORY_MAX),
    // Phase 5c: the install record, the checks and the rollback (release-verify.mjs), the last good release, the pin.
    install:  release?.install || null,
    checks:   Array.isArray(release?.checks) ? release.checks : [],
    deadline: String(release?.deadline || ''),
    rollback: release?.rollback || null,
    good:     state?.good || null,
    pin:      state?.pin || null,
    live:     releaseRunnerLive(state, build),
  };
}

/**
 * What the answer to `POST /live/shipped` says the runner will do with `sha`, in a sentence the agent reports, and the
 * live build's failure on it when that is known already.
 */
export function releaseRunnerNote(view, sha) {
  return [releaseRunnerNoteOf(view, sha), view?.live].filter(Boolean).join(' ');
}

function releaseRunnerNoteOf(view, sha) {
  const short = String(sha || '').slice(0, 12);
  const entry = (view?.shipped || []).find((e) => e.sha === sha);

  if (view?.sha === sha && view.version) {
    if (view.state === 'building' || view.outcome === 'building') {
      return `Building ${ view.version } from ${ short } in Job ${ view.job } (${ view.namespace }). /live's release field follows each step; nothing is published unless the tests and the build pass and ${ short } is on main.`;
    }
    if (view.outcome === 'failed') {
      return `${ view.version } from ${ short } failed: ${ view.why }`;
    }
    if (view.outcome === 'published' || view.outcome === 'ready') {
      return `${ view.version } from ${ short } is published${ view.outcome === 'ready' ? ', and dev-extension-repo lists it' : '' }.`;
    }
  }
  if (!entry) {
    return `${ short } is not a sha the runner holds.`;
  }
  if (['skipped', 'dropped', 'superseded'].includes(entry.state)) {
    return `Nothing is built for ${ short }: ${ entry.why }`;
  }
  if (entry.state === 'pending') {
    return entry.version
      ? `${ entry.version } from ${ short } waits its turn: ${ entry.why || 'another release holds the lock' }`
      : `Taken: the runner reads ${ short }'s version from GitHub${ entry.why ? ` (${ entry.why })` : '' }, and builds it if it is newer than the charts index.`;
  }

  return `Taken: ${ short } (${ entry.state }).`;
}

// -- The workspace image -------------------------------------------------------------------------------------

/** Where the image Job runs and its packages token is kept: dev-api's own namespace, which no workspace can read. */
export const RELEASE_RUNNER_IMAGE_NAMESPACE = 'dev-system';
/** The package the workspace image is published as, under the extension repository's owner on ghcr.io. */
export const RELEASE_RUNNER_IMAGE_PACKAGE = 'dev-workspace';
/**
 * The Secret in dev-system holding a GitHub token that may write packages, as `token`: the person's to make (spec
 * section 8, D13), and read by the image Job alone, through its env. Absent, no image is published and the release
 * names the one its source already does.
 */
export const RELEASE_RUNNER_IMAGE_SECRET = 'dev-release-packages';
/** The two files of the sha the image Job runs, laid out as the repository has them. */
export const RELEASE_RUNNER_IMAGE_FILES = { 'workspace-image.mjs': `pkg/${ RELEASE_RUNNER_PKG }/workspace-image.mjs`, 'workspace-image.sh': 'scripts/workspace-image.sh' };
/** apt, one layer, and a first push of the base's layers: measured builds take minutes, so half an hour. */
export const RELEASE_RUNNER_IMAGE_DEADLINE_SECONDS = 30 * 60;
export const RELEASE_RUNNER_IMAGE_RESOURCES = { requests: { cpu: '250m', memory: '512Mi' }, limits: { cpu: '2', memory: '2Gi' } };
/** An image as the release names it: the package by digest, never by tag (N5.1). */
export const RELEASE_RUNNER_IMAGE_REF = /^ghcr\.io\/[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}@sha256:[0-9a-f]{64}$/;

/** The package for a repository (`owner/name`): `ghcr.io/<owner>/dev-workspace`, '' with none. GHCR names are lower case. */
export function releaseRunnerImageRepo(repo = releaseRunnerRepo()) {
  const owner = String(repo || '').split('/')[0].toLowerCase();

  return /^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) ? `ghcr.io/${ owner }/${ RELEASE_RUNNER_IMAGE_PACKAGE }` : '';
}

export function releaseRunnerImageJobName(version) {
  return `dev-release-image-${ String(version).replace(/\./g, '-') }`;
}

/**
 * The image Job's script (the base image, as root, since scripts/workspace-image.sh installs with apt into a fresh
 * container of it): the sha's image hash, then the package's digest for that tag; only with none is the image built
 * and pushed. The last line is the image by digest, which dev-api reads (releaseRunnerImageOf). The token goes to
 * curl and crane in files in the Job's own emptyDir (curl's `-H @file`), never on a command line or to the log.
 */
export const RELEASE_RUNNER_IMAGE = [
  'set -uo pipefail',
  ...RELEASE_RUNNER_SAY,
  // /src and /work in the Job; the tests point them elsewhere and run the script as it is.
  'S=${IMAGE_SRC:-/src}',
  'export HOME="${IMAGE_WORK:-/work}/home" WORK="${IMAGE_WORK:-/work}/image"',
  'mkdir -p "$HOME/.docker" "$WORK"',
  'M="$S/pkg/$PKG/workspace-image.mjs"',
  'HASH=$(node --input-type=module -e \'const m = await import(process.argv[1]); console.log(await m.workspaceImageHash());\' "$M") || fail "$SHA\'s workspace-image.mjs gave no image hash"',
  '[[ "$HASH" =~ ^[0-9a-f]{64}$ ]] || fail "$SHA\'s workspace-image.mjs gave \"$HASH\" as its hash"',
  'P=${IMAGE#ghcr.io/}',
  'say "image: $SHA describes $IMAGE:$HASH"',
  '[ -n "${PACKAGES_TOKEN:-}" ] || fail "the packages token is empty"',
  'umask 077',
  'AUTH=$(printf "release:%s" "$PACKAGES_TOKEN" | base64 -w0)',
  'printf \'{"auths":{"ghcr.io":{"auth":"%s"}}}\' "$AUTH" > "$HOME/.docker/config.json"',
  'printf "Authorization: Basic %s\\n" "$AUTH" > "$HOME/.basic"',
  'curl -sf --max-time 60 -H @"$HOME/.basic" "https://ghcr.io/token?service=ghcr.io&scope=repository:$P:pull,push" | node -e \'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{const t=JSON.parse(s||"{}").token;if(!t){process.exit(1);}process.stdout.write("Authorization: Bearer "+t+"\\n");})\' > "$HOME/.bearer" || fail "ghcr.io did not take the packages token for $P"',
  // crane reads the config file; nothing after this needs the token in the environment.
  'rm -f "$HOME/.basic"',
  'unset PACKAGES_TOKEN AUTH',
  'digest() { curl -sfI --max-time 60 -H @"$HOME/.bearer" -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json" "https://ghcr.io/v2/$P/manifests/$HASH" | tr -d "\\r" | sed -n "s/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p" | head -n 1; }',
  'public_pull() { curl -sf --max-time 30 "https://ghcr.io/token?service=ghcr.io&scope=repository:$P:pull" | node -e \'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{const t=JSON.parse(s||"{}").token;if(!t){process.exit(1);}process.stdout.write("Authorization: Bearer "+t+"\\n");})\' > "$HOME/.anon" && curl -sfI --max-time 30 -H @"$HOME/.anon" -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json" "https://ghcr.io/v2/$P/manifests/$1" >/dev/null; }',
  'D=$(digest)',
  'if [ -n "$D" ]; then',
  '  public_pull "$D" || fail "$IMAGE@$D is not anonymously pullable on ghcr.io (package is private); make $P public in GitHub Packages settings so workspace pods can pull it"',
  '  say "image: $IMAGE@$D (its hash had an image already: nothing pushed)"',
  '  exit 0',
  'fi',
  'say "image: no image has hash $HASH yet: building and pushing it"',
  'WORKSPACE_IMAGE_DECISION=8a bash "$S/scripts/workspace-image.sh" --push "$IMAGE:$HASH" || fail "scripts/workspace-image.sh did not build and push it"',
  'D=$(digest)',
  '[[ "$D" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "$IMAGE:$HASH was pushed, and ghcr.io names no digest for it"',
  'public_pull "$D" || fail "$IMAGE@$D is not anonymously pullable on ghcr.io (package is private); make $P public in GitHub Packages settings so workspace pods can pull it"',
  'say "image: $IMAGE@$D (pushed)"',
].join('\n');

/**
 * The image Job, in dev-system: one container of the base as root, the sha's two files from ConfigMap `<name>`, the
 * packages token from RELEASE_RUNNER_IMAGE_SECRET as env, and no ServiceAccount token. dev-api makes the ConfigMap
 * (`files`, by RELEASE_RUNNER_IMAGE_FILES's keys) beside it.
 */
export function releaseRunnerImageJob({
  version, sha, namespace = RELEASE_RUNNER_IMAGE_NAMESPACE, image = releaseRunnerImageRepo(),
}) {
  const name = releaseRunnerImageJobName(version);
  const labels = { app: 'dev-release-image', 'dev.rancher.io/release': version };

  return {
    apiVersion: 'batch/v1',
    kind:       'Job',
    metadata:   {
      name, namespace, labels, annotations: { 'dev.rancher.io/release-sha': sha },
    },
    spec: {
      backoffLimit:            0,
      activeDeadlineSeconds:   RELEASE_RUNNER_IMAGE_DEADLINE_SECONDS,
      ttlSecondsAfterFinished: RELEASE_RUNNER_JOB_KEEP_SECONDS,
      template:                {
        metadata: { labels },
        spec:     {
          automountServiceAccountToken: false,
          enableServiceLinks:           false,
          restartPolicy:                'Never',
          containers:                   [{
            name:            'image',
            image:           RELEASE_RUNNER_IMAGES.node,
            command:         ['/bin/bash', '-c', RELEASE_RUNNER_IMAGE],
            resources:       RELEASE_RUNNER_IMAGE_RESOURCES,
            // apt into the container itself: root, and nothing more (no privilege, no host path, no capability added).
            securityContext: { runAsUser: 0, runAsNonRoot: false, allowPrivilegeEscalation: false },
            env:             [
              { name: 'SHA', value: sha },
              { name: 'VERSION', value: version },
              { name: 'PKG', value: RELEASE_RUNNER_PKG },
              { name: 'IMAGE', value: image },
              { name: 'PACKAGES_TOKEN', valueFrom: { secretKeyRef: { name: RELEASE_RUNNER_IMAGE_SECRET, key: 'token' } } },
            ],
            volumeMounts: [{ name: 'src', mountPath: '/src', readOnly: true }, { name: 'work', mountPath: '/work' }],
          }],
          volumes: [
            {
              name:      'src',
              configMap: { name, defaultMode: 0o555, items: Object.entries(RELEASE_RUNNER_IMAGE_FILES).map(([key, file]) => ({ key, path: file })) },
            },
            { name: 'work', emptyDir: { sizeLimit: '6Gi' } },
          ],
        },
      },
    },
  };
}

/** The image a finished image Job's log names: `{ ref, pushed }`, or null when it names none. */
export function releaseRunnerImageOf(log) {
  const lines = String(log || '').split('\n').map((l) => /^\[release\] image: (\S+) \((pushed|its hash had an image already: nothing pushed)\)$/.exec(l.trim())).filter(Boolean);
  const last = lines[lines.length - 1];

  return last && RELEASE_RUNNER_IMAGE_REF.test(last[1]) ? { ref: last[1], pushed: last[2] === 'pushed' } : null;
}
