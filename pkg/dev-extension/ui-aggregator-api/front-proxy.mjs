// Who is calling ui-aggregator-api, as the apiserver's front proxy says.
//
// An aggregated API is reached through the apiserver: the person's request is authenticated and
// authorized there (through Rancher, which impersonates the logged-in Rancher user to the local
// apiserver), and the aggregator forwards it here over TLS with a client certificate of its own (the
// "front proxy" certificate) and the person's identity in headers: X-Remote-User, one X-Remote-Group
// per group and X-Remote-Extra-<key> per extra value. The headers are worth exactly as much as the
// certificate that carried them, so this follows Kubernetes' own request-header authenticator
// (k8s.io/apiserver, authentication/request/headerrequest):
//
//   - the client certificate must chain to `requestheader-client-ca-file`; the TLS layer checks that
//     against the CA this module hands it (aggregator.mjs), and this reads its verdict;
//   - its common name must be one of `requestheader-allowed-names`, when that list is not empty;
//   - then the username is the first non-empty value of the username headers, the groups every value
//     of the group headers, and the extra every header under the extra prefixes, its key lower-cased
//     and percent-decoded, its values as they came.
//
// All of it is read from kube-system's `extension-apiserver-authentication` ConfigMap, which the
// apiserver publishes for exactly this; nothing here names a header of its own. A request without the
// certificate, with one from another CA, or with an allowed certificate and no username is refused:
// unlike the library, nothing falls through to a bearer token or to anonymous, because nothing but the
// front proxy should be calling this. The apiserver's services and pods proxies present no client
// certificate at all, so a request sent through them (with any headers it likes) is refused too.
//
// Pure: the TLS verdict and the headers are handed in, so the tests drive it with real certificates
// over a real handshake and without one. Since step C2 the process acts as the identities this makes
// (impersonate.mjs), so each is frozen and remembered here, and only one remembered here is acted as.

/** Where the apiserver publishes its front proxy's CA and header names. */
export const UI_AGG_AUTH_NAMESPACE = 'kube-system';
export const UI_AGG_AUTH_CONFIGMAP = 'extension-apiserver-authentication';

/** A ConfigMap value that is a JSON list of strings, or [] when it is absent or not one. */
function uiAggJsonList(text) {
  try {
    const value = JSON.parse(String(text || '[]'));

    return Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * The front proxy's settings from the ConfigMap's data, or null when it does not configure one (no CA,
 * or no username header): then nothing can be authenticated, and every request is refused.
 */
export function uiAggFrontProxyConfig(data) {
  const ca = String(data?.['requestheader-client-ca-file'] || '');
  const usernameHeaders = uiAggJsonList(data?.['requestheader-username-headers']).map((h) => h.toLowerCase());

  if (!ca.includes('-----BEGIN CERTIFICATE-----') || !usernameHeaders.length) {
    return null;
  }

  return {
    ca,
    allowedNames:  uiAggJsonList(data['requestheader-allowed-names']),
    usernameHeaders,
    // Newer apiservers may also publish a UID header (requestheader-uid-headers); absent, there is none.
    uidHeaders:    uiAggJsonList(data['requestheader-uid-headers']).map((h) => h.toLowerCase()),
    groupHeaders:  uiAggJsonList(data['requestheader-group-headers']).map((h) => h.toLowerCase()),
    extraPrefixes: uiAggJsonList(data['requestheader-extra-headers-prefix']).map((h) => h.toLowerCase()),
  };
}

/** What a refusal says, by why: the message a caller reads in the 401's Status. */
const UI_AGG_REFUSALS = {
  'no-front-proxy':      'the front proxy\'s settings (kube-system/extension-apiserver-authentication) have not been read, so no request can be authenticated',
  'no-certificate':      'no client certificate: this API answers only the apiserver\'s front proxy',
  'untrusted':           'the client certificate is not signed by the front proxy\'s CA (requestheader-client-ca-file)',
  'name-not-allowed':    'the client certificate\'s common name is not one of requestheader-allowed-names',
  'no-username':         'the front proxy named no user',
};

/** The message for a refusal's reason. */
export function uiAggRefusalMessage(why) {
  return `${ UI_AGG_REFUSALS[why] || why }; call it through the apiserver instead`;
}

/**
 * The identities this module made, and so the only ones the process may act as (impersonate.mjs).
 * A WeakSet rather than a flag on the object, because a flag could be copied onto an object built
 * from a request body; membership cannot.
 */
const uiAggVouchedFor = new WeakSet();

/** Whether `identity` is one uiAggIdentity made for a request the front proxy carried. */
export function uiAggVouched(identity) {
  return !!identity && typeof identity === 'object' && uiAggVouchedFor.has(identity);
}

/** Every non-empty value of the named headers, in order, each header line one value. */
function uiAggHeaderValues(headers, names) {
  return names.flatMap((name) => (headers[name] || []).map((value) => String(value).trim()).filter(Boolean));
}

/**
 * The caller, or why not.
 *
 * `tls` is what the handshake established: `hasCertificate`, `authorized` (the certificate chains to
 * the front proxy's CA, as Node's TLS layer checked it) and `commonName`. `headers` is every header as
 * a list of its lines (Node's `req.headersDistinct`), so two X-Remote-Group lines are two groups and a
 * group name with a comma in it stays one. Answers `{ user: { username, uid, groups, extra },
 * frontProxy }` or `{ refused }`.
 */
export function uiAggIdentity(tls, headers, config) {
  if (!config) {
    return { refused: 'no-front-proxy' };
  }
  if (!tls?.hasCertificate) {
    return { refused: 'no-certificate' };
  }
  if (!tls.authorized) {
    return { refused: 'untrusted' };
  }
  if (config.allowedNames.length && !config.allowedNames.includes(tls.commonName)) {
    return { refused: 'name-not-allowed' };
  }
  const username = uiAggHeaderValues(headers, config.usernameHeaders)[0];

  if (!username) {
    return { refused: 'no-username' };
  }
  const extra = {};

  for (const [name, lines] of Object.entries(headers || {})) {
    const prefix = config.extraPrefixes.find((p) => name.startsWith(p) && name.length > p.length);

    if (!prefix) {
      continue;
    }
    let key = name.slice(prefix.length);

    try {
      key = decodeURIComponent(key).toLowerCase();
    } catch {
      // The library keeps a key it cannot unescape as it came; so does this.
    }
    extra[key] = [...(extra[key] || []), ...lines.map(String)];
  }
  const uid = uiAggHeaderValues(headers, config.uidHeaders)[0] || '';
  // Frozen all the way down: the process may act as this identity (impersonate.mjs), so nothing that
  // handles the request afterwards can change who it names.
  const identity = Object.freeze({
    user: Object.freeze({
      username,
      ...(uid ? { uid } : {}),
      groups: Object.freeze(uiAggHeaderValues(headers, config.groupHeaders)),
      extra:  Object.freeze(Object.fromEntries(Object.entries(extra).map(([key, values]) => [key, Object.freeze(values)]))),
    }),
    frontProxy: tls.commonName,
  });

  uiAggVouchedFor.add(identity);

  return identity;
}
