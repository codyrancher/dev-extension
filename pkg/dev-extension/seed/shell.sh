#!/bin/sh
# Entrypoint for a terminal tab. The extension's terminal component runs this
# over the Kubernetes exec subresource, with the tab's session id as $1 and,
# optionally, the directory the pane should start in as $2, the home directory
# claude should keep its state in as $3, and what the pane should run as $4
# (claude, shell, or start - see MODE below).
#
# Everything the tab runs comes out of /seed rather than the tree, so a tab
# always starts the scripts the extension last wrote, without a pod restart.
#
# The session is a tmux session, which is the whole persistence story: `-A`
# attaches to it if it is already there and creates it otherwise, so closing the
# browser leaves claude running and reopening the editor lands back in the same
# conversation.
set -e

SESSION=${1:-main}

# Where the pane starts, and what claude is therefore pointed at. The default is
# DevExtension's own source, the tree this pod's dev server is compiling and
# serving, which is what the editor's pane wants.
#
# It is an argument because claude keys its conversation history by working
# directory, so one directory means one conversation, and two panes sharing a
# directory means the second one resumes the first one's conversation rather than
# having its own. The harness gives each terminal tab a directory for exactly
# this reason. Callers that want several independent sessions (the Dev product's
# global terminals) pass one per session; callers that want the source tree pass
# nothing.
#
# The source tree is found rather than named. It used to be spelled out, because every pod
# served the same package; now a pod serves whatever it was seeded, cloned or imported as, and
# the directory is called whatever that package's name is. First directory under /app/pkg, the
# same rule PACKAGE_DIR uses on the other side of this. /app is the fallback's fallback, for a
# pod whose tree has not been written yet - a shell in the wrong directory beats no shell.
WORKDIR=$2

if [ -z "$WORKDIR" ]; then
  # By name first. A pod created before extensions were renamed off their seed holds two package
  # directories, and `head -1` takes them alphabetically - which started demo's assistant in
  # base's tree, so every turn it committed and every file it touched belonged to the wrong
  # extension. The glob stays for an imported repository, whose package keeps its upstream name.
  if [ -n "$EXTENSION_NAME" ] && [ -d "/app/pkg/$EXTENSION_NAME" ]; then
    WORKDIR="/app/pkg/$EXTENSION_NAME"
  else
    WORKDIR=$(ls -d /app/pkg/*/ 2>/dev/null | head -1 | sed 's|/$||')
  fi
  WORKDIR=${WORKDIR:-/app}
fi

# Where claude's login and settings live, which has to be on whatever storage
# outlives the pod or every restart is another /login. It is an argument because
# this script runs in two kinds of pod: the dev server's, whose durable
# directory is /app, and a workspace's, whose is /workspace.
HOME_DIR=${3:-/app/.home}

# How this pane runs commands, when it runs them somewhere else.
#
# A conversation about another product's tree - dev-extension's workspaces - runs claude here,
# in the one pod with the one login, and every command it runs belongs in that workspace's own
# pod, where the dev server, the browser and the toolchain are. $5 is the wrapper that carries a
# command there; claude runs it as CLAUDE_CODE_SHELL_PREFIX, which is a path to a program and
# the command as its one argument. Empty for this pod's own conversations, which have nowhere
# else to be. Read here, before anything asks about it - a later assignment would leave the
# checks above it silently reading an empty one.
SHELL_PREFIX=${5:-}

# Made here as well as by whatever booted the pod, because everything below
# writes into it and a missing one is a login that cannot be saved. Cheap, and
# a no-op on the second tab.
if [ ! -d "$HOME_DIR" ]; then
  mkdir -p "$HOME_DIR"

  if [ "$(id -u)" = 0 ]; then
    chown node:node "$HOME_DIR"
  fi
fi

# A prompt this conversation was opened with, if something queued one. It is a file rather
# than an argument because whoever queues it is not the thing that starts the pane: a page
# writes it into the pod and the pane picks it up whenever it next starts. Beside the home
# directory, so it is on the same storage and outlives a pod restart the way a login does.
QUEUE_DIR="$(dirname "$HOME_DIR")/.queue"
MC_QUEUE="$QUEUE_DIR/$SESSION"

export MC_QUEUE

# The skills this pod's assistant can use, where claude looks for them.
#
# Copied rather than linked, and refreshed on every tab, so an extension picks up
# a corrected skill without a pod restart - the same reasoning as everything else
# coming out of /seed rather than the tree. A skill the assistant cannot find is
# a skill nobody wrote.
SKILL_SEP=__PATH_SEPARATOR__

for f in /seed/skills"$SKILL_SEP"*; do
  [ -f "$f" ] || continue

  # /seed is a read-only ConfigMap mount and a ConfigMap key cannot hold a slash,
  # so a skill arrives as one flat file per path and is un-flattened here, into
  # the one place claude looks and this script can write.
  rel=$(basename "$f" | sed "s|$SKILL_SEP|/|g")
  dest="$HOME_DIR/.claude/$rel"

  mkdir -p "$(dirname "$dest")"
  cp "$f" "$dest"
done

# The skills of the person this agent pod is (multi-user phase 2, P2.7): the shipped ones with the cluster's
# overrides and that person's own, as dev-api answers the agent pod for them (GET /agent-seed/skills, a map of
# `skills/...` paths to their text). Written over the shipped copies above, so the drawer's conversations use the
# skills the pod's person chose rather than whoever set them up first.
#
# Only in the agent pod, which alone has rancher-credential.sh (the credential step below keys on it too): a
# workspace's pane is somebody else's, and dev-api answers a workspace 403 here anyway. The paths this wrote are
# kept in .person-skills, so a skill the person dropped, or the last person's own after Finish names someone else,
# is taken away again; a shipped one is not. Bounded and swallowed: dev-api rolling or down leaves the skills as
# they were, and a pane starts at most five seconds later. dev-api is addressed by its Service, as chat-hook.mjs
# says why, unless CLAUDE_HARNESS_API names another.
if [ -f /seed/rancher-credential.sh ]; then
  env "HOME=$HOME_DIR" node --input-type=module -e '
    import fs from "node:fs";
    import path from "node:path";

    const [url, dir, seed, sep] = process.argv.slice(1);
    const answer = await fetch(url, { signal: AbortSignal.timeout(5000) });
    const files = answer.ok ? await answer.json() : null;

    if (!files || typeof files !== "object" || Array.isArray(files)) {
      process.exit(0);
    }
    const ours = (rel) => /^skills(\/[\w.-]+)+$/.test(rel) && !rel.split("/").some((part) => part === "." || part === "..");
    const now = Object.keys(files).filter((rel) => ours(rel) && typeof files[rel] === "string");
    const shipped = new Set(fs.readdirSync(seed).filter((name) => name.startsWith(`skills${ sep }`)).map((name) => name.split(sep).join("/")));
    const kept = path.join(dir, ".person-skills");
    let before = [];

    fs.mkdirSync(dir, { recursive: true });

    try {
      before = fs.readFileSync(kept, "utf8").split("\n").filter(ours);
    } catch {}
    for (const rel of now) {
      const dest = path.join(dir, rel);

      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, files[rel]);
    }
    for (const rel of before.filter((rel) => !now.includes(rel) && !shipped.has(rel))) {
      fs.rmSync(path.join(dir, rel), { force: true });
    }
    fs.writeFileSync(kept, `${ now.join("\n") }\n`);
  ' "${CLAUDE_HARNESS_API:-http://dev-api.dev-system.svc.cluster.local:8080}/agent-seed/skills" "$HOME_DIR/.claude" /seed "$SKILL_SEP" >/dev/null 2>&1 || true
fi

# Everything in the pane's home has to belong to the pane's user.
#
# The home outlives the pod, so one file written by something running as root - a root exec
# that happened to carry this HOME, a script that forgot to drop - stays root-owned for ever,
# and claude cannot start without writing its own config: EACCES on
# /workspace/.home/.claude.json, from claude-defaults.mjs, killed every conversation in the
# pod until the file was chowned by hand. So the repair covers the config and its lock as well
# as the directory, and it runs on every pane start rather than only when something is wrong.
#
# Antigravity's ~/.gemini the same way: dev-api's usage poll ran agy as root before 0.3.862
# (plan-usage.mjs's agyRunAs), which left cache/onboarding.json root-owned 0600 and brought the
# onboarding wizard back in every agy pane. agyRunAs stops new root writes; this repairs the old
# ones. chown -R acts on a symlink itself rather than its target, so cli.log is safe to include.
if [ "$(id -u)" = 0 ]; then
  for d in "$HOME_DIR/.claude" "$HOME_DIR/.gemini"; do
    [ -d "$d" ] && chown -R node:node "$d" 2>/dev/null || true
  done
  for f in "$HOME_DIR/.claude.json" "$HOME_DIR/.claude.json.backup" "$HOME_DIR/.claude.json.lock"; do
    [ -e "$f" ] && chown -R node:node "$f" 2>/dev/null || true
  done
fi

# A pane started detached (`start`, agents-api's POST /conversations/start) is answered within 50 s, and a first boot's
# install over a slow link takes minutes: that start waits for it 30 s at most, then exits 75 (still installing), which
# agents-api answers as such and the sign-in waits out showing the install's progress (lap 6's T1). A tab waits it out.
TOOLS_WAIT=0
if [ "${4:-}" = start ]; then
  TOOLS_WAIT=30
fi
HOME_DIR="$HOME_DIR" TRUST_DIRS="$WORKDIR" TOOLS_WAIT="$TOOLS_WAIT" /bin/sh /seed/terminal-tools.sh

# A session directory has to exist before tmux is told to start in it, and it has
# to belong to the node user, since everything in the pane is that user and
# claude writes here. Only for a directory this creates: the default is the
# source tree, which boot.sh already handed over.
if [ ! -d "$WORKDIR" ]; then
  mkdir -p "$WORKDIR"

  if [ "$(id -u)" = 0 ]; then
    chown node:node "$WORKDIR"
  fi
fi

# What claude reads before it is asked anything. A session in a directory of its own would
# otherwise start knowing nothing about the cluster it is in and re-derive it, badly, every
# time. Copied rather than linked so a session can edit its own.
#
# Whether an existing one may be replaced depends on whose it is, and the two cases are
# genuinely different.
#
# A directory one conversation has to itself - an extension's tree, or a per-session directory -
# holds that conversation's copy. Editing it is a thing somebody may have done deliberately, so
# it is written once and left alone. The source tree has its own CLAUDE.md, so this is a no-op
# there.
#
# The agent's conversations share one directory, and that changes the answer. Nobody owns the
# file: it was written by whichever conversation happened to start first, and every conversation
# since has read that copy. Writing it once meant the guidance froze on the day the pod was
# created - which is exactly how an agent came to be told the Studio's API was closed to it,
# hours after it had been given a credential that opens it. So there it is refreshed every time
# a pane starts, because what it holds is the product's account of the pod rather than any one
# conversation's notes.
#
# A private workspace's tree (`<root>/<name>/work`, multi-user P3.10) is the person's own, as a checkout is, so the
# guide goes beside it, in the workspace's folder, where claude reads it from the tree all the same; and is refreshed
# as the shared directory's is, since nobody writes that folder's copy but this.
GUIDE_DIR=$WORKDIR
PRIVATE_NAME=${WORKDIR#"$(dirname "$HOME_DIR")"/}
PRIVATE_NAME=${PRIVATE_NAME%/work}
case "$PRIVATE_NAME" in
  ''|*[!a-z0-9-]*|-*|*-) ;;
  *) if [ "$WORKDIR" = "$(dirname "$HOME_DIR")/$PRIVATE_NAME/work" ]; then GUIDE_DIR=$(dirname "$WORKDIR"); fi ;;
esac
if [ -f /seed/session-claude.md ]; then
  REFRESH_CLAUDE_MD=no

  if [ -n "$SHELL_PREFIX" ]; then
    # Somebody else's tree: it has its own CLAUDE.md, written by whoever laid the workspace out,
    # and a copy of this pod's would both mislead the conversation and show up as a change to
    # the checkout.
    REFRESH_CLAUDE_MD=no
  elif [ "$GUIDE_DIR" != "$WORKDIR" ] || [ ! -f "$WORKDIR/CLAUDE.md" ]; then
    REFRESH_CLAUDE_MD=yes
  else
    case "$WORKDIR" in
      */conversations) REFRESH_CLAUDE_MD=yes ;;
    esac
  fi

fi

# The person's Rancher credential, if this pod is the one that has one.
#
# Only the agent pod is seeded with this script, so the guard is what keeps an extension's
# terminal unchanged. It has to run before the claude login below, because that reads a Secret
# with kubectl and this writes the kubeconfig kubectl will then use - see the note there.
if [ -f /seed/rancher-credential.sh ]; then
  /bin/sh /seed/rancher-credential.sh "$HOME_DIR" || true
fi

# The guide itself, written now rather than above because it is rendered with the values of whoever opened the
# panel (their git identity, GitHub login and attribution preference, and the cluster's settings), read with the
# credential just written: session-render.mjs. Without node, the template's markers are taken out and nothing else.
if [ "${REFRESH_CLAUDE_MD:-no}" = yes ]; then
  if env "HOME=$HOME_DIR" node /seed/session-render.mjs /seed/session-claude.md > "$GUIDE_DIR/CLAUDE.md.new" 2>/dev/null && [ -s "$GUIDE_DIR/CLAUDE.md.new" ]; then
    mv "$GUIDE_DIR/CLAUDE.md.new" "$GUIDE_DIR/CLAUDE.md"
  else
    rm -f "$GUIDE_DIR/CLAUDE.md.new"
    sed -e 's/{{[^}]*}}//g' /seed/session-claude.md > "$GUIDE_DIR/CLAUDE.md"
  fi

  if [ "$(id -u)" = 0 ]; then
    chown node:node "$GUIDE_DIR/CLAUDE.md"
  fi
fi

# The shared login, before anything that would use it. Run as the node user and
# with the pane's HOME, because it writes into that user's ~/.claude and a
# root-owned credentials file is one claude cannot then refresh. It reads its Secret as the
# pod rather than as whoever opened the panel; the reason is in claude-credentials.mjs.
if [ "$(id -u)" = 0 ]; then
  setpriv --reuid=1000 --regid=1000 --init-groups \
    env "HOME=$HOME_DIR" node /seed/claude-credentials.mjs pull || true
else
  env "HOME=$HOME_DIR" node /seed/claude-credentials.mjs pull || true
fi

# The shared-login sync, one per pod. It keeps this pod's token and the shared one in step in
# both directions and, when a login done in another conversation arrives, restarts the panes
# here onto it so they resume on the live token instead of dying on the dead one (the whole of
# why is in claude-credentials.mjs). Fired on every attach; the daemon takes a lock and every
# firing after the first is a no-op. `setsid ... &` so it outlives this script, which is about
# to exec into tmux, and `< /dev/null` so it never shares this pane's input.
if command -v setsid >/dev/null 2>&1; then
  if [ "$(id -u)" = 0 ]; then
    setpriv --reuid=1000 --regid=1000 --init-groups \
      env "HOME=$HOME_DIR" setsid node /seed/claude-credentials.mjs sync >/dev/null 2>&1 </dev/null &
  else
    env "HOME=$HOME_DIR" setsid node /seed/claude-credentials.mjs sync >/dev/null 2>&1 </dev/null &
  fi
fi

# tmux does not pass this script's environment into a session it is attaching to, only into one
# it creates, so the queue file is given on the command line of the pane's own script instead.
# What the pane runs, and whether this call attaches to it at all.
#
#   claude  (default) - the assistant's pane, attached. What the Studio's
#                       assistant talks to.
#   agy               - the same, held with Antigravity instead. A second CLI
#                       rather than a second kind of pane: the tmux session, the
#                       queue file, the id file and the restart loop are the
#                       same, and only the program in the pane differs. See
#                       agy-session.sh.
#   shell             - a plain login shell, attached. The Terminal tab is a
#                       terminal: somebody opening it wants a prompt in the
#                       extension's tree, not a second view of the assistant's
#                       conversation, and typing into claude's TUI by accident
#                       is how a stray line becomes a turn.
#   start             - create the assistant's session detached and exit. The
#                       Terminal tab used to be the only thing that ever started
#                       it, so once the tab stopped running claude nothing did,
#                       and every prompt queued against a session that would
#                       never exist.
MODE=${4:-claude}

# Which CLI holds the conversation: `claude` (the default, and what every pane was before this)
# or `agy`, Antigravity. Separate from MODE because MODE says how the pane runs - attached,
# detached, or a plain shell - and the two were one thing, which is why `start` could only ever
# bring a pane back as claude however it was opened. `agy` as a MODE is accepted as shorthand
# for the attached pane of that CLI, which is what a caller naturally passes.
CLI=${6:-}

if [ "$MODE" = agy ]; then
  CLI=agy
  MODE=claude
fi

# Nobody said, so ask what this pane was last opened with.
#
# The browser passes the CLI when it opens a conversation it has just made. It does not know
# one for a conversation somebody opened months ago - the choice was never anywhere but in that
# pane - so the pane's own record is where it is read back from. Sixth line, written below.
# A conversation from before any of this has a five-line record and reads as claude, which is
# what it was.
# `|| true`, and it is not decoration: this script runs under `set -e`, and `sed` on a file that
# is not there exits 2, so an assignment from it ends the script. Which is exactly what happened
# - every conversation that had never run had no record yet, so every NEW conversation died
# here, silently, after printing the preamble and before creating its tmux session. The ones
# that already had a record went on working, which is what made it look like the panel rather
# than the pane. Guarded on the file as well, so the common case runs no sed at all.
PANE_RECORD="$(dirname "$HOME_DIR")/.panes/$SESSION"

# What the conversation was made to start with (launch-options.mjs): its CLI, model, effort and mode,
# four lines that dev-api had sessions.sh write beside it when it was made. The CLI only when nothing
# above said - a pane never started has no record yet - and the rest only for the CLI it was made for.
# Beside the id file, wherever that is (below).
case "$WORKDIR" in
  */conversations) LAUNCH_FILE="$(dirname "$WORKDIR")/sessions/$SESSION.launch" ;;
  *) LAUNCH_FILE="$(dirname "$HOME_DIR")/sessions/$SESSION.launch" ;;
esac

# A record older than the conversation's `.born` (sessions.sh new) was left by the last holder of the
# id, and its CLI is that conversation's, not this one's: the launch below says this one's.
if [ -z "$CLI" ] && [ -n "$SESSION" ] && [ -f "$PANE_RECORD" ] && ! [ "$PANE_RECORD" -ot "$(dirname "$LAUNCH_FILE")/$SESSION/.born" ]; then
  CLI=$(sed -n 6p "$PANE_RECORD" 2>/dev/null || true)
fi
L_CLI=''; L_MODEL=''; L_EFFORT=''; L_MODE=''

if [ -n "$SESSION" ] && [ -f "$LAUNCH_FILE" ]; then
  L_CLI=$(sed -n 1p "$LAUNCH_FILE" 2>/dev/null || true)
  [ -z "$CLI" ] && CLI=$L_CLI
  if [ -z "$L_CLI" ] || [ "$L_CLI" = "${CLI:-claude}" ]; then
    L_MODEL=$(sed -n 2p "$LAUNCH_FILE" 2>/dev/null || true)
    L_EFFORT=$(sed -n 3p "$LAUNCH_FILE" 2>/dev/null || true)
    L_MODE=$(sed -n 4p "$LAUNCH_FILE" 2>/dev/null || true)
  fi
fi

CLI=${CLI:-claude}

# The pane's environment, spelled out on the pane itself rather than inherited. A tmux server
# hands every new session the environment it was started with, which is whichever pane came
# first; a pane started with the wrong HOME (a relative one, say) would otherwise be inherited
# by every conversation after it, and claude with an empty HOME is claude asking to be set up.
# Where this pane's loop and the sync meet: the sync touches this file to ask the loop to
# reconnect the moment claude next stops (see claude-session.sh and claude-credentials.mjs). One
# directory for the pod, beside the home and the sessions, named for the tmux session inside it.
MC_RESTART_FLAG="$(dirname "$HOME_DIR")/.restart/$SESSION"
mkdir -p "$(dirname "$MC_RESTART_FLAG")" 2>/dev/null || true
if [ "$(id -u)" = 0 ]; then
  chown node:node "$(dirname "$MC_RESTART_FLAG")" 2>/dev/null || true
fi

PANE_PATH="$HOME_DIR/.local/bin:$PATH"

# No pane reaches the pod's own account by falling back to the apiserver's address (multi-user
# phase 3, I8); a command that means the pod names /seed/pod-kubeconfig. R1's one exception: a
# workspace pane whose bin/dev-shell does not name it yet tunnels through the address, so it keeps it,
# on its own command line (a server started below has none), and is counted in .panes-address.
PANE_ADDRESS="-u KUBERNETES_SERVICE_HOST -u KUBERNETES_SERVICE_PORT"
PANE_KEEPS=''
if [ -n "$SHELL_PREFIX" ] && ! grep -q /seed/pod-kubeconfig "$SHELL_PREFIX" 2>/dev/null; then
  PANE_KEEPS=${SHELL_PREFIX#/workspaces/}
  PANE_KEEPS=${PANE_KEEPS%%/*}
  PANE_KEEPS=${PANE_KEEPS:-$SHELL_PREFIX}
  PANE_ADDRESS="KUBERNETES_SERVICE_HOST='${KUBERNETES_SERVICE_HOST:-}' KUBERNETES_SERVICE_PORT='${KUBERNETES_SERVICE_PORT:-}'"
fi

# MC_SESSION names the pane to claude's hooks (chat-hook.mjs), which otherwise know only the
# transcript's uuid; the chat view finds a pane's state file by this name.
PANE_ENV="env $PANE_ADDRESS HOME=$HOME_DIR PATH=$PANE_PATH TERM=xterm-256color MC_RESTART_FLAG=$MC_RESTART_FLAG MC_SESSION=$SESSION"

if [ -n "$SHELL_PREFIX" ]; then
  PANE_ENV="$PANE_ENV CLAUDE_CODE_SHELL_PREFIX=$SHELL_PREFIX"
fi

# The launch, for the session script to pass as flags. Single-quoted into the pane's command line,
# which is safe only because sessions.sh let nothing through but letters, digits and . _ : [ ] -;
# anything else that got here some other way is dropped rather than quoted.
for pair in "MC_MODEL=$L_MODEL" "MC_EFFORT=$L_EFFORT" "MC_MODE=$L_MODE"; do
  case "${pair#*=}" in ''|*[!A-Za-z0-9._:\[\]-]*) continue ;; esac
  PANE_ENV="$PANE_ENV ${pair%%=*}='${pair#*=}'"
done

if [ "$MODE" = shell ]; then
  PANE="$PANE_ENV /bin/bash -l"
else
  # $2 is where this pane records which conversation is its own, and it is only wanted where
  # panes share a working directory - the agent panel, whose sessions directory is beside the
  # workspace. An extension's terminal has a directory to itself and passes nothing, which
  # leaves claude-session.sh on --continue.
  # Which claude transcript this pane is. The id file is written by claude-session.sh after the
  # first run and read on every start after it, so opening a conversation opens *that*
  # conversation rather than `claude --continue`'s guess, which is the newest transcript in the
  # working directory - and every conversation of a workspace shares one working directory, its
  # checkout, so the guess was another conversation, or nothing, more often than not. The agent
  # pod's shared conversations keep their old place; everywhere else it is beside the home.
  case "$WORKDIR" in
    */conversations) MC_CONVERSATION="$(dirname "$WORKDIR")/sessions/$SESSION.id" ;;
    *) MC_CONVERSATION="$(dirname "$HOME_DIR")/sessions/$SESSION.id" ;;
  esac
  mkdir -p "$(dirname "$MC_CONVERSATION")" 2>/dev/null || true
  if [ "$(id -u)" = 0 ]; then
    chown node:node "$(dirname "$MC_CONVERSATION")" 2>/dev/null || true
  fi

  # Both session scripts take the same two arguments - what was queued for this conversation,
  # and where the pane records which conversation is its own - because both have the same job.
  if [ "$CLI" = agy ]; then
    PANE="$PANE_ENV /bin/bash /seed/agy-session.sh '$MC_QUEUE' '$MC_CONVERSATION'"
  else
    PANE="$PANE_ENV /bin/bash /seed/claude-session.sh '$MC_QUEUE' '$MC_CONVERSATION'"
  fi
fi

# A pane brought back for a workspace that has gone is a claude in a directory that does not
# exist, holding half a gigabyte until the pod next restarts and then coming back again. So a
# start with no tree does nothing, unless it has a prompt waiting: that is a conversation asked for
# now, which may be ahead of its tree. Opening it from a page still starts it, for the moment a
# downstream mount was late.
if [ "$MODE" = start ]; then
  case "$WORKDIR" in
    /workspaces/*)
      TREE_REST=${WORKDIR#/workspaces/}
      if [ ! -d "/workspaces/${TREE_REST%%/*}" ] && [ ! -f "$(dirname "$HOME_DIR")/.queue/$SESSION" ]; then
        echo "not restoring $SESSION: /workspaces/${TREE_REST%%/*} is gone"
        exit 0
      fi
      ;;
  esac
fi

# Recorded, so that a pod restart brings the pane back: boot.sh reads these and starts each
# one detached, and the loop inside resumes the conversation by its id. One file per pane,
# its arguments one per line, beside the sessions; removed when the conversation is ended
# (sessions.sh end). A plain shell is not recorded - there is nothing in it to resume.
if [ "$MODE" != shell ]; then
  rm -f "$(dirname "$HOME_DIR")/sessions/$SESSION.resting" 2>/dev/null || true
  PANES_DIR="$(dirname "$HOME_DIR")/.panes"
  mkdir -p "$PANES_DIR" 2>/dev/null || true
  # `start` is the mode boot.sh uses to bring a pane back detached; the sixth line is which CLI
  # it was held with, so a pod restart reopens an Antigravity conversation as one. An older file
  # has five lines and reads as claude, which is what every pane was when it was written.
  if printf '%s\n' "$SESSION" "$WORKDIR" "$HOME_DIR" start "$SHELL_PREFIX" "$CLI" > "$PANES_DIR/$SESSION.tmp" 2>/dev/null; then
    mv -f "$PANES_DIR/$SESSION.tmp" "$PANES_DIR/$SESSION" 2>/dev/null || true
  fi
  if [ "$(id -u)" = 0 ]; then
    chown -R node:node "$PANES_DIR" 2>/dev/null || true
  fi
fi

# The panes that kept the address, `<pane> <workspace>`, this pane's line replaced: a tree laid out
# again drops out. dev-api counts them (`borrowed.paneAddress`); R2 waits for none.
PANES_ADDRESS="$(dirname "$HOME_DIR")/.panes-address"
if [ -n "$PANE_KEEPS" ] || [ -f "$PANES_ADDRESS" ]; then
  {
    awk -v s="$SESSION" '$1 != s' "$PANES_ADDRESS" 2>/dev/null || true
    if [ -n "$PANE_KEEPS" ]; then
      printf '%s %s\n' "$SESSION" "$PANE_KEEPS"
    fi
  } > "$PANES_ADDRESS.$$" 2>/dev/null && mv -f "$PANES_ADDRESS.$$" "$PANES_ADDRESS" 2>/dev/null || rm -f "$PANES_ADDRESS.$$" 2>/dev/null || true
  if [ "$(id -u)" = 0 ]; then
    chown node:node "$PANES_ADDRESS" 2>/dev/null || true
  fi
fi

# A tmux server already running still has the address for any window opened later; one the exec
# below starts has none. Asked as the pane user, whose server it is.
for name in KUBERNETES_SERVICE_HOST KUBERNETES_SERVICE_PORT; do
  if [ "$(id -u)" = 0 ]; then
    setpriv --reuid=1000 --regid=1000 --init-groups env "HOME=$HOME_DIR" tmux set-environment -g -u "$name" 2>/dev/null || true
  else
    tmux set-environment -g -u "$name" 2>/dev/null || true
  fi
done

if [ "$MODE" = start ]; then
  # -d, not -A: there is no terminal on this call to attach to. Idempotent all
  # the same, because a session that already exists makes this a no-op.
  # Asked as the pane user: the tmux server is theirs, and root asking its own server was
  # told there was no such session and then failed on the duplicate.
  if [ "$(id -u)" = 0 ]; then
    if setpriv --reuid=1000 --regid=1000 --init-groups env "HOME=$HOME_DIR" tmux has-session -t "mc-$SESSION" 2>/dev/null; then
      exit 0
    fi
  elif tmux has-session -t "mc-$SESSION" 2>/dev/null; then
    exit 0
  fi

  # Bigger than tmux's 80x24 for a pane nobody has attached to yet: at 80x24 claude's fullscreen
  # dialogs scroll inside themselves ("↑ 63 more lines"), so the chat, which reads the screen, saw
  # a permission prompt's warning without the command it was about. A terminal that attaches later
  # sizes the window to itself, as it always did.
  set -- tmux -f /seed/tmux.conf new-session -d -x 200 -y 50 -s "mc-$SESSION" -c "$WORKDIR" "$PANE"
else
  set -- tmux -f /seed/tmux.conf new-session -A -s "mc-$SESSION" -c "$WORKDIR" "$PANE"
fi

# The exec subresource runs as the container's user, which is root, whatever the
# dev server dropped itself to. Everything in the pane has to be the node user
# instead: claude refuses --dangerously-skip-permissions as root, and the files
# it edits are the ones webpack is watching, which boot.sh made node's.
# The pane's PATH has the home's own bin on the front of it, because that is where the claude
# CLI now installs itself: natively, into whichever directory outlives this pod, so that it can
# take an update and so that a restart does not reinstall it. See terminal-tools.sh.
PANE_PATH="$HOME_DIR/.local/bin:$PATH"

# Without the address (I8): a tmux server this starts hands its environment to every pane.
if [ "$(id -u)" = 0 ]; then
  exec setpriv --reuid=1000 --regid=1000 --init-groups \
    env -u KUBERNETES_SERVICE_HOST -u KUBERNETES_SERVICE_PORT "HOME=$HOME_DIR" "PATH=$PANE_PATH" TERM=xterm-256color "$@"
fi

exec env -u KUBERNETES_SERVICE_HOST -u KUBERNETES_SERVICE_PORT "HOME=$HOME_DIR" "PATH=$PANE_PATH" TERM=xterm-256color "$@"
