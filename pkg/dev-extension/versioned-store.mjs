/**
 * Versioned records: how dev-api stamps one, and how a page takes one.
 *
 * A record a page is told about - a workspace's status, a setup, a GitHub item - reaches it three
 * ways: a push, the poll that stands in for a dead socket, and the answer to something the page has
 * just asked for. They arrive in any order, and taking them in arrival order is how a stage went
 * back a step for a frame. So each record carries two things:
 *
 *   - `rev`, moved up by its writer when the record changes, and only then;
 *   - `gen`, its incarnation: a workspace's Installation uid, a setup's request time, an item's
 *     birth. A workspace deleted and made again under the same name is another gen, and starts from
 *     nothing rather than from its predecessor's stage.
 *
 * A page takes a record only when it is a later rev of the same gen, or another gen, which replaces
 * what was held outright. Given a whole document, it lets go of what the document no longer has.
 *
 * Both halves in one file, as news.mjs is, so the writer and the reader cannot disagree about what a
 * rev is. Pure: dev-api has it inlined (scripts/gen-dev-api.mjs), the pages import it, and
 * tests/refactor-step6.test.mjs runs it.
 */

/** A record without its version: what two of them are compared on. */
function unversioned(record) {
  const rest = { ...(record || {}) };

  delete rest.rev;
  delete rest.gen;

  return rest;
}

/**
 * `next` versioned against `prev`, the record it replaces: `prev` itself when it is the same gen and
 * nothing in it moved, else a rev above both `prev`'s and the clock. The clock keeps the rev going
 * up when `prev` is lost - a dev-api that restarted without its file, a replica that never read it -
 * since a page holding the higher rev would otherwise ignore every change after.
 */
export function stampVersion(prev, next, gen, now = Date.now()) {
  const body = unversioned(next);
  const same = typeof prev?.rev === 'number' && String(prev.gen ?? '') === String(gen) && JSON.stringify(unversioned(prev)) === JSON.stringify(body);

  return same ? prev : { ...body, gen: String(gen), rev: Math.max((Number(prev?.rev) || 0) + 1, now) };
}

/** A held value's version; null for one without, which is the page's own rather than the writer's. */
function versionOf(value) {
  return value && typeof value.rev === 'number' ? { rev: value.rev, gen: String(value.gen ?? '') } : null;
}

/**
 * A keyed store of versioned records.
 *
 * `values` is the object they are held in: a page passes its reactive one, so whatever draws from it
 * redraws on a take. `merge(held, value, key)` makes what is held from what came - the record itself
 * unless a page keeps fields of its own under it - and must keep the record's `rev` and `gen`.
 * `held` is undefined for another gen, which starts again.
 *
 * @param {(value: any) => string} keyOf
 * @param {{ values?: Record<string, any>, merge?: (held: any, value: any, key: string) => any }} [opts]
 */
export function versionedStore(keyOf, opts = {}) {
  const values = opts.values || {};
  const merge = opts.merge || ((held, value) => value);

  /** Take one record if it is news; true when it was. */
  function take(value) {
    const key = value ? keyOf(value) : '';
    const held = key ? versionOf(values[key]) : null;
    const gen = String(value?.gen ?? '');

    if (!key || (held && held.gen === gen && !(Number(value.rev) > held.rev))) {
      return false;
    }
    values[key] = merge(held && held.gen !== gen ? undefined : values[key], value, key);

    return true;
  }

  /** Take each record of a list. With `full` the list is all there is, and a held record it lacks goes. */
  function takeAll(list, { full = false } = {}) {
    const keep = new Set();
    let moved = false;

    for (const value of list || []) {
      keep.add(keyOf(value));
      moved = take(value) || moved;
    }
    for (const key of full ? Object.keys(values) : []) {
      // A value with no version is the page's own, and the writer's document says nothing about it.
      if (!keep.has(key) && versionOf(values[key])) {
        delete values[key];
        moved = true;
      }
    }

    return moved;
  }

  /** Let one go: its writer says there is none. */
  function forget(key) {
    const had = key in values;

    delete values[key];

    return had;
  }

  return {
    values, take, takeAll, forget
  };
}
