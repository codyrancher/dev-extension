// The inbox's read, seen and dismissed marks (the notifications spec, 3.2 and A3; `seen`, nextup-cards-v3.md §4.3). They follow the person: kept in their
// Dev preferences (`prefs.inbox`, release-gated: a dev-api older than the field refuses it), and in this browser until
// then and as the cache read before the first paint. Both are read, and the newer mark wins. Each mark is
// `{ fp, read?, seen?, dismissed? }` by item id; a mark at another fingerprint is about something else (inbox-items.mjs).
//
// Pure, for node tests; inbox.ts keeps the two stores.

/** The time a mark was last changed, for telling which of two copies is newer. */
function inboxStateAt(mark) {
  return Math.max(Number(mark?.read) || 0, Number(mark?.seen) || 0, Number(mark?.dismissed) || 0, Number(mark?.at) || 0);
}

/** One map from the two stores: for each id the newer mark, and both marks' times when they agree on the fingerprint. */
export function inboxStateMerge(prefs, local) {
  const out = {};

  for (const id of new Set([...Object.keys(prefs || {}), ...Object.keys(local || {})])) {
    const a = prefs?.[id];
    const b = local?.[id];

    if (!a || !b) {
      out[id] = { ...(a || b) };
    } else if (a.fp === b.fp) {
      out[id] = {
        fp: a.fp, ...(a.read || b.read ? { read: Math.max(Number(a.read) || 0, Number(b.read) || 0) } : {}), ...(a.seen || b.seen ? { seen: Math.max(Number(a.seen) || 0, Number(b.seen) || 0) } : {}), ...(a.dismissed || b.dismissed ? { dismissed: Math.max(Number(a.dismissed) || 0, Number(b.dismissed) || 0) } : {}),
      };
      // A restore after a dismissal: the newer of the two copies says so with `at` and no `dismissed`.
      if (out[id].dismissed && [a, b].some((m) => !m.dismissed && (Number(m.at) || 0) > out[id].dismissed)) {
        delete out[id].dismissed;
      }
    } else {
      out[id] = { ...(inboxStateAt(a) >= inboxStateAt(b) ? a : b) };
    }
  }

  return out;
}

/**
 * The mark an item gets for `kind`: `read` (a For your information item opened in the panel), `seen` (shown in the
 * open panel, so the bell stops pulsing for it), `dismissed`, or `restored` (brought back from "Show dismissed"). A
 * mark at another fingerprint starts over.
 */
export function inboxStateMark(current, item, kind, now) {
  const same = current && current.fp === String(item.fp) ? current : { fp: String(item.fp) };

  if (kind === 'read') {
    return { ...same, read: same.read || now };
  }
  if (kind === 'seen') {
    return { ...same, seen: same.seen || now };
  }
  if (kind === 'dismissed') {
    return { ...same, dismissed: now };
  }
  const { dismissed, ...rest } = same;

  void dismissed;

  return { ...rest, at: now };
}

/**
 * The marks in this browser that the person's preferences do not have yet, as preference operations: on the first load
 * after the release, so nothing dismissed before it comes back (criterion 13c). None when the preferences already hold
 * them all.
 */
export function inboxStateCarryOver(prefs, local) {
  const ops = [];

  for (const [id, mark] of Object.entries(local || {})) {
    const there = prefs?.[id];

    if (!there || (there.fp === mark.fp ? inboxStateAt(mark) > inboxStateAt(there) : inboxStateAt(mark) > inboxStateAt(there))) {
      ops.push({ op: 'set', path: `inbox.${ id }`, value: mark });
    }
  }

  return ops;
}

/**
 * Every item with a time (criteria 68 and 81): one that brings none of its own (a state, not an event) is dated from
 * when this browser first saw it at its current fingerprint, so "since" moves when the item changes. `seen` is
 * `{ [id]: { fp, at } }`; answers the items with `at` filled, the seen map for what is listed now, and whether it moved.
 */
export function inboxSeen(items, seen, now = Date.now()) {
  const next = {};
  let changed = false;
  const timed = (items || []).map((item) => {
    if (item.at) {
      return item;
    }
    const fp = String(item.fp ?? '');
    const had = seen?.[item.id];
    const at = had && had.fp === fp && had.at ? had.at : new Date(now).toISOString();

    next[item.id] = { fp, at };
    if (!had || had.fp !== fp || had.at !== at) {
      changed = true;
    }

    return { ...item, at };
  });

  if (Object.keys(seen || {}).some((id) => !next[id])) {
    changed = true;
  }

  return { items: timed, seen: next, changed };
}
