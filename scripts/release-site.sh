#!/bin/bash
# Lay out one version of pkg/<pkg> as the private chart repository's site, and commit the site as the single
# commit the `charts` branch holds. The middle of a publish, shared by the two things that publish:
#
#   scripts/publish-local.sh       the workstation: it builds, fetches `charts` into <work>/site, runs this, pushes
#   live dev's release Job         dev-api's runner (agents/docs/live-dev/plan.md §8, Phase 5b): its `site` step runs this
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
#   DEFAULT_SKILLS_REPO        owner/name of the skills repository a new installation's agents follow (onboarding P4,
#                              D1): written into the chart as the plugin's `dev.rancher.io/default-skills-repo`, which
#                              dev-api reads off Dev's UIPlugin. Never in the tree; unset, the chart names none.
#   CHART_README               an https site only: a README.md for the chart, which Rancher shows under DETAIL on the
#                              Extensions page (L1). promote-release.mjs renders it from scripts/chart-readme.md.
#   PLUGIN_URL                 an https site only, and required there: where the plugin bundles are served from, a site
#                              of their own (the public repository's `plugin` branch, which GitHub Pages serves). The
#                              bundles are laid out in <work>/plugin rather than beside the charts, with an empty
#                              .nojekyll at its root, and committed there as the one commit of a new `plugin` branch; the
#                              chart's endpoints name PLUGIN_URL, its icon REPO_URL.
#   LEGACY_PLUGIN_URL          optional, with PLUGIN_URL: an older address of the same plugin tree, which the charts
#                              already on the site may still name (the `plugin` branch's raw files, before Pages). The
#                              site guard accepts their endpoints there; the new chart names PLUGIN_URL.
#   ALLOW_IMAGE                an https site only: the workspace image's package, ghcr.io/<owner>/dev-workspace, which
#                              the release Job wrote into the bundle by digest when the image Job published an image
#                              (dev-api/release-runner.mjs). The publish guard excuses exactly that package by digest
#                              in the built package (--allow-image), nowhere else. promote-release.mjs gives the
#                              public repository's owner's; unset, a bundle that names an image is refused.
#   NEEDS_MIGRATION            the migrations this version needs applied before it is installed, comma-separated, ''
#                              for none: the chart's `dev.rancher.io/needs-migration`. Unset, it is read from
#                              <root>/pkg/<pkg>/package.json's `rancher.annotations` when that file is this version's.
#
# An https REPO_URL is a public site (promote-release.mjs, B1): besides the guard over the tree, the build and the new
# chart, the site is checked whole once its index is written (publish-guard.mjs --site), so a version laid out for the
# in-cluster repository, whose endpoints are this cluster's address, can never be listed on it. Its catalog holds the
# charts alone, so that a clone of it is a few hundred KB rather than about 14 MB a version: Rancher v2.16 clones a Git
# repository with go-git under a two-minute limit for the whole clone (2026-12-03).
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
PLUGIN=$SITE
PLUGIN_URL=${PLUGIN_URL:-}
LEGACY_PLUGIN_URL=${LEGACY_PLUGIN_URL:-}
case "$REPO_URL" in
  https://*)
    case "$PLUGIN_URL" in
      https://*) PLUGIN=$WORK/plugin ;;
      *) echo "refused: $REPO_URL is an https site, whose plugin bundles are served from a site of their own: set PLUGIN_URL" >&2; exit 1 ;;
    esac
    ;;
  *) PLUGIN_URL="" ;;
esac
mkdir -p "$SITE" "$PLUGIN"
# helm is given paths relative to <work>, which is its working directory whichever way it runs.
cd "$WORK"

# The plugin: extensions/<pkg>/<v>/plugin/*, files.txt, and <v>.tgz for the compressed endpoint.
EXT=$PLUGIN/extensions/$PKG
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
[ -z "$PLUGIN_URL" ] || sed -i "s#__REPO_URL__/extensions/#$PLUGIN_URL/extensions/#g" "$CHART/values.yaml"
sed -i "s#__VERSION__#$V#g; s#__REPO_URL__#$REPO_URL#g" "$CHART/Chart.yaml" "$CHART/values.yaml"
# The default skills repository, when the publisher names one: one line under plugin.metadata, checked to be there.
DEFAULT_SKILLS_REPO=${DEFAULT_SKILLS_REPO:-}
if [ -n "$DEFAULT_SKILLS_REPO" ]; then
  echo "$DEFAULT_SKILLS_REPO" | grep -Eq '^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$' \
    || { echo "refused: DEFAULT_SKILLS_REPO is not owner/name" >&2; exit 1; }
  awk -v line="    dev.rancher.io/default-skills-repo: \"$DEFAULT_SKILLS_REPO\"" '{ print } /^  metadata:$/ { print line }' \
    "$CHART/values.yaml" > "$CHART/values.yaml.skills"
  mv "$CHART/values.yaml.skills" "$CHART/values.yaml"
  [ "$(grep -c '^    dev.rancher.io/default-skills-repo: ' "$CHART/values.yaml")" = 1 ] \
    || { echo "the chart template has no single plugin.metadata block for the default skills repository" >&2; exit 1; }
fi
# What the release changes and what its agent pod boots (onboarding P5, U10 and U17), from the tree's
# scripts/release-notes.generated.tsv (scripts/gen-release-notes.mjs): two chart annotations, so Rancher's index carries
# them and Dev can say what a newer version changes, and whether it restarts the agent, before it is installed. An
# https site is refused a version with no summary; a tree from before the file is laid out as it always was.
SUMMARY=""
BOOT=""
if [ -f "$ROOT/scripts/release-notes.generated.tsv" ]; then
  while IFS=$'\t' read -r nv nb ns; do
    if [ "$nv" = "$V" ]; then BOOT=$nb; SUMMARY=$ns; fi
  done < "$ROOT/scripts/release-notes.generated.tsv"
fi
case "$REPO_URL" in
  https://*) [ -n "$SUMMARY" ] || { echo "refused: $V has no summary in scripts/release-notes.generated.tsv (pkg/dev-extension/release-notes.txt)" >&2; exit 1; } ;;
esac
if [ -n "$SUMMARY" ]; then
  [ "$(head -n 1 "$CHART/Chart.yaml")" = "annotations:" ] || { echo "the chart template's first line is not annotations:" >&2; exit 1; }
  {
    echo "annotations:"
    printf "  dev.rancher.io/summary: '%s'\n" "${SUMMARY//\'/\'\'}"
    [ -z "$BOOT" ] || printf "  dev.rancher.io/agent-boot: '%s'\n" "$BOOT"
    tail -n +2 "$CHART/Chart.yaml"
  } > "$CHART/Chart.yaml.notes"
  mv "$CHART/Chart.yaml.notes" "$CHART/Chart.yaml"
fi
# What the release needs applied before it is installed (multi-user phase 2, the plan's 2.8): package.json's
# `dev.rancher.io/needs-migration` as a chart annotation, so Rancher's index carries it and release-install.ts's
# releaseHeld holds the install until GET /system/migrations answers each one applied. The built package.json has lost
# it (Rancher's build-pkg sets `rancher: true`), so it is the tree's, taken only when the tree is this version's, without
# node (the release Job runs this in alpine/helm). A caller that knows the release's own list sets NEEDS_MIGRATION
# (promote-release.mjs, from its chart). One the tree names in a form not read here, or a tree of another version that
# names one, is refused rather than laid out without its hold. With none, the chart is as it always was.
if [ -z "${NEEDS_MIGRATION+x}" ]; then
  NEEDS_MIGRATION=""
  PKG_JSON="$ROOT/pkg/$PKG/package.json"
  if [ -f "$PKG_JSON" ] && grep -q '"dev\.rancher\.io/needs-migration"' "$PKG_JSON"; then
    [ "$(sed -n 's/^  "version":[[:space:]]*"\([^"]*\)".*$/\1/p' "$PKG_JSON" | head -n 1)" = "$V" ] \
      || { echo "refused: $PKG_JSON is not $V's, and it names dev.rancher.io/needs-migration: set NEEDS_MIGRATION to $V's ('' for none)" >&2; exit 1; }
    NEEDS_MIGRATION=$(sed -n 's/^[[:space:]]*"dev\.rancher\.io\/needs-migration":[[:space:]]*"\([^"]*\)".*$/\1/p' "$PKG_JSON")
    [ -n "$NEEDS_MIGRATION" ] || { echo "refused: $PKG_JSON names dev.rancher.io/needs-migration in a form this script cannot read" >&2; exit 1; }
  fi
fi
if [ -n "$NEEDS_MIGRATION" ]; then
  NEEDS_NAMES='^[a-z0-9-]+( *, *[a-z0-9-]+)*$'
  [[ $NEEDS_MIGRATION =~ $NEEDS_NAMES ]] \
    || { echo "refused: dev.rancher.io/needs-migration is not one line of migration names: $NEEDS_MIGRATION" >&2; exit 1; }
  [ "$(head -n 1 "$CHART/Chart.yaml")" = "annotations:" ] || { echo "the chart template's first line is not annotations:" >&2; exit 1; }
  {
    echo "annotations:"
    printf "  dev.rancher.io/needs-migration: '%s'\n" "$NEEDS_MIGRATION"
    tail -n +2 "$CHART/Chart.yaml"
  } > "$CHART/Chart.yaml.needs"
  mv "$CHART/Chart.yaml.needs" "$CHART/Chart.yaml"
fi
case "$REPO_URL" in
  https://*) [ -z "${CHART_README:-}" ] || cp "$CHART_README" "$CHART/README.md" ;;
esac
cp "$ROOT/scripts/chart-template/icon.svg" "$SITE/icon.svg"
mkdir -p "$SITE/assets/$PKG"
$HELM package "chart/$PKG" -d "site/assets/$PKG" >/dev/null

# An https site is one people outside this cluster install from (P2's R1): it gets nothing the personal-data guard
# finds in the tree, the built package or the chart archive, and it is refused where the guard cannot run. The
# in-cluster http repository is this cluster's own and is laid out as before. GUARD_TREE names the checkout whose
# tracked files are checked when <root> is a copy without git.
case "$REPO_URL" in
  https://*)
    command -v node >/dev/null || { echo "refused: $REPO_URL is an https site and node is not here to run scripts/publish-guard.mjs" >&2; exit 1; }
    node "$ROOT/scripts/publish-guard.mjs" --tree "${GUARD_TREE:-$ROOT}" --dist "$ROOT/dist-pkg/$PKG-$V" --allow-site "$REPO_URL" \
      --allow-site "$PLUGIN_URL" --archive "$SITE/assets/$PKG/$PKG-$V.tgz" ${DEFAULT_SKILLS_REPO:+--allow-value "$DEFAULT_SKILLS_REPO"} >&2 \
      ${ALLOW_IMAGE:+--allow-image "$ALLOW_IMAGE"} \
      || { rm -rf "${EXT:?}/$V" "$EXT/$V.tgz" "$SITE/assets/$PKG/$PKG-$V.tgz"; echo "refused: the publish guard found hits; $V is not laid out" >&2; exit 1; }
    ;;
esac

# Keep the newest KEEP versions.
versions=$(ls "$SITE/assets/$PKG" | sed -n "s/^$PKG-\(.*\)\.tgz$/\1/p" | sort -V)
drop=$(echo "$versions" | head -n -"$KEEP")
for old in $drop; do
  rm -rf "${EXT:?}/$old" "$EXT/$old.tgz" "$SITE/assets/$PKG/$PKG-$old.tgz"
done
# A plugin site of its own serves the bundles of the versions the index lists and no others: one a promotion left there
# without its chart (its catalog push refused) goes.
if [ "$PLUGIN" != "$SITE" ]; then
  kept=" $(ls "$SITE/assets/$PKG" | sed -n "s/^$PKG-\(.*\)\.tgz$/\1/p" | tr '\n' ' ')"
  for b in $(ls "$EXT" | sed 's/\.tgz$//' | sort -u); do
    case "$kept" in *" $b "*) ;; *) rm -rf "${EXT:?}/$b" "$EXT/$b.tgz" ;; esac
  done
  # GitHub Pages serves the files as they are when the site has a .nojekyll; without it Pages runs Jekyll over every
  # bundle, which drops any file whose name starts with `_` and slows each deploy.
  : > "$PLUGIN/.nojekyll"
fi

# The index, from what is there, with relative URLs (the ClusterRepo's URL is their base).
$HELM repo index "site/assets/$PKG" --url "assets/$PKG" >/dev/null
mv "$SITE/assets/$PKG/index.yaml" "$SITE/index.yaml"
listed=$(grep -c '^    version:' "$SITE/index.yaml" || true)
grep -q "^    version: $V$" "$SITE/index.yaml" || { echo "index.yaml does not list $V" >&2; exit 1; }
case "$REPO_URL" in
  https://*)
    node "$ROOT/scripts/publish-guard.mjs" --site "$SITE" --base "$REPO_URL" --allow-site "$REPO_URL" \
      --plugin-site "$PLUGIN" --plugin-base "$PLUGIN_URL" --allow-site "$PLUGIN_URL" ${DEFAULT_SKILLS_REPO:+--allow-value "$DEFAULT_SKILLS_REPO"} \
      ${LEGACY_PLUGIN_URL:+--legacy-plugin-base "$LEGACY_PLUGIN_URL" --allow-site "$LEGACY_PLUGIN_URL"} >&2 \
      || { echo "refused: the public site would serve what the publish guard refuses (a version laid out for another site? promote with --fresh); nothing is committed" >&2; exit 1; }
    ;;
esac
echo "index lists $listed version(s): $(ls "$SITE/assets/$PKG" | sed -n "s/^$PKG-\(.*\)\.tgz$/\1/p" | sort -V | tr '\n' ' ')"

# One commit, for the caller to force-push: the branch's history does not grow by ~32 MB a version.
git -C "$SITE" init -q
git -C "$SITE" checkout -q -b charts
git -C "$SITE" add -A
git -C "$SITE" -c user.name="${GIT_NAME:-}" -c user.email="${GIT_EMAIL:-}" commit -q -m "$PKG $V (keeps $KEEP versions)"
if [ "$PLUGIN" != "$SITE" ]; then
  git -C "$PLUGIN" init -q
  git -C "$PLUGIN" checkout -q -b plugin
  git -C "$PLUGIN" add -A
  git -C "$PLUGIN" -c user.name="${GIT_NAME:-}" -c user.email="${GIT_EMAIL:-}" commit -q -m "$PKG $V plugin bundles (keeps $KEEP versions)"
fi
