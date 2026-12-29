// What a conversation's terminal is asking, as one shape whichever CLI asks it.
//
// The chat answers for the person when they cannot see the terminal, so the two things it must
// never get wrong are what is being asked and how the answer goes in. Both used to be scattered:
// the dialog's shape was read in chat.ts (readPane) and chat-state.mjs (paneAsk), turned into a
// card in chat-conversation.ts (paneFromState) and answered there with "the digit, 250 ms, Enter"
// whatever the dialog was. That last part was wrong for the CLI it was written for: in 2.1.332 a
// numbered select takes the digit as the choice and moves on (measured on the login select, which
// went to its next screen at "3" with no Enter), so the Enter landed on whatever came next - the
// next permission prompt, the next question. And a dialog was only drawn while a Notification hook
// said one was up, which half of them never send.
//
// So this module is the one place that:
//   - recognises each of claude's own screens (screenDialog), from the screen itself and in every
//     phase, because a trust dialog, a login method select or a rate-limit menu fires no hook;
//   - builds the dialog the chat draws (ConversationDialog, typed in chat-conversation.ts, written
//     down for the other CLI's reader in /tmp/cli-audit/dialog-interface.md);
//   - says what a message typed while one is open does (sendRoute) and what keys a choice is
//     (choiceKeys), from the highlight on screen now rather than from a habit.
//
// Pure and importless: chat-state.mjs builds the phase on it, node tests load it as it is, and
// tests/fixtures/claude/screens holds the screens it is pinned to.

/* ── The screen ──────────────────────────────────────────────────────────────────────────────── */

/** A rule: the CLI's separators (`───`, the panel's top edge `▔▔▔`, the dashed `╌╌╌`). */
const RULE = /^\s*[─━═╌▔▁]{8,}[\s─━═╌▔▁]*$/;
/** A row with the cursor on it, and a numbered row with or without it. */
const NUMBERED = /^(\s*)(❯|›|>)?\s*(\d{1,2})\.\s+(\S.*)$/;
const CURSOR = /^(\s*)(❯|›)\s+(\S.*)$/;
/** The key hints under a dialog: what tells a panel from the conversation above the composer. */
const HINT = /\b(?:esc|enter|tab|space) to (?:cancel|close|go back|exit|confirm|select|save|continue|submit|navigate|amend|toggle|stay)\b|↑\/↓ to navigate|\bto navigate\b|any key to stay/i;
/** The composer's footer: the conversation is listening, whatever is drawn above it. */
const FOOTER = /shift\+tab to cycle|\? for shortcuts|esc to interrupt|bypass permissions|accept edits on|plan mode on|auto mode on/i;

/**
 * The screen as lines: box edges blanked, trailing space and blank tail dropped.
 *
 * @param {string} paneText
 * @returns {string[]}
 */
export function screenLines(paneText) {
  const lines = String(paneText || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[│┃▎╭╮╰╯]/g, ' ').replace(/\s+$/, ''));

  while (lines.length && !lines[lines.length - 1].trim()) {
    lines.pop();
  }

  return lines;
}

/**
 * Where the composer is: the `❯`/`>` row under a rule, or -1.
 *
 * Both CLIs draw it that way and both take it away while a dialog is up, so its absence is the
 * strongest single sign that something else owns the keyboard. Looked for from the bottom up, past
 * what is drawn under it (agy's running tasks, the footer), and never past a dialog's highlighted
 * row: agy draws the same rule over every prompt it echoes, and with a question up that echo was
 * read as the composer (pane-send.mjs's `composer` does the same, in the shell). A numbered row
 * under a rule is a dialog's row (a multi-select draws "Chat about this" under one), not a composer.
 *
 * @param {string[]} lines
 * @returns {number}
 */
export function composerAt(lines) {
  // The composer's rules are solid and may carry a title ("──── chat-ui-test-plan ─" once a plan
  // has named the session, 2.1.332): a rule here is a line that starts with one.
  const rule = (l) => /^\s*[─━═]{3,}/.test(l);

  for (let c = lines.length - 1; c >= 1; c--) {
    if (/^\s*(?:❯|›|>)\s*\d{1,2}\.\s/.test(lines[c])) {
      return -1;
    }
    if (!rule(lines[c])) {
      continue;
    }
    let o = c - 1;

    while (o >= 0 && !rule(lines[o])) {
      o--;
    }
    if (o >= 0 && /^\s*(❯|>)(\s|$)/.test(lines[o + 1]) && !NUMBERED.test(lines[o + 1])) {
      return o + 1;
    }
  }

  return -1;
}

/** The common left margin of some lines: the fullscreen renderer draws everything one column in. */
function margin(lines) {
  let least = Infinity;

  for (const l of lines) {
    if (l.trim() && !RULE.test(l)) {
      least = Math.min(least, l.length - l.trimStart().length);
    }
  }

  return Number.isFinite(least) ? least : 0;
}

/**
 * Lines without their common margin, so "indented" means indented relative to the dialog.
 *
 * @param {string[]} lines
 * @returns {string[]}
 */
export function unmargin(lines) {
  const m = margin(lines);

  return m ? lines.map((l) => (RULE.test(l) ? l : l.slice(Math.min(m, l.length - l.trimStart().length)))) : lines;
}

/**
 * The option list at the bottom of the screen.
 *
 * Numbered (`❯ 1. Yes`): the last run of consecutive numbers, which is how a numbered list in
 * claude's own message above the dialog is left behind; a line under a row that is indented past
 * its number is the row's description (claude wraps a long label the same way, so both read as
 * one). Unnumbered (`❯ No, exit` over `  Yes, I trust this folder`, which is how the trust dialog
 * draws in 2.1.332): the cursor row and its siblings at the same column.
 *
 * @param {string[]} lines
 * @returns {{ rows: { key: string, label: string, description: string, selected: boolean, line: number }[], numbered: boolean, start: number, end: number } | null}
 */
/**
 * Where a preview drawn beside the options starts in a row: its first box-drawing character, and the
 * rest of the line. A question with previews draws each answer's preview to the right of the list, so
 * a row read whole was "Cards on desktop too ┌──────┐", a chip 900 pixels wide on a phone (2026-11-27).
 */
const BESIDE = /\s*[│┃┌┐└┘├┤┬┴┼╭╮╰╯─━═║╔╗╚╝][\s\S]*$/;

export function optionRows(lines) {
  let rows = [];
  let run = [];
  // A row that reaches the right edge was wrapped there, and its next line is the rest of its label.
  const width = Math.max(0, ...lines.map((l) => l.length));

  for (let i = 0; i < lines.length; i++) {
    const m = NUMBERED.exec(lines[i]);

    if (m) {
      if (!run.length || Number(m[3]) !== Number(run[run.length - 1].key) + 1) {
        run = [];
      }
      // A row's hint after " · " (the login select's "· API usage billing", a permission's "· auto mode
      // handles these prompts for you") is its description, not part of what it is called.
      const said = m[4].replace(BESIDE, '');
      const [name, ...hint] = said.replace(/\s{2,}.*$/, '').trim().split(' · ');

      run.push({
        key: m[3], label: name.trim(), description: [hint.join(' · '), (/\s{2,}(\S.*)$/.exec(said)?.[1] || '')].filter(Boolean).join(' · ').trim(), selected: !!m[2], line: i, col: lines[i].indexOf(m[4]),
      });
      rows = run;
      continue;
    }
    const last = run[run.length - 1];
    const more = lines[i].replace(BESIDE, '').trim();

    if (last && more && !RULE.test(lines[i]) && !HINT.test(lines[i]) && lines[i].length - lines[i].trimStart().length >= last.col && i - last.line <= 3) {
      if (i === last.line + 1 && !last.description && lines[last.line].length >= width - 8 && width >= 60) {
        last.label = `${ last.label } ${ more }`;
      } else {
        last.description = `${ last.description } ${ more }`.trim();
      }
    }
  }
  if (rows.length >= 2) {
    return {
      rows: rows.map(({ col, ...r }) => r), numbered: true, start: rows[0].line, end: rows[rows.length - 1].line,
    };
  }

  // Unnumbered: the last cursor row that is not the composer, and the rows at its column.
  const composer = composerAt(lines);

  for (let i = lines.length - 1; i >= 0; i--) {
    const m = CURSOR.exec(lines[i]);

    if (!m || i === composer || !m[1].length) {
      continue;
    }
    const col = lines[i].indexOf(m[3]);
    const sibling = (l) => l.trim() && !RULE.test(l) && !HINT.test(l) && !CURSOR.test(l) && l.length - l.trimStart().length === col;
    let start = i;
    let end = i;

    while (start > 0 && sibling(lines[start - 1])) {
      start--;
    }
    while (end < lines.length - 1 && sibling(lines[end + 1])) {
      end++;
    }
    if (end === start) {
      return null;
    }
    const out = [];

    for (let j = start; j <= end; j++) {
      out.push({
        key: String(out.length + 1), label: (j === i ? m[3] : lines[j].trim()).replace(/\s{2,}.*$/, ''), description: '', selected: j === i, line: j,
      });
    }

    return {
      rows: out, numbered: false, start, end,
    };
  }

  return null;
}

/* ── Countdowns ──────────────────────────────────────────────────────────────────────────────── */

/**
 * A countdown the CLI is drawing, and what happens when it runs out.
 *
 * Two of claude's dialogs decide for the person when nobody answers: a bypass-mode safety check
 * is blocked ("Claude Code will automatically block this request in 0:18, to avoid holding up an
 * unattended session") and a question submits what it has ("auto-continue in 14s · any key to
 * stay"). A detached pane is never focused, so both run in every chat. Frozen text in a card was
 * a clock that did not move; this is the number and when it was read, for the card to count down.
 *
 * @param {string} text
 * @param {number} [now]
 * @returns {{ seconds: number, readAt: number, does: 'block'|'continue', text: string } | null}
 */
export function countdownFrom(text, now = Date.now()) {
  const flat = String(text || '').replace(/\s+/g, ' ');
  const block = /automatically block this request in (?:(\d+):(\d{2})|about (\d+) (second|minute)s?)/i.exec(flat);

  if (block) {
    const seconds = block[1] !== undefined ? Number(block[1]) * 60 + Number(block[2]) : Number(block[3]) * (/minute/i.test(block[4]) ? 60 : 1);

    return {
      seconds, readAt: now, does: 'block', text: 'Claude Code blocks this automatically when nobody answers',
    };
  }
  const afk = /auto-continue in (\d+)s/i.exec(flat);

  if (afk) {
    return {
      seconds: Number(afk[1]), readAt: now, does: 'continue', text: 'The question submits what is answered so far when nobody answers',
    };
  }

  return null;
}

/* ── What the screen says besides dialogs ────────────────────────────────────────────────────── */

/**
 * The CLI's own update line, beside or under its composer: "✔ Update installed · /restart to apply", or "· Restart to
 * update" where its /restart is off, npm's "via npm · restart to apply", or a flag's own words after the dot.
 */
const UPDATE_INSTALLED = /\bUpdate installed\b[^\n]*·/;
/** Its failures: "Auto-update failed · Run claude doctor", "Auto-update failed: no write permission…", "Couldn't update or restore". */
const UPDATE_FAILED = /\bAuto-update failed\b|\bCouldn't update or restore\b/;

/**
 * Things the conversation is doing that only its screen says, under a composer that is still
 * listening: an API retry, a compaction, an automatic resume after a usage limit, an update.
 *
 * `update` is `installed` (a newer CLI is on disk and this one has to restart to run it), `failed`, or ''.
 *
 * @param {string} paneText
 * @returns {{ retry: { error: string, inSeconds: number, attempt: number, of: number } | null, compacting: boolean, resume: { at: string, cancel: boolean } | null, update: ''|'installed'|'failed', context: string }}
 */
export function paneNotices(paneText) {
  const lines = screenLines(paneText).slice(-40);
  const flat = lines.join('\n');
  /*
   * Only the lines just above the composer, where the CLI draws its spinner and its status: the
   * same words anywhere else on the screen - a reply that quotes "Compacting conversation…", a
   * transcript that mentions a retry - are text, and read as the state they made an idle
   * conversation "Compacting" (2026-11-26).
   */
  const composer = composerAt(lines);
  const status = (composer >= 0 ? lines.slice(Math.max(0, composer - 9), composer) : lines.slice(-8)).join('\n');
  const retry = /^\s*(?:⎿\s*)?API Error(?: \(([^)]*)\))?[^\n]*?will retry in (\d+)s(?:\s*·\s*attempt (\d+)\/(\d+))?[^\n]*(?:attempt|esc to interrupt)/im.exec(status);
  const resume = /(?:Usage limit reached[^\n]*?·\s*)?continuing automatically (?:at )?([^·\n]+?)\s*·\s*esc to cancel/i.exec(status);
  /*
   * The update line is drawn on the hint row just over the composer's rule, or in the footer under it, so it is read
   * from there down and nowhere above: a reply that quotes "Update installed · /restart to apply" is text, and read
   * anywhere in the last forty lines it would put a Restart button under a conversation with nothing to restart for.
   */
  const bottom = (composer >= 0 ? lines.slice(Math.max(0, composer - 4)) : lines.slice(-8)).join('\n');
  const update = UPDATE_INSTALLED.test(bottom) ? 'installed' : (UPDATE_FAILED.test(bottom) ? 'failed' : '');

  return {
    retry:      retry ? {
      error: retry[1] || 'API error', inSeconds: Number(retry[2]), attempt: Number(retry[3] || 0), of: Number(retry[4] || 0),
    } : null,
    compacting: /^\s*[✻✽✶✳✢·∗*]\s*Compacting conversation…/m.test(status),
    resume:     resume ? { at: resume[1].trim(), cancel: true } : null,
    update,
    context:    /Context low \((\d+)% remaining\)/.exec(flat)?.[0] || '',
  };
}

/* ── claude's dialogs, recognised ────────────────────────────────────────────────────────────── */

const FURNITURE = /^[\s─━═╌▔▁┃│┌┐└┘╭╮╰╯]*$/;
const text = (lines) => lines.filter((l) => l.trim() && !FURNITURE.test(l) && !HINT.test(l)).map((l) => l.trim()).join('\n').trim();

/** The panel's lines: from the last rule above the options (or the hint) to the end. */
function panel(lines, from) {
  let top = Math.max(0, from);

  while (top > 0 && !RULE.test(lines[top - 1]) && from - top < 40) {
    top--;
  }

  return lines.slice(top);
}

/** The title row of a permission dialog, as the tool it is about. */
const TITLE_TOOL = [
  [/^Bash command$/i, 'Bash'], [/^(Edit|Create|Overwrite) file$/i, 'Edit'], [/^Fetch$/i, 'WebFetch'], [/^Web ?search$/i, 'WebSearch'],
  [/^Read file$/i, 'Read'], [/^(Edit|Create) notebook$/i, 'NotebookEdit'], [/^Use skill/i, 'Skill'], [/^Allow network request|^Network request/i, 'Network'],
];

/** How claude's check for dangerous removals starts what it says, under the command and behind its border. */
const SAFETY_SAYS = /^(?:│\s*)?(?:Dangerous \w+ operation |This shell -c script runs rm|This command passes a shell -c script|This command could not be checked|Claude Code can't be sure)/;

/**
 * claude's own screen, read as the dialog it is, or null when it is showing the conversation.
 *
 * Recognised by their own words, which claude prints and the chat's fixtures pin
 * (tests/fixtures/claude/screens): a permission prompt ("Do you want to …?"), the plan approval,
 * the folder trust dialog, the login method select, the rate-limit menu, a new MCP server, an MCP
 * server's request for input, /rewind, the session survey and notices. Anything else that has
 * taken the keyboard - a full-screen picker opened by a slash command - is a `picker`: the chat
 * cannot draw it but says so, which is what "Ready" over a stuck pane never did.
 *
 * `blocking` is whether the composer is gone: a survey sits above a composer that still listens.
 *
 * @param {string} paneText
 * @param {number} [now]
 * @returns {null | (object & { blocking: boolean })}
 */
export function screenDialog(paneText, now = Date.now()) {
  const all = screenLines(paneText);
  const lines = all.slice(-60);
  const composer = composerAt(lines);

  if (composer >= 0) {
    return surveyFrom(lines.slice(Math.max(0, composer - 14), composer));
  }
  const hinted = lines.slice(-4).some((l) => HINT.test(l));
  const list = optionRows(lines.slice(-40));
  const offset = Math.max(0, lines.length - 40);

  const flat = lines.join('\n');
  // One line per sentence, for the sentences a narrow pane wraps ("Would you like to / proceed?").
  const said = flat.replace(/\s+/g, ' ');

  if (!list && !hinted) {
    // claude's first-run text style picker draws neither numbers nor a hint at its foot.
    return /Choose the text style/i.test(said) ? {
      kind: 'picker', type: 'onboarding', cli: 'claude', header: 'First run', prompt: 'Claude is asking for a text style; Enter keeps the default.', options: [], url: '', press: 'arrows', fromPane: true, blocking: true, refuse: 'Claude is showing its first-run setup, so your message was not typed. Finish it in the terminal.',
    } : null;
  }
  const body = panel(lines, list ? list.start + offset : lines.length - 1);
  const bodyText = text(body);
  const options = list ? list.rows.map((r) => ({
    key: r.key, label: r.label, description: r.description, selected: r.selected,
  })) : [];
  const press = list?.numbered ? 'keys' : 'arrows';
  const base = {
    kind: options.length ? 'options' : 'picker', cli: 'claude', header: '', prompt: '', options, url: '', press, fromPane: true, blocking: true,
  };
  const above = list ? text(lines.slice(Math.max(0, list.start + offset - 14), list.start + offset)) : bodyText;
  const question = (re) => above.split('\n').reverse().find((l) => re.test(l)) || '';

  // The question tool's own dialog is answered by its own rules; paneAsk knows it.
  const ask = paneAsk(paneText);

  if (ask) {
    return null;
  }

  if (/Would you like to proceed\?/i.test(said) && /Ready to code\?|Here is Claude's plan|written up a plan/i.test(said)) {
    /*
     * The plan itself, off the screen: in 2.1.332 the ExitPlanMode call is not in the transcript
     * while the plan waits, so the card had nothing to show but the choices. It is what sits
     * between "Ready to code?" and "Claude has written up a plan"; a long one is scrolled inside
     * the dialog ("↑ N more lines"), and the card says so.
     */
    const from = lines.findIndex((l) => /Ready to code\?|Here is Claude's plan/.test(l));
    const to = lines.findIndex((l, i) => i > from && /written up a plan|Would you like to proceed/.test(l));
    // A long plan scrolls inside the dialog: 2.1.332 draws its first lines with a "↓" at the right
    // edge (earlier, "↑ N more lines" over its last), which is the scroll bar, not the plan.
    const region = from >= 0 && to > from ? lines.slice(from + 1, to) : [];
    const scrolled = region.some((l) => /[↑↓]\s*$|^\s*↑ \d+ more lines?/.test(l));
    const plan = unmargin(region.map((l) => l.replace(/\s*[↑↓]\s*$/, ''))).filter((l) => !RULE.test(l) && !/^\s*Here is Claude's plan:?\s*$/.test(l) && !/^\s*↑ \d+ more lines?\s*$/.test(l));

    while (plan.length && !plan[plan.length - 1].trim()) {
      plan.pop();
    }
    while (plan.length && !plan[0].trim()) {
      plan.shift();
    }

    return {
      ...base,
      type:    'plan',
      header:  'Plan ready',
      prompt:  plan.join('\n'),
      detail:  { scrolled },
      options: options.map((o) => ({ ...o, input: PLAN_FEEDBACK.test(o.label) })),
      press:   'keys',
      reply:   'feedback',
    };
  }

  const ask2 = /^Do you want to .*\?$|^Would you like to .*\?$|needs your confirmation/i;

  if (options.length && above.split('\n').some((l) => ask2.test(l))) {
    /*
     * The dialog's title is its first line ("Bash command", "Edit file", "Fetch"), and a dashed
     * rule can sit anywhere inside it (around a diff, under a command), so the title is looked for
     * upward from the question rather than under the last rule. A safety check on a long command
     * has scrolled its title away ("↑ 63 more lines"): what is left above the warning is the end of
     * the command, and the check is only ever about a shell command.
     */
    const head = lines.slice(Math.max(0, (list ? list.start + offset : lines.length) - 40), list ? list.start + offset : lines.length)
      .map((l) => l.trim()).filter((l) => l && !FURNITURE.test(l) && !/^[╌─]{8,}/.test(l) && !/^↑ \d+ more lines?$/.test(l));
    const at = head.findIndex((l) => ask2.test(l));
    let titleAt = -1;

    for (let i = at - 1; i >= 0 && titleAt < 0; i--) {
      if (TITLE_TOOL.some(([re]) => re.test(head[i]))) {
        titleAt = i;
      }
    }
    // Its own sentence comes after the command, so the last line that starts as one does: a command can have the words too.
    const said = head.findLastIndex((l, i) => i < at && SAFETY_SAYS.test(l));
    const warnAt = said >= 0 ? said : head.findIndex((l, i) => i < at && /can't be sure|can't rule out|dangerous removal|^⚠/.test(l));
    const safety = warnAt >= 0;
    const title = titleAt >= 0 ? head[titleAt] : (safety ? 'Bash command' : '');
    const tool = TITLE_TOOL.find(([re]) => re.test(title))?.[1] || '';
    // Less claude's own tip ("Tip: auto mode handles these prompts for you — choose … / below"), which
    // is about the CLI and not about the call.
    const body0 = head.slice(titleAt + 1, warnAt >= 0 ? warnAt : at);
    const tip = body0.findIndex((l) => /^Tip:/.test(l));
    const content = body0.filter((l, i) => !NUMBERED.test(l) && !/^●/.test(l) && i !== tip && !(tip >= 0 && i === tip + 1 && l.split(' ').length <= 3));
    const warning = safety ? head.slice(warnAt, at).join(' ').replace(/\s*⚠?\s*Claude Code will automatically block[\s\S]*$/, '').trim() : '';
    const deny = options.find((o) => /^No, and tell Claude/i.test(o.label));

    return {
      ...base,
      type:      'permission',
      header:    safety ? 'Safety check' : title || 'Permission',
      prompt:    head[at] || '',
      // `scrolled`: the start of what is shown here is above the terminal's view; the record (the
      // hook, the transcript) replaces it when there is one.
      detail:    { tool, title, command: content.join('\n'), scrolled: /↑ \d+ more lines?/.test(flat) },
      warning,
      countdown: countdownFrom(flat, now),
      options:   [
        ...options.map((o) => (o === deny ? { ...o, input: true, action: 'deny' } : o)),
        ...(deny ? [] : [{
          key: 'deny', label: 'No, and tell Claude what to do instead', selected: false, input: true, action: 'deny',
        }]),
      ],
      refuse: 'Claude is asking for permission in the terminal, so your message was not typed (Enter would have answered the prompt). Answer it above, or choose "No, and tell Claude what to do instead" to turn it down with your message.',
    };
  }

  if (/Quick safety check|Is this a project you created or one you trust|Do you trust the files in this folder/i.test(flat)) {
    return {
      ...base, type: 'trust', header: 'Trust this folder?', prompt: text(body.filter((l) => !/Security guide/.test(l)).slice(0, -options.length || undefined)).split('\n').filter((l) => !options.some((o) => l.includes(o.label))).join('\n'), refuse: 'Claude is asking whether to trust this folder, so your message was not typed (Enter would have answered "No, exit"). Answer it above.',
    };
  }

  if (/Select login method:/i.test(flat)) {
    return {
      ...base, type: 'login-method', header: 'Sign in', prompt: 'Select login method:', refuse: 'Claude is asking how to sign in, so your message was not typed. Choose a login method above.',
    };
  }

  if (/What do you want to do\?/i.test(flat) && /limit/i.test(flat)) {
    return {
      ...base, type: 'rate-limit', header: 'Usage limit', prompt: above.split('\n').filter((l) => !/What do you want to do\?/i.test(l)).join('\n'), refuse: 'Claude hit a usage limit and is asking what to do, so your message was not typed. Choose above.',
    };
  }

  if (/New MCP server found in/i.test(flat)) {
    return {
      ...base, type: 'mcp-server', header: 'New MCP server', prompt: question(/New MCP server found/i), refuse: 'Claude is asking about a new MCP server, so your message was not typed. Answer it above.',
    };
  }

  if (/MCP server .{1,80} requests your input/i.test(flat)) {
    return {
      ...base, kind: 'picker', type: 'elicitation', header: 'An MCP server asks for input', prompt: bodyText, options: [], refuse: 'An MCP server is asking for input in the terminal, so your message was not typed. Answer it there, or press Escape to cancel it.',
    };
  }

  if (/^\s*Rewind\s*$/m.test(flat) || /Restore the (?:code and\/or )?conversation to the point|Confirm you want to restore/i.test(said) || options.some((o) => /^Restore (?:code|conversation)/.test(o.label))) {
    return options.length && list?.numbered
      ? {
        ...base, type: 'rewind', header: 'Rewind', prompt: question(/Confirm you want to restore/i) || 'Restore to an earlier point?', refuse: 'Claude is asking how to rewind, so your message was not typed. Choose above.',
      }
      : {
        ...base, kind: 'picker', type: 'rewind', header: 'Rewind', prompt: 'Choose the point to go back to in the terminal.', options: [], refuse: '/rewind is open in the terminal, so your message was not typed. Pick a point there, or press Escape.',
      };
  }

  if (/Choose the text style/i.test(flat)) {
    return {
      ...base, kind: 'picker', type: 'onboarding', header: 'First run', prompt: 'Claude is asking for a text style; Enter keeps the default.', options: [], refuse: 'Claude is showing its first-run setup, so your message was not typed. Finish it in the terminal.',
    };
  }

  // A numbered dialog with nothing more specific to say: drawn as it is, answered by its keys.
  if (options.length && list?.numbered && hinted && !/Enter to save|to adjust|switch tabs|to search|to switch/i.test(flat)) {
    return {
      ...base, type: 'generic', prompt: above, refuse: 'Claude is asking something in the terminal, so your message was not typed. Answer it above.',
    };
  }

  return {
    ...base, kind: 'picker', type: 'picker', header: '', prompt: body.slice(-10).map((l) => l.trim()).filter((l) => l && !FURNITURE.test(l)).join('\n'), options: [], refuse: 'Claude is showing a picker in the terminal that the chat cannot draw, so your message was not typed. Close it with Escape, or use it in the terminal.',
  };
}

/**
 * The colon-pair rows above a composer: `1: Bad    2: Fine   3: Good   0: Dismiss`.
 *
 * The session survey, the memory survey, a transcript-sharing ask and feature notices all ask
 * this way, one line under a `●` heading, above a composer that still listens. Strict, because a
 * numbered colon is also how prose writes a time: two pairs at least, and nothing else on the line.
 */
function surveyFrom(lines) {
  const ROW = /\b(\d{1,2}):\s+([^\s](?:[^\s]|\s(?!\s))*)/g;

  for (let i = lines.length - 1; i >= 0; i--) {
    const pairs = [...lines[i].matchAll(ROW)];

    if (pairs.length < 2 || lines[i].replace(ROW, '').trim()) {
      continue;
    }
    // Not the spinner's line ("✻ Waiting for 2 background agents to finish"): it is claude at work, not the
    // question, and its glyph turns every frame (seen live, 2026-11-27).
    const prompt = text(lines.slice(Math.max(0, i - 3), i).filter((l) => !SPINNER_LINE.test(l))).replace(/^●\s*/gm, '');
    const options = pairs.map((p) => ({ key: p[1], label: p[2].trim(), selected: false }));
    const dismiss = options.find((o) => /^Dismiss$/i.test(o.label));
    const survey = /How is Claude doing|How was Claude|look at your session transcript/i.test(prompt);

    return {
      kind: 'options', type: survey ? 'survey' : 'notice', cli: 'claude', header: survey ? 'Survey' : 'Notice', prompt: prompt || 'Claude is asking something.', options, url: '', press: 'pick', fromPane: true, blocking: false, dismissKey: dismiss ? dismiss.key : '', reply: dismiss ? 'dismiss' : undefined,
    };
  }

  return null;
}

/** A line of claude's spinner: one of its turning glyphs, then words. A survey's own heading is `●`, never one of these. */
const SPINNER_LINE = /^\s*[*·✢✳✶✻✽]\s+\S/;

/**
 * Whether a survey or notice card (surveyFrom's colon-pair row) is still what the screen shows: the same row, by
 * its keys and labels, above the composer. Its prompt is not compared, since the lines above the row move under it.
 * paneAsk cannot answer this, as it reads numbered `1.` rows only: asking it refused every survey press (2026-11-27).
 *
 * @param {object} card
 * @param {string} paneText
 */
export function surveyOnScreen(card, paneText) {
  const now = screenDialog(paneText);

  if (!now || now.press !== 'pick' || !['survey', 'notice'].includes(now.type)) {
    return false;
  }
  const keyed = (options) => (options || []).map((o) => `${ o.key }:${ o.label }`).join('|');

  return keyed(now.options) === keyed(card?.options);
}

/**
 * The plan's feedback row, which wants words: "No, keep planning" until 2.1.332, "Tell Claude what
 * to change" since (seen live, 2026-11-26).
 */
export const PLAN_FEEDBACK = /keep planning|Tell Claude what to change/i;

/* ── The question tool's dialog (AskUserQuestion) ────────────────────────────────────────────── */

/**
 * ── Where the CLI's question dialog is, read off the pane ─────────────────────────────────
 *
 * The transcript says what was asked - every question of an AskUserQuestion call - and nothing
 * about how far through them the person is: the answers are written down once, when the last
 * one is submitted. The CLI's dialog steps through them one at a time and then shows a review
 * screen, so a chat that drew the first question for the whole of that time was drawing a
 * question the terminal had already moved past, and the next click landed on the wrong one.
 * Measured: every multi-question answer in the pod's transcripts has the second question
 * answered with its first option, including one where the first was answered with its third.
 *
 * How the dialog takes keys, from the CLI's own source (2.1.319, the AskUserQuestion view):
 *
 *   - a plain single choice selects on its digit and moves on at once - Enter is not needed,
 *     and an Enter sent after it lands on whatever comes next;
 *   - a single choice with previews only moves the highlight on a digit; Enter selects;
 *   - a multi-select toggles on a digit, toggles on Enter too, and moves on with the Tabs
 *     binding (Right arrow), which nothing in the list takes for itself;
 *   - after the last of several questions comes "Review your answers", where Enter submits;
 *   - "Chat about this" is the row after Other: digit options+2, or for a preview question
 *     Down from the last option and Enter. It closes the dialog and hands claude "the user wants
 *     to clarify these questions", which is what a typed reply to a question should do.
 */

/** The digit that reaches "Chat about this" in a plain or multi-select question. */
export function chatAboutKey(question) {
  const count = Array.isArray(question?.options) ? question.options.length : 0;

  return String(count + 2);
}

/** The digit that reaches the "Type something." (Other) row. */
export function otherKey(question) {
  const count = Array.isArray(question?.options) ? question.options.length : 0;

  return String(count + 1);
}

/** Whether a question is drawn as the preview view, which takes a digit as a move, not a choice. */
export function isPreviewQuestion(question) {
  return !question?.multiSelect && Array.isArray(question?.options) && question.options.some((o) => o && o.preview !== undefined);
}

const squash = (s) => String(s || '').replace(/[│┃╭╮╰╯─]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The review screen's own words. 2.1.328 dropped "Ready to submit your answers?" (it is in none of
 * the 2.1.328, .331 or .332 binaries), which was the line this used to wait for; "Review your
 * answers" over a "Submit answers" row is what every version since 2.1.319 draws.
 */
const REVIEW = /review your answers/i;

/*
 * 2.1.339 redrew the question dialog, and none of the words above are in it:
 *
 *   - one question is titled "Ask · <header>"; several get a strip of their headers, "Ask  Color ✔
 *     Shape   Submit", the one on screen in reverse video, which pane text does not keep;
 *   - the question sits under a "│" bar, wrapped to the pane's width;
 *   - the free-text row is "Type something else", and a multi-select ends in an unnumbered "Next"
 *     or "Submit" row that the Right arrow moves to (Enter there goes on);
 *   - there is no "Chat about this": Escape declines the question and stops the turn;
 *   - the review is "<header>:  <answer>" lines ("Not answered" for one skipped) over
 *     "1. Submit answers" and "2. Cancel".
 *
 * Captured in tests/fixtures/claude/screens/*-2.1.340.txt (2026-12-09).
 */
const ASK_TITLE = /^\s*Ask · (\S.*)$/;
const ASK_TABS = /^\s*Ask\s{2,}(\S.*?)\s{2,}Submit\s*$/;
const SUBMIT_ANSWERS = /^\s*(?:❯|›|>)?\s*1\.\s+Submit answers\s*$/;
const LAST_ROW = /^\s*(?:❯|›|>)?\s*(Next|Submit)\s*$/;

/** Whether the screen draws the question dialog as 2.1.332 and earlier did, with its "Chat about this" row. */
export function chatRowOnScreen(paneText) {
  return /^\s*(?:❯|›|>)?\s*\d{1,2}\.\s+Chat about this\s*$/m.test(String(paneText || '').replace(/[│┃]/g, ' '));
}

/** Whether the highlight is on a multi-select's unnumbered Submit (or Next) row: Enter there goes on. */
export function onLastRow(paneText) {
  return String(paneText || '').replace(/\r/g, '').split('\n').slice(-14)
    .some((l) => /^\s*(?:❯|›)\s+(?:Next|Submit)\s*$/.test(l.replace(/[│┃]/g, ' ')));
}

/**
 * Which question of a pending AskUserQuestion the pane is showing, or its review screen.
 *
 * @param {{ questions?: object[] }|null} question  state.question
 * @param {string} paneText                        the pane's last lines
 * @returns {{ index: number, review: boolean, seen: boolean }} `seen` is false when the pane
 *   shows none of them - not drawn yet, or scrolled - and the index is then a guess of 0.
 */
export function questionStep(question, paneText) {
  const questions = Array.isArray(question?.questions) ? question.questions : [];
  const lines = String(paneText || '').replace(/\r/g, '').split('\n');
  const bottom = squash(lines.slice(-30).join('\n'));

  // A single plain question is submitted by its answer; several, or a multi-select, end on a
  // review screen.
  const reviewed = questions.length > 1 || questions.some((q) => q?.multiSelect);

  if (reviewed && (REVIEW.test(bottom) || lines.slice(-30).some((l) => SUBMIT_ANSWERS.test(l.replace(/[│┃]/g, ' '))))) {
    return { index: questions.length, review: true, seen: true };
  }
  /*
   * Matched in the dialog, not the whole screen: the prompt that asked for the questions is often
   * still on screen above it and names every one of them, and a tie went to the first question -
   * so the card stayed on the first after the terminal had moved to the second (measured live,
   * 2026-11-26). The dialog starts at its tab strip, or at the rule above its first row.
   */
  const firstRow = lines.findIndex((l) => /^\s*(?:❯|›|>)\s*1\.\s/.test(l));
  let top = -1;

  for (let i = (firstRow >= 0 ? firstRow : lines.length) - 1; i >= 0 && top < 0; i--) {
    if (/✔\s*Submit|←.*→/.test(lines[i]) || ASK_TABS.test(lines[i]) || ASK_TITLE.test(lines[i]) || RULE.test(lines[i])) {
      top = i;
    }
  }
  const pane = squash(lines.slice(Math.max(0, top)).join('\n'));
  let best = -1;
  let bestScore = 0;

  questions.forEach((q, i) => {
    const said = squash(q?.question);
    let score = 0;

    if (said && pane.includes(said.slice(0, 48))) {
      score += 3;
    }
    if (said.length > 48 && pane.includes(said.slice(-48))) {
      score += 3;
    }
    for (const option of Array.isArray(q?.options) ? q.options : []) {
      const label = squash(option?.label);

      if (label && pane.includes(label)) {
        score += 1;
      }
    }
    if (score > bestScore) {
      best = i;
      bestScore = score;
    }
  });

  return bestScore >= 2 ? { index: best, review: false, seen: true } : { index: 0, review: false, seen: false };
}

/**
 * The question dialog read off the pane, for the seconds the transcript has not caught up.
 *
 * The CLI draws an AskUserQuestion dialog before it has written the call into the transcript -
 * measured live, the dialog was up and answerable for several seconds with no tool_use on record.
 * In that window the chat drew whatever numbered list the pane showed and pressed a digit and
 * Enter, which is the one way this dialog must not be answered (see questionStep): picking
 * "Green" for the first of two questions answered the second with "Small" and landed on the
 * review screen. So the pane's own shape is read, and it is a recognisable one:
 *
 *   - the list ends in "Type something." (the free-text row, with or without the period, and in a
 *     multi-select with a box) and "Chat about this"; since 2.1.339 in "Type something else" alone
 *     (see ASK_TITLE);
 *   - a multi-select's rows carry a box, ☐ or ☒ ([ ] and [×] on a plain terminal);
 *   - after the last of several questions comes "Review your answers" over "Submit answers".
 *
 * @param {string} paneText
 * @returns {null | { review: boolean, unanswered: boolean, answers: { question: string, answer: string }[], prompt: string, header: string, options: { key: string, label: string, description?: string, selected: boolean }[], multi: boolean, chatKey: string, otherKey: string, next: string, of: number, at: number, countdown: object|null }}
 *   `at` is 0 when the screen does not say which of several questions it is on (2.1.339's strip).
 */
export function paneAsk(paneText, now = Date.now()) {
  const lines = String(paneText || '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[│┃]/g, ' ').replace(/\s+$/, '')).slice(-40);
  const ROW = /^\s*(?:❯|›|>)?\s*(\d{1,2})\.\s+(\S.*)$/;
  // 2.1.332 ticks a multi-select's row as `[✔]` (seen live, 2026-11-26); earlier ones drew ☒ or [×].
  const BOX = /^(☐|☒|\[ \]|\[[x×X✔✓]\])\s*/;
  // The last run of consecutively numbered rows. What sits between them - the dialog's rule, a
  // description - does not break a run; a number that does not follow on starts a new one, which
  // is how a list in claude's own message above the dialog is left behind.
  let rows = [];
  let first = -1;

  for (let i = 0; i < lines.length; i++) {
    const m = ROW.exec(lines[i]);

    if (!m) {
      continue;
    }
    if (!rows.length || Number(m[1]) !== Number(rows[rows.length - 1].key) + 1) {
      rows = [];
      first = i;
    }
    rows.push({
      key: m[1], text: m[2].replace(/\s{2,}.*$/, '').trim(), at: i, indent: lines[i].length - lines[i].replace(/^\s*(?:❯|›|>)?\s*\d{1,2}\.\s+/, '').length,
    });
  }
  if (rows.length < 2) {
    return null;
  }
  const bottom = lines.slice(-30).join('\n');
  const submitting = rows.some((r) => /^Submit answers$/i.test(r.text));

  if (submitting && (REVIEW.test(bottom) || rows.some((r) => /^Cancel$/i.test(r.text)))) {
    const answers = [];
    // Only the review's own rows: a `●` above it is claude's transcript ("Entered plan mode"), not
    // a question that was answered. 2.1.339 has no "Review your answers" and starts at its strip.
    let from = lines.findIndex((l) => REVIEW.test(l));

    if (from < 0) {
      for (let i = rows[0].at - 1; i >= 0 && from < 0; i--) {
        from = ASK_TABS.test(lines[i]) || ASK_TITLE.test(lines[i]) ? i : from;
      }
    }
    const to = lines.findIndex((l, i) => i > from && /^\s*(?:❯|›|>)?\s*\d+\.\s+Submit answers/i.test(l));
    let unanswered = /Some questions are unanswered/i.test(bottom);

    for (let i = Math.max(0, from); i < (to > from ? to : lines.length); i++) {
      const q = /^\s*●\s+(\S.*)$/.exec(lines[i]);
      const a = q ? /^\s*→\s+(\S.*)$/.exec(lines[i + 1] || '') : null;
      const pair = !q && from >= 0 && i > from ? /^\s*(\S[^:]{0,60}):\s{2,}(\S.*)$/.exec(lines[i]) : null;

      if (q) {
        answers.push({ question: q[1].trim(), answer: a ? a[1].trim() : '' });
      } else if (pair) {
        const skipped = /^Not answered$/i.test(pair[2].trim());

        unanswered = unanswered || skipped;
        answers.push({ question: pair[1].trim(), answer: skipped ? '' : pair[2].trim() });
      }
    }

    return {
      review: true, unanswered, answers, prompt: '', header: '', options: [], multi: false, chatKey: '', otherKey: '', next: '', of: 0, at: 0, countdown: null,
    };
  }
  const chat = rows.find((r) => /^Chat about this$/i.test(r.text));
  const other = rows.find((r) => /^Type something(?: else)?\.?$/i.test(r.text.replace(BOX, '')));

  if (!chat && !other) {
    return null;
  }
  const answers = rows.filter((r) => r !== chat && r !== other);
  const multi = answers.some((r) => BOX.test(r.text));
  // The question: what sits between the title or the tab strip (when there is one) and the list.
  const near = lines.slice(Math.max(0, first - 30), first);
  let titled = -1;

  for (let i = near.length - 1; i >= 0 && titled < 0; i--) {
    titled = ASK_TITLE.test(near[i]) || ASK_TABS.test(near[i]) ? i : titled;
  }
  let prompt;
  let header = '';
  let of;
  let done;

  if (titled >= 0) {
    // 2.1.339: the question is wrapped to the pane, so its lines are one sentence again.
    const title = ASK_TITLE.exec(near[titled]);
    const tabs = title ? [] : ASK_TABS.exec(near[titled])[1].split(/\s{2,}/);

    header = title ? title[1].trim() : '';
    prompt = near.slice(titled + 1).filter((l) => l.trim() && !FURNITURE.test(l)).map((l) => l.trim()).join(' ');
    of = tabs.length;
    done = tabs.filter((t) => /\s✔$/.test(t)).length;
  } else {
    const above = lines.slice(Math.max(0, first - 12), first);
    const tabsAt = above.findIndex((l) => /✔\s*Submit|←.*→/.test(l));
    const tabs = tabsAt >= 0 ? above[tabsAt] : '';

    prompt = above.slice(tabsAt >= 0 ? tabsAt + 1 : Math.max(0, above.length - 3))
      .filter((l) => l.trim() && !FURNITURE.test(l) && !/^\s*[☐☒]\s+\S+\s*$/.test(l))
      .map((l) => l.trim())
      .join('\n');
    of = (tabs.match(/[☐☒]|\[[ x×X✔✓]\]/g) || []).length;
    done = (tabs.match(/☒|\[[x×X✔✓]\]/g) || []).length;
  }
  // Each answer's description: the lines under its row, indented at least as far as its words,
  // until the next row. A narrow pane wraps one into several.
  const described = (row) => {
    const next = rows.find((r) => r.at > row.at);
    const out = [];

    for (let i = row.at + 1; i < (next ? next.at : lines.length); i++) {
      const l = lines[i];
      const indent = l.length - l.trimStart().length;

      if (!l.trim() || FURNITURE.test(l) || RULE.test(l) || LAST_ROW.test(l) || HINT.test(l) || indent < row.indent) {
        break;
      }
      out.push(l.trim());
    }

    return out.join(' ');
  };
  // A multi-select's own last row says what it does: Next, or Submit on the last question.
  const last = other ? lines.slice(other.at + 1, other.at + 3).map((l) => LAST_ROW.exec(l)).find(Boolean) : null;

  return {
    review:     false,
    unanswered: false,
    answers:    [],
    prompt,
    header,
    options:    answers.map((r) => {
      const box = BOX.exec(r.text);
      const description = described(r);

      return {
        key: r.key, label: r.text.replace(BOX, ''), ...(description ? { description } : {}), selected: !!box && box[1] !== '☐' && box[1] !== '[ ]',
      };
    }),
    multi,
    chatKey:    chat ? chat.key : '',
    otherKey:   other ? other.key : '',
    next:       last ? last[1] : '',
    of,
    at:         of && titled < 0 ? Math.min(of, done + 1) : 0,
    countdown:  countdownFrom(bottom, now),
  };
}

/* ── What a permission is about, from claude's own record ────────────────────────────────────── */

const QUESTION_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const MAX_DETAIL = 6000;
const clip = (s, n = MAX_DETAIL) => (String(s || '').length > n ? `${ String(s).slice(0, n - 1) }…` : String(s || ''));

/** Matches `rm` or `rmdir` as a command word, including `xargs rm` at the end of a line or before a shell operator. */
const REMOVES = /(?<![\w-])rm(?:dir)?(?=\s|$|[;&|)])/;

/** Prefix written by removal-asks.mjs when Workbench sends an unreadable removal back to Claude. */
export const SENT_BACK_PREFIX = 'Workbench sent this command back without running it, and nobody was asked:';

/** Whether a tool result is a command Workbench sent back to Claude to rewrite (Q92). */
export function isSentBackResult(text) {
  return String(text || '').trimStart().startsWith(SENT_BACK_PREFIX);
}

/**
 * Turn Claude Code's safety-check warning into the card's heading and plain-English attention sentence (Q91).
 * Unknown safety checks keep their own sentence under "Allow this command?" so we never guess what Claude Code meant.
 */
export function removalNotice(warning) {
  const raw = String(warning || '').replace(/^│\s*/gm, '').trim();

  if (!raw) {
    return null;
  }
  if (/possibly-empty variable path/i.test(raw)) {
    const clause = /possibly-empty variable path:\s*([^\n(]+?)(?:\s+in\s+`|$)/i.exec(raw)?.[1] || '';
    const vars = [...new Set([...clause.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g)].map((m) => `$${ m[1] }`))];
    const subject = vars.length === 1 ? vars[0]
      : vars.length === 2 ? `${ vars[0] } or ${ vars[1] }`
        : vars.length > 2 ? `${ vars.slice(0, -1).join(', ') } or ${ vars.at(-1) }` : '';

    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: subject ? `If ${ subject } is empty, this deletes the wrong files.` : 'Part of the path may be empty, and then this deletes the wrong files.',
      raw,
    };
  }
  if (/statically-unresolvable target|the output of a command substitution/i.test(raw)) {
    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: 'What this deletes is only known when it runs.',
      raw,
    };
  }
  if (/can't follow the directory changes/i.test(raw)) {
    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: "This changes folders first, so it can't be checked where it deletes.",
      raw,
    };
  }
  if (/shell -c script/i.test(raw)) {
    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: "This deletes from inside a script, which can't be checked.",
      raw,
    };
  }
  if (/could not be checked for dangerous rm operations|can't be sure it read this command/i.test(raw)) {
    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: "It can't be checked what this command deletes.",
      raw,
    };
  }
  const crit = /critical path:\s*([^\n(]+?)(?:\s+in\s+`|$)/i.exec(raw)?.[1]?.trim().replace(/^['"]|['"]$/g, '');

  if (crit) {
    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: `This deletes ${ crit }, and much more than this chat needs it.`,
      raw,
    };
  }
  const workdir = /working directory or its ancestor:\s*([^\n(]+?)(?:\s+in\s+`|$)/i.exec(raw)?.[1]?.trim().replace(/^['"]|['"]$/g, '');

  if (workdir) {
    return {
      isDelete: true,
      heading:  'Allow this delete?',
      sentence: `This deletes ${ workdir }, and this chat works in it.`,
      raw,
    };
  }

  return {
    isDelete: false,
    heading:  'Allow this command?',
    sentence: raw,
    raw,
  };
}

/** Join shell lines ending with an unescaped backslash into single logical lines while keeping newlines for display. */
function joinShellContinuations(text) {
  const rawLines = String(text || '').split('\n');
  const out = [];

  for (let i = 0; i < rawLines.length; i++) {
    let line = rawLines[i];

    while (/(?:^|[^\\])(?:\\\\)*\\$/.test(line) && i + 1 < rawLines.length) {
      i += 1;
      line += `\n${ rawLines[i] }`;
    }
    out.push(line);
  }

  return out;
}

/**
 * Extract one delete command from a logical line without ever cutting inside the delete itself (Q91 rule 3):
 * at most 80 characters before `rm`, through the end of that shell command (`;`, `&&`, `||`, `|`, or line end).
 */
function extractDeleteCommand(line, named = '') {
  const trimmed = String(line || '').trim();
  let rmIdx = trimmed.search(REMOVES);

  if (named && trimmed.includes(named)) {
    const namedAt = trimmed.indexOf(named);
    let best = -1;

    for (const m of trimmed.matchAll(new RegExp(REMOVES.source, 'g'))) {
      if (m.index <= namedAt) {
        best = m.index;
      }
    }
    if (best >= 0) {
      rmIdx = best;
    }
  }
  if (rmIdx < 0) {
    return trimmed;
  }
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let cmdEnd = trimmed.length;

  for (let j = rmIdx; j < trimmed.length; j++) {
    const ch = trimmed[j];

    if (escaped) {
      escaped = false;
      continue;
    }
    if (!inSingle && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === '\'') {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && (ch === ';' || ch === '|' || (ch === '&' && trimmed[j + 1] === '&'))) {
      cmdEnd = j;
      break;
    }
  }
  const start = Math.max(0, rmIdx - 80);
  const body = trimmed.slice(start, cmdEnd).trimEnd();
  const hasBefore = start > 0;
  const hasAfter = cmdEnd < trimmed.length;

  return `${ hasBefore ? '…' : '' }${ body }${ hasAfter ? '…' : '' }`;
}

/**
 * Extract the delete line(s) from a command for a safety-check card (Q91 rules 1-6).
 * Returns `{ short, lines, more, none }`.
 */
export function removalExtract(command, warning) {
  const raw = String(command || '');

  if (!warning) {
    return { short: false, lines: '', more: 0, none: false };
  }
  const rawLines = raw.split('\n');

  if (rawLines.length <= 4 && raw.length <= 300) {
    return { short: true, lines: '', more: 0, none: false };
  }
  const logical = joinShellContinuations(raw);
  const removing = logical.filter((line) => REMOVES.test(line));

  if (!removing.length) {
    return { short: false, lines: '', more: 0, none: true };
  }
  const cleanWarn = String(warning || '').replace(/^│\s*/gm, '').trim();
  const candidates = [
    /`([^`]+)`/.exec(cleanWarn)?.[1],
    /operation on '([^']+)'/.exec(cleanWarn)?.[1],
    /(?:possibly-empty variable path|critical path|working directory or its ancestor|statically-unresolvable target):\s*([^\n(]+?)(?:\s+in\s+`|$)/i.exec(cleanWarn)?.[1]?.trim().replace(/^['"]|['"]$/g, ''),
  ].filter(Boolean);

  let matchedLine = '';
  let matchedNamed = '';

  for (const cand of candidates) {
    const found = removing.find((one) => one.includes(cand));

    if (found) {
      matchedLine = found;
      matchedNamed = cand;
      break;
    }
  }
  if (matchedLine) {
    return { short: false, lines: extractDeleteCommand(matchedLine, matchedNamed), more: 0, none: false };
  }
  const shown = removing.slice(0, 3).map((one) => extractDeleteCommand(one));

  return {
    short: false,
    lines: shown.join('\n'),
    more:  Math.max(0, removing.length - 3),
    none:  false,
  };
}

/**
 * The part of a long command that its warning is about, to be read without looking through all of it: the line with what
 * the warning names, else up to three lines that remove something. '' when the command is short, or removes nothing.
 */
export function removalLine(command, warning) {
  return removalExtract(command, warning).lines;
}

/**
 * A tool call as what a person approving it needs to read: the command, the change, the URL. With the dialog's warning,
 * a long command's removal too (removalExtract). Bash commands stay untruncated so the disclosure and Copy carry all of it (Q91 rule 7).
 *
 * @param {string} tool
 * @param {Record<string, any>} input
 * @param {string} [warning]
 * @param {number} [truncatedChars]
 * @returns {{ tool: string, command?: string, removal?: string, removalMore?: number, removalNone?: boolean, removalShort?: boolean, truncatedChars?: number, description?: string, path?: string, diff?: string, url?: string }}
 */
export function permissionDetail(tool, input, warning = '', truncatedChars = 0) {
  const i = input && typeof input === 'object' ? input : {};
  const lines = (s, sign) => String(s || '').split('\n').map((l) => `${ sign } ${ l }`).join('\n');

  switch (tool) {
  case 'Bash': {
    const rawCmd = String(i.command || '');
    const extracted = warning ? removalExtract(rawCmd, warning) : null;

    return {
      tool,
      // Safety-check cards carry the whole untruncated command (Q91 rule 7); regular Bash permissions stay bounded.
      command:     warning ? rawCmd : clip(rawCmd),
      description: clip(i.description, 300),
      ...(extracted?.lines ? { removal: extracted.lines } : {}),
      ...(extracted?.more ? { removalMore: extracted.more } : {}),
      ...(extracted?.none ? { removalNone: true } : {}),
      ...(extracted?.short ? { removalShort: true } : {}),
      ...(truncatedChars > 0 ? { truncatedChars } : {}),
    };
  }
  case 'Edit':
    return { tool, path: String(i.file_path || ''), diff: clip(`${ lines(i.old_string, '-') }\n${ lines(i.new_string, '+') }`) };
  case 'MultiEdit':
    return { tool, path: String(i.file_path || ''), diff: clip((Array.isArray(i.edits) ? i.edits : []).map((e) => `${ lines(e?.old_string, '-') }\n${ lines(e?.new_string, '+') }`).join('\n…\n')) };
  case 'Write':
    return { tool, path: String(i.file_path || ''), diff: clip(lines(i.content, '+')) };
  case 'NotebookEdit':
    return { tool, path: String(i.notebook_path || ''), diff: clip(lines(i.new_source, '+')) };
  case 'WebFetch':
    return { tool, url: String(i.url || ''), description: clip(i.prompt, 300) };
  case 'WebSearch':
    return { tool, command: clip(i.query, 300) };
  case 'Read':
    return { tool, path: String(i.file_path || '') };
  default: {
    const shown = Object.entries(i).filter(([, v]) => typeof v === 'string' || typeof v === 'number').map(([k, v]) => `${ k }: ${ v }`).join('\n');

    return { tool, command: clip(shown || JSON.stringify(i)) };
  }
  }
}

/**
 * The tool call a permission prompt is about.
 *
 * The PermissionRequest hook (chat-hook.mjs) names it exactly, and is what is used when it is
 * newer than the turn's start. Without it - a release before the hook was registered - the
 * transcript's own unanswered tool_use is the answer, which claude writes before it asks: the one
 * whose kind matches the dialog's title, when several calls are waiting at once. A subagent's
 * prompt has only `Agent` pending in the main transcript; that names who is asking, not what.
 *
 * @param {object[]} entries
 * @param {object|null} hook
 * @param {string} [wanted] the tool the dialog's title names, '' when it names none
 * @param {string} [warning] the dialog's, for the line of the command it is about
 * @returns {{ tool: string, command?: string, removal?: string, removalMore?: number, removalNone?: boolean, removalShort?: boolean, truncatedChars?: number, description?: string, path?: string, diff?: string, url?: string, agent?: string, id?: string } | null}
 */
export function pendingPermission(entries, hook, wanted = '', warning = '') {
  const asked = hook?.permission || (hook?.event === 'PermissionRequest' ? hook : null);
  const answered = new Set();

  for (const entry of entries || []) {
    if (entry?.type === 'user' && Array.isArray(entry.message?.content)) {
      entry.message.content.filter((b) => b?.type === 'tool_result').forEach((b) => answered.add(b.tool_use_id));
    }
  }
  const kindOf = (name) => (name === 'Write' || name === 'MultiEdit' || name === 'NotebookEdit' ? 'Edit' : name);

  // The hook's call, unless the record says it is over (its result is in) or the dialog on screen
  // is about another kind of call: a prompt answered a moment ago must not lend its command to
  // the next one.
  if (asked?.tool && !(asked.toolUseId && answered.has(asked.toolUseId)) && (!wanted || wanted === 'Network' || kindOf(asked.tool) === wanted)) {
    return {
      ...permissionDetail(asked.tool, asked.input, warning, Number(asked.truncatedChars || 0)), id: String(asked.toolUseId || ''), agent: String(asked.agent || ''),
    };
  }
  answered.clear();
  const waiting = [];

  for (let i = (entries || []).length - 1; i >= 0 && waiting.length < 8; i--) {
    const entry = entries[i];
    const content = Array.isArray(entry?.message?.content) ? entry.message.content : [];

    if (entry?.type === 'user') {
      content.filter((b) => b?.type === 'tool_result').forEach((b) => answered.add(b.tool_use_id));
      if (typeof entry.message?.content === 'string' || content.some((b) => b?.type === 'text')) {
        break;
      }
      continue;
    }
    if (entry?.type !== 'assistant') {
      continue;
    }
    for (const b of content) {
      if (b?.type === 'tool_use' && !answered.has(b.id) && !QUESTION_TOOLS.has(b.name)) {
        waiting.push(b);
      }
    }
  }
  const match = waiting.find((b) => wanted && kindOf(b.name) === wanted) || (waiting.length === 1 && waiting[0].name !== 'Agent' && (!wanted || wanted === 'Network') ? waiting[0] : null);

  if (match) {
    return { ...permissionDetail(match.name, match.input, warning), id: match.id };
  }
  const agent = waiting.find((b) => b.name === 'Agent' || b.name === 'Task');

  return agent ? { tool: '', agent: String(agent.input?.description || agent.input?.subagent_type || 'a subagent') } : null;
}

/* ── The dialog to draw ──────────────────────────────────────────────────────────────────────── */

/**
 * The plan approval, with the CLI's own choices.
 *
 * They are not fixed. The dialog builds them from the session's modes - clear context or keep
 * it, bypass permissions, auto mode, Ultraplan - so the "1 Yes / 2 No" this used to draw put
 * "No, keep planning" on a key the dialog gives to one of the yeses. The pane has the real list:
 * the last run of consecutive numbers, so a plan that ends in a numbered list is not read as
 * choices (it was, while every fullscreen line's one-column margin made the old reader think every
 * line was indented). "No, keep planning" is a text row: it wants to be told what to change.
 */
export function planDialog(q, paneText) {
  const list = optionRows(screenLines(paneText).slice(-40));
  const options = list && list.numbered ? list.rows.map((o) => ({
    key: o.key, label: o.label, description: o.description, selected: o.selected, input: PLAN_FEEDBACK.test(o.label),
  })) : [];

  return {
    kind:   'options',
    type:   'plan',
    cli:    'claude',
    header: 'Plan ready',
    prompt: String(q.plan || '').slice(0, 4000),
    options,
    url:    '',
    press:  'pick',
    reply:  'feedback',
    id:     q.id,
  };
}

/**
 * What has been chosen here for a question still open, by `<tool use id>:<question index>`: the
 * labels, for the review screen, and the keys ticked in a multi-select, for its boxes.
 *
 * @typedef {Record<string, { labels: string[], keys: string[] }>} DialogPicks
 */
export function pickKey(id, index) {
  return `${ id }:${ index }`;
}

/** The question the CLI's dialog is on, or its review screen. */
export function questionDialog(q, paneText, picks = {}, now = Date.now()) {
  const questions = Array.isArray(q.questions) ? q.questions : [];
  const step = questionStep(q, paneText);
  const of = questions.length;
  const seen = paneAsk(paneText, now);

  if (step.review) {
    return {
      kind:       'review',
      type:       'question',
      cli:        'claude',
      header:     'Review your answers',
      prompt:     '',
      options:    [{ key: 'submit', label: 'Submit answers', selected: true }, { key: 'back', label: 'Back', selected: false }],
      url:        '',
      step:       { at: of, of },
      // What was chosen here, else what the review screen itself says was (a choice made in the
      // terminal, or in another tab, is on the screen and in no tab's picks).
      answers:    questions.map((one, i) => ({
        question: String(one?.question || ''),
        // 2.1.339's review names each question by its header.
        answer:   (picks[pickKey(q.id, i)]?.labels || []).join(', ') || (seen?.answers || []).find((a) => squash(a.question) === squash(one?.question) || (one?.header && squash(a.question) === squash(one.header)))?.answer || '',
      })),
      unanswered: !!seen?.unanswered,
      reply:      'clarify',
      id:         q.id,
    };
  }
  const current = questions[step.index] || {};
  const multi = !!current.multiSelect;
  const preview = isPreviewQuestion(current);
  const ticked = picks[pickKey(q.id, step.index)]?.keys || [];
  // A multi-select's ticks as the screen shows them, when it shows this question: they may have
  // been made in the terminal or another tab, and a card that drew them unticked would untick them.
  const shown = multi && step.seen && seen && !seen.review ? seen.options : null;
  const options = (Array.isArray(current.options) ? current.options : []).map((o, i) => ({
    key:         String(i + 1),
    label:       o?.label || `option ${ i + 1 }`,
    description: o?.description || '',
    selected:    multi && (shown ? !!shown.find((r) => r.label === o?.label)?.selected : ticked.includes(String(i + 1))),
    ...(o?.preview ? { preview: String(o.preview).slice(0, 4000) } : {}),
  }));

  // "Other": the dialog's free-text row, answered with the person's own words rather than by
  // talking the question over (which is what typing in the chat box does, and which turns the
  // question down). Not for the preview view, whose rows take keys differently.
  if (!preview && !multi) {
    options.push({
      key: otherKey(current), label: 'Other…', selected: false, input: true, action: 'other',
    });
  }

  return {
    kind:      'options',
    type:      'question',
    cli:       'claude',
    header:    current.header || '',
    prompt:    String(current.question || ''),
    options,
    url:       '',
    press:     multi ? 'toggle' : preview ? 'move' : 'pick',
    step:      of > 1 ? { at: step.index + 1, of } : undefined,
    next:      multi ? (step.index >= of - 1 ? 'Submit' : 'Next') : undefined,
    reply:     'clarify',
    id:        q.id,
    otherKey:  otherKey(current),
    countdown: seen?.countdown || countdownFrom(screenLines(paneText).slice(-6).join(' '), now),
  };
}

/** The question dialog drawn off the pane before the transcript has it (see paneAsk). */
function askDialog(ask) {
  if (ask.review) {
    return {
      kind: 'review', type: 'question', cli: 'claude', header: 'Review your answers', prompt: '', options: [{ key: 'submit', label: 'Submit answers', selected: true }, { key: 'back', label: 'Back', selected: false }], url: '', answers: ask.answers, unanswered: ask.unanswered, reply: 'clarify', fromPane: true,
    };
  }

  return {
    kind:      'options',
    type:      'question',
    cli:       'claude',
    header:    ask.header || '',
    prompt:    ask.prompt,
    options:   [
      ...ask.options,
      ...(ask.otherKey && !ask.multi ? [{
        key: ask.otherKey, label: 'Other…', selected: false, input: true, action: 'other',
      }] : []),
    ],
    url:       '',
    press:     ask.multi ? 'toggle' : 'pick',
    step:      ask.of > 1 && ask.at ? { at: ask.at, of: ask.of } : undefined,
    // The last (or only) question's button submits; the rest go on to the next. 2.1.339 says which.
    next:      ask.multi ? (ask.next || (ask.of <= 1 || ask.at >= ask.of ? 'Submit' : 'Next')) : undefined,
    // Typing below talks the question over: "Chat about this" where there is one, else Escape.
    reply:     'clarify',
    chatKey:   ask.chatKey,
    otherKey:  ask.otherKey,
    countdown: ask.countdown,
    fromPane:  true,
  };
}

/**
 * The dialog for a state: a question or plan from the transcript, the login flow, or what the
 * screen shows (screenDialog), with what a permission is about taken from claude's own record.
 *
 * Read off the screen in every phase now, not only while a Notification says something is up: the
 * trust dialog, the login method select, the rate-limit menu and the session survey send none, and
 * were never drawn. A dialog of the other CLI's is its reader's to build (`state.question.cli`).
 *
 * @param {object} state      deriveState's answer
 * @param {string} paneText
 * @param {DialogPicks} [picks]
 * @param {{ entries?: object[], hook?: object|null, now?: number, cli?: string, otherCli?: (state: object, paneText: string, picks: object) => object|null }} [more]
 * @returns {object|null}
 */
export function dialogFromState(state, paneText = '', picks = {}, more = {}) {
  const now = more.now || Date.now();

  if (state?.question?.cli && state.question.cli !== 'claude') {
    return more.otherCli ? more.otherCli(state, paneText, picks) : null;
  }
  // Everything below reads claude's screens. On another CLI's pane it reads that CLI's words as
  // claude's: an agy reply quoting the session survey drew claude's survey, and sending dismissed
  // it with a "0" typed into agy's prompt (2026-11-26).
  if (more.cli && more.cli !== 'claude') {
    return null;
  }
  if (state?.phase === 'question' && state.question) {
    return state.question.tool === 'ExitPlanMode' ? planDialog(state.question, paneText) : questionDialog(state.question, paneText, picks, now);
  }
  if (state?.phase === 'login' && state.login) {
    return {
      kind: state.login.kind, type: 'login', cli: 'claude', prompt: 'Claude needs you to sign in.', options: [], url: state.login.url, refuse: 'Claude is waiting for you to sign in, so your message was not typed. Paste the code above, or open the sign-in page.',
    };
  }
  if (state?.phase === 'gone' || state?.phase === 'absent') {
    return null;
  }
  const ask = paneAsk(paneText, now);

  if (ask && (state?.phase === 'waiting' || !paneHasComposer(paneText))) {
    return askDialog(ask);
  }
  const seen = screenDialog(paneText, now);

  if (!seen) {
    return null;
  }
  const { blocking, ...dialog } = seen;

  if (dialog.type === 'permission') {
    const detail = pendingPermission(more.entries || state?.entries || [], more.hook || null, dialog.detail?.tool || '', dialog.warning);

    if (detail) {
      // The structured record wins; the screen's text stays for what it does not carry.
      const recorded = Object.fromEntries(Object.entries(detail).filter(([, v]) => v));

      dialog.detail = {
        ...dialog.detail, ...recorded, ...(recorded.command || recorded.diff ? { scrolled: false } : {}),
      };
      if (recorded.diff && dialog.detail.command && !recorded.command) {
        delete dialog.detail.command;
      }
    }
  }

  return dialog;
}

/** Whether the screen still shows a composer: the conversation is listening. */
export function paneHasComposer(paneText) {
  return composerAt(screenLines(paneText).slice(-60)) >= 0;
}

/** What the CLI draws in an empty composer: a suggestion on a new conversation's first prompt, and the queue's hint. */
const COMPOSER_HINT = /^(?:Try "[^"\n]*"?|Press up to edit queued messages)$/;

/**
 * What is typed in the pane's own composer and not entered: its rows from the `❯` down to the rule under it, without
 * the mark. '' for an empty box, a box showing only the CLI's hint, or no composer on screen. Anything else is words
 * somebody typed at the terminal, or a paste the chat made that never went in, and a restart of the CLI drops them.
 *
 * @param {string} paneText
 * @returns {string}
 */
export function composerDraft(paneText) {
  const lines = screenLines(paneText).slice(-60);
  const at = composerAt(lines);

  if (at < 0) {
    return '';
  }
  const rows = [lines[at].replace(/^\s*(?:❯|›|>)\s?/, '')];

  for (let i = at + 1; i < lines.length && !/^\s*[─━]{3,}/.test(lines[i]); i++) {
    rows.push(lines[i]);
  }
  const typed = rows.join('\n').trim();

  return COMPOSER_HINT.test(typed) ? '' : typed;
}

/* ── Saying something while one is open ──────────────────────────────────────────────────────── */

/**
 * What a message typed in the chat box does while a dialog is open.
 *
 * Pasting it and pressing Enter - which is what sending is - answers the dialog with its
 * highlighted row: "Yes" on a permission prompt, "No, exit" on the trust dialog, "Stop and wait"
 * on the rate-limit menu. So nothing is typed unless the dialog has a way to take words:
 *
 *   - `clarify`: a question is closed with "Chat about this", then the message is sent;
 *   - `feedback`: a plan is turned down with the message as what to change;
 *   - `other`: the message is the question's own free-text answer (agy's Write-in);
 *   - `dismiss`: a survey or notice is dismissed with its own key, then the message is sent;
 *   - `refuse`: nothing is typed, the draft stays, and the person is told why.
 *
 * @param {object|null} dialog
 * @returns {{ route: 'send'|'clarify'|'feedback'|'other'|'dismiss'|'refuse', key?: string, message?: string }}
 */
export function sendRoute(dialog) {
  if (!dialog) {
    return { route: 'send' };
  }
  if (dialog.reply === 'clarify' || dialog.reply === 'feedback' || dialog.reply === 'other') {
    return { route: dialog.reply };
  }
  if (dialog.reply === 'dismiss' && dialog.dismissKey) {
    return { route: 'dismiss', key: dialog.dismissKey };
  }

  return {
    route:   'refuse',
    message: dialog.refuse || 'The terminal is asking something, so your message was not typed (Enter would have answered it). Answer it above, or in the terminal.',
  };
}

/**
 * The keys that put one choice to a dialog read off the screen, from the highlight on it now.
 *
 * Numbered rows take the digit as the choice (2.1.332's select moves on at the digit), so it is
 * the digit alone; `confirm` says to press Enter only if the same dialog is still up afterwards
 * with the choice highlighted, which is a select that took the digit as a move. Unnumbered rows
 * (the trust dialog) are reached with Up and Down from wherever the highlight is, then Enter.
 *
 * @param {object} dialog
 * @param {{ key: string, label: string }} option
 * @param {string} paneText the screen as it is now
 * @returns {{ keys: string[], confirm: boolean, then?: string } | null} null when the choice is not on screen
 */
export function choiceKeys(dialog, option, paneText) {
  const list = optionRows(screenLines(paneText).slice(-40));

  if (!list) {
    return null;
  }
  const target = list.rows.findIndex((r) => r.label === option.label || (list.numbered && r.key === option.key && r.label.startsWith(String(option.label).slice(0, 12))));

  if (target < 0) {
    return null;
  }
  if (list.numbered) {
    return { keys: [list.rows[target].key], confirm: true };
  }
  const at = Math.max(0, list.rows.findIndex((r) => r.selected));
  const steps = target - at;

  // Enter is `then`: pressed only once the screen shows the highlight on the choice. A dialog still
  // drawing takes arrows it has not finished reading as nothing, and an Enter after them answered
  // its first row - "No, exit" on the trust dialog (scripts/chat-verify.mjs --live, 2026-11-26).
  return { keys: Array(Math.abs(steps)).fill(steps > 0 ? 'Down' : 'Up'), confirm: false, then: 'Enter' };
}

/**
 * Whether the screen's highlight is on this choice now.
 *
 * @param {{ label: string }} option
 * @param {string} paneText
 */
export function highlighted(option, paneText) {
  return !!optionRows(screenLines(paneText).slice(-40))?.rows.find((r) => r.label === option.label)?.selected;
}

/**
 * Whether the dialog a card was drawn for is still the one on screen: its options, by label.
 *
 * @param {object} dialog
 * @param {string} paneText
 */
export function stillShowing(dialog, paneText) {
  const list = optionRows(screenLines(paneText).slice(-40));

  if (!list || !dialog?.options?.length) {
    return false;
  }
  const labels = new Set(list.rows.map((r) => r.label));

  return dialog.options.filter((o) => !o.action).every((o) => labels.has(o.label));
}

/**
 * The status line for a dialog that is open, said the way the chat's footer says a phase.
 *
 * @param {object|null} dialog
 */
export function dialogStatus(dialog) {
  switch (dialog?.type) {
  case 'permission': return dialog.detail?.agent && !dialog.detail?.tool ? `A subagent (${ dialog.detail.agent }) is asking for permission` : 'Claude is asking for permission';
  case 'trust': return 'Claude is asking whether to trust this folder';
  case 'login-method': return 'Claude is asking how to sign in';
  case 'rate-limit': return 'Claude hit a usage limit and is asking what to do';
  case 'mcp-server': return 'Claude is asking about a new MCP server';
  case 'elicitation': return 'An MCP server is asking for input';
  case 'rewind': return 'Rewind is open';
  case 'onboarding': return 'Claude is showing its first-run setup';
  case 'plan': return 'Waiting for you to approve the plan';
  case 'question': return 'Waiting for your answer';
  case 'picker': return 'Claude is showing a picker the chat cannot draw';
  default: return 'Claude is asking something in the terminal';
  }
}
