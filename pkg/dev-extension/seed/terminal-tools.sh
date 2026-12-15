#!/bin/sh
# What a terminal tab needs, on top of what the dev server needs: tmux, so a
# session outlives the browser tab that opened it, and the claude CLI, which is
# what actually runs in the pane.
#
# Both land in the container filesystem, which a restart throws away, so this
# runs on every boot. It is called twice, deliberately:
#
#   - from boot.sh, in the background, because the dev server does not depend on
#     any of it and must not wait for it;
#   - from shell.sh, in the foreground, so a tab opened before the background
#     run finished waits here, where the waiting is visible, rather than landing
#     in a pane with no claude in it.
#
# Neither caller installs anything itself. The install runs in one process of its own, started
# detached (`terminal-tools.sh --install`, at the bottom) and holding the lock, and every caller
# waits for that one. Lap 6 of the fresh-install test (2026-12-05) is why: each sign-in's `shell.sh start`
# ran the install in its own foreground, agents-api gave up on it after 50 s and left it running,
# and two minutes later it took the lock over from the boot's install, which was alive and
# downloading, and downloaded the same 428 MB into the same file. Three downloads wrote over each
# other, every checksum failed, and Claude Code landed 56 minutes after its install began.
set -e

LOCK=${TOOLS_LOCK:-/tmp/terminal-tools.lock}

# What the install is doing, for agents-api's GET /tools (agent-tools.mjs reads it), which the sign-in shows while it
# waits. In the container filesystem like the lock, because an install is this container's.
STATE=${TOOLS_STATE:-/tmp/terminal-tools.state}
INSTALL_LOG=${TOOLS_LOG:-/tmp/terminal-tools.install.log}

# How long a caller waits for the install, in seconds; 0 is until it ends. shell.sh's `start` passes a bound under
# agents-api's 50 s and then exits 75, still installing, which agents-api answers as such (lap 6's T1).
WAIT_MAX=${TOOLS_WAIT:-0}

# Which home the tools are installed into and run with. HOME_DIR is passed by shell.sh, since
# which directory outlives the pod depends on which kind of pod this is: /app for a dev server,
# /workspace for the agent. The default is for the background run from boot.sh, which is a dev
# server's.
APP_HOME=${HOME_DIR:-/app/.home}
CLAUDE_BIN="$APP_HOME/.local/bin/claude"
AGY_BIN="$APP_HOME/.local/bin/agy"
CLAUDE_RELEASES=https://downloads.claude.ai/claude-code-releases

# Run something as the node user, with the home and the PATH a pane will have.
#
# Every pane is that user - claude refuses --dangerously-skip-permissions as root, and the files
# it edits are the ones webpack is watching - so anything installed into a home has to be
# installed by the user who will run it. The exec subresource arrives as root; boot.sh calls
# this before it drops.
as_node() {
  # TRUST_DIRS is forwarded here rather than by the one caller that sets it, because
  # `VAR=x some_function` does not reliably export VAR to what the function then runs.
  if [ "$(id -u)" = 0 ]; then
    setpriv --reuid=1000 --regid=1000 --init-groups \
      env "HOME=$APP_HOME" "PATH=$APP_HOME/.local/bin:$PATH" "TRUST_DIRS=${TRUST_DIRS:-}" sh -c "$1"
  else
    env "HOME=$APP_HOME" "PATH=$APP_HOME/.local/bin:$PATH" "TRUST_DIRS=${TRUST_DIRS:-}" sh -c "$1"
  fi
}

# A claude a pane can run. The native one in the pane's home is what the install puts there, but a pane runs whichever
# `claude` its PATH finds (claude-session.sh), so a copy npm put in /usr/local/bin counts too, once it answers. Lap 6:
# npm's copy landed after three failed downloads, only ~/.local/bin was looked in, and the next sign-in began a fourth.
have_claude() {
  [ -x "$CLAUDE_BIN" ] && return 0
  found=$(command -v claude 2>/dev/null) || return 1
  timeout 30 "$found" --version >/dev/null 2>&1
}

# Is there anything to do at all?
#
# Asked before the lock is touched, and that ordering is the point. Everything the lock
# protects is an install, so a tab opening in a pod that finished installing hours ago has
# nothing to serialise with anybody - and a pod is in that state for all but the first few
# minutes of its life. Taking a lock to discover there is no work is how one wedged tab used to
# block every tab after it.
have_tools() {
  command -v tmux >/dev/null 2>&1 &&
    { [ "${TOOLS_NO_CLAUDE:-0}" = 1 ] || [ -n "${TOOLS_SHARED:-}" ] || have_claude; } &&
    command -v kubectl >/dev/null 2>&1
}

# Antigravity, asked for and missing. Installed beside claude, but nothing waits for it: a pane held with it says so
# itself when it is not there (agy-session.sh).
want_agy() {
  [ "${TOOLS_NO_CLAUDE:-0}" != 1 ] && [ -z "${TOOLS_SHARED:-}" ] && [ "${TOOLS_AGY:-0}" = 1 ] && [ ! -x "$AGY_BIN" ]
}

# The lock's holder, and whether it is an install still running. From /proc rather than kill -0, which a caller that is
# not root cannot send to root's installer, and by its command line (`terminal-tools.sh --install`, which no caller
# has), since a pid is reused once its process has gone, and in a container soon.
#
# A live holder is never taken over (lap 6: "held for two minutes; taking it over" while it was downloading). The
# takeover was for a holder wedged on a write into a pty nobody read; the installer writes only to its log, and each
# of its downloads and its apt has a time limit, so it always ends.
holder() {
  cat "$LOCK/pid" 2>/dev/null || true
}

holder_alive() {
  h=$(holder)
  [ -n "$h" ] && [ "$h" != "$$" ] && [ -r "/proc/$h/cmdline" ] && tr '\0' ' ' 2>/dev/null < "/proc/$h/cmdline" | grep -q 'terminal-tools\.sh --install'
}

state_of() {
  sed -n "s/^$1=//p" "$STATE" 2>/dev/null | head -1
}

# How far the install has got, for the one line a caller that gives up prints: "Claude Code, 52 of 151 MB so far".
progress() {
  file=$(state_of file)
  bytes=0
  total=''
  if [ -n "$file" ] && [ -f "$file.zst" ]; then
    bytes=$(stat -c %s "$file.zst" 2>/dev/null || echo 0)
    total=$(state_of zstTotal)
  elif [ -n "$file" ] && [ -f "$file" ]; then
    bytes=$(stat -c %s "$file" 2>/dev/null || echo 0)
    total=$(state_of total)
  fi
  case "$(state_of step)" in
    claude | npm)
      if [ "$bytes" -gt 0 ] && [ -n "$total" ]; then
        echo "Claude Code, $((bytes / 1000000)) of $((total / 1000000)) MB so far"
      else
        echo "Claude Code"
      fi
      ;;
    apt) echo "its packages" ;;
    kubectl) echo "kubectl" ;;
    *) echo "its tools" ;;
  esac
}

# The installer, below this. It is only ever run by start_installer, detached.

# One key=value a line: what runs now (`step`: apt, claude, npm, agy, kubectl, then done or failed), since when, the
# download it writes and how big that will be, and the last failure. Written whole and moved into place, so a reader
# never sees half of it.
say_state() {
  {
    echo "pid=$$"
    echo "since=$INSTALL_SINCE"
    echo "step=$1"
    echo "stepSince=$(date +%s)"
    echo "file=${DOWNLOAD_FILE:-}"
    echo "total=${DOWNLOAD_TOTAL:-}"
    echo "zstTotal=${DOWNLOAD_ZST_TOTAL:-}"
    echo "version=${CLAUDE_VERSION:-}"
    echo "attempt=${ATTEMPT:-0}"
    echo "error=$(printf '%s' "${LAST_ERROR:-}" | tr '\n' ' ' | cut -c1-300)"
  } > "$STATE.$$" 2>/dev/null && mv -f "$STATE.$$" "$STATE" 2>/dev/null || true
}

manifest_size() {
  curl -fsSL --max-time 30 "$CLAUDE_RELEASES/$CLAUDE_VERSION/$1" 2>/dev/null | tr -d '\n\r\t ' |
    sed -n "s/.*\"$2\":{[^{}]*\"size\":\([0-9][0-9]*\).*/\1/p" | head -1
}

# Which file Claude's installer will download and how big it is, from the release's own manifests, so the progress can
# say "52 of 151 MB". claude.ai/install.sh downloads `claude.zst` when zstd is on the PATH and the raw binary otherwise,
# into ~/.claude/downloads/claude-<version>-<platform>[.zst]. A guess that turns out wrong only costs the numbers.
claude_download() {
  CLAUDE_VERSION=$(curl -fsSL --max-time 30 "$CLAUDE_RELEASES/latest" 2>/dev/null | head -c 64 || true)
  case "$CLAUDE_VERSION" in
    [0-9]*.[0-9]*.[0-9]*) ;;
    *) CLAUDE_VERSION=''; return 0 ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) platform=linux-x64 ;;
    arm64 | aarch64) platform=linux-arm64 ;;
    *) return 0 ;;
  esac
  if [ -f /lib/libc.musl-x86_64.so.1 ] || [ -f /lib/libc.musl-aarch64.so.1 ]; then
    platform="$platform-musl"
  fi
  DOWNLOAD_FILE="$APP_HOME/.claude/downloads/claude-$CLAUDE_VERSION-$platform"
  DOWNLOAD_TOTAL=$(manifest_size manifest.json "$platform" || true)
  if command -v zstd >/dev/null 2>&1; then
    DOWNLOAD_ZST_TOTAL=$(manifest_size manifest.zst.json "$platform" || true)
  fi
}

# ForceIPv4 and a connect timeout, because that is what hung: the pod resolves the Debian
# mirror to an IPv6 address it has no route to, and apt has no timeout of its own - one
# `update` sat there for twenty-five minutes with every terminal in the pod queued behind
# it, each printing that it was waiting for an install.
# Bounded, and tried twice. The timeouts on the apt options cover the HTTP fetch and nothing
# else: after a pod restart `apt-get update` sat for twenty minutes inside gpgv, and every
# conversation in the pod read "Not running" until somebody killed it by hand. A pane cannot
# run without tmux, so this is the one install that must not be allowed to hang.
APT="timeout 150 apt-get -o Acquire::ForceIPv4=true -o Acquire::http::Timeout=20 -o Acquire::Retries=1 -o DPkg::Lock::Timeout=60"
APT_UPDATED=''

install_tmux() {
  echo "[tools] installing tmux"
  say_state apt
  # apt runs one at a time. The pod's own boot is usually in it already, and on a slow network
  # its `update` takes minutes; wait for it (ten at most) rather than fail on its lock - and
  # stop waiting the moment tmux is there, whoever installed it.
  w=0
  while pgrep -x apt-get >/dev/null 2>&1 && [ "$w" -lt 40 ]; do
    command -v tmux >/dev/null 2>&1 && break
    sleep 3
    w=$((w + 1))
  done
  command -v tmux >/dev/null 2>&1 && return 0
  for attempt in 1 2; do
    $APT update -qq </dev/null && APT_UPDATED=yes
    $APT install -y -qq tmux </dev/null && break
    echo "[tools] tmux did not install (attempt $attempt)"
    sleep 5
  done
  if ! command -v tmux >/dev/null 2>&1; then
    LAST_ERROR='tmux did not install'
    echo "[tools] tmux did not install; the pane cannot run without it"
  fi
}

# zstd, so Claude's installer downloads the compressed binary: 151 MB rather than 428 (2.1.337). Best effort, and on
# its own apt run, so a mirror without it never costs tmux.
install_zstd() {
  command -v zstd >/dev/null 2>&1 && return 0
  echo "[tools] installing zstd, so Claude Code downloads compressed"
  say_state apt
  [ -n "$APT_UPDATED" ] || { $APT update -qq </dev/null && APT_UPDATED=yes; } || true
  $APT install -y -qq zstd </dev/null || echo "[tools] zstd did not install; Claude Code downloads at full size"
}

# The native installer, into the pane's own durable home, and it is worth saying what that
# buys over the `npm install -g` it replaces. `claude doctor` in a pod used to report
# `npm-global` and a warning - "can't auto-update: npm global folder isn't writable" - because
# /usr/local/lib belongs to root and the pane does not, so the CLI in here could never take an
# update. The harness's own claude reports `native`, and now so does this. It also lands on
# the hostPath, so a pod restart no longer spends a minute reinstalling it.
#
# Tried twice. Its installer's curl has no time limit of its own, and a slow link is not a reason to start a download
# again from nothing, so a download is ended only when it stops moving: under 1 KB/s for three minutes, by curl itself
# through a config file of its own (CURL_HOME), and the whole run within an hour so the lock is never held for ever.
# npm stays as the fallback rather than the default: it reaches a different host, so the two do not fail together, and
# a pane with a slightly older claude in it beats a pane with none.
CURL_STALL=/tmp/terminal-tools-curl

install_claude() {
  echo "[tools] installing the claude cli (this takes a moment)"
  claude_download
  mkdir -p "$CURL_STALL" && printf 'speed-limit = 1024\nspeed-time = 180\n' > "$CURL_STALL/.curlrc" && chmod -R a+rX "$CURL_STALL" || true
  for ATTEMPT in 1 2; do
    say_state claude
    out=$(as_node "curl -fsSL --max-time 60 https://claude.ai/install.sh | CURL_HOME=$CURL_STALL timeout 3600 bash -s latest" 2>&1) || true
    printf '%s\n' "$out"
    [ -x "$CLAUDE_BIN" ] && return 0
    LAST_ERROR=$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)
    LAST_ERROR=${LAST_ERROR:-the native installer did not land}
    echo "[tools] the native installer did not land (attempt $ATTEMPT): $LAST_ERROR"
  done
  have_claude && return 0
  echo "[tools] falling back to npm"
  say_state npm
  if out=$(timeout 900 npm install -g --silent @anthropic-ai/claude-code 2>&1); then
    printf '%s\n' "$out"
  else
    printf '%s\n' "$out"
    LAST_ERROR="npm: $(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -1)"
  fi
}

install_all() {
  INSTALL_SINCE=$(date +%s)
  LAST_ERROR=''
  say_state start

  command -v tmux >/dev/null 2>&1 || install_tmux

  # Not every pod that runs this needs a claude in it.
  #
  # dev-extension's workspaces are the case: their conversations run in the agent pod now, and a
  # command only comes back here through a tunnel, so the CLI would be 400 MB of hostPath per
  # workspace that nothing ever executes - twice that once it takes an update, since installs
  # accumulate. They set TOOLS_NO_CLAUDE=1 and get tmux, kubectl and the rest.
  if [ "${TOOLS_NO_CLAUDE:-0}" = 1 ]; then
    echo "[tools] skipping the claude cli (TOOLS_NO_CLAUDE)"
  elif [ -n "${TOOLS_SHARED:-}" ]; then
    # A person's own pod (multi-user phase 3): claude and agy are the adopted pod's, copied to the node's shared folder
    # and linked from this home (person-boot.sh). A pane started before the first copy says it has no claude, rather
    # than download one into every person's home.
    echo "[tools] claude and agy are the shared copies in $TOOLS_SHARED"
  elif ! have_claude; then
    install_zstd
    install_claude
  fi

  # Antigravity, for a pane held with it instead.
  #
  # Only when asked for (TOOLS_AGY=1), and not at all where claude is skipped: it is another
  # couple of hundred megabytes per pod of a CLI most panes will not run, and the pods that skip
  # claude skip it because nothing in them executes a CLI at all. Its installer is the same shape
  # as claude's - a script that drops a single static binary into the pane's own durable home -
  # so it lands beside it on the hostPath and survives a pod restart the same way.
  #
  # A failure here is not fatal: agy-session.sh says so in the pane and drops to a shell, which
  # is a better answer than a pod that will not start.
  if want_agy; then
    echo "[tools] installing the antigravity cli (this takes a moment)"
    say_state agy
    # `--dir`, and ONLY `--dir`: this installer takes `-d/--dir` and `-h/--help` and nothing else.
    # It was called with claude's flags (`--skip-aliases --skip-path`), and an unknown option makes
    # it print its usage and exit 0 - so every pod that asked for agy got a clean log, a success,
    # and no binary. The directory is named rather than left to the installer's default for the
    # same reason claude's is: the pane's home is a hostPath, and that is what survives the pod.
    as_node "mkdir -p '$APP_HOME/.local/bin' && curl -fsSL https://antigravity.google/cli/install.sh | timeout 1800 bash -s -- --dir '$APP_HOME/.local/bin'" || true

    if [ ! -x "$AGY_BIN" ]; then
      echo "[tools] the antigravity installer did not land; panes asking for it will say so"
    fi
  fi

  # A pod that was started before the native install keeps its npm copy in the container filesystem until
  # it restarts, and `claude doctor` calls that a leftover - correctly, since two claudes on one
  # PATH is a coin toss about which one a pane gets. Only when the native one is actually there,
  # so a pod that fell back to npm above keeps the only claude it has.
  if [ -x "$CLAUDE_BIN" ] && [ "$(id -u)" = 0 ] && [ -e /usr/local/bin/claude ]; then
    echo "[tools] removing the npm copy this pod installed before"
    npm -g uninstall @anthropic-ai/claude-code >/dev/null 2>&1 || rm -f /usr/local/bin/claude
  fi

  # kubectl, so the pod's own ServiceAccount is usable from a terminal. It needs
  # no configuration: in-cluster credentials are mounted and client-go finds them,
  # which is the whole reason the terminals can manage the cluster at all.
  #
  # Pinned to the cluster's version rather than "stable", so what a terminal gets
  # does not change under it on a day when upstream moves.
  if ! command -v kubectl >/dev/null 2>&1; then
    echo "[tools] installing kubectl"
    say_state kubectl
    if ! { curl -sSL --max-time 600 -o /usr/local/bin/kubectl "https://dl.k8s.io/release/v1.36.1/bin/linux/amd64/kubectl" &&
      chmod 0755 /usr/local/bin/kubectl; }; then
      rm -f /usr/local/bin/kubectl
      LAST_ERROR='kubectl did not download'
      echo "[tools] kubectl did not install"
    fi
  fi

  if have_tools; then
    LAST_ERROR=''
    say_state done
    echo "[tools] installed"
  else
    LAST_ERROR=${LAST_ERROR:-something the pane needs did not install}
    say_state failed
    echo "[tools] the install did not finish: $LAST_ERROR"
  fi
}

# Only what this process owns. Deleting a lock somebody else holds is how lap 6 had no lock at all while one install
# still ran, and the next caller took it at once.
release_lock() {
  if [ "$(holder)" = "$$" ]; then
    rm -rf "$LOCK"
  fi
}

# The lock, or nothing: a live holder is somebody else's install, and this one leaves. A holder that has gone, or a lock
# that never said who held it for half a minute (a process stopped between its mkdir and its pid), is cleared.
take_lock() {
  tries=0
  until mkdir "$LOCK" 2>/dev/null; do
    if holder_alive; then
      echo "[tools] the install in pid $(holder) holds the lock; leaving it to finish"
      return 1
    fi
    tries=$((tries + 1))
    if [ -n "$(holder)" ] || [ "$tries" -gt 10 ]; then
      echo "[tools] the install holding this lock is gone; clearing it"
      rm -rf "$LOCK"
    else
      sleep 3
    fi
    [ "$tries" -le 30 ] || return 1
  done
  echo $$ > "$LOCK/pid"
}

# Its own session, its output into a file and nothing on its input, so no tab's pty or exec's pipe can stall it, and no
# caller's time limit or hang-up ends it: the install carries on whoever stops waiting.
start_installer() {
  echo "[tools] installing in the background; its log is $INSTALL_LOG"
  if command -v setsid >/dev/null 2>&1; then
    setsid /bin/sh "$0" --install >>"$INSTALL_LOG" 2>&1 </dev/null &
  else
    nohup /bin/sh "$0" --install >>"$INSTALL_LOG" 2>&1 </dev/null &
  fi
}

if [ "${1:-}" = --install ]; then
  # Every step checks its own result and says it in the state file; nothing here may stop half way.
  set +e
  take_lock || exit 0
  trap release_lock EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  echo "[tools] $(date -u +%FT%TZ) install started in pid $$"
  install_all
  exit 0
fi

if have_tools; then
  if want_agy && ! holder_alive; then
    start_installer
  fi
else
  waited=0
  if ! holder_alive; then
    start_installer
    # It takes the lock within a moment of starting; until then there is nothing to wait on, unless it is already done.
    while ! holder_alive && [ "$waited" -lt 10 ] && ! have_tools; do
      sleep 1
      waited=$((waited + 1))
    done
  fi
  said=''
  while holder_alive; do
    if [ "$WAIT_MAX" -gt 0 ] && [ "$waited" -ge "$WAIT_MAX" ]; then
      # The line agents-api answers with (the last on stderr), and what the sign-in recognises: "still being installed".
      echo "The pane's tools are still being installed in this pod ($(progress)). The install carries on by itself; start the pane again when it has finished." >&2
      exit 75
    fi
    if [ -z "$said" ]; then
      echo "[tools] another install is running, waiting for it"
      said=yes
    elif [ $((waited % 60)) -lt 3 ]; then
      # Once a minute rather than every three seconds: it was the repetition that filled a pty nobody read.
      echo "[tools] still installing: $(progress)"
    fi
    sleep 3
    waited=$((waited + 3))
  done
  if ! have_tools; then
    err=$(state_of error)
    echo "[tools] the install did not finish: ${err:-see $INSTALL_LOG}" >&2
    exit 1
  fi
fi

# Answer claude's first-run questions before it can ask them, so a tab opens on
# a prompt or a login rather than on a theme picker. Idempotent, and a no-op
# once the flags are set, so it is safe to run on every boot and every tab.
#
# As the node user: this writes into the home claude runs with, and a root-owned
# .claude.json is one claude cannot then update. APP_HOME is set at the top of this file.
#
# TRUST_DIRS is the pane's own directory, passed by shell.sh, so the folder the
# tab is about to open in is one claude already trusts rather than one it stops
# and asks about.
if [ "${TOOLS_NO_CLAUDE:-0}" != 1 ]; then
  as_node "node /seed/claude-defaults.mjs"
fi

echo "[tools] ready"
