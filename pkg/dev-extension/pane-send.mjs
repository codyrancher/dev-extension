// Putting a prompt into a claude pane, and knowing whether it went in.
//
// One copy, because there were two and the second kept the bug the first had fixed. The rail's
// actions (conversations.ts, sendToPane) and the chat's own composer (chat-conversation.ts, say)
// both paste into a tmux pane and press Enter, and both used to decide it had worked by one
// question: is the message still in the composer? A no was read as "it was submitted". Since
// refactor step A5a the agent pod's panes are typed into by agents-api (`POST /conversations/type`
// in seed/agent/state-api.mjs, which gen-seed.mjs copies this beside), for the page and dev-api
// alike; the page runs it by exec only for a pane in another pod.
//
// A no also means "it was never there". Measured on pr-19714: the pane had just auto-compacted
// while idle, the paste reached nothing, the composer stayed empty - and the very first look
// said SENT, under a banner reading "The agent is reviewing the new commits". Two hours later
// the pane still read `❯` with nothing in it and the conversation had no such turn.
//
// So arrival is established before departure is asked about, and the hook's own log - which
// records one line per prompt claude accepts - is the first thing consulted rather than the
// last resort.

/**
 * The composer: the `>` or `❯` row under a rule, down to the rule under it - the one at the BOTTOM
 * of the screen, whose closing rule is within the last few lines (only the footer is under it).
 *
 * The last such region on the screen was the rule this used, and it was not enough: Antigravity
 * draws the same rule above every prompt it echoes into its transcript, so with a question up -
 * which takes the composer away - the echo of the prompt above it was read as the composer, the
 * screen was not a dialog, and a send pasted into the question and pressed Enter six times,
 * picking its "(Recommended)" answer (2026-11-26). So the box is looked for from the bottom up,
 * past what both CLIs draw under it (agy's running tasks, between rules of their own; the footer),
 * and never past a dialog's highlighted row: a box above one of those is an echo, not a composer.
 * A numbered row under a rule is a dialog's ("❯ 4. Chat about this"), not a composer either.
 */
const COMPOSER_FN = 'composer() { printf \'%s\\n\' "$1" | awk \'{ s = $0; gsub(/│|┃|▎|╭|╮|╰|╯/, " ", s); sub(/[ \\t]+$/, "", s); a[NR] = s } END { L = NR; while (L > 0 && a[L] ~ /^[ \\t]*$/) L--; for (c = L; c >= 1; c--) { if (a[c] ~ /^ *(❯|›|>) *[0-9]+\\. /) exit; if (a[c] !~ /^ *(───|━━━|═══)/) continue; for (o = c - 1; o >= 1 && a[o] !~ /^ *(───|━━━|═══)/; o--) ; if (o >= 1 && a[o + 1] ~ /^ *(>|❯)/ && a[o + 1] !~ /^ *(>|❯) *[0-9]+\\. /) { for (i = o + 1; i < c; i++) printf "%s\\n", a[i]; exit } } }\'; }';

/**
 * Whether the screen shows a dialog: no composer, no idle/busy composer footer, and a highlighted
 * option row near the bottom - a numbered one (`❯ 1. Yes`, agy's `> 1. …`) or claude's unnumbered
 * cursor row, indented (`  ❯ No, exit`; the composer's own `❯` is in the first column). Both CLIs
 * take the composer away while a dialog is up, which is what makes this safe to ask of a screen in
 * the middle of a turn.
 */
const DIALOG_CHECK = [
  'dialog() { [ -n "$(composer "$1")" ] && return 1; _tail=$(printf \'%s\\n\' "$1" | awk \'NF\' | tail -n 4); printf \'%s\\n\' "$_tail" | grep -qE \'\\? for shortcuts|shift\\+tab to cycle|esc to interrupt\' && return 1; if printf \'%s\\n\' "$_tail" | grep -qE \'^ *esc to cancel\'; then printf \'%s\\n\' "$1" | tail -n 30 | grep -qE \'Navigate|enter Select|esc Skip|space Toggle|Question [0-9]+/[0-9]+:|(Run this command|Allow access to this URL|Allow calling this tool)\\?\' || return 1; fi; printf \'%s\\n\' "$1" | tail -n 30 | grep -qE \'^ *(❯|›|>) *[0-9]{1,2}\\. +[^ ]|^ +(❯|›) +[^ ]\'; }',
];

/** Six turns of roughly a second: long enough for a TUI to redraw, short enough for a click. */
const TRIES = 6;

/** Half-second looks: a minute, well past any resume measured. */
const READY_TRIES = 120;

/**
 * The probe fragment to look for in the composer after pasting `text`.
 *
 * Pasted image paths (`/workspace/.images/…jpg`) are replaced in Claude's composer with `[Image #1]`
 * and word-wrap in an 80-column pane, so a probe that includes one fails a literal line match even
 * while the surrounding sentence is sitting in the box. Stripping image paths first picks the plain
 * words before or after the image; a message that is only an image path falls back to the path itself
 * (and is matched in the composer by `[Image #1]`).
 *
 * @param {string} text
 * @returns {string}
 */
export function probeForSend(text) {
  const raw = String(text || '');
  const clean = raw
    .split(/\r?\n|(?:^|\s)\/\S+\.(?:png|jpe?g|gif|webp|bmp)(?=\s|$)/i)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .find((s) => s.length >= 4)
    || raw.replace(/\s+/g, ' ').trim();

  return clean.slice(0, 48);
}

/**
 * The shell for one send, as lines. Ends by echoing exactly one word: see PANE_SEND_RESULTS.
 *
 * @param {object} o
 * @param {string} o.pane The tmux target, quoted as the host needs it.
 * @param {string} o.file The file holding the text to paste.
 * @param {string} o.frag The file holding the probe - enough of the first line to recognise.
 * @param {string} o.events The pane's hook log, or '' when the host cannot name it.
 * @param {string} [o.buffer] The tmux buffer name to paste from.
 * @param {string} [o.as] A prefix that runs tmux as the pane's user ('' when already them).
 * @param {boolean} [o.agent] Refuse a pane the agent is not running in: NOAGENT, nothing pasted.
 * @param {boolean} [o.force] Bypass the dialog() guard (for explicit "Send anyway" recovery).
 * @returns {string[]}
 */
export function paneSendScript({
  pane, file, frag, events, buffer = 'mc-send', as = '', agent = false, force = false,
}) {
  const tmux = `${ as }tmux`;
  // Without a log to read, the two checks that need it are left out rather than faked: the
  // script then rests on the composer alone, which is all it ever had.
  const took = events
    ? [
      `  after=$(wc -c < ${ events } 2>/dev/null || echo 0)`,
      // Only a prompt recorded AFTER the paste: the log also grows with the Stop of a turn that was
      // ending as this was typed (a question talked over, 2026-11-26), and a UserPromptSubmit still
      // in its last three lines from before then read as this message having been taken.
      `  if [ "$after" != "$before" ] && tail -c +$((before + 1)) ${ events } 2>/dev/null | grep -q UserPromptSubmit; then done_ SENT; fi`,
    ]
    : [];

  /*
   * The agent rather than the shell it drops to between runs, or when claude is not installed or
   * keeps failing: a message pasted into that is run by bash. tmux says `bash` for every pane, so
   * what is asked is whether the pane's process has a claude (or agy) child - the same question
   * `sessions.sh pane` answers, asked here so that typing is one script and not a read before it.
   */
  const agentCheck = agent
    ? [
      `pid=$(${ tmux } display-message -p -t ${ pane } '#{pane_pid}' 2>/dev/null) || done_ NOPANE`,
      `ps -o comm= --ppid "$pid" 2>/dev/null | grep -qE '^(claude|agy)([^A-Za-z0-9_]|$)' || done_ NOAGENT`,
    ]
    : [];

  return [
    `done_() { rm -f ${ file } ${ frag }; echo "$1"; exit 0; }`,
    ...DIALOG_CHECK,
    /*
     * The composer, and only the composer, is where the probe is looked for (2026-11-19).
     *
     * Antigravity writes the message into its transcript as it takes it, so the probe was still on
     * screen after a send that worked; and it has no hook log to say SENT first. Every agy send came
     * back STUCK, and the page kept the message in the box after it was in the conversation. Both
     * CLIs draw the composer as the `>` or `❯` line under a rule, down to the next rule: that is
     * what `composer` prints - the LAST such region on the screen (2026-11-20), because Antigravity
     * draws the same rule above each message it echoes into its transcript, and the first region was
     * the echo of the message just sent, which never leaves. A screen with no such box (an older
     * claude's rounded one) is looked at whole, as before.
     */
    COMPOSER_FN,
    ...agentCheck,
    // How long the hook's log is before anything is pasted, so a line appended to it below is
    // this prompt being accepted and not one from a minute ago.
    events ? `before=$(wc -c < ${ events } 2>/dev/null || echo 0)` : 'before=0',
    /*
     * What the bottom of the pane says before the paste.
     *
     * The weaker of the two arrival signals and the one that covers the case the probe cannot:
     * a paste big enough for the CLI to fold into `[Pasted text #1 +40 lines]` never puts its
     * own first line on screen. It still changes the composer, and a pane this is being typed
     * into is an idle or waiting one, so a bottom that is byte-for-byte what it was is a pane
     * that took nothing at all.
     */
    /*
     * A dialog on the screen takes the keyboard, and Enter answers it with its highlighted row -
     * "Yes" on a permission prompt, "No, exit" on the trust dialog, the first answer of a question -
     * while the message never reaches the box. The page refuses to send into one it has read, but
     * its read is a second old, and the rail's actions and dev-api send without one. So nothing is
     * pasted into a screen that shows one, and nothing is entered once one has come up.
     */
    `screen=$(${ tmux } capture-pane -p -t ${ pane } 2>/dev/null) || done_ NOPANE`,
    ...(force ? [] : ['dialog "$screen" && done_ DIALOG']),
    `start=$(printf '%s\\n' "$screen" | tail -6)`,
    `start_q=$(printf '%s\\n' "$screen" | grep -c '^ *▸ ' || true)`,
    `${ tmux } load-buffer -b ${ buffer } ${ file } 2>/dev/null || done_ NOBUFFER`,
    `${ tmux } paste-buffer -b ${ buffer } -t ${ pane } -d -p 2>/dev/null || done_ NOPANE`,
    'seen=no',
    'moved=no',
    'n=0',
    `while [ $n -lt ${ TRIES } ]; do`,
    '  sleep 0.4',
    ...took,
    `  screen=$(${ tmux } capture-pane -p -t ${ pane } 2>/dev/null) || done_ NOPANE`,
    // A dialog that came up after the paste - claude asking for permission at that moment - is not
    // pressed on: what was pasted is in its box or in the dialog, and either is better than an answer.
    ...(force ? [] : ['  dialog "$screen" && done_ DIALOG']),
    `  [ "$(printf '%s\\n' "$screen" | tail -6)" = "$start" ] || moved=yes`,
    '  box=$(composer "$screen"); [ -n "$box" ] || box=$screen',
    '  [ "$(printf \'%s\\n\' "$screen" | grep -c \'^ *▸ \' || true)" -gt "$start_q" ] && [ -z "$(printf \'%s\\n\' "$box" | sed \'s/^ *[>❯] *//\' | tr -d \' \\t\\r\\n\')" ] && seen=yes',
    `  if printf '%s\\n' "$box" | grep -qF -f ${ frag }; then`,
    '    seen=yes',
    `  elif printf '%s\\n' "$box" | tr '\\r\\n\\t' '   ' | tr -s ' ' | grep -qF -f ${ frag }; then`,
    '    seen=yes',
    '  elif printf \'%s\\n\' "$box" | grep -qE \'\\[(Pasted text|Image|\\.\\.\\.Truncated text) #[0-9]+\'; then',
    '    seen=yes',
    // It was on screen and is not now, and the composer is the only place it was: entered.
    '  elif [ "$seen" = yes ]; then',
    '    done_ SENT',
    '  fi',
    // Press, then look next time round: the paste has to have been read before Enter means
    // anything. An extra press on an empty composer submits nothing, so pressing again costs
    // nothing and is the only way past a TUI that swallowed the first one.
    `  ${ tmux } send-keys -t ${ pane } Enter 2>/dev/null || done_ NOPANE`,
    '  sleep 0.5',
    '  n=$((n+1))',
    'done',
    // Something arrived and no prompt was recorded: it is sitting there. Which is a safe thing
    // to be wrong about - the person opens the conversation and sees either the text or the
    // turn - where "sent" over a pane that took nothing is not.
    '[ "$seen" = yes ] || [ "$moved" = yes ] && done_ STUCK',
    'done_ NOTTYPED',
  ];
}

/**
 * Wait for a pane that was just started to be able to take a prompt.
 *
 * A paste into a claude still resuming is lost. The footer is drawn with the composer, so it is
 * the first thing on screen that means it. Claude only: nothing else draws it. Running out is not
 * an error here; the send that follows reports what really happened.
 *
 * @param {object} o
 * @param {string} o.pane The tmux target, quoted as the host needs it.
 * @param {string} [o.as] A prefix that runs tmux as the pane's user.
 * @param {number} [o.tries] Half-second looks before giving up, for a caller with less time.
 * @returns {string[]}
 */
export function paneReadyScript({ pane, as = '', tries = READY_TRIES }) {
  return [
    COMPOSER_FN,
    'n=0',
    `while [ $n -lt ${ Math.max(1, Math.trunc(Number(tries)) || READY_TRIES) } ]; do`,
    // The composer, or a footer of any permission mode, not only bypass's "bypass permissions": a
    // pane started in plan, auto or default mode never draws those words, and every wake of one
    // waited out the whole minute. All of them end in "shift+tab to cycle"; default mode's footer
    // is "? for shortcuts".
    `  s=$(${ as }tmux capture-pane -p -t ${ pane } 2>/dev/null)`,
    '  { [ -n "$(composer "$s")" ] || printf \'%s\\n\' "$s" | grep -qE \'bypass permissions|shift\\+tab to cycle|\\? for shortcuts\'; } && { echo READY; exit 0; }',
    '  sleep 0.5',
    '  n=$((n+1))',
    'done',
    'echo NOTREADY',
  ];
}

/** Every word the script can end with. Only SENT means the prompt is with the agent. */
export const PANE_SEND_RESULTS = ['SENT', 'NOAGENT', 'NOBUFFER', 'NOPANE', 'STUCK', 'NOTTYPED', 'DIALOG'];
