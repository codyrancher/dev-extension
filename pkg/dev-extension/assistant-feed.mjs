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

import { ROOM_RUN, roomInLine } from './room-words.mjs';
import { agoSpaced } from './time-format.mjs';

const DAY = 86_400_000;
const PRESSING = ['asking', 'needs'];
/** The board's sections that are not the person's to move now: someone else's, an agent's at work or in line, snoozed. */
export const HELD_SECTIONS = ['theirs', 'moving', 'in-line', 'snoozed'];

// ── Quiet repeats (quiet-runs spec v2, 2026-12-09) ─────────────────────────────────────────────────────────────
// Today was 76 rows of `workspace-costs`, burying everything else. Routine messages from one source on one day can show as
// one row, or not at all, by the source's mode: the person's, saved in `focus.feedModes` (prefs-patch.mjs), else the
// default, which is One row a day for a source that posts more than FEED_FEW routine messages on a day of the last week.

/** A source's modes: every message its own row, one row a day, or only what needs the person. */
export const FEED_MODES = ['each', 'day', 'quiet'];
export const FEED_MODE_SAY = { each: 'Show each', day: 'One row a day', quiet: 'Only what needs me' };

/** More routine messages than this from one source on one day, and the source starts as One row a day. */
export const FEED_FEW = 5;

/** Where the person's modes are kept, by source key (prefs-patch.mjs). */
export const FEED_MODES_PREF = 'focus.feedModes';

/** A run's states before it ends: it is not routine until it has finished (quiet-runs review, 4). */
const RUN_UNDER_WAY = ['requested', 'starting', 'running', 'waiting'];
const GITHUB_REF = /^[\w.-]+\/[\w.-]+#\d+$/;

/**
 * Where a message comes from, as the person can quiet it: one automation, one agent conversation, or one pull request or
 * issue - `{ key, kind, name }` - or null for one that has none.
 */
export function sourceOf(m = {}) {
  if (m.source?.type === 'automation' && m.source.name) {
    return { key: `automation:${ m.source.name }`, kind: 'automation', name: String(m.source.name) };
  }
  const conversation = m.conversation || m.source?.conversation;

  if (conversation) {
    return { key: `conversation:${ conversation }`, kind: 'conversation', name: String(m.kind === 'agent-asking' ? String(m.title || '').replace(/ is asking you$/, '') : m.title || conversation) };
  }
  const ref = String(m.subject?.ref || '');

  return GITHUB_REF.test(ref) ? { key: `ref:${ ref.toLowerCase() }`, kind: 'ref', name: shortRef(ref) } : null;
}

/**
 * Whether a message is routine - finished or informational - so its source's mode may fold or quiet it. A failure, a
 * run still under way, an agent asking, a review request and anything that needs the person never is.
 */
export function routineOf(m = {}) {
  return m.level === 'fyi' && m.state !== 'failed' && !RUN_UNDER_WAY.includes(m.state) && !m.live && !['review-requested', 'agent-asking'].includes(m.kind);
}

/** The person's local day a message is of, `2026-12-09`. */
export function dayOf(at) {
  const d = new Date(Date.parse(at || '') || 0);

  return `${ d.getFullYear() }-${ String(d.getMonth() + 1).padStart(2, '0') }-${ String(d.getDate()).padStart(2, '0') }`;
}

/**
 * The first of the last seven local days, today the seventh: "the last week" is whole days, as a folded row's day is,
 * so a source's default does not change in the middle of an afternoon (quiet-runs review, 5).
 */
export function weekStartOf(now = Date.now()) {
  const first = new Date(now);

  first.setDate(first.getDate() - 6);

  return dayOf(first.toISOString());
}

/** A routine message of the last week's source, else null. */
function weekSourceOf(m, from) {
  return routineOf(m) && dayOf(m.updatedAt || m.at) >= from ? sourceOf(m) : null;
}

/** The sources that start as One row a day: more than FEED_FEW routine messages on one day of the last week. */
export function feedDefaults(messages = [], now = Date.now()) {
  const perDay = new Map();
  const from = weekStartOf(now);

  for (const m of messages || []) {
    const source = weekSourceOf(m, from);

    if (source) {
      const at = `${ source.key }|${ dayOf(m.updatedAt || m.at) }`;

      perDay.set(at, (perDay.get(at) || 0) + 1);
    }
  }
  const out = {};

  for (const [at, n] of perDay) {
    if (n > FEED_FEW) {
      out[at.slice(0, at.lastIndexOf('|'))] = 'day';
    }
  }

  return out;
}

/** The person's modes as their preferences hold them (`focus.feedModes`), anything that is not a mode left out. */
export function feedModesOf(prefs = {}) {
  const kept = prefs?.focus?.feedModes;

  return kept && typeof kept === 'object' ? Object.fromEntries(Object.entries(kept).filter(([, mode]) => FEED_MODES.includes(mode))) : {};
}

/** The preference operations that save a source's mode, or put it back to its default (`mode` ''). */
export function feedModeOps(key, mode) {
  const path = `${ FEED_MODES_PREF }.${ key }`;

  return FEED_MODES.includes(mode) ? [{ op: 'set', path, value: mode }] : [{ op: 'delete', path }];
}

/**
 * A refused save of a mode, said where it was chosen (quiet-runs review, 3): "Couldn't save this: <reason>". A service
 * that does not know the field yet is said so; any other refusal by its first clause.
 */
export function feedSaveSay(error) {
  const words = String(error?.message || error || '').replace(/^ops\[\d+\]: /, '');
  const reason = /is not a preference/.test(words) ? 'the Workbench service does not know this setting yet' : words.split(/: | \(/)[0].trim() || 'no answer';

  return `Couldn't save this: ${ reason.length > 80 ? `${ reason.slice(0, 79).trimEnd() }…` : reason }`;
}

/** A source's mode: the person's, else its default, else Show each. */
export function feedModeOf(key, modes = {}, defaults = {}) {
  return FEED_MODES.includes(modes?.[key]) ? modes[key] : defaults?.[key] || 'each';
}

/**
 * The Feed list (the dock's menu): every source with a routine message in the last week, and every one the person set,
 * the busiest first - `{ key, kind, name, mode, default, saved, week }`, `saved` when the mode is the person's rather than the
 * default, `week` its routine messages in the last week.
 */
export function feedSources(messages = [], modes = {}, now = Date.now()) {
  const defaults = feedDefaults(messages, now);
  const found = new Map();
  const from = weekStartOf(now);

  for (const m of messages || []) {
    const source = weekSourceOf(m, from);

    if (source) {
      const was = found.get(source.key) || { ...source, week: 0 };

      found.set(source.key, { ...was, week: was.week + 1 });
    }
  }
  for (const key of Object.keys(modes || {})) {
    if (FEED_MODES.includes(modes[key]) && !found.has(key)) {
      const [kind, ...rest] = key.split(':');

      found.set(key, {
        key, kind, name: kind === 'ref' ? shortRef(rest.join(':')) : rest.join(':'), week: 0,
      });
    }
  }

  return [...found.values()]
    .map((s) => ({
      ...s, mode: feedModeOf(s.key, modes, defaults), default: defaults[s.key] || 'each', saved: FEED_MODES.includes(modes?.[s.key]),
    }))
    .sort((a, b) => (b.week - a.week) || a.name.localeCompare(b.name));
}

/**
 * A source's modes as a menu (UiMenu items) - on a row's menu and in the Feed list alike: what it is about, then the
 * three, the one in force named so to a screen reader and the default marked. A choice's id is `mode:<mode>`.
 */
export function feedModeMenu(feed) {
  if (!feed?.key) {
    return [];
  }

  return [
    { id: 'source', caption: `From ${ feed.name }` },
    ...FEED_MODES.map((mode) => ({
      id:        `mode:${ mode }`,
      label:     FEED_MODE_SAY[mode],
      note:      mode === (feed.default || 'each') ? 'default' : '',
      ariaLabel: `${ FEED_MODE_SAY[mode] }${ mode === feed.mode ? ', in use' : '' }${ mode === (feed.default || 'each') ? ', the default' : '' }`,
      testid:    `assistant-mode-${ mode }`,
    })),
  ];
}

/** "today", "yesterday", or the day's date ("Mon, Dec 7"), for a day of dayOf. */
export function daySay(day, now = Date.now()) {
  const today = dayOf(new Date(now).toISOString());
  const yesterday = new Date(now);

  yesterday.setDate(yesterday.getDate() - 1);
  if (day === today) {
    return 'today';
  }
  if (day === dayOf(yesterday.toISOString())) {
    return 'yesterday';
  }
  const [y, mo, d] = day.split('-').map(Number);

  return `on ${ new Date(y, mo - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) }`;
}

/** What a folded row says it came to last: a run's result to its first clause ("lte-live $450.88"), else its words. */
export function lastSay(m = {}) {
  const result = String(m.result || '').split(/ \(|, |\. |\.$/)[0].trim().replace(/^(\S+): /, '$1 ');
  const words = result || faceOf(m).note || faceOf(m).title || '';

  return words.length > 60 ? `${ words.slice(0, 59).trimEnd() }…` : words;
}

/**
 * Today's and Earlier's rows with their sources' modes applied: a source in Only what needs me loses its routine rows, and
 * one in One row a day has its routine rows of each day folded into one (`group`: `{ source, day, items }`, newest
 * first), placed where its newest would be. A day with one message keeps it as it is. Each routine row with a source
 * carries it as `feed` (its mode and default), for the row's menu. `{ rows, hidden }`.
 */
function feedModesApplied(items, feedOfRow, now) {
  const hidden = [];
  const groups = new Map();
  const rows = [];

  for (const m of items) {
    m.feed = feedOfRow(m);
    const mode = m.feed?.mode;

    if (mode === 'quiet') {
      hidden.push(m);
    } else if (mode === 'day') {
      const at = `${ sourceOf(m).key }|${ dayOf(m.updatedAt || m.at) }|${ m.resolvedAt ? 'done' : '' }`;

      if (!groups.has(at)) {
        groups.set(at, []);
        rows.push(at);
      }
      groups.get(at).push(m);
    } else {
      rows.push(m);
    }
  }

  return {
    hidden,
    rows: rows.map((row) => {
      if (typeof row !== 'string') {
        return row;
      }
      const members = groups.get(row);
      const newest = members[0];

      return members.length === 1 ? newest : {
        ...newest,
        key:    `group:${ row }`,
        fp:     `${ members.length }|${ newest.key }@${ newest.fp }`,
        unseen: members.some((m) => m.unseen),
        group:  {
          source: sourceOf(newest), day: daySay(dayOf(newest.updatedAt || newest.at), now), items: members,
        },
      };
    }),
  };
}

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
 * `{ sections, shown, badge, waiting }`: the messages not dismissed, each with `unseen`, in sections - `now` (pressing
 * and open), `today` (the rest of the last day), `earlier` - and the badge `{ count, tone, pulse }`. A message held
 * out of Needs you carries the board's section it waits in (`held`). While the board's answer is on its way
 * (`waiting`), a message whose place or button is its card's is not placed yet: `waiting` counts them. `modes` are the
 * person's by source (FEED_MODES_PREF): what a source's mode does not show is not in `shown` either, and a folded row
 * (`group`) counts once in the badge. With `feed` false the panel has no feed to read them in (someone without an agent
 * of their own), so the badge counts nothing and does not pulse (design review W4).
 */
export function feedOf(messages = [], marks = {}, now = Date.now(), {
  sectionOf = /** @type {(ref: string) => string} */ (() => ''), waiting = false, modes = {}, feed = true,
} = {}) {
  // A message about a card: its button and its place are the board's (assistant-cards-brief spec v1, 1 and 5); an ask's
  // picks take their cards' buttons too.
  const carded = (m) => !m.resolvedAt && m.level !== 'asking' && (!!m.subject?.ref || (m.kind === 'suggestion' && !!(m.picks || []).length));
  const marked = (messages || []).map((m) => {
    const mark = markOf(m, marks);

    return { ...m, unseen: !mark?.seen, dismissed: !!mark?.dismissed && !m.live };
  }).filter((m) => !m.dismissed);
  const shown = marked.filter((m) => !waiting || !carded(m));
  // A message whose card the board has outside the person's turn (`sectionOf`, by its reference) waits in Today or
  // Earlier, and is back in Needs you when the card is (assistant-cards-brief spec v1, 5). An agent asking is answered,
  // and a failure is said where it is seen whatever its card is doing (review round 1, 7).
  const failed = (m) => m.state === 'failed';
  const heldIn = (m) => (m.level !== 'asking' && !failed(m) && m.subject?.ref && HELD_SECTIONS.includes(sectionOf(m.subject.ref)) ? sectionOf(m.subject.ref) : '');
  const held = (m) => !!heldIn(m);
  const open = (m) => !m.resolvedAt && PRESSING.includes(m.level) && !held(m);

  for (const m of shown) {
    if (!m.resolvedAt && PRESSING.includes(m.level) && held(m)) {
      m.held = heldIn(m);
    }
  }
  const recent = (m) => now - (Date.parse(m.updatedAt || m.at || '') || now) < DAY;
  // An ask's picks (step 2b) have a section of their own, under what needs the person: the answer they asked for.
  const picked = (m) => m.kind === 'suggestion' && !m.resolvedAt;
  // An automation's run on what a Needs you item is about is said on that item (round 2: the same pull request was a
  // Review card and a Today row under one title, and Review could start a second agent beside the automation's).
  const refOf = (m) => String(m.subject?.ref || '').toLowerCase();
  // Held or not: a run stays under the message it is about wherever that message is (review round 1, 7).
  const run = (m) => m.kind === 'automation-run';
  const hosts = shown.filter((m) => (open(m) || m.held) && refOf(m));
  // The message itself is the host before a run about the same thing.
  const byRef = new Map([...hosts.filter(run), ...hosts.filter((m) => !run(m))].map((m) => [refOf(m), m]));
  const folded = new Set();

  for (const m of shown) {
    const host = !open(m) && !m.resolvedAt && run(m) && byRef.get(refOf(m));

    if (host && host !== m) {
      host.alongside = [...(host.alongside || []), {
        key: m.key, automation: m.source?.name || '', state: m.state || '', conversation: m.conversation || '', workspace: m.workspace || '', ...(m.line ? { line: m.line } : {}),
      }];
      folded.add(m.key);
    }
  }
  const rest = (m) => !open(m) && !picked(m) && !folded.has(m.key);
  // Each source's mode on Today and Earlier (quiet-runs spec v2): routine rows folded a day to a row, or not shown.
  const defaults = feedDefaults(messages, now);
  // A routine row's source and its mode (`feed`), for the row's menu: `{ key, kind, name, mode, default }`.
  const feedOfRow = (m) => {
    const source = routineOf(m) && sourceOf(m);

    return source ? { ...source, mode: feedModeOf(source.key, modes, defaults), default: defaults[source.key] || 'each' } : null;
  };
  const { rows, hidden } = feedModesApplied(shown.filter(rest), feedOfRow, now);
  // The runs said on a Needs you item follow their sources' modes as Today's rows do (quiet-runs review, 1): a day's
  // finished runs one line, or none. The item itself, a failure above all, is not routine and always shows.
  const messageOf = new Map(shown.map((m) => [m.key, m]));
  const lineOf = new Map();

  for (const host of new Set(byRef.values())) {
    if ((host.alongside || []).length) {
      const said = new Map(host.alongside.map((a) => [a.key, a]));
      const lines = feedModesApplied(host.alongside.map((a) => messageOf.get(a.key)), feedOfRow, now);

      hidden.push(...lines.hidden);
      // Its own key: the same source's Today row of that day is another row.
      host.alongside = lines.rows.map((r) => (r.group ? {
        key: `${ host.key }/${ r.key }`, automation: r.group.source.name, state: 'done', count: r.group.items.length, day: r.group.day, same: r.group.source.name === host.source?.name,
      } : said.get(r.key)));
      lines.rows.filter((r) => r.group).forEach((r) => r.group.items.forEach((m) => lineOf.set(m.key, `${ host.key }/${ r.key }`)));
    }
  }
  const quiet = new Set(hidden.map((m) => m.key));
  const visible = shown.filter((m) => !quiet.has(m.key));
  // Needs you and the picks are cards; Today and Earlier are one row each (`compact`), and Earlier starts folded. Done is
  // not news: a resolved one goes to Earlier whatever its age (round 2).
  const sections = [
    { id: 'now', title: 'Needs you', items: shown.filter(open) },
    { id: 'suggested', title: 'Picks for you', items: shown.filter(picked) },
    { id: 'today', title: 'Today', compact: true, items: rows.filter((m) => recent(m) && !m.resolvedAt) },
    { id: 'earlier', title: 'Earlier', compact: true, items: rows.filter((m) => !recent(m) || m.resolvedAt) },
  ].filter((s) => s.items.length);
  const pressing = shown.filter(open);
  // A folded row is one piece of news however many messages it holds.
  const rowOf = new Map([...lineOf, ...rows.filter((r) => r.group).flatMap((r) => r.group.items.map((m) => [m.key, r.key]))]);
  const unseenNews = new Set(visible.filter((m) => !open(m) && !m.resolvedAt && m.unseen).map((m) => rowOf.get(m.key) || m.key));
  const count = pressing.length || unseenNews.size;
  let tone = 'neutral';

  if (pressing.some((m) => m.level === 'asking')) {
    tone = 'error';
  } else if (pressing.length) {
    tone = 'attention';
  }

  return {
    sections,
    shown:   visible,
    badge:   feed ? { count, tone, pulse: visible.some((m) => m.unseen && !m.resolvedAt) } : { count: 0, tone: 'neutral', pulse: false },
    waiting: marked.length - shown.length,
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
  // A folded row opens its source: the automation's runs, the conversation, or the pull request as its newest would.
  const source = message?.group?.source;

  if (source?.kind === 'automation') {
    return [{ id: 'open-runs', label: 'See its runs', automation: source.name }];
  }
  if (source?.kind === 'conversation') {
    return [{ id: 'open-conversation', label: 'Open the conversation' }];
  }
  if (message?.kind === 'agent-asking' || (message?.conversation && (message?.level === 'asking' || message?.state === 'waiting'))) {
    out.push({ id: 'open-conversation', label: 'Answer', primary: true });
  } else if (message?.kind === 'automation-run' && message?.conversation) {
    out.push({ id: 'open-conversation', label: message.state === 'done' || message.state === 'failed' ? 'Read the run' : 'Watch', primary: message.level === 'needs' });
  } else if (message?.kind === 'review-requested' && message?.url) {
    out.push({
      id: 'open-url', label: 'Open the pull request', primary: true, external: true, ref: message.subject?.ref || '',
    });
  } else if (message?.url && GITHUB_REF.test(String(message.subject?.ref || '')) && /^https?:\/\//.test(message.url)) {
    out.push({ id: 'open-url', label: 'Open on GitHub', external: true });
  } else if (sourceOf(message)?.kind === 'automation') {
    // Nothing on GitHub (a cost update's workspace): its one button is its source's (quiet-runs spec v2, 5).
    out.push({ id: 'open-runs', label: 'See its runs', automation: sourceOf(message).name });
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

/** Where a run that waits in line stands (`line`, room-words.mjs), inside a sentence: "waiting for room, 2nd in line". */
const runWaits = (line) => `${ ROOM_RUN.toLowerCase() }, ${ roomInLine(line, { inside: true }) }`;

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

  // A folded row (quiet-runs spec v2, 1): "workspace-costs", then "ran 74 times today · last: lte-live $320.17".
  if (m.group) {
    const n = m.group.items.length;
    const newest = m.group.items[0];
    const many = m.group.source.kind === 'automation' ? `ran ${ n } times` : `${ n } updates`;

    return {
      title: m.group.source.kind === 'ref' ? faceOf(newest).title : m.group.source.name, lead: `${ many } ${ m.group.day } · last: ${ lastSay(newest) }`, automation: '', ref: '', url: '', note: '',
    };
  }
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
      lead:       asking ? 'asking you' : m.line ? runWaits(m.line) : (RUN_SAY[m.state] || m.state || ''),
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
 * runs, its place while it waits for room, finished or failed and Read the run after (round 3: a finished run read "is
 * on it · finished"). `running` is one that is on the item or will be: a start beside it asks first.
 */
export function alongsideSay(a = {}) {
  const name = a.automation ? `Your ${ a.automation } automation` : 'Your automation';

  // A day's finished runs in one line (quiet-runs review, 1): "and 216 finished runs today" under the item it ran for.
  if (a.count) {
    return { words: a.same ? `and ${ a.count } finished runs ${ a.day }` : `${ name } finished ${ a.count } times ${ a.day }`, action: 'See its runs' };
  }
  if (a.state === 'done') {
    return { words: `${ name } finished`, action: 'Read the run' };
  }
  if (a.state === 'failed') {
    return { words: `${ name } failed`, action: 'Read the run' };
  }

  return { words: `${ name } is ${ a.line ? runWaits(a.line) : 'on it' }`, action: 'Watch', running: true };
}

/** A message done elsewhere, in its line: "done, you reviewed it". */
export function resolvedSay(m = {}) {
  const why = String(m.resolvedWhy || 'handled elsewhere');

  return `done, ${ why[0].toLowerCase() }${ why.slice(1) }`;
}

/** A row's state glyph (UiListRow `state`) for Today and Earlier: done, failed, running, in line, or none. */
export function rowStateOf(m = {}) {
  if (m.resolvedAt || m.state === 'done') {
    return 'ok';
  }
  if (m.state === 'failed') {
    return 'error';
  }

  if (m.line) {
    return 'idle';
  }

  return ['requested', 'starting', 'running'].includes(m.state) ? 'running' : '';
}

/** "3 min ago", "2 h ago", "yesterday", for a message's time. */
export function agoOf(at, now = Date.now()) {
  return agoSpaced(at, now, { yesterday: true });
}
