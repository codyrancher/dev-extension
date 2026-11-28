#!/bin/bash
# Install (or upgrade to) a published version from the in-cluster chart repository.
#
#   scripts/install-local.sh <version>
#
# Needs RANCHER (the Rancher's address, https://<host>), KUBECONFIG for its local cluster, and a
# Rancher API token in RANCHER_TOKEN_FILE (default /tmp/claude-1000/rtok).
#
# Waits until dev-extension-repo serves an index listing the version (read through Rancher's
# service proxy, since the repo is only on a cluster IP), refreshes the `dev-extension` ClusterRepo,
# and asks for the upgrade until the UIPlugin reports the version: an upgrade asked for before
# Rancher has the new index does nothing and says nothing.
set -uo pipefail

V=${1:?usage: RANCHER=https://<rancher host> install-local.sh <version>}
[ -n "${RANCHER:-}" ] || { echo "usage: RANCHER=https://<rancher host> install-local.sh <version>" >&2; exit 2; }
# The live cluster's kubeconfig unless one is given: ~/.kube/config here is stale, and a refresh
# sent to the wrong cluster fails without a word while the upgrade then finds no such version.
export KUBECONFIG=${KUBECONFIG:-/tmp/claude-1000/live.kubeconfig}
kubectl get clusterrepo dev-extension >/dev/null || { echo "no dev-extension ClusterRepo through $KUBECONFIG" >&2; exit 1; }
T=$(tr -d '\r\n' < "${RANCHER_TOKEN_FILE:-/tmp/claude-1000/rtok}")
INDEX="$RANCHER/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-extension-repo:80/proxy/index.yaml"

for i in $(seq 1 60); do
  curl -sf -H "Authorization: Bearer $T" "$INDEX" | grep -q "^    version: $V$" && break
  [ "$i" = 60 ] && { echo "dev-extension-repo never listed $V" >&2; exit 1; }
  sleep 5
done
echo "repo lists $V"

OUT=$(mktemp)
for attempt in 1 2 3 4 5 6; do
  kubectl patch clusterrepo dev-extension --type merge -p "{\"spec\":{\"forceUpdate\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}}" >/dev/null \
    || { echo "could not refresh the dev-extension ClusterRepo" >&2; exit 1; }
  sleep 8
  code=$(curl -s -o "$OUT" -w '%{http_code}' -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' \
    "$RANCHER/v1/catalog.cattle.io.clusterrepos/dev-extension?action=upgrade" \
    -d "{\"charts\":[{\"chartName\":\"dev-extension\",\"version\":\"$V\",\"releaseName\":\"dev-extension\",\"namespace\":\"cattle-ui-plugin-system\",\"annotations\":{\"catalog.cattle.io/ui-source-repo\":\"dev-extension\",\"catalog.cattle.io/ui-source-repo-type\":\"cluster\"},\"values\":{}}],\"namespace\":\"cattle-ui-plugin-system\",\"projectId\":\"\",\"wait\":true,\"timeout\":\"600s\"}")
  echo "upgrade attempt $attempt: HTTP $code"
  if [ "$code" = 201 ] || [ "$code" = 200 ]; then
    for j in $(seq 1 30); do
      got=$(kubectl get uiplugin -n cattle-ui-plugin-system dev-extension -o jsonpath='{.spec.plugin.version} {.status.cacheState}' 2>/dev/null)
      [ "${got%% *}" = "$V" ] && { echo "INSTALLED $got"; rm -f "$OUT"; exit 0; }
      sleep 10
    done
    echo "no $V after five minutes; asking again"
  else
    head -c 300 "$OUT"; echo
  fi
  sleep 10
done
rm -f "$OUT"
exit 1
