#!/bin/bash
# Lay out one version of pkg/<pkg> as the private chart repository's site, and commit the site as the single
# commit the `charts` branch holds. The middle of a publish, shared by the two things that publish:
#
#   scripts/publish-local.sh       the workstation: it builds, fetches `charts` into <work>/site, runs this, pushes
#   live dev's release Job         dev-api's runner (docs/live-dev/plan.md §8, Phase 5b): its `site` step runs this
#                                  in alpine/helm over what its `fetch` and `build` steps left, and its `push` step
#                                  pushes the commit
#
#   scripts/release-site.sh <work> <root> <version>
#
#   <work>/site   the `charts` branch as it is now, checked out with no .git (empty for a first publish). The
#                 version is laid out there, the oldest dropped past KEEP, the index written, and the whole site
#                 committed as one commit on a new `charts` branch in <work>/site, ready to force-push.
#   <work>/chart  scratch, for the chart this packages.
#   <root>        a checkout holding the build in dist-pkg/<pkg>-<version>/, and scripts/chart-template/.
#
#   PKG=dev-extension          the package
#   REPO_URL=http://10.43.200.80   where Rancher downloads the plugin from: the chart's endpoints name it
#   KEEP=10                    how many versions the site keeps
#   HELM=helm                  the helm command. Run from <work>, with paths relative to it, so a containerised
#                              helm that mounts <work> as its working directory (publish-local.sh's) is the same
#   GIT_NAME, GIT_EMAIL        the commit's author
#
# Nothing here reaches the network: fetching the branch and pushing the commit are the caller's, which is what
# lets the two callers fetch and push their own ways (the workstation with its own credentials, the Job with the
# experiment workspace's) and still lay the site out with the same code.
set -euo pipefail

WORK=${1:?usage: release-site.sh <work> <root> <version>}
ROOT=${2:?usage: release-site.sh <work> <root> <version>}
V=${3:?usage: release-site.sh <work> <root> <version>}
PKG=${PKG:-dev-extension}
REPO_URL=${REPO_URL:-http://10.43.200.80}
KEEP=${KEEP:-10}
HELM=${HELM:-helm}
SITE=$WORK/site
mkdir -p "$SITE"
# helm is given paths relative to <work>, which is its working directory whichever way it runs.
cd "$WORK"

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

# One commit, for the caller to force-push: the branch's history does not grow by ~32 MB a version.
git -C "$SITE" init -q
git -C "$SITE" checkout -q -b charts
git -C "$SITE" add -A
git -C "$SITE" -c user.name="${GIT_NAME:-}" -c user.email="${GIT_EMAIL:-}" commit -q -m "$PKG $V (keeps $KEEP versions)"
