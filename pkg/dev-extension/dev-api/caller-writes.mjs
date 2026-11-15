// Who made a page's write, kept where the write is kept (step C4a of the data-model refactor).
//
// Since C4a the page's writes to dev-api come through ui-aggregator-api, which tells dev-api who the
// person is, and caller-identity.mjs puts them on the request as `devCaller` once it has proved the
// claim came from the aggregator. This is what dev-api does with them: it records them beside the
// record each write makes, so "who set this stage", "who saved these preferences", "who submitted this
// review" and "who asked for this workspace" are answered by the record itself. Nothing decides by it:
// that is step 13's (owner on writes) and C6's (per-person rights).
//
// A write that came another way - dev-api's service proxy, an agent, a page on an older release - has
// no caller and records none: an absent `by` means "not known", never "nobody", and a `by` the request
// itself carries is dropped, so the only way a name gets into a record is through the gate.
//
// Also here, the two routes C4a adds for writes the page used to make through Steve: the stage store
// and a person's preferences. Each does what the page did - merge by workspace, merge by top-level
// field - and adds only the writer; step 9 (one writer for stages) and step 13 (PATCH for prefs) are
// still to come and change neither. Inlined into server.mjs by scripts/gen-dev-api.mjs, so every
// top-level name starts with `callerWrite`/`CALLER_WRITE`.

/** The annotation a person's preferences ConfigMap names its last writer in. */
export const CALLER_WRITE_PREFS_BY = 'dev.rancher.io/written-by';

/** A workspace's name, as dev-api's widest workspace route takes it. */
const CALLER_WRITE_WORKSPACE = /^[a-z0-9][a-z0-9-]{0,120}$/;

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
 * The stage records a page sends (`{ records: { <workspace>: <record> } }`), each stamped with who sent
 * them, or `{ error }`: a workspace's name for each key and a record that says a stage.
 */
export function callerWriteStages(body, who) {
  const records = body?.records;

  if (!records || typeof records !== 'object' || Array.isArray(records) || !Object.keys(records).length) {
    return { error: 'records is required: { <workspace>: <stage record> }' };
  }
  const stamped = {};

  for (const [name, record] of Object.entries(records)) {
    if (!CALLER_WRITE_WORKSPACE.test(name)) {
      return { error: `${ name } is not a workspace's name` };
    }
    if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.stage !== 'string' || !record.stage) {
      return { error: `the record for ${ name } says no stage` };
    }
    stamped[name] = callerWriteStamp(record, who);
  }

  return { records: stamped };
}

/**
 * A person's preferences ConfigMap with `changes` merged in at the top level, as the page's savePrefs
 * merged them (what is stored stays, but for the fields that changed; a stored text that does not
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

/**
 * The two routes, given server.mjs's apiserver client (`k8s(path, init)`, throwing an Error with the
 * status), its namespace, its `failure(status, message)` and the stage store's writer
 * (`writeStages(records)`: the merged store, or nothing when it could not be written).
 *
 *   PUT /workspaces/stages   `{ records }`: merged into the stage store; answers `{ stages }`
 *   PUT /prefs/<owner>       the fields that change: merged into dev-prefs-<owner>; answers `{ prefs }`
 */
export function callerWritesFor({
  k8s, namespace, failure, writeStages,
}) {
  async function stages(body, req) {
    const asked = callerWriteStages(body, callerWriteName(req));

    if (asked.error) {
      throw failure(400, asked.error);
    }
    const merged = await writeStages(asked.records);

    if (!merged) {
      throw failure(409, 'the stage store was not written: it does not parse, or it changed under three writes in a row');
    }

    return { stages: merged };
  }

  async function prefs(owner, changes, req) {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
      throw failure(400, 'the body is the preferences that change: { <field>: <value> }');
    }
    const name = `dev-prefs-${ owner }`;
    const at = `/api/v1/namespaces/${ namespace }/configmaps`;

    // Read, merge and write, again on a 409: two tabs saving at once both land, as the stage store's do.
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await k8s(`${ at }/${ name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      const merged = callerWritePrefs(existing, changes, {
        namespace, name, owner, who: callerWriteName(req),
      });

      try {
        await k8s(existing ? `${ at }/${ name }` : at, { method: existing ? 'PUT' : 'POST', body: JSON.stringify(merged.body) });

        return { prefs: merged.prefs };
      } catch (e) {
        if (e?.status !== 409) {
          throw e;
        }
      }
    }
    throw failure(409, `${ name } changed under three writes in a row`);
  }

  return { stages, prefs };
}
