#!/bin/sh
# The adopted pod's claude and agy, copied where every person's own pod reads them (multi-user phase 3, P3.2; D2).
#
#   /bin/sh /seed/share-tools.sh [<home>] [<tools folder>]
#
# Run in the adopted pod by dev-api (exec) before a person's pod starts. The home defaults to the adopted pod's own,
# and the folder to the node's `<NODE_ROOT>/tools`, which this pod sees under its extensions mount (agent.ts
# AGENT_EXT_MOUNT). A person's pod mounts that folder read-only at /opt/dev-tools, and person-boot.sh links each CLI
# from the person's home. One copy per node, and only this pod ever updates it.
#
# A binary is copied only when it changed: the source is the file the home's link resolves to, and what was copied is
# remembered as that file's path, size and time beside the copy (`.<name>.from`). The copy is written under another
# name and renamed into place, so a pod never runs half a file, and a claude already running keeps the file it opened.
# Only a single native binary is shared. npm's claude is a script that needs its node_modules beside it, which one file
# cannot carry, so that one is skipped and said.
#
# One line per CLI on stdout: `shared <name>`, `kept <name>`, `missing <name>` or `skipped <name>: <why>`.
set -e

FROM=${1:-/workspace/.home}
TO=${2:-/workspace/extensions/tools}

mkdir -p "$TO"
chmod 755 "$TO"

for name in claude agy; do
  # Left by a copy cut off half way: never a name a pod runs.
  rm -f "$TO/.$name.tmp."*

  src=$(readlink -f "$FROM/.local/bin/$name" 2>/dev/null || true)

  if [ -z "$src" ] || [ ! -f "$src" ] || [ ! -x "$src" ]; then
    echo "missing $name"
    continue
  fi
  if ! head -c 4 "$src" | grep -aq ELF; then
    echo "skipped $name: not a single binary ($src)"
    continue
  fi

  from="$src $(stat -c '%s %Y' "$src")"

  if [ -x "$TO/$name" ] && [ "$(cat "$TO/.$name.from" 2>/dev/null)" = "$from" ]; then
    echo "kept $name"
    continue
  fi

  cp "$src" "$TO/.$name.tmp.$$"
  chmod 755 "$TO/.$name.tmp.$$"
  mv -f "$TO/.$name.tmp.$$" "$TO/$name"
  printf '%s\n' "$from" > "$TO/.$name.from"
  echo "shared $name"
done
