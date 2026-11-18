// The event names the automation editor's Events dropdown offers, by source.
//
// The registry (automation-events.mjs's EVENT_NAMES and the names kept beside it since) says what each
// source can send, but it is written by hand: workspace.cost-update was nearly left out of it. So every
// name dev-api has recorded is added under the source that sent it, and an event that is captured is
// offered whether or not anybody remembered to list it - a resource trigger's kubernetes events among them.

/** The registry's names in its order, then each name recorded that it does not have, by source. */
export function automationEventNames(registry, events) {
  const out = {};

  for (const [source, names] of Object.entries(registry || {})) {
    out[source] = [...names];
  }
  const seen = new Set(Object.entries(out).flatMap(([source, names]) => names.map((name) => `${ source } ${ name }`)));

  for (const e of events || []) {
    const key = `${ e?.source } ${ e?.name }`;

    if (!e?.source || !e?.name || seen.has(key)) {
      continue;
    }
    seen.add(key);
    (out[e.source] = out[e.source] || []).push(e.name);
  }

  return out;
}
