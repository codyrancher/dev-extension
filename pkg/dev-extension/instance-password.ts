/**
 * A provisioned Rancher's admin password, from the page (instance-password.mjs has the rules): read from the
 * instance's own Secret `rancher-admin` through this Rancher's proxy to the instance's cluster, copied and never
 * drawn. Nothing here writes.
 */
import { devFetch, clusterBase } from './api';
import { INSTANCE_PASSWORD_SECRET, INSTANCE_PASSWORD_NAMESPACE, instancePasswordOf } from './instance-password.mjs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const randomBytes = (n: number) => (globalThis.crypto || window.crypto).getRandomValues(new Uint8Array(n));
const secretPath = (clusterId: string) => `${ clusterBase(clusterId) }/api/v1/namespaces/${ INSTANCE_PASSWORD_NAMESPACE }/secrets/${ INSTANCE_PASSWORD_SECRET }`;

/** The instance's Secret: the object, null when it has none (404), undefined when its cluster could not be asked. */
export async function readInstanceSecret(clusterId: string): Promise<Json> {
  if (!clusterId) {
    return undefined;
  }
  try {
    return await devFetch(secretPath(clusterId), { timeoutMs: 10_000 });
  } catch (e: Json) {
    return Number(e?.status) === 404 ? null : undefined;
  }
}

/** Put the instance's admin password on the clipboard. Throws when there is none to copy. */
export async function copyInstancePassword(clusterId: string): Promise<void> {
  const password = instancePasswordOf(await readInstanceSecret(clusterId));

  if (!password) {
    throw new Error('This Rancher has no password of its own yet.');
  }
  await navigator.clipboard.writeText(password);
}

/** A new instance's values with its own admin password (ranchers.ts, createRancherInstance). */
export { instancePasswordValues } from './instance-password.mjs';
export const newInstanceRandomBytes = randomBytes;
