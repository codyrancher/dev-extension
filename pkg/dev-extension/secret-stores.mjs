// One key out of the per-person secret stores in dev-system: the rule, in one place.
//
// There is one store per person (`dev-secrets-<owner>`, labelled `dev.rancher.io/kind=secrets`), written by the
// Settings page until multi-user phase 2 moved each into its person's own namespace (dev-api/migrate-p2-store.mjs).
// dev-api still reads one in its old place for a person whose record does not name `secrets` yet, and only theirs.
//
// A read names its person, and is answered from their store or with nothing (onboarding P3, P-6; multi-user I5): it
// never borrows another person's, so somebody with no token of their own is asked for theirs rather than acting as
// someone else. A read that names nobody gets nothing. R1's answers for those (the standing owner's store, else the
// only one, else a refusal) went in R2 (P2.15).

/**
 * @param {object[]} items the store Secrets, as one LIST returned them
 * @param {string} key the data key wanted, e.g. GH_TOKEN
 * @param {string} caller whose the read is, '' for nobody
 * @returns {string} the value, '' when their store does not hold it or the read names nobody
 */
export function secretFromList(items, key, caller = '') {
  const theirs = caller ? (items || []).find((secret) => secret?.metadata?.name === `dev-secrets-${ caller }` && secret.data?.[key]) : null;

  return theirs ? Buffer.from(theirs.data[key], 'base64').toString('utf8').trim() : '';
}

/** Kubernetes' name limit is 63; this leaves room for the `dev-secrets-` the store prefixes. */
const SECRET_STORE_OWNER_MAX = 40;

/**
 * A principal as its store's owner name, `dev-secrets-<this>`: ui-aggregator-api/owner-name.mjs's rule, which this
 * must not disagree with (tests/p3-connections.test.mjs holds the two equal). A copy, because the services' packer
 * inlines only a sibling or a parent's module, and the aggregator's is neither for dev-api.
 */
export function secretStoreOwnerName(value) {
  const cleaned = (value || 'anonymous').toLowerCase().replace(/[^a-z0-9.-]/g, '-');
  const trim = (text) => text.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

  if (cleaned.length <= SECRET_STORE_OWNER_MAX) {
    return trim(cleaned) || 'anonymous';
  }
  let hash = 0x811c9dc5;

  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `${ trim(cleaned.slice(0, SECRET_STORE_OWNER_MAX - 9)) }-${ hash.toString(36).padStart(7, '0').slice(0, 8) }`;
}

/**
 * Whose store a page's request is answered from (onboarding P3, P-6): the person the aggregator vouched for,
 * `{ username, extra: { principalid } }`, as the owner of the first store named for one of their principals; with
 * none, their canonical owner name, so a person with no store of their own is answered with nothing rather than with
 * somebody else's.
 *
 * `local://<username>` comes first (multi-user I2): it is person-id.mjs's personIdCanonical, the owner name every
 * other place derives, written out here because person-id.mjs imports this module. The other principals come after
 * it, so a store kept under a name derived before I2 (a GitHub principal's) is still found until it is moved.
 */
export function secretOwnerForPerson(items, person) {
  const principals = [...(person?.username ? [`local://${ person.username }`] : []), ...(Array.isArray(person?.extra?.principalid) ? person.extra.principalid : [])];
  const names = [...new Set(principals.map((p) => secretStoreOwnerName(p)))];
  const have = new Set((items || []).map((secret) => String(secret?.metadata?.name || '')));

  return names.find((n) => have.has(`dev-secrets-${ n }`)) || names[0] || '';
}
