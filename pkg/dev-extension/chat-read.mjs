/**
 * The one read a chat makes, as a script.
 *
 * Everything the view needs about a conversation - which transcript, how long it is, the bytes
 * since the last read, each subagent's last line, the hook's state file, whether the CLI is
 * running, and the pane itself - is one script producing one string, framed by the markers in
 * chat-frames.mjs. This builds that script.
 *
 * It lived inside `poll()` in chat-conversation.ts, which was fine while the browser was the
 * only thing that ran it. The pod runs it now too - over HTTP, instead of the browser opening
 * a WebSocket and forking a process every 1.5 seconds - and two copies of a hundred lines of
 * shell is the kind of thing that is identical on the day it is written and never again. So it
 * is one function with seven arguments, and both callers are the same caller.
 *
 * Pure and importless, so `node --test` loads it directly and `scripts/gen-chat-read.mjs` can
 * render it into the seed.
 */

/**
 * The most bytes of one transcript a read carries, past where it was asked from.
 *
 * The first read of a long transcript takes only its last CAP bytes (below), and every read after
 * it is the delta from where the last one ended. That delta had no bound, and a single turn can
 * write megabytes at once: a tool result holding screenshots or video frames, and the CLI's
 * request blobs beside it, are a megabyte a line. A delta of four of them was more than agents-api
 * takes from one script (MAX_OUTPUT, 4 MiB), so the read was killed - and every read after it was
 * asked from the same offset and killed the same way, and the chat sat on "Not read just now"
 * until the page was reloaded. So every read stops at CAP bytes, wherever that is in a line, and
 * says it ended there (`@@SIZE`): the view keeps a cut line as its remainder until the next read
 * finishes it, and the reader reads again at once while it is behind (state-api.mjs, readOnce).
 */
export const CHAT_READ_CAP = 1048576;

/**
 * @param {object} at
 * @param {string} at.id      The pane's id, e.g. `p-lte-issue-14904-1`.
 * @param {number|string} at.off   Bytes of the main transcript already read; 0 for a first read.
 * @param {string} at.sub     The subagent being followed, or '' for the main conversation.
 * @param {number|string} at.soff  Bytes of that subagent's transcript already read.
 * @param {string} at.nonce   This read's marker token. See frameNonce in chat-frames.mjs.
 * @param {string} at.projKey claude's directory name for the working directory.
 * @param {string} at.cli     Which CLI holds the pane: `claude` or `agy`.
 * @returns {string} A shell script whose stdout is the framed read.
 */
export function chatReadScript({ id, off, sub, soff, nonce, projKey, cli }) {
  return [
    // CAP bounds the FIRST read of a transcript. A conversation that has run for hours has a
    // transcript of many megabytes, and shipping the whole of it through one exec (base64
    // over the WebSocket, inside the poll's timeout) does not arrive - so the @@DATA block
    // never lands whole, parseTranscript sees nothing, and the chat sits on "Nothing has been
    // said yet." even though the pane (read separately, below) is full. So on the first read
    // (OFF is 0) only the last CAP bytes are taken: the recent history, which is what the
    // view is for, small enough to arrive every time. A partial first line from cutting
    // mid-file is dropped by parseTranscript, and the browser sets its offset to the true
    // size, so every read after this one is just the delta.
    // Every read after the first stops at CAP bytes too (CHAT_READ_CAP says why).
    `ID=${ JSON.stringify(id) }; OFF=${ off }; SUB=${ JSON.stringify(sub) }; SOFF=${ soff }; CAP=${ CHAT_READ_CAP }; N=${ JSON.stringify(nonce) }`,
    `PROJ="$HOME/.claude/projects/${ projKey }"`,
    'uuid=$(cat "$(dirname "$HOME")/sessions/$ID.id" 2>/dev/null)',
    // Ended, its id file went with its directory (sessions.sh, `end`). What its hook last wrote stays, and names it too.
    '[ -n "$uuid" ] || [ -d "$(dirname "$HOME")/sessions/$ID" ] || uuid=$(sed -n \'s/.*"sessionId":"\\([^"]*\\)".*/\\1/p\' "$(dirname "$HOME")/sessions/$ID.state.json" 2>/dev/null)',
    'FILE=""',
    /*
     * Where the transcript is, which is the one thing about reading a conversation that the
     * CLI decides.
     *
     * claude keeps one file per conversation in a directory named for the working directory;
     * agy keeps a directory per conversation with the transcript inside it. Both are found
     * from the same id file - the pane writes it (claude-session.sh, agy-session.sh) - so the
     * difference here is a path and nothing else.
     *
     * Without an id file, claude falls back to the directory's transcript - but only one no
     * other conversation has claimed. Conversations share a working directory, because every
     * conversation of a workspace runs in its checkout, so "the newest transcript" is
     * somebody else's as often as not.
     *
     * "Exactly one transcript" was the guard and it is not enough. A workspace with two
     * conversations where only the first has ever run has exactly one transcript, and the
     * second - which has no id file, because it has never started - was handed the first's.
     * Two tabs, the same history under both, which is what it looks like from outside.
     *
     * So the candidate is refused when another conversation's `.id` file names it. Those
     * files hold the transcript's uuid, so this asks the question directly and without
     * taking an id apart in shell - the thing conversation-id.mjs exists so that nothing
     * does. The case the fallback is actually for still works: a conversation whose id file
     * has not landed yet, in a workspace where nothing else claims the transcript.
     *
     * agy gets no such fallback at all: its id lives in a map keyed by that shared
     * directory, so the guess there is not "probably somebody else's" but "certainly whoever
     * ran last" - see claimed_elsewhere in agy-session.sh.
     */
    ...(cli === 'agy' ? [
      'BRAIN="$HOME/.gemini/antigravity-cli/brain"',
      'if [ -n "$uuid" ]; then if [ -f "$BRAIN/$uuid/.system_generated/logs/transcript_full.jsonl" ]; then FILE="$BRAIN/$uuid/.system_generated/logs/transcript_full.jsonl"; elif [ -f "$BRAIN/$uuid/.system_generated/logs/transcript.jsonl" ]; then FILE="$BRAIN/$uuid/.system_generated/logs/transcript.jsonl"; fi; fi',
    ] : [
      // Reject path separators or glob/traversal tokens in $uuid before searching across projects.
      'case "$uuid" in ""|*/*|*..*|*"*"*|*"?"*|*"["*) SAFE_UUID="" ;; *) SAFE_UUID="$uuid" ;; esac',
      'if [ -n "$SAFE_UUID" ] && [ -f "$PROJ/$SAFE_UUID.jsonl" ]; then FILE="$PROJ/$SAFE_UUID.jsonl";',
      'elif [ -n "$SAFE_UUID" ]; then',
      '  for cand in "$HOME/.claude/projects"/*/"$SAFE_UUID.jsonl"; do',
      '    if [ -f "$cand" ]; then FILE="$cand"; break; fi',
      '  done',
      'fi',
      'if [ -z "$FILE" ] && [ "$(ls "$PROJ"/*.jsonl 2>/dev/null | wc -l)" -eq 1 ]; then',
      '  CAND=$(ls "$PROJ"/*.jsonl 2>/dev/null | head -1); CU=$(basename "$CAND" .jsonl)',
      '  SESS="$(dirname "$HOME")/sessions"',
      '  if ! grep -lFx "$CU" "$SESS"/*.id 2>/dev/null | grep -qv "^$SESS/$ID\\.id$"; then FILE="$CAND"; fi',
      'fi',
    ]),
    'echo "@@FILE-$N $FILE"',
    /*
     * The bytes from FROM to SIZE, and not one more: `head -c` stops where the size was taken.
     *
     * Without it the read ran to wherever the file had got by the time `tail` reached it, while
     * the reader moved its offset to SIZE - so a line claude wrote between the two was taken now
     * and again on the next read, and drawn twice. It took a write landing in the few milliseconds
     * between `wc` and `tail` when the read was a poll; once agents-api reads the moment the file
     * changes (step A5c's stream), the read and the write come together as a rule.
     */
    // `@@SIZE` is where this read ended, which is the file's size unless the read stopped at CAP:
    // the reader's next offset either way. A file shorter than the offset still says so.
    'if [ -n "$FILE" ] && [ -f "$FILE" ]; then size=$(wc -c < "$FILE"); FROM=$OFF; if [ "$OFF" -eq 0 ] && [ "$size" -gt "$CAP" ]; then FROM=$((size - CAP)); fi; if [ $((size - FROM)) -gt "$CAP" ]; then size=$((FROM + CAP)); fi; echo "@@SIZE-$N $size"; echo "@@FROM-$N $FROM"; if [ "$size" -gt "$FROM" ]; then echo "@@DATA-$N"; tail -c +$((FROM+1)) "$FILE" | head -c $((size - FROM)); echo; echo "@@ENDDATA-$N"; fi; fi',
    /*
     * The chosen subagent's own transcript, capped the same way as the session's.
     *
     * claude keeps them beside the session's file, in a directory named for it. agy gives
     * each subagent a brain of its own - a directory under the same root as the parent's,
     * named for the subagent's conversation id - so there is no "beside" to point at, only
     * another session read exactly like this one.
     */
    ...(cli === 'agy' ? [
      'if [ -n "$SUB" ]; then if [ -f "$BRAIN/$SUB/.system_generated/logs/transcript_full.jsonl" ]; then SF="$BRAIN/$SUB/.system_generated/logs/transcript_full.jsonl"; else SF="$BRAIN/$SUB/.system_generated/logs/transcript.jsonl"; fi; fi',
    ] : [
      'if [ -n "$SUB" ] && [ -n "$FILE" ]; then SF="${FILE%.jsonl}/subagents/agent-$SUB.jsonl"; fi',
    ]),
    'if [ -n "$SF" ] && [ -f "$SF" ]; then ssize=$(wc -c < "$SF"); SFROM=$SOFF; if [ "$SOFF" -eq 0 ] && [ "$ssize" -gt "$CAP" ]; then SFROM=$((ssize - CAP)); fi; if [ $((ssize - SFROM)) -gt "$CAP" ]; then ssize=$((SFROM + CAP)); fi; echo "@@SSIZE-$N $ssize"; if [ "$ssize" -gt "$SFROM" ]; then echo "@@SDATA-$N"; tail -c +$((SFROM+1)) "$SF" | head -c $((ssize - SFROM)); echo; echo "@@ENDSDATA-$N"; fi; fi',
    /*
     * Every subagent's last line and when it was written, for the list of them.
     *
     * The head line carries the subagent's NAME after its mtime for agy, because that is
     * the only place agy says what one is for: claude names a subagent in the Agent call
     * that started it, which the transcript already has, and agy records it in a file of
     * its own - `{"subagentDescriptor":{"typeName":"repro-recorder","role":"Misc bug
     * recorder"}}`. The reader takes everything after the mtime as the name, so claude's
     * lines, which have nothing after it, are unchanged.
     *
     * NOTE the quoting. This grep used to be written `grep "\"type\":\"assistant\""`,
     * and in a single-quoted JavaScript string `\"` is just `"` - so the shell was handed
     * `grep ""type":"assistant""`, which it concatenates into the pattern `type:assistant`.
     * That matches nothing in a transcript, so every subagent's last line has been empty
     * since this was written; only the mtime beside it (and so "6 working") ever worked.
     * Single quotes inside a template literal, which survive both languages intact.
     */
    ...(cli === 'agy' ? [
      'SUBS="$BRAIN/$uuid/.system_generated/subagents"',
      'if [ -n "$uuid" ] && [ -d "$SUBS" ]; then for f in "$SUBS"/*.json; do [ -f "$f" ] || continue; id=$(basename "$f" .json); T="$BRAIN/$id/.system_generated/logs/transcript.jsonl"; [ -f "$T" ] || continue;',
      /*
       * The backslashes are doubled on purpose.
       *
       * A template literal refuses `\(` as an invalid escape and `\1` as an octal one, and
       * a single-quoted string - how the broken grep above was written - drops the
       * backslash silently and hands sed a pattern with no group in it. `\\(` in the
       * source is `\(` in the string, which is what sed's BRE wants.
       */
      `  role=$(sed -n 's/.*"role":"\\([^"]*\\)".*/\\1/p' "$f" | head -1)`,
      // ── agy: subagent rows (agy implementer, 2026-11-26) ──
      // A subagent agy killed is said so in its name, rather than read as idle for ever.
      '  case "$(cat "$f" 2>/dev/null)" in *SUBAGENT_STATE_KILLED*) role="$role (stopped)" ;; esac',
      '  echo "@@TAIL-$N $id $(stat -c %Y "$T") $role"',
      /*
       * Its last reply or call, not its last step: a tool's output is `source: MODEL` too, and its
       * first line ("Created At: 2026-...") was every subagent's "last said" between replies. A
       * reply's line carries the model's thinking first and runs to tens of kilobytes, so the
       * thinking is taken out before the line is cut, and more of the file is searched.
       */
      `  tail -c 65536 "$T" | grep -F '"type":"PLANNER_RESPONSE"' | tail -n 1 | sed -E 's/"thinking":"([^"\\]|\\\\.)*",?//' | cut -c1-3000`,
      // ── end agy ──
      'done; echo "@@ENDTAILS-$N"; fi',
    ] : [
      /*
       * The subagent's own description, from the `.meta.json` claude writes beside its transcript:
       * the chat found subagents only by an id in the Agent call's result, so one whose launch was
       * before the part of the transcript read was never listed, and none had a name of its own.
       */
      'if [ -n "$FILE" ] && [ -d "${FILE%.jsonl}/subagents" ]; then for f in "${FILE%.jsonl}"/subagents/agent-*.jsonl; do [ -f "$f" ] || continue; id=$(basename "$f" .jsonl); id=${id#agent-};',
      `  desc=$(sed -n 's/.*"description":"\\([^"]*\\)".*/\\1/p' "\${f%.jsonl}.meta.json" 2>/dev/null | head -1 | cut -c1-80)`,
      '  echo "@@TAIL-$N $id $(stat -c %Y "$f") $desc";',
      /*
       * Its last whole assistant line, found by reading back further each time: 8 KB, 64 KB, then
       * 512 KB. A transcript often ends in records much larger than a reply (an api-request record,
       * a tool's long result), and the last 6 KB alone held no assistant line at all - the row then
       * said "Starting" or nothing, and flickered as lines came and went. The first line of each
       * window is dropped, since it starts mid-line unless the window is the whole file.
       */
      `  sz=$(stat -c %s "$f"); last=""; for n in 8192 65536 524288; do if [ "$n" -ge "$sz" ]; then last=$(grep -F '"type":"assistant"' "$f" | tail -n 1); break; fi; last=$(tail -c "$n" "$f" | tail -n +2 | grep -F '"type":"assistant"' | tail -n 1); [ -n "$last" ] && break; done; printf '%s\\n' "$last" | cut -c1-3000`,
      'done; echo "@@ENDTAILS-$N"; fi',
    ]),
    // The hook state file (seed/chat-hook.mjs): the last thing claude said it was doing.
    'echo "@@HOOK-$N"; cat "$(dirname "$HOME")/sessions/$ID.state.json" 2>/dev/null; echo; echo "@@ENDHOOK-$N"',
    // ── agy: status (agy implementer, 2026-11-26) ──
    // What agy's `title` command last said it was doing (seed/chat-hook.mjs `title`, agy-state.mjs).
    ...(cli === 'agy' ? ['echo "@@AGY-$N"; cat "$(dirname "$HOME")/sessions/$ID.agy.json" 2>/dev/null; echo; echo "@@ENDAGY-$N"'] : []),
    // ── end agy ──
    ...paneLines(cli),
  ].join('\n');
}

/**
 * The pane part of the read on its own: whether the CLI is running in it, and its last lines.
 *
 * agents-api's chat stream (step A5c) runs this on a tick to learn whether the pane has changed -
 * a question drawn, a permission asked, the busy line moving - which no file it can watch says;
 * and only when it has does it run the whole read above. The same lines as the end of that read,
 * so what the stream compares is what the chat is sent.
 *
 * @param {object} at
 * @param {string} at.id    The pane's id.
 * @param {string} at.nonce This read's marker token.
 * @param {string} at.cli   Which CLI holds the pane: `claude` or `agy`.
 * @returns {string} A shell script whose stdout is `@@ALIVE` (when it is running) and `@@PANE`.
 */
export function chatPaneScript({ id, nonce, cli }) {
  return [`ID=${ JSON.stringify(id) }; N=${ JSON.stringify(nonce) }`, ...paneLines(cli)].join('\n');
}

function paneLines(cli) {
  return [
    /*
     * Whether the CLI is running in the pane at all. The pane's own command is the loop that
     * runs it (claude-session.sh, agy-session.sh), so the CLI is that loop's child - and a
     * pane with the loop but no child is a shell, whatever the transcript's last line says.
     *
     * The program's name is the CLI's: this asked for `claude` on every pane, so an
     * Antigravity pane with agy running in it reported nothing, and the chat said
     * "Antigravity is not running in this pane" under a conversation that was answering.
     */
    `if tmux has-session -t "=mc-$ID" 2>/dev/null; then P=$(tmux display -p -t "=mc-$ID:" "#{pane_pid}" 2>/dev/null); [ -n "$P" ] && pgrep -P "$P" -x ${ cli } >/dev/null 2>&1 && echo "@@ALIVE-$N"; fi`,
    'echo "@@PANE-$N"',
    // Sixty lines: a detached pane is 200x50 now (shell.sh), and a dialog's first lines - the
    // command a permission is about - are at the top of it.
    'if tmux has-session -t "=mc-$ID" 2>/dev/null; then tmux capture-pane -p -t "=mc-$ID:" | tail -n 60; else echo "@@NOPANE-$N"; fi',
  ];
}
