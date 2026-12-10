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
 * open), `today` (the rest of the last day), `earlier` - and the badge `{ count, tone, pulse }`. With `feed` false the
 * panel has no feed to read them in (someone without an agent of their own), so the badge counts nothing and does not
 * pulse (design review W4).
 */
export function feedOf(messages = [], marks = {}, now = Date.now(), { feed = true } = {}) {
  const shown = (messages || []).map((m) => {
    const mark = markOf(m, marks);

    return { ...m, unseen: !mark?.seen, dismissed: !!mark?.dismissed && !m.live };
  }).filter((m) => !m.dismissed);
  const open = (m) => !m.resolvedAt && PRESSING.includes(m.level);
  const recent = (m) => now - (Date.parse(m.updatedAt || m.at || '') || now) < DAY;
  // An ask's picks (step 2b) have a section of their own, under what needs the person: the answer they asked for.
  const picked = (m) => m.kind === 'suggestion' && !m.resolvedAt;
  // An automation's run on what a Needs you item is about is said on that item (round 2: the same pull request was a
  // Review card and a Today row under one title, and Review could start a second agent beside the automation's).
  const refOf = (m) => String(m.subject?.ref || '').toLowerCase();
  const byRef = new Map(shown.filter(open).filter(refOf).map((m) => [refOf(m), m]));
  const folded = new Set();

  for (const m of shown) {
    const host = !open(m) && !m.resolvedAt && m.kind === 'automation-run' && byRef.get(refOf(m));

    if (host && host !== m) {
      host.alongside = [...(host.alongside || []), {
        key: m.key, automation: m.source?.name || '', state: m.state || '', conversation: m.conversation || '', workspace: m.workspace || '',
      }];
      folded.add(m.key);
    }
  }
  const rest = (m) => !open(m) && !picked(m) && !folded.has(m.key);
  // Needs you and the picks are cards; Today and Earlier are one row each (`compact`), and Earlier starts folded. Done is
  // not news: a resolved one goes to Earlier whatever its age (round 2).
  const sections = [
    { id: 'now', title: 'Needs you', items: shown.filter(open) },
    { id: 'suggested', title: 'Picks for you', items: shown.filter(picked) },
    { id: 'today', title: 'Today', compact: true, items: shown.filter((m) => rest(m) && recent(m) && !m.resolvedAt) },
    { id: 'earlier', title: 'Earlier', compact: true, items: shown.filter((m) => rest(m) && (!recent(m) || m.resolvedAt)) },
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
    badge: feed ? { count, tone, pulse: shown.some((m) => m.unseen && !m.resolvedAt) } : { count: 0, tone: 'neutral', pulse: false },
  };
}

/**
 * What a message's own button does, by kind: answer an agent (or a run waiting on the person), watch or read a run,
 * open the pull request - which the dock swaps for the Workbench card's own button when it has that card (`ref`).
 * One button a message; the automation's page is its name in the meta line (faceOf), GitHub its reference there.
 */
export function actionsOf(message) {
  const out = [];

  if (message?.resolvedAt) {
    return out;
  }
  if (message?.kind === 'agent-asking' || (message?.conversation && (message?.level === 'asking' || message?.state === 'waiting'))) {
    out.push({ id: 'open-conversation', label: 'Answer', primary: true });
  } else if (message?.kind === 'automation-run' && message?.conversation) {
    out.push({ id: 'open-conversation', label: message.state === 'done' || message.state === 'failed' ? 'Read the run' : 'Watch', primary: message.level === 'needs' });
  } else if (message?.kind === 'review-requested' && message?.url) {
    out.push({
      id: 'open-url', label: 'Open the pull request', primary: true, external: true, ref: message.subject?.ref || '',
    });
  } else if (message?.url) {
    out.push({ id: 'open-url', label: 'Open on GitHub', external: true });
  }

  return out;
}

/** `rancher/dashboard#20015` as a line has room for it: `dashboard#20015`. */
export function shortRef(ref) {
  return String(ref || '').replace(/^[^/#\s]+\//, '');
}

export const RUN_SAY = {
  requested: 'about to start', starting: 'starting', running: 'running', waiting: 'waiting on you', done: 'finished', failed: 'failed',
};

/**
 * A message as the feed draws it (design round 1, 2026-12-02): the words the person knows it by first - the pull
 * request's or the issue's title, the agent's question, their own ask - and the rest in one muted line:
 * `{ title, lead, automation, ref, url, note }`. `lead` says who or what and where it stands ("octo-reviewer asked for
 * your review", "Your fix-when-assigned automation · waiting on you"), `automation` is the automation's name (the
 * line's link to its page), `ref` and `url` the issue or pull request, `note` a second line (the options an agent
 * offers, a run's result, a plan). dev-api's own title is the fallback, so a message of a kind this does not know
 * reads as before.
 */
export function faceOf(m = {}) {
  const ref = m.subject?.ref || '';
  const face = {
    title: m.title || '', lead: m.why || '', automation: '', ref, url: m.url || '', note: m.text || '',
  };

  if (m.kind === 'review-requested') {
    const who = /^(.+) asked you by name$/.exec(m.why || '')?.[1];

    return {
      ...face, title: m.text || m.title || '', lead: who ? `${ who } asked for your review` : 'Your review was asked for', note: '',
    };
  }
  if (m.kind === 'automation-run') {
    const asking = m.level === 'asking';

    return {
      ...face,
      title:      m.text || m.title || '',
      lead:       asking ? 'asking you' : (RUN_SAY[m.state] || m.state || ''),
      automation: m.source?.name || '',
      note:       asking ? m.why || '' : m.result || '',
    };
  }
  if (m.kind === 'agent-asking') {
    const options = /^Options: (.+)$/.exec(m.why || '')?.[1];

    // Round 2: "Review dashboard#19994 is asking you" read as an order to review it; the conversation is named as one.
    return {
      ...face, title: m.text || m.title || '', lead: `Your agent in “${ String(m.title || '').replace(/ is asking you$/, '') }”`, note: options ? `Its choices: ${ options }` : '',
    };
  }

  return face;
}

/**
 * What a pick's press did, said in its place: "Fix started." for Start fix, "Review started." for Start the review
 * (round 3: the first word after Start made "The started."), else the button by name - always where to follow it.
 */
export function pressedSay(label) {
  const words = String(label || '').trim();
  const what = /^Start (?:the |a |an )?(\S+)/i.exec(words)?.[1];

  return what ? `${ what[0].toUpperCase() }${ what.slice(1) } started. Follow it on its Workbench card.` : `Pressed “${ words }”. Follow it on its Workbench card.`;
}

/**
 * An automation's run said on the item it is about (feedOf `alongside`), by how it stands: on it and Watch while it
 * runs, finished or failed and Read the run after (round 3: a finished run read "is on it · finished").
 */
export function alongsideSay(a = {}) {
  const name = a.automation ? `Your ${ a.automation } automation` : 'Your automation';

  if (a.state === 'done') {
    return { words: `${ name } finished`, action: 'Read the run' };
  }
  if (a.state === 'failed') {
    return { words: `${ name } failed`, action: 'Read the run' };
  }

  return { words: `${ name } is on it`, action: 'Watch', running: true };
}

/** A message done elsewhere, in its line: "done, you reviewed it". */
export function resolvedSay(m = {}) {
  const why = String(m.resolvedWhy || 'handled elsewhere');

  return `done, ${ why[0].toLowerCase() }${ why.slice(1) }`;
}

/** A row's state glyph (UiListRow `state`) for Today and Earlier: done, failed, running, or none. */
export function rowStateOf(m = {}) {
  if (m.resolvedAt || m.state === 'done') {
    return 'ok';
  }
  if (m.state === 'failed') {
    return 'error';
  }

  return ['requested', 'starting', 'running'].includes(m.state) ? 'running' : '';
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
