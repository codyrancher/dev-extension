import { dayOf } from './assistant-feed.mjs';

/** From how many times in a day a repeating event is one row: two or three can be read as they are. */
const FOLD_FROM = 4;

/**
 * Events, newest first, with one that repeats through a day drawn once, as its newest, and the rest of that day's in its
 * `more`: a cost that moves eighty times would otherwise be every row on show. Only events that say the same are one:
 * the same name about the same thing, which came to the same with every automation, so none that ran or failed is hidden.
 */
export function foldEvents(events) {
  const groups = new Map();

  for (const event of events || []) {
    const came = (event.matches || []).map((m) => [m.automation, m.outcome]);
    const key = JSON.stringify([dayOf(event.at), event.source, event.name, event.subject, came]);

    groups.set(key, [...(groups.get(key) || []), event]);
  }

  return [...groups.values()].flatMap((all) => (all.length < FOLD_FROM ? all.map((event) => ({ ...event, more: [] })) : [{ ...all[0], more: all.slice(1) }]));
}
