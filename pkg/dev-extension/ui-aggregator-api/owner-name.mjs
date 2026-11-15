// A Rancher principal as the name of its person's secret store: `dev-secrets-<this>`. One rule for the
// two places that must agree on it: the page, which names the store it reads and writes after the
// principal Rancher says it is (api.ts, currentOwner), and ui-aggregator-api, which writes a store only
// for the person whose principal names it (kube-writes.mjs). A plain module with no imports, so webpack
// and the packer both take it as it is; the packer inlines it into the server's scope, which is why
// its names start with uiAgg/UI_AGG_.

/** Kubernetes' name limit is 63; this leaves room for the `dev-secrets-` the store prefixes. */
const UI_AGG_OWNER_MAX = 40;

/**
 * A short, stable fingerprint of a string, as lowercase base 36.
 *
 * FNV-1a, because it needs to be synchronous (SubtleCrypto is not) and it is disambiguating names
 * rather than protecting anything. Eight characters of it is enough that two principals sharing a
 * forty character prefix do not also share this.
 */
function uiAggFingerprint(value) {
  let hash = 0x811c9dc5;

  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash.toString(36).padStart(7, '0').slice(0, 8);
}

/**
 * A principal id, as something a Secret can actually be named after.
 *
 * A Secret name is an RFC 1123 subdomain: lowercase letters, digits, dashes and dots, starting and
 * ending on a letter or a digit. Underscore is not in that set, and every principal that is not a local
 * user has one: `github_user://12345678` became `dev-secrets-github_user---12345678`, which the
 * apiserver rejects. The trim is after the truncation as well as before it, because a principal cut at
 * forty characters can land on a dash or a dot. Long principals keep a fingerprint of the whole thing
 * rather than only their first forty characters: Active Directory principals are a distinguished name,
 * so two people in one organisational unit agree for far longer than that, and truncated they would
 * become one Secret, the second person's save overwriting the first person's tokens.
 *
 * @param {string} value
 * @returns {string}
 */
export function uiAggOwnerName(value) {
  const cleaned = (value || 'anonymous').toLowerCase().replace(/[^a-z0-9.-]/g, '-');
  const trim = (text) => text.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

  if (cleaned.length <= UI_AGG_OWNER_MAX) {
    return trim(cleaned) || 'anonymous';
  }

  return `${ trim(cleaned.slice(0, UI_AGG_OWNER_MAX - 9)) }-${ uiAggFingerprint(value) }`;
}
