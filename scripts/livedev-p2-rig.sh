#!/bin/sh
# Live dev Phase 2's Chrome rig (docs/live-dev/plan.md, "Phase 2, as built"): the entry gate, run the way
# Chrome runs it. Builds three bundles of this package and loads them in headless Chrome through a fake of
# @rancher/shell 3.0.11's plugin loader, whose loadPluginAsync and loadAsync are the shell's own text:
#
#   stable   the release build, `yarn build-pkg dev-extension`, from the working tree;
#   live     the same tree built with the extension-live tool's own config (live-tool.mjs), so CHANNEL is
#            'live'; served raw, and through the tool's real serve.js wrapper;
#   base     the release build of the commit before the gate, for the registrations a stable tab makes today.
#
# Everything runs in docker: the builds in node:24, Chrome in the Playwright image (its Chromium, driven over
# CDP by tests/livedev-p2-rig.mjs with node's own WebSocket; no npm install). Nothing touches a cluster.
#
#   scripts/livedev-p2-rig.sh [--base <commit>] [--out <dir>] [--reuse] [--only <scenario,...>]
#
#   --base   the commit to build the baseline from; by default the parent of the commit that added
#            pkg/dev-extension/channel.ts, or HEAD while that is not committed yet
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
OUT=""
REUSE=""
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE=$2; shift 2 ;;
    --out) OUT=$2; shift 2 ;;
    --reuse) REUSE=1; shift ;;
    --only) ONLY=$2; shift 2 ;;
    *) sed -n '2,25p' "$0"; exit 2 ;;
  esac
done
if [ -z "$BASE" ]; then
  added=$(git -C "$REPO" log --diff-filter=A --format=%H -1 -- pkg/dev-extension/channel.ts)
  BASE=${added:+$added^}
  BASE=${BASE:-HEAD}
fi
BASE_SHA=$(git -C "$REPO" rev-parse --verify "$BASE^{commit}")
OUT=${OUT:-$(mktemp -d "${TMPDIR:-/tmp}/livedev-p2-rig.XXXXXX")}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
VERSION=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$REPO/pkg/dev-extension/package.json")
echo "rig: stable and live from the working tree ($VERSION), base from $BASE_SHA; out $OUT"

if [ -z "$REUSE" ] || [ ! -f "$OUT/stable/dev-extension-$VERSION.umd.min.js" ]; then
  rm -rf "$OUT/stable" "$OUT/live" "$OUT/live-config" "$OUT/base" "$OUT/base-tree"
  mkdir -p "$OUT/base-tree"
  git -C "$REPO" archive "$BASE_SHA" | tar -x -C "$OUT/base-tree"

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
  docker run --rm -v "$REPO:/app" -v "$OUT:/out" -w /out/base-tree "$NODE_IMAGE" sh -c "
    ln -sfn /app/node_modules node_modules
    yarn build-pkg dev-extension > /out/base-build.log 2>&1 || exit 2
    cp -a dist-pkg/dev-extension-$VERSION /out/base" || { echo "rig: the base build failed: $OUT/base-build.log"; exit 2; }
fi

set +e
docker run --rm -v "$REPO:/app:ro" -v "$OUT:/out" -e RIG_ONLY="$ONLY" -e RIG_VERSION="$VERSION" -e RIG_BASE="$BASE_SHA" "$CHROME_IMAGE" \
  node /app/pkg/dev-extension/tests/livedev-p2-rig.mjs --out /out --modules /app/node_modules
code=$?
# The containers ran as root: hand the results back to whoever ran this.
docker run --rm -v "$OUT:/out" "$NODE_IMAGE" chown -R "$(id -u):$(id -g)" /out >/dev/null 2>&1
echo "rig: results in $OUT/rig-results.json"
exit $code
