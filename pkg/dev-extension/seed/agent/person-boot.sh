#!/bin/sh
# Entrypoint for a person's own agent pod (multi-user phase 3, P3.2; designs/multi-user/phase3-plan.md 2.1, D2).
#
# boot.sh's part that is about one person: their tools, their panes and their MCP servers. The node-wide jobs boot.sh
# also starts (the downstream mounts, the browser tunnel, the registrar, the dedupe, the git store, the artifacts)
# stay the adopted pod's (decision 3). This pod has no privilege to mount anything, and each of those jobs exists to run
# once per node, not once per person.
#
# The claude and agy CLIs are never installed here. share-tools.sh, run by dev-api in the adopted pod before this pod
# starts, copies that pod's binaries into the node's shared tools folder. The folder is mounted read-only at
# TOOLS_SHARED and linked from this home, so a person costs no copy of either. TOOLS_SHARED in the pod's environment
# also tells terminal-tools.sh not to install them, and DISABLE_AUTOUPDATER keeps claude from updating a file it cannot
# write.
#
# Root, like boot.sh and for its reason: the apt install below. Every pane drops to the node user (shell.sh). The
# paths default to the pod's and the PERSON_BOOT_* waits to boot.sh's; a test sets both to run this in a folder.
set -e

WORKSPACE=${WORKSPACE:-/workspace}
AGENT_HOME="$WORKSPACE/.home"
TOOLS_SHARED=${TOOLS_SHARED:-/opt/dev-tools}
SEED=${SEED:-/seed}

mkdir -p "$WORKSPACE/sessions" "$AGENT_HOME/.local/bin"

# A link per CLI, made again on every boot, so a home that once held a CLI of its own takes the shared one. agy is
# linked whether or not it was shared: a link to nothing is a pane that says agy is missing (agy-session.sh).
for name in claude agy; do
  ln -sfn "$TOOLS_SHARED/$name" "$AGENT_HOME/.local/bin/$name"
done

if [ "$(id -u)" = 0 ]; then
  chown node:node "$WORKSPACE" "$WORKSPACE/sessions" "$AGENT_HOME" "$AGENT_HOME/.local" "$AGENT_HOME/.local/bin"
  chown -h node:node "$AGENT_HOME/.local/bin/claude" "$AGENT_HOME/.local/bin/agy"
fi

# tmux, kubectl and the rest, in the background as in boot.sh. A pane opened before the install ends waits for it in
# shell.sh, where the waiting is visible.
HOME_DIR="$AGENT_HOME" TOOLS_SHARED="$TOOLS_SHARED" /bin/sh "$SEED/terminal-tools.sh" >"$WORKSPACE/.terminal-tools.log" 2>&1 &

# The panes that were running when this pod last stopped come back on their own, as boot.sh brings back the adopted
# pod's (shell.sh records each one in /workspace/.panes/<session>, one argument per line). A pod stopped for being idle
# had none running, so this restores only what a restart cut off.
(
  n=0
  while ! command -v tmux >/dev/null 2>&1 || [ ! -x "$AGENT_HOME/.local/bin/claude" ]; do
    n=$((n + 1))
    [ "$n" -gt "${PERSON_BOOT_TRIES:-90}" ] && { echo "tools never arrived; not restoring panes"; exit 0; }
    sleep "${PERSON_BOOT_SLEEP:-10}"
  done
  for f in "$WORKSPACE"/.panes/*; do
    [ -f "$f" ] || continue
    S=$(sed -n 1p "$f"); W=$(sed -n 2p "$f"); H=$(sed -n 3p "$f"); P=$(sed -n 5p "$f")
    C=$(sed -n 6p "$f")
    [ -n "$S" ] || continue
    echo "$(date -u +%FT%TZ) restoring pane $S in $W with ${C:-claude}"
    /bin/sh "$SEED/shell.sh" "$S" "$W" "$H" start "$P" "${C:-claude}" || echo "  could not restore $S"
    sleep "${PERSON_BOOT_STAGGER:-2}"
  done
  echo "$(date -u +%FT%TZ) done"
) >"$WORKSPACE/.panes.log" 2>&1 &

# The container's only remaining job is to stay up and reap, as boot.sh's last line says at length: ignoring SIGCHLD
# reaps every orphan, and SIGTERM is handled because PID 1 has no default for it. agent.ts splices the MCP refresher in
# before this line (agent-mcp.ts withMcpBoot), so it must stay the only line that starts with exec.
exec python3 -c '
import signal, sys, time
signal.signal(signal.SIGCHLD, signal.SIG_IGN)
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
while True:
    time.sleep(3600)
'
