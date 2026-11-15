// The stage store's one writer, and the one write of a stage held by hand (step 9 of the data-model
// refactor).
//
// Before step 9 two writers shared `dev-workspace-stages`: dev-api's status tick, and every open page,
// which laid its own minute-old copy under the store and its pending changes over it. A record dev-api
// had deleted came back from a tab's copy, a page write that lost a 409 stayed in that one tab, and a
// stage set by hand was undone by the next tick re-deriving the very fact the person had overruled (CO-1,
// CO-4, DD-3). Now dev-api writes the store and nothing else does: its tick, as before, and
// `PUT /workspaces/<name>/stage`, which a page calls to hold a stage or to let it go. Each write merges
// one workspace's record into what the store holds at that moment, under the version it read, so no write
// replaces the document and two at once both land.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with `stageWrite`.
import { STAGE_LABELS, FIX_ORDER, REVIEW_ORDER, basisOf, recordOf } from '../stage-derive.mjs';
import { callerWriteName, callerWriteStamp } from './caller-writes.mjs';

/**
 * The store's records with `changes` laid over them by workspace; a null change deletes that record.
 *
 * `seen` is the store as the status tick read it before deriving. A record that has moved since - a
 * stage held by hand a moment ago, or a record that was not there when the tick read - is somebody's
 * newer word, so the tick's change for it is dropped and the next tick reconciles against it. Without
 * `seen` (a choice made through the route) every change is laid down.
 */
export function stageWriteMerge(current, changes, seen) {
  const merged = { ...current };

  for (const [name, rec] of Object.entries(changes || {})) {
    if (seen && (current?.[name]?.at || '') !== (seen[name]?.at || '')) {
      continue;
    }
    if (rec === null) {
      delete merged[name];
    } else {
      merged[name] = rec;
    }
  }

  return merged;
}

/**
 * The writer, given server.mjs's apiserver client (`k8s(path, init)`, throwing an Error with the
 * status), the namespace and the ConfigMap's name: `write(changes, seen)` reads the store, merges
 * (stageWriteMerge), and writes it back carrying the version it read, again on a 409 - another write
 * landed in between, and is kept by merging onto it - up to three times. Answers `{ before, merged }`,
 * or null when the store does not parse (not one to write over) or moved under three writes in a row.
 * A merge that changes nothing is not written, so a tick whose changes were all left alone is no write.
 */
export function stageWriterFor({ k8s, namespace, map }) {
  const at = `/api/v1/namespaces/${ namespace }/configmaps`;

  return async function stageWriteStore(changes, seen) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const cm = await k8s(`${ at }/${ map }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));
      let current;

      try {
        current = JSON.parse(cm?.data?.['stages.json'] || '{}') || {};
      } catch {
        return null;
      }
      const merged = stageWriteMerge(current, changes, seen);

      if (cm && JSON.stringify(merged) === JSON.stringify(current)) {
        return { before: current, merged };
      }
      const data = { ...(cm?.data || {}), 'stages.json': JSON.stringify(merged) };

      try {
        if (cm) {
          await k8s(`${ at }/${ map }`, { method: 'PUT', body: JSON.stringify({ ...cm, data }) });
        } else {
          await k8s(at, {
            method: 'POST',
            body:   JSON.stringify({
              apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace, name: map, labels: { 'dev.rancher.io/kind': 'workspace-stages' } }, data,
            }),
          });
        }

        return { before: current, merged };
      } catch (e) {
        if (e?.status !== 409) {
          throw e;
        }
      }
    }

    return null;
  };
}

/**
 * A read of the store laid over the copy this process holds, a workspace at a time: where the held
 * record is newer than the one read, the held one stands.
 *
 * The watch on the store hands its reads to the automation tick through a queue that can be behind a
 * write this process has just made and recorded. Taken as it came, such a read would put the old
 * records back in this process's copy and be diffed as stages going backwards.
 */
export function stageWriteNewer(held, read) {
  if (!held || !read) {
    return read;
  }
  const out = { ...read };

  for (const [name, rec] of Object.entries(read)) {
    const was = held[name];

    if (was?.at && rec?.at && Date.parse(was.at) > Date.parse(rec.at)) {
      out[name] = was;
    }
  }

  return out;
}

/** The stages a workspace of `kind` can be held at: a fix's or a review's. */
function stageWriteStagesOf(kind) {
  return kind === 'review' ? REVIEW_ORDER : kind === 'fix' ? FIX_ORDER : [];
}

/** What `PUT /workspaces/<name>/stage` asks of a workspace of `kind`: `{ stage }`, null to let go, or `{ error }`. */
export function stageWriteAsked(body, kind) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'stage')) {
    return { error: 'the body is { "stage": "<stage>" } to hold one, or { "stage": null } to let it go' };
  }
  if (body.stage === null) {
    return { stage: null };
  }
  const stages = stageWriteStagesOf(kind);

  if (!stages.includes(body.stage)) {
    return { error: `${ JSON.stringify(body.stage) } is not a stage of a ${ kind }: ${ stages.join(', ') }` };
  }

  return { stage: body.stage };
}

/**
 * The record a choice stores, or null when there is nothing to store.
 *
 * Held: the stage chosen, `manual`, and `basis` - the hard derivation it was chosen against (null when
 * that was a soft guess) - so the tick keeps the hold until something the person had not seen happens
 * (stage-derive.mjs `reconcileRecord`), and `by`, who chose it. Let go: what the rules say now, as if
 * the stage had never been held, so "Back to automatic" shows it at once rather than after the next
 * fact; with nothing derived yet (a review whose pull request has not been read) the hold comes off
 * the record there is and the next tick fills it in.
 *
 * `derived` is the derivation now (toDerived's), `prev` the stored record, `repo` the workspace's.
 */
export function stageWriteRecord({
  stage, derived, prev, repo, now, by,
}) {
  if (stage === null) {
    if (derived) {
      return recordOf(derived, false, !derived.soft, now, repo);
    }
    if (!prev) {
      return null;
    }
    const released = { ...prev, manual: false, hard: false, at: now };

    delete released.basis;
    delete released.by;

    return released;
  }

  return callerWriteStamp({
    stage,
    stageLabel: STAGE_LABELS[stage],
    manual:     true,
    hard:       true,
    round:      derived?.round || prev?.round || 1,
    reviewed:   derived ? !!derived.reviewed : !!prev?.reviewed,
    pr:         derived?.pr || prev?.pr || 0,
    repo,
    at:         now,
    basis:      basisOf(derived),
  }, by);
}

/**
 * `PUT /workspaces/<name>/stage` `{ stage }` (hold it) or `{ stage: null }` (let it go), given
 * server.mjs's pieces:
 *
 *   - `inputs(name)`: `{ kind, derived, prev, repo }` - the workspace's kind as its status says, its
 *     derivation now (null when there is none yet), its stored record and its repository;
 *   - `write(records)`: the store's writer, which records the `stage.changed` the write makes, and
 *     answers the store as written (nothing when it could not be written);
 *   - `tick(name)`: the status tick run now, answering `{ status, refreshed }`;
 *   - `failure(status, message)`.
 *
 * Answers `{ record, status, refreshed }`: what was stored, and the status the tick derived with it. A
 * bug's stage is its Jira ticket's status, moved in Jira, so it is not held here; a workspace with no
 * stage (not a review, a fix or a bug) has nothing to hold.
 */
export function stageWriteRouteFor({
  inputs, write, tick, failure, now = () => new Date().toISOString(),
}) {
  return async function stageWriteChoose(name, body, req) {
    const at = await inputs(name);

    if (!at?.kind) {
      throw failure(404, `dev-api has no status for ${ name }: it is not a workspace, or its status has not been derived yet`);
    }
    if (at.kind === 'jira') {
      throw failure(409, `${ name }'s stage is its Jira ticket's status: it moves when the ticket does`);
    }
    if (at.kind !== 'review' && at.kind !== 'fix') {
      throw failure(409, `${ name } is not a review or a fix, so it has no stage to hold`);
    }
    const asked = stageWriteAsked(body, at.kind);

    if (asked.error) {
      throw failure(400, asked.error);
    }
    const record = stageWriteRecord({
      stage: asked.stage, derived: at.derived, prev: at.prev, repo: at.repo, now: now(), by: callerWriteName(req),
    });

    if (record && !await write({ [name]: record })) {
      throw failure(409, 'the stage store was not written: it does not parse, or it changed under three writes in a row');
    }

    return { record, ...(await tick(name)) };
  };
}
