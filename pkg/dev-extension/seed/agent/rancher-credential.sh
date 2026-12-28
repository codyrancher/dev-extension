#!/bin/sh
# Give this pod's panes the identity of the person who opened the terminal.
#
#   /bin/sh /seed/rancher-credential.sh <home-dir> [<user-id>]
#
# Run by shell.sh before a pane starts, and a no-op everywhere except the agent pod, where the
# file exists at all. dev-api runs it with a user id before an automation runs here (its script
# or its agent), when nobody is watching: see "Unattended", below.
#
# ---------------------------------------------------------------------------
# Why a pod needs this when it already has a ServiceAccount.
#
# It has one, and it is bound to cluster-admin, and that is the wrong credential twice over.
# Rancher does not accept a Kubernetes ServiceAccount token - it resolves to `system:cattle:error`
# and every call comes back 401 or 403 - so the Studio's own API, which forwards whatever
# credential its caller presented, answers this pod 401 and there is nothing it can do about it.
# And where the ServiceAccount does work, against the apiserver directly, it works as
# cluster-admin: more than the person watching the terminal is likely to have, attributable to
# nobody, and the same for everyone who opens the panel.
#
# So the browser mints a Rancher API token as whoever is signed in, puts it in a Secret, and
# this reads it back. What the pane gets is that person's rights and no more:
#
#   ~/.kube/config      kubectl, through Rancher's cluster proxy, as them
#   ~/.rancher/env      RANCHER_TOKEN and the two addresses, for curl
#
# One token reaches all of it, which is the point of doing it this way rather than per API:
# Rancher's own /v1 and /v3, the apiserver under /k8s/clusters/local, and any extension in the
# API registry, since a registry entry's URL is a path on the same host.
#
# It never fails loudly. A pod whose Secret has not been written yet - nobody has opened the
# panel since it was created - is a pod with no Rancher identity, which is a thing to say on the
# way past and not a reason to refuse somebody a terminal.
#
# Unattended, with a user id, it is strict instead (multi-user N=17, F29.2). An automation runs
# with nobody watching, often after the pod restarted and before anybody opened the panel, and
# a kubectl with no kubeconfig falls back to the ServiceAccount: cluster-admin, and nobody. So
# the files are written only when the Secret holds that person's credential and Rancher has not
# refused it, and otherwise the status says why, for dev-api to record the run as not run:
#
#   0  written: the person's own, and not refused     5  RANCHER_URL is not set on this pod
#   3  no credential in the Secret                    6  Rancher refused it: expired or revoked
#   4  the credential is someone else's               7  no kubectl yet to read the Secret with
#
# and on 0 a last line, `checked <user-id>`, which is what dev-api takes as written (see the end).
set -e

HOME_DIR=${1:-/workspace/.home}
FOR_USER=${2:-}

# The pod's own namespace, read rather than named: the ServiceAccount's own namespace file is the
# pod's, whichever that is. (The pod moved out of Extension Studio's namespace, which read another
# Secret's name; Studio was removed on 2026-11-12, and that branch with it in step 21.)
NAMESPACE=$(cat /var/run/secrets/kubernetes.io/serviceaccount/namespace 2>/dev/null || echo dev-agents)
SECRET=${AGENT_CREDENTIAL_SECRET:-agent-credential}

# Where it is, as dev-api says (multi-user phase 3, plan 2.7): the adopted person's stays where phase 2 left it until
# its migration is applied, and is in their own namespace after. By the login sync's cache of GET /me/agent, as the
# pane user, whose cache it is; with no answer ever, the pod's own namespace's, as before. The seed's copy beside
# this one, which is /seed's in the pod.
if [ -z "${AGENT_CREDENTIAL_SECRET:-}" ] && command -v node >/dev/null 2>&1; then
  AS=''
  [ "$(id -u)" = 0 ] && AS='setpriv --reuid=1000 --regid=1000 --init-groups'
  PLACE=$($AS env "HOME=$HOME_DIR" node "$(dirname "$0")/claude-credentials.mjs" place credential 2>/dev/null || true)
  # Two names, each a Kubernetes name, or the default stands.
  case "$PLACE" in
    *' '*)
      case "${PLACE%% *}/${PLACE#* }" in
        *[!a-z0-9/-]*|/*|*/) ;;
        *) NAMESPACE=${PLACE%% *}; SECRET=${PLACE#* } ;;
      esac
      ;;
  esac
fi

say() {
  echo "[rancher] $1"
}

# The ServiceAccount, explicitly, because the file this script is about to write would otherwise
# be the credential it uses to read its own replacement. By its name (multi-user phase 3, I8): a pane
# has no apiserver address for an empty KUBECONFIG to fall back on, and this runs in one.
sa_kubectl() {
  KUBECONFIG=/seed/pod-kubeconfig kubectl "$@"
}

# How this ends when it cannot give the credential: quietly for a pane, with a status for an unattended run.
give_up() {
  say "$2"
  [ -n "$FOR_USER" ] && exit "$1"
  exit 0
}

# Installed by terminal-tools.sh after the pod starts, so an early run finds none: not the same as no credential.
command -v kubectl >/dev/null 2>&1 || give_up 7 "no kubectl yet to read the credential with"

TOKEN=$(sa_kubectl -n "$NAMESPACE" get secret "$SECRET" -o jsonpath='{.data.token}' 2>/dev/null | base64 -d 2>/dev/null || true)

if [ -z "$TOKEN" ]; then
  give_up 3 "no Rancher credential yet - the panel writes one when somebody opens it"
fi

USER_NAME=$(sa_kubectl -n "$NAMESPACE" get secret "$SECRET" -o jsonpath='{.data.user}' 2>/dev/null | base64 -d 2>/dev/null || true)

# The Secret's `user` is the Rancher user id the token was minted as (credential.ts).
if [ -n "$FOR_USER" ] && [ "$USER_NAME" != "$FOR_USER" ]; then
  give_up 4 "the credential is ${USER_NAME:-nobody's}, not $FOR_USER's, so nothing is run with it"
fi

if [ -z "$RANCHER_URL" ]; then
  give_up 5 "RANCHER_URL is not set on this pod, so there is no address to point a credential at"
fi

# Asked rather than assumed (install-onboarding F25): a token past its twelve hours, or revoked, is still in
# the Secret, and saying "acting as" over it sent agents into 401s with nothing pointing at why. One short
# request; without curl, or with Rancher not answering, the old line stands.
rancher_answer() {
  command -v curl >/dev/null 2>&1 && curl -sk -o /dev/null -w '%{http_code}' --max-time 5 \
    -H "Authorization: Bearer $TOKEN" "$RANCHER_URL/v3/users?me=true" 2>/dev/null || true
}

# Unattended, asked first, so a refused token is neither run with nor written over what a pane has.
ANSWER=""
if [ -n "$FOR_USER" ]; then
  ANSWER=$(rancher_answer)
  [ "$ANSWER" = 401 ] && give_up 6 "the credential for $FOR_USER has expired or was revoked, so nothing is run with it"
fi

# Written whole and moved into place, so a second pane starting mid-write reads either the old file or the new one and
# never a half of either. 0600 and the pane user's before the token is in it: agents-api ends a run that takes over
# 5 s, and one as root that got no further than the rename left a file no pane could read.
write_private() {
  dest=$1
  dir=$(dirname "$dest")
  tmp="$dest.$$"

  mkdir -p "$dir"
  # What a killed run left, each with a token in it: this script's own, named for a process that has gone.
  for old in "$dest".[0-9]*; do
    case "${old##*.}" in *[!0-9]*) continue ;; esac
    if [ ! -d "/proc/${old##*.}" ] && grep -qs -e 'k8s/clusters/local$' -e '^RANCHER_TOKEN=' "$old"; then
      rm -f "$old" || true
    fi
  done
  rm -f "$tmp"
  (umask 077 && : > "$tmp")
  if [ "$(id -u)" = 0 ]; then
    chown node:node "$dir" "$tmp" 2>/dev/null || true
  fi
  cat > "$tmp"
  mv "$tmp" "$dest"
}
trap 'rm -f "$HOME_DIR/.kube/config.$$" "$HOME_DIR/.rancher/env.$$"' EXIT
trap 'exit 1' HUP INT TERM

# `insecure-skip-tls-verify`, because RANCHER_URL is the node's address and Rancher's
# certificate is issued for its hostname. This is the same hop the browser makes and the same
# one every curl in the seeded CLAUDE.md makes with -k; pretending otherwise would mean shipping
# a kubeconfig that cannot connect.
write_private "$HOME_DIR/.kube/config" <<EOF
apiVersion: v1
kind: Config
clusters:
- name: rancher
  cluster:
    server: $RANCHER_URL/k8s/clusters/local
    insecure-skip-tls-verify: true
contexts:
- name: rancher
  context:
    cluster: rancher
    user: rancher
current-context: rancher
users:
- name: rancher
  user:
    token: $TOKEN
EOF

# Sourced rather than exported, because tmux passes this script's environment into a session it
# creates and not into one it attaches to - so a pane that came back from a reload would have
# had the variables and the next one would not. A file both of them read has no such difference.
write_private "$HOME_DIR/.rancher/env" <<EOF
# Sourced by a pane: . ~/.rancher/env
RANCHER_URL=$RANCHER_URL
RANCHER_TOKEN=$TOKEN
export RANCHER_URL RANCHER_TOKEN
EOF

if [ "$(id -u)" = 0 ]; then
  chown -R node:node "$HOME_DIR/.kube" "$HOME_DIR/.rancher" 2>/dev/null || true
fi

[ -n "$FOR_USER" ] || ANSWER=$(rancher_answer)
if [ "$ANSWER" = 401 ]; then
  say "the credential for ${USER_NAME:-the signed-in user} has expired or was revoked; press Renew in Workbench's status chip, or open the agent drawer, then start this conversation again"
else
  say "acting as ${USER_NAME:-the signed-in user}"
fi

# Unattended, the last line says it checked, and for whom. dev-api takes nothing else as written: a pod still on the
# script from before the user id (the minute after a release, until /seed syncs) ignored it and answered 0 over
# whatever the Secret held, someone else's included, and must never be taken for one that checked.
if [ -n "$FOR_USER" ]; then
  echo "checked $FOR_USER"
fi
