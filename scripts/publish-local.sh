#!/bin/bash
# Publish pkg/dev-extension, at the version in its package.json, to the private chart repository.
#
#   scripts/publish-local.sh            build, package, and push the `charts` branch
#   KEEP=10 scripts/publish-local.sh    how many versions the branch keeps (default 10)
#
# Publishing used to be a push to main of the public codyrancher/dev-extension: a GitHub workflow
# built the chart onto gh-pages and Pages served it. The source is private now
# (codyrancher/dev-extension-priv), and Rancher fetches a repository and a UI plugin without
# credentials, so neither Pages nor raw.githubusercontent.com can serve it. Instead this builds
# here, lays the result out the way Rancher's publish script does, and force-pushes it as a single
# commit to the repo's `charts` branch; dev-extension-repo (scripts/chart-repo.yaml) serves that
# branch inside the cluster at REPO_URL. Then scripts/install-local.sh installs it.
#
# One commit, force-pushed, so the branch's history does not grow by ~32 MB a version: the newest
# KEEP versions are all it ever holds. The chart's endpoints name REPO_URL, which is where Rancher
# downloads the plugin from when it installs it.
#
# The layout and that commit are scripts/release-site.sh's, which live dev's release Job runs too
# (docs/live-dev/plan.md, Phase 5b), so a release published from an experiment is laid out by the
# same code as one published from here.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PKG=dev-extension
REPO_URL=${REPO_URL:-http://10.43.200.80}
KEEP=${KEEP:-10}
DOCKER=/usr/bin/docker
V=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$ROOT/pkg/$PKG/package.json" | head -1)

[ -n "$V" ] || { echo "no version in pkg/$PKG/package.json" >&2; exit 1; }
echo "== $PKG $V"

# Build, unless this version is already built.
if [ ! -f "$ROOT/dist-pkg/$PKG-$V/$PKG-$V.umd.min.js" ]; then
  $DOCKER run --rm -v "$ROOT:/app" -w /app node:24 bash -c "yarn build-pkg $PKG" | tail -2
fi
[ -f "$ROOT/dist-pkg/$PKG-$V/$PKG-$V.umd.min.js" ] || { echo "the build did not produce dist-pkg/$PKG-$V" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
SITE=$WORK/site
mkdir -p "$SITE"

# What the branch holds now, if it exists yet.
if git -C "$ROOT" fetch -q origin charts 2>/dev/null; then
  git -C "$ROOT" archive FETCH_HEAD | tar -x -C "$SITE"
fi

# The rest of the site, and its one commit: scripts/release-site.sh, which live dev's release Job runs too.
HELM="$DOCKER run --rm --user $(id -u):$(id -g) -v $WORK:/w -w /w alpine/helm:3.16.3" PKG=$PKG REPO_URL=$REPO_URL KEEP=$KEEP \
  GIT_NAME="$(git -C "$ROOT" config user.name)" GIT_EMAIL="$(git -C "$ROOT" config user.email)" "$ROOT/scripts/release-site.sh" "$WORK" "$ROOT" "$V"

# One commit, force-pushed.
git -C "$SITE" push -q -f "$(git -C "$ROOT" remote get-url origin)" charts:charts
echo "pushed charts: $PKG $V; dev-extension-repo serves it within ~15 s"
