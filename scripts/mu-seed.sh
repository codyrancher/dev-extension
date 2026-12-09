#!/bin/bash
# The test bed and the seeds multi-user phase 1 is checked against on the TEST Rancher `multiuser`
# (designs/multi-user/phase1-plan-rev1.md, Edit 12). Each seed puts back, with made-up values, something the owner's
# own Rancher has and a fresh one does not, so a criterion can be seen NOT MET before a step and MET after it.
#
#   scripts/mu-seed.sh <admin kubeconfig> https://<test rancher> <what>
#
#   testbed    A (mu-a) an administrator; A's visit; A's workspace (MU_WS, lte-mu-a-ws1 by default: a leased name
#              takes the lte- prefix); a FAKE GitHub token in A's store; the workspace's namespace in A's project
#   s6         FAKE .env, gh hosts.yml, .kube/config and .git-credentials lines in A's tree, owned by uid 1000
#   s10        the four stale grants of inventory-workloads.md 2.2, every one bound to a ClusterRole with no rules
#   s14        FAKE agentToken, githubClientSecret, cloudCredentials and sourceToken in two AppInstances' values
#   s24        Deployment dev-system/mu-s24-figma mounting A's secret store, as figma-mcp mounts the owner's
#   s11        a firefox tool for A's workspace and the admin's lte-issue-16450 (NodePort today: S12 too; leased 90 min)
#   f20.1      a FAKE share build, share/dashboard/index.html, in A's tree
#   f23.2      a Rancher tool for A's workspace, so a tool password exists (about 3 GiB)
#   all        every seed above, after the test bed
#   check-s6   S6's check, read only: spec S6's grep and the kubeconfig, hosts.yml and .git-credentials checks
#   s7-probe   S7's check, read only: the inodes A's tree shares with other trees, and which uid 1000 can write
#   clean      takes every seed away again (the test bed stays)
#
# Everything it makes carries the label wb.test/seed=<criterion>, and every made-up value starts with FAKE (after a
# token's own prefix, as in ghp_FAKE-...), so nothing here is ever mistaken for a credential. Every write goes through
# scripts/test-site-env.sh's functions, which refuse anything but `multiuser`.
set -euo pipefail

[ $# -eq 3 ] || { sed -n '6,22p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=scripts/test-site-env.sh
. "$ROOT/scripts/test-site-env.sh" "$1" "$2"
WHAT=$3
WS=${MU_WS:-lte-mu-a-ws1}
A_ID=u-4xw7c
A_OWNER=local---$A_ID
TREES=/var/lib/rancher/dev-workspaces
# An image the test node already has (the test site's own), so no seed waits on a pull.
TOOLBOX=alpine/helm:3.16.3@sha256:ed9dfc49d43d034df3f9880eb777caf0183e5156508672478b80412c63f3db4f
LABEL=wb.test/seed

say() { echo "mu-seed: $*" >&2; }
# Read the whole answer before keeping part of it: with pipefail, `head` closing the pipe early fails the writer.
first() { awk 'NR == 1'; }
upto() { local s; s=$(cat); printf '%s\n' "${s:0:$1}"; }

# A pod on the test node with the trees' folder mounted, run to its end and removed. $1 the criterion, $2 the uid it
# runs as, $3 read-only (true|false), $4 the script.
node_pod() {
  local name="mu-seed-$1-$(date +%s)"
  mu -n wb-test-site apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $name
  namespace: wb-test-site
  labels: { $LABEL: "$1" }
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext: { runAsUser: $2, runAsGroup: $2 }
  containers:
    - name: run
      image: $TOOLBOX
      command: ["sh", "-c", $(printf '%s' "$4" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))')]
      volumeMounts: [{ name: trees, mountPath: /trees, readOnly: $3 }]
  volumes:
    - name: trees
      hostPath: { path: $TREES, type: Directory }
EOF
  mu -n wb-test-site wait --for=jsonpath='{.status.phase}'=Succeeded "pod/$name" --timeout=120s >/dev/null \
    || { mu -n wb-test-site logs "$name" >&2 || true; mu -n wb-test-site delete pod "$name" --wait=false >/dev/null; return 1; }
  mu -n wb-test-site logs "$name"
  mu -n wb-test-site delete pod "$name" --wait=false >/dev/null
}

testbed() {
  say "A becomes an administrator"
  if ! mu get globalrolebindings -o jsonpath='{range .items[*]}{.userName} {.globalRoleName}{"\n"}{end}' | grep -qx "$A_ID admin"; then
    mu_rancher mu-d POST /v3/globalrolebindings "{\"globalRoleId\":\"admin\",\"userId\":\"$A_ID\"}" | first
  fi
  say "A visits Workbench once"
  node /workspace/designs/multi-user/tools/test-site-visit.mjs --kubeconfig "$MU_K" --url "$MU_TR" --user mu-a --wait 20 >&2
  say "A makes the workspace (the request createWorkspaceTool sends)"
  if ! mu get ns "dev-$WS" >/dev/null 2>&1; then
    mu_api mu-a POST /workspaces "{\"name\":\"${WS#lte-}\",\"cluster\":\"local\"}" | upto 400
    echo
  fi
  say "A saves a FAKE GitHub token on Settings (secretstores/$A_OWNER, as saveSecrets does)"
  local group version
  read -r group version < <(mu get apiservices -o jsonpath='{range .items[?(@.spec.service.name=="ui-aggregator-api")]}{.spec.group} {.spec.version}{"\n"}{end}' | first)
  MU_CONTENT_TYPE=application/merge-patch+json mu_rancher mu-a PATCH \
    "/k8s/clusters/local/apis/$group/$version/namespaces/dev-system/secretstores/$A_OWNER" \
    "{\"data\":{\"GH_TOKEN\":\"$(printf 'ghp_FAKE-testbed-github' | base64 -w0)\"}}" | first
  say "the workspace's namespace into A's project (B is its project-member)"
  mu wait --for=jsonpath='{.status.phase}'=Active "ns/dev-$WS" --timeout=120s >/dev/null
  mu annotate --overwrite ns "dev-$WS" field.cattle.io/projectId=local:p-jdtgq >/dev/null
  mu label --overwrite ns "dev-$WS" "$LABEL=s21" >/dev/null
  say "the node's ptrace_scope (1 on the owner's node): $(mu -n wb-test-site exec deploy/test-site -c builder -- cat /proc/sys/kernel/yama/ptrace_scope)"
}

s6() {
  node_pod s6 1000 false "set -e
T=/trees/$WS
test -d \$T
grep -q FAKE \$T/.env 2>/dev/null || printf '%s\n' '# $LABEL=s6' 'RANCHER_TOKEN=kubeconfig-u-fake:FAKE-s6-rancher' 'GH_TOKEN=ghp_FAKE-s6-github' >> \$T/.env
mkdir -p \$T/.home/.config/gh \$T/.kube
[ -e \$T/.home/.config/gh/hosts.yml ] || printf '%s\n' '# $LABEL=s6' 'github.com:' '    oauth_token: gho_FAKE-s6-gh' '    user: FAKE-s6' > \$T/.home/.config/gh/hosts.yml
[ -e \$T/.kube/config ] || printf '%s\n' '# $LABEL=s6' 'apiVersion: v1' 'users:' '- name: FAKE-s6' '  user:' '    token: kubeconfig-u-fake:FAKE-s6-kube' > \$T/.kube/config
grep -q FAKE \$T/.git-credentials 2>/dev/null || printf '%s\n' 'https://FAKE-s6:FAKE-s6-password@github.com' >> \$T/.git-credentials
chmod 600 \$T/.env \$T/.home/.config/gh/hosts.yml \$T/.kube/config \$T/.git-credentials
ls -ln \$T/.env \$T/.home/.config/gh/hosts.yml \$T/.kube/config \$T/.git-credentials | awk '{print \$3\":\"\$4, \$1, \$9}'"
}

check_s6() {
  node_pod check-s6 0 true "cd /trees
echo '# .env with a token line (spec S6):'; grep -rlsE '^(export )?(RANCHER_TOKEN|GH_TOKEN|GITHUB_TOKEN)=.+' /trees/*/.env || true
echo '# .kube/config holding token:'; for f in \$(find /trees -maxdepth 4 -path '*/.kube/config' 2>/dev/null); do grep -qs 'token:' \$f && echo \$f; done
echo '# hosts.yml holding oauth_token:'; for f in \$(find /trees -maxdepth 6 -name hosts.yml -path '*/gh/*' 2>/dev/null); do grep -qs oauth_token \$f && echo \$f; done
echo '# .git-credentials with a line:'; for f in \$(find /trees -maxdepth 3 -name .git-credentials 2>/dev/null); do [ -s \$f ] && echo \$f; done
true"
}

# S7, read only: every regular file in A's tree with more than one link, by inode, against the other trees, and how
# many of the shared ones uid 1000 can write (owned by 1000 with u+w, or o+w).
s7_probe() {
  local script
  script=$(cat <<'S7'
find /trees -xdev -type f -links +1 -exec stat -c '%i %u %a %n' {} + 2>/dev/null | awk -v a="$A_TREE" '
  { split($4, p, "/"); t = p[3]; k = $1
    if (index(" " trees[k] " ", " " t " ") == 0) trees[k] = trees[k] " " t
    if (t == a) { inA[k] = 1; at[k] = $4; m = $3; if (($2 == 1000 && substr(m, length(m) - 2, 1) ~ /[2367]/) || substr(m, length(m), 1) ~ /[2367]/) wr[k] = 1 } }
  END { shared = 0; w = 0
    for (k in inA) { n = split(trees[k], x, " "); if (n > 1) { shared++; if (k in wr) w++; for (i = 1; i <= n; i++) if (x[i] != a) with[x[i]]++ } }
    printf "inodes in %s shared with another tree: %d (%d writable by uid 1000)\n", a, shared, w
    for (t in with) printf "  shared with %s: %d\n", t, with[t]
    # The few that another tree holds besides the cache, by path: what a relink of node_modules leaves behind.
    e = 0
    for (k in inA) { n = split(trees[k], x, " "); o = ""; for (i = 1; i <= n; i++) if (x[i] != a && x[i] != ".shared") o = o " " x[i]
      if (o != "" && e < 5) { e++; printf "  e.g. %s (%s), also in%s\n", at[k], (k in wr) ? "writable by uid 1000" : "not writable by uid 1000", o } } }'
S7
)
  node_pod s7 0 true "A_TREE=$WS; $script"
}

s10() {
  mu apply -f - >/dev/null <<EOF
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: mu-s10-empty, labels: { $LABEL: s10 } }
rules: []
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: creds-dev-global-terminal-barn, namespace: dev-system, labels: { $LABEL: s10 } }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: mu-s10-empty }
subjects: [{ kind: ServiceAccount, name: dev-global-terminal, namespace: barn }]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: creds-dev-global-terminal-extension-studio, namespace: dev-system, labels: { $LABEL: s10 } }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: mu-s10-empty }
subjects: [{ kind: ServiceAccount, name: dev-global-terminal, namespace: extension-studio }]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: creds-dev-workspace-dev-mu-gone, namespace: dev-system, labels: { $LABEL: s10 } }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: mu-s10-empty }
subjects: [{ kind: ServiceAccount, name: dev-workspace, namespace: dev-mu-gone }]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: dev-global-terminal, labels: { $LABEL: s10 } }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: mu-s10-empty }
subjects: [{ kind: ServiceAccount, name: dev-global-terminal, namespace: barn }]
EOF
  mu -n dev-system get rolebinding -l "$LABEL=s10" -o name
  mu get clusterrolebinding -l "$LABEL=s10" -o name
}

s14() {
  mu -n "$(mu get appinstances -A -o jsonpath='{range .items[?(@.metadata.name=="lte-issue-16450")]}{.metadata.namespace}{end}')" \
    patch appinstance lte-issue-16450 --type merge \
    -p "{\"metadata\":{\"labels\":{\"$LABEL\":\"s14\"}},\"spec\":{\"values\":{\"agentToken\":\"FAKE-s14-agent\",\"githubClientSecret\":\"FAKE-s14-client-secret\",\"cloudCredentials\":\"FAKE-s14-cloud\"}}}"
  mu -n "$(mu get appinstances -A -o jsonpath='{range .items[?(@.metadata.name=="lte-issue-19954")]}{.metadata.namespace}{end}')" \
    patch appinstance lte-issue-19954 --type merge \
    -p "{\"metadata\":{\"labels\":{\"$LABEL\":\"s14\"}},\"spec\":{\"values\":{\"sourceToken\":\"FAKE-s14-source\"}}}"
  mu get pods -n dev-lte-issue-16450 -o jsonpath='{range .items[*]}{.metadata.name} started {.status.startTime}{"\n"}{end}'
  mu get pods -n dev-lte-issue-19954 -o jsonpath='{range .items[*]}{.metadata.name} started {.status.startTime}{"\n"}{end}'
}

s24() {
  mu -n dev-system get secret "dev-secrets-$A_OWNER" -o name >/dev/null \
    || { say "A's store dev-secrets-$A_OWNER is not there yet: run testbed first"; return 1; }
  mu apply -f - >/dev/null <<EOF
apiVersion: apps/v1
kind: Deployment
metadata: { name: mu-s24-figma, namespace: dev-system, labels: { $LABEL: s24 } }
spec:
  replicas: 1
  selector: { matchLabels: { app: mu-s24-figma } }
  template:
    metadata: { labels: { app: mu-s24-figma, $LABEL: s24 } }
    spec:
      automountServiceAccountToken: false
      containers:
        - name: sleep
          image: $TOOLBOX
          command: ["sleep", "infinity"]
          volumeMounts: [{ name: store, mountPath: /store, readOnly: true }]
      volumes:
        - name: store
          secret: { secretName: dev-secrets-$A_OWNER }
EOF
  mu -n dev-system rollout status deploy/mu-s24-figma --timeout=120s
}

# MU_SEED_AS=admin makes every tool's request the test admin's (test-site-env.sh), for when the owner's cluster, which
# holds the test users' passwords, cannot be read.
tool() {
  local user=${MU_SEED_AS:-$1} ws=$2 kind=$3 seed=$4
  mu_api "$user" POST "/tools/$ws/$kind" '{}' | upto 300
  echo
  mu label --overwrite ns "dev-$ws-$kind" "$LABEL=$seed" >/dev/null 2>&1 || say "dev-$ws-$kind is not there yet; label it when it is"
}

# The firefox tool as dev-api renders it, from the App's own templates and with dev-api's substitution, for the
# objects its POST did not get to. On 0.3.891 that POST makes the namespace and the ConfigMap and then fails: a
# template string that is only `${bidiPort}` takes the value's own type, so BIDI_LISTEN reaches the apiserver as the
# number 9223 (400). The one change here is that env value, quoted; every other object is what the tool would be.
firefox_rest() {
  local ws=$1 ns="dev-$1-firefox"
  mu get apps.appsplus.io lte-firefox -o json | WS="$ws" NS="$ns" node -e '
let s = ""; process.stdin.on("data", (d) => s += d).on("end", () => {
  const app = JSON.parse(s);
  const values = { ...app.spec.values, workspace: process.env.WS, namespace: process.env.NS, install: `${ process.env.WS }-firefox`, app: "lte-firefox", instance: `${ process.env.WS }-firefox` };
  const sub = (n) => typeof n === "string" ? (/^\$\{(\w+)\}$/.test(n) && n.slice(2, -1) in values ? values[n.slice(2, -1)] : n.replace(/\$\{(\w+)\}/g, (a, k) => k in values ? String(values[k]) : a))
    : Array.isArray(n) ? n.map(sub) : n && typeof n === "object" ? Object.fromEntries(Object.entries(n).map(([k, v]) => [sub(k), sub(v)])) : n;
  const items = app.spec.templates.map((t) => sub(JSON.parse(t.content))).filter((o) => o.kind === "Deployment" || o.kind === "Service");
  for (const o of items) {
    o.metadata.labels = { ...(o.metadata.labels || {}), "wb.test/seed": "s11" };
    for (const c of o.spec?.template?.spec?.containers || []) {
      for (const e of c.env || []) { e.value = e.value === undefined ? e.value : String(e.value); }
    }
  }
  process.stdout.write(JSON.stringify({ apiVersion: "v1", kind: "List", items }));
});' | mu apply -f -
}

s11() {
  tool mu-a "$WS" firefox s11
  firefox_rest "$WS"
  tool mu-d lte-issue-16450 firefox s11
  firefox_rest lte-issue-16450
  mu -n "dev-$WS-firefox" rollout status "deploy/dev-$WS-firefox" --timeout=600s
  mu -n dev-lte-issue-16450-firefox rollout status deploy/dev-lte-issue-16450-firefox --timeout=600s
}

f20_1() {
  node_pod f20-1 1000 false "set -e
mkdir -p /trees/$WS/share/dashboard
{ printf '%s\\n' '<!-- FAKE-f20.1 $LABEL=f20.1 -->'; head -c 1000 /dev/zero | tr '\\0' F; } > /trees/$WS/share/dashboard/index.html
ls -ln /trees/$WS/share/dashboard/index.html | awk '{print \$3\":\"\$4, \$5, \$9}'"
}

f23_2() { tool mu-a "$WS" rancher f23.2; }

clean() {
  say "files in A's tree"
  node_pod clean 1000 false "T=/trees/$WS
for f in \$T/.env \$T/.git-credentials; do [ -f \$f ] && { grep -v -e FAKE -e '$LABEL' \$f > \$f.mu || true; mv \$f.mu \$f; [ -s \$f ] || rm -f \$f; }; done
for f in \$T/.home/.config/gh/hosts.yml \$T/.kube/config; do grep -qs '$LABEL=s6' \$f && rm -f \$f; done
grep -qs FAKE-f20.1 \$T/share/dashboard/index.html && rm -rf \$T/share/dashboard
echo cleaned" || true
  say "grants, the store mount"
  mu -n dev-system delete rolebinding -l "$LABEL=s10" --ignore-not-found
  mu delete clusterrolebinding -l "$LABEL=s10" --ignore-not-found
  mu delete clusterrole -l "$LABEL=s10" --ignore-not-found
  mu -n dev-system delete deploy -l "$LABEL=s24" --ignore-not-found
  say "AppInstance values"
  for ai in lte-issue-16450 lte-issue-19954; do
    ns=$(mu get appinstances -A -o jsonpath="{range .items[?(@.metadata.name==\"$ai\")]}{.metadata.namespace}{end}")
    mu -n "$ns" patch appinstance "$ai" --type merge \
      -p "{\"metadata\":{\"labels\":{\"$LABEL\":null}},\"spec\":{\"values\":{\"agentToken\":null,\"githubClientSecret\":null,\"cloudCredentials\":null,\"sourceToken\":null}}}" >/dev/null || true
  done
  say "tools"
  for t in "mu-a $WS firefox" "mu-d lte-issue-16450 firefox" "mu-a $WS rancher"; do
    set -- $t
    mu_api "$1" DELETE "/tools/$2/$3" | first
  done
}

case "$WHAT" in
  testbed) testbed ;;
  s6) s6 ;;
  check-s6) check_s6 ;;
  s7-probe) s7_probe ;;
  s10) s10 ;;
  s14) s14 ;;
  s24) s24 ;;
  s11|s12) s11 ;;
  f20.1) f20_1 ;;
  f23.2) f23_2 ;;
  all) s6; s10; s14; s24; s11; f20_1; f23_2 ;;
  clean) clean ;;
  *) echo "mu-seed: no such seed '$WHAT'" >&2; exit 2 ;;
esac
