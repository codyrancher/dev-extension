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
//     unavailable no namespace on the cluster finishes deleting), the agent pod, and the shared browser by whether
//     its Chromium answers (shared-browser.mjs);
//   - `github`: how many stores hold GH_TOKEN, whether one is named to answer the calls nobody can place
//     (DEV_SECRET_OWNER), and whether that is a conflict: two stores and nobody named makes every
//     untraced GitHub call 409, the My Work queue included (F38). Counts, never the stores' names, which
//     are people's ids: an administrator reads those from the cluster themselves (secret-owner.ts);
//   - `cli`: whether the shared Claude login is signed in, and whether Antigravity is installed and
//     answering, from the plan-usage read the sidebar's bar already makes (`/system/usage`); and how new
//     conversations connect (`cli.claude.connection`, claude-connection.mjs), with the AWS check's state.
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

/**
 * Whether a call nobody can place has a store to answer it, from the stores alone. `items` are the
 * store Secrets (values are only tested for presence), `owner` is DEV_SECRET_OWNER: the rule is
 * secret-stores.mjs's secretFromList, which this must not disagree with. Counts and flags only.
 */
export function systemHealthStores(items, key, owner) {
  const holders = (items || []).filter((s) => s?.data?.[key]).map((s) => String(s.metadata?.name || '')).filter(Boolean);
  const named = String(owner || '').trim();
  const namedHolds = !!named && holders.some((n) => n === named || n === `dev-secrets-${ named }`);

  return {
    holding:      holders.length,
    named:        !!named,
    conflict:     !named && holders.length > 1,
    // A name that holds no token answers every untraced call with nothing: as broken as a conflict, and quieter.
    ownerMissing: !!named && !namedHolds,
  };
}

/** One CLI's sign-in from the plan-usage read: `signed-in`, `signed-out`, `not-installed` or `unknown`. */
function systemHealthCliOf(read, name) {
  if (!read) {
    return { state: 'unknown', detail: `${ name } has not been read yet.` };
  }
  const error = String(read.error || '');

  if (/not signed in|has expired|login has expired/i.test(error)) {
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
 * The login's own state stays beside it, since every conversation that started on the login resumes on it.
 */
export function systemHealthCli(usage, connection) {
  const c = connection?.via === 'aws' ? {
    via: 'aws', workspace: String(connection.workspace || ''), region: String(connection.region || ''), state: String(connection.state || 'unknown'),
  } : { via: 'login' };

  return {
    claude: {
      ...systemHealthCliOf(usage?.claude, 'Claude'), plan: String(usage?.claude?.plan || ''), account: String(usage?.claude?.account || ''), connection: c,
    },
    agy: systemHealthCliOf(usage?.agy, 'Antigravity'),
  };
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
  const github = i.stores === undefined ? null : systemHealthStores(i.stores, 'GH_TOKEN', i.owner);
  const cli = systemHealthCli(i.usage, i.claude);
  const attention = services.filter((s) => s.state === 'down' || s.state === 'missing').length +
    (github && (github.conflict || github.ownerMissing) ? 1 : 0) +
    (cli.claude.state === 'signed-out' ? 1 : 0) +
    (CLAUDE_CONNECTION_FAILED.includes(cli.claude.connection.state) ? 1 : 0);

  return {
    at:      String(i.at || ''),
    release: String(i.release || ''),
    services,
    github,
    cli,
    attention,
  };
}
