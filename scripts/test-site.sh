#!/bin/bash
# Build this tree as a numbered test version and install it on a TEST Rancher through the chart site that
# scripts/test-site.yaml puts there, the way a release is installed, without publishing anything (multi-user phase 1's
# P1.0, designs/multi-user/phase1-plan.md section 5). Nothing is pushed to GitHub, nothing is built on the owner's
# node and no webpack runs in a workspace pod: the build runs in the test Rancher's own pod.
#
#   scripts/test-site.sh <kubeconfig> https://<test rancher> setup            apply test-site.yaml there
#   scripts/test-site.sh <kubeconfig> https://<test rancher> <N> [options]    build and install 0.3.(10000+N)
#   scripts/test-site.sh <kubeconfig> https://<test rancher> <N> --dev-api    only put this tree's dev-api in, as 0.3.(10000+N)
#   scripts/test-site.sh <kubeconfig> https://<test rancher> --image          build the workspace image (P1.12a) there and
#                   import it into the test node's containerd under workspace-image.mjs's local name; nothing is pushed
#
#   --ref <rev>     ship the committed <rev> (git archive) rather than the working tree; the generator checks and the
#                   tests are skipped, since they read the working tree
#   --skip-tests    ship the working tree without running the suite first (the generator checks still run)
#   --publish-only  put the version on the chart site and wait for the ClusterRepo to list it, and install nothing: a
#                   newer release the installed page offers, or holds (multi-user R2 waits for Finish)
#   --use-image     name the workspace image --image imported (this tree's hash, under workspace-image.mjs's local name)
#                   as the release Job names a published one: WORKSPACE_IMAGE_RELEASED in the shipped copy only, after
#                   checking the node has it, so the workspace pods render the uid 1000 template (P1.12b)
#
#   <kubeconfig>    an administrator's kubeconfig for the test Rancher's local cluster
#   TEST_SITE_TOKEN a Rancher API token on the test Rancher for the install; the kubeconfig's own token otherwise
#   DEFAULT_SKILLS_REPO  owner/name for the chart's plugin metadata; what the installed Workbench names otherwise
#
# Plain three-part versions, 0.3.10000 and up: laterThan, compareVersions and RELEASE_INSTALL_VERSION take three numeric
# parts and nothing else, and the 10000 range outranks every real release, so each page's installers move to it.
#
# It refuses, before it changes anything:
#   - a Rancher address that is not https, and a chart site that is (an https site is a public one: release-site.sh
#     guards it as a publish, and nothing here publishes);
#   - a kubeconfig whose cluster's own server-url is not the address given, so the two cannot point at different
#     Ranchers;
#   - the owner's own Rancher: the target's server-url host may not be RANCHER_URL's (the environment's, or
#     ~/.rancher/env's) nor the server-url of the cluster this shell is in, nor may the target be that very cluster
#     (kube-system's uid); when neither address can be read it refuses rather than guess.
# It never runs publish-local.sh or install-local.sh, which publish and install for everyone.
set -euo pipefail

usage() { grep '^#   scripts/test-site.sh' "$0" | sed 's/^#   //' >&2; exit 2; }
refuse() { echo "test-site: refused: $*" >&2; exit 1; }
say() { echo "test-site: $(date -u +%T) $*" >&2; }

[ $# -ge 3 ] || usage
K=$1 URL=${2%/} WHAT=$3
shift 3
REF="" TESTS=1 DEVAPI=0 USE_IMAGE=0 PUBLISH_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) REF=${2:?--ref needs a revision}; shift 2 ;;
    --skip-tests) TESTS=0; shift ;;
    --use-image) USE_IMAGE=1; shift ;;
    --dev-api) DEVAPI=1; shift ;;
    --publish-only) PUBLISH_ONLY=1; shift ;;
    *) usage ;;
  esac
done

ROOT=$(cd "$(dirname "$0")/.." && pwd)
NS=wb-test-site
SITE_IP=10.43.200.81
CLUSTER_REPO=wb-test
REPO_URL=${REPO_URL:-http://$SITE_IP}
PKG=dev-extension
START=$(date +%s)

kc() { kubectl --kubeconfig "$K" "$@"; }
# The host of an address, lower-cased, without a port or a path.
host_of() { printf '%s' "$1" | sed -E 's#^[a-zA-Z]+://##; s#[/?].*$##; s#:[0-9]+$##' | tr 'A-Z' 'a-z'; }

# The addresses, and that the kubeconfig's Rancher is the one named.
case "$URL" in https://*) ;; *) refuse "the test Rancher's address must be https://, not '$URL'" ;; esac
case "$REPO_URL" in
  https://*) refuse "REPO_URL $REPO_URL is an https site, which is a public one; the test site is http://$SITE_IP" ;;
  http://*) ;;
  *) refuse "REPO_URL '$REPO_URL' is not an http:// address" ;;
esac
[ -r "$K" ] || refuse "no kubeconfig at $K"
TARGET=$(kc get settings.management.cattle.io server-url -o jsonpath='{.value}' 2>/dev/null) \
  || refuse "cannot read the server-url setting through $K"
[ "$(host_of "$TARGET")" = "$(host_of "$URL")" ] || refuse "$K's Rancher says its server-url is $TARGET, not $URL"

# The owner's own Rancher, by address and by cluster.
OWN_URL=${RANCHER_URL:-}
if [ -z "$OWN_URL" ] && [ -r "$HOME/.rancher/env" ]; then
  OWN_URL=$(. "$HOME/.rancher/env" >/dev/null 2>&1; printf '%s' "${RANCHER_URL:-}")
fi
HERE_URL=$(env -u KUBECONFIG kubectl get settings.management.cattle.io server-url -o jsonpath='{.value}' 2>/dev/null || true)
[ -n "$OWN_URL$HERE_URL" ] || refuse "cannot tell which Rancher is the owner's (no RANCHER_URL, no ~/.rancher/env, and this cluster's server-url cannot be read): set RANCHER_URL to it"
for own in "$OWN_URL" "$HERE_URL"; do
  [ -z "$own" ] || [ "$(host_of "$own")" != "$(host_of "$TARGET")" ] || refuse "$TARGET is the owner's own Rancher"
done
HERE_UID=$(env -u KUBECONFIG kubectl get namespace kube-system -o jsonpath='{.metadata.uid}' 2>/dev/null || true)
TARGET_UID=$(kc get namespace kube-system -o jsonpath='{.metadata.uid}')
[ -z "$HERE_UID" ] || [ "$HERE_UID" != "$TARGET_UID" ] || refuse "$K reaches the cluster this shell is in"

# The site's fixed address: in k3s's default service range, and free or already the site's.
[ "$(kc -n default get svc kubernetes -o jsonpath='{.spec.clusterIP}')" = 10.43.0.1 ] \
  || refuse "the test cluster's service range is not k3s's default 10.43.0.0/16, so $SITE_IP may not be in it"
holder=$(kc get svc -A -o jsonpath="{range .items[?(@.spec.clusterIP==\"$SITE_IP\")]}{.metadata.namespace}/{.metadata.name} {end}")
case "$holder" in ""|"$NS/test-site ") ;; *) refuse "$SITE_IP is already $holder" ;; esac

if [ "$WHAT" = --image ]; then
  # Built in a fresh pod of the image's own base every time: workspace-image.sh changes the container it runs in, and
  # refuses one it ran in before. The tarball lands on the site's hostPath, and `importer` imports it.
  kc -n "$NS" get deploy test-site >/dev/null 2>&1 || refuse "no test site on $URL yet: run '$0 $K $URL setup' first"
  kc -n "$NS" get deploy test-site -o jsonpath='{.spec.template.spec.containers[*].name}' | grep -qw importer \
    || refuse "the test site has no importer container yet: run '$0 $K $URL setup' again"
  read -r BASE LOCAL_REF < <(node --input-type=module -e '
    const m = await import(process.argv[1]);
    console.log(m.WORKSPACE_IMAGE_BASE, m.workspaceImageLocalRef(await m.workspaceImageHash()));
  ' "$ROOT/pkg/$PKG/workspace-image.mjs")
  say "shipping workspace-image.sh and workspace-image.mjs"
  tar -C "$ROOT" -cf - scripts/workspace-image.sh "pkg/$PKG/workspace-image.mjs" \
    | kc -n "$NS" exec -i deploy/test-site -c builder -- sh -c 'rm -rf /w/image/src && mkdir -p /w/image/src && tar -C /w/image/src -xf -'
  pod=image-build-$(date +%s)
  say "building $LOCAL_REF in pod $NS/$pod, from $BASE"
  kc apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata: { name: $pod, namespace: $NS, labels: { app: test-site-image } }
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  enableServiceLinks: false
  containers:
    - name: build
      image: $BASE
      command: ["sh", "-c", "/w/image/src/scripts/workspace-image.sh --tarball /w/image/workspace-image.tar.new && mv /w/image/workspace-image.tar.new /w/image/workspace-image.tar"]
      securityContext: { runAsUser: 0 }
      resources:
        requests: { cpu: "1", memory: 1Gi }
        limits: { cpu: "3", memory: 4Gi }
      volumeMounts: [{ name: w, mountPath: /w }]
  volumes:
    - name: w
      hostPath: { path: /var/lib/rancher/wb-test-site, type: Directory }
EOF
  phase=""
  for _ in $(seq 1 180); do
    phase=$(kc -n "$NS" get pod "$pod" -o jsonpath='{.status.phase}')
    case "$phase" in Succeeded|Failed) break ;; esac
    sleep 5
  done
  kc -n "$NS" logs "$pod" 2>&1 | tail -n 8 >&2 || true
  kc -n "$NS" delete pod "$pod" --wait=false >/dev/null
  [ "$phase" = Succeeded ] || refuse "the image build ended '$phase'"
  say "importing it into the node's containerd"
  CTR="ctr --address /run/k3s/containerd/containerd.sock -n k8s.io"
  images=$(kc -n "$NS" exec deploy/test-site -c importer -- sh -c "$CTR images import --platform linux/amd64 /w/image/workspace-image.tar >/dev/null && $CTR images ls -q") \
    || refuse "the import into the node's containerd failed"
  printf '%s\n' "$images" | grep -qxF "$LOCAL_REF" || refuse "the node's containerd does not list $LOCAL_REF after the import"
  say "the test node has $LOCAL_REF ($(( $(date +%s) - START )) s); nothing was pushed"
  exit 0
fi
if [ "$WHAT" = setup ]; then
  kc apply -f "$ROOT/scripts/test-site.yaml"
  kc -n "$NS" rollout status deploy/test-site --timeout=600s
  say "the site is up at http://$SITE_IP, ClusterRepo $CLUSTER_REPO"
  exit 0
fi
case "$WHAT" in ''|*[!0-9]*) usage ;; esac
[ "$WHAT" -le 9999 ] || refuse "N is 0 to 9999"
V=0.3.$((10000 + WHAT))
kc -n "$NS" get deploy test-site >/dev/null 2>&1 || refuse "no test site on $URL yet: run '$0 $K $URL setup' first"
# An installer leaves a service's ConfigMap alone when it is labeled the page's own version, whatever it holds, so a
# version already there (installed, or put in dev-api by --dev-api) would install a page whose services are not its own.
later() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }
for have in "$(kc -n cattle-ui-plugin-system get uiplugin "$PKG" -o jsonpath='{.spec.plugin.version}' 2>/dev/null || true)" \
  "$(kc -n dev-system get configmap dev-api -o jsonpath='{.metadata.labels.dev\.rancher\.io/version}' 2>/dev/null || true)"; do
  [ -z "$have" ] || later "$V" "$have" || refuse "$V is not later than $have, which $URL already has: pick a higher N"
done

# What is shipped: a committed revision as it is, or the working tree once its generated files are checked to match
# their sources (written by nobody here: each generator belongs to the builder who owns its source).
if [ -z "$REF" ]; then
  for gen in gen-dev-api gen-ext-api gen-ui-aggregator-api gen-seed; do
    (cd "$ROOT" && node "scripts/$gen.mjs" --check >/dev/null) || refuse "a generated file is stale: run node scripts/$gen.mjs (its owner)"
  done
  if [ "$TESTS" = 1 ] && [ "$DEVAPI" = 0 ]; then
    say "running the suite"
    (cd "$ROOT" && node --test --test-reporter=dot pkg/dev-extension/tests/*.test.mjs >/dev/null 2>&1) \
      || refuse "the suite fails: node --test pkg/dev-extension/tests/*.test.mjs (or --skip-tests, saying why)"
  fi
fi
git_() { git -c safe.directory='*' -C "$ROOT" "$@"; }
[ -z "$REF" ] || git_ rev-parse --verify -q "$REF^{commit}" >/dev/null || refuse "no commit $REF"

# The image the shipped copy names, by the hash of the description shipped (a --ref's own), and only one the node has:
# the pods would otherwise wait on a pull from a registry that never had it.
RELEASED=""
if [ "$USE_IMAGE" = 1 ]; then
  [ "$DEVAPI" = 0 ] || refuse "--use-image changes the page's templates, which --dev-api does not ship"
  desc=$ROOT/pkg/$PKG/workspace-image.mjs
  if [ -n "$REF" ]; then
    desc=$(mktemp --suffix=.mjs)
    git_ show "$REF:pkg/$PKG/workspace-image.mjs" > "$desc" || refuse "$REF has no workspace-image.mjs"
  fi
  RELEASED=$(node --input-type=module -e '
    const m = await import(process.argv[1]);
    console.log(m.workspaceImageLocalRef(await m.workspaceImageHash()));
  ' "$desc")
  [ -z "$REF" ] || rm -f "$desc"
  CTR="ctr --address /run/k3s/containerd/containerd.sock -n k8s.io"
  # Read whole before grep: under pipefail, grep -q leaving early fails the listing with SIGPIPE.
  images=$(kc -n "$NS" exec deploy/test-site -c importer -- sh -c "$CTR images ls -q") || refuse "cannot list the test node's images"
  printf '%s\n' "$images" | grep -qxF "$RELEASED" || refuse "the test node has no $RELEASED: run '$0 $K $URL --image' first"
  say "the shipped copy names $RELEASED"
fi

if [ "$DEVAPI" = 1 ]; then
  # dev-api alone, from the generated payload, with the next version on its ConfigMap so a page on the installed
  # version leaves it alone. A full build has to follow before a step is called done.
  say "dev-api only, as $V"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  patch=$tmp/patch.json src=$ROOT/pkg/$PKG/dev-api.generated.ts
  if [ -n "$REF" ]; then src=$tmp/dev-api.generated.ts; git_ show "$REF:pkg/$PKG/dev-api.generated.ts" > "$src"; fi
  node -e '
    const fs = require("fs");
    const [src, out, v] = process.argv.slice(1);
    const text = fs.readFileSync(src, "utf8");
    const take = (name) => {
      const at = text.indexOf(`export const ${ name } = `);
      if (at < 0) { throw new Error(`${ name } is not in ${ src }`); }
      const from = text.indexOf("\"", at);
      return JSON.parse(text.slice(from, text.indexOf("\";\n", from) + 1));
    };
    const data = { "server.mjs": take("DEV_API_LOADER"), "server.mjs.gz.b64": take("DEV_API_PAYLOAD"), version: v };
    fs.writeFileSync(out, JSON.stringify({ metadata: { labels: { "dev.rancher.io/version": v } }, data }));
  ' "$src" "$patch" "$V"
  kc -n dev-system patch configmap dev-api --type merge --patch-file "$patch" >/dev/null
  kc -n dev-system rollout restart deploy/dev-api >/dev/null
  kc -n dev-system rollout status deploy/dev-api --timeout=300s
  say "dev-api runs $V's payload ($(( $(date +%s) - START )) s)"
  exit 0
fi

# 1. The tree into the builder, keeping its node_modules so the next install starts warm.
say "shipping ${REF:-the working tree} as $V"
prepare='mkdir -p /w/src && find /w/src -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} + && tar -xzf - -C /w/src'
if [ -n "$REF" ]; then
  git_ archive --format=tar.gz "$REF" | kc -n "$NS" exec -i deploy/test-site -c builder -- sh -c "$prepare"
else
  # -c lists a tracked file the tree has deleted, which tar skips with a warning.
  (cd "$ROOT" && git_ ls-files -co --exclude-standard -z | tar --null -T - --ignore-failed-read -czf - 2>/dev/null) \
    | kc -n "$NS" exec -i deploy/test-site -c builder -- sh -c "$prepare"
fi

# 2. The version, the install and the build, in the release runner's image and as its Job builds on a cluster with the
# shared cache (RELEASE_FAST_BUILD: no fork-ts-checker, whose TypeScript crashes on this tree with "Debug Failure. No
# error for last overload signature", and webpack's cache kept between builds).
say "building $V"
kc -n "$NS" exec deploy/test-site -c builder -- sh -c "cd /w/src && export RELEASE_FAST_BUILD=1 RELEASE_WEBPACK_CACHE=/w/webpack \
  && node -e 'const f=\"pkg/$PKG/package.json\",p=require(\"./\"+f);p.version=\"$V\";require(\"fs\").writeFileSync(f,JSON.stringify(p,null,2)+\"\\n\")' \
  && { [ -z '$RELEASED' ] || { L=\"export const WORKSPACE_IMAGE_RELEASED = \" F=pkg/$PKG/workspace-image.mjs \
       && sed -i \"s#^\$L'[^']*';\\\$#\$L'$RELEASED';#\" \$F && grep -qxF \"\$L'$RELEASED';\" \$F \
       || { echo \"\$F does not name $RELEASED after it was written\"; exit 1; }; }; } \
  && YARN_CACHE_FOLDER=/w/yarn yarn install --frozen-lockfile --non-interactive --network-timeout 600000 >/w/install.log 2>&1 \
  || { tail -40 /w/install.log; exit 1; }; \
  rm -rf dist-pkg/$PKG-$V && yarn build-pkg $PKG >/w/build.log 2>&1 || { tail -60 /w/build.log; exit 1; }; \
  test -f dist-pkg/$PKG-$V/$PKG-$V.umd.min.js || { echo 'build-pkg wrote no $PKG-$V.umd.min.js'; tail -40 /w/build.log; exit 1; }"

# 3. The site, by release-site.sh as the runner lays it out. It commits the site as a new `charts` branch each time,
# which the runner's fresh checkout never already has: the last run's .git goes first.
say "laying out the site"
skills=${DEFAULT_SKILLS_REPO-$(kc -n cattle-ui-plugin-system get uiplugin "$PKG" -o jsonpath='{.spec.plugin.metadata.dev\.rancher\.io/default-skills-repo}' 2>/dev/null || true)}
kc -n "$NS" exec deploy/test-site -c helm -- sh -c "rm -rf /w/work/site/.git && cd /w/src \
  && PKG=$PKG REPO_URL=$REPO_URL KEEP=10 HELM=helm DEFAULT_SKILLS_REPO='$skills' \
     GIT_NAME='Workbench test site' GIT_EMAIL=test-site@wb-test-site.invalid bash scripts/release-site.sh /w/work /w/src $V"

# 4. Install it as the Extensions page does: the repository read again, then the same upgrade body the page sends.
TOKEN=${TEST_SITE_TOKEN:-$(kubectl --kubeconfig "$K" config view --raw --minify -o jsonpath='{.users[0].user.token}')}
[ -n "$TOKEN" ] || refuse "no Rancher token: set TEST_SITE_TOKEN or use a kubeconfig with a token"
api() { curl -sS --fail-with-body -H "Authorization: Bearer $TOKEN" "$@"; }
say "$CLUSTER_REPO reads the site again"
kc patch clusterrepo "$CLUSTER_REPO" --type merge -p "{\"spec\":{\"forceUpdate\":\"$(date -u +%FT%TZ)\"}}" >/dev/null
for _ in $(seq 60); do
  api "$URL/v1/catalog.cattle.io.clusterrepos/$CLUSTER_REPO?link=index" 2>/dev/null | grep -q "\"version\":\"$V\"" && break
  sleep 2
done
api "$URL/v1/catalog.cattle.io.clusterrepos/$CLUSTER_REPO?link=index" | grep -q "\"version\":\"$V\"" \
  || refuse "the ClusterRepo $CLUSTER_REPO does not list $V after a minute"
if [ "$PUBLISH_ONLY" = 1 ]; then
  say "$CLUSTER_REPO lists $V; nothing installed (--publish-only)"
  exit 0
fi
say "installing $V"
body=$(cd "$ROOT" && node -e "import('./pkg/$PKG/release-install.mjs').then((m) => process.stdout.write(m.releaseInstallUpgradeBody('$V', '$CLUSTER_REPO')))")
api -X POST -H 'Content-Type: application/json' "$URL/v1/catalog.cattle.io.clusterrepos/$CLUSTER_REPO?action=upgrade" -d "$body" >/dev/null
for _ in $(seq 150); do
  state=$(kc -n cattle-ui-plugin-system get uiplugin "$PKG" -o jsonpath='{.spec.plugin.version} {.status.cacheState}' 2>/dev/null || true)
  [ "$state" = "$V cached" ] && break
  sleep 4
done
[ "$state" = "$V cached" ] || refuse "the UIPlugin is '$state' ten minutes after the upgrade, not '$V cached'"
say "UIPlugin $PKG is $V and cached ($(( $(date +%s) - START )) s in all)"
say "now open $URL as an administrator so the page's installers run, and check dev-system/dev-api's version label"
