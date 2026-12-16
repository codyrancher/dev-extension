/**
 * Snooze with a reason (the person, 2026-12-02): "snooze based on some reasons ... like labels where we can add it
 * there ... it goes in a separate section called Snoozed ... the reasons should be shareable, so when we add a Snooze it
 * should be saved as a Reason, and we can easily mark others with that same Reason ... snoozed until something changes
 * on the PR or issue: a new comment, a new commit, then we lose the snooze automatically, but we mark it as previously
 * snoozed, with the reason and why it is showing up again".
 *
 * Two maps in the person's preferences, beside the timed snoozes (`focus.snoozed`) and the saved views:
 *   - `focus.snoozeReasons`: id → `{ name, at }`, the person's reasons, one list for every card, tab and device;
 *   - `focus.snoozedFor`: card key → `{ reason, at, was }`, a card snoozed for a reason, with what it was when snoozed
 *     (`was`, fingerprintOf). It sleeps until what it is now differs (wokeBy), then shows again in its own section
 *     saying why; the mark stays until the person snoozes it again or clears it.
 *
 * What wakes a card: a pull request's new commits (anyone's), a comment or a review by someone other than the person,
 * draft turned ready (or back); an issue's comment by someone else, or a pull request linked to it opened, merged or
 * closed (not one first linked already closed or merged before the snooze). Not a label, a title, a check run, or the
 * person's own comment or review: those are not news. A card that is neither (a workspace, a Jira bug) wakes when it
 * moves at all (its changedAt).
 *
 * Pure, for tests/snooze-reasons.test.mjs. The writes are home/next-up-run.ts saveSnoozeReasons, one per press.
 */

import { isBot } from './stage-derive.mjs';

export const SNOOZE_REASONS_PREF = 'focus.snoozeReasons';

/** A bot, whose review is no news: the page's rule (stage-derive.mjs), and Copilot's reviewer. */
const bot = (login) => isBot(login) || /^copilot/i.test(login || '');
export const SNOOZED_FOR_PREF = 'focus.snoozedFor';

/** A reason's name is short: it is a label on a card and a heading in Snoozed. */
export const REASON_NAME_MAX = 60;

/**
 * A reason is drawn as a label (the person: "like labels"), each in its own color, kept with it from when it is made
 * (the first of these no other reason has): GitHub's stronger label colors, readable as a tinted badge in both themes
 * (the design review: the soft ones faded on white). Not green or red (approved, changes asked), not the link's blue
 * (a label beside Snooze again read as a second button), not amber (Back from Snoozed), not gray (For a while).
 */
// Six that stay apart at a label's size (the design review: an orange beside a brown, a magenta beside a pink, were one).
export const REASON_COLORS = ['#8250df', '#0e7c86', '#bf3989', '#953800', '#5f6b00', '#3e4aa8'];

/** The timed snoozes' group, drawn as a neutral label of the same shape. */
export const FOR_A_WHILE_COLOR = '#6e7781';

/** The color a new reason gets: the one fewest reasons have (the first of those in the list), so a new one never shares while another is free. */
export function nextReasonColor(reasons = []) {
  const uses = new Map(REASON_COLORS.map((c) => [c, 0]));

  for (const r of reasons || []) {
    if (uses.has(r.color)) {
      uses.set(r.color, uses.get(r.color) + 1);
    }
  }

  return REASON_COLORS.reduce((best, c) => (uses.get(c) < uses.get(best) ? c : best), REASON_COLORS[0]);
}

const time = (v) => {
  const t = Date.parse(v || '');

  return Number.isFinite(t) ? t : 0;
};
const lower = (v) => String(v || '').toLowerCase();
const objectOf = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const same = (a, b) => !!a && !!b && lower(a) === lower(b);

/** A name as kept: one line, its spaces single, at most REASON_NAME_MAX, cut at a word (never "…new API shape fo"). */
export function reasonName(text) {
  const one = String(text || '').replace(/\s+/g, ' ').trim();

  if (one.length <= REASON_NAME_MAX) {
    return one;
  }
  const cut = one.slice(0, REASON_NAME_MAX + 1).replace(/\s+\S*$/, '');

  return (cut.length >= REASON_NAME_MAX / 2 ? cut : one.slice(0, REASON_NAME_MAX)).trim();
}

/**
 * The person's reasons, `{ id, name, at, usedAt, marks }` each, the most recently used first (the menu offers the
 * first few): `marks` is how many cards carry it, asleep or back.
 */
export function snoozeReasons(focus = {}) {
  // Each its kept color; one kept without (or with a color no longer offered) gets one by its place among them.
  const list = Object.entries(objectOf(focus.snoozeReasons))
    .filter(([id, r]) => id && reasonName(r?.name))
    .sort(([, a], [, b]) => time(a.at) - time(b.at))
    .map(([id, r], i) => ({
      id, name: reasonName(r.name), color: REASON_COLORS.includes(r.color) ? r.color : REASON_COLORS[i % REASON_COLORS.length], at: String(r.at || ''), usedAt: String(r.at || ''), marks: 0,
    }));
  const byId = new Map(list.map((r) => [r.id, r]));

  for (const mark of Object.values(objectOf(focus.snoozedFor))) {
    const r = byId.get(mark?.reason);

    if (r) {
      r.marks++;
      if (time(mark.at) > time(r.usedAt)) {
        r.usedAt = String(mark.at);
      }
    }
  }

  return list.sort((a, b) => time(b.usedAt) - time(a.usedAt) || a.name.localeCompare(b.name));
}

/** The reason of that name, whatever its case, or null: a name typed again is the same reason, not a second one. */
export function reasonNamed(reasons, name) {
  const want = lower(reasonName(name));

  return (want && (reasons || []).find((r) => lower(r.name) === want)) || null;
}

/** A new reason's id: its name as a slug, numbered when taken ("waiting-on-backend", "waiting-on-backend-2"). */
export function newReasonId(name, reasons = []) {
  const base = lower(reasonName(name)).normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'reason';
  const taken = new Set((reasons || []).map((r) => r.id));
  let id = base;

  for (let n = 2; taken.has(id); n++) {
    id = `${ base }-${ n }`;
  }

  return id;
}

/** A pull request's latest review by someone other than the person, as its time ('' for none). */
function lastReviewAt(reviews, me) {
  return (reviews || []).filter((r) => !same(r.login, me) && !bot(r.login)).map((r) => String(r.at || '')).sort((a, b) => time(b) - time(a))[0] || '';
}

/** An issue's linked pull requests as `repo#n:STATE`, sorted: what opened, merged or closed since shows as a difference. */
function linkedOf(issue) {
  const all = [...(issue?.closingPrs || []), ...(issue?.prs || [])].filter((p) => p?.number);
  const states = new Map();

  for (const p of all) {
    states.set(`${ lower(p.repo) }#${ Number(p.number) }`, p.merged ? 'MERGED' : String(p.state || 'OPEN').toUpperCase());
  }

  return [...states].map(([ref, state]) => `${ ref }:${ state }`).sort();
}

/** What a card is now, as far as waking it goes: kept with its snooze (`was`), compared by wokeBy. */
export function fingerprintOf(item, me = '') {
  const pr = item?.data?.pr;
  const issue = item?.data?.issue;

  if (pr) {
    return {
      commit: String(pr.pushedAt || ''), heard: String(pr.heardAt || ''), review: lastReviewAt(pr.reviews, me), draft: !!pr.draft,
    };
  }
  if (issue) {
    return { heard: String(issue.heardAt || ''), prs: linkedOf(issue) };
  }

  return { changed: String(item?.changedAt || '') };
}

const REVIEW_SAYS = {
  APPROVED: 'approved', CHANGES_REQUESTED: 'asked for changes', COMMENTED: 'reviewed',
};

/**
 * Why a card snoozed for a reason is back, `[{ kind, text }]`, or [] while it still sleeps. Each difference from what
 * it was (`mark.was`); a value not read when it was snoozed counts from the snooze's own time, so a field read for the
 * first time later is not news by itself.
 */
export function wokeBy(item, mark, me = '') {
  if (!mark?.reason) {
    return [];
  }
  const was = objectOf(mark.was);
  const since = (now, before) => !!now && (before ? time(now) > time(before) : time(now) > time(mark.at));
  const out = [];
  const pr = item?.data?.pr;
  const issue = item?.data?.issue;

  if (pr) {
    if (since(pr.pushedAt, was.commit)) {
      out.push({ kind: 'commit', text: 'new commits' });
    }
    if (since(pr.heardAt, was.heard)) {
      out.push({
        kind: 'comment', text: pr.heardBy ? `a new comment by @${ pr.heardBy }` : 'a new comment', url: String(pr.heardUrl || ''), excerpt: String(pr.heardText || ''),
      });
    }
    for (const r of (pr.reviews || []).filter((r) => !same(r.login, me) && !bot(r.login) && since(r.at, was.review))) {
      out.push({ kind: 'review', text: `@${ r.login } ${ REVIEW_SAYS[r.state] || 'reviewed' }` });
    }
    if (typeof was.draft === 'boolean' && was.draft !== !!pr.draft) {
      out.push({ kind: 'draft', text: pr.draft ? 'it went back to draft' : 'it is ready for review' });
    }
  } else if (issue) {
    if (since(issue.heardAt, was.heard)) {
      out.push({
        kind: 'comment', text: issue.heardBy ? `a new comment by @${ issue.heardBy }` : 'a new comment', url: String(issue.heardUrl || ''), excerpt: String(issue.heardText || ''),
      });
    }
    const before = new Set(Array.isArray(was.prs) ? was.prs : []);
    const closedAt = new Map([...(issue.closingPrs || []), ...(issue.prs || [])].filter((p) => p?.closedAt).map((p) => [`${ lower(p.repo) }#${ Number(p.number) }`, p.closedAt]));

    if (Array.isArray(was.prs)) {
      for (const entry of linkedOf(issue).filter((e) => !before.has(e))) {
        const [ref, state] = [entry.slice(0, entry.lastIndexOf(':')), entry.slice(entry.lastIndexOf(':') + 1)];
        const known = [...before].some((e) => e.startsWith(`${ ref }:`));
        const short = ref.replace(/^[^/]+\//, '');

        // One that joins already closed or merged before the snooze (a link read for the first time) is not news.
        if (!known && state !== 'OPEN' && closedAt.has(ref) && time(closedAt.get(ref)) <= time(mark.at)) {
          continue;
        }

        out.push({ kind: 'pr', text: state === 'MERGED' ? `${ short } was merged` : state === 'CLOSED' ? `${ short } was closed` : known ? `${ short } was reopened` : `${ short } was opened` });
      }
    }
  } else if (since(item?.changedAt, was.changed)) {
    out.push({ kind: 'moved', text: 'it moved' });
  }

  return out;
}

/** wokeBy's reasons as parts to draw, each with what follows it (", ", " and ", ''), a comment's with its link. */
export function wokeParts(list) {
  const seen = new Set();
  const parts = (list || []).filter((w) => !seen.has(w.text) && seen.add(w.text));

  return parts.map((w, i) => ({ text: w.text, url: w.url || '', after: i === parts.length - 1 ? '' : i === parts.length - 2 ? ' and ' : ', ' }));
}

/** wokeBy's reasons in one clause: "a new comment by @ana, new commits and @bo approved". */
export function sayWoke(list) {
  const texts = [...new Set((list || []).map((w) => w.text))];

  return texts.length > 1 ? `${ texts.slice(0, -1).join(', ') } and ${ texts[texts.length - 1] }` : (texts[0] || '');
}

/** Whether a card may be snoozed for a reason: anything but an agent waiting (a question is never held for long). */
export function reasonSnoozable(item) {
  return !!item?.key && !String(item.task || '').startsWith('agent-') && item.task !== 'discussion-question';
}

/**
 * The operations that snooze a card for a reason (prefs-patch.mjs): the reason itself when it is new, the card's mark
 * with what it is now, and any timed snooze taken off (a card is snoozed one way at a time).
 */
export function snoozeForOps(item, {
  id, name = '', color = '', isNew = false, me = '', at = new Date().toISOString(),
}) {
  return [
    ...(isNew ? [{ op: 'set', path: `${ SNOOZE_REASONS_PREF }.${ id }`, value: { name: reasonName(name), at, ...(color ? { color } : {}) } }] : []),
    { op: 'set', path: `${ SNOOZED_FOR_PREF }.${ item.key }`, value: { reason: id, at, was: fingerprintOf(item, me) } },
    { op: 'delete', path: `focus.snoozed.${ item.key }` },
  ];
}

/** A comment's words in the note, when one brought the card back ('' for none): what it said, so it can be judged in place. */
export function wokeExcerpt(list) {
  return (list || []).find((w) => w.kind === 'comment' && w.excerpt)?.excerpt || '';
}

/**
 * Done on a snoozed card (from the Snoozed section): the Done mark, and its snoozes taken off, so when it changes it comes
 * back as any card does, not as one back from Snoozed. `snoozeKey` is the key its timed snooze is under.
 */
export function doneFromSnoozedOps(item, snoozeKey = item?.key, at = new Date().toISOString()) {
  return [
    { op: 'set', path: `focus.done.${ item.key }`, value: at },
    { op: 'delete', path: `${ SNOOZED_FOR_PREF }.${ item.key }` },
    { op: 'delete', path: `focus.snoozed.${ snoozeKey }` },
  ];
}

/** A card's reason taken off: back for good, its "snoozed before" line gone. */
export function clearSnoozeOps(key) {
  return [{ op: 'delete', path: `${ SNOOZED_FOR_PREF }.${ key }` }];
}

/**
 * The Edit reasons modal's save: each name changed (the id stays, so every card keeps it), and each reason deleted with
 * its cards' marks, which brings them back. `focus` is the preferences' as they are.
 */
export function editReasonsOps(focus = {}, { names = {}, deleted = [] } = {}) {
  const stored = objectOf(focus.snoozeReasons);
  const gone = new Set(deleted || []);
  const shown = new Map(snoozeReasons(focus).map((r) => [r.id, r]));
  const ops = [];

  for (const [id, r] of shown) {
    const next = reasonName(names?.[id] ?? r.name);
    const renamed = next && next !== reasonName(stored[id]?.name);
    // A reason kept without its color (or with one no longer offered) is given the one it is drawn in, on the same
    // save, so deleting another never moves it to a new color (the design review's second round).
    const colorless = stored[id]?.color !== r.color;

    if (!gone.has(id) && (renamed || (colorless && (gone.size || renamed)))) {
      ops.push({ op: 'set', path: `${ SNOOZE_REASONS_PREF }.${ id }`, value: { ...stored[id], name: renamed ? next : reasonName(stored[id]?.name), color: r.color } });
    }
  }
  for (const id of gone) {
    if (stored[id]) {
      ops.push({ op: 'delete', path: `${ SNOOZE_REASONS_PREF }.${ id }` });
    }
    for (const [key, mark] of Object.entries(objectOf(focus.snoozedFor))) {
      if (mark?.reason === id) {
        ops.push(...clearSnoozeOps(key));
      }
    }
  }

  return ops;
}

/** Whether the names in an edit clash: two reasons may not share a name, whatever its case. '' when they do not. */
export function editReasonsProblem(reasons, { names = {}, deleted = [] } = {}) {
  const gone = new Set(deleted || []);
  const kept = (reasons || []).filter((r) => !gone.has(r.id)).map((r) => ({ id: r.id, name: reasonName(names[r.id] ?? r.name) }));
  const empty = kept.find((r) => !r.name);

  if (empty) {
    return 'A reason needs a name.';
  }
  const seen = new Map();

  for (const r of kept) {
    if (seen.has(lower(r.name))) {
      return `Two reasons are called “${ r.name }”.`;
    }
    seen.set(lower(r.name), r.id);
  }

  return '';
}

/**
 * The menu's rows for a card's reasons, a group of their own before the timed snoozes (the design review: the snoozes
 * in two groups, until it changes and for a while): the last few reasons used, one press each ("Snooze: Waiting on
 * backend"), and "Snooze with a reason…", which opens them all.
 */
export function reasonRows(item, reasons = [], { most = 3 } = {}) {
  if (!reasonSnoozable(item)) {
    return [];
  }

  // Before the first reason there is nothing to pick: "Name a reason…" (the design review's fifth round).
  return [
    ...(reasons || []).slice(0, most).map((r) => ({ id: `reason:${ r.id }`, label: `Snooze: ${ r.name }`, reason: r.id, group: 'reasons' })),
    { id: 'reason-pick', label: (reasons || []).length ? 'Snooze with a reason…' : 'Snooze with a new reason…', group: 'reasons' },
  ];
}

/**
 * A card's actions (nextUpRowActions) with its reason rows before the timed snoozes, and Done in a group of its own
 * after them, so the menu draws three groups where it drew one: until it changes, for a while, Done.
 */
export function withReasonRows(actions, item, reasons = []) {
  const rows = reasonRows(item, reasons);

  if (!rows.length || !actions?.menu) {
    return actions;
  }
  const at = actions.menu.findIndex((m) => String(m.id).startsWith('snooze'));
  const placed = at < 0 ? [...actions.menu, ...rows] : [...actions.menu.slice(0, at), ...rows, ...actions.menu.slice(at)];
  const menu = placed.map((m) => (m.id === 'done' && m.group === 'later' ? { ...m, group: 'done' } : m));
  const order = [...new Set(menu.map((m) => m.group))];

  return { ...actions, menu, groups: order.map((g) => menu.filter((m) => m.group === g)) };
}

/**
 * The Snoozed section's groups: each reason with its cards asleep (the most recently used reason first), then the
 * timed ones ("For a while"), each card `{ item, until? , at? }`. `asleep` is Next up's snoozed cards.
 */
export function snoozedGroups(asleep = [], focus = {}, reasons = snoozeReasons(focus)) {
  const marks = objectOf(focus.snoozedFor);
  const timed = objectOf(focus.snoozed);
  const byReason = new Map((reasons || []).map((r) => [r.id, { ...r, items: [] }]));
  const forAWhile = {
    id: '~time', name: 'For a while', color: FOR_A_WHILE_COLOR, items: [],
  };

  for (const item of asleep || []) {
    const mark = marks[item.key];
    const group = mark && byReason.get(mark.reason);

    if (group) {
      group.items.push({ item, at: String(mark.at || '') });
    } else {
      forAWhile.items.push({ item, until: String(timed[item.snoozeKey || item.key] || '') });
    }
  }

  // In the order of their names, which a snooze does not move (the design review: the groups swapped places after Done).
  return [...[...byReason.values()].sort((a, b) => a.name.localeCompare(b.name)), forAWhile].filter((g) => g.items.length);
}
