// GET /system/health: one document of what is running and what needs a person's attention, for every
// page's status chip and setup status (setup-status.ts), admins' and everyone else's alike.
//
// It exists because a person who is not an administrator cannot read Deployments, the APIService or
// other people's secret stores, and so had no way to tell "Dev is down" from "Dev is fine and you
// have no token" (install-onboarding F12, F36). dev-api can read all of it, and says only what each
// thing's state is: never a value from a store.
//
// What is in it:
//   - `services`: dev-api (this process answered, so it is up), external-services-api and
//     ui-aggregator-api by their Deployments and pods, the aggregator's APIService (while it is
//     unavailable no namespace on the cluster finishes deleting), the agent pod, the shared browser by whether
//     its Chromium answers (shared-browser.mjs), and the admission policies by whether they refuse (policy-check.mjs);
//   - `github`: how many stores in dev-system have GH_TOKEN. A count, never the stores' names, which are
//     people's ids. Nothing is chosen from it: since multi-user R2 a call is made for its person or not at all;
//   - `cli`: whether the caller's own Claude login is signed in, and whether Antigravity is installed and
//     answering, from the plan-usage read their own pod's bar already makes (`/system/usage`; systemHealthForCaller,
//     multi-user phase 3); and how new conversations connect (`cli.claude.connection`, claude-connection.mjs), with
//     the AWS check's state, which is this Rancher's and the same for every caller;
//   - `callers`: whom dev-api's route guard refused, or would have in report mode, over the last day
//     (route-guard.mjs; multi-user phase 1). Not counted in `attention`: in report mode nothing is refused, and
//     the count is what an administrator reads before switching the guard to enforce, not news for every page.
//   - `storeMounts`: the dev-system Deployments that mount a person's secret store (S24, multi-user P1.11), by
//     Deployment name only. Any is attention: a shared service then holds one person's tokens for everybody.
//   - `network`: the NetworkPolicies dev-api keeps (network-policy-loop.mjs, P1.10). Attention: any it put back
//     because it cut its target off, until somebody looks, and a look that kept none (`failed`), the self-check's
//     refusal of a tool policy that would shut its owner out or let another person in among them.
//   - `images`: the workspaces whose Installation names an image other than this release's (N5.1), by name. Any is
//     attention: such a pod is outside what the release vouches for (S20).
//
// Inlined into server.mjs by scripts/gen-dev-api.mjs: every top-level name starts with `systemHealth`
// or `SYSTEM_HEALTH_`, and nothing is imported but local modules.
import { serviceReadinessOf } from '../service-readiness.mjs';
import { CLAUDE_CONNECTION_FAILED } from '../claude-connection.mjs';
import { sharedBrowserService } from './shared-browser.mjs';

/** How long one reading is shared by every caller; the hub's watch reads it about as often. */
export const SYSTEM_HEALTH_HOLD_MS = 15_000;

/** The Deployments read, by the `app` label their pods carry. */
export const SYSTEM_HEALTH_DEPLOYMENTS = [
  { id: 'external-services-api', label: 'External services API' },
  { id: 'ui-aggregator-api', label: 'UI aggregator' },
];

/** How many of the store Secrets `items` have `key`: values are only tested for presence. */
export function systemHealthStores(items, key) {
  return { holding: (items || []).filter((s) => s?.data?.[key] && s.metadata?.name).length };
}

/** One CLI's sign-in from the plan-usage read: `signed-in`, `signed-out`, `not-installed` or `unknown`. */
function systemHealthCliOf(read, name) {
  if (!read) {
    return { state: 'unknown', detail: `${ name } has not been read yet.` };
  }
  const error = String(read.error || '');

  // `authentication required`: agy's, from an agent pod whose plan-usage.mjs is older than this dev-api.
  if (/not signed in|has expired|authentication required/i.test(error)) {
    return { state: 'signed-out', detail: /expired/i.test(error) ? `${ name }'s login has expired.` : `${ name } is signed out.` };
  }
  if (/not installed/i.test(error)) {
    return { state: 'not-installed', detail: `${ name } installs on its first conversation.` };
  }
  if (read.week && !error) {
    return { state: 'signed-in', detail: '' };
  }
  if (read.week && read.staleSince) {
    return { state: 'unknown', detail: `${ name } could not be read since ${ read.staleSince }: ${ error }` };
  }

  return { state: 'unknown', detail: error ? `${ name } could not be read: ${ error }` : '' };
}

/**
 * Claude's and Antigravity's sign-ins, from GET /system/usage's value. Claude's carries `connection`, how new
 * conversations connect: `{ via: 'login' }`, or `{ via: 'aws', workspace, region, state }` with the free check's state.
 * The login's own state stays beside it, since every conversation that started on the login resumes on it. `none` is a
 * person whose agent has never run: not known by a read, and nothing to sign out of either, so it is no attention.
 */
export function systemHealthCli(usage, connection) {
  const c = connection?.via === 'aws' ? {
    via: 'aws', workspace: String(connection.workspace || ''), region: String(connection.region || ''), state: String(connection.state || 'unknown'),
  } : { via: 'login' };

  return {
    claude: {
      ...systemHealthCliOf(usage?.claude, 'Claude'), ...(usage?.none ? { none: true, detail: 'No agent of yours has run yet.' } : {}), plan: String(usage?.claude?.plan || ''), account: String(usage?.claude?.account || ''), connection: c,
    },
    agy: systemHealthCliOf(usage?.agy, 'Antigravity'),
  };
}

/**
 * The health one caller reads (multi-user phase 3, P3.7): `cli` from `usage`, their own pod's reading, and `attention`
 * counting their own Claude signed out, never anyone else's. `health` is the read shared by everyone.
 */
export function systemHealthForCaller(health, usage) {
  // How new conversations connect is this Rancher's, read once for everyone: the caller's reading keeps it.
  const cli = systemHealthCli(usage, health?.cli?.claude?.connection);
  const out = (c) => (c?.claude?.state === 'signed-out' ? 1 : 0);

  return { ...health, cli, attention: Number(health?.attention || 0) - out(health?.cli) + out(cli) };
}

/**
 * The aggregator's APIService from what the apiserver answered for the group's discovery: 200 is
 * Available, 503 is registered and not Available, 404 is not registered. dev-api has no right to read
 * APIServices, and discovery is open to every authenticated caller.
 */
export function systemHealthApiService(status) {
  if (status === 200) {
    return { state: 'ready', reason: '' };
  }
  if (status === 404) {
    return { state: 'missing', reason: 'not registered' };
  }

  return {
    state:  'down',
    reason: `the apiserver answered ${ status || 'nothing' } for it: no namespace on this cluster finishes deleting until it is back`,
  };
}

/**
 * The guard's last day from its count (`{ mode, count, lastAt, warn }`): `clear`, `would-refuse` or `refused`; null
 * when not read. `warn` is report mode where enforcing is the default (P1.4): the way back in after a lock-out, and
 * a hole while it lasts, so it asks for attention and says how it is undone.
 */
export function systemHealthCallers(recent) {
  if (!recent) {
    return null;
  }
  const count = Number(recent.count) || 0;
  const mode = recent.mode === 'enforce' ? 'enforce' : 'report';

  return {
    mode,
    count,
    lastAt: String(recent.lastAt || ''),
    state:  !count ? 'clear' : mode === 'enforce' ? 'refused' : 'would-refuse',
    ...(recent.warn ? { warn: 'dev-api serves callers it cannot prove: DEV_API_CALLER_PROOF or devApiCallerProof says report. Remove it to enforce again.' } : {}),
  };
}

/**
 * The command proof's tickets from external-services-api's count (multi-user P1.6a): how many were presented a second
 * time, and the last. A second use is a copy somebody holds; ext-api refused it and revoked the session made from the
 * first, and the key's rotation ends every session signed before it. Null when the count was not read.
 */
export function systemHealthProofs(credentials) {
  const proofs = credentials?.proofs;

  if (!proofs || typeof proofs !== 'object') {
    return null;
  }
  const reused = Number(proofs.reused) || 0;
  const last = proofs.lastReuse && typeof proofs.lastReuse === 'object' ? { workspace: String(proofs.lastReuse.workspace || ''), at: String(proofs.lastReuse.at || '') } : null;

  return {
    redeemed:  Number(proofs.redeemed) || 0,
    reused,
    lastReuse: last,
    // P1.6b: whether git, gh and whoami refuse a request with no proof, and how many came with none since
    // external-services-api started. What to read before switching DEV_CRED_GITHUB_PROOF to enforce: zero, or each
    // source understood (ext-api's /system/credentials names them by workspace and route).
    github:    { mode: credentials?.githubProof === 'enforce' ? 'enforce' : 'report', noProof: Number(proofs.noProof) || 0 },
    ...(reused ? { warn: `A command's ticket was used twice${ last?.workspace ? `, last in ${ last.workspace } at ${ last.at }` : '' }: somebody holds a copy. external-services-api refused it and ended that session; rotate the proof key (POST /system/proof-key/rotate) to end every other.` } : {}),
  };
}

/** A Secret name that is a person's store (secret-stores.mjs names them `dev-secrets-<owner>`). */
const SYSTEM_HEALTH_STORE_NAME = /^dev-secrets-./;

/** Every Secret a pod template reads: volumes (projected ones too), env and envFrom, in every container. */
function systemHealthSecretsOf(template) {
  const spec = template?.spec || {};
  const names = [];

  for (const v of spec.volumes || []) {
    names.push(v?.secret?.secretName, ...(v?.projected?.sources || []).map((s) => s?.secret?.name));
  }
  for (const c of [...(spec.initContainers || []), ...(spec.containers || [])]) {
    names.push(...(c?.env || []).map((e) => e?.valueFrom?.secretKeyRef?.name), ...(c?.envFrom || []).map((e) => e?.secretRef?.name));
  }

  return names.filter(Boolean).map(String);
}

/**
 * S24: which dev-system Deployments read a person's store (`deployments`, every Deployment there), by name, never the
 * store's: those are people's ids. Null when they could not be read.
 */
export function systemHealthStoreMounts(deployments) {
  if (!Array.isArray(deployments)) {
    return null;
  }
  const mounting = deployments
    .filter((d) => systemHealthSecretsOf(d?.spec?.template).some((name) => SYSTEM_HEALTH_STORE_NAME.test(name)))
    .map((d) => String(d?.metadata?.name || ''))
    .sort();

  return {
    state:       mounting.length ? 'mounted' : 'clear',
    deployments: mounting,
    ...(mounting.length ? { warn: `${ mounting.join(', ') } ${ mounting.length === 1 ? 'reads' : 'read' } a person's secret store, so a shared service holds one person's tokens for everybody: give ${ mounting.length === 1 ? 'it a Secret' : 'each a Secret' } of its own.` } : {}),
  };
}

/**
 * The tool namespaces a failed look names: each policy networkPoliciesProblems says would shut out its owner or let
 * another person in (`<namespace> shuts out ...`), and each `<namespace>/<name>` that could not be written.
 */
function systemHealthNetworkNamed(failed) {
  const found = [...failed.matchAll(/(?:^|: |; )([a-z0-9][a-z0-9-]*)(?: (?:shuts out|lets in) |\/[a-z0-9.-]+: )/g)].map((m) => m[1]);

  return [...new Set(found)];
}

/** The NetworkPolicy loop's report (network-policy-loop.mjs): null before its first look. */
export function systemHealthNetwork(report) {
  if (!report?.at) {
    return null;
  }
  const rolledBack = Array.isArray(report.rolledBack) ? report.rolledBack.map((r) => ({ policy: String(r?.policy || ''), why: String(r?.why || ''), at: String(r?.at || '') })) : [];
  const failed = String(report.failed || '');
  const named = systemHealthNetworkNamed(failed);
  // Any failed look is attention: the self-check's refusal writes no policy at all, and a person reading this is the
  // only one who learns that what dev-api would write is wrong.
  const warns = [
    ...(failed ? [`The NetworkPolicies${ named.length ? ` of ${ named.join(', ') }` : '' } were not kept: ${ failed }. What is on the cluster stays as it was.`] : []),
    ...(rolledBack.length ? [`${ rolledBack.length === 1 ? 'A NetworkPolicy was' : `${ rolledBack.length } NetworkPolicies were` } put back because ${ rolledBack.length === 1 ? 'it' : 'each' } cut off what it guards (${ rolledBack[0].policy }: ${ rolledBack[0].why }). That target is open as before; it is not written again until what it would be changes.`] : []),
  ];

  return {
    mode:    report.mode === 'off' ? 'off' : 'on',
    at:      String(report.at),
    held:    Number(report.held) || 0,
    rolledBack,
    ...(report.waiting ? { waiting: String(report.waiting) } : {}),
    ...(failed ? { failed, tools: named } : {}),
    ...(warns.length ? { warn: warns.join(' ') } : {}),
  };
}

/**
 * N5.1: the workspaces whose Installation names an image other than this release's, by name. The release's is the
 * workspace App's (`name`), which every page of a release writes from its WORKSPACE_IMAGE_RELEASED; an Installation's
 * own `image` value wins over it, as the renderer merges them (render-core.mjs, mergeAppValues). Such a pod runs the
 * uid 1000 template on an image this release did not build, so S20 is not the release's to vouch for there. Null when
 * the Apps or the Installations could not be read, or the App names no image.
 */
export function systemHealthImages(apps, instances, name) {
  if (!Array.isArray(apps) || !Array.isArray(instances)) {
    return null;
  }
  const app = apps.find((a) => a?.metadata?.name === name);
  const released = String(app?.spec?.values?.image || '');

  if (!released) {
    return null;
  }
  const outside = instances
    .filter((i) => i?.spec?.app === name && !i?.metadata?.deletionTimestamp)
    .map((i) => ({ workspace: String(i.metadata?.name || ''), image: String({ ...app.spec.values, ...(i.spec?.values || {}) }.image ?? '') }))
    .filter((w) => w.image !== released)
    .sort((a, b) => a.workspace.localeCompare(b.workspace));
  const one = outside.length === 1;

  return {
    state: outside.length ? 'outside' : 'clear',
    released,
    outside,
    ...(outside.length ? { warn: `${ one ? `${ outside[0].workspace } names` : `${ outside.length } workspaces name` } an image other than this release's (${ released }), so ${ one ? 'its pod runs' : 'their pods run' } outside what the release vouches for (S20). Take \`image\` out of ${ one ? 'its Installation\'s' : 'their Installations\'' } values to run the release's.` } : {}),
  };
}

/**
 * The migrations R2 reads the new places of (pm round 3 B2): until each is applied by 2.8's rule, R2's gate shows the
 * Finish card. package.json's `dev.rancher.io/needs-migration` names the same five, which holds R2 back in R1.
 */
export const SYSTEM_HEALTH_FINISH = ['person-adopt', 'owners', 'secret-store', 'person-docs', 'automation-defs'];

/**
 * Whether Workbench's update is unfinished: true while one of SYSTEM_HEALTH_FINISH is not applied in `migrations` (the
 * registry's list), false once each is, null when the list was not read. A migration the list does not name is not
 * applied. `update.finish` below and dev-api's gate (server.mjs personFinish) both read it, over the same list, so a
 * Finish stopped partway is unfinished to both (N=21).
 */
export function systemHealthUnfinished(migrations) {
  if (!Array.isArray(migrations)) {
    return null;
  }
  const applied = new Set(migrations.filter((m) => m?.applied).map((m) => m.name));

  return SYSTEM_HEALTH_FINISH.some((name) => !applied.has(name));
}

/**
 * Multi-user phase 2's fields (P2.3, 2.8): `update.finish`, 'needed' or 'setup' while one of SYSTEM_HEALTH_FINISH is
 * not applied in `migrations` (the registry's list) and '' once each is; `people`, whether external-services-api can
 * read each person's store; `drift`, a line per kept copy changed after its copy. A person whose store cannot be read,
 * and any drift, asks for attention. A migration the list does not name is not applied: a registry that cannot say is
 * no finished update.
 */
export function systemHealthPeople({
  migrations, nothingToAdopt = false, people, drift,
} = {}) {
  const open = systemHealthUnfinished(migrations) === true;

  return {
    update: { finish: open ? (nothingToAdopt ? 'setup' : 'needed') : '' },
    people: Array.isArray(people) ? people.map((p) => ({ owner: String(p.owner || ''), name: String(p.name || ''), storeReadable: !!p.storeReadable })) : null,
    drift:  Array.isArray(drift) ? drift.map(String) : [],
  };
}

/** The env R2's installer deletes from dev-api's own Deployment (pm B4): read here as a name, never as a value. */
const SYSTEM_HEALTH_RETIRED_ENV = 'DEV_SECRET_OWNER';

/**
 * `env.secretOwner`: whether the live dev-api Deployment's `api` container still sets SYSTEM_HEALTH_RETIRED_ENV, with
 * a line naming it while it does. Nothing reads it since R2; it is left only where the installer could not take it
 * off (a pin on an older release, or an install made outside Workbench). Null when the Deployments were not read.
 */
export function systemHealthEnv(deployments) {
  if (!Array.isArray(deployments)) {
    return null;
  }
  const api = (deployments.find((d) => d?.metadata?.name === 'dev-api')?.spec?.template?.spec?.containers || []).find((c) => c?.name === 'api');
  const left = (api?.env || []).some((e) => e?.name === SYSTEM_HEALTH_RETIRED_ENV);

  return {
    secretOwner: left,
    ...(left ? { warn: `dev-api's Deployment still sets ${ SYSTEM_HEALTH_RETIRED_ENV }, which nothing reads now. Delete it from the api container's env.` } : {}),
  };
}

/**
 * The whole document from what was read. Each input may be null when it could not be read, which is
 * `unknown` rather than `down`: a failed read is not evidence.
 */
export function systemHealthOf(input) {
  const i = input || {};
  const services = [{
    id: 'dev-api', label: 'Workspace & automation API', state: 'ready', reason: '', version: String(i.release || ''),
  }];

  for (const { id, label } of SYSTEM_HEALTH_DEPLOYMENTS) {
    const deployment = i.deployments ? (i.deployments.find((d) => d?.metadata?.name === id) || null) : undefined;
    const pods = (i.pods || []).filter((p) => p?.metadata?.labels?.app === id);
    const read = deployment === undefined ? { state: 'unknown', reason: 'could not be read' } : serviceReadinessOf(deployment, pods);

    services.push({ id, label, ...read });
  }
  services.push({
    id: 'aggregator-apiservice', label: 'UI aggregator APIService', ...(i.apiServiceStatus === undefined ? { state: 'unknown', reason: 'could not be read' } : systemHealthApiService(i.apiServiceStatus)),
  });
  // The agent pod has no probes, so its Deployment is Available once the pod runs.
  services.push({
    id: 'agent', label: 'Agent pod', ...(i.agentDeployment === undefined ? { state: 'unknown', reason: 'could not be read' } : serviceReadinessOf(i.agentDeployment, i.agentPods || [])),
  });
  // Whether its Chromium answers, which its pod cannot say: it stayed Running for five hours without one (2026-12-15).
  services.push(sharedBrowserService(i.browser));
  services.push({ id: 'policies', label: 'Access policies', ...(i.policies || { state: 'unknown', reason: 'could not be read' }) });
  const github = i.stores === undefined ? null : systemHealthStores(i.stores, 'GH_TOKEN');
  const cli = systemHealthCli(i.usage, i.claude);
  const callers = systemHealthCallers(i.callers);
  const proofs = systemHealthProofs(i.credentials);
  const storeMounts = systemHealthStoreMounts(i.systemDeployments);
  const network = systemHealthNetwork(i.network);
  const images = systemHealthImages(i.apps, i.instances, i.workspaceApp);
  const persons = systemHealthPeople(i.persons || {});
  const env = systemHealthEnv(i.systemDeployments);
  const attention = services.filter((s) => s.state === 'down' || s.state === 'missing').length +
    (env?.warn ? 1 : 0) +
    (cli.claude.state === 'signed-out' ? 1 : 0) +
    (CLAUDE_CONNECTION_FAILED.includes(cli.claude.connection.state) ? 1 : 0) +
    (callers?.warn ? 1 : 0) +
    (proofs?.warn ? 1 : 0) +
    (storeMounts?.warn ? 1 : 0) +
    (network?.warn ? 1 : 0) +
    (images?.warn ? 1 : 0);
  // A person whose store external-services-api cannot read, and each kept copy changed after its copy.
  const raised = (persons.people || []).filter((p) => !p.storeReadable).length + persons.drift.length;

  return {
    at:      String(i.at || ''),
    release: String(i.release || ''),
    services,
    github,
    cli,
    callers,
    proofs,
    storeMounts,
    network,
    images,
    // The workspaces whose pods wait to restart onto a new template (tree-links.mjs's gate): for being busy, for
    // dev-shell's update, or for their image.
    rolls:   i.rolls && typeof i.rolls === 'object' ? i.rolls : {},
    ...persons,
    env,
    attention: attention + raised,
  };
}
