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
# Phase 2 (designs/multi-user/phase2-plan.md 5.2), each part made once and left alone when it is already there:
#   p2         before R1, on phase 1's last build: D's (DEV_SECRET_OWNER, B's store, the settings, the cluster
#              defaults), then A's through Workbench's routes (notes, conversations, automations, the Assistant, a
#              review, a Jira triage and change, a Dependabot verdict, a Confluence token, preferences)
#   p2-c       after Finish on R1: C's store (a Jira token only), preferences, an automation sharing A's trigger, two
#              stopped workspaces, and C's asks ledger at the cap
#   p2-c-confluence  after F24.4 is checked: C's Confluence token
#   p2-env     DEV_SECRET_OWNER alone, as p2 sets it: again on R1 after R2 deleted it (the R2 plan's second round)
#   p2-show    read only: what of the above is there, by count and name, never a value
#
# Phase 3 (designs/multi-user/phase3-plan.md 5.1 and 5.2), on phase 2's R2 with Finish applied, made once each:
#   p3         each person's FAKE git name, email and attribution (F25.3); A's FAKE Figma key, and a Confluence token
#              for A only, C's taken out (F32); a note each for A and C (F33.2); a model in A's defaults only (F36.1);
#              FAKE Claude logins, A's in A's local file and C's kept for F27.1; FAKE transcript and session files in
#              A's home (F26.5); A's FAKE plan-usage reading (F15.2)
#   p3-bind-b  decision 16, test only: B bound to Workbench's five aggregator ClusterRoles (5.1 step 5)
#   p3-demote-c  C's administrator binding (labeled wb.test/role=phase2) taken away, and C bound as B is (step 6)
#   p3-restore-c C's test-only bindings taken away, and C an administrator again (labeled wb.test/role=phase2)
#   p3-unbind-b  B's test-only bindings taken away, once phase 3's checks and captures are done
#   p3-show    read only: what of the above is there, by name, and who is bound to what
#
# Everything it makes carries the label wb.test/seed=<criterion>, and every made-up value starts with FAKE (after a
# token's own prefix, as in ghp_FAKE-...), so nothing here is ever mistaken for a credential. Every write goes through
# scripts/test-site-env.sh's functions, which refuse anything but `multiuser`.
set -euo pipefail

[ $# -eq 3 ] || { sed -n '6,/^set -euo pipefail/p' "$0" | sed '$d; s/^# \{0,1\}//' >&2; exit 2; }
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

# ── Phase 2 (designs/multi-user/phase2-plan.md 5.2) ───────────────────────────────────────────────────────────────
B_OWNER=local---u-g2f2f
C_ID=u-hfxl7
C_OWNER=local---$C_ID
DEV=http://dev-api.dev-system.svc:8080

# One dev-api route as a user, through the aggregator: the status to stderr and the body to stdout, failing unless 2xx.
call() {
  local out code
  out=$(mu_api "$@") || return 1
  code=$(printf '%s\n' "$out" | first)
  say "  $1 $2 ${3%%\?*}: $code"
  printf '%s\n' "$out" | tail -n +2
  case "$code" in 2*) ;; *) return 1 ;; esac
}
# A value out of the JSON on stdin, by an expression over `j`: strings bare, anything else as JSON, nothing for null.
jf() {
  node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const v=new Function("j",`return (${process.argv[1]})`)(JSON.parse(s||"null"));process.stdout.write(v==null?"":typeof v==="string"?v:JSON.stringify(v))})' "$1"
}
# The same, for a value built from the shell's own arguments: `json '<expression over a>' args...`.
json() { node -e 'const a=process.argv.slice(2);process.stdout.write(JSON.stringify(new Function("a",`return (${process.argv[1]})`)(a)))' "$@"; }
# By hand or on a pull request comment in a FAKE repository: A's script and C's share it (F29.3). With FAKE tokens no
# such event comes from GitHub; the check runs one from the events log.
P2_TRIGGERS='[{"type":"manual"},{"type":"event","event":{"source":"github","names":["pr.commented"],"repos":["FAKE-p2-org/FAKE-dashboard"]}}]'
# An automation's definition, made once, as dev-api's PUT /automations/<name> writes it (automation-writes.mjs's own
# automationWriteBody, writer `<user id>`). Not through the route: it commits the definition to the skills repository
# on GitHub before it writes, which no FAKE token can do, and which must not reach a real repository from here.
automation() {
  local who=$1 name=$2 def=$3
  mu -n dev-system get configmap "dev-agent-$name" >/dev/null 2>&1 && return 0
  say "  dev-system/dev-agent-$name, written by $who"
  node --input-type=module -e '
const [file, name, who, label, def] = process.argv.slice(1);
const { automationWriteBody } = await import(file);
const { body } = automationWriteBody(null, { ...JSON.parse(def), name }, { namespace: "dev-system", name, who, now: new Date().toISOString() });
body.metadata.labels[label] = "p2";
process.stdout.write(JSON.stringify(body));' "$ROOT/pkg/dev-extension/dev-api/automation-writes.mjs" "$name" "$who" "$LABEL" "$def" \
    | mu apply -f - >/dev/null
}
# A key of a person's store through the aggregator's store write, as Settings saves one: a merge patch made as them.
store_key() {
  local user=$1 owner=$2 key=$3 value=$4 group version
  read -r group version < <(mu get apiservices -o jsonpath='{range .items[?(@.spec.service.name=="ui-aggregator-api")]}{.spec.group} {.spec.version}{"\n"}{end}' | first)
  MU_CONTENT_TYPE=application/merge-patch+json mu_rancher "$user" PATCH \
    "/k8s/clusters/local/apis/$group/$version/namespaces/dev-system/secretstores/$owner" \
    "{\"data\":{\"$key\":\"$(printf '%s' "$value" | base64 -w0)\"}}" | first
}
# Whether a store Secret holds a key, without reading its value.
store_has() { mu -n dev-system get secret "$1" -o go-template="{{if index .data \"$2\"}}yes{{end}}" 2>/dev/null; }

# Phase 3's seeds sit here, before phase 2's, so phase 2's part (from p2_d to the dispatch) is what it was; they use
# the helpers above.
# ── Phase 3 (designs/multi-user/phase3-plan.md 5.1 and 5.2) ───────────────────────────────────────────────────────────────
B_ID=u-g2f2f
# Decision 16: the five ClusterRoles ui-aggregator-install.mjs makes and binds to no one, which phase 5 binds in
# Workbench's own role. Here B, and C while demoted, are bound to them on the test Rancher only; it never ships.
P3_ROLES="workspace-scale workspace-readers devapis-writers kube-writers streams"
P3_ROLE=wb.test/role

# Whether a person's own store (dev-u-<id>/secrets, phase 2's) holds a key, without reading its value.
own_has() { mu -n "dev-u-$1" get secret secrets -o go-template="{{if index .data \"$2\"}}yes{{end}}" 2>/dev/null; }

# Keys of a person's own store, as Settings saves them: PATCH /me/secrets as them.
p3_keys() {
  call "$1" PATCH /me/secrets "{\"data\":$2}" | jf 'j.changed' >&2
  echo >&2
}

# A user's test-only bindings, one ClusterRoleBinding per role, labeled so p3-show and the unbinds find them.
p3_bind() {
  local id=$1 r
  for r in $P3_ROLES; do
    mu apply -f - >/dev/null <<EOF
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: wb-test-p3-$id-$r
  labels: { $LABEL: p3-bind, $P3_ROLE: p3-test-only, wb.test/user: $id }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: ui-aggregator-api-$r }
subjects: [{ apiGroup: rbac.authorization.k8s.io, kind: User, name: $id }]
EOF
  done
  say "  $id: $(mu get clusterrolebindings -l "$P3_ROLE=p3-test-only,wb.test/user=$id" -o name | wc -l) test-only bindings"
}
p3_unbind() {
  mu delete clusterrolebindings -l "$P3_ROLE=p3-test-only,wb.test/user=$1" --ignore-not-found >/dev/null
  say "  $1: $(mu get clusterrolebindings -l "$P3_ROLE=p3-test-only,wb.test/user=$1" -o name | wc -l) test-only bindings left"
}
# What the apiserver says a user may do, by SubjectAccessReview: `kubectl auth can-i --as` through Rancher's proxy
# answers for the kubeconfig's own administrator. An administrator's `*` on `*`, and one verb of each of the five roles.
p3_sar() {
  local id=$1 verb=$2 resource=$3 sub=${4:-} ns=${5:-} group=${6:-}
  json '({ apiVersion: "authorization.k8s.io/v1", kind: "SubjectAccessReview", spec: { user: a[0], groups: ["system:authenticated", "system:cattle:authenticated"],
    resourceAttributes: { verb: a[1], resource: a[2], subresource: a[3], namespace: a[4], group: a[5] } } })' "$id" "$verb" "$resource" "$sub" "$ns" "$group" \
    | mu create -f - -o jsonpath='{.status.allowed}' | sed 's/^true$/yes/; s/^false$/no/; s/^$/no/'
}
p3_can() {
  local id=$1 group
  group=$(mu get apiservices -o jsonpath='{range .items[?(@.spec.service.name=="ui-aggregator-api")]}{.spec.group}{"\n"}{end}' | first)
  echo "  $id: * on * $(p3_sar "$id" '*' '*' '' '' '*')," \
    "get streams/proxy $(p3_sar "$id" get streams proxy dev-system "$group")," \
    "create devapis/proxy $(p3_sar "$id" create devapis proxy dev-system "$group")," \
    "list workspaces $(p3_sar "$id" list workspaces '' '' "$group")," \
    "patch workspaces/scale $(p3_sar "$id" patch workspaces scale '' "$group")," \
    "update agentcredentials $(p3_sar "$id" update agentcredentials '' dev-system "$group")"
}
# Until the apiserver says `want` (yes or no) to `*` on `*` for a user: Rancher makes and takes away an administrator's
# ClusterRoleBinding a moment after its GlobalRoleBinding.
p3_admin_until() {
  local id=$1 want=$2 i
  for i in $(seq 60); do
    [ "$(p3_sar "$id" '*' '*' '' '' '*')" = "$want" ] && return 0
    sleep 2
  done
  say "  $id: * on * is still not '$want' after 120 s"
  return 1
}

p3_bind_b() {
  say "B bound to Workbench's five aggregator ClusterRoles, test only (decision 16, 5.1 step 5)"
  p3_bind "$B_ID"
  p3_can "$B_ID" >&2
}
p3_unbind_b() {
  say "B's test-only bindings taken away (5.1 step 6, once phase 3's checks and captures are done)"
  p3_unbind "$B_ID"
  p3_can "$B_ID" >&2
}
p3_demote_c() {
  local g
  say "C demoted: C's administrator binding (labeled $P3_ROLE=phase2) taken away, then C bound as B is (5.1 step 6)"
  for g in $(mu get globalrolebindings -l "$P3_ROLE=phase2" -o jsonpath="{range .items[?(@.userName==\"$C_ID\")]}{.metadata.name}{\"\\n\"}{end}"); do
    [ "$(mu get globalrolebinding "$g" -o jsonpath='{.globalRoleName}')" = admin ] || continue
    mu delete globalrolebinding "$g" >/dev/null
    say "  deleted GlobalRoleBinding $g (admin, $C_ID)"
  done
  p3_admin_until "$C_ID" no
  p3_bind "$C_ID"
  p3_can "$C_ID" >&2
}
p3_restore_c() {
  local made name
  say "C restored: C's test-only bindings taken away, and C an administrator again (labeled $P3_ROLE=phase2)"
  p3_unbind "$C_ID"
  if [ -z "$(mu get globalrolebindings -o jsonpath="{range .items[?(@.userName==\"$C_ID\")]}{.globalRoleName}{\"\\n\"}{end}" | grep -x admin)" ]; then
    # Through Rancher's API, as testbed makes A one, so Rancher records who made it.
    made=$(mu_rancher mu-d POST /v3/globalrolebindings "{\"globalRoleId\":\"admin\",\"userId\":\"$C_ID\"}")
    name=$(printf '%s\n' "$made" | tail -n +2 | jf 'j.id')
    [ -n "$name" ] || { say "  Rancher answered $(printf '%s\n' "$made" | first) to the GlobalRoleBinding"; return 1; }
    mu label --overwrite globalrolebinding "$name" "$P3_ROLE=phase2" >/dev/null
    say "  made GlobalRoleBinding $name (admin, $C_ID), labeled $P3_ROLE=phase2"
  fi
  p3_admin_until "$C_ID" yes
  p3_can "$C_ID" >&2
}

# A FAKE Claude login: the shape the CLI keeps in .claude/.credentials.json, so the plumbing that moves one has
# something to move. Its tokens sign nothing in.
p3_login() {
  json '({ claudeAiOauth: { accessToken: `sk-ant-oat01-FAKE-p3-${ a[0] }`, refreshToken: `sk-ant-ort01-FAKE-p3-${ a[0] }`,
    expiresAt: Date.now() + 365 * 86400000, scopes: ["user:inference", "user:profile"], subscriptionType: "FAKE" } })' "$1"
}

p3() {
  local u title notes have
  say "git name, email and attribution in A's, B's and C's stores (F25.3). Attribution is 'none' or not, so A's is"
  say "  'none' and B's and C's 'credit', and the names and emails tell all three apart"
  [ "$(own_has "$A_ID" GIT_NAME)" = yes ] || p3_keys mu-a '{"GIT_NAME":"FAKE-p3 Test A","GIT_EMAIL":"fake-p3-a@example.invalid","AGENT_ATTRIBUTION":"none"}'
  [ "$(own_has "$C_ID" GIT_NAME)" = yes ] || p3_keys mu-c '{"GIT_NAME":"FAKE-p3 Test C","GIT_EMAIL":"fake-p3-c@example.invalid","AGENT_ATTRIBUTION":"credit"}'
  # B reaches no Workbench route without p3-bind-b, so B's keys are written where PATCH /me/secrets writes them.
  if [ "$(own_has "$B_ID" GIT_NAME)" != yes ]; then
    mu -n "dev-u-$B_ID" get secret secrets >/dev/null || { say "  B has no own store (dev-u-$B_ID/secrets): Finish first"; return 1; }
    mu -n "dev-u-$B_ID" patch secret secrets --type merge -p "$(json '({ metadata: { annotations: { [a[0]]: "GIT_NAME,GIT_EMAIL,AGENT_ATTRIBUTION" } },
      stringData: { GIT_NAME: "FAKE-p3 Test B", GIT_EMAIL: "fake-p3-b@example.invalid", AGENT_ATTRIBUTION: "credit" } })' "$LABEL-p3")" >/dev/null
    say "  B's three keys, in dev-u-$B_ID/secrets"
  fi

  say "A's FAKE Figma key (F32.1) and A's Confluence token (F32.2); C keeps neither"
  [ "$(own_has "$A_ID" FIGMA_API_KEY)" = yes ] || p3_keys mu-a '{"FIGMA_API_KEY":"figd_FAKE-p3-a"}'
  [ "$(own_has "$A_ID" CONFLUENCE_TOKEN)" = yes ] || p3_keys mu-a '{"CONFLUENCE_TOKEN":"FAKE-p3-a-confluence"}'
  have=$(for u in FIGMA_API_KEY CONFLUENCE_TOKEN; do [ "$(own_has "$C_ID" "$u")" = yes ] && printf '"%s":null,' "$u"; done)
  [ -z "$have" ] || p3_keys mu-c "{${have%,}}"

  say "a note each for A and C, titled apart (F33.2)"
  for u in a c; do
    title="FAKE-p3 note of Test ${u^^}"
    notes=$(call "mu-$u" GET /strata/notes)
    [ -n "$(printf '%s' "$notes" | jf "(j.notes || j).find((n) => n.title === '$title')?.id")" ] \
      || call "mu-$u" POST /strata/notes "$(json '({ title: a[0], markdown: `${ a[0] }: only its owner reads it` })' "$title")" >/dev/null
  done

  say "a model in A's own defaults (opus; the cluster's is sonnet), none in C's (F36.1)"
  call mu-a PUT /me/agent-defaults '{"claude":{"model":"opus"}}' >/dev/null
  say "  C's own defaults: $(mu -n "dev-u-$C_ID" get configmap defaults -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}' 2>/dev/null || echo none)"

  say "FAKE Claude logins (F27.1's half): both kept in wb-test-site/mu-p3-fake-logins, A's put in A's local file"
  if ! mu -n wb-test-site get secret mu-p3-fake-logins >/dev/null 2>&1; then
    mu -n wb-test-site create secret generic mu-p3-fake-logins --from-literal=a.json="$(p3_login a)" --from-literal=c.json="$(p3_login c)" >/dev/null
    mu -n wb-test-site label secret mu-p3-fake-logins "$LABEL=p3" >/dev/null
  fi
  # Never over a login that is not one of these: the test Rancher has never had a real one, and must not lose one.
  mu -n wb-test-site get secret mu-p3-fake-logins -o jsonpath='{.data.a\.json}' | base64 -d \
    | mu -n dev-agents exec -i deploy/agent -- sh -c 'f=/workspace/.home/.claude/.credentials.json
if [ -e "$f" ]; then cat >/dev/null; grep -q FAKE-p3-a "$f" && echo "A'"'"'s local file: already the FAKE login" || echo "A'"'"'s local file: a login is there, left alone"
else (umask 077; cat > "$f") && chown 1000:1000 "$f" && echo "A'"'"'s local file: the FAKE login written, $(wc -c < "$f") bytes"; fi' >&2

  say "FAKE transcript and session files in A's home (F26.5)"
  mu -n dev-agents exec deploy/agent -- sh -c 'set -e
mkdir -p /workspace/sessions/agent-99 /workspace/.home/.claude/projects/x
[ -e /workspace/sessions/agent-99/FAKE-p3-session.txt ] || echo "FAKE-p3: a session file of Test A (F26.5)" > /workspace/sessions/agent-99/FAKE-p3-session.txt
[ -e /workspace/.home/.claude/projects/x/fake.jsonl ] || echo "{\"type\":\"FAKE-p3\",\"text\":\"a transcript line of Test A (F26.5)\"}" > /workspace/.home/.claude/projects/x/fake.jsonl
chown -R 1000:1000 /workspace/sessions/agent-99 /workspace/.home/.claude/projects/x
ls -ln /workspace/sessions/agent-99/FAKE-p3-session.txt /workspace/.home/.claude/projects/x/fake.jsonl | awk "{print \$3\":\"\$4, \$9}"' >&2

  # Where phase 3 keeps a person's reading (server.mjs, PLAN_USAGE_MAP): a FAKE one, so a meter has A's to show.
  say "A's FAKE plan-usage reading, dev-u-$A_ID/plan-usage (F15.2)"
  mu -n "dev-u-$A_ID" get configmap plan-usage >/dev/null 2>&1 || mu apply -f - >/dev/null <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: plan-usage
  namespace: dev-u-$A_ID
  labels: { dev.rancher.io/owner: $A_OWNER, $LABEL: p3 }
data:
  usage.json: '$(json '({ claude: { plan: "FAKE-p3", week: { percent: 42, resetsAt: "2027-01-04T00:00:00Z" }, session: { percent: 7, resetsAt: "2026-12-31T05:00:00Z" }, opus: null, sonnet: null }, agy: null, at: new Date().toISOString() })')'
EOF
}

# Read only: phase 3's seeds by name and presence, never a value, and who is bound to what.
p3_show() {
  local u id key
  for u in "A $A_ID" "B $B_ID" "C $C_ID"; do
    set -- $u
    echo "$1's own store: $(for key in GIT_NAME GIT_EMAIL AGENT_ATTRIBUTION FIGMA_API_KEY CONFLUENCE_TOKEN; do [ "$(own_has "$2" "$key")" = yes ] && printf '%s ' "$key"; done)"
  done
  echo "notes: $(for u in a c; do printf '%s %s; ' "${u^^}" "$(mu_api "mu-$u" GET /strata/notes | tail -n +2 | jf 'Array.isArray(j.notes || j) ? (j.notes || j).filter((n) => /^FAKE-p3 /.test(n.title)).map((n) => n.title).join(", ") || "none" : `(unread: ${ j.error || "no list" })`')"; done)"
  echo "own defaults: A $(mu -n "dev-u-$A_ID" get configmap defaults -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}' 2>/dev/null || echo none); C $(mu -n "dev-u-$C_ID" get configmap defaults -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}' 2>/dev/null || echo none)"
  echo "FAKE logins kept: $(mu -n wb-test-site get secret mu-p3-fake-logins -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}' 2>/dev/null || echo none)"
  echo "A's home: $(mu -n dev-agents exec deploy/agent -- sh -c 'for f in .home/.claude/.credentials.json sessions/agent-99/FAKE-p3-session.txt .home/.claude/projects/x/fake.jsonl; do [ -e /workspace/$f ] && printf "%s " "$f"; done; grep -q FAKE-p3 /workspace/.home/.claude/.credentials.json 2>/dev/null && printf "(the login is the FAKE one)"' 2>/dev/null)"
  echo "A's plan-usage: $(mu -n "dev-u-$A_ID" get configmap plan-usage -o jsonpath='{.metadata.labels.wb\.test/seed}' 2>/dev/null || echo none)"
  echo "test-only bindings: $(mu get clusterrolebindings -l "$P3_ROLE=p3-test-only" -o jsonpath='{range .items[*]}{.metadata.name}{" "}{end}')"
  echo "administrator GlobalRoleBindings of B and C: $(mu get globalrolebindings -o jsonpath="{range .items[?(@.globalRoleName==\"admin\")]}{.userName}{\" \"}{.metadata.name}{\" \"}{.metadata.labels.wb\\.test/role}{\"\\n\"}{end}" | awk -v b="$B_ID" -v c="$C_ID" '$1 == b || $1 == c' | paste -sd, -)"
  for id in "$B_ID" "$C_ID"; do p3_can "$id"; done
}

# D's, with kubectl in dev-system and through D's own routes, before R1.
p2_d() {
  local actions
  p2_env
  # After DEV_SECRET_OWNER, never before: two stores and no name leave phase 1's loops with nobody to run for.
  say "B's FAKE store (pm S5): a Jira token only, since no two stores may hold a GitHub token here (5.3, F3.1)"
  mu -n dev-system get secret "dev-secrets-$B_OWNER" >/dev/null 2>&1 || mu apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Secret
metadata:
  name: dev-secrets-$B_OWNER
  namespace: dev-system
  labels: { dev.rancher.io/kind: secrets, dev.rancher.io/owner: $B_OWNER, $LABEL: p2 }
type: Opaque
stringData: { JIRA_TOKEN: FAKE-p2-b-jira }
EOF
  # Unset, Jira and Confluence are SUSE's servers, and every FAKE token would be sent there on every tick. The page
  # ids must be digits, so theirs are made up rather than marked.
  say "the settings: Jira and Confluence at .invalid hosts, a made-up Lab page and Releases sources (pm S5)"
  mu -n dev-system get configmap dev-settings >/dev/null 2>&1 || mu -n dev-system create configmap dev-settings >/dev/null
  mu -n dev-system patch configmap dev-settings --type merge -p "$(json '({ metadata: { labels: { [a[0]]: "p2" } }, data: {
    jiraBase: "https://jira.fake-p2.invalid", confluenceBase: "https://confluence.fake-p2.invalid", labPage: "9000000001",
    releasePlanning: JSON.stringify({ page: "9000000002", dashboard: "FAKE-p2-org/FAKE-dashboard", rancher: "FAKE-p2-org/FAKE-rancher", dynamicContent: "FAKE-p2-org/FAKE-dynamic-content" }) } })' "$LABEL")" >/dev/null
  say "the cluster's defaults, through D's routes: comment style, CLI defaults (sonnet), a prompt action, a skill override"
  call mu-d PUT /comment-style '{"maxSentences":3,"maxChars":400}' >/dev/null
  call mu-d PUT /agent-defaults '{"claude":{"model":"sonnet"}}' >/dev/null
  actions=$(call mu-d GET /actions | jf 'j.actions || {}')
  if [ "$(printf '%s' "$actions" | jf '!!(j.custom || {})["fake-p2-prompt"]')" != true ]; then
    call mu-d PUT /actions "$(printf '%s' "$actions" | jf '({ actions: { v: 1, contexts: j.contexts || {}, edited: j.edited || {}, custom: { ...(j.custom || {}),
      "fake-p2-prompt": { label: "FAKE-p2 prompt", kind: "prompt", body: "FAKE-p2: the cluster prompt seeded for phase 2. Say hello and stop.", from: "" } } } })')" >/dev/null
  fi
  # PUT /skills/<name> reads the skills repository first, which no FAKE token can, so the override is kept the way
  # dev-api's writeSkillOverride keeps it: a key of dev-system/dev-skills.
  say "  the skill override fake-p2-cluster, in dev-system/dev-skills"
  mu -n dev-system get configmap dev-skills >/dev/null 2>&1 \
    || mu -n dev-system create configmap dev-skills >/dev/null
  mu -n dev-system patch configmap dev-skills --type merge -p "$(json '({ metadata: { labels: { "dev.rancher.io/kind": "skills", [a[0]]: "p2" } }, data: {
    "skill__fake-p2-cluster": "---\nname: fake-p2-cluster\ndescription: FAKE-p2 cluster override, seeded for phase 2\n---\nFAKE-p2: the cluster override of this skill.\n" } })' "$LABEL")" >/dev/null
}

p2_env() {
  local want="dev-secrets-$A_OWNER"
  say "DEV_SECRET_OWNER names A's store on dev-api (pm B4), so R1 reads I5 and F3.2 NOT MET until R2 deletes it"
  if [ "$(mu -n dev-system get deploy dev-api -o jsonpath='{.spec.template.spec.containers[?(@.name=="api")].env[?(@.name=="DEV_SECRET_OWNER")].value}')" != "$want" ]; then
    mu -n dev-system annotate --overwrite deploy/dev-api "$LABEL=p2-DEV_SECRET_OWNER" >/dev/null
    mu -n dev-system set env deploy/dev-api -c api "DEV_SECRET_OWNER=$want" >/dev/null
    mu -n dev-system rollout status deploy/dev-api --timeout=300s >&2
  fi
}

# A's, through Workbench's own routes as A (an administrator), before R1.
p2_a() {
  local notes labels i id lid key note line label lines code
  say "A's notes, labels and line labels"
  notes=$(call mu-a GET /strata/notes)
  for i in 1 2 3 4 5; do
    [ -n "$(printf '%s' "$notes" | jf "(j.notes || j).find((n) => n.title === 'FAKE-p2 note $i')?.id")" ] \
      || call mu-a POST /strata/notes "$(json '({ title: `FAKE-p2 note ${a[0]}`, markdown: `FAKE-p2 note ${a[0]}, its first line\nits second line\nits third line` })' "$i")" >/dev/null
  done
  labels=$(call mu-a GET /strata/labels)
  for i in 1 2 3; do
    [ -n "$(printf '%s' "$labels" | jf "(j.labels || j).find((l) => l.name === 'FAKE-p2 label $i')?.id")" ] \
      || call mu-a POST /strata/labels "$(json '({ name: `FAKE-p2 label ${a[0]}`, color: ["#60a5fa", "#f59e0b", "#34d399"][a[0] - 1] })' "$i")" >/dev/null
  done
  notes=$(call mu-a GET /strata/notes)
  labels=$(call mu-a GET /strata/labels)
  # note:line:label, four of them across three notes.
  for key in 1:1:1 1:2:2 2:1:3 3:3:1; do
    IFS=: read -r note line label <<<"$key"
    id=$(printf '%s' "$notes" | jf "(j.notes || j).find((n) => n.title === 'FAKE-p2 note $note').id")
    lid=$(printf '%s' "$labels" | jf "(j.labels || j).find((l) => l.name === 'FAKE-p2 label $label').id")
    lines=$(call mu-a GET "/strata/notes/$id/lines")
    if [ "$(printf '%s' "$lines" | jf "j.lines[$line - 1].labels.some((l) => l.label_id === '$lid')")" != true ]; then
      call mu-a POST "/strata/notes/$id/line-labels" "$(printf '%s' "$lines" | jf "({ line_key: j.lines[$line - 1].line_key, label_id: '$lid', line_text: j.lines[$line - 1].text, line_number: $line })")" >/dev/null
    fi
  done

  # Whether or not claude is signed in, the row is made (pm B5): no `start`, so no pane is asked for. The list does not
  # carry a title, so `from` marks them: the id carries it (agent_fake-p2-seed-<n>, p-<ws>_fake-p2-seed-<n>).
  say "A's two conversations, one in the drawer and one in $WS, as A's page makes them"
  lines=$(call mu-a GET /conversations)
  [ -n "$(printf '%s' "$lines" | jf "(j.conversations || j).find((c) => /^agent_fake-p2-seed-[0-9]+$/.test(c.id))?.id")" ] \
    || call mu-a POST /conversations '{"title":"FAKE-p2 drawer conversation","from":"fake-p2-seed","by":"panel"}' >/dev/null
  [ -n "$(printf '%s' "$lines" | jf "(j.conversations || j).find((c) => c.workspace === '$WS' && /_fake-p2-seed-[0-9]+$/.test(c.id))?.id")" ] \
    || call mu-a POST /conversations "$(json '({ workspace: a[0], title: "FAKE-p2 workspace conversation", from: "fake-p2-seed", by: "panel" })' "$WS")" >/dev/null

  # A script that says who it runs as (F29.4) and an agent, both by hand or on a pull request comment, which C's
  # will share (F29.3). The event never comes from GitHub with FAKE tokens; the check runs it from the events log.
  say "A's two automations, a script and an agent, and A's Team"
  automation "$A_ID" fake-p2-a-script "$(json '({ description: "FAKE-p2: says who it runs as", action: "script", prompt: "", script: a[0], timeoutSec: 60, triggers: JSON.parse(a[1]), enabled: true })' \
    "echo FAKE-p2-a-script; exec kubectl auth whoami 2>&1" "$P2_TRIGGERS")"
  automation "$A_ID" fake-p2-a-agent "$(json '({ description: "FAKE-p2: an agent that says hello", action: "agent", prompt: "FAKE-p2: say hello and stop.", triggers: [{ type: "manual" }], enabled: true })')"
  call mu-a PUT /automations/team '{"team":["fake-p2-a-teammate"]}' >/dev/null

  # As an agent posts them, from the agent pod: one message per asking conversation.
  say "three Assistant messages, from the agent pod"
  lines=$(call mu-a GET /assistant)
  for i in 1 2 3; do
    [ -n "$(printf '%s' "$lines" | jf "(j.messages || []).find((m) => m.key === 'ask:agent-90000$i')?.key")" ] && continue
    code=$(mu -n dev-agents exec deploy/agent -- curl -s -m 20 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' \
      -d "$(json '({ ask: `FAKE-p2 ask ${a[0]}`, plan: `FAKE-p2: the plan for ask ${a[0]}`, picks: [{ ref: `FAKE-p2-org/FAKE-dashboard#${a[0]}`, title: `FAKE-p2 pick ${a[0]}`, why: "seeded", effort: "small", next: "Review" }] })' "$i")" \
      "$DEV/assistant/messages?conversation=agent-90000$i")
    say "  agent pod POST /assistant/messages (agent-90000$i): $code"
  done

  say "a review of o/r#1, a Jira triage of FAKE-1 and a change-log entry (F14.2), a Dependabot verdict (F13.1)"
  call mu-a POST /my-work/pr/o/r/1/review-run '{"state":"complete","note":"FAKE-p2: the review seeded for phase 2"}' >/dev/null
  # A triage is filed by its agent, from the agent pod (the page has no write for it); Jira is not asked where the bug
  # stands, since it is an .invalid host, and the record keeps that as null.
  if ! mu -n dev-system exec deploy/dev-api -c api -- test -f /dev-workspaces/.artifacts/jira-FAKE-1/recommendation.json 2>/dev/null; then
    say "  agent pod POST /my-work/jira/FAKE-1/recommendation: $(mu -n dev-agents exec deploy/agent -- curl -s -m 30 -o /dev/null -w '%{http_code}' -X POST \
      -H 'Content-Type: application/json' -d '{"reason":"FAKE-p2: the triage seeded for phase 2","action":"review"}' "$DEV/my-work/jira/FAKE-1/recommendation")"
  fi
  # Only a write to Jira itself logs a change, and Jira is an .invalid host here, so the entry is written as dev-api's
  # recordJiraChange writes one, from inside its pod.
  mu -n dev-system exec deploy/dev-api -c api -- node -e '
const fs = require("fs"); const dir = "/dev-workspaces/.artifacts/.jira"; const file = `${ dir }/changes.json`;
const log = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { changes: [] };
if (!(log.changes || []).some((c) => String(c.comment || "").startsWith("FAKE-p2"))) {
  log.changes = [...(log.changes || []), { key: "FAKE-1", summary: "FAKE-p2 bug", kind: "comment", fromStatus: null, toStatus: null,
    comment: "FAKE-p2: the change seeded for phase 2", assignee: null, details: [], step: "review", at: new Date().toISOString() }];
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(log, null, 2));
}
console.error(`mu-seed:   .artifacts/.jira/changes.json: ${ log.changes.length } entries`);'
  call mu-a PUT /my-work/dependabot/reviews/900001 '{"verdict":"FAKE-p2: the verdict seeded for phase 2"}' >/dev/null

  # Connections saves a token only after its check passes, and Confluence is an .invalid host, so this is the
  # aggregator's store write as A, as an API call (pm round 2 S2).
  say "A's FAKE Confluence token, by the aggregator's store write as A"
  [ "$(store_has "dev-secrets-$A_OWNER" CONFLUENCE_TOKEN)" = yes ] || say "  $(store_key mu-a "$A_OWNER" CONFLUENCE_TOKEN FAKE-p2-a-confluence)"

  say "A's preferences: a snooze, and interrupt duty off"
  call mu-a PATCH "/prefs/$A_OWNER" "$(json '({ ops: [{ op: "set", path: "focus.snoozed.FAKE-p2-card", value: new Date(Date.now() + 30 * 86400000).toISOString() }, { op: "set", path: "interruptDuty", value: "off" }] })')" >/dev/null
}

# C's, after Finish on R1, when C has a record of their own.
p2_c() {
  local defs users home i
  say "C's FAKE Jira token, by PATCH /me/secrets as C (C has no GitHub or Confluence token: F8.3, F24.4, Releases)"
  call mu-c PATCH /me/secrets '{"data":{"JIRA_TOKEN":"FAKE-p2-c-jira"}}' | jf 'j.changed' >&2
  echo >&2
  say "C's preferences: interrupt duty on, and a snooze of C's own"
  call mu-c PATCH "/prefs/$C_OWNER" "$(json '({ ops: [{ op: "set", path: "focus.snoozed.FAKE-p2-c-card", value: new Date(Date.now() + 30 * 86400000).toISOString() }, { op: "set", path: "interruptDuty", value: "on" }] })')" >/dev/null
  say "C's automation, on the same trigger as A's script (F29.3)"
  defs=$(call mu-c GET /automations/defs)
  [ -n "$(printf '%s' "$defs" | jf "(j.defs || []).find((d) => d.name === 'fake-p2-c-script')?.name")" ] \
    || call mu-c PUT /automations/fake-p2-c-script "$(json '({ name: "fake-p2-c-script", description: "FAKE-p2: C'"'"'s, on A'"'"'s trigger", action: "script", prompt: "",
      script: "echo FAKE-p2-c-script; exec kubectl auth whoami 2>&1", timeoutSec: 60, triggers: '"$P2_TRIGGERS"', enabled: true })')" >/dev/null
  say "C's two workspaces, made and stopped (F3.3)"
  for i in 1 2; do
    mu get ns "dev-lte-mu-c-ws$i" >/dev/null 2>&1 || call mu-c POST /workspaces "{\"name\":\"mu-c-ws$i\",\"cluster\":\"local\"}" | upto 300 >&2
    echo >&2
    call mu-c POST "/workspaces/lte-mu-c-ws$i/running" '{"running":false}' >/dev/null
    mu label --overwrite ns "dev-lte-mu-c-ws$i" "$LABEL=p2" >/dev/null 2>&1 || true
  done
  # C cannot ask the Assistant before phase 3, so the ledger is written where C's record says C's artifacts are, as
  # dev-api's assistantAskMade writes it: today's (UTC) asks at the daily cap of 20 runs, so it holds only today.
  say "C's asks ledger at today's cap (F28.3), in C's artifacts path"
  users=$(mu -n dev-system get deploy dev-api -o jsonpath='{.spec.template.spec.volumes[?(@.name=="users")].hostPath.path}')
  home=$(mu -n "dev-u-$C_ID" get configmap person -o jsonpath='{.data.person\.json}' | jf 'j.paths.artifacts')
  case "$home" in
    "$users"/*) home="/dev-users${home#"$users"}" ;;
    *) say "C's artifacts path ($home) is not under $users, dev-api's /dev-users"; return 1 ;;
  esac
  mu -n dev-system exec deploy/dev-api -c api -- node -e '
const fs = require("fs"); const dir = `${ process.argv[1] }/.assistant`; const day = new Date().toISOString().slice(0, 10);
const asks = Array.from({ length: 20 }, (_, i) => ({ id: `agent-fake-p2-c-${ i + 1 }`, at: new Date().toISOString() }));
fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(`${ dir }/asks.json`, JSON.stringify({ day, asks }));
fs.chownSync(`${ dir }/asks.json`, 1000, 1000);
console.error(`mu-seed:   ${ dir }/asks.json: ${ asks.length } asks on ${ day }`);' "$home"
}

p2_c_confluence() {
  say "C's FAKE Confluence token, by PATCH /me/secrets as C (after F24.4 is checked: F45.2's Confluence half)"
  call mu-c PATCH /me/secrets '{"data":{"CONFLUENCE_TOKEN":"FAKE-p2-c-confluence"}}' | jf 'j.changed' >&2
  echo >&2
}

# Read only: what the seeds above left, by count and by name.
p2_show() {
  echo "dev-api DEV_SECRET_OWNER: $(mu -n dev-system get deploy dev-api -o jsonpath='{.spec.template.spec.containers[?(@.name=="api")].env[?(@.name=="DEV_SECRET_OWNER")].value}')"
  echo "stores: $(mu -n dev-system get secrets -l dev.rancher.io/kind=secrets -o go-template='{{range .items}}{{.metadata.name}}({{range $k, $v := .data}}{{$k}} {{end}}) {{end}}')"
  echo "settings: $(mu -n dev-system get configmap dev-settings -o go-template='{{range $k, $v := .data}}{{$k}} {{end}}')"
  echo "A's notes: $(mu_api mu-a GET /strata/notes | tail -n +2 | jf '(j.notes || j).filter((n) => /^FAKE-p2 /.test(n.title)).map((n) => n.title + " " + n.id).join(", ")')"
  echo "A's labels: $(mu_api mu-a GET /strata/labels | tail -n +2 | jf '(j.labels || j).filter((l) => /^FAKE-p2 /.test(l.name)).map((l) => l.name + " " + l.id).join(", ")')"
  echo "conversations: $(mu_api mu-a GET /conversations | tail -n +2 | jf '(j.conversations || j).filter((c) => /_fake-p2-seed-[0-9]+$/.test(c.id)).map((c) => c.id + " (" + (c.workspace || "drawer") + ")").join(", ")')"
  echo "automations: $(mu_api mu-d GET /automations/defs | tail -n +2 | jf '(j.defs || []).map((d) => d.name).join(", ")')"
  echo "Assistant: $(mu_api mu-a GET /assistant | tail -n +2 | jf '(j.messages || []).filter((m) => /^ask:agent-9/.test(m.key)).map((m) => m.key).join(", ")')"
}

case "$WHAT" in
  p2) p2_d; p2_a ;;
  p2-c) p2_c ;;
  p2-c-confluence) p2_c_confluence ;;
  p2-env) p2_env ;;
  p2-show) p2_show ;;
  # Phase 3's log in as the test users; the tokens that made go at the end.
  p3) p3; mu_done >&2 ;;
  p3-bind-b) p3_bind_b ;;
  p3-unbind-b) p3_unbind_b ;;
  p3-demote-c) p3_demote_c ;;
  p3-restore-c) p3_restore_c; mu_done >&2 ;;
  p3-show) p3_show; mu_done >&2 ;;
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
