// Multi-user phase 2, P2.11 (designs/multi-user/phase2-plan.md, decision 7): My Work's layout per person. A person's
// own layout, `layout.yaml` in `dev-u-<id>/my-work`, over the cluster's default, `dev-system/dev-my-work`, over the
// layout that shipped (home-layout.mjs's defaultLayout, which the page draws for '').
//
// The answer is `{ layout, source }`: the YAML text as it was written and whose it is, `own`, `cluster` or `default`.
// The page parses it and checks it with home-layout.mjs's layoutOf, as it always has, and says a mistake in one quiet
// line in the words of the layout's `source` (design review B6). dev-api has no YAML parser, so a write is held here
// only to what a layout must be to be read at all: text, not empty, at most LAYOUT_STORE_MAX bytes, and a mapping.
//
// Whose place it is follows person-defaults.mjs's rule: a person reads and writes their own once their record's
// `moved` has `docs` (person-docs copies the adopted person's `dev-my-work` there; a record made new has every kind
// moved). Before that, the legacy record's person writes the cluster's, as today (2.2), and anyone else is refused:
// before adoption only the legacy record's person works (2.2's 409).
//
// Inlined into server.mjs by gen-dev-api.mjs, so every top-level name starts with `layoutStore` or `LAYOUT_STORE_`.
// Everything it reads and writes is handed in (layoutStoreFor's `deps`); the route, its guard and the hub topic are
// server.mjs's.

import { personIdNamespace } from '../person-id.mjs';

/** The person's own layout: this ConfigMap in their namespace. */
export const LAYOUT_STORE_MAP = 'my-work';
/** The cluster's default, everyone's without a layout of their own (home-layout.mjs MY_WORK_LAYOUT). */
export const LAYOUT_STORE_CLUSTER = { namespace: 'dev-system', name: 'dev-my-work' };
/** The key the YAML is under, in both. */
export const LAYOUT_STORE_KEY = 'layout.yaml';
export const LAYOUT_STORE_SOURCES = ['own', 'cluster', 'default'];
/** The largest layout taken: a ConfigMap holds 1 MiB, and the largest layout the registry allows is a few KB. */
export const LAYOUT_STORE_MAX = 64 * 1024;
const LAYOUT_STORE_MOVED = 'docs';

/**
 * The namespace the person's own layout is in, or '' while they have none of their own yet: a person scope
 * (person-scope.mjs, `moved(kind)`) or a record (`moved`, a list) whose `moved` has `docs`, and never the legacy record.
 */
export function layoutStoreOwn(person) {
  const namespace = personIdNamespace(person?.userId);

  if (!namespace || person.legacy) {
    return '';
  }
  const moved = typeof person.moved === 'function' ? !!person.moved(LAYOUT_STORE_MOVED) : Array.isArray(person.moved) && person.moved.includes(LAYOUT_STORE_MOVED);

  return moved ? namespace : '';
}

/**
 * Why a write's text is not a layout, or '' when it may be stored: what is needed for the page to read it at all.
 * What the page's checks would say about its widgets is left to them.
 */
export function layoutStoreCheck(text) {
  if (typeof text !== 'string') {
    return 'the layout is YAML text';
  }
  if (!text.trim()) {
    return 'the layout is empty; DELETE goes back to the default';
  }
  if (Buffer.byteLength(text, 'utf8') > LAYOUT_STORE_MAX) {
    return `the layout is larger than ${ LAYOUT_STORE_MAX } bytes`;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) {
    return 'the layout is not text';
  }
  // A mapping: its first line that is not blank, a comment or a document marker is `key:` or a flow mapping's `{`.
  const first = text.split('\n').map((line) => line.replace(/\r$/, '')).find((line) => line.trim() && !/^\s*#/.test(line) && !/^(---|%)/.test(line)) || '';

  if (!/^(\{|["']?[A-Za-z_][\w-]*["']?\s*:(\s|$))/.test(first)) {
    return 'the layout is not a YAML mapping (it starts with v: 1 and widgets:)';
  }

  return '';
}

/** A refusal with the status server.mjs answers it with. */
function layoutStoreRefusal(status, message) {
  return Object.assign(new Error(message), { status });
}

/**
 * The store, over `deps`:
 * - `read(namespace, name)`: the ConfigMap's `data`, or null when there is none (a 404); anything else rejects.
 * - `write(namespace, name, data, { owner })`: puts `data`'s keys into the ConfigMap, creating it, labeled with `owner`
 *   when one is given, when it is not there. Other keys (a README an agent kept beside the layout) stay.
 * - `remove(namespace, name)`: deletes the ConfigMap; none there is not a failure.
 *
 * Answers `{ place(person), read(person), write(person, text), remove(person) }`. `person` is a person scope or a
 * record with `owner`, `userId`, `moved` and `legacy`. Every answer is `{ layout, source }`, read after a write.
 */
export function layoutStoreFor(deps) {
  /** Where the person's writes go: their own, or the cluster's for the legacy record; null for anyone else. */
  const place = (person) => {
    const own = layoutStoreOwn(person);

    if (own) {
      return { namespace: own, name: LAYOUT_STORE_MAP, source: 'own' };
    }

    return person?.legacy ? { ...LAYOUT_STORE_CLUSTER, source: 'cluster' } : null;
  };
  const textOf = (data) => (typeof data?.[LAYOUT_STORE_KEY] === 'string' && data[LAYOUT_STORE_KEY].trim() ? data[LAYOUT_STORE_KEY] : '');

  const read = async(person) => {
    const own = layoutStoreOwn(person);

    // A failed read of the person's own is a failure, never the cluster's layout in its place: their page would
    // change to another layout on a hiccup, and back.
    if (own) {
      const text = textOf(await deps.read(own, LAYOUT_STORE_MAP));

      if (text) {
        return { layout: text, source: 'own' };
      }
    }
    const cluster = textOf(await deps.read(LAYOUT_STORE_CLUSTER.namespace, LAYOUT_STORE_CLUSTER.name));

    return cluster ? { layout: cluster, source: 'cluster' } : { layout: '', source: 'default' };
  };

  const writable = (person) => {
    const at = place(person);

    if (!at) {
      throw layoutStoreRefusal(409, 'Your layout is written once Workbench\'s update is finished.');
    }

    return at;
  };

  return {
    place,
    read,
    async write(person, text) {
      const why = layoutStoreCheck(text);

      if (why) {
        throw layoutStoreRefusal(400, why);
      }
      const at = writable(person);

      await deps.write(at.namespace, at.name, { [LAYOUT_STORE_KEY]: text }, { owner: at.source === 'own' ? String(person.owner || '') : '' });

      return read(person);
    },
    async remove(person) {
      const at = writable(person);

      await deps.remove(at.namespace, at.name);

      return read(person);
    },
  };
}
