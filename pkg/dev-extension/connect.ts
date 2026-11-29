// The one way Dev asks for a credential (onboarding P3): `ask(id)` opens the connect sheet for that one
// connection over the page the person is on, and answers true once it is saved (the action that asked then
// carries on by itself) or false for Not now (it stops quietly, and nothing is remembered about the refusal).
// DevShell draws the sheet (components/connect/ConnectSheet.vue); the words are connections.mjs's.
//
// Also here: the checks a sheet runs before anything is saved, the save and the remove, and what Settings →
// Connections draws, which is read from the metadata kept beside each value and never from a value.
import { reactive } from 'vue';
import {
  CONNECTIONS, CONNECTION_ORDER, CONNECTION_META_KEY, connectionGithubOutcome, connectionCheckOutcome, connectionMetaRead,
  connectionMetaWrite, connectionHint, connectionHostOf, connectionMadeTokens, connectionAuthorFrom, connectionOwnRepo, connectionAwsVpcs,
  connectionAwsRefusal, connectionSuccess, CONNECTION_AWS_REGION, connectionDailyDue, connectionAwsRegionGuess, connectionAccountShown,
} from './connections.mjs';
import {
  saveSecrets, readSecretStore, forgetSecretStore, devFetch, DEV_API, clusterBase, DEV_SYSTEM_NAMESPACE, listCloudCredentials,
} from './api';
import { devSettings, DEV_SETTINGS_MAP } from './dev-settings.mjs';
import { readDevSettings } from './settings-source';
import { githubTokenRead } from './github-token-check';
import { readKept, writeKept } from './page-memory.mjs';
import { installState } from './install-state';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** The connections and the cluster's settings, read by key: connections.mjs and dev-settings.mjs are untyped JavaScript. */
const DEFS = CONNECTIONS as Record<string, Json>;
const settingsNow = (): Record<string, Json> => devSettings() as Record<string, Json>;

export type ConnectId = 'github' | 'agent' | 'jira' | 'confluence' | 'figma' | 'vpn' | 'aws' | 'registry' | 'browser' | 'jira-address' | 'confluence-address' | 'author' | 'made-token';

export interface AskOptions {
  /** `replace` keeps the current credential in use until the new one passes, and says so. */
  mode?: 'connect' | 'replace' | 'remove' | 'note';
  /** A result line the sheet opens with: the expired sentence when the inbox's Replace it opened it. */
  reason?: string;
  /** The author sheet: the repository the fix is in, whose fork is checked. */
  repo?: string;
  /** The agent sheet: the sign-in page the waiting CLI gave. */
  url?: string;
  /** The agent sheet: hands the code to the waiting CLI and says whether it took it. */
  submit?: (code: string) => Promise<{ state: string; identity?: string }>;
  /** Replace: the login the current GitHub token is for, so a token for somebody else is said before it is saved. */
  current?: string;
  /** Revoke: the Rancher token Dev made, `{ id, name }`. */
  token?: { id: string; name: string };
}

export interface Outcome {
  state: string;
  tone: 'secondary' | 'done' | 'attention' | 'error';
  sentence: string;
  link: { label: string; href: string } | null;
  canSave: boolean;
  saveAnyway: boolean;
  clearField: boolean;
  identity: string;
  scopes: string[];
  expiresAt: string;
  differentLogin: string;
  /** What a multi-step ask carries to its next step (the sign-in's id, the profile, the AWS account). */
  carry?: Json;
}

/** The one sheet a page can have open. */
export const askState = reactive<{
  open: boolean;
  seq: number;
  id: ConnectId | '';
  opts: AskOptions;
  resolve: ((saved: boolean) => void) | null;
}>({
  open: false, seq: 0, id: '', opts: {}, resolve: null,
});

/** Pages that draw the sheet: with none mounted there is nobody to ask (setup-prompt.ts's rule, kept). */
let hosts = 0;

export function registerAskHost(): () => void {
  hosts++;

  return () => {
    hosts = Math.max(0, hosts - 1);
  };
}

export function askHosted(): boolean {
  return hosts > 0;
}

/**
 * Open the sheet for one connection; true once it is saved, false for Not now. A second ask while one is open
 * answers the first false: an action awaits at most one ask (section 1.6).
 */
export function ask(id: ConnectId, opts: AskOptions = {}): Promise<boolean> {
  if (askState.resolve) {
    askState.resolve(false);
  }

  return new Promise((resolve) => {
    askState.id = id;
    askState.opts = opts;
    askState.seq++;
    askState.resolve = resolve;
    askState.open = true;
  });
}

/*
 * A tab marked as automation (visit-gate.mjs: `__devAutomation`) can open an ask directly, for captures and the e2e
 * runner, which have no row to press for one that only a later screen would open. An unmarked tab gets nothing.
 */
if (typeof window !== 'undefined' && (window as Json).__devAutomation) {
  (window as Json).__devConnect = { ask: (id: ConnectId, opts: AskOptions = {}) => ask(id, opts) };
}

/**
 * The sign-in prompts the agent's own sign-in sheet has opened by itself, by the prompt's address, so it opens once
 * at an agent's first start and not again on every view of the same conversation (Not now is not asked again).
 */
export const askedByItself = new Set<string>();

export function closeAsk(saved = false): void {
  const fn = askState.resolve;

  askState.open = false;
  askState.resolve = null;
  askState.opts = {};
  fn?.(saved);
}

// ── Saved-state listeners: a widget showing "disconnected" clears in the same render a replacement passes ──

const savedListeners = new Set<(id: string) => void>();

export function onConnectionSaved(cb: (id: string) => void): () => void {
  savedListeners.add(cb);

  return () => savedListeners.delete(cb);
}

function announceSaved(id: string): void {
  // What the page draws from the setup status (the card, the widgets' lines, the inbox's item) is read again at once,
  // so a replacement clears them without a reload.
  import('./setup-status').then((m) => m.refreshSetupStatus(true)).catch(() => undefined);
  for (const cb of [...savedListeners]) {
    try {
      cb(id);
    } catch {
      // A listener's failure is its own.
    }
  }
}

// ── The context every ask reads ──

/** This Rancher's host, for GitHub's token description and the administrator's note. */
export function rancherHost(): string {
  return typeof window === 'undefined' ? '' : window.location.host;
}

export function connectContext(): { settings: Json; rancherHost: string; admin: boolean } {
  return { settings: settingsNow(), rancherHost: rancherHost(), admin: installState.admin === true };
}

// ── GitHub, asked from the browser ──

/** What GitHub says about a token: `GET /user` for who and which scopes, `GET /user/orgs` for SSO. Never throws. */
export async function checkGithub(token: string, current = ''): Promise<Outcome> {
  const user = await githubTokenRead(token, '/user');
  const orgs = user.status === 200 ? await githubTokenRead(token, '/user/orgs?per_page=1') : null;
  let outcome = connectionGithubOutcome({
    status: user.status, scopes: user.scopes, login: user.body?.login, expires: user.expires,
  }, orgs?.sso || '', token, current) as Outcome;

  // GitHub does not let a browser read a token's expiry; the cluster can (external-services-api, version 6).
  if (outcome.state === 'ok' && !outcome.expiresAt) {
    const cluster = await checkFromCluster('github', { value: token }).catch(() => null);

    if (cluster?.state === 'ok' && cluster.expiresAt) {
      outcome = connectionGithubOutcome({
        status: 200, scopes: user.scopes, login: user.body?.login, expires: cluster.expiresAt,
      }, orgs?.sso || '', token, current) as Outcome;
    }
  }

  return outcome;
}

// ── Everything else, asked from the cluster ──

/**
 * dev-api's `POST /connections/check`, which external-services-api answers from the cluster (Jira,
 * Confluence, Figma, the registry, and the two addresses): `{ state, identity, version, host, expiresAt }`,
 * never the value back. A release without the route answers 404: said as such, nothing saved.
 */
export async function checkFromCluster(id: ConnectId, body: Json): Promise<Outcome> {
  try {
    const answer = await devFetch(`${ DEV_API }/connections/check`, {
      method: 'POST', body: JSON.stringify({ id, ...body }), timeoutMs: 20_000,
    });

    return connectionCheckOutcome(id, answer) as Outcome;
  } catch (e) {
    const status = Number((e as { status?: number })?.status) || 0;

    if (status === 404 || status === 405) {
      return {
        state: 'unsupported', tone: 'attention', sentence: 'Dev\'s services on this Rancher cannot check this yet. Nothing was saved.', link: null, canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [], expiresAt: '', differentLogin: '',
      };
    }

    return connectionCheckOutcome(id, { state: 'unreachable', host: body?.base ? connectionHostOf(body.base) : '' }) as Outcome;
  }
}

// ── AWS, checked through Rancher ──

/** EC2's networks in `region`, asked through Rancher's meta proxy signed with the cloud credential `credential`. */
async function awsNetworks(credential: string, region: string): Promise<{ status: number; xml: string }> {
  try {
    const answer = await fetch(`/meta/proxy/ec2.${ region }.amazonaws.com/?Action=DescribeVpcs&Version=2016-11-15`, {
      headers: { 'X-Api-CattleAuth-Header': `awsv4 credID=${ credential }`, Accept: 'application/xml' },
    });

    return { status: answer.status, xml: await answer.text().catch(() => '') };
  } catch {
    return { status: 0, xml: '' };
  }
}

/** The person's Amazon cloud credentials as Rancher lists them: its id, name and default region; no key is read. */
async function awsCredentials(): Promise<{ id: string; name: string; region: string }[]> {
  const list = await devFetch('/v3/cloudcredentials').catch(() => null);

  return (list?.data || [])
    .filter((c: Json) => c?.amazonec2credentialConfig)
    .map((c: Json) => ({ id: String(c.id || ''), name: String(c.name || c.id || ''), region: String(c.amazonec2credentialConfig?.defaultRegion || '') }))
    .filter((c: { id: string }) => c.id);
}

/**
 * What the AWS ask starts from (onboarding P3, 3.10): the region this Rancher's AWS already uses most (its Amazon
 * credentials' and EC2 machine pools' regions), else the region of the cluster Dev runs on, else AWS's default; and
 * the person's Amazon credentials Rancher already holds, offered by name to use again. Reads only.
 */
export async function awsAskStart(): Promise<{ region: string; credentials: { id: string; name: string }[] }> {
  const [credentials, pools, nodes] = await Promise.all([
    awsCredentials().catch(() => []),
    devFetch('/v1/rke-machine-config.cattle.io.amazonec2config').catch(() => null),
    devFetch('/v1/nodes?limit=1').catch(() => null),
  ]);
  const used = [...credentials.map((c) => c.region), ...(pools?.data || []).map((p: Json) => String(p?.region || ''))];
  const cluster = String(nodes?.data?.[0]?.metadata?.labels?.['topology.kubernetes.io/region'] || '');

  return { region: connectionAwsRegionGuess(used, cluster), credentials: credentials.map(({ id, name }) => ({ id, name })) };
}

/**
 * A credential Rancher already holds, checked the way a new key is: EC2's answer in `region`, through Rancher,
 * signed with it. Read only: nothing is made, changed or deleted, so a refusal leaves the credential as it was.
 * `carry` is the network step's, with `made: false` so nothing later deletes a credential this ask did not make.
 */
export async function checkAwsReuse(credential: string, region: string): Promise<Outcome> {
  const base = {
    link: null, canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [] as string[], expiresAt: '', differentLogin: '',
  };
  const { status, xml } = await awsNetworks(credential, region);
  const found = status === 200 ? connectionAwsVpcs(xml) : null;

  if (found?.account) {
    return {
      ...base,
      state:    'ok',
      tone:     'done',
      canSave:  true,
      identity: `Account ••••${ found.account.slice(-4) }`,
      sentence: connectionSuccess('aws', { account: found.account, region }),
      carry:    {
        credential, region, vpcs: found.vpcs, made: false,
      },
    };
  }
  if (!status) {
    return {
      ...base, state: 'unreachable', tone: 'attention', sentence: 'Could not reach AWS from this Rancher. Try again.',
    };
  }

  return { ...base, state: 'refused', tone: 'error', sentence: connectionAwsRefusal(status, xml).sentence };
}

/**
 * Check now on the AWS row: the credential and region the person saved, else their first Amazon credential in the
 * region Dev would start on, checked read only (checkAwsReuse).
 */
async function checkAwsSaved(kept: string): Promise<Outcome | null> {
  let network: Json = {};

  try {
    network = JSON.parse(kept || '{}') || {};
  } catch {}
  const start = await awsAskStart();
  const credential = String(network.credential || start.credentials[0]?.id || '');

  if (!credential) {
    return null;
  }

  return checkAwsReuse(credential, String(network.region || start.region));
}

/**
 * An AWS key, checked before anything of it is kept (onboarding P3, 3.10): Rancher makes the cloud credential, and
 * asks EC2 through its own meta proxy, signing with that credential, for the region's networks. The answer names the
 * account (shown as its last four) and the networks (offered by name). A key AWS refuses, or that could not be asked,
 * has its credential deleted again, so nothing unchecked is stored. `carry` is `{ credential, region, vpcs }`.
 */
export async function checkAws(accessKey: string, secretKey: string, region = CONNECTION_AWS_REGION): Promise<Outcome> {
  const base = {
    link: null, canSave: false, saveAnyway: false, clearField: false, identity: '', scopes: [] as string[], expiresAt: '', differentLogin: '',
  };
  let credential = '';

  try {
    const made = await devFetch('/v3/cloudcredentials', {
      method: 'POST',
      body:   JSON.stringify({
        type: 'cloudCredential', name: `dev-aws-${ Date.now().toString(36) }`, amazonec2credentialConfig: { accessKey, secretKey, defaultRegion: region },
      }),
    });

    credential = String(made?.id || '');
  } catch {
    return {
      ...base, state: 'unreachable', tone: 'attention', sentence: 'Could not reach AWS from this Rancher. Nothing was saved. Try again.',
    };
  }
  const forget = () => devFetch(`/v3/cloudcredentials/${ encodeURIComponent(credential) }`, { method: 'DELETE' }).catch(() => undefined);
  const { status, xml } = await awsNetworks(credential, region);
  const found = status === 200 ? connectionAwsVpcs(xml) : null;

  if (!found || !found.account) {
    await forget();
    if (!status) {
      return {
        ...base, state: 'unreachable', tone: 'attention', sentence: 'Could not reach AWS from this Rancher. Nothing was saved. Try again.',
      };
    }
    const refusal = connectionAwsRefusal(status, xml);

    return { ...base, state: refusal.state, tone: 'error', sentence: refusal.sentence };
  }

  return {
    ...base,
    state:    'ok',
    tone:     'done',
    canSave:  true,
    identity: `••••${ found.account.slice(-4) }`,
    sentence: connectionSuccess('aws', { account: found.account, region }),
    carry:    {
      credential, region, vpcs: found.vpcs, made: true,
    },
  };
}

/** A checked AWS key that was not kept after all (Not now on the network step): its credential goes. */
export async function forgetAwsCredential(credential: string): Promise<void> {
  if (credential) {
    await devFetch(`/v3/cloudcredentials/${ encodeURIComponent(credential) }`, { method: 'DELETE' }).catch(() => undefined);
  }
}

// ── Save, remove, and what was saved ──

/** The whole store, briefly, for what the page draws; values stay in here and never leave this module. */
async function storeNow(): Promise<Record<string, string>> {
  return readSecretStore().catch(() => ({}));
}

/**
 * Save a connection's values with its metadata beside them, in one write to the person's own store. Only after
 * the provider accepted it (the sheet calls this from an accepted check, or from Save anyway), so a credential
 * that failed its check is never stored.
 */
export async function saveConnection(id: ConnectId, values: Record<string, string>, outcome: Partial<Outcome>, hintFrom = ''): Promise<void> {
  const def = DEFS[id];
  const store = await storeNow();
  const meta = connectionMetaWrite(store[CONNECTION_META_KEY], id, {
    identity:  outcome.identity || '',
    hint:      connectionHint(def?.hint, hintFrom),
    scopes:    outcome.scopes || [],
    checkedAt: new Date().toISOString(),
    expiresAt: outcome.expiresAt || '',
  });

  await saveSecrets({ ...values, [CONNECTION_META_KEY]: meta });
  forgetSecretStore();
  announceSaved(id);
}

/** Write the metadata alone, after a Check now (the value is untouched). */
export async function noteChecked(id: ConnectId, outcome: Partial<Outcome> & { problem?: string }, passed = true): Promise<void> {
  const store = await storeNow();
  const was = connectionMetaRead(store[CONNECTION_META_KEY])[id] || {};

  await saveSecrets({
    [CONNECTION_META_KEY]: connectionMetaWrite(store[CONNECTION_META_KEY], id, passed ? {
      ...was, identity: outcome.identity || was.identity, scopes: outcome.scopes?.length ? outcome.scopes : was.scopes, checkedAt: new Date().toISOString(), expiresAt: outcome.expiresAt || was.expiresAt, problem: '',
    } : { ...was, problem: outcome.problem || 'It was refused.' }),
  });
}

/**
 * Check now (a row's face): the saved credential checked again with its provider, and the time noted beside
 * it when it passed. The value is read here and goes nowhere but to the provider.
 */
export async function checkSaved(id: ConnectId): Promise<Outcome | null> {
  const store = await storeNow();
  const settings = settingsNow();
  let outcome: Outcome | null = null;

  if (id === 'github' && store.GH_TOKEN) {
    outcome = await checkGithub(store.GH_TOKEN);
  } else if ((id === 'jira' || id === 'confluence' || id === 'figma') && store[DEFS[id].keys[0]]) {
    outcome = await checkFromCluster(id, { value: store[DEFS[id].keys[0]], base: settings[DEFS[id].setting] || '' });
  } else if (id === 'registry' && store.PRIME_REGISTRY_PASSWORD) {
    outcome = await checkFromCluster(id, { value: store.PRIME_REGISTRY_PASSWORD, username: store.PRIME_REGISTRY_USER || '' });
  } else if ((id === 'jira-address' || id === 'confluence-address') && settings[DEFS[id].setting]) {
    outcome = await checkFromCluster(id, { base: settings[DEFS[id].setting] });
  } else if (id === 'aws') {
    outcome = await checkAwsSaved(store.AWS_NETWORK || '');
  }
  if (outcome && ['ok', 'missing-wanted', 'sso'].includes(outcome.state) && !id.endsWith('-address')) {
    await noteChecked(id, outcome).catch(() => {});
  } else if (outcome && ['refused', 'expired', 'missing-required'].includes(outcome.state) && !id.endsWith('-address')) {
    // A refusal is kept beside it, so its row and the inbox's one item say so until a check passes; a network
    // failure is not a refusal and keeps nothing.
    await noteChecked(id, { ...outcome, problem: `${ DEFS[id]?.provider || 'It' } did not accept this ${ DEFS[id]?.noun || 'token' }.` }, false).catch(() => {});
  }

  return outcome;
}

/** When the daily check last ran in this browser, for this person. */
const DAILY_KEY = 'connections-daily-check';

/**
 * The daily check (section 7): once a day, on a person's visit (never on an automated load), each saved credential
 * that was not checked today is checked with its provider, its time or its refusal kept beside it. What stopped
 * working becomes its one inbox item; a network failure changes nothing.
 */
export async function dailyCheck(now = Date.now()): Promise<string[]> {
  const last = Number(readKept(DAILY_KEY) || 0);
  const { meta, set } = await readConnectionMeta();
  const due = connectionDailyDue(meta, set, last, now);

  if (!due.length) {
    return [];
  }
  writeKept(DAILY_KEY, String(now));
  for (const id of due) {
    await checkSaved(id as ConnectId).catch(() => null);
  }
  announceSaved('daily');

  return due;
}

/** Remove a connection: its keys and its metadata, from the person's own store. Revoking is the provider's. */
export async function removeConnection(id: ConnectId): Promise<void> {
  const def = DEFS[id];
  const store = await storeNow();
  const changes: Record<string, string> = {};

  for (const key of def?.keys || []) {
    if (store[key]) {
      changes[key] = '';
    }
  }
  if (store[CONNECTION_META_KEY]) {
    changes[CONNECTION_META_KEY] = connectionMetaWrite(store[CONNECTION_META_KEY], id, null);
  }
  await saveSecrets(changes);
  forgetSecretStore();
  announceSaved(id);
}

/**
 * Sign the shared browser out of github.com, for everyone on this Rancher (decision D5): dev-api clears the
 * session's cookies in the shared browser's profile. A release without the route answers 404, thrown.
 */
export async function signOutBrowser(): Promise<void> {
  await devFetch(`${ DEV_API }/github/signin/signout`, { method: 'POST', body: '{}' });
  announceSaved('browser');
}

/** An administrator sets one of the cluster's addresses (`jiraBase`, `confluenceBase`) in dev-system/dev-settings. */
export async function saveClusterSetting(key: 'jiraBase' | 'confluenceBase' | 'skillsRepo', value: string): Promise<void> {
  const base = `${ clusterBase('local') }/api/v1/namespaces/${ DEV_SYSTEM_NAMESPACE }/configmaps`;
  const data = { [key]: value.replace(/\/+$/, '') };

  await devFetch(`${ base }/${ DEV_SETTINGS_MAP }`, {
    method:  'PATCH',
    headers: { 'Content-Type': 'application/merge-patch+json' },
    body:    JSON.stringify({ data }),
  }).catch((e: Json) => {
    // A Rancher with no settings yet (a new installation that never needed one): this key makes it.
    if (Number(e?.status) !== 404) {
      throw e;
    }

    return devFetch(base, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: DEV_SETTINGS_MAP, namespace: DEV_SYSTEM_NAMESPACE }, data }),
    });
  });
  await readDevSettings();
}

/** Whether a connection's keys are all in the store (the agent and the browser are asked elsewhere). */
function keysSet(id: string, store: Record<string, string>): boolean {
  const need: Record<string, string[]> = {
    github: ['GH_TOKEN'], jira: ['JIRA_TOKEN'], confluence: ['CONFLUENCE_TOKEN'], figma: ['FIGMA_API_KEY'], vpn: ['VPN_USERNAME', 'VPN_PASSWORD'], registry: ['PRIME_REGISTRY_USER', 'PRIME_REGISTRY_PASSWORD'],
  };

  return (need[id] || []).length > 0 && need[id].every((k) => !!store[k]);
}

export interface ConnectionState {
  set: boolean;
  meta: Json;
  problem: string;
  extra: string[];
}

/**
 * What Settings → Connections draws, per connection, from the store's key names, the metadata and the live
 * facts the page already holds (`facts`: GitHub's verdict and login, the agent's sign-in, the browser's).
 * The one value read here is a token's last four characters, for a token saved before its metadata existed.
 */
export async function readConnectionStates(facts: {
  githubLogin?: string; githubFailed?: boolean; githubCheckedAt?: string; agentSignedIn?: boolean; agentCheckedAt?: string;
  /** The account the agent CLI says it is signed in as (dev-api's read of its sign-in), shown masked. */
  agentAccount?: string;
  browserSignedIn?: boolean; browserLogin?: string; vpnConnected?: boolean; vpnCheckedAt?: string;
  /** Checks passed in this visit (Check now), `{ <id>: { identity, checkedAt } }`, over what the store says. */
  passed?: Record<string, { identity?: string; checkedAt: string }>;
} = {}): Promise<Record<string, ConnectionState>> {
  const store = await storeNow();
  const meta = connectionMetaRead(store[CONNECTION_META_KEY]);
  const out: Record<string, ConnectionState> = {};
  const settings = settingsNow();
  const creds = await listCloudCredentials().catch(() => []);
  const aws = creds.filter((c: Json) => /amazon|aws/i.test(String(c.driver || '')));

  for (const id of CONNECTION_ORDER) {
    const def = DEFS[id];
    const kept = { ...(meta[id] || {}) };
    let set = keysSet(id, store);
    const extra: string[] = [];
    let problem = '';

    if (set && !kept.hint && def.keys?.[0]) {
      kept.hint = connectionHint(def.hint, store[def.keys[def.hint === 'last4' ? 0 : def.keys.length - 1]]);
    }
    if (id === 'github') {
      // The page checks the saved token with GitHub each time setup is read: that check is what makes it Connected.
      if (set && facts.githubLogin && !facts.githubFailed) {
        kept.identity = `@${ facts.githubLogin }`;
        kept.checkedAt = facts.githubCheckedAt || new Date().toISOString();
      }
      problem = set && facts.githubFailed ? 'GitHub did not accept this token.' : '';
      if (store.GIT_NAME && store.GIT_EMAIL) {
        extra.push(`Commits as ${ store.GIT_NAME } <${ store.GIT_EMAIL }>`);
      }
    }
    if (id === 'agent') {
      // One sign-in for everyone on this Rancher until per-person sign-in ships (decision D2's fallback, said so).
      set = !!facts.agentSignedIn;
      kept.hint = '';
      // Signed in is what dev-api's read of the CLI's usage found: a check, with its time.
      if (set) {
        kept.checkedAt = facts.agentCheckedAt || new Date().toISOString();
        // Whose account the shared login is, as the CLI recorded it at sign-in, masked (connectionAccountShown).
        kept.identity = connectionAccountShown(facts.agentAccount || '');
      }
      extra.push(DEFS.browser.stored);
    }
    // The VPN is checked by being up: a session the pod holds now.
    if (id === 'vpn' && set && facts.vpnConnected) {
      kept.checkedAt = facts.vpnCheckedAt || new Date().toISOString();
    }
    if ((id === 'jira' || id === 'confluence') && set) {
      const host = connectionHostOf(settings[def.setting]);

      if (host) {
        extra.push(host);
      }
    }
    if (id === 'aws') {
      set = aws.length > 0;
      if (set) {
        extra.push(`${ aws.length } cloud credential${ aws.length === 1 ? '' : 's' }`);
        if (store.LETSENCRYPT_EMAIL) {
          extra.push(`Certificates for ${ store.LETSENCRYPT_EMAIL }`);
        }
      }
    }
    if (kept.problem && !problem) {
      problem = String(kept.problem);
    }
    const now = facts.passed?.[id];

    if (now && set) {
      kept.checkedAt = now.checkedAt;
      kept.identity = now.identity || kept.identity;
    }
    out[id] = {
      set, meta: kept, problem, extra,
    };
  }
  out.browser = {
    set: !!facts.browserSignedIn, meta: { identity: facts.browserLogin ? `@${ facts.browserLogin }` : '', checkedAt: facts.browserSignedIn ? new Date().toISOString() : '' }, problem: '', extra: [],
  };
  for (const id of ['jira-address', 'confluence-address']) {
    out[id] = {
      set: true, meta: facts.passed?.[id] || {}, problem: '', extra: [],
    };
  }

  return out;
}

/** The metadata and which connections are saved, for the inbox's expiry warnings: no value leaves this module. */
export async function readConnectionMeta(): Promise<{ meta: Json; set: string[] }> {
  const store = await storeNow();

  return { meta: connectionMetaRead(store[CONNECTION_META_KEY]), set: CONNECTION_ORDER.filter((id) => keysSet(id, store)) };
}

/** The person's own Rancher tokens Dev minted for them (section 3.15), drawn without their values. */
export async function readMadeTokens(): Promise<Json[]> {
  const [me, listing] = await Promise.all([
    devFetch('/v3/users?me=true').catch(() => null),
    devFetch('/v3/tokens').catch(() => null),
  ]);

  return connectionMadeTokens(listing?.data || [], me?.data?.[0]?.id || '');
}

/** Revoke one of them: the person's own token, deleted in Rancher as them. */
export async function revokeMadeToken(id: string): Promise<void> {
  await devFetch(`/v3/tokens/${ encodeURIComponent(id) }`, { method: 'DELETE' });
}

// ── The first fix: author, fork and agent credit (section 3.3, 3.4) ──

export interface AuthorNeed {
  /** Something must be confirmed before the fix starts. */
  ask: boolean;
  name: string;
  email: string;
  login: string;
  /** Whether the person has a fork of `repo`; null when it could not be read. */
  fork: boolean | null;
  /** The saved attribution choice, '' when none was ever saved. */
  attribution: string;
  /** The author was saved before: only the fork is asked. */
  authorSaved: boolean;
}

/** Repositories whose fork was found this visit: "the fork check runs once per repository". */
const forksFound = new Set<string>();

/** What the first fix needs confirmed: nothing for a person with an author, a saved choice and a fork. */
export async function authorNeed(repo: string): Promise<AuthorNeed> {
  const store = await storeNow();
  const authorSaved = !!store.GIT_NAME && !!store.GIT_EMAIL;
  const attribution = String(store.AGENT_ATTRIBUTION || '');
  // The person's own profile and fork, read by dev-api with their token: the page calls GitHub only to check a token.
  const { githubReadNow } = await import('./github');
  const user = await githubReadNow('/user').catch(() => null);
  const profile = connectionAuthorFrom(user || {});
  const name = authorSaved ? store.GIT_NAME : profile.name;
  const email = authorSaved ? store.GIT_EMAIL : profile.email;
  let fork: boolean | null = null;
  const repoName = String(repo || '').split('/')[1] || '';

  if (profile.login && connectionOwnRepo(profile.login, repo)) {
    // The person's own repository (onboarding P4, R19): the fix goes to a branch of it, and there is no fork to make.
    fork = true;
  } else if (profile.login && repoName) {
    if (forksFound.has(`${ profile.login }/${ repoName }`)) {
      fork = true;
    } else {
      fork = await githubReadNow(`/repos/${ profile.login }/${ repoName }`)
        .then((found: Json) => !!found?.full_name)
        .catch((e: Json) => (Number(e?.status) === 404 ? false : null));
      if (fork) {
        forksFound.add(`${ profile.login }/${ repoName }`);
      }
    }
  }

  return {
    ask: !authorSaved || !attribution || fork === false, name, email, login: profile.login, fork, attribution, authorSaved,
  };
}

/**
 * Save the author and the choice, and make the fork when there is none (decision D4): with the person's own
 * token, after the one confirmation, by dev-api's GitHub writes. A refusal is GitHub's words, capped, as text
 * (sign-off 3).
 */
export async function confirmAuthor(repo: string, { name, email, attribution, createFork }: { name: string; email: string; attribution: string; createFork: boolean }): Promise<{ ok: boolean; reason: string }> {
  const store = await storeNow();

  if (createFork) {
    try {
      const { writeGithub } = await import('./github-store');

      await writeGithub('POST', `/repos/${ repo }/forks`, { default_branch_only: true });
    } catch (e) {
      return { ok: false, reason: String((e as Json)?.message || 'GitHub did not answer').replace(/[.\s]+$/, '').slice(0, 200) };
    }
  }
  const changes: Record<string, string> = {};

  if (name.trim() !== (store.GIT_NAME || '')) {
    changes.GIT_NAME = name.trim();
  }
  if (email.trim() !== (store.GIT_EMAIL || '')) {
    changes.GIT_EMAIL = email.trim();
  }
  if (attribution && attribution !== (store.AGENT_ATTRIBUTION || '')) {
    changes.AGENT_ATTRIBUTION = attribution;
  }
  await saveSecrets(changes);
  forgetSecretStore();

  return { ok: true, reason: '' };
}

/**
 * The first-fix gate: true when the fix may start, asking the one confirmation in place when something is
 * missing; false for Not now. Never throws: a fault here lets the fix start as it did before.
 */
export async function requireAuthor(repo: string): Promise<boolean> {
  try {
    const need = await authorNeed(repo);

    if (!need.ask) {
      return true;
    }

    return await ask('author', { repo });
  } catch {
    return true;
  }
}
