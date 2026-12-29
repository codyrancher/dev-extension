// The pull request view's Conversation tab as one walk through what needs the person (the person, 2026-12-05: "Findings
// should really just be what we see instead of conversations"). Every thread is drawn whole, in the order it was said,
// with the person's staged items (the agent's findings and the replies drafted for them) where they will land, what
// others said since the person's last review marked new, and one box per thing that needs them.
//
// Pure, for the node tests: the view composes the cards (workspace-rail.ts `threads` and `findingsItem`), these work out
// which need the person and what each box says, and FindingsSection draws them.
import { isBot } from '../../stage-derive.mjs';
import { plural } from '../../format.mjs';

const ms = (iso) => Date.parse(iso || '') || 0;
const lower = (s) => String(s || '').toLowerCase();

/**
 * Whether a message says anything: words or media once its markup is gone. A review GitHub keeps only as the container
 * of its inline comments has a body of nothing but Workbench's `<!-- dev-review -->` marker, or none: the person has
 * said nothing there, so it is not a thread of theirs (the design review, 2026-12-11).
 */
export function says(m = {}) {
  const raw = String(m.body ?? m.html ?? '').replace(/<!--[\s\S]*?-->/g, '');

  // A picture or a recording in HTML has no words of its own; one in Markdown, or a bare link, has its address's.
  if (/<(img|video|picture|audio)\b/i.test(raw)) {
    return true;
  }

  return /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(raw.replace(/<[^>]+>/g, ' '));
}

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
 * bot's thread never needs them, nor do an approving review's own words.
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
  // An approval's own words are there to read, not to answer: "LGTM" is nothing to do. Its threads count by themselves.
  if (card.review?.approves) {
    return marks[key] === 'asks' ? 'asks' : '';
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

/**
 * Why a thread is folded when it needs nothing: a bot's, resolved, or, for one the person has said something in,
 * `no-reply` (nobody but them has spoken), `spoke-last` (others have, and the person after them) or `answered`
 * (somebody else, not a bot, spoke last: before their review, or it would be new); else settled. "Answered" once said
 * the first of these too, and nobody had answered (the person, 2026-12-11).
 */
export function quietWhy(card = {}, { viewer = '', states = {} } = {}) {
  const messages = (card.thread || []).filter((m) => !m.pending);
  const last = messages[messages.length - 1] || {};
  const me = lower(viewer);

  if (isBot((card.thread || [])[0]?.who || card.who)) {
    return 'bot';
  }
  if (states[card.id]?.resolved) {
    return 'resolved';
  }
  if (!me || !messages.some((m) => lower(m.who) === me && says(m))) {
    return 'settled';
  }
  if (!messages.some((m) => m.who && lower(m.who) !== me && !isBot(m.who))) {
    return 'no-reply';
  }
  if (lower(last.who) === me) {
    return 'spoke-last';
  }

  return isBot(last.who) ? 'settled' : 'answered';
}

/**
 * Who started a thread (the person, 2026-12-11: "difficult to quickly see which are my comments vs Phil's"): its first
 * posted message's login, else its first message's, else the card's. `me` when that is `viewer` (a comment an agent
 * posted as the person is theirs on GitHub), `bot`, `author` (the pull request's), or another `reviewer`. A staged
 * finding is the person's. A review's card is its author's, its words being its first message.
 */
export function threadOwner(card = {}, { viewer = '' } = {}) {
  if (card.local) {
    return { owner: 'me', login: '' };
  }
  const messages = card.thread || [];
  const first = messages.find((m) => !m.pending) || messages[0] || {};
  const login = String(first.who || card.who || '');
  const author = messages.length ? !!first.author : !!card.byAuthor;

  if (viewer && lower(login) === lower(viewer)) {
    return { owner: 'me', login };
  }
  if (isBot(login)) {
    return { owner: 'bot', login };
  }

  return { owner: author ? 'author' : 'reviewer', login };
}

/** Whether `text` @mentions `login`: not as part of a longer login (`@me-too` is not `@me`), nor inside an address. */
function mentions(text = '', login = '') {
  const name = String(login || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return !!name && new RegExp(`(^|[^\\w-])@${ name }(?![\\w-])`, 'i').test(String(text || ''));
}

const normPath = (p) => String(p || '').replace(/^(\.\/|a\/|b\/)/, '');

/**
 * What happened to a thread since the person's last review (`since`), in the order the rules are checked, each one only
 * what the data can show:
 * - `replied`: the person spoke in it (`mine`), and somebody else, not a bot, posted after both their review and their
 *   own last word there (`by` lists who, in order). An answer they already answered does not count.
 * - `mentioned`: not theirs, a comment under the pull request or a review's words, by somebody else after their review,
 *   that @mentions them. Neither has replies in place, so a mention is how an answer to one arrives.
 * - `changed`: theirs, GitHub calls it outdated, and its file is among those the commits since the review changed
 *   (`sinceFiles`, null while unknown, when nothing is `changed`). "Outdated" alone says nothing about when.
 * - `resolved`: theirs, resolved by somebody else (`states[id].resolvedBy`), with something that happened in it since
 *   the review to place it there: a message after `since` (`resolvedWhy` 'message'), or its file changed in the commits
 *   since ('file'). GitHub keeps no time for a resolution, so without either, or without knowing who resolved it, it is
 *   not called new: it folds as plain "resolved".
 *
 * `all` is every one that holds, `lead` the first of them, else `untouched` for a thread of theirs, else ''. Nothing
 * holds before the person's first review, without their login, or for a staged item. `mine` counts only what the person
 * said something in (`says`): an empty review of theirs is not a thread of theirs.
 */
export function sinceOf(card = {}, {
  viewer = '', since = '', states = {}, sinceFiles = null,
} = {}) {
  const me = lower(viewer);
  const from = ms(since);
  const posted = (card.thread || []).filter((m) => !m.pending);
  const theirs = posted.filter((m) => !!me && lower(m.who) === me && says(m));
  const mine = theirs.length > 0 && !card.local;
  const none = {
    mine, all: [], lead: '', by: [], mentionedBy: '', resolvedBy: '', resolvedWhy: '',
  };

  if (!me || !from || card.local || card.gone) {
    return none;
  }
  const state = states[card.id] || {};
  const after = Math.max(from, ...theirs.map((m) => ms(m.at)));
  const others = (m) => !!m.who && lower(m.who) !== me && !isBot(m.who);
  const by = mine ? [...new Set(posted.filter((m) => others(m) && ms(m.at) > after).map((m) => m.who))] : [];
  const fileChanged = !!sinceFiles && !!card.path && sinceFiles.has(normPath(card.path));
  const resolvedBy = String(state.resolvedBy || '');
  const resolvedWhy = posted.some((m) => ms(m.at) > from) ? 'message' : fileChanged ? 'file' : '';
  const all = [];

  if (by.length) {
    all.push('replied');
  }
  const mention = mine || !['discussion', 'review'].includes(card.where) ? null : posted.filter((m) => others(m) && ms(m.at) > from && mentions(m.body, viewer)).pop();

  if (mention) {
    all.push('mentioned');
  }
  if (mine && state.outdated && fileChanged) {
    all.push('changed');
  }
  const resolved = mine && !!state.resolved && !!resolvedBy && lower(resolvedBy) !== me && !!resolvedWhy;

  if (resolved) {
    all.push('resolved');
  }

  return {
    mine, all, lead: all[0] || (mine ? 'untouched' : ''), by, mentionedBy: mention?.who || '', resolvedBy: resolved ? resolvedBy : '', resolvedWhy: resolved ? resolvedWhy : '',
  };
}

/**
 * The conversation's threads in the order they were said (timeline() items: threads, and reviews with the threads
 * they started; pushes and activity are other tabs'), each marked new since `since` and split into the ones that need
 * the person (`attention`, drawn whole) and the ones that need nothing (`quiet`, folded after them). A review with words
 * of its own, or with replies drafted to its summary, is a thread too: its card from `reviewCards` (by GitHub's review
 * id), built by the view, which renders its body. `extra` are the cards no review placed yet (a summary's drafts while
 * the reviews are read): staged, so they need the person. Each card comes back a copy with `walk: { key, reason, why }`,
 * and whose thread it is and what happened to it since the review (threadOwner, sinceOf): `owner`, `ownerLogin`,
 * `mine`, `sinceAll`, `sinceLead`, `addressed`, `repliedBy`, `resolvedBy`, `resolvedWhy`, `yours` (something new in a
 * thread of theirs) and `fold`, the word it is folded under in any view. `all` is every card in the order it was said,
 * the same objects as in `attention` and `quiet`. `sinceFiles` is the paths the commits since the review changed, null
 * while they are unknown.
 */
export function walkThreads({
  items = [], states = {}, viewer = '', own = false, since = '', marks = {}, reviewCards = new Map(), extra = [], sinceFiles = null,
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
  const all = [];

  for (const card of markNew(cards, { since, viewer })) {
    const reason = threadNeed(card, ctx);
    const fold = quietWhy(card, ctx);
    const { owner, login } = threadOwner(card, { viewer });
    const s = sinceOf(card, {
      viewer, since, states, sinceFiles,
    });
    const walk = {
      key:         threadKey(card),
      reason,
      why:         reason ? '' : fold,
      fold,
      owner,
      ownerLogin:  login,
      mine:        s.mine,
      sinceAll:    s.all,
      sinceLead:   s.lead,
      addressed:   s.all.includes('changed') || s.all.includes('resolved'),
      repliedBy:   s.by,
      mentionedBy: s.mentionedBy,
      resolvedBy:  s.resolvedBy,
      resolvedWhy: s.resolvedWhy,
      yours:       s.all.length > 0,
    };
    const one = { ...card, walk };

    (reason ? attention : quiet).push(one);
    all.push(one);
  }

  return { attention, quiet, all };
}

/** The views of the walk (the person, 2026-12-11), by id: what needs them, their own threads with something new, all. */
export const WALK_MODES = ['needs', 'yours', 'all'];

/**
 * What a view draws whole (`items`) and folds to one row (`folded`), from the walk's parts: `needs` is the walk as it
 * was (what needs the person, then the gone drafts and the staged findings; the rest folded); `yours` the threads of
 * theirs with something new since their review, in the order they were said, the rest of theirs folded (before any
 * review, `since` false, every thread of theirs, nothing folded); `all` every thread whole, then the gone drafts and the
 * findings. Findings and drafts are no part of `yours`, so neither is the Skipped row.
 */
export function walkMode(mode = 'needs', {
  attention = [], quiet = [], all = [], gone = [], findings = [], since = true,
} = {}) {
  if (mode === 'yours') {
    if (!since) {
      return { items: all.filter((c) => c.walk?.mine), folded: [] };
    }

    return { items: all.filter((c) => c.walk?.yours), folded: all.filter((c) => c.walk?.mine && !c.walk?.yours) };
  }
  if (mode === 'all') {
    return { items: [...all, ...gone, ...findings], folded: [] };
  }

  return { items: [...attention, ...gone, ...findings], folded: quiet };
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
    review:      { id: r.id, label: r.label || '', tone: r.tone || 'muted', ...(String(r.state || '').toUpperCase() === 'APPROVED' ? { approves: true } : {}) },
    who,
    byAuthor:    !!r.byAuthor,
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
  const own = new Set(items.filter((c) => !c.local && c.walk?.mine).map((c) => c.walk?.key || threadKey(c)));

  // `own`: a box in a thread the person is in, whose number the strip underlines. A finding is theirs, but no thread yet.
  return out.map((b, i) => ({ ...b, own: b.kind !== 'finding' && own.has(b.thread), label: i + 1 }));
}

/**
 * Yours's boxes: one per thread in the pass, in the order they are drawn, each in the state of the first thing that
 * happened to it since the review (sinceOf's `lead`). `own` (the underline, and "your thread" in its name) only where the
 * thread is the person's: a mention is somebody else's comment, so its box is not.
 */
export function yoursBoxes(items = []) {
  return items.map((c, i) => {
    const key = c.walk?.key || threadKey(c);

    return {
      key, thread: key, kind: 'thread', state: c.walk?.sinceLead || 'untouched', own: !!c.walk?.mine, asking: !!c.asking, fresh: false, name: placeOf(c), label: i + 1,
    };
  });
}

/** Parts of a line as `[{ text, own }]`, neighbors that are alike joined: the strip underlines the `own` ones. */
function joinParts(parts = []) {
  const out = [];

  for (const p of parts.filter((x) => x.text)) {
    const prev = out[out.length - 1];

    if (prev && !!prev.own === !!p.own) {
      prev.text += p.text;
    } else {
      out.push({ text: p.text, ...(p.own ? { own: true } : {}) });
    }
  }

  return out;
}

/**
 * What the boxes add up to: `staged` (findings and drafted replies in play), `good` of them, `toGo`, `skipped`, `fresh`
 * (threads with new comments), `reply` (threads that wait on an answer), and `count`, the Conversation tab's: the
 * items still to go and the threads with new comments, nothing twice. A thread with new comments and a drafted reply
 * to go counts once, as that reply; one whose replies are all marked good still counts, for its new comments.
 * `summary` is the strip's line: "4 of 6 marked good · 2 new (1 yours) · 1 skipped", and `summaryParts` the same line
 * in parts, the one naming `yours` (the new threads the person is in) marked `own`: the strip underlines it, as it
 * underlines those boxes' numbers, so the line is the legend.
 */
export function walkCounts(boxes = [], items = []) {
  const staged = boxes.filter((b) => b.kind !== 'thread' && b.state !== 'skipped');
  const good = staged.filter((b) => b.state === 'good').length;
  const newThreads = items.filter((c) => !c.local && (c.newCount || 0) > 0 && c.walk?.reason);
  const fresh = newThreads.length;
  const yours = newThreads.filter((c) => c.walk?.mine).length;
  const reply = boxes.filter((b) => b.state === 'reply').length;
  const skipped = boxes.filter((b) => b.state === 'skipped').length;
  const toGoIn = new Set(boxes.filter((b) => b.state === 'todo').map((b) => b.thread));
  const count = staged.length - good + reply + newThreads.filter((c) => !toGoIn.has(c.walk?.key || threadKey(c))).length;
  const pieces = [
    staged.length ? [{ text: `${ good } of ${ staged.length } marked good` }] : null,
    fresh ? [{ text: `${ fresh } new` }, ...(yours ? [{ text: ' (' }, { text: `${ yours } yours`, own: true }, { text: ')' }] : [])] : null,
    reply ? [{ text: `${ reply } to answer` }] : null,
    skipped ? [{ text: `${ skipped } skipped` }] : null,
  ].filter(Boolean);
  const summaryParts = pieces.length ? joinParts(pieces.flatMap((p, i) => (i ? [{ text: ' · ' }, ...p] : p))) : [{ text: 'Nothing here needs you' }];

  return {
    staged: staged.length, good, toGo: staged.length - good, fresh, yours, reply, skipped, count, summary: summaryParts.map((p) => p.text).join(''), summaryParts,
  };
}

/** Each state of the Yours pass, by the words its count is said in. */
const YOURS_WORDS = [['replied', 'replied'], ['mentioned', 'mentions you', 'mention you'], ['changed', 'code changed'], ['resolved', 'resolved']];

/**
 * What the Yours pass adds up to: each thread counted once, by the first thing that happened to it (its `lead`), so the
 * counts add up to `count` and match the boxes' colors. `summary` is "2 replied · 1 mentions you · 1 code changed", the
 * zeros left out; `summaryParts` the same, as the strip takes it.
 */
export function yoursCounts(items = []) {
  const pass = items.filter((c) => c.walk?.yours);
  const out = { count: pass.length };

  for (const [state] of YOURS_WORDS) {
    out[state] = pass.filter((c) => c.walk?.sinceLead === state).length;
  }
  const summary = YOURS_WORDS.filter(([state]) => out[state]).map(([state, one, many = one]) => `${ out[state] } ${ out[state] === 1 ? one : many }`).join(' · ');

  return { ...out, summary, summaryParts: summary ? [{ text: summary }] : [] };
}

/**
 * The header's account of the Yours pass (pr-view.mjs yoursClause), which says the person's threads and a mention apart
 * (the design review, 2026-12-11: "Your 6 threads: 6 replied, 1 mentions you" said one of the six mentioned them):
 * `mine` the threads they have said something in, `count` how many of those have something new, `summary` what, by
 * `lead` ("6 replied, 1 code changed"), and `mentionedBy` who mentioned them since the review, each login once, in the
 * order the threads are. A mention is never in a thread of theirs (sinceOf), so the two never count one thread twice.
 */
export function yoursHeadline(items = []) {
  const mine = items.filter((c) => c.walk?.mine);
  const pass = mine.filter((c) => c.walk?.yours);
  const summary = YOURS_WORDS.map(([state, one]) => [pass.filter((c) => c.walk?.sinceLead === state).length, one]).filter(([n]) => n).map(([n, one]) => `${ n } ${ one }`).join(', ');
  const who = new Map();

  for (const c of items) {
    if (c.walk?.yours && c.walk.sinceLead === 'mentioned' && c.walk.mentionedBy && !who.has(lower(c.walk.mentionedBy))) {
      who.set(lower(c.walk.mentionedBy), c.walk.mentionedBy);
    }
  }

  return {
    mine: mine.length, count: pass.length, summary, mentionedBy: [...who.values()],
  };
}

/**
 * The view switch's segments (UiSegmented `options`): Needs you with the Conversation tab's count, Yours with the pass's
 * (none while what it is counted from is still read: `yoursCount` null), All with every thread. No Yours without the
 * person's login, or on their own pull request, where every thread is about their code and Needs you's `reply` has them.
 */
export function walkSwitch({
  counts = {}, yoursCount = null, threads = 0, viewer = '', own = false,
} = {}) {
  return [
    {
      id: 'needs', label: 'Needs you', count: counts.count || 0, title: 'What needs you: your staged review, drafted replies, and threads with new comments',
    },
    ...(viewer && !own ? [{
      id: 'yours', label: 'Yours', count: yoursCount, title: 'Your threads with something new since your review',
    }] : []),
    {
      id: 'all', label: 'All', count: threads, title: 'Every thread, in the order it was said',
    },
  ];
}

/**
 * The view a link or a press lands in (`lists[mode]` is `{ boxes, threads }`, as walkTarget takes them): the one on
 * show when it holds what `key` names, else Needs you when that does, else All. Landing never fails for the view.
 */
export function landMode(key = '', mode = 'needs', lists = {}) {
  const holds = (m) => !!lists[m] && walkTarget(key, lists[m]) !== null;

  if (holds(mode)) {
    return mode;
  }

  return holds('needs') ? 'needs' : 'all';
}

/** The folded row's line, by view: what is in it and why, or how many of the person's threads have nothing new. */
export function foldedSummary(mode = 'needs', folded = [], { empty = false } = {}) {
  const n = folded.length;

  if (mode === 'yours') {
    return empty ? `Your ${ plural(n, 'thread') }` : `${ n } of your threads ${ n === 1 ? 'has' : 'have' } nothing new`;
  }
  const words = {
    'no-reply': 'no reply yet', 'spoke-last': 'you spoke last', answered: 'answered', resolved: 'resolved', bot: 'bots', settled: 'settled',
  };
  const why = [...new Set(folded.map((c) => words[c.walk?.why || c.walk?.fold] || 'settled'))];

  return `${ plural(n, 'thread') } that need${ n === 1 ? 's' : '' } nothing (${ why.join(', ') })`;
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

/** A folded thread's badge, by why it is folded (quietWhy), and its tone; a settled one has none. */
export const QUIET_BADGES = {
  resolved:     { badge: 'resolved', tone: 'done' },
  bot:          { badge: 'bot', tone: 'muted' },
  'spoke-last': { badge: 'you spoke last', tone: 'muted' },
  'no-reply':   { badge: 'no reply yet', tone: 'muted' },
  answered:     { badge: 'answered', tone: 'muted' },
};

/**
 * A folded thread's one line (UiFeedRow): what it is about, where, who spoke last and why it is folded. Its `fold` is
 * why in any view (a thread Needs you draws whole may fold in Yours), else its `why`. The person (`viewer`) is "You",
 * as on the cards; a review with no words of its own is "Your review" or "<login>'s review".
 */
export function quietLine(card = {}, { viewer = '' } = {}) {
  const messages = (card.thread || []).filter((m) => !m.pending);
  const first = messages[0] || {};
  const last = messages[messages.length - 1] || first;
  const flat = (text) => String(text || '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/<[^>]+>/g, ' ').replace(/[*_`>#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const look = QUIET_BADGES[card.walk?.fold || card.walk?.why] || { badge: '', tone: '' };
  const isMe = (who) => !!viewer && lower(who) === lower(viewer);
  const author = first.who || card.who || '';
  const untitled = card.review ? (isMe(author) ? 'Your review' : author ? `${ author }'s review` : 'A review') : card.where === 'discussion' ? 'A comment' : 'A thread';

  return {
    title: flat(first.body || card.body) || untitled,
    place: card.review ? 'Review' : card.where === 'discussion' ? 'Conversation' : (card.where || ''),
    words: messages.length > 1 && last.who ? `${ isMe(last.who) ? 'You' : last.who }: ${ flat(last.body) }` : (first.who ? (isMe(first.who) ? 'You' : `@${ first.who }`) : ''),
    badge: look.badge,
    tone:  look.tone,
    at:    last.at || card.at || '',
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 9": the day of the person's review, as the since badges say it (UTC, so a test reads the same anywhere). */
export function reviewDay(iso = '') {
  const t = ms(iso);

  return t ? `${ MONTHS[new Date(t).getUTCMonth()] } ${ new Date(t).getUTCDate() }` : '';
}

/**
 * A card's head row (the person, 2026-12-11: "which are my comments vs Phil's, and which of my comments received
 * responses or were addressed since my last review"): whose thread it is, then what happened to it since the review,
 * each an xs badge `{ id, text, tone, title, edge? }`. Whose is a different channel from what happened: the person's own
 * is the neutral badge with a ring (`edge`), everyone else's muted, and color only ever says what happened (the design
 * review, 2026-12-11: a blue "Yours" read as one with a blue "replied"). None for a staged finding or a gone draft,
 * which are the person's own and have no thread yet. `day` is the day of the review ("Dec 9").
 */
export function headBadges(card = {}, { day = '' } = {}) {
  const w = card.walk || {};

  if (card.local || card.gone || !w.owner) {
    return [];
  }
  const login = w.ownerLogin || '';
  const owner = {
    me:       {
      text: 'Yours', tone: 'default', edge: true, title: 'You started this thread',
    },
    reviewer: { text: `${ login }'s`, tone: 'muted', title: `${ login } started this thread` },
    author:   { text: 'Author\'s', tone: 'muted', title: `${ login }, the author, started this thread` },
    bot:      { text: 'bot', tone: 'muted', title: 'A bot started this thread' },
  }[w.owner];
  const on = day ? ` on ${ day }` : '';
  const by = w.repliedBy || [];
  const out = [{ id: 'owner', ...owner }];

  for (const state of w.sinceAll || []) {
    if (state === 'replied') {
      out.push({
        id: state, text: `${ by.length > 2 ? `${ by.length } people` : by.join(' and ') } replied`, tone: 'info', title: `Replied after your review${ on }`,
      });
    } else if (state === 'mentioned') {
      out.push({
        id: state, text: 'Mentions you', tone: 'info', title: `${ w.mentionedBy || 'Someone' } mentioned you after your review${ on }`,
      });
    } else if (state === 'changed') {
      out.push({
        id: state, text: 'Code changed', tone: 'waiting', title: 'Its lines changed, and its file changed in the commits since your review',
      });
    } else if (state === 'resolved') {
      out.push({
        id:    state,
        text:  w.resolvedBy ? `Resolved by ${ w.resolvedBy }` : 'Resolved',
        tone:  'done',
        title: `Resolved by ${ w.resolvedBy }. ${ w.resolvedWhy === 'file' ? 'Its file changed in the commits' : 'It has messages' } since your review${ on }.`,
      });
    }
  }

  return out;
}
