// A person's preferences written by key (step 13 of the data-model refactor, CO-8).
//
// C4a moved the page's preference saves from Steve to dev-api's `PUT /prefs/<owner>`, and kept their
// meaning: each save replaced whole top-level fields from the tab's own copy, so a seen mark made in one
// tab erased another tab's, and a second tab dropped the first one's snoozes. Here a save names the keys
// it changes (prefs-patch.mjs: `seen.<workspace>` set, one snooze set in `focus.snoozed`), and dev-api
// applies them to what is stored at that moment:
//
//   PATCH /prefs/<owner>   { ops: [{ op, path, value? }] }: applied to dev-prefs-<owner> under the version
//                          read; answers `{ prefs, tries }`, the whole merged document, and publishes
//                          `/prefs/<owner>` on the hub so every other tab of the person's has it at once
//   GET /prefs/<owner>     `{ prefs }`: what the hub's watch of that path reads
//
// Two writes at once both land, two ways. In this process they take turns per document, so the holder
// (every write is passed to it since step 12) never races itself. Against a writer elsewhere - a tab on an
// older release writing through Steve while dev-api is away, or the other pod in a roll - the write carries
// the resourceVersion it read, a 409 says somebody wrote in between, and the read, the merge and the write
// are made again over theirs, up to PREFS_WRITE_TRIES times.
//
// C4a's `PUT /prefs/<owner>` stays for one release, for tabs on an older release (caller-writes.mjs); the
// ConfigMap's shape, its labels and its writer annotation are C4a's, built by the same function.
//
// Since multi-user phase 2 (P2.11, pm round 4 B1) the document is where the person's record says: `dev-u-<id>/prefs`
// once its `moved` has `prefs`, `dev-prefs-<owner>` here before that, for the legacy record and for anyone with none.
// A write and the read after it go to the same place, so a person moved by person-docs is not written behind it.
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs, so every top-level name starts with
// `prefsWrite`/`PREFS_WRITE_`.
import { callerWritePrefs, callerWriteName } from './caller-writes.mjs';
import { prefsPatchCheck, prefsPatchApply } from '../prefs-patch.mjs';

/** How many times a write is made over a document that moved under it before it gives up with a 409. */
export const PREFS_WRITE_TRIES = 3;

/** The preferences a ConfigMap holds; none for no ConfigMap, or for a text that does not parse, as the page reads it. */
export function prefsWriteStored(cm) {
  try {
    const parsed = JSON.parse(cm?.data?.['prefs.json'] || '{}');

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The routes, given server.mjs's apiserver client (`k8s(path, init)`, throwing an Error with the status),
 * its namespace, its `failure(status, message)`, `publish(owner)`, which tells the hub that
 * `/prefs/<owner>` has moved, and `scopeOf(owner)`, the person scope (person-scope.mjs) an owner name is, or null.
 */
export function prefsWritesFor({
  k8s, namespace, failure, publish = () => {}, scopeOf = async() => null,
}) {
  /** Where `owner`'s document is: their own namespace's once `scope` has `prefs` moved, else `dev-prefs-<owner>` here. */
  function placeOf(owner, scope) {
    if (scope?.namespace && scope.moved('prefs')) {
      return {
        at: `/api/v1/namespaces/${ scope.namespace }/configmaps`, namespace: scope.namespace, name: 'prefs', owner: scope.owner || owner,
      };
    }

    return {
      at: `/api/v1/namespaces/${ namespace }/configmaps`, namespace, name: `dev-prefs-${ owner }`, owner,
    };
  }
  /** The last write queued per document: the next one starts when it has finished, however it finished. */
  const turns = new Map();

  function inTurn(name, work) {
    const run = (turns.get(name) || Promise.resolve()).then(work);
    const tail = run.catch(() => {});

    turns.set(name, tail);
    tail.then(() => {
      if (turns.get(name) === tail) {
        turns.delete(name);
      }
    });

    return run;
  }

  const stored = (place) => k8s(`${ place.at }/${ place.name }`).catch((e) => (e?.status === 404 ? null : Promise.reject(e)));

  /** `{ prefs }` where they are now; `scope` null reads the old place whoever's it is (the counts list those). */
  async function read(owner, scope) {
    return { prefs: prefsWriteStored(await stored(placeOf(owner, scope === undefined ? await scopeOf(owner) : scope))) };
  }

  async function patch(owner, body, req) {
    const ops = body?.ops;
    const wrong = prefsPatchCheck(ops);

    if (wrong) {
      throw failure(400, wrong);
    }
    const place = placeOf(owner, await scopeOf(owner));
    const { at, name } = place;
    const answer = await inTurn(`${ place.namespace }/${ name }`, async() => {
      for (let tries = 1; tries <= PREFS_WRITE_TRIES; tries++) {
        const existing = await stored(place);
        const before = prefsWriteStored(existing);
        const prefs = prefsPatchApply(before, ops);

        // Nothing moved (a pin added twice, a key deleted that was not there): nothing to write or tell.
        if (existing && JSON.stringify(prefs) === JSON.stringify(before)) {
          return { prefs, tries, written: false };
        }
        // C4a's body for the document: its metadata as read (so the write carries that version), the
        // writer annotated, the labels on a create. Handed the patched whole over an empty stored text,
        // because C4a's merge lays fields over what is stored and a field an operation deleted must stay
        // deleted.
        const made = callerWritePrefs(existing && { ...existing, data: { ...existing.data, 'prefs.json': '{}' } }, prefs, {
          namespace: place.namespace, name, owner: place.owner, who: callerWriteName(req),
        });

        try {
          await k8s(existing ? `${ at }/${ name }` : at, { method: existing ? 'PUT' : 'POST', body: JSON.stringify(made.body) });

          return { prefs: made.prefs, tries, written: true };
        } catch (e) {
          // A 409 is somebody else's write since the read (or a create that lost to theirs): again, over it.
          if (e?.status !== 409) {
            throw e;
          }
        }
      }
      throw failure(409, `${ name } changed under ${ PREFS_WRITE_TRIES } writes in a row`);
    });

    if (answer.written) {
      publish(owner);
    }

    return { prefs: answer.prefs, tries: answer.tries };
  }

  return { read, patch };
}
