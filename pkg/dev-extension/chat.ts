// The chat view of a conversation: what it reads, and how it reads it.
//
// A pane is claude's own terminal UI inside tmux, and the chat view is another face on the
// same session rather than a second client of anything. Two things feed it, both read out of
// the pod the pane runs in:
//
//   - the transcript claude writes as it goes (`~/.claude/projects/<cwd>/<uuid>.jsonl`), one
//     JSON object per line, which is what the messages, the tool calls and their results are
//     rendered from. It is the same file `--resume` reads, so what the chat shows is what the
//     conversation is.
//   - the last lines of the pane itself (`tmux capture-pane`), which is where the things the
//     transcript never carries show up: a question with numbered answers, a permission
//     prompt, the login flow, "session expired", a survey. The chat turns those into buttons
//     and inputs; what it sends back is keystrokes to the same pane.
//
// Everything here is pure: given text, it answers with structure. ChatPane.vue does the
// fetching and the sending.

import { toolKind, toolSummary as canonicalSummary } from './chat-format.mjs';
import { highlight } from './highlight';
import { splitPasted } from './chat-state.mjs';
import { transcriptKind, parseAgyTranscript } from './agent-clis.mjs';
import { parseClaudeTranscript, noteFrom as noteFromTranscript } from './chat-transcript.mjs';
import { unmargin } from './chat-dialog.mjs';

export interface ChatToolCall {
  /** How much of its turn's text came before it (chat-format.mjs, turnBlocks). */
  textAt?: number;
  /** When it began, as ISO: the time beside it (ToolTime.vue). */
  at?: string;
  id: string;
  name: string;
  input: unknown;
  /** The tool's answer, once it has one. */
  result?: string;
  resultIsError?: boolean;
  /** Command sent back to Claude to rewrite more clearly (Q92): muted, not an error. */
  sentBack?: boolean;
  /** Images the tool returned (a screenshot read back, a Read of a png), as data URLs. */
  images?: string[];
}

export interface ChatMessage {
  /** The transcript's own uuid for the line, for keys. */
  key: string;
  /** `note` is the CLI talking: a local command and what it printed, an interrupt. */
  role: 'user' | 'assistant' | 'summary' | 'note';
  /**
   * A note's weight: an API error is `error`, a hook failure or a usage limit `warning`. `quiet` is
   * one addressed to the model rather than the person (another agent's message, a background task's
   * notice), drawn as one muted line with its words folded: never as the person's, never as prose.
   */
  tone?: 'info' | 'warning' | 'error' | 'quiet';
  /** What a note carries under its line, folded: a background agent's report, a command's output. */
  detail?: string;
  /** A note about work that ended: the id of the tool call that started it, whose row says the rest. */
  launch?: string;
  /** Text, as written (markdown). */
  text: string;
  /** Tool calls in this assistant turn, results attached as they arrive. */
  tools: ChatToolCall[];
  /** The model's thinking, when the transcript carries it. */
  thinking: string;
  /** True when a hydrated assistant turn ended mid-run before writing a reply. */
  interrupted?: boolean;
  /** How its adapter said it ended (chat-interrupted.mjs, turnEnd): a call it left without a result is not running. */
  ended?: 'stopped' | 'interrupted' | 'completed';
  /** Files a user message attached (the paths claude was handed). */
  images: string[];
  /** A user message split into what was typed and what was pasted; see renderPlain. */
  parts?: PromptPart[];
  at: string;
}

/** One run of a person's message: what they typed, or one block they pasted. */
export interface PromptPart {
  kind: 'text' | 'paste';
  text: string;
}

/**
 * Transcript lines to messages.
 *
 * claude's reader is chat-transcript.mjs, plain JavaScript so node tests run it over the fixtures
 * of every record the CLI writes (tests/fixtures/claude); another CLI's reader turns its file into
 * the same ChatMessages, so nothing downstream learns a second vocabulary. See agent-clis.mjs.
 */
export function parseTranscript(lines: string[]): ChatMessage[] {
  // Which CLI wrote this, asked of the lines themselves rather than configured: a conversation
  // knows what wrote it.
  if (transcriptKind(lines) === 'agy') {
    return parseAgyTranscript(lines) as ChatMessage[];
  }

  return parseClaudeTranscript(lines) as ChatMessage[];
}

/** The CLI's own line, as the short note the chat shows for it; null when the text is the person's. */
export function noteFrom(text: string): string | null {
  return noteFromTranscript(text);
}

/** One line that says what a tool call did, for the collapsed row. */
/**
 * The line beside a tool call's badge.
 *
 * This was a switch on claude's own tool names, which is why a conversation held with another
 * CLI read differently: `run_command` matched nothing and fell to the default, which printed
 * the first string it found - the whole shell command - where claude printed a sentence. The
 * switch lives in chat-format.mjs now, keyed on what a call DID rather than on what one CLI
 * calls it, and this is kept as the name the rest of this file already imports.
 */
export function toolSummary(call: ChatToolCall): string {
  return canonicalSummary(toolKind(call.name), call.input as Record<string, unknown>);
}

// ── Markdown, enough of it ──────────────────────────────────────────────────────────────────

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * A block's source as an attribute (`data-copy`, read by UiRichText's copy controls). `[` is written as a reference too:
 * linkPaths turns `[label](file://...)` into links across the whole HTML, attributes included, and inside a quoted
 * attribute its markup would end the attribute.
 */
function copyAttr(text: string): string {
  return ` data-copy="${ escapeHtml(text).replace(/\[/g, '&#91;') }"`;
}

/**
 * A page of this Rancher, written as its address's path (`/dashboard/dev/c/_/machine-workspaces/w1dir`), the way an agent
 * links a page it made: a link in the same tab, which a chat opens through the router (chat-links.mjs, appLinkPressed).
 * Only `/dashboard` and what is under it: `//host` and a scheme stay text, and so does any other path, which linkPaths may
 * read as a file.
 */
function appLink(path: string, label: string): string {
  return /^\/dashboard(?:[/?#]|$)/.test(path) && !path.startsWith('/dashboard//') ? `<a href="${ path }" data-app-link>${ label }</a>` : '';
}

/** `fn` over the text in no link and no code: a path in a link's own words is that link's, and in code it is code. */
function outsideLinks(html: string, fn: (text: string) => string): string {
  let depth = 0;

  return html.split(/(<(?:a\b[^>]*|code)>|<\/(?:a|code)>)/).map((part) => {
    if (/^<(a\b|code>)/.test(part)) {
      depth++;
    } else if (part.startsWith('</')) {
      depth--;
    } else if (!depth) {
      return fn(part);
    }

    return part;
  }).join('');
}

function inline(text: string): string {
  let out = escapeHtml(text);

  out = out.replace(/`([^`]+)`/g, (m, code) => `<code>${ code }</code>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  out = out.replace(/\[([^\]]+)\]\((\/dashboard[^)\s]*)\)/g, (m, label, path) => appLink(path, label) || m);
  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  // A bare path, without the full stop or comma that ends its sentence.
  out = outsideLinks(out, (part) => part.replace(/(^|[\s(])(\/dashboard[^\s<)]*)/g, (m, before, raw) => {
    const path = raw.replace(/[.,:!?]+$/, '');
    const link = appLink(path, path);

    return link ? `${ before }${ link }${ raw.slice(path.length) }` : m;
  }));

  return out;
}

// A GitHub-style table: a header row, a delimiter row of dashes, then body rows. Detected by
// the delimiter row, which is the only part whose shape is unambiguous - a plain paragraph can
// hold a pipe, but only a table's second line is all dashes, colons and pipes.

/** Split a table row into cells: drop the optional edge pipes, split on unescaped `|`. */
function tableCells(line: string): string[] {
  let s = line.trim();

  if (s.startsWith('|')) {
    s = s.slice(1);
  }
  if (s.endsWith('|') && !s.endsWith('\\|')) {
    s = s.slice(0, -1);
  }

  return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
}

/** The `|---|:--:|` row under a table's header: every cell is dashes, optionally colon-anchored. */
function isDelimiterRow(line: string): boolean {
  if (!line.includes('|') || !line.includes('-')) {
    return false;
  }

  const cells = tableCells(line);

  return cells.length > 0 && cells.every((c) => /^:?-+:?$/.test(c));
}

/** A table begins where a line with a pipe is followed by a delimiter row. */
function isTableStart(lines: string[], i: number): boolean {
  return i + 1 < lines.length && lines[i].includes('|') && isDelimiterRow(lines[i + 1]);
}

/** A list item's line: its indent, its marker, the room after it, its words. */
const LIST_ITEM = /^(\s*)([-*+]|\d+\.)(\s+)(.*)$/;
/** What starts a block of its own inside an item, rather than carrying its first line on. */
const ITEM_BLOCK = /^\s*(?:```|>|\||#{1,6}\s|(?:[-*+]|\d+\.)\s)/;

/**
 * The list that starts at `lines[from]`, and the line after it.
 *
 * An item holds what is indented under it: more words, a nested list, a fence, a second paragraph. A blank line between
 * two items leaves them one list, and a list goes on from the number it is written with: numbered points with bullets
 * under them were drawn as a new list for every point, each a 1 and a 2 (2026-12-24).
 */
function renderList(lines: string[], from: number): { html: string; next: number } {
  const first = LIST_ITEM.exec(lines[from]) as RegExpExecArray;
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const depth = (line: string) => line.length - line.trimStart().length;
  const sibling = (line: string) => {
    const item = LIST_ITEM.exec(line);

    return !!item && item[1].length < indent + 2 && /\d/.test(item[2]) === ordered;
  };
  const items: string[] = [];
  let i = from;

  while (i < lines.length && sibling(lines[i])) {
    const item = LIST_ITEM.exec(lines[i++]) as RegExpExecArray;
    const within = item[1].length + item[2].length + item[3].length;
    let words = item[4];

    while (i < lines.length && depth(lines[i]) >= 2 && lines[i].trim() && !ITEM_BLOCK.test(lines[i])) {
      words += ` ${ lines[i++].trim() }`;
    }
    const under: string[] = [];
    let fenced = false;

    while (i < lines.length) {
      const line = lines[i];
      // Past blank lines, what is indented is still the item's.
      const next = fenced ? line : lines.slice(i).find((l) => l.trim());

      if (!fenced && (next === undefined || depth(next) < indent + 2)) {
        break;
      }
      if (/^\s*```/.test(line)) {
        fenced = !fenced;
      }
      under.push(line.slice(Math.min(depth(line), within)));
      i++;
    }
    items.push(`<li>${ inline(words) }${ under.length ? renderMarkdown(under.join('\n')) : '' }</li>`);
    // Blank lines between two items of one list are not its end.
    let ahead = i;

    while (ahead < lines.length && !lines[ahead].trim()) {
      ahead++;
    }
    if (ahead < lines.length && sibling(lines[ahead])) {
      i = ahead;
    }
  }
  const tag = ordered ? 'ol' : 'ul';
  const start = ordered && Number.parseInt(first[2], 10) !== 1 ? ` start="${ Number.parseInt(first[2], 10) }"` : '';

  return { html: `<${ tag }${ start }>${ items.join('') }</${ tag }>`, next: i };
}

/**
 * Markdown to HTML: paragraphs, headings, fenced code, lists, tables, blockquotes, inline code,
 * bold, italics and links. What claude writes in a reply; anything else stays as text.
 */
export function renderMarkdown(text: string): string {
  const lines = (text || '').replace(/\r/g, '').split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const fence = /^\s*```(\w*)/.exec(line);

    if (fence) {
      const code: string[] = [];

      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        code.push(lines[i++]);
      }
      i++;
      out.push(`<pre${ copyAttr(code.join('\n')) }><code class="hljs${ fence[1] ? ` lang-${ escapeHtml(fence[1]) }` : '' }">${ highlight(code.join('\n'), fence[1] || '') }</code></pre>`);
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);

    if (heading) {
      const level = Math.min(6, heading[1].length + 2);

      out.push(`<h${ level }>${ inline(heading[2]) }</h${ level }>`);
      i++;
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const list = renderList(lines, i);

      out.push(list.html);
      i = list.next;
      continue;
    }

    if (isTableStart(lines, i)) {
      const header = tableCells(line);
      // A cell's alignment comes from where the colons sit in the delimiter row.
      const aligns = tableCells(lines[i + 1]).map((c) => {
        const left = c.startsWith(':');
        const right = c.endsWith(':');

        return left && right ? 'center' : right ? 'right' : left ? 'left' : '';
      });

      i += 2;
      const rows: string[][] = [];

      // Body rows run until a line without a pipe (a blank line or the next block).
      while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^\s*```/.test(lines[i])) {
        rows.push(tableCells(lines[i++]));
      }

      const align = (idx: number) => (aligns[idx] ? ` style="text-align:${ aligns[idx] }"` : '');
      const head = header.map((c, idx) => `<th${ align(idx) }>${ inline(c) }</th>`).join('');
      const body = rows.map((r) => `<tr>${ header.map((_, idx) => `<td${ align(idx) }>${ inline(r[idx] || '') }</td>`).join('') }</tr>`).join('');

      // Wrapped so a wide table scrolls in its own box rather than widening the chat panel.
      out.push(`<div class="mc-chat__table-wrap"><table><thead><tr>${ head }</tr></thead><tbody>${ body }</tbody></table></div>`);
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];

      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      }
      out.push(`<blockquote${ copyAttr(quote.join('\n')) }>${ renderMarkdown(quote.join('\n')) }</blockquote>`);
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    const para: string[] = [];

    while (i < lines.length && lines[i].trim() && !/^\s*```/.test(lines[i]) && !/^(#{1,6})\s+/.test(lines[i]) && !LIST_ITEM.test(lines[i]) && !/^\s*>\s?/.test(lines[i]) && !isTableStart(lines, i)) {
      para.push(lines[i++]);
    }
    out.push(`<p>${ inline(para.join('\n')).replace(/\n/g, '<br>') }</p>`);
  }

  return out.join('\n');
}

// ── What the pane is asking, read off its last lines ────────────────────────────────────────

export interface PaneOption {
  key: string;
  label: string;
  selected: boolean;
}

export interface PaneDialog {
  kind: 'options' | 'yes-no' | 'login' | 'code' | 'text';
  /** The lines above the choices: the question. */
  prompt: string;
  options: PaneOption[];
  /** The login URL, when the pane is showing one. */
  url: string;
}

export interface PaneState {
  /** claude is working (its status line says "esc to interrupt"). */
  busy: boolean;
  /** The prompt is up and empty: claude is waiting to be told something. */
  idle: boolean;
  /** Something is being asked that is not a free-text prompt. */
  dialog: PaneDialog | null;
  /** Claude exited to a shell, or has not started. */
  gone: boolean;
  /** The status line's own words, when it has some ("Brewing for 12s"). */
  status: string;
}

const FURNITURE = /^[\s─╌═┃│┌┐└┘╭╮╰╯▔▁]+$/;

function clean(line: string): string {
  return line.replace(/[│┃]/g, ' ').replace(/\s+$/, '');
}

/**
 * The pane's state from its last lines.
 *
 * Claude Code's UI is regular enough to read: a numbered list with `❯` on the current choice
 * is a question; `(y/n)` is a confirmation; an oauth URL is a login; "esc to interrupt" means
 * it is working; a bare `❯` on the input row means it is listening.
 */
export function readPane(text: string): PaneState {
  const raw = text.replace(/\r/g, '').split('\n');
  const lines = raw.map(clean);
  // Without the fullscreen renderer's one-column margin, which made every line "indented" below,
  // so no list ever ended and a numbered list above a dialog joined its options.
  const tail = unmargin(lines.slice(-40));
  const all = tail.join('\n');
  // Working: the status line says so, or a spinner line is up that has not said "done".
  const spinner = tail.filter((l) => /^\s*[✻✽✶✳⏳·]\s*\S/.test(l) && /(ing|ed)\b.*\d+s/.test(l)).pop() || '';
  const busy = /esc to interrupt|Interrupt ·|tokens · esc|⏳|Thinking…|Working…/i.test(all) || (!!spinner && !/· done|done /.test(spinner));
  const gone = /\[claude exited|\$ $|# $/.test(tail.slice(-3).join('\n')) && !busy;
  const statusMatch = /^\s*[✻✽✶✳·]\s*(\S.*?)(?:\s+·\s+esc to interrupt.*)?$/m.exec(all);
  const status = statusMatch ? statusMatch[1].replace(/\s+/g, ' ').slice(0, 80) : '';

  // A login flow: the URL is what matters, and whether a code is being asked for.
  const url = /(https:\/\/(?:claude\.com|claude\.ai|console\.anthropic\.com)\/[^\s]*oauth[^\s]*)/i.exec(all.replace(/\n(?=\S)/g, ''))?.[1] || '';

  if (url || /Paste code here/i.test(all)) {
    return {
      busy: false, idle: false, gone: false, status, dialog: {
        kind: /Paste code here/i.test(all) ? 'code' : 'login', prompt: 'Claude needs you to sign in.', options: [], url,
      },
    };
  }

  // Numbered choices, consecutive, the current one marked with ❯.
  const options: PaneOption[] = [];
  let start = -1;

  for (let i = 0; i < tail.length; i++) {
    const m = /^\s*(❯|›|>)?\s*(\d{1,2})\.\s+(\S.*)$/.exec(tail[i]);

    if (m) {
      if (start < 0 || options.length === 0) {
        start = i;
        options.length = 0;
      }
      options.push({ key: m[2], label: m[3].replace(/\s{2,}.*$/, '').trim(), selected: !!m[1] });
    } else if (options.length && tail[i].trim() && !FURNITURE.test(tail[i]) && !/^\s+\S/.test(tail[i])) {
      // A non-empty, non-indented line after the list ends it - unless it is the input row.
      if (/^\s*❯\s*$/.test(tail[i]) || /shift\+tab|esc to|for shortcuts/i.test(tail[i])) {
        break;
      }
      start = -1;
      options.length = 0;
    }
  }

  if (options.length >= 2 && start >= 0) {
    const prompt = tail.slice(Math.max(0, start - 6), start).filter((l) => l.trim() && !FURNITURE.test(l)).join('\n').trim();

    return {
      busy: false, idle: false, gone: false, status, dialog: {
        kind: 'options', prompt, options, url: '',
      },
    };
  }

  /*
   * The same question written along one line with colons, which is a shape of its own.
   *
   * The loop above wants `1. Label` on a line each, with a `❯` on the current one. Claude Code
   * also asks this way - `1: Bad    2: Fine   3: Good   0: Dismiss`, all on one row, under a
   * `●` heading - and the session survey is the one everybody meets. Undetected, it is not a
   * dialog, so nothing draws it and nothing can answer it; the pane sits there eating every
   * message typed at it and the chat says only "not recorded". Escape does not clear it. Its
   * own number does, which is exactly what a dialog is for.
   *
   * Deliberately strict, because a numbered colon is also how prose writes a time or a ratio.
   * Two pairs at least, and once they are taken out the line has to be nothing but whitespace -
   * so "1: Bad 2: Fine" is a dialog and "it took 1:30 and then 2:15" is not.
   */
  const ROW = /\b(\d{1,2}):\s+([^\s](?:[^\s]|\s(?!\s))*)/g;

  for (const line of tail.slice(-6).reverse()) {
    const pairs = [...line.matchAll(ROW)];

    if (pairs.length < 2 || line.replace(ROW, '').trim()) {
      continue;
    }
    const at = tail.lastIndexOf(line);
    const prompt = tail.slice(Math.max(0, at - 5), at).filter((l) => l.trim() && !FURNITURE.test(l)).join('\n').trim();

    return {
      busy: false, idle: false, gone: false, status, dialog: {
        kind:    'options',
        prompt:  prompt || 'Claude is asking something.',
        options: pairs.map((pair) => ({ key: pair[1], label: pair[2].trim(), selected: false })),
        url:     '',
      },
    };
  }

  if (/\((y\/n|Y\/n|y\/N)\)|\[y\/n\]|\[Y\/n\]/i.test(tail.slice(-6).join('\n'))) {
    const prompt = tail.slice(-6).filter((l) => l.trim() && !FURNITURE.test(l)).join('\n').trim();

    return {
      busy: false, idle: false, gone: false, status, dialog: {
        kind: 'yes-no', prompt, options: [{ key: 'y', label: 'Yes', selected: false }, { key: 'n', label: 'No', selected: false }], url: '',
      },
    };
  }

  const idle = !busy && /^\s*[❯>]\s*$/m.test(tail.slice(-8).join('\n'));

  return {
    busy, idle, gone, status, dialog: null,
  };
}

/** Claude Code's project directory name for a working directory: `/workspace/dashboard` is `-workspace-dashboard`. */
export function projectKey(cwd: string): string {
  return cwd.replace(/[/.]/g, '-');
}

// ── Paths in what was said, as things to open ───────────────────────────────────────────────

export {
  mediaKind, isPastedShot, linkPaths, appLinkPressed,
} from './chat-links.mjs';
import { linkPaths } from './chat-links.mjs';

/**
 * What goes into a media placeholder once its thumbnail has been read, for every host that draws
 * a log: the drawer's ChatPane and the bar's and the cards' ChatTurns. `data` is a data URL, or
 * `missing` / `large` from `thumbFor`, or `broken` for one whose bytes did not draw (thumbInto).
 *
 * A picture that cannot be drawn says its name: an empty chip, or a broken image with no alt, left a hole in the
 * sentence the path was in ("Look at   please.", M=2's C8 finding).
 */
export function thumbHtml(path: string, kind: string, data: string): string {
  const name = escapeHtml(path.split('/').pop() || path);

  if (kind === 'video') {
    return '<span class="mc-chat__chip" title="Open the recording">&#9654;</span>';
  }
  if (data === 'missing') {
    return `<span class="mc-chat__chip mc-chat__chip--missing" title="Not in the workspace: ${ escapeHtml(path) }">&#10005; ${ name }</span>`;
  }
  if (data === 'large') {
    return `<span class="mc-chat__chip" title="Open ${ escapeHtml(path) }">&#128444; ${ name }</span>`;
  }
  if (data === 'broken') {
    return `<span class="mc-chat__chip" title="Not a picture this page can draw: ${ escapeHtml(path) }">&#128444; ${ name }</span>`;
  }

  return `<img class="mc-chat__thumb" src="${ escapeHtml(data) }" alt="${ name }" title="Open ${ escapeHtml(path) }">`;
}

/**
 * Fill a media placeholder with its thumbnail, and its name in place of it if the bytes do not draw (a file named .png
 * that is not one): both hosts that draw a log hydrate through this, so neither leaves a hole.
 */
export function thumbInto(box: HTMLElement, path: string, kind: string, data: string): void {
  box.innerHTML = thumbHtml(path, kind, data);
  box.querySelector('img')?.addEventListener('error', () => {
    box.innerHTML = thumbHtml(path, kind, 'broken');
  }, { once: true });
}

/** A paste long enough that the input box folded it is worth folding here too. */
const FOLD_LINES = 6;
const FOLD_CHARS = 320;

/**
 * Plain text (a person's message) as HTML: escaped, line breaks kept, paths clickable.
 *
 * Pasted blocks are drawn as blocks. A short one reads as part of the sentence, because that
 * is how it was written - a path, a URL, an error dropped mid-thought - and pulling it out
 * into furniture would say something about it that is not true. A long one is folded, the way
 * the input box folded it when it was pasted: what the person saw when they sent it was
 * `[Pasted text #1 +40 lines]`, and a log that spells the forty lines out is not the message,
 * it is the attachment wearing the message's clothes. <details> rather than a handler, so a
 * message in the log opens without the view knowing anything about it.
 */
export function renderPlain(text: string, parts?: PromptPart[]): string {
  const plain = (t: string) => linkPaths(escapeHtml(t).replace(/\n/g, '<br>'));

  return (parts || splitPasted(text)).map((part) => {
    const lines = part.text.split('\n').length;

    if (part.kind !== 'paste' || (lines < FOLD_LINES && part.text.length < FOLD_CHARS)) {
      return plain(part.text);
    }

    /*
     * One element per line, so a wrap can be told from a newline.
     *
     * A pasted line is often one very long line - a prompt, a stack trace, a summary written as
     * a paragraph - and it ran off the right edge of a chat that draws these `pre` with
     * `white-space: pre`. Wrapping it is the easy half. The hard half is that a wrapped
     * line and two real lines then look identical, which for pasted text is a change of meaning.
     *
     * CSS cannot mark a soft wrap: there is no selector for "where the browser broke this", and
     * `text-indent` hangs the first line of a *block*, not of each line inside one. So each
     * physical line becomes its own block and gets the hanging indent, and a continuation is
     * the only thing that ever appears indented. See `.mc-chat__ln`.
     */
    const body = part.text.split('\n').map((line) => `<span class="mc-chat__ln">${ escapeHtml(line) || '&#8203;' }</span>`).join('');

    return `<details class="mc-chat__paste"><summary>Pasted text · ${ lines } line${ lines === 1 ? '' : 's' }</summary><pre>${ body }</pre></details>`;
  }).join('');
}

// ── Subagents: the conversations a conversation started ─────────────────────────────────────

export interface ChatAgent {
  id: string;
  description: string;
}

/**
 * The subagents this conversation launched, from its Agent tool calls: the tool's own answer
 * names the agent's id, and the transcript of each is a file of its own beside the session's
 * (`<session>/subagents/agent-<id>.jsonl`), read the same way as the main one.
 */
export function agentsFrom(messages: ChatMessage[]): ChatAgent[] {
  const out: ChatAgent[] = [];

  for (const m of messages) {
    for (const t of m.tools) {
      if (t.name !== 'Agent' && t.name !== 'Task') {
        continue;
      }
      const id = /agentId:\s*([0-9a-f]{8,})/i.exec(t.result || '')?.[1];

      if (id && !out.some((a) => a.id === id)) {
        const input = (t.input || {}) as Record<string, unknown>;

        out.push({ id, description: String(input.description || input.prompt || id).slice(0, 60) });
      }
    }
  }

  return out;
}
