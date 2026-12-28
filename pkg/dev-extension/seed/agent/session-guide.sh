#!/bin/sh
# The guide a conversation reads before it is asked anything (session-claude.md, rendered), written where its CLI
# looks for it. Run before every start: by shell.sh for a pane, and by agents-api for a structured chat.
#
#   /bin/sh /seed/session-guide.sh <workdir> <home> <shell-prefix>
#
# A session in a directory of its own would otherwise start knowing nothing about the cluster it is in and re-derive
# it, badly, every time. Copied rather than linked so a session can edit its own.
#
# Whether an existing one may be replaced depends on whose it is:
#
# - A directory one conversation has to itself (an extension's tree, a per-session directory) holds that
#   conversation's copy, which somebody may have edited on purpose: written once and left alone.
# - The agent's conversations share one directory, and nobody owns its file. Written once, the guidance froze on the
#   day the pod was created (an agent was told the Studio's API was closed to it, hours after it was given a
#   credential that opens it). So it is refreshed on every start: it is the product's account of the pod.
# - A private workspace's tree (`<root>/<name>/work`, multi-user P3.10) is the person's own, as a checkout is, so the
#   guide goes beside it, in the workspace's folder, where claude reads it from the tree all the same; refreshed as
#   the shared directory's is, since nobody writes that folder's copy but this.
# - A workspace conversation (a shell prefix) runs in somebody else's tree, which has its own CLAUDE.md: a copy of
#   this pod's would mislead the conversation and show up as a change to the checkout. Never touched.
#
# Rendered with the values of whoever opened the panel (their git identity, GitHub login and attribution preference,
# and the cluster's settings), read with the credential rancher-credential.sh writes, so it runs after that:
# session-render.mjs. When that fails, a guide already there is kept: the template with only its markers taken out has
# both sides of every {{#if}}, so it contradicts itself, and it is written only where there is no guide yet.
WORKDIR=$1
HOME_DIR=$2
SHELL_PREFIX=$3
SEED=$(dirname "$0")

GUIDE_DIR=$WORKDIR
PRIVATE_NAME=${WORKDIR#"$(dirname "$HOME_DIR")"/}
PRIVATE_NAME=${PRIVATE_NAME%/work}
case "$PRIVATE_NAME" in
  ''|*[!a-z0-9-]*|-*|*-) ;;
  *) if [ "$WORKDIR" = "$(dirname "$HOME_DIR")/$PRIVATE_NAME/work" ]; then GUIDE_DIR=$(dirname "$WORKDIR"); fi ;;
esac

[ -f "$SEED/session-claude.md" ] && [ -z "$SHELL_PREFIX" ] || exit 0
if [ "$GUIDE_DIR" = "$WORKDIR" ] && [ -f "$WORKDIR/CLAUDE.md" ]; then
  case "$WORKDIR" in
    */conversations) ;;
    *) exit 0 ;;
  esac
fi

if env "HOME=$HOME_DIR" node "$SEED/session-render.mjs" "$SEED/session-claude.md" > "$GUIDE_DIR/CLAUDE.md.new" 2>/dev/null && [ -s "$GUIDE_DIR/CLAUDE.md.new" ]; then
  mv "$GUIDE_DIR/CLAUDE.md.new" "$GUIDE_DIR/CLAUDE.md"
else
  rm -f "$GUIDE_DIR/CLAUDE.md.new"
  [ ! -s "$GUIDE_DIR/CLAUDE.md" ] || exit 0
  sed -e 's/{{[^}]*}}//g' "$SEED/session-claude.md" > "$GUIDE_DIR/CLAUDE.md"
fi

if [ "$(id -u)" = 0 ]; then
  chown node:node "$GUIDE_DIR/CLAUDE.md"
fi
