// Which Rancher user a Workbench owner name is, and where that person's private things are kept (multi-user P1.6).
//
// Records name their person by an owner name (the `dev.rancher.io/owner` label), derived from one of the person's
// principals by secret-stores.mjs's rule: `local://user-abcde` becomes `local---user-abcde`. Their private namespace is
// named by their Rancher user id instead (`dev-u-<id>`, spec 2.2), so whoever holds an owner name and wants that
// namespace has to turn the one into the other. A local principal carries the id in its name; any other (GitHub, an
// OIDC provider) names the user only through the user's `principalIds`, so the users are read for it.
//
// Shared by dev-api, which keeps the person's workspace token (dev-api/person-namespace.mjs), and external-services-api,
// which hands it to a workspace's command (ext-api/credential-service.mjs): one rule, or the two would look in
// different places. Inlined into both, so every top-level name starts with `personId` or `PERSON_ID_`.
import { secretStoreOwnerName } from './secret-stores.mjs';

/** A person's private namespace is this and their Rancher user id (spec 2.2, D8). */
export const PERSON_ID_NAMESPACE_PREFIX = 'dev-u-';
/** The Secret in it that holds the one Rancher token every workspace of theirs runs on. */
export const PERSON_ID_TOKEN_SECRET = 'workspace-token';
/** A Rancher token as Rancher mints it, `<name>:<key>`. */
export const PERSON_ID_TOKEN_SHAPE = /^[A-Za-z0-9_-]+:[A-Za-z0-9]+$/;
/** The person's secret store in it (multi-user phase 2): read by name, so a reader needs no `list`. */
export const PERSON_ID_STORE_SECRET = 'secrets';
/** Their person record in it, a ConfigMap (phase 2, dev-api/person-record.mjs). */
export const PERSON_ID_RECORD = 'person';

/** A Rancher user id that fits in a namespace name after the prefix: `user-abcde`, `u-abcdefgh`. */
export function personIdValid(id) {
  return /^[a-z0-9]([a-z0-9-]{0,55}[a-z0-9])?$/.test(String(id || ''));
}

/**
 * The one owner name of Rancher user `id` (I2), '' for something that is not a user id. It is the name of the user's
 * local principal, which every Rancher user has whatever provider they sign in with, so a person who signs in with
 * GitHub is `local---<id>` as a local user is, and not the GitHub principal Rancher happens to list first.
 */
export function personIdCanonical(id) {
  return personIdValid(id) ? secretStoreOwnerName(`local://${ id }`) : '';
}

/** The private namespace of user `id`, or '' for something that is not a user id. */
export function personIdNamespace(id) {
  return personIdValid(id) ? `${ PERSON_ID_NAMESPACE_PREFIX }${ id }` : '';
}

/**
 * The Rancher user id an owner name is, or '' when it names nobody. `users` is a list of
 * users.management.cattle.io (`{ items }`), needed only for an owner that is not a local principal; without it such
 * an owner is ''. A local owner is never looked up: its id is in its name.
 */
export function personIdOf(owner, users = null) {
  const name = String(owner || '');
  const local = /^local---([a-z0-9-]+)$/.exec(name);

  if (local) {
    return personIdValid(local[1]) ? local[1] : '';
  }
  if (!name) {
    return '';
  }
  for (const user of users?.items || []) {
    const id = String(user?.metadata?.name || '');

    if (personIdValid(id) && (user?.principalIds || []).some((principal) => secretStoreOwnerName(principal) === name)) {
      return id;
    }
  }

  return '';
}
