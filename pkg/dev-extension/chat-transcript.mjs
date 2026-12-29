// claude's transcript, read as the messages a chat draws.
//
// It lived in chat.ts, which imports the page's highlighter and so cannot be loaded by a node
// test, and nothing pinned it: when CLI 2.1.328 began writing slash commands as `system` lines the
// chat simply stopped showing them, and nothing failed. Here it is plain JavaScript, chat.ts
// re-exports it under its old names, and tests/chat-transcript.test.mjs runs it over the fixtures
// in tests/fixtures/claude/transcripts, which are the shapes of every record the CLI writes that
// the chat draws.
//
// What is drawn, and why each is not dropped:
//   - the person's prompts and claude's replies, with tool calls folded in and results attached;
//   - the CLI's own lines as notes: a slash command and what it printed (a user line up to
//     2.1.317, a `system/local_command` line since 2.1.328), an interrupt, a background task, a
//     Monitor event, a hook's message or failure, the recap written while nobody was watching,
//     a compaction, a model fallback, a usage limit, a turn the CLI started for itself;
//   - an API error as an error note of its own, never as more of the reply before it: the chat
//     read "Partial answer API Error: Connection lost mid-response…" as one bubble.
import { splitPasted, promptTextOf, metaTurnStart } from './chat-state.mjs';
import { elapsedText } from './subagents.mjs';
import { callsAfter, toolKind, plain } from './chat-format.mjs';

/*
 * Who the log is for.
 *
 * The chat shows what the person wrote, what the agent says to them, and what they must act on or
 * know: a question, a permission, an error, a usage limit, a slash command they typed and what it
 * printed, the agent's tool activity. What is addressed to the model - another agent's report, a
 * background task's notice, a reminder - is never the person's message and never prose: it is
 * hidden, or, when it is why the agent started working on its own, ONE muted line saying what it
 * is (tone `quiet`), with its words folded under it. The person asked for exactly this after an
 * agent's report was drawn as "You" (2026-11-26).
 */

/**
 * @typedef {{ kind: 'text'|'paste', text: string }} PromptPart
 * @typedef {{ id: string, name: string, input: unknown, result?: string, resultIsError?: boolean, images?: string[], at?: string }} ToolCall
 * @typedef {{ key: string, role: 'user'|'assistant'|'summary'|'note', text: string, tools: ToolCall[], thinking: string, images: string[], parts?: PromptPart[], at: string, tone?: 'info'|'warning'|'error'|'quiet', detail?: string }} TranscriptMessage
 */

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const short = (s, n = 160) => {
  const flat = String(s || '').replace(/\s+/g, ' ').trim();

  return flat.length > n ? `${ flat.slice(0, n - 1) }…` : flat;
};
const tag = (text, name) => new RegExp(`<${ name }>([\\s\\S]*?)</${ name }>`).exec(text)?.[1]?.trim() || '';

/** Whether a message is a compact's summary, by how claude opens it: the mark beside it is not always set. */
export function isCompactText(text) {
  return /^This session is being continued from a previous conversation/.test(String(text || ''));
}

/**
 * The CLI's own line, as the short note the chat shows for it; '' for one not worth showing; null
 * when the text is the person's.
 *
 * `<command-name>/model</command-name>` with `<command-args>` is the command as typed; a
 * `<local-command-stdout>` is what it printed, ANSI stripped; `[Request interrupted by user]` is
 * the interrupt; a `<task-notification>` is a background task, a Monitor's event or a background
 * agent finishing; `<bash-input>` is a `!command` run in the terminal.
 *
 * @param {string} text
 * @returns {string|null}
 */
export function noteFrom(text) {
  return noteOf(text)?.text ?? null;
}

/**
 * The same, with what a note can carry besides its line: a tone, and a body folded under it (a
 * background agent's report, a command's output).
 *
 * @param {string} text
 * @returns {{ text: string, tone?: 'info'|'warning'|'error'|'quiet', detail?: string } | null}
 */
export function noteOf(text) {
  if (/^\[Request interrupted by user/.test(text)) {
    return { text: 'Interrupted' };
  }
  const peer = crossSession(text);

  if (peer) {
    return peerNote(peer.from, peer.body);
  }
  if (/^\s*<task-notification>/.test(text)) {
    const summary = tag(text, 'summary');
    const status = tag(text, 'status');
    const event = tag(text, 'event');

    // A Monitor's event: no status, because the monitor is still running; the event is the news.
    if (!status && (event || /^Monitor event/i.test(summary))) {
      const name = /^Monitor event:\s*"?([\s\S]*?)"?$/.exec(summary)?.[1] || summary;

      return { text: short(`Monitor · ${ name }${ event ? `: ${ event }` : '' }`), tone: 'quiet' };
    }
    const quoted = /Background command "([\s\S]*?)" (?:completed|failed|was stopped)/.exec(summary)?.[1] || '';
    const result = tag(text, 'result');
    const said = status || 'completed';
    const launch = tag(text, 'tool-use-id');
    const agent = /^Agent "([\s\S]*?)" (?:finished|failed|was stopped|stopped|completed)/.exec(summary)?.[1];

    // A subagent ending: one line that points back to where it was started, where its state and its
    // report are (SubagentLaunch.vue). The report is not said twice; a failure keeps its words here
    // too, in case the launch is further back than the view holds.
    if (agent) {
      const usage = tag(text, 'usage');
      const ms = Number(tag(usage, 'duration_ms')) || 0;
      const tools = Number(tag(usage, 'tool_uses')) || 0;
      const how = said === 'completed' ? 'finished' : said === 'killed' ? 'was stopped' : said;

      return {
        text:   [`${ short(agent, 80) } ${ how }`, ms && elapsedText(ms), tools && `${ tools } tool${ tools === 1 ? '' : 's' }`].filter(Boolean).join(' · '),
        tone:   said === 'failed' ? 'warning' : 'quiet',
        launch: launch || undefined,
        detail: said === 'failed' ? result || undefined : undefined,
      };
    }

    // Addressed to claude (it is how a finished task reaches it), and why it started a turn: one
    // quiet line, with the report folded. A failure is still a failure, said as one.
    return {
      text:   `Background task ${ said }: ${ short(quoted || summary) }`,
      tone:   said === 'failed' || said === 'killed' ? 'warning' : 'quiet',
      detail: result || undefined,
      launch: launch || undefined,
    };
  }
  // Addressed to the model, and no reason a turn started that the person needs: not drawn.
  if (/^\s*<system-reminder>/.test(text)) {
    return { text: '' };
  }
  if (/^\s*<bash-input>/.test(text)) {
    return { text: `Ran \`${ short(tag(text, 'bash-input'), 120) }\` in the terminal` };
  }
  if (/^\s*<bash-std(?:out|err)>/.test(text)) {
    const out = `${ tag(text, 'bash-stdout') }\n${ tag(text, 'bash-stderr') }`.replace(ANSI, '').trim();

    return out ? { text: 'Output', detail: out } : { text: '' };
  }
  if (/^\s*<user-memory-input>/.test(text)) {
    return { text: `Added to memory: ${ short(tag(text, 'user-memory-input')) }` };
  }
  if (!/^<(local-command-stdout|local-command-stderr|command-name|command-message|local-command-caveat)/.test(text)) {
    return null;
  }
  if (/^<local-command-caveat>/.test(text)) {
    return { text: '' };
  }
  const name = tag(text, 'command-name');
  const args = tag(text, 'command-args');

  if (name) {
    return { text: `${ name }${ args ? ` ${ args }` : '' }` };
  }
  const out = /<local-command-std(?:out|err)>([\s\S]*?)<\/local-command-std(?:out|err)>/.exec(text)?.[1] || '';
  const clean = out.replace(ANSI, '').trim();

  return clean.split('\n').length > 3 ? { text: clean.split('\n')[0], detail: clean } : { text: clean };
}

/** A tool result's content as text: a ToolSearch answer names the tools it loaded. */
export function resultText(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    const loaded = content.filter((c) => c?.type === 'tool_reference').map((c) => c.tool_name).filter(Boolean);
    const rest = content.map((c) => (c?.type === 'text' ? String(c.text || '') : c?.type === 'image' ? '[image]' : c?.type === 'document' ? '[document]' : '')).filter(Boolean);

    return [...rest, ...(loaded.length ? [`Loaded tools: ${ loaded.join(', ') }`] : [])].join('\n');
  }

  return content == null ? '' : JSON.stringify(content);
}

/** An image block as something an <img> can show, or ''. */
export function imageUrl(block) {
  const source = block?.type === 'image' ? block.source : null;

  if (source?.type === 'base64' && source.data) {
    return `data:${ source.media_type || 'image/png' };base64,${ source.data }`;
  }

  return '';
}

/**
 * A queued message's prompt as text and images.
 *
 * Typed, it is a string. With a file attached it is the blocks claude was handed, which carry
 * the image's own bytes - so the picture is shown rather than named, and the `[Image #3]` the
 * CLI leaves where the path was is furniture here exactly as it is on a user line.
 */
export function promptParts(prompt) {
  if (prompt == null || typeof prompt === 'string') {
    return { text: promptTextOf(prompt), images: [] };
  }
  const blocks = Array.isArray(prompt) ? prompt : [prompt];
  const images = blocks.filter((b) => b?.type === 'image').map((b, i) => imageUrl(b) || b.source?.path || `image ${ i + 1 }`);
  const text = promptTextOf(prompt).replace(images.length ? /\[Image[^\]]*\]\s*/g : /$^/, '');

  return { text, images };
}

/**
 * A message from another agent or session, whichever wrapper carries it - `<agent-message
 * from="pr-implementer">`, `<cross-session-message from="uds:…" name="…">`, `<teammate-message
 * teammate_id="…">` - with what claude writes in front of one it delivers between turns: who, and
 * what. Only at the start of the text: a person's message that mentions one is the person's.
 */
function crossSession(text) {
  const m = /^\s*(?:Another Claude session sent a message:\s*)?<(cross-session-message|agent-message|teammate-message)\b([^>]*)>([\s\S]*?)(?:<\/\1>|$)/.exec(String(text || ''));

  if (!m) {
    return null;
  }
  const attr = (n) => new RegExp(`\\b${ n }="([^"]*)"`).exec(m[2])?.[1] || '';
  const from = attr('name') || attr('from') || attr('teammate_id');

  return { from: from.replace(/^uds:.*\//, '').replace(/\.sock$/, ''), body: m[3].trim() };
}

/** Another agent's message to claude, as the one quiet line it is drawn as: who, with its words folded. */
function peerNote(from, body) {
  return { text: `Claude received a message from ${ from || 'another agent' }`, tone: 'quiet', detail: body || undefined };
}

/** What a system line says, as a note, or null for the ones that are plumbing. */
function systemNote(entry) {
  const said = typeof entry.content === 'string' ? entry.content.replace(ANSI, '').trim() : '';

  switch (entry.subtype) {
  case 'local_command':
    return noteOf(said) || (said ? { text: short(said) } : null);
  case 'informational':
    return said ? { text: said, tone: entry.level === 'warning' || entry.level === 'error' || /usage limit reached/i.test(said) ? 'warning' : 'info' } : null;
  case 'away_summary':
    return said ? { text: `Recap: ${ short(said, 300) }`, tone: 'info', detail: said.length > 300 ? said : undefined } : null;
  case 'compact_boundary': {
    const meta = entry.compactMetadata || {};
    const parts = [meta.trigger, meta.preTokens ? `${ Math.round(meta.preTokens / 1000) }k tokens` : '', meta.durationMs ? `${ Math.round(meta.durationMs / 1000) }s` : ''].filter(Boolean);

    return { text: `Conversation compacted${ parts.length ? ` (${ parts.join(', ') })` : '' }`, tone: 'info' };
  }
  case 'model_fallback':
  case 'model_refusal_fallback':
  case 'model_consent_fallback':
  case 'model_refusal_no_fallback': {
    const moved = entry.fallbackModel ? `${ entry.originalModel || 'the model' } → ${ entry.fallbackModel }` : '';

    return { text: said || (moved ? `Model switched: ${ moved }` : 'The model declined this request'), tone: 'warning' };
  }
  case 'stop_hook_summary': {
    const errors = Array.isArray(entry.hookErrors) ? entry.hookErrors.filter(Boolean) : [];

    if (entry.preventedContinuation) {
      return { text: `A Stop hook kept Claude going${ entry.stopReason ? `: ${ short(entry.stopReason) }` : '' }`, tone: 'info' };
    }

    return errors.length ? { text: `A Stop hook failed: ${ short(errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('; ')) }`, tone: 'warning' } : null;
  }
  case 'memory_saved':
    return { text: `Memory saved${ Array.isArray(entry.writtenPaths) && entry.writtenPaths.length ? `: ${ entry.writtenPaths.join(', ') }` : '' }`, tone: 'info' };
  case 'agents_killed':
  case 'permission_retry':
  case 'bridge_status':
  case 'cloud_session_status':
  case 'memory_recall':
    return said ? { text: short(said, 300), tone: 'info' } : null;
  default:
    return null;
  }
}

/** An attachment the person would have seen in the terminal, as a note; null for plumbing. */
function attachmentNote(a) {
  const hook = a.hookName || a.hookEvent || 'hook';

  switch (a.type) {
  case 'hook_system_message':
    return a.content ? { text: `Hook (${ hook }): ${ short(a.content, 300) }`, tone: 'info' } : null;
  case 'hook_non_blocking_error':
  case 'hook_error_during_execution':
    return { text: `Hook failed (${ hook })${ a.exitCode !== undefined ? `, exit ${ a.exitCode }` : '' }: ${ short(a.stderr || a.error || a.content || a.command || '', 200) }`, tone: 'warning', detail: a.command ? `${ a.command }\n${ a.stderr || '' }`.trim() : undefined };
  case 'hook_cancelled':
    return { text: `Hook ${ a.timedOut ? `timed out after ${ Math.round((a.timeoutMs || a.durationMs || 0) / 1000) }s` : 'was cancelled' } (${ hook })`, tone: 'warning', detail: a.command || undefined };
  case 'hook_blocking_error':
    return { text: `Hook blocked it (${ hook }): ${ short(a.blockingError || a.content || '', 300) }`, tone: 'warning' };
  case 'hook_stopped_continuation':
    return { text: `A hook stopped Claude (${ hook })${ a.message || a.reason ? `: ${ short(a.message || a.reason, 300) }` : '' }`, tone: 'warning' };
  case 'file':
  case 'pdf_reference':
    // An @-mention claude read for the prompt: the terminal says "Read <path> (N lines)".
    return a.displayPath || a.filename ? { text: `Read ${ a.displayPath || a.filename }${ a.content?.file?.numLines ? ` (${ a.content.file.numLines } lines)` : '' }` } : null;
  case 'max_turns_reached':
    return { text: 'Stopped: it reached the most turns it may take', tone: 'warning' };
  case 'plan_mode':
    return { text: 'Plan mode on', tone: 'info' };
  case 'plan_mode_exit':
    return { text: 'Plan mode off', tone: 'info' };
  default:
    return null;
  }
}

/**
 * Transcript lines to messages.
 *
 * The transcript interleaves user turns, assistant turns and tool results (which arrive as a
 * `user` line whose content is `tool_result` blocks). Tool results are folded into the call
 * they answer, so a turn reads as: what was said, what was done, what came back.
 *
 * @param {string[]} lines
 * @returns {TranscriptMessage[]}
 */
export function parseClaudeTranscript(lines) {
  /** @type {TranscriptMessage[]} */
  const messages = [];
  const calls = new Map();
  /** Which message each line went into, by the line's uuid: what a rewind's cut is found by. */
  const at = new Map();
  const note = (entry, n) => {
    if (n && n.text) {
      messages.push({
        key: entry.uuid || `${ messages.length }`, role: 'note', text: n.text, tools: [], thinking: '', images: [], at: entry.timestamp || '', ...(n.tone ? { tone: n.tone } : {}), ...(n.detail ? { detail: n.detail } : {}), ...(n.launch ? { launch: n.launch } : {}),
      });
    }
  };

  for (const line of lines) {
    let entry;

    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    if (entry.uuid) {
      at.set(entry.uuid, messages.length);
    }

    /*
     * A rewind (`/rewind`, "Restore conversation") does not delete what it went back past: the
     * file is a tree, and the CLI records where it was cut and carries on from an earlier line.
     * Read straight down, the abandoned answer stayed in the chat as if it were the conversation.
     */
    if (entry.type === 'last-prompt' && entry.rewound === true && entry.cutUuid) {
      const cut = at.get(entry.cutUuid);

      if (cut !== undefined && cut < messages.length) {
        messages.length = cut;
      }
      note(entry, { text: 'Rewound: the conversation went back to an earlier point', tone: 'info' });
      continue;
    }
    if (entry.type === 'continued-in' && entry.continuedInSessionId) {
      note(entry, { text: `This conversation continued in another session (${ String(entry.continuedInSessionId).slice(0, 8) })`, tone: 'info' });
      continue;
    }
    if (entry.type === 'relocated' && entry.relocatedCwd) {
      note(entry, { text: `Moved to ${ entry.relocatedCwd }`, tone: 'info' });
      continue;
    }
    if (entry.type === 'ended-by-model') {
      note(entry, { text: 'Claude ended the conversation', tone: 'info' });
      continue;
    }
    if (entry.type === 'system') {
      note(entry, systemNote(entry));
      continue;
    }

    if (entry.type === 'attachment') {
      const attachment = entry.attachment || {};

      // A message typed while claude was busy and absorbed into the running turn. The CLI takes
      // it off its queue ("remove … absorbed_mid_turn") and records it as an attachment of the
      // turn, timestamped when it was typed - never as a user line. It is the person speaking all
      // the same, and without this it vanished from the log the moment claude started reading it.
      if (attachment.type === 'queued_command') {
        const { text: said, images: shots } = promptParts(attachment.prompt);
        const queued = splitPasted(said);
        const prompt = queued.map((part) => part.text).join('').trim();
        const origin = String(attachment.origin?.kind || '');
        // Another session's message, or a coordinator's instruction to this subagent, comes in the
        // same way: not the person, and drawn as "You" with the raw envelope it was until now.
        const peer = crossSession(prompt);

        if (peer || origin === 'peer' || origin === 'coordinator') {
          const body = peer ? peer.body : prompt;
          const who = peer?.from || attachment.origin?.name || attachment.origin?.from || '';

          note(entry, origin === 'coordinator' && !peer
            ? { text: 'Claude received instructions from the agent that started it', tone: 'quiet', detail: body || undefined }
            : peerNote(who, body));
          continue;
        }
        // A background task's completion arrives this way too when a turn is running - the CLI
        // queues it like anything typed - and it is the CLI's line, not the person's.
        const n = noteOf(prompt);

        if (n !== null) {
          note(entry, n);
        } else if (prompt || shots.length) {
          messages.push({
            key: entry.uuid || `${ messages.length }`, role: 'user', text: prompt, tools: [], thinking: '', images: shots, parts: queued, at: entry.timestamp || '',
          });
        }
        continue;
      }
      note(entry, attachmentNote(attachment));
      continue;
    }

    if ((entry.type !== 'user' && entry.type !== 'assistant') || !entry.message) {
      continue;
    }
    // The CLI's own user lines, marked so: beside a message with a pasted image it writes a
    // second one, `[Image: source: /workspace/.images/….png]`, which showed as the person
    // sending the same thing twice. Except a turn the CLI started for itself (metaTurnStart),
    // which says why claude began working with nothing new from the person.
    if (entry.isMeta === true) {
      const why = metaTurnStart(entry);
      const said = why ? promptParts(entry.message?.content).text : '';
      const first = said.split('\n').find((l) => l.trim())?.trim() || '';

      if (why === 'scheduled' && first) {
        note(entry, { text: `Woke on schedule: ${ short(first) }`, tone: 'quiet' });
      } else if (why === 'auto-continuation') {
        // Not drawn: the CLI's own "Usage limit reset · Continuing automatically" line, which is
        // the person's to read, says the same thing just before it (13 of 13 in the corpus).
      } else if (why === 'peer') {
        const peer = crossSession(said);

        note(entry, peerNote(peer?.from || entry.origin?.name || entry.origin?.from || '', peer ? peer.body : said.replace(/^Another Claude session sent a message:\s*/i, '')));
      } else if (why === 'idle-notice') {
        note(entry, { text: short(first.replace(/^\[Cross-session idle notice\]\s*/, ''), 200), tone: 'quiet' });
      }
      continue;
    }

    const content = entry.message.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : (Array.isArray(content) ? content : []);
    const when = entry.timestamp || '';

    if (entry.type === 'user') {
      for (const result of blocks.filter((b) => b.type === 'tool_result')) {
        const call = calls.get(result.tool_use_id);

        if (call) {
          call.result = resultText(result.content);
          const sentBack = call.result.trimStart().startsWith('Workbench sent this command back without running it, and nobody was asked:');

          if (sentBack) {
            call.sentBack = true;
            call.resultIsError = false;
          } else {
            call.resultIsError = !!result.is_error;
          }
          // A safety check that blocked a command is the CLI's decision, not the person's: said so,
          // because a red row alone reads as "you said no" or "it failed".
          if (/^Permission for this command was denied by a built-in Claude Code safety check/.test(call.result)) {
            note(entry, { text: 'Blocked by Claude Code\'s safety check, not by you: nobody answered its prompt in time, or it could not be asked', tone: 'warning' });
          }
          const shots = Array.isArray(result.content) ? result.content.map(imageUrl).filter(Boolean) : [];

          if (shots.length) {
            call.images = shots;
          }
        }
      }

      const images = blocks.filter((b) => b.type === 'image').map((b, i) => imageUrl(b) || b.source?.path || `image ${ i + 1 }`);
      // Split before anything reads it. A message big enough for the input box to fold into
      // `[Pasted text #1]` is written back into the transcript wrapped in `<pasted_content>`
      // tags, and every question asked below is a question about what the person said, not
      // about the CLI's rendering of it. `text` is the sentence; `parts` is how it was written.
      const parts = splitPasted(blocks.filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n')
        .replace(images.length ? /\[Image[^\]]*\]\s*/g : /$^/, ''));
      const text = parts.map((part) => part.text).join('').trim();

      // A user line that is only tool results is not something the person said.
      if (!text && !images.length) {
        continue;
      }
      // The CLI's own lines: a slash command, what it printed, an interrupt. Shown as notes
      // rather than dropped, because `/model sonnet` and what `/cost` said are things the
      // person wants to see happened.
      const n = noteOf(text);

      if (n !== null) {
        note(entry, n);
        continue;
      }
      // A compact's summary arrives as a user line, because that is how it is fed back to the
      // model. It is not something the person said; it is the conversation so far, folded.
      const summary = entry.isCompactSummary === true || isCompactText(text);

      messages.push({
        key: entry.uuid || `${ messages.length }`, role: summary ? 'summary' : 'user', text, tools: [], thinking: '', images, parts, at: when,
      });
      continue;
    }

    // An API error the CLI wrote down itself: a note of its own, in red, never more of the reply
    // before it (the merge below joined lines within 90 seconds, and an error is usually seconds
    // after the text it cut off).
    // Keyed on the flag alone, not on the `<synthetic>` model too: the CLI writes other synthetic
    // lines ("No response requested."), and a fallback on the model would hide the flag being renamed.
    if (entry.isApiErrorMessage === true) {
      const said = blocks.filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n').trim();

      note(entry, { text: said || 'API error', tone: 'error' });
      continue;
    }
    if (entry.message.model === '<synthetic>') {
      const said = blocks.filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n').trim();

      if (said && !/^No response requested\.?$/i.test(said)) {
        note(entry, { text: said, tone: 'info' });
      }
      continue;
    }

    const message = {
      key:      entry.uuid || `${ messages.length }`,
      role:     'assistant',
      text:     blocks.filter((b) => b.type === 'text').map((b) => String(b.text || '')).join('\n').trim(),
      tools:    [],
      thinking: blocks.filter((b) => b.type === 'thinking').map((b) => String(b.thinking || '')).join('\n').trim() ||
        (blocks.some((b) => b.type === 'redacted_thinking') ? '(Thinking redacted)' : ''),
      images:   [],
      at:       when,
    };

    const said = [];

    for (const block of blocks) {
      if (block.type === 'text') {
        said.push(String(block.text || ''));
      }
      // claude's own tools, and the ones the API runs for it (web search and fetch, code
      // execution, MCP through the API), whose results arrive in the same line.
      if (block.type === 'tool_use' || block.type === 'server_tool_use' || block.type === 'mcp_tool_use') {
        const call = { id: block.id, name: block.type === 'tool_use' ? block.name : `${ block.server_name ? `${ block.server_name } · ` : '' }${ block.name }`, input: block.input, textAt: said.join('\n').trim().length, at: when };

        calls.set(block.id, call);
        message.tools.push(call);
      } else if (/_tool_result$/.test(String(block.type || '')) && block.tool_use_id && calls.get(block.tool_use_id)) {
        const call = calls.get(block.tool_use_id);
        const raw = block.content;

        call.result = typeof raw === 'string' ? raw : Array.isArray(raw) ? raw.map((r) => r?.title || r?.url || r?.text || '').filter(Boolean).join('\n') : (raw?.error_code ? `Error: ${ raw.error_code }` : JSON.stringify(raw || ''));
        call.resultIsError = !!(raw && raw.error_code) || !!block.is_error;
      }
    }

    // An assistant line with nothing in it (a stop with no text) adds nothing to read.
    if (message.text || message.tools.length || message.thinking) {
      // Consecutive assistant lines are one turn (claude writes a line per content block).
      const last = messages[messages.length - 1];

      if (last && last.role === 'assistant' && last.at && when && Math.abs(Date.parse(when) - Date.parse(last.at)) < 90_000) {
        last.tools.push(...callsAfter(last.text, message.text, message.tools));
        last.text = [last.text, message.text].filter(Boolean).join('\n\n');
        last.thinking = [last.thinking, message.thinking].filter(Boolean).join('\n\n');
      } else {
        messages.push(message);
      }
    }
  }

  return messages;
}

/**
 * What a conversation was refused for want of: a token an integration needs, the VPN, or the shared
 * browser's GitHub sign-in. Each is already an inbox item; the chat says it where it happened too, with
 * a way to connect (notifications spec, criterion 20). `action` is the inbox action that opens the
 * prompt for one that is not a stored secret.
 */
export const CREDENTIAL_WAITS = [
  // GitHub refusing the person's token where an agent used it (git, gh, the API): onboarding P3's one question.
  {
    re: /Bad credentials|Authentication failed for 'https:\/\/github\.com|remote: Invalid username or (?:password|token)|HTTP 401[^\n]{0,80}github|github[^\n]{0,80}HTTP 401/i, service: 'github', label: 'GitHub',
  },
  { re: /No Confluence token/i, service: 'confluence', label: 'a Confluence token' },
  { re: /No Jira token/i, service: 'jira', label: 'a Jira token' },
  { re: /No Figma (?:token|API key|key)/i, service: 'figma', label: 'a Figma key' },
  {
    re: /VPN (?:is )?not connected|needs? (?:the |a )?VPN|connect (?:to )?the VPN|VPN (?:login|sign[- ]in)/i, service: 'vpn', label: 'the VPN', action: 'vpn',
  },
  {
    re: /signed in to GitHub\?|not signed in to GitHub|GitHub sign[- ]in (?:is )?(?:needed|required)|sign in to GitHub in the shared browser/i, service: 'github-signin', label: 'GitHub sign-in in the shared browser', action: 'github-signin',
  },
  {
    re: /No AWS cloud credential|RANCHER_EC2_CREDENTIAL must name|Connect AWS/i, service: 'aws', label: 'an AWS cloud credential',
  },
  {
    re: /Only half of the [^\n]*login is set|Sign in to the SUSE registry/i, service: 'registry', label: 'a SUSE registry login',
  },
  {
    re: /no clientId\/secret to copy|GITHUB_OAUTH_CLIENT_SECRET|Set up GitHub OAuth app/i, service: 'rancher-oauth', label: 'the GitHub OAuth app',
  },
  {
    re: /No Let's Encrypt account email is set|LETSENCRYPT_EMAIL/i, service: 'cert-email', label: 'a Let\'s Encrypt contact email',
  },
];

/**
 * A line of grep's, git grep's or rg's output, `path:line:` for a match and `path-line-` for its context: a file's
 * text, so a match in it is code or docs that mention a refusal, never a refusal (2026-12-03: a grep for `401` drew
 * "GitHub is disconnected" over a valid token).
 */
const CREDENTIAL_GREP_LINE = /^\s*[^\s:]*[./][^\s:]*(?::\d+:|-\d+-)/;

/** The waits a stretch of what the agent said or a tool answered shows, each once. */
export function credentialWaits(text) {
  const s = String(text || '').split('\n').filter((line) => !CREDENTIAL_GREP_LINE.test(line)).join('\n');

  if (!/token|VPN|GitHub|Figma|credentials|401|AWS|RANCHER_EC2_CREDENTIAL|registry|clientId|Let's Encrypt|LETSENCRYPT_EMAIL/i.test(s)) {
    return [];
  }

  return CREDENTIAL_WAITS.filter((w) => w.re.test(s)).map(({ service, label, action }) => ({ service, label, action: action || '' }));
}

/** Tools whose answer is a file's or a search's text: what they show is listed, not said by a service. */
const CREDENTIAL_LISTING_KINDS = ['read', 'write', 'edit', 'search', 'find'];
/** Commands that only print files. A command is a listing when every step of it is one of these or a quiet step. */
const CREDENTIAL_LISTING_COMMAND = /^(?:cat|sed|head|tail|grep|egrep|fgrep|rg|ag|nl|less|more|awk|diff|git\s+(?:show|diff|grep|log|blame))\b/;
/** Steps that print nothing a service said: moving, assigning (`n=$(grep -n ...)`), testing, the agent's own echo. */
const CREDENTIAL_QUIET_STEP = /^(?:cd|pushd|export|set|true|test|echo|printf|\[\[?)(?:\s|$)|^\w+=/;

/** Whether a tool call printed files rather than ran something that answered: its result is never news of a refusal. */
function credentialListing(tool) {
  if (CREDENTIAL_LISTING_KINDS.includes(toolKind(tool?.name))) {
    return true;
  }
  const input = tool?.input && typeof tool.input === 'object' ? tool.input : {};
  // Each step of `a && b; c`, unwrapped from the live checkout's `dev-shell '...'`; a pipe stays one step, so
  // `kubectl logs | grep` is kubectl's answer and `sed -n | head` is a listing.
  const steps = String(plain(input.command ?? input.CommandLine ?? '')).split(/&&|\|\||;/)
    .map((step) => step.trim().replace(/^\S*dev-shell\s+/, '').replace(/^['"({]+/, '').trim())
    .filter((step) => step && !CREDENTIAL_QUIET_STEP.test(step));

  return steps.length > 0 && steps.every((step) => CREDENTIAL_LISTING_COMMAND.test(step));
}

/** A turn's waits: what the agent said and what its tools answered, leaving out tools that only printed files. */
export function credentialWaitsOf(text, tools) {
  const answers = (Array.isArray(tools) ? tools : []).filter((t) => typeof t?.result === 'string' && !credentialListing(t)).map((t) => t.result);

  return credentialWaits([text, ...answers].join('\n'));
}
