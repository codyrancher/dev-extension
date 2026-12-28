// Every credential Dev asks for, said the same way: one ask, one credential, asked when first needed
// (onboarding P3, "Token intake, one at a time"). The words are the PM's section 8 and the sign-off's
// approved additions; the sheet (components/connect/ConnectSheet.vue) and Settings → Connections
// (components/connect/ConnectionsSection.vue) draw from here and from nothing else, so a sentence is
// changed in one place.
//
// Pure, for node tests: connect.ts makes the calls and holds the state.

import {
  GITHUB_SCOPES, githubScopeHas, githubScopeList, githubTokenNewUrl, githubScopesWithout,
} from './github-scopes.mjs';
import { claudeConnectionLine, claudeConnectionStateText, CLAUDE_CONNECTION_FAILED } from './claude-connection.mjs';
import { SHARED_BROWSER_USE } from './browser-session.mjs';
import { agoFullUnits } from './time-format.mjs';

/**
 * Each ask says two things (the person, 2026-11-30): `what` the credential is, in one plain line, and `why`, one or
 * two sentences on what it will be used for from now on. Where it is kept and who can read it are not said. Settings
 * → Connections draws each row from the same `name` (which the sheet's `title` names) and the same `why`, so the
 * sheet and Settings say one thing.
 */

/**
 * The key, in the person's own store, that holds what Connections draws: per connection the identity it
 * resolved to, the masked hint, the scopes found, when it was last checked and when it expires. Never a value.
 */
export const CONNECTION_META_KEY = 'DEV_CONNECTIONS';

/** The hint's bullets: four, whatever the value's length, so the hint never says how long it is. */
export const CONNECTION_MASK = '••••';

/** A token's expiry warning starts this many days before it ends (section 7). */
export const CONNECTION_WARN_DAYS = 7;
/** Without these no agent works or pushes, so their last day is said again, as something to do. */
const CONNECTION_STOPS_AGENTS = ['agent', 'github'];

/** Every GitHub scope the one token is asked for, with what each is for (github-scopes.mjs holds the list). */
export const CONNECTION_GITHUB_SCOPES = GITHUB_SCOPES;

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
 * (`co•••@example.com`), so a screen shared or captured does not show it whole; a name the CLI recorded instead of an
 * email is shown as it is.
 */
export function connectionAccountShown(account) {
  const text = String(account || '').trim().slice(0, 200);
  const at = text.lastIndexOf('@');

  if (at < 1) {
    return text;
  }

  return `${ text.slice(0, Math.min(2, at)) }${ CONNECTION_MASK.slice(0, 3) }${ text.slice(at) }`;
}

/**
 * Where the Coding agent row's Edit goes: Settings → Agent CLI at how new conversations connect (Settings.vue's focus
 * target), on either connection. It used to open the Assistant panel, which is usually open already, so it did nothing.
 */
export const CONNECTION_AGENT_EDIT_HASH = '#claude-connection';

/**
 * The Coding agent row's facts, from GET /system/health's `cli.claude`: `{ set, identity, checkedAt, problem }`. On
 * Claude Platform on AWS it is the connection new conversations take, with its check, and not the login's account,
 * which only the conversations begun on it still use; on the login, its sign-in as before. `checkedAt` is when health
 * was read.
 */
export function connectionAgentFacts(claude = {}, checkedAt = '') {
  const c = claude?.connection;

  if (c?.via === 'aws') {
    const failed = CLAUDE_CONNECTION_FAILED.includes(c.state);
    const checked = failed || c.state === 'connected';

    return {
      set: true, identity: checked ? claudeConnectionLine(c) : '', checkedAt: checked ? checkedAt : '', problem: failed ? claudeConnectionStateText(c.state) : '',
    };
  }
  const set = claude?.state === 'signed-in';

  return {
    set, identity: set ? connectionAccountShown(claude?.account || '') : '', checkedAt: set ? checkedAt : '', problem: '',
  };
}

/** What of health's `cli.claude.connection` the Coding agent row is drawn from, as one string: a change is a new row. */
export function connectionAgentKey(claude = {}) {
  const c = claude?.connection || {};

  return [c.via, c.state, c.workspace, c.region].map((v) => v || '').join('/');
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

/** GitHub's token page with every scope ticked, described with this Rancher's host (github-scopes.mjs). */
export function connectionGithubCreateUrl(rancherHost = '') {
  return githubTokenNewUrl(rancherHost);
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
    what:     'A personal access token for your GitHub account.',
    why:      'My Work lists your pull requests and issues with it, and your agents push fixes and post reviews as you.',
    create:   'Create a token with every scope below already ticked.',
    scopes:   CONNECTION_GITHUB_SCOPES,
    // Two steps the first time: the token, then the commit author it gives, shown and editable before anything is
    // saved (the person, 2026-11-30: one GitHub ask, and a sheet shows what it will use). With an author saved, or
    // when replacing the token, the token alone.
    steps:    [
      { id: 'token', fields: [{ key: 'GH_TOKEN', label: 'Paste the token (starts with ghp_)', kind: 'token' }] },
      {
        id: 'author', what: 'The name and email on your commits, from your GitHub account.', why: 'Your agents sign the commits of your fixes with them.', fields: [{ key: 'GIT_NAME', label: 'Commit name', kind: 'text' }, { key: 'GIT_EMAIL', label: 'Commit email', kind: 'email' }],
      },
    ],
    keys:     ['GH_TOKEN'],
    hint:     'last4',
    noun:     'token',
    credential: 'GitHub token',
    stops:    'My Work lists, pushes from your workspaces and Notes backup will stop.',
    revoke:   { url: 'https://github.com/settings/tokens', label: 'github.com/settings/tokens', page: 'Open GitHub\'s token page' },
    group:    'yours',
    checks:   'browser',
    expects:  ['github-classic', 'github-fine', 'github-oauth'],
  },
  agent: {
    id:       'agent',
    name:     'Claude Code',
    provider: 'Claude Code',
    host:     'claude.ai',
    title:    'Sign in to Claude Code',
    what:     'The Claude account your coding agents run on.',
    why:      'Your conversations, fixes and reviews run on it.',
    create:   'Open the sign-in page, approve, and copy the code it shows.',
    steps:    [{ id: 'code', fields: [{ key: 'AGENT_CODE', label: 'Paste the code', kind: 'code' }] }],
    keys:     [],
    hint:     'saved',
    noun:     'sign-in',
    credential: 'Claude Code sign-in',
    stops:    'Your conversations, fixes and reviews will stop until you sign in again.',
    revoke:   { url: 'https://claude.ai/settings/account', label: 'claude.ai/settings/account', page: 'Open Claude\'s account page' },
    group:    'yours',
    checks:   'rancher',
    expects:  ['code', 'unknown'],
  },
  jira: {
    id:       'jira',
    name:     'Jira',
    provider: 'Jira',
    title:    'Connect Jira',
    what:     'A personal access token for Jira on <host>.',
    why:      'During interrupt duty your agents read and update the bugs in your team\'s Jira queue with it, to triage, reproduce and fix them. My Work\'s Jira list uses it too.',
    create:   'Create a token in Jira and name it Workbench.',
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
    expects:  ['unknown', 'atlassian'],
  },
  confluence: {
    id:       'confluence',
    name:     'Confluence',
    provider: 'Confluence',
    title:    'Connect Confluence',
    what:     'A personal access token for Confluence on <host>.',
    why:      'Your agents read the interrupt duty notes and the lab page for reaching Harvester and the shared lab instances with it. It also lets them search Confluence for you.',
    create:   'Create a token in Confluence and name it Workbench.',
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
    expects:  ['unknown', 'atlassian'],
  },
  figma: {
    id:       'figma',
    name:     'Figma',
    provider: 'Figma',
    host:     'api.figma.com',
    title:    'Connect Figma',
    what:     'A personal access token for your Figma account.',
    why:      'Your agents view the designs UX provides in the Figma frames linked from issues and pull requests, build to them, and check a change against them in review.',
    create:   'In Figma: Settings → Security → Personal access tokens. Choose File content: Read-only.',
    createUrl: 'https://www.figma.com/settings',
    steps:    [{ id: 'token', fields: [
      { key: 'FIGMA_API_KEY', label: 'Paste the token (starts with figd_)', kind: 'token' },
      // Figma tells nobody when a token ends, so its person may; kept beside it, never as a value of the store.
      { key: 'FIGMA_EXPIRES', label: 'Expires on (optional)', kind: 'date', optional: true },
    ] }],
    keys:     ['FIGMA_API_KEY'],
    hint:     'last4',
    noun:     'token',
    credential: 'Figma token',
    stops:    'Design checks in reviews will stop.',
    revoke:   { url: 'https://www.figma.com/settings', label: 'figma.com/settings', page: 'Open Figma\'s settings' },
    group:    'yours',
    checks:   'rancher',
    expects:  ['figma'],
  },
  vpn: {
    id:       'vpn',
    name:     'VPN',
    provider: 'VPN',
    title:    'Connect a VPN',
    what:     'The profile and login for your VPN.',
    why:      'Your agents reach the shared Harvester instances in the lab through it, to develop or review against.',
    create:   'Choose the .ovpn file your VPN gave you.',
    steps:    [
      { id: 'profile', fields: [{ key: 'VPN_PROFILE', label: 'Profile file', kind: 'file' }] },
      { id: 'login', fields: [{ key: 'VPN_USERNAME', label: 'Username', kind: 'text' }, { key: 'VPN_PASSWORD', label: 'Password', kind: 'password' }] },
      { id: 'probe', optional: true, fields: [{ key: 'VPN_PROBE', label: 'A machine that only answers on the VPN (host:port), so Workbench can tell you when it is up.', kind: 'text' }] },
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
  },
  aws: {
    id:       'aws',
    name:     'AWS',
    provider: 'AWS',
    host:     'ec2.amazonaws.com',
    title:    'Connect AWS',
    what:     'An access key for your AWS account.',
    why:      'It is used to provision clusters and Rancher instances to develop and verify against.',
    create:   'Create an access key for a user with this policy.',
    createUrl: 'https://console.aws.amazon.com/iam/home#/security_credentials',
    steps:    [
      { id: 'key', fields: [{ key: 'AWS_REGION', label: 'Region', kind: 'region' }, { key: 'AWS_ACCESS_KEY_ID', label: 'Access key ID', kind: 'text' }, { key: 'AWS_SECRET_ACCESS_KEY', label: 'Secret access key', kind: 'password' }] },
      { id: 'network', title: 'Where should they run?', what: 'The network new machines join.', why: 'The Ranchers and clusters you create run in it.', fields: [{ key: 'AWS_NETWORK', label: 'Network', kind: 'choice' }] },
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
  },
  registry: {
    id:       'registry',
    name:     'SUSE registry',
    provider: 'the SUSE registry',
    host:     CONNECTION_REGISTRY_HOST,
    title:    'Sign in to the SUSE registry',
    what:     'Your login for the SUSE registry.',
    why:      'It is used to provision Rancher Prime instances and to get access to Prime apps.',
    steps:    [{ id: 'login', fields: [{ key: 'PRIME_REGISTRY_USER', label: 'Username', kind: 'text' }, { key: 'PRIME_REGISTRY_PASSWORD', label: 'Password', kind: 'password' }] }],
    keys:     ['PRIME_REGISTRY_USER', 'PRIME_REGISTRY_PASSWORD'],
    hint:     'saved',
    noun:     'password',
    credential: 'SUSE registry login',
    stops:    'New Ranchers on Prime versions will stop pulling their images. Instances already created keep their copy.',
    group:    'yours',
    checks:   'rancher',
    expects:  ['unknown'],
  },
  browser: {
    id:       'browser',
    name:     'GitHub browser session',
    provider: 'github.com',
    host:     'github.com',
    title:    'Sign in to the GitHub browser session',
    what:     'A github.com sign-in for your agents\' browser.',
    why:      `Your agents drive it to ${ SHARED_BROWSER_USE } as you, and uploading needs this sign-in.`,
    steps:    [
      { id: 'login', fields: [{ key: 'GITHUB_USERNAME', label: 'Username', kind: 'text' }, { key: 'GITHUB_PASSWORD', label: 'Password', kind: 'password' }] },
      { id: 'otp', fields: [{ key: 'GITHUB_OTP', label: 'Two-factor code', kind: 'code' }] },
    ],
    keys:     [],
    hint:     'saved',
    noun:     'sign-in',
    credential: 'github.com session',
    stops:    'Your agents can\'t attach recordings until you sign in again.',
    revoke:   { url: 'https://github.com/settings/sessions', label: 'github.com/settings/sessions', page: 'Open GitHub\'s sessions page' },
    group:    'yours',
    checks:   'rancher',
    expects:  ['unknown', 'code'],
  },
  'rancher-oauth': {
    id:         'rancher-oauth',
    name:       'GitHub OAuth app',
    provider:   'GitHub',
    service:    'GitHub OAuth app',
    host:       'github.com',
    title:      'Set up GitHub OAuth app',
    what:       'A GitHub OAuth app for the Ranchers you create.',
    why:        'It sets up your Rancher instances to use GitHub sign-in on their own, so nobody has to make and hand out passwords. That helps most when you share a change with others.',
    create:     'Open GitHub\'s OAuth Apps page',
    createUrl:  'https://github.com/settings/developers',
    steps:      [{ id: 'token', fields: [{ key: 'GITHUB_OAUTH_CLIENT_ID', label: 'Client ID', kind: 'text' }, { key: 'GITHUB_OAUTH_CLIENT_SECRET', label: 'Client secret', kind: 'token' }] }],
    keys:       ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET'],
    hint:       'last4',
    noun:       'client secret',
    credential: 'GitHub OAuth app client secret',
    stops:      'New Ranchers and share hosts will fall back to this Rancher\'s own GitHub login secret (if any), or local login only.',
    revoke:     { url: 'https://github.com/settings/developers', label: 'github.com/settings/developers', page: 'Open GitHub\'s OAuth Apps page' },
    group:      'yours',
    checks:     'browser',
    expects:    ['unknown'],
  },
  'cert-email': {
    id:         'cert-email',
    name:       'Share certificates',
    provider:   'Let\'s Encrypt',
    service:    'Share certificates',
    title:      'Set up share certificates',
    what:       'The contact email for your share certificates.',
    why:        'It is used to get valid HTTPS certificates for the sslip.io addresses of your Rancher instances and of your static shares, such as workspace builds and Storybook.',
    steps:      [{ id: 'email', fields: [{ key: 'LETSENCRYPT_EMAIL', label: 'Let\'s Encrypt contact email', kind: 'email' }] }],
    keys:       ['LETSENCRYPT_EMAIL'],
    hint:       'saved',
    noun:       'email address',
    credential: 'Let\'s Encrypt contact email',
    stops:      'New public shares will use the ingress controller\'s self-signed certificate.',
    group:      'yours',
    checks:     'browser',
    expects:    ['unknown'],
  },
  author: {
    id:       'author',
    name:     'Commit author',
    title:    'Commit author and agent credit',
    what:     'The name and email on your commits, and your fork for pull requests.',
    steps:    [{ id: 'author', fields: [{ key: 'GIT_NAME', label: 'Name', kind: 'text' }, { key: 'GIT_EMAIL', label: 'Email', kind: 'email' }] }],
    keys:     ['GIT_NAME', 'GIT_EMAIL', 'AGENT_ATTRIBUTION'],
    group:    'none',
  },
};

/** The order of section 3: rows in "Yours" and in its fold follow it. */
export const CONNECTION_ORDER = ['github', 'agent', 'jira', 'confluence', 'figma', 'vpn', 'aws', 'registry'];

/**
 * The connections that only make sense inside SUSE's lab: SUSE's Jira and Confluence (fixed servers), the lab's VPN
 * and the SUSE registry. Workbench is a Rancher extension for anyone, and a new person was offered all four as their
 * own (the fresh-install test, C7). They are a group of their own in Settings → Connections, shown, and asked for, only
 * while Settings' "Show SUSE lab connections" is on.
 */
export const CONNECTION_SUSE_LAB = ['jira', 'confluence', 'vpn', 'registry'];

/** The switch's words: its label, and the line under it. */
export const CONNECTION_SUSE_LAB_COPY = {
  label: 'Show SUSE lab connections',
  what:  'Jira, Confluence, the VPN and the SUSE registry, for work inside SUSE\'s lab.',
};

/**
 * Whether the SUSE lab connections are shown and asked for: the switch's setting (`on`, `off`) when it was set, else on
 * exactly when one of them is connected (`connected`, the ids saved), so a Rancher that uses them keeps them and a new
 * one does not see them.
 */
export function connectionSuseLabOn(setting = '', connected = []) {
  if (setting === 'on' || setting === 'off') {
    return setting === 'on';
  }

  return CONNECTION_SUSE_LAB.some((id) => (connected || []).includes(id));
}

/** The secret kinds: every field of one of these is a masked UiSecretInput (S-1). */
export const CONNECTION_SECRET_KINDS = ['token', 'password', 'code', 'pem'];

/** The input a field that is not a secret is drawn as. */
export function connectionFieldType(field) {
  return ['email', 'url', 'date'].includes(field?.kind) ? field.kind : 'text';
}

/**
 * Every key that holds a secret: lint-ui and the tests refuse a plain input bound to one. Each is a store key but
 * MACHINE_PASSWORD, the Add a machine sheet's password, which only the person's agent pod keeps (designs/machines).
 */
export const CONNECTION_SECRET_KEYS = ['GH_TOKEN', 'JIRA_TOKEN', 'CONFLUENCE_TOKEN', 'FIGMA_API_KEY', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH', 'PRIME_REGISTRY_PASSWORD', 'RANCHER_PASSWORD', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_OAUTH_CLIENT_SECRET', 'MACHINE_PASSWORD'];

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
    what:      fill(def.what),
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

/** The VPN code on its own, when the profile and login are saved and only the day's code is missing. */
export const CONNECTION_VPN_CODE = {
  title: 'Enter your VPN code',
  what:  'The one-time code for your VPN, which ends its session every day.',
  why:   'It reconnects agents to the shared Harvester instances in the lab, to develop or review against.',
};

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
  // GitHub down, in maintenance or rate limiting (a 403 or a 429) says nothing about the token: not checked, so
  // not refused.
  if (status !== 200) {
    return {
      ...base, state: 'unreachable', tone: 'attention', sentence: `GitHub is not answering right now (${ status }), so the token was not checked. Nothing was saved. Try again later.`,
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
      if (!githubScopeHas(scopes, scope.name)) {
        (scope.required ? missingRequired : missingWanted).push(scope.name);
      }
    }
  }
  if (missingRequired.length) {
    return {
      ...ok, state: 'missing-required', tone: 'error', sentence: `This token is missing ${ githubScopeList([...missingRequired, ...missingWanted]) }. Nothing can be read or pushed without repo.`, link: CONNECTION_GITHUB_EVERY_SCOPE,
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
  // Only optional ones: the sheet's face becomes "Continue without them", and the line says what will not work (C2).
  if (missingWanted.length) {
    return {
      ...ok, state: 'missing-wanted', tone: 'attention', saveAnyway: true, sentence: githubScopesWithout(missingWanted), link: CONNECTION_GITHUB_EVERY_SCOPE,
    };
  }

  return {
    ...ok, state: 'ok', tone: 'done', canSave: true, sentence: connectionSuccess('github', { identity: login }, expiresAt, now),
  };
}

/** A token missing a scope is answered in the same sheet with the same create link: one token, every scope, asked once. */
const CONNECTION_GITHUB_EVERY_SCOPE = { label: 'Create one with every scope ticked', href: 'github' };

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
    'rancher-oauth':      `Saved GitHub OAuth app ${ who }.`,
    'cert-email':         `Certificates will use ${ who }.`,
  };
  const line = lines[id] || `Connected as ${ who }.`;
  const date = expiresAt ? connectionDate(expiresAt, now) : '';

  return date ? `${ line } Expires ${ date }.` : line;
}

/**
 * What a check made from the cluster means (Jira, Confluence, Figma, the registry, the addresses): dev-api
 * answers `{ state, identity, version, host, expiresAt, status }` with state ok, refused, expired, forbidden,
 * unreachable or not-found, never the value or the provider's message. `unreachable` with a status is the provider
 * answering but not serving the read (down, in maintenance, rate limited). A state this does not know is read as
 * unreachable, never as a refusal: only the provider turning the credential down may say it stopped working.
 */
export function connectionCheckOutcome(id, answer = {}, now = Date.now()) {
  const def = CONNECTIONS[id] || {};
  const host = String(answer.host || def.host || 'the server');
  const noun = def.noun || 'token';
  const base = {
    canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [], expiresAt: '', link: null, differentLogin: '',
  };
  const known = ['ok', 'unreachable', 'not-found', 'expired', 'refused', 'forbidden'];
  const state = known.includes(answer.state) ? answer.state : 'unreachable';
  const status = Number(answer.status) || 0;

  if (state === 'ok') {
    return {
      ...base, state: 'ok', tone: 'done', canSave: true, identity: String(answer.identity || ''), expiresAt: String(answer.expiresAt || ''), sentence: connectionSuccess(id, answer, answer.expiresAt, now),
    };
  }
  if (state === 'unreachable' && status) {
    const who = def.provider ? `${ def.provider.charAt(0).toUpperCase() }${ def.provider.slice(1) } is not answering at ${ host }` : `${ host } is not answering`;

    return {
      ...base, state, tone: 'attention', sentence: `${ who } right now (${ status }), so the ${ id.endsWith('-address') ? 'address' : noun } was not checked. Nothing was saved. Try again later.`,
    };
  }
  if (state === 'unreachable') {
    const vpn = def.checks === 'rancher' && ['jira', 'confluence', 'registry'].includes(id);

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
  if (state === 'forbidden') {
    return { ...base, state, tone: 'error', sentence: `${ def.provider || 'The provider' } does not let your account in. Nothing was saved. Once it does, try this ${ noun } again.` };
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
  return agoFullUnits(at, now, { afterDay: (t, ref) => connectionDate(t, ref) });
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

/** A date as a date field gives it ("2027-03-01"), as the time it is kept as, that day's end; '' for none. */
export function connectionDayTime(day) {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) ? Date.parse(`${ day }T23:59:59Z`) : NaN;

  return Number.isNaN(at) ? '' : new Date(at).toISOString();
}

/** What a saved credential its provider turned down says, on its row and in the bell. */
export function connectionRefusedText(id) {
  return `${ CONNECTIONS[id]?.provider || 'It' } did not accept this ${ CONNECTIONS[id]?.noun || 'token' }.`;
}

/** What one says whose provider knows it and does not let its account in: another token of that account changes nothing. */
export function connectionForbiddenText(id) {
  return `${ CONNECTIONS[id]?.provider || 'It' } does not let your account in. A new ${ CONNECTIONS[id]?.noun || 'token' } will not help.`;
}

/**
 * The sentence kept beside a saved credential whose check failed. It is also what its row and the bell tell the two by,
 * since the sentence is all that is kept.
 */
export function connectionProblemText(id, state) {
  return state === 'forbidden' ? connectionForbiddenText(id) : connectionRefusedText(id);
}

/** What a replaced GitHub token did to the cluster's release Secrets that held the old one; '' when none did. */
export function connectionCopiesText(copies = []) {
  const left = copies.filter((copy) => !copy.updated).map((copy) => copy.name);

  if (left.length) {
    return `Releases still use the old token: Workbench could not update ${ left.join(' and ') } in dev-system.`;
  }

  return copies.length ? 'Releases use the new token too.' : '';
}

/**
 * What is known of a saved connection: what the last check from this page kept beside it (`meta`), and what dev-api's own
 * daily check found (`end`, one of GET /me/token-ends' tokens), the later of the two deciding whether it works. An end
 * only one of them knows is kept: a date the person gave Figma's token is in `meta` alone.
 */
export function connectionKnown(id, meta = {}, end = null) {
  if (!end) {
    return meta || {};
  }
  const time = (at) => Date.parse(at || '') || 0;
  const later = time(end.checkedAt) >= Math.max(time(meta?.checkedAt), time(meta?.problemAt));
  const expiresAt = (later ? end.endsAt || meta?.expiresAt : meta?.expiresAt || end.endsAt) || '';

  if (!later) {
    return { ...meta, expiresAt };
  }

  return ['refused', 'forbidden'].includes(end.state) ? { ...meta, expiresAt, problem: connectionProblemText(id, end.state), refusedAt: end.refusedAt || '' } : {
    ...meta, expiresAt, problem: '', checkedAt: end.checkedAt,
  };
}

/**
 * One row of Settings → Connections, from what is known without reading any value:
 *   set       the connection's keys are in the store (or, for the agent and the browser, it is signed in)
 *   meta      what DEV_CONNECTIONS holds for it: { identity, hint, scopes, checkedAt, expiresAt }
 *   problem   a sentence when its last check failed ("GitHub did not accept this token."), else ''
 *   extra     items specific to it, after the expiry ("Commits as …", a host)
 *
 * `{ id, name, use, status, statusText, tone, line, face, caret }`, status connected, expiring, attention or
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
  // Connected is said only of what a check has passed (the PM's grade, #16): a value saved and never checked is
  // "Saved, not checked yet", in the neutral tone, with no identity and no "Checked".
  const checked = !!meta?.checkedAt;
  let status = 'not-connected';

  if (set) {
    status = problem ? 'attention' : (!checked ? 'saved' : (expiring ? 'expiring' : 'connected'));
  }
  const ends = meta?.expiresAt ? `${ days <= 0 ? 'Expired' : 'Expires' } ${ connectionDate(meta.expiresAt, now) }` : '';
  const statusText = {
    // The VPN is checked by connecting it, so a profile that is not connected says that.
    connected: 'Connected', saved: id === 'vpn' ? 'Saved, not connected' : 'Saved, not checked yet', expiring: ends, attention: 'Needs attention', 'not-connected': id === 'agent' ? 'Not signed in' : 'Not connected',
  }[status];
  const tone = {
    connected: 'done', saved: 'secondary', expiring: 'attention', attention: 'attention', 'not-connected': 'secondary',
  }[status];
  const line = [];

  if (status !== 'not-connected') {
    if (status === 'attention') {
      line.push(problem);
    }
    if (meta?.identity && checked) {
      line.push(meta.identity);
    }
    // Said once: beside the name when it is near.
    if (ends && status !== 'expiring') {
      line.push(ends);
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
    face = { id: 'connect', label: id === 'agent' ? 'Sign in' : 'Connect' };
    caret = [];
  } else {
    face = { id: 'edit', label: 'Edit' };
    caret = [{ id: 'check', label: 'Check now' }, { id: 'remove', label: 'Remove' }, ...revoke];
    // An account its provider does not let in: seeing what it says there comes before editing a token that is good.
    if (problem === connectionForbiddenText(id) && def.base) {
      caret = [caret[0], face, ...caret.slice(1)];
      face = { id: 'open-provider', label: `Open ${ def.provider }` };
    }
  }
  if (extras.length && status !== 'not-connected') {
    caret = [...caret, { id: 'divider-extras', divider: true }, ...extras];
  }

  return {
    id, name: def.name, use: def.why, status, statusText, tone, line, face, caret, sourceUrl: revokeUrl, sourceLabel, canView, fields: connectionInlineFields(id),
  };
}

/** Which of a connection's fields its Settings row edits in place, by key; the fields themselves are the sheet's. */
const CONNECTION_INLINE_KEYS = {
  github:               ['GH_TOKEN'],
  jira:                 ['JIRA_TOKEN'],
  confluence:           ['CONFLUENCE_TOKEN'],
  figma:                ['FIGMA_API_KEY', 'FIGMA_EXPIRES'],
  'rancher-oauth':      ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET'],
  registry:             ['PRIME_REGISTRY_USER', 'PRIME_REGISTRY_PASSWORD'],
  vpn:                  ['VPN_USERNAME', 'VPN_PASSWORD'],
  aws:                  ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
};

/**
 * A connection row's fields in Settings → Connections (`[{ key, label, kind }]`): the sheet's own fields, with the
 * sheet's labels, so Settings and the sheet never name a field two ways.
 */
export function connectionInlineFields(id) {
  const fields = (CONNECTIONS[id]?.steps || []).flatMap((step) => step.fields || []);

  return (CONNECTION_INLINE_KEYS[id] || [])
    .map((key) => fields.find((f) => f.key === key))
    .filter(Boolean)
    .map(({ key, label, kind }) => ({ key, label, kind }));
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
 * The rows that exist only for an agent of one's own (design B3, multi-user P2.13, P4.9): Claude Code (and
 * Antigravity, the same row's Switch agent) and the person's agents' GitHub browser session.
 */
export const CONNECTION_AGENT_ONLY = ['agent', 'browser'];

/**
 * The rows only an administrator has until per-person VPNs (F22.4, design §9.1): the VPN.
 */
export const CONNECTION_ADMIN_ONLY = ['vpn'];

/**
 * Legacy export kept empty in phase 4: browser moved to CONNECTION_AGENT_ONLY and VPN to CONNECTION_ADMIN_ONLY.
 */
export const CONNECTION_ADOPTED_ONLY = [];

/**
 * Settings → Connections' groups, from a `{ <id>: state }` map:
 *   - `yours`, `fold`, `shared` kept for compatibility with existing callers/tests
 *   - `services`: grouped by source/service (`GitHub`, `Coding agent`, `Figma`, `AWS`), with any unconnected personal
 *     connections folded under `Not connected yet (N)`, and `SUSE lab` (CONNECTION_SUSE_LAB, connected or not) last
 *     while `lab` is on; `lab` is that group's rows. The SUSE lab rows are never in `yours` or `fold`.
 *   - `agentOwn`: whether the person has an agent of their own (setup-status.ts); anything but true leaves out
 *     CONNECTION_AGENT_ONLY, null (not known yet) included, so they never flash in and out.
 *   - `adopted`: whether that agent is the adopted one (setup-status.ts); anything but true leaves out
 *     CONNECTION_ADOPTED_ONLY, the same way.
 */
export function connectionGroups(states = {}, {
  admin = false, settings = {}, now = Date.now(), lab = true, agentOwn = true, adopted = true,
} = {}) {
  const absent = [
    ...(agentOwn === true ? [] : CONNECTION_AGENT_ONLY),
    ...(admin === true ? [] : CONNECTION_ADMIN_ONLY),
    ...(adopted === true ? [] : CONNECTION_ADOPTED_ONLY),
  ];
  const all = CONNECTION_ORDER.filter((id) => !absent.includes(id)).map((id) => connectionRow(id, { ...(states[id] || {}), admin, settings, now })).filter(Boolean);
  // The SUSE lab connections are in their own group, connected or not, and nowhere at all while it is off (C7).
  const labRows = lab ? all.filter((r) => CONNECTION_SUSE_LAB.includes(r.id)) : [];
  const rows = all.filter((r) => !CONNECTION_SUSE_LAB.includes(r.id));
  let yours = rows.filter((r) => r.status !== 'not-connected');
  let fold = rows.filter((r) => r.status === 'not-connected');

  if (!yours.length) {
    yours = fold.filter((r) => r.id === 'github');
    fold = fold.filter((r) => r.id !== 'github');
  }
  // Claude Code is never folded away (2026-12-01b, N8): signed out, no agent can start, and its Sign in was the one a
  // person looked for and could not see under "Not connected yet".
  if (fold.some((r) => r.id === 'agent')) {
    yours = rows.filter((r) => yours.includes(r) || r.id === 'agent');
    fold = fold.filter((r) => r.id !== 'agent');
  }
  const shared = ['browser', 'rancher-oauth']
    .filter((id) => !!states[id] && !absent.includes(id))
    .map((id) => connectionSharedRow(id, {
      ...(states[id] || {}), admin, settings, now,
    }))
    .filter(Boolean);

  const byId = Object.fromEntries([...yours, ...shared].map((r) => [r.id, r]));
  const pickRows = (ids) => ids.map((id) => byId[id]).filter(Boolean);
  const services = [
    { id: 'github', label: 'GitHub', rows: pickRows(['github', 'browser', 'rancher-oauth']) },
    { id: 'agent', label: 'Coding agent', rows: pickRows(['agent']) },
    { id: 'figma', label: 'Figma', rows: pickRows(['figma']) },
    { id: 'aws', label: 'AWS', rows: pickRows(['aws']) },
    { id: 'suse-lab', label: 'SUSE lab', rows: labRows },
  ].filter((g) => g.rows.length > 0);

  return {
    yours, fold, shared, services, lab: labRows,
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

/**
 * A row of "Shared on this Rancher": the browser session, or the GitHub OAuth app and certificate email for provisioning.
 * `setup` is the shared browser as setup's own row reads it (install-messages.mjs installBrowserAccount, with no tail):
 * while it is downloading, starting or failed, the session row says that in Tools' words and offers no sign-in, since
 * a username and password typed for a browser that is not there yet can only fail (lap 4's N1).
 */
export function connectionSharedRow(id, {
  set = false, meta = {}, settings = {}, admin = false, setup = null,
} = {}) {
  const def = CONNECTIONS[id];

  if (!def) {
    return null;
  }
  const use = connectionOf(id, { settings })?.why || def.why;

  if (id === 'browser' && setup?.state) {
    const failing = setup.state !== 'coming';

    return {
      id,
      name:        def.name,
      status:      setup.state,
      statusText:  setup.words,
      tone:        failing ? 'attention' : 'secondary',
      line:        [],
      note:        [setup.sentence, failing ? setup.message?.fix : '', 'Sign in to github.com once it is up.'].filter(Boolean).join(' '),
      face:        failing ? { id: 'retry-browser', label: 'Retry your agents\' browser' } : null,
      caret:       [],
      use,
      sourceUrl:   def.revoke?.url || '',
      sourceLabel: 'github.com',
      canView:     false,
      fields:      [],
    };
  }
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
      use,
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
        : [],
      face:    set ? { id: 'edit', label: 'Edit' } : { id: 'connect', label: 'Set up' },
      caret:   set
        ? [{ id: 'check', label: 'Check now' }, ...(meta?.fromRancher ? [] : [{ id: 'remove', label: 'Remove' }]), { id: 'revoke-page', label: def.revoke.page }]
        : [{ id: 'revoke-page', label: def.revoke.page }],
      use,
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
        : [],
      face:    set ? { id: 'edit', label: 'Edit' } : { id: 'connect', label: 'Set email' },
      caret:   set ? [{ id: 'remove', label: 'Remove' }] : [],
      use,
      fields:  [],
    };
  }
  return null;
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
      title: 'Sign out of github.com in your agents\' browser?', stops: def.stops, revoke: def.revoke, face: 'Sign out', done: 'Signed out. Close its session at GitHub to finish.',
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
    ...(entry.problem && entry.problemAt ? { problemAt: String(entry.problemAt) } : {}),
  };

  return JSON.stringify(all);
}

/**
 * The commit author, from the token's GitHub account: the profile name, else the login; the primary verified email
 * from `GET /user/emails` (`emails`), unless the person keeps it private, else the public profile email, else GitHub's
 * noreply address. A private primary gives the noreply address, so a push is never refused with GH007.
 *
 * @param {{ login?: string, name?: string, email?: string, id?: number }} [profile]
 * @param {Array<{ email?: string, primary?: boolean, verified?: boolean, visibility?: string | null }> | null} [emails]
 */
export function connectionAuthorFrom(profile = {}, emails = null) {
  const login = String(profile.login || '');
  const id = Number(profile.id) || 0;
  const name = String(profile.name || '').trim() || login;
  const noreply = login ? `${ id ? `${ id }+` : '' }${ login }@users.noreply.github.com` : '';
  let email = '';

  if (Array.isArray(emails)) {
    const primary = emails.find((e) => e?.primary && e?.verified && String(e.email || '').includes('@'));

    email = primary && primary.visibility !== 'private' ? String(primary.email).trim() : noreply;
  } else {
    email = String(profile.email || '').trim() || noreply;
  }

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

/** The author sheet's first line, what it asks for: a branch of the repository itself, or a fork (R19). */
export function connectionAuthorWhy(own) {
  return own ? 'The name and email on your commits, and the branch your fix is pushed to.' : CONNECTIONS.author.what;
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
    noFork: `You do not have a fork of ${ repo } yet. Workbench will create ${ login }/${ repoName } on GitHub.`,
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
 * one per credential, `connection-<id>`, with one action that opens the ask. Null when there is nothing to say. `last` is
 * the last day of one that stops the agents, which is said again to somebody who dismissed the week's warning.
 * A network failure is not an expiry and makes no item. `open` is for an account its provider does not let in: the action
 * opens the provider, since replacing the credential would not help.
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
      return { id: `connection-${ id }`, group: 'needs', title: 'Your agents\' github.com session ended.', action: 'Sign in' };
    }
    if (id === 'vpn') {
      return { id: `connection-${ id }`, group: 'needs', title: 'Your VPN session ended.', action: 'Enter a new code' };
    }
    if (problem === connectionForbiddenText(id)) {
      return {
        id: `connection-${ id }`, group: 'needs', title: problem, action: `Open ${ def.provider }`, open: true,
      };
    }

    return {
      id: `connection-${ id }`, group: 'needs', title: `Your ${ noun } stopped working${ reason ? ` (${ reason })` : '' }.`, action: 'Replace it',
    };
  }
  const days = connectionDaysLeft(expiresAt, now);

  if (days !== null && days <= CONNECTION_WARN_DAYS) {
    const last = days <= 1 && CONNECTION_STOPS_AGENTS.includes(id);

    return {
      id: `connection-${ id }`, group: last ? 'needs' : 'fyi', title: `Your ${ noun } ${ days <= 0 ? 'expired' : 'expires' } on ${ connectionDate(expiresAt, now) }.`, action: id === 'agent' ? 'Sign in' : 'Replace it', last,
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
export const CONNECTION_CHAT_WARNING = 'That looks like a token. Enter it where Workbench asks for it, not in chat.';
