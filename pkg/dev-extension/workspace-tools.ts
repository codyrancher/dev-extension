// What the page does inside a workspace's pod: read from its checkout, run its dev server, build a
// share, put an artifact in it, read a conversation's pane.
//
// Making the pod into the harness's project container - the skills, gh, the tokens and the
// checkout - used to be here too, run from the page on every action. dev-api does it now, as the
// prepare step of a workspace's setup (dev-api/server.mjs, wsPrepare), with the same scripts
// (workspace-provision.mjs): the page asks (workspace-service.ts) and no longer has to stay open
// for it to finish.

import {
  podExecDetail, workspaceCommandPod, workspaceNamespace, WORKSPACE_CONTAINER, devFetch, clusterBase
} from './api';
import { adminHold } from './admin-hold.mjs';
import { nodeScript, nodeCommand } from './workspace-provision.mjs';
import { holdsOf, holdsScript } from './workspace-holds.mjs';
import { UNREWRITE_B64 } from './apps';
import { DEV_SERVER_PROCESS } from './workspace-config';
import { treeVolumes } from './lte';
import { workspaceRoot } from './config/constants';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// The scripts, the versions and the paths are workspace-provision.mjs's, shared with dev-api,
// which prepares a workspace itself when a review starts with no dashboard open.

/** Where the pod is: everything below execs into it. `own` is false in a collaborator's, which has the tree and none of the workspace's processes. */
export interface WorkspaceTarget {
  workspace: string;
  namespace: string;
  pod: string;
  own: boolean;
}

/** What asking again in a minute is all it takes for. */
function notYet(): Error {
  return Object.assign(new Error('This workspace can\'t be opened from here yet. Try again in a minute.'), { notYet: true });
}

/**
 * Why the pod could not be used, as it is thrown. A person's right to it comes with the owner's Rancher project, which a
 * workspace joins within a minute (V74): until then Rancher refuses its pods, and a command in one, which a browser says
 * only as a connection that failed. That is `notYet`, since asking again is all it takes. An administrator is never
 * refused, so theirs is a connection that did fail.
 */
function podError(e: Json): Error {
  const refused = e?.status === 403 || (adminHold.admin === false && /connection to the pod failed/.test(String(e?.message || '')));

  return refused ? notYet() : e;
}

async function workspaceTarget(workspace: string): Promise<WorkspaceTarget> {
  const { pod, own } = await workspaceCommandPod(workspace).catch((e) => {
    throw podError(e);
  });

  // dev-api makes a collaborator's within a minute of their being added.
  if (!pod && !own) {
    throw notYet();
  }
  if (!pod) {
    throw new Error(`Workspace ${ workspace } has no running pod yet; its conversations run there, so wait for it to start.`);
  }

  return {
    workspace, namespace: workspaceNamespace(workspace), pod, own,
  };
}

function b64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary);
}

/**
 * One script in the workspace's pod, and the reason when it did not run.
 *
 * Every caller below checks a marker the script prints - `ENV-OK`, `TUNNEL-OK`, `CHECKOUT-OK` -
 * and reports a failure to whoever pressed the button. An exec that never ran prints no marker
 * and, through `podExecOnce`, carries no reason either: the apiserver's status is on a channel
 * that function drops. So "The workspace's environment could not be written:" ended at the
 * colon, which tells a person nothing and tells the next reader of this file nothing either.
 *
 * The script's own stderr is already folded into stdout by the `2>&1` above, so anything left
 * here is the exec itself failing - a pod that went away, a timeout, a refused socket - and
 * that is worth throwing rather than returning as an empty string.
 */
async function ran(target: WorkspaceTarget, command: string[]): Promise<string> {
  const { out, status } = await podExecDetail(target.namespace, target.pod, WORKSPACE_CONTAINER, command);

  if (!out && status) {
    throw podError(new Error(status));
  }

  return out;
}

/**
 * The same, as the pane's user, with its home: the user the checkout and the tmux server belong to, or a collaborator's
 * own, who is in its group. What either writes into the tree stays writable for the other.
 */
async function asNode(target: WorkspaceTarget, script: string): Promise<string> {
  const file = `/tmp/.dev-${ Date.now().toString(36) }${ Math.random().toString(36).slice(2, 8) }.sh`;

  return ran(target, nodeCommand(b64(nodeScript(workspaceRoot(target.workspace), `umask 002\n${ script }`)), file));
}

/**
 * The last answer about each workspace's dev server, in flight or just landed.
 *
 * Three components ask as a workspace page opens, and each was its own exec. `pgrep` sees only the
 * workspace pod, so this cannot move to the service, but they can share one. Stopping or starting
 * the server forgets the answer, so a person's own change is never hidden by this.
 *
 * Ten seconds, because the rail asks after its first status and evidence reads have landed, which
 * was about 4.4s in and past the three this used to be, so that read was a second exec. It still
 * needs the answer, for stopForStage. Nothing asks this on a beat shorter than the page's 15s.
 */
const DEV_SERVER_FRESH_MS = 10_000;
const devServerAsked = new Map<string, { at: number; answer: Promise<{ running: boolean; paused: boolean }> }>();

/**
 * Whether this workspace is running a dev server, and whether one has been stopped on purpose.
 *
 * One exec, from the page: `pgrep` for the server, webpack or Vite, and a look for the pause file
 * the supervisor reads. Cheap enough to ask on every stage, which is the point - a webpack holding two
 * gigabytes for a workspace nobody is looking at is the most expensive idle thing on the node,
 * and it cannot be turned off from a page that does not know it is there. In a collaborator's pod nothing is running,
 * so their page never stops the owner's on its own; that it was paused is a file, and is read there too.
 */
export function devServerState(workspace: string): Promise<{ running: boolean; paused: boolean }> {
  const held = devServerAsked.get(workspace);

  if (held && Date.now() - held.at < DEV_SERVER_FRESH_MS) {
    return held.answer;
  }

  const answer = readInWorkspace(workspace, [
    'cd $WS 2>/dev/null || exit 0',
    `pgrep -f "${ DEV_SERVER_PROCESS }" >/dev/null 2>&1 && echo RUNNING`,
    '[ -f $WS/.dev-server.off ] && echo PAUSED',
  ].join('\n')).catch(() => null).then((out) => {
    // A failed read is not worth remembering: the next caller may as well try again.
    if (out === null && devServerAsked.get(workspace)?.answer === answer) {
      devServerAsked.delete(workspace);
    }

    return { running: !!out?.includes('RUNNING'), paused: !!out?.includes('PAUSED') };
  });

  devServerAsked.set(workspace, { at: Date.now(), answer });

  return answer;
}

/** Stop this workspace's dev server and keep it stopped, through the workspace's own command. */
export async function stopDevServer(workspace: string): Promise<string> {
  devServerAsked.delete(workspace);

  return readInWorkspace(workspace, 'cd $WS/dashboard 2>/dev/null || cd $WS; $WS/bin/dev-server stop 2>&1 | tail -2');
}

/** Let it run again. */
export async function startDevServer(workspace: string): Promise<string> {
  devServerAsked.delete(workspace);

  return readInWorkspace(workspace, 'cd $WS/dashboard 2>/dev/null || cd $WS; $WS/bin/dev-server start 2>&1 | tail -2');
}

/** How often the server's supervisor looks for the file that stops it (apps.ts, WORKSPACE_SERVE), and some more. */
const DEV_SERVER_LOOK_MS = 12_000;

/** Stop it and start it again. A collaborator's command can't stop the process itself, so the file waits for the supervisor. */
export async function restartDevServer(workspace: string): Promise<void> {
  const { own } = await workspaceTarget(workspace);

  await stopDevServer(workspace);
  if (!own) {
    await new Promise((resolve) => setTimeout(resolve, DEV_SERVER_LOOK_MS));
  }
  await startDevServer(workspace);
}

/** Read something out of the checkout, as its owner. What the Review tab is drawn from. */
export async function readInWorkspace(workspace: string, script: string): Promise<string> {
  return asNode(await workspaceTarget(workspace), script);
}

/** How long a delete waits to hear what the workspace holds before it asks without knowing. */
const HOLDS_WAIT_MS = 15_000;

/** What the checkout holds that GitHub does not (workspace-holds.mjs). Never thrown: a stopped workspace, or one that does not answer, is not known. */
export async function workspaceHolds(workspace: string, about: { repo?: string; pr?: number } = {}): Promise<ReturnType<typeof holdsOf>> {
  const late = new Promise<string>((resolve) => {
    setTimeout(() => resolve(''), HOLDS_WAIT_MS);
  });

  return holdsOf(await Promise.race([readInWorkspace(workspace, holdsScript(about)).catch(() => ''), late]));
}

// ── Sharing: the checkout, built, for nginx to serve ────────────────────────────────────────

export type ShareKind = 'dashboard' | 'storybook';

/** The branch the checkout is on, and its head. */
export async function workspaceBranch(workspace: string): Promise<{ branch: string; sha: string }> {
  const { branch, sha } = await workspaceBranches(workspace);

  return { branch, sha };
}

export interface WorkspaceBranches {
  /** The branch the checkout is on, and its head. */
  branch: string;
  sha: string;
  /** Every local branch, with its head, the current one first. */
  branches: { name: string; sha: string }[];
}

/** The checkout's branches, for a Share tab picking one to build. */
export async function workspaceBranches(workspace: string): Promise<WorkspaceBranches> {
  const out = await readInWorkspace(workspace, [
    `cd $WS/dashboard 2>/dev/null || exit 0`,
    'echo "@@HEAD $(git rev-parse --abbrev-ref HEAD 2>/dev/null) $(git rev-parse --short HEAD 2>/dev/null)"',
    "git for-each-ref --sort=-committerdate --format='%(refname:short) %(objectname:short)' refs/heads 2>/dev/null | head -n 60",
  ].join('\n')).catch(() => '');
  const lines = out.trim().split('\n');
  const head = lines.find((l) => l.startsWith('@@HEAD ')) || '@@HEAD';
  const [branch = '', sha = ''] = head.replace('@@HEAD', '').trim().split(/\s+/);
  const branches = lines.filter((l) => !l.startsWith('@@HEAD') && l.trim()).map((l) => {
    const [name, bsha = ''] = l.trim().split(/\s+/);

    return { name, sha: bsha };
  });

  branches.sort((a, b) => (a.name === branch ? -1 : b.name === branch ? 1 : 0));

  return { branch, sha, branches };
}

/**
 * Build the checkout as it is - the branch it is on, uncommitted changes included - into
 * <workspace>/share/<kind>, where the dashboard-preview App's nginx serves it from (apps.ts,
 * sourceDir). In a tmux session of its own in the workspace pod, so it outlives this page and
 * can be watched; into a `.next` directory that is swapped in when it succeeds, so the link
 * keeps serving the last good build while the next one compiles.
 *
 * `base` is where a dashboard build routes and fetches its assets (previews.ts, previewBase);
 * a Storybook is a plain static site and ignores it.
 */
export async function buildShare(workspace: string, kind: ShareKind, base: string, ref = ''): Promise<'started' | 'already-building'> {
  const target = await workspaceTarget(workspace);
  const script = [
    '#!/bin/bash',
    // Its own, because this one is written to a file and run later by the builder Job, outside
    // the runners below that put WS in the shell for a script they carry.
    `WS=${ workspaceRoot(workspace) }`,
    'KIND=$1; BASE=$2; REF=$3',
    `cd $WS/dashboard || exit 1`,
    'mkdir -p $WS/.share $WS/share',
    'S=$WS/.share/$KIND.status; L=$WS/.share/$KIND.log',
    'branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null); sha=$(git rev-parse --short HEAD 2>/dev/null)',
    // Never built in the checkout itself. The dev server running there shares
    // node_modules/.cache with anything else that builds there, and a production build that
    // reads the dev server's cached script blocks comes out half compiled (a <script setup>
    // component whose template was never attached: RcButton rendered nothing, so the shared
    // login page had no buttons). So the source is staged: a worktree of the branch asked for,
    // or a copy of the working tree as it is, uncommitted changes included; node_modules come
    // along as hard links (the same files, no second install) minus the cache; the staging
    // goes when the build is done.
    'WT=$WS/.share/src-$KIND',
    'git worktree remove --force $WT >/dev/null 2>&1; rm -rf $WT; mkdir -p $WT',
    'if [ -n "$REF" ] && [ "$REF" != "$branch" ]; then',
    '  rmdir $WT; git worktree add --detach $WT "$REF" >/dev/null 2>&1 || { echo "failed $(date -u +%FT%TZ) $REF unknown $BASE" > $S; exit 1; }',
    '  branch=$REF; sha=$(git -C $WT rev-parse --short HEAD 2>/dev/null)',
    'else',
    "  tar --exclude=./node_modules --exclude='./*/node_modules' --exclude='./pkg/*/node_modules' --exclude=./.git -cf - . | tar -C $WT -xf -",
    'fi',
    "for d in $(find . -maxdepth 3 -name node_modules -type d -not -path '*/node_modules/*'); do mkdir -p $WT/$(dirname $d); cp -al $d $WT/$d; rm -rf $WT/$d/.cache; done",
    'cd $WT',
    // The BASE is recorded, not just the branch and the sha.
    //
    // A build is routed for where it will be served - `/dashboard/` on a public name, the proxy
    // path behind this Rancher - and the two are not interchangeable: a build routed for one and
    // served on the other loads its scripts from an address that answers 401 and HTML, which the
    // browser reports as "Refused to execute script ... MIME type". That is what a share pod
    // fetching a build made for the other base looks like, and nothing could tell, because the
    // status said `ok` either way. A fifth field, so a reader that splits on whitespace and takes
    // four is unaffected - shareStatus does exactly that.
    'echo "building $(date -u +%FT%TZ) $branch $sha $BASE" > $S',
    // At the lowest priority either way: a build is background work, and one that takes the whole
    // node has taken k3s down with it. In the builder it is alone with a limit of its own, so it
    // takes the cores and the heap it was given; anywhere else it leaves half the node alone.
    'if [ "$SHARE_CPUS" = all ]; then',
    '  RUN="nice -n 19"',
    'else',
    '  CORES=$(nproc 2>/dev/null || echo 2); HALF=$(( CORES / 2 )); [ "$HALF" -lt 1 ] && HALF=1',
    '  RUN="nice -n 19 taskset -c 0-$((HALF - 1))"',
    'fi',
    '{',
    '  export NODE_OPTIONS=--max_old_space_size=${SHARE_HEAP_MB:-4096}',
    '  rm -rf $WS/share/$KIND.next',
    '  if [ "$KIND" = storybook ]; then',
    '    $RUN yarn build-storybook && cp -r storybook/storybook-static $WS/share/$KIND.next',
    '  else',
    '    ROUTER_BASE=$BASE RESOURCE_BASE=$BASE OUTPUT_DIR=$WS/share/$KIND.next $RUN yarn build && node $WS/.share/unrewrite.js $WS/share/$KIND.next/index.html',
    '  fi',
    '} > $L 2>&1',
    'RC=$?',
    `cd $WS/dashboard && git worktree remove --force $WT >/dev/null 2>&1; rm -rf $WT`,
    'if [ $RC -eq 0 ] && [ -f $WS/share/$KIND.next/index.html ]; then',
    // The swap, by rename only. `mv a b` puts a *inside* b when b is a directory, so the site
    // has to be out of the way before the new one takes its name - and the old one is moved
    // aside under a name nothing else can hold, rather than to a fixed `.old` that a previous
    // build may have left behind and this one may not have the rights to delete (a build run
    // as root once leaves a directory the pane user cannot remove). Renaming needs write on
    // the parent and nothing else, so it works whoever owns what is there.
    '  OLD=$WS/share/$KIND.old-$(date +%s)-$$',
    '  [ -e $WS/share/$KIND ] && mv $WS/share/$KIND $OLD',
    '  if mv $WS/share/$KIND.next $WS/share/$KIND; then',
    '    echo "ok $(date -u +%FT%TZ) $branch $sha $BASE" > $S',
    '  else',
    '    [ -e $OLD ] && mv $OLD $WS/share/$KIND',
    '    echo "failed $(date -u +%FT%TZ) $branch $sha $BASE" > $S',
    '  fi',
    '  rm -rf $WS/share/$KIND.old-* $WS/share/$KIND.old 2>/dev/null',
    'else',
    '  echo "failed $(date -u +%FT%TZ) $branch $sha $BASE" > $S',
    'fi',
    '',
  ].join('\n');
  const out = await asNode(target, [
    'mkdir -p $WS/.share',
    `echo ${ UNREWRITE_B64 } | base64 -d > $WS/.share/unrewrite.js`,
    `echo ${ b64(script) } | base64 -d > $WS/.share/build.sh && chmod +x $WS/.share/build.sh`,
    'echo SCRIPT-OK',
  ].join('\n'));

  if (!out.includes('SCRIPT-OK')) {
    throw new Error(`The build script could not be written into the workspace: ${ out.trim().slice(-300) }`);
  }

  return startBuilder(workspace, kind, base, ref);
}

// ── The builder ────────────────────────────────────────────────────────────────────────────
//
// A share is built in a Job of its own, not in the workspace's pod. The pod is capped at 5Gi and
// already holds the dev server; a production build of the dashboard asks Node for a 4Gi heap, and
// the two together put the container over its limit, so the kernel killed it - taking the dev
// server, the panes and the conversation with it, and leaving the build "failed ... killed".
//
// The Job mounts the same node directory the workspace does, so it reads the same checkout and
// writes the same `share/<kind>` output and `.share/<kind>.status`; nothing else about the build
// changes. It runs as the workspace's user (1000) so what it writes stays theirs.
const BUILDER_MEMORY = '12Gi';
const BUILDER_CPU = '4';
const BUILDER_HEAP_MB = '8192';

/** The name the skills' share.sh uses too, so a build started either way is the same build. */
function builderName(kind: ShareKind): string {
  return `share-build-${ kind }`;
}

/** The builder Job for this kind, if one exists. `active` is Kubernetes' own count of running pods. */
async function builderJob(workspace: string, kind: ShareKind): Promise<Json | null> {
  return devFetch(`${ clusterBase('local') }/v1/batch.jobs/${ workspaceNamespace(workspace) }/${ builderName(kind) }`).catch(() => null);
}

async function startBuilder(workspace: string, kind: ShareKind, base: string, ref: string): Promise<'started' | 'already-building'> {
  const namespace = workspaceNamespace(workspace);
  const root = workspaceRoot(workspace);
  const { volumes, mounts } = treeVolumes(workspace);
  const existing = await builderJob(workspace, kind);

  if (existing?.status?.active) {
    return 'already-building';
  }
  if (existing) {
    // Finished, and a Job's spec cannot be replaced: take the old one (and its pod) away first.
    await devFetch(`${ clusterBase('local') }/v1/batch.jobs/${ namespace }/${ builderName(kind) }?propagationPolicy=Foreground`, { method: 'DELETE' }).catch(() => null);
    for (let i = 0; i < 30 && await builderJob(workspace, kind); i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  await devFetch(`${ clusterBase('local') }/v1/batch.jobs`, {
    method: 'POST',
    body:   JSON.stringify({
      apiVersion: 'batch/v1',
      kind:       'Job',
      metadata:   { name: builderName(kind), namespace, labels: { 'dev.rancher.io/workspace': workspace, 'dev.rancher.io/share': kind } },
      spec:       {
        backoffLimit: 0,
        // Long enough to read the pod's own logs after a failure, short enough not to pile up.
        ttlSecondsAfterFinished: 1800,
        template:                {
          metadata: { labels: { 'dev.rancher.io/workspace': workspace, 'dev.rancher.io/share': kind } },
          spec:     {
            automountServiceAccountToken: false,
            restartPolicy:                'Never',
            securityContext:              { runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000 },
            containers:                   [{
              name:       'build',
              image:      'node:24',
              command:    ['/bin/bash', `${ root }/.share/build.sh`, kind, base, ref],
              workingDir: `${ root }/dashboard`,
              env:        [
                { name: 'HOME', value: `${ root }/.home` },
                { name: 'WS', value: root },
                // Alone in this container, so the build takes the cores and the heap it was given.
                { name: 'SHARE_CPUS', value: 'all' },
                { name: 'SHARE_HEAP_MB', value: BUILDER_HEAP_MB },
                // The same caches the workspace itself installs into, so a staged build finds
                // what `yarn install` already downloaded rather than fetching it again.
                { name: 'YARN_CACHE_FOLDER', value: '/workspaces/.shared/yarn' },
                { name: 'CYPRESS_CACHE_FOLDER', value: '/workspaces/.shared/cypress' },
                { name: 'npm_config_cache', value: '/workspaces/.shared/npm' },
                { name: 'PLAYWRIGHT_BROWSERS_PATH', value: '/workspaces/.shared/playwright' },
              ],
              resources:    { requests: { cpu: '500m', memory: '1Gi' }, limits: { cpu: BUILDER_CPU, memory: BUILDER_MEMORY } },
              volumeMounts: mounts,
            }],
            volumes,
          },
        },
      },
    }),
  });

  return 'started';
}

export interface ShareBuild {
  state: 'none' | 'building' | 'ok' | 'failed' | 'stopped';
  at: string;
  branch: string;
  sha: string;
  /** The last lines of the build's output, for a failure or a build in progress. */
  log: string;
  /** Whether something is building it right now (the builder Job for this kind). */
  running: boolean;
}

/** What each kind's build in the workspace is up to, off its status file and the tail of its log. */
export async function shareStatus(workspace: string): Promise<Record<ShareKind, ShareBuild>> {
  // Whether a build is still going is the builder Job's to say, as against what the status file
  // last wrote: a build whose Job was killed leaves "building" behind for ever, and a tab that
  // believes it is watching one is a tab that never says the thing that happened.
  const live: Record<string, boolean> = {};

  for (const kind of ['dashboard', 'storybook'] as ShareKind[]) {
    live[kind] = !!(await builderJob(workspace, kind))?.status?.active;
  }
  const out = await readInWorkspace(workspace, [
    'for k in dashboard storybook; do',
    '  echo "@@KIND $k"; cat $WS/.share/$k.status 2>/dev/null || echo none',

    '  echo "@@LOG"; tail -n 12 $WS/.share/$k.log 2>/dev/null | cut -c1-200',
    'done',
  ].join('\n')).catch(() => '');
  const result: Record<ShareKind, ShareBuild> = {
    dashboard: {
      state: 'none', at: '', branch: '', sha: '', log: '', running: false,
    },
    storybook: {
      state: 'none', at: '', branch: '', sha: '', log: '', running: false,
    },
  };

  for (const chunk of out.split('@@KIND ').slice(1)) {
    const [head, log = ''] = chunk.split('@@LOG');
    const lines = head.trim().split('\n');
    const kind = lines[0]?.trim() as ShareKind;
    const alive = !!live[kind];
    const [written = 'none', at = '', branch = '', sha = ''] = (lines[1] || 'none').trim().split(/\s+/);
    // "building" and nothing building it means the build died with whatever was running it -
    // the pod restarted, the node ran out of memory, somebody killed the session. Its log is
    // the last thing it said, which is where the reason is.
    const state = written === 'building' && !alive ? 'stopped' : written;

    if (kind in result) {
      result[kind] = {
        state: (['building', 'ok', 'failed', 'stopped'].includes(state) ? state : 'none') as ShareBuild['state'], at, branch, sha, log: log.trim(), running: alive,
      };
    }
  }

  return result;
}

/** Base64 goes into the pod this many characters at a time: an exec's command is its URL, and a URL has a length. */
const SAVE_CHUNK = 3072;
/** How many of those are in flight at once. */
const SAVE_PARALLEL = 6;

/** Put `encoded` into the pod as numbered pieces under `stage`, several at a time: `cat <stage>/part-*` is the whole. */
async function stagePieces(target: WorkspaceTarget, stage: string, encoded: string): Promise<void> {
  const pieces = encoded.match(new RegExp(`.{1,${ SAVE_CHUNK }}`, 'g')) || [];

  for (let i = 0; i < pieces.length; i += SAVE_PARALLEL) {
    await Promise.all(pieces.slice(i, i + SAVE_PARALLEL).map((piece, n) => asNode(target, `printf %s '${ piece }' > ${ stage }/part-${ String(i + n).padStart(6, '0') }`)));
  }
}

function stageDir(): string {
  return `/tmp/.dev-save-${ Date.now().toString(36) }${ Math.random().toString(36).slice(2, 8) }`;
}

/** What a person may put into a workspace from their own machine: at 3 KB a command, more would take minutes. */
const PUT_MAX = 5 * 1024 * 1024;

/**
 * Write bytes into a workspace's artifacts, so that something from the person's own machine
 * can be attached to a review the same way an agent's recording is. Under `artifacts/review`,
 * named safely, and owned by the workspace's user.
 */
export async function putArtifact(workspace: string, name: string, base64: string): Promise<string> {
  const safe = (name || 'attachment').replace(/[^A-Za-z0-9._-]/g, '-').slice(-80);
  const rel = `artifacts/review/${ Date.now().toString(36) }-${ safe }`;
  const bytes = atob(base64).length;

  if (bytes > PUT_MAX) {
    throw new Error(`${ name } is over ${ PUT_MAX / 1024 / 1024 } MB. Put it in the workspace's artifacts folder and pick it from the list.`);
  }
  const target = await workspaceTarget(workspace);
  const stage = stageDir();

  await asNode(target, `mkdir -p ${ stage } $WS/artifacts/review`);
  await stagePieces(target, stage, base64);
  const out = await asNode(target, [
    `cat ${ stage }/part-* 2>/dev/null | base64 -d > ${ stage }/whole`,
    `if [ "$(wc -c < ${ stage }/whole)" = ${ bytes } ]; then cat ${ stage }/whole > $WS/${ rel } && echo PUT-OK; else echo "it did not arrive whole"; fi`,
    `rm -rf ${ stage }`,
  ].join('\n'));

  if (!out.includes('PUT-OK')) {
    throw new Error(`${ name } could not be written into ${ workspace }: ${ out.trim().slice(-200) }`);
  }

  return rel;
}

/** The file is not what it was when it was opened: an agent wrote it in the meantime. */
export class ArtifactChanged extends Error {
  /** Read by the viewer, which is not this module's and does not import its classes. */
  code = 'changed';
}

/**
 * Write text over a file under a workspace's artifacts, as the workspace's own user.
 *
 * Through the workspace's pod, not the in-cluster API: that has the tree mounted read-only, and
 * is meant to. So it is an exec, and an exec carries its command in the URL - the text goes in
 * as numbered pieces, several at a time, and is put together, counted and only then written
 * over the file, so a piece that did not arrive leaves the file as it was.
 *
 * `was` is the SHA-256 of the bytes the editor opened. An agent is usually still working in
 * this tree, and a save that silently replaced what it wrote a minute ago would be a save that
 * loses work; when the file no longer hashes to that, this throws ArtifactChanged instead.
 */
export async function saveArtifact(workspace: string, relPath: string, text: string, was = ''): Promise<void> {
  const rel = String(relPath || '').replace(/^\/+/, '');

  if (!rel || rel.split('/').some((part) => !part || part === '.' || part === '..') || /['\0\n\r]/.test(rel) || !/^[0-9a-f]*$/.test(was)) {
    throw new Error(`${ relPath } is not a file under the workspace's artifacts.`);
  }
  const target = await workspaceTarget(workspace);
  const file = `"$WS"/artifacts/'${ rel }'`;
  const stage = stageDir();
  const bytes = new TextEncoder().encode(text).length;
  const ready = await asNode(target, [
    `f=${ file }`,
    '[ -f "$f" ] || { echo SAVE-MISSING; exit 0; }',
    // A link out of the tree is not a file in it, whatever its path says.
    'case "$(realpath -- "$f")" in "$(realpath -- "$WS/artifacts")"/*) ;; *) echo SAVE-MISSING; exit 0 ;; esac',
    was ? `[ "$(sha256sum < "$f" | cut -d' ' -f1)" = ${ was } ] || { echo SAVE-CHANGED; exit 0; }` : '',
    `mkdir -p ${ stage } && echo SAVE-READY`,
  ].join('\n'));

  if (ready.includes('SAVE-CHANGED')) {
    throw new ArtifactChanged(`${ rel } changed in the workspace after it was opened here.`);
  }
  if (!ready.includes('SAVE-READY')) {
    throw new Error(ready.includes('SAVE-MISSING') ? `${ rel } is not in the workspace any more.` : `${ workspace } did not answer: ${ ready.trim().slice(-200) || 'nothing came back' }`);
  }

  await stagePieces(target, stage, b64(text));
  const out = await asNode(target, [
    `f=${ file }`,
    `cat ${ stage }/part-* 2>/dev/null | base64 -d > ${ stage }/whole`,
    // Counted before it is written: a piece that never arrived must not become the file.
    `if [ "$(wc -c < ${ stage }/whole)" = ${ bytes } ]; then cat ${ stage }/whole > "$f" && echo SAVE-OK; else echo SAVE-SHORT; fi`,
    `rm -rf ${ stage }`,
  ].join('\n'));

  if (!out.includes('SAVE-OK')) {
    throw new Error(out.includes('SAVE-SHORT') ? `${ rel } did not reach the workspace whole, so it was left as it was. Save again.` : `${ rel } could not be written: ${ out.trim().slice(-200) || 'nothing came back' }`);
  }
}
