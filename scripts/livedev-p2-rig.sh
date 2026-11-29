#!/bin/sh
# Live dev Phase 2's Chrome rig (agents/docs/live-dev/plan.md, "Phase 2, as built"): the entry gate, run the way
# Chrome runs it. Builds three bundles of this package and loads them in headless Chrome through a fake of
# @rancher/shell 3.0.11's plugin loader, whose loadPluginAsync and loadAsync are the shell's own text:
#
#   stable   the release build, `yarn build-pkg dev-extension`, from the working tree;
#   live     the same tree built with the extension-live tool's own config (live-tool.mjs), so CHANNEL is
#            'live'; served raw, and through the tool's real serve.js wrapper;
#   base     the release build of the commit before the gate, for the registrations a stable tab makes today;
#   p2       the release build of Phase 2 as released (the commit before Phase 3's live-plugin.mjs), on which the
#            rig shows the URL parameter written back by the shell's router: the bug Phase 3 fixes first;
#   p3       the release build of Phase 3 as released, 0.3.806 (the commit before Phase 3b's live-menu.mjs), on
#            which the rig shows the pill's offer never drawn for an admin: the bug Phase 3b fixes first.
#
# Since Phase 3 the page also runs vue-router (its global build from this checkout) the way shell 3.0.11's
# extendApp drives it: the address resolved before any plugin runs, the first navigation a replace to that route
# after every plugin has loaded, and a later navigation that keeps the query (the shell's applyQuery). The live
# entry is also served from a second copy of the build whose number the rig moves (#1 to #2), with a stand-in for
# dev-api's GET /live, for "#2 ready".
#
# Since Phase 3b the page's store has the shell's reactivity (a watcher through the function-valued
# `management/schemaFor` never runs again; `managementReady` is reactive, set by a loadManagement that follows the
# first navigation), and the rig mounts the Dev product's own page template, DevShell.vue, from the product the page
# started, so its dropdown's Live section runs as the bundle has it.
#
# Since Phase 4 the terminal drawer is opened by its own chord, with the router's context on the app it adopts, so its
# pinned Live tab runs as the bundle has it: Ask's request on the wire, the build log, and a hidden tab reading nothing.
#
# Everything runs in docker: the builds in node:24, Chrome in the Playwright image (its Chromium, driven over
# CDP by tests/livedev-p2-rig.mjs with node's own WebSocket; no npm install). Nothing touches a cluster.
#
#   scripts/livedev-p2-rig.sh [--base <commit>] [--p2 <commit>] [--p3 <commit>] [--out <dir>] [--reuse] [--only <scenario,...>]
#
#   --base   the commit to build the baseline from; by default the parent of the commit that added
#            pkg/dev-extension/channel.ts, or HEAD while that is not committed yet
#   --p2     the commit to build Phase 2's bundle from; by default the parent of the commit that added
#            pkg/dev-extension/live-plugin.mjs, or HEAD while that is not committed yet
#   --p3     the commit to build Phase 3's bundle from; by default the parent of the commit that added
#            pkg/dev-extension/live-menu.mjs, or HEAD while that is not committed yet
#   --out    where the builds and rig-results.json go (default: a new directory under $TMPDIR)
#   --reuse  keep the builds already in --out and only run the rig
#   --only   run just these scenarios (their names, as the rig prints them)
#
# Exit status: 0 when every scenario holds, 1 when one does not, 2 when a build failed.
set -eu

REPO=$(cd "$(dirname "$0")/.." && pwd)
NODE_IMAGE=node:24
# Pinned, and older than two weeks: Chromium 131 (Playwright's chromium-1148) and node 22.11.
CHROME_IMAGE=mcr.microsoft.com/playwright:v1.49.0-jammy
BASE=""
P2=""
P3=""
OUT=""
REUSE=""
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE=$2; shift 2 ;;
    --p2) P2=$2; shift 2 ;;
    --p3) P3=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --reuse) REUSE=1; shift ;;
    --only) ONLY=$2; shift 2 ;;
    *) sed -n '2,41p' "$0"; exit 2 ;;
  esac
done
if [ -z "$BASE" ]; then
  added=$(git -C "$REPO" log --diff-filter=A --format=%H -1 -- pkg/dev-extension/channel.ts)
  BASE=${added:+$added^}
  BASE=${BASE:-HEAD}
fi
BASE_SHA=$(git -C "$REPO" rev-parse --verify "$BASE^{commit}")
if [ -z "$P2" ]; then
  added=$(git -C "$REPO" log --diff-filter=A --format=%H -1 -- pkg/dev-extension/live-plugin.mjs)
  P2=${added:+$added^}
  P2=${P2:-HEAD}
fi
P2_SHA=$(git -C "$REPO" rev-parse --verify "$P2^{commit}")
if [ -z "$P3" ]; then
  added=$(git -C "$REPO" log --diff-filter=A --format=%H -1 -- pkg/dev-extension/live-menu.mjs)
  P3=${added:+$added^}
  P3=${P3:-HEAD}
fi
P3_SHA=$(git -C "$REPO" rev-parse --verify "$P3^{commit}")
OUT=${OUT:-$(mktemp -d "${TMPDIR:-/tmp}/livedev-p2-rig.XXXXXX")}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$REPO/pkg/dev-extension/package.json")
echo "rig: stable and live from the working tree ($VERSION), base from $BASE_SHA, Phase 2 from $P2_SHA, Phase 3 from $P3_SHA; out $OUT"

if [ -z "$REUSE" ] || [ ! -f "$OUT/stable/dev-extension-$VERSION.umd.min.js" ] || [ ! -f "$OUT/p2/dev-extension-$VERSION.umd.min.js" ] || [ ! -f "$OUT/p3/dev-extension-$VERSION.umd.min.js" ]; then
  rm -rf "$OUT/stable" "$OUT/live" "$OUT/live-config" "$OUT/base" "$OUT/base-tree" "$OUT/p2" "$OUT/p2-tree" "$OUT/p3" "$OUT/p3-tree"
  mkdir -p "$OUT/base-tree" "$OUT/p2-tree" "$OUT/p3-tree"
  git -C "$REPO" archive "$BASE_SHA" | tar -x -C "$OUT/base-tree"
  git -C "$REPO" archive "$P2_SHA" | tar -x -C "$OUT/p2-tree"
  git -C "$REPO" archive "$P3_SHA" | tar -x -C "$OUT/p3-tree"

  # The stable build: the release's own command, which writes dist-pkg/ as every release build does.
  docker run --rm -v "$REPO:/app" -v "$OUT:/out" -w /app "$NODE_IMAGE" sh -c "
    yarn build-pkg dev-extension > /out/stable-build.log 2>&1 || exit 2
    cp -a /app/dist-pkg/dev-extension-$VERSION /out/stable" || { echo "rig: the stable build failed: $OUT/stable-build.log"; exit 2; }

  # The live build: the tool's own vue.config.js and LiveDonePlugin over the same tree, without --watch.
  # The .shell link is made and taken away as build-pkg.sh does it, so a later build-pkg finds none.
  docker run --rm -v "$REPO:/app" -v "$OUT:/out" -w /app/pkg/dev-extension "$NODE_IMAGE" sh -c "
    mkdir -p /out/live-config /out/live
    node --input-type=module -e \"
      import fs from 'node:fs';
      const { liveConfigFiles } = await import('/app/pkg/dev-extension/live-tool.mjs');
      for (const [name, text] of Object.entries(liveConfigFiles())) fs.writeFileSync('/out/live-config/' + name, text);
    \" || exit 2
    ln -sfn \"\$(cd -P /app/node_modules/@rancher/shell && pwd)\" .shell
    VUE_CLI_SERVICE_CONFIG_PATH=/out/live-config/vue.config.js LIVE_DIR=/out/live LIVE_ROOT=/app GIT_OPTIONAL_LOCKS=0 \
      /app/node_modules/.bin/vue-cli-service build --mode production --target lib index.ts --name dev-extension-live-1.0.0 \
      --formats umd --dest /out/live/staging --no-clean > /out/live-build.log 2>&1
    code=\$?
    rm -f .shell
    exit \$code" || { echo "rig: the live build failed: $OUT/live-build.log"; exit 2; }

  # The baseline: the same command in a copy of the commit before the gate, with this checkout's node_modules.
  # And Phase 2's and Phase 3's bundles the same way. Each is built under this tree's version, so the rig names them alike.
  for tree in base p2 p3; do
    docker run --rm -v "$REPO:/app" -v "$OUT:/out" -w /out/$tree-tree "$NODE_IMAGE" sh -c "
      ln -sfn /app/node_modules node_modules
      sed -i 's/^  \"version\": \".*\",$/  \"version\": \"$VERSION\",/' pkg/dev-extension/package.json
      yarn build-pkg dev-extension > /out/$tree-build.log 2>&1 || exit 2
      cp -a dist-pkg/dev-extension-$VERSION /out/$tree" || { echo "rig: the $tree build failed: $OUT/$tree-build.log"; exit 2; }
  done
fi

set +e
docker run --rm -v "$REPO:/app:ro" -v "$OUT:/out" -e RIG_ONLY="$ONLY" -e RIG_VERSION="$VERSION" -e RIG_BASE="$BASE_SHA" -e RIG_P2="$P2_SHA" -e RIG_P3="$P3_SHA" "$CHROME_IMAGE" \
  node /app/pkg/dev-extension/tests/livedev-p2-rig.mjs --out /out --modules /app/node_modules
code=$?
# The containers ran as root: hand the results back to whoever ran this.
docker run --rm -v "$OUT:/out" "$NODE_IMAGE" chown -R "$(id -u):$(id -g)" /out >/dev/null 2>&1
echo "rig: results in $OUT/rig-results.json"
exit $code
