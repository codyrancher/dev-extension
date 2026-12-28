#!/bin/sh
# Ends the browser tunnels of an earlier release, and opens none.
#
# This was a loop that put the first administrator's browser, with full control over it, at 127.0.0.1:9223 in every
# workspace on another cluster, whoever owned it, with no proof asked. A workspace reaches a browser through dev-api's
# /browser/cdp, which asks for a command's proof and picks the browser of the person it names (browserRelayPerson). A
# tunnel must not lead there either: dev-api tells its callers apart by their pod, so whatever came through this one
# would be taken for the person whose pod this is.
#
# boot.sh still runs this, and stays as it is because a change to it ends every conversation. agents-api runs it at each
# of its starts too (state-api.mjs), since an update never restarts this pod and an old loop would go on.
#
# $1 is the agent's folder, which held the tunnels' keypair.
DIR=${1:-/workspace}/.tunnel

# The loop first, then each ssh it left behind: a loop still running would only start another.
for kind in loop tunnel; do
  for at in /proc/[0-9]*; do
    pid=${at#/proc/}
    [ "$pid" = "$$" ] && continue
    case "$kind $(tr '\0' ' ' 2>/dev/null <"$at/cmdline")" in
      "loop /bin/sh $0 " | "tunnel ssh "*" -i $DIR/id "*) kill "$pid" 2>/dev/null && echo "ended $kind $pid" ;;
    esac
  done
done

# The key opened root in those workspaces, to this pod alone.
rm -f "$DIR/id" "$DIR/id.pub" "$DIR"/*.pid
rmdir "$DIR" 2>/dev/null
exit 0
