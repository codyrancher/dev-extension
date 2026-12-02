/**
 * The Assistant's feed as the page draws it (spec step 2a): dev-api's messages (GET /assistant,
 * dev-api/assistant-messages.mjs) with the person's marks - seen, dismissed - in sections, and the Assistant button's
 * badge. The marks are the inbox's (`prefs.inbox`, inbox-state.mjs), keyed `ai:<message key>` and kept at the
 * message's `fp`, so a message that changes is news again.
 *
 * Sections: Needs you (an agent asking, someone waiting, open), Today, Earlier. The badge counts what is open and
 * pressing until it is resolved or dismissed - as the bell counts Needs you - red with an agent asking, amber with
 * someone waiting, else the unseen news, neutral; it pulses while anything is unseen. Pure, for
 * tests/assistant-feed.test.mjs.
 */

const DAY = 86_400_000;
const PRESSING = ['asking', 'needs'];

/** The mark a message is kept by, in the inbox's map. */
export function markKey(message) {
  return `ai:${ message?.key || '' }`;
}

/** A message's mark, if it is at this message's fingerprint (an older mark is about something it no longer says). */
function markOf(message, marks) {
  const mark = marks?.[markKey(message)];

  return mark && String(mark.fp) === String(message.fp ?? '') ? mark : null;
}

/**
 * `{ sections, shown, badge }`: the messages not dismissed, each with `unseen`, in sections - `now` (pressing and
 * open), `today` (the rest of the last day), `earlier` - and the badge `{ count, tone, pulse }`.
 */
export function feedOf(messages = [], marks = {}, now = Date.now()) {
  const shown = (messages || []).map((m) => {
    const mark = markOf(m, marks);

    return { ...m, unseen: !mark?.seen, dismissed: !!mark?.dismissed && !m.live };
  }).filter((m) => !m.dismissed);
  const open = (m) => !m.resolvedAt && PRESSING.includes(m.level);
  const recent = (m) => now - (Date.parse(m.updatedAt || m.at || '') || now) < DAY;
  // An ask's picks (step 2b) have a section of their own, under what needs the person: the answer they asked for.
  const picked = (m) => m.kind === 'suggestion' && !m.resolvedAt;
  const sections = [
    { id: 'now', title: 'Needs you', items: shown.filter(open) },
    { id: 'suggested', title: 'Suggested work', items: shown.filter(picked) },
    { id: 'today', title: 'Today', items: shown.filter((m) => !open(m) && !picked(m) && recent(m)) },
    { id: 'earlier', title: 'Earlier', items: shown.filter((m) => !open(m) && !picked(m) && !recent(m)) },
  ].filter((s) => s.items.length);
  const pressing = shown.filter(open);
  const unseenNews = shown.filter((m) => !open(m) && !m.resolvedAt && m.unseen);
  const count = pressing.length || unseenNews.length;
  let tone = 'neutral';

  if (pressing.some((m) => m.level === 'asking')) {
    tone = 'error';
  } else if (pressing.length) {
    tone = 'attention';
  }

  return {
    sections,
    shown,
    badge: { count, tone, pulse: shown.some((m) => m.unseen && !m.resolvedAt) },
  };
}

/** What a message's own button does, by kind: answer an agent, watch a run, open the pull request. */
export function actionsOf(message) {
  const out = [];

  if (message?.resolvedAt) {
    return out;
  }
  if (message?.kind === 'agent-asking' || (message?.conversation && message?.level === 'asking')) {
    out.push({ id: 'open-conversation', label: 'Answer', primary: true });
  } else if (message?.kind === 'automation-run' && message?.conversation) {
    out.push({ id: 'open-conversation', label: message.state === 'done' || message.state === 'failed' ? 'Read the run' : 'Watch', primary: message.level === 'needs' });
  }
  if (message?.kind === 'automation-run') {
    out.push({ id: 'automations', label: 'Automations' });
  }
  if (message?.url) {
    out.push({ id: 'open-url', label: message.kind === 'review-requested' ? 'Open the pull request' : 'Open on GitHub', primary: message.kind === 'review-requested', external: true });
  }

  return out;
}

/** "3 min ago", "2 h ago", "yesterday", for a message's time. */
export function agoOf(at, now = Date.now()) {
  const ms = now - (Date.parse(at || '') || now);
  const min = Math.round(ms / 60_000);

  if (min < 1) {
    return 'just now';
  }
  if (min < 60) {
    return `${ min } min ago`;
  }
  const h = Math.round(min / 60);

  if (h < 24) {
    return `${ h } h ago`;
  }

  return h < 48 ? 'yesterday' : `${ Math.round(h / 24) } days ago`;
}
