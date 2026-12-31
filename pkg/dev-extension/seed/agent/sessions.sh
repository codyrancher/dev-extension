#!/bin/sh
# The conversations this pod is holding: list them, start one, rename one, end one.
#
# One script for four verbs, because all four rest on one fact that is easy to get wrong in four
# different ways: a conversation IS a directory under /workspace/sessions. Not a tmux session.
# tmux is where a conversation is currently *running*, and that is a different set - it is empty
# for the first minute after this pod restarts, while every conversation is still there on the
# hostPath with its transcript and its name intact, waiting to be reattached.
#
# Listing tmux instead was the first version and it had two bugs in it. Every conversation
# vanished from the strip when the pod rolled. And `new` could hand back a name whose directory
# still existed, so pressing + dropped you into somebody's finished conversation, because
# `tmux new-session -A` attaches to what is there - exactly right for reopening a tab and
# exactly wrong for asking for a new one.
#
# A session is named to tmux as `=mc-<id>`, and its pane as `=mc-<id>:`. Without the `=` tmux takes the one session whose
# name begins with it: with `agent-1` closed, ending it ended `agent-12`.
#
# Run as the node user. A tmux server is per user and shell.sh starts every session as that
# user, so `kill-session` run as root would report no such session; and everything written here
# has to be writable by the pane that reads it.
set -e

if [ "$(id -u)" = 0 ]; then
  exec setpriv --reuid=1000 --regid=1000 --init-groups /bin/sh /seed/sessions.sh "$@"
fi

SESSIONS=/workspace/sessions

# Where the conversations actually run, which is one directory for all of them - see the note in
# agent.ts. Spelled here as well because this script has to build the path claude keeps a
# transcript under, and that path is the working directory with its slashes turned into dashes.
WORKDIR=/workspace/conversations

# The pane's home, spelled out rather than read from $HOME.
#
# This script arrives as root through the exec subresource, and `setpriv` changes the user
# without changing the environment - so $HOME is still /root on the other side of the re-exec
# above, and everything below would look for the panes' claude state in root's home. The first
# version did exactly that and `end` failed with "cannot remove /root/.claude/projects/...",
# after it had already removed the conversation's own directory.
AGENT_HOME=/workspace/.home

# Where each pane records what it is - see shell.sh, which writes one file per pane beside the
# sessions. The sixth line is the CLI the conversation is held with.
PANES=/workspace/.panes

# Screenshots pasted into a conversation, one directory per conversation: `.images/<id>/`. A
# conversation's pictures are found by its name, so ending it is one `rm -rf` and nothing has
# to remember which files were whose. See `end` and `sweep-images`.
IMAGES=/workspace/.images

VERB=${1:-list}
ID=$2

# A conversation belongs either to the drawer or to one project, and the two never mix.
#
# The drawer's conversations are `agent-<n>`. A project's are `p-<project>-<n>`, held in the
# same directory and run by the same panes, but listed only when that project is asked for -
# and never by the drawer, which asks with no project and gets only its own. That is what keeps
# a workspace's conversations out of the terminal strip: not a filter in the browser, which a
# second caller would have to know to apply, but the list itself, which answers one question.
#
# Either kind may also say where it was started from, between the two:
#
#   agent-7                                      the drawer's + button
#   agent_pr-19630-review-4                      the drawer, from a pull request
#   p-lte-pr-19630-1                             a workspace's + button
#   p-lte-pr-19630_shell-add-auth-dialog-vue-l193-2
#
# `_` and not `-` as the boundary, because a project name contains dashes and `p-foo-bar-2`
# would otherwise be both "project foo at bar" and "project foo-bar": project names are
# `[a-z0-9-]`, so `_` cannot occur in one. tmux takes it in a session name (it rejects only `.`
# and `:`), a filename takes it, and a URL leaves it alone. The ordinal stays LAST so that
# everything which reads it off the end - `title_of` below, the sorts in the browser - goes on
# reading what it always read. This is the shell's half of conversation-id.mjs, which does the
# same thing for the browser; the two have to agree.
#
# `list` and `new` take the project as their second argument, and `new` takes the location as
# its third. `end`, `rename` and the other verbs about one conversation take its id, which already
# says which it is.
#
# A private workspace's conversations (multi-user phase 3) are a third kind, `h-<name>-<n>`, asked
# for as `private:<name>` where the project goes. The `:` cannot occur in a project name, so the two
# never meet; conversation-id.mjs parses the same base.
#
# A machine workspace's (designs/machines) are a fourth, `m-<name>-<n>`, asked for as `machine:<name>`. They run on the
# machine: agents-api records where in `<id>.machine`, and nothing here starts their panes.
PROJECT=''
PRIVATE=''
MACHINE=''
LOCATION=''

# Where a message waits for a pane to start, one file per conversation, beside the sessions so it
# is on the same storage. shell.sh hands `<id>` to the pane, and claude-session.sh (or
# agy-session.sh) reads and removes it under this directory's lock; see `queue`.
QUEUE_DIR="$(dirname "$SESSIONS")/.queue"

# The line `queue` puts between two messages waiting for one pane, which reads them as one prompt.
QUEUE_SEPARATOR='--- Another message, sent before this conversation started: ---'

case "$VERB" in
  list|new|states) PROJECT=$2; ID='' ;;
  # Every conversation this pod holds, both kinds at once, so one caller can have the lot in one
  # exec rather than one per project. It takes no project by definition.
  states-all) PROJECT=''; ID='' ;;
esac

[ "$VERB" = new ] && LOCATION=$3

case "$PROJECT" in
  private:*) PRIVATE=${PROJECT#private:}; PROJECT='' ;;
  machine:*) MACHINE=${PROJECT#machine:}; PROJECT='' ;;
esac

case "$PRIVATE$MACHINE" in
  '') ;;
  *[!a-z0-9-]*|-*|*-)
    echo "not a private or machine workspace name: $PRIVATE$MACHINE" >&2
    exit 2
    ;;
esac

case "$PROJECT" in
  '') ;;
  *[!a-z0-9-]*|-*|*-)
    echo "not a project name: $PROJECT" >&2
    exit 2
    ;;
esac

# The location is slugged by the caller and checked here, the way the project is: it becomes
# part of a directory name, and the parse on the other side only works while it holds no `_`.
# 48 is the cap conversation-id.mjs applies, repeated rather than trusted.
case "$LOCATION" in
  '') ;;
  *[!a-z0-9-]*|-*|*-)
    echo "not a location: $LOCATION" >&2
    exit 2
    ;;
  *)
    if [ "${#LOCATION}" -gt 48 ]; then
      echo "location too long: $LOCATION" >&2
      exit 2
    fi
    ;;
esac

if [ -n "$PRIVATE" ]; then
  BASE="h-$PRIVATE"
elif [ -n "$MACHINE" ]; then
  BASE="m-$MACHINE"
elif [ -n "$PROJECT" ]; then
  BASE="p-$PROJECT"
else
  BASE="agent"
fi

mkdir -p "$SESSIONS"

# An id names a directory, so it is checked rather than trusted. Everything that reaches here
# was made by `new` below, but the check is what keeps that true when something else calls it.
# `_` is in the set now - it is the boundary before a location - but never first, which would
# mean an id with no base at all.
case "$ID" in
  '') ;;
  -*|_*|*[!a-zA-Z0-9_-]*)
    echo "not a session id: $ID" >&2
    exit 2
    ;;
esac

# Whether an id belongs to the base this run is about: the base, then either `-<ordinal>` or
# `_<location>-<ordinal>` and nothing else.
#
# A test and not a prefix match, because the glob the callers use is `$BASE*` and that is wider
# than it looks: for project `foo` it also matches `p-foobar-1`, and `p-foo-bar-2` is project
# `foo-bar`'s, not an ordinal called `bar-2`.
under_base() {
  ub_rest=${1#"$BASE"}
  ub_loc=''

  case "$ub_rest" in
    -*) ub_rest=${ub_rest#-} ;;
    _*)
      ub_rest=${ub_rest#_}
      case "$ub_rest" in
        *-*) ub_loc=${ub_rest%-*}; ub_rest=${ub_rest##*-} ;;
        *) return 1 ;;
      esac
      case "$ub_loc" in
        ''|*[!a-z0-9-]*|-*|*-) return 1 ;;
      esac
      ;;
    *) return 1 ;;
  esac

  case "$ub_rest" in
    ''|*[!0-9]*) return 1 ;;
  esac

  return 0
}

# Whether any conversation under this base already has this ordinal, wherever it was started
# from. Two globs rather than one, because `$BASE*-$n` would also catch project `foo-bar`'s
# directories while looking at project `foo`; `$BASE-$n` and `$BASE`_*`-$n` cannot.
ordinal_taken() {
  for ot_dir in "$SESSIONS/$BASE-$1" "$SESSIONS/$BASE"_*"-$1"; do
    if [ -d "$ot_dir" ]; then
      return 0
    fi
  done

  return 1
}

# What a person called this conversation, or the ordinal it was given.
#
# The name lives in the conversation's own directory rather than in the browser, for the same
# reason the list does: a second browser tab has to see the same names, and a reload must not
# lose them. Beside the transcript rather than as the tmux session name, because the id names
# the directory, the tmux session AND the exec URL a pane opens - renaming it would mean the
# pane could no longer reattach to the conversation it is showing.
# What claude called this conversation, if it has called it anything yet.
#
# It writes a line of its own into the transcript once it has enough to name it - the same title
# its resume picker lists - so the tab can say what the conversation is about rather than which
# number it was. The last one wins: claude renames a conversation as it goes.
#
#   {"type":"ai-title","aiTitle":"Extension pods count and arithmetic","sessionId":"..."}
#
# Read with grep and sed rather than a JSON parser because this runs in a pod that is only
# guaranteed a shell, and because a wrong answer here costs a tab label rather than anything
# that matters.
ai_title_of() {
  [ -f "$SESSIONS/$1.id" ] || return 0

  conversation=$(cat "$SESSIONS/$1.id" 2>/dev/null)
  [ -n "$conversation" ] || return 0

  transcript="$AGENT_HOME/.claude/projects/$(printf '%s' "$WORKDIR" | tr '/' '-')/$conversation.jsonl"
  [ -f "$transcript" ] || return 0

  grep '"type":"ai-title"' "$transcript" 2>/dev/null |
    tail -1 |
    sed -n 's/.*"aiTitle":"\([^"]*\)".*/\1/p' |
    tr -d '\000-\037' |
    cut -c1-200
}

# A name somebody typed, then the one claude gave it, then the ordinal.
#
# Manual first on purpose: renaming a tab is somebody saying what they want it called, and
# having claude overwrite that a minute later because the conversation moved on would make the
# rename look broken.
# Which CLI a conversation is held with, from its pane's own record, or empty.
#
# `tr -cd` rather than a quoted read, because this goes into a tab-separated line: whatever is
# on that line of the file, the field stays one word of lowercase letters or nothing.
cli_of() {
  found=''

  if [ -f "$PANES/$1" ]; then
    found=$(sed -n 6p "$PANES/$1" 2>/dev/null | tr -cd 'a-z' | cut -c1-16)
  fi

  if [ -z "$found" ] && [ -f "$SESSIONS/$1.launch" ]; then
    found=$(head -n 1 "$SESSIONS/$1.launch" 2>/dev/null | tr -cd 'a-z' | cut -c1-16)
    case "$found" in
      claude|agy) ;;
      *) found='' ;;
    esac
  fi

  if [ -z "$found" ] && [ -f "$SESSIONS/$1.adapter" ]; then
    case "$(head -n 1 "$SESSIONS/$1.adapter" 2>/dev/null | tr -cd 'a-z-')" in
      acp) found='agy' ;;
      stream-json) found='claude' ;;
    esac
  fi

  [ -n "$found" ] && printf '%s\n' "$found" || true
}

title_of() {
  found=''

  if [ -f "$SESSIONS/$1/.title" ]; then
    found=$(tr -d '\000-\037' < "$SESSIONS/$1/.title" | cut -c1-200)
  fi

  [ -n "$found" ] || found=$(ai_title_of "$1")
  # Then a structured chat's first message, which agents-api keeps for it (provider-adapter.mjs, _titled).
  [ -n "$found" ] || [ ! -f "$SESSIONS/$1/.prompt-title" ] || found=$(tr -d '\000-\037' < "$SESSIONS/$1/.prompt-title" | cut -c1-200)

  # Failing both, what the id itself says. The location when it carries one - that is what it
  # was put there for - and the ordinal otherwise, which is what the id ends in whichever kind
  # it is, so a conversation nobody has named still has a short label rather than a blank tab.
  # conversationLabel in conversation-id.mjs answers the same question for the browser.
  if [ -z "$found" ]; then
    found=${1##*-}

    case "$1" in
      *_*-*)
        where=${1#*_}
        where=${where%-*}
        case "$where" in
          ''|*[!a-z0-9-]*) ;;
          *) found=$where ;;
        esac
        ;;
    esac
  fi

  printf '%s' "$found"
}

case "$VERB" in
  list)
    for dir in "$SESSIONS"/"$BASE"*/; do
      [ -d "$dir" ] || continue

      id=$(basename "$dir")

      # The base is a glob, and a glob for project `foo` also matches project `foo-bar`, so what
      # follows it has to be an ordinal, or a location and an ordinal. See `under_base`.
      under_base "$id" || continue

      # Tab separated, one line each, because a title may contain spaces and an id may not -
      # and `title_of` strips control characters, tabs included, so three fields stay three.
      #
      # The third is which CLI holds it, which the browser cannot work out for itself: it knows
      # what it asked for when it created a conversation and nothing at all about one somebody
      # else created, or one it created before this page was loaded. Without it the chat drew
      # claude's chrome over every conversation - "Claude is not running in this pane", a
      # /login it has no use for, a model picker reading opus[1m] - on panes running agy.
      # Empty for a conversation that has never run or that predates the record, and the
      # browser reads that as claude, which is what every pane was then.
      printf '%s\t%s\t%s\n' "$id" "$(title_of "$id")" "$(cli_of "$id")"
    done
    ;;

  states|states-all|state)
    # What each conversation's pane is doing, for the status dot on its tab.
    #
    # agents-api answers these itself (session-facts.mjs), in these bytes: a rule changed here is changed there. This is
    # for a caller that runs it by exec, and it starts some ten processes for each conversation there ever was.
    #
    # Computed in the pod because the two facts that decide it are reachable from nowhere else.
    # A pane is a tmux session, and a tmux server is per user and answers only to a process
    # inside this pod - so whether a conversation is still running is a question only here can
    # ask. And a turn spent inside subagents fires no hook (the hook only marks a turn's edges),
    # so the sole sign that such a turn is still going is the transcript file moving - a stat the
    # browser cannot do either. The hook's state file names the last event; the transcript's
    # mtime says whether anything has happened since. The browser crosses the two the way the
    # chat does.
    #
    # Keyed on the state files, not the directories `list` walks: a conversation nobody has ever
    # opened has no state file and so no line here, which is what leaves a fresh tab with no dot
    # rather than a misleading one.
    #
    # One line per conversation, tab separated: id, alive (yes/no), seconds since the transcript
    # (or a subagent's) last moved (-1 when there is none), and the head of the state file for
    # the last event.
    now=$(date +%s)

    # `states` walks one prefix; `states-all` walks every state file and tells the two kinds apart
    # by their shape. One body, because the expensive half - the stat of each transcript and its
    # subagents - is identical and must stay identical: three browser parsers read `states`, and
    # its output has to go on being byte for byte what it was.
    #
    # `state <id>` is one conversation's line, for agents-api's doorbell read: the hook knows which
    # conversation it fired for, and a run over every state file in the pod takes about two seconds
    # where one takes a few milliseconds. The id was checked above, so it is no glob.
    if [ "$VERB" = states-all ]; then
      GLOB="$SESSIONS"/*.state.json
    elif [ "$VERB" = state ]; then
      [ -n "$ID" ] || { echo "state needs a session id" >&2; exit 2; }
      GLOB="$SESSIONS/$ID.state.json"
    else
      GLOB="$SESSIONS/$BASE"*.state.json
    fi

    # Whether this id is one of the kind this run is listing.
    #
    # With a base, what follows it must be the ordinal, or a location and the ordinal - the
    # base is a glob, and a glob for project `foo` also matches project `foo-bar`. With no
    # base both kinds are being listed at once, so the shape itself is the test: `agent-<n>`
    # or `agent_<where>-<n>`, and `p-<project>-<n>` whose project may itself contain dashes.
    listed() {
      if [ "$VERB" = states-all ]; then
        case "$1" in
          agent-*|agent_*-*|p-*-*|h-*-*|m-*-*) case "${1##*-}" in ''|*[!0-9]*) return 1 ;; esac ;;
          *) return 1 ;;
        esac
      elif [ "$VERB" = state ]; then
        [ "$1" = "$ID" ]
      else
        under_base "$1"
      fi
    }

    for state in $GLOB; do
      [ -f "$state" ] || continue

      id=$(basename "$state" .state.json)
      listed "$id" || continue

      alive=no
      tmux has-session -t "=mc-$id" 2>/dev/null && alive=yes

      # Closed for being idle, which is not the same as finished: see rest-idle.mjs.
      if [ "$alive" = no ] && [ -f "$SESSIONS/$id.resting" ]; then
        alive=rest
      fi

      # The transcript this pane is on, named in the state file, and the newest of it and its
      # subagents' side transcripts - a long turn shows only in the subagents' files.
      transcript=$(sed -n 's/.*"transcript":"\([^"]*\)".*/\1/p' "$state" | head -1)
      mtime=0

      sub_mtime=0
      # How many subagents wrote within the working window (agent-activity.mjs's 90 s): a tab's count of them.
      sub_live=0
      # The newest write of a subagent quiet past that window but still in the middle of its turn.
      sub_open=0
      # The main transcript's own, before its subagents are folded into `mtime`.
      main_mtime=0
      if [ -n "$transcript" ] && [ -f "$transcript" ]; then
        mtime=$(stat -c %Y "$transcript" 2>/dev/null || echo 0)

        # Unless the turn in it is over, in which case its mtime says nothing.
        #
        # The CLI keeps a few lines of its own at the end of a transcript - the title, the mode,
        # the permission mode - and rewrites them when somebody so much as types in the pane. That
        # moves the mtime of a conversation that is doing nothing, and for the next minute and a
        # half its dot said working. Those lines carry no timestamp, so the last line that has one
        # is the last thing that happened: when that is the end of a turn, the file moving since
        # is housekeeping. Subagents still count below - a turn can end with one still running.
        #
        # Matched on the unescaped form, which only a line that IS one has: the same words quoted
        # inside a message are written with their quotes escaped. The tail is by bytes, not lines,
        # because one line can be a pasted image.
        last=$(tail -c 65536 "$transcript" 2>/dev/null | grep '"timestamp":"' | tail -n 1)

        case "$last" in
          *'"type":"system","subtype":"turn_duration"'*|*'"type":"system","subtype":"stop_hook_summary"'*|*'"type":"system","subtype":"away_summary"'*) mtime=0 ;;
        esac
        main_mtime=$mtime

        for sub in "${transcript%.jsonl}"/subagents/*.jsonl; do
          [ -f "$sub" ] || continue

          sm=$(stat -c %Y "$sub" 2>/dev/null || echo 0)
          [ "$sm" -gt "$mtime" ] && mtime=$sm
          [ "$sm" -gt "$sub_mtime" ] && sub_mtime=$sm
          if [ $((now - sm)) -le 90 ]; then
            sub_live=$((sub_live + 1))
          elif [ $((now - sm)) -le 600 ]; then
            # Quiet, but is its turn over? A subagent running a test suite or a build writes nothing
            # until the tool returns, and read by its mtime alone it went idle and came back at its
            # next write. Its last line with a timestamp says: an answer that ends its turn is the
            # end, and anything else - a tool call, a result the model has yet to answer - is a turn
            # still going. Only these are read, so a listing reads the few subagents quiet in the
            # last ten minutes (agent-activity.mjs, OPEN_TURN_SECONDS), never the hundreds before.
            sub_last=$(tail -c 65536 "$sub" 2>/dev/null | grep '"timestamp":"' | tail -n 1)
            case "$sub_last" in
              *'"type":"assistant"'*'"stop_reason":"end_turn"'*|*'"stop_reason":"end_turn"'*'"type":"assistant"'*) ;;
              '') ;;
              *)
                sub_live=$((sub_live + 1))
                [ "$sm" -gt "$sub_open" ] && sub_open=$sm
                ;;
            esac
          fi
        done

        # agy subagents live in brain/<sub-id>/.system_generated/logs/transcript.jsonl, indexed by
        # brain/<uuid>/.system_generated/subagents/*.json; active background tasks show in the
        # tmux footer (`1 task(s)`) even after agy fires Stop to wait for them.
        case "$transcript" in
          */.gemini/antigravity-cli/brain/*/.system_generated/logs/*)
            brain_root=${transcript%/.system_generated/logs/*}
            brain_dir=${brain_root%/*}
            for sf in "$brain_root"/.system_generated/subagents/*.json; do
              [ -f "$sf" ] || continue
              sid=$(basename "$sf" .json)
              st="$brain_dir/$sid/.system_generated/logs/transcript.jsonl"
              [ -f "$st" ] || continue
              sm=$(stat -c %Y "$st" 2>/dev/null || echo 0)
              [ "$sm" -gt "$sub_mtime" ] && sub_mtime=$sm
              [ $((now - sm)) -le 90 ] && sub_live=$((sub_live + 1))
            done
            if [ "$alive" = yes ]; then
              tail_screen=$(tmux capture-pane -p -S -6 -t "=mc-$id:" 2>/dev/null || true)
              if printf '%s' "$tail_screen" | grep -Eq '([1-9][0-9]* (task|agent|subagent)\(s\)|\[[0-9]{2}:[0-9]{2}:[0-9]{2}\].*running)'; then
                sub_mtime=$now
              fi
            fi
            ;;
        esac
      fi

      if [ "$mtime" -gt 0 ]; then wrote=$((now - mtime)); else wrote=-1; fi
      if [ "$sub_mtime" -gt 0 ]; then sub_wrote=$((now - sub_mtime)); else sub_wrote=-1; fi
      if [ "$sub_open" -gt 0 ]; then sub_opened=$((now - sub_open)); else sub_opened=-1; fi
      if [ "$main_mtime" -gt 0 ]; then main_wrote=$((now - main_mtime)); else main_wrote=-1; fi

      # Tabs and newlines out of the state head, because this listing is tab separated and one
      # line per conversation. Optional 5th column carries subagent / background-task recency, and on
      # `states-all` and `state` a 6th how many subagents are working, a 7th how long since one still in
      # the middle of its turn wrote, and an 8th how long since the main transcript alone did (each -1
      # for none: the 3rd counts the subagents in, and a hook is the main agent's to be weighed against
      # its own writes, agent-activity.mjs); `states` stays byte for byte.
      if [ "$sub_wrote" -ge 0 ] && [ "$VERB" != states ]; then
        printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$id" "$alive" "$wrote" "$(head -c 800 "$state" | tr -d '\n\t')" "$sub_wrote" "$sub_live" "$sub_opened" "$main_wrote"
      elif [ "$sub_wrote" -ge 0 ]; then
        printf '%s\t%s\t%s\t%s\t%s\n' "$id" "$alive" "$wrote" "$(head -c 800 "$state" | tr -d '\n\t')" "$sub_wrote"
      else
        printf '%s\t%s\t%s\t%s\n' "$id" "$alive" "$wrote" "$(head -c 800 "$state" | tr -d '\n\t')"
      fi
    done

    # Resting with no state file (an agy agent from before writeStartedState): a line all the same, not
    # "never opened" (I1). Not on `states`, which stays as it was, nor while its pane runs.
    if [ "$VERB" != states ]; then
      for mark in ${GLOB%.state.json}.resting; do
        [ -f "$mark" ] || continue

        id=$(basename "$mark" .resting)
        [ -f "$SESSIONS/$id.state.json" ] && continue
        listed "$id" || continue
        tmux has-session -t "=mc-$id" 2>/dev/null && continue
        printf '%s\trest\t-1\t\n' "$id"
      done
    fi

    # The sentinel, and only on `states-all` and `state`.
    #
    # Its one caller reads the exec subresource's channel 1 and nothing else, so a 403, a pod that
    # went away mid-exec and a pod holding no conversations all arrive as the same empty string.
    # A reader that has not seen this line did not get an answer, and must not record one - see
    # "never publish a guess" in the registrar reconciler. `states` does not print it, because
    # three browser parsers read that output and it has to stay exactly what it was. For `state`
    # it is what tells "this conversation has no state file" from a run that never finished.
    case "$VERB" in states-all|state) echo '@@end' ;; esac
    ;;

  new)
    # Allocated here, with mkdir, and that is the whole point of this verb. Counting the tabs in
    # the browser picks a name that another browser tab may be picking at the same moment, and
    # picking one whose directory already exists reopens a finished conversation. mkdir is the
    # only thing on this side that is both a question and an answer: it fails if the name is
    # taken, and taking it is what creating it means.
    #
    # The ordinal is counted across the whole base rather than across this location, so a
    # workspace's conversations are 1, 2, 3 whatever each was started from. Without that,
    # `_review-1` and `_fix-1` would both be "1" on their tabs and in `title_of`, and mkdir
    # would not notice, because they are different directory names. The scan is the counting;
    # mkdir is still what settles a race, and the loop goes on to the next ordinal when it
    # loses one.
    SUFFIX=''
    [ -n "$LOCATION" ] && SUFFIX="_$LOCATION"

    # The conversation's generation: when its id was handed out, written into its directory as
    # `.born`.
    #
    # An id could be handed out again before NUMBERS below, and still is past 999, and what the last
    # holder of the id left beside the directory is still there: the hook's state file and event
    # log, which `end` keeps (see there). Without a stamp the new conversation started out as
    # the old one, `finished` with the old hook's time on it. agents-api reads this as the
    # conversation's `born` and takes a hook fact, a state file or an event-log line from before it
    # as the previous conversation's; dev-api starts the new one's counters afresh when it moves.
    #
    # Taken before the mkdir, so everything this conversation's own pane and hook ever write is
    # later than it. Milliseconds where date can say them, as the hook's own times are.
    BORN=$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ 2>/dev/null || true)
    case "$BORN" in *N*|'') BORN=$(date -u +%Y-%m-%dT%H:%M:%SZ) ;; esac

    # A number is given out once: past the highest this base has had, not the lowest free. The next
    # chat with an ended one's number showed that one's messages and price while it started
    # (2026-12-24): the browser keeps a copy by id, and agents-api read the old state file as its own.
    # The highest is NUMBERS' own, or that of anything still here for one from before it was kept.
    NUMBERS="$(dirname "$SESSIONS")/.numbers"
    last=$(sed -n '1s/^\([1-9][0-9]\{0,2\}\)$/\1/p' "$NUMBERS/$BASE" 2>/dev/null || true)
    last=${last:-0}
    for had in $(ls "$SESSIONS" 2>/dev/null | sed -n "s/^$BASE\(_[a-z0-9-]*\)\{0,1\}-\([1-9][0-9]\{0,2\}\)\(\..*\)\{0,1\}\$/\2/p"); do
      if [ "$had" -gt "$last" ]; then last=$had; fi
    done
    n=$((last + 1))
    # Past 999, the lowest free after all: the id has room for three digits (conversation-id.mjs).
    [ "$n" -lt 1000 ] || n=1

    while [ "$n" -lt 1000 ]; do
      if ! ordinal_taken "$n"; then
        id="$BASE$SUFFIX-$n"

        if mkdir "$SESSIONS/$id" 2>/dev/null; then
          printf '%s\n' "$BORN" > "$SESSIONS/$id/.born" 2>/dev/null || true
          { mkdir -p "$NUMBERS" && printf '%s\n' "$n" > "$NUMBERS/$BASE"; } 2>/dev/null || true

          # What the last holder of the id left that something would take without asking when it
          # was written: a message waiting for a pane, context waiting for a first prompt (the
          # hook hands it over whatever its age), the marker saying who started it, and what its
          # session had cost (chat-hook.mjs's status line). The new conversation's own are written
          # after this, by whoever asked for it.
          #
          # And the pointer to its transcript (`<id>.id`): `end` removes it, but a pane's follower can
          # write it again after the pane is killed, and a reused id that kept it resumed the old
          # conversation - or ran fresh while the chat read the old, empty transcript (2026-11-26).
          # And which connection it started on (`<id>.connection`): the new one takes the cluster's choice.
          rm -f "$QUEUE_DIR/$id" "$QUEUE_DIR/.$id.said" "$SESSIONS/$id.context.md" "$SESSIONS/$id.by" "$SESSIONS/$id.cost.json" "$SESSIONS/$id.launch" "$SESSIONS/$id.id" "$SESSIONS/$id.connection" "$SESSIONS/$id.followups" "$SESSIONS/$id.cut" "$SESSIONS/$id.machine" "$SESSIONS/$id.machine-offset" "$QUEUE_DIR/.$id.handed" 2>/dev/null || true

          # And its pane: the record shell.sh starts it from, and a tmux session still holding it.
          # A pane asked for again after `end` writes its record back with no directory beside it,
          # and the next `new` that took the id then started the new conversation with the old one's
          # CLI - Claude chosen, Antigravity started (2026-11-30). Its Antigravity state goes too,
          # or the chat draws the old model and takes the old turn as the new one's.
          tmux kill-session -t "=mc-$id" 2>/dev/null || true
          rm -f "$(dirname "$SESSIONS")/.panes/$id" "$SESSIONS/$id.agy.json" "$SESSIONS/$id.agy-turn.json" "$SESSIONS/$id.sent-back.json" 2>/dev/null || true

          printf '%s\n' "$id"
          exit 0
        fi
      fi

      n=$((n + 1))
    done

    echo "there are already a thousand conversations in $SESSIONS" >&2
    exit 1
    ;;

  rest)
    # Stop the agent and keep the conversation, as rest-idle.mjs does for an idle one: its pane goes, and its
    # directory, id, name and transcript stay, so the next start or message resumes it where it was. What a
    # conversation tab's "Stop the agent" and "Close" ask for. The mark goes first, so the hook knows this exit
    # is not news and the listing never calls it finished; a conversation already resting is left as it is.
    [ -n "$ID" ] || { echo "rest needs a session id" >&2; exit 2; }
    [ -d "$SESSIONS/$ID" ] || { echo "There is no conversation $ID in the agent pod." >&2; exit 1; }

    if tmux has-session -t "=mc-$ID" 2>/dev/null; then
      date -u +%Y-%m-%dT%H:%M:%SZ > "$SESSIONS/$ID.resting"
      tmux kill-session -t "=mc-$ID" 2>/dev/null || true
    fi
    echo ok
    ;;

  end)
    [ -n "$ID" ] || { echo "end needs a session id" >&2; exit 2; }

    tmux kill-session -t "=mc-$ID" 2>/dev/null || true

    # And the pane's record, or boot.sh would bring it back after the next restart.
    rm -f "$(dirname "$SESSIONS")/.panes/$ID"

    # The directory as well as the session, because the directory is what makes it a conversation:
    # left behind, it would still be listed.
    rm -rf "$SESSIONS/$ID"

    # And anything still waiting to be said to it, which any open page would otherwise start.
    rm -f "$QUEUE_DIR/$ID" "$QUEUE_DIR/.$ID.said" "$QUEUE_DIR/.$ID.handed"
    rm -f "$SESSIONS/$ID.resting" "$SESSIONS/$ID.launch" "$SESSIONS/$ID.followups"

    # Its screenshots. They are its own by where they are (`.images/<id>/`), so this is all of
    # them; anything this misses - a pod that died mid-end - `sweep-images` takes later.
    rm -rf "$IMAGES/$ID"

    # The hook's state file and event log are left too, and that is a choice.
    #
    # dev-api keeps an ended conversation in its document as `gone` for six hours, and the event
    # log is how anybody reading it then finds out how it ended (`GET /conversations/<id>/events`);
    # agents-api lists the state file as an orphan, which the document leaves out. What made
    # leaving them wrong was a reused id inheriting them, and the generation `new` stamps is what
    # stops that now: anything the hook wrote before `.born` is the previous conversation's, to
    # agents-api and to dev-api alike. Removing them here as well would only lose that record.

    # The transcript is deliberately left alone.
    #
    # Every conversation now runs in one shared directory so that any pane's resume picker can
    # see all of them, which means claude keeps every transcript in one place - and removing
    # "this conversation's" transcripts would mean removing the lot. The pane's own id is
    # recorded beside it and could single one out, but a conversation somebody closed a tab on
    # is exactly the one they are most likely to want back, and the resume picker is now how
    # they get it.
    rm -f "$SESSIONS/$ID.id"

    # What is deliberately NOT removed is this conversation's entry in ~/.claude.json, which
    # holds the prompts somebody typed into it and would put them in the next pane's up-arrow.
    # Taking it out means a read-modify-write of a file every running pane is also writing, and
    # losing somebody else's trust flags to a race is worse than a stale line of history.
    echo ok
    ;;

  ids)
    # Every workspace conversation this pod holds in any form: a running session, the record that
    # would bring one back after a restart, or the directory. dev-api ends the ones whose workspace
    # has gone (dev-api/housekeeping.mjs), and a conversation with only a record left is still
    # one that the next restart would start. `@@END` says an empty answer really is one.
    {
      tmux list-sessions -F '#{session_name}' 2>/dev/null | sed -n 's/^mc-//p' || true
      ls "$(dirname "$SESSIONS")/.panes" 2>/dev/null || true
      for dir in "$SESSIONS"/*/; do
        [ -d "$dir" ] && basename "$dir"
      done
    } | grep '^p-' | sort -u || true
    echo @@END
    ;;

  sweep-images)
    # Screenshots nobody can be holding.
    #
    # A conversation's own are `.images/<id>/`, and they go when `<id>` is no longer a
    # conversation here: `end` removes them itself, so this is for the end that never finished.
    #
    # Before that layout every screenshot went into `.images/` itself with nothing to say whose it
    # was. Those are kept while a conversation that is still here mentions one in its transcript
    # or its queue, and go once none does - so they drain as their conversations end, rather than
    # all at once and out from under somebody's open conversation.
    #
    # Nothing younger than GRACE minutes goes either way: a picture pasted into a message that has
    # not been sent yet is in no transcript, and a conversation that is being made has no
    # directory for a moment. Prints `SWEPT <owned dirs> <unowned files>`.
    #
    # Not under `set -e`: a grep that finds nothing is an answer here, not a failure.
    set +e
    GRACE=60
    owned=0
    loose=0
    if [ -d "$IMAGES" ]; then
      for dir in "$IMAGES"/*/; do
        [ -d "$dir" ] || continue
        id=$(basename "$dir")
        [ -d "$SESSIONS/$id" ] && continue
        [ -n "$(find "$dir" -type f -mmin -$GRACE -print -quit 2>/dev/null)" ] && continue
        rm -rf "$dir" && owned=$((owned + 1))
      done

      # What the conversations still here refer to, by file name: every transcript they have had
      # (`.id`, `.id.was`, and the one the hook last named), and what is queued to be said.
      refs=$(mktemp)
      for dir in "$SESSIONS"/*/; do
        [ -d "$dir" ] || continue
        id=$(basename "$dir")
        {
          cat "$SESSIONS/$id.id" "$SESSIONS/$id.id.was" 2>/dev/null
          sed -n 's/.*"sessionId":"\([^"]*\)".*/\1/p' "$SESSIONS/$id.state.json" 2>/dev/null
        } | tr -c 'a-zA-Z0-9-' '\n' | grep -E '^[0-9a-f-]{36}$' | sort -u | while read -r sid; do
          for t in "$AGENT_HOME"/.claude/projects/*/"$sid".jsonl; do
            [ -f "$t" ] && grep -oE '\.images/[A-Za-z0-9_.-]+\.(png|jpe?g|gif|webp)' "$t"
          done
        done >> "$refs"
      done
      cat "$(dirname "$SESSIONS")"/.queue/* 2>/dev/null | grep -oE '\.images/[A-Za-z0-9_.-]+\.(png|jpe?g|gif|webp)' >> "$refs"

      for file in "$IMAGES"/*; do
        [ -f "$file" ] || continue
        [ -n "$(find "$file" -mmin -$GRACE -print 2>/dev/null)" ] && continue
        grep -qxF ".images/$(basename "$file")" "$refs" && continue
        rm -f "$file" && loose=$((loose + 1))
      done
      rm -f "$refs"
    fi
    echo "SWEPT $owned $loose"
    ;;

  rest-idle)
    # Close the conversations with nothing in progress. The reasoning is in the script.
    exec node /seed/rest-idle.mjs
    ;;

  reap-clients)
    # tmux clients nobody can be looking at.
    #
    # Each terminal a page opens is a tmux client in an exec, and an exec outlives its socket: the
    # kubelet does not end the process, so a tab that went away without detaching leaves a client
    # here for the life of the pod. One page load, one more of them, 2 MB each, up to hundreds.
    #
    # What tmux no longer lists has no session to show, so it is finished, and it is killed outright
    # because it does not answer anything else: nothing is reading its terminal. The grace is for
    # one that is starting and has not been listed yet.
    #
    # One tmux lists but which has had no key in a day is only told to go, which is what makes it
    # unlisted for the next pass. If a page really was holding it, PodTerminal reattaches when
    # somebody comes back to the tab, so being wrong about one costs a reconnect.
    #
    # A listing that fails says nothing about who is attached, so it reaps nothing.
    GRACE=120
    IDLE=86400
    if listed=$(tmux list-clients -F '#{client_pid} #{client_created} #{client_activity}' 2>/dev/null); then
      now=$(date +%s)
      stuck=0
      idle=0
      for row in $(ps -eo pid=,etimes=,comm= | awk '$3 == "tmux:" && $4 == "client" { print $1 ":" $2 }'); do
        pid=${row%%:*}
        age=${row##*:}
        line=$(printf '%s\n' "$listed" | grep "^$pid " || true)
        if [ -z "$line" ]; then
          if [ "$age" -gt "$GRACE" ] && kill -KILL "$pid" 2>/dev/null; then
            stuck=$((stuck + 1))
          fi
        else
          created=$(printf '%s' "$line" | cut -d' ' -f2)
          active=$(printf '%s' "$line" | cut -d' ' -f3)
          if [ $((now - created)) -gt "$IDLE" ] && [ $((now - active)) -gt "$IDLE" ] && kill -TERM "$pid" 2>/dev/null; then
            idle=$((idle + 1))
          fi
        fi
      done
      echo "REAPED $stuck $idle"
    fi
    echo @@END
    ;;

  queue)
    # A message for the conversation's pane to open with, after any already waiting.
    #
    # Appended, never written whole: a second message sent before the pane starts - an automation's,
    # say, while the setup's first is still waiting - used to replace the first, and only the last
    # was ever said. The pane hands what it finds to claude as one first prompt (claude-session.sh),
    # which is the one thing it can take before the CLI is up, so the messages are joined with a
    # line that says another one follows, in the order they were sent.
    #
    # Under the queue directory's lock, which the pane takes to read and remove the file: a message
    # appended as the pane starts is either in what it reads or in a file of its own afterwards,
    # never in one it deletes unread. The message comes on stdin, because it can be tens of
    # kilobytes and an argument is no place for that; the whole queue goes back on stdout, so the
    # caller knows what will be said if it ends up typing it in instead.
    #
    # `queue <id> <message id>` takes that message once, while it waits and after the pane took it: a
    # sender whose answer was lost asks again.
    [ -n "$ID" ] || { echo "queue needs a session id" >&2; exit 2; }
    [ -d "$SESSIONS/$ID" ] || { echo "there is no conversation called $ID" >&2; exit 1; }

    mkdir -p "$QUEUE_DIR"
    in=$(mktemp)
    cat > "$in"

    if [ ! -s "$in" ]; then
      rm -f "$in"
      echo "there is nothing to queue" >&2
      exit 2
    fi

    exec 9<"$QUEUE_DIR"
    if command -v flock >/dev/null 2>&1 && ! flock -w 10 9; then
      rm -f "$in"
      echo "the queue stayed locked for ten seconds" >&2
      exit 1
    fi

    if [ -z "${3:-}" ] || ! grep -qxF -- "$3" "$QUEUE_DIR/.$ID.said" 2>/dev/null; then
      if [ -s "$QUEUE_DIR/$ID" ]; then
        printf '\n\n%s\n\n' "$QUEUE_SEPARATOR" >> "$QUEUE_DIR/$ID"
      fi
      cat "$in" >> "$QUEUE_DIR/$ID"
      [ -z "${3:-}" ] || printf '%s\n' "$3" >> "$QUEUE_DIR/.$ID.said"
    fi
    rm -f "$in"
    cat "$QUEUE_DIR/$ID" 2>/dev/null || true
    ;;
  said)
    # Whether `queue` has had this message: yes or no.
    [ -n "$ID" ] && [ -n "${3:-}" ] || { echo "said needs a session id and a message id" >&2; exit 2; }

    if [ -d "$QUEUE_DIR" ]; then
      exec 9<"$QUEUE_DIR"
      if command -v flock >/dev/null 2>&1 && ! flock -w 10 9; then
        echo "the queue stayed locked for ten seconds" >&2
        exit 1
      fi
    fi
    if grep -qxF -- "$3" "$QUEUE_DIR/.$ID.said" 2>/dev/null; then
      echo yes
    else
      echo no
    fi
    ;;

  unqueue)
    # What is waiting for the pane, gone: it was typed in instead, and a restart must not say it again.
    #
    # Only what was typed, which comes on stdin. Anything queued after it stays, without the line
    # that joined it on, so a message that arrived while the first was being typed is not removed
    # unsaid; with nothing on stdin, the lot goes. Under the queue's lock, as `queue` writes it.
    [ -n "$ID" ] || { echo "unqueue needs a session id" >&2; exit 2; }

    said=$(mktemp)
    cat > "$said"

    if [ -d "$QUEUE_DIR" ]; then
      exec 9<"$QUEUE_DIR"
      if command -v flock >/dev/null 2>&1; then
        flock -w 10 9 || true
      fi
      file="$QUEUE_DIR/$ID"
      n=$(wc -c < "$said")

      if [ "$n" -eq 0 ] || cmp -s "$said" "$file"; then
        rm -f "$file"
      elif [ -f "$file" ] && head -c "$n" "$file" | cmp -s - "$said"; then
        sep=$(mktemp)
        rest=$(mktemp)
        printf '\n\n%s\n\n' "$QUEUE_SEPARATOR" > "$sep"
        m=$(wc -c < "$sep")
        tail -c +$((n + 1)) "$file" > "$rest"
        # A dot name while it is written, so nothing reading `.queue/*` takes it for a conversation's.
        if head -c "$m" "$rest" | cmp -s - "$sep"; then
          tail -c +$((m + 1)) "$rest" > "$QUEUE_DIR/.$ID.left"
        else
          cat "$rest" > "$QUEUE_DIR/.$ID.left"
        fi
        mv -f "$QUEUE_DIR/.$ID.left" "$file"
        rm -f "$sep" "$rest"
        [ -s "$file" ] || rm -f "$file"
      fi
    fi
    rm -f "$said"
    if [ -f "$QUEUE_DIR/$ID" ]; then
      echo left
    else
      echo ok
    fi
    ;;

  stage)
    # Context for the conversation's next prompt, which the hook hands claude quietly and the chat
    # does not draw (chat-hook.mjs). On stdin, written whole and renamed into place, so the hook never
    # reads half of it.
    [ -n "$ID" ] || { echo "stage needs a session id" >&2; exit 2; }
    [ -d "$SESSIONS/$ID" ] || { echo "there is no conversation called $ID" >&2; exit 1; }

    cat > "$SESSIONS/.$ID.context.md.$$"
    mv -f "$SESSIONS/.$ID.context.md.$$" "$SESSIONS/$ID.context.md"
    echo ok
    ;;

  launch)
    # What its CLI starts with, beside it (launch-options.mjs): four lines on stdin - the CLI, its
    # model, effort and mode, each '' for the CLI's own default. shell.sh reads it on every start, so
    # every value goes into a pane's command line: checked here to the characters launchOptionsOf
    # allows, whoever sent them.
    [ -n "$ID" ] || { echo "launch needs a session id" >&2; exit 2; }
    { IFS= read -r L_CLI; IFS= read -r L_MODEL; IFS= read -r L_EFFORT; IFS= read -r L_MODE; } || true

    case "$L_CLI" in claude|agy|'') ;; *) echo "not a cli: $L_CLI" >&2; exit 2 ;; esac
    for v in "$L_MODEL" "$L_EFFORT" "$L_MODE"; do
      case "$v" in *[!A-Za-z0-9._:\[\]-]*) echo "not a launch value: $v" >&2; exit 2 ;; esac
    done
    printf '%s\n' "$L_CLI" "$L_MODEL" "$L_EFFORT" "$L_MODE" > "$SESSIONS/.$ID.launch.$$"
    mv -f "$SESSIONS/.$ID.launch.$$" "$SESSIONS/$ID.launch"
    echo ok
    ;;

  mark)
    # Who started a conversation, beside it: `panel` or `api`. See markSessionOrigin in agent.ts.
    [ -n "$ID" ] || { echo "mark needs a session id" >&2; exit 2; }

    case "$3" in
      panel|api) ;;
      *) echo "not an origin: $3" >&2; exit 2 ;;
    esac
    # Renamed into place: a marker the page wrote by exec is root's, and this runs as the pane's user,
    # which may replace a file in the sessions directory but not write into root's.
    printf '%s' "$3" > "$SESSIONS/.$ID.by.$$"
    mv -f "$SESSIONS/.$ID.by.$$" "$SESSIONS/$ID.by"
    echo ok
    ;;

  pane)
    # Whether the conversation's pane is running, whether the agent is what is running in it, and
    # whether a message is still waiting for it to start: one line each that holds, then `@@END`.
    #
    # The agent rather than the shell it drops to when claude is not installed yet, is interrupted
    # or keeps failing, or the loop between two of its runs: a message typed into any of those
    # would be run by bash. tmux's own `pane_current_command` cannot tell, since it says `bash` for
    # every pane (the pane's process is claude-session.sh and claude is its child), so what is
    # printed is that process's children, and the caller looks for claude or agy among them.
    [ -n "$ID" ] || { echo "pane needs a session id" >&2; exit 2; }

    if tmux has-session -t "=mc-$ID" 2>/dev/null; then
      echo alive
      pid=$(tmux display-message -p -t "=mc-$ID:" '#{pane_pid}' 2>/dev/null || true)
      if [ -n "$pid" ]; then
        ps -o comm= --ppid "$pid" 2>/dev/null | sed 's/^/child /' || true
      fi
    fi
    if [ -f "$QUEUE_DIR/$ID" ]; then
      echo queued
    fi
    echo @@END
    ;;

  screen)
    # What the conversation's pane is showing: its last N lines (4 to 400, 60 unless said), printable
    # characters only, blank lines and trailing space dropped, then `@@END`. Only `@@NOPANE` when
    # there is no pane, which is how "it shows nothing" is told from "it is not running". As the
    # pane's user, whose tmux server it is; agents-api serves it as GET /conversations/screen.
    [ -n "$ID" ] || { echo "screen needs a session id" >&2; exit 2; }

    COUNT=${3:-60}
    case "$COUNT" in
      ''|*[!0-9]*) echo "not a number of lines: $COUNT" >&2; exit 2 ;;
    esac
    [ "$COUNT" -ge 4 ] || COUNT=4
    [ "$COUNT" -le 400 ] || COUNT=400

    if tmux has-session -t "=mc-$ID" 2>/dev/null; then
      tmux capture-pane -p -S "-$COUNT" -t "=mc-$ID:" 2>/dev/null | tr -cd '\11\12\15\40-\176' | sed -e 's/[[:space:]]*$//' | grep -v '^$' | tail -n "$COUNT"
      echo @@END
    else
      echo @@NOPANE
    fi
    ;;

  rename)
    [ -n "$ID" ] || { echo "rename needs a session id" >&2; exit 2; }
    [ -d "$SESSIONS/$ID" ] || { echo "there is no conversation called $ID" >&2; exit 1; }

    # $3 is argv rather than shell. The exec subresource passes each argument as its own
    # parameter, so a title with a space, a quote or a semicolon in it arrives here whole and is
    # never parsed by anything. Control characters go because `list` is one line per
    # conversation, and the length is capped because a tab is not a paragraph.
    printf '%s' "$3" | tr -d '\000-\037' | cut -c1-200 > "$SESSIONS/$ID/.title"
    # Say so. The caller reads this over a websocket the apiserver proxy sometimes closes
    # before the final status frame arrives, and a command that printed nothing is then
    # indistinguishable from one that never ran.
    echo ok
    ;;

  *)
    echo "unknown verb: $VERB (list [project], states [project], states-all, state ID, new [project] [location], end ID, ids, reap-clients, rest-idle, rename ID TITLE, queue ID, unqueue ID, stage ID, mark ID WHO, pane ID, screen ID [LINES])" >&2
    exit 2
    ;;
esac

exit 0
