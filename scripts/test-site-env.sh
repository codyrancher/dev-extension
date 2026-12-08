# Shell functions for checking multi-user phase 1 on the TEST Rancher `multiuser` (designs/multi-user/phase1-plan-rev1.md,
# Edit 12). Sourced, not run:
#
#   . scripts/test-site-env.sh <admin kubeconfig> https://<test rancher>
#
#   mu <kubectl args>                          kubectl as the test Rancher's admin (the kubeconfig given)
#   mu_as <user> <kubectl args>                kubectl as mu-a, mu-b, mu-c or mu-d (or admin, the kubeconfig's own)
#   mu_api <user> <METHOD> <dev-api path> [json]   dev-api through the aggregator as that user: the status (and, when
#                                              the aggregator does not serve the route yet, "via service-proxy")
#                                              on the first line, then the body
#   mu_rancher <user> <METHOD> <path> [json]   Rancher's API as that user: the status, then the body
#   mu_scratch '<sh>'                          a command in C's own pod mu-c-scratch/scratch, as C
#   mu_ws <workspace> '<sh>'                   a bare exec in the workspace's pod, as the admin: not through dev-shell
#   mu_done                                    deletes every login token these made, and their files
#
# MU_CONTENT_TYPE overrides the JSON body's type (a merge patch is application/merge-patch+json).
#
# A builder's default kubectl is the owner's own cluster, so nothing here writes through a bare kubectl. Every function
# refuses, and runs nothing, unless the target is `multiuser`: the address's host must hash to MU_HOST_SHA256 (the
# address itself is not written here, since a public address in a tracked file is personal data to the guard), the
# kubeconfig's Rancher must name that host as its server-url, and its kube-system namespace must have the uid recorded
# the first time (`<dir of the kubeconfig>/multiuser.kube-system-uid`, mode 600). And the target must not be the
# owner's Rancher, by address (RANCHER_URL, ~/.rancher/env, this cluster's server-url) or by kube-system's uid.
#
# Each user's login token is made with the description `mu-check` and a two-hour TTL, kept only in a mode-600 file
# under `<dir>/mu-session/` (an agent's every command is a new shell, so a shell variable would not outlive the
# command), never printed, and deleted by mu_done. Passwords are read from the owner's cluster, Secret
# dev-system/dev-rancher-ec2-multiuser-users, and never printed or written.

MU_K=${1:?usage: . scripts/test-site-env.sh <admin kubeconfig> https://<test rancher>}
MU_TR=${2:?usage: . scripts/test-site-env.sh <admin kubeconfig> https://<test rancher>}
MU_TR=${MU_TR%/}
# Exported for scripts/mu-s4.mjs, which runs these functions again in its own shells.
export MU_K MU_TR
MU_DIR=$(cd "$(dirname "$MU_K")" && pwd)
MU_SESSION=$MU_DIR/mu-session
MU_UID_FILE=$MU_DIR/multiuser.kube-system-uid
# sha256 of the test Rancher's host as its server-url spells it. MU_TEST_HOST_SHA256 is for
# tests/multiuser-p1-test-bed.test.mjs, whose fake kubectl answers for a made-up host; every other check still runs.
MU_HOST_SHA256=${MU_TEST_HOST_SHA256:-bbd53450bc54603fe1d193e8068f831225376916eca70dba90bf2bf633d1bf5e}
MU_SECRET=dev-rancher-ec2-multiuser-users
# How long one successful check of the target is trusted before it is made again.
MU_CHECK_TTL=300

mu__say() { echo "mu: $*" >&2; }
mu__refuse() { echo "mu: refused: $*" >&2; return 1; }
mu__host() { printf '%s' "$1" | sed -E 's#^[a-zA-Z]+://##; s#[/?].*$##; s#:[0-9]+$##' | tr 'A-Z' 'a-z'; }
mu__sha() { printf '%s' "$1" | sha256sum | cut -c1-64; }
# The owner's cluster, read only: the shell's own kubectl with no KUBECONFIG override.
mu__own() { env -u KUBECONFIG kubectl "$@"; }

mu__check() {
  local stamp now target uid recorded own here own_uid
  [ "$(mu__sha "$(mu__host "$MU_TR")")" = "$MU_HOST_SHA256" ] || { mu__refuse "$MU_TR is not the test Rancher multiuser"; return 1; }
  [ -r "$MU_K" ] || { mu__refuse "no kubeconfig at $MU_K"; return 1; }
  mkdir -p "$MU_SESSION" && chmod 700 "$MU_SESSION"
  stamp="$MU_SESSION/checked"
  now=$(date +%s)
  if [ -f "$stamp" ] && [ "$(cut -d' ' -f2- "$stamp")" = "$(stat -c %Y "$MU_K") $MU_K $MU_TR" ] \
    && [ $((now - $(cut -d' ' -f1 "$stamp"))) -lt "$MU_CHECK_TTL" ]; then
    return 0
  fi
  target=$(kubectl --kubeconfig "$MU_K" get settings.management.cattle.io server-url -o jsonpath='{.value}' 2>/dev/null) \
    || { mu__refuse "cannot read the server-url setting through $MU_K"; return 1; }
  [ "$(mu__host "$target")" = "$(mu__host "$MU_TR")" ] || { mu__refuse "$MU_K's Rancher is $target, not $MU_TR"; return 1; }
  uid=$(kubectl --kubeconfig "$MU_K" get namespace kube-system -o jsonpath='{.metadata.uid}' 2>/dev/null)
  [ -n "$uid" ] || { mu__refuse "cannot read kube-system's uid through $MU_K"; return 1; }
  own=${RANCHER_URL:-}
  if [ -z "$own" ] && [ -r "$HOME/.rancher/env" ]; then
    own=$(. "$HOME/.rancher/env" >/dev/null 2>&1; printf '%s' "${RANCHER_URL:-}")
  fi
  here=$(mu__own get settings.management.cattle.io server-url -o jsonpath='{.value}' 2>/dev/null || true)
  [ -n "$own$here" ] || { mu__refuse "cannot tell which Rancher is the owner's: set RANCHER_URL"; return 1; }
  for o in "$own" "$here"; do
    [ -z "$o" ] || [ "$(mu__host "$o")" != "$(mu__host "$target")" ] || { mu__refuse "$target is the owner's own Rancher"; return 1; }
  done
  own_uid=$(mu__own get namespace kube-system -o jsonpath='{.metadata.uid}' 2>/dev/null || true)
  [ -z "$own_uid" ] || [ "$own_uid" != "$uid" ] || { mu__refuse "$MU_K reaches the owner's own cluster"; return 1; }
  recorded=$(cat "$MU_UID_FILE" 2>/dev/null || true)
  if [ -z "$recorded" ]; then
    (umask 077; printf '%s\n' "$uid" > "$MU_UID_FILE")
    mu__say "recorded multiuser's kube-system uid in $MU_UID_FILE"
  elif [ "$recorded" != "$uid" ]; then
    mu__refuse "kube-system's uid is not the one recorded in $MU_UID_FILE: this is not the multiuser cluster set up before"
    return 1
  fi
  printf '%s %s %s %s\n' "$now" "$(stat -c %Y "$MU_K")" "$MU_K" "$MU_TR" > "$stamp"
}

mu() { mu__check || return 1; kubectl --kubeconfig "$MU_K" "$@"; }

# A user's login token, made once per two hours and kept in a mode-600 file. Prints the file's path, never the token.
mu__token() {
  local user=$1 file pw body answer name
  case "$user" in mu-a|mu-b|mu-c|mu-d|admin) ;; *) mu__refuse "no such test user '$user' (mu-a to mu-d, or admin)"; return 1 ;; esac
  mu__check || return 1
  file="$MU_SESSION/$user.token"
  # `admin` is the test Rancher's bootstrap admin through the admin kubeconfig's own token: no password, so it still
  # works when the owner's cluster (where the passwords are) cannot be read. Not minted here, so mu_done leaves it.
  if [ "$user" = admin ]; then
    ( umask 077; kubectl --kubeconfig "$MU_K" config view --raw --minify -o jsonpath='{.users[0].user.token}' > "$file" )
    [ -s "$file" ] || { rm -f "$file"; mu__refuse "$MU_K holds no token"; return 1; }
    ( umask 077; cp "$MU_K" "$MU_SESSION/admin.kubeconfig" )
    printf '%s' "$file"
    return 0
  fi
  if [ -s "$file" ] && [ $(( $(date +%s) - $(stat -c %Y "$file") )) -lt 6600 ]; then
    printf '%s' "$file"
    return 0
  fi
  pw=$(mu__own -n dev-system get secret "$MU_SECRET" -o jsonpath="{.data.$user}" 2>/dev/null | base64 -d)
  [ -n "$pw" ] || { mu__refuse "no password for $user in dev-system/$MU_SECRET"; return 1; }
  body=$(PW="$pw" U="$user" node -e 'process.stdout.write(JSON.stringify({ username: process.env.U, password: process.env.PW, responseType: "token", description: "mu-check", ttl: 7200000 }))')
  answer=$(printf '%s' "$body" | curl -sS -X POST -H 'Content-Type: application/json' --data-binary @- "$MU_TR/v3-public/localProviders/local?action=login")
  pw="" body=""
  ( umask 077; printf '%s' "$answer" | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const t=JSON.parse(s).token;if(!t){process.exit(1)}process.stdout.write(t)})' > "$file" ) \
    || { rm -f "$file"; mu__refuse "login as $user failed"; return 1; }
  answer=""
  name=$(cut -d: -f1 "$file")
  echo "$name" >> "$MU_SESSION/tokens"
  # The user's kubeconfig, through Rancher's proxy with the same token.
  ( umask 077; cat > "$MU_SESSION/$user.kubeconfig" <<EOF
apiVersion: v1
kind: Config
clusters:
- name: multiuser
  cluster:
    server: $MU_TR/k8s/clusters/local
users:
- name: $user
  user:
    token: $(cat "$file")
contexts:
- name: $user
  context: { cluster: multiuser, user: $user }
current-context: $user
EOF
  )
  printf '%s' "$file"
}

mu_as() {
  local user=$1 file
  shift
  file=$(mu__token "$user") || return 1
  kubectl --kubeconfig "$MU_SESSION/$user.kubeconfig" "$@"
}

# One request as a user: the status (and the road) on the first line, then the body. Arguments after the body are
# extra curl arguments.
mu__call() {
  local user=$1 method=$2 url=$3 json=${4:-} file out code
  file=$(mu__token "$user") || return 1
  out=$(mktemp)
  if [ -n "$json" ]; then
    code=$(curl -sS -o "$out" -D "$out.h" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $(cat "$file")" \
      -H "Content-Type: ${MU_CONTENT_TYPE:-application/json}" --data-binary "$json" "$url")
  else
    code=$(curl -sS -o "$out" -D "$out.h" -w '%{http_code}' -X "$method" -H "Authorization: Bearer $(cat "$file")" "$url")
  fi
  MU_LAST_CODE=$code
  MU_LAST_BODY=$out
}

mu_rancher() {
  local user=$1 method=$2 path=$3 json=${4:-}
  mu__call "$user" "$method" "$MU_TR$path" "$json" || return 1
  echo "$MU_LAST_CODE"
  cat "$MU_LAST_BODY"
  echo
  rm -f "$MU_LAST_BODY" "$MU_LAST_BODY.h"
}

mu_api() {
  local user=$1 method=$2 path=$3 json=${4:-} group version area rest
  mu__check || return 1
  read -r group version < <(kubectl --kubeconfig "$MU_K" get apiservices -o jsonpath='{range .items[?(@.spec.service.name=="ui-aggregator-api")]}{.spec.group} {.spec.version}{"\n"}{end}' | awk 'NR == 1')
  area=${path#/}
  area=${area%%/*}
  area=${area%%\?*}
  rest=${path#/"$area"}
  if [ -n "$group" ]; then
    mu__call "$user" "$method" "$MU_TR/k8s/clusters/local/apis/$group/$version/namespaces/dev-system/devapis/$area/proxy$rest" "$json" || return 1
    # 404, 405 and 503 that dev-api did not answer mean the aggregator does not serve this yet: the page falls back to
    # the service proxy then, and so does this.
    case "$MU_LAST_CODE" in
      404|405|503)
        if ! grep -qi '^x-ui-agg-answered-by: *dev-api' "$MU_LAST_BODY.h" && ! grep -q '"answeredBy":"dev-api"' "$MU_LAST_BODY"; then
          rm -f "$MU_LAST_BODY" "$MU_LAST_BODY.h"
          group=""
        fi
        ;;
    esac
  fi
  if [ -z "$group" ]; then
    mu__call "$user" "$method" "$MU_TR/k8s/clusters/local/api/v1/namespaces/dev-system/services/http:dev-api:8080/proxy$path" "$json" || return 1
    echo "$MU_LAST_CODE via service-proxy"
  else
    echo "$MU_LAST_CODE"
  fi
  cat "$MU_LAST_BODY"
  echo
  rm -f "$MU_LAST_BODY" "$MU_LAST_BODY.h"
}

mu_scratch() { mu_as mu-c -n mu-c-scratch exec scratch -- sh -c "$1"; }

mu_ws() {
  local ws=$1
  mu -n "dev-$ws" exec "deploy/dev-$ws" -c workspace -- sh -c "$2"
}

mu_done() {
  local name n=0
  mu__check || return 1
  if [ -f "$MU_SESSION/tokens" ]; then
    while read -r name; do
      [ -n "$name" ] || continue
      kubectl --kubeconfig "$MU_K" delete tokens.management.cattle.io "$name" --ignore-not-found >/dev/null && n=$((n + 1))
    done < "$MU_SESSION/tokens"
  fi
  rm -f "$MU_SESSION"/*.token "$MU_SESSION"/*.kubeconfig "$MU_SESSION/tokens"
  mu__say "deleted $n login token(s)"
}
