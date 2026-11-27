/**
 * The wire between a pane and the chat view.
 *
 * Everything the view needs about a conversation - which transcript, how long it is, the bytes
 * since the last read, each subagent's last line, the hook's state file, whether claude is
 * running, and the terminal itself - arrives as one string: the output of one script run in the
 * pod. There is no second channel, so the pieces have to be framed inside that string, and this
 * is the frame.
 *
 * It was `@@DATA` ... `@@ENDDATA`, found with `indexOf`, and the bug in that is the thing being
 * framed: a transcript is a record of a conversation, and a conversation about this code quotes
 * the markers. One `@@ENDDATA` anywhere in the last megabyte of transcript ended the block early,
 * so the view silently lost everything after it - and the conversations most likely to hit it are
 * the ones held while working on the chat view, which is exactly where it would be noticed and
 * blamed on something else.
 *
 * So every marker carries a nonce the caller makes fresh for each read. The transcript was
 * written before the nonce existed and cannot contain it; an older nonce quoted in the transcript
 * belongs to no live frame and is inert. The parsing is here, in one place, with the script that
 * writes it (chat-conversation.ts) naming the same markers from `markers()`.
 *
 * Plain JavaScript and no imports, so `node --test` loads it directly - see tests/chat-frames.test.mjs.
 */

/** A fresh token for one read: lowercase alphanumeric, so it is safe in a shell word and a regex. */
export function frameNonce() {
  const bytes = new Uint8Array(8);

  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
}

/**
 * The marker for one frame, as both halves write it.
 *
 * The script interpolates `$N` for the nonce rather than the value, so the markers in the script
 * read the way they do here; `markers(nonce)` is what the parser matches.
 */
export function markers(nonce) {
  const tag = (name) => `@@${ name }-${ nonce }`;

  return {
    file:   tag('FILE'),
    size:   tag('SIZE'),
    from:   tag('FROM'),
    data:   tag('DATA'),
    endData: tag('ENDDATA'),
    back:   tag('BACK'),
    endBack: tag('ENDBACK'),
    ssize:  tag('SSIZE'),
    sdata:  tag('SDATA'),
    endSData: tag('ENDSDATA'),
    tail:   tag('TAIL'),
    endTails: tag('ENDTAILS'),
    // The subagents as rows, which agents-api adds after the script's read (subagents.mjs).
    subagents: tag('SUBAGENTS'),
    endSubagents: tag('ENDSUBAGENTS'),
    hook:   tag('HOOK'),
    endHook: tag('ENDHOOK'),
    // ── agy (agy implementer, 2026-11-26) ──
    agy:    tag('AGY'),
    endAgy: tag('ENDAGY'),
    // ── end agy ──
    alive:  tag('ALIVE'),
    pane:   tag('PANE'),
    noPane: tag('NOPANE'),
  };
}

/** The text between an opening marker's line and its closing marker, or null when absent. */
function between(out, open, close) {
  const at = out.indexOf(`${ open }\n`);

  if (at < 0) {
    return null;
  }
  const from = at + open.length + 1;
  const end = out.indexOf(`\n${ close }`, from);

  return end < from ? null : out.slice(from, end);
}

/** The number on a `@@SIZE-<nonce> 1234` line, or null when the line is not there. */
function number(out, marker) {
  const found = new RegExp(`${ marker } (\\d+)`).exec(out);

  return found ? Number(found[1]) : null;
}

/** The same, for the fields where an absent line and a zero mean the same thing. */
function value(out, marker) {
  return number(out, marker) ?? 0;
}

/**
 * One read, taken apart.
 *
 * Every field says what the read found, and an absent frame is distinguishable from an empty one:
 * `data` and `sdata` are null when the script wrote no block at all (nothing new to send), and
 * `hook` is undefined when there was no state file or it was caught half-written - the caller
 * keeps what it had - against null for a file that is there and empty.
 */
/**
 * Whether a read came back framed at all.
 *
 * The pane marker, because it is the one the script always writes: there may be no transcript
 * yet, no subagents and no hook file, but the script always says whether the pane is there. So
 * its absence means the script did not run to the end rather than that the conversation is
 * empty - which is the difference between "nothing has happened" and "this answer is not an
 * answer", and the two look identical once parsed.
 *
 * Used by the chat to decide whether the pod's HTTP read can be trusted: same script, same
 * markers, so an answer without them is an environment that cannot run it.
 *
 * @param {string} out The read's stdout.
 * @param {string} nonce The token that read was made with.
 * @returns {boolean}
 */
export function isFramed(out, nonce) {
  return typeof out === 'string' && out.includes(`${ markers(nonce).pane }`);
}

export function readFrames(out, nonce) {
  const m = markers(nonce);
  const paneAt = out.indexOf(`${ m.pane }\n`);
  const paneText = paneAt >= 0 ? out.slice(paneAt + m.pane.length + 1) : '';
  const attached = paneAt >= 0 && !paneText.includes(m.noPane);
  const fileLine = new RegExp(`${ m.file }(.*)`).exec(out);

  let hook;

  const hookText = between(out, m.hook, m.endHook);

  if (hookText !== null) {
    const raw = hookText.trim();

    if (!raw) {
      hook = null;
    } else {
      try {
        hook = JSON.parse(raw);
      } catch { /* half-written; the next read gets a whole one */ }
    }
  }

  // undefined from an agents-api that does not send them, or a block caught short; the page then
  // makes its own rows from the tails (chat-conversation.ts).
  let subagents;
  const subagentText = between(out, m.subagents, m.endSubagents);

  if (subagentText !== null) {
    try {
      const parsed = JSON.parse(subagentText.trim());

      subagents = Array.isArray(parsed?.rows) ? { rows: parsed.rows, turnAt: String(parsed.turnAt || '') } : undefined;
    } catch { /* cut short; the next read has a whole one */ }
  }

  // ── agy: status (agy implementer, 2026-11-26) ──
  // agy's `title` status, `<pane>.agy.json` (agy-state.mjs, agyStatusOf's shape): undefined when the
  // read carried no block (claude, or a seed before it) or caught it half-written, null when empty.
  let agy;
  const agyText = between(out, m.agy, m.endAgy);

  if (agyText !== null) {
    try {
      agy = agyText.trim() ? JSON.parse(agyText.trim()) : null;
    } catch { /* half-written; the next read gets a whole one */ }
  }
  // ── end agy ──

  return {
    file:  fileLine ? fileLine[1].trim() : '',
    size:  value(out, m.size),
    // Which byte the forward read started at, which is where the view's history begins. null when
    // this read carried no transcript at all; 0 means the whole of it is held and there is no
    // earlier page to ask for.
    from:  number(out, m.from),
    data:  between(out, m.data, m.endData),
    // An earlier page, asked for by hand: the bytes before the view's first line. See spliceEarlier.
    back:  between(out, m.back, m.endBack),
    ssize: value(out, m.ssize),
    sdata: between(out, m.sdata, m.endSData),
    tails: readTails(out, m),
    subagents,
    hook,
    agy,
    // Before the pane's own text, so a terminal showing the word cannot claim claude is running.
    alive: attached && out.slice(0, paneAt).includes(m.alive),
    attached,
    // A pane that is not there has no text; the sentinel is the script's answer, not a terminal.
    pane:  attached ? paneText : '',
  };
}

/**
 * Whether a read's bytes join what the view holds, and whether the view starts again first.
 *
 * Every read is a delta: the bytes from the offset the reader asked from (`off`) to the size the
 * read found. A poll asks from the offset the view holds, so the two always agreed and this was
 * one comparison inside the chat. A push does not ask (step A5c): agents-api follows the
 * transcript from where it last sent, and the view checks each frame against what it holds. A
 * frame from anywhere else - one already in flight when the view moved, or one from before a
 * reconnect - is not added, which is what keeps a line from being drawn twice or a gap from
 * opening, and the view asks to be read from its own offset again.
 *
 * `restart` is a different transcript (the id file moved to a new session: a `/clear`, a resume)
 * or one shorter than the view holds: the view empties itself, and only a read from 0 can fill it.
 * `size` null is a read that said nothing about the size, which a subagent's read does when its
 * file is not there: that is not a shorter file.
 *
 * @param {{ file?: string, offset: number }} held What the view holds: which transcript, and how far in.
 * @param {{ file?: string, size: number|null, off: number }} read What the read found, and where it was asked from.
 * @returns {{ restart: boolean, use: boolean }}
 */
export function readSpan(held, read) {
  const restart = (read.file ?? '') !== (held.file ?? '') || (read.size !== null && read.size < held.offset);

  return { restart, use: Number(read.off) === (restart ? 0 : held.offset) };
}

/**
 * Each subagent's last line: `@@TAIL-<nonce> <id> <mtime> [name]` and then the line itself.
 *
 * Returned raw, because what is made of it - the tool summary, the first line, the 140 characters
 * - is the list's business and not the wire's.
 *
 * Everything after the mtime is the subagent's name, which only agy sends: it records what a
 * subagent is for in a file of its own, where claude names it in the call that started it and
 * the transcript already has it. claude's lines end at the mtime and come back with `name: ''`.
 */
function readTails(out, m) {
  const at = out.indexOf(`${ m.tail } `);
  const end = out.indexOf(m.endTails);

  if (at < 0 || end < at) {
    return [];
  }

  return out.slice(at, end).split(`${ m.tail } `).slice(1).map((chunk) => {
    const [head, ...rest] = chunk.split('\n');
    const [id, mtime, ...name] = head.trim().split(/\s+/);

    return {
      id: id || '', at: Number(mtime) || 0, name: name.join(' '), raw: rest.join('\n').trim(),
    };
  }).filter(({ id }) => id);
}


/**
 * An earlier page of transcript, joined onto the front of the lines already held.
 *
 * The first read of a long transcript takes only its last megabyte, because the whole of one
 * does not arrive through a single exec. That made everything before it unreachable: a
 * conversation that has run for a day opened on its last hour with no way back. Paging back is
 * reading the megabyte before `start` - and the whole of the difficulty is the seam.
 *
 * A read cut at a byte lands mid-line at both ends. The held set's first line is the tail of a
 * line whose head is at the end of this page, so the two are joined here rather than both being
 * dropped; and this page's own first line is a tail in the same way, left partial for the page
 * before it to complete. parseTranscript drops a line it cannot parse, so a partial line at the
 * front costs the view nothing until the page that heals it arrives.
 *
 * Returns the new lines; `from` becomes the caller's new start.
 */
export function spliceEarlier(held, chunk, from) {
  const parts = chunk.split('\n');
  // The last piece has no newline after it: it is the head of the line the held set starts with.
  const head = parts.pop() ?? '';
  const first = held.length ? head + held[0] : head;
  const earlier = from > 0 ? parts : parts.filter((l) => l.trim());

  return [...earlier, first, ...held.slice(1)].filter((l) => l.trim());
}
