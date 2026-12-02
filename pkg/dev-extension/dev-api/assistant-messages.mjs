/**
 * The Assistant's messages (spec step 2a, 2026-12-02; documentation/dev-extension/assistant/spec.md in the
 * interrupt-duty repo): what is said to the person in the Assistant's feed, each about one thing, with why. The
 * person, that day: "if the AI wants to talk to us, how would that happen? ... we want the AI to always constantly try
 * to get our attention with tasks we need to check, if a new review come or a new issue started on automation."
 *
 * "The feed is always on; the agent is not": these are written by dev-api's own code, for nothing - a review asked of
 * the person (the events poll), an automation's run (as it starts, waits and ends), an agent stopped on a question
 * (the conversations document, read live). No agent runs to say any of it.
 *
 * Each message has a `key` - what it is about, one message per key, a repeat updating it in place - and a `fp`, which
 * says when it is news again (a new request, a run that moved). Levels: `asking` (an agent is stopped on the person),
 * `needs` (someone waits on them), `fyi`, `idea`. Pure, for tests/assistant-messages.test.mjs: server.mjs keeps the
 * document (`<store>/.assistant/messages.json`) and calls these.
 */

export const ASSISTANT_LEVELS = ['asking', 'needs', 'fyi', 'idea'];

const RANK = Object.fromEntries(ASSISTANT_LEVELS.map((l, i) => [l, i]));
const DAY = 86_400_000;

/** How many messages are kept, the newest. */
export const ASSISTANT_KEEP = 300;

/** How long a message lives after it last changed, by level; a resolved one, two days. */
export const ASSISTANT_TTL = {
  asking: 14 * DAY, needs: 14 * DAY, fyi: 14 * DAY, idea: 2 * DAY,
};
const RESOLVED_TTL = 2 * DAY;

/** A stored document, or an empty one. */
export function assistantDoc(raw) {
  return raw && typeof raw === 'object' && Array.isArray(raw.messages) ? { messages: raw.messages } : { messages: [] };
}

/** A short id for a key: what a page marks a message by. */
export function messageId(key) {
  let h = 5381;

  for (const ch of String(key)) {
    h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  }

  return `m${ h.toString(36) }`;
}

const FIELDS = ['fp', 'kind', 'level', 'title', 'text', 'why', 'url', 'subject', 'source', 'conversation', 'workspace', 'state', 'result'];

/**
 * The document with one message put in by its key: new, or the one there changed (a new `fp` makes it news again and
 * undoes a resolve). `{ doc, changed }`; `changed` false when nothing it says moved.
 */
export function upsertMessage(doc, message, now = Date.now()) {
  const key = String(message?.key || '');

  if (!key) {
    return { doc, changed: false };
  }
  const at = new Date(now).toISOString();
  const was = doc.messages.find((m) => m.key === key);

  if (was && FIELDS.every((f) => JSON.stringify(was[f] ?? null) === JSON.stringify(message[f] ?? null))) {
    return { doc, changed: false };
  }
  const next = {
    ...(was || {}),
    ...Object.fromEntries(FIELDS.filter((f) => message[f] !== undefined).map((f) => [f, message[f]])),
    id:        messageId(key),
    key,
    level:     ASSISTANT_LEVELS.includes(message.level) ? message.level : 'fyi',
    at:        was?.at || message.at || at,
    updatedAt: at,
  };

  if (was && was.fp !== next.fp) {
    delete next.resolvedAt;
    delete next.resolvedWhy;
  }

  return { doc: { messages: [next, ...doc.messages.filter((m) => m.key !== key)] }, changed: true };
}

/** The document with the messages `test` picks marked resolved (done elsewhere), and why; `{ doc, changed }`. */
export function resolveMessages(doc, test, why, now = Date.now()) {
  let changed = false;
  const messages = doc.messages.map((m) => {
    if (m.resolvedAt || !test(m)) {
      return m;
    }
    changed = true;

    return { ...m, resolvedAt: new Date(now).toISOString(), resolvedWhy: String(why || '') };
  });

  return { doc: changed ? { messages } : doc, changed };
}

/** The document without what has lived its time, and at most ASSISTANT_KEEP, the newest. */
export function trimMessages(doc, now = Date.now()) {
  const alive = doc.messages.filter((m) => {
    const since = Date.parse(m.resolvedAt || m.updatedAt || m.at || '') || now;

    return now - since < (m.resolvedAt ? RESOLVED_TTL : ASSISTANT_TTL[m.level] || ASSISTANT_TTL.fyi);
  });

  return { messages: alive.slice(0, ASSISTANT_KEEP) };
}

/**
 * A review asked of the person (automation-events.mjs `pr.review-requested`: their own `user-review-requested`
 * search, so by name, never a team's), as a Needs you message about the pull request. A request again after a push
 * is a new `fp`: news again.
 */
export function reviewRequestMessage(event) {
  const ref = String(event?.subject || '');
  const who = String(event?.actor || '').trim();

  return {
    key:     ref,
    fp:      `rr|${ event?.key || event?.at || '' }`,
    kind:    'review-requested',
    level:   'needs',
    title:   `Review requested · ${ ref }`,
    text:    String(event?.title || ''),
    why:     who ? `${ who } asked you by name` : 'You were asked by name',
    url:     String(event?.url || ''),
    subject: { ref, type: 'pr' },
    source:  { type: 'event', name: String(event?.name || ''), id: String(event?.id || '') },
    at:      event?.at || undefined,
  };
}

/** Whether an event is the person's review request answered or gone: their own review, or the pull request ended. */
export function reviewRequestDone(event) {
  const name = String(event?.name || '');

  return (name === 'pr.reviewed' && !!event?.payload?.self) || name === 'pr.merged' || name === 'pr.closed';
}

const RUN_WORDS = {
  requested: 'is about to start', starting: 'is starting', running: 'started', waiting: 'is waiting on you', done: 'finished', failed: 'failed',
};

/**
 * An automation's run, as it moves (server.mjs updateAutoRun): one message per run, updated in place. It waits on the
 * person (an agent stopped on a question) or failed: Needs you; otherwise news.
 */
export function runMessage(run) {
  const subject = String(run?.event?.subject || '');
  const state = String(run?.state || '');
  const trigger = String(run?.trigger || '');
  const done = state === 'done' || state === 'failed';

  return {
    key:          `run:${ run?.automation }:${ run?.id }`,
    fp:           state,
    kind:         'automation-run',
    level:        state === 'waiting' || state === 'failed' ? 'needs' : 'fyi',
    title:        `${ run?.automation } ${ RUN_WORDS[state] || state }${ subject ? ` on ${ subject }` : '' }`,
    text:         String(run?.event?.title || ''),
    why:          trigger === 'event' ? `Your automation, on ${ run?.event?.name || 'an event' }` : trigger === 'cron' ? 'Your automation, on its schedule' : 'Your automation, run by hand',
    url:          String(run?.event?.url || ''),
    subject:      subject ? { ref: subject, type: '' } : null,
    source:       { type: 'automation', name: String(run?.automation || ''), run: String(run?.id || '') },
    conversation: String(run?.conversation || ''),
    workspace:    String(run?.event?.workspace || ''),
    state,
    result:       done ? String(run?.result || run?.note || '').slice(0, 300) : '',
  };
}

/** An agent stopped on a question (the conversations document's rows at `input` with a question), as Asking. */
export function askingMessages(conversations = []) {
  return (conversations || []).filter((c) => c?.state === 'input' && c?.question).map((c) => {
    const q = c.question || {};
    const options = Array.isArray(q.options) ? q.options.filter(Boolean).slice(0, 4) : [];

    return {
      key:          `conv:${ c.id }`,
      id:           messageId(`conv:${ c.id }`),
      fp:           String(c.changedAt || q.header || ''),
      kind:         'agent-asking',
      level:        'asking',
      title:        `${ c.title || c.id } is asking you`,
      text:         String(q.header || 'It is waiting for your answer.'),
      why:          options.length ? `Options: ${ options.join(' · ') }` : 'Stopped until you answer',
      conversation: String(c.id),
      workspace:    String(c.workspace || ''),
      at:           c.changedAt || undefined,
      updatedAt:    c.changedAt || undefined,
      live:         true,
    };
  });
}

/**
 * What GET /assistant answers: the kept messages that still live, and the agents asking now, the most pressing first
 * then the newest. A run whose own conversation is the one asking is one message, raised to Asking, not two.
 */
export function assistantAnswer(doc, conversations = [], now = Date.now()) {
  const kept = trimMessages(assistantDoc(doc), now).messages;
  const asking = askingMessages(conversations);
  const askingBy = new Map(asking.map((m) => [m.conversation, m]));
  const raised = kept.map((m) => (m.conversation && askingBy.has(m.conversation) && !m.resolvedAt
    ? {
      ...m, level: 'asking', why: askingBy.get(m.conversation).text, fp: `${ m.fp }|asking|${ askingBy.get(m.conversation).fp }`, updatedAt: askingBy.get(m.conversation).updatedAt || m.updatedAt,
    }
    : m));
  const inRuns = new Set(raised.filter((m) => m.conversation && askingBy.has(m.conversation)).map((m) => m.conversation));
  const messages = [...asking.filter((m) => !inRuns.has(m.conversation)), ...raised]
    .sort((a, b) => (Number(!!a.resolvedAt) - Number(!!b.resolvedAt)) || ((RANK[a.level] ?? 9) - (RANK[b.level] ?? 9)) || String(b.updatedAt || b.at || '').localeCompare(String(a.updatedAt || a.at || '')));

  return { messages, at: new Date(now).toISOString() };
}
