#!/bin/bash
# What runs in the tmux pane: claude, in a loop.
#
# The loop is the point. If claude exits - a crash, a /quit, an update - the
# pane would die with it and take the tmux session down, so the next tab would
# come up blank instead of where you left off. Restarting keeps the session, and
# `--continue` means the restart resumes the conversation rather than opening a
# new one. A run that ends in under three seconds is treated as an error and
# backed off, so a claude that cannot start does not spin.
#
# bash rather than sh: `read` with no variable name is a bashism, and this is
# the pane's interactive shell anyway.
# The pane's own home, set by shell.sh in the tmux environment. The default is
# only for a pane started some other way.
export HOME=${HOME:-/app/.home}

# Ctrl-C at the prompt below leaves you in a shell rather than closing the pane.
# While claude is running it is claude that gets the signal, not this script, so
# this only fires where it is offered.
trap 'echo; exec /bin/bash' INT

if ! command -v claude >/dev/null 2>&1; then
  echo "[claude is not installed in this pod - see $(dirname "$HOME")/.terminal-tools.log]"
  echo "[dropping to a shell]"
  exec /bin/bash
fi

# A prompt somebody queued for this conversation, used once and then gone.
#
# Read before the loop rather than inside it: it is what this conversation is
# for, and a restart of claude within the same pane should carry on rather than
# ask the same thing again. Deleted before claude runs, not after, so a claude
# that crashes on the prompt does not ask it again on every restart.
#
# Read and removed under the queue directory's lock, the one `sessions.sh queue`
# appends under: a message queued as this pane starts is either in what is read
# here or in a file of its own afterwards, and never in one removed unread. More
# than one message arrives as one prompt, joined by the line `queue` puts between
# them. Without flock, or with the lock held past ten seconds, it is read as it
# always was.
QUEUE=${1:-}
PROMPT=""

take_queue() {
  if command -v flock >/dev/null 2>&1 &&
    flock -w 10 "$(dirname "$1")" sh -c 'cat "$1" 2>/dev/null; rm -f "$1"; exit 0' sh "$1"; then
    return 0
  fi
  cat "$1" 2>/dev/null
  rm -f "$1"
}

if [ -n "$QUEUE" ] && [ -f "$QUEUE" ]; then
  PROMPT=$(take_queue "$QUEUE")
fi

# claude's "Is this a project you trust?", answered for the folder this pane was started in.
#
# claude-defaults.mjs trusts the folder in advance - shell.sh runs it, and the loop runs it again
# just before each start - but every claude already running rewrites ~/.claude.json from its own
# copy, and one of those writes can drop a new folder's entry between that write and this claude's
# read. The pane then sat on "No, exit" with the opening prompt behind it, and an automation's
# review never began (Review #1233, 2026-11-11). The folder is one this product made and seeded, so
# the answer is the one claude-defaults gives: yes - Down to it, then Enter. Watched for a minute
# after a start, on this pane only, and only that question: anything else on the screen is left.
answer_trust() {
  [ -n "${TMUX_PANE:-}" ] || return 0
  for _ in $(seq 1 30); do
    sleep 2
    screen=$(tmux capture-pane -p -t "$TMUX_PANE" 2>/dev/null) || return 0
    if printf '%s' "$screen" | grep -q 'Yes, I trust this folder' && printf '%s' "$screen" | grep -q 'Quick safety check'; then
      tmux send-keys -t "$TMUX_PANE" Down
      sleep 0.4
      tmux send-keys -t "$TMUX_PANE" Enter
      return 0
    fi
    # Past it: claude is at its prompt, or at work - in any permission mode, whose footer all end
    # in "shift+tab to cycle" ("bypass permissions" is only bypass mode's).
    printf '%s' "$screen" | grep -qE 'bypass permissions|shift\+tab to cycle|\? for shortcuts' && return 0
  done
}

# The opening prompt is not run here, in a claude of its own, any more: that made a transcript
# beside the one the loop below then started and recorded, so a reopened pane resumed the empty
# loop conversation and the work the prompt began was stranded. It is handed instead to the
# first fresh start inside the loop, so it runs in the very conversation this pane records and
# resumes. Used once and then cleared - see the loop.

# Which conversation belongs to this pane, when several share a directory.
#
# `--continue` resumes whatever was touched last in the working directory. That was safe while
# every pane had a directory of its own; the agent panel now puts them all in one, so that any
# pane's resume picker can see every conversation - and `--continue` would then have a pane
# adopt whichever conversation another pane touched last, on its very first start.
#
# So a pane records the conversation it opened and resumes that one by name. The id comes from
# claude's own transcripts: one .jsonl per conversation, named for it, under
# ~/.claude/projects/<working directory with slashes turned to dashes>. The file that appears
# while this pane is running is this pane's.
#
# $2 is where to keep that id. With no $2 - an extension's terminal, which still has a directory
# to itself - this falls back to --continue, which is right there.
ID_FILE=${2:-}
PROJECT_DIR="$HOME/.claude/projects/$(pwd | tr '/' '-')"

transcripts() {
  ls "$PROJECT_DIR"/*.jsonl 2>/dev/null | sort
}

BEFORE=$(mktemp)
AFTER=$(mktemp)
trap 'rm -f "$BEFORE" "$AFTER"' EXIT

# Only when exactly one transcript appeared. If another pane opened a conversation in the same
# moment there is no way to tell them apart, and no id is better than the wrong one: no id
# starts fresh, the wrong one resumes a stranger's conversation.
remember_conversation() {
  [ -n "$ID_FILE" ] || return 0

  transcripts > "$AFTER"

  new=$(comm -13 "$BEFORE" "$AFTER")

  if [ "$(printf '%s' "$new" | grep -c .)" = "1" ]; then
    basename "$new" .jsonl > "$ID_FILE"
  fi
}

FAILS=0

# How this conversation connects: each keeps the one it started on (spec v2, 2026-12-15). Its record is
# `<id>.connection` beside `<id>.id`, `aws` when it started on Claude Platform on AWS; no record is the
# Claude login, as every conversation before this was. claude-platform-env.mjs reads the record, or the
# cluster's choice at a fresh start, and the AWS values; they reach claude in this process's environment
# alone, never on a command line and never in settings.json, which every conversation shares - an env
# block there moved conversations already running onto another account, and their resume stopped at
# "This session belongs to another account". So nothing inherited is kept either.
CONNECTION_ENV="$(dirname "${BASH_SOURCE[0]}")/claude-platform-env.mjs"
CONNECTION_RECORD=""
[ -n "$ID_FILE" ] && CONNECTION_RECORD="${ID_FILE%.id}.connection"
unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_CUSTOM_HEADERS

# Sets CONN_VIA (login, aws or stop) and, for aws, CONN_BASE, CONN_HEADERS and CONN_TOKEN; for stop, CONN_WHY.
# Read through a pipe, so the key is an argument of nothing. A helper that says nothing leaves a login
# conversation on the login and stops an AWS one.
resolve_connection() {
  CONN_VIA=login; CONN_BASE=''; CONN_HEADERS=''; CONN_TOKEN=''; CONN_WHY=''
  [ -n "$CONNECTION_RECORD" ] || return 0
  local fresh=0 said=()
  [ -s "$ID_FILE" ] || fresh=1
  mapfile -t said < <(node "$CONNECTION_ENV" "$CONNECTION_RECORD" "$fresh" 2>/dev/null)
  case "${said[0]:-}" in
    aws) CONN_VIA=aws; CONN_BASE=${said[1]:-}; CONN_HEADERS=${said[2]:-}; CONN_TOKEN=${said[3]:-} ;;
    stop) CONN_VIA=stop; CONN_WHY=${said[1]:-} ;;
    login) ;;
    *)
      if [ "$(cat "$CONNECTION_RECORD" 2>/dev/null)" = aws ]; then
        CONN_VIA=stop; CONN_WHY='it started on Claude Platform on AWS, and its connection could not be read'
      fi
      ;;
  esac
  if [ "$CONN_VIA" = aws ] && { [ -z "$CONN_BASE" ] || [ -z "$CONN_HEADERS" ] || [ -z "$CONN_TOKEN" ]; }; then
    CONN_VIA=stop; CONN_WHY='it started on Claude Platform on AWS, and its connection could not be read'
  fi
  unset said
}

# Exported builtins, so no process is handed them as arguments; only around claude, and taken back after.
connection_env() {
  if [ "$CONN_VIA" = aws ]; then
    export ANTHROPIC_BASE_URL="$CONN_BASE" ANTHROPIC_AUTH_TOKEN="$CONN_TOKEN" ANTHROPIC_CUSTOM_HEADERS="$CONN_HEADERS"
  else
    unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_CUSTOM_HEADERS
  fi
}


# What this conversation was made to start with (launch-options.mjs), as shell.sh hands it over: the
# model, the effort, and a permission mode in place of skipping every permission. Skipping stays
# allowed under a mode, so shift+tab can still reach it; with no mode it is what every pane always ran.
# A question (AskUserQuestion) waits for the person. claude submits whatever is answered once its
# AFK timer runs out - a minute by default, with a countdown for the last twenty seconds - and judges
# presence by the terminal's focus, which a detached pane never has. So every question asked in a
# chat answered itself a minute later, with nobody having answered it; the chat exists to be the one
# answering. A day, not "never": the CLI's timer is a setTimeout, which fires at once past 2^31 ms.
export CLAUDE_AFK_TIMEOUT_MS=${CLAUDE_AFK_TIMEOUT_MS:-86400000}

LAUNCH=(--dangerously-skip-permissions)
if [ -n "${MC_MODE:-}" ] && [ "$MC_MODE" != bypassPermissions ]; then
  LAUNCH=(--allow-dangerously-skip-permissions --permission-mode "$MC_MODE")
fi
[ -n "${MC_MODEL:-}" ] && LAUNCH+=(--model "$MC_MODEL")
[ -n "${MC_EFFORT:-}" ] && LAUNCH+=(--effort "$MC_EFFORT")
while true; do
  start=$(date +%s)

  # Adopt the latest shared login before (re)starting. claude reads its token once, at startup,
  # so a restart is how this pane takes on a login done in another conversation - the sync
  # (claude-credentials.mjs) stops claude here when a newer one arrives, and this is what makes
  # the pane that comes back up hold it.
  node /seed/claude-credentials.mjs pull >/dev/null 2>&1 || true

  # An AWS conversation whose key or settings are gone says why and stays stopped: starting it on the
  # login instead would be another account's resume, which is what this exists to prevent. Enter looks
  # again, so it carries on once Settings has them, with whatever was queued for it still waiting. The
  # first line is in the words the chat repeats (chat-state.mjs, `[claude ...]`).
  resolve_connection
  if [ "$CONN_VIA" = stop ]; then
    echo ""
    echo "[claude cannot connect: $CONN_WHY]"
    echo "[it stays stopped rather than use the Claude login - press Enter to try again, Ctrl-C for a shell]"
    read -r || exec /bin/bash
    continue
  fi

  transcripts > "$BEFORE"

  # Record which transcript this is as soon as claude has made one, not only when it exits:
  # a pane that dies with its pod (the usual way one ends) never reaches remember_conversation,
  # and the next start would open a new conversation instead of picking this one up.
  if [ -n "$ID_FILE" ] && [ ! -s "$ID_FILE" ]; then
    (
      for _ in $(seq 1 150); do
        sleep 2
        new=$(comm -13 "$BEFORE" <(transcripts) 2>/dev/null)
        if [ "$(printf '%s' "$new" | grep -c .)" = "1" ]; then
          basename "$new" .jsonl > "$ID_FILE"
          break
        fi
      done
    ) &
  fi

  CONVERSATION=""
  if [ -n "$ID_FILE" ] && [ -s "$ID_FILE" ]; then
    CONVERSATION=$(cat "$ID_FILE")
  fi

  # The queued message, given once: to a fresh start as what the conversation is for, and to a
  # resume as the next thing said in it. An empty array expands to no argument, so a start with
  # nothing queued is unchanged. Cleared below, so a restart carries on rather than asks again.
  #
  # A resume used to be given nothing. That was right for a pane's own restarts, which have nothing
  # queued, and silently wrong for the one case that queues into a conversation that has run before:
  # a stopped conversation sent something - Review pressed again, address the feedback, review the
  # new commits. The file was read and deleted above, claude resumed without it, and the message
  # was gone with nothing to say so.
  OPEN=()
  [ -n "$PROMPT" ] && OPEN=("$PROMPT")

  # Trusted again right before claude reads its config, which leaves the race above a moment
  # wide; answer_trust covers what is left of it.
  TRUST_DIRS="$PWD" node /seed/claude-defaults.mjs >/dev/null 2>&1 || true
  answer_trust &

  # A resume that could not start - the conversation is gone, or this directory has none yet - is
  # over in moments, and falls through to a fresh one with the message. One that ran and then ended
  # (stopped to take on a new login, or crashed) does not: the message was said in it, and saying it
  # again in a conversation of its own is what a fresh fallback used to do. The loop resumes it.
  connection_env
  if [ -n "$CONVERSATION" ]; then
    # This pane's own, by name.
    tried=$(date +%s)
    rc=0
    claude "${LAUNCH[@]}" --resume "$CONVERSATION" "${OPEN[@]}" 2>/dev/null || rc=$?
    if [ "$rc" != 0 ] && [ $(( $(date +%s) - tried )) -lt 10 ]; then
      claude "${LAUNCH[@]}" "${OPEN[@]}"
    fi
  elif [ -n "$ID_FILE" ]; then
    # First start in a shared directory: open a new conversation rather than adopt one.
    claude "${LAUNCH[@]}" "${OPEN[@]}"
  else
    tried=$(date +%s)
    rc=0
    claude "${LAUNCH[@]}" --continue "${OPEN[@]}" 2>/dev/null || rc=$?
    if [ "$rc" != 0 ] && [ $(( $(date +%s) - tried )) -lt 10 ]; then
      claude "${LAUNCH[@]}" "${OPEN[@]}"
    fi
  fi

  unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_CUSTOM_HEADERS CONN_TOKEN
  PROMPT=""

  remember_conversation

  end=$(date +%s)

  # A newer shared login landed while this pane was running: the sync (claude-credentials.mjs)
  # asked for a reconnection and stopped claude to get one. Go straight back - the top of the
  # loop has already pulled the new token - without the pause below, which is for a person.
  if [ -n "$MC_RESTART_FLAG" ] && [ -f "$MC_RESTART_FLAG" ]; then
    rm -f "$MC_RESTART_FLAG"
    echo ""
    echo "[a newer login arrived - reconnecting this conversation]"
    continue
  fi

  # A conversation is the pane, so a claude that stopped is one to bring back on its own rather
  # than one to wait at a prompt for: having to press Enter to get your conversation back, and
  # then resume it by hand, is the thing this loop exists to prevent. It restarts and the top of
  # the loop resumes, so the pane returns to where it was without a keystroke.
  #
  # The exception is a claude that cannot stay up. Several starts that each died within a few
  # seconds is a claude that is broken, not one that was exited, and restarting that is a spin -
  # so after a run of them, and only then, the pane waits at a prompt where it can be dropped to
  # a shell instead of churning. A start that lasted resets the count.
  if [ $((end - start)) -lt 10 ]; then
    FAILS=$((FAILS + 1))
  else
    FAILS=0
  fi

  if [ "$FAILS" -ge 3 ]; then
    FAILS=0
    echo ""
    echo "[claude keeps exiting immediately, which usually means an error.]"
    echo "[press Enter to try again, Ctrl-C for a shell]"
    read -r || exec /bin/bash
  else
    echo ""
    echo "[claude exited - restarting, Ctrl-C for a shell]"
    # A short pause so a person who wanted out has a window for Ctrl-C (the trap drops to a
    # shell), and so a claude failing just over the ten-second mark cannot spin at full speed.
    sleep 2
  fi
done
