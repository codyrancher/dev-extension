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

  // Whose workspace the call came from, when it came from one. This outranks the standing owner:
  // DEV_SECRET_OWNER is an answer for calls nobody can place, and a call that can be placed should
  // be answered with that person's credentials, not with the default person's.
  if (caller) {
    const theirs = holding.find((secret) => secret.metadata?.name === `dev-secrets-${ caller }`);

    if (theirs) {
      return value(theirs);
    }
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
