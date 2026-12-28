// A VPN profile (.ovpn), read in the browser so the person chooses one file instead of pasting four
// pieces of it (onboarding P3, section 3.9). What comes out is what the person's store keeps
// (VPN_REMOTE, VPN_CA, VPN_TLS_AUTH) and a sentence that names what was found by count only: nothing
// from the file is ever drawn.
//
// Pure, for node tests.

/** The blocks a profile may carry inline, by the tag OpenVPN gives them. */
const OVPN_BLOCKS = ['ca', 'tls-auth', 'tls-crypt', 'cert', 'key'];

/**
 * `{ remotes, routes, ca, tlsAuth, tlsCrypt, hasCert, hasKey }` from a profile's text. `remotes` are
 * `host:port/proto` (VPN_REMOTE's form), with the profile's own `port` and `proto` where a remote line
 * leaves them out.
 */
export function ovpnParse(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const blocks = {};
  let rest = src;

  for (const tag of OVPN_BLOCKS) {
    const re = new RegExp(`<${ tag }>\\s*\\n([\\s\\S]*?)\\n\\s*</${ tag }>`, 'i');
    const m = re.exec(rest);

    if (m) {
      blocks[tag] = m[1].trim();
      rest = rest.replace(m[0], '');
    }
  }
  const lines = rest.split('\n').map((l) => l.replace(/[#;].*$/, '').trim()).filter(Boolean);
  const directive = (name) => lines.filter((l) => l.split(/\s+/)[0].toLowerCase() === name).map((l) => l.split(/\s+/).slice(1));
  const port = (directive('port')[0] || [])[0] || '1194';
  // `tcp4`, `tcp-client`: how a profile spells what VPN_REMOTE calls tcp (vpnRemotes takes no other spelling).
  const plain = (proto) => String(proto).toLowerCase().replace(/-client$/, '').replace(/[46]$/, '');
  const proto = (directive('proto')[0] || [])[0] || 'udp';
  const remotes = directive('remote').filter((args) => args[0]).map(([host, p, pr]) => `${ host }:${ p || port }/${ plain(pr || proto) }`);
  const routes = directive('route').length + directive('route-ipv6').length;

  return {
    remotes,
    routes,
    ca:       blocks.ca || '',
    tlsAuth:  blocks['tls-auth'] || '',
    tlsCrypt: blocks['tls-crypt'] || '',
    hasCert:  !!blocks.cert,
    hasKey:   !!blocks.key,
  };
}

function ovpnCount(n, one, many) {
  return `${ n } ${ n === 1 ? one : many }`;
}

/**
 * "Found 2 servers, 3 routes, a CA certificate and a TLS key." (section 8.2), or why the file cannot be used:
 * a profile needs at least one server.
 */
export function ovpnSummary(profile) {
  if (!profile?.remotes?.length) {
    return { ok: false, sentence: 'This file names no VPN server. Choose the .ovpn file your VPN gave you.' };
  }
  const parts = [ovpnCount(profile.remotes.length, 'server', 'servers')];

  if (profile.routes) {
    parts.push(ovpnCount(profile.routes, 'route', 'routes'));
  }
  if (profile.ca) {
    parts.push('a CA certificate');
  }
  if (profile.tlsAuth || profile.tlsCrypt) {
    parts.push('a TLS key');
  }
  const list = parts.length > 1 ? `${ parts.slice(0, -1).join(', ') } and ${ parts[parts.length - 1] }` : parts[0];

  return { ok: true, sentence: `Found ${ list }.` };
}

/** What the person's store keeps from a profile; the first server's host names the VPN in the success line. */
export function ovpnStoreValues(profile) {
  return {
    VPN_REMOTE:   (profile?.remotes || []).join(','),
    VPN_CA:       profile?.ca || '',
    VPN_TLS_AUTH: profile?.tlsAuth || profile?.tlsCrypt || '',
  };
}

/** The first server's host, for "Connected to <server> as <username>." */
export function ovpnFirstHost(profile) {
  return String(profile?.remotes?.[0] || '').split(':')[0];
}
