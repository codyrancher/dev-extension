// On-demand credential prompt bus: any page or tool that discovers a missing secret asks
// DevShell's SecretPromptModal for just those keys instead of sending the user away to Settings.
import { reactive } from 'vue';
import { openSetupPrompt } from './setup-prompt';

/**
 * Who can read what these prompts save, said the same way everywhere: a Secret in dev-system is readable by
 * anybody with administrator rights on this cluster, and by Dev's agent pod, whose conversations run as
 * cluster-admin. Nothing narrower is true yet.
 */
export const STORED_WHERE = 'Stored in your own Secret in dev-system on this cluster. Anyone with administrator rights on this cluster can read it, and so can the conversations in Dev\'s agent pod, which run as cluster-admin.';

export interface SecretServiceSpec {
  id: string;
  title: string;
  description: string;
  keys: string[];
  tokenUrl?: string;
  tokenLinkLabel?: string;
  placeholders?: Record<string, string>;
}

export const SECRET_SERVICES: Record<string, SecretServiceSpec> = {
  /*
   * GitHub, so "Connect GitHub" and "Replace token" work in place (F47). Prefer the setup prompt
   * (setup-status.ts, requireSetup(['github'])), which checks the token with GitHub before saving it
   * and handles the shared queue; this plain form is for a caller that only has promptForSecret.
   */
  github: {
    id:             'github',
    title:          'Connect GitHub',
    description:    `Lists the pull requests and issues waiting on you in My Work, and lets your agents clone and push. ${ STORED_WHERE }`,
    keys:           ['GH_TOKEN'],
    tokenUrl:       'https://github.com/settings/tokens/new?description=Rancher+Dev&scopes=repo,read:user,project',
    tokenLinkLabel: 'Create a token with repo, read:user and project',
    placeholders:   { GH_TOKEN: 'Paste your ghp_… token' },
  },
  jira: {
    id:             'jira',
    title:          'Connect SUSE Jira',
    description:    `Connects to jira.suse.com so you can view, triage, and track SURE bugs in My Work. ${ STORED_WHERE }`,
    keys:           ['JIRA_TOKEN'],
    tokenUrl:       'https://jira.suse.com/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens',
    tokenLinkLabel: 'Create token in SUSE Jira',
    placeholders:   { JIRA_TOKEN: 'Paste your Jira personal access token' },
  },
  figma: {
    id:             'figma',
    title:          'Connect Figma',
    description:    `Lets design-fidelity reviews read Figma frames linked in issues and pull requests. Grant "File content: Read-only" when creating the token. ${ STORED_WHERE }`,
    keys:           ['FIGMA_API_KEY'],
    tokenUrl:       'https://www.figma.com/developers/api#access-tokens',
    tokenLinkLabel: 'Create token in Figma',
    placeholders:   { FIGMA_API_KEY: 'Paste your Figma personal access token (figd_…)' },
  },
  confluence: {
    id:             'confluence',
    title:          'Connect SUSE Confluence',
    description:    `Lets conversations search and read docs on confluence.suse.com. ${ STORED_WHERE }`,
    keys:           ['CONFLUENCE_TOKEN'],
    tokenUrl:       'https://confluence.suse.com/plugins/personalaccesstokens/usertokens.action',
    tokenLinkLabel: 'Create token in SUSE Confluence',
    placeholders:   { CONFLUENCE_TOKEN: 'Paste your Confluence personal access token' },
  },
  vpn: {
    id:           'vpn',
    title:        'Configure SUSE InfraVPN',
    description:  `Required to reach internal SUSE networks from workspaces. ${ STORED_WHERE }`,
    keys:         ['VPN_USERNAME', 'VPN_PASSWORD', 'VPN_CA', 'VPN_TLS_AUTH'],
    placeholders: {
      VPN_USERNAME: 'Your SUSE username',
      VPN_PASSWORD: 'Your VPN password',
      VPN_CA:       'Paste /etc/openvpn/SUSE_Trust_Root.crt',
      VPN_TLS_AUTH: 'Paste /etc/openvpn/ta.key',
    },
  },
  rancher: {
    id:           'rancher',
    title:        'Rancher instance credentials',
    description:  `Sets the login password or SUSE Prime registry credentials for Rancher instances you provision. ${ STORED_WHERE }`,
    keys:         ['RANCHER_PASSWORD', 'PRIME_REGISTRY_USER', 'PRIME_REGISTRY_PASSWORD'],
    placeholders: {
      RANCHER_PASSWORD:        'Password for provisioned Rancher instances',
      PRIME_REGISTRY_USER:     'SUSE registry username',
      PRIME_REGISTRY_PASSWORD: 'SUSE registry password',
    },
  },
  letsencrypt: {
    id:           'letsencrypt',
    title:        "Configure Let's Encrypt",
    description:  `Email address used to issue TLS certificates for shared preview links. ${ STORED_WHERE }`,
    keys:         ['LETSENCRYPT_EMAIL'],
    placeholders: { LETSENCRYPT_EMAIL: 'you@example.com' },
  },
};

export const secretPromptState = reactive<{
  open: boolean;
  seq: number;
  serviceId: string;
  reason: string;
  resolve: ((saved: boolean) => void) | null;
}>({
  open:      false,
  seq:       0,
  serviceId: '',
  reason:    '',
  resolve:   null,
});

/**
 * Open the on-demand credential modal for `serviceId` and resolve true if saved, false if dismissed. GitHub
 * goes to the setup prompt instead, which checks a token with GitHub before it is saved and handles the
 * shared queue (?prompt-secret=github included).
 */
export function promptForSecret(serviceId: string, reason = ''): Promise<boolean> {
  if (serviceId === 'github') {
    return openSetupPrompt('github', reason);
  }
  if (secretPromptState.resolve) {
    secretPromptState.resolve(false);
  }

  return new Promise((resolve) => {
    secretPromptState.serviceId = serviceId;
    secretPromptState.reason = reason;
    secretPromptState.seq++;
    secretPromptState.resolve = resolve;
    secretPromptState.open = true;
  });
}

export function closeSecretPrompt(saved = false) {
  const fn = secretPromptState.resolve;

  secretPromptState.open = false;
  secretPromptState.resolve = null;
  fn?.(saved);
}
