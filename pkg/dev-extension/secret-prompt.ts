// On-demand credential prompt bus: any page or tool that discovers a missing secret asks
// DevShell's SecretPromptModal for just those keys instead of sending the user away to Settings.
import { reactive } from 'vue';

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
  jira: {
    id:             'jira',
    title:          'Connect SUSE Jira',
    description:    'Connects to jira.suse.com so you can view, triage, and track SURE bugs in My Work. Stored privately in your own Kubernetes Secret on this cluster.',
    keys:           ['JIRA_TOKEN'],
    tokenUrl:       'https://jira.suse.com/secure/ViewProfile.jspa?selectedTab=com.atlassian.pats.pats-plugin:jira-user-personal-access-tokens',
    tokenLinkLabel: 'Create token in SUSE Jira',
    placeholders:   { JIRA_TOKEN: 'Paste your Jira personal access token' },
  },
  figma: {
    id:             'figma',
    title:          'Connect Figma',
    description:    'Lets design-fidelity reviews read Figma frames linked in issues and pull requests. Grant "File content: Read-only" when creating the token (stored privately in your own Kubernetes Secret on this cluster).',
    keys:           ['FIGMA_API_KEY'],
    tokenUrl:       'https://www.figma.com/developers/api#access-tokens',
    tokenLinkLabel: 'Create token in Figma',
    placeholders:   { FIGMA_API_KEY: 'Paste your Figma personal access token (figd_…)' },
  },
  confluence: {
    id:             'confluence',
    title:          'Connect SUSE Confluence',
    description:    'Lets conversations search and read docs on confluence.suse.com. Stored privately in your own Kubernetes Secret on this cluster.',
    keys:           ['CONFLUENCE_TOKEN'],
    tokenUrl:       'https://confluence.suse.com/plugins/personalaccesstokens/usertokens.action',
    tokenLinkLabel: 'Create token in SUSE Confluence',
    placeholders:   { CONFLUENCE_TOKEN: 'Paste your Confluence personal access token' },
  },
  vpn: {
    id:           'vpn',
    title:        'Configure SUSE InfraVPN',
    description:  'Required to reach internal SUSE networks from workspaces. Stored privately in your own Kubernetes Secret on this cluster.',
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
    description:  'Sets the login password or SUSE Prime registry credentials for Rancher instances you provision. Stored privately in your own cluster Secret.',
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
    description:  'Email address used to issue TLS certificates for shared preview links. Stored privately in your own cluster Secret.',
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

/** Open the on-demand credential modal for `serviceId` and resolve true if saved, false if dismissed. */
export function promptForSecret(serviceId: string, reason = ''): Promise<boolean> {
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
