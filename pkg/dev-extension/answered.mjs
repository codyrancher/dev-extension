// What a person has dismissed, put off or already been asked, kept so it does not come back after a
// refresh (the person, 2026-11-27: "banners ... keep showing up on page refresh"). Each answer is an id
// and a fingerprint of what was answered: a notice about 0.3.901 dismissed stays dismissed, and the one
// about 0.3.902 is new. Pure, for node tests; answered.ts keeps it in this browser, per person.

/** At most this many answers are kept, newest last: old ones are for things long gone. */
export const ANSWERED_KEEP = 200;

/** The kept map from its stored text: `{ [id]: { fp, at } }`; anything unreadable is none. */
export function answeredRead(text) {
  try {
    const value = JSON.parse(text || '{}');

    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Whether `id` was answered for this fingerprint; `fp` undefined matches any. */
export function answeredHas(map, id, fp) {
  const held = map?.[id];

  return !!held && (fp === undefined || held.fp === String(fp));
}

/** The map with `id` answered at `fp`, as a new map, oldest dropped past the cap. */
export function answeredSet(map, id, fp, now) {
  const next = { ...(map || {}), [id]: { fp: String(fp ?? ''), at: now } };
  const ids = Object.keys(next);

  if (ids.length > ANSWERED_KEEP) {
    ids.sort((a, b) => (next[a].at || 0) - (next[b].at || 0)).slice(0, ids.length - ANSWERED_KEEP).forEach((old) => delete next[old]);
  }

  return next;
}
