// Who made a page's write, kept where the write is kept (step C4a of the data-model refactor).
//
// Since C4a the page's writes to dev-api come through ui-aggregator-api, which tells dev-api who the
// person is, and caller-identity.mjs puts them on the request as `devCaller` once it has proved the
// claim came from the aggregator. This is what dev-api does with them: it records them beside the
// record each write makes, so "who set this stage", "who saved these preferences", "who submitted this
// review" and "who asked for this workspace" are answered by the record itself. Nothing decides by it:
// step 13's "owner on writes" and C6's per-person rights were skipped, the cluster having one person.
//
// A write that came another way - dev-api's service proxy, an agent, a page on an older release - has
// no caller and records none: an absent `by` means "not known", never "nobody", and a `by` the request
// itself carries is dropped, so the only way a name gets into a record is through the gate.
//
// Also here, how a person's preferences ConfigMap is built with its writer named (callerWritePrefs),
// which step 13's PATCH /prefs/<owner> writes with (prefs-writes.mjs). C4a's own route here, a PUT merging
// whole fields, stayed one release after step 13 for tabs on an older one and went in step 21, as its
// twin for the stage store went in step 10. Inlined into server.mjs by scripts/gen-dev-api.mjs, so every
// top-level name starts with `callerWrite`/`CALLER_WRITE`.

/** The annotation a person's preferences ConfigMap names its last writer in. */
export const CALLER_WRITE_PREFS_BY = 'dev.rancher.io/written-by';

/** The person behind a request, as dev-api's gate believed them; '' when nobody was claimed. */
export function callerWriteName(req) {
  return String(req?.devCaller?.username || '');
}

/** `record` with `key` set to `who`, or without it when nobody is known; never the key the request sent. */
export function callerWriteStamp(record, who, key = 'by') {
  const rest = { ...(record || {}) };

  delete rest[key];

  return who ? { ...rest, [key]: who } : rest;
}

/**
 * A person's preferences ConfigMap with `changes` merged in at the top level, as the page's savePrefs
 * merged them before step 13 (what is stored stays, but for the fields that changed; a stored text that does not
 * parse is no preferences), and the writer in an annotation: `{ prefs, body }`.
 */
export function callerWritePrefs(existing, changes, {
  namespace, name, owner, who,
}) {
  let stored = {};

  try {
    stored = JSON.parse(existing?.data?.['prefs.json'] || '{}') || {};
  } catch {
    stored = {};
  }
  const prefs = { ...stored, ...changes };
  const metadata = existing?.metadata ? { ...existing.metadata } : { namespace, name, labels: { 'dev.rancher.io/kind': 'prefs', 'dev.rancher.io/owner': owner } };
  const annotations = { ...(metadata.annotations || {}) };

  delete annotations[CALLER_WRITE_PREFS_BY];
  metadata.annotations = who ? { ...annotations, [CALLER_WRITE_PREFS_BY]: who } : annotations;

  return {
    prefs,
    body: {
      ...(existing || { apiVersion: 'v1', kind: 'ConfigMap' }), metadata, data: { ...(existing?.data || {}), 'prefs.json': JSON.stringify(prefs) },
    },
  };
}
