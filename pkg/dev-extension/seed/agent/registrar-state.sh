#!/bin/sh
# Report each downstream workspace's live state into the `dev-workspaces-downstream` ConfigMap on
# local, so dev-api can fold it into the `dev-workspaces` registrar the sidebar reads. dev-api runs
# on local and cannot see downstream pods; this pod already reaches them (the downstream-exec token
# through the Rancher proxy, like the mount daemon). This is the single writer of that ConfigMap.
# See dev-api's reconcileRegistrar.
#
# Since step 10 of the data-model refactor dev-api says which workspaces are downstream
# (GET /registrar/downstream, from the Installations it watches), so this no longer LISTs every
# Installation on the local apiserver every 15 s; it does only while dev-api cannot say. With none
# downstream there is nothing to read and nothing to write, and the loop does neither. The ConfigMap
# is written when what it says changes (or every HEARTBEAT seconds), not on every pass: its
# `lastSeen` made every pass a write, and nothing reads `lastSeen`.
SECRET=/var/run/downstream-exec
NS=dev-system
CM=dev-workspaces-downstream
LOCAL=local
DIR=/workspace/.registrar
DEV_API=${DEV_API_URL:-http://dev-api.dev-system.svc:8080}
PROOF_DIR=${DEV_DOWNSTREAM_PROOF_DIR:-/var/run/dev-downstream-proof}
HEARTBEAT=600
PIDFILE=/tmp/.registrar-state.pid
PATH=/workspace/.home/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH
export PATH

# One loop per pod. boot.sh starts this once; state-api.sh starts it again when no loop is running,
# which is how a new copy reaches a pod that is already up (a seed change restarts that service); and
# a copy that starts takes over from any other, so two never report at once.
for pid in $(pgrep -f '^(/bin/)?sh /seed/registrar-state\.sh' 2>/dev/null); do
  [ "$pid" = "$$" ] || kill "$pid" 2>/dev/null
done
echo $$ > "$PIDFILE"
# What this copy is, so it can replace itself with the mounted one when the seed moves: the ConfigMap
# volume updates in place, but a running shell keeps the file it opened.
SELF=$(cksum < "$0" 2>/dev/null)

# kubectl from terminal-tools.sh, node from the image.
n=0
while ! command -v kubectl >/dev/null 2>&1 || ! command -v node >/dev/null 2>&1; do
  n=$((n + 1))
  [ "$n" -gt 120 ] && { echo "kubectl/node never arrived; not reporting downstream state"; exit 0; }
  sleep 10
done
mkdir -p "$DIR"
written=0

while true; do
  now=$(cksum < "$0" 2>/dev/null)
  if [ -n "$now" ] && [ "$now" != "$SELF" ]; then
    echo "$(date -u +%FT%TZ) the seed changed; running the new copy"
    exec /bin/sh "$0"
  fi
  TOKEN=$(cat "$SECRET/token" 2>/dev/null)
  RURL=$(cat "$SECRET/rancherUrl" 2>/dev/null)
  if [ -n "$TOKEN" ] && [ -n "$RURL" ]; then
    # Every downstream workspace and the cluster it runs on: dev-api's answer, else the local
    # Installations as before. KUBECONFIG=/seed/pod-kubeconfig makes kubectl use this pod's own
    # service account against the local apiserver, by name (multi-user phase 3, I8). A failed read
    # here would truncate the list to empty, and an empty list would blank every downstream
    # workspace to "starting" this tick (the node pass would iterate nothing). On any doubt do
    # nothing this tick, exactly as dev-api skips when its Installation list read throws - do it
    # BEFORE the rm so the previous state.json survives untouched (last-good) rather than being
    # rebuilt from empty.
    # Attach a signed downstream proof header via curl stdin (-K -) when a downstream proof key is
    # mounted (multi-user phase 5, S1 downstream), keeping the proof out of process argv.
    PROOF_CFG=
    if [ -r "$PROOF_DIR/current" ]; then
      PROOF=$(node -e '
        const fs = require("fs"), crypto = require("crypto");
        const raw = fs.readFileSync(process.argv[1]);
        const key = raw.length === 32 ? raw : Buffer.from(raw.toString("utf8").trim(), "base64");
        if (key.length !== 32) process.exit(1);
        const claims = { o: "registrar", x: Date.now() + 60000, n: crypto.randomBytes(16).toString("base64url") };
        const head = "d1." + Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
        const sig = crypto.createHmac("sha256", key).update(head).digest("base64url");
        process.stdout.write(head + "." + sig);
      ' "$PROOF_DIR/current" 2>/dev/null)
      [ -n "$PROOF" ] && PROOF_CFG="header = \"x-dev-proof: $PROOF\""
    fi
    if printf '%s\n' "$PROOF_CFG" | curl -fsS -m 10 "$DEV_API/registrar/downstream" -K - -o "$DIR/asked.json" 2>/dev/null &&
      node -e 'const d = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); if (!Array.isArray(d.workspaces)) process.exit(1); for (const w of d.workspaces) console.log(`${ w.name } ${ w.cluster }`);' "$DIR/asked.json" > "$DIR/list" 2>/dev/null; then
      :
    elif ! KUBECONFIG=/seed/pod-kubeconfig kubectl get appinstances.appsplus.io -A \
      -o jsonpath='{range .items[*]}{.metadata.labels.dev\.rancher\.io/workspace}{" "}{.metadata.labels.dev\.rancher\.io/cluster}{"\n"}{end}' </dev/null > "$DIR/list" 2>/dev/null; then
      sleep 15
      continue
    fi
    rm -f "$DIR"/*.deploy.json 2>/dev/null
    : > "$DIR/downstream"
    # Read from a file (not a pipe) and give every inner command </dev/null, so an exec that holds
    # stdin cannot swallow the rest of the list (the bug that once left all but the first workspace).
    while read -r name cluster; do
      [ -n "$name" ] && [ -n "$cluster" ] || continue
      [ "$cluster" = "$LOCAL" ] && continue
      case "$name" in preview-*|storybook-*) continue ;; esac
      # Every downstream workspace we mean to report, whether or not the read below succeeds. The node
      # pass carries a failed read's LAST-GOOD state forward rather than blanking it to "starting".
      echo "$name" >> "$DIR/downstream"
      # On a read failure leave no file (the rm above cleared it): absent = "could not read", which
      # the node pass treats as last-good, not as "stopped". A '{}' here would flap it to "starting".
      kubectl --server="$RURL/k8s/clusters/$cluster" --token="$TOKEN" --insecure-skip-tls-verify=true \
        get deploy "dev-$name" -n "dev-$name" -o json </dev/null > "$DIR/$name.deploy.json" 2>/dev/null \
        || rm -f "$DIR/$name.deploy.json"
    done < "$DIR/list"
    # Nothing downstream: nothing to read, and nothing to write. dev-api reads an entry only for a
    # workspace on another cluster, so whatever the ConfigMap last said of one that has gone is unread.
    if [ ! -s "$DIR/downstream" ]; then
      sleep 15
      continue
    fi
    # One node pass -> { name: { state, detail, replicas, ready, lastSeen } }, mirroring api.ts
    # stateOf at the Deployment level (pod-level error detail is left to the browser). For a workspace
    # whose read failed this tick, keep the previous entry (its lastSeen ages, so staleness shows)
    # instead of flapping it. Workspaces no longer in the list are dropped. A node crash leaves the
    # previous state.json untouched - last-good, not blank. It prints what changed, ignoring
    # lastSeen: `same` when nothing did, which is the pass that writes nothing.
    said=$(node -e '
      const fs = require("fs"), path = require("path");
      const dir = process.argv[1];
      let prev = {};
      try { prev = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); } catch (e) {}
      const names = fs.readFileSync(path.join(dir, "downstream"), "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
      const out = {};
      for (const name of names) {
        let d = null;
        try { d = JSON.parse(fs.readFileSync(path.join(dir, name + ".deploy.json"), "utf8")); } catch (e) {}
        if (d && d.metadata) {
          const replicas = (d.spec && d.spec.replicas) || 0;
          const ready = (d.status && d.status.readyReplicas) || 0;
          const state = replicas === 0 ? "stopped" : ready > 0 ? "running" : "starting";
          out[name] = { state, detail: "", replicas, ready, lastSeen: new Date().toISOString() };
        } else if (prev[name]) {
          out[name] = prev[name]; // read failed this tick: keep last-good, let lastSeen age
        } else {
          out[name] = { state: "starting", detail: "", replicas: 0, ready: 0, lastSeen: new Date().toISOString() };
        }
      }
      const facts = (all) => JSON.stringify(Object.keys(all).sort().map((k) => [k, all[k].state, all[k].detail, all[k].replicas, all[k].ready]));
      fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(out));
      process.stdout.write(facts(out) === facts(prev) ? "same" : "changed");
    ' "$DIR" 2>/dev/null || echo failed)
    stamp=$(date +%s)
    if [ "$said" = "changed" ] || [ "$said" = "failed" ] || [ $((stamp - written)) -ge "$HEARTBEAT" ]; then
      KUBECONFIG=/seed/pod-kubeconfig kubectl -n "$NS" create configmap "$CM" \
        --from-file=state.json="$DIR/state.json" --dry-run=client -o yaml 2>/dev/null \
        | KUBECONFIG=/seed/pod-kubeconfig kubectl apply -f - >/dev/null 2>&1 && written=$stamp
    fi
  fi
  sleep 15
done
