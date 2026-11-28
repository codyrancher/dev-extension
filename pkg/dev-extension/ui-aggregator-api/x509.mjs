// X.509 certificates made in-process: the CA and the serving certificate ui-aggregator-api presents to
// the apiserver (serving-cert.mjs), and in the tests the front proxy's CA and client certificates.
//
// Node parses certificates (crypto.X509Certificate) and makes keys, but has no call that writes a
// certificate, and the service runs as one file with no node_modules. Shelling out to openssl would tie the
// service to a binary the image happens to carry; this is the DER of RFC 5280's TBSCertificate written
// directly, ECDSA P-256 with SHA-256, with only the fields and extensions a Go TLS client (the
// apiserver's aggregator) checks. A certificate this writes is read back by Node's own parser before
// anything uses it (serving-cert.mjs), and the tests run a TLS handshake with it.
//
// Node's crypto is taken with process.getBuiltinModule rather than an import: the packer
// (scripts/server-bundle.mjs) inlines this file into the server's scope and leaves an import in place,
// so a module importing a builtin the server also imports under the same name would be a duplicate
// declaration, a syntax error.

const uiAggCrypto = process.getBuiltinModule('node:crypto');

function uiAggDerLength(n) {
  if (n < 0x80) {
    return Buffer.from([n]);
  }
  const bytes = [];

  for (let v = n; v > 0; v = Math.floor(v / 256)) {
    bytes.unshift(v % 256);
  }

  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** One DER element: its tag, its length and its contents, which may be several elements already encoded. */
function uiAggDer(tag, ...parts) {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)));

  return Buffer.concat([Buffer.from([tag]), uiAggDerLength(body.length), body]);
}

const uiAggSeq = (...parts) => uiAggDer(0x30, ...parts);

/** An unsigned big-endian number as a DER INTEGER: no redundant leading zero, and one added when the top bit is set. */
function uiAggInt(bytes) {
  let b = Buffer.from(bytes);

  while (b.length > 1 && b[0] === 0 && !(b[1] & 0x80)) {
    b = b.subarray(1);
  }

  return uiAggDer(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}

function uiAggOid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const out = [40 * arcs[0] + arcs[1]];

  for (const arc of arcs.slice(2)) {
    const group = [arc % 128];

    for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) {
      group.unshift(0x80 | (v % 128));
    }
    out.push(...group);
  }

  return uiAggDer(0x06, Buffer.from(out));
}

/** RFC 5280 section 4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050, seconds and a Z in both. */
function uiAggTime(ms) {
  const date = new Date(ms);
  const digits = date.toISOString().replace(/[-:T]/g, '').slice(0, 14);

  return date.getUTCFullYear() < 2050 ? uiAggDer(0x17, Buffer.from(`${ digits.slice(2) }Z`)) : uiAggDer(0x18, Buffer.from(`${ digits }Z`));
}

/** A Name holding one common name, which is all either end checks here. */
const uiAggName = (commonName) => uiAggSeq(uiAggDer(0x31, uiAggSeq(uiAggOid('2.5.4.3'), uiAggDer(0x0c, Buffer.from(commonName, 'utf8')))));

/** One extension: its OID, whether it is critical, and its value's DER wrapped in an OCTET STRING. */
const uiAggExt = (oid, critical, value) => uiAggSeq(uiAggOid(oid), ...(critical ? [uiAggDer(0x01, Buffer.from([0xff]))] : []), uiAggDer(0x04, value));

const UI_AGG_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const UI_AGG_USAGES = {
  // keyUsage bits, numbered from the first byte's top bit: digitalSignature (0), keyCertSign (5),
  // cRLSign (6). The leading byte is how many of the last byte's low bits are unused, which DER
  // requires to be the minimum, and Go refuses padding bits that are set.
  ca:     { keyUsage: [1, 0x86], extKeyUsage: [] },
  server: { keyUsage: [7, 0x80], extKeyUsage: ['1.3.6.1.5.5.7.3.1'] },
  client: { keyUsage: [7, 0x80], extKeyUsage: ['1.3.6.1.5.5.7.3.2'] },
};

/** A key's identifier, for the subject and authority key identifier extensions: SHA-1 of its SPKI (RFC 7093). */
function uiAggKeyId(publicKey) {
  return uiAggCrypto.createHash('sha1').update(publicKey.export({ type: 'spki', format: 'der' })).digest();
}

/** A new ECDSA P-256 key pair, as Node KeyObjects. */
export function uiAggKeyPair() {
  return uiAggCrypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
}

/** A private key as the PEM a Secret holds. */
export function uiAggKeyPem(privateKey) {
  return privateKey.export({ type: 'pkcs8', format: 'pem' });
}

/** Every certificate in a PEM bundle, each as its own PEM text ending in a newline. */
export function uiAggPemBlocks(text) {
  return (String(text || '').match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) || []).map((block) => `${ block.trim() }\n`);
}

/** Node's parse of a PEM certificate, or null when it is not one. */
export function uiAggParseCert(pem) {
  try {
    return pem ? new uiAggCrypto.X509Certificate(pem) : null;
  } catch {
    return null;
  }
}

/** Node's parse of a PEM private key, or null when it is not one. */
export function uiAggParseKey(pem) {
  try {
    return pem ? uiAggCrypto.createPrivateKey(pem) : null;
  } catch {
    return null;
  }
}

/** The common name of a certificate this module made, which is the only name in its subject. */
export function uiAggCommonName(cert) {
  return String(cert?.subject || '').split('\n').map((line) => line.trim()).find((line) => line.startsWith('CN='))?.slice(3) || '';
}

/**
 * A certificate, as PEM.
 *
 * `usage` is `ca` (a CA that signs, self-signed when `issuer` is absent), `server` (a TLS server's,
 * naming `dnsNames`) or `client` (a TLS client's, as the front proxy presents). `issuer` is the CA's
 * `{ commonName, publicKey }`; `signingKey` is the private key that signs: the CA's, or the
 * certificate's own for a self-signed CA. Times are milliseconds since the epoch.
 */
export function uiAggCertificate({
  commonName, publicKey, signingKey, issuer = null, usage, dnsNames = [], notBefore, notAfter,
}) {
  const kind = UI_AGG_USAGES[usage];

  if (!kind) {
    throw new Error(`uiAggCertificate: no such usage ${ usage }`);
  }
  const serial = uiAggCrypto.randomBytes(16);

  // Positive and non-zero, as RFC 5280 requires and Go checks.
  serial[0] = (serial[0] & 0x7f) || 1;
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const extensions = [
    uiAggExt('2.5.29.19', true, usage === 'ca' ? uiAggSeq(uiAggDer(0x01, Buffer.from([0xff]))) : uiAggSeq()),
    uiAggExt('2.5.29.15', true, uiAggDer(0x03, Buffer.from(kind.keyUsage))),
    ...(kind.extKeyUsage.length ? [uiAggExt('2.5.29.37', false, uiAggSeq(...kind.extKeyUsage.map(uiAggOid)))] : []),
    ...(dnsNames.length ? [uiAggExt('2.5.29.17', false, uiAggSeq(...dnsNames.map((name) => uiAggDer(0x82, Buffer.from(name, 'ascii')))))] : []),
    uiAggExt('2.5.29.14', false, uiAggDer(0x04, uiAggKeyId(publicKey))),
    uiAggExt('2.5.29.35', false, uiAggSeq(uiAggDer(0x80, uiAggKeyId(issuer ? issuer.publicKey : publicKey)))),
  ];
  const algorithm = uiAggSeq(uiAggOid(UI_AGG_ECDSA_SHA256));
  const tbs = uiAggSeq(
    uiAggDer(0xa0, uiAggInt([2])),
    uiAggInt(serial),
    algorithm,
    uiAggName(issuer ? issuer.commonName : commonName),
    uiAggSeq(uiAggTime(notBefore), uiAggTime(notAfter)),
    uiAggName(commonName),
    spki,
    uiAggDer(0xa3, uiAggSeq(...extensions)),
  );
  // DER-encoded ECDSA, which is what an X.509 signature value holds.
  const signature = uiAggCrypto.sign('sha256', tbs, { key: signingKey, dsaEncoding: 'der' });
  const der = uiAggSeq(tbs, algorithm, uiAggDer(0x03, Buffer.from([0]), signature));
  const lines = der.toString('base64').match(/.{1,64}/g).join('\n');

  return `-----BEGIN CERTIFICATE-----\n${ lines }\n-----END CERTIFICATE-----\n`;
}
