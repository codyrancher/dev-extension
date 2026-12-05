// The pull request view's Conversation tab as one walk through what needs the person (the person, 2026-12-05: "Findings
// should really just be what we see instead of conversations"). Every thread is drawn whole, in the order it was said,
// with the person's staged items (the agent's findings and the replies drafted for them) where they will land, what
// others said since the person's last review marked new, and one box per thing that needs them.
//
// Pure, for the node tests: the view composes the cards (workspace-rail.ts `threads` and `findingsItem`), these work out
// which need the person and what each box says, and FindingsSection draws them.
import { isBot } from '../../stage-derive.mjs';

const ms = (iso) => Date.parse(iso || '') || 0;
const lower = (s) => String(s || '').toLowerCase();

/**
 * Each message someone other than the person posted after `since` (their last submitted review) marked `isNew`, and the
 * card's `newCount`. Nothing is new when the person has never reviewed (`since` empty), and nothing of theirs or still
 * pending ever is. Copies: the cards' drafts stay the same objects, so a mark made on one card shows on every other.
 */
export function markNew(cards = [], { since = '', viewer = '' } = {}) {
  const from = ms(since);
  const me = lower(viewer);

  return cards.map((c) => {
    let newCount = 0;
    const thread = (c.thread || []).map((m) => {
      const isNew = !!from && !m.pending && !!m.who && lower(m.who) !== me && ms(m.at) > from;

      newCount += isNew ? 1 : 0;

      return !!m.isNew === isNew ? m : { ...m, isNew };
    });

    return { ...c, thread, newCount };
  });
}

/** The one key a thread is landed on and spied by: `t:<card id>` (a review's card is `t:review-<id>`). */
export function threadKey(card = {}) {
  return card.local ? `l:${ card.id }` : `t:${ card.id }`;
}

/**
 * Why a thread needs the person, or '' when it needs nothing: `staged` (a reply drafted into it), `new` (someone else
 * spoke after their last review), `asks` (the agent's discussion under it asks them something), `pending` (a reply of
 * theirs is in an unsubmitted review on GitHub), `reply` (their own pull request, and somebody else spoke last). A
 * bot's thread never needs them.
 */
export function threadNeed(card = {}, ctx = {}) {
  const { viewer = '', own = false, states = {}, marks = {}, viewerLast = 0 } = ctx;
  const me = lower(viewer);
  const messages = card.thread || [];
  const first = messages[0] || {};
  const posted = messages.filter((m) => !m.pending);
  const last = posted[posted.length - 1] || first;
  const key = threadKey(card);

  if ((card.drafts || []).length) {
    return 'staged';
  }
  if (isBot(first.who || card.who)) {
    return '';
  }
  if (card.newCount > 0) {
    return 'new';
  }
  if (marks[key] === 'asks') {
    return 'asks';
  }
  if (messages.some((m) => m.pending && (!me || lower(m.who) === me))) {
    return 'pending';
  }
  const lastIsMe = !!me && lower(last.who) === me;

  if (!own || lastIsMe || !last.who) {
    return '';
  }
  // A comment under the pull request is one message, never answered in place: it waits until the person speaks after it.
  if (card.where === 'discussion') {
    return ms(last.at) > viewerLast ? 'reply' : '';
  }

  return states[card.id]?.resolved ? '' : 'reply';
}

/** Why a thread that needs nothing is folded: resolved, answered (the person spoke last), a bot's, or settled. */
export function quietWhy(card = {}, { viewer = '', states = {} } = {}) {
  const messages = (card.thread || []).filter((m) => !m.pending);
  const last = messages[messages.length - 1] || {};

  if (isBot((card.thread || [])[0]?.who || card.who)) {
    return 'bot';
  }
  if (states[card.id]?.resolved) {
    return 'resolved';
  }

  return viewer && lower(last.who) === lower(viewer) ? 'answered' : 'settled';
}

/**
 * The conversation's threads in the order they were said (timeline() items: threads, and reviews with the threads
 * they started; pushes and activity are other tabs'), each marked new since `since` and split into the ones that need
 * the person (`attention`, drawn whole) and the ones that need nothing (`quiet`, folded after them). A review with words
 * of its own, or with replies drafted to its summary, is a thread too: its card from `reviewCards` (by GitHub's review
 * id), built by the view, which renders its body. `extra` are the cards no review placed yet (a summary's drafts while
 * the reviews are read): staged, so they need the person. Each card comes back a copy with `walk: { key, reason }`.
 */
export function walkThreads({
  items = [], states = {}, viewer = '', own = false, since = '', marks = {}, reviewCards = new Map(), extra = [],
} = {}) {
  const me = lower(viewer);
  const cards = [];

  for (const item of items) {
    if (item.kind === 'thread') {
      cards.push(item.thread);
    } else if (item.kind === 'review') {
      const said = reviewCards.get(Number(item.review?.id));

      if (said) {
        cards.push(said);
      }
      cards.push(...(item.threads || []));
    }
  }
  const placed = new Set(cards.map((c) => String(c.id)));

  cards.push(...extra.filter((c) => !placed.has(String(c.id))));
  const spoke = cards.flatMap((c) => (c.thread || []).filter((m) => !m.pending && !!me && lower(m.who) === me).map((m) => ms(m.at)));
  const ctx = {
    viewer, own, states, marks, viewerLast: Math.max(0, ...spoke),
  };
  const attention = [];
  const quiet = [];

  for (const card of markNew(cards, { since, viewer })) {
    const reason = threadNeed(card, ctx);
    const walk = { key: threadKey(card), reason, why: reason ? '' : quietWhy(card, ctx) };

    (reason ? attention : quiet).push({ ...card, walk });
  }

  return { attention, quiet };
}

/**
 * A review as a thread of the walk (timeline() `review` item): its own words one message (`html`, rendered by the view)
 * and the replies drafted to its summary in it (`rail`, the rail's `review-<id>` card of them), its verdict on its
 * place line. Null for a review with neither: its threads are drawn as threads of their own. A summary has no replies
 * on GitHub, so the card offers none.
 */
export function reviewCardOf(item = {}, { html = '', rail = null } = {}) {
  const r = item.review || {};
  const body = String(r.body || '').trim();
  const drafts = rail?.drafts || [];

  if (r.id == null || (!body && !drafts.length)) {
    return null;
  }
  const at = r.submittedAt || item.at || '';
  const who = r.author || '';

  return {
    ...(rail || {}),
    id:          `review-${ r.id }`,
    review:      { id: r.id, label: r.label || '', tone: r.tone || 'muted' },
    who,
    where:       'review',
    path:        '',
    line:        0,
    body,
    at,
    thread:      body ? [{
      id: `review-${ r.id }`, who, author: !!r.byAuthor, body, html: html || body, at, isNew: false, pending: false,
    }] : [],
    drafts,
    reviewReply: true,
    rows:        [],
    noPatch:     false,
    answered:    false,
    lastBy:      who,
    pending:     false,
    sent:        false,
    fresh:       false,
    url:         r.url || rail?.url || '',
  };
}

/** Where a box's item is, in the words its name and the strip's position say: a file and line, or the conversation. */
function placeOf(c = {}) {
  if (c.review) {
    return 'a review';
  }
  if (c.gone) {
    return 'a comment that\'s gone';
  }
  if (c.where === 'discussion') {
    return 'the conversation';
  }
  if (c.where === 'review') {
    return 'a review\'s summary';
  }

  return c.where || (c.local ? 'the pull request' : '');
}

/**
 * One box per thing that needs the person, in the order they are drawn: each staged finding (to go, good, or skipped
 * by "Ship it without comments"), each drafted reply (to go or good; one answering a comment that is gone is always to
 * go, since it can only be discarded), and each other thread that needs them (`new`, else `reply`). `key` is where the
 * box lands (`l:<finding>`, `rd:<draft>`, `t:<thread>`), `thread` the thread it is in. A staged box in a thread with new
 * comments carries `fresh`; one whose discussion asks the person something, `asking`.
 */
export function walkBoxes(items = [], skipped = []) {
  const out = [];

  for (const c of items) {
    const thread = c.walk?.key || threadKey(c);
    const name = placeOf(c);
    const asking = !!c.asking;

    if (c.local) {
      if (!c.answered) {
        out.push({
          key: `l:${ c.id }`, thread, kind: 'finding', state: c.status === 'approved' ? 'good' : c.status === 'skipped' ? 'skipped' : 'todo', fresh: false, asking, name,
        });
      }
      continue;
    }
    const drafts = c.drafts || [];

    if (drafts.length) {
      for (const d of drafts) {
        out.push({
          key: `rd:${ d.id }`, thread, kind: 'reply', state: !c.gone && d.status === 'approved' ? 'good' : 'todo', fresh: (c.newCount || 0) > 0, asking, name,
        });
      }
      continue;
    }
    const reason = c.walk?.reason || '';

    if (['new', 'reply', 'asks'].includes(reason)) {
      out.push({
        key: thread, thread, kind: 'thread', state: reason === 'new' ? 'new' : 'reply', fresh: false, asking, name,
      });
    }
  }
  for (const c of skipped) {
    out.push({
      key: `l:${ c.id }`, thread: `l:${ c.id }`, kind: 'finding', state: 'skipped', fresh: false, asking: false, name: placeOf(c),
    });
  }

  return out.map((b, i) => ({ ...b, label: i + 1 }));
}

const plural = (n, one, many = `${ one }s`) => `${ n } ${ n === 1 ? one : many }`;

/**
 * What the boxes add up to: `staged` (findings and drafted replies in play), `good` of them, `toGo`, `skipped`, `fresh`
 * (threads with new comments), `reply` (threads that wait on an answer), and `count`, the Conversation tab's: the
 * items still to go and the threads with new comments, nothing twice. A thread with new comments and a drafted reply
 * to go counts once, as that reply; one whose replies are all marked good still counts, for its new comments.
 * `summary` is the strip's line: "4 of 6 marked good · 2 new · 1 skipped".
 */
export function walkCounts(boxes = [], items = []) {
  const staged = boxes.filter((b) => b.kind !== 'thread' && b.state !== 'skipped');
  const good = staged.filter((b) => b.state === 'good').length;
  const newThreads = items.filter((c) => !c.local && (c.newCount || 0) > 0 && c.walk?.reason);
  const fresh = newThreads.length;
  const reply = boxes.filter((b) => b.state === 'reply').length;
  const skipped = boxes.filter((b) => b.state === 'skipped').length;
  const toGoIn = new Set(boxes.filter((b) => b.state === 'todo').map((b) => b.thread));
  const count = staged.length - good + reply + newThreads.filter((c) => !toGoIn.has(c.walk?.key || threadKey(c))).length;
  const summary = [
    staged.length ? `${ good } of ${ staged.length } marked good` : '',
    fresh ? `${ fresh } new` : '',
    reply ? `${ reply } to answer` : '',
    skipped ? `${ skipped } skipped` : '',
  ].filter(Boolean).join(' · ');

  return {
    staged: staged.length, good, toGo: staged.length - good, fresh, reply, skipped, count, summary: summary || 'Nothing here needs you',
  };
}

/** The Conversation tab's title: what its count is made of, and how many threads in all. */
export function walkTitle(counts = {}, threads = 0) {
  const parts = [
    counts.toGo ? `${ counts.toGo } to go` : '',
    counts.fresh ? `${ plural(counts.fresh, 'thread') } with new comments` : '',
    counts.reply ? `${ plural(counts.reply, 'thread') } to answer` : '',
  ].filter(Boolean);

  return `${ parts.length ? parts.join(', ') : 'Nothing needs you' } · ${ plural(threads, 'thread') } in all`;
}

/** The box `step` away from `at` (-1 before, 1 after), going round; the first (or last) when none is current. */
export function stepBox(count = 0, at = -1, step = 1) {
  if (!count) {
    return -1;
  }
  if (at < 0 || at >= count) {
    return step > 0 ? 0 : count - 1;
  }

  return (at + step + count) % count;
}

/** The next box still to go after `from`, going round; -1 when none is. */
export function nextToGoBox(boxes = [], from = -1) {
  for (let step = 1; step <= boxes.length; step++) {
    const i = (from + step + boxes.length) % boxes.length;

    if (boxes[i]?.state === 'todo') {
      return i;
    }
  }

  return -1;
}

/**
 * Which box is current as the list scrolls (scroll-spy): the one whose item's top is the lowest still at or above the
 * reading line, else the first. `tops` are the items' tops in the viewport, in box order (null for one not drawn);
 * `line` is where the reading line is; at the end of the list (`atEnd`), the lowest one in view (`bottom`) is.
 */
export function spyIndex(tops = [], line = 0, { atEnd = false, bottom = Infinity } = {}) {
  let best = -1;
  let bestTop = -Infinity;

  tops.forEach((top, i) => {
    const limit = atEnd ? bottom : line;

    if (top !== null && top !== undefined && top <= limit && top >= bestTop) {
      best = i;
      bestTop = top;
    }
  });

  return best >= 0 ? best : (tops.some((t) => t !== null && t !== undefined) ? tops.findIndex((t) => t !== null && t !== undefined) : -1);
}

/**
 * Where an old link lands in the walk: `{ box, thread }`, the index of the box it names (-1 for none) and the thread
 * to bring into view. A finding (`l:`), a drafted reply (`rd:`, and `u:` for one whose comment is gone), a thread
 * (`t:`; one holding a reply still to go lands on that reply, so Mark good is where it lands) or a review (`r:<id>`,
 * `review-<id>`). Null for a key the walk does not hold.
 */
export function walkTarget(key = '', { boxes = [], threads = [] } = {}) {
  const k = String(key || '');
  const box = (want) => boxes.findIndex((b) => b.key === want);
  const has = (want) => threads.includes(want);

  if (k.startsWith('l:') || k.startsWith('rd:')) {
    const at = box(k);

    return at >= 0 ? { box: at, thread: boxes[at].thread } : (has(k) ? { box: -1, thread: k } : null);
  }
  if (k.startsWith('u:') && !k.startsWith('u:e:')) {
    return walkTarget(`rd:${ k.slice(2) }`, { boxes, threads });
  }
  const review = /^(?:r:|t:review-|review-)(\d+)$/.exec(k);
  const thread = review ? `t:review-${ review[1] }` : k.startsWith('t:') ? k : '';

  if (!thread || !has(thread)) {
    return null;
  }
  const todo = boxes.findIndex((b) => b.thread === thread && b.state === 'todo');
  const any = boxes.findIndex((b) => b.thread === thread);

  return { box: todo >= 0 ? todo : any, thread };
}

/** A folded thread's one line (UiFeedRow): what it is about, where, who spoke last and why it is folded. */
export function quietLine(card = {}) {
  const messages = (card.thread || []).filter((m) => !m.pending);
  const first = messages[0] || {};
  const last = messages[messages.length - 1] || first;
  const flat = (text) => String(text || '').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/<[^>]+>/g, ' ').replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const why = { resolved: 'resolved', answered: 'answered', bot: 'bot' }[card.walk?.why] || '';

  return {
    title: flat(first.body || card.body) || (card.where === 'discussion' ? 'A comment' : 'A thread'),
    place: card.review ? 'Review' : card.where === 'discussion' ? 'Conversation' : (card.where || ''),
    words: messages.length > 1 && last.who ? `${ last.who }: ${ flat(last.body) }` : (first.who ? `@${ first.who }` : ''),
    badge: why,
    at:    last.at || card.at || '',
  };
}
