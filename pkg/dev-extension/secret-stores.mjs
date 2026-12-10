// One key out of the per-person secret stores in dev-system: the rule, in one place.
//
// There is one store per person (`dev-secrets-<owner>`, labelled `dev.rancher.io/kind=secrets`),
// written by the Settings page. external-services-api reads GH_TOKEN from them, which since step B1
// is the only process that acts on GitHub with it, and since step B2 JIRA_TOKEN and CONFLUENCE_TOKEN
// for the same reason; dev-api reads the rest (the VPN's login, the git identity) and GH_TOKEN for
// one purpose left, the workspace's environment, until step B3's credential helper replaces that.
// Both inline this module, so the two cannot come to disagree about whose credential a call is made
// with.
//
// Neither service can tell which person is calling on the path a browser reaches it by: the
// apiserver's service proxy authenticates the user and then opens its own connection. So a caller
// that can be placed - an agent in a workspace whose Installation names its owner - is answered with
// that person's store; the rest with the store `DEV_SECRET_OWNER` names; and with no name, the only
// store there is. Two stores and no name is refused rather than guessed at: a coin toss between two
// people's credentials would act as the wrong person and look like it worked.

/**
 * @param {object[]} items the store Secrets, as one LIST returned them
 * @param {string} key the data key wanted, e.g. GH_TOKEN
 * @param {string} caller whose workspace the call came from, '' when it cannot be placed
 * @param {string} owner the standing answer for calls nobody can place (DEV_SECRET_OWNER), or ''
 * @returns {string} the value, '' when no store holds it; throws (status 409) when it cannot choose
 */
export function secretFromList(items, key, caller = '', owner = '') {
  const holding = (items || []).filter((secret) => secret?.data?.[key]);
  const value = (secret) => Buffer.from(secret.data[key], 'base64').toString('utf8').trim();

  if (!holding.length) {
    return '';
  }

  // Whose workspace or page the call came from, when it can be placed. This outranks the standing
  // owner: DEV_SECRET_OWNER is an answer for calls nobody can place, and a call that can be placed is
  // answered with that person's credentials or none (onboarding P3, P-6): it never borrows another
  // person's, so somebody with no token of their own is asked for theirs rather than acting as someone else.
  if (caller) {
    const theirs = holding.find((secret) => secret.metadata?.name === `dev-secrets-${ caller }`);

    return theirs ? value(theirs) : '';
  }

  const named = String(owner || '').trim();

  if (named) {
    const store = holding.find((secret) => secret.metadata?.name === named || secret.metadata?.name === `dev-secrets-${ named }`);

    return store ? value(store) : '';
  }

  if (holding.length > 1) {
    throw Object.assign(new Error([
      `${ holding.length } secret stores hold ${ key } and this service cannot tell which person is calling.`,
      `Set DEV_SECRET_OWNER on the dev-api Deployment to one of: ${ holding.map((s) => s.metadata?.name).join(', ') }.`,
    ].join(' ')), { status: 409 });
  }

  return value(holding[0]);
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
