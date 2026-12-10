#!/usr/bin/env node
// The secret store of the person this pod is, read by name (multi-user phase 2, P2.14; I5).
//
// The pod is shared, and its kubectl can list every store in dev-system, so "the first store with the key in it" was
// whoever's store sorted first. The person comes from dev-api instead: GET $API/me answers for the pod's own person
// (the legacy record's before Finish, the record naming dev-agents/agent after it), and the store is where the page
// reads its own (api.ts personDocPlace, me-record.mjs): `dev-u-<id>/secrets` once the record's `moved` has `secrets`,
// else `dev-system/dev-secrets-<owner>`. Whether /me answers decides nothing: before adoption, between person-adopt
// and secret-store, and after an Undo, it answers and the store has not moved.
//
// Imported by rancher-ec2.mjs and mcp-refresh.mjs (both in /seed beside it), and run by figma-mcp.sh as
// `node /seed/person-store.mjs <KEY>`, which prints that one value and nothing else. Synchronous (curl and kubectl), so
// a synchronous caller can ask too.
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const PERSON_STORE_API = 'http://dev-api.dev-system.svc.cluster.local:8080';

/** Where the store of the person a GET /me answer is for is: `{ namespace, name }`, or null when it names nobody. */
export function personStorePlace(me) {
  const owner = String(me?.owner || '');
  const id = String(me?.userId || '');

  if (Array.isArray(me?.moved) && me.moved.includes('secrets')) {
    return /^[a-z0-9]([a-z0-9-]{0,55}[a-z0-9])?$/.test(id) ? { namespace: `dev-u-${ id }`, name: 'secrets' } : null;
  }
  const name = `dev-secrets-${ owner }`;

  return owner && name.length <= 253 && /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(name) ? { namespace: 'dev-system', name } : null;
}

/** GET $API/me, or null when dev-api does not answer it. */
export function personStoreMe({ api = process.env.CLAUDE_HARNESS_API || PERSON_STORE_API } = {}) {
  try {
    return JSON.parse(execFileSync('curl', ['-s', '-f', '-m', '10', `${ api }/me`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
}

/** The person's store's data, values still base64; {} when there is no person, no store, or it cannot be read. */
export function personStoreData({ me = personStoreMe() } = {}) {
  const place = personStorePlace(me);

  if (!place) {
    return {};
  }
  try {
    const secret = JSON.parse(execFileSync('kubectl', ['get', 'secret', '-n', place.namespace, place.name, '-o', 'json'], {
      encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
    }));

    return secret?.data && typeof secret.data === 'object' ? secret.data : {};
  } catch {
    return {};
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
