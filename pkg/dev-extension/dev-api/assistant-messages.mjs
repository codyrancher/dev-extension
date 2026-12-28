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
 * document (`<store>/.assistant/messages.json`; one per person since multi-user P2.9, in their artifacts folder) and
 * calls these.
 */

import { conversationLabel } from '../conversation-id.mjs';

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

// `owner` since multi-user P2.9: each person has a feed of their own, and every message in it names them.
const FIELDS = ['fp', 'kind', 'level', 'title', 'text', 'why', 'url', 'subject', 'source', 'conversation', 'workspace', 'state', 'result', 'picks', 'followups', 'owner'];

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

/** The document without the message of this key: what it was about came to nothing. `{ doc, changed }`. */
export function dropMessage(doc, key) {
  const messages = doc.messages.filter((m) => m.key !== key);

  return { doc: { messages }, changed: messages.length < doc.messages.length };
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

/**
 * What an asking row calls its chat: the name its tab shows, else its workspace's (a machine workspace's or a pod
 * workspace's), and never its id, which says nothing to the person (machines review 10042: "m-proj-a-8"). A `title`
 * that is only what the id says (agents-api's `8` for an unnamed `m-proj-a-8`) is no name either.
 */
function askingName(c) {
  const title = String(c.tabTitle || '').trim() || String(c.title || '').trim();
  const named = title && title !== conversationLabel(String(c.id || '')) ? title : '';

  return named || String(c.machineWorkspace || c.workspace || '') || 'Conversation';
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
      title:        `${ askingName(c) } is asking you`,
      text:         String(q.header || 'It is waiting for your answer.'),
      why:          options.length ? `Options: ${ options.join(' · ') }` : 'Stopped until you answer',
      conversation: String(c.id),
      workspace:    String(c.workspace || ''),
      // A machine chat's (designs/machines/spec.md C11): where Answer opens it, its machine workspace's page.
      ...(c.machineWorkspace ? { machineWorkspace: String(c.machineWorkspace) } : {}),
      at:           c.changedAt || undefined,
      updatedAt:    c.changedAt || undefined,
      live:         true,
    };
  });
}

/**
 * A kept message as it is true now. One of a run that has not started was kept with the run's state alone: while `runOf`'s
 * run waits for room it says so, with its place in `line`. Null for one whose run then did not run, which 0.3.1070 kept.
 */
function messageNow(m, runOf) {
  const run = m.kind === 'automation-run' && ['requested', 'starting'].includes(m.state) ? runOf(m) : null;

  if (run?.state === 'skipped') {
    return null;
  }

  return run?.line ? { ...m, title: `${ m.source.name }${ m.subject?.ref ? ` on ${ m.subject.ref }` : '' } is waiting for room`, line: run.line } : m;
}

/**
 * What GET /assistant answers: the kept messages that still live, and the agents asking now, the most pressing first
 * then the newest. A run whose own conversation is the one asking is one message, raised to Asking, not two. `runOf` is
 * a message's run, with its `line` while it waits.
 */
export function assistantAnswer(doc, conversations = [], now = Date.now(), runOf = () => null) {
  const kept = trimMessages(assistantDoc(doc), now).messages.map((m) => messageNow(m, runOf)).filter(Boolean);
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

// ── Suggested work (spec step 2b): an ask's picks, posted by its agent ────────────────────────────────────

/** At most this many picks in one answer, and follow-ups after them. */
export const SUGGESTION_PICKS = 5;
export const SUGGESTION_FOLLOWUPS = 3;

const REF = /^[\w.-]+\/[\w.-]+#\d+$/;
const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * An ask's answer as the agent posts it (POST /assistant/messages, from the agent pod: ANSWER_FORMAT tells it how),
 * checked: `{ message }`, or `{ error }` saying what is wrong. One message per ask's conversation, so a follow-up's new
 * picks replace the last; an Idea, never louder (the agent cannot make its own answer a Needs you). Each pick a
 * reference (owner/repo#n), its title, why, effort and the card's next step - words only: what a pick's button does is
 * the Workbench card's own, never the agent's.
 */
export function suggestionMessage(body = {}, conversation = '') {
  const id = line(conversation || body.conversation, 120);
  const picks = (Array.isArray(body.picks) ? body.picks : []).slice(0, SUGGESTION_PICKS).map((p) => ({
    ref:    line(p?.ref, 120),
    title:  line(p?.title, 200),
    why:    line(p?.why, 300),
    effort: line(p?.effort, 60),
    next:   line(p?.next, 60),
  })).filter((p) => REF.test(p.ref));

  if (!id) {
    return { error: 'conversation is the asking conversation\'s id ($MC_SESSION), in the query or the body' };
  }
  if (!picks.length && !line(body.plan, 10)) {
    return { error: 'picks is a list of { ref: "owner/repo#n", title, why, effort, next }, at least one, or a plan' };
  }
  const followups = (Array.isArray(body.followups) ? body.followups : []).map((f) => line(f, 160)).filter(Boolean).slice(0, SUGGESTION_FOLLOWUPS);

  return {
    message: {
      key:          `ask:${ id }`,
      fp:           JSON.stringify(picks.map((p) => p.ref)) + line(body.plan, 80),
      kind:         'suggestion',
      level:        'idea',
      title:        line(body.ask, 200) || 'Suggested work',
      text:         line(body.plan, 400),
      why:          picks.length ? `${ picks.length } pick${ picks.length === 1 ? '' : 's' } from your ask` : 'Your ask',
      conversation: id,
      picks:        picks.map((p) => ({ ...p, url: `https://github.com/${ p.ref.replace('#', '/issues/') }` })),
      followups,
      source:       { type: 'ask', conversation: id },
    },
  };
}

/** The daily limit on the Assistant's asks: the runs started and what they cost, enforced where a conversation is made. */
export const ASSISTANT_CAP = { runs: 20, dollars: 5 };

/** What a run whose cost is not known yet counts as, toward the dollars. */
export const UNKNOWN_RUN_COST = 0.5;

/**
 * Whether one more ask may start today: `{ ok, why, runs, spent }`. `runs` are today's asks' conversations
 * (`{ cost }`, null while not known), each unknown cost counted as UNKNOWN_RUN_COST, so a burst of asks cannot outrun
 * the dollars before their costs are in.
 */
export function assistantCapVerdict(runs = [], cap = ASSISTANT_CAP) {
  const spent = (runs || []).reduce((n, r) => n + (r?.cost !== null && r?.cost !== undefined && Number.isFinite(Number(r.cost)) ? Number(r.cost) : UNKNOWN_RUN_COST), 0);
  const count = (runs || []).length;

  if (count >= cap.runs) {
    return { ok: false, why: `Today's ${ cap.runs } asks are made; the limit starts again tomorrow (UTC).`, runs: count, spent };
  }
  if (spent >= cap.dollars) {
    return { ok: false, why: `Today's asks have cost about $${ spent.toFixed(2) }, at the $${ cap.dollars } limit; it starts again tomorrow (UTC).`, runs: count, spent };
  }

  return { ok: true, why: '', runs: count, spent };
}
