// An automation's definition, saved and removed by dev-api (step C4b of the data-model refactor).
//
// The definitions are the extension's own records: ConfigMaps in dev-system (`dev-agent-<name>`), which
// dev-api reads to run them and beside whose runs it keeps their history. The page used to write them
// itself through Steve; since C4b it asks dev-api, through ui-aggregator-api with the person, as C4a did
// for the stage store and preferences. dev-api writes what the page wrote - the definition as sent,
// with `createdAt` kept and `updatedAt` now, under the same labels - and adds only the writer, in the
// annotation preferences use (`dev.rancher.io/written-by`), removed when the writer is not known. A
// removal takes what was kept beside the definition with it: the runs' old ConfigMap, the resource
// watch's, and the runs on the disk. dev-api forgets the definitions it held, so the change is in effect
// on its next event rather than ten seconds later.
//
// Since multi-user P2.9 each write is a person's, in the place their scope says (automationWritePlace): their private
// namespace once automation-defs has moved their definitions there, dev-system before.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `automationWrite`/`AUTOMATION_WRITE`.

/** The annotation the last writer is named in, as a person's preferences name theirs. */
export const AUTOMATION_WRITE_BY = 'dev.rancher.io/written-by';

/**
 * An automation's name, as agent-defs.ts allows it, and not a word dev-api's own routes under
 * /automations use: `PUT /automations/team` is the team, so a definition called that could not be
 * reached by its own route; `defs` since step 10, which is the list of them.
 */
const AUTOMATION_WRITE_NAME = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
const AUTOMATION_WRITE_RESERVED = ['events', 'status', 'runs', 'mutes', 'team', 'defs'];

/** Whether `name` may be an automation's. */
export function automationWriteNameOk(name) {
  return AUTOMATION_WRITE_NAME.test(String(name || '')) && !AUTOMATION_WRITE_RESERVED.includes(name);
}

/**
 * The ConfigMap to write for `def`, saved as `name` by `who` at `now`: `existing` with the definition
 * put in, or a new one called `configMap` with the labels dev-api lists definitions by, and `owner`'s
 * label when one is given. `createdAt` is the one sent, else the one the stored definition has, else
 * now; a stored text that does not parse has none.
 */
export function automationWriteBody(existing, def, {
  namespace, name, who, now, configMap = `dev-agent-${ name }`, owner = '',
}) {
  let held = null;

  try {
    held = JSON.parse(existing?.data?.['agent.json'] || 'null');
  } catch {
    held = null;
  }
  const stored = {
    ...def, name, createdAt: def.createdAt || held?.createdAt || now, updatedAt: now,
  };
  const metadata = existing?.metadata ? { ...existing.metadata } : { namespace, name: configMap, labels: { 'dev.rancher.io/kind': 'agent', 'dev.rancher.io/agent': name } };
  const annotations = { ...(metadata.annotations || {}) };

  if (owner) {
    metadata.labels = { ...(metadata.labels || {}), 'dev.rancher.io/owner': owner };
  }

  delete annotations[AUTOMATION_WRITE_BY];
  metadata.annotations = who ? { ...annotations, [AUTOMATION_WRITE_BY]: who } : annotations;

  return {
    stored,
    body: {
      ...(existing || { apiVersion: 'v1', kind: 'ConfigMap' }), metadata, data: { ...(existing?.data || {}), 'agent.json': JSON.stringify(stored) },
    },
  };
}

/**
 * The two routes, given server.mjs's apiserver client (`k8s(path, init)`, throwing an Error with the
 * status), its namespace, its `failure(status, message)`, the caller's name for a request
 * (callerWriteName), `forget(scope)` (the definitions dev-api holds are stale) and `dropRuns(name, scope)`
 * (the runs on the disk, as DELETE /automations/<name>/runs drops them). `opts.scope` is the person's
 * (person-scope.mjs), handed on to each of those and to `commitSave` and `commitRemove`.
 *
 *   PUT /automations/<name>      the definition: saved; answers `{ automation }`
 *   DELETE /automations/<name>   the definition and what was kept beside it; answers `{ ok }`
 */
export function automationWritesFor({
  k8s, namespace, failure, callerName, forget, dropRuns, commitSave, commitRemove,
}) {
  const named = (name) => {
    if (!automationWriteNameOk(name)) {
      throw failure(400, `${ name } is not an automation's name: lowercase letters, digits and dashes, up to 40, and not ${ AUTOMATION_WRITE_RESERVED.join(', ') }`);
    }
  };

  async function save(name, def, req, opts = {}) {
    named(name);
    if (!def || typeof def !== 'object' || Array.isArray(def) || (def.name !== undefined && def.name !== name)) {
      throw failure(400, `the body is the definition of ${ name }, with its name or none`);
    }
    const who = opts.who !== undefined ? opts.who : callerName(req);
    const place = automationWritePlace(opts.scope, namespace);
    const at = `/api/v1/namespaces/${ place.namespace }/configmaps`;
    const configMap = `${ place.prefix }${ name }`;
    const commit = !opts.localOnly && commitSave ? await commitSave(name, def, who, opts.scope) : null;

    // Read, put in, write, again on a 409: two tabs saving at once both land, the later one standing.
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await k8s(`${ at }/${ configMap }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      const written = automationWriteBody(existing, def, {
        namespace: place.namespace, name, who, now: new Date().toISOString(), configMap, owner: place.owner,
      });

      try {
        await k8s(existing ? `${ at }/${ configMap }` : at, { method: existing ? 'PUT' : 'POST', body: JSON.stringify(written.body) });
        forget(opts.scope);

        return commit ? { automation: written.stored, commit } : { automation: written.stored };
      } catch (e) {
        if (e?.status !== 409) {
          throw e;
        }
      }
    }
    throw failure(409, `${ configMap } changed under three writes in a row`);
  }

  async function remove(name, opts = {}) {
    named(name);
    const place = automationWritePlace(opts.scope, namespace);
    const commit = !opts.localOnly && commitRemove ? await commitRemove(name, opts.scope) : null;

    for (const prefix of [place.prefix, ...place.kept]) {
      await k8s(`/api/v1/namespaces/${ place.namespace }/configmaps/${ prefix }${ name }`, { method: 'DELETE' }).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
    }
    dropRuns(name, opts.scope);
    forget(opts.scope);

    return commit ? { ok: true, commit } : { ok: true };
  }

  return { save, remove };
}

/**
 * Where a person's definitions are written (multi-user P2.9): once their record has `automations` moved, their
 * private namespace, as automation-defs copied them (`automation-<name>`, under their owner label); before that, and
 * with no scope, `namespace` (dev-system) as `dev-agent-<name>`, with what is kept beside it. So a moved person's save
 * or removal never touches dev-system, whose copies the migration keeps for the release before (M5, M7).
 */
export function automationWritePlace(scope, namespace) {
  return scope?.namespace && scope.moved?.('automations')
    ? {
      namespace: scope.namespace, prefix: 'automation-', owner: String(scope.owner || ''), kept: [],
    }
    : {
      namespace, prefix: 'dev-agent-', owner: '', kept: ['dev-agent-runs-', 'dev-agent-watch-'],
    };
}
