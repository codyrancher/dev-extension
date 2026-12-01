// A provisioned Rancher's admin password (P2's design section 3, carried from P1): made for each new instance when
// it is created, never one shared literal, and kept in the instance's own Secret `rancher-admin` (cattle-system, on
// the instance's cluster, rendered by its bundle from the Installation's `adminPassword`). The page copies it, never
// draws it. An instance made before this has none, and nothing here changes it (the person, 2026-11-30: no "Set a
// new password" on the instances).
//
// Pure, for the node tests: the page's side (instance-password.ts) reads the Secret through Rancher.
import { toolPasswordNew, TOOL_PASSWORD_LENGTH } from './tool-password.mjs';

/** The Secret on the instance's own cluster, its namespace and its key: the same names as a Rancher tool's. */
export const INSTANCE_PASSWORD_SECRET = 'rancher-admin';
export const INSTANCE_PASSWORD_NAMESPACE = 'cattle-system';
export const INSTANCE_PASSWORD_KEY = 'password';
export const INSTANCE_PASSWORD_LENGTH = TOOL_PASSWORD_LENGTH;

/** A new instance's values with its own password, from `randomBytes(n)`. */
export function instancePasswordValues(values, randomBytes) {
  return { ...values, adminPassword: toolPasswordNew(randomBytes) };
}

/** The password a `rancher-admin` Secret holds, '' when it holds none (an instance made before passwords were its own). */
export function instancePasswordOf(secret) {
  const plain = secret?.stringData?.[INSTANCE_PASSWORD_KEY];

  if (plain) {
    return String(plain);
  }
  const encoded = secret?.data?.[INSTANCE_PASSWORD_KEY];

  try {
    return encoded ? (typeof atob === 'function' ? atob(String(encoded)) : Buffer.from(String(encoded), 'base64').toString('utf8')) : '';
  } catch {
    return '';
  }
}

/**
 * Where an instance stands: `unknown` until its Secret could be asked for (not up, or not reachable), `own` when it
 * holds a password of its own, `shared` when it holds none, which is every instance made before this change.
 */
export function instancePasswordState(secret) {
  if (secret === undefined) {
    return 'unknown';
  }

  return instancePasswordOf(secret) ? 'own' : 'shared';
}

/** The line under a Rancher the first time its card opens: how to sign in (P2's design section 3). */
export const INSTANCE_PASSWORD_FIRST = 'Sign in as admin with the password from the menu.';
