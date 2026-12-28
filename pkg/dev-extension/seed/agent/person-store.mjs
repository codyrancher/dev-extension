#!/usr/bin/env node
// The secret store of the person this pod is, read by name (multi-user phase 2, P2.14; I5).
//
// The pod is shared, and its kubectl can list every store in dev-system, so "the first store with the key in it" was
// whoever's store sorted first. The person comes from dev-api instead: GET $API/me answers for the pod's own person,
// the record naming dev-agents/agent, and the store is that person's `dev-u-<id>/secrets` once the record's `moved`
// has `secrets`. Nothing else is read (R2, P2.15): before Finish /me answers 409, and a record whose store has not
// moved gets no store, never the old one in dev-system that R1 read, which is kept only as it was at the copy.
//
// Imported by rancher-ec2.mjs and mcp-sync.mjs (both in /seed beside it), and runnable as
// `node /seed/person-store.mjs <KEY>`, which prints that one value and nothing else. Synchronous (curl and kubectl), so
// a synchronous caller can ask too.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PERSON_STORE_API = 'http://dev-api.dev-system.svc.cluster.local:8080';

/**
 * Where the store of the person a GET /me answer is for is: `{ namespace, name }`, or null when it names nobody or
 * their store has not moved yet.
 */
export function personStorePlace(me) {
  const id = String(me?.userId || '');

  if (!Array.isArray(me?.moved) || !me.moved.includes('secrets')) {
    return null;
  }

  return /^[a-z0-9]([a-z0-9-]{0,55}[a-z0-9])?$/.test(id) ? { namespace: `dev-u-${ id }`, name: 'secrets' } : null;
}

/** GET $API/me, or null when dev-api does not answer it. */
export function personStoreMe({ api = process.env.CLAUDE_HARNESS_API || PERSON_STORE_API } = {}) {
  try {
    return JSON.parse(execFileSync('curl', ['-s', '-f', '-m', '10', `${ api }/me`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
}

/**
 * The person's store's data, values still base64; {} when there is no person or no store, and `unread` when dev-api or
 * the store did not answer, for a caller who must not take that for a store with nothing in it.
 */
export function personStoreData({ me = personStoreMe(), unread = {} } = {}) {
  const place = personStorePlace(me);

  if (!place) {
    return me ? {} : unread;
  }
  try {
    const secret = JSON.parse(execFileSync('kubectl', ['get', 'secret', '-n', place.namespace, place.name, '-o', 'json'], {
      encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    }));

    return secret?.data && typeof secret.data === 'object' ? secret.data : {};
  } catch {
    return unread;
  }
}

/** One value of the person's store, decoded; '' when it is not set. */
export function personStoreValue(key, data = personStoreData()) {
  return data[key] ? Buffer.from(data[key], 'base64').toString('utf8').trim() : '';
}

const invoked = (() => {
  try {
    return realpathSync(process.argv[1] || '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (invoked && process.argv[2]) {
  process.stdout.write(personStoreValue(process.argv[2]));
}
