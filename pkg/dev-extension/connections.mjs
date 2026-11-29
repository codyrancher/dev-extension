// Every credential Dev asks for, said the same way: one ask, one credential, asked when first needed
// (onboarding P3, "Token intake, one at a time"). The words are the PM's section 8 and the sign-off's
// approved additions; the sheet (components/connect/ConnectSheet.vue) and Settings → Connections
// (components/connect/ConnectionsSection.vue) draw from here and from nothing else, so a sentence is
// changed in one place.
//
// Pure, for node tests: connect.ts makes the calls and holds the state.

/** The two storage lines (section 8.1), and Rancher's own for AWS (sign-off E). */
export const CONNECTION_STORED_OWN = 'Saved to your own Secret on this Rancher. Its administrators and Dev\'s agents can read it.';
export const CONNECTION_STORED_SHARED = 'Shared by everyone on this Rancher.';
export const CONNECTION_STORED_RANCHER = 'Kept as a Rancher cloud credential.';

/**
 * The key, in the person's own store, that holds what Connections draws: per connection the identity it
 * resolved to, the masked hint, the scopes found, when it was last checked and when it expires. Never a value.
 */
export const CONNECTION_META_KEY = 'DEV_CONNECTIONS';

/** The hint's bullets: four, whatever the value's length, so the hint never says how long it is. */
export const CONNECTION_MASK = '••••';

/** A token's expiry warning starts this many days before it ends (section 7). */
export const CONNECTION_WARN_DAYS = 7;

/** The GitHub scopes Dev asks for, with what each is for (the sign-off's clauses, `read:user` amended). */
export const CONNECTION_GITHUB_SCOPES = [
  { name: 'repo', purpose: 'Read your pull requests and push branches. Required.', required: true },
  { name: 'read:user', purpose: 'Read your profile name for commits.', required: false },
  { name: 'project', purpose: 'Move the card on your board when a fix starts.', required: false },
];

/** What is lost without a scope (section 8.2's fixed sentences; `read:user` in the same pattern). */
const CONNECTION_SCOPE_LOSS = {
  repo:        'This token is missing repo. Dev cannot read or push without it.',
  project:     'This token is missing project. Start fix will not move the card on your board.',
  'read:user': 'This token is missing read:user. Commits will not carry your profile name.',
};

/** Scopes that include another, GitHub's documented hierarchy for the ones that matter here. */
const CONNECTION_SCOPE_COVERS = {
  user: ['read:user'], 'read:user': ['read:user'], project: ['project'], repo: ['repo'],
};

/**
 * The AWS policy the ask offers to copy: the EC2 actions Rancher's Amazon driver uses (section 3.10), so a
 * key made for a user with it can make and remove machines and nothing else.
 */
export const CONNECTION_AWS_POLICY = JSON.stringify({
  Version:   '2012-10-17',
  Statement: [{
    Effect: 'Allow',
    Action: [
      'ec2:RunInstances', 'ec2:DescribeInstances', 'ec2:StartInstances', 'ec2:StopInstances', 'ec2:TerminateInstances', 'ec2:RebootInstances',
      'ec2:CreateKeyPair', 'ec2:DeleteKeyPair', 'ec2:ImportKeyPair', 'ec2:DescribeKeyPairs',
      'ec2:CreateSecurityGroup', 'ec2:DescribeSecurityGroups', 'ec2:AuthorizeSecurityGroupIngress', 'ec2:AuthorizeSecurityGroupEgress',
      'ec2:DescribeVpcs', 'ec2:DescribeSubnets', 'ec2:DescribeImages', 'ec2:DescribeRegions', 'ec2:DescribeAvailabilityZones',
      'ec2:CreateTags', 'ec2:DescribeTags', 'ec2:ModifyInstanceMetadataOptions',
    ],
    Resource: '*',
  }],
}, null, 2);

/** The region a new AWS key is checked in and its machines go to, unless the person says another. */
/**
 * The account an agent CLI is signed in as, for its row: an email keeps its first two characters and its domain
 * (`co•••@example.com`), since everyone on this Rancher sees whose login they share; a name the CLI recorded
 * instead of an email is shown as it is.
 */
export function connectionAccountShown(account) {
  const text = String(account || '').trim().slice(0, 200);
  const at = text.lastIndexOf('@');

  if (at < 1) {
    return text;
  }

  return `${ text.slice(0, Math.min(2, at)) }${ CONNECTION_MASK.slice(0, 3) }${ text.slice(at) }`;
}

/** AWS's own default, for the region when nothing on this Rancher says which one its machines run in. */
export const CONNECTION_AWS_REGION = 'us-east-1';

/** The commercial regions EC2 machines can be made in, as the region choice offers them. */
export const CONNECTION_AWS_REGIONS = [
  ['us-east-1', 'US East (N. Virginia)'], ['us-east-2', 'US East (Ohio)'], ['us-west-1', 'US West (N. California)'], ['us-west-2', 'US West (Oregon)'],
  ['ca-central-1', 'Canada (Central)'], ['sa-east-1', 'South America (São Paulo)'],
  ['eu-central-1', 'Europe (Frankfurt)'], ['eu-west-1', 'Europe (Ireland)'], ['eu-west-2', 'Europe (London)'], ['eu-west-3', 'Europe (Paris)'], ['eu-north-1', 'Europe (Stockholm)'], ['eu-south-1', 'Europe (Milan)'],
  ['ap-south-1', 'Asia Pacific (Mumbai)'], ['ap-northeast-1', 'Asia Pacific (Tokyo)'], ['ap-northeast-2', 'Asia Pacific (Seoul)'], ['ap-northeast-3', 'Asia Pacific (Osaka)'],
  ['ap-southeast-1', 'Asia Pacific (Singapore)'], ['ap-southeast-2', 'Asia Pacific (Sydney)'], ['ap-east-1', 'Asia Pacific (Hong Kong)'], ['me-south-1', 'Middle East (Bahrain)'], ['af-south-1', 'Africa (Cape Town)'],
].map(([value, detail]) => ({ value, label: value, detail }));

/** Whether `region` is written as an AWS region is (`eu-west-1`, `us-gov-west-1`): checked before EC2 is asked. */
export function connectionAwsRegionValid(region) {
  return /^[a-z]{2}(-gov|-iso[a-z]?)?-[a-z]+-\d$/.test(String(region || '').trim());
}

/**
 * The region the AWS ask starts on: the one this Rancher's AWS already uses most (its Amazon cloud credentials'
 * default regions and its EC2 machine pools' regions, `used`), else the region of the cluster Dev runs on, else
 * AWS's own default. A tie goes to the region seen first.
 */
export function connectionAwsRegionGuess(used = [], cluster = '') {
  const counts = new Map();

  for (const region of used || []) {
    if (connectionAwsRegionValid(region)) {
      counts.set(region, (counts.get(region) || 0) + 1);
    }
  }
  let best = '';

  for (const [region, n] of counts) {
    if (!best || n > counts.get(best)) {
      best = region;
    }
  }

  return best || (connectionAwsRegionValid(cluster) ? cluster : CONNECTION_AWS_REGION);
}

/**
 * What the AWS ask offers in place of a new key: the Amazon cloud credentials Rancher already holds for the person,
 * by name, after "A new access key", which is the one chosen at first: none is picked for the person.
 */
export function connectionAwsReuseChoices(credentials = []) {
  const named = (credentials || []).filter((c) => c?.id).map((c) => ({ value: String(c.id), label: String(c.name || c.id) }));

  return named.length ? [{ value: '', label: 'A new access key' }, ...named] : [];
}

/**
 * EC2's DescribeVpcs answer (XML, as Rancher's meta proxy passes it back), as what the AWS ask needs: the account
 * that owns them (shown as its last four only) and each network by name, never by id. `{ account, vpcs: [{ id,
 * name, isDefault }] }`; an answer with no VPC list is `null`, which is not a check that passed.
 */
export function connectionAwsVpcs(xml) {
  const text = String(xml || '');

  if (!/<DescribeVpcsResponse\b/.test(text)) {
    return null;
  }
  const vpcs = [];
  let account = '';

  for (const item of text.match(/<item>[\s\S]*?<\/item>/g) || []) {
    const id = (/<vpcId>([^<]+)<\/vpcId>/.exec(item) || [])[1] || '';

    if (!id) {
      continue;
    }
    account ||= (/<ownerId>(\d+)<\/ownerId>/.exec(item) || [])[1] || '';
    const tag = /<item>\s*<key>Name<\/key>\s*<value>([^<]*)<\/value>/.exec(item.replace(/^<item>/, '')) || /<key>Name<\/key>\s*<value>([^<]*)<\/value>/.exec(item);

    vpcs.push({ id, name: tag ? tag[1] : '', isDefault: /<isDefault>true<\/isDefault>/.test(item) });
  }

  return { account, vpcs };
}

/** What EC2 refused, from its error answer: `refused` for a key it does not know, `forbidden` for one without the policy. */
export function connectionAwsRefusal(status, xml) {
  const code = (/<Code>([^<]+)<\/Code>/.exec(String(xml || '')) || [])[1] || '';

  if (/UnauthorizedOperation/i.test(code) || status === 403 && !/AuthFailure|InvalidClientTokenId|SignatureDoesNotMatch/i.test(code)) {
    return { state: 'forbidden', sentence: 'This key cannot describe your networks; add ec2:DescribeVpcs to its policy.' };
  }

  return { state: 'refused', sentence: 'AWS did not accept this key.' };
}

/** The networks the AWS ask offers: the region's default first and preselected, then each other one by its name. */
export function connectionAwsChoices(vpcs = []) {
  const named = (vpcs || []).filter((v) => !v.isDefault).map((v, i) => ({ value: v.id, label: v.name || `Network ${ i + 1 } without a name` }));

  return [{ value: 'default', label: 'Use the region\'s default VPC' }, ...named];
}

/** The registry Prime images are pulled from, the one the SUSE login is checked against. */
export const CONNECTION_REGISTRY_HOST = 'registry.rancher.com';

/** A host's name from a base address; '' when it is not one. */
export function connectionHostOf(base) {
  try {
    return base ? new URL(String(base)).host : '';
  } catch {
    return '';
  }
}

/**
 * GitHub's token page with the scopes Dev needs already ticked and a description that carries this
 * Rancher's host, so the person can tell the token apart when they revoke it.
 */
export function connectionGithubCreateUrl(rancherHost = '') {
  const description = `Rancher Dev${ rancherHost ? ` on ${ rancherHost }` : '' }`;

  return `https://github.com/settings/tokens/new?description=${ encodeURIComponent(description).replace(/%20/g, '+') }&scopes=repo,read:user,project`;
}

/**
 * Every connection, in section 3's order. A field is `{ key, label, kind }`: `token`, `password`, `code` and
 * `pem` are secrets and draw as UiSecretInput; `text` and `email` draw plain; `file` is a picker. A step is one
 * screen of the ask: one value, or a username with its password.
 *
 *   group     yours (per person), shared (everyone on this Rancher), or none (not a row)
 *   keys      what Remove deletes from the person's store
 *   hint      `last4` for tokens, `saved` for passwords, codes and PEM blocks (S-4)
 *   checks    `browser` (the page asks the provider) or `rancher` (dev-api asks from the cluster), for the
 *             network sentence
 */
export const CONNECTIONS = {
  github: {
    id:       'github',
    name:     'GitHub',
    provider: 'GitHub',
    host:     'api.github.com',
    title:    'Connect GitHub',
    why:      'Dev reads your pull requests and issues, and your agents push with this token.',
    unlocks:  'My Work, Start fix, Review, merge.',
    create:   'Create a token: repo, read:user and project are already ticked.',
    scopes:   CONNECTION_GITHUB_SCOPES,
    steps:    [{ id: 'token', fields: [{ key: 'GH_TOKEN', label: 'Paste the token (starts with ghp_)', kind: 'token' }] }],
    keys:     ['GH_TOKEN'],
    hint:     'last4',
    noun:     'token',
    credential: 'GitHub token',
    stops:    'My Work lists, pushes from your workspaces and Notes backup will stop.',
    revoke:   { url: 'https://github.com/settings/tokens', label: 'github.com/settings/tokens', page: 'Open GitHub\'s token page' },
    group:    'yours',
    checks:   'browser',
    expects:  ['github-classic', 'github-fine', 'github-oauth'],
    stored:   CONNECTION_STORED_OWN,
  },
  agent: {
    id:       'agent',
    name:     'Coding agent',
    provider: 'Claude Code',
    host:     'claude.ai',
    title:    'Sign in to Claude Code',
    why:      'Your agents run on your Claude account.',
    unlocks:  'Every conversation, fix and review.',
    create:   'Open the sign-in page, approve, and copy the code it shows.',
    steps:    [{ id: 'code', fields: [{ key: 'AGENT_CODE', label: 'Paste the code', kind: 'code' }] }],
    keys:     [],
    hint:     'saved',
    noun:     'sign-in',
    credential: 'Claude Code sign-in',
    stops:    'Conversations, fixes and reviews will stop until you sign in again.',
    revoke:   { url: 'https://claude.ai/settings/account', label: 'claude.ai/settings/account', page: 'Open Claude\'s account page' },
    group:    'yours',
    checks:   'rancher',
    expects:  ['code', 'unknown'],
    // One sign-in for everyone on this Rancher until per-person sign-in ships: decision D2's fallback, said so.
    stored:   CONNECTION_STORED_SHARED,
  },
  jira: {
    id:       'jira',
    name:     'Jira',
    provider: 'Jira',
    title:    'Connect Jira',
    why:      'Dev reads and updates your bugs on <host> as you.',
    unlocks:  'The Jira list on My Work, and Triage.',
    create:   'Create a token in Jira and name it Rancher Dev.',
    steps:    [{ id: 'token', fields: [{ key: 'JIRA_TOKEN', label: 'Paste the token', kind: 'token' }] }],
    keys:     ['JIRA_TOKEN'],
    hint:     'last4',
    noun:     'token',
    credential: 'Jira token',
    stops:    'The Jira list on My Work and Triage will stop.',
    revoke:   { label: 'your Jira profile\'s token page', page: 'Open Jira\'s token page' },
    group:    'yours',
    checks:   'rancher',
    setting:  'jiraBase',
    address:  'jira-address',
    expects:  ['unknown', 'atlassian'],
    stored:   CONNECTION_STORED_OWN,
  },
  confluence: {
    id:       'confluence',
    name:     'Confluence',
    provider: 'Confluence',
    title:    'Connect Confluence',
    why:      'Your agents search and read pages on <host> as you.',
    unlocks:  'Answers that cite your team\'s docs.',
    create:   'Create a token in Confluence and name it Rancher Dev.',
    steps:    [{ id: 'token', fields: [{ key: 'CONFLUENCE_TOKEN', label: 'Paste the token', kind: 'token' }] }],
    keys:     ['CONFLUENCE_TOKEN'],
    hint:     'last4',
    noun:     'token',
    credential: 'Confluence token',
    stops:    'Your agents will stop reading pages on Confluence.',
    revoke:   { label: 'your Confluence profile\'s token page', page: 'Open Confluence\'s token page' },
    group:    'yours',
    checks:   'rancher',
    setting:  'confluenceBase',
    address:  'confluence-address',
    expects:  ['unknown', 'atlassian'],
    stored:   CONNECTION_STORED_OWN,
  },
  figma: {
    id:       'figma',
    name:     'Figma',
    provider: 'Figma',
    host:     'api.figma.com',
    title:    'Connect Figma',
    why:      'Your agents read the designs linked in issues and pull requests.',
    unlocks:  'Design checks in reviews.',
    create:   'In Figma: Settings → Security → Personal access tokens. Choose File content: Read-only.',
    createUrl: 'https://www.figma.com/settings',
    steps:    [{ id: 'token', fields: [{ key: 'FIGMA_API_KEY', label: 'Paste the token (starts with figd_)', kind: 'token' }] }],
    keys:     ['FIGMA_API_KEY'],
    hint:     'last4',
    noun:     'token',
    credential: 'Figma token',
    stops:    'Design checks in reviews will stop.',
    revoke:   { url: 'https://www.figma.com/settings', label: 'figma.com/settings', page: 'Open Figma\'s settings' },
    group:    'yours',
    checks:   'rancher',
    expects:  ['figma'],
    stored:   CONNECTION_STORED_OWN,
  },
  vpn: {
    id:       'vpn',
    name:     'VPN',
    provider: 'VPN',
    title:    'Connect a VPN',
    why:      'Some machines only answer on your VPN.',
    unlocks:  'Workspaces and agents that reach them.',
    create:   'Choose the .ovpn file your VPN gave you.',
    steps:    [
      { id: 'profile', fields: [{ key: 'VPN_PROFILE', label: 'Profile file', kind: 'file' }] },
      { id: 'login', fields: [{ key: 'VPN_USERNAME', label: 'Username', kind: 'text' }, { key: 'VPN_PASSWORD', label: 'Password', kind: 'password' }] },
      { id: 'probe', optional: true, fields: [{ key: 'VPN_PROBE', label: 'A machine that only answers on the VPN (host:port), so Dev can tell you when it is up.', kind: 'text' }] },
      { id: 'code', fields: [{ key: 'VPN_CODE', label: 'One-time code', kind: 'code' }] },
    ],
    keys:     ['VPN_REMOTE', 'VPN_PROBE', 'VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH'],
    hint:     'saved',
    noun:     'password',
    credential: 'VPN profile and login',
    stops:    'Workspaces and agents will stop reaching machines on your VPN.',
    group:    'yours',
    checks:   'rancher',
    expects:  ['unknown', 'code'],
    stored:   CONNECTION_STORED_OWN,
  },
  aws: {
    id:       'aws',
    name:     'AWS',
    provider: 'AWS',
    host:     'ec2.amazonaws.com',
    title:    'Connect AWS',
    why:      'Dev creates Ranchers and clusters on EC2 in your account.',
    unlocks:  'Create a Rancher, Create a cluster.',
    create:   'Create an access key for a user with this policy.',
    createUrl: 'https://console.aws.amazon.com/iam/home#/security_credentials',
    copies:   'Dev copies this credential into each Rancher you create, so that Rancher can make clusters.',
    steps:    [
      { id: 'key', fields: [{ key: 'AWS_REGION', label: 'Region', kind: 'region' }, { key: 'AWS_ACCESS_KEY_ID', label: 'Access key ID', kind: 'text' }, { key: 'AWS_SECRET_ACCESS_KEY', label: 'Secret access key', kind: 'password' }] },
      { id: 'network', title: 'Where should they run?', why: 'New machines need a network.', fields: [{ key: 'AWS_NETWORK', label: 'Network', kind: 'choice' }] },
    ],
    // The network chosen (by name; its ids are kept, never shown). The key itself is Rancher's cloud credential.
    keys:     ['AWS_NETWORK'],
    hint:     'last4',
    noun:     'key',
    credential: 'AWS access key',
    stops:    'Create a Rancher and Create a cluster will stop.',
    revoke:   { url: 'https://console.aws.amazon.com/iam/home#/security_credentials', label: 'the IAM page', page: 'Open the IAM page' },
    group:    'yours',
    checks:   'rancher',
    expects:  ['aws-key-id', 'unknown'],
    stored:   CONNECTION_STORED_RANCHER,
  },
  registry: {
    id:       'registry',
    name:     'SUSE registry',
    provider: 'the SUSE registry',
    host:     CONNECTION_REGISTRY_HOST,
    title:    'Sign in to the SUSE registry',
    why:      'Prime images are pulled with your SUSE login.',
    unlocks:  'Ranchers on Prime versions.',
    steps:    [{ id: 'login', fields: [{ key: 'PRIME_REGISTRY_USER', label: 'Username', kind: 'text' }, { key: 'PRIME_REGISTRY_PASSWORD', label: 'Password', kind: 'password' }] }],
    keys:     ['PRIME_REGISTRY_USER', 'PRIME_REGISTRY_PASSWORD'],
    hint:     'saved',
    noun:     'password',
    credential: 'SUSE registry login',
    stops:    'New Ranchers on Prime versions will stop pulling their images. Instances already created keep their copy.',
    group:    'yours',
    checks:   'rancher',
    expects:  ['unknown'],
    stored:   CONNECTION_STORED_OWN,
  },
  browser: {
    id:       'browser',
    name:     'GitHub browser session',
    provider: 'github.com',
    host:     'github.com',
    title:    'Sign in to github.com',
    why:      'GitHub only accepts recordings from a signed-in browser, not from a token.',
    unlocks:  'Recordings attached to reviews and pull requests.',
    shared:   'This browser is shared by everyone on this Rancher. Recordings anyone attaches are uploaded from this GitHub account. Your password is sent to github.com and not kept.',
    steps:    [
      { id: 'login', fields: [{ key: 'GITHUB_USERNAME', label: 'Username', kind: 'text' }, { key: 'GITHUB_PASSWORD', label: 'Password', kind: 'password' }] },
      { id: 'otp', fields: [{ key: 'GITHUB_OTP', label: 'Two-factor code', kind: 'code' }] },
    ],
    keys:     [],
    hint:     'saved',
    noun:     'sign-in',
    credential: 'github.com session',
    stops:    'Recordings cannot be attached until someone signs in again.',
    revoke:   { url: 'https://github.com/settings/sessions', label: 'github.com/settings/sessions', page: 'Open GitHub\'s sessions page' },
    group:    'shared',
    checks:   'rancher',
    expects:  ['unknown', 'code'],
    stored:   CONNECTION_STORED_SHARED,
  },
  'jira-address': {
    id:       'jira-address',
    name:     'Jira address',
    provider: 'Jira',
    service:  'Jira',
    title:    'Set up Jira',
    why:      'Dev needs to know where your Jira is.',
    unlocks:  'Jira for everyone on this Rancher.',
    steps:    [{ id: 'address', fields: [{ key: 'jiraBase', label: 'Jira address (https://…)', kind: 'url' }] }],
    keys:     [],
    group:    'shared',
    checks:   'rancher',
    setting:  'jiraBase',
    stored:   CONNECTION_STORED_SHARED,
  },
  'confluence-address': {
    id:       'confluence-address',
    name:     'Confluence address',
    provider: 'Confluence',
    service:  'Confluence',
    title:    'Set up Confluence',
    why:      'Dev needs to know where your Confluence is.',
    unlocks:  'Confluence for everyone on this Rancher.',
    steps:    [{ id: 'address', fields: [{ key: 'confluenceBase', label: 'Confluence address (https://…)', kind: 'url' }] }],
    keys:     [],
    group:    'shared',
    checks:   'rancher',
    setting:  'confluenceBase',
    stored:   CONNECTION_STORED_SHARED,
  },
  'rancher-oauth': {
    id:         'rancher-oauth',
    name:       'GitHub OAuth app',
    provider:   'GitHub',
    service:    'GitHub OAuth app',
    host:       'github.com',
    title:      'Set up GitHub OAuth app',
    why:        'Ranchers and share hosts Dev provisions use this GitHub OAuth app so you and your reviewers can sign in with GitHub.',
    unlocks:    'GitHub sign-in on provisioned Ranchers and shares.',
    create:     'Open GitHub\'s OAuth Apps page',
    createUrl:  'https://github.com/settings/developers',
    steps:      [{ id: 'token', fields: [{ key: 'GITHUB_OAUTH_CLIENT_ID', label: 'Client ID', kind: 'text' }, { key: 'GITHUB_OAUTH_CLIENT_SECRET', label: 'Client secret', kind: 'token' }] }],
    keys:       ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET'],
    hint:       'last4',
    noun:       'client secret',
    credential: 'GitHub OAuth app client secret',
    stops:      'New Ranchers and share hosts will fall back to this Rancher\'s own GitHub login secret (if any), or local login only.',
    revoke:     { url: 'https://github.com/settings/developers', label: 'github.com/settings/developers', page: 'Open GitHub\'s OAuth Apps page' },
    group:      'shared',
    checks:     'browser',
    expects:    ['unknown'],
    stored:     CONNECTION_STORED_OWN,
  },
  'cert-email': {
    id:         'cert-email',
    name:       'Share certificates',
    provider:   'Let\'s Encrypt',
    service:    'Share certificates',
    title:      'Set up share certificates',
    why:        'Dev requests Let\'s Encrypt HTTPS certificates for public share links on your provisioned Ranchers.',
    unlocks:    'Trusted HTTPS links for workspace and Storybook shares.',
    steps:      [{ id: 'email', fields: [{ key: 'LETSENCRYPT_EMAIL', label: 'Let\'s Encrypt contact email', kind: 'email' }] }],
    keys:       ['LETSENCRYPT_EMAIL'],
    hint:       'saved',
    noun:       'email address',
    credential: 'Let\'s Encrypt contact email',
    stops:      'New public shares will use the ingress controller\'s self-signed certificate.',
    group:      'shared',
    checks:     'browser',
    expects:    ['unknown'],
    stored:     CONNECTION_STORED_OWN,
  },
  author: {
    id:       'author',
    name:     'Commit author',
    title:    'Before your first fix',
    why:      'Commits need an author, and pull requests come from your fork.',
    unlocks:  'Start fix.',
    steps:    [{ id: 'author', fields: [{ key: 'GIT_NAME', label: 'Name', kind: 'text' }, { key: 'GIT_EMAIL', label: 'Email', kind: 'email' }] }],
    keys:     ['GIT_NAME', 'GIT_EMAIL', 'AGENT_ATTRIBUTION'],
    group:    'none',
    stored:   CONNECTION_STORED_OWN,
  },
};

/** The order of section 3: rows in "Yours" and in its fold follow it. */
export const CONNECTION_ORDER = ['github', 'agent', 'jira', 'confluence', 'figma', 'vpn', 'aws', 'registry'];

/** The secret kinds: every field of one of these is a masked UiSecretInput (S-1). */
export const CONNECTION_SECRET_KINDS = ['token', 'password', 'code', 'pem'];

/** Every store key that holds a secret: lint-ui and the tests refuse a plain input bound to one. */
export const CONNECTION_SECRET_KEYS = ['GH_TOKEN', 'JIRA_TOKEN', 'CONFLUENCE_TOKEN', 'FIGMA_API_KEY', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH', 'PRIME_REGISTRY_PASSWORD', 'RANCHER_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_OAUTH_CLIENT_SECRET'];

/** One connection, with its `<host>` filled from the cluster's settings; null for an id that is not one. */
export function connectionOf(id, ctx = {}) {
  const def = CONNECTIONS[id];

  if (!def) {
    return null;
  }
  const base = def.setting ? String(ctx.settings?.[def.setting] || '') : '';
  const host = def.host || connectionHostOf(base);
  const fill = (text) => (typeof text === 'string' ? text.replace(/<host>/g, host || 'your server') : text);

  return {
    ...def,
    host,
    base,
    why:       fill(def.why),
    createUrl: id === 'github' ? connectionGithubCreateUrl(ctx.rancherHost || '') : connectionCreateUrl(id, base) || def.createUrl || '',
  };
}

/** Where a provider's token is made, built from the configured address for Jira and Confluence. */
export function connectionCreateUrl(id, base = '') {
  const b = String(base || '').replace(/\/+$/, '');

  if (!b) {
    return '';
  }
  if (id === 'jira') {
    return `${ b }/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens`;
  }
  if (id === 'confluence') {
    return `${ b }/plugins/personalaccesstokens/usertokens.action`;
  }

  return '';
}

/** "Unlocks My Work, Start fix, Review, merge." (the sign-off's prefix). */
export function connectionUnlocksLine(def) {
  return def?.unlocks ? `Unlocks ${ def.unlocks }` : '';
}

/**
 * The masked hint (S-4): bullets and the last four characters for a token, "Saved" for passwords, codes and
 * PEM blocks, '' for nothing. A value of eight characters or fewer shows no characters at all, so a short
 * secret is never half shown.
 */
export function connectionHint(kind, value) {
  const v = String(value || '').trim();

  if (!v) {
    return '';
  }
  if (kind !== 'last4' || v.length <= 8) {
    return 'Saved';
  }

  return `${ CONNECTION_MASK }${ v.slice(-4) }`;
}

/** What a pasted value looks like, by its shape alone, before any call (section 2.2's "wrong kind"). */
export function connectionShapeOf(value) {
  const v = String(value || '').trim();

  if (!v) {
    return 'empty';
  }
  if (/^ghp_[A-Za-z0-9]+$/.test(v)) {
    return 'github-classic';
  }
  if (/^github_pat_[A-Za-z0-9_]+$/.test(v)) {
    return 'github-fine';
  }
  if (/^gh[ousr]_[A-Za-z0-9]+$/.test(v)) {
    return 'github-oauth';
  }
  if (/^figd_[A-Za-z0-9_-]+$/.test(v)) {
    return 'figma';
  }
  if (/^(AKIA|ASIA)[0-9A-Z]{16}$/.test(v)) {
    return 'aws-key-id';
  }
  if (/^sk-ant-/.test(v)) {
    return 'anthropic';
  }
  if (/^ATATT[A-Za-z0-9_=-]+$/.test(v)) {
    return 'atlassian';
  }
  if (/-----BEGIN [A-Z ]+-----/.test(v)) {
    return 'pem';
  }
  if (/^https?:\/\//i.test(v)) {
    return 'url';
  }
  if (/^xox[baprs]-/.test(v)) {
    return 'slack';
  }

  return 'unknown';
}

/** How each shape is named in "That looks like a <other thing>". */
const CONNECTION_SHAPE_NAMES = {
  'github-classic': 'a GitHub token',
  'github-fine':    'a GitHub token',
  'github-oauth':   'a GitHub token',
  figma:            'a Figma token',
  'aws-key-id':     'an AWS access key ID',
  anthropic:        'a Claude API key',
  atlassian:        'an Atlassian Cloud token',
  pem:              'a certificate or key',
  url:              'web address',
  slack:            'a Slack token',
};

/**
 * The wrong-kind sentence, or '' when the value may be what is asked for. Only a shape that is surely
 * something else is refused here; an unknown shape goes to the provider, who says.
 */
export function connectionWrongKind(id, value) {
  const def = CONNECTIONS[id];
  const shape = connectionShapeOf(value);

  if (!def || shape === 'empty' || shape === 'unknown' || (def.expects || []).includes(shape)) {
    return '';
  }
  const what = CONNECTION_SHAPE_NAMES[shape];

  if (!what) {
    return '';
  }
  const asked = def.noun === 'sign-in' || id === 'agent' ? 'sign-in code' : `${ def.provider } ${ def.noun || 'token' }`;

  return shape === 'url' ? `That looks like a web address, not a ${ asked }.` : `That looks like ${ what }, not a ${ asked }.`;
}

/**
 * Whether a GitHub token is whole by its shape: a classic token is `ghp_` and 36 characters, a fine-grained one
 * `github_pat_` and 82. A whole one GitHub refuses was revoked or expired; anything else was mistyped or cut short.
 */
export function connectionGithubWhole(value) {
  const v = String(value || '').trim();

  return /^gh[pousr]_[A-Za-z0-9]{36}$/.test(v) || /^github_pat_[A-Za-z0-9_]{82}$/.test(v);
}

/** The scopes in GitHub's `X-OAuth-Scopes`, as a list; null for a fine-grained token, which sends none. */
export function connectionScopesOf(header) {
  if (header === null || header === undefined) {
    return null;
  }

  return String(header).split(',').map((s) => s.trim()).filter(Boolean);
}

function connectionScopeHas(scopes, wanted) {
  return scopes.some((s) => s === wanted || (CONNECTION_SCOPE_COVERS[s] || []).includes(wanted));
}

/** "Dec 5", or "Dec 5, 2027" when it is not this year. */
export function connectionDate(at, now = Date.now()) {
  const d = new Date(at);

  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const thisYear = new Date(now).getUTCFullYear() === d.getUTCFullYear();

  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(thisYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

/** GitHub's `github-authentication-token-expiration` header ("2026-12-05 10:00:00 UTC"), as an ISO time; '' for none. */
export function connectionGithubExpiry(header) {
  const text = String(header || '').trim();

  if (!text) {
    return '';
  }
  const t = Date.parse(text.replace(' UTC', 'Z').replace(' ', 'T'));

  return Number.isNaN(t) ? '' : new Date(t).toISOString();
}

/**
 * What a GitHub check means, as the sheet shows it (section 2.2 and the design's 1.5). From what `GET /user`
 * answered (`user`: `{ status, scopes, login, expires }`, status 0 when nothing answered, scopes the raw
 * header or null) and `GET /user/orgs`'s `X-GitHub-SSO` (`sso`), the value as typed (only its shape is read)
 * and the login a replaced token was for (`current`).
 *
 * `{ state, tone, sentence, link, canSave, saveAnyway, clearField, identity, scopes, expiresAt, differentLogin }`.
 * No sentence quotes the value or any part of it, and none renders a message the server returned.
 */
export function connectionGithubOutcome(user, sso = '', value = '', current = '', now = Date.now()) {
  const status = Number(user?.status) || 0;
  const base = {
    canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [], expiresAt: '', link: null, differentLogin: '',
  };

  if (!status) {
    return {
      ...base, state: 'unreachable', tone: 'attention', sentence: 'Could not reach api.github.com from this browser. Nothing was saved. Try again.',
    };
  }
  if (status === 401) {
    if (connectionGithubWhole(value)) {
      return {
        ...base, state: 'expired', tone: 'error', sentence: 'This token has expired or was revoked.', clearField: true, link: { label: 'Create a new one.', href: 'github' },
      };
    }

    return {
      ...base, state: 'refused', tone: 'error', sentence: 'GitHub did not accept this token. Check that you copied all of it.',
    };
  }
  if (status !== 200) {
    return {
      ...base, state: 'refused', tone: 'error', sentence: 'GitHub did not accept this token. Check that you copied all of it.',
    };
  }
  const login = String(user?.login || '');
  const scopes = connectionScopesOf(user?.scopes);
  const expiresAt = connectionGithubExpiry(user?.expires);
  const ok = {
    ...base, identity: login ? `@${ login }` : '', scopes: scopes || [], expiresAt,
  };
  const missingRequired = [];
  const missingWanted = [];

  if (scopes) {
    for (const scope of CONNECTION_GITHUB_SCOPES) {
      if (!connectionScopeHas(scopes, scope.name)) {
        (scope.required ? missingRequired : missingWanted).push(scope.name);
      }
    }
  }
  if (missingRequired.length) {
    return {
      ...ok, state: 'missing-required', tone: 'error', sentence: [...missingRequired, ...missingWanted].map((s) => CONNECTION_SCOPE_LOSS[s]).join(' '),
    };
  }
  // SAML SSO is per token: `required; url=…` names the organization's authorization page.
  const ssoText = String(sso || '');

  if (/partial-results|required/i.test(ssoText)) {
    const url = (/url=(\S+)/.exec(ssoText) || [])[1] || '';
    const org = (/\/orgs\/([^/]+)\/sso/.exec(url) || [])[1] || '';

    return {
      ...ok, state: 'sso', tone: 'attention', sentence: `Authorize this token for ${ org || 'your organization' }.`, link: { label: 'Authorize it on GitHub', href: url || 'https://github.com/settings/tokens' }, canSave: false,
    };
  }
  if (current && login && current.replace(/^@/, '').toLowerCase() !== login.toLowerCase()) {
    const was = current.replace(/^@/, '');

    return {
      ...ok, state: 'different-login', tone: 'attention', canSave: true, differentLogin: login, sentence: `This token is for @${ login }, not @${ was }. Workspaces already made keep pushing to @${ was }'s forks until they are recreated.`,
    };
  }
  if (missingWanted.length) {
    return {
      ...ok, state: 'missing-wanted', tone: 'attention', saveAnyway: true, sentence: missingWanted.map((s) => CONNECTION_SCOPE_LOSS[s]).join(' '),
    };
  }

  return {
    ...ok, state: 'ok', tone: 'done', canSave: true, sentence: connectionSuccess('github', { identity: login }, expiresAt, now),
  };
}

/** The success line (section 8.2), with "Expires <date>." when the provider said when. */
export function connectionSuccess(id, found = {}, expiresAt = '', now = Date.now()) {
  const who = String(found.identity || '').replace(/^@/, '');
  const lines = {
    github:               `Signed in as @${ who }.`,
    agent:                `Signed in to Claude Code as ${ who }.`,
    jira:                 `Connected as ${ who }.`,
    confluence:           `Connected as ${ who }.`,
    figma:                `Connected as ${ who }.`,
    browser:              `Signed in to github.com as @${ who }.`,
    registry:             `Signed in to ${ found.host || CONNECTION_REGISTRY_HOST } as ${ who }.`,
    aws:                  `Connected to AWS account ${ CONNECTION_MASK }${ String(found.account || '').slice(-4) } in ${ found.region || CONNECTION_AWS_REGION }.`,
    vpn:                  `Connected to ${ found.server || 'the VPN' } as ${ who }.`,
    'jira-address':       `Found Jira ${ found.version || '' } at ${ found.host || '' }.`.replace('Jira  at', 'Jira at'),
    'confluence-address': `Found Confluence at ${ found.host || '' }.`,
    'rancher-oauth':      `Saved GitHub OAuth app ${ who }.`,
    'cert-email':         `Certificates will use ${ who }.`,
  };
  const line = lines[id] || `Connected as ${ who }.`;
  const date = expiresAt ? connectionDate(expiresAt, now) : '';

  return date ? `${ line } Expires ${ date }.` : line;
}

/**
 * What a check made from the cluster means (Jira, Confluence, Figma, the registry, the addresses): dev-api
 * answers `{ state, identity, version, host, expiresAt }` with state ok, refused, expired, forbidden,
 * unreachable or not-found, never the value or the provider's message.
 */
export function connectionCheckOutcome(id, answer = {}, now = Date.now()) {
  const def = CONNECTIONS[id] || {};
  const host = String(answer.host || def.host || 'the server');
  const noun = def.noun || 'token';
  const base = {
    canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [], expiresAt: '', link: null, differentLogin: '',
  };
  const state = String(answer.state || 'unreachable');

  if (state === 'ok') {
    return {
      ...base, state: 'ok', tone: 'done', canSave: true, identity: String(answer.identity || ''), expiresAt: String(answer.expiresAt || ''), sentence: connectionSuccess(id, answer, answer.expiresAt, now),
    };
  }
  if (state === 'unreachable') {
    const vpn = def.checks === 'rancher' && ['jira', 'confluence', 'registry', 'jira-address', 'confluence-address'].includes(id);

    return {
      ...base, state, tone: 'attention', sentence: vpn ? `Could not reach ${ host } from this Rancher. Nothing was saved. If it is behind a VPN, connect the VPN first.` : `Could not reach ${ host } from this Rancher. Nothing was saved. Try again.`,
    };
  }
  if (state === 'not-found') {
    return {
      ...base, state, tone: 'error', sentence: `${ def.service || def.provider } did not answer at ${ host }. Check the address.`,
    };
  }
  if (state === 'expired') {
    return {
      ...base, state, tone: 'error', clearField: true, sentence: `This ${ noun } has expired or was revoked.`, link: { label: 'Create a new one.', href: 'create' },
    };
  }
  if (id === 'agent') {
    return { ...base, state: 'refused', tone: 'error', sentence: 'That code was not accepted. Codes are single use; open the sign-in page again.' };
  }
  if (id === 'vpn') {
    return { ...base, state: 'refused', tone: 'error', sentence: 'The VPN rejected the username, password or code.' };
  }
  if (id === 'browser') {
    return { ...base, state: 'refused', tone: 'error', sentence: 'github.com did not accept this username, password or code.' };
  }
  if (id === 'aws') {
    return { ...base, state: 'refused', tone: 'error', sentence: 'AWS did not accept this key.' };
  }

  return {
    ...base, state: 'refused', tone: 'error', sentence: `${ def.provider || 'The provider' } did not accept this ${ noun }. Check that you copied all of it.`,
  };
}

/** "Paste the token first." with the field's noun (the sign-off's string). */
export function connectionEmptyLine(field) {
  const noun = {
    token: 'token', password: 'password', code: 'code', pem: 'key', text: 'value', email: 'email address', url: 'address', file: 'file',
  }[field?.kind] || 'value';

  if (field?.kind === 'file') {
    return 'Choose the file first.';
  }

  return `Paste the ${ noun } first.`;
}

/** Relative under a day, a date after: "Checked 3 hours ago", "Checked Nov 26". */
export function connectionAgo(at, now = Date.now()) {
  const t = Date.parse(at || '');

  if (!t) {
    return '';
  }
  const s = Math.max(0, Math.round((now - t) / 1000));

  if (s < 60) {
    return 'just now';
  }
  if (s < 3600) {
    const m = Math.round(s / 60);

    return `${ m } minute${ m === 1 ? '' : 's' } ago`;
  }
  if (s < 86_400) {
    const h = Math.round(s / 3600);

    return `${ h } hour${ h === 1 ? '' : 's' } ago`;
  }

  return connectionDate(t, now);
}

/** How often the saved credentials are checked again in the background (section 7): once a day. */
export const CONNECTION_CHECK_EVERY_MS = 24 * 60 * 60_000;

/** The saved connections a daily check asks about: those a check can be made for, saved, and not checked today. */
export function connectionDailyDue(meta = {}, saved = [], lastRun = 0, now = Date.now()) {
  if (now - (Number(lastRun) || 0) < CONNECTION_CHECK_EVERY_MS) {
    return [];
  }

  return ['github', 'jira', 'confluence', 'figma', 'registry'].filter((id) => saved.includes(id) && now - (Date.parse(meta?.[id]?.checkedAt || '') || 0) >= CONNECTION_CHECK_EVERY_MS);
}

/** Days until `at`, rounded up; null for no date. */
export function connectionDaysLeft(at, now = Date.now()) {
  const t = Date.parse(at || '');

  if (!t) {
    return null;
  }

  return Math.ceil((t - now) / 86_400_000);
}

/**
 * One row of Settings → Connections, from what is known without reading any value:
 *   set       the connection's keys are in the store (or, for the agent and the browser, it is signed in)
 *   meta      what DEV_CONNECTIONS holds for it: { identity, hint, scopes, checkedAt, expiresAt }
 *   problem   a sentence when its last check failed ("GitHub did not accept this token."), else ''
 *   extra     items specific to it, after the expiry ("Commits as …", a host)
 *
 * `{ id, name, status, statusText, tone, line, face, caret, unlocks }`, status connected, expiring, attention or
 * not-connected; `caret` rows are `{ id, label }` with `{ divider: true }` between groups.
 */
export function connectionRow(id, {
  set = false, meta = {}, problem = '', extra = [], admin = false, settings = {}, now = Date.now(),
} = {}) {
  const def = connectionOf(id, { settings });

  if (!def) {
    return null;
  }
  const days = connectionDaysLeft(meta?.expiresAt, now);
  const expiring = set && days !== null && days <= CONNECTION_WARN_DAYS;
  const missingAddress = !!def.setting && !settings?.[def.setting];
  // Connected is said only of what a check has passed (the PM's grade, #16): a value saved and never checked is
  // "Saved, not checked yet", in the neutral tone, with no identity and no "Checked".
  const checked = !!meta?.checkedAt;
  let status = 'not-connected';

  if (set) {
    status = problem ? 'attention' : (!checked ? 'saved' : (expiring ? 'expiring' : 'connected'));
  }
  const statusText = {
    // The VPN is checked by connecting it, so a profile that is not connected says that.
    connected: 'Connected', saved: id === 'vpn' ? 'Saved, not connected' : 'Saved, not checked yet', expiring: days !== null && days <= 0 ? 'Expired' : `Expires in ${ days } day${ days === 1 ? '' : 's' }`, attention: 'Needs attention', 'not-connected': 'Not connected',
  }[status];
  const tone = {
    connected: 'done', saved: 'secondary', expiring: 'attention', attention: 'attention', 'not-connected': 'secondary',
  }[status];
  const line = [];

  if (status === 'not-connected') {
    line.push(missingAddress && !admin ? `${ def.provider } is not set up on this Rancher yet. An administrator sets its address once.` : def.unlocks);
  } else {
    if (status === 'attention') {
      line.push(problem);
    }
    if (meta?.identity && checked) {
      line.push(meta.identity);
    }
    if (meta?.expiresAt) {
      line.push(`Expires ${ connectionDate(meta.expiresAt, now) }`);
    }
    line.push(...(extra || []).filter(Boolean));
  }
  const revokeUrl = def.revoke?.url || (def.base ? def.createUrl || def.base : '') || def.createUrl || '';
  const revoke = def.revoke?.page && revokeUrl ? [{ id: 'revoke-page', label: def.revoke.page }] : [];
  const sourceHost = connectionHostOf(revokeUrl) || def.host || '';
  const sourceLabel = sourceHost || def.provider || '';
  const canView = set && ['github', 'jira', 'confluence', 'figma', 'vpn', 'aws', 'registry'].includes(id);
  const extras = connectionExtras(id, { set, admin });
  let face;
  let caret;

  if (status === 'not-connected') {
    face = missingAddress && !admin ? { id: 'note', label: 'Copy a note for your administrator' } : { id: 'connect', label: id === 'agent' ? 'Sign in' : 'Connect' };
    caret = [];
  } else {
    face = { id: 'edit', label: 'Edit' };
    caret = [{ id: 'check', label: 'Check now' }, { id: 'remove', label: 'Remove' }, ...revoke];
  }
  if (extras.length && status !== 'not-connected') {
    caret = [...caret, { id: 'divider-extras', divider: true }, ...extras];
  }

  const tooltip = [def.why, def.unlocks ? `Unlocks: ${ def.unlocks }` : ''].filter(Boolean).join(' ');

  return {
    id, name: def.name, status, statusText, tone, line, face, caret, unlocks: def.unlocks, tooltip, sourceUrl: revokeUrl, sourceLabel, canView, fields: connectionInlineFields(id),
  };
}

/** Inline editable fields for a connection row in Settings → Connections (`[{ key, label, kind, tooltip }]`). */
export function connectionInlineFields(id) {
  return {
    github: [
      { key: 'GH_TOKEN', label: 'Personal access token', kind: 'token', tooltip: 'Used to read your pull requests and issues on My Work, push branches from workspaces, and back up Notes.' },
    ],
    jira: [
      { key: 'jiraBase', label: 'Jira address', kind: 'url', tooltip: 'Base URL of the Jira instance Dev connects to for bug lists and triage.' },
      { key: 'JIRA_TOKEN', label: 'Personal access token', kind: 'token', tooltip: 'Used to read and update your Jira bugs on My Work and in Triage.' },
    ],
    'jira-address': [
      { key: 'jiraBase', label: 'Jira address (https://…)', kind: 'url', tooltip: 'Base URL of the Jira instance Dev connects to for bug lists and triage.' },
    ],
    confluence: [
      { key: 'confluenceBase', label: 'Confluence address', kind: 'url', tooltip: 'Base URL of the Confluence instance your agents search and read.' },
      { key: 'CONFLUENCE_TOKEN', label: 'Personal access token', kind: 'token', tooltip: 'Used by your agents to search and read Confluence documentation pages as you.' },
    ],
    'confluence-address': [
      { key: 'confluenceBase', label: 'Confluence address (https://…)', kind: 'url', tooltip: 'Base URL of the Confluence instance your agents search and read.' },
    ],
    figma: [
      { key: 'FIGMA_API_KEY', label: 'Personal access token', kind: 'token', tooltip: 'Used by your agents to inspect Figma frames linked in issues and pull requests for design fidelity checks.' },
    ],
    'rancher-oauth': [
      { key: 'GITHUB_OAUTH_CLIENT_ID', label: 'Client ID', kind: 'text', tooltip: 'OAuth Client ID configured on provisioned Rancher instances and public share hosts for GitHub sign-in.' },
      { key: 'GITHUB_OAUTH_CLIENT_SECRET', label: 'Client secret', kind: 'token', tooltip: 'OAuth Client secret paired with the Client ID to enable GitHub authentication on provisioned Ranchers and shares.' },
    ],
    registry: [
      { key: 'PRIME_REGISTRY_USER', label: 'Username', kind: 'text', tooltip: 'SUSE registry username used to pull Rancher Prime images.' },
      { key: 'PRIME_REGISTRY_PASSWORD', label: 'Password', kind: 'password', tooltip: 'SUSE registry password used to pull Rancher Prime images.' },
    ],
    vpn: [
      { key: 'VPN_USERNAME', label: 'Username', kind: 'text', tooltip: 'VPN username used to reach internal hosts from workspaces and agents.' },
      { key: 'VPN_PASSWORD', label: 'Password', kind: 'password', tooltip: 'VPN password paired with your username to authenticate the tunnel.' },
    ],
    aws: [
      { key: 'AWS_ACCESS_KEY_ID', label: 'Access key ID', kind: 'text', tooltip: 'AWS IAM access key ID used to provision EC2 instances for Ranchers and clusters.' },
      { key: 'AWS_SECRET_ACCESS_KEY', label: 'Secret access key', kind: 'password', tooltip: 'AWS IAM secret access key paired with the access key ID for EC2 provisioning.' },
    ],
  }[id] || [];
}

/** The rows a connection adds after a divider in its caret (the design's 3.3, sign-off A and B). */
export function connectionExtras(id, { set = false } = {}) {
  if (!set) {
    return [];
  }

  return {
    github: [{ id: 'author', label: 'Change commit author and agent credit' }],
    agent:  [{ id: 'switch', label: 'Switch agent' }],
    vpn:    [{ id: 'logout', label: 'Log out' }],
    aws:    [{ id: 'cert-email', label: 'Change certificate email' }],
  }[id] || [];
}

/**
 * Settings → Connections' groups, from a `{ <id>: state }` map:
 *   - `yours`, `fold`, `shared` kept for compatibility with existing callers/tests
 *   - `services`: grouped by source/service (`GitHub`, `Coding agent`, `Atlassian`, `Design & network`, `Infrastructure & provisioning`),
 *     with any unconnected personal connections folded under `Not connected yet (N)`.
 */
export function connectionGroups(states = {}, { admin = false, settings = {}, now = Date.now() } = {}) {
  const rows = CONNECTION_ORDER.map((id) => connectionRow(id, { ...(states[id] || {}), admin, settings, now })).filter(Boolean);
  let yours = rows.filter((r) => r.status !== 'not-connected');
  let fold = rows.filter((r) => r.status === 'not-connected');

  if (!yours.length) {
    yours = fold.filter((r) => r.id === 'github');
    fold = fold.filter((r) => r.id !== 'github');
  }
  const shared = ['browser', 'rancher-oauth', 'jira-address', 'confluence-address']
    .filter((id) => ['browser', 'rancher-oauth'].includes(id) ? !!states[id] : true)
    .map((id) => connectionSharedRow(id, {
      ...(states[id] || {}), admin, settings, now,
    }))
    .filter(Boolean);

  const byId = Object.fromEntries([...yours, ...shared].map((r) => [r.id, r]));
  const pickRows = (ids) => ids.map((id) => byId[id]).filter(Boolean);
  const services = [
    { id: 'github', label: 'GitHub', rows: pickRows(['github', 'browser', 'rancher-oauth']) },
    { id: 'agent', label: 'Coding agent', rows: pickRows(['agent']) },
    { id: 'jira', label: 'Jira', rows: pickRows(byId.jira ? ['jira'] : ['jira-address']) },
    { id: 'confluence', label: 'Confluence', rows: pickRows(byId.confluence ? ['confluence'] : ['confluence-address']) },
    { id: 'figma', label: 'Figma', rows: pickRows(['figma']) },
    { id: 'vpn', label: 'VPN', rows: pickRows(['vpn']) },
    { id: 'aws', label: 'AWS', rows: pickRows(['aws']) },
    { id: 'registry', label: 'SUSE registry', rows: pickRows(['registry']) },
  ].filter((g) => g.rows.length > 0);

  return {
    yours, fold, shared, services,
  };
}

/** Validate a GitHub OAuth app Client ID and client secret for provisioned Ranchers and share hosts. */
export function connectionRancherOauthOutcome(clientId = '', clientSecret = '') {
  const id = String(clientId || '').trim();
  const secret = String(clientSecret || '').trim();
  const base = {
    canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [], expiresAt: '', link: null, differentLogin: '',
  };

  if (!/^[A-Za-z0-9._-]{8,64}$/.test(id)) {
    return { ...base, state: 'refused', tone: 'error', sentence: 'Enter the GitHub OAuth app\'s Client ID.' };
  }
  if (!/^[A-Za-z0-9._-]{20,120}$/.test(secret)) {
    return { ...base, state: 'refused', tone: 'error', sentence: 'Enter the GitHub OAuth app\'s client secret.' };
  }

  return {
    ...base, state: 'ok', tone: 'done', canSave: true, identity: id, sentence: connectionSuccess('rancher-oauth', { identity: id }),
  };
}

/** Validate a Let's Encrypt contact email for public share certificates. */
export function connectionCertEmailOutcome(email = '') {
  const clean = String(email || '').trim();
  const base = {
    canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [], expiresAt: '', link: null, differentLogin: '',
  };

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    return { ...base, state: 'refused', tone: 'error', sentence: 'Enter an email address with an @.' };
  }

  return {
    ...base, state: 'ok', tone: 'done', canSave: true, identity: clean, sentence: connectionSuccess('cert-email', { identity: clean }),
  };
}

/** A row of "Shared on this Rancher": the browser session, provisioning OAuth/certificates, or an address only an administrator sets. */
export function connectionSharedRow(id, {
  set = false, meta = {}, admin = false, settings = {}, now = Date.now(),
} = {}) {
  const def = CONNECTIONS[id];

  if (!def) {
    return null;
  }
  const checkedAgo = connectionAgo(meta?.checkedAt, now);

  const tooltip = [def.why, def.unlocks ? `Unlocks: ${ def.unlocks }` : ''].filter(Boolean).join(' ');

  if (id === 'browser') {
    return {
      id,
      name:        def.name,
      status:      set ? 'connected' : 'not-connected',
      statusText:  set ? 'Connected' : 'Signed out',
      tone:        set ? 'done' : 'secondary',
      line:        [set && meta?.identity ? meta.identity : ''].filter(Boolean),
      face:        set ? { id: 'edit', label: 'Edit' } : { id: 'connect', label: 'Sign in' },
      caret:       set ? [{ id: 'check', label: 'Check now' }, { id: 'signout', label: 'Sign out' }, { id: 'revoke-page', label: def.revoke.page }] : [],
      unlocks:     def.unlocks,
      tooltip,
      sourceUrl:   def.revoke?.url || '',
      sourceLabel: 'github.com',
      canView:     false,
      fields:      [],
    };
  }
  if (id === 'rancher-oauth') {
    return {
      id,
      name:       def.name,
      status:     set ? 'connected' : 'not-connected',
      statusText: set ? 'Connected' : 'Not connected',
      tone:       set ? 'done' : 'secondary',
      line:       set
        ? [meta?.identity || ''].filter(Boolean)
        : [def.unlocks],
      face:    set ? { id: 'edit', label: 'Edit' } : { id: 'connect', label: 'Set up' },
      caret:   set
        ? [{ id: 'check', label: 'Check now' }, ...(meta?.fromRancher ? [] : [{ id: 'remove', label: 'Remove' }]), { id: 'revoke-page', label: def.revoke.page }]
        : [{ id: 'revoke-page', label: def.revoke.page }],
      unlocks:     def.unlocks,
      tooltip,
      sourceUrl:   def.revoke?.url || '',
      sourceLabel: 'github.com/settings/developers',
      canView:     set,
      fields:      connectionInlineFields(id),
    };
  }
  if (id === 'cert-email') {
    return {
      id,
      name:       def.name,
      status:     set ? 'connected' : 'not-connected',
      statusText: set ? 'Connected' : 'Not set',
      tone:       set ? 'done' : 'secondary',
      line:       set
        ? [meta?.identity || '', 'Let\'s Encrypt contact for public share links'].filter(Boolean)
        : [def.unlocks],
      face:    set ? { id: 'edit', label: 'Edit' } : { id: 'connect', label: 'Set email' },
      caret:   set ? [{ id: 'remove', label: 'Remove' }] : [],
      unlocks: def.unlocks,
      tooltip,
      fields:  [],
    };
  }
  const base = String(settings?.[def.setting] || '');
  const host = connectionHostOf(base);

  if (base) {
    // An address is Connected once Dev reached it this visit; until then it is only set.
    return {
      id,
      name:        def.name,
      status:      checkedAgo ? 'connected' : 'saved',
      statusText:  checkedAgo ? 'Connected' : 'Saved, not checked yet',
      tone:        checkedAgo ? 'done' : 'secondary',
      line:        [host].filter(Boolean),
      face:        admin ? { id: 'edit', label: 'Edit' } : { id: 'check', label: 'Check now' },
      caret:       admin ? [{ id: 'check', label: 'Check now' }, { id: 'change-address', label: 'Change address' }] : [],
      unlocks:     def.unlocks,
      tooltip,
      sourceUrl:   base,
      sourceLabel: host,
      canView:     false,
      fields:      admin ? connectionInlineFields(id) : [],
    };
  }

  return {
    id,
    name:       def.name,
    status:     'not-connected',
    statusText: 'Not connected',
    tone:       'secondary',
    line:       [admin ? def.why : `${ def.service } is not set up on this Rancher yet. An administrator sets its address once.`],
    face:       admin ? { id: 'connect', label: def.title } : { id: 'note', label: 'Copy a note for your administrator' },
    caret:      [],
    unlocks:    def.unlocks,
    tooltip,
  };
}

/** The note a person who is not an administrator copies for one (section 8.1). */
export function connectionAdminNote(service, rancherHost = '') {
  return `Please set the ${ service } address for Dev on ${ rancherHost || 'this Rancher' }: open Dev → Settings → Connections → ${ service }.`;
}

/** The Remove confirmation's parts (section 8.1, split as the design's 3.4 draws it). */
export function connectionRemoveText(id, ctx = {}) {
  if (id === 'made-token') {
    const name = String(ctx.token?.name || '');
    const what = /^Workspace /.test(name) ? `The workspace ${ name.slice('Workspace '.length) }` : (/^Share of /.test(name) ? `The ${ name.toLowerCase() }` : 'The agent drawer');

    return {
      title: 'Revoke this token?', stops: `${ what } loses its access to this Rancher until you open it again.`, revoke: null, face: 'Revoke', done: 'Revoked.',
    };
  }
  const def = connectionOf(id, ctx);

  if (!def) {
    return null;
  }
  const revokeAt = def.revoke?.url ? def.revoke.label : (def.base ? def.revoke?.label : '');

  if (id === 'browser') {
    return {
      title: 'Sign out of github.com for everyone on this Rancher?', stops: def.stops, revoke: def.revoke, face: 'Sign out', done: 'Signed out. Close its session at GitHub to finish.',
    };
  }

  return {
    title:  `Remove your ${ def.credential }?`,
    stops:  def.stops,
    revoke: revokeAt ? { url: def.revoke.url || connectionCreateUrl(id, def.base), label: revokeAt } : null,
    face:   'Remove',
    done:   `Removed. Revoke it at ${ def.provider } to finish.`,
  };
}

/**
 * The tokens Dev minted on the person's behalf (section 3.15), from `/v3/tokens`'s items: the agent drawer's,
 * one per workspace, one per share. Anything else the person made themselves is not listed.
 */
export function connectionMadeTokens(items = [], me = '', now = Date.now()) {
  const out = [];

  for (const t of Array.isArray(items) ? items : []) {
    if (!t?.id || (me && t.userId && t.userId !== me) || t.expired || t.enabled === false) {
      continue;
    }
    const d = String(t.description || '');
    let name = '';
    let uses = '';

    if (d === 'Extension Studio agent terminal') {
      name = 'Agent drawer';
      uses = 'Used by the agent drawer';
    } else if (/^dev workspace /.test(d)) {
      name = `Workspace ${ d.slice('dev workspace '.length) }`;
      uses = 'Used by this workspace only';
    } else if (/^share [^:]+:/.test(d)) {
      name = `Share of ${ d.slice('share '.length).split(':')[0] }`;
      uses = 'Used by this share only';
    } else {
      continue;
    }
    const ends = Date.parse(t.expiresAt || '') || 0;
    const left = ends ? ends - now : 0;
    let endText = 'No end date';

    if (ends) {
      endText = left < 86_400_000 ? `Ends in ${ Math.max(1, Math.round(left / 3_600_000)) } hour${ Math.round(left / 3_600_000) === 1 ? '' : 's' }` : `Ends ${ connectionDate(ends, now) }`;
    }
    out.push({
      id: t.id, name, endText, line: ['Rancher token', uses, t.created ? `Made ${ connectionDate(t.created, now) }` : ''].filter(Boolean),
    });
  }

  return out;
}

/** Parse the metadata key; an unreadable one is empty, never a failure. */
export function connectionMetaRead(raw) {
  try {
    const parsed = JSON.parse(String(raw || '{}'));

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The metadata with one connection's entry set (or removed, for null), as the string the store keeps. Only the
 * fields Connections draws are kept, and a hint that is not one of the two shapes is dropped, so a value can
 * never be stored here by mistake.
 */
export function connectionMetaWrite(raw, id, entry) {
  const all = connectionMetaRead(raw);

  if (!entry) {
    delete all[id];

    return JSON.stringify(all);
  }
  const hint = String(entry.hint || '');

  all[id] = {
    ...(entry.identity ? { identity: String(entry.identity).slice(0, 200) } : {}),
    ...(/^(••••.{4}|Saved)$/.test(hint) ? { hint } : {}),
    ...(Array.isArray(entry.scopes) && entry.scopes.length ? { scopes: entry.scopes.map(String).slice(0, 20) } : {}),
    ...(entry.checkedAt ? { checkedAt: String(entry.checkedAt) } : {}),
    ...(entry.expiresAt ? { expiresAt: String(entry.expiresAt) } : {}),
    ...(entry.extra ? { extra: String(entry.extra).slice(0, 200) } : {}),
    // The last check's refusal, in its fixed sentence: what the row and the inbox's one item say until a check passes.
    ...(entry.problem ? { problem: String(entry.problem).slice(0, 200) } : {}),
  };

  return JSON.stringify(all);
}

/**
 * The commit author Dev proposes from a GitHub profile (section 3.3): the profile name, else the login; the
 * public email, else GitHub's noreply address.
 */
export function connectionAuthorFrom(profile = {}) {
  const login = String(profile.login || '');
  const id = Number(profile.id) || 0;
  const name = String(profile.name || '').trim() || login;
  const email = String(profile.email || '').trim() || (login ? `${ id ? `${ id }+` : '' }${ login }@users.noreply.github.com` : '');

  return { name, email, login };
}

/** The author line's checks (the sign-off's two sentences). */
export function connectionAuthorErrors({ name = '', email = '' } = {}) {
  return {
    name:  String(name).trim() ? '' : 'Enter a name.',
    email: /@/.test(String(email)) ? '' : 'Enter an email address with an @.',
  };
}

/**
 * Whether the fix pushes to a branch of the repository itself rather than to a fork: the repository is under the
 * person's own login (onboarding P4, R19), so there is nothing to fork and no fork is made or named.
 */
export function connectionOwnRepo(login = '', repo = '') {
  const owner = String(repo || '').split('/')[0] || '';

  return !!login && !!owner && owner.toLowerCase() === String(login).toLowerCase();
}

/** The author sheet's why line: a branch of the repository itself, or a fork (R19). */
export function connectionAuthorWhy(own) {
  return own ? 'Commits need an author, and the fix needs a branch to push to.' : CONNECTIONS.author.why;
}

/** "Commits from your workspaces will be authored as <name> <<email>> and pushed to your fork <login>/<repo>." */
export function connectionAuthorSentence({
  name = '', email = '', login = '', repo = '',
} = {}) {
  const repoName = String(repo || '').split('/')[1] || repo;

  if (connectionOwnRepo(login, repo)) {
    return {
      lead: 'Commits from your workspaces will be authored as ', who: `${ name } <${ email }>`, mid: ' and pushed to a branch of ', fork: repo, tail: '.', noFork: '', own: true,
    };
  }

  return {
    lead:  'Commits from your workspaces will be authored as ',
    who:   `${ name } <${ email }>`,
    mid:   ' and pushed to your fork ',
    fork:  `${ login }/${ repoName }`,
    tail:  '.',
    noFork: `You do not have a fork of ${ repo } yet. Dev will create ${ login }/${ repoName } on GitHub.`,
  };
}

/** The attribution choice, its question and the two answers (section 8.2); the store's value for each. */
export const CONNECTION_ATTRIBUTION = {
  question: 'When an agent commits or opens a pull request for you:',
  options:  [{ value: 'credit', label: 'Credit the agent' }, { value: 'none', label: 'No agent credit' }],
  /** A new person's default (decision D3); a saved value is always kept. */
  default:  'credit',
};

/**
 * The inbox item for a saved credential that stopped working, or that expires within a week (section 7):
 * one per credential, `connection-<id>`, with one action that opens the ask. Null when there is nothing to say.
 * A network failure is not an expiry and makes no item.
 */
export function connectionInboxItem(id, {
  set = false, problem = '', reason = '', expiresAt = '', now = Date.now(),
} = {}) {
  const def = CONNECTIONS[id];

  if (!def || !set) {
    return null;
  }
  const noun = id === 'vpn' ? 'VPN' : def.credential;

  if (problem) {
    if (id === 'agent') {
      return { id: `connection-${ id }`, group: 'needs', title: 'Claude Code is signed out.', action: 'Sign in' };
    }
    if (id === 'browser') {
      return { id: `connection-${ id }`, group: 'needs', title: 'The shared github.com session ended.', action: 'Sign in' };
    }
    if (id === 'vpn') {
      return { id: `connection-${ id }`, group: 'needs', title: 'Your VPN session ended.', action: 'Enter a new code' };
    }

    return {
      id: `connection-${ id }`, group: 'needs', title: `Your ${ noun } stopped working${ reason ? ` (${ reason })` : '' }.`, action: 'Replace it',
    };
  }
  const days = connectionDaysLeft(expiresAt, now);

  if (days !== null && days <= CONNECTION_WARN_DAYS) {
    return {
      id: `connection-${ id }`, group: 'fyi', title: `Your ${ noun } expires on ${ connectionDate(expiresAt, now) }.`, action: 'Replace it',
    };
  }

  return null;
}

/** The quiet line a widget draws in place of its content (section 8.3). */
export function connectionWidgetLine(id, state) {
  const def = CONNECTIONS[id];

  if (!def) {
    return '';
  }
  if (state === 'failed') {
    return `${ def.provider } is disconnected.`;
  }

  return `Connect ${ def.provider } to see this.`;
}

/** Whether a message about to be sent in chat looks like a credential (S-8): the composer warns before it goes. */
export function connectionLooksSecret(text) {
  return /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|figd_[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|sk-ant-[A-Za-z0-9_-]{16,})|-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE)-----/.test(String(text || ''));
}

/** The composer's warning (the design's row 10, approved). */
export const CONNECTION_CHAT_WARNING = 'That looks like a token. Enter it where Dev asks for it, not in chat.';
