// Leased tooling: a workspace that holds the work, and tools that hold nothing.
//
// The workspace App this product started with puts everything in one pod - the checkout, the
// toolchain, a dev server that is always compiling, and a Chromium beside it - so a workspace
// costs what all of that costs for as long as it exists, whether or not anyone is using any of
// it. Most of a day, nobody is: a fix waiting on review, a review waiting on the author, a
// branch nobody has opened since Friday. That idle cost is what this is for.
//
// So it is split in two. `lte-workspace` is the *unit of work*: the checkout, the artifacts,
// the recordings, the notes, and the command-line tools an agent uses on them - git, gh, jq,
// ImageMagick, ffmpeg, kubectl. It runs nothing, so at rest it is a sleeping container and some
// disk. Everything that costs something while it is up is a tool with a pod of its own, started
// when it is wanted and released when it is not: the dev server, a storybook, a Rancher to test
// against. The one exception is the browser, which is shared (see ensureGithubBrowser in api.ts)
// and handed out as a CDP browser context rather than a pod.
//
// A tool is an Apps Plus App like everything else here, but its objects are rendered by dev-api
// rather than by Fleet. That is deliberate: agents start tools, agents work while nobody has a
// dashboard open, and an AppInstance with no browser to render it is a record with nothing
// behind it. dev-api can render (the templates are string substitution) and can also sweep, so
// starting, leasing and reaping all happen in the one place that is always running.

import {
  LABEL_WORKSPACE, LABEL_APP, LABEL_CLUSTER, LABEL_TOOL, LABEL_TOOL_OF,
  APP_KIND_LABEL, APP_KIND_WORKSPACE, LTE_APP, TOOL_APPS,
  WORKSPACE_PORT_ANNOTATION, WORKSPACE_SCHEME_ANNOTATION, DEV_API_IN_CLUSTER,
} from './config/constants';
import { WORKSPACE_VUE_CONFIG, WORKSPACE_VITE_CONFIG, WORKSPACE_DEV_SERVER } from './workspace-config';
import { WORKSPACE_IMAGE_RELEASED } from './workspace-image.mjs';
import { WORKSPACE_REAPER } from './workspace-reaper.mjs';
// Before './api' on purpose: tests/livedev-phase0b.test.mjs runs this file's body from the line after that
// import, with the names it uses given, so an import below it would be a statement it cannot run.
import {
  LIVE_TOOL_KIND, LIVE_SERVE_PORT, LIVE_SERVICE_PORT, LIVE_CONFIG_MAP, LIVE_CONFIG_PATH, liveConfigFiles,
} from './live-tool.mjs';
import { GITHUB_BROWSER_CDP } from './api';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The labels every object of a workspace carries, for the sweeps that find them again. */
const WORKSPACE_LABELS = [
  `    ${ LABEL_WORKSPACE }: \${install}`,
  `    ${ LABEL_APP }: \${app}`,
  `    ${ LABEL_CLUSTER }: \${hostCluster}`,
].join('\n');

function yamlBlock(text: string, indent: number): string {
  const pad = ' '.repeat(indent);

  return text.split('\n').map((line) => (line ? pad + line : line)).join('\n');
}

// ── The workspace: a tree, a toolbelt, and nothing running ──────────────────────────────────

/**
 * What an agent reaches for that is not already in the image, and is not worth a pod.
 *
 * The rule for this list is the one the split is built on: a *command* belongs in the
 * workspace, because it runs for a second and then stops costing anything; a *server* does
 * not, because it runs until something stops it. ImageMagick to crop a screenshot before it
 * goes on a pull request, ffmpeg to cut a recording, gh to read and write GitHub, jq to read an
 * API, ripgrep to search the checkout. None of them are running when nobody is running them.
 */
const TOOLBELT = 'ffmpeg jq lsof iproute2 imagemagick ripgrep unzip zip less file';

/**
 * The workspace's boot, as root and then as node.
 *
 * The same shape as the original App's (apps.ts, WORKSPACE_SCRIPT) - the IPv4 pin for apt, the
 * shared yarn/Cypress/node_modules caches, the git init-and-fetch rather than a clone - and it
 * ends differently: there is no `exec serve.sh` at the bottom, because a dev server here is a
 * tool with a pod of its own. The container's process is the reaper (workspace-reaper.mjs), and
 * everything that happens in this pod happens because a conversation forwarded a command into it.
 */
const LTE_SCRIPT = [
  'set -e',
  // The node has no working IPv6 route to the Debian mirror; without this an apt resolves an
  // IPv6 address and hangs on it for minutes while holding the lock. Same fix, same reason as
  // the original App - see apps.ts.
  "mkdir -p /etc/apt/apt.conf.d && printf 'Acquire::ForceIPv4 \"true\";\\nAcquire::Retries \"3\";\\n' > /etc/apt/apt.conf.d/99dev-ipv4",
  'WS=/workspaces/${install}',
  'mkdir -p $WS/.home $WS/artifacts',
  '( chown node:node $WS $WS/.home $WS/artifacts 2>/dev/null || true )',
  '( [ -f $WS/.owned ] || (chown -R node:node $WS 2>/dev/null; touch $WS/.owned) )',
  // The caches every workspace shares are made here, as root, and given to node. /workspaces is the node's hostPath,
  // which the kubelet creates owned by root, so on a fresh node the half below (uid 1000) cannot make them and yarn
  // fails on its cache with EACCES; a cluster that once ran an All-in-one workspace only had them from apps.ts.
  'SHARED=/workspaces/.shared',
  'mkdir -p $SHARED/yarn $SHARED/npm $SHARED/template $SHARED/cypress $SHARED/playwright',
  'chown node:node $SHARED $SHARED/yarn $SHARED/npm $SHARED/template $SHARED/cypress $SHARED/playwright',
  // tmux and kubectl, which is what a conversation's tunnel needs at the far end. No claude:
  // the conversations run in the agent pod and reach this one through dev-shell.
  '( [ -f /seed/terminal-tools.sh ] && (TOOLS_NO_CLAUDE=1 HOME_DIR=$WS/.home /bin/sh /seed/terminal-tools.sh >$WS/.terminal-tools.log 2>&1 &) || true )',
  // The toolbelt, in the background so the tree is usable while it installs, and with a marker
  // so `tools` can say whether it is there yet. gh comes from GitHub's own apt repository
  // because Debian's is years behind and the skills use subcommands it does not have.
  `( [ -f $WS/.toolbelt-done ] || (( apt-get -o DPkg::Lock::Timeout=300 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -qq ${ TOOLBELT } && ( command -v gh >/dev/null 2>&1 || ( curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg && chmod a+r /usr/share/keyrings/githubcli-archive-keyring.gpg && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list && apt-get -o DPkg::Lock::Timeout=300 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -qq gh ) ) && touch $WS/.toolbelt-done ) >$WS/.toolbelt.log 2>&1 &) || true )`,
  `exec setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh -c '${ [
    'set -e',
    'WS=/workspaces/${install}',
    'SHARED=/workspaces/.shared',
    'export HOME=$WS/.home',
    '( mkdir -p $SHARED/yarn $SHARED/npm $SHARED/template 2>/dev/null || true )',
    'export YARN_CACHE_FOLDER=$SHARED/yarn npm_config_cache=$SHARED/npm PLAYWRIGHT_BROWSERS_PATH=$SHARED/playwright',
    // init + fetch rather than clone: the agent seed writes `.claude` into this tree and may
    // get there first, and clone refuses a directory that is not empty.
    // The node's own copy of the history, when there is one: /workspaces/.store/git/dashboard.git
    // is a full mirror kept by the agent pod (seed/agent/git-store.sh). Attaching to it before
    // the fetch is what makes a checkout cost nothing - the objects are already on this disk, so
    // the fetch copies refs rather than 130 MiB of packs, and it is local, so a new workspace no
    // longer waits on GitHub for its code. Measured on the seven workspaces migrated onto it:
    // 877 MiB of .git became 15 MiB.
    'STORE=/workspaces/.store/git/dashboard.git',
    /*
     * The store holds ONE repository - rancher/dashboard - and the fast path below fetches from
     * it and checks out ITS default branch, whatever `repo` says. For a dashboard workspace that
     * is the whole point: the objects are already on the disk. For any other repository it is
     * silently the wrong code - a harvester workspace with `origin` pointed at
     * harvester-ui-extension and dashboard's master checked out into it, which is a workspace
     * that cannot review the pull request it was made for and does not say so.
     *
     * So the store is used only when this workspace IS a dashboard one. Matched on the
     * repository's name rather than the whole path, because the dashboard is cloned from a fork
     * as often as from upstream (`<login>/dashboard`) and both are the same history.
     */
    'case "${repo}" in */dashboard) SAME_REPO=yes ;; *) SAME_REPO=no ;; esac',
    '( [ -d $WS/dashboard/.git ] || [ ! -d $STORE ] || [ "$SAME_REPO" = no ] || ( mkdir -p $WS/dashboard/.git && cd $WS/dashboard && git init -q && mkdir -p .git/objects/info && echo $STORE/objects > .git/objects/info/alternates && { git remote add origin https://github.com/${repo} 2>/dev/null || true; } && D=$(git --git-dir=$STORE symbolic-ref --short HEAD 2>/dev/null || echo master) && git fetch --no-tags -q $STORE "+refs/heads/*:refs/remotes/origin/*" && git checkout -f -B "$D" "refs/remotes/origin/$D" ) )',
    // And the way it has always worked, for the first workspace on a node that has no store yet,
    // or one whose store could not be read. Shallow, because without a store beside it the thing
    // that matters is how fast one branch arrives.
    '( [ -d $WS/dashboard/.git ] || ( mkdir -p $WS/dashboard && cd $WS/dashboard && git init -q && { git remote add origin https://github.com/${repo} 2>/dev/null || true; } && D=$(git ls-remote --symref origin HEAD | sed -n "s@^ref: refs/heads/\\(.*\\)[[:space:]]HEAD@\\1@p") && git fetch --depth 1 origin "$D" && git checkout -f -B "$D" FETCH_HEAD ) )',
    'cd $WS/dashboard',
    // node_modules hard-linked out of a template of the same lockfile, which is what keeps a
    // second workspace's dependencies at the cost of its directory entries. Same as apps.ts.
    'H=$(sha1sum yarn.lock 2>/dev/null | cut -c1-12)',
    '( [ -n "$H" ] && [ ! -d node_modules ] && [ -d $SHARED/template/$H/node_modules ] && cp -al $SHARED/template/$H/node_modules node_modules && touch .install-done || true )',
    // A failed install stops the boot here: the container exits, Kubernetes starts it again (and tries the install
    // again, with its back-off), and nothing below says the tree is ready. Each line that may fail on purpose keeps its
    // `|| true` inside its own parentheses, because in this one `&&` list a bare one would also forgive every failure
    // before it, which is how a failed install used to end in "[workspace] ready".
    '( [ -f .install-done ] || { yarn install --mutex file:$SHARED/yarn/.mutex --network-timeout 600000 && touch .install-done; } || { echo "[workspace] yarn install failed (see above): the tree is not ready; the pod starts again to retry" >&2; exit 1; } )',
    '( [ -n "$H" ] && [ -d node_modules ] && [ ! -d $SHARED/template/$H ] && (mkdir -p $SHARED/template/$H && cp -al node_modules $SHARED/template/$H/node_modules || rm -rf $SHARED/template/$H) || true )',
    // And then nothing but reaping what those commands leave behind. The pod is here to hold the
    // tree and to be exec-ed into; a tool that serves something is a tool, with a pod and a lease
    // of its own.
    'echo "[workspace] ready: the tree is at $WS, tools are started with \\`tools start <kind>\\`"',
    WORKSPACE_REAPER,
  ].join(' && ') }'`,
].join(' && ');

// ── The workspace as uid 1000, on its own tree (multi-user P1.9b and P1.12b) ────────────────
//
// Rendered once this release names a workspace image (WORKSPACE_IMAGE_RELEASED); until then the two above are. The
// image has the toolbelt, tmux and kubectl in it, so nothing is left for root to do at boot but give the tree to uid
// 1000, and that is an init container's: it runs before the workspace and nothing can exec into it. The workspace
// container is uid 1000 with no capabilities, so a shell in it is not root (S20). Each pod mounts its own tree, the
// caches at the paths they always had, and the git store's objects read-only, so it sees no other tree (S5) and no
// ref of another workspace (S8). The node_modules templates are not mounted: dev-api links from them (P1.9a).

/** The node's trees root, which every pod used to mount whole. */
export const TREES_ROOT = '/var/lib/rancher/dev-workspaces';

/** The package caches a tree's pods write, each mounted where the env and the scripts already look for it. */
const TREE_CACHES = ['yarn', 'npm', 'cypress', 'playwright'];

/** The node's git store (seed/agent/git-store.sh), at the path a tree's alternates name. */
const TREE_STORE = '/workspaces/.store/git/dashboard.git';

/** Pod Security `baseline` labels applied to every projected workspace and non-privileged tool namespace (P5.2, S15). */
export const BASELINE_POD_SECURITY_LABELS: Record<string, string> = {
  'pod-security.kubernetes.io/enforce':         'baseline',
  'pod-security.kubernetes.io/enforce-version': 'latest',
};

/** Rancher project annotation on projected workspace and non-privileged tool namespaces (P5.2, F17.1). */
export const PROJECT_ID_ANNOTATION = 'field.cattle.io/projectId';

/** Tool kinds that stay outside any Rancher project and `baseline` Pod Security (S16: privileged Rancher, live build). */
export const EXEMPT_PROJECT_TOOLS = new Set(['rancher', 'extension-live']);

/** Deterministic PVC names for a workspace's static PV/PVC mounts (P5.2, S15; must match dev-api/tree-volumes.mjs). */
export function treePvcNames(tree: string): {
  tree: string;
  caches: Record<string, string>;
  storeObjects: string;
  store: string;
} {
  return {
    tree:         `ws-tree-${ tree }`,
    caches:       Object.fromEntries(TREE_CACHES.map((c) => [c, `ws-cache-${ c }`])),
    storeObjects: `ws-store-objects-${ tree }`,
    store:        `ws-store-ro-${ tree }`,
  };
}

/**
 * The volumes a pod working on one tree has, and where its containers mount them. `tree` is the substitution that
 * names it (`${install}` in the workspace, `${workspace}` in a tool). The store's objects are read-only and are what
 * a tree's `.git/objects/info/alternates` names; `objects: false` leaves them out, for a pod that runs no git.
 *
 * Emits `persistentVolumeClaim` volumes by default (P5.2 / P5.12 R2, S15) matching the static PVCs created by
 * `dev-api/tree-volumes.mjs` (`treeVolumesObjects`) so workspace pods pass `baseline` Pod Security with zero
 * `hostPath` volumes while binding the exact same on-node paths through static PVs. Tool Apps (`TOOL_TREE`,
 * `FIREFOX_TREE`) and the legacy all-in-one App pass `pvc: false` explicitly so their pinned templates stay unchanged.
 */
export function treeVolumes(tree: string, {
  caches = true, objects = true, pvc = true, cacheClaim = '', storeClaim = '',
} = {}): { volumes: Json[]; mounts: Json[] } {
  if (pvc) {
    const claims = treePvcNames(tree);
    const volumes: Json[] = [{ name: 'tree', persistentVolumeClaim: { claimName: claims.tree } }];
    const mounts: Json[] = [{ name: 'tree', mountPath: `/workspaces/${ tree }` }];

    if (caches) {
      if (cacheClaim) {
        volumes.push({ name: 'cache', persistentVolumeClaim: { claimName: cacheClaim } });
        for (const c of TREE_CACHES) {
          mounts.push({ name: 'cache', mountPath: `/workspaces/.shared/${ c }`, subPath: c });
        }
      } else {
        for (const c of TREE_CACHES) {
          volumes.push({ name: `cache-${ c }`, persistentVolumeClaim: { claimName: claims.caches[c] } });
          mounts.push({ name: `cache-${ c }`, mountPath: `/workspaces/.shared/${ c }` });
        }
      }
    }
    if (objects) {
      if (storeClaim) {
        volumes.push({ name: 'store-objects', persistentVolumeClaim: { claimName: storeClaim, readOnly: true } });
        mounts.push({
          name: 'store-objects', mountPath: `${ TREE_STORE }/objects`, subPath: 'objects', readOnly: true,
        });
      } else {
        volumes.push({ name: 'store-objects', persistentVolumeClaim: { claimName: claims.storeObjects, readOnly: true } });
        mounts.push({
          name: 'store-objects', mountPath: `${ TREE_STORE }/objects`, readOnly: true,
        });
      }
    }

    return { volumes, mounts };
  }

  const host = (name: string, path: string) => ({ name, hostPath: { path: `${ TREES_ROOT }/${ path }`, type: 'DirectoryOrCreate' } });
  const volumes = [host('tree', tree)];
  const mounts: Json[] = [{ name: 'tree', mountPath: `/workspaces/${ tree }` }];

  if (caches) {
    for (const c of TREE_CACHES) {
      volumes.push(host(`cache-${ c }`, `.shared/${ c }`));
      mounts.push({ name: `cache-${ c }`, mountPath: `/workspaces/.shared/${ c }` });
    }
  }
  if (objects) {
    volumes.push(host('store-objects', `${ TREE_STORE.slice('/workspaces/'.length) }/objects`));
    mounts.push({ name: 'store-objects', mountPath: `${ TREE_STORE }/objects`, readOnly: true });
  }

  return { volumes, mounts };
}

/**
 * The init container's script, as root with CHOWN, DAC_OVERRIDE, SETUID and SETGID only. It gives the tree and the
 * cache roots to uid 1000, once chowns what root execs wrote into an old tree, and makes the first checkout of a
 * dashboard workspace out of the node's store as uid 1000. The store is mounted whole and read-only here and nowhere
 * else, because it lists every workspace's refs (git-store.sh keeps them under refs/workspaces/), and only this
 * container, which runs this script and nothing an exec can reach, may see them. The fetch copies the store's
 * branches only.
 */
export function treeOwnerScript(dirs: string[] = []): string {
  const own = ['.home', 'artifacts', ...dirs].map((d) => `$WS/${ d }`).join(' ');

  return [
    'set -e',
    'WS=/workspaces/${install}',
    // The kubelet makes a new tree as root. `dirs` are what another container of the pod mounts a subPath of, which the
    // kubelet would otherwise make as root.
    `mkdir -p ${ own }`,
    `chown 1000:1000 $WS ${ own }`,
    // Once per tree: everything an exec wrote as root while the pods were root (P1.12b). A tool can be writing to the
    // tree meanwhile, so a file that went away is no reason to stop the pod: the marker waits for a clean pass.
    '{ [ -f $WS/.owned-1000 ] || { find $WS -xdev ! -uid 1000 -exec chown -h 1000:1000 {} + && touch $WS/.owned-1000 && chown 1000:1000 $WS/.owned-1000; } || echo "[tree-owner] not every file could be given to uid 1000; tried again at the next start"; }',
    // S20 (two people): keep the tree group-writable (gid 1000) with setgid on directories so owner (uid 1000) and
    // collaborator exec pods (uid 10000+, gid 1000, umask 002) share the workspace PVC cleanly.
    `setpriv --reuid=1000 --regid=1000 --clear-groups chmod g+rwXs $WS ${ own }`,
    '{ [ -f $WS/.group-1000 ] || { setpriv --reuid=1000 --regid=1000 --clear-groups /bin/sh -c \'chmod -R g+rwX "$1" && find "$1" -xdev -type d -exec chmod g+s {} +\' -- $WS && touch $WS/.group-1000 && chown 1000:1000 $WS/.group-1000; } || echo "[tree-owner] not every file could be made group-writable; tried again at the next start"; }',
    // One level, as dev-api makes them: what is in them is already uid 1000's, and on a node with no dev-api (another
    // cluster's) the kubelet made them as root.
    `chown 1000:1000 ${ TREE_CACHES.map((c) => `/workspaces/.shared/${ c }`).join(' ') }`,
    // The toolbelt is the image's; `tools` reads this marker to say so.
    '{ [ -f $WS/.toolbelt-done ] || { touch $WS/.toolbelt-done && chown 1000:1000 $WS/.toolbelt-done; }; }',
    `STORE=${ TREE_STORE }`,
    // git refuses a repository another user owns; this one file says every repository here is fine to read.
    "printf '[safe]\\n\\tdirectory = *\\n' > /tmp/gitconfig",
    'export GIT_CONFIG_GLOBAL=/tmp/gitconfig',
    // The same rule the root boot has: the store is rancher/dashboard, so only a dashboard workspace checks out of it.
    'case "${repo}" in */dashboard) SAME_REPO=yes ;; *) SAME_REPO=no ;; esac',
    `{ [ -d $WS/dashboard/.git ] || [ "$SAME_REPO" = no ] || ! git --git-dir=$STORE rev-parse -q --verify HEAD >/dev/null 2>&1 || setpriv --reuid=1000 --regid=1000 --clear-groups env HOME=$WS/.home WS=$WS STORE=$STORE /bin/sh -c '${ [
      'umask 002',
      'mkdir -p $WS/dashboard/.git',
      'cd $WS/dashboard',
      'git init -q',
      'mkdir -p .git/objects/info',
      'echo $STORE/objects > .git/objects/info/alternates',
      '{ git remote add origin https://github.com/${repo} 2>/dev/null || true; }',
      'D=$(git --git-dir=$STORE symbolic-ref --short HEAD 2>/dev/null || echo master)',
      'git fetch --no-tags -q $STORE "+refs/heads/*:refs/remotes/origin/*"',
      'git checkout -f -B "$D" "refs/remotes/origin/$D"',
    ].join(' && ') }' || echo "[tree-owner] the checkout from the node\'s store did not finish; the workspace fetches it from GitHub"; }`,
    'echo "[tree-owner] $WS is uid 1000\'s"',
  ].join(' && ');
}

const TREE_OWNER_SCRIPT = treeOwnerScript();

/**
 * The checkout when tree-owner could not make one out of the store: from GitHub, shallow, as the root boot's fallback
 * did. A uid 1000 pod holds no credential, so a private repository cannot be fetched here: it says so and tries again,
 * rather than ending the boot, until setup brings the checkout (P1.6b).
 */
export const TREE_GITHUB_CHECKOUT = 'until git -C $WS/dashboard rev-parse -q --verify HEAD >/dev/null 2>&1; do ( mkdir -p $WS/dashboard && cd $WS/dashboard && git init -q && { git remote add origin https://github.com/${repo} 2>/dev/null || true; } && D=$(git ls-remote --symref origin HEAD | sed -n "s@^ref: refs/heads/\\(.*\\)[[:space:]]HEAD@\\1@p") && [ -n "$D" ] && git fetch --depth 1 origin "$D" && git checkout -f -B "$D" FETCH_HEAD ) || { echo "[workspace] no checkout of ${repo} yet: nothing this pod can fetch without a credential, so it waits for setup and tries again in a minute" >&2; sleep 60; }; done';

/**
 * node_modules for the checkout in the current directory, as uid 1000 with $SHARED set: linked out of the owner's
 * template of the same lockfile by dev-api, which mounts both (P1.9a), since this pod sees no template and a link
 * cannot cross two mounts anyway; installed when dev-api answers anything but a link or a copy; and the owner's
 * template made from that install when they have none of this lockfile yet. A failed install ends the boot, and the
 * pod starts again to retry, as it always has.
 */
export const TREE_MODULES = [
  'H=$(sha1sum yarn.lock 2>/dev/null | cut -c1-12)',
  `( [ -z "$H" ] || [ -d node_modules ] || case "$(curl -fsS -m 900 -X POST "${ DEV_API_IN_CLUSTER }/workspaces/\${install}/node-modules?hash=$H" 2>/dev/null)" in *'"linked"'*|*'"copied"'*) touch .install-done ;; esac )`,
  '( [ -f .install-done ] || { yarn install --mutex file:$SHARED/yarn/.mutex --network-timeout 600000 && touch .install-done; } || { echo "[workspace] yarn install failed (see above): the tree is not ready; the pod starts again to retry" >&2; exit 1; } )',
  `( [ -z "$H" ] || [ ! -d node_modules ] || curl -fsS -m 900 -X POST "${ DEV_API_IN_CLUSTER }/workspaces/\${install}/node-modules/template?hash=$H" >/dev/null 2>&1 || true )`,
];

/**
 * The workspace's boot as uid 1000: the uid 1000 half of LTE_SCRIPT, started with no setpriv (P1.12b). The root half
 * is gone: apt's IPv4 pin and the toolbelt are the image's, `.shared` is dev-api's (P1.9a), the chowns are
 * tree-owner's, and terminal-tools.sh finds tmux and kubectl already there.
 */
const LTE_SCRIPT_NONROOT = [
  'set -e',
  'umask 002',
  'WS=/workspaces/${install}',
  'SHARED=/workspaces/.shared',
  'export HOME=$WS/.home',
  'export YARN_CACHE_FOLDER=$SHARED/yarn npm_config_cache=$SHARED/npm PLAYWRIGHT_BROWSERS_PATH=$SHARED/playwright',
  // tree-owner made the checkout out of the node's store when it could; otherwise it comes from GitHub.
  TREE_GITHUB_CHECKOUT,
  'cd $WS/dashboard',
  ...TREE_MODULES,
  'echo "[workspace] ready: the tree is at $WS, tools are started with \\`tools start <kind>\\`"',
  WORKSPACE_REAPER,
].join(' && ');

/** A list of plain objects (strings, numbers, booleans and objects of them) as block YAML, `indent` spaces in. */
export function yamlItems(items: Json[], indent: number): string[] {
  const lines: string[] = [];
  const map = (object: Json, pad: string, lead: string) => {
    Object.entries(object).forEach(([key, value], i) => {
      const at = i === 0 ? lead : pad;

      if (value && typeof value === 'object') {
        lines.push(`${ at }${ key }:`);
        map(value, `${ pad }  `, `${ pad }  `);
      } else {
        lines.push(`${ at }${ key }: ${ value }`);
      }
    });
  };

  for (const item of items) {
    map(item, ' '.repeat(indent + 2), `${ ' '.repeat(indent) }- `);
  }

  return lines;
}

/** No capabilities, no escalation, and never root: what a container a person can exec into runs as (S20). */
export const NONROOT_SECURITY = [
  'securityContext:',
  '  runAsUser: 1000',
  '  runAsGroup: 1000',
  '  runAsNonRoot: true',
  '  allowPrivilegeEscalation: false',
  '  capabilities:',
  '    drop: [ALL]',
  '  seccompProfile:',
  '    type: RuntimeDefault',
];

/**
 * tree-owner, the uid 1000 workspace's init container (TREE_OWNER_SCRIPT), `indent` spaces in. Root with four
 * capabilities: CHOWN to give files to uid 1000, DAC_OVERRIDE to write into a tree uid 1000 already owns, SETUID and
 * SETGID to make the checkout as uid 1000.
 */
export function treeOwnerContainer(tree: { mounts: Json[] }, indent: number, script = TREE_OWNER_SCRIPT): string[] {
  return [
    '- name: tree-owner',
    '  image: ${image}',
    '  command:',
    '    - /bin/sh',
    '    - -c',
    `    - ${ JSON.stringify(script) }`,
    '  securityContext:',
    '    runAsUser: 0',
    '    runAsNonRoot: false',
    '    allowPrivilegeEscalation: false',
    '    capabilities:',
    '      drop: [ALL]',
    '      add: [CHOWN, DAC_OVERRIDE, SETUID, SETGID]',
    '    seccompProfile:',
    '      type: RuntimeDefault',
    '  resources:',
    '    requests:',
    '      cpu: 50m',
    '      memory: 64Mi',
    '    limits:',
    '      cpu: "1"',
    '      memory: 1Gi',
    '  volumeMounts:',
    // The tree and the caches; the whole store, read-only, rather than its objects alone.
    ...yamlItems([...tree.mounts.filter((m) => m.name !== 'store-objects'), { name: 'store', mountPath: TREE_STORE, readOnly: true }], 4),
  ].map((line) => ' '.repeat(indent) + line);
}

/** The store's volume, which only tree-owner mounts. */
export const TREE_STORE_VOLUME = { name: 'store', hostPath: { path: `${ TREES_ROOT }/${ TREE_STORE.slice('/workspaces/'.length) }`, type: 'DirectoryOrCreate' } };

/** The store's volume in PVC mode by default (P5.12 R2, S15); `pvc: false` only for legacy callers. */
export function treeStoreVolume(tree: string, { pvc = true, storeClaim = '' } = {}): Json {
  if (pvc) {
    return { name: 'store', persistentVolumeClaim: { claimName: storeClaim || treePvcNames(tree).store, readOnly: true } };
  }

  return TREE_STORE_VOLUME;
}

export function lteWorkspaceApp(released: string = WORKSPACE_IMAGE_RELEASED, {
  projectId = '', cacheClaim = '', storeClaim = '',
} = {}): Json {
  const nonroot = !!released;
  const tree = treeVolumes('${install}', { pvc: true, cacheClaim, storeClaim });
  const storeVolume = treeStoreVolume('${install}', { pvc: true, storeClaim });
  const baselineLabels = projectId
    ? Object.entries(BASELINE_POD_SECURITY_LABELS).map(([k, v]) => `    ${ k }: ${ v }`)
    : [];
  const projectAnnotations = projectId ? [`    ${ PROJECT_ID_ANNOTATION }: ${ projectId }`] : [];
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   { name: LTE_APP, labels: { [APP_KIND_LABEL]: APP_KIND_WORKSPACE } },
    spec:       {
      description: 'A unit of work and the commands that act on it: a checkout of its repository with its dependencies installed, its artifacts and recordings, and a toolbelt (git, gh, jq, ImageMagick, ffmpeg, kubectl). Nothing runs in it - a dev server, a storybook, a Rancher or a browser is started as a tool when it is needed and released when it is not.',
      values:      {
        repo:        'rancher/dashboard',
        // The workspace image once this release names one, which is what the uid 1000 template needs; node:24 until.
        image:       nonroot ? released : 'node:24',
        hostCluster: 'local',
        rancherUrl:  'https://$(NODE_IP)',
        ...(projectId ? { projectId } : {}),
      },
      valueLabels: {
        repo:        'GitHub repository to clone',
        image:       'Container image',
        hostCluster: 'Cluster the workspace runs on',
        rancherUrl:  'Rancher its tools point at by default',
      },
      templates: [
        {
          name:    'namespace.yaml',
          content: [
            'apiVersion: v1',
            'kind: Namespace',
            'metadata:',
            '  name: ${namespace}',
            '  labels:',
            WORKSPACE_LABELS,
            ...baselineLabels,
            '  annotations:',
            // No server here, so no port of its own. The annotations are still written, because
            // every list in this product reads them, and they name where a dev server *would*
            // be - which is the tool's Service, in the tool's namespace.
            `    ${ WORKSPACE_PORT_ANNOTATION }: "8005"`,
            `    ${ WORKSPACE_SCHEME_ANNOTATION }: https`,
            ...projectAnnotations,
            '',
          ].join('\n'),
        },
        {
          name:    'rbac.yaml',
          content: [
            'apiVersion: v1',
            'kind: ServiceAccount',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: dev-workspace',
            'automountServiceAccountToken: false',
            '',
          ].join('\n'),
        },
        {
          name:    'deployment.yaml',
          content: [
            'apiVersion: apps/v1',
            'kind: Deployment',
            'metadata:',
            '  namespace: ${namespace}',
            '  name: ${namespace}',
            '  labels:',
            '    app: ${namespace}',
            WORKSPACE_LABELS,
            'spec:',
            '  replicas: 1',
            '  selector:',
            '    matchLabels:',
            '      app: ${namespace}',
            '  strategy:',
            '    type: Recreate',
            '  template:',
            '    metadata:',
            '      labels:',
            '        app: ${namespace}',
            yamlBlock(WORKSPACE_LABELS, 4),
            '      annotations:',
            `        dev.rancher.io/config: ${ fingerprint(nonroot ? TREE_OWNER_SCRIPT + LTE_SCRIPT_NONROOT : LTE_SCRIPT) }`,
            '    spec:',
            '      serviceAccountName: dev-workspace',
            '      automountServiceAccountToken: false',
            '      securityContext:',
            '        fsGroup: 1000',
            '        fsGroupChangePolicy: OnRootMismatch',
            ...(nonroot ? ['      initContainers:', ...treeOwnerContainer(tree, 8)] : []),
            '      containers:',
            '        - name: workspace',
            '          image: ${image}',
            ...(nonroot ? NONROOT_SECURITY.map((line) => `          ${ line }`) : []),
            // Low request, high ceiling. Nothing runs here at rest, so the request is what an
            // idle container actually holds; the ceiling is for the two things that do get run
            // in it and are enormous - `yarn type-check`, which asks for 8 GB of heap in this
            // repository's own scripts, and a production build, which wants about as much.
            // That pair is what used to OOM-kill the old workspace, taking the dev server and
            // every agent command in the pod with it. Here there is no dev server to take.
            '          resources:',
            '            requests:',
            '              cpu: 100m',
            '              memory: 512Mi',
            '            limits:',
            '              cpu: "4"',
            '              memory: 12Gi',
            '          command:',
            '            - /bin/sh',
            '            - -c',
            `            - ${ JSON.stringify(nonroot ? LTE_SCRIPT_NONROOT : LTE_SCRIPT) }`,
            '          env:',
            // Where a package manager keeps what it downloads: one store on the node, for
            // every workspace on it.
            //
            // The init script already exported these before its own `yarn install`, and that is
            // why there IS a shared store - but an export in one shell reaches one shell. An
            // agent typing `yarn install` in a pane, which is most of the installs that happen
            // after the first, inherited nothing and filled `$HOME/.cache/yarn` instead: 6.0 GB
            // of per-workspace caches across seven workspaces, 3.0 GB of it in one created the
            // day before this was written, all of it a second copy of what is already in the
            // store. On the pod they reach every process in it.
            //
            // The store is on the same filesystem as the checkouts, so a cache hit is a local
            // copy rather than a download - which is the spin-up time, not the disk.
            '            - name: YARN_CACHE_FOLDER',
            '              value: /workspaces/.shared/yarn',
            '            - name: npm_config_cache',
            '              value: /workspaces/.shared/npm',
            '            - name: CYPRESS_CACHE_FOLDER',
            '              value: /workspaces/.shared/cypress',
            // Playwright keeps its browsers under the home by default, which the dedupe will
            // not touch (a `.cache` is written in place by too many other things to collapse),
            // so a workspace that runs one test holds its own Chromium, Firefox and WebKit.
            '            - name: PLAYWRIGHT_BROWSERS_PATH',
            '              value: /workspaces/.shared/playwright',
            '            - name: NODE_OPTIONS',
            '              value: --max_old_space_size=4096',
            '            - name: NODE_IP',
            '              valueFrom:',
            '                fieldRef:',
            '                  fieldPath: status.hostIP',
            '            - name: API',
            '              value: "${rancherUrl}"',
            '            - name: RANCHER_URL',
            '              value: "${rancherUrl}"',
            '            - name: PROJECT_NAME',
            '              value: ${install}',
            '            - name: HARNESS_PROJECT',
            '              value: ${install}',
            '            - name: HARNESS_API',
            `              value: ${ DEV_API_IN_CLUSTER }`,
            '            - name: CLAUDE_HARNESS_API',
            `              value: ${ DEV_API_IN_CLUSTER }`,
            // The browser an agent here drives is the shared one, and the tool it starts is a
            // context on it rather than a Chromium of its own. See tools.ts.
            '            - name: GITHUB_BROWSER_CDP',
            `              value: ${ GITHUB_BROWSER_CDP }`,
            '            - name: CLAUDE_BROWSER_CDP',
            `              value: ${ GITHUB_BROWSER_CDP }`,
            '          envFrom:',
            '            - secretRef:',
            '                name: dev-secrets',
            '                optional: true',
            '          volumeMounts:',
            // Its own tree, the caches and the store's objects (P1.9b), or the whole root as before.
            ...(nonroot ? yamlItems(tree.mounts, 12) : ['            - name: work', '              mountPath: /workspaces']),
            '            - name: terminal',
            '              mountPath: /seed',
            '              readOnly: true',
            '            - name: ext-api-token',
            '              mountPath: /var/run/secrets/external-services-api',
            '              readOnly: true',
            // Ready when the dependencies are in, which is the first moment a command run in
            // here does what it says. Readiness only, never a startup probe: a startup probe
            // that fails takes the pod with it, and a pod that is merely not-ready-yet is still
            // one an agent can be given work in. That lesson cost a day.
            '          readinessProbe:',
            '            exec:',
            '              command:',
            '                - /bin/sh',
            '                - -c',
            '                - test -f /workspaces/${install}/dashboard/.install-done',
            '            initialDelaySeconds: 20',
            '            periodSeconds: 15',
            '            timeoutSeconds: 5',
            '            failureThreshold: 720',
            '      volumes:',
            ...(nonroot ? yamlItems([...tree.volumes, storeVolume], 8) : [
              '        - name: work',
              '          hostPath:',
              '            path: /var/lib/rancher/dev-workspaces',
              '            type: DirectoryOrCreate',
            ]),
            '        - name: terminal',
            '          configMap:',
            '            name: dev-terminal',
            '            defaultMode: 365',
            '            optional: true',
            '        - name: ext-api-token',
            '          projected:',
            '            sources:',
            '              - serviceAccountToken:',
            '                  audience: external-services-api',
            '                  expirationSeconds: 3600',
            '                  path: token',
            '',
          ].join('\n'),
        },
      ],
    },
  };
}

// ── The tools ───────────────────────────────────────────────────────────────────────────────
//
// Each one is an App whose templates dev-api renders into `dev-<workspace>-<kind>`, with the
// same substitutions Apps Plus makes - `${namespace}`, `${install}`, `${app}` and the App's own
// values - plus `${workspace}`, whose tree the tool works on.
//
// Their templates are written as JSON rather than YAML, and that is not a style choice. dev-api
// is the thing that renders a tool (an agent starts one while nobody has a dashboard open, so
// Fleet's renderer, which lives in a browser, cannot be what does it), and Node ships no YAML
// parser. JSON is valid YAML, so these templates still read correctly to Apps Plus itself;
// they simply also read correctly to `JSON.parse`.

/** The labels a tool's objects carry: which tool it is, and whose it is. */
function toolLabels(kind: string): Record<string, string> {
  return { [LABEL_TOOL]: kind, [LABEL_TOOL_OF]: '${workspace}' };
}

/** One template, named as Apps Plus names them and parseable where it has to be. */
function template(name: string, object: Json): Json {
  return { name, content: `${ JSON.stringify(object, null, 2) }\n` };
}

/** A tool's namespace: labelled for the sweep, annotated with where it is served, and optionally placed in a project with `baseline` Pod Security (never for exempt tools like `rancher` or `extension-live`, S16). */
export function toolNamespaceTemplate(kind: string, port: number, scheme: string, { projectId = '' } = {}): Json {
  const projected = !!projectId && !EXEMPT_PROJECT_TOOLS.has(kind);

  return template('namespace.json', {
    apiVersion: 'v1',
    kind:       'Namespace',
    metadata:   {
      name:        '${namespace}',
      labels:      { ...toolLabels(kind), ...(projected ? BASELINE_POD_SECURITY_LABELS : {}) },
      annotations: {
        [WORKSPACE_PORT_ANNOTATION]:   String(port),
        [WORKSPACE_SCHEME_ANNOTATION]: scheme,
        ...(projected ? { [PROJECT_ID_ANNOTATION]: projectId } : {}),
      },
    },
  });
}

/**
 * A tool's Service: ClusterIP (multi-user P1.10, S12).
 *
 * A tool is reached two ways: through this Rancher's service proxy, which is what the dashboard and anyone signed in
 * here uses, and by the Service's cluster address, which is what the shared browser uses when an agent points it at a
 * dev server. It used to be a NodePort for the second, which put every tool on the node's address for anyone who could
 * reach the node. dev-api's NetworkPolicy now says who reaches a tool's cluster address, and dev-api makes a tool
 * ClusterIP whatever its template says (toolClusterIp), so a template still saying NodePort is only out of date.
 */
function toolService(kind: string, port: number): Json {
  return template('service.json', {
    apiVersion: 'v1',
    kind:       'Service',
    metadata:   { name: '${namespace}', namespace: '${namespace}', labels: toolLabels(kind) },
    spec:       {
      type: 'ClusterIP', selector: { app: '${namespace}' }, ports: [{ name: 'http', port, targetPort: 'http' }],
    },
  });
}

/**
 * The empty variable a container lists first in its env when it uses toolEnvValue. No renderer here substitutes
 * Kubernetes' `$(...)` reference to it, and the kubelet expands that reference to nothing.
 */
const TOOL_ENV_EMPTY = { name: 'DEV_EMPTY', value: '' };

/**
 * An env value that is one of the App's numeric values, such as a port. dev-api renders a string that is only
 * `${name}` as the value's own type (server.mjs, substitute), which a Service or container port needs and an env value
 * must not have: the apiserver answers 400 to a number there. That is why no firefox tool started on 0.3.891 or
 * before. So the placeholder follows `$(DEV_EMPTY)` (TOOL_ENV_EMPTY, which must come first in the same env list), the
 * string reaches the apiserver as a string, and the process sees the number's digits alone.
 */
function toolEnvValue(name: string, value: string): Json {
  return { name, value: `$(${ TOOL_ENV_EMPTY.name })\${${ value }}` };
}

/**
 * The pod template every tool's Deployment shares: one replica, replaced rather than rolled. `annotations` go
 * on the pod template, and only when given, so the tools that pass none render exactly as they always have.
 */
function toolDeployment(kind: string, spec: Json, annotations?: Record<string, string>): Json {
  return template('deployment.json', {
    apiVersion: 'apps/v1',
    kind:       'Deployment',
    metadata:   { name: '${namespace}', namespace: '${namespace}', labels: { app: '${namespace}', ...toolLabels(kind) } },
    spec:       {
      replicas: 1,
      selector: { matchLabels: { app: '${namespace}' } },
      strategy: { type: 'Recreate' },
      template: { metadata: { labels: { app: '${namespace}', ...toolLabels(kind) }, ...(annotations ? { annotations } : {}) }, spec },
    },
  });
}

/**
 * The e2e runner's image: Cypress's own, with Node 24 like the workspaces (node:24) and Chrome, Firefox and
 * Edge. Pinned, so a run is the same run next week; moved on deliberately.
 */
const E2E_IMAGE = 'cypress/browsers:node-24.22.1-chrome-156.0.8078.47-1-ff-158.0.1-edge-155.0.4283.62-1';

/**
 * How a tool sees the tree the agent is editing: that workspace's tree, the caches and the store's objects, at the
 * paths the whole root had them (P1.9b). It used to mount the whole root, so a tool of one workspace saw every other.
 * `${workspace}` is dev-api's to fill, after the request's values, so a request cannot point it elsewhere.
 */
const TOOL_TREE = treeVolumes('${workspace}', { pvc: false });

/**
 * The dev server, as a pod of its own.
 *
 * It mounts the node's workspaces root and serves the workspace's checkout, so it is the same
 * tree the agent is editing and a save still reaches the browser. The only thing that changed
 * is which pod the compiler is in - and therefore what is still running at four in the morning.
 * The config is passed by path, exactly as before (workspace-config.ts), so the checkout stays
 * the repository's.
 *
 * There is no supervisor loop here, and there does not need to be one. The old server shared a
 * container with everything else, so it could not be allowed to take the container down with
 * it; this pod *is* the server, so a crash is a restart and the kubelet does it.
 */
/*
 * What a tool is, beyond the objects it deploys: whether two pieces of work can share one, and
 * how to talk to it.
 *
 * On annotations rather than in the App's spec, deliberately. `ensureAppsPlusCrds` is
 * create-if-missing - "a CRD that is already there is left exactly as it is" - so a new field in
 * the schema would exist only on clusters that had none of these types yet, and be pruned on
 * every cluster that already does. Annotations are unconstrained, so they arrive on the
 * clusters this already runs on, which is all of them.
 *
 * `multitenant` is the fact a lease has to act on. A tool whose instance is per workspace can be
 * handed to any number of them; one that is not has to be shared, and something has to know
 * which before it hands out the second. Every tool here is per-workspace - its namespace is
 * `dev-<workspace>-<kind>` - so all three are multitenant, and saying so is what makes the next
 * tool that is not a special case rather than a surprise.
 *
 * `openapi` is how to interact with the thing once it is up, and it is a description rather than
 * a served document: these tools are a dev server, a storybook and a Rancher, and none of them
 * publishes a spec of its own. What a caller needs is the port, the scheme, and what answers.
 */
const TOOL_MULTITENANT = 'dev.rancher.io/multitenant';
const TOOL_OPENAPI = 'dev.rancher.io/openapi';

function toolMeta(name: string, multitenant: boolean, openapi: string): Json {
  return {
    name,
    annotations: {
      [TOOL_MULTITENANT]: multitenant ? 'true' : 'false',
      [TOOL_OPENAPI]:     openapi.trim(),
    },
  };
}

/** The minimal OpenAPI for a tool that serves a web application rather than an API. */
function serviceSpec(title: string, port: number, scheme: string, what: string): string {
  return [
    'openapi: 3.1.0',
    'info:',
    `  title: ${ title }`,
    '  version: "1"',
    `  description: ${ what }`,
    'servers:',
    `  - url: ${ scheme }://<node ip>:<node port>`,
    `    description: The tool's Service, published per workspace. Port inside the pod is ${ port }.`,
    'paths:',
    '  /:',
    '    get:',
    `      summary: ${ what }`,
    '      responses:',
    '        "200":',
    '          description: The application.',
  ].join('\n');
}

function devServerToolApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   toolMeta(TOOL_APPS['dev-server'], true, serviceSpec('Dashboard dev server', 8005, 'https', 'The rancher/dashboard dev server on the checkout of this workspace.')),
    spec:       {
      description: 'A rancher/dashboard dev server on a leased workspace\'s checkout, pointed at a Rancher. Its own pod, so it can be released the moment the work stops needing it.',
      values:      {
        workspace: '', image: 'node:24', port: 8005, rancherUrl: 'https://$(NODE_IP)',
      },
      valueLabels: {
        workspace: 'Workspace whose checkout it serves', image: 'Container image', port: 'Port it listens on', rancherUrl: 'Rancher it talks to',
      },
      templates: [
        toolNamespaceTemplate('dev-server', 8005, 'https'),
        template('config.json', {
          apiVersion: 'v1',
          kind:       'ConfigMap',
          metadata:   { name: 'dev-config', namespace: '${namespace}' },
          data:       {
            'vue.config.js':   WORKSPACE_VUE_CONFIG,
            'vite.config.mjs': WORKSPACE_VITE_CONFIG,
            'dev-server.sh':   WORKSPACE_DEV_SERVER,
            'package.json':    '{"name": "dev-workspace-config", "private": true}',
          },
        }),
        toolDeployment('dev-server', {
          containers: [{
            name:       'dev-server',
            image:      '${image}',
            // One dev server: 4 GB of heap and the cores it can get. The ceiling is what a single
            // compile takes and no more, because there is nothing else in this pod - which is
            // the whole difference between this and the container it came out of, where a
            // type-check beside the server was what kept OOM-killing both.
            resources:  { requests: { cpu: '250m', memory: '1Gi' }, limits: { cpu: '2', memory: '6Gi' } },
            workingDir: '/workspaces/${workspace}/dashboard',
            command:    ['/bin/sh', '-c', [
              'set -e',
              'export HOME=/workspaces/${workspace}/.home',
              'export YARN_CACHE_FOLDER=/workspaces/.shared/yarn npm_config_cache=/workspaces/.shared/npm PLAYWRIGHT_BROWSERS_PATH=/workspaces/.shared/playwright',
              // The workspace installs the dependencies; this waits rather than installing a
              // second copy. Exiting is the wait: the kubelet backs off and tries again, and
              // the tool comes up by itself once the tree is ready.
              //
              // Webpack or Vite is dev-server.sh's to say (workspace-config.ts, WORKSPACE_DEV_SERVER),
              // each time the container starts. It exits when a branch switch changes the answer,
              // and the kubelet starting the container again is the restart onto the other one.
              '/bin/bash /dev-config/dev-server.sh --installed || { echo "[dev-server] waiting for the workspace to finish installing its dependencies"; sleep 20; exit 1; }',
              'exec setpriv --reuid=1000 --regid=1000 --init-groups nice -n 10 /bin/bash /dev-config/dev-server.sh ${port}',
            ].join(' && ')],
            ports:      [{ name: 'http', containerPort: '${port}' }],
            env:        [
              { name: 'NODE_OPTIONS', value: '--max_old_space_size=4096' },
              { name: 'DEV_PROXY_PATH', value: '' },
              { name: 'NODE_IP', valueFrom: { fieldRef: { fieldPath: 'status.hostIP' } } },
              { name: 'API', value: '${rancherUrl}' },
              { name: 'RANCHER_URL', value: '${rancherUrl}' },
            ],
            volumeMounts:   [
              ...TOOL_TREE.mounts,
              { name: 'dev-config', mountPath: '/dev-config', readOnly: true },
            ],
            readinessProbe: {
              tcpSocket: { port: '${port}' }, initialDelaySeconds: 15, periodSeconds: 10, failureThreshold: 180,
            },
          }],
          volumes: [...TOOL_TREE.volumes, { name: 'dev-config', configMap: { name: 'dev-config' } }],
        }),
        toolService('dev-server', 8005),
      ],
    },
  };
}

/** Storybook on the same checkout, on 6006. The same arrangement as the dev server. */
/**
 * Firefox's WebDriver BiDi, made reachable from another pod.
 *
 * Two things stop a client elsewhere in the cluster talking to it, and both are deliberate
 * anti-DNS-rebinding behaviour in Firefox rather than anything to configure away. Both were
 * measured against the image this App runs, not read about:
 *
 *   - the remote agent listens on 127.0.0.1 only, whatever port it is given, so publishing the
 *     port on a Service reaches nothing;
 *   - it refuses every Host header but `localhost:<port>` and `127.0.0.1:<port>`, and
 *     `--remote-allow-hosts` had no effect in either spelling, for any of five Host values.
 *
 * So a plain TCP pipe does not work - the client's Host arrives unchanged and is refused - and
 * this rewrites that one header and otherwise gets out of the way. It does not read the
 * protocol, which is the point: BiDi can change without this needing to.
 */
const BIDI_PROXY = [
  "const http = require('node:http'); const net = require('node:net');",
  'const LISTEN = Number(process.env.BIDI_LISTEN || 9223);',
  'const TARGET = Number(process.env.BIDI_TARGET || 9222);',
  'const HOST = `127.0.0.1:${ TARGET }`;',
  // Every header except Host, which is replaced. Written for both an ordinary request and an
  // upgrade, because the handshake is the only part that matters and it is an upgrade.
  'const headers = (req) => Object.entries(req.headers).filter(([k]) => k.toLowerCase() !== "host").map(([k, v]) => `${ k }: ${ v }`);',
  'const head = (req) => [`${ req.method } ${ req.url } HTTP/1.1`].concat(headers(req)).concat([`Host: ${ HOST }`, "", ""]).join("\\r\\n");',
  'const server = http.createServer((req, res) => {',
  '  const up = net.connect(TARGET, "127.0.0.1", () => { up.write(head(req)); req.pipe(up); });',
  '  up.on("error", () => { try { res.writeHead(502).end("firefox is not answering yet"); } catch {} });',
  '  up.on("data", (chunk) => res.socket && res.socket.write(chunk));',
  '  up.on("end", () => res.socket && res.socket.end());',
  '});',
  'server.on("upgrade", (req, socket) => {',
  '  const up = net.connect(TARGET, "127.0.0.1", () => { up.write(head(req)); up.pipe(socket); socket.pipe(up); });',
  '  up.on("error", () => socket.destroy());',
  '  socket.on("error", () => up.destroy());',
  '});',
  'server.listen(LISTEN, "0.0.0.0", () => console.log(`bidi ${ LISTEN } -> 127.0.0.1:${ TARGET }`));',
].join('\n');

/**
 * What an agent is told about driving it.
 *
 * Longer than the other tools' specs because this is the one whose protocol nobody here has
 * used before: it is not CDP, there is no /json/version to discover a target from, and the
 * one-session rule has an etiquette attached. Everything below was measured against this image
 * rather than taken from documentation.
 */
function firefoxSpec(): string {
  return [
    'openapi: 3.1.0',
    'info:',
    '  title: Firefox (WebDriver BiDi)',
    '  version: "1"',
    '  description: |',
    '    A Firefox of this workspace\'s own. Two ports: the desktop on 3000, which a person',
    '    watches, and WebDriver BiDi on 9223, which you drive.',
    '',
    '    It is NOT the Chrome DevTools Protocol. Firefox has had no CDP since version 129, and',
    '    /json/version, /json/list and /json all answer 404 - anything that discovers a target',
    '    that way (including the shared browser helpers) will not work here. Connect straight to',
    '    the websocket instead; the endpoint IS the session:',
    '',
    '        ws://<tool address>/session',
    '',
    '    Messages are {id, method, params} and come back as {id, result} or {id, error, message}.',
    '    Open with session.new, passing acceptInsecureCerts for this cluster\'s certificates:',
    '',
    '        session.new  {"capabilities": {"alwaysMatch": {"acceptInsecureCerts": true}}}',
    '        browsingContext.getTree {}                      -> contexts[0].context',
    '        browsingContext.navigate {"context": ..., "url": ..., "wait": "complete"}',
    '        script.evaluate {"expression": ..., "target": {"context": ...}}',
    '        browsingContext.captureScreenshot {"context": ...}   -> base64 PNG',
    '',
    '    ONE SESSION AT A TIME. Firefox refuses a second session.new with "Maximum number of',
    '    active sessions", and a client that disconnects without ending its session holds the',
    '    browser until the pod restarts. Always finish with:',
    '',
    '        session.end {}',
    '',
    '    If you inherit a locked browser, release the tool and attach it again - that replaces',
    '    the pod, which is the reliable reset.',
    '',
    '    data: URLs are refused by this build; navigate to a real URL (the workspace dev server,',
    '    or a file served from the checkout).',
    'servers:',
    '  - url: ws://<node ip>:<node port>/session',
    '    description: WebDriver BiDi. The desktop is the same host on the port the tool lists.',
    'paths:',
    '  /session:',
    '    get:',
    '      summary: The WebDriver BiDi websocket. Upgrade to it; do not GET it.',
    '      responses:',
    '        "101":',
    '          description: The session socket.',
  ].join('\n');
}

/**
 * Firefox, for the bug that only happens outside Chromium.
 *
 * A pod per workspace rather than one shared browser, and that is Firefox's decision rather
 * than ours: WebDriver BiDi accepts exactly one session at a time, so the trick that lets one
 * Chromium serve every workspace - a context each - has no equivalent here. Leased like the
 * other pod-backed tools, which also means a stuck session is recovered by releasing it.
 *
 * Two ports, two audiences, which is the same shape the shared Chromium has: 3000 is the
 * desktop, for a person watching what the agent did, and 9223 is the protocol. The desktop is
 * what the namespace annotation points at, so the dashboard frames it like any other tool.
 */
/** Firefox's view of the disk: its workspace's tree and nothing else. */
const FIREFOX_TREE = treeVolumes('${workspace}', { caches: false, objects: false, pvc: false });

function firefoxToolApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   toolMeta(TOOL_APPS.firefox, true, firefoxSpec()),
    spec:       {
      description: 'Firefox on a leased workspace, with a desktop to watch and WebDriver BiDi to drive. For the bug that only reproduces outside Chromium.',
      values:      {
        workspace: '', image: 'lscr.io/linuxserver/firefox:latest', port: 3000, bidiPort: 9223, proxyImage: 'node:24-alpine',
      },
      valueLabels: {
        workspace: 'Workspace it is attached to', image: 'Firefox image', port: 'Port the desktop is served on', bidiPort: 'Port WebDriver BiDi is reached on', proxyImage: 'Image the BiDi proxy runs in',
      },
      templates: [
        toolNamespaceTemplate('firefox', 3000, 'http'),
        template('configmap.json', {
          apiVersion: 'v1',
          kind:       'ConfigMap',
          metadata:   { name: '${namespace}-proxy', namespace: '${namespace}', labels: toolLabels('firefox') },
          data:       { 'proxy.js': BIDI_PROXY },
        }),
        toolDeployment('firefox', {
          containers: [
            {
              name:      'firefox',
              image:     '${image}',
              resources: { requests: { cpu: '200m', memory: '1Gi' }, limits: { cpu: '2', memory: '4Gi' } },
              env:       [
                TOOL_ENV_EMPTY,
                { name: 'PUID', value: '1000' },
                { name: 'PGID', value: '1000' },
                toolEnvValue('CUSTOM_PORT', 'port'),
                { name: 'TITLE', value: 'Firefox' },
                // The flags reach the process intact - checked by reading its argv in the
                // running image. `--remote-debugging-port` serves WebDriver BiDi here; Firefox
                // has had no CDP since 129, and its /json endpoints answer 404.
                { name: 'FIREFOX_CLI', value: '--remote-debugging-port 9222' },
              ],
              ports:        [{ name: 'http', containerPort: '${port}' }],
              // The desktop stack wants more than the default 64MB of shared memory, the same
              // way the shared Chromium does.
              // The workspace's tree only, for a file to open or upload: Firefox runs no git and installs nothing.
              volumeMounts: [{ name: 'dshm', mountPath: '/dev/shm' }, ...FIREFOX_TREE.mounts],
              readinessProbe: {
                tcpSocket: { port: '${port}' }, initialDelaySeconds: 10, periodSeconds: 10, failureThreshold: 60,
              },
            },
            {
              // The sidecar shares the pod's network namespace, which is the whole reason this
              // works: 127.0.0.1 here is Firefox's loopback.
              name:         'bidi',
              image:        '${proxyImage}',
              command:      ['node', '/proxy/proxy.js'],
              env:          [TOOL_ENV_EMPTY, toolEnvValue('BIDI_LISTEN', 'bidiPort'), { name: 'BIDI_TARGET', value: '9222' }],
              ports:        [{ name: 'bidi', containerPort: '${bidiPort}' }],
              resources:    { requests: { cpu: '10m', memory: '32Mi' }, limits: { cpu: '200m', memory: '128Mi' } },
              volumeMounts: [{ name: 'proxy', mountPath: '/proxy', readOnly: true }],
            },
          ],
          volumes: [
            { name: 'dshm', emptyDir: { medium: 'Memory', sizeLimit: '1Gi' } },
            { name: 'proxy', configMap: { name: '${namespace}-proxy' } },
            ...FIREFOX_TREE.volumes,
          ],
        }),
        template('service.json', {
          apiVersion: 'v1',
          kind:       'Service',
          metadata:   { name: '${namespace}', namespace: '${namespace}', labels: toolLabels('firefox') },
          spec:       {
            // ClusterIP, as every tool is (toolService, P1.10).
            type:     'ClusterIP',
            selector: { app: '${namespace}' },
            ports:    [
              { name: 'http', port: '${port}', targetPort: 'http' },
              { name: 'bidi', port: '${bidiPort}', targetPort: 'bidi' },
            ],
          },
        }),
      ],
    },
  };
}

/** How to use the e2e runner, for the tool's openapi annotation: it serves nothing, so the spec is the commands. */
function e2eSpec(): string {
  return [
    'openapi: 3.1.0',
    'info:',
    '  title: E2E runner (Cypress)',
    '  version: "1"',
    '  description: |',
    '    Cypress\'s browsers (Chrome, Firefox, Edge) and every library they need, with Xvfb kept running',
    '    on :99, on this workspace\'s tree. It serves nothing: you run commands in it, as you run them',
    '    in the workspace pod with dev-shell, through e2e-shell:',
    '',
    '        e2e-shell \'yarn cy:run --spec cypress/e2e/tests/pages/explorer2/**\'',
    '',
    '    The command runs from your current directory in the tree, as the tree\'s owner, with the',
    '    workspace\'s .env, DISPLAY=:99 and the shared Cypress binary cache. Screenshots, videos and',
    '    reports land in the tree, so the workspace pod sees them at once.',
    '',
    '    Point TEST_BASE_URL at what the tests should drive: the workspace\'s dev server',
    '    (`tools url dev-server`) or its Rancher (`tools url rancher`), both reachable from here.',
    '',
    '    Background work outlives the command only if it is detached: `setsid nohup ... &`. Exited',
    '    processes are reaped; a leftover Cypress is killed by releasing the tool.',
    'servers: []',
    'paths: {}',
  ].join('\n');
}

/**
 * Somewhere to run the end-to-end tests: Cypress's browsers and libraries, and a display.
 *
 * The workspace pod has neither and is meant to run nothing, and an agent that unpacked Xvfb into
 * its scratchpad found the rest of the reason this is a pod of its own: a process started in the
 * background of a `kubectl exec` is killed when the exec ends, and the workspace's first process is
 * `sleep`, which never reaps, so every Cypress that exited stayed a zombie.
 *
 * So Xvfb is this container's own process, which the kubelet restarts if it dies, and the pod shares
 * one process namespace, which makes the pause container PID 1 - and pause reaps. The Cypress binary
 * is the one the workspace's .env points at (the shared cache), installed here first if it is not
 * there yet; the pod is ready once it verifies and the display is up. Everything runs as the tree's
 * owner, so what a run writes into the checkout is the agent's to edit.
 */
function e2eToolApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   toolMeta(TOOL_APPS.e2e, true, e2eSpec()),
    spec:       {
      description: 'Cypress\'s browsers and a display on a leased workspace\'s checkout, to run its end-to-end tests in. Serves nothing; commands are run in it with e2e-shell.',
      values:      { workspace: '', image: E2E_IMAGE },
      valueLabels: { workspace: 'Workspace whose checkout it runs', image: 'Cypress browsers image' },
      templates:   [
        // No port annotations: there is nothing to serve, so nothing for a list to link to.
        template('namespace.json', {
          apiVersion: 'v1',
          kind:       'Namespace',
          metadata:   { name: '${namespace}', labels: toolLabels('e2e') },
        }),
        toolDeployment('e2e', {
          shareProcessNamespace: true,
          containers:            [{
            name:      'e2e',
            image:     '${image}',
            resources: { requests: { cpu: '500m', memory: '1Gi' }, limits: { cpu: '4', memory: '8Gi' } },
            env:       [{ name: 'DISPLAY', value: ':99' }],
            command:   ['/bin/sh', '-c', `exec setpriv --reuid=1000 --regid=1000 --clear-groups /bin/bash -c '${ [
              'export HOME=/workspaces/${workspace}/.home WSD=/workspaces/${workspace}',
              'set -a; [ -f "$WSD/.env" ] && . "$WSD/.env"; set +a',
              'export CYPRESS_CACHE_FOLDER="${CYPRESS_CACHE_FOLDER:-/workspaces/.shared/cypress}"',
              'cd "$WSD/dashboard" || { echo "[e2e] no checkout at $WSD/dashboard"; sleep 30; exit 1; }',
              '[ -x node_modules/.bin/cypress ] || { echo "[e2e] waiting for the workspace to install its dependencies"; sleep 20; exit 1; }',
              'node_modules/.bin/cypress verify >/dev/null 2>&1 || node_modules/.bin/cypress install || { echo "[e2e] the Cypress binary would not install"; sleep 30; exit 1; }',
              'touch /tmp/e2e-cypress-ok',
              'rm -f /tmp/.X99-lock',
              'echo "[e2e] ready: Cypress $(node -p \"require(\\\"cypress/package.json\\\").version\") and Xvfb on :99; run commands with e2e-shell"',
              'exec Xvfb :99 -screen 0 1920x1080x24 -nolisten tcp',
            ].join('; ') }'`],
            volumeMounts:   [{ name: 'dshm', mountPath: '/dev/shm' }, ...TOOL_TREE.mounts],
            readinessProbe: {
              exec: { command: ['/bin/sh', '-c', 'test -f /tmp/e2e-cypress-ok && test -S /tmp/.X11-unix/X99'] }, initialDelaySeconds: 5, periodSeconds: 5, failureThreshold: 360,
            },
          }],
          volumes: [
            // Chrome under Cypress wants more shared memory than the default 64MB, as the shared Chromium does.
            { name: 'dshm', emptyDir: { medium: 'Memory', sizeLimit: '2Gi' } },
            ...TOOL_TREE.volumes,
          ],
        }),
      ],
    },
  };
}

function storybookToolApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   toolMeta(TOOL_APPS.storybook, true, serviceSpec('Dashboard Storybook', 6006, 'http', 'The dashboard Storybook on the checkout of this workspace.')),
    spec:       {
      description: 'The dashboard\'s Storybook on a leased workspace\'s checkout. Its own pod, released when the work stops needing it.',
      values:      { workspace: '', image: 'node:24', port: 6006 },
      valueLabels: { workspace: 'Workspace whose checkout it serves', image: 'Container image', port: 'Port it listens on' },
      templates:   [
        toolNamespaceTemplate('storybook', 6006, 'http'),
        toolDeployment('storybook', {
          containers: [{
            name:       'storybook',
            image:      '${image}',
            resources:  { requests: { cpu: '250m', memory: '1Gi' }, limits: { cpu: '2', memory: '6Gi' } },
            // Storybook is a package of its own inside the checkout, with a lockfile of its own:
            // `yarn storybook` at the top only cds into it, and its binary is not there until
            // that package has been installed. So this installs it once - and unlike the dev
            // server, which only reads before it drops privileges, the whole command runs as the
            // tree's owner, because an install as root leaves root-owned node_modules in a
            // workspace the agent then cannot write to.
            command:    ['/bin/sh', '-c', `exec setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh -c '${ [
              'set -e',
              'export HOME=/workspaces/${workspace}/.home',
              'export YARN_CACHE_FOLDER=/workspaces/.shared/yarn npm_config_cache=/workspaces/.shared/npm PLAYWRIGHT_BROWSERS_PATH=/workspaces/.shared/playwright',
              'cd /workspaces/${workspace}/dashboard/storybook || { echo "[storybook] this checkout has no storybook directory"; sleep 30; exit 1; }',
              '[ -d ../node_modules ] || { echo "[storybook] waiting for the workspace to finish installing its dependencies"; sleep 20; exit 1; }',
              '[ -d node_modules ] || yarn install --frozen-lockfile --network-timeout 600000',
              'exec nice -n 10 yarn storybook --port ${port} --no-open --ci --host 0.0.0.0',
            ].join(' && ') }'`],
            ports:      [{ name: 'http', containerPort: '${port}' }],
            env:        [{ name: 'NODE_OPTIONS', value: '--max_old_space_size=4096' }],
            volumeMounts:   TOOL_TREE.mounts,
            readinessProbe: {
              tcpSocket: { port: '${port}' }, initialDelaySeconds: 15, periodSeconds: 10, failureThreshold: 180,
            },
          }],
          volumes: TOOL_TREE.volumes,
        }),
        toolService('storybook', 6006),
      ],
    },
  };
}

/**
 * A Rancher to test against, in a pod, with its own embedded k3s.
 *
 * Four things make this work at all, and each of them fails with an error about something else
 * (found the hard way in rancher-project-k8s; the reasons belong beside the manifest):
 *
 *   1. `automountServiceAccountToken: false`. With a token Rancher decides it is managing the
 *      *host* cluster and hangs at "Waiting for initial data to be populated"; without one it
 *      starts its own embedded k3s and needs no permissions here at all.
 *   2. An `/etc/nsswitch.conf`, which these images do not ship. Without it Rancher's per-cluster
 *      chroot jail fails with `error running the jail command: exit status 1`.
 *   3. `dnsPolicy: None` with public nameservers. The nested containerd cannot resolve through
 *      cluster DNS, so nested pods sit at Init:0/1 and Rancher dies saying the apiserver "did
 *      not contact the rancher imperative api in time" - a DNS problem wearing an API problem's
 *      error.
 *   4. Non-default CIDRs for the nested k3s. k3s and RKE2 both default to 10.42/10.43, so a
 *      nested cluster claims the outer pod network: Rancher answers /ping on localhost while
 *      every other pod times out, because the replies route into the nested cni0.
 *   5. The nested kubelet must not manage cgroups. This one was found here, and it is the worst
 *      of them: a privileged pod shares the node's cgroup namespace, so the nested kubelet reads
 *      the *outer* cluster's cgroups - `/kubepods/besteffort/pod<uid>`, one per pod on this node -
 *      decides they are orphaned pods of its own, and sets about killing everything in them
 *      ("Failed to kill all the processes attached to cgroup", forty times a boot). The only one
 *      it succeeded in killing was the cgroup it was itself in, which is why Rancher died at
 *      forty-eight seconds, every time, whatever it was given. `cgroups-per-qos=false` takes the
 *      kubelet off that path entirely (it uses the no-op pod cgroup manager), and
 *      `enforce-node-allocatable=` stops it trying to write the node's own cgroup limits.
 */
function rancherToolApp(): Json {
  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   toolMeta(TOOL_APPS.rancher, true, serviceSpec('Rancher', 443, 'https', 'A Rancher to test against, with its own embedded k3s. It answers the Rancher API.')),
    spec:       {
      description: 'A Rancher to test against: rancher/rancher with its own embedded k3s, in a pod, up in a couple of minutes. Its own lease, so a workspace is never holding a Rancher it has finished with.',
      // No password here: dev-api makes one for each tool as it starts (tool-password.mjs) and keeps it in the
      // tool's Secret, where whoever logs in reads it (GET /tools/<workspace>/rancher answers it).
      values:      { workspace: '', image: 'rancher/rancher:v2.12.2', password: '' },
      valueLabels: { workspace: 'Workspace it belongs to', image: 'Rancher image', password: 'Admin password it bootstraps with: made for each tool, kept in its Secret rancher-admin' },
      templates:   [
        toolNamespaceTemplate('rancher', 443, 'https'),
        // The admin password dev-api made for this tool, where whoever logs in reads it back (tool-password.mjs's
        // TOOL_PASSWORD_SECRET and TOOL_PASSWORD_KEY, which a test holds equal to these).
        template('admin.json', {
          apiVersion: 'v1',
          kind:       'Secret',
          metadata:   { name: 'rancher-admin', namespace: '${namespace}' },
          type:       'Opaque',
          stringData: { password: '${password}' },
        }),
        template('config.json', {
          apiVersion: 'v1',
          kind:       'ConfigMap',
          metadata:   { name: 'rancher-config', namespace: '${namespace}' },
          // (2) and (4) above, as files.
          data:       {
            'nsswitch.conf': 'hosts: files dns\n',
            'config.yaml':   [
              // (4): a nested cluster on the default CIDRs claims the outer pod network.
              'cluster-cidr: 10.52.0.0/16',
              'service-cidr: 10.53.0.0/16',
              // (5): and a nested kubelet that manages cgroups goes after this node's pods.
              'kubelet-arg:',
              '  - cgroups-per-qos=false',
              '  - enforce-node-allocatable=',
              '',
            ].join('\n'),
          },
        }),
        toolDeployment('rancher', {
          // (1): a token is what makes Rancher try to manage the cluster it is running in.
          automountServiceAccountToken: false,
          // (3): its own resolvers, because the nested containerd cannot use the cluster's.
          dnsPolicy:  'None',
          dnsConfig:  { nameservers: ['1.1.1.1', '8.8.8.8'] },
          containers: [{
            name:            'rancher',
            image:           '${image}',
            securityContext: { privileged: true },
            // A whole Kubernetes: etcd, an apiserver, a controller manager, a scheduler, a
            // containerd and Rancher itself, all starting at once. Two ceilings killed it at
            // 6Gi and at three cores - exit 137 fifty seconds in, five times over - and the
            // manifest this is taken from (rancher-project-k8s) sets neither, for that reason.
            // So: a request that reserves what it settles at, a memory ceiling with room for
            // the start, and no CPU limit at all, since throttling a starting control plane is
            // how its leases expire and the whole thing gives up.
            resources:       { requests: { cpu: '500m', memory: '2Gi' }, limits: { memory: '10Gi' } },
            env:             [
              { name: 'CATTLE_BOOTSTRAP_PASSWORD', valueFrom: { secretKeyRef: { name: 'rancher-admin', key: 'password' } } },
              { name: 'CATTLE_PASSWORD_MIN_LENGTH', value: '8' },
            ],
            ports:        [{ name: 'http', containerPort: 443 }],
            volumeMounts: [
              { name: 'config', mountPath: '/etc/nsswitch.conf', subPath: 'nsswitch.conf' },
              { name: 'config', mountPath: '/etc/rancher/k3s/config.yaml', subPath: 'config.yaml' },
              { name: 'data', mountPath: '/var/lib/rancher' },
              { name: 'shm', mountPath: '/dev/shm' },
            ],
            readinessProbe: {
              httpGet: { path: '/ping', port: 443, scheme: 'HTTPS' }, initialDelaySeconds: 30, periodSeconds: 10, failureThreshold: 90,
            },
          }],
          volumes: [
            // Its data is deliberately not on the node. A Rancher tool is a Rancher to try
            // something against; one that outlives its lease with state in it is exactly the
            // thing this whole arrangement exists not to keep.
            { name: 'data', emptyDir: {} },
            { name: 'shm', emptyDir: { medium: 'Memory', sizeLimit: '1Gi' } },
            { name: 'config', configMap: { name: 'rancher-config' } },
          ],
        }),
        toolService('rancher', 443),
      ],
    },
  };
}

/** What an agent and dev-api are told about the live build's server: its routes, all reached in the cluster. */
function extensionLiveSpec(): string {
  return [
    'openapi: 3.1.0',
    'info:',
    '  title: Dev extension, live build',
    '  version: "1"',
    '  description: |',
    '    The Dev extension built from this workspace\'s checkout (pkg/dev-extension) with webpack --watch,',
    '    and its last good build served. One for the whole cluster: the owner starts it from the dashboard,',
    '    and an agent reads it (dev-api\'s GET /live, or `live` in the workspace) and never starts it.',
    '    Parameters are in the path, never the query.',
    'servers:',
    `  - url: http://<namespace>.<namespace>.svc:${ LIVE_SERVICE_PORT }`,
    `    description: The tool's ClusterIP Service; the pod listens on ${ LIVE_SERVE_PORT }. Not on the node.`,
    'paths:',
    '  /entry.js:',
    '    get:',
    '      summary: The build being served, wrapped so a tab whose channel is not live runs none of it. no-cache, with an ETag.',
    '  /status:',
    '    get:',
    '      summary: "{state: waiting|building|ok|failed, build, current, serving, startedAt, ms, errors, warnings, sha, dirty, hold}"',
    '  /events:',
    '    get:',
    '      summary: The same status, as server-sent events, whenever it moves.',
    '  /log/{lines}:',
    '    get:',
    '      summary: The end of the build\'s log.',
    '  /hold/{minutes}:',
    '    post:',
    '      summary: Keep serving the build served now while you measure it; 0 lets go, 30 at most.',
  ].join('\n');
}

/**
 * The Dev extension itself, built live from a dev-extension-priv workspace (agents/docs/live-dev/plan.md, §6.1).
 *
 * New in Phase 1, and an App of its own rather than a change to any other: a change to an App's spec renders
 * every Installation of it again (step 11), and this reaches no tab yet. Two containers in one pod. `build`
 * runs webpack --watch over the checkout as a UMD library, niced and behind the load gate, and installs
 * nothing (it waits for the workspace's own install); LiveDonePlugin keeps each good build and names it
 * current only once it is written and checked. `serve` hands out the current build, its chunks and its status,
 * which dev-api follows for GET /live. Its Service is ClusterIP (decision F): the apiserver's proxy and dev-api
 * are all that reach it, and a NodePort would put POST /hold on the node with nothing in front of it.
 *
 * No containerPort, as anywhere new in this product: the Service names the port by number, the probe too.
 */
function extensionLiveToolApp(): Json {
  const files: Record<string, string> = liveConfigFiles();
  // Both write to the tree's .live: the build its builds and status, the server only its hold (hold.json), which
  // the build's sweep reads so a held build keeps its files.
  const mounts = [
    ...TOOL_TREE.mounts,
    { name: 'live-config', mountPath: LIVE_CONFIG_PATH, readOnly: true },
  ];
  const asOwner = (command: string) => ['/bin/sh', '-c', `exec setpriv --reuid=1000 --regid=1000 --init-groups ${ command }`];
  // On the pod, so a start after a release that changed the files replaces the pod onto them; a start that
  // changed nothing leaves the pod as it is.
  const filesPrint = fingerprint(Object.keys(files).sort().map((k) => `${ k }\n${ files[k] }`).join('\n'));

  return {
    apiVersion: 'appsplus.io/v1alpha1',
    kind:       'App',
    metadata:   toolMeta(TOOL_APPS[LIVE_TOOL_KIND], true, extensionLiveSpec()),
    spec:       {
      description: 'The Dev extension built live from a dev-extension-priv workspace\'s checkout, with its last good build served for a live tab. One for the whole cluster, started by the owner and leased like any tool.',
      values:      { workspace: '', image: 'node:24' },
      valueLabels: { workspace: 'Workspace whose checkout it builds', image: 'Container image' },
      templates:   [
        toolNamespaceTemplate(LIVE_TOOL_KIND, LIVE_SERVICE_PORT, 'http'),
        template('config.json', {
          apiVersion: 'v1',
          kind:       'ConfigMap',
          metadata:   { name: LIVE_CONFIG_MAP, namespace: '${namespace}', labels: toolLabels(LIVE_TOOL_KIND) },
          data:       files,
        }),
        toolDeployment(LIVE_TOOL_KIND, {
          containers: [
            {
              name:       'build',
              image:      '${image}',
              // One library build of one package, not a dashboard: asked for well under the dev server's, and
              // held to two cores so it can never take the node's. The memory ceiling is a first figure for
              // Phase 1's check to measure; a webpack killed at its ceiling leaves the slot building forever.
              resources:  { requests: { cpu: '500m', memory: '1536Mi' }, limits: { cpu: '2', memory: '4Gi' } },
              command:    asOwner(`/bin/sh ${ LIVE_CONFIG_PATH }/build.sh`),
              env:        [
                { name: 'LIVE_WORKSPACE', value: '${workspace}' },
                { name: 'NODE_OPTIONS', value: '--max_old_space_size=3072' },
              ],
              volumeMounts: mounts,
            },
            {
              name:           'serve',
              image:          '${image}',
              resources:      { requests: { cpu: '10m', memory: '64Mi' }, limits: { cpu: '500m', memory: '512Mi' } },
              command:        asOwner(`node ${ LIVE_CONFIG_PATH }/serve.js`),
              env:            [
                { name: 'LIVE_DIR', value: '/workspaces/${workspace}/.live' },
                { name: 'LIVE_PORT', value: String(LIVE_SERVE_PORT) },
              ],
              volumeMounts:   mounts,
              readinessProbe: {
                httpGet: { path: '/healthz', port: LIVE_SERVE_PORT }, initialDelaySeconds: 2, periodSeconds: 5, failureThreshold: 3,
              },
            },
          ],
          volumes: [...TOOL_TREE.volumes, { name: 'live-config', configMap: { name: LIVE_CONFIG_MAP } }],
        }, { 'dev.rancher.io/config': filesPrint }),
        template('service.json', {
          apiVersion: 'v1',
          kind:       'Service',
          metadata:   { name: '${namespace}', namespace: '${namespace}', labels: toolLabels(LIVE_TOOL_KIND) },
          spec:       {
            type: 'ClusterIP', selector: { app: '${namespace}' }, ports: [{ name: 'http', port: LIVE_SERVICE_PORT, targetPort: LIVE_SERVE_PORT }],
          },
        }),
      ],
    },
  };
}

/** Every App this arrangement adds: the workspace, and the tools it can attach. */
export function lteApps(): Json[] {
  return [lteWorkspaceApp(), devServerToolApp(), storybookToolApp(), rancherToolApp(), firefoxToolApp(), e2eToolApp(), extensionLiveToolApp()];
}

/** The same FNV the rest of this product fingerprints definitions with (apps.ts). */
function fingerprint(text: string): string {
  let h = 2166136261;

  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }

  return (h >>> 0).toString(16);
}

/** One tool, as the tools page and an agent both need it. See toolMeta. */
export interface ToolDefinition {
  /** The App's name, `lte-dev-server` and so on. */
  app: string;
  /** The kind the namespace is built from: `dev-<workspace>-<kind>`. */
  kind: string;
  description: string;
  /** Whether two pieces of work can hold one at once. */
  multitenant: boolean;
  /** How to talk to it, as OpenAPI. */
  openapi: string;
}

/**
 * The tools this product defines, read off the Apps themselves rather than listed twice.
 *
 * `lteApps()` is where they are written; this reads what it wrote, so a tool added there shows
 * up here without a second edit - which is the only way a list like this stays true.
 */
export function toolDefinitions(): ToolDefinition[] {
  const byApp = new Map(Object.entries(TOOL_APPS).map(([kind, app]) => [app, kind]));

  return lteApps()
    .filter((app) => byApp.has(app.metadata?.name))
    .map((app) => ({
      app:         app.metadata.name,
      kind:        byApp.get(app.metadata.name) as string,
      description: app.spec?.description || '',
      multitenant: (app.metadata?.annotations || {})['dev.rancher.io/multitenant'] !== 'false',
      openapi:     (app.metadata?.annotations || {})['dev.rancher.io/openapi'] || '',
    }));
}
