// ui-aggregator-api's TLS: a CA and a serving certificate, made by the process itself and kept in a
// Secret it writes, `dev-system/ui-aggregator-api-tls`. The APIService's caBundle is the CA's
// certificate, which the page reads from the serving pod when it creates the APIService and the
// process keeps current after that (aggregator.mjs).
//
// Why the process makes them, and not the page or a tool:
//   - The private keys never leave the cluster. The page would have to make them in the browser and
//     send them over Rancher's proxy into a Secret, and they would sit in the tab's memory meanwhile;
//     nothing about them is in the page bundle or in a ConfigMap either way.
//   - Renewal needs no page. A serving certificate that expires while nobody has a tab open would
//     otherwise take the APIService down with it, and with it namespace deletion on the whole cluster.
//   - It is the one process that serves them, so it is the one that knows which it is serving.
//
// Lifetimes: the CA ten years, the serving certificate one. The serving certificate is renewed from
// the same CA 60 days before it ends, which changes nothing the apiserver holds (the caBundle names
// the CA, not the leaf). The CA is replaced a year before it ends, or when it is missing or unusable;
// the old one stays in the bundle (`ca-previous.crt`) while it is still valid, so a process still
// serving a certificate from it - the other pod of a rolling update - is still trusted.
//
// Pure decisions over the Secret's decoded data; aggregator.mjs does the reading and writing.

import { UI_AGG_NAME } from './names.mjs';
import {
  uiAggKeyPair, uiAggKeyPem, uiAggCertificate, uiAggPemBlocks, uiAggParseCert, uiAggParseKey, uiAggCommonName,
} from './x509.mjs';

const UI_AGG_DAY_MS = 86_400_000;

export const UI_AGG_CA_DAYS = 3650;
export const UI_AGG_CA_RENEW_DAYS = 365;
export const UI_AGG_SERVING_DAYS = 365;
export const UI_AGG_SERVING_RENEW_DAYS = 60;
/** Backdated, so an apiserver whose clock is a little behind this pod's does not see a certificate from the future. */
const UI_AGG_BACKDATE_MS = 3_600_000;

/** The names the serving certificate answers to. The aggregator dials `<service>.<namespace>.svc`. */
export function uiAggDnsNames(namespace) {
  return [`${ UI_AGG_NAME }.${ namespace }.svc`, `${ UI_AGG_NAME }.${ namespace }.svc.cluster.local`, `${ UI_AGG_NAME }.${ namespace }`, UI_AGG_NAME];
}

/** The Secret's data decoded: `ca.crt`, `ca.key`, `ca-previous.crt`, `tls.crt`, `tls.key` as text. */
export function uiAggFromSecret(secret) {
  return Object.fromEntries(Object.entries(secret?.data || {}).map(([key, value]) => [key, Buffer.from(String(value), 'base64').toString('utf8')]));
}

/** The same, encoded for the Secret. */
export function uiAggSecretData(material) {
  return Object.fromEntries(Object.entries(material).filter(([, v]) => v).map(([key, value]) => [key, Buffer.from(value, 'utf8').toString('base64')]));
}

const uiAggEnds = (cert) => Date.parse(cert.validTo);

/**
 * What to do with what the Secret holds: `{ action: 'keep' | 'serving' | 'ca', why }`. `serving` makes
 * a new serving certificate from the CA it holds; `ca` makes a new CA and a serving certificate from it.
 */
export function uiAggTlsPlan(material, now, dnsNames) {
  const ca = uiAggParseCert(material['ca.crt']);
  const caKey = uiAggParseKey(material['ca.key']);

  if (!ca || !caKey || !ca.ca || !ca.checkPrivateKey(caKey)) {
    return { action: 'ca', why: material['ca.crt'] ? 'the CA it held was not usable' : 'there was no CA' };
  }
  if (uiAggEnds(ca) - now < UI_AGG_CA_RENEW_DAYS * UI_AGG_DAY_MS) {
    return { action: 'ca', why: `the CA ends ${ new Date(uiAggEnds(ca)).toISOString() }` };
  }
  const cert = uiAggParseCert(material['tls.crt']);
  const key = uiAggParseKey(material['tls.key']);

  if (!cert || !key || !cert.checkPrivateKey(key)) {
    return { action: 'serving', why: 'there was no usable serving certificate' };
  }
  if (!cert.checkIssued(ca) || !cert.verify(ca.publicKey)) {
    return { action: 'serving', why: 'the serving certificate was not issued by the CA' };
  }
  const names = String(cert.subjectAltName || '').split(',').map((name) => name.trim());
  const missing = dnsNames.filter((name) => !names.includes(`DNS:${ name }`));

  if (missing.length) {
    return { action: 'serving', why: `the serving certificate does not name ${ missing.join(', ') }` };
  }
  if (uiAggEnds(cert) - now < UI_AGG_SERVING_RENEW_DAYS * UI_AGG_DAY_MS) {
    return { action: 'serving', why: `the serving certificate ends ${ new Date(uiAggEnds(cert)).toISOString() }` };
  }

  return { action: 'keep', why: '' };
}

/** The first certificate in `pems` that is a CA still valid at `now`, other than `except`. */
function uiAggStillValidCa(pems, now, except = '') {
  return pems.find((pem) => {
    const cert = uiAggParseCert(pem);

    return cert?.ca && uiAggEnds(cert) > now && pem.trim() !== except.trim();
  }) || '';
}

/**
 * New material for `plan`: a serving certificate, and for `ca` a CA first. `trusted` is the caBundle the
 * APIService holds now, which stands in for the old CA when the Secret has none (it was deleted), so
 * the process that is still serving from it stays trusted while the new one takes over.
 */
export function uiAggIssue(action, material, now, dnsNames, trusted = '') {
  let caPem = material['ca.crt'];
  let caKeyPem = material['ca.key'];
  let previous = material['ca-previous.crt'] || '';

  if (action === 'ca') {
    const pair = uiAggKeyPair();

    previous = uiAggStillValidCa([...uiAggPemBlocks(caPem), ...uiAggPemBlocks(trusted)], now);
    caPem = uiAggCertificate({
      commonName: `${ UI_AGG_NAME }-ca@${ Math.floor(now / 1000) }`, publicKey: pair.publicKey, signingKey: pair.privateKey, usage: 'ca', notBefore: now - UI_AGG_BACKDATE_MS, notAfter: now + UI_AGG_CA_DAYS * UI_AGG_DAY_MS,
    });
    caKeyPem = uiAggKeyPem(pair.privateKey);
  }
  const ca = uiAggParseCert(caPem);
  const leaf = uiAggKeyPair();
  const tlsPem = uiAggCertificate({
    commonName: dnsNames[0],
    publicKey:  leaf.publicKey,
    signingKey: uiAggParseKey(caKeyPem),
    issuer:     { commonName: uiAggCommonName(ca), publicKey: ca.publicKey },
    usage:      'server',
    dnsNames,
    notBefore:  now - UI_AGG_BACKDATE_MS,
    // Never past the CA, which would make the rest of it a certificate nothing can verify.
    notAfter:   Math.min(now + UI_AGG_SERVING_DAYS * UI_AGG_DAY_MS, uiAggEnds(ca)),
  });

  return {
    'ca.crt': caPem, 'ca.key': caKeyPem, 'ca-previous.crt': previous, 'tls.crt': tlsPem, 'tls.key': uiAggKeyPem(leaf.privateKey),
  };
}

/** The caBundle the APIService should hold: the CA, and the previous one while it is still valid. */
export function uiAggCaBundle(material, now) {
  const current = uiAggPemBlocks(material['ca.crt']);

  return [...current, ...uiAggPemBlocks(material['ca-previous.crt']).filter((pem) => {
    const cert = uiAggParseCert(pem);

    return cert && uiAggEnds(cert) > now && !current.includes(pem);
  })].join('');
}

/** Whether two bundles hold the same certificates in the same order, whatever their whitespace. */
export function uiAggSameBundle(a, b) {
  return uiAggPemBlocks(a).join('') === uiAggPemBlocks(b).join('');
}

/** Whether a bundle trusts the CA that signed `material`'s serving certificate. */
export function uiAggBundleTrusts(bundle, material) {
  return uiAggPemBlocks(bundle).includes(uiAggPemBlocks(material['ca.crt'])[0]);
}

/** What may be said about a certificate: when it ends and its fingerprint. Never a key. */
export function uiAggCertFacts(pem) {
  const cert = uiAggParseCert(pem);

  return cert ? { subject: uiAggCommonName(cert), notAfter: new Date(uiAggEnds(cert)).toISOString(), sha256: cert.fingerprint256 } : null;
}
