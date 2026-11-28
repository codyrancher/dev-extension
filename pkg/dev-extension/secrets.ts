// The secrets that belong to the product rather than to any workspace.
//
// This used to sit beside a list of templates, each with secrets of its own. Templates are Apps
// Plus apps now, and what an App needs is in its values - so what is left here is the one thing
// no App owns: the tokens this product uses on your behalf.
//
// They are grouped, because they are not all the same kind of thing: one group is how the
// product reaches a service as you, the other is what it needs to get a certificate for a link
// you hand to somebody else. A group is a heading inside the one card, not a card of its own -
// they are all written to the same Secret by the same Save.

export interface DevSecret {
  key: string;
  label: string;
  /** What it is for. Not drawn on the Tokens card, whose groups say it once for all of theirs. */
  help?: string;
  required: boolean;
  /** Made up the first time it is needed and kept, rather than typed. */
  generated?: boolean;
  /** Which group of the Tokens card it belongs to; the first group when absent. */
  group?: string;
  /** A file's worth, pasted whole: a PEM certificate or key. */
  multiline?: boolean;
}

export interface SecretGroup {
  id: string;
  title: string;
  help: string;
}

export const SECRET_GROUPS: SecretGroup[] = [
  {
    id:    'services',
    title: 'Services',
    help:  'GitHub needs repo, read:user and project (moving a card on a project board writes). The setup page checks a token with GitHub before saving it.',
  },
  {
    id:    'rancher',
    title: 'Rancher',
    help:  '',
  },
  {
    id:    'vpn',
    title: 'VPN',
    help:  'The profile\'s server (remote), the lab machine that says whether it is reachable (probe), and its CA certificate and TLS key, pasted whole from the .ovpn or its files. The one-time code is asked at login.',
  },
  {
    id:    'letsencrypt',
    title: 'Let\'s Encrypt',
    help:  '',
  },
];

export const GLOBAL_SECRETS: DevSecret[] = [
  {
    key:      'GH_TOKEN',
    label:    'GitHub token',
    required: false,
    group:    'services',
  },
  {
    key:      'JIRA_TOKEN',
    label:    'Jira personal access token',
    required: false,
    group:    'services',
  },
  {
    key:      'CONFLUENCE_TOKEN',
    label:    'Confluence personal access token',
    required: false,
    group:    'services',
  },
  {
    key:      'RANCHER_PASSWORD',
    label:    'Rancher login password',
    required: false,
    group:    'rancher',
  },
  {
    key:      'FIGMA_API_KEY',
    label:    'Figma personal access token',
    required: false,
    group:    'services',
  },
  {
    key:      'VPN_REMOTE',
    label:    'VPN server: host:port/proto, several separated by commas (the profile\'s remote lines)',
    required: false,
    group:    'vpn',
  },
  {
    key:      'VPN_PROBE',
    label:    'A lab machine that answers once the VPN is up, as host:port (optional)',
    required: false,
    group:    'vpn',
  },
  {
    key:      'VPN_USERNAME',
    label:    'VPN username',
    required: false,
    group:    'vpn',
  },
  {
    key:      'VPN_PASSWORD',
    label:    'VPN password',
    required: false,
    group:    'vpn',
  },
  {
    key:       'VPN_CA',
    label:     'VPN CA certificate (PEM)',
    required:  false,
    group:     'vpn',
    multiline: true,
  },
  {
    key:       'VPN_TLS_AUTH',
    label:     'VPN TLS key (PEM)',
    required:  false,
    group:     'vpn',
    multiline: true,
  },
  {
    key:      'PRIME_REGISTRY_USER',
    label:    'SUSE registry username',
    required: false,
    group:    'rancher',
  },
  {
    key:      'PRIME_REGISTRY_PASSWORD',
    label:    'SUSE registry password',
    required: false,
    group:    'rancher',
  },
  {
    key:      'LETSENCRYPT_EMAIL',
    label:    'Account email',
    required: false,
    group:    'letsencrypt',
  },
];
