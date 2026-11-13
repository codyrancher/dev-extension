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

# The plugin: extensions/<pkg>/<v>/plugin/*, files.txt, and <v>.tgz for the compressed endpoint.
EXT=$SITE/extensions/$PKG
rm -rf "${EXT:?}/$V" "$EXT/$V.tgz"
mkdir -p "$EXT/$V/plugin"
cp -R "$ROOT/dist-pkg/$PKG-$V/." "$EXT/$V/plugin/"
rm -f "$EXT/$V/plugin/report.html"
(cd "$EXT/$V" && find plugin -type f | sort > files.txt)
tar -czf "$EXT/$V.tgz" -C "$EXT" "$V"

# The chart, from scripts/chart-template with the version and REPO_URL filled in.
CHART=$WORK/chart/$PKG
mkdir -p "$CHART"
cp -R "$ROOT/scripts/chart-template/." "$CHART/"
rm -f "$CHART/icon.svg"
sed -i "s#__VERSION__#$V#g; s#__REPO_URL__#$REPO_URL#g" "$CHART/Chart.yaml" "$CHART/values.yaml"
cp "$ROOT/scripts/chart-template/icon.svg" "$SITE/icon.svg"
mkdir -p "$SITE/assets/$PKG"
HELM="$DOCKER run --rm --user $(id -u):$(id -g) -v $WORK:/w -w /w alpine/helm:3.16.3"
$HELM package "chart/$PKG" -d "site/assets/$PKG" >/dev/null

# Keep the newest KEEP versions.
versions=$(ls "$SITE/assets/$PKG" | sed -n "s/^$PKG-\(.*\)\.tgz$/\1/p" | sort -V)
drop=$(echo "$versions" | head -n -"$KEEP")
for old in $drop; do
  rm -rf "${EXT:?}/$old" "$EXT/$old.tgz" "$SITE/assets/$PKG/$PKG-$old.tgz"
done

# The index, from what is there, with relative URLs (the ClusterRepo's URL is their base).
$HELM repo index "site/assets/$PKG" --url "assets/$PKG" >/dev/null
mv "$SITE/assets/$PKG/index.yaml" "$SITE/index.yaml"
listed=$(grep -c '^    version:' "$SITE/index.yaml" || true)
grep -q "^    version: $V$" "$SITE/index.yaml" || { echo "index.yaml does not list $V" >&2; exit 1; }
echo "index lists $listed version(s): $(ls "$SITE/assets/$PKG" | sed -n "s/^$PKG-\(.*\)\.tgz$/\1/p" | sort -V | tr '\n' ' ')"

# One commit, force-pushed.
git -C "$SITE" init -q
git -C "$SITE" checkout -q -b charts
git -C "$SITE" add -A
git -C "$SITE" -c user.name="$(git -C "$ROOT" config user.name)" -c user.email="$(git -C "$ROOT" config user.email)" \
  commit -q -m "$PKG $V (keeps $KEEP versions)"
git -C "$SITE" push -q -f "$(git -C "$ROOT" remote get-url origin)" charts:charts
echo "pushed charts: $PKG $V; dev-extension-repo serves it within ~15 s"
