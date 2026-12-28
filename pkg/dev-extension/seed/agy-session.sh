#!/bin/bash
# What runs in the tmux pane when the conversation is held with Antigravity: `agy`, in a loop.
#
# The sibling of claude-session.sh, and deliberately the same shape, because the pane's problems
# are the CLI's only in their spelling: a CLI that exits would take the tmux session down with
# it, so the loop restarts it and the restart has to resume the same conversation rather than
# open a new one. What differs is three lines of vocabulary -
#
#   claude --resume <uuid>        agy --conversation <uuid>
#   claude --continue             agy --continue
#   ~/.claude/projects/<dir>/     ~/.gemini/antigravity-cli/brain/<uuid>/
#
# - and one real difference: which conversation is this pane's is read off the agy it runs, by the
# files it holds open (follow_conversation), rather than inferred from which transcript appeared.
#
# bash rather than sh, like its sibling: `read` with no variable is a bashism.
export HOME=${HOME:-/app/.home}

# agy prints the signed-in account's email in the banner of every pane it starts, which put the
# person's address in every terminal and in every screen the chat reads (2026-11-26).
export AGY_CLI_HIDE_ACCOUNT_INFO=1

# Ctrl-C at the prompt below leaves you in a shell rather than closing the pane. While agy is
# running it is agy that gets the signal, not this script, so this only fires where it is offered.
trap 'echo; exec /bin/bash' INT

# agy, installed here if it is not here yet.
#
# terminal-tools.sh installs it at boot only when TOOLS_AGY=1, and nothing sets that: it is a
# couple of hundred megabytes of a CLI most panes never run, so paying for it in every pod's
# boot to serve the occasional Antigravity conversation is the wrong trade. The right moment is
# this one - somebody has just asked for an Antigravity conversation, so install it for them.
# It lands in the pane's own durable home, so this happens once per pod and not once per pane.
#
# The lock is for two panes opened together: the second waits for the first's binary rather
# than running a second installer over the top of it. `mkdir` is the test and the claim in one
# step, which is what makes it a lock; the stale check is for an installer whose pane was closed
# mid-download.
AGY_BIN="$HOME/.local/bin/agy"
LOCK="$HOME/.agy-install.lock"

if ! command -v agy >/dev/null 2>&1 && [ ! -x "$AGY_BIN" ]; then
  if [ -d "$LOCK" ] && [ -n "$(find "$LOCK" -maxdepth 0 -mmin +10 2>/dev/null)" ]; then
    rmdir "$LOCK" 2>/dev/null || true
  fi

  if mkdir "$LOCK" 2>/dev/null; then
    echo "[installing the antigravity cli - a minute, once for this pod]"
    # `--dir` is the only option this installer has besides `--help`. Given anything else it
    # prints its usage and exits 0, which is how agy came to be "installed" in pods that did not
    # have it: a successful-looking log line and no binary.
    mkdir -p "$HOME/.local/bin"
    curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir "$HOME/.local/bin"
    rmdir "$LOCK" 2>/dev/null || true
  else
    echo "[another pane is installing the antigravity cli - waiting for it]"
    for _ in $(seq 1 120); do
      [ -x "$AGY_BIN" ] && break
      sleep 5
    done
  fi
  # The installer writes into a directory this shell already had on its PATH, so the shell's
  # cache of "there is no agy" is what would be consulted next.
  hash -r 2>/dev/null || true
fi

# Installed somewhere PATH does not look: the installer is told --skip-path, because a pane's
# PATH is set by the pod rather than by a shell profile.
if ! command -v agy >/dev/null 2>&1 && [ -x "$AGY_BIN" ]; then
  export PATH="$HOME/.local/bin:$PATH"
fi

if ! command -v agy >/dev/null 2>&1; then
  echo "[agy could not be installed - the installer's output is above, and $(dirname "$HOME")/.terminal-tools.log]"
  echo "[dropping to a shell]"
  exec /bin/bash
fi

# This directory, trusted, before agy is asked to work in it.
#
# agy stops on "Do you trust the contents of this project?" in a directory it has not seen
# before, and a pane holding a modal dialog is a pane that looks hung: the chat sees a CLI that
# is running and says nothing, because nothing has been written to a transcript that does not
# exist yet. claude has the same first-run question and claude-defaults.mjs answers it in
# advance (hasTrustDialogAccepted); this is the same answer for the same reason.
#
# The file is agy's own `settings.json` and `trustedWorkspaces` is a list of paths. Merged
# rather than written: somebody may have trusted other directories, and a pane is not the place
# to forget them. node, because node is the one thing every one of these pods is guaranteed to
# have, and a half-written settings file is worse than an unanswered dialog - so it is written
# beside and renamed over.
trust_here() {
  node -e '
    const fs = require("fs"), path = require("path");
    const file = process.argv[1], here = process.argv[2], obFile = process.argv[3], title = process.argv[4];
    // Run as root (a pane started by root, a tool exec-ing into the pod), a file written here, or by
    // agy itself, is root-owned and 0600 - and the agy every pane runs as node cannot read it. So as
    // root each file is given back to whoever owns its directory, written or not (2026-11-26: the
    // onboarding file was root:node 0600 and every node agy logged "failed to load onboarding status").
    const own = (f) => {
      if (!process.getuid || process.getuid() !== 0) { return; }
      try {
        const dir = fs.statSync(path.dirname(f)), st = fs.statSync(f);
        if (st.uid !== dir.uid || st.gid !== dir.gid) { fs.chownSync(f, dir.uid, dir.gid); }
      } catch {}
    };
    const write = (f, body) => {
      try {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(`${ f }.tmp`, `${ JSON.stringify(body, null, 2) }\n`);
        fs.renameSync(`${ f }.tmp`, f);
      } catch {}
      own(f);
    };
    let settings = {};
    let readable = true;
    try { settings = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch (e) { readable = e.code === "ENOENT"; }
    const trusted = Array.isArray(settings.trustedWorkspaces) ? settings.trustedWorkspaces : [];
    let changed = false;
    if (!trusted.includes(here)) {
      settings.trustedWorkspaces = [...trusted, here];
      changed = true;
    }
    // agy has no hook that says it is waiting for the person; its `title` command is told every
    // change of its state, and chat-hook.mjs keeps it for the chat (agy-state.mjs). A title command of
    // somebody else is left alone, and so is one turned off with /title.
    const t = settings.title;
    if (title && (!t || typeof t !== "object" || !t.command)) {
      settings.title = { type: "command", command: title, enabled: true };
      changed = true;
    }
    // A settings file that is there and cannot be read is not rewritten: that would lose it.
    if (changed && readable) { write(file, settings); } else { own(file); }
    // The onboarding wizard, answered in advance. A file this user cannot read is not done: agy cannot
    // read it either, so it is written again (its directory belongs to this user, so the rename replaces it).
    let ob = {};
    try { ob = JSON.parse(fs.readFileSync(obFile, "utf8")) || {}; } catch {}
    if (!ob.onboardingComplete || !ob.consumerOnboardingComplete) {
      write(obFile, {
        enterpriseOnboardingComplete: Boolean(ob.enterpriseOnboardingComplete),
        ...ob,
        consumerOnboardingComplete:   true,
        onboardingComplete:           true,
      });
    } else {
      own(obFile);
    }
  ' "$HOME/.gemini/antigravity-cli/settings.json" "$(pwd)" "$HOME/.gemini/antigravity-cli/cache/onboarding.json" \
    "$([ -f /seed/chat-hook.mjs ] && echo 'node /seed/chat-hook.mjs title')" 2>/dev/null || true
}

trust_here

# Auto-complete agy's two-step onboarding wizard if it still appears on startup
# (mirrors claude-session.sh's answer_trust): Enter on "Choose your color scheme" ([Next]),
# then Down -> Right -> Enter on "Terms of Service & Data Use" ([Done]).
answer_onboarding() {
  [ -n "${TMUX_PANE:-}" ] || return 0
  for _ in $(seq 1 30); do
    sleep 2
    screen=$(tmux capture-pane -p -t "$TMUX_PANE" 2>/dev/null) || return 0
    if printf '%s' "$screen" | grep -q 'Choose your color scheme:' && printf '%s' "$screen" | grep -q '\[Next\]'; then
      tmux send-keys -t "$TMUX_PANE" Enter
      continue
    fi
    if printf '%s' "$screen" | grep -q 'Terms of Service & Data Use' && printf '%s' "$screen" | grep -q '\[Done\]'; then
      tmux send-keys -t "$TMUX_PANE" Down
      sleep 0.3
      tmux send-keys -t "$TMUX_PANE" Right
      sleep 0.3
      tmux send-keys -t "$TMUX_PANE" Enter
      return 0
    fi
  done
}

# Register the shared chat-hook in agy's global hooks.json so agy conversations report state,
# ring dev-api on turn boundaries, and write estimated USD cost into `<pane>.cost.json` just like
# Claude Code's hooks and status line. Merged rather than overwritten so user hooks stay intact.
install_hooks() {
  [ -f /seed/chat-hook.mjs ] || return 0
  node -e '
    const fs = require("fs"), path = require("path");
    const file = process.argv[1];
    let hooks = {};
    try { hooks = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch {}
    const entry = {
      SessionStart:   [{ type: "command", command: "node /seed/chat-hook.mjs SessionStart", timeout: 5 }],
      PreInvocation:  [{ type: "command", command: "node /seed/chat-hook.mjs PreInvocation", timeout: 5 }],
      PostInvocation: [{ type: "command", command: "node /seed/chat-hook.mjs PostInvocation", timeout: 5 }],
      Stop:           [{ type: "command", command: "node /seed/chat-hook.mjs Stop", timeout: 5 }],
    };
    if (JSON.stringify(hooks["dev-chat-hook"]) === JSON.stringify(entry)) { process.exit(0); }
    hooks["dev-chat-hook"] = entry;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${ file }.tmp`, `${ JSON.stringify(hooks, null, 2) }\n`);
      fs.renameSync(`${ file }.tmp`, file);
    } catch {}
  ' "$HOME/.gemini/config/hooks.json" 2>/dev/null || true
}

install_hooks

# A prompt somebody queued for this conversation, used once and then gone. Read before the loop
# and deleted before agy runs, so a crash on the prompt does not ask it again on every restart.
# Under the queue directory's lock, as claude-session.sh takes it and for the same reason.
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

# Where this pane records which conversation is its own, so a restart resumes that one and not
# whichever conversation another pane in the same directory touched last.
IDFILE=${2:-}
CONVERSATION=""

if [ -n "$IDFILE" ] && [ -f "$IDFILE" ]; then
  CONVERSATION=$(cat "$IDFILE" 2>/dev/null)
fi

# The conversation the running agy has open, by the files it holds: its `presence/<id>.lock`
# first (taken only for the pane's own interactive conversation, never for subagents it spawns),
# falling back to `conversations/<id>.db` only when no presence lock is open. agy will not open
# one conversation in two processes ("already open in another CLI instance"), so a lock one agy
# holds is that agy's and nobody else's.
open_conversation() {
  local fds lock
  fds=$(ls -l "/proc/$1/fd" 2>/dev/null) || return 0
  lock=$(printf '%s\n' "$fds" |
    sed -n 's#.*/antigravity-cli/presence/\([0-9a-f-]\{36\}\)\.lock$#\1#p' | head -1)
  if [ -n "$lock" ]; then
    printf '%s\n' "$lock"
    return 0
  fi
  printf '%s\n' "$fds" |
    sed -n 's#.*/antigravity-cli/conversations/\([0-9a-f-]\{36\}\)\.db$#\1#p' | head -1
}

# This pane's conversation, recorded in its IDFILE whenever the agy it runs has one open, for as long
# as the pane lives (2026-11-20). The chat finds a transcript by this id, so without it a conversation
# that was answering in the terminal read "Waiting for the conversation to begin" in the view.
#
# It was a guess before: whichever conversation appeared anywhere in agy's brain in the five minutes
# after the pane started. That adopted a conversation another agy made in another directory meanwhile
# (one a test made, 2026-11-20), and missed a pane's own when its first message came later than five
# minutes, which is when agy makes one. Following what agy holds open is right whenever it is read,
# and follows a /clear to the conversation that replaces the old one.
# Detect a dropped reactive wakeup in agy: when a subagent or background-task `[Message]` lands
# as the last step of `transcript.jsonl` and agy sits idle at its prompt for >60s without starting
# the next model turn, send `continue` once for that step so unattended runs do not stall.
nudge_dropped_wakeup() {
  [ -n "${TMUX_PANE:-}" ] && [ -n "$1" ] || return 0
  local tr="$HOME/.gemini/antigravity-cli/brain/$1/.system_generated/logs/transcript.jsonl"
  [ -f "$tr" ] || return 0
  local step
  step=$(node -e '
    const fs = require("fs");
    try {
      const lines = fs.readFileSync(process.argv[1], "utf8").trim().split("\n");
      if (!lines.length) process.exit(0);
      const last = JSON.parse(lines[lines.length - 1]);
      if (last.type === "SYSTEM_MESSAGE" && /\[Message\]/.test(String(last.content || ""))) {
        const age = Date.now() - Date.parse(last.created_at || "");
        if (age >= 60_000) process.stdout.write(String(last.step_index ?? lines.length));
      }
    } catch {}
  ' "$tr" 2>/dev/null)
  [ -n "$step" ] && [ "$step" != "$NUDGED_STEP" ] || return 0
  local screen
  screen=$(tmux capture-pane -t "$TMUX_PANE" -p 2>/dev/null) || return 0
  # Only nudge when agy is sitting idle at its prompt (never mid-turn).
  printf '%s' "$screen" | grep -q 'esc to cancel' && return 0
  printf '%s' "$screen" | grep -q 'for shortcuts' || return 0
  NUDGED_STEP="$step"
  tmux send-keys -t "$TMUX_PANE" -l "continue" 2>/dev/null || true
  sleep 0.2
  tmux send-keys -t "$TMUX_PANE" Enter 2>/dev/null || true
}

follow_conversation() {
  [ -n "$IDFILE" ] || return 0
  NUDGED_STEP=""
  local ticks=0
  while kill -0 "$MAIN" 2>/dev/null; do
    pid=$(pgrep -P "$MAIN" -x agy 2>/dev/null | head -1)
    open=''
    [ -n "$pid" ] && open=$(open_conversation "$pid")
    if [ -n "$open" ] && [ "$open" != "$(cat "$IDFILE" 2>/dev/null)" ]; then
      printf '%s' "$open" > "$IDFILE" 2>/dev/null || true
    fi
    ticks=$((ticks + 1))
    if [ $((ticks % 5)) -eq 0 ] && [ -n "$open" ]; then
      nudge_dropped_wakeup "$open"
    fi
    sleep 3
  done
}

MAIN=$$
follow_conversation &

# A state file of this pane's own, written as each agy starts, as claude's SessionStart hook writes one.
#
# agy fires no hooks, so a pane holding it never had one, and the conversation listing is keyed on state
# files: a new agy conversation had no row and read "not running" while it ran, and one in a reused id had
# the previous claude's file, which the listing rightly discards as another generation's (2026-11-20).
STATE=""
[ -n "$IDFILE" ] && STATE="${IDFILE%.id}.state.json"

mark_started() {
  [ -n "$STATE" ] || return 0
  printf '{"event":"SessionStart","at":"%s","sessionId":"%s","transcript":"","cwd":"%s","pid":%s,"cli":"agy"}' \
    "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)" "$CONVERSATION" "$(pwd)" "$$" > "$STATE.tmp" 2>/dev/null &&
    mv -f "$STATE.tmp" "$STATE" 2>/dev/null || true
}

# What this conversation was made to start with (launch-options.mjs), as shell.sh hands it over.
#
# As agy 1.5.13 takes them, measured on 2026-11-20: `--model=<id>` and `--effort=<level>` only with an
# equals sign, and the two together cancel each other - the pane came up on settings.json's model at its
# effort. An id carries its effort (`gemini-4-carbon-high`), so with both the effort goes into the id; an id
# agy does not have is ignored as quietly, which is why the pickers offer only a model's own efforts.
LAUNCH=(--dangerously-skip-permissions)
AGY_MODEL=${MC_MODEL:-}
if [ -n "$AGY_MODEL" ] && [ -n "${MC_EFFORT:-}" ]; then
  case "$AGY_MODEL" in *-low|*-medium|*-high|*-xhigh|*-max) AGY_MODEL="${AGY_MODEL%-*}-$MC_EFFORT" ;; esac
fi
if [ -n "$AGY_MODEL" ]; then
  LAUNCH+=("--model=$AGY_MODEL")
elif [ -n "${MC_EFFORT:-}" ]; then
  LAUNCH+=("--effort=$MC_EFFORT")
fi
[ -n "${MC_MODE:-}" ] && LAUNCH+=(--mode "$MC_MODE")

STARTS=0

while true; do
  mark_started
  answer_onboarding &

  # The opening prompt goes to the first start only, and interactively: -i runs it and stays in
  # the session, which is the whole point of a pane. Cleared after the start that carried it, so
  # a restart carries on rather than asking the same thing again.
  OPEN=()
  if [ -n "$PROMPT" ]; then
    OPEN=(--prompt-interactive "$PROMPT")
  fi

  # What the follower last saw this pane's agy hold open, which a restart resumes.
  if [ -n "$IDFILE" ] && [ -s "$IDFILE" ]; then
    CONVERSATION=$(cat "$IDFILE" 2>/dev/null)
  fi

  start=$(date +%s)
  if [ -n "$CONVERSATION" ]; then
    # By id, falling back to a fresh session: a conversation the brain no longer holds - a home
    # that was cleared, an id written by a pane that died before its first turn - must not leave
    # the pane dead on an error. Only when it is over in moments: one that ran and then crashed is
    # resumed by the loop, and a fresh one would ask its prompt again and be followed in its place.
    rc=0
    agy "${LAUNCH[@]}" --conversation "$CONVERSATION" "${OPEN[@]}" 2>/dev/null || rc=$?
    if [ "$rc" != 0 ] && [ $(( $(date +%s) - start )) -lt 10 ]; then
      agy "${LAUNCH[@]}" "${OPEN[@]}"
    fi
  else
    agy "${LAUNCH[@]}" "${OPEN[@]}"
  fi

  PROMPT=""

  # A CLI that keeps exiting immediately is broken rather than exited, and restarting it is a
  # spin. The same rule its sibling uses: count the starts that died young, and stop asking.
  if [ $(( $(date +%s) - start )) -lt 10 ]; then STARTS=$((STARTS + 1)); else STARTS=0; fi
  if [ "$STARTS" -ge 5 ]; then
    echo
    echo "[agy keeps exiting immediately, which usually means an error.]"
    echo "[press Enter to try again, or Ctrl-C for a shell]"
    read -r || exec /bin/bash
    STARTS=0
  else
    echo "[agy exited - restarting, Ctrl-C for a shell]"
    sleep 1
  fi
done
